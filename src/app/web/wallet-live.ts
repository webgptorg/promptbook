import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { acceptWebSocket, refuseUpgrade, type ServerWebSocket } from '../../common/websocket.js';
import { api, type ContractResponse } from '../../vendor/app-platform.js';
import { SIGN_IN_PROVIDERS, type RemoteTabNavigation, type TabControlSession } from '../../browser/tab-control.js';
import type { Actor } from './access.js';
import type { ManualBrowserPolicy } from './manual-browser-policy.js';
import { computerCommand } from '../../computer/agent-tools.js';
import { WalletDesktopFrameStale, type ComputerControl, type WalletDesktopAccess, type WalletDesktopBlocked } from '../../computer/session.js';
import { agreeBrowserChannelVersion, clipboardReply, parseWalletLiveBrowserMessage, remoteInput, WALLET_LIVE_BROWSER_VERSION, type BrowserChannelVersion } from './wallet-live-browser.js';

/** The wallet item selected by the owner, checked again by the host before reserving the tab. */
export type WalletTarget = { kind: 'request'; id: string; step: number } | { kind: 'record'; id: string };
type Binding = { origin: string; target?: WalletTarget; tab: TabControlSession; policy?: ManualBrowserPolicy };
/** Engine-owned adapter for ordinary private tabs and trusted Wallet operations. @private App manual browser */
export type ManualBrowserBackend = {
    tools: () => readonly string[];
    open: (browser: string, origin: string, url?: string) => Promise<Result>;
    accounts: (origin: string) => readonly { id: string; account: string }[];
    fill: (origin: string, id: string, fill: (username: string, password: string) => Promise<boolean>) => Promise<boolean>;
};
type Result = { kind: 'problem'; code: string } | { kind: 'open'; binding: Binding };
/** Host adapter permits only the private native owner path and rechecks the exact Wallet object. */
type DesktopHost = {
    readonly computer: Pick<ComputerControl, 'walletAvailability' | 'openWalletDesktop'>;
    readonly current: (origin: string, target: WalletTarget) => boolean;
};
/** A nested lease bound to the open Wallet tab, never an independent desktop session. */
type DesktopEntry = {
    id: string;
    access?: WalletDesktopAccess;
    endsAt: number;
    seenAt: number;
    inputAt: number;
    frameAt: number;
    pending: boolean;
    closing: boolean;
    finishing?: Promise<void>;
    unhold: (() => void)[];
};
/** A safe machine-readable result conveys eligibility without native diagnostic details. */
type DesktopStatus = { state: 'available' | 'unavailable' | 'active'; reason: WalletDesktopBlocked | 'headless' | 'not-pending' | null; leaseId: string | null; endsAt: string | null };
type EndReason = 'ended' | 'idle' | 'not-attached' | 'expired' | 'revoked' | 'protocol-error' | 'tab-closed' | 'engine-stopped';
/** Document and CSS geometry corresponding to a single frame, without page data. */
type ShownFrame = { origin: string; loader: string; width: number; height: number };
type Entry = {
    id: string;
    owner: string;
    binding: Binding;
    grant: string;
    popupGrant?: string;
    opened: number;
    attachBy: number;
    reason?: EndReason;
    socket?: ServerWebSocket;
    shown?: ShownFrame;
    invalidateFrames?: () => void;
    popup?: TabControlSession;
    timer?: NodeJS.Timeout;
    finishing?: Promise<void>;
    desktop?: DesktopEntry;
    desktopOpening?: Promise<ContractResponse>;
    authenticate?: () => Actor | undefined;
    tabReady?: boolean;
    tabInput?: Promise<boolean>;
    tabFrame?: Promise<void>;
    busy: boolean;
    origin: string | null;
};
/** Keep a short window of acknowledged geometry; the browser can free media credit for a frame it chose not to draw. */
const RECENT_ACKED_FRAMES = 4;
/** Disabled navigation does not reveal the history of a blocked page. */
const NO_NAVIGATION: RemoteTabNavigation = { canGoBack: false, canGoForward: false };
/** Why a sign-in ended, for the log and the Wallet: only an explicit end is described as the user's own. */
const END_EXPLANATIONS: Partial<Record<EndReason, string>> = {
    expired: `The sign-in reached its ${api.MAX_BROWSER_TAB_SESSION_MS / 60_000}-minute limit, so its tab was closed. The request still waits; open the sign-in again to continue.`,
    'not-attached': 'The App lost its connection to the sign-in, so its tab was closed. The request still waits; open the sign-in again to continue.',
    revoked: 'Your access to the sign-in ended, so its tab was closed. The request still waits.',
    'protocol-error': 'The App and the engine could not continue the sign-in, so its tab was closed. The request still waits; open the sign-in again to continue.',
    'engine-stopped': 'The engine stopped, so the sign-in tab was closed. The request still waits.',
};
const ok = (data: unknown): ContractResponse => ({ kind: 'ok', data });
const problem = (code: string): ContractResponse => ({ kind: 'problem', problem: api.createProblem(code) });
const permitted = (actor: Actor | undefined): actor is Actor =>
    actor?.role === 'owner' &&
    actor.permissions.includes('browser.watch') &&
    actor.permissions.includes('browser.control') &&
    actor.permissions.includes('wallet.manage');
