import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { projectAt } from '../dist/project/workspace.js';
import { isWindowsServiceHost, windowsServiceName, windowsServiceRegistration, windowsServiceStartError } from '../dist/service/windows-service.js';

test('SCM registration is stable and scoped to one canonical project', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ptbk-windows-service-'));
    try {
        const first = projectAt(root);
        const second = projectAt(join(root, 'other'));
        const name = windowsServiceName(first);
        assert.match(name, /^ptbk-service-[0-9a-f]{12}$/);
        assert.notEqual(name, windowsServiceName(second));
        assert.equal(isWindowsServiceHost(undefined, { PTBK_WINDOWS_SERVICE: name }), false);
        assert.equal(isWindowsServiceHost(name, {}), false);
        assert.equal(isWindowsServiceHost(name, { PTBK_WINDOWS_SERVICE: windowsServiceName(second) }), false);
        assert.equal(isWindowsServiceHost(name, { PTBK_WINDOWS_SERVICE: name }), true);
        assert.match(windowsServiceStartError(first, name).details.next[0], /Start-Service/);
        assert.equal(await windowsServiceRegistration(first), undefined);
        await mkdir(first.runtime.service, { recursive: true });
        const marker = join(first.runtime.service, 'windows-service.txt');
        await writeFile(marker, name, 'ascii');
        assert.equal(await windowsServiceRegistration(first), process.platform === 'win32' ? name : undefined);
        await writeFile(marker, 'unrelated-service', 'ascii');
        if (process.platform === 'win32') {
            await assert.rejects(() => windowsServiceRegistration(first), /Invalid Windows Service registration marker/);
        } else {
            assert.equal(await windowsServiceRegistration(first), undefined);
        }
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('native service wrapper compiles and installer parses on Windows', { skip: process.platform !== 'win32' }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'ptbk-windows-build-'));
    try {
        const directory = fileURLToPath(new URL('../deploy/windows/', import.meta.url));
        const compiler = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
        execFileSync(compiler, ['/nologo', '/target:exe', '/platform:anycpu', '/reference:System.ServiceProcess.dll',
            '/out:' + join(root, 'PromptbookService.exe'), join(directory, 'PromptbookService.cs')], { stdio: 'pipe' });
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
            '$tokens=$null; $errors=$null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:PTBK_PS_TEST, [ref]$tokens, [ref]$errors); if ($errors.Count -ne 0) { $errors | Out-String | Write-Error; exit 1 }'],
        { env: { ...process.env, PTBK_PS_TEST: join(directory, 'Install-Service.ps1') }, stdio: 'pipe' });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('Windows SCM startup command owns one supervisor and stops with the engine', { skip: process.platform !== 'win32' }, async (t) => {
    const { BIN, initializedProject, ptbk, waitFor } = await import('./helpers.mjs');
    const { project, directory, env } = await initializedProject(t, { check: 'process.exit(0);\n' });
    const isolatedEnv = { ...env, APPDATA: join(directory, 'service account AppData') };
    const selected = projectAt(project);
    const name = windowsServiceName(selected);
    const marker = join(selected.runtime.service, 'windows-service.txt');
    const initial = await ptbk(['start', '--paused', '--raw'], { cwd: project, env: isolatedEnv });
    assert.equal(initial.code, 0, initial.output);
    const stopped = await ptbk(['stop', '--raw'], { cwd: project, env: isolatedEnv });
    assert.equal(stopped.code, 0, stopped.output);
    const saved = JSON.parse(await readFile(join(selected.runtime.service, 'launch.json'), 'utf8'));
    assert.equal(saved.persistent, true);
    assert.equal(saved.intentionallyStopped, true);
    await writeFile(marker, name, 'ascii');

    const launch = () => spawn(process.execPath, [BIN, 'start', '--resume-service', '--non-interactive', '--raw', '--path', project],
        { cwd: project, env: { ...isolatedEnv, PTBK_WINDOWS_SERVICE: name }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const child = launch();
    let output = '';
    let errors = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
    const ended = new Promise((resolve) => child.once('close', resolve));
    try {
        await waitFor(() => {
            if (child.exitCode !== null) throw new Error(output + errors);
            return output.includes('PTBK_WINDOWS_SERVICE_READY');
        }, { timeoutMs: 90000, message: 'the managed supervisor to become ready' });
        const status = await ptbk(['status', '--json'], { cwd: project, env: isolatedEnv });
        assert.equal(status.code, 0, status.output);
        const snapshot = JSON.parse(status.stdout);
        assert.equal(snapshot.service.state, 'pause', 'deliberately stopped work is not resumed at boot');
        const duplicate = await ptbk(['start', '--resume-service', '--non-interactive', '--raw'], { cwd: project, env: isolatedEnv });
        assert.notEqual(duplicate.code, 0);
        const force = await ptbk(['stop', '--force', '--raw'], { cwd: project, env: isolatedEnv });
        assert.equal(force.code, 0, force.output);
        await waitFor(() => child.exitCode !== null, { timeoutMs: 60000, message: 'SCM launcher to end with its supervisor' });
        assert.equal(await ended, 0, output + errors);
        const blocked = await ptbk(['start', '--raw'], { cwd: project, env: isolatedEnv });
        assert.notEqual(blocked.code, 0, 'a registered project may not create an independent daemon');
    } finally {
        await ptbk(['stop', '--force', '--raw'], { cwd: project, env: isolatedEnv }).catch(() => undefined);
        if (child.exitCode === null) child.kill();
        await rm(marker, { force: true });
    }
});
