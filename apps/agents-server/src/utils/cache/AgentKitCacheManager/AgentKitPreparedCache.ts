import type { AgentModelRequirements } from '@promptbook-local/types';
import { createHash } from 'crypto';
import type { OpenAiAgentKitExecutionTools } from '../../../../../../src/llm-providers/openai/OpenAiAgentKitExecutionTools';
import type { KnowledgePreparationFailure } from '../../../../../../src/llm-providers/openai/OpenAiVectorStoreHandler';

/**
 * Short-lived in-memory cache lifetime for fully prepared AgentKit agents.
 *
 * @private function of AgentKitCacheManager
 */
const PREPARED_AGENT_KIT_CACHE_TTL_MS = 5 * 60_000;

/**
 * Shared prepared AgentKit agent snapshot stored in memory for repeated chat turns.
 *
 * @private function of AgentKitCacheManager
 */
export type AgentKitPreparedCacheEntry = {
    /**
     * Expiration timestamp for the cached prepared agent.
     */
    readonly expiresAt: number;

    /**
     * Prepared AgentKit agent ready to clone into request-scoped tools.
     */
    readonly preparedAgent: Awaited<ReturnType<OpenAiAgentKitExecutionTools['prepareAgentKitAgent']>>;

    /**
     * Whether the initial preparation reused a durable vector-store cache entry.
     */
    readonly fromCache: boolean;

    /**
     * Vector store hash used for the prepared agent.
     */
    readonly vectorStoreHash: string | null;
};

/**
 * In-memory prepared AgentKit agents keyed by fully resolved preparation payload.
 *
 * @private function of AgentKitCacheManager
 */
const preparedAgentKitCacheEntries = new Map<string, AgentKitPreparedCacheEntry>();

/**
 * In-flight prepared AgentKit computations keyed by fully resolved preparation payload.
 *
 * @private function of AgentKitCacheManager
 */
const pendingPreparedAgentKitCacheEntries = new Map<string, Promise<AgentKitPreparedCacheEntry>>();

/**
 * A process-local cache scope for each actual provider tools configuration, without retaining its credentials.
 */
const providerCacheScopes = new WeakMap<object, number>();

/**
 * The next process-local provider scope, shared by every cache manager.
 */
let nextProviderCacheScope = 0;

/**
 * Report repeated identical failures at most once per hour for the same scoped preparation.
 */
const KNOWLEDGE_FAILURE_REPORT_TTL_MS = 60 * 60_000;

/**
 * Bounds memory devoted to failed preparations, independently of successfully prepared agents.
 */
const MAX_TRACKED_KNOWLEDGE_FAILURES = 2_000;

/**
 * Last reported failure signatures. This does not cache or skip a failed preparation.
 */
const reportedKnowledgeFailures = new Map<string, { readonly signature: string; readonly reportedAt: number }>();

/**
 * Shared short-lived cache for prepared AgentKit agents.
 *
 * @private function of AgentKitCacheManager
 */
export class AgentKitPreparedCache {
    /**
     * Builds one cache key for the fully resolved AgentKit preparation payload.
     */
    public createCacheKey(options: {
        readonly assistantCacheKey: string;
        readonly modelRequirements: AgentModelRequirements;
        readonly serverNamespace: string;
        readonly provider: object;
    }): string {
        const { assistantCacheKey, modelRequirements, serverNamespace, provider } = options;
        const payload = JSON.stringify({
            serverNamespace,
            providerScope: this.getProviderScope(provider),
            assistantCacheKey,
            systemMessage: modelRequirements.systemMessage,
            promptSuffix: modelRequirements.promptSuffix,
            knowledgeSources: modelRequirements.knowledgeSources ?? [],
            tools: modelRequirements.tools ?? [],
            mcpServers: modelRequirements.mcpServers ?? [],
            importedAgentUrls: modelRequirements.importedAgentUrls ?? [],
            importedFileUrls: modelRequirements.importedFileUrls ?? [],
            parentAgentUrl: modelRequirements.parentAgentUrl,
            isClosed: modelRequirements.isClosed,
        });

        return createHash('sha256').update(payload).digest('hex');
    }

    /**
     * Keys telemetry deduplication by knowledge manifest, independently of per-chat dynamic instructions.
     */
    public createKnowledgeFailureKey(options: {
        readonly agentIdentifier: string;
        readonly knowledgeSources: ReadonlyArray<string>;
        readonly serverNamespace: string;
        readonly provider: object;
    }): string {
        const payload = JSON.stringify({
            agentIdentifier: options.agentIdentifier,
            knowledgeSources: options.knowledgeSources,
            serverNamespace: options.serverNamespace,
            providerScope: this.getProviderScope(options.provider),
        });
        return createHash('sha256').update(payload).digest('hex');
    }

