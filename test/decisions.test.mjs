import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Agenda } from '../dist/engine/agenda.js';
import { projectAt } from '../dist/project/workspace.js';
import { parkedReadiness } from '../dist/engine/state.js';
import { DECISION_WAIT } from '../dist/tasks/eligibility.js';
import { DecisionStore } from '../dist/decisions/store.js';
import { committed, drive, initializedProject, ptbk } from './helpers.mjs';

const actor = { id: 'human-1', name: 'Test human', via: 'cli' };
const options = [
    { key: 'a', label: 'Use A', detail: 'First option' },
    { key: 'b', label: 'Use B', detail: 'Second option' },
];
const request = (context, impact = 1) => ({
    title: 'Example choice',
    summary: 'Choose a route',
    context,
    options,
    impact,
    impactReason: 'Fixture estimate',
    topic: 'same narrowly defined route',
});

test('decision Books persist human attribution and revisions; history and low-impact precedent survive reload', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'ptbk-decision-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    let store = new DecisionStore({ root });
    for (let i = 0; i < 3; i++) {
        const { decision } = await store.request({ agent: 'Developer', task: 'Fixture task' }, request('Example ' + i));
        assert.ok(decision);
        assert.equal(await store.settled([decision.name]), false);
        assert.ok(await store.actionBlocker('Fixture task', ''));
        assert.equal(
            (await store.request({ agent: 'Developer', task: 'Other task' }, request('Example ' + i))).decision.name,
            decision.name,
        );
        const latest = await store.get(decision.name);
        await assert.rejects(
            () =>
                store.mutate(
                    { name: decision.name, revision: decision.revision, kind: 'answer', choices: ['a'] },
                    actor,
                ),
            /changed/i,
        );
        const answered = await store.mutate(
            { name: latest.name, revision: latest.revision, kind: 'answer', choices: ['a'] },
            actor,
        );
        assert.equal(answered.resolution.actor.id, actor.id);
        assert.equal(answered.resolution.future, true);
        store = new DecisionStore({ root });
        assert.equal(await store.settled([answered.name]), true);
    }
    const automatic = await store.request({ agent: 'Developer' }, request('Another example'));
    assert.match(automatic.autonomous, /Use A/);
    assert.equal((await store.list()).length, 3);
    const high = await store.request({ agent: 'Developer' }, request('High impact', 4));
    assert.equal(high.decision.status, 'pending');
    const revoked = await store.mutate(
        { name: high.decision.name, revision: high.decision.revision, kind: 'revoke' },
        actor,
    );
    assert.equal(revoked.status, 'revoked');
    assert.match(await store.feedback([revoked.name]), /no approval/);
});

test('real project scheduler: MCP escalation checkpoints only the dependent task; independent work finishes, CLI answer survives restart', async (t) => {
    const { project, env } = await initializedProject(t);
    const store = new DecisionStore({ root: project });
    for (const [title, agent] of [
        ['DECISION_FIXTURE missing evidence', 'Developer'],
        ['Independent fixture task', 'Planner'],
    ]) {
        const result = await ptbk(['add', title, '--agent', agent, '--priority', '9', '--raw'], { cwd: project, env });
        assert.equal(result.code, 0, result.output);
    }
    const first = await drive(
        project,
        env,
        async () =>
            (await store.list()).some((item) => item.status === 'pending') &&
            Boolean(await committed(project, 'Independent fixture task')),
        { message: 'pending decision while independent work finishes', timeoutMs: 120_000 },
    );
    assert.equal(first.code, 0, first.output);
    assert.equal(await committed(project, 'DECISION_FIXTURE missing evidence'), undefined);
    assert.equal((await readdir(join(project, 'decisions'))).length, 1);
    const [item] = await store.list();
    let answered = false;
    const second = await drive(
        project,
        env,
        async () => {
            if (!answered) {
                const result = await ptbk(['decisions', item.name, 'wait', '--raw'], { cwd: project, env });
                answered = result.code === 0;
            }
            return answered && Boolean(await committed(project, 'DECISION_FIXTURE missing evidence'));
        },
        { message: 'CLI decision and resumed task result', timeoutMs: 120_000 },
    );
    assert.equal(second.code, 0, second.output);
    assert.equal((await store.get(item.name)).resolution.actor.via, 'cli');
});

