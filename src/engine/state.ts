import type { HarnessAvailability, LocalRoute } from '../harness/types.js';
import type { HarnessSessionRecord } from '../harness/sessions.js';
import type { ProgressiveSchedule } from './progressive-waiting.js';
import { appendFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureDirectory, listDirectory, readJsonIfExists, writeJsonAtomic } from '../common/fs.js';
import { Mutex } from '../common/mutex.js';
import { normalizeAgentName } from '../book/references.js';
import { nameKeyPath } from '../tasks/identity.js';
import type { ThinkingLevel } from '../project/config.js';
import { BROWSER_HANDOFF_WAIT, DECISION_WAIT, WALLET_WAIT } from '../tasks/eligibility.js';

/**
 * Phases of the active task's lifecycle, persisted for recovery.
 *
 * @private runtime state
 */
export type ActivePhase = 'claimed' | 'executing' | 'awaiting-user' | 'awaiting-task' | 'checking' | 'finalizing' | 'committing' | 'committed' | 'synchronizing' | 'failed';

/**
 * Kind of automatic/explicit work.
 *
 * @private runtime state
 */
export type WorkKind = 'task' | 'assignment' | 'learning' | 'discovery' | 'intent' | 'maintenance';

/**
 * A task Router judged impossible to execute: blocked until its source changes.
 *
 * @private runtime state
 */
export type RoutingBlock = { readonly reason: string; readonly sourceHash: string; readonly at: string };

/**
 * One created repair task for a problem condition (no duplicate repair for the same unchanged problem).
 *
 * @private runtime state
 */
export type RepairRecord = { readonly fingerprint: string; readonly task: string; readonly at: string };

/**
 * Selected execution configuration.
 *
 * @private runtime state
 */
export type RoutingSelection = {
    /** Agent display name. */
    readonly agent: string;
    /** Harness variant (plugin identifier, e.g. `openai-codex`). */
    readonly harness: string;
    /** Named harness tool instance actually serving the work (same-variant fallback picks it at selection). */
    readonly tool?: string;
    /** Requested model (undefined = harness default). */
    readonly model?: string;
    /** Requested thinking level. */
    readonly thinkingLevel?: ThinkingLevel;
    /** Resolved endpoint of the serving tool: `official`, `local` or a base URL. */
    readonly runtime?: string;
    /** Base URL the harness is pointed at (local/custom endpoints only). */
    readonly baseUrl?: string;
    /** Managed local connection of the serving tool: its runtime binding, applied per invocation. */
    readonly localRoute?: LocalRoute;
    /** Verified execution locality of the selected model through that connection. */
    readonly locality?: 'local' | 'cloud' | 'unknown';
    /** Where each value came from (task/agent/chat MODEL, CLI requirement, plugin default, tool order). */
    readonly sources?: Readonly<Partial<Record<'agent' | 'harness' | 'tool' | 'model' | 'thinkingLevel' | 'runtime', string>>>;
};

/**
 * One attempt in the active record's history.
 *
 * @private runtime state
 */
export type AttemptRecord = {
    /** 1-based attempt number. */
    readonly attempt: number;
    /** Outcome. */
    readonly outcome: string;
    /** Diagnostic text. */
    readonly diagnostic: string;
    /** Trace path (project-relative). */
    readonly trace?: string;
    /** Time (ISO). */
    readonly at: string;
    /** Recurring occurrence of this attempt (ISO). */
    readonly occurrence?: string;
};

/**
 * One cause-aware automatic recheck after an exhausted immediate budget, shared by every domain that schedules them
 * (tasks, chat replies, Chatter's brief): how many rounds ran, the last cause and when the next attempt is due.
 *
 * @private runtime state
 */
export type RecheckSchedule = ProgressiveSchedule;

/**
 * The persisted cause-aware recovery of a failed task: the shared recheck schedule (its conditions are the task source,
 * tools and check) plus the remedies already tried.
 *
 * @private runtime state
 */
