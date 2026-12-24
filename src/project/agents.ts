import { withdrawnKeyword } from '../book/commitments.js';
import { UNCONSTRAINED, intersectModels, modelOfDocument, type ModelConstraint } from '../book/model.js';
import { commitmentsOf, knowledgeCommitments, singleValue, type BookDocument } from '../book/parse.js';
import { engineKnowledgeOf, findAgentReferences, invalidReferenceMessage, isProjectLanguageReference, normalizeAgentName, parseReferenceValue, type SystemAgentName } from '../book/references.js';
import { BookIndex, type BookDiagnostic as BookIndexDiagnostic, type BookEntry, type BookTier } from './books.js';
import { engineKnowledge, expertInstructions } from './expert.js';
import { loadSettings } from './config.js';
import { projectLanguageLabel } from './language.js';
import { projectAt } from './workspace.js';
import { INTEGRATION_KEYWORDS, matchesIntegrationWithdrawal } from '../integrations/declarations.js';

/**
 * Lookup tier of a project agent definition (tier 1 are the engine system agents); see `BookTier`.
 *
 * @private agent resolution
 */
export type AgentTier = BookTier;

/**
 * One agent Book found in the project (an entry of the shared Book index).
 *
 * @private agent resolution
 */
export type AgentDefinition = BookEntry & { readonly kind: 'agent' };

/**
 * A problem with agent definitions, located in a file.
 *
 * @private agent resolution
 */
export type AgentDiagnostic = BookIndexDiagnostic & {
    /** `MODEL` when the problem is in MODEL content (it reads as no constraint; the instructions stay intact). */
    readonly commitment?: 'MODEL';
};

/**
 * Result of resolving an agent reference.
 *
 * Name lookup is shared by agents, tasks and chats: when the winning Book is not an agent, that is a reference error
 * (`wrong-kind`), never a reason to pick a lower-priority agent.
 *
 * @private agent resolution
 */
export type AgentResolution =
    | { readonly kind: 'system-agent'; readonly name: SystemAgentName }
    | { readonly kind: 'agent'; readonly definition: AgentDefinition; readonly shadowed: readonly BookEntry[] }
    | { readonly kind: 'wrong-kind'; readonly entry: BookEntry }
    | { readonly kind: 'missing'; readonly incomplete?: string }
    | { readonly kind: 'invalid'; readonly reason: string };

/**
 * Agent view of the project's shared Book index.
 *
 * @private agent resolution
 */
export class AgentCatalog {
    private constructor(public readonly index: BookIndex) {}

    /** Absolute project root. */
    public get root(): string {
        return this.index.projectRoot;
    }

    /** Absolute agents directory. */
    public get agentsDirectory(): string {
        return this.index.rootPath('agents');
    }

    /** Problems of the project's Books (shadowed duplicates, malformed sources, reserved names). */
    public get diagnostics(): readonly AgentDiagnostic[] {
        return this.index.diagnostics;
    }

    /**
     * Loads the project's Books (read-only; never creates files).
     */
    public static async load(root: string, agentsDirectory = 'agents', tasksDirectory = 'tasks'): Promise<AgentCatalog> {
        return new AgentCatalog(await BookIndex.load(root, { agents: agentsDirectory, tasks: tasksDirectory }));
    }

    /** Searches Git-ignored content (tier 4), once. */
    public async loadIgnoredTier(): Promise<void> {
        await this.index.loadIgnoredTier();
    }

    /** All loaded agent definitions in resolution order. */
    public all(): readonly AgentDefinition[] {
        return this.index.all().filter((entry): entry is AgentDefinition => entry.kind === 'agent');
    }

    /**
     * Ordinary project roles: winning, non-hidden agents outside ignored content — candidates for Router assignment,
     * goal discovery and the default chat picker.
     */
    public ordinary(): AgentDefinition[] {
        return this.index.winners('agent').filter((entry): entry is AgentDefinition => entry.kind === 'agent' && entry.tier !== 4 && !entry.hidden);
    }

    /**
     * Resolves a reference (`@Name`, `{Name}` or a bare name) through the shared ordered resolver.
     */
    public async resolve(reference: string): Promise<AgentResolution> {
        const resolution = await this.index.resolve(reference);
        if (resolution.kind === 'engine-knowledge') return { kind: 'invalid', reason: `@${resolution.name} is engine knowledge; use IMPORT or KNOWLEDGE.` };
        if (resolution.kind !== 'book') return resolution;
        if (resolution.entry.kind === 'invalid') {
            const error = resolution.entry.document.diagnostics.find((diagnostic) => diagnostic.severity === 'error');
            return { kind: 'invalid', reason: `${resolution.entry.relativePath} is not a valid Book${error ? `: ${error.message}` : '.'}` };
        }
        if (resolution.entry.kind !== 'agent') return { kind: 'wrong-kind', entry: resolution.entry };
        return { kind: 'agent', definition: resolution.entry as AgentDefinition, shadowed: resolution.shadowed };
    }
}

