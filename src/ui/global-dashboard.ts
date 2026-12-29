import { userInfo } from 'node:os';
import { basename } from 'node:path';
import { storedAppView } from '../app/connection.js';
import { errorMessage } from '../common/errors.js';
import { isDirectory } from '../common/fs.js';
import { openInBrowser } from '../common/open-url.js';
import { clockTime, formatShortTime } from '../common/time.js';
import type { AppConnectionView } from '../engine/snapshot.js';
import type { DraftStep } from '../onboarding/draft.js';
import { projectAt, runtimePaths } from '../project/workspace.js';
import { checkForEngineUpdate } from '../project/self-update.js';
import { lookupService, type ControlClient } from '../service/control.js';
import { discoveryDirectory, readRegistry, verifyEngine, type DiscoveredEngine, type EngineSummary } from '../service/discovery.js';
import { applyGlobalAction, summarizeOutcomes, type GlobalAction, type GlobalTarget, type ProjectActionOutcome } from '../service/global-controls.js';
import { readHostProjects } from '../service/host-projects.js';
import { knownProjectsDirectory, registerKnownProject, type KnownProject } from '../service/known-projects.js';
import { stringWidth, truncate, wrap } from './ansi.js';
import { singleLineVisual } from './badges.js';
import { fitLegend } from './dashboard-home.js';
import { KeyboardSession, type KeyEvent } from './keys.js';
import { renderPanel } from './panels.js';
import { pointerLegend, PointerTargets, type PointerTarget } from './pointer-targets.js';
import { FullScreen } from './screen.js';
import { symbols, type TerminalProfile } from './terminal.js';
import { sanitizeTitleText, TitleAnimation } from './terminal-title.js';

/**
 * How often the host-wide table refreshes.
 */
const REFRESH_MS = 2000;

/**
 * Widest table rendering.
 */
const MAX_WIDTH = 160;

/**
 * Widest project name in a row (the full path follows on its own line).
 */
const MAX_NAME_WIDTH = 28;

/**
 * At most this many projects are started/stopped at once by a bulk action (each is independent).
 */
const BULK_CONCURRENCY = 4;

/**
 * Verified identity of a project's live (or unverifiable) owner.
 *
 * @private global dashboard
 */
export type EngineIdentity = Required<Pick<GlobalTarget, 'engine'>>['engine'] & { readonly engineVersion: string; readonly installation: string };

/**
 * One row of the global table: one canonical known project.
 *
 * @private global dashboard
 */
export type GlobalRow = {
    /** Stable across publication and restarts: the onboarding engine ID when known, otherwise the canonical root. */
    readonly key: string;
    readonly projectRoot: string;
    readonly projectName: string;
    /** `live`: verified owner; `unreachable`: an owner is recorded but cannot be verified; `stopped`: verified absence; `missing`: the directory is gone. */
    readonly status: 'initializing' | 'live' | 'unreachable' | 'stopped' | 'missing';
    /** The saved setup step, independent of whether the initializer is currently running. */
    readonly setupStep?: DraftStep;
    readonly engine?: EngineIdentity;
    readonly state?: string;
    readonly work?: string;
    /** The project's registered browser address, including its engine ID. */
    readonly appUrl?: string;
    readonly intent?: string;
    readonly waitingChats?: number;
    /** Existing engine attention signal for graphical status indicators. */
    readonly needsAttention?: boolean;
    /** The verified live engine currently holds keep-awake protection (reported by the engine; never acquired here). */
    readonly keepAwake?: boolean;
    readonly reason?: string;
    readonly observedAt: string;
    readonly client?: ControlClient;
    /** Durable registration, with the historical last run. */
    readonly known?: KnownProject;
};

/**
 * Observation of the whole host: one row per known project, or why discovery failed.
 *
 * @private global dashboard
 */
export type HostObservation = { readonly rows: readonly GlobalRow[]; readonly problem?: string; readonly observedAt: string };

/**
 * Identity of an owner from its discovery entry or process record.
 */
function identityOf(owner: EngineIdentity): EngineIdentity {
    return { instanceId: owner.instanceId, pid: owner.pid, supervisorPid: owner.supervisorPid, startedAt: owner.startedAt, controlAddress: owner.controlAddress, mode: owner.mode, engineVersion: owner.engineVersion, installation: owner.installation };
}

/**
 * Observes every known project of this OS user together with the verified live engines (also those launched by other
 * clients, installations and versions, which become known projects). Stopped projects stay as `stopped` rows; nothing
 * is started, killed, unlocked or scanned beyond the registries and the projects' own records.
 *
 * @private global dashboard
 */
