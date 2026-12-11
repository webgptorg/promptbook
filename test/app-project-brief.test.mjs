import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { EngineApi } from '../dist/app/api/engine-api.js';
import { ALL_PERMISSIONS, DESKTOP_OWNER, permissionsOfRole } from '../dist/app/web/access.js';
import { parseChatBook } from '../dist/chats/chat-book.js';
import { PtbkError } from '../dist/common/errors.js';
import { REPORT_REFERENCE } from '../dist/engine/report.js';
import { temporaryDirectory } from './helpers.mjs';

const at = '2026-12-10T18:14:32+01:00';
const brief = { at, text: '**Připraveno**\n\n- @Chatter a {Návrh projektu}\n\n| Hotovo | Další krok |\n| --- | --- |\n| Ano | Schválit |' };
const chatId = 'Probrat souhrn projektu';
const ordinaryId = 'Ordinary';

/** Reuse the same HTTP validation/dispatch and Book parser as a signed engine. */
async function fixture(t, browserLive) {
    const root = await temporaryDirectory(t, 'app project brief');
    let report = { state: 'missing' };
    const refreshed = [];
    const discussed = [];
    const chats = new Map();
    const addChat = (name, link, message) => {
        const book = parseChatBook(`CHAT ${name}\nCHAT MEMBER @User\nCHAT MEMBER @Chatter\n${link ? `LINK ${link}\n` : ''}\nCHAT MESSAGE @Chatter ${at}\n${message}\n`);
        const summary = { name, title: name, path: 'chat.book', members: book.members, status: 'open', links: book.links, messages: book.messages.length, unread: 0 };
        chats.set(name, { summary, messages: book.messages, linkPositions: book.linkPositions });
        return summary;
    };
    addChat(ordinaryId, undefined, 'Regular chat');
    let revision = 0;
    let wake;
    const touch = () => { revision++; wake?.(); };
    const agenda = {
        reportSnapshot: () => report,
        requestReport: async () => { refreshed.push(true); return { applied: true, outcome: 'queued' }; },
        discussReport: async ({ at: selected }) => {
            discussed.push(selected);
            if (selected !== at) throw new PtbkError('No such brief.', { kind: 'not-found' });
            addChat(chatId, REPORT_REFERENCE, brief.text);
            return { chat: chatId, outcome: 'started' };
        },
        chatList: async () => [...chats.values()].map(({ summary }) => summary),
        isReportDiscussion: (name) => chats.get(name)?.summary.links.includes(REPORT_REFERENCE) === true,
        chatGet: async (name) => chats.get(name),
        chatRetry: () => { throw new Error('an assistant must not reach this for a hidden thread'); },
        taskReadSnapshot: async () => ({ inventory: [], tasks: [], active: [] }),
        snapshot: () => ({ project: { name: 'Report fixture' }, agents: [{ name: 'Chatter', key: 'chatter', role: 'ordinary' }] }),
        get currentRevision() { return revision; },
        async waitForChange(since, ms) {
            if (since !== revision) return;
            await new Promise((resolve) => {
                const timer = setTimeout(() => { wake = undefined; resolve(); }, ms);
                wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
            });
        },
    };
    const api = new EngineApi({
        agenda, browserLive, projectRoot: root, stateDirectory: join(root, 'api'), engineId: () => undefined,
        hostname: () => 'engine.test', dashboardUrl: () => undefined, security: () => undefined, ui: () => ({}),
    });
    const access = {};
    const call = async (path, { method = 'GET', body, permissions = ALL_PERMISSIONS } = {}) => {
        const request = new Request(`https://engine.test/api/v1${path}`, {
            method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
        });
        const response = await api.handle(request, { ...DESKTOP_OWNER, permissions }, access);
        return { status: response.status, body: await response.json() };
    };
    return { api, call, refreshed, discussed, addChat, setReport: (value) => { report = value; }, touch };
}

test('App project brief reads only the stored Markdown and delegates both explicit actions', async (t) => {
    const { call, setReport, refreshed, discussed } = await fixture(t);
    const engine = await call('/engine');
    assert.equal(engine.status, 200);
    assert.ok(engine.body.capabilities.some(({ id, version }) => id === 'project-brief' && version === 1));
    assert.deepEqual(await call('/project-brief'), { status: 200, body: { brief: null, generating: false } });
    setReport({ brief, generating: true, requestedAt: at, recheck: { cause: 'not on the wire' } });
    assert.deepEqual(await call('/project-brief'), { status: 200, body: { brief, generating: true } });
    assert.deepEqual(refreshed, []);
    assert.deepEqual(await call('/project-brief/refresh', { method: 'POST' }), { status: 200, body: { accepted: true } });
    assert.equal(refreshed.length, 1);

    const discussion = (body) => call('/project-brief/discuss', { method: 'POST', body });
    assert.equal((await discussion({ at: 'invalid' })).body.code, 'validation-failed');
    assert.equal((await discussion({ at, text: 'not the saved brief' })).body.code, 'validation-failed');
    assert.deepEqual(discussed, [], 'invalid bodies cannot reach Chatter');
    setReport({ brief: { text: 'An updated brief', at: '2026-12-10T18:20:32+01:00' } });
    assert.deepEqual(await discussion({ at }), { status: 200, body: { chatId } });
    assert.deepEqual(discussed, [at], 'the exact shown timestamp, including its offset, reaches the engine');
    const entries = await call(`/chats/${encodeURIComponent(chatId)}/entries`);
    assert.equal(entries.status, 200);
    assert.equal(entries.body.items.find((entry) => entry.type === 'message').content, brief.text);
    assert.equal((await discussion({ at: '2026-12-10T17:14:32Z' })).body.code, 'not-found');
});

