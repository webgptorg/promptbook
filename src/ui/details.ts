import type { HarnessSessionRecord, HarnessSessionState } from '../harness/sessions.js';
import { formatShortTime } from '../common/time.js';
import { formatMiB } from '../engine/health.js';
import type { ReportView } from '../engine/report.js';
import type { BrowserDetailView, ExecutionContextView, ExecutionDetailView, HealthView, PauseReasonView, ServiceSnapshot, SyncView, ToolView, ToolsView } from '../engine/snapshot.js';
import type { Style } from './ansi.js';

/** Project integrations have a separate protected CLI. Import suggestions alone require no operator response.
 * @private terminal tools view
 */
export function integrationHint(snapshot: ServiceSnapshot): string | undefined {
    const info = snapshot.integrationAttention;
    if (info?.count) return `${info.count} integration request${info.count === 1 ? '' : 's'} · ptbk integration list`;
    if (info?.imports.length) return 'Import available from ' + info.imports.join(', ') + ' · ptbk integration list';
    return undefined;
}

/**
 * One lifecycle action offered for the current service state (terminal key, CLI command and API action).
 *
 * @private service controls view
 */
export type LifecycleActionView = { readonly key: string; readonly label: string; readonly command: string; readonly action: string; readonly confirm?: string };

/**
 * Whether the ordinary manual pause reason is active (engines that predate composed pause report only the state).
 *
 * @private service controls view
 */
export function hasManualPause(snapshot: ServiceSnapshot): boolean {
    const reasons = snapshot.service.pauseReasons;
    if (!reasons) return snapshot.service.state === 'pause' || snapshot.service.state === 'pausing';
    return reasons.some((reason) => reason.kind === 'manual');
}

/**
 * Health pause reasons of the snapshot (soft and hard).
 *
 * @private service controls view
 */
export function healthPauseReasons(snapshot: ServiceSnapshot): PauseReasonView[] {
    return (snapshot.service.pauseReasons ?? []).filter((reason) => reason.kind === 'health');
}

/**
 * One line per active pause reason with its owner and severity.
 *
 * @private service controls view
 */
export function pauseReasonLines(reasons: readonly PauseReasonView[]): string[] {
    return reasons.map((reason) => (reason.kind === 'manual' ? `Manual pause (System) — removed by Resume` : `Health ${reason.severity ?? ''} — ${reason.summary}${reason.severity === 'hard' ? ' (no override; clears when resolved)' : ' (resolves automatically, or override on Health)'}`));
}

/**
 * What the current service state means, including a pending intent, whether work is still settling and which pause
 * reasons hold it.
 *
 * @private service controls view
 */
export function lifecycleExplanation(snapshot: ServiceSnapshot): string {
    const { state, lifecycle } = snapshot.service;
    const running = (snapshot.active ?? (snapshot.current ? [snapshot.current] : [])).filter((item) => item.kind !== 'chat');
    const task = running.length === 1 ? `"${running[0]!.taskTitle}"` : running.length ? `${running.length} active tasks` : 'active work';
    const health = healthPauseReasons(snapshot);
    const byHealth = health.length ? `paused by Health (${health.map((reason) => `${reason.severity}: ${reason.summary}`).join('; ')})${hasManualPause(snapshot) ? ' and manually' : ''}` : '';
    switch (state) {
        case 'running':
            return running.length ? 'new tasks start when ready' : 'idle is normal; new tasks start when ready';
        case 'pausing':
            return health.length ? `${task} is settling at its nearest safe point and keeps its checkpoint; ${byHealth}` : `${task} is settling at its nearest safe point and keeps its checkpoint; no task continues until resumed; chats stay available`;
        case 'pause':
            return health.length ? `${byHealth}; resumes when every reason is cleared` : 'alive and controllable; no task runs, continues or starts; chats stay available';
        case 'stopping':
            if (lifecycle?.intent === 'force-stop') return 'force stop: owned work is being interrupted (recoverable)';
            if (lifecycle?.shutdown) return lifecycle.intent === 'restart' ? 'shutting down for a restart (one replacement starts next)' : 'shutting down';
            return `${task} finishes or checkpoints first, then the service ${lifecycle?.intent === 'restart' ? 'restarts (exactly one replacement)' : 'exits'}`;
        case 'stopped':
            return 'no engine is running (an observation, not a live state)';
        case 'finished':
            return 'the finite run ended';
    }
}

