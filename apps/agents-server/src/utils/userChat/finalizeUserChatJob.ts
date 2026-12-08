import { markTaskTerminalLogFinished } from '../taskTerminal/taskTerminalLog';
import type { UserChatJobRow } from './UserChatJobRow';
import type { UserChatJobRecord, UserChatJobStatus } from './UserChatJobRecord';
import { mapUserChatJobRow } from './mapUserChatJobRow';
import { provideUserChatJobTable } from './provideUserChatJobTable';

/**
 * Final status values accepted when finishing one durable job.
 */
type FinalUserChatJobStatus = Extract<UserChatJobStatus, 'COMPLETED' | 'FAILED' | 'CANCELLED'>;

/**
 * Expected durable snapshot when reconciling a previously read job. A recovered lease must
 * still be the same expired lease, not a renewal or a different attempt.
 */
type ExpectedUserChatJobState = Pick<UserChatJobRecord, 'status' | 'attemptCount'> & {
    expiredLeaseAt?: string;
};

/**
 * Persists one final status via the same server-scoped database adapter as job creation and heartbeats.
 */
export async function finalizeUserChatJob(options: {
    jobId: string;
    status: FinalUserChatJobStatus;
    provider?: string | null;
    failureReason?: string | null;
    failureDetails?: string | null;
    expectedState?: ExpectedUserChatJobState;
}): Promise<UserChatJobRecord | null> {
    const nowIso = new Date().toISOString();
    const userChatJobTable = await provideUserChatJobTable();
    const terminalUpdate = {
        status: options.status,
        updatedAt: nowIso,
        completedAt: nowIso,
        lastHeartbeatAt: nowIso,
        leaseExpiresAt: nowIso,
        provider: options.provider ?? null,
        failureReason: options.failureReason ?? null,
        failureDetails: options.failureDetails ?? null,
    };
    let update = userChatJobTable.update(terminalUpdate).eq('id', options.jobId);

    if (options.expectedState) {
        update = update
            .eq('status', options.expectedState.status)
            .eq('attemptCount', options.expectedState.attemptCount);
        if (options.expectedState.expiredLeaseAt !== undefined) {
            update = update.eq('leaseExpiresAt', options.expectedState.expiredLeaseAt).lte('leaseExpiresAt', nowIso);
        }
    }

    const { data, error } = await update.select('*').maybeSingle();
    if (error) {
        throw new Error(`Failed to finalize user chat job "${options.jobId}": ${error.message}`, { cause: error });
    }

    if (!data) {
        return null;
    }

    markTaskTerminalLogFinished(options.jobId, { isSuccessful: options.status === 'COMPLETED' });
    return mapUserChatJobRow(data as UserChatJobRow);
}
