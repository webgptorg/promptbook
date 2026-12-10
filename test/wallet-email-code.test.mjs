import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { gmailLoginSearch, gmailMailboxScript, gmailResultsScript, gmailThreadScript, loginSenderDomain, selectLoginEmailCode } from '../dist/browser/email-code.js';
import { findBrowserExecutable } from '../dist/browser/browser.js';
import { BrowserFleet } from '../dist/browser/fleet.js';
import { WalletSubEngine } from '../dist/wallet/wallet.js';
import { temporaryDirectory } from './helpers.mjs';

const ORIGIN = 'https://www.example.org';
const ACCOUNT = 'jane@example.com';

/** Use the same explicit browser-test opt-in as the other Wallet browser fixtures. */
async function browserSkip() {
    if (process.env.PTBK_TEST_BROWSER === '0') return 'PTBK_TEST_BROWSER=0';
    if (process.env.CI && process.env.PTBK_TEST_BROWSER !== '1') return 'runs on CI only with PTBK_TEST_BROWSER=1';
    return (await findBrowserExecutable({ variant: 'CHROME' })) ? false : 'no Chrome-compatible browser is installed';
}

/** Makes an initialized Wallet in a private test directory. */
async function walletFor(t) {
    const root = await temporaryDirectory(t, 'ptbk email code');
    const runtime = join(root, '.ptbk');
    const logs = [];
    const wallet = new WalletSubEngine({ project: { root, runtime: { root: runtime, state: join(runtime, 'state') } }, env: { ...process.env, PTBK_HOME: join(root, 'computer'), PTBK_HOST_UNLOCK: 'insecure-test-file' }, onChange: () => undefined, log: (text) => logs.push(text) });
    await wallet.initialize();
    return { wallet, logs };
}

test('Gmail OTP requires the right sender, recipient and fresh, unique login message', () => {
    const now = 1_798_000_070_000;
    const notBefore = now - 60_000;
    const message = { sender: 'security@example.org', recipients: [ACCOUNT], receivedAt: now - 10_000, subject: 'Your sign-in code', text: 'Your sign-in code is 482913.' };
    const select = (...messages) => selectLoginEmailCode(messages, loginSenderDomain(ORIGIN), ACCOUNT, notBefore, now);
    assert.equal(loginSenderDomain('https://accounts.google.com'), 'google.com');
    assert.equal(loginSenderDomain('https://accounts.google.com.evil.example'), 'accounts.google.com.evil.example');
    assert.match(gmailLoginSearch('example.org', ACCOUNT, notBefore), /from:\(@example.org\) to:"jane@example.com" after:1798000010/);
    assert.equal(select(message), '482913');
    assert.equal(select({ ...message, text: '482913 is your sign-in code.' }), '482913');
    assert.equal(select({ ...message, subject: 'Ověřovací kód', text: 'Ověřovací kód je 482913.' }), '482913');
    for (const candidate of [
        { sender: 'security@example.org.evil.example' }, { recipients: ['jane+different@example.com'] },
        { receivedAt: notBefore - 1 }, { receivedAt: now + 60_000 }, { subject: 'Fwd: Your sign-in code' },
        { subject: 'Password reset verification code' }, { subject: 'Invoice', text: 'Reference 482913.' },
        { text: 'Verification code 482913 or login code 120303' },
    ]) assert.equal(select({ ...message, ...candidate }), undefined, JSON.stringify(candidate));
    assert.equal(select(message, { ...message, text: 'Sign-in code 120303' }), undefined);
    assert.equal(select(message, message), undefined, 'two messages never become one by having identical contents');
});