/** The four implemented browser routes. The general browser feature stays independently negotiated. */
export const walletLiveRoutes = new Set(['openBrowserSignIn', 'getBrowserSession', 'endBrowserSession', 'handBackBrowserTab', 'listManualBrowserTools', 'openManualBrowser', 'getManualBrowserWallet', 'actManualBrowserWallet']);
/** Separately negotiated from both the old tab capability and the Wallet sign-in tab capability. @private Wallet */
export const walletDesktopRoutes = new Set(['getWalletDesktop', 'startWalletDesktop', 'endWalletDesktop', 'getWalletDesktopFrame', 'sendWalletDesktopInput']);
/** At most two minutes per freshly authorized takeover; no frame or input renews this absolute limit. */
const DESKTOP_LIMIT_MS = 120_000;
/** A lost or hidden viewer that stops requesting frames does not keep native control. */
const DESKTOP_IDLE_MS = 45_000;

/** One private bounded sign-in on the project browser, bound to its opening gateway session or authenticated native owner. */
export class WalletLive {
    private entry?: Entry;
    private opening = false;
    private readonly manual = new Map<string, Entry>();
    private manualOpening = 0;
    private generation = 0;

    public constructor(
        private readonly bind: (origin: string, target: WalletTarget) => Promise<Result>,
        private readonly ownOrigin: (origin: string) => boolean,
        private readonly additionalProviders: ReadonlySet<string> = new Set(),
        private readonly desktopHost?: DesktopHost,
        private readonly manualBackend?: ManualBrowserBackend,
    ) {}

    /** Separate engine capability; native host availability remains a per-lease runtime question. */
    public get hasDesktop(): boolean { return Boolean(this.desktopHost); }

    /** A Wallet session keeps its routes separate from ordinary task viewers. */
    public owns(id: string): boolean { return this.entry?.id === id || this.manual.has(id); }

    /** New navigation capability is advertised only with the host adapter. */
    public get hasManual(): boolean { return Boolean(this.manualBackend); }

    /** Manual tabs keep an authenticated channel rather than an arbitrary ten-minute sign-in cap. */
    private limit(e: Entry): number { return e.binding.policy ? 24 * 60 * 60_000 : api.MAX_BROWSER_TAB_SESSION_MS; }

    /** Public contract data contains only the currently permitted origin and opaque resource identities. */
    private resource(e: Entry) {
        return {
            id: e.id,
            kind: e.binding.policy ? 'manual' : 'sign-in',
            tabId: e.binding.tab.id,
            browser: e.binding.tab.view().browser,
            mode: 'controlling',
            origin: e.origin,
            status: e.reason ? 'ended' : 'open',
            endReason: e.reason ?? null,
            helpRequestId: null,
            openedAt: new Date(e.opened).toISOString(),
            attachBy: new Date(e.attachBy).toISOString(),
            endsAt: new Date(e.opened + this.limit(e)).toISOString(),
        };
    }

    /** A session owns one protected target and closes it on lease loss. */
    private startEntry(actor: Actor, binding: Binding): Entry {
        const now = Date.now();
        const entry: Entry = { id: randomUUID(), owner: actor.sessionId, binding, grant: binding.tab.grant,
            opened: now, attachBy: now + api.LIVE_SESSION_ATTACH_MS, busy: false, origin: binding.origin };
        entry.timer = setInterval(() => {
            const now = Date.now();
            if (entry.desktop && !this.desktopCurrent(entry, entry.desktop)) void this.finishDesktop(entry).catch(() => undefined);
            const end = now >= entry.opened + this.limit(entry) ? 'expired' :
                !entry.socket && now >= entry.attachBy ? 'not-attached' : entry.binding.tab.over ? 'tab-closed' : undefined;
            if (end) void this.finish(entry, end);
            else if (!entry.binding.tab.authorized(entry.grant)) void this.finish(entry, 'revoked');
        }, 500);
        entry.timer.unref();
        return entry;
    }

    /** Manual sessions are independent of Wallet requests and never visible to another actor/session. */
    private async openManual(actor: Actor, input: { browser: string; origin: string; url?: string }, signal: AbortSignal): Promise<ContractResponse> {
        if (!this.manualBackend) return problem('capability-not-supported');
        if (!actor.stepUpFresh) return problem('step-up-required');
        if (!this.manualBackend.tools().includes(input.browser)) return problem('not-found');
        for (const [id, entry] of this.manual) if (entry.reason && !entry.finishing) this.manual.delete(id);
        if (this.manual.size + this.manualOpening >= 8) return problem('browser-busy');
        this.manualOpening++;
        const generation = this.generation;
        try {
            const result = await this.manualBackend.open(input.browser, input.origin, input.url);
            if (result.kind === 'problem') return problem(result.code);
            if (signal.aborted || generation !== this.generation) {
                await result.binding.tab.endUse();
                return problem('unavailable');
            }
            const entry = this.startEntry(actor, result.binding);
            this.manual.set(entry.id, entry);
            return ok(this.resource(entry));
        } finally { this.manualOpening--; }
    }

