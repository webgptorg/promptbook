import { randomUUID } from 'node:crypto';
import { normalizeAgentName } from '../book/references.js';
import { PtbkError, errorMessage } from '../common/errors.js';
import type { ProjectBrowser } from './browser.js';
import type { BrowserFleet } from './fleet.js';
import type { TabControlSession, TabControlView, TabControls } from './tab-control.js';

/** Identity of actual task work to which a tab belongs. @private browser handoff */
export type BrowserHandoffWork = { readonly taskId: string; readonly task: string; readonly runId: string; readonly chatId?: string; readonly agent?: string };

/** A non-secret, opaque reference to one tab of a currently executing run. @private browser handoff */
export type BrowserHandoffCandidate = BrowserHandoffWork & {
    readonly tabId: string;
    readonly browser: string;
    readonly chat?: string;
    readonly title?: string;
    readonly origin?: string;
};

/** The control state is independent of the attachment of any one viewer. @private browser handoff */
export type BrowserHandoffState = 'offered' | 'taking' | 'controlled' | 'detached' | 'returned' | 'dismissed' | 'ended' | 'lost';

/** One logical offer or takeover, used by both the chat and the task. @private browser handoff */
export type BrowserHandoffView = BrowserHandoffCandidate & {
    readonly id: string;
    readonly state: BrowserHandoffState;
    readonly reason?: string;
    readonly problem?: string;
    readonly outcome?: string;
    readonly controlId?: string;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly requested: boolean;
    readonly waiting: boolean;
};

/** Exact identifiers are checked together; no URL can become an automation target. @private browser handoff */
export type TakeBrowserHandoff = {
    readonly id?: string;
    readonly tabId?: string;
    readonly task?: string;
    readonly taskId?: string;
    readonly browser?: string;
    readonly targetId?: string;
    readonly expectedRequestId?: string;
};

/** The controlling transport can attach only with this fresh session grant. @private browser handoff */
export type BrowserHandoffGrant = { readonly handoff: BrowserHandoffView; readonly session: TabControlSession; readonly grant: string };

/** Server-private exact tab, bound to the acquired browser instance. */
type Candidate = { readonly view: BrowserHandoffCandidate; readonly browser: ProjectBrowser; readonly targetId: string };

/** The live request may outlast its viewer, but cannot outlast a cancelled task. */
type Entry = {
    readonly id: string;
    readonly candidate: Candidate;
    readonly requested: boolean;
    readonly reason?: string;
    readonly createdAt: string;
    updatedAt: string;
    state: BrowserHandoffState;
    outcome?: string;
    wait: boolean;
    parked: boolean;
    opening?: Promise<void>;
    session?: TabControlSession;
    claimed: boolean;
    settling: boolean;
    parkWaiters: Set<() => void>;
};

/** Dependencies held by the agenda and the one host that owns these browser controls. */
type HandoffDependencies = {
    readonly run: (taskId: string) => BrowserHandoffWork | undefined;
    readonly interrupt: (work: BrowserHandoffWork) => boolean;
    readonly changed: () => void;
    readonly continueRun: () => void;
};

/** Bounded interactive wait for a harness to reach a safe point; this does not expire its handoff. */
const PARK_WAIT_MS = 15_000;
/** Only durable task checkpoints outlive a host; the recent live history is bounded. */
const RECENT_LIMIT = 128;

/** Filters by the task, chat, or both, ignoring only their ordinary Book-name case. */
type Filters = { readonly chat?: string; readonly task?: string };

/** Remove unsafe URL parts even for an authenticated follower. */
function originOf(url: string): string | undefined {
    if (!URL.canParse(url)) return undefined;
    const value = new URL(url);
    return value.protocol === 'https:' || value.protocol === 'http:' ? value.origin : undefined;
}

