import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { desktopEnvironment, userEnvironment } from '../scripts/user-environment.mjs';
import { bootstrapProblem, desktopVersion, downloadInstaller, installRelease, installerAsset, parseChecksum, shouldInstall, waitForInstaller } from '../scripts/update-local-desktop.mjs';

/** A minimal Electron ASAR header (two Chromium Pickles) and its real package manifest bytes. */
function packageArchive(name, version) {
    const manifest = Buffer.from(JSON.stringify({ name, version }));
    const json = Buffer.from(JSON.stringify({ files: { 'package.json': { size: manifest.length, offset: '0' } } }));
    const headerSize = 8 + Math.ceil(json.length / 4) * 4;
    const header = Buffer.alloc(8 + headerSize);
    header.writeUInt32LE(4, 0);
    header.writeUInt32LE(headerSize, 4);
    header.writeUInt32LE(headerSize - 4, 8);
    header.writeUInt32LE(json.length, 12);
    json.copy(header, 16);
    return Buffer.concat([header, manifest]);
}

test('reads the packaged desktop version, including prerelease, without launching Electron', async () => {
    const work = await mkdtemp(join(tmpdir(), 'ptbk desktop version '));
    try {
        const path = join(work, 'app.asar');
        await writeFile(path, packageArchive('ptbk-desktop', '0.120.0-37'));
        assert.equal(await desktopVersion(path), '0.120.0-37');
        await writeFile(path, packageArchive('other', '0.120.0-37'));
        await assert.rejects(desktopVersion(path), /Invalid desktop package version/);
        await writeFile(path, packageArchive('ptbk-desktop', '0.120.0-37').subarray(0, -1));
        await assert.rejects(desktopVersion(path), /Incomplete desktop package manifest/);
    } finally { await rm(work, { recursive: true, force: true }); }
});

test('uses only the exact official release asset and its checksum', () => {
    const asset = installerAsset('0.120.0-37');
    assert.equal(asset.url, 'https://github.com/webgptorg/promptbook/releases/download/v0.120.0-37/Promptbook-Setup-0.120.0-37-windows-x64.exe');
    assert.throws(() => installerAsset('../other'), /Expected a released/);
    assert.equal(parseChecksum(`${'A'.repeat(64)}  ${asset.name}\n`, asset.name), 'a'.repeat(64));
    assert.throws(() => parseChecksum(`${'a'.repeat(64)}  other.exe`, asset.name), /invalid/);
    assert.throws(() => parseChecksum(`broken  ${asset.name}`, asset.name), /invalid/);
});

test('waits for the exact desktop artifact after npm publication and fails honestly on timeout', async () => {
    const asset = installerAsset('0.120.0-37');
    let time = 0;
    const clock = { now: () => time, wait: async (ms) => { time += ms; }, log: () => {} };
    assert.equal(await waitForInstaller(asset, { ...clock, readChecksum: async (asked) => {
        assert.deepEqual(asked, asset);
        return time >= 120_000 ? `${'b'.repeat(64)}  ${asset.name}` : undefined;
    } }), 'b'.repeat(64));
    assert.equal(time, 120_000);
    await assert.rejects(waitForInstaller(asset, { ...clock, readChecksum: async () => undefined, timeoutMs: 60_000 }), /not published in time/);
    await assert.rejects(waitForInstaller(asset, { ...clock, readChecksum: async () => undefined, readWorkflow: async () => ({ status: 'completed', url: 'run' }), graceMs: 60_000 }), /publish workflow finished without/);
});

test('never downgrades desktop or managed launcher on a retry', () => {
    assert.equal(shouldInstall('0.120.0-37', '0.120.0-36', '0.120.0-36', '0.120.0-36'), true);
    assert.equal(shouldInstall('0.120.0-37', '0.120.0-37', '0.120.0-36', '0.120.0-36'), true);
    assert.equal(shouldInstall('0.120.0-37', '0.120.0-37', '0.120.0-37', undefined), true);
    assert.equal(shouldInstall('0.120.0-37', '0.120.0-38', '0.120.0-38', '0.120.0-38'), false);
    assert.throws(() => shouldInstall('0.120.0-37', '0.120.0-36', '0.120.0-38', '0.120.0-38'), /Refusing to downgrade/);
    assert.throws(() => shouldInstall('0.120.0-37', '0.120.0-38', '0.120.0-36', '0.120.0-36'), /Refusing to downgrade/);
    assert.throws(() => shouldInstall('0.120.0-37', 'unknown', '0.120.0-36', '0.120.0-36'), /Could not establish/);
});


test('installer bytes must match the published digest before execution', async () => {
    const work = await mkdtemp(join(tmpdir(), 'ptbk installer bytes '));
    try {
        const asset = installerAsset('0.120.0-37');
        const bytes = Buffer.from('mock installer');
        const digest = createHash('sha256').update(bytes).digest('hex');
        const fetchAsset = async (url) => { assert.equal(url, asset.url); return new Response(bytes); };
        const path = join(work, 'verified.exe');
        await downloadInstaller(asset, digest, path, fetchAsset);
        assert.deepEqual(await readFile(path), bytes);
        await assert.rejects(downloadInstaller(asset, '0'.repeat(64), join(work, 'bad.exe'), fetchAsset), /SHA-256 did not match/);
    } finally { await rm(work, { recursive: true, force: true }); }
});

