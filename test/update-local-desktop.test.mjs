import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { desktopVersion, downloadInstaller, installerAsset, parseChecksum, shouldInstall, waitForInstaller } from '../scripts/update-local-desktop.mjs';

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
