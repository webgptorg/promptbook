import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { awaitCommitCheck, githubApi } from '../scripts/await-commit-check.mjs';
import { findKnownEngineCheckFailure } from '../scripts/known-check-failure.mjs';
import { selectTestShard } from '../scripts/test.mjs';
import { isAlreadyPublished } from '../scripts/verify-published.mjs';
import { ROOT } from './helpers.mjs';

/** Reads the `scripts` of the package.json in `directory` (relative to the repository root). */
async function scriptsOf(directory) {
    return JSON.parse(await readFile(join(ROOT, directory, 'package.json'), 'utf8')).scripts ?? {};
}

test('every npm script that a GitHub workflow runs exists in the package it targets', async () => {
    // A stale merge once dropped `test:browser` from package.json: every release then failed in the native-browser
    // job with "Missing script", long after the change that caused it.
    const workflows = (await readdir(join(ROOT, '.github', 'workflows'))).filter((name) => name.endsWith('.yml'));
    assert.ok(workflows.includes('publish.yml') && workflows.includes('check.yml'));
    let references = 0;
    for (const workflow of workflows) {
        const content = await readFile(join(ROOT, '.github', 'workflows', workflow), 'utf8');
        for (const [, prefix = '.', command, script] of content.matchAll(/\bnpm (?:--prefix ([\w./-]+) )?(run|test)\b(?: ([\w:.-]+))?/g)) {
            const name = command === 'test' ? 'test' : script;
            assert.ok(name, `${workflow}: \`npm run\` without a script name`);
            assert.ok(Object.hasOwn(await scriptsOf(prefix), name), `${workflow} runs the missing npm script "${name}" of ${join(prefix, 'package.json')}`);
            references++;
        }
    }
    assert.ok(references > 10, 'the workflows were actually inspected');
});

test('every script and test file that a root npm script starts with node exists', async () => {
    for (const [name, command] of Object.entries(await scriptsOf('.'))) {
        for (const [, file] of command.matchAll(/(?:^|\s)((?:scripts|test|extensions)\/[\w./-]+\.m?js)\b/g)) {
            assert.ok(existsSync(join(ROOT, file)), `npm script "${name}" references the missing file ${file}`);
        }
    }
});

test('a repeated release publication recognizes the exact version npm already serves and is never confused by other errors', async () => {
    const release = { version: '1.2.3-4', tag: 'latest' };
    const served = { version: '1.2.3-4', 'dist.tarball': 'https://registry.npmjs.org/ptbk/-/ptbk-1.2.3-4.tgz', 'dist.integrity': 'sha512-AAAA', 'dist-tags': {} };
    const npmError = (code) => Object.assign(new Error(`npm error code ${code}`), { stderr: `npm error code ${code}` });
    assert.equal(await isAlreadyPublished(release, { readMetadata: async () => served }), true);
    assert.equal(await isAlreadyPublished(release, { readMetadata: async () => { throw npmError('E404'); } }), false);
    await assert.rejects(isAlreadyPublished(release, { readMetadata: async () => { throw npmError('E401'); } }), /E401/, 'an authentication failure is not "not published"');
    await assert.rejects(isAlreadyPublished(release, { readMetadata: async () => ({ ...served, 'dist.tarball': 'https://example.test/other.tgz' }) }), /tarball/, 'a different artifact is never accepted as this release');
});

test('the sharded test suite runs every test file exactly once, in shards of similar duration', async () => {
    const files = (await readdir(join(ROOT, 'test'))).filter((name) => name.endsWith('.test.mjs')).sort().map((name) => `test/${name}`);
    const durations = JSON.parse(await readFile(join(ROOT, 'scripts', 'test-durations.json'), 'utf8'));
    for (const file of Object.keys(durations)) assert.ok(files.includes(file), `scripts/test-durations.json lists the missing test file ${file}`);
    for (const count of [1, 2, 4]) {
        const shards = Array.from({ length: count }, (_, index) => selectTestShard(files, { index: index + 1, count, durations }));
        assert.deepEqual(shards.flat().sort(), files, `${count} shards together run every file once`);
        const totals = shards.map((shard) => shard.reduce((sum, file) => sum + (durations[file] ?? 0), 0));
        assert.ok(Math.max(...totals) - Math.min(...totals) <= Math.max(...Object.values(durations)), `${count} shards are balanced: ${totals}`);
    }
    const headStart = 300;
    const withHeadStart = Array.from({ length: 5 }, (_, index) => selectTestShard(files, { index: index + 1, count: 5, durations, headStart }));
    assert.deepEqual(withHeadStart.flat().sort(), files, 'a head start keeps every file in exactly one shard');
    const testSeconds = withHeadStart.map((shard) => shard.reduce((sum, file) => sum + (durations[file] ?? 0), 0));
    assert.ok(testSeconds[0] < Math.min(...testSeconds.slice(1)), `the first shard, which does other work too, gets fewer tests: ${testSeconds}`);
});

