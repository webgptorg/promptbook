import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promptbookAppData } from '../common/app-data.js';
import { writeFileAtomicSync } from '../common/fs.js';
import { harnessPluginId, toolRuntime } from '../tools/model.js';
import { parseQuotaReset } from './quota-reset.js';
import { harnessPlugin } from './registry.js';
import type { HarnessAvailability, HarnessContext } from './types.js';

/** Explicitly exhausted account credit without a normal usage window; never infer billing from a generic HTTP 429. */
const BUDGET = /insufficient[_ -]quota|credit balance (?:is )?too low|out of credits|insufficient (?:funds|credits|balance)|(?:billing|spend|budget)[ _-]?(?:limit|cap|balance).{0,35}(?:exceeded|exhausted|reached)/i;
/** Auth refusals must not be hidden by language in a provider's failed request. */
const AUTHENTICATION = /not logged in|please (?:run )?(?:\/)?login|log ?in required|unauthori[sz]ed|\b401\b|invalid api key|authentication (?:failed|required)|oauth (?:session|token) (?:has )?expired|no credentials/i;
/** Provider rate-limit responses; an explicit reset takes precedence over optional offers to buy extra credits. */
const QUOTA = /usage limit|rate[ _-]?limit|quota|too many requests|\b429\b|exceeded your current/i;
/** Positive evidence of an unavailable service/transport; not ordinary exit errors, long-running timeouts or stalls. */
const TEMPORARY = /service (?:temporarily )?unavailable|temporarily unavailable|overloaded_error|server (?:is )?overloaded|bad gateway|gateway timeout|upstream (?:error|unavailable)|(?:http(?: status)?|status(?: code)?|response(?: status)?|error(?: code)?)\s*[:=]?\s*(?:502|503|504|529)\b|\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH)\b|network (?:connection )?error|connection (?:reset|refused)/i;

/** Typed failure classification shared by functional setup checks and runtime dispatch. @private harness availability */
export function availabilityFromFailure(text: string, now: number = Date.now()): HarnessAvailability | undefined {
    if (AUTHENTICATION.test(text)) return undefined;
    const reset = parseQuotaReset(text, now);
    const recheck = reset ? { recheckAt: new Date(reset).toISOString() } : {};
    if (QUOTA.test(text) && reset) return { kind: 'quota', ...recheck };
    if (BUDGET.test(text)) return { kind: 'budget' };
    if (QUOTA.test(text)) return { kind: 'quota', ...recheck };
    if (TEMPORARY.test(text)) return { kind: 'temporary', ...recheck };
    return undefined;
}

/** Bounded backoff for providers not reporting a reset; budget exhaustion remains inspectable and is periodically rechecked. */
const DEFAULT_BACKOFF = { quota: [1, 2, 5, 15, 30], temporary: [1, 2, 5, 15, 30], budget: [30, 60] } as const;

/** Next automatic recheck based on provider evidence, bounded to prevent rapid failure loops or indefinite sleeps.
 * @private harness availability
 */
export function availabilityWait(availability: HarnessAvailability, now: number = Date.now(), round = 0): number {
    const at = availability.recheckAt ? Date.parse(availability.recheckAt) : NaN;
    return Number.isFinite(at) ? Math.min(7 * 24 * 3_600_000, Math.max(30_000, at - now)) : DEFAULT_BACKOFF[availability.kind][Math.min(Math.max(0, round), DEFAULT_BACKOFF[availability.kind].length - 1)]! * 60_000;
}

/**
 * Host-local cooldown identity. Shared only for invocations routed through the same provider/account context; the
 * API key and native credentials are HMAC inputs, never persisted or included in a diagnostic. The key is private
 * to this OS user and neither it nor the cooldown store enters project Git history.
 */
