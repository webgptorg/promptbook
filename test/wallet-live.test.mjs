import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as httpsServer, request as httpsRequest } from 'node:https';
import { createServer as tcpServer } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { WalletLive } from '../dist/app/web/wallet-live.js';
import { parseWalletLiveBrowserMessage } from '../dist/app/web/wallet-live-browser.js';
import { EngineApi } from '../dist/app/api/engine-api.js';
import { EngineOrigin } from '../dist/app/web/origin.js';
import { createAcmeChallengeCertificate, createLocalCa, issueLocalLeaf } from '../dist/app/web/x509.js';
import { api } from '../dist/vendor/app-platform.js';
import { BrowserFleet } from '../dist/browser/fleet.js';
import { findBrowserExecutable } from '../dist/browser/browser.js';
import { TabControls } from '../dist/browser/tab-control.js';
import { projectAt } from '../dist/project/workspace.js';
import { temporaryDirectory, waitFor } from './helpers.mjs';

const actor = {
    role: 'owner',
    sessionId: 'owner-session',
    permissions: ['wallet.manage', 'browser.watch', 'browser.control'],
    stepUpFresh: true,
};
const target = { kind: 'request', id: 'request-1', step: 0 };

test('Wallet live sessions bind the gateway owner, request and lifetime of the tab', async (t) => {
    let released = 0;
    const tab = {
        id: 'tab-private',
        grant: 'private',
        over: false,
        view: () => ({ browser: 'project' }),
        authorized: (grant) => grant === 'private',
        endUse: async () => {
            released++;
        },
    };
    const origin = 'https://service.test';
    const live = new WalletLive(
        async (site, item) =>
            site === origin && item.step === 0
                ? { kind: 'open', binding: { origin, tab, target: item } }
                : { kind: 'problem', code: 'wallet-request-moved' },
        (site) => site === 'https://engine.test',
    );
    t.after(() => live.close());
    const open = (fields = {}, member = actor) =>
        live.route('openBrowserSignIn', member, {}, { origin, browser: null, wallet: target, ...fields });
    assert.equal((await open({}, { ...actor, stepUpFresh: false })).problem.code, 'step-up-required');
    assert.equal((await open({}, { ...actor, role: 'member' })).problem.code, 'forbidden');
    assert.equal((await open({}, { ...actor, permissions: ['wallet.manage', 'browser.control'] })).problem.code, 'forbidden');
    assert.equal((await open({ origin: 'https://engine.test' })).problem.code, 'browser-origin-refused');
    assert.equal((await open({ wallet: { ...target, step: 1 } })).problem.code, 'wallet-request-moved');
    const session = (await open()).data;
    assert.equal(api.BrowserSession.safeParse(session).success, true);
    assert.equal((await open()).problem.code, 'browser-busy');
    assert.equal(
        (await live.route('getBrowserSession', { ...actor, sessionId: 'different' }, { sessionId: session.id })).problem.code,
        'not-found',
    );
    assert.equal((await live.route('endBrowserSession', actor, { sessionId: session.id })).data.status, 'ended');
    assert.equal((await live.route('handBackBrowserTab', actor, { sessionId: session.id })).problem.code, 'browser-session-ended');
    await live.route('endBrowserSession', actor, { sessionId: session.id });
    assert.equal(released, 1);
});

test('A sign-in stays open while its owner is away in another app, until its ten-minute limit, and says why it ended', async (t) => {
    const endings = [];
    const tab = {
        id: 'tab-private',
        grant: 'private',
        over: false,
        view: () => ({ browser: 'project' }),
        authorized: (grant) => grant === 'private',
        remoteAttached: () => {},
        viewerDetached: () => {},
        endUse: async (reason) => { endings.push(reason); },
    };
    const origin = 'https://service.test';
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const live = new WalletLive(async () => ({ kind: 'open', binding: { origin, tab, target } }), () => false);
    t.after(() => live.close());
    const id = (await live.route('openBrowserSignIn', actor, {}, { origin, browser: null, wallet: target })).data.id;
    const transport = createServer();
    transport.on('upgrade', (request, socket) => live.upgrade(id, request, socket, () => actor));
    transport.listen(0, '127.0.0.1');
    await once(transport, 'listening');
    t.after(() => { transport.closeAllConnections(); transport.close(); });
    const ws = new WebSocket('ws://127.0.0.1:' + transport.address().port, 'ptbk-live');
    t.after(() => ws.close());
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'hello', versions: [2, 1] }));
    await once(ws, 'message');
    const session = async () => (await live.route('getBrowserSession', actor, { sessionId: id })).data;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 1_200));
    t.mock.timers.tick(9 * 60_000);
    await settle();
    assert.equal((await session()).endReason, null, 'nine minutes without any input do not close the sign-in');
    assert.deepEqual(endings, []);
    t.mock.timers.tick(61_000);
    await settle();
    assert.equal((await session()).endReason, 'expired');
    assert.equal(endings.length, 1);
    assert.match(endings[0], /10-minute limit.*still waits/, 'the engine does not claim that the owner ended it');
});

