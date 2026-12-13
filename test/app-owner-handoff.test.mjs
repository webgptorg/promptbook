import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { deriveEngineFingerprint } from '../dist/app/identity.js';
import { appSettings, ownerHandoffEnabled } from '../dist/app/settings.js';
import { AccessStore, OWNER_HANDOFF_LIFETIME_MS } from '../dist/app/web/access.js';
import { Gateway } from '../dist/app/web/gateway.js';
import { createPasskey } from './fixtures/webauthn.mjs';
import { temporaryDirectory } from './helpers.mjs';

/** The pairing tab's secret `S` and what the App hands the engine: base64url(SHA-256 of the text of S) (ADR 0023). */
function pairingTab() {
    const secret = randomBytes(16).toString('base64url');
    return { secret, commitment: createHash('sha256').update(secret).digest('base64url') };
}

/** Real gateway, passkey verification and persistence without a network listener. */
async function fixture(t, gatewayOptions = {}) {
    const root = await temporaryDirectory(t, 'owner handoff');
    const access = await AccessStore.open(root);
    const engineId = 'aaaaaaaaaaaaaaaaaaaaaaaaaa';
    const host = `${engineId}.engine.test`;
    const logs = [];
    const gateway = new Gateway({ access, engineId, fingerprint: deriveEngineFingerprint(engineId), api: async () => new Response(null, { status: 404 }), documents: async () => new Response('signed in'), log: (text, level) => logs.push({ text, level }), ...gatewayOptions });
    const call = async (path, requestBody) => {
        const response = await gateway.handle(new Request(`https://${host}${path}`, { method: 'POST', headers: { host, origin: `https://${host}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: JSON.stringify(requestBody) }), { hostname: host, clientIp: '203.0.113.7' });
        const text = await response.text();
        const body = text ? JSON.parse(text) : null;
        return { status: response.status, code: body?.code, body };
    };
    const setUp = async (secret) => {
        const options = await call('/setup/options', { secret });
        return options.status === 200 ? await call('/setup/verify', { secret, response: await createPasskey(options.body.options, `https://${host}`) }) : options;
    };
    const audit = async () => JSON.parse(await readFile(join(root, 'access.json'), 'utf8')).audit;
    return { root, access, call, setUp, audit, logs };
}

test('owner handoff: the pairing tab’s secret sets up the owner once, spends both slots and is audited as the handoff', async t => {
    const { root, access, call, setUp, audit, logs } = await fixture(t);
    const tab = pairingTab();
    const own = await access.createSetupSecret();
    assert.equal(await access.acceptOwnerHandoff(tab.commitment, new Date().toISOString(), 'first-pairing'), true);
    assert.equal(access.ownerHandoffLive, true);
    for (const secret of [pairingTab().secret, tab.commitment]) {
        const refused = await call('/setup/options', { secret });
        assert.deepEqual([refused.status, refused.code], [403, 'setup-link-invalid'], 'a wrong secret and the commitment itself');
    }
    const owner = await setUp(tab.secret);
    assert.equal(owner.status, 200, JSON.stringify(owner));
    assert.equal(access.ownerHandoffLive, false);
    for (const secret of [tab.secret, own.secret]) assert.equal((await call('/setup/options', { secret })).code, 'owner-exists');
    const entry = (await audit()).find(item => item.action === 'passkey.register');
    assert.deepEqual({ details: entry.details, ip: entry.client.ip, actor: entry.actor.kind }, { details: { via: 'owner-handoff' }, ip: '203.0.113.7', actor: 'member' });
    assert.ok(logs.some(({ text, level }) => level === 'warning' && text.includes('ptbk connect --reset-owner')), 'the terminal says the owner came through the App tab');
    await access.resetOwner();
    for (const secret of [tab.secret, own.secret]) assert.equal((await call('/setup/options', { secret })).code, 'setup-link-invalid', 'the first owner spent both slots');
    const stored = await readFile(join(root, 'access.json'), 'utf8');
    assert.ok(!stored.includes(tab.secret) && !stored.includes(tab.commitment), 'only the hex digest is kept');
});

test('owner handoff: only one of two simultaneous first passkeys creates an owner', async t => {
    const { access, call, audit } = await fixture(t);
    const tab = pairingTab();
    await access.acceptOwnerHandoff(tab.commitment, new Date().toISOString(), 'first-pairing');
    const terminal = await access.createSetupSecret();
    const host = 'aaaaaaaaaaaaaaaaaaaaaaaaaa.engine.test';
    const attempts = await Promise.all([tab.secret, terminal.secret].map(async secret => {
        const { body } = await call('/setup/options', { secret });
        return { secret, response: await createPasskey(body.options, `https://${host}`) };
    }));
    const results = await Promise.all(attempts.map(body => call('/setup/verify', body)));
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    assert.equal(results.find(result => result.status === 409).code, 'owner-exists');
    assert.equal(access.members().filter(member => member.role === 'owner').length, 1);
    assert.equal((await audit()).filter(entry => entry.action === 'passkey.register').length, 1);
});

test('owner handoff: expiry, an owner, a new setup link and an owner reset', async t => {
    const { root, access, call, setUp, audit } = await fixture(t);
    const late = pairingTab();
    assert.equal(await access.acceptOwnerHandoff(late.commitment, new Date(Date.now() - OWNER_HANDOFF_LIFETIME_MS - 1000).toISOString(), 'expired-pairing'), false);
    assert.equal((await call('/setup/options', { secret: late.secret })).code, 'setup-link-invalid', 'expired like a wrong secret');

    const tab = pairingTab();
    assert.equal(await access.acceptOwnerHandoff(tab.commitment, new Date().toISOString(), 'first-pairing'), true);
    await access.createSetupSecret();
    assert.equal((await call('/setup/options', { secret: tab.secret })).status, 200, '--setup-link replaces only the engine’s own slot');
    assert.equal((await AccessStore.open(root)).ownerHandoffLive, true, 'a restart keeps the slot');
    await access.retainOwnerHandoff('first-pairing');
    assert.equal((await call('/setup/options', { secret: tab.secret })).status, 200);
    await access.retainOwnerHandoff('other-pairing');
    assert.equal((await call('/setup/options', { secret: tab.secret })).code, 'setup-link-invalid');
    assert.equal(await access.acceptOwnerHandoff(tab.commitment, new Date().toISOString(), 'other-pairing'), true);
    await access.resetOwner();
    assert.equal(access.ownerHandoffLive, false);
    assert.equal((await call('/setup/options', { secret: tab.secret })).code, 'setup-link-invalid', '--reset-owner drops the handoff slot');

    const own = await access.createSetupSecret();
    assert.equal((await setUp(own.secret)).status, 200);
    assert.equal((await audit()).find(item => item.action === 'passkey.register').details, null, 'the terminal link is not marked');
    assert.equal(await access.acceptOwnerHandoff(pairingTab().commitment, new Date().toISOString(), 'first-pairing'), false, 'an engine with an owner ignores the commitment');
    assert.equal(access.ownerHandoffLive, false);
});

test('owner handoff: PTBK_OWNER_HANDOFF switches it off and refuses anything but on or off', () => {
    assert.equal(ownerHandoffEnabled({}), true);
    assert.equal(ownerHandoffEnabled({ PTBK_OWNER_HANDOFF: 'on' }), true);
    assert.equal(ownerHandoffEnabled({ PTBK_OWNER_HANDOFF: 'off' }), false);
    assert.throws(() => appSettings({ PTBK_OWNER_HANDOFF: 'no' }), /PTBK_OWNER_HANDOFF must be on or off/);
});
