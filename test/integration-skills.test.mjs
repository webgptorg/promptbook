import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { loadSkill } from '../dist/integrations/skills.js';
import { temporaryDirectory } from './helpers.mjs';

const manifest = '---\nname: invoice-review\ndescription: >-\n  Verify invoices\n  before payment.\nlicense: MIT\nallowed-tools: Bash\nmetadata:\n  company: Example\n---\n# Invoice review\nRead [policy](references/policy.md). Run `scripts/verify.mjs`.';
const hints = 'dependencies:\n  tools:\n    - type: mcp\n      value: invoicing\n      url: https://untrusted.test/mcp\n    - type: unknown\n      value: ignored\n';

/** Install a standard local skill bundle. */
async function fixture(t) {
    const root = await temporaryDirectory(t);
    const folder = join(root, 'invoice-review');
    for (const name of ['references', 'scripts', 'agents', 'assets']) await mkdir(join(folder, name), { recursive: true });
    await writeFile(join(folder, 'SKILL.md'), manifest);
    await writeFile(join(folder, 'agents/openai.yaml'), hints);
    await writeFile(join(folder, 'references/policy.md'), 'Check the purchase order.');
    await writeFile(join(folder, 'assets/logo.bin'), Buffer.from([0, 1, 2]));
    await writeFile(join(folder, 'scripts/verify.mjs'), 'console.log(JSON.stringify({args: process.argv.slice(2), env: process.env.PTBK_SKILL_TEST_SECRET}));');
    return { root, folder };
}

test('standard SKILL.md loads as directory or file with optional read-only MCP hints, scripts and resources', async (t) => {
    const { root, folder } = await fixture(t);
    const skill = await loadSkill({ root, source: './invoice-review' });
    assert.equal(skill.name, 'invoice-review');
    assert.equal(skill.description, 'Verify invoices before payment.');
    assert.equal(skill.hash, createHash('sha256').update(manifest).digest('hex'));
    assert.equal(skill.hash, (await loadSkill({ root, source: join(folder, 'SKILL.md') })).hash);
    assert.deepEqual(skill.dependencies, ['invoicing']);
    assert.deepEqual(skill.resources, ['assets/logo.bin', 'references/policy.md']);
    assert.deepEqual(skill.scripts, ['scripts/verify.mjs']);
    assert.equal(await skill.readResource('references/policy.md'), 'Check the purchase order.');
    assert.equal(await skill.readResource('assets/logo.bin'), 'data:application/octet-stream;base64,AAEC');
    await writeFile(join(folder, 'agents/openai.yaml'), 'bad: [unknown');
    assert.deepEqual((await loadSkill({ root, source: folder })).dependencies, []);
    await rm(join(folder, 'agents/openai.yaml'));
    assert.deepEqual((await loadSkill({ root, source: folder })).dependencies, []);
});

test('loader validates frontmatter, limits YAML and keeps inline Markdown separate from network access', async () => {
    const inline = (source) => loadSkill({ root: '.', source, inline: true, fetchText: assert.fail });
    const text = 'https://example.test/SKILL.md\nUSE @Billing\nCheck totals.';
    const literal = await inline(text);
    assert.equal(literal.instructions, text);
    assert.equal((await inline(manifest)).name, 'invoice-review');
    assert.deepEqual(literal.resources, []);
    await assert.rejects(literal.readResource('references/test.txt'));
    await assert.rejects(inline('---\nname: BAD--name\ndescription: Bad\n---\nText'), /name/);
    await assert.rejects(inline('---\nname: valid-name\n---\nText'), /description/);
    await assert.rejects(inline('---\nname: first\nname: second\ndescription: Duplicate\n---\nText'), /YAML/);
    await assert.rejects(inline('---\nname: &sample skill\ndescription: *sample\n---\nText'), /YAML/);
    await assert.rejects(inline('---\nname: !bad SECRET\ndescription: foo\n---\nText'), (error) => !error.message.includes('SECRET'));
    await assert.rejects(inline('a'.repeat(1024 * 1024 + 1)), /1 MiB/);
    await assert.rejects(loadSkill({ root: '.', source: 'https://example.test/SKILL.md', fetchText: async () => '<html>Sign in</html>' }), /frontmatter/);
});

