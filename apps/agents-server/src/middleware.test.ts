import type { SupabaseClient } from '@supabase/supabase-js';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { config, middleware } from './middleware';
import { getMiddlewareSupabase } from './middleware/createMiddlewareRequestContext/getMiddlewareSupabase';
import { isRequestAuthorizedByApiToken } from './middleware/createMiddlewareRequestContext/isRequestAuthorizedByApiToken';
import { loadRegisteredServers } from './middleware/createMiddlewareRequestContext/loadRegisteredServers';
import { resolveMiddlewareSettings } from './middleware/createMiddlewareRequestContext/resolveMiddlewareSettings';
import { resolveCustomDomainAgent } from './utils/customDomainRouting';
import type { ServerRecord } from './utils/serverRegistry';

jest.mock('../config', () => ({ SUPABASE_TABLE_PREFIX: 'bootstrap_' }));
jest.mock('./middleware/createMiddlewareRequestContext/getMiddlewareSupabase');
jest.mock('./middleware/createMiddlewareRequestContext/isRequestAuthorizedByApiToken');
jest.mock('./middleware/createMiddlewareRequestContext/loadRegisteredServers');
jest.mock('./middleware/createMiddlewareRequestContext/resolveMiddlewareSettings');
jest.mock('./utils/customDomainRouting', () => ({ resolveCustomDomainAgent: jest.fn() }));

/** Registry fixture with a distinct table namespace for each test tenant. */
const REGISTERED_SERVERS: [ServerRecord, ServerRecord] = [
    createRegisteredServer(1, 'alpha.promptbook.test', 'tenant_alpha_'),
    createRegisteredServer(2, 'beta.promptbook.test', 'tenant_beta_'),
];

