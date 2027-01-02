import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, mkdtemp, open, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { compareVersions } from '../src/common/semver.ts';
import { desktopEnvironment } from './user-environment.mjs';

/** The installer is prepared and published independently of the already-updated npm engine. */
const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));

/** The official release repository; version and filenames are validated before use. */
const releaseRoot = 'https://github.com/webgptorg/promptbook/releases';
/** Wait between release lookups; failed runs have a short grace period for a rerun. */
const pollInterval = 60_000;
/** Allow time for the publication job to finish verification or be retried. */
const failedWorkflowGrace = 20 * 60_000;
/** A queued release can take hours; do not wait indefinitely. */
const publicationTimeout = 12 * 60 * 60_000;
/** Native process execution, without a shell. */
const execute = promisify(execFile);

/** Read the real packaged version from Electron's ASAR archive, without starting an old client. */
export async function desktopVersion(archive) {
    const file = await open(archive, 'r');
    try {
        const prefix = Buffer.alloc(8);
        if ((await file.read(prefix, 0, 8, 0)).bytesRead !== 8 || prefix.readUInt32LE(0) !== 4) throw new Error('Invalid desktop archive.');
        const headerSize = prefix.readUInt32LE(4);
        if (headerSize < 8 || headerSize > 16 * 1024 * 1024) throw new Error('Invalid desktop archive header size.');
        const header = Buffer.alloc(headerSize);
        if ((await file.read(header, 0, headerSize, 8)).bytesRead !== headerSize) throw new Error('Incomplete desktop archive header.');
        const jsonSize = header.readUInt32LE(4);
        if (jsonSize > headerSize - 8) throw new Error('Invalid desktop archive header.');
        const entry = JSON.parse(header.toString('utf8', 8, 8 + jsonSize)).files?.['package.json'];
        const offset = Number(entry?.offset);
        if (!entry || entry.unpacked || !/^\d+$/.test(entry.offset) || !Number.isSafeInteger(offset) || !Number.isInteger(entry.size) || entry.size < 1 || entry.size > 1024 * 1024 || !Number.isSafeInteger(8 + headerSize + offset + entry.size)) throw new Error('Desktop package manifest is missing or invalid.');
        const manifest = Buffer.alloc(entry.size);
        if ((await file.read(manifest, 0, manifest.length, 8 + headerSize + offset)).bytesRead !== manifest.length) throw new Error('Incomplete desktop package manifest.');
        const { name, version } = JSON.parse(manifest.toString('utf8'));
        if (name !== 'ptbk-desktop' || typeof version !== 'string' || compareVersions(version, version) !== 0) throw new Error('Invalid desktop package version.');
        return version;
    } finally { await file.close(); }
}

/** Only the official exact-tag asset and its matching checksum are accepted. */
export function installerAsset(version) {
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) || compareVersions(version, version) !== 0) throw new Error('Expected a released ptbk version.');
    const name = `Promptbook-Setup-${version}-windows-x64.exe`;
    return { name, url: `${releaseRoot}/download/v${version}/${name}` };
}

/** The publisher writes a single SHA-256 and exact asset basename. Refuse mismatched or malformed records. */
export function parseChecksum(source, name) {
    const match = /^([a-f0-9]{64})[ \t]+([^\r\n]+)$/i.exec(source.trim());
    if (!match || match[2] !== name) throw new Error('The published Windows installer checksum is invalid.');
    return match[1].toLowerCase();
}

/** Wait for the checksum, published after the installer, without selecting a newer or unrelated release. */
export async function waitForInstaller(asset, { readChecksum, readWorkflow = async () => undefined, now, wait, log, timeoutMs = publicationTimeout, graceMs = failedWorkflowGrace }) {
    const started = now();
    let nextLog = started;
    let failedSince;
    while (true) {
        const checksum = await readChecksum(asset);
        if (checksum !== undefined) return parseChecksum(checksum, asset.name);
        const workflow = await readWorkflow();
        failedSince = workflow?.status === 'completed' ? failedSince ?? now() : undefined;
        if (failedSince !== undefined && now() - failedSince >= graceMs) throw new Error(`The publish workflow finished without ${asset.name} (${workflow.url}). Retry its failed jobs if appropriate, then run npm run release:update-local:all.`);
        if (now() - started >= timeoutMs) throw new Error(`The installer ${asset.name} was not published in time. Check ${releaseRoot} and retry npm run release:update-local:all without bumping the version.`);
        if (now() >= nextLog) {
            log(`Waiting for ${asset.name} and its checksum on GitHub Releases.`);
            nextLog = now() + 5 * pollInterval;
        }
        await wait(pollInterval);
    }
}

