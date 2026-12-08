import { isAgentsServerSqliteMode } from '../database/agentsServerDatabaseMode';
import { listStandaloneRegisteredServers } from '../database/sqlite/standaloneServerRegistryStore';
import {
    listRegisteredServersUsingServiceRole as listSupabaseRegisteredServersUsingServiceRole,
    type ServerRecord,
} from './serverRegistry';

/**
 * Loads registered servers for a Node.js request or background task.
 *
 * Use this Node.js-only module when routing against the persistent standalone SQLite registry.
 * Keep it out of Edge bundles because SQLite has native Node.js dependencies.
 *
 * @param options - Cache controls for the Supabase registry lookup.
 * @returns Registered servers ordered by name.
 */
export async function listRegisteredServersUsingServiceRole(options?: {
    readonly forceRefresh?: boolean;
}): Promise<Array<ServerRecord>> {
    if (isAgentsServerSqliteMode()) {
        return listStandaloneRegisteredServers();
    }

    return listSupabaseRegisteredServersUsingServiceRole(options);
}
