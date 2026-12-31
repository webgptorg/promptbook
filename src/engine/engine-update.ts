import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errorMessage, PtbkError } from '../common/errors.js';
import { pathExists, readJsonIfExists, writeJsonAtomic } from '../common/fs.js';
import { Mutex } from '../common/mutex.js';
import { compareVersions } from '../common/semver.js';
import { ENGINE_VERSION, detectInstallation, type InstallationInfo } from '../common/version.js';
import { interpretConfig, readProjectConfigFile, updatePolicyOf } from '../project/config.js';
import { checkReleaseRuntime, installEngineVersion, publishedEngineVersions } from '../project/self-update.js';
import { policyPermits, selectCompatibleUpdate, selectUpdate, type UpdatePolicy, type UpdateSelection } from '../project/update-policy.js';
import { projectAt, type Project } from '../project/workspace.js';
import { readKnownProjects } from '../service/known-projects.js';
import { readRegistry, verifyEngine } from '../service/discovery.js';
import type { TaskInventoryItem, TaskRunView } from '../tasks/views.js';
import type { QueueItemView, ResultView } from './snapshot.js';
import { progressiveDelay, WAITING_POLICIES } from './progressive-waiting.js';
import { InstallationUpdateGate } from './update-gate.js';

/**
 * Inventory reference of the engine's self-update system task (it has no project Book).
 *
 * @private engine self-update
 */
export const ENGINE_UPDATE_REF = 'system:engine-update';

/**
 * The durable engine definition every update run belongs to (it has no project Book).
 *
 * @private engine self-update
 */
export const ENGINE_UPDATE_DEFINITION = 'Engine self-update';

/**
 * Effective priority of the self-update system task: below every ordinary task (default priority 0).
 *
 * @private engine self-update
 */
export const ENGINE_UPDATE_PRIORITY = -1_000_000;

/** Priority shown while the operator's selected release has the next maintenance slot. */
const PRIORITIZED_UPDATE_PRIORITY = Number.MAX_SAFE_INTEGER;

/**
 * First release lookup after the engine starts (startup stays cheap).
 */
const FIRST_LOOKUP_DELAY_MS = 60_000;

/**
 * Regular release lookup interval.
 */
const LOOKUP_INTERVAL_MS = 6 * 3_600_000;

/**
 * Lookup retry after an unknown result (offline, registry error): unknown is never "up to date".
 */
const LOOKUP_RETRY_MS = 3_600_000;

/**
 * Bound of one registry lookup.
 */
const LOOKUP_TIMEOUT_MS = 30_000;

/**
 * Bound of one package installation.
 */
const INSTALL_TIMEOUT_MS = 10 * 60_000;

/**
 * Immediate technical attempts of one installation before cause-aware rechecks take over.
 */
const TECHNICAL_ATTEMPTS = 2;

/**
 * Recheck while another engine of a shared installation is busy or updating it.
 */
const SHARED_RECHECK_MS = 10 * 60_000;

/**
 * How long a finished update stays in the task inventory as completed/failed history.
 */
const RECENT_OUTCOME_MS = 7 * 24 * 3_600_000;

/**
 * Finished runs kept as the system task's own evidence (it has no project trace directory).
 */
const RUN_HISTORY = 10;

/**
 * Offer the ordinary queue the first chance to go idle, then make an explicit maintenance window.
 */
const MAINTENANCE_AFTER_MS = 6 * 3_600_000;

/** Recheck active units, peer policies and operator intent while admissions are held. */
const DRAIN_POLL_MS = 1_000;

/**
 * Progress of the self-update system task (words of the view, not a wire enum of the lifecycle).
 *
 * @private engine self-update
 */
export type EngineUpdatePhase = 'idle' | 'waiting' | 'checking' | 'draining' | 'installing' | 'restarting' | 'verified' | 'failed' | 'recovering' | 'unsupported';

/**
 * Allowlisted progress for remote clients. Do not copy host errors, commands or other projects' paths here.
 * @private engine self-update progress
 */
export type EngineUpdateProgress = {
    readonly reason: 'waiting' | 'paused' | 'setup' | 'checking' | 'draining' | 'shared-work' | 'shared-policy' | 'shared-unavailable' | 'shared-update' | 'registry' | 'keep-awake' | 'retry';
    readonly since?: string;
    readonly reserveAt?: string;
    readonly recheckAt?: string;
    readonly activeWork?: number;
};

/** Why a gated installation cannot be changed. Active work can settle in the current window. */
type UpdateDeferral = {
    readonly code: 'shared-work' | 'shared-policy' | 'shared-unavailable' | 'shared-update' | 'registry' | 'keep-awake';
    readonly reason: string;
};

/**
 * One finished update run: its versions, verified or failed outcome and the result or cause.
 */
type EngineUpdateOutcome = { readonly at: string; readonly from: string; readonly to: string; readonly outcome: 'verified' | 'failed'; readonly detail: string };

/**
 * Durable record of the system task (`.ptbk/state/engine-update.json`): what the last lookup found, the run in
 * progress across the replacement restart, failure rechecks and the last outcome.
 */
type EngineUpdateRecord = {
    readonly version: 1;
    /** Last lookup attempt and its result (versions newer than the engine that looked them up). */
    readonly checkedAt?: string;
    readonly published?: readonly string[];
    readonly latest?: string;
    /** Why the last lookup could not decide (offline is unknown, never up to date). */
    readonly lookupProblem?: string;
    readonly nextLookupAt?: string;
    /** When this target appeared, retained separately from the age of the continuous offer. */
    readonly discoveredAt?: string;
    /** Exact release given the next safe maintenance slot by an operator. */
    readonly prioritizedTarget?: string;
    /** One age per uninterrupted automatic offer, even when npm publishes a different target. */
    readonly pending?: { readonly from: string; readonly since: string };
    /**
     * The replacement in progress (it survives the restart that loads the new version). `launchFailure` is set by the
     * supervisor when the restarted version exited before it served the project and the previous one was restored.
     */
    readonly run?: { readonly from: string; readonly target: string; readonly installation: string; readonly scope: string; readonly phase: 'installing' | 'restarting'; readonly startedAt: string; readonly launchFailure?: string; readonly lease?: string };
    /** Consecutive failed runs, their last cause and the next automatic recheck. */
    readonly failures?: number;
    readonly failure?: string;
    readonly nextAttemptAt?: string;
    /** A temporary condition the next attempt waits for (shared installation busy, another update running). */
    readonly deferral?: { readonly code?: UpdateDeferral['code']; readonly reason: string; readonly until: string };
    readonly lastOutcome?: EngineUpdateOutcome;
    /** Recent finished runs, oldest first (bounded; the attributable evidence of the definition's runs). */
    readonly runs?: readonly EngineUpdateOutcome[];
    /**
     * Releases whose declared Node.js requirement this host's Node.js (`node`) does not meet: skipped before
     * installation, and reconsidered once the engine runs on another Node.js.
     */
    readonly incompatible?: readonly { readonly version: string; readonly requirement: string; readonly node: string }[];
};

