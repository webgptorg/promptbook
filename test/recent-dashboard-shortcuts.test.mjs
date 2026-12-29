import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { bareChoices, recentInitializedProjects, runActionPicker } from '../dist/cli/action-picker.js';
import { waitForProjectInitialization } from '../dist/cli/owner-setup.js';
import { projectPathCommand } from '../dist/cli/project-dashboard-shortcut.js';
import { COMMANDS } from '../dist/cli/registry.js';
import { createOnboarding, ONBOARDING_RECEIPT, onboardingAt, onboardingTarget, saveOnboarding } from '../dist/onboarding/draft.js';
import { projectAt } from '../dist/project/workspace.js';
import { readHostProjects } from '../dist/service/host-projects.js';
import { ensureKnownProject, readKnownProject, registerKnownProject } from '../dist/service/known-projects.js';
import { stubAccountHome } from './fixtures/account-home.mjs';
import { temporaryDirectory } from './helpers.mjs';

/** A project marker without a running engine; no start should be triggered by picking its dashboard. */
async function createProject(root) {
    await mkdir(root, { recursive: true });
    const project = projectAt(root);
    await writeFile(project.configPath, '{}\n');
    return project;
}

/** A private registry and projects home on the current fixture account. */
async function sandbox(t) {
    const home = await temporaryDirectory(t, 'recent dashboard projects');
    t.after(stubAccountHome(home));
    const before = process.env.PTBK_HOME;
    process.env.PTBK_HOME = join(home, 'registry');
    t.after(() => { if (before === undefined) delete process.env.PTBK_HOME; else process.env.PTBK_HOME = before; });
    return { home, env: { ...process.env } };
}

/** Human-readable output capture. */
function context(env) {
    const lines = [];
    return { env, terminal: { write: (line) => lines.push(line) }, lines };
}

/** Emulate the receipt written last by the real onboarding publisher. */
async function publish(staging, draft, folder) {
    const target = onboardingTarget(staging, folder);
    await createProject(target.root);
    await mkdir(target.runtime.root, { recursive: true });
    await writeFile(join(target.runtime.root, ONBOARDING_RECEIPT), draft.engineId);
    await saveOnboarding(staging, { ...draft, step: 'done', folder });
    return target;
}

test('dashboard command quotes paths literally on PowerShell, Git Bash and POSIX', () => {
    const win = String.raw`C:\Users\O'Connor $home\ptbk\project\demo`;
    assert.equal(projectPathCommand('dashboard', win, {}, 'win32'), String.raw`ptbk dashboard --path 'C:\Users\O''Connor $home\ptbk\project\demo'`);
    assert.equal(projectPathCommand('dashboard', win, { MSYSTEM: 'MINGW64' }, 'win32'), String.raw`ptbk dashboard --path 'C:\Users\O'\''Connor $home\ptbk\project\demo'`);
    const posix = "/home/o'connor $HOME & stuff/ptbk/project/demo";
    const command = projectPathCommand('dashboard', posix, {}, 'linux');
    if (process.platform !== 'win32') {
        assert.equal(execFileSync('sh', ['-c', `ptbk() { printf '%s\\n' "$@"; }; ${command}`], { encoding: 'utf8' }), `dashboard\n--path\n${posix}\n`);
    }
});

test('attended initialization prints only the final folder and dashboard command after durable completion', async (t) => {
    const { env } = await sandbox(t);
    const draft = await createOnboarding(env);
    const staging = onboardingAt(draft.engineId, env);
    await saveOnboarding(staging, { ...draft, step: 'review', folder: 'proposed-name' });
    const c = context(env);
    let target;
    let polls = 0;
    const result = await waitForProjectInitialization(c, staging, {
        isStopped: async () => {
            if (++polls !== 2) return false;
            target = await publish(staging, draft, 'actual-name');
            return true;
        },
        pause: async () => {
            assert.doesNotMatch(c.lines.join(''), /ptbk (dashboard|console)|proposed-name/);
            await saveOnboarding(staging, { ...draft, step: 'published', folder: 'actual-name' });
        },
    });
    assert.equal(result, 0);
    assert.equal(polls, 2);
    const output = c.lines.join('');
    assert.match(output, /Project initialized at /);
    assert.ok(output.includes(target.root));
    assert.equal(output.trimEnd().split('\n').at(-1), projectPathCommand('console', target.root, env));
    assert.doesNotMatch(output, /proposed-name|\.ptbk-onboarding/);
});