/** Matches either an exact task key or its visible name; clients never authorize by URL. */
function matches(view: BrowserHandoffCandidate, filters: Filters): boolean {
    const key = normalizeAgentName;
    return (!filters.task || key(filters.task) === key(view.task) || key(filters.task) === key(view.taskId)) &&
        (!filters.chat || (view.chatId !== undefined && key(filters.chat) === key(view.chatId)));
}

/** A terminal browser-control state that cannot receive input. */
function finished(state: BrowserHandoffState): boolean {
    return ['returned', 'dismissed', 'ended'].includes(state);
}

/**
 * Coordinates one task-scoped reservation and checkpoint under the engine's existing tab-control boundary.
 * Only explicit UI/owner operations claim a viewer; an agent offer cannot observe its user-controlled interval.
 * @private browser handoff
 */
export class BrowserHandoffs {
    private readonly tabsById = new Map<string, Candidate>();
    private readonly entries = new Map<string, Entry>();

    public constructor(private readonly fleet: BrowserFleet, private readonly controls: TabControls, private readonly deps: HandoffDependencies) {}

    /** Current projected state, without a raw target or a grant. */
    private view(entry: Entry): BrowserHandoffView {
        const session = entry.session?.view();
        return {
            ...entry.candidate.view, id: entry.id, state: entry.state, requested: entry.requested,
            waiting: entry.wait && !finished(entry.state), createdAt: entry.createdAt, updatedAt: entry.updatedAt,
            ...(entry.reason ? { reason: entry.reason } : {}), ...(session ? { controlId: session.id } : {}),
            ...(entry.outcome ? { outcome: entry.outcome } : {}), ...(session?.problem ? { problem: session.problem } : {}),
        };
    }

    /** Bounded history, with independently projected chat/task filters. */
    public list(filters: Filters = {}): BrowserHandoffView[] {
        return [...this.entries.values()].filter((entry) => matches(entry.candidate.view, filters)).map((entry) => this.view(entry));
    }

    /** One request, including its definite outcome while the engine is running. */
    public get(id: string): BrowserHandoffView | undefined {
        const entry = this.entries.get(id);
        return entry ? this.view(entry) : undefined;
    }

    /** Resolve local control IDs without letting legacy actions bypass the handoff receipt. */
    public forControl(controlId: string): BrowserHandoffView | undefined {
        const entry = [...this.entries.values()].find((candidate) => candidate.session?.id === controlId);
        return entry ? this.view(entry) : undefined;
    }

    /** The trusted local owner needs the existing viewer shape, including its toolbar URL. */
    public localControl(id: string): TabControlView | undefined {
        return this.entries.get(id)?.session?.view();
    }

    /** Construct or update the opaque identity while the same run and browser instance still own the target. */
    private register(work: BrowserHandoffWork, browser: ProjectBrowser, targetId: string, url?: string, title?: string): Candidate {
        const same = (candidate: Candidate) => candidate.view.runId === work.runId && candidate.browser === browser && candidate.targetId === targetId;
        const old = [...this.tabsById.values()].find(same) ?? [...this.entries.values()].map((entry) => entry.candidate).find(same);
        const origin = url ? originOf(url) : undefined;
        const candidate: Candidate = {
            browser, targetId,
            view: {
                ...work, tabId: old?.view.tabId ?? randomUUID(), browser: browser.name,
                ...(work.chatId ? { chat: work.chatId } : {}), ...(origin ? { origin } : {}), ...(title ? { title: title.slice(0, 200) } : {}),
            },
        };
        this.tabsById.set(candidate.view.tabId, candidate);
        return candidate;
    }

