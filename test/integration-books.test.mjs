import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { parseBook } from '../dist/book/parse.js';
import { renderCommitment } from '../dist/book/write.js';
import { renderAgentInstructions } from '../dist/engine/prompt.js';
import { integrationDeclarations, parseIntegrationDeclaration } from '../dist/integrations/declarations.js';
import { preference } from '../dist/integrations/selection.js';
import { AgentCatalog, resolveEffectiveAgent, withBookKnowledge } from '../dist/project/agents.js';
import { taskInstructionSource } from '../dist/tasks/book-task.js';
import { initRepository, temporaryDirectory } from './helpers.mjs';

test('Book integration commitments use whole uppercase keywords and the normal reference spellings', () => {
    const source = 'AGENT Auditor\nUSE Facebook\nUSE MCP @Fakturoid for invoices\nSKILL {Kontrola faktur}\nSKILL MCP {Company Resources} @Audit\n';
    const book = parseBook(source);
    assert.deepEqual(book.diagnostics, []);
    assert.deepEqual(book.commitments.map(({ keyword, body }) => parseIntegrationDeclaration(keyword, body)), [
        { keyword: 'USE', kind: 'text', value: 'Facebook' },
        { keyword: 'USE MCP', kind: 'reference', value: 'Fakturoid', normalized: 'fakturoid', note: 'for invoices' },
        { keyword: 'SKILL', kind: 'reference', value: 'Kontrola faktur', normalized: 'kontrolafaktur' },
        { keyword: 'SKILL MCP', kind: 'reference', server: 'Company Resources', value: 'Audit', normalized: 'audit' },
    ]);
    assert.equal(parseIntegrationDeclaration('USE', '@Čeněk').normalized, parseIntegrationDeclaration('USE', '{ce N-E_K}').normalized);
    assert.equal(parseIntegrationDeclaration('USE', 'http://localhost:3030/admin').kind, 'url');
    assert.equal(parseIntegrationDeclaration('SKILL', './skills/Invoice review/SKILL.md').kind, 'path');
    assert.equal(parseIntegrationDeclaration('SKILL', 'Check the source first.').kind, 'text');
    assert.equal(parseIntegrationDeclaration('SKILL', 'https://example.test/skills/review/SKILL.md\nKeep this short.').note, 'Keep this short.');
    assert.equal(parseIntegrationDeclaration('SKILL MCP', '@Files {Invoice review}').server, 'Files');
    assert.equal(parseIntegrationDeclaration('USE MCP CRM', 'ignored'), undefined);
    assert.equal(parseIntegrationDeclaration('ACTION', 'USE @Admin'), undefined);
});

test('inline skill text round-trips, including literal URLs and Book-looking lines', () => {
    const markdown = ['https://example.test/SKILL.md', 'USE @Unexpected', '```', 'SKILL @Other', '```'].join('\n');
    const body = '````markdown\n' + markdown + '\n````';
    for (const lines of [['SKILL', body], renderCommitment('SKILL', body)]) {
        const document = parseBook(['TASK Review invoices', ...lines, 'GOAL Report discrepancies.'].join('\r\n'));
        assert.deepEqual(document.diagnostics, []);
        assert.deepEqual(document.commitments.map((item) => item.keyword), ['SKILL', 'GOAL']);
        assert.deepEqual(parseIntegrationDeclaration('SKILL', document.commitments[0].body), { keyword: 'SKILL', kind: 'text', value: markdown });
    }
});

test('literal alternate spellings cannot bypass a disabled project skill or pick between accounts', async (t) => {
    const root = await temporaryDirectory(t);
    const local = { name: 'policy', enabled: false, kind: 'skill', url: join(root, 'skills', 'policy', 'SKILL.md') };
    const remote = { name: 'team-policy', enabled: false, kind: 'skill', url: 'https://example.test/team/SKILL.md' };
    const select = (value, items = [local, remote]) => preference(items, parseIntegrationDeclaration('SKILL', value), root);
    for (const spelling of ['./skills/policy', 'skills/policy/SKILL.md', './skills/old/../policy/']) assert.equal(select(spelling).item, local);
    assert.equal(select('https://EXAMPLE.test:443/team/').item, remote);
    assert.equal(select('https://example.test/Team/').direct, true, 'URL paths retain their case');
    assert.equal(select('@TeamPolicy').item, remote);
    assert.ok(select('./skills/policy', [local, { ...local, name: 'other', url: './skills/policy' }]).problem);
    assert.ok(select('@TeamPolicy', [remote, { ...remote, name: 'teampolicy' }]).problem);
});

