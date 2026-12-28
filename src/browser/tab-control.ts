import { randomBytes, timingSafeEqual } from 'node:crypto';
import { PtbkError, errorMessage } from '../common/errors.js';
import { normalizeOrigin, serviceMatches } from '../wallet/wallet.js';
import { RESERVATION_CACHE_MS, browserAddress, type CdpLink, type ProjectBrowser } from './browser.js';
import { loginFormScript, type LoginScan } from './page-scripts.js';

/**
 * Lifecycle of one user-controlled tab: `opening` (the reservation is made, in-flight work settles), `controlled` (the
 * user has it, also while the viewer is closed), `returned` (explicitly handed back), `ended` (the user ended their
 * use without handing it back, or the engine stopped) or `lost` (the tab or the browser disappeared).
 *
 * @private browser tab control
 */
export type TabControlState = 'opening' | 'controlled' | 'returned' | 'ended' | 'lost';

/**
 * The live viewer of a controlled tab: not attached yet, streaming, or gone (closing or losing it never hands the tab
 * back).
 *
 * @private browser tab control
 */
export type TabViewerState = 'waiting' | 'connected' | 'detached';

/**
 * A user-controlled tab as every client sees it (never a frame, an input, clipboard text or a credential).
 *
 * @private browser tab control
 */
export type TabControlView = {
    readonly id: string;
    readonly browser: string;
    readonly targetId: string;
    /** Wallet sign-in, ordinary browser interaction, or an exact task-bound handoff. */
    readonly purpose: 'wallet' | 'browse' | 'handoff';
    /** The Wallet request this sign-in serves. */
    readonly request?: string;
    readonly record?: string;
    readonly requestStep?: number;
    /** The task of this engine that worked in the tab before (it waits until the tab is handed back). */
    readonly task?: string;
    readonly state: TabControlState;
    readonly viewer: TabViewerState;
    /** The actual current address and title of the tab (the user may browse anywhere). */
    readonly url?: string;
    readonly title?: string;
    readonly canGoBack: boolean;
    readonly canGoForward: boolean;
    readonly mode: 'headless' | 'headful';
    /** Paths this boundary cannot hold back (stated before protected control starts). */
    readonly limitations: readonly string[];
    /** Wallet: a sign-in to the requested service was seen in the tab (it does not hand the tab back). */
    readonly signIn?: { readonly detected: boolean; readonly origin?: string };
    /** Wallet's offer to remember the password used for the verified sign-in (nonsecret). */
    readonly offer?: { readonly id: string; readonly kind: 'save' | 'update'; readonly origin: string; readonly account: string };
    /**
     * The Wallet request was settled by another route while the user still controls the tab: a nonblocking note (the tab
     * stays with the user until the handoff, and the user may finish or leave).
     */
    readonly requestSettled?: string;
    /** The latest problem or outcome in the user's words. */
    readonly problem?: string;
    readonly outcome?: string;
    readonly startedAt: string;
    readonly endedAt?: string;
};

/**
 * One input of the viewer, with positions relative to the shown frame (0–1), in the order the user produced them.
 *
 * @private browser tab control
 */
export type TabInput =
    | { readonly type: 'mouse'; readonly action: 'move' | 'down' | 'up' | 'wheel'; readonly x: number; readonly y: number; readonly button?: 'left' | 'right' | 'middle' | 'none'; readonly buttons?: number; readonly clickCount?: number; readonly modifiers?: number; readonly deltaX?: number; readonly deltaY?: number }
    | { readonly type: 'key'; readonly action: 'down' | 'up'; readonly key: string; readonly code: string; readonly keyCode: number; readonly text?: string; readonly modifiers?: number; readonly location?: number; readonly repeat?: boolean; readonly command?: 'selectAll' | 'undo' | 'redo' }
    | { readonly type: 'text'; readonly text: string }
    | { readonly type: 'touch'; readonly action: 'start' | 'move' | 'end' | 'cancel'; readonly points: ReadonlyArray<{ readonly x: number; readonly y: number; readonly id: number }>; readonly modifiers?: number };

/**
 * One streamed frame: a JPEG of the tab's content and the CSS size it shows.
 *
 * @private browser tab control
 */
export type TabFrame = { readonly seq: number; readonly data: string; readonly width: number; readonly height: number };

/** An origin-scoped view of the current document and the browser actions safe to display in its toolbar.
 *
 * @private browser tab control
 */
export type RemoteTabNavigation = { readonly canGoBack: boolean; readonly canGoForward: boolean };

/** Result of a restricted toolbar action. Never includes a URL or Chrome's possibly sensitive error text.
 *
 * @private browser tab control
 */
export type RemoteTabNavigationResult = 'ok' | 'invalid-address' | 'origin-not-allowed' | 'unavailable';

/** One history entry from Chrome, not returned over the remote channel. */
type NavigationHistory = { readonly currentIndex: number; readonly entries: ReadonlyArray<{ readonly id: number; readonly url: string }> };

/** The size limit for the remote browser (CSS pixels), not its encoded stream size. */
const REMOTE_TAB_MAX_VIEWPORT = { width: 3840, height: 2400 };

/** Parse a permitted address shape, without normalizing bare hosts or allowing credentials in it. */
function remoteAddress(value: string): URL | undefined {
    if (!URL.canParse(value)) return undefined;
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url : undefined;
}

/**
 * A credential the user submitted on the website itself during manual sign-in, held only in protected memory while
 * its offer is current (never logged, traced or given to an agent).
 *
 * @private browser tab control
 */
export type SignInCandidate = { readonly origin: string; readonly username: string; readonly password: string };

/**
 * What a Wallet-originated control needs from the Wallet.
 *
 * @private browser tab control
 */
export type TabControlWallet = {
    /** Further identity providers whose submitted or chosen account identifies the user (beside `SIGN_IN_PROVIDERS`). */
    readonly providers?: ReadonlySet<string>;
    readonly request: string;
    readonly step?: number;
    readonly record?: string;
    /** The service the request needs. */
    readonly origin: string;
    readonly account?: string;
    /** Whether to offer saving the candidate after its verified sign-in (`none`: the same values are saved already). */
    readonly offer: (candidate: SignInCandidate) => Promise<{ readonly kind: 'none' | 'save' | 'update'; readonly account: string; readonly record?: string; readonly revision?: string }>;
    /** Saves the accepted candidate (ordinary encrypted add/update with duplicate and revision checks). */
    readonly save: (candidate: SignInCandidate, expected: { readonly record?: string; readonly revision?: string }) => Promise<string>;
    /** After the handoff: the original request is satisfied by this verified access (or the reason it is not). */
    readonly satisfy: (access: { readonly origin: string; readonly account?: string; readonly evidence: boolean }) => Promise<{ readonly resolved: boolean; readonly reason: string }>;
    /** Whether the request was settled meanwhile by another route, in the user's words (nothing while it is pending). */
    readonly settled?: () => string | undefined;
};

/**
 * Identity providers a website sign-in may continue at. Only these may show up in a private sign-in besides the
 * requested service, and only an account submitted or chosen at one of them can stand for the requested account.
 *
 * @private Wallet
 */
export const SIGN_IN_PROVIDERS: ReadonlySet<string> = new Set([
    'https://accounts.google.com',
    'https://appleid.apple.com',
    'https://account.apple.com',
    'https://login.microsoftonline.com',
    'https://login.live.com',
    'https://github.com',
    'https://www.facebook.com',
]);

/**
 * Name of the isolated world holding Wallet's login-form evidence capture (invisible to page scripts).
 */
const EVIDENCE_WORLD = 'ptbk-wallet-evidence';

/**
 * Binding the evidence capture reports through (exposed to the isolated world only).
 */
const EVIDENCE_BINDING = 'ptbkWalletEvidence';

/**
 * How often a Wallet sign-in tab is checked for a completed sign-in.
 */
const SIGN_IN_POLL_MS = 1_500;

/**
 * After a submission, a login form still shown this much later means the site refused the submitted values.
 */
const CANDIDATE_SETTLE_MS = 4_000;

/**
 * A viewer that stopped asking for frames for this long counts as gone (its terminal or window ended).
 */
const VIEWER_LEASE_MS = 25_000;

/**
 * Longest wait for an agent operation in flight on the tab before the user's control starts.
 */
const SETTLE_MS = 5_000;

/**
 * Most queued input events accepted in one batch.
 */
const MAX_INPUT_BATCH = 400;

/**
 * Captures the credential a user submits in a login form of the top-level page: only the password field and its
 * username field, at submission, never keystrokes or other fields (one-time codes, security answers, QR values).
 * A first step that asks only for the username keeps it for the password step of the same site.
 */
