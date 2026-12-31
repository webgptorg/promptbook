import type { BrowserHandoffView } from '../browser/handoffs.js';
import type { LicenseUsage } from '../app/license-usage.js';
import type { DesktopFilesView } from './desktop-files.js';
import type { ChatRecheckView } from '../chats/service.js';
import type { ChatPingView, ChatSummary } from '../chats/store.js';
import type { HarnessSessionsView } from '../harness/sessions.js';
import type { TaskControlView } from './task-control.js';
import type { TaskWait } from './task-waits.js';
import type { ProfileSource } from '../tools/model.js';
import type { BadgeActivity } from '../ui/badges.js';
import type { TabControlView } from '../browser/tab-control.js';
import type { WalletView } from '../wallet/wallet.js';
import type { ActionLogView } from './action-log.js';
import type { EngineUpdateView } from './engine-update.js';
import type { KeepAwakeView } from '../power/view.js';
import type { ReportView } from './report.js';
import type { UsageRow, UsageTotals } from './usage.js';

/**
 * The cached seven-day usage overview of snapshots: the total (each consumption once) and simple breakdowns. Billing
 * mode and certainty stay visible; technical price-list details are not part of it.
 *
 * @private shared status view model
 */
export type UsageOverview = {
    readonly days: number;
    readonly from: string;
    readonly to: string;
    readonly computedAt: string;
    readonly total: UsageTotals;
    readonly breakdowns: { readonly agent: readonly UsageRow[]; readonly agentInclusive: readonly UsageRow[]; readonly harness: readonly UsageRow[]; readonly model: readonly UsageRow[]; readonly work: readonly UsageRow[] };
};

/**
 * Operating phase shown by every view.
 *
 * @private shared status view model
 */
export type Phase =
    | 'starting'
    | 'idle'
    | 'evaluating'
    | 'assigning'
    | 'executing'
    | 'repairing'
    | 'checking'
    | 'finalizing'
    | 'committing'
    | 'synchronizing'
    | 'learning'
    | 'discovering'
    | 'awaiting-user'
    | 'waiting'
    | 'blocked'
    | 'paused'
    | 'stopping'
    | 'stopped'
    | 'finished'
    /** A live engine of another ptbk version whose details this client cannot read. */
    | 'unknown';

/**
 * Agent identity and observed activity (badge appearance derives from `key`).
 *
 * @private shared status view model
 */
export type AgentView = {
    /** Display name. */
    readonly name: string;
    /** Normalized identity. */
    readonly key: string;
    /** Observed activity. */
    readonly activity: BadgeActivity;
    /** Mascot face for the activity. */
    readonly face: string;
    /** Working gesture frame (equal to `face` when not working). */
    readonly gesture: string;
    /** Identity hue for the browser. */
    readonly hue: number;
    /** A core role (`agents/.core/`) or the engine-provided Expert, listed in the complete team inventory. */
    readonly role?: 'core' | 'engine';
};

/**
 * The work currently owning execution.
 *
 * @private shared status view model
 */
export type CurrentWorkView = {
    /** Identity of the active unit (selects its detail among concurrent work). */
    readonly unit?: string;
    readonly taskRef: string;
    /** Project-relative audit directory (`traces/<task-file-basename>/`). */
    readonly trace?: string;
    readonly taskTitle: string;
    /** task, assignment, learning, discovery, chat (a conversational turn), ... */
    readonly kind: string;
    readonly agent: AgentView;
    readonly harness: string;
    readonly harnessName: string;
    /** Named harness tool instance serving the work. */
    readonly tool?: string;
    /** Model actually reported, else requested; undefined = harness default (unknown). */
    readonly model?: string;
    /** Whether `model` was reported by the harness or only requested. */
    readonly modelSource: 'reported' | 'requested' | 'default';
    readonly thinkingLevel?: string;
    readonly phase: Phase;
    readonly attempt: number;
    readonly attemptBudget: number;
    readonly startedAt: string;
    /** For assignment work: the target task. */
    readonly target?: { readonly ref: string; readonly title: string };
    /** Extra detail (check command, waiting chat, the files it waits for, ...). */
    readonly detail?: string;
    /** A pacing/backoff wait inside this work. */
    readonly wait?: WaitView;
    /** Project-relative files this work owns now (per-file ownership). */
    readonly files?: readonly string[];
};

/**
 * Counts of the work in this engine: there is no shared limit, so no denominator exists.
 *
 * @private shared status view model
 */
