import { errorMessage } from '../common/errors.js';
import { formatDuration } from '../common/duration.js';
import { formatShortTime } from '../common/time.js';
import { awaitsReply, collapseThinking, type ChatMessage } from '../chats/chat-book.js';
import { messageVoiceLabel } from '../chats/message-audio.js';
import type { ChatAgentChoice, ChatDetail } from '../chats/service.js';
import type { ChatSummary } from '../chats/store.js';
import { stringWidth, truncate, wrap } from './ansi.js';
import type { ComposedSegment } from './composer.js';
import { POINTER_PICK_HINT, windowAround } from './prompts.js';
import { RichInput, type PointerField } from './rich-input.js';
import { KeyboardSession, type KeyEvent, type PointerInput } from './keys.js';
import { renderPanel } from './panels.js';
import { replyProgressBody, replyProgressLine } from './reply-progress.js';
import { FullScreen } from './screen.js';
import { fitLegend } from './dashboard-home.js';
import { pointerLegend, PointerTargets, type PointerTarget } from './pointer-targets.js';
import type { EffectsReply, EffectsRequest } from '../engine/effects.js';
import { ProjectClient } from './project-client.js';
import { terminalHasFocus } from './keys.js';
import { symbols, type TerminalProfile } from './terminal.js';
import { openInBrowser } from '../common/open-url.js';
import { VoiceSurfaceRelay, type VoiceMediaChannel } from './voice-surface.js';
import type { FeatureSurfaceState } from './feature-server.js';
import { remoteTerminal } from '../harness/voice.js';
import type { VoiceCallView } from '../chats/voice-call.js';
import { handoffLine, listBrowserHandoffs, liveBrowserHandoff, TerminalBrowserHandoffs, type TerminalBrowserHandoff } from './browser-handoffs.js';
import type { TabControlChannel } from './tab-surface.js';

/**
 * Outcome of sending a chat message.
 *
 * @private chat client
 */
export type ChatSent = {
    readonly name: string;
    /** The commit, when the message was committed by this operation. */
    readonly commit?: string;
    /** Saved in every case; `pending` while its batched commit has not happened yet. */
    readonly persistence?: 'committed' | 'pending' | 'uncommitted';
};

/**
 * Where a chat client reads and writes chats: a running service (control channel) or the project directly.
 *
 * Every write is the same durable chat operation regardless of the source: saved at once, committed in a batch.
 *
 * @private chat client
 */
export type ChatSource = {
    /** Shared temporary project effects, absent on older engines. */
    readonly effects?: (request: EffectsRequest) => Promise<EffectsReply>;
    /** Every chat (waiting for the user first). */
    readonly list: () => Promise<ChatSummary[]>;
    /** Agents the user may start a chat with. */
    readonly agents: () => Promise<ChatAgentChoice[]>;
    /** One chat with its messages. */
    readonly get: (name: string) => Promise<ChatDetail>;
    /**
     * Starts a new chat with one agent; returns its name. `segments` carries attachments (become project assets). The
     * new chat view's `requestKey` makes retries and an earlier {@link ChatSource.open} resolve to the same chat.
     */
    readonly create: (agent: string, text: string, title?: string, segments?: readonly ComposedSegment[], requestKey?: string) => Promise<ChatSent>;
    /**
     * Prepares a new chat view's Book without a message (voice started before the first message); the same request key
     * as its first send yields one chat. Absent where the source cannot (no engine, or an older one).
     */
    readonly open?: (agent: string, title: string | undefined, requestKey: string) => Promise<{ readonly name: string }>;
    /** Appends the user's message; `expected` is the message count the user saw (stale clients are rejected). */
    readonly send: (name: string, text: string, expected?: number, segments?: readonly ComposedSegment[]) => Promise<ChatSent>;
    /** Marks a chat as read by this viewer (never an answer). */
    readonly read: (name: string) => Promise<void>;
    /**
     * Marks the explicit User pings among these displayed messages (1-based positions) seen for every client; it never
     * answers or resolves the question. Absent where the engine predates shared seen state.
     */
    readonly seen?: (name: string, messages: readonly number[]) => Promise<void>;
    /** Whether agent replies are produced (a running service or this client); otherwise they wait for the service. */
    readonly replies: boolean;
    /** Realtime voice of the running engine on this computer (absent without a local engine control channel). */
    readonly voice?: VoiceControls;
    /** Exact task-tab handoffs through the running engine's authenticated control channel. */
    readonly browserHandoffs?: TabControlChannel;
};

/**
 * Terminal control of a chat's realtime voice call.
 *
 * @private chat client
 */
export type VoiceControls = {
    /** Starts (or returns this client's live) call; the media grant is for this terminal's own media surface only. */
    readonly start: (name: string) => Promise<{ readonly call: VoiceCallView; readonly grant: string }>;
    /** Ends or mutes the call. */
    readonly control: (name: string, action: 'end' | 'mute-mic' | 'unmute-mic' | 'mute-output' | 'unmute-output') => Promise<VoiceCallView>;
    /** Renews this terminal's lease (the call ends when the terminal is gone). */
    readonly heartbeat: (name: string) => Promise<VoiceCallView | null>;
    /** Delivers what this terminal's media surface reported (attachment, messages, audio, detachment). */
    readonly media: (name: string, grant: string, input: Parameters<VoiceMediaChannel['media']>[0]) => Promise<unknown>;
    /** Events for this terminal's media surface (a bounded long poll). */
    readonly events: (name: string, grant: string, after: number) => Promise<Awaited<ReturnType<VoiceMediaChannel['events']>>>;
};

