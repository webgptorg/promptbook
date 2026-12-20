import { resolve } from 'node:path';
import { formatAgentReference, normalizeAgentName, referenceName } from '../book/references.js';
import { readTaskBook } from '../tasks/book-task.js';
import { hasBlockingDiagnostics, isRecurring, type Task } from '../tasks/model.js';
import { findTask } from '../tasks/sources.js';
import { originTarget, routerAgent, workKindOf } from './generated.js';
import { resolveRoute, type RouteResolution, type RoutingContext } from './routing.js';

/**
 * A read-only probe of the project's Router, using the same execution constraints as assignment work.
 * @private queue routing
 */
export type RouterProbe = { readonly kind: 'missing'; readonly reason: string } | { readonly kind: 'present'; readonly name: string; readonly route: RouteResolution };

/**
 * Resolve queue routes without depending on an unavailable Router to select a model for a known agent.
 * Cache the Router probe within this evaluation only, so subsequent evaluations see tool/Book changes.
 * No source writes, model calls, repairs or human questions happen in this projection.
 * @private queue routing
 */
export class QueueRouting {
    /** The probe is shared by all tasks in this evaluation. */
    private probing?: Promise<RouterProbe>;
    /** Targets that may route independently of an unstarted, unavailable assignment. */
    private readonly fallbackTargets = new Set<string>();
    /** Saved assignment tasks that must not touch the target of an ongoing run. */
    private readonly heldAssignments = new Map<string, string>();
    /** Unstarted assignments for closed targets; these need no model call. */
    private readonly obsoleteAssignments = new Set<string>();

    /** Create a fresh routing projection for one queue evaluation. */
    public constructor(private readonly context: RoutingContext, private readonly tasksDirectory: string, private readonly timeZone: string) {}

    /** Whether routing had to consult the Router probe during this evaluation. */
    public get probed(): boolean { return Boolean(this.probing); }

    /** Check whether the Router can perform assignment work without routing itself. */
    public probe(): Promise<RouterProbe> {
        return this.probing ??= this.inspectRouter();
    }

    /** A pending assignment can be superseded only if it never claimed work and is not explicitly held. */
    public static isSimpleAssignment(task: Task): boolean {
        return workKindOf(task) === 'assignment' && task.source.kind === 'book' && task.status === 'todo' && !task.shadowedBy && !hasBlockingDiagnostics(task)
            && Boolean(task.routing.agent && ['router', 'manager'].includes(normalizeAgentName(referenceName(task.routing.agent))))
            && !task.dependsOn.length && task.after === undefined && !isRecurring(task);
    }

    /** Closed targets require no further assignment. Recurring targets still require routing for future work. */
    public static targetClosed(target: Task): boolean {
        return ['cancelled', 'retired'].includes(target.status) || (target.status === 'done' && !isRecurring(target));
    }

    /** Build the assignment locks without allowing a dormant, broken prerequisite to block a safely routable target. */
    public async assignments(tasks: readonly Task[], protectedKeys: ReadonlySet<string>, uncommittedSources: ReadonlySet<string>): Promise<Map<string, string>> {
        const assignmentFor = new Map<string, string>();
        for (const task of tasks) {
            if (workKindOf(task) !== 'assignment' || ['done', 'failed', 'cancelled', 'retired'].includes(task.status)) continue;
            const reference = originTarget(task);
            const target = reference ? findTask(tasks, reference).task : undefined;
            if (!target) continue;
            const safe = QueueRouting.isSimpleAssignment(task) && !protectedKeys.has(task.key) && !uncommittedSources.has(task.source.path);
            if (!protectedKeys.has(task.key) && target.key === task.key) {
                this.heldAssignments.set(task.key, 'An assignment cannot target itself.');
                continue;
            }
            if (!protectedKeys.has(task.key) && uncommittedSources.has(target.source.path)) {
                this.heldAssignments.set(task.key, 'Assignment waits for the target source to be committed.');
                continue;
            }
            if (!protectedKeys.has(task.key) && protectedKeys.has(target.key)) {
                this.heldAssignments.set(task.key, 'Assignment waits for the target’s current run to finish.');
                continue;
            }
            if (safe && QueueRouting.targetClosed(target)) {
                this.obsoleteAssignments.add(task.key);
                continue;
            }
            if (safe && (await this.route(task)).kind !== 'routable' && (await resolveRoute(target, this.context, { allowDefaultAssignment: true })).kind === 'routable') {
                this.fallbackTargets.add(target.key);
                continue;
            }
            assignmentFor.set(target.key, task.title);
        }
        return assignmentFor;
    }

    /** Whether a dormant assignment is bypassed for the current evaluation only. */
    public allowsFallback(task: Task): boolean { return this.fallbackTargets.has(task.key); }

    /** Whether a closed target makes its untouched assignment unnecessary. */
    public isObsoleteAssignment(task: Task): boolean { return this.obsoleteAssignments.has(task.key); }

    /** Resolve a task normally, then fill missing execution dimensions only when needed for degraded operation. */
    public async route(task: Task): Promise<RouteResolution> {
        const held = this.heldAssignments.get(task.key);
        if (held) return { kind: 'blocked', reason: held };
        const route = await resolveRoute(task, this.context);
        if (route.kind !== 'needs-assignment') return route;
        if (this.allowsFallback(task)) return await resolveRoute(task, this.context, { allowDefaultAssignment: true });
        // A saved assignment task can never need an assignment for itself. Its named agent already has the job.
        if (workKindOf(task) === 'assignment') {
            const direct = await resolveRoute(task, this.context, { allowDefaultAssignment: true });
            return direct.kind === 'needs-assignment' ? { kind: 'blocked', reason: direct.reason } : direct;
        }
        const probe = await this.probe();
        let reason: string;
        if (probe.kind === 'missing') reason = probe.reason;
        else if (probe.route.kind === 'routable') return route;
        else reason = probe.route.reason;
        const fallback = await resolveRoute(task, this.context, { allowDefaultAssignment: true });
        if (fallback.kind === 'routable') return fallback;
        // Missing agent or a textual priority requires judgment. Do not invent either; explain why routing waits.
        return { kind: 'needs-assignment', reason: `${route.reason} Router is unavailable: ${reason}${fallback.kind === 'needs-assignment' ? '' : ` Compatible fallback unavailable: ${fallback.reason}`}` };
    }

    /** A partial Router MODEL may itself be completed with compatible defaults; no recursive assignment. */
    private async inspectRouter(): Promise<RouterProbe> {
        const router = await routerAgent(this.context.catalog);
        if (!router) return { kind: 'missing', reason: 'Router is missing.' };
        const task = readTaskBook({ source: `TASK Routing probe\nTASK AGENT ${formatAgentReference(router.name)}\n`, path: resolve(this.tasksDirectory, '.routing-probe.book'), relativePath: '.routing-probe.book', order: 0, timeZone: this.timeZone })!;
        const route = await resolveRoute(task, this.context, { allowDefaultAssignment: true });
        return { kind: 'present', name: router.name, route };
    }
}
