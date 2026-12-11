import { openInBrowser } from '../common/open-url.js';
import { normalizeAgentName, parseReferenceValue } from '../book/references.js';
import type { BrowserHandoffCandidate, BrowserHandoffView } from '../browser/handoffs.js';
import type { ServiceSnapshot } from '../engine/snapshot.js';
import type { TabControlView } from '../browser/tab-control.js';
import { stripAnsi, terminalSafe } from './ansi.js';
import { CANCELLED, confirm, selectOne, type Choice, type WizardFrame } from './prompts.js';
import { TabSurfaceRelay, type TabControlChannel } from './tab-surface.js';
import type { TerminalProfile } from './terminal.js';

/**
 * Public-to-the-terminal projection of a task's concrete browser takeover, without its viewer grant or page URL.
 *
 * @private terminal browser handoff
 */
export type TerminalBrowserHandoff = BrowserHandoffView;

/** A filter derived from the currently displayed Book, never from a browser URL. @private terminal browser handoff */
export type HandoffContext = { readonly chat: string } | { readonly task: string };

/** One authenticated list result: current requests and available live task tabs. @private terminal browser handoff */
type HandoffList = { readonly handoffs: readonly TerminalBrowserHandoff[]; readonly tabs: readonly BrowserHandoffCandidate[] };

/** One action selected in the trusted terminal, separate from the streamed website. @private terminal browser handoff */
type HandoffAction =
    | { readonly kind: 'take'; readonly id: string }
    | { readonly kind: 'take-tab'; readonly tab: BrowserHandoffCandidate }
    | { readonly kind: 'reopen' | 'return' | 'give-up'; readonly id: string };

/** The ephemeral viewer grant travels only from the engine to the local viewer relay. @private terminal browser handoff */
type OpenHandoff = { readonly handoff: TerminalBrowserHandoff; readonly control: TabControlView; readonly grant: string };

/** Lists handoffs for just the displayed Book. @private terminal browser handoff */
export async function listBrowserHandoffs(channel: TabControlChannel, context: HandoffContext, includeTabs = false): Promise<HandoffList> {
    const scope = 'task' in context ? { task: parseReferenceValue(context.task)?.name ?? context.task } : context;
    return await channel('tab-handoff-list', { ...scope, includeTabs }) as HandoffList;
}

/** Makes website-supplied labels safe for a terminal, including labels containing newlines or ANSI escapes. */
function oneLine(text: string): string {
    return stripAnsi(terminalSafe(text.replace(/[\r\n\t]+/g, ' '))).replace(/\s+/gu, ' ').trim();
}

/** Displays a harmless tab label, preferring the title and retaining its origin for disambiguation. */
function tabLabel(item: { readonly title?: string; readonly origin?: string; readonly browser: string }): string {
    return oneLine([item.title, item.origin && item.origin !== item.title ? item.origin : undefined].filter(Boolean).join(' · ') || item.browser);
}

/** The optional snapshot field allows the Console to attach to engines older than this feature. @private terminal browser handoff */
export function snapshotBrowserHandoffs(snapshot: ServiceSnapshot): readonly TerminalBrowserHandoff[] | undefined {
    return snapshot.browserHandoffs;
}

/** The offered or interrupted browser work still needs a distinct human action, not an ordinary chat answer. @private terminal browser handoff */
export function pendingBrowserHandoffs(snapshot: ServiceSnapshot): TerminalBrowserHandoff[] {
    return (snapshotBrowserHandoffs(snapshot) ?? []).filter((handoff) =>
        handoff.waiting && ((handoff.requested && handoff.state === 'offered') || handoff.state === 'lost'),
    );
}

/** Names for the Console's open-waiting shortcut. A chat appears once even when it has several waits. @private terminal browser handoff */
export function waitingChatTargets(snapshot: ServiceSnapshot): string[] {
    const names = snapshot.chats.waiting.map(({ name }) => name);
    for (const { chat, chatId } of pendingBrowserHandoffs(snapshot)) {
        const name = chat ?? chatId;
        if (name) names.push(name);
    }
    return [...new Map(names.map((name) => [normalizeAgentName(name), name] as const)).values()];
}

