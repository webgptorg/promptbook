import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { ptbk, temporaryDirectory } from './helpers.mjs';

test('harness executable preference is discoverable before project setup', async (t) => {
    const cwd = await temporaryDirectory(t);
    const result = await ptbk(['tool', 'executable', '--help'], { cwd });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /--file/);
    assert.match(result.output, /--clear/);
});

test('Windows harness executable preference works before project setup and survives a new CLI process', { skip: process.platform !== 'win32' }, async (t) => {
    const cwd = await temporaryDirectory(t);
    const options = { cwd, env: { ...process.env, PTBK_HOME: join(cwd, 'private home'), NO_COLOR: '1' } };
    const path = join(cwd, 'Claude Code.cmd');
    const broken = join(cwd, 'broken Claude Code.cmd');
    await writeFile(path, '@echo off\r\nif not "%~1"=="--version" exit /b 9\r\necho Claude Code 2.1.3\r\n');
    await writeFile(broken, '@echo off\r\nexit /b 9\r\n');

    const registered = await ptbk(['tool', 'executable', 'CLAUDE_CODE', '--file', path, '--json'], options);
    assert.equal(registered.code, 0, registered.output);
    assert.deepEqual(JSON.parse(registered.stdout), { harness: 'claude-code', path, version: '2.1.3' });

    const rejected = await ptbk(['tool', 'executable', 'claude-code', '--file', broken, '--json'], options);
    assert.notEqual(rejected.code, 0, rejected.output);
    const saved = await ptbk(['tool', 'executable', 'claude-code', '--json'], options);
    assert.equal(saved.code, 0, saved.output);
    assert.deepEqual(JSON.parse(saved.stdout), { harness: 'claude-code', path });

    const cleared = await ptbk(['tool', 'executable', 'claude-code', '--clear', '--json'], options);
    assert.equal(cleared.code, 0, cleared.output);
    const absent = await ptbk(['tool', 'executable', 'claude-code', '--json'], options);
    assert.equal(absent.code, 0, absent.output);
    assert.deepEqual(JSON.parse(absent.stdout), { harness: 'claude-code', path: null });
});