export type RecoverySchedule = RecheckSchedule & {
    /** Remedies already tried (newest last, bounded). */
    readonly remedies: readonly string[];
};

/**
 * The cause-aware automatic recheck of a failed chat reply (`.ptbk/state/chat-replies.json`, by chat name): the user's
 * message keeps its owed reply across restarts without anybody being asked to retry it. Its conditions are the tools.
 *
 * @private runtime state
 */
export type ChatReplyRecheck = RecheckSchedule & {
    /** A provider restriction, distinct from an authentication blocker. */
    readonly availability?: HarnessAvailability;
    /** Automatic retries wait for a verified sign-in, including across restarts. */
    readonly aiToolId?: string;
    /** The participant the user addressed in the failed turn (otherwise the chat's main agent replies). */
    readonly agent?: string;
    /** The addressed agent still owes a reply although another agent has already answered the message. */
    readonly followUp?: boolean;
};

/**
 * Agents an accepted chat message explicitly addressed that still owe a reply (`.ptbk/state/chat-addresses.json`).
 *
 * @private engine state
 */
export type ChatAddress = {
    /** Number of messages this routing covers: a reply to an older agent's turn does not answer them for it. */
    readonly upTo: number;
    /** Addressed agents that have not replied yet. */
    readonly agents: readonly string[];
};

/**
 * Bookkeeping of Chatter's project brief (`.ptbk/state/report.json`): the situation the last brief covered (so an
 * unchanged project causes no paid generation), an explicit Refresh waiting for background scheduling, the
 * cause-aware recheck of a failed generation and a saved brief whose commit is still owed.
 *
 * @private runtime state
 */
export type ReportState = {
    /** Fingerprint of significant conditions (blockers, waits, failures, pause) the last brief covered. */
    readonly significant?: string;
    /** Fingerprint of recent results the last brief covered. */
    readonly results?: string;
    /** Explicit Refresh request (ISO), until a successful generation covers it. */
    readonly requestedAt?: string;
    /** Automatic recheck of a failed generation (its conditions are the tools); cleared by a written brief. */
    readonly recheck?: RecheckSchedule;
    /** `report.book` holds a saved brief whose commit failed: only the commit is retried, never the generation. */
    readonly isCommitPending?: boolean;
};

/**
 * Recovery record of one active run (`.ptbk/state/active/<run>.json`); several runs can be active at once.
 *
 * @private runtime state
 */