export async function observeHost(env: NodeJS.ProcessEnv = process.env): Promise<HostObservation> {
    const [registry, projects] = await Promise.all([readRegistry(env), readHostProjects(env)]);
    const observedAt = new Date().toISOString();
    const verified = await Promise.all(registry.entries.map((entry) => verifyEngine(entry, env).catch((error: unknown): DiscoveredEngine => ({ status: 'unreachable', entry, reason: errorMessage(error) }))));
    // One row per canonical project: a verified live owner wins over an unverifiable registration.
    const owners = new Map<string, Exclude<DiscoveredEngine, { status: 'ended' }>>();
    for (const engine of verified) {
        if (engine.status === 'ended') continue;
        const current = owners.get(engine.entry.projectRoot);
        if (!current || (current.status !== 'live' && engine.status === 'live')) owners.set(engine.entry.projectRoot, engine);
    }
    const knownByRoot = new Map(projects.known.map((entry) => [entry.projectRoot, entry]));
    for (const [root, engine] of owners) {
        if (engine.status !== 'live' || knownByRoot.has(root)) continue;
        // An engine started by another client or installation is a known project of this host from now on.
        const { entry } = engine;
        const adopted = await registerKnownProject(projectAt(root), { lastRun: { instanceId: entry.instanceId, pid: entry.pid, mode: entry.mode, engineVersion: entry.engineVersion, installation: entry.installation, startedAt: entry.startedAt } }, env).catch(() => undefined);
        if (adopted) knownByRoot.set(root, adopted);
    }
    const roots = [...new Set([...knownByRoot.keys(), ...owners.keys()])];
    const rows = await Promise.all(
        roots.map(async (root): Promise<GlobalRow> => {
            const knownEntry = knownByRoot.get(root);
            const engine = owners.get(root);
            const base = { key: projects.publishedIds.get(root) ?? root, projectRoot: root, projectName: engine?.entry.projectName ?? knownEntry?.projectName ?? basename(root), known: knownEntry, observedAt };
            const live = async (owner: EngineIdentity, client: ControlClient, summary: EngineSummary): Promise<GlobalRow> => {
                // Older engines may not expose App status. The address lookup must not change the observed engine state.
                const app = await client.request<AppConnectionView | undefined>('app-status', {}, 1000).catch(() => undefined);
                return {
                    ...base,
                    status: 'live',
                    engine: identityOf(owner),
                    client,
                    state: summary.state,
                    work: summary.work,
                    appUrl: app?.url,
                    intent: summary.intent,
                    waitingChats: summary.waitingChats,
                    needsAttention: summary.needsAttention,
                    ...(summary.keepAwake ? { keepAwake: true } : {}),
                    observedAt: summary.observedAt,
                };
            };
            if (engine?.status === 'live') return await live(engine.entry, engine.client, engine.summary);
            if (engine?.status === 'unreachable') return { ...base, status: 'unreachable', engine: identityOf(engine.entry), reason: engine.reason };
            if (!(await isDirectory(root))) return { ...base, status: 'missing', reason: 'The project directory no longer exists.' };
            // Without a discovery entry the project's own record decides (an engine whose registration failed).
            const project = projectAt(root);
            const lookup = await lookupService(project).catch(() => undefined);
            if (lookup?.state === 'running') {
                const summary = await lookup.client.request<EngineSummary>('summary', {}, 5000).catch(() => undefined);
                if (summary) return await live(lookup.record, lookup.client, summary);
                return { ...base, status: 'unreachable', engine: identityOf(lookup.record), reason: 'The engine does not report its state.' };
            }
            if (lookup?.state === 'unreachable') return { ...base, status: 'unreachable', engine: identityOf(lookup.record), reason: lookup.reason };
            // Read only this project's App directory. A process-wide PTBK_DATA_DIR cannot identify a stopped row.
            const app = await storedAppView(project.runtime.app, env);
            return { ...base, status: 'stopped', appUrl: app.url };
        }),
    );
    const initializing = await Promise.all(projects.initializing.map(async (setup): Promise<GlobalRow> => {
        const app = await storedAppView(runtimePaths(setup.stagingRoot).app, env);
        return {
            key: setup.engineId,
            projectRoot: setup.stagingRoot,
            projectName: sanitizeTitleText(setup.projectName, 80),
            status: 'initializing',
            setupStep: setup.step,
            appUrl: app.engineId === setup.engineId ? app.url : undefined,
            observedAt,
        };
    }));
    rows.push(...initializing);
    rows.sort((a, b) => a.projectName.localeCompare(b.projectName) || a.projectRoot.localeCompare(b.projectRoot));
    return { rows, problem: [registry.problem, projects.problem].filter(Boolean).join(' ') || undefined, observedAt };
}

/**
 * Historical description of a project's last run (never presented as live).
 *
 * @private global dashboard
 */
export function lastRunText(known: KnownProject | undefined): string | undefined {
    const run = known?.lastRun;
    if (!run) return undefined;
    const ended = run.endedAt ? `ended ${formatShortTime(Date.parse(run.endedAt))}${run.outcome && run.outcome !== 'ended' ? ` (${run.outcome})` : ''}` : 'ended without cleanup';
    return `last run (historical): ptbk ${run.engineVersion} ${run.mode}, ${ended}`;
}