    /** No secret is ever part of this projection, and a blocked page has no account offers. */
    private manualWallet(entry: Entry): unknown {
        const tab = entry.popup ?? entry.binding.tab;
        const origin = entry.origin && entry.binding.policy?.allowed(entry.origin) ? entry.origin : null;
        const offer = tab.view().offer;
        return { origin, accounts: origin ? this.manualBackend?.accounts(origin) ?? [] : [],
            offer: offer && offer.origin === origin ? offer : null };
    }

    /** Explicit owner action, quiescing frames and input while the trusted Wallet fills the controlled tab. */
    private async actManualWallet(entry: Entry, data: unknown, signal: AbortSignal): Promise<ContractResponse> {
        if (entry.reason) return problem('browser-session-ended');
        if (entry.busy || !entry.socket || !entry.authenticate) return problem('browser-busy');
        const action = data as {kind: 'fill'; origin: string; recordId: string} | {kind: 'answer'; offerId: string; answer: 'yes' | 'no'};
        const current = () => {
            const actor = entry.authenticate?.();
            return !signal.aborted && !entry.reason && permitted(actor) && actor.sessionId === entry.owner && actor.stepUpFresh;
        };
        entry.busy = true;
        entry.invalidateFrames?.();
        try {
            await entry.tabFrame;
            await entry.tabInput;
            if (!current()) return problem('step-up-required');
            const tab = entry.popup ?? entry.binding.tab;
            const grant = entry.popup ? entry.popupGrant! : entry.grant;
            if (!entry.origin || !(await entry.binding.policy?.check(entry.origin)) || await tab.manualCurrentOrigin(grant) !== entry.origin || !current()) return problem('browser-origin-refused');
            if (action.kind === 'fill') {
                if (action.origin !== entry.origin || !this.manualBackend) return problem('browser-origin-refused');
                const filled = await this.manualBackend.fill(action.origin, action.recordId,
                    (username, password) => tab.fillManualLogin(grant, action.origin, username, password, current));
                if (!filled) return problem('unavailable');
            } else {
                const offer = tab.view().offer;
                if (!offer || offer.id !== action.offerId || offer.origin !== entry.origin) return problem('browser-origin-refused');
                const result = await tab.answerOffer(action.offerId, action.answer);
                if (result.startsWith('The password was not saved:')) return problem('unavailable');
            }
            return ok(this.manualWallet(entry));
        } finally { entry.busy = false; }
    }

    /** This is called after the contract's body, route permissions, CSRF and passkey step-up checks. */
    public async route(id: string, actor: Actor, params: Readonly<Record<string, unknown>>, data: unknown, signal: AbortSignal = new AbortController().signal): Promise<ContractResponse> {
        if (!permitted(actor)) return problem('forbidden');
        if (id === 'listManualBrowserTools') return this.manualBackend ? ok({ items: this.manualBackend.tools().slice(0, 100) }) : problem('capability-not-supported');
        if (id === 'openManualBrowser') return this.openManual(actor, data as {browser: string; origin: string; url?: string}, signal);
        if (id === 'openBrowserSignIn') {
            const input = data as { origin: string; browser: string | null; wallet?: WalletTarget };
            if (!actor.stepUpFresh) return problem('step-up-required');
            if (!input.wallet || input.browser !== null || this.ownOrigin(input.origin)) return problem('browser-origin-refused');
            if (this.opening || (this.entry && (!this.entry.reason || this.entry.finishing || this.entry.desktop))) return problem('browser-busy');
            this.opening = true;
            const generation = this.generation;
            try {
                const result = await this.bind(input.origin, input.wallet);
                if (result.kind === 'problem') return problem(result.code);
                if (generation !== this.generation) {
                    await result.binding.tab.endUse();
                    return problem('unavailable');
                }
                const entry = this.startEntry(actor, result.binding);
                this.entry = entry;
                return ok(this.resource(entry));
            } finally {
                this.opening = false;
            }
        }
        const entry = this.manual.get(String(params.sessionId)) ?? this.entry;
        if (!entry || entry.owner !== actor.sessionId || entry.id !== params.sessionId) return problem('not-found');
        if (entry.binding.policy) {
            if (id === 'getBrowserSession' && !entry.reason && !entry.socket) entry.attachBy = Date.now() + api.LIVE_SESSION_ATTACH_MS;
            if (id === 'getManualBrowserWallet') return entry.reason ? problem('browser-session-ended') : ok(this.manualWallet(entry));
            if (id === 'actManualBrowserWallet') return this.actManualWallet(entry, data, signal);
            if (id === 'handBackBrowserTab') return problem('browser-session-ended');
        } else if (id === 'getManualBrowserWallet' || id === 'actManualBrowserWallet') return problem('not-found');
        if (walletDesktopRoutes.has(id)) return this.desktopRoute(id, entry, actor, params, data, signal);
        if (id === 'handBackBrowserTab' && !entry.reason) {
            if (entry.busy || entry.desktop) return problem('browser-busy');
            entry.busy = true;
            try {
                if (!entry.binding.tab.authorized(entry.grant)) return problem('browser-session-ended');
                if (entry.popup && !entry.popup.over) return problem('wallet-sign-in-incomplete');
                const view = await entry.binding.tab.handBack(true, !entry.binding.tab.view().task);
                if (view.state !== 'returned') return problem('wallet-sign-in-incomplete');
                await this.finish(entry, 'ended');
            } finally {
                entry.busy = false;
            }
        } else if (id === 'handBackBrowserTab') return problem('browser-session-ended');
        else if (id === 'endBrowserSession') await this.finish(entry, 'ended');
        return ok(this.resource(entry));
    }

