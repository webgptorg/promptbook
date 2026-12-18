import { api, type LiveClientMessage, type LiveInput } from '../../vendor/app-platform.js';

/**
 * Wallet browser controls negotiated with the App's live channel v2. The shipped platform bundle still supplies the
 * fixed v1 parser and shared bounds. Version 1 peers never receive, or need to parse, the extension.
 *
 * @private Wallet live browser
 */
export const WALLET_LIVE_BROWSER_VERSION = 2;

/** Explicit text clipboard transfers extend, but do not change, v2 input and navigation. @private Wallet live browser */
export const LIVE_CLIPBOARD_VERSION = 3;
/** A supported channel revision. @private Wallet live browser */
export type BrowserChannelVersion = 1 | 2 | 3;

/** Select the highest shared version. @private Wallet live browser */
export function agreeBrowserChannelVersion(versions: readonly number[]): BrowserChannelVersion | undefined {
    return ([3, 2, 1] as const).find(version => versions.includes(version));
}

/** The correlated result contains only text explicitly selected by the controller. @private Wallet live browser */
export type ClipboardResult = { readonly status: 'ok' | 'blocked' | 'unavailable' | 'too-large'; readonly text?: string };

/** Clipboard requests are scoped to a previously displayed frame. @private Wallet live browser */
export type ClipboardCommand =
    | { readonly type: 'clipboard'; readonly action: 'copy'; readonly id: number; readonly frame: number }
    | { readonly type: 'clipboard'; readonly action: 'paste'; readonly id: number; readonly frame: number; readonly text: string };

/** Enforce the wire limit without truncating selected text or ending a valid session. @private Wallet live browser */
export function clipboardReply(id: number, result: ClipboardResult): object {
    const message = { type: 'clipboard-result', id, ...result };
    return Buffer.byteLength(JSON.stringify(message)) > api.MAX_LIVE_CONTROL_MESSAGE_BYTES
        ? { type: 'clipboard-result', id, status: 'too-large' }
        : message;
}

/** Match only the shared live-channel path, with no alternate encodings, query or fragment.
 * @private Wallet live browser
 */
export function walletLiveChannelId(path: string | undefined): string | undefined {
    const prefix = api.ENGINE_API_PREFIX + '/live-sessions/';
    return path?.startsWith(prefix) ? /^([a-zA-Z0-9_-]+)\/channel$/.exec(path.slice(prefix.length))?.[1] : undefined;
}

/** One validated navigation in the trusted toolbar. Only `go` carries a user-supplied address.
 * @private Wallet live browser
 */
export type LiveNavigation =
    | { readonly type: 'navigate'; readonly action: 'go'; readonly url: string }
    | { readonly type: 'navigate'; readonly action: 'back' | 'forward' | 'reload' };

/** A validated CSS pointer may also carry the DOM pressed-button bit mask.
 * @private Wallet live browser
 */
export type LiveBrowserInput = LiveInput & { readonly buttons?: number };

/** The v1 messages plus the inputs that become available after negotiating v2.
 * @private Wallet live browser
 */
export type LiveBrowserMessage =
    | Exclude<LiveClientMessage, { type: 'input' }>
    | { readonly type: 'input'; readonly event: LiveBrowserInput; readonly frame?: number }
    | LiveNavigation
    | ClipboardCommand;

/** Check a top-level control message has only, and all, the specified keys. */
function hasKeys(object: Record<string, unknown>, keys: readonly string[]): boolean {
    return Object.keys(object).length === keys.length && keys.every((key) => Object.hasOwn(object, key));
}

/**
 * Parse the negotiated control messages, keeping the strict v1 validation of keys, coordinates and common envelopes.
 * Do not interpret additional inputs before hello. This can switch to the platform's unified parser when vendored from
 * an App release with v2 support.
 *
 * @private Wallet live browser
 */
