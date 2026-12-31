import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Compare a local tarball or registry install with the README of the release checkout, allowing Windows line endings. */
export async function verifyInstalledReadme(project) {
    const [source, installed] = await Promise.all([
        readFile(new URL('../README.md', import.meta.url), 'utf8'),
        readFile(join(project, 'node_modules', 'ptbk', 'README.md'), 'utf8'),
    ]);
    assert.ok(installed.trim(), 'The installed ptbk README is empty.');
    assert.equal(installed.replaceAll('\r\n', '\n'), source.replaceAll('\r\n', '\n'), 'The installed ptbk README differs from the release checkout.');
}
