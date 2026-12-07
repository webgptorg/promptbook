import type { Role } from '../../app/web/access.js';
import { EXIT, PtbkError } from '../../common/errors.js';
import { printJson, selectedProject } from '../common.js';
import { flag, type CommandContext } from '../context.js';
import { requireRunningService } from '../lifecycle.js';

/** The non-secret fields the running engine returns to its local operator. */
type ListedMember = { readonly id: string; readonly displayName: string; readonly role: Role };

/**
 * Lists project App members through the local authenticated service channel.
 * @private CLI members
 */
export default async function members(context: CommandContext): Promise<number> {
    const service = await requireRunningService(await selectedProject(context), 'list');
    const entries = await service.client.request<readonly ListedMember[]>('app-members');
    if (flag(context, 'json') === true) printJson({ members: entries });
    else if (entries.length === 0) context.terminal.write('No active App members in this project.\n');
    else for (const member of entries) context.terminal.write(`${member.id}  ${member.role}  ${JSON.stringify(member.displayName)}\n`);
    return EXIT.success;
}

/**
 * Renames one active member, using the same store as the web UI without changing access.
 * @private CLI members
 */
export async function rename(context: CommandContext): Promise<number> {
    const [memberId, displayName] = context.positionals;
    if (!memberId || !displayName) throw new PtbkError('Provide a member ID and a display name.', { kind: 'usage' });
    const service = await requireRunningService(await selectedProject(context), 'rename');
    const member = await service.client.request<ListedMember>('app-rename-member', { memberId, displayName });
    if (flag(context, 'json') === true) printJson(member);
    else context.terminal.write(`Updated ${member.id} to ${JSON.stringify(member.displayName)}.\n`);
    return EXIT.success;
}