/**
 * Describes a resolution failure for diagnostics.
 *
 * @private agent resolution
 */
export function describeResolution(reference: string, resolution: AgentResolution): string | undefined {
    switch (resolution.kind) {
        case 'agent':
        case 'system-agent':
            return undefined;
        case 'wrong-kind':
            return `${reference} names the ${resolution.entry.kind} ${resolution.entry.relativePath}, not an agent (the first Book with that name wins).`;
        case 'missing':
            return `Agent ${reference} was not found${resolution.incomplete ? ` (lookup incomplete: ${resolution.incomplete})` : ''}.`;
        case 'invalid':
            return resolution.reason;
    }
}

/**
 * One instruction of an effective agent, attributed to its source.
 *
 * @private agent resolution
 */
export type EffectiveInstruction = {
    /** Canonical keyword, or `PROSE` for natural text. */
    readonly keyword: string;
    /** Instruction text. */
    readonly text: string;
    /** Agent name supplying it. */
    readonly agent: string;
    /** Project-relative path, or `engine` for Expert. */
    readonly source: string;
    /** This language was resolved from the project's default rather than specified by the agent. */
    readonly isProjectLanguage?: true;
    /** For DELETE: the kind of commitment it withdraws (from `DELETE RULE …`). */
    readonly target?: string;
};

/**
 * Learning permission of an agent's own Book.
 *
 * @private agent resolution
 */
export type LearningPolicy = { readonly open: true; readonly limits?: string } | { readonly open: false };

/**
 * An agent with its inherited and imported instructions resolved.
 *
 * @private agent resolution
 */
export type EffectiveAgent = {
    /** Display name. */
    readonly name: string;
    /** Normalized identity (stable across moves). */
    readonly normalized: string;
    /** Definition for project agents; undefined for Expert, whose own layer is engine-owned. */
    readonly definition?: AgentDefinition;
    /** Inheritance chain from the agent to its foundation. */
    readonly chain: readonly string[];
    /** Instructions in effective order (foundation first). */
    readonly instructions: readonly EffectiveInstruction[];
    /** Local GOAL texts. */
    readonly goals: readonly string[];
    /** TEAM texts (local and inherited). */
    readonly team: readonly string[];
    /** Agent's own learning permission. */
    readonly learning: LearningPolicy;
    /**
     * Effective MODEL: the durable execution requirement, intersecting the MODEL of every Book in the inheritance
     * chain (a descendant cannot silently relax its foundation's explicit restriction).
     */
    readonly model: ModelConstraint;
    /** Problems; any error makes the agent unusable. */
    readonly diagnostics: readonly AgentDiagnostic[];
};

/**
 * Keywords that are not instructions for the model.
 */
const NON_INSTRUCTION_KEYWORDS = new Set(['FROM', 'IMPORT', 'OPEN', 'CLOSED', 'NOTE', 'DELETE', 'ENTITY', 'LINK', 'MODEL']);

/**
 * Determines the learning permission declared by an agent's own Book.
 *
 * @private agent resolution
 */
export function learningPolicyOf(document: BookDocument): LearningPolicy {
    const last = [...document.commitments].reverse().find((commitment) => commitment.keyword === 'OPEN' || commitment.keyword === 'CLOSED');
    if (!last || last.keyword === 'OPEN') return { open: true, limits: last?.body || undefined };
    return { open: false };
}

/**
 * Resolves the effective definition of an agent (inheritance, imports, deletions).
 *
 * @private agent resolution
 */