test('browser handoff events do not hint at another project member’s brief discussion', async (t) => {
    const browserTabs = [];
    const helpRequests = [];
    const { api, addChat, touch } = await fixture(t, { tabs: async () => browserTabs, requests: () => helpRequests });
    addChat(chatId, REPORT_REFERENCE, brief.text);
    const permissions = ['browser.watch', 'chats.read', 'runs.read', 'tasks.read'];
    const actor = { ...DESKTOP_OWNER, memberId: 'browser-watcher', sessionId: 'session', permissions };
    const access = {
        member: () => ({ status: 'active' }),
        permissionsOf: () => permissions,
        sessions: () => [{ id: actor.sessionId }],
    };
    const stop = new AbortController();
    const stream = api.eventStream(stop.signal, actor, access);
    t.after(async () => { stop.abort(); touch(); await stream.return(); });
    const next = stream.next();
    await new Promise((resolve) => setTimeout(resolve, 25));
    browserTabs.push({ id: 'hidden-tab', chatId }, { id: 'visible-tab', chatId: ordinaryId });
    helpRequests.push({ id: 'hidden-request', chatId });
    touch();
    assert.deepEqual((await next).value.event, { type: 'browser-tab.changed', tabId: 'visible-tab' });
});

test('App project brief and its discussions are private, including chat listings, reads, writes and streams', async (t) => {
    const { api, call, setReport, addChat, touch, refreshed, discussed } = await fixture(t);
    const permissions = permissionsOfRole('member');
    const post = { method: 'POST', permissions };
    setReport({ brief });
    assert.equal((await call('/project-brief', { permissions })).body.requiredPermission, 'settings.manage');
    assert.equal((await call('/project-brief/refresh', post)).status, 403);
    assert.equal((await call('/project-brief/discuss', { ...post, body: { at } })).status, 403);
    assert.equal((await call('/project-brief/discuss', {
        ...post, body: { at }, permissions: ['settings.manage', 'chats.read'],
    })).body.requiredPermission, 'chats.write');
    assert.deepEqual(refreshed, []);
    assert.deepEqual(discussed, []);

    addChat(chatId, REPORT_REFERENCE, brief.text);
    const path = `/chats/${encodeURIComponent(chatId)}`;
    for (const list of ['/chats', '/agents/chatter/chats']) {
        assert.deepEqual((await call(list, { permissions })).body.items.map((item) => item.id), [ordinaryId]);
        assert.ok((await call(list)).body.items.some((item) => item.id === chatId));
    }
    for (const resource of [path, `${path}/entries`, `${path}/messages/${encodeURIComponent(`${chatId}#1`)}/stream`]) {
        assert.equal((await call(resource, { permissions })).body.code, 'not-found');
    }
    assert.equal((await call(`${path}/retry`, post)).body.code, 'not-found');

    const stop = new AbortController();
    const stream = api.eventStream(stop.signal);
    t.after(async () => { stop.abort(); touch(); await stream.return(); });
    const next = stream.next();
    await new Promise((resolve) => setTimeout(resolve, 25));
    addChat('Another confidential discussion', REPORT_REFERENCE, brief.text);
    addChat('Another ordinary chat', undefined, 'Visible');
    touch();
    assert.deepEqual((await next).value.event, { type: 'chat.changed', chatId: 'Another ordinary chat' });
});

test('App project brief streams stop exposing a discussion when a connected account loses permission', async (t) => {
    const { api, addChat, touch } = await fixture(t);
    addChat(chatId, REPORT_REFERENCE, brief.text);
    let canManage = true;
    const actor = { ...DESKTOP_OWNER, memberId: 'manager', sessionId: 'session' };
    const access = {
        member: () => ({ status: 'active' }),
        permissionsOf: () => canManage ? ALL_PERMISSIONS : permissionsOfRole('member'),
        sessions: () => [{ id: actor.sessionId }],
    };
    const stop = new AbortController();
    const events = api.eventStream(stop.signal, actor, access);
    const reply = api.replyStream(chatId, 1, 0, stop.signal, () => canManage);
    t.after(async () => { stop.abort(); touch(); await events.return(); await reply.return(); });
    const next = events.next();
    assert.equal((await reply.next()).value.event.type, 'delta');
    await new Promise((resolve) => setTimeout(resolve, 25));
    canManage = false;
    addChat('Later ordinary chat', undefined, 'Visible');
    touch();
    assert.deepEqual((await next).value.event, { type: 'chat.changed', chatId: 'Later ordinary chat' });
    assert.equal((await reply.next()).done, true, 'no more text or completion after permission is lost');
});
