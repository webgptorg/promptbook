import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { managedWindowsRuntime, PAGES, consoleOptOutFromHelp, terminalArguments, terminalSize } from '../model.cjs';

test('embedded terminals invoke only the real CLI, with literal project paths and every named page', () => {
    const root = "C:\\Users\\Pavol\\ptbk\\project\\first & project's";
    for (const page of PAGES) {
        assert.deepEqual(terminalArguments('dashboard', root, page), ['dashboard', '--path', root, '--view', page]);
    }
    assert.deepEqual(terminalArguments('init', undefined), ['init', '--no-console']);
    assert.deepEqual(terminalArguments('init', root, undefined, '--no-console'), ['init', '--path', root, '--no-console']);
    assert.deepEqual(terminalArguments('init', root, undefined, consoleOptOutFromHelp('Options:\n  --no-dashboard  Return once.')), ['init', '--path', root, '--no-dashboard']);
    assert.equal(consoleOptOutFromHelp('Options:\n  --no-console  Return once.'), '--no-console');
    assert.throws(() => consoleOptOutFromHelp('No options'));
    assert.throws(() => terminalArguments('init', root, undefined, '--force'));
    assert.deepEqual(terminalArguments('setup'), ['init', '--with-app']);
    assert.deepEqual(terminalArguments('global'), ['dashboard', '--global']);
    assert.deepEqual(terminalArguments('keep-awake-helper', root), ['keep-awake', '--install-helper', '--path', root]);
    assert.throws(() => terminalArguments('keep-awake-helper', undefined));
    assert.throws(() => terminalArguments('shell', root));
    assert.throws(() => terminalArguments('dashboard', root, '--force'));
    assert.throws(() => terminalArguments('dashboard', 'bad\0path'));
});

test('native terminal dimensions are bounded and robust to invalid input', () => {
    assert.deepEqual(terminalSize(110, 40), { cols: 110, rows: 40 });
    assert.deepEqual(terminalSize(Infinity, -900), { cols: 500, rows: 10 });
    assert.deepEqual(terminalSize('not a number', undefined), { cols: 80, rows: 24 });
});


test('desktop uses the same exact Windows target as both shell launchers', async (t) => {
    const local = await mkdtemp(join(tmpdir(), 'ptbk desktop runtime '));
    t.after(() => rm(local, { recursive: true, force: true }));
    const root = join(local, 'Promptbook', 'terminal');
    const id = '1'.repeat(64);
    const target = join(root, 'launchers', id);
    const nodeDirectory = join(local, 'custom Node');
    const prefix = join(root, 'cli', '1.2.3');
    const installation = join(prefix, 'node_modules', 'ptbk');
    const nodePath = join(nodeDirectory, 'node.exe');
    for (const dir of [join(root, 'bin'), target, nodeDirectory, installation]) await mkdir(dir, { recursive: true });
    await writeFile(nodePath, 'fixture');
    await symlink(nodeDirectory, join(target, 'node'), 'junction');
    await symlink(prefix, join(target, 'cli'), 'junction');
    assert.equal(await managedWindowsRuntime(local, {}), undefined);
    await writeFile(join(root, 'bin', 'ptbk-target'), '../invalid\n');
    assert.equal(await managedWindowsRuntime(local, {}), undefined);
    await writeFile(join(root, 'bin', 'ptbk-target'), `${id}\n`);
    assert.deepEqual(await managedWindowsRuntime(local, { Path: 'original' }), {
        installation: await realpath(installation), nodePath: await realpath(nodePath), env: { Path: `${await realpath(nodeDirectory)}${delimiter}original` },
    });
});
