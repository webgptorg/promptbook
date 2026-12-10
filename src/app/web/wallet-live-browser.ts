import { api, type LiveClientMessage, type LiveInput } from '../../vendor/app-platform.js';

/**
 * Wallet browser controls negotiated with the App's live channel v2. The shipped platform bundle still supplies the
 * fixed v1 parser and shared bounds. Version 1 peers never receive, or need to parse, the extension.
 *
 * @private Wallet live browser
 */
export const WALLET_LIVE_BROWSER_VERSION = 2;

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
    | LiveNavigation;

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
export function parseWalletLiveBrowserMessage(text: string, version: 1 | 2): LiveBrowserMessage | undefined {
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
