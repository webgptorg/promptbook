import type { ServerRecord } from '../../utils/serverRegistry';
import { listRegisteredServersUsingServiceRole } from '../../utils/serverRegistryNode';

/**
 * Loads the same authoritative Node-side registry used for tenant table routing.
 *
 * @returns Registered servers, or a rejected promise when the lookup fails.
 *
 * @private function of createMiddlewareRequestContext
 */
export function loadRegisteredServers(): Promise<Array<ServerRecord>> {
    return listRegisteredServersUsingServiceRole();
}