/**
 * Human description of the live service state with its pending intent (never a fifth `stopped` live state).
 *
 * @private service controls view
 */
export function lifecycleSummary(snapshot: ServiceSnapshot): string {
    return `${snapshot.service.state} — ${lifecycleExplanation(snapshot)}`;
}

/**
 * The lifecycle actions applicable in the current state, shared by the terminal panel, browser and one-shot hints.
 *
 * @private service controls view
 */
export function lifecycleActions(snapshot: ServiceSnapshot): LifecycleActionView[] {
    const { state, lifecycle, mode } = snapshot.service;
    if (state === 'stopped' || state === 'finished') return [{ key: '', label: 'start', command: 'ptbk start', action: '' }];
    const actions: LifecycleActionView[] = [];
    const restartable = lifecycle?.restartable ?? mode !== 'run';
    // Pause/Resume manage only the manual reason; a pause of Health alone can still get a manual reason added.
    const manual = hasManualPause(snapshot);
    if (state === 'running' || ((state === 'pause' || state === 'pausing') && !manual)) actions.push({ key: 'P', label: state === 'running' ? 'pause' : 'pause manually too', command: 'ptbk pause', action: 'pause' });
    if (state === 'pause' && manual) actions.push({ key: 'P', label: healthPauseReasons(snapshot).length ? 'remove manual pause' : 'resume', command: 'ptbk resume', action: 'resume' });
    if (state === 'pausing' && manual) actions.push({ key: 'U', label: 'cancel pause', command: 'ptbk resume', action: 'resume' });
    if (state === 'stopping' && lifecycle?.cancellable) {
        actions.push({ key: 'U', label: `cancel ${lifecycle.intent === 'restart' ? 'restart' : 'stop'}`, command: 'ptbk resume', action: 'resume' });
        actions.push({ key: 'P', label: 'pause instead', command: 'ptbk pause', action: 'pause', confirm: `Cancel the pending ${lifecycle.intent === 'restart' ? 'restart' : 'stop'} and pause instead?` });
    }
    if (state !== 'stopping' || (lifecycle?.intent === 'restart' && lifecycle.cancellable)) actions.push({ key: 'X', label: state === 'pausing' ? 'stop instead of pause' : 'stop (graceful)', command: 'ptbk stop', action: 'stop' });
    if (restartable && state !== 'stopping') actions.push({ key: 'R', label: 'restart', command: 'ptbk restart', action: 'restart', confirm: 'Restart the service? Active work finishes or checkpoints first; then exactly one replacement starts with the same configuration.' });
    if (lifecycle?.intent !== 'force-stop') actions.push({ key: 'F', label: 'force stop', command: 'ptbk stop --force', action: 'force-stop', confirm: 'Force stop now? Owned work is interrupted immediately (recoverable, never marked done).' });
    return actions;
}

/**
 * Human label of a model in one execution context.
 *
 * @private execution details view
 */
export function modelLabel(model: ExecutionContextView['model']): string {
    switch (model.status) {
        case 'reported':
            return `${model.value} (reported by the harness)`;
        case 'requested':
            return `${model.value} (requested; not yet confirmed by the harness)`;
        case 'automatic':
            return 'automatic — harness default, concrete model not reported';
        case 'unknown':
            return 'unknown — not reported';
    }
}

/**
 * Human label of a thinking level in one execution context, in the harness's own terminology.
 *
 * @private execution details view
 */
export function thinkingLabel(thinking: ExecutionContextView['thinkingLevel']): string {
    const term = thinking.term ? ` — ${thinking.term}` : '';
    switch (thinking.status) {
        case 'requested':
            return `${thinking.value}${term}`;
        case 'automatic':
            return `automatic (harness default, level not reported)${term}`;
        case 'not-applicable':
            return 'not applicable — this harness has no thinking-level setting';
        case 'unknown':
            return thinking.value ? `${thinking.value} (unverified)` : 'unknown — not reported';
    }
}

/**
 * Compact one-line configuration of the task's own execution context: agent, harness, model and thinking level.
 *
 * @private execution details view
 */
