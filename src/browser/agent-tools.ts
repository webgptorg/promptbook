import { PtbkError, errorMessage } from '../common/errors.js';
import { Mutex } from '../common/mutex.js';
import type { BridgeTool, ToolResult } from '../engine/bridge.js';
import type { SignInPage, WalletCreateLoginResult, WalletLoginResult, WalletOutcome, WalletSubEngine } from '../wallet/wallet.js';
import type { TaskChats } from '../chats/task-chats.js';
import type { BrowserScope } from './fleet.js';
import type { PointerTarget } from './browser.js';
import { parseModifiers } from './input.js';
import { CAPTCHA_GUIDANCE } from './verification.js';

/**
 * JSON Schema of the optional browser name every browser tool accepts.
 */
const BROWSER_PROPERTY = { browser: { type: 'string', description: 'Name of the browser tool to use (see browser_list); defaults to the browser this task already uses, else the first enabled one.' } } as const;

/**
 * JSON Schema of the ways to aim a pointer action.
 */
const POINTER_PROPERTIES = {
    ref: { type: 'number', description: 'Number of the element from the last browser_read.' },
    x: { type: 'number', description: 'Viewport x in CSS pixels (instead of ref; see browser_screenshot).' },
    y: { type: 'number', description: 'Viewport y in CSS pixels (instead of ref).' },
} as const;

/**
 * Reads an optional finite number argument.
 */
function numberArgument(input: Readonly<Record<string, unknown>>, key: string): number | undefined {
    const value = input[key];
    if (value === undefined || value === null || value === '') return undefined;
    const number = Number(value);
    if (!Number.isFinite(number)) throw new PtbkError(`${key} must be a number.`, { kind: 'usage' });
    return number;
}

/**
 * Reads where a pointer action aims.
 */
function pointerArgument(input: Readonly<Record<string, unknown>>): PointerTarget {
    return { ref: numberArgument(input, 'ref'), x: numberArgument(input, 'x'), y: numberArgument(input, 'y'), force: input.force === true };
}

/**
 * The Wallet as one task's agent may use it: a login request for the page it works on (never reading a record).
 *
 * @private project browser
 */
export type AgentWallet = {
    readonly login: (page: SignInPage, request: Omit<Parameters<WalletSubEngine['login']>[1], 'task' | 'agent'>) => Promise<WalletLoginResult>;
    /** Nonsecret metadata of the saved logins (service, label, username/email), optionally for one site. */
    readonly accounts: WalletSubEngine['accounts'];
    /** A generated password entered into the page's sign-up or password form and saved for the page's actual origin. */
    readonly createLogin: (page: SignInPage, request: { readonly username?: string; readonly account?: string; readonly label?: string; readonly maxLength?: number; readonly isSymbolFree?: boolean }) => Promise<WalletCreateLoginResult>;
    /** A technical correction of a saved login's username or label (never its origin or password). */
    readonly correctLogin: (input: { readonly account: string; readonly site?: string; readonly username?: string; readonly label?: string }) => Promise<WalletOutcome>;
    /** The task now waits for a protected Wallet action (it checkpoints when its turn ends). */
    readonly onWait: (action: string) => void;
};

/**
 * How an agent completes a one-time code step without reading or transporting a secret itself.
 */
const CODE_GUIDANCE =
    "For a one-time code, call wallet_login with attemptOnly: true on the actual code page so the Wallet can try an authorized inbox. Never read or copy the code yourself. If that did not work, check other authorized sign-in routes. When none remain, use requestCode: true on the original service's code page, or request protected manual takeover from the original service for a provider's challenge. Never ask for a code in a chat.";

/**
 * What the agent learns from a Wallet login request (redacted: never a username or password).
 */