function evidenceScript(): string {
    return `(() => {
  if (window.top !== window || window.__ptbkEvidence) return;
  window.__ptbkEvidence = true;
  const report = (value) => { try { ${EVIDENCE_BINDING}(JSON.stringify(value)); } catch {} };
  // An account chosen from a provider's list instead of being typed: the one email address of the clicked item.
  const choose = (target) => {
    const item = target && target.closest && target.closest('[data-identifier], [data-email], [role=link], [role=button], li, button, a');
    if (!item) return;
    const text = item.getAttribute('data-identifier') || item.getAttribute('data-email') || (item.innerText || '').slice(0, 2000);
    const emails = [...new Set((text.match(/[^\\s<>()"',;:]+@[^\\s<>()"',;:]+\\.[^\\s<>()"',;:]+/g) || []).map((email) => email.toLowerCase()))];
    if (emails.length === 1) report({ origin: location.origin, chosen: emails[0] });
  };
  const textual = (input) => ['text', 'email', 'tel', ''].includes((input.getAttribute('type') || '').toLowerCase());
  const capture = (scope) => {
    const root = scope && scope.querySelectorAll ? scope : document;
    const inputs = [...root.querySelectorAll('input')];
    const password = inputs.find((input) => input.type === 'password' && input.value && !/one-time-code/i.test(input.autocomplete || ''));
    const named = (list) => list.find((input) => /username|email/i.test(input.autocomplete || '')) || list.find((input) => input.type === 'email') || list[list.length - 1];
    if (!password) {
      const user = named(inputs.filter((input) => textual(input) && input.value && !/one-time-code/i.test(input.autocomplete || '')));
      if (user) report({ origin: location.origin, username: user.value });
      return;
    }
    const before = inputs.filter((input) => textual(input) && input.value && (input.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING));
    const user = named(before);
    report({ origin: location.origin, username: user ? user.value : '', password: password.value });
  };
  document.addEventListener('submit', (event) => capture(event.target), true);
  document.addEventListener('keydown', (event) => { if (event.key === 'Enter' && event.target && event.target.tagName === 'INPUT') capture(event.target.form || document); }, true);
  document.addEventListener('click', (event) => { const button = event.target && event.target.closest && event.target.closest('button, input[type=submit], [role=button]'); if (button) capture(button.form || button.closest('form') || document); choose(event.target); }, true);
})()`;
}

/**
 * Clears protected values left in a page (password, one-time code and card fields) and reports what stayed.
 */
function protectInputsScript(): string {
    return `(() => {
  const protectedInput = (input) => (input.type || '').toLowerCase() === 'password' || /one-time-code|current-password|new-password|cc-number|cc-csc/i.test(input.autocomplete || '');
  let cleared = 0;
  for (const input of document.querySelectorAll('input')) {
    if (!protectedInput(input) || !input.value) continue;
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    cleared++;
  }
  const left = [...document.querySelectorAll('input')].filter((input) => protectedInput(input) && input.value).length;
  return { cleared, left };
})()`;
}

/**
 * The selected text of the page or of its focused text field (never a password field).
 */
function selectionScript(maxLength = Infinity): string {
    return `(() => {
  const limit = ${maxLength};
  let doc = document;
  let active = doc.activeElement;
  while (active) {
    if (active.shadowRoot?.activeElement) { active = active.shadowRoot.activeElement; continue; }
    if (active.tagName === 'IFRAME' || active.tagName === 'FRAME') {
      if (!active.contentDocument) return '';
      doc = active.contentDocument;
      active = doc.activeElement;
      continue;
    }
    break;
  }
  if (active?.tagName === 'INPUT' && (active.type === 'password' || /one-time-code|current-password|new-password|cc-number|cc-csc/i.test(active.autocomplete || ''))) return '';
  if (active && (active.tagName === 'TEXTAREA' || (active.tagName === 'INPUT' && /^(text|search|url|tel|email|number|)$/i.test(active.type || '')))) {
    const start = active.selectionStart ?? 0, end = active.selectionEnd ?? 0;
    return String(active.value || '').slice(start, Math.min(end, start + limit));
  }
  return String(doc.getSelection() || '').slice(0, limit);
})()`;
}

/**
 * Whether two secrets are equal (constant time).
 */