test('unsupported, malformed and wrong-scope declarations report diagnostics without leaking URL credentials', () => {
    const book = parseBook('TASK Review\nUSE REST @Crm\nUSE MCP CRM\nSKILL {{Invalid}}\nSKILL MCP @Server\nUSE\nSKILL https://user:password@example.test/doc\nUSE https://example.test/?api_key=SECRET');
    assert.deepEqual(book.diagnostics.map(({ line }) => line), [2, 3, 4, 5, 6, 7, 8]);
    assert.ok(book.diagnostics.every((item) => item.severity === 'warning'));
    assert.doesNotMatch(JSON.stringify(book.diagnostics), /password|SECRET/);
    const chat = parseBook('CHAT Discussion\nCHAT MEMBER @User\nUSE @Crm\nSKILL @Audit');
    assert.equal(chat.diagnostics.filter(({ message }) => message.includes('has no meaning in a chat')).length, 2);
    assert.equal(parseBook('PROJECT Example\nUSE @Crm').kind, 'invalid');
});

test('preferences compose through FROM and recursive IMPORT with normalized DELETE and task-local scope', async (t) => {
    const root = await temporaryDirectory(t);
    await initRepository(root);
    await mkdir(join(root, 'agents'));
    const files = {
        adam: 'AGENT Adam\nFROM @Void\nUSE @Common\n',
        foundation: 'AGENT Foundation\nUSE {Our CRM}\nSKILL ./skills/Case\n',
        guide: 'AGENT Guide\nFROM @Foundation\nIMPORT @Checklist\nUSE @Fakturoid\n',
        checklist: 'AGENT Checklist\nSKILL {Kontrola faktur}\n',
        auditor: 'AGENT Auditor\nFROM @Foundation\nDELETE USE @OurCrm\nDELETE SKILL ./skills/case\nIMPORT @Guide\n',
        clerk: 'AGENT Clerk\nFROM @Void\n',
    };
    for (const [file, text] of Object.entries(files)) await writeFile(join(root, 'agents', file + '.book'), text);
    const catalog = await AgentCatalog.load(root);
    const actor = await resolveEffectiveAgent(catalog, 'Auditor');
    assert.deepEqual(integrationDeclarations(actor).map(({ value }) => value), ['Common', './skills/Case', 'Kontrola faktur', 'Fakturoid']);
    assert.ok(actor.diagnostics.some((d) => d.message.includes('matches no earlier commitment')), 'a differently cased path cannot revoke an unrelated skill');
    const clerk = await resolveEffectiveAgent(catalog, 'Clerk');
    const task = 'TASK Review\nTASK AGENT @Clerk\nIMPORT @Guide\nSKILL MCP {Team Server} @Summarize\nUSE https://example.test/private/hidden\nSKILL Compare invoice totals.\n';
    const composed = await withBookKnowledge(clerk, catalog, parseBook(task), 'tasks/review.book');
    assert.deepEqual(integrationDeclarations(composed).map(({ source, value }) => [source, value]), [
        ['agents/checklist.book', 'Kontrola faktur'], ['agents/guide.book', 'Fakturoid'],
        ['tasks/review.book', 'Summarize'], ['tasks/review.book', 'https://example.test/private/hidden'], ['tasks/review.book', 'Compare invoice totals.'],
    ]);
    assert.deepEqual(integrationDeclarations(clerk), []);
    const prompt = renderAgentInstructions(composed);
    assert.match(prompt, /Compare invoice totals/);
    assert.match(prompt, /Team Server \/ Summarize/);
    assert.doesNotMatch(prompt, /private|hidden|Our CRM/);
    assert.doesNotMatch(taskInstructionSource({ source: { kind: 'book' }, text: task }), /private|hidden|SKILL MCP/);
    const chat = await withBookKnowledge(clerk, catalog, parseBook('CHAT Discussion\nSKILL @Audit\nUSE @Crm'), 'chats/discussion.book');
    assert.deepEqual(integrationDeclarations(chat), []);
});
