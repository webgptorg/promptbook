import type { HarnessAvailability } from '../harness/types.js';
import type { ReplyStep } from './reply-steps.js';
import type { ComposedSegment } from '../ui/composer.js';
import type { VoiceCallView } from './voice-call.js';
import { PtbkError } from '../common/errors.js';
import { commitmentsOf } from '../book/parse.js';
import { findActiveReferences, formatAgentReference, normalizeAgentName, parseReferenceValue, referenceName, toReference } from '../book/references.js';
import type { AgentCatalog } from '../project/agents.js';
import { projectText, type ProjectLanguage } from '../project/language.js';
import { CHATTER_NAME } from '../project/defaults.js';
import type { ActiveRecord, StateStore } from '../engine/state.js';
import { chatAgents, isConsultationRecord, isHumanFacing, type ChatBook } from './chat-book.js';
import { questionAuthor, routeUserMessage, type ChatTaskCard } from './chat-tasks.js';
import type { LiveReply } from './conversation.js';
import type { ChatStore, ChatSummary, ChatWrite } from './store.js';
import type { MessageAudio } from './message-audio.js';

/**
 * A selectable target agent of a new chat.
 *
 * @private chats
 */
export type ChatAgentChoice = {
    /** Display name. */
    readonly name: string;
    /** Reference to pass when creating the chat (`@Developer`, `{Frontend Developer}`). */
    readonly reference: string;
    /**
     * `chatter` is the default partner of a new chat (offered first, chosen with Enter); `ordinary`, `hidden`
     * (core/hidden agents) and `expert` are the alternatives behind "Choose another agent".
     */
    readonly group: 'chatter' | 'ordinary' | 'hidden' | 'expert';
    /** First goal of the agent, when declared. */
    readonly description?: string;
};

/**
 * A chat whose agent's reply failed and is rechecked automatically (nobody needs to ask for a retry).
 *
 * @private chats
 */
export type ChatRecheckView = {
    /** Provider availability restriction until the next attempt. */
    readonly availability?: HarnessAvailability;
    /** The AI tool whose credentials must be repaired before another automatic attempt. */
    readonly aiToolId?: string;
    /** The chat's name. */
    readonly chat: string;
    /** The last failure. */
    readonly cause: string;
    /** When the reply is attempted again (ISO); writing again or a tool change brings it forward. */
    readonly nextAt: string;
    /** Rechecks scheduled so far. */
    readonly rounds: number;
};

/**
 * One chat with its complete messages, as shown by every client.
 *
 * @private chats
 */
export type ChatDetail = {
    readonly summary: ChatSummary;
    readonly linkPositions?: ChatBook['linkPositions'];
    /** Live cards of the tasks this chat created or links (from the engine's own task state). */
    readonly tasks?: readonly ChatTaskCard[];
    /** The reply being written now: available progress and streamed text (the same for every client). */
    readonly live?: LiveReply;
    /** A failed reply waiting for its automatic recheck. */
    readonly recheck?: ChatRecheckView;
    /** Outstanding human requests of this chat (seen or not) with their responsible agent and relevance checks. */
    readonly requests?: readonly ChatRequestView[];
    /** The chat's realtime voice call (live or just ended), without its private page URL. */
    readonly voice?: VoiceCallView;
    readonly messages: ReadonlyArray<{ readonly sender: string; readonly at: string; readonly text: string; readonly choices?: readonly string[]; readonly phase?: 'progress' | 'final'; readonly steps?: readonly ReplyStep[]; readonly audio?: readonly MessageAudio[] }>;
};

/** One shared read of chat activity for list/detail/event projections. @private chats */
export type ChatActivity = Pick<ChatDetail, 'tasks' | 'live' | 'recheck'> & {
    /** Hash of persisted progress; message count alone does not change during a save. */
    readonly progressDigest?: string;
};

/**
 * One outstanding human request of a chat as every client shows it: its calling message, author, responsible agent and
 * the actual last/next relevance check (or its paused/unavailable state). Inspecting it never triggers a check.
 *
 * @private chats
 */
export type ChatRequestView = {
    readonly id: string;
    /** 1-based position of the calling message. */
    readonly message: number;
    /** Author of the calling message. */
    readonly sender: string;
    /** Responsible agent (the author, or Fixer after a transfer). */
    readonly owner: string;
    /** Whether an active viewer already saw it (it keeps waiting either way). */
    readonly seen: boolean;
    /** Relevance supervision by the owner. */
    readonly check?: { readonly state: 'scheduled' | 'checking' | 'paused' | 'unavailable'; readonly nextAt: string; readonly lastCheckAt?: string; readonly lastOutcome?: string };
};

