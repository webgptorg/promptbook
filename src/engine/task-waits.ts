import { normalizeAgentName } from '../book/references.js';
import { pingId } from '../chats/attention.js';
import type { ActiveRecord } from './state.js';

/** The owner of a task's human wait. Its identity comes from the checkpoint, never the displayed task title.
 * @private shared attention projection
 */
export type TaskWait =
    | { readonly kind: 'wallet'; readonly requestId: string }
    | { readonly kind: 'chat-question'; readonly chatId: string; readonly questionId: string; readonly message: number };

/** The question position is fixed when asked, unlike the moving cursor that detects a later reply.
 * Old checkpoints can be linked when their saved position still identifies an outstanding question.
 * @private shared attention projection
 */
export function taskWaits(records: readonly ActiveRecord[], legacyQuestions: ReadonlySet<string>): ReadonlyMap<string, TaskWait> {
    const waits = new Map<string, TaskWait>();
    for (const record of records) {
        if (record.phase !== 'awaiting-user') continue;
        const key = record.taskKey || normalizeAgentName(record.taskTitle);
        if (record.waitingWallet) {
            waits.set(key, { kind: 'wallet', requestId: record.waitingWallet });
        } else if (record.waitingChat) {
            const message = record.waitingChatMessage ?? record.awaitedMessages;
            if (!message) continue;
            const questionId = pingId(normalizeAgentName(record.waitingChat), message);
            if (record.waitingChatMessage !== undefined || legacyQuestions.has(questionId)) {
                waits.set(key, { kind: 'chat-question', chatId: record.waitingChat, questionId, message });
            }
        }
    }
    return waits;
}

/** The part of a task's projection that identifies the human action it is waiting on.
 * @private shared attention projection
 */
export type TaskWaitOwner = {
    readonly readiness: string;
    readonly waitingFor?: TaskWait | undefined;
    readonly waitingChat?: string | undefined;
    readonly waitingWallet?: true | undefined;
};

/** Only a task that asks for an action of its own contributes Tasks attention. The other domains count theirs.
 * @private shared attention projection
 */
export function isStandaloneTaskWait(task: TaskWaitOwner): boolean {
    return task.readiness === 'awaiting-user' && !task.waitingFor && !task.waitingChat && !task.waitingWallet;
}

/** Reverse links: all tasks whose checkpoints name the same Wallet request, grouped by the request ID.
 * @private shared attention projection
 */
export function tasksByWalletRequest<T extends TaskWaitOwner>(tasks: readonly T[]): ReadonlyMap<string, readonly T[]> {
    const result = new Map<string, T[]>();
    for (const task of tasks) {
        const wait = task.waitingFor;
        if (task.readiness !== 'awaiting-user' || wait?.kind !== 'wallet') continue;
        const existing = result.get(wait.requestId);
        if (existing) existing.push(task);
        else result.set(wait.requestId, [task]);
    }
    return result;
}