export type ActiveRecord = {
    /** Schema version. */
    readonly version: 1;
    /** Unique identifier of this execution (commit trailer for crash reconciliation). */
    readonly runId: string;
    /** Task reference. */
    readonly taskRef: string;
    /** Normalized task name: the task's identity (records written by older engines may lack it). */
    readonly taskKey: string;
    /** Task title. */
    readonly taskTitle: string;
    /** Project-relative source path. */
    readonly sourcePath: string;
    /** Markdown section identity. */
    readonly sectionHash?: string;
    /** Recurring occurrence slot (ISO). */
    readonly occurrence?: string;
    /** Work kind. */
    readonly kind: WorkKind;
    /** Current phase. */
    readonly phase: ActivePhase;
    /** Implementation/repair attempts used. */
    readonly attempt: number;
    /** Technical retries used. */
    readonly technicalRetries: number;
    /** Routing in use. */
    readonly routing: RoutingSelection;
    /** Provider resource checkpoint: original execution is retained unless the failed turn demonstrably did no work. */
    readonly availabilityWait?: HarnessAvailability & { readonly recheckAt: string; readonly reason: string; readonly mayReroute: boolean; readonly connectionIdentity?: string };
    /** Dirty paths (project-relative) with content hashes before the task started. */
    readonly preSnapshot: Readonly<Record<string, string | null>>;
    /** Engine-created files belonging to this task (project-relative). */
    readonly createdPaths: readonly string[];
    /** Completion stamp/follow-ups were written. */
    readonly completionApplied: boolean;
    /** Task source before the completion edits and the follow-ups they created (to revert after a failed check). */
    readonly completionBackup?: { readonly source: string; readonly created: readonly string[]; readonly stamped?: string };
    /** Result commit. */
    readonly commitSha?: string;
    /** Chat waiting for the user's reply (agent-authored question of this task). */
    /** Decision Books that must settle before this run resumes. */
    readonly waitingDecisions?: readonly string[];
    readonly waitingChat?: string;
    /** The calling message's 1-based position. Unlike awaitedMessages, unrelated replies do not move it. */
    readonly waitingChatMessage?: number;
    /** Pending Wallet login request (protected owner input) this run waits for, instead of a chat reply. */
    readonly waitingWallet?: string;
    /** A task-bound browser handoff checkpoint; an unknown session after restart never implies return. */
    readonly waitingBrowser?: string;
    /**
     * Prerequisite tasks (names) this run created and waits for in the `awaiting-task` phase: it resumes once they are
     * completed (no person is asked; its task Book also declares them through `TASK DEPENDS ON`).
     */
    readonly waitingTasks?: readonly string[];
    /** Message count of that chat when the question was asked: a later User message is the reply. */
    readonly awaitedMessages?: number;
    /**
     * The User message (1-based position) routed to this run's question as its answer: in a chat with several pending
     * questions, the reply belongs to the question it was routed to, never to every wait.
     */
    readonly answerMessage?: number;
    /** The chat the task was created in (its `TASK ORIGIN Chat`): questions are asked and results reported there. */
    readonly originChat?: string;
    /** Chats with the user that belong to this task (their transcripts are given to later attempts). */
    readonly chats?: readonly string[];
    /** Failure explanation when the phase is `failed`. */
    readonly failure?: string;
    /** The failure was technical (the harness broke, not the work): its recheck stays within the hour. */
    readonly isFailureTechnical?: boolean;
    /** Files the failed run could not claim because other work owned them: their release brings its recheck forward. */
    readonly blockedFiles?: readonly string[];
    /** Chat in which an older engine asked how to continue after a failure (retired by the next automatic recheck). */
    readonly recoveryChat?: string;
    /**
     * The failed task was handed to Fixer, which continues it in the same record (same ownership, trace and result
     * commit) for one bounded round before a cause-aware recheck is scheduled.
     */
    readonly handover?: { readonly agent: string; readonly from: string; readonly failure: string; readonly at: string };
    /**
     * Cause-aware recovery beyond the immediate budgets: an exhausted burst never asks anyone to retry; the task waits
     * for its next automatic recheck (brought forward when conditions change) and is never abandoned.
     */
    readonly recovery?: RecoverySchedule;
    /** Feedback for the next attempt. */
    readonly feedback?: string;
    /** Explicit no-commit mode. */
    readonly noCommit: boolean;
    /**
     * Task worktree of an older engine's isolated run (task worktrees were removed; such a run is preserved and
     * explained, never resumed in the shared working tree).
     */
    readonly worktree?: string;
    /**
     * Project-relative files this run owns (per-file ownership), kept while it works, waits or is checkpointed with
     * changes, so a restart restores the same ownership and other work never mixes them into its result.
     */
    readonly ownedFiles?: readonly string[];
    /** Owning process instance. */
    readonly instanceId: string;
    /** Start time (ISO). */
    readonly startedAt: string;
    /** Last update (ISO). */
    readonly updatedAt: string;
    /** Attempt history. */
    readonly history: readonly AttemptRecord[];
};

/**
 * Temporary branch name of an isolated run.
 *
 * @private runtime state
 */
export function isolationBranch(runId: string): string {
    return `ptbk/${runId}`;
}

/**
 * Readiness contributions of checkpointed tasks, keyed by normalized task name: the chat each one waits on, the
 * prerequisite tasks it waits for (no question for anyone), or (for work left in an older engine's task worktree, which
 * is no question for the user) a recovery explanation.
 *
 * @private runtime state
 */
