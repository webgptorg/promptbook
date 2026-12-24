import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { ipcAddress, startIpcServer } from '../dist/common/ipc.js';
import { git, initializedProject, ptbk, waitFor } from './helpers.mjs';

/** Unix sockets may be unavailable in a restricted build environment. */
async function hasIpc(t) {
    try {
        const probe = await startIpcServer(ipcAddress('integration-fixture:' + process.pid), async () => ({}));
        await probe.close();
    } catch (error) {
        if (error?.code === 'EPERM' || error?.code === 'EACCES') {
            t.skip('local IPC listeners are blocked in this environment');
            return false;
        }
        throw error;
    }
    return true;
}

test('The local CLI previews imports, approves exact sources and keeps Wallet input out of configuration and diagnostics', async (t) => {
    if (!(await hasIpc(t))) return;
    const { project, env } = await initializedProject(t);
    const secret = 'fixture-credential-not-for-output';
    const run = async (args, input, ok = true) => {
        const result = await ptbk([...args, '--raw'], { cwd: project, env, input });
        assert.ok(!result.output.includes(secret), 'the CLI must not echo the secret');
        if (ok) assert.equal(result.code, 0, result.output);
        else assert.notEqual(result.code, 0, result.output);
        return result.stdout;
    };
    const manage = async (args, input) => JSON.parse(await run(['integration', ...args, '--json'], input));
    const list = () => manage(['list']);
    await run(['start', '--paused', '--no-persist', '--no-server']);
    await run(['integration', 'oauth-finish'], 'http://127.0.0.1:8080/callback?code=' + secret, false);
    const url = 'https://service.test/mcp';
    const preview = await manage(
        ['preview', '--source', 'json', '--file', '-'],
        JSON.stringify({
            mcpServers: { crm: { url, headers: { Authorization: secret } } },
        }),
    );
    assert.deepEqual(preview.candidates, [{ name: 'crm', kind: 'http', url, enabled: false, credential: 'crm' }]);
    assert.deepEqual((await list()).items, []);
    const item = { ...preview.candidates[0], credential: 'protected-crm' };
    await manage(['save', '--file', '-'], JSON.stringify(item));
    await manage(['enable', 'crm']);
    assert.equal((await list()).items[0].status, 'needs-credential');
    assert.match(await run(['status']), /ptbk integration list/);
    await manage(['credential', 'crm', '--kind', 'api-key', '--header', 'X-Api-Key'], secret + '\n');
    const connected = await list();
    assert.equal(connected.credentials[0].name, 'protected-crm');
    assert.equal(connected.credentials[0].kind, 'api-key');
    assert.equal(connected.items[0].status, 'unchecked');
    assert.ok(!JSON.stringify(connected).includes(secret));
    assert.ok(!(await readFile(join(project, 'ptbk.json'), 'utf8')).includes(secret));
    assert.ok(!(await readFile(join(project, '.ptbk', 'wallet', 'credentials.json'), 'utf8')).includes(secret));
    await manage(['disable', 'crm']);
    await manage(['remove', 'crm']);
    assert.equal((await list()).credentials.length, 1);
    await manage(['forget-credential', 'protected-crm']);
    assert.deepEqual((await list()).credentials, []);
    await manage(['save', '--file', '-'], JSON.stringify({ name: 'program', kind: 'stdio', command: 'node', enabled: true }));
    assert.equal((await list()).items[0].status, 'needs-approval');
    await manage(['approve', 'program']);
    assert.equal((await list()).items[0].approved, true);
    await run(['integration', 'reject', 'ic_unknown'], undefined, false);
});

test('An accidental secret in a CLI argument is rejected without echoing any value', async () => {
    const secret = 'fixture-credential-not-for-output';
    for (const args of [
        ['credential', 'crm', secret],
        ['oauth-finish', 'http://127.0.0.1:8080/callback?code=' + secret],
    ]) {
        const result = await ptbk(['integration', ...args, '--raw']);
        assert.notEqual(result.code, 0);
        assert.ok(!result.output.includes(secret));
        assert.match(result.output, /standard input/);
    }
});

test('A task Book reaches a vanilla skill and a credentialed local MCP server through the real harness bridge', async (t) => {
    if (!(await hasIpc(t))) return;
    const { project, env } = await initializedProject(t, { check: 'process.exit(0)' });
    const run = async (args, input) => {
        const result = await ptbk([...args, '--raw'], { cwd: project, env, input });
        assert.equal(result.code, 0, result.output);
    };
    await mkdir(join(project, 'review'));
    await writeFile(join(project, 'review', 'SKILL.md'), '---\nname: review\ndescription: Check a total\n---\nCheck the invoice total.');
    await writeFile(
        join(project, 'server.mjs'),
        `
        import { createInterface } from 'node:readline';
        for await (const line of createInterface({ input: process.stdin })) {
            const { id, method } = JSON.parse(line);
            if (id === undefined) continue;
            const result = method === 'initialize'
                ? { protocolVersion: '2025-11-25', serverInfo: { name: 'local', version: '1' }, capabilities: { tools: {} } }
                : method === 'tools/list' ? { tools: [{ name: 'read_total', inputSchema: { type: 'object' } }] }
                : method === 'tools/call' ? { content: [{ type: 'text', text: process.env.CRM_KEY === 'fake-invoice-key' ? 'total 300' : 'missing' }] }
                : undefined;
            console.log(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error: { code: -32601, message: 'Unknown method' } }) }));
        }
    `,
    );
    await writeFile(
        join(project, 'tasks', 'invoice.book'),
        'TASK Check invoice\nTASK AGENT @Developer\nGOAL VERIFY_PROJECT_INTEGRATIONS\nUSE MCP {My CRM}\nSKILL ./review\n',
    );
    await git(project, ['add', 'server.mjs', 'review', 'tasks/invoice.book']);
    await git(project, ['commit', '-qm', 'Add integration fixtures']);
    await run(['start', '--paused', '--no-persist', '--no-server']);
    await run(
        ['integration', 'save', '--file', '-'],
        JSON.stringify({
            name: 'my-crm',
            kind: 'stdio',
            command: process.execPath,
            args: ['server.mjs'],
            enabled: true,
            envKey: 'CRM_KEY',
            credential: 'invoices',
        }),
    );
    await run(['integration', 'approve', 'my-crm']);
    await run(['integration', 'credential', 'my-crm'], 'fake-invoice-key\n');
    await run(['resume']);
    const evidence = await waitFor(async () => readFile(join(project, 'output', 'integration.json'), 'utf8').catch(() => undefined), {
        timeoutMs: 90_000,
        message: 'the task to use both project integrations',
    });
    const [instructions, result] = JSON.parse(evidence);
    assert.equal(instructions, 'Check the invoice total.');
    assert.match(result, /total 300/);
    assert.doesNotMatch(evidence, /fake-invoice-key/);
});
