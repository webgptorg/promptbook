import assert from 'node:assert/strict';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { Agenda } from '../dist/engine/agenda.js';
import { projectAt } from '../dist/project/workspace.js';
import { git, initializedProject, messages } from './helpers.mjs';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const agentKey = 'developer';
const model = 'MODEL harness=OPENAI_CODEX model=fake-model-1 thinking=medium runtime=official';

/** An initialized project with only one ordinary agent, real Git state, and an empty task backlog. */
async function fixture(t, options = {}) {
    const { project: root, env, log } = await initializedProject(t, { discovery: true });
    const project = projectAt(root);
    const tasks = join(root, 'tasks');
    const configPath = join(root, 'ptbk.json');
    const agentPath = join(root, 'agents', 'developer.book');
    for (const name of await readdir(tasks)) if (name.endsWith('.book')) await rm(join(tasks, name));
    for (const name of await readdir(join(root, 'agents'))) if (name.endsWith('.book')) await rm(join(root, 'agents', name));
    const writeAgent = (goal, path = agentPath, name = 'Developer') =>
        writeFile(path, `AGENT ${name}\nPERSONA Project reviewer.\nGOAL ${goal}\n${model}\nCLOSED\n`);
    await writeAgent('Review the project when useful.');
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    config.updates = { ...config.updates, isAutoUpdateEnabled: false };
    config.learning = { ...config.learning, isEnabled: false };
    if (options.discovery !== undefined) config.discovery = { ...config.discovery, ...options.discovery };
    await writeFile(configPath, JSON.stringify(config, null, 4) + '\n');
    const commit = async () => {
        await git(root, ['add', '--all']);
        await git(root, ['commit', '-qm', 'Fixture project change']);
    };
    await commit();

    const open = async () => {
        const agenda = new Agenda({ project, mode: 'maintenance', instanceId: 'goal-discovery-fixture', env: { ...env, ...options.env }, cli: {}, persistent: false });
        await agenda.initialize();
        // Keep the real evaluator, discovery, execution and persistence; disable unrelated periodic maintenance.
        t.mock.method(agenda.updater, 'lookupIfDue', () => undefined);
        t.mock.method(agenda, 'maintainHarnesses', async () => undefined);
        t.mock.method(agenda, 'maintainPriceLists', () => undefined);
        t.mock.method(agenda, 'maybeStartReport', async () => undefined);
        t.after(() => agenda.stopWatching());
        return agenda;
    };
    return { open, root, tasks, log, commit, configPath, config, writeAgent };
}

test('goal discovery doubles the delay of empty enquiries, persists the round, caps it at a day, and resets after useful work', async (t) => {
    const { open } = await fixture(t);
    let agenda = await open();
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    assert.equal((await agenda.discoveryDue())?.normalized, agentKey);
    for (let round = 1; round <= 15; round++) {
        const delay = Math.min(DAY, MINUTE * 2 ** (round - 1));
        await agenda.recordDiscovery(agentKey, round === 2 ? 'failed' : 'no-work');
        const saved = (await agenda.state.readDiscovery()).agents[agentKey];
        assert.equal(saved.schedule?.rounds, round);
        assert.equal(Date.parse(saved.cooldownUntil), now + delay);
        assert.equal(Date.parse(saved.schedule.nextAt), now + delay);
        assert.equal(await agenda.discoveryDue(), undefined, 'the same conditions cannot cause immediate re-enquiry');
        // A new scheduler must use the persisted round and deadline rather than begin again at a minute.
        if (round === 5 || round === 12) agenda = await open();
        now += delay - 1;
        assert.equal(await agenda.discoveryDue(), undefined, 'no early model call');
        now += 1;
        assert.equal((await agenda.discoveryDue())?.normalized, agentKey, 'the next enquiry is due exactly on schedule');
    }

    await agenda.recordDiscovery(agentKey, 'work');
    const completed = (await agenda.state.readDiscovery()).agents[agentKey];
    assert.equal(completed.schedule, undefined);
    assert.equal(completed.cooldownUntil, undefined);
    assert.equal(await agenda.discoveryDue(), undefined, 'even successful enquiries have a minimum interval');
    await agenda.recordDiscovery(agentKey, 'no-work');
    const fresh = (await agenda.state.readDiscovery()).agents[agentKey];
    assert.equal(fresh.schedule?.rounds, 1);
    assert.equal(Date.parse(fresh.cooldownUntil), now + MINUTE);
});

test('goal discovery applies the new cadence to a legacy six-hour wait in an existing project', async (t) => {
    const { open } = await fixture(t);
    const agenda = await open();
    const last = Date.now() - 2 * MINUTE;
    await agenda.state.writeDiscovery({ agents: { [agentKey]: { lastAt: new Date(last).toISOString(), outcome: 'no-work', cooldownUntil: new Date(last + 6 * 60 * MINUTE).toISOString() } } });
    assert.equal((await agenda.discoveryDue())?.normalized, agentKey, 'the legacy wait is already due under the new cadence');
    await agenda.recordDiscovery(agentKey, 'no-work');
    const entry = (await agenda.state.readDiscovery()).agents[agentKey];
    assert.ok(entry.schedule);
    assert.equal(Date.parse(entry.schedule.nextAt) - Date.parse(entry.schedule.scheduledAt), 2 * MINUTE);
});