    /**
     * Gets or allocates an in-process provider identifier without reading its credentials.
     */
    private getProviderScope(provider: object): number {
        let providerScope = providerCacheScopes.get(provider);
        if (providerScope === undefined) {
            providerScope = nextProviderCacheScope++;
            providerCacheScopes.set(provider, providerScope);
        }
        return providerScope;
    }

    /**
     * Gets or creates one prepared AgentKit cache entry with shared in-flight deduplication.
     */
    public async getOrCreate(options: {
        readonly cacheKey: string;
        readonly knowledgeFailureKey: string;
        readonly createEntry: () => Promise<Omit<AgentKitPreparedCacheEntry, 'expiresAt'>>;
        readonly onCacheHit?: (cacheEntry: AgentKitPreparedCacheEntry) => void;
    }): Promise<AgentKitPreparedCacheEntry> {
        const cachedEntry = this.readCacheEntry(options.cacheKey);

        if (cachedEntry) {
            options.onCacheHit?.(cachedEntry);

            return {
                ...cachedEntry,
                fromCache: true,
            };
        }

        const pendingEntry = pendingPreparedAgentKitCacheEntries.get(options.cacheKey);
        if (pendingEntry) {
            return pendingEntry;
        }

        const pendingComputation = (async (): Promise<AgentKitPreparedCacheEntry> => {
            try {
                const createdEntry = await options.createEntry();
                if (createdEntry.preparedAgent.knowledgePreparationFailure) {
                    this.reportKnowledgePreparationFailure(
                        options.knowledgeFailureKey,
                        createdEntry.preparedAgent.knowledgePreparationFailure,
                    );
                    return { ...createdEntry, expiresAt: Date.now() };
                }
                reportedKnowledgeFailures.delete(options.knowledgeFailureKey);
                return this.writeCacheEntry(options.cacheKey, createdEntry);
            } finally {
                pendingPreparedAgentKitCacheEntries.delete(options.cacheKey);
            }
        })();

        pendingPreparedAgentKitCacheEntries.set(options.cacheKey, pendingComputation);
        return pendingComputation;
    }

    /**
     * Reports first and changed failures without attaching source URLs or suppressing subsequent retry attempts.
     */
    private reportKnowledgePreparationFailure(cacheKey: string, failure: KnowledgePreparationFailure): void {
        const signature = JSON.stringify({
            sourceCount: failure.sourceCount,
            failedCount: failure.failedCount,
            failures: failure.failures.map((entry) => JSON.stringify(entry)).sort(),
        });
        const now = Date.now();
        const previousFailure = reportedKnowledgeFailures.get(cacheKey);
        if (
            previousFailure?.signature === signature &&
            now - previousFailure.reportedAt < KNOWLEDGE_FAILURE_REPORT_TTL_MS
        ) {
            return;
        }
        reportedKnowledgeFailures.delete(cacheKey);
        reportedKnowledgeFailures.set(cacheKey, { signature, reportedAt: now });
        if (reportedKnowledgeFailures.size > MAX_TRACKED_KNOWLEDGE_FAILURES) {
            const oldestCacheKey = reportedKnowledgeFailures.keys().next().value;
            if (oldestCacheKey !== undefined) {
                reportedKnowledgeFailures.delete(oldestCacheKey);
            }
        }
        console.error('[🤰]', 'AgentKit knowledge source preparation failed', failure);
    }

    /**
     * Reads a prepared AgentKit cache entry when it is still fresh.
     */
    private readCacheEntry(cacheKey: string): AgentKitPreparedCacheEntry | null {
        const cachedEntry = preparedAgentKitCacheEntries.get(cacheKey);

        if (!cachedEntry) {
            return null;
        }

        if (cachedEntry.expiresAt <= Date.now()) {
            preparedAgentKitCacheEntries.delete(cacheKey);
            return null;
        }

        return cachedEntry;
    }

    /**
     * Stores one prepared AgentKit cache entry and drops expired siblings.
     */
    private writeCacheEntry(
        cacheKey: string,
        cacheEntry: Omit<AgentKitPreparedCacheEntry, 'expiresAt'>,
    ): AgentKitPreparedCacheEntry {
        const now = Date.now();

        for (const [existingKey, existingEntry] of preparedAgentKitCacheEntries.entries()) {
            if (existingEntry.expiresAt <= now) {
                preparedAgentKitCacheEntries.delete(existingKey);
            }
        }

        const nextEntry: AgentKitPreparedCacheEntry = {
            expiresAt: now + PREPARED_AGENT_KIT_CACHE_TTL_MS,
            ...cacheEntry,
        };

        preparedAgentKitCacheEntries.set(cacheKey, nextEntry);
        return nextEntry;
    }
}
