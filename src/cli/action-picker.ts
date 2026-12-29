import { EXIT, PtbkError } from '../common/errors.js';
import { pathExists } from '../common/fs.js';
import { ENGINE_VERSION } from '../common/version.js';
import { projectAt, type Project } from '../project/workspace.js';
import { lookupService, type ServiceLookup } from '../service/control.js';
import { readHostProjects } from '../service/host-projects.js';
import type { KnownProject } from '../service/known-projects.js';
import type { EngineSummary } from '../service/discovery.js';
import { CANCELLED, selectOne, type Choice } from '../ui/prompts.js';
import { createTerminalProfile, type TerminalProfile } from '../ui/terminal.js';
import { createCommandContext } from './context.js';
import { renderTopLevelHelp } from './help.js';
import { parseInvocation } from './parser.js';
import type { CommandSpec } from './spec.js';

/**
 * Actions offered by bare interactive `ptbk`: one focused lifecycle action, the global dashboard when any project is
 * known, direct dashboard shortcuts for recent projects, and Help.
 *
 * @private bare-command picker
 */
export type PickedAction = 'init' | 'start' | 'dashboard' | 'global' | 'help' | `recent:${string}`;

/** Rolling 24-hour window for initialization shortcuts (not last use). @private bare-command picker */
const RECENT_INITIALIZATION_MS = 24 * 60 * 60 * 1000;

/** Most recently initialized projects first; ignore unknown/invalid/future dates and the already focused project. @private bare-command picker */
export async function recentInitializedProjects(known: readonly KnownProject[], currentRoot: string, now = Date.now()): Promise<KnownProject[]> {
    const recent = known.filter((entry) => {
        const timestamp = Date.parse(entry.initializedAt ?? '');
        return entry.projectRoot !== currentRoot && timestamp <= now && timestamp >= now - RECENT_INITIALIZATION_MS;
    }).sort((a, b) => Date.parse(b.initializedAt!) - Date.parse(a.initializedAt!) || a.projectRoot.localeCompare(b.projectRoot));
    const existing = await Promise.all(recent.map(async (entry) => {
        const target = projectAt(entry.projectRoot);
        return target.root === entry.projectRoot && await pathExists(target.configPath);
    }));
    return recent.filter((_, index) => existing[index]);
}

/**
 * The selected directory's initialization and verified engine ownership, which decide the focused choice.
 *
 * @private bare-command picker
 */
export type BareContext =
    | { readonly kind: 'uninitialized'; readonly project: Project }
    | { readonly kind: 'stopped'; readonly project: Project }
    /** A verified owner exists (`running`, `pausing`, `pause` or `stopping`). */
    | { readonly kind: 'live'; readonly project: Project; readonly version: string; readonly state?: string }
    /** An owner is recorded and alive but cannot be verified: neither assumed stopped nor attached. */
    | { readonly kind: 'unknown'; readonly project: Project; readonly lookup: Extract<ServiceLookup, { state: 'unreachable' }> };

/**
 * Inspects the selected directory without starting, initializing, migrating or changing anything: `ptbk.json` marks an
 * initialized project (missing or disabled tools do not make it uninitialized) and the engine owner is verified through
 * the canonical project's process record, whatever installation or path spelling launched it.
 *
 * @private bare-command picker
 */
export async function bareContext(project: Project): Promise<BareContext> {
    if (!(await pathExists(project.configPath))) return { kind: 'uninitialized', project };
    const lookup = await lookupService(project).catch(() => undefined);
    if (!lookup || lookup.state === 'stopped') return { kind: 'stopped', project };
    if (lookup.state === 'unreachable') return { kind: 'unknown', project, lookup };
    // The lifecycle state is read-only context; an engine of another contract may not answer `summary`.
    const summary = await lookup.client.request<EngineSummary>('summary', {}, 3000).catch(() => undefined);
    return { kind: 'live', project, version: lookup.engine.version, state: summary?.state };
}

/**
 * The choices: the focused action of the directory's state (Initialize project, Start project or Open Project Console),
 * then Projects on This Computer when any project is registered on this host (in any state), direct recent-project
 * dashboard shortcuts, then Open help. Restart is
 * never offered here and the three lifecycle actions never appear together.
 *
 * @private bare-command picker
 */
export function bareChoices(context: Exclude<BareContext, { kind: 'unknown' }>, options: { readonly knownProjects?: number; readonly recentProjects?: readonly KnownProject[] } = {}): readonly [Choice<PickedAction>, ...Choice<PickedAction>[]] {
    const help: Choice<PickedAction> = { value: 'help', label: 'Open help', description: '`ptbk help`: every command and option' };
    const known = options.knownProjects ?? 0;
    const recent: Choice<PickedAction>[] = (options.recentProjects ?? []).map((entry) => ({
        value: `recent:${entry.projectRoot}`, label: `Open Project Console: ${entry.projectName}`, description: `Recently initialized · ${entry.projectRoot}`,
    }));
    const rest: Choice<PickedAction>[] = [...(known ? [{ value: 'global' as const, label: 'Projects on This Computer', description: `\`ptbk console --global\`: every known project on this host (${known})` }] : []), ...recent, help];
    if (context.kind === 'uninitialized') return [{ value: 'init', label: 'Initialize project', description: '`ptbk init`: describe your project and set it up here' }, ...rest];
    if (context.kind === 'stopped') return [{ value: 'start', label: 'Start project', description: '`ptbk start`: run the agenda in the background, then open its Project Console' }, ...rest];
    return [{ value: 'dashboard', label: 'Open Project Console', description: `\`ptbk console\`: watch and control the ${context.state ?? 'running'} engine` }, ...rest];
}