    /** Enumerate only in-scope, in-use task tabs. No connection is opened for an idle browser. */
    public async candidates(filters: Filters = {}): Promise<BrowserHandoffCandidate[]> {
        const result: BrowserHandoffCandidate[] = [];
        const seen = new Set<string>();
        for (const page of await this.fleet.workTabs()) {
            if (!page.task || page.reserved) continue;
            const work = this.deps.run(page.task);
            if (!work) continue;
            const candidate = this.register(work, page.browser, page.targetId, page.url, page.title);
            seen.add(candidate.view.tabId);
            if (matches(candidate.view, filters)) result.push(candidate.view);
        }
        // Once yielded it disappears from the browser owner's list, but still belongs to exactly that parked run.
        for (const entry of this.entries.values()) {
            const view = entry.candidate.view;
            if (seen.has(view.tabId) || (!entry.opening && (!entry.session || entry.session.over))) continue;
            seen.add(view.tabId);
            this.tabsById.set(view.tabId, entry.candidate);
            if (matches(view, filters)) result.push(view);
        }
        for (const [id, exact] of this.tabsById) {
            if (seen.has(id)) continue;
            const liveRun = this.deps.run(exact.view.taskId);
            const returned = [...this.entries.values()].some((entry) => entry.candidate.view.tabId === id && (entry.state === 'returned' || entry.state === 'ended'));
            // Returning ownership precedes scheduler admission. Preserve identity, not visibility, during that gap.
            if (returned && (!liveRun || liveRun.runId === exact.view.runId) && exact.browser.ownerOf(exact.targetId)?.scope === exact.view.taskId) continue;
            this.tabsById.delete(id);
        }
        return result;
    }

    /** Resolve an opaque reference only if its tab is live, or still reserved by this exact handoff. */
    public async candidate(tabId: string): Promise<BrowserHandoffCandidate | undefined> {
        return (await this.candidates()).find((view) => view.tabId === tabId);
    }

    /** Render a single bounded read-only observation, never during an owner reservation. */
    public async snapshot(tabId: string, allowed: (origin: string) => boolean): Promise<{ origin?: string; loader?: string; width?: number; height?: number; jpeg?: Buffer }> {
        const exact = this.tabsById.get(tabId);
        if (!exact || !this.canObserve(exact)) return {};
        const frame = await exact.browser.watchFrame(exact.targetId, exact.view.taskId, allowed);
        return this.canObserve(exact) ? frame : {};
    }

    /** Cached tab IDs can only be observed while that exact run owns an unreserved target. */
    private canObserve(exact: Candidate): boolean {
        return this.deps.run(exact.view.taskId)?.runId === exact.view.runId &&
            ![...this.entries.values()].some((entry) => entry.candidate.view.tabId === exact.view.tabId && (entry.opening || (entry.session && !entry.session.over)));
    }

    /** The active wait checkpoint of this run, not exposed to arbitrary other runs. */
    public pending(runId: string): string | undefined {
        return [...this.entries.values()].find((entry) => entry.candidate.view.runId === runId && entry.wait && !finished(entry.state))?.id;
    }

    /** Last known wait outcome. An unknown ID on restart never authorizes replay. */
    public wait(id: string): { readonly ready: boolean; readonly feedback?: string } | undefined {
        const entry = this.entries.get(id);
        if (!entry || !entry.wait) return undefined;
        return { ready: finished(entry.state), ...(entry.outcome ? { feedback: entry.outcome } : {}) };
    }

    /** Create the owner-visible offer, with optional checkpointing, never a viewer grant. */
    public async offer(work: BrowserHandoffWork, target: { browser: ProjectBrowser; targetId: string }, reason: string, wait: boolean): Promise<BrowserHandoffView> {
        if (this.deps.run(work.taskId)?.runId !== work.runId) throw new PtbkError('The originating task is no longer running.', { kind: 'conflict' });
        const page = (await target.browser.pages()).find((page) => page.targetId === target.targetId && page.task === work.taskId && !page.reserved);
        if (!page) throw new PtbkError('That page no longer belongs to the task, or is controlled elsewhere.', { kind: 'conflict' });
        const exact = this.register(work, target.browser, target.targetId, page.url, page.title);
        const existing = this.activeFor(exact);
        if (existing) return this.view(existing);
        const entry = this.create(exact, true, reason);
        if (wait) await this.reserve(entry, false);
        return this.view(entry);
    }

