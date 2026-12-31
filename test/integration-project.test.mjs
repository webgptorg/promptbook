import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { EngineApi } from '../dist/app/api/engine-api.js';
import { ALL_PERMISSIONS } from '../dist/app/web/access.js';
import { parseIntegrationDeclaration } from '../dist/integrations/declarations.js';
import { ProjectIntegrationService } from '../dist/integrations/project.js';
import { AgentCatalog } from '../dist/project/agents.js';
import { parseTools } from '../dist/tools/normalize.js';
import { planToolOperation } from '../dist/tools/operations.js';
import { ProjectIntegrations } from '../dist/vendor/project-integrations.js';
import { WalletSubEngine } from '../dist/wallet/wallet.js';
import { initRepository, temporaryDirectory } from './helpers.mjs';

/** Real Wallet, Book index, tool normalization and wire contract. Only the Git writer is replaced. */
async function fixture(t) {
    const directory = await temporaryDirectory(t);
    const root = join(directory, 'project');
    await initRepository(root);
    await mkdir(join(root, 'agents'));
    await writeFile(join(root, 'agents', 'sales.book'), 'AGENT Sales\nUSE MCP {My CRM}\nSKILL {Invoices}\n');
    const env = { ...process.env, PTBK_HOME: join(directory, 'host'), PTBK_HOST_UNLOCK: 'insecure-test-file' };
    const wallet = new WalletSubEngine({
        project: { root, runtime: { root: join(root, '.ptbk') } },
        env,
        log() {},
        onChange() {},
    });
    await wallet.initialize({ provisionIfEmpty: true });
    let config = [];
    const create = () =>
        new ProjectIntegrationService({
            root,
            env,
            wallet: wallet.integration,
            changed() {},
            records: () => parseTools(config).tools,
            write: async ({ operation }) => {
                const plan = planToolOperation(config, operation);
                config = plan.tools;
                assert.deepEqual(parseTools(config).problems, []);
                return { status: 'applied', summary: plan.summary, notes: [] };
            },
        });
    const integrations = create();
    await integrations.index(await AgentCatalog.load(root));
    const waits = [];
    const bridge = (declarations = [], task = 'tasks/issue.book') =>
        Object.fromEntries(
            integrations
                .tools({
                    agent: 'Other',
                    task,
                    declarations,
                    signal: new AbortController().signal,
                    onWalletWait: (id) => waits.push(id),
                    trace: { event: async () => {} },
                })
                .map((tool) => [tool.name, tool.handler]),
        );
    const api = new EngineApi({
        agenda: { wallet, integrations },
        projectRoot: root,
        stateDirectory: join(directory, 'app'),
        engineId: () => null,
        hostname: () => 'engine.test',
        dashboardUrl: () => null,
        security: () => undefined,
        ui: () => ({}),
    });
    const actor = { memberId: 'owner', displayName: 'Owner', role: 'owner', permissions: [...ALL_PERMISSIONS], stepUpFresh: true };
    const call = async (body, overrides = {}) => {
        const response = await api.handle(
            new Request('https://engine.test/api/v1/project-integrations', {
                method: body ? 'POST' : 'GET',
                ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
            }),
            { ...actor, ...overrides },
            { commitHarnessToolManagement: (_actor, fn) => fn(), recordAudit: async (name) => assert.equal(name, 'settings.update') },
        );
        return { status: response.status, body: await response.json() };
    };
    return { integrations, wallet, bridge, waits, create, root, call, config: () => config };
}

const item = { name: 'my-crm', kind: 'stdio', command: 'node', args: ['crm.mjs'], enabled: true };
const definition = { op: 'save', item };
const secret = 'fixture-private-key-3748966';

test('Owner-only management, persistent source approval and safe updates share the tools writer', async (t) => {
    const { call, integrations, create, config } = await fixture(t);
    assert.equal((await call(undefined, { role: 'admin' })).status, 403);
    assert.equal((await call(definition, { permissions: [] })).status, 403);
    assert.notEqual((await call(definition, { stepUpFresh: false })).status, 200);
    assert.equal(config().length, 0);
    assert.equal((await call()).body.attention.length, 2);
    assert.equal((await call(definition)).status, 200);
    const { items, attention } = ProjectIntegrations.parse((await call()).body);
    assert.deepEqual(items[0].agents, ['Sales']);
    assert.equal(items[0].status, 'needs-approval');
    assert.equal(attention.length, 2);
    assert.equal((await call({ op: 'approve', name: item.name, item })).status, 200);
    assert.equal(create().view().items[0].approved, true);
    const update = { ...item, args: ['new.mjs'] };
    await integrations.manage({ op: 'save', item: update });
    assert.equal(create().view().items[0].approved, false);
    await assert.rejects(integrations.manage({ op: 'approve', name: item.name, item }), /configuration changed/i);
    await assert.rejects(integrations.manage({ op: 'save', item: { ...item, name: 'mycrm' } }), /distinct/);
    const remote = { name: item.name, kind: 'http', url: 'https://crm.test/mcp', enabled: true };
    await integrations.manage({ op: 'save', item: remote });
    assert.deepEqual(config(), [{ type: 'MCP', variant: 'HTTP', name: item.name, isEnabled: true, url: remote.url }]);
    for (const op of ['disable', 'enable', 'remove']) await integrations.manage({ op, name: item.name });
    assert.deepEqual(config(), []);
});

