import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AuthorizationServerMetadata, OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/client';
import type { IntegrationCredentialView } from './integration-credentials.js';
import { PtbkError } from '../common/errors.js';

/** Owner's choice of resource, alias and (when already registered) client identity. @private Wallet */
export type OAuthSetup = {
    readonly name: string;
    readonly target: string;
    readonly redirectUri?: string;
    readonly scopes?: readonly string[];
    readonly clientId?: string;
    readonly clientSecret?: string;
    readonly issuer?: string;
};

/** All HTTP calls, including SDK discovery and refresh, use the same guarded transport. @private Wallet */
export type OAuthFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

/** Pin the issuer, resource and actual token endpoint selected before authorization across every refresh. */
type OAuthBinding = {
    readonly resource: string;
    readonly metadata: AuthorizationServerMetadata;
    readonly client: OAuthClientInformationMixed;
};

/** Secret material to persist, encrypted with the project credential key. @private Wallet */
export type OAuthAccess = {
    readonly name: string;
    readonly target: string;
    readonly value: string;
    readonly expiresAt?: string;
    readonly scopes: string[];
    readonly oauth: OAuthBinding & { readonly refreshToken?: string };
};

/** Lifetime of a one-use, in-memory authorization challenge and its loopback listener. */
const CALLBACK_LIFETIME = 10 * 60_000;

/** Keep a single interactive flow per alias. Never persist the code, state or verifier. */
type Pending = OAuthBinding & {
    readonly name: string;
    readonly target: string;
    readonly redirectUri: string;
    readonly verifier: string;
    readonly expected: string | null;
    readonly scopes: string[];
    readonly expires: number;
    readonly close: () => void;
};

/** Metadata endpoints, registration and authorization URLs must not launch arbitrary URL handlers. */
function https(value: string | URL): URL {
    const target = new URL(value);
    if (target.protocol !== 'https:' || target.username || target.password || target.hash) throw new Error('Unsupported OAuth URL.');
    return target;
}

/** Never propagate an SDK error, a provider response body, a callback query or a token to clients or diagnostics. */
function failure(message: string): PtbkError {
    return new PtbkError(message, { kind: 'authentication' });
}

/** Read a single query field. Repeated state, code or issuer fields make the callback ambiguous. */
function field(url: URL, name: string): string | undefined {
    const values = url.searchParams.getAll(name);
    if (values.length > 1) throw failure('Ambiguous OAuth callback.');
    return values[0];
}

/** User-supplied callbacks are for a pre-registered loopback client. */
function callback(value: string): URL {
    const url = new URL(value);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.hash) {
        throw failure('Use a loopback OAuth callback on 127.0.0.1 with an explicit port.');
    }
    return url;
}

/** A date, issuer or token value supplied by the remote peer never enters a diagnostic. */
function access(name: string, target: string, binding: OAuthBinding, scopes: string[], tokens: OAuthTokens): OAuthAccess {
    if (tokens.token_type.toLowerCase() !== 'bearer' || !tokens.access_token ||
        (tokens.expires_in !== undefined && (!Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0))) {
        throw failure('The provider did not return a usable bearer token.');
    }
    const granted = tokens.scope === undefined ? scopes : scopes.filter(scope => tokens.scope!.split(' ').includes(scope));
    return {
        name, target, scopes: granted, value: tokens.access_token,
        ...(tokens.expires_in === undefined ? {} : { expiresAt: new Date(Date.now() + tokens.expires_in * 1000).toISOString() }),
        oauth: { metadata: binding.metadata, resource: binding.resource, client: binding.client, refreshToken: tokens.refresh_token },
    };
}

/** A short timeout and bounded JSON body protect discovery and token processing, including error responses. */
async function boundedResponse(response: Response): Promise<Response> {
    if (!response.body) return response;
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > 1_048_576) throw failure('OAuth response exceeded the size limit.');
            parts.push(value);
        }
    } finally {
        await reader.cancel().catch(() => undefined);
    }
    return new Response(Buffer.concat(parts), { status: response.status, headers: response.headers });
}

/** OAuth for HTTP MCP servers, with a remote-paste fallback for owners using a browser on a different computer.
 * @private Wallet
 */
export class IntegrationOAuth {
    private readonly pending = new Map<string, Pending>();
    /** Retain the identity while discovery or exchange is in flight so remove/reset can cancel it. */
    private readonly active = new Map<string, string>();

    public constructor(
        private readonly store: (access: OAuthAccess, expected: string | null, current?: () => boolean) => Promise<IntegrationCredentialView>,
        private readonly transport?: OAuthFetch,
    ) {}

