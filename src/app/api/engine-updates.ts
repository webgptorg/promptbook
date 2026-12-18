import type { EngineUpdateView } from '../../engine/engine-update.js';

/** Projects the local updater onto the existing `/security` contract without exposing paths or npm errors. @private App engine API */
export function engineUpdateStatus(update: EngineUpdateView | undefined) {
    const installing = update?.phase === 'installing' || update?.phase === 'restarting';
    const availableVersion = update?.target ?? update?.available ?? null;
    const progress = update?.progress;
    return {
        status: installing ? 'installing' : update?.target ? 'pending' : availableVersion ? 'available' : 'none',
        policy: update?.policy.isAutoUpdateEnabled === false ? 'manual' : 'auto',
        pinnedVersion: null,
        availableVersion,
        eligibleAt: null,
        canPrioritize: update?.canPrioritize ?? false,
        prioritized: update?.prioritized ?? false,
        checkedAt: update?.lookupProblem ? null : update?.checkedAt ?? null,
        command: installing || !availableVersion || !update?.isSupported ? null : update.installation.scope === 'local' ? 'npx --no-install ptbk update' : 'ptbk update',
        ...(progress ? { progress: { reason: progress.reason, ...(progress.since ? { since: progress.since } : {}), ...(progress.reserveAt ? { reserveAt: progress.reserveAt } : {}), ...(progress.recheckAt ? { recheckAt: progress.recheckAt } : {}), ...(progress.activeWork !== undefined ? { activeWork: progress.activeWork } : {}) } } : {}),
    } as const;
}