const available =
    process.env.PTBK_TEST_BROWSER !== '0' &&
    (!process.env.CI || process.env.PTBK_TEST_BROWSER === '1') &&
    (await findBrowserExecutable({ variant: 'CHROME' }));

test('Wallet popup wire preserves strict legacy input and accepts only bounded negotiated v2 browser actions', () => {
    const parse = (message, version) => parseWalletLiveBrowserMessage(JSON.stringify(message), version);
    const event = { kind: 'pointer', action: 'move', button: 'none', clicks: 0, x: 10, y: 10 };
    const input = { type: 'input', event };
    const modern = { type: 'input', event: { ...event, buttons: 1 }, frame: 2 };
    const go = { type: 'navigate', action: 'go', url: 'https://service.test/login' };
    assert.deepEqual(parse({ type: 'hello', versions: [2, 1] }, 1), { type: 'hello', versions: [2, 1] });
    assert.deepEqual(parse(input, 1), input);
    assert.deepEqual(parse(modern, 2), modern);
    assert.deepEqual(parse(go, 2), go);
    assert.equal(parse(input, 2), undefined);
    assert.equal(parse(modern, 1), undefined);
    assert.equal(parse(go, 1), undefined);
    assert.equal(parse({ ...modern, event: { ...modern.event, buttons: 8 } }, 2), undefined);
    assert.equal(parse({ ...modern, event: { ...modern.event, data: 'unexpected' } }, 2), undefined);
    assert.equal(parse({ ...modern, frame: 0 }, 2), undefined);
    assert.equal(parse({ ...go, action: 'reload' }, 2), undefined);
    assert.equal(parse({ ...go, url: 'a'.repeat(2049) }, 2), undefined);
    assert.equal(parse({ ...go, url: '🧪'.repeat(1024) }, 2), undefined, 'the existing UTF-8 message limit still applies');
    assert.equal(parse({ type: 'clipboard', action: 'copy' }, 2), undefined);
    const paste = { type: 'clipboard', action: 'paste', id: 1, frame: 2, text: 'Příliš žluťoučký\n😀' };
    assert.deepEqual(parse(paste, 3), paste);
    assert.equal(parse(paste, 2), undefined);
    assert.equal(parse({ ...paste, action: 'copy' }, 3), undefined);
    assert.equal(parse({ ...paste, frame: 0 }, 3), undefined);
    assert.equal(parse({ ...paste, text: '😀'.repeat(4096) }, 3), undefined);
});

