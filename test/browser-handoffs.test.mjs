import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { findBrowserExecutable } from '../dist/browser/browser.js';
import { BrowserFleet } from '../dist/browser/fleet.js';
import { BrowserHandoffs } from '../dist/browser/handoffs.js';
import { projectAt } from '../dist/project/workspace.js';
import { ipcAddress, startIpcServer } from '../dist/common/ipc.js';
import { ServiceHost } from '../dist/service/host.js';
import { TabControls } from '../dist/browser/tab-control.js';
import { git, initializedProject, ptbk, temporaryDirectory, waitFor } from './helpers.mjs';

/** A single executing task and two tabs in the same project browser. */
function fixture() {
    const work = { taskId: 'draft', task: 'Draft', runId: 'run-1', chatId: 'Original chat', agent: 'Chatter' };
    let active = true;
    let interrupted = 0;
    let continued = 0;
    let state = 'controlled';
    let viewer = 'waiting';
    let grant = '';
    let revision = 0;
    let checked = 0;
    let blockReturn = false;
    let releasePaint;
    let capturePending = false;
    const browser = {
        name: 'project',
        pages: async () => [{ task: work.taskId, targetId: 'original-raw-target', url: 'https://example.test/form?hidden=secret', title: 'Prepared form' }],
        watchFrame: async () => {
            if (capturePending) await new Promise((resolve) => { releasePaint = resolve; });
            return { origin: 'https://example.test', jpeg: Buffer.from('safe frame') };
        },
    };
    const session = {
        id: 'tab-local',
        get over() { return state !== 'controlled'; },
        view: () => ({ id: 'tab-local', state, viewer, ...(blockReturn ? { problem: 'Leave the protected form first.' } : {}) }),
        claim: () => { grant = 'viewer-' + ++revision; viewer = 'waiting'; return grant; },
        authorized: (value) => state === 'controlled' && value === grant,
        viewerDetached(value) { assert.equal(value, grant); viewer = 'detached'; },
        handBack: async (verify, close, confirm = true) => {
            assert.equal(verify ?? false, false);
            assert.equal(close ?? false, false, 'the tab remains available for the task');
            if (blockReturn) return session.view();
            checked += Number(confirm);
            state = 'returned';
            return session.view();
        },
        close: async () => { state = 'ended'; },
    };
    const fleet = { workTabs: async () => (await browser.pages()).map((page) => ({ ...page, browser })), endScope: async () => undefined };
    const controls = { open: async (input) => {
        assert.equal(input.browser, browser);
        assert.equal(input.target, 'original-raw-target');
        assert.equal(input.taskKey, work.taskId);
        assert.equal(input.purpose, 'handoff');
        return session;
    } };
    const handoffs = new BrowserHandoffs(fleet, controls, {
        run: (id) => active && id === work.taskId ? work : undefined,
        interrupt: (actual) => { assert.equal(actual.runId, work.runId); interrupted++; active = false; return true; },
        changed: () => undefined,
        continueRun: () => { continued++; },
    });
    return { work, browser, handoffs, session, get interrupted() { return interrupted; }, get continued() { return continued; }, get confirmed() { return checked; },
        setLost: () => { state = 'lost'; handoffs.observe(); }, setBlockedReturn: (value) => { blockReturn = value; }, stopRun: () => { active = false; },
        delayCapture: () => { capturePending = true; }, get releasePaint() { return releasePaint; } };
}

