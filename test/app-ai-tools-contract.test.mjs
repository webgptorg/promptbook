import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api } from '../dist/vendor/app-platform.js';
import { AI_TOOL_ROUTES, AiToolList } from '../dist/vendor/ai-tools.js';

// The base HTTP matcher and response writer can serve these updates by route ID; guards and wire framing stay unchanged.
function wire(route) {
    return {
        id: route.id, method: route.method, path: route.path, permission: route.permission,
        capability: route.capability, stepUp: route.stepUp, draft: route.draft, body: route.body?.kind,
        responses: Object.entries(route.responses).map(([status, response]) => [status, response.kind]),
    };
}

test('AI tools focused schema preserves all v1 HTTP routes, permissions and step-up', () => {
    const base = api.ENGINE_API_ROUTE_LIST.filter(route => route.path === '/ai-tools' || route.path.startsWith('/ai-tools/'));
    assert.deepEqual(AI_TOOL_ROUTES.filter(route => route.path !== '/ai-tool-management').map(wire), base.map(wire));
});

test('named harness management is independently negotiated and mutations require owner permission and step-up', () => {
    const routes = AI_TOOL_ROUTES.filter(route => route.path === '/ai-tool-management');
    assert.deepEqual(routes.map(route => [route.id, route.method, `${route.capability.id}@${route.capability.version}`, route.permission, Boolean(route.stepUp)]), [
        ['listManagedAiTools', 'GET', 'ai-tool-management@1', 'ai-tools.read', false],
        ['manageAiTool', 'POST', 'ai-tool-management@1', 'ai-tools.manage', true],
    ]);
    const manage = routes[1].body.schema;
    assert.equal(manage.safeParse({ action: 'add', variant: 'codex', name: 'work-codex' }).success, true);
    assert.equal(manage.safeParse({ action: 'remove', id: 'instance-123' }).success, false);
    assert.equal(manage.safeParse({ action: 'add', variant: 'codex', name: 'work-codex', apiKey: 'secret' }).success, false);
});

test('AI tools focused schema accepts only neutral catalog entries and old clients read only configured tools', () => {
    const configured = {
        id: 'claude-code', name: 'Claude Code', version: '2.1', auth: null, signInMethods: ['account'],
        checkedAt: null, checking: false, status: 'needs-sign-in', problem: { code: 'not-signed-in', message: 'Sign in.' },
    };
    const available = { ...configured, id: 'codex', name: 'Codex', status: 'not-configured', problem: null };
    const disabled = { ...available, id: 'gemini-cli', name: 'Gemini CLI', status: 'disabled' };
    const result = { items: [configured], availableItems: [available, disabled] };
    assert.equal(AiToolList.safeParse(result).success, true);
    assert.equal(AiToolList.safeParse({ items: [configured] }).success, true);
    assert.deepEqual(api.AiToolListReader.parse(result), { items: [configured] });
    assert.equal(AiToolList.safeParse({ items: [configured, available] }).success, false);
    assert.equal(AiToolList.safeParse({ items: [configured], availableItems: [{ ...available, problem: configured.problem }] }).success, false);
    const get = AI_TOOL_ROUTES.find(route => route.id === 'getAiTool');
    assert.equal(get.responses[200].schema.safeParse(available).success, true);
    const start = AI_TOOL_ROUTES.find(route => route.id === 'startAiToolSignIn');
    assert.equal(start.body.schema.safeParse({ method: 'api-key' }).success, true);
    assert.equal(start.body.schema.safeParse({ method: 'api-key', unknown: true }).success, false);
});

test('AI tools focused schema preserves temporary provider availability beside the neutral catalog', () => {
    const limited = {
        id: 'claude-code', name: 'Claude Code', version: '2.1', auth: { method: 'account', account: null }, signInMethods: ['account'],
        checkedAt: '2026-12-19T05:20:00Z', checking: false, status: 'error', problem: { code: 'quota-exceeded', message: 'Usage limit reached.' },
    };
    const availability = { kind: 'quota', recheckAt: '2026-12-19T05:21:00Z' };
    const catalog = [{ ...limited, id: 'codex', name: 'Codex', auth: null, checkedAt: null, status: 'not-configured', problem: null }];
    const result = { items: [{ ...limited, availability }], availableItems: catalog };
    // The strict response validates both features together, without reverting the active tool to a sign-in request.
    const list = AI_TOOL_ROUTES.find(route => route.id === 'listAiTools');
    assert.deepEqual(list.responses[200].schema.parse(result), result);
    // An older UI understands the active error status, ignoring only the fields it has never seen.
    assert.equal(api.AiToolListReader.parse(result).items[0].status, 'error');
    assert.equal(api.AiToolListReader.parse(result).items.length, 1);
});
