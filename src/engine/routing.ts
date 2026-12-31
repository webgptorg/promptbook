import { describeModel, determinedRow, formatModelRow, modelOfDocument, intersectModels, intersectRows, isImpossible, parseModelRow, rowAllows, UNCONSTRAINED, type ModelConstraint, type ModelRow } from '../book/model.js';
import { normalizeAgentName, toReference } from '../book/references.js';
import { commitmentsOf } from '../book/parse.js';
import { setting, type EffectiveSettings } from '../project/config.js';
import { resolveEffectiveAgent, type AgentCatalog, type EffectiveAgent } from '../project/agents.js';
import { harnessName, harnessPlugin } from '../harness/registry.js';
import { modelMetadata } from '../harness/models.js';
import { harnessPluginId, harnessVariantOf, toolRuntime, type HarnessVariant } from '../tools/model.js';
import type { HarnessAvailability, HarnessInspection, HarnessPlugin } from '../harness/types.js';
import { originalRoutingModel } from '../tasks/book-task.js';
import { hasBlockingDiagnostics, type Task } from '../tasks/model.js';
import type { HarnessPool } from './harnesses.js';
import type { RoutingSelection } from './state.js';

/**
 * Outcome of routing one task.
 *
 * - `routable`: a concrete compatible execution with a usable tool now
 * - `needs-assignment`: Router must choose (missing agent, MODEL not concrete, textual priority)
 * - `blocked`: a real wait (resources temporarily unusable) or an invalid source
 * - `incompatible`: no compatible combination exists: the task stays blocked and a separate Fixer repair task is due
 *
 * @private routing
 */
export type RouteResolution =
    | {
          readonly kind: 'routable';
          readonly agent: EffectiveAgent;
          readonly selection: RoutingSelection;
          readonly plugin: HarnessPlugin;
          readonly inspection: HarnessInspection;
      }
    | { readonly kind: 'needs-assignment'; readonly reason: string }
    | { readonly kind: 'blocked'; readonly reason: string; readonly next?: string; readonly availability?: HarnessAvailability }
    | { readonly kind: 'incompatible'; readonly reason: string; readonly next?: string };

/**
 * Inputs of routing.
 *
 * @private routing
 */
export type RoutingContext = {
    /** Agent catalog. */
    readonly catalog: AgentCatalog;
    /** Harness availability. */
    readonly pool: HarnessPool;
    /** Effective settings. */
    readonly settings: EffectiveSettings;
};

/**
 * Whether a harness variant has a thinking control (its absence is model-native, not an unresolved wildcard).
 *
 * @private routing
 */
export function hasThinking(variant: HarnessVariant): boolean {
    return Boolean(harnessPlugin(harnessPluginId(variant))?.thinkingLevels.length);
}

/**
 * The concrete combination a plugin's coded defaults give (its default model, or the first model of a complete
 * catalog lacking it, and its default thinking level) at an endpoint: the bootstrap of Router and of repair work.
 *
 * @private routing
 */
export function pluginDefaultRow(plugin: HarnessPlugin, catalog: readonly string[] = [], runtime: string = 'official'): ModelRow {
    const model = plugin.modelCatalog === 'complete' && catalog.length && !catalog.includes(plugin.defaultModel) ? catalog[0]! : plugin.defaultModel;
    const thinking = plugin.thinkingLevels.length ? (plugin.defaultThinkingLevel ?? plugin.thinkingLevels[0]) : undefined;
    return { harness: plugin.variant, model, ...(thinking ? { thinking } : {}), runtime };
}

/**
 * The agent's durable MODEL intersected with the task's requirement.
 *
 * @private routing
 */
export function executionConstraint(agent: EffectiveAgent, requirement: ModelConstraint): ModelConstraint {
    return intersectModels(agent.model, requirement);
}

/**
 * Any-of selector match against agent name, harness and model (opaque legacy TASK RUNNER / Markdown selectors).
 */
function selectorsMatch(selectors: readonly string[], agentName: string, harness: string, model: string | undefined): boolean {
    if (!selectors.length) return true;
    const haystacks = [agentName.toLowerCase(), normalizeAgentName(agentName), harness.toLowerCase(), harnessName(harness).toLowerCase(), (model ?? '').toLowerCase()].filter(Boolean);
    return selectors.some((selector) => haystacks.some((haystack) => haystack.includes(selector.toLowerCase())));
}