function cooldownFile(context: HarnessContext, create: boolean): string | undefined {
    const tool = context.tool;
    if (!tool) return undefined;
    const plugin = harnessPlugin(harnessPluginId(tool.variant));
    if (!plugin) return undefined;
    const directory = join(promptbookAppData(context.env), 'harness-availability');
    const keyPath = join(directory, 'identity-key');
    try {
        if (create) {
            mkdirSync(directory, { recursive: true, mode: 0o700 });
            try { writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 }); } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            }
        }
        const key = readFileSync(keyPath);
        if (key.length !== 32) return undefined;
        const identity = [
            tool.variant, tool.authentication, toolRuntime(tool),
            tool.accountProfile, context.env.HOME, context.env.USERPROFILE, context.env.XDG_DATA_HOME,
            plugin.accountHomeVariable ? context.env[plugin.accountHomeVariable] : undefined,
            tool.authentication === 'NATIVE' ? (plugin.nativeCredentialVariables ?? []).map(name => context.env[name]) : undefined,
            tool.authentication === 'API_KEY' && plugin.apiKeyVariable ? context.env[plugin.apiKeyVariable] : undefined,
            // A project-local inference configuration is not evidence that another project's differently configured
            // local runtime service is down. Keep that case (and credential-free custom endpoints) project-scoped.
            tool.authentication === 'NONE' || tool.inferenceRuntime ? [context.projectRoot, tool.inferenceRuntime, tool.name] : undefined,
        ];
        return join(directory, createHmac('sha256', key).update(JSON.stringify(identity)).digest('hex') + '.json');
    } catch { return undefined; }
}

/** Opaque host-local identity for a checkpoint whose native execution context must never be replaced. The HMAC
 * key stays outside the project; the identifier does not expose a credential. It survives cooldown clearance.
 * @private harness availability
 */
export function harnessAvailabilityIdentity(context: HarnessContext): string | undefined {
    const path = cooldownFile(context, false);
    return path ? basename(path, '.json') : undefined;
}

/** Local record of the observation, including consecutive unknown-reset failures for progressive backoff. */
type CooldownRecord = { readonly kind: HarnessAvailability['kind']; readonly recheckAt: string; readonly round?: number; readonly observedAt?: number; readonly providerReset?: boolean };

/** Read and validate a persisted cooldown, including a recently expired prior round for backoff. */
function readCooldown(file: string): CooldownRecord | undefined {
    try {
        const value = JSON.parse(readFileSync(file, 'utf8')) as CooldownRecord;
        if (!['quota', 'temporary', 'budget'].includes(value.kind) || !value.recheckAt || !Number.isFinite(Date.parse(value.recheckAt))) return undefined;
        return value;
    } catch { return undefined; }
}

/** A previously observed cooldown for this exact connection, also available after an engine restart.
 * @private harness availability
 */
export function readHarnessAvailability(context: HarnessContext, now: number = Date.now()): HarnessAvailability | undefined {
    const file = cooldownFile(context, false);
    const value = file ? readCooldown(file) : undefined;
    if (!value || Date.parse(value.recheckAt) <= now) return undefined;
    return { kind: value.kind, recheckAt: value.recheckAt, ...(context.tool ? { toolName: context.tool.name } : {}) };
}

/** Clears the exact account cooldown only after successful real verification by the owner (not a readiness probe).
 * @private harness availability
 */
export function clearHarnessAvailability(context: HarnessContext): void {
    const file = cooldownFile(context, false);
    if (file) try { rmSync(file, { force: true }); } catch { /* the runtime-only mark can still be cleared */ }
}

/** Records non-secret provider availability after the actual invocation/functional check. Persistence is best effort;
 * callers still retain the in-memory cooldown if the app-data directory is unavailable.
 * @private harness availability
 */
export function recordHarnessAvailability(context: HarnessContext, availability: HarnessAvailability, now: number = Date.now()): number {
    let wait = availabilityWait(availability, now);
    const file = cooldownFile(context, true);
    if (file) {
        try {
            const previous = readCooldown(file);
            const previousUntil = previous ? Date.parse(previous.recheckAt) : 0;
            const providerReset = Boolean(availability.recheckAt && Number.isFinite(Date.parse(availability.recheckAt)));
            // Concurrent in-flight failures should not extend the same unknown reset or ratchet the backoff. A
            // provider's actual reset replaces an estimated window; do not extend a known reset with speculation.
            if (previous && previousUntil > now && (!providerReset || (previous.providerReset && previousUntil >= now + wait))) return previousUntil - now;
            const round = !providerReset && previous?.kind === availability.kind && !previous.providerReset && previousUntil <= now && now - previousUntil < 24 * 3_600_000 ? Math.min((previous.round ?? 0) + 1, 4) : 0;
            wait = availabilityWait(availability, now, round);
            writeFileAtomicSync(file, JSON.stringify({ kind: availability.kind, recheckAt: new Date(now + wait).toISOString(), round, observedAt: now, providerReset }), { mode: 0o600 });
        } catch { /* the runtime-only mark remains authoritative in this process */ }
    }
    const saved = readHarnessAvailability(context, now);
    return Math.max(wait, saved?.recheckAt ? Date.parse(saved.recheckAt) - now : 0);
}
