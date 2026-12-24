import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { WalletSubEngine } from '../dist/wallet/wallet.js';
import { temporaryDirectory } from './helpers.mjs';

/** Same project, different simulated host unlock stores. */
function fixture(directory, host = 'first', integrationOAuthFetch) {
    const root = join(directory, 'project');
    const events = [];
    const wallet = new WalletSubEngine({
        project: { root, runtime: { root: join(root, '.ptbk') } },
        env: { ...process.env, PTBK_HOME: join(directory, host), PTBK_HOST_UNLOCK: 'insecure-test-file' },
        log: message => events.push(message), onChange: () => undefined, onSettled: () => events.push('wake'),
        integrationOAuthFetch,
    });
    return { wallet, events, access: wallet.integration, path: join(root, '.ptbk', 'wallet', 'credentials.json') };
}

const target = 'https://service.test/internal-admin';
const input = { name: 'company', kind: 'api-key', target, value: 'sample-integration-secret', header: 'X-Internal-Key' };
const local = 'stdio:' + createHash('sha256').update('local fixture').digest('hex');

test('Integration credentials stay out of web logins and are bound to an exact endpoint or local invocation', async t => {
    const root = await temporaryDirectory(t);
    const { access, wallet, path, events } = fixture(root);
    await wallet.initialize();
    await assert.rejects(access.save(input), /Unlock/);
    await wallet.beginSetup();
    await wallet.confirmSetup();
    await wallet.save({ origin: 'https://service.test', username: 'admin', password: 'browser-only-password' });
    await access.save(input);
    await access.save({ ...input, name: 'program', kind: 'bearer', target: local });
    assert.equal(wallet.accounts().accounts.length, 1);
    assert.deepEqual(wallet.view().records.map(record => record.origin), ['https://service.test']);
    assert.equal(access.check('company', 'https://service.test/private'), 'mismatch');
    assert.equal(access.check('absent', target), 'missing');
    for (const other of [local, target + '/', 'https://service.test/', 'https://www.service.test/internal-admin']) {
        await assert.rejects(access.resolve('company', other), /matching/);
        await assert.rejects(access.save({ ...input, target: other }), /another destination/);
    }
    for (const invalid of ['https://user:pass@service.test', target + '?key=secret', target + '#fragment', 'stdio:executable']) {
        await assert.rejects(access.save({ ...input, target: invalid }), /Bind/);
    }
    for (const header of ['Host', 'Cookie', 'Mcp-Session-Id', 'X-Forwarded-For', 'content-length', 'X-Test\nUnsafe']) {
        await assert.rejects(access.save({ ...input, header }), /header/);
    }
    await assert.rejects(access.save({ ...input, value: 'value\r\nInjected: more' }), /single-line/);
    assert.deepEqual(await access.resolve('company', target), { value: input.value, header: input.header, kind: 'api-key' });
    assert.equal((await access.resolve('program', local)).value, input.value);
    await assert.rejects(access.resolve('program', 'stdio:' + '0'.repeat(64)), /matching/);
    const persisted = await readFile(path, 'utf8');
    for (const hidden of [target, local, input.header, input.name, input.value]) assert.ok(!persisted.includes(hidden));
    assert.ok(!JSON.stringify([wallet.view(), events, access.list(), access.pending()]).includes(input.value));
    const rebooted = fixture(root);
    await rebooted.wallet.initialize();
    assert.equal((await rebooted.access.resolve('company', target)).value, input.value);
    assert.equal(await rebooted.access.remove('company'), true);
    assert.equal(await rebooted.access.remove('company'), false);
    await assert.rejects(rebooted.access.resolve('company', target), /matching/);
    assert.equal(rebooted.access.list().length, 1);
});