for (const channelVersion of [2, 3]) test(`Wallet popup v${channelVersion} maps displayed input and browser history without widening the sign-in scope`, { skip: !available, timeout: 60_000 }, async (t) => {
    const clean = [],
        root = await temporaryDirectory(t, 'wallet-popup-v2', clean);
    const base = join(root, 'project');
    await mkdir(join(base, '.ptbk', 'tmp'), { recursive: true });
    const project = await projectAt(base);
    const tools = [{ type: 'BROWSER', name: 'project-browser', variant: 'CHROME', profile: { source: 'PROJECT' }, isEnabled: true, isHeadless: true }];
    const fleet = new BrowserFleet(project, () => ({ tools, overriddenTools: new Set() }), { ...process.env, PTBK_HOME: join(root, 'home'), CHROME_PATH: available }, () => {}, 'wallet-popup-test');
    clean.push(() => fleet.close());
    await fleet.startEnabled();
    const browser = fleet.instance('project-browser');
    const link = await browser.link();
    await link.send('Security.setIgnoreCertificateErrors', { ignore: true });
    const certificate = await createAcmeChallengeCertificate('localhost', 'fixture');
    const requests = [];
    const site = httpsServer({ key: certificate.keyPem, cert: certificate.certificatePem }, (request, response) => {
        requests.push(request.url);
        response.setHeader('content-type', 'text/html');
        response.end(`<!doctype html><title>Wallet popup fixture</title><style>body{margin:0}input{width:320px;height:110px}</style>
            <input id="field"><textarea id="multiline"></textarea><script>
            window.events = [];
            for (const type of ['mousemove', 'contextmenu', 'dblclick']) {
                document.querySelector('input').addEventListener(type, event => {
                    if (type === 'contextmenu') event.preventDefault();
                    window.events.push([type,event.clientX,event.clientY,event.buttons]);
                });
            }
            </script>`);
    });
    const listen = async (server) => {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        clean.push(async () => { server.closeAllConnections(); server.close(); });
        return server.address().port;
    };
    const origin = 'https://127.0.0.1:' + await listen(site);
    const controls = new TabControls({ onChange: () => {}, log: () => {} });
    let settled = 0;
    const tab = await controls.open({
        browser, url: origin, purpose: 'wallet',
        wallet: {
            request: target.id, origin,
            offer: async () => ({ kind: 'none' }),
            save: async () => '',
            satisfy: async () => { settled++; return { resolved: true, reason: 'signed in' }; },
        },
    });
    tab.claim();
    const live = new WalletLive(async () => ({ kind: 'open', binding: { origin, tab, target } }), () => false);
    clean.push(() => live.close());
    const opened = await live.route('openBrowserSignIn', actor, {}, { origin, browser: null, wallet: target });
    const id = opened.data.id;
    const transport = createServer();
    transport.on('upgrade', (request, socket) => live.upgrade(id, request, socket, () => actor));
    const ws = new WebSocket('ws://127.0.0.1:' + await listen(transport), 'ptbk-live');
    ws.binaryType = 'arraybuffer';
    const send = (message) => ws.send(JSON.stringify(message));
    const controlsSeen = [];
    let frame;
    let viewport;
    ws.addEventListener('message', ({ data }) => {
        if (typeof data === 'string') {
            const message = JSON.parse(data);
            controlsSeen.push(message);
            if (message.type === 'state') viewport = message.viewport;
        } else {
            const decoded = api.decodeLiveMedia(new Uint8Array(data));
            assert.equal(decoded.kind, 'ok');
            frame = { seq: decoded.media.seq, viewport };
            send({ type: 'frame-ack', seq: frame.seq });
        }
    });
    clean.push(async () => ws.close());
    await once(ws, 'open');
    const view = (width, height) => send({ type: 'view', visible: true, width, height });
    const input = (event, seq = frame.seq) => send({ type: 'input', frame: seq, event });
    const mouse = (action, button, clicks, buttons, x = 70, y = 52) => ({ kind: 'pointer', action, x, y, button, clicks, buttons });
    const key = (action, value) => ({ kind: 'key', action, key: value, shift: false });
    const navigate = (action, url) => send({ type: 'navigate', action, ...(url ? { url } : {}) });
    const waited = (condition, message) => waitFor(condition, { timeoutMs: 8_000, message });
    send({ type: 'hello', versions: [channelVersion, 1] });
    view(691, 443);
    await waited(() => frame?.viewport.width === 691 && frame?.viewport.height === 443, 'first v2 frame');
    assert.deepEqual(controlsSeen[0], { type: 'hello', version: channelVersion });
    const original = frame.seq;
    view(403, 317);
    input(mouse('down', 'left', 1, 1), original);
    await waited(() => controlsSeen.some(({ type, reason }) => type === 'input-refused' && reason === 'blocked'), 'resize invalidates stale input immediately');
    await waited(() => frame?.viewport.width === 403 && frame?.viewport.height === 317, 'new CSS geometry after resize');
    input(mouse('move', 'none', 0, 0, 403, 100));
    await waited(() => controlsSeen.some(({ type, reason }) => type === 'input-refused' && reason === 'outside-viewport'), 'CSS bound enforced');
    input(mouse('move', 'none', 0, 0));
    for (const action of ['down', 'up']) input(mouse(action, 'right', 1, action === 'down' ? 2 : 0));
    for (const count of [1, 2]) {
        for (const action of ['down', 'up']) input(mouse(action, 'left', count, action === 'down' ? 1 : 0));
    }
    for (const action of ['down', 'up']) input(key(action, 'č'));
    const inspector = (await link.send('Target.attachToTarget', { targetId: tab.targetId, flatten: true })).sessionId;
    const inspect = async (expression) => (await link.send('Runtime.evaluate', { expression, returnByValue: true }, inspector)).result.value;
    await waited(async () => await inspect('document.querySelector("input").value') === 'č', 'typing reaches focused remote field');
    if (channelVersion === 3) {
        const text = 'Příliš žluťoučký\nDruhý řádek 😀';
        await inspect('document.querySelector("textarea").focus()');
        send({ type: 'clipboard', action: 'paste', id: 1, frame: frame.seq, text });
        await waited(() => controlsSeen.some(m => m.type === 'clipboard-result' && m.id === 1 && m.status === 'ok'), 'paste acknowledged');
        assert.equal(await inspect('document.querySelector("textarea").value'), text);
        await inspect('document.querySelector("textarea").select()');
        send({ type: 'clipboard', action: 'copy', id: 2, frame: frame.seq });
        await waited(() => controlsSeen.some(m => m.type === 'clipboard-result' && m.id === 2 && m.text === text), 'selected Unicode and multiline copy');
        send({ type: 'clipboard', action: 'copy', id: 3, frame: original });
        await waited(() => controlsSeen.some(m => m.type === 'clipboard-result' && m.id === 3 && m.status === 'blocked'), 'stale frame refused');
        await inspect('document.querySelector("textarea").value = "x".repeat(5000); document.querySelector("textarea").select()');
        send({ type: 'clipboard', action: 'copy', id: 4, frame: frame.seq });
        await waited(() => controlsSeen.some(m => m.type === 'clipboard-result' && m.id === 4 && m.status === 'too-large'), 'oversized selection refused without closing');
    }
    const events = await inspect('window.events');
    assert.ok(events.some(([type, x, y]) => type === 'mousemove' && x === 70 && y === 52), JSON.stringify(events));
    assert.ok(events.some(([type]) => type === 'contextmenu'), JSON.stringify(events));
    assert.ok(events.some(([type]) => type === 'dblclick'), JSON.stringify(events));
    navigate('go', 'https://outside.test/login');
    await waited(() => controlsSeen.some(({ type, reason }) => type === 'navigation-refused' && reason === 'origin-not-allowed'), 'outside origin refused');
    navigate('go', 'http://127.0.0.1/private');
    await waited(() => controlsSeen.some(({ type, reason }) => type === 'navigation-refused' && reason === 'invalid-address'), 'non-HTTPS refused');
    navigate('go', origin + '/step-two?private=fixture-only');
    await waited(() => controlsSeen.some(({ type, canGoBack }) => type === 'navigation' && canGoBack), 'allowed path creates history');
    assert.equal(await inspect('location.pathname'), '/step-two');
    assert.ok(!JSON.stringify(controlsSeen).includes('fixture-only'), 'origin-only reporting does not expose path or query');
    navigate('back');
    await waited(() => controlsSeen.some(({ type, canGoForward }) => type === 'navigation' && canGoForward), 'back lets the viewer go forward');
    assert.equal(await inspect('location.pathname'), '/');
    navigate('forward');
    await waited(async () => await inspect('location.pathname') === '/step-two', 'forward reaches permitted page');
    const reloads = () => requests.filter((path) => path.startsWith('/step-two')).length;
    const beforeReload = reloads();
    navigate('reload');
    await waited(() => reloads() > beforeReload, 'reload uses the current permitted document');
    send({ type: 'end' });
    ws.close();
    await waited(() => tab.over, 'closing the viewer ends the reserved tab');
    assert.equal(settled, 0, 'ending the session never satisfies the Wallet request');
});

