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
    assert.deepEqual(AI_TOOL_ROUTES.map(wire), base.map(wire));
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
