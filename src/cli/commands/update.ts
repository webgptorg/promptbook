import { EXIT, PtbkError } from '../../common/errors.js';
import type { EngineUpdateRequest } from '../../engine/engine-update.js';
import { incompatibleEngineError, lookupService } from '../../service/control.js';
import { printJson, selectedProject } from '../common.js';
import { flag, type CommandContext } from '../context.js';

/** Queues one update on the running engine's own installation, without editing ptbk.json. @private command */
export default async function update(context: CommandContext): Promise<number> {
    const project = await selectedProject(context);
    const lookup = await lookupService(project);
    if (lookup.state === 'unreachable') throw new PtbkError('The running engine does not answer. No update was queued.', { kind: 'technical', project: project.root, reason: lookup.reason });
    if (lookup.state !== 'running') throw new PtbkError('No engine is running for this project. No update was queued.', { kind: 'setup', project: project.root, next: ['Start it with ptbk start, then run ptbk update.'] });
    if (!lookup.engine.compatible) throw incompatibleEngineError(project, lookup.record, lookup.engine);
    const result = await lookup.client.request<EngineUpdateRequest>('update-install', {}, 45_000);
    if (flag(context, 'json')) printJson(result);
    else context.terminal.write(`${result.outcome}\n`);
    return EXIT.success;
}
