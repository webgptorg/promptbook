import { AUTONOMY_PRESETS, type AutonomyMode } from '../decisions/policy.js';
import type { AccessStore } from '../app/web/access.js';
import { randomUUID } from 'node:crypto';
import { errorMessage, PtbkError } from '../common/errors.js';
import { hostUnlock } from '../wallet/host-unlock.js';
import { verifyHarness, windowsHarnessDetail, type Verification } from './verify-harness.js';
import { recordHarnessAvailability } from '../harness/availability.js';
import { kebabIdentifier } from '../common/naming.js';
import { instanceEnvironment, nativeSetupTool } from '../engine/harnesses.js';
import { harnessLoginMethods, installHarness, needsHarnessInstallation } from '../harness/maintenance.js';
import { PreparatoryAvailabilityError, proposeProjectName, type PreparatoryCall } from '../harness/preparation.js';
import { presentHarnessChallenge } from './harness-challenge.js';
import { harnessPlugin } from '../harness/registry.js';
import { formatBytes } from '../inference/hardware.js';
import { readOllamaLibrary } from '../inference/ollama-library.js';
import { customOllamaModels, estimatedSelectedDownload, localModelChoiceId, MAX_LOCAL_MODEL_SELECTIONS, type LocalModelSelection } from '../inference/picker.js';
import { combineLocalSetupResults, discoverLocalSetup, localPreparatoryCall, planLocalSetup, prepareLocalSetup, type LocalSetupProgress, type LocalSetupResult } from '../inference/setup.js';
import { CUSTOM_LOCAL_MODELS, discoverHarnessChoices, harnessChoices, localModelChoices, localModelOptions, LOCAL_MODELS, selectionLabel, type HarnessDiscovery } from './harness-choices.js';
import type { HarnessAvailability, HarnessContext, HarnessLoginMethod, HarnessPlugin } from '../harness/types.js';
import type { Project } from '../project/workspace.js';
import { harnessPluginId, runtimeVariantLabel, type HarnessToolRecord } from '../tools/model.js';
import { completedOnboarding, onboardingReply, type OnboardingPrompt, type OnboardingState, type OnboardingActivity } from './contract.js';
import { discardPreparedApiKey, prepareApiHarness, readPreparedApiHarness, savePreparedApiKey, type PreparedApiHarness } from './credentials.js';
import { onboardingTarget, onboardingTargetExists, saveOnboarding, validOnboardingFolder, type OnboardingDraft } from './draft.js';
import { projectSetupCopy } from './project-setup-copy.js';
import { HARNESS_TERMINAL_PATH, HarnessLoginTerminal, type TerminalFrame } from './terminal.js';
import { MAX_ONBOARDING_FILES, type OnboardingFile, type OnboardingUploads } from './uploads.js';

/** The lifetime of one preparation or publication job. */
type Job = { readonly abort: AbortController };

/** An attended sign-in can be abandoned without cancelling preparation for the other tools. */
type Recovery = { readonly plugin: HarnessPlugin; readonly abort: AbortController; readonly canSkip: boolean };

/** Automatic checks never open a sign-in or ask the owner for input. */
type HarnessCheck =
    | { readonly call: PreparatoryCall }
    | { readonly availability: HarnessAvailability; readonly diagnostic: string }
    | { readonly diagnostic: string; readonly canSignIn: boolean; readonly usedApiKey?: boolean; readonly executablePath?: string };

/** The wire action used on device-code and API-key prompts, which have no decline button. */
const SKIP_HARNESS = 'skip-harness';

/** The current tool can be removed from setup without going back to the picker. */
function skipLabel(plugin: HarnessPlugin): string {
    return 'Skip ' + plugin.displayName;
}

/** Replaces one entry without dropping the other concurrent checks. */
function withActivity(current: readonly OnboardingActivity[] = [], entry: OnboardingActivity): readonly OnboardingActivity[] {
    const activity = current.some(item => item.id === entry.id) ? current.map(item => item.id === entry.id ? entry : item) : [...current, entry];
    return activity.slice(-16);
}

/** Private control milestone for the attended paired initializer; no credentials or browser data. @private onboarding */
export type OwnerSetupProgress = 'waiting-for-passkey' | 'waiting-for-browser' | 'ready';

/** What the operator sees over the local control socket, including a completed project's location. @private onboarding */
export type OnboardingView = {
    readonly engineId: string;
    readonly step: OnboardingDraft['step'];
    readonly onboarding: OnboardingState;
    readonly folder?: string;
    readonly error?: string;
    readonly nativeLogin?: HarnessSignInOptions;
};

/** Public presentation of a sign-in step, without any input or terminal transcript. @private onboarding */
export type HarnessSignInOptions = {
    readonly promptId: string;
    readonly harness: string;
    readonly instructions: string;
    readonly apiKey?: { readonly label: string; readonly url: string };
    readonly skipLabel?: string;
};

/** Live sign-in state. The draft holds only the surrounding setup step. */
type NativeLogin = {
    options: HarnessSignInOptions;
    readonly plugin: HarnessPlugin;
    readonly context: HarnessContext;
    readonly terminal: HarnessLoginTerminal;
    readonly finish: (check?: Verification) => void;
    checking: boolean;
};

/** Plain text safe to offer to any of the wizard clients. */
function label(text: string): string {
    // eslint-disable-next-line no-control-regex -- Prompt labels cannot carry terminal control characters.
    return text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 2000);
}

/** The selected account running with the same user and environment as the service. */
function harnessContext(plugin: HarnessPlugin, root: string, projectId: string, env: NodeJS.ProcessEnv, signal: AbortSignal, api?: PreparedApiHarness): HarnessContext {
    const tool: HarnessToolRecord = api?.tool ?? nativeSetupTool(plugin, projectId);
    return { projectRoot: root, env: instanceEnvironment(plugin, tool, api?.credential, env), tool, signal };
}

/**
 * Engine-owned onboarding. Accepted answers and the phase are durable; the browser and local clients
 * only display prompts and submit replies. A transient login can restart without replaying accepted answers.
 *
 * @private onboarding
 */
export class OnboardingSession {
    private draft: OnboardingDraft;
    private tail: Promise<unknown> = Promise.resolve();
    private job?: Job;
    private readonly running = new Set<Promise<void>>();
    private login?: OnboardingPrompt;
    private nativeLogin?: NativeLogin;
    private recovery?: Recovery;
    private deviceLogin?: AbortController;
    private loginFallback?: 'native-terminal' | 'api-key';
    private secretJob?: Promise<void>;
    private secretReturn?: OnboardingPrompt;
    private returnCode?: { readonly promptId: string; readonly submit: (code: string) => Promise<void> };
    private stopped = false;
    private discovery: HarnessDiscovery = { installed: [] };
    private preparedLocal?: LocalSetupResult;
    private localProgress = new Map<string, string>();

