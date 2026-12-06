import type { ReplyStep } from '../chats/reply-steps.js';
import { replyToolAction, type ReplyToolAction } from '../chats/reply-tool-action.js';
import { stripAnsi } from './ansi.js';

/** Console labels for the same actions the App localizes. */
const TOOL_LABEL: Readonly<Record<ReplyToolAction, string>> = {
    'task.create': 'Creating a task',
    'file.read': 'Reading a file',
    'file.search': 'Searching the project',
    'file.edit': 'Editing files',
    'web.search': 'Searching the web',
    'web.open': 'Loading a web page',
    'command.run': 'Running a command',
};

/**
 * Shows what the agent is doing next to the original tool ID. Arguments are not needed to describe the action.
 * @private terminal UI
 */
export function replyProgressLine(step: ReplyStep): string {
    if (step.kind === 'tool') {
        const action = replyToolAction(step.tool);
        const label = action === undefined ? 'Working on the next step' : TOOL_LABEL[action];
        const tool = stripAnsi(step.tool ?? '').replace(/\p{Cc}/gu, '').trim();
        return tool ? `${label} · ${tool}` : label;
    }
    const note = stripAnsi(step.text).replace(/\p{Cc}/gu, '');
    if (step.kind === 'reasoning') return note ? `Thinking: ${note}` : 'Thinking';
    return note;
}

/**
 * Renders saved structured steps instead of their flattened diagnostics. Keeps partial reply text and unfinished notes.
 * @private terminal UI
 */
export function replyProgressBody(text: string, steps: readonly ReplyStep[] | undefined): string {
    if (!steps?.length) return text;
    const remainder = text.replace(/^(?:- [^\r\n]*(?:\r?\n|$))+/, '').trimStart();
    return [...steps.map(replyProgressLine), ...(remainder ? ['', remainder] : [])].join('\n');
}
