import { AUTONOMY_PRESETS, validateDecisionPolicy, type DecisionPolicy, type AutonomyMode } from '../../decisions/policy.js';
import { EXIT, PtbkError } from '../../common/errors.js';
import type { Decision, DecisionMutation } from '../../decisions/store.js';
import { lookupService } from '../../service/control.js';
import { CANCELLED, composeText, selectOne } from '../../ui/prompts.js';
import { flag, option, type CommandContext } from '../context.js';
import { printJson, selectedProject } from '../common.js';

/** Human decision inbox on the same live engine as the App. @private command */
export default async function decisions(context: CommandContext): Promise<number> {
    const project = await selectedProject(context);
    const service = await lookupService(project);
    if (service.state !== 'running')
        throw new PtbkError('Start the project service to manage decisions.', { kind: 'usage' });
    const mode = option<string>(context, 'autonomy') as AutonomyMode | undefined;
    const overrides = ['low-impact', 'high-impact', 'precedents'] as const;
    if (flag(context, 'policy') || mode || overrides.some(key => option<string>(context, key) !== undefined)) {
        const current = await service.client.request<DecisionPolicy>('decision-policy-get');
        if (mode && !Object.hasOwn(AUTONOMY_PRESETS, mode)) throw new PtbkError('Unknown autonomy preset.', {kind:'usage'});
        const next = mode ? { mode, ...AUTONOMY_PRESETS[mode] } : {...current};
        for (const [index, key] of overrides.entries()) {
            const value = option<string>(context, key);
            if (value !== undefined) next[(['lowImpact','highImpact','sampleSize'] as const)[index]!] = Number(value);
        }
        if (!validateDecisionPolicy(next)) throw new PtbkError('Invalid decision autonomy thresholds.', {kind:'usage'});
        const result = mode || overrides.some(key => option<string>(context, key) !== undefined) ? await service.client.request<DecisionPolicy>('decision-policy-set', next) : current;
        printJson(result);
        return EXIT.success;
    }
    const items = await service.client.request<Decision[]>('decisions-list');
    const terminal = context.terminal;
    const pending = items.filter((item) => item.status === 'pending');
    const visible = flag(context, 'history') ? items : pending;
    const [name, ...words] = context.positionals;
    if (flag(context, 'json') && !name) {
        printJson(visible);
        return EXIT.success;
    }
    let item = name ? items.find((value) => value.name === name) : undefined;
    if (name && !item) throw new PtbkError('Decision not found.', { kind: 'not-found' });
    if (!item && terminal.interactive && visible.length) {
        const picked = await selectOne(terminal, {
            frame: { title: 'ptbk decisions' },
            question: `${pending.length} decisions await you`,
            choices: visible.map((value) => ({
                value: value.name,
                label: `[${value.impact ?? '?'}] ${value.summary} (${value.status})`,
            })),
        });
        if (picked === CANCELLED) return EXIT.success;
        item = items.find((value) => value.name === picked);
    }
    if (!item) {
        terminal.write(`${pending.length} unresolved decision(s).\n`);
        for (const value of visible)
            terminal.write(`[${value.impact ?? '?'}] ${value.name} — ${value.summary} (${value.status})\n`);
        return EXIT.success;
    }
    terminal.write(
        `${item.name}\n${item.summary}\n\n${item.context}\n\nImpact: ${item.impact ?? 'unknown'} — ${item.impactReason}\n${item.options.map((value) => `${value.key}: ${value.label} — ${value.detail}`).join('\n')}\n`,
    );
    for (const event of item.history)
        terminal.write(
            `${event.at} ${event.actor.name} (${event.actor.via}): ${event.kind} ${event.answer ?? event.choices?.join(', ') ?? ''} ${event.comment ?? ''}\n`,
        );
    for (const review of item.reviews ?? []) terminal.write(`${review.at} ${review.agent} (agent review, not human): ${review.kind} — ${review.reason}\n`);
    let kind = option<DecisionMutation['kind']>(context, 'operation');
    if (!kind && terminal.interactive && !words.length) {
        const picked = await selectOne(terminal, {
            frame: { title: 'ptbk decisions', step: item.name },
            question: 'Choose action',
            choices: [
                { value: 'answer', label: 'Answer or revise' },
                { value: 'comment', label: 'Add a comment' },
                { value: 'defer', label: 'Defer' },
                { value: 'revoke', label: 'Revoke' },
                { value: 'archive', label: 'Archive' },
                { value: 'reopen', label: 'Reopen' },
            ],
        });
        if (picked === CANCELLED) return EXIT.success;
        kind = picked as DecisionMutation['kind'];
    }
    kind ??= 'answer';
    if (!['answer', 'comment', 'defer', 'revoke', 'archive', 'reopen'].includes(kind))
        throw new PtbkError('Unknown decision operation.', { kind: 'usage' });
    let answer = words.join(' ');
    if ((kind === 'answer' || kind === 'comment') && !answer && terminal.interactive) {
        const response = await composeText(terminal, {
            frame: { title: 'ptbk decisions', step: item.name },
            question:
                kind === 'answer'
                    ? 'Enter option key(s), comma separated, or custom answer (blank to cancel):'
                    : 'Enter comment:',
        });
        if (response === CANCELLED) return EXIT.success;
        answer = response;
    }
    if ((kind === 'answer' || kind === 'comment') && !answer.trim()) return EXIT.success;
    let future = !flag(context, 'once');
    if (kind === 'answer' && terminal.interactive && !context.explicit.has('once')) {
        const selected = await selectOne(terminal, {
            frame: { title: 'ptbk decisions' },
            question: 'Apply this decision in the future?',
            choices: [
                { value: 'yes', label: 'Yes' },
                { value: 'no', label: 'Only this time' },
            ],
        });
        if (selected === CANCELLED) return EXIT.success;
        future = selected === 'yes';
    }
    const keys = answer.split(',').map((value) => value.trim());
    const choices = keys.every((key) => item!.options.some((option) => option.key === key)) ? keys : undefined;
    const input: DecisionMutation = {
        name: item.name,
        revision: item.revision,
        kind,
        ...(kind === 'answer'
            ? {
                  ...(choices ? { choices } : { answer }),
                  future,
                  expiresAt: option<string>(context, 'expires-at'),
                  supersedes: option<string>(context, 'supersedes') ? [option<string>(context, 'supersedes')!] : undefined,
                  ...(option<string>(context, 'rule') ? { rule: option<string>(context, 'rule') } : {}),
              }
            : {}),
        ...(kind === 'comment'
            ? { comment: answer }
            : option<string>(context, 'comment')
              ? { comment: option<string>(context, 'comment') }
              : {}),
    };
    const saved = await service.client.request<Decision>('decisions-mutate', input);
    if (flag(context, 'json')) printJson(saved);
    else
        terminal.write(
            kind === 'answer'
                ? 'Decision recorded. The affected work can now resume if no other blocker remains.\n'
                : 'Decision history updated.\n',
        );
    return EXIT.success;
}