    public constructor(
        private readonly staging: Project,
        draft: OnboardingDraft,
        public readonly uploads: OnboardingUploads,
        private readonly env: NodeJS.ProcessEnv,
        private readonly finish: (draft: OnboardingDraft, save: (patch: Partial<OnboardingDraft>) => Promise<void>, local?: LocalSetupResult) => Promise<void>,
    ) {
        this.draft = draft;
        // Start warming the cache while the owner is still writing the brief, without delaying the brief itself.
        if (draft.step === 'intent') void readOllamaLibrary(env, { maxWaitMs: 0 }).catch(() => undefined);
    }

    /** Reads an authenticated client's current prompt without changing the draft. */
    public state(): OnboardingState {
        if (this.draft.step === 'done') return { ...completedOnboarding, activity: (this.draft.activity ?? []).filter(item => item.availability) };
        const prompt = this.nativeLogin?.checking ? undefined : this.login ?? this.prompt();
        const activity = (this.draft.activity ?? []).map((item) => item.status === 'running' && this.localProgress.has(item.id)
            ? { ...item, detail: this.localProgress.get(item.id)! } : item);
        return { status: prompt ? 'pending' : 'working', deferred: false, canDefer: false, activity, progress: null,
            prompt: prompt ? { ...prompt, details: prompt.details ?? [], alternatives: prompt.alternatives ?? [] } : null };
    }

    /** The non-secret local summary of this service. */
    public view(): OnboardingView {
        const { engineId, step, folder, error } = this.draft;
        return { engineId, step, folder, error, onboarding: this.state(), nativeLogin: this.signInOptions() };
    }

    /** Reads only the current presentation, so an old terminal tab cannot act on a different harness. */
    public signInOptions(): HarnessSignInOptions | undefined {
        return this.nativeLogin?.options;
    }

    /** Switches a running device-code sign-in to the same adapter's native terminal. */
    public useTerminal(promptId: unknown): void {
        if (!this.deviceLogin || this.deviceLogin.signal.aborted || !this.login || this.login.id !== promptId) {
            throw new PtbkError('The sign-in step has changed.', { kind: 'conflict' });
        }
        this.loginFallback = 'native-terminal';
        this.deviceLogin.abort();
    }

