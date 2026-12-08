import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { listExpiredRunningUserChatJobs } from './listExpiredRunningUserChatJobs';
import { persistUserChatJobTerminalState } from './persistUserChatJobTerminalState';
import type { UserChatJobRecord } from './UserChatJobRecord';
import {
    loadExpiredRunningUserChatJobRuntimeSnapshot,
    logExpiredRunningUserChatJob,
} from './expiredRunningUserChatJobDiagnostics';
import { recoverExpiredRunningUserChatJobs } from './recoverExpiredRunningUserChatJobs';

jest.mock('./listExpiredRunningUserChatJobs', () => ({ listExpiredRunningUserChatJobs: jest.fn() }));
jest.mock('./persistUserChatJobTerminalState', () => ({ persistUserChatJobTerminalState: jest.fn() }));
jest.mock('./expiredRunningUserChatJobDiagnostics', () => ({
    createExpiredRunningUserChatJobFailureDiagnostics: jest.fn(),
    loadExpiredRunningUserChatJobRuntimeSnapshot: jest.fn(),
    logExpiredRunningUserChatJob: jest.fn(),
}));

/**
 * Builds an expired job for the recovery batch.
 */
function createJob(id: string): UserChatJobRecord {
    return {
        id,
        createdAt: '2026-04-15T07:10:00.000Z',
        updatedAt: '2026-04-15T07:10:30.000Z',
        chatId: `${id}-chat`,
        userId: 1,
        agentPermanentId: 'agent',
        userMessageId: 'user-message',
        assistantMessageId: 'assistant-message',
        clientMessageId: 'client-message',
        status: 'RUNNING',
        parameters: {},
        queuedAt: '2026-04-15T07:10:00.000Z',
        startedAt: '2026-04-15T07:10:00.000Z',
        completedAt: null,
        cancelRequestedAt: null,
        lastHeartbeatAt: '2026-04-15T07:10:30.000Z',
        leaseExpiresAt: '2026-04-15T07:20:30.000Z',
        attemptCount: 1,
        provider: 'test',
        failureReason: null,
    };
}

describe('recoverExpiredRunningUserChatJobs', () => {
    beforeEach(() => {
        jest.resetAllMocks();
        jest.mocked(loadExpiredRunningUserChatJobRuntimeSnapshot).mockResolvedValue({
            recordedAt: '2026-04-15T07:21:00.000Z',
            runtimeLimits: {
                workerRouteMaxDurationMs: 300_000,
                leaseDurationMs: 600_000,
                heartbeatIntervalMs: 30_000,
                heartbeatTimeoutMs: 10_000,
                heartbeatMaxConsecutiveFailures: 20,
                assistantMessagePersistIntervalMs: 5_000,
            },
            serverLimits: null,
            activeTasks: null,
            loadErrors: null,
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('reports the failed write once and continues recovering other jobs', async () => {
        const logError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const firstJob = createJob('job-1');
        const secondJob = createJob('job-2');
        const error = new Error('database write interrupted');
        jest.mocked(listExpiredRunningUserChatJobs).mockResolvedValue([firstJob, secondJob]);
        jest.mocked(persistUserChatJobTerminalState).mockRejectedValueOnce(error).mockResolvedValueOnce(true);

        await expect(recoverExpiredRunningUserChatJobs()).resolves.toBe(1);

        expect(logError).toHaveBeenCalledTimes(1);
        expect(logError).toHaveBeenCalledWith(
            '[user-chat-job] stale job recovery failed',
            expect.objectContaining({ jobId: firstJob.id, error }),
        );
        expect(logExpiredRunningUserChatJob).toHaveBeenCalledTimes(1);
        expect(logExpiredRunningUserChatJob).toHaveBeenCalledWith(expect.objectContaining({ job: secondJob }));
    });

    it('does not log a stale lease when a heartbeat or terminal state wins the guard', async () => {
        const job = createJob('job-1');
        jest.mocked(listExpiredRunningUserChatJobs).mockResolvedValue([job]);
        jest.mocked(persistUserChatJobTerminalState).mockResolvedValue(false);

        await expect(recoverExpiredRunningUserChatJobs()).resolves.toBe(0);
        expect(persistUserChatJobTerminalState).toHaveBeenCalledWith(
            expect.objectContaining({
                expiredLease: { attemptCount: job.attemptCount, leaseExpiresAt: job.leaseExpiresAt },
            }),
        );
        expect(logExpiredRunningUserChatJob).not.toHaveBeenCalled();
    });
});