function walletMessage(result: WalletLoginResult): string {
    switch (result.status) {
        case 'signed-in':
            return `Signed in to ${result.origin} with the saved login "${result.account}" (the Wallet entered it; the credentials are not available to you).${result.note ? ` ${result.note}.` : ''} Verify the page shows what the task needs.`;
        case 'captcha':
            return `The site requires human verification at ${result.origin}. The Wallet cannot verify this login. ${CAPTCHA_GUIDANCE}`;
        case 'challenge':
            return `For "${result.account}" at ${result.origin}, the site asks for another step (${result.note ?? 'for example a two-factor code or an approval'}). ${CODE_GUIDANCE} Use browser_request_user_action only for an approval only the account owner can give. Choose "stay signed in" or "trust this device" when permitted and verify the required access.`;
        case 'provider-available':
            return `${result.origin} offers sign-in through ${result.providers.join(', ')}. No owner request was created. Keep the original service tab. Follow the site's actual button, popup or redirect and verify the provider's real origin. Prefer a suitable existing session; on the verified provider's login page call wallet_login with attemptOnly: true to use a matching saved login or find another route. Use only a clearly authorized account${result.account ? ` (${result.account} on the original service)` : ''}. Never guess an account, create one or grant new access without authorization. If a route is unavailable, return to its service and check another distinct offered route. Do not repeat a route or follow a cycle. Verify the intended account at the original service after sign-in. If the providers fail and there is a matching untried site login, try method: "password" with attemptOnly: true on the original site. Request the exact human step only after viable routes are exhausted.`;
        case 'no-login-form':
            return `The current page of ${result.origin} shows no login form. If the site is already signed in, just continue; otherwise open its login page and call wallet_login again.`;
        case 'related':
            return `The Wallet has no login for ${result.origin} itself, but for the related service domain${result.logins.length === 1 ? '' : 's'} ${result.logins.map((login) => `${login.origin} ("${login.account}")`).join(', ')}. Follow a verified sign-in link from the service and call wallet_login with attemptOnly: true on that domain. Do not transfer credentials between domains. If this route does not apply, return to the original service and continue with the other viable routes; set ignoreRelated: true if you need to call wallet_login there again.`;
        case 'code-needed':
            return `${result.origin} asks for a one-time code. The Wallet could not use a matching code from an authorized inbox. Do not retry the same lookup or read the code yourself. Check other authorized routes. If none work, use requestCode: true on the original service's code page, or method: "manual" from the original service for a provider's challenge. Never ask for a code in a chat.`;
        case 'approval-needed':
            return `${result.origin} waits for this sign-in to be approved in its app or on another device; the Wallet has nothing to enter. Check the page again shortly: it usually continues by itself once approved. If the owner needs to take over, call wallet_login with method=manual on the original service tab to open a protected Wallet request.`;
        case 'code-entered':
            if (result.source === 'email') return `The Wallet used a matching email code for ${result.origin}. Verify access to the intended account at the original service.`;
            return `The Wallet entered the one-time code the owner supplied, and ${result.origin} accepted it${result.note ? ` (${result.note})` : ''}. Verify the page shows what the task needs.`;
        case 'ambiguous':
            return `The Wallet has several logins for ${result.origin}: ${result.accounts.map((account) => `"${account}"`).join(', ')}. If the task identifies the right account, retry with account set and attemptOnly: true, otherwise check other viable routes before requesting a choice.`;
        case 'deferred':
            return `${result.reason} No owner request was created. Check other authorized routes. If none work, return to the original service and use method: "password" with attemptOnly: false for a required site credential, requestCode: true for its own code, or method: "manual" for protected takeover.`;
        case 'waiting':
            if (result.problem === 'field') return `${result.reason} A protected Wallet request was created for the owner (request ${result.action}); never ask for these values in a chat. End your turn now with status waiting-for-user: the task resumes once they are added, then open the login page again and call wallet_login (the Wallet fills them; you never see them).`;
            if (result.problem === 'code') return `${result.reason} A protected Wallet request was created for the owner (request ${result.action}); never ask for the code in a chat. End your turn now with status waiting-for-user: the task resumes once the code is entered, then call wallet_login again on the same code page (the Wallet enters the code; you never see it).`;
            return `${result.reason} A protected Wallet request was created for the owner (request ${result.action}). The owner can sign in manually or supply login details through the Wallet; never ask for the username or password in a chat. End your turn with status waiting-for-user. On resumption check existing access to the service and required account before attempting another sign-in.`;
        case 'rejected':
            return `The owner rejected the Wallet request for ${result.origin} (request ${result.action}): no ${result.problem === 'code' ? 'code' : 'login'} was provided and none will be. You are not signed in. Do not ask for it again in any way; continue with another authorized route that does not need it, or end your turn reporting the task as blocked by this unmet prerequisite.`;
        case 'failed':
            return `The Wallet could not sign in: ${result.reason}`;
    }
}