/**
 * Plain line describing one row.
 *
 * @private global dashboard
 */
export function plainRow(row: GlobalRow): string {
    const app = row.appUrl ? ` · App: ${row.appUrl}` : '';
    if (row.status === 'initializing') return `${row.projectName} [initializing] · ${row.setupStep} · ptbk onboarding --id ${row.key}${app}`;
    if (row.status === 'live' && row.engine) {
        return `${row.projectName} [${row.state}${row.intent ? ` (${row.intent})` : ''}] ptbk ${row.engine.engineVersion} · ${row.engine.mode} · PID ${row.engine.pid} · ${row.projectRoot}${app}${row.keepAwake ? ' · keeps this computer awake' : ''}${row.work ? ` · ${row.work}` : ''}`;
    }
    if (row.status === 'unreachable') return `${row.projectName} [unknown] PID ${row.engine?.pid ?? '?'} · ${row.projectRoot}${row.reason ? ` · ${row.reason}` : ''}`;
    const history = lastRunText(row.known);
    return `${row.projectName} [${row.status}] · ${row.projectRoot}${app}${row.reason ? ` · ${row.reason}` : ''}${history ? ` · ${history}` : ''}`;
}

/**
 * Live engines of an observation.
 */
function activeCount(observation: HostObservation): number {
    return observation.rows.filter((row) => row.status === 'live' || row.status === 'unreachable').length;
}

/**
 * The comparable state of a row (changes are reported as events).
 */
function rowState(row: GlobalRow): string {
    return `${row.status}|${row.setupStep ?? ''}|${row.projectName}|${row.state ?? ''}|${row.intent ?? ''}|${row.engine?.instanceId ?? ''}|${row.keepAwake ? 'awake' : ''}|${row.appUrl ?? ''}`;
}

/**
 * Plain events between two observations: new, changed (including engines that ended and became stopped) and
 * forgotten projects.
 *
 * @private global dashboard
 */
export function plainHostDifference(previous: HostObservation | undefined, next: HostObservation, env: NodeJS.ProcessEnv = process.env): string[] {
    const lines: string[] = [];
    if (!previous) {
        const initializing = next.rows.filter((row) => row.status === 'initializing').length;
        const active = activeCount(next);
        lines.push(`Watching the Promptbook projects of this OS user: ${next.rows.length} known, ${active} active ${initializing ? 'agenda ' : ''}engine${active === 1 ? '' : 's'}${initializing ? `, ${initializing} initializing` : ''} (registries ${knownProjectsDirectory(env)} and ${discoveryDirectory(env)}).`);
        if (next.problem) lines.push(`DISCOVERY PROBLEM: ${next.problem}`);
        for (const row of next.rows) lines.push(`  ${plainRow(row)}`);
        if (!next.rows.length) lines.push('  No known projects yet; still watching (`ptbk init` or `ptbk start` registers one).');
        return lines;
    }
    const before = new Map(previous.rows.map((row) => [row.key, row]));
    const after = new Set(next.rows.map((row) => row.key));
    for (const row of next.rows) {
        const old = before.get(row.key);
        if (!old) lines.push(`+ ${plainRow(row)}`);
        else if (rowState(old) !== rowState(row)) lines.push(`~ ${plainRow(row)}`);
    }
    for (const row of previous.rows) if (!after.has(row.key)) lines.push(`- ${row.projectName} [forgotten] · ${row.projectRoot}`);
    if (next.problem && next.problem !== previous.problem) lines.push(`DISCOVERY PROBLEM: ${next.problem}`);
    return lines;
}

/**
 * Whether an action applies to a row (bulk actions skip the others; individual ones explain why).
 *
 * @private global dashboard
 */
export function actionApplies(action: GlobalAction, row: GlobalRow): boolean {
    switch (action) {
        case 'start':
        case 'start-paused':
            return row.status === 'stopped';
        case 'force-stop':
            return row.status === 'live' || row.status === 'unreachable';
        case 'remove':
            return row.status === 'stopped' || row.status === 'missing';
        default:
            return row.status === 'live';
    }
}

/**
 * Why an individual action does not apply to a row.
 */
function notApplicable(action: GlobalAction, row: GlobalRow): string {
    if (row.status === 'initializing') return `${row.projectName} is initializing. Continue setup with ptbk onboarding --id ${row.key}.`;
    const state = row.status === 'live' ? (row.state ?? 'running') : row.status === 'unreachable' ? 'not verifiable' : row.status;
    if (action === 'start' || action === 'start-paused') return `${row.projectName} is ${state}; ${action === 'start' ? 'Start' : 'Start paused'} only starts a stopped project (it never resumes, pauses or replaces an engine).`;
    if (action === 'remove') return `${row.projectName} is ${state}; only a stopped project can be removed. Stop it first (X, or F to force).`;
    if (action === 'force-stop') return `${row.projectName} has no engine to force-stop.`;
    return `${row.projectName} has no running engine; ${action === 'resume' ? 'Resume never starts a project (S starts it).' : 'nothing was changed.'}`;
}