test('proactive taking checks the exact run, waits for its checkpoint, and never shows a racing frame', async () => {
    const f = fixture();
    const [tab] = await f.handoffs.candidates({ chat: 'original CHAT' });
    assert.equal(tab.taskId, 'draft');
    assert.equal(tab.origin, 'https://example.test');
    assert.doesNotMatch(JSON.stringify(tab), /original-raw-target|hidden|secret/);
    await assert.rejects(f.handoffs.take({ tabId: 'stale' }), /no longer available/);
    await assert.rejects(f.handoffs.take({ tabId: tab.tabId, expectedRequestId: 'stale' }), /no longer current/);
    f.delayCapture();
    const paint = f.handoffs.snapshot(tab.tabId, () => true);
    await waitFor(() => f.releasePaint, { message: 'the read-only observation to begin' });
    let grantIssued = false;
    const taking = f.handoffs.take({ tabId: tab.tabId }).then((grant) => { grantIssued = true; return grant; });
    await waitFor(() => f.handoffs.pending(f.work.runId), { message: 'the browser dependency' });
    const [request] = f.handoffs.list({ task: 'Draft' });
    assert.equal(f.interrupted, 1);
    assert.equal(grantIssued, false);
    assert.equal(await f.handoffs.preserve(f.work.runId, true), f.browser);
    f.releasePaint();
    assert.deepEqual(await paint, {}, 'a frame captured across the takeover is discarded');
    assert.deepEqual(await f.handoffs.snapshot(tab.tabId, () => true), {});
    f.handoffs.parked(request.id);
    const opened = await taking;
    assert.equal(opened.handoff.tabId, tab.tabId);
    assert.equal(opened.handoff.state, 'controlled');
    await assert.rejects(f.handoffs.take({ id: request.id }), /already has a controlling viewer/);
    assert.equal(f.handoffs.detach(request.id, opened.grant).state, 'detached');
    assert.equal(f.handoffs.wait(request.id).ready, false);
    assert.equal(f.continued, 0);
    const reopened = await f.handoffs.reopen(request.id);
    assert.notEqual(opened.grant, reopened.grant);
    assert.equal((await f.handoffs.handBack(request.id)).state, 'returned');
    assert.equal((await f.handoffs.handBack(request.id)).state, 'returned');
    assert.equal(f.handoffs.wait(request.id).ready, true);
    assert.equal(f.continued, 1, 'a stale/repeated return does not wake the run twice');
    assert.equal(f.confirmed, 1);
});

test('an agent offer keeps exact state without taking control, and give-up never claims a completed action', async () => {
    const f = fixture();
    const offer = await f.handoffs.offer(f.work, { browser: f.browser, targetId: 'original-raw-target' }, 'Review the draft', true);
    assert.equal(offer.state, 'offered');
    assert.equal(offer.waiting, true);
    assert.equal(f.interrupted, 0, 'an agent cannot initiate human control');
    f.stopRun();
    f.handoffs.parked(offer.id);
    f.setBlockedReturn(true);
    assert.equal((await f.handoffs.giveUp(offer.id)).state, 'offered');
    assert.equal(f.continued, 0, 'protected forms must be safe before any return, even give-up');
    f.setBlockedReturn(false);
    assert.equal((await f.handoffs.giveUp(offer.id)).state, 'ended');
    assert.equal(f.confirmed, 0);
    assert.match(f.handoffs.wait(offer.id).feedback, /without confirming/);
    assert.equal(f.continued, 1);

    const g = fixture();
    const lost = await g.handoffs.offer(g.work, { browser: g.browser, targetId: 'original-raw-target' }, 'Leave the form open', true);
    g.handoffs.parked(lost.id);
    g.setLost();
    assert.equal(g.handoffs.get(lost.id).state, 'lost');
    assert.equal(g.handoffs.wait(lost.id).ready, false);
    assert.equal(g.continued, 0, 'transport/browser loss is not task authorization');
});

/** Chromium is optional in the general CI suite. */
async function chromiumSkip() {
    if (process.env.PTBK_TEST_BROWSER === '0' || (process.env.CI && process.env.PTBK_TEST_BROWSER !== '1')) return 'optional Chromium suite';
    return !(await findBrowserExecutable({ variant: 'CHROME' })) && 'no Chromium available';
}