test('Rotation, backup recovery, locked requests and confirmed reset include integration credentials', async t => {
    const root = await temporaryDirectory(t);
    const { access, wallet, path } = fixture(root);
    await wallet.initialize({ provisionIfEmpty: true });
    const first = await wallet.showRecoveryWords();
    await access.save(input);
    const before = await readFile(path);
    const replacement = await wallet.beginRotation();
    await wallet.confirmRotation();
    assert.notDeepEqual(await readFile(path), before);
    assert.equal((await access.resolve('company', target)).value, input.value);
    const migrated = fixture(root, 'second');
    await migrated.wallet.initialize();
    assert.equal(migrated.access.check('company', target), 'locked');
    assert.equal(migrated.access.hasLockedCredentials(), true, 'an implicit credential must not become anonymous after transfer');
    assert.deepEqual(migrated.access.list(), []);
    const wait = await migrated.access.request({ name: 'company', target, task: 'report' });
    assert.equal(migrated.wallet.action(wait).problem, 'locked');
    await assert.rejects(migrated.wallet.restore(first.words.join(' ')), /do not belong/);
    await migrated.wallet.restore(replacement.words.join(' '));
    assert.equal(migrated.wallet.action(wait).state, 'resolved');
    assert.equal(migrated.access.hasLockedCredentials(), false);
    assert.equal((await migrated.access.resolve('company', target)).value, input.value);
    const other = fixture(root, 'third');
    await other.wallet.initialize();
    await other.wallet.beginReset({ confirm: 'RESET' });
    await other.wallet.confirmSetup();
    assert.deepEqual(other.access.list(), []);
    assert.equal(other.access.hasLockedCredentials(), false);
    await assert.rejects(readFile(path), { code: 'ENOENT' });
});

test('A malformed credential file cannot be silently replaced or erased by rotating recovery words', async t => {
    const root = await temporaryDirectory(t);
    const { wallet, path } = fixture(root);
    await wallet.initialize({ provisionIfEmpty: true });
    await wallet.integration.save(input);
    await writeFile(path, 'invalid');
    const rebooted = fixture(root);
    await rebooted.wallet.initialize();
    assert.equal(rebooted.access.hasLockedCredentials(), true, 'unreadable credentials must fail closed');
    await assert.rejects(rebooted.access.save(input), /Restore/);
    await rebooted.wallet.beginRotation();
    await assert.rejects(rebooted.wallet.confirmRotation(), /Restore/);
    assert.equal(await readFile(path, 'utf8'), 'invalid');
});

test('Waiting tasks resume only on matching API access, with separate web login and refusal state', async t => {
    const root = await temporaryDirectory(t);
    const { access, wallet } = fixture(root);
    await wallet.initialize({ provisionIfEmpty: true });
    const request = { name: input.name, target, task: 'Weekly report', agent: 'Analyst' };
    const id = await access.request(request);
    assert.equal(await access.request({ ...request, task: 'Daily report', agent: 'Writer' }), id);
    assert.equal(access.pending().length, 1);
    assert.deepEqual(access.pending()[0].agents, ['Analyst', 'Writer']);
    assert.equal(wallet.view().pending.length, 0);
    await wallet.save({ origin: 'https://service.test', username: 'owner', password: 'for browser' });
    assert.equal(wallet.action(id).state, 'pending');
    const id2 = await access.request({ ...request, target: target + '/other' });
    const restored = fixture(root);
    await restored.wallet.initialize();
    assert.equal(restored.wallet.action(id).state, 'pending');
    await restored.access.save(input);
    assert.deepEqual(restored.events, ['wake']);
    assert.equal(restored.wallet.action(id).state, 'resolved');
    assert.doesNotMatch(restored.wallet.action(id).feedback, /wallet_login/);
    assert.equal(restored.wallet.action(id2).state, 'pending');
    await restored.access.reject(id2);
    assert.equal(restored.wallet.action(id2).state, 'dismissed');
    await assert.rejects(restored.access.request({ ...request, target: target + '/other' }), /already declined/);
    assert.deepEqual(restored.events, ['wake', 'wake']);
});

/** Mock HTTPS provider. The SDK still performs real discovery, DCR, PKCE, exchange and refresh. */
function provider() {
    const issuer = 'https://login.test';
    const calls = [];
    const metadata = {
        issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token', registration_endpoint: issuer + '/register',
        response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
        authorization_response_iss_parameter_supported: true,
    };
    const transport = async (url, options) => {
        assert.equal(options.redirect, 'error');
        const address = String(url);
        calls.push({ address, body: options.body?.toString() });
        if (address === target) return new Response(null, { status: 401 });
        if (address === 'https://service.test/.well-known/oauth-protected-resource/internal-admin') return Response.json({ resource: target, authorization_servers: [issuer] });
        if (address === issuer + '/.well-known/oauth-authorization-server') return Response.json(metadata);
        if (address === issuer + '/register') return Response.json({ ...JSON.parse(options.body), client_id: 'dynamic-test' });
        if (address === issuer + '/token') {
            assert.equal(options.body.get('resource'), target);
            if (options.body.get('grant_type') === 'refresh_token') {
                assert.equal(options.body.get('refresh_token'), 'offline-key');
                return Response.json({ token_type: 'Bearer', access_token: 'second-access-token', expires_in: 3600 });
            }
            if (options.body.get('code') === 'denied') return Response.json({ error: 'invalid_grant', error_description: 'private-provider-diagnostics' }, { status: 400 });
            return Response.json({ token_type: 'Bearer', access_token: 'first-access-token', refresh_token: 'offline-key', expires_in: 10 });
        }
        throw new Error('unexpected network request');
    };
    return { transport, metadata, calls, issuer };
}