test('Windows system variables are found in every letter case, under one name', () => {
    for (const [local, system] of [['LOCALAPPDATA', 'SystemRoot'], ['LOCALAPPDATA', 'SYSTEMROOT'], ['LocalAppData', 'systemroot'], ['localappdata', 'Systemroot']]) {
        assert.deepEqual(userEnvironment({ [local]: 'C:\\local', [system]: 'C:\\Windows', Path: 'tools' }, 'win32'), { LOCALAPPDATA: 'C:\\local', SystemRoot: 'C:\\Windows', Path: 'tools' });
    }
    // A plain copy can carry several spellings: the child process must get exactly one.
    assert.deepEqual(userEnvironment({ SYSTEMROOT: 'other', SystemRoot: 'C:\\Windows', localappdata: '', LOCALAPPDATA: 'C:\\local' }, 'win32'), { LOCALAPPDATA: 'C:\\local', SystemRoot: 'C:\\Windows' });
    assert.deepEqual(userEnvironment({ localappdata: '' }, 'win32'), {});
    // Names are case-sensitive elsewhere.
    assert.deepEqual(userEnvironment({ localappdata: 'a', LOCALAPPDATA: 'b' }, 'linux'), { localappdata: 'a', LOCALAPPDATA: 'b' });
    assert.deepEqual(userEnvironment({ npm_config_cache: 'x', INIT_CWD: 'x', NODE_ENV: 'x', NODE_OPTIONS: '--trace-warnings' }, 'linux'), { NODE_OPTIONS: '--trace-warnings' });
});

test('the desktop client never inherits Node.js options, and the user\u2019s own environment stays unchanged', async () => {
    const source = { Node_Options: '--openssl-legacy-provider', NODE_OPTIONS: '--openssl-legacy-provider', ELECTRON_RUN_AS_NODE: '1', NODE_EXTRA_CA_CERTS: 'ca.pem', systemroot: 'C:\\Windows' };
    const before = { ...source };
    assert.deepEqual(desktopEnvironment(source, 'win32'), { NODE_EXTRA_CA_CERTS: 'ca.pem', SystemRoot: 'C:\\Windows' });
    assert.deepEqual(source, before);
    // A real child process, as the client is started.
    const env = desktopEnvironment({ ...process.env, NODE_OPTIONS: '--no-deprecation' });
    const { stdout } = await promisify(execFile)(process.execPath, ['-p', 'String(process.env.NODE_OPTIONS)'], { env });
    assert.equal(stdout.trim(), 'undefined');
});

test('an interrupted desktop preparation is completed once, and only the real versions count as success', async () => {
    const version = '0.120.0-37';
    const old = '0.120.0-36';
    /** Runs the installation against fixture versions: `installs` and `completes` are the states after each step. */
    const attempt = async ({ installs, completes, installError, completeError }) => {
        let state = { desktop: old, managed: old, runtime: old };
        const events = [];
        const result = await installRelease(version, {
            install: async () => { events.push('install'); state = installs; if (installError) throw new Error(installError); },
            completePreparation: async () => { events.push('complete'); state = completes ?? state; if (completeError) throw new Error(completeError); },
            readVersions: async () => state,
            readProblem: async () => 'STOP 5 [ptbk verification] fixture reason',
            log: (message) => events.push(message),
        }).then(() => undefined, (error) => error.message);
        return { result, events };
    };
    const done = { desktop: version, managed: version, runtime: version };
    assert.deepEqual(await attempt({ installs: done }), { result: undefined, events: ['install'] });

    const recovered = await attempt({ installs: { ...done, runtime: old }, installError: 'Command failed', completes: done });
    assert.equal(recovered.result, undefined);
    assert.match(recovered.events[1], /Command failed\nSTOP 5 \[ptbk verification\] fixture reason/);
    assert.equal(recovered.events[2], 'complete');

    // Old files mean that the installer itself failed: nothing of it can be completed.
    const refused = await attempt({ installs: { desktop: old, managed: old, runtime: old }, installError: 'Command failed' });
    assert.match(refused.result, /did not install desktop 0\.120\.0-37 \(found 0\.120\.0-36\)[^]*fixture reason/);
    assert.ok(!refused.events.includes('complete'));

    const failedAgain = await attempt({ installs: { ...done, managed: old }, installError: 'Command failed', completeError: 'exit 5' });
    assert.match(failedAgain.result, /repeated preparation failed: exit 5\nSTOP 5/);
    assert.equal(failedAgain.events.filter((event) => event === 'complete').length, 1);

    // A preparation which claims success without a working launcher stays a failure.
    const unverified = await attempt({ installs: { ...done, managed: undefined }, completes: { ...done, managed: undefined } });
    assert.match(unverified.result, /Expected desktop, managed CLI and desktop runtime 0\.120\.0-37, got 0\.120\.0-37, unknown, 0\.120\.0-37/);
});

test('reports the bootstrap reason of this attempt only', async () => {
    const work = await mkdtemp(join(tmpdir(), 'ptbk bootstrap log '));
    try {
        const since = Date.parse('2027-01-02T12:00:00Z');
        assert.equal(await bootstrapProblem(join(work, 'missing'), since), undefined);
        const old = join(work, 'bootstrap-20270102-120000-0a.log');
        await writeFile(old, '\uFEFF2027-01-02T12:00:00.0000000+01:00 Promptbook bootstrap\r\n2027-01-02T12:00:01.0000000+01:00 STOP 5 [ptbk verification] old reason\r\n');
        assert.equal(await bootstrapProblem(work, since), undefined);
        const current = join(work, 'bootstrap-20270102-130100-0b.log');
        await writeFile(current, '\uFEFF2027-01-02T13:01:00.0000000+01:00 Promptbook bootstrap\r\n2027-01-02T13:01:01.0000000+01:00 STOP 5 [ptbk verification] current reason\r\n');
        await writeFile(`${current}.report.txt`, 'not a log');
        assert.equal(await bootstrapProblem(work, since), `STOP 5 [ptbk verification] current reason (${current})`);
    } finally { await rm(work, { recursive: true, force: true }); }
});