/**
 * Agents the user may chat with: Chatter first (the default partner of a new chat, when it is a valid agent), then
 * every alternative: visible ordinary agents, hidden/core agents and the engine-provided Expert. User, Void and Null
 * are never offered.
 *
 * @private chats
 */
export function chatAgentChoices(catalog: AgentCatalog): ChatAgentChoice[] {
    const chatterKey = normalizeAgentName(CHATTER_NAME);
    const ordinary = catalog.ordinary().filter((entry) => entry.normalized !== chatterKey);
    const ordinaryKeys = new Set(ordinary.map((agent) => agent.normalized));
    const winners = catalog.index.winners('agent').filter((entry) => entry.kind === 'agent' && entry.tier !== 4);
    const chatter = winners.find((entry) => entry.normalized === chatterKey);
    const hidden = winners.filter((entry) => !ordinaryKeys.has(entry.normalized) && entry.normalized !== chatterKey);
    const choice = (entry: (typeof hidden)[number], group: ChatAgentChoice['group']): ChatAgentChoice => ({
        name: entry.name,
        reference: formatAgentReference(entry.name),
        group,
        description: commitmentsOf(entry.document, 'GOAL')[0]?.value.split('\n')[0]?.slice(0, 100),
    });
    return [
        ...(chatter ? [choice(chatter, 'chatter')] : []),
        ...ordinary.map((entry) => choice(entry, 'ordinary')),
        ...hidden.map((entry) => choice(entry, 'hidden')),
        // The built-in Expert always wins its name, so it is always available.
        { name: 'Expert', reference: '@Expert', group: 'expert', description: 'Engine-provided Promptbook expert (current syntax and capabilities).' },
    ];
}

/**
 * The default partner of a new chat (Chatter), or an actionable diagnostic when it is missing or invalid. Another
 * agent is never substituted silently, and nothing is created or initialized here.
 *
 * @private chats
 */
export function defaultChatAgent(choices: readonly ChatAgentChoice[]): ChatAgentChoice {
    const chatter = choices.find((choice) => choice.group === 'chatter');
    if (chatter) return chatter;
    throw new PtbkError(`${CHATTER_NAME}, the default partner of new chats, is missing or invalid in this project.`, {
        kind: 'setup',
        reason: `No valid \`AGENT ${CHATTER_NAME}\` Book was found (normally agents/.core/chatter.book).`,
        effect: 'No chat was started; no other agent was chosen in its place.',
        next: ['Run `ptbk init` (or `ptbk start`) to add the missing core agent, or fix its Book (`ptbk lint`).', 'Or choose an agent explicitly, e.g. `ptbk chat --agent Developer`.'],
    });
}

/**
 * Reads one chat with its messages.
 *
 * @private chats
 */
export async function chatDetail(store: ChatStore, name: string): Promise<ChatDetail> {
    const stored = await store.find(name);
    if (!stored) throw new PtbkError(`No chat named "${name}".`, { kind: 'not-found', next: ['List chats with `ptbk chat --list`.'] });
    const summary = (await store.summaries()).find((item) => item.path === stored.relativePath)!;
    return { summary, linkPositions: stored.chat.linkPositions, messages: stored.chat.messages.map((message) => ({ sender: message.sender, at: message.at, text: message.text, choices: message.choices, steps: message.steps, ...(message.phase ? { phase: message.phase } : {}), ...(message.audio?.length ? { audio: message.audio } : {}) })) };
}

/**
 * Resolves agents to invite or address in a chat through the ordinary typed resolver. Existing members are addressed
 * without joining again; a wrong kind, an unknown name and an agent that cannot speak are refused, so nothing is added.
 *
 * @private chats
 */
export async function resolveChatInvitations(catalog: AgentCatalog | undefined, chat: Pick<ChatBook, 'members'>, references: readonly string[]): Promise<{ readonly addressed: readonly string[]; readonly joining: readonly string[] }> {
    const addressed: string[] = [];
    const joining: string[] = [];
    const members = chatAgents(chat);
    const keyOf = (reference: string): string | undefined => parseReferenceValue(reference)?.normalized;
    for (const reference of references) {
        const member = [...members, ...joining].find((item) => keyOf(item) === keyOf(reference));
        if (member) {
            if (!addressed.includes(member)) addressed.push(member);
            continue;
        }
        const refusal = (reason: string): PtbkError => new PtbkError(`${reference} cannot be invited: ${reason}.`, { kind: 'usage', effect: 'Nothing was saved.', next: ['Correct the name, or write it without + to only mention it.'] });
        if (!catalog) throw refusal('agents cannot be resolved here');
        const resolution = await catalog.resolve(reference);
        let name: string;
        if (resolution.kind === 'agent') name = resolution.definition.name;
        else if (resolution.kind === 'system-agent' && resolution.name === 'Expert') name = 'Expert';
        else if (resolution.kind === 'system-agent' && resolution.name === 'User') throw refusal('User cannot speak in a chat as an agent; an agent asks the human by writing +@User in its own message');
        else if (resolution.kind === 'system-agent') throw refusal(`${resolution.name} cannot speak in a chat`);
        else if (resolution.kind === 'wrong-kind') throw refusal(`${resolution.entry.relativePath} is a ${resolution.entry.kind}, not an agent`);
        else throw refusal('no such agent');
        const invited = formatAgentReference(name);
        joining.push(invited);
        addressed.push(invited);
    }
    return { addressed, joining };
}

