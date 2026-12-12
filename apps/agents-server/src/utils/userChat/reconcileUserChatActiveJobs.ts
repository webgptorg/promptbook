import type { ChatMessage } from '@promptbook-local/types';
import type { ExpiredRunningUserChatJobRuntimeSnapshot } from './expiredRunningUserChatJobDiagnostics';
import { loadExpiredRunningUserChatJobRuntimeSnapshot } from './expiredRunningUserChatJobDiagnostics';
import { finalizeUserChatJob } from './finalizeUserChatJob';
import { recoverExpiredRunningUserChatJob } from './recoverExpiredRunningUserChatJobs';
import type { UserChatJobRecord } from './UserChatJobRecord';
import type { UserChatRecord } from './UserChatRecord';
import { isUserChatJobLeaseExpired, resolveTerminalUserChatJobStatusFromMessage } from './userChatJobState';

/**
 * Reconciles stale active jobs against the canonical assistant messages already stored in chat history.
 */
export async function reconcileUserChatActiveJobs(options: {
    chat: UserChatRecord;
    activeJobs: ReadonlyArray<UserChatJobRecord>;
}): Promise<boolean> {
    const now = new Date();
    let hasMutatedState = false;
    let runtimeSnapshot: ExpiredRunningUserChatJobRuntimeSnapshot | null = null;

    for (const activeJob of options.activeJobs) {
        const assistantMessage = options.chat.messages.find((message) => message.id === activeJob.assistantMessageId);
        const terminalStatus = assistantMessage ? resolveTerminalUserChatJobStatusFromMessage(assistantMessage) : null;

        if (terminalStatus) {
            const didFinalize = await finalizeActiveUserChatJob(activeJob, assistantMessage, terminalStatus);
            hasMutatedState = hasMutatedState || didFinalize;
            continue;
        }

        if (!isUserChatJobLeaseExpired(activeJob, now)) {
            continue;
        }

        runtimeSnapshot ||= await loadExpiredRunningUserChatJobRuntimeSnapshot();

        const didFailExpiredJob = await recoverExpiredRunningUserChatJob({
            job: activeJob,
            runtimeSnapshot,
            source: 'reconcileUserChatActiveJobs',
        });
        hasMutatedState = hasMutatedState || didFailExpiredJob;
    }

    return hasMutatedState;
}

/**
 * Finalizes one active job whose assistant message is already in a terminal lifecycle state.
 *
 * @private helper of `reconcileUserChatActiveJobs`
 */
async function finalizeActiveUserChatJob(
    job: UserChatJobRecord,
    assistantMessage: Pick<ChatMessage, 'lifecycleError'> | undefined,
    status: 'COMPLETED' | 'FAILED' | 'CANCELLED',
): Promise<boolean> {
    try {
        const finalizedJob = await finalizeUserChatJob({
            jobId: job.id,
            status,
            provider: job.provider,
            failureReason: assistantMessage?.lifecycleError ?? job.failureReason,
            expectedState: { status: job.status, attemptCount: job.attemptCount },
        });
        return Boolean(finalizedJob);
    } catch (error) {
        console.error('[user-chat] Failed to reconcile terminal active job', {
            chatId: job.chatId,
            messageId: job.userMessageId,
            jobId: job.id,
            status,
            error,
        });
        return false;
    }
}
