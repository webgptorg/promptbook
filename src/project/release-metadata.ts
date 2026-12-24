import { runProcess } from '../common/process.js';
import { ENGINE_BUILD_COMMIT, ENGINE_ROOT, ENGINE_VERSION } from '../common/version.js';

/** The exact registry publication time, never its latest-modified time, build time or last check.
 * @private engine release metadata
 */
export function registryPublicationTime(json: string, version: string): string | undefined {
    try {
        const times: unknown = JSON.parse(json);
        if (!times || typeof times !== 'object' || Array.isArray(times)) return undefined;
        const value = (times as Record<string, unknown>)[version];
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value)) return undefined;
        const date = new Date(value);
        return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
    } catch { return undefined; }
}

/** Cache successful immutable publication metadata in-process; throttle retries after an unavailable registry. */
let cached: string | undefined;
/** Earliest time to retry an unsuccessful lookup. */
let retryAfter = 0;
/** Concurrent overview requests share the same bounded npm lookup. */
let inFlight: Promise<string | undefined> | undefined;

/** The publication date for the actually running packaged engine. Never look up a development checkout's version.
 * @private engine release metadata
 */
export async function runningEnginePublicationTime(): Promise<string | undefined> {
    if (!ENGINE_BUILD_COMMIT || cached || Date.now() < retryAfter) return cached;
    if (inFlight) return inFlight;
    inFlight = (async () => {
        try {
            const result = await runProcess('npm', ['view', 'ptbk', 'time', '--json', '--fetch-retries=0'], {
                cwd: ENGINE_ROOT, timeoutMs: 4_000, maxOutputBytes: 2 * 1024 * 1024,
            });
            if (result.exitCode === 0 && !result.truncated && !result.timedOut) cached = registryPublicationTime(result.stdout, ENGINE_VERSION);
        } catch { /* Optional metadata cannot prevent opening Settings. */ }
        if (!cached) retryAfter = Date.now() + 60_000;
        return cached;
    })();
    try { return await inFlight; }
    finally { inFlight = undefined; }
}
