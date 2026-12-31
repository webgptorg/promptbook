import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { migrateBookTerminology } from '../dist/book/terminology-migration.js';
import { commitmentKeywords } from '../dist/book/commitments.js';
import { parseBook } from '../dist/book/parse.js';
import { taskPurposeOf } from '../dist/tasks/purpose.js';
import { BookWorkspace, prepareMigrationPass } from '../dist/project/book-migrations.js';
import { planConfigurationMigration } from '../dist/project/migrations.js';
import { temporaryDirectory } from './helpers.mjs';

test('Book terminology migration preserves exact wording, newline, BOM, literal text and unknown keywords', () => {
    const source = '\uFEFFAGENT Example\r\nTEAM Consult @Expert.\nDELETE  TEAM Consult @Expert.\r\nCANCEL TEAM Ask @User.\nNOTE Literal examples\r\n```book\r\nTEAM @Never\r\n```\r\n\\TEAM @Never\r\nTEAM UNKNOWN keep';
    const expected = source.replace('TEAM Consult @Expert.', 'TURN TO Consult @Expert.').replace('DELETE  TEAM', 'DELETE  TURN TO').replace('CANCEL TEAM', 'CANCEL TURN TO');
    const migrated = migrateBookTerminology(source);
    assert.equal(migrated, expected);
    assert.equal(migrateBookTerminology(migrated), migrated);
    assert.ok(commitmentKeywords().includes('TURN TO'));
    assert.ok(commitmentKeywords().includes('DELETE TURN TO'));
    assert.ok(!commitmentKeywords().includes('TEAM'));
    assert.ok(!commitmentKeywords().includes('DELETE TEAM'));
    const chat = 'CHAT Example\nCHAT MESSAGE @User 2026-01-01T00:00:00Z\nTEAM @Expert\nTASK PURPOSE SYSTEM';
    assert.equal(migrateBookTerminology(chat), chat);
});

test('both old uppercase and lowercase task purpose values migrate in source order without touching other values', () => {
    const source = 'TASK Prepare a report\nTASK PURPOSE CONTENT\r\nTASK PURPOSE SYSTEM\nTASK PURPOSE UNDEFINED\nTASK PURPOSE system';
    const migrated = migrateBookTerminology(source);
    assert.equal(migrated, 'TASK Prepare a report\nTASK PURPOSE CONTENT\r\nTASK PURPOSE OPERATIONAL\nTASK PURPOSE UNDEFINED\nTASK PURPOSE OPERATIONAL');
    assert.equal(taskPurposeOf(parseBook(migrated)).purpose, 'operational');
    assert.equal(taskPurposeOf(parseBook('TASK Old task\nTASK PURPOSE SYSTEM')).purpose, undefined);
});

test('registered next-minor Book migration includes task templates, files and one version advance', async (t) => {
    const root = await temporaryDirectory(t);
    await mkdir(join(root, 'tasks', 'templates'), { recursive: true });
    await mkdir(join(root, 'agents'), { recursive: true });
    await writeFile(join(root, 'agents', 'a.book'), 'AGENT Example\nTEAM @Expert\n');
    await writeFile(join(root, 'tasks', 'templates', 'a.book'), 'TASK Example\nTASK PURPOSE SYSTEM\n');
    const raw = { promptbookVersion: '0.120.0-35' };
    const plan = planConfigurationMigration(raw, '0.121.0-0');
    assert.equal(plan.kind, 'migrate');
    assert.deepEqual(plan.steps.map(step => step.target), ['0.121.0-0']);
    const workspace = await BookWorkspace.load(root, { agents: 'agents', tasks: 'tasks' });
    const pass = prepareMigrationPass(raw, plan, workspace);
    assert.equal(pass.raw.promptbookVersion, '0.121.0-0');
    assert.deepEqual(pass.files.map(({ path, prepared }) => [path, prepared]).sort(), [
        ['agents/a.book', 'AGENT Example\nTURN TO @Expert\n'],
        ['tasks/templates/a.book', 'TASK Example\nTASK PURPOSE OPERATIONAL\n'],
    ]);
    assert.equal(await readFile(join(root, 'agents', 'a.book'), 'utf8'), 'AGENT Example\nTEAM @Expert\n', 'preparation is read-only');
});
