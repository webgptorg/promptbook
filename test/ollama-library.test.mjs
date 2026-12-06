import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { inferenceRegistryDirectory } from '../dist/inference/host.js';
import { ollamaPublisher, parseOllamaLibrary, parseOllamaLibraryTags, readOllamaLibrary } from '../dist/inference/ollama-library.js';
import { customOllamaModels, describeLocalModelOption, estimatedSelectedDownload, localModelChoiceId, localModelPicker } from '../dist/inference/picker.js';
import { temporaryDirectory } from './helpers.mjs';

/** A small excerpt of the structure the public library renders in each model card. */
function card(name, description, badges = ['tools']) {
    return '<li><a href="/library/' + name + '"><h2>' + name + '</h2><p>' + description + '</p>'
        + badges.map((badge) => '<span>' + badge + '</span>').join('')
        + '<span title="Dec 3, 2026 8:00 PM UTC">updated</span></a></li>';
}

/** The HTML variant row with the downloadable size and manifest digest in the anchor. */
function row(name, size, digest, input = 'Text input', context = '32K') {
    return '<a href="/library/' + name + '"><span>' + name + '</span><span class="font-mono">' + digest
        + '</span> • ' + size + ' • ' + context + ' context window • <span>' + input + '</span></a>';
}

test('Ollama library discovers new general-purpose families and excludes specialist, cloud, and unknown-purpose results', () => {
    const html = [
        card('qwen9.5', 'A new Qwen release', ['vision', 'tools', '4b']),
        card('ministral-7', 'A new Ministral release'),
        card('gemma9', 'A new Gemma release'),
        card('new-general-model', 'A general-purpose language model'),
        card('unknown-model', 'A coding system'),
        card('medgemma5', 'A specialized medical model'),
        card('qwen9-coder', 'A general-purpose coding model'),
        card('qwen9-embed', 'Text embeddings'),
        card('qwen9-cloud', 'A hosted API'),
        card('decision-model', 'A general-purpose classifier', ['decision', 'tools']),
        card('phi7', 'A general model without tools', []),
    ].join('');
    const families = parseOllamaLibrary(html);
    assert.deepEqual(families.map((item) => item.name), ['qwen9.5', 'ministral-7', 'gemma9', 'new-general-model']);
    assert.deepEqual(families.map((item) => ollamaPublisher(item.name)?.region), ['China', 'Europe', 'USA', undefined]);
    assert.equal(families[0].smallestParameters, 4);
    assert.ok(families[0].updatedAt > 0);
});

test('Ollama library parses explicit local text tags and sizes, deduplicating identical weights', () => {
    const family = { name: 'qwen9.5', updatedAt: 123 };
    const html = [
        row('qwen9.5:latest', '2.5GB', 'a'.repeat(12)),
        row('qwen9.5:4b', '2.5GB', 'a'.repeat(12)),
        row('qwen9.5:4b-q4_K_M', '2.5GB', 'a'.repeat(12)),
        row('qwen9.5:4b-q8_0', '4.1GB', 'b'.repeat(12)),
        row('qwen9.5:4b-cloud', '2.5GB', 'c'.repeat(12)),
        row('qwen9.5:4b-audio', '1.2GB', 'd'.repeat(12), 'Audio input'),
        row('qwen9.5:1b', '850MB', 'e'.repeat(12)),
        row('other:1b', '850MB', 'f'.repeat(12)),
    ].join('');
    assert.deepEqual(parseOllamaLibraryTags(family, html), [
        { model: 'qwen9.5:4b', downloadBytes: 2.5e9, digest: 'a'.repeat(12), updatedAt: 123, quantization: 'Q4_K_M', contextTokens: 32e3 },
        { model: 'qwen9.5:4b-q8_0', downloadBytes: 4.1e9, digest: 'b'.repeat(12), updatedAt: 123, quantization: 'Q8_0', contextTokens: 32e3 },
        { model: 'qwen9.5:1b', downloadBytes: 850e6, digest: 'e'.repeat(12), updatedAt: 123, contextTokens: 32e3 },
    ]);
    assert.deepEqual(customOllamaModels('qwen9.5:4b-q4_K_M, publisher/custom'), ['qwen9.5:4b-q4_K_M', 'publisher/custom:latest']);
    assert.equal(customOllamaModels('https://example.test/unsafe'), undefined);
    assert.equal(customOllamaModels('qwen9.5:cloud-fast'), undefined);
});

