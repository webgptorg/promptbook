import assert from 'node:assert/strict';
import { createHash, hkdfSync, pbkdf2Sync } from 'node:crypto';
import { chmod, cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyWalletAction } from '../dist/service/actions.js';
import { entropyToMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { browserTools } from '../dist/browser/agent-tools.js';
import { findBrowserExecutable } from '../dist/browser/browser.js';
import { BrowserFleet } from '../dist/browser/fleet.js';
import { temporaryLoginContext } from '../dist/browser/temporary-login.js';
import { createVerifier, deriveProjectRoot, domainKey, generateRecoveryWords, normalizeRecoveryWords, open, seal, verifyRoot } from '../dist/wallet/crypto.js';
import { WalletSubEngine, generatePassword, maskAccount, normalizeOrigin, originMatches, walletLabel } from '../dist/wallet/wallet.js';
import { committed, git, GIT_IDENTITY, initializedProject, initRepository, ptbk, temporaryDirectory, waitFor } from './helpers.mjs';

/**
 * Why the real-browser Wallet tests are skipped (or false when a Chrome-compatible browser is available).
 */
async function realBrowserSkip() {
    if (process.env.PTBK_TEST_BROWSER === '0') return 'PTBK_TEST_BROWSER=0';
    if (process.env.CI && process.env.PTBK_TEST_BROWSER !== '1') return 'runs on CI only with PTBK_TEST_BROWSER=1';
    return (await findBrowserExecutable({ variant: 'CHROME' })) ? false : 'no Chrome-compatible browser is installed';
}

/** Stop native Wallet fixtures at the actual browser failure, retaining its redacted startup cause. */
async function checkedBrowserTool(tools, fleet, name, input = {}) {
    const result = await tools[name].handler(input);
    if (name.startsWith('browser_')) assert.ok(!result.isError, `${name}: ${result.text}${result.isError ? `\nBrowser diagnostics: ${JSON.stringify(fleet.inspectAll().map((view) => ({ name: view.name, failure: view.lastFailure })))}` : ''}`);
    return result;
}

/**
 * A Wallet over a temporary project with the explicit fixture unlock store under `home` (one "computer").
 */
function walletAt(root, home) {
    const project = { root, runtime: { root: join(root, '.ptbk') } };
    const logs = [];
    const wallet = new WalletSubEngine({ project, env: { ...process.env, PTBK_HOME: home, PTBK_HOST_UNLOCK: 'insecure-test-file' }, onChange: () => undefined, log: (text) => logs.push(text) });
    return { wallet, logs };
}

test('Wallet login: a blank or non-web tab has no website origin, never https://null', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet page origin');
    const { wallet } = walletAt(root, join(root, 'home'));
    for (const origin of ['null', 'about:blank', 'file:///tmp/login.html', 'data:text/html,login']) {
        const result = await wallet.login({ inspect: async () => ({ origin, form: 'none' }) }, {});
        assert.deepEqual(result, { status: 'failed', reason: 'The current tab shows no website; open the login page of the site first.' }, origin);
    }
    assert.deepEqual(await wallet.login({ inspect: async () => ({ origin: 'https://example.test', form: 'none' }) }, {}), { status: 'no-login-form', origin: 'https://example.test' });
});

test('unattended verification alone never requests credentials or records a successful sign-in', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk unattended verification');
    const { wallet } = walletAt(root, join(root, 'home'));
    await wallet.initialize();
    const origin = 'https://service.example';
    const gated = { browser: 'work', inspect: async () => ({ origin, form: 'captcha' }), signIn: assert.fail };
    const obstacle = { status: 'captcha', origin };
    assert.deepEqual(await wallet.login(gated, { requestCode: true }), obstacle);
    assert.deepEqual(await wallet.createLogin(gated, {}), obstacle);
    await wallet.beginSetup();
    await wallet.confirmSetup();
    await wallet.save({ origin, username: 'fixture', password: 'test-password' });
    const records = wallet.view().records;
    assert.deepEqual(await wallet.login(gated, {}), obstacle);
    const duringSignIn = { ...gated, inspect: async () => ({ origin, form: 'password' }), signIn: async () => ({ result: 'challenge', captcha: true }) };
    assert.deepEqual(await wallet.login(duringSignIn, {}), obstacle);
    assert.deepEqual(wallet.view().records, records);
    assert.deepEqual(wallet.view().pending, []);
});

test('a CAPTCHA during a password change keeps only credentials that may have been submitted', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk password change verification');
    const { wallet } = walletAt(root, join(root, 'home'));
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const origin = 'https://service.example';
    const username = 'fixture';
    const original = 'initial-password';
    await wallet.save({ origin, username, password: original });
    const before = wallet.view().records;
    const page = {
        ...fakePage(origin).page,
        newPasswordForm: async () => ({ asksCurrent: true }),
        submitNewPassword: async () => ({ result: 'captcha', submitted: false }),
    };
    assert.deepEqual(await wallet.createLogin(page, { username }), { status: 'captcha', origin });
    assert.deepEqual(wallet.view().records, before);
    let candidate;
    page.submitNewPassword = async ({ password }) => {
        candidate = password;
        return { result: 'captcha', submitted: true };
    };
    assert.deepEqual(await wallet.createLogin(page, { username }), { status: 'captcha', origin, submitted: true });
    const tried = [];
    page.signIn = async ({ password }) => {
        tried.push(password);
        return { result: password === original ? 'signed-in' : 'rejected' };
    };
    assert.equal((await wallet.login(page, {})).status, 'signed-in');
    assert.deepEqual(tried, [candidate, original]);
    assert.deepEqual(wallet.view().pending, []);
});

/**
 * A login page double: the actual origin and a scripted verified result; it records what the Wallet entered.
 */
function fakePage(origin, result = 'signed-in') {
    const entered = [];
    return { entered, page: { browser: 'test-browser', inspect: async () => ({ origin, form: 'password' }), signIn: async (credentials) => (entered.push(credentials), { result }) } };
}

/**
 * Every file below a directory with its content (for "no secret anywhere" checks).
 */
async function filesBelow(directory) {
    const found = [];
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'node_modules' || entry.name === '.git') continue;
            found.push(...(await filesBelow(path)));
        } else if (entry.isFile()) found.push({ path, content: await readFile(path, 'utf8').catch(() => '') });
    }
    return found;
}

/**
 * Every run of three consecutive recovery words (single common words occur in ordinary text; a run would not).
 */
function recoveryRuns(words) {
    return words.slice(0, -2).map((word, index) => `${word} ${words[index + 1]} ${words[index + 2]}`);
}

/**
 * SHA-256 of a file (to prove that a failed operation changed nothing).
 */
async function digest(path) {
    return createHash('sha256').update(await readFile(path)).digest('hex');
}

test('project encryption: standard 12-word vectors, derivation, domain separation and authenticated tamper failure', () => {
    // BIP-39 reference vectors through the maintained implementation.
    assert.equal(entropyToMnemonic(new Uint8Array(16), wordlist), 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
    assert.equal(Buffer.from(mnemonicToSeedSync('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', 'TREZOR')).toString('hex'), 'c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04');
    assert.equal(entropyToMnemonic(new Uint8Array(16).fill(0x7f), wordlist), 'legal winner thank year wave sausage worth useful legal winner thank yellow');
    assert.equal(Buffer.from(mnemonicToSeedSync('legal winner thank year wave sausage worth useful legal winner thank yellow', 'TREZOR')).toString('hex'), '2e8905819b8723fe2c1d161860e5ee1830318dbf49a83bd451cfb8440c28bd6fa457fe1296106559a3c80937a1c1069be3a3a5bd381ee6260e8d9739fce1f607');

    // The project root: standard seed (PBKDF2-HMAC-SHA512, 2048 iterations, empty passphrase), then HKDF-SHA256.
    const words = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'.split(' ');
    const salt = Buffer.alloc(32, 7);
    const seed = pbkdf2Sync(words.join(' ').normalize('NFKD'), 'mnemonic', 2048, 64, 'sha512');
    assert.equal(seed.toString('hex'), '5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4');
    const root = deriveProjectRoot(words, salt);
    assert.deepEqual(root, Buffer.from(hkdfSync('sha256', seed, salt, 'promptbook/project-root/v1', 32)));
    assert.notDeepEqual(deriveProjectRoot(words, Buffer.alloc(32, 8)), root, 'the public project salt separates projects with the same words');
    assert.notDeepEqual(root, seed.subarray(0, 32), 'the seed is never the key');

    // Independent domain keys; envelopes authenticate their format and domain.
    const wallet = domainKey(root, salt, 'wallet');
    const other = domainKey(root, salt, 'verifier');
    assert.notDeepEqual(wallet, other);
    const envelope = seal(wallet, 'wallet', Buffer.from('secret record'));
    assert.equal(open(wallet, 'wallet', envelope).toString(), 'secret record');
    assert.notEqual(seal(wallet, 'wallet', Buffer.from('secret record')).nonce, envelope.nonce, 'every envelope gets a fresh nonce');
    assert.throws(() => open(other, 'wallet', envelope), /could not be authenticated/, 'another domain key fails');
    assert.throws(() => open(wallet, 'verifier', envelope), /another domain/, 'an envelope never opens as another domain');
    const tampered = { ...envelope, data: Buffer.from(Buffer.from(envelope.data, 'base64').map((byte, index) => (index === 0 ? byte ^ 1 : byte))).toString('base64') };
    assert.throws(() => open(wallet, 'wallet', tampered), /could not be authenticated/, 'tampering is detected');
    assert.throws(() => open(wallet, 'wallet', { ...envelope, format: 'ptbk-encryption/9' }), /unsupported format/);
    const verifier = createVerifier(root, salt);
    assert.ok(verifyRoot(root, salt, verifier));
    assert.ok(!verifyRoot(deriveProjectRoot(generateRecoveryWords(), salt), salt, verifier), 'other words do not open the verifier');

    // Typed words: normalized; count, list and checksum validated; a wrong word is reported by position only.
    const generated = generateRecoveryWords();
    assert.equal(generated.length, 12);
    assert.deepEqual(normalizeRecoveryWords(` 1. ${generated.slice(0, 6).join(' ').toUpperCase()}\n7) ${generated.slice(6).join(', ')} `), generated);
    assert.throws(() => normalizeRecoveryWords(generated.slice(0, 11)), /exactly 12 words/);
    assert.throws(
        () => normalizeRecoveryWords([...generated.slice(0, 2), 'zzzqx', ...generated.slice(3)]),
        (error) => /Word 3 is not on the recovery word list/.test(error.message) && !error.message.includes('zzzqx'),
    );
    // A reordered set fails the checksum (one rotation in 16 may still pass the 4-bit checksum, so pick one that fails).
    const reordered = Array.from({ length: 11 }, (_, index) => [...generated.slice(index + 1), ...generated.slice(0, index + 1)]).find((candidate) => {
        try {
            normalizeRecoveryWords(candidate);
            return false;
        } catch {
            return true;
        }
    });
    assert.throws(() => normalizeRecoveryWords(reordered), /not a valid recovery set|not on the recovery/);
    // Origins and labels.
    assert.equal(normalizeOrigin('example.com/login?next=1'), 'https://example.com');
    assert.ok(originMatches('https://example.com', 'https://www.example.com'));
    assert.ok(!originMatches('https://example.com', 'https://example.com.evil.test'), 'a lookalike host never matches');
    assert.ok(!originMatches('https://example.com', 'http://example.com'), 'another scheme never matches');
    assert.equal(maskAccount('jane.doe@example.com'), 'ja…@example.com');
    assert.equal(walletLabel('https://www.github.com', 'johnsmith'), 'github.com · jo…h');
});

test('noninteractive init creates a ready Wallet before the first engine start', async (t) => {
    const { project, env } = await initializedProject(t);
    const wallet = new WalletSubEngine({ project: { root: project, runtime: { root: join(project, '.ptbk') } }, env, onChange() {}, log() {} });
    await wallet.initialize();
    assert.equal(wallet.view().state, 'ready');
    assert.equal(wallet.view().recoveryPending, true);
    await wallet.save({ origin: 'https://example.com', username: 'owner', password: 'before start' });
});

test('automatic Wallet keeps the same pending words across restart and confirms without rewriting saved logins', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk pending recovery');
    const home = join(root, 'first computer');
    const project = join(root, 'project');
    const first = walletAt(project, home);
    await first.wallet.initialize({ provisionIfEmpty: true });
    assert.equal(first.wallet.view().state, 'ready');
    assert.equal(first.wallet.view().recoveryPending, true);
    await first.wallet.save({ origin: 'https://example.com', username: 'owner', password: 'saved before confirmation' });
    const records = join(project, '.ptbk', 'wallet', 'records.json');
    const local = { ownerSurface: true };
    const remote = { ownerSurface: false };
    await assert.rejects(applyWalletAction(first, 'wallet-recovery-words', {}, remote), /local owner/);
    const shown = await applyWalletAction(first, 'wallet-recovery-words', {}, local);
    assert.equal(shown.words.length, 12);
    await assert.rejects(applyWalletAction(first, 'wallet-recovery-confirm', { receipt: shown.receipt }, remote), /local owner/);
    const output = (await filesBelow(project)).map(file => file.content).join('\n') + JSON.stringify(first.wallet.view()) + first.logs.join('\n');
    for (const phrase of recoveryRuns(shown.words)) assert.ok(!output.includes(phrase));
    assert.ok(!output.includes('saved before confirmation'));

    const restarted = walletAt(project, home);
    await restarted.wallet.initialize({ provisionIfEmpty: true });
    assert.equal(restarted.wallet.view().state, 'ready');
    await assert.rejects(restarted.wallet.confirmRecoveryWords(shown.receipt), /before confirming/);
    const again = await restarted.wallet.showRecoveryWords();
    assert.deepEqual(again.words, shown.words);
    const page = fakePage('https://example.com');
    assert.equal((await restarted.wallet.login(page.page, {})).status, 'signed-in');
    assert.equal(page.entered[0].password, 'saved before confirmation');
    const beforeConfirm = await readFile(records); // Login updates last-used metadata.
    assert.ok((await applyWalletAction(restarted, 'wallet-recovery-confirm', { receipt: again.receipt }, local)).applied);
    assert.deepEqual(await readFile(records), beforeConfirm);
    assert.equal((await restarted.wallet.confirmRecoveryWords(again.receipt)).applied, false);
    assert.equal(restarted.wallet.view().recoveryPending, undefined);
    await assert.rejects(restarted.wallet.showRecoveryWords(), /no pending/);
    const after = walletAt(project, home);
    await after.wallet.initialize({ provisionIfEmpty: true });
    assert.equal(after.wallet.view().state, 'ready');
    assert.equal(after.wallet.view().recoveryPending, undefined);
    const copy = join(root, 'copy');
    await cp(project, copy, { recursive: true });
    const second = walletAt(copy, join(root, 'second computer'));
    await second.wallet.initialize({ provisionIfEmpty: true });
    assert.equal(second.wallet.view().state, 'locked');
    await second.wallet.restore(shown.words.join(' '));
    const restored = fakePage('https://example.com');
    assert.equal((await second.wallet.login(restored.page, {})).status, 'signed-in');
    assert.equal(restored.entered[0].password, 'saved before confirmation');
});

test('automatic Wallet does not replace missing keys or partial backups, and a failed OS-key readback is retryable', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk Wallet host failure');
    const home = join(root, 'home');
    const project = join(root, 'project');
    const stored = new Set();
    const noReadback = new WalletSubEngine({ project: { root: project, runtime: { root: join(project, '.ptbk') } }, onChange() {}, log() {},
        unlock: { facility: 'insecure-test-file', problem: async () => undefined, store: async id => stored.add(id), load: async () => undefined, remove: async id => stored.delete(id) } });
    await noReadback.initialize({ provisionIfEmpty: true });
    assert.equal(noReadback.view().state, 'unavailable');
    assert.equal(noReadback.view().management.canReset, false);
    assert.equal(stored.size, 0);
    const metadata = join(project, '.ptbk', 'encryption', 'project.json');
    await assert.rejects(stat(metadata), { code: 'ENOENT' });

    const a = walletAt(project, home).wallet;
    const b = walletAt(project, home).wallet;
    await Promise.all([a.initialize({ provisionIfEmpty: true }), b.initialize({ provisionIfEmpty: true })]);
    assert.deepEqual((await a.showRecoveryWords()).words, (await b.showRecoveryWords()).words);
    await a.save({ origin: 'https://example.com', username: 'owner', password: 'secret' });
    const data = join(project, '.ptbk', 'wallet', 'records.json');
    const ciphertext = await readFile(data);
    await rm(home, { recursive: true });
    const lost = walletAt(project, home).wallet;
    await lost.initialize({ provisionIfEmpty: true });
    assert.equal(lost.view().state, 'locked');
    await assert.rejects(lost.showRecoveryWords());
    assert.deepEqual(await readFile(data), ciphertext);
    await rm(metadata);
    const partial = walletAt(project, home).wallet;
    await partial.initialize({ provisionIfEmpty: true });
    assert.equal(partial.view().state, 'unavailable');
    await assert.rejects(stat(metadata), { code: 'ENOENT' });
    assert.deepEqual(await readFile(data), ciphertext);
});