/** Matches a handoff to the selected task by its Book identity, never the displayed browser label. @private terminal browser handoff */
export function handoffsForTask(handoffs: readonly TerminalBrowserHandoff[], reference: string): TerminalBrowserHandoff[] {
    const key = normalizeAgentName(parseReferenceValue(reference)?.name ?? reference);
    return handoffs.filter((handoff) => normalizeAgentName(handoff.taskId) === key || normalizeAgentName(handoff.task) === key);
}

/** A distinct status for displays and menus. @private terminal browser handoff */
export function handoffStatus(state: TerminalBrowserHandoff['state']): string {
    switch (state) {
        case 'offered': return 'Ready for you to take over';
        case 'taking': return 'Waiting for safe control';
        case 'controlled': return 'You control the tab';
        case 'detached': return 'Viewer disconnected';
        case 'returned': return 'Returned to the agent';
        case 'dismissed': return 'Dismissed';
        case 'ended': return 'Gave up takeover';
        case 'lost': return 'The tab is no longer available';
    }
}

/** Whether the same handoff can still accept user actions. @private terminal browser handoff */
export function liveBrowserHandoff(handoff: TerminalBrowserHandoff): boolean {
    return handoff.state === 'offered' || handoff.state === 'taking' || handoff.state === 'controlled' || handoff.state === 'detached' || (handoff.state === 'lost' && handoff.waiting);
}

/** A card line shared by the chat and task detail. @private terminal browser handoff */
export function handoffLine(handoff: TerminalBrowserHandoff, showTask = false): string {
    return [
        handoffStatus(handoff.state),
        tabLabel(handoff),
        showTask ? oneLine(handoff.task) : undefined,
        handoff.problem ? oneLine(handoff.problem) : handoff.outcome ? oneLine(handoff.outcome) : handoff.reason ? oneLine(handoff.reason) : undefined,
    ].filter(Boolean).join(' · ');
}

/** Choose one operation without transferring control; escaping never sends a mutation. */
async function chooseOperation(terminal: TerminalProfile, frame: WizardFrame, listing: HandoffList): Promise<HandoffAction | undefined> {
    const choices: Choice<HandoffAction>[] = [];
    for (const handoff of listing.handoffs.filter(liveBrowserHandoff)) {
        const description = handoffLine(handoff, true);
        if (handoff.state === 'offered') {
            choices.push(
                { value: { kind: 'take', id: handoff.id }, label: 'Take over offered tab', description },
                { value: { kind: 'give-up', id: handoff.id }, label: 'Dismiss offer', description },
            );
        } else if (handoff.state === 'taking') {
            choices.push({ value: { kind: 'reopen', id: handoff.id }, label: 'Waiting for safe control', description, disabled: true });
        } else if (handoff.state === 'lost') {
            choices.push({ value: { kind: 'give-up', id: handoff.id }, label: 'Give up unavailable tab', description });
        } else {
            if (handoff.state === 'detached') choices.push({ value: { kind: 'reopen', id: handoff.id }, label: 'Reopen viewer', description });
            choices.push(
                { value: { kind: 'return', id: handoff.id }, label: 'Return control to the agent', description },
                { value: { kind: 'give-up', id: handoff.id }, label: 'Give up takeover', description },
            );
        }
    }
    const alreadyOffered = new Set(listing.handoffs.filter(liveBrowserHandoff).map(({ tabId }) => tabId));
    for (const tab of listing.tabs.filter(({ tabId }) => !alreadyOffered.has(tabId))) {
        choices.push({ value: { kind: 'take-tab', tab }, label: 'Take over live task tab', description: `${tabLabel(tab)} · ${oneLine(tab.task)}` });
    }
    if (!choices.some((choice) => !choice.disabled)) return undefined;
    const picked = await selectOne(terminal, { frame, question: 'Choose a browser tab or handoff action', choices, searchable: true });
    if (picked === CANCELLED) return undefined;
    if (picked.kind === 'give-up' && !listing.handoffs.some((handoff) => handoff.id === picked.id && handoff.state === 'offered')) {
        const accepted = await confirm(terminal, { frame, question: 'Give up this takeover without confirming that you completed the human step?', defaultYes: false });
        if (accepted !== true) return undefined;
    }
    return picked;
}

