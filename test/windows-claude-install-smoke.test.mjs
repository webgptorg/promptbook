import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { installHarness, needsHarnessInstallation } from '../dist/harness/maintenance.js';
import { harnessPlugin } from '../dist/harness/registry.js';
import { probeHarnessCommand } from '../dist/harness/windows-executables.js';
import { temporaryDirectory } from './helpers.mjs';

/** Opt-in native smoke: install the real public npm package without any provider account or model calls. */
test('real Windows Claude Code installation replaces an invalid executable, even with npm optional dependencies/scripts disabled', {
    skip: process.platform !== 'win32' || process.env.PTBK_REAL_WINDOWS_CLAUDE_INSTALL !== '1',
    timeout: 8 * 60_000,
}, async (t) => {
    const root = await temporaryDirectory(t, 'ptbk real Claude installer');
    const stale = join(root, 'stale runtime');
    await mkdir(stale);
    const placeholder = join(stale, 'claude.exe');
    await writeFile(placeholder, '#!/bin/sh\necho broken native placeholder\n');
    const env = { ...process.env, PTBK_HOME: join(root, 'Promptbook'), LOCALAPPDATA: join(root, 'Local'), APPDATA: join(root, 'Roaming'),
        USERPROFILE: root, HOME: root, NVM_SYMLINK: '', CLAUDE_CONFIG_DIR: join(root, 'claude-profile') };
    for (const key of Object.keys(env)) {
        if (/^(path|pathext|npm_config_(prefix|omit|ignore_scripts|cache)|anthropic_.*|claude_code_oauth_token)$/i.test(key)) delete env[key];
    }
    env.PATH = [stale, dirname(process.execPath), join(process.env.SystemRoot, 'System32')].join(delimiter);
    env.PATHEXT = '.COM;.EXE;.BAT;.CMD';
    env.npm_config_omit = 'optional';
    env.npm_config_ignore_scripts = 'true';
    env.npm_config_cache = join(root, 'npm-cache');
    const plugin = harnessPlugin('claude-code');
    const context = { projectRoot: root, env };
    const before = await plugin.inspect(context);
    assert.equal(before.executablePath, placeholder);
    assert.equal(before.problem, 'unstartable');
    assert.equal(needsHarnessInstallation(before), true);

    const install = await installHarness(plugin, context);
    assert.equal(install.outcome, 'installed', install.diagnostic);
    assert.match(install.version, /^\d+\.\d+\.\d+/);
    const after = await plugin.inspect(context);
    assert.notEqual(after.executablePath, placeholder);
    assert.equal(after.version, install.version);
    assert.equal(needsHarnessInstallation(after), false);
    assert.equal((await probeHarnessCommand(context, after.executablePath, ['--version'])).ok, true);
    assert.match(await readFile(placeholder, 'utf8'), /broken native placeholder/);

    // Registration works even when npm and the old terminal directory are no longer in PATH.
    const restarted = await plugin.inspect({ ...context, env: { ...env, PATH: join(process.env.SystemRoot, 'System32') } });
    assert.equal(restarted.executablePath, after.executablePath);
    assert.equal(restarted.version, after.version);
});