/**
 * What the agent learns from a request for a generated password (redacted: never the password).
 */
function createdLoginMessage(result: WalletCreateLoginResult): string {
    switch (result.status) {
        case 'saved':
            return `The Wallet generated a password, entered it on ${result.origin}, submitted the form and ${result.updated ? 'updated' : 'saved'} the login "${result.account}" (the password is not available to you)${result.note ? `; ${result.note}` : ''}. Check on the page that the website accepted it. Use wallet_login for any one-time code step and later sign-ins, and record the effect with record_external_action.`;
        case 'no-form':
            return `The current page of ${result.origin} shows no form for a new password that the Wallet can fill${result.note ? ` (${result.note})` : ''}; nothing was saved. Open the sign-up or password page, fill its other fields yourself and call wallet_create_login again.`;
        case 'captcha':
            return `The form at ${result.origin} requires human verification. ${result.submitted ? 'The form was submitted and the outcome is unknown. The Wallet kept the generated password. Record the uncertain effect and verify it before another submission.' : 'Nothing was submitted.'} ${CAPTCHA_GUIDANCE}`;
        case 'rejected':
            return `${result.origin} did not accept the form${result.note ? ` (${result.note})` : ''}. The Wallet kept its earlier state. Check the page for missing fields or password requirements before another attempt.`;
        case 'ambiguous':
            return `Several saved logins of ${result.origin} match: ${result.accounts.map((account) => `"${account}"`).join(', ')}. Call wallet_create_login again with account set to the one to change.`;
        case 'failed':
            return result.reason;
    }
}

/**
 * Browser tools exposed to agents through the ptbk MCP bridge. An agent has full access to the browser it uses —
 * everything a person at that browser could do: every tab, any URL, the complete page (shadow DOM and frames
 * included), trusted mouse and keyboard input, uploads, page JavaScript, the raw DevTools protocol and the DevTools
 * endpoint for its own scripts. Every call resolves the live inventory: a browser added during the task is selectable
 * at the next call; `browser` names a specific tool (account/profile).
 *
 * @private project browser
 */
