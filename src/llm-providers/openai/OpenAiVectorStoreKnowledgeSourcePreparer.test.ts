import { OpenAiVectorStoreKnowledgeSourcePreparer } from './OpenAiVectorStoreKnowledgeSourcePreparer';

const OPTIONS = {
    knowledgeSources: ['https://knowledge.example/slides.pdf?signature=private'],
    downloadTimeoutMs: 2_000,
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe('OpenAiVectorStoreKnowledgeSourcePreparer', () => {
    it.each([401, 403, 404, 410])('returns HTTP %d without retrying a persistent source failure', async (status) => {
        const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status }));
        const result = await new OpenAiVectorStoreKnowledgeSourcePreparer().prepareKnowledgeSourceFiles(OPTIONS);

        expect(result).toEqual({ files: [], failures: [{ reason: 'http_error', status }], totalBytes: 0 });
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(result)).not.toContain('signature=private');
    });

    it('retries a rate-limited source once and honors Retry-After within the original time budget', async () => {
        const fetch = jest.spyOn(globalThis, 'fetch');
        fetch.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '1' } }));
        fetch.mockResolvedValueOnce(new Response('knowledge'));
        const result = new OpenAiVectorStoreKnowledgeSourcePreparer().prepareKnowledgeSourceFiles(OPTIONS);

        await jest.advanceTimersByTimeAsync(999);
        expect(fetch).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1);
        expect(fetch).toHaveBeenCalledTimes(2);
        await expect(result).resolves.toMatchObject({ files: [{ name: 'slides.pdf' }], failures: [], totalBytes: 9 });
    });

    it('does not retry before an upstream Retry-After that exceeds the budget', async () => {
        const fetch = jest
            .spyOn(globalThis, 'fetch')
            .mockResolvedValue(new Response(null, { status: 503, headers: { 'Retry-After': '90' } }));
        await expect(
            new OpenAiVectorStoreKnowledgeSourcePreparer().prepareKnowledgeSourceFiles(OPTIONS),
        ).resolves.toMatchObject({
            failures: [{ reason: 'http_error', status: 503 }],
        });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('accepts a slow response received shortly before the configured deadline', async () => {
        const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(
            (_input, init) =>
                new Promise<Response>((resolve, reject) => {
                    setTimeout(() => resolve(new Response('knowledge')), 1_750);
                    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
                }),
        );
        const result = new OpenAiVectorStoreKnowledgeSourcePreparer().prepareKnowledgeSourceFiles(OPTIONS);

        await jest.advanceTimersByTimeAsync(1_750);
        await expect(result).resolves.toMatchObject({ failures: [], totalBytes: 9 });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('gives a download its full deadline and surfaces a timeout without retrying outside the budget', async () => {
        const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(
            (_input, init) =>
                new Promise<Response>((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => reject(new Error('secret URL')), { once: true });
                }),
        );
        const result = new OpenAiVectorStoreKnowledgeSourcePreparer().prepareKnowledgeSourceFiles(OPTIONS);

        await jest.advanceTimersByTimeAsync(OPTIONS.downloadTimeoutMs);
        await expect(result).resolves.toEqual({ files: [], failures: [{ reason: 'timeout' }], totalBytes: 0 });
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});
