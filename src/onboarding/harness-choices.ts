import { which } from '../common/process.js';
import { HARNESS_PLUGINS, harnessPlugin } from '../harness/registry.js';
import { windowsHarnessCandidates } from '../harness/windows-executables.js';
import { formatBytes, type HostHardware } from '../inference/hardware.js';
import { readOllamaLibrary } from '../inference/ollama-library.js';
import { describeLocalModelOption, localModelChoiceId, localModelPicker, MAX_LOCAL_MODEL_SELECTIONS, type LocalModelOption, type LocalModelPicker, type LocalModelSelection } from '../inference/picker.js';
import { discoverLocalSetup, planLocalSetup, type LocalSetupChoices, type LocalSetupPlan } from '../inference/setup.js';
import { runtimeVariantLabel, type InferenceRuntimeVariant, type ToolRecord } from '../tools/model.js';
import type { OnboardingPrompt } from './contract.js';

/** Local runtime, model and credential-free harness connection, offered as one setup choice. @private onboarding */
export const LOCAL_MODELS = 'local-models';

/** Allows keeping the chosen options while entering exact names in a separate text prompt. @private onboarding */
export const CUSTOM_LOCAL_MODELS = 'custom-local-models';

/** Human-readable choice in the picker, review and setup activity. @private onboarding */
export function selectionLabel(id: string): string {
    return id === LOCAL_MODELS ? 'Local models' : (harnessPlugin(id)?.displayName ?? id);
}

/** Read-only observations used to present an initial selection. @private onboarding */
export type HarnessDiscovery = {
    readonly installed: readonly string[];
    readonly localPlan?: LocalSetupPlan;
    readonly pickers?: readonly LocalModelPicker[];
    readonly hardware?: HostHardware;
};

/** Detects tools and model weights on the engine host without installing, downloading weights or signing in. @private onboarding */
export async function discoverHarnessChoices(env: NodeJS.ProcessEnv, tools: readonly ToolRecord[] = [], choices: LocalSetupChoices = {}): Promise<HarnessDiscovery> {
    const [plugins, local, library] = await Promise.all([
        Promise.all(HARNESS_PLUGINS.map(async (plugin) => {
            const path = process.platform === 'win32' ? (await windowsHarnessCandidates(plugin, env).next()).value : await which(plugin.executable, env);
            return path ? plugin.id : undefined;
        })),
        discoverLocalSetup(env, tools, { ...choices, signal: AbortSignal.timeout(15_000) }).catch(() => undefined),
        choices.model || choices.runtime === 'LM_STUDIO' ? [] : readOllamaLibrary(env, { maxWaitMs: 8_000 }).catch(() => []),
    ]);
    const installed = plugins.filter((id): id is string => id !== undefined);
    if (!local) return { installed };
    if (local.runtimes.some(({ observation }) => observation.onEngineHost && observation.models?.some((model) => model.installed && model.locality === 'local'))) installed.push(LOCAL_MODELS);
    const localPlan = planLocalSetup(local, tools, choices);
    const runtimes: InferenceRuntimeVariant[] = choices.runtime ? [choices.runtime] : [...new Set([localPlan.runtime, 'OLLAMA' as const, 'LM_STUDIO' as const])];
    const pickers = runtimes.map((runtime) => localModelPicker(local, runtime, library));
    return { installed, localPlan, pickers, hardware: local.hardware };
}

/** The best usable installed artifact is offered first, then the best candidate per host. */
function primaryOption(discovery: HarnessDiscovery): LocalModelOption | undefined {
    const pickers = discovery.pickers ?? [];
    return pickers.flatMap((picker) => picker.options).find((item) => item.source === 'installed' && !item.problem)
        ?? pickers.find((picker) => picker.suggested)?.suggested;
}

