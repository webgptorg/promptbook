import { EXIT, PtbkError } from '../../common/errors.js';
import type { Decision, DecisionMutation } from '../../decisions/store.js';
import { lookupService } from '../../service/control.js';
import { CANCELLED, composeText, selectOne } from '../../ui/prompts.js';
import { flag, type CommandContext } from '../context.js';
import { printJson, selectedProject } from '../common.js';

/** Human decision inbox on the same live engine as the App. @private command */
export default async function decisions(context: CommandContext): Promise<number> {
    const project = await selectedProject(context);
    const service = await lookupService(project);
    if (service.state !== 'running') throw new PtbkError('Start the project service to manage decisions.', { kind: 'usage' });
    const items = await service.client.request<Decision[]>('decisions-list');
    const terminal = context.terminal;
    const pending = items.filter(item => item.status === 'pending');
    const visible = flag(context, 'history') ? items : pending;
    const [name, ...words] = context.positionals;
    if (flag(context, 'json') && !name) { printJson(visible); return EXIT.success; }
    let item = name ? items.find(value => value.name === name) : undefined;
    if (name && !item) throw new PtbkError('Decision not found.', {kind:'not-found'});
    if (!item && terminal.interactive && visible.length) {
        const picked = await selectOne(terminal, { frame: { title: 'ptbk decisions' }, question: `${pending.length} decisions await you`, choices: visible.map(value => ({ value: value.name, label: `[${value.impact ?? '?'}] ${value.summary} (${value.status})` })) });
        if (picked === CANCELLED) return EXIT.success;
        item = items.find(value => value.name === picked);
    }
    if (!item) {
        terminal.write(`${pending.length} unresolved decision(s).\n`);
        for (const value of visible) terminal.write(`[${value.impact ?? '?'}] ${value.name} — ${value.summary} (${value.status})\n`);
        return EXIT.success;
    }
    terminal.write(`${item.name}\n${item.summary}\n\n${item.context}\n\nImpact: ${item.impact ?? 'unknown'} — ${item.impactReason}\n${item.options.map(value => `${value.key}: ${value.label} — ${value.detail}`).join('\n')}\n`);
    for (const event of item.history) terminal.write(`${event.at} ${event.actor.name} (${event.actor.via}): ${event.kind} ${event.answer ?? event.choices?.join(', ') ?? ''} ${event.comment ?? ''}\n`);
    let answer = words.join(' ');
    if (!answer && terminal.interactive) {
        const response = await composeText(terminal, { frame: {title:'ptbk decisions', step:item.name}, question:'Enter option key(s), comma separated, or custom answer (blank to cancel):' });
        if (response === CANCELLED) return EXIT.success;
        answer = response;
    }
    if (!answer.trim()) return EXIT.success;
    const keys = answer.split(',').map(value=>value.trim());
    const choices = keys.every(key => item!.options.some(option=>option.key===key)) ? keys : undefined;
    const input: DecisionMutation = { name:item.name,revision:item.revision,kind:'answer', ...(choices ? {choices} : {answer}), future:!flag(context,'once') };
    const saved = await service.client.request<Decision>('decisions-mutate',input);
    if (flag(context,'json')) printJson(saved); else terminal.write('Decision recorded. The affected work can now resume.\n');
    return EXIT.success;
}
