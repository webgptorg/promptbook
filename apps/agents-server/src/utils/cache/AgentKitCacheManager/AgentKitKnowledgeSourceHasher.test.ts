import { AgentKitKnowledgeSourceHasher } from './AgentKitKnowledgeSourceHasher';

const mockFetch = jest.fn();
const mockReadHash = jest.fn();
const mockUpsertHash = jest.fn();

jest.mock('@/src/database/$getTableName', () => ({ $getTableName: async (name: string) => `tenant_${name}` }));
jest.mock('@/src/database/$provideSupabaseForServer', () => ({
    $provideSupabaseForServer: () => ({
        from: () => ({
            select: () => ({ eq: () => ({ maybeSingle: mockReadHash }) }),
            upsert: mockUpsertHash,
        }),
    }),
}));

const HEALTHY_SOURCE = 'https://knowledge.example/healthy.pdf';
const MISSING_SOURCE = 'https://knowledge.example/missing.pdf?private=value';

beforeEach(() => {
    mockFetch.mockReset();
    mockReadHash.mockReset().mockResolvedValue({ data: null, error: null });
    mockUpsertHash.mockReset().mockResolvedValue({ error: null });
    jest.spyOn(globalThis, 'fetch').mockImplementation(mockFetch);
});

afterEach(() => jest.restoreAllMocks());

describe('AgentKitKnowledgeSourceHasher', () => {
    it('does not return a key for just the healthy subset or report a separate Sentry error', async () => {
        const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        mockFetch
            .mockResolvedValueOnce(new Response('healthy'))
            .mockResolvedValueOnce(new Response(null, { status: 404 }));
        const hasher = new AgentKitKnowledgeSourceHasher({ isVerbose: false });

        await expect(
            hasher.computeVectorStoreHash({
                agentName: 'Test agent',
                knowledgeSources: [HEALTHY_SOURCE, MISSING_SOURCE],
            }),
        ).resolves.toBeNull();
        expect(mockUpsertHash).toHaveBeenCalledTimes(1);
        expect(errorLog).not.toHaveBeenCalled();
    });

    it('does not mistake an unsupported HEAD for a failed source when GET returns a document', async () => {
        mockReadHash.mockResolvedValue({
            data: { source: HEALTHY_SOURCE, hash: 'old', etag: 'etag-old', lastModified: null, sizeBytes: 8 },
            error: null,
        });
        mockFetch
            .mockResolvedValueOnce(new Response(null, { status: 405 }))
            .mockResolvedValueOnce(new Response('new bytes', { headers: { etag: 'etag-new' } }));

        await expect(
            new AgentKitKnowledgeSourceHasher().computeVectorStoreHash({
                agentName: 'Test agent',
                knowledgeSources: [HEALTHY_SOURCE],
            }),
        ).resolves.toMatch(/^[a-f0-9]{64}$/);
        expect(mockFetch).toHaveBeenNthCalledWith(1, HEALTHY_SOURCE, expect.objectContaining({ method: 'HEAD' }));
        expect(mockUpsertHash).toHaveBeenCalledWith(expect.objectContaining({ etag: 'etag-new' }), expect.anything());
    });
});
