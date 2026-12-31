import { open, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { renderDeclaration } from '../book/write.js';
import { errorMessage } from '../common/errors.js';
import { writeFileAtomic } from '../common/fs.js';
import { appendChatMessage, parseChatBook } from '../chats/chat-book.js';
import { formatAgentReference } from '../book/references.js';
import type { TaskInventoryItem } from '../tasks/views.js';
import type { ServiceSnapshot } from './snapshot.js';
import { isStandaloneTaskWait } from './task-waits.js';

/**
 * Root Book of Chatter's project briefs: an explicit Chat exception with a stable undated name and root location.
 *
 * @private project report
 */
export const REPORT_FILE = 'report.book';

/**
 * Stable declared name of the report Chat.
 *
 * @private project report
 */
export const REPORT_NAME = 'Report';

/**
 * The provenance link of discussions seeded with the owner-facing report.
 *
 * @private project report
 */
export const REPORT_REFERENCE = formatAgentReference(REPORT_NAME);

/**
 * The only member and author of the report feed.
 *
 * @private project report
 */
export const REPORT_AUTHOR = '@Chatter';

/**
 * Largest tail read to find the latest brief (the feed is never read or rendered whole for this).
 */
const TAIL_BYTES = 256 * 1024;

/**
 * One saved brief: Chatter's Markdown and its original generation time.
 *
 * @private project report
 */
export type ProjectBrief = { readonly text: string; readonly at: string };

/**
 * The saved report as every client reads it: the latest complete brief, plus honest availability and the shared
 * generation state (reading never generates).
 *
 * @private project report
 */
export type ReportView = {
    readonly path: typeof REPORT_FILE;
    /** `available`: a brief exists; `missing`: no report or no brief yet; `unreadable`: the Book cannot be read/parsed. */
    readonly state: 'available' | 'missing' | 'unreadable';
    readonly brief?: ProjectBrief;
    readonly problem?: string;
    /** A brief is being generated now (the saved one stays readable meanwhile). */
    readonly generating?: boolean;
    /** An explicit Refresh waits for background scheduling (task pause and actual resource availability). */
    readonly requestedAt?: string;
    /** Why the requested or automatic generation waits, when it does. */
    readonly waiting?: string;
    /** The last generation failed: its cause and the next automatic attempt (nobody needs to retry it). */
    readonly recheck?: { readonly cause: string; readonly nextAt: string; readonly rounds: number };
    /** The latest brief is saved, but its commit failed; only the commit is retried. */
    readonly isCommitPending?: boolean;
};

/**
 * Evidence for Chatter's owner brief. Use task purpose to omit known supporting work, while keeping confirmed
 * requests even when their underlying task is operational work.
 *
 * @private project report
 */
export function projectBriefDigest(
    snapshot: Pick<ServiceSnapshot, 'project' | 'service' | 'active' | 'current' | 'queue' | 'results' | 'actions' | 'blockers' | 'wallet' | 'browserHandoffs' | 'tools'>,
    inventory: readonly Pick<TaskInventoryItem, 'ref' | 'source' | 'purpose'>[],
    evidence: { readonly delayed: ReadonlySet<string>; readonly requests: readonly { readonly chat: string; readonly text: string }[] },
): string {
    const tasks = [...inventory, ...snapshot.queue];
    const purposeByRef = new Map(tasks.map((task) => [task.ref, task.purpose]));
    const purposeBySource = new Map(tasks.map((task) => [task.source, task.purpose]));
    const active = (snapshot.active ?? (snapshot.current ? [snapshot.current] : [])).filter((work) => {
        const purpose = purposeByRef.get(work.taskRef);
        return (purpose === 'content' || (purpose !== 'operational' && work.kind === 'task')) && work.phase !== 'awaiting-user';
    });
    const queue = snapshot.queue.filter((task) => task.kind !== 'engine' && task.purpose !== 'operational' && task.readiness !== 'active');
    const results = snapshot.results.recent.filter((result) => {
        const purpose = result.source ? purposeBySource.get(result.source) : purposeByRef.get(result.ref);
        const isProjectResult = purpose === 'content' || (purpose !== 'operational' && (result.kind === 'task' || !result.kind));
        return isProjectResult && (result.outcome === 'completed' || result.outcome === 'completed-uncommitted');
    });

    const lines: string[] = [`Project: ${snapshot.project.name}`];
    if (snapshot.service.state === 'pause' || snapshot.service.state === 'pausing') lines.push('Background work is paused or pausing.');
    if (active.length) lines.push('Started project work:', ...active.slice(0, 5).map((work) => `- "${work.taskTitle}" (${work.wait ? 'temporarily waiting' : 'in progress'})`));
    if (queue.length) {
        lines.push('Unfinished project work:', ...queue.slice(0, 8).map((task) => {
            const status = evidence.delayed.has(task.ref) ? 'start delayed by a current hold' : task.readiness;
            return `- "${task.title}" (${status}${task.until ? `, next eligible at ${task.until}` : ''})`;
        }));
    }
    if (results.length) lines.push('Recent results:', ...results.slice(0, 8).map((result) => `- ${result.endedAt} ${result.outcome}: "${result.title}" — ${result.summary}`));
    const actions = (snapshot.actions?.recent ?? []).filter((action) => !action.system && !(action.source && purposeBySource.get(action.source) === 'operational'));
    if (actions.length) lines.push('Recent external actions:', ...actions.slice(0, 5).map((action) => `- ${action.at ?? ''} ${action.outcome}: ${action.operation}${action.service ? ` on ${action.service}` : ''}`));

    const toolWait = snapshot.tools?.waiting;
    if (snapshot.blockers.some((blocker) => blocker.automatic) || toolWait?.automatic) {
        lines.push('Promptbook has an internal condition it handles automatically. This alone neither requires owner action nor establishes that any specific deliverable is delayed.');
    }
    const ownerActions = new Set([
        ...evidence.requests.filter((request) => request.text.trim()).map((request) => `In chat {${request.chat}}: ${request.text.replace(/\s+/g, ' ').slice(0, 300)}`),
        ...(snapshot.wallet?.pending ?? []).map((action) => `In Wallet, complete sign-in for ${action.origin}${action.tasks.length ? ` so "${action.tasks.join('", "')}" can continue` : ''}.`),
        ...(snapshot.browserHandoffs ?? []).filter((handoff) => handoff.requested && handoff.waiting && handoff.state === 'offered').map((handoff) => `Take over the browser for "${handoff.task}"${handoff.chat ? ` in chat {${handoff.chat}}` : ''}.`),
        ...snapshot.queue.filter(isStandaloneTaskWait).map((task) => `"${task.title}" is waiting for input: ${task.reason}`),
        ...snapshot.blockers.flatMap((blocker) => !blocker.automatic && blocker.kind !== 'recovery' && blocker.action ? [blocker.action] : []),
        ...(toolWait && !toolWait.automatic ? [toolWait.action] : []),
    ]);
    if (ownerActions.size) lines.push('Current requests or operator actions:', ...[...ownerActions].map((action) => `- ${action}`));
    return lines.join('\n');
}

/**
 * Source of a new, empty report Book (`CHAT Report`, Chatter alone).
 *
 * @private project report
 */
export function newReportBook(): string {
    return `${renderDeclaration('chat', REPORT_NAME)}\nCHAT MEMBER ${REPORT_AUTHOR}\n\n`;
}

/**
 * The latest complete Chatter brief of a report Book source (progress or empty messages never replace it).
 *
 * @private project report
 */
export function latestBriefOf(source: string): ProjectBrief | undefined {
    const messages = parseChatBook(source).messages;
    for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index]!;
        if (message.senderKey === 'chatter' && message.phase !== 'progress' && message.text.trim()) return { text: message.text.trim(), at: message.at };
    }
    return undefined;
}