export function executionOneLine(execution: ExecutionDetailView): string {
    const own = execution.contexts.find((context) => context.role === 'task') ?? execution.contexts[0];
    if (!own) return `Agent ${execution.agent.name}`;
    const model = own.model.value ? `${own.model.value}${own.model.status === 'reported' ? '' : ` (${own.model.status})`}` : own.model.status === 'automatic' ? 'automatic model' : 'model unknown';
    const thinking = own.thinkingLevel.status === 'requested' ? `${own.thinkingLevel.term?.split(' (')[0] ?? 'thinking'} ${own.thinkingLevel.value}` : own.thinkingLevel.status === 'not-applicable' ? 'thinking n/a' : `thinking ${own.thinkingLevel.status}`;
    return `${execution.status === 'historical' ? 'Last run: ' : ''}Agent ${execution.agent.name} · Harness ${own.harness.name}${own.harness.version ? ` ${own.harness.version}` : ''}${own.harness.tool ? ` (tool ${own.harness.tool})` : ''} · Model ${model} · ${thinking}`;
}

/**
 * Plain label of an observed session state.
 *
 * @private harness sessions view
 */
export function sessionStateLabel(state: HarnessSessionState): string {
    switch (state) {
        case 'interrupt-requested':
            return 'interrupt requested';
        case 'interrupted':
            return 'interrupted (checkpointed)';
        case 'idle':
            return 'idle (ready)';
        default:
            return state;
    }
}

/**
 * What a session serves, in one phrase.
 *
 * @private harness sessions view
 */
export function sessionWorkLabel(session: Pick<HarnessSessionRecord, 'work'>): string {
    const { work } = session;
    if (work.kind === 'task') return `task "${work.task}"${work.occurrence ? ` (occurrence ${work.occurrence})` : ''}${work.workKind !== 'task' ? ` · ${work.workKind}` : ''}`;
    if (work.kind === 'chat') return `chat {${work.chat}}`;
    return `${work.purpose}${work.chat ? ` in {${work.chat}}` : ''}${work.task ? ` for "${work.task}"` : ''}`;
}

/**
 * One line of a session in a list.
 *
 * @private harness sessions view
 */
export function sessionRowLine(session: HarnessSessionRecord, style?: Style): string {
    const muted = style?.muted ?? ((text: string) => text);
    return `${session.agent} · ${sessionWorkLabel(session)} ${muted(`· ${sessionStateLabel(session.state)}${session.lease ? ` · ${session.lease.mode} control` : ''} · ${session.harnessName}${session.tool ? ` (${session.tool})` : ''}`)}`;
}

/**
 * Billing path a session's authentication means; unknown stays unknown.
 */
function billingLabel(session: HarnessSessionRecord): string {
    if (session.authentication === 'account') return `native account${session.account ? ` (${session.account})` : ''}, its plan pays`;
    if (session.authentication === 'api') return 'API key, billed through it';
    if (session.authentication === 'local') return 'credential-free local connection, no provider billing for local models';
    if (session.authentication === 'none') return 'no authentication';
    return 'unknown';
}

/**
 * The common selected-session detail shared by the Harnesses page and the raw status. It always exists, whatever the
 * adapter's native support; unknown values stay unknown rather than zero.
 *
 * @private harness sessions view
 */
