import { join } from 'node:path';
import { writeFile, rm } from 'node:fs/promises';
import { ensureDirectory } from '../common/fs.js';
import { shortId } from '../common/ids.js';
import { normalizeAgentName, referenceName, toReference } from '../book/references.js';
import { setting, type EffectiveSettings } from '../project/config.js';
import { resolveEffectiveAgent, type AgentCatalog } from '../project/agents.js';
import { documentationDirectories } from '../project/expert.js';
import type { Project } from '../project/workspace.js';
import { runHarnessInSession, type HarnessSessions } from '../harness/sessions.js';
import { ToolBridge, type BridgeTool, type ToolResult } from './bridge.js';
import type { HarnessPool } from './harnesses.js';
import { readOnlyRoute } from './routing.js';
import { resolveAgentKnowledge } from './knowledge.js';
import { renderAgentInstructions } from './prompt.js';
import type { TaskChats } from '../chats/task-chats.js';
import { validateChoices } from '../chats/chat-book.js';
import type { TaskTrace } from './task-trace.js';
import type { HarnessToolRecord } from '../tools/model.js';
import { appendUsage, usageRecords } from './usage.js';
import { errorMessage } from '../common/errors.js';

/**
 * Shared consultation budget of one task.
 *
 * @private TURN TO consultations
 */
export type ConsultationBudget = { calls: number };

/**
 * Context of the tools offered to one agent turn.
 *
 * @private TURN TO consultations
 */
export type TeamContext = {
    readonly project: Project;
    readonly catalog: AgentCatalog;
    readonly pool: HarnessPool;
    readonly settings: EffectiveSettings;
    /** Chats of the executing task (absent where no human chat or recorded consultation is possible, e.g. planning). */
    readonly chats?: TaskChats;
    /** Task reference, name and occurrence (for a conversation-scoped consultation: the originating chat). */
    readonly task: { readonly ref: string; readonly title: string; readonly occurrence?: string };
    /** Whether the consultation serves an executing task (default) or a human-facing conversation without a task. */
    readonly scope?: 'task' | 'conversation';
    /** The task's audit trail (consultations are recorded in its harness log). */
    readonly trace?: TaskTrace;
    /** Consulting agent. */
    readonly agentName: string;
    /** Harness of the consulting agent. */
    readonly harness: string;
    /** Consultation depth of this turn (0 for the task's own agent). */
    readonly depth: number;
    /** Budget of the task, or of the originating chat turn. */
    readonly budget: ConsultationBudget;
    /** Reports an advisor's execution context (shown separately from the consulting agent's own run). */
    readonly onConsultation?: (consultation: ConsultationEvent) => void;
    /** Whether the user may be asked. */
    readonly questionsAllowed: boolean;
    /** Cancellation. */
    readonly signal: AbortSignal;
    /** Requests a polite interruption of a consultation (a task pause), never a forced kill. */
    readonly interruptSignal?: AbortSignal;
    /** The engine's harness session inventory. */
    readonly sessions?: HarnessSessions;
    /** Records the chat now waiting for the user (the task checkpoints after its turn). */
    readonly onUserChat: (chat: { readonly chat: string; readonly awaited: number }) => void;
    /** Activity reporting. */
    readonly onActivity: (text: string) => void;
    /**
     * Where consultations record their raw usage (the parent task's or chat's evidence) and the parent work; the
     * advisor is the executing agent, the consulting agent its initiator.
     */
    readonly usage?: { readonly file: string; readonly parent: { readonly kind: 'task' | 'chat'; readonly name: string }; readonly onRecorded?: (file: string) => void };
};

/**
 * Starts or continues the agent→User chat for a genuine blocker and returns promptly (the human answers later).
 */
async function askUser(context: TeamContext, question: string, choices: unknown, reason: string, attempted = ''): Promise<ToolResult> {
    if (!context.questionsAllowed || !context.chats) return { text: 'The user is not available for questions in this run (--no-questions). Decide reasonably or report blocked.', isError: true };
    if (!question.trim()) return { text: 'The question is empty.', isError: true };
    const problem = validateChoices(choices);
    if (problem) return { text: `Invalid choices: ${problem}`, isError: true };
    const chat = await context.chats.askUser({ agent: context.agentName, question, reason, attempted, choices: Array.isArray(choices) && choices.length ? (choices as string[]) : undefined });
    context.onUserChat(chat);
    context.onActivity(`${chat.reused ? 'still waiting for' : 'asked'} the user in the chat {${chat.chat}}`);
    await context.trace?.event('user-chat', { chat: chat.chat, agent: context.agentName, question, reason, attempted, choices, reused: chat.reused });
    return {
        text: `The question is in the chat {${chat.chat}}, waiting for the user. End your turn now with PTBK_RESULT {"status":"waiting-for-user","summary":"…"}; the task resumes automatically with the reply.`,
    };
}

