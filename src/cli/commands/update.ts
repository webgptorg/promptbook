import { EXIT, PtbkError } from '../../common/errors.js';
import type { EngineUpdateRequest, EngineUpdateView } from '../../engine/engine-update.js';
import { incompatibleEngineError, lookupService } from '../../service/control.js';
import { printJson, selectedProject } from '../common.js';
import { flag, type CommandContext } from '../context.js';

/** Queues or prioritizes one update on the running engine's installation, without editing ptbk.json. @private command */
export default async function update(context: CommandContext): Promise<number> {
    const project = await selectedProject(context);
    const lookup = await lookupService(project);
    if (lookup.state === 'unreachable') throw new PtbkError('The running engine does not answer. No update was queued.', { kind: 'technical', project: project.root, reason: lookup.reason });
    if (lookup.state !== 'running') throw new PtbkError('No engine is running for this project. No update was queued.', { kind: 'setup', project: project.root, next: ['Start it with ptbk start, then run ptbk update.'] });
    if (!lookup.engine.compatible) throw incompatibleEngineError(project, lookup.record, lookup.engine);
    let result: EngineUpdateRequest;
    if (flag(context, 'now')) {
        let view = await lookup.client.request<EngineUpdateView>('update-view');
        // A newly started engine may still be discovering its first offer. Older engines do not advertise priority.
        if (typeof view.canPrioritize === 'boolean' && view.isSupported && !view.checkedAt) {
            view = await lookup.client.request<EngineUpdateView>('update-check', {}, 45_000);
        }
        result = view.canPrioritize && view.target
            ? await lookup.client.request<EngineUpdateRequest>('update-prioritize', { version: view.target })
            : { applied: false, outcome: view.reason, ...(view.target ? { version: view.target } : {}) };
    } else result = await lookup.client.request<EngineUpdateRequest>('update-install', {}, 45_000);
    if (flag(context, 'json')) printJson(result);
    else context.terminal.write(`${result.outcome}\n`);
    return EXIT.success;
}