    /** Attach a fresh controller only after the actual run checkpoint is durably parked. */
    public async take(input: TakeBrowserHandoff): Promise<BrowserHandoffGrant> {
        let entry = input.id ? this.entries.get(input.id) : undefined;
        if (input.id && !entry) throw new PtbkError('No such browser handoff.', { kind: 'not-found' });
        if (entry && ((input.tabId && entry.candidate.view.tabId !== input.tabId) || (input.browser && entry.candidate.view.browser !== input.browser) ||
            (input.targetId && entry.candidate.targetId !== input.targetId) || !matches(entry.candidate.view, { task: input.taskId ?? input.task })))
            throw new PtbkError('The selected handoff does not belong to this exact task tab.', { kind: 'conflict' });
        if (input.expectedRequestId && entry && (!entry.requested || entry.id !== input.expectedRequestId))
            throw new PtbkError('This browser help request is no longer current.', { kind: 'conflict' });
        if (!entry) {
            await this.candidates({ task: input.taskId ?? input.task });
            const candidates = [...this.tabsById.values()].filter((candidate) =>
                (input.tabId ? candidate.view.tabId === input.tabId : Boolean(input.targetId) && candidate.targetId === input.targetId) &&
                (!input.browser || candidate.view.browser === input.browser) && matches(candidate.view, { task: input.taskId ?? input.task }));
            if (candidates.length !== 1) throw new PtbkError('That exact task tab is no longer available.', { kind: 'not-found' });
            const exact = candidates[0]!;
            entry = this.activeFor(exact);
            if (input.expectedRequestId && (!entry?.requested || entry.id !== input.expectedRequestId)) throw new PtbkError('This browser help request is no longer current.', { kind: 'conflict' });
            entry ??= this.create(exact, false);
        }
        if (finished(entry.state) || entry.state === 'lost') throw new PtbkError('This browser handoff has ended.', { kind: 'conflict' });
        if (!entry.session) await this.reserve(entry, true);
        return await this.claim(entry);
    }

    /** A detached viewer gets fresh authorization on the identical reservation. */
    public async reopen(id: string): Promise<BrowserHandoffGrant> {
        const entry = this.require(id);
        if (entry.state !== 'detached' && entry.state !== 'controlled' && entry.state !== 'offered' && entry.state !== 'taking')
            throw new PtbkError('This browser handoff has ended.', { kind: 'conflict' });
        if (!entry.session) return await this.take({ id });
        if (entry.session.view().viewer === 'connected') throw new PtbkError('This tab is being controlled in another viewer.', { kind: 'conflict' });
        entry.claimed = false;
        return await this.claim(entry);
    }

    /** Closing or losing a transport does not surrender the reservation. */
    public detach(id: string, grant: string, options: { readonly preserveRemoteGrant?: boolean } = {}): BrowserHandoffView {
        const entry = this.require(id);
        const session = entry.session;
        if (!session?.authorized(grant)) return this.view(entry);
        if (options.preserveRemoteGrant) session.remoteDetached(grant);
        else session.viewerDetached(grant);
        this.observe();
        return this.view(entry);
    }

    /** Validated return. Browser ownership goes back before the agenda may run the agent. */
    public async handBack(id: string): Promise<BrowserHandoffView> {
        const entry = this.require(id);
        if (entry.state === 'returned') return this.view(entry);
        if (!entry.session || !entry.parked || entry.session.over || entry.settling) throw new PtbkError('This browser handoff cannot be returned now.', { kind: 'conflict' });
        entry.settling = true;
        try {
            const control = await entry.session.handBack();
            if (control.state === 'returned') this.settle(entry, 'returned', 'The owner handed back this same browser tab. Read the current page with browser_read and check the latest instructions and actual outcome before acting. Hand-back grants no permission to submit or repeat any action.');
            else { entry.settling = false; this.observe(); }
            return this.view(entry);
        } finally { entry.settling = false; }
    }