export type WorkloadView = {
    /** Units working now. */
    readonly active: number;
    /** Checkpointed work waiting for a person or a resource. */
    readonly waiting: number;
    /** Ready work waiting for its agent's unfinished task or for files another run owns. */
    readonly queued: number;
    /** Files owned by active or checkpointed work, with their owner. */
    readonly files?: ReadonlyArray<{ readonly path: string; readonly owner: string }>;
};

/**
 * Honest explanation of a wait.
 *
 * @private shared status view model
 */
export type WaitView = {
    /**
     * `tools`: the running engine waits for a usable harness (not a lifecycle state, technical pause or stop).
     * `agent`: ready tasks wait because each of their agents already holds one started unfinished task.
     */
    readonly kind: 'pacing' | 'error-backoff' | 'quota' | 'schedule' | 'setup' | 'recovery' | 'workspace' | 'user' | 'discovery' | 'idle' | 'paused' | 'persistence' | 'tools' | 'files' | 'agent' | 'settling';
    readonly reason: string;
    /** Next action/opportunity time (ISO). */
    readonly until?: string;
    /** Only execution/pacing waits can be skipped. */
    readonly skippable: boolean;
    /** Concrete next action. */
    readonly action?: string;
};

/**
 * One queue entry with its readiness.
 *
 * @private shared status view model
 */
export type QueueItemView = {
    readonly ref: string;
    readonly title: string;
    readonly readiness: string;
    readonly reason: string;
    readonly priority: number;
    readonly priorityText?: string;
    readonly agent?: string;
    readonly harness?: string;
    readonly source: string;
    readonly until?: string;
    readonly origin?: string;
    /** `engine`: an engine-owned task without a project Book; source-backed ordinary when absent. */
    readonly kind?: 'ordinary' | 'engine';
    /** Effective project-relative purpose (presentation only). */
    readonly purpose?: 'content' | 'operational';
    /** The actual executor of an engine-owned task. */
    readonly executor?: string;
    /** For a task awaiting the user: the chat holding its question. */
    readonly waitingChat?: string;
    /** The concrete request that owns this wait, when the engine can identify it. */
    readonly waitingFor?: TaskWait;
    /** For a task awaiting the user: it waits for a protected Wallet request. */
    readonly waitingWallet?: true;
};

/**
 * A finished piece of work.
 *
 * @private shared status view model
 */
export type ResultView = {
    readonly ref: string;
    /** Consolidated harness log of the task. */
    readonly trace?: string;
    /** Recurring occurrence (ISO). */
    readonly occurrence?: string;
    readonly title: string;
    readonly outcome: string;
    readonly agent?: string;
    readonly harness?: string;
    readonly model?: string;
    readonly commit?: string;
    readonly summary: string;
    readonly endedAt: string;
    readonly attempts: number;
    /** Kind of work (task, assignment, learning, …). */
    readonly kind?: string;
    /** Project-relative task source. */
    readonly source?: string;
    readonly thinkingLevel?: string;
    /** Whether `model` was reported by the harness (otherwise it was only requested). */
    readonly modelReported?: boolean;
    readonly harnessVersion?: string;
    readonly startedAt?: string;
};

/**
 * One chat in status views: waiting-for-user chats are the highest-priority attention items.
 *
 * @private shared status view model
 */
export type ChatView = ChatSummary;

/**
 * Chat attention: chats awaiting the user (agent-authored questions), unread counts and recent threads.
 *
 * @private shared status view model
 */
export type ChatsView = {
    /** Chats whose agent waits for the user's answer or action, most urgent first. */
    readonly waiting: readonly ChatView[];
    /** Unread messages across chats (not necessarily actionable). */
    readonly unread: number;
    /** All chats. */
    readonly total: number;
    /** Chats whose agent is writing a reply now (their live progress is in the chat detail). */
    readonly replying?: readonly string[];
    /** Chats with a live voice call (their call state, captions and spoken messages are in the chat detail). */
    readonly voice?: readonly string[];
    /** Chats whose failed reply waits for its automatic recheck. */
    readonly rechecks?: readonly ChatRecheckView[];
    /** Recently active chats (bounded). */
    readonly recent: readonly ChatView[];
    /**
     * Unseen explicit User pings across chats, oldest first: the chats' attention (absent from engines that predate
     * shared seen state; viewers then fall back to `waiting`). A seen question still waits but is no longer listed.
     */
    readonly pings?: readonly ChatAttentionView[];
};

/**
 * One unseen User ping with its chat.
 *
 * @private shared status view model
 */
export type ChatAttentionView = ChatPingView & {
    /** Declared name of the chat. */
    readonly chat: string;
    /** Presentation title of the chat. */
    readonly title: string;
    /** Books the chat links (the task a question belongs to). */
    readonly links: readonly string[];
};

