import type { ComposedSegment } from '../ui/composer.js';
import { userInfo } from 'node:os';
import { readFile } from 'node:fs/promises';
import { PtbkError, errorMessage } from '../common/errors.js';
import { parseSettingValue, SETTING_SPEC_BY_KEY } from '../project/config.js';
import type { Agenda, LocalModelsRequest } from '../engine/agenda.js';
import { RUNTIME_ACTIONS, type RuntimeAction } from '../inference/types.js';
import { HARNESS_VARIANTS, INFERENCE_RUNTIME_VARIANTS, type HarnessVariant, type InferenceRuntimeVariant } from '../tools/model.js';
import { formatBytes } from '../engine/health.js';
import { defaultChatAgent } from '../chats/service.js';
import type { ToolOperation, ToolOperationOutcome } from '../tools/operations.js';
import type { LoginField } from '../wallet/wallet.js';

/**
 * Runtime actions shared by every channel (CLI, terminal, browser, API): the engine's lifecycle operations, wait
 * skipping, coordinated project-browser recovery and the Health sub-engine's operations. `stop-now`/`cancel-stop`
 * remain as compatibility aliases.
 *
 * @private shared runtime controls
 */
export type ControlAction =
    | 'pause'
    | 'resume'
    | 'skip-wait'
    | 'stop'
    | 'force-stop'
    | 'restart'
    | 'stop-now'
    | 'cancel-stop'
    | 'computer-status'
    | 'computer-permissions'
    | 'computer-pause'
    | 'computer-resume'
    | 'computer-stop'
    | 'browser-recheck'
    | 'browser-retry'
    | 'browser-restart'
    | 'browser-kill'
    | 'browser-test-tab'
    | 'sync-now'
    | 'health-recheck'
    | 'health-override'
    | 'health-clean-cache'
    | 'health-swap'
    | 'session-entry'
    | 'session-acquire'
    | 'session-renew'
    | 'session-release'
    | 'task-status'
    | 'task-change'
    | 'task-notify';

/**
 * Every control action name (for request validation).
 *
 * @private shared runtime controls
 */
export const CONTROL_ACTIONS: ReadonlySet<string> = new Set<ControlAction>([
    'pause',
    'resume',
    'skip-wait',
    'stop',
    'force-stop',
    'restart',
    'stop-now',
    'cancel-stop',
    'computer-status',
    'computer-permissions',
    'computer-pause',
    'computer-resume',
    'computer-stop',
    'browser-recheck',
    'browser-retry',
    'browser-restart',
    'browser-kill',
    'browser-test-tab',
    'sync-now',
    'health-recheck',
    'health-override',
    'health-clean-cache',
    'health-swap',
    'session-entry',
    'session-acquire',
    'session-renew',
    'session-release',
    'task-status',
    'task-change',
    'task-notify',
]);

/**
 * Outcome of a control action as every client reports it (`data`: a preview or plan the client shows before the
 * confirmed operation).
 *
 * @private shared runtime controls
 */
export type ControlOutcome = { readonly action: string; readonly outcome: string; readonly applied: boolean; readonly completed?: boolean; readonly state?: string; readonly data?: unknown };

/**
 * Engine-owned browser recovery operations (the service owns the project browser).
 *
 * @private shared runtime controls
 */
export type BrowserControls = {
    readonly recheck: (name?: string) => Promise<ControlOutcome>;
    readonly retry: (name?: string) => Promise<ControlOutcome>;
    /** Restarts the shared profile process (every connected engine is affected). */
    readonly restart: (name?: string) => Promise<ControlOutcome>;
    /** Kills the Promptbook-started shared profile process (its data stays; every connected engine is affected). */
    readonly kill: (name?: string) => Promise<ControlOutcome>;
    /** Opens https://github.com/ in the actual browser to check that it works. */
    readonly testTab: (name?: string) => Promise<ControlOutcome>;
};

/**
 * Engine-owned desktop controls, shared by local owner clients and authenticated App access.
 *
 * @private shared runtime controls
 */
