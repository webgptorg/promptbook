import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { BrowserLive } from '../dist/app/web/browser-live.js';
import { BROWSER_HANDOFF_ROUTES } from '../dist/vendor/browser-handoff.js';
import { api } from '../dist/vendor/app-platform.js';
import { PtbkError } from '../dist/common/errors.js';

const origin = 'https://form.test';
const at = new Date().toISOString();
const owner = { role: 'owner', memberId: 'owner', sessionId: 'owner-1', permissions: ['chats.read', 'tasks.read', 'runs.read', 'browser.watch', 'browser.control'], stepUpFresh: true };
const work = { agentId: 'agent', chatId: 'Source chat', taskId: 'task', runId: 'occurrence', origin };

function fixture(restrictedChat) {
    const request = { ...work, id: 'help-1', tabId: 'tab', reason: 'confirmation', message: 'Please review the unsent form.', status: 'pending', resolution: null, createdAt: at, updatedAt: at };
    const history = [];
    const snapshot = { origin, loader: 'same-document', width: 640, height: 480, jpeg: Buffer.from([255, 216, 255, 217]) };
    const session = {
        authorized: (grant) => grant === 'private', remoteAttached: () => {}, over: false, remoteResize: async () => {},
        remoteFrame: async (_, allowed) => allowed(origin) ? snapshot : {},
        remoteClipboard: async (_, shown, action, text, current) => {
            if (shown.loader !== snapshot.loader || !current()) return { status: 'blocked' };
            return action === 'copy' ? { status: 'ok', text: 'žluťoučký\nřádek' } : { status: text === 'řádek' ? 'ok' : 'unavailable' };
        },
        remoteInput: async (_, shown, _method, _params, current) => {
            if (shown.loader !== snapshot.loader || !current()) return false;
            history.push(['input']);
            return true;
        },
    };
    const live = new BrowserLive({
        tabs: async () => [{ ...work, id: 'tab', browser: 'Project', openedAt: at, agentState: 'working', helpRequestId: request.status === 'resolved' ? null : request.id }],
        requests: () => [request],
        take: async (_, expected) => {
            if (expected && expected !== request.id) throw new PtbkError('This browser help request is no longer current.', { kind: 'conflict' });
            request.status = 'in-progress';
            history.push(['take', expected]);
            return { id: request.id, requestId: request.id, session, grant: 'private', origin };
        },
        finish: async (_, outcome) => {
            history.push(['finish', outcome]);
            request.status = 'resolved';
            request.resolution = { outcome, at, origin, by: null };
            return true;
        },
        detach: (_, preserveRemoteGrant) => history.push([preserveRemoteGrant ? 'detach-with-reconnect' : 'detach']),
        dismiss: async () => { request.status = 'resolved'; request.resolution = { outcome: 'dismissed', at, origin, by: null }; },
        snapshot: async (_, allowed) => allowed(origin) ? snapshot : {},
        changed: () => {},
    }, (site) => site === origin, restrictedChat);
    const call = (name, actor = owner, params = {}, query = {}) => live.route(name, actor, params, query, new AbortController().signal);
    return { history, call, live };
}