/**
 * The agents a newly accepted User message explicitly invites or addresses: `+@User` in the human's own message is not
 * an invitation (the human never converses with itself), so it stays a plain mention there.
 */
function agentInvitations(text: string): string[] {
    return findActiveReferences(text)
        .filter((reference) => reference.normalized !== 'user')
        .map((reference) => reference.raw);
}

/**
 * Starts a new user-led chat with exactly one main agent (its first message is committed). Agents the first message
 * explicitly invites join before it and are the ones to reply.
 *
 * @private chats
 */
export async function createUserChat(store: ChatStore, catalog: AgentCatalog, agent: string, text: string, options: { readonly name?: string; readonly segments?: readonly ComposedSegment[] } = {}): Promise<ChatWrite & { readonly addressed?: readonly string[] }> {
    const reference = toReference(agent);
    const resolution = await catalog.resolve(reference);
    if (resolution.kind === 'system-agent' && resolution.name !== 'Expert') throw new PtbkError(`You cannot chat with ${resolution.name}; choose a project agent or @Expert.`, { kind: 'usage' });
    if (resolution.kind !== 'agent' && resolution.kind !== 'system-agent') {
        throw new PtbkError(`Cannot chat with ${agent}: ${resolution.kind === 'wrong-kind' ? `${resolution.entry.relativePath} is a ${resolution.entry.kind}, not an agent` : `no such agent (${resolution.kind})`}.`, { kind: 'usage', next: ['Run `ptbk chat` without --agent to choose one.'] });
    }
    const name = resolution.kind === 'agent' ? resolution.definition.name : 'Expert';
    const attachment = options.segments?.find((segment) => segment.type === 'attachment');
    const first = text.split('\n').find((line) => line.trim())?.trim() ?? (attachment?.type === 'attachment' ? attachment.name : undefined);
    if (!first) throw new PtbkError('The first message of a chat cannot be empty.', { kind: 'usage' });
    const main = formatAgentReference(name);
    const invitations = await resolveChatInvitations(catalog, { members: [main] }, agentInvitations(text));
    const written = await store.create({
        name: options.name?.trim() || `${name}: ${first.slice(0, 60)}`,
        members: ['@User', main, ...invitations.joining],
        status: 'open',
        messages: [{ sender: '@User', text }],
        taken: catalog.index.names(),
        segments: options.segments,
    });
    return invitations.addressed.length ? { ...written, addressed: invitations.addressed } : written;
}

/**
 * Opens a new user-led chat with one agent and no message yet (a new thread of the App's engine UI): User and the agent
 * are its members, in that order. Nobody replies until the user writes.
 *
 * @private chats
 */
export async function openUserChat(store: ChatStore, catalog: AgentCatalog, agent: string, title?: string, language?: ProjectLanguage): Promise<ChatWrite> {
    const resolution = await catalog.resolve(toReference(agent));
    if (resolution.kind === 'system-agent' && resolution.name !== 'Expert') throw new PtbkError(`You cannot chat with ${resolution.name}; choose a project agent or @Expert.`, { kind: 'usage' });
    if (resolution.kind !== 'agent' && resolution.kind !== 'system-agent') throw new PtbkError(`Cannot chat with ${agent}: no such agent (${resolution.kind}).`, { kind: 'not-found' });
    const name = resolution.kind === 'agent' ? resolution.definition.name : 'Expert';
    return await store.create({ name: title?.trim() || projectText(language, 'newChat', { agent: name }), members: ['@User', formatAgentReference(name)], status: 'open', taken: catalog.index.names() });
}

/**
 * Appends the user's message to a chat and routes it: a reply to a pending question goes to that question's author
 * (its waiting run resumes with exactly this message), an explicit address (`+@Name`, `+{Full Name}`) goes to that agent
 * (joining it first when it is not a member yet), and anything else to the main agent. A plain mention changes nothing.
 * With several pending questions and no address picking one, the main agent handles it and every question keeps waiting
 * (one answer is never applied to every wait). The addressed agents are interpreted only here, on the newly accepted
 * message, and persisted: re-reading history never invites or routes anything again.
 *
 * The question's attention clears as soon as its answer is saved: the chat leaves `waiting-for-user` unless another
 * question still waits, before any agent processing or Git batching. A reply that is not among the offered answers
 * of a predefined decision is a clarifying message for the agents, and a failure-recovery decision accepts only one
 * of its offered choices.
 *
 * @private chats
 */