test('a publication reuses only a passing check run of its exact commit, re-runs a failed one once, releases the engine when only desktop jobs failed, and otherwise validates the tag itself', async () => {
    /** Simulates the runs the API lists over time; each poll advances the clock by the requested pause. */
    const scenario = async (timeline, options = {}, jobs = []) => {
        let clock = 0;
        let poll = 0;
        const reruns = [];
        const result = await awaitCommitCheck({
            listRuns: async () => structuredClone(timeline[Math.min(poll++, timeline.length - 1)]),
            listJobs: async () => structuredClone(jobs),
            rerunFailedJobs: async (id) => { reruns.push(id); },
            sleep: async (ms) => { clock += ms; },
            now: () => clock,
            ...options,
        });
        return { ...result, reruns };
    };
    const run = (id, status, conclusion = null, { created_at = '2026-11-19T12:00:00Z', run_attempt = 1 } = {}) => ({ id, status, conclusion, created_at, run_attempt, html_url: `https://example.test/runs/${id}` });
    const unusable = { passed: false, desktop: false, failed: false, runId: undefined, reruns: [] };
    assert.deepEqual(await scenario([[], [run(7, 'queued')], [run(7, 'in_progress')], [run(7, 'completed', 'success')]]), { passed: true, desktop: true, failed: false, runId: '7', reruns: [] });
    assert.deepEqual(
        await scenario([[run(7, 'completed', 'cancelled')], [run(7, 'completed', 'success', { run_attempt: 2 })]]),
        { passed: true, desktop: true, failed: false, runId: '7', reruns: [7] },
        'a run cancelled by a job timeout (release commits are never cancelled by check.yml concurrency) gets the one re-run, not a second full validation',
    );
    assert.deepEqual(await scenario([[]], { appearanceTimeoutMs: 60_000 }), unusable, 'no branch run: the tag is validated');
    assert.deepEqual(await scenario([[run(7, 'in_progress')]], { completionTimeoutMs: 60_000 }), { ...unusable, failed: true }, 'an unfinished branch run does not block forever, and never starts a second matrix that would queue behind it');
    const failed = run(7, 'completed', 'failure');
    assert.deepEqual(
        await scenario([[failed], [failed], [run(7, 'queued', null, { run_attempt: 2 })], [run(7, 'completed', 'success', { run_attempt: 2 })]]),
        { passed: true, desktop: true, failed: false, runId: '7', reruns: [7] },
        'a failed run gets one re-run of its failed jobs, and the still-listed replaced attempt is not taken for its result',
    );
    assert.deepEqual(await scenario([[failed], [run(7, 'completed', 'failure', { run_attempt: 2 })]]), { passed: false, desktop: false, failed: true, runId: undefined, reruns: [7] }, 'failing again fails the publication');
    const failedAgain = [[failed], [run(7, 'completed', 'failure', { run_attempt: 2 })]];
    const job = (name, conclusion) => ({ name, conclusion });
    const engineJobs = [job('check (ubuntu-latest, 24)', 'success'), job('check (windows-latest, 22, 1/5)', 'success')];
    const deadline = { completionTimeoutMs: 60_000 };
    const cancelledShard = job('check (windows-latest, 24, 4/5)', 'cancelled');
    const pendingMac = job('check (macos-latest, 24, 1/2)', null);
    assert.deepEqual(
        await scenario([[run(7, 'queued')]], deadline, [...engineJobs, cancelledShard, pendingMac]),
        { ...unusable, failed: true },
        '0.119.0-144: a pending macOS job kept the run queued after Windows timed out; do not start a second complete matrix',
    );
    assert.deepEqual(
        await scenario([[run(7, 'queued')]], deadline, [...engineJobs, pendingMac, job('desktop-ui', 'failure')]),
        { ...unusable, failed: true },
        '0.119.0-146: a run still queued for runners is waited for, never duplicated by a second complete matrix',
    );
    assert.deepEqual(
        await scenario([[failed], [run(7, 'queued', null, { run_attempt: 2 })]], deadline, [...engineJobs, pendingMac]),
        { ...unusable, failed: true, reruns: [7] },
        'a slow failed-job retry is not followed by another complete matrix',
    );
    assert.deepEqual(
        await scenario(failedAgain, {}, [...engineJobs, job('desktop-ui', 'failure'), job('windows-installer', 'skipped')]),
        { passed: true, desktop: false, failed: false, runId: '7', reruns: [7] },
        'a missing App token or macOS runner withholds only the desktop installers, never the npm engine',
    );
    assert.deepEqual(
        await scenario(failedAgain, {}, [...engineJobs, job('check (macos-latest, 24, 2/2)', 'failure'), job('desktop-ui', 'success')]),
        { passed: false, desktop: false, failed: true, runId: undefined, reruns: [7] },
        'one failing engine shard fails the publication',
    );
    const newer = [run(7, 'completed', 'failure'), run(8, 'completed', 'success', { created_at: '2026-11-19T12:30:00Z' })];
    assert.deepEqual(await scenario([newer]), { passed: true, desktop: true, failed: false, runId: '8', reruns: [] }, 'the newest run of the commit decides');
});

