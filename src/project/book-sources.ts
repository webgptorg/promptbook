import { readFile } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { PtbkError } from '../common/errors.js';
import { confinePath, sha256, toProjectRelative } from '../common/fs.js';
import { convertLegacyBook } from '../book/convert.js';
import { normalizeAgentName } from '../book/references.js';
import { renderCommitment, renderDeclaration } from '../book/write.js';
import { renderModelLines, modelOfDocument } from '../book/model.js';
import { parseBook, type BookDiagnostic, type EntityKind } from '../book/parse.js';
import { parseChatBook } from '../chats/chat-book.js';
import { readTaskBook } from '../tasks/book-task.js';
import { resolveEffectiveAgent, type EffectiveAgent, type AgentCatalog } from './agents.js';
import { engineKnowledge, EXPERT_BOOK } from './expert.js';
import { RUNTIME_DIRECTORY_NAME } from './workspace.js';

/**
 * A source request. A draft is transient and used only for a resolved preview.
 *
 * @private Book sources
 */
export type BookSourceQuery = { readonly reference?: string; readonly path?: string; readonly resolved?: boolean; readonly draft?: string };

/** A Book or immutable engine source for the shared viewer. @private Book sources */
export type BookSource = {
    /** Project-relative source path (`engine` for Expert). */
    readonly path: string;
    /** Declared name. */
    readonly name: string;
    /** Declared kind (`engine` for the engine-owned Expert). */
    readonly kind: EntityKind | 'invalid' | 'engine';
    /** The literal source text (never regenerated). */
    readonly text: string;
    /** Content revision; a save based on another revision is a conflict. */
    readonly revision: string;
    /** Whether it is a project-owned Book that can be edited here. */
    readonly editable: boolean;
    /** Why it is not editable. */
    readonly reason?: string;
    /** Detected problems with source context (warnings never prevent saving). */
    readonly diagnostics: readonly BookDiagnostic[];
};

/**
 * Detected problems of a Book's content: syntax, unknown or misplaced commitments, invalid MODEL and the kind's own
 * controls. They describe whether the source can be interpreted safely; they are never a reason to refuse saving.
 *
 * @private Book sources
 */
export function bookContentDiagnostics(text: string, relativePath: string): BookDiagnostic[] {
    const document = parseBook(text);
    const diagnostics: BookDiagnostic[] = [...document.diagnostics];
    const add = (items: readonly BookDiagnostic[]): void => {
        for (const item of items) if (!diagnostics.some((existing) => existing.line === item.line && existing.message === item.message)) diagnostics.push(item);
    };
    if (document.kind === 'agent') add(modelOfDocument(document).diagnostics);
    else if (document.kind === 'task') add(readTaskBook({ source: text, path: relativePath, relativePath, order: 0, timeZone: 'UTC' })?.diagnostics ?? []);
    else if (document.kind === 'chat') add(parseChatBook(text).diagnostics);
    return diagnostics.sort((a, b) => a.line - b.line);
}

/**
 * Parses an App draft with the engine's Book grammar. The old name-line syntax is accepted just as it is when
 * creating an agent. The result is a project agent Book, never another Book kind or executable UI code.
 *
 * @private Book sources
 */
export function agentBookDraft(source: string, addressedAgent?: string): {
    readonly text: string;
    readonly diagnostics: readonly BookDiagnostic[];
} {
    let text = source;
    let document = parseBook(text);
    if (document.kind !== 'agent') {
        const converted = convertLegacyBook(source, 'agents');
        if (converted.kind === 'converted' && converted.entity === 'agent') {
            text = converted.content;
            document = parseBook(text);
        }
    }
    const diagnostics = bookContentDiagnostics(text, 'draft.book');
    if (document.kind !== 'agent' || !document.name.trim()) {
        diagnostics.unshift({ line: 1, message: 'The first line must name the agent (AGENT <name>).', severity: 'error' });
    } else if (addressedAgent !== undefined && normalizeAgentName(document.name) !== normalizeAgentName(addressedAgent)) {
        diagnostics.unshift({
            line: document.headerLine + 1,
            message: 'Keep the name of the selected agent. Renaming a Book changes its identity and references.',
            severity: 'error',
        });
    }
    return { text, diagnostics };
}

/**
 * Whether a project-relative path may hold an editable project Book (never runtime state, evidence or Git data).
 */
function editablePath(relativePath: string): boolean {
    const first = relativePath.split('/')[0];
    return relativePath.toLowerCase().endsWith('.book') && first !== RUNTIME_DIRECTORY_NAME && first !== 'traces' && first !== 'actions' && first !== '.git' && first !== 'node_modules' && !relativePath.startsWith('..');
}

/**
 * Reads a Book by reference (`@Developer`, `{Task name}`) or project-relative path, with its revision and detected
 * problems. Engine-owned Expert is shown read-only and is never materialized as a project file.
 *
 * @private Book sources
 */
