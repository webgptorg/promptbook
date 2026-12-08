import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createClient } from '@supabase/supabase-js';
import { $getTableName } from '@/src/database/$getTableName';
import { $provideSupabaseForServer } from '@/src/database/$provideSupabaseForServer';
import { markTaskTerminalLogFinished } from '../taskTerminal/taskTerminalLog';
import { finalizeUserChatJob } from './finalizeUserChatJob';

jest.mock('@/src/database/$getTableName', () => ({ $getTableName: jest.fn() }));
jest.mock('@/src/database/$provideSupabaseForServer', () => ({ $provideSupabaseForServer: jest.fn() }));
jest.mock('../taskTerminal/taskTerminalLog', () => ({ markTaskTerminalLogFinished: jest.fn() }));

/**
 * Values used to prove finalization does not require the direct PostgreSQL connection.
 */
const ORIGINAL_ENVIRONMENT = process.env;
const EXPIRED_LEASE = '2026-04-15T07:35:11.872Z';

describe('finalizeUserChatJob using PostgREST without a direct PostgreSQL connection', () => {
    const fetchMock = jest.fn<typeof fetch>();

    beforeEach(() => {
        process.env = { ...ORIGINAL_ENVIRONMENT, PTBK_AGENTS_SERVER_DATABASE: 'supabase' };
        delete process.env.POSTGRES_URL;
        delete process.env.DATABASE_URL;
        jest.clearAllMocks();
        fetchMock.mockReset();
        jest.mocked($provideSupabaseForServer).mockReturnValue(
            createClient('https://supabase.example.invalid', 'service-role-placeholder', {
                auth: { persistSession: false, autoRefreshToken: false },
                global: { fetch: fetchMock },
            }),
        );
    });

    afterEach(() => {
        process.env = ORIGINAL_ENVIRONMENT;
    });

    it('persists completion to the current tenant table through the API', async () => {
        jest.mocked($getTableName).mockResolvedValueOnce('alpha_UserChatJob' as 'UserChatJob');
        fetchMock.mockResolvedValueOnce(Response.json({ id: 'same-job', status: 'COMPLETED', provider: 'test' }));

        await expect(
            finalizeUserChatJob({ jobId: 'same-job', status: 'COMPLETED', provider: 'test' }),
        ).resolves.toMatchObject({ id: 'same-job', status: 'COMPLETED', provider: 'test' });

        const [request, init] = fetchMock.mock.calls[0]!;
        const url = new URL(String(request));
        expect(url.pathname).toBe('/rest/v1/alpha_UserChatJob');
        expect(url.searchParams.get('id')).toBe('eq.same-job');
        expect(init?.method).toBe('PATCH');
        expect(JSON.parse(String(init?.body))).toMatchObject({ status: 'COMPLETED', provider: 'test' });
        expect(markTaskTerminalLogFinished).toHaveBeenCalledWith('same-job', { isSuccessful: true });
    });

    it('writes failure details and requires the same expired attempt in the other tenant', async () => {
        jest.mocked($getTableName).mockResolvedValueOnce('beta_UserChatJob' as 'UserChatJob');
        fetchMock.mockResolvedValueOnce(Response.json({ id: 'same-job', status: 'FAILED', attemptCount: 3 }));

        await expect(
            finalizeUserChatJob({
                jobId: 'same-job',
                status: 'FAILED',
                failureReason: 'Expired lease',
                failureDetails: '{"source":"recovery"}',
                expectedState: { status: 'RUNNING', attemptCount: 3, expiredLeaseAt: EXPIRED_LEASE },
            }),
        ).resolves.toMatchObject({ status: 'FAILED', attemptCount: 3 });

        const [request, init] = fetchMock.mock.calls[0]!;
        const url = new URL(String(request));
        expect(url.pathname).toBe('/rest/v1/beta_UserChatJob');
        expect(url.searchParams.get('status')).toBe('eq.RUNNING');
        expect(url.searchParams.get('attemptCount')).toBe('eq.3');
        expect(url.searchParams.getAll('leaseExpiresAt')).toEqual([
            `eq.${EXPIRED_LEASE}`,
            expect.stringMatching(/^lte\./),
        ]);
        expect(JSON.parse(String(init?.body))).toMatchObject({
            failureReason: 'Expired lease',
            failureDetails: '{"source":"recovery"}',
        });
    });

    it('does not finish task logging when the guarded write loses to a heartbeat', async () => {
        jest.mocked($getTableName).mockResolvedValueOnce('alpha_UserChatJob' as 'UserChatJob');
        fetchMock.mockResolvedValueOnce(
            Response.json(
                {
                    code: 'PGRST116',
                    message: 'Cannot coerce the result to a single JSON object',
                    details: 'The result contains 0 rows',
                },
                { status: 406 },
            ),
        );

        await expect(
            finalizeUserChatJob({
                jobId: 'same-job',
                status: 'FAILED',
                expectedState: { status: 'RUNNING', attemptCount: 3, expiredLeaseAt: EXPIRED_LEASE },
            }),
        ).resolves.toBeNull();
        expect(markTaskTerminalLogFinished).not.toHaveBeenCalled();
    });

    it('surfaces an actual database error instead of treating it as a lost race', async () => {
        jest.mocked($getTableName).mockResolvedValueOnce('alpha_UserChatJob' as 'UserChatJob');
        fetchMock.mockResolvedValueOnce(
            Response.json({ code: 'XX000', message: 'database unavailable' }, { status: 500 }),
        );

        await expect(finalizeUserChatJob({ jobId: 'same-job', status: 'FAILED' })).rejects.toThrow(
            'database unavailable',
        );
        expect(markTaskTerminalLogFinished).not.toHaveBeenCalled();
    });
});