/**
 * Reads the latest saved brief from root `report.book`, parsing only its tail through the common Book model (a very
 * long feed is never parsed or rendered whole). Never writes, generates or starts anything.
 *
 * @private project report
 */
export async function readLatestBrief(projectRoot: string): Promise<Pick<ReportView, 'path' | 'state' | 'brief' | 'problem'>> {
    const path = join(projectRoot, REPORT_FILE);
    const size = (await stat(path).catch(() => undefined))?.size;
    if (size === undefined) return { path: REPORT_FILE, state: 'missing' };
    try {
        let source: string;
        if (size <= TAIL_BYTES) source = await readFile(path, 'utf8');
        else {
            const handle = await open(path, 'r');
            try {
                const buffer = Buffer.alloc(TAIL_BYTES);
                await handle.read(buffer, 0, TAIL_BYTES, size - TAIL_BYTES);
                const tail = buffer.toString('utf8');
                // The tail from its first complete message, under a synthetic declaration (same parser, same chronology).
                const first = tail.search(/^CHAT MESSAGE /m);
                source = first >= 0 ? `${renderDeclaration('chat', REPORT_NAME)}\n${tail.slice(first)}` : '';
            } finally {
                await handle.close();
            }
        }
        const brief = source ? latestBriefOf(source) : undefined;
        return brief ? { path: REPORT_FILE, state: 'available', brief } : { path: REPORT_FILE, state: 'missing' };
    } catch (error) {
        return { path: REPORT_FILE, state: 'unreadable', problem: errorMessage(error) };
    }
}

/**
 * Appends one brief to root `report.book` (creating the Book on first use), atomically: a crash never leaves a partial
 * append that could hide the last good brief. Every earlier brief is preserved; nothing is compacted.
 *
 * @private project report
 */
export async function appendBrief(projectRoot: string, brief: ProjectBrief): Promise<string> {
    const path = join(projectRoot, REPORT_FILE);
    const source = (await readFile(path, 'utf8').catch(() => undefined)) ?? newReportBook();
    await writeFileAtomic(path, appendChatMessage(source, { sender: REPORT_AUTHOR, at: brief.at, text: brief.text }));
    return path;
}

/**
 * Finds the brief with an exact original time in the report (the snapshot a viewer displayed), reading the whole Book
 * once; undefined when it no longer exists.
 *
 * @private project report
 */
export async function findBrief(projectRoot: string, at: string): Promise<ProjectBrief | undefined> {
    const source = await readFile(join(projectRoot, REPORT_FILE), 'utf8').catch(() => undefined);
    if (source === undefined) return undefined;
    const message = parseChatBook(source).messages.find((candidate) => candidate.senderKey === 'chatter' && candidate.phase !== 'progress' && candidate.at === at);
    return message ? { text: message.text.trim(), at: message.at } : undefined;
}
