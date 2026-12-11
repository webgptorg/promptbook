import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { PtbkError, errorMessage } from '../common/errors.js';
import { ensureDirectory, pathExists } from '../common/fs.js';
import { shortId } from '../common/ids.js';
import { which } from '../common/process.js';
import { MIGRATED_BROWSER_NAME } from '../project/migrations.js';
import { describeProfileSource, type BrowserToolRecord, type BrowserVariant } from '../tools/model.js';
import type { Project } from '../project/workspace.js';
import type { BrowserDetailView } from '../engine/snapshot.js';
import type { ControlOutcome } from '../service/actions.js';
import { createRedactor } from '../common/redact.js';
import { promptbookAppData } from '../common/app-data.js';
import { protectDesktop, walletDesktopBlocked } from '../computer/protection.js';
import { BrowserRecorder, type ScreencastPort } from './recording.js';
import { BROWSER_STARTUP_TIMEOUT_MS, BrowserPools, profileOwnerPid, type PoolRecord } from './pool.js';
import { TabReservations } from './tab-reservations.js';
import { parseKeyPress, type KeyPress } from './input.js';
import { CAPTCHA_GUIDANCE, PENDING_CAPTCHA_SCRIPT } from './verification.js';
import { GMAIL_ORIGIN, gmailLoginSearch, gmailMailboxScript, gmailResultsScript, gmailThreadScript, loginSenderDomain, selectLoginEmailCode, type LoginEmail } from './email-code.js';
import { progressiveDelay, WAITING_POLICIES } from '../engine/progressive-waiting.js';
import {
    MAX_PAGE_TEXT,
    clearLoginFieldsScript,
    elementObjectScript,
    elementPointScript,
    entryContentScript,
    entryTargetScript,
    focusForEntryScript,
    focusLoginFieldScript,
    followSignInLinkScript,
    isFileInputScript,
    loginFormScript,
    programmaticClickScript,
    readPageScript,
    setValueScript,
    staySignedInScript,
    submitFormScript,
    submitLoginScript,
    viewportScript,
    type LoginScan,
    type PageReading,
    newPasswordFormScript,
    type NewPasswordScan,
} from './page-scripts.js';
import { fieldAnswers, originMatches, type EmailCodeChallenge, type EmailCodeLookup, type NewPasswordAttempt, type SignInAttempt, type SignInCredentials, type SignInPage } from '../wallet/wallet.js';

/**
 * Window size of a headless browser (a desktop layout, as a person at a desktop sees websites).
 */
const HEADLESS_WINDOW_SIZE = '1280,900';

/**
 * Pause after a click or upload for the page to react.
 */
const ACTION_SETTLE_MS = 1000;

/**
 * How often a login scan of a still-loading or empty page is repeated after a submission before it counts as such.
 */
const BLANK_RESCANS = 6;

/**
 * Pause after hovering, scrolling or pressing keys.
 */
const HOVER_SETTLE_MS = 500;

/**
 * Pause after typing.
 */
const TYPE_SETTLE_MS = 300;

/**
 * Pause after submitting (and around secret entry, so the recording gap covers it).
 */
const SUBMIT_SETTLE_MS = 1500;

/**
 * A sign-in that now waits for an approval in the service's app or on another device (not yet signed in).
 */
const APPROVAL_ASKED: SignInAttempt = { result: 'challenge', note: 'the site asks to approve this sign-in in its app or on another device' };

/**
 * A login page with an unsolved CAPTCHA: the website decides about the login only after it is solved.
 */
const CAPTCHA_ASKED: SignInAttempt = { result: 'challenge', captcha: true, note: 'the site asks to solve a CAPTCHA' };

/**
 * Upper bound of repeated key presses in one call.
 */
const MAX_KEY_REPEAT = 100;

/**
 * Upper bound of an agent's page script or raw DevTools command.
 */
const SCRIPT_TIMEOUT_MS = 60_000;

/**
 * Tallest full-page screenshot (taller pages are cut).
 */
const MAX_SCREENSHOT_HEIGHT = 16_000;

/**
 * Pressed-button bit of each mouse button in DevTools mouse events.
 */
const MOUSE_BUTTONS = { left: 1, right: 2, middle: 4 } as const;

/**
 * Bounded automatic launch attempts before a failure becomes a visible blocker.
 */
const LAUNCH_ATTEMPTS = 3;

/**
 * Candidate executables of each browser adapter per platform (in preference order).
 */
function browserCandidates(variant: BrowserVariant): { paths: string[]; names: string[] } {
    const chrome = { mac: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'], win: [join('Google', 'Chrome', 'Application', 'chrome.exe')], names: ['google-chrome', 'google-chrome-stable', 'chrome'] };
    const chromium = { mac: ['/Applications/Chromium.app/Contents/MacOS/Chromium'], win: [join('Chromium', 'Application', 'chrome.exe')], names: ['chromium', 'chromium-browser'] };
    const edge = { mac: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'], win: [join('Microsoft', 'Edge', 'Application', 'msedge.exe')], names: ['microsoft-edge', 'microsoft-edge-stable', 'msedge'] };
    const brave = { mac: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'], win: [] as string[], names: [] as string[] };
    // CHROME prefers Google Chrome and accepts another installed Chrome-compatible browser when it is absent.
    const groups = variant === 'CHROMIUM' ? [chromium] : variant === 'EDGE' ? [edge] : [chrome, chromium, edge, brave];
    const roots = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean) as string[];
    const paths = groups.flatMap((group) => (process.platform === 'darwin' ? group.mac : process.platform === 'win32' ? roots.flatMap((root) => group.win.map((relative) => join(root, relative))) : []));
    return { paths, names: groups.flatMap((group) => group.names) };
}

/**
 * Locates the executable of a browser tool (its explicit executable, `CHROME_PATH`, standard locations, PATH).
 *
 * @private project browser
 */
export async function findBrowserExecutable(tool: Pick<BrowserToolRecord, 'variant' | 'executable'>, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
    const configured = tool.executable ?? env.CHROME_PATH;
    if (configured) return (await pathExists(configured)) ? configured : await which(configured, env);
    const candidates = browserCandidates(tool.variant);
    for (const candidate of candidates.paths) if (await pathExists(candidate)) return candidate;
    for (const name of candidates.names) {
        const found = await which(name, env);
        if (found) return found;
    }
    return undefined;
}

export { promptbookAppData };

/**
 * The dedicated Promptbook-managed browser profile shared by this user's projects (not the user's own Chrome profile).
 *
 * @private project browser
 */
export function globalBrowserProfile(env: NodeJS.ProcessEnv = process.env): string {
    return join(promptbookAppData(env), 'browser-profile');
}

/**
 * The user's ordinary Chrome user-data directory on this platform.
 *
 * @private project browser
 */
export function userChromeProfile(env: NodeJS.ProcessEnv = process.env): string {
    if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
    if (process.platform === 'win32') return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Google', 'Chrome', 'User Data');
    return join(homedir(), '.config', 'google-chrome');
}

/**
 * Resolves the profile directory of a browser tool at runtime: the managed global profile (per OS user), an isolated
 * project profile in `.ptbk/` (separate per instance), the user's Chrome profile, or a custom path (relative paths
 * resolve against the project).
 *
 * @private project browser
 */
export function browserProfileDirectory(project: Project, tool: Pick<BrowserToolRecord, 'name' | 'profile'>, env: NodeJS.ProcessEnv = process.env): string {
    switch (tool.profile.source) {
        case 'MANAGED_GLOBAL':
            return tool.profile.path ? resolve(promptbookAppData(env), tool.profile.path) : globalBrowserProfile(env);
        case 'PROJECT':
            // The first (migrated) browser keeps the historical location so existing sessions survive.
            return tool.profile.path ? resolve(project.root, tool.profile.path) : tool.name === MIGRATED_BROWSER_NAME ? project.runtime.browserProfile : join(project.runtime.root, 'browser-profiles', tool.name);
        case 'USER_EXISTING':
            return tool.profile.path ? resolve(tool.profile.path) : userChromeProfile(env);
        case 'CUSTOM':
            return resolve(project.root, tool.profile.path ?? '.');
    }
}

/**
 * Checks whether a browser process currently holds a profile (Chrome's singleton lock).
 *
 * @private project browser
 */
export const profileOwner = profileOwnerPid;

/**
 * Whether a graphical display is available for a visible window.
 */
function hasDisplay(env: NodeJS.ProcessEnv): boolean {
    if (process.platform !== 'linux') return true;
    return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

/**
 * One open page (tab) of a browser.
 *
 * @private project browser
 */
export type BrowserTab = { readonly targetId: string; readonly title: string; readonly url: string };

/**
 * What a pointer action aims at: a numbered element from the last page reading or viewport coordinates.
 *
 * @private project browser
 */
export type PointerTarget = { readonly ref?: number; readonly x?: number; readonly y?: number; readonly force?: boolean };

/**
 * Mouse button and modifiers of a click.
 *
 * @private project browser
 */
export type ClickOptions = { readonly button?: keyof typeof MOUSE_BUTTONS; readonly clickCount?: number; readonly modifiers?: number };

/**
 * Viewport and document size in CSS pixels.
 */
type Viewport = { width: number; height: number; scale: number; pageWidth: number; pageHeight: number; scrollX: number; scrollY: number };

/**
 * Target of text entry as the page reports it.
 */
type EntryTarget = { missing?: boolean; kind: 'text' | 'value' | 'file'; secret: boolean; singleLine: boolean; focused?: boolean; description?: string; visible?: boolean; x?: number; y?: number; covered?: string };

/**
 * Waits for a while.
 */
function delay(milliseconds: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * Bounds an operation that a page or the agent's own command could otherwise keep pending.
 */
async function withTimeout<T>(operation: Promise<T>, milliseconds: number, label: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([operation, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new PtbkError(`${label} did not finish within ${milliseconds / 1000}s.`, { kind: 'technical' })), milliseconds)))]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Cuts long text for an agent with a visible note.
 */
function truncate(text: string, limit: number): string {
    return text.length > limit ? `${text.slice(0, limit)}\n… (${text.length - limit} more characters)` : text;
}

/**
 * The error of a ref that no longer points to an element of the current page.
 */
function staleReference(ref: number): PtbkError {
    return new PtbkError(`No element with ref ${ref} on the current page; call browser_read again (refs change when the page changes).`, { kind: 'usage' });
}

/**
 * Minimal Chrome DevTools Protocol connection (Node's built-in WebSocket).
 */
class CdpConnection {
    private nextId = 1;
    private readonly pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void; sessionId?: string }>();
    private readonly listeners = new Set<(message: Record<string, unknown>) => void>();
    private readonly closeListeners = new Set<() => void>();

    private constructor(private readonly socket: WebSocket) {
        socket.addEventListener('message', (event) => {
            const message = JSON.parse(String(event.data)) as Record<string, unknown>;
            if (typeof message.id === 'number') {
                const entry = this.pending.get(message.id);
                this.pending.delete(message.id);
                if (!entry) return;
                if (message.error) entry.reject(new Error(String((message.error as { message?: string }).message ?? 'CDP error')));
                else entry.resolve((message.result ?? {}) as Record<string, unknown>);
            } else for (const listener of this.listeners) listener(message);
        });
        socket.addEventListener('close', () => {
            for (const entry of this.pending.values()) entry.reject(new Error('The browser connection closed.'));
            this.pending.clear();
            for (const listener of [...this.closeListeners]) listener();
        });
    }

    /** Opens a connection. */
    public static async open(url: string, timeoutMs = 30_000): Promise<CdpConnection> {
        const socket = new WebSocket(url);
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                reject(new Error('The browser did not accept its DevTools WebSocket connection in time.'));
                socket.close();
            }, timeoutMs);
            socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
            socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`Cannot connect to the browser at ${url}.`)); }, { once: true });
        });
        return new CdpConnection(socket);
    }

    /** Sends a command. */
    public send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject, ...(sessionId ? { sessionId } : {}) });
            this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
        });
    }

    /** Waits for one of the events (bounded); resolves with its parameters, or `undefined` on timeout. */
    public waitFor(method: string | readonly string[], timeoutMs: number, sessionId?: string): Promise<Record<string, unknown> | undefined> {
        const methods = typeof method === 'string' ? [method] : method;
        return new Promise((resolve) => {
            const timer = setTimeout(() => done(undefined), timeoutMs);
            const listener = (message: Record<string, unknown>): void => {
                if (typeof message.method === 'string' && methods.includes(message.method) && (!sessionId || message.sessionId === sessionId)) done((message.params ?? {}) as Record<string, unknown>);
            };
            const self = this;
            function done(params: Record<string, unknown> | undefined): void {
                clearTimeout(timer);
                self.listeners.delete(listener);
                resolve(params);
            }
            this.listeners.add(listener);
        });
    }

    /** Subscribes to protocol events; returns the unsubscribe function. */
    public on(listener: (message: Record<string, unknown>) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Notifies when the connection closes (browser exit or crash); returns the unsubscribe function. */
    public onClose(listener: () => void): () => void {
        this.closeListeners.add(listener);
        return () => this.closeListeners.delete(listener);
    }

    /** Commands of one session still waiting for their result (an operation in flight on that tab). */
    public pendingFor(sessionId: string): number {
        let count = 0;
        for (const entry of this.pending.values()) if (entry.sessionId === sessionId) count++;
        return count;
    }

    /** Closes the socket (an intentional close does not notify close listeners). */
    public close(): void {
        this.closeListeners.clear();
        this.socket.close();
    }
}

