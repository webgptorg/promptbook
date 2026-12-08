import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStyle, stringWidth, stripAnsi } from '../dist/ui/ansi.js';
import { pointerLegend, PointerTargets } from '../dist/ui/pointer-targets.js';

const mouse = (action, row, column, modified) => ({ type: 'pointer', action, row, column, modified });

test('clicks use the current frame and do not activate on a drag, modified click, or release in another view', () => {
    let activated = '';
    const pointer = new PointerTargets();
    const target = (id) => ({ row: 2, column: 5, width: 20, height: 6, id, activate: () => { activated += id; } });
    const view = {};
    pointer.show(view, [target('a')]);
    pointer.click(mouse('release', 2, 5), view);
    pointer.click(mouse('press', 2, 5, true), view);
    pointer.click(mouse('release', 2, 5), view);
    pointer.click(mouse('press', 2, 5), view);
    pointer.click(mouse('release', 2, 18), view);
    pointer.click(mouse('press', 2, 5), view);
    pointer.show(view, [target('b')]);
    pointer.click(mouse('release', 2, 5), view);
    pointer.click(mouse('press', 2, 5), view);
    pointer.show({}, [target('b')]);
    pointer.click(mouse('release', 2, 5));
    assert.equal(activated, '');

    pointer.show(view, [target('a')]);
    pointer.click(mouse('press', 2, 5), view);
    pointer.show(view, [target('a')]);
    pointer.click(mouse('release', 3, 5), view);
    assert.equal(activated, 'a', 'an ordinary repaint and one-cell movement do not disturb a click');
});

test('only visible legend segments are clickable and they emit the ordinary shortcuts', () => {
    const style = createStyle(true);
    const legend = ' 🟦 status · Esc back · Shift+S start paused · W wallet · D remove';
    const row = 10;
    const column = 2;
    const targets = [];
    const events = [];
    const width = column + stringWidth(legend) - 4;
    const text = pointerLegend(legend, { row, column, width }, style, targets, (event) => events.push(event));
    assert.equal(stripAnsi(text), legend);
    assert.deepEqual(targets.map(({ row, column, width }) => ({ row, column, width })), [
        { row, column: column + stringWidth(' 🟦 status · '), width: 8 },
        { row, column: column + stringWidth(' 🟦 status · Esc back · '), width: 20 },
        { row, column: column + stringWidth(' 🟦 status · Esc back · Shift+S start paused · '), width: 8 },
    ]);
    for (const target of targets) target.activate();
    assert.deepEqual(events, [
        { type: 'key', name: 'escape' },
        { type: 'text', text: 'S' },
        { type: 'text', text: 'w' },
    ]);
});

test('the project Console handles actual PTY clicks, keyboard navigation, and confirmation', { timeout: 45_000 }, async (t) => {
    // ConPTY can get stuck in native code while opening or closing the pseudoconsole. A JS timeout in that same
    // process cannot interrupt it. Use a separate driver so this test always reports a bounded success or failure.
    const temporary = await mkdtemp(join(tmpdir(), 'ptbk-pointer-'));
    const receipt = join(temporary, 'operations.json');
    await writeFile(receipt, '[]');
    const child = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/dashboard-pointer-driver.mjs', import.meta.url)), receipt], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
    });
    let log = '';
    for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding('utf8');
        stream.on('data', (text) => { log = (log + text).slice(-8000); });
    }
    t.after(async () => {
        if (child.pid && child.exitCode === null && child.signalCode === null) {
            if (log) t.diagnostic(log);
            // The PID is this test's driver. Include the Console child it created on Windows.
            if (process.platform === 'win32') {
                spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
            }
            child.kill('SIGKILL');
        }
        child.stdout.destroy();
        child.stderr.destroy();
        await rm(temporary, { recursive: true, force: true });
    });
    const [code, signal] = await once(child, 'close', { signal: t.signal });
    assert.equal(code, 0, log || `PTY driver exited with ${signal}.`);
    if (log.includes('Optional native PTY unavailable')) return t.skip('optional native PTY is unavailable');
    assert.match(log, /PTY click flow passed/);
});