test('Chromium keeps the same unsubmitted draft through checkpoint, viewer detach, and return', { skip: await chromiumSkip(), timeout: 120_000 }, async (t) => {
    const teardown = [];
    const root = await temporaryDirectory(t, 'ptbk browser handoff', teardown);
    const profile = join(root, 'profile');
    const runtime = { root: join(root, '.ptbk'), temporary: join(root, '.ptbk', 'tmp'), browserProfile: profile };
    await mkdir(profile, { recursive: true });
    await mkdir(runtime.temporary, { recursive: true });
    let submissions = 0;
    const server = createServer((request, response) => {
        if (request.method === 'POST') submissions++;
        response.setHeader('content-type', 'text/html');
        response.end('<title>Original draft</title><body style="margin:0"><form method="post"><textarea name="draft" style="position:fixed;top:0;left:0;width:95%;height:45%">from-agent</textarea><button type="submit">Submit</button></form></body>');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const settings = { tools: [{ type: 'BROWSER', variant: 'CHROME', name: 'project', isEnabled: true, profile: { source: 'CUSTOM', path: profile }, isHeadless: true }], overriddenTools: new Set() };
    const fleet = new BrowserFleet({ root, name: 'handoff-test', runtime }, () => settings, { ...process.env, PTBK_HOME: join(root, 'home') });
    const work = { taskId: 'draft', task: 'Draft', runId: 'run-1', chatId: 'Original chat' };
    let handoffs;
    let active = true;
    const controls = new TabControls({ onChange: () => handoffs?.observe(), log: () => undefined });
    handoffs = new BrowserHandoffs(fleet, controls, { run: (key) => active && key === work.taskId ? work : undefined, interrupt: () => true, changed: () => undefined, continueRun: () => { active = true; } });
    teardown.push(async () => { await controls.closeAll('test done'); await fleet.close(); server.closeAllConnections(); server.close(); });
    const task = await fleet.scope(work.taskId).acquire();
    await task.open(origin + '/unsent');
    const exact = task.handoffTarget();
    const offer = await handoffs.offer(work, exact, 'Review it without submitting', true);
    active = false;
    const preserved = await handoffs.preserve(work.runId, true);
    await fleet.parkScope(work.taskId, preserved);
    handoffs.parked(offer.id);
    const { session, grant } = await handoffs.take({ id: offer.id });
    await session.viewerAttached(grant);
    await session.input(grant, [
        { type: 'mouse', action: 'down', x: 0.1, y: 0.08, button: 'left', buttons: 1, clickCount: 1 },
        { type: 'mouse', action: 'up', x: 0.1, y: 0.08, button: 'left', buttons: 0, clickCount: 1 },
        { type: 'text', text: 'human edit' },
    ]);
    assert.equal(handoffs.detach(offer.id, grant, { preserveRemoteGrant: true }).state, 'detached');
    assert.equal(session.authorized(grant), true, 'the authenticated App can reattach the same server-only grant');
    await session.viewerAttached(grant);
    assert.equal(handoffs.detach(offer.id, grant).state, 'detached');
    await assert.rejects(session.poll(grant, { version: 0, frame: 0 }, 0), /no longer authorized/);
    await assert.rejects(session.input(grant, [{ type: 'text', text: 'stale viewer' }]), /no longer authorized/);
    assert.equal(active, false);
    const { grant: fresh } = await handoffs.reopen(offer.id);
    assert.notEqual(grant, fresh);
    assert.equal((await handoffs.handBack(offer.id)).state, 'returned');
    const resumed = await fleet.scope(work.taskId).acquire();
    await assert.rejects(resumed.runScript('document.forms[0].submit()'), /browser_read before acting/);
    assert.match(await resumed.read(), /human edit/);
    assert.equal(resumed.handoffTarget().targetId, exact.targetId, 'same real tab, not a reconstruction from its URL');
    assert.equal(submissions, 0, 'return is not authority to submit');
});


test('service task checkpoints the original offered tab and resumes it from an explicit Console return', { skip: await chromiumSkip(), timeout: 120_000 }, async (t) => {
    // MCP/CLI fixtures need their normal named-pipe or Unix-socket transport. Restricted sandboxes
    // can still run the real Chromium handoff test above over the browser's loopback DevTools port.
    try {
        const probe = await startIpcServer(ipcAddress('browser-handoff-fixture:' + process.pid), async () => ({}));
        await probe.close();
    } catch (error) {
        if (error?.code === 'EPERM' || error?.code === 'EACCES') return t.skip('local IPC listeners are blocked in this environment');
        throw error;
    }
    const { project, env: baseEnv } = await initializedProject(t, { check: 'process.exit(0);\n' });
    let requests = 0;
    const server = createServer((request, response) => {
        if (request.method === 'POST') requests++;
        response.setHeader('content-type', 'text/html');
        response.end('<title>Original form</title><textarea style="position:fixed;top:0;left:0;width:85%;height:45%">from-agent</textarea>');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const env = { ...baseEnv, CHROME_PATH: await findBrowserExecutable({ variant: 'CHROME' }), FAKE_HANDOFF_URL: origin + '/draft' };
    const configPath = join(project, 'ptbk.json');
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    config.tools = [...(config.tools ?? []).filter((tool) => tool.type !== 'BROWSER'), { type: 'BROWSER', variant: 'CHROME', name: 'review-browser', isEnabled: true, profile: { source: 'PROJECT' }, isHeadless: true }];
    await writeFile(configPath, JSON.stringify(config, null, 4) + '\n');
    await git(project, ['commit', '-q', '-m', 'Fixture browser', '--', 'ptbk.json']);
    const task = 'BROWSER_HANDOFF_FIXTURE Leave the draft open';
    assert.equal((await ptbk(['add', task, '--agent', 'Developer', '--priority', '9', '--raw'], { cwd: project, env })).code, 0);
    const host = new ServiceHost({ project: projectAt(project), mode: 'foreground', env, cli: {}, persistent: false });
    // The owning Terminal calls the same control handlers in process. No Unix socket is needed for this fixture.
    await host.agenda.initialize();
    const agenda = host.runAgenda();
    const control = (method, params = {}) => host.control(method, params);
    try {
        const { handoff, waiting } = await waitFor(async () => {
            const snapshot = await control('snapshot');
            const handoff = snapshot.browserHandoffs?.find((item) => item.task.includes(task) && item.state === 'offered');
            const waiting = snapshot.queue.find((item) => item.title.includes(task) && item.readiness === 'awaiting-user');
            return handoff && waiting && { handoff, waiting };
        }, { timeoutMs: 65_000, message: 'the engine task checkpoint and browser request' });
        assert.match(waiting.reason, /browser handoff/);
        const { control: first, grant } = await control('tab-handoff-take', { id: handoff.id });
        await control('tab-control-attach', { id: first.id, grant });
        await control('tab-control-input', { id: first.id, grant, events: [
            { type: 'mouse', action: 'down', x: 0.1, y: 0.08, button: 'left', buttons: 1, clickCount: 1 },
            { type: 'mouse', action: 'up', x: 0.1, y: 0.08, button: 'left', buttons: 0, clickCount: 1 },
            { type: 'text', text: 'from-user' },
        ] });
        await control('tab-control-detach', { id: first.id, grant });
        const { handoffs } = await control('tab-handoff-list', { task, includeTabs: false });
        assert.equal(handoffs.find((item) => item.id === handoff.id).state, 'detached');
        assert.equal((await control('snapshot')).queue.find((item) => item.title.includes(task)).readiness, 'awaiting-user');
        const result = await control('tab-handoff-return', { id: handoff.id });
        assert.equal(result.handoff.state, 'returned');
        await waitFor(async () => (await control('snapshot')).recentResults.find((item) => item.title.includes(task) && item.outcome === 'completed'), { timeoutMs: 45_000, message: 'the resumed task to inspect the exact human-edited form' });
        assert.equal(requests, 0);
    } finally {
        host.agenda.requestStop({ force: true });
        await agenda;
        await host.shutdown();
    }
});