/**
 * The DevTools protocol connection of an engine's shared browser as the tab-control session uses it.
 *
 * @private project browser
 */
export type CdpLink = Pick<CdpConnection, 'send' | 'on' | 'waitFor' | 'onClose' | 'pendingFor'>;

/**
 * How long the set of user-controlled tabs of a profile is reused before it is read again (every engine sharing the
 * profile notices a new reservation within this bound; control starts only after it).
 *
 * @private project browser
 */
export const RESERVATION_CACHE_MS = 300;

/**
 * How often a connected engine checks the profile's tab reservations between its tasks' actions.
 */
const RESERVATION_WATCH_MS = 1_000;

/**
 * Observed health of one named browser's connection (engine-owned diagnosis and recovery; never inferred from
 * configuration).
 *
 * @private project browser
 */
export type BrowserHealth = {
    state: BrowserDetailView['state'];
    checkedAt?: string;
    profilePath?: string;
    actualMode?: 'headless' | 'headful';
    executable?: string;
    ownership: BrowserDetailView['ownership'];
    lastFailure?: BrowserDetailView['lastFailure'];
    recovery: NonNullable<BrowserDetailView['recovery']>;
    lastAction?: BrowserDetailView['lastAction'];
};

/**
 * The effective configuration of one browser tool as the service resolves it.
 *
 * @private project browser
 */
export type BrowserTarget = {
    /** Effective record (the saved one with this invocation's temporary overrides). */
    readonly tool: BrowserToolRecord;
    /** Temporary invocation overrides change it (the saved record stays in ptbk.json). */
    readonly overridden: boolean;
};

/**
 * One named browser tool of this engine: its connection to the shared browser process of the tool's actual profile
 * (a [browser pool](pool.ts) that other project engines may use too) and the tabs of this engine's active tasks. The
 * engine connects eagerly at startup; pause keeps the connection; stopping disconnects only this engine (the last
 * managed disconnection closes the process). Restart and kill act on the shared process and so on every connected
 * engine. A connection keeps the configuration it was made with while tasks use it (retained use).
 *
 * @private project browser
 */
export class ProjectBrowser {
    private connection?: CdpConnection;
    /** The pool record this connection was made through (process, endpoint, actual mode). */
    private record?: PoolRecord;
    /** Profile directory of the current connection. */
    private connectedProfile?: string;
    private note?: string;
    /** Configuration the connection was made with. */
    private connectedWith?: BrowserToolRecord;
    /**
     * The old configuration revision this instance keeps once the fleet retired it (changed profile, disabled or
     * removed tool): it serves only the tasks that acquired it and is never offered to a new acquisition.
     */
    private retiredWith?: BrowserToolRecord;
    /** A connection in progress (concurrent automatic/manual attempts share it). */
    private connecting?: Promise<CdpConnection>;
    /** Observed health, diagnostics and recovery. */
    private health: BrowserHealth = { state: 'not-started', ownership: { state: 'unknown' }, recovery: { attempts: 0, state: 'idle' } };
    /** Tabs of this engine's active tasks, by task scope. */
    private readonly sessions = new Map<string, TaskBrowser>();
    /** The shared browser-control boundary of the profile (user-controlled tabs of every connected engine). */
    public readonly reservations: TabReservations;
    /** The user-controlled tabs as last read (briefly reused). */
    private reservedCache?: { readonly at: number; readonly profile: string; readonly tabs: ReadonlySet<string> };
    /** Called before this engine disconnects (user-controlled tabs are closed rather than left to another engine). */
    public beforeDisconnect?: () => Promise<void>;
    /** Checks the shared reservations while connected. */
    private reservationWatch?: NodeJS.Timeout;

    public constructor(
        private readonly project: Project,
        /** Name of the browser tool this instance serves. */
        public readonly name: string,
        private readonly target: () => BrowserTarget | undefined,
        private readonly env: NodeJS.ProcessEnv,
        /** Publishes health changes to every view. */
        private readonly onChange: () => void = () => undefined,
        private readonly recordingEnabled: () => boolean = () => true,
        private readonly pools: BrowserPools = new BrowserPools(env),
        /** This engine's identity in the pool. */
        public readonly instanceId: string = `pid-${process.pid}`,
    ) {
        this.reservations = new TabReservations(env);
    }

    /** The project directory of this engine. */
    public get projectRoot(): string {
        return this.project.root;
    }

    /** The actual profile directory of the current connection. */
    public get profile(): string | undefined {
        return this.connectedProfile;
    }

    /**
     * Tabs of this profile a user controls now, across every engine connected to it (reused for a short bound, so
     * every engine notices a new reservation before the user's control starts).
     */
    public async reservedTabs(): Promise<ReadonlySet<string>> {
        const profile = this.connectedProfile;
        if (!profile) return new Set();
        const cached = this.reservedCache;
        if (cached && cached.profile === profile && Date.now() - cached.at < RESERVATION_CACHE_MS) return cached.tabs;
        const tabs = new Set((await this.reservations.list(profile).catch(() => [])).map((entry) => entry.targetId));
        this.reservedCache = { at: Date.now(), profile, tabs };
        return tabs;
    }

    /** Forgets the cached reservations (this engine just changed one). */
    public invalidateReservations(): void {
        this.reservedCache = undefined;
    }

    /** The open tabs of the shared browser with the task of this engine working in each (for choosing a tab to control). */
    public async pages(): Promise<Array<BrowserTab & { readonly task?: string; readonly reserved: boolean }>> {
        const connection = await this.connect();
        const pages = await listPages(connection);
        const profile = this.connectedProfile;
        const reservations = new Map((profile ? await this.reservations.list(profile) : []).map((entry) => [entry.targetId, entry.purpose]));
        // A protected mail search or message can put mailbox details and the code itself in a tab's URL or title.
        return pages.filter((page) => reservations.get(page.targetId) !== 'internal-wallet')
            .map((page) => ({ ...page, ...(this.ownerOf(page.targetId) ? { task: this.ownerOf(page.targetId)!.scope } : {}), reserved: reservations.has(page.targetId) }));
    }