/**
 * The self-update state every client shows (System page, task inventory and API).
 *
 * @private engine self-update
 */
export type EngineUpdateView = {
    /** The saved policy and where it comes from (`default`, `ptbk.json`, ...). */
    readonly policy: UpdatePolicy & { readonly source: string };
    readonly current: string;
    readonly installation: { readonly scope: string; readonly root: string };
    readonly phase: EngineUpdatePhase;
    /** Human explanation of the current phase. */
    readonly reason: string;
    readonly progress?: EngineUpdateProgress;
    readonly latest?: string;
    readonly target?: string;
    /** Channel-eligible newer release, even when automatic installation is off or unsupported. */
    readonly available?: string;
    readonly checkedAt?: string;
    readonly nextLookupAt?: string;
    readonly lookupProblem?: string;
    readonly failure?: string;
    readonly nextAttemptAt?: string;
    readonly lastOutcome?: EngineUpdateRecord['lastOutcome'];
    /** Whether this engine can run automatic updates at all (supported installation and placement). */
    readonly isSupported: boolean;
    /** A supported pending update can be prioritized, subject to the same installation checks. */
    readonly canPrioritize: boolean;
    /** The selected release has priority over new background work. */
    readonly prioritized: boolean;
};

/** Local operator's receipt for a request, not a claim that the engine already updated. @private engine self-update */
export type EngineUpdateRequest = { readonly applied: boolean; readonly outcome: string; readonly version?: string };

/**
 * What the agenda provides to the updater.
 *
 * @private engine self-update
 */
export type EngineUpdaterOptions = {
    readonly project: Project;
    readonly env: NodeJS.ProcessEnv;
    readonly mode: 'daemon' | 'foreground' | 'maintenance';
    /** The live effective policy and its source. */
    readonly policy: () => UpdatePolicy & { readonly source: string };
    /** Local reasons not represented by the package updater itself. */
    readonly work?: () => { readonly active: number; readonly paused: boolean; readonly setupBlocked: boolean };
    readonly log: (text: string, level?: 'info' | 'warning' | 'error') => void;
    /** Notifies views of a change. */
    readonly changed: () => void;
    /** Wakes the agenda loop (a lookup it did not start found something to decide). */
    readonly wake?: () => void;
    /** Commits project files changed by the update as a system operation (`engine.update`, no agent); undefined when nothing was committed. */
    readonly commit: (paths: readonly string[], summary: string) => Promise<string | undefined>;
    /** Test seams: the running installation and version. */
    readonly installation?: InstallationInfo;
    readonly version?: string;
};

/**
 * The engine-owned self-update: one low-priority **system task** without a project Book. The engine looks up releases
 * (bounded, best-effort), selects a target under the project's `updates` policy, and only when it has free hands
 * replaces the installation it actually runs from, verifies the result and restarts into the new version while keeping
 * the latest manual pause. A failed installation restores the previous version and is rechecked later.
 *
 * The host service never decides updates; a shared global installation is replaced only when every associated project's
 * policy permits the same target and its other live engines are not working.
 *
 * @private engine self-update
 */
export class EngineUpdater {
    private record: EngineUpdateRecord = { version: 1 };
    /** Persist lookups and operator decisions in order even when their writes overlap. */
    private readonly stateWrites = new Mutex();
    private phase: EngineUpdatePhase = 'idle';
    /** A periodic and an impatient local caller share the same in-flight npm lookup. */
    private lookupInFlight?: Promise<void>;
    private running = false;
    /** A one-off approval for exactly this release, never persisted as permission for another update. */
    private requestedTarget?: string;
    private readonly startedAt = Date.now();
    private readonly installation: InstallationInfo;
    private readonly gate: InstallationUpdateGate;
    private readonly current: string;
    /** The version the saved configuration requires (`promptbookVersion` newer than this engine), if any. */
    private minimum?: string;
    /** The update restart that loaded this version, verified once this engine actually serves the project. */
    private loadedRun?: NonNullable<EngineUpdateRecord['run']>;

    public constructor(private readonly options: EngineUpdaterOptions) {
        this.installation = options.installation ?? detectInstallation();
        this.gate = new InstallationUpdateGate(this.installation.root, options.env);
        this.current = options.version ?? ENGINE_VERSION;
    }

    /** Path of the durable record. */
    private get path(): string {
        return join(this.options.project.runtime.state, 'engine-update.json');
    }

    /** Saves the record (a failed save is reported, the update then stays in memory only). */
    private async save(changes: Partial<Omit<EngineUpdateRecord, 'version'>>): Promise<void> {
        this.record = { ...this.record, ...changes, version: 1 };
        try {
            await this.stateWrites.run(() => writeJsonAtomic(this.path, this.record));
        } catch (error) {
            this.options.log(`The engine update state could not be saved: ${errorMessage(error)}`, 'warning');
        }
        this.options.changed();
    }

    /** Why this engine cannot run automatic updates, if it cannot. */
    private get limitation(): string | undefined {
        if (this.options.env.PTBK_ANDROID_NODE) return 'Install a newer Promptbook APK from GitHub Releases to update the Android engine.';
        if (this.options.mode === 'maintenance') return 'A maintenance operation never updates the engine.';
        if (this.installation.scope === 'bundled') return 'This engine is bundled with the desktop app. Use Check for updates in Promptbook to download the matching installer.';
        if (this.installation.scope === 'development') return 'This engine runs from a source checkout; update it by pulling and rebuilding the checkout.';
        if (this.installation.scope === 'npx') return 'This engine runs from the transient npx cache; install ptbk locally or globally for automatic updates.';
        if (this.options.mode === 'foreground') return 'A foreground engine cannot replace its own loaded code; the background service (`ptbk start`) updates itself.';
        return undefined;
    }

