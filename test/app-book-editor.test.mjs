import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { EngineApi } from '../dist/app/api/engine-api.js';
import { ALL_PERMISSIONS } from '../dist/app/web/access.js';
import { Agenda } from '../dist/engine/agenda.js';
import { projectAt } from '../dist/project/workspace.js';
import { git, initRepository, temporaryDirectory } from './helpers.mjs';

const ORIGINAL = 'AGENT Ada\nPERSONA Engineering reviewer\n';
const NEXT = 'AGENT Ada\nPERSONA Test the actual project and keep this literal text.\n';
const OWNER = { memberId: 'owner', displayName: 'Owner', role: 'owner', permissions: ALL_PERMISSIONS, stepUpFresh: true };

/** Exercises the HTTP contract, the real Agenda writer, the project files and its Git history. */
async function fixture(t) {
    const root = await temporaryDirectory(t, 'ptbk app book editor');
    await initRepository(root);
    const project = projectAt(root);
    const adaPath = join(root, 'ada.book');
    await writeFile(adaPath, ORIGINAL);
    await writeFile(join(root, 'bob.book'), 'AGENT Bob\nPERSONA A separate agent\n');
    await git(root, ['add', '--', 'ada.book', 'bob.book']);
    await git(root, ['commit', '-qm', 'Fixture Books']);
    const agenda = new Agenda({ project, mode: 'maintenance', instanceId: 'book-editor-fixture', env: { ...process.env, PTBK_HOME: join(root, '.ptbk', 'fixture-home') }, cli: {}, persistent: false });
    await agenda.initialize();
    const make = (active) => new EngineApi({
        agenda: active, projectRoot: root, stateDirectory: project.runtime.app,
        engineId: () => undefined, hostname: () => 'engine.test', dashboardUrl: () => undefined,
        security: () => undefined, ui: () => ({}),
    });
    let engine = make(agenda);
    const request = async (path, method = 'GET', body, actor = OWNER) => {
        const response = await engine.handle(new Request('https://engine.test/api/v1' + path, {
            method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        }), actor, {});
        return { status: response.status, data: await response.json() };
    };
    const catalog = await request('/agents');
    assert.equal(catalog.status, 200);
    const agent = (name) => {
        const item = catalog.data.items.find((candidate) => candidate.name === name);
        assert.ok(item, `missing ${name}`);
        return item;
    };
    const sourcePath = (name = 'Ada') => `/agents/${agent(name).id}/source`;
    const historyPath = (name = 'Ada') => `/agents/${agent(name).id}/revisions`;
    const set = (source, baseRevisionId, actor, name) => request(sourcePath(name), 'PUT', { source, baseRevisionId }, actor);
    return { root, adaPath, agent, request, set, sourcePath, historyPath, reopen: () => { engine = make(agenda); }, setupOnly: () => { engine = make(undefined); }, app: project.runtime.app };
}