export function sessionDetailLines(session: HarnessSessionRecord, style?: Style, receipts: readonly string[] = []): string[] {
    const muted = style?.muted ?? ((text: string) => text);
    const bold = style?.bold ?? ((text: string) => text);
    const at = (iso?: string): string => (iso ? formatShortTime(Date.parse(iso)) : 'unknown');
    const lines = [
        `${muted('Agent    ')} ${bold(session.agent)}`,
        `${muted('Serves   ')} ${sessionWorkLabel(session)}${session.work.kind === 'task' ? muted(` · ${session.work.source}`) : ''}`,
        `${muted('State    ')} ${sessionStateLabel(session.state)}${muted(` · observed ${at(session.observedAt)}`)}${session.endedAt ? muted(` · ended ${at(session.endedAt)}`) : ''}`,
        ...(session.detail ? [`${muted('Now      ')} ${session.detail}`] : []),
        ...(session.endReason ? [`${muted('Ended    ')} ${session.endReason}`] : []),
        `${muted('Tool     ')} ${session.tool ?? 'no named tool'} ${muted(`· ${session.harnessName}${session.harnessVersion ? ` ${session.harnessVersion}` : ''}`)}`,
        `${muted('Billing  ')} ${billingLabel(session)}`,
        ...(session.connection ? [`${muted('Local    ')} ${session.connection.model ?? 'model'} on ${session.connection.runtime}${muted(` · ${session.connection.endpoint}${session.connection.digest ? ` · ${session.connection.digest.slice(0, 12)}` : ''}${session.connection.quantization ? ` · ${session.connection.quantization}` : ''} · ${session.connection.locality === 'local' ? 'runs on the engine host' : `locality ${session.connection.locality ?? 'unknown'}`}`)}`] : []),
        `${muted('Model    ')} ${session.model ? `${session.model} ${muted('(reported)')}` : session.requestedModel ? `${session.requestedModel} ${muted('(requested)')}` : 'harness default'}${session.thinkingLevel ? muted(` · thinking ${session.thinkingLevel}`) : ''}`,
        `${muted('Turns    ')} ${session.turns}${session.lastOutcome ? muted(` · latest ${session.lastOutcome}`) : ''}${muted(` · opened ${at(session.openedAt)}`)}`,
        `${muted('Usage    ')} ${session.usage && Object.keys(session.usage).length ? `${Object.entries(session.usage).map(([field, value]) => `${field} ${value}`).join(' · ')} ${muted('(latest turn, as the provider reported it)')}` : 'unknown for the latest turn'}${session.costUsd !== undefined ? ` · $${session.costUsd.toFixed(4)}` : ''}`,
        `${muted('Control  ')} ${session.lease ? `${session.lease.mode} by ${session.lease.holder}${muted(` · since ${at(session.lease.acquiredAt)}`)}` : 'Promptbook (autonomous)'}`,
        ...(session.heldInputs?.length ? [`${muted('Held     ')} ${session.heldInputs.join('; ')}`] : []),
        ...(receipts.length ? ['', bold('Instructions'), ...receipts] : []),
        ...(session.providerIds.length ? [`${muted('Provider ')} ${session.providerIds.join(', ')}`] : [`${muted('Provider ')} no session identifier reported`]),
        ...(session.predecessor ? [`${muted('Replaces ')} ${session.predecessor.handle}: ${session.predecessor.reason}`] : []),
        ...(session.capabilities?.notes.length ? ['', bold('What this harness can do here'), ...session.capabilities.notes.map((note) => `- ${note}`)] : []),
        '',
        bold('Events'),
        ...(session.output.length ? session.output : [muted('No events observed yet.')]),
    ];
    return lines;
}

/**
 * Lines of the execution details on the Harnesses page (also the raw EXECUTION section).
 *
 * @private execution details view
 */
export function executionDetailLines(execution: ExecutionDetailView | undefined, style?: Style): string[] {
    const muted = style?.muted ?? ((text: string) => text);
    const bold = style?.bold ?? ((text: string) => text);
    if (!execution) return [muted('No execution yet in this service (nothing is running and no previous run is recorded).')];
    const lines: string[] = [];
    lines.push(
        execution.status === 'active'
            ? `${bold('Current execution')} ${muted(`· ${execution.task.kind} · phase ${execution.phase ?? 'unknown'}${execution.attempt ? ` · attempt ${execution.attempt}/${execution.attemptBudget ?? '?'}` : ''}`)}`
            : `${bold('Last finished execution (historical, not running now)')} ${muted(`· ${execution.outcome ?? ''}${execution.endedAt ? ` at ${formatShortTime(Date.parse(execution.endedAt))}` : ''}`)}`,
    );
    lines.push(`Task     ${execution.task.title}${muted(` (${execution.task.ref})`)}`);
    if (execution.task.source) lines.push(`Source   ${execution.task.source}${execution.task.trace ? muted(` · trace ${execution.task.trace}`) : ''}`);
    lines.push(`Agent    ${execution.agent.name}${execution.agent.source ? muted(` · ${execution.agent.source}`) : ''}`);
    for (const context of execution.contexts) {
        if (context.role === 'consultation') lines.push(bold(`Consultation · ${context.by ?? '?'} asks ${context.agent} (${context.state})`));
        lines.push(`${context.role === 'consultation' ? '  ' : ''}Harness  ${context.harness.name}${context.harness.version ? ` ${context.harness.version}` : ''}${muted(` (${context.harness.id})`)}`);
        if (context.harness.tool) lines.push(`${context.role === 'consultation' ? '  ' : ''}Tool     ${context.harness.tool}${muted(' · named instance that served it')}`);
        lines.push(`${context.role === 'consultation' ? '  ' : ''}Model    ${modelLabel(context.model)}${context.model.source ? muted(` · ${context.model.source}`) : ''}`);
        lines.push(`${context.role === 'consultation' ? '  ' : ''}Thinking ${thinkingLabel(context.thinkingLevel)}${context.thinkingLevel.source ? muted(` · ${context.thinkingLevel.source}`) : ''}`);
    }
    return lines;
}

