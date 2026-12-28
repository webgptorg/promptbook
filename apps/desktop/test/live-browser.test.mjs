import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import { endPipeViewer, installLiveBrowserIPC, isViewerWindow, openPipeChannel, viewerSession } from '../live-browser.cjs';

const id = '1c2b97f6-8663-49fa-98b6-3a958adb3a88';
const viewer = `https://desktop.localhost/browser/${id}`;
const frameName = `ptbk-live-browser-${id}`;

test('only the canonical trusted viewer may use the native popup and pipe', () => {
    assert.equal(viewerSession(viewer), id);
    const inline = `https://desktop.localhost/browser?session=${id}`;
    assert.equal(viewerSession(inline), id);
    assert.equal(viewerSession(inline.replace('/browser?', '/browser/?')), id);
    assert.equal(viewerSession(inline, true), undefined);
    assert.equal(viewerSession(inline + '&session=' + id), undefined);
    assert.equal(viewerSession(inline.replace('desktop.localhost', 'other.localhost')), undefined);
    assert.equal(viewerSession(viewer, true), undefined);
    assert.equal(viewerSession(viewer + '?window=1', true), id);
    assert.equal(viewerSession(viewer + '?window=%221%22', true), id);
    for (const bad of [viewer + '/nested', viewer + '#secret', viewer + '?window=1&extra=1',
        viewer.replace('https:', 'http:'), viewer.replace('desktop.localhost', 'desktop.localhost.evil.test'),
        viewer.replace('desktop.localhost', 'me:secret@desktop.localhost'), viewer.replace(id, '%2e%2e')]) {
        assert.equal(viewerSession(bad), undefined, bad);
        assert.equal(isViewerWindow({ url: bad, frameName }), false, bad);
    }
    assert.equal(isViewerWindow({ url: 'about:blank', frameName }), true);
    assert.equal(isViewerWindow({ url: viewer + '?window=1', frameName }), true);
    assert.equal(isViewerWindow({ url: viewer + '?window=1', frameName, postBody: {} }), false);
    assert.equal(isViewerWindow({ url: 'about:blank', frameName: 'ordinary-link' }), false);
});

test('desktop IPC ignores unregistered, mismatched and subframe callers', () => {
    const ipc = new EventEmitter();
    const handlers = new Map();
    ipc.handle = (name, handler) => handlers.set(name, handler);
    const contents = new EventEmitter();
    const messages = [];
    const frame = { url: viewer, send: (...args) => messages.push(args) };
    contents.mainFrame = frame;
    const event = { sender: contents, senderFrame: frame };
    const bind = installLiveBrowserIPC(ipc, { readText: () => 'fixture', writeText: () => assert.fail('denied') });
    ipc.emit('project-live-browser:open', event, 1, id);
    bind(contents, { socketPath: '', token: '' });
    contents.isFocused = () => true;
    assert.throws(() => handlers.get('project-live-browser:read-clipboard')(event), /outside the focused viewer/);
    ipc.emit('project-live-browser:clipboard-focus', event, true);
    assert.throws(() => handlers.get('project-live-browser:read-clipboard')(event), /outside the focused viewer/);
    assert.throws(() => handlers.get('project-live-browser:write-clipboard')(event, 'fixture'), /outside the focused viewer/);
    ipc.emit('project-live-browser:open', { ...event, senderFrame: { ...frame } }, 1, id);
    ipc.emit('project-live-browser:open', event, 1, 'another-id');
    ipc.emit('project-live-browser:open', event, -1, id);
    ipc.emit('project-live-browser:send', event);
    ipc.emit('project-live-browser:close', event);
    frame.url = viewer.replace('desktop.localhost', 'foreign.localhost');
    ipc.emit('project-live-browser:open', event, 1, id);
    assert.deepEqual(messages, []);
    contents.emit('destroyed');
});

