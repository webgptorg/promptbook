import { spaceTrim } from 'spacetrim';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const ORIGINAL_ENVIRONMENT = { ...process.env };

describe('$provideLocalSqliteSupabase', () => {
    let temporaryDirectory: string;

    beforeEach(() => {
        jest.resetModules();
        temporaryDirectory = mkdtempSync(join(tmpdir(), 'promptbook-sqlite-'));
        process.env = {
            ...ORIGINAL_ENVIRONMENT,
            PTBK_AGENTS_SERVER_SQLITE_PATH: join(temporaryDirectory, 'agents-server.sqlite'),
        };
        delete process.env.SERVERS;
        delete process.env.SUPABASE_TABLE_PREFIX;
    });

    afterEach(async () => {
        const { $resetLocalSqliteSupabaseForTests } = await import('./$provideLocalSqliteSupabase');

        $resetLocalSqliteSupabaseForTests();
        process.env = { ...ORIGINAL_ENVIRONMENT };
        rmSync(temporaryDirectory, { recursive: true, force: true });
    });

    it('persists JSON rows and supports Supabase-style mutation queries', async () => {
        const { $provideLocalSqliteSupabase } = await import('./$provideLocalSqliteSupabase');
        const supabase = $provideLocalSqliteSupabase();
        const now = new Date('2026-05-24T10:00:00.000Z').toISOString();

        const { data: insertedJob, error: insertError } = await supabase
            .from('standalone_UserChatJob')
            .insert({
                id: 'job-1',
                createdAt: now,
                updatedAt: now,
                chatId: 'chat-1',
                userId: 1,
                agentPermanentId: 'agent-1',
                userMessageId: 'message-user-1',
                assistantMessageId: 'message-assistant-1',
                clientMessageId: 'client-message-1',
                status: 'QUEUED',
                parameters: { source: 'test' },
                queuedAt: now,
                attemptCount: 0,
            })
            .select('*')
            .maybeSingle();

        expect(insertError).toBeNull();
        expect(insertedJob).toMatchObject({
            id: 'job-1',
            parameters: { source: 'test' },
        });

        const { data: updatedJob, error: updateError } = await supabase
            .from('standalone_UserChatJob')
            .update({
                status: 'RUNNING',
                attemptCount: 1,
                lastHeartbeatAt: now,
            })
            .eq('id', 'job-1')
            .eq('status', 'QUEUED')
            .select('*')
            .maybeSingle();

        expect(updateError).toBeNull();
        expect(updatedJob).toMatchObject({
            id: 'job-1',
            status: 'RUNNING',
            attemptCount: 1,
        });

        const {
            data: jobs,
            error: selectError,
            count,
        } = await supabase
            .from('standalone_UserChatJob')
            .select('*', { count: 'exact' })
            .eq('chatId', 'chat-1')
            .order('queuedAt', { ascending: true })
            .limit(10);

        expect(selectError).toBeNull();
        expect(count).toBe(1);
        expect(jobs).toHaveLength(1);
    });

    it('uses the row state at the time of a guarded job update', async () => {
        const { $provideLocalSqliteSupabase } = await import('./$provideLocalSqliteSupabase');
        const jobs = $provideLocalSqliteSupabase().from('standalone_UserChatJob');
        const expiredLease = '2026-05-24T10:00:00.000Z';
        const newLease = '2026-05-24T10:10:00.000Z';
        const currentTime = '2026-05-24T10:05:00.000Z';
        const { error: insertError } = await jobs.insert({
            id: 'expired-job',
            chatId: 'chat',
            clientMessageId: 'initial-message',
            status: 'RUNNING',
            attemptCount: 2,
            leaseExpiresAt: expiredLease,
        });
        expect(insertError).toBeNull();

        const guardRecovery = () =>
            jobs
                .update({ status: 'FAILED', failureDetails: 'Lease expired' })
                .eq('id', 'expired-job')
                .eq('status', 'RUNNING')
                .eq('attemptCount', 2)
                .eq('leaseExpiresAt', expiredLease)
                .lte('leaseExpiresAt', currentTime)
                .select('*')
                .maybeSingle();

        const { data: recoveredJob, error: recoveryError } = await guardRecovery();
        expect(recoveryError).toBeNull();
        expect(recoveredJob).toMatchObject({ status: 'FAILED', failureDetails: 'Lease expired' });

        const { error: resetError } = await jobs
            .update({ status: 'RUNNING', leaseExpiresAt: newLease, failureDetails: null })
            .eq('id', 'expired-job');
        expect(resetError).toBeNull();

        await expect(guardRecovery()).resolves.toMatchObject({ data: null, error: null });
        const { data: activeJob } = await jobs.select('*').eq('id', 'expired-job').maybeSingle();
        expect(activeJob).toMatchObject({ status: 'RUNNING', leaseExpiresAt: newLease });
    });

    it('returns PostgreSQL-compatible duplicate errors for known unique indexes', async () => {
        const { $provideLocalSqliteSupabase } = await import('./$provideLocalSqliteSupabase');
        const supabase = $provideLocalSqliteSupabase();
        const now = new Date('2026-05-24T10:00:00.000Z').toISOString();
        const firstJob = {
            id: 'job-1',
            createdAt: now,
            updatedAt: now,
            chatId: 'chat-1',
            userId: 1,
            agentPermanentId: 'agent-1',
            userMessageId: 'message-user-1',
            assistantMessageId: 'message-assistant-1',
            clientMessageId: 'client-message-1',
            status: 'QUEUED',
            parameters: {},
            queuedAt: now,
            attemptCount: 0,
        };

        await supabase.from('standalone_UserChatJob').insert(firstJob);

        const { error } = await supabase.from('standalone_UserChatJob').insert({
            ...firstJob,
            id: 'job-2',
        });

        expect(error?.code).toBe('23505');
    });

    it('updates rows with auto-increment primary keys', async () => {
        const { $provideLocalSqliteSupabase } = await import('./$provideLocalSqliteSupabase');
        const supabase = $provideLocalSqliteSupabase();
        const now = new Date('2026-05-24T10:00:00.000Z').toISOString();

        const { data: insertedAgent, error: insertError } = await supabase
            .from('Agent')
            .insert({
                agentName: 'owner-assignment-regression',
                agentHash: 'agent-hash',
                permanentId: 'agent-permanent-id',
                agentProfile: { agentName: 'owner-assignment-regression' },
                agentSource: spaceTrim(`
                    Owner Assignment Regression
                    PERSONA You test SQLite updates.
                `),
                promptbookEngineVersion: 'test',
                usage: {},
                createdAt: now,
            })
            .select('id,permanentId,userId')
            .maybeSingle();

        expect(insertError).toBeNull();
        expect(insertedAgent).toMatchObject({
            permanentId: 'agent-permanent-id',
            userId: null,
        });

        const { data: updatedAgent, error: updateError } = await supabase
            .from('Agent')
            .update({ userId: 7 })
            .eq('permanentId', 'agent-permanent-id')
            .select('id,permanentId,userId')
            .maybeSingle();

        expect(updateError).toBeNull();
        expect(updatedAgent).toMatchObject({
            id: (insertedAgent as { id: number }).id,
            permanentId: 'agent-permanent-id',
            userId: 7,
        });
    });

    it('returns metadata values as strings from older numeric-affinity SQLite tables', async () => {
        const { resolveLocalSqliteTableLocation } = await import('./resolveLocalSqliteTableLocation');
        const { database } = resolveLocalSqliteTableLocation('server_S22_Metadata');
        database.exec(
            [
                'CREATE TABLE "server_S22_Metadata" (',
                '"id" INTEGER PRIMARY KEY AUTOINCREMENT,',
                '"key" TEXT NOT NULL,',
                '"value" INTEGER NOT NULL,',
                '"note" TEXT NULL',
                ')',
            ].join(' '),
        );
        database
            .prepare('INSERT INTO "server_S22_Metadata" ("key", "value", "note") VALUES (?, ?, ?)')
            .run('SERVER_NAME', '22', null);

        const { $provideLocalSqliteSupabase } = await import('./$provideLocalSqliteSupabase');
        const supabase = $provideLocalSqliteSupabase();
        const { data, error } = await supabase
            .from('server_S22_Metadata')
            .select('key,value,note')
            .eq('key', 'SERVER_NAME')
            .maybeSingle();

        expect(error).toBeNull();
        expect(data).toMatchObject({
            key: 'SERVER_NAME',
            value: '22',
            note: null,
        });
        expect(typeof (data as { value: unknown } | null)?.value).toBe('string');
    });

    it('stores uploaded file sizes with numeric SQLite affinity for gallery sorting', async () => {
        const { $provideLocalSqliteSupabase } = await import('./$provideLocalSqliteSupabase');
        const supabase = $provideLocalSqliteSupabase();
        const now = new Date('2026-07-26T10:00:00.000Z').toISOString();

        await supabase.from('standalone_File').insert([
            {
                createdAt: now,
                fileName: 'large.bin',
                fileSize: 100,
                fileType: 'application/octet-stream',
                storageUrl: 'https://cdn.example.test/large.bin',
                shortUrl: null,
                purpose: 'TESTING',
                status: 'COMPLETED',
            },
            {
                createdAt: now,
                fileName: 'small.bin',
                fileSize: 9,
                fileType: 'application/octet-stream',
                storageUrl: 'https://cdn.example.test/small.bin',
                shortUrl: null,
                purpose: 'TESTING',
                status: 'COMPLETED',
            },
        ]);

        const { data, error } = await supabase
            .from('standalone_File')
            .select('fileName,fileSize')
            .order('fileSize', { ascending: true });

        expect(error).toBeNull();
        expect(data).toEqual([
            {
                fileName: 'small.bin',
                fileSize: 9,
            },
            {
                fileName: 'large.bin',
                fileSize: 100,
            },
        ]);
    });

    it('creates read indexes for frequent standalone server queries', async () => {
        const { resolveLocalSqliteTableLocation } = await import('./resolveLocalSqliteTableLocation');
        const { ensureLocalSqliteTableReadIndexes } = await import('./$provideLocalSqliteSupabase');
        const { database } = resolveLocalSqliteTableLocation('standalone_UserChat');

        database.exec('CREATE TABLE "standalone_UserChat" ("id" TEXT PRIMARY KEY)');

        ensureLocalSqliteTableReadIndexes('standalone_UserChat');

        const userChatColumns = database
            .prepare('PRAGMA table_info("standalone_UserChat")')
            .all()
            .map((row) => String(row.name));
        const userChatIndexes = database
            .prepare('PRAGMA index_list("standalone_UserChat")')
            .all()
            .map((row) => String(row.name));

        expect(userChatColumns).toEqual(expect.arrayContaining(['userId', 'agentPermanentId', 'source', 'createdAt']));
        expect(userChatIndexes).toEqual(
            expect.arrayContaining([
                'index_standalone_UserChat_user_agent_source_createdAt',
                'index_standalone_UserChat_agent_source_user_createdAt',
            ]),
        );
    });

    it('isolates registered servers into their own SQLite database files', async () => {
        const { createStandaloneServer } = await import('./standaloneServerRegistryStore');
        createStandaloneServer({
            name: 'Client A',
            environment: 'PRODUCTION',
            domain: 'client-a.example.com',
            tablePrefix: 'server_ClientA_',
        });
        createStandaloneServer({
            name: 'Client B',
            environment: 'PRODUCTION',
            domain: 'client-b.example.com',
            tablePrefix: 'server_ClientB_',
        });

        const { $provideLocalSqliteSupabase } = await import('./$provideLocalSqliteSupabase');
        const supabase = $provideLocalSqliteSupabase();
        const now = new Date('2026-05-24T10:00:00.000Z').toISOString();

        const { error: insertError } = await supabase.from('server_ClientA_Agent').insert({
            agentName: 'client-a-agent',
            agentHash: 'hash-a',
            permanentId: 'agent-a',
            agentProfile: { agentName: 'client-a-agent' },
            agentSource: 'Client A Agent',
            promptbookEngineVersion: 'test',
            usage: {},
            createdAt: now,
        });
        expect(insertError).toBeNull();

        // The other server must not see the agent of the first server
        const { data: leakedAgents, error: leakError } = await supabase
            .from('server_ClientB_Agent')
            .select('*')
            .eq('permanentId', 'agent-a');
        expect(leakError).toBeNull();
        expect(leakedAgents).toEqual([]);

        // The owning server still sees its own agent
        const { data: ownAgents } = await supabase.from('server_ClientA_Agent').select('*');
        expect(ownAgents).toHaveLength(1);

        // Each server namespace lives in its own database file with unprefixed table names
        const { resolveServerSqliteDatabasePath } = await import('./resolveServerSqliteDatabasePath');
        expect(existsSync(resolveServerSqliteDatabasePath('server_ClientA_'))).toBe(true);
        expect(existsSync(resolveServerSqliteDatabasePath('server_ClientB_'))).toBe(true);

        const { resolveLocalSqliteTableLocation } = await import('./resolveLocalSqliteTableLocation');
        const clientALocation = resolveLocalSqliteTableLocation('server_ClientA_Agent');
        expect(clientALocation.localTableName).toBe('Agent');
        const clientAAgentRows = clientALocation.database.prepare('SELECT "permanentId" FROM "Agent"').all();
        expect(clientAAgentRows).toEqual([{ permanentId: 'agent-a' }]);
    });

    it('routes VPS-level tables into the VPS registry database', async () => {
        const { resolveLocalSqliteTableLocation } = await import('./resolveLocalSqliteTableLocation');
        const { $provideVpsRegistrySqliteDatabase } = await import('./$provideAgentsServerSqliteDatabase');

        const serverRegistryLocation = resolveLocalSqliteTableLocation('_Server');

        expect(serverRegistryLocation.localTableName).toBe('_Server');
        expect(serverRegistryLocation.database).toBe($provideVpsRegistrySqliteDatabase());
    });
});