test('project checkpoint: a decision reserves only the affected task and wakes/resumes its original run', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'ptbk-decision-checkpoint-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const agenda = new Agenda({
        project: projectAt(root),
        mode: 'maintenance',
        instanceId: 'decision-in-process',
        env: process.env,
        cli: {},
        persistent: false,
    });
    const { decision } = await agenda.decisions.request(
        { agent: 'Developer', task: 'Fixture task' },
        request('Checkpoint test', 4),
    );
    const record = {
        runId: 'fixture-decision',
        taskKey: 'fixturetask',
        taskTitle: 'Fixture task',
        taskRef: '{Fixture task}',
        sourcePath: 'tasks/fixture.book',
        phase: 'awaiting-user',
        waitingDecisions: [decision.name],
        startedAt: new Date().toISOString(),
        preSnapshot: {},
    };
    await agenda.state.park(record);
    const readiness = parkedReadiness(await agenda.state.readParked());
    assert.equal(readiness.awaitingUser.get('fixturetask'), DECISION_WAIT);
    assert.equal(readiness.awaitingUser.has('independenttask'), false);
    agenda.repositoryRoot = root;
    t.mock.method(agenda, 'readQueue', async () => ({ tasks: [] }));
    t.mock.method(agenda, 'closedTaskReason', async () => undefined);
    t.mock.method(agenda, 'resumedPreSnapshot', async () => ({}));
    assert.equal(await agenda.resumeParked(), false);
    const waiting = agenda.wait(60_000, { kind: 'idle', reason: 'decision fixture', skippable: false });
    try {
        await agenda.mutateDecision(
            { name: decision.name, revision: decision.revision, kind: 'answer', choices: ['a'] },
            actor,
        );
        assert.equal(await waiting, 'woken');
    } finally {
        agenda.wake();
    }
    assert.equal(await agenda.resumeParked(), true);
    assert.equal((await agenda.state.readParked()).length, 0);
    const resumed = await agenda.state.readActive(record.runId);
    assert.equal(resumed.runId, record.runId);
    assert.match(await agenda.decisions.feedback(resumed.waitingDecisions), /Use A/);
});

test('project-wide autonomy, explicit rules, suspension, expiry and aggregate risk', async t => {
    const root = await mkdtemp(join(tmpdir(), 'ptbk-policy-'));
    t.after(() => rm(root, {recursive:true,force:true}));
    const store = new DecisionStore({root, policy:()=>({mode:'autonomous',lowImpact:3,highImpact:4,sampleSize:2}), activityImpact: async()=>4.2});
    const first = (await store.request({agent:'A'},request('case one',2))).decision;
    const saved = await store.mutate({name:first.name,revision:first.revision,kind:'answer',choices:['a'],rule:'Use A for this exact route.'},actor);
    assert.ok((await store.request({agent:'B'},request('case two',2))).autonomous);
    assert.equal((await store.request({agent:'B'}, {...request('batch',1),activities:['act-one']})).decision.impact,4.2);
    await assert.rejects(() => store.review({agent:'B'},saved.name,saved.revision,'suspend','Stale'), /cannot/);
    const suspended = await store.review({agent:'Teacher'},saved.name,saved.revision,'suspend','Stale');
    assert.equal(suspended.suspended,true);
    assert.equal(suspended.history.length,1);
    assert.equal(suspended.resolution.actor.id,actor.id);
    assert.ok((await store.request({agent:'B'},request('case three',2))).decision);
    const pending = (await store.request({agent:'A'},request('withdraw me',5))).decision;
    const withdrawn = await store.review({agent:'A'},pending.name,pending.revision,'withdraw','No longer necessary');
    assert.equal(withdrawn.status,'revoked');
    assert.equal(withdrawn.history.length,0);
    const next = await store.mutate({name:suspended.name,revision:suspended.revision,kind:'answer',choices:['a'],rule:'Old rule',expiresAt:'2000-01-01T00:00:00Z'},actor);
    assert.equal(next.suspended,false);
    assert.ok((await store.request({agent:'B'},request('expired rule',2))).decision);
});

test('human supersession replaces only named precedent; a rejected successor cannot resurrect the former rule', async t => {
    const root = await mkdtemp(join(tmpdir(), 'ptbk-supersession-'));
    t.after(() => rm(root,{recursive:true,force:true}));
    const store = new DecisionStore({root});
    const old = (await store.request({agent:'@A'},request('first'))).decision;
    const approved = await store.mutate({name:old.name,revision:old.revision,kind:'answer',choices:['a'],rule:'Use A'},actor);
    const next = (await store.request({agent:'B'},request('high impact',4))).decision;
    const revised = await store.mutate({name:next.name,revision:next.revision,kind:'answer',choices:['b'],rule:'Use B',supersedes:[approved.name]},actor);
    assert.deepEqual(revised.resolution.supersedes,[approved.name]);
    assert.doesNotMatch(await store.contextFor('C'),/Use A/);
    await store.mutate({name:revised.name,revision:revised.revision,kind:'revoke'},actor);
    assert.doesNotMatch(await store.contextFor('C'),/Use A/);
    assert.ok((await store.request({agent:'C'},request('new'))).decision);
});

test('effective decision autonomy presets and overrides use project configuration', async () => {
    const {decisionPolicyOf,cumulativeImpact} = await import('../dist/decisions/policy.js');
    assert.deepEqual(decisionPolicyOf({}),{mode:'balanced',lowImpact:2,highImpact:3,sampleSize:3});
    assert.deepEqual(decisionPolicyOf({'decisionAutonomy.mode':'cautious'}),{mode:'cautious',lowImpact:1,highImpact:2,sampleSize:5});
    assert.deepEqual(decisionPolicyOf({'decisionAutonomy.mode':'autonomous','decisionAutonomy.sampleSize':4}),{mode:'autonomous',lowImpact:3,highImpact:4,sampleSize:4});
    assert.equal(decisionPolicyOf({'decisionAutonomy.lowImpact':5,'decisionAutonomy.highImpact':1}).highImpact,0);
    assert.equal(cumulativeImpact([1,null]),null);
});