/** The public release feed needs no token. A transient missing checksum is retried. */
async function readChecksum(asset) {
    let response;
    try { response = await fetch(`${asset.url}.sha256?ptbk-local-update=${Date.now()}`, { signal: AbortSignal.timeout(30_000) }); }
    catch { return undefined; }
    if ([404, 429, 500, 502, 503, 504].includes(response.status)) { await response.body?.cancel(); return undefined; }
    if (!response.ok) throw new Error(`Could not read the installer checksum (HTTP ${response.status}).`);
    // The checksum must be tiny; do not buffer an arbitrary error/download page.
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
        length += chunk.length;
        if (length > 4096) throw new Error('The published checksum is too large.');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
}

/** Download the official installer into a private temporary directory and verify it before any execution. */
export async function downloadInstaller(asset, digest, path, fetchAsset = fetch) {
    const signal = AbortSignal.timeout(20 * 60_000);
    const response = await fetchAsset(asset.url, { signal });
    if (!response.ok || !response.body) throw new Error(`Could not download ${asset.name} (HTTP ${response.status}).`);
    let bytes = 0;
    const limit = new Transform({ transform(chunk, _encoding, callback) {
        bytes += chunk.length;
        callback(bytes > 1024 * 1024 * 1024 ? new Error('Installer exceeds the download limit.') : null, chunk);
    } });
    await pipeline(Readable.fromWeb(response.body), limit, createWriteStream(path, { flags: 'wx' }), { signal });
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    if (hash.digest('hex') !== digest) throw new Error('Installer SHA-256 did not match; the installer was not executed.');
}

/** Never downgrade a newer desktop or managed launcher, even when retrying an earlier release. */
export function shouldInstall(target, desktop, managed, runtime) {
    const desktopOrder = compareVersions(desktop, target);
    const managedOrder = managed === undefined ? -1 : compareVersions(managed, target);
    const runtimeOrder = runtime === undefined ? -1 : compareVersions(runtime, target);
    if (desktopOrder === undefined || managedOrder === undefined || runtimeOrder === undefined) throw new Error('Could not establish the installed Promptbook versions.');
    if (desktopOrder >= 0 && managedOrder >= 0 && runtimeOrder >= 0) return false;
    if (desktopOrder > 0 || managedOrder > 0 || runtimeOrder > 0) throw new Error('A newer Promptbook component is already installed. Refusing to downgrade; use the newer release checkout.');
    return true;
}

/** Execute only the known per-user installer, with arguments passed without a shell. */
async function run(command, args, env, timeout = 60_000) {
    return (await execute(command, args, { env, timeout, windowsHide: true })).stdout.trim();
}

/** The bootstrap's own (already redacted) reason of a failed preparation: the silent installer only returns exit code 1. */
export async function bootstrapProblem(directory, since) {
    const names = (await readdir(directory).catch(() => [])).filter((name) => /^bootstrap-\d{8}-\d{6}-[0-9a-f]+\.log$/.test(name)).sort().reverse();
    for (const name of names) {
        const path = join(directory, name);
        const lines = (await readFile(path, 'utf8')).replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
        // Every line starts with its ISO time; a log of an earlier attempt must not explain this one.
        if (!(Date.parse(lines[0]?.split(' ')[0]) >= since)) return undefined;
        const stop = lines.findLast((line) => / STOP \d+ /.test(line));
        if (stop) return `${stop.slice(stop.indexOf('STOP '))} (${path})`;
    }
    return undefined;
}

/**
 * Install the release and require that the desktop, the managed CLI and the desktop runtime all report it.
 *
 * When the installer placed the new desktop but its preparation failed, the same preparation is repeated once from the
 * installed files: it reuses finished steps and runs outside Setup, whose restrictions (such as RedirectionGuard) do not
 * apply to it. Nothing but the actual versions afterwards counts as success.
 */
