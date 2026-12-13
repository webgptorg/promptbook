import { normalizeAgentName } from '../../book/references.js';
import type { BrowserHandoffCandidate, BrowserHandoffs } from '../../browser/handoffs.js';
import { api } from '../../vendor/app-platform.js';
import type { BrowserLiveSource, HelpOutcome, LiveAgentTab, LiveBrowserHelp } from './browser-live.js';

/** Adapt the local browser handoff domain to the versioned App resources, without exposing its exact target or grant. @private App live browser */
export function browserHandoffSource(handoffs: BrowserHandoffs, opaqueIdOf: (text: string) => string, allowed: (origin: string) => boolean, changed: () => void): BrowserLiveSource {
    const opened = new Map<string, string>();
    const reasons = new Map<string, HelpOutcome>();
    const work = (view: BrowserHandoffCandidate) => ({
        agentId: view.agent ? opaqueIdOf(normalizeAgentName(view.agent)) : null,
        chatId: view.chatId ?? null,
        taskId: opaqueIdOf(view.taskId),
        runId: opaqueIdOf(view.runId),
        origin: view.origin && view.origin.length <= 300 && allowed(view.origin) ? view.origin : null,
    });
    const message = (text: string): string => (api.toBrowserHelpMessage as (source: string) => string)(text);
    const prune = (ids: ReadonlySet<string>, values: Map<string, unknown>): void => {
        for (const id of values.keys()) if (!ids.has(id)) values.delete(id);
    };
    return {
        tabs: async () => {
            const candidates = await handoffs.candidates();
            const view = handoffs.list();
            prune(new Set(candidates.map(({ tabId }) => tabId)), opened);
            return candidates.map((candidate): LiveAgentTab => {
                const active = [...view].reverse().find((item) => item.tabId === candidate.tabId && (item.state === 'offered' || item.state === 'taking' || item.state === 'controlled' || item.state === 'detached'));
                const openedAt = opened.get(candidate.tabId) ?? active?.createdAt ?? new Date().toISOString();
                opened.set(candidate.tabId, openedAt);
                return {
                    ...work(candidate), id: candidate.tabId, browser: candidate.browser.slice(0, 64), openedAt,
                    helpRequestId: active?.requested ? active.id : null,
                    agentState: active?.state === 'offered' ? 'waiting' : active ? 'paused' : 'working',
                };
            });
        },
        requests: () => {
            const requests = handoffs.list().filter((item) => item.requested);
            prune(new Set(requests.map(({ id }) => id)), reasons);
            return requests.map((view): LiveBrowserHelp => {
                const status = view.state === 'offered' ? 'pending' : ['taking', 'controlled', 'detached'].includes(view.state) ? 'in-progress' : 'resolved';
                const details = work(view);
                const outcome = reasons.get(view.id) ?? (view.state === 'returned' ? 'handed-back' : view.state === 'dismissed' ? 'dismissed' : view.state === 'ended' ? 'ended' : 'cancelled');
                return {
                    ...details, id: view.id, tabId: view.tabId, reason: 'confirmation', message: message(view.reason ?? ''), status,
                    createdAt: view.createdAt, updatedAt: view.updatedAt,
                    resolution: status === 'resolved' ? { outcome, origin: details.origin, by: null, at: view.updatedAt } : null,
                };
            });
        },
        take: async (tabId, expectedRequestId) => {
            const { handoff, session, grant } = await handoffs.take({ tabId, expectedRequestId });
            return { id: handoff.id, ...(handoff.requested ? { requestId: handoff.id } : {}), session, grant, origin: handoff.origin };
        },
        finish: async (lease, outcome) => {
            if (!lease.session.authorized(lease.grant)) return lease.session.over;
            if (outcome === 'cancelled') { handoffs.detach(lease.id, lease.grant); return true; }
            // Return validates the page and keeps the original tab. Giving up has a distinct task outcome and no approval.
            const result = outcome === 'handed-back' ? await handoffs.handBack(lease.id) : await handoffs.giveUp(lease.id);
            if (!['returned', 'ended', 'dismissed'].includes(result.state)) return false;
            if (result.requested) reasons.set(lease.id, outcome);
            return true;
        },
        detach: (lease, preserveRemoteGrant) => { handoffs.detach(lease.id, lease.grant, { preserveRemoteGrant }); },
        dismiss: async (requestId) => { await handoffs.giveUp(requestId); },
        snapshot: (tabId, permitted) => handoffs.snapshot(tabId, permitted),
        changed,
    };
}
