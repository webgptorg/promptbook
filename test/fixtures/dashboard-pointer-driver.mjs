import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { stripAnsi } from '../../dist/ui/ansi.js';
import { renderHome } from '../../dist/ui/dashboard-home.js';
import { createTerminalProfile } from '../../dist/ui/terminal.js';
import { waitFor } from '../helpers.mjs';
import { snapshot } from './dashboard-pointer.mjs';

/** Runs the real Console on the platform PTY. The parent test can end this process even when native I/O blocks. */
async function drive(pty, receipt) {
    const columns = 140;
    const rows = 32;
    const env = { ...process.env, TERM: 'xterm-256color', TERM_PROGRAM: 'vscode', NO_COLOR: '1', PTBK_REDUCED_MOTION: '1' };
    delete env.PTBK_TERMINAL_POINTER;
    const child = pty.spawn(process.execPath, [fileURLToPath(new URL('./dashboard-pointer.mjs', import.meta.url)), receipt], {
        name: 'xterm-256color', cols: columns, rows, env,
    });
    let exit;
    child.onExit((event) => { exit = event; });
    let output = '';
    child.onData((data) => { output += data; });
    const rendered = async (pattern) => {
        await waitFor(() => pattern.test(stripAnsi(output)), { timeoutMs: 8000, intervalMs: 25, message: `terminal text ${pattern}` }).catch((error) => {
            throw new Error(`${error.message}. Last terminal output: ${stripAnsi(output).slice(-1800)}`, { cause: error });
        });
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

    try {
        await rendered(/Sounds & notifications/);
        click(tools.row + 1, tools.column + 2);
        await rendered(/second-fixture-tool/);
        // Tools has two list items immediately below the common two-line header, context, and upper rule.
        click(5, 6);
        assert.match(await rendered(/Fixture quota: 25% used/), /Tools › second-fixture-tool/);
        child.write('r');
        await rendered(/Fixture quota: 42% used/);

        // The full page legend is on the last row before the shared project footer. Back is placed first.
        click(rows - 2, 2);
        await rendered(/Enter details/);
        child.write('\x1b[<64;7;6M\r');
        await rendered(/Tools › first-fixture-tool/);
        child.write('d');
        await rendered(/Y confirm/);
        click(rows - 2, 2);
        await rendered(/Nothing changed/);
        assert.deepEqual(JSON.parse(await readFile(receipt, 'utf8')), []);
        child.write('d');
        await rendered(/Y confirm/);
        click(rows - 2, 15);
        await rendered(/Fixture operation applied/);
        assert.deepEqual(JSON.parse(await readFile(receipt, 'utf8')), [{ kind: 'remove', name: 'first-fixture-tool' }]);

        // Back twice and Q go through the Console. ETX and trailing text after closing the PTY are host-dependent.
        click(rows - 2, 2);
        await rendered(/Enter details/);
        click(rows - 2, 2);
        await rendered(/Q leave/);
        child.write('q');
        await waitFor(() => exit !== undefined, { timeoutMs: 8000, intervalMs: 25, message: 'dashboard exit' });
        assert.equal(exit.exitCode, 0);
    } catch (error) {
        process.stderr.write(`${error.stack ?? error}\n`);
        throw error;
    } finally {
        if (!exit) child.kill();
    }
}

const pty = await import('@lydell/node-pty').catch(() => undefined);
if (pty) await drive(pty, process.argv[2]);
await new Promise((resolve) => process.stdout.write(pty ? 'PTY click flow passed\n' : 'Optional native PTY unavailable\n', resolve));
// The Console already exited successfully. A PTY implementation may still have native handles open in this driver.
process.exit(0);
