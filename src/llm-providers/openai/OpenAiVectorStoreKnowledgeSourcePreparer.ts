import { isDataUrlKnowledgeSource, parseDataUrlKnowledgeSource } from '../../utils/knowledge/inlineKnowledgeSource';

/**
 * A source preparation failure safe to include in operator telemetry. It never contains the source URL or body.
 *
 * @private internal utility of `OpenAiVectorStoreKnowledgeSourcePreparer`
 */
export type KnowledgeSourcePreparationFailure =
    | { readonly reason: 'http_error'; readonly status: number }
    | {
          readonly reason:
              | 'network_error'
              | 'timeout'
              | 'invalid_data_url'
              | 'unsupported_source_type'
              | 'processing_error'
              | 'provider_ingestion';
      };

/**
 * Prepared knowledge-source files together with structured skipped-source bookkeeping.
 *
 * @private internal utility of `OpenAiVectorStoreKnowledgeSourcePreparer`
 */
type PreparedKnowledgeSourceFiles = {
    readonly files: File[];
    readonly failures: KnowledgeSourcePreparationFailure[];
    readonly totalBytes: number;
};

/**
 * Result of an individual source attempt, including the optional upstream retry delay.
 *
 * @private internal utility of `OpenAiVectorStoreKnowledgeSourcePreparer`
 */
type KnowledgeSourceDownloadResult =
    | { readonly file: File }
    | { readonly failure: KnowledgeSourcePreparationFailure; readonly retryAfterMs?: number };

/**
 * Default delay when a retryable source does not send a Retry-After header.
 *
 * @private internal constant of `OpenAiVectorStoreKnowledgeSourcePreparer`
 */
const KNOWLEDGE_SOURCE_RETRY_DELAY_MS = 250;

/**
 * Prepares vector-store knowledge sources for upload.
 *
 * @private helper of `OpenAiVectorStoreHandler`
 */
export class OpenAiVectorStoreKnowledgeSourcePreparer {
    /**
     * Resolves supported knowledge sources into uploadable `File` objects.
     */
    public async prepareKnowledgeSourceFiles(options: {
        readonly knowledgeSources: ReadonlyArray<string>;
        readonly downloadTimeoutMs: number;
    }): Promise<PreparedKnowledgeSourceFiles> {
        const { knowledgeSources, downloadTimeoutMs } = options;
        const files: File[] = [];
        const failures: KnowledgeSourcePreparationFailure[] = [];
        let totalBytes = 0;

        for (const source of knowledgeSources) {
            try {
                const preparedFile = await this.prepareKnowledgeSourceFile(source, downloadTimeoutMs);

                if ('file' in preparedFile) {
                    files.push(preparedFile.file);
                    totalBytes += preparedFile.file.size;
                } else {
                    failures.push(preparedFile.failure);
                }
            } catch {
                failures.push({ reason: 'processing_error' });
            }
        }

        return { files, failures, totalBytes };
    }

    /**
     * Converts one source into a file or a structured failure without exposing the source.
     */
    private async prepareKnowledgeSourceFile(
        source: string,
        timeoutMs: number,
    ): Promise<KnowledgeSourceDownloadResult> {
        if (isDataUrlKnowledgeSource(source)) {
            const parsed = parseDataUrlKnowledgeSource(source);
            if (!parsed) {
                return { failure: { reason: 'invalid_data_url' } };
            }

            return { file: new File([new Uint8Array(parsed.buffer)], parsed.filename, { type: parsed.mimeType }) };
        }

        if (!source.startsWith('http://') && !source.startsWith('https://')) {
            return { failure: { reason: 'unsupported_source_type' } };
        }

        const deadline = Date.now() + timeoutMs;
        // Preserve the full deadline for a healthy but slow download. Only a failure that leaves budget can retry here.
        const firstAttempt = await this.downloadKnowledgeSourceFile(source, timeoutMs);
        if ('file' in firstAttempt || !isRetryableKnowledgeSourceFailure(firstAttempt.failure)) {
            return firstAttempt;
        }

        const delayMs = firstAttempt.retryAfterMs ?? KNOWLEDGE_SOURCE_RETRY_DELAY_MS;
        if (delayMs >= deadline - Date.now()) {
            return firstAttempt;
        }

        await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
        const remainingMs = deadline - Date.now();
        return remainingMs > 0 ? this.downloadKnowledgeSourceFile(source, remainingMs) : firstAttempt;
    }

    /**
     * Downloads one knowledge source, keeping HTTP status separate from transport failures.
     */
    private async downloadKnowledgeSourceFile(
        source: string,
        timeoutMs: number,
    ): Promise<KnowledgeSourceDownloadResult> {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        let response: Response;
        let buffer: ArrayBuffer;

        try {
            response = await fetch(source, { signal: controller.signal });
            if (!response.ok) {
                void response.body?.cancel().catch(() => undefined);
                return {
                    failure: { reason: 'http_error', status: response.status },
                    retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
                };
            }
            buffer = await response.arrayBuffer();
        } catch {
            return { failure: { reason: controller.signal.aborted ? 'timeout' : 'network_error' } };
        } finally {
            clearTimeout(timeoutId);
        }

        const filename = new URL(source).pathname.split('/').pop() || 'downloaded-file';
        const contentType = response.headers.get('content-type') ?? undefined;
        return { file: new File([buffer], filename, contentType ? { type: contentType } : undefined) };
    }
}

/**
 * Returns whether a source failure is safe to retry within the original time budget.
 *
 * @private internal utility of `OpenAiVectorStoreKnowledgeSourcePreparer`
 */
function isRetryableKnowledgeSourceFailure(failure: KnowledgeSourcePreparationFailure): boolean {
    return (
        failure.reason === 'network_error' ||
        (failure.reason === 'http_error' && (failure.status === 408 || failure.status === 429 || failure.status >= 500))
    );
}

/**
 * Reads a standard Retry-After delay in seconds or as an HTTP date.
 *
 * @private internal utility of `OpenAiVectorStoreKnowledgeSourcePreparer`
 */
function parseRetryAfterMs(value: string | null): number | undefined {
    if (!value) {
        return undefined;
    }
    if (/^\d+$/.test(value)) {
        return Number(value) * 1_000;
    }
    const timestamp = Date.parse(value);
    return Number.isNaN(timestamp) ? undefined : Math.max(0, timestamp - Date.now());
}