/** A complete OAuth callback, never a plain code pasted into chat. */
function returned(url, issuer) {
    const auth = new URL(url);
    const callback = new URL(auth.searchParams.get('redirect_uri'));
    callback.searchParams.set('state', auth.searchParams.get('state'));
    callback.searchParams.set('iss', issuer);
    callback.searchParams.set('code', 'one-use-code');
    return callback;
}

test('Remote OAuth checks state, callback, issuer and PKCE, persists only encrypted secrets and refreshes once across concurrent requests', async t => {
    const root = await temporaryDirectory(t);
    const { transport, calls, issuer } = provider();
    const { access, wallet, path } = fixture(root, 'one', transport);
    await wallet.initialize({ provisionIfEmpty: true });
    const { url } = await access.beginOAuth({ name: 'api', target, scopes: ['read'], redirectUri: 'http://127.0.0.1:55333/callback' });
    const auth = new URL(url);
    assert.equal(auth.searchParams.get('client_id'), 'dynamic-test');
    assert.equal(auth.searchParams.get('resource'), target);
    assert.equal(auth.searchParams.get('scope'), 'read');
    assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
    const redirect = returned(url, issuer);
    for (const bad of [redirect.href.replace('55333', '55444'), redirect.href.replace('state=', 'state=wrong'), returned(url, 'https://wrong.test').href, redirect.href + '&code=second']) {
        await assert.rejects(access.finishOAuth(bad), /failed or expired/);
    }
    assert.equal(calls.filter(item => item.address.endsWith('/token')).length, 0);
    const view = await access.finishOAuth(redirect.href);
    assert.deepEqual(view.scopes, ['read']);
    assert.equal(view.kind, 'oauth');
    await assert.rejects(access.finishOAuth(redirect.href), /failed or expired/);
    const params = new URLSearchParams(calls.at(-1).body);
    assert.equal(createHash('sha256').update(params.get('code_verifier')).digest('base64url'), auth.searchParams.get('code_challenge'));
    const rebooted = fixture(root, 'one', transport);
    await rebooted.wallet.initialize();
    const tokens = await Promise.all(Array.from({ length: 5 }, () => rebooted.access.resolve('api', target)));
    assert.ok(tokens.every(item => item.value === 'second-access-token'));
    assert.equal(calls.filter(item => item.address.endsWith('/token')).length, 2);
    await rebooted.access.resolve('api', target, true);
    assert.equal(calls.filter(item => item.address.endsWith('/token')).length, 3);
    const visible = (await readFile(path, 'utf8')) + JSON.stringify([view, rebooted.access.list(), rebooted.events]);
    for (const secret of ['access-token', 'offline-key', 'one-use-code', params.get('code_verifier')]) assert.ok(!visible.includes(secret));
});

test('Automatic OAuth callback listens on a one-off loopback port and rejects mismatched state', async t => {
    const root = await temporaryDirectory(t);
    const { transport, issuer } = provider();
    const { access, wallet } = fixture(root, 'one', transport);
    await wallet.initialize({ provisionIfEmpty: true });
    const { url } = await access.beginOAuth({ name: 'api', target, clientId: 'registered' });
    const redirect = returned(url, issuer);
    assert.equal(redirect.hostname, '127.0.0.1');
    assert.equal((await fetch(redirect.href.replace('state=', 'state=wrong'))).status, 400);
    const response = await fetch(redirect);
    assert.equal(response.status, 200);
    assert.doesNotMatch(await response.text(), /access-token|one-use-code/);
    assert.equal(access.list().length, 1);
});

