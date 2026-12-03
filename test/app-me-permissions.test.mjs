import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EngineApi, permissionsForUi } from '../dist/app/api/engine-api.js';
import { AccessStore } from '../dist/app/web/access.js';
import { temporaryDirectory } from './helpers.mjs';

/** Permissions UI 0.2.5 (the last release without `ai-tools@1`) parses `GET /me` against. */
const UI_0_2_5_PERMISSIONS = new Set(['agents.read', 'agents.write', 'agents.delete', 'agents.run', 'chats.read', 'chats.write', 'files.read', 'files.write', 'wallet.read', 'wallet.manage', 'members.read', 'members.manage', 'api-tokens.manage', 'settings.manage', 'security.read', 'audit.read', 'runs.read', 'runs.control', 'tasks.read', 'triggers.read', 'triggers.manage', 'integrations.read', 'integrations.manage', 'browser.watch', 'browser.control']);

/** Reads the owner's `GET /me` from an engine serving the given verified UI release (null: the engine's own page). */
async function ownerPermissions(t, servedVersion) {
    const root = await temporaryDirectory(t, 'me permissions');
    const access = await AccessStore.open(root);
    const client = { ip: '127.0.0.1', userAgent: 'me permissions test' };
    const owner = await access.addMember({ displayName: 'Owner', role: 'owner' });
    const actor = access.authenticate((await access.signIn(owner.id, null, client)).token, client);
    const engine = new EngineApi({ projectRoot: root, stateDirectory: root, engineId: () => 'aaaaaaaaaaaaaaaaaaaaaaaaaa', hostname: () => 'engine.example', dashboardUrl: () => undefined, security: () => undefined, ui: () => ({}), updates: { servedVersion } });
    const response = await engine.handle(new Request('https://engine.example/api/v1/me'), await actor, access);
    assert.equal(response.status, 200);
    return (await response.json()).permissions;
}

test('a published UI release never receives a permission it predates in GET /me', async (t) => {
    const permissions = await ownerPermissions(t, '0.2.5');
    assert.deepEqual(permissions.filter((permission) => !UI_0_2_5_PERMISSIONS.has(permission)), []);
    assert.ok(permissions.includes('settings.manage'));
});

test('a UI release that knows AI tools, and the engine page, receive every permission', async (t) => {
    for (const servedVersion of ['0.2.6', '0.3.0', null]) {
        const permissions = await ownerPermissions(t, servedVersion);
        assert.ok(permissions.includes('ai-tools.read') && permissions.includes('ai-tools.manage'), String(servedVersion));
    }
    assert.deepEqual(permissionsForUi(['ai-tools.read', 'agents.read'], '0.2.6-rc.1'), ['agents.read']);
});
