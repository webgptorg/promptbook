import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { PtbkError } from '../common/errors.js';
import { readJsonIfExists, writeJsonAtomic } from '../common/fs.js';
import type { Mutex } from '../common/mutex.js';
import { open, seal, type Envelope } from './crypto.js';
import { IntegrationOAuth, type OAuthSetup, type OAuthAccess, type OAuthFetch } from './integration-oauth.js';

/** The separate encryption domain for project API credentials. @private Wallet */
export const INTEGRATION_DOMAIN = 'integration-credentials';

/** A credential's public metadata. No value, OAuth registration or refresh token is returned to a client.
 * @private Wallet
 */
export type IntegrationCredentialView = {
    readonly name: string;
    readonly target: string;
    readonly kind: 'api-key' | 'bearer' | 'oauth';
    readonly header: string;
    readonly updatedAt: string;
    readonly expiresAt?: string;
    readonly scopes?: string[];
};

/** A protected write, never a Book or an agent argument. @private Wallet */
export type IntegrationCredentialInput = {
    readonly name: string;
    readonly target: string;
    readonly kind: 'api-key' | 'bearer';
    readonly value: string;
    readonly header?: string;
};

/** A narrowly scoped transport input for the engine only. @private Wallet */
export type ResolvedIntegrationCredential = Pick<IntegrationCredentialView, 'kind' | 'header'> & { readonly value: string };

/** A record kept only inside the authenticated credential envelope. */
type Credential = IntegrationCredentialView & {
    readonly value: string;
    readonly revision: string;
    readonly oauth?: OAuthAccess['oauth'];
};

/** A pending protected-input step shared by tasks needing the same named access at the exact same destination.
 * @private Wallet
 */
export type IntegrationRequest = {
    readonly id: string;
    readonly name: string;
    readonly target: string;
    readonly problem: 'missing' | 'rejected' | 'locked';
    readonly tasks: string[];
    readonly agents: string[];
    readonly createdAt: string;
};

/** Only nonsecret context belongs in the durable queue, which must also work while the vault is locked. */
type RequestRecord = IntegrationRequest & { readonly state: 'pending' | 'resolved' | 'dismissed'; readonly settledAt?: string };

/** Wallet-owned persistence, key, serialization and change notification. */
type Owner = {
    readonly key: () => Buffer | undefined;
    readonly directory: () => string;
    readonly mutex: Mutex;
    readonly onChange: () => void;
    readonly onSettled?: () => void;
    readonly fetch?: OAuthFetch;
};

/** Restrict metadata to aliases suitable for diagnostics. Never echo invalid owner input. */
function credentialName(value: string): string {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value)) {
        throw new PtbkError('Use a credential name of up to 128 letters, digits, dots, underscores or hyphens, starting with a letter or digit.', { kind: 'usage' });
    }
    return value;
}

/** Preserve the full endpoint path. Stdio targets are digests of the approved invocation, never a shell command. */
function destination(value: string): string {
    if (typeof value === 'string' && /^stdio:[a-f0-9]{64}$/.test(value)) return value;
    if (typeof value === 'string' && value.length <= 2048 && !/[?#\s\\]/.test(value) && URL.canParse(value)) {
        const url = new URL(value);
        if (!url.username && !url.password && (url.protocol === 'https:' || url.protocol === 'http:')) return url.href;
    }
    throw new PtbkError('Bind the credential to one HTTP(S) endpoint without user info, query or fragment, or to an approved local server.', { kind: 'usage' });
}

/** Reject protocol, routing, cookie and forwarding headers. Only API keys may select a custom header. */
function headerName(input: IntegrationCredentialInput): string {
    if (input.kind === 'bearer') return 'Authorization';
    const name = input.header ?? 'X-API-Key';
    if (typeof name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,126}$/.test(name) ||
        /^(?:host|cookie|set-cookie|connection|upgrade|expect|transfer-encoding|origin|referer|te|via|trailer|accept|user-agent|forwarded|location|range|keep-alive|last-event-id|.*-method-override|content-.*|sec-.*|mcp-.*|proxy-.*|x-forwarded-.*)$/i.test(name)) {
        throw new PtbkError('Use a dedicated API key header.', { kind: 'usage' });
    }
    return name;
}

/** Validate values before handing them to a child process or an HTTP header. */
function token(value: string): string {
    if (typeof value !== 'string' || value.length > 32_768 || !/^[ -~]+$/.test(value) || value.trim() !== value) {
        throw new PtbkError('Provide a nonempty single-line credential without surrounding spaces.', { kind: 'usage' });
    }
    return value;
}

/** Explicit projection avoids leaking new private fields introduced by a future credential type. */
function view(record: Credential): IntegrationCredentialView {
    const { name, target, kind, header, updatedAt, expiresAt, scopes } = record;
    return { name, target, kind, header, updatedAt, ...(expiresAt ? { expiresAt } : {}), ...(scopes ? { scopes: [...scopes] } : {}) };
}

