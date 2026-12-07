import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createStyle, stringWidth, stripAnsi } from '../dist/ui/ansi.js';
import { renderHome } from '../dist/ui/dashboard-home.js';
import { pointerLegend, PointerTargets } from '../dist/ui/pointer-targets.js';
import { createTerminalProfile } from '../dist/ui/terminal.js';
import { snapshot } from './fixtures/dashboard-pointer.mjs';
import { waitFor } from './helpers.mjs';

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
    const pty = await import('@lydell/node-pty').catch(() => undefined);
    if (!pty) return t.skip('optional native PTY is unavailable');
    const columns = 140;
    const rows = 32;
    const env = { ...process.env, TERM: 'xterm-256color', TERM_PROGRAM: 'vscode', NO_COLOR: '1', PTBK_REDUCED_MOTION: '1' };
    delete env.PTBK_TERMINAL_POINTER;
    const child = pty.spawn(process.execPath, [fileURLToPath(new URL('./fixtures/dashboard-pointer.mjs', import.meta.url))], {
        name: 'xterm-256color', cols: columns, rows, env,
        ...(process.platform === 'win32' ? { useConptyDll: true } : {}),
    });
    let exit;
    child.onExit((event) => { exit = event; });
    t.after(() => { if (!exit) child.kill(); });
    let output = '';
    child.onData((data) => { output += data; });
    const rendered = async (pattern) => {
        await waitFor(() => pattern.test(stripAnsi(output)), { timeoutMs: 8000, intervalMs: 25, message: `terminal text ${pattern}` });
        const text = stripAnsi(output);
        output = '';
        return text;
    };
    const report = (row, column, suffix) => `\x1b[<0;${column + 1};${row + 1}${suffix}`;
    const click = (row, column) => child.write(report(row, column, 'M') + report(row, column, 'm'));
    const home = new Map();
    const terminal = { ...createTerminalProfile({ env }), columns: () => columns, rows: () => rows - 1, unicode: true };
    renderHome(snapshot, terminal, { focus: 'harnesses', attention: new Map(), frame: 0, legend: '' }, {
        tile: (tile, area) => home.set(tile, area),
        legend: (text) => text,
    });
    const tools = home.get('tools');

    await rendered(/Sounds & notifications/);
    click(tools.row + 1, tools.column + 2);
    await rendered(/second-fixture-tool/);
    // Tools has two list items immediately below the common two-line header, context, and upper rule.
    click(5, 6);
    await rendered(/Tools › second-fixture-tool/);

    // The full page legend is on the last row before the shared project footer. Back is placed first.
    click(rows - 2, 2);
    await rendered(/Enter details/);
    child.write('\x1b[<64;7;6M\r');
    await rendered(/Tools › first-fixture-tool/);
    child.write('d');
    await rendered(/Y confirm/);
    click(rows - 2, 2);
    await rendered(/Nothing changed/);
    child.write('d');
    await rendered(/Y confirm/);
    click(rows - 2, 15);
    await rendered(/Fixture operation applied/);
    child.write('\x03');
    const result = await rendered(/Fixture operations:/);
    assert.match(result, /Fixture operations: \[\{"kind":"remove","name":"first-fixture-tool"\}\]/);
    await waitFor(() => exit !== undefined, { timeoutMs: 4000, intervalMs: 25, message: 'dashboard exit' });
    assert.equal(exit.exitCode, 0);
});