export type ComputerControls = {
    readonly status: () => Promise<Record<string, unknown>>;
    readonly requestPermissions: () => Promise<Record<string, unknown>>;
    readonly pause: () => Promise<Record<string, unknown>>;
    readonly resume: () => Promise<Record<string, unknown>>;
    readonly stop: () => Promise<Record<string, unknown>>;
};

/**
 * Applies one runtime control action and reports its actual outcome (accepted/pending versus completed).
 *
 * @private shared runtime controls
 */
export async function applyControlAction(agenda: Agenda, action: string, params: Readonly<Record<string, unknown>> = {}, browser?: BrowserControls, computer?: ComputerControls): Promise<ControlOutcome> {
    switch (action) {
        case 'computer-status':
        case 'computer-permissions':
        case 'computer-pause':
        case 'computer-resume':
        case 'computer-stop': {
            if (!computer) return { action, outcome: 'This process has no Computer Control.', applied: false };
            const data = action === 'computer-status' ? await computer.status()
                : action === 'computer-permissions' ? await computer.requestPermissions()
                : action === 'computer-pause' ? await computer.pause()
                : action === 'computer-resume' ? await computer.resume() : await computer.stop();
            return { action, outcome: action === 'computer-status' ? 'Computer Control status.' : action === 'computer-permissions' ? 'System permission setup requested.' : action === 'computer-pause' ? 'Computer Control paused, including agent observation.' : action === 'computer-resume' ? 'Computer Control resumed.' : 'Computer Control stopped across this desktop session.', applied: action !== 'computer-status', data };
        }
        case 'task-status':
            return { action, outcome: 'Task state.', applied: false, data: await agenda.taskStatus(String(params.query ?? '')) };
        case 'task-change': {
            const scope = params.scope === 'task' || params.scope === 'occurrence' || params.scope === 'future' ? params.scope : undefined;
            const operation = params.operation === 'accept' || params.operation === 'cancel' || params.operation === 'retire' || params.operation === 'reopen' ? params.operation : 'amend';
            const outcome = await agenda.taskControl({ task: String(params.task ?? ''), operation, instruction: String(params.instruction ?? ''), ...(typeof params.agent === 'string' && params.agent.trim() ? { agent: params.agent } : {}), ...(scope ? { scope } : {}), origin: { authority: 'operator', via: typeof params.via === 'string' ? params.via : 'client' } });
            return { action, outcome: outcome.delivery, applied: true, data: outcome };
        }
        case 'task-notify': {
            if (typeof params.chat !== 'string' || !params.chat) throw new PtbkError('A notification needs the chat to tell.', { kind: 'usage' });
            return { action, outcome: 'The chat is told when this work ends.', applied: true, data: await agenda.taskNotify({ task: String(params.task ?? ''), chat: params.chat, by: typeof params.by === 'string' ? params.by : 'Chatter' }) };
        }
        case 'session-entry':
            return { action, outcome: 'Session entry options.', applied: false, data: agenda.sessionEntry(String(params.handle ?? '')) };
        case 'session-acquire': {
            const taken = agenda.acquireSession(String(params.handle ?? ''), { holder: String(params.holder ?? 'a client'), mode: params.mode === 'shared' ? 'shared' : 'exclusive', ...(typeof params.clientPid === 'number' ? { clientPid: params.clientPid } : {}) });
            return taken.ok ? { action, outcome: 'Control taken: automatic input to this session waits.', applied: true, data: taken.client } : { action, outcome: taken.reason, applied: false };
        }
        case 'session-renew': {
            const held = agenda.renewSession(String(params.handle ?? ''), String(params.holder ?? ''), typeof params.clientPid === 'number' ? params.clientPid : undefined);
            return { action, outcome: held ? 'Control kept.' : 'Control of this session was lost.', applied: held };
        }
        case 'session-release': {
            const released = agenda.releaseSession(String(params.handle ?? ''), String(params.holder ?? ''), typeof params.detail === 'string' ? params.detail : undefined);
            return { action, outcome: released ? 'Control returned to Promptbook.' : 'This client held no control of the session.', applied: released };
        }
        case 'pause':
            return agenda.pause({ replaceStop: params.replaceStop === true, revision: typeof params.revision === 'number' ? params.revision : undefined });
        case 'resume':
            return agenda.resume();
        case 'skip-wait': {
            const result = agenda.skipWait();
            return { action, outcome: result.applied ? 'Wait skipped.' : (result.reason ?? 'Nothing to skip.'), applied: result.applied };
        }
        case 'stop':
            return agenda.requestStop({});
        case 'force-stop':
        case 'stop-now':
            return agenda.requestStop({ force: true });
        case 'restart':
            return agenda.requestStop({ restart: true });
        case 'cancel-stop':
            return agenda.cancelStop();
        case 'sync-now': {
            // One cycle of the shared coordinator (never a second scheduler, never enabling a disabled policy).
            const result = await agenda.synchronizeNow();
            return { action, outcome: result.message, applied: result.outcome !== 'disabled', completed: result.outcome === 'synchronized' };
        }
        case 'health-recheck':
            return { action, ...(await agenda.healthRecheck()) };
        case 'health-override':
            // Incident-scoped: only a soft health pause can be overridden (a hard one is refused).
            return { action, ...agenda.healthOverride(typeof params.incident === 'string' && params.incident ? params.incident : undefined) };
        case 'health-clean-cache': {
            // Destructive cleanup is two-phase: a preview first, then the confirmed operation recomputes what it removes.
            if (params.confirm !== true) {
                const preview = await agenda.healthCachePreview();
                if (!preview) return { action, outcome: 'This process has no Health sub-engine.', applied: false };
                return { action, outcome: `${preview.entries.filter((entry) => !entry.kept).length} cache entr${preview.entries.filter((entry) => !entry.kept).length === 1 ? 'y' : 'ies'} (${formatBytes(preview.removableBytes)}) can be removed from ${preview.path}/; confirm to clean.`, applied: false, data: preview };
            }
            return { action, ...(await agenda.healthCleanCache()) };
        }
        case 'health-swap': {
            if (params.apply !== true) {
                const plan = await agenda.healthSwapPlan();
                if (!plan) return { action, outcome: 'This process has no Health sub-engine.', applied: false };
                return { action, outcome: plan.proposal ? `${plan.note} Planned: ${plan.proposal.sizeMiB} MiB at ${plan.proposal.path} (${plan.proposal.privilege === 'missing' ? 'an administrator must run it' : `runs as ${plan.proposal.privilege}`}).` : plan.note, applied: false, data: plan };
            }
            return { action, ...(await agenda.healthApplySwap()) };
        }
        case 'browser-recheck':
        case 'browser-retry':
        case 'browser-restart':
        case 'browser-kill':
        case 'browser-test-tab': {
            if (!browser) return { action, outcome: 'This process does not own a project browser.', applied: false };
            const name = typeof params.name === 'string' && params.name ? params.name : undefined;
            if (action === 'browser-recheck') return await browser.recheck(name);
            if (action === 'browser-retry') return await browser.retry(name);
            if (action === 'browser-restart') return await browser.restart(name);
            if (action === 'browser-kill') return await browser.kill(name);
            return await browser.testTab(name);
        }
        default:
            throw new PtbkError(`Unknown control action "${action}".`, { kind: 'usage' });
    }
}

