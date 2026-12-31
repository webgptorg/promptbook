import { decisionPolicyOf, validateDecisionPolicy, type DecisionPolicy } from '../decisions/policy.js';
import { HarnessUsageService, usageSettings, type HarnessUsageSnapshot } from '../harness/usage.js';
import { ProjectIntegrationService } from '../integrations/project.js';
import type { BrowserHandoffView, BrowserHandoffWork } from '../browser/handoffs.js';
import { createHash, randomUUID } from 'node:crypto';
import { uiTrustDescription } from '../app/build.js';
import type { Readable } from 'node:stream';
import type { KeepAwakeView } from '../power/view.js';
import { AttentionOwner, evidenceFingerprint, type RelevanceVerdict } from './attention-owner.js';
import { nextProgressiveWait, outcomeFingerprint, restoreProgressiveWait, WAITING_POLICIES, withInitialDelay, type ProgressiveSchedule, type WaitingPolicy } from './progressive-waiting.js';
import { watch, type FSWatcher } from 'node:fs';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { PtbkError, errorMessage } from '../common/errors.js';
import { redact } from '../common/redact.js';
import { formatDuration } from '../common/duration.js';
import { confinePath, ensureDirectory, pathExists, toProjectRelative, writeFileAtomic } from '../common/fs.js';
import { Mutex } from '../common/mutex.js';
import { which } from '../common/process.js';
import { windowsHarnessCandidates } from '../harness/windows-executables.js';
import { creationTimestamp, parseDateTime, formatIsoWithOffset, formatShortTime } from '../common/time.js';
import { ENGINE_VERSION, detectInstallation } from '../common/version.js';
import { appendCommitment } from '../book/edit.js';
import { formatAgentReference, normalizeAgentName, parseReferenceValue, referenceName, toReference } from '../book/references.js';
import { isCheckPlaceholder, loadSettings, setting, SETTING_SPECS, serializeSettingValue, updatePolicyOf, updateProjectConfig, type BrowserOverrides, type EffectiveSettings, type LoadedSettings } from '../project/config.js';
import { AgentCatalog, learningPolicyOf, resolveEffectiveAgent, validateAgents, type AgentDefinition } from '../project/agents.js';
import { agentBookDraft, readBookSource, type BookSource, type BookSourceQuery } from '../project/book-sources.js';
import { validateAttachments } from '../chats/store.js';
import { materializeAttachments } from '../ui/attachments.js';
import type { TaskInventoryItem } from '../tasks/views.js';
import { readAtHead, agentSubject, anyPathChanged, commitPaths, git, inspectGit, prefixedSubject, stageableFiles } from '../project/git.js';
import { DecisionStore, type Decision, type DecisionActor, type DecisionMutation } from '../decisions/store.js';
import { ActionLog } from './action-log.js';
import type { MethodologyEvidence } from './knowledge.js';
import { appendBrief, findBrief, projectBriefDigest, readLatestBrief, REPORT_AUTHOR, REPORT_FILE, REPORT_NAME, REPORT_REFERENCE, type ReportView } from './report.js';
import { DesktopFiles, type DesktopFilesView, type FileOperationResult, type FileOperationReview, type TextSaveOutcome, type TextSource } from './desktop-files.js';
import { classifySubject, readCommit, readCurrentChanges, readHistory, type CurrentChangesView, type HistoryDetail, type HistoryOptions, type HistoryView } from '../project/history.js';
import { listFolder, readProjectFile, type FileView, type FolderView } from '../project/files.js';
import { coreReconciliationDescription, prepareCoreAgents, type CorePreparation } from '../project/core-templates.js';
import { isCoreAgent } from '../project/defaults.js';
import { readUsage, summarizeUsage, type UsageFilter, type UsageGrouping, type UsageRow, type UsageSummary } from './usage.js';
import { observePriceLists, readPriceObservations } from './pricing.js';
import { ensureTraceIgnoreRules, traceIgnoreRulesMatch } from '../project/setup.js';
import { runCheck } from '../project/checks.js';
import { newTaskPath, renderTaskBook } from '../tasks/authoring.js';
import { ACTIONS_DIRECTORY, distinctName, generatedName, traceDirectoryOf } from '../tasks/identity.js';
import { BookIndex, CHATS_DIRECTORY } from '../project/books.js';
import { convertLegacyBook } from '../book/convert.js';
import { parseBook, type BookDiagnostic } from '../book/parse.js';
import { renderDeclaration } from '../book/write.js';
import { ChatStore, type ChatSummary, type ChatWrite, type OutstandingRequest } from '../chats/store.js';
import { ChatCommitBatcher } from '../chats/batcher.js';
import { awaitsReply, isHumanFacing } from '../chats/chat-book.js';
import { appendUserMessage, chatAgentChoices, chatDetail, createUserChat, openUserChat, resolveChatInvitations, type ChatAgentChoice, type ChatActivity, type ChatDetail, type ChatRecheckView, type ChatRequestView } from '../chats/service.js';
import { chatOriginOf, chatTaskCommitments, questionAuthor, type ChatTaskCard, type ChatTaskInput } from '../chats/chat-tasks.js';
import { assessAttentionRelevance, composeProjectBrief, findLoginCode, replyInChat, type ConversationContext, type LiveReply, type RelevanceRequest } from '../chats/conversation.js';
import type { VoiceCallView } from '../chats/voice-call.js';
import { resolveMessageAudio } from '../chats/message-audio.js';
import { VoiceCalls, type VoiceAvailabilityReport, type VoiceMediaInput } from './voice-calls.js';
import { migrateLegacyRequests } from '../chats/migration.js';
import type { Project } from '../project/workspace.js';
import { checkHarnessVersion, updateHarness, installHarness } from '../harness/maintenance.js';
import { functionalCheck } from '../harness/preparation.js';
import type { HarnessInspection, HarnessPlugin } from '../harness/types.js';
import { verifyHarness } from '../onboarding/verify-harness.js';
import { HARNESS_PLUGINS, harnessName } from '../harness/registry.js';
import { HarnessSessions, sessionConnection, type SessionClientLaunch, type SessionEntryView } from '../harness/sessions.js';
import { isOutstandingReceipt, receiptLine, TaskControlStore, type TaskControlOperation, type TaskControlOrigin, type TaskControlOutcome, type TaskStatusView } from './task-control.js';
import { originalRoutingModel, readTaskBook } from '../tasks/book-task.js';
import { discoveryNextAt, discoveryOutcome, discoverySchedule, goalDiscoveryPolicy } from './goal-discovery.js';
import { BROWSER_HANDOFF_WAIT, DECISION_WAIT, WALLET_WAIT, evaluateQueue, isUnfinished, selectCandidates, type EvaluatedTask, type RouteCheck, type SelectedTask } from '../tasks/eligibility.js';
import { FairDispatch } from '../tasks/fair-dispatch.js';
import { setMarkdownControl } from '../tasks/markdown.js';
import { isRecurring, nameKey, type Task } from '../tasks/model.js';
import { describePriority } from '../tasks/priority.js';
import { findTask, readTaskQueue } from '../tasks/sources.js';
import { agentView, type BadgeActivity } from '../ui/badges.js';
import type { BridgeTool } from './bridge.js';
import { HANDOVER_ATTEMPTS, captureSnapshot, executeWork, type ExecutionEnvironment, type ExecutionOutcome, type PrerequisiteInput, type WorkItem } from './executor.js';
import {
    applyAssignment,
    assignmentPrompt,
    createAssignmentTask,
    createChatLearningTask,
    createDiscoveryTask,
    createRepairTask,
    routerAgent,
    discoveryPrompt,
    learningPrompt,
    originTarget,
    validateAssignment,
    workKindOf,
} from './generated.js';
import type { RecoveryTarget } from '../onboarding/recovery.js';
import { HarnessPool, instanceEnvironment, accountHome, nativeSetupTool } from './harnesses.js';
import { legacyHarnessId, instanceHarnessToolId, type HarnessToolsBackend, type HarnessToolTarget } from '../app/ai-tools.js';
import { parseEnvironmentReference } from '../tools/environment.js';
import { domainAttention } from './attention.js';
import { taskWaits } from './task-waits.js';
import { HealthSubEngine, type CachePreview, type SwapPlan } from './health.js';
import type { TabControlView } from '../browser/tab-control.js';
import { WalletSubEngine, type LoginContext } from '../wallet/wallet.js';
import { readOperatorIntent, saveOperatorIntent, type ManualPauseCause } from './operator-intent.js';
import { EngineUpdater, type EngineUpdateRequest } from './engine-update.js';
import { SyncCoordinator, type SyncOutcome } from './sync.js';
import { maintainProjectConfiguration } from '../project/configuration.js';
import { projectText } from '../project/language.js';
import { applyToolOperation, type ToolOperationOutcome, type ToolOperationRequest } from '../tools/operations.js';
import { inspectBrowserTool, isCurrentRevision, toolInventory, toolRevision, type BrowserReadiness, type ComputerReadiness, type RetainedToolUse } from '../tools/readiness.js';
import type { TaskChats } from '../chats/task-chats.js';
import type { ComposedSegment } from '../ui/composer.js';
import { completeWithDefaults, executionConstraint, hasThinking, resolveRoute, routeConcrete, routeRouter, routeWithDefaults, type RouteResolution, type RoutingContext } from './routing.js';
import { QueueRouting, type RouterProbe } from './queue-routing.js';
import { describeModel, determinedRow, formatModelContent, formatModelRow, intersectModels, isImpossible, UNCONSTRAINED } from '../book/model.js';
import { harnessVariantOf, toolRuntime } from '../tools/model.js';
import type {
    ActivityView,
    AgentView,
    BlockerView,
    BrowserDetailView,
    ChatAttentionView,
    AppConnectionView,
    CurrentWorkView,
    ErrorView,
    ExecutionContextView,
    ExecutionDetailView,
    PauseReasonView,
    Phase,
    QueueItemView,
    ResultView,
    ServiceSnapshot,
    ToolsView,
    UsageOverview,
    WaitView,
    LocalApiView,
    LocalModelsJobView,
} from './snapshot.js';
import { describeLocalPlan, discoverLocalSetup, planLocalSetup, prepareLocalSetup, type LocalSetupChoices } from '../inference/setup.js';
import { runRuntimeAction } from '../inference/management.js';
import type { RuntimeAction } from '../inference/types.js';
import type { BrowserToolRecord, HarnessToolRecord, InferenceRuntimeToolRecord, ToolRecord } from '../tools/model.js';
import type { HarnessAvailability } from '../harness/types.js';
import { harnessAvailabilityIdentity } from '../harness/availability.js';
import { StateStore, isolationBranch, parkedReadiness, type ActiveRecord, type ChatReplyRecheck, type RecheckSchedule, type RecoverySchedule, type ResultRecord, type RoutingSelection } from './state.js';
import { TaskTrace, sourceRevision } from './task-trace.js';
import { recordDiagnostic } from './traces.js';
import { finishWorktree, isIntegrated } from './isolation.js';
import { FileOwnership, TurnWindows, type FileConflict } from './concurrency.js';
import { shortHash, shortId, slugify } from '../common/ids.js';

/**
 * A local models request of any channel (dashboard, API, desktop).
 *
 * @private agenda supervisor
 */
export type LocalModelsRequest = {
    readonly action: 'discover' | 'setup' | 'runtime' | 'cancel';
    readonly choices?: LocalSetupChoices;
    /** Runtime tool name and action of `runtime`. */
    readonly runtime?: string;
    readonly runtimeAction?: RuntimeAction;
    readonly model?: string;
    /** Explicit destructive acknowledgement of model removal or stopping a service Promptbook did not start. */
    readonly acknowledged?: boolean;
    readonly via: string;
};

/**
 * Process placement of the agenda: the ongoing engine as a daemon or in a foreground terminal, or an in-process
 * host of one explicit finite maintenance operation (`ptbk fix`, `ptbk recover`), never a queue workflow.
 *
 * @private agenda supervisor
 */
export type AgendaMode = 'daemon' | 'foreground' | 'maintenance';

/**
 * Construction options of the agenda.
 *
 * @private agenda supervisor
 */
export type AgendaOptions = {
    readonly project: Project;
    readonly mode: AgendaMode;
    readonly instanceId: string;
    readonly env: NodeJS.ProcessEnv;
    /** CLI setting overrides by key (parsed values). */
    readonly cli: Readonly<Record<string, unknown>>;
    /** CLI harness restriction (variants or named instances). */
    readonly cliHarnesses?: readonly string[];
    /** Temporary browser overrides of one named browser tool. */
    readonly cliBrowser?: BrowserOverrides;
    /** `--tasks` (absolute), overriding `paths.tasks`. */
    readonly tasksDirectory?: string;
    /** Persistence state for status views. */
    readonly persistent: boolean | null;
    /** Explanation of persistence state. */
    readonly persistenceNote?: string;
    /** Plain event stream (raw/noninteractive output). */
    readonly onEvent?: (text: string, level: 'info' | 'warning' | 'error') => void;
    /** Additional tools for agents (project browser); `trace`/`attempt` identify the evidence they belong to. */
    readonly extraTools?: (task: Task, context: { readonly chats: TaskChats; readonly agent: string; readonly onUserChat: (chat: { chat: string; awaited: number }) => void; readonly onWalletWait: (action: string) => void; readonly work?: BrowserHandoffWork; readonly trace: TaskTrace; readonly attempt: string; readonly occurrence?: string; readonly methodology?: MethodologyEvidence }) => BridgeTool[];
    /** Answers a user message in a human-led chat (an agent turn outside the task queue). */
    readonly chatReplies?: boolean;
    /** Finalizes a task's evidence produced outside the harness (its browser video) before its result commit. */
    readonly finalizeEvidence?: (task: Task, trace: TaskTrace) => Promise<void>;
    /** Releases a task's own resources (its browser tabs) after each of its executed runs, whatever the outcome. */
    readonly afterWork?: (task: Task, runId: string, outcome?: ExecutionOutcome) => Promise<void>;
    /** Service-owned browser handoffs use the same scheduler and durable checkpoints as other owner waits. */
    readonly browserHandoffs?: {
        readonly views: () => readonly BrowserHandoffView[];
        readonly pending: (runId: string) => string | undefined;
        readonly wait: (id: string) => { readonly ready: boolean; readonly feedback?: string } | undefined;
        readonly parked: (id: string) => void;
        readonly retire: (id: string) => Promise<void>;
    };
    /** Named browser tools owned by the service: inspections for the dashboard pages and the names held by work. */
    readonly browsers?: {
        readonly primary: () => BrowserDetailView | undefined;
        readonly all: () => BrowserDetailView[];
        readonly inUse: () => string[];
        /** Old browser revisions only the tasks that acquired them still use (their task scope keys). */
        readonly retained?: () => ReadonlyArray<{ readonly record: BrowserToolRecord; readonly scopes: readonly string[] }>;
    };
    /** Last observed native desktop readiness; reads never start a helper or request OS permissions. */
    readonly computers?: () => ReadonlyMap<string, ComputerReadiness>;
    /** Tabs users control live in this engine's browsers. */
    readonly tabControls?: () => readonly TabControlView[];
    /** Opens a separate, fresh login context of the project browser for a Wallet credential test. */
    readonly walletLoginContext?: (origin: string) => Promise<LoginContext>;
    /** Browser tools of a short agent session looking for a Wallet test's one-time code, in their own scope of the project browser. */
    readonly walletCodeTools?: () => { readonly tools: readonly BridgeTool[]; readonly dispose: () => Promise<void> };
    /** Longest wait before records of one bulk external operation are committed together. */
    readonly actionGroupCommitMs?: number;
    /**
     * Why held keep-awake protection could not be carried through an update restart now (an automatic update then
     * waits and shows the reason); undefined when the replacement can take over without a gap.
     */
    readonly keepAwakeHandoff?: () => Promise<string | undefined>;
};

/**
 * Outcome of saving an edited Book source.
 *
 * @private agenda supervisor
 */
export type BookSaveOutcome = {
    readonly path: string;
    /** The file was written (an unchanged source creates no commit). */
    readonly saved: boolean;
    readonly unchanged?: boolean;
    readonly commit?: string;
    /** Revision of the saved source (the base of the next save). */
    readonly revision: string;
    /** Detected problems (warnings; saving is never refused for them). */
    readonly diagnostics: BookSource['diagnostics'];
    /** Whether an ordinary Fixer repair task was created for the problems. */
    readonly repair?: boolean;
};

/**
 * Summary returned when the agenda ends.
 *
 * @private agenda supervisor
 */
export type AgendaSummary = {
    readonly completed: number;
    readonly failed: number;
    readonly waitingChats: number;
    /** `restart`: the owner shut down for a restart and starts exactly one replacement with the same configuration. */
    readonly outcome: 'stopped' | 'restart';
    readonly message: string;
    readonly nextTime?: number;
};

/**
 * A pending lifecycle request applied once active work settles.
 *
 * @private agenda supervisor
 */
export type LifecycleIntent = 'pause' | 'stop' | 'restart';

/**
 * Outcome of a lifecycle operation, shared by CLI, terminal, browser and API.
 *
 * `accepted` means the request is pending (work is settling) or applied; `completed` that its effect already holds.
 *
 * @private agenda supervisor
 */
export type LifecycleOutcome = {
    readonly action: string;
    readonly applied: boolean;
    readonly completed: boolean;
    readonly state: ServiceSnapshot['service']['state'];
    readonly outcome: string;
};

/**
 * Maximal activity lines kept in memory.
 */
const MAX_ACTIVITY = 300;

/**
 * How often session leases and idle retention are reconciled.
 */
const SESSION_RECONCILE_MS = 5_000;

/**
 * Recheck interval of setup/workspace/recovery blockers.
 */
/**
 * Longest age of the cached usage overview of snapshots.
 */
const USAGE_REFRESH_MS = 60_000;

/**
 * First recheck of a setup/configuration blocker; repeated unchanged blockers back off through the shared setup policy.
 */
const BLOCKER_RECHECK_MS = WAITING_POLICIES.setup.initialMs;

/**
 * How often reassigned work looks again whether its new agent is free. Nothing is running meanwhile, so it stays cheap.
 */
const REASSIGNMENT_RECHECK_MS = 15_000;

/**
 * Longest idle sleep before reevaluating sources and time.
 */
const IDLE_RECHECK_MS = 10 * 60_000;

/**
 * Interval of automatic harness update checks.
 */
const HARNESS_MAINTENANCE_INTERVAL_MS = 12 * 3_600_000;

/**
 * How often the agenda looks at whether a price-list observation is due (its schedule survives restarts).
 */
const PRICE_CHECK_SPACING_MS = 3_600_000;

/**
 * Shortest interval between two Fixer health checks (also after diagnostics change).
 */
const HEALTH_MIN_INTERVAL_MS = 3_600_000;

/**
 * Interval after which unchanged, still-unresolved diagnostics are checked again.
 */
const HEALTH_RECHECK_INTERVAL_MS = 24 * 3_600_000;

/**
 * Origin of Fixer's health-check tasks.
 */
const HEALTH_ORIGIN = 'maintenance: project health';

/**
 * Answer choices of a failure recovery request.
 */
const RECOVERY_CHOICES = ['Retry the task', 'Acknowledge the failure'] as const;

/**
 * First delay of a cause-aware recheck once a task's immediate budgets (and Fixer's round) are exhausted
 * (`PTBK_RECOVERY_RECHECK_MS` overrides it, e.g. for fixtures); later rounds follow the shared task-recovery policy.
 */
const RECOVERY_RECHECK_MS = WAITING_POLICIES.taskRecovery.initialMs;

/**
 * Quiet period after chat or lifecycle changes before outstanding human requests are reconciled with their owners.
 */
const ATTENTION_REVIEW_DEBOUNCE_MS = 2_000;

/**
 * Changed conditions bring a recheck forward, but never sooner than this after it was scheduled (flapping readiness
 * cannot cause a burst of paid rechecks).
 */
const RECOVERY_MIN_SPACING_MS = 60_000;

/**
 * First delay of the automatic recheck of a failed chat reply (`PTBK_CHAT_REPLY_RECHECK_MS` overrides it, e.g. for
 * fixtures); someone waits in the chat, so it starts sooner than a task's and is capped lower.
 */
const CHAT_REPLY_RECHECK_MS = WAITING_POLICIES.chatReply.initialMs;

/**
 * The next round of a cause-aware recheck after a failure, shared by tasks, chat replies and Chatter's brief through
 * the engine's one [progressive-waiting](../../specs/concepts/progressive-waiting.md) policy: the failure's
 * fingerprint under its conditions, how often an equivalent failure repeated under unchanged conditions and the
 * spread, capped, growing delay of the domain.
 *
 * @private agenda supervisor
 */
export function nextRecheck(previous: RecheckSchedule | undefined, failure: { readonly cause: string; readonly conditions: string }, policy: WaitingPolicy, now: number = Date.now()): RecheckSchedule {
    return nextProgressiveWait(previous, failure, policy, now);
}

/**
 * Longest wait of the `claim_files` tool for a file another run holds (the agent then works on other files).
 */
const CLAIM_WAIT_MS = 10 * 60_000; // `PTBK_CLAIM_WAIT_MS` overrides it for fixtures.

/**
 * Longest wait of a failing check for other runs' uncommitted files to settle before it counts as this run's failure.
 */
const FOREIGN_SETTLE_MS = 30 * 60_000;

/**
 * Retry interval of a failed result commit (persistence resumes without rerunning the agent).
 */
const PERSISTENCE_RETRY_MS = 120_000;

/**
 * Quiet period after the latest message of a chat before its saved messages are committed together
 * (`PTBK_CHAT_BATCH_QUIET_MS` overrides it, e.g. for fixtures).
 */
const CHAT_BATCH_QUIET_MS = 5_000;

/**
 * Longest time saved chat messages wait for their commit while the conversation continues.
 */
const CHAT_BATCH_MAX_AGE_MS = 60_000;

/**
 * Regular cadence of project briefs while results keep arriving (`PTBK_REPORT_INTERVAL_MS` overrides both bounds, e.g.
 * for fixtures).
 */
const REPORT_INTERVAL_MS = 6 * 3_600_000;

/**
 * Earliest new brief after a significant change (a blocker, failure, wait for the owner or pause appeared or resolved).
 */
const REPORT_EVENT_SPACING_MS = 30 * 60_000;

/**
 * First delay of the cause-aware recheck of a failed brief generation; later rounds follow the shared report policy
 * (repeated equivalent failures wait longest, so an unavailable provider causes no paid idle loop).
 */
const REPORT_RECHECK_MS = WAITING_POLICIES.report.initialMs;

/**
 * Summary of the manual pause reason by its cause (shown wherever pause reasons are listed).
 */
const MANUAL_PAUSE_SUMMARIES: Readonly<Record<ManualPauseCause, string>> = {
    operator: 'Paused by the operator (Pause).',
    'start-paused': 'Started paused (ptbk start --paused): queued work waits for Resume.',
    inactive: 'Started paused after a deliberate stop: queued work waits for Resume.',
    'unexpected-loss': 'Started paused because the previous process ended unexpectedly: queued work waits for Resume.',
};

/**
 * Log line of a restored manual pause by its cause.
 */
const MANUAL_PAUSE_RESTORED: Readonly<Record<ManualPauseCause, string>> = {
    operator: 'Restored the manual pause.',
    'start-paused': 'Started paused.',
    inactive: 'Started paused: the service was stopped deliberately before this start.',
    'unexpected-loss': 'Started paused: the previous process ended unexpectedly, which never resumes work by itself.',
};

/**
 * One unit of active work: a background task (its runs: Router prerequisite, the task itself,
 * a goal enquiry) or one chat turn. Units progress concurrently in the project's one working tree; each run owns the
 * files it changes.
 */
type WorkUnit = {
    /** Unit identity (a fresh id, or `chat:<name key>`). */
    readonly id: string;
    readonly kind: 'task' | 'chat';
    /** Task or chat name. */
    readonly label: string;
    /** Normalized task name claimed by this unit (never claimed twice). */
    readonly key?: string;
    /** Claim-time reservations bridge the interval before a durable run record exists. */
    readonly agentKey?: string;
    readonly discoveryAgent?: string;
    /** When the unit started (epoch ms). */
    readonly startedAt: number;
    /** The run executing now (its run identifier owns files). */
    owner: string;
    /** Interruption of this unit's task work by an accepted pause (chat turns never receive it). */
    readonly interrupt: AbortController;
    /** Browser controls address the exact run, never just a task title. */
    browserWork?: BrowserHandoffWork;
    /** Live view of the work. */
    current?: CurrentWorkView;
    /** Effective routing of the run and its consultation contexts (for the execution panel). */
    context?: {
        readonly selection: RoutingSelection;
        readonly harnessVersion?: string;
        readonly source: string;
        consultations: ExecutionContextView[];
        /** The harness configuration revision this run acquired (its identity survives a change or removal). */
        readonly acquired?: HarnessToolRecord;
        /**
         * Set once the saved configuration was observed no longer to be the acquired revision: a same-name tool added
         * later, even an identical one, is a new revision and never makes this use current again.
         */
        detached?: boolean;
    };
    /**
     * Other harness configuration revisions this unit holds now: its consultations' advisors and a chat turn's reply,
     * keyed by acquisition. Each stays in use (or retained once changed) until released.
     */
    readonly uses: Map<string, HarnessUse>;
    /** A pacing/backoff wait inside the run (skippable) or its wait for files. */
    wait?: WaitView;
    /** Files this run asked for and did not get, because other work kept them. */
    readonly blockedFiles: Set<string>;
    /** Since when its failing check waits for other runs' uncommitted files to settle (orders mutual waits). */
    checkWaitingSince?: number;
    waiter?: { readonly skippable: boolean; readonly resolve: (reason: 'elapsed' | 'skipped' | 'cancelled' | 'woken') => void };
};

/**
 * One acquired harness configuration revision. `detached` is set once the saved configuration was observed to differ:
 * a same-name tool added later, even an identical one, is a new revision and never makes this use current again.
 */
type HarnessUse = { readonly record: HarnessToolRecord; detached?: boolean };

/**
 * The project supervisor: concurrent background tasks and chat turns in the project's one working tree, within the
 * one started unfinished task per agent and per-file ownership, without a shared work-count limit.
 *
 * @private agenda supervisor
 */
export class Agenda {
    private revision = 0;
    private readonly changeListeners = new Set<() => void>();
    private phase: Phase = 'starting';
    /** Observed outcome after the agenda ended (not a live state). */
    private exitState?: 'stopped';
    /** Active units of work (background tasks and chat turns). */
    private readonly units = new Map<string, WorkUnit>();
    /** The shared limit of active tasks and chat turns together. */
    /** Per-file mutation ownership of active (and checkpointed) runs. */
    private readonly ownership: FileOwnership;
    /** Harness-turn windows (attribution of changes nobody claimed). */
    private readonly turns = new TurnWindows();
    /** Normalized task names claimed by active units. */
    private readonly claimedKeys = new Set<string>();
    /** Active records whose resumption waits (quota, setup, failed commit) until this time (epoch ms), by run. */
    private readonly resumeAfter = new Map<string, number>();
    /** Due times (epoch ms) of scheduled automatic rechecks of failed tasks, by run: idle waits end when one is due. */
    private readonly recoveryDue = new Map<string, number>();
    /** Automatic rechecks of failed chat replies by normalized chat name; a timer is armed while the recheck waits. */
    private readonly chatRechecks = new Map<string, { readonly name: string; readonly schedule: ChatReplyRecheck; timer?: NodeJS.Timeout }>();
    /** Supervision of outstanding human requests by their responsible agents (created on first use). */
    private attentionOwnerInstance?: AttentionOwner;
    /** Debounce of attention reconciliation. */
    private attentionTimer?: NodeJS.Timeout;
    /**
     * Progressive waits of the supervisor loop (tools, setup blockers, a failing pre-work check) by condition key: an
     * unchanged condition rechecks less and less often; only a due round advances, so unrelated wake-ups neither
     * advance nor reset it, while a substantive change of its conditions restarts a short interval.
     */
    private readonly loopWaits = new Map<string, ProgressiveSchedule>();
    /** No new background claim before this time (pause between tasks). */
    private pacingUntil = 0;
    /** Listeners waiting for an active unit to finish (settling towards stop). */
    private readonly unitListeners = new Set<() => void>();
    private waitView?: WaitView;
    private queueView: QueueItemView[] = [];
    private queueTotal = 0;
    private readonly activity: ActivityView[] = [];
    private readonly errors: ErrorView[] = [];
    private blockers: BlockerView[] = [];
    private chatSummaries: ChatSummary[] = [];
    private recentResults: ResultView[] = [];
    private completed = 0;
    private failed = 0;
    /**
     * The ordinary manual pause reason (since when): set by Pause, removed by Resume. Pause is composed from this and the
     * Health sub-engine's reasons; scheduling continues only when no reason remains.
     */
    private manualPauseSince?: string;
    /** Why the manual pause reason is active (the operator's Pause, a paused start or a conservative restoration). */
    private manualPauseCause: ManualPauseCause = 'operator';
    /** A pause became effective while task work was still settling (logged once it has). */
    private pauseSettling = false;
    /** Pending stop/restart applied once active work settles. */
    private intent?: Exclude<LifecycleIntent, 'pause'>;
    /** When the pending request was accepted (ISO). */
    private intentSince?: string;
    /** Revision of the lifecycle decision; a confirmation made against an older revision is stale. */
    private intentRevision = 0;
    /** Irreversible shutdown has begun (cancellation is too late). */
    private shutdown?: 'stop' | 'restart' | 'force';
    /** Whether shutdown was requested by the operating system (not an intentional user stop). */
    private shutdownBySignal = false;
    private ownedWork = new AbortController();
    private waiter?: { readonly skippable: boolean; readonly resolve: (reason: 'elapsed' | 'skipped' | 'cancelled' | 'woken') => void };
    private readonly runtimeOverrides: Record<string, unknown> = {};
    private settings!: LoadedSettings;
    private catalog!: AgentCatalog;
    private pool!: HarnessPool;
    private readonly harnessUsageService = new HarnessUsageService();
    private readonly state: StateStore;
    private chatStore?: ChatStore;
    private readonly gitMutex = new Mutex();
    private readonly authoredPaths = new Set<string>();
    private repositoryRoot?: string;
    private app: AppConnectionView = { state: 'disabled', dashboardUrl: '', relays: [], browserAccess: 'unavailable' };
    /** The engine host's keep-awake preference and protection (owned by the service; absent in maintenance runs). */
    private keepAwake?: KeepAwakeView;
    private localApi: LocalApiView = { state: 'disabled' };
    private readonly startedAt = new Date().toISOString();
    private lastHarnessMaintenance = 0;
    /** Whether a price-list observation is running in the background. */
    private observingPrices = false;
    /** No need to look at the schedule again before this time. */
    private nextPriceCheck = 0;
    private readonly watchers: FSWatcher[] = [];
    private wakeTimer?: NodeJS.Timeout;
    private configTimer?: NodeJS.Timeout;
    private nextKnownTime?: number;
    /** Next goal enquiry from the current scheduler pass, independent of task dates. */
    private nextDiscoveryAt?: number;
    /** Readiness of the enabled browser tools (inspected without launching them). */
    private browserReadiness = new Map<string, BrowserReadiness>();
    /** The shared tool inventory as of the last refresh. */
    private tools: ToolsView = { items: [], problems: [] };
    /** Required configuration work that could not be persisted yet (why no new work starts). */
    private configurationPending?: string;
    /** Opt-in Git synchronization (one coordinator for timer, boundaries and manual cycles). */
    private readonly sync: SyncCoordinator;
    /** The engine's one Health sub-engine (host resources, health incidents and their pause reasons). */
    private readonly health?: HealthSubEngine;
    /** The project's Wallet sub-engine (encrypted website logins, protected login requests). */
    public readonly wallet: WalletSubEngine;
    /** Project-specific outbound services and portable skills. */
    public readonly integrations: ProjectIntegrationService;
    /** Durable audit of external task actions (`actions/<task-file-basename>/`), independent of traces. */
    public readonly actions: ActionLog;
    public readonly decisions: DecisionStore;
    private decisionInventory: readonly Decision[] = [];
    /** The engine-owned self-update system task (low priority; it runs only when this engine has free hands). */
    private readonly updater: EngineUpdater;
    /** Ordinary dispatch ages separately from the exclusive maintenance boundary. */
    private readonly fairDispatch = new FairDispatch();
    /** The self-update holds its maintenance boundary: nothing new starts until it ends. */
    private maintenance?: { readonly done: Promise<void>; readonly end: () => void };
    /** The saved latest project brief (read from `report.book`, never generated by reading). */
    private reportView: ReportView = { path: REPORT_FILE, state: 'missing' };
    /** Change key of the last read of `report.book` (size and modification time). */
    private reportStamp?: string;
    /** A brief is being generated now. */
    private reportGenerating = false;
    /** An explicit Refresh waiting for background scheduling (ISO). */
    private reportRequest?: string;
    /** The cause-aware automatic recheck of a failed brief (persisted in `.ptbk/state/report.json`). */
    private reportRecheck?: RecheckSchedule;
    /** A saved brief whose commit failed (only the commit is retried, never the generation). */
    private reportCommitPending = false;
    /** Timer of the next retry of a failed brief commit. */
    private reportCommitTimer?: NodeJS.Timeout;
    /** The newest commit of the current branch (History tile), refreshed at a bounded rate. */
    private lastCommit?: { readonly sha: string; readonly at: string; readonly summary: string; readonly kind: string };
    /** When the last commit was read (epoch ms). */
    private lastCommitReadAt = 0;

    /** The harness session inventory of this engine. */
    private readonly sessions: HarnessSessions;

    /** Accepted task control requests, instruction receipts and completion notifications. */
    private readonly taskControlStore: TaskControlStore;

    public constructor(private readonly options: AgendaOptions) {
        this.state = new StateStore(options.project.runtime.state);
        this.taskControlStore = new TaskControlStore(this.state);
        this.sessions = new HarnessSessions({
            save: async (records) => await this.state.writeHarnessSessions(records),
            changed: () => this.touch(),
            log: (message, level) => this.log(message, level),
        });
        this.ownership = new FileOwnership(options.project.root, { onChange: () => this.touch() });
        this.chatBatches = new ChatCommitBatcher(options.project, {
            repositoryRoot: () => this.repositoryRoot,
            commit: async (paths, subject, trailers, agentName) => await this.commitAuthoring(paths, subject, trailers, agentName),
            turnActive: (chat) => [...this.units.values()].some((unit) => unit.kind === 'chat' && nameKey(unit.label) === nameKey(chat)),
            quietMs: Number(options.env.PTBK_CHAT_BATCH_QUIET_MS) || CHAT_BATCH_QUIET_MS,
            maxAgeMs: Math.max(Number(options.env.PTBK_CHAT_BATCH_QUIET_MS) || 0, CHAT_BATCH_MAX_AGE_MS),
            retryMs: 60_000,
            // Saved chat files are engine-authored until committed: never attributed to a task or seen as foreign edits.
            onPending: (paths, pending) => {
                for (const path of paths) {
                    if (pending) this.authoredPaths.add(path);
                    else this.authoredPaths.delete(path);
                }
            },
            onChange: () => void this.refreshChats().catch(() => undefined),
            log: (text, level) => this.log(text, level),
        });
        this.sync = new SyncCoordinator({
            repositoryRoot: () => this.repositoryRoot,
            env: options.env,
            gitLock: (action) => this.gitMutex.run(action),
            enabled: () => Boolean(this.settings && setting<boolean>(this.settings, 'isAutoSync') && this.commitMode),
            // Task Pause suspends periodic cycles and retries (`pausing` and `pause`); manual and commit boundaries stay.
            paused: () => this.serviceState === 'pausing' || this.serviceState === 'pause',
            ...(Number(options.env.PTBK_SYNC_INTERVAL_MS) > 0 ? { intervalMs: Number(options.env.PTBK_SYNC_INTERVAL_MS) } : {}),
            integrationBlocker: async (files, assessment) => await this.integrationBlocker(files, assessment?.locked === true),
            onConflict: async (conflict) => await this.scheduleSyncConflict(conflict),
            onIntegrated: async () => {
                await this.refreshContext();
                // Records of another machine arrive here as ordinary project files.
                await this.actions.refresh().catch(() => undefined);
                this.wake();
            },
            onChange: () => this.touch(),
            log: (text, level) => this.log(text, level),
            backoff: { load: async () => await this.state.readSyncBackoff(), save: async (schedule) => await this.state.writeSyncBackoff(schedule) },
        });
        this.desktopFiles = new DesktopFiles({
            projectRoot: options.project.root,
            stateFile: join(options.project.runtime.state, 'desktop-files.json'),
            temporaryDirectory: options.project.runtime.temporary,
            entityRoots: () => (this.settings ? [setting<string>(this.settings, 'paths.agents'), setting<string>(this.settings, 'paths.tasks'), CHATS_DIRECTORY] : ['agents', 'tasks', CHATS_DIRECTORY]).map((path) => path.replace(/\\/g, '/').replace(/^\.\/|\/+$/g, '')),
            protectedFiles: () => [toProjectRelative(options.project.root, options.project.configPath), REPORT_FILE],
            ownerOf: (absolute) => this.ownership.ownerOf(absolute)?.label,
            commitMode: () => Boolean(this.commitMode && this.repositoryRoot),
            commit: async (paths, subject, trailers) => await this.commitAuthoring(paths, subject, trailers),
            reserve: (paths, pending) => {
                for (const path of paths) {
                    if (pending) this.authoredPaths.add(path);
                    else this.authoredPaths.delete(path);
                }
            },
            onChange: () => this.touch(),
            log: (text, level) => this.log(text, level),
            // Fixtures shorten the quiet period and cap (`PTBK_DESKTOP_FILES_QUIET_MS`, `PTBK_DESKTOP_FILES_MAX_AGE_MS`).
            ...(Number(options.env.PTBK_DESKTOP_FILES_QUIET_MS) > 0 ? { quietMs: Number(options.env.PTBK_DESKTOP_FILES_QUIET_MS) } : {}),
            ...(Number(options.env.PTBK_DESKTOP_FILES_MAX_AGE_MS) > 0 ? { maxAgeMs: Number(options.env.PTBK_DESKTOP_FILES_MAX_AGE_MS) } : {}),
        });
        this.decisions = new DecisionStore({
            policy: () => this.getDecisionPolicy(),
            activityImpact: ids => this.actions.decisionImpact(ids),
            root: options.project.root,
            reserve: path => this.authoredPaths.add(resolve(options.project.root, path)),
            persist: async (path, name) => {
                const absolute = resolve(options.project.root, path);
                if (this.settings && this.repositoryRoot && this.commitMode) {
                    try { await this.commitAuthoring([absolute], 'Decision - ' + name, { 'Decision-Name': name }); this.authoredPaths.delete(absolute); }
                    catch (error) { this.log('Decision saved locally; Git persistence failed: ' + String(error), 'warning'); await this.state.addOwnedUncommitted({ [path]: null }); }
                } else await this.state.addOwnedUncommitted({ [path]: null });
                this.decisionInventory = await this.decisions.list(); this.touch(); this.wake();
            },
            changed: () => { this.touch(); this.wake(); },
            linkChat: async (chat, decision) => {
                await this.chats.annotate(chat,{ links:[formatAgentReference(decision)] },{trailers:{'Decision-Name':decision}});
            },
        });
        this.actions = new ActionLog({
            decisionEvidence: (task, id) => this.decisions.activityEvidence(task, id),
            beforeBegin: (subject, id) => this.decisions.actionBlocker(subject.taskName, id),
            project: options.project,
            env: options.env,
            timeZone: () => (this.settings ? this.timeZone : 'UTC'),
            persist: async (record) => await this.persistActionRecord(record),
            onChange: () => this.touch(),
            log: (text, level) => this.log(text, level),
            retryMs: PERSISTENCE_RETRY_MS,
            ...(options.actionGroupCommitMs === undefined ? {} : { groupCommitMs: options.actionGroupCommitMs }),
            reserve: (paths) => {
                for (const path of paths) this.authoredPaths.add(path);
            },
            sessionKnown: (handle) => this.sessions.byHandle(handle) !== undefined,
        });
        this.wallet = new WalletSubEngine({
            project: options.project,
            env: options.env,
            onChange: () => this.touch(),
            // A resolved login request lets its checkpointed task resume at the next iteration.
            onSettled: () => this.wake(),
            log: (text, level) => this.log(text, level),
            ...(options.walletLoginContext ? { loginContext: options.walletLoginContext } : {}),
            ...(options.walletCodeTools ? { findLoginCode: async (request) => await this.findWalletTestCode(request, options.walletCodeTools!) } : {}),
        });
        this.integrations = new ProjectIntegrationService({
            root: options.project.root, env: options.env, wallet: this.wallet.integration,
            records: () => this.settings?.tools ?? [],
            write: (request, expected) => this.toolOperation(request, expected),
            changed: () => { this.touch(); this.wake(); },
        });
        this.updater = new EngineUpdater({
            project: options.project,
            env: options.env,
            mode: options.mode,
            policy: () => (this.settings ? { ...updatePolicyOf(this.settings), source: this.settings.sources['updates.isAutoUpdateEnabled'] ?? 'default' } : { isAutoUpdateEnabled: true, source: 'default' }),
            work: () => ({
                active: this.units.size,
                paused: this.pauseActive,
                setupBlocked: this.settings?.migration.kind !== 'older-engine' && this.blockers.some((blocker) => blocker.kind === 'workspace' || blocker.kind === 'configuration'),
            }),
            log: (text, level) => this.log(text, level),
            changed: () => this.touch(),
            wake: () => this.wake(),
            // Changed versioned package files are a scoped system operation commit (no agent, no Task-Name).
            commit: async (paths, summary) => (this.commitMode && this.repositoryRoot ? await this.commitAuthoring(paths, prefixedSubject(summary, 'engine.update')) : undefined),
        });
        // A finite maintenance host is not the ongoing engine and has no Health sub-engine of its own.
        if (options.mode !== 'maintenance') {
            this.health = new HealthSubEngine({
                project: options.project,
                env: options.env,
                limits: () => ({
                    disk: this.settings ? setting<number>(this.settings, 'limit.disk') : 500,
                    memory: this.settings ? setting<number>(this.settings, 'limit.memory') : 512,
                    source: this.settings ? [this.settings.sources['limit.disk'], this.settings.sources['limit.memory']].every((source) => !source || source === 'default') ? 'engine defaults' : 'ptbk.json limit' : 'engine defaults',
                }),
                onChange: () => this.touch(),
                onPauseChange: () => this.pauseReasonsChanged(),
                log: (text, level) => this.log(text, level),
            });
        }
    }

    /**
     * Batched commits of human-facing chats: every accepted message is saved to its Book at once, and compatible saves
     * of one chat share a bounded, debounced `chat.turn` commit (never one per message).
     */
    private readonly chatBatches: ChatCommitBatcher;
    /** Engine-owned desktop Files edits, imports and bulk operations with their scoped commit batches. */
    private readonly desktopFiles: DesktopFiles;

    /** The project's chats (messages are saved at once; their commits are batched unless explicitly uncommitted). */
    public get chats(): ChatStore {
        if (!this.chatStore) {
            this.chatStore = new ChatStore(this.options.project, {
                timeZone: this.settings ? this.timeZone : 'UTC',
                persistence: this.settings && !this.commitMode
                    ? {
                          uncommitted: async (path) => {
                              this.authoredPaths.add(path);
                              await this.state.addOwnedUncommitted({ [toProjectRelative(this.options.project.root, path)]: null });
                          },
                      }
                    : { schedule: async (chat, paths, trailers) => await this.chatBatches.schedule(chat, paths, trailers) },
                takenNames: async () => await this.freshTakenNames(),
            });
        }
        return this.chatStore;
    }

    /**
     * Responsible-agent supervision of outstanding human requests: owners (Fixer for orphaned requests), progressive
     * relevance checks and verified withdrawal (one shared operation for every client).
     */
    private get attentionOwner(): AttentionOwner {
        if (!this.attentionOwnerInstance) {
            this.attentionOwnerInstance = new AttentionOwner({
                chats: this.chats,
                stateDirectory: this.options.project.runtime.state,
                agentsAllowed: () => this.claimable && !this.stopRequested,
                agentExists: (name) => !this.catalog || this.catalog.index.winnerOf(normalizeAgentName(name))?.kind === 'agent',
                obsolete: async (request) => await this.obsoleteRequest(request),
                evidence: async (request) => await this.requestEvidence(request),
                assess: async (owner, requests) => await this.assessRequests(owner, requests),
                onWithdrawn: async () => {
                    await this.refreshChats();
                    this.wake();
                },
                onChange: () => this.touch(),
                log: (text, level) => this.log(text, level ?? 'info'),
                // `PTBK_ATTENTION_RECHECK_MS` shortens the first check for fixtures; growth and the one-week cap stay.
                policy: withInitialDelay(WAITING_POLICIES.attention, Number(this.options.env.PTBK_ATTENTION_RECHECK_MS) || undefined),
            });
        }
        return this.attentionOwnerInstance;
    }

    /** Debounced reconciliation of attention ownership after chat and lifecycle changes. */
    private scheduleAttentionReview(): void {
        if (this.options.mode === 'maintenance' || this.stopRequested) return;
        clearTimeout(this.attentionTimer);
        this.attentionTimer = setTimeout(() => void this.attentionOwner.reconcile(), ATTENTION_REVIEW_DEBOUNCE_MS);
        this.attentionTimer.unref?.();
    }

    /**
     * Deterministic obsolescence of an outstanding request without a model: every task its chat serves was cancelled
     * or retired (the work was withdrawn). A request a checkpointed task waits for is handled by that checkpoint.
     */
    private async obsoleteRequest(request: OutstandingRequest): Promise<string | undefined> {
        if (await this.isAwaitedByTask(request.chat)) return undefined;
        const linked = request.links.map((link) => parseReferenceValue(link)?.normalized).filter((key): key is string => Boolean(key));
        if (!linked.length) return undefined;
        const tasks = (await this.readQueue()).tasks.filter((task) => !task.shadowedBy && linked.includes(task.key));
        if (!tasks.length || tasks.length !== linked.length) return undefined;
        if (!tasks.every((task) => task.status === 'cancelled' || task.status === 'retired')) return undefined;
        const task = tasks[0]!;
        return `${formatAgentReference(task.title)} was ${task.status === 'cancelled' ? 'cancelled' : 'retired'}, so I no longer need this.`;
    }

    /** Fingerprint of the evidence relevant to a request: its chat, linked tasks and the project's latest commit. */
    private async requestEvidence(request: OutstandingRequest): Promise<string> {
        const linked = request.links.map((link) => parseReferenceValue(link)?.normalized).filter((key): key is string => Boolean(key));
        const tasks = linked.length ? (await this.readQueue()).tasks.filter((task) => linked.includes(task.key)).map((task) => [task.key, task.status, task.doneStamps.length]) : [];
        await this.refreshLastCommit().catch(() => undefined);
        return evidenceFingerprint([request.messages, request.status, tasks, this.lastCommit?.sha ?? '', this.walletEvidence()]);
    }

    /** Nonsecret Wallet state relevant to login requests (pending requests and their steps). */
    private walletEvidence(): string {
        const wallet = this.wallet?.view();
        return wallet ? `${wallet.state}:${wallet.pending.map((action) => `${action.id}:${action.problem}:${action.step ?? 0}`).join(',')}:${wallet.records.length}` : '';
    }

    /** A bounded paid relevance assessment of one owner's related requests (read-only, attributed usage). */
    private async assessRequests(owner: string, requests: readonly OutstandingRequest[]): Promise<{ readonly verdicts: readonly RelevanceVerdict[] } | { readonly unavailable: string }> {
        if (!this.catalog || !this.settings) return { unavailable: 'The engine is still starting.' };
        const input: RelevanceRequest[] = [];
        for (const request of requests) {
            const stored = await this.chats.find(request.chat);
            const later = (stored?.chat.messages ?? []).slice(request.message).filter((message) => message.phase !== 'progress').slice(-12).map((message) => `${message.sender}: ${message.text.replace(/\s+/g, ' ')}`);
            input.push({ id: request.id, chat: request.chat, relativePath: request.relativePath, at: request.at, text: request.text, later, links: request.links });
        }
        return await assessAttentionRelevance(
            { project: this.options.project, settings: this.settings, catalog: this.catalog, pool: this.pool, env: this.options.env, signal: this.ownedWork.signal, onActivity: (text) => this.log(text), sessions: this.sessions, onHarnessUse: (use) => this.recordHelperUse(`relevance check of ${owner}`, use) },
            { agent: owner, requests: input, digest: this.attentionDigest() },
        );
    }

    /** Effective task source directory. */
    private get tasksDirectory(): string {
        return this.options.tasksDirectory ?? resolve(this.options.project.root, setting<string>(this.settings, 'paths.tasks'));
    }

    /** Effective time zone. */
    private get timeZone(): string {
        return setting<string>(this.settings, 'timezone');
    }

    /** Effective commit mode. */
    public get commitMode(): boolean {
        return setting<boolean>(this.settings, 'execution.isCommitEnabled');
    }

    /** Effective settings (for the service). */
    public get effectiveSettings(): EffectiveSettings {
        return this.settings;
    }

    // ── Lifecycle ────────────────────────────────────────────────────────────

    /**
     * Prepares runtime storage, settings, agents and harness availability.
     */
    public async initialize(): Promise<void> {
        const { project } = this.options;
        for (const directory of [project.runtime.state, project.runtime.logs, project.runtime.temporary]) await ensureDirectory(directory);
        // The operator's accepted manual pause (also one still settling, or one installed by a paused start) survives
        // crashes and reboots: it holds before any background claim. Health reasons are re-evaluated by the fresh
        // Health sub-engine instead.
        const restored = this.options.mode === 'maintenance' ? undefined : readOperatorIntent(project)?.manualPause;
        if (restored) {
            this.manualPauseSince = restored.since;
            this.manualPauseCause = restored.cause ?? 'operator';
            this.log(`${MANUAL_PAUSE_RESTORED[this.manualPauseCause]} No background task starts until you resume (ptbk resume).`);
        }
        // This owner now holds the intent: an earlier host termination no longer describes the last run.
        if (this.options.mode !== 'maintenance') {
            try {
                saveOperatorIntent(project, restored);
            } catch (error) {
                this.log(`The lifecycle intent could not be saved for crash/reboot recovery: ${errorMessage(error)}`, 'warning');
            }
        }
        await this.maintainConfiguration();
        await this.refreshContext(true);
        // A replacement started by the previous process is verified by the version this process actually loaded.
        await this.updater.load();
        // Chat messages an earlier process saved but did not commit (force stop, crash) are committed first.
        if (this.commitMode && this.repositoryRoot) {
            const recovered = await this.chatBatches.recover().catch((error: unknown) => {
                this.log(`Saved chat messages could not be committed yet: ${errorMessage(error)}`, 'warning');
                return [];
            });
            if (recovered.length) this.log(`Committed chat messages saved before the last stop (${recovered.map((sha) => sha.slice(0, 8)).join(', ')}).`);
            // External-action records saved but not committed before the last stop: only their persistence resumes.
            const actions = await this.actions.recover(await stageableFiles(project.root, ACTIONS_DIRECTORY)).catch(() => 0);
            if (actions) this.log(`Committed ${actions} external-action record(s) saved before the last stop.`);
        }
        // Desktop Files batches resume their persistence (never the user operation); an interrupted one waits for review.
        await this.desktopFiles.recover().catch((error: unknown) => this.log(`The desktop Files journal could not be read: ${errorMessage(error)}`, 'warning'));
        await this.actions.settleInterrupted().catch(() => undefined);
        await this.actions.refresh().catch(() => undefined);
        await this.actions.prune().catch(() => undefined);
        const report = await this.state.readReport().catch(() => undefined);
        this.reportRequest = report?.requestedAt;
        this.reportRecheck = report?.recheck;
        // A brief saved but not committed before the last stop: only its commit resumes, never the generation.
        if (report?.isCommitPending) await this.persistReport(join(project.root, REPORT_FILE));
        await this.refreshReportView();
        await this.sync.begin();
        await confinePath(project.root, this.tasksDirectory);
        const results = await this.state.recentResults(200);
        this.recentResults = results.slice(0, 20).map(resultView);
        this.log(`ptbk ${ENGINE_VERSION} ${this.options.mode === 'maintenance' ? 'maintenance host' : 'agenda'} started for ${project.root}${this.commitMode ? '' : ' (explicit no-commit mode)'}`);
        await this.applyTraceIgnoreRules();
        await this.ensureCoreAgents();
        const migrated = await migrateLegacyRequests(project, this.chats, this.state, () => this.catalog.index.names()).catch((error: unknown) => {
            this.log(`Pending requests of an older engine could not be migrated to chats: ${errorMessage(error)}`, 'warning');
            return 0;
        });
        if (migrated) this.log(`Migrated ${migrated} pending request(s) of an older engine into chats waiting for you.`);
        await this.refreshChats();
        await this.restoreOwnership();
        // Automatic unlock through this host's protected secret: no words or master password at startup.
        await this.wallet.initialize({ provisionIfEmpty: true }).catch((error: unknown) => this.log(`The Wallet could not be loaded: ${errorMessage(error)}`, 'warning'));
        // Results finished before an interruption still reach their chat (once).
        if (this.options.mode !== 'maintenance') for (const result of results.slice(0, 50)) await this.deliverChatOutcome(result).catch(() => undefined);
        if (this.options.mode !== 'maintenance') {
            // User messages written while no service ran (or interrupted replies) still get their agent's reply, once.
            const rechecks = await this.state.readChatRechecks();
            const addresses = await this.state.readChatAddresses();
            const conditions = this.toolConditions();
            for (const stored of await this.chats.list().catch(() => [])) {
                // An accepted address keeps its routing across a restart: history is never interpreted again.
                const address = addresses[stored.chat.name];
                if (address?.agents.length && isHumanFacing(stored.chat) && stored.chat.status !== 'resolved') {
                    for (const agent of address.agents) this.queueChatReply(stored.chat.name, { agent, followUp: true });
                    continue;
                }
                if (!isHumanFacing(stored.chat) || !awaitsReply(stored.chat) || stored.chat.status === 'resolved') continue;
                // Speech the native voice path already accepted is never answered again in text.
                if ((await this.voiceCalls.nativelyAccepted(stored.chat.name)) >= stored.chat.messages.length) continue;
                // An answer a task waits for resumes the task; a clarifying question in a still-waiting chat gets a reply.
                const awaited = await this.isAwaitedByTask(stored.chat.name);
                if (!(awaited ? stored.chat.status === 'waiting-for-user' : stored.chat.status === 'open')) continue;
                // A reply that failed before the restart keeps its scheduled recheck unless its tools changed meanwhile.
                // Restored without resetting its backoff: an overdue round is one due check now, never a catch-up burst.
                const saved = rechecks[stored.chat.name];
                const reset = saved?.availability?.recheckAt ? Date.parse(saved.availability.recheckAt) : NaN;
                const recheck = saved ? { ...saved, ...restoreProgressiveWait(saved, WAITING_POLICIES.chatReply),
                    ...(Number.isFinite(reset) && reset > Date.now() ? { nextAt: new Date(Math.min(reset, Date.now() + 7 * 86_400_000)).toISOString() } : {}) } : undefined;
                if (recheck && (recheck.aiToolId || Date.parse(recheck.nextAt) > Date.now() && recheck.conditions === conditions)) {
                    this.armChatRecheck(stored.chat.name, recheck);
                    continue;
                }
                if (recheck) this.chatRechecks.set(nameKey(stored.chat.name), { name: stored.chat.name, schedule: recheck });
                this.queueChatReply(stored.chat.name, recheck?.agent ? { agent: recheck.agent } : {});
            }
            // Rechecks of chats that no longer owe a reply are dropped.
            if (Object.keys(rechecks).length) await this.saveChatRechecks();
        }
    }

    /** Whether a task waits for (or was just answered in) this chat: its reply resumes the task instead. */
    private async isAwaitedByTask(name: string): Promise<boolean> {
        return [...(await this.state.readParked()), ...(await this.state.readActiveRecords())].some((record) => record.waitingChat === name || record.recoveryChat === name);
    }

    /**
     * Restores per-file ownership of the previous engine's runs (active and checkpointed records). This engine holds
     * the project lock, so every record belongs to the verified previous owner; their files stay theirs until each
     * run completes, is acknowledged or resumes.
     */
    private async restoreOwnership(): Promise<void> {
        for (const record of [...(await this.state.readActiveRecords()), ...(await this.state.readParked())]) {
            if (!record.ownedFiles?.length) continue;
            const restored = this.ownership.tryAcquire(record.runId, record.taskTitle, record.ownedFiles);
            if (!restored.ok) this.log(`Ownership of ${restored.conflicts.map((conflict) => conflict.path).join(', ')} is recorded for both "${record.taskTitle}" and "${restored.conflicts[0]!.label}"; the first keeps it.`, 'warning');
        }
    }

    /**
     * Prepares the required core agents through the same operation as init: missing roles (e.g. a role introduced by
     * an engine upgrade) are created without another init, clean template updates are applied by a three-way merge
     * that preserves project and learned changes, and overlaps or unverifiable baselines become one ordinary,
     * deduplicated Fixer task. Changes are one scoped commit; a resolved reconciliation is never repeated.
     */
    private async ensureCoreAgents(): Promise<void> {
        if (!this.repositoryRoot) return;
        const agentsDirectory = setting<string>(this.settings, 'paths.agents');
        // A missing Router is created directly runnable: the first suitable enabled harness and its plugin defaults.
        const prepared = await prepareCoreAgents(this.options.project.root, agentsDirectory, {
            runtimeRoot: this.options.project.runtime.root,
            routerModel: async () => {
                const completed = await completeWithDefaults(UNCONSTRAINED, this.routing, { includeUnusable: true });
                return completed.row ? formatModelRow(completed.row) : undefined;
            },
        });
        const { created, updated } = prepared;
        // Sources in former syntax are never rewritten automatically: they wait for an explicit `ptbk migrate`.
        const legacy = (this.catalog?.index.all() ?? []).filter((entry) => entry.tier !== 4 && entry.document.legacy && entry.kind === 'invalid');
        if (legacy.length) {
            this.logOnce(
                `${legacy.length} Book(s) use former syntax (a plain name line instead of AGENT/TASK/CHAT <name>) and are not usable until converted: ${legacy
                    .slice(0, 5)
                    .map((entry) => entry.relativePath)
                    .join(', ')}${legacy.length > 5 ? ', …' : ''}. Run \`ptbk migrate\` to convert them.`,
                'warning',
            );
        }
        const changed = [...created, ...updated];
        if (changed.length) {
            const summary = created.length && updated.length ? 'Prepare core agents' : created.length ? 'Add required core agents' : 'Update core agents from engine templates';
            const commit = this.commitMode ? await this.commitAuthoring(changed, summary).catch(() => undefined) : undefined;
            if (!this.commitMode) for (const path of changed) await this.state.addOwnedUncommitted({ [toProjectRelative(this.options.project.root, path)]: null });
            const list = (paths: readonly string[]): string => paths.map((path) => toProjectRelative(this.options.project.root, path)).join(', ');
            this.log(`${created.length ? `Added missing core agent(s): ${list(created)}. ` : ''}${updated.length ? `Applied engine template updates, keeping project changes: ${list(updated)}. ` : ''}${commit ? `(${commit.slice(0, 8)})` : ''}`.trim());
            await this.refreshContext();
        }
        // A changed CLOSED core Book is the user's anchor: its template update is held and reported once, never sent
        // to Fixer.
        const unreported = prepared.held.filter((book) => !book.isReported);
        if (unreported.length) {
            this.log(
                `A newer engine template was not applied to ${unreported.map((book) => toProjectRelative(this.options.project.root, book.path)).join(', ')}: the project changed ${unreported.length === 1 ? 'this CLOSED Book' : 'these CLOSED Books'}, and CLOSED anchors ${unreported.length === 1 ? 'it' : 'them'} against automatic rewriting. Edit ${unreported.length === 1 ? 'it' : 'them'} yourself (or ask for the change in a chat) to adopt the template.`,
            );
            await prepared.markHeldReported();
        }
        await this.reconcileCoreTemplates(prepared, agentsDirectory);
    }

    /**
     * Sends core template updates that need judgment to one ordinary Fixer task. Once that task has finished (Fixer
     * merged, adapted or deliberately kept the project version), the new templates become the baselines, so the same
     * update is never requested again.
     */
    private async reconcileCoreTemplates(prepared: CorePreparation, agentsDirectory: string): Promise<void> {
        if (!prepared.conflicts.length) return;
        const key = 'core-templates';
        const previous = (await this.state.readRepairs())[key];
        if (previous?.fingerprint === shortHash(prepared.fingerprint, 16)) {
            const task = (await this.readQueue()).tasks.find((candidate) => nameKey(candidate.title) === nameKey(previous.task));
            if (!task || task.status === 'done' || task.status === 'retired' || task.status === 'cancelled') {
                await prepared.resolve(prepared.conflicts.map((conflict) => conflict.file));
                this.log(`Core template updates were reconciled by {${previous.task}}.`);
            }
            return;
        }
        const names = prepared.conflicts.map((conflict) => conflict.name).join(', ');
        await this.scheduleRepair({
            key,
            origin: 'maintenance: core agent template update',
            title: projectText(this.settings.projectLanguage, 'reconcileCores', { agents: names }),
            description: coreReconciliationDescription(prepared.conflicts, agentsDirectory),
            links: prepared.conflicts.map((conflict) => formatAgentReference(conflict.name)),
            fingerprint: prepared.fingerprint,
        });
    }

    /**
     * Applies the saved trace policy to the project's `.gitignore` (projects initialized by an older engine), as a
     * scoped configuration commit. A user-edited `.gitignore` is left alone and reported instead.
     */
    private async applyTraceIgnoreRules(): Promise<void> {
        if (!this.repositoryRoot) return;
        const { project } = this.options;
        const file = await loadSettings(project, { env: this.options.env });
        const policy = { commit: setting<boolean>(file, 'traces.isCommitted'), ignoreVideos: setting<boolean>(file, 'traces.isVideoIgnored') };
        if (await traceIgnoreRulesMatch(project.root, policy)) return;
        const gitignore = resolve(project.root, '.gitignore');
        const dirty = await captureSnapshot({ project, repositoryRoot: this.repositoryRoot });
        if (dirty['.gitignore'] !== undefined) {
            this.logOnce('The trace ignore rules in .gitignore do not match ptbk.json "traces"; .gitignore has uncommitted edits, so it was left unchanged (run `ptbk init` to apply them).', 'warning');
            return;
        }
        await ensureTraceIgnoreRules(project.root, policy);
        const commit = this.commitMode ? await this.commitAuthoring([gitignore], 'Apply trace ignore rules').catch(() => undefined) : undefined;
        if (!this.commitMode) await this.state.addOwnedUncommitted({ '.gitignore': null });
        this.log(`Applied the trace policy to .gitignore (${policy.commit ? 'traces committed' : 'traces/ ignored'})${commit ? ` (${commit.slice(0, 8)})` : ''}.`);
    }

    /**
     * Runs until stopped (start) or until the finite queue is done (run).
     */
    public async run(): Promise<AgendaSummary> {
        this.touch();
        // Sessions are restored before any claim: retained context, never permission to continue.
        this.sessions.restore(await this.state.readHarnessSessions());
        await this.taskControlStore.load();
        const reconciling = setInterval(() => this.sessions.reconcile(), SESSION_RECONCILE_MS);
        reconciling.unref?.();
        // The host serves this engine now (control endpoint and process record): an update restart into it is verified.
        await this.updater.confirmServing();
        this.startWatching();
        // The first health sample precedes the first claim, so a preventive pause applies before any work starts.
        await this.health?.sampleNow();
        this.health?.start();
        try {
            while (!this.shutdown) {
                try {
                    await this.iteration();
                } catch (error) {
                    await this.reportError('supervisor', error);
                    await this.wait(setting<number>(this.settings, 'execution.waitAfterError') || 60_000, { kind: 'error-backoff', reason: `Supervisor error: ${errorMessage(error)}`, skippable: true });
                }
                this.settle();
            }
        } finally {
            clearInterval(reconciling);
            await this.sessions.flush();
            // Voice calls end first, so their final recordings join the chat batch flushed below.
            await this.voiceCallsInstance?.endAll('The engine stopped.').catch(() => undefined);
            this.stopWatching();
            // A graceful stop or restart commits saved chat messages; a force stop leaves them to recovery.
            if (this.shutdown !== 'force') await this.chatBatches.flush().catch(() => undefined);
            // The same for saved records of a bulk external operation.
            if (this.shutdown !== 'force') await this.actions.flush().catch(() => 0);
            // And for accepted desktop Files changes (a force stop leaves them to the journal's recovery).
            if (this.shutdown !== 'force') await this.desktopFiles.flush().catch(() => undefined);
            this.desktopFiles.dispose();
            this.chatBatches.dispose();
        }
        this.exitState = 'stopped';
        this.phase = 'stopped';
        this.waitView = undefined;
        this.touch();
        if (this.shutdown === 'restart') {
            return { completed: this.completed, failed: this.failed, waitingChats: this.waitingChats().length, outcome: 'restart', message: 'Shut down for a restart; unfinished work keeps its recovery record.' };
        }
        return {
            completed: this.completed,
            failed: this.failed,
            waitingChats: this.waitingChats().length,
            outcome: 'stopped',
            message: this.shutdown === 'force' ? 'Force-stopped; interrupted work keeps its recovery record.' : 'Stopped on request; unfinished work keeps its recovery record.',
        };
    }

    /** How the agenda is shutting down: an intentional stop or force stop, a restart, or an OS termination request. */
    public get shutdownReason(): 'stop' | 'force' | 'restart' | 'signal' | undefined {
        return this.shutdownBySignal ? 'signal' : this.shutdown;
    }

    /** Whether shutdown is a force stop (owned execution is interrupted, and killed if it does not end promptly). */
    public get forceStopped(): boolean {
        return this.shutdown === 'force';
    }

    /** Whether the stop that ended the agenda was an intentional user request (not a restart or an OS signal). */
    public get intentionalStop(): boolean {
        return (this.shutdown === 'stop' || this.shutdown === 'force') && !this.shutdownBySignal;
    }

    // ── Directing existing work (shared by chats, terminal, browser and API) ─

    /** The current state of work matching a description; it changes nothing and creates nothing. */
    public async taskStatus(query = ''): Promise<TaskStatusView[]> {
        const needle = query.trim().toLowerCase();
        // A status answer reads the Books as they are now, also while nothing is being scheduled.
        if (this.catalog) await this.evaluate().catch(() => undefined);
        const inventory = await this.taskInventory();
        const matching = inventory.filter((item) => !needle || item.title.toLowerCase().includes(needle) || (item.agent ?? '').toLowerCase().includes(needle));
        const sessions = this.sessions.view().open;
        return matching.slice(0, 40).map((item) => ({
            task: item.title,
            state: item.readiness,
            ...(item.reason ? { reason: item.reason } : {}),
            ...(item.agent ? { agent: item.agent } : {}),
            sessions: sessions.filter((session) => session.work.kind === 'task' && session.work.ref === item.ref).map((session) => `${session.agent}: ${session.state}${session.detail ? ` (${session.detail})` : ''}`),
            receipts: item.source ? this.taskControlStore.receiptsOf(item.source).filter(isOutstandingReceipt).map(receiptLine) : [],
            ...(this.recentResults.find((result) => nameKey(result.title) === nameKey(item.title)) ? { result: this.recentResults.find((result) => nameKey(result.title) === nameKey(item.title))!.summary } : {}),
        }));
    }

    /**
     * Accepts one change to existing work: appended to its Book under the same lock as result commits, then reconciled
     * with the running work. Saving alone is not delivery, and every receipt states what is actually known.
     */
    public async taskControl(request: { readonly task: string; readonly operation: TaskControlOperation; readonly instruction: string; readonly agent?: string; readonly scope?: 'task' | 'occurrence' | 'future'; readonly origin: TaskControlOrigin }): Promise<TaskControlOutcome> {
        if (request.origin.authority === 'agent') throw new PtbkError('Only a verified request of the user can change work; an agent\'s proposal stays advice.', { kind: 'usage', next: ['Ask the user, then act on their answer.'] });
        const instruction = request.instruction.replace(/\s+/g, ' ').trim();
        if (!instruction) throw new PtbkError('A change needs its instruction in words.', { kind: 'usage' });
        const task = await this.controlledTask(request.task);
        if (!task.source.relativePath.endsWith('.book')) throw new PtbkError(`{${task.title}} is written in a Markdown task list, which has no change history; edit it directly.`, { kind: 'usage' });
        const scope = request.scope ?? (request.operation === 'retire' ? 'future' : 'task');
        const now = formatIsoWithOffset(Date.now(), this.timeZone);
        const chat = request.origin.chat ? ` {${request.origin.chat}}` : '';
        const closed = task.status === 'done' || task.status === 'cancelled';
        const assignee = request.agent?.trim() ? await this.reassignmentTarget(task, request.agent, request.operation, scope) : undefined;
        const reopening = (request.operation === 'amend' || request.operation === 'reopen') && closed && scope !== 'future';
        const text = request.operation === 'accept' ? `The current result is accepted as sufficient: validate it against this revised goal and finish without further work beyond it. ${instruction}` : instruction;
        await this.gitMutex.run(async () => {
            let source = await readFile(task.source.path, 'utf8');
            if (reopening) source = appendCommitment(source, 'TASK REOPEN', `${now}${chat}`);
            source = appendCommitment(source, 'TASK CHANGE', `${now} ${scope}${chat}\n${text}`);
            // The new owner is a later layer: the previous one stays in the Book, and the last valid value is effective.
            if (assignee) source = appendCommitment(source, 'TASK AGENT', formatAgentReference(assignee));
            if (reopening && task.status === 'cancelled') source = appendCommitment(source, 'TASK STATUS', 'todo');
            if (request.operation === 'cancel') source = appendCommitment(source, 'TASK STATUS', 'cancelled');
            if (request.operation === 'retire') source = appendCommitment(source, 'TASK STATUS', 'retired');
            await writeFile(task.source.path, source);
        });
        const saved = readTaskBook({ source: await readFile(task.source.path, 'utf8'), path: task.source.path, relativePath: task.source.relativePath, order: 0, timeZone: this.timeZone })!;
        const change = saved.changes[saved.changes.length - 1]!;
        const sessions = this.sessions.view().open.filter((session) => session.work.kind === 'task' && session.work.source === task.source.relativePath);
        await this.taskControlStore.recordControl({ id: shortId(10), operation: request.operation, task: task.title, source: task.source.relativePath, scope, change: change.id, instruction, origin: request.origin, agent: task.routing.agent, sessions: sessions.map((session) => session.handle), at: now });
        const persistence = this.commitMode
            ? await this.commitAuthoring([task.source.path], `Change task - ${task.title}`, { 'Task-Name': task.title })
                  .then(() => 'committed' as const)
                  .catch((error: unknown) => {
                      this.log(`The change of {${task.title}} is saved; its commit waits: ${errorMessage(error)}`, 'warning');
                      return 'pending' as const;
                  })
            : ('pending' as const);
        if (request.origin.chat) await this.chats.annotate(request.origin.chat, { links: [formatAgentReference(task.title)] }, { trailers: { 'Task-Name': task.title } }).catch(() => undefined);
        const delivery = await this.reconcileChange(task, { change: change.id, task: task.title, source: task.source.relativePath, order: change.line }, request.operation, scope);
        if (reopening) {
            const cancelled = await this.state.readCancelled(task.title);
            if (cancelled && cancelled.sourcePath === task.source.relativePath && !this.runIsLive(cancelled.runId)) {
                await this.state.writeActive({ ...cancelled, phase: 'executing', attempt: 0, technicalRetries: 0, completionApplied: false, failure: undefined, feedback: 'The user reopened this cancelled task. Inspect its retained partial work and continue from the current Book; do not repeat external actions without verifying them.' });
                await this.state.clearCancelled(task.title);
                await this.restoreOwnership();
            }
        }
        this.log(`{${task.title}}: ${request.operation} accepted${request.origin.chat ? ` from {${request.origin.chat}}` : ''}. ${delivery}`);
        this.wake();
        this.touch();
        return { task: task.title, operation: request.operation, scope, change: change.id, reopened: reopening, persistence, delivery };
    }

    /** Remembers to report when work ends, without touching it and without anything staying open meanwhile. */
    public async taskNotify(input: { readonly task: string; readonly chat: string; readonly by: string }): Promise<{ readonly task: string; readonly state: string }> {
        const task = await this.controlledTask(input.task);
        await this.taskControlStore.subscribe({ id: shortId(10), task: task.title, source: task.source.relativePath, chat: input.chat, by: input.by, cycle: task.cycle, at: formatIsoWithOffset(Date.now(), this.timeZone) });
        await this.chats.annotate(input.chat, { links: [formatAgentReference(task.title)] }, { trailers: { 'Task-Name': task.title } }).catch(() => undefined);
        this.wake();
        return { task: task.title, state: task.status };
    }

    /**
     * The agent a change moves a task to. Anything that could not take effect is refused before the Book is touched, so
     * invalid input never changes active work.
     */
    private async reassignmentTarget(task: Task, requested: string, operation: TaskControlOperation, scope: string): Promise<string> {
        if (operation !== 'amend' && operation !== 'reopen') throw new PtbkError('Only an amendment or a reopening can also move work to another agent.', { kind: 'usage' });
        if (scope === 'future') throw new PtbkError('Moving only later occurrences to another agent is not supported.', { kind: 'usage', next: ['Use the scope `task`, which also moves any run in progress, or `occurrence` for this run only.'] });
        const resolved = await this.catalog.resolve(toReference(requested.replace(/^[@{]+|[}]+$/g, '').trim()));
        if (resolved.kind !== 'agent') throw new PtbkError(`No agent matches "${requested}".`, { kind: 'not-found', next: ['Name an existing agent.'] });
        const name = resolved.definition.name;
        if (task.routing.agent && agentKeyOf(task.routing.agent) === agentKeyOf(name)) throw new PtbkError(`{${task.title}} already belongs to ${formatAgentReference(name)}.`, { kind: 'usage' });
        return name;
    }

    /** The one task a request names. Ambiguity is the caller's to resolve, never a guess. */
    private async controlledTask(name: string): Promise<Task> {
        const wanted = name.replace(/^[@{]+|[}]+$/g, '').trim();
        const key = nameKey(wanted);
        const { tasks } = await this.readQueue();
        const exact = tasks.filter((task) => task.key === key && !task.shadowedBy);
        if (exact.length === 1) return exact[0]!;
        // Engine-made supporting work (routing, learning) names the task it serves: the task itself is what is meant.
        const matching = tasks.filter((task) => !task.shadowedBy && task.title.toLowerCase().includes(wanted.toLowerCase()));
        const ordinary = matching.filter((task) => workKindOf(task) === 'task');
        const partial = ordinary.length ? ordinary : matching;
        if (partial.length === 1) return partial[0]!;
        if (partial.length > 1) throw new PtbkError(`"${wanted}" matches several tasks: ${partial.slice(0, 8).map((task) => `{${task.title}}`).join(', ')}.`, { kind: 'usage', next: ['Name one of them.'] });
        throw new PtbkError(`No task matches "${wanted}".`, { kind: 'not-found', next: ['Look at the current tasks first.'] });
    }

    /**
     * Brings the running work in line with an accepted change and returns the plain statement of what happened. A running
     * turn cannot take input, so it is interrupted at its safe point and continued from the current Book; paused or
     * human-held work waits, and work no session runs receives it at its next start.
     */
    private async reconcileChange(task: Task, change: { readonly change: string; readonly task: string; readonly source: string; readonly order: number }, operation: TaskControlOperation, scope: string): Promise<string> {
        const openSessions = this.sessions.view().open.filter((session) => session.work.kind === 'task' && session.work.source === task.source.relativePath);
        const stopping = operation === 'cancel' || (operation === 'retire' && scope !== 'future');
        if (scope === 'future') {
            await this.taskControlStore.mark(change, undefined, 'saved', 'It applies only to later occurrences.', 'The next occurrence works from it; the current one is unaffected.');
            return 'Saved for later occurrences; the current one is unaffected.';
        }
        const running = [...this.units.values()].filter((unit) => unit.kind === 'task' && unit.current?.taskTitle && nameKey(unit.current.taskTitle) === nameKey(task.title));
        const held = openSessions.find((session) => session.lease);
        if (held) {
            await this.taskControlStore.mark(change, held.handle, 'queued', 'A person controls this session now.', 'It is delivered after control returns to Promptbook.');
            return `Saved. Delivery waits: a person controls the session of ${held.agent}.`;
        }
        if (running.length) {
            for (const unit of running) {
                const session = unit.owner ? this.sessions.byKey(`task:${unit.owner}`) : undefined;
                await this.taskControlStore.mark(change, session?.handle, 'queued', 'Its running turn is interrupted at its safe point; any action already under way may still finish.', stopping ? 'The run ends at that point.' : 'Work continues with this change.');
                unit.interrupt.abort();
                unit.waiter?.resolve('cancelled');
            }
            return stopping ? 'Saved. The running turn was asked to stop at its safe point; it has not necessarily stopped yet, and anything already under way may still finish.' : 'Saved. The running turn was asked to stop at its safe point and continues with this change; it is not applied yet.';
        }
        const checkpointed = [...(await this.state.readActiveRecords()), ...(await this.state.readParked())].filter((record) => record.sourcePath === task.source.relativePath);
        if (stopping) {
            for (const record of checkpointed) await this.endCancelledRun(record, task);
            await this.taskControlStore.mark(change, undefined, 'applied', checkpointed.length ? 'No turn was running; its checkpoint ended.' : 'Nothing was running; it does not start.');
            return 'Done: nothing was running, and this work does not start.';
        }
        if (this.pauseActive || this.stopRequested) {
            await this.taskControlStore.mark(change, openSessions[0]?.handle, 'deferred', 'The engine is paused: inputs that would advance task work wait.', 'It is delivered after Resume.');
            return 'Saved. Delivery waits until the engine resumes.';
        }
        await this.taskControlStore.mark(change, openSessions[0]?.handle, 'saved', 'No turn is running.', 'Its next start receives it.');
        return 'Saved. No turn is running; its next start receives it.';
    }

    /** Ends a run its task no longer wants: its partial work and Book stay, nothing is reverted, and no success is claimed. */
    private async endCancelledRun(record: ActiveRecord, task: Task): Promise<void> {
        if (record.waitingBrowser) await this.options.browserHandoffs?.retire(record.waitingBrowser);
        if (task.status === 'cancelled') await this.state.saveCancelled({ ...record, ownedFiles: [...new Set([...(record.ownedFiles ?? []), ...this.ownership.owned(record.runId)])] });
        await this.state.clearActive(record.runId).catch(() => undefined);
        await this.state.dropParked(record.taskTitle).catch(() => undefined);
        await this.releaseUnlessRecorded(record.runId);
        this.sessions.close(`task:${record.runId}`, task.status === 'retired' ? 'Its work was retired.' : 'Its work was cancelled.');
        await this.taskControlStore.settleSource(task.source.relativePath, 'applied', 'The run ended at its checkpoint.');
        this.log(`"${task.title}" ended without completing (${task.status}); its Book and any partial changes stay.`);
    }

    /** Tells waiting chats about finished work, once each, also after a restart. */
    private async deliverTaskNotifications(): Promise<void> {
        // An active writer's source may be incomplete, or carry a completion stamp its check can still reject.
        const waiting = this.taskControlStore.waiting().filter((notification) => !this.ownership.ownerOf(notification.source));
        if (!waiting.length) return;
        const { tasks } = await this.readQueue();
        for (const notification of waiting) {
            // A run can acquire the source while the asynchronous queue scan is in progress.
            if (this.ownership.ownerOf(notification.source)) continue;
            const task = tasks.find((candidate) => candidate.source.relativePath === notification.source);
            const result = this.recentResults.find((candidate) => nameKey(candidate.title) === nameKey(notification.task));
            const outcome = !task
                ? 'no longer exists'
                : task.cycle > notification.cycle || task.status === 'done'
                  ? `is done${result?.summary ? `: ${result.summary}` : ''}${result?.commit ? ` (result commit ${result.commit.slice(0, 8)})` : ''}`
                  : task.status === 'cancelled'
                    ? 'was cancelled without completing'
                    : task.status === 'failed'
                      ? 'failed'
                      : task.status === 'retired'
                        ? 'was retired'
                        : undefined;
            if (!outcome) continue;
            const stored = await this.chats.find(notification.chat);
            if (stored) {
                const marker = `Update on {${notification.task}}`;
                // The Book is the durable record: a restart between saving and bookkeeping never repeats the message.
                const already = stored.chat.messages.some((message) => message.text.startsWith(marker) && Date.parse(message.at) >= Date.parse(notification.at));
                if (!already) {
                    await this.chats.append(stored.chat.name, { sender: formatAgentReference(notification.by), text: `${marker}: it ${outcome}.` }, { trailers: { 'Task-Name': notification.task } });
                    await this.refreshChats();
                }
            }
            await this.taskControlStore.delivered(notification.id, outcome);
            this.log(`Told {${notification.chat}} that "${notification.task}" ${outcome}.`);
        }
    }

    // ── Harness session entry (shared by terminal, browser and API) ──────────

    /**
     * What entering one session can offer now. Inspecting it never needs this; everything is decided from the adapter's
     * observed capabilities and the session's current state, again at every confirmation.
     */
    public sessionEntry(handle: string): SessionEntryView {
        const session = this.sessions.byHandle(handle);
        if (!session || session.endedAt) return { available: false, reason: 'This session has ended; its evidence stays inspectable here.' };
        const unavailable = (reason: string): SessionEntryView => ({ available: false, reason });
        if (session.lease) return unavailable(`Another client controls this session since ${session.lease.acquiredAt}; control cannot be taken over silently.`);
        if (session.capabilities?.nativeClient !== true) return unavailable(`${session.harnessName}: no native client of this release can open this session, so the common view stays the way to inspect it.`);
        if (!session.providerIds.length) return unavailable(`${session.harnessName} reported no session identifier, so its client could only start something else.`);
        if (session.state === 'working' || session.state === 'opening' || session.state === 'interrupt-requested' || session.state === 'reconnecting') return unavailable('A turn is running in this session and its transport cannot be joined. Enter once it reached its boundary; the common view shows it meanwhile.');
        const tool = session.tool ? this.pool.instance(session.tool) : undefined;
        if (!tool) return unavailable('Its named tool is no longer configured, and no other account may continue this session.');
        if (tool.authentication !== 'NATIVE') return unavailable('This tool uses an API key, which is not handed to a terminal client; no other account or billing path may stand in for it.');
        if (tool.baseUrl) return unavailable('This tool uses a custom endpoint, which the native client would not keep; no other endpoint may stand in for it.');
        if (process.platform === 'win32' && !this.pool.context(tool.name).executablePath) return unavailable('The harness executable is unavailable on the engine host. Check the tool before entering its session.');
        if (session.work.kind === 'task' && (this.pauseActive || this.shutdown || this.intent)) return unavailable('The engine is not running task work now, and control of a task session would advance that work. It stays inspectable; enter after Resume.');
        return {
            available: true,
            watch: { native: false, reason: 'Its client cannot be kept from sending input, so Watch only opens the common read-only event view.' },
            exclusive: { available: true },
            shared: session.capabilities.sharedControl ? { available: true } : { available: false, reason: 'Unavailable: this client and Promptbook cannot order their inputs.' },
            returnHint: session.nativeReturn ?? 'Leave the client normally; its effects on this session are not known.',
        };
    }

    /** Takes control of a session after a deliberate confirmation (revalidated here) and names its actual native client. */
    public acquireSession(handle: string, request: { readonly holder: string; readonly mode: 'exclusive' | 'shared'; readonly clientPid?: number }): { readonly ok: true; readonly client: SessionClientLaunch } | { readonly ok: false; readonly reason: string } {
        const entry = this.sessionEntry(handle);
        if (!entry.available) return { ok: false, reason: entry.reason };
        const session = this.sessions.byHandle(handle)!;
        const plugin = HARNESS_PLUGINS.find((candidate) => candidate.id === session.harness);
        const args = plugin?.sessions?.nativeClientArgs?.(session.providerIds[session.providerIds.length - 1]!);
        if (!plugin || !args) return { ok: false, reason: `${session.harnessName} has no verified native client.` };
        const taken = this.sessions.acquireLease(handle, request);
        if (!taken.ok) return taken;
        const tool = this.pool.instance(session.tool!)!;
        const environment = instanceEnvironment(plugin, tool, undefined, this.options.env);
        const account = plugin.accountHomeVariable && tool.accountProfile ? environment[plugin.accountHomeVariable] : undefined;
        this.log(`${request.holder} took ${request.mode} control of the session of ${session.agent}; automatic input to it waits.`);
        const command = process.platform === 'win32' ? this.pool.context(tool.name).executablePath! : plugin.executable;
        return { ok: true, client: { command, args, cwd: this.options.project.root, env: account ? { [plugin.accountHomeVariable!]: account } : {}, returnHint: entry.returnHint } };
    }

    /** Keeps control while its client is alive; false: control was lost and this client must not write. */
    public renewSession(handle: string, holder: string, clientPid?: number): boolean {
        return this.sessions.renewLease(handle, holder, clientPid);
    }

    /** Returns control after the client left; automatic inputs are decided anew from the current state, never replayed. */
    public releaseSession(handle: string, holder: string, detail?: string): boolean {
        const released = this.sessions.releaseLease(handle, holder, detail);
        if (released) this.log(`Control of a session returned to Promptbook${detail ? `: ${detail}` : '.'}`);
        return released;
    }

    // ── Lifecycle controls (shared by CLI, terminal, browser and API) ────────

    /** Whether background task work is active (the claim boundary of pause/stop; chat turns are not background work). */
    private get executing(): boolean {
        for (const unit of this.units.values()) if (unit.kind === 'task') return true;
        return false;
    }

    /**
     * The live service state: `running`, `pausing` (a pause reason is active while task work is being interrupted and
     * settles), `pause` or `stopping` (settling into exit, including a restart's shutdown phase). After the agenda ended, the observed
     * `stopped`/`finished` outcome.
     */
    public get serviceState(): ServiceSnapshot['service']['state'] {
        if (this.exitState) return this.exitState;
        if (this.shutdown || this.intent) return 'stopping';
        if (this.pauseActive) return this.executing ? 'pausing' : 'pause';
        return 'running';
    }

    /**
     * Every active pause reason: the ordinary manual one and those of the Health sub-engine. They compose; background
     * scheduling continues only when none remains.
     */
    public get pauseReasons(): PauseReasonView[] {
        const manual: PauseReasonView[] = this.manualPauseSince ? [{ id: 'manual', kind: 'manual', owner: 'System', summary: MANUAL_PAUSE_SUMMARIES[this.manualPauseCause], since: this.manualPauseSince, removable: true }] : [];
        return [...manual, ...(this.health?.pauseReasons() ?? [])];
    }

    /** Whether any pause reason blocks new background claims. */
    private get pauseActive(): boolean {
        return Boolean(this.manualPauseSince) || Boolean(this.health?.pauseReasons().length);
    }

    /** Human explanation of why background work is paused (manual and/or health reasons). */
    private pauseExplanation(): string {
        const health = this.health?.pauseReasons() ?? [];
        if (!health.length) return 'Paused: no task starts until you resume (ptbk resume).';
        const summary = health.map((reason) => `${reason.summary} (${reason.severity})`).join('; ');
        return `Paused by Health: ${summary}.${this.manualPauseSince ? ' A manual pause is also active.' : ''} It resumes automatically once resolved${health.some((reason) => reason.severity === 'soft') ? '; a soft incident can be overridden on the Health page' : ''}.`;
    }

    /**
     * Requests the supported interruption of all active task work: its turn ends at the nearest safe opportunity, keeping
     * its checkpoint and its agent's reservation. An operation that cannot be interrupted settles visibly (`pausing`) and
     * is never force-killed. Chat turns and the shared runtime stay untouched.
     */
    private interruptTaskWork(): void {
        for (const unit of this.units.values()) {
            if (unit.kind !== 'task' || unit.interrupt.signal.aborted) continue;
            unit.interrupt.abort();
            unit.waiter?.resolve('cancelled');
        }
    }

    /** The Health sub-engine added or removed a pause reason: re-evaluate scheduling immediately. */
    private pauseReasonsChanged(): void {
        if (this.pauseActive && this.executing) {
            this.pauseSettling = true;
            this.interruptTaskWork();
        }
        if (!this.pauseActive) this.pauseSettling = false;
        // Automatic owner checks waited during Pause; Resume reconciles current evidence (at most one due check).
        this.scheduleAttentionReview();
        // A paused wait ends so that a resolved reason resumes (or a new one holds) at once.
        this.waiter?.resolve('woken');
        this.touch();
    }

    /**
     * Sets or removes the ordinary manual pause reason and saves it as durable operator intent (a maintenance host keeps
     * it in memory only). A failed save is reported, never hidden: recovery would then miss the latest intent.
     */
    private setManualPause(since: string | undefined): void {
        this.manualPauseSince = since;
        this.manualPauseCause = 'operator';
        if (this.options.mode === 'maintenance') return;
        try {
            saveOperatorIntent(this.options.project, since ? { since, cause: 'operator' } : undefined);
        } catch (error) {
            this.log(`The ${since ? 'pause' : 'resume'} applies now, but it could not be saved for crash/reboot recovery: ${errorMessage(error)}`, 'warning');
        }
    }

    /** Whether a stop or restart is pending or under way (waits end early; no next task is claimed). */
    private get stopRequested(): boolean {
        return Boolean(this.shutdown) || Boolean(this.intent);
    }

    /** Whether a new task may be claimed now: only while `running` and outside the self-update's maintenance boundary. */
    private get claimable(): boolean {
        return this.serviceState === 'running' && !this.maintenance && !this.updater.sharedWindowActive;
    }

    /** A local authenticated peer sees the gate and the active units at the same admission boundary. */
    public get updateWindow(): { readonly held: boolean; readonly busy: boolean } {
        // A foreground peer cannot reload the verified package in place.
        return { held: this.options.mode === 'daemon' && this.updater.sharedWindowActive, busy: this.workActive };
    }

    /** A due update may hold new starts once its age or the operator has reserved the next window. */
    private get readyMaintenanceWindow(): boolean {
        return this.claimable && this.updater.wantsWindow && this.updater.isDue
            && (this.settings?.migration.kind === 'older-engine' || !this.blockers.some((blocker) => blocker.kind === 'workspace' || blocker.kind === 'configuration'));
    }

    /**
     * Runs the claimed self-update inside its maintenance boundary: no task, brief or chat turn starts until it ends
     * (chat input stays accepted and is answered afterwards, or by the replacement). Its restart keeps the latest
     * manual pause; a stop accepted meanwhile wins over the update's restart.
     */
    private async runEngineUpdate(reserve = false): Promise<void> {
        const prioritizedVersion = this.updater.prioritizedTarget;
        let end!: () => void;
        const done = new Promise<void>((resolvePromise) => (end = resolvePromise));
        this.maintenance = { done, end };
        this.phase = 'waiting';
        const canProceed = () => this.serviceState === 'running' && (!prioritizedVersion || this.updater.prioritizedTarget === prioritizedVersion);
        try {
            if (!canProceed() || !this.updater.isDue) return;
            this.waitView = { kind: 'idle', reason: 'Engine-owned task: updating the Promptbook engine (nothing new starts until it ends).', skippable: false };
            this.touch();
            await this.updater.run({
                reserve,
                canContinue: canProceed,
                stillFree: () => canProceed() && !this.units.size,
                handoff: this.options.keepAwakeHandoff,
                restart: () => void this.requestStop({ restart: true, update: true }),
            });
        } finally {
            this.maintenance = undefined;
            this.waitView = undefined;
            end();
            this.touch();
        }
    }

    /** Lets queued chat replies proceed when an update no longer owns or is ready to claim the maintenance slot. */
    private async untilMaintenanceEnds(): Promise<void> {
        while (!this.stopRequested) {
            if (this.maintenance) await this.maintenance.done;
            else if (this.readyMaintenanceWindow || this.updater.sharedWindowActive) await this.waitForChange(this.revision, 1_000);
            else return;
        }
    }

    /**
     * Another engine replaced the shared installation this engine runs from: settle active work and restart into the
     * installed version, keeping the manual pause (a daemon only; a foreground engine keeps its loaded version).
     */
    public requestUpdateRestart(): LifecycleOutcome {
        if (this.options.mode !== 'daemon') return this.outcome('update-restart', false, 'Only the background service restarts for an update of its installation.');
        this.log('The shared installation was updated by another engine: restarting into it once active work settles (a manual pause is kept).');
        return this.requestStop({ restart: true, update: true });
    }

    /** The self-update state (shared by every client). */
    public get engineUpdate(): ReturnType<EngineUpdater['view']> {
        return this.updater.view();
    }

    /** Looks up engine releases now (bounded; it never installs by itself). */
    public async checkEngineUpdate(): Promise<ReturnType<EngineUpdater['view']>> {
        await this.updater.lookupIfDue(true);
        this.wake();
        return this.updater.view();
    }

    /** A local install request queues one release, even with automatic updates disabled. */
    public async requestEngineUpdate(): Promise<EngineUpdateRequest> {
        if (this.stopRequested) throw new PtbkError('The engine is stopping or restarting. No update was queued.', { kind: 'conflict' });
        return await this.updater.requestInstall();
    }

    /** Approves and prioritizes one exact manually offered release; never interrupts admitted work. */
    public async requestPrioritizedEngineUpdate(version: string): Promise<boolean> {
        if (this.stopRequested) return false;
        return await this.updater.requestPrioritizedInstall(version);
    }

    /** Schedules the selected pending update at the next safe opportunity. */
    public async prioritizeEngineUpdate(version: string): Promise<boolean> {
        if (this.stopRequested) return false;
        return await this.updater.prioritize(version);
    }

    /** Turns automatic engine updates on or off: the shared policy operation of every client, committed on its own. */
    public async setAutoUpdate(enabled: boolean): Promise<{ applied: string[]; saved: boolean; commit?: string; restartRequired: string[] }> {
        return await this.updateSettings({ 'updates.isAutoUpdateEnabled': enabled }, true, `Turn automatic engine updates ${enabled ? 'on' : 'off'}`);
    }

    /** Records a stop/restart decision (new revision) and notifies every client. */
    private decide(intent: Exclude<LifecycleIntent, 'pause'> | undefined, message: string, level: ActivityView['level'] = 'info'): void {
        this.intent = intent;
        this.intentSince = intent ? new Date().toISOString() : undefined;
        this.intentRevision++;
        this.log(message, level);
    }

    /** Builds a lifecycle outcome. */
    private outcome(action: string, applied: boolean, outcome: string): LifecycleOutcome {
        const state = this.serviceState;
        return { action, applied, completed: applied && (state === 'pause' || state === 'running') && !this.intent, state, outcome };
    }

    /**
     * Applies pending intents once work settles: a pausing engine settles into `pause` when no task work remains;
     * stop/restart begin the irreversible orderly shutdown once every task and chat turn has settled (the run loop then
     * exits and the owner cleans up).
     */
    private settle(): void {
        if (this.shutdown) return;
        if (this.intent === 'stop' || this.intent === 'restart') {
            if (this.units.size) return;
            this.shutdown = this.intent;
            this.log(this.intent === 'restart' ? 'Restarting: shutting down so one replacement can start.' : 'Stopping: shutting down.');
            this.waiter?.resolve('cancelled');
        } else if (this.pauseSettling && !this.executing) {
            this.pauseSettling = false;
            if (this.pauseActive) this.log(this.manualPauseSince ? 'Paused: no task runs until you resume.' : 'Paused by Health: no task runs until the health condition is resolved.');
        }
        this.touch();
    }

    /**
     * Adds the ordinary manual pause reason: no new task is claimed and no open task work continues automatically. Active
     * task work is interrupted at its nearest safe opportunity and keeps its checkpoint (`pausing` until it has settled);
     * otherwise the service pauses immediately. Chats stay available. Replacing a pending stop/restart requires explicit confirmation
     * against the decision revision the caller saw (`replaceStop` + `revision`).
     */
    public pause(options: { readonly replaceStop?: boolean; readonly revision?: number } = {}): LifecycleOutcome {
        if (this.shutdown) return this.outcome('pause', false, 'Too late: the service is already shutting down.');
        if (this.manualPauseSince && !this.intent) return this.outcome('pause', true, this.executing ? 'Pause is already pending: active task work is settling at its nearest safe point.' : 'Already paused.');
        if (this.intent) {
            if (!options.replaceStop) {
                throw new PtbkError(`A ${this.intent} is pending; pausing instead would cancel it.`, {
                    kind: 'conflict',
                    reason: `Decision revision ${this.intentRevision}: ${this.intent} after active work.`,
                    effect: 'Nothing was changed.',
                    next: ['Confirm replacing the pending shutdown with pause, or run `ptbk resume` (cancels it) and then `ptbk pause`.'],
                    data: { intent: this.intent, revision: this.intentRevision },
                });
            }
            if (options.revision !== undefined && options.revision !== this.intentRevision) {
                throw new PtbkError('The lifecycle decision changed since you confirmed; nothing was replaced.', { kind: 'conflict', next: ['Check the current state (`ptbk status`) and decide again.'] });
            }
            this.decide(undefined, `The pending ${this.intent} was cancelled in favour of pause.`);
        } else {
            this.intentRevision++;
            this.log(this.executing ? 'Pause requested: active task work is being interrupted at its nearest safe point and keeps its checkpoint; no task continues or starts until you resume. Chats stay available.' : 'Paused: no task runs until you resume.');
        }
        this.setManualPause(new Date().toISOString());
        if (this.executing) {
            this.pauseSettling = true;
            this.interruptTaskWork();
        }
        this.settle();
        // An idle wait (or a human wait outside task execution) re-evaluates so the pause holds immediately.
        if (!this.executing) this.waiter?.resolve('woken');
        this.touch();
        return this.outcome('pause', true, this.serviceState === 'pause' ? 'Paused.' : 'Pause pending: active task work is settling at its nearest safe point and keeps its checkpoint.');
    }

    /**
     * Removes the manual pause reason, or cancels a pending stop/restart (and a restart's planned replacement). Interrupted
     * task work continues from its checkpoint; nothing is replayed or started twice. Health pause reasons are never removed here: the service returns to
     * `running` only when no other reason remains.
     */
    public resume(): LifecycleOutcome {
        if (this.shutdown) return this.outcome('resume', false, 'Too late: shutdown has already begun.');
        const remaining = (): string => {
            const health = this.health?.pauseReasons() ?? [];
            return health.length ? ` Health still pauses new work: ${health.map((reason) => reason.summary).join('; ')} (resolves automatically${health.some((reason) => reason.severity === 'soft') ? ', or override the soft incident on the Health page' : ''}).` : '';
        };
        if (this.intent) {
            const cancelled = this.intent;
            this.decide(undefined, `The pending ${cancelled} was cancelled; the service keeps running${this.units.size ? ' (active work continues)' : ''}.`);
            this.setManualPause(undefined);
            this.waiter?.resolve('woken');
            this.touch();
            return this.outcome('resume', true, `Cancelled the pending ${cancelled}.${remaining()}`);
        }
        if (!this.manualPauseSince) {
            if (this.pauseActive) return this.outcome('resume', false, `No manual pause is active.${remaining()}`);
            return this.outcome('resume', true, 'Already running.');
        }
        const pending = this.executing;
        this.setManualPause(undefined);
        this.intentRevision++;
        if (!this.pauseActive) this.pauseSettling = false;
        this.log(this.pauseActive ? `Manual pause removed.${remaining()}` : pending ? 'The pending pause was cancelled; interrupted task work continues from its checkpoint.' : 'Resumed.');
        this.waiter?.resolve('woken');
        this.touch();
        if (this.pauseActive) return this.outcome('resume', true, `Manual pause removed; still paused.${remaining()}`);
        return this.outcome('resume', true, pending ? 'Cancelled the pending pause.' : 'Resumed.');
    }

    /** Skips pacing/backoff waits (of the loop and of active work); setup, schedule and human waits cannot be skipped. */
    public skipWait(): { applied: boolean; reason?: string } {
        const skippable = [...(this.waiter?.skippable ? [this.waiter] : []), ...[...this.units.values()].flatMap((unit) => (unit.waiter?.skippable ? [unit.waiter] : []))];
        if (!skippable.length) {
            if (!this.waiter || !this.waitView) return { applied: false, reason: 'Nothing is waiting.' };
            return { applied: false, reason: `This wait cannot be skipped: ${this.waitView.reason}` };
        }
        this.log(skippable.length === 1 ? 'Wait skipped.' : `${skippable.length} waits skipped.`);
        for (const waiter of skippable) waiter.resolve('skipped');
        return { applied: true };
    }

    /**
     * Requests a graceful stop (`stopping`: owned work finishes or checkpoints, then orderly shutdown; work suspended by a
     * pause is not revived), a graceful restart (the same transition, then exactly one replacement) or an immediate force
     * stop of owned work. Repeating a request is
     * idempotent; it never escalates to force.
     */
    public requestStop(options: { readonly force?: boolean; readonly restart?: boolean; readonly signal?: boolean; readonly update?: boolean } = {}): LifecycleOutcome {
        const action = options.force ? 'force-stop' : options.restart ? 'restart' : 'stop';
        // An OS termination request is not an intentional user stop (unless the user had already asked to stop).
        if (options.signal && !this.intent && !this.shutdown) this.shutdownBySignal = true;
        if (options.force) {
            if (this.shutdown === 'force') return this.outcome(action, true, 'Already force-stopping.');
            const busy = this.units.size > 0;
            if (!this.shutdownBySignal) this.setManualPause(undefined);
            this.shutdown = 'force';
            this.intent = 'stop';
            this.intentRevision++;
            this.log(busy ? 'Force stop: interrupting all owned work now (recovery records are kept; nothing is marked done).' : 'Force stop: no work is running; shutting down now.', 'warning');
            this.ownedWork.abort();
            this.waiter?.resolve('cancelled');
            for (const unit of this.units.values()) unit.waiter?.resolve('cancelled');
            this.touch();
            return this.outcome(action, true, busy ? 'Force-stopping: owned work is interrupted and recoverable.' : 'Stopping now.');
        }
        if (this.shutdown) return this.outcome(action, this.shutdown === (options.restart ? 'restart' : 'stop'), this.shutdown === 'restart' ? 'Already restarting.' : 'Already shutting down.');
        const wanted = options.restart ? 'restart' : 'stop';
        if (this.intent === wanted) return this.outcome(action, true, `${options.restart ? 'Restart' : 'Stop'} is already pending: active work finishes or checkpoints first.`);
        if (options.restart && this.options.mode === 'maintenance') throw new PtbkError('A finite maintenance operation cannot be restarted.', { kind: 'usage', next: ['Run it again when it has finished.'] });
        const previous = this.intent ?? (this.manualPauseSince && this.executing ? 'pause' : undefined);
        // An intentional stop replaces the manual pause (resume cancels the stop and returns to running, as before). An
        // OS termination request (e.g. a reboot) and an update's restart keep it, so the replacement restores it.
        if (!this.shutdownBySignal && !options.update) this.setManualPause(undefined);
        this.pauseSettling = false;
        this.decide(
            wanted,
            this.units.size
                ? `${options.restart ? 'Restart' : 'Stop'} requested${previous ? ` (instead of the pending ${previous})` : ''}: active work finishes or checkpoints first, then the service ${options.restart ? 'restarts' : 'stops'}.`
                : `${options.restart ? 'Restart' : 'Stop'} requested.`,
        );
        this.settle();
        // Waits between tasks end now; a wait inside active work ends with a recoverable checkpoint.
        this.waiter?.resolve('cancelled');
        for (const unit of this.units.values()) unit.waiter?.resolve('cancelled');
        this.touch();
        return this.outcome(action, true, this.shutdown ? (options.restart ? 'Restarting now.' : 'Stopping now.') : `${options.restart ? 'Restart' : 'Stop'} pending: active work finishes or checkpoints first.`);
    }

    /** Cancels a pending stop/restart that has not taken effect yet (compatibility alias of resume). */
    public cancelStop(): LifecycleOutcome {
        if (!this.intent) return this.outcome('cancel-stop', false, 'No stop is pending.');
        return this.resume();
    }

    /** Lifecycle details for every view: pending intent, its revision and whether work is still settling. */
    private lifecycleView(): ServiceSnapshot['service']['lifecycle'] {
        const pausing = !this.intent && !this.shutdown && this.pauseActive && this.executing;
        return {
            intent: this.shutdown ? (this.shutdown === 'force' ? 'force-stop' : this.shutdown) : (this.intent ?? (pausing ? 'pause' : undefined)),
            since: this.intent ? this.intentSince : pausing ? this.manualPauseSince : undefined,
            revision: this.intentRevision,
            settling: (Boolean(this.intent) && this.units.size > 0) || (pausing && this.executing),
            shutdown: Boolean(this.shutdown),
            // A pending manual pause is cancelled by Resume; a pause of Health alone resolves by itself.
            cancellable: !this.shutdown && (Boolean(this.intent) || (pausing && Boolean(this.manualPauseSince))),
            restartable: this.options.mode !== 'maintenance',
        };
    }

    // ── Health (the per-engine Health sub-engine's shared operations) ──────────

    /** Overrides a soft health incident (incident-scoped; hard incidents cannot be overridden). */
    public healthOverride(incident?: string): { readonly applied: boolean; readonly outcome: string } {
        if (!this.health) return { applied: false, outcome: 'This process has no Health sub-engine.' };
        return this.health.override(incident);
    }

    /** Previews cleaning the Promptbook-owned project cache. */
    public async healthCachePreview(): Promise<CachePreview | undefined> {
        return await this.health?.cachePreview();
    }

    /** Cleans the Promptbook-owned project cache (after the operator confirmed the preview). */
    public async healthCleanCache(): Promise<{ readonly applied: boolean; readonly outcome: string }> {
        if (!this.health) return { applied: false, outcome: 'This process has no Health sub-engine.' };
        return await this.health.cleanCache();
    }

    /** How swap can be inspected or added on this host. */
    public async healthSwapPlan(): Promise<SwapPlan | undefined> {
        return await this.health?.swapPlan();
    }

    /** Creates the planned swap file (explicitly approved; never prompts for a password). */
    public async healthApplySwap(): Promise<{ readonly applied: boolean; readonly outcome: string }> {
        if (!this.health) return { applied: false, outcome: 'This process has no Health sub-engine.' };
        return await this.health.applySwap();
    }

    /** Takes a fresh health sample now (Recheck). */
    public async healthRecheck(): Promise<{ readonly applied: boolean; readonly outcome: string }> {
        if (!this.health) return { applied: false, outcome: 'This process has no Health sub-engine.' };
        await this.health.sampleNow();
        return { applied: true, outcome: `Health rechecked: ${this.health.view().summary}.` };
    }

    // ── Chats (shared by terminal, browser, API and `ptbk answer`) ─────────────

    /** Chats whose agent waits for the user. */
    public getDecisionPolicy(): DecisionPolicy {
        return decisionPolicyOf(this.settings?.values ?? {});
    }
    public async setDecisionPolicy(policy: DecisionPolicy): Promise<DecisionPolicy> {
        if (!validateDecisionPolicy(policy)) throw new PtbkError('Invalid autonomy policy: require 0 ≤ low ≤ high and at least two precedents.', {kind:'usage'});
        await this.updateSettings(Object.fromEntries(Object.entries(policy).map(([key, value]) => ['decisionAutonomy.' + key, value])), true, 'Update decision autonomy');
        return this.getDecisionPolicy();
    }
    /** Human-only edit through a trusted application or local control boundary. */
    public async mutateDecision(input: DecisionMutation, actor: DecisionActor): Promise<Decision> {
        return await this.decisions.mutate(input, actor);
    }

    private waitingChats(): ChatSummary[] {
        return this.chatSummaries.filter((chat) => chat.status === 'waiting-for-user' && chat.humanFacing);
    }

    /** Every chat summary (waiting first). */
    public async chatList(): Promise<ChatSummary[]> {
        await this.refreshChats();
        return this.chatSummaries;
    }

    /** A derived browser resource keeps the privacy of its originating report discussion. */
    public isReportDiscussion(name: string): boolean {
        return this.chatSummaries.some((chat) => chat.name === name && chat.links.includes(REPORT_REFERENCE));
    }

    /** One chat with its full messages. */
    public async chatGet(name: string): Promise<ChatDetail> {
        const detail = await chatDetail(this.chats, name);
        const pending = this.chatBatches.pending(detail.summary.name);
        const summary = pending ? { ...detail.summary, persistence: { state: pending.failure ? ('failed' as const) : ('pending' as const), since: pending.since, ...(pending.failure ? { failure: pending.failure } : {}) } } : detail.summary;
        const live = this.liveReplies.get(detail.summary.name);
        const recheck = this.chatRecheckViews().find((view) => nameKey(view.chat) === nameKey(detail.summary.name));
        const requests = await this.chatRequestViews(detail.summary.name);
        const voice = this.voiceCallsInstance?.view(detail.summary.name);
        return { ...detail, summary, tasks: (await this.chatActivitySnapshot([detail.summary])).get(detail.summary.name)?.tasks ?? [], ...(live ? { live } : {}), ...(recheck ? { recheck } : {}), ...(requests.length ? { requests } : {}), ...(voice ? { voice } : {}) };
    }

    /**
     * The recorded speech of one message for replay (inspection only: replaying never resends or dispatches anything).
     * `message` and `segment` are 1-based and 0-based positions; the bound asset must be a file inside the project.
     */
    public async chatAudio(name: string, message: number, segment: number): Promise<{ readonly file: string; readonly type: string }> {
        const detail = await chatDetail(this.chats, name);
        const audio = Number.isInteger(message) && Number.isInteger(segment) ? detail.messages[message - 1]?.audio?.[segment] : undefined;
        if (!audio) throw new PtbkError(`Message ${message} of {${detail.summary.name}} has no recording ${segment + 1}.`, { kind: 'not-found' });
        const file = await resolveMessageAudio(this.options.project.root, audio.path);
        const extension = audio.path.split('.').pop()?.toLowerCase() ?? '';
        const type = ({ wav: 'audio/wav', webm: 'audio/webm', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', flac: 'audio/flac' } as Record<string, string>)[extension] ?? 'application/octet-stream';
        return { file, type };
    }

    /** Outstanding human requests of one chat with their responsible agent and relevance checks (no check is triggered). */
    private async chatRequestViews(name: string): Promise<ChatRequestView[]> {
        const key = nameKey(name);
        const checks = this.attentionOwnerInstance?.views() ?? {};
        return (await this.chats.outstandingRequests().catch(() => []))
            .filter((request) => nameKey(request.chat) === key)
            .map((request) => ({ id: request.id, message: request.message, sender: request.sender, owner: request.owner, seen: Boolean(request.seenAt), ...(checks[request.id] ? { check: checks[request.id]! } : {}) }));
    }

    /** Failed chat replies waiting for their automatic recheck (shared by every client). */
    private chatRecheckViews(): ChatRecheckView[] {
        return [...this.chatRechecks.values()].filter((entry) => entry.timer || entry.schedule.aiToolId).map((entry) => ({ chat: entry.name, cause: entry.schedule.cause, nextAt: entry.schedule.nextAt, rounds: entry.schedule.rounds, ...(entry.schedule.aiToolId ? { aiToolId: entry.schedule.aiToolId } : {}), ...(entry.schedule.availability ? { availability: entry.schedule.availability } : {}) }));
    }

    /** Reads definitions, inventory and retained results once for every requested chat, including list views. */
    public async chatActivitySnapshot(summaries: readonly ChatSummary[] = this.chatSummaries, snapshot?: Awaited<ReturnType<Agenda['taskReadSnapshot']>>): Promise<ReadonlyMap<string, ChatActivity>> {
        const activities = new Map<string, ChatActivity>();
        if (!summaries.length) return activities;
        const [tasks, chats] = await Promise.all([snapshot ? Promise.resolve(snapshot) : this.taskReadSnapshot(true), this.chats.list()]);
        const active = new Map(this.activeViews().filter(view => view.kind !== 'chat').map(view => [nameKey(view.taskTitle), view]));
        const definitions = new Map(tasks.tasks.map(task => [task.key, task]));
        const results = new Map<string, ResultRecord>();
        for (const result of tasks.results) {
            const key = parseReferenceValue(result.taskRef)?.normalized ?? nameKey(result.taskName ?? result.title);
            if (!results.has(key) || Date.parse(results.get(key)!.endedAt) < Date.parse(result.endedAt)) results.set(key, result);
        }
        const wanted = new Map<string, Set<string>>();
        const names = new Map(summaries.map(summary => [nameKey(summary.name), summary.name]));
        for (const summary of summaries) for (const link of summary.links) {
            const key = parseReferenceValue(link)?.normalized; if (!key) continue;
            if (!wanted.has(key)) wanted.set(key, new Set()); wanted.get(key)!.add(summary.name);
        }
        const cards = new Map(summaries.map(summary => [summary.name, [] as ChatTaskCard[]]));
        for (const item of tasks.inventory) {
            const key = parseReferenceValue(item.ref)?.normalized ?? nameKey(item.title);
            const targets = new Set(wanted.get(key));
            const origin = names.get(nameKey(chatOriginOf(item.origin) ?? '')); if (origin) targets.add(origin);
            if (!targets.size) continue;
            const running = active.get(key); const result = results.get(key); const task = definitions.get(key);
            const state: ChatTaskCard['state'] = running ? running.phase === 'awaiting-user' ? 'waiting' : 'running'
                : ({ done: 'completed', cancelled: 'cancelled', retired: 'retired', 'awaiting-user': 'waiting', failed: 'failed', blocked: 'blocked', 'needs-recovery': 'blocked', incompatible: 'blocked' } as Readonly<Record<string, ChatTaskCard['state']>>)[item.readiness] ?? 'queued';
            const ended = ['completed', 'failed', 'cancelled', 'retired'].includes(state);
            const creation = / — (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(item.title)?.[1];
            const parsed = creation ? parseDateTime(creation, this.timeZone) : undefined;
            const receipts = item.source ? this.taskControlStore.receiptsOf(item.source).filter(isOutstandingReceipt).map(receiptLine) : [];
            const card: ChatTaskCard = { name: item.title, ref: item.ref, state, detail: running ? `${running.phase}${running.detail ? ` · ${running.detail}` : ''}` : state === 'completed' ? result?.summary : item.reason,
                agent: running?.agent.name ?? result?.agent ?? item.agent, commit: state === 'completed' ? result?.commit : undefined,
                reopened: task?.reopened ?? false, startedAt: running?.startedAt ?? result?.startedAt, endedAt: ended ? result?.endedAt : undefined,
                ...(parsed?.ok ? { createdAt: new Date(parsed.epochMs).toISOString() } : {}), ...(receipts.length ? { receipts } : {}) };
            for (const name of targets) cards.get(name)!.push(card);
        }
        const rechecks = new Map(this.chatRecheckViews().map(view => [nameKey(view.chat), view]));
        const stored = new Map(chats.map(chat => [chat.chat.key, chat.chat]));
        for (const summary of summaries) {
            const key = nameKey(summary.name); const chat = stored.get(key);
            const progressDigest = createHash('sha256').update(JSON.stringify(chat?.messages.filter(message => message.phase === 'progress').map(message => [message.at, message.text, message.steps]) ?? [])).digest('hex');
            activities.set(summary.name, { tasks: cards.get(summary.name)!, live: this.liveReplies.get(summary.name), recheck: rechecks.get(key), progressDigest });
        }
        return activities;
    }

    /** Brings forward an existing automatic recheck; repeated requests never start a second attempt. */
    public chatRetry(name: string): 'started' | 'running' | 'none' {
        const entry = this.chatRechecks.get(nameKey(name));
        if (!entry) return 'none';
        if (!entry.timer) return 'running';
        this.startChatRecheck(nameKey(name), 'asked to retry now');
        return 'started';
    }

    /** Agents the user may start a chat with (ordinary first; hidden/core and Expert behind More). */
    public chatAgents(): ChatAgentChoice[] {
        return chatAgentChoices(this.catalog);
    }

    /** Marks a chat as read by this viewer (local runtime state; never an answer and never committed). */
    public async chatRead(name: string): Promise<void> {
        await this.chats.markRead(name);
        await this.refreshChats();
    }

    /**
     * Marks the explicit User pings whose calling messages an active viewer displayed as seen: shared by every client
     * and durable across restarts, without answering, resolving or releasing the waiting work.
     */
    public async chatSeen(name: string, messages: readonly number[]): Promise<{ readonly seen: number }> {
        const seen = await this.chats.markSeen(name, messages);
        if (seen) await this.refreshChats();
        return { seen };
    }

    /** Unseen explicit User pings across chats, oldest first (bounded). */
    private chatPings(): ChatAttentionView[] {
        return this.chatSummaries
            .flatMap((chat) => (chat.pings ?? []).map((ping): ChatAttentionView => ({ ...ping, chat: chat.name, title: chat.title, links: chat.links })))
            .sort((a, b) => a.at.localeCompare(b.at));
    }

    /**
     * Starts a new user-led chat with one agent (its first message is committed), then lets the agent reply.
     *
     * The request key is shared with {@link Agenda.chatOpen} of the same new-chat view: when voice opened that chat
     * first (still without this text), the text becomes its first submitted message in the same Book; a retried
     * creation returns the chat already prepared, never a second name or a second copy of the message.
     */
    public async chatCreate(agent: string, text: string, options: { readonly name?: string; readonly requestKey?: string; readonly via?: string; readonly segments?: readonly ComposedSegment[] } = {}): Promise<ChatWrite> {
        const key = options.requestKey;
        const outcome = await this.chatCreation.run(async (): Promise<{ readonly written: ChatWrite; readonly fresh: boolean } | { readonly opened: string }> => {
            const previous = key ? this.createdChats.get(key) : undefined;
            const stored = previous ? await this.chats.find(previous) : undefined;
            if (stored && key && this.openedChats.delete(key)) return { opened: stored.chat.name };
            if (stored) return { written: stored, fresh: false };
            const written = await createUserChat(this.chats, this.catalog, agent, text, options);
            if (key) this.rememberCreated(key, written.chat.name);
            return { written, fresh: true };
        });
        // The chat was opened empty under this key (voice set up first): this text is its next submitted message.
        if ('opened' in outcome) return await this.chatSend(outcome.opened, text, { ...(options.via ? { via: options.via } : {}), ...(options.segments ? { segments: options.segments } : {}) });
        const { written, fresh } = outcome;
        if (!fresh) return written;
        this.log(`New chat {${written.chat.name}}${written.commit ? ` (${written.commit.slice(0, 8)})` : ''}.`);
        await this.chats.markRead(written.chat.name);
        await this.refreshChats();
        const addressed = 'addressed' in written ? (written.addressed as readonly string[]) : [];
        if (addressed.length) {
            await this.state.addChatAddress(written.chat.name, { upTo: written.chat.messages.length, agents: addressed });
            for (const reference of addressed) this.queueChatReply(written.chat.name, { agent: reference, followUp: true });
        } else this.queueChatReply(written.chat.name);
        return written;
    }

    /**
     * Opens a new user-led chat with one agent and no message yet (the App's new thread, or voice started before the
     * first message of a new chat view); a retried or concurrent opening with the same client request key returns the
     * chat already opened or created. Nothing is dispatched: only a submitted message or accepted utterance is.
     */
    public async chatOpen(agent: string, options: { readonly title?: string; readonly requestKey?: string } = {}): Promise<{ readonly name: string }> {
        const key = options.requestKey;
        const outcome = await this.chatCreation.run(async () => {
            const previous = key ? this.createdChats.get(key) : undefined;
            if (previous && (await this.chats.find(previous))) return { name: previous, fresh: false };
            const written = await openUserChat(this.chats, this.catalog, agent, options.title, this.settings.projectLanguage);
            if (key) {
                this.rememberCreated(key, written.chat.name);
                this.openedChats.add(key);
            }
            this.log(`New chat {${written.chat.name}}${written.commit ? ` (${written.commit.slice(0, 8)})` : ''}.`);
            return { name: written.chat.name, fresh: true };
        });
        if (outcome.fresh) {
            await this.chats.markRead(outcome.name);
            await this.refreshChats();
        }
        return { name: outcome.name };
    }

    /** Remembers the chat a client request key created (bounded; the oldest keys are forgotten first). */
    private rememberCreated(key: string, name: string): void {
        this.createdChats.set(key, name);
        if (this.createdChats.size > 500) {
            const oldest = this.createdChats.keys().next().value!;
            this.createdChats.delete(oldest);
            this.openedChats.delete(oldest);
        }
    }

    /**
     * Invites an agent into a chat and asks it to reply: the same operation as a `+@Name` address, for an invitation
     * expressed in natural language. An existing member is addressed without another join.
     */
    public async chatInvite(name: string, agent: string): Promise<{ readonly agent: string; readonly joined: boolean }> {
        const stored = await this.chats.find(name);
        if (!stored) throw new PtbkError(`No chat named "${name}".`, { kind: 'not-found' });
        if (!isHumanFacing(stored.chat)) throw new PtbkError('Agent↔agent consultation chats are task records; nobody can be invited into them.', { kind: 'usage' });
        const { addressed, joining } = await resolveChatInvitations(this.catalog, stored.chat, [toReference(agent)]);
        const reference = addressed[0]!;
        if (joining.length) await this.chats.annotate(stored.chat.name, { members: joining });
        await this.state.addChatAddress(stored.chat.name, { upTo: stored.chat.messages.length, agents: [reference] });
        this.log(`${reference} was invited into {${stored.chat.name}}.`);
        await this.refreshChats();
        this.queueChatReply(stored.chat.name, { agent: reference, followUp: true });
        return { agent: reference, joined: joining.length > 0 };
    }

    /**
     * Appends the user's message to a chat (one commit). A valid answer lets the waiting task resume; any other
     * message is a conversation turn the chat's agent replies to.
     */
    public async chatSend(name: string, text: string, options: { readonly expected?: number; readonly via?: string; readonly segments?: readonly ComposedSegment[]; readonly decisionActor?: DecisionActor } = {}): Promise<ChatWrite> {
        const decisionCommand = /^\/decision\s+\{([^{}]+)\}\s+([\s\S]+)$/.exec(text.trim());
        const candidates = options.decisionActor ? (await this.decisions.list()).filter(item => item.status === 'pending' && item.chats.some(chat => nameKey(chat) === nameKey(name))) : [];
        const choiceText = decisionCommand?.[2]?.trim() ?? text.trim().replace(/^(?:I choose|I select|Volím|Vybírám)\s+/iu, '').replace(/[.!]$/, '').trim();
        const matches = candidates.flatMap<{item: Decision; choices?: string[]; answer?: string}>(item => {
            if (decisionCommand && nameKey(item.name) !== nameKey(decisionCommand[1]!)) return [];
            const keys = choiceText.split(',').map(key => key.trim());
            const choices = keys.map(key => item.options.filter(option => option.key.toLowerCase() === key.toLowerCase() || option.label.toLowerCase() === key.toLowerCase()));
            return choices.every(matches => matches.length === 1) && (item.multiple || choices.length === 1)
                ? [{item, choices: choices.map(matches => matches[0]!.key), answer: undefined}]
                : decisionCommand ? [{item, choices: undefined, answer: choiceText}] : [];
        });
        if (decisionCommand && matches.length !== 1) throw new PtbkError('A unique pending decision linked to this chat is required.', {kind:'usage'});
        const { written, needsReply, replyAgent, replyAgents, waitingTask, answered } = await appendUserMessage(this.chats, this.state, name, text, { expected: options.expected, segments: options.segments, catalog: this.catalog });
        if (options.decisionActor && matches.length === 1 && (decisionCommand || /^(?:I choose|I select|Volím|Vybírám)\s+/iu.test(text.trim()) || (candidates.length === 1 && matches[0]!.item.options.some(option => option.label.toLowerCase() === choiceText.toLowerCase() && option.label.length >= 8)))) {
            const {item, choices, answer} = matches[0]!;
            await this.mutateDecision({name:item.name,revision:item.revision,kind:'answer',choices,answer,future:true,chat:written.chat.name}, {...options.decisionActor,via:'chat'}).catch(error => this.log('Chat saved, decision not applied: ' + String(error), 'warning'));
        }
        this.log(`Message in {${written.chat.name}}${options.via ? ` via ${options.via}` : ''}${answered && waitingTask ? ` answers ${questionAuthor(waitingTask)}'s question of "${waitingTask.taskTitle}"` : ''}${written.commit ? ` (${written.commit.slice(0, 8)})` : ''}.`);
        await this.refreshChats();
        // Typed input during native voice is already supplied to that session by refreshChats. Answering it
        // again with the ordinary text harness creates an extra chat message (timing-dependent on CI and locally).
        const voiceHandled = this.voiceCallsInstance ? (await this.voiceCallsInstance.nativelyAccepted(written.chat.name)) >= written.chat.messages.length : false;
        const voiceAgent = voiceHandled ? this.voiceCallsInstance?.view(written.chat.name)?.agent : undefined;
        if (replyAgents.length) {
            for (const agent of replyAgents) {
                if (voiceAgent && normalizeAgentName(agent.replace(/[@{}]/g, '')) === normalizeAgentName(voiceAgent)) {
                    // The speaking agent received it as context; do not replay its address after a restart.
                    await this.state.settleChatAddress(written.chat.name, agent);
                } else this.queueChatReply(written.chat.name, { agent, followUp: true });
            }
        } else if (needsReply && !voiceHandled) this.queueChatReply(written.chat.name, replyAgent ? { agent: replyAgent } : {});
        this.wake();
        return written;
    }

    /**
     * The shared context of conversation work (written chat replies and voice calls): the same tools, task control and
     * authority in both.
     */
    private conversationContext(): ConversationContext {
        return {
            project: this.options.project,
            settings: this.settings,
            catalog: this.catalog,
            pool: this.pool,
            chats: this.chats,
            env: this.options.env,
            signal: this.ownedWork.signal,
            sessions: this.sessions,
            taskControl: {
                status: async (query) => await this.taskStatus(query),
                change: async (input) => await this.taskControl(input),
                notify: async (input) => await this.taskNotify(input),
            },
            createTask: async (input) => await this.createChatTask(input),
            decisionTool: (agent, chat) => this.decisions.tool({ agent, chat }, () => undefined),
            inviteAgent: async (input) => await this.chatInvite(input.chat, input.agent),
            scheduleLearning: async (input) => await this.scheduleChatLearning(input),
            establishedExecution: async (chat) => [...(await this.state.readActiveRecords()), ...(await this.state.readParked())].find((record) => record.waitingChat === chat || record.recoveryChat === chat)?.routing,
            onActivity: (text) => this.log(text),
        };
    }

    // ── Realtime voice (one call controller; the media surface belongs to the controlling client) ─────────

    /** Live voice calls of this engine. */
    private voiceCallsInstance?: VoiceCalls;

    /** The engine's voice calls (created on first use). */
    private get voiceCalls(): VoiceCalls {
        if (!this.voiceCallsInstance) {
            this.voiceCallsInstance = new VoiceCalls({
                conversation: () => this.conversationContext(),
                onChange: () => this.touch(),
                log: (text) => this.log(text),
                stateDirectory: this.options.project.runtime.state,
            });
        }
        return this.voiceCallsInstance;
    }

    /** Voice availability of a chat across every registered harness instance (never opens a paid call). */
    public async voiceAvailability(name: string): Promise<VoiceAvailabilityReport> {
        return await this.voiceCalls.availability(name, { fresh: true });
    }

    /**
     * Starts realtime voice in an existing chat for its controlling client (allowed during Pause like text chat; task
     * work stays paused). Returns the call and the scoped grant of its one media surface: the terminal serves that
     * surface from its own temporary server, the desktop app embeds it in the chat.
     */
    public async voiceStart(name: string, controller?: string): Promise<{ readonly call: VoiceCallView; readonly grant: string }> {
        if (this.stopRequested) throw new PtbkError('The engine is stopping; voice cannot start now.', { kind: 'conflict', effect: 'Text chat keeps working.' });
        await this.pool.refresh();
        const started = await this.voiceCalls.start(name, controller);
        this.touch();
        return started;
    }

    /** What the media surface of a call reports (attachment, messages and recorded audio, in order). */
    public voiceMedia(name: string, grant: string, input: VoiceMediaInput): VoiceCallView {
        return this.voiceCalls.media(name, grant, input);
    }

    /** Events for a call's media surface (bounded long poll). */
    public async voiceMediaEvents(name: string, grant: string, after: number, waitMs: number): Promise<{ readonly events: ReadonlyArray<{ readonly seq: number; readonly event: Readonly<Record<string, unknown>> }>; readonly over: boolean }> {
        return await this.voiceCalls.mediaEvents(name, grant, after, waitMs);
    }

    /** Ends or mutes the chat's live voice call. */
    public async voiceControl(name: string, action: 'end' | 'mute-mic' | 'unmute-mic' | 'mute-output' | 'unmute-output'): Promise<VoiceCallView> {
        const view = await this.voiceCalls.control(name, action);
        this.touch();
        return view;
    }

    /** Renews the controlling terminal's lease of the chat's call (a lost terminal ends it in bounded time). */
    public voiceHeartbeat(name: string): VoiceCallView | undefined {
        return this.voiceCalls.heartbeat(name);
    }

    /** Chats created per client request key (retries return the same chat). */
    private readonly createdChats = new Map<string, string>();

    /** Request keys whose chat was opened without its first text yet (a later creation with the key sends into it). */
    private readonly openedChats = new Set<string>();

    /** Serializes chat creation so a retried request cannot race its original. */
    private readonly chatCreation = new Mutex();

    /** Replies being written now, by chat name (live progress shared with every client). */
    private readonly liveReplies = new Map<string, LiveReply>();

    /** Per-chat order of turns: one chat answers its messages in order, different chats progress concurrently. */
    private readonly chatTurns = new Map<string, Mutex>();

    /**
     * Runs the chat agent's reply as one unit (read-only; tasks only through ordinary authoring). Different chats reply
     * concurrently, without a shared work-count limit. User messages that arrive during a reply get one follow-up turn at
     * the next safe point.
     */
    private queueChatReply(name: string, options: { readonly followUp?: boolean; readonly agent?: string } = {}): void {
        if (this.options.chatReplies === false) return;
        const key = nameKey(name);
        let lock = this.chatTurns.get(key);
        if (!lock) this.chatTurns.set(key, (lock = new Mutex()));
        void lock
            .run(async () => {
                if (this.stopRequested) return;
                this.touch();
                // A running self-update replaces the loaded code: the reply starts after it (or in the replacement).
                do {
                    await this.untilMaintenanceEnds();
                    if (this.stopRequested) return;
                } while (this.maintenance || this.readyMaintenanceWindow || this.updater.sharedWindowActive);
                const unit = this.registerUnit({ id: `chat:${key}:${shortId(6)}`, kind: 'chat', label: name });
                let turn: Awaited<ReturnType<typeof replyInChat>> | undefined;
                let failure: string | undefined;
                try {
                    // A person controlling this agent's session in this chat holds its automatic input back.
                    const controlled = this.sessions.view().open.find((session) => session.lease && session.work.kind === 'chat' && session.work.chat === name && (!options.agent || normalizeAgentName(session.agent) === normalizeAgentName(options.agent.replace(/[@{}]/g, ''))));
                    if (controlled) await this.sessions.untilAutomaticInput(controlled.key, `Reply in {${name}}`, this.ownedWork.signal);
                    turn = await replyInChat(
                        {
                            ...this.conversationContext(),
                            onLive: (chat, live) => {
                                if (live) this.liveReplies.set(chat, live);
                                else this.liveReplies.delete(chat);
                                this.touch();
                            },
                            onHarnessUse: (use) => this.recordUse(unit, use),
                        },
                        name,
                        options,
                    );
                    failure = turn.error;
                } catch (error) {
                    // A chat that no longer exists (or is no conversation) has no reply to owe.
                    if (error instanceof PtbkError && (error.details.kind === 'not-found' || error.details.kind === 'usage')) throw error;
                    failure = errorMessage(error);
                } finally {
                    for (const chat of this.liveReplies.keys()) if (nameKey(chat) === key) this.liveReplies.delete(chat);
                    this.finishUnit(unit);
                }
                this.chatBatches.turnSettled();
                if (failure) await this.chatReplyFailed(name, failure, options.agent, turn?.availability);
                else await this.clearChatRecheck(name);
                if (turn?.reply) {
                    const notes = [
                        ...(turn.consultations?.length ? [`consulted in ${turn.consultations.map((consultation) => `{${consultation}}`).join(', ')}`] : []),
                        ...(turn.createdTasks.length ? [`created ${turn.createdTasks.map((task) => `{${task}}`).join(', ')}`] : []),
                    ];
                    this.log(`Reply in {${turn.reply.chat.name}}${notes.length ? ` (${notes.join('; ')})` : ''}.`);
                    // Messages written while the agent was replying are answered next, in order (never dropped); a message
                    // addressed to other agents is theirs to answer.
                    const covered = (await this.state.readChatAddresses())[turn.reply.chat.name]?.upTo ?? 0;
                    const later = turn.seen !== undefined ? turn.reply.chat.messages.slice(Math.max(turn.seen, covered)).filter((message) => message.senderKey === 'user') : [];
                    if (options.agent) await this.state.settleChatAddress(turn.reply.chat.name, options.agent);
                    if (later.length) this.queueChatReply(name, { followUp: true, agent: options.agent });
                }
                await this.refreshChats();
            })
            .catch((error: unknown) => this.log(`The reply in {${name}} failed: ${errorMessage(error)}`, 'warning'));
    }

    /**
     * The current round of one supervisor-loop wait under the shared progressive-waiting policy: a due (or first)
     * round schedules the next growing interval; an early wake-up keeps the scheduled time; changed conditions restart
     * a short interval. Returns the remaining wait and the next recheck time.
     */
    private loopWait(key: string, policy: WaitingPolicy, outcome: { readonly cause: string; readonly conditions: string }): { readonly waitMs: number; readonly nextAt: string } {
        const now = Date.now();
        let schedule = this.loopWaits.get(key);
        if (schedule && schedule.conditions !== outcome.conditions) schedule = undefined;
        if (!schedule || Date.parse(schedule.nextAt) <= now) {
            schedule = nextProgressiveWait(schedule, outcome, policy, now);
            this.loopWaits.set(key, schedule);
        }
        return { waitMs: Math.max(1_000, Date.parse(schedule.nextAt) - now), nextAt: schedule.nextAt };
    }

    /**
     * Fingerprint of what a chat reply or brief recheck depends on: the tools (a new or repaired tool brings it forward).
     */
    private toolConditions(): string {
        const tools = this.tools.items.map((item) => `${item.name}:${item.isEnabled ? item.state : 'disabled'}`).sort();
        return createHash('sha256').update(JSON.stringify({ tools })).digest('hex').slice(0, 16);
    }

    /**
     * A chat reply failed: while the user's message still waits for it, a cause-aware automatic recheck is scheduled
     * (exponential backoff with spreading, capped; the longest wait for an equivalent failure under unchanged tools)
     * and persisted across restarts. Nobody is asked to retry; writing again or a tool change brings it forward.
     */
    private async chatReplyFailed(name: string, cause: string, agent?: string, availability?: HarnessAvailability): Promise<void> {
        // A turn interrupted by stopping is replied to after the restart.
        if (this.stopRequested || this.ownedWork.signal.aborted) return;
        const stored = await this.chats.find(name).catch(() => undefined);
        const owed = stored && agent ? (await this.state.readChatAddresses())[stored.chat.name]?.agents.includes(agent) : false;
        if (!stored || (!awaitsReply(stored.chat) && !owed) || stored.chat.status === 'resolved') {
            this.log(`No reply in {${name}}: ${cause}`, 'warning');
            await this.clearChatRecheck(name);
            return;
        }
        const now = Date.now();
        const blockedAiTool = availability ? undefined : this.aiToolNeedingSignIn(cause);
        const reportedReset = availability?.recheckAt ? Date.parse(availability.recheckAt) : NaN;
        const schedule: ChatReplyRecheck = {
            ...nextRecheck(this.chatRechecks.get(nameKey(name))?.schedule, { cause, conditions: this.toolConditions() }, withInitialDelay(WAITING_POLICIES.chatReply, Number(this.options.env.PTBK_CHAT_REPLY_RECHECK_MS) || undefined), now),
            ...(availability ? { availability } : {}),
            ...(Number.isFinite(reportedReset) && reportedReset > now ? { nextAt: new Date(Math.min(reportedReset, now + 7 * 86_400_000)).toISOString() } : {}),
            ...(agent ? { agent } : {}),
            ...(owed ? { followUp: true } : {}),
            ...(blockedAiTool ? { aiToolId: blockedAiTool } : {}),
        };
        const { rounds, equivalent } = schedule;
        this.armChatRecheck(stored.chat.name, schedule);
        await this.saveChatRechecks();
        this.log(
            schedule.aiToolId ? `No reply in {${stored.chat.name}} (${cause}). Sign in again in Settings > Harnesses (AI tools in older App versions); the waiting reply resumes after verification, without periodic retries.`
                : `No reply in {${stored.chat.name}} (${cause}). Nobody needs to retry it: automatic recheck ${rounds} is due ${formatShortTime(Date.parse(schedule.nextAt), now, this.timeZone)}${equivalent ? ' (the same failure repeated, so it waits longer)' : ''}, sooner when tools change or you write again.`,
            'warning',
        );
    }

    /** Keeps a chat reply recheck and arms its timer (chats reply during pause, so it never waits for the agenda loop). */
    private armChatRecheck(name: string, schedule: ChatReplyRecheck): void {
        const key = nameKey(name);
        clearTimeout(this.chatRechecks.get(key)?.timer);
        const reason = `scheduled after ${schedule.rounds === 1 ? 'the failure' : `${schedule.rounds} failed replies`}`;
        const timer = schedule.aiToolId ? undefined : setTimeout(() => this.startChatRecheck(key, reason), Math.max(0, Date.parse(schedule.nextAt) - Date.now()));
        timer?.unref?.();
        this.chatRechecks.set(key, { name, schedule, timer });
        this.touch();
    }

    /** Starts a due (or brought-forward) chat reply recheck: the agent replies to the still unanswered message again. */
    private startChatRecheck(key: string, reason: string): void {
        const entry = this.chatRechecks.get(key);
        if (!entry?.timer || entry.schedule.aiToolId) return;
        clearTimeout(entry.timer);
        entry.timer = undefined;
        this.touch();
        if (this.stopRequested) return;
        this.log(`Automatic recheck ${entry.schedule.rounds} of the reply in {${entry.name}} (${reason}).`);
        this.queueChatReply(entry.name, { ...(entry.schedule.agent ? { agent: entry.schedule.agent } : {}), ...(entry.schedule.followUp ? { followUp: true } : {}) });
    }

    /** Changed tools bring waiting chat reply rechecks forward (never sooner than the minimum spacing after scheduling). */
    private reviewChatRechecks(): void {
        if (!this.chatRechecks.size) return;
        const conditions = this.toolConditions();
        const spacing = Math.min(RECOVERY_MIN_SPACING_MS, Number(this.options.env.PTBK_CHAT_REPLY_RECHECK_MS) || CHAT_REPLY_RECHECK_MS);
        for (const [key, entry] of this.chatRechecks) {
            if (!entry.schedule.aiToolId && entry.timer && entry.schedule.conditions !== conditions && Date.now() - Date.parse(entry.schedule.scheduledAt) >= spacing) this.startChatRecheck(key, 'its tools changed');
        }
    }

    /** Forgets a chat's reply recheck once its reply exists (or no reply is owed anymore). */
    private async clearChatRecheck(name: string): Promise<void> {
        const entry = this.chatRechecks.get(nameKey(name));
        if (!entry) return;
        clearTimeout(entry.timer);
        this.chatRechecks.delete(nameKey(name));
        await this.saveChatRechecks();
        this.touch();
    }

    /** Persists the chat reply rechecks (their rounds and next times survive restarts). */
    private async saveChatRechecks(): Promise<void> {
        await this.state.writeChatRechecks(Object.fromEntries([...this.chatRechecks.values()].map((entry) => [entry.name, entry.schedule]))).catch((error: unknown) => this.logOnce(`Chat reply rechecks could not be saved: ${errorMessage(error)}`, 'warning'));
    }

    /**
     * Creates an ordinary task requested in a chat: its own authoring commit (flushed before it can be dispatched) with
     * `TASK ORIGIN Chat {chat}` and a LINK back, and the chat links the task's final name. It returns at once; the task
     * runs later under the ordinary rules (and waits during pause).
     */
    private async createChatTask(input: ChatTaskInput): Promise<string> {
        if (!input.title) throw new PtbkError('A task needs a name.', { kind: 'usage' });
        const title = generatedName(input.title, { taken: await this.takenNames(), timeZone: this.timeZone });
        const commitments = chatTaskCommitments(input);
        const path = await newTaskPath(this.tasksDirectory, input.title, Date.now(), this.timeZone);
        // The final name (rechecked at publication) is what the chat reports and links.
        const published = await this.addTaskFile(path, renderTaskBook({ title, description: input.description || undefined, commitments }), `Add task - ${title}`, this.commitMode, [title]);
        const name = published.names[0] ?? title;
        await this.chats.annotate(input.chat, { links: [formatAgentReference(name)] }, { trailers: { 'Task-Name': name } }).catch((error: unknown) => this.log(`{${name}} could not be linked from {${input.chat}}: ${errorMessage(error)}`, 'warning'));
        return name;
    }

    /**
     * Publishes a technical prerequisite an executing task discovered as an ordinary task of its own (committed at once,
     * never part of the waiting task's result), linked to that task as its parent and inheriting its priority.
     */
    private async createPrerequisiteTask(input: PrerequisiteInput): Promise<string> {
        const title = generatedName(input.title, { taken: await this.takenNames(), timeZone: this.timeZone });
        const parent = formatAgentReference(input.parent);
        const commitments: string[] = [];
        if (input.agent) commitments.push(`TASK AGENT ${toReference(input.agent)}`);
        if (input.priority) commitments.push(`TASK PRIORITY ${input.priority}`);
        commitments.push(`TASK PURPOSE ${input.purpose.toUpperCase()}`, `TASK PARENT ${parent}`, `TASK ORIGIN prerequisite of ${parent}`);
        const path = await newTaskPath(this.tasksDirectory, input.title, Date.now(), this.timeZone);
        const published = await this.addTaskFile(path, renderTaskBook({ title, description: input.goal, commitments }), `Add task - ${title}`, this.commitMode, [title]);
        return published.names[0] ?? title;
    }

    /** Schedules one Teacher task for a chat correction, unless equivalent teaching work is still unresolved. */
    private async scheduleChatLearning(input: { readonly chat: string; readonly agent: string; readonly note: string }): Promise<string | undefined> {
        const learner = await this.catalog.resolve(formatAgentReference(input.agent));
        if (learner.kind !== 'agent' || !learningPolicyOf(learner.definition.document).open) return undefined;
        const chatKey = nameKey(input.chat);
        const pending = (await this.readQueue()).tasks.find((task) => !['done', 'failed', 'cancelled', 'retired'].includes(task.status) && workKindOf(task) === 'learning' && parseReferenceValue(originTarget(task) ?? '')?.normalized === chatKey);
        if (pending) return undefined;
        const created = await createChatLearningTask({ tasksDirectory: this.tasksDirectory, chat: input.chat, agent: learner.definition.name, agentPath: learner.definition.relativePath, note: input.note, language: this.settings.projectLanguage, timeZone: this.timeZone, taken: await this.takenNames() });
        if (this.commitMode) await this.commitAuthoring([created.path], `Add task - ${created.name}`, { 'Task-Name': created.name, 'Chat-Name': input.chat });
        else await this.state.addOwnedUncommitted({ [toProjectRelative(this.options.project.root, created.path)]: null });
        this.log(`Scheduled {${created.name}} for Teacher from the chat {${input.chat}}.`);
        this.wake();
        return created.name;
    }

    /**
     * Changes settings: temporary by default, saved to ptbk.json (and committed) when requested.
     */
    public async updateSettings(changes: Readonly<Record<string, unknown>>, save: boolean, summary = 'Update project configuration'): Promise<{ applied: string[]; saved: boolean; commit?: string; restartRequired: string[] }> {
        const applied: string[] = [];
        const restartRequired: string[] = [];
        for (const [key, value] of Object.entries(changes)) {
            const spec = SETTING_SPECS.find((candidate) => candidate.key === key);
            if (!spec) throw new PtbkError(`Unknown setting ${key}.`, { kind: 'usage' });
            this.runtimeOverrides[key] = value;
            applied.push(key);
            if (spec.application === 'restart') restartRequired.push(key);
        }
        let commit: string | undefined;
        if (save) {
            const changed = await updateProjectConfig(this.options.project, { settings: changes });
            if (changed && this.commitMode) commit = await this.commitAuthoring([this.options.project.configPath], summary);
            for (const key of applied) delete this.runtimeOverrides[key];
        }
        await this.refreshContext();
        this.log(`Settings ${save ? 'saved' : 'changed for this process'}: ${applied.join(', ')}${restartRequired.length ? ` (restart required: ${restartRequired.join(', ')})` : ''}`);
        this.wake();
        return { applied, saved: save, commit, restartRequired };
    }

    /**
     * Writes and commits an authored task file at a safe boundary (never folded into the active task).
     */
    public async addTaskFile(path: string, content: string, summary: string, commit: boolean = this.commitMode, taskNames: readonly string[] = []): Promise<{ path: string; commit?: string; names: string[] }> {
        return await this.publication.run(async () => {
            let absolute = await confinePath(this.options.project.root, path);
            // Recheck at publication: the name (and path) may have been taken since the writer prepared it.
            let text = content;
            let names = [...taskNames];
            const document = parseBook(content);
            if (document.kind === 'task' && document.name) {
                const taken = await this.freshTakenNames();
                if (taken.has(nameKey(document.name))) {
                    const final = distinctName(document.name, taken);
                    const lines = [...document.lines];
                    lines[document.headerLine] = renderDeclaration('task', final);
                    text = `${lines.join(document.newline)}`;
                    names = names.map((name) => (nameKey(name) === nameKey(document.name) ? final : name));
                    summary = summary.split(document.name).join(final);
                }
            }
            for (let attempt = 2; await pathExists(absolute); attempt++) absolute = absolute.replace(/(-\d+)?\.(book|md)$/i, `-${attempt}.$2`);
            this.authoredPaths.add(absolute);
            await ensureDirectory(dirname(absolute));
            await writeFile(absolute, text, { flag: 'wx' });
            let sha: string | undefined;
            if (commit) {
                sha = await this.commitAuthoring([absolute], summary, { 'Task-Name': names });
                // Committed sources are clean again; later edits (e.g. Router routing) belong to the work that makes them.
                this.authoredPaths.delete(absolute);
            } else await this.state.addOwnedUncommitted({ [toProjectRelative(this.options.project.root, absolute)]: null });
            this.log(`Added ${toProjectRelative(this.options.project.root, absolute)}${sha ? ` (${sha.slice(0, 8)})` : ' (uncommitted)'}`);
            this.wake();
            return { path: absolute, commit: sha, names };
        });
    }

    /** Serializes publication of new task/chat Books so two writers never publish the same normalized name. */
    private readonly publication = new Mutex();

    /** Normalized names of every Book and queued task right now (fresh, for checks at publication). */
    private async freshTakenNames(): Promise<Set<string>> {
        const index = await BookIndex.load(this.options.project.root, { agents: setting<string>(this.settings, 'paths.agents'), tasks: setting<string>(this.settings, 'paths.tasks') });
        const names = index.names();
        for (const task of (await this.readQueue()).tasks) names.add(task.key);
        return names;
    }

    /** Commits authored paths under the Git lock (with name trailers such as `Task-Name`/`Chat-Name`). */
    private async commitAuthoring(paths: readonly string[], summary: string, trailers: Readonly<Record<string, string | readonly string[] | undefined>> = {}, agentName?: string): Promise<string | undefined> {
        if (!this.repositoryRoot) throw new PtbkError('The project is not in a Git working tree.', { kind: 'setup', next: ['Run `ptbk init`.'] });
        // A no-op has nothing to commit and triggers no remote work (also during Pause, where commits are the boundary).
        if (this.sync.view() && !(await anyPathChanged(this.options.project.root, this.repositoryRoot, paths))) return undefined;
        // Opt-in synchronization attempts around the operation's own commit (fetch before, publish after).
        await this.sync.request('pre-commit');
        const outcome = await this.gitMutex.run(() =>
            commitPaths({
                projectRoot: this.options.project.root,
                repositoryRoot: this.repositoryRoot!,
                paths,
                subject: summary,
                trailers,
                agentName,
                temporaryDirectory: this.options.project.runtime.temporary,
                env: this.options.env,
            }),
        );
        if (outcome.committed) void this.sync.request('post-commit');
        return outcome.committed ? outcome.sha : undefined;
    }

    /**
     * Persists one saved external-action record in its own scoped audit commit with the task's provenance, independently
     * of trace inclusion and of the task's later success (never absorbing other work). In an explicit no-commit workflow
     * it stays saved and visibly uncommitted. Until committed it is engine-authored, never attributed to a task.
     */
    private async persistActionRecord(record: { readonly path: string; readonly paths?: readonly string[]; readonly count?: number; readonly subject: { readonly agent: string; readonly taskName: string }; readonly operation: string; readonly service: string }): Promise<'committed' | 'uncommitted'> {
        const paths = record.paths ?? [record.path];
        for (const path of paths) this.authoredPaths.add(path);
        if (!this.repositoryRoot || !this.settings || !this.commitMode) {
            await this.state.addOwnedUncommitted(Object.fromEntries(paths.map((path) => [toProjectRelative(this.options.project.root, path), null])));
            return 'uncommitted';
        }
        // One bulk operation's records share a commit that says how many it covers.
        const count = record.count ?? 1;
        await this.commitAuthoring(paths, agentSubject(record.subject.agent || undefined, `Action - ${record.operation} · ${record.service}${count > 1 ? ` (${count} records)` : ''}`, 'action.audit'), { 'Task-Name': record.subject.taskName || undefined, 'PTBK-Agent': record.subject.agent || undefined }, record.subject.agent || undefined);
        for (const path of paths) this.authoredPaths.delete(path);
        return 'committed';
    }

    /** Policy-eligible trace files of a task (by its source file) for a task-related commit (never ignored evidence). */
    private async traceFiles(sourcePath: string): Promise<string[]> {
        if (!this.commitMode || !setting<boolean>(this.settings, 'traces.isCommitted')) return [];
        return await stageableFiles(this.options.project.root, traceDirectoryOf(sourcePath));
    }

    /** Updates the App connection view (owned by the service). */
    public setAppConnection(app: AppConnectionView): void {
        this.app = app;
        this.touch();
    }

    /** Updates the keep-awake view (owned by the service, which holds the OS requests). */
    public setKeepAwake(view: KeepAwakeView): void {
        this.keepAwake = view;
        this.touch();
    }

    /** Whether task or chat work is active now (keep-awake reports the last work time from it). */
    public get workActive(): boolean {
        return this.units.size > 0;
    }

    /** End of the newest durable task result (ISO), when any. */
    public get lastResultAt(): string | undefined {
        return this.recentResults[0]?.endedAt;
    }

    /** Whether a restart (manual or update) is pending or under way. */
    public get restarting(): boolean {
        return this.shutdown === 'restart' || this.intent === 'restart';
    }

    /** Updates the local API state of local clients (owned by the service). */
    public setLocalApi(localApi: LocalApiView): void {
        this.localApi = localApi;
        this.touch();
    }

    /** Wakes an idle wait to reevaluate sources/time. */
    public wake(): void {
        this.wakePending = true;
        this.waiter?.resolve('woken');
    }

    /** A state change during evaluation must survive until the next wait is registered. */
    private wakePending = false;

    /** Adds an activity line (also used by the service for connection events). */
    public log(text: string, level: ActivityView['level'] = 'info'): void {
        this.activity.push({ at: new Date().toISOString(), text, level });
        if (this.activity.length > MAX_ACTIVITY) this.activity.splice(0, this.activity.length - MAX_ACTIVITY);
        this.options.onEvent?.(text, level);
        this.touch();
    }

    // ── Units of concurrent work ─────────────────────────────────────────────

    /** Registers an active unit. */
    private registerUnit(input: { readonly id: string; readonly kind: WorkUnit['kind']; readonly label: string; readonly key?: string; readonly agentKey?: string; readonly discoveryAgent?: string }): WorkUnit {
        const unit: WorkUnit = { ...input, startedAt: Date.now(), owner: input.id, interrupt: new AbortController(), uses: new Map(), blockedFiles: new Set() };
        this.units.set(unit.id, unit);
        if (unit.key) this.claimedKeys.add(unit.key);
        this.touch();
        return unit;
    }

    /**
     * Ends a unit: releases the files of its last run unless that run is still recorded (failed,
     * waiting for a retry, or checkpointed with changes), and lets pause/stop settle.
     */
    private finishUnit(unit: WorkUnit): void {
        if (!this.units.delete(unit.id)) return;
        if (unit.key) this.claimedKeys.delete(unit.key);
        void this.releaseUnlessRecorded(unit.owner).finally(() => this.touch());
        for (const listener of [...this.unitListeners]) listener();
        this.settle();
        this.wake();
        this.touch();
    }

    /** Releases a run's files unless an active or checkpointed record still owns them. */
    private async releaseUnlessRecorded(runId: string): Promise<void> {
        const recorded = [...(await this.state.readActiveRecords()), ...(await this.state.readParked())].find((record) => record.runId === runId);
        if (!recorded) this.ownership.release(runId);
        else this.ownership.release(runId, this.ownership.owned(runId).filter((path) => !(recorded.ownedFiles ?? []).includes(path)));
    }

    /**
     * Runs background work as one unit, without waiting for it.
     */
    private launch(input: { readonly label: string; readonly key?: string; readonly agentKey?: string; readonly discoveryAgent?: string }, work: (unit: WorkUnit) => Promise<void>): boolean {
        if (this.maintenance || this.readyMaintenanceWindow || this.updater.sharedWindowActive) return false;
        const unit = this.registerUnit({ id: shortId(10), kind: 'task', ...input });
        void (async () => {
            try {
                await work(unit);
            } catch (error) {
                await this.reportError('execution', error, input.label);
            } finally {
                this.finishUnit(unit);
            }
        })();
        return true;
    }

    /** Whether a live unit executes this run now. */
    private runIsLive(runId: string): boolean {
        for (const unit of this.units.values()) if (unit.owner === runId) return true;
        return false;
    }

    /** Waits until some active unit finishes (settling towards a stop). */
    private async untilUnitFinishes(): Promise<void> {
        if (!this.units.size) return;
        await new Promise<void>((resolvePromise) => {
            const done = (): void => {
                this.unitListeners.delete(done);
                resolvePromise();
            };
            this.unitListeners.add(done);
        });
    }

    /**
     * A pacing/backoff wait inside one unit (skippable; ends early on stop). The unit stays active: the wait is part
     * of its ordinary bounded execution.
     */
    private async unitWait(unit: WorkUnit, ms: number, view: Omit<WaitView, 'until'>): Promise<'elapsed' | 'skipped' | 'cancelled'> {
        if (this.stopRequested) return 'cancelled';
        unit.wait = { ...view, until: new Date(Date.now() + ms).toISOString() };
        this.touch();
        const reason = await new Promise<'elapsed' | 'skipped' | 'cancelled' | 'woken'>((resolvePromise) => {
            const timer = setTimeout(() => done('elapsed'), Math.max(0, Math.min(ms, 2_147_000_000)));
            const done = (result: 'elapsed' | 'skipped' | 'cancelled' | 'woken'): void => {
                clearTimeout(timer);
                unit.waiter = undefined;
                resolvePromise(result);
            };
            unit.waiter = { skippable: view.skippable, resolve: done };
        });
        unit.wait = undefined;
        this.touch();
        return reason === 'woken' ? 'elapsed' : reason;
    }

    /** Updates a unit's live view. */
    private updateUnit(unit: WorkUnit, change: Partial<CurrentWorkView>): void {
        if (!unit.current) return;
        unit.current = { ...unit.current, ...change };
        this.touch();
    }

    /**
     * Claims files for an agent before it changes them (the `claim_files` tool): waits (bounded) while another run
     * owns one of them, showing the blocker on the waiting unit. The claim is recorded for crash recovery at once.
     */
    private async claimFiles(unit: WorkUnit, label: string, paths: readonly string[]): Promise<{ readonly ok: boolean; readonly message: string }> {
        const relative: string[] = [];
        for (const path of paths) {
            try {
                relative.push(this.ownership.relativePath(await confinePath(this.options.project.root, resolve(this.options.project.root, path))));
            } catch {
                return { ok: false, message: `${path} is outside the project; only project files can be claimed.` };
            }
        }
        const before = unit.current;
        const outcome = await this.ownership.acquire(unit.owner, label, relative, {
            signal: AbortSignal.any([this.ownedWork.signal, unit.interrupt.signal]),
            timeoutMs: Number(this.options.env.PTBK_CLAIM_WAIT_MS) || CLAIM_WAIT_MS,
            onWait: (conflicts) => {
                this.updateUnit(unit, { detail: `waits for ${describeConflicts(conflicts)}` });
                this.log(`"${label}" waits for ${describeConflicts(conflicts)}.`);
            },
        });
        if (before) this.updateUnit(unit, { detail: before.detail });
        if (!outcome.ok) {
            for (const conflict of outcome.conflicts) unit.blockedFiles.add(conflict.path);
            return { ok: false, message: `Not claimed: ${describeConflicts(outcome.conflicts)}. Work on other files, or call claim_files again later.` };
        }
        for (const path of relative) unit.blockedFiles.delete(path);
        const record = await this.state.readActive(unit.owner);
        if (record) await this.state.writeActive({ ...record, ownedFiles: this.ownership.owned(unit.owner) });
        return { ok: true, message: `Claimed ${relative.join(', ')}; you own ${relative.length === 1 ? 'it' : 'them'} until this task's result is committed.` };
    }

    /**
     * Files the harness reported changing: they belong to the run (taken at once). A file another run owns was changed
     * against its ownership: that is reported, never silently merged into either result.
     */
    private reportedEdits(unit: WorkUnit, label: string, paths: readonly string[]): void {
        const inProject = paths.filter((path) => !this.ownership.relativePath(path).startsWith('..'));
        const taken = this.ownership.tryAcquire(unit.owner, label, inProject.filter((path) => !this.ownership.conflicts(unit.owner, [path]).length));
        void taken;
        const conflicts = this.ownership.conflicts(unit.owner, inProject);
        if (conflicts.length) this.log(`"${label}" changed ${describeConflicts(conflicts)} without owning it; the change stays with that work's file.`, 'warning');
    }

    /**
     * The changed paths that belong to a run: files it owns (claimed or reported by its harness), plus unowned changes
     * only this run can have made: no other run's turn overlapped, only its own turn covers the modification time, or
     * the agent itself named the file. Ambiguous changes stay unowned and visible (never committed with the wrong work)
     * and are handed to Fixer's health check instead of blocking new work.
     */
    private async attributeChanges(unit: WorkUnit, label: string, changed: readonly string[], reported = ''): Promise<string[]> {
        const mine: string[] = [];
        for (const path of changed) {
            const owner = this.ownership.ownerOf(path);
            if (owner?.owner === unit.owner) {
                mine.push(path);
                continue;
            }
            if (owner) continue;
            const absolute = resolve(this.options.project.root, path);
            // Engine authoring published meanwhile (after the run's exclusions were taken, before Git status returned).
            if (this.authoredPaths.has(absolute)) continue;
            const modified = await stat(absolute).then((stats) => stats.mtimeMs).catch(() => undefined);
            const named = reported.includes(path) || reported.includes(absolute);
            if ((this.turns.attributable(unit.owner, unit.startedAt, modified) || named) && this.ownership.tryAcquire(unit.owner, label, [path]).ok) {
                mine.push(path);
                this.unattributed.delete(absolute);
            } else if (!this.unattributed.has(absolute)) {
                this.unattributed.add(absolute);
                this.log(`${path} changed while several tasks worked and no task claimed or reported it, so it is not attributed to "${label}"; it stays uncommitted for review (Fixer's health check covers it).`, 'warning');
            }
        }
        return mine;
    }

    /** Changes of concurrent work that no run could be credited with (kept uncommitted; never "unrelated" user edits). */
    private readonly unattributed = new Set<string>();

    /**
     * Files other live units own now (a check failing meanwhile may see their partial state). With `blocking`, only
     * files of units a waiting check should wait for: units that are not themselves waiting for checks, or that started
     * waiting earlier. So runs waiting for each other never wait mutually: the earliest waiter proceeds.
     */
    private foreignChanges(unit: WorkUnit, options: { readonly blocking?: boolean } = {}): string[] {
        const since = unit.checkWaitingSince ?? Number.POSITIVE_INFINITY;
        const live = new Set(
            [...this.units.values()]
                .filter((other) => other !== unit && (!options.blocking || other.checkWaitingSince === undefined || other.checkWaitingSince < since))
                .map((other) => other.owner),
        );
        return this.ownership.entries().filter((entry) => live.has(entry.owner)).map((entry) => entry.path);
    }

    // ── Snapshot ─────────────────────────────────────────────────────────────

    /** Publishes a change of service-owned state (e.g. the project browser) to every view. */
    public notifyChange(): void {
        this.touch();
    }

    /** The actual ordinary work currently using a browser, excluding finishing or interrupted turns. */
    public browserRun(taskId: string): BrowserHandoffWork | undefined {
        const unit = this.activeTaskUnits().find((candidate) => candidate.browserWork?.taskId === taskId);
        return unit && !unit.interrupt.signal.aborted && unit.current && ['executing', 'repairing'].includes(unit.current.phase) ? unit.browserWork : undefined;
    }

    /** Safely asks only this run to yield. Unsupported interruption waits for the current tool/turn to settle. */
    public interruptForBrowserHandoff(work: BrowserHandoffWork): boolean {
        const unit = this.activeTaskUnits().find((candidate) => candidate.browserWork?.runId === work.runId && candidate.browserWork.taskId === work.taskId);
        if (!unit || this.browserRun(work.taskId)?.runId !== work.runId) return false;
        unit.interrupt.abort();
        unit.waiter?.resolve('cancelled');
        this.touch();
        return true;
    }

    /** A human resolved a browser checkpoint; the normal scheduling gates still apply. */
    public wakeForBrowserHandoff(): void {
        this.wake();
    }

    /** Active task units (with a live view), oldest first. */
    private activeTaskUnits(): WorkUnit[] {
        return [...this.units.values()].filter((unit) => unit.kind === 'task' && unit.current).sort((a, b) => a.startedAt - b.startedAt);
    }

    /** Live views of every active unit (tasks with their files and waits, chat turns), oldest first. */
    private activeViews(): CurrentWorkView[] {
        return [...this.units.values()]
            .sort((a, b) => a.startedAt - b.startedAt)
            .flatMap((unit): CurrentWorkView[] => {
                if (unit.current) return [{ ...unit.current, unit: unit.id, ...(unit.wait ? { wait: unit.wait } : {}), files: this.ownership.owned(unit.owner) }];
                if (unit.kind !== 'chat') return [];
                return [
                    {
                        unit: unit.id,
                        taskRef: `{${unit.label}}`,
                        taskTitle: unit.label,
                        kind: 'chat',
                        agent: agentView('Chat', 'working'),
                        harness: '',
                        harnessName: '',
                        modelSource: 'default',
                        phase: 'executing',
                        attempt: 0,
                        attemptBudget: 0,
                        startedAt: new Date(unit.startedAt).toISOString(),
                        detail: 'replying in the chat',
                    },
                ];
            });
    }

    /**
     * Effective execution configuration of every active task run (the first one in `execution`), or of the last
     * finished one labelled historical (never presented as currently running).
     */
    private executionViews(): ExecutionDetailView[] {
        const active = this.activeTaskUnits().flatMap((unit) => {
            const view = this.unitExecutionView(unit);
            return view ? [view] : [];
        });
        if (active.length) return active;
        const last = this.recentResults[0];
        if (!last?.harness) return [];
        return [
            {
                status: 'historical',
                task: { ref: last.ref, title: last.title, source: last.source, trace: last.trace, kind: last.kind ?? 'task' },
                agent: { name: last.agent ?? 'unknown' },
                startedAt: last.startedAt,
                endedAt: last.endedAt,
                outcome: last.outcome,
                attempt: last.attempts || undefined,
                contexts: [executionContextView({ role: 'task', agent: last.agent ?? 'unknown', harness: last.harness, harnessVersion: last.harnessVersion, model: last.model, modelReported: last.modelReported, thinkingLevel: last.thinkingLevel, state: 'finished' })],
            },
        ];
    }

    /** Effective execution configuration of one active task run. */
    private unitExecutionView(unit: WorkUnit): ExecutionDetailView | undefined {
        const current = unit.current;
        const context = unit.context;
        if (current && context) {
            return {
                status: 'active',
                task: { ref: current.taskRef, title: current.taskTitle, source: context.source, trace: current.trace, kind: current.kind },
                agent: { name: current.agent.name, source: context.selection.sources?.agent },
                phase: current.phase,
                attempt: current.attempt || undefined,
                attemptBudget: current.attemptBudget,
                startedAt: current.startedAt,
                contexts: [
                    executionContextView({
                        role: 'task',
                        agent: current.agent.name,
                        harness: current.harness,
                        tool: context.selection.tool,
                        harnessVersion: context.harnessVersion,
                        model: current.model,
                        modelReported: current.modelSource === 'reported',
                        thinkingLevel: current.thinkingLevel,
                        sources: context.selection.sources,
                        state: 'active',
                    }),
                    ...context.consultations,
                ],
            };
        }
        return undefined;
    }

    /** Notifies listeners of a state change. */
    private touch(): void {
        this.revision++;
        for (const listener of [...this.changeListeners]) listener();
    }

    /** Subscribes to state changes. */
    public onChange(listener: () => void): () => void {
        this.changeListeners.add(listener);
        return () => this.changeListeners.delete(listener);
    }

    /** Current revision. */
    public get currentRevision(): number {
        return this.revision;
    }

    /**
     * Waits until the revision differs from `since` (long polling), bounded by `timeoutMs`.
     */
    public async waitForChange(since: number, timeoutMs: number): Promise<void> {
        if (this.revision !== since) return;
        await new Promise<void>((resolvePromise) => {
            const timer = setTimeout(done, timeoutMs);
            const unsubscribe = this.onChange(done);
            function done(): void {
                clearTimeout(timer);
                unsubscribe();
                resolvePromise();
            }
        });
    }

    /**
     * The shared status snapshot.
     */
    public snapshot(): ServiceSnapshot {
        const installation = detectInstallation();
        const active = this.activeViews();
        const activityOf = (name: string): BadgeActivity => {
            const working = active.filter((view) => view.kind !== 'chat' && normalizeAgentName(view.agent.name) === normalizeAgentName(name));
            return working.find((view) => view.agent.activity === 'working')?.agent.activity ?? working[0]?.agent.activity ?? 'idle';
        };
        const current = active.find((view) => view.kind !== 'chat');
        const executions = this.executionViews();
        // The complete team inventory: ordinary agents, core roles and the engine-provided Expert.
        const agents: AgentView[] = this.catalog
            ? [
                  ...[...new Map([...this.catalog.ordinary(), ...this.catalog.all().filter((definition) => definition.core)].map((definition) => [definition.normalized, definition])).values()].map((definition) => ({
                      ...agentView(definition.name, activityOf(definition.name)),
                      ...(definition.core ? { role: 'core' as const } : {}),
                  })),
                  { ...agentView('Expert', activityOf('Expert')), role: 'engine' as const },
              ]
            : [];
        for (const view of active) if (view.kind !== 'chat' && !agents.some((agent) => agent.key === view.agent.key)) agents.unshift(view.agent);
        const harnesses = this.pool
            ? HARNESS_PLUGINS.map((plugin) => {
                  const inspection = this.pool.inspection(plugin.id);
                  return {
                      id: plugin.id,
                      name: plugin.displayName,
                      featured: plugin.featured,
                      enabled: this.pool.enabled().includes(plugin.id),
                      usable: Boolean(inspection?.usable),
                      summary: inspection?.summary ?? (this.pool.enabled().includes(plugin.id) ? 'Not inspected yet.' : 'Not enabled.'),
                      version: inspection?.version,
                      accountProfiles: Boolean(plugin.accountHomeVariable),
                      endpoints: { local: Boolean(plugin.endpoints.local), custom: Boolean(plugin.endpoints.custom) },
                  };
              })
            : [];
        const integrationIds = this.settings ? this.integrations.attentionIds() : [];
        const importSources = this.settings ? this.integrations.importSources() : [];
        const snapshot: ServiceSnapshot = {
            revision: this.revision,
            observedAt: new Date().toISOString(),
            project: { name: this.options.project.name, path: this.options.project.root },
            engine: { version: ENGINE_VERSION, installation: installation.root, scope: installation.scope, uiTrust: uiTrustDescription(process.env) },
            service: {
                mode: this.options.mode,
                state: this.serviceState,
                pid: process.pid,
                instanceId: this.options.instanceId,
                startedAt: this.startedAt,
                persistent: this.options.persistent,
                persistenceNote: this.options.persistenceNote,
                commitMode: this.settings && !this.commitMode ? 'no-commit' : 'commit',
                stopRequested: this.stopRequested,
                lifecycle: this.lifecycleView(),
                pauseReasons: this.pauseReasons,
            },
            phase: this.pauseActive && !this.executing && !this.intent && !this.shutdown ? 'paused' : current ? current.phase : this.phase,
            current,
            active,
            workload: this.workloadView(),
            harnessSessions: this.sessions.view(),
            taskControl: this.taskControlStore.view(),
            execution: executions[0],
            executions: executions.filter((execution) => execution.status === 'active'),
            browser: this.options.browsers?.primary(),
            browsers: this.options.browsers?.all(),
            ...(this.options.tabControls?.().length ? { tabControls: this.options.tabControls() } : {}),
            ...(this.options.browserHandoffs ? { browserHandoffs: this.options.browserHandoffs.views() } : {}),
            tools: this.settings && this.pool ? { ...toolInventory({ project: this.options.project, settings: this.settings, env: this.options.env, pool: this.pool, browsers: this.browserReadiness, computers: this.options.computers?.(), inUse: this.toolsInUse(), retained: this.retainedTools() }), ...(this.localJob ? { localJob: this.localJob } : {}) } : undefined,
            sync: this.sync.view(),
            files: this.desktopFiles.view(),
            health: this.health?.view(),
            wallet: this.wallet.view(),
            ...(integrationIds.length || importSources.length ? { integrationAttention: {
                count: integrationIds.length,
                key: createHash('sha256').update(JSON.stringify(integrationIds)).digest('hex').slice(0, 16),
                imports: importSources,
            } } : {}),
            ...(this.actions.view ? { actions: this.actions.view } : {}),
            report: this.reportSnapshot(),
            ...(this.lastCommit ? { history: { last: this.lastCommit } } : {}),
            configuration: this.settings ? { promptbookVersion: typeof this.settings.interpreted.promptbookVersion === 'string' ? this.settings.interpreted.promptbookVersion : undefined, pending: this.configurationPending } : undefined,
            update: this.updater.view(),
            wait: this.waitView,
            ...this.queueWithSystemTasks(),
            // System task runs share the results feed with ordinary outcomes (newest first, same bound).
            results: { completed: this.completed, failed: this.failed, recent: [...this.recentResults, ...this.updater.resultViews()].sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt)).slice(0, 20) },
            decisions: { pending: this.decisionInventory.filter(item => item.status === 'pending').length, items: this.decisionInventory.map(({name,status,summary,impact,agents}) => ({name,status,summary:summary.slice(0,1000),impact,agents})) },
            chats: { waiting: this.waitingChats(), unread: this.chatSummaries.reduce((sum, chat) => sum + chat.unread, 0), total: this.chatSummaries.length, recent: this.chatSummaries.slice(0, 30), replying: [...this.liveReplies.keys()], voice: (this.voiceCallsInstance?.live() ?? []).map((call) => call.chat), rechecks: this.chatRecheckViews(), pings: this.chatPings() },
            blockers: this.blockers,
            errors: this.errors.slice(-10),
            activity: this.activity.slice(-120),
            agents,
            harnesses,
            settings: this.settings
                ? SETTING_SPECS.map((spec) => ({
                      key: spec.key,
                      value: formatSettingValue(serializeSettingValue(spec, this.settings.values[spec.key])),
                      source: this.settings.sources[spec.key] ?? 'default',
                      application: spec.application,
                      description: spec.description,
                  }))
                : [],
            app: this.app,
            localApi: this.localApi,
            ...(this.keepAwake ? { keepAwake: this.keepAwake } : {}),
            ...(this.usageOverview() ? { usage: this.usageOverview() } : {}),
        };
        return { ...snapshot, attention: domainAttention(snapshot) };
    }

    /** The queue summary with the engine update in its operator-selected or ordinary position. */
    private queueWithSystemTasks(): Pick<ServiceSnapshot, 'queue' | 'queueTotal'> {
        const system = this.updater.queueItem();
        if (!system) return { queue: this.queueView, queueTotal: this.queueTotal };
        const queue = this.updater.prioritizedTarget ? [system, ...this.queueView] : [...this.queueView, system];
        return { queue, queueTotal: this.queueTotal + 1 };
    }

    /** The cached usage overview and when its refresh started (raw records are only read, never written, by views). */
    private usageCache?: { readonly view?: UsageOverview; readonly refreshing?: boolean; readonly at: number };

    /**
     * The seven-day usage overview of snapshots: served from a cache refreshed in the background at most once a
     * minute, so building snapshots never blocks on reading evidence.
     */
    private usageOverview(): UsageOverview | undefined {
        const cache = this.usageCache;
        if (!cache || (!cache.refreshing && Date.now() - cache.at > USAGE_REFRESH_MS)) {
            this.usageCache = { view: cache?.view, refreshing: true, at: Date.now() };
            void this.usageSummary({ grouping: 'none' })
                .then(async (total) => {
                    const breakdown = async (grouping: UsageGrouping, scope: 'self' | 'inclusive' = 'self'): Promise<readonly UsageRow[]> => (await this.usageSummary({ grouping, scope })).rows;
                    const view: UsageOverview = {
                        days: total.days,
                        from: total.from,
                        to: total.to,
                        computedAt: new Date().toISOString(),
                        total: total.total,
                        breakdowns: { agent: await breakdown('agent'), agentInclusive: await breakdown('agent', 'inclusive'), harness: await breakdown('harness'), model: await breakdown('model'), work: await breakdown('work') },
                    };
                    this.usageCache = { view, at: Date.now() };
                    this.touch();
                })
                .catch(() => {
                    this.usageCache = { view: cache?.view, at: Date.now() };
                });
        }
        return this.usageCache?.view;
    }

    /**
     * The shared usage view over durable raw usage and the independent price observations (terminal, browser and API
     * derive the same results). It only reads evidence: no usage is manufactured and no paid probe runs.
     */
    public async usageSummary(options: { readonly days?: number; readonly grouping?: UsageGrouping; readonly scope?: 'self' | 'inclusive'; readonly filter?: UsageFilter } = {}): Promise<UsageSummary> {
        const [records, prices] = await Promise.all([readUsage(this.options.project), readPriceObservations(this.options.project)]);
        return summarizeUsage(records, { ...options, prices });
    }

    // ── Context ──────────────────────────────────────────────────────────────

    /** Loads the effective settings of this engine (saved configuration plus invocation overrides). */
    private async loadEffectiveSettings(): Promise<Awaited<ReturnType<typeof loadSettings>>> {
        return await loadSettings(this.options.project, { env: this.options.env, cli: this.options.cli, runtime: this.runtimeOverrides, cliHarnesses: this.options.cliHarnesses, cliBrowser: this.options.cliBrowser });
    }

    /**
     * Applies required configuration evolution through the shared coordinator: a committed migration pass when this
     * engine is newer, and deterministic spelling corrections as their own commit. A pass that cannot be persisted
     * (explicit no-commit, someone's uncommitted ptbk.json edits, an older engine, a failed commit) keeps the engine
     * controllable and visibly stops new work instead of using an untracked configuration.
     */
    private async maintainConfiguration(): Promise<void> {
        const commitMode = this.settings ? this.commitMode : this.options.cli['execution.isCommitEnabled'] !== false;
        try {
            const outcome = await maintainProjectConfiguration(this.options.project, { commit: commitMode, env: this.options.env, gitLock: (action) => this.gitMutex.run(action), inferLanguage: true });
            this.configurationPending = undefined;
            if (outcome.migrated) this.log(`Migrated ptbk.json from ${outcome.migrated.from} to ${outcome.migrated.to}${outcome.migrated.steps.length ? ` (${outcome.migrated.steps.join(', ')})` : ' (version only)'}${outcome.migrated.commit ? ` (${outcome.migrated.commit.slice(0, 8)})` : ''}.`);
            if (outcome.normalized) this.log(`Normalized ptbk.json spelling: ${outcome.normalized.corrections.join('; ')}${outcome.normalized.commit ? ` (${outcome.normalized.commit.slice(0, 8)})` : ''}.`);
            if (outcome.deferred) this.logOnce(outcome.deferred, 'info');
        } catch (error) {
            this.configurationPending = errorMessage(error);
            const next = error instanceof PtbkError ? error.details.next?.[0] : undefined;
            this.setBlocker({ kind: 'configuration', title: 'Configuration update required', reason: `${errorMessage(error)}${error instanceof PtbkError && error.details.reason ? ` ${error.details.reason}` : ''}`, action: next ?? 'Fix ptbk.json.', recheckAt: new Date(Date.now() + BLOCKER_RECHECK_MS).toISOString() });
            this.logOnce(`Configuration update required: ${errorMessage(error)}`, 'warning');
        }
    }

    /**
     * Names of saved tools held by active work: each task's harness instance while the saved configuration still is
     * the revision it acquired, active consultations and browsers acquired in their current revision. A retained old
     * revision never makes a changed or same-name replacement tool "in use".
     */
    private toolsInUse(): Set<string> {
        const names = new Set<string>(this.options.browsers?.inUse() ?? []);
        for (const unit of this.units.values()) {
            if (unit.current && unit.context?.selection.tool && !this.retainsOldRevision(unit)) names.add(unit.context.selection.tool);
            // Consultations and chat replies hold the revision they acquired, exactly like the task's own instance.
            for (const use of unit.uses.values()) if (!this.isRetained(use)) names.add(use.record.name);
        }
        for (const use of this.helperUses.values()) if (!this.isRetained(use)) names.add(use.record.name);
        return names;
    }

    /**
     * Acquired old configuration revisions active work still uses (changed, disabled, removed or replaced meanwhile),
     * each with its actual type/variant and owning work; one entry per revision, its owners combined.
     */
    private retainedTools(): RetainedToolUse[] {
        const uses = new Map<string, { record: ToolRecord; owners: string[] }>();
        const add = (record: ToolRecord, owner: string | undefined): void => {
            const key = `${record.name}\0${toolRevision(record)}`;
            const use = uses.get(key) ?? { record, owners: [] };
            if (owner && !use.owners.includes(owner)) use.owners.push(owner);
            uses.set(key, use);
        };
        const ownerOf = (scope: string): string | undefined => {
            const unit = [...this.units.values()].find((candidate) => candidate.key === scope || candidate.id === scope);
            return unit ? (unit.current?.taskTitle ?? unit.label) : undefined;
        };
        for (const browser of this.options.browsers?.retained?.() ?? []) for (const scope of browser.scopes.length ? browser.scopes : ['']) add(browser.record, ownerOf(scope));
        for (const unit of this.units.values()) {
            const owner = unit.kind === 'chat' ? `chat {${unit.label}}` : (unit.current?.taskTitle ?? unit.label);
            const acquired = unit.current ? unit.context?.acquired : undefined;
            if (acquired && this.retainsOldRevision(unit)) add(acquired, owner);
            for (const use of unit.uses.values()) if (this.isRetained(use)) add(use.record, owner);
        }
        for (const use of this.helperUses.values()) if (this.isRetained(use)) add(use.record, use.owner);
        return [...uses.values()].map((use) => ({ name: use.record.name, record: use.record, ...(use.owners.length ? { owner: use.owners.join(', ') } : {}) }));
    }

    /**
     * Whether a unit's acquired harness revision is no longer the saved configuration (changed, disabled, removed or
     * replaced). Once observed, it stays retained: re-adding the name creates a new revision.
     */
    private retainsOldRevision(unit: WorkUnit): boolean {
        const context = unit.context;
        if (!context?.acquired) return false;
        if (!context.detached && !isCurrentRevision(context.acquired, this.settings.tools)) context.detached = true;
        return Boolean(context.detached);
    }

    /** The same observation for one consultation or chat-reply use: once its saved revision changed, it stays retained. */
    private isRetained(use: HarnessUse): boolean {
        if (!use.detached && !isCurrentRevision(use.record, this.settings.tools)) use.detached = true;
        return Boolean(use.detached);
    }

    /** Harness revisions held by helper calls that run outside a work unit (relevance checks, one-time code searches). */
    private readonly helperUses = new Map<string, HarnessUse & { readonly owner: string }>();

    /** Records an acquired or released harness revision of a helper call outside a work unit. */
    private recordHelperUse(owner: string, use: { readonly id: string; readonly state: 'acquired' | 'started'; readonly record?: HarnessToolRecord } | { readonly id: string; readonly state: 'released' | 'finished' }): void {
        if ((use.state === 'acquired' || use.state === 'started') && 'record' in use && use.record) this.helperUses.set(use.id, { record: use.record, owner });
        else this.helperUses.delete(use.id);
        this.touch();
    }

    /** Records an acquired or released harness revision of a unit's consultation or chat reply. */
    private recordUse(unit: WorkUnit, use: { readonly id: string; readonly state: 'acquired' | 'started'; readonly record?: HarnessToolRecord } | { readonly id: string; readonly state: 'released' | 'finished' }): void {
        if ((use.state === 'acquired' || use.state === 'started') && 'record' in use && use.record) unit.uses.set(use.id, { record: use.record });
        else unit.uses.delete(use.id);
        this.touch();
    }

    /** Ready/queued work that waits for its agent or for files, counted at the last evaluation. */
    private queuedWork = 0;

    /** Checkpointed runs waiting for a person or resource, counted at the last evaluation. */
    private waitingWork = 0;

    /** The counts of active, waiting and queued work. */
    private workloadView(): ServiceSnapshot['workload'] {
        if (!this.settings) return undefined;
        return {
            active: this.units.size,
            waiting: this.waitingWork,
            queued: this.queuedWork,
            files: this.ownership.entries().map((entry) => ({ path: entry.path, owner: entry.label })),
        };
    }

    /**
     * Re-reads the tool inventory and `.env`, reinspecting changed and new instances (no browser launch, no model
     * call). Runs before every task, while idle or waiting, and when ptbk.json/.env change during active work: a
     * new usable tool can serve active tasks at their next selection.
     */
    private async refreshTools(force = false): Promise<void> {
        if (!this.pool) this.pool = new HarnessPool(this.options.project.root, this.settings, this.options.env);
        else this.pool.updateSettings(this.settings);
        await this.pool.refresh(this.pool.instances().map((tool) => tool.name), force);
        const browsers = new Map<string, BrowserReadiness>();
        for (const tool of this.settings.tools) if (tool.type === 'BROWSER' && tool.isEnabled) browsers.set(tool.name, await inspectBrowserTool(this.options.project, tool, this.options.env));
        this.browserReadiness = browsers;
        this.tools = toolInventory({ project: this.options.project, settings: this.settings, env: this.options.env, pool: this.pool, browsers, computers: this.options.computers?.(), inUse: this.toolsInUse(), retained: this.retainedTools() });
        if (!this.tools.waiting) this.clearBlocker('tools');
        this.reviewChatRechecks();
        this.touch();
    }

    /** Live refresh after an external change of ptbk.json or .env (another terminal, manual edit, synchronization). */
    private async refreshLive(): Promise<void> {
        this.harnessUsageService.invalidate();
        try {
            this.settings = await this.loadEffectiveSettings();
            // A saved isAutoSync change takes effect at once: one schedule when on, no timer at all when off.
            this.sync.refresh();
            await this.refreshTools();
        } catch (error) {
            this.logOnce(`Configuration reload failed: ${errorMessage(error)}`, 'warning');
        }
    }

    /**
     * Keeps the task views current while a pause stops the loop from evaluating: tasks created or edited meanwhile (by
     * the user, a client, a chat or a save's repair) appear in the inventory and queue as pending work. Only the Book
     * catalog and readiness are reloaded, without configuration maintenance or claims, so nothing starts.
     */
    private async refreshTaskViews(): Promise<void> {
        if (!this.pauseActive || !this.settings) return;
        try {
            this.catalog = await AgentCatalog.load(this.options.project.root, setting<string>(this.settings, 'paths.agents'), setting<string>(this.settings, 'paths.tasks'));
            await this.integrations.index(this.catalog).catch(() => this.logOnce('Integration preferences could not be indexed.', 'warning'));
            await this.evaluate();
            this.touch();
        } catch (error) {
            this.logOnce(`The paused task views could not be refreshed: ${errorMessage(error)}`, 'warning');
        }
    }

    /** Reloads settings, agents, repository facts, tool readiness and configuration compatibility. */
    private async refreshContext(initial = false): Promise<void> {
        let loaded = await this.loadEffectiveSettings();
        if (!initial && (loaded.migration.kind === 'migrate' || (loaded.corrections.length && !this.configurationPending))) {
            await this.maintainConfiguration();
            loaded = await this.loadEffectiveSettings();
        }
        this.settings = loaded;
        this.sync.refresh();
        this.catalog = await AgentCatalog.load(this.options.project.root, setting<string>(loaded, 'paths.agents'), setting<string>(loaded, 'paths.tasks'));
        await this.integrations.index(this.catalog).catch(() => this.logOnce('Integration preferences could not be indexed.', 'warning'));
        await this.refreshTools(initial || this.waitView?.kind === 'tools');
        const gitInfo = await inspectGit(this.options.project.root);
        this.repositoryRoot = gitInfo.state === 'repository' ? gitInfo.root : undefined;
        const blockers: BlockerView[] = [];
        if (gitInfo.state !== 'repository') {
            blockers.push({
                kind: 'workspace',
                title: 'Not a usable Git working tree',
                reason: gitInfo.state === 'missing-git' ? `Git is not available: ${gitInfo.reason}` : gitInfo.state === 'not-repository' ? 'The project is not inside a Git repository.' : `Repository state: ${gitInfo.state}${'reason' in gitInfo ? ` (${gitInfo.reason})` : ''}`,
                action: 'Run `ptbk init` in the project.',
            });
        }
        // Tool records with problems only make those tools unusable (Fixer repairs them); other errors stop new work.
        const configErrors = loaded.diagnostics.filter((diagnostic) => diagnostic.severity === 'error' && !diagnostic.location.includes('tools') && !diagnostic.location.startsWith('--'));
        if (configErrors.length) {
            blockers.push({
                kind: 'configuration',
                title: 'Invalid configuration',
                reason: configErrors.map((error) => `${error.location}: ${error.message}`).join('; '),
                action: loaded.migration.kind === 'older-engine' ? (setting<boolean>(loaded, 'updates.isAutoUpdateEnabled') ? 'The engine updates itself when its update policy allows a compatible release; otherwise update ptbk and restart the service.' : 'Update ptbk (automatic updates are off in ptbk.json), then restart the service.') : 'Fix ptbk.json.',
                ...(loaded.migration.kind === 'older-engine' && setting<boolean>(loaded, 'updates.isAutoUpdateEnabled') ? { automatic: true } : {}),
            });
        } else if (loaded.migration.kind === 'migrate' && this.configurationPending) {
            blockers.push({ kind: 'configuration', title: 'Configuration migration pending', reason: this.configurationPending, action: 'See the reason; ptbk retries automatically.', automatic: true });
        }
        this.blockers = [...blockers, ...this.blockers.filter((blocker) => !['workspace', 'configuration'].includes(blocker.kind))];
    }

    /** Reloads chat summaries (waiting-for-user first) into the view, with each chat's pending commit state. */
    private async refreshChats(): Promise<void> {
        const summaries = await this.chats.summaries().catch(() => this.chatSummaries);
        this.chatSummaries = summaries.map((summary) => {
            const pending = this.chatBatches.pending(summary.name);
            const { persistence: _previous, ...rest } = summary;
            void _previous;
            return pending ? { ...rest, persistence: { state: pending.failure ? 'failed' : 'pending', since: pending.since, ...(pending.failure ? { failure: pending.failure } : {}) } } : rest;
        });
        this.scheduleAttentionReview();
        // A live voice call learns about messages that arrived from elsewhere (typed text, written replies, results).
        for (const call of this.voiceCallsInstance?.live() ?? []) {
            const stored = await this.chats.find(call.chat).catch(() => undefined);
            if (stored) await this.voiceCalls.observe(call.chat, stored.chat.messages).catch(() => undefined);
        }
        this.touch();
    }

    /** Watches task/agent sources and configuration to react quickly to changes. */
    private startWatching(): void {
        const targets = [this.tasksDirectory, resolve(this.options.project.root, setting<string>(this.settings, 'paths.agents')), this.chats.directory, this.options.project.root];
        for (const target of targets) {
            try {
                const watcher = watch(target, { recursive: target !== this.options.project.root }, (_event, file) => {
                    const configuration = target === this.options.project.root;
                    if (configuration && file !== 'ptbk.json' && file !== '.env') return;
                    clearTimeout(configuration ? this.configTimer : this.wakeTimer);
                    const timer = setTimeout(() => {
                        // Tools and credentials apply live, also to the task running now (at its next selection).
                        if (configuration) void this.refreshLive().then(() => this.wake());
                        else {
                            void this.refreshChats();
                            void this.refreshTaskViews();
                            this.wake();
                        }
                    }, 750);
                    if (configuration) this.configTimer = timer;
                    else this.wakeTimer = timer;
                });
                watcher.on('error', () => undefined);
                this.watchers.push(watcher);
            } catch {
                // Polling on the idle recheck interval covers unsupported watchers.
            }
        }
    }

    /** Stops watching. */
    private stopWatching(): void {
        for (const watcher of this.watchers) watcher.close();
        this.watchers.length = 0;
        clearTimeout(this.wakeTimer);
        clearTimeout(this.configTimer);
        for (const entry of this.chatRechecks.values()) clearTimeout(entry.timer);
        clearTimeout(this.reportCommitTimer);
        clearTimeout(this.attentionTimer);
        this.attentionOwnerInstance?.stop();
        // Stop, force stop and panic end every voice call: microphone, playback, provider session and bridge.
        void this.voiceCallsInstance?.endAll('The engine stopped.');
        this.sync.end();
        this.health?.stop();
    }

    // ── Waiting ──────────────────────────────────────────────────────────────

    /**
     * Waits with an honest explanation; resolves on time, skip (skippable only), wake or stop.
     */
    private async wait(ms: number, view: Omit<WaitView, 'until'> & { until?: string }): Promise<'elapsed' | 'skipped' | 'cancelled' | 'woken'> {
        if (this.stopRequested) return 'cancelled';
        if (this.wakePending || this.readyMaintenanceWindow) {
            this.wakePending = false;
            this.waiterSkipped = false;
            return 'woken';
        }
        const now = Date.now();
        const updateWakeAt = this.claimable ? this.updater.wakeAt() : this.updater.lookupWakeAt();
        const updateDelay = Math.max(1000, (updateWakeAt ?? Infinity) - now);
        const timerDelay = Math.min(ms, updateDelay);
        const until = view.kind === 'user' || view.kind === 'paused' ? undefined : Number.isFinite(ms) ? new Date(now + ms).toISOString() : view.until;
        this.waitView = { ...view, until };
        if (!this.executing) this.phase = view.kind === 'paused' ? 'paused' : ['setup', 'recovery', 'workspace', 'persistence'].includes(view.kind) ? 'blocked' : view.kind === 'user' ? 'awaiting-user' : view.kind === 'idle' || view.kind === 'schedule' || view.kind === 'discovery' ? 'idle' : 'waiting';
        this.touch();
        const reason = await new Promise<'elapsed' | 'skipped' | 'cancelled' | 'woken'>((resolvePromise) => {
            let timer: NodeJS.Timeout | undefined;
            const done = (result: 'elapsed' | 'skipped' | 'cancelled' | 'woken'): void => {
                if (timer) clearTimeout(timer);
                if (result === 'woken') this.wakePending = false;
                this.waiter = undefined;
                resolvePromise(result);
            };
            // An update check or reservation deadline wakes the agenda to reevaluate its work wait.
            if (Number.isFinite(timerDelay)) timer = setTimeout(() => done(updateDelay < ms ? 'woken' : 'elapsed'), Math.max(0, Math.min(timerDelay, 2_147_000_000)));
            this.waiter = { skippable: view.skippable, resolve: done };
            // Publishing the wait can synchronously notify a listener that wakes the engine before registration.
            if (this.wakePending) done('woken');
        });
        this.waitView = undefined;
        this.waiterSkipped = reason === 'skipped';
        this.touch();
        return reason;
    }

    // ── Main iteration ───────────────────────────────────────────────────────

    /**
     * One supervisor step: handle recorded runs (failures, retries, recovery), claim eligible work while agents and
     * file ownership allow, discover goal work when nothing is left, or wait for a change. Claimed work runs as
     * concurrent units; the loop never waits for one of them.
     */
    private async iteration(): Promise<void> {
        this.settle();
        if (this.shutdown) return;
        await this.deliverTaskNotifications().catch((error: unknown) => this.log(`A completion notification waits: ${errorMessage(error)}`, 'warning'));
        if (this.stopRequested) {
            // Settling towards stop: nothing new starts; every active task and chat turn finishes or checkpoints first.
            this.waitView = { kind: 'settling', reason: `Stopping: ${this.units.size} active unit${this.units.size === 1 ? '' : 's'} finishing or checkpointing first.`, skippable: false };
            this.touch();
            await this.untilUnitFinishes();
            this.waitView = undefined;
            return;
        }
        // Discover releases even with queued work, failed work checks or a pause. Only installation needs an idle engine.
        void this.updater.lookupIfDue()?.then(() => this.wake());
        if (this.pauseActive) {
            await this.wait(Infinity, { kind: 'paused', reason: this.pauseExplanation(), skippable: false });
            return;
        }
        if (this.updater.sharedWindowActive) {
            await this.wait(1_000, { kind: 'idle', reason: 'A project on this installation is preparing an engine update. New work remains queued.', skippable: false });
            return;
        }
        // A periodic synchronization cycle that came due during Pause runs once the engine is running again.
        this.sync.resumed();
        this.phase = 'evaluating';
        await this.refreshContext();
        await this.refreshChats();
        // A configuration saved by a newer engine: the update its saved policy already allows is the fix (no confirmation);
        // otherwise the project is kept as it is and the real constraint is reported.
        const required = this.settings.migration.kind === 'older-engine' ? this.settings.migration.saved : undefined;
        this.updater.requireAtLeast(required);
        await this.updater.reconcilePending();
        if (this.blockers.some((blocker) => blocker.kind === 'workspace' || blocker.kind === 'configuration')) {
            const blocker = this.blockers.find((item) => item.kind === 'workspace' || item.kind === 'configuration')!;
            if (required && this.claimable && this.updater.isDue && (!this.units.size || this.readyMaintenanceWindow)) {
                await this.runEngineUpdate(this.readyMaintenanceWindow);
                return;
            }
            const constraint = required && !this.updater.isDue ? ` Engine update: ${this.updater.view().reason}` : '';
            const setupWait = this.loopWait('setup', WAITING_POLICIES.setup, { cause: blocker.reason, conditions: `${blocker.kind}:${blocker.title}` });
            await this.wait(Math.min(setupWait.waitMs, Math.max(1_000, (this.updater.wakeAt() ?? Infinity) - Date.now())), { kind: 'setup', reason: `${blocker.title}: ${blocker.reason}${constraint}`, action: blocker.action, skippable: false });
            return;
        }
        this.loopWaits.delete('setup');
        if (this.readyMaintenanceWindow) {
            await this.runEngineUpdate(true);
            return;
        }
        this.maintainPriceLists();
        if (await this.handleRecordedRuns()) return;
        if (await this.resumeParked()) {
            // Claim any restored run now, with the usual guards and without another full context refresh.
            if (this.claimable) await this.handleRecordedRuns();
            return;
        }
        // Check for continuations before doing idle maintenance on shared harness executables.
        if (this.claimable && !this.readyMaintenanceWindow && !this.units.size) await this.maintainHarnesses();
        this.blockers = this.blockers.filter((blocker) => blocker.kind !== 'recovery' && (blocker.kind !== 'persistence' || this.resumeAfter.size > 0));
        if (!(await this.checkBeforeWork())) return;
        // Opt-in synchronization before new work: an attempt, never a prerequisite of local progress.
        await this.sync.request('boundary');
        const routing = new QueueRouting(this.routing, this.tasksDirectory, this.timeZone);
        const evaluated = await this.evaluate(routing);
        this.idleReason = undefined;
        this.nextDiscoveryAt = undefined;
        this.discoveryState = 'no-work';
        if (await this.scheduleHealthCheck(evaluated)) return;
        if (await this.scheduleRoutingRepairs(evaluated)) return;
        // While Router cannot run, only work requiring its judgment waits. Known agents and Fixer can use
        // compatible defaults; the queue projection and claim share this decision.
        const routerProblem = routing.probed || evaluated.some((item) => ['needs-assignment', 'assigning'].includes(item.readiness.kind) || (workKindOf(item.task) === 'assignment' && item.readiness.kind === 'blocked')) || this.hasRouterBlocker()
            ? await this.routerProblem(await routing.probe()) : undefined;
        const delayed = new Set(evaluated
            .filter(({ task, readiness }) => routerProblem && task.purpose !== 'operational' && readiness.kind === 'needs-assignment' && !readiness.ahead)
            .map(({ task }) => task.ref));
        const now = Date.now();
        for (const [key, until] of this.claimDeferred) if (until <= now) this.claimDeferred.delete(key);
        const ordinaryReady = this.readyOrdinaryAgents(evaluated, !routerProblem);
        const candidates = selectCandidates(evaluated, now, { assignable: !routerProblem })
            .filter((candidate) => !this.claimedKeys.has(candidate.task.key) && !this.claimDeferred.has(candidate.task.key))
            .filter(({ task }) => workKindOf(task) !== 'discovery' || (setting<boolean>(this.settings, 'discovery.isEnabled') &&
                !this.discoveryInFlight && !ordinaryReady.has(this.discoveryTarget(task) ?? '')))
            .sort((a, b) => Number(workKindOf(a.task) === 'discovery') - Number(workKindOf(b.task) === 'discovery'));
        this.fairDispatch.observe(candidates.filter((candidate) => workKindOf(candidate.task) !== 'discovery' && (candidate.readiness.kind === 'ready' || (candidate.readiness.kind === 'needs-assignment' && !candidate.readiness.ahead))).map((candidate) => candidate.task.key), now);
        const waitingForTools = this.tools.waiting;
        // Unfinished work that cannot be routed for lack of tools is a running resource wait (never a plain idle).
        if (waitingForTools && (candidates.length || evaluated.some((item) => isUnfinished(item.readiness)))) {
            // A running engine waiting for resources (not a pause or stop): controls, refresh and rechecks stay alive.
            // Deterministic readiness rechecks back off (never paid); tool changes and commands wake the loop sooner.
            const toolsWait = this.loopWait('tools', WAITING_POLICIES.tools, { cause: waitingForTools.reason, conditions: this.toolConditions() });
            this.setBlocker({ kind: 'tools', title: 'Waiting for tools', reason: waitingForTools.reason, action: waitingForTools.action, recheckAt: toolsWait.nextAt, ...(waitingForTools.automatic ? { automatic: true } : {}) });
            await this.maybeStartReport(delayed);
            await this.wait(toolsWait.waitMs, { kind: 'tools', reason: `Waiting for tools: ${waitingForTools.reason}`, action: waitingForTools.action, skippable: false });
            return;
        }
        this.loopWaits.delete('tools');
        if (candidates.length) {
            const dirty = await this.unrelatedChanges();
            const policy = setting<string>(this.settings, 'execution.gitChanges');
            if (dirty.length && policy !== 'ignore') {
                const reason = `Uncommitted changes not owned by ptbk: ${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ` and ${dirty.length - 5} more` : ''}.`;
                const action = 'Commit or discard them, or restart with `--git-changes ignore` to leave them aside.';
                this.logOnce(`${reason} ${action}`, 'warning');
                this.setBlocker({ kind: 'workspace', title: 'Unrelated uncommitted changes', reason, action, recheckAt: new Date(Date.now() + 60_000).toISOString() });
                for (const { task, readiness } of candidates) {
                    if (task.purpose !== 'operational' && !(readiness.kind === 'needs-assignment' && readiness.ahead)) delayed.add(task.ref);
                }
                await this.maybeStartReport(delayed);
                await this.wait(60_000, { kind: 'workspace', reason, action, skippable: false });
                return;
            }
            this.clearBlocker('workspace');
        }
        await this.maybeStartReport(delayed);
        if (candidates.length) {
            // Lifecycle decisions are serialized with claims: after pause/stop is accepted, no next task starts.
            if (!this.claimable) return;
            if (this.pacingUntil > Date.now()) {
                await this.wait(this.pacingUntil - Date.now(), { kind: 'pacing', reason: 'Pause between tasks (--wait-between-prompts).', skippable: true });
                if (this.waiterSkipped) this.pacingUntil = 0;
                return;
            }
            let launched = 0;
            const blockedByFiles: FileConflict[] = [];
            // One started unfinished task per agent: a busy (or waiting) agent's next task queues; other agents proceed.
            const reserved = await this.agentReservations();
            const router = candidates.some((candidate) => candidate.readiness.kind === 'needs-assignment') ? (await routerAgent(this.catalog))?.name : undefined;
            const blockedByAgents: Array<{ readonly agent: string; readonly holder: string }> = [];
            const remaining = new Map(candidates.map((candidate) => [candidate.task.key, candidate]));
            const oldest = this.fairDispatch.aged(remaining.keys(), now);
            let priorityIndex = 0;
            let ageIndex = 0;
            while (remaining.size) {
                let candidate: SelectedTask | undefined;
                if (this.fairDispatch.owesTurn) {
                    while (!candidate && ageIndex < oldest.length) candidate = remaining.get(oldest[ageIndex++]!);
                }
                const aged = Boolean(candidate);
                while (!candidate && priorityIndex < candidates.length) candidate = remaining.get(candidates[priorityIndex++]!.task.key);
                if (!candidate) break;
                remaining.delete(candidate.task.key);
                // A task whose source another run is changing waits for it (no whole-project serialization).
                const conflicts = this.ownership.conflicts('', [candidate.task.source.path]);
                if (conflicts.length) {
                    blockedByFiles.push(...conflicts);
                    continue;
                }
                const agent = candidate.readiness.kind === 'needs-assignment' ? router : this.routedAgents.get(candidate.task.key);
                const agentKey = agent ? agentKeyOf(agent) : undefined;
                const discoveryAgent = workKindOf(candidate.task) === 'discovery' ? this.discoveryTarget(candidate.task) : undefined;
                if (discoveryAgent && (this.discoveryInFlight || reserved.has(discoveryAgent))) continue;
                const reservation = agentKey ? reserved.get(agentKey) : undefined;
                if (agent && reservation && !reservation.prerequisites.has(candidate.task.key)) {
                    blockedByAgents.push({ agent, holder: reservation.holder });
                    continue;
                }
                if (!this.launch({ label: candidate.task.title, key: candidate.task.key, agentKey, discoveryAgent }, async (unit) => await this.startTask(candidate, unit, Boolean(routerProblem) || routing.allowsFallback(candidate.task)))) break;
                this.fairDispatch.started(candidate.task.key, aged);
                if (agentKey) reserved.set(agentKey, { holder: candidate.task.title, prerequisites: new Set() });
                if (discoveryAgent) reserved.set(discoveryAgent, { holder: candidate.task.title, prerequisites: new Set() });
                launched++;
            }
            this.queuedWork = candidates.length - launched;
            if (launched) return;
            if (await this.maybeLaunchDiscovery(evaluated, !routerProblem)) return;
            const reason = blockedByFiles.length
                ? `Ready work waits for files other work is changing: ${describeConflicts(blockedByFiles)}.`
                : `Ready work waits for its agents' unfinished tasks: ${[...new Map(blockedByAgents.map((item) => [item.agent, item.holder])).entries()].map(([agent, holder]) => `${agent} holds "${holder}"`).join('; ')}.`;
            this.phase = 'waiting';
            await this.wait(Math.min(IDLE_RECHECK_MS, Math.max(1_000, (this.nextDiscoveryAt ?? Infinity) - Date.now())), { kind: blockedByFiles.length ? 'files' : 'agent', reason, skippable: false });
            return;
        }
        this.queuedWork = 0;
        if (await this.maybeLaunchDiscovery(evaluated, !routerProblem)) return;
        // The engine's self-update is the lowest-priority system task: it claims its maintenance boundary only when this
        // engine has free hands (running, no active task or chat turn, nothing else eligible).
        if (this.claimable && !this.units.size && this.updater.isDue) {
            await this.runEngineUpdate();
            return;
        }
        await this.waitForNextWork(evaluated);
    }

    /** Waits for scheduled work or an internal retry after the current evaluation has finished. */
    private async waitForNextWork(evaluated: readonly EvaluatedTask[]): Promise<void> {
        const waitingForTools = this.tools.waiting;
        const waiting = evaluated.filter((item) => item.readiness.kind === 'waiting-until').map((item) => (item.readiness as { until: number }).until);
        /** Internal deadlines can become due while evaluation runs; they still require a prompt next iteration. */
        const earliest = (times: readonly number[]): number | undefined => times.filter(Number.isFinite).reduce<number | undefined>((first, until) => (first === undefined || until < first ? until : first), undefined);
        const deadlines = [...waiting, ...(this.nextDiscoveryAt !== undefined ? [this.nextDiscoveryAt] : [])];
        const nextTime = earliest(deadlines.filter((until) => until > Date.now()));
        this.nextKnownTime = nextTime;
        // Internal retries (resumable runs, deferred claims, a failed brief's recheck) also wake the loop, without being
        // presented as scheduled work. Overdue retries must not fall through to the ten-minute idle wait.
        const wakeAt = earliest([...deadlines, ...this.blockers.filter((blocker) => this.isRouterBlocker(blocker) && blocker.recheckAt).map((blocker) => Date.parse(blocker.recheckAt!)), ...this.resumeAfter.values(), ...this.claimDeferred.values(), ...this.recoveryDue.values(), ...(this.reportRecheck ? [Date.parse(this.reportRecheck.nextAt)] : []), ...(this.updater.wakeAt() ? [this.updater.wakeAt()!] : [])]);
        const blocked = evaluated.filter((item) => ['blocked', 'needs-recovery', 'failed', 'incompatible', 'needs-assignment', 'assigning'].includes(item.readiness.kind));
        const unfinished = evaluated.filter((item) => isUnfinished(item.readiness));
        const reason = this.executing
            ? `${this.units.size} unit${this.units.size === 1 ? '' : 's'} working; no other eligible work now.`
            : this.nextDiscoveryAt !== undefined && nextTime === this.nextDiscoveryAt && this.idleReason
              ? this.idleReason
              : nextTime
                ? `No eligible work now; next scheduled work at ${formatShortTime(nextTime, Date.now(), this.timeZone)}.`
                : blocked.length
                  ? `No eligible work; ${blocked.length} task(s) blocked (${blocked[0]!.task.title}: ${blocked[0]!.readiness.reason}).`
                  : unfinished.length
                    ? `No eligible work; ${unfinished.length} unfinished task(s) (${unfinished[0]!.task.title}: ${unfinished[0]!.readiness.reason}).`
                    : waitingForTools
                      ? `No unfinished work. Waiting for tools: ${waitingForTools.reason}`
                      : (this.idleReason ?? 'No unfinished work.');
        this.phase = 'idle';
        await this.wait(wakeAt !== undefined ? Math.min(Math.max(1_000, wakeAt - Date.now()), IDLE_RECHECK_MS) : IDLE_RECHECK_MS, { kind: nextTime ? 'schedule' : 'idle', reason, skippable: false });
    }

    /** Whether the last loop wait was skipped by the operator. */
    private waiterSkipped = false;

    /**
     * Handles recorded runs that no live unit executes: a failed run goes to Fixer or asks how to continue, a run
     * waiting for a person is checkpointed, and a resumable run (crash recovery, retry after quota/setup/commit
     * problems) is resumed as its own unit when its retry time has come. A run left in an older
     * engine's task worktree is checkpointed with an explanation. Returns whether the loop should reevaluate at once.
     */
    private async handleRecordedRuns(): Promise<boolean> {
        let changed = false;
        for (let record of await this.state.readActiveRecords()) {
            if (this.runIsLive(record.runId)) continue;
            if (record.worktree) {
                this.log(`"${record.taskTitle}" was running in a task worktree of an older engine (${record.worktree}); task worktrees were removed, so it is kept for you to merge or discard (ptbk recover).`, 'warning');
                await this.state.park(record);
                changed = true;
                continue;
            }
            if (record.phase === 'failed') {
                if (this.options.mode === 'maintenance') continue;
                await this.handleFailedRecord(record);
                changed = true;
                continue;
            }
            const providerDue = record.availabilityWait ? Date.parse(record.availabilityWait.recheckAt) : 0;
            const due = Math.max(this.resumeAfter.get(record.runId) ?? 0, providerDue || 0);
            if (due > Date.now()) {
                // A compatible new route can bring an untouched run forward even during a known reset. Do not
                // dispatch speculative turns; keep an in-progress session on its own connection.
                this.resumeAfter.set(record.runId, due);
                const verifiedOriginal = record.routing.tool && this.pool.inspectionOf(record.routing.tool)?.usable;
                if (!record.availabilityWait || !this.claimable || (!record.availabilityWait.mayReroute && !verifiedOriginal)) continue;
                const queue = await this.readQueue();
                const task = queue.tasks.find(candidate => !candidate.shadowedBy && candidate.key === (record.taskKey || nameKey(record.taskTitle)));
                if (!task || (await this.resumeRoute(task, record.handover?.agent ?? task.routing.agent ?? record.routing.agent, record)).kind !== 'routable') continue;
            }
            if (record.phase === 'awaiting-user' && ((record.waitingDecisions?.length && !(await this.decisions.settled(record.waitingDecisions))) || (record.waitingChat && !(await this.chatReplyOf(record.waitingChat, record.awaitedMessages, undefined, record.answerMessage)).answered) || (this.walletPending(record) || this.browserHandoffPending(record)))) {
                await this.checkpoint(record);
                changed = true;
                continue;
            }
            if (record.phase === 'awaiting-task') {
                const settled = await this.prerequisitesSettled(record);
                if (!settled) {
                    await this.checkpoint(record);
                    changed = true;
                    continue;
                }
                record = { ...record, feedback: settled };
                await this.state.writeActive(record);
            }
            if (!this.claimable || this.claimedKeys.has(record.taskKey || nameKey(record.taskTitle))) continue;
            this.resumeAfter.delete(record.runId);
            if (record.kind === 'discovery' && this.discoveryInFlight) continue;
            // Legacy/incomplete checkpoints may not have a routing selection yet. Let continuation recover that
            // selection instead of failing the scheduler before the existing recovery path can run.
            const agent = record.handover?.agent ?? record.routing?.agent;
            const agentKey = agent ? agentKeyOf(agent) : undefined;
            if (!this.launch({ label: record.taskTitle, key: record.taskKey || nameKey(record.taskTitle), agentKey, discoveryAgent: record.kind === 'discovery' ? agentKey : undefined }, async (unit) => await this.continueActive(record, unit))) break;
        }
        return changed;
    }

    /**
     * Current project health findings Fixer can act on: Book syntax, name collisions and shadowing, unresolved or
     * wrong-kind references, unreadable task sources, chat syntax and configuration problems (no model call).
     */
    private async healthFindings(evaluated: readonly EvaluatedTask[]): Promise<string[]> {
        const findings = new Set<string>();
        // Files an active run owns are its work in progress (it is validated before its result), not project problems.
        const settled = (path: string | undefined): boolean => !path || !this.ownership.ownerOf(path);
        for (const diagnostic of this.catalog.index.diagnostics) if (settled(diagnostic.path)) findings.add(`${diagnostic.severity}: ${diagnostic.path}${diagnostic.line ? `:${diagnostic.line}` : ''} — ${diagnostic.message}`);
        // Problems of effective agents (inheritance, references, MODEL) and of every project Book's own content.
        for (const diagnostic of await validateAgents(this.catalog)) if (settled(diagnostic.path)) findings.add(`${diagnostic.severity}: ${diagnostic.path}${diagnostic.line ? `:${diagnostic.line}` : ''} — ${diagnostic.message}`);
        for (const diagnostic of this.settings.diagnostics.filter((item) => !item.location.startsWith('--') && !item.location.startsWith('environment ›') && !/migration .* is pending/.test(item.message))) {
            findings.add(`${diagnostic.severity}: ${diagnostic.location} — ${diagnostic.message}`);
        }
        const inProgress = this.ownership.entries().map((entry) => entry.path);
        for (const problem of (await this.readQueue()).problems) if (!inProgress.some((path) => problem.includes(path))) findings.add(`error: ${problem}`);
        for (const { task } of evaluated) {
            if (!settled(task.source.relativePath)) continue;
            for (const diagnostic of task.diagnostics.filter((item) => item.severity === 'error')) findings.add(`error: ${task.source.relativePath}${diagnostic.line ? `:${diagnostic.line}` : ''} — ${diagnostic.message}`);
        }
        for (const stored of await this.chats.list().catch(() => [])) {
            for (const diagnostic of stored.chat.diagnostics.filter((item) => item.severity === 'error')) findings.add(`error: ${stored.relativePath}${diagnostic.line ? `:${diagnostic.line}` : ''} — ${diagnostic.message}`);
        }
        // Changes of concurrent work nobody could be credited with stay uncommitted until someone reviews them.
        if (!this.units.size && this.repositoryRoot) {
            const dirty = await captureSnapshot({ project: this.options.project, repositoryRoot: this.repositoryRoot });
            for (const absolute of [...this.unattributed]) {
                const path = toProjectRelative(this.options.project.root, absolute);
                if (dirty[path] === undefined || this.ownership.ownerOf(path)) this.unattributed.delete(absolute);
                else findings.add(`warning: ${path} — changed while several tasks worked concurrently, but no task claimed or reported it; review it and commit (or revert) it as appropriate.`);
            }
        }
        return [...findings].sort();
    }

    /**
     * Schedules one ordinary Fixer task when the project has health findings: after the findings change (at most
     * hourly) or when they stay unresolved for a day. Nothing is scheduled (and no model runs) without findings, while
     * Fixer's previous check is unfinished, or when Fixer is unavailable. Returns whether a task was created.
     */
    private async scheduleHealthCheck(evaluated: readonly EvaluatedTask[], options: { readonly explicit?: boolean } = {}): Promise<boolean> {
        // An explicit save with detected problems schedules the repair at once, also while paused (it then waits).
        if (!this.claimable && !options.explicit) return false;
        const fixer = await this.catalog.resolve('@Fixer');
        if (fixer.kind !== 'agent') return false;
        if (evaluated.some((item) => item.task.origin === HEALTH_ORIGIN && isUnfinished(item.readiness))) return false;
        const findings = await this.healthFindings(evaluated);
        if (!findings.length) return false;
        const fingerprint = shortHash(findings.join('\n'), 16);
        const health = await this.state.readHealth();
        const since = health.scheduledAt ? Date.now() - Date.parse(health.scheduledAt) : Number.POSITIVE_INFINITY;
        if (health.fingerprint === fingerprint && (options.explicit || since < HEALTH_RECHECK_INTERVAL_MS)) return false;
        if (since < HEALTH_MIN_INTERVAL_MS && !options.explicit) return false;
        const title = generatedName(projectText(this.settings.projectLanguage, 'healthCheck'), { taken: await this.takenNames(), timeZone: this.timeZone });
        const recentFailures = (await this.state.recentResults(50)).filter((result) => result.outcome === 'failed').slice(0, 5);
        const description = [
            'Promptbook found these problems in the project. Diagnose each one (source, impact, confidence) and fix the clear, low-risk ones within your authority; check the result.',
            'For a risky, ambiguous or owner-dependent correction, do not guess: consult your team as your own instructions direct, once and with a specific explanation and options, only when you genuinely need help. Do not rewrite ambiguous definitions or unrelated files. Making no change is valid when nothing is justified.',
            '',
            ...findings.slice(0, 60).map((finding) => `- ${finding}`),
            ...(findings.length > 60 ? [`- … ${findings.length - 60} more (run \`ptbk lint\`)`] : []),
            ...(recentFailures.length ? ['', 'Recent failed tasks (context):', ...recentFailures.map((result) => `- {${result.title}}: ${result.summary.slice(0, 200)}`)] : []),
        ].join('\n');
        const path = await newTaskPath(this.tasksDirectory, 'project health check', Date.now(), this.timeZone);
        await this.addTaskFile(path, renderTaskBook({ title, description, commitments: ['TASK AGENT @Fixer', 'TASK PURPOSE OPERATIONAL', `TASK ORIGIN ${HEALTH_ORIGIN}`] }), `Add task - ${title}`, this.commitMode, [title]);
        await this.state.writeHealth({ fingerprint, scheduledAt: new Date().toISOString(), task: title });
        this.log(`Fixer will check ${findings.length} project health finding(s) in {${title}}.`);
        return true;
    }

    /** Identifies only Router setup blockers, leaving other independent setup problems alone. */
    private isRouterBlocker(blocker: BlockerView): boolean {
        return blocker.kind === 'setup' && /^(Router|Manager) (cannot route|is missing)$/i.test(blocker.title);
    }

    /** Whether a Router setup blocker needs reevaluation even without queued assignment work. */
    private hasRouterBlocker(): boolean {
        return this.blockers.some((blocker) => this.isRouterBlocker(blocker));
    }

    /** Publish the Router probe's result and schedule a repair only during actual engine work. */
    private async routerProblem(probe: RouterProbe): Promise<string | undefined> {
        if (probe.kind === 'missing') {
            const recheckAt = this.loopWait('router-setup', WAITING_POLICIES.setup, { cause: probe.reason, conditions: `${probe.reason}:${this.toolConditions()}` }).nextAt;
            this.setBlocker({ kind: 'setup', title: 'Router is missing', reason: probe.reason, action: 'Fixer restores the missing core agent; work with known agents can continue.', recheckAt, automatic: true });
            if (this.claimable) await this.scheduleRepair({ key: 'router-bootstrap', origin: 'maintenance: router bootstrap', title: projectText(this.settings.projectLanguage, 'repairRouter', { router: 'Router' }), description: 'Router is missing or not usable as a core agent. Restore the required Router Book from the engine template, keeping existing project instructions and explicit MODEL constraints. Do not overwrite or migrate user-owned Books without respecting their policy.', links: [], fingerprint: probe.reason });
            return probe.reason;
        }
        if (probe.route.kind === 'routable') {
            this.loopWaits.delete('router-setup');
            if (this.hasRouterBlocker()) this.clearBlocker('setup');
            return undefined;
        }
        if (this.claimable) await this.routerBootstrapProblem(probe.name, probe.route);
        return probe.route.reason;
    }

    /** Explanation of the most recent idle reason (discovery). */
    private idleReason?: string;

    /** Evaluates readiness of every task and updates the queue view. */
    private async evaluate(routing = new QueueRouting(this.routing, this.tasksDirectory, this.timeZone)): Promise<EvaluatedTask[]> {
        const queue = await this.readQueue();
        for (const problem of queue.problems) this.logOnce(problem, 'warning');
        const blockers = await this.state.readBlockers();
        // Checkpointed tasks wait for their person (a chat) until resumed, even once answered (resumption restores them first).
        const parkedRecords = await this.state.readParked();
        this.waitingWork = parkedRecords.length;
        const { awaitingUser, integrations, prerequisites } = parkedReadiness(parkedRecords);
        this.decisionInventory = await this.decisions.list();
        for (const decision of this.decisionInventory) if (decision.status === 'pending') for (const task of decision.tasks) {
            const key = nameKey(task);
            if (!awaitingUser.has(key)) awaitingUser.set(key, DECISION_WAIT);
        }
        const legacyQuestions = parkedRecords.some((record) => record.phase === 'awaiting-user' && record.waitingChat && record.waitingChatMessage === undefined)
            ? new Set((await this.chats.outstandingRequests().catch(() => [])).map(({ id }) => id))
            : new Set<string>();
        const waitingForTask = taskWaits(parkedRecords, legacyQuestions);
        const uncommitted = new Set<string>();
        if (this.commitMode && this.repositoryRoot) {
            const dirty = await captureSnapshot({ project: this.options.project, repositoryRoot: this.repositoryRoot }, new Set());
            for (const path of Object.keys(dirty)) uncommitted.add(resolve(this.options.project.root, path));
        }
        const routingBlocks = new Map(Object.entries(await this.state.readRoutingBlocks()));
        const activations = await this.state.readActivations();
        for (const task of queue.tasks) {
            if (isRecurring(task) && activations[task.key] === undefined) activations[task.key] = await this.state.ensureActivation(task.key, Date.now());
        }
        const routeCache = new Map<string, RouteResolution>();
        const route = async (task: Task): Promise<RouteCheck> => {
            if (routing.isObsoleteAssignment(task)) return { kind: 'routable' };
            const resolution = await routing.route(task);
            routeCache.set(task.ref, resolution);
            if (resolution.kind === 'routable') return { kind: 'routable' };
            return resolution;
        };
        const active = await this.state.readActiveRecords();
        const activeKeys = new Set([...active.map((record) => record.taskKey || normalizeAgentName(record.taskTitle)), ...this.claimedKeys]);
        const protectedKeys = new Set([...activeKeys, ...parkedRecords.map((record) => record.taskKey || nameKey(record.taskTitle))]);
        const assignmentFor = await routing.assignments(queue.tasks, protectedKeys, uncommitted);
        const evaluated = await evaluateQueue(queue.tasks, {
            now: Date.now(),
            timeZone: this.timeZone,
            activeKeys,
            availabilityWaits: new Map(active.flatMap(record => record.availabilityWait && !this.runIsLive(record.runId) ? [[record.taskKey || normalizeAgentName(record.taskTitle), { until: Date.parse(record.availabilityWait.recheckAt), reason: record.availabilityWait.reason }] as const] : [])),
            awaitingUser,
            prerequisites,
            recovery: new Map([...Object.entries(blockers).map(([key, blocker]) => [key, blocker.reason] as const), ...integrations]),
            uncommittedSources: uncommitted,
            activation: (task) => activations[task.key] ?? Date.now(),
            route,
            assignmentFor,
            routingBlocks,
        });
        this.routedAgents = new Map(evaluated.flatMap(({ task }) => {
            const resolution = routeCache.get(task.ref);
            return resolution?.kind === 'routable' ? [[task.key, resolution.selection.agent] as const] : [];
        }));
        this.inventory = evaluated.map(({ task, readiness }) => {
            const resolution = routeCache.get(task.ref);
            const agent = resolution?.kind === 'routable' ? resolution.selection.agent : task.routing.agent;
            const waitingFor = readiness.kind === 'awaiting-user' ? waitingForTask.get(task.key) : undefined;
            return {
                ref: task.ref,
                title: task.title,
                readiness: readiness.kind,
                reason: readiness.reason,
                priority: task.priority.value,
                priorityText: task.priority.raw ? describePriority(task.priority) : undefined,
                agent,
                model: task.routing.model.explicit ? formatModelContent(task.routing.model) : undefined,
                until: readiness.kind === 'waiting-until' ? new Date(readiness.until).toISOString() : readiness.kind === 'needs-assignment' && readiness.ahead?.until ? new Date(readiness.ahead.until).toISOString() : undefined,
                repeat: task.repeatRaw,
                lastDone: task.doneStamps.filter((stamp) => !stamp.startsWith('unknown')).at(-1)?.split(/\s+/)[0],
                doneCount: task.doneStamps.length,
                source: task.source.relativePath,
                origin: task.origin,
                // Purpose and core provenance are independent descriptive properties (presentation only).
                ...(task.purpose ? { purpose: task.purpose } : {}),
                ...(agent && isCoreAgent(agent) ? { core: true } : {}),
                ...(waitingFor ? { waitingFor } : {}),
                ...(readiness.kind === 'awaiting-user' && readiness.chat !== 'checkpoint' && readiness.chat !== WALLET_WAIT && readiness.chat !== BROWSER_HANDOFF_WAIT && readiness.chat !== DECISION_WAIT ? { waitingChat: readiness.chat } : {}),
            } satisfies TaskInventoryItem;
        });
        this.queueTotal = evaluated.filter((item) => item.readiness.kind !== 'done' && item.readiness.kind !== 'retired' && item.readiness.kind !== 'cancelled').length;
        this.queueView = evaluated
            .filter((item) => item.readiness.kind !== 'done' && item.readiness.kind !== 'retired' && item.readiness.kind !== 'cancelled')
            .slice(0, 60)
            .map((item) => {
                const resolution = routeCache.get(item.task.ref);
                const waitingFor = item.readiness.kind === 'awaiting-user' ? waitingForTask.get(item.task.key) : undefined;
                return {
                    ref: item.task.ref,
                    title: item.task.title,
                    readiness: item.readiness.kind,
                    reason: item.readiness.reason,
                    priority: item.task.priority.value,
                    priorityText: item.task.priority.raw ? describePriority(item.task.priority) : undefined,
                    agent: resolution?.kind === 'routable' ? resolution.selection.agent : item.task.routing.agent,
                    harness: resolution?.kind === 'routable' ? resolution.selection.harness : undefined,
                    model: resolution?.kind === 'routable' ? resolution.selection.model : undefined,
                    source: item.task.source.relativePath,
                    until: item.readiness.kind === 'waiting-until' ? new Date(item.readiness.until).toISOString() : undefined,
                    origin: item.task.origin,
                    // Presentation only: views mute supporting operational work.
                    ...(item.task.purpose ? { purpose: item.task.purpose } : {}),
                    // What an awaiting task waits for (its attention is that request's, never a second occurrence).
                    ...(waitingFor ? { waitingFor } : {}),
                    ...(item.readiness.kind === 'awaiting-user' && item.readiness.chat === WALLET_WAIT ? { waitingWallet: true as const } : {}),
                    ...(item.readiness.kind === 'awaiting-user' && item.readiness.chat !== 'checkpoint' && item.readiness.chat !== WALLET_WAIT && item.readiness.chat !== BROWSER_HANDOFF_WAIT && item.readiness.chat !== DECISION_WAIT ? { waitingChat: item.readiness.chat } : {}),
                };
            });
        this.touch();
        return evaluated;
    }

    /** The complete task inventory of the last evaluation (every state; views sort it, execution never does). */
    private inventory: TaskInventoryItem[] = [];

    /** The executing agent each routable task of the last evaluation would run as (task key → agent name). */
    private routedAgents = new Map<string, string>();

    /**
     * Agents holding a started unfinished task (normalized agent → that task's title and the prerequisites it waits
     * for): every active run and every checkpointed one (waiting for the user, Wallet, a resource, a decision or its
     * prerequisite tasks). A wait releases its execution resources, never this reservation; it is rebuilt from the persisted
     * records, so it survives restarts. Chat turns are not tasks and never reserve an agent. The supporting work a
     * checkpointed task waits for is part of its chain, not a second independent task of that agent.
     */
    private async agentReservations(): Promise<Map<string, { readonly holder: string; readonly prerequisites: ReadonlySet<string> }>> {
        const reserved = new Map<string, { readonly holder: string; readonly prerequisites: ReadonlySet<string> }>();
        for (const record of [...(await this.state.readActiveRecords()), ...(await this.state.readParked())]) {
            const agent = record.routing?.agent;
            const prerequisites = new Set(record.phase === 'awaiting-task' ? (record.waitingTasks ?? []).map((name) => nameKey(name)) : []);
            if (agent) reserved.set(normalizeAgentName(parseReferenceValue(agent)?.name ?? agent), { holder: record.taskTitle, prerequisites });
        }
        for (const unit of this.units.values()) {
            for (const key of [unit.agentKey, unit.discoveryAgent]) {
                if (key && !reserved.has(key)) reserved.set(key, { holder: unit.label, prerequisites: new Set() });
            }
        }
        return reserved;
    }

    /** Aggregate scheduler state, sampled without evaluating or triggering any work. */
    public schedulerStatus() {
        const now = Date.now();
        const future = (time?: number): string | null => time !== undefined && Number.isFinite(time) && time > now ? new Date(time).toISOString() : null;
        const service = this.serviceState;
        const nextGoalAt = service === 'running' ? future(this.nextDiscoveryAt) : null;
        const nextTaskAt = service === 'running' ? future(Math.min(...this.inventory.filter((item) => item.readiness === 'waiting-until' && item.until).map((item) => Date.parse(item.until!)).filter((time) => time > now))) : null;
        const wait = this.waitView?.kind;
        const state = service === 'pause' || service === 'pausing' ? 'paused'
            : service !== 'running' ? 'stopping'
            : this.units.size || this.maintenance ? 'working'
            : !this.waitView || wait === 'pacing' ? 'evaluating'
            : this.tools.waiting || wait === 'tools' ? 'waiting-for-tools'
            : this.inventory.some((item) => item.readiness === 'awaiting-user') ? 'waiting-for-user'
            : ['setup', 'workspace', 'recovery', 'persistence', 'quota', 'error-backoff', 'files', 'agent'].includes(wait ?? '') ||
                this.inventory.some((item) => ['blocked', 'failed', 'needs-recovery', 'incompatible', 'needs-assignment', 'assigning', 'not-ready', 'waiting-dependency', 'awaiting-task'].includes(item.readiness)) || this.discoveryState === 'blocked' ? 'blocked'
            : nextGoalAt && (!nextTaskAt || nextGoalAt <= nextTaskAt) ? 'waiting-for-goals'
            : nextTaskAt ? 'waiting-for-task'
            : this.discoveryState === 'waiting-for-goals' ? 'evaluating'
            : this.discoveryState;
        return { state, nextGoalAt, nextTaskAt };
    }

    /** The complete task inventory (refreshed when stale, e.g. while the loop waits). */
    public async taskInventory(): Promise<TaskInventoryItem[]> {
        if (!this.inventory.length && this.catalog) await this.evaluate();
        // Engine-defined system tasks share the same inventory (a kind label and their actual executor, no source).
        const system = this.updater.inventoryItem();
        return system ? [...this.inventory, system] : this.inventory;
    }

    /** Read-only task definitions, readiness, graph and retained run evidence for the App's task projection. */
    public async taskReadSnapshot(includeHistory = false) {
        const [queue, inventory, active, parked, results] = await Promise.all([this.readQueue(), this.taskInventory(), this.state.readActiveRecords(), this.state.readParked(), includeHistory ? this.state.recentResults(Number.MAX_SAFE_INTEGER) : Promise.resolve([])]);
        // In-memory work units are authoritative about live execution; parked records and retained sessions are not.
        const liveTasks = this.activeTaskUnits().flatMap(unit => {
            const work = unit.current;
            if (!work) return [];
            const session = this.sessions.byKey(`task:${unit.owner}`);
            const currentSession = session?.work.kind === 'task' && session.work.run === unit.owner ? session : undefined;
            return [{
                key: parseReferenceValue(work.taskRef)?.normalized ?? nameKey(work.taskTitle),
                phase: work.phase,
                startedAt: work.startedAt,
                waiting: work.wait !== undefined || unit.wait !== undefined,
                sessionState: currentSession?.state,
                latestActivity: currentSession?.latestActivity,
            }];
        });
        return { tasks: queue.tasks.filter(task => !task.shadowedBy), inventory, active: [...active, ...parked.filter(record => !active.some(running => running.runId === record.runId))], results,
            books: this.catalog.index.winners(), agents: this.snapshot().agents, timeZone: this.timeZone, liveTasks };
    }

    /** A Book's source with its revision and detected problems (read-only). */
    public async bookSource(input: BookSourceQuery): Promise<BookSource> {
        return await readBookSource(this.options.project.root, this.catalog, input);
    }

    /**
     * Saves an edited Book source: the exact text (attachments become project assets next to it), checked against the
     * revision the editor started from, never over an executing task's source, committed as its own scoped operation.
     * Problematic content is saved with its warnings and handed to ordinary Fixer repair (pending under pause).
     */
    public async bookSave(
        input: { readonly path: string; readonly text: string; readonly revision: string; readonly segments?: readonly ComposedSegment[] },
        options?: { readonly addressedAgent: string },
    ): Promise<BookSaveOutcome> {
        const outcome = await this.publication.run(async (): Promise<BookSaveOutcome> => {
            const current = await readBookSource(this.options.project.root, this.catalog, { path: input.path });
            if (!current.editable) throw new PtbkError(`${current.path} cannot be edited here.`, { kind: 'usage', reason: current.reason });
            if (current.revision !== input.revision) {
                throw new PtbkError(`${current.path} changed since you opened it.`, { kind: 'conflict', effect: 'Nothing was saved; your draft is kept.', next: ['Reload the source, reconcile your draft and save again.'] });
            }
            const owner = this.ownership.ownerOf(current.path);
            const active = (await this.state.readActiveRecords()).find((record) => record.sourcePath === current.path || record.createdPaths.includes(current.path));
            if (owner || active) {
                throw new PtbkError(`${current.path} belongs to the active work "${owner?.label ?? active!.taskTitle}".`, { kind: 'conflict', effect: 'Nothing was saved; your draft is kept.', next: ['Save again after that work has finished.'] });
            }
            const absolute = resolve(this.options.project.root, current.path);
            let text = input.text;
            let assets: string[] = [];
            if (options) {
                const identity = normalizeAgentName(options.addressedAgent);
                if (current.kind !== 'agent' || normalizeAgentName(current.name) !== identity) {
                    throw new PtbkError('The Book no longer defines the selected agent.', { kind: 'conflict' });
                }
                const draft = agentBookDraft(text, options.addressedAgent);
                const diagnostics = draft.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
                if (diagnostics.length) {
                    throw new PtbkError('The agent draft cannot be saved.', { kind: 'usage', data: { invalidBook: true, diagnostics } });
                }
                text = draft.text;
            }
            if (input.segments?.some((segment) => segment.type === 'attachment')) {
                await validateAttachments(input.segments);
                const directory = join(dirname(absolute), 'assets', basename(absolute).replace(/\.book$/i, ''));
                const materialized = await materializeAttachments(input.segments, { directory, link: (name) => relative(dirname(absolute), join(directory, name)).split(sep).join('/') });
                text = materialized.text;
                assets = materialized.files;
            }
            if (text === current.text) return { path: current.path, saved: false, unchanged: true, revision: current.revision, diagnostics: current.diagnostics };
            if (options) await writeFileAtomic(absolute, text, { mode: (await stat(absolute)).mode & 0o777 });
            else await writeFile(absolute, text);
            await this.refreshContext();
            const saved = await readBookSource(this.options.project.root, this.catalog, { path: current.path });
            let commit: string | undefined;
            if (this.commitMode) commit = await this.commitAuthoring([absolute, ...assets], `Edit ${saved.kind === 'invalid' ? 'Book' : saved.kind} - ${saved.name || current.path}`, saved.kind === 'task' ? { 'Task-Name': saved.name } : saved.kind === 'chat' ? { 'Chat-Name': saved.name } : {});
            else for (const path of [absolute, ...assets]) await this.state.addOwnedUncommitted({ [toProjectRelative(this.options.project.root, path)]: null });
            this.log(`Saved ${current.path}${commit ? ` (${commit.slice(0, 8)})` : ' (uncommitted)'}${saved.diagnostics.length ? ` with ${saved.diagnostics.length} warning(s)` : ''}.`, saved.diagnostics.length ? 'warning' : 'info');
            return { path: current.path, saved: true, commit, revision: saved.revision, diagnostics: saved.diagnostics };
        });
        if (!outcome.saved) return outcome;
        // Detected problems go to the ordinary, deduplicated Fixer repair (created now, executed when work may run). Its
        // task is a publication of its own, so it is created after the save's publication ends; the save itself stands.
        const repair = outcome.diagnostics.length
            ? await this.scheduleHealthCheck(await this.evaluate(), { explicit: true }).catch((error: unknown) => {
                  this.log(`The repair of ${outcome.path} could not be scheduled yet: ${errorMessage(error)}`, 'warning');
                  return false;
              })
            : false;
        this.wake();
        return { ...outcome, repair };
    }

    /**
     * Adds a new agent Book from its source (canonical, or the former plain-name-line syntax, converted), committed as
     * its own scoped operation. A source that declares no agent, has errors, or names an agent that exists is refused
     * with its diagnostics and nothing is written.
     */
    public async agentCreate(source: string): Promise<{ readonly name: string; readonly path: string; readonly commit?: string }> {
        let text = source.replace(/\r\n/g, '\n');
        let document = parseBook(text);
        if (document.kind !== 'agent') {
            const converted = convertLegacyBook(text, 'agents');
            if (converted.kind === 'converted' && converted.entity === 'agent') {
                text = converted.content;
                document = parseBook(text);
            }
        }
        const refuse = (diagnostics: readonly BookDiagnostic[]): never => {
            throw new PtbkError('The agent source is not a valid agent Book.', { kind: 'usage', effect: 'No agent was created.', data: { invalidBook: true, diagnostics } });
        };
        if (document.kind !== 'agent' || !document.name.trim()) refuse([{ line: 1, message: 'The first line must name the agent (AGENT <name>).', severity: 'error' }, ...document.diagnostics]);
        const errors = document.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
        if (errors.length) refuse(errors);
        return await this.publication.run(async () => {
            const taken = await this.freshTakenNames();
            if (taken.has(nameKey(document.name))) refuse([{ line: document.headerLine + 1, message: `A Book named ${document.name} already exists in this project.`, severity: 'error' }]);
            const directory = resolve(this.options.project.root, setting<string>(this.settings, 'paths.agents') ?? 'agents');
            let absolute = join(directory, `${slugify(document.name, 64) || 'agent'}.book`);
            for (let attempt = 2; await pathExists(absolute); attempt++) absolute = join(directory, `${slugify(document.name, 60) || 'agent'}-${String(attempt)}.book`);
            await ensureDirectory(directory);
            await writeFile(absolute, text.endsWith('\n') ? text : `${text}\n`, { flag: 'wx' });
            const path = toProjectRelative(this.options.project.root, absolute);
            let commit: string | undefined;
            if (this.commitMode) commit = await this.commitAuthoring([absolute], `Add agent - ${document.name}`);
            else await this.state.addOwnedUncommitted({ [path]: null });
            await this.refreshContext();
            this.log(`Added the agent ${document.name} (${path})${commit ? ` (${commit.slice(0, 8)})` : ' (uncommitted)'}.`);
            this.wake();
            return { name: document.name, path, ...(commit ? { commit } : {}) };
        });
    }

    /**
     * Removes a project agent's Book (its history stays in Git), committed as its own scoped operation. Core and engine
     * agents, and an agent whose Book belongs to active work, are refused.
     */
    public async agentRemove(reference: string): Promise<{ readonly name: string; readonly path: string; readonly commit?: string }> {
        return await this.publication.run(async () => {
            const current = await readBookSource(this.options.project.root, this.catalog, { reference });
            if (current.kind !== 'agent') throw new PtbkError(`${reference} is not an agent of this project.`, { kind: 'not-found' });
            if (!current.editable) throw new PtbkError(`${current.name} is not a project agent.`, { kind: 'unsupported', data: { engineOwned: true } });
            const owner = this.ownership.ownerOf(current.path);
            const active = (await this.state.readActiveRecords()).find((record) => record.sourcePath === current.path);
            if (owner || active) throw new PtbkError(`${current.path} belongs to the active work "${owner?.label ?? active!.taskTitle}".`, { kind: 'conflict', effect: 'Nothing was removed.' });
            const absolute = resolve(this.options.project.root, current.path);
            await rm(absolute);
            let commit: string | undefined;
            if (this.commitMode) commit = await this.commitAuthoring([absolute], `Remove agent - ${current.name}`);
            await this.refreshContext();
            this.log(`Removed the agent ${current.name} (${current.path})${commit ? ` (${commit.slice(0, 8)})` : ' (uncommitted)'}.`);
            this.wake();
            return { name: current.name, path: current.path, ...(commit ? { commit } : {}) };
        });
    }

    /** Normalized names of every Book plus queued tasks (new generated tasks and chats get distinct names). */
    private async takenNames(): Promise<Set<string>> {
        const names = this.catalog.index.names();
        for (const task of (await this.readQueue()).tasks) names.add(task.key);
        return names;
    }

    /** Reads the executable queue with the shared Book index (same-name Books shadow queued copies). */
    private async readQueue(): Promise<Awaited<ReturnType<typeof readTaskQueue>>> {
        return await readTaskQueue({ root: this.options.project.root, tasksDirectory: this.tasksDirectory, explicit: Boolean(this.options.tasksDirectory), timeZone: this.timeZone, index: this.catalog?.index });
    }

    /** The shared routing context of this engine's live catalog, tools and settings. */
    private get routing(): RoutingContext {
        return { catalog: this.catalog, pool: this.pool, settings: this.settings };
    }

    /** Routes a task (no model call). */
    private async route(task: Task, allowDefaultAssignment = false): Promise<RouteResolution> {
        return await resolveRoute(task, this.routing, { allowDefaultAssignment });
    }

    /** Uncommitted project paths not owned by ptbk (relative). */
    private async unrelatedChanges(): Promise<string[]> {
        if (!this.repositoryRoot) return [];
        // Files active or checkpointed work owns are its own changes in progress, never "unrelated".
        const dirty = await captureSnapshot({ project: this.options.project, repositoryRoot: this.repositoryRoot }, new Set([...this.authoredPaths, ...this.ownership.heldByOthers(undefined), ...this.unattributed]));
        // Explicit no-commit writes stay owned only within no-commit operation; committed operation must reconcile them.
        const owned = this.commitMode ? {} : await this.state.readOwnedUncommitted();
        return Object.entries(dirty)
            .filter(([path, hash]) => owned[path] === undefined || (owned[path] !== hash && owned[path] !== null))
            .map(([path]) => path);
    }

    /** Execution environment of one run inside a unit (its events update that unit's view). */
    private environment(task: Task, unit: WorkUnit): ExecutionEnvironment {
        if (!this.repositoryRoot) throw new PtbkError('The project is not in a Git working tree.', { kind: 'setup', next: ['Run `ptbk init`.'] });
        this.ownedWork = this.ownedWork.signal.aborted && !this.stopRequested ? new AbortController() : this.ownedWork;
        const label = task.title;
        return {
            project: this.options.project,
            settings: this.settings,
            catalog: this.catalog,
            pool: this.pool,
            ...(unit.context?.acquired ? { acquiredTool: unit.context.acquired } : {}),
            state: this.state,
            chats: this.chats,
            takenNames: () => this.catalog.index.names(),
            repositoryRoot: this.repositoryRoot,
            instanceId: this.options.instanceId,
            commit: this.commitMode,
            questionsAllowed: setting<boolean>(this.settings, 'execution.isQuestionsEnabled'),
            timeZone: this.timeZone,
            tasksDirectory: this.tasksDirectory,
            signal: AbortSignal.any([this.ownedWork.signal, unit.interrupt.signal]),
            forceSignal: this.ownedWork.signal,
            interruptSignal: unit.interrupt.signal,
            sessions: this.sessions,
            env: this.options.env,
            hooks: {
                instructions: (evidence, changes, source) => {
                    const session = unit.owner ? this.sessions.byKey(`task:${unit.owner}`)?.handle : undefined;
                    const reason = evidence === 'delivered' ? 'The harness accepted the turn that contains it.' : evidence === 'applied' ? 'The turn that received it completed.' : 'The turn that received it ended without completing; whether it took effect is unknown.';
                    void this.taskControlStore.advance(source, changes, session, evidence, reason).catch(() => undefined);
                },
                emit: (event) => {
                    if (event.type === 'activity') this.log(event.text, event.level);
                    else if (event.type === 'phase' && unit.current) {
                        const phase: Phase = event.phase === 'repairing' ? 'repairing' : event.phase === 'awaiting-user' ? 'awaiting-user' : (event.phase as Phase);
                        this.updateUnit(unit, { phase, detail: event.detail, agent: agentView(unit.current.agent.name, phase === 'awaiting-user' ? 'waiting-user' : 'working') });
                    } else if (event.type === 'attempt') this.updateUnit(unit, { attempt: event.attempt, attemptBudget: event.budget });
                    else if (event.type === 'model') this.updateUnit(unit, { model: event.model, modelSource: 'reported' });
                    else if (event.type === 'consultation') {
                        this.recordUse(unit, event.state === 'started' ? { id: `consultation:${event.id}`, state: 'started', record: event.acquired } : { id: `consultation:${event.id}`, state: 'finished' });
                        if (!unit.context) return;
                        const consultations = unit.context.consultations;
                        if (event.state === 'started') {
                            consultations.push(executionContextView({ role: 'consultation', agent: event.advisor, by: event.by, harness: event.harness, tool: event.tool, model: event.model, state: 'active' }));
                            if (consultations.length > 8) consultations.splice(0, consultations.length - 8);
                        } else {
                            const index = consultations.map((item) => item.agent === event.advisor && item.state === 'active').lastIndexOf(true);
                            if (index >= 0) consultations[index] = { ...consultations[index]!, state: 'finished' };
                        }
                        this.touch();
                    }
                },
                wait: async (ms, info) => await this.unitWait(unit, ms, { kind: info.kind, reason: info.reason, skippable: true }),
                pendingBrowserHandoff: () => this.options.browserHandoffs?.pending(unit.owner),
                browserHandoff: (id) => this.options.browserHandoffs?.wait(id),
                gitLock: (action) => this.gitMutex.run(action),
                // Engine-authored files and every file another run owns are never attributed to this run.
                excludedPaths: () => new Set([...this.authoredPaths, ...this.ownership.heldByOthers(unit.owner)]),
                decisionContext: agent => this.decisions.contextFor(agent, task.title),
                decisionBlockers: () => this.decisions.blocking(task.title),
                decisionSettled: names => this.decisions.settled(names),
                decisionFeedback: names => this.decisions.feedback(names),
                extraTools: (context) => [
                    this.decisions.tool({ agent: context.agent, task: task.title, chat: chatOriginOf(task.origin), methodology: JSON.stringify(context.methodology) }, context.onDecisionWait),
                    ...this.integrations.tools({ ...context, task: task.source.relativePath }),
                    // External mutations are recorded durably by the engine, whatever trace policy applies.
                    ...this.actions.tools({ taskName: task.title, source: task.source.relativePath, occurrence: context.occurrence, agent: context.agent, attempt: context.attempt, trace: context.trace.relativeDirectory, ...(context.methodology ? { methodology: context.methodology } : {}) }, { session: () => (unit.owner ? this.sessions.byKey(`task:${unit.owner}`)?.handle : undefined) }),
                    ...(this.options.extraTools?.(task, { ...context, work: unit.browserWork }) ?? []),
                ],
                actionContext: async () => await this.actions.taskContext(task.source.relativePath).catch(() => undefined),
                walletAction: (id) => this.waitAction(id),
                finalizeEvidence: this.options.finalizeEvidence ? async (trace) => await this.options.finalizeEvidence!(task, trace) : undefined,
                beforeCommit: async () => void (await this.sync.request('pre-commit')),
                attribute: async (changed, evidence) => await this.attributeChanges(unit, label, changed, evidence.reported),
                own: (paths) => void this.ownership.tryAcquire(unit.owner, label, paths),
                edited: (paths) => this.reportedEdits(unit, label, paths),
                claimFiles: async (paths) => await this.claimFiles(unit, label, paths),
                createPrerequisite: async (input) => await this.createPrerequisiteTask(input),
                turn: (state) => (state === 'begin' ? this.turns.begin(unit.owner) : this.turns.end(unit.owner)),
                ownedFiles: () => this.ownership.owned(unit.owner),
                foreignChanges: () => this.foreignChanges(unit),
                waitForForeign: async (signal) => {
                    const deadline = Date.now() + FOREIGN_SETTLE_MS;
                    unit.checkWaitingSince ??= Date.now();
                    this.updateUnit(unit, { detail: 'check waits for other work to settle' });
                    try {
                        while (this.foreignChanges(unit, { blocking: true }).length && Date.now() < deadline && !signal.aborted) await new Promise((resolvePromise) => setTimeout(resolvePromise, 2_000));
                    } finally {
                        unit.checkWaitingSince = undefined;
                    }
                },
            },
        };
    }

    // ── Starting work ────────────────────────────────────────────────────────

    /** Claims of tasks deferred after a setup problem (task key → epoch ms), so a blocked claim is not retried at once. */
    private readonly claimDeferred = new Map<string, number>();

    /** Starts the selected task (or its Router prerequisite) inside its unit. */
    private async startTask(next: SelectedTask, unit: WorkUnit, allowDefaultAssignment = false): Promise<void> {
        const task = next.task;
        if ((await this.decisions.blocking(task.title)).length) return;
        if (next.readiness.kind === 'needs-assignment') {
            await this.assign(task, next.rank, unit);
            return;
        }
        const assignment = workKindOf(task) === 'assignment';
        const targetRef = assignment ? originTarget(task) : undefined;
        const target = targetRef ? findTask((await this.readQueue()).tasks, targetRef).task : undefined;
        // A saved assignment must not mutate a target that started while routing was unavailable.
        if (target) {
            const protectedKeys = new Set([...this.claimedKeys, ...(await this.state.readActiveRecords()).map((record) => record.taskKey || nameKey(record.taskTitle)), ...(await this.state.readParked()).map((record) => record.taskKey || nameKey(record.taskTitle))]);
            if (protectedKeys.has(target.key)) {
                this.claimDeferred.set(task.key, Date.now() + 5_000);
                return;
            }
            if (QueueRouting.isSimpleAssignment(task) && QueueRouting.targetClosed(target)) {
                if (!this.claimable) return;
                if (!this.ownership.tryAcquire(unit.id, task.title, [task.source.path, target.source.path]).ok) {
                    this.claimDeferred.set(task.key, Date.now() + 5_000);
                    return;
                }
                try {
                    const queue = await this.readQueue();
                    const current = findTask(queue.tasks, task.ref).task;
                    const currentTarget = findTask(queue.tasks, target.ref).task;
                    if (this.claimable && current?.source.fileHash === task.source.fileHash && QueueRouting.isSimpleAssignment(current) && currentTarget && QueueRouting.targetClosed(currentTarget)) {
                        await this.completeWithoutModel(task, `Skipped assignment: ${target.ref} is already closed; no routing is needed.`);
                    }
                } finally { this.ownership.release(unit.id); }
                return;
            }
        }
        const route = await this.route(task, allowDefaultAssignment || assignment);
        if (route.kind !== 'routable') return;
        const item = await this.buildWorkItem(task, route, { slot: next.readiness.kind === 'ready' ? next.readiness.slot : undefined });
        if (!item) return;
        await this.execute(item, unit, target ? [target.source.path] : []);
    }

    /**
     * Builds the work item of a task according to its provenance (assignment, learning, discovery, ordinary).
     */
    private async buildWorkItem(task: Task, route: Extract<RouteResolution, { kind: 'routable' }>, extra: { slot?: number; createdPaths?: string[]; resume?: ActiveRecord }): Promise<WorkItem | undefined> {
        const kind = workKindOf(task);
        const base = { task, route, slot: extra.slot, createdPaths: extra.createdPaths ?? [], resume: extra.resume };
        if (kind === 'assignment') {
            const targetRef = originTarget(task);
            return {
                ...base,
                kind: 'assignment',
                // Routing decisions never spawn learning work: it would need routing itself (an unbounded loop).
                learning: false,
                extraPrompt: await this.assignmentInstructions(targetRef),
                validateReport: async (report, changed) => {
                    const queue = await this.readQueue();
                    const target = targetRef ? findTask(queue.tasks, targetRef).task : undefined;
                    if (!target) return { ok: true };
                    const unexpected = changed.filter((path) => path !== task.source.relativePath && path !== target.source.relativePath && !base.createdPaths.some((created) => toProjectRelative(this.options.project.root, created) === path));
                    if (unexpected.length) return { ok: false, feedback: `Assignment work must not edit files, but these changed: ${unexpected.join(', ')}. Revert them and report only the routing decision.` };
                    const validation = await validateAssignment(report.data, { target, context: this.routing });
                    if (!validation.ok) return validation;
                    const decision = validation.decision;
                    if (decision.kind === 'impossible') {
                        // The target stays unfinished and blocked; Fixer gets a separate ordinary repair task.
                        return { ok: true, apply: async () => await this.recordImpossibleRouting(target, `Router found no compatible agent/combination: ${decision.reason}`) };
                    }
                    return {
                        ok: true,
                        apply: async () => {
                            await applyAssignment(target, decision);
                            this.log(`Router routed "${target.title}": ${decision.agent ? `TASK AGENT ${decision.agent}, ` : ''}MODEL ${formatModelRow(decision.model)}`);
                            return [target.source.path];
                        },
                    };
                },
            };
        }
        if (kind === 'learning') {
            const match = /\bby\s+(@\S+|\{[^{}]+\})/.exec(task.origin ?? '');
            const learnerRef = match?.[1];
            const learner = learnerRef ? await resolveEffectiveAgent(this.catalog, learnerRef) : undefined;
            const teacher = await this.catalog.resolve('@Teacher');
            if (teacher.kind === 'agent' && learningPolicyOf(teacher.definition.document).open) {
                this.setBlocker({ kind: 'configuration', title: 'Teacher is open', reason: 'Teacher must end with CLOSED; an open Teacher would teach itself endlessly. Learning tasks wait until it is fixed.', action: `Add CLOSED as the last line of ${teacher.definition.relativePath}.` });
                this.claimDeferred.set(task.key, Date.now() + BLOCKER_RECHECK_MS);
                return undefined;
            }
            if (!learner?.definition || !learner.learning.open) {
                await this.completeWithoutModel(task, `Skipped: ${learner?.name ?? learnerRef ?? 'the agent'} is ${learner?.definition ? 'CLOSED' : 'not an editable project agent'}; no learning change is permitted.`);
                return undefined;
            }
            const agentPath = learner.definition.relativePath;
            const evidence = await this.learningEvidence(task);
            return {
                ...base,
                kind: 'learning',
                learning: false,
                extraPrompt: learningPrompt({ learner, agentPath, evidence }),
                validateReport: async (_report, changed) => {
                    const unexpected = changed.filter((path) => path !== agentPath && path !== task.source.relativePath);
                    return unexpected.length ? { ok: false, feedback: `Learning work may only edit ${agentPath}; revert changes to ${unexpected.join(', ')}.` } : { ok: true };
                },
            };
        }
        if (kind === 'discovery') {
            const tasksRelative = toProjectRelative(this.options.project.root, this.tasksDirectory);
            const recent = (await this.state.recentResults(30)).filter((result) => result.outcome === 'completed').map((result) => result.title);
            const existing = (await this.readQueue()).tasks.filter((other) => !other.shadowedBy && other.key !== task.key);
            const outstanding = existing.filter((other) => other.status === 'todo' || other.status === 'not-ready' || other.repeatMs)
                .map((other) => `${other.title} (${other.status}${other.routing.agent ? ', ' + other.routing.agent : ''}${other.afterRaw ? ', after ' + other.afterRaw : ''}${other.repeatRaw ? ', repeat ' + other.repeatRaw : ''})`);
            const resumedOwnPaths = new Set(extra.resume?.ownedFiles ?? []);
            const existingPaths = new Set(existing.map((other) => other.source.relativePath).filter((path) => !resumedOwnPaths.has(path) || path in (extra.resume?.preSnapshot ?? {})));
            const newTasks = (changed: readonly string[]): string[] =>
                changed.filter((path) => path !== task.source.relativePath && path.startsWith(`${tasksRelative}/`) && !path.slice(tasksRelative.length + 1).includes('/') && /\.book$/i.test(path));
            return {
                ...base,
                kind: 'discovery',
                learning: (changed) => newTasks(changed).length > 0,
                extraPrompt: discoveryPrompt({ agent: route.agent, tasksDirectory: tasksRelative, recentTitles: recent, outstanding, creationStamp: creationTimestamp(Date.now(), this.timeZone) }),
                validateReport: async (_report, changed) => {
                    const permitted = new Set<string>();
                    for (const path of newTasks(changed).filter((path) => !existingPaths.has(path))) {
                        const absolute = resolve(this.options.project.root, path);
                        if (this.repositoryRoot && (await readAtHead(this.repositoryRoot, absolute)) !== undefined) continue;
                        const source = await readFile(absolute, 'utf8').catch(() => undefined);
                        if (source !== undefined && parseBook(source).kind === 'task') permitted.add(path);
                    }
                    const unexpected = changed.filter((path) => path !== task.source.relativePath && !permitted.has(path));
                    return unexpected.length ? { ok: false, feedback: `Goal discovery may only create new task Books; revert edits to ${unexpected.join(', ')}.` } : { ok: true };
                },
            };
        }
        return { ...base, kind: 'task', learning: true };
    }

    /** Router instructions for a target. */
    private async assignmentInstructions(targetRef: string | undefined): Promise<string> {
        const queue = await this.readQueue();
        const target = targetRef ? findTask(queue.tasks, targetRef).task : undefined;
        if (!target) return `## Assignment work\n\nThe target ${targetRef ?? '(unknown)'} no longer exists. Report done with a summary saying so; change nothing.`;
        return await assignmentPrompt({ target, context: this.routing });
    }

    /** Evidence for a learning task: the trace and summary of the parent result. */
    private async learningEvidence(task: Task): Promise<string | undefined> {
        const parent = task.parent;
        const results = await this.state.recentResults(200);
        const result = results.find((item) => item.taskRef === parent || (parent && item.taskRef === parent.replace(/^#/, '')));
        const tracePath = /Evidence:\s*(\S+)/.exec(task.notes.join('\n'))?.[1] ?? result?.trace;
        const parts: string[] = [];
        const chatName = /^learning from chat\s+\{([^{}]+)\}/i.exec(task.origin ?? '')?.[1];
        const chat = chatName ? await this.chats.find(chatName) : undefined;
        if (chatName) {
            parts.push(
                chat
                    ? `Chat {${chat.chat.name}} (${chat.relativePath}):\n${chat.chat.messages.map((message) => `${message.sender} (${message.at}):\n${message.text}`).join('\n\n').slice(-30_000)}`
                    : `The chat {${chatName}} is no longer available.`,
            );
        }
        if (result) parts.push(`Result: ${result.outcome} after ${result.attempts} attempt(s); summary: ${result.summary}; commit: ${result.commit ?? 'none'}`);
        if (tracePath) {
            try {
                const trace = await readFile(resolve(this.options.project.root, tracePath), 'utf8');
                parts.push(`Trace ${tracePath} (excerpt):\n${trace.slice(-20_000)}`);
            } catch {
                parts.push(`Trace ${tracePath} is no longer available.`);
            }
        }
        return parts.length ? parts.join('\n\n') : undefined;
    }

    /**
     * Creates and executes Router's prerequisite of a task whose agent or concrete execution is not determined.
     * Router must be directly runnable; an incomplete bootstrap is a bounded setup problem, never a Router chain.
     */
    private async assign(target: Task, priority: number, unit: WorkUnit, options: { readonly createdPaths?: readonly string[] } = {}): Promise<void> {
        if (!this.claimable) return;
        const router = await routerAgent(this.catalog);
        if (!router) {
            const needsConversion = Boolean(this.catalog.index.winnerOf('router')?.document.legacy || this.catalog.index.winnerOf('manager')?.document.legacy);
            this.setBlocker({
                kind: 'setup',
                title: 'Router is missing',
                reason: needsConversion ? 'The core agent Router uses former Book syntax, so missing routing cannot be assigned.' : 'The core agent Router (agents/.core/router.book) is not available, so missing routing cannot be assigned.',
                action: needsConversion ? 'Run `ptbk migrate` to convert Books in former syntax.' : 'Restart the service or run `ptbk init` to restore core agents.',
            });
            this.claimDeferred.set(target.key, Date.now() + BLOCKER_RECHECK_MS);
            return;
        }
        if (router.legacy) this.logOnce('Manager is the former name of Router: it routes until the project migration converts agents/.core/manager.book into router.book.', 'info');
        let reservedPath: string | undefined;
        try {
            const created = await createAssignmentTask({
                target, tasksDirectory: this.tasksDirectory, router: router.name, priority, language: this.settings.projectLanguage, timeZone: this.timeZone, taken: await this.takenNames(),
                reservePath: (path) => { reservedPath = path; this.authoredPaths.add(path); },
            });
            const routerTask = readTaskBook({ source: await readFile(created.path, 'utf8'), path: created.path, relativePath: toProjectRelative(this.options.project.root, created.path), order: 0, timeZone: this.timeZone })!;
            const route = await this.route(routerTask, true);
            if (route.kind !== 'routable') {
                const { rm } = await import('node:fs/promises');
                await rm(created.path, { force: true });
                await this.routerBootstrapProblem(router.name, route);
                return;
            }
            if (this.hasRouterBlocker()) this.clearBlocker('setup');
            this.log(`Routing "${target.title}": ${router.name} prerequisite {${created.name}} (${toProjectRelative(this.options.project.root, created.path)})`);
            // Local evidence of the target (its own versioned trace is written when the target itself executes).
            await (await TaskTrace.open(this.options.project, { name: target.title, source: target.source.relativePath })).event('assignment-requested', { routerTask: created.name, routerSource: toProjectRelative(this.options.project.root, created.path) }, { local: true });
            const item = await this.buildWorkItem(routerTask, route, { createdPaths: [created.path, ...(options.createdPaths ?? [])] });
            // Router changes the target's source: its run owns that file too.
            if (item) await this.execute({ ...item, relatedTaskNames: [target.title] }, unit, [target.source.path]);
        } finally {
            if (reservedPath) this.authoredPaths.delete(reservedPath);
        }
    }

    /**
     * Router cannot run itself (no concrete MODEL, or no tool serves it): a visible setup problem and one ordinary
     * Fixer repair task that resolves its own compatible execution independently of Router. Assignment work waits
     * meanwhile (bounded), but tasks with a known agent can continue.
     */
    private async routerBootstrapProblem(router: string, route: Exclude<RouteResolution, { kind: 'routable' }>): Promise<void> {
        if (route.kind === 'blocked' && route.availability) {
            // An exhausted provider is not a broken Router Book and must not spawn redundant Fixer work.
            const recheckAt = route.availability.recheckAt;
            this.setBlocker({ kind: 'harness', title: 'Routing waits for a harness', reason: route.reason, recheckAt, automatic: true });
            if (recheckAt) this.nextKnownTime = Math.min(this.nextKnownTime ?? Infinity, Date.parse(recheckAt));
            return;
        }
        const reason = route.kind === 'needs-assignment' ? `${router} has no concrete MODEL, so it would have to route itself (${route.reason})` : `${router} cannot run: ${route.reason}`;
        // Problems in Router's definition chain (often an inherited Book such as Adam) are repaired where they are.
        const definition = await resolveEffectiveAgent(this.catalog, toReference(router));
        const bootstrap = await completeWithDefaults(definition.model, this.routing);
        const example = bootstrap.row ? `MODEL ${formatModelRow(bootstrap.row)}` : 'a concrete compatible MODEL';
        const broken = [...new Set(definition.diagnostics.filter((diagnostic) => diagnostic.severity === 'error' && diagnostic.path).map((diagnostic) => diagnostic.path))];
        const books = broken.join(', ');
        const action = broken.length ? `Fix the problems in ${books} (${router} inherits them); Fixer repairs them automatically.` : `Give agents/.core/${router.toLowerCase()}.book ${example}; Fixer repairs it automatically.`;
        // Fixer repairs it through the common repair path; it is inspectable, not a question for the operator.
        const recheckAt = this.loopWait('router-setup', WAITING_POLICIES.setup, { cause: reason, conditions: `${reason}:${this.toolConditions()}` }).nextAt;
        this.setBlocker({ kind: 'setup', title: `${router} cannot route`, reason, action, recheckAt, automatic: true });
        this.logOnce(`${reason}. Routing waits for repair (no Router chain is created).`, 'warning');
        await this.scheduleRepair({
            key: `router-bootstrap`,
            origin: 'maintenance: router bootstrap',
            title: projectText(this.settings.projectLanguage, 'repairRouter', { router }),
            description: [
                `${reason}. Router must be directly runnable with an already concrete MODEL (harness, model, thinking level where the harness has one, and endpoint) from the usable tools, so it never needs to route itself.`,
                broken.length
                    ? `The cause is in ${books}: every agent inherits the Books of its FROM chain (Adam by default), so these problems stop ${router} and the agents sharing them. Fix them where they are, keeping each Book's intent; for example, rewrite a prose MODEL as field=value alternatives and keep any further preference as a RULE. Do not change ${router}'s own MODEL to work around them. If the user explicitly restricted the execution, keep that restriction and consult your team as your instructions direct.`
                    : `Edit only the MODEL of ${router}'s Book (agents/.core/${router.toLowerCase()}.book), keeping its customized instructions, for example \`${example}\`. If the user explicitly restricted the execution, keep that restriction and consult your team as your instructions direct.`,
            ].join('\n\n'),
            links: [],
            fingerprint: reason,
        });
    }

    /**
     * Records a judged or deterministic impossibility for a task (blocked until its source changes) and creates one
     * separate Fixer repair task; returns the created paths for the current result commit.
     */
    private async recordImpossibleRouting(target: Task, reason: string): Promise<string[]> {
        await this.state.setRoutingBlock(target.key, { reason, sourceHash: target.source.fileHash, at: new Date().toISOString() });
        const created = await this.scheduleRepair({ key: `routing ${target.key}`, origin: `maintenance: impossible execution of ${target.ref}`, title: projectText(this.settings.projectLanguage, 'repairExecution', { task: target.title }), description: impossibleDescription(target, reason), links: [target.ref], fingerprint: `${target.source.fileHash} ${reason}`, commit: false });
        this.log(`"${target.title}" stays blocked: ${reason}${created ? ` Fixer repairs it in {${created.name}}.` : ''}`, 'warning');
        return created ? [created.path] : [];
    }

    /**
     * Schedules one ordinary Fixer repair task per condition (deduplicated by its fingerprint across retries and
     * restarts). Returns the created task, or undefined when an equivalent repair exists or Fixer is unavailable.
     */
    private async scheduleRepair(input: { readonly key: string; readonly origin: string; readonly title: string; readonly description: string; readonly links: readonly string[]; readonly fingerprint: string; readonly model?: import('../book/model.js').ModelRow; readonly commit?: boolean }): Promise<{ path: string; name: string } | undefined> {
        const fixer = await this.catalog.resolve('@Fixer');
        if (fixer.kind !== 'agent') {
            this.logOnce(`Fixer is unavailable, so "${input.title}" stays visible until it is repaired manually.`, 'warning');
            return undefined;
        }
        const repairs = await this.state.readRepairs();
        const fingerprint = shortHash(input.fingerprint, 16);
        const queue = await this.readQueue();
        const unfinished = queue.tasks.some((task) => task.origin === input.origin && !['done', 'failed', 'cancelled', 'retired'].includes(task.status));
        if (unfinished || repairs[input.key]?.fingerprint === fingerprint) return undefined;
        const created = await createRepairTask({ tasksDirectory: this.tasksDirectory, title: input.title, description: input.description, origin: input.origin, links: input.links, model: input.model, timeZone: this.timeZone, taken: await this.takenNames() });
        await this.state.writeRepairs({ ...repairs, [input.key]: { fingerprint, task: created.name, at: new Date().toISOString() } });
        if (input.commit !== false) {
            if (this.commitMode) await this.commitAuthoring([created.path], `Add task - ${created.name}`, { 'Task-Name': created.name }).catch(() => undefined);
            else await this.state.addOwnedUncommitted({ [toProjectRelative(this.options.project.root, created.path)]: null });
            this.log(`Fixer will repair: {${created.name}}.`, 'warning');
            this.wake();
        }
        return created;
    }

    /**
     * Creates Fixer repair tasks for tasks with no compatible execution (their source and evidence linked); returns
     * whether one was created (the agenda reevaluates before claiming).
     */
    private async scheduleRoutingRepairs(evaluated: readonly EvaluatedTask[]): Promise<boolean> {
        // Only a stable, valid configuration with usable tools can prove an impossibility (never a transient read).
        if (!this.claimable || this.tools.waiting || this.settings.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && !diagnostic.location.startsWith('--'))) return false;
        let created = false;
        for (const { task, readiness } of evaluated) {
            if (readiness.kind !== 'incompatible' || task.source.kind !== 'book' || task.shadowedBy || /^maintenance:/i.test(task.origin ?? '')) continue;
            const repair = await this.scheduleRepair({ key: `routing ${task.key}`, origin: `maintenance: impossible execution of ${task.ref}`, title: projectText(this.settings.projectLanguage, 'repairExecution', { task: task.title }), description: impossibleDescription(task, readiness.reason), links: [task.ref], fingerprint: `${task.source.fileHash} ${readiness.reason}` });
            created ||= Boolean(repair);
        }
        return created;
    }

    /**
     * Routing of resumed work: its current source, or the execution it was already using when the source has not been
     * refined to a concrete MODEL (no rerouting in the middle of work).
     */
    private async resumeRoute(task: Task, agent: string | undefined, record: ActiveRecord): Promise<RouteResolution> {
        const establishedTask = { ...task, routing: { ...task.routing, agent } };
        if (record.availabilityWait && !record.availabilityWait.mayReroute && agent) {
            const originalIdentity = record.availabilityWait.connectionIdentity;
            if (originalIdentity && (!record.routing.tool || harnessAvailabilityIdentity(this.pool.context(record.routing.tool)) !== originalIdentity)) {
                return { kind: 'blocked', reason: 'Checkpointed work waits for its original harness account and connection; the saved connection is not the same. Other work can use the new connection.' };
            }
            const effective = await resolveEffectiveAgent(this.catalog, toReference(agent));
            const variant = harnessVariantOf(record.routing.harness);
            if (!variant) return { kind: 'blocked', reason: 'Waiting for the original harness of checkpointed work.' };
            const original = originalRoutingModel(task) ?? task.routing.model;
            const established = { rows: [{ harness: variant, ...(record.routing.model ? { model: record.routing.model } : {}), ...(record.routing.thinkingLevel ? { thinking: record.routing.thinkingLevel } : {}), ...(record.routing.runtime ? { runtime: record.routing.runtime } : {}) }], explicit: true };
            const required = intersectModels(original, established);
            if (isImpossible(required) || effective.diagnostics.some(diagnostic => diagnostic.severity === 'error')) return { kind: 'blocked', reason: 'Checkpointed work cannot safely change its established execution under the current MODEL.' };
            const route = ['router', 'manager'].includes(effective.normalized) && record.kind === 'assignment'
                ? await routeRouter(effective, this.routing, required, task.routing.runners)
                : await routeWithDefaults(effective, required, this.routing, { tool: record.routing.tool, selectors: task.routing.runners, sources: { agent: 'checkpointed execution' } });
            if (route.kind === 'routable' && JSON.stringify(sessionConnection(route.selection.localRoute) ?? null) !== JSON.stringify(sessionConnection(record.routing.localRoute) ?? null)) {
                return { kind: 'blocked', reason: 'Checkpointed work waits for its original local inference binding, which has changed.' };
            }
            if (route.kind !== 'routable' || !record.routing.tool || route.selection.tool === record.routing.tool) return route;
            // Router's alternate may satisfy its MODEL, but this in-progress run must retain its own account/session.
            return await routeConcrete(route.agent, established.rows[0]!, this.routing, { tool: record.routing.tool });
        }
        const route = await resolveRoute(establishedTask, this.routing, { allowPreferenceFallback: !record.availabilityWait || record.availabilityWait.mayReroute });
        if (!agent || (route.kind !== 'needs-assignment' && route.kind !== 'routable')) return route;
        const effective = await resolveEffectiveAgent(this.catalog, toReference(agent));
        // A runtime fallback (including maintenance work) must not select a different model mid-run.
        if (route.kind === 'routable' && determinedRow(executionConstraint(effective, task.routing.model), hasThinking)) return route;
        const variant = harnessVariantOf(record.routing.harness);
        if (!variant) return route;
        const established = { rows: [{ harness: variant, ...(record.routing.model ? { model: record.routing.model } : {}), ...(record.routing.thinkingLevel ? { thinking: record.routing.thinkingLevel } : {}), ...(record.routing.runtime ? { runtime: record.routing.runtime } : {}) }], explicit: true };
        return await routeWithDefaults(effective, intersectModels(originalRoutingModel(task) ?? task.routing.model, established), this.routing, { sources: { agent: 'established execution of the interrupted work' } });
    }

    /**
     * The agent whose goal enquiry is due now, if any. Otherwise `idleReason` (and the next known time) explains why
     * none runs.
     */
    private get discoveryInFlight(): boolean {
        return [...this.units.values()].some((unit) => unit.discoveryAgent !== undefined);
    }

    private discoveryTarget(task: Task): string | undefined {
        const agent = task.routing?.agent;
        return agent ? agentKeyOf(agent) : undefined;
    }

    private readyOrdinaryAgents(evaluated: readonly EvaluatedTask[], assignable: boolean): Set<string> {
        return new Set(evaluated.flatMap(({ task, readiness }) => {
            if (workKindOf(task) === 'discovery' || !(readiness.kind === 'ready' || (assignable && readiness.kind === 'needs-assignment' && !readiness.ahead))) return [];
            const agent = this.routedAgents.get(task.key) ?? task.routing?.agent;
            return agent ? [agentKeyOf(agent)] : [];
        }));
    }

    private async maybeLaunchDiscovery(evaluated: readonly EvaluatedTask[], assignable: boolean): Promise<boolean> {
        if (!this.claimable || this.pacingUntil > Date.now() || this.discoveryInFlight) return false;
        if (!setting<boolean>(this.settings, 'discovery.isEnabled')) {
            this.discoveryState = 'discovery-disabled';
            this.idleReason = 'Goal discovery is disabled.';
            return false;
        }
        if (this.tools.waiting) { this.discoveryState = 'waiting-for-tools'; return false; }
        const chosen = await this.discoveryDue(evaluated, assignable);
        if (!chosen) return false;
        if (setting<string>(this.settings, 'execution.gitChanges') !== 'ignore' && (await this.unrelatedChanges()).length) {
            this.discoveryState = 'blocked';
            this.idleReason = 'Goal discovery waits for unrelated uncommitted changes.';
            return false;
        }
        return this.claimable && this.launch({ label: `Goal enquiry of ${chosen.name}`, agentKey: chosen.normalized, discoveryAgent: chosen.normalized }, async (unit) => await this.runDiscovery(chosen, unit));
    }

    private discoveryState: 'no-goals' | 'discovery-disabled' | 'blocked' | 'waiting-for-goals' | 'waiting-for-tools' | 'no-work' = 'no-work';

    private async discoveryDue(evaluated: readonly EvaluatedTask[] = [], assignable = true): Promise<AgentDefinition | undefined> {
        this.nextDiscoveryAt = undefined;
        this.idleReason = undefined;
        const candidates = this.catalog.ordinary().filter((definition) => definition.document.commitments.some((commitment) => commitment.keyword === 'GOAL' && commitment.body.trim()));
        if (!candidates.length) {
            this.discoveryState = 'no-goals';
            this.idleReason = 'No ordinary agent has a GOAL for goal discovery.';
            return undefined;
        }
        if (!this.pool.usable().length) {
            this.discoveryState = 'waiting-for-tools';
            this.idleReason = 'Goal discovery needs a usable harness.';
            return undefined;
        }
        const reservations = await this.agentReservations();
        const occupied = this.readyOrdinaryAgents(evaluated, assignable);
        for (const key of reservations.keys()) occupied.add(key);
        for (const { task, readiness } of evaluated) {
            const target = this.discoveryTarget(task);
            if (target && workKindOf(task) === 'discovery' && isUnfinished(readiness)) occupied.add(target);
        }
        const eligible = candidates.filter((definition) => !occupied.has(definition.normalized));
        if (!eligible.length) {
            this.discoveryState = 'blocked';
            this.idleReason = 'No free goal-bearing agent; existing work takes precedence.';
            return undefined;
        }
        return await this.discoveryLock.run(async () => {
            const discovery = await this.state.readDiscovery();
            const now = Date.now();
            const policy = goalDiscoveryPolicy(setting<number>(this.settings, 'discovery.cooldown'));
            const agents = { ...discovery.agents };
            let changed = false;
            const opportunities = eligible.map((definition) => {
                let entry = agents[definition.normalized];
                if (entry?.outcome === 'work' && Date.parse(entry.lastAt) > now) {
                    entry = { ...entry, lastAt: new Date(now).toISOString() };
                    agents[definition.normalized] = entry;
                    changed = true;
                }
                const conditions = this.discoveryConditions(definition);
                const schedule = discoverySchedule(entry, conditions, policy, now);
                if (entry && schedule && (schedule !== entry.schedule || entry.cooldownUntil !== schedule.nextAt)) {
                    agents[definition.normalized] = { ...entry, cooldownUntil: schedule.nextAt, schedule };
                    changed = true;
                }
                return { definition, entry, nextAt: schedule ? discoveryNextAt(schedule, conditions) : entry?.outcome === 'work' ? Date.parse(entry.lastAt) + 60_000 : now };
            });
            // Persist migration/clock reconciliation once, so a restart or backward clock cannot keep postponing it.
            if (changed) await this.state.writeDiscovery({ agents });
            const due = opportunities.filter(({ nextAt }) => nextAt <= now).sort((a, b) => (a.entry ? Date.parse(a.entry.lastAt) : 0) - (b.entry ? Date.parse(b.entry.lastAt) : 0));
            if (!due.length) {
                const nextAt = Math.min(...opportunities.map((entry) => entry.nextAt));
                this.discoveryState = 'waiting-for-goals';
                this.idleReason = `No eligible work; next goal enquiry at ${formatShortTime(nextAt, now, this.timeZone)}.`;
                this.nextDiscoveryAt = nextAt;
                return undefined;
            }
            return due[0]!.definition;
        });
    }

    /** Fingerprint of the agent's own instructions, goals and tool readiness; enquiry results and UI refreshes cannot reset it. */
    private discoveryConditions(definition: AgentDefinition | undefined): string {
        const commitments = definition?.document.commitments.map(({ keyword, body }) => [keyword, body]);
        return createHash('sha256').update(JSON.stringify({ commitments, tools: this.toolConditions(), initialMs: setting<number>(this.settings, 'discovery.cooldown') })).digest('hex').slice(0, 16);
    }

    /** Creates and executes one goal enquiry of the chosen agent inside its unit. */
    private async runDiscovery(chosen: AgentDefinition, unit: WorkUnit): Promise<void> {
        if (!this.claimable) return;
        let reservedPath: string | undefined;
        try {
            const { path, name } = await createDiscoveryTask({ tasksDirectory: this.tasksDirectory, agentName: chosen.name, language: this.settings.projectLanguage, timeZone: this.timeZone, taken: await this.takenNames(), reservePath: (path) => {
                reservedPath = path;
                this.authoredPaths.add(path);
            } });
            this.log(`Goal discovery: asking ${chosen.name} whether its goals justify new work.`);
            const task = readTaskBook({ source: await readFile(path, 'utf8'), path, relativePath: toProjectRelative(this.options.project.root, path), order: 0, timeZone: this.timeZone })!;
            const route = await this.route(task);
            if (route.kind === 'needs-assignment' && this.claimable) {
                // Router is an independent reserved agent too. Publish the enquiry and let the normal scheduler claim Router.
                if (this.commitMode) await this.commitAuthoring([path], `Add task - ${name}`, { 'Task-Name': name });
                else await this.state.addOwnedUncommitted({ [toProjectRelative(this.options.project.root, path)]: null });
                return;
            }
            if (route.kind !== 'routable') {
                const { rm } = await import('node:fs/promises');
                await rm(path, { force: true });
                if (this.claimable) {
                    this.log(`Goal enquiry cannot run: ${route.reason}`, 'warning');
                    await this.recordDiscovery(chosen.normalized, 'failed');
                }
                return;
            }
            const item = await this.buildWorkItem(task, route, { createdPaths: [path] });
            if (item) await this.execute(item, unit);
        } finally {
            if (reservedPath) this.authoredPaths.delete(reservedPath);
        }
    }

    /** Serializes outcome updates even if old queued enquiry Books run independently. */
    private readonly discoveryLock = new Mutex();

    /** Persists one enquiry outcome for its responsible agent; the schedule survives a restart. */
    private async recordDiscovery(key: string, outcome: 'work' | 'no-work' | 'failed', conditions = this.discoveryConditions(this.catalog.ordinary().find((definition) => definition.normalized === key))): Promise<void> {
        await this.discoveryLock.run(async () => {
            const state = await this.state.readDiscovery();
            const policy = goalDiscoveryPolicy(setting<number>(this.settings, 'discovery.cooldown'));
            const entry = discoveryOutcome(state.agents[key], outcome, conditions, policy, Date.now());
            await this.state.writeDiscovery({ agents: { ...state.agents, [key]: entry } });
        });
    }

    /** Count useful new task definitions, so editing an archive or a completed Book cannot reset idle backoff. */
    private async discoveredWork(enquiry: Task, changedPaths: readonly string[]): Promise<readonly Task[]> {
        const { root } = this.options.project;
        const paths = new Set(changedPaths.filter((path) => {
            const directory = dirname(resolve(root, path));
            return path !== enquiry.source.relativePath && /\.(book|md)$/i.test(path) && (directory === this.tasksDirectory || directory === resolve(root, 'prompts'));
        }));
        if (!paths.size) return [];
        const catalog = await AgentCatalog.load(root, setting<string>(this.settings, 'paths.agents'), setting<string>(this.settings, 'paths.tasks'));
        const queue = await readTaskQueue({ root, tasksDirectory: this.tasksDirectory, timeZone: this.timeZone, index: catalog.index });
        return queue.tasks.filter((task) => paths.has(task.source.relativePath) && workKindOf(task) === 'task' &&
            !task.placeholder && !task.shadowedBy && task.status === 'todo' && !task.diagnostics.some((diagnostic) => diagnostic.severity === 'error'));
    }

    /** Completes a task without a model call (e.g. learning for a CLOSED agent), with its own commit. */
    private async completeWithoutModel(task: Task, note: string): Promise<void> {
        const { appendCommitment } = await import('../book/edit.js');
        const { stampBookCompletion } = await import('../tasks/book-task.js');
        const source = await readFile(task.source.path, 'utf8');
        await writeFile(task.source.path, stampBookCompletion(appendCommitment(source, 'TASK NOTE', note), Date.now(), this.timeZone));
        await (await TaskTrace.open(this.options.project, { name: task.title, source: task.source.relativePath })).event('completed-without-model', { note });
        const paths = [task.source.path, ...(await this.traceFiles(task.source.relativePath))];
        const commit = this.commitMode ? await this.commitAuthoring(paths, task.title, { 'Task-Name': task.title }) : undefined;
        if (!this.commitMode) await this.state.addOwnedUncommitted(Object.fromEntries(paths.map((path) => [toProjectRelative(this.options.project.root, path), null])));
        this.log(`${task.title}: ${note}${commit ? ` (${commit.slice(0, 8)})` : ''}`);
    }

    // ── Executing ────────────────────────────────────────────────────────────

    /**
     * Runs one work item through the executor inside a unit and handles its outcome. The claim boundary: once
     * pause/stop is accepted, nothing new starts (the work stays queued with its record intact). The run owns its task
     * source, its engine-created files and `files` (e.g. the target of a routing decision); when another run owns one of
     * them, nothing starts and the claim is retried once that run releases it.
     */
    private async execute(item: WorkItem, unit: WorkUnit, files: readonly string[] = []): Promise<ExecutionOutcome> {
        const withdraw = async (): Promise<void> => {
            // Engine-created Books prepared for this very claim (a Router or discovery task) are withdrawn; they are
            // created again when work resumes. A resumed record keeps everything.
            if (item.resume) return;
            const { rm } = await import('node:fs/promises');
            for (const path of item.createdPaths) await rm(path, { force: true });
        };
        if (!this.claimable) {
            this.log(`Not starting "${item.task.title}": the service is ${this.serviceState}.`);
            await withdraw();
            return { kind: 'interrupted' };
        }
        const runId = item.resume?.runId ?? item.runId ?? shortId(10);
        // A person controlling this run's session holds its automatic input back; other work continues.
        if (!this.sessions.automaticInputAllowed(`task:${runId}`)) {
            const reason = `"${item.task.title}" waits: a person is controlling its session.`;
            this.logOnce(reason, 'info');
            await withdraw();
            this.claimDeferred.set(item.task.key, Date.now() + 5_000);
            return { kind: 'deferred', reason };
        }
        unit.owner = runId;
        const taken = this.ownership.tryAcquire(runId, item.task.title, [item.task.source.path, ...item.createdPaths, ...files]);
        if (!taken.ok) {
            const reason = `"${item.task.title}" waits: ${describeConflicts(taken.conflicts)}.`;
            this.logOnce(reason, 'info');
            await withdraw();
            this.claimDeferred.set(item.task.key, Date.now() + 5_000);
            return { kind: 'deferred', reason };
        }
        // Ownership now protects these published helper Books; include their completion in this run's result.
        for (const path of item.createdPaths) this.authoredPaths.delete(path);
        try {
            return await this.executeClaimed({ ...item, runId }, unit);
        } finally {
            await this.releaseUnlessRecorded(runId);
            unit.current = undefined;
            unit.browserWork = undefined;
            unit.context = undefined;
            this.touch();
        }
    }

    /** Executes claimed work inside its unit (the service owns it until its outcome is handled). */
    private async executeClaimed(item: WorkItem & { readonly runId: string }, unit: WorkUnit): Promise<ExecutionOutcome> {
        const selection = item.route.selection;
        const discoveryAgent = item.kind === 'discovery' ? normalizeAgentName(parseReferenceValue(item.task.routing.agent ?? selection.agent)?.name ?? item.task.routing.agent ?? selection.agent) : undefined;
        const enquiryConditions = discoveryAgent ? this.discoveryConditions(this.catalog.ordinary().find((definition) => definition.normalized === discoveryAgent)) : undefined;
        const targetRef = item.kind === 'assignment' ? originTarget(item.task) : undefined;
        if (item.kind === 'task' || item.kind === 'intent' || item.kind === 'maintenance') unit.browserWork = {
            taskId: item.task.key, task: item.task.title, runId: item.runId, chatId: item.resume?.originChat ?? chatOriginOf(item.task.origin), agent: selection.agent,
        };
        unit.current = {
            taskRef: item.task.ref,
            trace: `${traceDirectoryOf(item.task.source.relativePath)}/`,
            taskTitle: item.task.title,
            kind: item.kind,
            agent: agentView(selection.agent, 'working'),
            harness: selection.harness,
            harnessName: harnessName(selection.harness),
            tool: selection.tool,
            model: selection.model,
            modelSource: selection.model ? 'requested' : 'default',
            thinkingLevel: selection.thinkingLevel,
            phase: item.kind === 'assignment' ? 'assigning' : item.kind === 'learning' ? 'learning' : item.kind === 'discovery' ? 'discovering' : 'executing',
            attempt: item.resume?.attempt ?? 0,
            attemptBudget: setting<number>(this.settings, 'execution.repairAttempts'),
            startedAt: new Date().toISOString(),
            target: targetRef ? { ref: targetRef, title: targetRef } : undefined,
        };
        const acquired = selection.tool ? this.pool.instance(selection.tool) : undefined;
        unit.context = { selection, harnessVersion: item.route.inspection.version, source: item.task.source.relativePath, consultations: [], ...(acquired ? { acquired } : {}) };
        this.touch();
        const others = this.units.size - 1;
        this.log(`${item.resume ? 'Resuming' : 'Starting'} ${item.kind === 'task' ? '' : `${item.kind} `}"${item.task.title}" with ${selection.agent} on ${harnessName(selection.harness)}${selection.tool ? ` [${selection.tool}]` : ''}${selection.model ? ` (${selection.model})` : ''}${others > 0 ? ` alongside ${others} other active unit${others === 1 ? '' : 's'}` : ''}`);
        let outcome: ExecutionOutcome | undefined;
        try {
            outcome = await executeWork(this.environment(item.task, unit), item);
        } catch (error) {
            await this.reportError('execution', error, item.task.ref);
            outcome = { kind: 'failed', reason: errorMessage(error) };
            const record = await this.state.readActive(item.runId);
            if (record) await this.state.writeActive({ ...record, phase: 'failed', failure: errorMessage(error) });
        } finally {
            // An interrupt at the boundary before a harness call can still belong to browser takeover.
            if (outcome?.kind === 'interrupted') {
                const browser = this.options.browserHandoffs?.pending(item.runId);
                const record = browser ? await this.state.readActive(item.runId) : undefined;
                if (browser && record) {
                    await this.state.writeActive({ ...record, phase: 'awaiting-user', waitingBrowser: browser });
                    outcome = { kind: 'awaiting-browser', id: browser };
                }
            }
            await this.options.afterWork?.(item.task, item.runId, outcome).catch(() => undefined);
        }
        outcome ??= { kind: 'interrupted' };
        this.settleSession(item, outcome);
        // A finished run's unreported intents may have taken effect: they become durable uncertain records.
        if (outcome.kind === 'completed' || outcome.kind === 'failed' || outcome.kind === 'persistence-failed') await this.actions.settle(item.task.source.relativePath).catch(() => undefined);
        switch (outcome.kind) {
            case 'completed': {
                this.completed++;
                await this.state.setBlocker(item.task.key, undefined);
                const results = await this.state.recentResults(20);
                this.recentResults = results.map(resultView);
                // A task created in a chat reports its result there, once.
                const result = results.find((candidate) => candidate.runId === item.runId);
                if (result) await this.deliverChatOutcome(result);
                if (outcome.commit) void this.publish({ name: item.task.title, source: item.task.source.relativePath });
                // The pause between tasks holds new claims; other active work continues meanwhile.
                const pacing = setting<number>(this.settings, 'execution.waitBetweenPrompts');
                if (pacing > 0) this.pacingUntil = Math.max(this.pacingUntil, Date.now() + pacing);
                break;
            }
            case 'awaiting-user': {
                this.log(`"${item.task.title}" waits for your reply in the chat {${outcome.chat}} (ptbk chat --open "${outcome.chat}").`, 'warning');
                await this.refreshChats();
                const record = await this.state.readActive(item.runId);
                if (record) await this.checkpoint(record);
                break;
            }
            case 'awaiting-browser': {
                const record = await this.state.readActive(item.runId);
                if (record && await this.checkpoint(record)) this.options.browserHandoffs?.parked(outcome.id);
                break;
            }
            case 'awaiting-decision':
            case 'awaiting-wallet':
            case 'awaiting-task': {
                const record = await this.state.readActive(item.runId);
                if (record) await this.checkpoint(record);
                break;
            }
            case 'failed': {
                // The record stays active as failed: the supervisor hands it to Fixer or asks how to continue.
                this.failed++;
                const record = await this.state.readActive(item.runId);
                if (record) {
                    // Fixer may give up without claiming them again: the files its predecessor missed still count while held.
                    const earlier = this.ownership.conflicts(record.runId, record.blockedFiles ?? []).map((conflict) => conflict.path);
                    const blockedFiles = [...new Set([...earlier, ...unit.blockedFiles])];
                    await this.state.writeActive({ ...record, blockedFiles: blockedFiles.length ? blockedFiles : undefined });
                }
                this.recentResults = (await this.state.recentResults(20)).map(resultView);
                this.addError({
                    at: new Date().toISOString(),
                    summary: `"${item.task.title}" failed: ${outcome.reason}`,
                    phase: 'task execution',
                    task: item.task.ref,
                    trace: outcome.trace,
                    next: this.options.mode !== 'maintenance' && !item.resume?.handover && HANDOVER_KINDS.has(item.kind) ? 'Fixer takes over automatically; if it cannot finish either, an automatic recheck is scheduled (no reply is needed).' : `An automatic recheck is scheduled (no reply is needed); \`ptbk recover "${item.task.title}"\` can retry or acknowledge it now.`,
                });
                break;
            }
            case 'setup': {
                const fallback = this.sameVariantFallback(item, outcome.tool);
                if (fallback) {
                    this.log(`${outcome.reason}; continuing with the next ${harnessName(selection.harness)} instance "${fallback.name}" (same-variant fallback).`, 'warning');
                    break;
                }
                this.setBlocker({ kind: 'harness', title: `${harnessName(selection.harness)} needs setup`, reason: outcome.reason, action: outcome.next, recheckAt: new Date(Date.now() + BLOCKER_RECHECK_MS).toISOString() });
                this.resumeAfter.set(item.runId, Date.now() + BLOCKER_RECHECK_MS);
                break;
            }
            case 'fallback':
                // The run is routed again at once; the failed connection is marked for a bounded recheck.
                this.log(`${harnessName(selection.harness)} instance "${outcome.tool}" failed technically (${outcome.reason}); "${item.task.title}" continues with the same-variant fallback "${outcome.fallback}".`, 'warning');
                break;
            case 'quota': {
                const record = await this.state.readActive(item.runId);
                if (record?.availabilityWait?.mayReroute) {
                    const route = await this.resumeRoute(item.task, selection.agent, record);
                    if (route.kind === 'routable') {
                        this.log(`${outcome.reason}; "${item.task.title}" continues on the available compatible harness "${route.selection.tool ?? route.selection.harness}" (${route.selection.harness === selection.harness ? 'same-variant fallback' : 'compatible harness fallback'}).`, 'warning');
                        break;
                    }
                }
                // A resource wait never blocks other tasks. In-progress context remains on its original connection;
                // a new compatible connection can bring an untouched task forward before the reset.
                this.log(`${outcome.reason}; "${item.task.title}" resumes in ${formatDuration(outcome.retryAfterMs)} if the provider is available.`, 'warning');
                this.resumeAfter.set(item.runId, Date.now() + outcome.retryAfterMs);
                break;
            }
            case 'persistence-failed':
                this.setBlocker({ kind: 'persistence', title: 'Commit failed', reason: outcome.reason, action: 'Fix the Git hook/signing/identity problem; ptbk retries persistence without rerunning the agent.', recheckAt: new Date(Date.now() + PERSISTENCE_RETRY_MS).toISOString() });
                this.addError({ at: new Date().toISOString(), summary: `Commit of "${item.task.title}" failed: ${outcome.reason}`, phase: 'commit', task: item.task.ref, next: 'Fix the cause; persistence resumes automatically.' });
                this.resumeAfter.set(item.runId, Date.now() + PERSISTENCE_RETRY_MS);
                break;
            case 'interrupted':
                if (unit.interrupt.signal.aborted && !this.ownedWork.signal.aborted && !this.pauseActive) this.log(`"${item.task.title}" stopped at its safe point for a change to the task; it continues from its checkpoint.`);
                else if (unit.interrupt.signal.aborted && !this.ownedWork.signal.aborted) this.log(`"${item.task.title}" was interrupted by the pause; it keeps its checkpoint and its agent, and continues after resume.`);
                else this.log(`"${item.task.title}" was interrupted; its recovery record is preserved.`, 'warning');
                break;
            case 'deferred':
                break;
        }
        // A routed enquiry may have been queued, parked or resumed outside runDiscovery. Only actual terminal
        // outcomes progress its wait. Resource waits and interrupted claims retain the existing checkpoint.
        if (discoveryAgent && (outcome.kind === 'completed' || outcome.kind === 'failed')) {
            const work = outcome.kind === 'completed' ? await this.discoveredWork(item.task, outcome.changedPaths).catch((error: unknown) => {
                // A concurrent edit/read failure cannot justify an immediate fresh enquiry. The normal scheduler
                // still reads and executes any actual work on its next pass.
                this.log(`Could not inspect the enquiry's new tasks: ${errorMessage(error)}`, 'warning');
                return [];
            }) : [];
            const result = outcome.kind === 'completed' ? (work.length ? 'work' : 'no-work') : 'failed';
            await this.recordDiscovery(discoveryAgent, result, enquiryConditions);
            if (result === 'work') this.log(`${item.task.routing.agent ?? selection.agent} recorded ${work.length} new task(s).`);
            else if (result === 'no-work') this.log(`${item.task.routing.agent ?? selection.agent} found no new work; another goal enquiry is scheduled.`);
        }
        return outcome;
    }

    /** Records what a run's outcome means for its harness session: finished work ends it, a wait keeps it open. */
    private settleSession(item: WorkItem & { readonly runId: string }, outcome: ExecutionOutcome): void {
        const key = `task:${item.runId}`;
        switch (outcome.kind) {
            case 'completed':
                this.sessions.close(key, 'Its task work finished.');
                break;
            case 'failed':
                this.sessions.close(key, outcome.reason, true);
                break;
            case 'interrupted':
                this.sessions.waiting(key, 'Interrupted: it keeps its checkpoint and continues only when work may resume.', 'interrupted');
                break;
            case 'awaiting-user':
                this.sessions.waiting(key, `Waiting for your reply in the chat {${outcome.chat}}.`);
                break;
            case 'awaiting-browser':
                this.sessions.waiting(key, 'Waiting for the user to resolve the browser handoff.');
                break;
            case 'awaiting-decision':
            case 'awaiting-wallet':
            case 'awaiting-task':
            case 'quota':
            case 'fallback':
            case 'setup':
            case 'persistence-failed':
                this.sessions.waiting(key, 'reason' in outcome && outcome.reason ? outcome.reason : 'Waiting for what it needs before it continues.');
                break;
            case 'deferred':
                break;
        }
    }

    /**
     * Reports a completed task's concise result in the chat it was created in, once per run (also after a restart or
     * reconnect): its agent joins the chat and says what was done, with the result commit. A failure or an unfinished
     * task never announces success here.
     */
    private async deliverChatOutcome(result: ResultRecord): Promise<void> {
        if (!result.originChat || !result.runId || result.outcome !== 'completed' || this.options.mode === 'maintenance') return;
        if ((await this.state.readChatOutcomes())[result.runId]) return;
        const stored = await this.chats.find(result.originChat);
        const agent = formatAgentReference(result.agent ?? 'Developer');
        const marker = `Completed {${result.title}}`;
        // The Book itself is the durable record: a restart between saving and bookkeeping never repeats the message.
        const already = stored?.chat.messages.some((message) => message.text.startsWith(marker) && (!result.commit || message.text.includes(result.commit.slice(0, 8))));
        if (stored && isHumanFacing(stored.chat) && !already) {
            const text = [`${marker}: ${result.summary}`, result.commit ? `Result commit ${result.commit.slice(0, 8)}.` : 'Completed without changes to commit.'].join('\n');
            await this.chats.annotate(stored.chat.name, { members: [agent], links: [formatAgentReference(result.title)] }, { trailers: { 'Task-Name': result.title } });
            await this.chats.append(stored.chat.name, { sender: agent, text }, { trailers: { 'Task-Name': result.title } });
            this.log(`Reported the result of "${result.title}" in {${stored.chat.name}}.`);
            await this.refreshChats();
        }
        await this.state.markChatOutcome(result.runId);
    }

    /**
     * The next usable instance of the failed instance's variant aimed at the same endpoint (MODEL never binds an
     * account, but accounts aimed at different services are not interchangeable).
     */
    private sameVariantFallback(item: WorkItem, failed: string | undefined): ReturnType<HarnessPool['select']> {
        if (!failed) return undefined;
        // The same eligibility as a technical fallback: endpoint, model and explicit account constraints are preserved.
        return this.pool.fallbackFor({ ...item.route.selection, tool: failed });
    }

    /**
     * Continues a recorded run inside its unit (crash recovery, a retry after quota/setup/commit problems, an answered
     * question). A run that still waits for a person is checkpointed; one that cannot be routed waits visibly.
     */
    private async continueActive(initialRecord: ActiveRecord, unit: WorkUnit): Promise<void> {
        let record = initialRecord;
        unit.owner = record.runId;
        if (record.waitingDecisions?.length && !(await this.decisions.settled(record.waitingDecisions))) { await this.checkpoint(record); return; }
        const decisionBlockers = await this.decisions.blocking(record.taskTitle);
        if (decisionBlockers.length) { await this.checkpoint({ ...record, phase: 'awaiting-user', waitingDecisions: decisionBlockers }); return; }
        if (record.phase === 'awaiting-user' && record.waitingChat) {
            const reply = await this.chatReplyOf(record.waitingChat, record.awaitedMessages, undefined, record.answerMessage);
            if (!reply.answered) {
                await this.checkpoint(record);
                return;
            }
        }
        if (this.walletPending(record) || this.browserHandoffPending(record)) {
            await this.checkpoint(record);
            return;
        }
        const queue = await this.readQueue();
        const task =
            queue.tasks.find((candidate) => !candidate.shadowedBy && candidate.key === (record.taskKey || nameKey(record.taskTitle))) ??
            queue.tasks.find((candidate) => candidate.source.relativePath === record.sourcePath && (!record.sectionHash || candidate.source.sectionHash === record.sectionHash));
        if (task && task.key !== record.taskKey) {
            record = { ...record, taskKey: task.key, taskRef: task.ref, taskTitle: task.title, sectionHash: task.source.sectionHash };
            await this.state.writeActive(record);
        }
        if (!task) {
            await this.state.writeActive({ ...record, phase: 'failed', failure: `The task source ${record.sourcePath} moved or disappeared during execution.` });
            return;
        }
        // Cancelled or retired while it was running: its checkpoint ends here, its Book and partial work stay.
        if ((task.status === 'cancelled' || task.status === 'retired') && task.statusScope !== 'future' && record.phase !== 'committed' && record.phase !== 'synchronizing') {
            await this.endCancelledRun(record, task);
            return;
        }
        // The Book names another owner than the one this run started with: the previous agent has checkpointed, and the new
        // one takes the work only when it is free, so a task never has two owners and an agent never holds two tasks.
        const reassignedFrom = task.routing.agent && record.routing.agent && agentKeyOf(task.routing.agent) !== agentKeyOf(record.routing.agent) ? record.routing.agent : undefined;
        if (reassignedFrom) {
            const reservation = (await this.agentReservations()).get(agentKeyOf(task.routing.agent!));
            if (reservation && reservation.holder !== record.taskTitle) {
                this.logOnce(`"${record.taskTitle}" moves to ${formatAgentReference(task.routing.agent!)} once "${reservation.holder}" is finished; it stays checkpointed until then.`, 'info');
                this.resumeAfter.set(record.runId, Date.now() + REASSIGNMENT_RECHECK_MS);
                return;
            }
            record = { ...record, routing: { ...record.routing, agent: task.routing.agent! }, handover: undefined };
            await this.state.writeActive(record);
            this.log(`"${record.taskTitle}" moved from ${formatAgentReference(reassignedFrom)} to ${formatAgentReference(task.routing.agent!)}.`);
        }
        // After a takeover, Fixer continues the task within the task's own MODEL constraints.
        const agent = record.handover ? record.handover.agent : (task.routing.agent ?? record.routing.agent);
        let route = await this.resumeRoute(task, agent, record);
        if (route.kind !== 'routable') {
            // A forced inspection can make a tool usable now. Back off only if the refreshed route is still blocked.
            await this.pool.refresh(undefined, true);
            route = await this.resumeRoute(task, agent, record);
        }
        if (route.kind !== 'routable') {
            const knownRetry = route.kind === 'blocked' && route.availability?.recheckAt ? Date.parse(route.availability.recheckAt) : NaN;
            const retryAt = Number.isFinite(knownRetry) ? Math.max(Date.now() + 1_000, knownRetry) : Date.now() + BLOCKER_RECHECK_MS;
            const reason = `"${record.taskTitle}" cannot resume: ${route.reason}`;
            this.setBlocker({ kind: 'harness', title: 'Interrupted work cannot resume', reason, action: route.kind === 'blocked' ? route.next : undefined, recheckAt: new Date(retryAt).toISOString() });
            this.logOnce(reason, 'warning');
            this.resumeAfter.set(record.runId, retryAt);
            return;
        }
        this.clearBlocker('harness');
        const item = await this.buildWorkItem(task, route, { resume: record, createdPaths: record.createdPaths.map((path) => resolve(this.options.project.root, path)), slot: record.occurrence ? Date.parse(record.occurrence) : undefined });
        const takeover = record.handover ? handoverPrompt(record, record.handover) : reassignedFrom ? reassignmentPrompt(record, reassignedFrom) : undefined;
        if (item) await this.execute(takeover ? { ...item, extraPrompt: [item.extraPrompt, takeover].filter(Boolean).join('\n\n') } : item, unit);
    }

    /**
     * Automatic repair before any recheck: a task that exhausted its budgets in the ongoing agenda is handed to the
     * ordinary Fixer, which continues the same record (its partial changes, trace and eventual single result commit)
     * for one bounded round and consults its team only as its own Book directs. Not repeated for Fixer's own failure,
     * for work Fixer itself owns, without a usable Fixer, or in a finite run (whose agent was chosen explicitly).
     * Returns whether the task was handed over.
     */
    private async handOverToFixer(record: ActiveRecord): Promise<boolean> {
        if (this.options.mode === 'maintenance' || record.handover || record.recoveryChat || !HANDOVER_KINDS.has(record.kind)) return false;
        const fixer = await this.catalog.resolve('@Fixer');
        if (fixer.kind !== 'agent') return false;
        const from = record.routing.agent ?? setting<string>(this.settings, 'routing.defaultAgent');
        const name = fixer.definition.name;
        if (normalizeAgentName(referenceName(from)) === normalizeAgentName(name)) return false;
        const failure = record.failure ?? 'unknown reason';
        await this.state.writeActive({
            ...record,
            phase: 'executing',
            attempt: 0,
            technicalRetries: 0,
            failure: undefined,
            handover: { agent: name, from, failure, at: new Date().toISOString() },
            feedback: `${formatAgentReference(from)} could not complete this task: ${failure}`,
        });
        await (await TaskTrace.open(this.options.project, { name: record.taskTitle, source: record.sourcePath })).event('handed-over', { runId: record.runId, to: name, from, failure }).catch(() => undefined);
        this.log(`"${record.taskTitle}" failed with ${from} (${failure}); ${name} takes over for at most ${Math.min(HANDOVER_ATTEMPTS, setting<number>(this.settings, 'execution.repairAttempts'))} attempt(s) before an automatic recheck is scheduled.`, 'warning');
        this.wake();
        return true;
    }

    /**
     * Cause-aware recovery of a failed task beyond its immediate budgets: Fixer takes over once per distinct failure,
     * then the task is checkpointed with its cause, the remedies already tried and its next automatic recheck. An
     * exhausted counter never asks anyone whether to retry; an answer to a question an older engine asked is still
     * applied.
     */
    private async handleFailedRecord(record: ActiveRecord): Promise<void> {
        if (record.recoveryChat && (await this.chats.find(record.recoveryChat))) {
            const reply = await this.chatReplyOf(record.recoveryChat, record.awaitedMessages, RECOVERY_CHOICES, record.answerMessage);
            if (reply.answered) {
                if (reply.answer === RECOVERY_CHOICES[0]) await this.retryRecord(record);
                else await this.acknowledgeRecord(record);
                return;
            }
        }
        const assessment = await this.assessFailure(record);
        // Fixer already took over this exact failure under the same conditions: wait for a change instead.
        if (!assessment.equivalent && (await this.handOverToFixer(record))) return;
        await this.scheduleRecovery(record, assessment);
    }

    // ── Project inspection (History, Files): shared read-only readers ────────

    /** Reads the newest commit for the History tile (at most every 15 seconds; never fetches). */
    private async refreshLastCommit(): Promise<void> {
        if (!this.repositoryRoot || Date.now() - this.lastCommitReadAt < 15_000) return;
        this.lastCommitReadAt = Date.now();
        const result = await git(this.repositoryRoot, ['log', '-1', '--format=%H%x1f%aI%x1f%s']).catch(() => undefined);
        const [sha, at, subject] = result?.exitCode === 0 ? result.stdout.trim().split('\u001f') : [];
        const next = sha && at && subject !== undefined ? { sha, at, ...classifySubject(subject) } : undefined;
        if (next?.sha !== this.lastCommit?.sha) {
            this.lastCommit = next ? { sha: next.sha, at: next.at, summary: next.summary, kind: next.kind } : undefined;
            this.touch();
        }
    }

    /** A bounded window of the current branch's Git history with its topology (read-only). */
    public async history(options: HistoryOptions = {}): Promise<HistoryView> {
        if (!this.repositoryRoot) return { rows: [], more: false, shallow: false, problem: 'The project is not in a Git working tree.' };
        return await readHistory(this.repositoryRoot, options);
    }

    /**
     * The live working tree/index changes of desktop History (read-only), annotated only with origins the engine can
     * verify: a desktop file operation or engine save waiting for its commit, or a path an active task owns.
     */
    public async currentChanges(): Promise<CurrentChangesView> {
        if (!this.repositoryRoot) return { changes: [], protected: 0, truncated: false, problem: 'The project is not in a Git working tree.' };
        return await readCurrentChanges(this.options.project.root, (absolute) => {
            const desktop = this.desktopFiles?.pendingOrigin(absolute);
            if (desktop) return desktop;
            const owner = this.ownership.ownerOf(absolute);
            if (owner) return { kind: 'task', label: owner.label };
            if (this.authoredPaths.has(absolute)) return { kind: 'pending-engine', label: 'Saved by the engine · pending commit' };
            return undefined;
        });
    }

    /**
     * One commit's original message with its provenance links verified against the current project: a `Task-Name` or
     * `Chat-Name` that no longer resolves stays a historical name, never a guessed target.
     */
    public async historyCommit(sha: string): Promise<HistoryDetail & { readonly links: { readonly tasks: ReadonlyArray<{ readonly name: string; readonly path?: string }>; readonly chats: ReadonlyArray<{ readonly name: string; readonly exists: boolean }> } }> {
        if (!this.repositoryRoot) throw new PtbkError('The project is not in a Git working tree.', { kind: 'setup' });
        const detail = await readCommit(this.repositoryRoot, sha);
        const queue = await this.readQueue().catch(() => undefined);
        const tasks = detail.trailers.tasks.map((name) => {
            const found = queue ? findTask(queue.tasks, formatAgentReference(name)).task : undefined;
            return found && normalizeAgentName(found.title) === normalizeAgentName(name) ? { name, path: found.source.relativePath } : { name };
        });
        const chats = await Promise.all(detail.trailers.chats.map(async (name) => ({ name, exists: name === REPORT_NAME ? Boolean(this.reportView.brief) : Boolean(await this.chats.find(name).catch(() => undefined)) })));
        return { ...detail, links: { tasks, chats } };
    }

    /** One nonhidden project folder for Files (confined, read-only; agent Book folders such as agents/.core are shown). */
    public async files(path: string): Promise<FolderView> {
        return await listFolder(this.options.project.root, path, { agentsDirectory: this.agentsDirectory() });
    }

    /** One project file for Files (bounded, confined, read-only; formatting is presentation only). */
    public async file(path: string): Promise<FileView> {
        return await readProjectFile(this.options.project.root, path, { agentsDirectory: this.agentsDirectory() });
    }

    // ── Desktop Files operations (the Electron workspace; the terminal Files page stays read-only) ──

    /** An ordinary text file with its revision for the desktop editor. */
    public async desktopFileText(path: string): Promise<TextSource> {
        return await this.desktopFiles.readText(path);
    }

    /** Saves an edited ordinary text file (revision and ownership checked; committed in its pending batch). */
    public async desktopFileSave(input: { readonly path: string; readonly text: string; readonly revision: string }): Promise<TextSaveOutcome> {
        return await this.desktopFiles.saveText(input);
    }

    /** Preflights a whole import, copy or deletion; nothing is written. */
    public async desktopFilesPreflight(input: Parameters<DesktopFiles['preflight']>[0]): Promise<FileOperationReview> {
        return await this.desktopFiles.preflight(input);
    }

    /** Applies a reviewed operation with the chosen collision resolution (deletion needs its confirmation). */
    public async desktopFilesApply(input: Parameters<DesktopFiles['apply']>[0]): Promise<FileOperationResult> {
        return await this.desktopFiles.apply(input);
    }

    /** Writes one uploaded file of an applied import. */
    public async desktopFilesUpload(id: string, index: number, body: Readable): Promise<{ readonly target: string; readonly revision: string }> {
        return await this.desktopFiles.upload(id, index, body);
    }

    /** Completes an import (missing items put it in review). */
    public async desktopFilesComplete(id: string): Promise<FileOperationResult> {
        return await this.desktopFiles.complete(id);
    }

    /** **Commit now**: flushes one batch (or every safe one) early. */
    public async desktopFilesCommitNow(id?: string): Promise<DesktopFilesView & { readonly commits: readonly string[] }> {
        const commits = await this.desktopFiles.flush(id);
        return { ...this.desktopFiles.view(), commits };
    }

    /** Stops tracking a blocked, failed or interrupted batch (its files stay uncommitted in the working tree). */
    public async desktopFilesDismiss(id: string): Promise<DesktopFilesView> {
        return await this.desktopFiles.dismiss(id);
    }

    /** The configured agents directory (project-relative). */
    private agentsDirectory(): string {
        return this.settings ? setting<string>(this.settings, 'paths.agents') : 'agents';
    }

    // ── Project brief (Chatter's report feed) ────────────────────────────────

    /** Rereads the latest saved brief when `report.book` changed (only its tail is parsed). */
    private async refreshReportView(): Promise<void> {
        const stats = await stat(join(this.options.project.root, REPORT_FILE)).catch(() => undefined);
        const stamp = stats ? `${stats.size}:${stats.mtimeMs}` : 'missing';
        if (stamp === this.reportStamp) return;
        this.reportStamp = stamp;
        this.reportView = await readLatestBrief(this.options.project.root);
        this.touch();
    }

    /**
     * The shared report state of snapshots: the saved brief, its generation, an explicit request waiting, the automatic
     * recheck of a failed generation and a saved brief whose commit is still pending.
     */
    public reportSnapshot(): ReportView {
        const recheck = this.reportRecheck && !this.reportGenerating ? this.reportRecheck : undefined;
        const waiting =
            this.reportRequest && !this.reportGenerating
                ? !this.claimable
                    ? 'Background work is paused; the brief is written when it resumes.'
                    : recheck && Date.parse(recheck.nextAt) > Date.now()
                      ? 'it waits for the automatic retry of the failed update'
                      : 'Waiting for a usable harness.'
                : undefined;
        return {
            ...this.reportView,
            ...(this.reportGenerating ? { generating: true } : {}),
            ...(this.reportRequest ? { requestedAt: this.reportRequest } : {}),
            ...(waiting ? { waiting } : {}),
            ...(recheck ? { recheck: { cause: recheck.cause, nextAt: recheck.nextAt, rounds: recheck.rounds } } : {}),
            ...(this.reportCommitPending ? { isCommitPending: true } : {}),
        };
    }

    /** What a brief covers: significant conditions and recent results (an unchanged project needs no new brief). */
    private reportFingerprints(delayed: ReadonlySet<string>): { readonly significant: string; readonly results: string } {
        const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
        return {
            significant: hash({
                blockers: this.blockers.map((blocker) => `${blocker.kind}:${blocker.title}`).sort(),
                delayed: [...delayed].sort(),
                waiting: this.waitingChats().map((chat) => `${chat.name}:${chat.messages}`).sort(),
                pings: this.chatPings().map((ping) => ping.id).sort(),
                wallet: this.wallet.view().pending.map((action) => `${action.id}:${action.problem}:${action.step ?? 0}`).sort(),
                pause: this.pauseReasons.map((reason) => reason.id).sort(),
                failed: this.recentResults.filter((result) => result.outcome === 'failed').map((result) => `${result.title}:${result.endedAt}`).slice(0, 5),
            }),
            results: hash(this.recentResults.slice(0, 10).map((result) => `${result.title}:${result.endedAt}:${result.outcome}`)),
        };
    }

    /**
     * Whether Chatter should write a brief now: an explicit Refresh, the first brief once there is something to report,
     * a significant change after a short spacing, or new results after the regular cadence. Nothing changed means no
     * generation (no paid idle work). A failed generation waits for its cause-aware recheck, which changed tools or a
     * newer explicit Refresh bring forward; a recheck whose brief is no longer owed is retired.
     */
    private async reportDue(delayed: ReadonlySet<string>): Promise<boolean> {
        if (this.reportGenerating || this.options.mode === 'maintenance' || !this.pool.usable().length) return false;
        if ((await this.catalog.resolve(REPORT_AUTHOR)).kind !== 'agent') return false;
        const state = await this.state.readReport();
        const now = Date.now();
        const recheck = this.reportRecheck;
        if (recheck && Date.parse(recheck.nextAt) > now) {
            const scheduled = Date.parse(recheck.scheduledAt);
            const requested = this.reportRequest !== undefined && Date.parse(this.reportRequest) > scheduled;
            const changed = recheck.conditions !== this.toolConditions() && now - scheduled >= Math.min(RECOVERY_MIN_SPACING_MS, this.reportRecheckBase());
            if (!requested && !changed) return false;
        }
        if (this.reportRequest) return true;
        const current = this.reportFingerprints(delayed);
        const last = this.reportView.brief ? Date.parse(this.reportView.brief.at) : undefined;
        const interval = Number(this.options.env.PTBK_REPORT_INTERVAL_MS);
        const due =
            last === undefined || Number.isNaN(last)
                ? this.recentResults.length > 0
                : (current.significant !== state.significant && now - last >= (interval || REPORT_EVENT_SPACING_MS)) || (current.results !== state.results && now - last >= (interval || REPORT_INTERVAL_MS));
        if (!due && recheck) await this.writeReportRecheck(undefined);
        return due;
    }

    /** Starts ordinary background brief work once the current iteration has identified holds affecting the queue. */
    private async maybeStartReport(delayed: ReadonlySet<string>): Promise<void> {
        await this.refreshReportView();
        await this.refreshLastCommit();
        if (this.claimable && (await this.reportDue(delayed))) this.launch({ label: 'Project brief' }, async (unit) => await this.runReport(unit, delayed));
    }

    /** First delay of a failed brief's recheck (`PTBK_REPORT_RECHECK_MS` overrides it, e.g. for fixtures). */
    private reportRecheckBase(): number {
        return Number(this.options.env.PTBK_REPORT_RECHECK_MS) || REPORT_RECHECK_MS;
    }

    /** Keeps (or clears) the recheck of a failed brief, persisted with the pending explicit request across restarts. */
    private async writeReportRecheck(recheck: RecheckSchedule | undefined): Promise<void> {
        this.reportRecheck = recheck;
        await this.state.writeReport({ ...(await this.state.readReport()), requestedAt: this.reportRequest, recheck });
        this.touch();
    }

    /**
     * A brief could not be written: the saved brief stays readable, an explicit Refresh stays requested and a
     * cause-aware automatic recheck is scheduled (spread, capped backoff; the longest wait for an equivalent failure
     * under unchanged tools), so an unavailable provider causes no paid idle loop. Nobody is asked to retry it.
     */
    private async reportFailed(cause: string, requested: string | undefined): Promise<void> {
        this.reportRequest ??= requested;
        // A generation interrupted by stopping or a pause is no failure: a pending request is written after the restart or resume.
        if (this.stopRequested || this.ownedWork.signal.aborted || this.pauseActive) return;
        const now = Date.now();
        const recheck = nextRecheck(this.reportRecheck, { cause, conditions: this.toolConditions() }, withInitialDelay(WAITING_POLICIES.report, this.reportRecheckBase()), now);
        await this.writeReportRecheck(recheck);
        this.log(
            `The project brief was not written (${cause}); the saved brief stays. Nobody needs to retry it: automatic recheck ${recheck.rounds} is due ${formatShortTime(Date.parse(recheck.nextAt), now, this.timeZone)}${recheck.equivalent ? ' (the same failure repeated, so it waits longer)' : ''}, sooner when tools change or on Refresh.`,
            'warning',
        );
    }

    /** Internal diagnostics used to assess whether outstanding owner requests are still relevant. */
    private attentionDigest(): string {
        const snapshot = this.snapshot();
        const lines: string[] = [`Project: ${snapshot.project.name}`, `Service: ${snapshot.service.state}${snapshot.service.pauseReasons?.length ? ` (${snapshot.service.pauseReasons.map((reason) => reason.summary).join('; ')})` : ''}`];
        const active = snapshot.active ?? (snapshot.current ? [snapshot.current] : []);
        lines.push(active.length ? `Working now: ${active.map((item) => `${item.agent.name} on "${item.taskTitle}" (${item.phase})`).join('; ')}` : 'Working now: nothing.');
        lines.push(`Queue: ${snapshot.queueTotal} unfinished task(s)${snapshot.queue.length ? `; next: ${snapshot.queue.slice(0, 5).map((item) => `"${item.title}" (${item.readiness})`).join(', ')}` : ''}.`);
        if (snapshot.wait) lines.push(`Waiting: ${snapshot.wait.reason}`);
        if (snapshot.results.recent.length) lines.push('Recent results:', ...snapshot.results.recent.slice(0, 8).map((result) => `- ${result.endedAt} ${result.outcome}: "${result.title}"${result.agent ? ` by ${result.agent}` : ''} — ${result.summary}`));
        if (snapshot.blockers.length) lines.push('Blockers:', ...snapshot.blockers.map((blocker) => `- ${blocker.title}: ${blocker.reason}`));
        if (snapshot.chats.waiting.length) lines.push('Waiting for the owner in chats:', ...snapshot.chats.waiting.map((chat) => `- {${chat.name}}: ${(chat.awaiting?.text ?? '').replace(/\s+/g, ' ').slice(0, 300)}`));
        if (snapshot.wallet?.pending.length) lines.push(`Wallet: ${snapshot.wallet.pending.length} login request(s) wait for the owner.`);
        if (snapshot.tools?.waiting) lines.push(`Tools: ${snapshot.tools.waiting.reason}`);
        if (snapshot.health?.incidents.length) lines.push(`Health: ${snapshot.health.incidents.map((incident) => incident.summary).join('; ')}`);
        if (snapshot.errors.length) lines.push('Recent errors:', ...snapshot.errors.slice(-3).map((error) => `- ${error.summary}`));
        if (snapshot.actions?.recent.length) lines.push('Recent external actions:', ...snapshot.actions.recent.slice(0, 5).map((action) => `- ${action.at ?? ''} ${action.outcome}: ${action.operation}${action.service ? ` on ${action.service}` : ''}`));
        return lines.join('\n');
    }

    /**
     * Generates and appends one brief as ordinary background Chatter work (shared harness, usage and Git):
     * Chatter's Markdown becomes a new timestamped message of root `report.book` with its own scoped commit. Requests
     * made before or during it are covered by this one generation; the previous brief stays readable meanwhile.
     */
    private async runReport(unit: WorkUnit, delayed: ReadonlySet<string>): Promise<void> {
        this.reportGenerating = true;
        const requested = this.reportRequest;
        this.reportRequest = undefined;
        this.touch();
        const covered = this.reportFingerprints(delayed);
        try {
            const snapshot = this.snapshot();
            const inventory = this.inventory;
            const author = await this.catalog.resolve(REPORT_AUTHOR);
            const agent = author.kind === 'agent' ? formatAgentReference(author.definition.name) : REPORT_AUTHOR;
            const requests = await this.chats.outstandingRequests();
            const composed = await composeProjectBrief(
                { project: this.options.project, settings: this.settings, catalog: this.catalog, pool: this.pool, env: this.options.env, signal: AbortSignal.any([this.ownedWork.signal, unit.interrupt.signal]), onActivity: (text) => this.log(text), onHarnessUse: (use) => this.recordUse(unit, use) },
                { agent, digest: projectBriefDigest(snapshot, inventory, { delayed, requests }), previous: this.reportView.brief, reportPath: join(this.options.project.root, REPORT_FILE) },
            );
            if (!composed.text) {
                await this.reportFailed(composed.error ?? 'Chatter wrote no text', requested);
                return;
            }
            const path = await appendBrief(this.options.project.root, { text: composed.text, at: formatIsoWithOffset(Date.now(), this.timeZone) });
            this.reportRecheck = undefined;
            await this.state.writeReport({ significant: covered.significant, results: covered.results, ...(this.reportCommitPending ? { isCommitPending: true } : {}) });
            await this.persistReport(path);
            this.log(`${referenceName(agent)} wrote a new project brief${requested ? ' (requested)' : ''}.`);
        } catch (error) {
            await this.reportFailed(errorMessage(error), requested).catch(() => undefined);
        } finally {
            this.reportGenerating = false;
            await this.refreshReportView();
            this.touch();
        }
    }

    /**
     * A credential test waits for a one-time code: Fixer, the role that offloads such work from the owner, looks for it in
     * a channel it can already read while the owner's protected input stays open. Not a task, chat, trace or commit.
     */
    private async findWalletTestCode(request: { readonly origin: string; readonly account: string; readonly signal: AbortSignal }, codeTools: NonNullable<AgendaOptions['walletCodeTools']>): Promise<string | undefined> {
        if (!this.settings) return undefined;
        const session = codeTools();
        try {
            return await findLoginCode(
                { project: this.options.project, settings: this.settings, catalog: this.catalog, pool: this.pool, env: this.options.env, signal: AbortSignal.any([request.signal, this.ownedWork.signal]), onActivity: (text) => this.log(text), onHarnessUse: (use) => this.recordHelperUse(`Fixer's one-time code search for ${request.origin}`, use) },
                { agent: formatAgentReference('Fixer'), origin: request.origin, account: request.account, tools: session.tools },
            );
        } finally {
            await session.dispose();
        }
    }

    /**
     * Commits `report.book` (and its usage evidence when traces are committed) as Chatter's scoped report commit. A
     * failed commit keeps the brief saved and retries only the commit on its own schedule (also after a restart), never
     * the generation.
     */
    private async persistReport(path: string): Promise<void> {
        this.authoredPaths.add(path);
        if (!this.repositoryRoot || !this.commitMode) {
            await this.state.addOwnedUncommitted({ [toProjectRelative(this.options.project.root, path)]: null });
            await this.setReportCommitPending(false);
            return;
        }
        clearTimeout(this.reportCommitTimer);
        this.reportCommitTimer = undefined;
        try {
            const evidence = setting<boolean>(this.settings, 'traces.isCommitted') ? await stageableFiles(this.options.project.root, 'traces/.chats/report') : [];
            await this.commitAuthoring([path, ...evidence], agentSubject(REPORT_AUTHOR, `Chat - ${REPORT_NAME}`, 'report.update'), { 'Chat-Name': REPORT_NAME, 'PTBK-Agent': REPORT_AUTHOR }, REPORT_AUTHOR);
            this.authoredPaths.delete(path);
            await this.setReportCommitPending(false);
        } catch (error) {
            this.log(`The project brief is saved, but its commit failed (${errorMessage(error)}); only the commit is retried.`, 'warning');
            await this.setReportCommitPending(true);
            if (this.stopRequested) return;
            this.reportCommitTimer = setTimeout(() => {
                this.reportCommitTimer = undefined;
                void this.persistReport(path);
            }, PERSISTENCE_RETRY_MS);
            this.reportCommitTimer.unref?.();
        }
    }

    /** Records whether a saved brief still waits for its commit (it survives restarts). */
    private async setReportCommitPending(pending: boolean): Promise<void> {
        const { isCommitPending, ...rest } = await this.state.readReport();
        if (this.reportCommitPending === pending && Boolean(isCommitPending) === pending) return;
        this.reportCommitPending = pending;
        await this.state.writeReport({ ...rest, ...(pending ? { isCommitPending: true } : {}) }).catch((error: unknown) => this.logOnce(`The pending brief commit could not be recorded: ${errorMessage(error)}`, 'warning'));
        this.touch();
    }

    /**
     * Explicit Refresh report: one shared generation request, coalesced across clients and subject to pause and
     * resources (it never resumes Chatter secretly). The saved brief stays readable meanwhile.
     */
    public async requestReport(): Promise<{ readonly applied: boolean; readonly outcome: string }> {
        if (this.reportGenerating) return { applied: true, outcome: 'A brief is being written now; this request is covered by it.' };
        // After a failed generation, a new explicit Refresh is newer than its recheck and brings it forward.
        const failed = Boolean(this.reportRecheck);
        const already = Boolean(this.reportRequest) && !failed;
        if (!this.reportRequest || failed) this.reportRequest = new Date().toISOString();
        await this.state.writeReport({ ...(await this.state.readReport()), requestedAt: this.reportRequest });
        this.wake();
        this.touch();
        if (!this.claimable) return { applied: true, outcome: `${already ? 'A refresh is already requested' : 'Refresh requested'}; the service is paused, so Chatter writes it when background work resumes.` };
        if (failed) return { applied: true, outcome: 'Refresh requested; Chatter tries again now instead of waiting for the automatic recheck of the failed brief.' };
        return { applied: true, outcome: already ? 'A refresh is already requested.' : 'Refresh requested; Chatter writes the brief shortly.' };
    }

    /**
     * Discuss report: a new ordinary chat in `chats/` whose first Chatter message is the exact displayed brief, with its
     * original time and a link to the report (a fixed snapshot; later briefs never change it). No model call.
     */
    public async discussReport(input: { readonly at?: string }): Promise<{ readonly chat: string; readonly outcome: string }> {
        const at = input.at ?? this.reportView.brief?.at;
        const brief = at ? ((this.reportView.brief?.at === at ? this.reportView.brief : undefined) ?? (await findBrief(this.options.project.root, at))) : undefined;
        if (!brief) throw new PtbkError('No such project brief to discuss.', { kind: 'not-found', next: ['Refresh the report first, or open report.book through Files.'] });
        const author = await this.catalog.resolve(REPORT_AUTHOR);
        const chatter = author.kind === 'agent' ? formatAgentReference(author.definition.name) : REPORT_AUTHOR;
        const created = await this.chats.create({ name: projectText(this.settings.projectLanguage, 'discussBrief'), members: ['@User', chatter], status: 'open', links: [REPORT_REFERENCE], messages: [{ sender: chatter, text: brief.text, at: brief.at }] });
        await this.refreshChats();
        return { chat: created.chat.name, outcome: `Started {${created.chat.name}} with the brief of ${brief.at}.` };
    }

    /** Fingerprint of what an automatic recheck depends on: the task source revision, the tools and the project check. */
    private async recoveryConditions(record: ActiveRecord): Promise<string> {
        const source = await readFile(resolve(this.options.project.root, record.sourcePath)).catch(() => undefined);
        const tools = this.tools.items.map((item) => `${item.name}:${item.isEnabled ? item.state : 'disabled'}`).sort();
        const check = this.settings ? setting<string>(this.settings, 'execution.check') : '';
        return createHash('sha256')
            .update(JSON.stringify({ source: source ? sourceRevision(source) : null, tools, check }))
            .digest('hex')
            .slice(0, 16);
    }

    /** Compares a failure with the previous recovery round: the same cause under unchanged conditions is no new evidence. */
    private async assessFailure(record: ActiveRecord): Promise<{ readonly cause: string; readonly conditions: string; readonly equivalent: boolean }> {
        const cause = record.failure ?? 'unknown reason';
        const conditions = await this.recoveryConditions(record);
        return { cause, conditions, equivalent: record.recovery?.fingerprint === outcomeFingerprint({ cause, conditions }) };
    }

    /**
     * Checkpoints a failed task until its next cause-aware recheck (exponential backoff with spreading, capped; the
     * longest wait for repeated equivalent failures), persisted across restarts. Its files stay owned and independent
     * work continues; nobody is asked to retry.
     */
    private async scheduleRecovery(record: ActiveRecord, assessment: Awaited<ReturnType<Agenda['assessFailure']>>): Promise<void> {
        const previous = record.recovery;
        const schedule = nextRecheck(previous, assessment, withInitialDelay(record.isFailureTechnical ? WAITING_POLICIES.taskTechnicalRecovery : WAITING_POLICIES.taskRecovery, Number(this.options.env.PTBK_RECOVERY_RECHECK_MS) || undefined));
        const { rounds, equivalent, nextAt } = schedule;
        const agent = referenceName(record.routing.agent ?? setting<string>(this.settings, 'routing.defaultAgent'));
        const tried = `${record.handover ? `${referenceName(record.handover.from)}, then ${record.handover.agent},` : agent} used ${record.attempt} attempt(s) and ${record.technicalRetries} technical retr${record.technicalRetries === 1 ? 'y' : 'ies'}: ${assessment.cause}`;
        const recovery: RecoverySchedule = { ...schedule, remedies: [...(previous?.remedies ?? []), tried].slice(-6) };
        const files = this.ownership.owned(record.runId);
        await this.state.park({ ...record, recovery, ownedFiles: files.length ? files : record.ownedFiles });
        this.recoveryDue.set(record.runId, Date.parse(nextAt));
        await (await TaskTrace.open(this.options.project, { name: record.taskTitle, source: record.sourcePath })).event('recovery-scheduled', { runId: record.runId, round: rounds, nextAt, cause: assessment.cause, equivalent }).catch(() => undefined);
        this.log(
            `"${record.taskTitle}" could not be completed (${assessment.cause}). Nobody needs to retry it: automatic recheck ${rounds} is due ${formatShortTime(Date.parse(nextAt), Date.now(), this.timeZone)}${equivalent ? ' (the same failure repeated, so it waits longer)' : ''}, sooner when its source, tools or check change${record.blockedFiles?.length ? ` or ${record.blockedFiles.join(', ')} is released` : ''}; independent work continues.`,
            'warning',
        );
        // Once per wait (never per recheck): whoever requested the task in a chat learns there that it is delayed.
        if (!previous) await this.reportDelayInChat(record, assessment.cause, nextAt).catch((error: unknown) => this.log(`The delay of "${record.taskTitle}" could not be reported in its chat: ${errorMessage(error)}`, 'warning'));
    }

    /**
     * Tells the chat a task was requested in that the task failed for now and when the engine tries again. It is an
     * ordinary attributed message: it asks for nothing, pings nobody and never announces a result.
     */
    private async reportDelayInChat(record: ActiveRecord, cause: string, nextAt: string): Promise<void> {
        if (!record.originChat || this.options.mode === 'maintenance') return;
        const stored = await this.chats.find(record.originChat);
        if (!stored || !isHumanFacing(stored.chat)) return;
        const agent = formatAgentReference(referenceName(record.handover?.agent ?? record.routing.agent ?? setting<string>(this.settings, 'routing.defaultAgent')));
        const text = [
            `{${record.taskTitle}} is not finished yet: ${redact(cause)}`,
            `I will try again automatically at ${formatShortTime(Date.parse(nextAt), Date.now(), this.timeZone)}, or sooner when the cause changes. You do not need to reply.`,
        ].join('\n');
        await this.chats.annotate(stored.chat.name, { members: [agent] }, { trailers: { 'Task-Name': record.taskTitle } });
        await this.chats.append(stored.chat.name, { sender: agent, text }, { trailers: { 'Task-Name': record.taskTitle } });
        await this.refreshChats();
    }

    /**
     * Starts a due automatic recheck of a checkpointed failed task with a fresh immediate budget and the history of
     * remedies already tried. A recovery question an older engine left unanswered is retired (resolved with the
     * reason), never asked again.
     */
    private async startRecheck(record: ActiveRecord, recovery: RecoverySchedule, reason: string): Promise<void> {
        this.recoveryDue.delete(record.runId);
        if (record.recoveryChat) {
            const agent = record.handover?.agent ?? record.routing.agent ?? setting<string>(this.settings, 'routing.defaultAgent');
            await this.chats
                .append(record.recoveryChat, { sender: formatAgentReference(referenceName(agent)), text: `No reply is needed anymore: Promptbook rechecks {${record.taskTitle}} automatically (${reason}). \`ptbk recover\` can still acknowledge the failure.` }, { status: 'resolved' })
                .catch(() => undefined);
        }
        const preSnapshot = await this.resumedPreSnapshot(record);
        await this.state.unpark({
            ...record,
            phase: 'executing',
            attempt: 0,
            technicalRetries: 0,
            completionApplied: false,
            failure: undefined,
            isFailureTechnical: undefined,
            blockedFiles: undefined,
            handover: undefined,
            recoveryChat: undefined,
            awaitedMessages: undefined,
            answerMessage: undefined,
            preSnapshot,
            instanceId: this.options.instanceId,
            recovery,
            feedback: `Automatic recheck ${recovery.rounds} (${reason}). Earlier rounds failed; already tried:\n${recovery.remedies.map((remedy) => `- ${remedy}`).join('\n')}\nInspect the current state and complete the task, changing the approach where the same one failed. Reconcile external actions before repeating any of them.`,
        });
        await (await TaskTrace.open(this.options.project, { name: record.taskTitle, source: record.sourcePath })).event('recovery-recheck', { runId: record.runId, round: recovery.rounds, reason }).catch(() => undefined);
        this.log(`Automatic recheck ${recovery.rounds} of "${record.taskTitle}" (${reason}).`);
    }

    /**
     * Whether the user replied in a chat after the awaited message (a reply among `choices` when they are required,
     * otherwise among the awaited message's own offered choices, or any reply when none were offered).
     */
    private async chatReplyOf(name: string, awaitedMessages: number | undefined, choices?: readonly string[], answerMessage?: number): Promise<{ readonly answered: boolean; readonly answer?: string; readonly missing?: boolean; readonly withdrawn?: string }> {
        const stored = await this.chats.find(name);
        if (!stored) return { answered: !choices, missing: true };
        const messages = stored.chat.messages;
        // The reply routed to this question (several questions may wait in one chat).
        const routed = answerMessage !== undefined ? messages[answerMessage - 1] : undefined;
        if (routed?.senderKey === 'user' && (!choices || choices.includes(routed.text.trim()))) return { answered: true, answer: routed.text.trim() };
        const awaited = awaitedMessages ?? messages.length;
        // A question its responsible agent withdrew (verified obsolete) is settled without a synthetic answer.
        const withdrawn = (await this.chats.attention.list().catch(() => [])).find((ping) => ping.key === stored.chat.key && ping.message === awaited && ping.withdrawn);
        if (withdrawn) return { answered: true, withdrawn: withdrawn.withdrawn!.reason };
        const question = messages[awaited - 1];
        const offered = choices ?? question?.choices;
        for (const message of messages.slice(awaited)) {
            if (message.senderKey !== 'user') continue;
            if (!offered?.length || offered.includes(message.text.trim())) return { answered: true, answer: message.text.trim() };
        }
        // Resolving an ordinary question without a reply lets the task continue with what it has.
        return { answered: !choices && stored.chat.status === 'resolved' };
    }

    /** Resets a failed record for a deliberate retry (its run keeps the files it owns). */
    public async retryRecord(record: ActiveRecord): Promise<void> {
        this.resumeAfter.delete(record.runId);
        // A deliberate retry starts a fresh chain with the task's own agent (Fixer may take over again if it fails).
        this.recoveryDue.delete(record.runId);
        await this.state.writeActive({ ...record, phase: 'executing', attempt: 0, technicalRetries: 0, completionApplied: false, failure: undefined, isFailureTechnical: undefined, blockedFiles: undefined, recoveryChat: undefined, awaitedMessages: undefined, handover: undefined, recovery: undefined, feedback: `A previous run failed: ${record.failure ?? 'unknown'}. Inspect the current state and complete the task.` });
        this.log(`Retrying "${record.taskTitle}".`);
        this.wake();
    }

    /** Records an acknowledged failure in the task source (its own commit) and releases its record and files. */
    public async acknowledgeRecord(record: ActiveRecord): Promise<void> {
        const path = resolve(this.options.project.root, record.sourcePath);
        try {
            const source = await readFile(path, 'utf8');
            const updated = path.endsWith('.book')
                ? appendCommitment(source, 'TASK STATUS', 'failed')
                : setMarkdownControl(source, { hash: record.sectionHash }, '!', `failed ${formatIsoWithOffset(Date.now(), this.timeZone)}: ${(record.failure ?? '').slice(0, 160)}`);
            await writeFile(path, updated);
            await (await TaskTrace.open(this.options.project, { name: record.taskTitle, source: record.sourcePath })).event('failure-acknowledged', { runId: record.runId, failure: record.failure, chat: record.recoveryChat });
            if (this.commitMode) await this.commitAuthoring([path, ...(await this.traceFiles(record.sourcePath))], `Mark failed - ${record.taskTitle}`, { 'Task-Name': record.taskTitle });
        } catch (error) {
            this.log(`Could not mark "${record.taskTitle}" as failed in its source: ${errorMessage(error)}`, 'warning');
        }
        await this.state.clearActive(record.runId);
        await this.state.dropParked(record.taskTitle);
        // Its partial changes stay for review, no longer owned by anyone (they count as uncommitted changes).
        this.ownership.release(record.runId);
        if (record.recoveryChat) await this.chats.setStatus(record.recoveryChat, 'resolved').catch(() => undefined);
        this.log(`Acknowledged the failure of "${record.taskTitle}". Partial changes (if any) remain uncommitted for review.`, 'warning');
    }

    // ── Maintenance ──────────────────────────────────────────────────────────

    /** Checks and updates enabled harnesses at a safe boundary (bounded interval). */
    private async maintainHarnesses(): Promise<void> {
        if (setting<string>(this.settings, 'service.harnessUpdates') !== 'auto') return;
        if (Date.now() - this.lastHarnessMaintenance < HARNESS_MAINTENANCE_INTERVAL_MS) return;
        this.lastHarnessMaintenance = Date.now();
        for (const id of this.pool.enabled()) {
            const plugin = this.pool.plugin(id);
            const inspection = this.pool.inspection(id);
            if (!plugin || !inspection?.installed) continue;
            const check = await checkHarnessVersion(plugin, inspection, this.pool.context(id));
            if (check.outcome !== 'outdated') {
                if (check.outcome === 'unknown') this.log(`${plugin.displayName} update check: ${check.diagnostic}`);
                continue;
            }
            this.log(`Updating ${plugin.displayName} ${check.current} → ${check.latest} (shared global installation).`);
            const result = await updateHarness(plugin, inspection, this.pool.context(id));
            this.log(`${plugin.displayName}: ${result.diagnostic}`, result.outcome === 'failed' ? 'warning' : 'info');
            this.pool.invalidate(id);
            await this.pool.refresh([id], true);
        }
    }

    /**
     * Keeps the current price lists of the enabled harnesses observed, in the background: a download is never a
     * prerequisite of work, and an unavailable list only leaves usage unpriced.
     */
    private maintainPriceLists(): void {
        const now = Date.now();
        if (this.observingPrices || now < this.nextPriceCheck) return;
        this.observingPrices = true;
        this.nextPriceCheck = now + PRICE_CHECK_SPACING_MS;
        const plugins = this.pool.enabled().flatMap((id) => this.pool.plugin(id) ?? []);
        void observePriceLists(this.options.project, plugins, { env: this.options.env })
            .then((outcome) => {
                if (outcome.kind === 'unavailable') this.logOnce(`Current model prices could not be read (${outcome.reason}). Usage is kept and its cost stays unknown; ptbk tries again later.`, 'info');
                else if (outcome.kind === 'observed' && outcome.recorded.length) this.log(`Observed the current model prices of ${outcome.recorded.join(', ')}.`);
            })
            .catch((error: unknown) => this.logOnce(`Current model prices could not be saved: ${errorMessage(error)}`, 'info'))
            .finally(() => {
                this.observingPrices = false;
            });
    }

    /** Whether the pre-work check already passed in this process. */
    private checkedBefore = false;

    /**
     * Runs the optional pre-work check once (`--check-before`); failures block (fail) or become a repair task (fix).
     */
    private async checkBeforeWork(): Promise<boolean> {
        const mode = setting<string>(this.settings, 'execution.checkBefore');
        if (mode === 'no' || this.checkedBefore || this.options.mode === 'maintenance') return true;
        const check = setting<string | null | undefined>(this.settings, 'execution.check');
        if (!check) return true;
        if (isCheckPlaceholder(check)) {
            // Nothing to validate: the placeholder records that real validation is not configured (never a pass).
            this.logOnce('Pre-work check skipped: real automated validation is not configured (informational check placeholder).', 'info');
            this.checkedBefore = true;
            return true;
        }
        this.log(`Running the pre-work check: ${check}`);
        const result = await runCheck(this.options.project.root, check, { env: this.options.env });
        if (result.passed) {
            this.checkedBefore = true;
            this.loopWaits.delete('pre-work-check');
            return true;
        }
        if (mode === 'yes-and-fail') {
            const reason = `The project check \`${check}\` fails before work (exit ${String(result.exitCode)}).`;
            const checkWait = this.loopWait('pre-work-check', WAITING_POLICIES.setup, { cause: reason, conditions: check });
            this.setBlocker({ kind: 'setup', title: 'Pre-work check fails', reason, action: 'Fix the project (or run `ptbk fix`); ptbk rechecks automatically.', recheckAt: checkWait.nextAt });
            await this.wait(checkWait.waitMs, { kind: 'setup', reason, skippable: false });
            return false;
        }
        if (!this.claimable) return false;
        const path = await newTaskPath(this.tasksDirectory, 'repair failing project check', Date.now(), this.timeZone);
        const agent = setting<string>(this.settings, 'routing.defaultAgent');
        await writeFile(
            path,
            renderTaskBook({
                title: generatedName(projectText(this.settings.projectLanguage, 'repairCheck'), { taken: await this.takenNames(), timeZone: this.timeZone }),
                description: `The project check \`${check}\` fails before work. Fix the underlying defects without weakening validation.\n\n\`\`\`\n${result.output.slice(-6000)}\n\`\`\``,
                commitments: [`TASK AGENT {${agent}}`, 'TASK ORIGIN maintenance: failing project check'],
            }),
            { flag: 'wx' },
        );
        const outcome = await this.executeMaintenance(path, check);
        this.checkedBefore = outcome.kind === 'completed';
        return this.checkedBefore;
    }

    /** Publishes completed local work through the synchronization coordinator (failures stay pending, never rerun work). */
    private async publish(task?: { readonly name: string; readonly source: string }): Promise<void> {
        if (!this.sync.view()) return;
        const outcome = await this.sync.request('post-commit');
        // Synchronization happens after the result snapshot, so it is recorded as a local (post-commit) event.
        if (task) await (await TaskTrace.open(this.options.project, task)).event('synchronization', { outcome: outcome.outcome, detail: outcome.message }, { local: true }).catch(() => undefined);
    }

    /**
     * Why integrating remote changes now would be unsafe: a running check or result commit (its validated content must
     * not change underneath it), or incoming files that active work owns or that have uncommitted local edits (never
     * overwritten, stashed or reset). Other concurrent work does not prevent integration. With `locked` it is the
     * recheck under the Git lock: accepted desktop changes are not flushed there (that commit needs the same lock), so
     * they count as the uncommitted edits they are.
     */
    private async integrationBlocker(incomingFiles: readonly string[], locked = false): Promise<string | undefined> {
        const validating = [...this.units.values()].find((unit) => unit.current && ['checking', 'finalizing', 'committing'].includes(unit.current.phase));
        if (validating) return `"${validating.label}" is validating or committing its result; integration happens after it`;
        if (!this.repositoryRoot) return 'the project is not in a Git working tree';
        const base = toProjectRelative(this.repositoryRoot, this.options.project.root);
        const incoming = incomingFiles.map((file) => (base && base !== '.' && file.startsWith(`${base}/`) ? file.slice(base.length + 1) : file));
        // Accepted desktop changes of incoming files are committed first, so integration never overwrites them.
        if (!locked) await this.desktopFiles.flushPaths(incoming.map((file) => join(this.options.project.root, file))).catch(() => undefined);
        const dirty = await captureSnapshot({ project: this.options.project, repositoryRoot: this.repositoryRoot });
        const owned = incoming.filter((file) => this.ownership.ownerOf(file));
        if (owned.length) return `active work owns incoming files (${owned.slice(0, 5).join(', ')}); integration happens once it releases them`;
        const overlap = incoming.filter((file) => dirty[file] !== undefined);
        if (overlap.length) return `uncommitted local changes of incoming files (${overlap.slice(0, 5).join(', ')}) are preserved`;
        return undefined;
    }

    /**
     * Hands a merge needing judgment to the ordinary Fixer (one unfinished task per condition; no new channel). The
     * local branch is unchanged: the merge was aborted, so local tasks continue meanwhile.
     */
    private async scheduleSyncConflict(conflict: { readonly upstream: string; readonly branch: string; readonly files: readonly string[]; readonly incoming: number }): Promise<void> {
        const origin = 'maintenance: synchronization conflict';
        const queue = await this.readQueue();
        if (queue.tasks.some((task) => task.origin === origin && !task.doneStamps.length && task.status !== 'done' && task.status !== 'failed' && task.status !== 'cancelled')) return;
        const fixer = await this.catalog.resolve('@Fixer');
        if (fixer.kind !== 'agent') {
            this.logOnce(`Synchronization conflict with ${conflict.upstream} (${conflict.files.join(', ')}): Fixer is unavailable, so the conflict stays visible until it is resolved manually.`, 'warning');
            return;
        }
        const path = await newTaskPath(this.tasksDirectory, 'resolve synchronization conflict', Date.now(), this.timeZone);
        await writeFile(
            path,
            renderTaskBook({
                title: generatedName(projectText(this.settings.projectLanguage, 'syncConflict', { upstream: conflict.upstream }), { taken: await this.takenNames(), timeZone: this.timeZone }),
                description: [
                    `Automatic Git synchronization could not merge \`${conflict.upstream}\` (${conflict.incoming} incoming commit(s)) into \`${conflict.branch}\`: both sides changed ${conflict.files.map((file) => `\`${file}\``).join(', ')}. The merge was aborted, so the local branch, history and working tree are unchanged.`,
                    `Integrate the remote changes with a visible merge: run \`git merge --no-ff --no-commit ${conflict.upstream}\`, resolve each conflict so that both intents are kept (inspect \`git log ${conflict.branch}...${conflict.upstream}\`), consult your team only when a genuine judgment is needed, then \`git add\` the resolved files and finish with \`git commit --no-edit -m ${JSON.stringify(prefixedSubject(`Merge ${conflict.upstream} into ${conflict.branch} (conflicts resolved by Fixer)`, 'git.merge')).replaceAll('`', '\\`').replaceAll('$', '\\$')} --trailer "PTBK-Source: engine" --trailer "PTBK-Type: git.merge" --trailer "PTBK-Agent: Fixer"\`. This merge commit is the one exception to "do not commit yourself".`,
                    'Never rebase, reset, amend, force-push or discard either side. If the conflict cannot be resolved safely, abort the merge (`git merge --abort`) and explain why.',
                ].join('\n\n'),
                commitments: ['TASK AGENT @Fixer', 'TASK PURPOSE OPERATIONAL', `TASK ORIGIN ${origin}`],
            }),
            { flag: 'wx' },
        );
        const commit = this.commitMode ? await this.commitAuthoring([path], `Ask Fixer to resolve the synchronization conflict with ${conflict.upstream}`).catch(() => undefined) : undefined;
        this.log(`Synchronization conflict with ${conflict.upstream} handed to Fixer (${toProjectRelative(this.options.project.root, path)}${commit ? `, ${commit.slice(0, 8)}` : ''}).`, 'warning');
        this.wake();
    }

    /**
     * Records a checkpointed result of an older engine's task worktree as completed once it was merged into the project
     * branch (task worktrees were removed; their pending results are never deleted).
     */
    private async completeIntegratedRecord(record: ActiveRecord): Promise<void> {
        const repositoryRoot = this.repositoryRoot!;
        await this.state.dropParked(record.taskTitle);
        const worktreeProject = resolve(record.worktree!, relative(repositoryRoot, this.options.project.root));
        await this.gitMutex.run(() => finishWorktree(repositoryRoot, { root: record.worktree!, projectRoot: worktreeProject, branch: isolationBranch(record.runId) }, this.options.project.root)).catch((error: unknown) => this.log(`Could not remove the worktree ${record.worktree}: ${errorMessage(error)}`, 'warning'));
        const integration = (await git(repositoryRoot, ['rev-parse', 'HEAD'])).stdout.trim() || undefined;
        await (await TaskTrace.open(this.options.project, { name: record.taskTitle, source: record.sourcePath })).event('integrated', { runId: record.runId, result: record.commitSha ?? null, head: integration ?? null }, { local: true }).catch(() => undefined);
        await this.state.appendResult({
            taskRef: record.taskRef,
            taskName: record.taskTitle,
            title: record.taskTitle,
            kind: record.kind,
            outcome: 'completed',
            agent: record.routing.agent,
            harness: record.routing.harness,
            model: record.routing.model,
            source: record.sourcePath,
            thinkingLevel: record.routing.thinkingLevel,
            commit: record.commitSha,
            attempts: record.attempt,
            summary: `The isolated result was merged into the project branch${integration ? ` (now at ${integration.slice(0, 8)})` : ''}.`,
            startedAt: record.startedAt,
            endedAt: new Date().toISOString(),
            trace: `${traceDirectoryOf(record.sourcePath)}/harness.log`,
            occurrence: record.occurrence,
            engineVersion: ENGINE_VERSION,
        });
        this.recentResults = (await this.state.recentResults(20)).map(resultView);
        this.completed++;
        this.log(`"${record.taskTitle}" is complete: its isolated result is merged into the project branch.`);
        void this.publish({ name: record.taskTitle, source: record.sourcePath });
    }

    /** One manual synchronization cycle through the shared coordinator (never a second scheduler). */
    public async synchronizeNow(): Promise<SyncOutcome> {
        return await this.sync.request('manual');
    }

    /**
     * Applies one saved tool-management operation under this engine's coordination: the same shared implementation as
     * a stopped project's CLI, with the in-use set of active work, the Git lock and synchronization attempts. The new
     * inventory is effective at once, also for the task running now.
     */
    public async toolOperation(request: ToolOperationRequest, expectedTool?: ToolRecord): Promise<ToolOperationOutcome> {
        this.harnessUsageService.invalidate();
        const configPath = this.options.project.configPath;
        // Never attribute the configuration write to the active task while it is being committed separately.
        const alreadyAuthored = this.authoredPaths.has(configPath);
        this.authoredPaths.add(configPath);
        try {
            const outcome = await applyToolOperation(this.options.project, request, {
                expectedTool,
                env: this.options.env,
                inUse: this.toolsInUse(),
                gitLock: (action) => this.gitMutex.run(action),
                sync: { before: async () => void (await this.sync.request('pre-commit')), after: async () => void this.sync.request('post-commit') },
                timeZone: this.timeZone,
            });
            if (outcome.status !== 'needs-acknowledgement') {
                await this.refreshLive();
                this.log(`${outcome.summary}${outcome.status === 'applied' && outcome.commit ? ` (${outcome.commit.slice(0, 8)})` : ''}${outcome.notes.length ? ` — ${outcome.notes.join(' ')}` : ''}`);
                this.wake();
            }
            return outcome;
        } finally {
            if (!alreadyAuthored) this.authoredPaths.delete(configPath);
        }
    }

    /** First enabled native account that cannot serve work until its owner signs in. */
    public harnessNeedingSignIn(): RecoveryTarget | undefined {
        const tool = this.pool?.instances().find(item => item.authentication === 'NATIVE' && this.pool.inspectionOf(item.name)?.problem === 'signed-out');
        if (!tool) return undefined;
        const plugin = this.pool.plugin(tool.name);
        if (!plugin) return undefined;
        let context = this.pool.context(tool.name);
        // An existing implicit shared Claude home is migrated only after the owner has verified a new login.
        // Explicit account selectors continue to address the operator's chosen store.
        if (plugin.id === 'claude-code' && !tool.accountProfile && this.options.env.CLAUDE_CONFIG_DIR === undefined && this.options.env.CLAUDE_SECURESTORAGE_CONFIG_DIR === undefined) {
            const isolated = { ...tool, accountProfile: 'project-' + shortHash(this.options.project.root + '\0' + tool.name, 24) };
            context = { ...context, tool: isolated, env: this.pool.environment(isolated) };
        }
        return { plugin, tool, context };
    }

    /** Current usage of the selected saved harness instance, shared by the Console and App. */
    public async harnessUsage(name: string, refresh = false): Promise<HarnessUsageSnapshot> {
        const tool = this.pool.allInstances().find(item => item.name === name);
        const plugin = tool && this.pool.plugin(name);
        if (!tool || !plugin) throw new PtbkError('The harness no longer exists.', { kind: 'not-found' });
        const context = this.pool.context(name);
        const sharedWith = tool.accountProfile && plugin.accountHomeVariable && tool.authentication === 'NATIVE'
            ? this.pool.allInstances().filter(other => other.name !== name && other.variant === tool.variant && other.authentication === 'NATIVE' && other.accountProfile === tool.accountProfile && toolRuntime(other) === toolRuntime(tool)).map(other => other.name).slice(0, 256)
            : [];
        const inspection = this.pool.inspectionOf(name);
        if (!tool.isEnabled || !inspection) return { status: 'unavailable', observedAt: null, meters: [], plan: null, sharedWith, settingsUrl: usageSettings(plugin.id, tool.authentication === 'API_KEY') };
        return await this.harnessUsageService.read(context, inspection, refresh, sharedWith);
    }

    /** Adapts the real project tool inventory to browser credential maintenance without a second configuration store. */
    public harnessToolsBackend(): HarnessToolsBackend {
        const profilePrefix = 'project-' + shortHash(this.options.project.root, 24) + '-';
        const prepare: HarnessToolsBackend['prepare'] = (target, method, key) => {
            const profile = profilePrefix + randomUUID();
            const variable = 'PTBK_TOOL_' + shortHash(target.tool.name, 16).toUpperCase() + '_API_KEY';
            const tool: HarnessToolRecord = method === 'account'
                ? { ...target.tool, isEnabled: true, authentication: 'NATIVE', apiKey: undefined, accountProfile: profile }
                : { ...target.tool, isEnabled: true, authentication: 'API_KEY', apiKey: '${{ env.' + variable + ' }}', accountProfile: undefined };
            const env = instanceEnvironment(target.plugin, tool, key ? { name: variable, value: key, source: '.env' } : undefined, this.options.env);
            return { projectRoot: this.options.project.root, tool, env, executablePath: target.context.executablePath };
        };
        const discard: HarnessToolsBackend['discard'] = async context => {
            const profile = context.tool?.accountProfile;
            const plugin = context.tool && HARNESS_PLUGINS.find(item => item.variant === context.tool!.variant);
            if (plugin && profile?.startsWith(profilePrefix)) await rm(accountHome(plugin, profile, this.options.env), { recursive: true, force: true });
        };
        const saveCredentials = async (target: HarnessToolTarget, context: import('../harness/types.js').HarnessContext, key?: string, verified = true): Promise<void> => {
            const tool = context.tool!;
            const changes = { ...(verified ? { enable: true as const } : {}), authentication: tool.authentication, accountProfile: tool.accountProfile ?? null,
                apiKeyEnv: tool.authentication === 'API_KEY' ? parseEnvironmentReference(tool.apiKey)! : null };
            const operation: ToolOperationRequest['operation'] = target.configured
                ? { kind: 'modify', name: target.tool.name, changes }
                : { kind: 'add', tool: { type: 'HARNESS', variant: tool.variant, name: tool.name, authentication: tool.authentication,
                    ...(tool.accountProfile ? { accountProfile: tool.accountProfile } : {}), ...(tool.authentication === 'API_KEY' ? { apiKeyEnv: parseEnvironmentReference(tool.apiKey)! } : {}) } };
            const result = await this.toolOperation({ operation, via: 'api', acknowledgements: { force: true },
                ...(key ? { secret: { variable: parseEnvironmentReference(tool.apiKey)!, value: key } } : {}) }, target.configured ? target.tool : undefined);
            if (result.status === 'needs-acknowledgement') throw new PtbkError(result.summary, { kind: 'conflict' });
            if (verified) this.pool.authenticated(context);
            await this.recheckTools();
            if (verified) { this.resumeHarnessChats(legacyHarnessId(target.plugin.id)); this.resumeHarnessChats(instanceHarnessToolId(target.tool.name)); }
        };
        const targetsFor = async (selected: readonly { plugin: HarnessPlugin; record?: HarnessToolRecord }[], managed = false): Promise<HarnessToolTarget[]> => {
                const targets: HarnessToolTarget[] = [];
                for (const { plugin, record } of selected) {
                    const active = record?.isEnabled === true;
                    const initial = nativeSetupTool(plugin, shortHash(this.options.project.root, 24));
                    let name = initial.name;
                    for (let suffix = 2; !record && this.settings.tools.some(tool => tool.name === name); suffix++) name = `${initial.name}-${suffix}`;
                    const tool = record ?? { ...initial, name };
                    const context = record ? this.pool.context(record.name) : { projectRoot: this.options.project.root, tool, env: this.pool.environment(tool) };
                    if (active && !this.pool.inspectionOf(tool.name)) await this.pool.refresh([tool.name]);
                    let inspection = active ? this.pool.inspectionOf(tool.name) : undefined;
                    if (!inspection) {
                        // Catalog availability is a PATH lookup, never an auth probe or an inference call for an
                        // adapter the owner chose not to use. Its credentials (including shared host logins) are irrelevant.
                        const executablePath = process.platform === 'win32' ? (await windowsHarnessCandidates(plugin, context.env).next()).value : await which(plugin.executable, context.env);
                        inspection = { id: plugin.id, displayName: plugin.displayName, installed: Boolean(executablePath), executablePath,
                            authenticated: 'unknown', authentication: 'unknown', usable: false, models: [], thinkingLevels: plugin.thinkingLevels,
                            capabilities: plugin.capabilities, summary: active ? 'Not inspected yet.' : 'Not enabled for this project.', checkedAt: Date.now() } satisfies HarnessInspection;
                    }
                    // A catalog candidate has not been launch-verified; explicit sign-in can resolve the runnable path.
                    const executablePath = active && inspection.problem !== 'unstartable' ? inspection.executablePath : undefined;
                    targets.push({ plugin, tool, context: { ...context, executablePath }, inspection, configured: Boolean(record), ...(managed && record ? { instanceId: instanceHarnessToolId(record.name) } : {}) });
                }
                return targets;
        };
        const legacyTargets = async (): Promise<HarnessToolTarget[]> => {
                const records = this.pool.allInstances();
                // The v1 App identifies adapter variants, not individual records. Prefer enabled hosted credentials over
                // a local connection of the same variant; a disabled record must never shadow an enabled one.
                const selected = HARNESS_PLUGINS.map(plugin => {
                    const matching = records.filter(tool => tool.variant === plugin.variant);
                    const enabled = matching.filter(tool => tool.isEnabled);
                    const record = enabled.find(tool => tool.authentication !== 'NONE' && !tool.inferenceRuntime)
                        ?? enabled[0] ?? matching.find(tool => tool.authentication !== 'NONE' && !tool.inferenceRuntime) ?? matching[0];
                    return { plugin, record };
                });
                selected.sort((a, b) => {
                    const order = (record: HarnessToolRecord | undefined): number => record ? records.indexOf(record) : Infinity;
                    return order(a.record) - order(b.record);
                });
                return await targetsFor(selected);
        };
        return {
            targets: legacyTargets,
            usage: (target, refresh) => this.harnessUsage(target.tool.name, refresh),
            managedTargets: async () => {
                const records = this.pool.allInstances();
                return await targetsFor(records.flatMap(record => {
                    const plugin = HARNESS_PLUGINS.find(item => item.variant === record.variant);
                    return plugin ? [{ plugin, record }] : [];
                }), true);
            },
            manage: async (request, target, actor, access, signal) => {
                if (request.action === 'add') {
                    const plugin = HARNESS_PLUGINS.find(item => item.id === request.variant);
                    if (!plugin) throw new PtbkError('Unknown harness adapter.', { kind: 'usage' });
                    if (this.settings.tools.some(tool => tool.name === request.name)) throw new PtbkError('This tool name is already in use.', { kind: 'conflict' });
                    if (!plugin.accountHomeVariable && !plugin.setupApiKey) throw new PtbkError('This adapter needs host-side authentication setup.', { kind: 'usage' });
                    const candidate: HarnessToolRecord = { ...nativeSetupTool(plugin), name: request.name, isEnabled: false,
                        ...(plugin.accountHomeVariable ? { accountProfile: profilePrefix + randomUUID() } : {
                            authentication: 'API_KEY' as const, apiKey: '${{ env.PTBK_TOOL_' + shortHash(randomUUID(), 16).toUpperCase() + '_API_KEY }}',
                        }) };
                    const context = { projectRoot: this.options.project.root, tool: candidate, env: this.pool.environment(candidate), signal };
                    const inspected = await plugin.inspect(context);
                    if (!inspected.installed) {
                        const result = await installHarness(plugin, context);
                        if (result.outcome !== 'installed') throw new PtbkError('The harness could not be installed on the engine host.', { kind: 'usage' });
                    }
                    if (signal.aborted) throw new PtbkError('Setup was cancelled.', { kind: 'conflict' });
                    return await access.commitHarnessToolManagement(actor, async () => await this.toolOperation({
                        operation: { kind: 'add', tool: { type: 'HARNESS', variant: candidate.variant, name: candidate.name,
                            isEnabled: false, authentication: candidate.authentication, ...(candidate.accountProfile ? { accountProfile: candidate.accountProfile } : {}), ...(candidate.apiKey ? { apiKeyEnv: parseEnvironmentReference(candidate.apiKey)! } : {}) } }, via: 'api',
                    }));
                }
                if (!target) throw new PtbkError('The harness no longer exists.', { kind: 'not-found' });
                const name = target.tool.name;
                const current = this.pool.allInstances();
                const index = current.findIndex(item => item.name === name);
                const adjacent = current[index + (request.direction === 'up' ? -1 : 1)];
                const operation: ToolOperationRequest['operation'] = request.action === 'rename'
                    ? { kind: 'modify', name, rename: request.name!, changes: {} }
                    : request.action === 'move'
                        ? { kind: 'move', name, ...(adjacent ? request.direction === 'up' ? { before: adjacent.name } : { after: adjacent.name } : {}) }
                        : { kind: request.action, name };
                if (request.action === 'move' && !adjacent) return { status: 'no-op', summary: 'Already at the end of the list.', notes: [] };
                const result = await access.commitHarnessToolManagement(actor, async () => await this.toolOperation({
                    operation, via: 'api', acknowledgements: { force: request.finishCurrent, confirmLastOfType: request.confirmLast },
                }, target.tool));
                if (result.status === 'applied' && (request.action === 'remove' || request.action === 'disable' || request.action === 'rename' || request.action === 'enable')) {
                    this.resumeHarnessChats(instanceHarnessToolId(name));
                    this.resumeHarnessChats(legacyHarnessId(target.plugin.id));
                }
                return result;
            }, prepare, commit: (target, context, key) => saveCredentials(target, context, key), discard,
            verify: async (plugin, context, inspection, timeoutMs) => {
                const tool = context.tool;
                if (!tool || tool.authentication !== 'NONE') return await verifyHarness(plugin, context, inspection, timeoutMs);
                // A credential-free connection must never run the hosted default check. For a managed runtime, resolve
                // the same real local model and transport used by the scheduler; otherwise retain its explicit endpoint.
                if (!inspection.usable || toolRuntime(tool) === 'official') return { diagnostic: inspection.usable ? 'No credential-free endpoint is configured.' : inspection.summary };
                if (!tool.inferenceRuntime) {
                    const call = { plugin, inspection, env: context.env, signal: context.signal, baseUrl: tool.baseUrl, timeoutMs };
                    const result = await functionalCheck(call);
                    return result.ok ? { call } : { diagnostic: result.summary };
                }
                const defaults = await this.pool.defaults(tool.name);
                const localRoute = defaults.model && this.pool.localRoute(tool, defaults.model);
                if (!localRoute) return { diagnostic: 'No usable local model route is available.' };
                const call = { plugin, inspection, env: context.env, signal: context.signal, ...defaults, localRoute, timeoutMs };
                const result = await functionalCheck(call);
                return result.ok ? { call } : { diagnostic: result.summary };
            },
            onConfigurationChange: listener => {
                // Config edits may originate in the Console, CLI or Git, not only this App. Emit the same event for
                // each affected adapter so a long-lived Home page drops obsolete requests without another login/check.
                const fingerprint = () => new Map([...HARNESS_PLUGINS.map(plugin => [plugin.id, JSON.stringify((this.pool?.allInstances() ?? []).filter(tool => tool.variant === plugin.variant))] as const), ...(this.pool?.allInstances() ?? []).map(tool => [instanceHarnessToolId(tool.name), JSON.stringify(tool)] as const)]);
                let before = fingerprint();
                return this.onChange(() => {
                    const after = fingerprint();
                    for (const id of new Set([...before.keys(), ...after.keys()])) if (after.get(id) !== before.get(id)) listener(id);
                    before = after;
                });
            },
            onFailure: listener => this.pool.onAuthenticationFailure(listener),
            temporarilyUnavailable: async (target, availability, diagnostic) => { this.pool.markAvailability(target.tool.name, { diagnostic, availability }, target.context); await this.recheckTools(); },
            verified: async target => { this.pool.authenticated(target.context); await this.recheckTools(); this.resumeHarnessChats(legacyHarnessId(target.plugin.id)); this.resumeHarnessChats(instanceHarnessToolId(target.tool.name)); },
            signOut: async target => {
                const context = prepare(target, 'account');
                await saveCredentials(target, context, undefined, false);
                // A committed profile can be explicitly referenced by another project; sign-out only detaches this one.
            },
        };
    }

    /** Wake waiting work after the owner's real check of this exact account. */
    public async harnessSignedIn(target: RecoveryTarget, availability?: HarnessAvailability): Promise<void> {
        const profile = target.context.tool?.accountProfile;
        if (profile && profile !== target.tool.accountProfile) {
            const result = await this.toolOperation({ operation: { kind: 'modify', name: target.tool.name, changes: { accountProfile: profile } }, via: 'api' }, target.tool);
            if (result.status === 'needs-acknowledgement') throw new PtbkError(result.summary, { kind: 'conflict' });
        }
        this.pool.authenticated(target.context);
        if (availability) this.pool.markAvailability(target.context.tool?.name ?? target.tool.name, { diagnostic: 'Live verification deferred while the provider is unavailable.', availability }, target.context);
        await this.recheckTools();
        this.resumeHarnessChats(legacyHarnessId(target.plugin.id)); this.resumeHarnessChats(instanceHarnessToolId(target.tool.name));
    }

    /** Only an authentication blocker gets a sign-in action, never a quota or transient network failure. */
    private aiToolNeedingSignIn(cause: string): string | undefined {
        const text = cause.toLowerCase();
        const inventory = this.pool?.all() ?? [];
        const noUsableHarness = /^No usable (?:read-only )?harness(?: supports read-only turns)?\.$/.test(cause) && !inventory.some(item => item.tool.isEnabled && item.inspection?.usable);
        const tool = inventory.find(item => {
            if (!item.tool.isEnabled || item.inspection?.problem !== 'signed-out') return false;
            const plugin = HARNESS_PLUGINS.find(candidate => candidate.variant === item.tool.variant);
            // An unrelated signed-out adapter must not suspend a network, routing or quota retry. Actual invocation
            // authentication failures carry their instance's repair command; preflight routing names the adapter.
            return noUsableHarness || [item.tool.name, plugin?.id, plugin?.displayName].some(label => label && text.includes(label.toLowerCase()));
        });
        const plugin = tool && HARNESS_PLUGINS.find(item => item.variant === tool.tool.variant);
        return plugin && tool ? (inventory.filter(item => item.tool.variant === tool.tool.variant && item.tool.isEnabled).length > 1 ? instanceHarnessToolId(tool.tool.name) : legacyHarnessId(plugin.id)) : undefined;
    }

    /** A real verified response wakes each waiting reply once; elapsed time alone never retries expired credentials. */
    private resumeHarnessChats(id: string): void {
        for (const entry of this.chatRechecks.values()) if (entry.schedule.aiToolId === id) {
            this.armChatRecheck(entry.name, { ...entry.schedule, aiToolId: undefined, nextAt: new Date().toISOString() });
        }
        void this.saveChatRechecks();
    }

    /**
     * Reinspects every tool now (no browser launch, no model call), e.g. after an attended native sign-in in another
     * terminal: cached readiness would otherwise hide the new login until its next periodic inspection.
     */
    public async recheckTools(): Promise<ToolsView> {
        this.harnessUsageService.invalidate();
        await this.refreshTools(true);
        this.wake();
        return this.tools;
    }

    /** The current or last local models operation. */
    private localJob?: LocalModelsJobView;

    /** Cancels the running local models operation. */
    private localJobController?: AbortController;

    /**
     * Local models of this engine host through the shared setup state machine and runtime operations (the same code as
     * `ptbk tool setup-local` and `ptbk tool runtime`): `discover` plans read-only, `setup` prepares an accepted plan in
     * the background and saves its records in one scoped commit, `runtime` runs a runtime action (maintenance in the
     * background), `cancel` stops the running operation. Host prerequisites never create a project commit.
     */
    public async localModels(request: LocalModelsRequest): Promise<unknown> {
        const env = this.options.env;
        const tools = this.settings.tools;
        switch (request.action) {
            case 'discover': {
                const discovery = await discoverLocalSetup(env, tools, { ...(request.choices?.endpoint ? { endpoint: request.choices.endpoint } : {}), ...(request.choices?.runtime ? { runtime: request.choices.runtime } : {}) });
                const plan = planLocalSetup(discovery, tools, request.choices ?? {});
                return { hardware: discovery.hardware, runtimes: discovery.runtimes.map((entry) => ({ variant: entry.variant, displayName: entry.displayName, summary: entry.observation.summary, running: entry.observation.running, problem: entry.observation.problem, installable: Boolean(entry.installation) })), harnesses: discovery.harnesses, plan, description: describeLocalPlan(plan) };
            }
            case 'cancel':
                this.localJobController?.abort();
                return { job: this.localJob };
            case 'runtime': {
                const tool = tools.find((candidate): candidate is InferenceRuntimeToolRecord => candidate.type === 'INFERENCE_RUNTIME' && candidate.name === request.runtime);
                if (!tool) throw new PtbkError(`No local model runtime is named "${request.runtime ?? ''}".`, { kind: 'not-found', effect: 'Nothing was changed.' });
                const action = request.runtimeAction ?? 'status';
                const runtimeRequest = { runtime: tool.name, action, ...(request.model ? { model: request.model } : {}), ...(request.acknowledged ? { acknowledged: true } : {}) };
                if (action === 'status' || action === 'models' || action === 'update' || action === 'uninstall') return { outcome: await runRuntimeAction({ tool, env, project: this.options.project.root }, runtimeRequest) };
                return { job: this.startLocalJob('runtime', `${action}${request.model ? ` ${request.model}` : ''} on ${tool.name}`, action, async (signal, progress) => {
                    const outcome = await runRuntimeAction({ tool, env, project: this.options.project.root, signal, onProgress: (item) => progress({ stage: action, message: item.message ?? item.stage, ...(item.completedBytes !== undefined ? { completedBytes: item.completedBytes } : {}), ...(item.totalBytes !== undefined ? { totalBytes: item.totalBytes } : {}) }), onWait: (holder) => progress({ stage: action, message: `Waiting for ${holder.label} (another Promptbook engine)…` }) }, runtimeRequest);
                    return { state: outcome.status, message: outcome.summary, notes: [...outcome.notes, ...outcome.next] };
                }) };
            }
            case 'setup': {
                const choices = request.choices ?? {};
                return { job: this.startLocalJob('setup', 'Add local models', 'discovering', async (signal, progress) => {
                    const discovery = await discoverLocalSetup(env, this.settings.tools, { ...(choices.endpoint ? { endpoint: choices.endpoint } : {}), ...(choices.runtime ? { runtime: choices.runtime } : {}), signal });
                    const plan = planLocalSetup(discovery, this.settings.tools, choices);
                    const result = await prepareLocalSetup(env, plan, { accepted: true, project: this.options.project.root, signal, onProgress: (item) => progress(item) });
                    const notes = [...result.completed, ...result.pending];
                    if (result.status !== 'ready') return { state: result.status === 'cancelled' ? 'cancelled' : 'failed', message: result.summary, notes };
                    if (result.operation) {
                        const saved = await this.toolOperation({ operation: result.operation, acknowledgements: { force: false, confirmLastOfType: false }, via: request.via });
                        if (saved.status === 'needs-acknowledgement') return { state: 'failed', message: saved.summary, notes };
                        notes.unshift(saved.summary);
                    }
                    return { state: 'completed', message: result.summary, notes };
                }) };
            }
            default:
                throw new PtbkError(`Unknown local models action "${String((request as { action?: unknown }).action)}".`, { kind: 'usage' });
        }
    }

    /**
     * Runs one background local models operation (one at a time per engine; host-wide maintenance is also serialized
     * across engines by the runtime operations themselves). Its progress is part of the tools view.
     */
    private startLocalJob(kind: LocalModelsJobView['kind'], label: string, stage: string, work: (signal: AbortSignal, progress: (item: { readonly stage: string; readonly message: string; readonly completedBytes?: number; readonly totalBytes?: number }) => void) => Promise<{ readonly state: LocalModelsJobView['state']; readonly message: string; readonly notes?: readonly string[] }>): LocalModelsJobView {
        if (this.localJob?.state === 'running') throw new PtbkError(`A local models operation is running: ${this.localJob.label}.`, { kind: 'conflict', effect: 'Nothing was started.', next: ['Wait for it, or cancel it first.'] });
        const controller = new AbortController();
        this.localJobController = controller;
        const id = randomUUID();
        let lastTouch = 0;
        this.localJob = { id, kind, label, stage, state: 'running', message: `${label}…`, startedAt: new Date().toISOString() };
        this.touch();
        const progress = (item: { readonly stage: string; readonly message: string; readonly completedBytes?: number; readonly totalBytes?: number }): void => {
            if (this.localJob?.id !== id) return;
            this.localJob = { ...this.localJob, stage: item.stage, message: item.message, ...(item.completedBytes !== undefined ? { completedBytes: item.completedBytes } : {}), ...(item.totalBytes !== undefined ? { totalBytes: item.totalBytes } : {}) };
            // Download progress is frequent: viewers see it about once a second.
            if (Date.now() - lastTouch > 1000) {
                lastTouch = Date.now();
                this.touch();
            }
        };
        void (async () => {
            let ended: { readonly state: LocalModelsJobView['state']; readonly message: string; readonly notes?: readonly string[] };
            try {
                ended = await work(controller.signal, progress);
            } catch (error) {
                ended = { state: controller.signal.aborted ? 'cancelled' : 'failed', message: (error as Error).message };
            }
            if (this.localJob?.id === id) this.localJob = { ...this.localJob, state: ended.state, stage: ended.state, message: ended.message, endedAt: new Date().toISOString(), ...(ended.notes?.length ? { notes: ended.notes } : {}) };
            if (this.localJobController === controller) this.localJobController = undefined;
            this.log(`${label}: ${ended.message}`, ended.state === 'completed' ? 'info' : 'warning');
            await this.refreshTools(true).catch(() => undefined);
            this.wake();
        })();
        return this.localJob;
    }

    /**
     * Feedback for a run waiting for its prerequisite tasks once all of them are settled (completed, retired, cancelled, marked
     * failed or removed), or `undefined` while one still needs work. Failure recovery of a prerequisite keeps the wait:
     * the dependency is real, and its problem is surfaced on the prerequisite itself.
     */
    private async prerequisitesSettled(record: ActiveRecord): Promise<string | undefined> {
        const tasks = (await this.readQueue()).tasks;
        const completed: string[] = [];
        const other: string[] = [];
        for (const name of record.waitingTasks ?? []) {
            const task = findTask(tasks, formatAgentReference(name)).task;
            if (!task) other.push(`{${name}} was removed`);
            else if (task.status === 'done' || (isRecurring(task) && task.doneStamps.length > 0)) completed.push(`{${task.title}}`);
            else if (task.status === 'retired' || task.status === 'cancelled' || task.status === 'failed') other.push(`{${task.title}} was ${task.status === 'retired' ? 'retired' : task.status === 'cancelled' ? 'cancelled' : 'marked failed'}`);
            else return undefined;
        }
        return [
            completed.length ? `The prerequisite ${completed.join(', ')} you created was completed and committed.` : '',
            other.length ? `The prerequisite ${other.join(', ')} without being completed; continue without it if the task allows it, otherwise report the task as blocked with the reason.` : '',
            'Continue this task from the current state of the files and its recorded external actions; do not repeat completed steps or confirmed actions.',
        ]
            .filter(Boolean)
            .join(' ');
    }

    /** A lost or unknown handoff is never interpreted as an explicit return. */
    private browserHandoffPending(record: ActiveRecord): boolean {
        return record.phase === 'awaiting-user' && Boolean(record.waitingBrowser && !this.options.browserHandoffs?.wait(record.waitingBrowser)?.ready);
    }

    /** Both owner decisions and Wallet requests use the same durable task checkpoint. */
    private waitAction(id: string): ReturnType<WalletSubEngine['action']> {
        return this.integrations.action(id) ?? this.wallet.action(id);
    }

    /** Whether a run waits for a Wallet login request that is still pending (an unknown request never blocks). */
    private walletPending(record: ActiveRecord): boolean {
        return record.phase === 'awaiting-user' && Boolean(record.waitingWallet) && this.waitAction(record.waitingWallet!)?.state === 'pending';
    }

    /**
     * Checkpoints a run waiting for a person (an answer or a recovery decision): its resources are released so independent
     * work continues, while the files it already changed stay owned by it (work needing them waits visibly, nothing is
     * mixed into another result). Returns whether the run was checkpointed.
     */
    private async checkpoint(record: ActiveRecord): Promise<boolean> {
        const files = this.ownership.owned(record.runId);
        const parked = { ...record, ownedFiles: files.length ? files : record.ownedFiles };
        await this.state.park(parked);
        await (await TaskTrace.open(this.options.project, { name: record.taskTitle, source: record.sourcePath })).event('checkpointed', { phase: record.phase, chat: record.waitingChat ?? record.recoveryChat, ...(record.waitingWallet ? { wallet: record.waitingWallet } : {}), ...(record.waitingBrowser ? { browserHandoff: record.waitingBrowser } : {}), ...(record.waitingTasks ? { tasks: record.waitingTasks } : {}), ownedFiles: parked.ownedFiles ?? [] });
        const kept = parked.ownedFiles?.length ? ` It keeps its changes in ${parked.ownedFiles.slice(0, 4).join(', ')}${parked.ownedFiles.length > 4 ? ', …' : ''}; other work on those files waits.` : '';
        const waiting = record.waitingWallet ? this.waitAction(record.waitingWallet) : undefined;
        const needed = `${waiting?.integration ? 'integration access' : waiting?.problem === 'code' ? 'a one-time code' : 'a login'}${waiting?.origin ? ` for ${waiting.origin}` : ''}`;
        const until =
            record.phase === 'awaiting-task'
                ? `its prerequisite ${(record.waitingTasks ?? []).map((name) => `{${name}}`).join(', ')} is completed (no reply is needed)`
                : record.waitingDecisions?.length
                  ? 'the decisions ' + record.waitingDecisions.join(', ') + ' are settled'
                : record.waitingBrowser
                  ? 'the browser handoff is resolved explicitly'
                  : record.waitingWallet
                  ? waiting?.integration ? 'the owner resolves the request in project integrations' : `${needed} is ${waiting?.problem === 'code' ? 'entered' : 'added'} in the Wallet (protected input, never in a chat)`
                  : `you reply in {${record.waitingChat ?? record.recoveryChat}}`;
        this.log(`"${record.taskTitle}" is checkpointed until ${until}; independent work continues.${kept}`);
        return true;
    }

    /**
     * The baseline of a resumed checkpoint: later commits of other work are the new baseline, while the run's own kept
     * changes keep their original baseline.
     */
    private async resumedPreSnapshot(record: ActiveRecord): Promise<Record<string, string | null>> {
        const fresh = await captureSnapshot({ project: this.options.project, repositoryRoot: this.repositoryRoot! }, new Set([...this.authoredPaths, ...this.ownership.heldByOthers(record.runId)]));
        const preSnapshot: Record<string, string | null> = { ...fresh };
        for (const path of record.ownedFiles ?? []) {
            if (Object.hasOwn(record.preSnapshot, path)) preSnapshot[path] = record.preSnapshot[path]!;
            else delete preSnapshot[path];
        }
        return preSnapshot;
    }

    /**
     * Restores a checkpointed task whose request was resolved, or whose automatic recheck is due, so it resumes at the
     * correct phase without another Start/Run action. Returns whether the recorded runs need reevaluation.
     */
    private async resumeParked(): Promise<boolean> {
        if (!this.repositoryRoot) return false;
        const parked = await this.state.readParked();
        // Rechecks of tasks no longer checkpointed (acknowledged, retried, resumed) no longer wake the loop.
        for (const runId of [...this.recoveryDue.keys()]) if (!parked.some((record) => record.runId === runId)) this.recoveryDue.delete(runId);
        let queue: Awaited<ReturnType<Agenda['readQueue']>> | undefined;
        for (const record of parked) {
            // A question or recheck whose task was completed, retired, marked failed or removed meanwhile is no longer
            // needed: the checkpoint is retired with that reason (the question stays in the chat's history).
            if (!record.worktree && (record.phase === 'awaiting-user' || record.phase === 'awaiting-task' || record.phase === 'failed')) {
                const closed = await this.closedTaskReason(record, (queue ??= await this.readQueue()).tasks);
                if (closed) {
                    await this.retireCheckpoint(record, closed);
                    return true;
                }
            }
            if (record.worktree) {
                // A result of an older engine's task worktree waits for its merge: complete it once its commit is part
                // of the project branch. Unmerged work stays checkpointed and explained, never deleted or resumed here.
                if (record.phase === 'synchronizing' && record.commitSha && (await isIntegrated(this.repositoryRoot, record.commitSha))) {
                    await this.completeIntegratedRecord(record);
                    return true;
                }
                continue;
            }
            if (record.phase === 'failed') {
                // A failed task recovers through automatic rechecks; a question an older engine asked may still be answered.
                const answered = record.recoveryChat ? (await this.chatReplyOf(record.recoveryChat, record.awaitedMessages, RECOVERY_CHOICES, record.answerMessage)).answered : false;
                if (!answered) {
                    const recovery = record.recovery;
                    if (!recovery) {
                        await this.scheduleRecovery(record, await this.assessFailure(record));
                        continue;
                    }
                    const spacing = Math.min(RECOVERY_MIN_SPACING_MS, Number(this.options.env.PTBK_RECOVERY_RECHECK_MS) || RECOVERY_RECHECK_MS);
                    const spacedAt = Date.parse(recovery.scheduledAt ?? recovery.since) + spacing;
                    // The files it failed on are free again: exactly the change it waits for.
                    const released = Boolean(record.blockedFiles?.length) && !this.ownership.conflicts(record.runId, record.blockedFiles!).length;
                    const changed = Date.now() >= spacedAt && (released || (await this.recoveryConditions(record)) !== recovery.conditions);
                    const due = Date.parse(recovery.nextAt) <= Date.now();
                    if (!due && !changed) {
                        this.recoveryDue.set(record.runId, released ? Math.min(spacedAt, Date.parse(recovery.nextAt)) : Date.parse(recovery.nextAt));
                        continue;
                    }
                    await this.startRecheck(record, recovery, changed ? (released ? `${record.blockedFiles!.join(', ')} was released` : 'its source, tools or check changed') : `scheduled after ${recovery.rounds === 1 ? 'the failure' : `${recovery.rounds} failed rounds`}`);
                    return true;
                }
            }
            if (record.phase === 'awaiting-task') {
                // Resumed at its phase once the supporting work is settled; the run's kept changes are its own.
                const settled = await this.prerequisitesSettled(record);
                if (!settled) continue;
                await this.state.unpark({ ...record, feedback: settled, preSnapshot: await this.resumedPreSnapshot(record), instanceId: this.options.instanceId });
                this.log(`Resuming "${record.taskTitle}": its prerequisite ${(record.waitingTasks ?? []).map((name) => `{${name}}`).join(', ')} is settled.`);
                return true;
            }
            if (record.waitingDecisions?.length && !(await this.decisions.settled(record.waitingDecisions))) continue;
            if ((await this.decisions.blocking(record.taskTitle)).length) continue;
            const chat = record.phase === 'awaiting-user' ? record.waitingChat : record.recoveryChat;
            if (chat && !(await this.chatReplyOf(chat, record.awaitedMessages, record.phase === 'failed' ? RECOVERY_CHOICES : undefined, record.answerMessage)).answered) continue;
            if (this.walletPending(record) || this.browserHandoffPending(record)) continue;
            const browserFeedback = record.waitingBrowser ? this.options.browserHandoffs?.wait(record.waitingBrowser)?.feedback : undefined;
            const preSnapshot = await this.resumedPreSnapshot(record);
            const wallet = record.waitingWallet ? this.waitAction(record.waitingWallet) : undefined;
            // The waiting agent learns truthfully how its Wallet request ended: a rejection is never a sign-in.
            const walletFeedback = wallet?.feedback ?? (
                wallet?.state === 'dismissed'
                    ? `The owner rejected the Wallet request for ${wallet.origin}: nothing was provided and it will not be asked again for this task. You are not signed in. Continue with another authorized route that does not need it, or report the task as blocked by this unmet prerequisite.`
                    : wallet?.state === 'resolved' && wallet.resolvedBy === 'manual'
                      ? `The owner signed in to ${wallet.origin} manually in a tab of the project browser and handed it back. While they had it, the tab may have changed: check its current page and state against your latest instructions, verify the access you need, then continue (the browser session is signed in; do not sign in again unless the site asks).`
                      : wallet?.state === 'resolved'
                        ? `The owner completed the Wallet request for ${wallet.origin}. Saved input is not yet a verified sign-in: open the page again and call wallet_login, then verify the access you need.`
                        : undefined);
            await this.state.unpark({ ...record, preSnapshot, instanceId: this.options.instanceId, ...(browserFeedback || walletFeedback ? { feedback: browserFeedback ?? walletFeedback } : {}) });
            if (record.waitingBrowser) this.log('Resuming ' + record.taskTitle + ': its browser handoff was resolved.');
            else this.log(record.waitingWallet ? `Resuming "${record.taskTitle}": its Wallet request was ${wallet?.state === 'dismissed' ? 'rejected' : 'settled'}.` : `Resuming "${record.taskTitle}" after your reply${chat ? ` in {${chat}}` : ''}.`);
            return true;
        }
        return false;
    }

    /**
     * Why a checkpointed task verifiably no longer needs its question or recheck: its source marks it completed, retired,
     * cancelled or failed, or the source was removed and the task exists nowhere else. An unclear source (e.g. a Markdown task
     * renamed while edited) keeps the checkpoint.
     */
    private async closedTaskReason(record: ActiveRecord, tasks: readonly Task[]): Promise<string | undefined> {
        const key = record.taskKey || nameKey(record.taskTitle);
        if (!(await pathExists(resolve(this.options.project.root, record.sourcePath)))) {
            return tasks.some((task) => task.key === key) ? undefined : `its task source ${record.sourcePath} was removed`;
        }
        const inSource = tasks.filter((task) => task.source.relativePath === record.sourcePath);
        // A task Book holds one task, whatever its current title; a Markdown file is matched by the task's name.
        const task = inSource.find((candidate) => candidate.key === key) ?? (record.sourcePath.endsWith('.book') && inSource.length === 1 ? inSource[0] : undefined);
        if (task?.status === 'done') return `{${task.title}} was completed`;
        // A future-scoped transition leaves the current occurrence to finish.
        if (task?.statusScope === 'future') return undefined;
        if (task?.status === 'retired') return `{${task.title}} was retired`;
        if (task?.status === 'cancelled') return `{${task.title}} was cancelled`;
        if (task?.status === 'failed') return `{${task.title}} was marked failed`;
        return undefined;
    }

    /**
     * Retires a checkpoint its task no longer needs: the checkpoint and its file ownership are released, and a question
     * still waiting in its chat is closed with the reason in every client, while the question stays in the history.
     */
    private async retireCheckpoint(record: ActiveRecord, reason: string): Promise<void> {
        if (record.waitingBrowser) await this.options.browserHandoffs?.retire(record.waitingBrowser);
        const chat = record.phase === 'awaiting-user' ? record.waitingChat : record.recoveryChat;
        const answered = chat ? (await this.chatReplyOf(chat, record.awaitedMessages, record.phase === 'failed' ? RECOVERY_CHOICES : undefined, record.answerMessage).catch(() => ({ answered: true }))).answered : true;
        await this.state.dropParked(record.taskTitle);
        this.recoveryDue.delete(record.runId);
        this.ownership.release(record.runId);
        if (chat && !answered) {
            // Another question waiting in the same chat keeps it waiting for the owner.
            const others = (await this.state.readParked()).some((other) => other.waitingChat === chat || other.recoveryChat === chat);
            const agent = record.handover?.agent ?? record.routing.agent ?? setting<string>(this.settings, 'routing.defaultAgent');
            // The responsible agent withdraws exactly the awaited question (other dependencies keep waiting) and
            // explains it once; history and the original ping stay.
            const awaited = record.awaitedMessages ?? (await this.chats.find(chat))?.chat.messages.length;
            await this.chats
                .withdrawRequests(chat, { ...(awaited ? { messages: [awaited] } : {}), by: referenceName(agent), reason: `No reply is needed anymore: ${reason}. The question stays here for reference.`, trailers: { 'Task-Name': record.taskTitle } })
                .then(async (written) => {
                    // A failure-recovery question resolves its chat; an ordinary question leaves it open.
                    if (!others && !written.remaining && record.phase === 'failed') await this.chats.setStatus(chat, 'resolved');
                })
                .catch((error: unknown) => this.log(`The question in {${chat}} could not be closed: ${errorMessage(error)}`, 'warning'));
        }
        await (await TaskTrace.open(this.options.project, { name: record.taskTitle, source: record.sourcePath })).event('checkpoint-retired', { runId: record.runId, phase: record.phase, reason, chat: chat ?? null }, { local: true }).catch(() => undefined);
        this.log(`"${record.taskTitle}" no longer waits: ${reason}.${chat && !answered ? ` Its question in {${chat}} is closed.` : ''}`);
        await this.refreshChats();
    }

    // ── Views ────────────────────────────────────────────────────────────────

    /** Adds or replaces a blocker. */
    private setBlocker(blocker: BlockerView): void {
        this.blockers = [...this.blockers.filter((item) => item.kind !== blocker.kind), blocker];
        this.touch();
    }

    /** Removes blockers of a kind. */
    private clearBlocker(kind: BlockerView['kind']): void {
        const before = this.blockers.length;
        this.blockers = this.blockers.filter((item) => item.kind !== kind);
        if (before !== this.blockers.length) this.touch();
    }

    /** Records an actionable error. */
    private addError(error: ErrorView): void {
        this.errors.push(error);
        if (this.errors.length > 50) this.errors.splice(0, this.errors.length - 50);
        this.touch();
    }

    /** Logs a supervisor error with diagnostics. */
    private async reportError(phase: string, error: unknown, task?: string): Promise<void> {
        const trace = await recordDiagnostic(this.options.project, { phase, message: errorMessage(error), details: error instanceof PtbkError ? error.details : { stack: (error as Error)?.stack } });
        const next = error instanceof PtbkError ? error.details.next?.[0] : undefined;
        this.addError({ at: new Date().toISOString(), summary: errorMessage(error), phase, task, trace, next });
        this.log(`${phase}: ${errorMessage(error)}`, 'error');
    }

    /** Logs a message once per process. */
    private readonly logged = new Set<string>();

    /** Logs once. */
    private logOnce(text: string, level: ActivityView['level']): void {
        if (this.logged.has(text)) return;
        this.logged.add(text);
        this.log(text, level);
    }

    /** Next known scheduled time (for summaries). */
    public get nextScheduledTime(): number | undefined {
        return this.nextKnownTime;
    }

    /**
     * Executes one engine-created maintenance task (e.g. `ptbk fix`) through the common lifecycle.
     */
    public async executeMaintenance(taskPath: string, check: string, options: { readonly tool?: string } = {}): Promise<ExecutionOutcome> {
        await this.refreshContext();
        const source = await readFile(taskPath, 'utf8');
        const task = readTaskBook({ source, path: taskPath, relativePath: toProjectRelative(this.options.project.root, taskPath), order: 0, timeZone: this.timeZone });
        if (!task) throw new PtbkError('The maintenance task could not be read.', { kind: 'internal' });
        let route = await this.route(task);
        // Explicit maintenance completes unresolved choices with plugin defaults within the agent's and task's MODEL.
        if ((route.kind === 'needs-assignment' || options.tool) && task.routing.agent) {
            route = await routeWithDefaults(await resolveEffectiveAgent(this.catalog, toReference(task.routing.agent)), task.routing.model, this.routing, { tool: options.tool, sources: { agent: 'maintenance (TASK AGENT)' } });
        }
        if (route.kind !== 'routable') throw new PtbkError(`The maintenance task cannot run: ${route.reason}`, { kind: 'setup', next: route.kind === 'blocked' && route.next ? [route.next] : [] });
        if (this.maintenance || this.updater.sharedWindowActive) throw new PtbkError('The engine installation is in a maintenance window. Try again after the engine update.', { kind: 'conflict' });
        // An explicit maintenance operation is one unit of active work.
        const unit = this.registerUnit({ id: shortId(10), kind: 'task', label: task.title, key: task.key, agentKey: agentKeyOf(route.selection.agent) });
        try {
            return await this.execute({ task, route, kind: 'maintenance', createdPaths: [taskPath], learning: false, check }, unit);
        } finally {
            this.finishUnit(unit);
        }
    }

    /** Applies a recovery action from `ptbk recover` through the running process. */
    public async recover(taskRef: string, action: 'resume' | 'retry' | 'acknowledge'): Promise<string> {
        const matches = (candidate: ActiveRecord | undefined): boolean =>
            Boolean(candidate && (candidate.taskRef === taskRef || (candidate.taskKey || nameKey(candidate.taskTitle)) === (parseReferenceValue(taskRef)?.normalized ?? nameKey(taskRef)) || candidate.sourcePath === taskRef.replace(/\\/g, '/')));
        const active = (await this.state.readActiveRecords()).find(matches);
        if (active && this.runIsLive(active.runId)) throw new PtbkError(`"${active.taskTitle}" is executing now; recovery applies to interrupted, failed or waiting work.`, { kind: 'conflict', next: ['Wait until it finishes or fails, then recover it.'] });
        const parked = active ? undefined : (await this.state.readParked()).find(matches);
        const checkpoint = active ?? parked;
        if (checkpoint?.waitingBrowser && !this.options.browserHandoffs?.wait(checkpoint.waitingBrowser)?.ready) {
            if (action === 'resume') throw new PtbkError('The browser handoff still waits or its tab was lost. Return/end it, or use explicit retry or acknowledgement.', { kind: 'conflict' });
            await this.options.browserHandoffs?.retire(checkpoint.waitingBrowser);
        }
        if (parked) await this.state.dropParked(parked.taskTitle);
        const record = checkpoint?.waitingBrowser && action !== 'resume' ? { ...checkpoint, waitingBrowser: undefined } : checkpoint;
        if (!record) {
            const blockers = await this.state.readBlockers();
            if (blockers[taskRef]) {
                await this.state.setBlocker(taskRef, undefined);
                this.wake();
                return `Cleared the recovery blocker of ${taskRef}.`;
            }
            throw new PtbkError(`No interrupted or failed work is recorded for ${taskRef}.`, { kind: 'not-found' });
        }
        if (action === 'acknowledge') {
            await this.answerRecovery(record, RECOVERY_CHOICES[1]);
            await this.acknowledgeRecord(record);
        } else if (action === 'retry') {
            await this.answerRecovery(record, RECOVERY_CHOICES[0]);
            await this.retryRecord(record);
        } else {
            if (record.phase === 'failed') {
                if (parked) await this.state.park(parked);
                throw new PtbkError('A failed task cannot resume; use --action retry or --action acknowledge.', { kind: 'usage' });
            }
            if (parked) await this.state.unpark(parked);
            this.wake();
        }
        await this.refreshChats();
        this.wake();
        return `${action} applied to ${record.taskRef}.`;
    }

    /** Records an explicit recovery decision as the user's chat reply (so the chat shows how it was resolved). */
    private async answerRecovery(record: ActiveRecord, choice: string): Promise<void> {
        if (!record.recoveryChat) return;
        await this.chats.append(record.recoveryChat, { sender: '@User', text: choice }, { status: 'resolved', trailers: { 'Task-Name': record.taskTitle } }).catch(() => undefined);
    }
}

/**
 * Work kinds whose failure is handed to Fixer before a decision is asked (generated routing, learning and discovery
 * work have their own bounded handling).
 */
const HANDOVER_KINDS: ReadonlySet<ActiveRecord['kind']> = new Set(['task', 'maintenance', 'intent']);

/**
 * Normalized identity of an agent named as `@Name`, `{Full Name}` or plainly.
 */
function agentKeyOf(agent: string): string {
    return normalizeAgentName(parseReferenceValue(agent)?.name ?? agent);
}

/**
 * What an agent is told when work moves to it from another agent.
 */
function reassignmentPrompt(record: ActiveRecord, from: string): string {
    return [
        '## Taking over a reassigned task',
        '',
        `This task was moved to you from ${formatAgentReference(from)}, who stopped at a checkpoint. The working tree may contain its partial changes; the evidence of its attempts is in \`${traceDirectoryOf(record.sourcePath)}/\`.`,
        '',
        '- Continue from that state instead of starting over, and do not repeat an external action without verifying its current state first.',
    ].join('\n');
}

/**
 * Briefing of Fixer taking over a failed task in the same record.
 */
function handoverPrompt(record: ActiveRecord, handover: NonNullable<ActiveRecord['handover']>): string {
    return [
        '## Taking over a failed task',
        '',
        `${formatAgentReference(handover.from)} could not complete this task: ${handover.failure}`,
        '',
        `Promptbook handed it to you before asking anyone (automatic repair). The working tree may contain the partial changes of the earlier attempts; their evidence is in \`${traceDirectoryOf(record.sourcePath)}/\` (harness.log, events.jsonl).`,
        '',
        '- Diagnose the cause from that evidence, the task and the project; do not repeat external actions without verifying their current state.',
        `- Resolve what you can within the task's authority and complete the requested outcome; consult other agents (for example ${formatAgentReference(handover.from)}) when their expertise helps.`,
        '- When a genuine decision or human-only action is needed, consult your team as your own instructions direct.',
        '- If no authorized method meets the task requirements, report `blocked` with the unmet requirement and what you tried. The engine checkpoints the task and schedules an automatic recheck while independent work continues. Ask only if there is a specific decision, access or action the owner can supply.',
    ].join('\n');
}

/**
 * Human description of files held by other runs.
 */
function describeConflicts(conflicts: readonly FileConflict[]): string {
    const byOwner = new Map<string, string[]>();
    for (const conflict of conflicts) byOwner.set(conflict.label, [...(byOwner.get(conflict.label) ?? []), conflict.path]);
    return [...byOwner].map(([label, paths]) => `${paths.join(', ')} (being changed by "${label}")`).join('; ');
}

/**
 * Repair briefing of a task no configured agent/combination can execute (its own source and requirements stay).
 */
function impossibleDescription(task: Task, reason: string): string {
    return [
        `The task {${task.title}} (\`${task.source.relativePath}\`) cannot be executed: ${reason}`,
        `Its MODEL requirement is ${describeModel(task.routing.model)}${task.routing.agent ? ` and its responsible agent is ${task.routing.agent}` : ''}. Promptbook keeps the task unfinished and blocked; it is reevaluated automatically once its source or the project's tools/agents change.`,
        'Diagnose why no compatible combination exists (contradictory agent/task MODEL, a harness, model, endpoint or origin that no enabled tool offers) and repair it within your authority, for example by correcting a mistaken MODEL or TASK AGENT. Ask User before changing an explicit requirement when the repair would alter their intent; do not mark the task done or delete it.',
    ].join('\n\n');
}

/**
 * Converts a history record into a result view.
 */
function resultView(result: ResultRecord): ResultView {
    return {
        ref: result.taskRef,
        trace: result.trace,
        occurrence: result.occurrence,
        title: result.title,
        outcome: result.outcome,
        agent: result.agent,
        harness: result.harness,
        model: result.model,
        commit: result.commit,
        summary: result.summary,
        endedAt: result.endedAt,
        attempts: result.attempts,
        kind: result.kind,
        source: result.source,
        thinkingLevel: result.thinkingLevel,
        modelReported: result.modelReported,
        harnessVersion: result.harnessVersion,
        startedAt: result.startedAt,
    };
}

/**
 * The execution context of one agent run: harness, model and thinking level with honest unknown/automatic/
 * not-applicable distinctions in the harness's own terminology.
 *
 * @private agenda supervisor
 */
export function executionContextView(input: {
    readonly role: ExecutionContextView['role'];
    readonly agent: string;
    readonly by?: string;
    readonly harness: string;
    /** Named tool instance actually used. */
    readonly tool?: string;
    readonly harnessVersion?: string;
    readonly model?: string;
    readonly modelReported?: boolean;
    readonly thinkingLevel?: string;
    readonly sources?: RoutingSelection['sources'];
    readonly state: ExecutionContextView['state'];
}): ExecutionContextView {
    const plugin = HARNESS_PLUGINS.find((candidate) => candidate.id === input.harness);
    const model: ExecutionContextView['model'] = input.model
        ? { value: input.model, status: input.modelReported ? 'reported' : 'requested', source: input.sources?.model }
        : plugin
          ? { status: 'automatic' }
          : { status: 'unknown' };
    const thinkingLevel: ExecutionContextView['thinkingLevel'] = !plugin
        ? { value: input.thinkingLevel, status: input.thinkingLevel ? 'requested' : 'unknown' }
        : !plugin.thinkingLevels.length
          ? { status: 'not-applicable', source: `${plugin.displayName} has no thinking-level setting` }
          : input.thinkingLevel
            ? { value: input.thinkingLevel, status: 'requested', term: plugin.thinkingLabel, source: input.sources?.thinkingLevel }
            : { status: 'automatic', term: plugin.thinkingLabel };
    return {
        role: input.role,
        agent: input.agent,
        by: input.by,
        harness: { id: input.harness, name: plugin?.displayName ?? input.harness, version: input.harnessVersion, ...(input.tool ? { tool: input.tool } : {}) },
        model,
        thinkingLevel,
        state: input.state,
    };
}

/**
 * Human representation of a setting value.
 */
function formatSettingValue(value: unknown): string {
    if (value === undefined) return '(not set)';
    if (value === null) return 'null (disabled)';
    return typeof value === 'string' ? value : JSON.stringify(value);
}

