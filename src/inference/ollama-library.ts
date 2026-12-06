import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ensureDirectory, readJsonIfExists, writeJsonAtomic } from '../common/fs.js';
import { inferenceRegistryDirectory } from './host.js';

/** The public, Ollama-maintained library is discovery metadata, not a harness compatibility API. */
const LIBRARY = 'https://ollama.com/library';
/** Refresh independently from engine releases; keep the last useful list through temporary outages. */
const FRESH_MS = 12 * 60 * 60 * 1000;
/** Old sizes and tags are suggestions only, and eventually expire even when offline. */
const STALE_MS = 14 * 24 * 60 * 60 * 1000;
/** Bound combined network latency and untrusted HTML before parsing. */
const MAX_SCAN_MS = 18_000;
/** Public pages contain no weights. Read only as much HTML as the catalog is expected to need. */
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
/** Browse a mix of recent, popular and small families without crawling the entire site. */
const MAX_FAMILIES = 16;
/** Broad region of the model publisher, not the location of inference or of a download. @private ollama library */
export type PublisherRegion = 'Europe' | 'China' | 'USA';

/** A publisher we can name from a recognizable family in the official library. @private ollama library */
export type LibraryPublisher = { readonly name: string; readonly region: PublisherRegion };

/** A local downloadable variant advertised by the library, not proof it will work with Promptbook. @private ollama library */
export type OllamaLibraryTag = {
    readonly model: string;
    readonly downloadBytes: number;
    readonly digest: string;
    readonly updatedAt: number;
    readonly quantization?: string;
    readonly contextTokens?: number;
};

/** A family in the official library after the general-purpose and tool-use filters. @private ollama library */
export type OllamaLibraryFamily = { readonly name: string; readonly updatedAt: number; readonly smallestParameters?: number };

/** Known family prefixes classify publishers, not which releases/quantizations may be considered. */
const PUBLISHERS: ReadonlyArray<readonly [RegExp, LibraryPublisher]> = [
    [/^(?:ministral|mistral|mixtral|magistral)(?:[.\d-]|$)/, { name: 'Mistral AI', region: 'Europe' }],
    [/^qwen(?:[.\d-]|$)/, { name: 'Alibaba', region: 'China' }],
    [/^deepseek(?:[.\d-]|$)/, { name: 'DeepSeek', region: 'China' }],
    [/^glm(?:[.\d-]|$)/, { name: 'Z.ai', region: 'China' }],
    [/^mimo(?:[.\d-]|$)/, { name: 'Xiaomi', region: 'China' }],
    [/^gemma(?:[.\d-]|$)/, { name: 'Google', region: 'USA' }],
    [/^llama(?:[.\d-]|$)/, { name: 'Meta', region: 'USA' }],
    [/^gpt-oss(?:[.\d-]|$)/, { name: 'OpenAI', region: 'USA' }],
    [/^phi(?:[.\d-]|$)/, { name: 'Microsoft', region: 'USA' }],
    [/^granite(?:[.\d-]|$)/, { name: 'IBM', region: 'USA' }],
];

/** Official-library name/tag components; never treat HTML links as fetch targets. */
const FAMILY_NAME = /^[a-z0-9][a-z0-9._-]{0,79}$/;
/** Manual models may be namespaced, but are names, not URLs, shell input or network endpoints. @private ollama library */
export const OLLAMA_MODEL_ID = /^(?:[a-z0-9][a-z0-9._-]{0,79}\/)?[a-z0-9][a-z0-9._-]{0,79}(?::[a-z0-9][a-z0-9._-]{0,79})?$/i;

/** Cloud variants are not a local download even if they can appear in the same family. @private ollama library */
export function isOllamaCloudTag(model: string): boolean {
    return /(?:^|[:._-])cloud(?:$|[._-])/i.test(model);
}

/** Only claim an origin for known publishers on the official (un-namespaced) library. @private ollama library */
export function ollamaPublisher(model: string): LibraryPublisher | undefined {
    const family = model.split(':', 1)[0]!.toLowerCase();
    return PUBLISHERS.find(([pattern]) => pattern.test(family))?.[1];
}

/** Specialist models can be added explicitly, but don't belong in the general-purpose shortlist. */
function isSpecialist(name: string): boolean {
    return /(?:^|[.-])(?:coder|coding|code|embed(?:ding)?|ocr|rerank|guard|medic(?:al)?|math|safety|audio|speech|translat(?:e|ion)|decision)(?:[.\d-]|$)/i.test(name)
        || /^(?:codegemma|codellama|codestral|devstral|medgemma|medllama|shieldgemma|sailor)/i.test(name);
}