/**
 * A setup/recovery/persistence blocker with its recheck time.
 *
 * @private shared status view model
 */
export type BlockerView = {
    readonly kind: 'setup' | 'harness' | 'tools' | 'recovery' | 'persistence' | 'workspace' | 'configuration' | 'synchronization';
    readonly title: string;
    readonly reason: string;
    readonly action?: string;
    readonly recheckAt?: string;
    /** The engine resolves it by itself (a retry, a scheduled repair or a known reset): inspectable, never attention. */
    readonly automatic?: boolean;
};

/**
 * An actionable error.
 *
 * @private shared status view model
 */
export type ErrorView = {
    readonly at: string;
    readonly summary: string;
    readonly phase?: string;
    readonly task?: string;
    readonly next?: string;
    readonly trace?: string;
};

/**
 * One activity line.
 *
 * @private shared status view model
 */
export type ActivityView = { readonly at: string; readonly text: string; readonly level: 'info' | 'warning' | 'error' };

/**
 * Harness availability.
 *
 * @private shared status view model
 */
export type HarnessView = {
    readonly id: string;
    readonly name: string;
    readonly featured: boolean;
    readonly enabled: boolean;
    readonly usable: boolean;
    readonly summary: string;
    readonly version?: string;
    /** The adapter supports separate native account contexts (`accountProfile`); absent from older engines. */
    readonly accountProfiles?: boolean;
    /** Endpoints the adapter can reach besides the official one; absent from older engines. */
    readonly endpoints?: { readonly local: boolean; readonly custom: boolean };
};

/**
 * One effective setting.
 *
 * @private shared status view model
 */
export type SettingView = {
    readonly key: string;
    readonly value: string;
    readonly source: string;
    readonly application: string;
    readonly description: string;
};

/**
 * The local loopback HTTP API: the private transport of local clients (terminal dashboard, desktop app, local browser
 * dashboard, tests). It is technical data, never presented as a connection.
 *
 * @private shared status view model
 */
export type LocalApiView = { readonly state: 'disabled' | 'starting' | 'ready' | 'failed'; readonly url?: string; readonly port?: number; readonly error?: string };

/**
 * One relay tunnel of the App connection.
 *
 * @private shared status view model
 */
export type AppRelayView = {
    readonly relay: string;
    readonly state: 'connecting' | 'connected' | 'waiting' | 'stopped';
    readonly since: string;
    /** The last problem, without credentials. */
    readonly problem?: string;
    /** When the next attempt is due. */
    readonly retryAt?: string;
    /** The relay refused or replaced the engine. */
    readonly refusal?: 'replaced' | 'suspended' | 'auth-failed' | 'protocol';
    /** Hostnames the relay routes to this engine. */
    readonly hostnames?: readonly string[];
    /** Open browser streams. */
    readonly streams: number;
};

/**
 * The last heartbeat sent to the App.
 *
 * @private shared status view model
 */
export type AppHeartbeatView = {
    readonly at: string;
    readonly outcome: 'accepted' | 'refused' | 'failed';
    readonly status?: number;
    readonly code?: string;
    /** Local clock minus the App's, when the App reported a stale timestamp. */
    readonly skewMs?: number;
    /** The exact body sent (numbers only): everything the App learns. */
    readonly body: string;
    readonly message?: string;
    readonly nextAt?: string;
};

/**
 * The project's link to the Promptbook App (it replaced the former local-address Connection view).
 *
 * @private shared status view model
 */
export type AppConnectionView = {
    /** Content-free local commercial diagnostics, independent of heartbeat v1 and license enforcement. */
    readonly licenseUsage?: LicenseUsage;
    /**
     * `offline` for a linked project whose engine is not running, `disabled` in runs without an App connection
     * (maintenance), `problem` when it cannot run at all.
     */
    readonly state: 'unlinked' | 'connecting' | 'linked' | 'refused' | 'problem' | 'offline' | 'disabled';
    readonly dashboardUrl: string;
    readonly engineId?: string;
    /** The fingerprint code to compare with the App dashboard (`XXXX-XXXX-XXXX-XXXX-XXXX`). */
    readonly fingerprint?: string;
    readonly hostname?: string;
    /** The project's App address, `https://<hostname>/`. */
    readonly url?: string;
    readonly linkedAt?: string;
    readonly relays: readonly AppRelayView[];
    readonly heartbeat?: AppHeartbeatView;
    /** Whether the project can be opened from the App now: the engine holds its certificate and a relay is connected. */
    readonly browserAccess: 'unavailable' | 'available';
    /** The engine's own certificate for its hostname (ACME through the relay). */
    readonly certificate?: AppCertificateView;
    /** Whether an owner has set up App access with a passkey; `none` until the setup link is used. */
    readonly owner?: 'set' | 'none';
    readonly problem?: string;
};