/** A refusal suppresses repeated prompts from the same waiting task, as for browser logins. */
const DENIAL_MS = 12 * 60 * 60_000;

/** Keep terminal outcomes long enough for suspended tasks to consume them after restarts. */
const HISTORY_MS = 7 * 24 * 60 * 60_000;

/** Reject malformed context before it can enter a task prompt or a snapshot. */
function validRequest(item: RequestRecord): boolean {
    try {
        return typeof item?.id === 'string' && /^ic_[a-f0-9]{24}$/.test(item.id) &&
            credentialName(item.name) === item.name && destination(item.target) === item.target &&
            ['missing', 'locked', 'rejected'].includes(item.problem) && Number.isFinite(Date.parse(item.createdAt)) &&
            [item.tasks, item.agents].every(list => Array.isArray(list) && list.every(value => typeof value === 'string')) &&
            (item.state === 'pending' || (['resolved', 'dismissed'].includes(item.state) && Date.parse(item.settledAt ?? '') > Date.now() - HISTORY_MS));
    } catch {
        return false;
    }
}

/**
 * Encrypted API credentials for one project's integrations. Separate from website login lookup and browser filling.
 * The Wallet supplies its own lock, setup lifecycle and rotation journal. The cache contains ciphertext only.
 *
 * @private Wallet
 */
export class IntegrationCredentials {
    private encrypted?: Envelope;
    private invalid = false;
    private requests: RequestRecord[] = [];
    private readonly oauth: IntegrationOAuth;
    private readonly refreshing = new Map<string, Promise<IntegrationCredentialView>>();

    public constructor(private readonly owner: Owner) {
        this.oauth = new IntegrationOAuth(async (access, expected, current) => await this.saveOAuth(access, expected, current), owner.fetch);
    }

    /** Read pending requests without a key. An unreadable credential file must never be treated as an empty one. */
    public async load(): Promise<void> {
        this.oauth.cancelAll();
        this.encrypted = undefined;
        this.invalid = false;
        try {
            const stored = await readJsonIfExists<Envelope>(join(this.owner.directory(), 'credentials.json'));
            if (stored !== undefined && stored?.domain !== INTEGRATION_DOMAIN) this.invalid = true;
            else this.encrypted = stored;
        } catch {
            this.invalid = true;
        }
        const history = await readJsonIfExists<RequestRecord[]>(join(this.owner.directory(), 'integration-requests.json')).catch(() => undefined);
        this.requests = Array.isArray(history) ? history.filter(validRequest) : [];
    }

    /** Atomically prepare the next generation with the same records under the new key. Caller holds the Wallet lock. */
    public nextGeneration(key: Buffer): Envelope {
        return seal(key, INTEGRATION_DOMAIN, Buffer.from(JSON.stringify(this.read()), 'utf8'));
    }

    /** Publish the new envelope after the owner's journaled switch, or clear a confirmed reset. */
    public acceptGeneration(encrypted?: Envelope): void {
        this.encrypted = encrypted;
        this.invalid = false;
        if (!encrypted) this.oauth.cancelAll();
    }

    /** Resolve matching unlocks and recover a save interrupted between the credential and queue writes. */
    public async unlocked(): Promise<void> {
        if (!this.requests.some(item => item.state === 'pending')) return;
        let records: Credential[];
        try {
            records = this.read();
        } catch {
            // Damage to integration credentials must not prevent ordinary website login recovery.
            return;
        }
        let resolved = false;
        const next = this.requests.map((item): RequestRecord => {
            if (item.state !== 'pending') return item;
            const record = records.find(entry => entry.name === item.name && entry.target === item.target);
            if (record && (item.problem === 'locked' || record.updatedAt > item.createdAt)) {
                resolved = true;
                return { ...item, state: 'resolved', settledAt: new Date().toISOString() };
            }
            return item.problem === 'locked' ? { ...item, problem: 'missing' } : item;
        });
        if (next.some((item, index) => item !== this.requests[index])) await this.writeRequests(next);
        if (resolved) this.owner.onSettled?.();
    }

    /** Reject a write or access while not ready. */
    private key(): Buffer {
        const key = this.owner.key();
        if (!key) throw new PtbkError('Unlock the project Wallet before using integration credentials.', { kind: 'setup' });
        return key;
    }

    /** Authenticate the full collection including the names and destinations before looking anything up. */
    private read(): Credential[] {
        const key = this.key();
        if (!this.invalid && !this.encrypted) return [];
        try {
            if (this.encrypted && !this.invalid) {
                const records = JSON.parse(open(key, INTEGRATION_DOMAIN, this.encrypted).toString('utf8'));
                if (Array.isArray(records)) return records;
            }
        } catch {
            // Do not leak protected data, even in a parse or authentication error.
        }
        throw new PtbkError('Cannot read integration credentials. Restore the encrypted Wallet backup before making changes.', { kind: 'configuration' });
    }