/** Describes the proposed model and actual additional storage on the main screen. */
function localDescription(discovery: HarnessDiscovery): string {
    const item = primaryOption(discovery);
    if (item) {
        const { selection } = item;
        return 'Runs on the engine host. Suggested: ' + selection.model + ' on ' + runtimeVariantLabel(selection.runtime) + ' · '
            + (!selection.download ? 'already downloaded, 0 GB additional storage.'
                : selection.downloadBytes ? 'about ' + formatBytes(selection.downloadBytes) + ' to download.' : 'additional storage unknown.')
            + ' Choose one or more models in the next step.';
    }
    const plan = discovery.localPlan;
    if (plan?.model) {
        const disk = !plan.steps.download ? 'already downloaded' : formatBytes(plan.steps.downloadBytes) + ' to download';
        return 'Runs on the engine host. ' + plan.model + ' · ' + disk + '.';
    }
    return 'Runs on the engine host. No model recommendation was found for this machine. You can try your own Ollama model.';
}

/** The engine owns the order, disclosure, descriptions and initial IDs for every setup client. @private onboarding */
export function harnessChoices(discovery: HarnessDiscovery, previous?: readonly string[]): Pick<Extract<OnboardingPrompt, { kind: 'choice' }>, 'choices' | 'initial'> {
    const initial = previous ?? (discovery.installed.length ? discovery.installed : ['openai-codex']);
    return {
        initial,
        choices: [
            ...HARNESS_PLUGINS.map((plugin) => ({
                id: plugin.id, label: plugin.displayName, disabled: false,
                description: plugin.featured ? null : plugin.npmPackage ?? null,
                featured: plugin.featured || discovery.installed.includes(plugin.id) || initial.includes(plugin.id),
            })),
            { id: LOCAL_MODELS, label: selectionLabel(LOCAL_MODELS), disabled: false, description: localDescription(discovery), featured: true },
        ],
    };
}

/** Already offered choices remain addressable on Back even if the public catalog was refreshed. @private onboarding */
export function localModelOptions(discovery: HarnessDiscovery, previous?: readonly LocalModelSelection[]): LocalModelOption[] {
    const discovered = (discovery.pickers ?? []).flatMap((picker) => picker.options);
    const reordered = [
        ...discovered.filter((item) => item.source === 'installed' && !item.problem),
        ...discovered.filter((item) => item.source !== 'installed' && item.featured),
        ...discovered.filter((item) => item.source === 'installed' && item.problem),
        ...discovered.filter((item) => item.source !== 'installed' && !item.featured),
    ];
    const savedIds = new Set(previous?.map(localModelChoiceId));
    const all = new Map(reordered.map((item) => [localModelChoiceId(item.selection), item]));
    for (const selection of previous ?? []) {
        const id = localModelChoiceId(selection);
        if (!all.has(id)) all.set(id, { selection, source: 'manual', featured: true });
    }
    // App's existing choice prompt accepts at most 32 rows, including the custom entry. Keep accepted rows visible.
    const saved = [...all].filter(([id]) => savedIds.has(id));
    const other = [...all].filter(([id]) => !savedIds.has(id)).slice(0, Math.max(0, 31 - saved.length));
    const visible = new Set([...saved, ...other].map(([id]) => id));
    return [...all].filter(([id]) => visible.has(id)).map(([, item]) => item);
}

/** Multi-selection rendered unchanged by App's generic choice prompt and the Console. @private onboarding */
export function localModelChoices(discovery: HarnessDiscovery, previous?: readonly LocalModelSelection[]): Pick<Extract<OnboardingPrompt, { kind: 'choice' }>, 'choices' | 'initial'> {
    const options = localModelOptions(discovery, previous);
    const preferred = primaryOption(discovery);
    const defaults = options.filter((item) => item.source === 'installed' && !item.problem).slice(0, MAX_LOCAL_MODEL_SELECTIONS);
    const initial = previous?.map(localModelChoiceId) ?? (defaults.length ? defaults.map((item) => localModelChoiceId(item.selection)) : preferred ? [localModelChoiceId(preferred.selection)] : []);
    return {
        initial,
        choices: [
            ...options.map((item) => ({
                id: localModelChoiceId(item.selection),
                label: (item.selection.model + ' · ' + runtimeVariantLabel(item.selection.runtime) + (item === preferred ? ' (suggested)' : '')).slice(0, 256),
                description: describeLocalModelOption(item),
                disabled: false,
                featured: item.featured !== false,
            })),
            { id: CUSTOM_LOCAL_MODELS, label: 'Add an Ollama model by name', description: 'Enter the exact local model tags you want to test.', disabled: false, featured: true },
        ],
    };
}