test('App exposes only tabs of visible work and only the owner can take over, without Wallet permission', async (t) => {
    const { call, history, live } = fixture();
    t.after(() => live.close());
    assert.equal((await call('listBrowserTabs', owner, {}, { chatId: work.chatId })).data.items[0].id, 'tab');
    assert.deepEqual((await call('listBrowserTabs', owner, {}, { chatId: 'Unrelated chat' })).data.items, []);
    const limited = { ...owner, permissions: ['browser.watch', 'browser.control', 'tasks.read'] };
    assert.deepEqual((await call('listBrowserTabs', limited)).data.items, []);
    assert.equal((await call('getBrowserHelpRequest', limited, { requestId: 'help-1' })).problem.code, 'not-found');
    assert.equal((await call('controlBrowserTab', { ...owner, role: 'admin' }, { tabId: 'tab' })).problem.code, 'forbidden');
    assert.equal((await call('controlBrowserTab', { ...owner, stepUpFresh: false }, { tabId: 'tab' })).problem.code, 'step-up-required');
    assert.equal((await call('controlBrowserTab', owner, { tabId: 'tab' }, { expectedRequestId: 'stale' })).problem.code, 'browser-help-resolved');
    assert.deepEqual(history, []);
    const opened = await call('controlBrowserTab', owner, { tabId: 'tab' }, { expectedRequestId: 'help-1' });
    assert.equal(opened.kind, 'ok');
    assert.equal(api.BrowserSession.safeParse(opened.data).success, true);
    assert.equal(opened.data.mode, 'controlling');
    assert.equal(JSON.stringify(opened.data).includes('private'), false);
    const otherOwner = { ...owner, sessionId: 'owner-2' };
    assert.equal((await call('getBrowserSession', otherOwner, { sessionId: opened.data.id })).problem.code, 'not-found');
    assert.equal((await call('controlBrowserTab', otherOwner, { tabId: 'tab' })).problem.code, 'browser-tab-controlled');
    assert.equal((await call('handBackBrowserTab', owner, { sessionId: opened.data.id })).data.mode, 'watching');
    assert.deepEqual(history, [['take', 'help-1'], ['finish', 'handed-back']]);
    assert.equal((await call('getBrowserHelpRequest', owner, { requestId: 'help-1' })).data.resolution.outcome, 'handed-back');
});

test('browser resources and sessions derived from a report discussion keep its visibility', async (t) => {
    const { call, live } = fixture((chatId) => chatId === work.chatId);
    t.after(() => live.close());
    const manager = { ...owner, permissions: [...owner.permissions, 'settings.manage'] };
    assert.deepEqual((await call('listBrowserTabs', owner)).data.items, []);
    assert.deepEqual((await call('listBrowserHelpRequests', owner)).data.items, []);
    assert.equal((await call('getBrowserHelpRequest', owner, { requestId: 'help-1' })).problem.code, 'not-found');
    assert.equal((await call('watchBrowserTab', owner, { tabId: 'tab' })).problem.code, 'not-found');
    const session = await call('watchBrowserTab', manager, { tabId: 'tab' });
    assert.equal(session.kind, 'ok');
    assert.equal((await call('getBrowserSession', owner, { sessionId: session.data.id })).problem.code, 'not-found');
    const client = viewer(live, session.data.id, () => owner);
    t.after(() => client.socket.destroy());
    await client.wait((chunk) => chunk.toString().startsWith('HTTP/1.1 404'));
});

/** A real server-side WebSocket on a memory stream, avoiding a listening socket in the unit test. */
function viewer(live, id, authenticate) {
    const output = [];
    const socket = new Duplex({ read() {}, write(data, _encoding, done) { output.push(Buffer.from(data)); done(); } });
    live.upgrade(id, { headers: { 'sec-websocket-key': randomBytes(16).toString('base64'), 'sec-websocket-protocol': api.LIVE_CHANNEL_SUBPROTOCOL, 'sec-websocket-version': '13' } }, socket, authenticate);
    const send = (message) => {
        const bytes = Buffer.from(JSON.stringify(message));
        assert.ok(bytes.length < 126);
        const mask = Buffer.from([5, 6, 7, 8]);
        socket.push(Buffer.concat([Buffer.from([0x81, 0x80 | bytes.length]), mask, bytes.map((byte, i) => byte ^ mask[i % 4])]));
    };
    const wait = async (predicate) => {
        for (let i = 0; i < 80; i++) {
            const result = output.find(predicate);
            if (result) return result;
            await delay(10);
        }
        assert.fail('The expected live channel message was not emitted');
    };
    return { socket, send, wait };
}

