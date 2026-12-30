import { execFile } from 'node:child_process';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

/** The deployment and signing credentials stay in their existing GitHub Actions environments. */
const repository = 'webgptorg/app';
const apiVersion = '2026-03-10';
const root = fileURLToPath(new URL('..', import.meta.url));
const execute = promisify(execFile);
const interval = 30_000;
const timeout = 12 * 60 * 60_000;
const commitPattern = /^[a-f0-9]{40}$/;

/** Required live deployment steps, not just an overall green (possibly skipped) workflow. */
export const appWorkflows = [
    {
        file: 'ui-staging.yml', name: 'Signed project UI (Relay)', inputs: ['-F', 'inputs[dry_run]=false'],
        job: 'publish', steps: ['Verify the signatures, log, archive and revocations', 'Publish to the staging bucket', 'Download and verify the public release'],
    },
    {
        file: 'deploy-dashboard.yml', name: 'Dashboard (app.ptbk.io)', inputs: [],
        // app.ptbk.io is currently the staging Worker; do not activate the separate production environment.
        job: 'staging', steps: ['Deploy the Worker and its assets', 'Smoke test'],
    },
];

/** An exact dispatch must be for the main commit, repository and existing workflow that we requested. */
export function assertRun(run, id, workflow, sha) {
    if (run?.id !== id || ![`.github/workflows/${workflow.file}`, `.github/workflows/${workflow.file}@main`, `.github/workflows/${workflow.file}@refs/heads/main`].includes(run.path) || run.event !== 'workflow_dispatch' || run.head_branch !== 'main' || run.head_repository?.full_name !== repository || run.head_sha !== sha) {
        throw new Error(`${workflow.name}: run ${id} is not the expected dispatch for App main ${sha}. Retry against the current main; no other run is treated as success.`);
    }
}

/** A green workflow with skipped deployment, disabled switches, dry run, or superseded plan is not a release. */
export function deploymentSucceeded(workflow, run, jobs) {
    if (run.status !== 'completed' || run.conclusion !== 'success') return false;
    const job = jobs.find((candidate) => candidate.name === workflow.job);
    return job?.conclusion === 'success' && workflow.steps.every((name) => job.steps?.some((step) => step.name === name && step.conclusion === 'success'));
}

/** Require the exact green push CI used by the signed UI release coordinator. */
export async function waitForMainCI(sha, { main, ciRuns, now, wait, log, timeoutMs = timeout }) {
    const started = now();
    let last;
    for (;;) {
        if (await main() !== sha) throw new Error('App main advanced while waiting for CI. Retry the release command against the new main.');
        const run = (await ciRuns(sha)).find((candidate) => candidate.head_sha === sha && candidate.head_branch === 'main' && candidate.event === 'push' && candidate.head_repository?.full_name === repository);
        const status = run ? `${run.status}${run.conclusion ? ` (${run.conclusion})` : ''}` : 'not queued yet';
        if (status !== last) log(`App main CI: ${status}${run ? ` (${run.html_url})` : ''}`);
        last = status;
        if (run?.status === 'completed') {
            if (run.conclusion !== 'success') throw new Error(`App main CI did not pass: ${run.html_url}. Fix or rerun that CI before publishing the web App.`);
            return;
        }
        if (now() - started >= timeoutMs) throw new Error('Timed out waiting for App main CI.');
        await wait(interval);
    }
}

/** Wait for the returned run ID; never infer success from a different concurrent Actions run. */
export async function waitForDeployment(workflow, id, sha, { readRun, readJobs, now, wait, log, timeoutMs = timeout }) {
    const started = now();
    let last;
    for (;;) {
        const run = await readRun(id);
        assertRun(run, id, workflow, sha);
        if (last !== run.status) log(`${workflow.name}: ${run.status} (${run.html_url})`);
        last = run.status;
        if (run.status === 'completed') {
            if (!deploymentSucceeded(workflow, run, await readJobs(id))) {
                throw new Error(`${workflow.name} did not publish and verify a live deployment (${run.html_url}). Check the workflow and deployment switches; retry without bumping the engine version.`);
            }
            log(`${workflow.name}: published and smoke-tested ${sha.slice(0, 12)} (${run.html_url}).`);
            return run;
        }
        if (now() - started >= timeoutMs) throw new Error(`${workflow.name}: timed out (${run.html_url}). The workflow can continue; retry to resume watching it.`);
        await wait(interval);
    }
}

