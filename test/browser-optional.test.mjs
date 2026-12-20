import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { BrowserFleet } from '../dist/browser/fleet.js';
import { Agenda } from '../dist/engine/agenda.js';
import { browserTools } from '../dist/browser/agent-tools.js';
import { resolveSettings } from '../dist/project/config.js';
import { projectAt } from '../dist/project/workspace.js';
import { baselineWait, inspectBrowserTool, toolInventory } from '../dist/tools/readiness.js';
import { fakeHarness, git, initializedProject, ptbk, subjects, temporaryDirectory, waitFor } from './helpers.mjs';

test('global tools wait requires a harness, not a browser', () => {
    const harness = { name: 'codex', type: 'HARNESS', state: 'usable', isEnabled: true };
    const browser = { name: 'browser', type: 'BROWSER', isEnabled: true, state: 'unavailable', summary: 'No executable found.', nextAction: 'Install Chrome.' };
    for (const otherTools of [[], [browser], [{ ...browser, state: 'disabled', isEnabled: false }], [{ ...browser, state: 'unknown' }]]) {
        assert.equal(baselineWait([harness, ...otherTools]), undefined, 'an optional browser does not block ordinary work');
        assert.match(baselineWait(otherTools).reason, /^No harness tool is configured\.$/);
    }
    const quota = { ...harness, state: 'unavailable', summary: 'Rate limited.', recheckAt: '2027-01-01T10:00:00Z' };
    const waiting = baselineWait([quota, browser]);
    assert.match(waiting.reason, /^No enabled harness is usable/);
    assert.equal(waiting.automatic, true, 'the unrelated browser cannot turn a timed provider wait into a human action');
    assert.doesNotMatch(waiting.reason + waiting.action, /browser|Chrome/i);
    assert.match(baselineWait([{ ...harness, state: 'disabled', isEnabled: false }, browser]).reason, /Every harness tool is disabled/);
    assert.match(baselineWait([{ ...harness, retained: true }, browser]).reason, /No harness tool is configured/);
});

test('a failed optional browser readiness probe stays visible and does not invalidate a usable harness', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk browser probe failure');
    const project = projectAt(root);
    const env = { ...process.env, PTBK_HOME: join(root, 'host'), FAKE_TOOL_TOKEN: 'fixture-secret-token' };
    Object.defineProperty(env, 'CHROME_PATH', { get() { throw new Error('Cannot inspect browser executable (fixture-secret-token)'); }, enumerable: false });
    const browser = { name: 'browser', type: 'BROWSER', variant: 'CHROME', isEnabled: true, isHeadless: true, profile: { source: 'PROJECT' } };
    const harness = { name: 'codex', type: 'HARNESS', variant: 'OPENAI_CODEX', isEnabled: true, authentication: 'NATIVE' };
    const readiness = await inspectBrowserTool(project, browser, env);
    assert.equal(readiness.usable, false);
    assert.match(readiness.summary, /Browser readiness check failed: Cannot inspect browser executable/);
    assert.doesNotMatch(readiness.summary, /fixture-secret-token/);
    assert.match(readiness.nextAction, /ptbk tool show browser/);
    const settings = resolveSettings({ file: { tools: [browser, harness] } });
    const pool = { inspectionOf: () => ({ usable: true, summary: 'Ready.' }), credential: () => undefined, runtimes: { observation: () => undefined } };
    const inventory = toolInventory({ project, settings, env, pool, browsers: new Map([['browser', readiness]]) });
    assert.equal(inventory.items.find((item) => item.name === 'browser').state, 'unavailable');
    assert.equal(inventory.items.find((item) => item.name === 'codex').state, 'usable');
    assert.equal(inventory.waiting, undefined);
});

test('browser calls still fail honestly, without switching away from an explicitly requested profile', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk optional browser');
    const project = projectAt(root);
    const env = { ...process.env, PTBK_HOME: join(root, 'host'), CHROME_PATH: join(root, 'missing-executable') };
    const primary = { type: 'BROWSER', variant: 'CHROME', name: 'work', profile: { source: 'PROJECT' }, isHeadless: true, isEnabled: true };
    let settings = resolveSettings({ file: { tools: [] } });
    const fleet = new BrowserFleet(project, () => settings, env);
    t.after(() => fleet.close());
    const scope = fleet.scope('fixture');
    const open = browserTools(scope, undefined, 'Developer', () => undefined, () => []).find((tool) => tool.name === 'browser_open');
    const absent = await open.handler({ url: 'https://example.test/' });
    assert.equal(absent.isError, true);
    assert.match(absent.text, /No browser tool is enabled/);

    settings = resolveSettings({ file: { tools: [primary, { ...primary, name: 'private', isEnabled: false }] } });
    const disabled = await open.handler({ browser: 'private', url: 'https://example.test/' });
    assert.equal(disabled.isError, true);
    assert.match(disabled.text, /"private" is disabled/);
    assert.deepEqual(fleet.inUse(), [], 'the disabled explicit profile does not select the other browser');
    const unavailable = await open.handler({ browser: 'work', url: 'https://example.test/' });
    assert.equal(unavailable.isError, true);
    assert.match(unavailable.text, /No Chrome-compatible browser is installed for "work"/);
    assert.match(unavailable.text, /ptbk tool modify work --executable/);
    assert.equal(fleet.instance('work').inspect().state, 'failed');
    assert.equal(fleet.instance('work').inspect().recovery.state, 'blocked', 'a setup failure does not spin');
});