test('Gmail selectors refuse another signed-in account, lookalike origin and unrelated mailbox view', () => {
    const location = { origin: 'https://mail.google.com', pathname: '/mail/u/2/', hash: '#search/example+query' };
    let activeAccount = ACCOUNT;
    let clicked = 0;
    const document = { querySelectorAll: (selector) => selector.includes('SignOutOptions') ? [{ getAttribute: () => `Google Account: Jane (${activeAccount})` }] : [{ getClientRects: () => [1], click: () => clicked++ }] };
    const read = (script) => runInNewContext(script, { document, location });
    assert.equal(read(gmailMailboxScript(ACCOUNT)), '/mail/u/2/');
    assert.equal(read(gmailResultsScript(ACCOUNT, '#search/example%20query', 0)), 1);
    activeAccount = 'someone@example.com';
    assert.equal(read(gmailMailboxScript(ACCOUNT)), null);
    assert.equal(read(gmailResultsScript(ACCOUNT, '#search/example%20query', 0)), -1);
    assert.equal(read(gmailThreadScript(ACCOUNT, '#search/example%20query', Date.now())), null);
    activeAccount = ACCOUNT;
    location.hash = '#inbox';
    assert.equal(read(gmailResultsScript(ACCOUNT, '#search/example%20query', 0)), -1);
    assert.equal(clicked, 1);
    location.origin = 'https://mail.google.com.evil.example';
    assert.equal(read(gmailMailboxScript(ACCOUNT)), null);
});

test('Gmail thread evidence includes only the signed-in search message, not quoted codes', () => {
    const now = 1_798_000_070_000;
    const search = '#search/from-example';
    const location = { origin: 'https://mail.google.com', pathname: '/mail/u/2/', hash: `${search}/thread-id` };
    const sender = { getAttribute: () => 'security@example.org' };
    const date = { getAttribute: () => new Date(now - 5_000).toISOString() };
    const wrapper = { querySelector: (selector) => selector.includes('.gD') ? sender : date, querySelectorAll: () => [{ getAttribute: () => ACCOUNT }] };
    const unquoted = { textContent: 'Your verification code is 482913. Your verification code is 120303.', querySelectorAll: (selector) => selector.includes('blockquote') ? [{ remove: () => (unquoted.textContent = 'Your verification code is 482913.') }] : [] };
    const message = { getClientRects: () => [1], closest: () => wrapper, cloneNode: () => unquoted };
    const document = { querySelector: () => ({ innerText: 'Your verification code' }), querySelectorAll: (selector) => selector.includes('SignOutOptions') ? [{ getAttribute: () => `Google Account: Jane (${ACCOUNT})` }] : [message] };
    const evidence = runInNewContext(gmailThreadScript(ACCOUNT, search, now - 60_000), { document, location });
    assert.equal(evidence.length, 1);
    assert.equal(selectLoginEmailCode(evidence, 'example.org', ACCOUNT, now - 60_000, now), '482913');
    assert.doesNotMatch(evidence[0].text, /120303/);
});

test('ordinary Wallet login checks one fresh explicit email challenge before ever asking the owner', async (t) => {
    const { wallet, logs } = await walletFor(t);
    const challenge = { key: 'same login document and form', openedAt: Date.now(), recipient: ACCOUNT };
    const entered = [];
    let lookups = 0;
    let activeSignal;
    const page = {
        target: 'target-one', browser: 'work-profile',
        inspect: async () => ({ origin: ORIGIN, form: 'code', emailChallenge: challenge }),
        signIn: assert.fail,
        findEmailCode: async (request) => {
            lookups++;
            activeSignal = request.signal;
            assert.equal(request.origin, ORIGIN);
            assert.equal(request.recipient, ACCOUNT);
            assert.equal(request.signal.aborted, false);
            return '482913';
        },
        enterCode: async (origin, code, expected) => {
            entered.push({ origin, code, expected });
            return { result: 'signed-in', note: `The page echoes ${code}` };
        },
    };
    const result = await wallet.login(page, { task: 'Read my account' });
    assert.deepEqual(result, { status: 'code-entered', origin: ORIGIN, source: 'email' });
    assert.deepEqual(entered, [{ origin: ORIGIN, code: '482913', expected: challenge }]);
    assert.equal((await wallet.login(page, {})).status, 'code-needed');
    assert.equal(lookups, 1, 'never retry the same automatic challenge');
    assert.equal(activeSignal.aborted, true);
    assert.deepEqual(wallet.view().pending, []);
    assert.ok(!JSON.stringify({ view: wallet.view(), logs }).includes('482913'));
});