/**
 * A harness requirement (variant such as `openai-codex`, or a configured tool instance name) as a variant plus an
 * optional explicit instance restriction (CLI `--harness`).
 *
 * @private routing
 */
export function harnessRequirement(value: string, pool: HarnessPool): { variant: string; tool?: string } | undefined {
    if (harnessPlugin(value)) return { variant: value };
    const instance = pool.instance(value);
    if (instance) return { variant: harnessPluginId(instance.variant), tool: instance.name };
    const variant = harnessVariantOf(value.toLowerCase().replace(/_/g, '-'));
    return variant ? { variant: harnessPluginId(variant) } : undefined;
}

/**
 * Explicit invocation choices (`--harness`, `--model`, `--thinking-level`) as a MODEL requirement of that operation,
 * plus a named-instance restriction when `--harness` names a tool. They intersect agent/task constraints and can
 * never relax them.
 *
 * @private routing
 */
export function invocationRequirement(options: { readonly harness?: string; readonly model?: string; readonly thinkingLevel?: string }, pool: HarnessPool): { readonly constraint: ModelConstraint; readonly tool?: string; readonly problem?: string } {
    if (!options.harness && !options.model && !options.thinkingLevel) return { constraint: UNCONSTRAINED };
    const required = options.harness ? harnessRequirement(options.harness, pool) : undefined;
    if (options.harness && !required) return { constraint: UNCONSTRAINED, problem: `--harness ${options.harness} is neither a supported harness variant nor a configured harness tool.` };
    const parts = [required ? `harness=${harnessPlugin(required.variant)!.variant}` : '', options.model ? `model=${options.model}` : '', options.thinkingLevel ? `thinking=${options.thinkingLevel}` : ''].filter(Boolean);
    const parsed = parseModelRow(parts.join(' '));
    if (!parsed.row) return { constraint: UNCONSTRAINED, problem: parsed.problems.join('; ') };
    return { constraint: { rows: [parsed.row], explicit: true }, tool: required?.tool };
}

/**
 * Human label of an endpoint requirement.
 */
function endpointLabel(runtime: string | undefined): string {
    if (!runtime || runtime === 'default') return '';
    return runtime === 'official' ? ' aimed at the official endpoint' : runtime === 'local' ? ' for local inference on the engine host' : ` aimed at ${runtime}`;
}

/** Earliest known recheck among configured temporary connections. */
function earliestAvailability(values: readonly (HarnessAvailability | undefined)[]): HarnessAvailability | undefined {
    return values.filter((value): value is HarnessAvailability => Boolean(value)).sort((a, b) => (a.recheckAt ? Date.parse(a.recheckAt) : Infinity) - (b.recheckAt ? Date.parse(b.recheckAt) : Infinity))[0];
}

/**
 * Checks a concrete combination against the actual tools and capabilities and selects the serving instance: the
 * first usable enabled instance of the variant aimed at the required endpoint (same-variant fallback stays within it).
 *
 * @private routing
 */