test('init retains the selected missing browser but completes local setup', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk init without browser');
    const { env } = await fakeHarness(t, root);
    const project = join(root, 'project');
    const missingBrowser = { ...env, CHROME_PATH: join(root, 'missing-executable') };
    const result = await ptbk(['init', '--path', project, '--non-interactive', '--installation', 'global', '--harness', 'openai-codex', '--no-start', '--raw'], { cwd: root, env: missingBrowser });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /Setup complete · service not running/);
    assert.match(result.output, /Browser project-browser: No Chrome-compatible browser executable was found\./);
    assert.match(result.output, /Only work requiring this browser is affected\./);
    assert.doesNotMatch(result.output, /Unresolved prerequisites:/);
    const saved = JSON.parse(await git(project, ['show', 'HEAD:ptbk.json']));
    assert.equal(saved.tools.find((tool) => tool.type === 'BROWSER').isEnabled, true, 'the selected browser is retained for later repair');
});

test('scheduler claims an eligible non-browser task when the browser is unavailable, but still waits for a missing harness', async (t) => {
    const project = projectAt(await temporaryDirectory(t, 'ptbk browserless claim'));
    const browser = { name: 'browser', type: 'BROWSER', isEnabled: true, state: 'unavailable', summary: 'No browser executable.' };
    const harness = { name: 'codex', type: 'HARNESS', isEnabled: true, state: 'usable', summary: 'Ready.' };
    const task = { key: 'fixture', title: 'Write a local document', ref: '{Fixture}', purpose: 'ordinary', priority: { value: 10 }, source: { path: join(project.root, 'tasks/fixture.book'), order: 0 } };
    for (const withHarness of [true, false]) {
        const agenda = new Agenda({ project, mode: 'maintenance', instanceId: 'browserless-fixture', env: process.env, cli: {}, persistent: false });
        agenda.settings = { ...resolveSettings({ file: {} }), migration: { kind: 'current' } };
        const items = withHarness ? [browser, harness] : [browser];
        agenda.tools = { items, waiting: baselineWait(items), problems: [] };
        t.mock.method(agenda.updater, 'lookupIfDue', () => undefined);
        t.mock.method(agenda.sync, 'resumed', () => undefined);
        t.mock.method(agenda.sync, 'request', async () => undefined);
        t.mock.method(agenda, 'deliverTaskNotifications', async () => undefined);
        t.mock.method(agenda, 'refreshContext', async () => undefined);
        t.mock.method(agenda, 'refreshChats', async () => undefined);
        t.mock.method(agenda, 'maintainPriceLists', () => undefined);
        t.mock.method(agenda, 'handleRecordedRuns', async () => false);
        t.mock.method(agenda, 'resumeParked', async () => false);
        t.mock.method(agenda, 'maintainHarnesses', async () => undefined);
        t.mock.method(agenda, 'checkBeforeWork', async () => true);
        t.mock.method(agenda, 'evaluate', async () => [{ task, readiness: { kind: 'ready' } }]);
        t.mock.method(agenda, 'scheduleHealthCheck', async () => false);
        t.mock.method(agenda, 'scheduleRoutingRepairs', async () => false);
        t.mock.method(agenda, 'unrelatedChanges', async () => []);
        t.mock.method(agenda, 'maybeStartReport', async () => undefined);
        t.mock.method(agenda, 'agentReservations', async () => new Map());
        const launch = t.mock.method(agenda, 'launch', () => true);
        const wait = t.mock.method(agenda, 'wait', async () => 'elapsed');
        await agenda.iteration();
        assert.equal(launch.mock.callCount(), withHarness ? 1 : 0);
        assert.equal(wait.mock.callCount(), withHarness ? 0 : 1);
        if (withHarness) assert.equal(launch.mock.calls[0].arguments[0].key, task.key);
        else assert.equal(wait.mock.calls[0].arguments[1].kind, 'tools');
    }
});

test('ordinary queued work completes without a usable browser; the failed browser remains visible', async (t) => {
    const { directory, project, env: base } = await initializedProject(t, { check: 'process.exit(0);\n' });
    const env = { ...base, CHROME_PATH: join(directory, 'missing-executable') };
    const status = async () => {
        const result = await ptbk(['status', '--json'], { cwd: project, env });
        assert.equal(result.code, 0, result.output);
        return JSON.parse(result.stdout);
    };
    const added = await ptbk(['add', 'Write the welcome page', '--agent', 'Developer', '--raw'], { cwd: project, env });
    assert.equal(added.code, 0, added.output);
    const started = await ptbk(['start', '--no-persist', '--raw'], { cwd: project, env });
    assert.equal(started.code, 0, started.output);
    try {
        const snapshot = await status();
        assert.equal(snapshot.service.state, 'running');
        assert.equal(snapshot.tools.waiting, undefined);
        assert.equal(snapshot.tools.items.find((item) => item.name === 'project-browser').state, 'unavailable');
        await waitFor(async () => (await subjects(project)).some((subject) => /^ptbk: Write the welcome page/.test(subject)), { message: 'the browser-independent task', timeoutMs: 90_000 });
        const refused = await ptbk(['tool', 'disable', 'project-browser', '--raw'], { cwd: project, env });
        assert.equal(refused.code, 3, refused.output);
        assert.match(refused.output, /only new work that requires a browser/i);
        assert.equal((await ptbk(['tool', 'disable', 'project-browser', '--yes', '--raw'], { cwd: project, env })).code, 0);
        await waitFor(async () => {
            const next = await status();
            return next.tools.items.find((item) => item.name === 'project-browser').state === 'disabled' && !next.tools.waiting;
        }, { message: 'the disabled browser and nonblocked engine' });
    } finally {
        await ptbk(['stop', '--raw'], { cwd: project, env });
    }
});