function sameSecret(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Clamps a relative position to the frame.
 */
function unit(value: number): number {
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/**
 * Live control of one real tab of a project browser by the user: the tab is reserved at the shared browser-control
 * boundary first (every engine of the profile then keeps its automation, inspection and recording away from it), in-
 * flight work settles, and only then the tab is streamed to one viewer whose inputs reach it in order. The user keeps
 * it as long as they need; only an explicit handoff returns it, after protected values are cleared from it. Closing the
 * viewer detaches it without a handoff; a lost tab or browser ends the control without assuming authorization.
 *
 * @private browser tab control
 */
export class TabControlSession {
    public readonly id = `tab-${randomBytes(4).toString('hex')}`;
    /** The viewer's scoped grant (rotated when control is reopened with fresh access). */
    private grantValue = randomBytes(18).toString('base64url');
    private stateValue: TabControlState = 'opening';
    private viewer: TabViewerState = 'waiting';
    private viewerSeenAt = Date.now();
    private url?: string;
    private title?: string;
    private canGoBack = false;
    private canGoForward = false;
    private limitations: string[] = [];
    private problem?: string;
    private outcome?: string;
    private readonly startedAt = new Date().toISOString();
    private endedAt?: string;
    private generation = '';
    private sessionId?: string;
    private readonly children = new Set<string>();
    private readonly unsubscribe: Array<() => void> = [];
    private frame?: TabFrame;
    private frameSeq = 0;
    private version = 0;
    private readonly waiters = new Set<() => void>();
    private screencasting = false;
    private viewport = { width: 1280, height: 800, scale: 1 };
    private metricsOverridden = false;
    private touchEmulated = false;
    private drag?: Record<string, unknown>;
    private lastPoint = { x: 0, y: 0 };
    private queue: Promise<void> = Promise.resolve();
    private timer?: NodeJS.Timeout;
    private evidenceScriptId?: string;
    private candidate?: SignInCandidate;
    private candidateAt = 0;
    private signedInAs?: string;
    /** The account last submitted or chosen at an identity provider during this sign-in (nonsecret, in memory only). */
    private providerAccount?: string;
    /** A provider popup reports its account to the sign-in tab that opened it and keeps nothing itself. */
    private reportAccount?: (origin: string, account: string) => void;
    private pendingUsername?: { readonly origin: string; readonly username: string };
    private sawLoginForm = false;
    private signIn?: { detected: boolean; origin?: string };
    private offer?: { readonly id: string; readonly kind: 'save' | 'update'; readonly origin: string; readonly account: string; readonly candidate: SignInCandidate; readonly record?: string; readonly revision?: string };
    private scanning = false;
    private lastScan = 0;
    private claimed = false;
    private desktopHeld = false;
    private unsettledAtClaim = false;
    /** A task-bound return gates remote and Console writes together before checking the tab. */
    private handingBack = false;

    private constructor(
        private readonly browser: ProjectBrowser,
        private readonly link: CdpLink,
        public readonly targetId: string,
        public readonly purpose: 'wallet' | 'browse' | 'handoff',
        private readonly task: string | undefined,
        private readonly wallet: TabControlWallet | undefined,
        private readonly host: { readonly onChange: () => void; readonly log: (text: string) => void },
    ) {}

    /**
     * Takes control of a tab for the user: an existing tab (`target`), or a new tab of the same profile at `url`.
     * The reservation is made before anything is shown; a tab another user surface controls is refused.
     */
    public static async open(input: {
        readonly browser: ProjectBrowser;
        readonly target?: string;
        readonly url?: string;
        readonly purpose: 'wallet' | 'browse' | 'handoff';
        readonly wallet?: TabControlWallet;
        readonly taskKey?: string;
        readonly host: { readonly onChange: () => void; readonly log: (text: string) => void };
    }): Promise<TabControlSession> {
        const link = await input.browser.link();
        const profile = input.browser.profile;
        if (!profile) throw new PtbkError(`The browser "${input.browser.name}" is not connected.`, { kind: 'technical' });
        if (input.purpose === 'handoff' && (!input.target || !input.taskKey)) throw new PtbkError('A handoff needs an exact task and tab.', { kind: 'usage' });
        let targetId = input.target;
        let created = false;
        if (!targetId) {
            targetId = String((await link.send('Target.createTarget', { url: input.url ? browserAddress(input.url) : 'about:blank' })).targetId);
            created = true;
        }
        const pages = await input.browser.pages();
        if (!pages.some((page) => page.targetId === targetId)) throw new PtbkError('That tab is no longer open.', { kind: 'not-found' });
        const owner = input.browser.ownerOf(targetId)?.scope;
        if (input.purpose === 'handoff' && owner !== input.taskKey) throw new PtbkError('That tab no longer belongs to this task.', { kind: 'conflict' });
        const session = new TabControlSession(input.browser, link, targetId, input.purpose, owner, input.wallet, input.host);
        try {
            session.generation = randomBytes(9).toString('hex');
            await input.browser.reservations.reserve(profile, { targetId, generation: session.generation, instanceId: input.browser.instanceId, project: input.browser.projectRoot, purpose: input.purpose });
        } catch (error) {
            if (created) await link.send('Target.closeTarget', { targetId }).catch(() => undefined);
            throw error;
        }
        input.browser.invalidateReservations();
        try {
            await session.start(profile);
        } catch (error) {
            await session.release(`Control could not start: ${errorMessage(error)}`, 'lost');
            throw error;
        }
        return session;
    }

    /** The viewer's grant (given only to the client presenting the viewer). */
    public get grant(): string {
        return this.grantValue;
    }

    /** The lifecycle state. */
    public get state(): TabControlState {
        return this.stateValue;
    }

    /** Whether the control is over (returned, ended or lost). */
    public get over(): boolean {
        return this.stateValue === 'returned' || this.stateValue === 'ended' || this.stateValue === 'lost';
    }

    /** Whether a presented viewer grant is the current one. */
    public authorized(grant: string): boolean {
        return !this.over && sameSecret(grant, this.grantValue);
    }

    /** A physical takeover can only reuse an actual protected browser window and an exact reservation. */
    public async desktopReservation(grant: string): Promise<{ targetId: string; generation: string } | undefined> {
        const profile = this.browser.profile;
        if (!this.authorized(grant) || this.stateValue !== 'controlled' || !this.browser.headful || !profile || !this.generation ||
            this.unsettledAtClaim || (await this.browser.reservations.rawEndpoints(profile, true)).length)
            return undefined;
        return { targetId: this.targetId, generation: this.generation };
    }

    /** Keep this reservation attached, with tab input and hand-back unavailable during the native desktop lease. */
    public async holdForDesktop(grant: string): Promise<() => void> {
        this.require(grant);
        this.desktopHeld = true;
        this.viewerSeenAt = Date.now();
        await this.queue;
        await this.stopScreencast();
        if (this.sessionId && this.metricsOverridden) {
            await this.link.send('Emulation.clearDeviceMetricsOverride', {}, this.sessionId).catch(() => undefined);
            this.metricsOverridden = false;
        }
        return () => { this.desktopHeld = false; this.viewerSeenAt = Date.now(); };
    }

    /** Direct popup targets opened by this tab. A viewer may never adopt an unrelated tab of the shared profile. */
    public async signInPopups(): Promise<readonly { targetId: string; url: string }[]> {
        const result = await this.link.send('Target.getTargets');
        const targets = result.targetInfos as {type: string; targetId: string; openerId?: string; url: string}[];
        return targets.filter(target => target.type === 'page' && target.openerId === this.targetId);
    }

    /** Reserve one direct child using the same profile-wide exclusion as the original sign-in tab. */
    public async openSignInPopup(target: string): Promise<TabControlSession> {
        if (!(await this.signInPopups()).some(popup => popup.targetId === target)) throw new PtbkError('The sign-in popup closed.', {kind: 'not-found'});
        const popup = await TabControlSession.open({browser:this.browser, target, purpose:'browse', host:this.host, ...(this.purpose === 'browse' && this.wallet ? {wallet: this.wallet} : {})});
        if (this.wallet && popup.sessionId) {
            popup.reportAccount = (origin, account) => this.noteProviderAccount(origin, account);
            if (!popup.wallet) await popup.installEvidence(popup.sessionId);
        }
        return popup;
    }

    /** Return the current main document identity directly from Chrome, including across cross-origin redirects. */
    private async remoteDocument(): Promise<{origin:string; loader:string} | undefined> {
        if (!this.sessionId || this.over) return undefined;
        const reply = await this.link.send('Page.getFrameTree', {}, this.sessionId);
        const frame = (reply.frameTree as { frame?: {url?: string; loaderId?: string} })?.frame;
        if (!frame?.url || !frame.loaderId || !URL.canParse(frame.url)) return undefined;
        const url = new URL(frame.url);
        return url.protocol === 'https:' ? {origin:url.origin, loader:frame.loaderId} : undefined;
    }

    /** Attach the remote viewer without enabling an unrestricted local screencast. */
    public remoteAttached(grant:string): void {
        this.require(grant);
        this.viewer = 'connected';
        this.viewerSeenAt = Date.now();
        this.changed();
    }

    /**
     * The remote viewport follows the popup's content area in CSS pixels. Unlike the terminal viewer, this viewer
     * also emulates the viewport on a headful browser. The override is local to the reserved tab, not its real desktop
     * window, and is cleared by release before an agent can use the tab again.
     */
    public async remoteResize(grant: string, width: number, height: number): Promise<void> {
        this.require(grant);
        const next = {
            width: Math.min(REMOTE_TAB_MAX_VIEWPORT.width, Math.max(1, Math.round(width))),
            height: Math.min(REMOTE_TAB_MAX_VIEWPORT.height, Math.max(1, Math.round(height))),
            scale: 1,
        };
        if (!this.sessionId || (this.metricsOverridden && this.viewport.width === next.width && this.viewport.height === next.height && this.viewport.scale === 1)) return;
        await this.link.send(
            'Emulation.setDeviceMetricsOverride',
            { width: next.width, height: next.height, deviceScaleFactor: 1, mobile: false },
            this.sessionId,
        );
        this.viewport = next;
        this.metricsOverridden = true;
    }

    /** Chrome history must stay in the engine. A tab that cannot be read has no available history actions. */
    private async remoteHistory(): Promise<NavigationHistory | undefined> {
        if (!this.sessionId || this.over) return undefined;
        return (await this.link.send('Page.getNavigationHistory', {}, this.sessionId).catch(() => undefined)) as NavigationHistory | undefined;
    }

    /** The actual document origin, never an address reported by the viewer. */
    public async manualCurrentOrigin(grant: string): Promise<string | undefined> {
        this.require(grant);
        return (await this.remoteDocument())?.origin;
    }

    /** Only the current and adjacent history origins, for the manual navigation check. @private browser tab control */
    public async manualNavigationOrigins(grant: string): Promise<string[]> {
        this.require(grant);
        const history = await this.remoteHistory();
        if (!history) return [];
        return history.entries.slice(Math.max(0, history.currentIndex - 1), history.currentIndex + 2)
            .flatMap(entry => URL.canParse(entry.url) ? [new URL(entry.url).origin] : []);
    }

    /** Whether the immediately adjacent history entry stays within this sign-in session's allowlist. */
    private allowedHistoryEntry(history: NavigationHistory | undefined, offset: number, allowed: (origin: string) => boolean): number | undefined {
        const entry = history?.entries[history.currentIndex + offset];
        const url = entry && remoteAddress(entry.url);
        return url && allowed(url.origin) ? entry.id : undefined;
    }

    /** Perform one explicit browser toolbar action without granting navigation outside the sign-in allowlist. */
    public async remoteNavigate(
        grant: string,
        action: 'go' | 'back' | 'forward' | 'reload',
        address: string | undefined,
        allowed: (origin: string) => boolean,
        current: () => boolean,
    ): Promise<RemoteTabNavigationResult> {
        this.require(grant);
        const sessionId = this.sessionId;
        const active = () => !this.handingBack && this.stateValue === 'controlled' && this.viewer === 'connected' && this.authorized(grant) && current();
        if (!sessionId || !active()) return 'unavailable';
        try {
            if (action === 'go') {
                const url = address && remoteAddress(address);
                if (!url) return 'invalid-address';
                if (!allowed(url.origin)) return 'origin-not-allowed';
                const result = await this.link.send('Page.navigate', { url: url.href }, sessionId);
                return result.errorText || result.isDownload ? 'unavailable' : 'ok';
            }
            const doc = await this.remoteDocument();
            if (!doc || !allowed(doc.origin)) return 'origin-not-allowed';
            if (action === 'reload') {
                if (!active()) return 'unavailable';
                await this.link.send('Page.reload', { loaderId: doc.loader }, sessionId);
                return 'ok';
            }
            const history = await this.remoteHistory();
            const entry = this.allowedHistoryEntry(history, action === 'back' ? -1 : 1, allowed);
            if (entry === undefined || !active()) return 'unavailable';
            await this.link.send('Page.navigateToHistoryEntry', { entryId: entry }, sessionId);
            return 'ok';
        } catch {
            return 'unavailable';
        }
    }

    /** Capture only a permitted document that stays in place for the entire capture. Never use a buffered frame from an earlier origin. */
    public async remoteFrame(grant: string, allowed: (origin: string) => boolean, capture: boolean, browserChrome = false): Promise<{ origin?: string; loader?: string; width?: number; height?: number; jpeg?: Buffer; navigation?: RemoteTabNavigation }> {
        this.require(grant);
        this.viewerSeenAt = Date.now();
        const doc = await this.remoteDocument();
        if (!doc || !allowed(doc.origin)) return {};
        if (!capture) return doc;
        const [metrics, history] = await Promise.all([
            this.link.send('Page.getLayoutMetrics', {}, this.sessionId),
            browserChrome ? this.remoteHistory() : undefined,
        ]);
        const viewport = metrics.cssVisualViewport as {clientWidth: number; clientHeight: number; pageX: number; pageY: number};
        const width = Math.max(1, Math.round(viewport.clientWidth)), height = Math.max(1, Math.round(viewport.clientHeight));
        let image: Buffer | undefined;
        const scale = Math.min(1, (browserChrome ? 1920 : 1200) / width, (browserChrome ? 1200 : 900) / height);
        const qualityLadder: ReadonlyArray<readonly [number, number]> = browserChrome ? [[1, 68], [0.8, 55], [0.55, 48], [0.32, 38]] : [[1, 58], [0.6, 58], [0.35, 58]];
        for (const [factor, quality] of qualityLadder) {
            const snap = await this.link.send('Page.captureScreenshot', {format:'jpeg', quality, captureBeyondViewport:false, clip:{x:viewport.pageX,y:viewport.pageY,width,height,scale:scale*factor}}, this.sessionId);
            const jpeg = Buffer.from(String(snap.data), 'base64');
            if (jpeg.length <= 65536 - 13) { image = jpeg; break; }
        }
        const after = await this.remoteDocument();
        if (this.handingBack || !after || after.origin !== doc.origin || after.loader !== doc.loader) return {};
        return {
            ...doc, width, height, jpeg: image,
            ...(browserChrome ? { navigation: {
                canGoBack: this.allowedHistoryEntry(history, -1, allowed) !== undefined,
                canGoForward: this.allowedHistoryEntry(history, 1, allowed) !== undefined,
            } } : {}),
        };
    }

    /** Apply input to exactly the document last shown to the remote owner. Coordinates already use viewport CSS pixels. */
    public async remoteInput(grant: string, shown: {origin:string; loader:string}, method: string, params: Record<string, unknown>, current: () => boolean): Promise<boolean> {
        this.require(grant);
        if (this.stateValue !== 'controlled' || !this.sessionId) return false;
        const doc = await this.remoteDocument();
        if (this.handingBack || !doc || doc.origin !== shown.origin || doc.loader !== shown.loader || !this.authorized(grant) || !current()) return false;
        this.viewerSeenAt = Date.now();
        if (method === 'Input.dispatchMouseEvent') await this.dispatchMouse(params, this.sessionId);
        else await this.link.send(method, params, this.sessionId);
        return true;
    }

    /**
     * Transfer only explicit plain text for the current remote controller and displayed document.
     * Never touch the engine OS clipboard. Check the grant and document again before returning selection text.
     */
    public async remoteClipboard(grant: string, shown: { origin: string; loader: string }, action: 'copy' | 'paste', text: string | undefined, current: () => boolean): Promise<{ status: 'ok' | 'blocked' | 'unavailable'; text?: string }> {
        const sessionId = this.sessionId;
        if (!sessionId || !this.authorized(grant) || this.stateValue !== 'controlled' || this.handingBack || !current()) return { status: 'blocked' };
        const valid = async () => {
            const doc = await this.remoteDocument();
            return !this.handingBack && this.stateValue === 'controlled' && this.sessionId === sessionId &&
                this.authorized(grant) && current() && doc?.origin === shown.origin && doc.loader === shown.loader;
        };
        try {
            if (!(await valid())) return { status: 'blocked' };
            this.viewerSeenAt = Date.now();
            if (action === 'paste') {
                if (text) await this.link.send('Input.insertText', { text }, sessionId);
                return { status: 'ok' };
            }
            const result = await this.link.send('Runtime.evaluate', { expression: selectionScript(4097), returnByValue: true }, sessionId);
            const selected = (result.result as { value?: unknown } | undefined)?.value;
            if (!(await valid())) return { status: 'blocked' };
            return typeof selected === 'string' ? { status: 'ok', text: selected } : { status: 'unavailable' };
        } catch {
            // The CDP result and request may contain clipboard data. Never log the exception.
            return { status: 'unavailable' };
        }
    }

    /** The shared view. */
    public view(): TabControlView {
        return {
            id: this.id,
            browser: this.browser.name,
            targetId: this.targetId,
            purpose: this.purpose,
            ...(this.wallet?.record ? {record:this.wallet.record} : this.wallet?.request ? { request: this.wallet.request, requestStep: this.wallet.step } : {}),
            ...(this.task ? { task: this.task } : {}),
            state: this.stateValue,
            viewer: this.viewer,
            ...(this.url ? { url: this.url } : {}),
            ...(this.title ? { title: this.title } : {}),
            canGoBack: this.canGoBack,
            canGoForward: this.canGoForward,
            mode: this.browser.headful ? 'headful' : 'headless',
            limitations: [...this.limitations],
            ...(this.signIn ? { signIn: { ...this.signIn } } : {}),
            ...(this.offer ? { offer: { id: this.offer.id, kind: this.offer.kind, origin: this.offer.origin, account: this.offer.account } } : {}),
            ...(this.requestNote() ? { requestSettled: this.requestNote()! } : {}),
            ...(this.problem ? { problem: this.problem } : {}),
            ...(this.outcome ? { outcome: this.outcome } : {}),
            startedAt: this.startedAt,
            ...(this.endedAt ? { endedAt: this.endedAt } : {}),
        };
    }

    /** A note that the Wallet request was settled elsewhere while this tab is still controlled (never after its end). */
    private requestNote(): string | undefined {
        if (!this.wallet?.settled || this.over) return undefined;
        try {
            return this.wallet.settled();
        } catch {
            return undefined;
        }
    }

    /** Publishes a change to pollers and every client. */
    private changed(): void {
        this.version++;
        for (const wake of [...this.waiters]) wake();
        this.host.onChange();
    }

    /**
     * Starts control: limitations are stated, in-flight work of every engine settles at a safe boundary (each engine
     * sees the reservation within its cache bound), then the tab is attached with its own DevTools session.
     */
    private async start(profile: string): Promise<void> {
        const raw = await this.browser.reservations.rawEndpoints(profile).catch(() => []);
        if (raw.length) this.limitations.push(`${raw.length === 1 ? 'An agent task has' : `${raw.length} agent tasks have`} the browser's raw DevTools endpoint; Promptbook cannot hold scripts using it back from this tab.`);
        const settleUntil = Date.now() + SETTLE_MS;
        await new Promise((resolve) => setTimeout(resolve, RESERVATION_CACHE_MS + 100));
        while (this.browser.busyOn(this.targetId) && Date.now() < settleUntil) await new Promise((resolve) => setTimeout(resolve, 100));
        if (this.browser.busyOn(this.targetId)) {
            if (this.purpose === 'handoff') throw new PtbkError('The agent is still finishing an operation in the tab. Try again once it settles.', { kind: 'conflict' });
            this.unsettledAtClaim = true;
            this.limitations.push('An agent operation was still running in this tab when you took it; it may finish its last step.');
        }
        // This engine's task working in the tab gives it up now (its recording pauses with a labelled gap).
        await this.browser.yieldToUser(this.targetId);
        const attached = await this.link.send('Target.attachToTarget', { targetId: this.targetId, flatten: true });
        this.sessionId = String(attached.sessionId);
        const sessionId = this.sessionId;
        this.unsubscribe.push(
            this.link.on((message) => this.event(message)),
            this.link.onClose(() => void this.release('The browser closed or restarted, so your control of the tab ended. Nothing was handed back to the agent.', 'lost')),
        );
        await this.link.send('Page.enable', {}, sessionId);
        await this.link.send('Runtime.enable', {}, sessionId);
        // Frames of other sites in this tab, for clearing protected values at handoff.
        await this.link.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => undefined);
        await this.link.send('Input.setInterceptDrags', { enabled: true }, sessionId).catch(() => undefined);
        // A tab in the background paints no frames: the controlled tab behaves as focused whichever tab is active (a
        // visible window also brings it to the front, where the user may look at it directly).
        await this.link.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId).catch(() => undefined);
        if (this.browser.headful && this.purpose !== 'handoff') await this.link.send('Page.bringToFront', {}, sessionId).catch(() => undefined);
        if (this.wallet) await this.installEvidence(sessionId);
        await this.refreshLocation();
        this.stateValue = 'controlled';
        this.timer = setInterval(() => void this.tick(), 1_000);
        this.timer.unref();
        this.host.log(`Browser "${this.browser.name}": the user took control of a tab${this.wallet ? ` to sign in to ${this.wallet.origin}` : ''}.`);
        this.changed();
    }

    /** Wallet's narrowly scoped evidence of a submitted login form, in an isolated world of the tab. */
    private async installEvidence(sessionId: string): Promise<void> {
        await this.link.send('Runtime.addBinding', { name: EVIDENCE_BINDING, executionContextName: EVIDENCE_WORLD }, sessionId).catch(() => undefined);
        const added = await this.link.send('Page.addScriptToEvaluateOnNewDocument', { source: evidenceScript(), worldName: EVIDENCE_WORLD }, sessionId).catch(() => undefined);
        this.evidenceScriptId = added?.identifier ? String(added.identifier) : undefined;
        const tree = (await this.link.send('Page.getFrameTree', {}, sessionId).catch(() => undefined)) as { frameTree?: { frame?: { id?: string } } } | undefined;
        const frameId = tree?.frameTree?.frame?.id;
        if (!frameId) return;
        const world = await this.link.send('Page.createIsolatedWorld', { frameId, worldName: EVIDENCE_WORLD }, sessionId).catch(() => undefined);
        if (world?.executionContextId) await this.link.send('Runtime.evaluate', { expression: evidenceScript(), contextId: world.executionContextId }, sessionId).catch(() => undefined);
    }

    /** Protocol events of the controlled tab. */
    private event(message: Record<string, unknown>): void {
        const params = (message.params ?? {}) as Record<string, unknown>;
        if (message.method === 'Target.detachedFromTarget' && params.sessionId === this.sessionId && !this.over && this.stateValue !== 'opening') {
            void this.release('The tab was closed, so your control of it ended. Nothing was handed back to the agent.', 'lost');
            return;
        }
        if (message.method === 'Target.attachedToTarget' && message.sessionId === this.sessionId) {
            const child = String(params.sessionId ?? '');
            if (child) this.children.add(child);
            return;
        }
        if (message.method === 'Target.detachedFromTarget' && message.sessionId === this.sessionId) {
            this.children.delete(String(params.sessionId ?? ''));
            return;
        }
        if (message.sessionId !== this.sessionId) return;
        switch (message.method) {
            case 'Page.screencastFrame': {
                // Acknowledged at once: under backpressure only the newest frame is kept, stale ones are dropped.
                void this.link.send('Page.screencastFrameAck', { sessionId: params.sessionId }, this.sessionId).catch(() => undefined);
                const metadata = (params.metadata ?? {}) as { deviceWidth?: number; deviceHeight?: number };
                this.frame = { seq: ++this.frameSeq, data: String(params.data ?? ''), width: Number(metadata.deviceWidth) || this.viewport.width, height: Number(metadata.deviceHeight) || this.viewport.height };
                this.version++;
                for (const wake of [...this.waiters]) wake();
                break;
            }
            case 'Page.frameNavigated': {
                const frame = params.frame as { parentId?: string; url?: string } | undefined;
                if (frame && !frame.parentId) void this.refreshLocation();
                break;
            }
            case 'Page.navigatedWithinDocument':
            case 'Page.loadEventFired':
                void this.refreshLocation();
                break;
            case 'Input.dragIntercepted':
                this.drag = (params.data ?? {}) as Record<string, unknown>;
                void this.link.send('Input.dispatchDragEvent', { type: 'dragEnter', x: this.lastPoint.x, y: this.lastPoint.y, data: this.drag }, this.sessionId).catch(() => undefined);
                break;
            case 'Runtime.bindingCalled':
                if (params.name === EVIDENCE_BINDING) this.evidence(String(params.payload ?? ''));
                break;
        }
    }

    /** The actual address, title and history position of the tab. */
    private async refreshLocation(): Promise<void> {
        if (!this.sessionId || this.over) return;
        const history = (await this.link.send('Page.getNavigationHistory', {}, this.sessionId).catch(() => undefined)) as { currentIndex?: number; entries?: Array<{ url?: string; title?: string }> } | undefined;
        if (!history?.entries?.length) return;
        const index = Math.min(history.entries.length - 1, Math.max(0, history.currentIndex ?? 0));
        const entry = history.entries[index]!;
        if (this.purpose === 'browse' && entry.url && URL.canParse(entry.url)) {
            const origin = new URL(entry.url).origin;
            if (this.candidate && this.candidate.origin !== origin) this.candidate = undefined;
            if (this.offer && this.offer.origin !== origin) this.offer = undefined;
        }
        const next = { url: entry.url ?? this.url, title: entry.title ?? this.title, back: index > 0, forward: index < history.entries.length - 1 };
        if (next.url === this.url && next.title === this.title && next.back === this.canGoBack && next.forward === this.canGoForward) return;
        this.url = next.url;
        this.title = next.title;
        this.canGoBack = next.back;
        this.canGoForward = next.forward;
        this.changed();
    }

    /** A credential submitted on the website (kept only while it can become an offer). */
    private evidence(payload: string): void {
        let value: { origin?: string; username?: string; password?: string; chosen?: string };
        try {
            value = JSON.parse(payload) as typeof value;
        } catch {
            return;
        }
        if (typeof value.origin !== 'string' || !/^https?:/.test(value.origin)) return;
        const account = value.chosen || value.username;
        if (typeof account === 'string' && account) (this.reportAccount ?? ((origin, name) => this.noteProviderAccount(origin, name)))(value.origin, account);
        // A popup is only followed for its account: whatever password was entered there is dropped here.
        if (this.reportAccount || value.chosen) return;
        if (typeof value.password !== 'string' || !value.password) {
            if (typeof value.username === 'string' && value.username) this.pendingUsername = { origin: value.origin, username: value.username.slice(0, 320) };
            return;
        }
        const username = value.username || (this.pendingUsername && serviceMatches(this.pendingUsername.origin, value.origin) ? this.pendingUsername.username : '');
        // A newer submission replaces the previous candidate; an offer for the earlier one becomes obsolete.
        this.candidate = { origin: value.origin, username: String(username).slice(0, 320), password: value.password.slice(0, 1024) };
        this.candidateAt = Date.now();
        if (this.offer) {
            this.offer = undefined;
            this.changed();
        }
    }

    /** Remembers who the user signs in as at a known identity provider; the latest submission or choice counts. */
    private noteProviderAccount(origin: string, account: string): void {
        if (this.over || !this.wallet || !(SIGN_IN_PROVIDERS.has(origin) || this.wallet.providers?.has(origin))) return;
        this.providerAccount = account.trim().slice(0, 320).toLowerCase();
    }

    /** Periodic duties: the viewer lease and Wallet's sign-in detection. */
    private async tick(): Promise<void> {
        if (this.over) return;
        if (this.purpose === 'wallet' && this.wallet && !this.claimed && (Date.now() - Date.parse(this.startedAt) > 10 * 60_000 || this.wallet.settled?.())) {
            await this.endUse();
            return;
        }
        if (!this.desktopHeld && this.viewer === 'connected' && Date.now() - this.viewerSeenAt > VIEWER_LEASE_MS) this.viewerDetached();
        if (this.wallet && !this.scanning && this.stateValue === 'controlled' && Date.now() - this.lastScan >= SIGN_IN_POLL_MS) {
            this.scanning = true;
            this.lastScan = Date.now();
            try {
                await this.detectSignIn();
            } finally {
                this.scanning = false;
            }
        }
    }

    /** The login state of the tab's page, read in an isolated world (undefined when it cannot be read). */
    private async scan(): Promise<LoginScan | undefined> {
        if (!this.sessionId) return undefined;
        const tree = (await this.link.send('Page.getFrameTree', {}, this.sessionId).catch(() => undefined)) as { frameTree?: { frame?: { id?: string } } } | undefined;
        const frameId = tree?.frameTree?.frame?.id;
        if (!frameId) return undefined;
        const world = await this.link.send('Page.createIsolatedWorld', { frameId, worldName: 'ptbk-wallet-scan' }, this.sessionId).catch(() => undefined);
        if (!world?.executionContextId) return undefined;
        const result = await this.link.send('Runtime.evaluate', { expression: loginFormScript(), contextId: world.executionContextId, returnByValue: true }, this.sessionId).catch(() => undefined);
        return (result?.result as { value?: LoginScan } | undefined)?.value;
    }

    /** Wallet: notices a completed sign-in to the requested service and prepares the save offer for its credential. */
    private async detectSignIn(): Promise<void> {
        const wallet = this.wallet!;
        const scan = await this.scan();
        if (!scan?.origin || !/^https?:/.test(scan.origin) || (this.purpose === 'browse' && scan.blank)) return;
        const related = (() => {
            try {
                return serviceMatches(normalizeOrigin(scan.origin), wallet.origin);
            } catch {
                return false;
            }
        })();
        const form = scan.password || scan.username || scan.otp || scan.captcha || scan.approval || Boolean(scan.providers?.length);
        if (form) {
            if (related) this.sawLoginForm = true;
            // The password form came back well after the submission: the site refused those values, so they are no
            // credential to offer (a further step such as a one-time code keeps the candidate).
            if (scan.password && this.candidate && serviceMatches(this.candidate.origin, scan.origin) && Date.now() - this.candidateAt > CANDIDATE_SETTLE_MS) this.candidate = undefined;
            return;
        }
        const candidate = this.candidate;
        const signedIn = related && (this.sawLoginForm || Boolean(candidate));
        // The account the submitted credential signed in (its username, nonsecret, kept in memory for revalidation).
        if (signedIn && candidate?.username && serviceMatches(candidate.origin, scan.origin)) this.signedInAs = candidate.username;
        if (signedIn && !this.signIn?.detected) {
            this.signIn = { detected: true, origin: normalizeOrigin(scan.origin) };
            this.changed();
        }
        // The offer appears only once the submitted credential is associated with a sign-in to its own service.
        if (!candidate || this.offer || !candidate.username || !serviceMatches(candidate.origin, scan.origin)) return;
        if (this.purpose === 'browse' && (candidate.origin !== scan.origin || !/^https:/.test(scan.origin))) return;
        const decision = await wallet.offer(candidate).catch(() => undefined);
        if (this.candidate !== candidate || this.over) return;
        if (!decision || decision.kind === 'none') {
            // The same values are saved already: no prompt, and nothing is kept.
            this.candidate = undefined;
            return;
        }
        this.offer = { id: randomBytes(4).toString('hex'), kind: decision.kind, origin: normalizeOrigin(candidate.origin), account: decision.account, candidate, ...(decision.record ? { record: decision.record } : {}), ...(decision.revision ? { revision: decision.revision } : {}) };
        this.changed();
    }

    /** Fill a chosen stored login in the exact displayed document, without submitting or exporting its values. @private browser tab control */
    public async fillManualLogin(grant: string, origin: string, username: string, password: string, current: () => boolean): Promise<boolean> {
        const sessionId = this.sessionId;
        if (this.purpose !== 'browse' || !sessionId || !this.authorized(grant) || this.stateValue !== 'controlled' || !current()) return false;
        const doc = await this.remoteDocument();
        if (!doc || doc.origin !== origin) return false;
        const tree = await this.link.send('Page.getFrameTree', {}, sessionId) as { frameTree?: { frame?: { id?: string } } };
        const frameId = tree.frameTree?.frame?.id;
        if (!frameId) return false;
        const world = await this.link.send('Page.createIsolatedWorld', { frameId, worldName: 'ptbk-manual-wallet-fill' }, sessionId);
        if (!world.executionContextId || !current() || !this.authorized(grant)) return false;
        const latest = await this.remoteDocument();
        if (latest?.origin !== origin || latest.loader !== doc.loader || !current()) return false;
        const expression = `(() => {
            if (location.origin !== ${JSON.stringify(origin)}) return false;
            const scan = ${loginFormScript()};
            if (scan.captcha || scan.otp || !scan.password) return false;
            const user = document.querySelector('[data-ptbk-wallet="username"]');
            const pass = document.querySelector('[data-ptbk-wallet="password"]');
            if (!(pass instanceof HTMLInputElement) || pass.type !== 'password' || pass.autocomplete === 'new-password' || !(user instanceof HTMLInputElement)) return false;
            const set = (field, value) => {
                if (!field) return;
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
                field.dispatchEvent(new Event('input', { bubbles: true }));
                field.dispatchEvent(new Event('change', { bubbles: true }));
            };
            set(user, ${JSON.stringify(username)});
            set(pass, ${JSON.stringify(password)});
            return true;
        })()`;
        try {
            const result = await this.link.send('Runtime.evaluate', {expression, contextId: world.executionContextId, returnByValue: true }, sessionId);
            return (result.result as { value?: boolean } | undefined)?.value === true;
        } catch { return false; }
    }

    /**
     * Answers Wallet's save offer for this occurrence: Yes saves through the ordinary encrypted add/update, No discards
     * the candidate. Either way the current sign-in stays and the tab stays with the user. A stale answer saves nothing.
     */
    public async answerOffer(offerId: string, answer: 'yes' | 'no'): Promise<string> {
        const offer = this.offer;
        if (!offer || offer.id !== offerId || !this.wallet) throw new PtbkError('This save offer is no longer current; nothing was saved.', { kind: 'conflict' });
        this.offer = undefined;
        this.candidate = undefined;
        let outcome: string;
        if (answer === 'yes') {
            try {
                outcome = await this.wallet.save(offer.candidate, { record: offer.record, revision: offer.revision });
            } catch (error) {
                outcome = `The password was not saved: ${errorMessage(error)} You stay signed in.`;
            }
        } else outcome = 'Not saved to the Wallet. You stay signed in, and the existing Wallet record (if any) is unchanged.';
        this.outcome = outcome;
        this.changed();
        return outcome;
    }

    /**
     * Frames and state for the viewer after what it has (a bounded long poll): returns at once when something is
     * newer, otherwise on the next change. Only the newest frame is ever sent.
     */
    public async poll(grant: string, after: { readonly version: number; readonly frame: number }, waitMs: number): Promise<{ readonly version: number; readonly view: TabControlView; readonly frame?: TabFrame }> {
        if (!sameSecret(grant, this.grantValue)) throw new PtbkError('This viewer is no longer authorized for the tab.', { kind: 'not-found' });
        if (this.desktopHeld) throw new PtbkError('Return from the desktop to use this tab viewer.', { kind: 'conflict' });
        this.viewerSeenAt = Date.now();
        if (this.version <= after.version && !this.over && waitMs > 0) {
            await new Promise<void>((resolve) => {
                const timer = setTimeout(done, Math.min(waitMs, 20_000));
                const waiters = this.waiters;
                function done(): void {
                    clearTimeout(timer);
                    waiters.delete(done);
                    resolve();
                }
                waiters.add(done);
            });
        }
        if (this.desktopHeld) throw new PtbkError('Return from the desktop to use this tab viewer.', { kind: 'conflict' });
        if (this.purpose === 'handoff' && !sameSecret(grant, this.grantValue)) throw new PtbkError('This viewer is no longer authorized for the tab.', { kind: 'not-found' });
        this.viewerSeenAt = Date.now();
        const frame = this.frame && this.frame.seq > after.frame && this.viewer === 'connected' ? this.frame : undefined;
        return { version: this.version, view: this.view(), ...(frame ? { frame } : {}) };
    }

    /** The viewer attached (or came back): streaming starts. */
    public async viewerAttached(grant: string): Promise<TabControlView> {
        this.require(grant);
        this.viewer = 'connected';
        this.viewerSeenAt = Date.now();
        await this.startScreencast();
        this.changed();
        return this.view();
    }

    /**
     * The viewer went away (closed or lost): streaming ends and an unaccepted credential candidate is discarded. It is
     * no handoff: the tab stays with the user, outside agent control.
     */
    public viewerDetached(grant?: string): TabControlView {
        return this.detachViewer(grant, false);
    }

    /** The server-authenticated App can reconnect its same socket session briefly without issuing a new grant. */
    public remoteDetached(grant: string): TabControlView {
        return this.detachViewer(grant, true);
    }

    /** Clears transient viewer state; only the server-only reconnect path retains the grant. */
    private detachViewer(grant: string | undefined, preservingServerGrant: boolean): TabControlView {
        if (grant !== undefined) this.require(grant);
        if (this.over) return this.view();
        this.viewer = 'detached';
        if (this.purpose === 'handoff') {
            if (!preservingServerGrant) this.grantValue = randomBytes(18).toString('base64url');
            this.frame = undefined;
        }
        this.candidate = undefined;
        this.offer = undefined;
        void this.stopScreencast();
        this.changed();
        return this.view();
    }

    /**
     * Access for the client presenting the viewer: the first claim gets the initial grant, a later one fresh access
     * (the earlier viewer stops working). A viewer streaming elsewhere is never taken over silently.
     */
    public claim(): string {
        if (!this.claimed) {
            this.claimed = true;
            return this.grantValue;
        }
        if (this.viewer === 'connected') throw new PtbkError('This tab is shown in another viewer now. Close that viewer (or wait until it is detached), then open control again.', { kind: 'conflict' });
        return this.reopen();
    }

    /** Fresh access for reopening control after the viewer was closed (the previous grant stops working). */
    public reopen(): string {
        if (this.over) throw new PtbkError('This tab control has ended.', { kind: 'conflict' });
        if (this.desktopHeld) throw new PtbkError('Return from the desktop to use this tab viewer.', { kind: 'conflict' });
        this.claimed = true;
        this.grantValue = randomBytes(18).toString('base64url');
        this.viewer = 'waiting';
        void this.stopScreencast();
        this.changed();
        return this.grantValue;
    }

    /** Refuses a viewer operation without the current grant. */
    private require(grant: string): void {
        if (!this.authorized(grant)) throw new PtbkError('This viewer is no longer authorized for the tab.', { kind: 'not-found' });
        if (this.desktopHeld) throw new PtbkError('Return from the desktop to use this tab viewer.', { kind: 'conflict' });
        if (this.handingBack) throw new PtbkError('The tab is being returned. No new input is accepted.', { kind: 'conflict' });
    }

    /** Starts the stream at the viewer's size. */
    private async startScreencast(): Promise<void> {
        if (!this.sessionId || this.screencasting) return;
        this.screencasting = true;
        const scale = Math.min(2, Math.max(1, this.viewport.scale));
        await this.link
            .send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: Math.min(2560, Math.round(this.viewport.width * scale)), maxHeight: Math.min(1600, Math.round(this.viewport.height * scale)), everyNthFrame: 1 }, this.sessionId)
            .catch(() => {
                this.screencasting = false;
            });
    }

    /** Stops the stream (the viewer's frames are dropped). */
    private async stopScreencast(): Promise<void> {
        this.frame = undefined;
        if (!this.sessionId || !this.screencasting) return;
        this.screencasting = false;
        await this.link.send('Page.stopScreencast', {}, this.sessionId).catch(() => undefined);
    }

    /**
     * The viewer's size: a headless tab follows it (a visible window keeps its own size; the viewer scales the frame).
     */
    public async resize(grant: string, size: { readonly width: number; readonly height: number; readonly scale: number }): Promise<void> {
        this.require(grant);
        const width = Math.round(Math.min(3840, Math.max(320, size.width)));
        const height = Math.round(Math.min(2400, Math.max(240, size.height)));
        const scale = Math.min(3, Math.max(1, Number(size.scale) || 1));
        this.viewport = { width, height, scale };
        if (!this.sessionId) return;
        if (!this.browser.headful) {
            await this.link.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false }, this.sessionId).catch(() => undefined);
            this.metricsOverridden = true;
        }
        if (this.screencasting) {
            await this.stopScreencast();
            await this.startScreencast();
        }
    }

    /** Maps a relative position of the shown frame to the tab's CSS pixels. */
    private point(x: number, y: number): { x: number; y: number } {
        const width = this.frame?.width ?? this.viewport.width;
        const height = this.frame?.height ?? this.viewport.height;
        this.lastPoint = { x: unit(x) * width, y: unit(y) * height };
        return this.lastPoint;
    }

    /** Dispatch a CSS-pixel mouse action, including in-page drag data intercepted by the reserved tab. */
    private async dispatchMouse(params: Record<string, unknown>, sessionId: string): Promise<void> {
        const { type, x, y, modifiers } = params;
        this.lastPoint = { x: Number(x), y: Number(y) };
        if (this.drag && (type === 'mouseMoved' || type === 'mouseReleased')) {
            const data = this.drag;
            if (type === 'mouseReleased') this.drag = undefined;
            await this.link.send('Input.dispatchDragEvent', { type: type === 'mouseReleased' ? 'drop' : 'dragOver', x, y, data, modifiers }, sessionId);
            if (type === 'mouseMoved') return;
        }
        await this.link.send('Input.dispatchMouseEvent', params, sessionId);
    }

    /** Delivers the viewer's inputs to the tab in their order (one batch at a time). */
    public async input(grant: string, events: readonly TabInput[]): Promise<void> {
        this.require(grant);
        if (this.stateValue !== 'controlled' || this.viewer !== 'connected') return;
        const batch = events.slice(0, MAX_INPUT_BATCH);
        const run = this.queue.then(async () => {
            for (const event of batch) {
                if (this.handingBack || this.over || this.viewer !== 'connected') return;
                await this.dispatch(event).catch(() => undefined);
            }
        });
        this.queue = run.catch(() => undefined);
        await run;
    }

    /** Dispatches one input through trusted DevTools input. */
    private async dispatch(event: TabInput): Promise<void> {
        const sessionId = this.sessionId!;
        const send = (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => this.link.send(method, params, sessionId);
        if (event.type === 'mouse') {
            const { x, y } = this.point(event.x, event.y);
            const modifiers = Number(event.modifiers) || 0;
            if (event.action === 'wheel') return this.dispatchMouse({ type: 'mouseWheel', x, y, deltaX: Number(event.deltaX) || 0, deltaY: Number(event.deltaY) || 0, modifiers, pointerType: 'mouse' }, sessionId);
            const type = event.action === 'move' ? 'mouseMoved' : event.action === 'down' ? 'mousePressed' : 'mouseReleased';
            return this.dispatchMouse({ type, x, y, button: event.button ?? (event.action === 'move' ? 'none' : 'left'), buttons: Number(event.buttons) || 0, clickCount: Math.min(3, Math.max(0, Number(event.clickCount) || (event.action === 'move' ? 0 : 1))), modifiers, pointerType: 'mouse' }, sessionId);
        }
        if (event.type === 'key') {
            const modifiers = Number(event.modifiers) || 0;
            const printable = event.action === 'down' && typeof event.text === 'string' && event.text.length > 0 && !(modifiers & 2) && !(modifiers & 4);
            await send('Input.dispatchKeyEvent', {
                type: event.action === 'up' ? 'keyUp' : printable ? 'keyDown' : 'rawKeyDown',
                key: String(event.key ?? '').slice(0, 32),
                code: String(event.code ?? '').slice(0, 32),
                windowsVirtualKeyCode: Number(event.keyCode) || 0,
                nativeVirtualKeyCode: Number(event.keyCode) || 0,
                modifiers,
                ...(printable ? { text: event.text!.slice(0, 8), unmodifiedText: event.text!.slice(0, 8) } : {}),
                ...(event.location ? { location: Number(event.location) } : {}),
                ...(event.repeat ? { autoRepeat: true } : {}),
                ...(event.command && event.action === 'down' ? { commands: [event.command] } : {}),
            });
            return;
        }
        if (event.type === 'text') {
            if (event.text) await send('Input.insertText', { text: String(event.text).slice(0, 100_000) });
            return;
        }
        if (event.type === 'touch') {
            if (!this.touchEmulated) {
                await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }).catch(() => undefined);
                this.touchEmulated = true;
            }
            const points = event.points.slice(0, 5).map((touch) => ({ ...this.point(touch.x, touch.y), id: Number(touch.id) || 0 }));
            const type = event.action === 'start' ? 'touchStart' : event.action === 'move' ? 'touchMove' : event.action === 'end' ? 'touchEnd' : 'touchCancel';
            await send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : points, modifiers: Number(event.modifiers) || 0 });
        }
    }

    /** The trusted toolbar: an address, Back, Forward or Reload. A new address never changes a Wallet request's service. */
    public async navigate(grant: string, action: 'go' | 'back' | 'forward' | 'reload', url?: string): Promise<TabControlView> {
        this.require(grant);
        // Inputs delivered before the toolbar action take effect first.
        await this.queue;
        const sessionId = this.sessionId;
        if (this.handingBack || !sessionId || this.stateValue !== 'controlled') return this.view();
        // The toolbar shows where the tab went once the navigation commits (bounded; a slow site keeps streaming).
        const committed = this.link.waitFor(['Page.frameNavigated', 'Page.navigatedWithinDocument'], 10_000, sessionId).catch(() => undefined);
        if (action === 'go') {
            const result = await this.link.send('Page.navigate', { url: browserAddress(url ?? '') }, sessionId);
            if (typeof result.errorText === 'string' && result.errorText) this.problem = `The address could not be opened: ${result.errorText}.`;
            if (result.loaderId) await committed;
        } else if (action === 'reload') {
            await this.link.send('Page.reload', {}, sessionId);
            await committed;
        } else {
            const history = (await this.link.send('Page.getNavigationHistory', {}, sessionId)) as { currentIndex: number; entries: Array<{ id: number }> };
            const entry = history.entries[history.currentIndex + (action === 'back' ? -1 : 1)];
            if (entry && !this.handingBack) {
                await this.link.send('Page.navigateToHistoryEntry', { entryId: entry.id }, sessionId);
                await committed;
            }
        }
        await this.refreshLocation();
        return this.view();
    }

    /**
     * Copies the page's selected text for an explicit copy of the user (returned only to their viewer, never logged),
     * or pastes text the user explicitly pasted into the focused field.
     */
    public async clipboard(grant: string, action: 'copy' | 'cut' | 'paste', text?: string): Promise<{ readonly text?: string }> {
        this.require(grant);
        // A copy reads the selection the inputs before it made.
        await this.queue;
        const sessionId = this.sessionId;
        if (this.handingBack || !sessionId || this.stateValue !== 'controlled') return {};
        if (action === 'paste') {
            if (text) await this.link.send('Input.insertText', { text: text.slice(0, 100_000) }, sessionId);
            return {};
        }
        const result = await this.link.send('Runtime.evaluate', { expression: selectionScript(), returnByValue: true }, sessionId).catch(() => undefined);
        const selected = String((result?.result as { value?: unknown } | undefined)?.value ?? '');
        if (this.handingBack) return {};
        if (action === 'cut' && selected) await this.link.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }, sessionId).then(() => this.link.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }, sessionId)).catch(() => undefined);
        return { text: selected };
    }

    /**
     * Clears protected values left in every frame of the tab; the number that stayed (or could not be checked).
     */
    private async protectInputs(): Promise<number> {
        if (!this.sessionId) return this.purpose === 'handoff' ? 1 : 0;
        let remaining = 0;
        const tree = (await this.link.send('Page.getFrameTree', {}, this.sessionId).catch(() => undefined)) as { frameTree?: FrameNode } | undefined;
        type FrameNode = { frame?: { id?: string }; childFrames?: FrameNode[] };
        const frames: string[] = [];
        const walk = (node?: FrameNode): void => {
            if (!node) return;
            if (node.frame?.id) frames.push(node.frame.id);
            for (const child of node.childFrames ?? []) walk(child);
        };
        walk(tree?.frameTree);
        if (this.purpose === 'handoff' && !frames.length) return 1;
        const evaluate = async (sessionId: string, contextId?: number): Promise<void> => {
            const result = await this.link.send('Runtime.evaluate', { expression: protectInputsScript(), returnByValue: true, ...(contextId ? { contextId } : {}) }, sessionId).catch(() => undefined);
            const value = (result?.result as { value?: { left?: number } } | undefined)?.value;
            if (!value) remaining++;
            else remaining += Number(value.left) || 0;
        };
        for (const frameId of frames) {
            const world = await this.link.send('Page.createIsolatedWorld', { frameId, worldName: 'ptbk-protect' }, this.sessionId).catch(() => undefined);
            if (world?.executionContextId) await evaluate(this.sessionId, Number(world.executionContextId));
            else remaining++;
        }
        // Frames of other sites run in their own processes.
        for (const child of this.children) await evaluate(child);
        return remaining;
    }

    /**
     * Returns the tab to the agent on the user's explicit choice: input stops, the stream ends, protected values are
     * cleared (an unsafe tab stays protected with the reason), the viewer's buffers are discarded and the reservation is
     * released by its own generation. A Wallet request is satisfied only by revalidated access to its original service
     * and account; tasks that gave the tab up are told to revalidate it.
     */
    public async handBack(requireVerifiedAccess = false, closeOnReturn = false, confirmAction = true): Promise<TabControlView> {
        if (this.handingBack) throw new PtbkError('This tab is already being returned.', { kind: 'conflict' });
        this.handingBack = this.purpose === 'handoff';
        try { return await this.doHandBack(requireVerifiedAccess, closeOnReturn, confirmAction); }
        finally { this.handingBack = false; }
    }

    /** Settles input and protected fields before releasing ownership. */
    private async doHandBack(requireVerifiedAccess: boolean, closeOnReturn: boolean, confirmAction: boolean): Promise<TabControlView> {
        if (this.over) return this.view();
        if (this.desktopHeld) throw new PtbkError('Return from the desktop before handing back this tab.', { kind: 'conflict' });
        if (this.stateValue !== 'controlled') throw new PtbkError('The tab is not under your control yet.', { kind: 'conflict' });
        if (requireVerifiedAccess && this.wallet && !(await this.revalidate())) {
            this.changed();
            return this.view();
        }
        const viewerWas = this.viewer;
        const wasScreencasting = this.screencasting;
        this.viewer = 'detached';
        await this.queue;
        if (this.purpose === 'handoff' && this.sessionId) {
            const deadline = Date.now() + SETTLE_MS;
            while (this.link.pendingFor(this.sessionId) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
            if (this.link.pendingFor(this.sessionId)) {
                this.viewer = viewerWas;
                this.problem = 'The viewer still has an operation in flight. Its tab remains reserved. Wait for it to finish and try again.';
                this.changed();
                return this.view();
            }
        }
        await this.stopScreencast();
        const left = await this.protectInputs();
        if (this.over) return this.view();
        if (left) {
            this.viewer = this.purpose === 'handoff' ? viewerWas : viewerWas === 'connected' ? 'detached' : viewerWas;
            if (this.purpose === 'handoff' && wasScreencasting && this.viewer === 'connected') await this.startScreencast().catch(() => undefined);
            this.problem = `The tab still shows ${left === 1 ? 'a protected field' : `${left} protected fields`} that could not be cleared, so it stays with you. Clear or leave that page (or end your use of the tab), then return control again.`;
            this.changed();
            return this.view();
        }
        const access = this.wallet ? await this.revalidate() : undefined;
        const evidence = Boolean(this.signedInAs);
        this.candidate = undefined;
        this.signedInAs = undefined;
        this.pendingUsername = undefined;
        this.offer = undefined;
        // Reinstall ownership before releasing the reservation, so a different task cannot claim this tab.
        if (this.purpose === 'handoff' && this.task && !closeOnReturn) this.browser.handedBack(this.targetId, undefined, this.task);
        await this.release('', 'returned');
        if (this.state !== 'returned') return this.view();
        if (closeOnReturn) await this.link.send('Target.closeTarget', {targetId:this.targetId}).catch(() => undefined);
        else if (this.purpose !== 'handoff') this.browser.handedBack(this.targetId, this.url);
        let outcome = confirmAction ? 'You handed the tab back; the agent may use it again.' : 'You ended control without confirming the requested action; the tab is available to the task.';
        if (this.wallet && access) {
            const satisfied = await this.wallet.satisfy({ origin: access.origin, ...(access.account ? { account: access.account } : {}), evidence }).catch((error: unknown) => ({ resolved: false, reason: errorMessage(error) }));
            outcome = satisfied.resolved ? `You handed the tab back. ${satisfied.reason}` : `You handed the tab back, but the original sign-in request still waits: ${satisfied.reason}`;
        } else if (this.wallet) outcome = `You handed the tab back, but the original sign-in request still waits: ${this.problem ?? 'no sign-in to the requested service was found in the tab.'}`;
        this.outcome = outcome;
        this.host.log(`Browser "${this.browser.name}": the user handed a tab back to the agent.`);
        this.changed();
        return this.view();
    }

    /** The access the returned tab gives for the Wallet request: its service (and account evidence), or none. */
    private async revalidate(): Promise<{ readonly origin: string; readonly account?: string } | undefined> {
        const wallet = this.wallet!;
        const scan = await this.scan();
        if (!scan?.origin || !/^https?:/.test(scan.origin)) {
            this.problem = 'the tab does not show the requested service.';
            return undefined;
        }
        let origin: string;
        try {
            origin = normalizeOrigin(scan.origin);
        } catch {
            this.problem = 'the tab does not show a website.';
            return undefined;
        }
        if (!serviceMatches(origin, wallet.origin)) {
            this.problem = `the tab is on ${origin}, not on ${wallet.origin}; an unrelated sign-in does not satisfy the request.`;
            return undefined;
        }
        if (scan.blank || scan.password || scan.username || scan.otp || scan.captcha || scan.approval || Boolean(scan.providers?.length)) {
            this.problem = `${origin} still shows a sign-in step.`;
            return undefined;
        }
        const submitted = this.candidate ?? this.pendingUsername;
        const account = this.signedInAs || (submitted && serviceMatches(submitted.origin, origin) ? submitted.username : undefined);
        if (wallet.account && !(account && account.toLowerCase() === wallet.account.toLowerCase())) {
            // The request names an account: the signed-in page must show it when no submitted username proves it. After
            // a sign-in through an identity provider many services show no address at all; then the account used at the
            // provider proves it, unless the page shows some other address.
            const viaProvider = this.sawLoginForm && this.providerAccount === wallet.account.toLowerCase();
            const expected = JSON.stringify(wallet.account.toLowerCase());
            const expression = `(() => {
                const expected = ${expected};
                const text = (document.body?.innerText || '').slice(0, 200000).toLowerCase();
                const part = char => !!char && /[\\p{L}\\p{N}\\p{M}_.@+%-]/u.test(char);
                for (let at = text.indexOf(expected); at >= 0; at = text.indexOf(expected, at + expected.length)) {
                    if (!part(text[at - 1]) && !part(text[at + expected.length])) return 'expected';
                }
                return /[^\\s@]+@[^\\s@]+\\.[^\\s@]+/.test(text) ? 'other' : 'none';
            })()`;
            const match = account ? undefined : await this.link.send('Runtime.evaluate', { expression, returnByValue: true }, this.sessionId).catch(() => undefined);
            const shown = (match?.result as {value?:unknown} | undefined)?.value;
            if (shown !== 'expected' && !(shown === 'none' && viaProvider)) {
                this.problem = `Wallet could not confirm that ${origin} is signed in as ${wallet.account}; a different account does not satisfy the request. Open a page that shows the signed-in account (for example its profile or settings), then return the tab again.`;
                return undefined;
            }
            return { origin, account: wallet.account };
        }
        if (!wallet.account && !account && !this.signIn?.detected) {
            this.problem = 'Wallet could not confirm a signed-in account on this page.';
            return undefined;
        }
        return { origin, ...(account ? { account } : {}) };
    }

    /**
     * Ends the user's use of the tab without handing it back: the tab closes (its work is not resumed and no agent
     * takes it), the profile's cookies stay, and a Wallet request keeps waiting.
     */
    public async endUse(reason = 'You ended your use of the tab; it was closed and not handed back to the agent.'): Promise<TabControlView> {
        if (this.over) return this.view();
        this.viewer = 'detached';
        await this.stopScreencast();
        this.candidate = undefined;
        this.offer = undefined;
        await this.link.send('Target.closeTarget', { targetId: this.targetId }).catch(() => undefined);
        await this.release(reason, 'ended');
        return this.view();
    }

    /** Ends control at engine stop: the controlled tab closes, so no other engine's automation can take it over. */
    public async close(reason: string): Promise<void> {
        if (this.over) return;
        await this.stopScreencast();
        await this.link.send('Target.closeTarget', { targetId: this.targetId }).catch(() => undefined);
        await this.release(reason, 'ended');
    }

    /**
     * Releases everything the control holds (idempotent): stream, input, protocol hooks and session, temporary viewer
     * state and the reservation (by its own generation).
     */
    private async release(reason: string, state: 'returned' | 'ended' | 'lost'): Promise<void> {
        if (this.over) return;
        this.stateValue = state;
        this.viewer = 'detached';
        if (reason) this.outcome = reason;
        this.endedAt = new Date().toISOString();
        clearInterval(this.timer);
        this.frame = undefined;
        this.candidate = undefined;
        this.pendingUsername = undefined;
        this.signedInAs = undefined;
        this.providerAccount = undefined;
        this.offer = undefined;
        for (const unsubscribe of this.unsubscribe.splice(0)) unsubscribe();
        const sessionId = this.sessionId;
        this.sessionId = undefined;
        if (sessionId && state !== 'lost') {
            await this.link.send('Page.stopScreencast', {}, sessionId).catch(() => undefined);
            await this.link.send('Input.setInterceptDrags', { enabled: false }, sessionId).catch(() => undefined);
            if (this.touchEmulated) await this.link.send('Emulation.setTouchEmulationEnabled', { enabled: false }, sessionId).catch(() => undefined);
            if (this.metricsOverridden) await this.link.send('Emulation.clearDeviceMetricsOverride', {}, sessionId).catch(() => undefined);
            await this.link.send('Emulation.setFocusEmulationEnabled', { enabled: false }, sessionId).catch(() => undefined);
            if (this.evidenceScriptId) await this.link.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.evidenceScriptId }, sessionId).catch(() => undefined);
            await this.link.send('Runtime.removeBinding', { name: EVIDENCE_BINDING }, sessionId).catch(() => undefined);
            await this.link.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
        }
        const profile = this.browser.profile;
        if (profile && this.generation) {
            const released = await this.browser.reservations.release(profile, this.targetId, this.generation).catch(() => false);
            if (!released && this.purpose === 'handoff' && state === 'returned') {
                this.stateValue = 'lost';
                this.problem = 'The engine could not verify the release of its exact browser reservation. Work did not resume.';
            }
        }
        this.browser.invalidateReservations();
        if (state === 'lost') this.problem = reason;
        if (reason) this.host.log(`Browser "${this.browser.name}": ${reason}`);
        this.changed();
    }
}

