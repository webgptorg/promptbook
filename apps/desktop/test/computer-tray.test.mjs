import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/** Drive the real private desktop bridge against a temporary engine installation and fake control clients. */
async function fixture(t) {
    const installation = await mkdtemp(join(tmpdir(), 'ptbk-desktop-tray-'));
    const dist = join(installation, 'dist');
    for (const directory of ['ui', 'service', 'project']) await mkdir(join(dist, directory), { recursive: true });
    const data = join(dist, 'rows.json');
    const actions = join(dist, 'actions');
    await writeFile(join(dist, 'package.json'), '{"type":"module"}');
    await writeFile(join(dist, 'fake.js'), [
        "import { appendFileSync, readFileSync } from 'node:fs';",
        "export const rows = () => JSON.parse(readFileSync(new URL('./rows.json', import.meta.url), 'utf8'));",
        "export const client = (root) => ({ async request(method) {",
        "    if (method === 'computer-indicator') {",
        "        const status = rows().find((row) => row.root === root)?.indicator;",
        "        if (!status) throw new Error('Unknown control method');",
        "        return status;",
        "    }",
        "    appendFileSync(new URL('./actions', import.meta.url), JSON.stringify({ root, method }) + '\\n');",
        "    return { applied: true };",
        "} });",
    ].join('\n'));
    await writeFile(join(dist, 'ui', 'global-dashboard.js'), [
        "import { client, rows } from '../fake.js';",
        "export const observeHost = async () => ({ rows: rows().map(({ root, instanceId }) => ({",
        "    projectRoot: root, status: 'live', engine: { instanceId }, client: client(root),",
        "})) });",
    ].join('\n'));
    await writeFile(join(dist, 'service', 'global-controls.js'), 'export const applyGlobalAction = () => {};');
    await writeFile(join(dist, 'service', 'control.js'), [
        "import { client, rows } from '../fake.js';",
        "export const lookupService = async (root) => {",
        "    const row = rows().find((item) => item.root === root);",
        "    return row && { state: 'running', engine: { compatible: true }, record: { instanceId: row.instanceId }, client: client(root) };",
        "};",
    ].join('\n'));
    await writeFile(join(dist, 'project', 'workspace.js'), 'export const projectAt = (root) => root;');
    await writeFile(data, '[]');
    const script = fileURLToPath(new URL('../bridge.mjs', import.meta.url));
    const bridge = fork(script, [installation], { execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    t.after(async () => {
        if (bridge.exitCode === null && bridge.signalCode === null) {
            const exited = once(bridge, 'exit');
            if (bridge.connected) bridge.disconnect();
            if (bridge.exitCode === null && bridge.signalCode === null) bridge.kill();
            await exited;
        }
        await rm(installation, { recursive: true, force: true });
    });
    const [ready] = await once(bridge, 'message');
    assert.deepEqual(ready, { ready: true });
    let sequence = 0;
    return {
        setRows: (rows) => writeFile(data, JSON.stringify(rows)),
        actions: async () => (await readFile(actions, 'utf8').catch((error) => {
            if (error.code !== 'ENOENT') throw error;
            return '';
        })).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)),
        async request(method, params = {}) {
            const id = ++sequence;
            const response = once(bridge, 'message');
            bridge.send({ id, method, params });
            const [message] = await response;
            assert.equal(message.id, id);
            if (message.error) throw new Error(message.error);
            return message.result;
        },
    };
}

test('native tray reports the attributed desktop owner without exposing it through renderer observation', { timeout: 10_000 }, async (t) => {
    const client = await fixture(t);
    const stopped = { root: 'a', instanceId: 'stopped-instance', indicator: { state: 'stopped' } };
    const paused = { root: 'b', instanceId: 'paused-instance', indicator: { state: 'paused', agent: 'Chatter' } };
    const active = { root: 'c', instanceId: 'active-instance', indicator: { state: 'active', agent: 'Fixer' } };
    const old = { root: 'd', instanceId: 'legacy-instance' };
    await client.setRows([stopped, paused, active, old]);
    assert.equal((await client.request('observe')).computer, undefined);
    assert.deepEqual((await client.request('tray-observe')).computer, { ...active.indicator, root: 'c', instanceId: 'active-instance' });
    await client.setRows([stopped, paused, old]);
    assert.deepEqual((await client.request('tray-observe')).computer, { ...paused.indicator, root: 'b', instanceId: 'paused-instance' });
    await client.setRows([old, { ...active, indicator: { state: 'idle' } }]);
    assert.equal((await client.request('tray-observe')).computer, undefined);
    assert.deepEqual(await client.actions(), []);
});

test('native tray controls target only the still-current attributed engine and explicit actions', { timeout: 10_000 }, async (t) => {
    const client = await fixture(t);
    const current = { root: 'a', instanceId: 'first', indicator: { state: 'active', agent: 'Chatter' } };
    await client.setRows([current]);
    const captured = (await client.request('tray-observe')).computer;
    await assert.rejects(client.request('tray-computer-action', { ...captured, action: 'quit' }), /no longer available/);
    await assert.rejects(client.request('tray-computer-action', { ...captured, action: 'resume' }), /no longer available/);
    await client.setRows([{ ...current, indicator: { ...current.indicator, agent: 'Fixer' } }]);
    await assert.rejects(client.request('tray-computer-action', { ...captured, action: 'pause' }), /has changed/);
    await client.setRows([{ ...current, instanceId: 'second' }]);
    await assert.rejects(client.request('tray-computer-action', { ...captured, action: 'stop' }), /has changed/);
    assert.deepEqual(await client.actions(), []);
    await client.setRows([{ ...current, indicator: { ...current.indicator, state: 'human-paused' } }]);
    assert.deepEqual(await client.request('tray-computer-action', { ...captured, action: 'pause' }), { applied: true }, 'using the mouse to open the tray must not invalidate pause');
    assert.deepEqual(await client.actions(), [{ root: 'a', method: 'computer-pause' }]);
});
