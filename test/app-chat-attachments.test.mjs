import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { EngineApi } from '../dist/app/api/engine-api.js';
import { ALL_PERMISSIONS } from '../dist/app/web/access.js';
import { appendUserMessage, chatDetail } from '../dist/chats/service.js';
import { ChatStore, summarize } from '../dist/chats/store.js';
import { REPORT_REFERENCE } from '../dist/engine/report.js';
import { committed, drive, git, initRepository, initializedProject, temporaryDirectory } from './helpers.mjs';
import { renderChatAttachmentContext, taskChatContext } from '../dist/chats/attachment-context.js';
import { voiceContext } from '../dist/chats/conversation.js';
import { AgentCatalog, resolveEffectiveAgent } from '../dist/project/agents.js';
import { harnessPlugin } from '../dist/harness/registry.js';
import { LocalChats } from '../dist/chats/local.js';
import { projectAt } from '../dist/project/workspace.js';
import { loadSettings } from '../dist/project/config.js';

const owner = { memberId: 'owner', permissions: ALL_PERMISSIONS };
const other = { memberId: 'other', permissions: ['chats.read', 'files.read', 'chats.write', 'files.write'] };
const reader = { memberId: 'reader', permissions: ['chats.read', 'files.read'] };
const route = (id, suffix) => `/chats/${encodeURIComponent(id)}${suffix}`;

/** Real HTTP schemas and chat Book/Git writes, without starting an unrelated harness. */
async function fixture(t, projectRoot) {
    const root = projectRoot ?? await temporaryDirectory(t, 'ptbk app attachments');
    const stateDirectory = projectRoot ? join(root, '.ptbk', 'test-api') : join(root, 'api');
    if (!projectRoot) await initRepository(root);
    const store = new ChatStore({ root, runtime: { state: projectRoot ? join(root, '.ptbk', 'test-chat-state') : join(root, 'runtime') } }, {
        timeZone: 'UTC',
        persistence: { commit: async (paths, subject) => {
            const names = paths.map((path) => relative(root, path));
            await git(root, ['add', '--', ...names]);
            await git(root, ['commit', '--quiet', '-m', subject, '--', ...names]);
            return (await git(root, ['rev-parse', 'HEAD'])).trim();
        } },
    });
    const createChat = async (label, links) => (await store.create({ name: label, members: ['@User', '@Chatter'], status: 'open', links })).chat.name;
    const first = await createChat('First');
    const second = await createChat('Second');
    const agenda = {
        snapshot: () => ({ project: { name: 'Test' }, agents: [{ name: 'Chatter', key: 'chatter', role: 'ordinary' }] }),
        chatList: async () => (await store.list()).map(({ chat, relativePath }) => summarize(chat, relativePath, 0)),
        chatGet: (name) => chatDetail(store, name),
        chatSend: async (name, text, options) => (await appendUserMessage(store, { readActiveRecords: async () => [], readParked: async () => [] }, name, text, options)).written,
    };
    const handoff = { id: 'help-one', chatId: first, taskId: 'task', runId: 'run', createdAt: '2026-01-01T00:00:00Z' };
    const browserLive = { requests: () => [handoff] };
    const endpoint = (projectRoot = root) => {
        const api = new EngineApi({ agenda, browserLive, hasBrowser: () => true, projectRoot, stateDirectory, engineId: () => undefined, hostname: () => 'engine.test', dashboardUrl: () => undefined, security: () => undefined, ui: () => ({}) });
        return (path, init = {}, actor = owner) => api.handle(new Request(`https://engine.test/api/v1${path}`, init), actor, {});
    };
    return { root, stateDirectory, first, second, call: endpoint(), endpoint, store, handoff, createChat };
}

/** A multipart upload exactly as the App sends it. */
function upload(call, name, bytes, type = 'application/octet-stream', actor = owner) {
    const data = new FormData();
    data.set('name', name);
    data.set('purpose', 'attachment');
    data.set('file', new Blob([bytes], { type }), name);
    return call('/files', { method: 'POST', body: data }, actor);
}