/**
 * This process's identity as the controlling client of its voice calls (another terminal cannot take the media over).
 */
const VOICE_CLIENT = `cli-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Builds a chat source over a control-style request function (running service or in-process host).
 *
 * @private chat client
 */
export function controlChatSource(request: (method: string, params?: Readonly<Record<string, unknown>>, signal?: AbortSignal) => Promise<unknown>, via: string): ChatSource {
    return {
        effects: async (input) => await request('project-effects', { ...input }) as EffectsReply,
        list: async () => (await request('chat-list')) as ChatSummary[],
        agents: async () => (await request('chat-agents')) as ChatAgentChoice[],
        get: async (name) => (await request('chat-get', { name })) as ChatDetail,
        create: async (agent, text, title, segments, requestKey) => (await request('chat-create', { agent, text, title, via, ...(segments ? { segments } : {}), ...(requestKey ? { requestKey } : {}) })) as ChatSent,
        open: async (agent, title, requestKey) => (await request('chat-open', { agent, requestKey, ...(title ? { title } : {}) })) as { name: string },
        send: async (name, text, expected, segments) => (await request('chat-send', { name, text, expected, via, ...(segments ? { segments } : {}) })) as ChatSent,
        read: async (name) => {
            await request('chat-read', { name });
        },
        seen: async (name, messages) => {
            await request('chat-seen', { name, messages });
        },
        replies: true,
        browserHandoffs: request,
        voice: {
            start: async (name) => (await request('voice-start', { name, client: VOICE_CLIENT })) as { call: VoiceCallView; grant: string },
            control: async (name, action) => (await request('voice-control', { name, action })) as VoiceCallView,
            heartbeat: async (name) => (await request('voice-heartbeat', { name })) as VoiceCallView | null,
            media: async (name, grant, input) => await request('voice-media', { name, grant, ...input }),
            events: async (name, grant, after) => (await request('voice-media-events', { name, grant, after, wait: 15_000 })) as Awaited<ReturnType<VoiceMediaChannel['events']>>,
        },
    };
}

/**
 * Whether a voice call is still live (not ended or failed).
 *
 * @private chat client
 */
export function voiceLive(call: VoiceCallView | undefined): boolean {
    return Boolean(call && call.state !== 'ended' && call.state !== 'failed');
}

/**
 * Terminal presentation of a voice call: its actual state, mute states, serving tool, provisional captions and
 * problems (incomplete recording included).
 *
 * @private chat client
 */
export function voiceLines(call: VoiceCallView, width: number): Array<{ readonly text: string; readonly tone: 'accent' | 'muted' | 'warning' }> {
    const labels: Record<VoiceCallView['state'], string> = {
        connecting: 'connecting…',
        'awaiting-browser': call.mic === 'denied' ? 'microphone denied in the browser' : call.playback === 'blocked' ? 'click the voice page to allow sound' : call.page === 'connected' ? 'waiting for the microphone (allow it on the voice page)' : 'Waiting for browser',
        listening: 'listening',
        speaking: `${call.agent} is speaking`,
        reconnecting: 'voice page closed; reopen it or the call ends',
        ending: 'ending…',
        ended: 'ended',
        failed: 'failed',
    };
    const live = voiceLive(call);
    const lines: Array<{ text: string; tone: 'accent' | 'muted' | 'warning' }> = [
        { text: `♪ Voice · ${labels[call.state]}${live ? ` · mic ${call.micMuted ? 'muted' : 'on'} · sound ${call.outputMuted ? 'muted' : 'on'}` : ''} · ${call.tool ?? call.harness}`, tone: live && call.state !== 'awaiting-browser' && call.state !== 'reconnecting' ? 'accent' : live ? 'warning' : 'muted' },
    ];
    if (call.captions.user) lines.push({ text: `  You (provisional): ${truncate(call.captions.user, width - 24)}`, tone: 'muted' });
    if (call.captions.assistant) lines.push({ text: `  ${call.agent} (provisional): ${truncate(call.captions.assistant, width - 30)}`, tone: 'muted' });
    if (call.problem) lines.push({ text: `  ${truncate(call.problem, width - 4)}`, tone: 'warning' });
    for (const problem of call.archive.slice(-2)) lines.push({ text: `  ${truncate(problem, width - 4)}`, tone: 'warning' });
    return lines;
}

/**
 * Interval of refreshing the open chat (new agent messages arrive without stealing focus or drafts).
 */
const REFRESH_MS = 1500;

/**
 * Conversation lines one wheel step scrolls.
 */
const WHEEL_LINES = 3;

/**
 * Offered answers shown at once; a longer list scrolls around the focused one.
 */
const CHOICE_ROWS = 6;

/**
 * How long after the operator's last meaningful input in this chat (or its opening) the chat counts as actively viewed:
 * only then does displaying a calling message mark its ping seen. A chat left open unattended sees nothing.
 */
const ACTIVE_VIEWING_MS = 10_000;

/**
 * What the chat client opens.
 *
 * @private chat client
 */
export type ChatTarget = { readonly kind: 'existing'; readonly name: string } | { readonly kind: 'new'; readonly agent: ChatAgentChoice; readonly title?: string };

/**
 * Runs a full-screen terminal chat until the user closes it (Ctrl+C, or Esc when embedded in the dashboard).
 *
 * Closing never stops a service and never deletes the conversation; reading marks it read but answers nothing.
 * Returns the name of the chat (when one exists).
 *
 * @private chat client
 */
export async function runChatClient(terminal: TerminalProfile, source: ChatSource, target: ChatTarget, options: { readonly embedded?: boolean; readonly screen?: FullScreen; readonly projectClient?: ProjectClient; readonly browserHandoffs?: TerminalBrowserHandoffs } = {}): Promise<string | undefined> {
    const screen = options.screen ?? new FullScreen();
    const pointer = new PointerTargets();
    const ownsScreen = !options.screen;
    const marks = symbols(terminal.unicode);
    const { style } = terminal;
    // The shared rich input in its forward policy: Enter sends, Shift+Enter/Ctrl+J newline, Ctrl+V rich paste.
    const input = new RichInput({ mode: 'flow', attachments: true, refresh: () => draw() });
    const editor = input.editor;
    let name = target.kind === 'existing' ? target.name : undefined;
    /** One creation per new chat view: voice start and the first send (and their retries) share this key. */
    const requestKey = `chat-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    let detail: ChatDetail | undefined;
    let scroll = 0;
    let busy = '';
    let notice = '';
    let handoffBusy = false;
    let handoffMenuOpen = false;
    let handoffReadBusy = false;
    let handoffSupported = Boolean(source.browserHandoffs);
    let handoffs: readonly TerminalBrowserHandoff[] = [];
    const remoteHandoff = remoteTerminal(process.env);
    const handoffPresenter = options.browserHandoffs ?? (source.browserHandoffs && !remoteHandoff ? new TerminalBrowserHandoffs(source.browserHandoffs, () => draw()) : undefined);
    /** Whether collapsed Thinking (a reply's interim progress) is shown in full. */
    let showThinking = false;
    let closed = false;
    let finish: (() => void) | undefined;
    const done = new Promise<void>((resolve) => {
        finish = resolve;
    });

    /** Where the input was last drawn, for the pointer. */
    let field: PointerField | undefined;
    let attachField: PointerField | undefined;
    /** The focused offered answer; otherwise the composer has focus. */
    let choiceFocus: number | undefined;
    /** The question the focus belongs to: another question never inherits it, so Enter cannot answer what was not read. */
    let choiceQuestion: string | undefined;
    /** Where the offered answers were last drawn: the frame row of the first drawn one and its index. */
    let choiceRows = { row: 0, first: 0, count: 0 };
    /** The operator's last meaningful input here (opening the chat counts): active viewing, never a background repaint. */
    let lastInput = Date.now();
    /** Calling messages already reported as displayed (each is sent once). */
    const reportedSeen = new Set<string>();
    /** A voice start/control request in flight (never two at once). */
    let voiceBusy = false;
    /** This terminal's temporary media surface of the live call (served from this process). */
    let voiceRelay: { readonly chat: string; readonly relay: VoiceSurfaceRelay; state: FeatureSurfaceState; opened: boolean } | undefined;
    const projectClient = options.projectClient ?? new ProjectClient(terminal, source.effects, { title: true, changed: () => draw(), activate: (effect) => {
        notice = effect.chat === name ? `Notification for this chat, message ${effect.message ?? ''}. Your draft is kept.` : effect.chat ? `Attention in {${effect.chat}}. Open that chat after saving your draft.` : `Attention in ${effect.domain}. Open this project's dashboard to respond.`;
        draw();
    } });

    const awaited = (): { sender: string; text: string; choices?: readonly string[] } | undefined => (detail?.summary.status === 'waiting-for-user' ? detail.summary.awaiting : undefined);

    const draw = (): void => {
        if (closed || handoffMenuOpen) return;
        // The chat's saved name once it exists (written only when it changes, not per redraw); inside the dashboard its
        // ptbk title stays.
        const width = Math.min(terminal.columns(), 140);
        const height = terminal.rows();
        const header = detail
            ? [
                  // The evolving title leads; the full saved name (its identity) stays visible, wrapped, never cut, for
                  // identification and copying.
                  ...wrap(detail.summary.title ?? detail.summary.name, width - 4).map((line) => style.bold(line)),
                  ...(detail.summary.title && detail.summary.title !== detail.summary.name ? wrap(`{${detail.summary.name}}`, width - 4).map((line) => style.muted(line)) : []),
                  style.muted(detail.summary.members.join(', ')),
                  `${detail.summary.status === 'waiting-for-user' ? style.warning(`${marks.warn} ${detail.summary.awaiting?.sender ?? 'The agent'} waits for you`) : detail.summary.status === 'resolved' ? style.muted('resolved') : style.success('open')}${detail.summary.links.length ? style.muted(` · links ${detail.summary.links.join(', ')}`) : ''}${style.muted(` · ${detail.summary.path}`)}${detail.summary.persistence ? (detail.summary.persistence.state === 'failed' ? style.warning(` · saved, commit failing: ${detail.summary.persistence.failure ?? 'retrying'}`) : style.muted(' · saved, commit pending')) : ''}`,
              ]
            : [`${style.bold(`New chat with ${target.kind === 'new' ? target.agent.reference : name}`)}`, style.muted('Write the first message; the chat is saved when you send it (and committed shortly after).')];
        // Live task cards: work this chat created or links, with its actual state (details on the Tasks page).
        const cards = (detail?.tasks ?? []).slice(-4).flatMap((card) => {
            const tone = card.state === 'completed' ? style.success : card.state === 'failed' || card.state === 'blocked' ? style.error : card.state === 'waiting' ? style.warning : style.accent;
            return [`${tone(`${card.state === 'completed' ? marks.ok : card.state === 'failed' ? marks.fail : card.state === 'waiting' ? marks.warn : marks.bullet} ${card.state}`)} ${truncate(`{${card.name}}`, Math.max(20, width - 30))}${card.detail ? style.muted(` · ${truncate(card.detail.split('\n')[0]!, 60)}`) : ''}`, ...(card.receipts ?? []).map((receipt) => style.muted(`  ${truncate(receipt, Math.max(20, width - 8))}`))];
        });
        if ((detail?.tasks?.length ?? 0) > cards.length) cards.unshift(style.muted(`${detail!.tasks!.length - cards.length} earlier task(s) on the Tasks page`));
        // The voice call's actual state; text input and task cards stay available during it.
        // An ended call stays visible briefly (and while its recording is incomplete), then the ordinary chat returns.
        const call = detail?.voice && (voiceLive(detail.voice) || detail.voice.archive.length || Date.now() - Date.parse(detail.voice.endedAt ?? '') < 30_000) ? detail.voice : undefined;
        if (call) for (const line of voiceLines(call, width - 4)) cards.push(line.tone === 'accent' ? style.accent(line.text) : line.tone === 'warning' ? style.warning(line.text) : style.muted(line.text));
        // Until the page attaches, the link stays available here (the automatic opening may have failed).
        const relayed = voiceRelay;
        if (call && voiceLive(call) && relayed && relayed.chat === name && relayed.state === 'waiting') cards.push(style.muted(`  Voice page: ${relayed.relay.url}`));
        const liveHandoffs = handoffs.filter(liveBrowserHandoff);
        const shownHandoffs = (liveHandoffs.length ? liveHandoffs : handoffs.slice(0, 1)).slice(0, 2);
        // Keep actionable cards in the header without adding task browser state to chat history.
        const handoffRows: Array<{ readonly id: string; readonly row: number; readonly width: number }> = [];
        for (const handoff of shownHandoffs) {
            const line = truncate(`Browser · ${handoffLine(handoff, true)}`, width - 4);
            handoffRows.push({ id: handoff.id, row: header.length + cards.length + 1, width: stringWidth(line) });
            cards.push(liveBrowserHandoff(handoff) ? style.warning(line) : style.muted(line));
            const link = handoffPresenter?.waitingLink(handoff.id);
            if (link) cards.push(...wrap(`  Viewer: ${link}`, width - 4).map((text) => style.muted(text)));
        }
        if (liveHandoffs.length > shownHandoffs.length) cards.push(style.muted(`  +${liveHandoffs.length - shownHandoffs.length} more in Browser tabs`));
        const top = renderPanel({ title: `${marks.bullet} Chat`, titleRight: options.embedded ? 'Esc back to dashboard' : 'Ctrl+C close', lines: [...header, ...cards], width, tone: detail?.summary.status === 'waiting-for-user' ? 'attention' : 'accent', unicode: terminal.unicode, style });
        const question = awaited();
        const choices = question?.choices ?? [];
        if (question?.text !== choiceQuestion || !editor.empty || input.attaching) choiceFocus = undefined;
        choiceQuestion = question?.text;
        const shownChoices = windowAround(choices.length, choiceFocus ?? 0, CHOICE_ROWS);
        const choiceLines = choices.length
            ? [
                  style.muted(editor.empty ? 'Offered answers (↑↓ choose, Enter sends, or write your own):' : 'Offered answers (empty your message to choose one):'),
                  ...(shownChoices.start > 0 ? [style.muted(`    ↑ ${shownChoices.start} more`)] : []),
                  ...choices.slice(shownChoices.start, shownChoices.end).map((choice, offset) => {
                      const index = shownChoices.start + offset;
                      const focused = index === choiceFocus;
                      return `${focused ? style.accent(marks.pointer) : ' '} ${style.accent(index < 9 ? `[${index + 1}]` : '   ')} ${focused ? style.bold(choice) : choice}`;
                  }),
                  ...(shownChoices.end < choices.length ? [style.muted(`    ↓ ${choices.length - shownChoices.end} more`)] : []),
              ]
            : [];
        const layout = editor.layout(width - 6, 5);
        const attaching = input.attaching;
        const status = input.status(width - 6);
        const composer = renderPanel({
            title: busy || (question ? 'Your answer or question' : 'Message'),
            // Voice belongs beside this composer (also before the first message of a new chat); typing stays available.
            ...(voiceAction() ? { titleRight: voiceAction() } : {}),
            lines: [
                ...choiceLines,
                ...(attaching ? [`${style.bold('Attach file:')} ${attaching.layout(width - 22, 1).lines[0] ?? ''}`] : editor.empty ? [style.muted('Type a message… (Enter sends, Shift+Enter/Ctrl+J newline, Ctrl+V pastes text/images/files)')] : layout.lines),
                ...(status ? [status.tone === 'warning' ? style.warning(status.text) : style.muted(status.text)] : []),
            ],
            width,
            tone: 'default',
            unicode: terminal.unicode,
            style,
        });
        const keys = input.keys().map((key) => key.replace(/^Enter submit$/, choiceFocus === undefined ? 'Enter send' : 'Enter send selected answer').replace(/^Esc cancel$/, choiceFocus !== undefined ? 'Esc back to your message' : options.embedded ? 'Esc back' : 'Ctrl+C close'));
        const main = keys.filter((key) => /^(?:Enter|Esc|Ctrl\+C) /.test(key));
        const legend = fitLegend([...main, ...(name && handoffSupported ? ['Ctrl+B browser tabs'] : []), ...voiceKeys(), ...keys.filter((key) => !main.includes(key)), 'PgUp/PgDn scroll', ...(choiceFocus === undefined && choices.length && editor.empty ? ['↑↓ choose an answer', ...(terminal.pointer ? [POINTER_PICK_HINT] : [])] : []), ...(detail?.messages.some((message) => message.phase === 'progress') ? [`Ctrl+R ${showThinking ? 'hide' : 'show'} thinking`] : [])], width);
        // On its own line: behind the long legend a failed send would be cut off.
        const noticeLines = notice ? wrap(`${marks.arrow} ${notice}`, width - 4).map((line) => `  ${line}`) : [];
        const available = Math.max(3, height - top.length - composer.length - noticeLines.length - 1);
        const body: string[] = [];
        /** The 1-based message each body line belongs to (for what the viewport actually displays). */
        const lineMessages: Array<number | undefined> = [];
        const positions = new Map((detail?.messages ?? []).map((message, index) => [message as object, index + 1]));
        /** Messages the chat's (live or just ended) call saved from speech, with their recording state. */
        const spoken = new Map((detail?.voice?.spoken ?? []).map((entry) => [entry.message, entry.recording] as const));
        const unseen = new Set((detail?.summary.pings ?? []).map((ping) => ping.message));
        for (const item of collapseThinking(detail?.messages ?? [])) {
            while (lineMessages.length < body.length) lineMessages.push(undefined);
            // A final reply's interim progress is one Thinking line (Ctrl+R expands it); the Book keeps it all.
            if (item.kind === 'thinking') {
                body.push(style.muted(`${item.sender} · Thinking${item.elapsedMs !== undefined ? ` · ${formatDuration(item.elapsedMs)}` : ''}${showThinking ? '' : '  (Ctrl+R shows it)'}`));
                if (showThinking) {
                    for (const message of item.messages) {
                        for (const line of wrap(replyProgressBody(message.text, message.steps), width - 6)) body.push(style.muted(`    ${line}`));
                    }
                }
                continue;
            }
            const message = item.message;
            const position = positions.get(message);
            const user = message.sender.replace(/^@/, '').toLowerCase() === 'user';
            // An unseen explicit User ping is marked until an active viewer has actually displayed it.
            const pinged = position !== undefined && unseen.has(position) ? ` ${style.warning(`${marks.warn} asks you (new)`)}` : '';
            body.push(`${user ? style.accent(style.bold('You')) : style.bold(message.sender)} ${style.muted(`${message.at}${message.phase === 'progress' ? ' · working…' : ''}`)}${pinged}`);
            const content = message.phase === 'progress' ? replyProgressBody(message.text, message.steps) : message.text;
            for (const line of wrap(content, width - 4)) body.push(`  ${message.phase === 'progress' ? style.muted(line) : line}`);
            if (message.choices?.length) body.push(`  ${style.muted(`offered: ${message.choices.join(' | ')}`)}`);
            // A spoken message carries the Voice indicator with its actual capture state (typed messages none); its
            // recording is another form of this same message (not an attachment) and replaying it never resends it.
            const recorded = (message as Pick<ChatMessage, 'audio'>).audio;
            const voice = messageVoiceLabel(recorded, position !== undefined ? spoken.get(position) : undefined);
            if (voice) body.push(`  ${style.accent('♪')} ${style.muted(`${voice}${recorded?.length ? ` · replay ${truncate(recorded.map((segment) => segment.path).join(', '), Math.max(16, width - voice.length - 16))}` : ''}`)}`);
            while (lineMessages.length < body.length) lineMessages.push(position);
            body.push('');
        }
        while (lineMessages.length < body.length) lineMessages.push(undefined);
        // The reply being written now: available progress and streamed text, the same in every client.
        const live = detail?.live;
        if (live) {
            body.push(`${style.bold(live.sender)} ${style.muted(`is replying · ${formatDuration(Date.now() - Date.parse(live.startedAt))}`)}`);
            const activity = live.steps?.length ? live.steps.slice(-4).map(replyProgressLine) : live.activity.slice(-4);
            for (const step of activity) for (const line of wrap(step, width - 4)) body.push(style.muted(`  ${line}`));
            if (live.text) for (const line of wrap(live.text, width - 4)) body.push(`  ${line}`);
            body.push('');
        }
        // A failed reply is rechecked automatically: its cause and next attempt, never a Retry question.
        const recheck = detail?.recheck;
        if (!live && recheck) {
            body.push(style.muted(`${marks.wait} The reply failed (${truncate(recheck.cause, width - 40)}). Automatic recheck ${formatShortTime(Date.parse(recheck.nextAt), Date.now())}; writing again retries now.`));
        } else if (!live && detail && awaitsReply(detail) && detail.summary.status === 'open') {
            body.push(style.muted(source.replies ? `${marks.wait} Waiting for ${detail.summary.agent ?? 'the agent'}'s reply…` : `${marks.wait} The reply is written when the project's service runs (\`ptbk start\`).`));
        }
        // Outstanding requests: who is responsible and when it is rechecked (inspection never triggers a check).
        for (const request of detail?.requests ?? []) body.push(style.muted(truncate(`${marks.wait} ${requestSupervisionLine(request)}`, width - 2)));
        scroll = Math.max(0, Math.min(scroll, Math.max(0, body.length - available)));
        const end = body.length - scroll;
        const visible = body.slice(Math.max(0, end - available), end);
        // The scroll indicator replaces the last visible line, so that line is not displayed.
        const displayed = new Set(lineMessages.slice(Math.max(0, end - available), scroll > 0 ? end - 1 : end).filter((position): position is number => position !== undefined));
        while (visible.length < available) visible.unshift('');
        if (scroll > 0) visible[visible.length - 1] = style.muted(`  ↓ ${scroll} more line(s) below (PgDn)`);
        // The composer's text stands below its title border and the offered answers, inside its side border.
        const textRow = top.length + visible.length + 1 + choiceLines.length;
        const attachColumn = 2 + stringWidth('Attach file: ');
        const pathLayout = attaching?.layout(width - 22, 1);
        field = attaching ? undefined : { row: textRow, column: 2, rows: Math.max(1, layout.lines.length), offsetAt: layout.offsetAt };
        attachField = pathLayout && { row: textRow, column: attachColumn, rows: 1, offsetAt: pathLayout.offsetAt };
        choiceRows = { row: top.length + visible.length + 2 + (shownChoices.start > 0 ? 1 : 0), first: shownChoices.start, count: shownChoices.end - shownChoices.start };
        // A focused answer is the focus: the composer's cursor returns with it.
        const cursor = choiceFocus !== undefined ? undefined : pathLayout ? { row: textRow, column: attachColumn + pathLayout.cursor.column } : { row: textRow + (editor.empty ? 0 : layout.cursor.row), column: 2 + (editor.empty ? 0 : layout.cursor.column) };
        const lines = [...top, ...visible.map((line) => truncate(line, width)), ...composer, ...noticeLines];
        const targets: PointerTarget[] = terminal.pointer && handoffSupported ? handoffRows.filter((item) => item.row < height).map((item) => ({
            row: item.row, column: 2, width: item.width, height: 1, id: `browser-handoff:${item.id}`, activate: () => void openBrowserHandoffs(item.id),
        })) : [];
        const view = `chat:${name ?? ''}:${String(Boolean(attaching))}:${choiceQuestion ?? ''}:${choiceFocus ?? ''}`;
        const footer = terminal.pointer && lines.length < height ? pointerLegend(legend, { row: lines.length, column: 0, width }, style, targets, onKey) : legend;
        screen.draw([...lines, style.muted(footer)], cursor, undefined, () => {
            if (!closed && terminal.pointer) pointer.show(view, targets);
            markDisplayed(displayed);
        });
    };

    /**
     * Reports the unseen calling messages the viewport displays now as seen, only while the operator actively uses this
     * chat (shared with every client; the question keeps waiting).
     */
    const markDisplayed = (displayed: ReadonlySet<number>): void => {
        if (closed || !terminalHasFocus() || !name || !detail || !source.seen || Date.now() - lastInput > ACTIVE_VIEWING_MS) return;
        const chat = name;
        const fresh = (detail.summary.pings ?? []).filter((ping) => displayed.has(ping.message) && !reportedSeen.has(ping.id));
        if (!fresh.length) return;
        for (const ping of fresh) reportedSeen.add(ping.id);
        void source.seen(chat, fresh.map((ping) => ping.message)).then(
            () => refresh(),
            () => {
                // Not recorded: a later display tries again.
                for (const ping of fresh) reportedSeen.delete(ping.id);
            },
        );
    };

    /** The composer's voice action: start voice in this chat, or the live call's end shortcut. */
    const voiceAction = (): string | undefined => {
        if (!source.voice || (!name && !source.open)) return undefined;
        return voiceLive(detail?.voice) ? 'Voice live · Ctrl+G end voice chat' : 'Ctrl+G start voice chat';
    };

    /** The voice shortcuts that apply now (shown, never silently capturing typed text). */
    const voiceKeys = (): string[] => {
        if (!source.voice || (!name && !source.open)) return [];
        return voiceLive(detail?.voice) ? [`Ctrl+G end voice`, `Ctrl+N ${detail!.voice!.micMuted ? 'unmute' : 'mute'} mic`, `Ctrl+X ${detail!.voice!.outputMuted ? 'unmute' : 'mute'} sound`] : ['Ctrl+G start voice chat'];
    };

    /** Starts or ends voice in this chat; failures keep text chat and the draft. */
    const toggleVoice = async (): Promise<void> => {
        if (voiceBusy) return;
        if (!source.voice) {
            notice = 'Voice needs the project engine running on this computer (`ptbk start`).';
            return draw();
        }
        if (!name && (target.kind !== 'new' || !source.open)) {
            notice = 'Send a first message to create the chat, then start voice in it (this engine cannot prepare an empty chat).';
            return draw();
        }
        voiceBusy = true;
        try {
            // A new chat view gets its ordinary Book first (no message, nothing dispatched); the first spoken or typed
            // message enters it. The view's request key makes a concurrent first send or a retry land in the same chat.
            if (!name && target.kind === 'new' && source.open) {
                if (remoteTerminal(process.env)) throw new Error('Voice uses this computer’s microphone and speakers; over SSH they are not available. Text chat keeps working.');
                notice = 'Preparing the chat for voice…';
                draw();
                name = (await source.open(target.agent.reference, target.title, requestKey)).name;
                await refresh();
            }
            const chat = name!;
            if (voiceLive(detail?.voice)) {
                await source.voice.control(chat, 'end');
                notice = 'Voice ended. The chat and its work continue; your draft is kept.';
            } else if (remoteTerminal(process.env)) {
                notice = 'Voice uses this computer’s microphone and speakers; over SSH they are not available. Text chat keeps working.';
            } else {
                notice = 'Starting voice…';
                draw();
                const voice = source.voice;
                const started = await voice.start(chat);
                await voiceRelay?.relay.close();
                // The call's own temporary server in this process; the project HTTP server is not involved.
                const relay = await VoiceSurfaceRelay.open({
                    agent: started.call.agent,
                    chat,
                    channel: {
                        media: async (input) => await voice.media(chat, started.grant, input),
                        events: async (after) => await voice.events(chat, started.grant, after),
                    },
                    onState: (state) => {
                        if (voiceRelay?.relay !== relay) return;
                        voiceRelay.state = state;
                        if (state === 'expired') notice = 'The voice page was not opened in time, so the call ended. Ctrl+G starts voice again.';
                        draw();
                    },
                });
                voiceRelay = { chat, relay, state: 'waiting', opened: false };
                voiceRelay.opened = await openInBrowser(relay.url);
                notice = voiceRelay.opened ? 'Waiting for browser: the voice page opened there; allow the microphone. Controls stay here.' : 'Waiting for browser: open the voice link below in a browser on this computer.';
            }
        } catch (error) {
            notice = `Voice is not available: ${errorMessage(error)}`;
        } finally {
            voiceBusy = false;
        }
        await refresh();
    };

    /** Mutes or unmutes the live call's microphone or sound. */
    const muteVoice = async (side: 'mic' | 'output'): Promise<void> => {
        const call = detail?.voice;
        if (!source.voice || !name || !call || !voiceLive(call) || voiceBusy) return;
        voiceBusy = true;
        try {
            const muted = side === 'mic' ? call.micMuted : call.outputMuted;
            await source.voice.control(name, `${muted ? 'unmute' : 'mute'}-${side}`);
        } catch (error) {
            notice = errorMessage(error);
        } finally {
            voiceBusy = false;
        }
        await refresh();
    };

    /** Opens the trusted tab chooser without changing the draft or treating a chat reply as a handoff. */
    const openBrowserHandoffs = async (id?: string): Promise<void> => {
        if (handoffBusy) return;
        if (!name || !handoffPresenter || !handoffSupported) {
            notice = remoteHandoff ? 'Open this chat in the App to control a tab from another computer.' : 'Browser tabs require a chat with work on a running engine that supports handoffs.';
            return draw();
        }
        handoffBusy = true;
        try {
            const result = await handoffPresenter.choose(terminal, { chat: name }, async (prompt) => {
                if (closed) return undefined;
                handoffMenuOpen = true;
                pointer.clear();
                keyboard.stop();
                screen.leave();
                try {
                    return await prompt();
                } finally {
                    if (!closed) {
                        screen.enter();
                        screen.invalidate();
                        keyboard.start();
                    }
                    handoffMenuOpen = false;
                    draw();
                }
            }, id);
            if (result) notice = result;
        } catch (error) {
            notice = `Browser tabs: ${errorMessage(error)}`;
        } finally {
            handoffBusy = false;
        }
        await refreshHandoffs();
        draw();
    };

    /** Reads handoff summaries only; enumerating browser tabs is reserved for an explicit chooser action. */
    const refreshHandoffs = async (): Promise<void> => {
        const channel = source.browserHandoffs;
        const chat = name;
        if (!channel || !chat || !handoffSupported || handoffReadBusy || closed) return;
        handoffReadBusy = true;
        try {
            const listing = await listBrowserHandoffs(channel, { chat });
            if (!closed && name === chat) handoffs = listing.handoffs;
        } catch (error) {
            if (/unknown (?:control|tab control) method/i.test(errorMessage(error))) handoffSupported = false;
        } finally {
            handoffReadBusy = false;
        }
        draw();
    };

    const refresh = async (): Promise<void> => {
        if (!name || closed) return;
        void refreshHandoffs();
        // This terminal controls a live call: its heartbeat keeps the lease (a lost terminal ends the call).
        if (source.voice && voiceLive(detail?.voice)) await source.voice.heartbeat(name).catch(() => undefined);
        try {
            const next = await source.get(name);
            const changed = !detail || next.messages.length !== detail.messages.length || next.summary.status !== detail.summary.status;
            // Live progress redraws every refresh (it changes without new messages).
            detail = next;
            if (changed) await source.read(name).catch(() => undefined);
        } catch (error) {
            notice = errorMessage(error);
        }
        draw();
    };

    const submit = async (text: string, segments?: readonly ComposedSegment[]): Promise<void> => {
        const attached = segments?.some((segment) => segment.type === 'attachment') ? segments : undefined;
        if ((!text.trim() && !attached) || busy) return;
        busy = 'Saving…';
        draw();
        try {
            if (!name && target.kind === 'new') {
                const created = await source.create(target.agent.reference, text, target.title, attached, requestKey);
                name = created.name;
                notice = savedNotice(created);
            } else if (name) {
                const sent = await source.send(name, text, detail?.messages.length, attached);
                notice = savedNotice(sent);
            }
            input.clear();
            projectClient.cue('send');
            scroll = 0;
        } catch (error) {
            // The draft stays in the composer; nothing is lost on a rejected or failed write.
            notice = `Not sent: ${errorMessage(error)}`;
        } finally {
            busy = '';
        }
        await refresh();
    };

    const close = (): void => {
        if (closed) return;
        closed = true;
        pointer.clear();
        // Leaving the chat ends its voice call (the chat, its history and its work continue) and its media surface.
        if (source.voice && name && voiceLive(detail?.voice)) void source.voice.control(name, 'end').catch(() => undefined);
        void voiceRelay?.relay.close('The terminal chat was closed, so the voice call ended.');
        voiceRelay = undefined;
        keyboard.stop();
        clearInterval(timer);
        if (!options.projectClient) projectClient.close();
        process.stdout.off('resize', onResize);
        if (ownsScreen) screen.leave();
        finish?.();
    };

    /** A press places the cursor, or focuses an offered answer and sends the focused one (with an empty composer); the wheel scrolls the conversation. */
    const onPointer = (event: PointerInput): void => {
        if (pointer.click(event) || event.action === 'release' || event.modified) return;
        if (event.action !== 'press') {
            pointer.cancel();
            scroll = Math.max(0, scroll + (event.action === 'wheel-up' ? WHEEL_LINES : -WHEEL_LINES));
            return draw();
        }
        const offset = event.row - choiceRows.row;
        if (offset >= 0 && offset < choiceRows.count) {
            const index = choiceRows.first + offset;
            const choice = awaited()?.choices?.[index];
            if (choice === undefined) return;
            if (!editor.empty || input.attaching) {
                notice = 'Your message stays: empty it to choose an offered answer.';
            } else if (index === choiceFocus) {
                return void submit(choice);
            } else choiceFocus = index;
            return draw();
        }
        choiceFocus = undefined;
        input.point(event, field, attachField);
        draw();
    };

    const onKey = (event: KeyEvent): void => {
        lastInput = Date.now();
        if (event.type === 'pointer') return onPointer(event);
        pointer.cancel();
        if (event.type === 'key' && event.name === 'c' && event.ctrl) return close();
        if (event.type === 'key' && event.name === 'r' && event.ctrl) {
            showThinking = !showThinking;
            return draw();
        }
        if (event.type === 'key' && event.ctrl && event.name === 'b') return void openBrowserHandoffs();
        if (event.type === 'key' && event.ctrl && event.name === 'g') return void toggleVoice();
        if (event.type === 'key' && event.ctrl && (event.name === 'n' || event.name === 'x') && voiceLive(detail?.voice)) return void muteVoice(event.name === 'n' ? 'mic' : 'output');
        // With an empty composer the arrows reach the offered answers: selectable, however many there are.
        const offered = awaited()?.choices ?? [];
        if (event.type === 'key' && offered.length && editor.empty && !input.attaching) {
            if (event.name === 'up' || event.name === 'down') {
                const step = event.name === 'down' ? 1 : -1;
                choiceFocus = choiceFocus === undefined ? (step > 0 ? 0 : offered.length - 1) : (choiceFocus + step + offered.length) % offered.length;
                return draw();
            }
            if (choiceFocus !== undefined && event.name === 'enter') {
                void submit(offered[choiceFocus]!);
                return;
            }
            if (choiceFocus !== undefined && event.name === 'escape') {
                choiceFocus = undefined;
                return draw();
            }
        }
        if (event.type === 'key' && event.name === 'escape' && options.embedded && !input.attaching) return close();
        if (event.type === 'key' && event.name === 'pageup') {
            scroll += Math.max(1, terminal.rows() - 12);
            return draw();
        }
        if (event.type === 'key' && event.name === 'pagedown') {
            scroll = Math.max(0, scroll - Math.max(1, terminal.rows() - 12));
            return draw();
        }
        const question = awaited();
        if (event.type === 'text' && editor.empty && question?.choices?.length && /^[1-9]$/.test(event.text) && Number(event.text) <= question.choices.length) {
            void submit(question.choices[Number(event.text) - 1]!);
            return;
        }
        const action = input.handle(event);
        if (action === 'submit') void submit(editor.value, input.segments());
        draw();
    };

    const keyboard = new KeyboardSession(onKey);
    const onResize = (): void => {
        pointer.clear();
        screen.invalidate();
        draw();
    };
    if (ownsScreen) screen.enter();
    else screen.invalidate();
    if (terminal.pointer) keyboard.trackPointer(true, { releases: true });
    keyboard.start();
    if (!options.projectClient) projectClient.start();
    process.stdout.on('resize', onResize);
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    await refresh();
    draw();
    await done;
    if (!options.browserHandoffs) await handoffPresenter?.close();
    return name;
}