    /** Decline an offer or end control without claiming a completed human action. */
    public async giveUp(id: string): Promise<BrowserHandoffView> {
        const entry = this.require(id);
        if (finished(entry.state)) return this.view(entry);
        if (entry.opening || entry.settling || (entry.session && !entry.parked && !entry.session.over))
            throw new PtbkError('The task is still reaching its safe checkpoint.', { kind: 'conflict' });
        entry.settling = true;
        try {
            if (entry.session && !entry.session.over) {
                // Transfer custody safely, but do not claim the human action happened or authorize anything new.
                const control = await entry.session.handBack(false, false, false);
                if (control.state !== 'returned') { entry.settling = false; this.observe(); return this.view(entry); }
            }
            this.settle(entry, entry.session ? 'ended' : 'dismissed',
                entry.session ? 'The owner ended browser control without confirming the requested action. Recheck the page if it is still available and verify its current state before continuing. No new action is authorized and previous operations must not be replayed blindly.' :
                    'The owner declined the browser request without completing the requested action. Continue only where the latest task instructions and verified state permit.');
            return this.view(entry);
        } finally { entry.settling = false; }
    }

    /** Decide whether cleanup must retain the exact browser revision. Called before parking releases its active run. */
    public async preserve(runId: string, waiting: boolean): Promise<ProjectBrowser | undefined> {
        const entries = [...this.entries.values()].filter((entry) => entry.candidate.view.runId === runId);
        const preserved = waiting ? entries.find((entry) => entry.wait && entry.session && !entry.session.over) : undefined;
        for (const entry of entries) {
            if (entry === preserved || finished(entry.state) || (waiting && entry.state === 'lost')) continue;
            await entry.opening?.catch(() => undefined);
            if (entry.session && !entry.session.over) await entry.session.close('The original task is no longer waiting for this tab.').catch(() => undefined);
            this.settle(entry, 'ended', 'The original task is no longer waiting for this browser tab.');
        }
        return preserved?.candidate.browser;
    }

    /** Wake controllers only once the checkpoint and its browser retention are safely settled. */
    public parked(id: string): void {
        const entry = this.entries.get(id);
        if (!entry) return;
        entry.parked = true;
        for (const wake of entry.parkWaiters) wake();
        this.changed(entry);
    }

    /** Cancelling or retiring the task invalidates its grants without handing a tab to the agent. */
    public async retire(id: string): Promise<void> {
        const entry = this.entries.get(id);
        if (!entry || finished(entry.state)) return;
        await entry.opening?.catch(() => undefined);
        if (entry.session && !entry.session.over) await entry.session.close('The task behind this browser handoff ended.');
        this.settle(entry, 'ended', 'The task behind this browser handoff ended.');
        await this.fleet.endScope(entry.candidate.view.taskId);
    }

    /** Track changes from the tab-control lease, without exposing its grant. */
    public observe(): void {
        for (const entry of this.entries.values()) {
            if (entry.settling || finished(entry.state) || !entry.session) continue;
            const control = entry.session.view();
            const next: BrowserHandoffState =
                control.state === 'lost' || control.state === 'ended' ? 'lost' :
                entry.claimed && control.viewer === 'detached' ? 'detached' :
                entry.claimed ? 'controlled' :
                entry.requested ? 'offered' : 'taking';
            if (entry.state === next) continue;
            entry.state = next;
            if (next === 'lost') {
                entry.outcome = 'The reserved browser tab was lost. Nothing was handed back or resumed automatically.';
                for (const wake of entry.parkWaiters) wake();
            }
            this.changed(entry);
        }
    }

    /** Find a nonterminal request tied to the same actual tab and run. */
    private activeFor(exact: Candidate): Entry | undefined {
        return [...this.entries.values()].find((entry) => entry.candidate.view.tabId === exact.view.tabId && !finished(entry.state) && entry.state !== 'lost');
    }

