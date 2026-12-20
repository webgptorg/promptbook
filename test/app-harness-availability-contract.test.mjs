import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api } from '../dist/vendor/app-platform.js';
import { HARNESS_AVAILABILITY_RESPONSES } from '../dist/vendor/harness-availability.js';

const at = '2026-12-19T06:21:00Z';
const availability = { kind: 'quota', recheckAt: at, toolName: 'OpenAI Codex' };
const activity = { id: 'check-codex', label: 'Check OpenAI Codex', status: 'done', detail: 'Verification deferred', availability };
const onboarding = { status: 'working', deferred: false, canDefer: false, progress: null, prompt: null, activity: [activity] };
const tool = { id: 'codex', name: 'OpenAI Codex', version: '1.2.3', auth: { method: 'account', account: null }, signInMethods: ['account'],
    checkedAt: at, checking: false, status: 'error', problem: { code: 'quota-exceeded', message: 'Usage limit reached.' }, availability };
const signIn = { id: 'login-one', aiToolId: 'codex', method: 'account', activity: [activity], expiresAt: at, status: 'working', prompt: null, tool };
const chat = { id: 'Chatter', title: 'Help', createdAt: at, updatedAt: at, messageCount: 1, lastMessageAt: at, preview: 'Hello', unread: 0,
    status: 'open', members: [], questions: [], working: [], tasks: [], recheck: { cause: 'Usage limit reached.', nextAt: at, rounds: 1, aiToolId: null, availability } };

/** An existing response with only the newly optional property omitted, recursively. */
function withoutAvailability(value) {
    if (Array.isArray(value)) return value.map(withoutAvailability);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'availability').map(([key, item]) => [key, withoutAvailability(item)]));
}

/** The unmodified base snapshot reader, before the optional property was added. */
function baseResponse(id) {
    return Object.values(api.ENGINE_API_ROUTES[id].responses)[0];
}

const examples = {
    getOnboarding: onboarding, answerOnboarding: onboarding, deferOnboarding: onboarding,
    listAiTools: { items: [tool] }, getAiTool: tool, checkAiTool: tool,
    startAiToolSignIn: signIn, getAiToolSignIn: signIn, answerAiToolSignIn: signIn, signOutAiTool: tool,
    listChats: { items: [chat], nextCursor: null }, listAgentChats: { items: [chat], nextCursor: null },
    createChat: chat, getChat: chat, markChatRead: chat, markChatSeen: chat, retryChatReply: chat,
};

test('temporary harness availability is additive in every affected strict engine response', () => {
    for (const [id, body] of Object.entries(examples)) {
        const focused = HARNESS_AVAILABILITY_RESPONSES[id];
        const legacy = baseResponse(id);
        assert.equal(focused.kind, 'json', id);
        assert.equal(legacy.kind, 'json', id);
        // Catch collateral changes to a pinned response when the focused bundle is regenerated from App.
        assert.deepEqual(withoutAvailability(focused.schema.toJSONSchema()), withoutAvailability(legacy.schema.toJSONSchema()), id);
        assert.deepEqual(focused.schema.parse(body), body, id);
        assert.deepEqual(focused.schema.parse(withoutAvailability(body)), withoutAvailability(body), id);
        assert.deepEqual(withoutAvailability(legacy.read.parse(body)), withoutAvailability(body), id);
    }
    assert.equal(HARNESS_AVAILABILITY_RESPONSES.cancelAiToolSignIn.kind, 'empty');
    assert.equal(HARNESS_AVAILABILITY_RESPONSES.listChatEntries, undefined, 'separate browser-handoff response is not replaced');
});

test('temporary harness availability does not accept invented states, invalid reset times, or credential fields', () => {
    const schema = HARNESS_AVAILABILITY_RESPONSES.getAiTool.schema;
    for (const kind of ['quota', 'temporary', 'budget']) assert.equal(schema.safeParse({ ...tool, availability: { kind } }).success, true);
    for (const malformed of [{ kind: 'unknown' }, { kind: 'quota', recheckAt: 'tomorrow' }, { kind: 'quota', apiKey: 'secret' }]) {
        assert.equal(schema.safeParse({ ...tool, availability: malformed }).success, false);
    }
    assert.equal(schema.safeParse({ ...tool, extra: true }).success, false, 'strict response remains strict');
});

test('Engine API transports availability in onboarding, AI-tool and chat responses without bypassing permissions', async t => {
    const { join } = await import('node:path');
    const { EngineApi } = await import('../dist/app/api/engine-api.js');
    const { temporaryDirectory } = await import('./helpers.mjs');
    const root = await temporaryDirectory(t, 'app harness availability');
    const setup = { projectRoot: root, stateDirectory: join(root, 'api'), engineId: () => undefined, hostname: () => 'engine.test',
        dashboardUrl: () => undefined, security: () => undefined, ui: () => ({}) };
    const actor = { memberId: 'owner', sessionId: 'session', role: 'owner', permissions: ['settings.manage', 'ai-tools.read', 'chats.read'], stepUpFresh: true };
    const access = { recordAudit: async () => {}, passkeys: memberId => memberId === 'owner' ? [{ id: 'key' }] : [] };
    const setupOwners = [];
    const call = (engine, path, permissions = actor.permissions) => engine.handle(new Request('https://engine.test/api/v1' + path), { ...actor, permissions }, access);
    const setupEngine = new EngineApi({ ...setup, onboarding: { state: () => onboarding, noteBrowserSetup: async memberId => { setupOwners.push(memberId); } }, aiTools: { list: async () => ({ kind: 'ok', data: { items: [tool] } }) } });
    const setupResponse = await call(setupEngine, '/onboarding');
    assert.equal(setupResponse.status, 200);
    assert.deepEqual((await setupResponse.json()).activity[0].availability, availability);
    assert.deepEqual(setupOwners, ['owner'], 'authenticated wizard read keeps the new owner setup milestone');
    const toolsResponse = await call(setupEngine, '/ai-tools');
    assert.equal(toolsResponse.status, 200);
    assert.deepEqual((await toolsResponse.json()).items[0].availability, availability);
    assert.equal((await call(setupEngine, '/onboarding', [])).status, 403);
    assert.deepEqual(setupOwners, ['owner'], 'denied reads cannot record the wizard milestone');
    assert.equal((await call(setupEngine, '/ai-tools', [])).status, 403);

    const summary = { name: 'Chatter', title: 'Help', path: 'chat.book', messages: 1, unread: 0, status: 'open', members: ['@User', '@Chatter'] };
    const detail = { summary, messages: [], recheck: { chat: summary.name, ...chat.recheck } };
    const agenda = { chatList: async () => [summary], chatGet: async () => detail, chatActivitySnapshot: async () => new Map([[summary.name, detail]]) };
    const chatEngine = new EngineApi({ ...setup, agenda });
    const one = await call(chatEngine, '/chats/Chatter');
    assert.equal(one.status, 200);
    assert.deepEqual((await one.json()).recheck.availability, availability);
    const list = await call(chatEngine, '/chats');
    assert.equal(list.status, 200);
    assert.deepEqual((await list.json()).items[0].recheck.availability, availability);
    assert.equal((await call(chatEngine, '/chats/Chatter', [])).status, 403);
});
