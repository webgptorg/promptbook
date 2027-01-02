import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { findKnownEngineCheckFailure } from '../scripts/known-check-failure.mjs';
import { selectTestShard } from '../scripts/test.mjs';
import { isAlreadyPublished, publicationChannel, retryRegistryOperation, waitForPublishedMetadata, waitForPublishedTarball } from '../scripts/verify-published.mjs';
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

test('the locked vsce supports the trusted publishing (OIDC) that the VS Code release job uses', async () => {
    // `npm audit fix --force` once downgraded @vscode/vsce 4 → 3.9.1 (to escape a minimatch advisory): every release
    // from 0.119.0-171 then failed in vscode-extension with "error: unknown option '--oidc'". Patch vsce's
    // dependencies with `overrides` instead of downgrading it.
    const lock = JSON.parse(await readFile(join(ROOT, 'package-lock.json'), 'utf8'));
    const version = lock.packages['node_modules/@vscode/vsce']?.version ?? '';
    assert.ok(Number(version.split('.')[0]) >= 4, `@vscode/vsce ${version} has no --oidc; the Marketplace publication needs vsce >= 4`);
    assert.match(await readFile(join(ROOT, 'scripts', 'publish-vscode.mjs'), 'utf8'), /'--oidc'/);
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

test('a release that finishes out of order cannot move npm latest backwards', () => {
    const release = { version: '0.119.0-158', tag: 'latest' };
    assert.deepEqual(publicationChannel(release, '0.119.0-157'), { tag: 'latest', exactOnly: false });
    assert.deepEqual(publicationChannel(release, '0.119.0-158'), { tag: 'latest', exactOnly: false });
    assert.deepEqual(publicationChannel(release, '0.119.0-159'), { tag: 'archive', exactOnly: true });
    assert.deepEqual(publicationChannel(release, '0.119.0'), { tag: 'archive', exactOnly: true });
    assert.deepEqual(publicationChannel(release, '0.119.0-9'), { tag: 'latest', exactOnly: false });
    for (const value of [undefined, '', 'not-a-version']) {
        assert.throws(() => publicationChannel(release, value), /current npm latest/);
    }
});

test('older published candidates are verified by exact version and tarball without changing latest', async () => {
    const release = { version: '0.119.0-158', tag: 'latest' };
    const exact = {
        version: release.version,
        'dist.tarball': 'https://registry.npmjs.org/ptbk/-/ptbk-0.119.0-158.tgz',
        'dist.integrity': 'sha512-AAAA',
        'dist-tags': { latest: '0.119.0-159', archive: '0.119.0-155' },
    };
    assert.equal(await waitForPublishedMetadata(release, { exactOnly: true, readMetadata: async () => exact }), exact);
    await assert.rejects(waitForPublishedMetadata(release, {
        exactOnly: true, readMetadata: async () => ({ ...exact, version: '0.119.0-159' }),
    }), /version differs/);
    await assert.rejects(waitForPublishedMetadata(release, {
        readMetadata: async () => exact, log: () => {}, now: (() => { let time = -10; return () => time += 10; })(),
        timeoutMs: 10,
    }), /did not become available on latest/);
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

test('branch and PR checks share a slot but both parts of each release check have separate slots', async () => {
    const workflow = await readFile(join(ROOT, '.github', 'workflows', 'check.yml'), 'utf8');
    assert.match(workflow, /inputs\.ref && format\('\{0\}:\{1\}', github\.run_id, inputs\.scope\)/);
    assert.match(workflow, /github\.event\.pull_request\.head\.repo\.full_name \|\| github\.repository, github\.head_ref \|\| github\.ref_name/);
    assert.match(workflow, /cancel-in-progress: true/);
    assert.match(workflow, /git ls-remote --tags .*"\$tag" "\$tag\^\{\}"/);
    assert.match(workflow, /awk -v sha="\$GITHUB_SHA" '\$1 == sha/);
    assert.match(workflow, /needs\.tagged-version\.outputs\.matched != 'true'/);
});

test('only the registry jobs serialize distinct tags, with package preparation outside the npm lock', async () => {
    const publish = await readFile(join(ROOT, '.github', 'workflows', 'publish.yml'), 'utf8');
    assert.match(publish, /^concurrency:\n[^]*?group: ptbk-release-\$\{\{ inputs\.tag \|\| github\.ref_name \}\}/m);
    assert.match(publish, /^  validate-engine:\n    needs: release-source\n    uses: .*check\.yml[^]*?scope: engine/m);
    assert.match(publish, /^  validate-desktop:\n    needs: release-source\n    uses: .*check\.yml[^]*?scope: desktop/m);
    const candidate = publish.split('\n  npm-candidate:\n')[1].split('\n  publish:\n')[0];
    assert.match(candidate, /npm pack --pack-destination/);
    assert.doesNotMatch(candidate, /concurrency:|id-token: write/);
    const npm = publish.split('\n  publish:\n')[1].split('\n  windows-installer:\n')[0];
    assert.match(npm, /group: npm-ptbk-publish\n +queue: max/);
    assert.match(npm, /needs\.validate-engine\.result == 'success'/);
    assert.match(npm, /needs\.npm-candidate\.result == 'success'/);
    assert.match(npm, /name: npm-release-candidate/);
    assert.doesNotMatch(npm, /npm ci|npm pack|npm run build/);
    assert.match(publish, /group: ptbk-vscode-publish\n +queue: max/);
});

test('the desktop UI build reads the public App source without a personal token that can expire', async () => {
    // The 30-day PROMPTBOOK_APP_READ_TOKEN expired on 2026-12-22: GitHub refuses an expired token even for a public
    // repository, so every release from 0.120.0-22 to 0.120.0-32 failed without its desktop installers.
    for (const workflow of ['check.yml', 'publish.yml']) {
        assert.doesNotMatch(await readFile(join(ROOT, '.github', 'workflows', workflow), 'utf8'), /APP_READ_TOKEN/, workflow);
    }
    const check = await readFile(join(ROOT, '.github', 'workflows', 'check.yml'), 'utf8');
    const checkout = check.split('repository: webgptorg/app\n')[1].split('\n      - ')[0];
    assert.match(checkout, /path: app-source\n +persist-credentials: false/);
    assert.doesNotMatch(checkout, /token:/);
});

test('both final DMGs are packaged and exercised in validation, then uploaded without rebuilding', async () => {
    const check = await readFile(join(ROOT, '.github', 'workflows', 'check.yml'), 'utf8');
    const publish = await readFile(join(ROOT, '.github', 'workflows', 'publish.yml'), 'utf8');
    const mac = check.split('\n  macos-desktop:\n')[1].split('\n  windows-installer-regressions:\n')[0];
    assert.match(mac, /arch: arm64[^]*?arch: x64/);
    assert.match(mac, /if: inputs\.release-tag != ''\n +run: npm --prefix apps\/desktop run package:macos -- --release/);
    assert.match(mac, /CSC_LINK: \$\{\{ secrets\.MAC_CSC_LINK \}\}[^]*?APPLE_TEAM_ID:/);
    assert.match(mac, /run: npm --prefix apps\/desktop run package:macos -- --release[^]*?bash apps\/desktop\/test\/macos-dmg\.sh[^]*?name: macos-desktop-candidate-/);
    assert.match(publish, /pattern: macos-desktop-candidate-\*/);
    assert.match(publish, /for arch in arm64 x64/);
    assert.doesNotMatch(publish, /package:macos|runs-on: macos-15-intel[^]*?Verify the downloadable DMG/);
});

test('the full matrix (all platforms, both Node versions on Linux, desktop installers) runs for releases and on demand; other pushes and pull requests get the light one', async () => {
    // The free plan runs 20 jobs at a time for the whole organization: a full ~22-job matrix per feature push queued
    // the release check of 0.119.0-146 behind them for 83 minutes.
    const workflow = await readFile(join(ROOT, '.github', 'workflows', 'check.yml'), 'utf8');
    const full = "(inputs.ref || github.event_name == 'workflow_dispatch')";
    const [, condition, fullJson, lightJson] = /^\s+include: \$\{\{ fromJSON\((.+) && '(\[.+\])' \|\| '(\[.+\])'\) \}\}$/m.exec(workflow) ?? [];
    assert.equal(condition, full);
    const name = (job) => `${job.os} ${job.node} ${job.shard}`.trim();
    const fullJobs = JSON.parse(fullJson).map(name);
    assert.deepEqual(fullJobs.filter((job) => job.startsWith('ubuntu')), ['ubuntu-latest 22', 'ubuntu-latest 24 1/2', 'ubuntu-latest 24 2/2']);
    assert.deepEqual(fullJobs.filter((job) => job.startsWith('macos')), ['macos-15 24 1/2', 'macos-15 24 2/2']);
    for (let shard = 1; shard <= 5; shard++) assert.ok(fullJobs.includes(`windows-latest 24 ${shard}/5`));
    // Node.js 22 is checked on Linux; Windows Node.js 22 shards only queued the release on GitHub's 20-job plan.
    assert.ok(!fullJobs.some((job) => job.startsWith('windows-latest 22')));
    assert.deepEqual(JSON.parse(lightJson).map(name), ['ubuntu-latest 22', 'ubuntu-latest 24', 'windows-latest 24 1/2', 'windows-latest 24 2/2']);
    for (const job of ['desktop-ui', 'windows-installer-regressions']) {
        assert.ok(workflow.includes(`\n  ${job}:\n    # Desktop installers are checked in the full check only (see the check matrix).\n    if: \${{ inputs.scope != 'engine' && ${full} }}\n`), `${job} runs in the full check only`);
    }
    assert.match(workflow, /\n  workflow_dispatch:\n/);
    // Light pushes to the base branch leave no UI artifact, so a full check of another branch must build its own.
    assert.match(workflow, /^\s+FRESH_UI: .+ && github\.event_name != 'pull_request' && \(inputs\.release-tag != '' \|\| github\.event_name == 'workflow_dispatch' \|\| /m);
});

test('the Android branch check leaves a version commit to its release workflow', async () => {
    // The release workflow builds the APK of the tag; a second Android job on the version push only held a runner.
    const workflow = await readFile(join(ROOT, '.github', 'workflows', 'android.yml'), 'utf8');
    assert.match(workflow, /\n  android:\n(?: +#.*\n)+ +if: \$\{\{ github\.event_name != 'push' \|\| contains\(github\.event\.head_commit\.message, ' '\) \}\}\n/);
});

test('a registry installation retries a tarball that is not served yet, but not other failures', async () => {
    // 0.119.0-164: the metadata listed the version, then the install got `404 Not Found - GET .../ptbk-0.119.0-164.tgz`.
    const missing = Object.assign(new Error('Command failed'), { stderr: 'npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/ptbk/-/ptbk-1.0.0.tgz' });
    let clock = 0;
    const options = { description: 'test', wait: async (ms) => { clock += ms; }, now: () => clock, log: () => {}, timeoutMs: 60_000, intervalMs: 10_000 };
    let attempts = 0;
    assert.equal(await retryRegistryOperation(async () => { if (++attempts < 3) throw missing; return 'installed'; }, options), 'installed');
    assert.equal(attempts, 3);
    clock = 0;
    await assert.rejects(retryRegistryOperation(async () => { throw missing; }, options), /Command failed/);
    assert.equal(clock, 60_000);
    let refused = 0;
    const denied = Object.assign(new Error('denied'), { stderr: 'npm error code E403' });
    await assert.rejects(retryRegistryOperation(async () => { refused++; throw denied; }, options), /denied/);
    assert.equal(refused, 1);
});

test('the tarball is awaited with a cache-busting probe, so an early 404 is never cached for installations', async () => {
    // npm's CDN cached the 404 of a too-early request for the plain URL (max-age=300), for users and for the verification.
    const tarball = 'https://registry.npmjs.org/ptbk/-/ptbk-1.0.0.tgz';
    const requested = [];
    let clock = 0;
    const options = { wait: async (ms) => { clock += ms; }, now: () => clock, log: () => {}, timeoutMs: 60_000, intervalMs: 10_000 };
    await waitForPublishedTarball(tarball, { ...options, fetchTarball: async (url) => { requested.push(url); return { ok: requested.length > 2, status: requested.length > 2 ? 200 : 404 }; } });
    assert.equal(requested.length, 3);
    for (const url of requested) assert.match(url, /^https:\/\/registry\.npmjs\.org\/ptbk\/-\/ptbk-1\.0\.0\.tgz\?ptbk-release-check=\d+$/);
    clock = 0;
    await assert.rejects(waitForPublishedTarball(tarball, { ...options, fetchTarball: async () => ({ ok: false, status: 403 }) }), /answered 403/);
    assert.equal(clock, 0);
});
