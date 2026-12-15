import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { TabControlSession } from '../../browser/tab-control.js';
import { PtbkError } from '../../common/errors.js';
import { acceptWebSocket, refuseUpgrade, type ServerWebSocket } from '../../common/websocket.js';
import { api, type ContractResponse } from '../../vendor/app-platform.js';
import type { Actor } from './access.js';
import { agreeBrowserChannelVersion, clipboardReply, parseWalletLiveBrowserMessage, remoteInput, WALLET_LIVE_BROWSER_VERSION, type BrowserChannelVersion } from './wallet-live-browser.js';

/** A live view of a task-owned tab, independent of any viewer session. @private App live browser */
export type LiveAgentTab = {
    readonly id: string;
    readonly browser: string;
    readonly agentId: string | null;
    readonly chatId: string | null;
    readonly taskId: string | null;
    readonly runId: string | null;
    readonly origin: string | null;
    readonly agentState: 'working' | 'waiting' | 'paused';
    readonly helpRequestId: string | null;
    readonly openedAt: string;
};

/** A request's identity and history are separate from transport authority. @private App live browser */
export type LiveBrowserHelp = Omit<LiveAgentTab, 'id' | 'browser' | 'agentState' | 'helpRequestId' | 'openedAt'> & {
    readonly id: string;
    readonly tabId: string;
    readonly reason: 'confirmation' | 'blocked' | 'other';
    readonly message: string;
    readonly status: 'pending' | 'in-progress' | 'resolved';
    readonly resolution: { outcome: HelpOutcome; origin: string | null; by: string | null; at: string } | null;
    readonly createdAt: string;
    readonly updatedAt: string;
};

/** The trusted gateway projection over the same domain used by the terminal. @private App live browser */
export type BrowserLiveSource = {
    readonly tabs: () => Promise<readonly LiveAgentTab[]>;
    readonly requests: () => readonly LiveBrowserHelp[];
    readonly take: (tabId: string, expectedRequestId?: string) => Promise<Lease>;
    readonly finish: (lease: Lease, outcome: HelpOutcome) => Promise<boolean>;
    readonly detach: (lease: Lease, preserveRemoteGrant?: boolean) => void;
    readonly dismiss: (requestId: string) => Promise<void>;
    readonly snapshot: (tabId: string, allowed: (origin: string) => boolean) => Promise<BrowserFrame>;
    readonly changed: () => void;
};

/** Typed, generation-bound local control grant. Never exposed to an App client. @private App live browser */
export type Lease = { readonly id: string; readonly requestId?: string; readonly session: TabControlSession; readonly grant: string; readonly origin?: string };
/** The outcome delivered to the following task step. @private App live browser */
export type HelpOutcome = 'handed-back' | 'ended' | 'expired' | 'idle' | 'blocked-origin' | 'dismissed' | 'revoked' | 'cancelled';
type EndReason = 'ended' | 'expired' | 'idle' | 'not-attached' | 'revoked' | 'tab-closed' | 'engine-stopped' | 'protocol-error';
type BrowserFrame = { origin?: string; loader?: string; width?: number; height?: number; jpeg?: Buffer; navigation?: { canGoBack: boolean; canGoForward: boolean } };
type ShownFrame = { origin: string; loader: string; width: number; height: number };
type Work = Pick<LiveAgentTab, 'chatId' | 'taskId' | 'runId'>;
type Session = {
    readonly id: string;
    readonly owner: string;
    readonly tab: LiveAgentTab;
    readonly opened: number;
    attachBy: number;
    inputAt: number;
    origin: string | null;
    lease?: Lease;
    captureOrigin?: string;
    socket?: ServerWebSocket;
    end?: EndReason;
    epoch: number;
    busy: boolean;
    input?: Promise<boolean>;
    invalidate?: () => void;
};

/** Independent of the Wallet transport, including the routes shared by both session kinds. */
export const browserLiveRoutes = new Set([
    'listBrowserTabs', 'watchBrowserTab', 'controlBrowserTab', 'getBrowserSession', 'takeBrowserControl', 'handBackBrowserTab',
    'endBrowserSession', 'listBrowserHelpRequests', 'getBrowserHelpRequest', 'dismissBrowserHelpRequest',
]);

