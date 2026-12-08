import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import decodeQR from 'qr/decode.js';
import { deriveEngineFingerprint } from '../dist/app/identity.js';
import { localSetupBrowser, showOwnerSetup } from '../dist/cli/owner-setup.js';
import { COMMANDS } from '../dist/cli/registry.js';
import { parseInvocation } from '../dist/cli/parser.js';
import { persistentServiceEnvironment } from '../dist/service/records.js';
import { createStyle } from '../dist/ui/ansi.js';
import { temporaryDirectory, waitFor } from './helpers.mjs';

/** Terminal-only setup output, separate from any engine logger. */
function context(env = {}, options = {}, interactive = true, columns = 100) {
    const lines = [];
    return { env, options, terminal: { interactive, pretty: interactive, columns: () => columns, unicode: true, style: createStyle(false), write: (line) => lines.push(line) }, lines };
}

/** An issued, entirely synthetic setup link. */
const setup = { kind: 'issued', url: 'https://abcdefghijklmnopqrstuvwxyz.engines.example/setup#setup-secret-test-only', expiresAt: '2030-01-01T12:30:00Z', engineId: 'abcdefghijklmnopqrstuvwxyz', fingerprint: deriveEngineFingerprint('abcdefghijklmnopqrstuvwxyz').formatted };

