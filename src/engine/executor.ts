import { integrationDeclarations, type IntegrationDeclaration } from '../integrations/declarations.js';
import { lstat, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { PtbkError, errorMessage } from '../common/errors.js';
import { ensureDirectory, hashFileIfExists, isPathInside, readTextIfExists, toProjectRelative, writeFileAtomic } from '../common/fs.js';
import { shortId } from '../common/ids.js';
import { creationTimestamp, formatIsoWithOffset } from '../common/time.js';
import { ENGINE_VERSION } from '../common/version.js';
import { appendCommitment } from '../book/edit.js';
import { isCheckPlaceholder, setting, type EffectiveSettings } from '../project/config.js';
import { runCheck } from '../project/checks.js';
import type { AgentCatalog, EffectiveAgent } from '../project/agents.js';
import { BookIndex } from '../project/books.js';
import { documentationDirectories } from '../project/expert.js';
import { agentSubject, commitPaths, findCommitWithTrailer, gitStatus, readAtHead, stageableFiles } from '../project/git.js';
import type { Project } from '../project/workspace.js';
import type { HarnessToolRecord } from '../tools/model.js';
import { nativeSignInAction } from '../tools/readiness.js';
import { type HarnessRunResult } from '../harness/run.js';
import { runHarnessInSession, type HarnessSessions } from '../harness/sessions.js';
import { readTaskBook, stampBookCompletion } from '../tasks/book-task.js';
import { applicableChanges } from '../tasks/task-direction.js';
import { setMarkdownControl } from '../tasks/markdown.js';
import { assignmentText, isRecurring, type Task } from '../tasks/model.js';
import { parseBook } from '../book/parse.js';
import { normalizeAgentName } from '../book/references.js';
import { ToolBridge, type BridgeTool } from './bridge.js';
import { createLearningTask, isTeacher } from './generated.js';
import { availabilityWait, harnessAvailabilityIdentity } from '../harness/availability.js';
import { QUOTA_BACKOFF_MS, type HarnessPool } from './harnesses.js';
import { resolveAgentKnowledge, type MethodologyEvidence } from './knowledge.js';
import { withBookKnowledge } from '../project/agents.js';
import { buildTaskPrompt } from './prompt.js';
import type { ChatStore } from '../chats/store.js';
import { taskChatContext } from '../chats/attachment-context.js';
import { taskChats } from '../chats/task-chats.js';
import { chatOriginOf } from '../chats/chat-tasks.js';
import { parseAgentReport, type AgentReport } from './result.js';
import type { RouteResolution } from './routing.js';
import type { ActiveRecord, ResultRecord, RoutingSelection, StateStore, WorkKind } from './state.js';
import { teamTools, type ConsultationBudget, type ConsultationEvent } from './team.js';
import { TaskTrace, traceHeader } from './task-trace.js';
import { appendUsage, taskUsageFile, usageRecords } from './usage.js';
import { recordDiagnostic } from './traces.js';

/** Commit categories for the checked effects of each engine work kind. */
const RESULT_CATEGORY: Readonly<Record<WorkKind, string>> = {
    task: 'task.result',
    assignment: 'task.route',
    learning: 'agent.learn',
    discovery: 'task.discover',
    intent: 'task.intent',
    maintenance: 'task.maintenance',
};

/**
 * Routable resolution of a task.
 *
 * @private task execution
 */
export type RoutableTask = Extract<RouteResolution, { kind: 'routable' }>;

/**
 * Live progress reported by the executor.
 *
 * @private task execution
 */
export type ExecutionEvent =
    | { readonly type: 'phase'; readonly phase: ActiveRecord['phase'] | 'repairing'; readonly detail?: string }
    | { readonly type: 'attempt'; readonly attempt: number; readonly budget: number }
    | { readonly type: 'activity'; readonly text: string; readonly level?: 'info' | 'warning' | 'error' }
    | { readonly type: 'model'; readonly model: string }
    | ({ readonly type: 'consultation' } & ConsultationEvent);

/**
 * Waiting reported to the supervisor (skippable pacing/backoff waits only).
 *
 * @private task execution
 */
export type ExecutionWait = { readonly kind: 'error-backoff' | 'pacing'; readonly reason: string };

/**
 * Services the executor needs from its supervisor.
 *
 * @private task execution
 */
export type ExecutionHooks = {
    /** Progress events. */
    readonly emit: (event: ExecutionEvent) => void;
    /** Skippable wait honoring stop/cancellation. */
    readonly wait: (ms: number, info: ExecutionWait) => Promise<'elapsed' | 'skipped' | 'cancelled'>;
    /** Serializes Git operations with concurrent authoring; an accepted task change is written under it too. */
    readonly gitLock: <T>(action: () => Promise<T>) => Promise<T>;
    /** Evidence about the task changes the current turn received. */
    readonly instructions?: (evidence: 'delivered' | 'applied' | 'uncertain', changes: readonly string[], source: string) => void;
    /** Absolute paths written by concurrent authoring (never attributed to the task). */
    readonly excludedPaths: () => ReadonlySet<string>;
    /** Additional tools (project browser, external-action records); a human-only step becomes a chat waiting for the user, like `ask_user`. */
    /** Relevant user decisions, not agent-authored policy. */
    readonly decisionContext?: (agent: string) => Promise<string>;
    /** Detect cross-linked escalation made by another agent during this turn. */
    readonly decisionBlockers?: () => Promise<readonly string[]>;
    readonly decisionSettled?: (names: readonly string[]) => Promise<boolean>;
    readonly decisionFeedback?: (names: readonly string[]) => Promise<string>;
    readonly extraTools?: (context: { readonly declarations: IntegrationDeclaration[]; readonly signal: AbortSignal; readonly chats: ReturnType<typeof taskChats>; readonly agent: string; readonly onUserChat: (chat: { chat: string; awaited: number }) => void; readonly onWalletWait: (action: string) => void; readonly onDecisionWait: (name: string) => void; readonly trace: TaskTrace; readonly attempt: string; readonly occurrence?: string; readonly methodology?: MethodologyEvidence }) => BridgeTool[];
    /** What this task already recorded as external actions (given to each attempt for reconciliation before retries). */
    readonly actionContext?: () => Promise<string | undefined>;
    /** The currently reserved browser handoff of this run, even if the user's takeover interrupted the turn. */
    readonly pendingBrowserHandoff?: () => string | undefined;
    /** State of this exact handoff. An unknown ID on restart is not a return. */
    readonly browserHandoff?: (id: string) => { readonly ready: boolean; readonly feedback?: string } | undefined;
    /** State of a Wallet login request this run waits for (undefined: unknown, which never blocks). */
    readonly walletAction?: (id: string) => { readonly state: 'pending' | 'resolved' | 'dismissed'; readonly origin: string; readonly integration?: true; readonly feedback?: string } | undefined;
    /** Finalizes evidence that belongs in the result commit (browser recordings of this task). */
    readonly finalizeEvidence?: (trace: TaskTrace) => Promise<void>;
    /** Opt-in synchronization attempt before the result commit (fetch only; never a prerequisite). */
    readonly beforeCommit?: () => Promise<void>;
    /**
     * Per-file ownership: the changed paths (project-relative) that belong to this run. Files other active work owns
     * are already excluded from snapshots; unowned changes are attributed only when unambiguous.
     */
    readonly attribute?: (changed: readonly string[], evidence: { readonly reported: string }) => Promise<string[]>;
    /** Takes ownership of engine-created files of this run (follow-ups, task-scoped consultation chats). */
    readonly own?: (paths: readonly string[]) => void;
    /** Files the harness reported changing during this run's turn (they belong to this run unless another owns them). */
    readonly edited?: (paths: readonly string[]) => void;
    /** Claims files before the agent changes them (the `claim_files` tool); waits while another run owns one. */
    readonly claimFiles?: (paths: readonly string[]) => Promise<{ readonly ok: boolean; readonly message: string }>;
    /**
     * Publishes (and commits) an ordinary supporting task this run depends on, linked to it as its parent, and returns
     * its final name (the `create_prerequisite_task` tool).
     */
    readonly createPrerequisite?: (input: PrerequisiteInput) => Promise<string>;
    /** Marks the beginning and end of a harness turn (attribution of unclaimed changes). */
    readonly turn?: (state: 'begin' | 'end') => void;
    /** Project-relative files this run owns now (persisted in its recovery record). */
    readonly ownedFiles?: () => readonly string[];
    /** Uncommitted files other active work owns right now (a failing check may be caused by their partial state). */
    readonly foreignChanges?: () => readonly string[];
    /** Waits (bounded) until other active work no longer holds uncommitted files, so a check sees a coherent tree. */
    readonly waitForForeign?: (signal: AbortSignal) => Promise<void>;
};

/**
 * Everything the executor works with.
 *
 * @private task execution
 */
export type ExecutionEnvironment = {
    readonly project: Project;
    readonly settings: EffectiveSettings;
    readonly catalog: AgentCatalog;
    readonly pool: HarnessPool;
    /**
     * The harness instance this run acquired (its configuration revision): it serves every attempt of the run even if
     * the saved tool is changed, disabled, removed or replaced by a same-name tool meanwhile.
     */
    readonly acquiredTool?: HarnessToolRecord;
    readonly state: StateStore;
    /** The project's chats (human-facing questions are committed per message). */
    readonly chats: ChatStore;
    /** Normalized names of every Book (new chats get distinct names). */
    readonly takenNames: () => ReadonlySet<string>;
    /** Git working tree root. */
    readonly repositoryRoot: string;
    /** Owning process instance. */
    readonly instanceId: string;
    /** Automatic commits enabled. */
    readonly commit: boolean;
    /** Agents may ask the user. */
    readonly questionsAllowed: boolean;
    /** Time zone. */
    readonly timeZone: string;
    /** Absolute task source directory. */
    readonly tasksDirectory: string;
    /** Ends this run's turn at the next opportunity: a force stop of owned work or an accepted task pause. */
    readonly signal: AbortSignal;
    /** Force stop of owned work (a process that does not exit in time is killed). */
    readonly forceSignal: AbortSignal;
    /** Polite interruption by a task pause (never a forced kill; the turn settles at its own pace). */
    readonly interruptSignal: AbortSignal;
    /** The engine's harness session inventory. */
    readonly sessions?: HarnessSessions;
    /** Supervisor services. */
    readonly hooks: ExecutionHooks;
    /** Environment for harnesses and checks. */
    readonly env: NodeJS.ProcessEnv;
};

/**
 * Report validation hook of generated work (Router decision, Teacher scope, ...).
 *
 * @private task execution
 */
export type ReportValidation = { readonly ok: true; readonly apply?: () => Promise<readonly string[]> } | { readonly ok: false; readonly feedback: string };

/**
 * One piece of work to execute.
 *
 * @private task execution
 */
export type WorkItem = {
    /** Task. */
    readonly task: Task;
    /** Kind of work. */
    readonly kind: WorkKind;
    /** Resolved routing. */
    readonly route: RoutableTask;
    /** Recurring slot (epoch ms). */
    readonly slot?: number;
    /** Additional instructions (generated work). */
    readonly extraPrompt?: string;
    /** Engine-created files belonging to this work (absolute). */
    readonly createdPaths: readonly string[];
    /** Other tasks this work changes on purpose (e.g. the target of an assignment), by name, for commit metadata. */
    readonly relatedTaskNames?: readonly string[];
    /** Validates a `done` report and returns extra edits to apply. */
    readonly validateReport?: (report: AgentReport, changedPaths: readonly string[]) => Promise<ReportValidation>;
    /** Create a Teacher follow-up on success (optionally decided from the changed paths). */
    readonly learning: boolean | ((changedPaths: readonly string[]) => boolean);
    /** Recovery record to resume. */
    readonly resume?: ActiveRecord;
    /** Fixed check override for this work (fix command, temporary --check). */
    readonly check?: string | null;
    /** Run identifier chosen by the caller (its unit owns files under it). */
    readonly runId?: string;
};

/**
 * A technical prerequisite an executing task discovered: separate supporting work it really depends on.
 *
 * @private task execution
 */
export type PrerequisiteInput = {
    /** Readable task name (the creation stamp is added). */
    readonly title: string;
    /** Intended result and constraints. */
    readonly goal: string;
    /** Responsible agent, when known. */
    readonly agent?: string;
    /** Purpose relative to the project (supporting work is normally `system`). */
    readonly purpose: 'content' | 'operational';
    /** The waiting task (its `TASK PARENT`). */
    readonly parent: string;
    /** The waiting task's priority wording, inherited so the prerequisite is not starved. */
    readonly priority?: string;
};

/**
 * Terminal outcome of executing one work item.
 *
 * @private task execution
 */
export type ExecutionOutcome =
    | { readonly kind: 'completed'; readonly commit?: string; readonly summary: string; readonly changedPaths: readonly string[]; readonly report?: AgentReport }
    | { readonly kind: 'awaiting-user'; readonly chat: string }
    | { readonly kind: 'awaiting-decision'; readonly decisions: readonly string[] }
    /** Checkpointed until the owner resolves a Wallet login request (protected input, never a chat). */
    | { readonly kind: 'awaiting-wallet'; readonly action: string; readonly origin?: string }
    /** Checkpointed while the user holds or has been offered the exact browser tab. */
    | { readonly kind: 'awaiting-browser'; readonly id: string }
    /** Checkpointed until the prerequisite tasks this run created are completed (nobody is asked). */
    | { readonly kind: 'awaiting-task'; readonly tasks: readonly string[] }
    | { readonly kind: 'failed'; readonly reason: string; readonly trace?: string }
    | { readonly kind: 'setup'; readonly reason: string; readonly next?: string; readonly tool?: string }
    | { readonly kind: 'quota'; readonly reason: string; readonly retryAfterMs: number; readonly tool?: string }
    /**
     * A technical invocation failure of `tool` while the eligible same-variant `fallback` is ready: the continuation is
     * routed again (same checkpoint, effects and combined technical budget) instead of repeating the failed route.
     */
    | { readonly kind: 'fallback'; readonly reason: string; readonly tool: string; readonly fallback: string }
    | { readonly kind: 'interrupted' }
    | { readonly kind: 'persistence-failed'; readonly reason: string }
    /** Not started: a file the run must change is owned by other active work (the supervisor claims it again later). */
    | { readonly kind: 'deferred'; readonly reason: string };

/**
 * Implementation/repair attempts of Fixer's takeover of a failed task (at most the configured budget).
 *
 * @private task execution
 */
export const HANDOVER_ATTEMPTS = 2;

/**
 * Maximal time of one harness turn.
 */
const TURN_TIMEOUT_MS = 4 * 3_600_000;

/**
 * Converts an absolute path to the project-relative key used in records.
 */
function relativeKey(environment: ExecutionEnvironment, path: string): string {
    return toProjectRelative(environment.project.root, path);
}

/**
 * Captures dirty project paths (project-relative) with fingerprints, excluding runtime storage.
 *
 * @private task execution
 */
export async function captureSnapshot(environment: Pick<ExecutionEnvironment, 'project' | 'repositoryRoot'>, excluded: ReadonlySet<string> = new Set()): Promise<Record<string, string | null>> {
    const snapshot: Record<string, string | null> = {};
    const runtimeDirectory = join(environment.project.root, '.ptbk');
    // Task traces are engine-owned evidence staged per task and trace policy, never "unrelated" or task changes.
    const tracesDirectory = join(environment.project.root, 'traces');
    for (const entry of await gitStatus(environment.project.root, environment.repositoryRoot)) {
        if (isPathInside(runtimeDirectory, entry.path) || isPathInside(tracesDirectory, entry.path) || excluded.has(entry.path)) continue;
        if (!isPathInside(environment.project.root, entry.path)) continue;
        const hash = await hashFileIfExists(entry.path);
        // An untracked helper can be withdrawn after Git lists it. It is no longer a change to attribute or stage.
        if (hash === undefined && entry.index === '?' && entry.worktree === '?') {
            const exists = await lstat(entry.path).then(() => true, (error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return false;
                throw error;
            });
            if (!exists) continue;
        }
        snapshot[toProjectRelative(environment.project.root, entry.path)] = hash ?? null;
    }
    return snapshot;
}

/**
 * Still-dirty paths whose fingerprint changed since the pre-task snapshot. A tracked deletion stays present with
 * `null`; a path that became clean or whose untracked file was withdrawn is no longer a pending change.
 *
 * @private task execution
 */
export function changedPaths(before: Readonly<Record<string, string | null>>, after: Readonly<Record<string, string | null>>): string[] {
    return Object.keys(after).filter((path) => before[path] !== after[path]).sort();
}

/**
 * Normalizes CRLF to LF in changed text files whose committed version used LF.
 */
async function normalizeLineEndings(environment: ExecutionEnvironment, paths: readonly string[]): Promise<void> {
    for (const relativePath of paths) {
        const absolutePath = resolve(environment.project.root, relativePath);
        const content = await readFile(absolutePath).catch(() => undefined);
        if (!content || content.includes(0) || !content.includes('\r\n')) continue;
        const committed = await readAtHead(environment.repositoryRoot, absolutePath);
        if (committed !== undefined && committed.includes('\r\n')) continue;
        await writeFile(absolutePath, content.toString('utf8').replace(/\r\n/g, '\n'));
    }
}

/**
 * Applies the completion record (and recurring anchor) to the task source, returning a revert function.
 */
async function applyCompletion(environment: ExecutionEnvironment, item: WorkItem, at: number, activation: number | undefined): Promise<{ paths: string[]; revert: () => Promise<void> }> {
    const task = item.task;
    const original = await readFile(task.source.path, 'utf8');
    let updated: string;
    if (task.source.kind === 'book') {
        const current = readTaskBook({ source: original, path: task.source.path, relativePath: task.source.relativePath, order: 0, timeZone: environment.timeZone });
        if (!current || current.key !== task.key) {
            throw new PtbkError('The task source changed identity during execution.', {
                kind: 'conflict',
                task: task.ref,
                reason: `${task.source.relativePath} no longer declares the task "${task.title}".`,
                preserved: 'All changes were preserved; no completion was recorded.',
                next: [`Inspect ${task.source.relativePath} and run \`ptbk recover ${task.ref}\`.`],
            });
        }
        updated = original;
        if (isRecurring(task) && task.after === undefined && activation !== undefined) updated = appendCommitment(updated, 'TASK AFTER', formatIsoWithOffset(activation, environment.timeZone));
        updated = stampBookCompletion(updated, at, environment.timeZone);
    } else {
        const annotation = `done ${formatIsoWithOffset(at, environment.timeZone)} by ${item.route.selection.agent} (${item.route.selection.harness}${item.route.selection.model ? ` ${item.route.selection.model}` : ''})`;
        updated = setMarkdownControl(original, { hash: task.source.sectionHash }, 'x', annotation);
    }
    // Queue scans and notification readers must see a complete source throughout completion and rollback.
    await writeFileAtomic(task.source.path, updated);
    return { paths: [task.source.relativePath], revert: async () => writeFileAtomic(task.source.path, original) };
}

/**
 * Task names declared in a task source text (a Book, or the sections of a Markdown file).
 */
function declaredTaskNames(path: string, source: string): string[] {
    if (!source) return [];
    if (path.toLowerCase().endsWith('.book')) {
        const document = parseBook(source);
        return document.kind === 'task' && document.name ? [document.name] : [];
    }
    return [];
}

/**
 * Problems of task Books newly written by the agent: each must be a canonical `TASK <name>` Book whose name no other
 * Book of the project already uses (a new task must not shadow an existing definition or be born shadowed).
 */
async function newTaskBookProblems(environment: ExecutionEnvironment, changed: readonly string[]): Promise<string[]> {
    const fresh = changed.filter((path) => /\.book$/i.test(path) && isPathInside(environment.tasksDirectory, resolve(environment.project.root, path)));
    if (!fresh.length) return [];
    const index = await BookIndex.load(environment.project.root, { agents: setting<string>(environment.settings, 'paths.agents'), tasks: setting<string>(environment.settings, 'paths.tasks') });
    const problems: string[] = [];
    for (const relativePath of fresh) {
        const absolutePath = resolve(environment.project.root, relativePath);
        if ((await readAtHead(environment.repositoryRoot, absolutePath)) !== undefined) continue;
        const source = await readFile(absolutePath, 'utf8').catch(() => undefined);
        if (source === undefined) continue;
        const document = parseBook(source);
        if (document.kind !== 'task') {
            const errors = document.diagnostics.filter((diagnostic) => diagnostic.severity === 'error').map((diagnostic) => diagnostic.message);
            if (document.kind !== 'agent' && document.kind !== 'chat') problems.push(`${relativePath} is not a valid task Book${errors.length ? `: ${errors.join(' ')}` : ''}. Start it with \`TASK <name>\` and put the description under GOAL.`);
            continue;
        }
        const others = index.all().filter((entry) => entry.normalized === normalizeAgentName(document.name) && entry.path !== absolutePath);
        if (others.length) problems.push(`The new task "${document.name}" in ${relativePath} has the same name as ${others.map((entry) => entry.relativePath).join(', ')}; give it a distinct name (include its creation date/time).`);
        const errors = document.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
        if (errors.length) problems.push(`${relativePath}: ${errors.map((diagnostic) => `line ${diagnostic.line}: ${diagnostic.message}`).join(' ')}`);
    }
    return problems;
}

/**
 * Task names of a commit beyond the executing task: follow-ups created by the work and other tasks it changed.
 */
async function commitTaskNames(environment: ExecutionEnvironment, task: Task, owned: readonly string[], related: readonly string[]): Promise<{ created: string[]; related: string[] }> {
    const created = new Map<string, string>();
    const touched = new Map<string, string>(related.map((name) => [normalizeAgentName(name), name]));
    for (const relativePath of owned) {
        if (!/\.book$/i.test(relativePath)) continue;
        const absolutePath = resolve(environment.project.root, relativePath);
        const current = await readFile(absolutePath, 'utf8').catch(() => undefined);
        if (current === undefined) continue;
        const before = new Set(declaredTaskNames(absolutePath, (await readAtHead(environment.repositoryRoot, absolutePath)) ?? '').map(normalizeAgentName));
        for (const name of declaredTaskNames(absolutePath, current)) {
            const key = normalizeAgentName(name);
            if (key === task.key) continue;
            if (before.has(key)) touched.set(key, name);
            else created.set(key, name);
        }
    }
    return { created: [...created.values()], related: [...touched.entries()].filter(([key]) => key !== task.key && !created.has(key)).map(([, name]) => name) };
}

/**
 * Trace files eligible for the task's result commit under the saved trace policy (never ignored evidence).
 */
async function traceCommitPaths(environment: ExecutionEnvironment, trace: TaskTrace): Promise<string[]> {
    if (!environment.commit || !setting<boolean>(environment.settings, 'traces.isCommitted')) return [];
    await trace.flush();
    return await stageableFiles(environment.project.root, trace.relativeDirectory);
}

/**
 * Executes one work item through the common lifecycle: run the agent, verify the reported outcome and project
 * checks on the content to be committed, stamp completion and follow-ups, and commit one result with its task ID
 * and policy-eligible traces.
 *
 * @private task execution
 */
export async function executeWork(environment: ExecutionEnvironment, item: WorkItem): Promise<ExecutionOutcome> {
    const { project, settings, state, hooks } = environment;
    const task = item.task;
    if (!task.key) throw new PtbkError(`"${task.title}" has no usable name.`, { kind: 'internal', task: task.ref });
    const selection: RoutingSelection = item.route.selection;
    const configuredRepairBudget = Math.max(1, setting<number>(settings, 'execution.repairAttempts'));
    const technicalBudget = setting<number>(settings, 'execution.technicalRetries');
    const check = item.check !== undefined ? item.check : (setting<string | null | undefined>(settings, 'execution.check') ?? undefined);
    const occurrence = item.slot !== undefined ? formatIsoWithOffset(item.slot, environment.timeZone) : undefined;
    const now = new Date().toISOString();
    let record: ActiveRecord = item.resume ?? {
        version: 1,
        runId: item.runId ?? shortId(10),
        originChat: chatOriginOf(task.origin),
        taskRef: task.ref,
        taskKey: task.key,
        taskTitle: task.title,
        sourcePath: task.source.relativePath,
        sectionHash: task.source.sectionHash,
        occurrence,
        kind: item.kind,
        phase: 'claimed',
        attempt: 0,
        technicalRetries: 0,
        routing: selection,
        preSnapshot: await captureSnapshot(environment, new Set([...hooks.excludedPaths(), ...item.createdPaths.map((path) => resolve(path))])),
        createdPaths: item.createdPaths.map((path) => relativeKey(environment, path)),
        completionApplied: false,
        noCommit: !environment.commit,
        instanceId: environment.instanceId,
        startedAt: now,
        updatedAt: now,
        history: [],
    };
    const save = async (changes: Partial<ActiveRecord>): Promise<void> => {
        record = { ...record, ...changes, ...(hooks.ownedFiles ? { ownedFiles: [...hooks.ownedFiles()] } : {}), instanceId: environment.instanceId };
        await state.writeActive(record);
    };
    // Fixer's takeover of a failed task is one bounded extra round, accounted separately from the original budget.
    const repairBudget = record.handover ? Math.min(HANDOVER_ATTEMPTS, configuredRepairBudget) : configuredRepairBudget;
    await save({ routing: selection });
    // Evidence lives under the literal source filename; the declared name and source revision are recorded inside.
    const trace = await TaskTrace.open(project, { name: task.title, source: task.source.relativePath });
    if (trace.problem) hooks.emit({ type: 'activity', text: `Evidence limitation: ${trace.problem}`, level: 'warning' });
    const runLabel = `run ${record.runId}${occurrence ? ` · occurrence ${occurrence}` : ''}`;
    if (!item.resume) {
        await trace.section(`Task {${task.title}} · ${runLabel}`, [traceHeader({ title: task.title, source: task.source.relativePath }), `Kind: ${item.kind}${task.origin ? ` · origin: ${task.origin}` : ''}${task.parent ? ` · parent: ${task.parent}` : ''}`]);
        await trace.event('started', { runId: record.runId, occurrence, kind: item.kind, title: task.title, source: task.source.relativePath, section: task.source.section, origin: task.origin, parent: task.parent, assignment: assignmentText(task), engineVersion: ENGINE_VERSION });
    } else {
        await trace.event('resumed', { runId: record.runId, occurrence: record.occurrence, phase: record.phase, attempt: record.attempt, title: task.title, source: task.source.relativePath, engineVersion: ENGINE_VERSION });
    }
    await trace.provenance({ runId: record.runId, occurrence: record.occurrence, section: task.source.section });
    const agent: EffectiveAgent = item.route.agent;
    const budget: ConsultationBudget = { calls: 0 };
    const pending: { chat?: { chat: string; awaited: number }; wallet?: string; prerequisites: string[]; decisions: string[] } = { prerequisites: [], decisions: [] };
    const resetPending = (): void => {
        pending.chat = undefined;
        pending.wallet = undefined;
        pending.prerequisites = [];
        pending.decisions = [];
    };
    // Task-scoped chat Books (consultations) belong to this run's result: nobody else may attribute them.
    // A question is asked in the chat the task came from (its executing agent joins it), else in a linked chat.
    const chats = taskChats(environment.chats, { name: task.title, key: task.key }, { language: settings.projectLanguage, takenNames: environment.takenNames, onCreated: (path) => hooks.own?.([path]), designated: record.originChat ?? chatOriginOf(task.origin) });
    let lastResult: HarnessRunResult | undefined;
    let lastReport: AgentReport | undefined;
    let retainedInstance: HarnessToolRecord | undefined = environment.acquiredTool;
    const contextFile = setting<string | null>(settings, 'paths.context');
    const context = contextFile ? await readTextIfExists(resolve(project.root, contextFile)) : undefined;

    // Changes of this run only: other runs' owned files are excluded, unowned changes attributed only when unambiguous.
    const changed = async (): Promise<string[]> => {
        const paths = changedPaths(record.preSnapshot, await captureSnapshot(environment, hooks.excludedPaths()));
        return hooks.attribute ? await hooks.attribute(paths, { reported: lastResult ? [...lastResult.messages, lastResult.finalMessage].join('\n') : '' }) : paths;
    };
    const finishResult = async (outcome: ResultRecord['outcome'], summary: string, commit?: string): Promise<void> => {
        await state.appendResult({
            taskRef: task.ref,
            taskName: task.title,
            title: task.title,
            kind: item.kind,
            outcome,
            agent: selection.agent,
            harness: selection.harness,
            model: lastResult?.model ?? selection.model,
            modelReported: Boolean(lastResult?.model),
            source: task.source.relativePath,
            thinkingLevel: selection.thinkingLevel,
            commit,
            attempts: record.attempt,
            summary,
            startedAt: record.startedAt,
            endedAt: new Date().toISOString(),
            trace: trace.reference,
            occurrence: record.occurrence,
            engineVersion: ENGINE_VERSION,
            harnessVersion: item.route.inspection.version,
            usage: lastResult?.usage,
            costUsd: lastResult?.costUsd,
            ...(record.originChat ? { originChat: record.originChat } : {}),
            runId: record.runId,
        });
    };
    const fail = async (reason: string, isTechnical = false): Promise<ExecutionOutcome> => {
        await save({ phase: 'failed', failure: reason, isFailureTechnical: isTechnical || undefined });
        await finishResult('failed', reason);
        await trace.event('failed', { runId: record.runId, reason });
        await recordDiagnostic(project, { phase: 'task execution', message: reason, details: { task: task.ref, trace: trace.reference } });
        hooks.emit({ type: 'activity', text: `Failed: ${reason}`, level: 'error' });
        return { kind: 'failed', reason, trace: trace.reference };
    };
    if (record.phase === 'awaiting-user' && record.waitingDecisions?.length) {
        if (!(await hooks.decisionSettled?.(record.waitingDecisions))) return { kind: 'awaiting-decision', decisions: record.waitingDecisions };
        const feedback = await hooks.decisionFeedback?.(record.waitingDecisions);
        await save({ phase: 'executing', waitingDecisions: undefined, feedback });
    }
    // Resume an awaiting-user checkpoint only with a real reply in its chat.
    if (record.phase === 'awaiting-user' && record.waitingChat) {
        const stored = await environment.chats.find(record.waitingChat);
        // The reply routed to this question, else the first User message after it.
        const reply = record.answerMessage !== undefined ? stored?.chat.messages[record.answerMessage - 1] : stored?.chat.messages.slice(record.awaitedMessages ?? 0).find((message) => message.senderKey === 'user');
        // A valid answer reopens the chat; resolving it without an answer lets the task continue with what it has.
        // Another question of the same chat may still wait: this one is answered by its own routed reply.
        if (!stored || (!reply && stored.chat.status !== 'resolved')) return { kind: 'awaiting-user', chat: record.waitingChat };
        await trace.event('user-reply', { chat: stored.chat.name, at: reply?.at, reply: reply?.text ?? '(resolved without a reply)' });
        await save({ phase: 'executing', waitingChat: undefined, waitingChatMessage: undefined, awaitedMessages: undefined, answerMessage: undefined, chats: [...new Set([...(record.chats ?? []), stored.chat.name])] });
    }
    if (record.phase === 'awaiting-user' && record.waitingBrowser) {
        const receipt = hooks.browserHandoff?.(record.waitingBrowser);
        if (!receipt?.ready) return { kind: 'awaiting-browser', id: record.waitingBrowser };
        await trace.event('browser-handoff-settled', { runId: record.runId, id: record.waitingBrowser });
        await save({ phase: 'executing', waitingBrowser: undefined, feedback: receipt.feedback });
    }
    // Resume a Wallet wait only once its login request was resolved (or dismissed) through the protected interface.
    if (record.phase === 'awaiting-user' && record.waitingWallet) {
        const request = hooks.walletAction?.(record.waitingWallet);
        if (request?.state === 'pending') return { kind: 'awaiting-wallet', action: record.waitingWallet, origin: request.origin };
        await trace.event('wallet-settled', { runId: record.runId, action: record.waitingWallet, state: request?.state ?? 'unknown' });
        const feedback = request?.feedback ?? (
            request?.state === 'resolved'
                ? `The owner added the login for ${request.origin} to the Wallet. Open the site's login page again in your browser and call wallet_login: the Wallet signs in automatically.`
                : `The owner dismissed the Wallet login request${request ? ` for ${request.origin}` : ''}. Continue without that login if the task allows it; otherwise report the task as blocked with the reason.`);
        await save({ phase: 'executing', waitingWallet: undefined, feedback });
    }
    // The supervisor resumes a prerequisite wait once its tasks are settled (and states their outcome as feedback).
    if (record.phase === 'awaiting-task') {
        await trace.event('prerequisites-settled', { runId: record.runId, tasks: record.waitingTasks ?? [] });
        await save({ phase: 'executing', waitingTasks: undefined, feedback: record.feedback ?? `The prerequisite tasks ${(record.waitingTasks ?? []).map((name) => `{${name}}`).join(', ')} are settled. Continue this task from the current state.` });
    }

    if (record.phase === 'failed') return { kind: 'failed', reason: record.failure ?? 'The task needs recovery.', trace: trace.reference };
    if (record.phase === 'committed' || record.phase === 'synchronizing') {
        await state.clearActive(record.runId);
        return { kind: 'completed', commit: record.commitSha, summary: 'Recovered a committed result.', changedPaths: [] };
    }
    let skipAgent = record.phase === 'checking' || record.phase === 'finalizing' || record.phase === 'committing';
    if (record.history.length && record.phase === 'executing' && !record.feedback && !record.chats?.length) {
        record = { ...record, feedback: 'A previous attempt was interrupted. The working tree may contain its partial changes: inspect them and continue. Do not repeat external actions without verifying their current state and the action records listed above.' };
    }

    // The changes this run's instructions contain; the Book read at the claim is what its prompt was built from.
    const startedAt = Date.parse(record.startedAt);
    const receivedChanges = new Set(applicableChanges(task, { startedAt }).map((change) => change.id));
    /** Whether the Book now holds a change this run has not worked from, or ended this work: the result would be stale. */
    const instructionsMovedOn = async (): Promise<boolean> => {
        if (!task.source.path.endsWith('.book')) return false;
        const current = readTaskBook({ source: await readFile(task.source.path, 'utf8'), path: task.source.path, relativePath: task.source.relativePath, order: 0, timeZone: environment.timeZone });
        if (!current) return false;
        if ((current.status === 'cancelled' || current.status === 'retired') && current.statusScope !== 'future') return true;
        return applicableChanges(current, { startedAt }).some((change) => !receivedChanges.has(change.id));
    };
    /** Leaves the run checkpointed so that its continuation starts from the current Book, spending no attempt. */
    const stopAtStaleResult = async (): Promise<ExecutionOutcome> => {
        hooks.emit({ type: 'activity', text: `"${task.title}" holds its result: a newer change to the task was accepted, so it continues from the current instructions.` });
        await trace.event('stale-result', { runId: record.runId });
        await revertCompletionOf?.();
        await save({ phase: 'executing', attempt: Math.max(0, record.attempt - 1), feedback: 'A newer change to this task arrived before its result was recorded. Inspect the work so far and bring it in line with the current instructions.' });
        return { kind: 'interrupted' };
    };
    let revertCompletionOf: (() => Promise<void>) | undefined;

    for (;;) {
        if (environment.signal.aborted) {
            await save({});
            await trace.event('interrupted', { runId: record.runId, phase: record.phase });
            return { kind: 'interrupted' };
        }
        if (!skipAgent) {
            const attempt = record.attempt + 1;
            if (attempt > repairBudget) return await fail(`The requested outcome was not accepted after ${repairBudget} attempts. Last problem: ${record.feedback ?? 'unknown'}`);
            await save({ phase: 'executing', attempt });
            hooks.emit({ type: 'phase', phase: attempt > 1 ? 'repairing' : 'executing', detail: attempt > 1 ? `repair attempt ${attempt}/${repairBudget}` : undefined });
            hooks.emit({ type: 'attempt', attempt, budget: repairBudget });
            const attemptLabel = `${record.runId}-a${attempt}${record.technicalRetries ? `-t${record.technicalRetries}` : ''}`;
            // Referenced knowledge is resolved once per attempt, so its rules cannot change halfway through its evaluations.
            const taskAgent = task.source.kind === 'book' ? await withBookKnowledge(agent, environment.catalog, parseBook(task.text), task.source.relativePath) : agent;
            const knowledge = await resolveAgentKnowledge(project, environment.env, taskAgent, { inline: true });
            const { conversations, chatAttachments } = await taskChatContext(project.root, environment.chats, record.originChat ?? chatOriginOf(task.origin), record.chats ?? []);
            const tools: BridgeTool[] = [];
            const plugin = item.route.plugin;
            if (plugin.capabilities.mcp) {
                tools.push(
                    ...teamTools({
                        project,
                        catalog: environment.catalog,
                        pool: environment.pool,
                        settings,
                        chats,
                        task: { ref: task.ref, title: task.title, occurrence: record.occurrence },
                        trace,
                        agentName: agent.name,
                        harness: selection.harness,
                        depth: 0,
                        budget,
                        questionsAllowed: environment.questionsAllowed,
                        signal: environment.forceSignal,
                        interruptSignal: environment.interruptSignal,
                        onUserChat: (chat) => {
                            pending.chat = chat;
                        },
                        onActivity: (text) => hooks.emit({ type: 'activity', text }),
                        onConsultation: (consultation) => hooks.emit({ type: 'consultation', ...consultation }),
                        usage: { file: taskUsageFile(trace.directory), parent: { kind: 'task', name: task.title } },
                    }),
                    ...(hooks.extraTools?.({ declarations: integrationDeclarations(taskAgent), signal: environment.forceSignal, chats, agent: agent.name, onUserChat: (chat) => (pending.chat = chat), onWalletWait: (action) => (pending.wallet = action), onDecisionWait: (name) => { pending.decisions.push(name); }, trace, attempt: attemptLabel, occurrence: record.occurrence, methodology: knowledge.evidence }) ?? []),
                );
                if (hooks.claimFiles) tools.push(claimFilesTool(hooks.claimFiles));
                if (hooks.createPrerequisite) {
                    tools.push(
                        prerequisiteTool(hooks.createPrerequisite, task, async (name) => {
                            pending.prerequisites.push(name);
                            // The dependency is real Book data: the waiting task declares it (part of its own result).
                            if (task.source.kind === 'book') {
                                await writeFileAtomic(task.source.path, appendCommitment(await readFile(task.source.path, 'utf8'), 'TASK DEPENDS ON', `{${name}}`));
                                hooks.own?.([task.source.path]);
                            }
                            await trace.event('prerequisite-created', { runId: record.runId, task: name });
                            hooks.emit({ type: 'activity', text: `"${task.title}" created its prerequisite {${name}}.` });
                        }),
                    );
                }
            }
            const prompt = buildTaskPrompt({
                agent: knowledge.agent,
                task,
                projectRoot: project.root,
                tasksDirectory: toProjectRelative(project.root, environment.tasksDirectory),
                context: context !== undefined && contextFile ? { name: contextFile, content: context } : undefined,
                check: check ?? undefined,
                tools: { integrations: tools.some((tool) => tool.name === 'integration_search'), team: tools.some((tool) => tool.name === 'consult'), askUser: tools.some((tool) => tool.name === 'ask_user'), prerequisite: tools.some((tool) => tool.name === 'create_prerequisite_task'), browser: tools.some((tool) => tool.name.startsWith('browser_')), browserHandoff: tools.some((tool) => tool.name === 'browser_offer_handoff'), computer: tools.some((tool) => tool.name.startsWith('computer_')), claimFiles: tools.some((tool) => tool.name === 'claim_files'), wallet: tools.some((tool) => tool.name === 'wallet_login'), actions: tools.some((tool) => tool.name === 'record_external_action'), decisions: tools.some((tool) => tool.name === 'request_decision') },
                actions: tools.some((tool) => tool.name === 'record_external_action') ? await hooks.actionContext?.() : undefined,
                feedback: record.feedback,
                attempt,
                extra: [item.extraPrompt, await hooks.decisionContext?.(agent.name)].filter(Boolean).join('\n\n'),
                conversations,
                chatAttachments,
                creationStamp: creationTimestamp(Date.now(), environment.timeZone),
                runStartedAt: Date.parse(record.startedAt),
            });
            const bridge = tools.length ? await ToolBridge.start(tools) : undefined;
            const promptDirectory = await ensureDirectory(project.runtime.temporary);
            const promptFile = join(promptDirectory, `prompt-${record.runId}-${attempt}.md`);
            await writeFile(promptFile, prompt);
            const harnessLabel = `${plugin.displayName} ${item.route.inspection.version ?? ''}${selection.tool ? ` · tool ${selection.tool}` : ''}`.trim();
            // The acquired instance: the run keeps its revision even if the saved tool changes or a same-name tool replaces it.
            const instance = selection.tool ? (retainedInstance ?? environment.pool.instance(selection.tool)) : undefined;
            if (instance) retainedInstance = instance;
            /** Capture before awaiting: live edits govern later selections, never this dispatched use or its failure. */
            const acquiredContext = instance ? { projectRoot: project.root, tool: instance, env: environment.pool.environment(instance) } : undefined;
            await trace.section(`Attempt ${attempt}/${repairBudget}${record.technicalRetries ? ` (technical retry ${record.technicalRetries})` : ''} · ${runLabel}`, [
                `Agent: ${agent.name} · Harness: ${harnessLabel} · Model: ${selection.model ?? '(harness default)'} · Thinking: ${selection.thinkingLevel ?? '(default)'}`,
                `Started: ${new Date().toISOString()}`,
                '',
                '## Prompt',
                '',
                bridge ? prompt.split(bridge.secret).join('[REDACTED]') : prompt,
                '## Harness output (as exposed to Promptbook; hidden reasoning is never captured)',
                '',
            ]);
            await trace.event('attempt-started', {
                runId: record.runId,
                attempt,
                occurrence: record.occurrence,
                technicalRetry: record.technicalRetries,
                agent: agent.name,
                ...(record.handover ? { handoverFrom: record.handover.from } : {}),
                harness: selection.harness,
                tool: selection.tool ?? null,
                harnessVersion: item.route.inspection.version,
                model: selection.model ?? null,
                thinkingLevel: selection.thinkingLevel ?? null,
                engineVersion: ENGINE_VERSION,
            });
            if (knowledge.evidence.sources.length) await trace.event('knowledge', { runId: record.runId, attempt, sources: knowledge.evidence.sources });
            resetPending();
            hooks.turn?.('begin');
            let inputAccepted = false;
            let substantiveEvent = false;
            try {
                lastResult = await runHarnessInSession(
                    environment.sessions,
                    {
                        key: `task:${record.runId}`,
                        agent: agent.name,
                        work: { kind: 'task', task: task.title, ref: task.ref, source: task.source.relativePath, ...(record.occurrence ? { occurrence: record.occurrence } : {}), run: record.runId, workKind: item.kind },
                        tool: selection.tool,
                        harnessVersion: item.route.inspection.version,
                        model: selection.model,
                        thinkingLevel: selection.thinkingLevel,
                        authentication: item.route.inspection.authentication,
                        account: instance?.accountProfile,
                        redact: bridge ? (text) => text.split(bridge.secret).join('[REDACTED]') : undefined,
                    },
                    plugin,
                    {
                        projectRoot: project.root,
                        cwd: project.root,
                        prompt,
                        promptFile,
                        model: selection.model,
                        thinkingLevel: selection.thinkingLevel,
                        baseUrl: selection.baseUrl,
                        localRoute: selection.localRoute,
                        readOnly: false,
                        mcp: bridge?.launch(),
                        env: acquiredContext?.env ?? environment.env,
                        timeoutMs: TURN_TIMEOUT_MS,
                        stallTimeoutMs: setting<number>(settings, 'execution.stallTimeout'),
                        signal: environment.forceSignal,
                        interruptSignal: environment.interruptSignal,
                        allowCredits: setting<boolean>(settings, 'execution.isCreditFallbackAllowed'),
                        authentication: item.route.inspection.authentication,
                        readableDirectories: documentationDirectories(taskAgent),
                        onEvent: (event) => {
                            // A work event (tool activity, output, usage, file changes) can imply an external effect or
                            // provider-only context. Only an early provider refusal with none of this evidence can be
                            // safely rerouted without starting part of the task again.
                            if (['activity', 'message', 'partial', 'reasoning', 'usage', 'files'].includes(event.type)) substantiveEvent = true;
                            // The first event of the provider shows that it accepted this turn's exact input.
                            if (receivedChanges.size && !inputAccepted) {
                                inputAccepted = true;
                                hooks.instructions?.('delivered', [...receivedChanges], task.source.relativePath);
                            }
                            if (event.type === 'activity') hooks.emit({ type: 'activity', text: event.text });
                            else if (event.type === 'files') hooks.edited?.(event.paths);
                            else if (event.type === 'error') hooks.emit({ type: 'activity', text: event.text, level: 'warning' });
                            else if (event.type === 'model') hooks.emit({ type: 'model', model: event.model });
                        },
                        onOutput: (stream, line) => trace.output(stream, bridge ? line.split(bridge.secret).join('[REDACTED]') : line),
                    },
                    item.route.inspection.executablePath ?? plugin.executable,
                    // Interrupted work continues in its own provider session, keeping its context; a repair starts fresh.
                    { detail: `Attempt ${attempt}/${repairBudget}`, continueSession: record.history[record.history.length - 1]?.outcome === 'cancelled' || Boolean(record.availabilityWait) },
                );
            } finally {
                hooks.turn?.('end');
                await bridge?.close();
                await rm(promptFile, { force: true });
            }
            // A completed turn that received the changes is their processing acknowledgement; a broken one proves nothing.
            if (receivedChanges.size && inputAccepted) hooks.instructions?.(lastResult.outcome === 'completed' ? 'applied' : 'uncertain', [...receivedChanges], task.source.relativePath);
            // Raw usage of every attempt (failed and interrupted ones too) is durable evidence next to the trace.
            await appendUsage(
                taskUsageFile(trace.directory),
                usageRecords({
                    observations: lastResult.observations,
                    startedAt: lastResult.startedAt,
                    harness: plugin.id,
                    tool: selection.tool,
                    model: lastResult.model ?? selection.model,
                    authentication: item.route.inspection.authentication,
                    connection: selection,
                    outcome: lastResult.outcome,
                    attribution: {
                        agent: agent.name,
                        owner: agent.name,
                        initiator: item.kind === 'task' || item.kind === 'intent' ? 'User' : 'engine',
                        work: { kind: item.kind, task: task.title, source: task.source.relativePath, run: record.runId, ...(record.occurrence ? { occurrence: record.occurrence } : {}), attempt },
                    },
                }),
            ).catch((error: unknown) => hooks.emit({ type: 'activity', text: `Usage evidence could not be saved: ${errorMessage(error)}`, level: 'warning' }));
            // Ownership of what this turn changed is settled (and recorded) right after the turn.
            await save({});
            const changedPaths = await changed().catch(() => undefined);
            await trace.text(`\n## Attempt outcome\n\n${lastResult.outcome}: ${lastResult.diagnostic}\nExit code: ${String(lastResult.exitCode)} · duration ${Math.round(lastResult.durationMs / 1000)}s${lastResult.model ? ` · model ${lastResult.model}` : ''}`);
            await trace.event('attempt-finished', {
                runId: record.runId,
                attempt,
                outcome: lastResult.outcome,
                diagnostic: lastResult.diagnostic,
                exitCode: lastResult.exitCode,
                durationMs: lastResult.durationMs,
                model: lastResult.model ?? null,
                usage: lastResult.usage ?? null,
                costUsd: lastResult.costUsd ?? null,
            });
            const history = [...record.history, { attempt, outcome: lastResult.outcome, diagnostic: lastResult.diagnostic, trace: trace.reference, occurrence: record.occurrence, at: new Date().toISOString() }];
            await save({ history, feedback: undefined, ...(!lastResult.availability && lastResult.outcome !== 'quota' ? { availabilityWait: undefined } : {}) });
            const decisionBlockers = [...new Set([...pending.decisions, ...(await hooks.decisionBlockers?.() ?? [])])];
            if (decisionBlockers.length) {
                const decisions = decisionBlockers;
                await save({ phase: 'awaiting-user', waitingDecisions: decisions, attempt: attempt - 1 });
                hooks.emit({ type: 'phase', phase: 'awaiting-user', detail: 'Waiting for decisions' });
                await trace.event('awaiting-decision', { runId: record.runId, decisions });
                await finishResult('awaiting-user', 'Waiting for a human decision.');
                return { kind: 'awaiting-decision', decisions };
            }
            // An agent's pending offer parks immediately. An explicit takeover arriving during pacing also
            // interrupts its wait and is checked again before the browser scope can be closed or reused.
            let browserHandoff = hooks.pendingBrowserHandoff?.();
            const waitAfterPrompt = setting<number>(settings, 'execution.waitAfterPrompt');
            if (!browserHandoff && waitAfterPrompt > 0 && !environment.signal.aborted)
                await hooks.wait(waitAfterPrompt, { kind: 'pacing', reason: 'Pause after a harness call (--wait-after-prompt).' });
            browserHandoff ??= hooks.pendingBrowserHandoff?.();
            if (browserHandoff) {
                await save({ phase: 'awaiting-user', waitingBrowser: browserHandoff, attempt: attempt - 1 });
                hooks.emit({ type: 'phase', phase: 'awaiting-user', detail: 'Browser handoff' });
                await trace.event('awaiting-browser-handoff', { runId: record.runId, id: browserHandoff });
                await finishResult('awaiting-user', 'Waiting for browser handoff.');
                return { kind: 'awaiting-browser', id: browserHandoff };
            }
            if (lastResult.outcome === 'cancelled' || environment.signal.aborted) {
                await save({ attempt: attempt - 1 });
                await trace.event('interrupted', { runId: record.runId, attempt });
                return { kind: 'interrupted' };
            }
            if (lastResult.outcome === 'authentication') {
                if (selection.tool) environment.pool.markUnavailable(selection.tool, 'authentication', `Authentication failed: ${lastResult.diagnostic}`, QUOTA_BACKOFF_MS, acquiredContext);
                environment.pool.invalidate(selection.tool ?? selection.harness);
                await save({ attempt: attempt - 1 });
                // The repair names this instance: its own account context, or its own key for an API instance.
                const failed = selection.tool ? environment.pool.instance(selection.tool) : undefined;
                const next = !failed ? plugin.loginHint : failed.authentication === 'NATIVE' ? nativeSignInAction(failed, plugin.loginHint) : `Replace its key: ptbk tool modify ${failed.name} --api-key-stdin`;
                return { kind: 'setup', reason: lastResult.diagnostic, next, tool: selection.tool };
            }
            if (lastResult.availability || lastResult.outcome === 'quota') {
                const availability = lastResult.availability ?? { kind: 'quota' as const, ...(lastResult.quotaResetAt ? { recheckAt: new Date(lastResult.quotaResetAt).toISOString() } : {}) };
                const retryAfterMs = selection.tool ? environment.pool.markAvailability(selection.tool, lastResult, acquiredContext) : availabilityWait(availability);
                const recheckAt = new Date(Date.now() + retryAfterMs).toISOString();
                // Preserve previous work and native session whenever we cannot demonstrate that the refusal preceded
                // task work; even a fileless task may have performed an external action via a provider tool.
                const mayReroute = (record.history.length === 1 || record.availabilityWait?.mayReroute === true)
                    && !substantiveEvent && !lastResult.messages.length && !lastResult.observations.length
                    && !pending.chat && !pending.wallet && !pending.prerequisites.length
                    && changedPaths !== undefined && changedPaths.every(path => record.createdPaths.includes(path));
                const connectionIdentity = acquiredContext ? harnessAvailabilityIdentity(acquiredContext) : undefined;
                await save({ attempt: attempt - 1, availabilityWait: { ...availability, recheckAt, reason: lastResult.diagnostic, mayReroute, toolName: selection.tool, ...(connectionIdentity ? { connectionIdentity } : {}) } });
                await trace.event('waiting', { reason: availability.kind, tool: selection.tool ?? null, diagnostic: lastResult.diagnostic, retryAfterMs, reportedReset: availability.recheckAt ?? null, mayReroute });
                return { kind: 'quota', reason: lastResult.diagnostic, retryAfterMs, tool: selection.tool };
            }
            const report = parseAgentReport(lastResult.messages);
            if (pending.chat && (!report || report.status === 'waiting-for-user')) {
                await save({ phase: 'awaiting-user', waitingChat: pending.chat.chat, waitingChatMessage: pending.chat.awaited, awaitedMessages: pending.chat.awaited, chats: [...new Set([...(record.chats ?? []), pending.chat.chat])], attempt: attempt - 1 });
                hooks.emit({ type: 'phase', phase: 'awaiting-user', detail: `{${pending.chat.chat}}` });
                await trace.event('awaiting-user', { runId: record.runId, chat: pending.chat.chat });
                await finishResult('awaiting-user', `Waiting for the user's reply in the chat {${pending.chat.chat}}.`);
                return { kind: 'awaiting-user', chat: pending.chat.chat };
            }
            if (pending.wallet && (!report || report.status === 'waiting-for-user')) {
                // The run checkpoints without a chat question: the owner answers in the Wallet's protected interface.
                await save({ phase: 'awaiting-user', waitingWallet: pending.wallet, attempt: attempt - 1 });
                const request = hooks.walletAction?.(pending.wallet);
                const origin = request?.origin;
                hooks.emit({ type: 'phase', phase: 'awaiting-user', detail: `${request?.integration ? 'Integration access' : 'Wallet login'}${origin ? ` for ${origin}` : ''}` });
                await trace.event('awaiting-wallet', { runId: record.runId, action: pending.wallet, origin: origin ?? null });
                await finishResult('awaiting-user', request?.integration ? 'Waiting for integration access through the protected project controls.' : `Waiting for a website login${origin ? ` for ${origin}` : ''} that the owner adds in the Wallet.`);
                return { kind: 'awaiting-wallet', action: pending.wallet, origin };
            }
            if (pending.prerequisites.length && lastResult.outcome === 'completed' && (!report || report.status === 'waiting-for-task')) {
                // The original task keeps its goal and phase: it continues where it stopped once the supporting work is done.
                const waitingTasks = [...new Set([...(record.waitingTasks ?? []), ...pending.prerequisites])];
                await save({ phase: 'awaiting-task', waitingTasks, attempt: attempt - 1, feedback: undefined });
                hooks.emit({ type: 'activity', text: `"${task.title}" waits for its prerequisite ${waitingTasks.map((name) => `{${name}}`).join(', ')}; independent work continues.` });
                await trace.event('awaiting-task', { runId: record.runId, tasks: waitingTasks });
                return { kind: 'awaiting-task', tasks: waitingTasks };
            }
            if (lastResult.outcome !== 'completed') {
                const technical = record.technicalRetries + 1;
                // A turn that ran into its hours-long time limit is real (paid) work, not an outage to retry hourly.
                if (technical > technicalBudget) return await fail(`${lastResult.diagnostic} (technical retries exhausted)`, lastResult.outcome !== 'timed-out');
                // A ready, compatible same-variant instance serves the continuation before this route is repeated; the
                // switch consumes the same technical budget and the failure is recorded against the acquired connection.
                const fallback = selection.tool && !environment.signal.aborted ? environment.pool.fallbackFor(selection) : undefined;
                if (fallback && selection.tool) {
                    environment.pool.markTechnical(selection.tool, lastResult.diagnostic, acquiredContext);
                    await save({ technicalRetries: technical, attempt: attempt - 1, feedback: `The previous run ended with a technical failure (${lastResult.diagnostic}). Continue the task.` });
                    hooks.emit({ type: 'activity', text: `${lastResult.diagnostic} — continuing with the same-variant fallback ${fallback.name} (technical retry ${technical}/${technicalBudget})`, level: 'warning' });
                    await trace.event('technical-fallback', { runId: record.runId, retry: technical, budget: technicalBudget, diagnostic: lastResult.diagnostic, tool: selection.tool, fallback: fallback.name });
                    return { kind: 'fallback', reason: lastResult.diagnostic, tool: selection.tool, fallback: fallback.name };
                }
                await save({ technicalRetries: technical, attempt: attempt - 1, feedback: `The previous run ended with a technical failure (${lastResult.diagnostic}). Continue the task.` });
                hooks.emit({ type: 'activity', text: `${lastResult.diagnostic} — technical retry ${technical}/${technicalBudget}`, level: 'warning' });
                await trace.event('technical-retry', { runId: record.runId, retry: technical, budget: technicalBudget, diagnostic: lastResult.diagnostic });
                const waited = await hooks.wait(setting<number>(settings, 'execution.waitAfterError'), { kind: 'error-backoff', reason: `Technical failure: ${lastResult.diagnostic}` });
                if (waited === 'cancelled') return { kind: 'interrupted' };
                continue;
            }
            if (!report) {
                await save({ feedback: 'Your final message did not end with the required PTBK_RESULT line, so the outcome could not be verified. Verify the result and end with the completion line.' });
                await trace.event('repair-needed', { attempt, reason: 'missing completion report' });
                continue;
            }
            lastReport = report;
            await trace.event('report', { attempt, status: report.status, summary: report.summary, reason: report.reason });
            if (pending.chat && report.status !== 'waiting-for-user') {
                // The question no longer blocks the task; the chat stays as an ordinary open conversation.
                await environment.chats.setStatus(pending.chat.chat, 'open').catch(() => undefined);
            }
            if (report.status === 'blocked') return await fail(`${agent.name} reported the task as blocked: ${report.reason ?? report.summary}`);
            if (report.status === 'waiting-for-user') {
                await save({ feedback: 'You reported waiting-for-user without calling ask_user. Ask through the tool only for a genuine blocker, or complete the task.' });
                continue;
            }
            if (report.status === 'waiting-for-task') {
                await save({ feedback: 'You reported waiting-for-task without creating a prerequisite through create_prerequisite_task. Create the supporting task this task really depends on, or complete the task.' });
                continue;
            }
            if (item.validateReport) {
                const validation = await item.validateReport(report, await changed());
                if (!validation.ok) {
                    await save({ feedback: validation.feedback });
                    await trace.event('repair-needed', { attempt, reason: validation.feedback });
                    continue;
                }
                const extra = (await validation.apply?.()) ?? [];
                if (extra.length) await save({ createdPaths: [...new Set([...record.createdPaths, ...extra.map((path) => relativeKey(environment, path))])] });
            }
            const followUpProblems = await newTaskBookProblems(environment, await changed());
            if (followUpProblems.length) {
                const feedback = `Fix the new task Books before the result is accepted:\n${followUpProblems.map((problem) => `- ${problem}`).join('\n')}`;
                await save({ feedback });
                await trace.event('repair-needed', { attempt, reason: feedback });
                continue;
            }
            const migrateCommand = setting<string | undefined>(settings, 'execution.migrateCommand');
            if (setting<boolean>(settings, 'execution.isAutoMigrateEnabled') && migrateCommand) {
                hooks.emit({ type: 'activity', text: `Running migration hook: ${migrateCommand}` });
                const migration = await runCheck(project.root, migrateCommand, { env: environment.env, signal: environment.forceSignal, interruptSignal: environment.interruptSignal });
                await trace.event('migration-hook', { command: migrateCommand, passed: migration.passed, exitCode: migration.exitCode });
                if (!migration.passed) {
                    await save({ feedback: `The migration hook \`${migrateCommand}\` failed:\n\n${migration.output}` });
                    continue;
                }
            }
            if (setting<boolean>(settings, 'execution.isLineEndingNormalizationEnabled')) await normalizeLineEndings(environment, await changed());
        }
        skipAgent = false;

        // Finalize: completion record + follow-ups, then checks on exactly that content.
        if (!record.completionApplied) {
            await save({ phase: 'finalizing' });
            hooks.emit({ type: 'phase', phase: 'finalizing' });
            const activation = isRecurring(task) ? (await state.readActivations())[task.key] : undefined;
            const originalSource = await readFile(task.source.path, 'utf8');
            try {
                await applyCompletion(environment, item, Date.now(), activation);
            } catch (error) {
                return await fail(errorMessage(error));
            }
            const created: string[] = [];
            const wantsLearning = typeof item.learning === 'function' ? item.learning(await changed()) : item.learning;
            if (wantsLearning && setting<boolean>(settings, 'learning.isEnabled') && agent.definition && !isTeacher(agent.name) && agent.learning.open) {
                const learning = await createLearningTask({
                    // Agent Books belong to the project's own catalog root.
                    projectRoot: environment.catalog.root,
                    tasksDirectory: environment.tasksDirectory,
                    task,
                    taskRef: task.ref,
                    agent,
                    trace: trace.reference,
                    occurrence: record.occurrence,
                    language: settings.projectLanguage,
                    timeZone: environment.timeZone,
                    taken: environment.takenNames(),
                });
                created.push(relativeKey(environment, learning.path));
                hooks.own?.([learning.path]);
            }
            await save({ completionApplied: true, completionBackup: { source: originalSource, created, stamped: await readFile(task.source.path, 'utf8').catch(() => undefined) }, createdPaths: [...new Set([...record.createdPaths, ...created])] });
        }
        const revertCompletion = async (): Promise<void> => {
            const backup = record.completionBackup;
            if (backup) {
                // Anything appended after the completion stamp (a task change accepted meanwhile) is kept.
                const now = await readFile(task.source.path, 'utf8').catch(() => undefined);
                const stamped = backup.stamped?.trimEnd();
                const appended = stamped && now?.startsWith(stamped) ? now.slice(stamped.length) : '';
                await writeFileAtomic(task.source.path, appended.trim() ? `${backup.source.trimEnd()}${appended}` : backup.source);
                for (const path of backup.created) await rm(resolve(project.root, path), { force: true });
            }
            await save({ completionApplied: false, completionBackup: undefined, createdPaths: record.createdPaths.filter((path) => !backup?.created.includes(path)) });
        };
        revertCompletionOf = revertCompletion;

        if (check && isCheckPlaceholder(check)) {
            // The informational placeholder is not validation: it is never run or reported as a passed check.
            hooks.emit({ type: 'activity', text: 'Real automated validation is not configured (informational check placeholder); the result rests on the agent’s own verification.' });
            await trace.event('check', { command: check, placeholder: true, passed: null, note: 'real automated validation is not configured' });
        } else if (check) {
            await save({ phase: 'checking' });
            hooks.emit({ type: 'phase', phase: 'checking', detail: check });
            hooks.emit({ type: 'activity', text: `Running check: ${check}` });
            // Validate a coherent tree: a failure while other active work holds uncommitted files is rechecked once
            // that work has settled (no repair attempt is spent on someone else's partial state) unless the output
            // names this run's own files, and a pass is only trusted when this run's files did not change meanwhile.
            let result: Awaited<ReturnType<typeof runCheck>>;
            for (let round = 0; ; round++) {
                const before = await ownedHashes(environment, await changed());
                result = await runCheck(project.root, check, { env: environment.env, signal: environment.forceSignal, interruptSignal: environment.interruptSignal });
                if (environment.signal.aborted) break;
                const foreign = hooks.foreignChanges?.() ?? [];
                const names = (path: string): boolean => result.output.includes(path) || (basename(path).length > 3 && result.output.includes(basename(path)));
                const own = !result.passed && foreign.length ? (await changed()).some(names) && !foreign.some(names) : false;
                if (!result.passed && foreign.length && !own && hooks.waitForForeign && round < 3) {
                    hooks.emit({ type: 'activity', text: `Check failed while other work holds uncommitted changes (${foreign.slice(0, 4).join(', ')}${foreign.length > 4 ? ', …' : ''}); rechecking once they are committed.` });
                    await trace.event('check-deferred', { command: check, exitCode: result.exitCode, foreign });
                    await hooks.waitForForeign(environment.signal);
                    continue;
                }
                const after = await ownedHashes(environment, await changed());
                if (result.passed && round < 3 && JSON.stringify(before) !== JSON.stringify(after)) {
                    hooks.emit({ type: 'activity', text: 'Files of this task changed while the check ran (for example your own edit); checking again.' });
                    await trace.event('check-stale', { command: check });
                    continue;
                }
                break;
            }
            await trace.section(`Check \`${check}\` (${result.passed ? 'passed' : 'failed'}, exit ${String(result.exitCode)})`, [result.output]);
            await trace.event('check', { command: check, passed: result.passed, exitCode: result.exitCode, durationMs: result.durationMs, failure: result.failure });
            if (environment.signal.aborted) return { kind: 'interrupted' };
            if (result.failure && !result.passed && result.exitCode === null) {
                hooks.emit({ type: 'activity', text: `Check could not run: ${result.failure}`, level: 'error' });
            }
            if (!result.passed) {
                hooks.emit({ type: 'activity', text: `Check failed (exit ${String(result.exitCode)})`, level: 'warning' });
                await revertCompletion();
                await save({ phase: 'executing', feedback: `The project check \`${check}\` failed (exit ${String(result.exitCode)}${result.failure ? `, ${result.failure}` : ''}). Fix the cause without weakening the check:\n\n\`\`\`\n${result.output.slice(-12_000)}\n\`\`\`` });
                if (record.attempt >= repairBudget) return await fail(`The project check \`${check}\` still fails after ${repairBudget} attempts.`);
                continue;
            }
            hooks.emit({ type: 'activity', text: `Check passed (${Math.round(result.durationMs / 1000)}s)` });
        }

        if (await instructionsMovedOn()) return await stopAtStaleResult();
        // Persist: one scoped commit with the result, completion, follow-ups and policy-eligible traces.
        const owned = await changed();
        if (environment.commit) {
            await save({ phase: 'committing' });
            hooks.emit({ type: 'phase', phase: 'committing' });
            const existing = await findCommitWithTrailer(environment.repositoryRoot, 'PTBK-Run', record.runId);
            let sha = existing;
            if (!sha) {
                try {
                    await hooks.beforeCommit?.().catch(() => undefined);
                    await hooks.finalizeEvidence?.(trace).catch((error: unknown) => hooks.emit({ type: 'activity', text: `Evidence limitation: ${errorMessage(error)}`, level: 'warning' }));
                    const names = await commitTaskNames(environment, task, owned, item.relatedTaskNames ?? []);
                    await trace.event('committing', { runId: record.runId, paths: owned, createdTasks: names.created, relatedTasks: names.related });
                    const evidence = await traceCommitPaths(environment, trace);
                    // A change is accepted under this same lock, so a late completion cannot race past it.
                    const outcome = await hooks.gitLock(async () =>
                        (await instructionsMovedOn()) ? ({ committed: false, stale: true } as const) : await commitPaths({
                            projectRoot: project.root,
                            repositoryRoot: environment.repositoryRoot,
                            paths: [...owned.map((path) => resolve(project.root, path)), ...evidence],
                            subject: agentSubject(agent.name, task.title, RESULT_CATEGORY[record.kind]),
                            agentName: agent.name,
                            body: [assignmentText(task), record.handover ? `Completed by ${record.handover.agent} after ${record.handover.from} could not: ${record.handover.failure}` : ''].filter(Boolean).join('\n\n'),
                            trailers: {
                                'Task-Name': task.title,
                                'PTBK-Agent': agent.name,
                                'Created-Task-Name': names.created,
                                'Related-Task-Name': names.related,
                                'PTBK-Run': record.runId,
                                ...(record.occurrence ? { 'PTBK-Occurrence': record.occurrence } : {}),
                            },
                            temporaryDirectory: project.runtime.temporary,
                            env: environment.env,
                        }),
                    );
                    if ('stale' in outcome) return await stopAtStaleResult();
                    sha = outcome.committed ? outcome.sha : undefined;
                } catch (error) {
                    const reason = errorMessage(error);
                    const details = error instanceof PtbkError ? error.details.reason : undefined;
                    await save({ phase: 'committing', failure: details ?? reason });
                    await trace.event('commit-failed', { runId: record.runId, reason: details ?? reason }, { local: true });
                    await recordDiagnostic(project, { phase: 'commit', message: reason, details: { task: task.ref, reason: details } });
                    hooks.emit({ type: 'activity', text: `Commit failed: ${details ?? reason}`, level: 'error' });
                    return { kind: 'persistence-failed', reason: details ?? reason };
                }
            }
            await save({ phase: 'committed', commitSha: sha });
            // Recorded after the snapshot: the commit cannot contain its own hash.
            await trace.event('committed', { runId: record.runId, occurrence: record.occurrence, commit: sha ?? null }, { local: true });
            const summary = lastReport?.summary || 'Completed.';
            await finishResult('completed', summary, sha);
            await state.clearActive(record.runId);
            hooks.emit({ type: 'activity', text: `Committed ${sha ? sha.slice(0, 8) : '(no changes)'} ${agentSubject(agent.name, task.title, RESULT_CATEGORY[record.kind])}` });
            return { kind: 'completed', commit: sha, summary, changedPaths: owned, report: lastReport };
        }
        await hooks.finalizeEvidence?.(trace).catch(() => undefined);
        const after = await captureSnapshot(environment, hooks.excludedPaths());
        await state.addOwnedUncommitted(Object.fromEntries(owned.map((path) => [path, after[path] ?? null])));
        const summary = lastReport?.summary || 'Completed (uncommitted).';
        await trace.event('completed-uncommitted', { runId: record.runId, occurrence: record.occurrence, paths: owned });
        await finishResult('completed-uncommitted', summary);
        await state.clearActive(record.runId);
        hooks.emit({ type: 'activity', text: `Checked but not committed (--no-commit): ${owned.length} path(s)` });
        return { kind: 'completed', summary, changedPaths: owned, report: lastReport };
    }
}

/**
 * Content fingerprints of a run's changed files (a check result is only trusted for exactly this content).
 */
async function ownedHashes(environment: ExecutionEnvironment, paths: readonly string[]): Promise<Record<string, string | null>> {
    const hashes: Record<string, string | null> = {};
    for (const path of paths) hashes[path] = (await hashFileIfExists(resolve(environment.project.root, path))) ?? null;
    return hashes;
}

/**
 * The `create_prerequisite_task` tool: separate linked supporting work the task cannot continue without. The task keeps
 * its own goal and purpose; it is checkpointed after the turn and continues where it stopped once the prerequisite is
 * completed.
 */
function prerequisiteTool(create: NonNullable<ExecutionHooks['createPrerequisite']>, task: Task, onCreated: (name: string) => Promise<void>): BridgeTool {
    return {
        name: 'create_prerequisite_task',
        description:
            'Create a separate supporting task (for example a missing parser or integration) that this task cannot continue without. Promptbook commits it as an ordinary task linked to this one, records that this task depends on it, and continues this task where it stopped once the prerequisite is completed. After calling it, end your turn with status waiting-for-task. Keep the work the prerequisite needs out of files you changed (they stay yours meanwhile). Not for independent follow-up work.',
        inputSchema: {
            type: 'object',
            properties: {
                title: { type: 'string', description: 'Readable, distinct task name' },
                goal: { type: 'string', description: 'Intended result and constraints of the supporting work' },
                agent: { type: 'string', description: 'Optional responsible agent, e.g. @Developer' },
                purpose: { type: 'string', enum: ['operational', 'content'], description: 'Relative to this project; supporting work is normally operational' },
            },
            required: ['title', 'goal'],
        },
        handler: async (input) => {
            const title = typeof input.title === 'string' ? input.title.trim() : '';
            const goal = typeof input.goal === 'string' ? input.goal.trim() : '';
            if (!title || !goal) return { text: 'Give the prerequisite a title and a goal.', isError: true };
            try {
                const name = await create({
                    title,
                    goal,
                    agent: typeof input.agent === 'string' && input.agent.trim() ? input.agent.trim() : undefined,
                    purpose: input.purpose === 'content' ? 'content' : 'operational',
                    parent: task.title,
                    priority: task.priority.raw,
                });
                await onCreated(name);
                return { text: `Created the prerequisite task {${name}} (committed and linked to this task). End your turn with status waiting-for-task; this task continues from its current state once {${name}} is completed.` };
            } catch (error) {
                return { text: `The prerequisite was not created: ${errorMessage(error)}`, isError: true };
            }
        },
    };
}

/**
 * The `claim_files` tool: claims project files before the agent changes them, so concurrent tasks never write the
 * same file. It returns once the files are owned, or explains which active work still holds them.
 */
function claimFilesTool(claim: NonNullable<ExecutionHooks['claimFiles']>): BridgeTool {
    return {
        name: 'claim_files',
        description:
            'Claim project files (relative paths, new files too) before you change them. Other tasks run concurrently in the same working tree; a file another task is editing waits until it is released. Returns when you own them, or says which work still holds them (then work on other files or try again later).',
        inputSchema: {
            type: 'object',
            properties: { paths: { type: 'array', items: { type: 'string' }, description: 'Project-relative paths you are about to change' } },
            required: ['paths'],
        },
        handler: async (input) => {
            const paths = Array.isArray(input.paths) ? input.paths.filter((path): path is string => typeof path === 'string' && path.trim() !== '').map((path) => path.trim()) : [];
            if (!paths.length) return { text: 'Give the project-relative paths you are about to change.', isError: true };
            const outcome = await claim(paths);
            return { text: outcome.message, isError: !outcome.ok };
        },
    };
}