/**
 * Lines of the browser details on a browser tool page (also the raw BROWSER section). Never includes profile contents.
 *
 * @private browser details view
 */
export function browserDetailLines(browser: BrowserDetailView | undefined, style?: Style, options: { readonly keys?: boolean } = {}): string[] {
    const muted = style?.muted ?? ((text: string) => text);
    const warn = style?.warning ?? ((text: string) => text);
    if (!browser) return [muted('Browser information is not available from this service.')];
    const lines = [
        `Tool     ${browser.name}${muted(` (${browser.variant}${browser.isEnabled ? '' : ', disabled'})`)}${browser.inUse ? ' · in use' : ''}${browser.retained ? warn(' · current work keeps its acquired configuration') : ''}`,
        `Profile  ${browser.sourceLabel}${muted(` (${browser.source})`)}`,
        `Path     ${browser.profilePath}`,
        `Mode     ${browser.mode.requested}${browser.mode.actual && browser.mode.actual !== browser.mode.requested ? ` (actually ${browser.mode.actual})` : ''}${browser.mode.note ? muted(` · ${browser.mode.note}`) : ''}`,
        `State    ${browser.state}${browser.pid ? muted(` · PID ${browser.pid}`) : ''}${browser.executable ? muted(` · ${browser.executable}`) : ''}`,
        `Owner    ${browser.ownership.state}${browser.ownership.holder ? ` — ${browser.ownership.holder}` : ''}`,
    ];
    if (browser.savedProfile) lines.push(muted(`Saved    ${browser.savedProfile}`));
    if (browser.pending) lines.push(warn(`Pending  ${browser.pending}`));
    if (browser.lastFailure) lines.push(warn(`Failure  ${formatShortTime(Date.parse(browser.lastFailure.at))} ${browser.lastFailure.summary}`), ...(browser.lastFailure.evidence ? [muted(`         ${browser.lastFailure.evidence}`)] : []));
    if (browser.recovery && (browser.recovery.state !== 'idle' || browser.recovery.attempts)) {
        lines.push(`Recovery ${browser.recovery.state}${browser.recovery.attempts ? ` · ${browser.recovery.attempts} attempt(s)` : ''}${browser.recovery.nextRetryAt ? ` · next retry ${formatShortTime(Date.parse(browser.recovery.nextRetryAt))}` : ''}${browser.recovery.blocker ? ` · ${browser.recovery.blocker}` : ''}`);
    }
    if (browser.lastAction) lines.push(`Action   ${browser.lastAction.action}: ${browser.lastAction.state} — ${browser.lastAction.outcome}`);
    if (browser.checkedAt) lines.push(muted(`Checked  ${formatShortTime(Date.parse(browser.checkedAt))}`));
    // The process belongs to the profile's pool: every connected engine (no master) is affected by restart/kill.
    if (browser.connections?.length) {
        lines.push(`Engines  ${browser.connections.length} connected to this profile's shared browser${browser.connections.length > 1 ? ' (restart and kill affect all of them)' : ''}`);
        for (const connection of browser.connections) lines.push(muted(`         ${connection.self ? 'this project' : connection.project}${connection.self ? '' : ` · since ${formatShortTime(Date.parse(connection.since))}`}`));
    }
    if (browser.tabs?.length) lines.push(`Tabs     ${browser.tabs.length} task tab(s): ${browser.tabs.map((tab) => `${tab.task}${tab.url ? ` (${tab.url})` : ''}`).join('; ')}`);
    if (options.keys) lines.push(muted('1 recheck diagnostics · 2 retry startup · 3 restart the browser · 4 kill the browser · 5 open a test GitHub tab'));
    return lines;
}

