import type { InferenceRuntimeVariant } from '../tools/model.js';
import { LOCAL_COMBINATIONS } from './catalog.js';
import { formatBytes, type HostHardware } from './hardware.js';
import { digest } from './host.js';
import { isOllamaCloudTag, OLLAMA_MODEL_ID, ollamaPublisher, type OllamaLibraryTag } from './ollama-library.js';
import type { LocalSetupDiscovery } from './setup.js';
import type { RuntimeModel } from './types.js';

/** Bound initial preparation work and fit status updates in App's existing onboarding timeline. @private local model picker */
export const MAX_LOCAL_MODEL_SELECTIONS = 8;
/** Keep the main picker short, with recent/alternative families available under Show more. */
const MAX_DOWNLOAD_OPTIONS = 12;
/** Estimate a modest working context with overhead; real use is verified through the configured harness. */
const MODEL_OVERHEAD_BYTES = 650_000_000;

/** An exact artifact the owner accepted, including whether a download was offered. @private local model picker */
export type LocalModelSelection = {
    readonly runtime: InferenceRuntimeVariant;
    readonly model: string;
    readonly download: boolean;
    readonly downloadBytes?: number;
};

/** A host-specific option, kept separate from verified runtime readiness. @private local model picker */
export type LocalModelOption = {
    readonly selection: LocalModelSelection;
    readonly source: 'installed' | 'baseline' | 'library' | 'manual';
    readonly quantization?: string;
    readonly memoryBytes?: number;
    readonly problem?: string;
    readonly featured?: boolean;
};

/** A stable recommendation and alternatives for one local runtime. @private local model picker */
export type LocalModelPicker = {
    readonly runtime: InferenceRuntimeVariant;
    readonly options: readonly LocalModelOption[];
    readonly initial: readonly string[];
    readonly suggested?: LocalModelOption;
    readonly libraryAvailable: boolean;
};

/** Model choice and progress IDs carry no untrusted model name or tag syntax. @private local model picker */
export function localModelChoiceId(selection: Pick<LocalModelSelection, 'runtime' | 'model'>): string {
    return 'local-' + digest(selection.runtime + ':' + selection.model);
}

/** Use the same estimate throughout discovery. The context overhead is not a measured platform guarantee. */
function memoryEstimate(downloadBytes: number): number {
    return Math.ceil(downloadBytes * 1.12 + MODEL_OVERHEAD_BYTES);
}

/** Leave memory for the OS, cooperatively using one model at a time even if several are selected. */
function modelBudget(hardware: HostHardware): number {
    const total = hardware.inferenceMemoryBytes;
    return total - Math.max(400_000_000, total * 0.13);
}

/** Includes install-time overhead, without assuming shared layers for independently selected variants. @private local model picker */
export function estimatedSelectedDownload(selections: readonly LocalModelSelection[]): { readonly bytes: number; readonly unknown: boolean } {
    return {
        bytes: selections.reduce((sum, item) => sum + (item.download ? item.downloadBytes ?? 0 : 0), 0),
        unknown: selections.some((item) => item.download && item.downloadBytes === undefined),
    };
}

/** Keep known physical incompatibilities visible without silently treating metadata as readiness. */
function installedOption(runtime: InferenceRuntimeVariant, model: RuntimeModel, hardware: HostHardware): LocalModelOption {
    const known = LOCAL_COMBINATIONS.find((entry) => entry.runtime === runtime && entry.model === model.id);
    const memoryBytes = known?.minimumMemoryBytes ?? (model.sizeBytes ? memoryEstimate(model.sizeBytes) : undefined);
    const problem = model.tools === false ? 'The runtime reports that this model does not support tools.'
        : memoryBytes !== undefined && memoryBytes > hardware.inferenceMemoryBytes
            ? 'May not fit the engine host memory. Choose it explicitly to test it.' : undefined;
    return {
        selection: { runtime, model: model.id, download: false },
        source: 'installed', featured: true, ...(model.quantization ? { quantization: model.quantization } : {}),
        ...(memoryBytes !== undefined ? { memoryBytes } : {}), ...(problem ? { problem } : {}),
    };
}

/** True for aliases of the same installed manifest or the same exact tag. */
function alreadyStored(model: OllamaLibraryTag, installed: readonly RuntimeModel[]): boolean {
    return installed.some((item) => item.id === model.model
        || item.digest?.toLowerCase().replace(/^sha256:/, '').startsWith(model.digest.toLowerCase()));
}

/** Favor variants with headroom on CPU hosts. Freshness breaks close ties, not tested quality. */
function libraryScore(item: OllamaLibraryTag, hardware: HostHardware, now: number): number {
    const gpu = hardware.accelerator.kind === 'unified' || hardware.accelerator.kind === 'discrete';
    const target = Math.max(850_000_000, modelBudget(hardware) * (gpu ? 0.72 : 0.49));
    const fit = -Math.abs(Math.log(item.downloadBytes / target));
    const recency = Math.max(0, 1 - (now - item.updatedAt) / (365 * 24 * 60 * 60 * 1000));
    const quant = item.quantization?.startsWith('Q4') ? 0.2 : /^I?Q[23]/.test(item.quantization ?? '') ? -0.3 : 0;
    return fit + Math.min(recency, 1) * 0.25 + quant;
}

