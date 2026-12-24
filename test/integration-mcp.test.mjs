import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { AccessRequired, IntegrationProblem, runMcp } from '../dist/integrations/mcp.js';
import { temporaryDirectory } from './helpers.mjs';

/** No live third-party services. The same RPC tool schema is advertised over each real transport. */
const tool = {
    name: 'invoice_lookup',
    inputSchema: { type: 'object', properties: { number: { type: 'integer', minimum: 1 } }, required: ['number'], additionalProperties: false },
};
const operation = { action: 'tool', name: tool.name, args: { number: 12 } };
const credential = { header: 'Authorization', kind: 'bearer', value: 'test-credential' };
const listing = { action: 'list' };
const skillUri = 'skill://company/invoice-review/SKILL.md';
const skillText = '---\nname: invoice-review\ndescription: Check invoices\n---\nCompare the totals.\n';
const skill = {
    uri: skillUri, frontmatter: { name: 'invoice-review', description: 'Check invoices' },
    resources: [{ uri: skillUri, size: Buffer.byteLength(skillText), digest: 'sha256:' + createHash('sha256').update(skillText).digest('hex') }],
};
const capabilities = { tools: {}, resources: {}, prompts: {}, extensions: { 'io.modelcontextprotocol/skills': {} } };

/** A minimal fixture with pagination, skills, prompts, resource reads and transport-independent error replies. */
function rpc(message, mode) {
    const { method, params, id } = message;
    const cache = { ttlMs: 0, cacheScope: 'private' };
    const envelope = { jsonrpc: '2.0', id };
    if (id === undefined) return undefined;
    let result;
    switch (method) {
        case 'server/discover':
            if (mode !== 'modern') return { ...envelope, error: { code: -32601, message: 'Unknown method' } };
            result = { ...cache, supportedVersions: ['2026-07-28'], capabilities };
            break;
        case 'initialize':
            result = { protocolVersion: '2025-11-25', serverInfo: { name: 'billing', version: '1' }, capabilities };
            break;
        case 'tools/list':
            result = params?.cursor === 'invoices' ? { ...cache, tools: [tool] } : { ...cache, tools: [], nextCursor: 'invoices' };
            break;
        case 'tools/call':
            if (mode === 'error') return { ...envelope, error: { code: -32603, message: 'Fixture offline' } };
            result = { content: [{ type: 'text', text: 'Invoice ' + params.arguments.number }] };
            break;
        case 'prompts/list': result = { ...cache, prompts: [{ name: 'review' }] }; break;
        case 'prompts/get': result = { messages: [{ role: 'user', content: { type: 'text', text: params.arguments.locale } }] }; break;
        case 'resources/list': result = { ...cache, resources: [{ uri: 'billing://terms', name: 'Terms' }] }; break;
        case 'resources/read':
            result = { ...cache, contents: [{ uri: params.uri, text: params.uri === skillUri ? skillText + (mode === 'modified' ? '!' : '') : 'Net 30' }] };
            break;
        case 'skills/list': result = { ...cache, skills: [skill] }; break;
        default: return { ...envelope, error: { code: -32601, message: 'Unknown method' } };
    }
    if (mode === 'modern') result.resultType = 'complete';
    return { ...envelope, result };
}