test('changed goals bring discovery forward after at least a minute and reset the next round', async (t) => {
    const { open, writeAgent, commit } = await fixture(t);
    const agenda = await open();
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    for (let round = 1; round <= 5; round++) {
        await agenda.recordDiscovery(agentKey, 'no-work');
        if (round < 5) now += MINUTE * 2 ** (round - 1);
    }
    await writeAgent('Review the current leads and identify a next authorized task.');
    await commit();
    await agenda.refreshContext();
    now += 10_000;
    assert.equal(await agenda.discoveryDue(), undefined, 'a burst of edits cannot force repeated enquiries');
    now += 50_000;
    assert.equal((await agenda.discoveryDue())?.normalized, agentKey, 'a meaningful goal change overrides the longer wait');
    await agenda.recordDiscovery(agentKey, 'no-work');
    const entry = (await agenda.state.readDiscovery()).agents[agentKey];
    assert.equal(entry.schedule?.rounds, 1);
    assert.equal(Date.parse(entry.schedule.nextAt), now + MINUTE);
});

test('the supervisor waits until the next due enquiry, including when its deadline elapses during evaluation', async (t) => {
    const { open } = await fixture(t);
    const agenda = await open();
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const waits = [];
    t.mock.method(agenda, 'wait', async (ms, view) => (waits.push({ ms, ...view }), 'elapsed'));
    await agenda.recordDiscovery(agentKey, 'no-work');
    await agenda.iteration();
    assert.equal(waits.at(-1)?.ms, MINUTE);
    assert.match(waits.at(-1).reason, /next goal enquiry/i);
    // The chosen deadline can elapse between checking eligibility and publishing the wait.
    const discoveryDue = agenda.discoveryDue.bind(agenda);
    t.mock.method(agenda, 'discoveryDue', async () => {
        const due = await discoveryDue();
        now += MINUTE;
        return due;
    });
    await agenda.iteration();
    assert.equal(waits.at(-1)?.ms, 1_000, 'an elapsed discovery deadline must not fall through to the ten-minute idle poll');
});

test('eligible ordinary agents have independent rounds and the least recently checked is chosen first', async (t) => {
    const { open, root, writeAgent, commit } = await fixture(t);
    await writeAgent('Review useful business tasks.', join(root, 'agents', 'sales.book'), 'Sales');
    await commit();
    const agenda = await open();
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const first = (await agenda.discoveryDue()).normalized;
    await agenda.recordDiscovery(first, 'no-work');
    now += 1_000;
    const second = (await agenda.discoveryDue()).normalized;
    assert.notEqual(first, second, 'another eligible agent is not blocked by the first agent cooldown');
    await agenda.recordDiscovery(second, 'no-work');
    assert.equal(await agenda.discoveryDue(), undefined);
    now += 2 * MINUTE;
    assert.equal((await agenda.discoveryDue()).normalized, first, 'the older enquiry is served first');
    await agenda.recordDiscovery(first, 'no-work');
    assert.equal((await agenda.discoveryDue()).normalized, second);
    const { agents } = await agenda.state.readDiscovery();
    assert.equal(agents[first].schedule.rounds, 2);
    assert.equal(agents[second].schedule.rounds, 1);
});

test('unstarted future or held work does not suppress discovery; opt-out and pause still do', async (t) => {
    const { open, tasks, configPath, config, commit } = await fixture(t);
    const agenda = await open();
    const launches = [];
    t.mock.method(agenda, 'launch', ({ label }) => (launches.push(label), true));
    const waits = [];
    t.mock.method(agenda, 'wait', async (ms, view) => (waits.push({ ms, ...view }), 'elapsed'));
    const backlog = join(tasks, 'future.book');
    await writeFile(backlog, `TASK Future report\nGOAL Prepare the report.\nTASK AGENT @Developer\nTASK AFTER 2099-01-01\n${model}\n`);
    await commit();
    await agenda.iteration();
    assert.deepEqual(launches.splice(0), ['Goal enquiry of Developer'], 'future work does not reserve an agent');
    await writeFile(backlog, `TASK Held work\nGOAL Prepare the report.\nTASK AGENT @Developer\nTASK STATUS not-ready\n${model}\n`);
    await commit();
    await agenda.iteration();
    assert.deepEqual(launches.splice(0), ['Goal enquiry of Developer'], 'held work does not reserve an agent');
    await rm(backlog);
    await writeFile(configPath, JSON.stringify({ ...config, discovery: { isEnabled: false } }, null, 4) + '\n');
    await commit();
    await agenda.iteration();
    assert.deepEqual(launches, [], 'an explicit opt-out remains respected');
    await writeFile(configPath, JSON.stringify({ ...config, discovery: { isEnabled: true } }, null, 4) + '\n');
    await commit();
    t.mock.getter(agenda, 'pauseActive', () => true);
    await agenda.iteration();
    assert.deepEqual(launches, [], 'no automatic enquiry may start during pause');
});