test('GitHub API reads survive transient server errors; client errors and writes fail at once', async () => {
    const quietly = async (run) => {
        const log = console.log;
        console.log = () => {};
        try { return await run(); } finally { console.log = log; }
    };
    const respond = (status, body = '') => ({ ok: status < 300, status, text: async () => body });
    const replies = (...answers) => {
        const calls = [];
        return { calls, fetch: async (url, init) => { calls.push(init.method); const answer = answers.shift(); if (answer instanceof Error) throw answer; return answer; } };
    };
    const api = (server) => ({ repository: 'webgptorg/promptbook', token: 't', fetch: server.fetch, sleep: async () => {}, attempts: 4 });

    // 0.119.0-137: one HTTP 500 while polling the check run failed the whole release.
    const flaky = replies(respond(500, 'oops'), new Error('socket hang up'), respond(200, '{"workflow_runs":[]}'));
    assert.deepEqual(await quietly(() => githubApi(api(flaky), 'actions/runs')), { workflow_runs: [] });
    assert.equal(flaky.calls.length, 3);

    const down = replies(respond(502), respond(503), respond(504), respond(500, 'still down'));
    await assert.rejects(quietly(() => githubApi(api(down), 'actions/runs')), /HTTP 500 still down/);
    assert.equal(down.calls.length, 4, 'a bounded number of attempts');

    const missing = replies(respond(404, 'Not Found'));
    await assert.rejects(githubApi(api(missing), 'actions/runs'), /HTTP 404/);
    assert.equal(missing.calls.length, 1, 'a client error is not repeated');

    const write = replies(respond(500));
    await assert.rejects(quietly(() => githubApi(api(write), 'actions/runs/1/rerun-failed-jobs', 'POST')), /HTTP 500/);
    assert.equal(write.calls.length, 1, 'a write that may have happened is not repeated');
});

test('npm version runs only the fast release gate locally; the hosted check of the tagged commit runs the full suite', async () => {
    // The complete suite took ~40 minutes on a developer machine before every release, then ran again in CI on the
    // exact tagged commit, which is what decides the publication anyway.
    const scripts = await scriptsOf('.');
    assert.match(scripts.preversion, /^node scripts\/preversion\.mjs && npm run check:release$/);
    for (const step of ['typecheck', 'typecheck:vscode', 'build', 'release:validate']) assert.match(scripts['check:release'], new RegExp(`npm run ${step}(?: |$)`));
    assert.doesNotMatch(scripts['check:release'], /check:full|npm test|test:package/);
});

