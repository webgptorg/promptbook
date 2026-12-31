import type { DecisionPolicy } from '../decisions/policy.js';
import { userInfo } from 'node:os';
import type { DecisionMutation } from '../decisions/store.js';
import { summarizeLicenseUsage } from '../app/license-usage.js';
import { createHash } from 'node:crypto';
import { parseActionViewQuery } from '../engine/action-impact.js';
import { PtbkError, errorMessage } from '../common/errors.js';
import type { ComposedSegment } from '../ui/composer.js';
import { secretToken, shortId } from '../common/ids.js';
import { ipcAddress, type IpcServer } from '../common/ipc.js';
import { ENGINE_VERSION } from '../common/version.js';
import { setting, type BrowserOverrides } from '../project/config.js';
import type { Project } from '../project/workspace.js';
import { Agenda, type AgendaMode, type AgendaSummary } from '../engine/agenda.js';
import type { LocalApiView, ServiceSnapshot } from '../engine/snapshot.js';
import { WalletLive } from '../app/web/wallet-live.js';
import { ManualBrowserPolicy } from '../app/web/manual-browser-policy.js';
import { BrowserLive } from '../app/web/browser-live.js';
import { browserHandoffSource } from '../app/web/browser-handoff-source.js';
import { DESKTOP_API_ORIGIN, startDesktopApi } from '../app/web/desktop-api.js';
import { DESKTOP_OWNER } from '../app/web/access.js';
import { ProjectHarnessRecovery } from '../onboarding/recovery.js';
import { ProjectHarnessTools } from '../app/ai-tools.js';
import { onboardingPage } from '../app/web/onboarding-page.js';
import { harnessTerminalPage } from '../app/web/harness-terminal.js';
import { EngineApi, opaqueIdOf } from '../app/api/engine-api.js';
import { CONFORMANCE_BUILD } from '../app/build.js';
import { AppConnection, type AppEngineFigures, type AppWebHandlers } from '../app/connection.js';
import { appDirectory, isTunnelMode } from '../app/settings.js';
import { engineHomePage } from '../app/web/documents.js';
import { UiLoader } from '../app/web/ui-loader.js';
import { ProjectEffects, effectsRequest, snapshotEffects } from '../engine/effects.js';
import { parseUsageRequest } from '../engine/usage.js';
import type { VoiceMediaInput } from '../engine/voice-calls.js';
import { browserTools } from '../browser/agent-tools.js';
import { ComputerControl } from '../computer/session.js';
import { computerCommand, computerTools } from '../computer/agent-tools.js';
import { COMPUTER_OWNER_METHODS, computerAppRequest, computerDocument, type ComputerOwnerMethod } from '../computer/viewer.js';
import { BrowserHandoffs } from '../browser/handoffs.js';
import { BrowserFleet } from '../browser/fleet.js';
import { TabControls, type TabControlWallet, type TabInput } from '../browser/tab-control.js';
import { describeProfileSource } from '../tools/model.js';
import { WALLET_ACTIONS, applyChatAction, applyControlAction, applyLocalModelsAction, applySettings, applyToolAction, applyWalletAction, type BrowserControls } from './actions.js';
import { CONTROL_CONTRACT, startControlServer } from './control.js';
import { registerEngine, summaryOfSnapshot } from './discovery.js';
import { recordRunEnded, registerKnownProject } from './known-projects.js';
import { startHttpServer, type RunningHttpServer } from './http.js';
import { OwnedProcessRecorder } from './owned-processes.js';
import { powerAdapter } from '../power/adapters.js';
import { KeepAwake } from '../power/keep-awake.js';
import { keepAwakeChange } from '../power/preference.js';
import { acquireProjectLock, engineIdentity, removeProcessRecord, writeProcessRecord } from './records.js';

/**
 * Options of a hosted service process.
 *
 * @private service host
 */
export type HostOptions = {
    readonly project: Project;
    readonly mode: AgendaMode;
    readonly env: NodeJS.ProcessEnv;
    /** CLI setting overrides (parsed). */
    readonly cli: Readonly<Record<string, unknown>>;
    /** CLI harness restriction. */
    readonly cliHarnesses?: readonly string[];
    /** Temporary browser overrides of one named browser tool. */
    readonly cliBrowser?: BrowserOverrides;
    /** `--tasks` override (absolute). */
    readonly tasksDirectory?: string;
    /** Restart persistence state. */
    readonly persistent: boolean | null;
    /** Explanation of the persistence state. */
    readonly persistenceNote?: string;
    /** PID of the daemon supervisor. */
    readonly supervisorPid?: number;
    /** Launch correlation nonce. */
    readonly launchNonce?: string;
    /** Private app credential for the embedded dashboard, which binds to an ephemeral loopback port. */
    readonly dashboardAccessKey?: string;
    /** Plain event stream. */
    readonly onEvent?: (text: string, level: 'info' | 'warning' | 'error') => void;
};

/**
 * Hosts one project's agenda with its control channel, local HTTP API/SPA.
 *
 * @private service host
 */
export class ServiceHost {
    public readonly instanceId = shortId(12);
    public readonly agenda: Agenda;
    private readonly token = secretToken(24);
    /** Temporary project-client ownership; an engine restart always starts effects Off. */
    private readonly effects = new ProjectEffects();
    private controlServer?: IpcServer;
    private http?: RunningHttpServer;
    private releaseLock?: () => Promise<void>;
    private unregister?: () => Promise<void>;
    /** This instance is the known project's last run (its end is recorded on shutdown). */
    private knownRun = false;
    private localApi: LocalApiView = { state: 'disabled' };
    /** The project's Promptbook App connection (not in maintenance runs). */
    private appConnection?: AppConnection;
    private recovery?: ProjectHarnessRecovery;
    private aiTools?: ProjectHarnessTools;
    private shuttingDown?: Promise<void>;
    private appApi?: AppWebHandlers['api'];
    private desktopApi?: ReturnType<typeof startDesktopApi>;

    /** The engine UI loader of the App connection (verified UI bundles from the release store). */
    private uiLoader?: UiLoader;
    /** A coalesced App view publication is queued. */
    private appViewQueued = false;
    private readonly browsers: BrowserFleet;
    /** Engine-owned native desktop, independent of any Console window. */
    private readonly computer: ComputerControl;
    /** Agent attribution retained only until its task work segment ends. */
    private readonly computerAgents = new Map<string, Set<string>>();
    /** Tabs the user controls live (reserved for every engine of their profile until handed back). */
    private readonly tabs: TabControls;
    /** Shared browser handoff state for authenticated App, task, chat, and local console. */
    private readonly browserHandoffs: BrowserHandoffs;
    private walletLive?: WalletLive;
    private browserLive?: BrowserLive;
    /** Every execution process this engine starts, so a force stop (also from outside) ends all of them. */
    private readonly owned: OwnedProcessRecorder;
    /** The engine's keep-awake controller and its OS power requests (not in maintenance runs). */
    private keepAwake?: KeepAwake;
    /** A coalesced keep-awake view publication is queued. */
    private keepAwakeQueued = false;