export async function routeConcrete(agent: EffectiveAgent, row: ModelRow, context: RoutingContext, options: { readonly sources?: RoutingSelection['sources']; readonly tool?: string } = {}): Promise<RouteResolution> {
    const plugin = row.harness ? harnessPlugin(harnessPluginId(row.harness)) : undefined;
    if (!plugin || !row.model) return { kind: 'needs-assignment', reason: `MODEL ${formatModelRow(row)} is not concrete yet; Router completes it.` };
    if (row.thinking && !plugin.thinkingLevels.includes(row.thinking)) {
        return { kind: 'incompatible', reason: `${plugin.displayName} does not support thinking=${row.thinking}${plugin.thinkingLevels.length ? ` (supported: ${plugin.thinkingLevels.join(', ')})` : ' (it has no thinking control)'}.` };
    }
    const metadata = modelMetadata(row.model);
    for (const field of ['provider', 'origin'] as const) {
        const wanted = row[field];
        if (wanted && metadata[field]?.toLowerCase() !== wanted.toLowerCase()) {
            return { kind: 'incompatible', reason: `${field}=${wanted} is required, but the declared ${field} of ${row.model} is ${metadata[field] ?? 'unknown'} (unknown metadata never satisfies a restriction).` };
        }
    }
    if (await context.pool.rejectsModel(options.tool ?? plugin.id, row.model, row.runtime)) {
        const known = await context.pool.models(options.tool ?? plugin.id);
        const runtimeName = (options.tool ? [context.pool.instance(options.tool)] : context.pool.instancesFor(plugin.id, row.runtime)).find((instance) => instance?.inferenceRuntime)?.inferenceRuntime;
        return {
            kind: 'incompatible',
            reason: `Model ${row.model} is not offered by ${plugin.displayName}${endpointLabel(row.runtime)} (known: ${known.slice(0, 8).join(', ')}${known.length > 8 ? ', …' : ''}).`,
            ...(runtimeName ? { next: `Download it on the engine host first (ptbk tool runtime ${runtimeName} download ${row.model}), or choose an installed model.` } : {}),
        };
    }
    if (options.tool) {
        const instance = context.pool.instance(options.tool);
        if (!instance?.isEnabled || harnessPluginId(instance.variant) !== plugin.id) return { kind: 'incompatible', reason: `The harness tool "${options.tool}" is ${instance ? (instance.isEnabled ? `not a ${plugin.displayName} tool` : 'disabled') : 'not configured'}.` };
    }
    const instances = options.tool ? [context.pool.instance(options.tool)!] : context.pool.instancesFor(plugin.id, row.runtime);
    // Without any enabled harness the engine waits for tools; that is a resource wait, never an impossibility.
    if (!instances.length && !context.pool.enabled().length) return { kind: 'blocked', reason: 'No harness tool is enabled for this project.', next: 'Add or enable one: `ptbk tool list`, then `ptbk tool enable <name>` or `ptbk tool add HARNESS …`.' };
    if (!instances.length) {
        return {
            kind: 'incompatible',
            reason: `No enabled ${plugin.displayName} tool is configured${endpointLabel(row.runtime)}, which MODEL ${formatModelRow(row)} requires.`,
            next: `Add or enable one (ptbk tool add HARNESS --variant ${plugin.variant} --name ${plugin.id}), or change the MODEL requirement.`,
        };
    }
    // runtime=local is a hard constraint: the actual model must execute on the engine host through a runtime that
    // serves it locally. A cloud-backed or unknown-locality model never satisfies it; a stopped service, a model not
    // downloaded yet or a disabled runtime is an honest resource wait, never a hosted fallback.
    let tool: ReturnType<HarnessPool['select']>;
    if (row.runtime === 'local') {
        const states = instances.map((instance) => ({ instance, locality: context.pool.modelLocality(instance.name, row.model!) }));
        const local = states.filter((state) => state.locality === 'local');
        if (!local.length) {
            if (states.length && states.every((state) => state.locality === 'cloud' || state.locality === 'unknown')) {
                return {
                    kind: 'incompatible',
                    reason: `MODEL ${formatModelRow(row)} requires local execution, but ${row.model} is ${states.some((state) => state.locality === 'cloud') ? 'served from the cloud through the local runtime' : 'not verifiably executed on the engine host'} (${states.map((state) => state.instance.name).join(', ')}).`,
                    next: 'Choose a model whose weights are downloaded on the engine host (`ptbk tool runtime <name> models`), or change the MODEL requirement.',
                };
            }
            const down = states.find((state) => state.locality === 'service-down');
            const runtimeName = (down ?? states[0])?.instance.inferenceRuntime;
            return {
                kind: 'blocked',
                reason: down ? `The local model runtime ${runtimeName} is not running, so ${row.model} cannot run locally now.` : `${row.model} is not available on the local model runtime${runtimeName ? ` ${runtimeName}` : ''} now${states.length ? '' : ' (no usable local connection)'}.`,
                next: runtimeName ? (down ? `ptbk tool runtime ${runtimeName} start` : `ptbk tool runtime ${runtimeName} download ${row.model}`) : 'ptbk tool setup-local',
            };
        }
        tool = options.tool ? context.pool.select(plugin.id, { tool: options.tool }) : local.map((state) => state.instance).find((instance) => context.pool.inspectionOf(instance.name)?.usable);
    } else tool = options.tool ? context.pool.select(plugin.id, { tool: options.tool }) : context.pool.select(plugin.id, { runtime: row.runtime, model: row.model });
    if (!tool) {
        const summaries = instances.map((instance) => context.pool.inspectionOf(instance.name));
        const states = instances.map((instance, index) => `${instance.name}: ${summaries[index]?.summary ?? 'not inspected yet'}`);
        const availability = earliestAvailability(summaries.map((inspection) => inspection?.availability));
        return { kind: 'blocked', reason: `${plugin.displayName} is not usable now (${states.join('; ')}).`, ...(availability ? { availability } : {}), next: summaries.map((inspection) => inspection?.nextAction).find(Boolean) };
    }
    const inspection = context.pool.inspectionOf(tool.name) ?? context.pool.inspection(plugin.id)!;
    const sameVariant = context.pool.instancesFor(plugin.id, row.runtime).length > 1;
    const local = context.pool.localRoute(tool, row.model);
    const selection: RoutingSelection = {
        agent: agent.name,
        harness: plugin.id,
        tool: tool.name,
        model: row.model,
        thinkingLevel: row.thinking,
        runtime: toolRuntime(tool),
        baseUrl: context.pool.baseUrl(tool),
        ...(local ? { localRoute: local, locality: local.model?.locality ?? 'unknown' } : {}),
        // An explicitly named instance is an account constraint (no fallback); otherwise tools order chose it.
        sources: { ...options.sources, ...(options.tool ? { tool: `explicit instance (${options.tool})` } : sameVariant ? { tool: `first usable ${plugin.displayName} instance${endpointLabel(row.runtime)} in ptbk.json tools order` } : {}) },
    };
    return { kind: 'routable', agent, selection, plugin, inspection };
}