test('Unsupported OAuth metadata, provider failures and replaced registrations fail without leaking secrets', async t => {
    const root = await temporaryDirectory(t);
    const { transport, metadata, issuer } = provider();
    const { access, wallet } = fixture(root, 'one', transport);
    await wallet.initialize({ provisionIfEmpty: true });
    const setup = { name: 'api', target, clientId: 'registered', redirectUri: 'http://127.0.0.1:55555/callback' };
    metadata.code_challenge_methods_supported = ['plain'];
    await assert.rejects(access.beginOAuth(setup), /setup failed/);
    metadata.code_challenge_methods_supported = ['S256'];
    metadata.authorization_endpoint = 'http://login.test/authorize';
    await assert.rejects(access.beginOAuth(setup), /setup failed/);
    metadata.authorization_endpoint = issuer + '/authorize';
    const redirect = returned((await access.beginOAuth(setup)).url, issuer);
    redirect.searchParams.set('code', 'denied');
    await assert.rejects(access.finishOAuth(redirect.href), error => !/private-provider-diagnostics|denied/.test(error.message));
    const pending = returned((await access.beginOAuth(setup)).url, issuer);
    await access.save({ ...input, name: 'api' });
    await assert.rejects(access.finishOAuth(pending.href), /failed or expired/);
    assert.equal((await access.resolve('api', target)).value, input.value);
});

test('OAuth honors same-origin challenge metadata and requested scopes, and ignores a late exchange after removal', async t => {
    const root = await temporaryDirectory(t);
    const { transport, issuer } = provider();
    const discovery = 'https://service.test/metadata';
    const inFlight = Promise.withResolvers();
    const released = Promise.withResolvers();
    const fetch = async (url, opts) => {
        if (String(url) === target) return new Response(null, {
            status: 401, headers: { 'WWW-Authenticate': 'Bearer resource_metadata="' + discovery + '", scope="read"' },
        });
        if (String(url) === discovery) return Response.json({ resource: target, authorization_servers: [issuer] });
        if (String(url) === issuer + '/token') {
            inFlight.resolve();
            await released.promise;
        }
        return await transport(url, opts);
    };
    const { access, wallet } = fixture(root, 'one', fetch);
    await wallet.initialize({ provisionIfEmpty: true });
    const { url } = await access.beginOAuth({ name: 'api', target, clientId: 'registered', redirectUri: 'http://127.0.0.1:55333/callback' });
    assert.equal(new URL(url).searchParams.get('scope'), 'read');
    const pending = access.finishOAuth(returned(url, issuer).href);
    await inFlight.promise;
    await access.remove('api');
    released.resolve();
    await assert.rejects(pending, /failed or expired/);
    assert.deepEqual(access.list(), []);
});

test('Recovery settles a request if the engine stopped between storing the credential and publishing its outcome', async t => {
    const root = await temporaryDirectory(t);
    const { access, wallet } = fixture(root);
    await wallet.initialize({ provisionIfEmpty: true });
    const id = await access.request({ name: input.name, target, task: 'report' });
    const path = join(root, 'project', '.ptbk', 'wallet', 'integration-requests.json');
    const [before] = JSON.parse(await readFile(path, 'utf8'));
    await access.save(input);
    await writeFile(path, JSON.stringify([{ ...before, createdAt: new Date(0).toISOString() }, { state: 'pending', name: 'malformed' }]));
    const recovered = fixture(root);
    await recovered.wallet.initialize();
    assert.equal(recovered.wallet.action(id).state, 'resolved');
    assert.deepEqual(recovered.access.pending(), []);
});

test('Public integrations remain available without Wallet setup or with only locked website logins', async t => {
    const root = await temporaryDirectory(t);
    const { access, wallet } = fixture(root);
    await wallet.initialize();
    assert.equal(access.check('public', target), 'locked');
    assert.equal(access.hasLockedCredentials(), false);
    await wallet.initialize({ provisionIfEmpty: true });
    await wallet.save({ origin: 'https://service.test', username: 'admin', password: 'browser-only-password' });
    const moved = fixture(root, 'second');
    await moved.wallet.initialize();
    assert.equal(moved.access.check('public', target), 'locked');
    assert.equal(moved.access.hasLockedCredentials(), false);
    await access.save(input);
    await moved.wallet.initialize();
    assert.equal(moved.access.hasLockedCredentials(), true);
    assert.deepEqual(moved.access.list(), []);
});
