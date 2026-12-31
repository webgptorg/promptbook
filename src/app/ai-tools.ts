import type { HarnessUsageSnapshot } from '../harness/usage.js';
import { randomUUID } from 'node:crypto';
import { shortHash } from '../common/ids.js';
import type { ToolOperationOutcome } from '../tools/operations.js';
import type { HarnessAvailability, HarnessContext, HarnessInspection, HarnessPlugin } from '../harness/types.js';
import { harnessLoginMethods } from '../harness/maintenance.js';
import { createRedactor } from '../common/redact.js';
import { stripAnsi } from '../ui/ansi.js';
import { presentHarnessChallenge } from '../onboarding/harness-challenge.js';
import { verifyHarness } from '../onboarding/verify-harness.js';
import type { OnboardingPrompt } from '../onboarding/contract.js';
import type { HarnessToolRecord } from '../tools/model.js';
import { api, type ContractResponse } from '../vendor/app-platform.js';
import type { AccessStore, Actor } from './web/access.js';

/** Provider calls and diagnostics stay bounded independently from a browser's polling. */
const AI_CHECK_TIMEOUT_MS = 30_000;
/** Largest untrusted diagnostic shown by the AI-tool contract. */
const AI_DIAGNOSTIC_LENGTH = 2048;
/** Maximum version text accepted by the AI-tool contract. */
const AI_VERSION_LENGTH = 64;

/** One observed harness, with its current project-scoped invocation context. @private App AI tools */
export type HarnessToolTarget = { readonly plugin: HarnessPlugin; readonly tool: HarnessToolRecord; readonly context: HarnessContext; readonly inspection: HarnessInspection; readonly configured: boolean; readonly instanceId?: string };

/** Browser mutations use only the shared typed HARNESS operations. @private App AI tools */
export type ManageHarnessRequest =
    | { readonly action: 'add'; readonly variant: string; readonly name: string }
    | { readonly action: 'rename' | 'enable' | 'disable' | 'remove' | 'move'; readonly id: string; readonly revision: string;
        readonly name?: string; readonly direction?: 'up' | 'down'; readonly confirmLast?: boolean; readonly finishCurrent?: boolean };

/** A name is project-local; provider aliases must never address two different accounts for a mutation. @private App AI tools */
export function instanceHarnessToolId(name: string): string { return 'instance-' + shortHash(name, 48); }

/** Opaque revision of the saved record, not its resolved secrets. @private App AI tools */
export function harnessRevision(tool: HarnessToolRecord): string { return shortHash(JSON.stringify(tool), 48); }

/** Project operations shared with the CLI; candidate credentials are committed only after verification. @private App AI tools */
export type HarnessToolsBackend = {
    readonly usage?: (target: HarnessToolTarget, refresh: boolean) => Promise<HarnessUsageSnapshot>;
    readonly targets: () => Promise<readonly HarnessToolTarget[]>;
    readonly managedTargets?: () => Promise<readonly HarnessToolTarget[]>;
    readonly manage?: (request: ManageHarnessRequest, target: HarnessToolTarget | undefined, actor: Actor, access: AccessStore, signal: AbortSignal) => Promise<ToolOperationOutcome>;
    readonly prepare: (target: HarnessToolTarget, method: 'account' | 'api-key', key?: string) => HarnessContext;
    readonly commit: (target: HarnessToolTarget, context: HarnessContext, key?: string) => Promise<void>;
    readonly discard: (context: HarnessContext) => Promise<void>;
    readonly signOut: (target: HarnessToolTarget) => Promise<void>;
    readonly verified?: (target: HarnessToolTarget) => Promise<void>;
    readonly temporarilyUnavailable?: (target: HarnessToolTarget, availability: HarnessAvailability, diagnostic: string) => Promise<void>;
    readonly onConfigurationChange?: (listener: (pluginId: string) => void) => () => void;
    readonly onFailure?: (listener: (pluginId: string, context: HarnessContext, diagnostic: string) => void) => () => void;
    readonly verify?: typeof verifyHarness;
};

/** Stable v1 IDs name harness adapters; named ptbk.json instances remain the backend's source of truth. @private App AI tools */
export function legacyHarnessId(pluginId: string): string { return pluginId === 'openai-codex' ? 'codex' : pluginId === 'gemini' ? 'gemini-cli' : pluginId; }

/** A real check's safe, transient outcome. */
type Observation = { readonly availability?: HarnessAvailability; readonly identity?: string; readonly checkedAt: string; readonly status: string; readonly problem: { readonly code: string; readonly message: string } | null };

