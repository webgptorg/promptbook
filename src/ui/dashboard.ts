import type { Decision, DecisionMutation } from '../decisions/store.js';
import type { HarnessUsageSnapshot } from '../harness/usage.js';
import type { ActionView } from '../engine/action-impact.js';
import type { ActionSummary } from '../engine/action-log.js';
import { traceBasenameOf } from '../tasks/identity.js';
import { spawn } from 'node:child_process';
import type { SessionClientLaunch, SessionEntryView } from '../harness/sessions.js';
import { errorMessage } from '../common/errors.js';
import { resolveInvocation } from '../common/process.js';
import { stringWidth, terminalSafe } from './ansi.js';
import { clockTime, formatShortTime } from '../common/time.js';
import { keepAwakeModeLabel } from './keep-awake.js';
import { formatBytes, formatMiB, type CachePreview, type SwapPlan } from '../engine/health.js';
import type { ServiceSnapshot } from '../engine/snapshot.js';
import type { ChatAgentChoice } from '../chats/service.js';
import { runChatClient, type ChatSource } from './chat-client.js';
import { handoffLine, liveBrowserHandoff, snapshotBrowserHandoffs, TerminalBrowserHandoffs, waitingChatTargets } from './browser-handoffs.js';
import { remoteTerminal } from '../harness/voice.js';
import { singleLineVisual } from './badges.js';
import { appSummaryLine } from './app-connection.js';
import { KeyboardSession, type KeyEvent, type PointerInput } from './keys.js';
import { FullScreen } from './screen.js';
import { pointerLegend, PointerTargets, type PointerLegendPainter, type PointerTarget } from './pointer-targets.js';
import { lifecycleActions } from './details.js';
import { briefText, fitLegend, homeLayout, homeTiles, renderHome, renderPage, tileAttention, type HomeTile } from './dashboard-home.js';
import {
    fileImageOverlay,
    keepSelection,
    pageBody,
    pageForTile,
    pageItemKeys,
    taskOrder,
    teamOrder,
    toolsOf,
    usageNeedsQuery,
    usagePageData,
    type UsagePageGrouping,
    walletItems,
    TEAM_SORT_FIELDS,
    type DashboardPage,
    type PageContext,
    USAGE_PAGE_GROUPINGS,
    lastUsageView,
    ACTION_GROUPINGS,
    ACTION_SORTS,
    actionsPage,
    lastActionView,
    nextActionChoice,
    nextActionOutcome,
    type CommitDetailView,
} from './dashboard-pages.js';
import type { HistoryView } from '../project/history.js';
import type { UsageSummary } from '../engine/usage.js';
import type { ActionLinks } from '../engine/action-log.js';
import type { FileView, FolderView } from '../project/files.js';
import { addToolForm, modifyToolForm, type ToolForm } from './tool-forms.js';
import { addLocalModelsForm, chooseRuntimeModel, runtimeItems, type LocalDiscoveryView } from './local-models-page.js';
import { recoveryWordLines, walletCodeForm, walletFieldForm, walletImportFlow, walletLoginForm, walletRestoreForm } from './wallet-forms.js';
import type { WalletImportPreview } from '../wallet/wallet.js';
import type { ToolOperationOutcome, ToolOperationRequest } from '../tools/operations.js';
import { symbols, type TerminalProfile } from './terminal.js';
import { TitleAnimation, type DashboardTitleContext } from './terminal-title.js';
import { projectStatusMarker } from './terminal-title.js';
import { ProjectClient } from './project-client.js';
import { CANCELLED, composeText, inputLine, matchesFilter, selectOne, windowAround } from './prompts.js';
import { openInBrowser } from '../common/open-url.js';
import type { TabControlView } from '../browser/tab-control.js';
import type { FeatureSurfaceState } from './feature-server.js';
import { TabSurfaceRelay } from './tab-surface.js';
import { runBookEditor, type BookDraft, type BookSourceClient } from './book-editor.js';
import { TASK_SORT_FIELDS, taskFilterChoices, type TaskInventoryItem } from '../tasks/views.js';
import { formatAgentReference } from '../book/references.js';

/**
 * Where the dashboard reads state and sends controls (attached daemon or in-process owner).
 *
 * @private terminal dashboard
 */
export type DashboardSource = {
    /** Current snapshot. */
    readonly snapshot: () => Promise<ServiceSnapshot>;
    /** Waits for a newer revision (long poll); an aborted `signal` ends the wait at once. */
    readonly watch: (since: number, signal?: AbortSignal) => Promise<ServiceSnapshot>;
    /** The engine's shared runtime controls (lifecycle, waits, browser recovery). */
    readonly action: (name: string, params?: Readonly<Record<string, unknown>>) => Promise<{ outcome: string; applied?: boolean }>;
    /** Chats (the same committed operations as `ptbk chat`). */
    readonly chats: ChatSource;
    /** Saved tool management through the engine's shared operation (committed immediately). */
    readonly tool: (request: ToolOperationRequest) => Promise<ToolOperationOutcome>;
    /** Local models of the engine host: discovery, accepted setup and runtime actions (`local-models`). */
    readonly localModels: (params: Readonly<Record<string, unknown>>) => Promise<unknown>;
    /** The engine's Wallet operations (secrets are write-only; only setup returns the 12 words, to this owner view). */
    readonly wallet: (method: string, params?: Readonly<Record<string, unknown>>) => Promise<unknown>;
    /** The complete task inventory (every state). */
    readonly inventory: () => Promise<TaskInventoryItem[]>;
    /** Book sources through the engine's shared read/save operations. */
    readonly books: BookSourceClient;
    /**
     * Live tab control of the engine's browsers (local clients only): the lifecycle choices and, with the viewer's
     * grant, its frames and inputs. An aborted `signal` ends a frame poll at once.
     */
    readonly tabs?: (method: string, params: Readonly<Record<string, unknown>>, signal?: AbortSignal) => Promise<unknown>;
    /** Read-only inspection of shared engine readers (external-action records); never a mutation. */
    readonly inspect: (method: string, params?: Readonly<Record<string, unknown>>) => Promise<unknown>;
    /** The invocation owns the service lifetime (foreground start / run). */
    readonly owning: boolean;
};

/**
 * Formats a plain event line.
 */
function plainLine(text: string): string {
    return `${clockTime()} ${terminalSafe(text)}\n`;
}

/**
 * Streams plain observation lines (raw dashboard, or the `O` presentation switch).
 *
 * @private terminal dashboard
 */
export function plainDifference(previous: ServiceSnapshot | undefined, next: ServiceSnapshot): string[] {
    const lines: string[] = [];
    if (!previous) {
        lines.push(`ptbk ${next.engine.version} ${next.service.mode} for ${next.project.path}: ${next.service.state}, phase ${next.phase}${next.service.commitMode === 'no-commit' ? ' (NO-COMMIT mode)' : ''}`);
        const app = appSummaryLine(next.app);
        if (app) lines.push(app);
    } else {
        const app = appSummaryLine(next.app);
        if (app && app !== appSummaryLine(previous.app)) lines.push(app);
        if (previous.service.state !== next.service.state || previous.service.lifecycle?.intent !== next.service.lifecycle?.intent) {
            lines.push(`Service ${next.service.state}${next.service.lifecycle?.intent ? ` (${next.service.lifecycle.intent}${next.service.lifecycle.settling ? ' while active work settles' : ''})` : ''}`);
        }
        const previousBrowser = previous.browser;
        const browser = next.browser;
        if (browser && (previousBrowser?.state !== browser.state || previousBrowser?.lastFailure?.at !== browser.lastFailure?.at)) {
            lines.push(`Browser ${browser.state}${browser.lastFailure && browser.lastFailure.at !== previousBrowser?.lastFailure?.at ? `: ${browser.lastFailure.summary}` : ''}${browser.recovery?.state === 'retrying' ? ' (recovering automatically)' : ''}`);
        }
        if (next.execution?.status === 'active' && (previous.execution?.status !== 'active' || previous.execution.task.ref !== next.execution.task.ref)) {
            const own = next.execution.contexts[0];
            if (own) lines.push(`Execution: ${next.execution.agent.name} on ${own.harness.name}, model ${own.model.value ?? own.model.status}, thinking ${own.thinkingLevel.value ?? own.thinkingLevel.status}`);
        }
        if (previous.tools?.waiting?.reason !== next.tools?.waiting?.reason) lines.push(next.tools?.waiting ? `Tools: new work waits — ${next.tools.waiting.reason} (${next.tools.waiting.action})` : 'Tools: new work no longer waits for harness availability.');
        const toolStates = (snapshot: ServiceSnapshot | undefined): string => (snapshot?.tools?.items ?? []).map((item) => `${item.name}:${item.state}:${item.isEnabled}`).join(',');
        if (toolStates(previous) !== toolStates(next)) lines.push(`Tools: ${(next.tools?.items ?? []).map((item) => `${item.name} ${item.isEnabled ? item.state : 'disabled'}${item.inUse ? ' (in use)' : ''}`).join(', ') || 'none'}`);
        if (next.sync && (previous.sync?.state !== next.sync.state || previous.sync?.reason !== next.sync.reason)) lines.push(`Synchronization ${next.sync.state}${next.sync.reason ? `: ${next.sync.reason}` : ''}`);
        if (previous.phase !== next.phase) lines.push(`Phase ${next.phase}${next.current ? `: ${next.current.agent.name} on "${next.current.taskTitle}"` : next.wait ? `: ${next.wait.reason}` : ''}`);
    }
    const seen = new Set(previous?.activity.map((line) => `${line.at}${line.text}`) ?? []);
    for (const line of next.activity) if (!seen.has(`${line.at}${line.text}`) && previous) lines.push(`${line.level === 'info' ? '' : `${line.level.toUpperCase()}: `}${line.text}`);
    const previousWaiting = new Set(previous?.chats.waiting.map((chat) => `${chat.name}\u0000${chat.messages}`) ?? []);
    for (const chat of next.chats.waiting) {
        if (!previousWaiting.has(`${chat.name}\u0000${chat.messages}`)) {
            lines.push(`ATTENTION ${chat.awaiting?.sender ?? chat.agent ?? 'An agent'} waits for you in {${chat.name}}: ${(chat.awaiting?.text ?? '').split('\n')[0]} (answer with: ptbk answer "${chat.name}" "<answer>")`);
        }
    }
    const previousHandoffs = new Map((previous ? snapshotBrowserHandoffs(previous) ?? [] : []).map((handoff) => [handoff.id, handoff.state]));
    for (const handoff of snapshotBrowserHandoffs(next) ?? []) {
        if (previousHandoffs.get(handoff.id) === handoff.state || (!previous && !liveBrowserHandoff(handoff))) continue;
        lines.push(`Browser handoff · ${handoffLine(handoff, true)}${handoff.chat && liveBrowserHandoff(handoff) ? ` · open the chat {${handoff.chat}} in the App or interactive CLI` : ''}`);
    }
    return lines;
}

/**
 * The minimal terminal title of a project dashboard, `ptbk <single-line agent visual> <project>`: the visual of the
 * agent that currently owns execution, otherwise the stable default Promptbook visual (never a stale previous worker).
 * Versions, paths, modes and task titles live inside the dashboard pages.
 *
 * @private terminal dashboard
 */
export function dashboardTitle(snapshot: ServiceSnapshot, frame = 0, reducedMotion = false, unknown = false, unicode = true): DashboardTitleContext {
    const current = snapshot.current;
    return { kind: 'dashboard', label: snapshot.project.name, project: snapshot.project.name, visual: singleLineVisual(current?.agent.name, current?.agent.activity ?? 'working', frame), status: projectStatusMarker(unknown ? 'unknown' : snapshot.service.state, Object.keys(snapshot.attention ?? {}).length > 0, frame, reducedMotion, unicode) };
}

/**
 * New-chat entry state: the Chatter-first choice, then (only on request) every valid alternative.
 */
type AgentPicker = { readonly kind: 'agents'; readonly agents: readonly ChatAgentChoice[]; readonly stage: 'entry' | 'all'; focus: number; /** Typed filter of the full list. */ query?: string };

/**
 * Rows of the full agent list shown at once (the list scrolls around the focus).
 */
const AGENT_PICKER_ROWS = 10;

/**
 * A pending yes/no confirmation of a consequential action.
 */
type Confirmation = { readonly kind: 'confirm'; readonly question: string; readonly details?: readonly string[]; readonly run: () => Promise<void>; readonly cancel?: () => Promise<void> };

/**
 * A tool change waiting for the shared in-use acknowledgement (save while current work finishes, or force-stop the
 * whole engine and repeat the change afterwards).
 */
type ToolAcknowledgement = { readonly kind: 'tool-in-use'; readonly request: ToolOperationRequest; readonly message: string; readonly lastOfType?: string };

/**
 * A modal step drawn as its own page (Esc returns to the page or home screen below it).
 */
type Overlay = AgentPicker | Confirmation | ToolAcknowledgement | SessionEntry;

/**
 * The deliberate entry into one harness session: Do not enter is always the focused default, plain Enter included.
 */
type SessionEntry = {
    readonly kind: 'session-entry';
    /** The session being entered. */
    readonly handle: string;
    /** Which question is open. */
    stage: 'entry' | 'control' | 'shared';
    /** The focused choice. */
    focus: number;
    /** What the engine said can be offered. */
    readonly offer: Extract<SessionEntryView, { available: true }>;
    /** Why the last choice did nothing. */
    note?: string;
};

/**
 * Meaningful key presses after a new attention item appeared that show the operator is actively using this viewer;
 * its transient blink then settles into a static warning (never merely because time passed).
 */
const ATTENTION_SETTLE_KEYS = 3;

/**
 * How often a held session lease is renewed while its native client runs.
 */
const SESSION_RENEW_MS = 10_000;

/**
 * How long action feedback stays in the legend.
 */
const FEEDBACK_MS = 6000;

/**
 * Rows of the External activity log asked for at a time.
 */
const ACTION_VIEW_STEP = 200;

/**
 * Rows left below the selection when the log asks for its next rows.
 */
const ACTION_VIEW_MARGIN = 20;

/**
 * How long an observed service exit or lost connection stays visible before the viewer closes.
 */
const ENDED_VISIBLE_MS = 1500;