/**
 * Deterministically completes a constraint with plugin-coded defaults (finite commands, Markdown tasks, the Router
 * bootstrap and repair work): the first alternative a usable enabled tool can serve, in `tools` order, filling
 * unresolved dimensions from the plugin's defaults. Never relaxes an explicit field.
 *
 * @private routing
 */
export async function completeWithDefaults(
    constraint: ModelConstraint,
    context: RoutingContext,
    options: { readonly selectors?: readonly string[]; readonly agentName?: string; readonly includeUnusable?: boolean; readonly tool?: string; readonly acceptRow?: (row: ModelRow) => Promise<boolean> } = {},
): Promise<{ readonly row?: ModelRow; readonly reason?: string; readonly impossible?: boolean; readonly availability?: HarnessAvailability }> {
    if (isImpossible(constraint)) return { reason: 'The agent and task MODEL requirements contradict each other.', impossible: true };
    const reasons: string[] = [];
    const unavailable: HarnessAvailability[] = [];
    let anyInstance = false;
    for (const row of constraint.rows) {
        const variants = row.harness ? [harnessPluginId(row.harness)] : context.pool.enabled();
        for (const id of variants) {
            const plugin = harnessPlugin(id);
            if (!plugin) continue;
            if (row.thinking && !plugin.thinkingLevels.includes(row.thinking)) continue;
            const instances = context.pool.instancesFor(id, row.runtime).filter((instance) => !options.tool || instance.name === options.tool);
            if (!instances.length) continue;
            anyInstance = true;
            // Every usable connection is a candidate with its own catalog (local and hosted connections of one harness
            // are both selectable); ordered fallback applies among equivalent connections afterwards.
            const usable = instances.filter((instance) => context.pool.inspectionOf(instance.name)?.usable);
            const connections = usable.length ? usable : options.includeUnusable ? instances.slice(0, 1) : [];
            if (!connections.length) {
                reasons.push(`${plugin.displayName} is not usable now`);
                for (const instance of instances) {
                    const availability = context.pool.inspectionOf(instance.name)?.availability;
                    if (availability) unavailable.push(availability);
                }
                continue;
            }
            for (const tool of connections) {
                const defaults = await context.pool.defaults(tool.name);
                const candidates = row.model ? [row.model] : [...new Set([defaults.model, ...(await context.pool.models(tool.name))].filter((model): model is string => Boolean(model)))];
                for (const model of candidates) {
                    const metadata = modelMetadata(model);
                    // A hard local restriction accepts only models verified to execute on the engine host.
                    if (row.runtime === 'local' && context.pool.modelLocality(tool.name, model) !== 'local') continue;
                    if (!rowAllows({ provider: row.provider, origin: row.origin }, { harness: plugin.variant, model, runtime: toolRuntime(tool), ...metadata }) || !selectorsMatch(options.selectors ?? [], options.agentName ?? '', id, model)) continue;
                    // An explicit model may be rejected by this connection but supported by a later one. Do not
                    // return a knowingly unsupported combination just because its other fields match.
                    if (row.model && await context.pool.rejectsModel(tool.name, model, toolRuntime(tool))) continue;
                    const thinkingLevels = tool.inferenceRuntime ? (defaults.thinkingLevel ? plugin.thinkingLevels : []) : plugin.thinkingLevels;
                    if (row.thinking && !thinkingLevels.includes(row.thinking)) continue;
                    const thinking = thinkingLevels.length ? (row.thinking ?? defaults.thinkingLevel) : undefined;
                    const completed = intersectRows(row, { harness: plugin.variant, model, ...(thinking ? { thinking } : {}), runtime: toolRuntime(tool) });
                    if (completed && (!options.acceptRow || await options.acceptRow(completed))) return { row: completed };
                }
                reasons.push(`no ${plugin.displayName} model${toolRuntime(tool) === 'local' ? ` on ${tool.name}` : ''} satisfies ${formatModelRow(row)}`);
            }
        }
    }
    if (!anyInstance) return { reason: `No enabled harness tool can serve ${describeModel(constraint)}.`, impossible: true };
    const availability = earliestAvailability(unavailable);
    return { reason: reasons.length ? [...new Set(reasons)].join('; ') : `Nothing usable satisfies ${describeModel(constraint)}.`, ...(availability ? { availability } : {}) };
}