test('owner setup: local desktop detection refuses SSH, headless hosts and explicit opt-outs', () => {
    assert.equal(localSetupBrowser({}, 'darwin'), true);
    assert.equal(localSetupBrowser({}, 'win32'), true);
    assert.equal(localSetupBrowser({ DISPLAY: ':1' }, 'linux'), true);
    assert.equal(localSetupBrowser({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux'), true);
    assert.equal(localSetupBrowser({}, 'linux'), false);
    for (const env of [{ SSH_CONNECTION: 'ssh' }, { SSH_CLIENT: 'ssh' }, { SSH_TTY: '/dev/pts/0' }, { PTBK_LOGIN_LOCATION: 'remote' }, { PTBK_NO_OPEN: '1' }]) {
        for (const platform of ['darwin', 'linux', 'win32']) {
            assert.equal(localSetupBrowser({ DISPLAY: ':1', ...env }, platform), false);
        }
    }
});

test('owner setup: the attended Windows CLI passes the full URL to the default browser launcher', async (t) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const spawn = t.mock.method(childProcess, 'spawn', () => {
        const child = Object.assign(new EventEmitter(), { unref: () => {} });
        queueMicrotask(() => child.emit('spawn'));
        return child;
    });
    syncBuiltinESMExports();
    t.after(() => {
        Object.defineProperty(process, 'platform', platform);
        spawn.mock.restore();
        syncBuiltinESMExports();
    });

    await showOwnerSetup(context(), setup);
    assert.deepEqual(spawn.mock.calls.map(({ arguments: [command, args] }) => [command, args]), [
        ['rundll32', ['url.dll,FileProtocolHandler', setup.url]],
    ]);
    await showOwnerSetup(context({}, { open: false }), setup);
    await showOwnerSetup(context({ SSH_CONNECTION: 'ssh' }), setup);
    await showOwnerSetup(context({}, {}, false), setup);
    assert.equal(spawn.mock.callCount(), 1, 'opted-out, remote and redirected runs never launch');
});

test('owner setup: redirected output gets neither a secret nor a QR code', async () => {
    const c = context({}, {}, false);
    await showOwnerSetup(c, setup);
    assert.deepEqual(c.lines, []);
});

test('owner setup: a local opener receives the complete link as one argument; --no-open still prints setup', { skip: process.platform === 'win32' }, async (t) => {
    const directory = await temporaryDirectory(t, 'owner setup browser');
    const path = join(directory, 'browser');
    const captured = join(directory, 'arguments.json');
    await writeFile(path, `#!${process.execPath}\nimport('node:fs').then(fs => fs.writeFileSync(process.env.SETUP_ARGUMENTS, JSON.stringify(process.argv.slice(2))));\n`);
    await chmod(path, 0o755);
    const env = { ...process.env, DISPLAY: ':1', SSH_CONNECTION: '', SSH_CLIENT: '', SSH_TTY: '', PTBK_LOGIN_LOCATION: 'local', PTBK_NO_OPEN: '', PTBK_BROWSER: path, SETUP_ARGUMENTS: captured };
    const c = context(env);
    await showOwnerSetup(c, setup);
    await waitFor(async () => (await readFile(captured, 'utf8').catch(() => '')) !== '', { timeoutMs: 5000 });
    assert.deepEqual(JSON.parse(await readFile(captured, 'utf8')), [setup.url]);
    assert.ok(c.lines.join('').includes(setup.url));
    assert.ok(c.lines.join('').includes(setup.fingerprint));
    await writeFile(captured, 'unchanged');
    const disabled = context(env, { open: false });
    await showOwnerSetup(disabled, setup);
    assert.ok(disabled.lines.join('').includes(setup.url));
    assert.equal(await readFile(captured, 'utf8'), 'unchanged');
});

/** Reads the rendered half-blocks as an image, keeping the QR quiet zone and dropping any decorative border. */
function scanQr(rows) {
    const scale = 5;
    const width = rows[0].length * scale;
    const height = rows.length * 2 * scale;
    const pixels = new Uint8Array(width * height * 4).fill(255);
    // Read the rendered half-blocks back as an image, including their quiet zone. The glyphs are inverted for a
    // dark terminal; normalise that here so the scanner reads the exact URL printed beside it.
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const glyph = rows[Math.floor(y / (scale * 2))][Math.floor(x / scale)];
        const lower = Math.floor(y / scale) % 2 === 1;
        const dark = glyph === ' ' || glyph === (lower ? '▀' : '▄');
        const at = (y * width + x) * 4;
        pixels[at] = pixels[at + 1] = pixels[at + 2] = dark ? 0 : 255;
    }
    return decodeQR({ width, height, data: pixels });
}

test('owner setup: QR and uncut URL come last, even if the terminal is too narrow for a box', async () => {
    for (const columns of [100, 40]) {
        const c = context({}, { open: false }, true, columns);
        await showOwnerSetup(c, setup);
        const lines = c.lines.join('').trimEnd().split('\n');
        assert.equal(lines.at(-1), setup.url);
        assert.equal(lines.filter((line) => line.includes(setup.url)).length, 1);
        const qrStart = lines.findIndex((line) => line.includes('█'));
        assert.ok(qrStart > lines.findIndex((line) => line.includes(setup.fingerprint)));
        const fingerprintStart = lines.findIndex((line) => line.startsWith('Engine ID: ')) + 1;
        assert.ok(fingerprintStart > 0);
        const grid = lines.slice(fingerprintStart, fingerprintStart + 5);
        const cells = deriveEngineFingerprint(setup.engineId).cells;
        assert.deepEqual(grid.map((line) => line.slice(0, 9)), cells.map((row) => row.map((filled) => filled ? '■' : ' ').join(' ')));
        assert.equal(grid[2].slice(11), setup.fingerprint);
        assert.ok(lines.slice(0, qrStart).some((line) => line.includes('Scan the QR code or open the link below.')));
        assert.equal(lines.some((line) => line.startsWith('╭')), columns === 100);
        const rows = lines.map((line) => line.match(/^│ ([█▀▄ ]+) │$/u)?.[1] ?? line)
            .filter((line) => /^[█▀▄ ]+$/u.test(line) && /[█▀▄]/u.test(line));
        assert.equal(scanQr(rows), setup.url, 'the QR scans to the complete secret-bearing setup link');
    }
});

test('owner setup: while the pairing tab holds the handoff, the link is printed and no browser opens', { skip: process.platform === 'win32' }, async (t) => {
    const directory = await temporaryDirectory(t, 'owner setup handoff');
    const path = join(directory, 'browser');
    const captured = join(directory, 'arguments.json');
    await writeFile(path, `#!${process.execPath}\nimport('node:fs').then(fs => fs.writeFileSync(process.env.SETUP_ARGUMENTS, 'opened'));\n`);
    await chmod(path, 0o755);
    const c = context({ ...process.env, DISPLAY: ':1', SSH_CONNECTION: '', SSH_CLIENT: '', SSH_TTY: '', PTBK_LOGIN_LOCATION: 'local', PTBK_NO_OPEN: '', PTBK_BROWSER: path, SETUP_ARGUMENTS: captured });
    await showOwnerSetup(c, { ...setup, handoff: true });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.equal(await readFile(captured, 'utf8').catch(() => 'not opened'), 'not opened');
    assert.ok(c.lines.join('').includes(setup.url));
    assert.match(c.lines.join(''), /Continue in the Promptbook App tab where you copied the install command/);
    assert.match(c.lines.join(''), /fallback link/);
});

test('owner setup: browser launch failure preserves the printable link', async () => {
    const c = context({ DISPLAY: ':1', PTBK_BROWSER: '/missing/owner-setup-browser' });
    await showOwnerSetup(c, setup);
    assert.match(c.lines.join(''), /Could not launch the browser automatically/);
    assert.equal(c.lines.join('').trimEnd().split('\n').at(-1), setup.url);
});

test('owner setup: entry points parse --no-open', () => {
    for (const args of [['start', '--foreground', '--no-open'], ['connect', '--setup-link', '--no-open'], ['connect', '--link', 'test', '--no-open'], ['init', '--prepare-only', '--link', 'test', '--no-open']]) {
        assert.equal(parseInvocation(args, COMMANDS).options.open, false);
    }
});

test('service restarts retain UI policy paths and production mode, never pairing codes or test trust', () => {
    const env = persistentServiceEnvironment({ NODE_ENV: 'production', PTBK_OWNER_HANDOFF: 'off', PTBK_UI_TRUST_POLICY_FILE: '/etc/ptbk/policy.json', PTBK_UI_RELEASE_URL: 'https://ui.example/', PTBK_LINK_CODE: 'secret-link', PTBK_CONFORMANCE_TRUST_FILE: '/tmp/test-trust.json' });
    assert.equal(env.NODE_ENV, 'production');
    assert.equal(env.PTBK_OWNER_HANDOFF, 'off');
    assert.equal(env.PTBK_UI_TRUST_POLICY_FILE, '/etc/ptbk/policy.json');
    assert.equal(env.PTBK_UI_RELEASE_URL, 'https://ui.example/');
    assert.equal(env.PTBK_LINK_CODE, undefined);
    assert.equal(env.PTBK_CONFORMANCE_TRUST_FILE, undefined);
});
