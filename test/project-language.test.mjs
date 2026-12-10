import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { isProjectLanguageReference } from '../dist/book/references.js';
import { renderAgentInstructions } from '../dist/engine/prompt.js';
import { AgentCatalog, resolveEffectiveAgent } from '../dist/project/agents.js';
import { readBookSource } from '../dist/project/book-sources.js';
import { prepareCoreAgents } from '../dist/project/core-templates.js';
import { maintainProjectConfiguration } from '../dist/project/configuration.js';
import { projectAt } from '../dist/project/workspace.js';
import { ADAM_BOOK, ADAM_PREVIOUS_BOOKS, bootstrapTask, CORE_AGENTS } from '../dist/project/defaults.js';
import { inferProjectLanguage, normalizeProjectLanguage, projectLanguageOf, projectText, projectTranslations } from '../dist/project/language.js';
import { ENGINE_VERSION } from '../dist/common/version.js';
import { fakeHarness, git, initRepository, ptbk, temporaryDirectory } from './helpers.mjs';

test('Project language resolves with normal Book spelling, is live and is only a built-in value in LANGUAGE', async (t) => {
    const root = await temporaryDirectory(t);
    const agents = join(root, 'agents');
    await mkdir(agents);
    const saveLanguage = (language) => writeFile(join(root, 'ptbk.json'), JSON.stringify({ promptbookVersion: ENGINE_VERSION, language }));
    const spellings = ['{Project language}', '{Project-language}', '{Project Language}', '{Project  language}'];
    const books = {
        adam: 'AGENT Adam\nFROM @Void\nLANGUAGE {Project language}\nCLOSED\n',
        chatter: 'AGENT Chatter\n',
        specialist: 'AGENT Specialist\nLANGUAGE Italian\n',
        independent: 'AGENT Independent\nFROM @Void\n',
        project: 'AGENT Project language\nFROM @Void\n',
        ...Object.fromEntries(spellings.map((value, i) => ['test' + i, 'AGENT Probe ' + i + '\nFROM @Void\nLANGUAGE ' + value + '\n'])),
    };
    for (const [file, source] of Object.entries(books)) await writeFile(join(agents, file + '.book'), source);
    await saveLanguage('cs');
    const catalog = await AgentCatalog.load(root);
    const instructions = async (name) => (await resolveEffectiveAgent(catalog, name)).instructions.filter((item) => item.keyword === 'LANGUAGE').map((item) => item.text);
    for (const [i, spelling] of spellings.entries()) {
        assert.equal(isProjectLanguageReference(spelling), true);
        assert.deepEqual(await instructions('{Probe ' + i + '}'), ['Czech']);
    }
    assert.equal(isProjectLanguageReference('{{Project language}}'), false);
    assert.deepEqual(await instructions('@Chatter'), ['Czech']);
    assert.deepEqual(await instructions('@Expert'), ['Czech']);
    assert.deepEqual(await instructions('@Specialist'), ['Italian']);
    assert.deepEqual(await instructions('@Independent'), []);
    assert.equal((await catalog.resolve('{Project language}')).kind, 'agent');
    const preview = await readBookSource(root, catalog, { reference: '@Chatter', resolved: true });
    assert.match(preview.text, /^LANGUAGE Czech$/m);
    assert.match(renderAgentInstructions(await resolveEffectiveAgent(catalog, '@Chatter')), /Use Czech .*task names and goals, chat names and titles/);
    await saveLanguage('fr');
    assert.deepEqual(await instructions('@Chatter'), ['French'], 'a new turn picks up the new language without reloading the catalog');
    assert.equal(await readFile(join(agents, 'adam.book'), 'utf8'), books.adam);
    await saveLanguage(null);
    assert.deepEqual(await instructions('@Chatter'), []);
    assert.deepEqual(await instructions('@Specialist'), ['Italian']);
});

test('only Adam declares the default and an unchanged pre-language Adam auto-updates once', async (t) => {
    const root = await temporaryDirectory(t);
    const path = join(root, 'agents', '.core', 'adam.book');
    const runtimeRoot = join(root, '.ptbk');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, ADAM_PREVIOUS_BOOKS[0]);
    assert.doesNotMatch(ADAM_PREVIOUS_BOOKS[0], /^LANGUAGE/m);
    const first = await prepareCoreAgents(root, 'agents', { runtimeRoot });
    assert.deepEqual(first.updated, [path]);
    for (const agent of CORE_AGENTS) {
        const source = await readFile(join(root, 'agents', agent.file), 'utf8');
        assert.equal((source.match(/^LANGUAGE \{Project language\}$/gm) ?? []).length, agent.name === 'Adam' ? 1 : 0);
    }
    assert.equal(await readFile(path, 'utf8'), ADAM_BOOK);
    const next = await prepareCoreAgents(root, 'agents', { runtimeRoot });
    assert.deepEqual([...next.created, ...next.updated, ...next.conflicts], []);
});