/**
 * Routes with deterministic defaults (no Router): finite work, independent repair and the degraded routing path
 * for a known agent. Try compatible alternatives until an actual serving connection is usable.
 *
 * @private routing
 */
export async function routeWithDefaults(agent: EffectiveAgent, requirement: ModelConstraint, context: RoutingContext, options: { readonly selectors?: readonly string[]; readonly tool?: string; readonly sources?: RoutingSelection['sources'] } = {}): Promise<RouteResolution> {
    const constraint = executionConstraint(agent, requirement);
    if (isImpossible(constraint)) return { kind: 'incompatible', reason: `${agent.name}'s MODEL (${describeModel(agent.model)}) contradicts the requirement ${describeModel(requirement)}.` };
    let constrained = constraint;
    if (options.tool) {
        const instance = context.pool.instance(options.tool);
        if (instance) constrained = intersectModels(constraint, { rows: [{ harness: instance.variant, runtime: toolRuntime(instance) }], explicit: true });
    }
    if (!context.pool.enabled().length) return { kind: 'blocked', reason: 'No harness tool is enabled for this project.', next: 'Add or enable one: `ptbk tool list`, then `ptbk tool enable <name>` or `ptbk tool add HARNESS …`.' };
    let selected: Extract<RouteResolution, { kind: 'routable' }> | undefined;
    let declined: Exclude<RouteResolution, { kind: 'routable' }> | undefined;
    const completed = await completeWithDefaults(constrained, context, {
        selectors: options.selectors,
        agentName: agent.name,
        tool: options.tool,
        acceptRow: async (row) => {
            const route = await routeConcrete(agent, row, context, { tool: options.tool, sources: { agent: options.sources?.agent, harness: 'plugin default in tools order', model: row.model === requirement.rows[0]?.model ? 'requirement' : 'plugin default', thinkingLevel: 'plugin default', ...options.sources } });
            if (route.kind === 'routable') {
                selected = route;
                return true;
            }
            // A temporary resource wait is more informative than a different rejected alternative.
            if (!declined || (declined.kind !== 'blocked' && route.kind === 'blocked')) declined = route;
            return false;
        },
    });
    if (selected) return selected;
    if (completed.impossible) return { kind: 'incompatible', reason: completed.reason ?? 'No compatible combination exists.' };
    return declined ?? { kind: 'blocked', reason: completed.reason ?? 'No usable harness.', ...(completed.availability ? { availability: completed.availability } : {}) };
}

/**
 * Router's own engine-generated MODEL is a preference, explicitly identified by its matching template NOTE.
 * A custom/edited MODEL remains binding, and inherited requirements are never relaxed. This bootstrap cannot
 * recursively request Router's own assignment: it deterministically chooses a compatible available alternative.
 * @private routing
 */