/**
 * One line of version/project context for the picker.
 */
function contextLine(context: Exclude<BareContext, { kind: 'unknown' }>): string {
    if (context.kind === 'uninitialized') return `${context.project.root}: not a Promptbook project yet`;
    if (context.kind === 'stopped') return `${context.project.name}: initialized, no engine running`;
    return `${context.project.name}: engine ptbk ${context.version} ${context.state ?? 'running'}`;
}

/**
 * Value of an option in raw arguments (`--name value` or `--name=value`).
 */
function rawOption(argv: readonly string[], name: string): string | undefined {
    for (let index = 0; index < argv.length; index++) {
        const token = argv[index]!;
        if (token === `--${name}`) return argv[index + 1];
        if (token.startsWith(`--${name}=`)) return token.slice(name.length + 3);
    }
    return undefined;
}

/**
 * Bare interactive `ptbk`: the focused action of the selected directory's verified state (`--path`, else the current
 * directory), Projects on This Computer when the host's registry knows any project, shortcuts to recently initialized
 * projects, and Open help. Showing or cancelling it
 * changes nothing (the registry is only read). Before acting the
 * state is revalidated, so a concurrent init/start cannot lead to a duplicate engine or a silent initialization; the
 * selection then runs the existing command workflow unchanged (start keeps its dashboard handoff and opt-outs).
 *
 * @private CLI entry point
 */
export async function runActionPicker(commands: readonly CommandSpec[], options: { readonly argv: readonly string[]; readonly terminal?: TerminalProfile }): Promise<number> {
    const terminal = options.terminal ?? createTerminalProfile({ raw: false, interactive: true });
    const path = rawOption(options.argv, 'path');
    const tasks = rawOption(options.argv, 'tasks');
    const project = projectAt(path ?? '.');
    const forwarded = [...(path ? ['--path', project.root] : []), ...(tasks ? ['--tasks', tasks] : []), ...options.argv.filter((token) => token === '--interactive' || token === '--no-terminal-title')];
    let note: string | undefined;
    for (;;) {
        const context = await bareContext(project);
        if (context.kind === 'unknown') {
            throw new PtbkError('A ptbk engine is recorded for this project, but it does not answer.', {
                kind: 'conflict',
                project: project.root,
                reason: `PID ${context.lookup.record.pid}: ${context.lookup.reason}`,
                effect: 'Nothing was started or initialized; the recorded process was not touched.',
                next: ['Run `ptbk status` to inspect it (it may still be starting).', 'If it stays unreachable, `ptbk stop --force` terminates that verified engine.'],
            });
        }
        const host = await readHostProjects();
        const recent = await recentInitializedProjects(host.known, project.root);
        const choices = bareChoices(context, { knownProjects: host.known.length + host.initializing.length, recentProjects: recent });
        const picked = await selectOne(terminal, {
            frame: { title: `Promptbook · ptbk ${ENGINE_VERSION}`, step: contextLine(context), guide: { name: 'Expert', activity: 'idle', note: note ?? 'What would you like to do?' } },
            question: 'What do you want to do?',
            choices,
            defaultValue: choices[0].value,
            escapeLabel: 'Esc cancel (nothing happens)',
        });
        if (picked === CANCELLED) return EXIT.success;
        if (picked === 'help') {
            process.stdout.write(renderTopLevelHelp(commands, createTerminalProfile({ raw: false, nonInteractive: true })));
            return EXIT.success;
        }
        if (picked === 'global') {
            const argv = ['dashboard', '--global', ...options.argv.filter((token) => token === '--interactive' || token === '--no-terminal-title')];
            const invocation = parseInvocation(argv, commands);
            if (invocation.kind !== 'command' || !invocation.spec.run) return EXIT.failure;
            return await invocation.spec.run(createCommandContext({ path: invocation.path, spec: invocation.spec, options: invocation.options, explicit: invocation.explicit, positionals: invocation.positionals, argv }));
        }
        const target = recent.find((entry) => `recent:${entry.projectRoot}` === picked);
        if (target) {
            if (!(await recentInitializedProjects([target], project.root)).length) {
                note = 'That recent project is no longer available; nothing was done. Choose again.';
                continue;
            }
            // Dashboard uses ordinary verified project selection. Do not forward the launch directory's task source
            // and never initialize/start a different project implicitly, even if it stopped while the menu was open.
            const argv = ['dashboard', '--path', target.projectRoot, ...options.argv.filter((token) => token === '--interactive' || token === '--no-terminal-title')];
            const invocation = parseInvocation(argv, commands);
            if (invocation.kind !== 'command' || !invocation.spec.run) return EXIT.failure;
            return await invocation.spec.run(createCommandContext({ path: invocation.path, spec: invocation.spec, options: invocation.options, explicit: invocation.explicit, positionals: invocation.positionals, argv }));
        }
        if (picked.startsWith('recent:')) return EXIT.failure;
        // The state may have changed while the menu was open (another terminal initialized or started the project).
        const current = await bareContext(project);
        if (current.kind !== context.kind) {
            note = `The project changed while this menu was open (${current.kind === 'unknown' ? 'an unverified engine appeared' : contextLine(current)}); nothing was done. Choose again.`;
            continue;
        }
        const argv = [picked, ...forwarded];
        const invocation = parseInvocation(argv, commands);
        if (invocation.kind !== 'command' || !invocation.spec.run) return EXIT.failure;
        return await invocation.spec.run(createCommandContext({ path: invocation.path, spec: invocation.spec, options: invocation.options, explicit: invocation.explicit, positionals: invocation.positionals, argv }));
    }
}