    /** Observe one still agent-owned tab without selecting, resizing or interacting with it. Never observe a human lease. */
    public async watchFrame(targetId: string, taskKey: string, allowed: (origin: string) => boolean): Promise<{ origin?: string; loader?: string; width?: number; height?: number; jpeg?: Buffer }> {
        const connection = this.connection;
        const profile = this.profile;
        const owner = this.ownerOf(targetId);
        const privacy = owner?.viewerPrivacy();
        const unreserved = async (): Promise<boolean> => Boolean(connection && profile && owner && privacy !== undefined && owner.scope === taskKey &&
            this.connection === connection && this.profile === profile && this.ownerOf(targetId) === owner && owner.viewerPrivacy() === privacy &&
            !(await this.reservations.protectedFromWatcher(profile, targetId)));
        if (!connection || !(await unreserved())) return {};
        let sessionId: string | undefined;
        const document = async (): Promise<{ origin: string; loader: string } | undefined> => {
            const tree = await connection.send('Page.getFrameTree', {}, sessionId);
            const frame = (tree.frameTree as { frame?: { url?: string; loaderId?: string; unreachableUrl?: string } } | undefined)?.frame;
            if (!frame?.url || !frame.loaderId || frame.unreachableUrl || !URL.canParse(frame.url)) return undefined;
            const url = new URL(frame.url);
            if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !allowed(url.origin)) return undefined;
            return { origin: url.origin, loader: frame.loaderId };
        };
        try {
            sessionId = String((await connection.send('Target.attachToTarget', { targetId, flatten: true })).sessionId);
            const before = await document();
            if (!before || !(await unreserved())) return {};
            const metrics = await connection.send('Page.getLayoutMetrics', {}, sessionId);
            const viewport = metrics.cssVisualViewport as { pageX: number; pageY: number; clientWidth: number; clientHeight: number } | undefined;
            if (!viewport) return {};
            const width = Math.round(viewport.clientWidth), height = Math.round(viewport.clientHeight);
            if (width < 1 || height < 1 || width > 16384 || height > 16384 || !Number.isFinite(width + height)) return {};
            const scale = Math.min(1, 1200 / width, 900 / height);
            let jpeg: Buffer | undefined;
            for (const factor of [1, 0.6, 0.35]) {
                if (!(await unreserved())) return {};
                const shot = await connection.send('Page.captureScreenshot', { format: 'jpeg', quality: 55, captureBeyondViewport: false, clip: { x: viewport.pageX, y: viewport.pageY, width, height, scale: scale * factor } }, sessionId);
                if (typeof shot.data !== 'string' || shot.data.length > 87_368) continue;
                const image = Buffer.from(shot.data, 'base64');
                if (image.length && image.length <= 65_536 - 13) { jpeg = image; break; }
            }
            const after = await document();
            return after?.origin === before.origin && after.loader === before.loader && (await unreserved()) ? { ...before, width, height, jpeg } : {};
        } catch {
            return {};
        } finally {
            if (sessionId) await connection.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
        }
    }

    /** The task of this engine working in a tab. */
    public ownerOf(targetId: string): TaskBrowser | undefined {
        return [...this.sessions.values()].find((session) => session.ownTabs.has(targetId));
    }

    /** The connection the tab-control session uses. */
    public async link(): Promise<CdpLink> {
        return await this.connect();
    }

    /** A user handed a tab back: tasks that gave it up are told to revalidate it before acting on it. */
    public handedBack(targetId: string, url: string | undefined, reclaimFor?: string): void {
        this.invalidateReservations();
        for (const session of this.sessions.values()) session.returned(targetId, url, reclaimFor === session.scope);
    }

    /**
     * The agent operation in flight on a tab, if any: its task's session still waits for DevTools results there (the
     * user's control starts at the next safe boundary).
     */
    public busyOn(targetId: string): boolean {
        const owner = this.ownerOf(targetId);
        const sessionId = owner?.currentSession(targetId);
        return Boolean(sessionId && this.connection?.pendingFor(sessionId));
    }

    /**
     * Configuration of the next use: a retired revision keeps its own; otherwise the saved one (a saved change is never
     * postponed until tasks release the browser: the fleet retires a connection whose profile no longer matches).
     */
    private config(): BrowserToolRecord | undefined {
        return this.retiredWith ?? this.target()?.tool;
    }

    /** Whether active tasks of this engine have tabs or an attached recorder in this browser. */
    public get inUse(): boolean {
        return this.sessions.size > 0;
    }

    /** Whether a task of this engine acquired this browser through an agent call (it keeps this revision until it ends). */
    public get held(): boolean {
        return [...this.sessions.values()].some((session) => session.acquired);
    }

    /** Scopes of the tasks that acquired this browser. */
    public get holders(): string[] {
        return [...this.sessions.values()].filter((session) => session.acquired).map((session) => session.scope);
    }

    /** Whether this is a retired old revision that only the tasks which acquired it still use. */
    public get retained(): boolean {
        return Boolean(this.retiredWith);
    }

    /** The configuration revision a retired instance keeps. */
    public get retainedRecord(): BrowserToolRecord | undefined {
        return this.retiredWith;
    }

    /**
     * Retires this instance: it keeps the configuration it connected with (or would have), serves only the tasks that
     * acquired it and ends the merely attached sessions of other tasks, which acquire the new revision at their first use.
     */
    public async retire(): Promise<void> {
        this.retiredWith ??= this.connectedWith ?? this.target()?.tool;
        for (const [scope, session] of [...this.sessions]) {
            if (session.acquired) continue;
            this.sessions.delete(scope);
            await session.release().catch(() => undefined);
        }
        this.onChange();
    }

    /** Re-reads the shared process's pool record (other engines joining or leaving) for diagnostics. */
    public async refreshPool(): Promise<void> {
        if (!this.connection || !this.connectedProfile) return;
        const record = await this.pools.read(this.connectedProfile).catch(() => undefined);
        if (record && record.pid === this.record?.pid) {
            this.record = record;
            this.onChange();
        }
    }

    /** Whether this engine is connected. */
    public get connected(): boolean {
        return Boolean(this.connection);
    }

    /** Whether the connected browser shows windows a person can use (not headless). */
    public get headful(): boolean {
        return Boolean(this.connection) && this.health.actualMode === 'headful';
    }

    /** The headless-fallback note shown with page readings. */
    public get modeNote(): string | undefined {
        return this.note;
    }

    /** The DevTools endpoint of the shared process. */
    public get devtools(): { readonly port: number; readonly webSocket: string } | undefined {
        return this.record ? { port: this.record.port, webSocket: this.record.webSocket } : undefined;
    }

    /** Updates the observed health and notifies the views. */
    private setHealth(changes: Partial<BrowserHealth>): void {
        this.health = { ...this.health, ...changes, checkedAt: new Date().toISOString() };
        this.onChange();
    }

    /** Records a real launch/connection failure with redacted evidence. */
    private recordFailure(error: unknown): void {
        const redact = createRedactor();
        const details = error instanceof PtbkError ? error.details : undefined;
        this.setHealth({ lastFailure: { at: new Date().toISOString(), summary: redact(errorMessage(error)), evidence: details?.reason ? redact(details.reason) : undefined } });
    }

    /**
     * The browser as the engine sees it: effective profile source and resolved path, requested/actual mode, health,
     * the engines connected to the shared process, this engine's task tabs, the last failure and recovery. A profile
     * path is diagnostic data, never permission to read its contents.
     */
    public inspect(): BrowserDetailView {
        const target = this.target();
        const saved = target?.tool;
        const effective = this.config() ?? saved;
        const profilePath = effective ? browserProfileDirectory(this.project, effective, this.env) : '';
        const savedPath = saved ? browserProfileDirectory(this.project, saved, this.env) : undefined;
        const retained = this.retained;
        return {
            name: this.name,
            variant: effective?.variant ?? 'CHROME',
            isEnabled: retained ? false : (saved?.isEnabled ?? false),
            source: effective?.profile.source ?? 'MANAGED_GLOBAL',
            sourceLabel: effective ? describeProfileSource(effective.profile.source, effective.profile.path) : 'not configured',
            profilePath,
            savedProfile: target?.overridden ? 'overridden for this process (command-line flags); the saved tool stays in ptbk.json' : undefined,
            pending: retained
                ? saved?.isEnabled
                    ? `Draining: the tasks that acquired this old configuration finish with it; new acquisitions already use the saved configuration${savedPath && savedPath !== profilePath ? ` (profile ${savedPath})` : ''}.`
                    : 'Draining: this tool was disabled or removed; the tasks that acquired it finish with it, no new selection uses it.'
                : undefined,
            retained: retained || undefined,
            inUse: this.inUse || undefined,
            mode: { requested: effective?.isHeadless === false ? 'headful' : 'headless', actual: this.connection ? this.health.actualMode : undefined, note: this.note },
            executable: this.health.executable,
            state: this.health.state,
            pid: this.connection ? this.record?.pid : undefined,
            ownership: this.health.ownership,
            lastFailure: this.health.lastFailure,
            recovery: this.health.recovery,
            lastAction: this.health.lastAction,
            checkedAt: this.health.checkedAt,
            ...(this.record && this.connection ? { connections: Object.values(this.record.connections).map((connection) => ({ project: connection.project, instanceId: connection.instanceId, since: connection.since, self: connection.instanceId === this.instanceId })) } : {}),
            ...(this.sessions.size ? { tabs: [...this.sessions.values()].map((session) => ({ task: session.scope, url: session.url })) } : {}),
        };
    }

    /** Records the outcome of a manual browser action. */
    private acted(action: string, state: NonNullable<BrowserHealth['lastAction']>['state'], outcome: string): ControlOutcome {
        this.setHealth({ lastAction: { action, at: new Date().toISOString(), outcome, state } });
        return { action: `browser-${action}`, outcome, applied: state !== 'failed', completed: state === 'succeeded' };
    }

    /**
     * Diagnostic recheck (no launch, no change): browser executable, profile, the shared process and its connected
     * engines, a browser Promptbook did not start holding the profile, and this engine's live connection.
     */
    public async recheck(): Promise<ControlOutcome> {
        const tool = this.config();
        if (!tool) return this.acted('recheck', 'failed', `The browser tool "${this.name}" is no longer configured.`);
        const findings: string[] = [];
        const executable = await findBrowserExecutable(tool, this.env);
        findings.push(executable ? `browser ${executable}` : `no ${tool.variant === 'CHROME' ? 'Chrome-compatible' : tool.variant} browser installed`);
        const profile = browserProfileDirectory(this.project, tool, this.env);
        const source = tool.profile.source;
        const exists = await pathExists(profile);
        findings.push(exists ? `profile ${profile}` : source === 'USER_EXISTING' || source === 'CUSTOM' ? `profile ${profile} does not exist` : `profile ${profile} is created on first use`);
        const record = await this.pools.read(profile);
        const holder = await profileOwnerPid(profile);
        const external = holder && holder !== record?.pid ? holder : undefined;
        if (record) findings.push(`shared process PID ${record.pid} with ${Object.keys(record.connections).length} connected engine(s)`);
        if (external) findings.push(`profile in use by a browser Promptbook did not start (PID ${external})`);
        const ownership: BrowserDetailView['ownership'] = this.connection ? { state: 'owned' } : external ? { state: 'busy', holder: `browser PID ${external}` } : { state: 'free' };
        let state = this.health.state;
        if (this.connection) {
            try {
                await withTimeout(this.connection.send('Browser.getVersion'), 5000, 'The browser');
                state = 'running';
                findings.push('connection healthy');
            } catch (error) {
                this.connectionLost(`The browser stopped answering: ${errorMessage(error)}`);
                state = 'failed';
                findings.push('connection lost (the next use reconnects)');
            }
        } else if (state === 'running') state = 'stopped';
        this.setHealth({ state, executable: executable ?? undefined, ownership });
        const healthy = Boolean(executable) && (exists || source === 'MANAGED_GLOBAL' || source === 'PROJECT') && !external && state !== 'failed';
        return this.acted('recheck', healthy ? 'succeeded' : 'failed', `${healthy ? 'Browser diagnostics OK' : 'Browser problem found'}: ${findings.join('; ')}.`);
    }

    /** Connects (or retries connecting) now, sharing an attempt already in progress. */
    public async retry(): Promise<ControlOutcome> {
        if (this.connection) return this.acted('retry', 'succeeded', `The browser "${this.name}" is already connected.`);
        this.setHealth({ recovery: { ...this.health.recovery, attempts: 0, state: 'retrying' } });
        try {
            await this.connect();
        } catch (error) {
            return this.acted('retry', 'failed', `Startup failed: ${errorMessage(error)}`);
        }
        return this.acted('retry', 'succeeded', `The browser "${this.name}" is connected.`);
    }

    /**
     * Restarts the shared browser process with the same profile (its data and sessions stay). It affects every engine
     * connected to it: their task tabs end and they reconnect at their next use; uncertain website effects are never
     * replayed.
     */
    public async restart(): Promise<ControlOutcome> {
        const tool = this.config();
        if (!tool) return this.acted('restart', 'failed', `The browser tool "${this.name}" is no longer configured.`);
        const controlled = await this.controlledElsewhere('restart');
        if (controlled) return controlled;
        const profile = browserProfileDirectory(this.project, tool, this.env);
        const tabs = this.sessions.size;
        try {
            const restarted = await this.pools.restart(profile);
            if (!restarted.record) {
                await this.connect();
                return this.acted('restart', 'succeeded', `The browser "${this.name}" was not running; it is started now.`);
            }
            this.dropConnection('The browser was restarted.');
            await this.connect();
            const others = restarted.affected.filter((connection) => connection.instanceId !== this.instanceId).map((connection) => connection.project);
            return this.acted('restart', 'succeeded', `Restarted the browser "${this.name}" with the same profile${others.length ? `; also affected: ${others.join(', ')}` : ''}${tabs ? `; ${tabs} task tab(s) here continue in new tabs` : ''}.`);
        } catch (error) {
            this.recordFailure(error);
            return this.acted('restart', 'failed', `The browser did not start again: ${errorMessage(error)}`);
        }
    }

    /**
     * Kills the shared browser process Promptbook launched for this profile (its data stays). Every connected engine
     * loses its tabs and reconnects at its next use under the ordinary retry policy. A browser Promptbook did not start
     * is never killed.
     */
    public async kill(): Promise<ControlOutcome> {
        const tool = this.config();
        if (!tool) return this.acted('kill', 'failed', `The browser tool "${this.name}" is no longer configured.`);
        const controlled = await this.controlledElsewhere('kill');
        if (controlled) return controlled;
        const profile = browserProfileDirectory(this.project, tool, this.env);
        const killed = await this.pools.kill(profile);
        this.dropConnection('The browser was killed.');
        this.setHealth({ state: 'stopped', ownership: { state: 'free' } });
        const others = killed.affected.filter((connection) => connection.instanceId !== this.instanceId).map((connection) => connection.project);
        if (!killed.killed) return this.acted('kill', 'succeeded', `No Promptbook-started browser process was running for "${this.name}".`);
        return this.acted('kill', 'succeeded', `Killed the browser "${this.name}" (its profile is kept)${others.length ? `; also affected: ${others.join(', ')}` : ''}. The next use starts it again.`);
    }

    /**
     * A profile-wide operation conflicts with a tab a user controls: it is deferred (not applied) until that tab is
     * handed back or its use ended, so the user's session is never cut off by automation.
     */
    private async controlledElsewhere(action: 'restart' | 'kill'): Promise<ControlOutcome | undefined> {
        this.invalidateReservations();
        const reserved = await this.reservedTabs();
        if (!reserved.size) return undefined;
        return this.acted(action, 'deferred', `Deferred: you control ${reserved.size === 1 ? 'a tab' : `${reserved.size} tabs`} of the browser "${this.name}". Return control to the agent or end your use of the tab first; nothing was ${action === 'kill' ? 'killed' : 'restarted'}.`);
    }

    /** Opens https://github.com/ in the actual shared browser to show that it works (a visible window keeps the tab). */
    public async testTab(): Promise<ControlOutcome> {
        try {
            const connection = await this.connect();
            const targetId = String((await connection.send('Target.createTarget', { url: 'https://github.com/' })).targetId);
            const deadline = Date.now() + 20_000;
            let page: BrowserTab | undefined;
            while (Date.now() < deadline) {
                page = (await listPages(connection)).find((candidate) => candidate.targetId === targetId);
                if (page && page.title && !page.title.startsWith('https://')) break;
                await delay(500);
            }
            if (this.health.actualMode === 'headless') await connection.send('Target.closeTarget', { targetId }).catch(() => undefined);
            return this.acted('test-tab', 'succeeded', `Opened https://github.com/ in the browser "${this.name}"${page?.title ? `: "${page.title}"` : ''}${this.health.actualMode === 'headless' ? ' (headless; the tab was closed again)' : ' (the tab stays open in its window)'}.`);
        } catch (error) {
            return this.acted('test-tab', 'failed', `The test tab could not be opened: ${errorMessage(error)}`);
        }
    }

    /**
     * Connects this engine to the profile's shared browser (joining a running one, or launching it) with bounded
     * automatic recovery; concurrent callers share one attempt.
     */
    public async connect(): Promise<CdpConnection> {
        if (this.connection) return this.connection;
        this.connecting ??= this.connectWithRecovery().finally(() => {
            this.connecting = undefined;
        });
        return await this.connecting;
    }

    /** Bounded automatic connection recovery with recorded attempts, causes and next retry. */
    private async connectWithRecovery(): Promise<CdpConnection> {
        const deadline = Date.now() + BROWSER_STARTUP_TIMEOUT_MS;
        for (let attempt = 1; ; attempt++) {
            this.setHealth({ state: this.health.lastFailure ? 'recovering' : 'starting', recovery: { ...this.health.recovery, attempts: attempt - 1 } });
            try {
                const connection = await this.connectOnce(deadline);
                this.setHealth({ state: 'running', ownership: { state: 'owned' }, recovery: { attempts: 0, state: 'idle' } });
                return connection;
            } catch (error) {
                this.recordFailure(error);
                const kind = error instanceof PtbkError ? error.details.kind : 'technical';
                const wait = progressiveDelay(WAITING_POLICIES.browserLaunch, attempt);
                if (kind !== 'technical' || attempt >= LAUNCH_ATTEMPTS || Date.now() + wait >= deadline) {
                    this.setHealth({ state: 'failed', recovery: { attempts: attempt, state: 'blocked', blocker: kind === 'conflict' ? 'The profile is held by a browser Promptbook did not start; ptbk retries when a task needs the browser.' : kind === 'technical' ? `Startup failed ${attempt} times; the next task use retries.` : 'Needs setup: see the last failure.' } });
                    throw error;
                }
                // The bounded immediate burst uses the shared progressive-waiting policy; later uses recheck on demand.
                this.setHealth({ state: 'recovering', recovery: { attempts: attempt, state: 'retrying', nextRetryAt: new Date(Date.now() + wait).toISOString() } });
                await delay(wait);
            }
        }
    }

    /** One connection attempt to the configured profile's shared browser. */
    private async connectOnce(startupDeadline: number): Promise<CdpConnection> {
        // A retired revision reconnects only to its own original profile for the tasks that acquired it.
        const tool = this.retiredWith ?? this.target()?.tool;
        if (!tool) throw new PtbkError(`The browser tool "${this.name}" is not configured.`, { kind: 'configuration', next: ['Add a browser with `ptbk tool add BROWSER …`.'] });
        if (!this.retiredWith && !tool.isEnabled) throw new PtbkError(`The browser tool "${this.name}" is disabled.`, { kind: 'configuration', next: [`Enable it: ptbk tool enable ${this.name}`] });
        const executable = await findBrowserExecutable(tool, this.env);
        if (!executable) throw new PtbkError(`No ${tool.variant === 'CHROME' ? 'Chrome-compatible' : tool.variant} browser is installed for "${this.name}".`, { kind: 'setup', next: [`Install Google Chrome or Chromium, or set its executable: ptbk tool modify ${this.name} --executable <path>`] });
        const source = tool.profile.source;
        const profile = browserProfileDirectory(this.project, tool, this.env);
        this.health = { ...this.health, executable, profilePath: profile };
        if (source === 'USER_EXISTING' || source === 'CUSTOM') {
            // An existing profile is reused as it is; it is never created, copied or migrated implicitly.
            if (!(await pathExists(profile))) throw new PtbkError(`The selected browser profile ${profile} does not exist.`, { kind: 'configuration', next: [`Choose another profile: ptbk tool modify ${this.name} --profile-source MANAGED_GLOBAL|PROJECT|USER_EXISTING|CUSTOM [--profile-path <path>]`] });
        } else await ensureDirectory(profile);
        let headless = tool.isHeadless;
        this.note = undefined;
        if (!headless && !hasDisplay(this.env)) {
            headless = true;
            this.note = 'No display is available on this host, so the browser runs headless (no window was shown).';
        }
        // A headless browser gets a desktop-sized window, so websites show the layout a person at a desktop sees.
        const args = ['--no-first-run', '--no-default-browser-check', '--disable-background-networking', ...(headless ? ['--headless=new', `--window-size=${HEADLESS_WINDOW_SIZE}`] : []), 'about:blank'];
        const { record, launched } = await this.pools.connect({
            profile, executable, headless, args, project: this.project.root, instanceId: this.instanceId, startupDeadline,
            canRestart: async () => (source === 'PROJECT' || source === 'MANAGED_GLOBAL')
                && (await this.reservations.list(profile)).length === 0
                && (await this.reservations.rawEndpoints(profile)).length === 0
                && this.sessions.size <= 1,
        });
        if (record.headless !== headless) this.note = `The shared browser already runs ${record.headless ? 'headless' : 'with a visible window'} for other projects; it keeps that mode until it restarts.`;
        let connection: CdpConnection;
        try {
            connection = await CdpConnection.open(record.webSocket, Math.max(1, startupDeadline - Date.now()));
        } catch (error) {
            await this.pools.disconnect(profile, this.instanceId).catch(() => undefined);
            throw new PtbkError('The shared browser did not accept the connection.', { kind: 'technical', reason: errorMessage(error) });
        }
        connection.onClose(() => this.connectionLost('The browser process exited or closed its DevTools connection (for example a restart or kill from another project).'));
        // A task's working tab may be closed by the website, the agent or a person; that task continues in another one.
        connection.on((message) => {
            if (message.method !== 'Target.detachedFromTarget') return;
            const sessionId = (message.params as { sessionId?: string }).sessionId;
            for (const session of this.sessions.values()) session.detached(sessionId);
        });
        this.connection = connection;
        this.record = record;
        this.connectedProfile = profile;
        this.connectedWith = tool;
        // A user may take a tab from any engine of the profile: its tasks here give it up promptly, also between actions.
        clearInterval(this.reservationWatch);
        this.reservationWatch = setInterval(() => void this.enforceReservations(), RESERVATION_WATCH_MS);
        this.reservationWatch.unref();
        this.health = { ...this.health, actualMode: record.headless ? 'headless' : 'headful' };
        if (launched) this.note ??= undefined;
        return connection;
    }

    /** Tasks working in a tab a user now controls give it up (once no operation of theirs is in flight on it). */
    private async enforceReservations(): Promise<void> {
        const connection = this.connection;
        if (!connection || !this.sessions.size) return;
        const reserved = await this.reservedTabs();
        if (!reserved.size) return;
        for (const session of this.sessions.values()) await session.giveUp(connection, reserved).catch(() => undefined);
    }

    /** A user takes control of a tab from this engine: the task working in it gives it up now. */
    public async yieldToUser(targetId: string): Promise<void> {
        const connection = this.connection;
        if (!connection) return;
        for (const session of this.sessions.values()) await session.giveUp(connection, new Set([targetId]), true).catch(() => undefined);
    }

    /** Forgets the connection and every task tab of it (the shared process itself is not touched). */
    private dropConnection(reason: string): void {
        clearInterval(this.reservationWatch);
        this.reservationWatch = undefined;
        this.connection?.close();
        this.connection = undefined;
        this.record = undefined;
        for (const session of this.sessions.values()) session.reset(reason);
    }

    /** Handles a lost connection: task tabs end, the next use reconnects (relaunching the process if needed). */
    private connectionLost(reason: string): void {
        clearInterval(this.reservationWatch);
        this.reservationWatch = undefined;
        this.connection = undefined;
        this.record = undefined;
        for (const session of this.sessions.values()) session.reset(reason);
        this.recordFailure(new PtbkError(`The connection to the browser "${this.name}" was lost.`, { kind: 'technical', reason }));
        this.setHealth({ state: 'failed', recovery: { ...this.health.recovery, state: 'retrying' } });
    }

    /** The working tabs of one task (created on first use; each task has its own). */
    public session(scope: string): TaskBrowser {
        let session = this.sessions.get(scope);
        if (!session) {
            session = new TaskBrowser(this, scope, this.project, this.recordingEnabled, this.env);
            this.sessions.set(scope, session);
            this.onChange();
        }
        return session;
    }

    /** Ids of tabs other active tasks of this engine work in (never closed or taken over by a task). */
    public tabsOfOthers(scope: string): Set<string> {
        const tabs = new Set<string>();
        for (const session of this.sessions.values()) if (session.scope !== scope) for (const tab of session.ownTabs) tabs.add(tab);
        return tabs;
    }

    /**
     * After a task: its tabs close (the browser stays connected for others) and a retired revision's connection ends
     * once no task uses it.
     */
    public async endSession(scope: string): Promise<void> {
        const session = this.sessions.get(scope);
        if (!session) return;
        this.sessions.delete(scope);
        await session.release();
        if (!this.sessions.size && this.retained) await this.disconnect();
        this.onChange();
    }

    /** Disconnects this engine from the shared browser; the process closes when it was the last managed connection. */
    public async disconnect(): Promise<void> {
        await this.beforeDisconnect?.().catch(() => undefined);
        const profile = this.connectedProfile;
        const lastKnown = this.record;
        const wasConnected = Boolean(this.connection);
        this.dropConnection('This engine disconnected from the browser.');
        this.sessions.clear();
        this.connectedProfile = undefined;
        if (profile) await this.pools.disconnect(profile, this.instanceId, lastKnown).catch(() => undefined);
        if (wasConnected) this.setHealth({ state: 'stopped', ownership: { state: 'free' } });
    }
}

