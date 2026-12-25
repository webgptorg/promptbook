import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { searchPath } from '../dist/common/process.js';
import { harnessLoginMethods, loginHarness, needsHarnessInstallation } from '../dist/harness/maintenance.js';
import { functionalCheck } from '../dist/harness/preparation.js';
import { harnessPlugin } from '../dist/harness/registry.js';
import { registerWindowsHarnessExecutable } from '../dist/harness/windows-executables.js';
import { discoveryEnvironment, restoreDiscoveryEnvironment } from '../dist/service/records.js';
import { temporaryDirectory } from './helpers.mjs';

/** These tests exercise cmd.exe and Windows' actual file discovery, not POSIX stand-ins. */
const windowsOnly = { skip: process.platform !== 'win32' };

/** A separate Windows host selection and PATH for each test, with no access to the runner's harness installs. */
async function fixture(t) {
    const root = await temporaryDirectory(t, 'ptbk Windows harness');
    const env = { ...process.env, PTBK_HOME: join(root, 'Promptbook app data'), LOCALAPPDATA: join(root, 'Local AppData'), NVM_HOME: '', NVM_SYMLINK: '', APPDATA: join(root, 'Roaming AppData'), USERPROFILE: root, HOME: root };
    for (const key of Object.keys(env)) if (/^(path|pathext)$/i.test(key)) delete env[key];
    env.PATHEXT = '.COM;.EXE;.BAT;.CMD';
    const plugin = harnessPlugin('claude-code');
    const context = (directories) => ({ projectRoot: root, env: { ...env, Path: directories.join(delimiter) } });
    return { root, plugin, context };
}

/** Writes a real .cmd launcher and a deterministic Claude CLI with local, per-installation sign-in state. */
async function windowsClaude(root, name, { broken = false, signedIn = false } = {}) {
    const directory = join(root, name);
    const executablePath = join(directory, 'claude.cmd');
    const log = join(directory, 'calls.jsonl');
    const account = join(directory, 'native account');
    await mkdir(directory, { recursive: true });
    if (signedIn) await writeFile(account, 'signed in');
    await writeFile(executablePath, `@echo off\r\n"${process.execPath}" "%~dp0claude.cjs" %*\r\n`);
    await writeFile(join(directory, 'claude.cjs'), `
const { appendFileSync, existsSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const command = args.join(' ');
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (${broken}) {
    console.error('The specified executable is not a valid application for this OS platform.');
    process.exit(1);
}
const account = ${JSON.stringify(account)};
if (command === '--version') console.log('2.1.346 (Claude Code)');
else if (command === 'auth status --json') console.log(JSON.stringify({ loggedIn: existsSync(account), authMethod: 'claude.ai' }));
else if (command === 'auth login --help') console.log('Usage: claude auth login --claudeai');
else if (command === 'auth login --claudeai') writeFileSync(account, 'signed in');
else if (args[0] === '-p' && existsSync(account)) console.log(JSON.stringify({ type: 'result', result: 'PONG' }));
else process.exit(1);
`);
    return { directory, executablePath, log, calls: async () => (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse) };
}

test('Windows skips a broken harness launcher and uses the same working path for sign-in and inference', windowsOnly, async (t) => {
    const { root, plugin, context } = await fixture(t);
    const rejected = await windowsClaude(root, 'broken npm prefix', { broken: true });
    const working = await windowsClaude(root, 'functional Windows installation');
    const selected = context([rejected.directory, working.directory]);

    const before = await plugin.inspect(selected);
    assert.equal(before.executablePath, working.executablePath, before.summary);
    assert.equal(before.problem, 'signed-out');
    assert.equal(needsHarnessInstallation(before), false, 'a working but signed-out installation must not be reinstalled');
    const [method] = await harnessLoginMethods(plugin, selected, 'local');
    assert.deepEqual(method.args, ['auth', 'login', '--claudeai']);
    const login = await loginHarness(plugin, selected, method, { location: 'local', service: selected });
    assert.equal(login.outcome, 'authenticated', login.diagnostic);

    const inspection = await plugin.inspect(selected);
    assert.equal(inspection.executablePath, working.executablePath);
    assert.equal(inspection.authentication, 'account');
    const check = await functionalCheck({ plugin, inspection, env: selected.env, directory: root });
    assert.equal(check.ok, true, check.summary);
    const calls = await working.calls();
    assert.ok(calls.some((args) => args.join(' ') === 'auth login --claudeai'));
    assert.ok(calls.some(([command]) => command === '-p'));
    const failedCalls = await rejected.calls();
    assert.ok(failedCalls.length > 0);
    assert.ok(failedCalls.every((args) => args.join(' ') === '--version'), 'the unusable copy is never asked to sign in or run a model');
});

test('Windows keeps a runnable but signed-out first choice instead of borrowing another installation login', windowsOnly, async (t) => {
    const { root, plugin, context } = await fixture(t);
    const signedOut = await windowsClaude(root, 'selected installation');
    const signedIn = await windowsClaude(root, 'other signed in installation', { signedIn: true });
    const inspection = await plugin.inspect(context([signedOut.directory, signedIn.directory]));

    assert.equal(inspection.executablePath, signedOut.executablePath, inspection.summary);
    assert.equal(inspection.problem, 'signed-out');
    assert.equal(inspection.authenticated, false);
    await assert.rejects(readFile(signedIn.log), { code: 'ENOENT' });
});

test('Windows reuses an explicitly registered harness after restart under a different PATH', windowsOnly, async (t) => {
    const { root, plugin, context } = await fixture(t);
    const registered = await windowsClaude(root, 'installation outside PATH', { signedIn: true });
    const other = await windowsClaude(root, 'new terminal installation');
    const initial = context([join(root, 'initial terminal')]);
    const result = await registerWindowsHarnessExecutable(plugin, initial, registered.executablePath);
    assert.equal(result.path, registered.executablePath);
    assert.equal(result.version, '2.1.346');

    const saved = JSON.parse(JSON.stringify(discoveryEnvironment(initial.env)));
    const env = restoreDiscoveryEnvironment(saved, process.execPath, context([other.directory]).env);
    assert.ok(!searchPath(env).includes(registered.directory), 'the path is recovered independently of the restored search list');
    const inspection = await plugin.inspect({ projectRoot: root, env });
    assert.equal(inspection.executablePath, registered.executablePath, inspection.summary);
    assert.equal(inspection.authentication, 'account');
    await assert.rejects(readFile(other.log), { code: 'ENOENT' });
});

test('Windows restores legacy Path ahead of the new terminal PATH with a single case-insensitive key', windowsOnly, () => {
    const saved = 'C:\\Former Windows shell\\tools';
    const fresh = 'C:\\New Windows shell\\tools';
    const env = restoreDiscoveryEnvironment({ Path: saved }, process.execPath, { PATH: fresh });
    assert.equal(Object.keys(env).filter((key) => key.toLowerCase() === 'path').length, 1);
    assert.equal(searchPath(env)[0], saved);
    assert.ok(searchPath(env).includes(fresh));
});