/**
 * Start or end of one consultation. `id` pairs them; `acquired` is the harness configuration revision the advisor
 * acquired, so the work that holds it keeps that exact revision in use (or retained) until the consultation ends.
 *
 * @private TURN TO consultations
 */
export type ConsultationEvent = {
    readonly id: string;
    readonly advisor: string;
    readonly by: string;
    readonly harness: string;
    readonly tool?: string;
    readonly model?: string;
    readonly acquired?: HarnessToolRecord;
    readonly state: 'started' | 'finished';
};

/**
 * Runs a read-only consultation of another agent and returns its answer.
 */
async function consultAgent(context: TeamContext, reference: string, question: string, attempted = new Set<string>(), maxAttempts = Math.max(1, context.pool.instances().length)): Promise<ToolResult> {
    if (context.signal.aborted || context.interruptSignal?.aborted) return { text: 'Consultation cancelled.', isError: true };
    const maxDepth = setting<number>(context.settings, 'team.maxDepth');
    const maxCalls = setting<number>(context.settings, 'team.maxCalls');
    if (context.depth + 1 > maxDepth) return { text: `Consultation depth limit (${maxDepth}) reached; answer without further consultation.`, isError: true };
    if (!attempted.size && context.budget.calls >= maxCalls) return { text: `Consultation limit (${maxCalls} per ${context.scope === 'conversation' ? 'chat turn' : 'task'}) reached.`, isError: true };
    const advisor = await resolveEffectiveAgent(context.catalog, reference);
    const errors = advisor.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
    if (errors.length) return { text: `Cannot consult ${reference}: ${errors.map((error) => error.message).join(' ')}`, isError: true };
    // The consultation selects its own execution within the advisor's MODEL from the live inventory (tools added
    // during the task count), preferring the consulting agent's harness.
    const route = await readOnlyRoute(advisor, context.harness, { catalog: context.catalog, pool: context.pool, settings: context.settings });
    if (route.kind !== 'routable') return { text: `Cannot consult ${advisor.name}: ${route.reason}`, isError: true };
    const harnessId = route.selection.harness;
    const plugin = route.plugin;
    const instance = context.pool.instance(route.selection.tool!)!;
    const instanceInspection = context.pool.inspectionOf(instance.name);
    const acquiredContext = context.pool.context(instance.name);
    if (attempted.has(instance.name) || attempted.size >= maxAttempts) return { text: `Cannot consult ${advisor.name}: no other compatible connection is available now.`, isError: true };
    if (!attempted.size) context.budget.calls++;
    attempted.add(instance.name);
    context.onActivity(`consulting ${advisor.name} (${context.budget.calls}/${maxCalls})`);
    let substantive = false;
    const nestedTools = teamTools({ ...context, agentName: advisor.name, harness: harnessId, depth: context.depth + 1 }, { includeUser: false }).map(tool => ({
        ...tool,
        handler: async (input: Parameters<BridgeTool['handler']>[0]) => {
            substantive = true; // Even a nested read-only call may have recorded its own chat or consumed its own context.
            return await tool.handler(input);
        },
    }));
    const bridge = await ToolBridge.start(nestedTools);
    const promptDirectory = await ensureDirectory(context.project.runtime.temporary);
    const promptFile = join(promptDirectory, `consultation-${shortId()}.md`);
    const prompt = [
        context.scope === 'conversation'
            ? `# Consultation\n\nYou are **${advisor.name}**, consulted by ${context.agentName} who is answering the project owner in the chat "${context.task.title}" of the project at \`${context.project.root}\`. Your advice is relayed and attributed to you; you do not perform work here.`
            : `# Consultation\n\nYou are **${advisor.name}**, consulted by ${context.agentName} who is working on the task "${context.task.title}" in the project at \`${context.project.root}\`.`,
        `## Your role\n\n${renderAgentInstructions((await resolveAgentKnowledge(context.project, context.pool.environment(instance), advisor, { inline: false })).agent)}`,
        `## Question\n\n${question}`,
        '## Rules\n\n- You are read-only: inspect files if useful, but never modify anything or run write operations.\n- Answer directly and concisely within your own role. You cannot grant permissions beyond the task.\n- No completion line is needed.',
    ].join('\n\n');
    await writeFile(promptFile, prompt);
    await context.trace?.section(`Consultation · ${context.agentName} asks ${advisor.name} (depth ${context.depth + 1})`, [`Harness: ${plugin.displayName} ${instanceInspection?.version ?? ''} · tool ${instance.name}`.trim(), `Question:\n${question}`]);
    await context.trace?.event('consultation-started', { advisor: advisor.name, by: context.agentName, depth: context.depth + 1, harness: harnessId, tool: instance.name, model: route.selection.model ?? null, thinking: route.selection.thinkingLevel ?? null });
    const consultationId = shortId(8);
    context.onConsultation?.({ id: consultationId, advisor: advisor.name, by: context.agentName, harness: harnessId, tool: instance.name, model: route.selection.model, acquired: instance, state: 'started' });
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    context.signal.addEventListener('abort', abort, { once: true });
    if (context.signal.aborted) abort();
    try {
        const result = await runHarnessInSession(
            context.sessions,
            {
                // A consultation is its own short session of the advisor, attributed to the asking work.
                key: `consultation:${context.agentName}:${advisor.name}:${shortId(6)}`,
                agent: advisor.name,
                work: { kind: 'helper', purpose: `Consultation asked by ${context.agentName}` },
                tool: instance.name,
                harnessVersion: instanceInspection?.version,
                model: route.selection.model,
                thinkingLevel: route.selection.thinkingLevel,
                authentication: instanceInspection?.authentication ?? 'unknown',
                account: instance.accountProfile,
                ephemeral: true,
            },
            plugin,
            {
                projectRoot: context.project.root,
                cwd: context.project.root,
                prompt,
                promptFile,
                readOnly: true,
                mcp: plugin.capabilities.mcp ? bridge.launch() : undefined,
                env: acquiredContext.env,
                model: route.selection.model,
                thinkingLevel: route.selection.thinkingLevel,
                baseUrl: route.selection.baseUrl,
                localRoute: route.selection.localRoute,
                timeoutMs: setting<number>(context.settings, 'team.timeout'),
                signal: controller.signal,
                interruptSignal: context.interruptSignal,
                allowCredits: setting<boolean>(context.settings, 'execution.isCreditFallbackAllowed'),
                authentication: instanceInspection?.authentication ?? 'unknown',
                readableDirectories: documentationDirectories(advisor),
                onEvent: (event) => {
                    if (['activity', 'message', 'partial', 'reasoning', 'usage', 'files'].includes(event.type)) substantive = true;
                    if (event.type === 'activity') context.onActivity(`${advisor.name}: ${event.text}`);
                },
                onOutput: (stream, line) => context.trace?.output(stream, line),
            },
            instanceInspection?.executablePath ?? plugin.executable,
        );
        await context.trace?.event('consultation-finished', { advisor: advisor.name, outcome: result.outcome, diagnostic: result.diagnostic, model: result.model ?? null });
        if (result.availability || result.outcome === 'quota') context.pool.markAvailability(instance.name, result, acquiredContext);
        if (context.usage) {
            const scope = context.scope ?? 'task';
            await appendUsage(
                context.usage.file,
                usageRecords({
                    observations: result.observations,
                    startedAt: result.startedAt,
                    harness: harnessId,
                    tool: instance.name,
                    model: result.model ?? route.selection.model,
                    authentication: instanceInspection?.authentication ?? 'unknown',
                    connection: route.selection,
                    outcome: result.outcome,
                    attribution: {
                        agent: advisor.name,
                        owner: advisor.name,
                        initiator: context.agentName,
                        work: { kind: 'consultation', ...(scope === 'task' ? { task: context.task.title } : { chat: context.task.title }), ...(context.task.occurrence ? { occurrence: context.task.occurrence } : {}) },
                        parent: { ...context.usage.parent, agent: context.agentName },
                    },
                }),
            )
                .then(() => context.usage?.onRecorded?.(context.usage.file))
                .catch((error: unknown) => context.onActivity(`usage of the consultation could not be saved: ${errorMessage(error)}`));
        }
        if (result.outcome !== 'completed') {
            if (!(result.availability || result.outcome === 'quota') || substantive || result.messages.length || result.observations.length || context.signal.aborted || context.interruptSignal?.aborted || attempted.size >= maxAttempts) {
                return { text: `Consultation of ${advisor.name} ended without an answer: ${result.diagnostic}`, isError: true };
            }
            // An early capacity refusal did no consultation work. Re-select a compatible available connection after
            // releasing this attempt's bridge. The caller's consultation budget counts the logical question once.
        } else {
            const limit = setting<number>(context.settings, 'team.maxResponseChars');
            const answer = result.finalMessage.trim() || '(no answer)';
            const bounded = answer.length > limit ? `${answer.slice(0, limit)}\n[… response truncated at ${limit} characters]` : answer;
            // Task-scoped agent↔agent conversation: a chat Book saved with the owning task's one result commit.
            const chat = await context.chats?.recordConsultation({ from: context.agentName, to: advisor.name, question, answer: bounded }).catch(() => undefined);
            if (chat) await context.trace?.event('consultation-chat', { chat });
            return { text: bounded };
        }
    } finally {
        context.onConsultation?.({ id: consultationId, advisor: advisor.name, by: context.agentName, harness: harnessId, tool: instance.name, state: 'finished' });
        context.signal.removeEventListener('abort', abort);
        await bridge.close();
        await rm(promptFile, { force: true });
    }
    return await consultAgent(context, reference, question, attempted, maxAttempts);
}