    /** Opening the explicit fallback link switches a presented login to the engine's private native terminal. */
    public async prepareTerminal(): Promise<void> {
        if (!this.deviceLogin) return;
        this.useTerminal(this.login?.id);
        const deadline = Date.now() + 10_000;
        while (!this.nativeLogin && this.deviceLogin && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 40));
        while (!this.nativeLogin && this.draft.step === 'prepare' && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 40));
    }

    /** Forwards only the current wizard's native login terminal. */
    public async terminal(owner: string, command: Readonly<Record<string, unknown>>): Promise<TerminalFrame | null> {
        const login = this.nativeLogin;
        if (!login || login.options.promptId !== command.promptId || login.context.signal?.aborted) throw new PtbkError('The sign-in step has changed.', { kind: 'conflict' });
        if (command.action === 'start' && login.checking) throw new PtbkError('A sign-in check is already running.', { kind: 'conflict' });
        return await login.terminal.command(owner, command);
    }

    /** Retains an explicitly entered provider key after a real response or a recognized temporary provider restriction. */
    public async useApiKey(promptId: unknown, value: unknown): Promise<void> {
        const login = this.nativeLogin;
        const currentId = this.login?.kind === 'secret' ? this.login.id : login?.options.promptId;
        if (!login || currentId !== promptId || login.context.signal?.aborted || login.checking) {
            throw new PtbkError('The sign-in step has changed or is being checked.', { kind: 'conflict' });
        }
        if (!login.options.apiKey || typeof value !== 'string' || !/^[!-~]{1,4096}$/.test(value)) {
            throw new PtbkError('Enter a valid provider API key.', { kind: 'usage' });
        }
        login.checking = true;
        login.terminal.close();
        try {
            const { plugin } = login;
            const context = harnessContext(plugin, this.staging.root, this.draft.engineId, this.env, login.context.signal!, prepareApiHarness(plugin, value));
            const check = await verifyHarness(plugin, context, await plugin.inspect(context), 30_000);
            await this.exclusive(async () => {
                if (this.nativeLogin !== login || login.context.signal?.aborted) throw new PtbkError('The sign-in step has changed.', { kind: 'conflict' });
                if (!check.call && !check.availability) throw new PtbkError('The provider did not accept the key or could not answer the setup check.', { kind: 'setup' });
                // A newly entered key stays private but is not claimed as live-verified while a provider is unavailable.
                await savePreparedApiKey(this.staging.root, plugin, value);
                if (check.availability) recordHarnessAvailability(context, check.availability);
                login.finish(check);
            });
        } finally {
            login.checking = false;
        }
    }

    /** IDs attached by an accepted answer. */
    public attachedIds(): readonly string[] {
        return this.draft.fileIds ?? [];
    }

    /** Whether the store accepts additional uploads. */
    public mayUpload(): boolean {
        return ['intent', 'harnesses', 'prepare', 'title', 'folder', 'review'].includes(this.draft.step);
    }

    /** Files and answer mutations share a queue so an accepted attachment cannot be deleted concurrently. */
    public async upload(blob: Blob, name: string, member: string): Promise<OnboardingFile | undefined> {
        return await this.exclusive(() => this.mayUpload() ? this.uploads.put(blob, name, member) : Promise.resolve(undefined));
    }

    /** The local operator selects files on the engine host. */
    public async uploadLocal(path: string): Promise<OnboardingFile | undefined> {
        return await this.exclusive(() => this.mayUpload() ? this.uploads.putLocal(path) : Promise.resolve(undefined));
    }

    /** Removes a temporary file if it is still independent of any accepted answer. */
    public async deleteUpload(id: string): Promise<'deleted' | 'missing' | 'in-use'> {
        return await this.exclusive(() => this.uploads.delete(id, () => this.attachedIds()));
    }

    /** A restarted worker reissues its picker because the installed tools and the model estimate may have changed. */
    public async refreshHarnessPrompt(): Promise<void> {
        if (['harnesses', 'local-models', 'local-model-ids'].includes(this.draft.step)) {
            await this.next(this.draft.step, { error: this.draft.error, deferred: this.draft.deferred });
        }
    }

    /** Recovers a persisted preparation or publication operation. */
    public resume(): void {
        this.drive();
    }

    /** Records a retry receipt after the registry has accepted a pairing URL. */
    public async notePairing(linkDigest: string): Promise<void> {
        await this.exclusive(() => this.save({ linkDigest }));
    }

    /** The current owner's browser entry, not just enrollment. A receipt for an earlier owner never counts. */
    public ownerSetupProgress(access: AccessStore | undefined): OwnerSetupProgress {
        if (!access?.hasOwner) return 'waiting-for-passkey';
        return access.members().some(member => member.role === 'owner' && member.id === this.draft.browserSetupOwnerId
            && access.passkeys(member.id).length > 0) ? 'ready' : 'waiting-for-browser';
    }

    /** Records the authenticated browser's entry into setup, without changing its prompt or answers. */
    public async noteBrowserSetup(ownerId: string): Promise<void> {
        if (this.draft.browserSetupOwnerId === ownerId) return;
        await this.exclusive(async () => {
            if (this.draft.browserSetupOwnerId !== ownerId && this.draft.step !== 'done') {
                await this.save({ browserSetupOwnerId: ownerId });
            }
        });
    }

    /** Defers presentation without discarding the draft or starting an agenda. */
    public async defer(): Promise<OnboardingState> {
        if (!this.state().canDefer) throw new PtbkError('Finish creating the project before skipping setup. You can close the page and continue later.', { kind: 'conflict' });
        return await this.exclusive(async () => {
            this.nativeLogin?.terminal.close();
            if (this.draft.step !== 'done' && !this.draft.deferred) await this.save({ deferred: true });
            return this.state();
        });
    }

    /** Validates, serializes and durably accepts one reply. */
    public async answer(body: unknown): Promise<OnboardingState> {
        const parsed = onboardingReply.safeParse(body);
        if (!parsed.success) throw new PtbkError('The onboarding reply is invalid.', { kind: 'usage' });
        const reply = parsed.data;
        return await this.exclusive(async () => {
            const prompt = this.state().prompt;
            if (!prompt || reply.promptId !== prompt.id) throw new PtbkError('The onboarding prompt has changed.', { kind: 'conflict' });
            if (reply.action === 'alternative') {
                const alternative = prompt.alternatives?.find(item => item.id === reply.alternativeId && item.href === null);
                if (alternative?.id === SKIP_HARNESS) {
                    await this.skipCurrentHarness();
                    return this.state();
                }
                if (alternative?.id === 'skip-local-models' && this.draft.step === 'local-models') {
                    await this.beginPreparation((this.draft.harnesses ?? []).filter((id) => id !== LOCAL_MODELS));
                    this.drive();
                    return this.state();
                }
                if (alternative?.id === 'refresh-local-models' && this.draft.step === 'local-models') {
                    this.discovery = await discoverHarnessChoices(this.env);
                    await this.next('local-models');
                    return this.state();
                }
                if (alternative?.id === 'api-key' && this.deviceLogin) {
                    this.loginFallback = 'api-key';
                    this.deviceLogin.abort();
                    this.login = undefined;
                    return this.state();
                }
                const key = this.nativeLogin?.options.apiKey;
                if (!alternative || alternative.id !== 'api-key' || !key) throw new PtbkError('Choose an offered action for this prompt.', { kind: 'usage' });
                this.showKeyPrompt(prompt, key);
                return this.state();
            }
            if (reply.action === 'back') {
                if (prompt.kind === 'secret' && this.secretReturn && this.nativeLogin) {
                    const id = randomUUID();
                    this.login = { ...this.secretReturn, id };
                    this.nativeLogin.options = { ...this.nativeLogin.options, promptId: id };
                    this.secretReturn = undefined;
                    return this.state();
                }
                if (!prompt.canGoBack) throw new PtbkError('There is no earlier prompt.', { kind: 'usage' });
                const back = { harnesses: 'intent', 'local-models': 'harnesses', 'local-model-ids': 'local-models', prepare: 'harnesses',
                    title: this.draft.harnesses?.includes(LOCAL_MODELS) ? 'local-models' : 'harnesses', folder: 'title', autonomy: 'folder', review: 'autonomy' } as const;
                const previous = back[this.draft.step as keyof typeof back];
                if (!previous) throw new PtbkError('There is no earlier prompt.', { kind: 'usage' });
                this.cancelPreparation();
                // Back to tool selection must restore incomplete selections as well as the verified routes.
                const restoreSelection = this.draft.step === 'title' && this.draft.selectedHarnesses !== undefined
                    ? { harnesses: this.draft.selectedHarnesses, selectedHarnesses: undefined }
                    : {};
                await this.next(previous, ['title', 'folder', 'autonomy'].includes(previous) ? restoreSelection : { activity: [], ...restoreSelection });
                return this.state();
            }
            if (reply.answer.kind !== prompt.kind) throw new PtbkError('The reply is for a different kind of prompt.', { kind: 'usage' });
            switch (reply.answer.kind) {
                case 'secret': {
                    const value = reply.answer.value;
                    this.secretJob = this.useApiKey(prompt.id, value).catch(async () => {
                        await this.exclusive(async () => {
                            if (this.login?.id === prompt.id && this.nativeLogin && !this.nativeLogin.context.signal?.aborted) {
                                this.login = { ...prompt, id: randomUUID(), error: 'The provider did not accept the key or could not answer its verification request. Check the key and try again.' };
                            }
                        });
                    }).finally(() => { this.secretJob = undefined; });
                    return this.state();
                }
                case 'text': {
                    if (this.draft.step === 'intent') {
                        const ids = [...new Set([...this.attachedIds(), ...reply.answer.fileIds])];
                        if (ids.length > MAX_ONBOARDING_FILES || (await Promise.all(ids.map((id) => this.uploads.get(id)))).some((file) => !file)) {
                            await this.next('intent', { error: 'Use up to 20 uploaded files from this initialization.' });
                        } else {
                            await this.next('harnesses', { intent: reply.answer.text, fileIds: ids, title: undefined, projectLanguage: undefined, folder: undefined });
                        }
                    } else if (this.draft.step === 'local-model-ids') {
                        const models = customOllamaModels(reply.answer.text);
                        if (!models) await this.next('local-model-ids', { error: 'Enter local Ollama model names or tags, separated by commas. Cloud tags and URLs are not accepted.' });
                        else {
                            const options = localModelOptions(this.discovery, this.draft.localModels);
                            const selections = new Map((this.draft.localModels ?? []).map((item) => [localModelChoiceId(item), item]));
                            for (const model of models) {
                                const selection: LocalModelSelection = options.find((item) => item.selection.runtime === 'OLLAMA' && item.selection.model.toLowerCase() === model.toLowerCase())?.selection
                                    ?? { runtime: 'OLLAMA', model, download: true };
                                selections.set(localModelChoiceId(selection), selection);
                            }
                            await this.acceptLocalModels([...selections.values()]);
                        }
                    } else if (this.draft.step === 'title') {
                        const title = label(reply.answer.text).slice(0, 80);
                        const suggested = kebabIdentifier(title)?.slice(0, 40).replace(/-+$/, '') ?? '';
                        if (!title) await this.next('title', { error: 'Enter a project title.' });
                        else await this.next('folder', { title, folder: title === this.draft.title ? this.draft.folder : validOnboardingFolder(suggested) ? suggested : 'my-project' });
                    } else {
                        const folder = reply.answer.text.trim();
                        if (!validOnboardingFolder(folder)) await this.next('folder', { error: 'Use a folder name with lowercase letters, digits and dashes.' });
                        else if (await onboardingTargetExists(onboardingTarget(this.staging, folder).root)) await this.next('folder', { error: 'That folder already exists. Choose a new name.' });
                        else await this.next('autonomy', { folder });
                    }
                    break;
                }
                case 'choice': {
                    const ids = [...new Set(reply.answer.choiceIds)];
                    if (this.draft.step === 'autonomy') {
                        if (ids.length !== 1 || !Object.hasOwn(AUTONOMY_PRESETS, ids[0]!)) await this.next('autonomy', {error:'Choose an autonomy mode.'});
                        else await this.next('review', {autonomy: ids[0] as AutonomyMode});
                        break;
                    }
                    const step = this.draft.step === 'local-models' ? 'local-models' : 'harnesses';
                    if (prompt.kind !== 'choice' || !ids.length || ids.some((id) => !prompt.choices.some((choice) => choice.id === id && !choice.disabled))) {
                        if (step === 'local-models') await this.next(step, { error: 'Choose at least one available local model.' });
                        else await this.next(step, { harnesses: ids.filter(id => prompt.kind === 'choice' && prompt.choices.some(choice => choice.id === id && !choice.disabled)),
                            activity: [], error: 'Choose at least one available harness.' });
                    } else if (step === 'local-models') {
                        const selections = localModelOptions(this.discovery, this.draft.localModels)
                            .filter((item) => ids.includes(localModelChoiceId(item.selection))).map((item) => item.selection);
                        if (ids.includes(CUSTOM_LOCAL_MODELS)) await this.next('local-model-ids', { localModels: selections });
                        else await this.acceptLocalModels(selections);
                    } else {
                        if (ids.includes(LOCAL_MODELS)) await this.next('local-models', { harnesses: ids, activity: [] });
                        else await this.beginPreparation(ids);
                    }
                    break;
                }
                case 'confirm':
                    if (this.nativeLogin) {
                        const login = this.nativeLogin;
                        if (!reply.answer.confirmed) {
                            if (this.recovery?.canSkip) await this.skipCurrentHarness();
                            else {
                                this.cancelPreparation();
                                await this.next('harnesses', { activity: [] });
                            }
                        } else if (!login.checking) {
                            login.checking = true;
                            try {
                                const check = await verifyHarness(login.plugin, login.context, await login.plugin.inspect(login.context), 30_000);
                                if (check.call || check.availability) {
                                    await discardPreparedApiKey(this.staging.root, login.plugin);
                                    if (check.availability) recordHarnessAvailability(login.context, check.availability);
                                    login.finish(check);
                                } else this.login = { ...prompt, error: check.diagnostic };
                            } finally {
                                login.checking = false;
                            }
                        }
                    } else if (this.draft.step === 'publish' || this.draft.step === 'published') {
                        if (reply.answer.confirmed) await this.next(this.draft.step);
                        else await this.save({ deferred: true, promptId: randomUUID() });
                    } else {
                        await this.next(reply.answer.confirmed ? 'create' : 'folder');
                    }
                    break;
                case 'harness-login':
                    if (prompt.kind === 'harness-login' && prompt.method === 'return-code' && reply.answer.returnCode !== null) {
                        if (!this.returnCode || this.returnCode.promptId !== prompt.id || !/^[!-~]{1,512}$/.test(reply.answer.returnCode)) throw new PtbkError('Enter the code shown by the provider, on one line.', { kind: 'usage' });
                        await this.returnCode.submit(reply.answer.returnCode);
                        this.returnCode = undefined;
                        this.login = { ...prompt, id: randomUUID(), status: 'verifying' };
                        return this.state();
                    }
                    if (reply.answer.returnCode !== null) throw new PtbkError('Enter the device code on the provider’s page.', { kind: 'usage' });
                    this.cancelPreparation();
                    await this.next('prepare', { activity: [] });
                    break;
                default:
                    throw new PtbkError('This prompt cannot accept an upload by itself.', { kind: 'usage' });
            }
            this.drive();
            return this.state();
        });
    }

    /** Prevents new preparation work and terminates a native login when the service stops. */
    public async stop(): Promise<void> {
        this.stopped = true;
        if (this.draft.step === 'prepare') this.job?.abort.abort();
        await Promise.allSettled(this.running);
        await this.secretJob;
        await this.tail;
    }

    /** Detaches the cancelled job before another answer starts preparing its own selection. */
    private cancelPreparation(): void {
        this.job?.abort.abort();
        this.job = undefined;
        this.nativeLogin?.terminal.close();
        this.nativeLogin = undefined;
        this.recovery = undefined;
        this.deviceLogin = undefined;
        this.login = undefined;
        this.secretReturn = undefined;
        this.returnCode = undefined;
        this.loginFallback = undefined;
        this.localProgress.clear();
    }

    /** The skip is durable before closing the current sign-in or opening the next one. */
    private async skipCurrentHarness(): Promise<void> {
        const recovery = this.recovery;
        if (!recovery?.canSkip || recovery.abort.signal.aborted) throw new PtbkError('Choose an offered action for this prompt.', { kind: 'usage' });
        const { id, displayName } = recovery.plugin;
        await this.save({
            harnesses: this.draft.harnesses?.filter(selected => selected !== id),
            activity: withActivity(this.draft.activity, { id: id + '-check', label: displayName, status: 'skipped', detail: null }),
        });
        recovery.abort.abort();
        this.login = undefined;
    }

    /** Offered only while a different tool is verified or still has a sign-in step ahead. */
    private skipAlternative(): NonNullable<OnboardingPrompt['alternatives']> {
        return this.recovery?.canSkip ? [{ id: SKIP_HARNESS, label: skipLabel(this.recovery.plugin), description: null, href: null }] : [];
    }

    /** Collects the key through the owner-only secret input shared by all setup clients. */
    private showKeyPrompt(prompt: OnboardingPrompt, key: { label: string; url: string }): void {
        this.secretReturn = prompt;
        this.login = { id: randomUUID(), kind: 'secret', title: key.label, question: 'Enter your provider API key.', label: key.label,
            helpUrl: key.url, placeholder: null, hint: 'The engine tries to verify the key without putting it in the setup draft or history.', error: null, canGoBack: true,
            alternatives: this.skipAlternative() };
    }

    /** Gives the owner the native terminal and any supported explicit key, then checks the chosen account. */
    private async waitForNativeLogin(plugin: HarnessPlugin, context: HarnessContext, method: HarnessLoginMethod, signal: AbortSignal, diagnostic?: string): Promise<Verification | undefined> {
        signal.throwIfAborted();
        const promptId = randomUUID();
        const terminal = new HarnessLoginTerminal(plugin, context, method);
        let finish!: NativeLogin['finish'];
        const completed = new Promise<Verification | undefined>((resolve) => { finish = resolve; });
        const { label: keyLabel, url } = plugin.setupApiKey ?? {};
        const options = { promptId, harness: plugin.displayName, instructions: method.instructions,
            ...(keyLabel && url ? { apiKey: { label: keyLabel, url } } : {}),
            ...(this.recovery?.canSkip ? { skipLabel: skipLabel(plugin) } : {}) };
        const login = { terminal, finish, options, context, plugin, checking: false };
        this.nativeLogin = login;
        this.login = { id: promptId, title: plugin.displayName + ' sign-in', kind: 'confirm', canGoBack: true, error: diagnostic ?? null,
            question: options.apiKey ? 'Connect a provider API key or sign in in the native terminal.' : 'Sign in in the native terminal.',
            confirmLabel: 'Check sign-in', declineLabel: options.skipLabel ?? 'Choose AI tools',
            alternatives: [
                ...(options.apiKey ? [{ id: 'api-key', label: 'Use an API key instead', description: null, href: null }] : []),
                { id: 'native-terminal', label: 'Sign in in a terminal instead', description: null, href: HARNESS_TERMINAL_PATH },
            ],
            hint: null };
        if (this.loginFallback === 'api-key' && options.apiKey) this.showKeyPrompt(this.login, options.apiKey);
        this.loginFallback = undefined;
        const cancel = (): void => finish();
        signal.addEventListener('abort', cancel, { once: true });
        try {
            const call = await completed;
            signal.throwIfAborted();
            return call;
        } finally {
            signal.removeEventListener('abort', cancel);
            terminal.close();
            if (this.nativeLogin === login) {
                this.nativeLogin = undefined;
                this.secretReturn = undefined;
                this.login = undefined;
            }
        }
    }

    /** Presents the running CLI's own challenge and binds any returned code to this prompt and job. */
    private async presentSignIn(plugin: HarnessPlugin, context: HarnessContext, method: HarnessLoginMethod, signal: AbortSignal, diagnostic?: string): Promise<string | undefined> {
        const abort = new AbortController();
        this.deviceLogin = abort;
        try {
            return await presentHarnessChallenge(plugin, context, method, AbortSignal.any([signal, abort.signal]), diagnostic, Boolean(plugin.setupApiKey), (prompt, submit) => {
                this.login = { ...prompt, alternatives: [...(prompt.alternatives ?? []), ...this.skipAlternative()] };
                this.returnCode = submit && { promptId: prompt.id, submit };
            });
        } finally {
            if (this.deviceLogin === abort) {
                this.returnCode = undefined;
                this.deviceLogin = undefined;
                this.login = undefined;
            }
        }
    }

    /** Keeps answers, defaults and busy phases in the same order for every client. */
    private async next(step: OnboardingDraft['step'], patch: Partial<OnboardingDraft> = {}): Promise<void> {
        if (step === 'harnesses' || (['local-models', 'local-model-ids'].includes(step) && (!this.discovery.pickers || this.draft.step === 'prepare'
            || (this.draft.step === 'harnesses' && !this.discovery.pickers.some((picker) => picker.libraryAvailable))))) {
            this.discovery = await discoverHarnessChoices(this.env);
        }
        await this.save({ step, promptId: randomUUID(), deferred: false, error: undefined, ...patch });
    }

    /** Freeze exact, explicitly selected artifacts before any installation, model download or execution. */
    private async beginPreparation(harnesses: readonly string[], localModels?: readonly LocalModelSelection[]): Promise<void> {
        this.preparedLocal = undefined;
        await this.next('prepare', { harnesses, selectedHarnesses: undefined, localModels, localModel: undefined, readyLocalModels: undefined, deferredHarnesses: undefined, activity: [] });
    }

    /** Validate the total known storage for this selection before any model download starts. */
    private async acceptLocalModels(selections: readonly LocalModelSelection[]): Promise<void> {
        const disk = this.discovery.hardware?.freeDiskBytes;
        const estimate = estimatedSelectedDownload(selections);
        const error = !selections.length ? 'Choose at least one local model.'
            : selections.length > MAX_LOCAL_MODEL_SELECTIONS ? 'Select up to ' + MAX_LOCAL_MODEL_SELECTIONS + ' local models now. More can be added later.'
            : disk !== undefined && estimate.bytes * 1.1 > disk
                ? 'The selected downloads need about ' + formatBytes(estimate.bytes) + ' before installation overhead. The engine host has ' + formatBytes(disk) + ' free. Select fewer models.'
                : undefined;
        if (error) await this.next('local-models', { localModels: selections.slice(0, 31), error });
        else await this.beginPreparation(this.draft.harnesses ?? [LOCAL_MODELS], selections);
    }

    /** Saves before exposing the next state to any client. */
    private async save(patch: Partial<OnboardingDraft>): Promise<void> {
        const draft = { ...this.draft, ...patch };
        await saveOnboarding(this.staging, draft);
        this.draft = draft;
    }

    /** Persists measured work outcomes, without credentials, OAuth output or model content. */
    private async noteActivity(signal: AbortSignal, id: string, label: string, status: OnboardingActivity['status'], detail: string | null = null, availability?: HarnessAvailability): Promise<void> {
        await this.exclusive(async () => {
            signal.throwIfAborted();
            await this.save({ activity: withActivity(this.draft.activity, { id, label, status, detail, ...(availability ? { availability } : {}) }) });
        });
    }

    /** A recognized restriction settles setup without claiming the real check answered. */
    private async noteDeferredHarness(signal: AbortSignal, plugin: HarnessPlugin, availability: HarnessAvailability, diagnostic: string): Promise<void> {
        const summary = label('Configured; live verification deferred. ' + diagnostic);
        const info = { ...availability, toolName: plugin.displayName };
        await this.exclusive(async () => {
            signal.throwIfAborted();
            await this.save({
                deferredHarnesses: { ...this.draft.deferredHarnesses, [plugin.id]: { availability: info, summary: label(diagnostic) } },
                activity: withActivity(this.draft.activity, { id: plugin.id + '-check', label: 'Check ' + plugin.displayName, status: 'done', detail: summary, availability: info }),
            });
        });
    }

    /** An accepted reply is never replayed when a second client sends the same prompt ID. */
    private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
        const current = this.tail.then(operation);
        this.tail = current.catch(() => undefined);
        return await current;
    }

    /** Presents only the safe, engine-selected inputs for this phase. */
    private prompt(): OnboardingPrompt | undefined {
        const { promptId: id, step, intent, title, folder, harnesses, error, fileIds } = this.draft;
        const base = { id, hint: null, error: error ?? null, canGoBack: step !== 'intent' };
        const text = { ...base, kind: 'text' as const, required: true, multiline: false, attachments: false, placeholder: null };
        switch (step) {
            case 'intent':
                return {
                    ...text,
                    title: projectSetupCopy.introduction.title,
                    question: projectSetupCopy.introduction.question,
                    placeholder: projectSetupCopy.introduction.placeholder,
                    initial: intent ?? '',
                    required: false,
                    multiline: true,
                    attachments: true,
                    hint: fileIds?.length
                        ? String(fileIds.length) + ' attachments are saved. New uploads are added after them.'
                        : projectSetupCopy.introduction.emptyHint,
                };
            case 'harnesses':
                return { ...base, kind: 'choice', title: 'Harnesses', question: 'Which tools should run this project?', multiple: true,
                    hint: 'Choose hosted tools, local models, or both. Local models run on the engine host without a cloud login.',
                    ...harnessChoices(this.discovery, harnesses) };
            case 'local-models':
                return { ...base, kind: 'choice', title: 'Local models', question: 'Which local models should this project use?', multiple: true,
                    hint: 'Choose up to ' + MAX_LOCAL_MODEL_SELECTIONS + ' models. Continuing authorizes the listed downloads and any missing local runtime or harness needed to test them.',
                    details: this.discovery.hardware ? [{ label: 'Engine host', text: this.discovery.hardware.summary }] : [],
                    alternatives: [
                        ...(!this.discovery.pickers?.some((picker) => picker.libraryAvailable) ? [
                            { id: 'refresh-local-models', label: 'Refresh Ollama suggestions', description: null, href: null },
                        ] : []),
                        ...(harnesses?.some((choice) => choice !== LOCAL_MODELS) ? [
                            { id: 'skip-local-models', label: 'Continue without local models', description: null, href: null },
                        ] : []),
                    ],
                    ...localModelChoices(this.discovery, this.draft.localModels) };
            case 'local-model-ids':
                return { ...text, title: 'Add Ollama models', question: 'Which Ollama model names or tags do you want to test?',
                    hint: 'Separate multiple names with commas. Download sizes for unknown tags will not be available in advance.',
                    initial: '', placeholder: 'qwen3:4b, ministral-3:3b' };
            case 'title':
                return { ...text, title: 'Project name', question: 'What should this project be called?', initial: title ?? 'My project' };
            case 'folder':
                return { ...text, title: 'Project folder', question: 'Choose a new folder name in your Promptbook projects home.', initial: folder ?? 'my-project' };
            case 'autonomy':
                return { ...base, kind: 'choice', title: 'Decision autonomy', question: 'How independently should agents make decisions?', multiple: false,
                    hint: 'High or unknown impact always requires human judgment. You can change autonomy later in Settings.',
                    initial: [this.draft.autonomy ?? 'balanced'],
                    choices: [
                        {id:'cautious',label:'Cautious',description:'Ask more often; require five consistent precedents.',disabled:false},
                        {id:'balanced',label:'Balanced (recommended)',description:'Require three consistent precedents.',disabled:false,featured:true},
                        {id:'autonomous',label:'Autonomous',description:'Learn from two consistent precedents.',disabled:false},
                    ] };
            case 'review': {
                const skipped = this.draft.activity?.filter(item => item.status === 'skipped').map(item => item.label);
                const incomplete = this.draft.selectedHarnesses?.filter(choice => !harnesses?.includes(choice)).map(selectionLabel);
                return { ...base, kind: 'confirm', title: projectSetupCopy.review.title, question: projectSetupCopy.review.body,
                    confirmLabel: projectSetupCopy.review.confirm, declineLabel: projectSetupCopy.review.editFolder,
                    details: [{ label: 'Project', text: title ?? 'My project' }, { label: 'Folder', text: folder ?? 'my-project' },
                        { label: 'AI tools', text: (harnesses ?? []).filter((choice) => choice !== LOCAL_MODELS).map(selectionLabel).concat(
                            (this.draft.readyLocalModels ?? (this.draft.localModel ? [this.draft.localModel] : [])).map((item) => item.model + ' on ' + runtimeVariantLabel(item.runtime)),
                        ).join(', ').slice(0, 2000) || 'None' },
                        ...(incomplete?.length ? [{ label: 'AI tools needing setup', text: incomplete.join(', ') }] : []),
                        ...(skipped?.length ? [{ label: 'Skipped AI tools', text: skipped.join(', ') }] : []),
                        {label:'Decision autonomy', text:this.draft.autonomy ?? 'balanced'},
                        ...(this.draft.walletProblem ? [{ label: 'Wallet', text: this.draft.walletProblem }] : [])] };
            }
            case 'publish':
            case 'published':
                return error ? { ...base, canGoBack: false, kind: 'confirm', title: 'Finish setup', question: 'Retry finishing the project setup?', confirmLabel: 'Retry', declineLabel: 'Later' } : undefined;
            default:
                return undefined;
        }
    }

    /** Resumes the one current job, holding no request open for installations or model calls. */
    private drive(): void {
        const start = this.draft;
        const step = start.step;
        if (this.stopped || this.job || this.draft.error || !['prepare', 'create', 'publish', 'published'].includes(step)) return;
        const abort = new AbortController();
        const done = Promise.resolve().then(async () => {
            if (step === 'prepare') await this.prepare(start, abort.signal);
            else {
                const local = this.preparedLocal ?? (step === 'create' ? await this.restoreLocal(start, abort.signal) : undefined);
                await this.finish(this.draft, (patch) => this.exclusive(() => this.save(patch)), local);
            }
        }).catch(async (error: unknown) => {
            if (abort.signal.aborted) return;
            await this.exclusive(async () => {
                if (abort.signal.aborted || this.job?.abort !== abort) return;
                const current = this.draft.step;
                const problem = label(errorMessage(error)) || 'Onboarding could not continue.';
                if (current === 'prepare') await this.next('harnesses', { error: problem, deferred: this.draft.deferred });
                else if (current === 'create') await this.next('review', { error: problem, deferred: this.draft.deferred });
                else await this.save({ error: problem });
            });
        }).finally(() => {
            this.running.delete(done);
            if (this.job?.abort !== abort) return;
            this.job = undefined;
            this.login = undefined;
            if (this.draft.step === 'prepare' && this.draft.promptId !== start.promptId) this.drive();
        });
        // The caller sees the error via the draft; never leave a rejected background promise unobserved.
        void done.catch(() => undefined);
        this.running.add(done);
        this.job = { abort };
    }

    /** Prepares one accepted model and checks its credential-free route on this host. */
    private async prepareLocal(selection: LocalModelSelection, signal: AbortSignal, onProgress?: (progress: LocalSetupProgress) => void): Promise<LocalSetupResult> {
        // Different endpoints need distinct connections, but every model on one runtime shares the same one.
        const choices = { ...selection, ...(selection.runtime === 'LM_STUDIO' ? { connectionName: 'codex-lm-studio-local' } : {}) };
        const discover = async () => planLocalSetup(await discoverLocalSetup(this.env, [], { signal }), [], choices);
        let plan = await discover();
        const plugin = harnessPlugin(harnessPluginId(plan.harness))!;
        const context = { projectRoot: this.staging.root, env: this.env, signal };
        if (needsHarnessInstallation(await plugin.inspect(context)) && plugin.npmPackage) {
            signal.throwIfAborted();
            const install = await installHarness(plugin, context);
            if (install.outcome !== 'installed') throw new Error('The local connection needs ' + plugin.displayName + ' installed on the engine host.');
            plan = await discover();
        }
        signal.throwIfAborted();
        if (!choices.download && plan.steps.download) throw new Error('The previously downloaded model is missing. Review its updated disk requirement.');
        return await prepareLocalSetup(this.env, plan, { accepted: true, signal, onProgress });
    }

    /** An interrupted publication rechecks one previously ready artifact per runtime without pulling it again. */
    private async restoreLocal(start: OnboardingDraft, signal: AbortSignal): Promise<LocalSetupResult | undefined> {
        const saved = start.readyLocalModels ?? [];
        if (!saved.length) return undefined;
        const results: LocalSetupResult[] = [];
        for (const selection of saved) {
            if (results.some((item) => item.plan.runtime === selection.runtime)) continue;
            const result = await this.prepareLocal({ ...selection, download: false }, signal);
            if (result.status !== 'ready') throw new Error(selection.model + ' is no longer ready on this engine host. Return to local model selection and retry. ' + result.summary);
            results.push(result);
        }
        return combineLocalSetupResults(results);
    }

    /** Checks one tool without starting a sign-in or writing the engine user's credentials. */
    private async checkHarness(plugin: HarnessPlugin, signal: AbortSignal, install: typeof installHarness): Promise<HarnessCheck> {
        const { id, displayName } = plugin;
        const checking = 'Check ' + displayName;
        const installing = 'Install ' + displayName;
        const deferred = this.draft.deferredHarnesses?.[id];
        if (deferred) {
            await this.noteDeferredHarness(signal, plugin, deferred.availability, deferred.summary);
            return { availability: deferred.availability, diagnostic: deferred.summary };
        }
        await this.noteActivity(signal, id + '-check', checking, 'running');
        try {
            const native = harnessContext(plugin, this.staging.root, this.draft.engineId, this.env, signal);
            const api = await readPreparedApiHarness(this.staging.root, plugin);
            const context = api ? harnessContext(plugin, this.staging.root, this.draft.engineId, this.env, signal, api) : native;
            let inspection = await plugin.inspect(context);
            signal.throwIfAborted();
            if (needsHarnessInstallation(inspection) && plugin.npmPackage) {
                const result = await install(plugin, native);
                inspection = await plugin.inspect(context);
                const failed = result.outcome !== 'installed' || !inspection.installed || inspection.problem === 'unstartable';
                await this.noteActivity(signal, id + '-install', installing, failed ? 'failed' : 'done', failed ? 'The CLI installation could not be verified.' : null);
            }
            if (!inspection.installed || inspection.problem === 'unstartable') {
                return { canSignIn: false, diagnostic: label([inspection.summary, inspection.nextAction].filter(Boolean).join(' ')) };
            }
            const checked = await verifyHarness(plugin, context, inspection, 45_000);
            if (checked.availability) {
                recordHarnessAvailability(context, checked.availability);
                await this.noteDeferredHarness(signal, plugin, checked.availability, checked.diagnostic);
                return { availability: checked.availability, diagnostic: checked.diagnostic };
            }
            if (!checked.call) return { canSignIn: true, diagnostic: checked.diagnostic, usedApiKey: Boolean(api), executablePath: inspection.executablePath };
            await this.noteActivity(signal, id + '-check', checking, 'done', windowsHarnessDetail(inspection) ?? null);
            return { call: checked.call };
        } catch {
            signal.throwIfAborted();
            const entry = this.draft.activity?.find(item => item.id === id + '-install');
            if (entry?.status === 'running') await this.noteActivity(signal, entry.id, entry.label, 'failed', 'The installation did not complete. Retry or check the engine host.');
            return { canSignIn: false, diagnostic: 'The tool could not be prepared and verified.' };
        }
    }

    /** Handles one unresolved sign-in. Its signal can end just this tool, including a running native device flow. */
    private async recoverHarness(plugin: HarnessPlugin, checked: Extract<HarnessCheck, { canSignIn: boolean }>, signal: AbortSignal): Promise<Verification | undefined> {
        const native = { ...harnessContext(plugin, this.staging.root, this.draft.engineId, this.env, signal), executablePath: checked.executablePath };
        const methods = await harnessLoginMethods(plugin, native, 'remote');
        signal.throwIfAborted();
        const challenge = methods.find((method) => method.deviceChallenge || method.returnChallenge);
        let diagnostic = checked.diagnostic;
        if (challenge && !checked.usedApiKey) {
            const loginProblem = await this.presentSignIn(plugin, native, challenge, signal, diagnostic);
            signal.throwIfAborted();
            if (!this.loginFallback) {
                const recheck = await verifyHarness(plugin, native, await plugin.inspect(native), 45_000);
                if (recheck.call || recheck.availability) {
                    if (recheck.availability) recordHarnessAvailability(native, recheck.availability);
                    return recheck;
                }
                diagnostic = loginProblem ?? recheck.diagnostic;
            }
        }
        const terminal = methods.find((method) => method.remote && !method.deviceChallenge) ?? methods[0] ?? {
            id: 'native', label: 'Native sign-in', args: [], remote: false, terminal: 'inherit' as const,
            instructions: plugin.loginHint,
        };
        return await this.waitForNativeLogin(plugin, native, terminal, signal, diagnostic);
    }

    /** Runs independent probes concurrently, then presents at most one unresolved sign-in at a time. */
    private async prepare(start: OnboardingDraft, signal: AbortSignal): Promise<void> {
        const selected = start.harnesses ?? [];
        const problems: string[] = [];
        const ready = new Set<string>();
        const calls = new Map<string, PreparatoryCall>();
        // All these packages install into the same global npm prefix. Do not let two writers contend there.
        let installs: Promise<unknown> = Promise.resolve();
        const install: typeof installHarness = (plugin, context) => {
            const next = installs.then(async () => {
                signal.throwIfAborted();
                await this.noteActivity(signal, plugin.id + '-install', 'Install ' + plugin.displayName, 'running');
                return await installHarness(plugin, context);
            });
            installs = next.catch(() => undefined);
            return next;
        };
        const checks = await Promise.allSettled(selected.filter(id => id !== LOCAL_MODELS).map(async id => {
            const plugin = harnessPlugin(id)!;
            return { plugin, result: await this.checkHarness(plugin, signal, install) };
        }));
        signal.throwIfAborted();
        const unresolved: { plugin: HarnessPlugin; result: Extract<HarnessCheck, { canSignIn: boolean }> }[] = [];
        for (const outcome of checks) {
            if (outcome.status === 'rejected') throw outcome.reason;
            const { plugin, result } = outcome.value;
            if ('call' in result) {
                ready.add(plugin.id);
                calls.set(plugin.id, result.call);
            } else if ('availability' in result) ready.add(plugin.id);
            else if (result.canSignIn) unresolved.push({ plugin, result });
            else {
                await this.noteActivity(signal, plugin.id + '-check', 'Check ' + plugin.displayName, 'failed', result.diagnostic);
                problems.push(plugin.displayName + ': ' + result.diagnostic);
            }
        }
        // Local setup may install the same CLI and pull a model. Finish it before offering sign-in, so a ready local
        // model can also let the owner skip the last hosted tool.
        const readyLocalModels: LocalModelSelection[] = [];
        if (selected.includes(LOCAL_MODELS)) {
            const localResults: LocalSetupResult[] = [];
            const selections = start.localModels ?? (start.localModel ? [start.localModel] : []);
            for (const selection of selections) {
                const activityId = localModelChoiceId(selection);
                const activity = ('Prepare ' + selection.model + ' on ' + runtimeVariantLabel(selection.runtime)).slice(0, 256);
                await this.noteActivity(signal, activityId, activity, 'running');
                try {
                    const result = await this.prepareLocal(selection, signal, (progress) => {
                        if (signal.aborted) return;
                        const bytes = progress.completedBytes === undefined ? '' : ' · ' + formatBytes(progress.completedBytes)
                            + (progress.totalBytes === undefined ? '' : ' of ' + formatBytes(progress.totalBytes));
                        this.localProgress.set(activityId, label(progress.message + bytes));
                    });
                    signal.throwIfAborted();
                    if (result.status !== 'ready') throw new Error(result.summary);
                    localResults.push(result);
                    readyLocalModels.push({ ...selection, download: false });
                    ready.add(LOCAL_MODELS);
                    const limits = result.capabilities.filter((item) => item.outcome !== 'supported').map((item) => item.name + ': ' + item.summary);
                    await this.noteActivity(signal, activityId, activity, 'done', label([result.summary, ...limits].join(' ')));
                } catch (error) {
                    signal.throwIfAborted();
                    const reason = label(errorMessage(error));
                    problems.push(selection.model + ': ' + reason);
                    await this.noteActivity(signal, activityId, activity, 'failed', reason);
                } finally {
                    this.localProgress.delete(activityId);
                }
            }
            this.preparedLocal = combineLocalSetupResults(localResults);
        }
        for (const [index, { plugin, result }] of unresolved.entries()) {
            signal.throwIfAborted();
            const recovery = { plugin, abort: new AbortController(), canSkip: ready.size > 0 || index < unresolved.length - 1 };
            this.recovery = recovery;
            let problem = result.diagnostic;
            try {
                const check = await this.recoverHarness(plugin, result, AbortSignal.any([signal, recovery.abort.signal]));
                if (check?.availability) {
                    await this.noteDeferredHarness(signal, plugin, check.availability, check.diagnostic);
                    ready.add(plugin.id);
                    continue;
                }
                if (check?.call) {
                    await this.noteActivity(signal, plugin.id + '-check', 'Check ' + plugin.displayName, 'done', windowsHarnessDetail(check.call.inspection) ?? null);
                    ready.add(plugin.id);
                    calls.set(plugin.id, check.call);
                    continue;
                }
            } catch {
                signal.throwIfAborted();
                if (recovery.abort.signal.aborted) continue;
                problem = 'The sign-in could not be prepared and verified.';
            } finally {
                if (this.recovery === recovery) {
                    this.recovery = undefined;
                    this.loginFallback = undefined;
                }
            }
            await this.noteActivity(signal, plugin.id + '-check', 'Check ' + plugin.displayName, 'failed', problem);
            problems.push(plugin.displayName + ': ' + problem);
        }
        let name: Awaited<ReturnType<typeof proposeProjectName>> | undefined;
        if (!start.title && start.intent?.trim()) {
            for (const id of selected) {
                signal.throwIfAborted();
                const call = id === LOCAL_MODELS && this.preparedLocal?.status === 'ready'
                    ? (await localPreparatoryCall(this.env, this.preparedLocal.plan, this.staging.root, { signal }).catch(() => undefined))?.call
                    : calls.get(id);
                if (call) {
                    try {
                        name = await proposeProjectName(call, start.intent);
                    } catch (error) {
                        if (error instanceof PreparatoryAvailabilityError && id !== LOCAL_MODELS) {
                            const plugin = harnessPlugin(id)!;
                            const api = await readPreparedApiHarness(this.staging.root, plugin);
                            recordHarnessAvailability(harnessContext(plugin, this.staging.root, this.draft.engineId, this.env, signal, api), error.availability);
                            await this.noteDeferredHarness(signal, plugin, error.availability, 'The provider became unavailable during project naming.');
                        }
                    }
                }
                if (name) break;
            }
        }
        const walletProblem = ready.size > 0 && process.platform === 'linux'
            ? await hostUnlock(this.env).problem().catch(() => 'Wallet credential protection could not be checked. Check the Wallet page after setup.')
            : undefined;
        await this.exclusive(async () => {
            if (signal.aborted || this.draft.step !== 'prepare' || this.draft.promptId !== start.promptId) return;
            if (!ready.size) {
                const retry = selected.length === 1 && selected[0] === LOCAL_MODELS ? 'local-models' : 'harnesses';
                await this.next(retry, { error: problems.join(' ').slice(0, 2000) || 'No selected tool passed its check.', deferred: this.draft.deferred });
            } else {
                // The latest selection excludes a tool explicitly skipped during this concurrent preparation job.
                const accepted = this.draft.harnesses ?? selected;
                await this.next('title', {
                    harnesses: accepted.filter(id => ready.has(id)), selectedHarnesses: accepted.filter(id => id !== LOCAL_MODELS || ready.has(id)),
                    localModel: readyLocalModels[0], readyLocalModels,
                    walletProblem: walletProblem && label(walletProblem).slice(0, 400), title: this.draft.title ?? name?.title ?? 'My project',
                    folder: this.draft.folder ?? name?.folder ?? 'my-project', deferred: this.draft.deferred,
                    projectLanguage: this.draft.projectLanguage !== undefined ? this.draft.projectLanguage : name?.projectLanguage,
                });
            }
        });
    }
}