test('Ollama library refreshes across releases, reuses fresh metadata, and keeps stale data on a failed refresh', async (t) => {
    const root = await temporaryDirectory(t);
    const env = { ...process.env, PTBK_HOME: root };
    const cache = join(inferenceRegistryDirectory(env), 'ollama-library-v1.json');
    let family = 'qwen9';
    let requests = 0;
    const fetcher = async (url, opts) => {
        requests++;
        assert.equal(opts.redirect, 'error');
        const html = url === 'https://ollama.com/library' ? card(family, 'A general-purpose model')
            : url === 'https://ollama.com/library/' + family + '/tags' ? row(family + ':4b', '2.5GB', 'a'.repeat(12)) : '';
        return new Response(html, { status: html ? 200 : 404, headers: { 'content-type': 'text/html' } });
    };
    const first = await readOllamaLibrary(env, { fetcher });
    assert.deepEqual(first.map((item) => item.model), ['qwen9:4b']);
    assert.equal(requests, 2);
    assert.deepEqual(await readOllamaLibrary(env, { fetcher }), first);
    assert.equal(requests, 2, 'opening another project does not re-fetch fresh catalog metadata');
    const ageCache = async () => {
        const value = JSON.parse(await readFile(cache, 'utf8'));
        await writeFile(cache, JSON.stringify({ ...value, savedAt: Date.now() - 24 * 60 * 60 * 1000 }));
    };
    await ageCache();
    assert.deepEqual(await readOllamaLibrary(env, { fetcher: async () => { throw new Error('offline'); } }), first);
    family = 'qwen10.1';
    assert.deepEqual((await readOllamaLibrary(env, { fetcher })).map((item) => item.model), ['qwen10.1:4b']);
});

test('a 6.4 GB host gets varied downloadable options, reuses installed weights and never advertises size as a capability test', () => {
    const hardware = { platform: 'linux', architecture: 'x64', cpuCount: 4, totalMemoryBytes: 6.4e9, freeMemoryBytes: 4e9,
        freeDiskBytes: 25e9, accelerator: { kind: 'none' }, inferenceMemoryBytes: 6.4e9, summary: '6.4 GB RAM' };
    const models = [{ id: 'mistral:existing', digest: 'f'.repeat(64), installed: true, locality: 'local', tools: true, sizeBytes: 2e9 }];
    const discovery = { hardware, harnesses: [], runtimes: [{ variant: 'OLLAMA', observation: { onEngineHost: true, running: true, models } }] };
    const tags = [
        { model: 'qwen9:4b', downloadBytes: 2.5e9, digest: 'a'.repeat(12) },
        { model: 'ministral-7:3b', downloadBytes: 3e9, digest: 'b'.repeat(12) },
        { model: 'gemma9:e2b', downloadBytes: 2.1e9, digest: 'c'.repeat(12) },
        { model: 'qwen9:30b', downloadBytes: 19e9, digest: 'd'.repeat(12) },
        { model: 'mistral:already-here', downloadBytes: 2e9, digest: 'f'.repeat(12) },
    ].map((item) => ({ ...item, updatedAt: Date.now() }));
    const first = localModelPicker(discovery, 'OLLAMA', tags);
    assert.deepEqual(first.initial, [localModelChoiceId({ runtime: 'OLLAMA', model: 'mistral:existing' })]);
    assert.match(describeLocalModelOption(first.suggested), /0 GB/);
    const picks = first.options.filter((item) => item.source === 'library');
    assert.deepEqual(new Set(picks.map((item) => ollamaPublisher(item.selection.model)?.region)), new Set(['China', 'Europe', 'USA']));
    assert.equal(picks.length, 3, 'neither the giant model nor an alias for already installed weights is offered');
    assert.ok(picks.every((item) => /checked during setup/.test(describeLocalModelOption(item))));
    assert.deepEqual(estimatedSelectedDownload(picks.map((item) => item.selection)), { bytes: 7.6e9, unknown: false });
    assert.equal(localModelPicker({ ...discovery, hardware: { ...hardware, freeDiskBytes: 1e9 } }, 'OLLAMA', tags).options.length, 1);
    const unavailable = { ...discovery, runtimes: [{ variant: 'OLLAMA', observation: { onEngineHost: true, problem: 'missing' } }] };
    assert.equal(localModelPicker(unavailable, 'OLLAMA', tags).options.length, 0, 'no suggested downloads without a usable runtime or installer');
});