test('an interrupted, deferred or missing project never prints a successful dashboard shortcut', async (t) => {
    const { env } = await sandbox(t);
    const draft = await createOnboarding(env);
    const staging = onboardingAt(draft.engineId, env);
    const c = context(env);
    await assert.rejects(waitForProjectInitialization(c, staging, { isStopped: async () => true }), /stopped before finishing/);
    await saveOnboarding(staging, { ...draft, deferred: true });
    assert.equal(await waitForProjectInitialization(c, staging), 0);
    assert.match(c.lines.join(''), /Initialization saved. Resume with ptbk onboarding --id/);
    await saveOnboarding(staging, { ...draft, step: 'done', folder: 'missing' });
    await assert.rejects(waitForProjectInitialization(c, staging), /folder is no longer available/);
    assert.doesNotMatch(c.lines.join(''), /Project initialized at|ptbk (dashboard|console)/);
});

test('recent picker lists only initialized existing projects in the rolling 24-hour window, newest first', async (t) => {
    const { home, env } = await sandbox(t);
    const current = await createProject(join(home, 'current'));
    const old = await createProject(join(home, 'old'));
    const newest = await createProject(join(home, 'newest'));
    const edge = await createProject(join(home, 'exactly 24 hours'));
    const startedOnly = await createProject(join(home, 'only started'));
    const future = await createProject(join(home, 'future'));
    const missing = projectAt(join(home, 'missing'));
    const now = Date.now();
    for (const project of [current, old, newest, edge, future, missing]) await ensureKnownProject(project, env, true);
    const first = await readKnownProject(newest.root, env);
    assert.ok(first.initializedAt);
    assert.equal((await registerKnownProject(newest, {}, env)).initializedAt, first.initializedAt, 'start preserves initialization timestamp');
    assert.equal((await registerKnownProject(newest, { initialized: true }, env)).initializedAt, first.initializedAt, 'rerunning init does not refresh timestamp');
    assert.equal((await registerKnownProject(startedOnly, {}, env)).initializedAt, undefined);
    const times = new Map([[old.root, now - 86_400_001], [newest.root, now - 1000], [edge.root, now - 86_400_000], [future.root, now + 1000], [current.root, now - 500], [missing.root, now - 200]]);
    const { known } = await readHostProjects(env);
    const entries = known.map((entry) => ({ ...entry, ...(times.has(entry.projectRoot) ? { initializedAt: new Date(times.get(entry.projectRoot)).toISOString() } : {}) }));
    const recent = await recentInitializedProjects(entries, current.root, now);
    assert.deepEqual(recent.map((entry) => entry.projectRoot), [newest.root, edge.root]);
    assert.deepEqual(bareChoices({ kind: 'stopped', project: current }, { knownProjects: entries.length, recentProjects: recent }).map((choice) => choice.label), [
        'Start project', 'Projects on This Computer', 'Open Project Console: newest', 'Open Project Console: exactly 24 hours', 'Open help',
    ]);
});

test('legacy completed App receipt contributes its completion date, not a later registration', async (t) => {
    const { env } = await sandbox(t);
    const draft = await createOnboarding(env);
    const staging = onboardingAt(draft.engineId, env);
    const target = await publish(staging, draft, 'legacy-project');
    const old = new Date(Date.now() - 2 * 86_400_000);
    await utimes(join(staging.root, 'onboarding.json'), old, old);
    await registerKnownProject(target, {}, env);
    const { known } = await readHostProjects(env);
    assert.equal(Date.parse(known.find(entry => entry.projectRoot === target.root).initializedAt), old.getTime());
    assert.deepEqual(await recentInitializedProjects(known, staging.root), []);
    assert.equal((await readKnownProject(target.root, env)).initializedAt, undefined, 'legacy fallback is read-only');
});

test('selecting a recent menu shortcut invokes dashboard for its absolute path, not CWD or the selected directory', async (t) => {
    const { home, env } = await sandbox(t);
    const current = join(home, 'unrelated working directory');
    await mkdir(current);
    const target = await createProject(join(home, 'new project'));
    await ensureKnownProject(target, env, true);
    let invocation;
    const commands = COMMANDS.map((command) => command.name === 'console' ? { ...command, run: async (value) => { invocation = value; return 0; } } : command);
    const terminal = { prompts: async ({ choices }) => {
        const choice = choices.find((item) => item.label === 'Open Project Console: new project');
        assert.ok(choice);
        return { action: 'answer', value: choice.value };
    } };
    assert.equal(await runActionPicker(commands, { argv: ['--path', current, '--tasks', 'unrelated-tasks'], terminal }), 0);
    assert.deepEqual(invocation.argv, ['dashboard', '--path', target.root]);
    assert.equal(invocation.options.path, target.root);
    assert.equal(invocation.options.tasks, undefined);
    assert.equal((await readFile(target.configPath, 'utf8')).trim(), '{}');
});
