import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

/** Loads the packaged shell preload without opening Electron or reading the physical clipboard. */
async function preload(pathForFile) {
    const calls = [];
    let api;
    const electron = {
        contextBridge: { exposeInMainWorld: (name, value) => { assert.equal(name, 'desktop'); api = value; } },
        ipcRenderer: { invoke: (channel, payload) => { calls.push({ channel, payload }); return Promise.resolve(payload); } },
        webUtils: { getPathForFile: pathForFile },
    };
    runInNewContext(await readFile(new URL('../preload.cjs', import.meta.url), 'utf8'), {
        require: (name) => { assert.equal(name, 'electron'); return electron; },
    });
    return { api, calls };
}

test('shell file capture uses the verified path for a native file and sends bytes for any pathless File', async () => {
    const fromDisk = new File(['image'], 'example.jpg');
    const screenshot = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'screenshot.png', { type: 'image/png' });
    const archive = new File([new Uint8Array([0, 0x80, 0xff])], 'archive.zip', { type: 'application/zip' });
    const { api, calls } = await preload((file) => file === fromDisk ? '/selected/example.jpg' : '');

    await api.captureAttachment(fromDisk);
    await api.captureAttachment(screenshot);
    await api.captureAttachment(archive);
    assert.deepEqual(calls.map(({ channel }) => channel), Array(3).fill('desktop:stage-attachment'));
    assert.equal(calls[0].payload.path, '/selected/example.jpg');
    assert.equal(calls[0].payload.kind, 'image');
    assert.equal(calls[0].payload.bytes, undefined);
    assert.equal(calls[1].payload.kind, 'image');
    assert.deepEqual(Array.from(new Uint8Array(calls[1].payload.bytes)), [0x89, 0x50, 0x4e, 0x47]);
    assert.equal(calls[2].payload.name, 'archive.zip');
    assert.equal(calls[2].payload.kind, 'file');
    assert.deepEqual(Array.from(new Uint8Array(calls[2].payload.bytes)), [0, 0x80, 0xff]);
});

test('shell does not read or forward oversized clipboard files', async () => {
    const { api, calls } = await preload(() => '');
    const file = new File(['a'], 'oversized.zip');
    Object.defineProperty(file, 'size', { value: 50 * 1024 * 1024 + 1 });
    Object.defineProperty(file, 'arrayBuffer', { value: () => assert.fail('oversized bytes must not be read') });
    await assert.rejects(api.captureAttachment(file), /50 MB/);
    assert.deepEqual(calls, []);
});