/** Only a project-selected, enabled record is active. Host discovery does not express project intent. */
function isActive(target: HarnessToolTarget): boolean { return target.configured && target.tool.isEnabled; }

/** An observation of a former record must never mark another account, endpoint or disabled tool. */
function toolIdentity(tool: HarnessToolRecord): string { return JSON.stringify(tool); }

/** A single session-bound provider interaction, never serialized or logged. */
type SignIn = {
    readonly id: string; readonly toolId: string; readonly actor: Actor; readonly access: AccessStore; readonly target: HarnessToolTarget;
    readonly expires: number; readonly configurationRevision?: number; abort: AbortController;
    method: 'account' | 'api-key'; context: HarnessContext; prompt?: OnboardingPrompt; submit?: (code: string) => Promise<void>;
    loginPrompt?: Extract<OnboardingPrompt, { kind: 'harness-login' }>;
    readonly privateValues: Set<string>;
    done: boolean; committed?: boolean; busy: boolean; generation: number;
};

/** Fixed contract problems, with no provider output or credentials. */
function fail(code: string): ContractResponse { return { kind: 'problem', problem: api.createProblem(code) }; }

/** Redacts first, then removes terminal escapes and bounds a provider diagnostic. */
function safeDiagnostic(text: string, context: HarnessContext, extra: readonly string[] = []): string {
    // eslint-disable-next-line no-control-regex -- Provider terminal controls must never reach a browser diagnostic.
    return stripAnsi(createRedactor(extra, context.env)(text)).replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, AI_DIAGNOSTIC_LENGTH) || 'The provider could not verify a response.';
}

/** Classifies real provider failures; only authentication failures stop automatic chat retries. */
function observation(message: string, context: HarnessContext, availability?: HarnessAvailability): Observation {
    const text = safeDiagnostic(message, context);
    const code = availability ? (availability.kind === 'temporary' ? 'provider-unavailable' : 'quota-exceeded') : /oauth.*(?:expir|refresh|revok)|session expired|refresh.token/i.test(text) ? 'sign-in-expired'
        : /not (?:signed|logged) in|sign.?in required|unauthenticated|authentication required/i.test(text) ? 'not-signed-in'
        : /(?:api.?key|key).*(?:invalid|reject)|invalid.*(?:api.?key|key)/i.test(text) ? 'key-rejected'
        : /quota|billing|credit|rate.limit|usage.limit/i.test(text) ? 'quota-exceeded'
        : /network|timed?.?out|unavailable|ECONN|\b5\d\d\b/i.test(text) ? 'provider-unavailable' : 'check-failed';
    return { checkedAt: new Date().toISOString(), status: code === 'sign-in-expired' || code === 'not-signed-in' ? 'needs-sign-in' : 'error', problem: { code, message: text }, ...(availability ? { availability } : {}) };
}

/** Browser maintenance of real harnesses, independent from one-time initialization. @private App AI tools */
export class ProjectHarnessTools {
    private readonly observations = new Map<string, Observation>();
    private readonly checks = new Map<string, Promise<void>>();
    private readonly signIns = new Map<string, SignIn>();
    private readonly changes = new Map<string, number>();
    private readonly rate = new Map<string, { at: number; count: number }>();
    private readonly listeners = new Set<() => void>();
    private readonly abort = new AbortController();
    private sequence = 0;
    private readonly initialChecks = new Map<string, string>();
    private readonly checkIdentities = new Map<string, string>();
    private readonly configurationRevisions = new Map<string, number>();
    private readonly managementEpoch = randomUUID();
    private readonly unsubscribe?: () => void;
    private readonly unsubscribeConfiguration?: () => void;

    public constructor(private readonly backend: HarnessToolsBackend) {
        this.unsubscribeConfiguration = backend.onConfigurationChange?.(pluginId => {
            const id = legacyHarnessId(pluginId);
            this.configurationRevisions.set(id, (this.configurationRevisions.get(id) ?? 0) + 1);
            this.observations.delete(id);
            this.initialChecks.delete(id);
            this.checkIdentities.delete(id);
            this.changed(id);
        });
        this.unsubscribe = backend.onFailure?.((pluginId, context, diagnostic) => {
            if (!context.tool?.isEnabled || context.tool.authentication === 'NONE') return;
            const id = this.backend.managedTargets ? instanceHarnessToolId(context.tool.name) : legacyHarnessId(pluginId);
            const identity = toolIdentity(context.tool);
            const previous = this.observations.get(id);
            if (previous && previous.identity !== identity) return;
            this.observations.set(id, { ...observation(diagnostic, context), identity, status: 'needs-sign-in' }); this.changed(id);
        });
    }