    /** Derive eligibility from the current host and the session that opened the protected Wallet tab. */
    private async desktopStatus(e: Entry): Promise<DesktopStatus> {
        if (e.desktop && this.desktopCurrent(e, e.desktop) && e.desktop.access)
            return { state: 'active', reason: null, leaseId: e.desktop.id, endsAt: new Date(e.desktop.endsAt).toISOString() };
        const unavailable = (reason: DesktopStatus['reason']): DesktopStatus => ({ state: 'unavailable', reason, leaseId: null, endsAt: null });
        if (!e.binding.target || !this.desktopHost?.current(e.binding.origin, e.binding.target)) return unavailable('not-pending');
        if (e.binding.tab.view().mode !== 'headful') return unavailable('headless');
        if (!e.tabReady || !e.socket || !this.desktopActor(e) || e.desktop || e.busy) return unavailable('busy');
        const tabs = await this.desktopReservations(e).catch(() => undefined);
        if (!tabs) return unavailable('busy');
        const reason = await this.desktopHost.computer.walletAvailability(tabs).catch(() => 'native-unavailable' as const);
        return reason ? unavailable(reason) : { state: 'available', reason: null, leaseId: null, endsAt: null };
    }

    /** Keep the existing tab and its already attached provider popup guarded throughout desktop control. */
    private async desktopReservations(e: Entry) {
        const root = await e.binding.tab.desktopReservation(e.grant);
        if (!root) return undefined;
        if (!e.popup || e.popup.over) return [root];
        const popup = await e.popup.desktopReservation(e.popupGrant!);
        return popup ? [root, popup] : undefined;
    }

    /** The browser socket owns the current authentication function, including revocation and expiry during a capture. */
    private desktopActor(e: Entry): boolean {
        const actor = e.authenticate?.();
        return Boolean(permitted(actor) && actor.sessionId === e.owner);
    }

    /** All routes and the native operation watchdog share the same fail-closed authorization. */
    private desktopCurrent(e: Entry, d: DesktopEntry): boolean {
        const now = Date.now();
        return !e.reason && e.desktop === d && !d.closing && now < d.endsAt && now - d.seenAt < DESKTOP_IDLE_MS &&
            Boolean(e.tabReady && e.socket && !e.socket.closed && this.desktopActor(e) && e.binding.tab.authorized(e.grant) &&
                (!e.popup || e.popup.over || e.popup.authorized(e.popupGrant!)) && e.binding.target && this.desktopHost?.current(e.binding.origin, e.binding.target));
    }

    /** Desktop API calls are independently bound to the private tab and the exact native lease token. */
    private async desktopRoute(id: string, e: Entry, actor: Actor, params: Readonly<Record<string, unknown>>, data: unknown, signal: AbortSignal): Promise<ContractResponse> {
        if (!this.desktopHost || !e.binding.target) return problem('capability-not-supported');
        if (e.reason || !e.binding.tab.authorized(e.grant)) return problem('browser-session-ended');
        if (id === 'getWalletDesktop') return ok(await this.desktopStatus(e));
        if (id === 'startWalletDesktop') {
            if (!actor.stepUpFresh) return problem('step-up-required');
            if (e.desktop || e.busy || e.desktopOpening) return problem('browser-busy');
            const opening = this.openDesktop(e, signal);
            e.desktopOpening = opening;
            try { return await opening; } finally { e.desktopOpening = undefined; }
        }
        const d = e.desktop;
        if (!d || d.id !== params.leaseId || !d.access) return problem('not-found');
        if (id === 'endWalletDesktop') {
            try { await this.finishDesktop(e); } catch { return problem('unavailable'); }
            return ok(await this.desktopStatus(e));
        }
        if (!this.desktopCurrent(e, d)) return problem('not-found');
        const now = Date.now();
        const capturing = id === 'getWalletDesktopFrame';
        if (d.pending || now - (capturing ? d.frameAt : d.inputAt) < (capturing ? 200 : 80)) return problem('browser-busy');
        if (capturing) d.frameAt = now; else d.inputAt = now;
        d.pending = true;
        try {
            const value = capturing ? await d.access.frame(signal) : await (async () => {
                const { frameId, input } = data as { frameId: string; input: Readonly<Record<string, unknown>> };
                await d.access!.input(frameId, computerCommand(input), signal);
                return { accepted: true };
            })();
            if (signal.aborted || !this.desktopCurrent(e, d)) return problem('not-found');
            d.seenAt = Date.now();
            return ok(value);
        } catch (error) { return problem(error instanceof WalletDesktopFrameStale ? 'browser-busy' : 'unavailable'); } // Never log native input or frame data.
        finally { d.pending = false; }
    }