/**
 * Composed message segments of a request. Attachments name local files, which only the engine host's own trusted
 * control channel may submit: an HTTP client can never make the engine copy host files into the project.
 */
function requestSegments(params: Readonly<Record<string, unknown>>, trusted: boolean): ComposedSegment[] | undefined {
    if (!Array.isArray(params.segments)) return undefined;
    const segments: ComposedSegment[] = [];
    for (const raw of params.segments as unknown[]) {
        const segment = (raw ?? {}) as Record<string, unknown>;
        if (segment.type === 'text' && typeof segment.text === 'string') segments.push({ type: 'text', text: segment.text, ...(segment.pasted === true ? { pasted: true } : {}) });
        else if (segment.type === 'attachment' && (segment.kind === 'image' || segment.kind === 'file') && typeof segment.path === 'string' && typeof segment.name === 'string') {
            if (!trusted) throw new PtbkError('Attachments by local file path are accepted only from a terminal on the engine’s computer.', { kind: 'usage', effect: 'Nothing was saved.' });
            segments.push({ type: 'attachment', kind: segment.kind, path: segment.path, name: segment.name });
        } else throw new PtbkError('Invalid message segments.', { kind: 'usage', effect: 'Nothing was saved.' });
    }
    return segments;
}

/**
 * Chat operations shared by every channel (terminal, browser, API, CLI); writes go through the agenda's chat store.
 * `trusted` marks the engine host's local control channel (the only one allowed to attach local files).
 *
 * @private shared runtime controls
 */