export async function installRelease(version, { install, completePreparation, readVersions, readProblem, log }) {
    const isInstalled = ({ desktop, managed, runtime }) => desktop === version && managed === version && runtime === version;
    let problem;
    try { await install(); } catch (error) { problem = error.message.trim(); }
    let versions = await readVersions();
    if (!problem && isInstalled(versions)) return;
    const reason = [problem, await readProblem()].filter(Boolean).join('\n');
    if (versions.desktop !== version) throw new Error(`The installer did not install desktop ${version} (found ${versions.desktop}).${reason ? `\n${reason}` : ''}`);
    log(`The desktop files are installed, but their preparation did not finish; repeating it once.${reason ? `\n${reason}` : ''}`);
    try { await completePreparation(); } catch (error) {
        throw new Error([`The repeated preparation failed: ${error.message.trim()}`, await readProblem()].filter(Boolean).join('\n'));
    }
    versions = await readVersions();
    if (!isInstalled(versions)) throw new Error(`Expected desktop, managed CLI and desktop runtime ${version}, got ${versions.desktop}, ${versions.managed ?? 'unknown'}, ${versions.runtime ?? 'unknown'}.`);
}

/** Main desktop processes only: closing the Electron client must never kill a Node engine. */
async function desktopProcesses(executable, powershell, env) {
    const output = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference = 'Stop'; @(Get-Process -Name promptbook -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:PTBK_UPDATE_DESKTOP_EXE } | Select-Object Id, @{Name='MainWindowHandle'; Expression={[long]$_.MainWindowHandle}}) | ConvertTo-Json -Compress"], { ...env, PTBK_UPDATE_DESKTOP_EXE: executable });
    const parsed = output ? JSON.parse(output) : [];
    return Array.isArray(parsed) ? parsed : [parsed];
}