/** Present a few distinct families and region choices without sacrificing fit or inventing a publisher. */
function suggestedLibraryTags(tags: readonly OllamaLibraryTag[], hardware: HostHardware, installed: readonly RuntimeModel[], skip: ReadonlySet<string>, now: number): OllamaLibraryTag[] {
    const disk = hardware.freeDiskBytes;
    const ranked = tags.filter((item) => !skip.has(item.model) && !alreadyStored(item, installed)
        && memoryEstimate(item.downloadBytes) <= modelBudget(hardware)
        && (disk === undefined || item.downloadBytes * 1.1 <= disk)
        && (item.contextTokens === undefined || item.contextTokens >= 4_096))
        .map((item) => ({ item, score: libraryScore(item, hardware, now) }))
        .sort((a, b) => b.score - a.score || a.item.model.localeCompare(b.item.model))
        .map(({ item }) => item);
    const recommended = [...ranked.slice(0, 1)];
    for (const region of ['Europe', 'China', 'USA']) {
        const first = ranked.find((item) => ollamaPublisher(item.model)?.region === region);
        if (first && !recommended.includes(first)) recommended.push(first);
    }
    const seen = new Set(recommended.map((item) => item.model.split(':')[0]));
    for (const item of ranked) {
        const family = item.model.split(':')[0];
        if (!seen.has(family)) {
            seen.add(family);
            recommended.push(item);
        }
        if (recommended.length >= MAX_DOWNLOAD_OPTIONS) return recommended;
    }
    // When room remains, include distinct quantizations/size variants as advanced choices.
    return [...recommended, ...ranked.filter((item) => !recommended.includes(item))].slice(0, MAX_DOWNLOAD_OPTIONS);
}

/** Build the picker from read-only observations, verified baselines and refreshable library suggestions. @private local model picker */
export function localModelPicker(discovery: LocalSetupDiscovery, runtime: InferenceRuntimeVariant, library: readonly OllamaLibraryTag[], now = Date.now()): LocalModelPicker {
    const entry = discovery.runtimes.find((item) => item.variant === runtime);
    const observation = entry?.observation;
    const eligible = observation?.onEngineHost && !['unreachable', 'unsupported'].includes(observation.problem ?? '')
        && (observation.problem !== 'missing' || Boolean(entry?.installation));
    const installed = eligible ? (observation?.models ?? []).filter((model) => model.installed && model.locality === 'local') : [];
    const hardware = discovery.hardware;
    const installedOptions = installed.map((model) => installedOption(runtime, model, hardware));
    const baseline = !eligible ? [] : LOCAL_COMBINATIONS.filter((item) => item.runtime === runtime && item.harness === 'OPENAI_CODEX'
        && item.minimumMemoryBytes <= hardware.inferenceMemoryBytes
        && (hardware.freeDiskBytes === undefined || item.downloadBytes * 1.1 <= hardware.freeDiskBytes)
        && !installed.some((model) => model.id === item.model)).map((item): LocalModelOption => ({
        selection: { runtime, model: item.model, download: true, downloadBytes: item.downloadBytes },
        source: 'baseline', quantization: item.quantization, memoryBytes: item.minimumMemoryBytes, featured: true,
    }));
    const published = runtime === 'OLLAMA' && eligible
        ? suggestedLibraryTags(library, hardware, installed, new Set(baseline.map((item) => item.selection.model)), now)
            .map((item, index): LocalModelOption => ({
                selection: { runtime, model: item.model, download: true, downloadBytes: item.downloadBytes },
                source: 'library', memoryBytes: memoryEstimate(item.downloadBytes), featured: index < 4,
                ...(item.quantization ? { quantization: item.quantization } : {}),
            }))
        : [];
    const readyToTry = installedOptions.filter((item) => !item.problem);
    const suggested = readyToTry[0] ?? baseline[0] ?? published[0];
    const visibleInstalled = [...readyToTry, ...installedOptions.filter((item) => item.problem)].slice(0, 16);
    return {
        runtime, options: [...visibleInstalled, ...baseline, ...published],
        initial: (readyToTry.length ? readyToTry : suggested ? [suggested] : []).slice(0, MAX_LOCAL_MODEL_SELECTIONS).map((item) => localModelChoiceId(item.selection)),
        ...(suggested ? { suggested } : {}), libraryAvailable: library.length > 0,
    };
}

/** A precise option description shared by the engine's picker surfaces. @private local model picker */
export function describeLocalModelOption(item: LocalModelOption): string {
    const selection = item.selection;
    const publisher = selection.runtime === 'OLLAMA' ? ollamaPublisher(selection.model) : undefined;
    return [
        publisher ? publisher.name + ' (' + publisher.region + ')' : undefined,
        item.quantization,
        !selection.download ? 'Downloaded · 0 GB additional storage'
            : selection.downloadBytes ? 'About ' + formatBytes(selection.downloadBytes) + ' to download' : 'Download size unknown',
        item.memoryBytes ? 'about ' + formatBytes(item.memoryBytes) + (item.source === 'baseline' ? ' memory' : ' memory estimate for a short context') : undefined,
        item.problem ?? (item.source === 'baseline' ? 'Baseline combination; checked during setup' : 'Local compatibility checked during setup'),
    ].filter(Boolean).join(' · ');
}

/** Parse explicit model names without giving a URL, a cloud alias or a registry host to the runtime. @private local model picker */
export function customOllamaModels(input: string): string[] | undefined {
    const models = [...new Set(input.trim().split(/[\s,]+/).filter(Boolean))];
    if (!models.length || models.length > MAX_LOCAL_MODEL_SELECTIONS || models.some((item) => !OLLAMA_MODEL_ID.test(item) || isOllamaCloudTag(item))) return undefined;
    return models.map((item) => item.includes(':') ? item : item + ':latest');
}