/**
 * The address an address-bar entry opens: an entry without a scheme is a website (plain HTTP for local addresses).
 *
 * @private project browser
 */
export function browserAddress(input: string): string {
    const trimmed = input.trim();
    if (!trimmed) throw new PtbkError('Name the URL to open.', { kind: 'usage' });
    const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || /^(about|blob|data|javascript|mailto|tel|view-source):/i.test(trimmed);
    return hasScheme ? trimmed : `${/^(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(trimmed) ? 'http' : 'https'}://${trimmed}`;
}

/**
 * The open pages (tabs) of a browser connection.
 */
async function listPages(connection: CdpConnection): Promise<BrowserTab[]> {
    const targets = (await connection.send('Target.getTargets')).targetInfos as Array<BrowserTab & { type: string }>;
    return targets.filter((target) => target.type === 'page' && !target.url.startsWith('devtools://')).map(({ targetId, title, url }) => ({ targetId, title, url }));
}

/**
 * One task's work in a named browser: its own tabs in the shared process (independent tasks work concurrently, never in
 * each other's tabs), its recording and every page action an agent performs. Tabs are separate, cookies and accounts
 * are not: the profile's sessions are shared.
 *
 * @private project browser
 */
export class TaskBrowser {
    /** Session of the tab the agent currently works in. */
    private sessionId?: string;
    /** Target of that tab. */
    private targetId?: string;
    /** Tabs this task opened (or that its actions opened). */
    public readonly ownTabs = new Set<string>();
    /** Unsubscribes the page-transition listener. */
    private navigationListener?: () => void;
    /** Task-linked recording of this task's tabs (`traces/<task-file-basename>/video/`). */
    public readonly recorder: BrowserRecorder;
    /** URL the task works on (diagnostics). */
    public url?: string;
    /** What the agent learns with its next page result (a tab the user took or returned). */
    private notice?: string;
    /** The recording is paused because the user took the tab this task worked in. */
    private yieldedRecording = false;
    /** This task received the raw DevTools endpoint (tab control states that it cannot be held back). */
    private rawEndpoint = false;
    /** Invalidate an in-flight passive frame across each trusted Wallet input interval. */
    private walletFrameEpoch = 0;
    private walletFrameBlocked = false;

    /** A frame may only be sent with the same readable epoch before and after the capture. */
    public viewerPrivacy(): number | undefined { return this.walletFrameBlocked ? undefined : this.walletFrameEpoch; }

    /** Keep observation stopped if the Wallet cannot verify that sensitive fields were cleared. */
    private markWalletFrameProtection(protectedInput: boolean): void {
        this.walletFrameEpoch++;
        this.walletFrameBlocked = protectedInput;
    }
    /**
     * An agent call of this task selected the browser (an attached recorder alone is no acquisition): the task keeps
     * this configuration revision until it ends, while new acquisitions resolve the saved configuration.
     */
    public acquired = false;

    public constructor(
        private readonly browser: ProjectBrowser,
        /** The task scope (one per active task run). */
        public readonly scope: string,
        private readonly project: Project,
        recordingEnabled: () => boolean,
        private readonly env: NodeJS.ProcessEnv,
    ) {
        this.recorder = new BrowserRecorder(project, recordingEnabled, env);
    }

    /** Name of the browser tool. */
    public get name(): string {
        return this.browser.name;
    }

    /** Non-mutating reference to the tab this task is already working on. Never opens another tab. */
    public handoffTarget(): { browser: ProjectBrowser; targetId: string } | undefined {
        return this.targetId && this.ownTabs.has(this.targetId) ? { browser: this.browser, targetId: this.targetId } : undefined;
    }

    /** The connection ended (restart, kill, crash): this task's tabs are gone; its next action opens a new tab. */
    public reset(_reason: string): void {
        this.navigationListener?.();
        this.navigationListener = undefined;
        this.sessionId = undefined;
        this.targetId = undefined;
        this.ownTabs.clear();
    }

    /** A target session was detached (its tab closed). */
    public detached(sessionId: string | undefined): void {
        if (!sessionId || sessionId !== this.sessionId) return;
        if (this.targetId) this.ownTabs.delete(this.targetId);
        this.sessionId = undefined;
        this.targetId = undefined;
    }

    /**
     * Gives up the tab a user took over: the agent never acts on, inspects or records it again until it is handed back
     * (the user-controlled interval is a labelled gap of the recording).
     */
    private async yieldTab(connection: CdpConnection, targetId: string): Promise<void> {
        if (!this.yieldedRecording) {
            await this.recorder.pause('The user took control of this tab; the user-controlled interval is not recorded.');
            this.yieldedRecording = true;
        }
        const previous = this.sessionId;
        this.navigationListener?.();
        this.navigationListener = undefined;
        this.sessionId = undefined;
        this.targetId = undefined;
        this.ownTabs.delete(targetId);
        this.yielded.add(targetId);
        if (previous) await connection.send('Target.detachFromTarget', { sessionId: previous }).catch(() => undefined);
        this.notice = `Note: the user took control of the tab ${targetId} you worked in. Do not act on it or wait for it here; it is handed back only when they choose. You now work in another tab of your own.`;
    }

    /**
     * Gives up a tab a user now controls between actions: the one it works in (unless an operation of it is still in
     * flight there and `now` is not set) or another of its own tabs.
     */
    public async giveUp(connection: CdpConnection, reserved: ReadonlySet<string>, now = false): Promise<void> {
        if (this.targetId && reserved.has(this.targetId) && (now || !this.sessionId || !connection.pendingFor(this.sessionId))) await this.yieldTab(connection, this.targetId);
        for (const targetId of [...this.ownTabs]) {
            if (!reserved.has(targetId) || targetId === this.targetId) continue;
            this.ownTabs.delete(targetId);
            this.yielded.add(targetId);
            this.notice ??= `Note: the user took control of your tab ${targetId}. Do not act on it or wait for it here; it is handed back only when they choose.`;
        }
    }

    /** Tabs this task gave up to a user (returned ones may be selected again). */
    private readonly yielded = new Set<string>();

    /** The DevTools session this task has on a tab (when it currently works in it). */
    public currentSession(targetId: string): string | undefined {
        return this.targetId === targetId ? this.sessionId : undefined;
    }

    /** A tab this task gave up was handed back by the user: the agent revalidates it before acting on it. */
    public returned(targetId: string, url: string | undefined, reclaim = false): void {
        if (!this.yielded.delete(targetId) && !reclaim) return;
        if (reclaim) {
            this.ownTabs.add(targetId);
            this.returnedTarget = targetId;
        }
        this.notice = `Note: the user handed back the tab ${targetId}${url ? ` (now at ${url})` : ''}. It may have changed while they used it: select it with browser_tabs and read it again before acting on it, and recheck the latest instructions.`;
    }

    /** A task-linked handoff returns to this exact target and requires a new observation before acting. */
    private returnedTarget?: string;

    /** The note for the agent's next page result (given once). */
    private takeNotice(): string {
        const notice = this.notice;
        this.notice = undefined;
        return notice ? `${notice}\n\n` : '';
    }