    /**
     * Loads the record and settles a replacement that was in progress when the previous process ended. The restart into
     * the target is only verified once this process actually serves the project ({@link confirmServing}); a restored
     * previous version records the failed launch and commits its restored package files.
     */
    public async load(): Promise<void> {
        const saved = await readJsonIfExists<EngineUpdateRecord>(this.path).catch(() => undefined);
        if (saved?.version === 1) this.record = saved;
        const run = this.record.run;
        if (!run) return;
        if (compareVersions(this.current, run.target) === 0) {
            this.loadedRun = run;
            this.phase = 'restarting';
            return;
        }
        if (run.phase === 'installing' && compareVersions(this.current, run.from) === 0) {
            // The previous process ended during the installation: check what is on disk and repair it before work.
            await this.restoreIfBroken(run.from);
        }
        if (run.launchFailure && compareVersions(this.current, run.from) === 0) {
            const sha = await this.commitPackageFiles(`Restore Promptbook engine ${run.from} after ${run.target} failed to start`);
            if (sha) this.options.log(`Committed the restored package files (${sha.slice(0, 8)}).`);
        }
        const detail = run.launchFailure ?? (run.phase === 'restarting' ? `The restart loaded ptbk ${this.current} instead of ${run.target}.` : `The installation of ptbk ${run.target} was interrupted.`);
        this.options.log(`Engine update did not complete: ${detail} It is rechecked automatically.`, 'warning');
        await this.fail(detail, run.from, run.target);
        if (run.lease) this.gate.release(run.lease);
    }

    /**
     * The replacement serves the project (its control endpoint and process record exist and the agenda runs): only now
     * is the update restart that loaded it verified. A replacement that exits earlier is restored by the supervisor.
     */
    public async confirmServing(): Promise<void> {
        const run = this.loadedRun;
        if (!run) return;
        this.loadedRun = undefined;
        this.phase = 'verified';
        this.options.log(`Engine update verified: ptbk ${run.from} → ${run.target} is loaded and serving this project.`);
        await this.save({ run: undefined, pending: undefined, failures: 0, failure: undefined, nextAttemptAt: undefined, deferral: undefined, ...this.finished({ at: new Date().toISOString(), from: run.from, to: run.target, outcome: 'verified', detail: `Installed into the ${run.scope} installation, restarted and serving the project.` }) });
        try {
            await this.restartPeers();
        } finally {
            if (run.lease) this.gate.release(run.lease);
        }
    }

    /**
     * Asks the other live engines of this installation, still running older loaded code, to restart into the verified
     * version once their active work settles (each keeps its manual pause). A release that cannot start is restored
     * before any of them is asked, so it never takes the other projects down.
     */
    private async restartPeers(): Promise<void> {
        const peers = await readRegistry(this.options.env).then((registry) => registry.entries.filter((entry) => entry.installation === this.installation.root && entry.projectRoot !== this.options.project.root)).catch(() => []);
        await Promise.all(peers.map(async (peer) => {
            if (peer.engineVersion && compareVersions(peer.engineVersion, this.current) === 0) return;
            const engine = await verifyEngine(peer, this.options.env).catch(() => undefined);
            if (engine?.status !== 'live') return;
            // Engines that predate the update restart keep their loaded version until their own next start.
            await engine.client
                .request('update-restart', {}, 5000)
                .then(() => this.options.log(`Asked the engine of ${peer.projectRoot} to restart into ptbk ${this.current}.`))
                .catch(() => this.options.log(`${peer.projectRoot} keeps ptbk ${peer.engineVersion ?? 'its version'} loaded until its next start.`));
        }));
    }

    /** Commits the owner project's package files of a local installation as a system operation (undefined when nothing was committed). */
    private async commitPackageFiles(summary: string): Promise<string | undefined> {
        if (this.installation.scope !== 'local' || !this.installation.ownerProject) return undefined;
        const paths: string[] = [];
        for (const name of ['package.json', 'package-lock.json', 'npm-shrinkwrap.json']) if (await pathExists(join(this.installation.ownerProject, name))) paths.push(join(this.installation.ownerProject, name));
        return await this.options.commit(paths, summary).catch((error: unknown) => {
            this.options.log(`The package files could not be committed yet: ${errorMessage(error)}`, 'warning');
            return undefined;
        });
    }

    /**
     * The project's saved configuration needs at least this version (an older engine never downgrades it): an update the
     * saved policy already allows is the fix and needs no confirmation; anything else is reported as the real constraint.
     */
    public requireAtLeast(version: string | undefined): void {
        if (version === this.minimum) return;
        this.minimum = version;
        // Look up at once instead of waiting for the regular interval.
        if (version) void this.lookupIfDue(true)?.then(() => this.options.wake?.());
        this.options.changed();
    }

    /** The current selection under the live policy and the last known published versions (compatible with the minimum). */
    private selection(offer = false, versions = this.record.published ?? []): UpdateSelection {
        const policy = this.options.policy();
        // A release this host's Node.js cannot run is never a candidate (an older compatible one still can be).
        const skipped = new Set(this.skippedReleases(versions).map((entry) => entry.version));
        const published = versions.filter((version) => !skipped.has(version));
        if (!offer && this.requestedTarget && published.includes(this.requestedTarget)) {
            const requested = this.selectAdmitted([this.requestedTarget], { ...policy, isAutoUpdateEnabled: true });
            if (requested.target) return requested;
        }
        return this.selectAdmitted(published, offer ? { ...policy, isAutoUpdateEnabled: true } : policy);
    }

    /** Applies the version channel, project range and minimum compatible version to a set of published versions. */
    private selectAdmitted(published: readonly string[], policy: UpdatePolicy): UpdateSelection {
        if (!this.minimum) return selectUpdate(this.current, published, policy);
        const selection = selectCompatibleUpdate(this.current, published, policy, this.minimum);
        if (selection.target) return selection;
        const why = selection.reason.replace(/\.$/, '');
        return { reason: `This project's configuration needs ptbk ${this.minimum} or newer, but ${why.charAt(0).toLowerCase()}${why.slice(1)}. The project is kept as it is (never downgraded).`, constraint: selection.constraint ?? 'none' };
    }

    /** Published releases skipped because they declare a Node.js requirement this engine's Node.js does not meet. */
    private skippedReleases(published = this.record.published ?? []): readonly { readonly version: string; readonly requirement: string; readonly node: string }[] {
        return (this.record.incompatible ?? []).filter((entry) => entry.node === process.versions.node && published.includes(entry.version));
    }

