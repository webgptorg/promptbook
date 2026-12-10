import assert from 'node:assert/strict';
import { Agent, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { Duplex, PassThrough } from 'node:stream';
import { test } from 'node:test';
import { AppConnection } from '../dist/app/connection.js';
import { EngineApi } from '../dist/app/api/engine-api.js';
import { DESKTOP_OWNER } from '../dist/app/web/access.js';
import { createDesktopApiServer, startDesktopApi } from '../dist/app/web/desktop-api.js';
import { WalletLive } from '../dist/app/web/wallet-live.js';
import { commitmentKeywords, matchCommitmentKeyword } from '../dist/book/commitments.js';
import { MODEL_FIELDS } from '../dist/book/model.js';
import { HARNESS_VARIANTS, THINKING_LEVELS } from '../dist/tools/model.js';
import { temporaryDirectory } from './helpers.mjs';

/** Native clients present the engine-issued capability on the local socket only. */
function get({ socketPath, token }, path, credential = token) {
    return new Promise((resolve, reject) => {
        const req = httpRequest({ socketPath, path, headers: { host: 'desktop.localhost', authorization: 'Bearer ' + credential } }, async (res) => {
            let text = '';
            for await (const chunk of res) text += chunk;
            resolve({ status: res.statusCode, text });
        });
        req.on('error', reject);
        req.end();
    });
}

test('the desktop owner uses real App settings without creating a remote owner, passkey or session', async (t) => {
    const directory = await temporaryDirectory(t, 'ptbk desktop actor');
    const connection = new AppConnection({ directory, env: {}, figures: () => ({}), onChange() {} });
    const [access, same] = await Promise.all([connection.projectAccess(), connection.projectAccess()]);
    assert.equal(access, same);
    const api = new EngineApi({ projectRoot: directory, stateDirectory: directory, engineId: () => undefined, hostname: () => undefined,
        dashboardUrl: () => 'https://app.ptbk.io', security: () => undefined, ui: () => ({}) });
    const url = 'https://desktop.localhost/api/v1';
    const local = (path, init) => api.handle(new Request(url + path, init), DESKTOP_OWNER, access);
    assert.equal((await (await local('/me')).json()).role, 'owner');
    const info = await (await local('/engine')).json();
    assert.equal(info.mode, 'local');
    assert.equal(info.dashboardUrl, 'https://projects.localhost/');
    assert.deepEqual(info.bookLanguage, {
        keywords: commitmentKeywords().sort(),
        modelAliases: matchCommitmentKeyword('MODEL').definition.aliases,
        modelFields: MODEL_FIELDS,
        harnesses: HARNESS_VARIANTS,
        thinkingLevels: THINKING_LEVELS,
    });
    assert.equal(info.capabilities.some(({ id }) => id === 'book-editor'), false, 'language hints do not enable writes');
    await access.setDashboardRemovals(false, DESKTOP_OWNER);
    assert.equal(access.dashboardRemovals, false);
    await assert.rejects(access.setDashboardRemovals(true, { ...DESKTOP_OWNER }), /unauthenticated/);
    assert.equal(access.hasOwner, false);
    assert.deepEqual(access.sessions(), []);
    assert.deepEqual(access.passkeys(), []);
    const setup = await access.createSetupSecret();
    assert.ok(setup.secret, 'normal remote owner setup is still available');
    assert.equal(access.authenticate('local-desktop', DESKTOP_OWNER.client), undefined);
});

test('the private App pipe is scoped to the contract, authenticates independently and closes with its engine', async (t) => {
    const server = await startDesktopApi(async (request) => Response.json({ path: new URL(request.url).pathname, credential: request.headers.has('authorization') }));
    t.after(() => server.close());
    assert.equal((await get(server.endpoint, '/api/v1/me', 'invalid')).status, 401);
    assert.equal((await get(server.endpoint, '/auth/sign-in')).status, 404);
    const result = await get(server.endpoint, '/api/v1/me');
    assert.equal(result.status, 200);
    assert.deepEqual(JSON.parse(result.text), { path: '/api/v1/me', credential: false });
});

/** A restricted Linux runner may deny all Unix sockets. Still exercise the identical HTTP parser and upgrade gate. */
async function desktopWalletFixture(t, serve, live) {
    try {
        return await startDesktopApi(serve, live);
    } catch (error) {
        if (process.platform !== 'linux' || error.code !== 'EPERM') throw error;
        t.diagnostic('OS pipe unavailable in this sandbox. Using a duplex in-memory connection to the HTTP server.');
    }
    const token = 'fixture-only';
    const server = createDesktopApiServer(token, serve, live);
    const agent = new Agent({ keepAlive: false });
    const sockets = new Set();
    agent.createConnection = () => {
        const toServer = new PassThrough();
        const fromServer = new PassThrough();
        const incoming = Duplex.from({ readable: toServer, writable: fromServer });
        const outgoing = Duplex.from({ readable: fromServer, writable: toServer });
        incoming.setTimeout = incoming.setNoDelay = incoming.setKeepAlive = () => incoming;
        outgoing.setTimeout = outgoing.setNoDelay = outgoing.setKeepAlive = () => outgoing;
        for (const socket of [incoming, outgoing]) {
            sockets.add(socket);
            // Destroying a Duplex.from fixture reports AbortError where a real pipe closes cleanly.
            socket.on('error', () => undefined);
            socket.once('close', () => sockets.delete(socket));
        }
        server.emit('connection', incoming);
        return outgoing;
    };
    return {
        endpoint: { token, hostname: 'desktop.localhost', agent },
        async close() {
            agent.destroy();
            for (const socket of sockets) socket.destroy();
        },
    };
}

/** Talk to the upgrade from the native side, where the endpoint credential lives. */
async function browserUpgrade(endpoint, id, fields = {}, path = '/api/v1/live-sessions/' + id + '/channel') {
    const headers = {
        host: 'desktop.localhost',
        origin: 'https://desktop.localhost',
        authorization: 'Bearer ' + endpoint.token,
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-protocol': 'ptbk-live',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'MDEyMzQ1Njc4OUFCQ0RFRg==',
        ...fields,
    };
    for (const [name, value] of Object.entries(headers)) if (value === null) delete headers[name];
    return await new Promise((resolve, reject) => {
        const request = httpRequest({ socketPath: endpoint.socketPath, hostname: endpoint.hostname, port: endpoint.port, agent: endpoint.agent ?? false, path, headers });
        request.once('response', (response) => { response.resume(); resolve({ status: response.statusCode }); });
        request.once('upgrade', (response, socket) => resolve({ status: response.statusCode, response, socket }));
        request.once('error', reject);
        request.end();
    });
}

/** Encode the native client's first small JSON control frame using the standard WebSocket client mask. */
function firstBrowserMessage(message) {
    const bytes = Buffer.from(JSON.stringify(message));
    const mask = Buffer.from([1, 2, 3, 4]);
    for (let index = 0; index < bytes.length; index++) bytes[index] ^= mask[index % 4];
    return Buffer.concat([Buffer.from([0x81, 0x80 | bytes.length]), mask, bytes]);
}

test('Wallet HTTP and live view share the desktop owner over its private pipe, never a gateway session or TCP listener', async (t) => {
    const directory = await temporaryDirectory(t, 'ptbk desktop wallet live');
    const origin = 'https://service.test';
    const input = { origin, browser: null, wallet: { kind: 'request', id: 'request-1', step: 0 } };
    let remoteAttached = 0;
    let ended = 0;
    const tab = {
        id: 'tab-desktop',
        grant: 'test-grant',
        view: () => ({ browser: 'project-browser' }),
        authorized: (grant) => grant === 'test-grant',
        remoteAttached: () => { remoteAttached++; },
        viewerDetached: () => {},
        endUse: async () => { ended++; },
    };
    const live = new WalletLive(async () => ({ kind: 'open', binding: { origin, target: input.wallet, tab } }), () => false);
    const connection = new AppConnection({ directory, env: {}, figures: () => ({}), onChange() {} });
    const access = await connection.projectAccess();
    const api = new EngineApi({
        agenda: { snapshot: () => ({ project: { name: 'Desktop Wallet fixture' } }) },
        projectRoot: directory, stateDirectory: directory, engineId: () => undefined, hostname: () => undefined,
        dashboardUrl: () => undefined, security: () => undefined, ui: () => ({}),
        walletLive: live, hasBrowser: () => true,
    });
    const serve = (req) => api.handle(req, DESKTOP_OWNER, access);
    const desktop = await desktopWalletFixture(t, serve, live);
    let openSocket;
    t.after(async () => { openSocket?.destroy(); await desktop.close(); await live.close(); });
    const remoteOwner = { ...DESKTOP_OWNER, memberId: 'different', sessionId: 'gateway-owner' };
    const remoteId = (await live.route('openBrowserSignIn', remoteOwner, {}, input)).data.id;
    assert.equal((await browserUpgrade(desktop.endpoint, remoteId)).status, 404, 'local credential cannot attach to another actor’s session');
    await live.route('endBrowserSession', remoteOwner, { sessionId: remoteId });

    const opened = await new Promise((resolve, reject) => {
        const request = httpRequest({
            socketPath: desktop.endpoint.socketPath, hostname: desktop.endpoint.hostname, agent: desktop.endpoint.agent ?? false,
            path: '/api/v1/browser-sessions', method: 'POST',
            headers: { host: 'desktop.localhost', authorization: 'Bearer ' + desktop.endpoint.token, 'content-type': 'application/json' },
        }, async (response) => {
            let body = '';
            try {
                for await (const chunk of response) body += chunk;
                resolve({ status: response.statusCode, body: JSON.parse(body) });
            } catch (error) { reject(error); }
        });
        request.once('error', reject);
        request.end(JSON.stringify(input));
    });
    assert.equal(opened.status, 201, JSON.stringify(opened));
    const { id } = opened.body;
    assert.equal((await live.route('getBrowserSession', remoteOwner, { sessionId: id })).problem.code, 'not-found');
    assert.equal((await browserUpgrade(desktop.endpoint, id, { authorization: null })).status, 401);
    assert.equal((await browserUpgrade(desktop.endpoint, id, { authorization: 'Bearer invalid' })).status, 401);
    assert.equal((await browserUpgrade(desktop.endpoint, id, { origin: 'https://another-site.test' })).status, 403);
    assert.equal((await browserUpgrade(desktop.endpoint, id, { host: 'desktop.localhost:8080' })).status, 403);
    assert.equal((await browserUpgrade(desktop.endpoint, id, { 'content-length': '0' })).status, 403);
    assert.equal((await browserUpgrade(desktop.endpoint, id, { 'sec-websocket-protocol': 'wrong' })).status, 403);
    assert.equal((await browserUpgrade(desktop.endpoint, id, {}, '/api/v1/live-sessions/' + id + '/channel?extra=true')).status, 404);
    const tcp = createDesktopApiServer(desktop.endpoint.token, serve, live);
    await new Promise((resolve) => tcp.listen(0, '127.0.0.1', resolve));
    t.after(() => { tcp.closeAllConnections(); tcp.close(); });
    assert.equal((await browserUpgrade({ token: desktop.endpoint.token, hostname: '127.0.0.1', port: tcp.address().port }, id)).status, 403);

    const upgrade = await browserUpgrade(desktop.endpoint, id);
    assert.equal(upgrade.status, 101);
    assert.equal(upgrade.response.headers['sec-websocket-protocol'], 'ptbk-live');
    assert.equal(upgrade.response.headers.authorization, undefined);
    openSocket = upgrade.socket;
    const reply = once(openSocket, 'data');
    openSocket.write(firstBrowserMessage({ type: 'hello', versions: [2, 1] }));
    const [frame] = await reply;
    assert.equal(frame[0], 0x81);
    assert.deepEqual(JSON.parse(frame.subarray(2, 2 + frame[1]).toString()), { type: 'hello', version: 2 });
    assert.equal(remoteAttached, 1);
    assert.equal(access.hasOwner, false, 'the desktop did not create a gateway owner');
    assert.deepEqual(access.sessions(), []);
    const socketClosed = new Promise((resolve) => openSocket.once('close', resolve));
    await desktop.close();
    await socketClosed;
    assert.equal(ended, 1, 'socket loss does not implicitly return a local tab or end it immediately');
});

test('the native HTTP adapter streams uploads and events and cancels the engine stream when the window leaves', async (t) => {
    let cancelled;
    const stopped = new Promise((resolve) => { cancelled = resolve; });
    const server = createDesktopApiServer('fixture-only', async (request) => {
        if (request.method === 'POST') return new Response(await request.text(), { status: 201 });
        request.signal.addEventListener('abort', cancelled, { once: true });
        return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('id: 2\ndata: update\n\n')); } }),
            { headers: { 'content-type': 'text/event-stream' } });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const url = 'http://127.0.0.1:' + server.address().port + '/api/v1/events';
    // Node's HTTP client lets the test reproduce the Host and bearer headers from the native pipe.
    const send = (method, token) => new Promise((resolve, reject) => {
        const req = httpRequest(url, { method, headers: { host: 'desktop.localhost', authorization: 'Bearer ' + token } }, resolve);
        req.on('error', reject);
        req.end(method === 'POST' ? 'file content' : undefined);
    });
    const denied = await send('GET', 'wrong');
    assert.equal(denied.statusCode, 401);
    denied.resume();
    const upload = await send('POST', 'fixture-only');
    assert.equal(upload.statusCode, 201);
    let body = '';
    for await (const chunk of upload) body += chunk;
    assert.equal(body, 'file content');
    const response = await send('GET', 'fixture-only');
    const first = await new Promise((resolve) => response.once('data', resolve));
    assert.match(first.toString(), /id: 2/);
    response.destroy();
    await Promise.race([stopped, new Promise((_, reject) => setTimeout(() => reject(new Error('SSE was not cancelled')), 3000).unref())]);
});