export async function applyChatAction(agenda: Agenda, method: string, params: Readonly<Record<string, unknown>>, via: string, options: { readonly trusted?: boolean } = {}): Promise<unknown> {
    const text = (key: string): string => (typeof params[key] === 'string' ? (params[key] as string) : '');
    const segments = requestSegments(params, options.trusted === true);
    switch (method) {
        case 'chat-list':
            return await agenda.chatList();
        case 'chat-agents':
            return agenda.chatAgents();
        case 'chat-get':
            return await agenda.chatGet(text('name'));
        case 'chat-read':
            await agenda.chatRead(text('name'));
            return { read: true };
        case 'chat-seen': {
            // Only actually displayed calling messages are sent here; seeing never answers or resolves anything.
            const messages = Array.isArray(params.messages) ? params.messages.filter((message): message is number => typeof message === 'number') : [];
            return await agenda.chatSeen(text('name'), messages);
        }
        case 'chat-create': {
            // A new human chat without an explicit target goes to Chatter (diagnosed, never silently replaced).
            const agent = text('agent') || defaultChatAgent(agenda.chatAgents()).reference;
            const written = await agenda.chatCreate(agent, text('text'), { name: text('title') || undefined, requestKey: text('requestKey') || undefined, via, segments });
            return { name: written.chat.name, path: written.relativePath, commit: written.commit, persistence: written.persistence, messages: written.chat.messages.length };
        }
        case 'chat-open': {
            // A new chat view's Book without a message yet (voice set up before the first message); it shares the
            // view's request key with its first send, so both resolve to one chat. Nothing is dispatched.
            const agent = text('agent') || defaultChatAgent(agenda.chatAgents()).reference;
            return await agenda.chatOpen(agent, { ...(text('title') ? { title: text('title') } : {}), ...(text('requestKey') ? { requestKey: text('requestKey') } : {}) });
        }
        case 'chat-send': {
            const expected = typeof params.expected === 'number' ? params.expected : undefined;
            const written = await agenda.chatSend(text('name'), text('text'), { expected, via, segments, ...(options.trusted ? { decisionActor: {id:'os:'+userInfo().username,name:userInfo().username,via:'cli' as const} } : {}) });
            return { name: written.chat.name, path: written.relativePath, commit: written.commit, persistence: written.persistence, messages: written.chat.messages.length, status: written.chat.status };
        }
        default:
            throw new PtbkError(`Unknown chat action "${method}".`, { kind: 'usage' });
    }
}

/**
 * Validates raw setting changes from a channel and applies them (temporary unless saved).
 *
 * @private shared runtime controls
 */
export async function applySettings(agenda: Agenda, params: Readonly<Record<string, unknown>>): Promise<unknown> {
    const raw = (params.changes ?? {}) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new PtbkError('Settings changes must be an object.', { kind: 'usage' });
    const parsed: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw)) {
        const spec = SETTING_SPEC_BY_KEY.get(key);
        if (!spec) throw new PtbkError(`Unknown setting ${key}.`, { kind: 'usage' });
        const result = parseSettingValue(spec, value);
        if (!result.ok) throw new PtbkError(`Invalid value for ${key}: ${result.message}.`, { kind: 'usage' });
        parsed[key] = result.value;
    }
    return await agenda.updateSettings(parsed, params.save === true);
}

