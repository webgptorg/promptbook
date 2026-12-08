import { createUserChatJobFailureDetails } from './createUserChatJobFailureDetails';
import type { ExpiredRunningUserChatJobRuntimeSnapshot } from './expiredRunningUserChatJobDiagnostics';
import {
    createExpiredRunningUserChatJobFailureDiagnostics,
    loadExpiredRunningUserChatJobRuntimeSnapshot,
    logExpiredRunningUserChatJob,
} from './expiredRunningUserChatJobDiagnostics';
import { listExpiredRunningUserChatJobs } from './listExpiredRunningUserChatJobs';
import { persistUserChatJobTerminalState } from './persistUserChatJobTerminalState';
import type { UserChatJobRecord } from './UserChatJobRecord';
import { EXPIRED_RUNNING_USER_CHAT_JOB_FAILURE_REASON } from './userChatJobState';

/**
 * Attempts expiry recovery for a job snapshot shared by both the worker and the chat reader.
 * A concurrent heartbeat, terminal update or retry makes this recovery a no-op.
 */
export async function recoverExpiredRunningUserChatJob(options: {
    job: UserChatJobRecord;
    runtimeSnapshot: ExpiredRunningUserChatJobRuntimeSnapshot;
    source: 'recoverExpiredRunningUserChatJobs' | 'reconcileUserChatActiveJobs';
}): Promise<boolean> {
    const { job, runtimeSnapshot, source } = options;
    if (!job.leaseExpiresAt) {
        return false;
    }

    try {
        const diagnostics = createExpiredRunningUserChatJobFailureDiagnostics({ job, runtimeSnapshot });
        const failureDetails = createUserChatJobFailureDetails({
            job,
            summary: EXPIRED_RUNNING_USER_CHAT_JOB_FAILURE_REASON,
            source,
            recordedAt: runtimeSnapshot.recordedAt,
            provider: job.provider,
            diagnostics,
        });

        const didRecover = await persistUserChatJobTerminalState({
            job,
            status: 'FAILED',
            provider: job.provider,
            failureReason: EXPIRED_RUNNING_USER_CHAT_JOB_FAILURE_REASON,
            failureDetails,
            expiredLease: { attemptCount: job.attemptCount, leaseExpiresAt: job.leaseExpiresAt },
        });
        if (didRecover) {
            logExpiredRunningUserChatJob({ source, job, diagnostics });
        }

        return didRecover === true;
    } catch (error) {
        console.error('[user-chat-job] stale job recovery failed', {
            source,
            chatId: job.chatId,
            messageId: job.userMessageId,
            jobId: job.id,
            error,
        });
        return false;
    }
}

/**
 * Marks expired running jobs as failed without letting one failed write stop the rest of the batch.
 *
 * @private function of `userChat`
 */
export async function recoverExpiredRunningUserChatJobs(): Promise<number> {
    const expiredJobs = await listExpiredRunningUserChatJobs();
    if (expiredJobs.length === 0) {
        return 0;
    }

    const runtimeSnapshot = await loadExpiredRunningUserChatJobRuntimeSnapshot();
    let recoveredCount = 0;
    for (const job of expiredJobs) {
        if (
            await recoverExpiredRunningUserChatJob({
                job,
                runtimeSnapshot,
                source: 'recoverExpiredRunningUserChatJobs',
            })
        ) {
            recoveredCount++;
        }
    }

    return recoveredCount;
}