export async function resolveEffectiveAgent(catalog: AgentCatalog, reference: string, draft?: AgentDefinition): Promise<EffectiveAgent> {
    const diagnostics: AgentDiagnostic[] = [];
    const resolution = draft ? { kind: 'agent' as const, definition: draft } : await catalog.resolve(reference);
    if (resolution.kind === 'system-agent') {
        if (resolution.name === 'Expert') {
            const inherited = await inheritanceOf(catalog, 'Expert', diagnostics);
            return {
                name: 'Expert',
                normalized: 'expert',
                chain: inherited.chain,
                instructions: await resolveProjectLanguage(catalog, applyDeletions(inherited.layers.reverse().flat(), 'engine', diagnostics)),
                goals: [],
                team: inherited.team,
                learning: { open: false },
                model: inherited.model,
                diagnostics,
            };
        }
        diagnostics.push({ path: '', line: 0, message: `${resolution.name} is an engine system agent and cannot perform tasks.`, severity: 'error' });
        return { name: resolution.name, normalized: normalizeAgentName(resolution.name), chain: [], instructions: [], goals: [], team: [], learning: { open: false }, model: UNCONSTRAINED, diagnostics };
    }
    if (resolution.kind !== 'agent') {
        diagnostics.push({ path: '', line: 0, message: describeResolution(reference, resolution)!, severity: 'error' });
        const parsed = parseReferenceValue(reference);
        return {
            name: parsed?.name ?? reference,
            normalized: parsed?.normalized ?? normalizeAgentName(reference),
            chain: [],
            instructions: [],
            goals: [],
            team: [],
            learning: { open: false },
            model: UNCONSTRAINED,
            diagnostics,
        };
    }
    const target = resolution.definition;
    const inherited = await inheritanceOf(catalog, target, diagnostics);
    return {
        name: target.name,
        normalized: target.normalized,
        definition: target,
        chain: inherited.chain,
        instructions: await resolveProjectLanguage(catalog, applyDeletions(inherited.layers.reverse().flat(), target.relativePath, diagnostics)),
        goals: commitmentsOf(target.document, 'GOAL').map((goal) => goal.body),
        team: inherited.team,
        learning: learningPolicyOf(target.document),
        model: inherited.model,
        diagnostics,
    };
}

/**
 * Expands the inherited project default after IMPORT, FROM and DELETE have composed the Book. A concrete LANGUAGE
 * remains authoritative, and an unset project language contributes no instruction. Never cache the current setting
 * with the catalog: previews and new agent turns must read the same live value without rewriting the Book.
 */
async function resolveProjectLanguage(catalog: AgentCatalog, instructions: EffectiveInstruction[]): Promise<EffectiveInstruction[]> {
    const defaults = instructions.filter((instruction) => instruction.keyword === 'LANGUAGE' && isProjectLanguageReference(instruction.text));
    const inherited = defaults.at(-1);
    if (!inherited) return instructions;
    const explicit = instructions.some((instruction) => instruction.keyword === 'LANGUAGE' && !defaults.includes(instruction));
    const language = explicit ? undefined : (await loadSettings(projectAt(catalog.index.projectRoot))).projectLanguage;
    return instructions.flatMap((instruction) => {
        if (!defaults.includes(instruction)) return [instruction];
        return instruction === inherited && language ? [{ ...instruction, text: projectLanguageLabel(language.tag), isProjectLanguage: true as const }] : [];
    });
}

/**
 * Walks one FROM chain from its start to its foundation. The engine-owned Expert is an ordinary step of that chain:
 * it adds the running engine's expertise on top of **this project's Adam** (never a separate universal Adam), so
 * knowledge referenced by Adam reaches Expert and everything inheriting it, and Adam -> Expert -> Adam is a cycle.
 */