    /** Explicitly reserve before allowing any desktop pixel or input. Do not steal focus from an open native dialog. */
    private async openDesktop(e: Entry, signal: AbortSignal): Promise<ContractResponse> {
        if (!e.tabReady || !e.socket || !this.desktopActor(e)) return problem('browser-busy');
        if (!e.binding.target || !this.desktopHost!.current(e.binding.origin, e.binding.target) || e.binding.tab.view().mode !== 'headful') return problem('unavailable');
        const now = Date.now();
        const d: DesktopEntry = { id: randomUUID(), endsAt: Math.min(now + DESKTOP_LIMIT_MS, e.opened + api.MAX_BROWSER_TAB_SESSION_MS), seenAt: now, inputAt: 0, frameAt: 0, pending: false, closing: false, unhold: [] };
        e.desktop = d;
        e.invalidateFrames?.();
        let opened = false;
        try {
            // A card capture can be adopting a provider popup. Let it keep that reservation, without sending a frame,
            // before taking native control. Also drain any browser input already dispatched.
            await Promise.all([e.tabInput, e.tabFrame]);
            const tabs = await this.desktopReservations(e);
            if (!tabs || signal.aborted || !this.desktopCurrent(e, d)) return problem('browser-busy');
            d.unhold.push(await e.binding.tab.holdForDesktop(e.grant));
            if (e.popup && !e.popup.over) d.unhold.push(await e.popup.holdForDesktop(e.popupGrant!));
            const access = await this.desktopHost!.computer.openWalletDesktop(d.id, tabs, () => this.desktopCurrent(e, d), async () => !signal.aborted && Boolean(await this.desktopReservations(e)));
            if (typeof access === 'string') return problem(access === 'busy' ? 'browser-busy' : 'unavailable');
            d.access = access;
            if (signal.aborted || !this.desktopCurrent(e, d)) return problem('browser-session-ended');
            opened = true;
            return ok({ state: 'active', reason: null, leaseId: d.id, endsAt: new Date(d.endsAt).toISOString() } satisfies DesktopStatus);
        } catch { return problem('unavailable'); }
        finally {
            if (!opened) await this.finishDesktop(e, true).catch(() => undefined);
        }
    }

    /** End desktop input and observation before unpausing tab frames. The Wallet request is untouched. */
    private async finishDesktop(e: Entry, openingSettled = false): Promise<void> {
        const d = e.desktop;
        if (!d) return;
        d.closing = true;
        if (d.finishing) return d.finishing;
        if (!d.access && e.desktopOpening && !openingSettled) return; // Opening rechecks closing, then cleans up before returning.
        d.finishing = (async () => {
            await d.access?.end();
            for (const release of d.unhold) release();
            e.invalidateFrames?.();
            if (e.desktop === d) e.desktop = undefined;
        })();
        try { await d.finishing; } finally { d.finishing = undefined; }
    }

    /** Closing or timing out leaves an unresolved Wallet request pending. */
    private async finish(e: Entry, reason: EndReason): Promise<void> {
        if (e.reason) return e.finishing;
        e.reason = reason;
        e.invalidateFrames?.();
        clearInterval(e.timer);
        e.socket?.sendText(JSON.stringify({ type: 'end', reason }));
        e.socket?.close(reason === 'protocol-error' ? 1008 : 1000);
        e.finishing = (async () => {
            await this.finishDesktop(e).catch(() => undefined);
            await e.desktopOpening;
            // If cleanup is indeterminate, keep the still-protected tab outside agent control.
            if (e.desktop) return;
            await Promise.allSettled([
                e.popup && e.popup.authorized(e.popupGrant ?? '') ? e.popup.endUse(e.binding.policy ? 'The manual browser tab was closed.' : END_EXPLANATIONS[reason]) : undefined,
                e.binding.tab.over || !e.binding.tab.authorized(e.grant) ? undefined : e.binding.tab.endUse(e.binding.policy ? 'The manual browser tab was closed.' : END_EXPLANATIONS[reason]),
            ]);
        })();
        await e.finishing;
        e.finishing = undefined;
    }