export async function routeRouter(agent: EffectiveAgent, context: RoutingContext, requirement: ModelConstraint = UNCONSTRAINED, selectors: readonly string[] = []): Promise<RouteResolution> {
    const document = agent.definition?.document;
    const own = document ? modelOfDocument(document).constraint : undefined;
    const preferred = own?.rows.length === 1 ? own.rows[0] : undefined;
    const generated = preferred && document && commitmentsOf(document, 'NOTE').some((note) => note.body === `ptbk-generated-router-model: ${formatModelRow(preferred)}`);
    if (generated) {
        const parent = agent.chain[1] ? await resolveEffectiveAgent(context.catalog, toReference(agent.chain[1]!)) : undefined;
        // A missing/unusable inheritance chain is not evidence that the preferred MODEL can be relaxed.
        if (parent?.diagnostics.some(diagnostic => diagnostic.severity === 'error')) return { kind: 'blocked', reason: parent.diagnostics.map(diagnostic => diagnostic.message).join(' ') };
        const effective = { ...agent, model: parent?.model ?? UNCONSTRAINED };
        const requested = intersectModels(requirement, { rows: [preferred!], explicit: true });
        const preferredRoute = await routeWithDefaults(effective, requested, context, { selectors });
        if (preferredRoute.kind === 'routable') return preferredRoute;
        return await routeWithDefaults(effective, requirement, context, { selectors });
    }
    const constraint = executionConstraint(agent, requirement);
    const row = determinedRow(constraint, hasThinking);
    if (!row) {
        // Several complete alternatives are explicit options, not an invitation to choose outside them.
        if (constraint.rows.length > 1 && constraint.rows.every(row => determinedRow({ rows: [row], explicit: true }, hasThinking))) return await routeWithDefaults(agent, requirement, context, { selectors });
        return { kind: 'needs-assignment', reason: `MODEL is not fully determined (${describeModel(constraint)}); Router cannot assign itself.` };
    }
    return await routeConcrete(agent, row, context);
}

/**
 * Resolves the agent and concrete execution of a task without calling any model.
 *
 * A Book task runs with a fully determined compatible MODEL (the intersection of its agent's and its own). Router
 * normally completes unresolved choices. A known agent may use compatible defaults for repair work or when scheduling
 * explicitly allows degraded routing while Router is unavailable. The Book's constraints remain unchanged.
 * Contradictions and combinations no configured tool can serve are `incompatible`, temporary unavailability is a wait.
 *
 * @private routing
 */