    /** Latest change marker; an event stream gets only IDs, never diagnostics or prompts. */
    public get revision(): number { return this.sequence; }

    /** IDs changed since a stream's marker. */
    public changedSince(since: number): readonly string[] { return [...this.changes].filter(([, revision]) => revision > since).map(([id]) => id); }

    /** Waits until an observation changes, disposing the listener when its browser disconnects. */
    public async waitForChange(since: number, signal: AbortSignal): Promise<void> {
        if (since !== this.sequence || signal.aborted) return;
        await new Promise<void>(resolve => {
            const done = (): void => { this.listeners.delete(done); signal.removeEventListener('abort', done); resolve(); };
            this.listeners.add(done); signal.addEventListener('abort', done, { once: true });
        });
    }

    /** Announces a status, check or credential transition. */
    private changed(id: string): void { this.changes.set(id, ++this.sequence); for (const listener of this.listeners) listener(); }

    /** Looks up the current configuration, so deleted or changed tools cannot be silently overwritten. */
    private async target(id: string): Promise<HarnessToolTarget | undefined> {
        if (id.startsWith('instance-')) return (await this.backend.managedTargets?.() ?? []).find(item => item.instanceId === id);
        return (await this.backend.targets()).find(item => legacyHarnessId(item.plugin.id) === id);
    }

    /** The optional additive provider usage route is advertised only when backed by the engine reader. */
    public get usageAvailable(): boolean { return Boolean(this.backend.usage); }

    /** Read account quota for a configured tool only; no functional check or setup operation is triggered. */
    public async usage(id: string, refresh: boolean): Promise<ContractResponse> {
        const target = await this.target(id);
        if (!target?.configured) return fail('not-found');
        if (!this.backend.usage) return fail('capability-not-supported');
        return { kind: 'ok', data: await this.backend.usage(target, refresh) };
    }

    /** Only an engine with the complete named-instance backend advertises management. */
    public get managementAvailable(): boolean { return Boolean(this.backend.managedTargets && this.backend.manage); }

    /** Reject confirmations from an older inventory or engine process, including removed/recreated names and reorder. */
    private managementRevision(target: HarnessToolTarget, targets: readonly HarnessToolTarget[]): string {
        return shortHash(JSON.stringify([this.managementEpoch, harnessRevision(target.tool), this.configurationRevisions.get(target.instanceId ?? '') ?? 0, targets.map(item => item.instanceId)]), 48);
    }

    /** Keep provider catalog and disabled named instances separate; never probe unselected credentials. */
    public async inventory(): Promise<ContractResponse> {
        if (!this.backend.managedTargets) return fail('capability-not-supported');
        const targets = await this.backend.managedTargets();
        const catalog = await this.backend.targets();
        for (const target of targets) this.verifyIfDue(target);
        return { kind: 'ok', data: {
            items: targets.map(target => ({ instanceName: target.tool.name, variant: target.plugin.id,
                revision: this.managementRevision(target, targets), enabled: target.tool.isEnabled, tool: this.view(target) })),
            catalog: catalog.map(target => ({ variant: target.plugin.id, name: target.plugin.displayName,
                installed: target.inspection.installed, canInstall: Boolean(target.plugin.npmPackage) })),
        } };
    }

    /** Owner-protected operations address the exact record and revision, never the provider alias. */
    public async manage(request: ManageHarnessRequest, actor: Actor, access: AccessStore, signal: AbortSignal): Promise<ContractResponse> {
        if (!this.backend.manage || !this.backend.managedTargets) return fail('capability-not-supported');
        const targets = await this.backend.managedTargets();
        const target = request.action === 'add' ? undefined : targets.find(item => item.instanceId === request.id);
        if (request.action !== 'add' && (!target || this.managementRevision(target, targets) !== request.revision)) return fail('revision-conflict');
        const outcome = await this.backend.manage(request, target, actor, access, signal);
        if (outcome.status === 'needs-acknowledgement') return { kind: 'ok', data: { status: 'needs-confirmation', requirements: outcome.requirements.map(({ kind, message }) => ({ kind, message })) } };
        if (target && outcome.status === 'applied') {
            for (const attempt of this.signIns.values()) if (attempt.target.tool.name === target.tool.name && !attempt.committed) this.discard(attempt);
            this.changed(target.instanceId!);
        }
        const inventory = await this.inventory();
        if (inventory.kind !== 'ok') return inventory;
        return { kind: 'ok', data: { status: 'applied', inventory: inventory.data } };
    }