    /** One continuous automatic offer survives both newer releases and a restart into the same version. */
    public async reconcilePending(): Promise<void> {
        const pending = this.record.pending;
        const offered = !this.limitation && this.options.policy().isAutoUpdateEnabled && this.selection(true).target;
        if (offered && (pending?.from !== this.current || !Number.isFinite(Date.parse(pending.since)))) {
            await this.save({ pending: { from: this.current, since: new Date().toISOString() } });
        } else if (!offered && pending) {
            await this.save({ pending: undefined });
        }
    }

    /** When this offer is entitled to reserve a window. This is not a forced install deadline. */
    private get reserveAt(): number | undefined {
        const pending = this.record.pending;
        const since = pending?.from === this.current ? Date.parse(pending.since) : NaN;
        return Number.isFinite(since) ? since + MAINTENANCE_AFTER_MS : undefined;
    }

    /** Prioritized requests and continuously pending automatic offers may start a controlled drain. */
    public get wantsWindow(): boolean {
        return Boolean(this.prioritizedTarget) || (this.reserveAt ?? Infinity) <= Date.now();
    }

    /** Each peer observes the admission gate at its own task/chat claim boundary. */
    public get sharedWindowActive(): boolean {
        return this.installation.scope === 'global' && this.gate.heldByPeer(this.options.project.root);
    }

    /**
     * Verifies before installation that the target's declared Node.js requirement admits this host's Node.js. An
     * incompatible release is remembered as skipped (the next selection may pick an older compatible one); an
     * unanswered registry is a technical problem, never permission to install unverified.
     */
    private async verifyRuntime(target: string): Promise<{ readonly skipped: string } | { readonly problem: string } | undefined> {
        const runtime = await checkReleaseRuntime(this.installation, target, this.options.env, LOOKUP_TIMEOUT_MS);
        if (runtime.problem) return { problem: runtime.problem };
        if (!runtime.incompatible || !runtime.requirement) return undefined;
        const entry = { version: target, requirement: runtime.requirement, node: process.versions.node };
        await this.save({ incompatible: [...(this.record.incompatible ?? []).filter((item) => item.version !== target), entry].slice(-RUN_HISTORY) });
        return { skipped: `${runtime.incompatible}; it is skipped.` };
    }

    /** The pending update is covered by the saved policy or an existing local one-off request. */
    private get prioritizableTarget(): string | undefined {
        if (this.limitation || this.record.lookupProblem) return undefined;
        return this.selection().target;
    }

    /** The prioritized release only while it is still the pending offer. */
    public get prioritizedTarget(): string | undefined {
        const target = this.record.prioritizedTarget;
        return target && target === this.prioritizableTarget ? target : undefined;
    }

    /** The shared view of every client. */
    public view(): EngineUpdateView {
        const policy = this.options.policy();
        const limitation = this.limitation;
        const selection = this.selection();
        const available = this.selection(true).target;
        const prioritizableTarget = this.prioritizableTarget;
        const prioritized = prioritizableTarget !== undefined && prioritizableTarget === this.record.prioritizedTarget;
        const runTarget = this.active || this.phase === 'restarting' ? this.record.run?.target : undefined;
        const target = limitation ? undefined : runTarget === this.current ? undefined : runTarget ?? selection.target;
        const deferral = this.record.deferral && Date.parse(this.record.deferral.until) > Date.now() ? this.record.deferral : undefined;
        const work = this.options.work?.();
        const reserveAt = this.reserveAt;
        let phase = this.phase;
        let reason: string;
        let progressReason: EngineUpdateProgress['reason'] | undefined;
        if (limitation) {
            phase = 'unsupported';
            reason = limitation;
        } else if (this.active || phase === 'restarting') {
            reason = this.runningReason || 'Verifying the restarted engine.';
            if (phase === 'checking' || phase === 'draining') progressReason = phase;
        } else if (this.record.lookupProblem) {
            reason = `Release information is unknown: ${this.record.lookupProblem}`;
            if (target) progressReason = 'registry';
        } else if (phase === 'verified' && !target) reason = `Updated to ptbk ${this.current}.`;
        else if (target) {
            phase = this.record.nextAttemptAt && Date.parse(this.record.nextAttemptAt) > Date.now() ? 'recovering' : 'waiting';
            progressReason = work?.paused ? 'paused' : work?.setupBlocked ? 'setup' : phase === 'recovering' ? 'retry' : deferral?.code ?? 'waiting';
            reason = work?.paused
                ? `ptbk ${target} waits until this engine resumes.`
                : work?.setupBlocked
                  ? `ptbk ${target} waits for the project's workspace or configuration to become usable.`
                  : phase === 'recovering'
                    ? `ptbk ${target} waits for its automatic recheck after a failed update (${this.record.failure ?? 'unknown cause'}).`
                    : deferral
                      ? `ptbk ${target} waits: ${deferral.reason}`
                      : prioritized
                        ? `ptbk ${target} has priority and installs at the next safe maintenance opportunity.`
                        : `ptbk ${target} ${this.requestedTarget === target ? 'was requested once and installs' : 'installs'} when this engine has free hands${reserveAt === undefined ? '' : `, or starts preparing a maintenance window at ${new Date(reserveAt).toISOString()}`}.`;
        } else {
            phase = this.record.failure && this.record.lastOutcome?.outcome === 'failed' ? 'failed' : 'idle';
            reason = available ? `ptbk ${available} is available. Automatic installation is off. Use Install once in System → Engine updates.` : this.record.checkedAt ? this.selection(true).reason : 'No release lookup yet.';
        }
        // A newer release this Node.js cannot run stays visible as skipped instead of silently missing.
        const skipped = target || limitation || this.active ? [] : this.skippedReleases();
        if (skipped.length) reason = `${reason} Skipped: ${skipped.map((entry) => `ptbk ${entry.version} (requires Node.js ${entry.requirement})`).join(', ')}; this engine runs on Node.js ${process.versions.node}.`;
        const recheckAt = progressReason === 'retry' ? this.record.nextAttemptAt : deferral?.until;
        return {
            policy,
            current: this.current,
            installation: { scope: this.installation.scope, root: this.installation.root },
            phase,
            reason,
            ...(progressReason ? {
                progress: {
                    reason: progressReason,
                    ...(reserveAt === undefined ? {} : { since: this.record.pending!.since }),
                    ...(reserveAt === undefined || prioritized ? {} : { reserveAt: new Date(reserveAt).toISOString() }),
                    ...(recheckAt ? { recheckAt } : {}),
                    ...(phase === 'draining' && work ? { activeWork: work.active } : {}),
                },
            } : {}),
            isSupported: !limitation,
            canPrioritize: !this.replacing && !prioritized && prioritizableTarget !== undefined,
            prioritized,
            ...(this.record.checkedAt && !this.record.lookupProblem ? { latest: available ?? this.current } : {}),
            ...(target ? { target } : {}),
            ...(available ? { available } : {}),
            ...(this.record.checkedAt ? { checkedAt: this.record.checkedAt } : {}),
            ...(this.nextLookupAt() ? { nextLookupAt: new Date(this.nextLookupAt()!).toISOString() } : {}),
            ...(this.record.lookupProblem ? { lookupProblem: this.record.lookupProblem } : {}),
            ...(this.record.failure ? { failure: this.record.failure } : {}),
            ...(this.record.nextAttemptAt ? { nextAttemptAt: this.record.nextAttemptAt } : {}),
            ...(this.record.lastOutcome ? { lastOutcome: this.record.lastOutcome } : {}),
        };
    }