/** Contract success response. */
const ok = (data: unknown): ContractResponse => ({ kind: 'ok', data });
/** Contract problem response, with no tab contents or engine path. */
const problem = (code: string): ContractResponse => ({ kind: 'problem', problem: api.createProblem(code) });
/** See an agent tab only when allowed to see the associated work as well. */
export const canSeeBrowserWork = (actor: Actor | undefined, work: Work): actor is Actor => Boolean(actor?.permissions.includes('browser.watch') &&
    (!work.chatId || actor.permissions.includes('chats.read')) && (!work.taskId || actor.permissions.includes('tasks.read')) &&
    (!work.runId || actor.permissions.includes('runs.read')));
/** App owner permission is independent of permission to manage Wallet credentials. */
const canControl = (actor: Actor | undefined, work: Work): actor is Actor => canSeeBrowserWork(actor, work) && actor.role === 'owner' && actor.permissions.includes('browser.control');

/** Authenticated App viewer for ordinary task tabs. Local IPC and Wallet retain their own entry points. @private App live browser */
export class BrowserLive {
    private readonly sessions = new Map<string, Session>();
    private readonly openings = new Set<string>();
    private readonly sweep: NodeJS.Timeout;
    private closed = false;

    /** Keep session and work lifetimes separate. A disconnected viewer can reattach briefly. */
    public constructor(
        private readonly source: BrowserLiveSource,
        private readonly allowedOrigin: (origin: string) => boolean,
        private readonly restrictedChat: (chatId: string) => boolean = () => false,
    ) {
        this.sweep = setInterval(() => {
            for (const entry of this.sessions.values()) {
                if (entry.end) {
                    if (Date.now() - entry.opened > api.MAX_BROWSER_TAB_SESSION_MS + 60_000) this.sessions.delete(entry.id);
                    continue;
                }
                const now = Date.now();
                const reason = now >= entry.opened + api.MAX_BROWSER_TAB_SESSION_MS ? 'expired' :
                    !entry.socket && now >= entry.attachBy ? 'not-attached' : entry.lease && entry.lease.session.over ? 'tab-closed' :
                        entry.lease && now - entry.inputAt >= api.BROWSER_IDLE_MS ? 'idle' : undefined;
                if (reason) void this.end(entry, reason);
            }
        }, 500);
        this.sweep.unref();
    }

    /** The chat's own visibility also applies to the browser resources and frames derived from it. */
    private canSeeWork(actor: Actor | undefined, work: Work): actor is Actor {
        return canSeeBrowserWork(actor, work) && (!work.chatId || !this.restrictedChat(work.chatId) || actor.permissions.includes('settings.manage'));
    }

    /** Distinguish an App task session from a Wallet session before routing a shared operation. */
    public owns(id: string): boolean { return this.sessions.has(id); }
    /** The caller checks permission to see each item before returning history or SSE identifiers. */
    public requests(): readonly LiveBrowserHelp[] { return this.source.requests(); }
    /** List active agent tabs and the number of open sessions on them. */
    public async tabs(): Promise<readonly (LiveAgentTab & { participants: number })[]> {
        return (await this.source.tabs()).map((tab) => ({ ...tab, participants: this.participants(tab.id).length }));
    }
    /** Nothing outside this engine or the caller's gateway session can use these grants. */
    private resource(entry: Session) {
        return {
            id: entry.id, kind: 'agent-tab', tabId: entry.tab.id, browser: entry.tab.browser,
            mode: entry.lease ? 'controlling' : 'watching', origin: entry.origin,
            status: entry.end ? 'ended' : 'open', endReason: entry.end ?? null, helpRequestId: entry.lease?.requestId ?? entry.tab.helpRequestId,
            openedAt: new Date(entry.opened).toISOString(), attachBy: new Date(entry.attachBy).toISOString(),
            endsAt: new Date(entry.opened + api.MAX_BROWSER_TAB_SESSION_MS).toISOString(),
        };
    }
    /** Include unattached sessions so a client cannot consume all watcher slots with parallel opens. */
    private participants(tabId: string): Session[] { return [...this.sessions.values()].filter((entry) => !entry.end && entry.tab.id === tabId); }