/** Install on the supported Windows host; no app or engine is stopped until the asset has been verified. */
async function main() {
    if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Automatic local desktop installation currently supports Windows x64 only. Use npm run release:update-local for the engine alone.');
    const { version } = JSON.parse(await readFile(join(repositoryRoot, 'package.json'), 'utf8'));
    const asset = installerAsset(version);
    const env = desktopEnvironment();
    const missing = ['LOCALAPPDATA', 'SystemRoot'].filter((name) => !env[name]);
    if (missing.length) throw new Error(`Cannot locate this Windows user’s Promptbook installation: ${missing.join(' and ')} is not set.`);
    const root = join(env.LOCALAPPDATA, 'Promptbook');
    const executable = join(root, 'Installer', 'desktop', 'promptbook.exe');
    const archive = join(root, 'Installer', 'desktop', 'resources', 'app.asar');
    const powershell = join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const launcher = join(root, 'terminal', 'bin', 'ptbk.cmd');
    const clock = { now: () => Date.now(), wait: (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms)), log: (message) => process.stdout.write(`${new Date().toLocaleTimeString()} ${message}\n`) };
    const readManagedVersion = async () => {
        try { await access(launcher); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
        try { return await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', '& $env:PTBK_UPDATE_CLI --version; exit $LASTEXITCODE'], { ...env, PTBK_UPDATE_CLI: launcher }); }
        catch (error) {
            // A broken launcher is what the installer repairs; after the installation an unknown version is a failure.
            clock.log(`The managed launcher does not report its version: ${error.message.trim()}`);
            return undefined;
        }
    };
    const readRuntimeVersion = async () => {
        try {
            // Windows PowerShell writes the runtime descriptor with a UTF-8 BOM.
            const descriptor = JSON.parse((await readFile(join(root, 'desktop', 'runtime.json'), 'utf8')).replace(/^\uFEFF/, ''));
            const manifest = JSON.parse(await readFile(join(descriptor.installation, 'package.json'), 'utf8'));
            if (manifest.name !== 'ptbk') throw new Error('The desktop runtime is not a ptbk installation.');
            return manifest.version;
        } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
    };
    try { await access(executable); } catch (error) {
        if (error.code === 'ENOENT') throw new Error(`No existing desktop client found at ${executable}. Install it once from GitHub Releases; the engine update has already completed.`);
        throw error;
    }
    if (!shouldInstall(version, await desktopVersion(archive), await readManagedVersion(), await readRuntimeVersion())) {
        clock.log(`The Windows desktop and managed launcher already serve at least ${version}.`);
        return;
    }
    const digest = await waitForInstaller(asset, { ...clock, readChecksum, readWorkflow: async () => {
        // Optional: the public checksum remains authoritative even without an authenticated GitHub CLI.
        try {
            const output = await run('gh', ['run', 'list', '--repo', 'webgptorg/promptbook', '--workflow', 'publish.yml', '--branch', `v${version}`, '--limit', '1', '--json', 'status,url'], env);
            return JSON.parse(output)[0];
        } catch { return undefined; }
    } });
    const work = await mkdtemp(join(tmpdir(), 'ptbk-local-desktop-'));
    const lockPath = join(root, 'release-update-desktop.lock');
    let lock;
    try {
        const installer = join(work, asset.name);
        clock.log(`Downloading and verifying ${asset.name}.`);
        await downloadInstaller(asset, digest, installer);
        // Serialize the short install phase, not the hours-long wait for independently published releases.
        try { lock = await open(lockPath, 'wx'); }
        catch (error) {
            if (error.code === 'EEXIST') throw new Error(`Another desktop update owns ${lockPath}. Retry when it exits (remove a stale lock only after checking no updater is running).`);
            throw error;
        }
        await lock.writeFile(`${process.pid}\n`);
        // Recheck after a potentially hours-long publication wait, before closing anything.
        if (!shouldInstall(version, await desktopVersion(archive), await readManagedVersion(), await readRuntimeVersion())) {
            clock.log('The desktop was already updated while waiting.');
            return;
        }
        const processes = await desktopProcesses(executable, powershell, env);
        if (processes.length) {
            clock.log('Closing only the desktop client; all project engines stay running.');
            await run(executable, ['--quit-client'], env);
            const deadline = clock.now() + 60_000;
            while ((await desktopProcesses(executable, powershell, env)).length) {
                if (clock.now() >= deadline) throw new Error('The desktop client did not quit. Close it normally and retry; no process was force-stopped.');
                await clock.wait(1000);
            }
        }
        try {
            clock.log(`Installing the verified desktop release ${version}.`);
            let started;
            await installRelease(version, {
                log: clock.log,
                install: () => {
                    started = clock.now();
                    return run(installer, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCLOSEAPPLICATIONS', '/NORESTARTAPPLICATIONS', '/COMPONENTS=core,desktop', '/PrepareOnly=yes', '/AllowPtbkReplacement=yes'], env, 30 * 60_000);
                },
                completePreparation: () => {
                    started = clock.now();
                    return run(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'Installer', 'bootstrap.ps1'), '-PromptbookVersion', version, '-SkipProject', '-NoLaunch', '-AllowPtbkReplacement', '-DesktopPath', executable], env, 30 * 60_000)
                        // The bootstrap's documented exit code 2: everything is prepared and no project was requested.
                        .catch((error) => { if (error.code !== 2) throw error; });
                },
                readVersions: async () => ({ desktop: await desktopVersion(archive), managed: await readManagedVersion(), runtime: await readRuntimeVersion() }),
                readProblem: () => bootstrapProblem(join(root, 'Installer'), started),
            });
            clock.log(`Promptbook desktop and managed CLI installed: ${version}.`);
        } finally {
            // Restore an existing client (including tray-only), not the user’s stopped projects.
            if (processes.length) {
                const hadWindow = processes.some((item) => Number(item.MainWindowHandle) !== 0);
                const child = spawn(executable, hadWindow ? ['--skip-init'] : ['--tray'], { env, detached: true, stdio: 'ignore', windowsHide: !hadWindow });
                await new Promise((resolveStart, reject) => { child.once('spawn', resolveStart); child.once('error', reject); }).catch((error) => {
                    clock.log(`Could not reopen the desktop: ${error.message}. Open Promptbook from the Start menu.`);
                    process.exitCode = 1;
                });
                child.unref();
            }
        }
    } finally {
        if (lock) { await lock.close(); await rm(lockPath, { force: true }); }
        await rm(work, { recursive: true, force: true });
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main().catch((error) => { process.stderr.write(`Desktop update incomplete: ${error.message}\nThe engine release is not rolled back. Retry npm run release:update-local:all without bumping the version.\n`); process.exitCode = 1; });
}