    /** Gives the exact pending release priority over new work without polling npm or overriding the saved policy. */
    public async prioritize(version: string): Promise<boolean> {
        const target = this.prioritizableTarget;
        if (!target || version !== target) return false;
        if (version === this.record.prioritizedTarget) return true;
        if (this.replacing) return false;
        await this.save({ prioritizedTarget: version });
        this.options.wake?.();
        return true;
    }

    /**
     * Approves the exact currently offered release under manual policy and gives it the next safe maintenance slot.
     * The browser has already verified the operator; never select a different release or alter the saved policy.
     * Installation still rechecks the registry, runtime compatibility, active work and shared installation peers.
     */
    public async requestPrioritizedInstall(version: string): Promise<boolean> {
        if (this.limitation || !this.record.checkedAt || this.record.lookupProblem || this.options.policy().isAutoUpdateEnabled) return false;
        if (this.requestedTarget === version && this.prioritizedTarget === version) return true;
        if (this.replacing) return false;
        if (this.selection(true).target !== version || this.selection().target !== undefined) return false;
        this.requestedTarget = version;
        await this.save({ prioritizedTarget: version });
        this.options.wake?.();
        return true;
    }

    /** Queues a locally approved update on the same maintenance path as automatic updates. */
    public async requestInstall(): Promise<EngineUpdateRequest> {
        const limitation = this.limitation;
        if (limitation) throw new PtbkError('This installation cannot update itself.', { kind: 'unsupported', reason: limitation });
        if (this.replacing) return { applied: false, outcome: 'An engine update is already in progress.' };
        await this.lookupIfDue(true);
        if (this.replacing) return { applied: false, outcome: 'An engine update is already in progress.' };
        if (this.record.lookupProblem) throw new PtbkError('Could not check npm for a new engine version.', { kind: 'technical', reason: this.record.lookupProblem });
        const { target, reason } = this.selection(true);
        if (!target) return { applied: false, outcome: reason };
        this.requestedTarget = target;
        this.options.changed();
        this.options.wake?.();
        return { applied: true, version: target, outcome: `Queued ptbk ${this.current} → ${target}. It installs when the engine is running and idle. The automatic update setting is unchanged.` };
    }

    /** A run already owns the maintenance boundary or is waiting for its replacement process. */
    private get replacing(): boolean {
        return this.running || this.phase === 'restarting';
    }

    /** Explanation of the running phase. */
    private runningReason = '';

    /**
     * Whether clients see a run in progress. It ends as soon as the run's failure is recorded, while `running` still
     * guards against a second run until the installation lock is released; otherwise a snapshot in between shows the
     * recorded failure with the stale running phase instead of its scheduled recheck.
     */
    private active = false;

    /**
     * The system task in the shared task inventory: a pending/running update, or the last outcome as recent history.
     * It has no source (no Book actions) and names its actual executor. The title names the current run; the
     * definition, the retry after failed runs and the recent runs keep definition, run and retry distinct.
     */
    public inventoryItem(): TaskInventoryItem | undefined {
        const view = this.view();
        const runs: TaskRunView[] = (this.record.runs ?? (this.record.lastOutcome ? [this.record.lastOutcome] : []))
            .map((run) => ({ at: run.at, title: `${run.from} → ${run.to}`, outcome: run.outcome === 'verified' ? ('completed' as const) : ('failed' as const), detail: run.detail }))
            .reverse();
        const common = {
            ref: ENGINE_UPDATE_REF,
            priority: view.prioritized ? PRIORITIZED_UPDATE_PRIORITY : ENGINE_UPDATE_PRIORITY,
            priorityText: view.prioritized ? 'prioritized (system)' : 'lowest (system)',
            source: '',
            kind: 'engine' as const,
            // Engine-owned maintenance is supporting work of every project.
            purpose: 'operational' as const,
            executor: 'Promptbook engine (deterministic update, no agent)',
            origin: 'system: engine self-update',
            definition: ENGINE_UPDATE_DEFINITION,
            ...(runs.length ? { runs } : {}),
        };
        if (view.target || this.active) {
            const target = view.target ?? this.record.run?.target ?? '';
            const readiness = this.active ? 'active' : view.phase === 'recovering' ? 'waiting-until' : 'not-ready';
            const retry = this.record.failures ?? 0;
            const updatedAt = this.record.run?.startedAt ?? [runs[0]?.at, this.record.discoveredAt].filter((at): at is string => Boolean(at)).sort().at(-1) ?? view.progress?.since ?? view.checkedAt;
            return { ...common, title: `Update Promptbook ${view.current} → ${target}`, readiness, reason: view.reason, updatedAt, doneCount: runs.filter((run) => run.outcome === 'completed').length, ...(retry ? { retry } : {}), ...(view.phase === 'recovering' && view.nextAttemptAt ? { until: view.nextAttemptAt } : {}) };
        }
        const last = view.lastOutcome;
        if (last && Date.now() - Date.parse(last.at) <= RECENT_OUTCOME_MS) {
            return { ...common, title: `Update Promptbook ${last.from} → ${last.to}`, readiness: last.outcome === 'verified' ? 'done' : 'failed', reason: last.detail, lastDone: last.at, doneCount: runs.filter((run) => run.outcome === 'completed').length };
        }
        return undefined;
    }

    /**
     * Finished runs as results, newest first: the system task shares the results feed with ordinary task outcomes
     * (one event model), attributed to its definition instead of an agent or a trace.
     */
    public resultViews(): ResultView[] {
        return (this.record.runs ?? (this.record.lastOutcome ? [this.record.lastOutcome] : []))
            .map((run) => ({ ref: ENGINE_UPDATE_REF, title: `Update Promptbook ${run.from} → ${run.to}`, outcome: run.outcome === 'verified' ? 'completed' : 'failed', summary: run.detail, endedAt: run.at, attempts: 1, kind: 'engine' }))
            .reverse();
    }