/**
 * Validates a tool-management request from any channel and applies it through the engine's shared operation (the
 * same implementation as a stopped project's CLI). A secret is write-only: it is never part of the reply.
 *
 * @private shared runtime controls
 */
export async function applyToolAction(agenda: Agenda, params: Readonly<Record<string, unknown>>, via: string, stopComputer?: () => Promise<unknown>): Promise<ToolOperationOutcome> {
    const operation = params.operation as ToolOperation | undefined;
    const kinds = ['add', 'add-together', 'modify', 'enable', 'disable', 'remove', 'move'];
    if (!operation || typeof operation !== 'object' || !kinds.includes(String((operation as { kind?: unknown }).kind))) throw new PtbkError(`A tool operation needs a kind (${kinds.join(', ')}).`, { kind: 'usage' });
    if (operation.kind === 'add-together') {
        if (!Array.isArray(operation.tools) || !operation.tools.length || operation.tools.some((tool) => !tool || typeof tool !== 'object') || typeof operation.summary !== 'string') throw new PtbkError('Adding tools together needs the tools and a summary.', { kind: 'usage' });
    } else if (operation.kind === 'add' ? !operation.tool || typeof operation.tool !== 'object' : typeof (operation as { name?: unknown }).name !== 'string') throw new PtbkError('The tool operation is missing its tool (add) or name.', { kind: 'usage' });
    const acknowledgements = (params.acknowledgements ?? {}) as Record<string, unknown>;
    const secret = params.secret as { variable?: unknown; value?: unknown } | undefined;
    if (secret !== undefined && (typeof secret.variable !== 'string' || typeof secret.value !== 'string' || !secret.value)) throw new PtbkError('A secret needs its variable name and a nonempty value.', { kind: 'usage' });
    // Desktop revocation is immediate, before configuration/Git persistence can block or fail. A failed save does
    // not restore automatic control: only a later explicit owner resume can undo this durable stop.
    if ((operation.kind === 'disable' || operation.kind === 'remove') && agenda.effectiveSettings.tools.some((tool) => tool.name === operation.name && tool.type === 'COMPUTER_CONTROL')) await stopComputer?.();
    return await agenda.toolOperation({
        operation,
        acknowledgements: { force: acknowledgements.force === true, confirmLastOfType: acknowledgements.confirmLastOfType === true },
        secret: secret ? { variable: String(secret.variable), value: String(secret.value) } : undefined,
        via,
    });
}

/**
 * Validates a local models request from any channel and runs it through the engine's shared setup and runtime
 * operations (the same implementation as `ptbk tool setup-local` and `ptbk tool runtime`).
 *
 * @private shared runtime controls
 */