/**
 * The tabs users control in this engine's browsers.
 *
 * @private browser tab control
 */
export class TabControls {
    private readonly sessions = new Map<string, TabControlSession>();

    private readonly openingWallets = new Map<string,Promise<TabControlSession>>();

    public constructor(private readonly host: { readonly onChange: () => void; readonly log: (text: string) => void }) {}

    /**
     * Takes control of a tab (or of a new tab at `url`) of a project browser for the user. One live control per tab;
     * a Wallet request has at most one live manual sign-in.
     */
    public async open(input: { readonly browser: ProjectBrowser; readonly target?: string; readonly url?: string; readonly purpose: 'wallet' | 'browse' | 'handoff'; readonly wallet?: TabControlWallet; readonly taskKey?: string }): Promise<TabControlSession> {
        const wallet = input.wallet;
        if (!wallet || input.purpose === 'browse') return this.openTab(input);
        const key = wallet.record ? 'record:' + wallet.record : `request:${wallet.request}:${wallet.step ?? 0}`;
        const existing = [...this.sessions.values()].find(session => {
            if (session.over) return false;
            const view = session.view();
            return wallet.record ? view.record === wallet.record : view.request === wallet.request && (view.requestStep ?? 0) === (wallet.step ?? 0);
        });
        if (existing) return existing;
        const opening = this.openingWallets.get(key);
        if (opening) return opening;
        const started = this.openTab(input);
        this.openingWallets.set(key,started);
        try { return await started; } finally { this.openingWallets.delete(key); }
    }