    /** Supported browser flows, never a promise to install an absent tool or open an inaccessible host terminal. */
    private methods(target: HarnessToolTarget): ('account' | 'api-key')[] {
        return target.inspection.installed && target.inspection.problem !== 'unstartable' && target.tool.authentication !== 'NONE' ? [...(target.plugin.accountHomeVariable ? ['account' as const] : []), ...(target.plugin.setupApiKey ? ['api-key' as const] : [])] : [];
    }

    /** Projects an observation through the contract; inspection alone never claims a successful model call. */
    private view(target: HarnessToolTarget): Record<string, unknown> {
        const id = target.instanceId ?? legacyHarnessId(target.plugin.id);
        const identity = toolIdentity(target.tool);
        const observed = this.observations.get(id);
        const alternative = target.configured ? this.observations.get(target.instanceId ? legacyHarnessId(target.plugin.id) : instanceHarnessToolId(target.tool.name)) : undefined;
        const checked = observed?.identity === identity ? observed : alternative?.identity === identity ? alternative : undefined;
        const needs = target.tool.authentication !== 'NONE' && target.inspection.problem === 'signed-out';
        const missing = !target.inspection.installed;
        const unstartable = target.inspection.problem === 'unstartable';
        const base = { id, name: target.plugin.displayName, version: target.inspection.version?.slice(0, AI_VERSION_LENGTH) ?? null, signInMethods: this.methods(target) };
        // Catalog entries are never a request, even if the executable is installed or the OS user is signed out.
        if (!isActive(target)) return { ...base, auth: null, checking: false, checkedAt: null, status: target.configured ? 'disabled' : 'not-configured', problem: null };
        const availability = !missing && !needs && !unstartable ? target.inspection.availability ??
            (checked?.availability && (!checked.availability.recheckAt || Date.parse(checked.availability.recheckAt) > Date.now()) ? checked.availability : undefined) : undefined;
        const pendingVerification = target.inspection.authenticated !== false && !checked;
        const temporary = availability ? observation(target.inspection.availability ? target.inspection.summary : checked?.problem?.message ?? 'Waiting for the provider.', target.context, availability) : undefined;
        const auth = !missing && !unstartable && !needs && checked?.status !== 'needs-sign-in' && target.tool.authentication !== 'NONE' && target.inspection.authentication !== 'none'
            ? { method: target.tool.authentication === 'API_KEY' ? 'api-key' : 'account', account: null } : null;
        const state = missing ? { status: 'not-installed', problem: { code: 'not-installed', message: 'This tool is not installed on the engine host.' } }
            : unstartable ? { status: 'error', problem: { code: 'check-failed', message: safeDiagnostic(target.inspection.summary, target.context) } }
            : needs ? { status: 'needs-sign-in', problem: { code: /expir|refresh|revok/i.test(target.inspection.summary) ? 'sign-in-expired' : 'not-signed-in', message: safeDiagnostic(target.inspection.summary, target.context) } }
            : temporary ? { status: temporary.status, problem: temporary.problem }
            : !target.inspection.usable && target.inspection.problem !== 'signed-out' ? { status: 'error', problem: { code: target.inspection.problem === 'error' ? 'provider-unavailable' : 'check-failed', message: safeDiagnostic(target.inspection.summary, target.context) } }
            : checked && !(target.tool.authentication === 'NONE' && checked.status === 'needs-sign-in') ? { status: checked.status, problem: checked.problem }
            : pendingVerification ? { status: 'error', problem: { code: 'check-failed', message: 'A live response has not yet been verified.' } }
            : { status: 'needs-sign-in', problem: { code: 'not-signed-in', message: 'This project has not verified a response from this tool yet.' } };
        return { ...base, auth, checking: this.checkIdentities.get(id) === identity || this.checkIdentities.get(target.instanceId ? legacyHarnessId(target.plugin.id) : instanceHarnessToolId(target.tool.name)) === identity, checkedAt: checked?.checkedAt ?? null, ...(availability ? { availability } : {}), ...state };
    }

