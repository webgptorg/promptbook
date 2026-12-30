import { AUTONOMY_PRESETS, type DecisionPolicy } from './policy.js';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { commitmentsOf, parseBook } from '../book/parse.js';
import { normalizeAgentName, parseReferenceValue, formatAgentReference } from '../book/references.js';
import { renderCommitment, renderDeclaration } from '../book/write.js';
import { sha256, writeFileAtomic } from '../common/fs.js';
import { Mutex } from '../common/mutex.js';
import { PtbkError } from '../common/errors.js';
import { createRedactor } from '../common/redact.js';
import type { BridgeTool, ToolResult } from '../engine/bridge.js';

/** Default thresholds; deliberately centralized for a future project policy. @private decisions */
export const DECISION_POLICY = AUTONOMY_PRESETS.balanced;
/** One genuinely selectable alternative. @private decisions */
export type DecisionOption = { readonly key: string; readonly label: string; readonly detail: string };
/** Authenticated human attribution; never supplied by a model. @private decisions */
export type DecisionActor = {
    readonly id: string;
    readonly name: string;
    readonly via: 'app' | 'cli' | 'chat' | 'desktop';
};
/** Chronological events: a cancellation is not an approval. @private decisions */
export type DecisionEvent = {
    readonly kind: 'answer' | 'comment' | 'defer' | 'revoke' | 'archive' | 'reopen';
    readonly at: string;
    readonly actor: DecisionActor;
    readonly choices?: readonly string[];
    readonly answer?: string;
    readonly comment?: string;
    readonly future?: boolean;
    readonly rule?: string;
    readonly expiresAt?: string;
    readonly supersedes?: readonly string[];
    readonly chat?: string;
};
/** Engine projection of the durable Book. @private decisions */
export type Decision = {
    readonly name: string;
    readonly revision: string;
    readonly path: string;
    readonly createdAt: string;
    readonly agents: readonly string[];
    readonly tasks: readonly string[];
    readonly chats: readonly string[];
    readonly activities: readonly string[];
    readonly summary: string;
    readonly context: string;
    readonly options: readonly DecisionOption[];
    readonly multiple: boolean;
    readonly impact: number | null;
    readonly impactReason: string;
    readonly methodology?: string;
    readonly topic?: string;
    readonly recommendation?: string;
    readonly status: 'pending' | 'answered' | 'revoked' | 'archived';
    readonly history: readonly DecisionEvent[];
    readonly resolution?: DecisionEvent;
    readonly reviews?: readonly DecisionReview[];
    readonly suspended?: boolean;
};
/** Context of a request, derived by the engine, not supplied by an agent. @private decisions */
/** Agent-authored review is distinct from human resolution. @private decisions */
export type DecisionReview = { readonly kind: 'suspend' | 'withdraw'; readonly at: string; readonly agent: string; readonly reason: string };
export type DecisionOrigin = {
    readonly agent: string;
    readonly task?: string;
    readonly chat?: string;
    readonly methodology?: string;
};
/** Input to a human mutation. @private decisions */
export type DecisionMutation = {
    readonly name: string;
    readonly revision: string;
    readonly kind: DecisionEvent['kind'];
    readonly choices?: readonly string[];
    readonly answer?: string;
    readonly comment?: string;
    readonly future?: boolean;
    readonly rule?: string;
    readonly expiresAt?: string;
    readonly supersedes?: readonly string[];
    readonly chat?: string;
};
/** Store hooks: the engine owns commits and wakes the scheduler. @private decisions */
export type DecisionStoreOptions = {
    readonly root: string;
    readonly policy?: () => DecisionPolicy;
    readonly activityImpact?: (ids: readonly string[]) => Promise<number | null>;
    readonly now?: () => string;
    readonly reserve?: (path: string) => void;
    readonly persist?: (path: string, name: string) => Promise<void>;
    readonly changed?: () => void;
    readonly linkChat?: (chat: string, decision: string) => Promise<void>;
    readonly takenNames?: () => ReadonlySet<string>;
};
/** Validate plain non-secret data at the domain boundary. */
function required(value: unknown, label: string, max = 65_536): string {
    if (typeof value !== 'string' || !value.trim() || value.length > max)
        throw new PtbkError(`${label} must be a nonempty string of at most ${max} characters.`, { kind: 'usage' });
    const redacted = createRedactor()(value.trim());
    if (redacted !== value.trim())
        throw new PtbkError(`${label} contains a possible secret. Use Wallet for protected input.`, { kind: 'usage' });
    return redacted;
}
/** Optional string. */
function optional(value: unknown, label: string, max?: number): string | undefined {
    return value === undefined || value === '' ? undefined : required(value, label, max);
}
/** An agent must not smuggle arbitrary paths into a reference. */
function refs(values: unknown): string[] {
    if (values === undefined) return [];
    if (!Array.isArray(values) || values.length > 100)
        throw new PtbkError('Expected at most 100 references.', { kind: 'usage' });
    return [
        ...new Set(
            values.map((value) => {
                const name = parseReferenceValue(required(value, 'Reference', 256))?.name;
                if (!name) throw new PtbkError('Invalid Book reference.', { kind: 'usage' });
                return name;
            }),
        ),
    ];
}
/** Decode a bounded list of options. */
function optionsOf(raw: unknown): DecisionOption[] {
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 50)
        throw new PtbkError('Provide 1–50 decision options.', { kind: 'usage' });
    const options = raw.map((item) => {
        if (!item || typeof item !== 'object') throw new PtbkError('Invalid decision option.', { kind: 'usage' });
        const { key, label, detail } = item as Record<string, unknown>;
        return {
            key: required(key, 'Option key', 128),
            label: required(label, 'Option label', 1000),
            detail: optional(detail, 'Option explanation', 8000) ?? '',
        };
    });
    if (new Set(options.map((item) => item.key)).size !== options.length)
        throw new PtbkError('Duplicate decision option key.', { kind: 'usage' });
    return options;
}
/** Parse decision-specific data with the ordinary Book parser, rejecting malformed records rather than guessing approval. @private decisions */
export function parseDecision(source: string, path: string): Decision {
    const book = parseBook(source);
    if (book.kind !== 'decision' || book.diagnostics.some((item) => item.severity === 'error'))
        throw new Error('Invalid Decision Book.');
    const bodies = (key: string) => commitmentsOf(book, key).map((item) => item.body);
    const last = (key: string) => bodies(key).at(-1);
    const agents = refs(bodies('DECISION AGENT'));
    const tasks = refs(bodies('DECISION TASK'));
    const chats = refs(bodies('DECISION CHAT'));
    const activities = refs(bodies('DECISION ACTIVITY')).map(value => value.replace(/^Activity /, ''));
    if (!agents.length) throw new Error('Missing responsible agent.');
    const createdAt = required(last('DECISION CREATED'), 'Creation time', 100);
    if (!Number.isFinite(Date.parse(createdAt))) throw new Error('Invalid creation time.');
    const options = optionsOf(bodies('DECISION OPTION').map((item) => JSON.parse(item)));
    const impactData = JSON.parse(last('DECISION IMPACT') ?? '{"score":null,"reason":"Unknown"}') as {
        score: unknown;
        reason: string;
        methodology?: string;
    };
    if (
        impactData.score !== null &&
        (typeof impactData.score !== 'number' || !Number.isFinite(impactData.score) || impactData.score < 0)
    )
        throw new Error('Invalid impact.');
    const multiple = last('DECISION MODE') === 'multiple';
    const history: DecisionEvent[] = [];
    let status: Decision['status'] = 'pending';
    let resolution: DecisionEvent | undefined;
    const reviews: DecisionReview[] = [];
    let suspended = false;
    for (const commitment of book.commitments) {
        if (commitment.keyword === 'DECISION REVIEW') {
            const review = JSON.parse(commitment.body) as DecisionReview;
            if (!['suspend','withdraw'].includes(review.kind) || !review.agent || !review.reason || !Number.isFinite(Date.parse(review.at))) throw new Error('Invalid decision review.');
            if (review.kind === 'suspend' && status === 'answered') suspended = true;
            if (review.kind === 'withdraw' && status === 'pending') status = 'revoked';
            reviews.push(review);
            continue;
        }
        if (commitment.keyword !== 'DECISION RESOLUTION') continue;
        const event = JSON.parse(commitment.body) as DecisionEvent;
        if (
            !['answer', 'comment', 'defer', 'revoke', 'archive', 'reopen'].includes(event.kind) ||
            !event.actor?.id ||
            !event.actor.name ||
            !['app', 'cli', 'chat', 'desktop'].includes(event.actor.via) ||
            !Number.isFinite(Date.parse(event.at))
        )
            throw new Error('Invalid decision history attribution.');
        if (event.kind === 'answer') {
            if (event.supersedes !== undefined) refs(event.supersedes);
            if (event.expiresAt !== undefined && !Number.isFinite(Date.parse(event.expiresAt))) throw new Error('Invalid decision expiry.');
            validateAnswer(event, options, multiple);
            status = 'answered';
            resolution = event;
            suspended = false;
        } else if (event.kind === 'archive' || event.kind === 'revoke' || event.kind === 'reopen') {
            status = event.kind === 'archive' ? 'archived' : event.kind === 'revoke' ? 'revoked' : 'pending';
            resolution = undefined;
        }
        history.push(event);
    }
    return {
        name: book.name,
        path,
        revision: sha256(source),
        createdAt,
        agents,
        tasks,
        chats,
        activities,
        summary: required(last('DECISION SUMMARY'), 'Summary'),
        context: last('DECISION CONTEXT') ?? '',
        options,
        multiple,
        impact: impactData.score as number | null,
        impactReason: required(impactData.reason, 'Impact reason'),
        methodology: impactData.methodology,
        topic: last('DECISION TOPIC'),
        recommendation: last('DECISION RECOMMENDATION'),
        status,
        history,
        resolution,
        ...(reviews.length ? {reviews, suspended} : {}),
    };
}
/** Exactly one custom answer or valid, unique choice keys. */
function validateAnswer(
    input: Pick<DecisionEvent, 'choices' | 'answer'>,
    options: readonly DecisionOption[],
    multiple: boolean,
): void {
    const choices = input.choices ?? [];
    if (
        !Array.isArray(choices) ||
        (input.answer !== undefined && choices.length) ||
        (!input.answer?.trim() && !choices.length) ||
        (!multiple && choices.length > 1) ||
        new Set(choices).size !== choices.length ||
        choices.some((key) => !options.some((option) => option.key === key))
    )
        throw new PtbkError('Choose valid options or supply one custom answer, not both.', { kind: 'usage' });
}
/** Resolved decisions, unlike archived/revoked/cancelled ones, allow a task to continue with the actual human answer. @private decisions */
export function answerText(decision: Decision): string {
    const answer = decision.resolution;
    if (!answer)
        return `Decision {${decision.name}} is ${decision.status}; no approval was granted. Do not execute an effect that needed approval.`;
    return `${decision.suspended ? 'Future authority suspended. Historical answer only. ' : ''}Decision {${decision.name}} answered by ${answer.actor.name} at ${answer.at}: ${answer.answer ?? answer.choices?.map((key) => decision.options.find((option) => option.key === key)?.label ?? key).join('; ')}${answer.comment ? `\nComment: ${answer.comment}` : ''}${answer.rule ? `\nFuture rule: ${answer.rule}` : ''}`;
}
/** The canonical engine-owned decision service; Book sources remain the durable history. @private decisions */
export class DecisionStore {
    private readonly mutex = new Mutex();
    public constructor(private readonly settings: DecisionStoreOptions) {}
    /** Fresh inventory, ordered by known impact (unknown first for review), then oldest. */
    public async list(): Promise<Decision[]> {
        const directory = join(this.settings.root, 'decisions');
        const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return [];
            throw error;
        });
        const results: Decision[] = [];
        for (const entry of entries) {
            if (!entry.isFile() || !entry.name.endsWith('.book')) continue;
            const path = `decisions/${entry.name}`;
            // Invalid records are never usable as approvals. Missing/invalid referenced decisions retain a fail-closed wait.
            try {
                results.push(parseDecision(await readFile(join(this.settings.root, path), 'utf8'), path));
            } catch {
                /* malformed manually authored Book is not a valid decision */
            }
        }
        return results.sort(
            (a, b) =>
                (b.impact ?? Infinity) - (a.impact ?? Infinity) ||
                Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
                a.name.localeCompare(b.name),
        );
    }
    /** Resolves a canonical name through the same normalization, rejecting ambiguous copies. */
    public async get(name: string): Promise<Decision | undefined> {
        const key = normalizeAgentName(parseReferenceValue(name)?.name ?? name);
        const matches = (await this.list()).filter((item) => normalizeAgentName(item.name) === key);
        return matches.length === 1 ? matches[0] : undefined;
    }
    /** Whether all named checkpoints have an explicit outcome; missing or invalid never implies assent. */
    public async settled(names: readonly string[]): Promise<boolean> {
        for (const name of names) {
            const current = await this.get(name);
            if (!current || current.status === 'pending') return false;
        }
        return true;
    }
    /** Retrieves the exact human answers (or explicit withdrawals) for a resumed run. */
    public async feedback(names: readonly string[]): Promise<string> {
        const decisions = await Promise.all(names.map((name) => this.get(name)));
        return decisions
            .map((item, index) => (item ? answerText(item) : `Decision ${names[index]} is missing; not approved.`))
            .join('\n\n');
    }
    /** Active blockers for a task; relations are explicit, not inferred from generic LINK. */
    public async blocking(task: string): Promise<string[]> {
        const key = normalizeAgentName(task);
        return (await this.list())
            .filter((item) => item.status === 'pending' && item.tasks.some((name) => normalizeAgentName(name) === key))
            .map((item) => item.name);
    }
    /** Capture the exact human revision applicable to this explicitly linked effect. */
    public async activityEvidence(_task: string, id: string): Promise<{name: string; revision: string}[]> {
        return (await this.list()).filter(item => item.status === 'answered' && item.activities.includes(id) && !item.suspended).map(item => ({name:item.name, revision:item.revision}));
    }
    /** Refuse an action tied to an unresolved or withdrawn decision. Never block outcome recording. */
    public async actionBlocker(task: string, action: string): Promise<string | undefined> {
        const items = await this.list();
        const blocked = items.find(
            (item) =>
                (item.activities.includes(action) && (item.status !== 'answered' || item.suspended)) ||
                (item.status === 'pending' &&
                    item.tasks.some((name) => normalizeAgentName(name) === normalizeAgentName(task))),
        );
        return blocked ? `External activity is blocked by decision {${blocked.name}} (${blocked.status}).` : undefined;
    }
    /** Future authority expires without deleting the actual human answer. */
    private active(item: Decision): boolean {
        return item.status === 'answered' && !item.suspended && item.resolution?.future === true &&
            (!item.resolution.expiresAt || Date.parse(item.resolution.expiresAt) > Date.parse(this.settings.now?.() ?? new Date().toISOString()));
    }
    /** Explicit human supersession is historical: expiring the successor cannot resurrect the old rule. */
    private precedents(all: readonly Decision[]): Decision[] {
        return all.filter(item => this.active(item) && !all.some(successor => successor.name !== item.name &&
            successor.history.some(event => event.kind === 'answer' && (event.supersedes ?? []).some(name => normalizeAgentName(name) === normalizeAgentName(item.name)) &&
                Date.parse(event.at) >= Date.parse(item.resolution!.at))));
    }
    /** Supplies project-wide human precedent, independent of executing agent. */
    public async contextFor(_agent: string, task?: string): Promise<string> {
        const all = await this.list();
        const activeNames = new Set(this.precedents(all).map(item => item.name));
        const list = all.filter(item => item.resolution &&
            (item.tasks.some(name => task !== undefined && normalizeAgentName(name) === normalizeAgentName(task)) || activeNames.has(item.name)));
        return list
            .slice(0, 40)
            .map((item) => `${item.summary}\n${answerText(item)}${item.topic ? `\nTopic: ${item.topic}; revision ${item.revision}` : ''}`)
            .join('\n\n');
    }
    /** Writes immediately; the owning engine persists scoped Git evidence separately from task results. */
    private async save(path: string, source: string, name: string): Promise<Decision> {
        const parsed = parseDecision(source, path);
        this.settings.reserve?.(path);
        await writeFileAtomic(join(this.settings.root, path), source);
        this.settings.changed?.();
        await this.settings.persist?.(path, name);
        return parsed;
    }
    /** An agent asks once. A low-impact decision can reuse exactly comparable, consistent human precedents, without inventing a human record. */
    public async request(
        origin: DecisionOrigin,
        input: Readonly<Record<string, unknown>>,
    ): Promise<{ decision?: Decision; autonomous?: string }> {
        return await this.mutex.run(async () => {
            const title = required(input.title, 'Title', 160).replace(/\s+/g, ' ');
            const summary = required(input.summary, 'TLDR');
            const context = required(input.context, 'Detailed context', 1_000_000);
            const options = optionsOf(input.options);
            let impact = input.impact === null || (typeof input.impact === 'string' && input.impact.trim().toLowerCase() === 'unknown') ? null : typeof input.impact === 'string' && input.impact.trim() ? Number(input.impact.trim()) : input.impact;
            if (impact !== null && (typeof impact !== 'number' || !Number.isFinite(impact) || impact < 0))
                throw new PtbkError('Impact must be finite, nonnegative or unknown.', { kind: 'usage' });
            const reason = required(input.impactReason, 'Impact rationale');
            const topic = optional(input.topic, 'Comparable precedent topic', 500);
            const recommendation = optional(input.recommendation, 'Recommendation');
            const tasks = [...new Set([...refs(origin.task ? [origin.task] : []), ...refs(input.tasks)])];
            const chats = [...new Set([...refs(origin.chat ? [origin.chat] : []), ...refs(input.chats)])];
            const agents = [...new Set([...refs([origin.agent]), ...refs(input.agents)])];
            const activities = refs(input.activities).map(value => value.replace(/^Activity /, ''));
            if (activities.length && this.settings.activityImpact) {
                const aggregate = await this.settings.activityImpact(activities);
                impact = aggregate === null || impact === null ? null : Math.max(aggregate, Number(impact));
            }
            const multiple = input.multiple === true;
            const all = await this.list();
            const sameOptions = (item: Decision) =>
                JSON.stringify(item.options) === JSON.stringify(options) && item.multiple === multiple;
            const comparable = (item: Decision) => item.multiple === multiple && item.options.length === options.length && item.options.every(option => options.some(other => other.key === option.key && other.label.trim().toLowerCase() === option.label.trim().toLowerCase() && other.detail.trim().toLowerCase() === option.detail.trim().toLowerCase()));
            const sameAgent = (item: Decision) =>
                item.agents.some((name) => normalizeAgentName(name) === (parseReferenceValue(origin.agent)?.normalized ?? normalizeAgentName(origin.agent)));
            const duplicate = all.find(
                (item) =>
                    item.status === 'pending' &&
                    sameAgent(item) &&
                    item.summary === summary &&
                    item.context === context &&
                    item.impact === impact &&
                    item.topic === topic &&
                    sameOptions(item),
            );
            if (duplicate) {
                let source = await readFile(join(this.settings.root, duplicate.path), 'utf8');
                const add = (
                    keyword: string,
                    existing: readonly string[],
                    next: readonly string[],
                    reference = true,
                ) => {
                    for (const value of next)
                        if (!existing.includes(value))
                            source +=
                                '\n' +
                                renderCommitment(keyword, reference ? formatAgentReference(value) : value).join('\n') +
                                '\n';
                };
                add('DECISION TASK', duplicate.tasks, tasks);
                add('DECISION CHAT', duplicate.chats, chats);
                add('DECISION AGENT', duplicate.agents, agents);
                add('DECISION ACTIVITY', duplicate.activities.map(id => 'Activity ' + id), activities.map(id => 'Activity ' + id));
                return {
                    decision:
                        sha256(source) === duplicate.revision
                            ? duplicate
                            : await this.save(duplicate.path, source, duplicate.name),
                };
            }
            // Never infer general authority, use conflicting samples, or learn from revoked/archived decisions.
            // The topic must be explicit, options identical, impact low, and ALL relevant future-enabled answers agree.
            const policy = this.settings.policy?.() ?? DECISION_POLICY;
            if (topic && typeof impact === 'number' && impact < policy.highImpact) {
                const topicKey = (value: string | undefined) => value?.trim().toLowerCase().replace(/\s+/g, ' ');
                const relevant = this.precedents(all).filter(item => topicKey(item.topic) === topicKey(topic));
                const first = relevant[0]?.resolution;
                const signature = (event: DecisionEvent | undefined) => JSON.stringify({ choices: [...(event?.choices ?? [])].sort(), answer: event?.answer?.trim(), rule: event?.rule?.trim() });
                const consistent = first && relevant.every(item => comparable(item) &&
                    (!item.resolution?.comment || !!item.resolution.rule) && signature(item.resolution) === signature(first));
                const explicit = relevant.some(item => !!item.resolution?.rule && item.impact !== null && item.impact < policy.highImpact);
                const learned = impact < policy.lowImpact && relevant.length >= policy.sampleSize &&
                    relevant.every(item => item.impact !== null && item.impact < policy.lowImpact && !item.resolution?.answer);
                if (consistent && (explicit || learned)) {
                    // References added by engine are provenance, not another human decision or sample.
                    for (const sample of relevant) {
                        const missing = activities.filter(id => !sample.activities.includes(id));
                        if (!missing.length) continue;
                        const source = await readFile(join(this.settings.root, sample.path), 'utf8');
                        if (sha256(source) !== sample.revision) throw new PtbkError('Precedent changed; re-evaluate.', {kind:'conflict'});
                        await this.save(sample.path, source.trimEnd() + '\n' + missing.map(id => renderCommitment('DECISION ACTIVITY', formatAgentReference('Activity ' + id)).join('\n')).join('\n') + '\n', sample.name);
                    }
                    const answer = first!.answer ?? first!.choices?.map(key => options.find(option => option.key === key)?.label).join('; ');
                    return { autonomous: `Comparable project precedents (${relevant.map(item => `{${item.name}}`).join(', ')}): ${answer}${first!.rule ? '\nHuman future rule (all conditions apply): ' + first!.rule : ''}. Continue only within the exact scope of the existing authority; this is not a new human approval.` };
                }
            }
            const now = this.settings.now?.() ?? new Date().toISOString();
            const suffix = randomBytes(4).toString('hex');
            const name = `${title} — ${now.slice(0, 16).replace('T', ' ')} ${suffix}`;
            const path = `decisions/${now.slice(0, 10)}-${suffix}.book`;
            if (this.settings.takenNames?.().has(normalizeAgentName(name)))
                throw new PtbkError('Decision name collision; retry.', { kind: 'conflict' });
            const lines = [renderDeclaration('decision', name)];
            const add = (key: string, value: string) => lines.push(...renderCommitment(key, value));
            add('DECISION CREATED', now);
            agents.forEach((value) => add('DECISION AGENT', formatAgentReference(value)));
            tasks.forEach((value) => add('DECISION TASK', formatAgentReference(value)));
            chats.forEach((value) => add('DECISION CHAT', formatAgentReference(value)));
            activities.forEach((value) => add('DECISION ACTIVITY', formatAgentReference('Activity ' + value)));
            add('DECISION SUMMARY', summary);
            add('DECISION CONTEXT', context);
            add('DECISION IMPACT', JSON.stringify({ score: impact, reason, methodology: origin.methodology }));
            add('DECISION MODE', multiple ? 'multiple' : 'single');
            options.forEach((value) => add('DECISION OPTION', JSON.stringify(value)));
            if (topic) add('DECISION TOPIC', topic);
            if (recommendation) add('DECISION RECOMMENDATION', recommendation);
            return { decision: await this.save(path, lines.join('\n') + '\n', name) };
        });
    }
    /** Answer or revise as a real human, guarding stale concurrent UI writes. No anonymous/model answer path. */
    public async mutate(input: DecisionMutation, actor: DecisionActor): Promise<Decision> {
        return await this.mutex.run(async () => {
            const item = await this.get(input.name);
            if (!item) throw new PtbkError('Decision not found.', { kind: 'not-found' });
            if (item.revision !== input.revision)
                throw new PtbkError('Decision changed. Reload before answering.', { kind: 'conflict' });
            const comment = optional(input.comment, 'Comment');
            const answer = optional(input.answer, 'Custom answer');
            const rule = optional(input.rule, 'Explicit future rule');
            if (!['answer', 'comment', 'defer', 'revoke', 'archive', 'reopen'].includes(input.kind))
                throw new PtbkError('Invalid decision operation.', { kind: 'usage' });
            if (input.kind === 'answer') validateAnswer({ ...input, answer }, item.options, item.multiple);
            if (input.kind === 'comment' && !comment) throw new PtbkError('A comment is required.', { kind: 'usage' });
            if (input.expiresAt && (!Number.isFinite(Date.parse(input.expiresAt)) || input.future === false)) throw new PtbkError('Expiry must be a valid date for a future decision.', {kind:'usage'});
            const supersedes = refs(input.supersedes);
            if (supersedes.length) {
                if (input.kind !== 'answer' || input.future === false || !item.topic) throw new PtbkError('Supersession requires a future human answer and a scoped topic.', {kind:'usage'});
                for (const name of supersedes) {
                    const old = await this.get(name);
                    if (!old || old.name === item.name || old.status !== 'answered' || old.topic?.trim().toLowerCase() !== item.topic.trim().toLowerCase()) throw new PtbkError('Only a distinct answered decision of the same topic may be superseded.', {kind:'usage'});
                }
            }
            const event: DecisionEvent = {
                kind: input.kind,
                at: this.settings.now?.() ?? new Date().toISOString(),
                actor: {
                    id: required(actor.id, 'Actor ID', 256),
                    name: required(actor.name, 'Actor name', 256),
                    via: actor.via,
                },
                ...(comment ? { comment } : {}),
                ...(input.kind === 'answer'
                    ? { choices: input.choices, answer, future: input.future !== false, rule, expiresAt: input.expiresAt, ...(supersedes.length ? {supersedes} : {}), chat: input.chat }
                    : {}),
            };
            const source = await readFile(join(this.settings.root, item.path), 'utf8');
            if (sha256(source) !== input.revision)
                throw new PtbkError('Decision changed. Reload.', { kind: 'conflict' });
            return await this.save(
                item.path,
                source.trimEnd() +
                    '\n\n' + (input.chat && !item.chats.includes(input.chat) ? renderCommitment('DECISION CHAT', formatAgentReference(input.chat)).join('\n') + '\n' : '') +
                    supersedes.map(name => renderCommitment('DECISION SUPERSEDES', formatAgentReference(name)).join('\n') + '\n').join('') +
                    renderCommitment('DECISION RESOLUTION', JSON.stringify(event)).join('\n') +
                    '\n',
                item.name,
            );
        });
    }
    /** Agent lifecycle changes are separate from human answers. */
    public async review(origin: DecisionOrigin, name: string, revision: string, kind: 'suspend' | 'withdraw', reason: string): Promise<Decision> {
        return await this.mutex.run(async () => {
            const item = await this.get(name);
            if (!item || item.revision !== revision) throw new PtbkError('Decision changed or missing; reload.', {kind:'conflict'});
            const teacher = (parseReferenceValue(origin.agent)?.normalized ?? normalizeAgentName(origin.agent)) === normalizeAgentName('Teacher');
            if (kind === 'suspend' ? !teacher || item.status !== 'answered' : kind !== 'withdraw' || item.status !== 'pending' || !item.agents.some(agent => normalizeAgentName(agent) === (parseReferenceValue(origin.agent)?.normalized ?? normalizeAgentName(origin.agent)))) throw new PtbkError('This agent cannot perform that lifecycle operation.', {kind:'usage'});
            const source = await readFile(join(this.settings.root, item.path), 'utf8');
            if (sha256(source) !== revision) throw new PtbkError('Decision changed; reload.', {kind:'conflict'});
            const review: DecisionReview = {kind, at: this.settings.now?.() ?? new Date().toISOString(), agent: parseReferenceValue(origin.agent)?.name ?? origin.agent, reason: required(reason, 'Review reason')};
            return this.save(item.path, source.trimEnd() + '\n' + renderCommitment('DECISION REVIEW', JSON.stringify(review)).join('\n') + '\n', item.name);
        });
    }
    /** Tool available to an agent, with human wait callback tied to the actual executor. */
    public tool(origin: DecisionOrigin, waiting: (name: string) => void): BridgeTool {
        return {
            name: 'request_decision',
            description:
                'Escalate a genuinely unresolved human decision, not an ordinary factual question. Include TLDR, detailed evidence, alternatives, impact/rationale and precise comparable intended-effect topic (independent of execution channel or agent), using stable semantic option keys and labels if applicable. Link concrete affected work and planned activity IDs. End task turn with waiting-for-user if pending. Never grant your own authority or write a human resolution. For stale pending requests, the originating agent may withdraw; Teacher may suspend stale answered precedents (operation list retrieves current revisions; review operations take name, revision and reason).',
            inputSchema: {
                type: 'object',
                properties: {
                    operation: { type: 'string', enum: ['request','list','suspend','withdraw'] },
                    name: {type:'string'}, revision: {type:'string'}, reason: {type:'string'},
                    title: { type: 'string' },
                    summary: { type: 'string' },
                    context: { type: 'string' },
                    options: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                key: { type: 'string' },
                                label: { type: 'string' },
                                detail: { type: 'string' },
                            },
                            required: ['key', 'label', 'detail'],
                        },
                    },
                    impact: { type: ['number', 'string', 'null'] },
                    impactReason: { type: 'string' },
                    topic: { type: 'string' },
                    recommendation: { type: 'string' },
                    multiple: { type: 'boolean' },
                    tasks: { type: 'array', items: { type: 'string' } },
                    chats: { type: 'array', items: { type: 'string' } },
                    agents: { type: 'array', items: { type: 'string' } },
                    activities: { type: 'array', items: { type: 'string' } },
                },
                required: [],
            },
            handler: async (input): Promise<ToolResult> => {
                try {
                    if (input.operation === 'list') return {text:JSON.stringify((await this.list()).map(({name,revision,status,summary,topic,suspended,agents})=>({name,revision,status,summary,topic,suspended,agents})))};
                    if (input.operation === 'suspend' || input.operation === 'withdraw') {
                        const item = await this.review(origin, required(input.name, 'Decision name'), required(input.revision, 'Revision'), input.operation, required(input.reason, 'Reason'));
                        return {text: 'Decision {' + item.name + '} updated by agent review; no human resolution created.'};
                    }
                    const result = await this.request(origin, input);
                    if (result.autonomous) return { text: result.autonomous };
                    const item = result.decision!;
                    waiting(item.name);
                    for (const chat of item.chats)
                        await this.settings.linkChat?.(chat, item.name).catch(() => undefined);
                    return {
                        text: `Decision {${item.name}} is pending human resolution. Do not perform the blocked activity. End this turn with waiting-for-user; independent work continues.`,
                    };
                } catch (error) {
                    return { text: error instanceof Error ? error.message : String(error), isError: true };
                }
            },
        };
    }
}
