import type { AgentModelRequirements } from '@promptbook-local/types';
import { AgentKitPreparedCache, type AgentKitPreparedCacheEntry } from './AgentKitPreparedCache';

const modelRequirements: AgentModelRequirements = {
    systemMessage: 'Test instructions',
    promptSuffix: '',
    modelName: 'test-model',
    parentAgentUrl: null,
    isClosed: false,
    knowledgeSources: ['https://knowledge.example/a.pdf'],
};

function mockPreparedEntry(vectorStoreId?: string): Omit<AgentKitPreparedCacheEntry, 'expiresAt'> {
    return {
        fromCache: false,
        preparedAgent: { agent: {} as AgentKitPreparedCacheEntry['preparedAgent']['agent'], vectorStoreId },
        vectorStoreHash: vectorStoreId ?? null,
    };
}

afterEach(() => jest.restoreAllMocks());

describe('AgentKitPreparedCache', () => {
    it('never shares completed or in-flight preparation between tenant and provider scopes', async () => {
        const cache = new AgentKitPreparedCache();
        const sharedProvider = {};
        const paths = [
            { serverNamespace: 'server-a', provider: sharedProvider },
            { serverNamespace: 'server-b', provider: sharedProvider },
            { serverNamespace: 'server-a', provider: {} },
        ];
        const createEntries = paths.map((_, index) => jest.fn(async () => mockPreparedEntry(`vs_${index}`)));
        const calls = paths.map((scope, index) => ({
            cacheKey: cache.createCacheKey({ ...scope, assistantCacheKey: 'same-agent', modelRequirements }),
            knowledgeFailureKey: cache.createKnowledgeFailureKey({
                ...scope,
                agentIdentifier: 'same-agent',
                knowledgeSources: modelRequirements.knowledgeSources ?? [],
            }),
            createEntry: createEntries[index]!,
        }));

        const outputs = await Promise.all([...calls, calls[0]!].map((call) => cache.getOrCreate(call)));
        expect(outputs.map((entry) => entry.preparedAgent.vectorStoreId)).toEqual(['vs_0', 'vs_1', 'vs_2', 'vs_0']);
        for (const createEntry of createEntries) {
            expect(createEntry).toHaveBeenCalledTimes(1);
        }
        await expect(cache.getOrCreate(calls[0]!)).resolves.toMatchObject({ fromCache: true });
    });

    it('reports the same result once across different prompt contexts but reruns preparation and caches recovery', async () => {
        const cache = new AgentKitPreparedCache();
        const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const failed = mockPreparedEntry();
        const createEntry = jest
            .fn<Promise<Omit<AgentKitPreparedCacheEntry, 'expiresAt'>>, []>()
            .mockResolvedValueOnce({
                ...failed,
                preparedAgent: {
                    ...failed.preparedAgent,
                    knowledgePreparationFailure: {
                        sourceCount: 1,
                        failedCount: 1,
                        failures: [{ reason: 'http_error', status: 404 }],
                    },
                },
            })
            .mockImplementationOnce(async () => ({
                ...failed,
                preparedAgent: {
                    ...failed.preparedAgent,
                    knowledgePreparationFailure: {
                        sourceCount: 1,
                        failedCount: 1,
                        failures: [{ reason: 'http_error', status: 404 }],
                    },
                },
            }))
            .mockResolvedValueOnce(mockPreparedEntry('vs_recovered'));
        const options = {
            cacheKey: 'test-degraded-chat-first',
            knowledgeFailureKey: 'test-degraded-knowledge',
            createEntry,
        };

        await expect(cache.getOrCreate(options)).resolves.toMatchObject({ fromCache: false });
        await expect(cache.getOrCreate({ ...options, cacheKey: 'test-degraded-chat-second' })).resolves.toMatchObject({
            fromCache: false,
        });
        await expect(cache.getOrCreate(options)).resolves.toMatchObject({
            preparedAgent: { vectorStoreId: 'vs_recovered' },
        });
        await expect(cache.getOrCreate(options)).resolves.toMatchObject({ fromCache: true });
        expect(createEntry).toHaveBeenCalledTimes(3);
        expect(errorLog).toHaveBeenCalledTimes(1);
        expect(errorLog).toHaveBeenCalledWith(expect.any(String), 'AgentKit knowledge source preparation failed', {
            sourceCount: 1,
            failedCount: 1,
            failures: [{ reason: 'http_error', status: 404 }],
        });
    });
});