    /** Create one offer/takeover, pruning only ended history. */
    private create(candidate: Candidate, requested: boolean, reason?: string): Entry {
        const now = new Date().toISOString();
        const entry: Entry = { id: randomUUID(), candidate, requested, reason: reason?.trim().slice(0, 500), state: requested ? 'offered' : 'taking', createdAt: now, updatedAt: now, wait: false, parked: false, claimed: false, settling: false, parkWaiters: new Set() };
        this.entries.set(entry.id, entry);
        if (this.entries.size > RECENT_LIMIT) for (const [id, old] of this.entries) if (finished(old.state) && this.entries.size > RECENT_LIMIT) this.entries.delete(id);
        this.changed(entry);
        return entry;
    }

    /** Protect the exact original tab before triggering the run's controlled interruption. */
    private async reserve(entry: Entry, interrupt: boolean): Promise<void> {
        if (entry.opening) return await entry.opening;
        if (entry.session) return;
        const work = entry.candidate.view;
        if (this.pending(work.runId)) throw new PtbkError('The task already waits for another browser handoff.', { kind: 'conflict' });
        if (this.deps.run(work.taskId)?.runId !== work.runId) throw new PtbkError('The original task run is no longer active.', { kind: 'conflict' });
        entry.opening = (async () => {
            try {
                const { browser, targetId } = entry.candidate;
                if ([...this.entries.values()].some((other) => other !== entry && other.candidate.view.runId === work.runId && Boolean(other.opening || other.wait) && !finished(other.state)))
                    throw new PtbkError('This task already has a browser handoff in progress.', { kind: 'conflict' });
                entry.session = await this.controls.open({ browser, target: targetId, purpose: 'handoff', taskKey: work.taskId });
                entry.wait = true;
                if (interrupt && !this.deps.interrupt(work)) throw new PtbkError('The task moved on before it could pause safely.', { kind: 'conflict' });
                this.changed(entry);
            } catch (error) {
                if (entry.session && !entry.session.over) await entry.session.close('This browser handoff did not reach a live task.').catch(() => undefined);
                entry.outcome = errorMessage(error);
                if (entry.session || !entry.requested) this.settle(entry, 'ended', entry.outcome);
                else this.changed(entry);
                throw error;
            }
        })();
        try { await entry.opening; } finally { entry.opening = undefined; }
    }

    /** Open the user surface only after there are no queued agent operations or active harness tools. */
    private async claim(entry: Entry): Promise<BrowserHandoffGrant> {
        if (!entry.parked && entry.state !== 'lost') await new Promise<void>((resolve) => {
            const done = () => { clearTimeout(timer); entry.parkWaiters.delete(done); resolve(); };
            const timer = setTimeout(done, PARK_WAIT_MS);
            entry.parkWaiters.add(done);
        });
        if (!entry.parked || !entry.session || entry.session.over) throw new PtbkError('The tab is not ready for handoff. Wait for the task to pause, or open the current browser state.', { kind: 'conflict' });
        if (entry.claimed && entry.state !== 'detached') throw new PtbkError('This tab already has a controlling viewer.', { kind: 'conflict' });
        const grant = entry.session.claim();
        entry.claimed = true;
        entry.state = 'controlled';
        this.changed(entry);
        return { handoff: this.view(entry), session: entry.session, grant };
    }

    /** Require a valid logical request identifier. */
    private require(id: string): Entry {
        const entry = this.entries.get(id);
        if (!entry) throw new PtbkError('No such browser handoff.', { kind: 'not-found' });
        return entry;
    }

    /** Publish only effective changes to avoid waking schedulers on every rendered frame. */
    private changed(entry: Entry): void {
        entry.updatedAt = new Date().toISOString();
        this.deps.changed();
    }

    /** Publish an outcome independently of whether it authorizes the task's checkpoint to continue. */
    private settle(entry: Entry, state: 'returned' | 'dismissed' | 'ended', outcome: string): void {
        entry.state = state;
        entry.outcome = outcome;
        for (const wake of entry.parkWaiters) wake();
        this.changed(entry);
        if (entry.wait) this.deps.continueRun();
    }
}