/** A Book-scoped terminal viewer presenter. The engine remains authoritative over tab and task ownership. @private terminal browser handoff */
export class TerminalBrowserHandoffs {
    /** One temporary local viewer per active handoff. */
    private readonly viewers = new Map<string, TabSurfaceRelay>();
    private closed = false;

    public constructor(
        private readonly channel: TabControlChannel,
        private readonly changed: () => void,
        private readonly launch: (url: string) => Promise<boolean> = openInBrowser,
    ) {}

    /** A local fallback URL only while its invitation has not been consumed. */
    public waitingLink(id: string): string | undefined {
        const viewer = this.viewers.get(id);
        return viewer?.surfaceState === 'waiting' ? viewer.url : undefined;
    }

    /** Read current state, choose, then perform exactly the user's selection. */
    public async choose(terminal: TerminalProfile, context: HandoffContext, prompt: <T>(run: () => Promise<T | undefined>) => Promise<T | undefined>, handoffId?: string): Promise<string | undefined> {
        if (this.closed) return undefined;
        const current = await listBrowserHandoffs(this.channel, context, handoffId === undefined);
        if (this.closed) return undefined;
        const listing = handoffId ? { handoffs: current.handoffs.filter(({ id }) => id === handoffId), tabs: [] } : current;
        if (handoffId && !listing.handoffs.some(liveBrowserHandoff)) return 'That browser handoff no longer needs a response.';
        if (!listing.tabs.length && !listing.handoffs.some(liveBrowserHandoff)) return 'No live browser tab is available for this work.';
        if (!listing.tabs.length && listing.handoffs.filter(liveBrowserHandoff).every((handoff) => handoff.state === 'taking')) return 'Waiting for safe control of the tab. Try again shortly.';
        const action = await prompt(async () => await chooseOperation(terminal, { title: 'ptbk · Browser control', step: 'chat' in context ? 'Chat handoff' : 'Task handoff' }, listing));
        if (!action || this.closed) return undefined;
        if (action.kind === 'return' || action.kind === 'give-up') {
            const { handoff } = await this.channel(`tab-handoff-${action.kind}`, { id: action.id }) as { readonly handoff: TerminalBrowserHandoff };
            if (!liveBrowserHandoff(handoff)) await this.removeViewer(action.id);
            return oneLine(handoff.problem ?? handoff.outcome ?? handoffStatus(handoff.state));
        }
        const opened = await this.channel(
            action.kind === 'reopen' ? 'tab-handoff-reopen' : 'tab-handoff-take',
            action.kind === 'take-tab' ? { taskId: action.tab.taskId, browser: action.tab.browser, tabId: action.tab.tabId } : { id: action.id },
        ) as OpenHandoff;
        if (this.closed) {
            await this.channel('tab-control-detach', { id: opened.control.id, grant: opened.grant }).catch(() => undefined);
            return undefined;
        }
        const { handoff, control, grant } = opened;
        // First let the engine issue/rotate the grant. Closing the superseded client then cannot detach the replacement.
        if (action.kind === 'reopen') await this.removeViewer(handoff.id);
        let relay: TabSurfaceRelay;
        try {
            relay = await TabSurfaceRelay.open({
                control,
                grant,
                channel: this.channel,
                hint: 'Use Browser tabs in your terminal to return control or give up this takeover.',
                onState: (state) => {
                    if (state === 'closed' && this.viewers.get(handoff.id) === relay) this.viewers.delete(handoff.id);
                    this.changed();
                },
            });
        } catch (error) {
            await this.channel('tab-control-detach', { id: control.id, grant }).catch(() => undefined);
            throw error;
        }
        if (this.closed) {
            await relay.close();
            return undefined;
        }
        this.viewers.set(handoff.id, relay);
        const launched = await this.launch(relay.url);
        return launched ? 'Waiting for the viewer to connect. Use Browser tabs here to return control.' : 'Open the viewer link shown here in a browser on this computer.';
    }

    /** Drop a local viewer and revoke queued input without telling the engine to resume. */
    private async removeViewer(id: string): Promise<void> {
        const viewer = this.viewers.get(id);
        this.viewers.delete(id);
        await viewer?.close();
    }

    /** Stop only viewer surfaces opened by this terminal instance. */
    public async close(): Promise<void> {
        this.closed = true;
        await Promise.all([...this.viewers.keys()].map(async (id) => await this.removeViewer(id)));
    }
}