    /** Lists the project's selected tools separately from the available catalog; only selected tools are checked. */
    public async list(): Promise<ContractResponse> {
        const targets = await this.backend.targets();
        for (const target of targets) {
            const id = legacyHarnessId(target.plugin.id);
            if (!isActive(target)) {
                this.observations.delete(id);
                this.initialChecks.delete(id);
                continue;
            }
            this.verifyIfDue(target);
        }
        return { kind: 'ok', data: { items: targets.filter(isActive).map(target => this.view(target)), availableItems: targets.filter(target => !isActive(target)).map(target => this.view(target)) } };
    }

    /** One current status. */
    public async get(id: string): Promise<ContractResponse> {
        const target = await this.target(id);
        if (!target) return fail('not-found');
        this.verifyIfDue(target);
        return { kind: 'ok', data: this.view(target) };
    }

    /** Inspects a previously deferred configured tool on the next visit after its cooldown; reads during it are free. */
    private verifyIfDue(target: HarnessToolTarget): void {
        const id = target.instanceId ?? legacyHarnessId(target.plugin.id);
        const alias = target.instanceId ? legacyHarnessId(target.plugin.id) : instanceHarnessToolId(target.tool.name);
        const checked = this.observations.get(id) ?? (this.observations.get(alias)?.identity === toolIdentity(target.tool) ? this.observations.get(alias) : undefined);
        const retryAt = checked?.availability?.recheckAt ? Date.parse(checked.availability.recheckAt) : NaN;
        if (target.configured && target.tool.isEnabled && target.inspection.installed && target.inspection.problem !== 'signed-out' && target.inspection.problem !== 'unstartable' &&
            !target.inspection.availability && !this.checks.has(id) && this.checkIdentities.get(alias) !== toolIdentity(target.tool) && (!checked || Number.isFinite(retryAt) && retryAt <= Date.now())) {
            void this.check(id).catch(() => undefined);
        }
    }