/** Parse only model cards and capability badges in the public library, without running any site code. @private ollama library */
export function parseOllamaLibrary(html: string): OllamaLibraryFamily[] {
    const families = new Map<string, OllamaLibraryFamily>();
    for (const match of html.matchAll(/<a\b[^>]*\shref=["']\/library\/([a-z0-9._-]+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi)) {
        const name = match[1]!;
        const card = match[2]!;
        if (!FAMILY_NAME.test(name) || isSpecialist(name) || isOllamaCloudTag(name)) continue;
        const badges = [...card.matchAll(/<span\b[^>]*>\s*([a-z0-9.]+)\s*<\/span\s*>/gi)].map((item) => item[1]!.toLowerCase());
        if (!badges.includes('tools') || badges.some((badge) => badge === 'embedding' || badge === 'decision')) continue;
        const description = card.match(/<p\b[^>]*>([^<]*)<\/p\s*>/i)?.[1] ?? '';
        if (!ollamaPublisher(name) && !/\b(?:general[- ]purpose|general (?:language|reasoning|tasks)|versatile|everyday (?:knowledge|tasks)|multilingual)\b/i.test(description)) continue;
        const updatedAt = [...card.matchAll(/\btitle=["']([^"']+)["']/gi)]
            .map((item) => item[1]!)
            .find((title) => /\b20\d{2}\b/.test(title) && /^(?:Updated )?[A-Z][a-z]+ \d{1,2}, /.test(title));
        const parameters = badges.flatMap((badge) => /^\d+(?:\.\d+)?b$/.test(badge) ? [Number(badge.slice(0, -1))] : []);
        families.set(name, { name, updatedAt: Date.parse(updatedAt?.replace(/^Updated /, '') ?? '') || 0,
            ...(parameters.length ? { smallestParameters: Math.min(...parameters) } : {}) });
    }
    return [...families.values()];
}

/** Parse sizes and digest prefixes from model rows, ignoring cloud-only tags and non-text variants. @private ollama library */
export function parseOllamaLibraryTags(family: OllamaLibraryFamily, html: string): OllamaLibraryTag[] {
    const tags = new Map<string, OllamaLibraryTag>();
    for (const match of html.matchAll(/<a\b[^>]*\shref=["']\/library\/([a-z0-9._-]+:[a-z0-9._-]+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi)) {
        const model = match[1]!;
        const tag = model.split(':')[1]!;
        const row = match[2]!.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ');
        if (!model.startsWith(family.name + ':') || !OLLAMA_MODEL_ID.test(model) || isOllamaCloudTag(model)
            || isSpecialist(tag) || /(?:^|-)base(?:-|$)/i.test(tag) || !/\btext\b/i.test(row)) continue;
        const size = row.match(/\b([0-9]+(?:\.[0-9]+)?)\s*(MB|GB|TB)\b/i);
        const digest = row.match(/\b[a-f0-9]{12,64}\b/i)?.[0];
        if (!size || !digest) continue;
        const downloadBytes = Math.round(Number(size[1]) * ({ MB: 1e6, GB: 1e9, TB: 1e12 }[size[2]!.toUpperCase()]!));
        if (!Number.isSafeInteger(downloadBytes) || downloadBytes <= 0) continue;
        const quantization = tag.match(/(?:^|-)([iq]q?\d+(?:_[a-z0-9]+)*|[bf]f?16|mxfp4)$/i)?.[1]?.toUpperCase();
        const context = row.match(/\b(\d+(?:\.\d+)?)\s*([KM])?\s+context window\b/i);
        const contextTokens = context && Number(context[1]) * (context[2]?.toUpperCase() === 'M' ? 1e6 : context[2]?.toUpperCase() === 'K' ? 1e3 : 1);
        tags.set(model, { model, downloadBytes, digest, updatedAt: family.updatedAt, ...(quantization ? { quantization } : {}),
            ...(contextTokens ? { contextTokens } : {}) });
    }
    // A named tag and its quantized alias often point to the exact same weights. Preserve the metadata without showing duplicates.
    const unique = new Map<string, OllamaLibraryTag>();
    for (const item of tags.values()) {
        const prior = unique.get(item.digest);
        const rank = (value: OllamaLibraryTag): number => (value.model.endsWith(':latest') ? 1000 : 0) + value.model.length;
        const tag = prior && rank(prior) <= rank(item) ? prior : item;
        const quantization = tag.quantization ?? prior?.quantization ?? item.quantization;
        unique.set(item.digest, { ...tag, ...(quantization ? { quantization } : {}) });
    }
    return [...unique.values()];
}

/** Small, diverse sample of families for tag lookup; new family names are not a release-time list. */
function shortlist(families: readonly OllamaLibraryFamily[]): OllamaLibraryFamily[] {
    const result = new Map<string, OllamaLibraryFamily>();
    for (const region of ['Europe', 'China', 'USA', undefined] as const) {
        const group = families.filter((item) => ollamaPublisher(item.name)?.region === region);
        const newer = [...group].sort((a, b) => b.updatedAt - a.updatedAt);
        const compact = newer.filter((item) => item.smallestParameters !== undefined && item.smallestParameters <= 4.5);
        const smallest = [...compact].sort((a, b) => a.smallestParameters! - b.smallestParameters!);
        const sample = new Map<string, OllamaLibraryFamily>();
        for (const item of [newer[0], compact[0], group[0], smallest[0], ...newer, ...compact]) {
            if (item) sample.set(item.name, item);
            if (sample.size === 4) break;
        }
        for (const item of sample.values()) result.set(item.name, item);
    }
    return [...result.values()].slice(0, MAX_FAMILIES);
}

/** Read one bounded, credential-free HTTPS page. No browser origin, local settings or model prompts are sent. */
async function libraryPage(url: string, fetcher: typeof fetch, signal: AbortSignal): Promise<string> {
    const response = await fetcher(url, { signal, redirect: 'error', headers: { accept: 'text/html' } });
    if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/html')) throw new Error('Ollama Library did not return an HTML page.');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = '';
    try {
        for (;;) {
            const part = await reader.read();
            if (part.done) return text + decoder.decode();
            bytes += part.value.byteLength;
            if (bytes > MAX_PAGE_BYTES) throw new Error('Ollama Library page exceeded the metadata size limit.');
            text += decoder.decode(part.value, { stream: true });
        }
    } finally {
        await reader.cancel().catch(() => undefined);
    }
}

/** Cache profile is data-only and shared by this engine user's projects. */
type LibraryCache = { readonly savedAt: number; readonly tags: readonly OllamaLibraryTag[] };

/** Discard corrupt entries rather than trusting a mutable cache to supply ids, size or display text. */
function validTag(value: unknown): value is OllamaLibraryTag {
    if (!value || typeof value !== 'object') return false;
    const tag = value as OllamaLibraryTag;
    return typeof tag.model === 'string' && !tag.model.includes('/') && OLLAMA_MODEL_ID.test(tag.model) && !isOllamaCloudTag(tag.model)
        && Number.isSafeInteger(tag.downloadBytes) && tag.downloadBytes > 0 && Number.isFinite(tag.updatedAt)
        && typeof tag.digest === 'string' && /^[a-f0-9]{12,64}$/i.test(tag.digest)
        && (tag.quantization === undefined || /^[A-Z0-9_]{1,24}$/.test(tag.quantization))
        && (tag.contextTokens === undefined || Number.isFinite(tag.contextTokens) && tag.contextTokens > 0);
}

/** Avoid issuing the same scan for several simultaneous setup sessions in one process. */
const refreshing = new Map<string, { readonly result: Promise<readonly OllamaLibraryTag[]>; readonly partial: OllamaLibraryTag[] }>();

/** Refresh the cache from official pages, degrading to the old snapshot on network or layout failure. */
async function refresh(cachePath: string, fetcher: typeof fetch, cached: readonly OllamaLibraryTag[], partial: OllamaLibraryTag[]): Promise<readonly OllamaLibraryTag[]> {
    const signal = AbortSignal.timeout(MAX_SCAN_MS);
    try {
        const families = shortlist(parseOllamaLibrary(await libraryPage(LIBRARY, fetcher, signal)));
        const results = await Promise.allSettled(families.map(async (family) => {
            const found = parseOllamaLibraryTags(family, await libraryPage(LIBRARY + '/' + family.name + '/tags', fetcher, signal));
            partial.push(...found);
            return found;
        }));
        const tags = results.flatMap((item) => item.status === 'fulfilled' ? item.value : []);
        if (!tags.length) return cached;
        await ensureDirectory(dirname(cachePath)).then(() => writeJsonAtomic(cachePath, { savedAt: Date.now(), tags }, { mode: 0o600 })).catch(() => undefined);
        return tags;
    } catch {
        return cached;
    }
}

/** Cacheable best-effort catalog lookup; fixtures can substitute the fetcher and never need Ollama on the network. @private ollama library */
export async function readOllamaLibrary(env: NodeJS.ProcessEnv, options: { readonly fetcher?: typeof fetch; readonly maxWaitMs?: number } = {}): Promise<readonly OllamaLibraryTag[]> {
    const cachePath = join(inferenceRegistryDirectory(env), 'ollama-library-v1.json');
    const cache = await readJsonIfExists<LibraryCache>(cachePath).catch(() => undefined);
    const age = cache && Number.isFinite(cache.savedAt) ? Math.max(0, Date.now() - cache.savedAt) : Infinity;
    const tags = age < STALE_MS && Array.isArray(cache?.tags) ? cache.tags.filter(validTag) : [];
    if (tags.length && age < FRESH_MS) return tags;
    // A synthetic hardware fixture must not run a live registry lookup unless its test supplies one.
    if (env.PTBK_HARDWARE_FIXTURE && !options.fetcher) return tags;
    let active = refreshing.get(cachePath);
    if (!active) {
        const partial: OllamaLibraryTag[] = [];
        active = { partial, result: refresh(cachePath, options.fetcher ?? fetch, tags, partial).finally(() => refreshing.delete(cachePath)) };
        refreshing.set(cachePath, active);
    }
    // A cold or slow lookup can finish warming the cache after we display installed/manual choices.
    return await (options.maxWaitMs === undefined ? active.result
        : Promise.race([active.result, delay(options.maxWaitMs, undefined, { ref: false }).then(() => tags.length ? tags : [...active.partial])]));
}
