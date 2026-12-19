import { resolve } from 'node:path';
import { setting, type EffectiveSettings } from '../project/config.js';
import { AgentCatalog } from '../project/agents.js';
import { inspectGit } from '../project/git.js';
import type { Project } from '../project/workspace.js';
import { evaluateQueue, type EvaluatedTask } from '../tasks/eligibility.js';
import { isRecurring, nameKey } from '../tasks/model.js';
import { readTaskQueue } from '../tasks/sources.js';
import { captureSnapshot } from './executor.js';
import { HarnessPool } from './harnesses.js';
import type { RouteResolution } from './routing.js';
import { QueueRouting } from './queue-routing.js';
import { StateStore, parkedReadiness } from './state.js';

/**
 * Read-only evaluation of a project's queue.
 *
 * @private queue preview
 */
export type QueuePreview = {
    readonly evaluated: readonly EvaluatedTask[];
    readonly routes: ReadonlyMap<string, RouteResolution>;
    readonly problems: readonly string[];
    readonly pool: HarnessPool;
};

/**
 * Evaluates readiness exactly like execution would, without writing anything (no IDs, no runtime files).
 *
 * @private queue preview
 */
export async function previewQueue(
    project: Project,
    options: { settings: EffectiveSettings; tasksDirectory?: string; env?: NodeJS.ProcessEnv },
): Promise<QueuePreview> {
    const { settings } = options;
    const env = options.env ?? process.env;
    const timeZone = setting<string>(settings, 'timezone');
    const tasksDirectory = options.tasksDirectory ?? resolve(project.root, setting<string>(settings, 'paths.tasks'));
    const catalog = await AgentCatalog.load(project.root, setting<string>(settings, 'paths.agents'), setting<string>(settings, 'paths.tasks'));
    const queue = await readTaskQueue({ root: project.root, tasksDirectory, explicit: Boolean(options.tasksDirectory), timeZone, index: catalog.index });
    const pool = new HarnessPool(project.root, settings, env);
    await pool.refresh(undefined, true);
    const state = new StateStore(project.runtime.state);
    const blockers = await state.readBlockers().catch(() => ({}));
    const activations = await state.readActivations().catch(() => ({}) as Record<string, number>);
    // Checkpointed tasks wait for the user's reply in their chat (or, from an older engine's task worktree, for a merge).
    const parked = await state.readParked().catch(() => []);
    const { awaitingUser, integrations, prerequisites } = parkedReadiness(parked);
    const active = await state.readActiveRecords().catch(() => []);
    const uncommitted = new Set<string>();
    const gitInfo = await inspectGit(project.root);
    if (gitInfo.state === 'repository' && setting<boolean>(settings, 'execution.isCommitEnabled')) {
        const dirty = await captureSnapshot({ project, repositoryRoot: gitInfo.root });
        for (const path of Object.keys(dirty)) uncommitted.add(resolve(project.root, path));
    }
    const routes = new Map<string, RouteResolution>();
    const routing = new QueueRouting({ catalog, pool, settings }, tasksDirectory, timeZone);
    const activeKeys = new Set(active.map((record) => record.taskKey || nameKey(record.taskTitle)));
    const assignmentFor = await routing.assignments(queue.tasks, new Set([...activeKeys, ...parked.map((record) => record.taskKey || nameKey(record.taskTitle))]), uncommitted);
    const now = Date.now();
    const evaluated = await evaluateQueue(queue.tasks, {
        now,
        timeZone,
        activeKeys,
        awaitingUser,
        prerequisites,
        recovery: new Map([...Object.entries(blockers).map(([ref, blocker]) => [ref, (blocker as { reason: string }).reason] as const), ...integrations]),
        uncommittedSources: uncommitted,
        activation: (task) => (isRecurring(task) ? (activations[task.key] ?? now) : now),
        route: async (task) => {
            if (routing.isObsoleteAssignment(task)) return { kind: 'routable' };
            const resolution = await routing.route(task);
            routes.set(task.ref, resolution);
            return resolution.kind === 'routable' ? { kind: 'routable' } : resolution;
        },
        assignmentFor,
        routingBlocks: new Map(Object.entries(await state.readRoutingBlocks().catch(() => ({})))),
    });
    return { evaluated, routes, problems: queue.problems, pool };
}