export function browserTools(fleet: Pick<BrowserScope, 'acquire'>, chats: TaskChats | undefined, agent: string, onUserChat: (chat: { chat: string; awaited: number }) => void, describe: () => Array<{ name: string; description?: string; profile: string; isHeadless: boolean }>, wallet?: AgentWallet, handoff?: {
    readonly offer: (target: NonNullable<ReturnType<Awaited<ReturnType<BrowserScope['acquire']>>['handoffTarget']>>, reason: string, wait: boolean) => Promise<{ waiting: boolean }>;
    readonly waiting: () => boolean;
}): BridgeTool[] {
    // One task's browser calls run one at a time: nothing observes its tab while the Wallet enters a login.
    const serial = new Mutex();
    const run = async (action: () => Promise<string | ToolResult>): Promise<ToolResult> =>
        await serial.run(async () => {
            try {
                if (handoff?.waiting()) return { text: 'This task has offered or yielded its browser tab for user control. End your turn; do not make further browser calls until the engine resumes the task.', isError: true };
                const result = await action();
                return typeof result === 'string' ? { text: result } : result;
            } catch (error) {
                const next = error instanceof PtbkError && error.details.next?.length ? ` ${error.details.next.join(' ')}` : '';
                return { text: `${errorMessage(error)}${next}`, isError: true };
            }
        });
    const name = (input: Readonly<Record<string, unknown>>): string | undefined => (typeof input.browser === 'string' && input.browser.trim() ? input.browser.trim() : undefined);
    const tool = (definition: { name: string; description: string; properties?: Record<string, unknown>; required?: string[] }, handler: (input: Readonly<Record<string, unknown>>) => Promise<string | ToolResult>): BridgeTool => ({
        name: definition.name,
        description: definition.description,
        inputSchema: { type: 'object', properties: { ...definition.properties, ...BROWSER_PROPERTY }, ...(definition.required ? { required: definition.required } : {}) },
        handler: (input) => run(() => handler(input)),
    });
    const browser = (input: Readonly<Record<string, unknown>>) => fleet.acquire(name(input));
    return [
        {
            name: 'browser_list',
            description: "List the project's enabled browser tools (names, descriptions, profile kinds). You have full access to the browser you use; choose the one whose account/profile fits the task and never act from a different account merely because it is logged in.",
            inputSchema: { type: 'object', properties: {} },
            handler: () =>
                run(async () => {
                    const browsers = describe();
                    if (!browsers.length) return 'No browser tool is enabled for this project.';
                    return browsers.map((item) => `- ${item.name}${item.description ? `: ${item.description}` : ''} (${item.profile}, ${item.isHeadless ? 'headless' : 'visible window'})`).join('\n');
                }),
        },
        tool(
            { name: 'browser_open', description: 'Open any URL in the project browser (persistent logged-in sessions of its profile), optionally in a new tab, and return the page text and numbered interactive elements.', properties: { url: { type: 'string' }, newTab: { type: 'boolean', description: 'Open it in a new tab instead of the current one.' } }, required: ['url'] },
            async (input) => (await browser(input)).open(String(input.url ?? ''), input.newTab === true),
        ),
        tool(
            { name: 'browser_navigate', description: "Go back or forward in the current tab's history, or reload it; returns the page.", properties: { action: { type: 'string', enum: ['back', 'forward', 'reload'] } }, required: ['action'] },
            async (input) => {
                const action = String(input.action ?? '');
                if (action !== 'back' && action !== 'forward' && action !== 'reload') throw new PtbkError('action must be back, forward or reload.', { kind: 'usage' });
                return (await browser(input)).navigate(action);
            },
        ),
        tool(
            { name: 'browser_tabs', description: 'Work with the tabs of the browser: list them (default), open a new one (optionally at url), select one to work in, or close one (default: the current tab). Tabs a website opens are included.', properties: { action: { type: 'string', enum: ['list', 'new', 'select', 'close'] }, tab: { type: 'string', description: 'Tab id (or a unique prefix) from the list.' }, url: { type: 'string', description: 'URL for a new tab.' } } },
            async (input) => {
                const action = String(input.action ?? 'list');
                const instance = await browser(input);
                if (action === 'list') return instance.tabs();
                if (action !== 'new' && action !== 'select' && action !== 'close') throw new PtbkError('action must be list, new, select or close.', { kind: 'usage' });
                return instance.tab(action, typeof input.tab === 'string' ? input.tab : undefined, typeof input.url === 'string' ? input.url : undefined);
            },
        ),
        tool(
            { name: 'browser_read', description: 'Return the complete current page: open dialogs, text (including shadow DOM and same-origin frames), and numbered interactive elements (links, buttons, fields, rich-text editors, ARIA widgets) with their current values. The numbers are the ref of the other browser tools.' },
            async (input) => (await browser(input)).read(),
        ),
        tool(
            {
                name: 'browser_click',
                description: 'Click like a person (trusted mouse events) on an element by ref or at viewport coordinates; returns the page afterwards. A tab the click opens becomes the current tab. Refuses when another element covers the target (pass force: true for a programmatic click).',
                properties: {
                    ...POINTER_PROPERTIES,
                    button: { type: 'string', enum: ['left', 'right', 'middle'] },
                    clickCount: { type: 'number', description: '2 for a double click.' },
                    modifiers: { type: 'array', items: { type: 'string', enum: ['Alt', 'Control', 'Meta', 'Shift'] } },
                    force: { type: 'boolean', description: 'Click the element programmatically even when covered.' },
                },
            },
            async (input) => {
                const button = input.button === undefined ? undefined : String(input.button);
                if (button !== undefined && button !== 'left' && button !== 'right' && button !== 'middle') throw new PtbkError('button must be left, right or middle.', { kind: 'usage' });
                return (await browser(input)).click(pointerArgument(input), { button, clickCount: numberArgument(input, 'clickCount'), modifiers: parseModifiers(Array.isArray(input.modifiers) ? input.modifiers : undefined) });
            },
        ),
        tool({ name: 'browser_hover', description: 'Move the mouse over an element by ref or to viewport coordinates (menus and tooltips that open on hover); returns the page.', properties: { ...POINTER_PROPERTIES } }, async (input) => (await browser(input)).hover(pointerArgument(input))),
        tool(
            {
                name: 'browser_scroll',
                description: 'Scroll an element (ref) into view, or turn the mouse wheel by deltaX/deltaY pixels (default: most of a screen down) at a viewport point (default: the center), which scrolls the page or the scrollable area under it; returns the page.',
                properties: { ref: POINTER_PROPERTIES.ref, deltaX: { type: 'number' }, deltaY: { type: 'number' }, x: POINTER_PROPERTIES.x, y: POINTER_PROPERTIES.y },
            },
            async (input) => (await browser(input)).scroll({ ref: numberArgument(input, 'ref'), deltaX: numberArgument(input, 'deltaX'), deltaY: numberArgument(input, 'deltaY'), x: numberArgument(input, 'x'), y: numberArgument(input, 'y') }),
        ),
        tool(
            {
                name: 'browser_type',
                description:
                    'Type text like a person (trusted keyboard input) into an element by ref — its content is replaced unless replace is false — or, without ref, at the caret of the focused element. Works in plain fields and rich-text editors (contenteditable, also in shadow DOM); newlines become Enter. For selects, checkboxes and date/color/range inputs the text is the value or option to choose. Returns the element content afterwards to verify, then the page. Secret fields are never recorded.',
                properties: { ref: POINTER_PROPERTIES.ref, text: { type: 'string' }, replace: { type: 'boolean', description: 'Replace the existing content (default true with ref, false without).' }, submit: { type: 'boolean', description: 'Submit afterwards (the form of an input, else Enter).' } },
                required: ['text'],
            },
            async (input) => (await browser(input)).type({ ref: numberArgument(input, 'ref'), text: String(input.text ?? ''), replace: typeof input.replace === 'boolean' ? input.replace : undefined, submit: input.submit === true }),
        ),
        tool(
            { name: 'browser_press_key', description: 'Press a key or shortcut in the current page, e.g. Enter, Tab, Escape, Backspace, ArrowDown, PageDown, Shift+Tab or Control+A (editing shortcuts work on every platform); optionally repeated. Returns the page.', properties: { keys: { type: 'string' }, times: { type: 'number' } }, required: ['keys'] },
            async (input) => (await browser(input)).pressKeys(String(input.keys ?? ''), numberArgument(input, 'times') ?? 1),
        ),
        tool(
            { name: 'browser_upload', description: 'Attach files to a file input by ref, or to the file chooser that clicking the element (e.g. an "Add media" button) opens. Paths are absolute or relative to the project.', properties: { ref: POINTER_PROPERTIES.ref, paths: { type: 'array', items: { type: 'string' } } }, required: ['ref', 'paths'] },
            async (input) => {
                const ref = numberArgument(input, 'ref');
                if (ref === undefined) throw new PtbkError('Give the ref of the file input or of the element that opens the file chooser.', { kind: 'usage' });
                return (await browser(input)).upload(ref, Array.isArray(input.paths) ? input.paths.map(String) : typeof input.paths === 'string' ? [input.paths] : []);
            },
        ),
        tool(
            { name: 'browser_evaluate', description: 'Run JavaScript in the current page (top-level await allowed; elements of the last browser_read are ptbkRef(n)) and return its JSON value.', properties: { script: { type: 'string' } }, required: ['script'] },
            async (input) => (await browser(input)).runScript(String(input.script ?? '')),
        ),
        tool({ name: 'browser_screenshot', description: 'Take a screenshot of the viewport (or the full page) that you can see; also saved to a file whose path is returned.', properties: { fullPage: { type: 'boolean' } } }, async (input) => {
            const shot = await (await browser(input)).screenshot(input.fullPage === true);
            return { text: shot.summary, images: [{ data: shot.data, mimeType: 'image/png' }] };
        }),
        tool(
            {
                name: 'browser_cdp',
                description: 'Send any Chrome DevTools Protocol command to the current page (scope page, default) or to the browser (scope browser), e.g. Page.printToPDF, Emulation.setGeolocationOverride or Input.dispatchDragEvent; returns its JSON result.',
                properties: { method: { type: 'string' }, params: { type: 'object' }, scope: { type: 'string', enum: ['page', 'browser'] } },
                required: ['method'],
            },
            async (input) => (await browser(input)).protocol(String(input.method ?? ''), input.params && typeof input.params === 'object' ? (input.params as Record<string, unknown>) : {}, input.scope === 'browser' ? 'browser' : 'page'),
        ),
        tool({ name: 'browser_devtools_endpoint', description: "Return the browser's local DevTools endpoint for your own automation scripts (Playwright connectOverCDP, Puppeteer connect) while this task holds the browser." }, async (input) => (await browser(input)).devtoolsEndpoint()),
        ...(wallet
            ? [
                  tool(
                      {
                          name: 'wallet_accounts',
                          description:
                              "List the project's saved Wallet logins as nonsecret metadata (service, label, username or email) to decide which account the work should use without asking; with site, only that website and its related service domains (e.g. accounts.google.com for mail.google.com). Passwords and codes are never available; sign in with wallet_login.",
                          properties: { site: { type: 'string', description: 'Website address to filter by (optional).' } },
                      },
                      async (input) => {
                          const listed = wallet.accounts(typeof input.site === 'string' && input.site.trim() ? input.site : undefined);
                          if (listed.state !== 'ready') return `The Wallet is ${listed.state} on this computer, so its logins cannot be listed now. Check existing sessions and offered providers before requesting protected input.`;
                          if (!listed.accounts.length) return 'The Wallet has no saved login for this.';
                          return listed.accounts.map((login) => `- ${login.origin}: "${login.label}"${login.username ? ` (${login.username})` : ''}${login.related ? ' — related service domain' : ''}`).join('\n');
                      },
                  ),
                  tool(
                      {
                          name: 'wallet_login',
                          description:
                              "Try the project Wallet on the current sign-in page or one-time code step. Ordinary calls explore without notifying the owner. Reuse an authorized session or follow a verified identity-provider route when offered. The Wallet enters its saved credentials only on their own origin and does not show you passwords or codes. Request protected owner input only after the authorized routes fail.",
                          properties: {
                              account: { type: 'string', description: 'Account the task requires (label or username), when the task names one.' },
                              reason: { type: 'string', description: 'Why the task needs this login (shown to the owner).' },
                              ignoreRelated: { type: 'boolean', description: "Set to true only after a related service domain's login (reported earlier) turned out not to apply to this site." },
                              method: { type: 'string', enum: ['password', 'manual'], description: 'Omit to discover sign-in through a provider. Use password to try a direct login, then set attemptOnly: false if a site credential is still required. Use manual on the original service if the owner must take over.' },
                              attemptOnly: { type: 'boolean', description: 'Defaults to true except for explicit manual takeover or requestCode. Keep true on provider and related-domain pages and on the first attempt at a code step.' },
                              requestCode: { type: 'boolean', description: "On the original service's one-time code page, set to true only when the protected automatic code attempt and other eligible routes did not work. The owner enters it in protected Wallet input." },
                          },
                      },
                      async (input) => {
                          const instance = await browser(input);
                          const method = input.method === 'password' || input.method === 'manual' ? input.method : undefined;
                          const requestCode = input.requestCode === true;
                          const attemptOnly = typeof input.attemptOnly === 'boolean' ? input.attemptOnly : method !== 'manual' && !requestCode;
                          const result = await wallet.login(instance.walletPage(), { account: typeof input.account === 'string' ? input.account : undefined, reason: typeof input.reason === 'string' ? input.reason : undefined, ignoreRelated: input.ignoreRelated === true, method, attemptOnly, requestCode });
                          if (result.status === 'waiting') wallet.onWait(result.action);
                          const message = walletMessage(result);
                          return result.status === 'signed-in' || (result.status === 'code-entered' && result.source !== 'email') ? `${message}\n\n${await instance.read()}` : { text: message, isError: result.status === 'failed' };
                      },
                  ),
                  tool(
                      {
                          name: 'wallet_create_login',
                          description:
                              "When authorized work needs a new account on a website, or a password change or reset, fill the form's ordinary fields such as username and email, then call this as the last step. The Wallet generates a strong password, enters it (with the current one of a saved login when the form asks for it), submits the form and keeps it encrypted for the page's actual origin. Account creation is an external action. Call plan_external_action when planning it, begin_external_action with its id and execution method before this, and record_external_action with the same id after it.",
                          properties: {
                              username: { type: 'string', description: 'Username or email of the new login (required for a new one).' },
                              account: { type: 'string', description: 'Label or username of the saved login whose password changes; without it a new login is saved.' },
                              label: { type: 'string', description: 'Label of the login (optional; derived from the service and username).' },
                              maxLength: { type: 'number', description: "Longest password the site allows, when its rules say so and the form does not." },
                              noSymbols: { type: 'boolean', description: 'The site refuses symbols in passwords.' },
                          },
                      },
                      async (input) => {
                          const instance = await browser(input);
                          const result = await wallet.createLogin(instance.walletPage(), {
                              ...(typeof input.username === 'string' ? { username: input.username } : {}),
                              ...(typeof input.account === 'string' ? { account: input.account } : {}),
                              ...(typeof input.label === 'string' ? { label: input.label } : {}),
                              ...(typeof input.maxLength === 'number' ? { maxLength: input.maxLength } : {}),
                              isSymbolFree: input.noSymbols === true,
                          });
                          const message = createdLoginMessage(result);
                          return result.status === 'saved' ? `${message}\n\n${await instance.read()}` : { text: message, isError: result.status === 'failed' };
                      },
                  ),
                  tool(
                      {
                          name: 'wallet_correct_login',
                          description: "Correct a saved login's nonsecret details without asking: its username or email (for example after the account's email changed) or its label. Its website and password stay as they are. Find logins with wallet_accounts.",
                          properties: {
                              account: { type: 'string', description: 'Label or username of the saved login.' },
                              site: { type: 'string', description: 'Website of the login, when several logins match (optional).' },
                              username: { type: 'string', description: 'The correct username or email (optional).' },
                              label: { type: 'string', description: 'The correct label (optional).' },
                          },
                          required: ['account'],
                      },
                      async (input) => {
                          const outcome = await wallet.correctLogin({ account: String(input.account ?? ''), ...(typeof input.site === 'string' ? { site: input.site } : {}), ...(typeof input.username === 'string' ? { username: input.username } : {}), ...(typeof input.label === 'string' ? { label: input.label } : {}) });
                          return { text: outcome.outcome, isError: !outcome.applied };
                      },
                  ),
              ]
            : []),
        ...(handoff ? [
            tool({
                name: 'browser_offer_handoff',
                description: 'Offer the owner this task’s currently open browser tab in its chat and task. Only the owner can start control. Use when asked to leave work open, for a requested human review or a human-only business decision. Set waitForReturn when the task needs the owner to finish before continuing, then end the turn with waiting-for-user. Do not send secrets, request passwords or codes here (use Wallet), or offer a takeover merely for CAPTCHA. An offer and later hand-back grant no authority to submit or repeat an action.',
                properties: {
                    reason: { type: 'string', description: 'Short non-secret reason and exactly what the owner may review or do.' },
                    waitForReturn: { type: 'boolean', description: 'Checkpoint the task while waiting for the owner. True when the remaining task depends on review or when asked to keep an unfinished tab open. False for a nonblocking offer while work continues.' },
                },
                required: ['reason', 'waitForReturn'],
            }, async (input) => {
                const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
                if (!reason) throw new PtbkError('Explain the non-secret action to hand over.', { kind: 'usage' });
                const tab = (await browser(input)).handoffTarget();
                if (!tab) throw new PtbkError('This task has not opened a browser tab to offer.', { kind: 'conflict' });
                const offer = await handoff.offer(tab, reason, input.waitForReturn === true);
                return offer.waiting
                    ? 'The task’s actual tab is offered in the chat/task and kept open. Only the owner can take control. End your turn with status waiting-for-user.'
                    : 'The task’s actual tab is available for the owner to take while it is open. Do not assume the owner took control or completed anything.';
            }),
        ] : []),
        tool(
            {
                name: 'browser_request_user_action',
                description: `Ask for an action only the owner can take in the project browser, such as personal consent or a required approval on their device. First check whether the authorized task can be completed another way. A site's CAPTCHA alone never calls for an owner request.${wallet ? ' Missing credentials and private one-time codes go through wallet_login.' : ''} End your turn with status waiting-for-user only after a request was created.`,
                properties: {
                    reason: { type: 'string', description: 'The specific owner action the task requires and why.' },
                    ownerAction: { type: 'string', enum: ['device-approval', 'personal-consent'], description: 'Use only for a separate device approval or personal consent that is actually needed, including when the same page also contains an unrelated CAPTCHA.' },
                    attempted: { type: 'string', description: 'Which authorized alternatives you checked.' },
                },
                required: ['reason'],
            },
            async (input) => {
                if (!chats) throw new PtbkError('The user is not available in this run; report blocked with the reason instead.', { kind: 'unsupported' });
                const instance = await browser(input);
                if (input.ownerAction !== 'device-approval' && input.ownerAction !== 'personal-consent' && await instance.hasPendingCaptcha()) {
                    return { text: `No user request was created. ${CAPTCHA_GUIDANCE}`, isError: true };
                }
                const note = await instance.bringToFront();
                const chat = await chats.askUser({
                    agent,
                    reason: String(input.reason ?? `A website needs your action in the browser "${instance.name}".`),
                    attempted: typeof input.attempted === 'string' && input.attempted.trim() ? input.attempted.trim() : `I used the existing session of the project browser "${instance.name}".`,
                    question: `Please complete the action in the browser "${instance.name}"${note ? ` (${note})` : ''}, then confirm here.`,
                    choices: ['Done', 'I cannot do it'],
                });
                onUserChat(chat);
                return `The request is in the chat {${chat.chat}}, waiting for the user. End your turn now with status waiting-for-user.`;
            },
        ),
    ];
}