/**
 * The engine's own TLS certificate for its App hostname.
 *
 * @private shared status view model
 */
export type AppCertificateView = {
    readonly state: 'missing' | 'issuing' | 'valid' | 'failed';
    /** `acme` in production; `dev-ca` only in the conformance build. */
    readonly source: 'acme' | 'dev-ca';
    readonly notAfter?: string;
    readonly problem?: string;
    readonly retryAt?: string;
};

/**
 * Pending lifecycle intent of the engine (shared by every client).
 *
 * @private shared status view model
 */
export type LifecycleView = {
    /** What happens when the current task settles (or is happening: `force-stop`). */
    readonly intent?: 'pause' | 'stop' | 'restart' | 'force-stop';
    /** When the pending request was accepted (ISO). */
    readonly since?: string;
    /** Decision revision; a stop-to-pause confirmation must name the revision it was made against. */
    readonly revision: number;
    /** The current task is still settling before the intent applies. */
    readonly settling: boolean;
    /** Irreversible shutdown has begun (cancellation is too late). */
    readonly shutdown: boolean;
    /** The pending intent can still be cancelled (resume). */
    readonly cancellable: boolean;
    /** Restart is available (not for a finite run). */
    readonly restartable: boolean;
};

/**
 * One active reason why background scheduling is paused (reasons compose; scheduling resumes only when none remains).
 *
 * @private shared status view model
 */
export type PauseReasonView = {
    /** Stable identity of the reason (`manual`, or `health:<incident>`). */
    readonly id: string;
    /** `manual`: the operator's ordinary Pause; `health`: created and removed by the Health sub-engine. */
    readonly kind: 'manual' | 'health';
    /** Owning domain that removes it: System (manual Resume) or Health (resolution or soft override). */
    readonly owner: 'System' | 'Health';
    /** Health reasons only: `soft` (preventive limit, incident-scoped override allowed) or `hard` (actual exhaustion). */
    readonly severity?: 'soft' | 'hard';
    /** Human summary. */
    readonly summary: string;
    /** When it became active (ISO). */
    readonly since: string;
    /** Health incident behind the reason. */
    readonly incident?: string;
    /** Whether the operator may remove it (manual Resume, or the soft Health override). */
    readonly removable: boolean;
};

/**
 * One open health incident of the Health sub-engine.
 *
 * @private shared status view model
 */
export type HealthIncidentView = {
    /** Stable incident identity (a recovered and later repeated drop is a new incident). */
    readonly id: string;
    readonly resource: 'disk' | 'memory' | 'cpu' | 'network';
    /** `soft`/`hard` incidents pause new background work; `warning` only marks attention. */
    readonly severity: 'soft' | 'hard' | 'warning';
    readonly summary: string;
    /** When the incident opened (ISO). */
    readonly openedAt: string;
    /** A soft incident the operator chose to continue below (ISO), until it recovers. */
    readonly overriddenAt?: string;
    /** Whether it currently contributes a pause reason. */
    readonly pauses: boolean;
    /** What the Health sub-engine already did about it by itself (e.g. cleaned the owned cache). */
    readonly remedy?: string;
    /** A concrete human action is needed now (autonomous remedies are exhausted); only then it is attention. */
    readonly needsAction?: string;
};

/**
 * Host health observed by the engine's Health sub-engine (one per engine, independent of any viewer).
 *
 * @private shared status view model
 */