async function inheritanceOf(catalog: AgentCatalog, start: AgentDefinition | 'Expert', diagnostics: AgentDiagnostic[]): Promise<{ chain: string[]; layers: EffectiveInstruction[][]; team: string[]; model: ModelConstraint }> {
    let model: ModelConstraint = UNCONSTRAINED;
    const chain: string[] = [];
    const layers: EffectiveInstruction[][] = [];
    const team: string[] = [];
    const visited = new Set<string>();
    let current: AgentDefinition | 'Expert' | undefined = start;
    while (current) {
        if (current === 'Expert') {
            if (visited.has('expert')) {
                diagnostics.push({ path: 'engine', line: 0, message: `Inheritance cycle: ${[...chain, 'Expert'].join(' → ')}.`, severity: 'error' });
                break;
            }
            visited.add('expert');
            // Asked directly, Expert is the role itself; below a project agent its layer is inherited knowledge.
            layers.push([{ keyword: chain.length ? 'KNOWLEDGE' : 'PERSONA', text: await expertInstructions(), agent: 'Expert', source: 'engine' }]);
            chain.push('Expert');
            const adam = await catalog.resolve('Adam');
            if (adam.kind !== 'agent') {
                // Engine expertise stays usable to repair the project, but no unrelated Adam is substituted silently.
                diagnostics.push({ path: 'engine', line: 0, message: `Expert inherits this project's Adam, which is not available: ${describeResolution('Adam', adam) ?? 'it is not a project agent.'}`, severity: 'warning' });
                break;
            }
            current = adam.definition;
            continue;
        }
        if (visited.has(current.normalized)) {
            diagnostics.push({ path: current.relativePath, line: 0, message: `Inheritance cycle: ${[...chain, current.name].join(' → ')}.`, severity: 'error' });
            break;
        }
        visited.add(current.normalized);
        chain.push(current.name);
        layers.push(await localInstructions(catalog, current, diagnostics, new Set([current.normalized])));
        for (const commitment of commitmentsOf(current.document, 'TEAM')) team.push(commitment.body);
        const own = modelOfDocument(current.document);
        for (const diagnostic of own.diagnostics) diagnostics.push({ path: current.relativePath, line: diagnostic.line, message: diagnostic.message, severity: diagnostic.severity, commitment: 'MODEL' });
        model = intersectModels(model, own.constraint);
        const from = singleValue(current.document, 'FROM');
        if (from.conflict) diagnostics.push({ path: current.relativePath, line: from.conflict.line, message: from.conflict.message, severity: 'error' });
        const parentReference = from.value ?? 'Adam';
        const parentParsed = parseReferenceValue(parentReference);
        if (!parentParsed) {
            diagnostics.push({ path: current.relativePath, line: (from.commitment?.startLine ?? 0) + 1, message: `FROM ${invalidReferenceMessage(parentReference)}`, severity: 'error' });
            break;
        }
        const parent = await catalog.resolve(parentReference);
        if (parent.kind === 'system-agent') {
            if (parent.name === 'Void') break;
            if (parent.name === 'User') {
                diagnostics.push({ path: current.relativePath, line: (from.commitment?.startLine ?? 0) + 1, message: 'User cannot be an inheritance parent (FROM @User is invalid).', severity: 'error' });
                break;
            }
            current = 'Expert';
            continue;
        }
        if (parent.kind !== 'agent') {
            diagnostics.push({
                path: current.relativePath,
                line: (from.commitment?.startLine ?? 0) + 1,
                message: `${describeResolution(parentReference, parent)}${from.value ? '' : ' (implicit parent of every agent without FROM)'}`,
                severity: 'error',
            });
            break;
        }
        current = parent.definition;
    }
    return { chain, layers, team, model };
}

/**
 * Collects one Book's own instructions, inlining IMPORTs at their position.
 */
async function localInstructions(catalog: AgentCatalog, definition: { document: Pick<BookDocument, 'commitments'>; relativePath: string; name: string }, diagnostics: AgentDiagnostic[], importing: Set<string>): Promise<EffectiveInstruction[]> {
    const result: EffectiveInstruction[] = [];
    for (const commitment of definition.document.commitments) {
        if (commitment.keyword === 'IMPORT' || commitment.keyword === 'KNOWLEDGE') {
            const parsed = parseReferenceValue(commitment.body);
            const knowledge = parsed && (commitment.keyword === 'IMPORT' || /^(@[^\s{}]+|\{[^{}]+\})$/.test(parsed.raw)) && engineKnowledgeOf(parsed.normalized);
            if (knowledge) {
                result.push({ keyword: 'KNOWLEDGE', text: await engineKnowledge(knowledge), agent: knowledge, source: 'engine' });
                continue;
            }
        }
        if (commitment.keyword === 'IMPORT') {
            const imported = await catalog.resolve(commitment.value);
            if (imported.kind !== 'agent') {
                diagnostics.push({
                    path: definition.relativePath,
                    line: commitment.startLine + 1,
                    message: `IMPORT ${commitment.value}: ${describeResolution(commitment.value, imported) ?? 'only project agents can be imported.'}`,
                    severity: 'error',
                });
                continue;
            }
            if (importing.has(imported.definition.normalized)) {
                diagnostics.push({ path: definition.relativePath, line: commitment.startLine + 1, message: `IMPORT cycle through ${imported.definition.name}.`, severity: 'error' });
                continue;
            }
            result.push(...(await localInstructions(catalog, imported.definition, diagnostics, new Set([...importing, imported.definition.normalized]))));
            continue;
        }
        if (commitment.keyword === 'DELETE') {
            result.push({ keyword: 'DELETE', text: commitment.body, agent: definition.name, source: definition.relativePath, target: withdrawnKeyword(commitment.written) });
            continue;
        }
        if (NON_INSTRUCTION_KEYWORDS.has(commitment.keyword) || commitment.definition.unknown || commitment.definition.scope === 'task' || commitment.definition.scope === 'chat') continue;
        if (commitment.body) result.push({ keyword: commitment.keyword, text: commitment.body, agent: definition.name, source: definition.relativePath });
    }
    return result;
}

/**
 * Normalizes text for DELETE matching.
 */