test('App WebSocket refuses unacknowledged input and detaches on a dropped connection', async (t) => {
    const { call, history, live } = fixture();
    t.after(() => live.close());
    const controlling = (await call('controlBrowserTab', owner, { tabId: 'tab' }, { expectedRequestId: 'help-1' })).data;
    const client = viewer(live, controlling.id, () => owner);
    t.after(() => client.socket.destroy());
    await client.wait((chunk) => chunk.toString().startsWith('HTTP/1.1 101'));
    client.send({ type: 'hello', versions: [2, 1] });
    client.send({ type: 'view', width: 640, height: 480, visible: true });
    await client.wait((chunk) => chunk[0] === 0x82);
    const event = { type: 'input', frame: 1, event: { kind: 'key', action: 'down', key: 'a', shift: false } };
    client.send(event);
    await client.wait((chunk) => chunk.toString().includes('input-refused'));
    assert.deepEqual(history, [['take', 'help-1']]);
    client.send({ type: 'frame-ack', seq: 1 });
    client.send(event);
    for (let i = 0; i < 30 && history.length < 2; i++) await delay(10);
    assert.deepEqual(history, [['take', 'help-1'], ['input']]);
    client.socket.destroy();
    for (let i = 0; i < 30 && history.length < 3; i++) await delay(10);
    assert.deepEqual(history, [['take', 'help-1'], ['input'], ['detach-with-reconnect']]);
    assert.equal((await call('getBrowserHelpRequest', owner, { requestId: 'help-1' })).data.status, 'in-progress');
    const reloaded = viewer(live, controlling.id, () => owner);
    t.after(() => reloaded.socket.destroy());
    await reloaded.wait((chunk) => chunk.toString().startsWith('HTTP/1.1 101'));
    reloaded.send({ type: 'hello', versions: [2, 1] });
    await reloaded.wait((chunk) => chunk.toString().includes('"mode":"controlling"'));
});

test('v3 clipboard is available only to the controlling, attached viewer on an acknowledged frame', async (t) => {
    const { call, live } = fixture();
    t.after(() => live.close());
    const controlling = (await call('controlBrowserTab', owner, { tabId: 'tab' }, { expectedRequestId: 'help-1' })).data;
    const client = viewer(live, controlling.id, () => owner);
    t.after(() => client.socket.destroy());
    client.send({ type: 'hello', versions: [3, 2, 1] });
    client.send({ type: 'view', width: 640, height: 480, visible: true });
    await client.wait(chunk => chunk[0] === 0x82);
    client.send({ type: 'clipboard', action: 'copy', frame: 1, id: 1 });
    await client.wait(chunk => chunk.toString().includes('"id":1,"status":"blocked"'));
    client.send({ type: 'frame-ack', seq: 1 });
    client.send({ type: 'clipboard', action: 'paste', frame: 1, id: 2, text: 'řádek' });
    await client.wait(chunk => chunk.toString().includes('"id":2,"status":"ok"'));
    client.send({ type: 'clipboard', action: 'copy', frame: 1, id: 3 });
    await client.wait(chunk => chunk.toString().includes('"id":3,"status":"ok"'));
    await call('handBackBrowserTab', owner, { sessionId: controlling.id });
    client.send({ type: 'clipboard', action: 'copy', frame: 1, id: 4 });
    await client.wait(chunk => chunk.toString().includes('"id":4,"status":"blocked"'));
});

test('viewer never passing its attach window detaches without a positive handoff, explicit give up is distinct', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
    const { history, call, live } = fixture();
    t.after(() => live.close());
    const opened = (await call('controlBrowserTab', owner, { tabId: 'tab' }, { expectedRequestId: 'help-1' })).data;
    t.mock.timers.tick(api.LIVE_SESSION_ATTACH_MS + 500);
    assert.equal((await call('getBrowserSession', owner, { sessionId: opened.id })).data.endReason, 'not-attached');
    assert.deepEqual(history, [['take', 'help-1'], ['detach']]);
    const fresh = (await call('controlBrowserTab', owner, { tabId: 'tab' }, { expectedRequestId: 'help-1' })).data;
    assert.notEqual(fresh.id, opened.id);
    assert.equal((await call('endBrowserSession', owner, { sessionId: fresh.id })).data.status, 'ended');
    assert.deepEqual(history, [['take', 'help-1'], ['detach'], ['take', 'help-1'], ['finish', 'ended']]);
});

test('the vendored route validates a conditional takeover and accepts the old no-query form', () => {
    const control = BROWSER_HANDOFF_ROUTES.find(({ id }) => id === 'controlBrowserTab');
    assert.deepEqual(control.query.safeParse({}).data, {});
    assert.deepEqual(control.query.safeParse({ expectedRequestId: 'help_123' }).data, { expectedRequestId: 'help_123' });
    assert.equal(control.query.safeParse({ expectedRequestId: 'https://bad.test' }).success, false);
    assert.equal(control.query.safeParse({ grant: 'anything' }).success, false);
});
