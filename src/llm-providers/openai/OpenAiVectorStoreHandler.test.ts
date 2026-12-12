import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type OpenAI from 'openai';
import { OpenAiVectorStoreHandler } from './OpenAiVectorStoreHandler';

/** An opaque URL query that should not appear in reports or provider filenames. */
const SIGNED_KNOWLEDGE_SOURCE = 'https://knowledge.test/manual.txt?signature=do-not-log-this';

/** A second source used to distinguish complete preparation from partial preparation. */
const SECOND_KNOWLEDGE_SOURCE = 'https://knowledge.test/reference.txt';

/** A test handler exposing strict preparation without constructing a real OpenAI client. */
class TestVectorStoreHandler extends OpenAiVectorStoreHandler {
    /** Runs the same strict vector-store preparation used by AgentKit. */
    public prepareStrictly(
        client: OpenAI,
        knowledgeSources: ReadonlyArray<string>,
        shouldReportKnowledgeFailures = true,
    ) {
        return this.createVectorStoreWithKnowledgeSources({
            client,
            name: 'Test agent',
            knowledgeSources,
            logLabel: 'agentkit preparation',
            requireCompleteKnowledge: true,
            shouldReportKnowledgeFailures,
        });
    }
}

/** Creates a provider fixture whose terminal batch reports the requested number of indexed files. */
function createProviderFixture(completedFileCount: number) {
    const vectorStoreId = 'vs_knowledge_candidate';
    const batch = {
        id: 'vsfb_knowledge_candidate',
        vector_store_id: vectorStoreId,
        status: 'completed',
        file_counts: { completed: completedFileCount },
    };
    const vectorStores = {
        create: jest.fn(async () => ({ id: vectorStoreId })),
        delete: jest.fn(async () => ({ id: vectorStoreId, deleted: true })),
        fileBatches: {
            create: jest.fn(async () => batch),
            retrieve: jest.fn(async () => batch),
        },
    };
    const files = {
        create: jest.fn(async ({ file }: { readonly file: File }) => ({ id: `file-${file.name}` })),
    };
    return {
        vectorStoreId,
        vectorStores,
        files,
        client: { files, vectorStores } as unknown as OpenAI,
    };
}

/** Mocks a successful source download with a fresh response for every fetch. */
function mockSuccessfulKnowledgeDownloads() {
    return jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('knowledge'));
}

describe('strict AgentKit vector-store preparation', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('does not allocate a partial store when a configured source returns 404', async () => {
        const fetch = mockSuccessfulKnowledgeDownloads();
        fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
        const report = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const provider = createProviderFixture(2);
        const handler = new TestVectorStoreHandler({ apiKey: 'test-key' });

        const result = await handler.prepareStrictly(provider.client, [
            SIGNED_KNOWLEDGE_SOURCE,
            SECOND_KNOWLEDGE_SOURCE,
        ]);

        expect(fetch).toHaveBeenCalledTimes(2);
        expect(provider.vectorStores.create).not.toHaveBeenCalled();
        expect(provider.files.create).not.toHaveBeenCalled();
        expect(result).toMatchObject({
            skippedCount: 1,
            uploadedFileCount: 0,
            knowledgePreparationFailure: {
                sourceCount: 2,
                failedCount: 1,
                failures: [{ reason: 'http_error', status: 404 }],
            },
        });
        expect(result.vectorStoreId).toBeUndefined();
        expect(report).toHaveBeenCalledTimes(1);
        expect(JSON.stringify([...report.mock.calls, result])).not.toContain('do-not-log-this');
    });

    it('lets the server report a source failure exactly once at its own boundary', async () => {
        jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 403 }));
        const report = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const provider = createProviderFixture(1);
        const handler = new TestVectorStoreHandler({ apiKey: 'test-key' });

        const result = await handler.prepareStrictly(provider.client, [SIGNED_KNOWLEDGE_SOURCE], false);

        expect(result.vectorStoreId).toBeUndefined();
        expect(result.knowledgePreparationFailure?.failures).toEqual([{ reason: 'http_error', status: 403 }]);
        expect(report).not.toHaveBeenCalled();
    });

    it('returns a reusable store ID after all configured files are indexed', async () => {
        mockSuccessfulKnowledgeDownloads();
        const provider = createProviderFixture(2);
        const handler = new TestVectorStoreHandler({ apiKey: 'test-key' });

        const result = await handler.prepareStrictly(provider.client, [
            SIGNED_KNOWLEDGE_SOURCE,
            SECOND_KNOWLEDGE_SOURCE,
        ]);

        expect(provider.files.create.mock.calls.map(([{ file }]) => file.name)).toEqual([
            'manual.txt',
            'reference.txt',
        ]);
        expect(provider.vectorStores.fileBatches.retrieve).toHaveBeenCalledTimes(1);
        expect(provider.vectorStores.delete).not.toHaveBeenCalled();
        expect(result.vectorStoreId).toBe(provider.vectorStoreId);
        expect(result.uploadedFileCount).toBe(2);
        expect(result.knowledgePreparationFailure).toBeUndefined();
    });

    it('discards the candidate when the provider indexes fewer files than requested', async () => {
        mockSuccessfulKnowledgeDownloads();
        const report = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const provider = createProviderFixture(1);
        const handler = new TestVectorStoreHandler({ apiKey: 'test-key' });

        const result = await handler.prepareStrictly(provider.client, [
            SIGNED_KNOWLEDGE_SOURCE,
            SECOND_KNOWLEDGE_SOURCE,
        ]);

        expect(provider.vectorStores.create).toHaveBeenCalledTimes(1);
        expect(provider.vectorStores.delete).toHaveBeenCalledTimes(1);
        expect(provider.vectorStores.delete).toHaveBeenCalledWith(provider.vectorStoreId);
        expect(result.vectorStoreId).toBeUndefined();
        expect(result.knowledgePreparationFailure).toEqual({
            sourceCount: 2,
            failedCount: 1,
            failures: [{ reason: 'provider_ingestion' }],
        });
        expect(report).toHaveBeenCalledTimes(1);
    });
});