export type HealthView = {
    /** `ok` healthy; `warning` attention without pause; `soft`/`hard` a health pause applies; `unknown` before the first sample. */
    readonly status: 'ok' | 'warning' | 'soft' | 'hard' | 'unknown';
    /** Terse bounded summary for the home tile. */
    readonly summary: string;
    /** Time of the last measurement (ISO) and the polling interval. */
    readonly observedAt?: string;
    readonly intervalMs: number;
    /** Effective preventive limits in MiB (0 disables that soft threshold) and where they come from. */
    readonly limits: { readonly disk: number; readonly memory: number; readonly source: string };
    /** Free disk capacity of the filesystem(s) holding the project and its runtime storage. */
    readonly disk: { readonly freeMiB?: number; readonly totalMiB?: number; readonly paths: readonly { readonly path: string; readonly freeMiB?: number; readonly totalMiB?: number }[]; readonly error?: string };
    /** RAM and swap reported separately; `availableMiB` (RAM + swap) is what `limit.memory` applies to. */
    readonly memory: {
        readonly ramAvailableMiB?: number;
        readonly ramTotalMiB?: number;
        readonly swapFreeMiB?: number;
        readonly swapTotalMiB?: number;
        readonly availableMiB?: number;
        readonly note?: string;
    };
    /** CPU load relative to the available cores (no automatic pause threshold). */
    readonly cpu: { readonly cores: number; readonly load1?: number; readonly load5?: number; readonly load15?: number; readonly state: 'normal' | 'high' | 'unknown' };
    /** Basic Internet reachability of external work. */
    readonly network: { readonly state: 'reachable' | 'unreachable' | 'unknown'; readonly target?: string; readonly checkedAt?: string; readonly error?: string };
    readonly incidents: readonly HealthIncidentView[];
    /** Remediation the Health sub-engine offers on this host. */
    readonly remediation: { readonly cache: { readonly path: string }; readonly swap: { readonly supported: boolean; readonly note: string } };
    /** Last remediation/override operation and its outcome. */
    readonly lastAction?: { readonly action: string; readonly outcome: string; readonly at: string };
};

/**
 * One execution context: the task's own agent run or a task-/conversation-scoped consultation.
 *
 * @private shared status view model
 */
export type ExecutionContextView = {
    /** `task`: the task's agent; `consultation`: an advisor consulted within it. */
    readonly role: 'task' | 'consultation';
    readonly agent: string;
    /** Who consulted this advisor. */
    readonly by?: string;
    /** Harness variant (`id`, display `name`) and the named tool instance actually used. */
    readonly harness: { readonly id: string; readonly name: string; readonly version?: string; readonly tool?: string };
    /**
     * Model identifier: `reported` by the harness, `requested` (not yet confirmed), `automatic` (harness default whose
     * concrete resolution is not reported yet) or `unknown`.
     */
    readonly model: { readonly value?: string; readonly status: 'reported' | 'requested' | 'automatic' | 'unknown'; readonly source?: string };
    /**
     * Thinking level in the harness's own terminology: `requested`, `automatic` (harness default), `not-applicable`
     * (the harness has no such setting) or `unknown`.
     */
    readonly thinkingLevel: { readonly value?: string; readonly status: 'requested' | 'automatic' | 'not-applicable' | 'unknown'; readonly term?: string; readonly source?: string };
    readonly state: 'active' | 'finished';
};

/**
 * Detailed effective configuration of the current (or, labelled historical, the last) execution.
 *
 * @private shared status view model
 */
export type ExecutionDetailView = {
    /** `active`: the running execution; `historical`: the last finished one, never shown as currently running. */
    readonly status: 'active' | 'historical';
    readonly task: { readonly ref: string; readonly title: string; readonly source?: string; readonly trace?: string; readonly kind: string };
    readonly agent: { readonly name: string; readonly source?: string };
    readonly phase?: string;
    readonly attempt?: number;
    readonly attemptBudget?: number;
    readonly startedAt?: string;
    readonly endedAt?: string;
    readonly outcome?: string;
    /** The task's own context first, then consultations (several harnesses/models stay distinguishable). */
    readonly contexts: readonly ExecutionContextView[];
};

/**
 * One named browser tool as the engine sees it: effective profile, health, ownership, retained use and recovery.
 *
 * @private shared status view model
 */
export type BrowserDetailView = {
    /** Browser tool name. */
    readonly name: string;
    /** Browser adapter. */
    readonly variant: string;
    /** Saved enabled state (a disabled or removed tool may still serve the task that acquired it: `retained`). */
    readonly isEnabled: boolean;
    /** Effective profile source of the active (or next) process. */
    readonly source: ProfileSource;
    readonly sourceLabel: string;
    /** Resolved profile path (diagnostic data only; never its contents). */
    readonly profilePath: string;
    /** The effective record differs from the saved one (temporary overrides). */
    readonly savedProfile?: string;
    /** A changed setting applies at the next task boundary. */
    readonly pending?: string;
    /** The current task keeps its originally acquired configuration (while it settles/current work only). */
    readonly retained?: boolean;
    /** A task holds this browser now. */
    readonly inUse?: boolean;
    readonly mode: { readonly requested: 'headless' | 'headful'; readonly actual?: 'headless' | 'headful'; readonly note?: string };
    readonly executable?: string;
    readonly state: 'not-started' | 'starting' | 'running' | 'failed' | 'recovering' | 'stopped';
    readonly pid?: number;
    /** Known ownership of a shared profile (another project or browser holds it). */
    readonly ownership: { readonly state: 'owned' | 'free' | 'busy' | 'unknown'; readonly holder?: string };
    readonly lastFailure?: { readonly at: string; readonly summary: string; readonly evidence?: string };
    readonly recovery?: { readonly attempts: number; readonly nextRetryAt?: string; readonly state: 'idle' | 'retrying' | 'blocked'; readonly blocker?: string };
    /** Last manual/automatic browser action and its observed outcome. */
    readonly lastAction?: { readonly action: string; readonly at: string; readonly outcome: string; readonly state: 'accepted' | 'deferred' | 'succeeded' | 'failed' };
    readonly checkedAt?: string;
    /**
     * Engines connected to the profile's shared browser process (this one marked `self`): a restart or kill affects all
     * of them. There is no master engine; the last disconnection closes the process.
     */
    readonly connections?: ReadonlyArray<{ readonly project: string; readonly instanceId: string; readonly since: string; readonly self: boolean }>;
    /** Tabs this engine's active tasks work in (each task has its own). */
    readonly tabs?: ReadonlyArray<{ readonly task: string; readonly url?: string }>;
};