    public constructor(private readonly options: HostOptions) {
        this.owned = new OwnedProcessRecorder(options.project, this.instanceId);
        this.agenda = new Agenda({
            project: options.project,
            mode: options.mode,
            instanceId: this.instanceId,
            env: options.env,
            cli: options.cli,
            cliHarnesses: options.cliHarnesses,
            cliBrowser: options.cliBrowser,
            tasksDirectory: options.tasksDirectory,
            persistent: options.persistent,
            persistenceNote: options.persistenceNote,
            onEvent: options.onEvent,
            // Each task works in its own tabs of the shared browsers, with its own recordings (concurrent tasks too).
            extraTools: (task, context) => {
                const agents = this.computerAgents.get(task.key) ?? new Set<string>();
                agents.add(context.agent);
                this.computerAgents.set(task.key, agents);
                const scope = this.browsers.scope(task.key);
                void scope.useFor(context.trace, context.attempt);
                const work = context.work;
                return [...browserTools(
                    scope,
                    context.chats,
                    context.agent,
                    context.onUserChat,
                    () => this.describeBrowsers(),
                    // A login request for the task's page only: the agent never reads a Wallet record.
                    { login: async (page, request) => {
                        const response = await this.agenda.wallet.login(page, { ...request, task: task.title, agent: context.agent });
                        if (response.status === 'waiting' && page.target) {
                            const step = this.agenda.wallet.view().pending.find(item => item.id === response.action)?.step ?? 0;
                            // Reserve before the task releases its tabs, so a code or redirect challenge survives the wait.
                            await this.tabControl('tab-control-open',{request:response.action, step, browser:page.browser, target:page.target, reserveOnly:true}).catch(() => undefined);
                        }
                        return response;
                    }, accounts: (site) => this.agenda.wallet.accounts(site), createLogin: async (page, request) => await this.agenda.wallet.createLogin(page, request), correctLogin: async (input) => await this.agenda.wallet.correctLogin(input), onWait: context.onWalletWait },
                    work ? {
                        offer: (target, reason, wait) => this.browserHandoffs.offer(work, target, reason, wait),
                        waiting: () => Boolean(this.browserHandoffs.pending(work.runId)),
                    } : undefined,
                ), ...computerTools(this.computer, { agent: context.agent, trace: context.trace })];
            },
            finalizeEvidence: async (task) => await this.browsers.scope(task.key).finishEvidence(),
            afterWork: async (task, runId, outcome) => {
                try {
                    const retained = await this.browserHandoffs.preserve(runId, outcome?.kind === 'awaiting-browser');
                    if (retained) await this.browsers.parkScope(task.key, retained);
                    else await this.browsers.endScope(task.key);
                }
                finally {
                    // A finished/interrupted task cannot retain the host desktop lease, even if browser cleanup fails.
                    await Promise.allSettled([...(this.computerAgents.get(task.key) ?? [])].map((agent) => this.computer.release(agent)));
                    this.computerAgents.delete(task.key);
                }
            },
            // A Wallet credential test signs in through its own scope of the project browser, in a fresh context.
            walletLoginContext: async (origin) => {
                const key = `wallet-test-${shortId()}`;
                try {
                    const login = await (await this.browsers.scope(key).acquire()).isolatedLogin(origin);
                    return {
                        page: login.page,
                        dispose: async () => {
                            await login.dispose();
                            await this.browsers.endScope(key);
                        },
                    };
                } catch (error) {
                    await this.browsers.endScope(key);
                    throw error;
                }
            },
            // The session looking for a Wallet test's one-time code reads with the project browser's sessions; it has no Wallet.
            walletCodeTools: () => {
                const key = `wallet-code-${shortId()}`;
                return { tools: browserTools(this.browsers.scope(key), undefined, 'Fixer', () => undefined, () => this.describeBrowsers()), dispose: async () => await this.browsers.endScope(key) };
            },
            browsers: {
                primary: () => (this.agenda.effectiveSettings ? this.browsers.primary() : undefined),
                all: () => (this.agenda.effectiveSettings ? this.browsers.inspectAll() : []),
                inUse: () => this.browsers.inUse(),
                retained: () => this.browsers.retained(),
            },
            computers: () => {
                const readiness = this.computer?.readiness();
                return new Map(readiness ? this.agenda.effectiveSettings.tools.filter((tool) => tool.type === 'COMPUTER_CONTROL').map((tool) => [tool.name, readiness]) : []);
            },
            tabControls: () => this.tabs?.views() ?? [],
            browserHandoffs: {
                views: () => this.browserHandoffs?.list() ?? [],
                pending: (runId) => this.browserHandoffs.pending(runId),
                wait: (id) => this.browserHandoffs.wait(id),
                parked: (id) => this.browserHandoffs.parked(id),
                retire: (id) => this.browserHandoffs.retire(id),
            },
            keepAwakeHandoff: async () => await this.keepAwake?.handoffProblem(),
        });
        this.browsers = new BrowserFleet(options.project, () => this.agenda.effectiveSettings, options.env, () => this.agenda.notifyChange(), this.instanceId);
        this.tabs = new TabControls({ onChange: () => {
            this.browserHandoffs?.observe();
            this.agenda.notifyChange();
        }, log: (text) => this.agenda.log(text) });
        this.browserHandoffs = new BrowserHandoffs(this.browsers, this.tabs, {
            run: (taskId) => this.agenda.browserRun(taskId),
            interrupt: (work) => this.agenda.interruptForBrowserHandoff(work),
            changed: () => this.agenda.notifyChange(),
            continueRun: () => this.agenda.wakeForBrowserHandoff(),
        });
        this.computer = new ComputerControl(options.project, () => this.agenda.effectiveSettings, options.env, () => this.agenda.notifyChange(), async (owner) => {
            if (owner) return undefined;
            if (this.agenda.serviceState !== 'running') return `The engine is ${this.agenda.serviceState}.`;
            if (this.tabs.views().some((tab) => tab.state === 'opening' || tab.state === 'controlled')) return 'A browser tab is under protected human control.';
            return undefined;
        });
        this.agenda.onChange(() => {
            void this.computer.refresh().catch(() => undefined);
            if (this.effects.state.clients.length) this.effects.observe(snapshotEffects(this.agenda.snapshot()));
        });
    }

    /** Engine-owned per-browser diagnosis and recovery shared by every client. */
    /**
     * The browsers an agent may open, as its tools describe them (enabled ones of the effective settings).
     */
    private describeBrowsers(): Array<{ name: string; description?: string; profile: string; isHeadless: boolean }> {
        return this.agenda.effectiveSettings.tools.flatMap((tool) => (tool.type === 'BROWSER' && tool.isEnabled ? [{ name: tool.name, description: tool.description, profile: describeProfileSource(tool.profile.source, tool.profile.path), isHeadless: tool.isHeadless }] : []));
    }