export function parseWalletLiveBrowserMessage(text: string, version: BrowserChannelVersion): LiveBrowserMessage | undefined {
    if (version === 1) {
        const parsed = api.parseLiveClientMessage(text, 1);
        return parsed.kind === 'ok' ? parsed.message : undefined;
    }

    if (Buffer.byteLength(text) > api.MAX_LIVE_CONTROL_MESSAGE_BYTES) return undefined;
    let json: unknown;
    try {
        json = JSON.parse(text);
    } catch {
        return undefined;
    }
    if (!json || typeof json !== 'object' || Array.isArray(json)) return undefined;
    const message = json as Record<string, unknown>;
    if (message.type === 'clipboard') {
        const { id, frame, action, text } = message;
        if (version !== LIVE_CLIPBOARD_VERSION || typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > 0xffff_ffff ||
            typeof frame !== 'number' || !Number.isInteger(frame) || frame < 1 || frame > 0xffff_ffff) return undefined;
        if (action === 'copy' && hasKeys(message, ['type', 'action', 'id', 'frame'])) return { type: 'clipboard', action, id, frame };
        if (action === 'paste' && typeof text === 'string' && hasKeys(message, ['type', 'action', 'id', 'frame', 'text'])) return { type: 'clipboard', action, id, frame, text };
        return undefined;
    }
    if (message.type === 'navigate') {
        if (message.action === 'go' && hasKeys(message, ['type', 'action', 'url']) && typeof message.url === 'string' && message.url.length > 0 && message.url.length <= 2048) {
            return { type: 'navigate', action: 'go', url: message.url };
        }
        if ((message.action === 'back' || message.action === 'forward' || message.action === 'reload') && hasKeys(message, ['type', 'action'])) {
            return { type: 'navigate', action: message.action };
        }
        return undefined;
    }
    if (message.type === 'input') {
        const { frame, event } = message;
        if (!hasKeys(message, ['type', 'frame', 'event']) || typeof frame !== 'number' || !Number.isInteger(frame) || frame < 1 || frame > 0xffff_ffff ||
            !event || typeof event !== 'object' || Array.isArray(event)) return undefined;
        const { buttons, ...base } = event as Record<string, unknown>;
        if (Object.hasOwn(event, 'buttons') && (base.kind !== 'pointer' || typeof buttons !== 'number' || !Number.isInteger(buttons) || buttons < 0 || buttons > 7)) return undefined;
        const parsed = api.parseLiveClientMessage(JSON.stringify({ type: 'input', event: base }), 1);
        return parsed.kind === 'ok' && parsed.message.type === 'input'
            ? { type: 'input', frame, event: { ...parsed.message.event, ...(typeof buttons === 'number' ? { buttons } : {}) } }
            : undefined;
    }
    const parsed = api.parseLiveClientMessage(text, 1);
    return parsed.kind === 'ok' ? parsed.message : undefined;
}

/** Map strictly validated live input to page input. Only Shift and the contract's named or printable keys are available. @private live browser */
export function remoteInput(event: LiveBrowserInput): { method: string; params: Record<string, unknown> } {
    if (event.kind === 'wheel')
        return {
            method: 'Input.dispatchMouseEvent',
            params: { type: 'mouseWheel', x: event.x, y: event.y, deltaX: event.deltaX, deltaY: event.deltaY, pointerType: 'mouse' },
        };
    if (event.kind === 'pointer')
        return {
            method: 'Input.dispatchMouseEvent',
            params: {
                type: { down: 'mousePressed', up: 'mouseReleased', move: 'mouseMoved' }[event.action],
                button: event.button,
                x: event.x,
                y: event.y,
                clickCount: event.clicks,
                pointerType: 'mouse',
                ...(event.buttons === undefined ? {} : { buttons: event.buttons }),
            },
        };
    const printable = [...event.key].length === 1;
    const keys: Record<string, number> = {
        Enter: 13,
        Tab: 9,
        Backspace: 8,
        Delete: 46,
        Escape: 27,
        ArrowLeft: 37,
        ArrowUp: 38,
        ArrowRight: 39,
        ArrowDown: 40,
        Home: 36,
        End: 35,
        PageUp: 33,
        PageDown: 34,
    };
    return {
        method: 'Input.dispatchKeyEvent',
        params: {
            type: event.action === 'up' ? 'keyUp' : printable ? 'keyDown' : 'rawKeyDown',
            key: event.key,
            windowsVirtualKeyCode: keys[event.key] ?? 0,
            modifiers: event.shift ? 8 : 0,
            ...(event.action === 'down' && printable ? { text: event.key } : {}),
        },
    };
}
