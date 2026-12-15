import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { Agenda } from '../dist/engine/agenda.js';
import { projectAt } from '../dist/project/workspace.js';
import { temporaryDirectory } from './helpers.mjs';

test('scheduler wake-up during evaluation survives until the next idle wait, and is consumed once', async (t) => {
    const project = projectAt(await temporaryDirectory(t, 'ptbk scheduler wake'));
    const agenda = new Agenda({ project, mode: 'maintenance', instanceId: 'wake-fixture', env: process.env, cli: {}, persistent: false });
    agenda.wake();
    const first = agenda.wait(60_000, { kind: 'idle', reason: 'fixture evaluation finished', skippable: false });
    let timer;
    try {
        assert.equal(await Promise.race([first, new Promise((resolve) => { timer = setTimeout(() => resolve('lost wake'), 250); })]), 'woken');
    } finally { clearTimeout(timer); agenda.wake(); await first; }
    // Consume the explicit cleanup wake, then verify that ordinary waits still wait for a genuinely new event.
    await agenda.wait(60_000, { kind: 'idle', reason: 'cleanup', skippable: false });
    const next = agenda.wait(60_000, { kind: 'idle', reason: 'no pending event', skippable: false });
    let completed = false;
    void next.then(() => { completed = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(completed, false);
    agenda.wake();
    assert.equal(await next, 'woken');
});

test('a wake-up raised while publishing the waiting view cannot be lost before waiter registration', async (t) => {
    const project = projectAt(await temporaryDirectory(t, 'ptbk wait publication'));
    const agenda = new Agenda({ project, mode: 'maintenance', instanceId: 'publish-wake-fixture', env: process.env, cli: {}, persistent: false });
    let notified = false;
    const unsubscribe = agenda.onChange(() => { if (!notified) { notified = true; agenda.wake(); } });
    const waiting = agenda.wait(60_000, { kind: 'idle', reason: 'publishing the wait', skippable: false });
    let timer;
    try {
        assert.equal(await Promise.race([waiting, new Promise((resolve) => { timer = setTimeout(() => resolve('lost wake'), 250); })]), 'woken');
    } finally { clearTimeout(timer); unsubscribe(); agenda.wake(); await waiting; }
});

test('an internal retry that becomes due during evaluation still wakes the scheduler before later scheduled work', async (t) => {
    const project = projectAt(await temporaryDirectory(t, 'ptbk overdue retry'));
    const now = Date.parse('2026-11-05T12:00:00Z');
    t.mock.method(Date, 'now', () => now);
    for (const field of ['recoveryDue', 'resumeAfter', 'claimDeferred']) {
        for (const remaining of [-1, 0, 5_000]) {
            const agenda = new Agenda({ project, mode: 'maintenance', instanceId: 'overdue-retry-fixture', env: process.env, cli: {}, persistent: false });
            t.mock.getter(agenda, 'timeZone', () => 'UTC');
            agenda[field].set('fixture-run', now + remaining);
            const nextTask = now + 60_000;
            const waits = [];
            t.mock.method(agenda, 'wait', async (ms, view) => { waits.push({ ms, view }); return 'elapsed'; });
            await agenda.waitForNextWork([{ readiness: { kind: 'waiting-until', until: nextTask } }]);
            assert.equal(waits.length, 1);
            assert.equal(waits[0].ms, Math.max(1_000, remaining), `${field}: a retry due in ${remaining} ms cannot fall through to the later task or idle delay`);
            assert.equal(agenda.nextKnownTime, nextTask, 'internal retries do not replace the next scheduled task');
        }
    }
});

test('a Wallet answer wakes and resumes the same checkpoint in one scheduler pass before harness maintenance', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet resume');
    const agenda = new Agenda({
        project: projectAt(root),
        mode: 'maintenance',
        instanceId: 'wallet-resume-fixture',
        env: { ...process.env, PTBK_HOME: join(root, 'home'), PTBK_HOST_UNLOCK: 'insecure-test-file' },
        cli: {},
        persistent: false,
    });
    const origin = 'https://service.test';
    await agenda.wallet.initialize({ provisionIfEmpty: true });
    const request = await agenda.wallet.login({ inspect: async () => ({ origin, form: 'password' }) }, { task: 'Fixture Task' });
    assert.equal(request.status, 'waiting');
    const run = {
        runId: 'fixture-run',
        taskKey: 'fixture task',
        taskTitle: 'Fixture Task',
        taskRef: '{Fixture Task}',
        sourcePath: 'tasks/fixture-task.book',
        phase: 'awaiting-user',
        waitingWallet: request.action,
        startedAt: new Date().toISOString(),
        preSnapshot: {},
    };
    await agenda.state.park(run);
    agenda.repositoryRoot = root;
    agenda.settings = { migration: { kind: 'current' } };
    t.mock.method(agenda.updater, 'lookupIfDue', () => undefined);
    t.mock.method(agenda, 'readQueue', async () => ({ tasks: [{ key: run.taskKey, source: { relativePath: run.sourcePath } }] }));
    t.mock.method(agenda, 'refreshContext', async () => undefined);
    t.mock.method(agenda, 'refreshChats', async () => undefined);
    t.mock.method(agenda, 'maintainPriceLists', () => undefined);
    t.mock.method(agenda, 'resumedPreSnapshot', async () => ({}));
    const maintenance = t.mock.method(agenda, 'maintainHarnesses', async () => undefined);
    const continueTask = t.mock.method(agenda, 'continueActive', async () => undefined);

    assert.equal(await agenda.resumeParked(), false);
    const waiting = agenda.wait(60_000, { kind: 'idle', reason: 'waiting for Wallet input', skippable: false });
    try {
        const save = await agenda.wallet.save({ origin, username: 'owner@example.test', password: 'synthetic-password', action: request.action });
        assert.deepEqual(save.resolvedRequestIds, [request.action]);
        assert.equal(agenda.waiter, undefined, 'the save releases the idle waiter immediately');
        assert.equal(await waiting, 'woken');
    } finally {
        agenda.wake();
        await waiting;
    }

    await agenda.iteration();
    assert.equal(continueTask.mock.callCount(), 1);
    const [resumed] = continueTask.mock.calls[0].arguments;
    assert.equal(resumed.runId, run.runId);
    assert.match(resumed.feedback, /completed the Wallet request/);
    assert.equal(maintenance.mock.callCount(), 0);
    assert.deepEqual(await agenda.state.readParked(), []);
});

test('an interrupted task only backs off if routing is still blocked after refreshing the tools', async (t) => {
    const project = projectAt(await temporaryDirectory(t, 'ptbk resume routing'));
    const now = Date.parse('2026-11-05T12:00:00Z');
    t.mock.method(Date, 'now', () => now);
    const run = { runId: 'fixture-run', taskKey: 'fixture task', taskTitle: 'Fixture Task', phase: 'awaiting-user', routing: {}, createdPaths: [] };
    const task = { key: run.taskKey, routing: {} };
    const blockedRoute = { kind: 'blocked', reason: 'No usable harness.' };
    const readyRoute = { kind: 'routable' };

    for (const availableAfterRefresh of [true, false]) {
        const agenda = new Agenda({ project, mode: 'maintenance', instanceId: 'resume-routing-fixture', env: process.env, cli: {}, persistent: false });
        t.mock.method(agenda, 'readQueue', async () => ({ tasks: [task] }));
        const refresh = t.mock.fn(async () => undefined);
        agenda.pool = { refresh };
        const routing = t.mock.method(agenda, 'resumeRoute', async () => (refresh.mock.callCount() && availableAfterRefresh ? readyRoute : blockedRoute));
        t.mock.method(agenda, 'buildWorkItem', async () => ({ task, route: readyRoute }));
        const execute = t.mock.method(agenda, 'execute', async () => undefined);

        await agenda.continueActive(run, {});

        assert.equal(refresh.mock.callCount(), 1);
        assert.equal(routing.mock.callCount(), 2);
        assert.equal(execute.mock.callCount(), availableAfterRefresh ? 1 : 0);
        assert.equal(agenda.resumeAfter.get(run.runId), availableAfterRefresh ? undefined : now + 5 * 60_000);
    }
});