/**
 * Plain chat listing (noninteractive output and `ptbk chat --list`).
 *
 * @private chat client
 */
export function renderChatList(chats: readonly ChatSummary[]): string {
    if (!chats.length) return 'No chats yet. Start one with `ptbk chat`.\n';
    return `${chats
        .map(
            (chat) =>
                `${chat.status === 'waiting-for-user' ? '[waiting for you] ' : chat.status === 'resolved' ? '[resolved] ' : ''}${chat.name}${chat.unread ? ` (${chat.unread} unread)` : ''}${chat.title && chat.title !== chat.name ? `\n  title: ${chat.title}` : ''}\n  ${chat.members.join(', ')} · ${chat.messages} message(s)${chat.links.length ? ` · ${chat.links.join(', ')}` : ''} · ${chat.path}${chat.last ? `\n  ${chat.last.sender}: ${chat.last.preview}` : ''}`,
        )
        .join('\n')}\n`;
}

/**
 * The truthful outcome of a sent message: saved in every case, committed only when a commit exists.
 */
function savedNotice(sent: ChatSent): string {
    if (sent.commit) return `Saved and committed (${sent.commit.slice(0, 8)}).`;
    if (sent.persistence === 'pending') return 'Saved; its commit follows shortly.';
    return 'Saved.';
}

/**
 * One line describing an outstanding request's responsible agent and its actual relevance check state.
 *
 * @private chat client
 */
export function requestSupervisionLine(request: NonNullable<ChatDetail['requests']>[number], now: number = Date.now()): string {
    const check = request.check;
    const state = !check
        ? ''
        : check.state === 'paused'
          ? 'its automatic check waits while the engine is paused'
          : check.state === 'unavailable'
            ? `its check is pending${check.lastOutcome ? ` (${check.lastOutcome})` : ''}`
            : check.state === 'checking'
              ? 'checking whether it is still needed now'
              : `checks whether it is still needed ${formatShortTime(Date.parse(check.nextAt), now)}`;
    return `Message ${request.message} waits for you · ${request.owner} is responsible${state ? ` and ${state}` : ''}.`;
}