/**
 * Labels of actions.
 */
const ACTION_LABELS: Readonly<Record<GlobalAction, string>> = { start: 'Start', 'start-paused': 'Start paused', stop: 'Stop', 'force-stop': 'Force stop', pause: 'Pause', resume: 'Resume', remove: 'Remove' };

/**
 * Labels of bulk actions.
 */
const BULK_LABELS: Readonly<Record<GlobalAction, string>> = { start: 'Start all', 'start-paused': 'Start all paused', stop: 'Stop all', 'force-stop': 'Force stop all', pause: 'Pause all', resume: 'Resume all', remove: 'Remove all stopped' };

/**
 * Keys of the actions (case-insensitive, except Shift+S for Start paused; with A first they apply to every applicable
 * project).
 */
const ACTION_KEYS: Readonly<Record<string, GlobalAction>> = { s: 'start', x: 'stop', f: 'force-stop', p: 'pause', r: 'resume', d: 'remove' };

/**
 * The action of a typed key: Shift+S starts paused, other keys ignore case.
 */
function actionOfKey(text: string): GlobalAction | undefined {
    return text === 'S' ? 'start-paused' : ACTION_KEYS[text.toLowerCase()];
}

/**
 * Actions confirmed before they run (individually and in bulk), and bulk-only confirmations.
 */
const CONFIRMED = new Set<GlobalAction>(['force-stop', 'remove']);
const CONFIRMED_BULK = new Set<GlobalAction>(['force-stop', 'remove', 'stop']);

/**
 * Shortens a long path from the left, so the distinguishing project folder stays visible.
 *
 * @private global dashboard
 */
export function shortenPath(path: string, width: number): string {
    if (stringWidth(path) <= width) return path;
    let tail = path;
    while (tail && stringWidth(tail) > width - 1) tail = tail.slice(1);
    return `…${tail}`;
}

/**
 * Runs tasks with bounded concurrency, keeping their order.
 */
async function mapBounded<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array<R>(items.length);
    let next = 0;
    await Promise.all(
        Array.from({ length: Math.min(limit, items.length) }, async () => {
            while (next < items.length) {
                const index = next++;
                results[index] = await run(items[index]!);
            }
        }),
    );
    return results;
}

/**
 * Runs `ptbk dashboard --global`: a continuously refreshed, keyboard-navigable table of every known project of this OS
 * user, including stopped ones, across installations and versions, from any directory. It stays open with zero
 * projects, attaches to a live project's ordinary dashboard without `cd`, a new worker or a lock and returns to the
 * table, and offers individual and bulk Start/Stop/Force stop/Pause/Resume and stopped-entry removal through the shared
 * operations (never a viewer per project). `N` (also in the empty state) runs the caller's New project, the shared
 * initializer, outside this screen and returns to the table with the created project selected. Leaving closes only
 * this viewer.
 *
 * @private global dashboard
 */