/** Sends either text or a files-only message. */
function send(call, chatId, body, actor = owner) {
    return call(route(chatId, '/messages'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, actor);
}

test('App uploads exact bytes through the Console chat path and preserves attachment-only history and retry identity', async (t) => {
    const { call, endpoint, root, first, second, store, handoff } = await fixture(t);
    const { capabilities } = await (await call('/engine')).json();
    assert.ok(capabilities.some((capability) => capability.id === 'chat-attachments' && capability.version === 1));
    assert.ok(capabilities.some((capability) => capability.id === 'browser-tab' && capability.version === 1));
    assert.ok(!capabilities.some((capability) => capability.id === 'files'), 'does not enable the separate Files feature');
    assert.equal((await call('/files')).status, 404);
    assert.equal((await call('/files/upload-policy?purpose=attachment')).status, 200);
    assert.equal((await call('/files/upload-policy?purpose=knowledge')).status, 415);
    assert.equal((await upload(call, 'anything.bin', 'x', undefined, reader)).status, 403);
    assert.equal((await call('/files', { method: 'POST', headers: { 'content-length': String(26 * 1024 * 1024) } })).status, 413);

    const data = Uint8Array.of(0, 7, 42, 255);
    const imageResponse = await upload(call, 'Screenshot.png', data, 'image/png');
    const binaryResponse = await upload(call, '.gitignore', '*\n');
    assert.equal(imageResponse.status, 201);
    assert.equal(binaryResponse.status, 201);
    const image = await imageResponse.json();
    const file = await binaryResponse.json();
    assert.equal(image.chatId, null);
    assert.equal((await call(`/files/${image.id}`, {}, other)).status, 404);
    assert.equal((await call(`/files/${image.id}/content`, {}, other)).status, 404);
    assert.equal((await call(`/files/${image.id}`, { method: 'DELETE' }, other)).status, 404);
    assert.equal((await send(call, first, { content: '', fileIds: [image.id] }, other)).status, 404);
    assert.equal((await send(call, first, { content: '', fileIds: [image.id] }, { ...owner, permissions: ['chats.write'] })).status, 403);
    assert.equal((await send(call, first, { content: '', fileIds: [image.id, image.id] })).status, 400);
    assert.equal((await send(call, first, { content: '', fileIds: [] })).status, 400);

    const body = { content: '', fileIds: [image.id, file.id], requestKey: 'files-once' };
    const accepted = await Promise.all([send(call, first, body), send(call, first, body)]);
    assert.deepEqual(accepted.map((response) => response.status), [202, 202]);
    const [{ message }, replay] = await Promise.all(accepted.map((response) => response.json()));
    assert.deepEqual(replay.message, message);
    assert.equal(message.content, '');
    assert.deepEqual(message.attachments, [{ id: image.id, name: 'Screenshot.png' }, { id: file.id, name: '.gitignore' }]);
    assert.equal((await store.find(first)).chat.messages.length, 1);
    assert.equal((await send(call, first, { ...body, fileIds: [file.id, image.id] })).status, 409);
    assert.equal((await send(call, second, { content: '', fileIds: [image.id] })).status, 404);
    assert.equal((await send(call, first, { content: '', fileIds: [image.id] }, other)).status, 404);

    const committed = await git(root, ['ls-tree', '-r', '--name-only', 'HEAD']);
    const imagePath = committed.split('\n').find((path) => path.endsWith('/image-1.png'));
    const protectedPath = committed.split('\n').find((path) => path.endsWith('/attachment.gitignore'));
    assert.ok(imagePath && protectedPath, committed);
    assert.deepEqual(new Uint8Array(await readFile(join(root, imagePath))), data);
    assert.match((await store.find(first)).chat.messages[0].text, /!\[Image 1\]\(.+\/image-1\.png\)/);
    assert.equal(await readFile(join(root, protectedPath), 'utf8'), '*\n');
    const reopened = endpoint();
    const history = await reopened(route(first, '/entries'));
    assert.equal(history.status, 200);
    const { items } = await history.json();
    assert.deepEqual(items.find((entry) => entry.type === 'message'), message);
    assert.deepEqual(items.find((entry) => entry.type === 'browser-help'), { type: 'browser-help', id: `browser-help-${handoff.id}`, chatId: first, createdAt: handoff.createdAt, requestId: handoff.id });
    assert.deepEqual((await (await reopened(route(first, '/entries'), {}, reader)).json()).items[0], message);
    assert.deepEqual((await (await send(reopened, first, body)).json()).message, message);
    assert.equal((await reopened(`/files/${file.id}`, { method: 'DELETE' })).status, 403);
    assert.equal((await (await reopened(`/files/${file.id}`, {}, reader)).json()).chatId, first);
    const download = await reopened(`/files/${image.id}/content`, {}, reader);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-disposition'), 'attachment');
    assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(new Uint8Array(await download.arrayBuffer()), data);

    const next = await send(reopened, first, { content: 'Please keep this text.\r\n', fileIds: [image.id] });
    assert.equal(next.status, 202);
    assert.equal((await next.json()).message.content, 'Please keep this text.\n');
    assert.equal((await send(reopened, first, { content: 'Plain text still works' })).status, 202);
    assert.equal((await reopened(`/files/${image.id}/content?version=missing`)).status, 404);
    await writeFile(join(root, imagePath), Uint8Array.of(0, 7, 42, 254));
    assert.equal((await reopened(`/files/${image.id}/content`)).status, 404, 'never serves bytes replaced under the same name');
    assert.equal((await send(reopened, first, { content: '', fileIds: [image.id] })).status, 404);
});

test('materialized App attachments are resolved in model context, including attachment-only messages and older files', async (t) => {
    const { call, root, first, second, store } = await fixture(t);
    const secret = 'ATTACHMENT_FIXTURE_OTHER';
    const uploaded = await (await upload(call, 'context with spaces.md', '# Projekt\nPříloha: 12345', 'text/markdown')).json();
    const image = await (await upload(call, 'Screenshot.png', Uint8Array.of(0, 7, 42, 255), 'image/png')).json();
    const long = await (await upload(call, 'large.txt', 'x'.repeat(30_000) + 'END_OF_BIG_FILE', 'text/plain')).json();
    const other = await (await upload(call, 'other.md', secret)).json();
    assert.equal((await send(call, first, { content: '', fileIds: [uploaded.id, image.id] })).status, 202);
    assert.equal((await send(call, first, { content: 'Use the previous file too.', fileIds: [long.id] })).status, 202);
    assert.equal((await send(call, second, { content: '', fileIds: [other.id] })).status, 202);
    const stored = await store.find(first);
    const section = await renderChatAttachmentContext(root, [stored]);
    assert.match(section, /chats\/_assets\/.+\/1\/context with spaces\.md/);
    assert.match(section, /Příloha: 12345/);
    assert.match(section, /image-1\.png.+inspect this file/);
    assert.match(section, /large\.txt.+UTF-8 excerpt/);
    assert.doesNotMatch(section, /END_OF_BIG_FILE/);
    assert.doesNotMatch(section, new RegExp(secret));
    assert.equal(stored.chat.messages.length, 2);
    assert.doesNotMatch(stored.chat.messages[0].text, /Příloha: 12345/, 'the stored message still contains only its original link');
    assert.equal(await renderChatAttachmentContext(root, []), '');
    const firstAttempt = await taskChatContext(root, store, first, []);
    assert.deepEqual(firstAttempt.conversations, [], 'source chat does not become an amendment');
    assert.match(firstAttempt.chatAttachments, /Příloha: 12345/);
    assert.doesNotMatch(firstAttempt.chatAttachments, new RegExp(secret));
    const resumed = await taskChatContext(root, store, first, [first]);
    assert.equal(resumed.conversations.length, 1);
    assert.equal(resumed.chatAttachments, firstAttempt.chatAttachments, 'an origin and answer chat are not duplicated');
    assert.equal((await taskChatContext(root, store, undefined, [])).chatAttachments, '');

    // Source links are already local, so starting a voice context with the same stored chat needs no bridge.
    await mkdir(join(root, 'agents'), { recursive: true });
    await writeFile(join(root, 'agents', 'chatter.book'), 'AGENT Chatter\nRULE Answer.\n');
    const project = projectAt(root);
    const catalog = await AgentCatalog.load(root);
    const agent = await resolveEffectiveAgent(catalog, '@Chatter');
    const voice = await voiceContext({ project, catalog, settings: await loadSettings(project), env: process.env }, stored, agent, { id: 'openai-codex', mcp: false });
    assert.match(voice.instructions, /Příloha: 12345/);
});

test('attachment context never follows forged links, redirected files, or files from a different message', { skip: process.platform === 'win32' }, async (t) => {
    const { call, root, first, second, store } = await fixture(t);
    const original = await (await upload(call, 'redirect.txt', 'legitimate')).json();
    const missing = await (await upload(call, 'missing.txt', 'missing')).json();
    const otherFile = await (await upload(call, 'other.txt', 'UNRELATED_SECRET')).json();
    assert.equal((await send(call, first, { content: '', fileIds: [original.id, missing.id] })).status, 202);
    assert.equal((await send(call, second, { content: '', fileIds: [otherFile.id] })).status, 202);
    const firstStored = await store.find(first);
    const secondStored = await store.find(second);
    const originalDir = join(root, 'chats', '_assets', basename(firstStored.path).replace(/\.book$/, ''), '1');
    const otherPath = join(root, 'chats', '_assets', basename(secondStored.path).replace(/\.book$/, ''), '1', 'other.txt');
    const outside = await temporaryDirectory(t, 'outside context');
    await writeFile(join(outside, 'secret.txt'), 'OUTSIDE_SECRET');
    await rm(join(originalDir, 'redirect.txt'));
    await symlink(join(outside, 'secret.txt'), join(originalDir, 'redirect.txt'), 'file');
    await rm(join(originalDir, 'missing.txt'));
    await store.append(first, { sender: '@User', text: `[unrelated](<${relative(dirname(firstStored.path), otherPath).replaceAll('\\', '/')}>)
[old file](<${relative(dirname(firstStored.path), join(originalDir, 'redirect.txt')).replaceAll('\\', '/')}>)
[external](https://example.test/secret)` });
    const section = await renderChatAttachmentContext(root, [await store.find(first)]);
    assert.match(section, /redirect\.txt.+unavailable/);
    assert.match(section, /missing\.txt.+unavailable/);
    assert.doesNotMatch(section, /OUTSIDE_SECRET|UNRELATED_SECRET|other\.txt|example\.test/);
});

test('a read-only harness without MCP receives text from an actual App upload', async (t) => {
    const { project, env, log } = await initializedProject(t);
    const { call, first } = await fixture(t, project);
    const file = await (await upload(call, 'notes.md', 'ATTACHMENT_FIXTURE_NONMCP', 'text/markdown')).json();
    assert.equal((await send(call, first, { content: '', fileIds: [file.id] })).status, 202);
    const workspace = projectAt(project);
    // Simulate an adapter with no MCP support; the model must still receive the uploaded text in its ordinary prompt.
    const plugin = harnessPlugin('openai-codex');
    const original = plugin.capabilities;
    plugin.capabilities = { ...original, mcp: false };
    t.after(() => { plugin.capabilities = original; });
    const local = await LocalChats.open(workspace, await loadSettings(workspace), env);
    assert.equal(await local.reply(first), undefined);
    await local.flush();
    const turns = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.ok(turns.some(turn => turn.chat && turn.attachmentMarkers.includes('ATTACHMENT_FIXTURE_NONMCP')));
});

test('App attachment contents reach a real read-only chat turn and the first execution of a delegated task', async (t) => {
    const { project, env, log } = await initializedProject(t, { check: 'process.exit(0);\n' });
    const { call, first, second } = await fixture(t, project);
    const file = await (await upload(call, 'context with spaces.md', '# Context\nATTACHMENT_FIXTURE_CONTEXT — Příloha', 'text/markdown')).json();
    const unrelated = await (await upload(call, 'private.md', 'ATTACHMENT_FIXTURE_UNRELATED', 'text/markdown')).json();
    assert.equal((await send(call, second, { content: '', fileIds: [unrelated.id] })).status, 202);
    assert.equal((await send(call, first, { content: '', fileIds: [file.id] })).status, 202);
    const workspace = projectAt(project);
    const local = await LocalChats.open(workspace, await loadSettings(workspace), env);
    assert.equal(await local.reply(first), undefined);
    await local.flush();
    const turns = async () => (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.ok((await turns()).some(turn => turn.chat && turn.attachmentMarkers.includes('ATTACHMENT_FIXTURE_CONTEXT')), 'attachment-only turn receives the actual Markdown, not just its name');
    assert.equal((await send(call, first, { content: 'Use the attached context. CREATE_TASK' })).status, 202);
    assert.equal(await local.reply(first), undefined);
    await local.flush();
    // Before starting the agenda, only the explicitly requested local chat has been answered.
    const localTurns = (await turns()).filter(turn => turn.chat);
    assert.ok(!localTurns.some(turn => turn.attachmentMarkers.includes('ATTACHMENT_FIXTURE_UNRELATED')), 'the first chat never receives attachments from the second chat');
    // Starting the agenda also legitimately answers the second chat's pending message. Its own
    // prompt may contain its own attachment; isolation must be checked on the delegated task.
    await drive(project, env, async () => Boolean(await committed(project, 'Task from chat')), { message: 'task delegated from the chat' });
    const delegatedTurns = (await turns()).filter(turn => !turn.chat && !turn.assignment && turn.title?.includes('Task from chat'));
    assert.ok(delegatedTurns.length, 'the delegated task ran');
    assert.ok(delegatedTurns[0].attachmentMarkers.includes('ATTACHMENT_FIXTURE_CONTEXT'), 'the first task execution receives the attachment without relying on a model-generated summary');
    assert.ok(!delegatedTurns.some(turn => turn.attachmentMarkers.includes('ATTACHMENT_FIXTURE_UNRELATED')), 'the delegated task never receives attachments from the second chat');
});

test('sent report discussion attachments are readable only by project managers', async (t) => {
    const { call, createChat } = await fixture(t);
    const chat = await createChat('Brief discussion', [REPORT_REFERENCE]);
    const file = await (await upload(call, 'notes.txt', 'private brief discussion notes')).json();
    assert.equal((await send(call, chat, { content: '', fileIds: [file.id] })).status, 202);
    const path = `/files/${file.id}`;
    assert.equal((await call(path, {}, reader)).status, 404);
    assert.equal((await call(`${path}/content`, {}, reader)).status, 404);
    assert.equal((await call(path, { method: 'DELETE' }, other)).status, 404);
    assert.equal((await (await call(path)).json()).chatId, chat);
    assert.equal(await (await call(`${path}/content`)).text(), 'private brief discussion notes');
});

test('cancelled drafts never become project files and cannot be reused across engine roots', async (t) => {
    const { call, endpoint, first, stateDirectory } = await fixture(t);
    const file = await (await upload(call, 'cancelled.txt', 'will disappear')).json();
    const unrelated = endpoint(join(stateDirectory, 'another root'));
    assert.equal((await send(unrelated, first, { content: '', fileIds: [file.id] })).status, 404);
    assert.equal((await call(`/files/${file.id}`, { method: 'DELETE' })).status, 204);
    assert.equal((await send(call, first, { content: '', fileIds: [file.id] })).status, 404);
    const [scope] = await readdir(join(stateDirectory, 'chat-uploads'));
    assert.deepEqual(await readdir(join(stateDirectory, 'chat-uploads', scope)), []);
});

test('a redirected project asset directory is refused before a browser upload can write outside the chat', { skip: process.platform === 'win32' }, async (t) => {
    const { call, root, first, store } = await fixture(t);
    const outside = await temporaryDirectory(t, 'ptbk outside attachments');
    const { path } = await store.find(first);
    await mkdir(dirname(path), { recursive: true });
    await symlink(outside, join(root, 'chats', '_assets'), 'dir');
    const file = await (await upload(call, 'copy.txt', 'content')).json();
    assert.equal((await send(call, first, { content: '', fileIds: [file.id] })).status, 409);
    assert.deepEqual(await readdir(outside), []);
    assert.equal((await store.find(first)).chat.messages.length, 0);
});