test('npm version refuses a commit whose hosted engine check already failed, and only then', async () => {
    const run = (conclusion, status = 'completed') => ({ id: 7, status, conclusion, created_at: '2026-12-03T08:00:00Z', html_url: 'https://github.test/run/7' });
    const jobs = (...failed) => async () => [{ name: 'check (ubuntu-latest, 24)', conclusion: failed.includes('engine') ? 'failure' : 'success' }, { name: 'windows-installer', conclusion: failed.includes('desktop') ? 'failure' : 'success' }];
    assert.deepEqual(await findKnownEngineCheckFailure({ listRuns: async () => [run('failure')], listJobs: jobs('engine', 'desktop') }), { url: 'https://github.test/run/7', jobs: ['check (ubuntu-latest, 24)'] });
    assert.equal(await findKnownEngineCheckFailure({ listRuns: async () => [run('failure')], listJobs: jobs('desktop') }), undefined, 'desktop-only failures still release the engine');
    assert.equal(await findKnownEngineCheckFailure({ listRuns: async () => [], listJobs: jobs() }), undefined, 'an unpushed commit has no run yet');
    assert.equal(await findKnownEngineCheckFailure({ listRuns: async () => [run(null, 'in_progress')], listJobs: jobs('engine') }), undefined);
    assert.equal(await findKnownEngineCheckFailure({ listRuns: async () => [run('cancelled')], listJobs: jobs('engine') }), undefined, 'a superseded or timed-out run is not a known failure');
    const older = { ...run('failure'), id: 6, created_at: '2026-12-03T07:00:00Z' };
    assert.equal(await findKnownEngineCheckFailure({ listRuns: async () => [older, run('success')], listJobs: jobs('engine') }), undefined, 'the latest run decides');
});

test('a newer push or the pull request of a branch cancels its superseded check, but never the check of a release commit or of a publication', async () => {
    const workflow = await readFile(join(ROOT, '.github', 'workflows', 'check.yml'), 'utf8');
    const group = /^concurrency:\n(?:\s*#.*\n)*\s+group: (.+)\n\s+cancel-in-progress: true$/m.exec(workflow)?.[1];
    assert.ok(group, 'check.yml cancels superseded runs');
    // The publication reuses the push run of the version commit (message "0.119.0-145"): a later automatic commit on
    // the branch must not cancel it, and the publication's own validation (inputs.ref) must not share a group either.
    assert.match(group, /inputs\.ref/);
    assert.match(group, /github\.event_name == 'push' && !contains\(github\.event\.head_commit\.message, ' '\)/);
    // The push and the pull request of one branch share a group, so a pushed pull-request branch runs one matrix.
    assert.match(group, /&& github\.run_id \|\| format\('\{0\}:\{1\}', github\.event\.pull_request\.head\.repo\.full_name \|\| github\.repository, github\.head_ref \|\| github\.ref_name\) \}\}$/);
    assert.doesNotMatch((await readFile(join(ROOT, 'package.json'), 'utf8')), /"version": "[^"]* /, 'a version (and so its commit message) has no space');
});

test('the full matrix (all platforms, both Node versions, desktop installers) runs for releases and on demand; other pushes and pull requests get the light one', async () => {
    // The free plan runs 20 jobs at a time for the whole organization: a full ~22-job matrix per feature push queued
    // the release check of 0.119.0-146 behind them for 83 minutes.
    const workflow = await readFile(join(ROOT, '.github', 'workflows', 'check.yml'), 'utf8');
    const full = "(inputs.ref || github.event_name == 'workflow_dispatch' || (github.event_name == 'push' && !contains(github.event.head_commit.message, ' ')))";
    const [, condition, fullJson, lightJson] = /^\s+include: \$\{\{ fromJSON\((.+) && '(\[.+\])' \|\| '(\[.+\])'\) \}\}$/m.exec(workflow) ?? [];
    assert.equal(condition, full);
    const name = (job) => `${job.os} ${job.node} ${job.shard}`.trim();
    const fullJobs = JSON.parse(fullJson).map(name);
    assert.deepEqual(fullJobs.filter((job) => job.startsWith('ubuntu')), ['ubuntu-latest 22', 'ubuntu-latest 24']);
    assert.deepEqual(fullJobs.filter((job) => job.startsWith('macos')), ['macos-latest 24 1/2', 'macos-latest 24 2/2']);
    for (const node of ['22', '24']) for (let shard = 1; shard <= 5; shard++) assert.ok(fullJobs.includes(`windows-latest ${node} ${shard}/5`));
    assert.deepEqual(JSON.parse(lightJson).map(name), ['ubuntu-latest 22', 'ubuntu-latest 24', 'windows-latest 24 1/2', 'windows-latest 24 2/2']);
    for (const job of ['desktop-ui', 'windows-installer-regressions']) {
        assert.ok(workflow.includes(`\n  ${job}:\n    # Desktop installers are checked in the full check only (see the check matrix).\n    if: \${{ ${full} }}\n`), `${job} runs in the full check only`);
    }
    assert.match(workflow, /\n  workflow_dispatch:\n/);
});