    /** The system task in the queue summary (only while pending or running). */
    public queueItem(): QueueItemView | undefined {
        const item = this.inventoryItem();
        if (!item || item.readiness === 'done' || item.readiness === 'failed') return undefined;
        return { ref: item.ref, title: item.title, readiness: item.readiness, reason: item.reason, priority: item.priority, priorityText: item.priorityText, source: '', origin: item.origin, kind: 'engine', purpose: 'operational', executor: item.executor, ...(item.until ? { until: item.until } : {}) };
    }

    /** When the next release lookup is due (undefined when lookups do not apply). */
    public nextLookupAt(): number | undefined {
        if (this.options.mode === 'maintenance' || this.options.env.PTBK_ANDROID_NODE) return undefined;
        if (this.record.nextLookupAt) return Math.max(Date.parse(this.record.nextLookupAt), this.startedAt + FIRST_LOOKUP_DELAY_MS);
        return this.startedAt + FIRST_LOOKUP_DELAY_MS;
    }

    /** While looking up, the completion already wakes the agenda, so there is no second deadline to wait for. */
    public lookupWakeAt(): number | undefined {
        return this.lookupInFlight ? undefined : this.nextLookupAt();
    }

    /** The next time the agenda should wake for this task (a lookup or a recheck). */
    public wakeAt(): number | undefined {
        const reserveAt = this.reserveAt;
        const now = Date.now();
        const times = [
            this.lookupWakeAt(),
            reserveAt,
            this.record.nextAttemptAt ? Date.parse(this.record.nextAttemptAt) : undefined,
            this.record.deferral ? Date.parse(this.record.deferral.until) : undefined,
        ].filter((time): time is number => time !== undefined && Number.isFinite(time) && time > now);
        return times.length ? Math.min(...times) : undefined;
    }

    /** Starts a due lookup in the background (never blocks the agenda loop); `force` checks now. */
    public lookupIfDue(force = false): Promise<void> | undefined {
        if (this.lookupInFlight) return force ? this.lookupInFlight : undefined;
        if (!force && (this.nextLookupAt() ?? Infinity) > Date.now()) return undefined;
        if (this.options.mode === 'maintenance' || this.options.env.PTBK_ANDROID_NODE) return undefined;
        this.lookupInFlight = this.lookup().finally(() => {
            this.lookupInFlight = undefined;
        });
        return this.lookupInFlight;
    }

    /** One lookup: remembers newer published versions and announces a newly selected target. */
    private async lookup(): Promise<void> {
        const previous = this.view().available;
        const found = await publishedEngineVersions(this.installation, this.options.env, LOOKUP_TIMEOUT_MS);
        const now = Date.now();
        if (!found.versions) {
            await this.save({ checkedAt: new Date(now).toISOString(), lookupProblem: found.problem, nextLookupAt: new Date(now + LOOKUP_RETRY_MS).toISOString() });
            return;
        }
        const newer = found.versions.filter((version) => (compareVersions(version, this.current) ?? 0) > 0);
        const latest = selectUpdate(this.current, found.versions, { ...this.options.policy(), isAutoUpdateEnabled: true }).target ?? this.current;
        const prioritizedTarget = this.selection(false, newer).target === this.record.prioritizedTarget ? this.record.prioritizedTarget : undefined;
        await this.save({ checkedAt: new Date(now).toISOString(), published: newer, latest, lookupProblem: undefined, nextLookupAt: new Date(now + LOOKUP_INTERVAL_MS).toISOString(), prioritizedTarget });
        await this.reconcilePending();
        const target = this.view().available;
        if (target && target !== previous) {
            await this.save({ discoveredAt: new Date(now).toISOString() });
            this.options.log(`Engine update available: ptbk ${this.current} → ${target}. ${this.limitation ?? (this.options.policy().isAutoUpdateEnabled ? 'It installs when this engine has free hands or starts a maintenance window after six hours.' : 'Automatic installation is off. Run ptbk update to install it once.')}`);
        }
    }

    /**
     * Whether maintenance can be scheduled, subject to the agenda's active-work and lifecycle boundaries.
     */
    public get isDue(): boolean {
        if (this.replacing || this.limitation) return false;
        if (this.record.lookupProblem || !this.selection().target) return false;
        const now = Date.now();
        if (this.record.nextAttemptAt && Date.parse(this.record.nextAttemptAt) > now) return false;
        if (this.record.deferral && Date.parse(this.record.deferral.until) > now && !(this.record.deferral.code === 'shared-work' && this.wantsWindow)) return false;
        return true;
    }

    /** Version currently on disk in the running installation (undefined when unreadable). */
    private async installedVersion(): Promise<string | undefined> {
        try {
            const manifest = JSON.parse(await readFile(join(this.installation.root, 'package.json'), 'utf8')) as { name?: string; version?: string };
            return manifest.name === 'ptbk' && typeof manifest.version === 'string' ? manifest.version : undefined;
        } catch {
            return undefined;
        }
    }

    /** Installs one exact version into exactly the running installation (dependency placement preserved). */
    private async install(version: string): Promise<void> {
        await installEngineVersion(this.installation, version, {
            env: this.options.env,
            timeoutMs: INSTALL_TIMEOUT_MS,
            onOutput: (line) => {
                if (line.trim()) this.runningReason = `Installing ptbk ${version}: ${line.trim().slice(0, 160)}`;
            },
        });
    }

    /** Reinstalls `version` when the installation on disk is no longer exactly it (a failed or interrupted replacement). */
    private async restoreIfBroken(version: string): Promise<string | undefined> {
        if ((await this.installedVersion()) === version) return undefined;
        this.options.log(`Restoring ptbk ${version} in the ${this.installation.scope} installation after an incomplete update.`, 'warning');
        try {
            await this.install(version);
        } catch (error) {
            return `Restoring ptbk ${version} failed too: ${errorMessage(error)}`;
        }
        return (await this.installedVersion()) === version ? undefined : `The installation does not report ptbk ${version} after restoring it.`;
    }

    /** Record changes of one finished run: the last outcome and the bounded run history. */
    private finished(outcome: EngineUpdateOutcome): Pick<EngineUpdateRecord, 'lastOutcome' | 'runs'> {
        return { lastOutcome: outcome, runs: [...(this.record.runs ?? []), outcome].slice(-RUN_HISTORY) };
    }