    /** Do not allow metadata to redirect token requests or bypass the project's outbound network policy. */
    private readonly fetch: OAuthFetch = async (target, options) => {
        const send = this.transport ?? (await import('../integrations/network.js')).protectedFetch;
        const response = await send(https(target), { ...options, redirect: 'error', signal: AbortSignal.timeout(15_000) });
        if (response.redirected || (response.status >= 300 && response.status < 400)) {
            await response.body?.cancel();
            throw failure('OAuth redirects are not accepted on back-channel requests.');
        }
        return await boundedResponse(response);
    };

    /** Learn a server's resource metadata location and requested scopes without following an SSE stream. */
    private async challenge(endpoint: URL): Promise<{ resourceMetadataUrl?: URL; scope?: string }> {
        const send = this.transport ?? (await import('../integrations/network.js')).protectedFetch;
        const response = await send(endpoint, {
            method: 'GET', headers: { Accept: 'application/json, text/event-stream' },
            redirect: 'error', signal: AbortSignal.timeout(10_000),
        });
        await response.body?.cancel();
        if (response.status !== 401 && response.status !== 403) return {};
        const { extractWWWAuthenticateParams } = await import('@modelcontextprotocol/client');
        const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response);
        if (resourceMetadataUrl && https(resourceMetadataUrl).origin !== endpoint.origin) throw new Error();
        return { resourceMetadataUrl, scope };
    }

    /** A public client uses an ephemeral literal loopback port. An invalid request cannot consume the valid callback. */
    private async listen(state: string): Promise<{ server: Server; redirectUri: string }> {
        const server = createServer(async (req, res) => {
            res.setHeader('content-type', 'text/plain; charset=utf-8');
            res.setHeader('cache-control', 'no-store');
            res.setHeader('referrer-policy', 'no-referrer');
            res.setHeader('content-security-policy', "default-src 'none'");
            res.setHeader('connection', 'close');
            try {
                const flow = this.pending.get(state);
                if (!flow || req.method !== 'GET' || !req.url?.startsWith('/callback?')) throw new Error();
                const expected = new URL(flow.redirectUri);
                if (req.headers.host !== expected.host) throw new Error();
                const received = new URL(req.url, expected);
                if (field(received, 'state') !== state) throw new Error();
                await this.finish(received.href);
                res.end('Promptbook saved this connection. You can close this tab.');
            } catch {
                res.statusCode = 400;
                res.end('This authorization could not be completed. Return to Promptbook and try again.');
            }
        });
        server.requestTimeout = 15_000;
        server.headersTimeout = 10_000;
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolve);
        });
        server.unref();
        const address = server.address();
        if (!address || typeof address === 'string') {
            server.close();
            throw failure('Cannot open a local OAuth callback.');
        }
        return { server, redirectUri: 'http://127.0.0.1:' + address.port + '/callback' };
    }

    /** Discard an unfinished sign-in when the owner replaces it, restarts or removes the credential. */
    public cancel(name: string): void {
        const state = this.active.get(name);
        if (!state) return;
        this.active.delete(name);
        this.pending.get(state)?.close();
        this.pending.delete(state);
    }

    /** Cleanup on reload/reset. */
    public cancelAll(): void {
        for (const flow of this.pending.values()) flow.close();
        this.pending.clear();
        this.active.clear();
    }

    /** Discover the resource and issuer before offering the authorization URL. */
    public async begin(input: OAuthSetup, expected: string | null): Promise<{ url: string }> {
        const { name, target } = input;
        const state = randomBytes(32).toString('base64url');
        this.cancel(name);
        this.active.set(name, state);
        let listener: Server | undefined;
        try {
            const sdk = await import('@modelcontextprotocol/client');
            const endpoint = https(target);
            const challenge = await this.challenge(endpoint);
            const resourceMetadata = await sdk.discoverOAuthProtectedResourceMetadata(endpoint, {
                resourceMetadataUrl: challenge.resourceMetadataUrl,
            }, this.fetch);
            const resource = resourceMetadata.resource;
            if (!sdk.checkResourceAllowed({ requestedResource: endpoint, configuredResource: https(resource) })) throw new Error();
            const issuer = input.issuer ?? resourceMetadata.authorization_servers?.[0];
            if (!issuer || !resourceMetadata.authorization_servers?.includes(issuer) || https(issuer).search) throw new Error();
            const metadata = await sdk.discoverAuthorizationServerMetadata(issuer, { fetchFn: this.fetch });
            if (!metadata || metadata.issuer !== issuer || !metadata.code_challenge_methods_supported?.includes('S256')) throw new Error();
            https(metadata.authorization_endpoint);
            const exchange = https(metadata.token_endpoint);
            // A static confidential client must identify the issuer to which its secret belongs.
            if (input.clientSecret && (!input.clientId || !input.issuer || exchange.origin !== https(input.issuer).origin)) throw new Error();
            const scopes = [...new Set(input.scopes ?? challenge.scope?.split(' ') ?? [])];
            if (scopes.length > 128 || scopes.some(scope => !/^[\x21\x23-\x5B\x5D-\x7E]{1,256}$/.test(scope))) throw new Error();
            const scope = scopes.length ? scopes.join(' ') : undefined;
            let redirectUri: string;
            if (input.redirectUri) {
                const registered = callback(input.redirectUri);
                if (registered.search) throw new Error();
                redirectUri = registered.href;
            } else {
                const local = await this.listen(state);
                listener = local.server;
                redirectUri = local.redirectUri;
            }
            const registration = input.clientId
                ? { client_id: input.clientId, client_secret: input.clientSecret }
                : await sdk.registerClient(issuer, {
                    metadata, fetchFn: this.fetch, scope,
                    clientMetadata: {
                        client_name: 'Promptbook', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'],
                        response_types: ['code'], token_endpoint_auth_method: 'none',
                    },
                });
            const client = { client_id: registration.client_id, client_secret: registration.client_secret, issuer };
            const { authorizationUrl, codeVerifier } = await sdk.startAuthorization(issuer, {
                metadata, clientInformation: client, redirectUrl: redirectUri, resource, scope, state,
            });
            if (this.active.get(name) !== state) throw new Error();
            const timeout = setTimeout(() => {
                if (this.pending.get(state)) this.cancel(name);
            }, CALLBACK_LIFETIME);
            timeout.unref();
            this.pending.set(state, {
                name, target, expected, scopes, redirectUri, metadata, resource, client, verifier: codeVerifier,
                expires: Date.now() + CALLBACK_LIFETIME,
                close: () => { clearTimeout(timeout); listener?.close(); },
            });
            return { url: https(authorizationUrl).href };
        } catch {
            listener?.close();
            if (this.active.get(name) === state) this.cancel(name);
            throw failure('OAuth setup failed. Check HTTPS resource metadata, the authorization server’s S256 support and the registered client ID if required.');
        }
    }

    /** Check the browser return address, single-use state, issuer and code before any exchange. */
    public async finish(callbackUrl: string): Promise<IntegrationCredentialView> {
        try {
            const received = callback(callbackUrl);
            const state = field(received, 'state');
            const flow = state ? this.pending.get(state) : undefined;
            if (!state || !flow || flow.expires <= Date.now() || received.origin + received.pathname !== flow.redirectUri) throw new Error();
            const issuer = field(received, 'iss');
            if ((issuer !== undefined || ('authorization_response_iss_parameter_supported' in flow.metadata && flow.metadata.authorization_response_iss_parameter_supported === true)) && issuer !== flow.metadata.issuer) throw new Error();
            const code = field(received, 'code');
            this.pending.delete(state);
            flow.close();
            const current = () => this.active.get(flow.name) === state;
            try {
                if (!code || received.searchParams.has('error')) throw new Error();
                const { exchangeAuthorization } = await import('@modelcontextprotocol/client');
                const tokens = await exchangeAuthorization(flow.metadata.issuer, {
                    metadata: flow.metadata, clientInformation: flow.client, resource: flow.resource, fetchFn: this.fetch,
                    authorizationCode: code, iss: issuer, codeVerifier: flow.verifier, redirectUri: flow.redirectUri,
                });
                return await this.store(access(flow.name, flow.target, flow, flow.scopes, tokens), flow.expected, current);
            } finally {
                if (current()) this.active.delete(flow.name);
            }
        } catch {
            throw failure('OAuth authorization failed or expired. Start a new sign-in and return the complete callback URL.');
        }
    }

    /** Use only the authorized token endpoint. The SDK preserves a refresh token omitted by the issuer. */
    public async refresh(name: string, target: string, binding: OAuthAccess['oauth'], scopes: string[], revision: string): Promise<IntegrationCredentialView> {
        try {
            if (!binding.refreshToken) throw new Error();
            const { refreshAuthorization } = await import('@modelcontextprotocol/client');
            const tokens = await refreshAuthorization(binding.metadata.issuer, {
                metadata: binding.metadata, clientInformation: binding.client, resource: binding.resource,
                refreshToken: binding.refreshToken, fetchFn: this.fetch,
            });
            return await this.store(access(name, target, binding, scopes, tokens), revision);
        } catch {
            throw failure('OAuth refresh failed. Check the connection or sign in again.');
        }
    }
}