test('a known saved email can resolve a masked challenge, but only on the exact browser target and origin', async (t) => {
    const { wallet } = await walletFor(t);
    await wallet.beginSetup();
    await wallet.confirmSetup();
    await wallet.save({ origin: ORIGIN, username: ACCOUNT, label: 'Jane from accounts', password: 'local password fixture' });
    let form = 'password';
    const challenge = { key: 'same challenge', openedAt: Date.now(), recipient: 'j***@example.com' };
    let lookups = 0;
    const page = {
        target: 'tab-from-password', browser: 'work-profile',
        inspect: async () => form === 'password' ? { origin: ORIGIN, form } : { origin: ORIGIN, form, emailChallenge: challenge },
        signIn: async () => ((form = 'code'), { result: 'challenge' }),
        findEmailCode: async ({ recipient }) => { lookups++; assert.equal(recipient, ACCOUNT); return '791245'; },
        enterCode: async (_origin, code) => { assert.equal(code, '791245'); return { result: 'signed-in' }; },
    };
    assert.equal((await wallet.login(page, {})).status, 'challenge');
    assert.equal((await wallet.login({ ...page, target: 'unrelated-tab' }, {})).status, 'code-needed');
    assert.equal(lookups, 0);
    assert.equal((await wallet.login(page, {})).source, 'email');
    assert.equal(lookups, 1);
});

test('Wallet asks for protected input only on request and never submits a code on a changed challenge', async (t) => {
    const { wallet } = await walletFor(t);
    const challenge = { key: 'initial document', openedAt: Date.now(), recipient: ACCOUNT };
    let current = challenge;
    let searches = 0;
    const page = {
        target: 'tab', browser: 'work-profile',
        inspect: async () => ({ origin: ORIGIN, form: 'code', emailChallenge: current }),
        signIn: assert.fail,
        findEmailCode: async () => { searches++; return undefined; },
        enterCode: assert.fail,
    };
    assert.equal((await wallet.login(page, { account: 'different@example.com' })).status, 'code-needed');
    current = { ...challenge, recipient: 'j***@example.com' };
    assert.equal((await wallet.login(page, {})).status, 'code-needed');
    current = { ...challenge, openedAt: Date.now() - 3 * 60_000 };
    assert.equal((await wallet.login(page, {})).status, 'code-needed');
    assert.equal(searches, 0);
    current = challenge;
    assert.equal((await wallet.login(page, {})).status, 'code-needed');
    const handoff = await wallet.login(page, { requestCode: true, task: 'Beneficiary' });
    assert.equal(handoff.status, 'waiting');
    assert.equal(handoff.problem, 'code');
    assert.equal((await wallet.login(page, { requestCode: true, task: 'Beneficiary' })).action, handoff.action);
    assert.equal(searches, 1);

    current = { ...challenge, key: 'new document' };
    const moved = await wallet.login({ ...page, findEmailCode: async () => { current = { ...challenge, key: 'another document' }; return '482913'; } }, {});
    assert.equal(moved.status, 'failed');
    assert.match(moved.reason, /challenge changed/);
    assert.ok(!moved.reason.includes('482913'));
});