    /** Reserve a concrete browser target before starting its viewer. */
    private async openTab(input:Parameters<TabControls['open']>[0]):Promise<TabControlSession> {
        if (input.target) {
            const existing = [...this.sessions.values()].find((session) => !session.over && session.targetId === input.target);
            if (existing) {
                if (existing.purpose === 'handoff' || input.purpose === 'handoff') throw new PtbkError('This tab already has a separate control session.', { kind: 'conflict' });
                return existing;
            }
        }
        input.browser.beforeDisconnect ??= async () => await this.closeBrowser(input.browser.name, 'The engine disconnected from the browser, so the tab you controlled was closed.');
        const session = await TabControlSession.open({ ...input, host: this.host });
        this.sessions.set(session.id, session);
        // Ended controls stay visible briefly with their outcome.
        for (const [id, candidate] of this.sessions) if (candidate.over && Date.parse(candidate.view().endedAt ?? '') < Date.now() - 10 * 60_000) this.sessions.delete(id);
        return session;
    }

    /** A control by id. */
    public get(id: string): TabControlSession {
        const session = this.sessions.get(id);
        if (!session) throw new PtbkError('No such tab control.', { kind: 'not-found' });
        return session;
    }

    /** Every control (live first). */
    public views(): TabControlView[] {
        return [...this.sessions.values()].map((session) => session.view()).sort((a, b) => Number(a.state === 'returned' || a.state === 'ended' || a.state === 'lost') - Number(b.state === 'returned' || b.state === 'ended' || b.state === 'lost'));
    }

    /** Ends the controls of one browser (it disconnects). */
    private async closeBrowser(name: string, reason: string): Promise<void> {
        await Promise.all([...this.sessions.values()].filter((session) => !session.over && session.view().browser === name).map(async (session) => await session.close(reason)));
    }

    /** Ends every control (engine stop). */
    public async closeAll(reason: string): Promise<void> {
        await Promise.all([...this.sessions.values()].filter((session) => !session.over).map(async (session) => await session.close(reason)));
    }
}