test('Imports are inert disabled previews, excluding arguments, credentials, headers and server-supplied metadata', async (t) => {
    const { integrations, config, call } = await fixture(t);
    const content = JSON.stringify({
        mcpServers: {
            Local: { command: 'npx', args: ['-y', '@company/my-mcp'], env: { COMPANY_TOKEN: secret } },
            Remote: { url: 'https://remote.test/mcp', headers: { Authorization: secret }, enabled: true },
            Invalid: { url: 'https://remote.test?token=' + secret },
            Shell: { command: 'node', args: ['--token', secret] },
            ptbk: { command: 'node' },
        },
        padding: 'x'.repeat(5000),
    });
    const { status, body } = await call({ op: 'preview', content, source: 'json' });
    assert.equal(status, 200);
    assert.doesNotMatch(JSON.stringify(body), new RegExp(secret));
    assert.deepEqual(
        body.candidates.map((item) => item.name),
        ['local', 'remote', 'shell'],
    );
    assert.equal(body.candidates[0].envKey, 'COMPANY_TOKEN');
    assert.deepEqual(body.candidates[0].args, ['-y', '@company/my-mcp']);
    assert.ok(body.candidates.every((item) => !item.enabled));
    const toml = await integrations.manage({
        op: 'preview',
        source: 'toml',
        content: '[mcp_servers.crm]\nurl="https://crm.test"\nbearer_token_env_var="TOKEN"',
    });
    assert.equal(toml.candidates[0].credential, 'crm');
    assert.deepEqual(config(), []);
    await assert.rejects(integrations.manage({ op: 'save', item: { ...item, args: ['--api-key', secret] } }));
    await assert.rejects(integrations.manage({ op: 'save', item: { ...item, secret } }));
});

test('Unlisted project tools are available. Missing Wallet access waits once and resumes with bound, write-only credentials', async (t) => {
    const { integrations, wallet, waits, config, call, bridge } = await fixture(t);
    const crm = { ...item, envKey: 'CRM_TOKEN', credential: 'shared' };
    await integrations.manage({ op: 'save', item: crm });
    const tools = bridge();
    const [found] = JSON.parse((await tools.integration_search({})).text);
    assert.equal(found.preferred, false);
    const invoke = () => tools.integration_call({ integration: 'my-crm', action: 'list' });
    assert.equal((await invoke()).isError, true);
    assert.equal(integrations.action(waits[0]).state, 'pending');
    await integrations.manage({ op: 'approve', name: crm.name, item: crm });
    assert.equal(integrations.action(waits[0]).state, 'resolved');
    await invoke();
    await invoke();
    assert.equal(waits[1], waits[2]);
    assert.equal(wallet.action(waits[1]).state, 'pending');
    const response = await call({ op: 'credential', item: crm, name: crm.name, kind: 'bearer', value: secret });
    assert.equal(response.status, 200);
    assert.equal(wallet.action(waits[1]).state, 'resolved');
    assert.doesNotMatch(JSON.stringify([response, config(), (await call()).body]), new RegExp(secret));
    await integrations.manage({ op: 'remove', name: crm.name });
    await integrations.manage({ op: 'forget-credential', name: 'shared' });
    assert.deepEqual(wallet.integration.list(), []);
});