/**
 * Compact tool overview of one-shot snapshots: availability per type and the concrete resource wait.
 *
 * @private tools view
 */
export function toolsCompactLines(tools: ToolsView | undefined, style?: Style): string[] {
    const muted = style?.muted ?? ((text: string) => text);
    const warn = style?.warning ?? ((text: string) => text);
    const ok = style?.success ?? ((text: string) => text);
    if (!tools) return [muted('Tool information is not available from this service.')];
    const lines: string[] = [];
    for (const type of ['HARNESS', 'BROWSER', 'COMPUTER_CONTROL'] as const) {
        const items = tools.items.filter((item) => item.type === type && !item.retained);
        const usable = items.filter((item) => item.state === 'usable');
        const label = type === 'HARNESS' ? 'Harnesses' : type === 'COMPUTER_CONTROL' ? 'Desktop  ' : 'Browsers ';
        const names = items.map((item) => `${item.state === 'usable' ? ok(item.name) : item.state === 'disabled' ? muted(item.name) : warn(item.name)}${item.inUse ? '*' : ''}`).join(' ');
        lines.push(`${label} ${usable.length}/${items.length} usable${items.length ? `  ${names}` : muted('  none configured')}`);
    }
    for (const item of tools.items.filter((entry) => entry.retained)) lines.push(warn(`Draining ${item.name} (${item.type} ${item.variant}): old configuration, current work only${item.owner ? ` (${item.owner})` : ''}`));
    if (tools.waiting) lines.push(warn(`New work waits for tools: ${tools.waiting.reason}`), `  ${tools.waiting.action}`);
    for (const problem of tools.problems.slice(0, 2)) lines.push(warn(`Problem: ${problem}`));
    if (tools.items.some((item) => item.inUse)) lines.push(muted('* in use by current work'));
    return lines;
}

/**
 * One tool row of the inventory.
 *
 * @private tools view
 */
export function toolRow(item: ToolView, style?: Style): string {
    const muted = style?.muted ?? ((text: string) => text);
    const warn = style?.warning ?? ((text: string) => text);
    const ok = style?.success ?? ((text: string) => text);
    const state = item.state === 'usable' ? ok('usable') : item.state === 'disabled' ? muted('disabled') : item.state === 'unknown' ? muted('not inspected') : warn('unavailable');
    if (item.retained) return `    ${item.name} ${muted(`${item.type} ${item.variant}`)} · ${warn(`draining: old configuration, current work only${item.owner ? ` (${item.owner})` : ''}`)}`;
    return `${String(item.order).padStart(2)}. ${item.name} ${muted(`${item.type} ${item.variant}`)} · ${state}${item.inUse ? ' · in use' : ''}${item.overridden ? muted(' · overridden') : ''}`;
}

/**
 * Lines of one tool's detail view (canonical record, readiness, next action; never secret values).
 *
 * @private tools view
 */
export function toolDetailLines(item: ToolView, style?: Style): string[] {
    const muted = style?.muted ?? ((text: string) => text);
    const warn = style?.warning ?? ((text: string) => text);
    if (item.retained) {
        return [
            `${item.name} — ${item.variantLabel} ${muted(`(${item.type} ${item.variant}, retained revision ${item.revision ?? ''})`.replace(' )', ')'))}`,
            ...(item.description ? [muted(item.description)] : []),
            warn(`Draining — old configuration, current work only. ${item.summary}`),
            ...(item.owner ? [`Held by  ${item.owner}`] : []),
            muted('Not saved in ptbk.json: it is never selected by new work or counted as an available tool, and a saved tool of the same name is separate.'),
            ...Object.entries(item.fields).map(([key, value]) => `${key.padEnd(8)} ${value}`),
        ];
    }
    return [
        `${item.name} — ${item.variantLabel} ${muted(`(${item.type} ${item.variant}, position ${item.order})`)}`,
        ...(item.description ? [muted(item.description)] : []),
        `Enabled  ${item.isEnabled ? 'yes' : 'no (configuration and credentials are kept)'}`,
        `State    ${item.state} — ${item.summary}`,
        ...(item.nextAction && item.state !== 'usable' ? [warn(`Action   ${item.nextAction}`)] : []),
        ...(item.inUse ? ['In use   yes'] : []),
        ...Object.entries(item.fields).map(([key, value]) => `${key.padEnd(8)} ${value}`),
    ];
}