test('CLI initialization stores the brief language before writing the first Expert task', async (t) => {
    const directory = await temporaryDirectory(t);
    const root = join(directory, 'project');
    await initRepository(root);
    const { env } = await fakeHarness(t, directory);
    env.FAKE_CODEX_PROJECT_LANGUAGE = 'cs';
    const brief = join(directory, 'brief.md');
    await writeFile(brief, 'Potřebuji ověřit soukromý příspěvek.');
    const init = await ptbk(['init', '--path', root, '--non-interactive', '--installation', 'global', '--harness', 'openai-codex', '--raw', '--no-start', '--intent-file', brief], { cwd: directory, env });
    assert.equal(init.code, 0, init.output);
    assert.equal(JSON.parse(await readFile(join(root, 'ptbk.json'), 'utf8')).language, 'cs');
    const file = (await readdir(join(root, 'tasks'))).find((name) => name.endsWith('.book'));
    assert.ok(file);
    const task = await readFile(join(root, 'tasks', file), 'utf8');
    assert.match(task, /^TASK Připravit projekt podle úvodního zadání — /m);
    assert.match(task, /^TASK AGENT @Expert$/m);
});

test('older projects infer a clear saved language once without changing an explicit setting', async (t) => {
    const root = await temporaryDirectory(t);
    await initRepository(root);
    const project = projectAt(root);
    await mkdir(join(root, 'specs'));
    const original = 'Potřebuji ověřit, že vidím soukromý příspěvek na Facebooku ze svého účtu. Po úspěšném testu stačí zapsat krátký výsledek.';
    await writeFile(join(root, 'specs', '_initial.md'), original);
    await writeFile(project.configPath, JSON.stringify({ promptbookVersion: ENGINE_VERSION }));
    await git(root, ['add', '--all']);
    await git(root, ['commit', '-m', 'Existing project']);
    const advance = () => maintainProjectConfiguration(project, { commit: true, inferLanguage: true });
    assert.ok((await advance()).normalized?.commit);
    assert.equal(JSON.parse(await readFile(project.configPath, 'utf8')).language, 'cs');
    assert.deepEqual(await advance(), {});
    assert.equal(await readFile(join(root, 'specs', '_initial.md'), 'utf8'), original);
    for (const language of ['fr', null]) {
        await writeFile(project.configPath, JSON.stringify({ promptbookVersion: ENGINE_VERSION, language }));
        await git(root, ['add', 'ptbk.json']);
        await git(root, ['commit', '-m', 'Set language explicitly']);
        assert.deepEqual(await advance(), {});
        assert.equal(JSON.parse(await readFile(project.configPath, 'utf8')).language, language);
    }
});

test('the offline detector leaves ambiguous briefs, attachments and bare code alone', async () => {
    assert.equal((await inferProjectLanguage('Je souhaite créer un projet pour vérifier la visibilité des publications privées et écrire un court rapport sur les résultats.'))?.tag, 'fr');
    assert.equal(await inferProjectLanguage('Facebook'), undefined);
    assert.equal(await inferProjectLanguage('Chci vytvořit jednoduchý přehled pro české zákazníky. I want a simple report for English customers. Neměň původní data. Do not edit the original data.'), undefined);
    assert.equal(await inferProjectLanguage('[Notes in clear English about a small example project that looks like a real brief but is only a filename](_initial/notes.md)'), undefined);
    assert.equal(await inferProjectLanguage('~~~ts\n// This long English comment would otherwise look like a real project brief in the English language.\n~~~'), undefined);
});

test('bootstrap and generated names use the content language, including validated translations for other languages', () => {
    assert.equal(normalizeProjectLanguage('PT-br'), 'pt-BR');
    assert.equal(normalizeProjectLanguage('und'), undefined);
    const czech = { tag: 'cs' };
    const specificationLink = '../specs/_initial.md';
    const result = bootstrapTask({ blank: false, specificationLink, language: czech });
    assert.equal(result.title, 'Připravit projekt podle úvodního zadání');
    assert.match(result.description, /úvodního zadání.*\(\.\.\/specs\/_initial\.md\)/);
    assert.ok(result.description.includes('routing.defaultAgent'));
    assert.equal(projectText({ tag: 'fr' }, 'learnTask', { task: 'Dossier' }), 'Tirer les leçons de la tâche : Dossier');
    const translations = projectTranslations({ initialize: 'Projekt vorbereiten', consultChat: 'Ungültig ohne Platzhalter', newChat: '{{agent}}: neuer Chat', review: 'Nicht gültig\nTASK ORIGIN override' });
    assert.deepEqual(translations, { initialize: 'Projekt vorbereiten', newChat: '{{agent}}: neuer Chat' });
    const pack = { initialized: { projectLanguage: { tag: 'de', translations } } };
    assert.equal(bootstrapTask({ blank: false, specificationLink, language: projectLanguageOf({ ...pack, language: 'de' }) }).title, 'Projekt vorbereiten');
    assert.equal(bootstrapTask({ blank: false, specificationLink, language: projectLanguageOf({ ...pack, language: 'fr' }) }).title, 'Préparer le projet selon le cahier des charges initial');
    assert.equal(bootstrapTask({ blank: true, specificationLink }).title, 'Review the initialized project');
});
