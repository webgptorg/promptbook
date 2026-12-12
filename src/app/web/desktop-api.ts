import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api } from '../../vendor/app-platform.js';
import { refuseUpgrade } from '../../common/websocket.js';
import { DESKTOP_OWNER } from './access.js';
import { webRequest, writeResponse } from './origin.js';
import { walletLiveChannelId } from './wallet-live-browser.js';
import type { WalletLive } from './wallet-live.js';

/** Virtual URL used in the Electron project view; the API itself only listens on its private OS pipe.
 * @private desktop app
 */
export const DESKTOP_API_ORIGIN = 'https://desktop.localhost';

/** The exact Host a project view may use for the virtual origin. */
const DESKTOP_API_HOST = new URL(DESKTOP_API_ORIGIN).host;

/** A private native transport, discovered exclusively through the authenticated engine control channel. @private desktop app */
export type DesktopEndpoint = { readonly socketPath: string; readonly token: string };

/** Serves the versioned App API only after the native client presents its per-engine capability. @private desktop app */
export function createDesktopApiServer(token: string, handle: (request: Request) => Promise<Response>, live?: Pick<WalletLive, 'upgrade'>): ReturnType<typeof createServer> {
    const authorization = Buffer.from('Bearer ' + token);
    const authenticated = (req: IncomingMessage): boolean => {
        const presented = Buffer.from(req.headers.authorization ?? '');
        return presented.length === authorization.length && timingSafeEqual(authorization, presented);
    };
    const server = createServer(async (req, res) => {
        if (!authenticated(req)) {
            res.writeHead(401).end();
            return;
        }
        if (req.headers.host !== DESKTOP_API_HOST || !req.url?.startsWith(api.ENGINE_API_PREFIX + '/')) {
            res.writeHead(404).end();
            return;
        }
        const abort = new AbortController();
        res.once('close', () => abort.abort());
        try {
            const request = webRequest(req, abort.signal);
            request.headers.delete('authorization');
            await writeResponse(await handle(request), res, request.method ?? 'GET');
        } catch {
            if (!res.headersSent && !res.destroyed) res.writeHead(500).end();
            else res.destroy();
        }
    });
    server.on('upgrade', (request, socket, head) => {
        if (!authenticated(request)) return refuseUpgrade(socket, 401, 'Unauthorized');
        const id = walletLiveChannelId(request.url);
        if (!live || !id) return refuseUpgrade(socket, 404, 'Not Found');
        // This is a main-process relay, never a gateway cookie or a loopback WebSocket exposed to other processes.
        // On Unix domain sockets and Windows named pipes there is no remote IP address.
        if (request.socket.remoteAddress !== undefined || request.method !== 'GET' || request.headers.host !== DESKTOP_API_HOST ||
            request.headers.origin !== DESKTOP_API_ORIGIN || request.headers.upgrade?.toLowerCase() !== 'websocket' ||
            request.headers['content-length'] !== undefined || request.headers['transfer-encoding'] !== undefined || head.length) {
            return refuseUpgrade(socket, 403, 'Forbidden');
        }
        live.upgrade(id, request, socket, () => DESKTOP_OWNER);
    });
    return server;
}

/** The desktop speaks the same streaming HTTP contract over an OS pipe. No TCP port or browser session is opened. @private desktop app */
export async function startDesktopApi(handle: (request: Request) => Promise<Response>, live?: Pick<WalletLive, 'upgrade'>): Promise<{ endpoint: DesktopEndpoint; close(): Promise<void> }> {
    const directory = process.platform === 'win32' ? undefined : await mkdtemp(join(tmpdir(), 'ptbk-ui-'));
    const token = randomBytes(32).toString('hex');
    const socketPath = directory ? join(directory, 'api.sock') : '\\\\.\\pipe\\ptbk-ui-' + randomBytes(16).toString('hex');
    const server = createDesktopApiServer(token, handle, live);
    const clients = new Set<Socket>();
    server.on('connection', (socket) => {
        clients.add(socket);
        socket.once('close', () => clients.delete(socket));
    });
    try {
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(socketPath, resolve);
        });
        if (directory) await chmod(socketPath, 0o600);
    } catch (error) {
        server.close();
        if (directory) await rm(directory, { recursive: true, force: true });
        throw error;
    }
    return {
        endpoint: { socketPath, token },
        async close() {
            const closed = new Promise<void>((resolve) => server.close(() => resolve()));
            // HTTP's closeAllConnections does not close upgraded connections.
            for (const socket of clients) socket.destroy();
            await closed;
            if (directory) await rm(directory, { recursive: true, force: true });
        },
    };
}
