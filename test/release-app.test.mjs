import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appWorkflows, assertRun, deploymentSucceeded, publishApp, waitForDeployment, waitForMainCI } from '../scripts/release-app.mjs';
import { updateAll } from '../scripts/update-local-all.mjs';

const sha = 'a'.repeat(40);
const [ui, dashboard] = appWorkflows;
/** Exact Actions run identity. */
function run(workflow, id, fields = {}) {
    return { id, path: `.github/workflows/${workflow.file}`, event: 'workflow_dispatch', head_branch: 'main', head_repository: { full_name: 'webgptorg/app' }, head_sha: sha, status: 'completed', conclusion: 'success', html_url: `run/${id}`, ...fields };
}
/** An overall successful workflow only counts if the intended deployment and all its verification steps ran. */
function jobs(workflow, fields = {}) {
    return [{ name: workflow.job, conclusion: 'success', steps: workflow.steps.map((name) => ({ name, conclusion: 'success' })), ...fields }];
}
/** Deterministic clock for bounded waiting. */
function clock() {
    let time = 0;
    return { now: () => time, wait: async (ms) => { time += ms; }, log: () => {} };
}

test('requires exact app main push CI, not a green PR or a different commit', async () => {
    const good = run({ file: 'ci.yml' }, 7, { event: 'push' });
    const base = { main: async () => sha, ...clock() };
    await waitForMainCI(sha, { ...base, ciRuns: async () => [good] });
    await assert.rejects(waitForMainCI(sha, { ...base, ciRuns: async () => [{ ...good, conclusion: 'failure' }] }), /CI did not pass/);
    await assert.rejects(waitForMainCI(sha, { ...base, ciRuns: async () => [{ ...good, event: 'pull_request' }], timeoutMs: 30_000 }), /Timed out/);
    await assert.rejects(waitForMainCI(sha, { ...base, main: async () => 'b'.repeat(40), ciRuns: async () => [good] }), /main advanced/);
});

test('uses the real workflow dispatch ID and refuses mismatched run identity', () => {
    const exact = run(ui, 10);
    assert.doesNotThrow(() => assertRun(exact, 10, ui, sha));
    assert.doesNotThrow(() => assertRun({ ...exact, path: `${exact.path}@refs/heads/main` }, 10, ui, sha));
    for (const fields of [{ id: 11 }, { head_sha: 'b'.repeat(40) }, { head_branch: 'feature' }, { event: 'push' }, { path: '.github/workflows/other.yml' }, { head_repository: { full_name: 'somewhere/else' } }]) {
        assert.throws(() => assertRun({ ...exact, ...fields }, 10, ui, sha), /not the expected dispatch/);
    }
});

test('green skipped, dry-run, or unsuccessful deployments never count as a published App', async () => {
    for (const workflow of appWorkflows) {
        const exact = run(workflow, 10);
        assert.equal(deploymentSucceeded(workflow, exact, jobs(workflow)), true);
        assert.equal(deploymentSucceeded(workflow, exact, jobs(workflow, { conclusion: 'skipped' })), false);
        const partial = jobs(workflow);
        partial[0].steps.at(-1).conclusion = 'skipped';
        assert.equal(deploymentSucceeded(workflow, exact, partial), false);
        await assert.rejects(waitForDeployment(workflow, 10, sha, { ...clock(), readRun: async () => exact, readJobs: async () => partial }), /did not publish and verify/);
    }
});

test('dispatches signed UI with dry_run=false and dashboard on main; saves IDs and resumes successful runs', async () => {
    const dispatched = [];
    const saved = [];
    const executions = new Map();
    const deps = {
        ...clock(), main: async () => sha,
        dispatch: async (workflow) => { dispatched.push(workflow); const id = dispatched.length; executions.set(id, workflow); return id; },
        readRun: async (id) => run(executions.get(id), id), readJobs: async (id) => jobs(executions.get(id)),
        save: async (receipt) => saved.push(structuredClone(receipt)),
    };
    const receipt = await publishApp(sha, undefined, deps);
    assert.deepEqual(dispatched.map(({ file, inputs }) => [file, inputs]), [['ui-staging.yml', ['-F', 'inputs[dry_run]=false']], ['deploy-dashboard.yml', []]]);
    assert.deepEqual(receipt.runs, { 'ui-staging.yml': 1, 'deploy-dashboard.yml': 2 });
    assert.deepEqual(saved.at(-1), receipt);
    await publishApp(sha, receipt, deps);
    assert.equal(dispatched.length, 2);
    deps.readJobs = async (id) => jobs(executions.get(id), id === 1 ? { conclusion: 'skipped' } : {});
    const retry = await publishApp(sha, receipt, deps);
    assert.deepEqual(retry.runs, { 'ui-staging.yml': 3, 'deploy-dashboard.yml': 2 });
    assert.equal(dispatched.at(-1), ui);
});

test('a failed signed UI dispatch does not prevent the independent live dashboard release', async () => {
    const saved = [];
    let dashboardWatched = false;
    await assert.rejects(publishApp(sha, undefined, {
        ...clock(), main: async () => sha, dispatch: async (workflow) => { if (workflow === ui) throw new Error('dispatch denied'); return 2; },
        save: async (value) => saved.push(structuredClone(value)), readRun: async (id) => { dashboardWatched = true; return run(dashboard, id); }, readJobs: async () => jobs(dashboard),
    }), /dispatch denied/);
    assert.equal(dashboardWatched, true);
    assert.deepEqual(saved[0].runs, { 'deploy-dashboard.yml': 2 });
});

test('updates local engine and desktop despite a web failure, and publishes web despite engine failure', async () => {
    const actions = [];
    await assert.rejects(updateAll({ releaseApp: async () => { throw new Error('CI red'); }, updateEngines: async () => actions.push('engine'), updateDesktop: async () => actions.push('desktop'), log: () => {} }), /CI red/);
    assert.deepEqual(actions, ['engine', 'desktop']);
    await assert.rejects(updateAll({ releaseApp: async () => actions.push('web'), updateEngines: async () => { throw new Error('npm failed'); }, updateDesktop: async () => actions.push('unexpected desktop'), log: () => {} }), /npm failed/);
    assert.deepEqual(actions, ['engine', 'desktop', 'web']);
});
