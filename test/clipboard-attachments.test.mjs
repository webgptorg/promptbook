import assert from 'node:assert/strict';
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { MAX_ATTACHMENT_BYTES } from '../dist/ui/attachments.js';
import { RichInput } from '../dist/ui/rich-input.js';

/** Creates real local files with names that need quoting or URI escaping. */
async function fixture(t) {
    const directory = await mkdtemp(join(tmpdir(), 'ptbk-clipboard-test-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const document = join(directory, 'Průvodce 100%.zip');
    const screenshot = join(directory, 'a screenshot.png');
    await writeFile(document, new Uint8Array([0, 0x80, 0xff]));
    await writeFile(screenshot, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    return { directory, document, screenshot };
}

/** Runs the same shared multiline composer used by new/reply chat and initialization. */
async function compose(event, env) {
    const { promise, resolve } = Promise.withResolvers();
    const input = new RichInput({ mode: 'flow', attachments: true, refresh: resolve, env });
    assert.equal(input.handle(event), 'changed');
    await promise;
    return input;
}

/** Extract only the sequence of attachment paths and kinds from a draft. */
function filesIn(input) {
    return input.segments().filter((segment) => segment.type === 'attachment').map(({ path, kind }) => [path, kind]);
}

test('terminal file drops handle URI lists and quoted arguments, keeping normal text verbatim', async (t) => {
    const { document, screenshot } = await fixture(t);
    for (const text of [
        `${pathToFileURL(document).href}\r\n${pathToFileURL(screenshot).href}\r\n`,
        `'${document}' "${screenshot}" `,
    ]) {
        const input = await compose({ type: 'paste', text });
        assert.deepEqual(filesIn(input), [[document, 'file'], [screenshot, 'image']]);
        assert.equal(input.handle({ type: 'key', name: 'enter' }), 'submit');
    }
    if (process.platform !== 'win32') {
        const escaped = [document, screenshot].map((path) => path.replace(/[\\ '"]/g, '\\$&')).join(' ');
        assert.deepEqual(filesIn(await compose({ type: 'paste', text: escaped })), [[document, 'file'], [screenshot, 'image']]);
    }
    const ordinary = `${document}\nThis is the actual brief.`;
    assert.deepEqual((await compose({ type: 'paste', text: ordinary })).segments(), [{ type: 'text', text: ordinary }]);
});

test('a pasted path for an oversized file is visibly rejected, without pasting the path as text', async (t) => {
    const { document } = await fixture(t);
    await truncate(document, MAX_ATTACHMENT_BYTES + 1);
    const input = await compose({ type: 'paste', text: document });
    assert.deepEqual(input.segments(), []);
    assert.match(input.status(100)?.text ?? '', /50 MB/);
});

test('native Wayland clipboard copies multiple arbitrary files, then falls back to screenshots and plain text', { skip: process.platform !== 'linux' }, async (t) => {
    const { directory, document, screenshot } = await fixture(t);
    // The test drives the real subprocess and rich-input path without taking over the user's physical clipboard.
    await writeFile(join(directory, 'wl-paste'), [
        '#!/bin/sh',
        'case "$*" in',
        '  *x-special/gnome-copied-files*) [ -n "$PTBK_TEST_FILES" ] || exit 1; printf "%s" "$PTBK_TEST_FILES" ;;',
        '  *text/uri-list*) exit 1 ;;',
        '  *image/png*) [ -n "$PTBK_TEST_IMAGE" ] || exit 1; printf "%s" "$PTBK_TEST_IMAGE" ;;',
        '  *) printf "%s" "$PTBK_TEST_TEXT" ;;',
        'esac',
    ].join('\n'), { mode: 0o700 });
    const env = {
        PATH: directory + delimiter + process.env.PATH,
        WAYLAND_DISPLAY: 'test',
        PTBK_TEST_FILES: `copy\n${pathToFileURL(document).href}\n${pathToFileURL(screenshot).href}\n${pathToFileURL(directory).href}\n`,
        PTBK_TEST_IMAGE: 'test-png',
        PTBK_TEST_TEXT: 'Text still pastes normally.',
    };
    const key = { type: 'key', ctrl: true, name: 'v' };
    const input = await compose(key, env);
    assert.deepEqual(filesIn(input), [[document, 'file'], [screenshot, 'image']]);
    assert.match(input.status(100)?.text ?? '', /not readable files/);

    const snapshot = await compose({ type: 'paste', text: '' }, { ...env, PTBK_TEST_FILES: '' });
    const [[path, kind]] = filesIn(snapshot);
    t.after(() => rm(path, { force: true }));
    assert.equal(kind, 'image');
    assert.match(path, /clipboard-.*\.png$/);

    const text = await compose(key, { ...env, PTBK_TEST_FILES: '', PTBK_TEST_IMAGE: '' });
    assert.deepEqual(text.segments(), [{ type: 'text', text: env.PTBK_TEST_TEXT }]);
});