test('a refused email code is never replayed and does not create an immediate owner request', async (t) => {
    const { wallet } = await walletFor(t);
    const challenge = { key: 'valid code form', openedAt: Date.now(), recipient: ACCOUNT };
    let submissions = 0;
    const page = {
        target: 'tab', browser: 'work-profile',
        inspect: async () => ({ origin: ORIGIN, form: 'code', emailChallenge: challenge }),
        signIn: assert.fail,
        findEmailCode: async () => '482913',
        enterCode: async () => { submissions++; return { result: 'rejected' }; },
    };
    assert.equal((await wallet.login(page, {})).status, 'code-needed');
    assert.equal((await wallet.login(page, {})).status, 'code-needed');
    assert.deepEqual(wallet.view().pending, []);
    assert.equal(submissions, 1);
    assert.equal((await wallet.login(page, { requestCode: true })).status, 'waiting');
    assert.equal(submissions, 1);
});

test('browser inserts email OTP only in its exact same-origin POST challenge', { skip: await browserSkip(), timeout: 60_000 }, async (t) => {
    const teardown = [];
    const root = await temporaryDirectory(t, 'ptbk email OTP browser', teardown);
    const runtime = join(root, '.ptbk');
    const project = { root, runtime: { root: runtime, temporary: join(runtime, 'tmp'), browserProfile: join(runtime, 'browser', 'profile') } };
    const settings = { tools: [{ type: 'BROWSER', variant: 'CHROME', name: 'work', isEnabled: true, profile: { source: 'PROJECT' }, isHeadless: true }], overriddenTools: new Set() };
    const fleet = new BrowserFleet(project, () => settings, { ...process.env, PTBK_HOME: join(root, 'computer') });
    const submitted = [];
    const server = createServer((request, response) => {
        response.setHeader('content-type', 'text/html');
        const path = new URL(request.url, 'http://fixture').pathname;
        if (request.method === 'POST' && path === '/verify-blank') return response.end('');
        if (request.method === 'POST' && path === '/verify') {
            let body = '';
            request.on('data', (chunk) => (body += chunk));
            request.on('end', () => {
                submitted.push(new URLSearchParams(body).get('otp'));
                response.end('<!doctype html><title>Results</title><p>Verified access.</p>');
            });
            return;
        }
        const method = path === '/get' ? 'GET' : 'POST';
        const action = path === '/external' ? 'https://other.invalid/verify' : path === '/blank-after' ? '/verify-blank' : '/verify';
        response.end(`<!doctype html><title>Sign-in challenge</title><p>Check your email. We sent a verification code to ${ACCOUNT}.</p><form method="${method}" action="${action}"><input name="otp" autocomplete="one-time-code" required><button>Verify</button></form>`);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    teardown.push(async () => {
        await fleet.close();
        server.closeAllConnections();
        server.close();
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const tab = await fleet.scope('email-code').acquire();
    for (const path of ['/get', '/external']) {
        await tab.open(`${origin}${path}`);
        const challenge = await tab.walletPage().inspect();
        assert.equal(challenge.form, 'code');
        assert.equal(challenge.emailChallenge, undefined, 'cannot use email automatically without a safe form');
    }
    await tab.open(`${origin}/code`);
    const page = tab.walletPage();
    const challenge = (await page.inspect()).emailChallenge;
    assert.equal(challenge.recipient, ACCOUNT);
    await tab.open(`${origin}/changed`);
    assert.equal((await page.enterCode(origin, '482913', challenge)).result, 'no-form');
    assert.deepEqual(submitted, []);
    const currentPage = tab.walletPage();
    const current = (await currentPage.inspect()).emailChallenge;
    assert.equal((await currentPage.enterCode(origin, '482913', current)).result, 'signed-in');
    assert.deepEqual(submitted, ['482913']);
    assert.doesNotMatch(await tab.read(), /482913/);

    await tab.open(`${origin}/blank-after`);
    const blankResultPage = tab.walletPage();
    const blankChallenge = (await blankResultPage.inspect()).emailChallenge;
    assert.ok(blankChallenge);
    assert.equal((await blankResultPage.enterCode(origin, '482913', blankChallenge)).result, 'no-form', 'a blank page is not evidence that the site accepted the code');
});
