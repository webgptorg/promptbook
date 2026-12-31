import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import test from 'node:test';
import { parseBook } from '../dist/book/parse.js';
import { highlightBook } from '../dist/book/highlight.js';

/** Check repository links offline, including absolute URLs used by the npm renderer. */
const root = new URL('../', import.meta.url);

test('the README quickstart, documentation and artwork resolve in the checkout', async () => {
    const readme = await readFile(new URL('README.md', root), 'utf8');
    assert.match(readme, /href="#quickstart"/);
    assert.match(readme, /^## Quickstart\r?$/m);
    assert.ok(readme.includes('npm install --global ptbk'));
    const links = [...readme.matchAll(/(?:\]\(|(?:href|src|srcset)=")([^"\s)]+)/g)];
    const targets = new Set(links.map(([, target]) => target));
    assert.ok(targets.has('https://www.ptbk.io/en#discovery'));
    assert.ok(targets.has('https://www.ptbk.io/en/srovnani'));
    for (const [, target] of links) {
        if (target.startsWith('#')) continue;
        const url = new URL(target);
        assert.equal(url.protocol, 'https:', target);
        const file = url.pathname.match(/^\/webgptorg\/promptbook\/(?:blob\/)?(?:main|[a-f0-9]{40})\/(.+)$/);
        if (!file || !['github.com', 'raw.githubusercontent.com'].includes(url.hostname)) continue;
        const local = new URL(file[1], root);
        const info = await stat(local);
        assert.ok(info.isFile() && info.size > 0, target);
        if (url.hash) {
            const markdown = await readFile(local, 'utf8');
            const headings = [...markdown.matchAll(/^#+ (.+)$/gm)].map(([, heading]) => heading.toLowerCase().replaceAll(' ', '-'));
            assert.ok(headings.includes(url.hash.slice(1)), target);
        }
    }
});

test('the copyable README Book matches its source and uses recognized syntax', async () => {
    const readme = await readFile(new URL('README.md', root), 'utf8');
    const source = await readFile(new URL('design/readme/receipts.book', root), 'utf8');
    const example = readme.match(/```book\r?\n([\s\S]*?)```/);
    assert.ok(example, 'Missing copyable Book example');
    assert.equal(example[1].trim(), source.trim());
    assert.deepEqual(parseBook(source).diagnostics, []);
    assert.ok(!highlightBook(source).some(span => span.kind === 'unknown'));
    assert.ok(readme.includes('/design/readme/receipts.png'));
});