export async function appendUserMessage(
    store: ChatStore,
    state: StateStore,
    name: string,
    text: string,
    options: { readonly expected?: number; readonly segments?: readonly ComposedSegment[]; readonly catalog?: AgentCatalog } = {},
): Promise<{ readonly written: ChatWrite; readonly waitingTask?: ActiveRecord; readonly answered: boolean; readonly needsReply: boolean; readonly replyAgent?: string; readonly replyAgents: readonly string[] }> {
    const stored = await store.find(name);
    if (!stored) throw new PtbkError(`No chat named "${name}".`, { kind: 'not-found', next: ['List chats with `ptbk chat --list`.'] });
    if (isConsultationRecord(stored.chat)) throw new PtbkError('Agent↔agent consultation chats are task records; you cannot write into them.', { kind: 'usage' });
    // Invalid invitations are refused before anything is saved, so a corrected message can be sent again.
    const invitations = await resolveChatInvitations(options.catalog, stored.chat, agentInvitations(text));
    // Another agent-only or reporting thread: the user joins at this point of its chronology (prior authorship and
    // members stay as they are), in the same write as this first message. Invited agents join before the message too.
    const joining = [...(isHumanFacing(stored.chat) ? [] : ['@User']), ...invitations.joining];
    const join = joining.length ? joining : undefined;
    const active = await state.readActiveRecords();
    const parked = await state.readParked();
    // Questions of runs waiting in this chat (an answer, or a recovery decision after a failure).
    const pending = [...parked, ...active].filter((record) => record.waitingChat === stored.chat.name || (record.phase === 'failed' && record.recoveryChat === stored.chat.name));
    const route = routeUserMessage(stored.chat, text, pending, invitations.joining);
    const target = route.answers;
    const awaited = target ? stored.chat.messages[(target.awaitedMessages ?? stored.chat.messages.length) - 1] : undefined;
    const applicable = !awaited?.choices?.length || awaited.choices.includes(text.trim());
    if (target?.recoveryChat === stored.chat.name && target.phase === 'failed' && !applicable) {
        throw new PtbkError(`"${text}" is not one of the offered answers.`, { kind: 'usage', reason: `Choose one of: ${awaited!.choices!.join(' | ')}`, effect: 'Nothing was saved.' });
    }
    const answered = Boolean(target) && applicable;
    const othersWaiting = pending.filter((record) => record !== target).length > 0;
    const written = await store.append(stored.chat.name, { sender: '@User', text: answered && awaited?.choices?.length ? text.trim() : text }, {
        // An answer clears its question's attention at once (the chat keeps waiting only for other questions); writing
        // into a resolved chat continues the conversation.
        status: (answered && !othersWaiting) || (!pending.length && stored.chat.status !== 'open') ? 'open' : undefined,
        expectedMessages: options.expected,
        trailers: target ? { 'Task-Name': target.taskTitle } : undefined,
        segments: options.segments,
        join,
    });
    // Durable correlation: the answered run takes exactly this message; for every other waiting run it is not an
    // answer (their awaited position moves past it).
    const position = written.chat.messages.length;
    for (const record of pending) {
        const update: ActiveRecord = record === target && answered ? { ...record, answerMessage: position } : { ...record, awaitedMessages: position };
        if (parked.includes(record)) await state.writeParked(update);
        else await state.writeActive(update);
    }
    // The answered question's attention clears with the saved answer (before any agent processing or Git batching):
    // every question when the chat no longer waits, else the answered author's own; other questions keep theirs.
    const answeredAuthor = target && answered ? normalizeAgentName(referenceName(questionAuthor(target))) : undefined;
    if (written.chat.status !== 'waiting-for-user') await store.resolvePings(stored.chat, (ping) => ping.message < position);
    else if (answeredAuthor) await store.resolvePings(stored.chat, (ping) => ping.message < position && (parseReferenceValue(ping.sender)?.normalized ?? normalizeAgentName(ping.sender)) === answeredAuthor);
    await store.markRead(written.chat.name);
    // Every addressed agent keeps its own request; the author of the answered question continues in its run instead.
    const authorKey = target && answered ? normalizeAgentName(questionAuthor(target)) : undefined;
    const replyAgents = route.addressed.filter((agent) => parseReferenceValue(agent)?.normalized !== authorKey);
    if (replyAgents.length) await state.addChatAddress(written.chat.name, { upTo: position, agents: replyAgents });
    return { written, waitingTask: target, answered, needsReply: !answered || replyAgents.length > 0, replyAgent: replyAgents[0] ?? (answered ? undefined : route.agent), replyAgents };
}