test('Wallet: lazy setup, automatic unlock after restart, origin-bound automatic login, one deduplicated request and transfer with 12 words', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet');
    const home = join(root, 'computer one');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });

    const first = walletAt(project, home);
    await first.wallet.initialize();
    assert.equal(first.wallet.view().state, 'empty');
    await assert.rejects(stat(join(project, '.ptbk', 'encryption')), 'an unused Wallet creates nothing (no phrase prompt for existing projects)');

    // A login request before setup: one pending action, never a credential prompt in a chat.
    const before = fakePage('https://example.com');
    const missing = await first.wallet.login(before.page, { reason: 'post the weekly update', task: 'Weekly update' });
    assert.equal(missing.status, 'waiting');
    assert.equal(missing.problem, 'missing');
    assert.equal(before.entered.length, 0);

    const { words } = await first.wallet.beginSetup();
    assert.equal(words.length, 12);
    assert.deepEqual((await first.wallet.beginSetup()).words, words, 'reopening the setup shows the same words');
    assert.equal(first.wallet.view().state, 'setup');
    assert.ok(recoveryRuns(words).every((run) => !JSON.stringify(first.wallet.view()).includes(run)), 'snapshots never contain the words');
    await assert.rejects(stat(join(project, '.ptbk', 'encryption')), 'nothing is written before the owner confirms');
    const confirmed = await first.wallet.confirmSetup();
    assert.ok(confirmed.applied, confirmed.outcome);
    assert.equal(first.wallet.view().state, 'ready');
    assert.equal(first.wallet.view().facility, 'insecure-test-file');

    const saved = await first.wallet.save({ origin: 'example.com', username: 'jane.doe@example.com', password: 'correct horse battery', action: missing.action });
    assert.ok(saved.applied && !saved.outcome.includes('correct horse') && !saved.outcome.includes('jane.doe'), saved.outcome);
    assert.equal(first.wallet.action(missing.action).state, 'resolved', 'saving resolves the pending request');
    assert.deepEqual(first.wallet.view().records.map((record) => record.account), ['example.com · ja…@example.com'], 'a useful label derived from the service and account');
    for (const file of await filesBelow(join(project, '.ptbk'))) {
        for (const secret of ['correct horse battery', 'jane.doe@example.com', ...recoveryRuns(words)]) assert.ok(!file.content.includes(secret), `${file.path} contains no secret (${secret.length} chars)`);
    }
    const metadata = JSON.parse(await readFile(join(project, '.ptbk', 'encryption', 'project.json'), 'utf8'));
    assert.equal(metadata.format, 'ptbk-encryption/1');
    assert.match(metadata.derivation.seed, /PBKDF2-HMAC-SHA512, 2048/);

    // Engine restart: unlocked automatically through the host store, no words or password.
    const second = walletAt(project, home);
    await second.wallet.initialize();
    assert.equal(second.wallet.view().state, 'ready');
    const login = fakePage('https://www.example.com');
    const signedIn = await second.wallet.login(login.page, { task: 'Weekly update' });
    assert.deepEqual(signedIn, { status: 'signed-in', origin: 'https://www.example.com', account: 'example.com · ja…@example.com', note: undefined });
    assert.deepEqual(login.entered, [{ origin: 'https://example.com', username: 'jane.doe@example.com', password: 'correct horse battery' }], 'the trusted page received the credentials of its own origin');

    // Another origin never receives them: one deduplicated request for that site instead.
    const evil = fakePage('https://example.com.evil.test');
    const refused = await second.wallet.login(evil.page, { task: 'Weekly update' });
    const again = await second.wallet.login(evil.page, { task: 'Monthly report' });
    assert.equal(evil.entered.length, 0, 'a page on another origin never gets a saved password');
    assert.equal(refused.status, 'waiting');
    assert.equal(again.action, refused.action, 'repeated requests share one pending action');
    const pending = second.wallet.view().pending.find((action) => action.id === refused.action);
    assert.deepEqual([pending.requests, pending.tasks], [2, ['Weekly update', 'Monthly report']]);
    assert.equal((await second.wallet.dismiss(refused.action)).applied, true);
    assert.equal(second.wallet.action(refused.action).state, 'dismissed');

    // A rejected login is a recoverable failure: one request, no silent retries.
    const rejecting = fakePage('https://example.com', 'rejected');
    const rejected = await second.wallet.login(rejecting.page, {});
    assert.deepEqual([rejected.status, rejected.problem], ['waiting', 'rejected']);
    const repeated = await second.wallet.login(rejecting.page, {});
    assert.equal(rejecting.entered.length, 1, 'the rejected login is not tried again until it is updated');
    assert.equal(repeated.action, rejected.action);
    await second.wallet.save({ origin: 'https://example.com', username: 'jane.doe@example.com', password: 'new password 2' });
    assert.equal(second.wallet.view().records.length, 1, 'the same account is updated, not duplicated');
    assert.equal(second.wallet.action(rejected.action).state, 'resolved');

    // A copy of the folder on another computer: locked until one restoration with the 12 words.
    const copy = join(root, 'copy');
    await cp(project, copy, { recursive: true });
    const other = walletAt(copy, join(root, 'computer two'));
    await other.wallet.initialize();
    assert.equal(other.wallet.view().state, 'locked');
    assert.match(other.wallet.view().problem, /12 words for recovery/);
    const lockedRequest = await other.wallet.login(fakePage('https://example.com').page, {});
    assert.deepEqual([lockedRequest.status, lockedRequest.problem], ['waiting', 'locked'], 'a locked Wallet never creates a new empty one');
    await assert.rejects(other.wallet.beginSetup(), /restore it with its 12 words/);
    const recordsFile = join(copy, '.ptbk', 'wallet', 'records.json');
    const metadataFile = join(copy, '.ptbk', 'encryption', 'project.json');
    const [recordsBefore, metadataBefore] = [await digest(recordsFile), await digest(metadataFile)];
    await assert.rejects(other.wallet.restore(generateRecoveryWords().join(' ')), /do not belong to this project/);
    assert.deepEqual([await digest(recordsFile), await digest(metadataFile)], [recordsBefore, metadataBefore], 'wrong words change nothing');
    const restored = await other.wallet.restore(words.map((word) => word.toUpperCase()).join('  '));
    assert.ok(restored.applied, restored.outcome);
    assert.equal(other.wallet.action(lockedRequest.action).state, 'resolved');
    const afterRestore = fakePage('https://example.com');
    assert.equal((await other.wallet.login(afterRestore.page, {})).status, 'signed-in');
    assert.equal(afterRestore.entered[0].password, 'new password 2', 'saved logins need not be entered again');
    const rebooted = walletAt(copy, join(root, 'computer two'));
    await rebooted.wallet.initialize();
    assert.equal(rebooted.wallet.view().state, 'ready', 'the restored computer unlocks automatically afterwards');
    // The original computer keeps working (its own binding is preserved).
    const original = walletAt(project, home);
    await original.wallet.initialize();
    assert.equal(original.wallet.view().state, 'ready');

    // Corrupted metadata: reported, never replaced by a new vault.
    await writeFile(metadataFile, '{ broken');
    const corrupted = walletAt(copy, join(root, 'computer two'));
    await corrupted.wallet.initialize();
    assert.equal(corrupted.wallet.view().state, 'unavailable');
    await assert.rejects(corrupted.wallet.beginSetup(), /already has encrypted Wallet data/);
    assert.equal(await readFile(metadataFile, 'utf8'), '{ broken', 'corrupted metadata is never overwritten');
});

/**
 * A login site: `/` shows a form, `POST /login` signs in (a session cookie) or shows the form again with an error.
 */
function loginSite(password) {
    const server = createServer((request, response) => {
        if (request.method === 'POST' && request.url === '/login') {
            let body = '';
            request.on('data', (chunk) => (body += chunk));
            request.on('end', () => {
                const fields = new URLSearchParams(body);
                if (fields.get('username') === 'fixture-user' && fields.get('password') === password) {
                    response.writeHead(302, { Location: '/home', 'Set-Cookie': 'session=ok; Path=/' });
                    response.end();
                } else {
                    response.setHeader('content-type', 'text/html');
                    response.end(LOGIN_PAGE.replace('<!--error-->', '<p>Wrong username or password</p>'));
                }
            });
            return;
        }
        if (request.url === '/home' && /session=ok/.test(request.headers.cookie ?? '')) {
            response.setHeader('content-type', 'text/html');
            response.end('<title>Home</title><h1>Welcome, fixture-user</h1>');
            return;
        }
        response.setHeader('content-type', 'text/html');
        response.end(LOGIN_PAGE);
    });
    return server;
}

/**
 * The login form of {@link loginSite}.
 */
const LOGIN_PAGE = `<!doctype html><title>Sign in</title><h1>Sign in</h1><!--error-->
<form method="post" action="/login"><input name="username" autocomplete="username" placeholder="Username"><input name="password" type="password" autocomplete="current-password"><button>Sign in</button></form>`;

test('Wallet mutations persist and survive restart without committing or disturbing user work', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet persistence');
    const project = join(root, 'project');
    const home = join(root, 'computer');
    await mkdir(project, { recursive: true });
    await initRepository(project);
    await writeFile(join(project, '.gitignore'), '.ptbk/\n');
    await writeFile(join(project, 'base.txt'), 'base\n');
    await git(project, ['add', '.']);
    await git(project, ['commit', '-qm', 'base']);
    await writeFile(join(project, 'staged.txt'), 'user staged\n');
    await git(project, ['add', 'staged.txt']);
    await writeFile(join(project, 'base.txt'), 'user edit\n');
    const head = await git(project, ['rev-parse', 'HEAD']);
    const status = await git(project, ['status', '--porcelain']);
    const staged = await git(project, ['diff', '--cached']);
    // A failed attempt would leave evidence even if an implementation swallowed the hook failure.
    const hook = join(project, '.git', 'hooks', 'pre-commit');
    await writeFile(hook, '#!/bin/sh\nprintf attempted > wallet-hook-attempted\nexit 1\n');
    await chmod(hook, 0o755);
    /** Every protected operation must leave Git and the user's files untouched. */
    const unchanged = async () => {
        assert.equal(await git(project, ['rev-parse', 'HEAD']), head);
        assert.equal(await git(project, ['status', '--porcelain']), status);
        assert.equal(await git(project, ['diff', '--cached']), staged);
        assert.equal(await readFile(join(project, 'base.txt'), 'utf8'), 'user edit\n');
        assert.equal(await stat(join(project, 'wallet-hook-attempted')).then(() => true, () => false), false);
    };
    const { wallet } = walletAt(project, home);
    await wallet.initialize();
    await wallet.beginSetup();
    assert.ok((await wallet.confirmSetup()).applied);
    await unchanged();
    const { id } = await wallet.save({ origin: 'example.com', username: 'jane@example.com', password: 'initial secret' });
    await unchanged();
    await wallet.save({ id, origin: 'example.com', username: 'jane@example.com', password: 'updated secret' });
    await unchanged();
    assert.ok((await wallet.correctLogin({ account: 'jane@example.com', label: 'Personal login' })).applied);
    await unchanged();
    const page = fakePage('https://example.com');
    page.page.signIn = async () => ({ result: 'challenge', missingFields: ['Security answer'] });
    const waiting = await wallet.login(page.page, {});
    assert.equal(waiting.problem, 'field');
    assert.ok((await wallet.supplyFields({ request: waiting.action, fields: [{ label: 'Security answer', value: 'heron' }] })).applied);
    await unchanged();
    const preview = await wallet.previewImport({ content: bitwardenExport() });
    assert.equal((await wallet.applyImport({ draft: preview.draft, select: preview.candidates.filter((item) => ['https://shop.example.com', 'https://app.example.org'].includes(item.origin)).map((item) => item.key) })).imported, 2);
    await unchanged();
    const created = fakePage('https://new.example');
    const entered = [];
    created.page.newPasswordForm = async () => ({ asksCurrent: false });
    created.page.submitNewPassword = async (input) => (entered.push(input), { result: 'accepted' });
    assert.equal((await wallet.createLogin(created.page, { username: 'new@example.com' })).status, 'saved');
    await unchanged();
    const { words } = await wallet.beginRotation();
    assert.ok((await wallet.confirmRotation()).applied);
    await unchanged();
    const reopened = walletAt(project, home).wallet;
    await reopened.initialize();
    const login = fakePage('https://new.example');
    assert.equal((await reopened.login(login.page, {})).status, 'signed-in');
    assert.equal(login.entered[0].password, entered[0].password);
    assert.ok((await reopened.remove(id)).applied);
    await unchanged();
    const locked = walletAt(project, join(root, 'other computer')).wallet;
    await locked.initialize();
    assert.equal(locked.view().state, 'locked');
    const { words: resetWords } = await locked.beginReset({ confirm: 'RESET' });
    assert.notDeepEqual(resetWords, words);
    assert.ok((await locked.confirmSetup()).applied);
    assert.equal(locked.view().records.length, 0);
    await unchanged();
    assert.doesNotMatch(await git(project, ['log', '-p', '--all']), /jane@example|Personal login|updated secret|shop\.example/);
});

test('Wallet in the real browser: the agent requests a login, never sees the password, a wrong one is cleared and the right one signs in', { skip: await realBrowserSkip(), timeout: 180_000 }, async (t) => {
    const teardown = [];
    const root = await temporaryDirectory(t, 'ptbk wallet browser', teardown);
    await mkdir(join(root, '.ptbk', 'tmp'), { recursive: true });
    const project = { root, runtime: { root: join(root, '.ptbk'), temporary: join(root, '.ptbk', 'tmp'), browserProfile: join(root, '.ptbk', 'browser', 'profile') } };
    const env = { ...process.env, PTBK_HOME: join(root, 'ptbk home'), PTBK_HOST_UNLOCK: 'insecure-test-file' };
    const server = loginSite('right password 1');
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const settings = { tools: [{ type: 'BROWSER', variant: 'CHROME', name: 'project-browser', isEnabled: true, profile: { source: 'PROJECT' }, isHeadless: true }], overriddenTools: new Set() };
    const fleet = new BrowserFleet(project, () => settings, env);
    teardown.push(async () => {
        await fleet.close();
        server.closeAllConnections();
        server.close();
    });
    const wallet = new WalletSubEngine({ project, env, onChange: () => undefined, log: () => undefined });
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const waits = [];
    const tools = Object.fromEntries(browserTools(fleet.scope('wallet task'), undefined, 'Tester', () => undefined, () => [], { login: (page, request) => wallet.login(page, { ...request, task: 'Wallet task' }), onWait: (action) => waits.push(action) }).map((tool) => [tool.name, tool]));
    const call = (name, input = {}) => checkedBrowserTool(tools, fleet, name, input);

    await call('browser_open', { url: origin });
    const discovery = await call('wallet_login', { reason: 'read the dashboard' });
    assert.match(discovery.text, /No owner request was created/);
    assert.equal(waits.length, 0);
    let result = await call('wallet_login', { method: 'password', attemptOnly: false, reason: 'read the dashboard' });
    assert.match(result.text, /protected Wallet request was created/);
    assert.match(result.text, /never ask for the username or password in a chat/);
    assert.equal(waits.length, 1, 'the task is told to wait for the protected request');

    await wallet.save({ origin, username: 'fixture-user', password: 'wrong password 9', action: waits[0] });
    result = await call('wallet_login', {});
    assert.match(result.text, /rejected the saved login/, 'the site rejected it; verified on the page, not assumed');
    assert.ok(!result.text.includes('wrong password 9') && !result.text.includes('fixture-user'));
    const leftover = await call('browser_evaluate', { script: "[...document.querySelectorAll('input[type=password]')].map((input) => input.value).join('|')" });
    assert.equal(leftover.text, '', 'no entered password stays readable in the page');

    await wallet.save({ origin, username: 'fixture-user', password: 'right password 1' });
    await call('browser_open', { url: origin });
    result = await call('wallet_login', {});
    assert.ok(!result.isError, result.text);
    assert.match(result.text, /^Signed in to http:\/\/127\.0\.0\.1:\d+ with the saved login "127\.0\.0\.1:\d+ · fi…r"/);
    assert.match(result.text, /Welcome, fixture-user/, 'the resulting session is verified and the page is returned');
    assert.ok(!result.text.includes('right password 1'));
    result = await call('wallet_login', {});
    assert.match(result.text, /shows no login form/, 'an already signed-in session needs no Wallet login');
});

