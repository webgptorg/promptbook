import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import test from 'node:test';
import { parseBook } from '../dist/book/parse.js';
import { AgentCatalog, resolveEffectiveAgent, withBookKnowledge } from '../dist/project/agents.js';
import { readBookSource } from '../dist/project/book-sources.js';
import { EXPERT_DOCUMENTATION_DIRECTORY, engineKnowledge, expertInstructions } from '../dist/project/expert.js';
import { git, initRepository, temporaryDirectory } from './helpers.mjs';

test('knowledge uses the installed release and remains separate from the Expert persona', async () => {
    const manual = await engineKnowledge('Manual');
    assert.ok((await expertInstructions()).includes(manual));
    assert.doesNotMatch(manual, /You are Expert/);
    const files = await readdir(EXPERT_DOCUMENTATION_DIRECTORY, { withFileTypes: true, recursive: true });
    const corpus = await engineKnowledge('Specs');
    let previous = -1;
    for (const file of files.filter(item => item.isFile() && item.name.endsWith('.md')).map(item => relative(EXPERT_DOCUMENTATION_DIRECTORY, join(item.parentPath, item.name)).split(sep).join('/')).sort()) {
        const source = await readFile(join(EXPERT_DOCUMENTATION_DIRECTORY, file), 'utf8');
        const position = corpus.indexOf('## specs/' + file + '\n\n' + source);
        assert.ok(position > previous, file);
        previous = position;
    }
    assert.ok(previous > 0);
});

test('engine knowledge takes precedence over existing Books regardless of kind or spelling', async (t) => {
    const root = await temporaryDirectory(t);
    await initRepository(root);
    await mkdir(join(root, 'agents'), { recursive: true });
    const legacyBooks = [
        { path: 'agents/manual.book', source: 'AGENT Mán-ual\nRULE Old manual.\n', reference: '{Mán-ual}', name: 'Manual' },
        { path: 'old-specs.book', source: 'TASK Specs\nGOAL Keep old specifications.\n', reference: '@specs', name: 'Specs' },
    ];
    for (const { path, source } of legacyBooks) await writeFile(join(root, path), source);
    await git(root, ['add', '--all']);
    await git(root, ['commit', '-m', 'Existing project Books']);

    const catalog = await AgentCatalog.load(root);
    for (const { path, source, reference, name } of legacyBooks) {
        assert.ok(catalog.diagnostics.some((diagnostic) => diagnostic.path === path && diagnostic.severity === 'error' && diagnostic.message.includes('is reserved')));
        assert.equal((await readBookSource(root, catalog, { reference })).text, await engineKnowledge(name));
        assert.equal(await readFile(join(root, path), 'utf8'), source);
    }
    assert.equal(await git(root, ['status', '--porcelain']), '');
});

test('nested imports reach agent drafts, chat turns and task runs without changing project sources', async t => {
    const root = await temporaryDirectory(t);
    await initRepository(root);
    await mkdir(join(root, 'agents'), { recursive: true });
    const original = 'AGENT Writer\nFROM @Void\nIMPORT @Guide\nRULE My rule.\n';
    const files = { writer: original, guide: 'AGENT Guide\nIMPORT @Leaf\n', leaf: 'AGENT Leaf\nKNOWLEDGE {Manual}\n', specs: 'AGENT Specs\nRULE Shadow.\n', cycle: 'AGENT Cycle\nIMPORT @Cycle\n' };
    for (const [name, source] of Object.entries(files)) await writeFile(join(root, 'agents', name + '.book'), source);
    const catalog = await AgentCatalog.load(root);
    const manual = await engineKnowledge('Manual');
    const agent = await resolveEffectiveAgent(catalog, 'Writer');
    assert.equal(agent.instructions[0].text, manual);
    assert.equal((await catalog.resolve('Specs')).kind, 'invalid');
    assert.equal((await readBookSource(root, catalog, { reference: '@Specs' })).text, await engineKnowledge('Specs'));
    const draft = original.replace('My rule.', 'Draft rule.').replace('@Guide', '@Guide\nIMPORT @Specs');
    const preview = await readBookSource(root, catalog, { path: 'agents/writer.book', draft, resolved: true });
    assert.equal(preview.editable, false);
    const parsed = parseBook(preview.text);
    assert.deepEqual(parsed.commitments.filter(item => item.keyword === 'KNOWLEDGE').map(item => item.body), [manual.trim(), (await engineKnowledge('Specs')).trim()]);
    assert.ok(preview.text.includes('Draft rule.'));
    assert.equal(await readFile(join(root, 'agents/writer.book'), 'utf8'), original);
    for (const kind of ['CHAT', 'TASK']) {
        const document = parseBook(kind + ' Review\nIMPORT @Guide\nKNOWLEDGE @Specs\n');
        const owner = { ...agent, instructions: [] };
        const composed = await withBookKnowledge(owner, catalog, document, 'review.book');
        assert.deepEqual(composed.instructions.map(i => i.text), [manual, await engineKnowledge('Specs')]);
        await assert.rejects(withBookKnowledge(owner, catalog, parseBook(kind + ' Review\nIMPORT @Cycle'), 'review.book'), /IMPORT cycle/);
        await assert.rejects(withBookKnowledge(owner, catalog, parseBook(kind + ' Review\nIMPORT @Missing'), 'review.book'), /not found/);
    }
});
