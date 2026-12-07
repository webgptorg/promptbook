import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promptbookAppData } from '../dist/common/app-data.js';
import { ENGINE_ROOT, ENGINE_VERSION } from '../dist/common/version.js';
import { createOnboarding, onboardingAt } from '../dist/onboarding/draft.js';
import { projectAt } from '../dist/project/workspace.js';
import { discoveryDirectory, readRegistry, registerEngine } from '../dist/service/discovery.js';
import { knownProjectsDirectory, readKnownProjects, registerKnownProject } from '../dist/service/known-projects.js';
import { observeHost } from '../dist/ui/global-dashboard.js';
import { fixtureAccountEnvironment, stubAccountHome } from './fixtures/account-home.mjs';
import { BIN, stopFixtureWatcher, temporaryDirectory, waitFor } from './helpers.mjs';

/** Supplies a different shell's paths while keeping the same operating-system account. */
function shellEnvironment(root) {
    const scoped = {
        HOME: join(root, 'home'),
        USERPROFILE: join(root, 'profile'),
        LOCALAPPDATA: join(root, 'local data'),
        XDG_DATA_HOME: join(root, 'xdg data'),
    };
    const overrides = new Set([...Object.keys(scoped), 'PTBK_HOME']);
    // Windows accepts differently cased environment keys; remove any inherited duplicate before adding these.
    return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !overrides.has(key.toUpperCase()))), ...scoped };
}

test('one OS account exposes the same projects and drafts to the CLI and the desktop bridge', { timeout: 45_000 }, async (t) => {
    const cleanup = [];
    const root = await temporaryDirectory(t, 'ptbk system registry', cleanup);
    const home = join(root, 'OS account home');
    await mkdir(home);
    t.after(stubAccountHome(home));

    const installer = shellEnvironment(join(root, 'installer environment'));
    const shell = shellEnvironment(join(root, 'other shell environment'));
    const desktop = shellEnvironment(join(root, 'desktop environment'));
    const base = process.platform === 'win32' ? join(home, 'AppData', 'Local', 'Promptbook')
        : process.platform === 'darwin' ? join(home, 'Library', 'Application Support', 'Promptbook')
          : join(home, '.local', 'share', 'promptbook');
    for (const env of [installer, shell, desktop]) {
        assert.equal(knownProjectsDirectory(env), join(base, 'projects'));
        assert.equal(discoveryDirectory(env), join(base, 'services'));
    }

    const stopped = projectAt(join(root, 'Registered by installer'));
    const started = projectAt(join(root, 'Started by shell'));
    const old = projectAt(join(root, 'Only in alternate registry'));
    await Promise.all([stopped, started, old].map(project => mkdir(project.root)));
    await registerKnownProject(stopped, {}, installer);

    // As in the test for global lifecycle, a live PID with no readable project record is explicitly unreachable.
    const entry = { version: 1, instanceId: 'shell-engine', pid: process.pid, mode: 'daemon', projectRoot: started.root, projectName: started.name,
        engineVersion: ENGINE_VERSION, installation: ENGINE_ROOT, controlAddress: 'unused', startedAt: new Date().toISOString() };
    await registerEngine(entry, shell);
    assert.deepEqual((await readRegistry(desktop)).entries, [entry]);

    const draft = await createOnboarding(installer);
    const staging = onboardingAt(draft.engineId, shell);
    assert.equal(staging.root, join(home, 'ptbk', 'project', '.ptbk-onboarding', draft.engineId));

    // A former shell-specific registry remains intact. No other user data is redirected or migrated.
    const isolated = { ...desktop, PTBK_HOME: promptbookAppData(desktop) };
    await registerKnownProject(old, {}, isolated);

    const bridge = fork(fileURLToPath(new URL('../apps/desktop/bridge.mjs', import.meta.url)), [ENGINE_ROOT], {
        env: fixtureAccountEnvironment(home, desktop), execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true,
    });
    cleanup.push(() => stopFixtureWatcher(bridge));
    let diagnostic = '';
    bridge.stderr.setEncoding('utf8').on('data', chunk => { diagnostic += chunk; });
    const messages = [];
    bridge.on('message', message => messages.push(message));
    const receive = (condition) => waitFor(() => {
        assert.equal(bridge.exitCode, null, diagnostic);
        return messages.find(condition);
    }, { timeoutMs: 10_000, message: 'the desktop bridge IPC response' });
    await receive(message => message.ready);
    bridge.send({ id: 1, method: 'observe' });
    const observation = await receive(message => message.id === 1);
    assert.equal(observation.error, undefined);
    assert.equal(observation.result.problem, undefined);
    assert.deepEqual(observation.result.rows.map(row => [row.projectRoot, row.status]), [
        [staging.root, 'initializing'], [stopped.root, 'stopped'], [started.root, 'unreachable'],
    ]);

    const console = spawn(process.execPath, [BIN, 'dashboard', '--global', '--raw'], {
        cwd: root, env: fixtureAccountEnvironment(home, shell), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    cleanup.push(() => stopFixtureWatcher(console));
    let output = '';
    for (const stream of [console.stdout, console.stderr]) stream.setEncoding('utf8').on('data', chunk => { output += chunk; });
    await waitFor(() => {
        assert.equal(console.exitCode, null, output);
        return output.includes('Started by shell [unknown]');
    }, { timeoutMs: 10_000, message: 'all projects in the global CLI dashboard' });
    assert.ok(output.includes(knownProjectsDirectory(shell)));
    assert.match(output, /Registered by installer \[stopped\]/);
    assert.match(output, /\[initializing\]/);
    assert.ok(!output.includes(old.name));
    assert.deepEqual((await readKnownProjects(isolated)).entries.map(item => item.projectRoot), [old.root]);

    const undo = stubAccountHome(join(root, 'other OS account'));
    try {
        assert.deepEqual((await observeHost(desktop)).rows, []);
    } finally {
        undo();
    }
});