/**
 * One named tool in the shared inventory: canonical saved record (secrets only as references) and actual state.
 *
 * @private shared status view model
 */
export type ToolView = {
    readonly name: string;
    readonly type: 'BROWSER' | 'HARNESS' | 'INFERENCE_RUNTIME' | 'COMPUTER_CONTROL' | 'MCP' | 'SKILL';
    readonly variant: string;
    /** Display name of the adapter (e.g. OpenAI Codex). */
    readonly variantLabel: string;
    readonly description?: string;
    /** Position in the ordered array (1-based). */
    readonly order: number;
    readonly isEnabled: boolean;
    /** `usable`: enabled and ready; `unavailable`: enabled but not usable now; `disabled`; `unknown`: not inspected yet. */
    readonly state: 'usable' | 'unavailable' | 'disabled' | 'unknown';
    readonly summary: string;
    readonly nextAction?: string;
    /** Unavailable only until this time (ISO) after a quota/rate limit; the engine rechecks it by itself. */
    readonly recheckAt?: string;
    /** Held by active work right now. */
    readonly inUse: boolean;
    /**
     * A separate, current-work-only entry: active work keeps this acquired old configuration revision of a changed,
     * disabled or removed tool. It is never counted for readiness or offered to new selections, and a saved tool of
     * the same name is another entry.
     */
    readonly retained?: boolean;
    /** The work holding a retained revision (its task or chat). */
    readonly owner?: string;
    /** Short identifier of the acquired configuration revision of a retained entry (distinguishes same-name tools). */
    readonly revision?: string;
    /** Changed only for this invocation (command-line overrides), not saved. */
    readonly overridden?: boolean;
    /** Non-secret configuration fields (an API key appears only as its `${{ env.NAME }}` reference and source). */
    readonly fields: Readonly<Record<string, string>>;
    /** Observed host resource of an INFERENCE_RUNTIME item (Local models): service, catalog and dependents. */
    readonly runtime?: RuntimeToolDetail;
};

/**
 * Observed state of a local model runtime for the Local models views (read-only observation, never a setting).
 *
 * @private shared status view model
 */
export type RuntimeToolDetail = {
    readonly endpoint: string;
    readonly endpointSource: 'configured' | 'discovered';
    /** Served on the engine host (a remote endpoint never satisfies local-only MODEL). */
    readonly onEngineHost: boolean;
    readonly running: boolean;
    readonly version?: string;
    readonly models: ReadonlyArray<{ readonly id: string; readonly installed: boolean; readonly locality: 'local' | 'cloud' | 'unknown'; readonly loaded?: boolean; readonly sizeBytes?: number; readonly quantization?: string; readonly parameterSize?: string; readonly tools: boolean | 'unknown'; readonly vision: boolean | 'unknown' }>;
    /** Harness connections of this project that use the runtime. */
    readonly dependents: readonly string[];
    /** Concurrent requests per model admitted across engines, and where that estimate comes from. */
    readonly capacity: { readonly perModel: number; readonly source: string };
    /** Downloads that did not complete (interrupted, cancelled, failed, or still running elsewhere): resumable, never installed. */
    readonly partialDownloads: ReadonlyArray<{ readonly model: string; readonly state: 'running' | 'interrupted' | 'cancelled' | 'failed'; readonly completedBytes?: number; readonly totalBytes?: number; readonly updatedAt: string; readonly problem?: string }>;
    /** Host maintenance actions the adapter supports. */
    readonly actions: readonly string[];
    readonly checkedAt: string;
};

/**
 * The ordered tool inventory with the baseline readiness of new work.
 *
 * @private shared status view model
 */