/**
 * Runs the live terminal dashboard until the user leaves or the service ends.
 *
 * The root is the no-scroll home screen of compact tiles; clicking a tile or pressing Enter opens its domain page.
 * Escape returns, and the same controls are available with the keyboard. Focus is never moved by attention. Leaving (Q,
 * Ctrl+C, root Escape) never stops an attached service. An owning view (foreground start) instead requests a graceful
 * stop and stays until the engine ends; a second Ctrl+C there is an explicit force stop.
 *
 * @private terminal dashboard
 */
export async function runDashboard(terminal: TerminalProfile, source: DashboardSource, initialView?: HomeTile): Promise<'left' | 'ended'> {
    if (!terminal.pretty || !terminal.interactive) return await runPlainDashboard(terminal, source);
    const screen = new FullScreen();
    const pointer = new PointerTargets();
    const marks = symbols(terminal.unicode);
    const { style } = terminal;
    let snapshot = await source.snapshot();
    let frame = 0;
    let focusRequest = 0;
    /** J was pressed: the next key chooses a report action (D discuss, R refresh, O open the full report). */
    let reportPrefix = false;
    /** The newest commit the open History page has read (a newer one rereads it, keeping the selection). */
    let historySeen: string | undefined;
    let feedback = '';
    let feedbackTimer: NodeJS.Timeout | undefined;
    // Viewer-local navigation: the home focus, the open page stack, a modal step, the task inventory and Book drafts.
    let focus: HomeTile = initialView ?? 'harnesses';
    const pages: DashboardPage[] = [];
    let overlay: Overlay | undefined;
    let inventory: TaskInventoryItem[] | undefined;
    let inventoryRevision = -1;
    const drafts = new Map<string, BookDraft>();
    let nested = false;
    let plain = false;
    let ownerStopRequested = false;
    let connectionLost: string | undefined;
    /** The identity of the current view, independent of animation and data refreshes. */
    const viewIdentity = (): object | string => overlay ?? pages.at(-1) ?? (reportPrefix ? 'report' : 'home');
    // Viewer-local attention: a changed key is a new item; it blinks until the operator is clearly active here.
    const attention = new Map<HomeTile, { key: string; since: number; seen: boolean }>();
    let keyCount = 0;
    const projectClient = new ProjectClient(terminal, source.chats.effects, { project: snapshot.project.name, changed: () => draw(), selection: () => !nested && !overlay, activate: (effect) => {
        if (nested || overlay) return notify(`Notification: ${effect.chat ? `{${effect.chat}}` : effect.domain}. Return from the current form to open it.`);
        if (effect.chat) void openChat({ kind: 'existing', name: effect.chat });
        else if (effect.domain === 'wallet' || effect.domain === 'health' || effect.domain === 'tasks') openTile(effect.domain);
        else openTile(effect.domain === 'tools' ? 'tools' : effect.domain === 'sync' ? 'sync' : 'harnesses');
    } });
    /** Cancels the pending long poll when the viewer leaves, so closing never waits for the service's next update. */
    const watching = new AbortController();
    let finished: ((reason: 'left' | 'ended') => void) | undefined;
    const done = new Promise<'left' | 'ended'>((resolve) => {
        finished = resolve;
    });

    const notify = (text: string): void => {
        feedback = text;
        clearTimeout(feedbackTimer);
        feedbackTimer = setTimeout(() => {
            feedback = '';
            draw();
        }, FEEDBACK_MS);
        draw();
    };

    /** Re-derives attention from the snapshot (new or changed items start unseen; resolved ones disappear). */
    const updateAttention = (): void => {
        const tiles = homeTiles(snapshot);
        for (const tile of [...attention.keys()]) if (!tiles.includes(tile)) attention.delete(tile);
        for (const tile of tiles) {
            const item = tileAttention(snapshot, tile);
            const previous = attention.get(tile);
            if (!item) attention.delete(tile);
            else if (!previous || previous.key !== item.key) attention.set(tile, { key: item.key, since: keyCount, seen: false });
        }
    };

    /** A meaningful key press: new attention settles once the operator is clearly active in this viewer. */
    const countKey = (): void => {
        keyCount++;
        for (const item of attention.values()) if (!item.seen && keyCount - item.since >= ATTENTION_SETTLE_KEYS) item.seen = true;
    };

    const attentionView = (): Map<HomeTile, 'new' | 'seen'> => new Map([...attention].map(([tile, item]) => [tile, item.seen ? 'seen' : 'new']));

    /** Reloads the complete task inventory when the service state changed (bounded: once per revision). */
    const refreshInventory = async (): Promise<void> => {
        if (inventoryRevision === snapshot.revision) return;
        inventoryRevision = snapshot.revision;
        try {
            inventory = await source.inventory();
            draw();
        } catch {
            // An engine of another version may not offer the inventory: the Tasks page reports it as loading.
        }
    };

    /** Home keys in priority order; as many as fit the width are shown. */
    const homeLegend = (): string => {
        if (reportPrefix) return fitLegend(['Esc back', 'D discuss', 'R refresh brief', 'O full brief'], terminal.columns());
        const pause = lifecycleActions(snapshot).find((action) => action.key === 'P');
        const leaving = source.owning ? (ownerStopRequested ? 'Ctrl+C force stop' : 'Q stop & quit') : 'Q leave';
        return fitLegend(
            [
                '←↑↓→ move',
                terminal.pointer ? 'Enter or click to open' : 'Enter open',
                ...(snapshot.chats.waiting.length ? ['A answer'] : []),
                leaving,
                'C chat',
                ...(pause ? [`P ${pause.label}`] : []),
                'I system',
                'H health',
                'T tools',
                'W wallet',
                'M usage',
                'K activity',
                'V history',
                'D files',
                'J report…',
                'L chats',
                'O plain',
                ...(source.owning ? [] : ['(leaving never stops the engine; X stops it)']),
            ],
            Math.max(20, terminal.columns()),
        );
    };

    /** Agents listed by the picker's current stage. */
    const pickerChoices = (picker: AgentPicker): Array<{ label: string; agent?: ChatAgentChoice; others?: true }> => {
        const chatter = picker.agents.find((agent) => agent.group === 'chatter');
        if (picker.stage === 'entry' && chatter) return [{ label: `Chat with ${chatter.name}`, agent: chatter }, { label: 'Choose another agent', others: true }];
        const query = picker.query ?? '';
        return picker.agents.filter((agent) => agent.group !== 'chatter' && (!query || matchesFilter(`${agent.name} ${agent.description ?? ''}`, query))).map((agent) => ({ label: agent.name, agent }));
    };

    /** The modal step as a page body. */
    const overlayBody = (step: Overlay): { title: string; context: string; body: string[]; anchor?: number; legend: string; choices?: { readonly bodyRow: number; readonly first: number; readonly count: number } } => {
        const pointer = (focused: boolean): string => (focused ? style.accent(marks.pointer) : ' ');
        if (step.kind === 'confirm') return { title: 'Confirm', context: 'A consequential action needs your confirmation', body: [style.bold(step.question), ...(step.details ?? [])], legend: ' Esc cancel · Y confirm' };
        if (step.kind === 'session-entry') {
            const choices = sessionEntryChoices(step);
            const bodyRow = (step.stage === 'shared' ? 1 : 0) + (step.stage !== 'entry' ? 3 : 0);
            return {
                title: 'Enter this session',
                context: step.stage === 'shared' ? 'Both you and Promptbook could send inputs to this session' : 'Nothing happens unless you choose so',
                body: [
                    ...(step.stage === 'shared' ? [style.warning('In shared control both you and Promptbook can send inputs to this session.')] : []),
                    ...(step.stage !== 'entry' ? [style.bold('How to come back'), step.offer.returnHint, ''] : []),
                    ...choices.map((choice, index) => `${pointer(index === step.focus)} ${choice.label}${choice.reason ? style.muted(` — ${choice.reason}`) : ''}`),
                    ...(step.note ? ['', style.warning(step.note)] : []),
                ],
                anchor: bodyRow + step.focus,
                choices: { bodyRow, first: 0, count: choices.length },
                legend: ' Esc cancel · ↑↓ choose · Enter confirm',
            };
        }
        if (step.kind === 'tool-in-use') {
            return {
                title: 'Tool in use',
                context: 'Current work holds this tool',
                body: [
                    style.bold(step.message),
                    `${style.accent('1')} Save the change now — the work that already acquired the tool finishes with its original configuration (not a kill)`,
                    `${style.accent('2')} Force-stop the whole engine (ptbk stop --force); after it stopped, repeat this change`,
                    ...(step.lastOfType ? [style.warning(step.lastOfType)] : []),
                ],
                legend: ' 1 save now · 2 force-stop the whole engine · Esc keep things as they are',
            };
        }
        const choices = pickerChoices(step);
        const chatter = step.agents.some((agent) => agent.group === 'chatter');
        const { start, end } = windowAround(choices.length, step.focus, AGENT_PICKER_ROWS);
        const bodyRow = (chatter ? 0 : 1) + (step.stage === 'all' ? 1 : 0) + (start > 0 ? 1 : 0);
        const rows = choices
            .slice(start, end)
            .map(
                (choice, offset) =>
                    `${pointer(start + offset === step.focus)} ${choice.label}${choice.agent && step.stage === 'all' ? style.muted(choice.agent.group === 'expert' ? ' (engine-provided)' : choice.agent.group === 'hidden' ? ' (hidden/core)' : '') : ''}${choice.agent?.description && step.stage === 'all' ? style.muted(` · ${choice.agent.description}`) : ''}${choice.others ? style.muted(' · project, hidden/core agents and Expert') : ''}`,
            );
        return {
            title: 'New chat',
            context: step.stage === 'entry' ? 'Who do you want to talk to?' : 'Every agent you can talk to',
            body: [
                ...(chatter ? [] : [style.warning('Chatter (agents/.core/chatter.book) is missing or invalid; run `ptbk init` or `ptbk start` to restore it. Choose another agent explicitly:')]),
                ...(step.stage === 'all' ? [step.query ? `${style.accent('Filter:')} ${step.query}${style.muted(` · ${choices.length} match${choices.length === 1 ? '' : 'es'} · Esc clears`)}` : style.muted('Type to filter · Esc goes back')] : []),
                ...(start > 0 ? [style.muted(`  ↑ ${start} more`)] : []),
                ...(choices.length ? rows : [style.muted('  No agent matches the filter.')]),
                ...(end < choices.length ? [style.muted(`  ↓ ${choices.length - end} more`)] : []),
            ],
            anchor: choices.length ? bodyRow + step.focus - start : undefined,
            legend: step.stage === 'entry' ? ' Esc cancel · ↑↓ choose · Enter confirm (Chatter is the default)' : ' Esc back · ↑↓ choose · Enter open a new chat',
            choices: { bodyRow, first: start, count: end - start },
        };
    };

    /**
     * Tab viewers this terminal presents, by tab-control id (each its own temporary feature server in this process).
     * Leaving the dashboard closes them, which detaches the viewers without handing a tab back.
     */
    const viewers = new Map<string, { relay: TabSurfaceRelay; state: FeatureSurfaceState }>();

    const remoteHandoff = remoteTerminal(process.env);
    const browserHandoffs = source.tabs && !remoteHandoff ? new TerminalBrowserHandoffs(source.tabs, () => draw()) : undefined;
    let taskHandoffBusy = false;
    const pageContext = (): PageContext => ({
        snapshot, terminal, frame, inventory, owning: source.owning,
        viewers: new Map([...viewers].map(([id, entry]) => [id, { url: entry.relay.url, state: entry.state }])),
        tabControl: Boolean(source.tabs),
        taskBrowserHandoffs: Boolean(source.tabs && snapshotBrowserHandoffs(snapshot)),
        browserHandoffLink: (id) => browserHandoffs?.waitingLink(id),
    });

    const draw = (): void => {
        if (plain || nested) return;
        const attentionCount = attention.size;
        const view = viewIdentity();
        const targets: PointerTarget[] = [];
        const paintLegend: PointerLegendPainter | undefined = terminal.pointer ? (legend, bounds) => pointerLegend(legend, bounds, style, targets, onKey) : undefined;
        const displayed = terminal.pointer ? (): void => {
            if (!nested && !plain && viewIdentity() === view) pointer.show(view, targets);
        } : undefined;
        /** Translates a body line to a hit target only if that part of the list was drawn. */
        const bodyTarget = (rendered: ReturnType<typeof renderPage>, bodyRow: number, id: string, activate: () => void): void => {
            const offset = bodyRow - rendered.scroll;
            if (offset < 0 || offset >= rendered.bodyRows) return;
            const row = rendered.bodyRow + offset;
            const width = Math.min(terminal.columns(), stringWidth(terminalSafe(rendered.lines[row] ?? '')));
            targets.push({ row, column: 0, width, height: 1, id, activate });
        };
        const step = overlay;
        if (step) {
            const body = overlayBody(step);
            const rendered = renderPage(snapshot, terminal, { ...body, scroll: 0, feedback, connectionLost, attention: attentionCount }, paintLegend);
            if (terminal.pointer && body.choices && (step.kind === 'agents' || step.kind === 'session-entry')) {
                const choices = step.kind === 'agents' ? pickerChoices(step) : sessionEntryChoices(step);
                for (let offset = 0; offset < body.choices.count; offset++) {
                    const index = body.choices.first + offset;
                    bodyTarget(rendered, body.choices.bodyRow + offset, `choice:${step.stage}:${choices[index]?.label}`, () => {
                        step.focus = index;
                        onKey({ type: 'key', name: 'enter' });
                    });
                }
            }
            if (terminal.pointer && step.kind === 'tool-in-use') {
                bodyTarget(rendered, 1, 'save-in-use', () => onKey({ type: 'text', text: '1' }));
                bodyTarget(rendered, 2, 'stop-in-use', () => onKey({ type: 'text', text: '2' }));
            }
            screen.draw(rendered.lines, undefined, undefined, displayed);
            return;
        }
        const page = pages[pages.length - 1];
        if (page) {
            const context = pageContext();
            keepSelection(page, context);
            const choices: Array<{ row: number; index: number }> = [];
            const built = pageBody(page, context, terminal.pointer ? (row, index) => choices.push({ row, index }) : undefined);
            // Back stays on screen even when a long page legend cannot fit.
            const legend = terminal.pointer && built.legend.endsWith(' · Esc back') ? `Esc back · ${built.legend.slice(0, -' · Esc back'.length).trimStart()}` : built.legend;
            const rendered = renderPage(snapshot, terminal, { ...built, legend: ` ${legend}`, scroll: page.scroll, feedback, connectionLost, attention: attentionCount }, paintLegend);
            if ('focus' in page && targets.length) {
                // A refresh may replace the focused item. A pending click must not apply its shortcut to the new one.
                const selected = page.selected;
                for (const [index, target] of targets.entries()) targets[index] = {
                    ...target,
                    id: `${target.id}:focus:${selected ?? ''}`,
                    activate: () => { if (page.selected === selected) target.activate(); },
                };
            }
            if (choices.length) {
                const keys = pageItemKeys(page, context);
                for (const { row, index } of choices) {
                    const key = keys[index];
                    if (key !== undefined) bodyTarget(rendered, row, `item:${key}`, () => openPageItem(page, key));
                }
            }
            if (terminal.pointer && page.kind === 'tasks' && page.selected) {
                const reference = page.selected;
                for (const { row, id } of built.browserHandoffRows ?? []) bodyTarget(rendered, row, `browser-handoff:${reference}:${id ?? ''}`, () => {
                    if (page.selected === reference) void takeTaskTab(reference, id);
                });
            }
            page.scroll = rendered.scroll;
            screen.draw(rendered.lines, undefined, page.kind === 'file' ? fileImageOverlay(page.view, terminal, rendered) : undefined, displayed);
            return;
        }
        const controlNote = source.owning && ownerStopRequested && snapshot.service.state === 'stopping' ? 'This view closes when the engine has stopped.' : undefined;
        const lines = renderHome(snapshot, terminal, { focus, attention: attentionView(), frame, legend: homeLegend(), feedback, connectionLost, controlNote }, paintLegend && {
            legend: paintLegend,
            tile: (tile, bounds) => targets.push({ ...bounds, id: `tile:${tile}`, activate: () => {
                if (!homeTiles(snapshot).includes(tile)) return;
                countKey();
                reportPrefix = false;
                openTile(tile);
            } }),
        });
        screen.draw(lines, undefined, undefined, displayed);
    };

    /** The choices of the open question of a session entry; the first one is always the harmless default. */
    const sessionEntryChoices = (step: SessionEntry): Array<{ readonly label: string; readonly value: 'none' | 'watch' | 'control' | 'exclusive' | 'shared' | 'shared-confirm'; readonly reason?: string }> => {
        if (step.stage === 'entry') return [{ label: 'Do not enter', value: 'none' }, { label: 'Watch only', value: 'watch', ...(step.offer.watch.native ? {} : { reason: step.offer.watch.reason }) }, { label: 'Control', value: 'control' }];
        if (step.stage === 'control') return [{ label: 'Do not enter', value: 'none' }, { label: 'Exclusive takeover', value: 'exclusive', ...(step.offer.exclusive.reason ? { reason: step.offer.exclusive.reason } : {}) }, { label: 'Shared control', value: 'shared', ...(step.offer.shared.reason ? { reason: step.offer.shared.reason } : {}) }];
        return [{ label: 'Do not enter', value: 'none' }, { label: 'Yes, share control with Promptbook', value: 'shared-confirm' }];
    };

    /** Asks the engine what entering this session can offer; an unavailable entry explains itself and changes nothing. */
    const beginSessionEntry = async (handle: string | undefined): Promise<void> => {
        if (!handle) return;
        const result = await runAction('session-entry', { handle });
        const offer = result?.data as SessionEntryView | undefined;
        if (!offer) return;
        if (!offer.available) {
            notify(offer.reason);
            return;
        }
        overlay = { kind: 'session-entry', handle, stage: 'entry', focus: 0, offer };
        draw();
    };

    /** Keys of the entry question. Cancelling at any stage has no effect at all. */
    const sessionEntryKey = (step: SessionEntry, event: KeyEvent): void => {
        if (event.type !== 'key') return;
        const choices = sessionEntryChoices(step);
        if (event.name === 'escape') {
            overlay = undefined;
            notify('Not entered; nothing changed.');
            draw();
            return;
        }
        if (event.name === 'up' || event.name === 'down') {
            step.focus = (step.focus + (event.name === 'up' ? -1 : 1) + choices.length) % choices.length;
            step.note = undefined;
            draw();
            return;
        }
        if (event.name !== 'enter') return;
        const choice = choices[step.focus]!;
        switch (choice.value) {
            case 'none':
                overlay = undefined;
                notify('Not entered; nothing changed.');
                break;
            case 'watch':
                // The native client cannot be kept read-only here: the common read-only event view is what stays open.
                overlay = undefined;
                notify(step.offer.watch.reason ?? 'Watching.');
                break;
            case 'control':
                step.stage = 'control';
                step.focus = 0;
                break;
            case 'exclusive':
                if (!step.offer.exclusive.available) step.note = step.offer.exclusive.reason;
                else {
                    overlay = undefined;
                    void enterSession(step.handle, 'exclusive');
                }
                break;
            case 'shared':
                if (!step.offer.shared.available) step.note = step.offer.shared.reason;
                else {
                    step.stage = 'shared';
                    step.focus = 0;
                }
                break;
            case 'shared-confirm':
                overlay = undefined;
                void enterSession(step.handle, 'shared');
                break;
        }
        draw();
    };

    /**
     * Hands the full screen to the actual native client under a session lease; the engine and other sessions keep
     * running. Whatever happens to the client, the terminal is restored to this same session detail and the actual
     * outcome is reported.
     */
    const enterSession = async (handle: string, mode: 'exclusive' | 'shared'): Promise<void> => {
        const holder = `terminal ${process.pid}`;
        const acquired = await runAction('session-acquire', { handle, holder, mode });
        const client = acquired?.applied ? (acquired.data as SessionClientLaunch | undefined) : undefined;
        if (!client) return;
        let outcome = '';
        await outside(async () => {
            process.stdout.write(`\n${client.returnHint}\n\n`);
            const env = { ...process.env, ...client.env };
            const invocation = process.platform === 'win32'
                ? await resolveInvocation(client.command, client.args, env)
                : { file: client.command, args: [...client.args], windowsVerbatimArguments: false };
            if (!invocation) {
                outcome = 'The native client executable is unavailable. Recheck the tool on the engine host.';
                return undefined;
            }
            outcome = await new Promise<string>((resolve) => {
                const child = spawn(invocation.file, invocation.args, { cwd: client.cwd, env, stdio: 'inherit', windowsVerbatimArguments: invocation.windowsVerbatimArguments });
                const renew = (): void => void source.action('session-renew', { handle, holder, ...(child.pid ? { clientPid: child.pid } : {}) }).catch(() => undefined);
                renew();
                const renewal = setInterval(renew, SESSION_RENEW_MS);
                child.once('error', (error) => {
                    clearInterval(renewal);
                    resolve(`The native client could not start: ${errorMessage(error)}`);
                });
                child.once('close', (code, signal) => {
                    clearInterval(renewal);
                    resolve(code === 0 ? 'The native client closed; this session stays open.' : `The native client ended with ${signal ?? `exit code ${String(code)}`}; this session stays inspectable here.`);
                });
            });
            return undefined;
        });
        await source.action('session-release', { handle, holder, detail: outcome }).catch(() => undefined);
        notify(outcome);
        draw();
    };

    const leave = (reason: 'left' | 'ended'): void => {
        watching.abort();
        pointer.clear();
        keyboard.stop();
        screen.leave();
        animation();
        projectClient.close();
        title.stop();
        clearTimeout(feedbackTimer);
        process.stdout.off('resize', onResize);
        finished?.(reason);
    };

    /** Opens a page (from home or as a nested page); viewing never mutates the engine. */
    const openPage = (page: DashboardPage, tile?: HomeTile): void => {
        overlay = undefined;
        if (tile) {
            focus = tile;
            const item = attention.get(tile);
            if (item) item.seen = true;
        }
        pages.push(page);
        if (page.kind === 'tasks' || page.kind === 'agents') {
            inventoryRevision = -1;
            void refreshInventory();
        }
        // History and Files read on opening (the History tile's latest commit tells when to reread).
        if (page.kind === 'history' && !page.view) void loadHistory(page);
        if (page.kind === 'usage') loadUsage(page);
        if (page.kind === 'tool') loadHarnessUsage(page);
        if (page.kind === 'actions') loadActionView(page);
        if (page.kind === 'files' && !page.view && page.path === '') {
            void source.inspect('files-list', { path: '' }).then(
                (value) => {
                    page.view = value as FolderView;
                    draw();
                },
                (error: unknown) => {
                    page.problem = errorMessage(error);
                    draw();
                },
            );
        }
        draw();
    };

    /** Read only while the saved harness detail is open; this never triggers a functional check. */
    const loadHarnessUsage = (page: Extract<DashboardPage, { kind: 'tool' }>, refresh = false): void => {
        if (page.revision || page.usageLoading || !toolsOf(snapshot).some(tool => tool.name === page.name && tool.type === 'HARNESS' && !tool.retained)) return;
        page.usageLoading = true;
        const requestedAt = page.usageRequestedAt = Date.now();
        void source.inspect('harness-usage', { name: page.name, refresh }).then(value => {
            if (page.usageRequestedAt === requestedAt) page.usage = value as HarnessUsageSnapshot;
        }, () => {
            if (page.usageRequestedAt === requestedAt) page.usage = undefined;
        }).finally(() => { page.usageLoading = false; draw(); });
    };

    /**
     * Reads the shared usage summary a Usage page's grouping, scope and filter need (the snapshot carries only the
     * unfiltered overview); a newer choice made meanwhile wins, and a failure is shown on the page.
     */
    const loadUsage = (page: Extract<DashboardPage, { kind: 'usage' }>): void => {
        page.problem = undefined;
        if (!usageNeedsQuery(page)) return;
        const request = { group: page.grouping, scope: page.inclusive ? 'inclusive' : 'self', ...page.filter };
        void source.inspect('usage-summary', request).then(
            (value) => {
                const view = value as UsageSummary;
                if (view.grouping === page.grouping && view.scope === request.scope && JSON.stringify(view.filter) === JSON.stringify(page.filter)) page.view = view;
                draw();
            },
            (error: unknown) => {
                page.problem = errorMessage(error);
                draw();
            },
        );
    };

    /**
     * Opens a nested inspection page and fills it from one of the engine's shared read-only readers (History, Files);
     * a failure is shown on the page, never retried as a mutation.
     */
    const openInspected = <P extends DashboardPage & { problem?: string }>(page: P, method: string, params: Readonly<Record<string, unknown>>, fill: (target: P, value: unknown) => void): void => {
        openPage(page);
        void source.inspect(method, params).then(
            (value) => {
                fill(page, value);
                draw();
            },
            (error: unknown) => {
                page.problem = errorMessage(error);
                draw();
            },
        );
    };

    /**
     * Loads one level of the External activity log (read-only, from saved records and derived caches). A reload keeps at
     * least the rows already shown, so an arrival does not move the viewer; `more` appends the next rows.
     */
    const loadActionView = (page: Extract<DashboardPage, { kind: 'actions' }>, more = false): void => {
        const shown = page.view?.rows.length ?? 0;
        if (more && page.loadingMore) return;
        if (more) page.loadingMore = true;
        else page.seen = snapshot?.actions?.revision;
        const request = (page.request = (page.request ?? 0) + 1);
        const query = { grouping: page.grouping, sort: page.sort, showAll: page.showAll, ...(page.outcome ? { outcome: page.outcome } : {}), ...(page.agent ? { agent: page.agent } : {}), ...(page.task ? { task: page.task } : {}), ...(page.batch ? { batch: page.batch } : {}), offset: more ? shown : 0, limit: more ? ACTION_VIEW_STEP : Math.max(ACTION_VIEW_STEP, shown) };
        void source.inspect('action-view', query).then(
            (value) => {
                if (request !== page.request) return;
                const view = value as ActionView;
                page.view = more && page.view ? { ...view, rows: [...page.view.rows, ...view.rows] } : view;
                page.problem = undefined;
                page.loadingMore = false;
                draw();
            },
            (error: unknown) => {
                if (request !== page.request) return;
                page.problem = errorMessage(error);
                page.loadingMore = false;
                draw();
            },
        );
    };

    /** Opens one saved external-action record as a nested page (read-only; loaded from the engine's shared reader). */
    const openActionRecord = (path: string): void => {
        const page: Extract<DashboardPage, { kind: 'action' }> = { kind: 'action', scroll: 0, path };
        openPage(page);
        void source.inspect('action-read', { path }).then(
            (record) => {
                page.content = (record as { content: string }).content;
                page.summary = (record as { summary?: ActionSummary }).summary;
                page.links = (record as { links?: ActionLinks }).links;
                draw();
            },
            (error: unknown) => {
                page.problem = `The record could not be read: ${errorMessage(error)}`;
                draw();
            },
        );
    };

    /**
     * Report actions on the shared saved brief: Discuss starts a new chat seeded with exactly the displayed brief, Refresh
     * asks the engine for one coalesced generation (subject to pause), Open shows the whole report Book.
     */
    const reportKey = (key: string): void => {
        const displayed = snapshot.report?.brief;
        if (key === 'd') {
            if (!displayed) {
                notify('There is no brief to discuss yet; J R asks Chatter for one.');
                return;
            }
            notify('Starting a discussion of the brief…');
            void source.inspect('report-discuss', { at: displayed.at }).then(
                (result) => void openChat({ kind: 'existing', name: (result as { chat: string }).chat }),
                (error: unknown) => notify(`The discussion could not be started: ${errorMessage(error)}`),
            );
        } else if (key === 'r') {
            void source.inspect('report-refresh').then(
                (result) => notify((result as { outcome: string }).outcome),
                (error: unknown) => notify(`Refresh failed: ${errorMessage(error)}`),
            );
        } else if (key === 'o') void openBook({ path: 'report.book' }, { readOnly: true });
        else notify('Cancelled.');
    };

    /** Reads the History window again, keeping the selected commit (new commits arrive above it). */
    const loadHistory = async (page: Extract<DashboardPage, { kind: 'history' }>): Promise<void> => {
        try {
            page.view = (await source.inspect('history-list', { limit: 300 })) as HistoryView;
            page.problem = undefined;
            historySeen = snapshot.history?.last.sha;
        } catch (error) {
            page.problem = errorMessage(error);
        }
        draw();
    };

    /** Opens the page of a home tile, replacing any open page stack. */
    const openTile = (tile: HomeTile): void => {
        pages.length = 0;
        openPage(pageForTile(tile), tile);
    };

    /** Opens a chat in the full-screen chat client; Esc returns to the dashboard (the chat stays). */
    const openChat = async (target: Parameters<typeof runChatClient>[2]): Promise<void> => {
        overlay = undefined;
        nested = true;
        pointer.clear();
        keyboard.stop();
        try {
            await runChatClient(terminal, source.chats, target, { embedded: true, screen, projectClient, browserHandoffs });
        } catch (error) {
            feedback = `Chat failed: ${errorMessage(error)}`;
        } finally {
            nested = false;
            keyboard.start();
            screen.invalidate();
            title.refresh(true);
            draw();
        }
    };

    /** Opens a real Book source in the shared editor (Enter newline, Ctrl+S save); Esc returns here, drafts kept. */
    const openBook = async (target: { readonly reference?: string; readonly path?: string }, mode: { readonly readOnly?: boolean } = {}): Promise<void> => {
        nested = true;
        pointer.clear();
        keyboard.stop();
        try {
            await runBookEditor(terminal, source.books, target, { screen, drafts, embedded: true, readOnly: mode.readOnly });
            if (drafts.size) feedback = `${drafts.size} unsaved Book draft(s) kept; reopen to continue.`;
        } catch (error) {
            feedback = `Editor failed: ${errorMessage(error)}`;
        } finally {
            nested = false;
            keyboard.start();
            screen.invalidate();
            title.refresh(true);
            inventoryRevision = -1;
            void refreshInventory();
            draw();
        }
    };

    /** A new chat with a named agent (Tasker for task authoring, or an agent of the team view). */
    const chatWith = async (name: string): Promise<void> => {
        try {
            const agent = (await source.chats.agents()).find((choice) => choice.name.toLowerCase() === name.toLowerCase());
            if (!agent) {
                notify(`${name} is not available for chats.`);
                return;
            }
            await openChat({ kind: 'new', agent });
        } catch (error) {
            notify(`Chats unavailable: ${errorMessage(error)}`);
        }
    };

    /** Arrow keys on the home screen: spatial focus between tiles (highlighted, never enlarged). */
    const moveFocus = (direction: 'up' | 'down' | 'left' | 'right'): void => {
        const width = Math.max(20, terminal.columns());
        const rows = homeLayout(homeTiles(snapshot), width, Math.max(5, terminal.rows()), briefText(snapshot, terminal, width).length).rows;
        let row = Math.max(0, rows.findIndex((candidates) => candidates.includes(focus)));
        let column = Math.max(0, rows[row]!.indexOf(focus));
        if (direction === 'up' || direction === 'down') {
            const next = Math.max(0, Math.min(rows.length - 1, row + (direction === 'up' ? -1 : 1)));
            column = Math.min(column, rows[next]!.length - 1);
            row = next;
        } else if (rows.length === 1 || rows.every((candidates) => candidates.length === 1)) {
            // A single column or row: left/right move through the tiles in order.
            const order = rows.flat();
            focus = order[Math.max(0, Math.min(order.length - 1, order.indexOf(focus) + (direction === 'left' ? -1 : 1)))]!;
            draw();
            return;
        } else column = Math.max(0, Math.min(rows[row]!.length - 1, column + (direction === 'left' ? -1 : 1)));
        focus = rows[row]![column]!;
        draw();
    };

    /** A: the conversation of the most urgent (focused) agent waiting for the user, with its real author. */
    const openWaiting = (): void => {
        const waiting = waitingChatTargets(snapshot);
        const chat = waiting[focusRequest] ?? waiting[0];
        if (!chat) {
            notify('No agent is waiting for you in a chat.');
            return;
        }
        const item = attention.get('chats');
        if (item) item.seen = true;
        void openChat({ kind: 'existing', name: chat });
    };

    /** C: a new chat — Chat with Chatter (default) or Choose another agent. */
    const startNewChat = async (): Promise<void> => {
        try {
            const agents = await source.chats.agents();
            overlay = { kind: 'agents', agents, stage: agents.some((agent) => agent.group === 'chatter') ? 'entry' : 'all', focus: 0 };
            draw();
        } catch (error) {
            notify(`Chats unavailable: ${errorMessage(error)}`);
        }
    };

    /** Takes the pairing URL from this host's authenticated dashboard. */
    const linkApp = async (): Promise<void> => {
        if (plain) return;
        plain = true;
        keyboard.stop();
        screen.leave();
        try {
            const link = await inputLine(terminal, { frame: { title: 'Promptbook App' }, question: 'Paste the one-time pairing URL from Promptbook App.' });
            if (link !== CANCELLED) await runAction('app-link', { link: link.trim() });
        } finally {
            plain = false;
            screen.enter();
            screen.invalidate();
            keyboard.start();
            draw();
        }
    };

    const runAction = async (name: string, params?: Readonly<Record<string, unknown>>): Promise<{ outcome: string; applied?: boolean; data?: unknown } | undefined> => {
        try {
            const result = (await source.action(name, params)) as { outcome: string; applied?: boolean; data?: unknown };
            notify(result.outcome);
            return result;
        } catch (error) {
            notify(`Failed: ${errorMessage(error)}`);
            return undefined;
        }
    };

    /**
     * Applies a saved tool change through the shared operation and handles its protections: an in-use tool offers the
     * two shared alternatives; the last enabled tool of a type needs its own confirmation.
     */
    const runTool = async (request: ToolOperationRequest): Promise<void> => {
        try {
            const outcome = await source.tool({ ...request, via: 'dashboard' });
            if (outcome.status !== 'needs-acknowledgement') {
                notify(`${outcome.summary}${outcome.status === 'applied' && outcome.commit ? ` (committed ${outcome.commit.slice(0, 8)})` : ''}`);
                return;
            }
            const inUse = outcome.requirements.find((requirement) => requirement.kind === 'in-use');
            const lastOfType = outcome.requirements.find((requirement) => requirement.kind === 'last-of-type');
            if (inUse) {
                overlay = { kind: 'tool-in-use', request, message: inUse.message, lastOfType: lastOfType?.message };
                draw();
                return;
            }
            if (lastOfType) confirmThen(`${lastOfType.message} Continue?`, () => runTool({ ...request, acknowledgements: { ...request.acknowledgements, confirmLastOfType: true } }));
        } catch (error) {
            notify(`Not changed: ${errorMessage(error)}`);
        }
    };

    /** Runs prompts outside the live view (the dashboard returns afterwards; nothing changes when it is cancelled). */
    const outside = async <T>(form: () => Promise<T | undefined>): Promise<T | undefined> => {
        nested = true;
        pointer.clear();
        keyboard.stop();
        screen.leave();
        try {
            return await form();
        } catch (error) {
            feedback = `Form failed: ${errorMessage(error)}`;
            return undefined;
        } finally {
            screen.enter();
            screen.invalidate();
            keyboard.start();
            nested = false;
            title.refresh(true);
            draw();
        }
    };

    /** Opens the browser handoff actions of exactly the selected task. */
    const takeTaskTab = async (task: string, id?: string): Promise<void> => {
        if (taskHandoffBusy) return;
        if (!browserHandoffs) return notify(remoteHandoff ? 'Open this task in the App to control a tab from another computer.' : 'Browser tabs require a local terminal attached to a running engine.');
        taskHandoffBusy = true;
        try {
            const result = await browserHandoffs.choose(terminal, { task }, outside, id);
            if (result) notify(result);
        } catch (error) {
            notify(`Browser tabs: ${errorMessage(error)}`);
        } finally {
            taskHandoffBusy = false;
        }
    };

    /** Runs a tool form outside the live view, then the shared tool operation. */
    const openForm = async (form: () => Promise<ToolForm | undefined>): Promise<void> => {
        const result = await outside(form);
        if (result) await runTool({ operation: result.operation, secret: result.secret });
    };

    /** Asks for the Tasks page's text filter outside the live view (empty clears it; cancelling keeps the current one). */
    const findTasks = async (page: Extract<DashboardPage, { kind: 'tasks' }>): Promise<void> => {
        const text = await outside(async () => {
            const value = await composeText(terminal, { frame: { title: 'ptbk console', step: 'Tasks · find', summary: ['Shows the tasks whose title, source, agent, status reason or origin contain the text; empty shows every task.'] }, question: 'Find tasks containing:', initial: page.filter.text ?? '', singleLine: true });
            return value === CANCELLED ? undefined : value.trim();
        });
        if (text === undefined) return;
        page.filter = { ...page.filter, text: text || undefined };
        draw();
    };

    /** Asks for confirmation before a consequential action (`cancel` runs when it is declined). */
    const confirmThen = (question: string, run: () => Promise<void>, details?: readonly string[], cancel?: () => Promise<void>): void => {
        overlay = { kind: 'confirm', question, run, details, ...(cancel ? { cancel } : {}) };
        draw();
    };

    /** Serves the viewer of a claimed tab control and opens it in the system browser. */
    const presentTab = async (control: TabControlView, grant: string): Promise<void> => {
        const tabs = source.tabs!;
        await viewers.get(control.id)?.relay.close();
        const relay = await TabSurfaceRelay.open({
            control,
            grant,
            channel: tabs,
            onState: (state) => {
                const entry = viewers.get(control.id);
                if (entry?.relay !== relay) return;
                entry.state = state;
                if (state === 'expired') notify('The tab viewer link was not opened in time. Press V for a fresh link; the tab stays with you.');
                if (state === 'closed') viewers.delete(control.id);
                draw();
            },
        });
        viewers.set(control.id, { relay, state: 'waiting' });
        const opened = await openInBrowser(relay.url);
        notify(opened ? 'Waiting for browser: the tab viewer opened there. Return control to the agent from here (H) when you are done.' : 'Waiting for browser: open the viewer link shown here in a browser on this computer.');
    };

    /** Takes control of a tab (or a new tab, or a Wallet request's sign-in page) and presents its viewer. */
    const takeControl = async (params: Readonly<Record<string, unknown>>): Promise<void> => {
        if (!source.tabs) {
            notify('Live tab control needs a local terminal attached to the engine.');
            return;
        }
        try {
            notify('Reserving the tab…');
            const result = (await source.tabs('tab-control-open', params)) as { control: TabControlView; grant: string };
            await presentTab(result.control, result.grant);
        } catch (error) {
            notify(`Tab control: ${errorMessage(error)}`);
        }
    };

    /** Picks a tab of a browser (or a new one) to take control of. */
    const chooseTab = async (browser: string): Promise<void> => {
        if (!source.tabs) {
            notify('Live tab control needs a local terminal attached to the engine.');
            return;
        }
        let listing: { tabs: ReadonlyArray<{ targetId: string; url: string; title: string; task?: string; reserved: boolean }> };
        try {
            listing = (await source.tabs('tab-control-tabs', { browser })) as typeof listing;
        } catch (error) {
            notify(`Tab control: ${errorMessage(error)}`);
            return;
        }
        const frame = { title: 'ptbk console', step: `Tools · ${browser} · take control` };
        const choice = await outside(async () => {
            const picked = await selectOne<string>(terminal, {
                frame,
                question: 'Which tab do you want to control? (agents keep away from it until you return it)',
                choices: [
                    { value: '', label: 'A new tab', description: 'opens in the same profile' },
                    ...listing.tabs.map((tab) => ({ value: tab.targetId, label: tab.reserved ? '(controlled by a user)' : `${tab.title || '(untitled)'}`, description: tab.reserved ? 'not available' : `${tab.url}${tab.task ? ` · used by ${tab.task}` : ''}`, disabled: tab.reserved })),
                ],
            });
            if (picked === CANCELLED) return undefined;
            if (picked) return { target: picked };
            const address = await inputLine(terminal, { frame, question: 'Address to open (empty: a blank tab):', optional: true });
            return address === CANCELLED ? undefined : { url: address.trim() || 'about:blank' };
        });
        if (choice) await takeControl({ browser, ...choice });
    };

    /** Lifecycle choices of a controlled tab: explicit handoff, end of use, or fresh viewer access. */
    const tabLifecycle = async (control: TabControlView, action: 'handback' | 'end' | 'reopen'): Promise<void> => {
        const tabs = source.tabs;
        if (!tabs) return;
        try {
            if (action === 'reopen') {
                const local = viewers.get(control.id);
                if (local && local.state === 'expired') {
                    local.relay.retry();
                    local.state = 'waiting';
                    const opened = await openInBrowser(local.relay.url);
                    notify(opened ? 'Waiting for browser: a fresh viewer link opened there.' : 'Waiting for browser: open the fresh viewer link shown here.');
                    return;
                }
                const result = (await tabs(local ? 'tab-control-reopen' : 'tab-control-open', local ? { id: control.id } : { browser: control.browser, target: control.targetId })) as { control: TabControlView; grant: string };
                await presentTab(result.control, result.grant);
                return;
            }
            const result = (await tabs(action === 'handback' ? 'tab-control-handback' : 'tab-control-end', { id: control.id })) as { control: TabControlView };
            notify(result.control.state === 'controlled' ? (result.control.problem ?? 'The tab stays with you.') : (result.control.outcome ?? 'Control of the tab ended.'));
        } catch (error) {
            notify(`Tab control: ${errorMessage(error)}`);
        }
    };

    /** Answers Wallet's save offer of a manual sign-in for this occurrence. */
    const answerOffer = async (control: TabControlView, answer: 'yes' | 'no'): Promise<void> => {
        if (!source.tabs || !control.offer) return;
        try {
            const result = (await source.tabs('tab-control-offer', { id: control.id, offer: control.offer.id, answer })) as { outcome: string };
            notify(result.outcome);
        } catch (error) {
            notify(`Wallet: ${errorMessage(error)}`);
        }
    };

    /** The live control of the focused Wallet request, if any. */
    const requestControl = (request: string): TabControlView | undefined => (snapshot.tabControls ?? []).find((control) => (control.request === request || control.record === request) && control.state !== 'returned' && control.state !== 'ended' && control.state !== 'lost');

    /** The newest live control of a browser, if any. */
    const browserControl = (browser: string): TabControlView | undefined => [...(snapshot.tabControls ?? [])].reverse().find((control) => control.browser === browser && (control.state === 'controlled' || control.state === 'opening'));

    /** A Wallet operation through the engine's shared implementation; its outcome (never a secret) is shown. */
    const runWallet = async (method: string, params: Readonly<Record<string, unknown>> = {}): Promise<unknown> => {
        try {
            const result = await source.wallet(method, params);
            const outcome = (result as { outcome?: unknown } | undefined)?.outcome;
            if (typeof outcome === 'string') notify(outcome);
            return result;
        } catch (error) {
            notify(`Wallet: ${errorMessage(error)}`);
            return undefined;
        } finally {
            draw();
        }
    };

    /** Adds (or updates) a login through concealed input; a focused pending request supplies the website. */
    const walletLogin = async (initial: { readonly origin?: string; readonly label?: string; readonly action?: string; readonly id?: string } = {}): Promise<void> => {
        const saved = initial.id ? snapshot.wallet?.records.find((record) => record.id === initial.id)?.fields?.map((field) => field.label) : undefined;
        const login = await outside(() => walletLoginForm(terminal, { origin: initial.origin, label: initial.label, step: initial.id ? 'Wallet · update a website login' : undefined, ...(saved ? { fields: saved } : {}) }));
        if (!login) {
            notify('Nothing was saved.');
            return;
        }
        // Saving is verified by the same credential test as T (its result follows separately on the page).
        await runWallet('wallet-save', { ...login, test: true, ...(initial.action ? { request: initial.action } : {}), ...(initial.id ? { id: initial.id } : {}) });
    };

    /** Gives a running credential test the one-time code it waits for (concealed input; entered once, never stored). */
    const walletTestCode = async (record: { readonly id: string; readonly origin: string }): Promise<void> => {
        const code = await outside(() => walletCodeForm(terminal, record.origin, 'The test enters it once into its own login context; it is not saved.'));
        if (!code) {
            notify('Nothing was entered; the test keeps waiting for the code.');
            return;
        }
        await runWallet('wallet-test-code', { id: record.id, code });
    };

    /** Completes a saved login with the additional fields its website asked for (concealed input; saved encrypted). */
    const walletFields = async (request: { readonly id: string; readonly origin: string }): Promise<void> => {
        const pending = snapshot.wallet?.pending.find((action) => action.id === request.id);
        if (!pending) return;
        const fields = await outside(() => walletFieldForm(terminal, pending));
        if (!fields) {
            notify('Nothing was saved.');
            return;
        }
        await runWallet('wallet-field', { request: request.id, fields });
    };

    /** Answers a pending one-time code request through concealed input (the code is used once, never stored). */
    const walletCode = async (request: { readonly id: string; readonly origin: string }): Promise<void> => {
        const code = await outside(() => walletCodeForm(terminal, request.origin));
        if (!code) {
            notify('Nothing was entered.');
            return;
        }
        await runWallet('wallet-code', { request: request.id, code });
    };

    /**
     * First Wallet setup: the 12 words for recovery are shown once inside the full-screen view (never printed to the
     * terminal's scrollback) and the Wallet is created only after the owner confirms writing them down.
     */
    const walletSetup = async (): Promise<void> => {
        const result = (await runWallet('wallet-setup')) as { words?: readonly string[] } | undefined;
        const words = result?.words;
        if (!words?.length) return;
        confirmThen(
            'Did you write down the 12 words for recovery?',
            async () => void (await runWallet('wallet-setup-confirm')),
            [
                ...recoveryWordLines(words),
                '',
                style.muted('Y creates the Wallet (this computer then unlocks it automatically) · N discards these words.'),
            ],
            async () => void (await runWallet('wallet-setup-cancel')),
        );
    };

    /** Keys of the Wallet page (protected owner input through the engine's Wallet). */
    const walletKey = (page: Extract<DashboardPage, { kind: 'wallet' }>, key: string): void => {
        const wallet = snapshot.wallet;
        if (!wallet) return;
        const focused = walletItems(wallet)[page.focus];
        const overSsh = Boolean(process.env.SSH_CONNECTION || process.env.SSH_TTY);
        const unset = wallet.state === 'empty' || wallet.state === 'setup';
        // Wallet's save offer of a manual sign-in shown with the focused request: Y saves, N does not (this occurrence).
        const offered = focused ? requestControl(focused.id) : undefined;
        if ((key === 'y' || key === 'n') && offered?.offer) {
            void answerOffer(offered, key === 'y' ? 'yes' : 'no');
            return;
        }
        if (key === 's') {
            if (wallet.recoveryPending) void runWallet('wallet-recovery-words').then((value) => {
                const result = value as { words?: readonly string[]; receipt?: string } | undefined;
                if (result?.words && result.receipt) confirmThen('Did you write down the 12 words for recovery?',
                    async () => void (await runWallet('wallet-recovery-confirm', { receipt: result.receipt })),
                    [...recoveryWordLines(result.words, true), '', style.muted('Y confirms your copy · N leaves the words available for later.')]);
            });
            else if (unset) void walletSetup();
            else notify(wallet.state === 'ready' ? 'The Wallet is already set up.' : 'This project already has a Wallet: restore it with R.');
        } else if (key === 'r') {
            if (wallet.state === 'locked' || wallet.state === 'unavailable')
                void outside(() => walletRestoreForm(terminal)).then(async (words) => {
                    if (words) await runWallet('wallet-restore', { words });
                    else notify('Nothing was changed.');
                });
            else notify(unset ? 'There is nothing to restore yet; set the Wallet up with S.' : 'This computer already unlocks the Wallet.');
        } else if (key === 'n') {
            if (wallet.state === 'ready') void walletLogin(focused?.kind === 'request' ? { origin: focused.origin, action: focused.id } : {});
            else notify(unset ? 'Set up the Wallet first (S).' : 'Restore the Wallet on this computer first (R).');
        } else if (key === 't' && focused?.kind === 'record') void runWallet('wallet-test', { id: focused.id });
        else if (key === 'x' && focused?.kind === 'record' && focused.testing) void runWallet('wallet-test-cancel', { id: focused.id });
        else if (key === 'd' && focused?.kind === 'record') confirmThen(`Remove the saved login "${focused.account}" for ${focused.origin}?`, async () => void (await runWallet('wallet-remove', { id: focused.id })));
        // Mark as seen ends only this request's alert (it keeps waiting); Reject request denies and ends it. Both name the
        // step the owner saw, so a request that moved on in the meantime is not changed.
        else if (key === 'm' && focused?.kind === 'request') void runWallet('wallet-seen', { request: focused.id, step: focused.step });
        // A paired engine can still use its local viewer while the signed App bundle is catching up.
        else if ((key === 'b' || key === 'v') && focused && (overSsh || !source.tabs) && snapshot.app?.hostname) {
            notify(`Open https://${snapshot.app.hostname}/wallet#wallet-${focused.id} on your device and choose Sign in manually.`);
        } else if (key === 'b' && focused) {
            if (overSsh) {
                notify('Pair this engine with the app to sign in from another device.');
                return;
            }
            const control = requestControl(focused.id);
            if (control) void tabLifecycle(control, 'reopen');
            else void takeControl({ [focused.kind]: focused.id });
        } else if ((key === 'h' || key === 'e' || key === 'v') && focused && requestControl(focused.id)) {
            const control = requestControl(focused.id)!;
            if (key === 'e') confirmThen(`End your use of the sign-in tab for ${focused.origin} without handing it back? The tab closes; the request keeps waiting.`, async () => await tabLifecycle(control, 'end'));
            else void tabLifecycle(control, key === 'h' ? 'handback' : 'reopen');
        }
        else if (key === 'x' && focused?.kind === 'request')
            confirmThen(`Reject the ${focused.problem === 'code' ? 'code' : 'login'} request for ${focused.origin}?`, async () => void (await runWallet('wallet-reject', { request: focused.id, step: focused.step })), [
                style.muted('The waiting work is told that nothing was provided (it is not signed in) and this request is not asked again for it. To keep it waiting without its alert, press M (Mark as seen) instead.'),
            ]);
        else if (key === 'i') {
            if (!wallet.management?.canImport) notify(unset ? 'Set up the Wallet first (S).' : 'Restore the Wallet on this computer first (R).');
            else
                void outside(() =>
                    walletImportFlow(terminal, {
                        preview: async (path) => (await source.wallet('wallet-import-preview', { path })) as WalletImportPreview,
                        apply: async (draft, select, replace) => (await source.wallet('wallet-import-apply', { draft, select, replace })) as { outcome: string },
                        cancel: async () => await source.wallet('wallet-import-cancel'),
                    }),
                ).then((outcome) => notify(outcome ?? 'Import cancelled; nothing was saved.'));
        } else if (key === 'g') {
            if (!wallet.management?.canRotate) notify('New words need a Wallet this computer unlocks.');
            else void walletRotate();
        } else if (key === 'z') {
            if (!wallet.management?.canReset) notify(wallet.state === 'ready' ? 'Nothing is lost here: use G for new 12 words instead of a reset.' : 'There is no Wallet to reset.');
            else void walletReset(wallet.management.resetWarning ?? 'Resetting discards ALL old Wallet data for good.');
        }
    };

    /**
     * New 12 words for recovery while this computer's key works: every saved login is re-encrypted and kept; the new
     * words are shown only inside the full-screen view and take effect when confirmed.
     */
    const walletRotate = async (): Promise<void> => {
        confirmThen(
            'Generate new 12 words for recovery? Every saved login stays; the old words stop opening this Wallet and other computers need the new words once.',
            async () => {
                const result = (await runWallet('wallet-rotate')) as { words?: readonly string[] } | undefined;
                if (!result?.words?.length) return;
                confirmThen(
                    'Did you write down the NEW 12 words for recovery?',
                    async () => void (await runWallet('wallet-rotate-confirm')),
                    [...recoveryWordLines(result.words), '', style.muted('Y switches to these words (all logins are re-encrypted) · N keeps the current words.')],
                    async () => void (await runWallet('wallet-rotate-cancel')),
                );
            },
        );
    };

    /**
     * Empty reset after total key loss: the all-data-loss warning, a typed RESET confirmation, then the new Wallet's
     * words; the old data is replaced only when those are confirmed (declining at any step changes nothing).
     */
    const walletReset = async (warning: string): Promise<void> => {
        const typed = await outside(async () => {
            terminal.write(`\n${style.error('Reset the Wallet')}\nNo key on this computer and no 12 words can unlock this Wallet, so its old data cannot be recovered.\n${warning}\n\n`);
            const answer = await inputLine(terminal, { frame: { title: 'ptbk console', step: 'Wallet · reset' }, question: 'Type RESET to discard every old Wallet login (anything else cancels):' });
            return answer === CANCELLED ? undefined : answer.trim();
        });
        if (typed !== 'RESET') {
            notify('Nothing was changed; the encrypted Wallet data is kept.');
            return;
        }
        const result = (await runWallet('wallet-reset', { confirm: typed })) as { words?: readonly string[] } | undefined;
        if (!result?.words?.length) return;
        confirmThen(
            'Did you write down the 12 words for the NEW empty Wallet?',
            async () => void (await runWallet('wallet-setup-confirm')),
            [...recoveryWordLines(result.words), '', style.warning('Y discards the old Wallet and creates the new empty one · N keeps the old encrypted data.')],
            async () => void (await runWallet('wallet-setup-cancel')),
        );
    };

    /** Runs a lifecycle action offered for the current state (same operations as the CLI commands). */
    const lifecycle = (key: string): void => {
        const action = lifecycleActions(snapshot).find((candidate) => candidate.key === key);
        if (!action?.action) {
            notify(key === 'P' ? `Pause/resume does not apply while the service is ${snapshot.service.state}.` : 'That control does not apply now.');
            return;
        }
        const revision = snapshot.service.lifecycle?.revision;
        // Stop-to-pause replacement is confirmed against the decision the user saw (stale confirmations are rejected).
        const params = action.action === 'pause' && snapshot.service.state === 'stopping' ? { replaceStop: true, revision } : undefined;
        if (action.confirm) confirmThen(action.confirm, async () => void (await runAction(action.action, params)));
        else void runAction(action.action, params);
    };

    /** Owning view: request a graceful stop and stay until the engine ends; a repeated Ctrl+C forces. */
    const ownerQuit = (force: boolean): void => {
        if (force && ownerStopRequested) {
            void runAction('force-stop');
            return;
        }
        ownerStopRequested = true;
        void runAction('stop');
    };

    /** Lifecycle keys available on the home screen and the System page. */
    /**
     * The shared keep-awake operation of the System page: K cycles Off → two hours → always on external power → Off
     * (always asks first, it is the unattended opt-in); L toggles closed-lid operation. Viewing never acquires anything.
     */
    const keepAwakeKey = (what: 'mode' | 'lid'): void => {
        const view = snapshot.keepAwake;
        if (!view) return;
        const apply = async (params: Record<string, unknown>, label: string): Promise<void> => {
            notify(`${label}…`);
            await source
                .action('keep-awake-set', params)
                .then((value) => {
                    const next = value as unknown as NonNullable<ServiceSnapshot['keepAwake']>;
                    const lid = next.closedLid && next.lid.capability === 'approval' ? ' Closed-lid operation needs the helper: run `ptbk keep-awake --install-helper` in a local terminal.' : '';
                    notify(`Keep awake: ${keepAwakeModeLabel(next, (iso) => formatShortTime(Date.parse(iso)))}${next.closedLid ? ', closed lid on' : ''}. ${next.holding ? 'Protection is active.' : next.mode === 'off' ? 'The OS power policy applies.' : next.idle.reason.text}${lid}`);
                })
                .catch((error: unknown) => notify(`Failed: ${errorMessage(error)}`));
        };
        if (what === 'lid') {
            void apply({ closedLid: !view.closedLid }, view.closedLid ? 'Turning closed-lid operation off' : 'Choosing closed-lid operation');
            return;
        }
        const next = view.mode === 'off' ? 'limited' : view.mode === 'limited' ? 'always' : 'off';
        if (next === 'always') {
            confirmThen('Keep this computer awake whenever this engine runs on external power, until you turn it off?', async () => await apply({ mode: 'always' }, 'Keeping the computer awake on external power'), [
                'It stays on across restarts, updates and sign-in; an empty queue never ends it.',
                'The engine releases it while paused, stopped or on battery. The display may still sleep and the session may lock.',
            ]);
            return;
        }
        void apply({ mode: next }, next === 'limited' ? 'Keeping the computer awake for two hours' : 'Turning keep awake off');
    };

    const lifecycleKey = (key: string): boolean => {
        switch (key) {
            case 'p':
                lifecycle('P');
                return true;
            case 'u':
                lifecycle('U');
                return true;
            case 'x':
                // Graceful stop; repeating it never escalates to force (F is the explicit force stop).
                lifecycle('X');
                return true;
            case 'r':
                lifecycle('R');
                return true;
            case 'f':
                lifecycle('F');
                return true;
            case 's':
                void runAction('skip-wait');
                return true;
            default:
                return false;
        }
    };

    /** The health operations of the Health page (the Health sub-engine owns them; the page only calls them). */
    const healthKey = (page: Extract<DashboardPage, { kind: 'health' }>, key: string): void => {
        const incidents = snapshot.health?.incidents ?? [];
        if (key === 'o') {
            const soft = [...incidents].reverse().find((incident) => incident.severity === 'soft' && incident.pauses);
            const hard = incidents.find((incident) => incident.severity === 'hard');
            if (!soft) {
                notify(hard ? 'A hard health pause cannot be overridden; it clears once the condition is gone.' : 'No soft health incident pauses the engine.');
                return;
            }
            confirmThen(`Continue below the recommended limit? ${soft.summary}.`, async () => void (await runAction('health-override', { incident: soft.id })), [
                style.warning('New background work will start although this resource is below its configured preventive limit (ptbk.json limit.disk/limit.memory).'),
                style.muted('The override applies only to this incident and does not change ptbk.json; after recovery a new drop pauses again.'),
            ]);
        } else if (key === 'k') {
            void runAction('health-clean-cache').then((result) => {
                const preview = result?.data as CachePreview | undefined;
                if (!preview) return;
                page.cache = preview;
                const removable = preview.entries.filter((entry) => !entry.kept);
                if (!removable.length) {
                    notify('The project cache has nothing to clean.');
                    draw();
                    return;
                }
                confirmThen(`Remove ${removable.length} entr${removable.length === 1 ? 'y' : 'ies'} (${formatBytes(preview.removableBytes)}) from ${preview.path}/?`, async () => {
                    const cleaned = await runAction('health-clean-cache', { confirm: true });
                    if (cleaned?.applied) page.cache = undefined;
                }, removable.slice(0, 8).map((entry) => style.muted(`  ${entry.name} · ${formatBytes(entry.bytes)}`)));
            });
        } else if (key === 'w') {
            void runAction('health-swap').then((result) => {
                const plan = result?.data as SwapPlan | undefined;
                if (!plan) return;
                page.swap = plan;
                draw();
                if (!plan.proposal) return;
                if (plan.proposal.privilege === 'missing') {
                    notify('Creating swap needs an administrator; the commands are listed on this page.');
                    return;
                }
                confirmThen(`Create and enable a ${formatMiB(plan.proposal.sizeMiB)} swap file at ${plan.proposal.path} (as ${plan.proposal.privilege})?`, async () => void (await runAction('health-swap', { apply: true })), plan.proposal.commands.map((command) => style.muted(`  ${command}`)));
            });
        } else if (key === 'm') void runAction('health-recheck');
    };

    /** Keys of the open page (its own arrows, Enter and letters; Escape returns one level). */
    const pageKey = (page: DashboardPage, event: KeyEvent): void => {
        // The raw parser names Space; the tool handler also uses the character for its shortcut.
        if (event.type === 'key' && event.name === 'space' && (page.kind === 'tools' || page.kind === 'tool')) return pageKey(page, { type: 'text', text: ' ' });
        const context = pageContext();
        keepSelection(page, context);
        const keys = pageItemKeys(page, context);
        const count = keys.length;
        const list = ['harnesses', 'tools', 'local-models', 'wallet', 'agents', 'chats', 'decisions', 'tasks', 'usage', 'actions', 'history', 'files'].includes(page.kind);
        const room = Math.max(1, terminal.rows() - 5);
        if (event.type === 'key') {
            if (event.name === 'escape') {
                pages.pop();
                draw();
                return;
            }
            if (list && 'focus' in page && (event.name === 'up' || event.name === 'down')) {
                if (count) page.focus = (page.focus + (event.name === 'up' ? -1 : 1) + count) % count;
                page.selected = keys[page.focus];
                // A long group stays bounded per response, and all its members stay reachable.
                if (page.kind === 'actions' && page.view && page.view.rows.length < page.view.totalRows && page.focus >= page.view.rows.length - ACTION_VIEW_MARGIN) loadActionView(page, true);
            } else if (event.name === 'up' || event.name === 'down' || event.name === 'pageup' || event.name === 'pagedown') {
                const step = event.name === 'pageup' || event.name === 'pagedown' ? room : 1;
                page.scroll = Math.max(0, page.scroll + (event.name === 'up' || event.name === 'pageup' ? -step : step));
            } else if (event.name === 'home') page.scroll = 0;
            else if (event.name === 'end') {
                page.scroll = Number.MAX_SAFE_INTEGER;
            } else if (event.name === 'enter') {
                if (page.kind === 'tools') {
                    const tool = toolsOf(snapshot)[page.focus];
                    if (tool) openPage({ kind: 'tool', scroll: 0, name: tool.name, ...(tool.revision ? { revision: tool.revision } : {}) });
                    return;
                }
                if (page.kind === 'chats') {
                    const chat = snapshot.chats.recent[page.focus];
                    if (chat) void openChat({ kind: 'existing', name: chat.name });
                    return;
                }
                if (page.kind === 'actions') {
                    const row = page.view?.rows[page.focus];
                    if (row?.action) openActionRecord(row.action.path);
                    else if (row) openPage(actionsPage({ ...(row.agent ?? page.agent ? { agent: row.agent ?? page.agent } : {}), ...(row.task ?? page.task ? { task: row.task ?? page.task } : {}), ...(row.batch ? { batch: row.batch } : {}) }, page));
                    return;
                }
                if (page.kind === 'history') {
                    const sha = keys[page.focus];
                    if (sha) openInspected<Extract<DashboardPage, { kind: 'commit' }>>({ kind: 'commit', scroll: 0, sha }, 'history-commit', { sha }, (target, value) => (target.detail = value as CommitDetailView));
                    return;
                }
                if (page.kind === 'decisions') {
                    const name = pageItemKeys(page, context)[page.focus];
                    if (!name) return;
                    void outside(async () => {
                        const items = await source.inspect('decisions-list') as Decision[];
                        const item = items.find(value => value.name === name);
                        if (!item) return;
                        terminal.write(`${item.name}\n${item.summary}\n\n${item.context}\n\n${item.options.map(value => value.key + ': ' + value.label + ' — ' + value.detail).join('\n')}\n`);
                        const operation = await selectOne(terminal, { frame:{title:'Decision',step:item.name}, question:'Action', choices:[{value:'answer',label:'Answer or revise'},{value:'comment',label:'Comment'},{value:'defer',label:'Defer'},{value:'revoke',label:'Revoke'},{value:'archive',label:'Archive'},{value:'reopen',label:'Reopen'}] });
                        if (operation === CANCELLED) return;
                        const input: DecisionMutation = {name:item.name,revision:item.revision,kind:operation as DecisionMutation['kind']};
                        if (operation === 'answer' || operation === 'comment') {
                            const value = await composeText(terminal,{frame:{title:'Decision',step:item.name},question:operation==='answer'?'Option keys (comma-separated) or custom answer':'Comment',required:true});
                            if (value === CANCELLED) return;
                            if (operation==='comment') Object.assign(input,{comment:value});
                            else {
                                const keys=value.split(',').map(key=>key.trim());
                                Object.assign(input,keys.every(key=>item.options.some(option=>option.key===key))?{choices:keys}:{answer:value});
                                const future=await selectOne(terminal,{frame:{title:'Decision'},question:'Apply in the future?',choices:[{value:'yes',label:'Yes'},{value:'no',label:'Only this time'}]});
                                if(future===CANCELLED)return;
                                Object.assign(input,{future:future==='yes'});
                            }
                        }
                        await source.inspect('decisions-mutate',input);
                        notify('Decision updated.');
                    });
                    return;
                }
                if (page.kind === 'files') {
                    const entry = page.view?.entries[page.focus];
                    if (!entry || entry.type === 'link-outside') return;
                    if (entry.type === 'directory') openInspected<Extract<DashboardPage, { kind: 'files' }>>({ kind: 'files', scroll: 0, focus: 0, path: entry.path }, 'files-list', { path: entry.path }, (target, value) => (target.view = value as FolderView));
                    // Books open in the shared Book core, read-only here.
                    else if (entry.kind === 'book') void openBook({ path: entry.path }, { readOnly: true });
                    else openInspected<Extract<DashboardPage, { kind: 'file' }>>({ kind: 'file', scroll: 0, path: entry.path }, 'file-read', { path: entry.path }, (target, value) => (target.view = value as FileView));
                    return;
                }
                if (page.kind === 'wallet') {
                    const item = snapshot.wallet?.state === 'ready' ? walletItems(snapshot.wallet)[page.focus] : undefined;
                    if (item?.kind === 'request' && item.problem === 'code') void walletCode(item);
                    else if (item?.kind === 'request' && item.problem === 'field') void walletFields(item);
                    else if (item?.kind === 'request') void walletLogin({ origin: item.origin, action: item.id });
                    else if (item?.kind === 'record' && item.testAwaits === 'code') void walletTestCode(item);
                    else if (item?.kind === 'record') void walletLogin({ origin: item.origin, label: item.account, id: item.id });
                    return;
                }
                if (page.kind === 'usage') {
                    // Narrowing to the focused row combines with the current filter and moves on to the next breakdown.
                    const row = usagePageData(snapshot, page)?.rows[page.focus];
                    if (!row?.filter) return;
                    page.filter = { ...page.filter, ...row.filter };
                    // Every grouping is also a filter field: the next breakdown is one not narrowed already (work of
                    // one task is rarely in a chat and the other way round).
                    const narrowed = (grouping: UsagePageGrouping): boolean => grouping in page.filter || (grouping === 'chat' && Boolean(page.filter.task)) || (grouping === 'task' && Boolean(page.filter.chat));
                    page.grouping = [...USAGE_PAGE_GROUPINGS.slice(USAGE_PAGE_GROUPINGS.indexOf(page.grouping) + 1), ...USAGE_PAGE_GROUPINGS].find((grouping) => !narrowed(grouping)) ?? page.grouping;
                    Object.assign(page, { focus: 0, selected: undefined, scroll: 0 });
                    lastUsageView.grouping = page.grouping;
                    lastUsageView.filter = page.filter;
                    loadUsage(page);
                    draw();
                    return;
                }
                if (page.kind === 'agents' || page.kind === 'tasks' || page.kind === 'harnesses') page.detail = !page.detail;
            }
            draw();
            return;
        }
        if (event.type !== 'text') return;
        const text = event.text;
        const key = text.toLowerCase();
        switch (page.kind) {
            case 'system': {
                if (lifecycleKey(key)) return;
                if (!snapshot.update && (key === 'k' || key === 'l') && snapshot.keepAwake) {
                    keepAwakeKey(key === 'k' ? 'mode' : 'lid');
                    return;
                }
                // The engine's shared update policy operation (its own scoped commit), as the browser and the App use it.
                const update = snapshot.update;
                if (!update) return;
                if (key === 'a') {
                    const enabled = !update.policy.isAutoUpdateEnabled;
                    notify(`Turning automatic engine updates ${enabled ? 'on' : 'off'}…`);
                    void source
                        .action('update-policy', { isAutoUpdateEnabled: enabled })
                        .then(() => notify(`Automatic engine updates are ${enabled ? 'on' : 'off'} (saved in ptbk.json and committed).`))
                        .catch((error: unknown) => notify(`Failed: ${errorMessage(error)}`));
                } else if (key === 'k' && snapshot.keepAwake) {
                    keepAwakeKey('mode');
                } else if (key === 'l' && snapshot.keepAwake && snapshot.keepAwake.lid.capability !== 'unavailable') {
                    keepAwakeKey('lid');
                } else if (key === 'c') {
                    notify('Looking up engine releases…');
                    void source
                        .action('update-check')
                        .then((value) => {
                            const view = value as unknown as NonNullable<ServiceSnapshot['update']>;
                            notify(view.available ? `ptbk ${view.available} is available. ${view.reason}` : view.reason);
                        })
                        .catch((error: unknown) => notify(`Failed: ${errorMessage(error)}`));
                } else if (key === 'i' && update.isSupported && update.available) {
                    notify('Requesting a one-time engine update…');
                    void source
                        .action('update-install')
                        .then(({ outcome }) => notify(outcome))
                        .catch((error: unknown) => notify(`Failed: ${errorMessage(error)}`));
                } else if (key === 'n' && update.canPrioritize && update.target) {
                    notify(`Prioritizing the update to ptbk ${update.target}…`);
                    void runAction('update-prioritize', { version: update.target });
                }
                return;
            }
            case 'harnesses':
                if (key === 's') void runAction('skip-wait');
                else if (key === 't') openPage({ kind: 'tools', scroll: 0, focus: 0 });
                else if (key === 'e') {
                    Object.assign(page, { ended: !page.ended, focus: 0, selected: undefined, detail: false, scroll: 0 });
                    draw();
                } else if (key === 'n' && page.detail) void beginSessionEntry(page.selected);
                return;
            case 'health':
                healthKey(page, key);
                return;
            case 'wallet':
                walletKey(page, key);
                return;
            case 'usage':
                // Viewer-local presentation choices, remembered for the next visit in this dashboard.
                if (key === 'g') page.grouping = USAGE_PAGE_GROUPINGS[(USAGE_PAGE_GROUPINGS.indexOf(page.grouping) + 1) % USAGE_PAGE_GROUPINGS.length]!;
                else if (key === 'i' && (['agent', 'task', 'chat'].includes(page.grouping) || page.filter.agent || page.filter.task || page.filter.chat)) page.inclusive = !page.inclusive;
                else if (key === 'x' && Object.keys(page.filter).length) page.filter = {};
                else return;
                lastUsageView.grouping = page.grouping;
                lastUsageView.inclusive = page.inclusive;
                lastUsageView.filter = page.filter;
                Object.assign(page, { focus: 0, selected: undefined, scroll: 0 });
                loadUsage(page);
                draw();
                return;
            case 'app':
                if (key === 'l' && snapshot.app && !snapshot.app.hostname && !['disabled', 'connecting', 'offline'].includes(snapshot.app.state)) void linkApp();
                if (key === 'u' && snapshot.app?.hostname && snapshot.app.state !== 'offline') confirmThen(
                    'Remove this engine’s pairing and close remote access through the relay?',
                    async () => void (await runAction('app-unpair')),
                    ['The account can still list this engine.'],
                );
                return;
            case 'sync':
                if (key === 'g') {
                    notify('Synchronizing…');
                    void runAction('sync-now');
                }
                return;
            case 'commit': {
                // Verified provenance links only (a name that no longer resolves stays historical).
                const task = page.detail?.links.tasks.find((item) => item.path);
                const chat = page.detail?.links.chats.find((item) => item.exists);
                if (key === 'e' && task?.path) void openBook({ path: task.path });
                else if (key === 'c' && chat) void (chat.name === 'Report' ? openBook({ path: 'report.book' }, { readOnly: true }) : openChat({ kind: 'existing', name: chat.name }));
                return;
            }
            case 'actions': {
                const top = page.agent === undefined && page.task === undefined && page.batch === undefined;
                // Viewer-local presentation choices, remembered for the next visit in this dashboard; a changed view
                // has different rows, while the same rows keep their selection.
                if (key === 'g' && top) Object.assign(page, { grouping: nextActionChoice(ACTION_GROUPINGS, page.grouping), focus: 0, selected: undefined, scroll: 0, view: undefined });
                else if (key === 's') page.sort = nextActionChoice(ACTION_SORTS, page.sort);
                else if (key === 'a' && top) page.showAll = !page.showAll;
                else if (key === 'f') page.outcome = nextActionOutcome(page.outcome);
                else if (key === 'x' && page.outcome) page.outcome = undefined;
                else return;
                Object.assign(lastActionView, { grouping: top ? page.grouping : lastActionView.grouping, sort: page.sort, showAll: top ? page.showAll : lastActionView.showAll, outcome: page.outcome });
                loadActionView(page);
                draw();
                return;
            }
            case 'action': {
                // Verified links of the record (its task Book, its evidence in Files, its session); viewing never retries the action.
                const evidence = page.links?.evidence;
                const harness = page.links?.harness;
                if (key === 'h' && harness) openPage({ kind: 'harnesses', scroll: 0, focus: 0, selected: harness, detail: true, ended: Boolean(snapshot.harnessSessions?.ended.some((session) => session.handle === harness)) });
                else if (key === 'e' && page.links?.task) void openBook({ path: page.links.task });
                else if (key === 't' && evidence) openInspected<Extract<DashboardPage, { kind: 'files' }>>({ kind: 'files', scroll: 0, focus: 0, path: evidence }, 'files-list', { path: evidence }, (target, value) => (target.view = value as FolderView));
                return;
            }
            case 'decisions':
                if (key === 'h') { page.history = !page.history; page.focus = 0; page.scroll = 0; draw(); }
                return;
            case 'chats':
                if (key === 'n') void startNewChat();
                else if (key === 'a') openWaiting();
                return;
            case 'agents': {
                const agent = teamOrder(snapshot, page.sort, inventory)[page.focus];
                if (key === 'm' || key === 'p') void openBook({ reference: key === 'm' ? '@Manual' : '@Specs' }, { readOnly: true });
                else if (key === 'c' && agent) void chatWith(agent.name);
                else if (key === 'e' && agent) void openBook({ reference: formatAgentReference(agent.name) });
                else if (key === 's') page.sort = TEAM_SORT_FIELDS[(TEAM_SORT_FIELDS.indexOf(page.sort) + 1) % TEAM_SORT_FIELDS.length]!;
                draw();
                return;
            }
            case 'tasks': {
                const task = taskOrder(context, page)[page.focus];
                // Filters cycle through the values present in the complete inventory, then back to every task.
                const choices = taskFilterChoices(context.inventory ?? []);
                const cycle = <T extends string>(values: readonly T[], current: T | undefined): T | undefined => values[current === undefined ? 0 : values.indexOf(current) + 1];
                if (key === 's') page.sort = TASK_SORT_FIELDS[(TASK_SORT_FIELDS.indexOf(page.sort) + 1) % TASK_SORT_FIELDS.length]!;
                else if (key === 'd') page.descending = !page.descending;
                else if (key === 'f') {
                    void findTasks(page);
                    return;
                } else if (key === 'r') page.filter = { ...page.filter, readiness: cycle(choices.readiness, page.filter.readiness) };
                else if (key === 'g') page.filter = { ...page.filter, agent: cycle(choices.agents, page.filter.agent) };
                else if (key === 'k') page.filter = { ...page.filter, kind: cycle(choices.kinds, page.filter.kind) };
                else if (key === 'p') page.filter = { ...page.filter, purpose: cycle(choices.purposes, page.filter.purpose) };
                else if (key === 'w') page.showSupporting = !page.showSupporting;
                else if (key === 'x') page.filter = {};
                else if (key === 't') void chatWith('Tasker');
                else if (key === 'b' && task && context.taskBrowserHandoffs) void takeTaskTab(task.ref);
                // Only a task with a project source has a Book to edit (an engine-owned task has none).
                else if (key === 'e' && task?.source) void openBook({ path: task.source });
                else if (key === 'o' && task?.source && task.kind !== 'engine' && traceBasenameOf(task.source)) {
                    openPage(actionsPage({ task: traceBasenameOf(task.source)! }, { grouping: 'task', sort: lastActionView.sort, showAll: lastActionView.showAll }));
                    return;
                }
                else if (key === 'l' && task?.waitingFor?.kind === 'wallet') {
                    const { requestId } = task.waitingFor;
                    const focus = snapshot.wallet?.pending.findIndex(({ id }) => id === requestId) ?? -1;
                    if (focus < 0) notify('That Wallet request no longer waits for input.');
                    else openPage({ kind: 'wallet', selected: requestId, focus, scroll: 0 });
                    return;
                }
                // One question, one answer: the task's pending question opens in its chat.
                else if (key === 'a' && task?.waitingChat) {
                    void openChat({ kind: 'existing', name: task.waitingChat });
                    return;
                }
                draw();
                return;
            }
            case 'local-models': {
                const runtimes = runtimeItems(snapshot);
                const focused = runtimes[page.focus];
                const runtimeAction = async (action: string, model?: string, acknowledged?: boolean): Promise<void> => {
                    try {
                        const result = (await source.localModels({ action: 'runtime', runtime: focused!.name, runtimeAction: action, ...(model ? { model } : {}), ...(acknowledged ? { acknowledged: true } : {}), via: 'dashboard' })) as { job?: { label: string }; outcome?: { summary: string } };
                        notify(result.job ? `Started: ${result.job.label} (progress on this page)` : (result.outcome?.summary ?? 'Done.'));
                    } catch (error) {
                        notify(`Not started: ${errorMessage(error)}`);
                    }
                };
                if (key === 'a') {
                    void (async () => {
                        const choices = await outside(async () => await addLocalModelsForm(terminal, async (selection) => (await source.localModels({ action: 'discover', choices: selection, via: 'dashboard' })) as LocalDiscoveryView));
                        if (!choices) return;
                        try {
                            await source.localModels({ action: 'setup', choices, via: 'dashboard' });
                            notify('Started: Add local models (progress on this page; hosted work continues meanwhile).');
                        } catch (error) {
                            notify(`Not started: ${errorMessage(error)}`);
                        }
                    })();
                } else if (key === 'c') void source.localModels({ action: 'cancel', via: 'dashboard' }).then(() => notify('Cancelling the local models operation…'), (error: unknown) => notify(`Not cancelled: ${errorMessage(error)}`));
                else if (!focused && ['d', 'l', 'u', 'x', 's', 't', 'r'].includes(key)) notify('No local model runtime yet: press A to add local models.');
                else if (focused && (key === 'd' || key === 'l' || key === 'u' || key === 'x')) {
                    const action = key === 'd' ? 'download' : key === 'l' ? 'load' : key === 'u' ? 'unload' : 'remove-model';
                    void (async () => {
                        const model = await outside(async () => await chooseRuntimeModel(terminal, focused, action, { allowNew: action === 'download' }));
                        if (!model) return;
                        if (action === 'remove-model') confirmThen(`Delete the weights of ${model} from ${focused.variantLabel} on the engine host? Every project and application on that computer loses it (refused while Promptbook work uses it).`, async () => await runtimeAction(action, model, true));
                        else await runtimeAction(action, model);
                    })();
                } else if (focused && key === 's') void runtimeAction('start');
                else if (focused && (key === 't' || key === 'r')) confirmThen(`${key === 't' ? 'Stop' : 'Restart'} ${focused.variantLabel} on the engine host? Other projects on that computer lose it meanwhile (refused while Promptbook work uses it; a service Promptbook did not start is not stopped).`, async () => await runtimeAction(key === 't' ? 'stop' : 'restart'));
                draw();
                return;
            }
            case 'tools':
            case 'tool': {
                const items = toolsOf(snapshot);
                const focused = page.kind === 'tool' ? items.find((item) => item.name === page.name && item.revision === page.revision) : items[page.focus];
                // A retained revision is current-work-only runtime state, not a saved tool: management targets the saved one.
                if (focused?.retained && (text === ' ' || text === '[' || text === ']' || key === 'm' || key === 'd')) {
                    notify(`This is the old configuration "${focused.name}" that ${focused.owner ? `"${focused.owner}"` : 'current work'} keeps until it finishes; it is not saved in ptbk.json and cannot be managed.`);
                    draw();
                    return;
                }
                if (key === 'r' && page.kind === 'tool' && focused?.type === 'HARNESS' && !focused.retained) loadHarnessUsage(page, true);
                else if (text === ' ' && focused) void runTool({ operation: { kind: focused.isEnabled ? 'disable' : 'enable', name: focused.name } });
                else if (page.kind === 'tools' && (text === '[' || text === ']') && focused) {
                    const neighbour = items[page.focus + (text === '[' ? -1 : 1)];
                    if (!neighbour || neighbour.retained) notify('It is already at that end of the list.');
                    else {
                        void runTool({ operation: { kind: 'move', name: focused.name, ...(text === '[' ? { before: neighbour.name } : { after: neighbour.name }) } });
                    }
                } else if (key === 'n' && page.kind === 'tools') void openForm(() => addToolForm(terminal));
                else if (key === 'l') openPage({ kind: 'local-models', scroll: 0, focus: 0 });
                else if (key === 'm' && focused) void openForm(() => modifyToolForm(terminal, focused));
                else if (key === 'd' && focused) confirmThen(`Permanently remove the configuration of "${focused.name}"? (Disable keeps it; profiles, native logins and .env history are never deleted.)`, () => runTool({ operation: { kind: 'remove', name: focused.name } }));
                else if (text === '6' && focused) {
                    if (focused.type !== 'BROWSER') notify('Tab control applies to browser tools.');
                    else void chooseTab(focused.name);
                } else if (page.kind === 'tool' && focused?.type === 'BROWSER' && (key === 'h' || key === 'e' || key === 'v') && browserControl(focused.name)) {
                    const control = browserControl(focused.name)!;
                    if (key === 'e') confirmThen('End your use of the controlled tab without handing it back? The tab closes and no agent takes it over.', async () => await tabLifecycle(control, 'end'));
                    else void tabLifecycle(control, key === 'h' ? 'handback' : 'reopen');
                } else if (['1', '2', '3', '4', '5'].includes(text) && focused) {
                    if (focused.type === 'COMPUTER_CONTROL') {
                        const action = text === '1' ? 'computer-permissions' : text === '2' ? 'computer-pause' : text === '3' ? 'computer-resume' : text === '4' ? 'computer-stop' : 'computer-status';
                        void runAction(action);
                    } else if (focused.type !== 'BROWSER') notify('Browser recovery applies to browser tools.');
                    else if (text === '3' || text === '4') {
                        // Restart and kill act on the profile's shared process: every connected engine is affected.
                        const browser = (snapshot.browsers ?? []).find((item) => item.name === focused.name);
                        const others = (browser?.connections ?? []).filter((connection) => !connection.self).map((connection) => connection.project);
                        const scope = others.length ? ` It also affects ${others.length} other connected project(s): ${others.join(', ')}.` : '';
                        confirmThen(text === '3' ? `Restart the browser "${focused.name}" (its profile and sessions are kept; open task tabs end)?${scope}` : `Kill the browser "${focused.name}" (its profile is kept; the next use starts it again)?${scope}`, async () => void (await runAction(text === '3' ? 'browser-restart' : 'browser-kill', { name: focused.name })));
                    } else void runAction(text === '1' ? 'browser-recheck' : text === '2' ? 'browser-retry' : 'browser-test-tab', { name: focused.name });
                }
                draw();
                return;
            }
            default:
                return;
        }
    };

    /** Keys of a modal step. */
    const overlayKey = (step: Overlay, event: KeyEvent): void => {
        if (step.kind === 'tool-in-use') {
            if (event.type === 'key' && event.name === 'escape') {
                overlay = undefined;
                notify('Nothing changed.');
            } else if (event.type === 'text' && event.text === '1') {
                overlay = undefined;
                const forced = { ...step.request, acknowledgements: { ...step.request.acknowledgements, force: true } };
                if (step.lastOfType) confirmThen(`${step.lastOfType} Continue?`, () => runTool({ ...forced, acknowledgements: { ...forced.acknowledgements, confirmLastOfType: true } }));
                else void runTool(forced);
            } else if (event.type === 'text' && event.text === '2') {
                overlay = undefined;
                confirmThen('Force-stop the whole engine now? Owned work is interrupted (recoverable). The tool change is not applied: repeat it after the engine has stopped.', async () => void (await runAction('force-stop')));
            }
            draw();
            return;
        }
        if (step.kind === 'session-entry') {
            sessionEntryKey(step, event);
            return;
        }
        if (step.kind === 'confirm') {
            if (event.type === 'text' && event.text.toLowerCase() === 'y') {
                overlay = undefined;
                void step.run();
            } else if ((event.type === 'text' && event.text.toLowerCase() === 'n') || (event.type === 'key' && event.name === 'escape')) {
                overlay = undefined;
                notify('Nothing changed.');
                if (step.cancel) void step.cancel();
            }
            draw();
            return;
        }
        // The new-chat picker: typing narrows the full agent list; Backspace edits and Esc clears the filter first.
        const picker = step;
        if (picker.stage === 'all') {
            const edit = (query: string): void => {
                picker.query = query;
                picker.focus = 0;
                draw();
            };
            if (event.type === 'text' || event.type === 'paste') return edit(`${picker.query ?? ''}${event.text.replace(/[\r\n\t]+/g, ' ')}`);
            if (event.type === 'key' && event.name === 'backspace') return edit((picker.query ?? '').slice(0, -1));
            if (event.type === 'key' && event.name === 'escape' && picker.query) return edit('');
        }
        if (event.type === 'key' && event.name === 'escape') {
            // Choose another agent → back to the two-choice entry; otherwise cancel.
            overlay = picker.stage === 'all' && picker.agents.some((agent) => agent.group === 'chatter') ? { ...picker, stage: 'entry', focus: 1, query: undefined } : undefined;
            draw();
            return;
        }
        const count = pickerChoices(picker).length;
        if (event.type === 'key' && event.name === 'up' && count) picker.focus = (picker.focus - 1 + count) % count;
        else if (event.type === 'key' && event.name === 'down' && count) picker.focus = (picker.focus + 1) % count;
        else if (event.type === 'key' && event.name === 'enter') {
            const choice = pickerChoices(picker)[picker.focus];
            if (choice?.agent) void openChat({ kind: 'new', agent: choice.agent });
            else if (choice?.others) overlay = { ...picker, stage: 'all', focus: 0, query: undefined };
        }
        draw();
    };

    /** Re-resolves a clicked list row by its identity before using the same operation as Enter. */
    const openPageItem = (page: DashboardPage, key: string): void => {
        if (!('focus' in page) || pages.at(-1) !== page || overlay) return;
        const index = pageItemKeys(page, pageContext()).indexOf(key);
        if (index < 0) return;
        const followsFocus = (page.kind === 'tasks' || page.kind === 'agents') && page.detail && key !== page.selected;
        page.focus = index;
        page.selected = key;
        if (followsFocus) {
            countKey();
            draw();
        } else onKey({ type: 'key', name: 'enter' });
    };

    /** Scrolls the text or the current list, without wrapping at the ends or opening a row. */
    const onPointer = (event: PointerInput): void => {
        if (event.action === 'press' || event.action === 'release') {
            pointer.click(event, viewIdentity());
            return;
        }
        pointer.cancel();
        const delta = event.action === 'wheel-up' ? -1 : 1;
        if (overlay?.kind === 'agents' || overlay?.kind === 'session-entry') {
            const count = (overlay.kind === 'agents' ? pickerChoices(overlay) : sessionEntryChoices(overlay)).length;
            if (overlay.focus + delta < 0 || overlay.focus + delta >= count) return;
        } else if (overlay || !pages.length) return;
        else {
            const page = pages.at(-1)!;
            if ('focus' in page && !(page.kind === 'harnesses' && page.detail)) {
                const count = pageItemKeys(page, pageContext()).length;
                if (count && (page.focus + delta < 0 || page.focus + delta >= count)) return;
            }
            if (page.kind === 'harnesses' && page.detail) {
                page.scroll = Math.max(0, page.scroll + delta);
                draw();
                return;
            }
        }
        onKey({ type: 'key', name: delta < 0 ? 'up' : 'down' });
    };

    /** Keys of the home screen: tiles, letter shortcuts to the same pages/operations, and leaving. */
    const homeKey = (event: KeyEvent): void => {
        if (event.type === 'key') {
            if (event.name === 'up' || event.name === 'down' || event.name === 'left' || event.name === 'right') {
                moveFocus(event.name);
                return;
            }
            if (event.name === 'escape') {
                if (reportPrefix) {
                    reportPrefix = false;
                    notify('');
                    return;
                }
                // Escape at the home screen closes only this viewer (an owning view stops its engine gracefully).
                if (source.owning) ownerQuit(false);
                else leave('left');
                return;
            }
            if (event.name === 'enter') openTile(focus);
            return;
        }
        if (event.type !== 'text') return;
        const key = event.text.toLowerCase();
        if (reportPrefix) {
            reportPrefix = false;
            reportKey(key);
            return;
        }
        if (lifecycleKey(key)) return;
        switch (key) {
            case 'q':
                if (source.owning) ownerQuit(false);
                else leave('left');
                return;
            case 'a':
                openWaiting();
                return;
            case 'n': {
                const waiting = waitingChatTargets(snapshot);
                focusRequest = waiting.length ? (focusRequest + 1) % waiting.length : 0;
                notify(waiting.length ? `A opens {${waiting[focusRequest]}}.` : 'No agent is waiting for you in a chat.');
                return;
            }
            case 'c':
                void startNewChat();
                return;
            case 'l':
                openTile('chats');
                return;
            case 'e':
                openTile('harnesses');
                return;
            case 'i':
                openTile('system');
                return;
            case 'h':
                openTile('health');
                return;
            case 't':
                openTile('tools');
                return;
            case 'w':
                openTile('wallet');
                return;
            case 'm':
                openTile('usage');
                return;
            case 'k':
                openTile('actions');
                return;
            case 'v':
                openTile('history');
                return;
            case 'd':
                openTile('files');
                return;
            case 'j':
                reportPrefix = true;
                notify('Report: D discuss this brief in a new chat · R refresh (Chatter writes a new one) · O open the full report · any other key cancels');
                return;
            case 'b': {
                // The browser detail is the nested tool page of the browser serving (or next serving) work.
                const browser = snapshot.browser?.name ?? toolsOf(snapshot).find((item) => item.type === 'BROWSER')?.name;
                openTile('tools');
                if (browser) openPage({ kind: 'tool', scroll: 0, name: browser });
                return;
            }
            case 'y':
                if (!snapshot.sync) notify('Automatic synchronization is off (isAutoSync false).');
                else openTile('sync');
                return;
            case 'g':
                if (!snapshot.sync) {
                    notify('Automatic synchronization is off (isAutoSync false).');
                    return;
                }
                notify('Synchronizing…');
                void runAction('sync-now');
                return;
            case 'o':
                plain = !plain;
                projectClient.suspend(plain);
                if (plain) {
                    pointer.clear();
                    keyboard.trackPointer(false);
                    title.stop();
                    screen.leave();
                    process.stdout.write(plainDifference(undefined, snapshot).map(plainLine).join(''));
                    process.stdout.write(plainLine('Plain presentation; press O for the Project Console.'));
                } else {
                    keyboard.trackPointer(terminal.pointer === true, { releases: true });
                    title.start();
                    screen.enter();
                    screen.invalidate();
                    draw();
                }
                return;
            default:
                return;
        }
    };

    const onKey = (event: KeyEvent): void => {
        if (nested) return;
        if (event.type === 'pointer') return onPointer(event);
        pointer.cancel();
        // Shortcuts typed faster than one read arrive as one text chunk: each character is its own key here (the
        // picker's filter takes typed text whole).
        if (event.type === 'text' && [...event.text].length > 1 && overlay?.kind !== 'agents') {
            for (const character of event.text) onKey({ type: 'text', text: character });
            return;
        }
        countKey();
        if (plain) {
            if (event.type === 'text' && event.text.toLowerCase() === 'o') homeKey(event);
            else if (event.type === 'key' && event.name === 'c' && event.ctrl) leave('left');
            return;
        }
        if (overlay) return overlayKey(overlay, event);
        if (event.type === 'key' && event.name === 'c' && event.ctrl) {
            if (source.owning) ownerQuit(true);
            else leave('left');
            return;
        }
        const page = pages[pages.length - 1];
        if (page) return pageKey(page, event);
        homeKey(event);
    };

    const keyboard = new KeyboardSession(onKey);
    const onResize = (): void => {
        pointer.clear();
        screen.invalidate();
        // A different geometry keeps the focused tile; it only rearranges the grid.
        draw();
    };
    screen.enter();
    keyboard.trackPointer(terminal.pointer === true, { releases: true });
    keyboard.start();
    if (initialView && homeTiles(snapshot).includes(initialView)) openTile(initialView);
    process.stdout.on('resize', onResize);
    // The ptbk title animates the current worker's visual and is reasserted while this viewer is open.
    const title = new TitleAnimation(terminal.title, (titleFrame) => dashboardTitle(snapshot, titleFrame, terminal.reducedMotion, Boolean(connectionLost), terminal.unicode), terminal.reducedMotion, projectClient.scheduler);
    title.start();
    projectClient.start();
    updateAttention();
    // Attention present on entry is new to this viewer, but settles as soon as the operator works here.
    const animation = projectClient.scheduler.subscribe((time) => {
        const unseen = [...attention.values()].some((item) => !item.seen);
        const working = snapshot.current?.agent.activity === 'working' || snapshot.agents.some((agent) => agent.activity === 'working');
        if (plain || nested) return;
        const visible = pages.at(-1);
        if (visible?.kind === 'tool' && Date.now() - (visible.usageRequestedAt ?? 0) >= 300_000) loadHarnessUsage(visible);
        if ((unseen && !pages.length && !overlay) || (working && !terminal.reducedMotion)) {
            frame = terminal.reducedMotion ? 0 : Math.floor(time / 700);
            draw();
        }
    });
    draw();
    void refreshInventory();

    void (async () => {
        let previous: ServiceSnapshot | undefined = snapshot;
        while (finished) {
            try {
                const next = await source.watch(snapshot.revision, watching.signal);
                connectionLost = undefined;
                if (plain) process.stdout.write(plainDifference(previous, next).map(plainLine).join(''));
                const toolPage = pages.at(-1);
                const oldTool = toolPage?.kind === 'tool' ? toolsOf(snapshot).find(item => item.name === toolPage.name && !item.retained) : undefined;
                const newTool = toolPage?.kind === 'tool' ? toolsOf(next).find(item => item.name === toolPage.name && !item.retained) : undefined;
                previous = next;
                snapshot = next;
                if (toolPage?.kind === 'tool' && oldTool?.type === 'HARNESS' &&
                    JSON.stringify([oldTool.fields, oldTool.state]) !== JSON.stringify([newTool?.fields, newTool?.state])) {
                    toolPage.usage = undefined;
                    toolPage.usageRequestedAt = 0;
                    loadHarnessUsage(toolPage);
                }
                if (focusRequest >= waitingChatTargets(snapshot).length) focusRequest = 0;
                if (!homeTiles(snapshot).includes(focus)) focus = 'harnesses';
                // A page of a domain that disappeared (autosync turned off) returns to the home screen.
                if (pages.some((page) => page.kind === 'sync') && !snapshot.sync) pages.length = 0;
                updateAttention();
                // A changed worker switches the title's visual at once.
                if (!plain) title.refresh();
                draw();
                if (pages.some((page) => page.kind === 'tasks' || page.kind === 'agents')) void refreshInventory();
                // A new commit rereads an open History page (its selection stays on the same commit).
                const history = pages.find((page): page is Extract<DashboardPage, { kind: 'history' }> => page.kind === 'history');
                if (history && snapshot.history?.last.sha && snapshot.history.last.sha !== historySeen) void loadHistory(history);
                // Arrivals reread the open External activity log levels (grouping, filter, order and selection stay).
                for (const page of pages) if (page.kind === 'actions' && snapshot.actions?.revision !== undefined && page.seen !== snapshot.actions.revision) loadActionView(page);
                if (['stopped', 'finished'].includes(snapshot.service.state)) {
                    // The engine ended (observed): show it briefly, never start a replacement.
                    await new Promise((resolve) => setTimeout(resolve, ENDED_VISIBLE_MS));
                    leave('ended');
                    return;
                }
            } catch (error) {
                if (watching.signal.aborted) return;
                connectionLost = errorMessage(error);
                if (!plain) title.refresh(true);
                draw();
                if (!source.owning) {
                    await new Promise((resolve) => setTimeout(resolve, ENDED_VISIBLE_MS));
                    leave('ended');
                    return;
                }
                await new Promise((resolve) => setTimeout(resolve, 1000));
            }
        }
    })();
    const reason = await done;
    finished = undefined;
    // The viewers end with this dashboard; their tabs stay with the user (no handoff) until returned or reopened.
    await browserHandoffs?.close();
    await Promise.all([...viewers.values()].map(async (entry) => await entry.relay.close('The terminal dashboard closed. The tab stays with you until you return it from a dashboard.')));
    process.stdout.write(`${style.muted(`Left the Project Console at ${formatShortTime(Date.now())}.`)}${source.owning ? '' : style.muted(reason === 'ended' ? ' The service is no longer running.' : ' The service keeps running; `ptbk stop` stops it.')}\n`);
    return reason;
}

/**
 * Plain continuous observation (raw/noninteractive): readable lines, conspicuous waiting-chat notices, no prompts.
 */
async function runPlainDashboard(terminal: TerminalProfile, source: DashboardSource): Promise<'left' | 'ended'> {
    let previous: ServiceSnapshot | undefined;
    let snapshot = await source.snapshot();
    let stop = false;
    const watching = new AbortController();
    const onSignal = (): void => {
        stop = true;
        watching.abort();
    };
    process.once('SIGINT', onSignal);
    try {
        for (;;) {
            terminal.write(plainDifference(previous, snapshot).map(plainLine).join(''));
            previous = snapshot;
            if (['stopped', 'finished'].includes(snapshot.service.state) && !source.owning) return 'ended';
            if (stop) return 'left';
            try {
                snapshot = await source.watch(snapshot.revision, watching.signal);
            } catch (error) {
                if (stop) return 'left';
                terminal.write(plainLine(`Connection lost: ${errorMessage(error)}`));
                return 'ended';
            }
        }
    } finally {
        process.off('SIGINT', onSignal);
    }
}