/**
 * Compact synchronization status (shown only while autosync is enabled).
 *
 * @private synchronization view
 */
export function syncCompactLines(sync: SyncView, style?: Style): string[] {
    const muted = style?.muted ?? ((text: string) => text);
    const warn = style?.warning ?? ((text: string) => text);
    const ok = style?.success ?? ((text: string) => text);
    const tone = sync.state === 'synchronized' ? ok : sync.state === 'never' ? muted : warn;
    const lines = [`${tone(sync.phase === 'idle' ? sync.state : sync.phase)}${sync.upstream ? muted(` · ${sync.branch} ↔ ${sync.upstream}`) : ''}${sync.incoming || sync.outgoing ? muted(` · ${sync.incoming ?? '?'} in / ${sync.outgoing ?? '?'} out`) : ''}`];
    if (sync.reason) lines.push(warn(sync.reason));
    if (sync.suspended) lines.push(muted(sync.suspended));
    if (sync.lastAttemptAt) lines.push(muted(`last attempt ${formatShortTime(Date.parse(sync.lastAttemptAt))}${sync.nextAttemptAt ? ` · next ${formatShortTime(Date.parse(sync.nextAttemptAt))}` : ''}`));
    return lines;
}

/**
 * Lines of the synchronization detail view.
 *
 * @private synchronization view
 */
export function syncDetailLines(sync: SyncView, style?: Style): string[] {
    const muted = style?.muted ?? ((text: string) => text);
    const time = (value?: string): string => (value ? formatShortTime(Date.parse(value)) : muted('unknown'));
    return [
        `Origin       ${sync.origin ?? muted('not configured')}`,
        `Branch       ${sync.branch ?? muted('unknown')}${sync.upstream ? ` ↔ ${sync.upstream}` : muted(' (no tracking destination)')}`,
        `State        ${sync.state} · phase ${sync.phase}`,
        `Incoming     ${sync.incoming ?? muted('unknown')} commit(s) · outgoing ${sync.outgoing ?? muted('unknown')} commit(s)`,
        `Last attempt ${time(sync.lastAttemptAt)} · integrated ${time(sync.lastIntegrationAt)} · published ${time(sync.lastPublicationAt)}`,
        ...(sync.reason ? [`Reason       ${sync.reason}`] : []),
        ...(sync.suspended ? [`Periodic     ${sync.suspended}`] : sync.nextAttemptAt ? [`Next attempt ${time(sync.nextAttemptAt)}`] : []),
        ...(sync.manual ? [`Manual       ${time(sync.manual.at)}: ${sync.manual.outcome}`] : []),
        muted('G synchronize now (one cycle of the shared coordinator; merges are visible, history is never rewritten)'),
    ];
}

/**
 * Compact one-line health summary (tile, raw status, one-shot snapshot).
 *
 * @private health view
 */
export function healthOneLine(health: HealthView): string {
    const parts = [
        `disk ${formatMiB(health.disk.freeMiB)} free`,
        `memory ${formatMiB(health.memory.availableMiB)} available`,
        health.cpu.state === 'unknown' ? 'CPU load unknown' : `CPU ${health.cpu.load1?.toFixed(1)}/${health.cpu.cores} cores`,
        `network ${health.network.state}`,
    ];
    return `${health.summary} · ${parts.join(' · ')}`;
}

/**
 * Lines of the Health page (also the raw HEALTH section): measurements, limits, incidents and their scheduling
 * impact. Never offers generic manual Pause/Resume (that belongs to System).
 *
 * @private health view
 */