export async function applyLocalModelsAction(agenda: Agenda, params: Readonly<Record<string, unknown>>, via: string): Promise<unknown> {
    const action = String(params.action ?? '');
    if (!['discover', 'setup', 'runtime', 'cancel'].includes(action)) throw new PtbkError(`Unknown local models action "${action}" (discover, setup, runtime or cancel).`, { kind: 'usage' });
    const text = (key: string): string | undefined => (typeof params[key] === 'string' && params[key] ? (params[key] as string) : undefined);
    const raw = (params.choices ?? {}) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new PtbkError('Local setup choices must be an object.', { kind: 'usage' });
    const choice = (key: string): string | undefined => (typeof raw[key] === 'string' && raw[key] ? (raw[key] as string) : undefined);
    const runtime = choice('runtime')?.toUpperCase().replace(/[\s-]+/g, '_');
    if (runtime && !INFERENCE_RUNTIME_VARIANTS.includes(runtime as InferenceRuntimeVariant)) throw new PtbkError(`Unknown local model runtime "${choice('runtime')}" (${INFERENCE_RUNTIME_VARIANTS.join(', ')}).`, { kind: 'usage' });
    const harness = choice('harness')?.toUpperCase().replace(/[\s-]+/g, '_');
    if (harness && !HARNESS_VARIANTS.includes(harness as HarnessVariant)) throw new PtbkError(`Unknown harness variant "${choice('harness')}".`, { kind: 'usage' });
    const runtimeAction = text('runtimeAction');
    if (action === 'runtime' && (!text('runtime') || !RUNTIME_ACTIONS.includes((runtimeAction ?? 'status') as RuntimeAction))) throw new PtbkError(`A runtime action needs the runtime name and one of ${RUNTIME_ACTIONS.join(', ')}.`, { kind: 'usage' });
    return await agenda.localModels({
        action: action as LocalModelsRequest['action'],
        choices: {
            ...(runtime ? { runtime: runtime as InferenceRuntimeVariant } : {}),
            ...(harness ? { harness: harness as HarnessVariant } : {}),
            ...(choice('model') ? { model: choice('model')! } : {}),
            ...(choice('endpoint') ? { endpoint: choice('endpoint')! } : {}),
        },
        ...(text('runtime') ? { runtime: text('runtime')! } : {}),
        ...(runtimeAction ? { runtimeAction: runtimeAction as RuntimeAction } : {}),
        ...(text('model') ? { model: text('model')! } : {}),
        ...(params.acknowledged === true ? { acknowledged: true } : {}),
        via,
    });
}

/**
 * Wallet operations of every channel (terminal, browser, API): one engine-owned implementation. Secrets are
 * write-only (never echoed in replies, errors or logs). Recovery words are returned only to a protected owner
 * surface (the local terminal or local browser) during setup, deferred acknowledgement, rotation or reset.
 *
 * @private shared runtime controls
 */