    /** Records a failed run with its cause-aware recheck (backing off; never a question). */
    private async fail(detail: string, from: string, to: string): Promise<void> {
        const failures = (this.record.failures ?? 0) + 1;
        // Shared progressive waiting: growing, capped rechecks (never a tight loop or a "try again?" question); the
        // successful update-check cadence is separate.
        const delay = progressiveDelay(WAITING_POLICIES.updateRecovery, failures);
        this.phase = 'failed';
        this.active = false;
        await this.save({ run: undefined, failures, failure: detail, nextAttemptAt: new Date(Date.now() + delay).toISOString(), deferral: undefined, ...this.finished({ at: new Date().toISOString(), from, to, outcome: 'failed', detail }) });
    }

    /** Defers the next attempt for a temporary condition (not a failure). */
    private async defer(blocker: UpdateDeferral): Promise<void> {
        this.options.log(`Engine update deferred: ${blocker.reason}`);
        await this.save({ deferral: { ...blocker, until: new Date(Date.now() + SHARED_RECHECK_MS).toISOString() } });
    }

    /**
     * Why a shared global installation cannot be replaced by `target` now: a project using it whose policy does not
     * permit the same target (a pin blocks everyone), or another live engine on it that is working.
     */
    private async sharedBlocker(target: string): Promise<UpdateDeferral | undefined> {
        if (this.installation.scope !== 'global') return undefined;
        const self = this.options.project.root;
        const [known, registry] = await Promise.all([readKnownProjects(this.options.env), readRegistry(this.options.env)]);
        if (known.problem || registry.problem) return { code: 'shared-unavailable', reason: known.problem ?? registry.problem! };
        const roots = new Set<string>();
        for (const entry of known.entries) if ((entry.lastRun?.installation ?? entry.installation) === this.installation.root && entry.projectRoot !== self) roots.add(entry.projectRoot);
        const peers = registry.entries.filter((entry) => entry.installation === this.installation.root && entry.projectRoot !== self);
        for (const entry of peers) roots.add(entry.projectRoot);
        for (const root of roots) {
            const file = await readProjectConfigFile(projectAt(root)).catch(() => undefined);
            if (!file) return { code: 'shared-unavailable', reason: `the update policy of ${root} cannot be read.` };
            if (!file.exists) continue;
            const policy = updatePolicyOf(interpretConfig(file));
            if (!policyPermits(policy, this.current, target)) {
                return { code: 'shared-policy', reason: `the shared global installation also serves ${root}, whose update policy (${policy.isAutoUpdateEnabled ? `updates.versionRange ${policy.versionRange ?? 'default'}` : 'automatic updates off'}) does not permit ptbk ${target}.` };
            }
        }
        const blockers = await Promise.all(peers.map(async (entry): Promise<UpdateDeferral | undefined> => {
            const engine = await verifyEngine(entry, this.options.env).catch(() => undefined);
            if (engine?.status === 'ended') return;
            const state = engine?.status === 'live' ? await engine.client.request<{ readonly held: boolean; readonly busy: boolean }>('update-window', {}, 3000).catch(() => undefined) : undefined;
            if (!state?.held) return { code: 'shared-unavailable', reason: `the shared engine of ${entry.projectRoot} could not confirm the maintenance window. It may need to be restarted before this installation can be updated.` };
            if (state.busy) return { code: 'shared-work', reason: `another engine on the shared installation (${entry.projectRoot}) is finishing work.` };
        }));
        return blockers.find((blocker) => blocker && blocker.code !== 'shared-work') ?? blockers.find(Boolean);
    }