export type ToolsView = {
    readonly items: readonly ToolView[];
    /** The engine's current or last local models operation (setup, download, service action) with honest progress. */
    readonly localJob?: LocalModelsJobView;
    /** What new work waits for (no enabled usable harness), with the concrete action; `automatic` when it only waits for known rechecks (no human action). */
    readonly waiting?: { readonly reason: string; readonly action: string; readonly automatic?: boolean };
    /** Configuration problems of `tools` (collisions, unknown variants, inline secrets) awaiting repair. */
    readonly problems: readonly string[];
};

/**
 * One local models operation of the engine host: guided setup or a runtime action. Stages are operation/resource
 * observations, never engine lifecycle states.
 *
 * @private shared status view model
 */
export type LocalModelsJobView = {
    readonly id: string;
    readonly kind: 'setup' | 'runtime';
    readonly label: string;
    /** Setup stage (`discovering`, `installing`, `downloading`, `verifying` …) or the runtime action. */
    readonly stage: string;
    readonly state: 'running' | 'completed' | 'failed' | 'cancelled' | 'refused' | 'unsupported';
    readonly message: string;
    readonly completedBytes?: number;
    readonly totalBytes?: number;
    readonly startedAt: string;
    readonly endedAt?: string;
    /** Notes and remaining steps of a finished operation. */
    readonly notes?: readonly string[];
};

/**
 * Git synchronization state (present only while autosync is enabled).
 *
 * @private shared status view model
 */
export type SyncView = {
    /** Redacted origin URL and the tracked destination of the started branch. */
    readonly origin?: string;
    readonly branch?: string;
    readonly upstream?: string;
    /** Current activity. */
    readonly phase: 'idle' | 'fetching' | 'integrating' | 'publishing';
    /** Outcome of the last cycle. */
    readonly state: 'never' | 'synchronized' | 'pending' | 'deferred' | 'conflict' | 'failed' | 'unconfigured';
    readonly lastAttemptAt?: string;
    /** Last successful integration of remote changes (or confirmation that nothing was incoming). */
    readonly lastIntegrationAt?: string;
    readonly lastPublicationAt?: string;
    /** Known commits to integrate / to publish (unknown when fetch failed). */
    readonly incoming?: number;
    readonly outgoing?: number;
    /** Human explanation of a pending/deferred/failed/conflict state. */
    readonly reason?: string;
    readonly nextAttemptAt?: string;
    /** Why periodic cycles and retries are suspended now (task Pause); manual and commit-boundary attempts still run. */
    readonly suspended?: string;
    /** Last manual cycle request and its observed outcome. */
    readonly manual?: { readonly at: string; readonly outcome: string };
};

/**
 * Operational domains of the dashboards (home tiles and their pages).
 *
 * @private shared status view model
 */
export type DashboardDomain = 'decisions' | 'harnesses' | 'system' | 'health' | 'wallet' | 'chats' | 'tasks' | 'agents' | 'tools' | 'usage' | 'actions' | 'history' | 'files' | 'app' | 'sync';

/**
 * Why a domain needs the operator's attention: `key` identifies the current actionable items (a changed key is a new
 * event) and `tone` their severity.
 *
 * @private shared status view model
 */
export type DomainAttention = {
    readonly key: string;
    readonly tone: 'warning' | 'error';
    /**
     * Responsible agents of the current requests: their creators, or Fixer for system-originated and orphaned
     * attention (Health, tools/harnesses, synchronization, a Wallet request without an initiating agent).
     */
    readonly owners?: readonly string[];
};

/**
 * The shared project status, identical for terminal, browser and API.
 *
 * @private shared status view model
 */
