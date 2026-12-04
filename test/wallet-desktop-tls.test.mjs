import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { EngineApi } from '../dist/app/api/engine-api.js';
import { EngineOrigin } from '../dist/app/web/origin.js';
import { WalletLive } from '../dist/app/web/wallet-live.js';
import { createLocalCa, issueLocalLeaf } from '../dist/app/web/x509.js';
import { api } from '../dist/vendor/app-platform.js';
import { temporaryDirectory, waitFor } from './helpers.mjs';

// Deliberately only test pixels and input, never a desktop of the test runner or external credentials.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR58AAAAASUVORK5CYII=';
const target = { kind: 'request', id: 'request-1', step: 0 };
const service = 'https://service.test';
const owner = {
    role: 'owner',
    sessionId: 'owner-session',
    permissions: ['wallet.manage', 'browser.watch', 'browser.control'],
    stepUpFresh: true,
};
const token = 'a'.repeat(22), other = 'b'.repeat(22), member = 'c'.repeat(22);

/** Write the tiny masked JSON frames a normal browser sends inside its live tab connection. */
function sendControl(socket, value) {
    const bytes = Buffer.from(JSON.stringify(value));
    assert.ok(bytes.length < 126);
    const mask = Buffer.from([8, 3, 5, 2]);
    socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | bytes.length]), mask, bytes.map((byte, i) => byte ^ mask[i % 4])]));
}

/** Collect small server frames and replenish tab stream credit like the actual viewer. */
function receiveControls(socket, head, controls) {
    let tail = Buffer.alloc(0);
    const read = (chunk) => {
        tail = Buffer.concat([tail, chunk]);
        while (tail.length >= 2) {
            const opcode = tail[0] & 15, bytes = tail[1];
            assert.ok(bytes < 126, 'only small fixture WebSocket frames are expected');
            if (tail.length < bytes + 2) return;
            const body = tail.subarray(2, bytes + 2);
            tail = tail.subarray(bytes + 2);
            if (opcode === 1) controls.push(JSON.parse(body.toString()));
            if (opcode === 2) {
                const frame = api.decodeLiveMedia(body);
                assert.equal(frame.kind, 'ok');
                sendControl(socket, { type: 'frame-ack', seq: frame.media.seq });
            }
        }
    };
    socket.on('data', read);
    if (head.length) read(head);
}