export function healthDetailLines(health: HealthView, style?: Style): string[] {
    const muted = style?.muted ?? ((text: string) => text);
    const warn = style?.warning ?? ((text: string) => text);
    const fail = style?.error ?? ((text: string) => text);
    const time = (value?: string): string => (value ? formatShortTime(Date.parse(value)) : muted('never'));
    const stale = health.observedAt && Date.now() - Date.parse(health.observedAt) > health.intervalMs * 3;
    const lines = [
        `Status     ${health.status === 'ok' ? health.summary : health.status === 'hard' ? fail(health.summary) : warn(health.summary)}`,
        `Measured   ${time(health.observedAt)}${stale ? warn(' (stale)') : ''}${muted(` · every ${Math.round(health.intervalMs / 1000)} s, with or without viewers`)}`,
        `Limits     disk ${health.limits.disk ? formatMiB(health.limits.disk) : 'off'} · memory ${health.limits.memory ? formatMiB(health.limits.memory) : 'off'}${muted(` (${health.limits.source}; ptbk.json limit.disk/limit.memory, soft only)`)}`,
        `Disk       ${formatMiB(health.disk.freeMiB)} free${health.disk.totalMiB ? muted(` of ${formatMiB(health.disk.totalMiB)}`) : ''}${health.disk.error ? warn(` · ${health.disk.error}`) : ''}`,
        ...health.disk.paths.map((entry) => muted(`           ${entry.path}: ${formatMiB(entry.freeMiB)} free`)),
        `Memory     ${formatMiB(health.memory.availableMiB)} available for new work${muted(' (RAM + swap)')}`,
        `  RAM      ${formatMiB(health.memory.ramAvailableMiB)} available${health.memory.ramTotalMiB ? muted(` of ${formatMiB(health.memory.ramTotalMiB)}`) : ''}`,
        `  Swap     ${health.memory.swapTotalMiB === undefined ? muted('not measured') : `${formatMiB(health.memory.swapFreeMiB)} free${muted(` of ${formatMiB(health.memory.swapTotalMiB)}`)}`}`,
        ...(health.memory.note ? [muted(`           ${health.memory.note}`)] : []),
        `CPU        ${health.cpu.state === 'unknown' ? muted('load not reported on this platform') : `load ${health.cpu.load1?.toFixed(2)} / ${health.cpu.load5?.toFixed(2)} / ${health.cpu.load15?.toFixed(2)} on ${health.cpu.cores} cores${health.cpu.state === 'high' ? warn(' · high') : ''}`}`,
        `Network    ${health.network.state === 'unreachable' ? warn(health.network.state) : health.network.state}${health.network.target ? muted(` · ${health.network.target}`) : ''}${health.network.checkedAt ? muted(` · checked ${time(health.network.checkedAt)}`) : ''}${health.network.error && health.network.state !== 'reachable' ? muted(` · ${health.network.error}`) : ''}`,
        '',
    ];
    if (!health.incidents.length) lines.push(muted('No health incident; new background work is not limited by Health.'));
    for (const incident of health.incidents) {
        const tone = incident.severity === 'hard' ? fail : incident.severity === 'soft' ? warn : muted;
        const impact = incident.pauses ? 'pauses new background work' : incident.overriddenAt ? `overridden ${time(incident.overriddenAt)} — work continues below the limit` : 'observed only (no pause)';
        lines.push(`${tone(`${incident.severity.toUpperCase().padEnd(7)} ${incident.summary}`)}`, muted(`        since ${time(incident.openedAt)} · ${impact}${incident.severity === 'hard' ? ' · cannot be overridden' : ''}`));
        // What was done by itself, and only then what a person must do (the attention request).
        if (incident.remedy) lines.push(muted(`        automatic: ${incident.remedy}`));
        if (incident.needsAction) lines.push(warn(`        needs you: ${incident.needsAction}`));
    }
    if (health.lastAction) lines.push('', `Last action ${time(health.lastAction.at)} ${health.lastAction.action}: ${health.lastAction.outcome}`);
    return lines;
}

/**
 * The automatic recovery of the project brief in short phrases: a failed update with its cause (when `detailed`) and
 * the next automatic attempt, and a saved brief whose commit is still pending. Nobody needs to retry either.
 *
 * @private project brief view
 */
export function briefRecoveryParts(report: Pick<ReportView, 'recheck' | 'isCommitPending'>, detailed: boolean): string[] {
    const recheck = report.recheck;
    return [
        recheck ? `${detailed ? `the last update failed (${recheck.cause}); ` : 'update failed, '}automatic retry ${formatShortTime(Date.parse(recheck.nextAt))}` : '',
        report.isCommitPending ? (detailed ? 'saved, but its commit is pending (retried automatically)' : 'commit pending') : '',
    ].filter(Boolean);
}