/** Dispatch both existing workflows and record their exact IDs so an interrupted/retried command does not cut another UI release. */
export async function publishApp(sha, receipt, { main, dispatch, readRun, readJobs, save, ...clock }) {
    const current = receipt?.sha === sha ? { sha, runs: { ...receipt.runs } } : { sha, runs: {} };
    const pending = [];
    const problems = [];
    for (const workflow of appWorkflows) {
        try {
            let id = current.runs[workflow.file];
            if (id !== undefined) {
                if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid saved workflow run ID.');
                const prior = await readRun(id);
                assertRun(prior, id, workflow, sha);
                // A failed/disabled/skipped release is rerun with a fresh immutable UI version if necessary.
                if (prior.status === 'completed' && !deploymentSucceeded(workflow, prior, await readJobs(id))) id = undefined;
            }
            if (id === undefined) {
                if (await main() !== sha) throw new Error('App main advanced before dispatch. Retry against the new main.');
                id = await dispatch(workflow);
                if (!Number.isSafeInteger(id) || id <= 0) throw new Error('The dispatch did not return a workflow run ID; inspect Actions before retrying.');
                current.runs[workflow.file] = id;
                await save(current);
            }
            pending.push({ workflow, id });
        } catch (error) { problems.push(`${workflow.name}: ${error.message}`); }
    }
    const results = await Promise.allSettled(pending.map(({ workflow, id }) => waitForDeployment(workflow, id, sha, { readRun, readJobs, ...clock })));
    for (const result of results) if (result.status === 'rejected') problems.push(result.reason.message);
    if (problems.length) throw new Error(`App release incomplete:\n${problems.map((problem) => `- ${problem}`).join('\n')}`);
    return current;
}

/** Run authenticated GitHub CLI calls without putting any token in command arguments or logs. */
async function gh(args) {
    const { stdout } = await execute('gh', ['api', '--hostname', 'github.com', '-H', `X-GitHub-Api-Version: ${apiVersion}`, ...args], { cwd: root, timeout: 60_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
    return JSON.parse(stdout);
}

/** Read the only main ref the signing/deployment workflows are allowed to use. */
async function mainCommit() {
    const sha = (await gh([`repos/${repository}/git/ref/heads/main`])).object?.sha;
    if (!commitPattern.test(sha ?? '')) throw new Error('Cannot resolve App main commit.');
    return sha;
}

/** Check the CLI and workflow availability before the prerelease number is consumed. */
async function preflight() {
    await mainCommit();
    for (const workflow of appWorkflows) {
        const definition = await gh([`repos/${repository}/actions/workflows/${workflow.file}`]);
        if (definition.state !== 'active') throw new Error(`${workflow.name} workflow is not enabled.`);
    }
}

/** Use Git's private metadata directory for retry state, not the tracked release tree. */
async function receiptPath(version) {
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error('Invalid release version.');
    const { stdout } = await execute('git', ['rev-parse', '--git-path', `ptbk-app-releases/${version}.json`], { cwd: root });
    return resolve(root, stdout.trim());
}

/** Maintainer-only publishing; normal engine installation and background update paths are unchanged. */
async function main() {
    await preflight();
    if (process.argv.includes('--preflight')) return;
    const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    const sha = await mainCommit();
    const path = await receiptPath(version);
    const clock = { now: () => Date.now(), wait: (ms) => new Promise((done) => setTimeout(done, ms)), log: (message) => process.stdout.write(`${new Date().toLocaleTimeString()} ${message}\n`) };
    // Avoid dispatching a dashboard from a main whose required signed UI publication would already be refused.
    await waitForMainCI(sha, { ...clock, main: mainCommit, ciRuns: async (target) => (await gh([`repos/${repository}/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${target}&per_page=20`])).workflow_runs });
    await mkdir(dirname(path), { recursive: true });
    const lockPath = `${path}.lock`;
    let lock;
    try { lock = await open(lockPath, 'wx'); }
    catch (error) {
        if (error.code === 'EEXIST') throw new Error(`Another App release command owns ${lockPath}. Retry when it exits; remove a stale lock only after checking no publisher is running.`);
        throw error;
    }
    try {
        await lock.writeFile(`${process.pid}\n`);
        const receipt = await readFile(path, 'utf8').then(JSON.parse, (error) => { if (error.code === 'ENOENT') return undefined; throw error; });
        await publishApp(sha, receipt, {
            ...clock, main: mainCommit,
            dispatch: async (workflow) => {
                // API 2026-03-10 returns the actual new run ID, unlike legacy 204-only dispatches.
                const result = await gh(['--method', 'POST', `repos/${repository}/actions/workflows/${workflow.file}/dispatches`, '-f', 'ref=main', ...workflow.inputs]);
                return result.workflow_run_id;
            },
            readRun: (id) => gh([`repos/${repository}/actions/runs/${id}`]),
            readJobs: async (id) => (await gh([`repos/${repository}/actions/runs/${id}/jobs?filter=latest&per_page=100`])).jobs,
            save: async (value) => {
                const temporary = `${path}.${process.pid}.tmp`;
                await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
                await rename(temporary, path);
            },
        });
        clock.log('Web App publication verified. Engines using automatic UI updates adopt the signed bundle on their normal check and safety delay; pinned/manual policies stay unchanged.');
    } finally { await lock.close(); await rm(lockPath, { force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main().catch((error) => { process.stderr.write(`Web App release incomplete: ${error.message}\n`); process.exitCode = 1; });
}