test('the paired editor validates Books, saves literal source and restores both revisions after reopening', async (t) => {
    const f = await fixture(t);
    const info = await f.request('/engine');
    assert.ok(info.data.capabilities.some(({ id, version }) => id === 'book-editor' && version === 1));
    const baseline = (await f.request(f.sourcePath())).data;
    assert.equal(baseline.source, ORIGINAL);
    assert.equal(baseline.revisionId, f.agent('Ada').currentRevisionId);
    assert.deepEqual((await f.request('/agents/validate', 'POST', { source: NEXT })).data, []);
    assert.deepEqual((await f.request('/agents/validate', 'POST', { source: 'Ada\nPERSONA Legacy input\n' })).data, []);
    const change = await f.set(NEXT, baseline.revisionId);
    assert.equal(change.status, 200, JSON.stringify(change));
    assert.notEqual(change.data.revisionId, baseline.revisionId);
    assert.equal(change.data.source, NEXT);
    assert.equal(await readFile(f.adaPath, 'utf8'), NEXT);
    assert.equal(await git(f.root, ['show', 'HEAD:ada.book']), NEXT);
    assert.equal(await git(f.root, ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD']), 'ada.book\n');
    f.reopen();
    assert.equal((await f.request(f.sourcePath())).data.revisionId, change.data.revisionId);
    const first = await f.request(f.historyPath() + '?limit=1');
    assert.equal(first.status, 200);
    assert.equal(first.data.items[0].id, change.data.revisionId);
    assert.equal(first.data.items[0].createdBy, OWNER.memberId);
    assert.ok(first.data.nextCursor);
    const second = await f.request(f.historyPath() + '?cursor=' + first.data.nextCursor);
    assert.deepEqual(second.data.items.map(({ id }) => id), [baseline.revisionId]);
    assert.equal((await f.request(f.historyPath() + '/' + baseline.revisionId)).data.source, ORIGINAL);
    assert.equal((await f.request(f.historyPath('Bob') + '/' + baseline.revisionId)).status, 404);
    assert.equal((await f.request(f.historyPath() + '/no-such-revision')).status, 404);
});

test('the paired editor rejects a concurrent save and protects newer changes made outside the App', async (t) => {
    const f = await fixture(t);
    const baseline = (await f.request(f.sourcePath())).data;
    const competing = 'AGENT Ada\nPERSONA This edit loses its old base.\n';
    const attempts = await Promise.all([f.set(NEXT, baseline.revisionId), f.set(competing, baseline.revisionId)]);
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 409]);
    assert.equal(attempts.find(({ status }) => status === 409).data.code, 'revision-conflict');
    const saved = attempts.find(({ status }) => status === 200).data;
    assert.equal(await readFile(f.adaPath, 'utf8'), saved.source);
    const outside = 'AGENT Ada\nPERSONA New edit from the terminal.\n';
    await writeFile(f.adaPath, outside);
    assert.equal((await f.set(NEXT, saved.revisionId)).data.code, 'revision-conflict');
    const current = (await f.request(f.sourcePath())).data;
    assert.equal(current.source, outside);
    assert.notEqual(current.revisionId, saved.revisionId);
    const restored = await f.set(ORIGINAL, current.revisionId);
    assert.equal(restored.status, 200);
    assert.notEqual(restored.data.revisionId, baseline.revisionId);
    assert.equal((await f.set(NEXT, baseline.revisionId)).data.code, 'revision-conflict');
    assert.equal(await readFile(f.adaPath, 'utf8'), ORIGINAL);
});

test('a reader, invalid draft or engine-owned agent cannot change any project Book', async (t) => {
    const f = await fixture(t);
    const baseline = (await f.request(f.sourcePath())).data;
    const reader = { ...OWNER, memberId: 'reader', role: 'user', permissions: ['agents.read'] };
    assert.equal((await f.request(f.sourcePath(), 'GET', undefined, reader)).status, 200);
    const denied = await f.set(NEXT, baseline.revisionId, reader);
    assert.equal(denied.status, 403);
    assert.equal(denied.data.requiredPermission, 'agents.write');
    assert.equal((await f.request('/agents/validate', 'POST', { source: NEXT }, reader)).status, 403);
    assert.equal((await f.request(f.sourcePath(), 'PUT', { source: NEXT, baseRevisionId: baseline.revisionId, path: 'bob.book' })).status, 400);
    for (const draft of ['', 'TASK Not an agent\nGOAL No\n', 'AGENT Bob\nPERSONA No replacement\n']) {
        const rejected = await f.set(draft, baseline.revisionId);
        assert.equal(rejected.status, 422, JSON.stringify(rejected));
        assert.equal(rejected.data.code, 'invalid-book');
        assert.ok(rejected.data.diagnostics.some(({ severity }) => severity === 'error'));
    }
    const expert = f.agent('Expert');
    assert.equal((await f.set('AGENT Expert\nPERSONA Invalid\n', expert.currentRevisionId, OWNER, 'Expert')).data.code, 'agent-engine-owned');
    assert.equal(await readFile(f.adaPath, 'utf8'), ORIGINAL);
    assert.equal((await readdir(f.app).catch(() => [])).filter((file) => file.startsWith('book-revisions-')).length, 0);
    f.setupOnly();
    const setup = await f.request('/engine');
    assert.ok(!setup.data.capabilities.some(({ id }) => id === 'book-editor'));
    assert.equal((await f.request('/agents/validate', 'POST', { source: NEXT })).data.code, 'capability-not-supported');
});