export function parkedReadiness(records: readonly ActiveRecord[]): { readonly awaitingUser: Map<string, string>; readonly integrations: Map<string, string>; readonly prerequisites: Map<string, readonly string[]> } {
    const awaitingUser = new Map<string, string>();
    const integrations = new Map<string, string>();
    const prerequisites = new Map<string, readonly string[]>();
    for (const record of records) {
        const key = record.taskKey || normalizeAgentName(record.taskTitle);
        if (record.phase === 'awaiting-task' && !record.worktree) prerequisites.set(key, record.waitingTasks ?? []);
        else if (record.phase === 'synchronizing' && record.worktree) integrations.set(key, `Its isolated result waits on ${isolationBranch(record.runId)} for a visible merge into the project branch; the task completes once it is merged.`);
        else if (record.worktree) {
            integrations.set(key, `It was running in a task worktree of an older engine (${record.worktree}, branch ${isolationBranch(record.runId)}); task worktrees were removed. Merge or discard that branch yourself, then run \`ptbk recover ${record.taskRef} --action retry\` or \`--action acknowledge\`.`);
        } else if (record.phase === 'failed' && record.recovery && !record.recoveryChat) {
            // A scheduled automatic recheck needs no reply: it is recovery the engine performs by itself.
            integrations.set(key, `Failed: ${record.recovery.cause} Automatic recheck ${record.recovery.rounds} is due ${record.recovery.nextAt} (sooner when its source, tools or check change); no reply is needed.`);
        } else if (record.waitingBrowser && record.phase === 'awaiting-user') awaitingUser.set(key, BROWSER_HANDOFF_WAIT);
        else awaitingUser.set(key, record.waitingDecisions?.length && record.phase === 'awaiting-user' ? DECISION_WAIT : record.waitingWallet && record.phase === 'awaiting-user' ? WALLET_WAIT : (record.waitingChat ?? record.recoveryChat ?? 'checkpoint'));
    }
    return { awaitingUser, integrations, prerequisites };
}

/**
 * A durable blocker attached to one task (needs explicit recovery).
 *
 * @private runtime state
 */
export type TaskBlocker = {
    /** Explanation. */
    readonly reason: string;
    /** Category. */
    readonly kind: 'failed' | 'ambiguous' | 'persistence' | 'blocked-by-agent';
    /** Time (ISO). */
    readonly at: string;
    /** Trace path. */
    readonly trace?: string;
};

/**
 * One finished piece of work for statistics and status views.
 *
 * @private runtime state
 */
export type ResultRecord = {
    /** Task reference. */
    readonly taskRef: string;
    /** Task name at the time of the operation. */
    readonly taskName?: string;
    /** Title. */
    readonly title: string;
    /** Kind. */
    readonly kind: WorkKind;
    /** Outcome. */
    readonly outcome: 'completed' | 'completed-uncommitted' | 'failed' | 'blocked' | 'awaiting-user' | 'skipped' | 'interrupted';
    /** Agent. */
    readonly agent?: string;
    /** Harness. */
    readonly harness?: string;
    /** Effective model when known. */
    readonly model?: string;
    /** Whether `model` was reported by the harness (otherwise only requested). */
    readonly modelReported?: boolean;
    /** Project-relative task source. */
    readonly source?: string;
    /** Thinking level. */
    readonly thinkingLevel?: string;
    /** Result commit. */
    readonly commit?: string;
    /** Attempts used. */
    readonly attempts: number;
    /** Summary. */
    readonly summary: string;
    /** Start (ISO). */
    readonly startedAt: string;
    /** End (ISO). */
    readonly endedAt: string;
    /** Trace path (`traces/<task-file-basename>/harness.log`). */
    readonly trace?: string;
    /** Recurring occurrence (ISO). */
    readonly occurrence?: string;
    /** Engine version. */
    readonly engineVersion: string;
    /** Harness version. */
    readonly harnessVersion?: string;
    /** Usage. */
    readonly usage?: Readonly<Record<string, number>>;
    /** Cost (reported by the harness). */
    readonly costUsd?: number;
    /** The chat the task was created in (its outcome is reported there once). */
    readonly originChat?: string;
    /** The run (one occurrence's execution) this result belongs to. */
    readonly runId?: string;
};

