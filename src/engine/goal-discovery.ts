import { nextProgressiveWait, restoreProgressiveWait, WAITING_POLICIES, withInitialDelay, type ProgressiveSchedule, type WaitingPolicy } from './progressive-waiting.js';
import type { DiscoveryState } from './state.js';

/** Per-agent discovery outcome and its restart-safe wait. */
type DiscoveryEntry = DiscoveryState['agents'][string];

/** The shared progressive waiting policy, retaining an explicitly configured initial delay within safe bounds. @private goal discovery */
export function goalDiscoveryPolicy(initialMs: number): WaitingPolicy {
    const policy = WAITING_POLICIES.goalDiscovery;
    return withInitialDelay(policy, Math.max(policy.initialMs, initialMs));
}

/**
 * Read the current wait, migrating a legacy fixed cooldown from the last actual enquiry and reconciling clock changes.
 * Keep overdue dates stable: a missed opportunity is due once, not a series of catch-up enquiries.
 * @private goal discovery
 */
export function discoverySchedule(entry: DiscoveryEntry | undefined, conditions: string, policy: WaitingPolicy, now: number): ProgressiveSchedule | undefined {
    if (!entry || entry.outcome === 'work') return undefined;
    if (!entry.schedule) {
        const last = Date.parse(entry.lastAt);
        return nextProgressiveWait(undefined, { cause: entry.outcome, conditions }, policy, Number.isFinite(last) ? Math.min(last, now) : now);
    }
    const saved = entry.schedule;
    const scheduledAt = Date.parse(saved.scheduledAt);
    const nextAt = Date.parse(saved.nextAt);
    if (Number.isFinite(scheduledAt) && scheduledAt <= now && Number.isFinite(nextAt) && nextAt - now <= policy.maxMs) return saved;
    return restoreProgressiveWait(saved, policy, now);
}

/** A relevant change brings an enquiry forward, while rapid edits cannot trigger repeated paid calls. @private goal discovery */
export function discoveryNextAt(schedule: ProgressiveSchedule, conditions: string): number {
    const next = Date.parse(schedule.nextAt);
    return schedule.conditions === conditions ? next : Math.min(next, Date.parse(schedule.scheduledAt) + WAITING_POLICIES.goalDiscovery.initialMs);
}

/** Record one actual enquiry outcome. Useful work or changed conditions reset the progression. @private goal discovery */
export function discoveryOutcome(previous: DiscoveryEntry | undefined, outcome: DiscoveryEntry['outcome'], conditions: string, policy: WaitingPolicy, now: number): DiscoveryEntry {
    const lastAt = new Date(now).toISOString();
    if (outcome === 'work') return { lastAt, outcome };
    const prior = discoverySchedule(previous, conditions, policy, now);
    const schedule = nextProgressiveWait(prior?.conditions === conditions ? prior : undefined, { cause: outcome, conditions }, policy, now);
    // Keep the legacy date populated for engines started from an older installation.
    return { lastAt, outcome, cooldownUntil: schedule.nextAt, schedule };
}