    /** Resolve work, authorize, then perform one typed operation. Request IDs never act as bearer tokens. */
    public async route(id: string, actor: Actor, params: Readonly<Record<string, unknown>>, query: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<ContractResponse> {
        if (!actor.permissions.includes('browser.watch')) return problem('forbidden');
        if (id === 'listBrowserTabs') {
            const items = (await this.tabs()).filter((tab) => this.canSeeWork(actor, tab) && ['chatId', 'taskId', 'runId'].every((key) => !query[key] || tab[key as keyof Work] === query[key]));
            return ok({ items: items.sort((a, b) => b.openedAt.localeCompare(a.openedAt)).slice(0, 50) });
        }
        if (id === 'listBrowserHelpRequests') {
            const resolved = query.status === 'resolved';
            const items = this.requests().filter((item) => this.canSeeWork(actor, item) && (item.status === 'resolved') === resolved);
            return ok({ items: items.sort((a, b) => resolved ? b.updatedAt.localeCompare(a.updatedAt) : a.createdAt.localeCompare(b.createdAt)).slice(0, 100) });
        }
        if (id === 'getBrowserHelpRequest' || id === 'dismissBrowserHelpRequest') {
            const item = this.requests().find((candidate) => candidate.id === params.requestId);
            if (!item || !this.canSeeWork(actor, item)) return problem('not-found');
            if (id === 'getBrowserHelpRequest') return ok(item);
            if (!canControl(actor, item)) return problem('forbidden');
            if (item.status !== 'pending') return problem(item.status === 'in-progress' ? 'browser-tab-controlled' : 'browser-help-resolved');
            try {
                await this.source.dismiss(item.id);
                return ok(this.requests().find((candidate) => candidate.id === item.id) ?? item);
            } catch (error) { return this.actionProblem(error); }
        }
        if (id === 'watchBrowserTab' || id === 'controlBrowserTab') {
            const controlling = id === 'controlBrowserTab';
            const tab = (await this.source.tabs()).find((candidate) => candidate.id === params.tabId);
            if (!tab || !this.canSeeWork(actor, tab)) return problem('not-found');
            const expected = typeof query.expectedRequestId === 'string' ? query.expectedRequestId : undefined;
            if (expected !== undefined && tab.helpRequestId !== expected) return problem('browser-help-resolved');
            if (this.closed || signal.aborted) return problem('unavailable');
            if (controlling && (!canControl(actor, tab) || !actor.stepUpFresh)) return problem(!actor.stepUpFresh ? 'step-up-required' : 'forbidden');
            const previousController = controlling ? this.participants(tab.id).find((entry) => entry.lease) : undefined;
            if (previousController?.lease && !previousController.socket && previousController.owner === actor.sessionId &&
                previousController.lease.session.authorized(previousController.lease.grant) && (!expected || expected === previousController.lease.requestId)) {
                if (Date.now() < previousController.opened + api.MAX_BROWSER_TAB_SESSION_MS) {
                    previousController.attachBy = Date.now() + api.LIVE_SESSION_ATTACH_MS;
                    return ok(this.resource(previousController));
                }
                await this.end(previousController, 'expired');
            }
            if (!controlling && this.participants(tab.id).filter((entry) => !entry.lease && !entry.busy).length >= 4) return problem('browser-tab-full');
            const now = Date.now();
            const entry: Session = { id: randomUUID(), owner: actor.sessionId, tab, opened: now, attachBy: now + api.LIVE_SESSION_ATTACH_MS, inputAt: now, origin: tab.origin, epoch: 0, busy: false };
            if (controlling) {
                const result = await this.take(entry, expected, signal);
                if (result) return result;
            }
            this.sessions.set(entry.id, entry);
            this.source.changed();
            return ok(this.resource(entry));
        }
        const entry = this.sessions.get(String(params.sessionId));
        if (!entry || entry.owner !== actor.sessionId || !this.canSeeWork(actor, entry.tab)) return problem('not-found');
        if (id === 'getBrowserSession') return ok(this.resource(entry));
        if (id === 'takeBrowserControl' || id === 'handBackBrowserTab' || (id === 'endBrowserSession' && entry.lease)) {
            if (!canControl(actor, entry.tab)) return problem('forbidden');
        }
        if (id === 'takeBrowserControl') {
            if (!actor.stepUpFresh) return problem('step-up-required');
            if (entry.end) return problem('browser-session-ended');
            if (!entry.lease) {
                const result = await this.take(entry, undefined, signal);
                if (result) return result;
            }
        } else if (id === 'handBackBrowserTab') {
            if (entry.end) return problem('browser-session-ended');
            if (!(await this.returnControl(entry, 'handed-back'))) return problem('browser-busy');
        } else if (id === 'endBrowserSession') {
            if (!(await this.end(entry, 'ended'))) return problem('browser-busy');
        }
        return ok(this.resource(entry));
    }

    /** One exclusive grant at a time, acquired before the browser can display interactive pixels. */
    private async take(entry: Session, expected: string | undefined, signal: AbortSignal): Promise<ContractResponse | undefined> {
        for (const other of this.participants(entry.tab.id)) {
            if (other !== entry && other.lease && !other.lease.session.authorized(other.lease.grant)) await this.end(other, 'revoked');
        }
        if (entry.busy || this.openings.has(entry.tab.id) || this.participants(entry.tab.id).some((other) => other !== entry && other.lease)) return problem('browser-tab-controlled');
        entry.busy = true;
        entry.invalidate?.();
        this.openings.add(entry.tab.id);
        try {
            const lease = await this.source.take(entry.tab.id, expected);
            if (this.closed || signal.aborted || entry.end) {
                if (lease.session.authorized(lease.grant)) this.source.detach(lease);
                return problem('unavailable');
            }
            entry.epoch++;
            entry.lease = lease;
            entry.captureOrigin = lease.origin ?? entry.origin ?? entry.tab.origin ?? undefined;
            entry.inputAt = Date.now();
            entry.attachBy = entry.inputAt + api.LIVE_SESSION_ATTACH_MS;
            if (entry.socket) lease.session.remoteAttached(lease.grant);
            return undefined;
        } catch (error) { return this.actionProblem(error); }
        finally { entry.busy = false; this.openings.delete(entry.tab.id); this.source.changed(); }
    }

    /** Maps domain errors without forwarding potentially sensitive messages to the UI. */
    private actionProblem(error: unknown): ContractResponse {
        if (error instanceof PtbkError) {
            if (error.details.kind === 'not-found') return problem('not-found');
            if (error.details.kind === 'conflict') return problem(error.message.startsWith('This browser help request is no longer current.') ? 'browser-help-resolved' : 'browser-tab-controlled');
        }
        return problem('unavailable');
    }

    /** Stop inputs before handing back; a failed check leaves the lease protected. */
    private async returnControl(entry: Session, outcome: HelpOutcome): Promise<boolean> {
        if (entry.busy) return false;
        const lease = entry.lease;
        if (!lease) return true;
        entry.busy = true;
        entry.epoch++;
        entry.invalidate?.();
        try {
            await entry.input?.catch(() => undefined);
            if (!(await this.source.finish(lease, outcome))) return false;
            entry.lease = undefined;
            entry.captureOrigin = undefined;
            return true;
        } catch { return false; }
        finally { entry.busy = false; this.source.changed(); }
    }

    /** A transport end never manufactures a positive completion or approval. */
    private async end(entry: Session, reason: EndReason): Promise<boolean> {
        if (entry.end) return true;
        if (reason === 'ended') {
            if (!(await this.returnControl(entry, 'ended'))) return false;
        } else if (entry.lease) {
            // Transport expiry/revocation is not a user's decision. Leave the tab parked under the same reservation.
            entry.epoch++;
            entry.invalidate?.();
            if (entry.lease.session.authorized(entry.lease.grant)) this.source.detach(entry.lease);
            entry.lease = undefined;
        }
        if (entry.end) return true;
        entry.end = reason;
        entry.epoch++;
        entry.invalidate?.();
        entry.socket?.sendText(JSON.stringify({ type: 'end', reason }));
        entry.socket?.close(reason === 'protocol-error' ? 1008 : 1000);
        this.source.changed();
        return true;
    }

    /** Revoke session access before engine-owned browser cleanup. */
    public async close(): Promise<void> {
        this.closed = true;
        clearInterval(this.sweep);
        await Promise.all([...this.sessions.values()].map((entry) => this.end(entry, 'engine-stopped')));
    }

    /** Upgrade only a session belonging to this authenticated gateway session and preserve that binding on every frame. */
    public upgrade(id: string, request: IncomingMessage, socket: Duplex, authenticate: () => Actor | undefined): void {
        const actor = authenticate(), entry = this.sessions.get(id);
        if (!actor) return refuseUpgrade(socket, 401, 'Unauthorized');
        if (!actor.permissions.includes('browser.watch')) return refuseUpgrade(socket, 403, 'Forbidden');
        if (!entry || actor.sessionId !== entry.owner || !this.canSeeWork(actor, entry.tab)) return refuseUpgrade(socket, 404, 'Not Found');
        if (entry.end || entry.socket) return refuseUpgrade(socket, 409, 'Conflict');
        if (entry.lease && !entry.lease.session.authorized(entry.lease.grant)) {
            void this.end(entry, 'revoked');
            return refuseUpgrade(socket, 409, 'Conflict');
        }
        if (Date.now() >= entry.attachBy || request.headers['sec-websocket-protocol'] !== api.LIVE_CHANNEL_SUBPROTOCOL || (entry.lease && !canControl(actor, entry.tab))) return refuseUpgrade(socket, 403, 'Forbidden');
        let channel: ServerWebSocket | undefined;
        let version: BrowserChannelVersion | undefined;
        let visible = false, capturing = false, seq = 0, queued = 0, inputCount = 0, budgetAt = Date.now(), captureAt = 0, frameRevision = 0;
        let width = 1280, height = 800, wantedWidth = 1280, wantedHeight = 800;
        let lastOrigin: string | null | undefined, lastState = '', lastNavigation = '';
        let legacyFrame: ShownFrame | undefined;
        let work = Promise.resolve();
        let pump: NodeJS.Timeout | undefined;
        const credit = new Map<number, ShownFrame>();
        const drawn = new Map<number, ShownFrame>();
        const active = () => Boolean(channel && !channel.closed && entry.socket === channel && !entry.end);
        const send = (message: unknown) => { if (active()) channel!.sendText(JSON.stringify(message)); };
        const authorized = (): boolean => {
            const current = authenticate();
            if (current?.sessionId === entry.owner && this.canSeeWork(current, entry.tab) && (!entry.lease || canControl(current, entry.tab))) return true;
            void this.end(entry, 'revoked');
            return false;
        };
        const invalidate = (): void => {
            frameRevision++;
            drawn.clear(); credit.clear(); legacyFrame = undefined;
        };
        const allowed = (origin: string): boolean => this.allowedOrigin(origin) && (!entry.lease || origin === entry.captureOrigin);
        const publishState = () => {
            const human = this.participants(entry.tab.id).some(candidate => candidate.lease);
            const unresolved = this.requests().find(item => item.tabId === entry.tab.id && item.status !== 'resolved');
            const agent = human ? 'paused' : unresolved?.status === 'in-progress' ? 'paused' : unresolved ? 'waiting' : 'working';
            const next = { mode: entry.lease ? 'controlling' : 'watching', agent, others: this.participants(entry.tab.id).length, viewport: { width, height } };
            const digest = JSON.stringify(next);
            if (digest === lastState) return;
            lastState = digest;
            send({ type: 'state', ...next });
        };
        const publishNavigation = (navigation = { canGoBack: false, canGoForward: false }) => {
            const digest = JSON.stringify(navigation);
            if ((version ?? 0) < WALLET_LIVE_BROWSER_VERSION || lastNavigation === digest) return;
            lastNavigation = digest;
            send({ type: 'navigation', ...navigation });
        };
        const capture = async (): Promise<void> => {
            if (!version || !active() || !authorized()) return;
            publishState();
            if (!visible || capturing || entry.busy || credit.size >= api.MAX_UNACKED_FRAMES) return;
            if (channel!.pending > api.MAX_LIVE_SEND_BUFFER_BYTES) { await this.end(entry, 'protocol-error'); return; }
            const epoch = entry.epoch, revision = frameRevision;
            const lease = entry.lease;
            const current = () => active() && visible && entry.epoch === epoch && frameRevision === revision && !entry.busy && authorized();
            capturing = true;
            captureAt = Date.now();
            try {
                if (lease && version !== undefined && version >= WALLET_LIVE_BROWSER_VERSION) await lease.session.remoteResize(lease.grant, wantedWidth, wantedHeight);
                if (!current()) return;
                const frame = lease ? await lease.session.remoteFrame(lease.grant, allowed, true, version !== undefined && version >= WALLET_LIVE_BROWSER_VERSION) : await this.source.snapshot(entry.tab.id, allowed);
                if (!current()) return;
                entry.origin = frame.origin ?? null;
                if (lastOrigin !== entry.origin) {
                    invalidate();
                    lastOrigin = entry.origin;
                    send(entry.origin ? { type: 'navigated', origin: entry.origin } : { type: 'blocked', origin: null, reason: 'origin-not-allowed' });
                }
                publishNavigation(frame.navigation);
                if (!frame.jpeg || !frame.origin || !frame.loader || !frame.width || !frame.height) return;
                if (width !== frame.width || height !== frame.height) { width = frame.width; height = frame.height; invalidate(); }
                publishState();
                const encoded = api.encodeLiveMedia({ kind: 'tab-frame-jpeg', seq: ++seq, timestamp: Date.now(), payload: frame.jpeg });
                if (encoded.kind !== 'ok') return;
                const shown = { origin: frame.origin, loader: frame.loader, width, height };
                credit.set(seq, shown);
                if (version === 1) legacyFrame = shown;
                channel!.sendBinary(Buffer.from(encoded.bytes));
            } catch {
                if (current()) { invalidate(); send({ type: 'blocked', origin: null, reason: 'browser-page' }); }
            } finally { capturing = false; }
        };
        const receive = async (text: string): Promise<void> => {
            if (!active() || !authorized()) return;
            const message = parseWalletLiveBrowserMessage(text, version ?? 1);
            if (!message) { await this.end(entry, 'protocol-error'); return; }
            if (!version) {
                if (message.type !== 'hello') { await this.end(entry, 'protocol-error'); return; }
                version = agreeBrowserChannelVersion(message.versions);
                if (!version) { await this.end(entry, 'protocol-error'); return; }
                send({ type: 'hello', version }); publishState(); return;
            }
            if (message.type === 'hello') { await this.end(entry, 'protocol-error'); return; }
            if (message.type === 'end') { await this.end(entry, 'ended'); return; }
            if (message.type === 'view') {
                if (visible !== message.visible || wantedWidth !== message.width || wantedHeight !== message.height) invalidate();
                visible = message.visible; wantedWidth = message.width; wantedHeight = message.height;
                if (visible) void capture();
                return;
            }
            if (message.type === 'frame-ack') {
                const frame = credit.get(message.seq);
                credit.delete(message.seq);
                if (frame) { drawn.set(message.seq, frame); if (drawn.size > 4) drawn.delete(drawn.keys().next().value!); }
                return;
            }
            if (Date.now() - budgetAt > 1000) { budgetAt = Date.now(); inputCount = 0; }
            if (++inputCount > api.MAX_LIVE_INPUT_PER_S) { await this.end(entry, 'protocol-error'); return; }
            const lease = entry.lease;
            const epoch = entry.epoch, revision = frameRevision;
            const current = () => active() && visible && !entry.busy && entry.epoch === epoch && frameRevision === revision && authorized();
            if (message.type === 'navigate') {
                if (!lease || !current()) { send({ type: 'navigation-refused', reason: 'unavailable' }); return; }
                invalidate();
                const navigationRevision = frameRevision;
                const result = await lease.session.remoteNavigate(lease.grant, message.action, message.action === 'go' ? message.url : undefined, allowed,
                    () => active() && visible && !entry.busy && entry.epoch === epoch && frameRevision === navigationRevision && authorized());
                if (result === 'ok') entry.inputAt = Date.now();
                else send({ type: 'navigation-refused', reason: result });
                return;
            }
            if (message.type === 'clipboard') {
                const shown = drawn.get(message.frame);
                if (!lease || !shown || !current()) { send(clipboardReply(message.id, { status: 'blocked' })); return; }
                const pending = lease.session.remoteClipboard(lease.grant, shown, message.action,
                    message.action === 'paste' ? message.text : undefined, current);
                // The handoff waits for clipboard operations just like pointer/keyboard input.
                const drained = pending.then(result => result.status === 'ok');
                entry.input = drained;
                try {
                    const result = await pending;
                    if (!current()) return;
                    if (result.status === 'ok') entry.inputAt = Date.now();
                    send(clipboardReply(message.id, result));
                } finally { if (entry.input === drained) entry.input = undefined; }
                return;
            }
            if (!lease) { send({ type: 'input-refused', reason: 'not-controlling' }); return; }
            const shown = message.frame === undefined ? legacyFrame : drawn.get(message.frame);
            if (!shown || !current()) { send({ type: 'input-refused', reason: 'blocked' }); return; }
            if (message.event.kind !== 'key' && (message.event.x >= shown.width || message.event.y >= shown.height)) { send({ type: 'input-refused', reason: 'outside-viewport' }); return; }
            const input = remoteInput(message.event);
            const pending = lease.session.remoteInput(lease.grant, shown, input.method, input.params, current);
            entry.input = pending;
            try {
                if (await pending) entry.inputAt = Date.now();
                else send({ type: 'input-refused', reason: 'blocked' });
            } finally { if (entry.input === pending) entry.input = undefined; }
        };
        channel = acceptWebSocket(request, socket, {
            onText: (text) => {
                if (++queued > api.MAX_LIVE_INPUT_PER_S * 2) { void this.end(entry, 'protocol-error'); return; }
                work = work.then(() => receive(text)).catch(async () => { await this.end(entry, 'protocol-error'); }).finally(() => { queued--; });
            },
            onBinary: () => { void this.end(entry, 'protocol-error'); },
            onClose: () => {
                clearInterval(pump);
                if (entry.socket !== channel) return;
                entry.socket = undefined;
                entry.invalidate = undefined;
                entry.attachBy = Date.now() + api.LIVE_SESSION_ATTACH_MS;
                invalidate();
                // This grant never leaves the gateway. Only this authenticated session may reconnect during attachBy.
                if (entry.lease?.session.authorized(entry.lease.grant)) this.source.detach(entry.lease, true);
            },
        }, api.MAX_LIVE_CONTROL_MESSAGE_BYTES, api.LIVE_CHANNEL_SUBPROTOCOL);
        if (!channel) return;
        entry.socket = channel; entry.invalidate = invalidate;
        if (entry.lease?.session.authorized(entry.lease.grant)) entry.lease.session.remoteAttached(entry.lease.grant);
        pump = setInterval(() => {
            if (!active() || !authorized()) return;
            if (!version && Date.now() >= entry.attachBy) { void this.end(entry, 'not-attached'); return; }
            if (Date.now() - captureAt >= (entry.lease ? 110 : 300)) void capture();
        }, 65);
        pump.unref();
    }
}