test('Wallet generated logins: a new account and a changed password need no confirmation, the agent never sees the password, a refused form changes nothing', async (t) => {
    const teardown = [];
    t.after(() => Promise.all(teardown.map((step) => step())));
    const root = await temporaryDirectory(t, 'ptbk wallet generated', teardown);
    const logs = [];
    const wallet = new WalletSubEngine({ project: { root, runtime: { root: join(root, '.ptbk'), state: join(root, '.ptbk', 'state') } }, env: { ...process.env, PTBK_HOME: join(root, 'home'), PTBK_HOST_UNLOCK: 'insecure-test-file' }, onChange: () => undefined, log: (text) => logs.push(text) });
    await wallet.initialize();
    const origin = 'https://service.example';
    const page = (result = 'accepted', form = { asksCurrent: false }) => {
        const entered = [];
        return { entered, page: { browser: 'test-browser', inspect: async () => ({ origin, form: 'password' }), signIn: async () => ({ result: 'rejected' }), newPasswordForm: async () => form, submitNewPassword: async (entry) => (entered.push(entry), { result }) } };
    };

    const notReady = await wallet.createLogin(page().page, { username: 'agent@example.com' });
    assert.equal(notReady.status, 'failed', 'a Wallet that is not set up cannot keep the password');
    assert.match(notReady.reason, /not set up/);
    await wallet.beginSetup();
    await wallet.confirmSetup();

    const noName = await wallet.createLogin(page().page, {});
    assert.equal(noName.status, 'failed', 'a new login needs its username');
    assert.equal(wallet.view().records.length, 0);

    // A pending request of the site is answered by the new login; the password is strong and reaches only the page.
    const asked = fakePage(origin);
    const request = await wallet.login(asked.page, { reason: 'sign up' });
    assert.equal(request.status, 'waiting');
    const created = page();
    const saved = await wallet.createLogin(created.page, { username: 'agent@example.com' });
    assert.equal(saved.status, 'saved');
    assert.equal(saved.updated, false);
    const generated = created.entered[0].password;
    assert.ok(generated.length >= 20, 'a strong password');
    assert.equal(created.entered[0].current, undefined);
    assert.ok(!JSON.stringify(saved).includes(generated));
    assert.deepEqual(wallet.view().pending, [], 'the waiting request is resolved');
    assert.equal(wallet.view().records[0].verification, undefined, 'unverified until tested');
    const signing = fakePage(origin);
    assert.equal((await wallet.login(signing.page, {})).status, 'signed-in');
    assert.equal(signing.entered[0].password, generated, 'later sign-ins use the generated password');
    assert.equal(signing.entered[0].username, 'agent@example.com');

    // A refused form restores the earlier state, whether it was a new login or a change.
    assert.equal((await wallet.createLogin(page('rejected').page, { username: 'second@example.com' })).status, 'rejected');
    assert.equal(wallet.view().records.length, 1);
    const refused = page('rejected', { asksCurrent: true });
    assert.equal((await wallet.createLogin(refused.page, { account: 'agent@example.com' })).status, 'rejected');
    assert.equal(refused.entered[0].current, generated, 'the current password is entered by the Wallet');
    const unchanged = fakePage(origin);
    await wallet.login(unchanged.page, {});
    assert.equal(unchanged.entered[0].password, generated);

    // A form asking for a current password the Wallet does not have, and no form or a CAPTCHA: nothing is entered.
    const foreign = page('accepted', { asksCurrent: true });
    assert.equal((await wallet.createLogin(foreign.page, { username: 'someone@example.com' })).status, 'no-form');
    assert.equal(foreign.entered.length, 0);
    assert.equal((await wallet.createLogin({ ...page().page, newPasswordForm: async () => undefined }, { username: 'someone@example.com' })).status, 'no-form');
    assert.equal((await wallet.createLogin(page('accepted', { asksCurrent: false, captcha: true }).page, { username: 'someone@example.com' })).status, 'captcha');
    assert.equal(wallet.view().records.length, 1);

    // A change the website only seemed to take: the first sign-in finds the password that holds and keeps it.
    const changed = page('accepted', { asksCurrent: true, maxLength: 16 });
    const updated = await wallet.createLogin(changed.page, { account: 'agent@example.com' });
    assert.equal(updated.status, 'saved');
    assert.equal(updated.updated, true);
    const rotated = changed.entered[0].password;
    assert.equal(rotated.length, 16, 'within the length the form allows');
    assert.notEqual(rotated, generated);
    const tried = [];
    const stale = { browser: 'test-browser', inspect: async () => ({ origin, form: 'password' }), signIn: async (credentials) => (tried.push(credentials), { result: credentials.password === generated ? 'signed-in' : 'rejected' }) };
    assert.equal((await wallet.login(stale, {})).status, 'signed-in');
    assert.deepEqual(tried.map((credentials) => credentials.password), [rotated, generated]);
    assert.ok(tried.every((credentials) => !('previousPassword' in credentials)), 'the page receives one password at a time');
    tried.length = 0;
    await wallet.login(stale, {});
    assert.deepEqual(tried.map((credentials) => credentials.password), [generated], 'the earlier password is the saved one again');

    // A change that took effect: the earlier password is dropped at its first sign-in, so a later rejection asks the owner.
    const second = page('accepted', { asksCurrent: true });
    await wallet.createLogin(second.page, { account: 'agent@example.com' });
    const newest = second.entered[0].password;
    const good = fakePage(origin);
    await wallet.login(good.page, {});
    assert.equal(good.entered[0].password, newest);
    const later = [];
    const expired = { browser: 'test-browser', inspect: async () => ({ origin, form: 'password' }), signIn: async (credentials) => (later.push(credentials.password), { result: 'rejected' }) };
    assert.equal((await wallet.login(expired, {})).status, 'waiting');
    assert.deepEqual(later, [newest]);

    // Corrections of nonsecret details: the password and website stay, a new username is unverified again.
    await wallet.dismiss(wallet.view().pending[0].id);
    const before = wallet.accounts().accounts[0];
    assert.equal((await wallet.correctLogin({ account: 'nobody' })).applied, false);
    assert.equal((await wallet.correctLogin({ account: before.username, username: before.username })).applied, false, 'a no-op changes nothing');
    const corrected = await wallet.correctLogin({ account: before.username, username: 'renamed@example.com' });
    assert.equal(corrected.applied, true);
    const after = wallet.accounts().accounts[0];
    assert.equal(after.username, 'renamed@example.com');
    assert.equal(after.origin, before.origin);
    assert.equal(after.label, walletLabel(origin, 'renamed@example.com'), 'a derived label follows the username');
    assert.equal((await wallet.correctLogin({ account: 'renamed@example.com', label: 'Company account' })).applied, true);
    assert.equal(wallet.accounts().accounts[0].label, 'Company account');
    const renamed = fakePage(origin);
    await wallet.login(renamed.page, { account: 'Company account' });
    assert.equal(renamed.entered[0].username, 'renamed@example.com');
    assert.equal(renamed.entered[0].password, newest, 'a correction keeps the password');

    assert.equal(generatePassword({ isSymbolFree: true }).match(/[^a-zA-Z0-9]/), null);
    assert.ok(generatePassword({ minLength: 40 }).length >= 40);
    assert.equal(generatePassword({ maxLength: 8 }).length, 8);
    assert.notEqual(generatePassword(), generatePassword());
    for (const text of logs) assert.ok(![generated, rotated, newest].some((secret) => text.includes(secret)));
});