export async function readBookSource(projectRoot: string, catalog: AgentCatalog, input: BookSourceQuery): Promise<BookSource> {
    let path: string | undefined;
    if (input.path) path = await confinePath(projectRoot, resolve(projectRoot, input.path));
    else if (input.reference) {
        const resolution = await catalog.index.resolve(input.reference);
        if (resolution.kind === 'engine-knowledge') {
            const text = await engineKnowledge(resolution.name);
            return { path: `engine/@${resolution.name}`, name: resolution.name, kind: 'engine', text, revision: sha256(text), editable: false, diagnostics: [] };
        }
        if (resolution.kind === 'system-agent') {
            if (resolution.name !== 'Expert') throw new PtbkError(`${resolution.name} is an engine system agent without a source.`, { kind: 'usage' });
            if (input.resolved) return resolvedSource(await resolveEffectiveAgent(catalog, 'Expert'), 'engine');
            const text = EXPERT_BOOK;
            return { path: 'engine', name: 'Expert', kind: 'engine', text, revision: sha256(text), editable: false, reason: 'Expert is engine-owned (updated with ptbk itself); inherit it with FROM @Expert to customize.', diagnostics: [] };
        }
        if (resolution.kind !== 'book') throw new PtbkError(`No Book named ${input.reference}.`, { kind: 'not-found' });
        path = resolution.entry.path;
    } else throw new PtbkError('Name a Book by reference or path.', { kind: 'usage' });
    const relativePath = toProjectRelative(projectRoot, path).split(sep).join('/');
    const activitySource = relativePath.startsWith('actions/') && relativePath.endsWith('.book') && catalog.index.all().some(entry => entry.path === path && entry.kind === 'activity');
    if (!editablePath(relativePath) && !activitySource) throw new PtbkError(`${relativePath} is not an editable project Book.`, { kind: 'usage', next: ['Open agent, task or chat Books of the project (.book files outside .ptbk/, traces/ and actions/).'] });
    const text = await readFile(path, 'utf8').catch(() => {
        throw new PtbkError(`The Book ${relativePath} cannot be read.`, { kind: 'not-found' });
    });
    const document = parseBook(input.resolved ? input.draft ?? text : text);
    if (input.resolved) {
        const entry = catalog.index.all().find((item) => item.path === path);
        if (document.kind !== 'agent' || !entry) throw new PtbkError('The preview needs an AGENT declaration in an indexed Book.', { kind: 'usage' });
        const effective = await resolveEffectiveAgent(catalog, document.name, { ...entry, kind: 'agent', name: document.name, normalized: normalizeAgentName(document.name), document });
        return resolvedSource(effective, relativePath, document.diagnostics);
    }
    const diagnostics = bookContentDiagnostics(text, relativePath);
    // Effective-agent problems (inheritance, references, inherited MODEL) are reported with the agent's own source.
    if (document.kind === 'agent') {
        const effective = await resolveEffectiveAgent(catalog, `{${document.name}}`);
        for (const diagnostic of effective.diagnostics) {
            if (diagnostic.path && relative(diagnostic.path, relativePath) !== '') continue;
            if (!diagnostics.some((existing) => existing.message === diagnostic.message)) diagnostics.push({ line: diagnostic.line, message: diagnostic.message, severity: diagnostic.severity });
        }
    }
    return { path: relativePath, name: document.name, kind: document.kind === 'empty' ? 'invalid' : document.kind, text, revision: sha256(text), editable: document.kind !== 'activity' && document.kind !== 'decision', ...(document.kind === 'activity' || document.kind === 'decision' ? {reason:'Engine-owned audit and human decision history; use the activity/decision controls.'} : {}), diagnostics };
}

/** Serializes the same effective instructions, model and learning policy used for execution. */
function resolvedSource(agent: EffectiveAgent, path: string, local: readonly BookDiagnostic[] = []): BookSource {
    const lines = [renderDeclaration('agent', agent.name), 'FROM @Void'];
    for (const item of agent.instructions) lines.push(...renderCommitment(item.keyword, item.text));
    for (const item of agent.definition?.document.commitments ?? []) {
        if (item.keyword === 'NOTE' || item.keyword === 'LINK') lines.push(...renderCommitment(item.keyword, item.body));
    }
    if (agent.model.explicit) lines.push(...renderModelLines(agent.model));
    lines.push(...renderCommitment(agent.learning.open ? 'OPEN' : 'CLOSED', agent.learning.open ? agent.learning.limits ?? '' : ''));
    const text = lines.join('\n') + '\n';
    const diagnostics = [...local, ...agent.diagnostics.map((item) => ({ ...item, message: `${item.path}:${item.line} ${item.message}` }))];
    return { name: agent.name, path, kind: 'agent', text, revision: sha256(text), editable: false, diagnostics };
}