    private get browserControls(): BrowserControls {
        return {
            recheck: (name) => this.browsers.control('recheck', name),
            retry: (name) => this.browsers.control('retry', name),
            restart: (name) => this.browsers.control('restart', name),
            kill: (name) => this.browsers.control('kill', name),
            testTab: (name) => this.browsers.control('test-tab', name),
        };
    }

    /** A project browser by name (the first enabled one by default). */
    private browserNamed(name: string | undefined): NonNullable<ReturnType<BrowserFleet['instance']>> {
        const chosen = name || this.browsers.enabledNames()[0];
        const browser = chosen ? this.browsers.instance(chosen) : undefined;
        if (!browser) throw new PtbkError(chosen ? `No browser named "${chosen}" is configured.` : 'No browser is enabled for this project.', { kind: 'not-found' });
        return browser;
    }

    /** Authenticated Console operations for an exact live task tab and its shared handoff receipt. */
    private async tabHandoff(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown> {
        const text = (key: string) => typeof params[key] === 'string' && params[key] ? String(params[key]) : undefined;
        const id = text('id') ?? '';
        if (method === 'tab-handoff-list') {
            const filters = { task: text('taskId') ?? text('task'), chat: text('chatId') ?? text('chat') };
            return { handoffs: this.browserHandoffs.list(filters), tabs: params.includeTabs === false ? [] : await this.browserHandoffs.candidates(filters) };
        }
        if (method === 'tab-handoff-take' || method === 'tab-handoff-reopen') {
            const result = method === 'tab-handoff-reopen' ? await this.browserHandoffs.reopen(id) : await this.browserHandoffs.take({
                id: id || undefined, task: text('task'), taskId: text('taskId'), browser: text('browser'),
                tabId: text('tabId'), targetId: text('targetId'), expectedRequestId: text('expectedRequestId'),
            });
            return { handoff: result.handoff, control: result.session.view(), grant: result.grant };
        }
        if (method === 'tab-handoff-return') return { handoff: await this.browserHandoffs.handBack(id) };
        if (method === 'tab-handoff-give-up') return { handoff: await this.browserHandoffs.giveUp(id) };
        throw new PtbkError('Unknown tab handoff operation.', { kind: 'usage' });
    }

    /** Live tab-control operations of the local control channel. */
    private async tabControl(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown> {
        const text = (key: string): string | undefined => (typeof params[key] === 'string' && params[key] ? (params[key] as string) : undefined);
        if (method === 'tab-control-list') return { controls: this.tabs.views() };
        if (method === 'tab-control-tabs') {
            const browser = this.browserNamed(text('browser'));
            return { browser: browser.name, tabs: (await browser.pages()).map((page) => ({ targetId: page.targetId, url: page.url, title: page.title, ...(page.task ? { task: page.task } : {}), reserved: page.reserved })) };
        }
        if (method === 'tab-control-open') {
            const request = text('request');
            const record = text('record');
            let wallet: TabControlWallet | undefined;
            let browserName = text('browser');
            let url = text('url');
            if (request) {
                const context = this.agenda.wallet.manualSignIn(request);
                const requestStep = this.agenda.wallet.view().pending.find(item => item.id === context.request)?.step ?? 0;
                if (params.step !== undefined && requestStep !== params.step) throw new PtbkError('The Wallet request has moved to another step.', {kind:'conflict'});
                browserName = context.browser || browserName;
                url ??= context.origin;
                wallet = {
                    request: context.request,
                    step: requestStep,
                    origin: context.origin,
                    ...(context.account ? { account: context.account } : {}),
                    offer: async (candidate) => this.agenda.wallet.manualOffer(candidate),
                    save: async (candidate, expected) => await this.agenda.wallet.saveFromManualSignIn(candidate, expected),
                    satisfy: async (access) => await this.agenda.wallet.satisfyByManualSignIn(context.request, access, requestStep),
                    settled: () => {
                        const action = this.agenda.wallet.action(context.request);
                        if (!action) return 'The sign-in request no longer exists. You may finish here or leave; the tab stays with you until you return it.';
                        if (action.state === 'pending') return undefined;
                        return `The sign-in request was ${action.state === 'resolved' ? 'completed' : 'rejected'} meanwhile. You may finish here or leave; the tab stays with you until you return it.`;
                    },
                };
            }
            if (record && !request) {
                const saved = this.agenda.wallet.view().records.find(item => item.id === record);
                if (!saved) throw new PtbkError('This saved login is no longer available.', {kind:'not-found'});
                url = saved.origin;
                wallet = {request: '', record, origin:saved.origin, account:this.agenda.wallet.recordUsername(record),
                    offer: async candidate => this.agenda.wallet.manualOffer(candidate),
                    save: async (candidate, expected) => this.agenda.wallet.saveFromManualSignIn(candidate, expected),
                    satisfy: async () => ({resolved:true, reason:'The signed-in session stays in this browser profile.'})};
            }
            const session = await this.tabs.open({ browser: this.browserNamed(browserName), ...(text('target') ? { target: text('target') } : {}), ...(url && !text('target') ? { url } : {}), purpose: wallet ? 'wallet' : 'browse', ...(wallet ? { wallet } : {}) });
            return params.reserveOnly ? {control:session.view()} : { control: session.view(), grant: session.claim() };
        }
        const session = this.tabs.get(String(params.id ?? ''));
        const grant = String(params.grant ?? '');
        const handoff = session.purpose === 'handoff' ? this.browserHandoffs.forControl(session.id) : undefined;
        if (session.purpose === 'handoff') {
            if (!handoff) throw new PtbkError('This browser handoff is not active.', { kind: 'not-found' });
            if (method === 'tab-control-handback' || method === 'tab-control-end') {
                if (method === 'tab-control-handback') await this.browserHandoffs.handBack(handoff.id);
                else await this.browserHandoffs.giveUp(handoff.id);
                return { control: session.view() };
            }
            if (method === 'tab-control-reopen') {
                const opened = await this.browserHandoffs.reopen(handoff.id);
                return { control: opened.session.view(), grant: opened.grant };
            }
        }
        switch (method) {
            case 'tab-control-poll':
                return await session.poll(grant, { version: Number(params.version ?? 0) || 0, frame: Number(params.frame ?? 0) || 0 }, Math.min(20_000, Math.max(0, Number(params.wait ?? 0) || 0)));
            case 'tab-control-attach':
                return { control: await session.viewerAttached(grant) };
            case 'tab-control-detach':
                return { control: session.viewerDetached(grant) };
            case 'tab-control-input':
                await session.input(grant, Array.isArray(params.events) ? (params.events as TabInput[]) : []);
                return { ok: true };
            case 'tab-control-navigate': {
                const action = String(params.action ?? '');
                if (!['go', 'back', 'forward', 'reload'].includes(action)) throw new PtbkError(`Unknown navigation "${action}".`, { kind: 'usage' });
                return { control: await session.navigate(grant, action as 'go', text('url')) };
            }
            case 'tab-control-clipboard': {
                const action = String(params.action ?? '');
                if (!['copy', 'cut', 'paste'].includes(action)) throw new PtbkError(`Unknown clipboard action "${action}".`, { kind: 'usage' });
                return await session.clipboard(grant, action as 'copy', typeof params.text === 'string' ? params.text : undefined);
            }
            case 'tab-control-resize':
                await session.resize(grant, { width: Number(params.width) || 1280, height: Number(params.height) || 800, scale: Number(params.scale) || 1 });
                return { ok: true };
            case 'tab-control-handback':
                return { control: await session.handBack() };
            case 'tab-control-end':
                return { control: await session.endUse() };
            case 'tab-control-offer': {
                const answer = String(params.answer ?? '');
                if (answer !== 'yes' && answer !== 'no') throw new PtbkError('Answer the save offer with yes or no.', { kind: 'usage' });
                return { outcome: await session.answerOffer(String(params.offer ?? ''), answer), control: session.view() };
            }
            case 'tab-control-reopen':
                return { control: session.view(), grant: session.reopen() };
        }
        throw new PtbkError(`Unknown tab control method "${method}".`, { kind: 'usage' });
    }

    /** The same owner-only desktop operations behind local IPC, loopback HTTP and authenticated App access. */
    private async computerOwner(method: ComputerOwnerMethod, params: Readonly<Record<string, unknown>>): Promise<unknown> {
        if (method === 'computer-screenshot') return await this.computer.ownerScreenshot();
        if (method === 'computer-input') return await this.computer.ownerInput(computerCommand(params));
        return await applyControlAction(this.agenda, method, params, this.browserControls, this.computer);
    }

    /** Local HTTP address, when serving. */
    public get httpUrl(): string | undefined {
        return this.http?.url;
    }

    /** Publishes the local API state of local clients to the agenda (technical; never presented as a connection). */
    private publishLocalApi(localApi: LocalApiView): void {
        this.localApi = localApi;
        this.agenda.setLocalApi(this.localApi);
    }

    /** Publishes the App connection view, coalescing bursts of relay and stream changes into one update. */
    private publishAppView(): void {
        if (this.appViewQueued) return;
        this.appViewQueued = true;
        setImmediate(() => {
            this.appViewQueued = false;
            if (this.appConnection) this.agenda.setAppConnection(this.appConnection.view());
        });
    }

    /** What the App heartbeat reports from this engine: agents, App members and the self-update state. */
    private appFigures(): AppEngineFigures {
        const snapshot: ServiceSnapshot = this.agenda.snapshot();
        const update = snapshot.update;
        const state = !update ? 'none' : update.phase === 'installing' || update.phase === 'restarting' ? 'installing' : update.target ? 'pending' : update.latest && update.latest !== update.current ? 'available' : 'none';
        return { agents: snapshot.agents.length, members: 0, update: state, setup: 'done', licenseUsage: summarizeLicenseUsage({ agents: snapshot.agents, tools: snapshot.tools?.items, browsers: snapshot.browsers, controllingUsers: null }) };
    }

    /**
     * Starts the App connection with the engine's own origin (passkey gateway, engine API, engine page). Its failures
     * stay on the App page and never stop the engine, except in an App tunnel engine (`PTBK_MODE=tunnel`), which refuses
     * to start with an unsafe or invalid App state.
     */
    private async startAppConnection(): Promise<void> {
        const env = this.options.env;
        const view = (): ReturnType<AppConnection['view']> | undefined => this.appConnection?.view();
        const directory = appDirectory(this.options.project.runtime.app, env);
        const loader = this.uiLoader!;
        const enginePageSha256 = createHash('sha256').update(engineHomePage.toString()).digest('hex');
        const recovery = new ProjectHarnessRecovery(() => this.agenda.harnessNeedingSignIn(), (target, availability) => this.agenda.harnessSignedIn(target, availability));
        this.recovery = recovery;
        const aiTools = new ProjectHarnessTools(this.agenda.harnessToolsBackend());
        this.aiTools = aiTools;
        const walletLive = this.walletLive = new WalletLive(async (origin, target) => {
            const wallet = this.agenda.wallet.view();
            const item = target.kind === 'record' ? wallet.records.find(record => record.id === target.id) : wallet.pending.find(request => request.id === target.id);
            if (!item) return {kind:'problem',code:'not-found'};
            if (origin !== item.origin) return {kind:'problem',code:'browser-origin-refused'};
            if (target.kind === 'request' && (('step' in item ? item.step : 0) ?? 0) !== target.step) return {kind:'problem',code:'wallet-request-moved'};
            const {control} = await this.tabControl('tab-control-open', {[target.kind]:target.id, ...(target.kind === 'request' ? {step:target.step} : {})}) as {control:{id:string}};
            return {kind:'open',binding:{origin,target,tab:this.tabs.get(control.id)}};
        }, origin => {
            const url = new URL(origin);
            return url.protocol !== 'https:' || origin === DESKTOP_API_ORIGIN || origin === 'https://projects.localhost' ||
                url.hostname === view()?.hostname || url.hostname === 'passwords.google.com' || origin === (view()?.dashboardUrl ? new URL(view()!.dashboardUrl!).origin : undefined);
        }, new Set((env.PTBK_WALLET_IDP_ORIGINS ?? '').split(',').map(value => value.trim()).filter(value => URL.canParse(value) && new URL(value).origin === value && value.startsWith('https://'))), {
            computer: this.computer,
            current: (origin, target) => this.agenda.wallet.manualSignInTargetMatches(origin, target),
        }, {
            tools: () => this.browsers.enabledNames(),
            open: async (name, origin, url) => {
                const policy = new ManualBrowserPolicy(address => {
                    const host = new URL(address).hostname;
                    const app = view();
                    return host === 'passwords.google.com' || host === app?.hostname ||
                        host === (app?.dashboardUrl ? new URL(app.dashboardUrl).hostname : undefined);
                });
                if (url && (!URL.canParse(url) || new URL(url).origin !== origin || new URL(url).username || new URL(url).password)) return {kind:'problem',code:'browser-origin-refused'};
                if (!(await policy.check(origin))) return {kind:'problem', code:'browser-origin-refused'};
                await this.browsers.reconcile();
                if (!this.browsers.enabledNames().includes(name)) return {kind:'problem',code:'not-found'};
                const wallet = this.agenda.wallet;
                const session = await this.tabs.open({ browser: this.browserNamed(name), url: url ?? origin, purpose: 'browse', wallet: {
                    request: '', origin,
                    offer: async candidate => await policy.check(candidate.origin) ? wallet.manualOffer(candidate) : {kind: 'none', account: ''},
                    save: async (candidate, expected) => {
                        if (!(await policy.check(candidate.origin))) throw new PtbkError('The destination is not permitted.', {kind:'usage'});
                        return wallet.saveFromManualSignIn(candidate, expected);
                    },
                    satisfy: async () => ({resolved:true, reason:'The browser profile retains the sign-in.'}),
                } });
                if (session.view().limitations.length) {
                    await session.endUse('The tab cannot be reserved privately.');
                    return {kind:'problem',code:'unavailable'};
                }
                session.claim();
                return {kind:'open', binding:{origin, tab:session, policy}};
            },
            accounts: origin => this.agenda.wallet.manualAccounts(origin),
            fill: (origin, id, callback) => this.agenda.wallet.fillManualAccount(origin, id, callback),
        });
        const allowedBrowserOrigin = (origin: string): boolean => {
            const url = new URL(origin);
            const hostname = url.hostname.replace(/\.+$/, '');
            const app = view();
            return (url.protocol === 'https:' || url.protocol === 'http:') && hostname !== 'projects.localhost' && hostname !== 'desktop.localhost' &&
                hostname !== 'passwords.google.com' && hostname !== app?.hostname && hostname !== (app?.dashboardUrl ? new URL(app.dashboardUrl).hostname : undefined);
        };
        const browserLive = this.browserLive = new BrowserLive(browserHandoffSource(this.browserHandoffs, opaqueIdOf, allowedBrowserOrigin,
            () => this.agenda.notifyChange()), allowedBrowserOrigin, (chatId) => this.agenda.isReportDiscussion(chatId));
        const api = new EngineApi({
            walletLive, browserLive, hasBrowser:()=>Boolean(this.browsers.enabledNames().length),
            recovery, aiTools, agenda: this.agenda,
            projectRoot: this.options.project.root,
            stateDirectory: directory,
            engineId: () => view()?.engineId,
            hostname: () => view()?.hostname,
            dashboardUrl: () => view()?.dashboardUrl,
            security: () => this.appConnection?.securityFacts(),
            ui: () => loader.status(enginePageSha256),
            updates: loader,
            log: (text, level) => this.agenda.log(text, level),
        });
        const appApi: AppWebHandlers['api'] = async (request, actor, access) =>
            (await computerAppRequest(request, actor.role === 'owner', (method, params) => this.computerOwner(method, params))) ?? api.handle(request, actor, access);
        this.appApi = appApi;
        this.appConnection = new AppConnection({
            directory,
            env,
            onChange: () => this.publishAppView(),
            figures: () => this.appFigures(),
            log: (text, level) => this.agenda.log(text, level),
            web: {
                walletLive, browserLive,
                api: appApi,
                pwaProjectName: () => api.projectDisplayName(),
                documents: async (request, actor) => {
                    const desktop = await computerDocument(request);
                    if (desktop) return actor.role === 'owner' ? desktop : new Response('Only the engine owner can access its desktop.', { status: 403, headers: { 'cache-control': 'no-store' } });
                    return (await harnessTerminalPage(request, actor, recovery)) ?? (await loader.serve(request)) ??
                        (actor.role === 'owner' && recovery.state().status !== 'completed' ? await onboardingPage(request) : undefined) ?? engineHomePage(request, actor, { name: this.agenda.snapshot().project.name || 'Promptbook engine', engineId: view()?.engineId, ui: loader.availability() });
                },
                ...(CONFORMANCE_BUILD ? { certificateSource: 'dev-ca' as const } : {}),
            },
        });
        try {
            // The installed UI is loaded before the web origin opens, so a restart never serves the fallback page.
            await loader.load();
            await this.appConnection.start();
            await loader.start();
        } catch (error) {
            if (isTunnelMode(env)) throw error;
            this.agenda.log(`The App connection did not start: ${errorMessage(error)}`, 'warning');
        }
        // At once (not coalesced), so the first client that finds this engine already sees its App connection.
        this.agenda.setAppConnection(this.appConnection.view());
    }

    /** Publishes the keep-awake view, coalescing bursts of power and lifecycle changes into one update. */
    private publishKeepAwake(): void {
        if (this.keepAwakeQueued) return;
        this.keepAwakeQueued = true;
        setImmediate(() => {
            this.keepAwakeQueued = false;
            if (this.keepAwake) this.agenda.setKeepAwake(this.keepAwake.view());
        });
    }

    /**
     * Restores the host-local keep-awake preference and starts evaluating it against the restored lifecycle (an engine
     * that starts paused acquires nothing). It follows every agenda change; no client opening or closing affects it.
     */
    private async startKeepAwake(): Promise<void> {
        const agenda = this.agenda;
        const keepAwake = new KeepAwake({
            project: this.options.project,
            instanceId: this.instanceId,
            env: this.options.env,
            adapter: powerAdapter(this.options.env),
            facts: () => ({ state: agenda.serviceState, forced: agenda.forceStopped, restarting: agenda.restarting, working: agenda.workActive, lastResultAt: agenda.lastResultAt }),
            onChange: () => this.publishKeepAwake(),
            log: (text, level) => agenda.log(text, level),
        });
        this.keepAwake = keepAwake;
        await keepAwake.start();
        agenda.onChange(() => keepAwake.observe());
        agenda.setKeepAwake(keepAwake.view());
    }

    /** The keep-awake controller, or why this run has none. */
    private keepAwakeControl(): KeepAwake {
        if (!this.keepAwake) throw new PtbkError('This engine run has no keep-awake control (maintenance mode).', { kind: 'unsupported' });
        return this.keepAwake;
    }

    /** Acquires ownership and starts the agenda's local supporting services. */
    public async start(): Promise<void> {
        const { project } = this.options;
        // Policy errors must stop startup before initialization can contact any service or open a listener.
        if (this.options.mode !== 'maintenance') this.uiLoader = await UiLoader.create({
            directory: appDirectory(project.runtime.app, this.options.env), env: this.options.env,
            log: (text, level) => this.agenda.log(text, level),
        });
        this.releaseLock = await acquireProjectLock(project, this.instanceId, this.options.mode);
        this.owned.start();
        try {
            await this.agenda.initialize();
            this.controlServer = await startControlServer(ipcAddress(`control:${project.root}:${this.instanceId}`), this.token, (method, params) => this.handleControl(method, params));
            const settings = this.agenda.effectiveSettings;
            const serverEnabled = setting<boolean>(settings, 'server.isEnabled');
            if (serverEnabled) {
                this.publishLocalApi({ state: 'starting' });
                try {
                    this.http = await startHttpServer({
                        agenda: this.agenda,
                        control: (action, params) => applyControlAction(this.agenda, action, params, this.browserControls, this.computer),
                        computer: (method, params) => this.computerOwner(method, params),
                        appPairing: (action, params) => this.handleControl(action, params),
                        keepAwake: { view: () => this.keepAwake?.view(), set: async (params) => await this.keepAwakeControl().set(keepAwakeChange(params)) },
                        token: this.token,
                        port: this.options.dashboardAccessKey ? 0 : setting<number | undefined>(settings, 'server.port'),
                        dashboardAccessKey: this.options.dashboardAccessKey,
                    });
                    this.publishLocalApi({ state: 'ready', url: this.http.url, port: this.http.port });
                } catch (error) {
                    this.publishLocalApi({ state: 'failed', error: errorMessage(error) });
                    throw error;
                }
            }
            // The App connection links this project engine to the Promptbook App; maintenance runs stay offline. It reads
            // local files only (tunnels and heartbeats continue in the background), so it never delays the start.
            if (this.options.mode !== 'maintenance') await this.startAppConnection();
            await this.writeRecord();
            if (this.options.mode !== 'maintenance') await this.startKeepAwake();
            // Enabled browsers start (or join their profile's shared process) with the engine, not at their first task,
            // and again when a browser record changes (a changed profile reconnects to it, releasing or retiring the old
            // connection); a failure is that browser's resource wait, never the engine's.
            // Lazily started browsers are still reconciled with every observed change (a removed tool's connection is
            // retired or released at once, so re-adding the name cannot revive it).
            const lazy = this.options.env.PTBK_BROWSER_START === 'lazy';
            let observed = '';
            const startBrowsers = (): void => {
                const records = this.agenda.effectiveSettings ? JSON.stringify(this.agenda.effectiveSettings.tools.filter((tool) => tool.type === 'BROWSER')) : '';
                if (records === observed) return;
                observed = records;
                void (lazy ? this.browsers.reconcile() : this.browsers.startEnabled()).catch(() => undefined);
            };
            startBrowsers();
            this.agenda.onChange(startBrowsers);
            if (!lazy) {
                // Diagnostics follow other engines joining or leaving the shared browsers.
                this.browsers.watch();
            }
            // Host-wide discovery (independent of HTTP and of any open dashboard); not a project lock.
            this.unregister = await registerEngine(
                {
                    version: 1,
                    instanceId: this.instanceId,
                    pid: process.pid,
                    supervisorPid: this.options.supervisorPid,
                    mode: this.options.mode,
                    projectRoot: project.root,
                    projectName: project.name,
                    ...engineIdentity(),
                    controlAddress: this.controlServer.address,
                    startedAt: new Date().toISOString(),
                },
                this.options.env,
            ).catch((error: unknown) => {
                this.agenda.log(`This engine could not register for \`ptbk console --global\`: ${errorMessage(error)}`, 'warning');
                return undefined;
            });
            // The durable known-project entry outlives this instance (stopped projects stay listed globally).
            if (this.options.mode !== 'maintenance') {
                await registerKnownProject(
                    project,
                    { nodePath: process.execPath, lastRun: { instanceId: this.instanceId, pid: process.pid, mode: this.options.mode, ...engineIdentity(), startedAt: new Date().toISOString() } },
                    this.options.env,
                ).then(
                    () => (this.knownRun = true),
                    (error: unknown) => this.agenda.log(`This project could not be registered as known for \`ptbk console --global\`: ${errorMessage(error)}`, 'warning'),
                );
            }
        } catch (error) {
            await this.shutdown();
            throw error;
        }
    }

    /** Writes the process record after the control endpoint exists. */
    private async writeRecord(): Promise<void> {
        await writeProcessRecord(this.options.project, {
            version: 1,
            instanceId: this.instanceId,
            mode: this.options.mode,
            pid: process.pid,
            supervisorPid: this.options.supervisorPid,
            controlAddress: this.controlServer!.address,
            token: this.token,
            projectRoot: this.options.project.root,
            ...engineIdentity(),
            startedAt: new Date().toISOString(),
            http: this.http ? { port: this.http.port, url: this.http.url } : undefined,
            persistent: this.options.persistent,
            launchNonce: this.options.launchNonce,
        });
    }

    /** Runs the agenda until it stops/finishes. */
    public async runAgenda(): Promise<AgendaSummary> {
        return await this.agenda.run();
    }

    /** Concurrent shutdown requests join the same cleanup and release this instance's project lock once. */
    public shutdown(): Promise<void> {
        return this.shuttingDown ??= this.closeResources();
    }

    /** The agenda has settled. Reserve the end of the shared 15-second budget for this instance's records and lock. */
    private async closeResources(): Promise<void> {
        const deadline = performance.now() + 15_000;
        const bounded = async (step: () => Promise<unknown> | unknown, until = deadline - 3_000): Promise<void> => {
            const work = Promise.resolve().then(step).catch(() => undefined);
            const remaining = Math.min(10_000, until - performance.now());
            if (remaining <= 0) return;
            let timer: NodeJS.Timeout | undefined;
            try {
                // A pending promise alone cannot keep Node alive to attempt the remaining ownership cleanup.
                const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, remaining); });
                await Promise.race([work, timeout]);
            } finally {
                clearTimeout(timer);
            }
        };
        this.recovery?.stop();
        await bounded(() => this.aiTools?.stop());
        const forced = this.agenda.forceStopped;
        // Keep awake ends first: a restart carries held protection to its replacement, every other end releases it.
        const keepAwake = this.keepAwake;
        if (keepAwake) await bounded(async () => (this.agenda.shutdownReason === 'restart' && !forced ? await keepAwake.handOff() : await keepAwake.stop()));
        await bounded(() => this.computer.close());
        // A tab the user controls is closed rather than left to another engine's automation.
        await bounded(() => this.walletLive?.close());
        await bounded(() => this.browserLive?.close());
        await bounded(() => this.tabs.closeAll('The engine stopped, so the tab you controlled was closed (nothing was handed back to the agent).'));
        // Recording evidence is finalized even on force stop (bounded); this engine leaves its shared browsers (a
        // browser other engines still use stays, the last disconnection closes it).
        await bounded(() => this.browsers.close());
        if (forced) await bounded(() => this.owned.terminateRemaining(1000));
        await bounded(async () => (await this.desktopApi)?.close());
        await bounded(() => this.uiLoader?.stop());
        await bounded(() => this.appConnection?.stop());
        await bounded(() => this.http?.close());
        this.http = undefined;
        await bounded(() => this.controlServer?.close());
        this.controlServer = undefined;
        await bounded(() => this.unregister?.());
        this.unregister = undefined;
        if (this.knownRun) {
            const reason = this.agenda.shutdownReason;
            await bounded(() => recordRunEnded(this.options.project, this.instanceId, reason === 'force' ? 'force-stopped' : reason === 'stop' ? 'stopped' : reason === 'restart' ? 'restarted' : 'ended', this.options.env), deadline - 2_000);
            this.knownRun = false;
        }
        await bounded(() => removeProcessRecord(this.options.project, this.instanceId), deadline - 1_000);
        this.owned.stop();
        await bounded(() => this.releaseLock?.(), deadline);
        this.releaseLock = undefined;
    }

    /** In-process control (the owning terminal uses the same methods as the IPC channel). */
    public async control<T>(method: string, params: Readonly<Record<string, unknown>> = {}): Promise<T> {
        return (await this.handleControl(method, params)) as T;
    }

    /** Handles authenticated local control requests. */
    private async handleControl(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown> {
        const agenda = this.agenda;
        if (method === 'computer-indicator') return await this.computer.indicatorStatus();
        if (COMPUTER_OWNER_METHODS.has(method)) return await this.computerOwner(method as ComputerOwnerMethod, params);
        // The authenticated local channel is the owner's terminal: it may show the 12 words for recovery during setup.
        if (WALLET_ACTIONS.has(method)) return await applyWalletAction(agenda, method, params, { ownerSurface: true, trustedFiles: true });
        switch (method) {
            case 'desktop-app-connect': {
                const api = this.appApi;
                const connection = this.appConnection;
                if (!api || !connection) throw new Error('This project has no desktop App API in this run.');
                this.desktopApi ??= startDesktopApi(async (request) => api(request, DESKTOP_OWNER, await connection.projectAccess()), {
                    upgrade: (id, request, socket, authenticate) => {
                        const live = this.browserLive?.owns(id) ? this.browserLive : this.walletLive;
                        if (live) live.upgrade(id, request, socket, authenticate);
                        else socket.destroy();
                    },
                }).catch((error: unknown) => {
                    this.desktopApi = undefined;
                    throw error;
                });
                return (await this.desktopApi).endpoint;
            }
            case 'project-effects': {
                const snapshot = agenda.snapshot();
                const events = snapshotEffects(snapshot);
                return { ...this.effects.exchange(effectsRequest(params), events), active: events.map((event) => event.key), status: { project: snapshot.project.name, state: snapshot.service.state, attention: Object.keys(snapshot.attention ?? {}).length > 0, agent: snapshot.current?.agent } };
            }
            case 'identify':
                return { instanceId: this.instanceId, projectRoot: this.options.project.root, pid: process.pid, mode: this.options.mode, version: ENGINE_VERSION, contract: CONTROL_CONTRACT, state: agenda.serviceState };
            case 'snapshot':
                return agenda.snapshot();
            case 'app-status':
                return this.appConnection?.view() ?? agenda.snapshot().app;
            case 'app-members': {
                if (!this.appConnection) throw new PtbkError('This engine run has no App member store.', { kind: 'unsupported' });
                const access = await this.appConnection.projectAccess();
                return access.members()
                    .map(({ id, displayName, role }) => ({ id, displayName, role }))
                    .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id));
            }
            case 'app-rename-member': {
                if (!this.appConnection) throw new PtbkError('This engine run has no App member store.', { kind: 'unsupported' });
                if (typeof params.memberId !== 'string' || typeof params.displayName !== 'string') {
                    throw new PtbkError('Provide a member ID and a display name.', { kind: 'usage' });
                }
                const access = await this.appConnection.projectAccess();
                const member = await access.renameMemberFromConsole(params.memberId, params.displayName);
                if (!member) throw new PtbkError('No active member has that ID. Run `ptbk members` to list members.', { kind: 'not-found' });
                const { id, displayName, role } = member;
                return { id, displayName, role };
            }
            case 'app-unpair': {
                if (!this.appConnection) throw new PtbkError('This engine run has no App connection.', { kind: 'unsupported' });
                const app = await this.appConnection.unpair();
                this.agenda.setAppConnection(app);
                return { applied: true, outcome: 'Pairing removed from this engine.', app };
            }
            case 'app-link':
            case 'app-pair': {
                if (!this.appConnection) throw new PtbkError('This engine run has no App connection.', { kind: 'unsupported' });
                if (typeof params.link !== 'string') throw new PtbkError('Provide a pairing URL.', { kind: 'usage' });
                const result = await this.appConnection.pair(params.link);
                if (method === 'app-pair') return result;
                if (result.outcome === 'refused') return { applied: false, outcome: result.message };
                return { applied: result.outcome === 'linked', outcome: result.outcome === 'linked' ? 'Paired with Promptbook App.' : 'Already paired. Unpair before using another link.' };
            }
            case 'app-setup-link':
                if (!this.appConnection) throw new PtbkError('This engine run has no App connection (maintenance mode).', { kind: 'unsupported' });
                return await this.appConnection.setupLink();
            case 'app-reset-owner':
                if (!this.appConnection) throw new PtbkError('This engine run has no App connection (maintenance mode).', { kind: 'unsupported' });
                return await this.appConnection.resetOwner();
            case 'app-conformance-session': {
                if (!CONFORMANCE_BUILD || !this.appConnection) throw new PtbkError('Conformance sessions exist only in the conformance build.', { kind: 'unsupported' });
                const permissions = Array.isArray(params.permissions) ? params.permissions.map(String) : [];
                return await this.appConnection.conformanceSession(params.subject === 'owner' ? { kind: 'owner' } : { kind: 'member', permissions });
            }
            case 'app-reload': {
                // `ptbk connect` and `ptbk disconnect` changed the stored link: reconnect from it.
                if (!this.appConnection) throw new PtbkError('This engine run has no App connection (maintenance mode).', { kind: 'unsupported' });
                const view = await this.appConnection.reload();
                this.agenda.setAppConnection(view);
                return view;
            }
            case 'summary':
                return summaryOfSnapshot(agenda.snapshot());
            case 'watch': {
                const since = Number(params.since ?? -1);
                await agenda.waitForChange(since, Math.min(Number(params.timeoutMs ?? 20_000), 25_000));
                return agenda.snapshot();
            }
            case 'pause':
            case 'resume':
            case 'skip-wait':
            case 'stop':
            case 'force-stop':
            case 'restart':
            case 'stop-now':
            case 'cancel-stop':
            case 'browser-recheck':
            case 'browser-retry':
            case 'browser-restart':
            case 'browser-kill':
            case 'browser-test-tab':
            case 'sync-now':
            case 'health-recheck':
            case 'health-override':
            case 'health-clean-cache':
            case 'health-swap':
            case 'session-entry':
            case 'session-acquire':
            case 'session-renew':
            case 'session-release':
            case 'task-status':
            case 'task-change':
            case 'task-notify':
                return await applyControlAction(agenda, method, params, this.browserControls, this.computer);
            // Only the authenticated host channel handles these commands. Never echo a schema error containing input.
            case 'integration-list':
                return agenda.integrations.view();
            case 'integration-manage': {
                const { ManageProjectIntegrationsBody } = await import('../vendor/project-integrations.js');
                let operation;
                try {
                    operation = ManageProjectIntegrationsBody.parse(params);
                } catch {
                    throw new PtbkError('Invalid integration input.', { kind: 'usage' });
                }
                return await agenda.integrations.manage(operation);
            }
            case 'tool-operation':
                return await applyToolAction(agenda, params, typeof params.via === 'string' ? params.via : 'cli', () => this.computer.stop());
            case 'tool-recheck':
                return await agenda.recheckTools();
            case 'local-models':
                return await applyLocalModelsAction(agenda, params, typeof params.via === 'string' ? params.via : 'cli');
            case 'decision-policy-get': return agenda.getDecisionPolicy();
            case 'decision-policy-set': return await agenda.setDecisionPolicy(params as DecisionPolicy);
            case 'decisions-list': return await agenda.decisions.list();
            case 'decisions-mutate': {
                const name = userInfo().username;
                return await agenda.mutateDecision(params as DecisionMutation, { id: 'os:' + name, name, via: 'cli' });
            }
            case 'chat-list':
            case 'chat-agents':
            case 'chat-get':
            case 'chat-read':
            case 'chat-seen':
            case 'chat-create':
            case 'chat-open':
            case 'chat-send':
                // The authenticated local control channel of the engine host may attach local files.
                return await applyChatAction(agenda, method, params, typeof params.via === 'string' ? params.via : 'cli', { trusted: true });
            // Realtime voice is controlled from a local terminal or the local desktop app through this control channel
            // only: the project HTTP API never starts calls or receives a media grant.
            case 'voice-availability':
                return await agenda.voiceAvailability(String(params.name ?? ''));
            case 'voice-start':
                return await agenda.voiceStart(String(params.name ?? ''), typeof params.client === 'string' ? params.client : undefined);
            case 'voice-media':
                return agenda.voiceMedia(String(params.name ?? ''), String(params.grant ?? ''), {
                    attach: params.attach === true,
                    ...(params.detach === true || typeof params.detach === 'string' ? { detach: params.detach as true | string } : {}),
                    items: Array.isArray(params.items) ? (params.items as VoiceMediaInput['items']) : [],
                });
            case 'voice-media-events':
                return await agenda.voiceMediaEvents(String(params.name ?? ''), String(params.grant ?? ''), Number(params.after ?? 0) || 0, Number(params.wait ?? 0) || 0);
            case 'voice-control': {
                const action = String(params.action ?? '');
                if (!['end', 'mute-mic', 'unmute-mic', 'mute-output', 'unmute-output'].includes(action)) throw new PtbkError(`Unknown voice action "${action}".`, { kind: 'usage' });
                return await agenda.voiceControl(String(params.name ?? ''), action as 'end');
            }
            case 'tab-handoff-list':
            case 'tab-handoff-take':
            case 'tab-handoff-reopen':
            case 'tab-handoff-return':
            case 'tab-handoff-give-up':
                return await this.tabHandoff(method, params);
            // Live tab control: the viewer's frames and inputs need its grant (only the presenting client has it); the
            // lifecycle choices are the owner's from any local client of this engine.
            case 'tab-control-tabs':
            case 'tab-control-open':
            case 'tab-control-list':
            case 'tab-control-poll':
            case 'tab-control-attach':
            case 'tab-control-detach':
            case 'tab-control-input':
            case 'tab-control-navigate':
            case 'tab-control-clipboard':
            case 'tab-control-resize':
            case 'tab-control-handback':
            case 'tab-control-end':
            case 'tab-control-offer':
            case 'tab-control-reopen':
                return await this.tabControl(method, params);
            case 'voice-heartbeat':
                return agenda.voiceHeartbeat(String(params.name ?? '')) ?? null;
            case 'task-inventory':
                return await agenda.taskInventory();
            case 'book-source':
                return await agenda.bookSource({ resolved: params.resolved === true, draft: typeof params.draft === 'string' ? params.draft : undefined, reference: typeof params.reference === 'string' ? params.reference : undefined, path: typeof params.path === 'string' ? params.path : undefined });
            case 'book-save':
                // Attachments by local path are accepted on this trusted local channel only (as for chats).
                return await agenda.bookSave({ path: String(params.path), text: String(params.text ?? ''), revision: String(params.revision ?? ''), segments: Array.isArray(params.segments) ? (params.segments as ComposedSegment[]) : undefined });
            case 'report-read':
                return agenda.reportSnapshot();
            case 'report-refresh':
                return await agenda.requestReport();
            case 'report-discuss':
                return await agenda.discussReport({ at: typeof params.at === 'string' ? params.at : undefined });
            case 'harness-usage':
                return await agenda.harnessUsage(String(params.name ?? ''), params.refresh === true);
            case 'usage-summary':
                return await agenda.usageSummary(parseUsageRequest((name) => params[name]));
            case 'history-list':
                return await agenda.history({ limit: typeof params.limit === 'number' ? params.limit : undefined, skip: typeof params.skip === 'number' ? params.skip : undefined });
            case 'history-commit':
                return await agenda.historyCommit(String(params.sha ?? ''));
            case 'files-list':
                return await agenda.files(String(params.path ?? ''));
            case 'file-read':
                return await agenda.file(String(params.path ?? ''));
            case 'actions-list':
                return await agenda.actions.refresh();
            case 'action-read':
                return await agenda.actions.read(String(params.path ?? ''));
            case 'action-view':
                return await agenda.actions.activity(parseActionViewQuery((name) => params[name]));
            case 'settings':
                return await applySettings(agenda, params);
            case 'keep-awake':
                return this.keepAwakeControl().view();
            case 'keep-awake-set':
                return await this.keepAwakeControl().set(keepAwakeChange(params));
            case 'update-view':
                return agenda.engineUpdate;
            case 'update-check':
                return await agenda.checkEngineUpdate();
            case 'update-install': {
                const { version } = params;
                if (version === undefined) return await agenda.requestEngineUpdate();
                if (typeof version !== 'string' || !version) throw new PtbkError('update-install needs an offered engine version.', { kind: 'usage' });
                const applied = await agenda.requestPrioritizedEngineUpdate(version);
                return { applied, version, outcome: applied ? 'Update queued for safe installation.' : 'This version is no longer available for manual installation.' };
            }
            case 'update-prioritize': {
                const { version } = params;
                if (typeof version !== 'string' || !version) throw new PtbkError('update-prioritize needs a pending engine version.', { kind: 'usage' });
                const applied = await agenda.prioritizeEngineUpdate(version);
                return { applied, version, outcome: applied ? `Prioritized the update to ptbk ${version}. It will run at the next safe opportunity.` : 'This update can no longer be prioritized.' };
            }
            case 'update-policy':
                if (typeof params.isAutoUpdateEnabled !== 'boolean') throw new PtbkError('update-policy needs a boolean isAutoUpdateEnabled.', { kind: 'usage' });
                await agenda.setAutoUpdate(params.isAutoUpdateEnabled);
                return agenda.engineUpdate;
            case 'update-window':
                return agenda.updateWindow;
            case 'update-restart':
                // Another engine replaced the shared installation this engine runs from.
                return agenda.requestUpdateRestart();
            case 'add-task':
                return await agenda.addTaskFile(
                    String(params.path),
                    String(params.content),
                    String(params.summary),
                    typeof params.commit === 'boolean' ? params.commit : undefined,
                    Array.isArray(params.taskNames) ? params.taskNames.map(String) : [],
                );
            case 'recover':
                return { message: await agenda.recover(String(params.taskRef), params.action as 'resume' | 'retry' | 'acknowledge') };
            default:
                throw new PtbkError(`Unknown control method ${method}.`, { kind: 'usage' });
        }
    }
}