/**
 * Goal-discovery bookkeeping.
 *
 * @private runtime state
 */
export type DiscoveryState = {
    /** Per normalized agent: last enquiry and cooldown. */
    readonly agents: Readonly<Record<string, { readonly lastAt: string; readonly outcome: 'work' | 'no-work' | 'failed'; readonly cooldownUntil?: string; readonly schedule?: ProgressiveSchedule }>>;
};

/**
 * Bookkeeping of Fixer's bounded project health checks.
 *
 * @private runtime state
 */
export type HealthState = {
    /** Fingerprint of the diagnostics the last check was scheduled for. */
    readonly fingerprint?: string;
    /** When the last health-check task was scheduled (ISO). */
    readonly scheduledAt?: string;
    /** Name of that task. */
    readonly task?: string;
};

/**
 * Accessor of `.ptbk/state/`.
 *
 * @private runtime state
 */
export class StateStore {
    public constructor(private readonly directory: string) {}

    /** Serializes updates of the persisted chat addresses. */
    private readonly chatAddressLock = new Mutex();

    /** Absolute path of a state file. */
    private file(name: string): string {
        return join(this.directory, name);
    }

    /** Path of one run's active record. */
    private activeFile(runId: string): string {
        return join(this.file('active'), `${runId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
    }

    /**
     * Every active recovery record (oldest first). The single `active.json` of an older engine is adopted into the
     * per-run directory first, so recovery never loses it.
     */
    public async readActiveRecords(): Promise<ActiveRecord[]> {
        const legacy = await readJsonIfExists<ActiveRecord>(this.file('active.json')).catch(() => undefined);
        if (legacy) {
            await ensureDirectory(this.file('active'));
            await writeJsonAtomic(this.activeFile(legacy.runId), legacy);
            await rm(this.file('active.json'), { force: true });
        }
        const records: ActiveRecord[] = [];
        for (const entry of await listDirectory(this.file('active'))) {
            if (!entry.isFile || !entry.name.endsWith('.json')) continue;
            const record = await readJsonIfExists<ActiveRecord>(join(this.file('active'), entry.name)).catch(() => undefined);
            if (record) records.push(record);
        }
        return records.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    }

    /** Reads one run's active record. */
    public async readActive(runId: string): Promise<ActiveRecord | undefined> {
        return (await this.readActiveRecords()).find((record) => record.runId === runId);
    }

    /** Persists one run's active recovery record. */
    public async writeActive(record: ActiveRecord): Promise<void> {
        await ensureDirectory(this.file('active'));
        await writeJsonAtomic(this.activeFile(record.runId), { ...record, updatedAt: new Date().toISOString() });
    }

    /** Removes one run's active record after its outcome is fully recorded. */
    public async clearActive(runId: string): Promise<void> {
        await rm(this.activeFile(runId), { force: true });
    }

    /** Keeps cancelled work's checkpoint without reserving its agent or authorizing any continuation. */
    public async saveCancelled(record: ActiveRecord): Promise<void> {
        await writeJsonAtomic(join(this.file('cancelled'), `${nameKeyPath(record.taskTitle)}.json`), record);
    }

    /** Reads a cancelled checkpoint only when the user explicitly reopens that same task. */
    public async readCancelled(taskTitle: string): Promise<ActiveRecord | undefined> {
        return await readJsonIfExists<ActiveRecord>(join(this.file('cancelled'), `${nameKeyPath(taskTitle)}.json`));
    }

    /** Removes a cancelled checkpoint after its restoration has been persisted. */
    public async clearCancelled(taskTitle: string): Promise<void> {
        await rm(join(this.file('cancelled'), `${nameKeyPath(taskTitle)}.json`), { force: true });
    }

    /**
     * Checkpointed tasks that released execution while waiting for a person (answer or recovery decision), keyed by
     * normalized task name, so independent work can continue (`.ptbk/state/parked/`).
     */
    public async readParked(): Promise<ActiveRecord[]> {
        const records: ActiveRecord[] = [];
        for (const entry of await listDirectory(this.file('parked'))) {
            if (!entry.isFile || !entry.name.endsWith('.json')) continue;
            const record = await readJsonIfExists<ActiveRecord>(join(this.file('parked'), entry.name)).catch(() => undefined);
            if (record) records.push(record);
        }
        return records.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    }

    /** Checkpoints a waiting task and releases its active record (its owned files stay recorded). */
    public async park(record: ActiveRecord): Promise<void> {
        await ensureDirectory(this.file('parked'));
        await writeJsonAtomic(join(this.file('parked'), `${nameKeyPath(record.taskTitle)}.json`), { ...record, updatedAt: new Date().toISOString() });
        await this.clearActive(record.runId);
    }

    /** Rewrites a checkpoint in place (the active record is untouched). */
    public async writeParked(record: ActiveRecord): Promise<void> {
        await ensureDirectory(this.file('parked'));
        await writeJsonAtomic(join(this.file('parked'), `${nameKeyPath(record.taskTitle)}.json`), { ...record, updatedAt: new Date().toISOString() });
    }

    /** Restores a checkpointed task as an active run. */
    public async unpark(record: ActiveRecord): Promise<void> {
        await this.writeActive(record);
        await rm(join(this.file('parked'), `${nameKeyPath(record.taskTitle)}.json`), { force: true });
    }

    /** Removes a checkpoint (its task was acknowledged or disappeared). */
    public async dropParked(taskTitle: string): Promise<void> {
        await rm(join(this.file('parked'), `${nameKeyPath(taskTitle)}.json`), { force: true });
    }

    /** Reads task blockers. */
    public async readBlockers(): Promise<Record<string, TaskBlocker>> {
        return (await readJsonIfExists<Record<string, TaskBlocker>>(this.file('blockers.json'))) ?? {};
    }

    /** Sets or clears a task blocker. */
    public async setBlocker(taskRef: string, blocker: TaskBlocker | undefined): Promise<void> {
        const blockers = await this.readBlockers();
        if (blocker) blockers[taskRef] = blocker;
        else delete blockers[taskRef];
        await writeJsonAtomic(this.file('blockers.json'), blockers);
    }

    /** Reads recurrence activation anchors. */
    public async readActivations(): Promise<Record<string, number>> {
        return (await readJsonIfExists<Record<string, number>>(this.file('activation.json'))) ?? {};
    }

    /** Records an activation anchor once. */
    public async ensureActivation(key: string, at: number): Promise<number> {
        const activations = await this.readActivations();
        if (activations[key] !== undefined) return activations[key]!;
        activations[key] = at;
        await writeJsonAtomic(this.file('activation.json'), activations);
        return at;
    }

    /** Reads goal-discovery state. */
    public async readDiscovery(): Promise<DiscoveryState> {
        return (await readJsonIfExists<DiscoveryState>(this.file('discovery.json'))) ?? { agents: {} };
    }

    /** Persists goal-discovery state. */
    public async writeDiscovery(state: DiscoveryState): Promise<void> {
        await writeJsonAtomic(this.file('discovery.json'), state);
    }

    /** Reads the project-brief bookkeeping (what the last brief covered, a pending explicit refresh, the last failure). */
    public async readReport(): Promise<ReportState> {
        return (await readJsonIfExists<ReportState>(this.file('report.json')).catch(() => undefined)) ?? {};
    }

    /** Persists the project-brief bookkeeping. */
    public async writeReport(state: ReportState): Promise<void> {
        await writeJsonAtomic(this.file('report.json'), state);
    }

    /** Reads the scheduled rechecks of failed chat replies (by chat name). */
    public async readChatRechecks(): Promise<Record<string, ChatReplyRecheck>> {
        return (await readJsonIfExists<Record<string, ChatReplyRecheck>>(this.file('chat-replies.json')).catch(() => undefined)) ?? {};
    }

    /** Persists the scheduled rechecks of failed chat replies. */
    public async writeChatRechecks(rechecks: Record<string, ChatReplyRecheck>): Promise<void> {
        await writeJsonAtomic(this.file('chat-replies.json'), rechecks);
    }

    /** Reads the persisted failure backoff of Git synchronization (absent when the last cycle succeeded). */
    public async readSyncBackoff(): Promise<ProgressiveSchedule | undefined> {
        return (await readJsonIfExists<ProgressiveSchedule>(this.file('sync-backoff.json')).catch(() => undefined)) ?? undefined;
    }

    /** Persists (or clears) the failure backoff of Git synchronization. */
    public async writeSyncBackoff(schedule: ProgressiveSchedule | undefined): Promise<void> {
        if (schedule) await writeJsonAtomic(this.file('sync-backoff.json'), schedule);
        else await rm(this.file('sync-backoff.json'), { force: true });
    }

    /** Reads task control records, instruction receipts and notifications. */
    public async readTaskControl(): Promise<unknown> {
        return await readJsonIfExists<unknown>(this.file('task-control.json')).catch(() => undefined);
    }

    /** Persists task control records, instruction receipts and notifications. */
    public async writeTaskControl(state: unknown): Promise<void> {
        await writeJsonAtomic(this.file('task-control.json'), state);
    }

    /** Reads the harness session inventory (open sessions and retained ended evidence). */
    public async readHarnessSessions(): Promise<HarnessSessionRecord[]> {
        return (await readJsonIfExists<HarnessSessionRecord[]>(this.file('harness-sessions.json')).catch(() => undefined)) ?? [];
    }

    /** Persists the harness session inventory. */
    public async writeHarnessSessions(records: readonly HarnessSessionRecord[]): Promise<void> {
        await writeJsonAtomic(this.file('harness-sessions.json'), records);
    }

    /** Reads the accepted chat addresses whose agents still owe a reply. */
    public async readChatAddresses(): Promise<Record<string, ChatAddress>> {
        return (await readJsonIfExists<Record<string, ChatAddress>>(this.file('chat-addresses.json')).catch(() => undefined)) ?? {};
    }

    /** Persists an accepted address of a chat message, so a restart replies to it without interpreting history again. */
    public async addChatAddress(chat: string, address: ChatAddress): Promise<void> {
        await this.chatAddressLock.run(async () => {
            const addresses = await this.readChatAddresses();
            const previous = addresses[chat];
            addresses[chat] = { upTo: Math.max(previous?.upTo ?? 0, address.upTo), agents: [...new Set([...(previous?.agents ?? []), ...address.agents])] };
            await writeJsonAtomic(this.file('chat-addresses.json'), addresses);
        });
    }

    /** Records that an addressed agent has replied. */
    public async settleChatAddress(chat: string, agent: string): Promise<void> {
        await this.chatAddressLock.run(async () => {
            const addresses = await this.readChatAddresses();
            const previous = addresses[chat];
            if (!previous?.agents.includes(agent)) return;
            const agents = previous.agents.filter((item) => item !== agent);
            if (agents.length) addresses[chat] = { ...previous, agents };
            else delete addresses[chat];
            await writeJsonAtomic(this.file('chat-addresses.json'), addresses);
        });
    }

    /** Reads Fixer's health-check bookkeeping. */
    public async readHealth(): Promise<HealthState> {
        return (await readJsonIfExists<HealthState>(this.file('health.json')).catch(() => undefined)) ?? {};
    }

    /** Persists Fixer's health-check bookkeeping. */
    public async writeHealth(state: HealthState): Promise<void> {
        await ensureDirectory(this.directory);
        await writeJsonAtomic(this.file('health.json'), state);
    }

    /** Reads tasks judged to have no compatible execution (task key → reason and the source revision it applies to). */
    public async readRoutingBlocks(): Promise<Record<string, RoutingBlock>> {
        return (await readJsonIfExists<Record<string, RoutingBlock>>(this.file('routing-blocks.json')).catch(() => undefined)) ?? {};
    }

    /** Records (or clears) a judged routing impossibility of one task. */
    public async setRoutingBlock(key: string, block: RoutingBlock | undefined): Promise<void> {
        const blocks = await this.readRoutingBlocks();
        if (block) blocks[key] = block;
        else delete blocks[key];
        await ensureDirectory(this.directory);
        await writeJsonAtomic(this.file('routing-blocks.json'), blocks);
    }

    /** Reads repair-task bookkeeping (condition key → fingerprint of the problem a repair task was created for). */
    public async readRepairs(): Promise<Record<string, RepairRecord>> {
        return (await readJsonIfExists<Record<string, RepairRecord>>(this.file('repairs.json')).catch(() => undefined)) ?? {};
    }

    /** Persists repair-task bookkeeping. */
    public async writeRepairs(repairs: Readonly<Record<string, RepairRecord>>): Promise<void> {
        await ensureDirectory(this.directory);
        await writeJsonAtomic(this.file('repairs.json'), repairs);
    }

    /** Appends a result to the history log. */
    public async appendResult(result: ResultRecord): Promise<void> {
        await ensureDirectory(this.directory);
        await appendFile(this.file('history.jsonl'), `${JSON.stringify(result)}\n`);
    }

    /** Reads the newest results (bounded). */
    public async recentResults(limit = 50): Promise<ResultRecord[]> {
        let text: string;
        try {
            text = await readFile(this.file('history.jsonl'), 'utf8');
        } catch {
            return [];
        }
        const lines = text.trim().split('\n').filter(Boolean).slice(-limit);
        const results: ResultRecord[] = [];
        for (const line of lines) {
            try {
                results.push(JSON.parse(line) as ResultRecord);
            } catch {
                // ignore a torn line
            }
        }
        return results.reverse();
    }

    /** Runs whose outcome was already reported in their origin chat (run → time, ISO). */
    public async readChatOutcomes(): Promise<Record<string, string>> {
        return (await readJsonIfExists<Record<string, string>>(this.file('chat-outcomes.json')).catch(() => undefined)) ?? {};
    }

    /** Records that a run's outcome was reported in its origin chat (bounded to recent runs). */
    public async markChatOutcome(runId: string): Promise<void> {
        const entries = Object.entries({ ...(await this.readChatOutcomes()), [runId]: new Date().toISOString() }).slice(-500);
        await ensureDirectory(this.directory);
        await writeJsonAtomic(this.file('chat-outcomes.json'), Object.fromEntries(entries));
    }

    /** Paths written by this project's explicit no-commit work (project-relative path → hash). */
    public async readOwnedUncommitted(): Promise<Record<string, string | null>> {
        return (await readJsonIfExists<Record<string, string | null>>(this.file('owned-uncommitted.json'))) ?? {};
    }

    /** Records no-commit owned paths. */
    public async addOwnedUncommitted(paths: Readonly<Record<string, string | null>>): Promise<void> {
        const owned = { ...(await this.readOwnedUncommitted()), ...paths };
        await writeJsonAtomic(this.file('owned-uncommitted.json'), owned);
    }

    /** Clears no-commit ownership (after reconciliation). */
    public async clearOwnedUncommitted(): Promise<void> {
        await rm(this.file('owned-uncommitted.json'), { force: true });
    }
}