    /** Commit only ciphertext to disk, then publish the same revision in memory. */
    private async write(records: Credential[]): Promise<void> {
        const encrypted = seal(this.key(), INTEGRATION_DOMAIN, Buffer.from(JSON.stringify(records), 'utf8'));
        await writeJsonAtomic(join(this.owner.directory(), 'credentials.json'), encrypted, { mode: 0o600 });
        this.encrypted = encrypted;
    }

    /** Project owner view, independent of the browser credentials projection. */
    public list(): IntegrationCredentialView[] {
        return this.owner.key() ? this.read().map(view) : [];
    }

    /**
     * A locked integration envelope may contain an implicit binding for any managed source. Do not silently
     * fall back to anonymous access while the authenticated alias list is unavailable. A missing envelope
     * permits public sources even on hosts without a Wallet or with only a locked website-login store.
     */
    public hasLockedCredentials(): boolean {
        return this.invalid || (this.encrypted !== undefined && !this.owner.key());
    }

    /** A non-network readiness check. Actual service access still needs verification by the transport. */
    public check(name: string, target: string): 'resolved' | 'missing' | 'mismatch' | 'locked' {
        if (!this.owner.key()) return 'locked';
        const record = this.read().find(item => item.name === name);
        if (!record) return 'missing';
        return record.target === destination(target) ? 'resolved' : 'mismatch';
    }

    /** A protected owner action. Changing destination requires explicitly removing the previous binding first. */
    public async save(input: IntegrationCredentialInput): Promise<IntegrationCredentialView> {
        if (input.kind !== 'api-key' && input.kind !== 'bearer') throw new PtbkError('Choose an API key or a bearer token.', { kind: 'usage' });
        return await this.commit({
            name: credentialName(input.name), target: destination(input.target), kind: input.kind,
            value: token(input.value), header: headerName(input),
        });
    }

    /** Save the selected token set only, never the authorization code, state or verifier. */
    private async saveOAuth(access: OAuthAccess, expected: string | null, current?: () => boolean): Promise<IntegrationCredentialView> {
        return await this.commit({ ...access, value: token(access.value), kind: 'oauth', header: 'Authorization' }, expected, current);
    }

    /** A concurrent replacement or removal wins over stale browser callbacks and slow refreshes. */
    private async commit(input: Omit<Credential, 'updatedAt' | 'revision'>, expected?: string | null, current?: () => boolean): Promise<IntegrationCredentialView> {
        return await this.owner.mutex.run(async () => {
            const records = this.read();
            const previous = records.find(item => item.name === input.name);
            if (previous && previous.target !== input.target) throw new PtbkError('This credential is bound to another destination. Use a distinct name or remove the old binding first.', { kind: 'conflict' });
            if ((current && !current()) || (expected !== undefined && (previous?.revision ?? null) !== expected)) throw new PtbkError('The credential changed during sign-in. Start a new sign-in.', { kind: 'conflict' });
            const record = { ...input, updatedAt: new Date().toISOString(), revision: randomBytes(16).toString('hex') };
            await this.write([...records.filter(item => item.name !== input.name), record]);
            if (expected === undefined) this.oauth.cancel(input.name);
            const waiting = (item: RequestRecord) => item.state === 'pending' && item.name === input.name && item.target === input.target;
            if (this.requests.some(waiting)) {
                await this.writeRequests(this.requests.map(item => waiting(item) ? { ...item, settledAt: record.updatedAt, state: 'resolved' } : item));
                this.owner.onSettled?.();
            }
            this.owner.onChange();
            return view(record);
        });
    }

    /** Revoke the local binding, including any unfinished sign-in for it. */
    public async remove(name: string): Promise<boolean> {
        return await this.owner.mutex.run(async () => {
            const records = this.read();
            this.oauth.cancel(name);
            const remaining = records.filter(record => record.name !== name);
            if (remaining.length === records.length) return false;
            await this.write(remaining);
            this.owner.onChange();
            return true;
        });
    }

    /** Initiate a protected OAuth authorization for a single endpoint. */
    public async beginOAuth(input: OAuthSetup): Promise<{ url: string }> {
        const name = credentialName(input.name);
        const target = destination(input.target);
        const previous = this.read().find(item => item.name === name);
        if (previous && previous.target !== target) throw new PtbkError('Use another credential name for this endpoint.', { kind: 'conflict' });
        return await this.oauth.begin({ ...input, name, target }, previous?.revision ?? null);
    }