/**
 * The account chosen at the provider and whether the service shows an address afterwards: an address on the page decides,
 * and on a page without one only the requested account chosen at a known provider completes the request.
 */
for (const { name, chosen = 'owner@example.test', page, isProviderKnown = true, isConfirmed } of [
    { name: 'A remote Wallet viewer completes an independent provider popup on the original project tab', page: 'Contact teamowner@example.test' },
    { name: 'A provider sign-in is confirmed by the account chosen there when the service shows no address', page: 'Welcome back', isConfirmed: true },
    { name: 'Another account chosen at the provider never satisfies the Wallet request', chosen: 'other@example.test', page: 'Welcome back', isConfirmed: false },
    { name: 'An account chosen on an unknown site never satisfies the Wallet request', page: 'Welcome back', isProviderKnown: false, isConfirmed: false },
]) test(
    name,
    { skip: !available, timeout: 90_000 },
    async (t) => {
        const clean = [],
            root = await temporaryDirectory(t, 'wallet-remote-provider', clean);
        const base = join(root, 'project');
        await mkdir(join(base, '.ptbk', 'tmp'), { recursive: true });
        const project = await projectAt(base);
        const tools = [
            { type: 'BROWSER', name: 'project-browser', variant: 'CHROME', profile: { source: 'PROJECT' }, isEnabled: true, isHeadless: true },
        ];
        const fleet = new BrowserFleet(
            project,
            () => ({ tools, overriddenTools: new Set() }),
            { ...process.env, PTBK_HOME: join(root, 'home'), CHROME_PATH: available },
            () => {},
            'wallet-live-test',
        );
        clean.push(() => fleet.close());
        await fleet.startEnabled();
        const browser = fleet.instance('project-browser');
        const link = await browser.link();
        // Disposable test profile and two loopback HTTPS fixtures. No credentials or external accounts.
        await link.send('Security.setIgnoreCertificateErrors', { ignore: true });
        const certificate = await createAcmeChallengeCertificate('localhost', 'fixture');
        const tls = { key: certificate.keyPem, cert: certificate.certificatePem };
        const listen = async (server) => {
            server.listen(0, '127.0.0.1');
            await once(server, 'listening');
            clean.push(async () => {
                server.closeAllConnections();
                server.close();
            });
            return 'https://127.0.0.1:' + server.address().port;
        };
        let relying, provider;
        const trusted = Promise.withResolvers();
        const button = '<style>body{margin:0}button{width:280px;height:100px;font-size:20px}</style>';
        provider = await listen(
            httpsServer(tls, (_req, res) => {
                res.setHeader('Content-Type', 'text/html');
                res.end(
                    button +
                        "<button onclick=\"opener.postMessage('account-selected','" +
                        relying +
                        '\');window.close()">' + chosen + '</button>',
                );
            }),
        );
        relying = await listen(
            httpsServer(tls, (req, res) => {
                res.setHeader('Content-Type', 'text/html');
                if (req.url === '/provider-ready') {
                    void trusted.promise.then(() => res.end('ready'));
                    return;
                }
                if (req.url === '/account') return res.end('<main>Signed in as owner@example.test</main>');
                if (req.url === '/signed-in')
                    return res.end(
                        button + `<button onclick="location.href='/account'">Show account</button><main>${page}</main>`,
                    );
                res.end(
                    button +
                        "<button onclick=\"const chooser=open('about:blank','chooser','width=400,height=400');fetch('/provider-ready').then(()=>chooser.location='" +
                        provider +
                        '\')">Continue with Google</button><script>onmessage=e=>{if(e.origin==="' +
                        provider +
                        '"&&e.data==="account-selected")location.href="/signed-in"}</script>',
                );
            }),
        );
        const controls = new TabControls({ onChange: () => {}, log: () => {} });
        let settled = 0;
        const tab = await controls.open({
            browser,
            url: relying,
            purpose: 'wallet',
            wallet: {
                request: target.id,
                origin: relying,
                account: 'owner@example.test',
                ...(isProviderKnown ? { providers: new Set([provider]) } : {}),
                offer: async () => ({ kind: 'none' }),
                save: async () => '',
                satisfy: async (access) => {
                    assert.equal(access.account, 'owner@example.test');
                    settled++;
                    return { resolved: true, reason: 'signed in' };
                },
            },
        });
        tab.claim();
        const live = new WalletLive(
            async () => ({ kind: 'open', binding: { origin: relying, tab, target } }),
            () => false,
            new Set([provider]),
        );
        clean.push(() => live.close());
        const opened = await live.route('openBrowserSignIn', actor, {}, { origin: relying, browser: null, wallet: target });
        assert.equal(opened.kind, 'ok');
        const id = opened.data.id;
        const transport = createServer();
        transport.on('upgrade', (req, socket) => live.upgrade(id, req, socket, () => actor));
        await listen(transport);
        const ws = new WebSocket('ws://127.0.0.1:' + transport.address().port, 'ptbk-live');
        ws.binaryType = 'arraybuffer';
        const origins = [];
        let shown = null,
            frame = 0;
        const send = (m) => ws.send(JSON.stringify(m));
        ws.onmessage = (e) => {
            if (typeof e.data === 'string') {
                const m = JSON.parse(e.data);
                if (m.type === 'navigated') {
                    origins.push(m.origin);
                    shown = null;
                }
                if (m.type === 'blocked') shown = null;
            } else {
                const media = api.decodeLiveMedia(new Uint8Array(e.data));
                assert.equal(media.kind, 'ok');
                frame++;
                shown = origins.at(-1);
                send({ type: 'frame-ack', seq: media.media.seq });
            }
        };
        await once(ws, 'open');
        send({ type: 'hello', versions: [1] });
        send({ type: 'view', visible: true, width: 640, height: 480 });
        clean.push(async () => ws.close());
        const click = () => {
            for (const action of ['down', 'up'])
                send({ type: 'input', event: { kind: 'pointer', action, button: 'left', x: 80, y: 45, clicks: 1 } });
        };
        await waitFor(() => shown === relying, { timeoutMs: 12_000, message: 'first remote frame' });
        const premature = await live.route('handBackBrowserTab', actor, { sessionId: id });
        assert.equal(premature.problem?.code, 'wallet-sign-in-incomplete');
        assert.equal(premature.problem?.status, 409);
        assert.equal(settled, 0);
        click();
        // The private fixture CA is trusted only in the disposable target. Chrome opens its chooser in a different target.
        let popup;
        await waitFor(
            async () => {
                popup = (await tab.signInPopups())[0];
                return Boolean(popup);
            },
            { timeoutMs: 8000, message: 'Chrome chooser target' },
        );
        const fixtureTarget = (await link.send('Target.attachToTarget', { targetId: popup.targetId, flatten: true })).sessionId;
        await link.send('Security.setIgnoreCertificateErrors', { ignore: true }, fixtureTarget);
        trusted.resolve();
        await waitFor(() => shown === provider, { timeoutMs: 15_000, message: 'provider popup' });
        click();
        await waitFor(() => shown === relying && origins.length >= 3, { timeoutMs: 12_000, message: 'return from popup' });
        if (isConfirmed) {
            const confirmed = await live.route('handBackBrowserTab', actor, { sessionId: id });
            assert.equal(confirmed.data?.status, 'ended', JSON.stringify(confirmed));
            assert.equal(settled, 1);
            return;
        }
        const unrelated = await live.route('handBackBrowserTab', actor, { sessionId: id });
        assert.equal(unrelated.problem?.code, 'wallet-sign-in-incomplete', 'an email ending with the expected account cannot satisfy the request');
        assert.equal(settled, 0);
        if (isConfirmed === false) return;
        const previousFrame = frame;
        click();
        await waitFor(() => frame > previousFrame + 1, { timeoutMs: 8000, message: 'confirmed account page' });
        const done = await live.route('handBackBrowserTab', actor, { sessionId: id });
        assert.equal(done.data?.status, 'ended', JSON.stringify(done));
        assert.equal(settled, 1);
        assert.ok(frame >= 3);
        assert.deepEqual(origins.slice(0, 3), [relying, provider, relying]);
    },
);