test('Wallet desktop is a private TLS lease inside exactly one still-pending owner tab', { timeout: 15_000 }, async (t) => {
    const cleanup = [], root = await temporaryDirectory(t, 'wallet desktop gateway', cleanup);
    const hostname = 'desktop.engine.test', site = 'https://' + hostname;
    const { ca } = await createLocalCa('Wallet desktop gateway fixture');
    const leaf = await issueLocalLeaf(ca, hostname);
    const keys = join(root, 'tls');
    await mkdir(keys, { mode: 0o700 });
    await writeFile(join(keys, hostname + '.pem'), leaf.certificatePem, { mode: 0o600 });
    await writeFile(join(keys, hostname + '.key.pem'), leaf.keyPem, { mode: 0o600 });

    let fresh = true, mode = 'headful', step = 0, held = false, holdsEnded = 0, attached = false;
    let privateFrames = 0, tabFrames = 0, tabInputs = 0, releasedTabs = 0, successfulHandbacks = 0;
    const nativeInput = [], audit = [];
    let serviceSignedIn = false;
    const tab = {
        id: 'tab-test', grant: 'test-grant', over: false,
        view: () => ({ browser: 'project-browser', mode }),
        authorized: (grant) => grant === 'test-grant',
        remoteAttached: () => { attached = true; },
        viewerDetached: () => { attached = false; },
        desktopReservation: async () => ({ tabId: 'tab-test' }),
        holdForDesktop: async () => {
            assert.equal(held, false);
            held = true;
            return () => { held = false; holdsEnded++; };
        },
        resize: async () => {},
        signInPopups: async () => [],
        remoteFrame: async () => {
            assert.equal(held, false);
            tabFrames++;
            return { origin: service, loader: 'fixture', jpeg: Uint8Array.of(255, 216, 255, 217), width: 640, height: 480 };
        },
        remoteInput: async () => { tabInputs++; return true; },
        endUse: async () => { releasedTabs++; },
        handBack: async () => {
            if (!serviceSignedIn) return { state: 'owned' };
            successfulHandbacks++;
            return { state: 'returned' };
        },
    };
    const live = new WalletLive(
        async (origin, binding) => origin === service && binding.id === target.id && binding.step === step ?
            { kind: 'open', binding: { origin, tab, target: binding } } : { kind: 'problem', code: 'wallet-request-moved' },
        () => false,
        new Set(),
        {
            current: (origin, binding) => origin === service && binding.id === target.id && binding.step === step,
            computer: {
                walletAvailability: async () => null,
                openWalletDesktop: async (_lease, reservations, active, confirmTabs) => {
                    assert.ok(held);
                    assert.deepEqual(reservations, [{ tabId: 'tab-test' }]);
                    assert.ok(active());
                    assert.ok(await confirmTabs());
                    return {
                        frame: async () => {
                            assert.ok(active());
                            assert.ok(held);
                            privateFrames++;
                            return { id: 'frame-1', width: 1, height: 1, mimeType: 'image/png', data: png };
                        },
                        input: async (id, command) => {
                            assert.ok(active());
                            assert.ok(held);
                            assert.equal(id, 'frame-1');
                            nativeInput.push(command);
                        },
                        end: async () => { assert.equal(active(), false); },
                    };
                },
            },
        },
    );
    const access = {
        authenticate: (value) => value === token ? { ...owner, stepUpFresh: fresh } :
            value === other ? { ...owner, sessionId: 'other-owner-session' } :
            value === member ? { ...owner, role: 'member' } : undefined,
        recordAudit: async (...entry) => { audit.push(entry); },
    };
    const engineApi = new EngineApi({
        agenda: { snapshot: () => ({ project: { name: 'Wallet sign-in' } }) },
        projectRoot: root, stateDirectory: root, hostname: () => hostname, engineId: () => 'a'.repeat(26),
        dashboardUrl: () => undefined, security: () => undefined, ui: () => ({}), walletLive: live, hasBrowser: () => true,
    });
    const gateway = new EngineOrigin({
        directory: root, hostname, certificateSource: 'acme', env: {}, tunnelReady: () => false, onChange: () => {},
        engineId: 'project', fingerprint: 'fixture', api: (request, actor) => engineApi.handle(request, actor, access),
        documents: async () => new Response(), access, walletLive: live,
    });
    await gateway.start();
    const relay = createServer((socket) => {
        socket.peer = { address: '127.0.0.1', port: socket.remotePort };
        gateway.handleStream(socket);
    });
    relay.listen(0, '127.0.0.1');
    await once(relay, 'listening');
    const channels = new Set(), controls = [];
    cleanup.push(async () => {
        for (const socket of channels) socket.destroy();
        await live.close();
        gateway.stop();
        relay.close();
    });
    const base = { hostname: '127.0.0.1', port: relay.address().port, servername: hostname, ca: ca.certificatePem, agent: false };
    const request = (path, method = 'GET', body, credential = token, origin = site) => new Promise((resolve, reject) => {
        const req = httpsRequest({
            ...base, path, method, headers: {
                Host: hostname, Origin: origin, 'Sec-Fetch-Site': 'same-origin',
                ...(credential ? { Cookie: '__Host-ptbk_session=' + credential } : {}),
                ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
        }, (res) => {
            let raw = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { raw += chunk; });
            res.on('end', () => {
                try { resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(raw) }); }
                catch (error) { reject(error); }
            });
        });
        req.once('error', reject);
        req.end(body === undefined ? undefined : JSON.stringify(body));
    });
    const connect = (sessionId) => new Promise((resolve, reject) => {
        const req = httpsRequest({
            ...base, path: '/api/v1/live-sessions/' + sessionId + '/channel', headers: {
                Host: hostname, Origin: site, Cookie: '__Host-ptbk_session=' + token, Upgrade: 'websocket', Connection: 'Upgrade',
                'Sec-WebSocket-Protocol': 'ptbk-live', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'MDEyMzQ1Njc4OUFCQ0RFRg==',
            },
        });
        req.once('error', reject);
        req.once('response', (res) => { res.resume(); reject(new Error('Upgrade refused with status ' + res.statusCode)); });
        req.once('upgrade', (_res, socket, head) => {
            channels.add(socket);
            socket.once('close', () => channels.delete(socket));
            receiveControls(socket, head, controls);
            resolve(socket);
        });
        req.end();
    });
    const attach = async (sessionId) => {
        const socket = await connect(sessionId);
        const observed = controls.length;
        sendControl(socket, { type: 'hello', versions: [1] });
        await waitFor(() => controls.slice(observed).some(({ type }) => type === 'hello'), {
            timeoutMs: 2000, message: 'live tab hello',
        });
        return socket;
    };

    const info = await request('/api/v1/engine');
    assert.equal(info.status, 200);
    assert.ok(info.body.capabilities.some(({ id, version }) => id === 'wallet-desktop' && version === 1));
    assert.ok(!info.body.capabilities.some(({ id }) => id === 'computer-control'));
    const open = await request('/api/v1/browser-sessions', 'POST', { origin: service, browser: null, wallet: target });
    assert.equal(open.status, 201);
    const browserPath = '/api/v1/browser-sessions/' + open.body.id;
    const desktopPath = '/api/v1/live-sessions/' + open.body.id + '/desktop';
    assert.equal((await request(desktopPath)).body.reason, 'busy', 'status alone neither attaches nor opens a desktop');
    const channel = await attach(open.body.id);
    sendControl(channel, { type: 'view', visible: true, width: 640, height: 480 });
    await waitFor(() => tabFrames > 0, { timeoutMs: 2000, message: 'initial tab frame' });

    mode = 'headless';
    assert.equal((await request(desktopPath)).body.reason, 'headless');
    assert.equal((await request(desktopPath, 'POST', {})).body.code, 'unavailable');
    mode = 'headful';
    assert.equal((await request(desktopPath, 'POST', {}, token, 'https://not-engine.test')).status, 403);
    assert.equal((await request(desktopPath, 'POST', {}, null)).status, 401);
    assert.equal((await request(desktopPath, 'POST', {}, member)).status, 403);
    assert.equal((await request(desktopPath, 'POST', {}, other)).status, 404);
    fresh = false;
    assert.equal((await request(desktopPath, 'POST', {})).body.code, 'step-up-required');
    fresh = true;
    assert.equal((await request(desktopPath)).body.state, 'available');
    assert.equal(privateFrames, 0);
    assert.equal(held, false);

    const taken = await request(desktopPath, 'POST', {});
    assert.equal(taken.status, 200);
    assert.equal(taken.body.state, 'active');
    assert.equal(held, true);
    assert.equal(privateFrames, 0, 'explicitly opening a lease does not capture yet');
    const lease = desktopPath + '/' + taken.body.leaseId;
    assert.equal((await request(browserPath + '/hand-back', 'POST')).body.code, 'browser-busy');
    assert.equal((await request(lease + '/frame', 'GET', undefined, other)).status, 404);
    const frame = await request(lease + '/frame');
    assert.equal(frame.status, 200);
    assert.match(frame.headers['cache-control'], /(?:^|,\s*)no-store(?:$|,)/);
    assert.equal(frame.body.data, png);
    assert.equal(privateFrames, 1);
    const text = 'synthetic-input-wallet-test';
    const input = await request(lease + '/input', 'POST', { frameId: frame.body.id, input: { op: 'type', text } });
    assert.equal(input.status, 200);
    assert.match(input.headers['cache-control'], /(?:^|,\s*)no-store(?:$|,)/);
    assert.deepEqual(nativeInput, [{ op: 'type', text }]);
    assert.equal(JSON.stringify(audit).includes(text), false);
    assert.equal(JSON.stringify(audit).includes(png), false);
    sendControl(channel, { type: 'input', event: { kind: 'key', action: 'down', key: 'Enter', shift: false } });
    await waitFor(() => controls.some(({ type, reason }) => type === 'input-refused' && reason === 'blocked'), {
        timeoutMs: 2000, message: 'tab input blocked during desktop lease',
    });

    const resumed = await request(lease, 'DELETE');
    assert.equal(resumed.status, 200);
    assert.equal(resumed.body.state, 'available');
    assert.equal(held, false);
    assert.equal(tabInputs, 0);
    assert.equal(successfulHandbacks, 0);
    assert.equal(releasedTabs, 0);
    assert.equal((await request(lease + '/frame')).status, 404);
    const stillOpen = await request(browserPath);
    assert.equal(stillOpen.body.id, open.body.id);
    assert.equal(stillOpen.body.status, 'open');
    const previousFrames = tabFrames;
    await waitFor(() => tabFrames > previousFrames, { timeoutMs: 2000, message: 'tab frames return after desktop release' });
    assert.equal((await request(browserPath + '/hand-back', 'POST')).body.code, 'wallet-sign-in-incomplete');

    const next = await request(desktopPath, 'POST', {});
    assert.equal(next.body.state, 'active');
    assert.notEqual(next.body.leaseId, taken.body.leaseId);
    channel.destroy();
    await waitFor(() => holdsEnded === 2 && !attached, { timeoutMs: 2000, message: 'desktop lease ended with live viewer disconnect' });
    assert.equal((await request(desktopPath + '/' + next.body.leaseId + '/frame')).status, 404);
    assert.equal((await request(browserPath)).body.status, 'open');
    assert.equal(successfulHandbacks, 0);
    assert.equal(releasedTabs, 0);
    await attach(open.body.id);
    serviceSignedIn = true;
    assert.equal((await request(browserPath + '/hand-back', 'POST')).body.status, 'ended');
    assert.equal(successfulHandbacks, 1);

    const reopened = await request('/api/v1/browser-sessions', 'POST', { origin: service, browser: null, wallet: target });
    assert.equal(reopened.status, 201);
    await attach(reopened.body.id);
    const newDesktop = '/api/v1/live-sessions/' + reopened.body.id + '/desktop';
    const last = await request(newDesktop, 'POST', {});
    assert.equal(last.body.state, 'active');
    step++;
    assert.equal((await request(newDesktop + '/' + last.body.leaseId + '/frame')).status, 404);
    await waitFor(() => holdsEnded === 3, { timeoutMs: 2000, message: 'lease revoked when Wallet request moved' });
    assert.equal((await request(newDesktop)).body.reason, 'not-pending');
    assert.equal(successfulHandbacks, 1);
});