export async function applyWalletAction(agenda: Agenda, method: string, params: Readonly<Record<string, unknown>>, options: { readonly ownerSurface: boolean; readonly trustedFiles?: boolean }): Promise<unknown> {
    const text = (key: string): string => (typeof params[key] === 'string' ? (params[key] as string) : '');
    // Additional login fields from protected owner input (values are write-only like passwords).
    const fields = (): LoginField[] | undefined => {
        if (params.fields === undefined) return undefined;
        if (!Array.isArray(params.fields) || params.fields.some((field) => !field || typeof field !== 'object' || typeof (field as { label?: unknown }).label !== 'string' || typeof (field as { value?: unknown }).value !== 'string')) {
            throw new PtbkError('Additional login fields need a label and a value each.', { kind: 'usage', effect: 'Nothing was saved.' });
        }
        return (params.fields as Array<{ label: string; value: string; uncertain?: unknown }>).map((field) => ({ label: field.label, value: field.value, ...(field.uncertain === true ? { uncertain: true } : {}) }));
    };
    const wallet = agenda.wallet;
    switch (method) {
        case 'wallet':
            return wallet.view();
        case 'wallet-recovery-words':
        case 'wallet-recovery-confirm':
            if (!options.ownerSurface) throw new PtbkError('Only the local owner dashboard can show or confirm the recovery words.', { kind: 'usage' });
            return method === 'wallet-recovery-words' ? await wallet.showRecoveryWords() : await wallet.confirmRecoveryWords(text('receipt'));
        case 'wallet-setup':
            if (!options.ownerSurface) throw new PtbkError('The 12 words for recovery are shown only in the dashboard (terminal or local browser), never to API clients.', { kind: 'usage', effect: 'Nothing was changed.' });
            return await wallet.beginSetup();
        case 'wallet-setup-confirm':
            return await wallet.confirmSetup();
        case 'wallet-setup-cancel':
            return wallet.cancelSetup();
        case 'wallet-restore':
            return await wallet.restore(text('words'));
        case 'wallet-save': {
            // `request` names the pending login request being answered (`action` is the operation itself over HTTP).
            const saved = await wallet.save({ origin: text('origin'), username: text('username'), password: text('password'), label: text('label') || undefined, id: text('id') || undefined, action: text('request') || undefined, fields: fields() });
            // Adding or updating from the Wallet page is verified by the same credential test (its outcome follows
            // separately; saving never waits for it or depends on it).
            if (params.test === true && saved.id) wallet.startTest(saved.id);
            return saved;
        }
        case 'wallet-test':
            return wallet.startTest(text('id'));
        case 'wallet-test-code':
            return wallet.supplyTestCode({ id: text('id'), code: text('code') });
        case 'wallet-test-cancel':
            return wallet.cancelTest(text('id'));
        case 'wallet-code':
            return await wallet.supplyCode({ request: text('request'), code: text('code') });
        case 'wallet-field':
            return await wallet.supplyFields({ request: text('request'), fields: fields() ?? [] });
        case 'wallet-remove':
            return await wallet.remove(text('id'));
        case 'wallet-seen':
            // Mark as seen: the request keeps waiting; only its alert ends (for the step the owner saw).
            return await wallet.markSeen(text('request'), typeof params.step === 'number' ? params.step : undefined);
        case 'wallet-reject':
        case 'wallet-dismiss':
            // Reject request (`wallet-dismiss` is its earlier name): denies and ends the request for the waiting work.
            return await wallet.reject(text('request'), typeof params.step === 'number' ? params.step : undefined);
        case 'wallet-import-preview': {
            // The export contains secrets: only the owner's local surfaces supply it (a file path only on the trusted
            // local control channel), and it is never saved, logged or attached anywhere.
            const content = text('content') || (options.trustedFiles && text('path') ? await readFile(text('path'), 'utf8').catch((error: unknown) => {
                throw new PtbkError(`The export file cannot be read: ${errorMessage(error)}`, { kind: 'usage', effect: 'Nothing was imported.' });
            }) : '');
            if (!content) throw new PtbkError('Choose the exported file to import.', { kind: 'usage', effect: 'Nothing was imported.' });
            return await wallet.previewImport({ source: text('source') || undefined, content });
        }
        case 'wallet-import-apply':
            return await wallet.applyImport({ draft: text('draft'), select: Array.isArray(params.select) ? params.select.map(String) : [], replace: Array.isArray(params.replace) ? params.replace.map(String) : [] });
        case 'wallet-import-cancel':
            return wallet.cancelImport();
        case 'wallet-rotate':
            if (!options.ownerSurface) throw new PtbkError('New 12 words for recovery are shown only in the dashboard (terminal or local browser), never to API clients.', { kind: 'usage', effect: 'Nothing was changed.' });
            return await wallet.beginRotation();
        case 'wallet-rotate-confirm':
            return await wallet.confirmRotation();
        case 'wallet-rotate-cancel':
            return wallet.cancelRotation();
        case 'wallet-reset':
            if (!options.ownerSurface) throw new PtbkError('A Wallet reset is confirmed only in the dashboard (terminal or local browser), never through API clients.', { kind: 'usage', effect: 'Nothing was changed.' });
            return await wallet.beginReset({ confirm: text('confirm') });
        default:
            throw new PtbkError(`Unknown Wallet action "${method}".`, { kind: 'usage' });
    }
}

/**
 * Every Wallet operation name (for request validation).
 *
 * @private shared runtime controls
 */
export const WALLET_ACTIONS: ReadonlySet<string> = new Set(['wallet', 'wallet-setup', 'wallet-setup-confirm', 'wallet-setup-cancel', 'wallet-recovery-words', 'wallet-recovery-confirm', 'wallet-restore', 'wallet-save', 'wallet-test', 'wallet-test-code', 'wallet-test-cancel', 'wallet-code', 'wallet-field', 'wallet-remove', 'wallet-seen', 'wallet-reject', 'wallet-dismiss', 'wallet-import-preview', 'wallet-import-apply', 'wallet-import-cancel', 'wallet-rotate', 'wallet-rotate-confirm', 'wallet-rotate-cancel', 'wallet-reset']);