test('an already-queued discovery task records its outcome through the ordinary execution path', { timeout: 60_000 }, async (t) => {
    const { open, tasks, log, commit } = await fixture(t);
    const path = join(tasks, 'queued-enquiry.book');
    await writeFile(path, `TASK Queued goal enquiry\nGOAL Decide whether more work is useful.\nTASK AGENT @Developer\nTASK ORIGIN goal discovery\n${model}\n`);
    await commit();
    const agenda = await open();
    t.mock.method(agenda, 'wait', async () => 'elapsed');
    await agenda.iteration();
    await agenda.untilUnitFinishes();
    assert.match(await readFile(path, 'utf8'), /^TASK DONE /m);
    const entry = (await agenda.state.readDiscovery()).agents[agentKey];
    assert.equal(entry?.outcome, 'no-work');
    assert.equal(entry.schedule?.rounds, 1, 'completion establishes the first cooldown even if its original discovery unit was interrupted');
    assert.equal(Date.parse(entry.schedule.nextAt) - Date.parse(entry.schedule.scheduledAt), MINUTE);
    await agenda.iteration();
    const turns = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(turns.filter((turn) => turn.discovery).length, 1, 'the ordinary path did not silently trigger another immediate enquiry');
});

test('an authorized task discovered by the fake harness is committed and executed by subsequent scheduler iterations', { timeout: 60_000 }, async (t) => {
    const { open, root, tasks, log } = await fixture(t, { env: { FAKE_CODEX_DISCOVERY_WORK: '1' } });
    const agenda = await open();
    t.mock.method(agenda, 'wait', async () => 'elapsed');
    await agenda.iteration();
    await agenda.untilUnitFinishes();
    const entry = (await agenda.state.readDiscovery()).agents[agentKey];
    assert.equal(entry?.outcome, 'work');
    assert.equal(entry?.cooldownUntil, undefined);
    const task = join(tasks, 'goal-follow-up.book');
    assert.doesNotMatch(await readFile(task, 'utf8'), /^TASK DONE /m, 'enquiry records work and leaves execution to the scheduler');
    await agenda.iteration();
    await agenda.untilUnitFinishes();
    assert.match(await readFile(task, 'utf8'), /^TASK DONE /m);
    const turns = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(turns.filter((turn) => turn.discovery).length, 1, 'one goal enquiry created the work');
    assert.equal(turns.filter((turn) => /^Discovered project review/.test(turn.title) && !turn.assignment && !turn.learning).length, 1, 'new work was picked up by the ordinary task lifecycle');
    assert.ok((await messages(root)).some((message) => /^Task-Name: Discovered project review/m.test(message)), 'normal completion has a Git result');
});

test('a live claim reserves only its own agent, and ready work takes priority over discovery', async (t) => {
    const { open, root, tasks, writeAgent, commit } = await fixture(t);
    await writeAgent('Find useful sales work.', join(root, 'agents', 'sales.book'), 'Sales');
    await writeFile(join(tasks, 'normal.book'), `TASK Ordinary work
GOAL Work on the ordinary task.
TASK AGENT @Developer
${model}
`);
    await commit();
    const agenda = await open();
    const launches = [];
    t.mock.method(agenda, 'launch', (input) => {
        launches.push(input.label);
        agenda.registerUnit({ ...input, id: String(launches.length), kind: 'task' });
        return true;
    });
    t.mock.method(agenda, 'wait', async () => 'elapsed');
    await agenda.iteration();
    assert.deepEqual(launches, ['Ordinary work']);
    await agenda.iteration();
    assert.deepEqual(launches, ['Ordinary work', 'Goal enquiry of Sales']);
    await agenda.iteration();
    assert.equal(launches.length, 2, 'one active enquiry and no duplicate claim');
});

test('passive scheduler status never performs evaluation or launches work', async (t) => {
    const { open } = await fixture(t);
    const agenda = await open();
    const now = Date.now();
    t.mock.method(Date, 'now', () => now);
    await agenda.recordDiscovery(agentKey, 'no-work');
    t.mock.method(agenda, 'wait', async (_ms, view) => { agenda.waitView = view; return 'elapsed'; });
    await agenda.iteration();
    const evaluate = t.mock.method(agenda, 'evaluate', () => { throw new Error('must not evaluate'); });
    const launch = t.mock.method(agenda, 'launch', () => { throw new Error('must not launch'); });
    const before = await agenda.state.readDiscovery();
    assert.deepEqual(agenda.schedulerStatus(), { state: 'waiting-for-goals', nextGoalAt: new Date(now + MINUTE).toISOString(), nextTaskAt: null });
    assert.deepEqual(await agenda.state.readDiscovery(), before);
    assert.equal(evaluate.mock.callCount(), 0);
    assert.equal(launch.mock.callCount(), 0);
    t.mock.getter(agenda, 'pauseActive', () => true);
    assert.deepEqual(agenda.schedulerStatus(), { state: 'paused', nextGoalAt: null, nextTaskAt: null });
});
