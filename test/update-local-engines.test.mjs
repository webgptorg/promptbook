import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restartOnboardings, updateEngines, waitForRelease } from '../scripts/update-local-engines.mjs';

/** Virtual time, so the hours-long waits finish immediately. */
function virtualClock() {
    let time = 0;
    const lines = [];
    return { lines, now: () => time, wait: async (milliseconds) => { time += milliseconds; }, log: (line) => lines.push(line) };
}

/** An engine whose control requests are recorded and answered by `answer`. */
function engine(projectRoot, version, answer = () => ({}), overrides = {}) {
    const requests = [];
    return { projectRoot, version, instanceId: projectRoot, mode: 'daemon', installation: 'global', requests, request: async (method, params) => { requests.push([method, params]); return await answer(method, params); }, ...overrides };
}

test('waiting for a release: npm decides even when the workflow failed', async () => {
    const clock = virtualClock();
    await waitForRelease('1.0.0', { ...clock, isPublished: async () => clock.now() >= 60_000, readWorkflow: async () => ({ databaseId: 7, status: 'completed', conclusion: 'failure', url: 'run' }) });
    assert.equal(clock.now(), 60_000);
});

test('waiting for a release: a failed workflow ends the wait after a grace period that a re-run resets', async () => {
    const clock = virtualClock();
    const readWorkflow = async () => (clock.now() === 600_000 ? { databaseId: 7, status: 'in_progress', url: 'run' } : { databaseId: 7, status: 'completed', conclusion: 'failure', url: 'run' });
    await assert.rejects(waitForRelease('1.0.0', { ...clock, isPublished: async () => false, readWorkflow }), /gh run rerun 7 --failed/);
    assert.equal(clock.now(), 630_000 + 20 * 60_000);
    await assert.rejects(waitForRelease('1.0.0', { ...clock, isPublished: async () => false, readWorkflow: async () => undefined, timeoutMs: 90_000 }), /did not serve/);
});

test('updating engines: one engine updates a shared installation and stragglers get the pause-preserving restart', async () => {
    const clock = virtualClock();
    let disk = '1.0.0';
    const first = engine('first', '1.0.0', (method) => {
        if (method === 'update-check') return { isSupported: true, target: '1.0.1', phase: 'waiting' };
        disk = first.version = '1.0.1';
        return { applied: true, outcome: 'Prioritized.' };
    });
    const second = engine('second', '1.0.0', () => { second.version = '1.0.1'; return { outcome: 'Restarting.' }; });
    const current = engine('current', '1.0.1');
    const problems = await updateEngines('1.0.1', { ...clock, readEngines: async () => [first, second, current], installedVersion: async () => disk, isUpdating: async () => false });
    assert.deepEqual(problems, []);
    assert.deepEqual(first.requests.map(([method]) => method), ['update-check', 'update-prioritize']);
    assert.deepEqual(second.requests.map(([method]) => method), ['update-restart']);
    assert.deepEqual(current.requests, []);
});

test('updating engines: a manual update policy gets an explicit installation of the exact version', async () => {
    const clock = virtualClock();
    const manual = engine('manual', '1.0.0', (method) => {
        if (method === 'update-check') return { isSupported: true, available: '1.0.1', phase: 'idle' };
        manual.version = '1.0.1';
        return { applied: true, outcome: 'Queued.' };
    });
    assert.deepEqual(await updateEngines('1.0.1', { ...clock, readEngines: async () => [manual], installedVersion: async () => '1.0.0', isUpdating: async () => false }), []);
    assert.deepEqual(manual.requests.at(-1), ['update-install', { version: '1.0.1' }]);
});

test('updating engines: nothing is requested during an update, and unfinished engines are reported', async () => {
    const clock = virtualClock();
    const held = engine('held', '1.0.0');
    const terminal = engine('terminal', '1.0.0', undefined, { mode: 'foreground' });
    const gone = engine('gone', '1.0.0');
    let reads = 0;
    const problems = await updateEngines('1.0.1', { ...clock, readEngines: async () => (reads++ ? [held, terminal] : [held, terminal, gone]), installedVersion: async () => '1.0.1', isUpdating: async () => true, timeoutMs: 60 * 60_000 });
    assert.deepEqual([held.requests, terminal.requests], [[], []]);
    assert.equal(problems.length, 3);
    assert.match(problems[0], /terminal runs ptbk 1\.0\.0 in a terminal/);
    assert.match(problems[1], /gone stopped and did not come back/);
    assert.match(problems[2], /held was not updated in time/);
});

test('restarting initializations: waits for preparation and slow starts, skips current ones and continues after a failure', async () => {
    const clock = virtualClock();
    const restarted = [];
    const onboarding = (name, version, restart, servedVersion = async () => undefined) => ({ name, version, servedVersion, isPreparing: async () => clock.now() < 30_000, restart: async () => { restarted.push([name, clock.now()]); return restart(); } });
    const problems = await restartOnboardings('1.0.1', { ...clock, readOnboardings: async () => [
        onboarding('current', '1.0.1', () => '1.0.1'),
        onboarding('broken', '1.0.0', () => { throw new Error('Still stopping.'); }),
        onboarding('old', '1.0.0', () => '1.0.1'),
        onboarding('slow', '1.0.0', () => { throw new Error('Did not start.'); }, async () => (clock.now() >= 400_000 ? '1.0.1' : undefined)),
    ] });
    assert.deepEqual(restarted, [['broken', 30_000], ['old', 330_000], ['slow', 330_000]]);
    assert.deepEqual(problems, ['Initialization broken was not restarted: Still stopping.']);
});