describe('host routing middleware', () => {
    beforeEach(() => {
        jest.resetAllMocks();
        jest.mocked(getMiddlewareSupabase).mockReturnValue({} as SupabaseClient);
        jest.mocked(loadRegisteredServers).mockResolvedValue(REGISTERED_SERVERS);
        jest.mocked(resolveCustomDomainAgent).mockResolvedValue(null);
        jest.mocked(isRequestAuthorizedByApiToken).mockResolvedValue(false);
        jest.mocked(resolveMiddlewareSettings).mockResolvedValue({
            allowedIps: null,
            isEmbeddingAllowed: false,
            serverVisibility: 'PUBLIC',
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    it('does not send an unknown host past routing or query a tenant for it', async () => {
        const logError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

        const response = await middleware(createRequest('unregistered.promptbook.test'));

        expect(response.status).toBe(421);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.has('x-middleware-next')).toBe(false);
        expect(response.headers.has('x-middleware-rewrite')).toBe(false);
        expect(resolveMiddlewareSettings).not.toHaveBeenCalled();
        expect(isRequestAuthorizedByApiToken).not.toHaveBeenCalled();
        expect(logError).not.toHaveBeenCalled();
    });

    it('uses the authoritative standalone registry without a Supabase client', async () => {
        const readRegistry = jest.mocked(loadRegisteredServers);
        const originalMode = process.env.PTBK_AGENTS_SERVER_DATABASE;
        process.env.PTBK_AGENTS_SERVER_DATABASE = 'sqlite';
        jest.mocked(getMiddlewareSupabase).mockReturnValue(null);

        try {
            const knownResponse = await middleware(createRequest(REGISTERED_SERVERS[0].domain));
            const unknownResponse = await middleware(createRequest('unregistered.standalone.test'));

            expect(readRegistry).toHaveBeenCalled();
            expect(knownResponse.headers.get('x-middleware-next')).toBe('1');
            expect(unknownResponse.status).toBe(421);
        } finally {
            if (originalMode === undefined) {
                delete process.env.PTBK_AGENTS_SERVER_DATABASE;
            } else {
                process.env.PTBK_AGENTS_SERVER_DATABASE = originalMode;
            }
        }
    });

    it('keeps registered hosts in separate namespaces and removes client routing hints', async () => {
        const [alpha, beta] = REGISTERED_SERVERS;

        const alphaResponse = await middleware(createRequest(alpha.domain, { 'x-promptbook-server': beta.domain }));
        const betaResponse = await middleware(createRequest(beta.domain));

        expect(alphaResponse.headers.get('x-middleware-next')).toBe('1');
        expect(betaResponse.headers.get('x-middleware-next')).toBe('1');
        expect(alphaResponse.headers.get('x-middleware-request-x-promptbook-server')).toBeNull();
        expect(resolveMiddlewareSettings).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({ tablePrefixForRequest: alpha.tablePrefix }),
        );
        expect(resolveMiddlewareSettings).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({ tablePrefixForRequest: beta.tablePrefix }),
        );
        expect(resolveCustomDomainAgent).not.toHaveBeenCalled();
    });

    it('forwards a custom domain to its registered tenant', async () => {
        const [, beta] = REGISTERED_SERVERS;
        jest.mocked(resolveCustomDomainAgent).mockResolvedValue({ server: beta, agentName: 'example-agent' });

        const response = await middleware(createRequest('custom-domain.test'));

        expect(response.headers.get('x-middleware-request-x-promptbook-server')).toBe(beta.domain);
        expect(response.headers.get('x-middleware-rewrite')).toBe('https://custom-domain.test/example-agent');
        expect(resolveMiddlewareSettings).toHaveBeenCalledWith(
            expect.objectContaining({ tablePrefixForRequest: beta.tablePrefix }),
        );
    });

    it('fails closed on registry errors and recovers after a successful read', async () => {
        const logError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const [alpha] = REGISTERED_SERVERS;
        const error = new Error('Registry unavailable');
        jest.mocked(loadRegisteredServers).mockRejectedValueOnce(error).mockRejectedValueOnce(error);

        const failedResponse = await middleware(createRequest(alpha.domain));
        expect(failedResponse.status).toBe(503);
        expect(failedResponse.headers.get('cache-control')).toBe('no-store');
        expect((await middleware(createRequest(alpha.domain))).status).toBe(503);
        expect(resolveMiddlewareSettings).not.toHaveBeenCalled();
        expect(isRequestAuthorizedByApiToken).not.toHaveBeenCalled();
        expect(logError).toHaveBeenCalledTimes(1);

        expect((await middleware(createRequest(alpha.domain))).headers.get('x-middleware-next')).toBe('1');
    });

    it('does not cache a custom-domain timeout as a miss', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        jest.useFakeTimers();
        const [alpha] = REGISTERED_SERVERS;
        const host = 'retry-custom-domain.test';
        const resolver = jest.mocked(resolveCustomDomainAgent);
        resolver.mockReturnValueOnce(new Promise(() => undefined));

        const failedResponse = middleware(createRequest(host));
        await jest.runAllTimersAsync();
        expect((await failedResponse).status).toBe(503);
        expect(resolveMiddlewareSettings).not.toHaveBeenCalled();

        resolver.mockResolvedValueOnce({ server: alpha, agentName: 'recovered' });
        const response = await middleware(createRequest(host));

        expect(response.headers.get('x-middleware-request-x-promptbook-server')).toBe(alpha.domain);
        expect(resolver).toHaveBeenCalledTimes(2);
    });

    it('still allows the empty-registry bootstrap and local development', async () => {
        jest.mocked(loadRegisteredServers).mockResolvedValueOnce([]);

        const bootstrapResponse = await middleware(createRequest('bootstrap.promptbook.test'));
        const localResponse = await middleware(createRequest('localhost:4440'));

        expect(bootstrapResponse.headers.get('x-middleware-next')).toBe('1');
        expect(localResponse.headers.get('x-middleware-next')).toBe('1');
        expect(resolveCustomDomainAgent).not.toHaveBeenCalled();
    });

    it('does not apply the tenant gate to health checks, privileged routes, or static assets', () => {
        expect(config.runtime).toBe('nodejs');
        expect(unstable_doesMiddlewareMatch({ config, url: '/' })).toBe(true);

        for (const url of [
            '/api/health',
            '/api/internal/worker',
            '/api/agent-project-runtime-auth',
            '/_next/static/a',
        ]) {
            expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
        }
    });
});

/** Creates an in-memory request for a synthetic test URL without making a network call. */
function createRequest(host: string, headers: HeadersInit = {}): NextRequest {
    const requestHeaders = new Headers(headers);
    requestHeaders.set('host', host);
    return new NextRequest(`https://${host}/`, { headers: requestHeaders });
}

/** Creates a synthetic server record with its own table namespace. */
function createRegisteredServer(id: number, domain: string, tablePrefix: string): ServerRecord {
    return { id, name: domain, domain, tablePrefix, environment: 'PRODUCTION', createdAt: '', updatedAt: '' };
}