test('focused canvas clipboard bridge works without changing local address accelerators and stops on close', () => {
    const ipc = new EventEmitter();
    const handlers = new Map();
    ipc.handle = (name, handler) => handlers.set(name, handler);
    const contents = new EventEmitter();
    const frame = { url: viewer, send() {} };
    contents.mainFrame = frame;
    contents.isFocused = () => true;
    const event = { sender: contents, senderFrame: frame };
    const shortcuts = [];
    contents.setIgnoreMenuShortcuts = (ignore) => shortcuts.push(ignore);
    let local = 'Příliš žluťoučký\n😀';
    const bind = installLiveBrowserIPC(ipc, { readText: () => local, writeText: text => { local = text; } },
        () => ({ send() {}, close() {} }));
    bind(contents, { socketPath: '', token: '' });
    ipc.emit('project-live-browser:open', event, 1, id);
    ipc.emit('project-live-browser:clipboard-focus', event, true);
    assert.equal(handlers.get('project-live-browser:read-clipboard')(event), local);
    handlers.get('project-live-browser:write-clipboard')(event, 'Druhý řádek');
    assert.equal(local, 'Druhý řádek');
    contents.emit('before-input-event', {}, { key: 'c', control: false, meta: true, shift: false, alt: false });
    assert.equal(shortcuts.at(-1), true);
    // Focusing the address bar must restore normal local editing.
    ipc.emit('project-live-browser:clipboard-focus', event, false);
    contents.emit('before-input-event', {}, { key: 'v', control: true, meta: false, shift: false, alt: false });
    assert.equal(shortcuts.at(-1), false);
    assert.throws(() => handlers.get('project-live-browser:read-clipboard')(event));
    ipc.emit('project-live-browser:clipboard-focus', event, true);
    ipc.emit('project-live-browser:close', event, 1);
    assert.throws(() => handlers.get('project-live-browser:write-clipboard')(event, 'denied'));
    assert.equal(local, 'Druhý řádek');
    contents.emit('destroyed');
});

test('text, pixels and session cancellation go through the selected pipe, with credentials kept out of events', { timeout: 5000 }, async (t) => {
    const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\ptbk-test-${randomUUID()}` : join(tmpdir(), `ptbk-${randomUUID()}.sock`);
    const endpoint = { socketPath, token: 'test-secret' };
    const requests = [];
    const server = createServer((incoming, response) => {
        requests.push({ path: incoming.url, method: incoming.method, authorization: incoming.headers.authorization });
        response.writeHead(204).end();
    });
    const sockets = new WebSocketServer({ noServer: true });
    server.on('upgrade', (incoming, socket, head) => {
        requests.push({ path: incoming.url, origin: incoming.headers.origin, host: incoming.headers.host,
            protocol: incoming.headers['sec-websocket-protocol'], authorization: incoming.headers.authorization });
        sockets.handleUpgrade(incoming, socket, head, (client) => {
            client.on('message', (message) => {
                client.send(message.toString('utf8'));
                client.send(Uint8Array.of(1, 2, 3));
            });
        });
    });
    server.listen(socketPath);
    try { await once(server, 'listening'); } catch (error) {
        if (error.code === 'EPERM' || error.code === 'EACCES') { t.skip('private sockets are disabled in this environment'); return; }
        throw error;
    }
    t.after(() => { for (const socket of sockets.clients) socket.terminate(); sockets.close(); server.close(); });
    const delivered = [];
    const bus = new EventEmitter();
    const channel = openPipeChannel(endpoint, id, (event) => { delivered.push(event); bus.emit(event.type); });
    t.after(() => channel.close());
    await once(bus, 'open');
    const binary = new Promise((resolve) => bus.on('message', () => { if (delivered.length === 3) resolve(); }));
    channel.send('a'.repeat(4097));
    channel.send('{"type":"hello"}');
    await binary;
    assert.deepEqual(delivered, [{ type: 'open' }, { type: 'message', data: '{"type":"hello"}' },
        { type: 'message', data: Uint8Array.of(1, 2, 3) }]);
    await endPipeViewer(endpoint, id);
    assert.deepEqual(requests, [
        { path: `/api/v1/live-sessions/${id}/channel`, host: 'desktop.localhost', origin: 'https://desktop.localhost',
            protocol: 'ptbk-live', authorization: 'Bearer test-secret' },
        { path: `/api/v1/browser-sessions/${id}/end`, method: 'POST', authorization: 'Bearer test-secret' },
    ]);
});