    /**
     * Runs the claimed update: revalidates the policy and the release, coordinates with the installation's other users,
     * installs the exact target, verifies it on disk, commits changed project package files as a system operation and
     * requests the restart that loads it. Anything short of a verified installation restores the previous version and
     * schedules a recheck. `stillFree` is asked again right before the installation; `restart` must keep manual intent;
     * `handoff` says why keep-awake protection could not be carried through the restart now.
     */
    public async run(hooks: { readonly reserve: boolean; readonly canContinue: () => boolean; readonly stillFree: () => boolean; readonly restart: () => void; readonly handoff?: () => Promise<string | undefined> }): Promise<void> {
        if (this.running) return;
        this.running = true;
        this.active = true;
        this.phase = 'checking';
        this.runningReason = 'Checking the release and the update policy.';
        this.options.changed();
        let lease: string | undefined;
        let handedOff = false;
        try {
            await this.lookupIfDue(true);
            if (this.record.lookupProblem) {
                this.phase = 'waiting';
                return;
            }
            const target = this.selection().target;
            if (!target) {
                this.requestedTarget = undefined;
                this.phase = 'idle';
                return;
            }
            if (!hooks.stillFree()) {
                this.phase = 'waiting';
                return;
            }
            // The release must be able to run here before anything is replaced.
            const runtime = await this.verifyRuntime(target);
            if (runtime && 'skipped' in runtime) {
                this.phase = 'idle';
                if (this.requestedTarget === target) this.requestedTarget = undefined;
                await this.reconcilePending();
                this.options.log(`Engine update: ${runtime.skipped} ptbk ${this.current} stays in place.`, 'warning');
                return;
            }
            if (runtime) {
                this.phase = 'waiting';
                await this.defer({ code: 'registry', reason: runtime.problem });
                return;
            }
            lease = await this.gate.acquire(this.options.project.root);
            if (!lease) {
                this.phase = 'waiting';
                await this.defer({ code: 'shared-update', reason: 'another engine is updating this installation.' });
                return;
            }
            // The local and shared admission gates are already closed. Do not wait for the queue to empty: only
            // work admitted before the gates closed must reach its ordinary completion/checkpoint boundary.
            while (true) {
                if (!hooks.canContinue() || this.selection().target !== target || this.record.lookupProblem || !this.gate.owns(lease)) {
                    this.phase = 'waiting';
                    return;
                }
                const blocker = await this.sharedBlocker(target);
                if (blocker && (!hooks.reserve || blocker.code !== 'shared-work')) {
                    this.phase = 'waiting';
                    await this.defer(blocker);
                    return;
                }
                if (!blocker && hooks.stillFree()) break;
                if (!hooks.reserve) {
                    this.phase = 'waiting';
                    return;
                }
                const reason = blocker
                    ? `Preparing the ptbk ${target} maintenance window: ${blocker.reason} New work remains queued.`
                    : `Preparing the ptbk ${target} maintenance window: waiting for active tasks and chats to settle. New work remains queued.`;
                if (this.phase !== 'draining' || this.runningReason !== reason) {
                    this.phase = 'draining';
                    this.runningReason = reason;
                    this.options.changed();
                }
                await new Promise<void>((resolve) => setTimeout(resolve, DRAIN_POLL_MS));
            }
            this.phase = 'checking';
            this.runningReason = 'Rechecking the installation before replacement.';
            this.options.changed();
            // Keep-awake continuity is part of the safe replacement boundary: a closed-lid Mac must not sleep before
            // the replacement takes over, so the update waits (and says why) instead of installing.
            const handoffProblem = await hooks.handoff?.().catch((error: unknown) => errorMessage(error));
            if (handoffProblem) {
                this.phase = 'waiting';
                await this.defer({ code: 'keep-awake', reason: `keep awake: ${handoffProblem.replace(/\.$/, '')}.` });
                return;
            }
            const blocker = await this.sharedBlocker(target);
            if (blocker) {
                this.phase = 'waiting';
                await this.defer(blocker);
                return;
            }
            const from = this.current;
            const onDisk = await this.installedVersion();
            if (!hooks.stillFree() || this.selection().target !== target || this.record.lookupProblem || !this.gate.owns(lease)) {
                this.phase = 'waiting';
                return;
            }
            this.requestedTarget = undefined;
            await this.save({
                run: {
                    from, target, installation: this.installation.root, scope: this.installation.scope,
                    phase: 'installing', startedAt: new Date().toISOString(),
                    ...(this.installation.scope === 'global' ? { lease } : {}),
                },
                deferral: undefined,
                prioritizedTarget: undefined,
            });
            this.phase = 'installing';
            this.runningReason = `Installing ptbk ${target} into the ${this.installation.scope} installation.`;
            this.options.log(`Engine update: installing ptbk ${from} → ${target} into the ${this.installation.scope} installation ${this.installation.root}.`);
            // Another engine of the same installation may already have installed it: then only the restart remains.
            if (onDisk !== target) {
                let failure: string | undefined;
                for (let attempt = 1; attempt <= TECHNICAL_ATTEMPTS; attempt++) {
                    try {
                        await this.install(target);
                        failure = undefined;
                        break;
                    } catch (error) {
                        failure = errorMessage(error);
                    }
                }
                const installed = await this.installedVersion();
                if (failure || installed !== target) {
                    const detail = failure ? `Installing ptbk ${target} failed: ${failure}` : `The installation reports ptbk ${installed ?? 'nothing readable'} instead of ${target}.`;
                    const restoreProblem = await this.restoreIfBroken(from);
                    this.options.log(`${detail}${restoreProblem ? ` ${restoreProblem}` : ` ptbk ${from} stays in place.`} The update is rechecked automatically.`, 'warning');
                    await this.fail(restoreProblem ? `${detail} ${restoreProblem}` : detail, from, target);
                    return;
                }
            }
            const sha = await this.commitPackageFiles(`Update Promptbook engine ${from} → ${target}`);
            if (sha) this.options.log(`Committed the updated package files (${sha.slice(0, 8)}).`);
            if (this.installation.scope === 'global' && !(await this.gate.handoff(lease))) throw new Error('The shared installation lost its maintenance lease.');
            await this.save({ run: { ...this.record.run!, phase: 'restarting' } });
            this.phase = 'restarting';
            this.runningReason = `Restarting to load ptbk ${target}.`;
            // Other engines of this installation restart only once the replacement serves this project (confirmServing).
            this.options.log(`Engine update: ptbk ${target} is installed; restarting to load it (a manual pause is kept).`);
            hooks.restart();
            handedOff = this.installation.scope === 'global';
        } catch (error) {
            const run = this.record.run;
            const target = run?.target ?? this.selection().target ?? '?';
            this.requestedTarget = undefined;
            this.options.log(`Engine update failed: ${errorMessage(error)}`, 'warning');
            if (run) await this.restoreIfBroken(run.from);
            await this.fail(errorMessage(error), this.current, target);
        } finally {
            if (lease && !handedOff) this.gate.release(lease);
            this.running = false;
            this.active = false;
            this.options.changed();
        }
    }
}

/**
 * Supervisor side of an update restart whose new version exited before it served the project: the previous version
 * is reinstalled into the same installation, so the supervisor can start functional code again (with the latest manual
 * intent, not as an unexpected loss). The replacement then records the failed run and its automatic recheck. Returns
 * undefined when no update restart was pending (ordinary crash handling applies), including a second exit after the
 * restore, so it never loops.
 *
 * @private engine self-update
 */
export async function restoreFailedUpdateLaunch(project: Project, exitCode: number | null, env: NodeJS.ProcessEnv, installation: InstallationInfo = detectInstallation()): Promise<{ readonly restored: boolean; readonly detail: string } | undefined> {
    const path = join(project.runtime.state, 'engine-update.json');
    const record = await readJsonIfExists<EngineUpdateRecord>(path).catch(() => undefined);
    const run = record?.version === 1 ? record.run : undefined;
    if (!record || !run || run.phase !== 'restarting' || run.launchFailure || run.installation !== installation.root) return undefined;
    const installed = async (): Promise<string | undefined> => {
        const manifest = await readJsonIfExists<{ name?: string; version?: string }>(join(installation.root, 'package.json')).catch(() => undefined);
        return manifest?.name === 'ptbk' ? manifest.version : undefined;
    };
    const exited = `ptbk ${run.target} exited${exitCode === null ? '' : ` with code ${exitCode}`} before it served the project`;
    let problem: string | undefined;
    if ((await installed()) !== run.from) {
        for (let attempt = 1; attempt <= TECHNICAL_ATTEMPTS; attempt++) {
            try {
                await installEngineVersion(installation, run.from, { env, timeoutMs: INSTALL_TIMEOUT_MS });
                problem = undefined;
                break;
            } catch (error) {
                problem = errorMessage(error);
            }
        }
        if (!problem && (await installed()) !== run.from) problem = `the installation does not report ptbk ${run.from} afterwards`;
    }
    const detail = problem ? `${exited}; restoring ptbk ${run.from} failed: ${problem}.` : `${exited}; ptbk ${run.from} was restored into the ${run.scope} installation.`;
    await writeJsonAtomic(path, { ...record, run: { ...run, launchFailure: detail } });
    return { restored: !problem, detail };
}