    /** Engine shutdown closes private tabs and invalidates a concurrent open. */
    public async close(): Promise<void> {
        this.generation++;
        await Promise.all([...(this.entry ? [this.finish(this.entry, 'engine-stopped')] : []), ...[...this.manual.values()].map(entry => this.finish(entry, 'engine-stopped'))]);
    }

    /** Accept an authenticated same-origin upgrade, then recheck access while sending frames or dispatching input. */
    public upgrade(id: string, request: IncomingMessage, socket: Duplex, authenticate: () => Actor | undefined): void {
        const actor = authenticate(),
            e = this.manual.get(id) ?? this.entry;
        if (!actor) return refuseUpgrade(socket, 401, 'Unauthorized');
        if (!permitted(actor)) return refuseUpgrade(socket, 403, 'Forbidden');
        if (!e || e.id !== id || e.owner !== actor.sessionId) return refuseUpgrade(socket, 404, 'Not Found');
        if (e.socket || e.reason || e.desktop || !e.binding.tab.authorized(e.grant)) return refuseUpgrade(socket, 409, 'Conflict');
        if (Date.now() >= e.attachBy || request.headers['sec-websocket-protocol'] !== api.LIVE_CHANNEL_SUBPROTOCOL)
            return refuseUpgrade(socket, 403, 'Forbidden');
        let version: BrowserChannelVersion | undefined,
            visible = false,
            seq = 0,
            width = 1280,
            height = 800,
            desiredWidth = 1280,
            desiredHeight = 800,
            inputCount = 0,
            windowAt = Date.now(),
            frames = false;
        let pending = 0,
            queue = Promise.resolve(),
            channel: ServerWebSocket | undefined,
            pump: NodeJS.Timeout | undefined;
        let lastOrigin: string | null | undefined,
            lastViewport = '',
            lastNavigation: RemoteTabNavigation | undefined,
            lastCaptureAt = 0,
            frameGeneration = 0;
        const credits = new Set<number>();
        const sentFrames = new Map<number, ShownFrame>();
        const ackedFrames = new Map<number, ShownFrame>();
        const invalidateFrames = () => {
            frameGeneration++;
            e.shown = undefined;
            sentFrames.clear();
            ackedFrames.clear();
        };
        const active = () => !e.reason && channel && !channel.closed && e.socket === channel;
        const desktopPastOpening = () => Boolean(e.desktop?.access || e.desktop?.closing);
        const send = (message: unknown) => {
            if (active()) channel!.sendText(JSON.stringify(message));
        };
        const allowed = (origin: string) => e.binding.policy ? e.binding.policy.allowed(origin) :
            !this.ownOrigin(origin) && (origin === e.binding.origin || SIGN_IN_PROVIDERS.has(origin) || this.additionalProviders.has(origin));
        const authorized = () => {
            const current = authenticate();
            if (permitted(current) && current.sessionId === e.owner) return true;
            void this.finish(e, 'revoked');
            return false;
        };
        const withinInputBudget = () => {
            const now = Date.now();
            if (now - windowAt >= 1000) {
                windowAt = now;
                inputCount = 0;
            }
            return ++inputCount <= api.MAX_LIVE_INPUT_PER_S;
        };
        const navigateStatus = (navigation: RemoteTabNavigation = NO_NAVIGATION) => {
            if ((version ?? 0) < WALLET_LIVE_BROWSER_VERSION || (lastNavigation?.canGoBack === navigation.canGoBack && lastNavigation?.canGoForward === navigation.canGoForward)) return;
            lastNavigation = navigation;
            send({ type: 'navigation', ...navigation });
        };
        const frame = async (): Promise<void> => {
            if (!active() || !authorized() || !version || !visible || frames || e.busy || e.desktop || credits.size >= api.MAX_UNACKED_FRAMES) return;
            if (channel!.pending > api.MAX_LIVE_SEND_BUFFER_BYTES) {
                await this.finish(e, 'protocol-error');
                return;
            }
            frames = true;
            lastCaptureAt = Date.now();
            let generation = frameGeneration;
            try {
                const root = e.binding.tab;
                if (e.popup?.over) {
                    e.popup = undefined;
                    invalidateFrames();
                    generation = frameGeneration;
                }
                if (!e.popup) {
                    const [popup] = await root.signInPopups();
                    if (popup) {
                        invalidateFrames();
                        generation = frameGeneration;
                        const child = await root.openSignInPopup(popup.targetId);
                        if (!active() || e.busy || desktopPastOpening()) {
                            await child.endUse();
                            return;
                        }
                        e.popup = child;
                        e.popupGrant = child.claim();
                        child.remoteAttached(e.popupGrant);
                    }
                }
                const tab = e.popup ?? root;
                const grant = e.popup ? e.popupGrant! : e.grant;
                if (e.binding.policy) {
                    const locations = await tab.manualNavigationOrigins(grant);
                    await Promise.all(locations.map(origin => e.binding.policy!.check(origin)));
                }
                const browserChrome = version !== undefined && version >= WALLET_LIVE_BROWSER_VERSION;
                if (!active() || e.busy || e.desktop || !authorized() || !visible || generation !== frameGeneration) return;
                if (browserChrome) await tab.remoteResize(grant, desiredWidth, desiredHeight);
                if (!active() || e.busy || e.desktop || !authorized() || !visible || generation !== frameGeneration) return;
                const snap = await tab.remoteFrame(grant, allowed, true, browserChrome);
                if (!active() || e.busy || e.desktop || !authorized() || !visible || generation !== frameGeneration) return;
                e.origin = snap.origin ?? null;
                if (lastOrigin !== e.origin) {
                    send(e.origin ? { type: 'navigated', origin: e.origin } : { type: 'blocked', origin: null, reason: 'origin-not-allowed' });
                    lastOrigin = e.origin;
                    invalidateFrames();
                }
                navigateStatus(snap.navigation);
                if (!browserChrome) e.shown = undefined;
                if (!snap.jpeg || !snap.origin || !snap.loader || !snap.width || !snap.height) return;
                if (browserChrome && (width !== snap.width || height !== snap.height)) invalidateFrames();
                width = snap.width;
                height = snap.height;
                if (lastViewport !== width + 'x' + height) {
                    lastViewport = width + 'x' + height;
                    send({ type: 'state', mode: 'controlling', agent: 'none', others: 1, viewport: { width, height } });
                }
                const encoded = api.encodeLiveMedia({ kind: 'tab-frame-jpeg', seq: ++seq, timestamp: Date.now(), payload: snap.jpeg });
                if (encoded.kind === 'ok') {
                    const shown = { origin: snap.origin, loader: snap.loader, width, height };
                    if (browserChrome) sentFrames.set(seq, shown);
                    else e.shown = shown;
                    credits.add(seq);
                    channel!.sendBinary(Buffer.from(encoded.bytes));
                }
            } catch {
                invalidateFrames();
                if (active() && !e.desktop) {
                    lastOrigin = null;
                    e.origin = null;
                    send({ type: 'blocked', origin: null, reason: 'browser-page' });
                    navigateStatus();
                }
            } finally {
                frames = false;
            }
        };
        const requestFrame = () => {
            if (e.tabFrame || e.desktop) return;
            e.tabFrame = frame().finally(() => { e.tabFrame = undefined; });
        };
        const receive = async (text: string): Promise<void> => {
            if (!active() || !authorized()) return;
            const m = parseWalletLiveBrowserMessage(text, version ?? 1);
            if (!m) return this.finish(e, 'protocol-error');
            if (!version) {
                if (m.type !== 'hello') return this.finish(e, 'protocol-error');
                version = agreeBrowserChannelVersion(m.versions);
                if (!version) return this.finish(e, 'protocol-error');
                e.tabReady = true;
                send({ type: 'hello', version });
                send({ type: 'state', mode: 'controlling', agent: 'none', others: 1, viewport: { width, height } });
                return;
            }
            switch (m.type) {
                case 'hello':
                    return this.finish(e, 'protocol-error');
                case 'end':
                    return this.finish(e, 'ended');
                case 'frame-ack': {
                    credits.delete(m.seq);
                    const shown = sentFrames.get(m.seq);
                    if (shown) {
                        sentFrames.delete(m.seq);
                        ackedFrames.set(m.seq, shown);
                        for (const id of ackedFrames.keys()) {
                            if (ackedFrames.size <= RECENT_ACKED_FRAMES) break;
                            ackedFrames.delete(id);
                        }
                    }
                    return;
                }
                case 'view':
                    visible = m.visible;
                    if (!visible) {
                        invalidateFrames();
                        return;
                    }
                    if (e.desktop) return;
                    if (version !== undefined && version >= WALLET_LIVE_BROWSER_VERSION) {
                        if (m.width !== desiredWidth || m.height !== desiredHeight) invalidateFrames();
                        desiredWidth = m.width;
                        desiredHeight = m.height;
                    } else {
                        await (e.popup ?? e.binding.tab).resize(e.popup ? e.popupGrant! : e.grant, { width: m.width, height: m.height, scale: 1 });
                    }
                    requestFrame();
                    return;
                case 'navigate': {
                    if (!withinInputBudget()) return this.finish(e, 'protocol-error');
                    if (!visible || e.busy || e.desktop) {
                        send({ type: 'navigation-refused', reason: 'unavailable' });
                        return;
                    }
                    e.busy = true;
                    invalidateFrames();
                    try {
                        await e.tabFrame;
                        if (!active() || !authorized()) return;
                        const tab = e.popup ?? e.binding.tab;
                        if (e.binding.policy) {
                            const origins = m.action === 'go' ? (URL.canParse(m.url) ? [new URL(m.url).origin] : []) : await tab.manualNavigationOrigins(e.popup ? e.popupGrant! : e.grant);
                            await Promise.all(origins.map(origin => e.binding.policy!.check(origin)));
                        }
                        const result = await tab.remoteNavigate(
                            e.popup ? e.popupGrant! : e.grant, m.action, m.action === 'go' ? m.url : undefined,
                            allowed, () => Boolean(active()) && !e.desktop && authorized(),
                        );
                        if (result !== 'ok') send({ type: 'navigation-refused', reason: result });
                    } finally {
                        e.busy = false;
                        requestFrame();
                    }
                    return;
                }
                case 'clipboard': {
                    if (!withinInputBudget()) return this.finish(e, 'protocol-error');
                    const shown = ackedFrames.get(m.frame);
                    const generation = frameGeneration;
                    const current = () => Boolean(active()) && visible && !e.busy && !e.desktop && generation === frameGeneration && authorized();
                    if (!shown || !allowed(shown.origin) || !current()) { send(clipboardReply(m.id, { status: 'blocked' })); return; }
                    const tab = e.popup ?? e.binding.tab;
                    const pending = tab.remoteClipboard(e.popup ? e.popupGrant! : e.grant, shown, m.action,
                        m.action === 'paste' ? m.text : undefined, current);
                    const drained = pending.then(result => result.status === 'ok');
                    e.tabInput = drained;
                    try {
                        const result = await pending;
                        if (current()) send(clipboardReply(m.id, result));
                    } finally { if (e.tabInput === drained) e.tabInput = undefined; }
                    return;
                }
                case 'input': {
                    if (!withinInputBudget()) return this.finish(e, 'protocol-error');
                    const tab = e.popup ?? e.binding.tab;
                    const shown = m.frame === undefined ? e.shown : ackedFrames.get(m.frame);
                    if (!visible || e.busy || e.desktop || !shown || !allowed(shown.origin)) {
                        send({ type: 'input-refused', reason: 'blocked' });
                        return;
                    }
                    if (m.event.kind !== 'key' && (m.event.x >= shown.width || m.event.y >= shown.height)) {
                        send({ type: 'input-refused', reason: 'outside-viewport' });
                        return;
                    }
                    const input = remoteInput(m.event);
                    const generation = frameGeneration;
                    const sending = tab.remoteInput(
                        e.popup ? e.popupGrant! : e.grant,
                        shown,
                        input.method,
                        input.params,
                        () => Boolean(active()) && !e.busy && !e.desktop && generation === frameGeneration && authorized(),
                    );
                    e.tabInput = sending;
                    try {
                        if (!(await sending)) send({ type: 'input-refused', reason: 'blocked' });
                    } finally { e.tabInput = undefined; }
                }
            }
        };
        channel = acceptWebSocket(
            request,
            socket,
            {
                onText: (text) => {
                    // Closing a popup may write its last command and the WebSocket close frame together. Accept an
                    // explicit end directly, before the queued input drain can observe a disconnected socket.
                    if (version && text === '{"type":"end"}' && active() && authorized()) {
                        void this.finish(e, 'ended');
                        return;
                    }
                    if (++pending > api.MAX_LIVE_INPUT_PER_S * 2) {
                        void this.finish(e, 'protocol-error');
                        return;
                    }
                    queue = queue
                        .then(() => receive(text))
                        .catch(() => this.finish(e, 'protocol-error'))
                        .finally(() => {
                            pending--;
                        });
                },
                onBinary: () => {
                    void this.finish(e, 'protocol-error');
                },
                onClose: () => {
                    clearInterval(pump);
                    if (e.socket === channel) {
                        e.socket = undefined;
                        e.authenticate = undefined;
                        e.tabReady = false;
                        invalidateFrames();
                        e.invalidateFrames = undefined;
                        e.attachBy = Date.now() + api.LIVE_SESSION_ATTACH_MS;
                        void this.finishDesktop(e).catch(() => undefined).finally(() => {
                            if (!e.socket && !e.desktop && e.binding.tab.authorized(e.grant)) e.binding.tab.viewerDetached(e.grant);
                        });
                    }
                },
            },
            api.MAX_LIVE_CONTROL_MESSAGE_BYTES,
            api.LIVE_CHANNEL_SUBPROTOCOL,
        );
        if (!channel) return;
        e.socket = channel;
        e.authenticate = authenticate;
        e.invalidateFrames = invalidateFrames;
        e.binding.tab.remoteAttached(e.grant);
        pump = setInterval(() => {
            if (!version && Date.now() >= e.attachBy) void this.finish(e, 'not-attached');
            else if (Date.now() - lastCaptureAt >= (version !== undefined && version >= WALLET_LIVE_BROWSER_VERSION ? 100 : 210)) requestFrame();
        }, 55);
        pump.unref();
    }
}
