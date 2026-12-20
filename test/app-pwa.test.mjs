import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EngineApi } from '../dist/app/api/engine-api.js';
import { deriveEngineFingerprint } from '../dist/app/identity.js';
import { AccessStore } from '../dist/app/web/access.js';
import { Gateway, SESSION_COOKIE_NAME } from '../dist/app/web/gateway.js';
import { temporaryDirectory } from './helpers.mjs';

/** An actual gateway, engine API and member session; no public project metadata or UI fallback. */
async function fixture(t, projectName = 'pavolhejny-social', engineId = 'aaaaaaaaaaaaaaaaaaaaaaaaaa', onboarding = false) {
    const beforeRemoval = [];
    const root = await temporaryDirectory(t, 'pwa', beforeRemoval);
    const access = await AccessStore.open(root);
    beforeRemoval.push(() => access.flush());
    const host = `${engineId}.engine.test`;
    const engine = new EngineApi({
        agenda: { snapshot: () => ({ project: { name: projectName } }) },
        projectRoot: root, stateDirectory: root, engineId: () => engineId, hostname: () => host,
        dashboardUrl: () => undefined, security: () => undefined, ui: () => ({}),
    });
    const client = { ip: '127.0.0.1', userAgent: 'PWA test' };
    const owner = await access.addMember({ displayName: 'Owner', role: 'owner' });
    const viewer = await access.addMember({ displayName: 'Viewer', role: 'viewer' });
    const cookie = (await access.signIn(owner.id, null, client)).token;
    const viewerCookie = (await access.signIn(viewer.id, null, client)).token;
    const gateway = new Gateway({
        access, engineId, fingerprint: deriveEngineFingerprint(engineId),
        ...(onboarding ? { onboarding: true } : { pwaProjectName: () => engine.projectDisplayName() }),
        api: (request, actor) => engine.handle(request, actor, access),
        documents: async () => new Response('Signed UI', { headers: { 'content-type': 'text/html' } }),
    });
    const call = (path, { token = cookie, method = 'GET', body, headers = {} } = {}) => gateway.handle(new Request(`https://${host}${path}`, {
        method,
        headers: { host, origin: `https://${host}`, 'sec-fetch-site': 'same-origin', 'user-agent': client.userAgent,
            ...(token ? { cookie: `${SESSION_COOKIE_NAME}=${token}` } : {}),
            ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { hostname: host, clientIp: client.ip });
    return { access, call, cookie, viewerCookie, host };
}

test('installed identity uses the current project display name, fullscreen and stable per-origin launch scope', async t => {
    const a = await fixture(t);
    const b = await fixture(t, 'Účetnictví & daně', 'bbbbbbbbbbbbbbbbbbbbbbbbbb');
    const getManifest = async ({ call }, options) => {
        const response = await call('/manifest.webmanifest', options);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-type'), 'application/manifest+json');
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
        return await response.json();
    };
    const first = await getManifest(a);
    assert.equal(first.name, 'pavolhejny-social');
    assert.equal(first.short_name, first.name);
    assert.equal(first.display, 'fullscreen');
    assert.equal(first.start_url, '/');
    assert.equal(first.scope, '/');
    assert.equal(first.id, '/');
    assert.equal((await getManifest(b)).name, 'Účetnictví & daně');
    assert.notEqual(new URL(first.id, `https://${a.host}`).href, new URL(first.id, `https://${b.host}`).href);
    assert.deepEqual(await getManifest(a, { token: a.viewerCookie }), first);
    const renamed = 'Můj nový název – "vývoj"';
    assert.equal((await a.call('/api/v1/settings', { method: 'PATCH', body: { name: renamed } })).status, 200);
    const engine = await (await a.call('/api/v1/engine')).json();
    const updated = await getManifest(a);
    assert.deepEqual(updated, { ...first, name: renamed, short_name: renamed });
    assert.equal(updated.name, engine.name);
    assert.equal((await getManifest(b)).name, 'Účetnictví & daně');
    const head = await a.call('/manifest.webmanifest', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-type'), 'application/manifest+json');
    assert.equal(await head.text(), '');
});

test('project metadata requires a valid session; only allowlisted generic icon PNGs bypass it', async t => {
    const { call, access, cookie } = await fixture(t);
    const manifest = await (await call('/manifest.webmanifest')).json();
    assert.deepEqual(manifest.icons.map(({ sizes, purpose }) => [sizes, purpose]), [['192x192', 'any'], ['512x512', 'any'], ['512x512', 'maskable']]);
    for (const token of [null, 'invalid']) {
        const response = await call('/manifest.webmanifest', { token, headers: { accept: 'text/html' } });
        assert.equal(response.status, 401);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.doesNotMatch(await response.text(), /pavolhejny-social/);
    }
    for (const icon of manifest.icons) {
        const response = await call(icon.src, { token: null });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-type'), 'image/png');
        assert.match(response.headers.get('cache-control'), /immutable/);
        const bytes = Buffer.from(await response.arrayBuffer());
        assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        assert.equal(bytes.subarray(12, 16).toString(), 'IHDR');
        assert.equal(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, icon.sizes);
        const head = await call(icon.src, { token: null, method: 'HEAD' });
        assert.equal(head.status, 200);
        assert.equal(head.headers.get('content-length'), String(bytes.length));
        assert.equal(await head.text(), '');
    }
    for (const path of ['/pwa/', '/pwa/unknown.png', '/pwa/%2e%2e%2faccess.json']) {
        const response = await call(path, { headers: { accept: 'text/html' } });
        assert.equal(response.status, 404);
        assert.doesNotMatch(await response.text(), /Signed UI/);
    }
    assert.equal((await call('/manifest.webmanifest', { method: 'POST' })).status, 405);
    assert.equal((await call(manifest.icons[0].src, { method: 'POST' })).status, 405);
    assert.equal((await call(manifest.icons[0].src, { headers: { host: 'wrong.test' } })).status, 421);
    assert.equal(await (await call('/agents/1')).text(), 'Signed UI');
    assert.equal((await call('/', { token: null })).status, 303);
    await access.revokeSessions(() => true);
    assert.equal((await call('/manifest.webmanifest', { token: cookie })).status, 401);
    assert.equal((await call(manifest.icons[0].src, { token: null })).status, 200);
});

test('the pre-project setup does not publish an installable project manifest', async t => {
    const { call } = await fixture(t, 'Draft', 'aaaaaaaaaaaaaaaaaaaaaaaaaa', true);
    assert.equal((await call('/manifest.webmanifest')).status, 404);
    assert.equal((await call('/manifest.webmanifest', { token: null })).status, 401);
});