    /** A real call, coalesced per tool; failed credentials are never accepted based on a key's shape. */
    public async check(id: string, actor?: Actor): Promise<ContractResponse> {
        const target = await this.target(id);
        if (!target || !isActive(target)) return fail('not-found');
        if (!target.inspection.installed) return fail('ai-tool-not-installed');
        if (target.inspection.problem === 'unstartable') return { kind: 'ok', data: this.view(target) };
        const alias = target.instanceId ? legacyHarnessId(target.plugin.id) : instanceHarnessToolId(target.tool.name);
        if (!this.checks.has(id) && this.checkIdentities.get(alias) !== toolIdentity(target.tool)) {
            const client = actor?.sessionId ?? 'engine';
            const limit = this.rate.get(client);
            if (limit && Date.now() - limit.at < 60_000 && limit.count >= 30) return fail('rate-limited');
            if (!limit || Date.now() - limit.at >= 60_000) this.rate.set(client, { at: Date.now(), count: 1 }); else limit.count++;
            if (this.rate.size > 1000) for (const [key, entry] of this.rate) if (Date.now() - entry.at >= 60_000) this.rate.delete(key);
            const context = { ...target.context, signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(AI_CHECK_TIMEOUT_MS)]) };
            const identity = toolIdentity(target.tool);
            this.initialChecks.set(id, identity);
            const revision = this.configurationRevisions.get(id);
            const stillCurrent = async (): Promise<HarnessToolTarget | undefined> => {
                const current = await this.target(id).catch(() => undefined);
                return current && isActive(current) && toolIdentity(current.tool) === identity && this.configurationRevisions.get(id) === revision && !context.signal.aborted ? current : undefined;
            };
            const work = Promise.resolve().then(async () => {
                // The pool owns credential-free runtime readiness; a raw CLI login probe would incorrectly request a cloud account.
                const inspection = target.tool.authentication === 'NONE' ? target.inspection : await target.plugin.inspect(context);
                const result = await (this.backend.verify ?? verifyHarness)(target.plugin, context, inspection, AI_CHECK_TIMEOUT_MS);
                const current = await stillCurrent();
                if (!current) return;
                const checked = result.call ? { checkedAt: new Date().toISOString(), status: 'signed-in', problem: null } : observation(result.diagnostic, context, result.availability);
                this.observations.set(id, { ...checked, ...(target.tool.authentication === 'NONE' && checked.status === 'needs-sign-in' ? { status: 'error', problem: { code: 'check-failed', message: checked.problem!.message } } : {}), identity });
                if (result.availability) await this.backend.temporarilyUnavailable?.(current, result.availability, result.diagnostic);
                if (result.call) await this.backend.verified?.(current);
            }).catch(async () => {
                if (await stillCurrent()) this.observations.set(id, { ...observation('The provider check failed.', context), identity });
            }).finally(() => { this.checks.delete(id); this.checkIdentities.delete(id); this.changed(id); });
            this.checkIdentities.set(id, identity);
            this.checks.set(id, work); this.changed(id);
        }
        return { kind: 'ok', data: this.view(target) };
    }

    /** Forgets an old native flow and deletes only its uncommitted private profile. */
    private discard(signIn: SignIn): void {
        signIn.abort.abort(); signIn.generation++; signIn.submit = undefined;
        if (!signIn.committed && !signIn.done) void this.backend.discard(signIn.context).catch(() => undefined);
        if (this.signIns.get(signIn.toolId) === signIn) this.signIns.delete(signIn.toolId);
    }

    /** Every use rechecks session ownership, expiry, membership and permission. */
    private current(id: string, signInId: string, actor: Actor): SignIn | undefined {
        const signIn = this.signIns.get(id);
        if (!signIn || signIn.id !== signInId || signIn.actor.sessionId !== actor.sessionId || signIn.actor.memberId !== actor.memberId) return undefined;
        const member = signIn.access.member(actor.memberId);
        if (signIn.expires <= Date.now() || !member || member.status !== 'active' || !signIn.access.sessions(actor.memberId).some(session => session.id === actor.sessionId) || !signIn.access.permissionsOf(member).includes('ai-tools.manage')) { this.discard(signIn); return undefined; }
        return signIn;
    }

    /** A safe status for the one owner session; no candidate credential is ever projected. */
    private async signInView(signIn: SignIn): Promise<ContractResponse> {
        const wasDone = signIn.done;
        let target = await this.target(signIn.toolId);
        // A poll may have inspected the old profile while the verified replacement was being committed.
        if (!wasDone && signIn.done) target = await this.target(signIn.toolId);
        if (!target) return fail('not-found');
        return { kind: 'ok', data: { id: signIn.id, aiToolId: signIn.toolId, method: signIn.method, expiresAt: new Date(signIn.expires).toISOString(), activity: [],
            status: signIn.done ? 'completed' : signIn.prompt ? 'pending' : 'working', prompt: signIn.prompt ?? null, tool: this.view(target) } };
    }

    /** Reads a prompt that may have been replaced by a native process callback. */
    private promptOf(signIn: SignIn): OnboardingPrompt | undefined { return signIn.prompt; }

    /** Starts one isolated attempt; old live credentials stay active until its real verification succeeds. */
    public async start(id: string, method: 'account' | 'api-key', actor: Actor, access: AccessStore): Promise<ContractResponse> {
        const target = await this.target(id);
        if (!target) return fail('not-found');
        if (!target.inspection.installed) return fail('ai-tool-not-installed');
        if (!this.methods(target).includes(method)) return fail('ai-tool-method-unsupported');
        await access.recordAudit('ai-tool.sign-in.start', actor, 'ai-tool', id);
        for (const previous of this.signIns.values()) if (previous.toolId === id || (target.configured && previous.target.tool.name === target.tool.name)) this.discard(previous);
        const signIn: SignIn = { id: randomUUID(), toolId: id, target, method, actor, access, expires: Date.now() + 15 * 60_000,
            configurationRevision: this.configurationRevisions.get(id), abort: new AbortController(), context: this.backend.prepare(target, method), done: false, busy: false, generation: 0, privateValues: new Set() };
        this.signIns.set(id, signIn);
        if (method === 'api-key') this.keyPrompt(signIn);
        else void this.account(signIn);
        return await this.signInView(signIn);
    }

    /** A fresh write-only key prompt, also after a rejected key. */
    private keyPrompt(signIn: SignIn, error?: string): void {
        const setup = signIn.target.plugin.setupApiKey!;
        signIn.prompt = { id: randomUUID(), kind: 'secret', title: setup.label, question: 'Enter your provider API key.', label: setup.label, helpUrl: setup.url,
            placeholder: null, hint: 'The key is verified before this project switches to it.', error: error ?? null, canGoBack: false,
            alternatives: this.methods(signIn.target).includes('account') ? [{ id: 'account', label: 'Sign in with your account instead', description: null, href: null }] : [] };
    }

    /** Switches method within one session-bound interaction; callbacks from its old process are invalidated. */
    private async restart(signIn: SignIn, method: 'account' | 'api-key'): Promise<ContractResponse> {
        signIn.abort.abort(); signIn.generation++;
        await this.backend.discard(signIn.context);
        signIn.abort = new AbortController(); signIn.context = this.backend.prepare(signIn.target, method);
        signIn.method = method; signIn.prompt = undefined; signIn.submit = undefined; signIn.busy = false;
        signIn.loginPrompt = undefined;
        if (method === 'api-key') this.keyPrompt(signIn); else void this.account(signIn);
        return await this.signInView(signIn);
    }

    /** Runs the same device or returned-code flow as setup, now scoped to this maintenance attempt. */
    private async account(signIn: SignIn): Promise<void> {
        const generation = ++signIn.generation;
        signIn.busy = true; signIn.prompt = undefined; signIn.submit = undefined;
        const context = { ...signIn.context, signal: signIn.abort.signal };
        try {
            const methods = await harnessLoginMethods(signIn.target.plugin, context, 'remote');
            const method = methods.find(item => item.returnChallenge || item.deviceChallenge);
            if (!method) throw new Error('This tool has no supported browser sign-in method.');
            const problem = await presentHarnessChallenge(signIn.target.plugin, context, method, signIn.abort.signal, undefined, Boolean(signIn.target.plugin.setupApiKey), (prompt, submit) => {
                if (this.signIns.get(signIn.toolId) !== signIn || signIn.generation !== generation || signIn.abort.signal.aborted) return;
                signIn.prompt = { ...prompt, canGoBack: false, alternatives: prompt.alternatives?.filter(item => item.id === 'api-key') };
                if (signIn.prompt.kind === 'harness-login') signIn.loginPrompt = signIn.prompt;
                signIn.submit = submit;
            });
            if (problem) throw new Error(problem);
            if (signIn.generation !== generation || signIn.abort.signal.aborted) return;
            await this.verifyAndCommit(signIn, context);
        } catch (error) {
            if (!signIn.abort.signal.aborted && signIn.generation === generation) {
                const prompt = this.promptOf(signIn) ?? signIn.loginPrompt;
                if (prompt?.kind === 'harness-login') signIn.prompt = { ...prompt, id: randomUUID(), status: 'failed', diagnostic: safeDiagnostic(error instanceof Error ? error.message : 'Sign-in could not finish.', context, [...signIn.privateValues]), error: null };
                else if (signIn.target.plugin.setupApiKey) { signIn.method = 'api-key'; this.keyPrompt(signIn, 'Browser sign-in is unavailable. Retry with an API key or start a new account sign-in.'); }
                else { if (isActive(signIn.target)) this.observations.set(signIn.toolId, { ...observation(error instanceof Error ? error.message : 'Browser sign-in could not finish.', context), identity: toolIdentity(signIn.target.tool) }); this.discard(signIn); this.changed(signIn.toolId); }
            }
        } finally { if (signIn.generation === generation) { signIn.busy = false; signIn.submit = undefined; } }
    }

    /** Verify before persisting; cancelled, expired or revoked sessions cannot promote credentials. */
    private async verifyAndCommit(signIn: SignIn, context: HarnessContext, key?: string): Promise<void> {
        const generation = signIn.generation;
        signIn.prompt = undefined;
        const result = await (this.backend.verify ?? verifyHarness)(signIn.target.plugin, context, await signIn.target.plugin.inspect(context), AI_CHECK_TIMEOUT_MS);
        if (!this.current(signIn.toolId, signIn.id, signIn.actor) || generation !== signIn.generation || context.signal?.aborted) return;
        if (!result.call) throw new Error(safeDiagnostic(result.diagnostic, context, key ? [key] : []));
        await signIn.access.commitHarnessToolCredentials(signIn.actor, signIn.toolId, async () => {
            if (generation !== signIn.generation || context.signal?.aborted || this.signIns.get(signIn.toolId) !== signIn) throw new Error('The sign-in changed before verification finished.');
            const current = await this.target(signIn.toolId);
            if (!current || this.configurationRevisions.get(signIn.toolId) !== signIn.configurationRevision || current.configured !== signIn.target.configured || toolIdentity(current.tool) !== toolIdentity(signIn.target.tool)) throw new Error('The tool changed while signing in. Reopen its current setup.');
            await this.backend.commit(signIn.target, context, key);
            // Cancellation after persistence must not remove the now-active private profile.
            signIn.committed = true;
        });
        const current = await this.target(signIn.toolId).catch(() => undefined);
        if (current && isActive(current) && current.tool.name === context.tool?.name && current.tool.authentication === context.tool.authentication && current.tool.accountProfile === context.tool.accountProfile && current.tool.apiKey === context.tool.apiKey) {
            const identity = toolIdentity(current.tool);
            this.initialChecks.set(signIn.toolId, identity);
            this.observations.set(signIn.toolId, { identity, checkedAt: new Date().toISOString(), status: 'signed-in', problem: null });
        }
        signIn.done = true; signIn.prompt = undefined; signIn.submit = undefined;
        await signIn.access.recordAudit('ai-tool.sign-in.complete', signIn.actor, 'ai-tool', signIn.toolId, 'success', undefined, { method: signIn.method });
        this.changed(signIn.toolId);
    }

    /** Read only the initiating browser's current attempt. */
    public async read(id: string, signInId: string, actor: Actor): Promise<ContractResponse> { const signIn = this.current(id, signInId, actor); return signIn ? await this.signInView(signIn) : fail('not-found'); }

    /** Consumes prompt identity before awaiting provider I/O, preventing replay or concurrent credential promotion. */
    public async answer(id: string, signInId: string, actor: Actor, input: Readonly<Record<string, unknown>>): Promise<ContractResponse> {
        const signIn = this.current(id, signInId, actor);
        if (!signIn) return fail('not-found');
        if (!signIn.prompt || signIn.prompt.id !== input.promptId) return fail('ai-tool-sign-in-stale');
        if (input.action === 'alternative') {
            const method = input.alternativeId === 'api-key' ? 'api-key' : input.alternativeId === 'account' ? 'account' : undefined;
            if (!method || !signIn.prompt.alternatives?.some(item => item.id === input.alternativeId && !item.href)) return fail('validation-failed');
            return await this.restart(signIn, method);
        }
        const answer = input.answer as { kind: string; value?: string; returnCode?: string | null };
        if (answer.kind !== signIn.prompt.kind) return fail('validation-failed');
        if (answer.kind === 'secret') {
            const key = answer.value!;
            signIn.privateValues.add(key);
            const generation = ++signIn.generation;
            signIn.prompt = undefined; signIn.busy = true;
            const context = { ...this.backend.prepare(signIn.target, 'api-key', key), signal: signIn.abort.signal };
            try { await this.verifyAndCommit(signIn, context, key); }
            catch (error) { if (!context.signal.aborted && generation === signIn.generation) this.keyPrompt(signIn, safeDiagnostic(error instanceof Error ? error.message : 'The key was refused.', context, [...signIn.privateValues])); }
            finally { if (generation === signIn.generation) signIn.busy = false; }
        } else if (answer.returnCode === null) {
            return await this.restart(signIn, 'account');
        } else {
            const submit = signIn.submit;
            if (!submit) return fail('ai-tool-sign-in-stale');
            signIn.privateValues.add(answer.returnCode!);
            signIn.submit = undefined;
            if (signIn.prompt.kind === 'harness-login') signIn.prompt = { ...signIn.prompt, id: randomUUID(), status: 'verifying' };
            await submit(answer.returnCode!);
        }
        return this.current(id, signInId, actor) ? await this.signInView(signIn) : fail('not-found');
    }

    /** Cancelling keeps the previously verified credentials. */
    public async cancel(id: string, signInId: string, actor: Actor): Promise<ContractResponse> {
        const signIn = this.current(id, signInId, actor); if (!signIn) return fail('not-found');
        await signIn.access.commitHarnessToolCredentials(actor, id, async () => { this.discard(signIn); });
        return { kind: 'ok', data: null };
    }

    /** Removes only this project's reference/profile, never the OS user's shared account. */
    public async signOut(id: string, actor: Actor, access: AccessStore): Promise<ContractResponse> {
        const target = await this.target(id); if (!target || !isActive(target) || target.tool.authentication === 'NONE') return fail('not-found');
        const attempt = this.signIns.get(id); if (attempt) this.discard(attempt);
        await access.commitHarnessToolCredentials(actor, id, () => this.backend.signOut(target));
        const current = await this.target(id);
        if (current && isActive(current) && current.tool.name === target.tool.name) this.observations.set(id, { identity: toolIdentity(current.tool), checkedAt: new Date().toISOString(), status: 'needs-sign-in', problem: { code: 'not-signed-in', message: 'This project is signed out.' } });
        await access.recordAudit('ai-tool.sign-out', actor, 'ai-tool', id); this.changed(id);
        return await this.get(id);
    }

    /** Releases native processes and unfinished private profiles when the service stops. */
    public async stop(): Promise<void> { this.unsubscribe?.(); this.unsubscribeConfiguration?.(); this.abort.abort(); for (const signIn of this.signIns.values()) this.discard(signIn); await Promise.allSettled(this.checks.values()); }

}