    /** One-use callback for a remote engine where the owner's browser cannot reach the engine's loopback listener. */
    public async finishOAuth(callbackUrl: string): Promise<IntegrationCredentialView> {
        return await this.oauth.finish(callbackUrl);
    }

    /** Release the raw value only into the trusted transport for this exact destination. Never serialize the result. */
    public async resolve(name: string, target: string, forceRefresh = false): Promise<ResolvedIntegrationCredential> {
        const bound = destination(target);
        const current = () => {
            const record = this.read().find(item => item.name === name);
            if (!record || record.target !== bound) throw new PtbkError('No matching Wallet credential is available for this destination.', { kind: 'authentication' });
            return record;
        };
        let record = current();
        if (record.kind === 'oauth' && (forceRefresh || (record.expiresAt && Date.parse(record.expiresAt) <= Date.now() + 30_000))) {
            if (record.oauth?.refreshToken) {
                const pending = this.refreshing.get(record.revision);
                if (pending) await pending;
                else {
                    const refresh = this.oauth.refresh(record.name, bound, record.oauth, record.scopes ?? [], record.revision);
                    this.refreshing.set(record.revision, refresh);
                    try {
                        await refresh;
                    } finally {
                        this.refreshing.delete(record.revision);
                    }
                }
                record = current();
            } else if (forceRefresh || (record.expiresAt && Date.parse(record.expiresAt) <= Date.now())) {
                throw new PtbkError('This OAuth credential needs a new sign-in.', { kind: 'authentication' });
            }
        }
        return { value: record.value, kind: record.kind, header: record.header };
    }

    /** Persist only nonsecret request summaries. */
    private async writeRequests(requests: RequestRecord[]): Promise<void> {
        await writeJsonAtomic(join(this.owner.directory(), 'integration-requests.json'), requests, { mode: 0o600 });
        this.requests = requests;
    }

    /** Request protected owner input, with separate identities for separate resources on one origin. */
    public async request(input: Pick<IntegrationRequest, 'name' | 'target'> & { task?: string; agent?: string; problem?: IntegrationRequest['problem'] }): Promise<string> {
        const name = credentialName(input.name);
        const target = destination(input.target);
        return await this.owner.mutex.run(async () => {
            const matches = (item: RequestRecord) => item.name === name && item.target === target;
            const problem = this.owner.key() ? input.problem ?? 'missing' : 'locked';
            const denial = this.requests.find(item => matches(item) && item.state === 'dismissed' && item.problem === problem &&
                (input.task ? item.tasks.includes(input.task) : !item.tasks.length) && Date.parse(item.settledAt ?? '') > Date.now() - DENIAL_MS);
            if (denial) throw new PtbkError('The owner already declined this access request for the task.', { kind: 'authentication' });
            const existing = this.requests.find(item => matches(item) && item.state === 'pending');
            const item: RequestRecord = {
                id: existing?.id ?? 'ic_' + randomBytes(12).toString('hex'), name, target, problem,
                createdAt: existing?.createdAt ?? new Date().toISOString(), state: 'pending',
                agents: [...new Set([...(existing?.agents ?? []), ...(input.agent ? [input.agent] : [])])],
                tasks: [...new Set([...(existing?.tasks ?? []), ...(input.task ? [input.task] : [])])],
            };
            await this.writeRequests([...this.requests.filter(old => old !== existing), item]);
            this.owner.onChange();
            return item.id;
        });
    }

    /** Owner-facing pending actions, separate from browser sign-in requests. */
    public pending(): IntegrationRequest[] {
        return this.requests.filter(item => item.state === 'pending').map(({ id, name, target, problem, agents, tasks, createdAt }) =>
            ({ id, name, target, problem, agents: [...agents], tasks: [...tasks], createdAt }));
    }

    /** User declined this request. Wake its tasks and report the decision without falling back to a website login. */
    public async reject(id: string): Promise<boolean> {
        return await this.owner.mutex.run(async () => {
            const current = this.requests.find(item => item.id === id && item.state === 'pending');
            if (!current) return false;
            await this.writeRequests(this.requests.map(item => item === current ? { ...item, state: 'dismissed', settledAt: new Date().toISOString() } : item));
            this.owner.onSettled?.();
            this.owner.onChange();
            return true;
        });
    }

    /** The scheduler only needs a safe label and an outcome. No endpoint, login metadata or token is relayed. */
    public action(id: string) {
        const item = this.requests.find(request => request.id === id);
        if (!item) return undefined;
        const feedback = item.state === 'resolved'
            ? 'The owner supplied integration access. Verify it by using the authorized integration. Do not repeat completed actions.'
            : 'The owner declined the integration access request. Continue without it if possible or report the blocked step. Do not request credentials in chat.';
        return { state: item.state, origin: item.name, problem: item.problem, integration: true as const, ...(item.state === 'pending' ? {} : { feedback }) };
    }
}
