import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { EngineApi } from '../dist/app/api/engine-api.js';
import { ALL_PERMISSIONS } from '../dist/app/web/access.js';
import { appendUserMessage, chatDetail } from '../dist/chats/service.js';
import { ChatStore, summarize } from '../dist/chats/store.js';
import { REPORT_REFERENCE } from '../dist/engine/report.js';
import { git, initRepository, temporaryDirectory } from './helpers.mjs';

const owner = { memberId: 'owner', permissions: ALL_PERMISSIONS };
const other = { memberId: 'other', permissions: ['chats.read', 'files.read', 'chats.write', 'files.write'] };
const reader = { memberId: 'reader', permissions: ['chats.read', 'files.read'] };
const route = (id, suffix) => `/chats/${encodeURIComponent(id)}${suffix}`;

/** Real HTTP schemas and chat Book/Git writes, without starting an unrelated harness. */
async function fixture(t) {
    const root = await temporaryDirectory(t, 'ptbk app attachments');
    const stateDirectory = join(root, 'api');
    await initRepository(root);
    const store = new ChatStore({ root, runtime: { state: join(root, 'runtime') } }, {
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