export async function resolveRoute(task: Task, context: RoutingContext, options: { readonly allowDefaultAssignment?: boolean; readonly allowPreferenceFallback?: boolean } = {}): Promise<RouteResolution> {
    const book = task.source.kind === 'book';
    if (book && !task.priority.resolved) return { kind: 'needs-assignment', reason: `TASK PRIORITY "${task.priority.raw}" needs interpretation; Router will resolve it with the routing.` };
    let agentReference = task.routing.agent;
    let agentSource = 'task requirement (TASK AGENT)';
    if (!agentReference) {
        if (book) {
            if (task.routing.model.explicit) {
                const available = await completeWithDefaults(task.routing.model, context);
                if (!available.row && available.availability) return { kind: 'blocked', reason: available.reason ?? 'Waiting for an eligible harness.', availability: available.availability };
            }
            return { kind: 'needs-assignment', reason: 'No TASK AGENT yet; Router will assign it first.' };
        }
        agentReference = setting<string>(context.settings, 'routing.defaultAgent');
        agentSource = `default agent (routing.defaultAgent from ${context.settings.sources['routing.defaultAgent'] ?? 'default'})`;
    }
    const agent = await resolveEffectiveAgent(context.catalog, toReference(agentReference));
    // Fixer's repair work is never blocked by problematic MODEL content in its own chain (typically Adam's): that is
    // what it repairs, the content reads as no constraint and the repair's own MODEL decides (no repair deadlock).
    const repair = /^maintenance:/i.test(task.origin ?? '') && agent.normalized === normalizeAgentName('Fixer');
    const agentErrors = agent.diagnostics.filter((diagnostic) => diagnostic.severity === 'error' && !(repair && diagnostic.commitment === 'MODEL'));
    if (agentErrors.length) {
        return { kind: 'blocked', reason: agentErrors.map((diagnostic) => `${diagnostic.path ? `${diagnostic.path}: ` : ''}${diagnostic.message}`).join(' '), next: 'Fix the agent definition or the TASK AGENT reference.' };
    }
    if (book && ['router', 'manager'].includes(agent.normalized) && (/^assignment for\b/i.test(task.origin ?? '') || task.title === 'Routing probe')) {
        const routed = await routeRouter(agent, context, task.routing.model, task.routing.runners);
        // A generated Router preference may relax to another compatible harness. A custom partial Router MODEL still
        // uses the queue's explicit degraded-routing permission to complete only its missing execution dimensions.
        if (routed.kind !== 'needs-assignment' || !options.allowDefaultAssignment) return routed;
    }
    const constraint = executionConstraint(agent, task.routing.model);
    if (isImpossible(constraint)) {
        return { kind: 'incompatible', reason: `${agent.name}'s MODEL (${describeModel(agent.model)}) and the task's MODEL (${describeModel(task.routing.model)}) have no combination in common.`, next: 'Change one of the MODEL requirements (Fixer gets a repair task).' };
    }
    // Markdown sections cannot receive Router's committed refinement: their default agent runs with plugin defaults.
    if (!book) return await routeWithDefaults(agent, task.routing.model, context, { selectors: task.routing.runners, sources: { agent: agentSource } });
    const row = determinedRow(constraint, hasThinking);
    if (!row && (repair || options.allowDefaultAssignment)) {
        if (hasBlockingDiagnostics(task)) return { kind: 'blocked', reason: 'The task definition has errors; execution defaults cannot replace an invalid requirement.', next: 'Fix the task definition.' };
        const source = repair ? 'independent maintenance routing within MODEL requirements' : 'Router unavailable; compatible defaults within MODEL requirements';
        return await routeWithDefaults(agent, task.routing.model, context, { selectors: task.routing.runners, sources: { agent: agentSource, harness: source, model: source, thinkingLevel: source, runtime: source } });
    }
    if (!row) {
        const available = await completeWithDefaults(constraint, context, { selectors: task.routing.runners, agentName: agent.name });
        if (!available.row && available.availability) return { kind: 'blocked', reason: available.reason ?? 'Waiting for an eligible harness.', availability: available.availability };
        return { kind: 'needs-assignment', reason: `MODEL is not fully determined (${describeModel(constraint)}); Router completes it.` };
    }
    if (!selectorsMatch(task.routing.runners, agent.name, harnessPluginId(row.harness!), row.model)) {
        return { kind: 'incompatible', reason: `Selectors ${task.routing.runners.map((selector) => `\`${selector}\``).join(' ')} do not match ${agent.name} with ${formatModelRow(row)}.` };
    }
    const modelSource = task.routing.model.explicit ? `MODEL of ${task.ref}${task.routing.legacyControls ? ' (former TASK controls)' : ''}` : `MODEL of ${agent.name}`;
    const preferred = await routeConcrete(agent, row, context, { sources: { agent: agentSource, harness: modelSource, model: modelSource, thinkingLevel: row.thinking ? modelSource : undefined, runtime: modelSource } });
    if (preferred.kind !== 'blocked' || !preferred.availability || options.allowPreferenceFallback === false) return preferred;
    const original = originalRoutingModel(task);
    if (!original) return preferred; // No proof that an existing concrete requirement was only Router's preference.
    const fallback = await routeWithDefaults(agent, original, context, { selectors: task.routing.runners, sources: { agent: agentSource, harness: 'compatible fallback for temporarily unavailable Router preference' } });
    return fallback.kind === 'routable' ? fallback : preferred;
}

/**
 * Execution of a read-only turn outside the queue (a TURN TO consultation, a chat routing call): the agent's MODEL
 * within read-only-capable harnesses, completed with plugin defaults and preferring the given harness.
 *
 * @private routing
 */
export async function readOnlyRoute(agent: EffectiveAgent, preferredHarness: string | undefined, context: RoutingContext, requirement: ModelConstraint = UNCONSTRAINED): Promise<RouteResolution> {
    // Availability is not part of an agent's MODEL. Keeping enabled read-only variants in the constraint avoids
    // declaring a pinned temporarily unavailable agent incompatible; routeWithDefaults skips unavailable offers.
    const enabled = context.pool.enabled();
    const readOnly = [preferredHarness, ...enabled].filter((id, index, all): id is string => Boolean(id) && enabled.includes(id!) && all.indexOf(id) === index && Boolean(harnessPlugin(id!)?.capabilities.readOnly));
    if (!readOnly.length) return { kind: 'blocked', reason: 'No usable harness supports read-only turns.' };
    const allowed: ModelConstraint = { rows: readOnly.map((id) => ({ harness: harnessPlugin(id)!.variant })), explicit: true };
    return await routeWithDefaults(agent, intersectModels(requirement, allowed), context);
}