/**
 * Tools offered to an agent turn: `consult` (TURN TO, Expert, User, Void) and `ask_user`.
 *
 * @private TURN TO consultations
 */
export function teamTools(context: TeamContext, options: { includeUser?: boolean } = {}): BridgeTool[] {
    const includeUser = options.includeUser ?? true;
    const tools: BridgeTool[] = [
        {
            name: 'consult',
            description:
                'Consult another agent of this project (reference like "@Lawyer" or "{Frontend Developer}"), "@Expert" for Promptbook expertise, or "@User" to ask the human (only for a genuine blocker, see ask_user). Returns the advisor\'s answer; for @User it starts a chat waiting for the human.',
            inputSchema: {
                type: 'object',
                properties: { agent: { type: 'string', description: 'Agent reference, e.g. @Lawyer' }, question: { type: 'string' }, choices: { type: 'array', items: { type: 'string' }, description: 'Optional predefined answers (only for @User)' } },
                required: ['agent', 'question'],
            },
            handler: async (input) => {
                const reference = String(input.agent ?? '').trim();
                const question = String(input.question ?? '');
                const normalized = normalizeAgentName(referenceName(reference));
                if (['void', 'null', '0'].includes(normalized)) return { text: 'Void/Null is a no-op reference; no consultation happened.' };
                if (normalized === 'user') {
                    if (!includeUser) return { text: 'Advisors cannot ask the user; answer with what you know.', isError: true };
                    return await askUser(context, question, input.choices, '');
                }
                return await consultAgent(context, toReference(reference), question);
            },
        },
    ];
    if (includeUser) {
        tools.push({
            name: 'ask_user',
            description:
                'Ask for a specific decision, access or action only the owner can supply. First check whether another authorized method can meet the task requirements. A CAPTCHA on a search page calls for using an independent source. Keep private credentials and codes in the protected Wallet flow. Your question goes into a durable chat with the user. End your turn with status waiting-for-user once the request exists.',
            inputSchema: {
                type: 'object',
                properties: {
                    question: { type: 'string', description: 'The minimal question or action needed' },
                    choices: { type: 'array', items: { type: 'string' }, description: 'Optional predefined answers' },
                    reason: { type: 'string', description: 'What is blocked and why only the user can resolve it' },
                    attempted: { type: 'string', description: 'What you already tried to resolve it safely' },
                },
                required: ['question', 'reason'],
            },
            handler: async (input) => await askUser(context, String(input.question ?? ''), input.choices, String(input.reason ?? ''), String(input.attempted ?? '')),
        });
    }
    return tools;
}