    /**
     * Ensures the connection and this task's working tab, with recording following that tab. A tab a user controls
     * is never used: the current one is given up (with a note for the agent), and only tabs no user controls are chosen.
     */
    private async active(observe = false): Promise<{ connection: CdpConnection; sessionId: string }> {
        const connection = await this.browser.connect();
        const reserved = await this.browser.reservedTabs();
        if (this.returnedTarget) {
            if (!observe) throw new PtbkError('The owner returned this tab. Read the current page with browser_read before acting on it.', { kind: 'conflict' });
            const target = this.returnedTarget;
            if (reserved.has(target)) throw new PtbkError('The tab remains reserved. Wait for the handoff to settle.', { kind: 'conflict' });
            if (!(await listPages(connection)).some((page) => page.targetId === target)) throw new PtbkError('The returned tab no longer exists. No browser action was replayed.', { kind: 'conflict' });
            if (this.targetId !== target || !this.sessionId) await this.attachPage(connection, target);
        }
        if (this.targetId && reserved.has(this.targetId)) await this.yieldTab(connection, this.targetId);
        if (!this.sessionId) {
            // Another of this task's tabs, else a new tab of its own (never another task's or a user-controlled one).
            const own = (await listPages(connection)).find((page) => this.ownTabs.has(page.targetId) && !reserved.has(page.targetId));
            await this.attachPage(connection, own?.targetId ?? (await this.newTab(connection)));
        }
        if (this.yieldedRecording) {
            this.yieldedRecording = false;
            await this.recorder.resume();
        }
        this.navigationListener ??= connection.on((message) => {
            if (message.method !== 'Page.frameNavigated' || message.sessionId !== this.sessionId) return;
            const frame = (message.params as { frame?: { parentId?: string; url?: string } }).frame;
            if (frame && !frame.parentId && frame.url && frame.url !== 'about:blank') {
                this.url = frame.url;
                this.recorder.visited(frame.url);
            }
        });
        const port: ScreencastPort = {
            send: (method, params) => connection.send(method, params ?? {}, this.sessionId),
            onFrame: (listener) =>
                connection.on((message) => {
                    if (message.method !== 'Page.screencastFrame' || message.sessionId !== this.sessionId) return;
                    const params = message.params as { data: string; sessionId: number; metadata?: { timestamp?: number } };
                    listener({ data: params.data, sessionId: params.sessionId, timestamp: params.metadata?.timestamp });
                }),
        };
        await this.recorder.begin(port);
        return { connection, sessionId: this.sessionId! };
    }

    /** Opens a new tab of this task. */
    private async newTab(connection: CdpConnection, url = 'about:blank'): Promise<string> {
        const targetId = String((await connection.send('Target.createTarget', { url })).targetId);
        this.ownTabs.add(targetId);
        return targetId;
    }

    /** Evaluates JavaScript in the current page and returns its value. */
    private async evaluate<T>(expression: string, observe = false): Promise<T> {
        const { connection, sessionId } = await this.active(observe);
        const result = await connection.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
        if (result.exceptionDetails) throw new Error(`Page script failed: ${JSON.stringify(result.exceptionDetails).slice(0, 300)}`);
        return (result.result as { value: T }).value;
    }

    /** Moves control, and the recording, to one tab. */
    private async attachPage(connection: CdpConnection, targetId: string): Promise<string> {
        if (this.sessionId && this.targetId === targetId) return this.sessionId;
        const previous = this.sessionId;
        const sessionId = String((await connection.send('Target.attachToTarget', { targetId, flatten: true })).sessionId);
        await connection.send('Page.enable', {}, sessionId);
        await connection.send('Runtime.enable', {}, sessionId);
        this.sessionId = sessionId;
        this.targetId = targetId;
        this.ownTabs.add(targetId);
        await connection.send('Target.activateTarget', { targetId }).catch(() => undefined);
        if (previous) {
            await connection.send('Page.stopScreencast', {}, previous).catch(() => undefined);
            await connection.send('Target.detachFromTarget', { sessionId: previous }).catch(() => undefined);
        }
        await this.recorder.retarget();
        return sessionId;
    }

    /** Resolves a tab id or a unique prefix of it. */
    private async resolveTab(connection: CdpConnection, id: string): Promise<string> {
        const wanted = id.trim().toUpperCase();
        const matches = wanted ? (await listPages(connection)).filter((page) => page.targetId.toUpperCase().startsWith(wanted)) : [];
        if (matches.length !== 1) throw new PtbkError(matches.length ? `The tab id "${id}" matches several tabs; give more of it.` : `No open tab has the id "${id}"; browser_tabs lists them.`, { kind: 'usage' });
        return matches[0]!.targetId;
    }

    /** Refuses to take over or close a tab another active task works in or a user controls. */
    private async guard(targetId: string): Promise<void> {
        if ((await this.browser.reservedTabs()).has(targetId)) throw new PtbkError(`The tab ${targetId} is controlled by the user now; it is not yours to use until they hand it back. Work in your own tabs (open one with browser_tabs action new).`, { kind: 'conflict' });
        if (this.browser.tabsOfOthers(this.scope).has(targetId)) throw new PtbkError(`The tab ${targetId} belongs to another task working in this browser now; work in your own tabs (open one with browser_tabs action new).`, { kind: 'usage' });
    }