export async function runGlobalDashboard(
    terminal: TerminalProfile,
    attach: (row: GlobalRow) => Promise<string | undefined>,
    env: NodeJS.ProcessEnv = process.env,
    options: {
        readonly create?: () => Promise<{ readonly message: string; readonly projectRoot?: string }>;
        readonly onboarding?: (engineId?: string) => Promise<{ readonly message: string; readonly projectRoot?: string }>;
    } = {},
): Promise<void> {
    if (!terminal.pretty || !terminal.interactive) {
        await runPlainGlobalDashboard(terminal, env);
        return;
    }
    const screen = new FullScreen();
    const pointer = new PointerTargets();
    const marks = symbols(terminal.unicode);
    const { style } = terminal;
    let observation: HostObservation = { rows: [], observedAt: new Date().toISOString() };
    let observed = false;
    let selected: string | undefined;
    /** The first project is preselected once; after that the selection only changes by the user. */
    let autoSelect = true;
    let feedback = '';
    /** Read-only client discovery also works before there are any project engines. */
    let updateNotice = '';
    let nextUpdateCheck = 0;
    let checkingUpdate = false;
    /** `bulk`: the next action key applies to every applicable project; `confirm`: Y runs the pending action. */
    let modal: { readonly kind: 'bulk' } | { readonly kind: 'confirm'; readonly prompt: string; readonly run: () => void } | undefined;
    /** A project-scoped shortcut must not affect a different project after a live refresh. */
    const viewIdentity = (): object | string => modal ?? `projects:${selected ?? ''}`;
    /** Latest per-project outcome, shown under its row. */
    const outcomes = new Map<string, ProjectActionOutcome>();
    /** Projects with an action in progress (no second action is started for them meanwhile). */
    const busy = new Set<string>();
    let attached = false;
    let closed = false;
    let wake: (() => void) | undefined;
    let finish: (() => void) | undefined;
    const done = new Promise<void>((resolve) => {
        finish = resolve;
    });
    const user = (() => {
        try {
            return userInfo().username;
        } catch {
            return 'this user';
        }
    })();

    const visible = (): readonly GlobalRow[] => observation.rows;

    const rowLines = (row: GlobalRow, width: number): string[] => {
        const focused = row.key === selected;
        const appLines = row.appUrl ? wrap(`App: ${row.appUrl}`, width - 8).map((line) => style.muted(`    ${line}`)) : [];
        if (row.status === 'initializing') {
            return [
                `${focused ? style.accent(marks.pointer) : ' '} ${style.bold(truncate(row.projectName, MAX_NAME_WIDTH))}  ${style.warning('initializing')}  ${style.muted(row.setupStep ?? '')}`,
                style.muted(`    ptbk onboarding --id ${row.key}`),
                ...appLines,
            ];
        }
        const live = row.status === 'live';
        const stateText = busy.has(row.key) ? `${live ? row.state : row.status} ${marks.ellipsis}` : live ? `${row.state ?? '?'}${row.intent ? ` → ${row.intent}` : ''}` : row.status === 'unreachable' ? 'unknown' : row.status;
        const tone = !live ? (row.status === 'stopped' ? style.muted : style.error) : row.state === 'running' ? style.success : row.state === 'stopping' ? style.error : style.warning;
        const details = live && row.engine ? style.muted(`${row.engine.mode} · PID ${row.engine.pid} · ptbk ${row.engine.engineVersion}`) : row.status === 'unreachable' && row.engine ? style.muted(`PID ${row.engine.pid} · ptbk ${row.engine.engineVersion}`) : style.muted(lastRunText(row.known) ?? 'never started on this host');
        const lines = [`${focused ? style.accent(marks.pointer) : ' '} ${style.bold(truncate(row.projectName, MAX_NAME_WIDTH))}  ${tone(stateText)}  ${details}${row.waitingChats ? style.warning(`  ${marks.warn} ${row.waitingChats} waiting for you`) : ''}${live && row.keepAwake ? style.accent('  keeps this computer awake') : ''}`, style.muted(`    ${shortenPath(row.projectRoot, width - 8)}`)];
        lines.push(...appLines);
        const detail = live ? row.work : row.reason;
        if (detail) lines.push(`    ${truncate(detail, width - 8)}`);
        const result = outcomes.get(row.key);
        if (result) lines.push(`    ${(result.status === 'failed' || result.status === 'unconfirmed' ? style.error : result.status === 'completed' ? style.success : style.warning)(truncate(`${ACTION_LABELS[result.action]} ${result.status.replace('-', ' ')}: ${result.message}`, width - 8))}`);
        return lines;
    };

    const draw = (): void => {
        if (closed || attached) return;
        const width = Math.min(terminal.columns(), MAX_WIDTH);
        const height = Math.max(8, terminal.rows());
        const rows = visible();
        const active = activeCount(observation);
        const initializing = rows.filter((row) => row.status === 'initializing').length;
        const lines: string[] = [];
        const awake = rows.filter((row) => row.status === 'live' && row.keepAwake).length;
        const known = `${style.bold(String(rows.length))} known project${rows.length === 1 ? '' : 's'} · ${style.bold(String(active))} active ${initializing ? 'agenda ' : ''}engine${active === 1 ? '' : 's'}${initializing ? ` · ${initializing} initializing` : ''}${awake ? ` · ${style.bold(String(awake))} keep${awake === 1 ? 's' : ''} this computer awake` : ''}`;
        lines.push(
            ...renderPanel({
                title: `${marks.bullet} Promptbook ${marks.dot} ptbk ${marks.dot} all projects on this computer`,
                titleRight: `updated ${formatShortTime(Date.parse(observation.observedAt))}`,
                lines: [known, style.muted(`Projects of ${user} only (other OS users are not visible) · registry ${knownProjectsDirectory(env)}`), ...(updateNotice ? [style.accent(updateNotice)] : [])],
                width,
                tone: 'accent',
                unicode: terminal.unicode,
                style,
            }),
        );
        if (observation.problem) lines.push(...renderPanel({ title: 'Discovery problem', lines: [style.error(observation.problem), style.muted('The list below may be incomplete; this is not an empty system.')], width, tone: 'error', unicode: terminal.unicode, style }));
        const table: string[] = [];
        const rowKeys = new Map<number, string>();
        let anchor = 0;
        if (!observed) table.push(style.muted('Looking for projects…'));
        else if (!rows.length) table.push(style.muted(`No known projects yet.${options.create ? ' N creates a new project.' : ''} Still watching — a project initialized or started later (ptbk init, ptbk start) appears here.`));
        else if (!active && !initializing) table.push(style.muted('No active engines. Stopped projects stay listed; S starts the selected one.'));
        for (const row of rows) {
            if (row.key === selected) anchor = table.length;
            const block = rowLines(row, width);
            if (terminal.pointer) for (let offset = 0; offset < block.length; offset++) rowKeys.set(table.length + offset, row.key);
            table.push(...block);
        }
        // A bounded table: the window follows the selected project (the panel borders, legend and feedback line stay).
        const room = Math.max(3, height - lines.length - 4);
        let start = 0;
        if (table.length > room) {
            start = Math.max(0, Math.min(anchor - 1, table.length - room));
            const above = start;
            const window = table.slice(start, start + room);
            const below = table.length - start - window.length;
            if (above) {
                window[0] = style.muted(`  ↑ ${above} more line${above === 1 ? '' : 's'}`);
                rowKeys.delete(start);
            }
            if (below) {
                window[window.length - 1] = style.muted(`  ↓ ${below} more line${below === 1 ? '' : 's'}`);
                rowKeys.delete(start + window.length - 1);
            }
            table.length = 0;
            table.push(...window);
        }
        const targets: PointerTarget[] = [];
        const tableRow = lines.length + 1;
        if (!modal) for (let offset = 0; offset < table.length; offset++) {
            const key = rowKeys.get(start + offset);
            if (key !== undefined) targets.push({
                row: tableRow + offset, column: 1, width: width - 2, height: 1, id: `project:${key}`,
                activate: () => {
                    if (!visible().some((row) => row.key === key)) return;
                    selected = key;
                    autoSelect = false;
                    void open();
                },
            });
        }
        lines.push(...renderPanel({ title: 'Projects', titleRight: 'Enter opens a project or resumes setup', lines: table, width, unicode: terminal.unicode, style }));
        if (modal?.kind === 'confirm') lines.push(style.warning(` ${truncate(modal.prompt, width - 2)}`));
        const legend =
            modal?.kind === 'bulk'
                ? fitLegend(['Esc cancel', 'All projects', 'S start stopped', 'Shift+S start stopped paused', 'X stop', 'F force stop', 'P pause', 'R resume', 'D remove stopped'], width)
                : modal?.kind === 'confirm'
                  ? ' Esc cancel · Y confirm'
                  : fitLegend(['↑↓ select', 'Enter attach', 'Q close', ...(rows.some((row) => row.key === selected && row.appUrl) ? ['O open App'] : []), ...(options.create ? ['N new project'] : []), ...(options.onboarding ? ['I pair or resume setup'] : []), 'S start', 'Shift+S start paused', 'X stop', 'F force stop', 'P pause', 'R resume', 'D remove', 'A all projects…'], width);
        const painted = terminal.pointer ? pointerLegend(legend, { row: lines.length, column: 0, width }, style, targets, onKey) : legend;
        lines.push((modal ? style.accent : style.muted)(painted));
        if (feedback && !modal) lines.push(` ${style.accent(marks.arrow)} ${truncate(feedback, width - 4)}`);
        const view = viewIdentity();
        screen.draw(lines, undefined, undefined, terminal.pointer ? () => {
            if (!attached && !closed && viewIdentity() === view) pointer.show(view, targets.filter(({ row }) => row < height));
        } : undefined);
    };

    const refreshSoon = (): void => wake?.();

    const run = (label: string, action: GlobalAction, targets: readonly GlobalRow[]): void => {
        const ready = targets.filter((row) => !busy.has(row.key));
        if (!ready.length) {
            feedback = `${label}: ${targets.length ? 'already in progress' : 'no applicable projects'}.`;
            draw();
            return;
        }
        for (const row of ready) busy.add(row.key);
        feedback = `${label}: ${ready.length} project${ready.length === 1 ? '' : 's'}${marks.ellipsis}`;
        draw();
        void (async () => {
            const results = await mapBounded(ready, BULK_CONCURRENCY, async (row) => {
                const result = await applyGlobalAction(action, { projectRoot: row.projectRoot, projectName: row.projectName, known: row.known, engine: row.engine, client: row.client }, env);
                busy.delete(row.key);
                outcomes.set(row.key, result);
                draw();
                return result;
            });
            // A removed selected project hands the selection to its neighbour (no other row is ever picked silently).
            const removed = new Set(ready.filter((_, index) => results[index]?.action === 'remove' && results[index]?.status === 'completed').map((row) => row.key));
            if (selected && removed.has(selected)) {
                const rows = visible();
                const index = rows.findIndex((row) => row.key === selected);
                selected = [...rows.slice(index + 1), ...rows.slice(0, index).reverse()].find((row) => !removed.has(row.key))?.key;
                observation = { ...observation, rows: rows.filter((row) => !removed.has(row.key)) };
            }
            feedback = ready.length === 1 ? `${results[0]!.projectName}: ${ACTION_LABELS[action]} ${results[0]!.status.replace('-', ' ')}. ${results[0]!.message}` : summarizeOutcomes(label, results);
            refreshSoon();
            draw();
        })();
    };

    const individual = (action: GlobalAction): void => {
        const row = visible().find((candidate) => candidate.key === selected);
        if (!row) {
            feedback = 'Select a project first.';
            draw();
            return;
        }
        if (!actionApplies(action, row)) {
            feedback = notApplicable(action, row);
            draw();
            return;
        }
        const go = (): void => run(`${ACTION_LABELS[action]} ${row.projectName}`, action, [row]);
        if (CONFIRMED.has(action)) {
            modal = {
                kind: 'confirm',
                prompt: action === 'force-stop' ? `Force-stop ${row.projectName} now? Owned work is interrupted (recoverable).` : `Remove ${row.projectName} from this host's list? Its files stay untouched.`,
                run: go,
            };
            draw();
            return;
        }
        go();
    };

    const bulk = (action: GlobalAction): void => {
        const targets = visible().filter((row) => actionApplies(action, row));
        const go = (): void => run(BULK_LABELS[action], action, targets);
        if (targets.length && CONFIRMED_BULK.has(action)) {
            modal = { kind: 'confirm', prompt: `${BULK_LABELS[action]}: ${targets.length} project${targets.length === 1 ? '' : 's'} (${targets.map((row) => row.projectName).join(', ')})?`, run: go };
            draw();
            return;
        }
        go();
    };

    const move = (delta: number): void => {
        const rows = visible();
        autoSelect = false;
        if (!rows.length) return;
        const index = Math.max(0, rows.findIndex((row) => row.key === selected));
        selected = rows[(index + delta + rows.length) % rows.length]!.key;
        draw();
    };

    const close = (): void => {
        closed = true;
        pointer.clear();
        title.stop();
        keyboard.stop();
        screen.leave();
        process.stdout.off('resize', onResize);
        wake?.();
        finish?.();
    };

    const open = async (): Promise<void> => {
        const row = visible().find((candidate) => candidate.key === selected);
        if (!row) {
            feedback = 'Select a project first.';
            draw();
            return;
        }
        const onboarding = options.onboarding;
        if (row.status === 'initializing' && onboarding) return await create(() => onboarding(row.key));
        if (row.status !== 'live') {
            // Inspecting or selecting a stopped project never starts it.
            feedback = row.status === 'stopped' ? `${row.projectName} is stopped; S starts it explicitly (Shift+S starts it paused).` : `${row.projectName} cannot be opened: ${row.reason ?? row.status}.`;
            draw();
            return;
        }
        attached = true;
        pointer.clear();
        // The attached project dashboard shows its own ptbk title meanwhile.
        title.stop();
        keyboard.stop();
        screen.leave();
        let outcome: string | undefined;
        try {
            outcome = await attach(row);
        } catch (error) {
            outcome = `Could not attach: ${errorMessage(error)}`;
        }
        attached = false;
        if (closed) return;
        // An engine of another version renders its own view (and title) in a child process.
        terminal.title.invalidate();
        title.start();
        feedback = outcome ?? `Back from ${row.projectName}; its engine was left as it was.`;
        screen.enter();
        screen.invalidate();
        keyboard.start();
        refreshSoon();
        draw();
    };

    /**
     * New project through the caller's shared initializer, in the ordinary terminal (like attaching), then back here.
     */
    const create = async (action: NonNullable<typeof options.create>): Promise<void> => {
        attached = true;
        pointer.clear();
        title.stop();
        keyboard.stop();
        screen.leave();
        let outcome: { readonly message: string; readonly projectRoot?: string };
        try {
            outcome = await action();
        } catch (error) {
            outcome = { message: `New project failed: ${errorMessage(error)}` };
        }
        attached = false;
        if (closed) return;
        terminal.title.invalidate();
        title.start();
        feedback = outcome.message;
        if (outcome.projectRoot) {
            selected = outcome.projectRoot;
            autoSelect = false;
        }
        screen.enter();
        screen.invalidate();
        keyboard.start();
        refreshSoon();
        draw();
    };

    const onKey = (event: KeyEvent): void => {
        if (attached) return;
        if (event.type === 'pointer') {
            if (event.action === 'press' || event.action === 'release') {
                pointer.click(event, viewIdentity());
            } else if (!modal) {
                pointer.cancel();
                const rows = visible();
                const delta = event.action === 'wheel-up' ? -1 : 1;
                const index = rows.findIndex((row) => row.key === selected);
                const next = rows[Math.max(0, Math.min(index + delta, rows.length - 1))]?.key;
                if (next !== undefined && next !== selected) {
                    selected = next;
                    autoSelect = false;
                    draw();
                }
            }
            return;
        }
        pointer.cancel();
        if (event.type === 'key' && event.name === 'c' && event.ctrl) {
            close();
            return;
        }
        if (modal?.kind === 'confirm') {
            const confirmed = event.type === 'text' && event.text.toLowerCase() === 'y';
            const pending = modal;
            modal = undefined;
            if (confirmed) pending.run();
            else {
                feedback = 'Cancelled; nothing was changed.';
                draw();
            }
            return;
        }
        if (modal?.kind === 'bulk') {
            modal = undefined;
            const action = event.type === 'text' ? actionOfKey(event.text) : undefined;
            if (action) bulk(action);
            else {
                feedback = 'Cancelled; nothing was changed.';
                draw();
            }
            return;
        }
        if (event.type === 'key') {
            if (event.name === 'up') move(-1);
            else if (event.name === 'down') move(1);
            else if (event.name === 'enter') void open();
            else if (event.name === 'delete') individual('remove');
            else if (event.name === 'escape') close();
            return;
        }
        if (event.type !== 'text') return;
        const key = event.text.toLowerCase();
        const action = actionOfKey(event.text);
        if (key === 'q') close();
        else if (key === 'n' && options.create) void create(options.create);
        else if (key === 'i' && options.onboarding) void create(options.onboarding);
        else if (key === 'o') {
            const appUrl = visible().find((row) => row.key === selected)?.appUrl;
            if (appUrl) {
                void openInBrowser(appUrl, env).then((opened) => {
                    if (!opened) {
                        feedback = 'Could not open the App in this computer’s browser.';
                        draw();
                    }
                });
            }
        } else if (key === 'a') {
            modal = { kind: 'bulk' };
            draw();
        } else if (action) individual(action);
    };

    const keyboard = new KeyboardSession(onKey);
    const onResize = (): void => {
        pointer.clear();
        screen.invalidate();
        draw();
    };
    // `ptbk <animated default visual> Global`: it represents several engines, never one current agent.
    const title = new TitleAnimation(terminal.title, (frame) => ({ kind: 'dashboard', label: 'Global', visual: singleLineVisual(undefined, 'working', frame) }), terminal.reducedMotion);
    screen.enter();
    keyboard.trackPointer(terminal.pointer === true, { releases: true });
    keyboard.start();
    process.stdout.on('resize', onResize);
    title.start();
    draw();
    void (async () => {
        while (!closed) {
            if (!checkingUpdate && Date.now() >= nextUpdateCheck) {
                checkingUpdate = true;
                void checkForEngineUpdate(6000, env).then((check) => {
                    updateNotice = check.newer ? `ptbk ${check.current} → ${check.latest} available · project System → Engine updates` : check.unknownReason ? 'Update availability unknown (registry unavailable).' : '';
                    nextUpdateCheck = Date.now() + (check.unknownReason ? 3_600_000 : 6 * 3_600_000);
                }).catch(() => { nextUpdateCheck = Date.now() + 3_600_000; }).finally(() => { checkingUpdate = false; draw(); });
            }
            try {
                observation = await observeHost(env);
                observed = true;
                const keys = new Set(observation.rows.map((row) => row.key));
                // New-project workflows return a canonical path; a paired project keeps its original engine ID as key.
                if (selected && !keys.has(selected)) selected = observation.rows.find((row) => row.projectRoot === selected)?.key ?? selected;
                // The selected project stays selected through exits and starts; a forgotten one is never replaced silently.
                if (selected && !keys.has(selected)) {
                    selected = undefined;
                    autoSelect = false;
                    feedback = 'The selected project is no longer listed; choose another with ↑↓.';
                } else if (!selected && autoSelect && observation.rows[0]) {
                    selected = observation.rows[0].key;
                    autoSelect = false;
                }
                for (const key of outcomes.keys()) if (!keys.has(key)) outcomes.delete(key);
            } catch (error) {
                observation = { ...observation, problem: errorMessage(error), observedAt: new Date().toISOString() };
            }
            draw();
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, REFRESH_MS);
                wake = () => {
                    clearTimeout(timer);
                    resolve();
                };
            });
            wake = undefined;
        }
    })();
    await done;
    process.stdout.write(`${style.muted(`Closed Projects on This Computer at ${clockTime()}; every engine was left as it was.`)}\n`);
}

/**
 * Continuous plain observation of the host (raw/noninteractive): readable events, no prompts or cursor control.
 */
async function runPlainGlobalDashboard(terminal: TerminalProfile, env: NodeJS.ProcessEnv): Promise<void> {
    let stop = false;
    const onSignal = (): void => {
        stop = true;
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    let previous: HostObservation | undefined;
    try {
        while (!stop) {
            const next = await observeHost(env);
            for (const line of plainHostDifference(previous, next, env)) terminal.write(`${clockTime()} ${line}\n`);
            previous = next;
            for (let waited = 0; waited < REFRESH_MS && !stop; waited += 200) await new Promise((resolve) => setTimeout(resolve, 200));
        }
    } finally {
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
    }
}