test('The TLS engine origin admits only the exact Wallet channel, same browser origin and opening owner session', async (t) => {
    const root = await temporaryDirectory(t, 'wallet-gateway'),
        hostname = 'wallet.engine.test';
    const { ca } = await createLocalCa('Wallet gateway fixture');
    const leaf = await issueLocalLeaf(ca, hostname);
    const keys = join(root, 'tls');
    await mkdir(keys, { mode: 0o700 });
    await writeFile(join(keys, hostname + '.pem'), leaf.certificatePem, { mode: 0o600 });
    await writeFile(join(keys, hostname + '.key.pem'), leaf.keyPem, { mode: 0o600 });
    const token = 'a'.repeat(22),
        other = 'b'.repeat(22),
        service = 'https://service.test';
    const tab = {
        id: 'tab-test',
        grant: 'private',
        view: () => ({ browser: 'project-browser' }),
        authorized: (g) => g === 'private',
        remoteAttached: () => {},
        viewerDetached: () => {},
        endUse: async () => {},
    };
    const live = new WalletLive(
        async () => ({ kind: 'open', binding: { origin: service, tab, target } }),
        () => false,
    );
    const access = {
        authenticate: (value) => (value === token ? actor : value === other ? { ...actor, sessionId: 'second' } : undefined),
        recordAudit: async () => {},
    };
    const engineApi = new EngineApi({
        agenda: { snapshot: () => ({ project: { name: 'Wallet sign-in' } }) },
        projectRoot: root,
        stateDirectory: root,
        hostname: () => hostname,
        engineId: () => 'a'.repeat(26),
        dashboardUrl: () => undefined,
        security: () => undefined,
        ui: () => ({}),
        walletLive: live,
        hasBrowser: () => true,
    });
    const info = await engineApi.handle(new Request('https://' + hostname + '/api/v1/engine'), actor, access);
    assert.equal(info.status, 200);
    const { capabilities } = await info.json();
    assert.ok(capabilities.some(({ id, version }) => id === 'wallet-sign-in' && version === 1));
    assert.ok(!capabilities.some(({ id }) => id === 'computer-control'));
    const gateway = new EngineOrigin({
        directory: root,
        hostname,
        certificateSource: 'acme',
        env: {},
        tunnelReady: () => false,
        onChange: () => {},
        engineId: 'project',
        fingerprint: 'fixture',
        api: (request, member) => engineApi.handle(request, member, access),
        documents: async () => new Response(),
        access,
        walletLive: live,
    });
    await gateway.start();
    const relay = tcpServer((socket) => {
        socket.peer = { address: '127.0.0.1', port: socket.remotePort };
        gateway.handleStream(socket);
    });
    relay.listen(0, '127.0.0.1');
    await once(relay, 'listening');
    t.after(async () => {
        await live.close();
        gateway.stop();
        relay.close();
    });
    const entry = await new Promise((resolve, reject) => {
        const request = httpsRequest(
            {
                hostname: '127.0.0.1',
                port: relay.address().port,
                servername: hostname,
                ca: ca.certificatePem,
                agent: false,
                path: '/api/v1/browser-sessions',
                method: 'POST',
                headers: {
                    Host: hostname,
                    Origin: 'https://' + hostname,
                    'Sec-Fetch-Site': 'same-origin',
                    Cookie: '__Host-ptbk_session=' + token,
                    'Content-Type': 'application/json',
                },
            },
            (response) => {
                let body = '';
                response.setEncoding('utf8');
                response.on('data', (chunk) => {
                    body += chunk;
                });
                response.on('end', () => {
                    if (response.statusCode !== 201) return reject(new Error('Unexpected status ' + response.statusCode + ' ' + body));
                    resolve(JSON.parse(body));
                });
            },
        );
        request.once('error', reject);
        request.end(JSON.stringify({ origin: service, browser: null, wallet: target }));
    });
    const path = '/api/v1/live-sessions/' + entry.id + '/channel',
        site = 'https://' + hostname;
    async function upgrade(origin, credential, route = path) {
        return new Promise((resolve, reject) => {
            const req = httpsRequest({
                hostname: '127.0.0.1',
                port: relay.address().port,
                servername: hostname,
                ca: ca.certificatePem,
                path: route,
                method: 'GET',
                agent: false,
                headers: {
                    Host: hostname,
                    Origin: origin,
                    Upgrade: 'websocket',
                    Connection: 'Upgrade',
                    'Sec-WebSocket-Protocol': 'ptbk-live',
                    'Sec-WebSocket-Version': '13',
                    'Sec-WebSocket-Key': 'MDEyMzQ1Njc4OUFCQ0RFRg==',
                    ...(credential ? { Cookie: '__Host-ptbk_session=' + credential } : {}),
                },
            });
            req.once('error', reject);
            req.once('response', (res) => {
                res.resume();
                resolve(res.statusCode);
            });
            req.once('upgrade', (res, socket) => {
                assert.equal(res.headers['sec-websocket-protocol'], 'ptbk-live');
                socket.destroy();
                resolve(res.statusCode);
            });
            req.end();
        });
    }
    assert.equal(await upgrade(site, null), 401);
    assert.equal(await upgrade('https://other.test', token), 403);
    assert.equal(await upgrade(site, other), 404);
    assert.equal(await upgrade(site, token, path + '?token=ignored'), 404);
    assert.equal(await upgrade(site, token), 101);
});