    /** Waits (bounded) until the current page finished loading. */
    private async settle(timeoutMs: number): Promise<void> {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline && (await this.evaluate<string>('document.readyState').catch(() => 'complete')) !== 'complete') await delay(250);
    }

    /** After an action: continues in a tab the action opened (a link to a new window, `window.open`), as a person would. */
    private async followNewTab(connection: CdpConnection, before: ReadonlySet<string>): Promise<string> {
        const reserved = await this.browser.reservedTabs();
        const opened = (await listPages(connection)).filter((page) => !before.has(page.targetId) && !reserved.has(page.targetId));
        const tab = opened[opened.length - 1];
        if (!tab) return '';
        this.ownTabs.add(tab.targetId);
        await this.attachPage(connection, tab.targetId);
        await this.settle(10_000);
        return `The action opened a new tab (${tab.targetId}); you now work in it (browser_tabs switches back).\n`;
    }

    /** Ids of the open tabs (to notice tabs an action opens). */
    private async tabIds(connection: CdpConnection): Promise<Set<string>> {
        return new Set((await listPages(connection)).map((page) => page.targetId));
    }

    /** Text and numbered interactive elements of the complete current page (dialogs, shadow DOM and same-origin frames included). */
    public async read(): Promise<string> {
        const page = await this.evaluate<PageReading>(readPageScript(), true);
        const connection = await this.browser.connect();
        const tabs = (await listPages(connection)).filter((candidate) => this.ownTabs.has(candidate.targetId)).length;
        const omitted = page.omitted ? `\n… ${page.omitted} more elements are not listed (scroll to them, or use browser_evaluate).` : '';
        const note = this.browser.modeNote;
        const verification = page.captcha ? `\n\n${CAPTCHA_GUIDANCE}` : '';
        this.returnedTarget = undefined;
        return `${this.takeNotice()}${page.title}\n${page.url}${tabs > 1 ? `\n(${tabs} of your tabs are open; browser_tabs lists and switches them)` : ''}${verification}\n\n${page.text}\n\nInteractive elements (their numbers are the ref of other browser tools):\n${page.elements.join('\n') || '(none)'}${omitted}${note ? `\n\nNote: ${note}` : ''}`;
    }

    /** Rechecks the actual tab before a tool requests the owner's attention. */
    public async hasPendingCaptcha(): Promise<boolean> {
        return await this.evaluate<boolean>(PENDING_CAPTCHA_SCRIPT);
    }

    /**
     * Waits for the document requested by this navigation. A new tab's initial about:blank load, a subframe, or
     * another tab must not satisfy it. Events can precede the navigation reply, so retain them until its frame and
     * loader identifiers are known. Same-document navigations, failed requests and downloads have no load to await.
     */
    private async navigateTo(connection: CdpConnection, sessionId: string, address: string): Promise<Record<string, unknown>> {
        await connection.send('Page.setLifecycleEventsEnabled', { enabled: true }, sessionId);
        const loads: Record<string, unknown>[] = [];
        const unsubscribe = connection.on((message) => {
            if (message.method !== 'Page.lifecycleEvent' || message.sessionId !== sessionId) return;
            const event = message.params as Record<string, unknown>;
            if (event.name === 'load') loads.push(event);
        });
        try {
            const result = await connection.send('Page.navigate', { url: address }, sessionId);
            if (typeof result.loaderId === 'string' && !result.errorText && !result.isDownload) {
                const deadline = Date.now() + 30_000;
                while (!loads.some((event) => event.frameId === result.frameId && event.loaderId === result.loaderId) && Date.now() < deadline) await delay(50);
            }
            return result;
        } finally {
            unsubscribe();
        }
    }

    /** Navigates the current tab (or a new one) to any URL and waits for it to load (bounded). */
    public async open(url: string, newTab = false): Promise<string> {
        const address = browserAddress(url);
        const { connection } = await this.active();
        if (newTab) await this.attachPage(connection, await this.newTab(connection));
        const sessionId = this.sessionId!;
        const result = await this.navigateTo(connection, sessionId, address);
        const failed = typeof result.errorText === 'string' && result.errorText ? `Navigation failed: ${result.errorText}.\n\n` : '';
        const download = result.isDownload === true ? 'The URL started a download.\n\n' : '';
        const page = await this.read();
        this.recorder.visited(page.split('\n')[1] ?? address);
        return `${failed}${download}${page}`;
    }

    /** Goes back or forward in the current tab's history, or reloads it. */
    public async navigate(action: 'back' | 'forward' | 'reload'): Promise<string> {
        const { connection, sessionId } = await this.active();
        if (action === 'reload') {
            const loaded = connection.waitFor('Page.loadEventFired', 30_000, sessionId);
            await connection.send('Page.reload', {}, sessionId);
            await loaded;
        } else {
            const history = (await connection.send('Page.getNavigationHistory', {}, sessionId)) as { currentIndex: number; entries: Array<{ id: number }> };
            const entry = history.entries[history.currentIndex + (action === 'back' ? -1 : 1)];
            if (!entry) throw new PtbkError(`This tab has no ${action === 'back' ? 'previous' : 'next'} page in its history.`, { kind: 'usage' });
            // Pages restored from the back/forward cache report a navigation but no new load event.
            const moved = connection.waitFor(['Page.loadEventFired', 'Page.frameNavigated', 'Page.navigatedWithinDocument'], 15_000, sessionId);
            await connection.send('Page.navigateToHistoryEntry', { entryId: entry.id }, sessionId);
            await moved;
            await this.settle(15_000);
        }
        return await this.read();
    }

    /** Lists the open tabs: this task's own (the current one marked `*`) and, separately, other tasks' and other tabs. */
    public async tabs(): Promise<string> {
        const { connection } = await this.active();
        const pages = await listPages(connection);
        const others = this.browser.tabsOfOthers(this.scope);
        const reserved = await this.browser.reservedTabs();
        const mark = (page: BrowserTab): string => (reserved.has(page.targetId) ? 'u' : page.targetId === this.targetId ? '*' : this.ownTabs.has(page.targetId) ? '-' : others.has(page.targetId) ? 'x' : 'o');
        // A user-controlled tab is listed without its address or title: it is not observed while the user has it.
        return `${this.takeNotice()}Open tabs (* = the tab you work in, - = your other tabs, x = another task's tab (not yours to use), u = controlled by the user (not yours to use), o = other tabs; a unique prefix of an id is enough):\n${pages.map((page) => (reserved.has(page.targetId) ? `u ${page.targetId}  (controlled by the user)` : `${mark(page)} ${page.targetId}  ${page.title || '(untitled)'}  ${page.url}`)).join('\n')}`;
    }

    /** Opens a new tab (optionally at a URL), switches to a tab or closes one (never another task's). */
    public async tab(action: 'new' | 'select' | 'close', id?: string, url?: string): Promise<string> {
        const { connection } = await this.active();
        if (action === 'new') {
            if (url?.trim()) return await this.open(url, true);
            await this.attachPage(connection, await this.newTab(connection));
            return await this.read();
        }
        const targetId = id?.trim() ? await this.resolveTab(connection, id) : this.targetId;
        if (!targetId) throw new PtbkError('Name the tab id (browser_tabs lists them).', { kind: 'usage' });
        await this.guard(targetId);
        if (action === 'select') {
            await this.attachPage(connection, targetId);
            return await this.read();
        }
        // The tab to continue in exists before the current one closes (closing the last window may end the browser).
        const replacement = targetId === this.targetId ? ((await listPages(connection)).find((page) => page.targetId !== targetId && this.ownTabs.has(page.targetId))?.targetId ?? (await this.newTab(connection))) : undefined;
        await connection.send('Target.closeTarget', { targetId });
        this.ownTabs.delete(targetId);
        if (replacement) {
            this.sessionId = undefined;
            this.targetId = undefined;
            await this.attachPage(connection, replacement);
        }
        return `Closed the tab ${targetId}.\n\n${await this.read()}`;
    }

    /** Where a pointer action aims: the visible center of a numbered element, or explicit viewport coordinates. */
    private async aim(target: PointerTarget): Promise<{ point?: { x: number; y: number }; label: string }> {
        if (target.ref === undefined) {
            if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) throw new PtbkError('Give the ref of an element from browser_read, or viewport coordinates x and y in CSS pixels (as in browser_screenshot).', { kind: 'usage' });
            return { point: { x: target.x!, y: target.y! }, label: `the point (${Math.round(target.x!)}, ${Math.round(target.y!)})` };
        }
        const aimed = await this.evaluate<{ missing?: boolean; visible?: boolean; x?: number; y?: number; covered?: string; description?: string }>(elementPointScript(target.ref));
        if (aimed.missing) throw staleReference(target.ref);
        const label = `[${target.ref}] ${aimed.description ?? ''}`.trim();
        if (target.force || !aimed.visible) return { label };
        if (aimed.covered) throw new PtbkError(`${label} is covered by ${aimed.covered} at its center, so a click would hit that instead. Close or scroll away the covering element, click it by coordinates, or pass force: true for a programmatic click.`, { kind: 'usage' });
        return { point: { x: aimed.x!, y: aimed.y! }, label };
    }

    /** Dispatches trusted mouse events (as from a person) at viewport coordinates. */
    private async mouse(point: { x: number; y: number }, options: ClickOptions): Promise<void> {
        const { connection, sessionId } = await this.active();
        const button = options.button ?? 'left';
        const modifiers = options.modifiers ?? 0;
        await connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, modifiers }, sessionId);
        const clicks = Math.max(1, Math.min(3, Math.round(options.clickCount ?? 1)));
        for (let count = 1; count <= clicks; count++) {
            await connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button, buttons: MOUSE_BUTTONS[button], clickCount: count, modifiers }, sessionId);
            await connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button, buttons: 0, clickCount: count, modifiers }, sessionId);
        }
    }

    /** Clicks an element or a point; elements without a visible box (or with `force`) are clicked programmatically. */
    private async clickAt(target: PointerTarget, options: ClickOptions): Promise<string> {
        const aimed = await this.aim(target);
        if (aimed.point) {
            await this.mouse(aimed.point, options);
            return `Clicked ${aimed.label}.`;
        }
        if (!(await this.evaluate<boolean>(programmaticClickScript(target.ref!)))) throw staleReference(target.ref!);
        return `Clicked ${aimed.label} programmatically (${target.force ? 'force' : 'it has no visible box on the screen'}).`;
    }

    /** Clicks like a person at an element from browser_read or at viewport coordinates, then reads the page. */
    public async click(target: PointerTarget, options: ClickOptions = {}): Promise<string> {
        const { connection } = await this.active();
        const before = await this.tabIds(connection);
        const done = await this.clickAt(target, options);
        await delay(ACTION_SETTLE_MS);
        const followed = await this.followNewTab(connection, before);
        return `${done}\n${followed}\n${await this.read()}`;
    }

    /** Moves the mouse over an element or a point (menus and tooltips that open on hover). */
    public async hover(target: PointerTarget): Promise<string> {
        const aimed = await this.aim({ ...target, force: false });
        if (!aimed.point) throw new PtbkError(`${aimed.label} has no visible box on the screen to move the mouse over.`, { kind: 'usage' });
        const { connection, sessionId } = await this.active();
        await connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: aimed.point.x, y: aimed.point.y }, sessionId);
        await delay(HOVER_SETTLE_MS);
        return `Moved the mouse over ${aimed.label}.\n\n${await this.read()}`;
    }

    /** Scrolls an element into view, or turns the mouse wheel at a point (the page or the scrollable area under it). */
    public async scroll(input: { ref?: number; deltaX?: number; deltaY?: number; x?: number; y?: number }): Promise<string> {
        if (input.ref !== undefined) {
            const aimed = await this.evaluate<{ missing?: boolean; description?: string }>(elementPointScript(input.ref));
            if (aimed.missing) throw staleReference(input.ref);
            return `Scrolled [${input.ref}] ${aimed.description ?? ''} into view.\n\n${await this.read()}`;
        }
        const { connection, sessionId } = await this.active();
        const view = await this.evaluate<Viewport>(viewportScript());
        const deltaX = input.deltaX ?? 0;
        const deltaY = input.deltaY ?? (input.deltaX === undefined ? Math.round(view.height * 0.8) : 0);
        const x = input.x ?? view.width / 2;
        const y = input.y ?? view.height / 2;
        await connection.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY }, sessionId);
        await delay(HOVER_SETTLE_MS);
        const after = await this.evaluate<Viewport>(viewportScript());
        return `Turned the mouse wheel by (${deltaX}, ${deltaY}) at (${Math.round(x)}, ${Math.round(y)}); the page is scrolled to (${Math.round(after.scrollX)}, ${Math.round(after.scrollY)}) of ${after.pageWidth}×${after.pageHeight}.\n\n${await this.read()}`;
    }

    /** Presses one key (trusted keyboard events, as from a person). */
    private async key(press: KeyPress): Promise<void> {
        const { connection, sessionId } = await this.active();
        const base = { key: press.key, code: press.code, windowsVirtualKeyCode: press.keyCode, nativeVirtualKeyCode: press.keyCode, modifiers: press.modifiers };
        await connection.send('Input.dispatchKeyEvent', { ...base, type: press.text ? 'keyDown' : 'rawKeyDown', ...(press.text ? { text: press.text, unmodifiedText: press.text } : {}), ...(press.commands ? { commands: press.commands } : {}) }, sessionId);
        await connection.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' }, sessionId);
    }

    /** Presses a key or shortcut (optionally repeatedly), then reads the page. */
    public async pressKeys(keys: string, times = 1): Promise<string> {
        const press = parseKeyPress(keys);
        const { connection } = await this.active();
        const before = await this.tabIds(connection);
        const count = Math.max(1, Math.min(MAX_KEY_REPEAT, Math.round(times)));
        for (let index = 0; index < count; index++) await this.key(press);
        await delay(HOVER_SETTLE_MS);
        const followed = await this.followNewTab(connection, before);
        return `Pressed ${keys}${count > 1 ? ` ${count} times` : ''}.\n${followed}\n${await this.read()}`;
    }

    /**
     * Types text like a person: into a numbered element (its content is replaced unless `replace` is false) or, without
     * a ref, at the caret of the focused element. Works in plain fields and rich-text editors (also in shadow DOM);
     * selects, checkboxes and special inputs are set to the given value. Secret fields are never recorded.
     */
    public async type(input: { ref?: number; text: string; replace?: boolean; submit?: boolean }): Promise<string> {
        const { connection, sessionId } = await this.active();
        const { ref, text } = input;
        const target = await this.evaluate<EntryTarget>(entryTargetScript(ref));
        if (target.missing) throw staleReference(ref!);
        if (target.kind === 'file') throw new PtbkError(`[${ref}] is a file input; attach files with browser_upload.`, { kind: 'usage' });
        if (target.kind === 'value' && ref !== undefined) {
            const set = await this.evaluate<{ error?: string; content?: string }>(setValueScript(ref, text));
            if (set.error) throw set.error === 'missing' ? staleReference(ref) : new PtbkError(set.error, { kind: 'usage' });
            if (input.submit && !(await this.evaluate<boolean>(submitFormScript(ref)))) await this.key(parseKeyPress('Enter'));
            await delay(input.submit ? SUBMIT_SETTLE_MS : TYPE_SETTLE_MS);
            return `Set [${ref}] ${target.description ?? ''} to ${JSON.stringify(set.content ?? text)}.\n\n${await this.read()}`;
        }
        const replace = input.replace ?? ref !== undefined;
        if (ref !== undefined) {
            // A person clicks into the field first (editors set up their state on it); then the caret is placed exactly.
            if (!target.focused && target.visible && !target.covered && target.x !== undefined && target.y !== undefined) await this.mouse({ x: target.x, y: target.y }, {});
            if (!(await this.evaluate<boolean>(focusForEntryScript(ref, replace)))) throw staleReference(ref);
        } else if (replace) await this.evaluate<boolean>(focusForEntryScript(undefined, true));
        const unprotectDesktop = target.secret ? await protectDesktop(this.env, 'Protected browser input is in progress.') : undefined;
        try {
            if (target.secret) await this.recorder.pause('secret entry into a password/one-time-code field (not recorded)');
            if (replace && !text) await this.key(parseKeyPress('Backspace'));
            const lines = target.singleLine ? [text] : text.split(/\r?\n/);
            for (const [index, line] of lines.entries()) {
                if (index > 0) await this.key(parseKeyPress('Enter'));
                if (line) await connection.send('Input.insertText', { text: line }, sessionId);
            }
            if (input.submit && !(await this.evaluate<boolean>(submitFormScript(ref)))) await this.key(parseKeyPress('Enter'));
        } finally {
            if (target.secret) {
                await delay(SUBMIT_SETTLE_MS);
                try { await this.recorder.resume(); } finally { await unprotectDesktop?.(); }
            }
        }
        await delay(input.submit ? SUBMIT_SETTLE_MS : TYPE_SETTLE_MS);
        const into = ref !== undefined ? `[${ref}] ` : '';
        if (input.submit) return `Typed into ${into}${target.description ?? 'the focused element'} and submitted.\n\n${await this.read()}`;
        const after = await this.evaluate<{ description: string; content: string } | undefined>(entryContentScript(ref));
        return `Typed into ${into}${after?.description ?? target.description ?? 'the focused element'}. Its content is now:\n${after?.content ?? '(unknown)'}\n\n${await this.read()}`;
    }

    /** Attaches files to a file input, or to the file chooser that clicking an element opens. */
    public async upload(ref: number, files: readonly string[]): Promise<string> {
        if (!files.length) throw new PtbkError('Name at least one file to upload.', { kind: 'usage' });
        const paths = files.map((file) => (isAbsolute(file) ? file : resolve(this.project.root, file)));
        for (const path of paths) if (!(await pathExists(path))) throw new PtbkError(`The file ${path} does not exist (relative paths are relative to the project).`, { kind: 'usage' });
        const { connection, sessionId } = await this.active();
        const fileInput = await this.evaluate<boolean | null>(isFileInputScript(ref));
        if (fileInput === null) throw staleReference(ref);
        if (fileInput) {
            const element = await connection.send('Runtime.evaluate', { expression: elementObjectScript(ref) }, sessionId);
            const objectId = (element.result as { objectId?: string } | undefined)?.objectId;
            if (!objectId) throw staleReference(ref);
            await connection.send('DOM.setFileInputFiles', { files: paths, objectId }, sessionId);
        } else {
            await connection.send('Page.setInterceptFileChooserDialog', { enabled: true }, sessionId);
            try {
                const chooser = connection.waitFor('Page.fileChooserOpened', 10_000, sessionId);
                await this.clickAt({ ref }, {});
                const opened = await chooser;
                if (typeof opened?.backendNodeId !== 'number') throw new PtbkError(`Clicking [${ref}] did not open a file chooser; give the file input or the button that opens the chooser.`, { kind: 'usage' });
                await connection.send('DOM.setFileInputFiles', { files: paths, backendNodeId: opened.backendNodeId }, sessionId);
            } finally {
                await connection.send('Page.setInterceptFileChooserDialog', { enabled: false }, sessionId).catch(() => undefined);
            }
        }
        await delay(ACTION_SETTLE_MS);
        return `Attached ${paths.map((path) => basename(path)).join(', ')} to [${ref}].\n\n${await this.read()}`;
    }

    /** Runs JavaScript in the current page (top-level `await` allowed) and returns its JSON value or text. */
    public async runScript(script: string): Promise<string> {
        if (!script.trim()) throw new PtbkError('Give the JavaScript to run.', { kind: 'usage' });
        const { connection, sessionId } = await this.active();
        const result = await withTimeout(connection.send('Runtime.evaluate', { expression: script, returnByValue: true, awaitPromise: true, userGesture: true, replMode: true }, sessionId), SCRIPT_TIMEOUT_MS, 'The script');
        const failure = result.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
        if (failure) throw new PtbkError(`The script failed: ${failure.exception?.description ?? failure.text ?? 'exception'}`, { kind: 'usage' });
        const value = result.result as { type: string; value?: unknown; unserializableValue?: string; description?: string };
        const text = value.type === 'undefined' ? 'undefined' : value.unserializableValue ?? ('value' in value ? (typeof value.value === 'string' ? value.value : JSON.stringify(value.value, null, 2)) : (value.description ?? value.type));
        return truncate(String(text), MAX_PAGE_TEXT);
    }

    /** Sends any Chrome DevTools Protocol command to the current page or to the browser and returns its result. */
    public async protocol(method: string, params: Readonly<Record<string, unknown>>, scope: 'page' | 'browser'): Promise<string> {
        if (!/^[A-Z][A-Za-z]*\.[a-z][A-Za-z]*$/.test(method.trim())) throw new PtbkError('Name a DevTools protocol method such as Page.printToPDF or Emulation.setGeolocationOverride.', { kind: 'usage' });
        const { connection, sessionId } = await this.active();
        if (scope === 'browser' && await walletDesktopBlocked(this.env)) throw new PtbkError('Browser-wide DevTools commands are unavailable during protected Wallet desktop control. Use your own tabs.', { kind: 'conflict' });
        // A page session can also issue Target commands. Protect reservations regardless of the requested CDP scope.
        const reserved = await this.browser.reservedTabs();
        const text = JSON.stringify(params);
        const reaching = [...reserved].find((targetId) => text.includes(targetId));
        const sweeping = reserved.size > 0 && /^(Target\.(setAutoAttach|attachToBrowserTarget|exposeDevToolsProtocol|setDiscoverTargets|getTargets)|Browser\.(close|crash|crashGpuProcess)|Storage\.clear)/.test(method.trim());
        if (reaching || sweeping) throw new PtbkError(`${method.trim()} can reach a protected browser session and is not available now. Use your own tabs.`, { kind: 'conflict' });
        const result = await withTimeout(connection.send(method.trim(), { ...params }, scope === 'browser' ? undefined : sessionId), SCRIPT_TIMEOUT_MS, method);
        return truncate(JSON.stringify(result, null, 2), MAX_PAGE_TEXT);
    }

    /** The local DevTools endpoint of the shared browser for the agent's own automation scripts. */
    public async devtoolsEndpoint(): Promise<string> {
        await this.active();
        // A raw endpoint bypasses the tab boundary, so it is not handed out while a user controls a tab here.
        if ((await this.browser.reservedTabs()).size) throw new PtbkError(`The raw DevTools endpoint of "${this.name}" is unavailable while the user controls one of its tabs; use the browser tools (they keep to your own tabs).`, { kind: 'conflict' });
        const devtools = this.browser.devtools;
        if (!devtools) throw new PtbkError(`The browser "${this.name}" exposes no DevTools endpoint right now; try again.`, { kind: 'technical' });
        const profile = this.browser.profile;
        if (!profile) throw new PtbkError('The browser endpoint has no verifiable profile. Use the managed browser tools.', { kind: 'conflict' });
        if (!this.rawEndpoint) {
            await this.browser.reservations.grantRawEndpoint(profile, `${this.browser.instanceId}/${this.scope}`, this.browser.projectRoot);
            this.rawEndpoint = true;
        }
        const http = `http://127.0.0.1:${devtools.port}`;
        return [
            `HTTP endpoint: ${http}`,
            `WebSocket endpoint: ${devtools.webSocket}`,
            `Tab you work in: ${this.targetId ?? '(none)'}`,
            '',
            `Use it from your own scripts while this task runs, for example Playwright \`chromium.connectOverCDP("${http}")\` (its existing context, browser.contexts()[0], carries the profile's sessions) or Puppeteer \`puppeteer.connect({ browserWSEndpoint: "${devtools.webSocket}" })\`. Work in your own tabs, disconnect when done and never close the browser: other tasks and projects may use it too. The endpoint changes when the browser restarts.`,
        ].join('\n');
    }

    /** Captures the viewport (or the full page) as PNG into ignored runtime storage; the image is also returned. */
    public async screenshot(fullPage = false): Promise<{ path: string; data: string; summary: string }> {
        const { connection, sessionId } = await this.active();
        const view = await this.evaluate<Viewport>(viewportScript());
        const height = Math.min(view.pageHeight, MAX_SCREENSHOT_HEIGHT);
        const result = await connection.send('Page.captureScreenshot', fullPage ? { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: view.pageWidth, height, scale: 1 } } : { format: 'png' }, sessionId);
        const data = String(result.data);
        const image = Buffer.from(data, 'base64');
        const directory = await ensureDirectory(join(this.project.runtime.temporary, 'screenshots'));
        const path = join(directory, `${shortId()}.png`);
        await writeFile(path, image);
        const width = image.length > 24 ? image.readUInt32BE(16) : 0;
        const scale = width && !fullPage ? width / view.width : 1;
        const coordinates = fullPage
            ? `the full page, ${view.pageWidth}×${height} CSS pixels${height < view.pageHeight ? ` (cut from ${view.pageHeight})` : ''}; positions are page positions, scroll before clicking`
            : `the viewport, ${view.width}×${view.height} CSS pixels, scrolled to (${Math.round(view.scrollX)}, ${Math.round(view.scrollY)}); ${Math.abs(scale - 1) < 0.01 ? 'image pixels are the x/y of browser_click' : `divide image pixels by ${scale.toFixed(2)} for the x/y of browser_click`}`;
        return { path, data, summary: `Screenshot of ${coordinates}.\nSaved as ${path}` };
    }

    /**
     * This task's current tab as a login page of the Wallet. The Wallet enters credentials by trusted input; they are
     * never recorded, returned or left readable in the page (password fields are cleared afterwards).
     */
    public walletPage(): SignInPage {
        const target = this.targetId;
        return {
            target,
            browser: this.name,
            inspect: async () => {
                const scan = await this.scanLogin();
                return { origin: scan.origin, providers: scan.providers, form: scan.captcha ? 'captcha' : scan.password ? 'password' : scan.username ? 'username' : scan.otp ? 'code' : scan.approval ? 'approval' : 'none', ...(target && target === this.targetId && scan.emailChallenge ? { emailChallenge: scan.emailChallenge } : {}) };
            },
            takeOver: async () => (this.browser.headful ? (await this.bringToFront(), this.name) : undefined),
            signIn: async (credentials) => await this.walletSignIn(credentials),
            enterCode: async (origin, code, challenge) => await this.walletEnterCode(origin, code, challenge, target),
            findEmailCode: async (lookup) => await this.walletFindEmailCode(lookup),
            newPasswordForm: async () => {
                const [scan, form] = [await this.scanLogin(), await this.evaluate<NewPasswordScan>(newPasswordFormScript())];
                return form.fresh.length ? { asksCurrent: form.current, captcha: scan.captcha, ...(form.minLength ? { minLength: form.minLength } : {}), ...(form.maxLength ? { maxLength: form.maxLength } : {}) } : undefined;
            },
            submitNewPassword: async (entry) => await this.walletSubmitNewPassword(entry),
        };
    }

    /** Searches an already signed-in Gmail in this acquired profile using a reserved, unrecorded background tab. */
    private async walletFindEmailCode({ origin, recipient, notBefore, signal }: EmailCodeLookup): Promise<string | undefined> {
        const connection = await this.browser.connect();
        const profile = this.browser.profile;
        if (!profile || signal.aborted) return undefined;
        const unprotectDesktop = await protectDesktop(this.env, 'The Wallet is checking a protected email verification message.');
        const generation = shortId(16);
        let target: string | undefined;
        let reserved = false;
        let openedMailbox = false;
        try {
            signal.throwIfAborted();
            const created = await withTimeout(connection.send('Target.createTarget', { url: 'about:blank', background: true }), 2_500, 'Protected mailbox tab creation');
            if (typeof created.targetId !== 'string') return undefined;
            target = created.targetId;
            await this.browser.reservations.reserve(profile, { targetId: target, generation, instanceId: this.browser.instanceId, project: this.browser.projectRoot, purpose: 'internal-wallet' });
            reserved = true;
            this.browser.invalidateReservations();
            // Existing raw CDP holders cannot be restricted retrospectively. Never open the inbox in that case.
            if ((await this.browser.reservations.rawEndpoints(profile, true)).length) return undefined;
            await delay(RESERVATION_CACHE_MS);
            signal.throwIfAborted();
            const session = String((await withTimeout(connection.send('Target.attachToTarget', { targetId: target, flatten: true }), 2_500, 'Protected mailbox connection')).sessionId);
            const navigate = async (url: string): Promise<void> => {
                signal.throwIfAborted();
                await withTimeout(connection.send('Page.navigate', { url }, session), 2_500, 'Protected mailbox navigation');
            };
            const read = async <T>(expression: string): Promise<T | undefined> => {
                signal.throwIfAborted();
                const result = await withTimeout(connection.send('Runtime.evaluate', { expression, returnByValue: true }, session), 2_500, 'Protected mailbox search').catch(() => undefined);
                return (result?.result as { value?: T } | undefined)?.value;
            };
            const waitFor = async <T>(probe: () => Promise<T | undefined>, milliseconds: number): Promise<T | undefined> => {
                const deadline = Date.now() + milliseconds;
                do {
                    const value = await probe();
                    if (value !== undefined) return value;
                    await delay(250);
                } while (!signal.aborted && Date.now() < deadline);
                return undefined;
            };
            // Resolve the intended existing account in the private tab. Never use a default or fall back to another mailbox.
            openedMailbox = true;
            await navigate(`${GMAIL_ORIGIN}/mail/u/?authuser=${encodeURIComponent(recipient)}`);
            const mailbox = await waitFor(async () => (await read<string | null>(gmailMailboxScript(recipient))) ?? undefined, 5_000);
            if (!mailbox || !/^\/mail\/u\/\d+\/$/.test(mailbox)) return undefined;
            const sender = loginSenderDomain(origin);
            const searchHash = `#search/${encodeURIComponent(gmailLoginSearch(sender, recipient, notBefore))}`;
            const search = `${GMAIL_ORIGIN}${mailbox}${searchHash}`;
            const resultCount = async (): Promise<number | undefined> => await waitFor(async () => {
                const count = await read<number>(gmailResultsScript(recipient, searchHash));
                return typeof count === 'number' && count > 0 ? count : undefined;
            }, 3_000);
            await navigate(search);
            let count = await resultCount();
            if (!count) {
                signal.throwIfAborted();
                await withTimeout(connection.send('Page.reload', {}, session), 2_500, 'Refreshing protected mailbox search');
                count = await resultCount();
            }
            if (!count || count > 3) return undefined;
            const messages: LoginEmail[] = [];
            for (let row = 0; row < count; row++) {
                if (row > 0) {
                    await navigate(search);
                    if ((await resultCount()) !== count) return undefined;
                }
                if ((await read<number>(gmailResultsScript(recipient, searchHash, row))) !== count) return undefined;
                const thread = await waitFor(async () => {
                    const evidence = await read<LoginEmail[] | null>(gmailThreadScript(recipient, searchHash, notBefore));
                    return evidence?.length ? evidence : undefined;
                }, 2_000);
                if (!thread) return undefined;
                messages.push(...thread);
            }
            return selectLoginEmailCode(messages, sender, recipient, notBefore);
        } finally {
            let closed = false;
            if (target) {
                const close = async (browser: CdpConnection): Promise<boolean> => {
                    const result = await withTimeout(browser.send('Target.closeTarget', { targetId: target }), 2_000, 'Closing protected mailbox').catch(() => undefined);
                    if (result?.success === true) return true;
                    const targets = await withTimeout(listPages(browser), 2_000, 'Checking protected mailbox closure').catch(() => undefined);
                    return Boolean(targets && !targets.some((page) => page.targetId === target));
                };
                closed = await close(connection);
                if (!closed && openedMailbox) {
                    const activeBrowser = await withTimeout(this.browser.connect(), 2_000, 'Reconnecting to close protected mailbox').catch(() => undefined);
                    if (activeBrowser) closed = await close(activeBrowser);
                }
                if (reserved && (closed || !openedMailbox)) await this.browser.reservations.release(profile, target, generation).catch(() => false);
                this.browser.invalidateReservations();
            }
            if (!openedMailbox || closed) await unprotectDesktop();
        }
    }

    /**
     * Opens a website in a separate, fresh browser context of this browser (none of the profile's cookies or sessions)
     * for a Wallet credential test, following an evident sign-in link when the start page shows no login form. The
     * context is discarded afterwards, so existing sessions stay signed in and undisturbed.
     */
    public async isolatedLogin(origin: string): Promise<{ readonly page: SignInPage; readonly dispose: () => Promise<void> }> {
        const connection = await this.browser.connect();
        const browserContextId = String((await connection.send('Target.createBrowserContext', {})).browserContextId);
        const dispose = async (): Promise<void> => {
            if (this.targetId) this.ownTabs.delete(this.targetId);
            this.sessionId = undefined;
            this.targetId = undefined;
            await connection.send('Target.disposeBrowserContext', { browserContextId }).catch(() => undefined);
        };
        try {
            const targetId = String((await connection.send('Target.createTarget', { url: 'about:blank', browserContextId })).targetId);
            this.ownTabs.add(targetId);
            await this.attachPage(connection, targetId);
            await this.open(origin);
            // A landing page without the form: follow its visible sign-in link (at most twice).
            for (let hop = 0; hop < 2; hop++) {
                const scan = await this.scanLogin();
                if (scan.password || scan.username) break;
                if (!(await this.evaluate<boolean>(followSignInLinkScript()).catch(() => false))) break;
                await delay(SUBMIT_SETTLE_MS);
                await this.settle(15_000);
            }
            return { page: this.walletPage(), dispose };
        } catch (error) {
            await dispose();
            throw error;
        }
    }

    /** Scans the login fields (retried while a navigation replaces the page). */
    private async scanLogin(): Promise<LoginScan> {
        for (let attempt = 0; ; attempt++) {
            try {
                return await this.evaluate<LoginScan>(loginFormScript());
            } catch (error) {
                if (attempt >= 4) throw error;
                await delay(500);
            }
        }
    }

    /**
     * The login state of the page a submission led to: a page still loading or not yet showing anything (a redirect in
     * progress, a self-refreshing approval page) is scanned again once it settled, instead of being read as signed in.
     */
    private async scanSubmitted(): Promise<LoginScan> {
        let scan = await this.scanLogin();
        for (let attempt = 0; scan.blank && attempt < BLANK_RESCANS; attempt++) {
            await this.settle(5_000);
            await delay(HOVER_SETTLE_MS);
            scan = await this.scanLogin();
        }
        return scan;
    }

    /** Enters one marked login field by trusted text input. */
    private async enterLoginField(field: 'username' | 'password' | 'code' | 'current' | `field-${number}` | `new-${number}`, value: string): Promise<void> {
        const { connection, sessionId } = await this.active();
        if (!(await this.evaluate<boolean>(focusLoginFieldScript(field)))) throw new PtbkError(`The ${field.startsWith('field-') ? 'additional' : field} field of the login form disappeared.`, { kind: 'technical' });
        await connection.send('Input.insertText', { text: value }, sessionId);
    }

    /**
     * Submits the login form and waits for the page to settle; an offered "stay signed in" or "trust this device" option
     * is chosen first, so later work needs no new sign-in or factor.
     */
    private async submitLogin(): Promise<void> {
        await this.evaluate<number>(staySignedInScript()).catch(() => 0);
        if (!(await this.evaluate<boolean>(submitLoginScript()).catch(() => false))) await this.key(parseKeyPress('Enter'));
        await delay(SUBMIT_SETTLE_MS);
        await this.settle(15_000);
        await delay(HOVER_SETTLE_MS);
    }

    /**
     * Signs in with credentials of one origin: a field is entered only while the page is on that origin (a redirect to
     * another site never receives them), a two-step login gets the username first, additional fields of the form are
     * filled from the saved ones with a matching label, and the result is verified on the resulting page rather than
     * assumed from the submission. A required field no saved one answers stops before submitting (no false rejection);
     * so does an unsolved CAPTCHA, and one shown after a submission is a further step like a page waiting for an
     * approval elsewhere: neither is a rejection or a signed-in session.
     */
    private async walletSignIn(credentials: SignInCredentials): Promise<SignInAttempt> {
        const unprotectDesktop = await protectDesktop(this.env, 'The Wallet is entering protected credentials.');
        this.markWalletFrameProtection(true);
        try {
            await this.recorder.pause('Wallet sign-in (credentials are not recorded)');
            let scan = await this.scanLogin();
            const elsewhere = (current: LoginScan): SignInAttempt | undefined => (originMatches(credentials.origin, current.origin) ? undefined : { result: 'no-form', note: `the page moved to ${current.origin}, which this login does not belong to` });
            /** Fills the form's additional fields the saved ones answer; the labels of required unanswered ones. */
            const additional = async (current: LoginScan, enter: boolean): Promise<readonly string[]> => {
                const missing: string[] = [];
                for (const field of current.fields) {
                    const saved = credentials.fields?.find((candidate) => fieldAnswers(candidate.label, field.label));
                    if (saved && enter) await this.enterLoginField(field.marker as `field-${number}`, saved.value);
                    else if (!saved && field.required) missing.push(field.label || 'an unnamed required field');
                }
                return missing;
            };
            const asks = (missing: readonly string[]): SignInAttempt => ({ result: 'challenge', note: `the login form asks for ${missing.map((label) => `"${label}"`).join(', ')}`, missingFields: missing });
            if (scan.captcha) return CAPTCHA_ASKED;
            if (!scan.password && !scan.username) return { result: 'no-form', note: 'no login form is shown' };
            const moved = elsewhere(scan);
            if (moved) return moved;
            if (!scan.password) {
                const missing = await additional(scan, false);
                if (missing.length) return asks(missing);
            }
            if (scan.username) await this.enterLoginField('username', credentials.username);
            if (!scan.password) {
                await additional(scan, true);
                await this.submitLogin();
                scan = await this.scanSubmitted();
                if (scan.captcha) return CAPTCHA_ASKED;
                if (!scan.password) return scan.otp ? { result: 'challenge', note: 'the site asks for a one-time code' } : scan.approval ? APPROVAL_ASKED : scan.username ? { result: 'rejected', note: 'the site did not accept the username' } : { result: 'no-form', note: 'no password field followed the username' };
                const away = elsewhere(scan);
                if (away) return away;
            }
            const missing = await additional(scan, false);
            if (missing.length) return asks(missing);
            await this.enterLoginField('password', credentials.password);
            await additional(scan, true);
            await this.submitLogin();
            let after = await this.scanSubmitted();
            if (after.captcha) return CAPTCHA_ASKED;
            if (after.password && originMatches(credentials.origin, after.origin)) return { result: 'rejected' };
            if (after.otp) return { result: 'challenge', note: 'the site asks for a one-time code' };
            if (after.approval) return APPROVAL_ASKED;
            // A sign-in question after the password (security answer, date of birth, …): answered from the saved
            // fields once, on the login's own site only.
            if (after.fields.length && !elsewhere(after)) {
                const unanswered = await additional(after, false);
                if (unanswered.length) return asks(unanswered);
                await additional(after, true);
                await this.submitLogin();
                after = await this.scanSubmitted();
                if (after.captcha) return CAPTCHA_ASKED;
                if (after.fields.length && originMatches(credentials.origin, after.origin)) return { result: 'rejected', note: 'the site asked for its sign-in question again' };
                if (after.password && originMatches(credentials.origin, after.origin)) return { result: 'rejected' };
                if (after.otp) return { result: 'challenge', note: 'the site asks for a one-time code' };
                if (after.approval) return APPROVAL_ASKED;
            }
            if (after.blank || !/^https?:\/\//.test(after.origin)) return { result: 'no-form', note: 'the browser did not return a page where sign-in could be checked' };
            return { result: 'signed-in' };
        } finally {
            const cleared = await this.evaluate<boolean>(clearLoginFieldsScript()).catch(() => false);
            // Do not reopen whole-desktop access when clearing protected values could not be verified.
            try { await this.recorder.resume(); } finally { if (cleared) { await unprotectDesktop(); this.markWalletFrameProtection(false); } }
        }
    }

    /**
     * Enters a one-time code the owner supplied into the page's code field, only while the page is on its origin
     * (not recorded), and verifies the result: the code field shown again means the site did not accept it, and an
     * approval asked for next is a further step.
     */
    private async walletEnterCode(origin: string, code: string, challenge?: EmailCodeChallenge, target?: string): Promise<SignInAttempt> {
        const unprotectDesktop = await protectDesktop(this.env, 'The Wallet is entering a protected one-time code.');
        this.markWalletFrameProtection(true);
        let releaseGuard: (() => Promise<boolean>) | undefined;
        let mayContainCode = false;
        try {
            if (challenge) {
                const profile = this.browser.profile;
                if (!profile) return { result: 'no-form' };
                const generation = shortId(16);
                // Block new raw CDP grants during the submission too. This is a reserved marker, not the live login tab.
                const marker = `wallet-email-${generation}`;
                await this.browser.reservations.reserve(profile, { targetId: marker, generation, instanceId: this.browser.instanceId, project: this.browser.projectRoot, purpose: 'internal-wallet' });
                this.browser.invalidateReservations();
                releaseGuard = async () => await this.browser.reservations.release(profile, marker, generation);
                if ((await this.browser.reservations.rawEndpoints(profile, true)).length) return { result: 'no-form' };
                await delay(RESERVATION_CACHE_MS);
            }
            await this.recorder.pause('Wallet one-time code entry (the code is not recorded)');
            const scan = await this.scanLogin();
            if (challenge ? scan.origin !== origin || !target || this.targetId !== target || scan.emailChallenge?.key !== challenge.key : !originMatches(origin, scan.origin)) return { result: 'no-form', note: 'the sign-in page changed' };
            if (!scan.otp) return { result: 'no-form', note: 'no one-time code field is shown' };
            if (scan.captcha) return CAPTCHA_ASKED;
            if (challenge) {
                // Bind both entry and submission to the exact form object. A replaced document destroys the object.
                const { connection, sessionId } = await this.active();
                if (this.targetId !== target) return { result: 'no-form' };
                const found = await connection.send('Runtime.evaluate', { expression: `(() => { const scan = ${loginFormScript()}; return scan.origin === ${JSON.stringify(origin)} && !scan.captcha && scan.emailChallenge?.key === ${JSON.stringify(challenge.key)} ? document.querySelector('[data-ptbk-wallet="code"]') : null; })()` }, sessionId);
                const objectId = (found.result as { objectId?: string } | undefined)?.objectId;
                if (!objectId) return { result: 'no-form' };
                try {
                    mayContainCode = true;
                    const inserted = await connection.send('Runtime.callFunctionOn', {
                        objectId,
                        functionDeclaration: `function(value, origin) {
                            const form = this.form;
                            const submit = form?.querySelector('button[type="submit"], input[type="submit"], button:not([type])');
                            const action = () => (submit?.hasAttribute('formaction') ? submit.formAction : form.action);
                            const originalAction = form && action();
                            const valid = (enabled = false) => this.isConnected && this.ownerDocument === document && !this.disabled && !this.readOnly && location.origin === origin && this.form === form && form?.isConnected &&
                                (submit ? submit.form === form && (!enabled || !submit.disabled) : !form.querySelector('button[type="submit"], input[type="submit"], button:not([type])')) &&
                                (submit?.getAttribute('formmethod') || form.method).toLowerCase() === 'post' &&
                                /^(|_self)$/i.test(submit?.getAttribute('formtarget') || form.target) &&
                                action() === originalAction && new URL(originalAction).origin === origin;
                            if (!valid()) return false;
                            const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                            set.call(this, value);
                            try {
                                this.dispatchEvent(new Event('input', { bubbles: true }));
                                this.dispatchEvent(new Event('change', { bubbles: true }));
                                if (!valid(true) || this.value !== value) return false;
                                if (submit) HTMLFormElement.prototype.requestSubmit.call(form, submit);
                                else HTMLFormElement.prototype.requestSubmit.call(form);
                                return true;
                            } finally {
                                set.call(this, '');
                            }
                        }`,
                        arguments: [{ value: code }, { value: origin }],
                        returnByValue: true,
                    }, sessionId);
                    if ((inserted.result as { value?: boolean } | undefined)?.value !== true) return { result: 'no-form' };
                } finally {
                    await connection.send('Runtime.releaseObject', { objectId }, sessionId).catch(() => undefined);
                }
                if (this.targetId !== target) return { result: 'no-form' };
                await delay(SUBMIT_SETTLE_MS);
                await this.settle(15_000);
            } else {
                mayContainCode = true;
                await this.enterLoginField('code', code);
                await this.submitLogin();
            }
            const after = await this.scanSubmitted();
            if (after.captcha) return CAPTCHA_ASKED;
            if (after.blank || !/^https?:\/\//.test(after.origin) || (target && this.targetId !== target)) return { result: 'no-form', note: 'the browser did not return a page where the code result could be checked' };
            if (after.otp && originMatches(origin, after.origin)) return { result: 'rejected', note: 'the site asks for a code again' };
            if (after.password && originMatches(origin, after.origin)) return { result: 'rejected', note: 'the site returned to its login form' };
            if (after.approval) return APPROVAL_ASKED;
            return { result: 'signed-in' };
        } finally {
            const cleared = !mayContainCode || await this.evaluate<boolean>(clearLoginFieldsScript()).catch(() => false);
            // Do not reopen desktop access or live viewing when clearing protected values could not be verified.
            try { await this.recorder.resume(); } finally {
                if (cleared) {
                    if (releaseGuard) {
                        await releaseGuard().catch(() => false);
                        this.browser.invalidateReservations();
                    }
                    await unprotectDesktop();
                    this.markWalletFrameProtection(false);
                }
            }
        }
    }

    /**
     * Enters a generated password into the page's form for a new password (with the current one where it asks for it),
     * only while the page is on the login's origin (not recorded), submits and verifies the result: the same form shown
     * again means the website did not accept it. Nothing stays readable in the page, also when it was refused.
     */
    private async walletSubmitNewPassword(entry: { readonly origin: string; readonly password: string; readonly current?: string }): Promise<NewPasswordAttempt> {
        const unprotectDesktop = await protectDesktop(this.env, 'The Wallet is entering a protected password.');
        this.markWalletFrameProtection(true);
        try {
            await this.recorder.pause('Wallet password entry (the password is not recorded)');
            const scan = await this.scanLogin();
            const form = await this.evaluate<NewPasswordScan>(newPasswordFormScript());
            if (!originMatches(entry.origin, form.origin)) return { result: 'no-form', note: `the page moved to ${form.origin}` };
            if (!form.fresh.length) return { result: 'no-form', note: 'no form for a new password is shown' };
            if (scan.captcha) return { result: 'captcha', submitted: false };
            if (form.current && entry.current === undefined) return { result: 'no-form', note: 'the form asks for the current password, and the Wallet has no saved login for it' };
            if (form.current) await this.enterLoginField('current', entry.current!);
            for (const marker of form.fresh) await this.enterLoginField(marker, entry.password);
            await this.submitLogin();
            const after = await this.evaluate<NewPasswordScan>(newPasswordFormScript());
            const next = await this.scanLogin();
            if (next.captcha) return { result: 'captcha', submitted: true };
            if (originMatches(entry.origin, after.origin) && after.path === form.path && after.fresh.length === form.fresh.length) return { result: 'rejected', note: 'the website showed the form again' };
            return { result: 'accepted', ...(next.otp ? { note: 'the site asks for a one-time code next' } : next.approval ? { note: 'the site asks to approve this in its app or on another device' } : {}) };
        } finally {
            const cleared = await this.evaluate<boolean>(clearLoginFieldsScript()).catch(() => false);
            // Do not reopen whole-desktop access when clearing protected values could not be verified.
            try { await this.recorder.resume(); } finally { if (cleared) { await unprotectDesktop(); this.markWalletFrameProtection(false); } }
        }
    }

    /** Brings this task's tab forward for a human action (only meaningful with a visible window); the human part is not recorded. */
    public async bringToFront(): Promise<string | undefined> {
        await this.recorder.pause('human action in the project browser (sign-in, two-factor authentication or consent; not recorded)');
        const { connection, sessionId } = await this.active();
        await connection.send('Page.bringToFront', {}, sessionId).catch(() => undefined);
        return this.browser.modeNote;
    }

    /**
     * Ends this task's use: its tabs close (one stays as a blank page when it is the browser's last tab, so the shared
     * process keeps running for others).
     */
    public async release(): Promise<void> {
        this.navigationListener?.();
        this.navigationListener = undefined;
        const profile = this.browser.profile;
        if (this.rawEndpoint && profile) await this.browser.reservations.revokeRawEndpoint(profile, `${this.browser.instanceId}/${this.scope}`);
        this.rawEndpoint = false;
        // A tab the user controls stays open and theirs; it is never closed with the task.
        const reserved = await this.browser.reservedTabs().catch(() => new Set<string>());
        const tabs = [...this.ownTabs].filter((targetId) => !reserved.has(targetId));
        this.ownTabs.clear();
        this.sessionId = undefined;
        this.targetId = undefined;
        if (!tabs.length || !this.browser.connected) return;
        const connection = await this.browser.connect().catch(() => undefined);
        if (!connection) return;
        const pages = await listPages(connection).catch(() => []);
        const remaining = pages.filter((page) => !tabs.includes(page.targetId));
        for (const [index, targetId] of tabs.entries()) {
            if (!pages.some((page) => page.targetId === targetId)) continue;
            if (!remaining.length && index === tabs.length - 1) {
                await connection.send('Target.attachToTarget', { targetId, flatten: true }).then((attached) => connection.send('Page.navigate', { url: 'about:blank' }, String(attached.sessionId))).catch(() => undefined);
                continue;
            }
            await connection.send('Target.closeTarget', { targetId }).catch(() => undefined);
        }
    }
}