test('Vanilla skill activation, optional dependency hints, file reads and one-use consent bound to script bytes', async (t) => {
    const { integrations, root, bridge, waits } = await fixture(t);
    const folder = join(root, 'skills', 'invoices');
    await mkdir(join(folder, 'scripts'), { recursive: true });
    await mkdir(join(folder, 'agents'));
    const manifest = '---\nname: invoices\ndescription: Check balances\n---\nCompare invoices.\n';
    await writeFile(join(folder, 'SKILL.md'), manifest);
    await writeFile(join(folder, 'agents', 'openai.yaml'), 'dependencies:\n  tools:\n    - type: mcp\n      value: My CRM');
    const script = join(folder, 'scripts', 'check.mjs');
    await writeFile(script, 'console.log("reviewed")');
    await integrations.manage({ op: 'save', item: { name: 'invoices', kind: 'skill', url: './skills/invoices', enabled: true } });
    const tools = bridge([parseIntegrationDeclaration('SKILL', '@Invoices')]);
    const read = await tools.integration_call({ integration: 'invoices', action: 'skill' });
    assert.equal(JSON.parse(read.text).dependencies[0].available, false);
    assert.equal(JSON.parse(read.text).instructions, 'Compare invoices.');
    const run = () => tools.integration_call({ integration: 'invoices', action: 'script', path: 'scripts/check.mjs' });
    assert.equal((await run()).isError, true);
    assert.ok(waits[0].startsWith('script:'));
    await integrations.manage({ op: 'approve-script', id: waits[0] });
    await writeFile(script, 'console.log("changed")');
    assert.equal((await run()).isError, true);
    assert.notEqual(waits[0], waits[1]);
    await integrations.manage({ op: 'approve-script', id: waits[1] });
    assert.match((await run()).text, /changed/);
    assert.equal((await run()).isError, true);
    const rejected = waits.at(-1);
    await integrations.manage({ op: 'reject', id: rejected });
    assert.equal(integrations.action(rejected).state, 'dismissed');
    const before = waits.length;
    assert.match((await run()).text, /declined/);
    assert.equal(waits.length, before);
    assert.equal(await readFile(join(folder, 'SKILL.md'), 'utf8'), manifest);
    assert.equal((await tools.integration_call({ integration: 'https://elsewhere.test', action: 'list' })).isError, true);
});

test('Registering and approving an equivalent URL under another name wakes only the matching direct wait', async (t) => {
    const { integrations, bridge, waits } = await fixture(t);
    const tools = bridge([parseIntegrationDeclaration('USE', 'http://localhost:3030')]);
    const [found] = JSON.parse((await tools.integration_search({})).text);
    assert.equal((await tools.integration_call({ integration: found.integration, action: 'list' })).isError, true);
    assert.match(waits[0], /^setup:direct:/);
    const target = { name: 'billing', kind: 'http', url: 'http://localhost:3030/', enabled: true };
    await integrations.manage({ op: 'save', item: target });
    assert.equal(integrations.action(waits[0]).state, 'pending');
    await integrations.manage({ op: 'approve', name: target.name, item: target });
    assert.equal(integrations.action(waits[0]).state, 'resolved');
    assert.ok(!integrations.view().attention.some((entry) => entry.id === waits[0]));
});

test('Rejecting setup persists across restarts without suppressing a different task', async (t) => {
    const { integrations, bridge, waits, create, call } = await fixture(t);
    const requests = [parseIntegrationDeclaration('USE', '{Payroll}')];
    const invoke = (task) => bridge(requests, task).integration_call({ integration: 'Payroll', action: 'list' });
    assert.equal((await invoke()).isError, true);
    assert.equal(integrations.action(waits[0]).state, 'pending');
    assert.equal((await call({ op: 'reject', id: waits[0] })).status, 200);
    assert.equal(create().action(waits[0]).state, 'dismissed');
    assert.match((await invoke()).text, /declined/);
    assert.equal(waits.length, 1);
    await invoke('tasks/another.book');
    assert.notEqual(waits[1], waits[0]);
    assert.equal(integrations.action(waits[1]).state, 'pending');
});

test('The project API declines a pending Wallet request and reports that outcome to the task', async (t) => {
    const { wallet, call } = await fixture(t);
    const id = await wallet.integration.request({ name: 'crm', target: 'https://crm.test/mcp', agent: 'Sales', task: 'tasks/customer.book' });
    const attention = (await call()).body.attention.find((entry) => entry.id === id);
    assert.match(attention.message, /customer.book/);
    assert.equal((await call({ op: 'reject', id })).status, 200);
    assert.equal(wallet.action(id).state, 'dismissed');
    assert.equal((await call({ op: 'reject', id })).status, 404);
});

test('An implicit credential binding cannot silently become anonymous while Wallet is locked', async (t) => {
    const { integrations, wallet, bridge, waits } = await fixture(t);
    const source = { name: 'billing', kind: 'http', url: 'https://billing.test/mcp', enabled: true };
    await integrations.manage({ op: 'save', item: source });
    let locked = true;
    t.mock.method(wallet.integration, 'hasLockedCredentials', () => locked);
    assert.equal(integrations.view().items[0].status, 'needs-credential');
    const request = await bridge().integration_call({ integration: source.name, action: 'list' });
    assert.match(request.text, /Unlock the project Wallet/);
    assert.match(waits[0], /^setup:unlock:/);
    assert.equal(integrations.action(waits[0]).state, 'pending');
    locked = false;
    assert.equal(integrations.action(waits[0]).state, 'resolved');
    assert.equal(integrations.view().items[0].status, 'unchecked');
});