export type ServiceSnapshot = {
    /** Monotonic revision for live updates. */
    readonly revision: number;
    /** Observation time (ISO). */
    readonly observedAt: string;
    readonly project: { readonly name: string; readonly path: string };
    readonly engine: { readonly version: string; readonly installation: string; readonly scope: string; readonly uiTrust?: string };
    readonly service: {
        /** Placement (`run` is reported only by older engines that still had a finite run). */
    readonly mode: 'daemon' | 'foreground' | 'maintenance' | 'run';
        /**
         * Live states `running`, `pausing`, `pause` and `stopping`; `stopped`/`finished` are observed outcomes after the
         * engine ended (never a fifth live state).
         */
        readonly state: 'running' | 'pausing' | 'pause' | 'stopping' | 'stopped' | 'finished';
        readonly pid: number;
        readonly instanceId: string;
        readonly startedAt: string;
        readonly persistent: boolean | null;
        readonly persistenceNote?: string;
        readonly commitMode: 'commit' | 'no-commit';
        readonly stopRequested: boolean;
        /** Pending lifecycle intent (absent for an observed stopped service). */
        readonly lifecycle?: LifecycleView;
        /** Every active pause reason (manual and Health); absent from engines that predate composed pause. */
        readonly pauseReasons?: readonly PauseReasonView[];
    };
    readonly phase: Phase;
    /** The first active work (compatibility view of a single current task; see `active`). */
    readonly current?: CurrentWorkView;
    /** Every active unit of work: background tasks and chat turns, oldest first. */
    readonly active?: readonly CurrentWorkView[];
    /** Active, waiting and queued counts. */
    readonly workload?: WorkloadView;
    /** Harness sessions: every open one including idle ones, and retained ended evidence. */
    readonly harnessSessions?: HarnessSessionsView;
    /** Instruction receipts and completion notifications of task control. */
    readonly taskControl?: TaskControlView;
    /** Effective execution configuration for the expandable execution panel (the first active, else the last). */
    readonly execution?: ExecutionDetailView;
    /** Execution details of every active task run (the operator selects one). */
    readonly executions?: readonly ExecutionDetailView[];
    /** The browser serving (or next serving) work, for the expandable browser panel. */
    readonly browser?: BrowserDetailView;
    /** Every named browser tool. */
    readonly browsers?: readonly BrowserDetailView[];
    /** Tabs users control live (who controls each, and whether it awaits handoff; never a frame or an input). */
    readonly tabControls?: readonly TabControlView[];
    /** One browser takeover or offer projected to the task and its source chat. */
    readonly browserHandoffs?: readonly BrowserHandoffView[];
    /** The shared named tool inventory. */
    readonly tools?: ToolsView;
    /** Git synchronization, present only while autosync is enabled. */
    readonly sync?: SyncView;
    /** Desktop Files persistence: accepted edits/imports pending their commit, blocked items and recent outcomes. */
    readonly files?: DesktopFilesView;
    /** Host health of the engine's Health sub-engine (absent for stopped services and older engines). */
    readonly health?: HealthView;
    /** The project's Wallet: readiness, login labels and pending login requests (never a secret). */
    readonly wallet?: WalletView;
    /** Owner actions and optional import suggestions. Keep names, URLs, commands and credentials out of snapshots. */
    readonly integrationAttention?: { readonly count: number; readonly key: string; readonly imports: readonly string[] };
    /** Saved external-action records (newest first, bounded) and their persistence (absent from older engines). */
    readonly actions?: ActionLogView;
    /** Chatter's latest saved project brief from `report.book` and its shared generation state (reading never generates). */
    readonly report?: ReportView;
    /** The newest commit of the current branch (History tile; the page reads the history on demand). */
    readonly history?: { readonly last: { readonly sha: string; readonly at: string; readonly summary: string; readonly kind: string } };
    /** Lightweight seven-day usage view derived from durable raw usage (absent from older engines). */
    readonly usage?: UsageOverview;
    /** Saved configuration version and pending configuration work. */
    readonly configuration?: { readonly promptbookVersion?: string; readonly pending?: string };
    /** The engine-owned self-update: policy, installation, available release and its system-task progress (absent from older engines). */
    readonly update?: EngineUpdateView;
    readonly wait?: WaitView;
    readonly queue: readonly QueueItemView[];
    readonly queueTotal: number;
    readonly results: { readonly completed: number; readonly failed: number; readonly recent: readonly ResultView[] };
    /** Chat attention summary (agent-authored waiting chats first). */
    readonly decisions?: { readonly pending: number; readonly items?: readonly Pick<import('../decisions/store.js').Decision, 'name' | 'status' | 'summary' | 'impact' | 'agents'>[] };
    readonly chats: ChatsView;
    readonly blockers: readonly BlockerView[];
    readonly errors: readonly ErrorView[];
    readonly activity: readonly ActivityView[];
    readonly agents: readonly AgentView[];
    readonly harnesses: readonly HarnessView[];
    readonly settings: readonly SettingView[];
    /** The Promptbook App connection (absent from older engines). */
    readonly app?: AppConnectionView;
    /** The local loopback API of local clients (technical; absent from older engines, which reported `connection.local`). */
    readonly localApi?: LocalApiView;
    /** Keep-awake preference and observed protection on the engine host (absent from maintenance runs and older engines). */
    readonly keepAwake?: KeepAwakeView;
    /** Domains with an actionable event (absent from older engines; viewers then derive it the same way). */
    readonly attention?: Partial<Record<DashboardDomain, DomainAttention>>;
};