test('Wallet generated logins in the real browser: the agent signs up, changes the password and signs in without ever seeing a password', { skip: await realBrowserSkip(), timeout: 180_000 }, async (t) => {
    const teardown = [];
    t.after(() => Promise.all(teardown.map((step) => step())));
    const root = await temporaryDirectory(t, 'ptbk wallet signup', teardown);
    await mkdir(join(root, '.ptbk', 'tmp'), { recursive: true });
    const project = { root, runtime: { root: join(root, '.ptbk'), temporary: join(root, '.ptbk', 'tmp'), browserProfile: join(root, '.ptbk', 'browser', 'profile') } };
    const env = { ...process.env, PTBK_HOME: join(root, 'ptbk home'), PTBK_HOST_UNLOCK: 'insecure-test-file' };
    const users = new Map();
    const page = (title, body) => `<!doctype html><title>${title}</title><h1>${title}</h1>${body}`;
    const signUp = (error = '') => page('Sign up', `${error}<form method="post" action="/signup"><input name="username" placeholder="Username"><input name="password" type="password" autocomplete="new-password"><input name="confirm" type="password" placeholder="Confirm password"><label><input type="checkbox" name="terms">I agree</label><button>Create account</button></form>`);
    const change = (error = '') => page('Change password', `${error}<form method="post" action="/change"><input id="current" name="current" type="password"><label for="current">Current password</label><input name="fresh" type="password" autocomplete="new-password"><input name="again" type="password" autocomplete="new-password"><button>Change</button></form>`);
    const server = createServer((request, response) => {
        response.setHeader('content-type', 'text/html');
        const url = new URL(request.url, 'http://localhost');
        if (request.method !== 'POST') {
            if (url.pathname === '/signup') return response.end(signUp());
            if (url.pathname === '/change') return response.end(change());
            if (url.pathname === '/home') return response.end(page('Home', '<p>Welcome</p>'));
            return response.end(LOGIN_PAGE);
        }
        let body = '';
        request.on('data', (chunk) => (body += chunk));
        request.on('end', () => {
            const fields = new URLSearchParams(body);
            if (url.pathname === '/signup') {
                if (fields.get('terms') !== 'on' || fields.get('password') !== fields.get('confirm')) return response.end(signUp('<p>Please agree to the terms.</p>'));
                users.set(fields.get('username'), fields.get('password'));
                response.writeHead(302, { Location: '/login' });
                return response.end();
            }
            if (url.pathname === '/change') {
                const name = [...users.keys()][0];
                if (users.get(name) !== fields.get('current') || fields.get('fresh') !== fields.get('again')) return response.end(change('<p>Wrong current password.</p>'));
                users.set(name, fields.get('fresh'));
                response.writeHead(302, { Location: '/home' });
                return response.end();
            }
            if (users.get(fields.get('username')) === fields.get('password')) {
                response.writeHead(302, { Location: '/home' });
                return response.end();
            }
            response.end(LOGIN_PAGE.replace('<!--error-->', '<p>Wrong username or password</p>'));
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const settings = { tools: [{ type: 'BROWSER', variant: 'CHROME', name: 'project-browser', isEnabled: true, profile: { source: 'PROJECT' }, isHeadless: true }], overriddenTools: new Set() };
    const fleet = new BrowserFleet(project, () => settings, env);
    teardown.push(async () => {
        await fleet.close();
        server.closeAllConnections();
        server.close();
    });
    const wallet = new WalletSubEngine({ project, env, onChange: () => undefined, log: () => undefined });
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const tools = Object.fromEntries(browserTools(fleet.scope('signup task'), undefined, 'Tester', () => undefined, () => [], { login: (target, request) => wallet.login(target, request), accounts: (site) => wallet.accounts(site), createLogin: (target, request) => wallet.createLogin(target, request), correctLogin: (input) => wallet.correctLogin(input), onWait: () => undefined }).map((tool) => [tool.name, tool]));
    const call = (name, input = {}) => checkedBrowserTool(tools, fleet, name, input);
    const readable = async () => (await call('browser_evaluate', { script: "[...document.querySelectorAll('input[type=password]')].map((input) => input.value).join('')" })).text;

    await call('browser_open', { url: `${origin}/signup` });
    let result = await call('wallet_create_login', { username: 'new-user' });
    assert.match(result.text, /did not accept the form/, 'the site refused it without the agreed terms; nothing is saved');
    assert.equal(await readable(), '', 'no entered password stays readable in the page');
    assert.equal(wallet.accounts().accounts.length, 0);

    const reopened = await call('browser_open', { url: `${origin}/signup` });
    const elements = reopened.text ?? reopened;
    const username = /\[(\d+)\][^\n]*(Username|username)/.exec(elements)?.[1];
    const terms = /\[(\d+)\][^\n]*(I agree|terms)/.exec(elements)?.[1];
    assert.ok(username && terms, elements);
    await call('browser_type', { ref: Number(username), text: 'new-user' });
    await call('browser_click', { ref: Number(terms) });
    result = await call('wallet_create_login', { username: 'new-user' });
    assert.ok(!result.isError, result.text);
    assert.match(result.text, /generated a password/);
    assert.equal(users.size, 1, 'the website has the new account');
    const first = users.get('new-user');
    assert.ok(first.length >= 20);
    assert.ok(!result.text.includes(first), 'the agent never sees the password');
    assert.match(result.text, /Sign in/, 'the page after the submission is returned');
    assert.equal(wallet.accounts().accounts[0].username, 'new-user');
    assert.equal(wallet.accounts().accounts[0].origin, origin);

    // The site's sign-in form: the Wallet signs in with the generated password.
    result = await call('wallet_login', {});
    assert.ok(!result.isError, result.text);
    assert.match(result.text, /Welcome/);

    // A password change also needs the current password, which only the Wallet can enter.
    await call('browser_open', { url: `${origin}/change` });
    result = await call('wallet_create_login', { account: 'new-user' });
    assert.ok(!result.isError, result.text);
    const second = users.get('new-user');
    assert.notEqual(second, first, 'the website changed it');
    assert.ok(![first, second].some((secret) => result.text.includes(secret)));
    assert.equal(await readable(), '');
    await call('browser_open', { url: `${origin}/login` });
    result = await call('wallet_login', {});
    assert.ok(!result.isError, result.text);
    assert.match(result.text, /Welcome/, 'the changed password signs in');
});

test('Wallet Test in the real browser: a separate login context follows the sign-in link and checks the credential itself, not the existing session, which stays signed in', { skip: await realBrowserSkip(), timeout: 180_000 }, async (t) => {
    const teardown = [];
    const root = await temporaryDirectory(t, 'ptbk wallet test browser', teardown);
    await mkdir(join(root, '.ptbk', 'tmp'), { recursive: true });
    const project = { root, runtime: { root: join(root, '.ptbk'), temporary: join(root, '.ptbk', 'tmp'), browserProfile: join(root, '.ptbk', 'browser', 'profile') } };
    const env = { ...process.env, PTBK_HOME: join(root, 'ptbk home'), PTBK_HOST_UNLOCK: 'insecure-test-file' };
    // The home page shows the account when signed in, otherwise only a "Sign in" link to the form.
    const login = loginSite('right password 1');
    const server = createServer((request, response) => {
        if (request.method === 'GET' && request.url === '/') {
            response.setHeader('content-type', 'text/html');
            response.end(/session=ok/.test(request.headers.cookie ?? '') ? '<title>Home</title><h1>Welcome, fixture-user</h1>' : '<title>Example</title><h1>Example</h1><a href="/signin">Sign in</a>');
            return;
        }
        login.emit('request', request, response);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const settings = { tools: [{ type: 'BROWSER', variant: 'CHROME', name: 'project-browser', isEnabled: true, profile: { source: 'PROJECT' }, isHeadless: true }], overriddenTools: new Set() };
    const fleet = new BrowserFleet(project, () => settings, env);
    teardown.push(async () => {
        await fleet.close();
        server.closeAllConnections();
        server.close();
    });
    let contexts = 0;
    const wallet = new WalletSubEngine({
        project,
        env,
        onChange: () => undefined,
        log: () => undefined,
        loginContext: async (at) => {
            const key = `wallet-test-${++contexts}`;
            const isolated = await (await fleet.scope(key).acquire()).isolatedLogin(at);
            return { page: isolated.page, dispose: async () => (await isolated.dispose(), await fleet.endScope(key)) };
        },
    });
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const tools = Object.fromEntries(browserTools(fleet.scope('work'), undefined, 'Tester', () => undefined, () => [], { login: (page, request) => wallet.login(page, request), onWait: () => undefined }).map((tool) => [tool.name, tool]));
    const call = (name, input = {}) => checkedBrowserTool(tools, fleet, name, input);

    // The ordinary browser is signed in already.
    const { id } = await wallet.save({ origin, username: 'fixture-user', password: 'right password 1' });
    await call('browser_open', { url: `${origin}/signin` });
    assert.match((await call('wallet_login', {})).text, /^Signed in/);

    // That session cannot vouch for a wrong saved password: the fresh context finds the form and the site rejects it.
    await wallet.save({ origin, username: 'fixture-user', password: 'wrong password 9', id });
    let tested = await wallet.test(id);
    assert.equal(tested.verification.state, 'rejected', tested.verification.reason);
    assert.ok(!tested.verification.reason.includes('wrong password 9'));

    await wallet.save({ origin, username: 'fixture-user', password: 'right password 1', id });
    tested = await wallet.test(id);
    assert.equal(tested.verification.state, 'verified', tested.verification.reason);

    // The existing session was neither signed out nor replaced.
    assert.match((await call('browser_open', { url: origin })).text, /Welcome, fixture-user/);
});

test('Wallet one-time codes: obtained by the agent where it can, otherwise one protected owner request; entered once, never stored, never answered by a password', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet code');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    let settled = 0;
    const wallet = new WalletSubEngine({ project: { root: project, runtime: { root: join(project, '.ptbk') } }, env: { ...process.env, PTBK_HOME: join(root, 'computer'), PTBK_HOST_UNLOCK: 'insecure-test-file' }, onChange: () => undefined, onSettled: () => void settled++, log: () => undefined });
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const codes = [];
    let accepts = (code) => code === '424242';
    const page = { browser: 'test-browser', inspect: async () => ({ origin: 'https://bank.example', form: 'code' }), signIn: async () => ({ result: 'no-form' }), enterCode: async (origin, code) => (codes.push({ origin, code }), { result: accepts(code) ? 'signed-in' : 'rejected' }) };

    // First the agent is told to fetch the code itself from a channel it can read; no request is created yet.
    assert.equal((await wallet.login(page, { reason: 'download statements' })).status, 'code-needed');
    assert.equal(wallet.view().pending.length, 0);

    // It cannot: one protected request, which a saved password does not answer.
    let result = await wallet.login(page, { reason: 'download statements', requestCode: true, task: 'Statements' });
    assert.equal(result.status, 'waiting');
    assert.equal(result.problem, 'code');
    assert.equal((await wallet.login(page, { requestCode: true, task: 'Statements' })).action, result.action, 'repeated requests share one request');
    await wallet.save({ origin: 'https://bank.example', username: 'jane', password: 'bank secret' });
    assert.deepEqual(wallet.view().pending.map((action) => action.problem), ['code'], 'a password is no code');
    await assert.rejects(wallet.supplyCode({ request: result.action, code: '  ' }), /Enter the one-time code/);

    // The owner's code resumes the work and is entered exactly once.
    const supplied = await wallet.supplyCode({ request: result.action, code: '424 242' });
    assert.match(supplied.outcome, /ready; the waiting work enters it once/);
    assert.ok(!supplied.outcome.includes('424'));
    assert.equal(wallet.view().pending.length, 0);
    assert.equal(wallet.action(result.action).state, 'resolved', 'the waiting task resumes');
    assert.ok(settled >= 1);
    assert.equal((await wallet.login(page, {})).status, 'code-entered');
    assert.deepEqual(codes, [{ origin: 'https://bank.example', code: '424242' }]);
    assert.equal((await wallet.login(page, {})).status, 'code-needed', 'a code is used once, it is no credential');

    // A code the site refuses asks again instead of retrying it.
    result = await wallet.login(page, { requestCode: true });
    await wallet.supplyCode({ request: result.action, code: '111111' });
    result = await wallet.login(page, {});
    assert.equal(result.status, 'waiting');
    assert.match(result.reason, /did not accept the one-time code/);
    await assert.rejects(wallet.supplyCode({ request: 'unknown', code: '1' }), /no longer waiting/);
    for (const file of await filesBelow(project)) assert.ok(!file.content.includes('424242') && !file.content.includes('111111'), `${file.path} holds no code`);
});

test('Wallet manual sign-in: the save offer, a revision-checked save that settles nothing, and resolution only by the requested service and account', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet manual');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    let settled = 0;
    const wallet = new WalletSubEngine({ project: { root: project, runtime: { root: join(project, '.ptbk') } }, env: { ...process.env, PTBK_HOME: join(root, 'computer'), PTBK_HOST_UNLOCK: 'insecure-test-file' }, onChange: () => undefined, onSettled: () => void settled++, log: () => undefined });
    await wallet.initialize();
    const page = { browser: 'shared', inspect: async () => ({ origin: 'https://mail.example', form: 'password' }), signIn: async () => ({ result: 'rejected' }) };
    const request = await wallet.login(page, { reason: 'read the inbox', task: 'Inbox', account: 'jane@mail.example' });
    assert.equal(request.status, 'waiting');
    assert.deepEqual(wallet.manualSignIn(request.action), { request: request.action, origin: 'https://mail.example', account: 'jane@mail.example', browser: 'shared' });
    const candidate = { origin: 'https://mail.example', username: 'jane@mail.example', password: 'first secret' };
    assert.equal(wallet.manualOffer(candidate).kind, 'none', 'a Wallet that is not set up offers nothing');
    await wallet.beginSetup();
    await wallet.confirmSetup();

    // A new credential is offered for saving; saving it does not settle the request and is verified by the sign-in.
    const offer = wallet.manualOffer(candidate);
    assert.equal(offer.kind, 'save');
    assert.match(await wallet.saveFromManualSignIn(candidate, offer), /Saved the login/);
    assert.equal(wallet.action(request.action).state, 'pending', 'saving is no sign-in of the request');
    assert.equal(settled, 0);
    assert.equal(wallet.view().records[0].verification.state, 'verified');
    await assert.rejects(wallet.saveFromManualSignIn(candidate, offer), /changed since the offer/, 'a repeated answer never duplicates the record');
    assert.equal(wallet.manualOffer(candidate).kind, 'none', 'the same values need no prompt');

    // A changed password is an update with a revision check: a stale answer cannot overwrite a newer record.
    const changed = { ...candidate, password: 'second secret' };
    const update = wallet.manualOffer(changed);
    assert.equal(update.kind, 'update');
    await wallet.save({ origin: 'https://mail.example', username: 'jane@mail.example', password: 'third secret' });
    await assert.rejects(wallet.saveFromManualSignIn(changed, update), /changed since the offer/);

    // Only revalidated access to the requested service and account completes the request (and its matching ones).
    const pending = await wallet.login(page, { reason: 'read the inbox', task: 'Inbox', account: 'jane@mail.example' });
    assert.deepEqual(await wallet.satisfyByManualSignIn(pending.action, { origin: 'https://other.example', account: 'jane@mail.example' }), { resolved: false, reason: 'the tab is signed in to https://other.example, not to https://mail.example.' });
    assert.equal((await wallet.satisfyByManualSignIn(pending.action, { origin: 'https://mail.example', account: 'bob@mail.example' })).resolved, false, 'a different account does not satisfy it');
    const done = await wallet.satisfyByManualSignIn(pending.action, { origin: 'https://mail.example', account: 'Jane@Mail.example' });
    assert.ok(done.resolved, done.reason);
    assert.deepEqual(wallet.action(pending.action), { state: 'resolved', origin: 'https://mail.example', problem: pending.problem, resolvedBy: 'manual' });
    assert.ok(settled >= 1, 'the waiting work resumes');
    for (const file of await filesBelow(project)) assert.ok(!/first secret|second secret/.test(file.content), `${file.path} holds no password in clear text`);
});

test('Wallet one-time code in the real browser: the owner\'s code is typed into the site\'s code step and verified', { skip: await realBrowserSkip(), timeout: 180_000 }, async (t) => {
    const teardown = [];
    const root = await temporaryDirectory(t, 'ptbk wallet code browser', teardown);
    await mkdir(join(root, '.ptbk', 'tmp'), { recursive: true });
    const project = { root, runtime: { root: join(root, '.ptbk'), temporary: join(root, '.ptbk', 'tmp'), browserProfile: join(root, '.ptbk', 'browser', 'profile') } };
    const env = { ...process.env, PTBK_HOME: join(root, 'ptbk home'), PTBK_HOST_UNLOCK: 'insecure-test-file' };
    // After the password, the site asks for a code (sent elsewhere); only 246810 completes the sign-in.
    const form = (error = '') => `<!doctype html><title>Verify</title><h1>Two-step verification</h1>${error}<form method="post" action="/verify"><input name="otp" autocomplete="one-time-code" inputmode="numeric"><label><input type="checkbox" name="trust"> Trust this device</label><button>Verify</button></form>`;
    const server = createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => (body += chunk));
        request.on('end', () => {
            const fields = new URLSearchParams(body);
            response.setHeader('content-type', 'text/html');
            if (request.method === 'POST' && request.url === '/login') response.end(fields.get('password') === 'right password 1' ? form() : LOGIN_PAGE);
            else if (request.method === 'POST' && request.url === '/verify') response.end(fields.get('otp') === '246810' && fields.get('trust') === 'on' ? '<title>Home</title><h1>Welcome, fixture-user</h1>' : form('<p>Wrong code or device not trusted</p>'));
            else response.end(LOGIN_PAGE);
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const settings = { tools: [{ type: 'BROWSER', variant: 'CHROME', name: 'project-browser', isEnabled: true, profile: { source: 'PROJECT' }, isHeadless: true }], overriddenTools: new Set() };
    const fleet = new BrowserFleet(project, () => settings, env);
    teardown.push(async () => {
        await fleet.close();
        server.closeAllConnections();
        server.close();
    });
    const wallet = new WalletSubEngine({ project, env, onChange: () => undefined, log: () => undefined });
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const waits = [];
    const tools = Object.fromEntries(browserTools(fleet.scope('work'), undefined, 'Tester', () => undefined, () => [], { login: (page, request) => wallet.login(page, request), onWait: (action) => waits.push(action) }).map((tool) => [tool.name, tool]));
    const call = async (name, input = {}) => {
        const result = await tools[name].handler(input);
        assert.ok(!result.isError, `${name}: ${result.text}${result.isError ? `\nBrowser diagnostics: ${JSON.stringify(fleet.inspectAll().map((view) => ({ name: view.name, failure: view.lastFailure })))}` : ''}`);
        return result;
    };
    await wallet.save({ origin, username: 'fixture-user', password: 'right password 1' });
    assert.match((await call('browser_open', { url: origin })).text, /Sign in/, 'the login page loaded before asking the Wallet to sign in');
    let result = await call('wallet_login', {});
    assert.match(result.text, /asks for another step \(the site asks for a one-time code\)/);
    assert.match(result.text, /requestCode/);
    result = await call('wallet_login', { requestCode: true, reason: 'read the dashboard' });
    assert.match(result.text, /never ask for the code in a chat/);
    assert.equal(waits.length, 1);
    await wallet.supplyCode({ request: waits[0], code: '246810' });
    result = await call('wallet_login', {});
    assert.ok(!result.isError, result.text);
    assert.match(result.text, /entered the one-time code the owner supplied/);
    assert.match(result.text, /Welcome, fixture-user/);
    assert.ok(!result.text.includes('246810'), 'the agent never sees the code');
});

test('Wallet approval in the real browser: a page waiting for an approval on another device is a further step, never a signed-in session; the attended test waits for the approval', { skip: await realBrowserSkip(), timeout: 180_000 }, async (t) => {
    const teardown = [];
    const root = await temporaryDirectory(t, 'ptbk wallet approval browser', teardown);
    await mkdir(join(root, '.ptbk', 'tmp'), { recursive: true });
    const project = { root, runtime: { root: join(root, '.ptbk'), temporary: join(root, '.ptbk', 'tmp'), browserProfile: join(root, '.ptbk', 'browser', 'profile') } };
    const env = { ...process.env, PTBK_HOME: join(root, 'ptbk home'), PTBK_HOST_UNLOCK: 'insecure-test-file' };
    // After the right password, the site waits until the sign-in is approved on the phone (`decision`), reloading itself.
    let decision;
    const server = createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => (body += chunk));
        request.on('end', () => {
            const fields = new URLSearchParams(body);
            if (request.method === 'POST' && request.url === '/login' && fields.get('password') === 'right password 1') {
                response.writeHead(302, { Location: '/approve' });
                response.end();
                return;
            }
            if (request.url === '/approve' && decision) {
                response.writeHead(302, decision === 'approved' ? { Location: '/', 'Set-Cookie': 'session=ok; Path=/' } : { Location: '/' });
                response.end();
                return;
            }
            response.setHeader('content-type', 'text/html');
            if (request.url === '/approve') response.end('<!doctype html><meta http-equiv="refresh" content="1"><title>Approve sign-in</title><h1>Check your phone</h1><p>We sent a notification to your phone. Open the Example app and approve this sign-in.</p>');
            else response.end(/session=ok/.test(request.headers.cookie ?? '') ? '<title>Home</title><h1>Welcome, fixture-user</h1>' : LOGIN_PAGE);
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const settings = { tools: [{ type: 'BROWSER', variant: 'CHROME', name: 'project-browser', isEnabled: true, profile: { source: 'PROJECT' }, isHeadless: true }], overriddenTools: new Set() };
    const fleet = new BrowserFleet(project, () => settings, env);
    teardown.push(async () => {
        await fleet.close();
        server.closeAllConnections();
        server.close();
    });
    let contexts = 0;
    const wallet = new WalletSubEngine({
        project,
        env,
        onChange: () => undefined,
        log: () => undefined,
        loginContext: async (at) => {
            const key = `wallet-test-${++contexts}`;
            const isolated = await (await fleet.scope(key).acquire()).isolatedLogin(at);
            return { page: isolated.page, dispose: async () => (await isolated.dispose(), await fleet.endScope(key)) };
        },
    });
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const tools = Object.fromEntries(browserTools(fleet.scope('work'), undefined, 'Tester', () => undefined, () => [], { login: (page, request) => wallet.login(page, request), onWait: () => undefined }).map((tool) => [tool.name, tool]));
    const call = (name, input = {}) => checkedBrowserTool(tools, fleet, name, input);
    const { id } = await wallet.save({ origin, username: 'fixture-user', password: 'right password 1' });
    const record = () => wallet.view().records.find((candidate) => candidate.id === id);

    // Ordinary login: the approval page is a further step for the account owner, not a signed-in session.
    assert.match((await call('browser_open', { url: origin })).text, /Sign in/, 'the login page loaded before asking for device approval');
    assert.match((await call('wallet_login', {})).text, /asks for another step \(the site asks to approve this sign-in in its app or on another device\)/);
    assert.match((await call('wallet_login', {})).text, /waits for this sign-in to be approved .*nothing to enter/);

    // The attended test waits for the owner's approval, then sees the access.
    const approving = wallet.test(id);
    await waitFor(() => record().testAwaits === 'approval', { timeoutMs: 60_000, message: 'the approval step' });
    assert.match(record().testing, /Waiting for you to approve this sign-in where http:\/\/127\.0\.0\.1:\d+ asked/);
    decision = 'approved';
    const approved = await approving;
    assert.equal(approved.verification.state, 'verified', approved.verification.reason);
    assert.match(approved.verification.reason, /after the sign-in was approved/);
    assert.equal(record().testAwaits, undefined);

    // A declined approval is no proof and no bad password.
    decision = undefined;
    const declining = wallet.test(id);
    await waitFor(() => record().testAwaits === 'approval', { timeoutMs: 60_000, message: 'the approval step' });
    decision = 'declined';
    const declined = await declining;
    assert.equal(declined.verification.state, 'incomplete', declined.verification.reason);
    assert.match(declined.verification.reason, /declined or expired/);
});

test('a gated page leaves the browser free to read an independent bulletin and Wallet waits for an actual login form', { skip: await realBrowserSkip(), timeout: 180_000 }, async (t) => {
    const teardown = [];
    const root = await temporaryDirectory(t, 'ptbk wallet captcha browser', teardown);
    await mkdir(join(root, '.ptbk', 'tmp'), { recursive: true });
    const project = { root, runtime: { root: join(root, '.ptbk'), temporary: join(root, '.ptbk', 'tmp'), browserProfile: join(root, '.ptbk', 'browser', 'profile') } };
    const env = { ...process.env, PTBK_HOME: join(root, 'ptbk home'), PTBK_HOST_UNLOCK: 'insecure-test-file' };
    let gated = true;
    let posts = 0;
    const widget = '<div class="g-recaptcha" style="width:304px;height:78px">Verification required</div>';
    const form = () => '<!doctype html><title>Sign in</title><h1>Sign in</h1><form method="post" action="/login"><input name="username" autocomplete="username"><input name="password" type="password" autocomplete="current-password">' +
        (gated ? widget : '') + '<button>Sign in</button></form>';
    const server = createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => (body += chunk));
        request.on('end', () => {
            const fields = new URLSearchParams(body);
            response.setHeader('content-type', 'text/html');
            if (request.url === '/search') {
                response.end('<title>Search</title><p>Verify before searching</p>' + widget);
            } else if (request.method === 'POST' && request.url === '/login') {
                posts++;
                response.end(!gated && fields.get('password') === 'right password 1' ? '<title>Home</title><h1>Welcome, fixture-user</h1>' : form());
            } else response.end(form());
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const publisher = createServer((_request, response) => {
        response.setHeader('content-type', 'text/html');
        response.end('<title>Original bulletin</title><article>The meeting was held on 12 May.</article><div class="g-recaptcha" hidden></div>');
    });
    await new Promise((resolve) => publisher.listen(0, '127.0.0.1', resolve));
    const settings = { tools: [{ type: 'BROWSER', variant: 'CHROME', name: 'project-browser', isEnabled: true, profile: { source: 'PROJECT' }, isHeadless: true }], overriddenTools: new Set() };
    const fleet = new BrowserFleet(project, () => settings, env);
    teardown.push(async () => {
        await fleet.close();
        server.closeAllConnections();
        server.close();
        publisher.closeAllConnections();
        publisher.close();
    });
    let contexts = 0;
    const wallet = new WalletSubEngine({
        project,
        env,
        onChange: () => undefined,
        log: () => undefined,
        loginContext: async (at) => {
            const key = `wallet-test-${++contexts}`;
            const isolated = await (await fleet.scope(key).acquire()).isolatedLogin(at);
            return { page: isolated.page, dispose: async () => (await isolated.dispose(), await fleet.endScope(key)) };
        },
    });
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const tools = Object.fromEntries(browserTools(fleet.scope('work'), { askUser: assert.fail }, 'Tester', assert.fail, () => [], { login: (page, request) => wallet.login(page, request), onWait: assert.fail }).map((tool) => [tool.name, tool]));
    const call = (name, input = {}) => checkedBrowserTool(tools, fleet, name, input);
    const { id } = await wallet.save({ origin, username: 'fixture-user', password: 'right password 1' });

    assert.match((await call('browser_open', { url: origin + '/search' })).text, /original publisher/);
    assert.match((await call('wallet_login', {})).text, /cannot verify this login/);
    const handoff = await tools.browser_request_user_action.handler({ reason: 'Complete website verification.' });
    assert.equal(handoff.isError, true);
    assert.match(handoff.text, /No user request was created/);
    const bulletin = await call('browser_open', { url: `http://127.0.0.1:${publisher.address().port}/bulletin`, newTab: true });
    assert.match(bulletin.text, /meeting was held on 12 May/);
    assert.doesNotMatch(bulletin.text, /If a CAPTCHA blocks/);
    assert.equal(posts, 0);
    assert.deepEqual(wallet.view().pending, []);

    // The fixture site now serves a normal login form. A legitimate sign-in still succeeds.
    gated = false;
    await call('browser_open', { url: origin });
    const signedIn = await call('wallet_login', {});
    assert.match(signedIn.text, /^Signed in/, signedIn.text);
    assert.equal(posts, 1);

    // A headless test has no window to solve it in: incomplete with the reason, never a bad password.
    gated = true;
    const tested = await wallet.test(id);
    assert.equal(tested.verification.state, 'incomplete', tested.verification.reason);
    assert.match(tested.verification.reason, /asks to solve a CAPTCHA, and the test browser shows no window to take over \(it runs headless\)/);
    assert.equal(posts, 1, 'the explicit test submitted nothing into the gated page');
});

test('Wallet additional login fields in the real browser: a required unknown field is requested before submitting, then the saved fields fill the form and a security question after the password', { skip: await realBrowserSkip(), timeout: 180_000 }, async (t) => {
    const teardown = [];
    const root = await temporaryDirectory(t, 'ptbk wallet fields browser', teardown);
    await mkdir(join(root, '.ptbk', 'tmp'), { recursive: true });
    const project = { root, runtime: { root: join(root, '.ptbk'), temporary: join(root, '.ptbk', 'tmp'), browserProfile: join(root, '.ptbk', 'browser', 'profile') } };
    const env = { ...process.env, PTBK_HOME: join(root, 'ptbk home'), PTBK_HOST_UNLOCK: 'insecure-test-file' };
    // The login form also requires a date of birth; after the password the site asks its security question.
    const login = (error = '') => `<!doctype html><title>Sign in</title><h1>Sign in</h1>${error}<form method="post" action="/login"><input name="username" autocomplete="username" placeholder="Username"><input name="password" type="password" autocomplete="current-password"><label for="dob">Date of birth</label><input id="dob" name="dob" required><label><input type="checkbox" name="remember"> Remember me</label><label><input type="checkbox" name="newsletter"> Send me offers</label><button>Sign in</button></form>`;
    const question = (error = '') => `<!doctype html><title>Question</title>${error}<form method="post" action="/question"><label>Answer to your security question <input name="answer" type="password" required></label><button>Continue</button></form>`;
    const posts = [];
    const bodies = [];
    const server = createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => (body += chunk));
        request.on('end', () => {
            const fields = new URLSearchParams(body);
            response.setHeader('content-type', 'text/html');
            if (request.method === 'POST') posts.push(request.url);
            if (request.method === 'POST') bodies.push(fields);
            if (request.method === 'POST' && request.url === '/login') response.end(fields.get('password') === 'right password 2' && fields.get('dob') === '02.01.1990' ? question() : login('<p>Wrong details</p>'));
            else if (request.method === 'POST' && request.url === '/question') response.end(fields.get('answer') === 'blue heron' ? '<title>Home</title><h1>Welcome, fixture-user</h1>' : question('<p>Wrong answer</p>'));
            else response.end(login());
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const settings = { tools: [{ type: 'BROWSER', variant: 'CHROME', name: 'project-browser', isEnabled: true, profile: { source: 'PROJECT' }, isHeadless: true }], overriddenTools: new Set() };
    const fleet = new BrowserFleet(project, () => settings, env);
    teardown.push(async () => {
        await fleet.close();
        server.closeAllConnections();
        server.close();
    });
    const wallet = new WalletSubEngine({ project, env, onChange: () => undefined, log: () => undefined });
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const waits = [];
    const tools = Object.fromEntries(browserTools(fleet.scope('work'), undefined, 'Tester', () => undefined, () => [], { login: (page, request) => wallet.login(page, request), onWait: (action) => waits.push(action) }).map((tool) => [tool.name, tool]));
    const call = (name, input = {}) => checkedBrowserTool(tools, fleet, name, input);
    await wallet.save({ origin, username: 'fixture-user', password: 'right password 2' });

    // The required date of birth is unknown: one protected request, and the form is not submitted (no false rejection).
    await call('browser_open', { url: origin });
    let result = await call('wallet_login', { method: 'password', attemptOnly: false });
    assert.match(result.text, /asks for "Date of birth".*never ask for these values in a chat/s);
    assert.deepEqual(posts, [], 'nothing was submitted');
    assert.equal(wallet.view().pending[0].problem, 'field');
    assert.deepEqual(wallet.view().pending[0].fields, ['Date of birth']);
    assert.equal(wallet.view().records[0].lastOutcome, undefined, 'not marked as rejected');
    await wallet.supplyFields({ request: waits[0], fields: [{ label: 'Date of birth', value: '02.01.1990' }] });
    assert.equal(wallet.view().pending.length, 0);

    // Now the form is filled completely; the security question after the password is requested the same way.
    await call('browser_open', { url: origin });
    result = await call('wallet_login', { method: 'password', attemptOnly: false });
    assert.match(result.text, /asks for "Answer to your security question"/);
    assert.deepEqual(posts, ['/login']);
    await wallet.supplyFields({ request: waits[1], fields: [{ label: 'Answer to your security question', value: 'blue heron', uncertain: true }] });
    assert.deepEqual(wallet.view().records[0].fields, [{ label: 'Date of birth' }, { label: 'Answer to your security question', uncertain: true }]);
    await call('browser_open', { url: origin });
    result = await call('wallet_login', {});
    assert.ok(!result.isError, result.text);
    assert.match(result.text, /Welcome, fixture-user/);
    assert.deepEqual(posts, ['/login', '/login', '/question']);
    assert.equal(bodies[0].get('remember'), 'on', 'the offered "Remember me" is chosen');
    assert.equal(bodies[0].get('newsletter'), null, 'other checkboxes are left alone');
    assert.ok(!/02\.01\.1990|blue heron|right password/.test(result.text), 'the agent never sees the values');
});

test('Wallet acceptance: a task waits for a protected login (no chat), resumes once after it is saved and signs in; no secret reaches Git, traces, status or logs', { skip: await realBrowserSkip(), timeout: 300_000 }, async (t) => {
    const { project, env: baseEnv } = await initializedProject(t, { check: "process.exit(0);\n" });
    const browser = await findBrowserExecutable({ variant: 'CHROME' });
    const server = loginSite('acceptance password 7');
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
        server.closeAllConnections();
        server.close();
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const env = { ...baseEnv, CHROME_PATH: browser, FAKE_LOGIN_URL: `${origin}/` };
    const config = JSON.parse(await readFile(join(project, 'ptbk.json'), 'utf8'));
    config.tools = [...(config.tools ?? []).filter((tool) => tool.type !== 'BROWSER'), { type: 'BROWSER', variant: 'CHROME', name: 'site-browser', isEnabled: true, profile: { source: 'PROJECT' }, isHeadless: true }];
    await writeFile(join(project, 'ptbk.json'), `${JSON.stringify(config, null, 4)}\n`);
    await git(project, ['commit', '-q', '-m', 'Fixture browser', '--', 'ptbk.json']);

    // The normal initializer already made the Wallet usable, and the owner can save the original words later.
    const owner = new WalletSubEngine({ project: { root: project, runtime: { root: join(project, '.ptbk') } }, env, onChange: () => undefined, log: () => undefined });
    await owner.initialize();
    const { words, receipt } = await owner.showRecoveryWords();
    await owner.confirmRecoveryWords(receipt);

    assert.equal((await ptbk(['add', 'WALLET_LOGIN Read the fixture dashboard', '--agent', 'Developer', '--priority', '9', '--raw'], { cwd: project, env })).code, 0);
    assert.equal((await ptbk(['start', '--no-persist', '--raw'], { cwd: project, env })).code, 0);
    const { token } = JSON.parse(await readFile(join(project, '.ptbk', 'service', 'process.json'), 'utf8'));
    const status = async () => JSON.parse((await ptbk(['status', '--json'], { cwd: project, env })).stdout);
    const base = (await status()).localApi.url;
    const call = async (path, body) => {
        const response = await fetch(`${base}${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        return { status: response.status, data: await response.json() };
    };

    const request = await waitFor(async () => (await call('api/wallet')).data.pending[0], { timeoutMs: 120_000, message: 'the protected Wallet login request' });
    assert.equal(request.origin, origin);
    assert.deepEqual(request.tasks.map((task) => task.replace(/ — .*$/, '')), ['WALLET_LOGIN Read the fixture dashboard']);
    const waiting = await status();
    assert.equal(waiting.wallet.state, 'ready', 'the engine unlocked the Wallet at startup without words or a password');
    assert.equal(waiting.attention.wallet.tone, 'warning', 'the Wallet tile uses the common attention');
    assert.equal(waiting.chats.waiting.length, 0, 'no chat asks for the credentials');
    await waitFor(async () => (await call('api/tasks')).data.tasks.find((task) => task.title.startsWith('WALLET_LOGIN') && task.readiness === 'awaiting-user' && /Wallet/.test(task.reason)), { timeoutMs: 60_000, message: 'the checkpointed task' });

    // API clients never get the words; secrets are write-only.
    const setup = await call('api/wallet', { action: 'wallet-setup' });
    assert.equal(setup.status, 400, JSON.stringify(setup.data));
    assert.match(setup.data.error, /never to API clients/);
    const wrongRestore = await call('api/wallet', { action: 'wallet-restore', words: generateRecoveryWords().join(' ') });
    assert.equal(wrongRestore.status, 409);
    const saved = await call('api/wallet', { action: 'wallet-save', request: request.id, origin, username: 'fixture-user', password: 'acceptance password 7', label: 'Fixture account' });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.ok(!JSON.stringify(saved.data).includes('acceptance password 7'));
    assert.equal((await call('api/wallet')).data.pending.length, 0, 'saving clears the request (and its attention) at once');

    const title = await waitFor(async () => committed(project, 'WALLET_LOGIN Read the fixture dashboard'), { timeoutMs: 180_000, message: 'the resumed task to sign in and complete' });
    assert.ok(title);
    assert.match(await readFile(join(project, 'output', 'wallet.txt'), 'utf8'), /^Signed in to .* "Fixture account".*\nWelcome, fixture-user/);
    const turns = (await readFile(env.FAKE_CODEX_LOG, 'utf8')).split('\n').filter((line) => line.includes('WALLET_LOGIN Read') && !line.includes('"assignment":true'));
    assert.equal(turns.length, 2, `one waiting turn and exactly one resumed turn:\n${turns.join('\n')}`);
    // The same raw usage through the shared read-only view: both Developer turns, counted once each.
    const usage = await call('api/usage?group=agent');
    assert.equal(usage.status, 200);
    assert.equal(usage.data.days, 7);
    assert.ok(usage.data.rows.find((row) => row.label === 'Developer')?.units >= 2, JSON.stringify(usage.data.rows));
    assert.equal(usage.data.total.units, usage.data.rows.reduce((sum, row) => sum + row.units, 0), 'self-scope rows partition the total');
    assert.equal((await call('api/usage?group=price-list')).status, 400);
    // Filters combine with any breakdown: one agent's work by task equals that agent's row.
    const filtered = await call('api/usage?group=task&agent=Developer');
    assert.deepEqual([filtered.status, filtered.data.filter], [200, { agent: 'Developer' }]);
    assert.equal(filtered.data.total.units, usage.data.rows.find((row) => row.label === 'Developer').units);
    assert.equal((await ptbk(['stop', '--raw'], { cwd: project, env })).code, 0);

    // No password, username or word anywhere outside the ciphertext: Git history, traces, state, logs, output.
    const history = await git(project, ['log', '-p', '--all']);
    for (const secret of ['acceptance password 7', ...recoveryRuns(words)]) assert.ok(!history.includes(secret), 'Git history contains no secret');
    assert.ok(!(await git(project, ['ls-files'])).includes('.ptbk/'), 'Wallet files are never committed');
    for (const file of await filesBelow(project)) {
        if (file.path.includes(`${join('.ptbk', 'wallet')}`) || file.path.includes(`${join('.ptbk', 'encryption')}`)) continue;
        for (const secret of ['acceptance password 7', ...recoveryRuns(words)]) assert.ok(!file.content.includes(secret), `${file.path} contains no secret`);
    }
});

test('Wallet discovery: related service domains and nonsecret account metadata for agents; secrets are entered only on their own origin', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet discovery');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    const { wallet } = walletAt(project, join(root, 'computer'));
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    await wallet.save({ origin: 'https://accounts.google.com', username: 'jane@example.com', password: 'google secret' });
    await wallet.save({ origin: 'https://jane.github.io', username: 'jane', password: 'pages secret' });

    // A Google service discovers the accounts.google.com login instead of requesting it again; nothing is entered here.
    const mail = fakePage('https://mail.google.com');
    const related = await wallet.login(mail.page, { reason: 'read the inbox' });
    assert.equal(related.status, 'related');
    assert.deepEqual(related.logins.map((login) => login.origin), ['https://accounts.google.com']);
    assert.equal(mail.entered.length, 0, 'secrets are never entered on another origin');
    assert.equal(wallet.view().pending.length, 0, 'an already stored login is not requested again');
    const accounts = fakePage('https://accounts.google.com');
    assert.equal((await wallet.login(accounts.page, {})).status, 'signed-in', 'on its own origin the login is applied');

    // Subdomains of shared hosting belong to different owners: not related.
    const other = fakePage('https://someone-else.github.io');
    assert.equal((await wallet.login(other.page, {})).status, 'waiting');
    assert.equal(other.entered.length, 0);

    // Agents may list labels, usernames and emails (never secrets) to choose an account without asking.
    assert.deepEqual(wallet.accounts('mail.google.com').accounts.map(({ origin, username, related: isRelated }) => ({ origin, username, isRelated })), [{ origin: 'https://accounts.google.com', username: 'jane@example.com', isRelated: true }]);
    assert.equal(wallet.accounts().accounts.length, 2);
    assert.doesNotMatch(JSON.stringify(wallet.accounts()), /secret/);
});

/**
 * A scripted fresh login context for credential tests: `script()` gives the next page's behaviour; it records each
 * opened origin, every entered credential and each disposal.
 */
function loginContexts(script) {
    const opened = [];
    const entered = [];
    let disposed = 0;
    const loginContext = async (origin) => {
        const behaviour = script();
        if (behaviour.unavailable) throw new Error(behaviour.unavailable);
        opened.push(origin);
        return {
            page: {
                browser: 'fresh-context',
                inspect: async () => (await behaviour.before?.(), { origin, form: behaviour.form ?? 'password' }),
                signIn: async (credentials) => (entered.push(credentials), { result: behaviour.result ?? 'signed-in', ...(behaviour.note ? { note: behaviour.note } : {}) }),
            },
            dispose: async () => void disposed++,
        };
    };
    return { loginContext, opened, entered, disposed: () => disposed };
}

test('Wallet Test: exactly the selected login in a fresh context; verified, rejected and incomplete results are kept redacted across a restart, without a commit', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet test');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    let behaviour = {};
    const contexts = loginContexts(() => behaviour);
    const options = (extra = {}) => ({
        project: { root: project, runtime: { root: join(project, '.ptbk'), state: join(project, '.ptbk', 'state') } },
        env: { ...process.env, PTBK_HOME: join(root, 'computer'), PTBK_HOST_UNLOCK: 'insecure-test-file' },
        onChange: () => undefined,
        log: () => undefined,
        loginContext: contexts.loginContext,
        ...extra,
    });
    const wallet = new WalletSubEngine(options());
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    await wallet.save({ origin: 'https://example.com', username: 'jane@example.com', password: 'jane secret 1' });
    const joe = await wallet.save({ origin: 'https://example.com', username: 'joe@example.com', password: 'joe secret 2' });
    const record = (id) => wallet.view().records.find((candidate) => candidate.id === id);
    const [jane] = wallet.view().records;
    assert.equal(record(joe.id).verification, undefined, 'a saved login is unverified until tested');

    // Exactly the selected account is tested, in a fresh context opened at its website.
    let tested = await wallet.test(joe.id);
    assert.equal(tested.verification.state, 'verified');
    assert.deepEqual(contexts.entered.map((credentials) => credentials.username), ['joe@example.com'], 'not every account of the service');
    assert.deepEqual(contexts.opened, ['https://example.com']);
    assert.equal(contexts.disposed(), 1, 'the separate login context is closed again');
    assert.equal(record(joe.id).verification.state, 'verified');
    assert.equal(record(joe.id).testing, undefined);

    // A rejection is reported without any secret, even when the website repeats it.
    behaviour = { result: 'rejected', note: 'the site said: "jane secret 1" is wrong' };
    tested = await wallet.test(jane.id);
    assert.equal(tested.verification.state, 'rejected');
    assert.ok(!tested.verification.reason.includes('jane secret 1') && tested.verification.reason.includes('[redacted]'), tested.verification.reason);

    // One test of a login at a time, with live progress while it runs.
    let release;
    behaviour = { before: () => new Promise((resolve) => (release = resolve)) };
    const started = wallet.startTest(jane.id);
    assert.match(started.outcome, /^Testing ".+" for https:\/\/example\.com in a separate login context/);
    await waitFor(() => Boolean(release), { timeoutMs: 5_000, message: 'the running test' });
    assert.match(record(jane.id).testing, /Looking for the login form/);
    assert.throws(() => wallet.startTest(jane.id), /being tested already/);
    release();
    await waitFor(() => !record(jane.id).testing, { timeoutMs: 5_000, message: 'the background test' });
    assert.equal(record(jane.id).verification.state, 'verified');

    // Incomplete verification is never success or a proven bad password; the saved login stays as it is.
    for (const [script, reason] of [
        [{ form: 'none' }, /No login form was found/],
        [{ result: 'challenge', note: 'a code from the authenticator app' }, /asks for another step \(a code from the authenticator app\)/],
        [{ unavailable: 'net::ERR_NAME_NOT_RESOLVED' }, /could not be opened \(net::ERR_NAME_NOT_RESOLVED\)/],
    ]) {
        behaviour = script;
        tested = await wallet.test(jane.id);
        assert.equal(tested.verification.state, 'incomplete');
        assert.match(tested.verification.reason, reason);
        assert.match(tested.verification.reason, /stays unverified/);
    }
    assert.equal(wallet.view().records.length, 2, 'an incomplete test removes nothing');

    // A login updated during its test keeps no result about the old values.
    behaviour = { before: () => new Promise((resolve) => (release = resolve)) };
    release = undefined;
    const during = wallet.test(joe.id);
    await waitFor(() => Boolean(release), { timeoutMs: 5_000, message: 'the running test' });
    await wallet.save({ origin: 'https://example.com', username: 'joe@example.com', password: 'joe secret 3', id: joe.id });
    release();
    assert.match((await during).outcome, /changed or removed during the test, so this result was not kept/);
    assert.equal(record(joe.id).verification, undefined, 'new values are unverified');

    // Tests are no credential mutation: no commit and no task; the latest result survives a restart.
    const reopened = new WalletSubEngine(options());
    await reopened.initialize();
    const kept = reopened.view().records.find((candidate) => candidate.id === jane.id).verification;
    assert.equal(kept.state, 'incomplete');
    assert.match(kept.reason, /could not be opened/);
    for (const file of await filesBelow(project)) {
        for (const text of ['jane secret 1', 'joe secret', 'could not be opened', 'incomplete', 'jane@example.com']) assert.ok(!file.content.includes(text), `${file.path} holds no plaintext test report or secret`);
    }
    await assert.rejects(readdir(join(project, 'tasks')), /ENOENT/, 'no task Book');

    // Without a browser for a separate context, the test says so instead of reporting success.
    const noBrowser = new WalletSubEngine(options({ loginContext: undefined }));
    await noBrowser.initialize();
    tested = await noBrowser.test(jane.id);
    assert.equal(tested.verification.state, 'incomplete');
    assert.match(tested.verification.reason, /No browser is available/);
});

test('Wallet Test at a one-time code step: the attending owner enters the code through protected input, a refused code asks again, and a test can be cancelled', async (t) => {
    // The code wait's timer does not hold the process; run alone, this test has nothing else keeping it alive.
    const keepAlive = setInterval(() => undefined, 1_000);
    t.after(() => clearInterval(keepAlive));
    const root = await temporaryDirectory(t, 'ptbk wallet test code');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    // A site that asks for a code after the password and accepts only `accepted`.
    let accepted = '424242';
    const codes = [];
    const loginContext = async (origin) => {
        let step = 'password';
        return {
            page: {
                browser: 'fresh-context',
                inspect: async () => ({ origin, form: step }),
                signIn: async () => ((step = 'code'), { result: 'challenge', note: 'the site asks for a one-time code' }),
                enterCode: async (_origin, code) => (codes.push(code), code === accepted ? ((step = 'none'), { result: 'signed-in' }) : { result: 'rejected', note: 'the site asks for a code again' }),
            },
            dispose: async () => undefined,
        };
    };
    const wallet = new WalletSubEngine({
        project: { root: project, runtime: { root: join(project, '.ptbk'), state: join(project, '.ptbk', 'state') } },
        env: { ...process.env, PTBK_HOME: join(root, 'computer'), PTBK_HOST_UNLOCK: 'insecure-test-file' },
        onChange: () => undefined,
        log: () => undefined,
        loginContext,
        testCodeWaitMs: 300,
    });
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const { id } = await wallet.save({ origin: 'https://example.com', username: 'jane@example.com', password: 'jane secret' });
    const record = () => wallet.view().records.find((candidate) => candidate.id === id);
    assert.throws(() => wallet.supplyTestCode({ id, code: '1' }), /not waiting for a one-time code/);

    // The owner enters a wrong code, then the current one: the test is verified and no code is kept anywhere.
    const running = wallet.test(id);
    await waitFor(() => record().testAwaits === 'code', { timeoutMs: 5_000, message: 'the code step' });
    assert.match(record().testing, /Waiting for the one-time code/);
    assert.equal(wallet.view().pending.length, 0, 'an attended test asks on the login itself, not through a request of waiting work');
    wallet.supplyTestCode({ id, code: '111 111' });
    await waitFor(() => record().testAwaits === 'code' && /did not accept the code/.test(record().testing), { timeoutMs: 5_000, message: 'the second code step' });
    wallet.supplyTestCode({ id, code: '424242' });
    const verified = await running;
    assert.equal(verified.verification.state, 'verified');
    assert.match(verified.verification.reason, /accepted this login and the one-time code/);
    assert.deepEqual(codes, ['111111', '424242']);
    for (const file of await filesBelow(project)) assert.ok(!file.content.includes('424242') && !file.content.includes('111111'), `${file.path} keeps no code`);

    // No code in time: incomplete, never a bad password.
    const timedOut = await wallet.test(id);
    assert.equal(timedOut.verification.state, 'incomplete');
    assert.match(timedOut.verification.reason, /No one-time code was entered; the login stays unverified/);

    // The owner cancels at the code step.
    accepted = 'other';
    const cancelled = wallet.test(id);
    await waitFor(() => record().testAwaits === 'code', { timeoutMs: 5_000, message: 'the code step' });
    assert.equal(wallet.cancelTest(id).applied, true);
    assert.match((await cancelled).verification.reason, /cancelled at its one-time code step/);
    assert.equal(record().testing, undefined);
    assert.equal(wallet.cancelTest(id).applied, false, 'nothing runs any more');
    assert.equal(wallet.view().records.length, 1, 'the saved login stays');
});

test('Wallet Test at a one-time code step: an agent looks for the code in a channel it can read, so the owner need not copy it; the input stays open and the code is kept nowhere', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet test finder');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    const accepted = new Set(['482913', '111222', '555666']);
    const codes = [];
    const loginContext = async (origin) => {
        let step = 'password';
        return {
            page: {
                browser: 'fresh-context',
                inspect: async () => ({ origin, form: step }),
                signIn: async () => ((step = 'code'), { result: 'challenge', note: 'the site asks for a one-time code' }),
                enterCode: async (_origin, code) => (codes.push(code), accepted.has(code) ? ((step = 'none'), { result: 'signed-in' }) : { result: 'rejected', note: 'the site asks for a code again' }),
            },
            dispose: async () => undefined,
        };
    };
    const searches = [];
    let answer = async () => undefined;
    const logs = [];
    const wallet = new WalletSubEngine({
        project: { root: project, runtime: { root: join(project, '.ptbk'), state: join(project, '.ptbk', 'state') } },
        env: { ...process.env, PTBK_HOME: join(root, 'computer'), PTBK_HOST_UNLOCK: 'insecure-test-file' },
        onChange: () => undefined,
        log: (text) => logs.push(text),
        loginContext,
        testCodeWaitMs: 30_000,
        findLoginCode: async (request) => (searches.push(request), await answer(request)),
    });
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const { id } = await wallet.save({ origin: 'https://example.com', username: 'jane@example.com', password: 'jane secret' });
    const record = () => wallet.view().records.find((candidate) => candidate.id === id);

    // The agent finds the code: entered once and verified without the owner, kept nowhere.
    answer = async () => '482913';
    const found = await wallet.test(id);
    assert.equal(found.verification.state, 'verified', found.verification.reason);
    assert.deepEqual(codes, ['482913']);
    assert.deepEqual(searches.map(({ origin, account }) => [origin, account]), [['https://example.com', 'example.com · ja…@example.com']], 'only the nonsecret masked account');
    assert.equal(searches[0].signal.aborted, true, 'the session ends with the step');

    // It finds nothing yet: the protected input stays open, and the owner's code ends the search.
    codes.length = 0;
    answer = (request) => new Promise((resolve) => request.signal.addEventListener('abort', () => resolve('999999')));
    const searching = wallet.test(id);
    await waitFor(() => record().testAwaits === 'code', { timeoutMs: 5_000, message: 'the code step' });
    assert.match(record().testing, /Looking for the one-time code/);
    assert.equal(wallet.view().pending.length, 0, 'no request of waiting work');
    wallet.supplyTestCode({ id, code: '111 222' });
    assert.equal((await searching).verification.state, 'verified');
    assert.deepEqual(codes, ['111222'], 'a code arriving after the owner answered is not entered');
    assert.equal(searches.at(-1).signal.aborted, true);

    // A refused found code asks the owner for the current one; the agent is not started again for it.
    codes.length = 0;
    answer = async () => '333444';
    const searchesBefore = searches.length;
    const refused = wallet.test(id);
    await waitFor(() => record().testAwaits === 'code' && /did not accept the code/.test(record().testing), { timeoutMs: 5_000, message: 'the next code step' });
    wallet.supplyTestCode({ id, code: '555666' });
    assert.equal((await refused).verification.state, 'verified');
    assert.deepEqual(codes, ['333444', '555666']);
    assert.equal(searches.length, searchesBefore + 1);

    // A failing search only logs: the owner can still answer, or cancel.
    answer = async () => {
        throw new Error('no harness');
    };
    const failing = wallet.test(id);
    await waitFor(() => logs.some((text) => /looking for the one-time code failed/.test(text)), { timeoutMs: 5_000, message: 'the logged failure' });
    assert.equal(record().testAwaits, 'code');
    wallet.cancelTest(id);
    assert.match((await failing).verification.reason, /cancelled at its one-time code step/);

    for (const file of await filesBelow(project)) for (const code of ['482913', '111222', '333444', '555666']) assert.ok(!file.content.includes(code), `${file.path} keeps no code`);
    assert.ok(!logs.some((text) => /482913|111222|333444|555666/.test(text)), 'no code in the logs');
});

test('Wallet Test acceptance: the running engine reads the code from an inbox the agents can read; usage counts, and the test leaves no task, trace or commit', { skip: await realBrowserSkip(), timeout: 300_000 }, async (t) => {
    const { project, env: baseEnv } = await initializedProject(t, { check: 'process.exit(0);\n' });
    const browser = await findBrowserExecutable({ variant: 'CHROME' });
    const CODE = '739152';
    const server = createServer((request, response) => {
        response.setHeader('content-type', 'text/html');
        const url = new URL(request.url, 'http://localhost');
        if (url.pathname === '/inbox') return response.end(`<title>Inbox</title><p>Your code is ${CODE}</p>`);
        if (request.method === 'POST' && url.pathname === '/login') return void (request.resume(), response.writeHead(302, { Location: '/code' }), response.end());
        if (request.method === 'GET' && url.pathname === '/code') return response.end('<title>Code</title><form method="post" action="/code"><input name="otp" autocomplete="one-time-code"><button>Verify</button></form>');
        if (request.method === 'POST' && url.pathname === '/code') {
            let body = '';
            request.on('data', (chunk) => (body += chunk));
            request.on('end', () => response.end(new URLSearchParams(body).get('otp') === CODE ? '<title>Home</title><h1>Welcome</h1>' : '<title>Code</title><form method="post" action="/code"><input name="otp" autocomplete="one-time-code"><button>Verify</button></form>'));
            return;
        }
        response.end(LOGIN_PAGE);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
        server.closeAllConnections();
        server.close();
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const env = { ...baseEnv, CHROME_PATH: browser, FAKE_INBOX_URL: `${origin}/inbox` };
    const config = JSON.parse(await readFile(join(project, 'ptbk.json'), 'utf8'));
    config.tools = [...(config.tools ?? []).filter((tool) => tool.type !== 'BROWSER'), { type: 'BROWSER', variant: 'CHROME', name: 'site-browser', isEnabled: true, profile: { source: 'PROJECT' }, isHeadless: true }];
    await writeFile(join(project, 'ptbk.json'), `${JSON.stringify(config, null, 4)}\n`);
    await git(project, ['commit', '-q', '-m', 'Fixture browser', '--', 'ptbk.json']);
    const owner = new WalletSubEngine({ project: { root: project, runtime: { root: join(project, '.ptbk') } }, env, onChange: () => undefined, log: () => undefined });
    await owner.initialize();
    assert.equal(owner.view().recoveryPending, true);
    const { id } = await owner.save({ origin: `${origin}/login`, username: 'fixture-user', password: 'saved password 1' });

    assert.equal((await ptbk(['start', '--no-persist', '--raw', '--paused'], { cwd: project, env })).code, 0);
    const { token } = JSON.parse(await readFile(join(project, '.ptbk', 'service', 'process.json'), 'utf8'));
    const base = JSON.parse((await ptbk(['status', '--json'], { cwd: project, env })).stdout).localApi.url;
    const call = async (path, body) => {
        const response = await fetch(`${base}${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        return await response.json();
    };
    const commits = await git(project, ['rev-list', '--count', 'HEAD']);
    await call('api/wallet', { action: 'wallet-test', id });
    const verification = await waitFor(async () => (await call('api/wallet')).records.find((record) => record.id === id && !record.testing && record.verification)?.verification, { timeoutMs: 120_000, message: 'the finished test' });
    assert.equal(verification.state, 'verified', verification.reason);
    assert.match(verification.reason, /one-time code/);
    assert.ok(!JSON.stringify(verification).includes(CODE));

    const usage = await readFile(join(project, '.ptbk', 'usage', 'usage.jsonl'), 'utf8');
    assert.match(usage, /"wallet-test"/);
    const counted = await call('api/usage?days=1&group=work');
    assert.ok(JSON.stringify(counted).includes('wallet-test'), 'the session counts in the project usage');
    assert.equal(await git(project, ['rev-list', '--count', 'HEAD']), commits, 'no commit');
    assert.deepEqual((await call('api/tasks')).tasks.filter((task) => /wallet|login|code/i.test(task.title)), [], 'no task');
    assert.ok(!(await readdir(join(project, 'traces')).catch(() => [])).some((name) => /wallet|code/i.test(name)), 'no trace directory');
});

test('Wallet Test at an approval step: it waits while the page waits, and ends incomplete when not approved in time or cancelled; a code may come first', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet test approval');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    // A site whose steps after the password are scripted per test: `steps` is what the page shows next.
    let steps = [];
    const loginContext = async (origin) => {
        let step = 'password';
        return {
            page: {
                browser: 'fresh-context',
                inspect: async () => ({ origin, form: step }),
                signIn: async () => ((step = steps.shift()), { result: 'challenge', note: step === 'code' ? 'the site asks for a one-time code' : 'the site asks to approve this sign-in in its app or on another device' }),
                enterCode: async () => ((step = steps.shift()), step === 'approval' ? { result: 'challenge' } : { result: 'signed-in' }),
            },
            approve: () => (step = 'none'),
            dispose: async () => undefined,
        };
    };
    let current;
    const wallet = new WalletSubEngine({
        project: { root: project, runtime: { root: join(project, '.ptbk'), state: join(project, '.ptbk', 'state') } },
        env: { ...process.env, PTBK_HOME: join(root, 'computer'), PTBK_HOST_UNLOCK: 'insecure-test-file' },
        onChange: () => undefined,
        log: () => undefined,
        loginContext: async (origin) => (current = await loginContext(origin)),
        testCodeWaitMs: 400,
    });
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const { id } = await wallet.save({ origin: 'https://example.com', username: 'jane@example.com', password: 'jane secret' });
    const record = () => wallet.view().records.find((candidate) => candidate.id === id);

    // Not approved in time: incomplete, never verified from a page without a form.
    steps = ['approval'];
    const late = await wallet.test(id);
    assert.equal(late.verification.state, 'incomplete');
    assert.match(late.verification.reason, /not approved; the password was accepted, but the login stays unverified/);

    // Cancelled while waiting.
    steps = ['approval'];
    const cancelling = wallet.test(id);
    await waitFor(() => record().testAwaits === 'approval', { timeoutMs: 5_000, message: 'the approval step' });
    assert.throws(() => wallet.supplyTestCode({ id, code: '1' }), /not waiting for a one-time code/, 'an approval takes no code');
    assert.equal(wallet.cancelTest(id).applied, true);
    assert.match((await cancelling).verification.reason, /cancelled at its approval step/);

    // A code first, then an approval on the phone.
    steps = ['code', 'approval'];
    const both = wallet.test(id);
    await waitFor(() => record().testAwaits === 'code', { timeoutMs: 5_000, message: 'the code step' });
    wallet.supplyTestCode({ id, code: '424242' });
    await waitFor(() => record().testAwaits === 'approval', { timeoutMs: 5_000, message: 'the approval after the code' });
    current.approve();
    const verified = await both;
    assert.equal(verified.verification.state, 'verified', verified.verification.reason);
    assert.match(verified.verification.reason, /after the sign-in was approved/);
    assert.equal(record().testing, undefined);
});

test('Wallet Test with a CAPTCHA: the owner solves it in the test\'s browser window, then the test signs in again with the saved login; cancellable', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet test takeover');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    // A login form with a CAPTCHA the owner solves (`solve`); only then the sign-in reaches the site.
    let current;
    const signIns = [];
    const loginContext = async (origin) => {
        let form = 'captcha';
        current = { solve: () => (form = 'password') };
        return {
            page: {
                browser: 'fresh-context',
                inspect: async () => ({ origin, form }),
                signIn: async (credentials) => {
                    if (form === 'captcha') return { result: 'challenge', note: 'the site asks to solve a CAPTCHA' };
                    signIns.push(credentials.password);
                    form = 'none';
                    return { result: 'signed-in' };
                },
                takeOver: async () => 'project-browser',
            },
            dispose: async () => undefined,
        };
    };
    const wallet = new WalletSubEngine({
        project: { root: project, runtime: { root: join(project, '.ptbk'), state: join(project, '.ptbk', 'state') } },
        env: { ...process.env, PTBK_HOME: join(root, 'computer'), PTBK_HOST_UNLOCK: 'insecure-test-file' },
        onChange: () => undefined,
        log: () => undefined,
        loginContext,
        testCodeWaitMs: 5_000,
    });
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const { id } = await wallet.save({ origin: 'https://example.com', username: 'jane@example.com', password: 'jane secret' });
    const record = () => wallet.view().records.find((candidate) => candidate.id === id);

    const running = wallet.test(id);
    await waitFor(() => record().testAwaits === 'takeover', { timeoutMs: 5_000, message: 'the takeover step' });
    assert.match(record().testing, /Solve the CAPTCHA of https:\/\/example\.com in the browser window "project-browser"/);
    assert.deepEqual(signIns, [], 'nothing was entered into the unsolved CAPTCHA');
    current.solve();
    const verified = await running;
    assert.equal(verified.verification.state, 'verified', verified.verification.reason);
    assert.deepEqual(signIns, ['jane secret'], 'the saved login, not the owner\'s typing, is what the test signs in with');
    assert.equal(record().testAwaits, undefined);

    const cancelling = wallet.test(id);
    await waitFor(() => record().testAwaits === 'takeover', { timeoutMs: 5_000, message: 'the takeover step' });
    assert.equal(wallet.cancelTest(id).applied, true);
    const cancelled = await cancelling;
    assert.equal(cancelled.verification.state, 'incomplete');
    assert.match(cancelled.verification.reason, /cancelled while waiting for the CAPTCHA/);
});

test('Wallet additional login fields: encrypted with the login, kept through updates and restarts, filled for sign-in, requested when a form needs more and imported from Bitwarden', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet fields');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    const { wallet } = walletAt(project, join(root, 'computer'));
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const { id } = await wallet.save({ origin: 'https://bank.example', username: 'jane', password: 'bank secret', fields: [{ label: 'Date of birth', value: '02.01.1990' }] });
    assert.deepEqual(wallet.view().records[0].fields, [{ label: 'Date of birth' }], 'only labels are visible');
    assert.doesNotMatch(JSON.stringify(wallet.view()), /02\.01\.1990/);
    // A password update keeps the field; an empty value removes one; an equal label replaces it.
    await wallet.save({ id, origin: 'https://bank.example', username: 'jane', password: 'bank secret 2', fields: [{ label: 'Customer number', value: 'C-77' }] });
    await wallet.save({ id, origin: 'https://bank.example', username: 'jane', password: 'bank secret 2', fields: [{ label: 'customer  NUMBER', value: '' }, { label: 'date of birth', value: '03.01.1990', uncertain: true }] });
    assert.deepEqual(wallet.view().records[0].fields, [{ label: 'date of birth', uncertain: true }]);
    await assert.rejects(wallet.save({ id, origin: 'https://bank.example', username: 'jane', password: 'x', fields: [{ label: ' ', value: 'v' }] }), /needs a name/);
    // Kept encrypted across a restart.
    assert.doesNotMatch(await readFile(join(project, '.ptbk', 'wallet', 'records.json'), 'utf8'), /03\.01\.1990|date of birth/i);
    const reopened = walletAt(project, join(root, 'computer')).wallet;
    await reopened.initialize();
    const signIns = [];
    const page = (result) => ({ browser: 'b', inspect: async () => ({ origin: 'https://bank.example', form: 'password' }), signIn: async (credentials) => (signIns.push(credentials), result) });
    assert.equal((await reopened.login(page({ result: 'signed-in' }), {})).status, 'signed-in');
    assert.deepEqual(signIns[0].fields, [{ label: 'date of birth', value: '03.01.1990', uncertain: true }], 'the trusted sign-in receives the saved fields');

    // A form that needs a field the login lacks: one protected request for exactly that, then the waiting work resumes.
    const waiting = await reopened.login(page({ result: 'challenge', note: 'the login form asks for "Security answer"', missingFields: ['Security answer'] }), { task: 'Pay invoice' });
    assert.equal(waiting.status, 'waiting');
    assert.equal(waiting.problem, 'field');
    const pending = reopened.view().pending[0];
    assert.deepEqual([pending.fields, pending.login, pending.tasks], [['Security answer'], id, ['Pay invoice']]);
    assert.notEqual(reopened.view().records[0].lastOutcome, 'rejected', 'a missing field is no rejection');
    await assert.rejects(reopened.supplyFields({ request: pending.id, fields: [{ label: 'Security answer', value: '' }] }), /Enter "Security answer"/);
    assert.match((await reopened.supplyFields({ request: pending.id, fields: [{ label: 'Security answer', value: 'heron' }] })).outcome, /Added 1 additional login field/);
    assert.equal(reopened.view().pending.length, 0);
    await reopened.login(page({ result: 'signed-in' }), {});
    assert.deepEqual(signIns.at(-1).fields.map((field) => field.label), ['date of birth', 'Security answer']);

    // A credential test reports the missing field honestly instead of a bad password.
    const tester = new WalletSubEngine({
        project: { root: project, runtime: { root: join(project, '.ptbk'), state: join(project, '.ptbk', 'state') } },
        env: { ...process.env, PTBK_HOME: join(root, 'computer'), PTBK_HOST_UNLOCK: 'insecure-test-file' },
        onChange: () => undefined,
        log: () => undefined,
        loginContext: async () => ({ page: page({ result: 'challenge', missingFields: ['Memorable word'] }), dispose: async () => undefined }),
    });
    await tester.initialize();
    const tested = await tester.test(id);
    assert.equal(tested.verification.state, 'incomplete');
    assert.match(tested.verification.reason, /asks for "Memorable word", which this login does not have/);

    // Bitwarden text and hidden custom fields are imported with the login; boolean and linked ones are reported.
    const exported = JSON.stringify({
        encrypted: false,
        items: [
            {
                id: 'x',
                type: 1,
                name: 'Shop',
                login: { username: 'joe', password: 'shop secret', uris: [{ uri: 'https://shop.example' }] },
                fields: [
                    { name: 'PIN', value: '4711', type: 1 },
                    { name: 'Customer number', value: 'K-1', type: 0 },
                    { name: 'Remember me', value: 'true', type: 2 },
                    { name: 'Email', value: null, type: 3 },
                ],
            },
        ],
    });
    const preview = await reopened.previewImport({ content: exported });
    assert.deepEqual(preview.candidates[0].fields, ['PIN', 'Customer number']);
    assert.deepEqual(preview.candidates[0].unsupported, ['custom field "Remember me" (boolean)']);
    assert.doesNotMatch(JSON.stringify(preview), /4711|K-1/);
    await reopened.applyImport({ draft: preview.draft, select: [preview.candidates[0].key] });
    const shop = reopened.view().records.find((record) => record.origin === 'https://shop.example');
    assert.deepEqual(shop.fields, [{ label: 'PIN' }, { label: 'Customer number' }]);
});

/**
 * A Bitwarden JSON export with logins, duplicates, conflicts and unsupported entries.
 */
function bitwardenExport() {
    const login = (id, name, username, password, uris, totp) => ({ id, type: 1, name, login: { username, password, totp: totp ?? null, uris: uris.map((uri) => ({ uri, match: null })) } });
    return JSON.stringify({
        encrypted: false,
        folders: [],
        items: [
            login('a', 'Shop', 'jane@example.com', 'shop secret 1', ['https://shop.example.com/login', 'https://app.example.org'], 'otpauth://totp/Shop:jane?secret=JBSWY3DPEHPK3PXP'),
            login('b', 'Existing same', 'jane@example.com', 'same password', ['https://example.com']),
            login('c', 'Existing other', 'joe@example.com', 'changed password', ['https://example.com/account']),
            { id: 'd', type: 2, name: 'A note', notes: 'private' },
            login('e', 'No address', 'nobody', 'x', []),
            login('f', 'Android only', 'app-user', 'y', ['androidapp://com.example.app']),
        ],
    });
}

test('Wallet records are encrypted completely; records of the older format are migrated once unlocked', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet records');
    const home = join(root, 'computer');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    const { wallet } = walletAt(project, home);
    await wallet.initialize();
    const { words } = await wallet.beginSetup();
    await wallet.confirmSetup();
    await wallet.save({ origin: 'https://example.com', username: 'jane@example.com', password: 'same password' });
    const stored = await readFile(join(project, '.ptbk', 'wallet', 'records.json'), 'utf8');
    assert.doesNotMatch(stored, /example\.com|jane|same password|ja…/, 'no plaintext service, account, label or secret');
    assert.equal(JSON.parse(stored).version, 2);
    // An older file with plaintext labels: it keeps working and is rewritten entirely encrypted.
    const metadata = JSON.parse(await readFile(join(project, '.ptbk', 'encryption', 'project.json'), 'utf8'));
    const salt = Buffer.from(metadata.salt, 'base64');
    const key = domainKey(deriveProjectRoot(words, salt), salt, 'wallet');
    const legacy = { format: metadata.format, projectKeyId: metadata.projectKeyId, records: [{ id: 'legacy1', origin: 'https://legacy.example.com', account: 'legacy.example.com · old', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', secret: seal(key, 'wallet', Buffer.from(JSON.stringify({ origin: 'https://legacy.example.com', username: 'old', password: 'legacy password' }))) }] };
    await writeFile(join(project, '.ptbk', 'wallet', 'records.json'), JSON.stringify(legacy));
    const reopened = walletAt(project, home);
    await reopened.wallet.initialize();
    assert.deepEqual(reopened.wallet.view().records.map((record) => record.account), ['legacy.example.com · old']);
    assert.doesNotMatch(await readFile(join(project, '.ptbk', 'wallet', 'records.json'), 'utf8'), /legacy\.example\.com|old/, 'migrated to whole-record encryption');
    const page = fakePage('https://legacy.example.com');
    assert.equal((await reopened.wallet.login(page.page, {})).status, 'signed-in');
    assert.equal(page.entered[0].password, 'legacy password');
    // Locked on another computer: only the number of encrypted logins is known.
    const copy = join(root, 'copy');
    await cp(project, copy, { recursive: true });
    const other = walletAt(copy, join(root, 'computer two'));
    await other.wallet.initialize();
    assert.equal(other.wallet.view().state, 'locked');
    assert.deepEqual(other.wallet.view().records, [], 'no labels without a key');
    assert.equal(other.wallet.view().lockedRecords, 1);
    assert.match(other.wallet.view().summary, /1 saved login \(encrypted\)/);
});

test('Wallet import: one Bitwarden preview with individual/all/none selection, duplicates and conflicts, no secret in previews', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet import');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    const { wallet } = walletAt(project, join(root, 'computer'));
    await wallet.initialize();
    await assert.rejects(wallet.previewImport({ content: bitwardenExport() }), /Set up the Wallet first/, 'import never silently creates or resets a Wallet');
    await wallet.beginSetup();
    await wallet.confirmSetup();
    await wallet.save({ origin: 'https://example.com', username: 'jane@example.com', password: 'same password', label: 'Main' });
    await wallet.save({ origin: 'https://example.com', username: 'joe@example.com', password: 'old password', label: 'Joe' });
    // The example.com logins are discovered for the related shop.example.com first; only when they do not apply there is
    // a new login requested.
    assert.equal((await wallet.login(fakePage('https://shop.example.com').page, { reason: 'checkout' })).status, 'related');
    const waiting = await wallet.login(fakePage('https://shop.example.com').page, { reason: 'checkout', ignoreRelated: true });
    assert.equal(waiting.status, 'waiting');
    await assert.rejects(wallet.previewImport({ content: JSON.stringify({ encrypted: true, encKeyValidation_DO_NOT_EDIT: 'x', data: 'y' }) }), /encrypted .*cannot be read here/);
    await assert.rejects(wallet.previewImport({ content: 'not json' }), /not a Bitwarden JSON export/);
    const preview = await wallet.previewImport({ content: bitwardenExport() });
    assert.doesNotMatch(JSON.stringify(preview), /shop secret|same password|changed password|JBSWY3DP|jane@example\.com/, 'no secret or full username in the preview');
    const state = (origin, label) => preview.candidates.find((candidate) => candidate.origin === origin && (!label || candidate.label === label))?.state;
    assert.equal(state('https://shop.example.com'), 'new');
    assert.equal(state('https://app.example.org'), 'new', 'every supported website of an item is kept, none is guessed');
    assert.equal(state('https://example.com', 'Existing same'), 'duplicate');
    assert.equal(state('https://example.com', 'Existing other'), 'conflict');
    assert.deepEqual(preview.candidates.find((candidate) => candidate.origin === 'https://shop.example.com').unsupported, ['TOTP generator'], 'a TOTP generator is reported as not imported, never claimed usable');
    assert.deepEqual(preview.skipped.map((entry) => entry.label), ['A note', 'No address', 'Android only'], 'unsupported entries are reported honestly');
    // None selected: nothing changes.
    const none = await wallet.applyImport({ draft: preview.draft, select: [] });
    assert.equal(none.applied, false);
    await assert.rejects(wallet.applyImport({ draft: preview.draft, select: [] }), /no longer current/, 'an applied preview cannot be replayed');
    // All selected, the conflict kept: new logins added once, the duplicate reused, the conflicting saved login untouched.
    const again = await wallet.previewImport({ content: bitwardenExport() });
    const all = await wallet.applyImport({ draft: again.draft, select: again.candidates.map((candidate) => candidate.key) });
    assert.deepEqual([all.imported, all.reused, all.skipped, all.replaced], [2, 1, 1, 0]);
    assert.match(all.outcome, /Delete the export file safely now/);
    assert.match(all.outcome, /TOTP generators were not imported for 2 logins \(not supported yet/, 'one item with two websites');
    assert.equal(wallet.view().records.length, 4);
    assert.equal(wallet.action(waiting.action).state, 'resolved', 'the waiting login request is resolved by the import');
    const joe = fakePage('https://example.com');
    assert.equal((await wallet.login(joe.page, { account: 'Joe' })).status, 'signed-in');
    assert.equal(joe.entered[0].password, 'old password', 'a conflict is never overwritten without the owner choosing it');
    // Repeating the import with the conflict explicitly replaced: no duplicates, the chosen value is used.
    const third = await wallet.previewImport({ content: bitwardenExport() });
    const conflict = third.candidates.find((candidate) => candidate.state === 'conflict');
    const replaced = await wallet.applyImport({ draft: third.draft, select: third.candidates.map((candidate) => candidate.key), replace: [conflict.key] });
    assert.deepEqual([replaced.imported, replaced.replaced], [0, 1]);
    assert.equal(wallet.view().records.length, 4, 'a repeated import adds nothing twice');
    const joeAgain = fakePage('https://example.com');
    await wallet.login(joeAgain.page, { account: 'Joe' });
    assert.equal(joeAgain.entered[0].password, 'changed password');
    assert.doesNotMatch(await readFile(join(project, '.ptbk', 'wallet', 'records.json'), 'utf8'), /shop\.example|changed password/);
});

test('Wallet staged in an initialization draft: words and an import selection stay in memory until the project folder is final, then one setup saves both', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet staged');
    const proposed = join(root, 'proposed-name');
    const final = join(root, 'edited-name');
    const env = { ...process.env, PTBK_HOME: join(root, 'computer'), PTBK_HOST_UNLOCK: 'insecure-test-file' };
    const at = (path) => ({ root: path, runtime: { root: join(path, '.ptbk'), state: join(path, '.ptbk', 'state') } });
    const wallet = new WalletSubEngine({ project: at(proposed), env, onChange: () => undefined, log: () => undefined, draftLifetimeMs: Number.POSITIVE_INFINITY });
    await wallet.initialize();
    const { words } = await wallet.beginSetup();
    // The owner previews and selects an import while the setup still waits for the project-creation confirmation.
    const preview = await wallet.previewImport({ content: bitwardenExport() });
    assert.ok(preview.candidates.every((candidate) => candidate.state !== 'conflict'), 'a new Wallet has no saved logins to conflict with');
    await assert.rejects(wallet.applyImport({ draft: preview.draft, select: preview.candidates.map((candidate) => candidate.key) }), /Set up the Wallet first/, 'nothing is saved before the setup is confirmed');
    assert.equal(await stat(proposed).then(() => true, () => false), false, 'the draft writes no project folder');
    // The final review renamed the new folder: the staged Wallet follows it, then is created with the same words.
    wallet.relocate(at(final));
    assert.equal((await wallet.confirmSetup()).applied, true);
    const imported = await wallet.applyImport({ draft: preview.draft, select: preview.candidates.map((candidate) => candidate.key) });
    assert.equal(imported.imported, 4);
    assert.equal(await stat(proposed).then(() => true, () => false), false);
    assert.throws(() => wallet.relocate(at(proposed)), /not set up yet/, 'a created Wallet never moves');
    const metadata = JSON.parse(await readFile(join(final, '.ptbk', 'encryption', 'project.json'), 'utf8'));
    assert.ok(verifyRoot(deriveProjectRoot(words, Buffer.from(metadata.salt, 'base64')), Buffer.from(metadata.salt, 'base64'), metadata.verifier), 'the words shown in the draft open the created Wallet');
    const reopened = walletAt(final, join(root, 'computer')).wallet;
    await reopened.initialize();
    assert.equal(reopened.view().records.length, 4);
});

test('Wallet Test in an initialization draft: a selected login is tested with the same verifier before anything is written, and each honest result reaches its saved login', async (t) => {
    const keepAlive = setInterval(() => undefined, 1_000);
    t.after(() => clearInterval(keepAlive));
    const root = await temporaryDirectory(t, 'ptbk wallet staged test');
    const proposed = join(root, 'proposed-name');
    const final = join(root, 'edited-name');
    const env = { ...process.env, PTBK_HOME: join(root, 'computer'), PTBK_HOST_UNLOCK: 'insecure-test-file' };
    const at = (path) => ({ root: path, runtime: { root: join(path, '.ptbk'), state: join(path, '.ptbk', 'state') } });
    const entered = [];
    const codes = [];
    const loginContext = async (origin) => {
        if (origin === 'https://app.example.org') throw new Error('the browser did not start');
        let step = 'password';
        return {
            page: {
                browser: 'temporary',
                inspect: async () => ({ origin, form: step }),
                signIn: async (credentials) => {
                    entered.push(credentials);
                    if (credentials.username === 'joe@example.com') return { result: 'rejected' };
                    if (credentials.password === 'same password') return (step = 'code'), { result: 'challenge', note: 'the site asks for a one-time code' };
                    return { result: 'signed-in' };
                },
                enterCode: async (_origin, code) => (codes.push(code), (step = 'none'), { result: 'signed-in' }),
            },
            dispose: async () => undefined,
        };
    };
    const wallet = new WalletSubEngine({ project: at(proposed), env, onChange: () => undefined, log: () => undefined, draftLifetimeMs: Number.POSITIVE_INFINITY, loginContext });
    await wallet.initialize();
    await wallet.beginSetup();
    const preview = await wallet.previewImport({ content: bitwardenExport() });
    const key = (origin, account) => preview.candidates.find((candidate) => candidate.origin === origin && candidate.account.startsWith(account)).key;
    const shop = key('https://shop.example.com', 'ja');
    const app = key('https://app.example.org', 'ja');
    const same = key('https://example.com', 'ja');
    const other = key('https://example.com', 'jo');
    assert.equal(wallet.importedLoginTest(shop), undefined);
    await assert.rejects(wallet.testImportedLogin({ draft: 'stale', key: shop }), /no longer current/);

    assert.equal((await wallet.testImportedLogin({ draft: preview.draft, key: shop })).state, 'verified');
    assert.equal(entered.at(-1).password, 'shop secret 1');
    assert.equal((await wallet.testImportedLogin({ draft: preview.draft, key: other })).state, 'rejected');
    const unavailable = await wallet.testImportedLogin({ draft: preview.draft, key: app });
    assert.equal(unavailable.state, 'incomplete');
    assert.match(unavailable.reason, /could not be opened/);

    // A missing factor is answered like a saved login's test, and cancelling keeps the login unverified.
    const running = wallet.testImportedLogin({ draft: preview.draft, key: same });
    await waitFor(() => wallet.importedLoginTest(same)?.testAwaits === 'code', { timeoutMs: 5_000, message: 'the code step' });
    wallet.supplyTestCode({ id: wallet.importedLoginTest(same).id, code: '271828' });
    assert.equal((await running).state, 'verified');
    assert.deepEqual(codes, ['271828']);
    assert.equal(wallet.importedLoginTest(same), undefined);
    assert.equal(await stat(proposed).then(() => true, () => false), false, 'testing in the draft writes no project folder');

    wallet.relocate(at(final));
    assert.equal((await wallet.confirmSetup()).applied, true);
    assert.equal((await wallet.applyImport({ draft: preview.draft, select: [shop, app, same, other] })).imported, 4);
    const states = (engine) => Object.fromEntries(engine.view().records.map((record) => [`${record.origin} ${record.account}`, record.verification?.state]));
    const expected = { 'https://shop.example.com Shop': 'verified', 'https://app.example.org Shop': 'incomplete', 'https://example.com Existing same': 'verified', 'https://example.com Existing other': 'rejected' };
    assert.deepEqual(states(wallet), expected);
    const reopened = walletAt(final, join(root, 'computer')).wallet;
    await reopened.initialize();
    assert.deepEqual(states(reopened), expected, 'the results survive a restart');
    for (const file of await filesBelow(final)) for (const secret of ['271828', 'shop secret 1', 'same password']) assert.ok(!file.content.includes(secret), `${file.path} keeps no secret`);
});

test('Wallet Test in an initialization draft in the real browser: a temporary browser outside the project checks staged logins and is discarded', { skip: await realBrowserSkip(), timeout: 180_000 }, async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet staged browser');
    // This file runs in its own test process. Keep its temporary profiles separate from other concurrently running
    // fixtures, so their live profiles are never mistaken for a leak from this test.
    const temporaryEnvironment = Object.fromEntries(['TMPDIR', 'TMP', 'TEMP'].map((key) => [key, process.env[key]]));
    for (const key of Object.keys(temporaryEnvironment)) process.env[key] = root;
    t.after(() => {
        for (const [key, value] of Object.entries(temporaryEnvironment)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    const proposed = join(root, 'proposed-name');
    const browser = await findBrowserExecutable({ variant: 'CHROME' });
    const env = { ...process.env, PTBK_HOME: join(root, 'computer'), PTBK_HOST_UNLOCK: 'insecure-test-file', CHROME_PATH: browser };
    const server = loginSite('staged password 3');
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
        server.closeAllConnections();
        server.close();
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const temporaryProfiles = async () => (await readdir(tmpdir())).filter((name) => name.startsWith('ptbk-login-test-'));
    const before = await temporaryProfiles();
    const wallet = new WalletSubEngine({ project: { root: proposed, runtime: { root: join(proposed, '.ptbk'), state: join(proposed, '.ptbk', 'state') } }, env, onChange: () => undefined, log: () => undefined, draftLifetimeMs: Number.POSITIVE_INFINITY, loginContext: async (site) => await temporaryLoginContext(site, { isHeadless: true, env }) });
    await wallet.initialize();
    await wallet.beginSetup();
    const login = (id, username, password) => ({ id, type: 1, name: id, login: { username, password, totp: null, uris: [{ uri: `${origin}/`, match: null }] } });
    const preview = await wallet.previewImport({ content: JSON.stringify({ encrypted: false, folders: [], items: [login('right', 'fixture-user', 'staged password 3'), login('wrong', 'joe', 'wrong password 9')] }) });
    const key = (label) => preview.candidates.find((candidate) => candidate.label === label).key;
    const right = await wallet.testImportedLogin({ draft: preview.draft, key: key('right') });
    assert.equal(right.state, 'verified', right.reason);
    const wrong = await wallet.testImportedLogin({ draft: preview.draft, key: key('wrong') });
    assert.equal(wrong.state, 'rejected', wrong.reason);
    assert.ok(!wrong.reason.includes('wrong password 9'));
    assert.deepEqual((await temporaryProfiles()).filter((name) => !before.includes(name)), [], 'the temporary profile is gone');
    assert.equal(await stat(proposed).then(() => true, () => false), false, 'nothing is written into the target folder');
});

test('Wallet recovery: new words re-encrypt everything with a working key; an interrupted switch completes; old words stop working', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet rotation');
    const home = join(root, 'computer');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    const { wallet } = walletAt(project, home);
    await wallet.initialize();
    const { words: oldWords } = await wallet.beginSetup();
    await wallet.confirmSetup();
    await wallet.save({ origin: 'https://example.com', username: 'jane@example.com', password: 'kept password' });
    const preview = await wallet.previewImport({ content: bitwardenExport() });
    await wallet.applyImport({ draft: preview.draft, select: preview.candidates.filter((candidate) => candidate.origin === 'https://shop.example.com').map((candidate) => candidate.key) });
    const before = join(root, 'before');
    await cp(project, before, { recursive: true });
    // Prepared files without a journal (interrupted before the switch) are discarded: the old generation stays.
    const early = join(root, 'early');
    await cp(before, early, { recursive: true });
    await writeFile(join(early, '.ptbk', 'wallet', 'records.next.json'), '{"partial":');
    const kept = walletAt(early, home);
    await kept.wallet.initialize();
    assert.equal(kept.wallet.view().state, 'ready');
    assert.equal(kept.wallet.view().records.length, 2);
    await assert.rejects(stat(join(early, '.ptbk', 'wallet', 'records.next.json')));
    // The old words are forgotten: this computer's working key is enough.
    assert.deepEqual(wallet.view().management, { canImport: true, canRotate: true, canReset: false });
    const { words: newWords } = await wallet.beginRotation();
    assert.notDeepEqual(newWords, oldWords);
    assert.equal(wallet.cancelRotation().applied, true, 'declining keeps the current words');
    const { words } = await wallet.beginRotation();
    const rotated = await wallet.confirmRotation();
    assert.ok(rotated.applied, rotated.outcome);
    assert.equal(wallet.view().records.length, 2, 'every record is preserved');
    const rebooted = walletAt(project, home);
    await rebooted.wallet.initialize();
    assert.equal(rebooted.wallet.view().state, 'ready', 'this computer still unlocks it after a restart');
    const shop = fakePage('https://shop.example.com');
    assert.equal((await rebooted.wallet.login(shop.page, {})).status, 'signed-in');
    assert.equal(shop.entered[0].password, 'shop secret 1');
    // Another computer: the old words no longer open it, the new ones do.
    const copy = join(root, 'copy');
    await cp(project, copy, { recursive: true });
    const other = walletAt(copy, join(root, 'computer two'));
    await other.wallet.initialize();
    await assert.rejects(other.wallet.restore(oldWords.join(' ')), /do not belong/);
    assert.ok((await other.wallet.restore(words.join(' '))).applied);
    assert.equal(other.wallet.view().records.length, 2);
    // An interruption after the next generation was prepared and journaled completes on the next start.
    const interrupted = join(root, 'interrupted');
    await cp(before, interrupted, { recursive: true });
    for (const [directory, name] of [['wallet', 'records'], ['encryption', 'hosts'], ['encryption', 'project']]) await cp(join(project, '.ptbk', directory, `${name}.json`), join(interrupted, '.ptbk', directory, `${name}.next.json`));
    await writeFile(join(interrupted, '.ptbk', 'encryption', 'generation.json'), JSON.stringify({ at: new Date().toISOString() }));
    const resumed = walletAt(interrupted, home);
    await resumed.wallet.initialize();
    assert.equal(resumed.wallet.view().state, 'ready');
    assert.equal(resumed.wallet.view().records.length, 2, 'one coherent new generation');
    await assert.rejects(stat(join(interrupted, '.ptbk', 'encryption', 'generation.json')));
});

test('Wallet reset after total key loss: strongly confirmed, declinable, empty and protected', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet reset');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    const first = walletAt(project, join(root, 'computer'));
    await first.wallet.initialize();
    await first.wallet.beginSetup();
    await first.wallet.confirmSetup();
    await first.wallet.save({ origin: 'https://example.com', username: 'jane@example.com', password: 'lost password', label: 'Lost login' });
    // Another computer without the words: nothing can unlock it.
    const { wallet } = walletAt(project, join(root, 'computer two'));
    await wallet.initialize();
    assert.equal(wallet.view().state, 'locked');
    const { resetWarning, ...management } = wallet.view().management;
    assert.deepEqual(management, { canImport: false, canRotate: false, canReset: true });
    assert.match(resetWarning, /services and accounts, labels, usernames, passwords, additional login fields and any retained legacy TOTP data/, 'every client shows the engine\'s one all-data-loss warning');
    await assert.rejects(wallet.beginRotation(), /locked|unlock/);
    const waiting = await wallet.login(fakePage('https://example.com').page, {});
    assert.equal(waiting.problem, 'locked');
    const files = [join(project, '.ptbk', 'wallet', 'records.json'), join(project, '.ptbk', 'encryption', 'project.json')];
    const original = await Promise.all(files.map(digest));
    await assert.rejects(wallet.beginReset({ confirm: 'yes' }), /Type RESET to confirm\. Resetting discards ALL old Wallet data/);
    const declined = await wallet.beginReset({ confirm: 'RESET' });
    assert.equal(declined.words.length, 12);
    assert.match(declined.warning, /usernames, passwords, additional login fields and any retained legacy TOTP data/);
    wallet.cancelSetup();
    assert.deepEqual(await Promise.all(files.map(digest)), original, 'declining preserves the original ciphertext');
    assert.equal(wallet.view().state, 'locked');
    const { words } = await wallet.beginReset({ confirm: 'RESET' });
    const reset = await wallet.confirmSetup();
    assert.ok(reset.applied, reset.outcome);
    assert.equal(wallet.view().state, 'ready');
    assert.deepEqual(wallet.view().records, [], 'a new empty Wallet');
    assert.equal(wallet.action(waiting.action).state, 'pending');
    assert.match(wallet.view().pending[0].reason, /was reset and has none/, 'requests now wait for a login to be added');
    const reopened = walletAt(project, join(root, 'computer two'));
    await reopened.wallet.initialize();
    assert.equal(reopened.wallet.view().state, 'ready', 'the new Wallet unlocks automatically here');
    const elsewhere = join(root, 'elsewhere');
    await cp(project, elsewhere, { recursive: true });
    const third = walletAt(elsewhere, join(root, 'computer three'));
    await third.wallet.initialize();
    assert.ok((await third.wallet.restore(words.join(' '))).applied, 'the new words open the new Wallet');
});

test('Wallet offers the site’s existing identity provider before asking for or submitting a site password', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet provider');
    const { wallet } = walletAt(root, join(root, 'home'));
    const origin = 'https://studio.example';
    const account = 'owner@example.test';
    const { page, entered } = fakePage(origin, 'rejected');
    page.inspect = async () => ({ origin, form: 'password', providers: ['Google', 'Apple'] });
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    await wallet.save({ origin, username: account, password: 'unused fixture' });
    const expected = { status: 'provider-available', origin, providers: ['Google', 'Apple'], account };
    assert.deepEqual(await wallet.login(page, { account }), expected);
    assert.equal(wallet.view().pending.length, 0);
    assert.equal(entered.length, 0);
    page.inspect = async () => ({ origin, form: 'none', providers: ['Google', 'Apple'] });
    assert.deepEqual(await wallet.login(page, { account }), expected);
    const first = await wallet.login(page, { account, method: 'manual' });
    const again = await wallet.login(page, { account, method: 'manual' });
    assert.equal(first.status, 'waiting');
    assert.equal(again.action, first.action);
    assert.equal(entered.length, 0);
});

test('Wallet route probes do not mutate owner requests or keep retrying refused credentials', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk wallet route probe');
    const { wallet } = walletAt(root, join(root, 'home'));
    const { page, entered } = fakePage('https://provider.example', 'rejected');
    await wallet.initialize();
    assert.equal((await wallet.login(page, { attemptOnly: true })).status, 'deferred');
    assert.equal((await wallet.login(page, { attemptOnly: true, method: 'manual' })).status, 'deferred');
    await wallet.beginSetup();
    await wallet.confirmSetup();
    await wallet.save({ origin: 'https://provider.example', username: 'owner@example.test', password: 'provider fixture only' });
    const first = await wallet.login(page, { attemptOnly: true });
    assert.equal(first.status, 'deferred');
    assert.equal(first.problem, 'rejected');
    assert.equal((await wallet.login(page, { attemptOnly: true })).status, 'deferred');
    assert.equal(entered.length, 1, 'a refusal is not another password attempt');
    assert.deepEqual(wallet.view().pending, []);
    const second = await wallet.login(page, { method: 'password', attemptOnly: false });
    assert.equal(second.status, 'waiting');
    assert.equal(second.problem, 'rejected');
    assert.equal(entered.length, 1, 'a protected fallback also does not repeat the refused login');
});

test('Wallet provider routes in the real browser: try another provider after a quiet failure and verify the original account', { skip: await realBrowserSkip(), timeout: 90_000 }, async (t) => {
    const teardown = [];
    const root = await temporaryDirectory(t, 'ptbk wallet provider browser', teardown);
    const project = { root, runtime: { root: join(root, '.ptbk'), state: join(root, '.ptbk', 'state'), temporary: join(root, '.ptbk', 'tmp'), browserProfile: join(root, '.ptbk', 'browser', 'profile') } };
    await mkdir(project.runtime.temporary, { recursive: true });
    const env = { ...process.env, PTBK_HOME: join(root, 'home'), PTBK_HOST_UNLOCK: 'insecure-test-file' };
    const account = 'owner@example.test';
    const password = 'provider password fixture';
    const form = '<form method="post"><label>Email <input name="email" type="email" required></label><label>Password <input name="password" type="password" required></label><button>Sign in</button></form>';
    /** Opens a local page fixture on its own origin. */
    const startSite = async (handler) => {
        const server = createServer((request, response) => {
            response.setHeader('content-type', 'text/html');
            handler(request, response);
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        teardown.push(async () => { server.closeAllConnections(); server.close(); });
        return `http://127.0.0.1:${server.address().port}`;
    };
    const gitHub = await startSite((_request, response) => response.end(form));
    const google = await startSite((request, response) => {
        if (request.url === '/existing-session') return response.end(`<a href="${relyingParty}/callback">Continue as ${account}</a>`);
        if (request.method !== 'POST') return response.end(form);
        let body = '';
        request.on('data', (chunk) => (body += chunk));
        request.on('end', () => {
            const fields = new URLSearchParams(body);
            if (fields.get('email') !== account || fields.get('password') !== password) return response.end(form);
            response.writeHead(303, { location: `${relyingParty}/callback` });
            response.end();
        });
    });
    const relyingParty = await startSite((request, response) => {
        if (request.url === '/callback') return response.end(`<h1>Authorized dashboard</h1><p>Account: ${account}</p>`);
        response.end(`<h1>Sign in</h1><a href="${gitHub}/login">Continue with GitHub</a> <a href="${google}${request.url === '/ambient' ? '/existing-session' : '/login'}">Continue with Google</a>`);
    });
    const settings = { tools: [{ type: 'BROWSER', variant: 'CHROME', name: 'project-browser', isEnabled: true, profile: { source: 'PROJECT' }, isHeadless: true }], overriddenTools: new Set() };
    const fleet = new BrowserFleet(project, () => settings, env);
    teardown.unshift(async () => await fleet.close());
    const wallet = new WalletSubEngine({ project, env, onChange: () => undefined, log: () => undefined });
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    const waits = [];
    const tools = Object.fromEntries(browserTools(fleet.scope('provider sign-in'), undefined, 'Tester', assert.fail, () => [], { login: (page, request) => wallet.login(page, request), onWait: (action) => waits.push(action) }).map((tool) => [tool.name, tool]));
    const call = (name, input = {}) => checkedBrowserTool(tools, fleet, name, input);
    /** Clicks a visible link by its ref from the live browser response. */
    const click = async ({ text }, label) => {
        const line = text.split('\n').find((entry) => entry.includes(label) && /\[\d+\]/.test(entry));
        assert.ok(line, text);
        return await call('browser_click', { ref: Number(/\[(\d+)\]/.exec(line)[1]) });
    };

    const original = await call('browser_open', { url: relyingParty });
    assert.match((await call('wallet_login', { account })).text, /offers sign-in through GitHub, Google/);
    await click(original, 'Continue with GitHub');
    const missed = await call('wallet_login', { account });
    assert.match(missed.text, /No owner request was created/);
    const back = await call('browser_navigate', { action: 'back' });
    await click(back, 'Continue with Google');
    await wallet.save({ origin: google, username: account, password });
    const loggedIn = await call('wallet_login', { account, attemptOnly: true });
    assert.match(loggedIn.text, /Authorized dashboard/);
    assert.match(loggedIn.text, /owner@example\.test/);
    assert.ok(!loggedIn.text.includes(password));
    assert.equal(wallet.accounts(relyingParty).accounts.length, 0);
    assert.deepEqual(waits, []);

    // The existing provider session needs neither a provider Wallet login nor a target Wallet login.
    const ambient = await call('browser_open', { url: `${relyingParty}/ambient` });
    const chooser = await click(ambient, 'Continue with Google');
    const finished = await click(chooser, `Continue as ${account}`);
    assert.match(finished.text, /Authorized dashboard/);
    assert.deepEqual(wallet.view().pending, []);
});

test('Wallet email-code success returns no automatic page snapshot to the task agent', async () => {
    const page = fakePage('https://service.example').page;
    const fleet = { acquire: async () => ({ walletPage: () => page, read: () => assert.fail('No page snapshot after a protected email code') }) };
    const tools = browserTools(fleet, undefined, 'Tester', assert.fail, () => [], {
        login: async (_page, request) => {
            assert.equal(request.attemptOnly, true);
            return { status: 'code-entered', origin: 'https://service.example', source: 'email' };
        },
        onWait: assert.fail,
    });
    const result = await tools.find((tool) => tool.name === 'wallet_login').handler({});
    assert.match(result.text, /used a matching email code/);
    assert.equal(result.isError, false);
});

test('project manual browser only lists and fills a chosen exact-origin Wallet account', async (t) => {
    const root = await temporaryDirectory(t, 'ptbk manual-browser wallet');
    const { wallet } = walletAt(root, join(root, 'home'));
    const origin = 'https://service.example';
    assert.deepEqual(wallet.manualAccounts(origin), []);
    await wallet.initialize();
    await wallet.beginSetup();
    await wallet.confirmSetup();
    await wallet.save({ origin, username: 'owner@example.test', password: 'fixture-password' });
    await wallet.save({ origin: 'https://other.example', username: 'other@example.test', password: 'other-fixture' });
    const accounts = wallet.manualAccounts(origin);
    assert.equal(accounts.length, 1);
    assert.deepEqual(Object.keys(accounts[0]).sort(), ['account', 'id']);
    assert.equal(accounts[0].account, 'owner@example.test');
    assert.deepEqual(wallet.manualAccounts('https://sub.service.example'), []);
    const seen = [];
    const fill = async (username, password) => { seen.push({username, password}); return true; };
    assert.equal(await wallet.fillManualAccount('https://other.example', accounts[0].id, fill), false);
    assert.equal(await wallet.fillManualAccount(origin, 'missing-record', fill), false);
    assert.deepEqual(seen, []);
    assert.equal(await wallet.fillManualAccount(origin, accounts[0].id, fill), true);
    assert.deepEqual(seen, [{username: 'owner@example.test', password: 'fixture-password'}]);
});