function comparable(text: string): string {
    return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Applies DELETE instructions to earlier instructions.
 */
function applyDeletions(instructions: EffectiveInstruction[], path: string, diagnostics: AgentDiagnostic[]): EffectiveInstruction[] {
    const result: EffectiveInstruction[] = [];
    for (const instruction of instructions) {
        if (instruction.keyword !== 'DELETE') {
            result.push(instruction);
            continue;
        }
        const keyword = instruction.target;
        const text = comparable(instruction.text);
        const candidates = result
            .map((item, index) => ({ item, index }))
            .filter(({ item }) => (!keyword || item.keyword === keyword) && (INTEGRATION_KEYWORDS.some((key) => key === item.keyword)
                ? matchesIntegrationWithdrawal(item.keyword, item.text, instruction.text) : comparable(item.text) === text));
        if (candidates.length === 0) {
            diagnostics.push({ path, line: 0, message: `DELETE "${instruction.text}" matches no earlier commitment.`, severity: 'warning' });
        } else if (new Set(candidates.map(({ item }) => item.keyword)).size > 1) {
            diagnostics.push({ path, line: 0, message: `DELETE "${instruction.text}" is ambiguous; prefix it with the commitment keyword.`, severity: 'error' });
        } else {
            for (const { index } of candidates.reverse()) result.splice(index, 1);
        }
    }
    return result;
}

/**
 * Agent references found in TEAM texts.
 *
 * @private agent resolution
 */
export function teamReferences(agent: EffectiveAgent): string[] {
    return [...new Set(agent.team.flatMap((text) => findAgentReferences(text).map((reference) => reference.raw)))];
}

/**
 * Validates every loaded agent (inheritance termination, reserved names, Teacher closure) for `lint`/`fix`/init.
 *
 * @private agent resolution
 */
export async function validateAgents(catalog: AgentCatalog): Promise<AgentDiagnostic[]> {
    const diagnostics: AgentDiagnostic[] = [...catalog.diagnostics];
    for (const definition of catalog.all()) {
        if (definition.tier === 4) continue;
        const effective = await resolveEffectiveAgent(catalog, `{${definition.name}}`);
        if (effective.definition !== definition) continue;
        for (const diagnostic of effective.diagnostics) {
            if (!diagnostics.some((existing) => existing.message === diagnostic.message && existing.path === diagnostic.path)) diagnostics.push(diagnostic);
        }
        if (definition.normalized === 'teacher' && effective.learning.open) {
            diagnostics.push({
                path: definition.relativePath,
                line: 0,
                message: 'Teacher must end with CLOSED; an open Teacher would teach itself in an endless loop. Learning tasks are not run until this is fixed.',
                severity: 'error',
            });
        }
        const openOrClosed = definition.document.commitments.filter((commitment) => commitment.keyword === 'OPEN' || commitment.keyword === 'CLOSED');
        const lastCommitment = definition.document.commitments[definition.document.commitments.length - 1];
        if (openOrClosed.length && lastCommitment && lastCommitment.keyword !== 'OPEN' && lastCommitment.keyword !== 'CLOSED') {
            diagnostics.push({ path: definition.relativePath, line: openOrClosed[0]!.startLine + 1, message: 'OPEN/CLOSED should be the final declaration.', severity: 'warning' });
        }
        if (new Set(openOrClosed.map((commitment) => commitment.keyword)).size > 1) {
            diagnostics.push({ path: definition.relativePath, line: openOrClosed[0]!.startLine + 1, message: 'OPEN and CLOSED conflict; the final declaration wins.', severity: 'warning' });
        }
    }
    return diagnostics;
}


/** Composes explicit task/chat knowledge and imports with the speaking agent's own context. @private Book resolution */
export async function withBookKnowledge(agent: EffectiveAgent, catalog: AgentCatalog, document: Pick<BookDocument, 'name' | 'commitments'> & Partial<Pick<BookDocument, 'kind'>>, path: string): Promise<EffectiveAgent> {
    const commitments = knowledgeCommitments(document);
    if (!commitments.length) return agent;
    const diagnostics: AgentDiagnostic[] = [];
    const instructions = await localInstructions(catalog, { document: { commitments }, name: document.name, relativePath: path }, diagnostics, new Set());
    const additions = applyDeletions(instructions, path, diagnostics);
    const errors = diagnostics.filter((item) => item.severity === 'error');
    if (errors.length) throw new Error(errors.map((item) => `${item.path}:${item.line}: ${item.message}`).join('\n'));
    return { ...agent, instructions: [...agent.instructions, ...additions], diagnostics: [...agent.diagnostics, ...diagnostics] };
}