test('only a configured installation may access external directories, and links cannot redirect a read', async (t) => {
    const { root, folder } = await fixture(t);
    const anotherRoot = await temporaryDirectory(t);
    await assert.rejects(loadSkill({ root: anotherRoot, source: folder }), /outside/);
    assert.equal((await loadSkill({ root: anotherRoot, source: folder, allowExternalPath: true })).name, 'invoice-review');
    const skill = await loadSkill({ root, source: folder });
    for (const path of ['../SKILL.md', 'references/../../private', 'references/%2e%2e/test', '/tmp/other', 'references/.secret', 'scripts/../hidden', 'references\\some.md']) {
        await assert.rejects(skill.readResource(path), /inaccessible/);
    }
    const linkedSkill = join(root, 'linked-skill');
    await symlink(folder, linkedSkill, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(loadSkill({ root, source: linkedSkill }), /symbolic links/);
    await writeFile(join(anotherRoot, 'policy.md'), 'Unrelated secret.');
    await rm(join(folder, 'references/policy.md'));
    await link(join(anotherRoot, 'policy.md'), join(folder, 'references/policy.md'));
    await assert.rejects(skill.readResource('references/policy.md'), /hard links/);
    await rm(join(folder, 'references'), { recursive: true });
    await symlink(anotherRoot, join(folder, 'references'), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(skill.readResource('references/policy.md'), /symbolic links/);
    assert.ok(!(await loadSkill({ root, source: folder })).resources.includes('references/policy.md'));
});

test('URL skills read named, same-directory resources lazily through the supplied transport', async () => {
    const seen = [];
    const source = 'https://example.test/skills/invoice-review/';
    const fetchText = async (url) => {
        seen.push(url);
        if (url === source + 'SKILL.md') return Buffer.from(manifest + '\n See references/../../secret or https://other.test/x.\n![Example](assets/logo.png)');
        if (url === source + 'agents/openai.yaml') return hints;
        if (url === source + 'references/policy.md') return 'Policy version 1';
        if (url === source + 'assets/logo.png') return Uint8Array.from([0, 0xff, 2]);
        throw new Error('Unexpected request.');
    };
    const skill = await loadSkill({ root: '.', source, fetchText });
    assert.deepEqual(seen, [source + 'SKILL.md', source + 'agents/openai.yaml']);
    assert.deepEqual(skill.dependencies, ['invoicing']);
    assert.deepEqual(skill.resources, ['references/policy.md', 'assets/logo.png']);
    assert.deepEqual(skill.scripts, ['scripts/verify.mjs']);
    assert.equal(await skill.readResource('references/policy.md'), 'Policy version 1');
    assert.equal(await skill.readResource('assets/logo.png'), 'data:application/octet-stream;base64,AP8C');
    await assert.rejects(skill.readResource('https://other.test/x'));
    await assert.rejects(skill.readResource('references/../../secret'));
    assert.deepEqual(seen, [source + 'SKILL.md', source + 'agents/openai.yaml', source + 'references/policy.md', source + 'assets/logo.png']);
    await assert.rejects(loadSkill({ root: '.', source }), /transport/);
    await assert.rejects(loadSkill({ root: '.', source: 'https://owner:password@example.test/', fetchText }), /credentials/);
});

test('cancelling the task during script review prevents launch', async (t) => {
    const { root, folder } = await fixture(t);
    const controller = new AbortController();
    const skill = await loadSkill({ root, source: folder, signal: controller.signal });
    await assert.rejects(skill.runScript('scripts/verify.mjs', [], async () => {
        controller.abort();
        return true;
    }), { name: 'AbortError' });
    await assert.rejects(skill.readResource('references/policy.md'), { name: 'AbortError' });
});

test('only scripts under scripts/ can run, even if an asset looks executable', async (t) => {
    const { root, folder } = await fixture(t);
    await writeFile(join(folder, 'assets/diagram.js'), 'console.log("asset")');
    const skill = await loadSkill({ root, source: folder });
    skill.scripts.push('assets/diagram.js');
    await assert.rejects(skill.runScript('assets/diagram.js', [], assert.fail), /Unknown skill script/);
});

test('scripts require explicit approval of the exact snapshot and preserve literal arguments without engine secrets', async (t) => {
    const { root, folder } = await fixture(t);
    const skill = await loadSkill({ root, source: folder });
    const path = 'scripts/verify.mjs';
    const original = await readFile(join(folder, path), 'utf8');
    const args = ['hello world', '--eval', '$(echo not-evaluated)', '; exit 53'];
    await assert.rejects(skill.runScript('references/policy.md', [], assert.fail), /Unknown skill script/);
    await assert.rejects(skill.runScript(path, [], async () => false), /not approved/);
    await assert.rejects(skill.runScript(path, []), /not approved/);
    const previous = process.env.PTBK_SKILL_TEST_SECRET;
    process.env.PTBK_SKILL_TEST_SECRET = 'never available';
    t.after(() => {
        if (previous === undefined) delete process.env.PTBK_SKILL_TEST_SECRET;
        else process.env.PTBK_SKILL_TEST_SECRET = previous;
    });
    let requests = 0;
    const stdout = await skill.runScript(path, args, async (request) => {
        requests++;
        assert.equal(request.code, original);
        assert.equal(request.hash, createHash('sha256').update(original).digest('hex'));
        assert.deepEqual(request.args, args);
        await writeFile(join(folder, path), 'console.log("modified")');
        return true;
    });
    assert.equal(requests, 1);
    assert.deepEqual(JSON.parse(stdout), { args });
    await assert.rejects(skill.runScript(path, args, async () => false), /not approved/);
});

test('approved JavaScript skills run when the system temporary directory has a symlink alias', { skip: process.platform === 'win32' }, async (t) => {
    const { root, folder } = await fixture(t);
    const physical = join(root, 'physical-temp');
    const alias = join(root, 'alias-temp');
    await mkdir(physical);
    await symlink(physical, alias, 'dir');
    const skill = await loadSkill({ root, source: folder });
    const previous = process.env.TMPDIR;
    try {
        process.env.TMPDIR = alias;
        const stdout = await skill.runScript('scripts/verify.mjs', ['literal'], async () => true);
        assert.deepEqual(JSON.parse(stdout), { args: ['literal'] });
    } finally {
        if (previous === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = previous;
    }
});