/** Loopback only. Record requests so tests verify where credentials went and whether effects were repeated. */
async function fixture(t, mode = 'http', onRequest) {
    const requests = [];
    let stream;
    const server = createServer(async (req, res) => {
        if (mode === 'sse' && req.method === 'GET') {
            stream = res;
            requests.push({ path: req.url, headers: req.headers, method: 'connect' });
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
            res.write('event: endpoint\ndata: /messages?session=local\n\n');
            return;
        }
        if (req.method !== 'POST') {
            res.writeHead(405).end();
            return;
        }
        let body = '';
        for await (const chunk of req) body += chunk;
        const message = JSON.parse(body);
        requests.push({ path: req.url, headers: req.headers, method: message.method });
        onRequest?.(message.method);
        if (mode === 'hang' || (mode === 'abort' && message.method === 'tools/call')) return;
        if (mode === 'auth') return res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end('private-response');
        if (mode === 'redirect') return res.writeHead(307, { Location: '/different-service' }).end();
        const reply = rpc(message, mode);
        if (!reply || mode === 'sse') {
            res.writeHead(202).end();
            if (reply) stream.write('event: message\ndata: ' + JSON.stringify(reply) + '\n\n');
            return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
        server.close();
        server.closeAllConnections();
    });
    const kind = mode === 'sse' ? 'sse' : 'http';
    const item = { name: 'billing', enabled: true, kind, url: `http://127.0.0.1:${server.address().port}/mcp` };
    const invoke = (action, options = {}) => runMcp({ root: process.cwd(), item, approved: true, signal: AbortSignal.timeout(10_000), ...options }, action);
    return { requests, invoke };
}

test('stdio launches the configured program in the project, binds one credential and validates before dispatch', async (t) => {
    const root = await temporaryDirectory(t);
    const program = join(root, 'fixture server.mjs');
    const history = join(root, 'history.jsonl');
    const previous = process.env.PTBK_FIXTURE_SECRET;
    process.env.PTBK_FIXTURE_SECRET = 'must-not-be-inherited';
    t.after(() => {
        if (previous === undefined) delete process.env.PTBK_FIXTURE_SECRET;
        else process.env.PTBK_FIXTURE_SECRET = previous;
    });
    await writeFile(program, `
        import { createInterface } from 'node:readline';
        import { appendFileSync } from 'node:fs';
        const tool = ${JSON.stringify(tool)};
        for await (const line of createInterface({ input: process.stdin })) {
            const { id, method, params } = JSON.parse(line);
            if (id === undefined) continue;
            const envelope = { jsonrpc: '2.0', id };
            if (method === 'initialize') envelope.result = { protocolVersion: '2025-11-25', serverInfo: { name: 'fixture', version: '1' }, capabilities: { tools: {} } };
            else if (method === 'tools/list') envelope.result = { tools: [tool] };
            else if (method === 'tools/call') {
                const check = { bound: process.env.BILLING_KEY === 'test-credential', clean: process.env.PTBK_FIXTURE_SECRET === undefined, arg: process.argv[2] };
                appendFileSync('history.jsonl', JSON.stringify(params.arguments) + '\\n');
                envelope.result = { content: [{ type: 'text', text: JSON.stringify(check) }] };
            } else envelope.error = { code: -32601, message: 'Unknown method' };
            console.log(JSON.stringify(envelope));
        }
    `);
    const item = { name: 'billing', enabled: true, kind: 'stdio', command: process.execPath, args: [program, 'quoted value'], envKey: 'BILLING_KEY' };
    const invoke = (action) => runMcp({ root, item, credential, approved: true, signal: AbortSignal.timeout(10_000) }, action);
    assert.deepEqual((await invoke(listing)).tools.map(({ name }) => name), [tool.name]);
    const result = await invoke(operation);
    assert.deepEqual(JSON.parse(result.content[0].text), { bound: true, clean: true, arg: 'quoted value' });
    await assert.rejects(invoke({ ...operation, args: { number: '12' } }), IntegrationProblem);
    await assert.rejects(invoke({ ...operation, name: 'missing' }), IntegrationProblem);
    assert.equal(await readFile(history, 'utf8'), '{"number":12}\n');
});

test('streamable HTTP denies unapproved loopback, lists all pages and verifies the MCP skill before returning it', async (t) => {
    const { invoke, requests } = await fixture(t);
    await assert.rejects(invoke(listing, { approved: false, credential }));
    assert.equal(requests.length, 0);
    const catalog = await invoke(listing, { credential });
    assert.deepEqual(catalog.tools.map(({ name }) => name), [tool.name]);
    assert.deepEqual(catalog.prompts.map(({ name }) => name), ['review']);
    assert.deepEqual(catalog.resources.map(({ uri }) => uri), ['billing://terms']);
    assert.deepEqual(catalog.skills, [skill.frontmatter]);
    assert.ok(requests.every(({ headers }) => headers.authorization === 'Bearer test-credential'));
    assert.equal((await invoke(operation)).content[0].text, 'Invoice 12');
    assert.equal((await invoke({ action: 'resource', name: 'billing://terms' })).contents[0].text, 'Net 30');
    assert.equal((await invoke({ action: 'prompt', name: 'review', args: { locale: 'cs' } })).messages[0].content.text, 'cs');
    assert.deepEqual(await invoke({ action: 'skill', name: 'Invoice Review' }), { name: 'Invoice Review', verified: true, text: skillText });
    assert.equal(requests.filter(({ method }) => method === 'tools/call').length, 1);
    assert.ok(requests.every(({ path }) => path === '/mcp'));
    const modified = await fixture(t, 'modified');
    await assert.rejects(modified.invoke({ action: 'skill', name: 'invoice-review' }), /bytes|size|digest/i);
});

test('modern discovery advertises tools without a legacy initialize call', async (t) => {
    const { requests, invoke } = await fixture(t, 'modern');
    assert.equal((await invoke(operation)).content[0].text, 'Invoice 12');
    assert.ok(requests.some(({ method }) => method === 'server/discover'));
    assert.ok(!requests.some(({ method }) => method === 'initialize'));
});

test('legacy SSE uses the announced same-origin message endpoint with an explicit API key', async (t) => {
    const { requests, invoke } = await fixture(t, 'sse');
    const result = await invoke(operation, { credential: { kind: 'api-key', header: 'X-Test-Token', value: 'test-key' } });
    assert.equal(result.content[0].text, 'Invoice 12');
    assert.equal(requests[0].method, 'connect');
    assert.ok(requests.slice(1).every(({ path }) => path === '/messages?session=local'));
    assert.ok(requests.every(({ headers }) => headers['x-test-token'] === 'test-key'));
});

test('HTTP challenges, redirects and RPC failures never silently replay an operation', async (t) => {
    const unauthorized = await fixture(t, 'auth');
    await assert.rejects(unauthorized.invoke(listing), (error) => error instanceof AccessRequired && !error.message.includes('private-response'));
    const redirect = await fixture(t, 'redirect');
    await assert.rejects(redirect.invoke(listing, { credential }));
    assert.ok(redirect.requests.length && redirect.requests.every(({ path }) => path === '/mcp'));
    const outage = await fixture(t, 'error');
    await assert.rejects(outage.invoke(operation), /Fixture offline/);
    assert.equal(outage.requests.filter(({ method }) => method === 'tools/call').length, 1);
});

test('MCP honors cancellation before connect, during a call and while a server never answers', async (t) => {
    const controller = new AbortController();
    const { invoke, requests } = await fixture(t, 'abort', (method) => {
        if (method === 'tools/call') controller.abort();
    });
    await assert.rejects(invoke(listing, { signal: AbortSignal.abort() }));
    assert.equal(requests.length, 0);
    await assert.rejects(invoke(operation, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) }));
    assert.equal(requests.filter(({ method }) => method === 'tools/call').length, 1);
    const stalled = await fixture(t, 'hang');
    const signal = AbortSignal.timeout(200);
    await assert.rejects(stalled.invoke(listing, { signal }));
    assert.equal(signal.aborted, true);
});
