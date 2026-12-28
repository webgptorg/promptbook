import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { EngineApi } from '../dist/app/api/engine-api.js';
import { temporaryDirectory } from './helpers.mjs';
import { ManualBrowserPolicy } from '../dist/app/web/manual-browser-policy.js';
import { WalletLive } from '../dist/app/web/wallet-live.js';
import { MANUAL_BROWSER_ROUTES } from '../dist/vendor/manual-browser.js';

const actor = {
    role: 'owner',
    sessionId: 'owner-session',
    permissions: ['wallet.manage', 'browser.watch', 'browser.control'],
    stepUpFresh: true,
};

test('manual navigation permits only named HTTPS origins with exclusively public DNS answers', async () => {
    const answers = {
        'github.com': [{address: '140.82.121.4', family: 4}],
        'mixed.com': [{address: '140.82.121.4', family: 4}, {address: '10.0.0.1', family: 4}],
        'private.com': [{address: '192.168.10.1', family: 4}],
        'ipv6.com': [{address: '::ffff:127.0.0.1', family: 6}],
        'linklocal.com': [{address: 'fe80::1', family: 6}],
        'engine.com': [{address: '140.82.121.4', family: 4}],
    };
    const policy = new ManualBrowserPolicy(origin => origin === 'https://engine.com', async host => answers[host] ?? []);
    for (const origin of ['http://github.com', 'https://localhost', 'https://127.0.0.1', 'https://[::1]',
        'https://router.local', 'https://github.com.', 'https://github.com/path', 'https://mixed.com',
        'https://private.com', 'https://ipv6.com', 'https://linklocal.com', 'https://engine.com', 'https://missing.com']) {
        assert.equal(await policy.check(origin), false, origin);
        assert.equal(policy.allowed(origin), false, origin);
    }
    assert.equal(await policy.check('https://github.com'), true);
    assert.equal(policy.allowed('https://github.com'), true);
});

test('manual sessions are private, independent, prolonged, and use a strict vendored contract', async (t) => {
    const origin = 'https://github.com';
    const closed = [];
    const policy = new ManualBrowserPolicy(() => false, async () => [{address: '140.82.121.4', family: 4}]);
    let opened = 0;
    const live = new WalletLive(async () => ({kind: 'problem', code: 'not-found'}), () => false, new Set(), undefined, {
        tools: () => ['chromium', 'chrome'],
        open: async (browser, address, url) => {
            assert.equal(address, origin);
            assert.equal(url, origin + '/login');
            await policy.check(address);
            const id = 'private-' + ++opened;
            return {kind: 'open', binding: {origin: address, policy, tab: {
                id, grant: 'grant', over: false,
                view: () => ({browser}), authorized: grant => grant === 'grant',
                endUse: async () => { closed.push(id); },
            }}};
        },
        accounts: () => [{id: 'login-1', account: 'Owner'}],
        fill: async () => false,
    });
    t.after(() => live.close());
    const route = MANUAL_BROWSER_ROUTES.find(route => route.id === 'openManualBrowser');
    const body = {browser: 'chrome', origin, url: origin + '/login'};
    assert.equal(route.body.schema.safeParse(body).success, true);
    assert.equal(route.body.schema.safeParse({...body, origin: 'https://localhost'}).success, false);
    assert.equal(route.body.schema.safeParse({...body, url: 'https://other.com/login'}).success, false);
    assert.deepEqual((await live.route('listManualBrowserTools', actor, {}, {})).data.items, ['chromium', 'chrome']);
    assert.equal((await live.route('openManualBrowser', {...actor, stepUpFresh: false}, {}, body)).problem.code, 'step-up-required');
    assert.equal((await live.route('openManualBrowser', actor, {}, {...body, browser:'disabled'})).problem.code, 'not-found');
    const first = (await live.route('openManualBrowser', actor, {}, body)).data;
    const second = (await live.route('openManualBrowser', actor, {}, {...body, browser:'chromium'})).data;
    assert.equal(first.kind, 'manual');
    assert.equal(first.browser, 'chrome');
    assert.equal(second.browser, 'chromium');
    assert.notEqual(first.id, second.id);
    assert.equal(Date.parse(first.endsAt) - Date.parse(first.openedAt), 24 * 60 * 60_000);
    const params = {sessionId: first.id};
    assert.equal((await live.route('getManualBrowserWallet', {...actor, sessionId:'someone-else'}, params, {})).problem.code, 'not-found');
    const wallet = (await live.route('getManualBrowserWallet', actor, params, {})).data;
    assert.deepEqual(wallet, {origin, accounts:[{id:'login-1',account:'Owner'}], offer:null});
    assert.equal((await live.route('actManualBrowserWallet', actor, params, {kind:'fill', origin, recordId:'login-1'})).problem.code, 'browser-busy');
    assert.equal((await live.route('endBrowserSession', actor, params, {})).data.status, 'ended');
    assert.deepEqual(closed, ['private-1']);
    assert.equal((await live.route('getBrowserSession', actor, {sessionId:second.id}, {})).data.status, 'open');
});

test('the project advertises the manual Browser page even when all browser profiles are disabled', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk manual-browser empty');
    const live = new WalletLive(async () => ({kind: 'problem', code: 'not-found'}), () => false, new Set(), undefined, {
        tools: () => [],
        open: async () => { throw new Error('there is no enabled browser'); },
        accounts: () => [],
        fill: async () => false,
    });
    t.after(() => live.close());
    const api = new EngineApi({
        agenda: { snapshot: () => ({ project: { name: 'Fixture' } }) },
        walletLive: live, hasBrowser: () => false,
        projectRoot: root, stateDirectory: join(root, 'api'),
        engineId: () => undefined, hostname: () => 'engine.test',
        dashboardUrl: () => undefined, security: () => undefined, ui: () => ({}),
    });
    const owner = {...actor, memberId: 'owner', displayName: 'Owner'};
    const access = {recordAudit: async () => undefined};
    const get = (path, member = owner) => api.handle(new Request('https://engine.test/api/v1' + path), member, access);
    const info = await get('/engine');
    assert.equal(info.status, 200);
    const {capabilities} = await info.json();
    assert.ok(capabilities.some(({id, version}) => id === 'manual-browser' && version === 1));
    assert.ok(!capabilities.some(({id}) => id === 'browser-tab' || id === 'wallet-sign-in'));
    const tools = await get('/manual-browser/tools');
    assert.equal(tools.status, 200);
    assert.deepEqual(await tools.json(), {items: []});
    const forbidden = await get('/manual-browser/tools', {...owner, role: 'member'});
    assert.equal(forbidden.status, 403);
});
