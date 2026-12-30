import { AUTONOMY_PRESETS, type AutonomyMode } from '../../decisions/policy.js';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { EXIT, PtbkError, errorMessage, usageError } from '../../common/errors.js';
import { ensureDirectory, isDirectory, pathExists, toProjectRelative, writeFileAtomic } from '../../common/fs.js';
import { slugify } from '../../common/ids.js';
import { appSummaryLine } from '../../ui/app-connection.js';
import { ENGINE_VERSION } from '../../common/version.js';
import { userChromeProfile } from '../../browser/browser.js';
import { BookIndex } from '../../project/books.js';
import { generatedName } from '../../tasks/identity.js';
import { validateCheckCommand } from '../../project/checks.js';
import { CHECK_PLACEHOLDER, SETTING_SPEC_BY_KEY, canonicalizeConfig, configText, enabledHarnesses, getPath, interpretConfig, isCheckPlaceholder, loadSettings, profileFromSpelling, readProjectConfigFile, serializeSettingValue, setPath, setting } from '../../project/config.js';
import { maintainProjectConfiguration } from '../../project/configuration.js';
import { MIGRATED_BROWSER_NAME, planConfigurationMigration } from '../../project/migrations.js';
import { requireEngineUpdate } from '../compatibility.js';
import { existingOrigin, githubLogin, publishProject, type PublicationChoice, type PublicationOutcome } from '../../project/publication.js';
import { instanceEnvironment, nativeSetupTool } from '../../engine/harnesses.js';
import { pluginDefaultRow } from '../../engine/routing.js';
import { formatModelRow } from '../../book/model.js';
import { redactUrl } from '../../engine/sync.js';
import { CUSTOM_LOCAL_MODELS, discoverHarnessChoices, harnessChoices, localModelChoices, localModelOptions, LOCAL_MODELS, selectionLabel, type HarnessDiscovery } from '../../onboarding/harness-choices.js';
import type { PreparedApiHarness } from '../../onboarding/credentials.js';
import { editDotEnv } from '../../tools/environment.js';
import { applyToolOperationsToConfig, type ToolDraft, type ToolOperation } from '../../tools/operations.js';
import { inspectBrowserTool } from '../../tools/readiness.js';
import { describeProfileSource, harnessPluginId, harnessVariantOf, INFERENCE_RUNTIME_VARIANTS, toolRuntime, type BrowserToolRecord, type HarnessToolRecord, type InferenceRuntimeVariant, type ToolRecord } from '../../tools/model.js';
import { INITIAL_ASSETS, INITIAL_SPECIFICATION, bootstrapTask, sampleReadme } from '../../project/defaults.js';
import { inferProjectLanguage, projectLanguageOf, type ProjectLanguage } from '../../project/language.js';
import { clearSetupDraft, readSetupDraft, saveSetupDraft } from '../../project/draft.js';
import { prefixedSubject, commitPaths, inspectGit } from '../../project/git.js';
import { ensureManifest, inspectLocalInstallation, installLocally, verifyGlobalAvailability } from '../../project/install.js';
import { assessReadiness } from '../../project/readiness.js';
import { checkForEngineUpdate, updateEngine, type UpdateCheck } from '../../project/self-update.js';
import {
    ensureDefaultRoles,
    ensureGitRepository,
    ensureProjectInstructions,
    ensureRuntimeIgnore,
    ensureTemplates,
    ensureTraceIgnoreRules,
    hasFirstTask,
    isFreshDirectory,
    prepareNestedChild,
    registerSubmodule,
    traceIgnoreLines,
    type NestedStrategy,
} from '../../project/setup.js';
import { projectSetupCopy } from '../../onboarding/project-setup-copy.js';
import { prepareCoreAgents } from '../../project/core-templates.js';
import { canonicalPath, projectAt, type Project } from '../../project/workspace.js';
import { HARNESS_PLUGINS, harnessPlugin } from '../../harness/registry.js';
import { availabilityFromFailure, recordHarnessAvailability } from '../../harness/availability.js';
import { functionalCheck, PreparatoryAvailabilityError, proposeProjectName, type FunctionalCheck, type PreparatoryCall, type ProposedName } from '../../harness/preparation.js';
import { formatBytes } from '../../inference/hardware.js';
import { customOllamaModels, estimatedSelectedDownload, localModelChoiceId, MAX_LOCAL_MODEL_SELECTIONS, type LocalModelSelection } from '../../inference/picker.js';
import { combineLocalSetupResults, describeLocalPlan, discoverLocalSetup, localPreparatoryCall, planLocalSetup, prepareLocalSetup, type LocalSetupChoices, type LocalSetupPlan, type LocalSetupResult } from '../../inference/setup.js';
import { handOverCreated, intendedUser, missingDirectories, sharedProjectsRoot } from '../../common/user-home.js';
import { kebabIdentifier } from '../../common/naming.js';
import { WalletSubEngine, type WalletImportPreview, type WalletVerification } from '../../wallet/wallet.js';
import { temporaryLoginContext } from '../../browser/temporary-login.js';
import { confirmRecoveryWords, walletImportFlow, walletTestFlow } from '../../ui/wallet-forms.js';
import { checkHarnessVersion, installHarness, loginLocation, needsHarnessInstallation, updateHarness } from '../../harness/maintenance.js';
import { attendHarnessSignIn, serviceProblemOf } from '../../ui/harness-sign-in.js';
import { persistentServiceEnvironment } from '../../service/records.js';
import type { HarnessAvailability, HarnessInspection, HarnessPlugin } from '../../harness/types.js';
import type { ServiceSnapshot } from '../../engine/snapshot.js';
import { lookupService } from '../../service/control.js';
import { ensureKnownProject } from '../../service/known-projects.js';
import { launchDaemon } from '../../service/launcher.js';
import { newTaskPath, renderTaskBook } from '../../tasks/authoring.js';
import { wrap } from '../../ui/ansi.js';
import { materializeAttachments, isImagePath } from '../../ui/attachments.js';
import type { BadgeActivity } from '../../ui/badges.js';
import { celebrate } from '../../ui/celebration.js';
import { countdownHandoff } from '../../ui/countdown.js';
import type { ComposedSegment } from '../../ui/composer.js';
import { renderPanel } from '../../ui/panels.js';
import { CANCELLED, composeRich, confirm, inputLine, selectMany, selectOne, toggleList, wasInterrupted, type WizardFrame } from '../../ui/prompts.js';
import { symbols } from '../../ui/terminal.js';
import { readStdin, settingOverrides, tasksOverride, validateCombinations } from '../common.js';
import { flag, option, type CommandContext } from '../context.js';
import { attachDashboard, wantsDashboardHandoff } from '../dashboard-handoff.js';
import { projectPathCommand } from '../project-dashboard-shortcut.js';
import { liveSnapshot } from '../service-view.js';

/**
 * Outcome of initialization.
 *
 * @private command
 */
export type InitResult = {
    readonly outcome: 'ready' | 'incomplete' | 'updated-engine' | 'cancelled';
    readonly project?: Project;
    /** This run created a project configuration rather than repairing existing setup. */
    readonly newlyInitialized?: boolean;
    /** The (generated or edited) title of a new project, when one was named. */
    readonly title?: string;
    readonly changed: readonly string[];
    readonly alreadyReady: readonly string[];
    readonly unresolved: readonly string[];
    /** Informational notes (overrides, parent changes, uncommitted setup). */
    readonly notes: readonly string[];
    readonly commit?: string;
    /** The ordinary Expert bootstrap task created by this run. */
    readonly firstTask?: { readonly title: string; readonly path: string };
    /** Outcome of the opt-in remote setup (separate from local setup). */
    readonly publication?: PublicationOutcome;
    /** Whether automatic synchronization is enabled. */
    readonly synchronization?: boolean;
};

/**
 * Raised when the user abandons the wizard (Ctrl+C) before the final confirmation: the in-memory draft is discarded
 * and nothing is applied to the destination.
 */
class WizardCancelled extends Error {}

/**
 * Raised when the user goes back (Esc) to the previous question.
 */
class WizardBack extends Error {}

/**
 * Raised after a successful engine update: this invocation stops before target setup.
 */
class EngineUpdated extends Error {}

/**
 * Unwraps a prompt result: Esc goes back, Ctrl+C abandons the wizard.
 */
function answered<T>(value: T | typeof CANCELLED): T {
    if (value === CANCELLED) throw wasInterrupted() ? new WizardCancelled('cancelled') : new WizardBack('back');
    return value;
}

/**
 * User-facing wizard steps, in order.
 */
type StepId = 'intent' | 'update' | 'destination' | 'installation' | 'harnesses' | 'browser' | 'traces' | 'wallet' | 'autonomy' | 'sync' | 'review';

/**
 * Titles of the user-facing steps.
 */
const STEP_TITLES: Readonly<Record<StepId, string>> = {
    intent: projectSetupCopy.introduction.title,
    update: 'Promptbook version',
    destination: 'Destination',
    installation: 'Installation',
    harnesses: 'Harnesses',
    browser: 'Project browser',
    traces: 'Traces',
    wallet: 'Wallet',
    autonomy: 'Decision autonomy',
    sync: 'Automatic synchronization',
    review: projectSetupCopy.review.title,
};

/**
 * Truthful `Step X of Y`: counts only user-facing steps that currently apply (reused setup is not unfinished work).
 */
class StepTracker {
    private readonly applies = new Map<StepId, boolean>();

    public constructor(private readonly order: readonly StepId[]) {
        for (const id of order) this.applies.set(id, true);
    }

    /** Updates whether a step is part of the path (totals change honestly). */
    public set(id: StepId, applies: boolean): void {
        this.applies.set(id, applies);
    }

    /** Label of a step. */
    public label(id: StepId): string {
        const active = this.order.filter((step) => this.applies.get(step) || step === id);
        return `Step ${active.indexOf(id) + 1} of ${active.length} · ${STEP_TITLES[id]}`;
    }
}

/**
 * Initial project input: verbatim text with attachments at their positions.
 */
type IntentInput = { readonly segments: readonly ComposedSegment[]; readonly source: 'flags' | 'composer' | 'draft' | 'blank' };

/**
 * Reads explicitly supplied intent (`--intent`, `--intent-file`, `--attach`).
 */
async function intentFromFlags(context: CommandContext): Promise<IntentInput | undefined> {
    const text = option<string>(context, 'intent');
    const file = option<string>(context, 'intent-file');
    const attachments = option<string[]>(context, 'attach') ?? [];
    if (text === undefined && file === undefined && !attachments.length) return undefined;
    if (text !== undefined && file !== undefined) throw usageError('Use either --intent or --intent-file, not both.', 'init');
    const body = file === '-' ? await readStdin() : file !== undefined ? await readFile(resolve(context.cwd, file), 'utf8') : (text ?? '');
    const segments: ComposedSegment[] = body ? [{ type: 'text', text: body }] : [];
    for (const attachment of attachments) {
        const path = resolve(context.cwd, attachment);
        if (!(await pathExists(path))) throw usageError(`--attach ${attachment}: no such file.`, 'init');
        if (segments.length) segments.push({ type: 'text', text: '\n\n' });
        segments.push({ type: 'attachment', kind: isImagePath(path) ? 'image' : 'file', path, name: path.split(/[\\/]/).pop() ?? 'file' });
    }
    return { segments, source: 'flags' };
}

/**
 * The path itself or its nearest existing ancestor (probes run before a new destination is created).
 */
async function nearestExisting(path: string): Promise<string> {
    let current = path;
    while (!(await isDirectory(current))) {
        const parent = dirname(current);
        if (parent === current) return current;
        current = parent;
    }
    return current;
}

/**
 * Whether segments carry no content at all (deliberately blank input).
 */
function blankIntent(segments: readonly ComposedSegment[]): boolean {
    return segments.every((segment) => segment.type === 'text' && !segment.text.trim());
}

/**
 * The destination's saved configuration as this engine interprets it (a pending migration applied in memory only).
 */
async function savedConfiguration(root: string): Promise<Record<string, unknown>> {
    return interpretConfig(await readProjectConfigFile(projectAt(root))).interpreted;
}

/**
 * Whether a configuration already has a browser tool (the browser question is then not asked again).
 */
function hasBrowserTool(raw: Readonly<Record<string, unknown>>): boolean {
    return Array.isArray(raw.tools) && raw.tools.some((tool) => tool !== null && typeof tool === 'object' && String((tool as Record<string, unknown>).type).toUpperCase() === 'BROWSER');
}

/**
 * Whether a destination already records its purpose (initial specification or an earlier initialization).
 */
async function recordedPurpose(root: string): Promise<boolean> {
    if (await pathExists(join(root, INITIAL_SPECIFICATION))) return true;
    const raw = (await readProjectConfigFile(projectAt(root))).raw;
    return Boolean(raw.initialized);
}

/**
 * A sensible folder name for a new project in the shared projects folder: a few words of the intent, otherwise a
 * generic name (folder naming is never the project's brief).
 */
function projectFolderName(segments: readonly ComposedSegment[] | undefined): string {
    const text = (segments ?? []).flatMap((segment) => (segment.type === 'text' ? [segment.text] : [])).join(' ');
    const words = (kebabIdentifier(text.split(/\r?\n/).find((line) => line.trim()) ?? '') ?? '').split('-').filter(Boolean).slice(0, 4);
    // A name does not end in a filler word ("bird-newsletter-for-the" → "bird-newsletter").
    while (words.length > 1 && ['a', 'an', 'and', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with'].includes(words[words.length - 1]!)) words.pop();
    return words.join('-').slice(0, 40).replace(/-+$/, '') || 'my-project';
}

/**
 * The given folder name, or the first free numbered variant (`name-2`, …) when that child already holds content.
 */
async function freeProjectFolder(container: string, name: string): Promise<string> {
    for (let attempt = 1; ; attempt++) {
        const candidate = attempt === 1 ? name : `${name}-${attempt}`;
        const target = join(container, candidate);
        if (!(await pathExists(target)) || ((await isDirectory(target)) && (await isFreshDirectory(target)))) return candidate;
    }
}

/**
 * Why a folder name cannot be one child of the shared projects folder (undefined when it can).
 */
function projectFolderProblem(value: string): string | undefined {
    const name = value.trim();
    if (!name) return 'Enter a folder name.';
    if (name === '.' || name === '..' || /[\\/]/.test(name)) return 'Enter one folder name (no path separators); every project is its own child folder.';
    // eslint-disable-next-line no-control-regex
    if (/[<>:"|?*\u0000-\u001f]/.test(name) || /[. ]$/.test(name)) return 'Use letters, digits, spaces, dashes or dots (not at the end).';
    return undefined;
}

/**
 * A neutral editable title of a project whose brief is blank (no purpose is invented).
 */
const NEUTRAL_TITLE = 'My project';

/**
 * Wizard/unattended initialization shared by `ptbk init`, the global dashboard's New project and the setup step of
 * `ptbk start` (one initializer; only the destination step's allowed locations differ).
 *
 * Every question builds an in-memory draft with Back navigation; the destination is neither created nor written before
 * the final confirmation (only global prerequisites such as a harness installation or native login, and the separate
 * preparatory harness checks and naming call, happen before it). Confirmation completes technical setup, preserves
 * the initial input in `specs/_initial.md`, saves one ordinary Expert task and commits setup; starting the agenda is
 * the caller's job (`ptbk init` starts it, `ptbk start` continues its own start).
 * An embedded app may supply its packaged harness and omit desktop browser setup. Its first model call is ordinary work.
 *
 * @private command
 */
export async function initializeProject(context: CommandContext, options: { projectRoot?: string; fromStart?: boolean; homeOnly?: boolean; embeddedHarness?: ToolDraft & Pick<HarnessToolRecord, 'type' | 'variant'>; prepared?: { readonly projectId?: string; readonly segments: readonly ComposedSegment[]; readonly title: string; readonly projectLanguage?: ProjectLanguage | null; readonly apiHarnesses?: ReadonlyMap<string, PreparedApiHarness>; readonly deferredHarnesses?: Readonly<Record<string, { readonly availability: HarnessAvailability; readonly summary: string }>>; readonly local?: LocalSetupResult; readonly localDownload?: boolean; readonly selectedHostedHarnesses?: readonly string[]; readonly incompleteHarnesses?: ReadonlyMap<string, ToolDraft> } } = {}): Promise<InitResult> {
    const { terminal } = context;
    const { embeddedHarness } = options;
    const apiHarnesses = options.prepared?.apiHarnesses;
    const projectId = options.prepared?.projectId ?? randomUUID();
    const interactive = terminal.interactive;
    const style = terminal.style;
    const marks = symbols(terminal.unicode);
    const commit = flag(context, 'commit') !== false;
    const changed: string[] = [];
    const alreadyReady: string[] = [];
    const unresolved: string[] = [];
    const answers = new Map<StepId, string>();
    const notes: string[] = [];
    const missingDecisions: string[] = [];
    const title = options.fromStart ? 'ptbk start · setup' : 'ptbk init';
    const steps = new StepTracker(['intent', 'update', 'destination', 'installation', 'harnesses', 'browser', 'traces', 'wallet', 'autonomy', 'sync', 'review']);
    const stepOrder: readonly StepId[] = ['intent', 'update', 'destination', 'installation', 'harnesses', 'browser', 'traces', 'wallet', 'autonomy', 'sync', 'review'];
    const frame = (id: StepId, note?: string, activity: BadgeActivity = 'working'): WizardFrame => ({
        title,
        step: steps.label(id),
        summary: stepOrder.slice(0, stepOrder.indexOf(id)).flatMap((step) => (answers.has(step) ? [answers.get(step)!] : [])),
        guide: { name: 'Expert', activity, note: note ?? 'your setup guide' },
    });
    const say = (text: string): void => {
        terminal.write(terminal.pretty ? `  ${text}\n` : `${text}\n`);
    };
    if (!terminal.pretty) terminal.write(`${title} (ptbk ${ENGINE_VERSION})\n`);

    const base = resolve(context.cwd, options.projectRoot ?? option<string>(context, 'path') ?? '.');
    const explicitDestination = !options.homeOnly && Boolean(options.projectRoot || option<string>(context, 'subfolder') || context.explicit.has('path'));
    const flaggedIntent: IntentInput | undefined = options.prepared ? { segments: options.prepared.segments, source: 'draft' } : await intentFromFlags(context);
    const selfUpdate = option<string>(context, 'self-update');
    // Checked in the background while the user describes the project (bounded, best-effort).
    const updateCheck: Promise<UpdateCheck | undefined> =
        !options.fromStart && (interactive || selfUpdate === 'yes') && selfUpdate !== 'no' ? checkForEngineUpdate(6000, context.env).catch(() => undefined) : Promise.resolve(undefined);

    const state: {
        intent?: IntentInput;
        purposeRecorded: boolean;
        root: string;
        nested?: { strategy: NestedStrategy; parentRoot: string; url?: string };
        installation?: 'local' | 'global' | 'existing';
        /** The chosen kind of destination (offered again as the default when going back). */
        destinationKind?: 'shared' | 'current' | 'subfolder';
        selected?: string[];
        inspections: Map<string, HarnessInspection>;
        browserProfile?: string;
        browserMode?: 'headless' | 'headful';
        autonomy?: AutonomyMode;
        traces?: { commit: boolean; ignoreVideos: boolean; recordVideo: boolean };
        /** Whether the owner chose to write down recovery words during the wizard. */
        wallet?: boolean;
        /**
         * The staged Wallet: words the owner already wrote down and an optional import selection, held only in this
         * process's memory and created in the project after the final confirmation.
         */
        walletDraft?: {
            readonly engine: WalletSubEngine;
            import?: { readonly draft: string; readonly select: readonly string[]; readonly replace: readonly string[] };
            /** The preview the selection was made from. */
            preview?: WalletImportPreview;
            /** Results of the selected logins tested in the draft, by label. */
            tested?: Map<string, WalletVerification>;
        };
        /** Automatic synchronization: the saved choice and, for a new opt-in, the explicit destination. */
        sync?: { enabled: boolean; choice?: PublicationChoice; reused: boolean };
        /** Whether the destination has no project configuration yet (a new initialization). */
        newProject: boolean;
        /** Latest real functional check per selected harness of a new project (passes are reused after Back). */
        checks: Map<string, FunctionalCheck>;
        /** The project title of a new project (generated, neutral or edited in the final review). */
        title?: string;
        /** The latest generated name and the brief/harness it was generated for (a changed brief names it again). */
        proposal?: ProposedName & { readonly key: string };
        /** Whether the user edited the folder name in the final review (no longer replaced by the proposal). */
        folderChosen?: boolean;
        /** Whether the destination folder is a new child named by the wizard (editable in the final review). */
        folderEditable: boolean;
        /** The Local models choice: its plan and the outcome of its preparation (a ready one is reused after Back). */
        local?: { plan: LocalSetupPlan; result?: LocalSetupResult };
        /** The owner's model choices are reused when returning to the picker after a failed check. */
        localSelections?: readonly LocalModelSelection[];
    } = { purposeRecorded: false, root: option<string>(context, 'subfolder') ? resolve(base, option<string>(context, 'subfolder')!) : base, inspections: new Map(), newProject: false, checks: new Map(), folderEditable: false };
    const preparedLocal = options.prepared?.local;
    if (preparedLocal?.status === 'ready' && preparedLocal.check?.ok) {
        state.local = { plan: preparedLocal.plan, result: preparedLocal };
        state.checks.set(LOCAL_MODELS, preparedLocal.check);
    }
    const shown = new Set<StepId>();

    const stepFunctions: Record<StepId, () => Promise<void>> = {
        // 1. The user's intent comes first: preserved verbatim, attachments included.
        intent: async () => {
            state.purposeRecorded = await recordedPurpose(state.root);
            if (state.purposeRecorded) {
                if (flaggedIntent && !blankIntent(flaggedIntent.segments)) {
                    throw usageError(`This project already records its purpose (${INITIAL_SPECIFICATION} or an earlier initialization); add new work with \`ptbk add\` instead of --intent.`, 'init');
                }
                steps.set('intent', false);
                return;
            }
            if (flaggedIntent) {
                state.intent = flaggedIntent;
                steps.set('intent', false);
                return;
            }
            const draft = await readSetupDraft(context.cwd);
            if (!interactive) {
                state.intent = draft ? { segments: draft.segments, source: 'draft' } : { segments: [], source: 'blank' };
                if (draft) notes.push('Reused the initial input saved before the engine update.');
                steps.set('intent', false);
                return;
            }
            shown.add('intent');
            const value = answered(
                await composeRich(terminal, {
                    frame: frame('intent', draft && !state.intent ? 'your saved draft is restored — edit or submit it' : 'a few words are enough'),
                    question: projectSetupCopy.introduction.question,
                    hint: projectSetupCopy.introduction.emptyHint,
                    placeholder: projectSetupCopy.introduction.placeholder,
                    initial: state.intent?.segments ?? draft?.segments,
                    attachments: true,
                }),
            );
            state.intent = { segments: value.segments, source: draft && !state.intent ? 'draft' : 'composer' };
            const attachments = value.segments.filter((segment) => segment.type === 'attachment').length;
            answers.set('intent', blankIntent(value.segments) ? 'Project description: none (a starter project)' : `Project description: ${value.text.length} characters${attachments ? `, ${attachments} attachment${attachments === 1 ? '' : 's'}` : ''} → ${INITIAL_SPECIFICATION}`);
        },
        // 2. Optional engine self-update, never displacing or losing the intent.
        update: async () => {
            const check = await updateCheck;
            if (!check?.newer || !check.latest) {
                if (check?.unknownReason && interactive) notes.push(`Update check skipped: ${check.unknownReason}`);
                else if (check?.incompatible && interactive) notes.push(`Update not offered: ${check.incompatible}.`);
                steps.set('update', false);
                return;
            }
            if (check.installation.scope === 'bundled') {
                notes.push(`Promptbook ${check.latest} is available. Use Check for updates in the desktop app to download its installer.`);
                steps.set('update', false);
                return;
            }
            let update = selfUpdate === 'yes';
            if (selfUpdate === undefined && interactive) {
                shown.add('update');
                update = answered(
                    await confirm(terminal, {
                        frame: frame('update', 'a newer Promptbook is available'),
                        question: `ptbk ${check.latest} is available (running ${check.current}, ${check.installation.scope} installation at ${check.installation.root}). Update this installation first?`,
                        defaultYes: true,
                        yesLabel: `Yes, update to ${check.latest}`,
                        noLabel: `No, continue with ${check.current}`,
                    }),
                );
            }
            if (!update) return;
            for (;;) {
                try {
                    const message = await updateEngine(check, (line) => terminal.pretty && terminal.write(style.muted(`    ${line}\n`)));
                    if (state.intent && !blankIntent(state.intent.segments)) await saveSetupDraft(context.cwd, state.intent.segments);
                    say(`${style.success(marks.ok)} ${message}`);
                    say(`Run the same \`ptbk init\` again to continue with the new version${state.intent && !blankIntent(state.intent.segments) ? '; your initial input is kept and offered again' : ''}.`);
                    throw new EngineUpdated(message);
                } catch (error) {
                    if (error instanceof EngineUpdated || !interactive) throw error;
                    const choice = answered(
                        await selectOne(terminal, {
                            frame: frame('update', 'the update did not work', 'blocked'),
                            question: `The update failed: ${errorMessage(error)}`,
                            choices: [
                                { value: 'retry', label: 'Retry the update' },
                                { value: 'continue', label: `Continue with ${check.current}` },
                            ],
                            defaultValue: 'continue',
                        }),
                    );
                    if (choice === 'continue') return;
                }
            }
        },
        // 3. Destination (the shared home-based projects folder first) and the versioning boundary of a new child.
        destination: async () => {
            for (;;) {
                if ((!explicitDestination && interactive) || options.homeOnly) {
                    const user = intendedUser(context.env);
                    const sharedRoot = sharedProjectsRoot(context.env);
                    if (options.homeOnly && user.problem) throw new PtbkError('The shared projects folder cannot be determined.', { kind: 'setup', reason: user.problem, effect: 'Nothing was created.', next: ['Run `ptbk init` in the intended folder instead.'] });
                    if (user.problem) notes.push(`${user.problem} The shared projects folder is not offered; choose the destination explicitly.`);
                    const initializedHere = await pathExists(projectAt(base).configPath);
                    // The global dashboard's New project keeps this step visible but limited to the shared projects home.
                    const destination = !interactive
                        ? ('shared' as const)
                        : answered(
                              await selectOne(terminal, {
                                  frame: frame('destination', options.homeOnly ? 'new projects from the global dashboard live in your projects home' : 'start a new agenda anywhere, or add Promptbook to existing work'),
                                  question: options.homeOnly ? 'Where should the project live? (for another location, run `ptbk init` there)' : 'Where should the project live?',
                                  choices: [
                                      ...(user.problem ? [] : [{ value: 'shared' as const, label: 'New project in the shared Promptbook projects folder', description: `${sharedRoot}${sep}<name> — a new agenda without choosing a location` }]),
                                      ...(options.homeOnly
                                          ? []
                                          : [
                                                { value: 'current' as const, label: 'Current directory', description: `${base} — add Promptbook to the work here` },
                                                { value: 'subfolder' as const, label: 'New subfolder of the current directory', description: 'create a new project folder here' },
                                            ]),
                                  ],
                                  defaultValue: options.homeOnly ? 'shared' : (state.destinationKind ?? (initializedHere || user.problem ? 'current' : 'shared')),
                                  escapeLabel: 'Esc back',
                              }),
                          );
                    if (interactive) shown.add('destination');
                    state.destinationKind = destination;
                    if (destination === 'shared') {
                        // A provisional free child: the folder name is proposed from the brief's meaning after the harness
                        // checks and can be edited in the final review (nothing is created before confirmation).
                        state.folderEditable = true;
                        if (state.root === base || dirname(state.root) !== sharedRoot) {
                            state.root = join(sharedRoot, await freeProjectFolder(sharedRoot, state.proposal?.folder ?? projectFolderName(state.intent?.segments)));
                            state.folderChosen = false;
                        }
                    } else if (destination === 'subfolder') {
                        const name = answered(await inputLine(terminal, { frame: frame('destination'), question: 'Name (or relative path) of the new folder:', initial: state.root !== base && !relative(base, state.root).startsWith('..') ? relative(base, state.root) : undefined, validate: (value) => (!value ? 'Enter a folder name.' : undefined) }));
                        state.root = resolve(base, name);
                        state.folderEditable = false;
                    } else {
                        state.root = base;
                        state.folderEditable = false;
                    }
                } else if (interactive && !options.fromStart) {
                    // An explicit destination (e.g. the Windows installer's `--path` handoff) is reused rather than chosen
                    // again, but still shown for confirmation before anything is written.
                    shown.add('destination');
                    const accepted = answered(
                        await confirm(terminal, {
                            frame: frame('destination'),
                            question: `Set up the project in ${state.root}?`,
                            defaultYes: true,
                            yesLabel: 'Yes, set it up here',
                            noLabel: 'No, cancel (nothing is changed)',
                        }),
                    );
                    if (!accepted) throw new WizardCancelled('destination declined');
                } else steps.set('destination', false);
                state.nested = undefined;
                const newFolder = state.root !== base || !(await isDirectory(state.root));
                const ancestor = (await isDirectory(state.root)) ? state.root : dirname(state.root);
                const enclosing = await inspectGit((await isDirectory(ancestor)) ? ancestor : base);
                if (newFolder && enclosing.state === 'repository' && resolve(enclosing.root) !== state.root && (!(await isDirectory(state.root)) || (await isFreshDirectory(state.root)))) {
                    let strategy = option<NestedStrategy>(context, 'nested');
                    if (!strategy && interactive) {
                        shown.add('destination');
                        const choice = answered(
                            await selectOne(terminal, {
                                frame: frame('destination', 'this folder is inside another Git repository'),
                                question: `${state.root} is inside the Git repository ${enclosing.root}. How should the new project be versioned?`,
                                choices: [
                                    { value: 'back', label: 'Go back', description: 'choose another destination; nothing changes' },
                                    { value: 'ignored', label: 'Independent, ignored project', description: 'parent .gitignore ignores the folder; the child gets its own repository' },
                                    { value: 'submodule', label: 'Git submodule', description: 'needs a remote URL for later checkout' },
                                ],
                                defaultValue: 'back',
                            }),
                        );
                        if (choice === 'back') {
                            if (explicitDestination) throw new WizardCancelled('back');
                            continue;
                        }
                        strategy = choice as NestedStrategy;
                    }
                    if (!strategy) {
                        missingDecisions.push(`--nested ignored|submodule (the destination is a new folder inside the Git repository ${enclosing.root})`);
                        break;
                    }
                    let url = option<string>(context, 'submodule-url');
                    if (strategy === 'submodule' && !url && interactive) {
                        url = answered(await inputLine(terminal, { frame: frame('destination'), question: 'Remote URL of the child repository (used by `git submodule` for later checkout):' }));
                    }
                    if (strategy === 'submodule' && !url) missingDecisions.push('--submodule-url <url> (required for --nested submodule)');
                    state.nested = { strategy, parentRoot: enclosing.root, url };
                }
                break;
            }
            answers.set('destination', `Destination: ${state.folderEditable ? `${dirname(state.root)}${sep}<name>` : state.root}${state.nested ? ` (${state.nested.strategy} child)` : ''}`);
            state.newProject = !(await pathExists(projectAt(state.root).configPath));
            const compatibility = planConfigurationMigration((await readProjectConfigFile(projectAt(state.root))).raw);
            if (compatibility.kind === 'older-engine') await requireEngineUpdate(context, compatibility.saved, projectAt(state.root));
            await predictPath();
            // A changed destination may already record its purpose.
            if (!state.purposeRecorded && (await recordedPurpose(state.root))) {
                state.purposeRecorded = true;
                state.intent = undefined;
                notes.push(`${state.root} already records its purpose; its existing initial specification is kept.`);
            }
        },
        // 4. Destination-specific installation.
        installation: async () => {
            const local = await inspectLocalInstallation(state.root);
            const configBefore = await loadSettings(projectAt(state.root), { env: context.env }).catch(() => undefined);
            const remembered = ((configBefore?.raw.initialized ?? {}) as { installation?: 'local' | 'global' }).installation;
            const choice = option<'local' | 'global'>(context, 'installation') ?? (remembered === 'global' ? 'global' : undefined);
            if (local.usable) {
                state.installation = 'existing';
                steps.set('installation', false);
                return;
            }
            if (local.declaredIn) {
                state.installation = 'local';
                steps.set('installation', false);
                return;
            }
            if (choice) {
                state.installation = choice;
                steps.set('installation', false);
                return;
            }
            if (!interactive) {
                missingDecisions.push('--installation local|global');
                return;
            }
            shown.add('installation');
            state.installation = answered(
                await selectOne(terminal, {
                    frame: frame('installation'),
                    question: 'How should this project run Promptbook?',
                    choices: [
                        { value: 'global' as const, label: 'Use the global CLI', description: 'no project dependency (recommended)' },
                        { value: 'local' as const, label: "Install Promptbook locally in this project's dependencies", description: `ptbk@${ENGINE_VERSION}` },
                    ],
                    defaultValue: state.installation === 'local' ? 'local' : 'global',
                }),
            );
            answers.set('installation', `Installation: ${state.installation}`);
        },
        // 5. Harnesses: selection, global installation, native login and updates.
        harnesses: async () => {
            const harnessFlags = option<string[]>(context, 'harness');
            for (const id of harnessFlags ?? []) if (id !== LOCAL_MODELS && !harnessPlugin(id)) throw usageError(`Unknown harness "${id}". Supported: ${HARNESS_PLUGINS.map((plugin) => plugin.id).join(', ')} or ${LOCAL_MODELS}.`, 'init');
            const configBefore = (await pathExists(projectAt(state.root).configPath)) ? await loadSettings(projectAt(state.root), { env: context.env }) : undefined;
            const tools = configBefore?.tools ?? [];
            const configured = [...new Set(tools.flatMap((tool) => tool.type === 'HARNESS' && tool.isEnabled
                ? [tool.inferenceRuntime ? LOCAL_MODELS : harnessPluginId(tool.variant)] : []))];
            const discovery = interactive && !harnessFlags && !flag(context, 'no-harness')
                ? await discoverHarnessChoices(context.env, tools, localSetupChoices()) : undefined;
            state.inspections = new Map();
            for (;;) {
                let selected: string[];
                if (harnessFlags) selected = [...new Set(harnessFlags)];
                else if (flag(context, 'no-harness')) selected = [];
                else if (!interactive && configured.length) selected = configured;
                else if (!interactive) {
                    missingDecisions.push('--harness <id> (repeatable) or --no-harness');
                    return;
                } else {
                    shown.add('harnesses');
                    const defaults = configured.length ? [...new Set([...configured, ...discovery!.installed])] : undefined;
                    const offer = harnessChoices(discovery!, state.selected ?? defaults);
                    const failed = [...state.checks].filter(([, check]) => !check.ok && !check.availability);
                    selected = answered(
                        await selectMany(terminal, {
                            frame: frame('harnesses', failed.length ? 'no selected harness works yet — fix one or choose another' : 'pick the coding agents that will do the work', failed.length ? 'blocked' : 'working'),
                            question: `Which harnesses should run this project? (installed tools are preselected${state.newProject ? '; each selection is tested' : ''})`,
                            choices: offer.choices.map((choice) => {
                                const check = state.checks.get(choice.id);
                                const status = check ? `${check.ok ? marks.ok : check.availability ? marks.warn : marks.fail} ${check.summary}` : undefined;
                                const description = choice.id === LOCAL_MODELS && status ? `${choice.description} ${status}` : status ?? choice.description ?? undefined;
                                return { value: choice.id, label: choice.label, featured: choice.featured || Boolean(check), description };
                            }),
                            initial: offer.initial,
                            ...(state.newProject ? { minimum: 1 } : {}),
                            noneLabel: state.newProject ? 'None selected (a new project needs at least one working harness)' : 'None selected (setup stays incomplete)',
                            emptyWarning: state.newProject
                                ? 'No harness is selected: a new project needs at least one harness that passes its real check. Choose one with Space.'
                                : 'No harness is selected: no model work can run, and Router cannot receive its concrete initial MODEL. Nothing is selected for you; choose one with Space, or continue and add one later (ptbk tool add HARNESS …).',
                        }),
                    );
                }
                try {
                    // Local models are prepared separately (their own runtime, model and credential-free connection);
                    // selecting them never implies the harness's hosted subscription route.
                    const hosted = selected.filter((id) => id !== LOCAL_MODELS);
                    await setUpHarnesses(hosted);
                    selected = selected.filter((id) => id === LOCAL_MODELS || hosted.includes(id));
                    if (selected.includes(LOCAL_MODELS)) await setUpLocalModels(tools, discovery);
                    else {
                        state.local = undefined;
                        state.checks.delete(LOCAL_MODELS);
                    }
                    state.selected = selected;
                    // A selected, installed tool with a recognized temporary provider restriction is still configured.
                    // Defer its live verification and keep initialization independent of provider availability.
                    const hostedConfigured = hosted.length ? await checkHarnesses(hosted) : false;
                    if (state.newProject && selected.length && !hostedConfigured && !state.checks.get(LOCAL_MODELS)?.ok) {
                        if (interactive && !harnessFlags) {
                            state.selected = selected;
                            continue;
                        }
                        throw new PtbkError('No selected harness passed its real functional check.', {
                            kind: 'setup',
                            project: state.root,
                            reason: selected.map((id) => `${selectionLabel(id)}: ${state.checks.get(id)?.summary ?? 'not checked'}`).join('\n'),
                            effect: 'Nothing was created or changed in the destination.',
                            next: ['Fix the reported cause (sign in, install or repair the harness) or select another harness, then run `ptbk init` again.'],
                        });
                    }
                    const checkMark = (id: string): string => {
                        const check = state.checks.get(id);
                        return check ? ` ${check.ok ? marks.ok : check.availability ? `${marks.warn} (verification deferred)` : `${marks.fail} (${check.summary})`}` : '';
                    };
                    answers.set('harnesses', `Harnesses: ${selected.length ? selected.map((id) => `${selectionLabel(id)}${checkMark(id)}`).join(', ') : 'none'}`);
                    if (!shown.has('harnesses') && selected.every((id) => (id === LOCAL_MODELS ? state.checks.get(id)?.ok : state.inspections.get(id)?.usable))) steps.set('harnesses', false);
                    return;
                } catch (error) {
                    if (error instanceof WizardBack && !harnessFlags && !configured.length && interactive) continue;
                    throw error;
                }
            }
        },
        // 6. Browser (independent of harness logins).
        browser: async () => {
            const saved = await savedConfiguration(state.root);
            state.browserProfile = option<string>(context, 'browser-profile') ?? state.browserProfile;
            state.browserMode = option<'headless' | 'headful'>(context, 'browser-mode') ?? state.browserMode;
            if (hasBrowserTool(saved) || !interactive || option<string>(context, 'browser-profile')) {
                steps.set('browser', false);
                return;
            }
            shown.add('browser');
            const choice = answered(
                await selectOne(terminal, {
                    frame: frame('browser', 'agents share one browser for websites'),
                    question: 'Which browser profile should agents use for websites in this project?',
                    choices: [
                        { value: 'global', label: 'Dedicated Promptbook profile', description: 'a separate Promptbook-only profile, reused by your other projects (one project at a time); not your Chrome profile' },
                        { value: 'isolated', label: 'Isolated project profile', description: 'only this project, stored in .ptbk/ (Git-ignored)' },
                        { value: 'user', label: 'Your Chrome profile', description: 'reuses your logged-in sessions; agents act as you' },
                        { value: 'custom', label: 'Custom profile path', description: 'another existing browser profile directory' },
                    ],
                    defaultValue: 'global',
                }),
            );
            if (choice === 'custom') {
                state.browserProfile = answered(
                    await inputLine(terminal, {
                        frame: frame('browser'),
                        question: 'Path of the existing browser profile directory:',
                        validate: (value) => (!value.trim() ? 'Enter a path.' : ['global', 'isolated', 'user'].includes(value.trim()) ? 'Choose that option instead of typing its name.' : undefined),
                    }),
                ).trim();
            } else if (choice === 'user') {
                const ok = answered(await confirm(terminal, { frame: frame('browser'), question: `Agents will act with every session in ${userChromeProfile()} and their actions affect that profile; Chrome must be closed while they use it. Use it?`, defaultYes: false }));
                state.browserProfile = ok ? 'user' : 'global';
            } else state.browserProfile = choice;
            state.browserMode = answered(
                await selectOne(terminal, {
                    frame: frame('browser'),
                    question: 'Browser visibility:',
                    choices: [
                        { value: 'headless' as const, label: 'Headless', description: 'no window (servers, background work)' },
                        { value: 'headful' as const, label: 'Visible window', description: 'lets you watch and log in on desktops' },
                    ],
                    defaultValue: state.browserMode ?? 'headless',
                }),
            );
            const profile = profileFromSpelling(state.browserProfile ?? 'global');
            answers.set('browser', `Browser: ${describeProfileSource(profile.source, profile.path)}, ${state.browserMode}`);
        },
        // 7. Trace recording and Git inclusion (three explicit project choices).
        traces: async () => {
            const raw = await savedConfiguration(state.root);
            const saved = (key: string): boolean | undefined => (typeof getPath(raw, key) === 'boolean' ? (getPath(raw, key) as boolean) : undefined);
            const flagged = { commit: flag(context, 'commit-traces'), ignoreVideos: flag(context, 'ignore-trace-videos'), recordVideo: flag(context, 'record-video') };
            const current = {
                commit: saved('traces.isCommitted') ?? flagged.commit ?? state.traces?.commit ?? false,
                ignoreVideos: saved('traces.isVideoIgnored') ?? flagged.ignoreVideos ?? state.traces?.ignoreVideos ?? true,
                recordVideo: saved('traces.isVideoRecordingEnabled') ?? flagged.recordVideo ?? state.traces?.recordVideo ?? false,
            };
            const complete = saved('traces.isCommitted') !== undefined && saved('traces.isVideoIgnored') !== undefined && saved('traces.isVideoRecordingEnabled') !== undefined;
            const decided = Object.values(flagged).every((value) => value !== undefined);
            if (complete || decided || !interactive) {
                state.traces = current;
                steps.set('traces', false);
                return;
            }
            shown.add('traces');
            state.traces = answered(
                await toggleList(terminal, {
                    frame: frame('traces', 'every task keeps its own audit trail'),
                    question: 'Traces: how should task evidence be kept?',
                    intro: 'Each task keeps a technical trace linked to commits by the Task-Name trailer. Optional browser video stays private in the ignored local trace directory; screen images are never committed. Traces may contain project data.',
                    toggles: [
                        { key: 'commit', label: 'Commit traces to Git', description: 'include each task’s traces in its result commit (shared with everyone who can read the repository); otherwise traces stay local and the whole traces/ folder is ignored' },
                        { key: 'ignoreVideos', label: 'Ignore legacy trace videos in Git', description: 'also exclude older recordings outside the private local directory; new recordings always stay local' },
                        { key: 'recordVideo', label: 'Record browser videos locally', description: 'opt in to private recordings; never committed (text traces continue)'  },
                    ],
                    initial: current,
                    effect: (values) => [
                        `Effective: ${values.commit ? 'technical task logs are committed' : 'task traces stay local'}. New recordings always stay in the private ignored local directory.`,
                        values.recordVideo ? 'Browser activity is recorded for tasks that use the project browser.' : 'No browser video is recorded (text traces continue).',
                        ...(!values.commit && !values.ignoreVideos ? ['Note: "Ignore trace videos" has no effect while traces are not committed; the choice is kept for later.'] : []),
                    ],
                }),
            );
            answers.set('traces', `Traces: ${state.traces.commit ? 'committed' : 'local only'}, videos ${state.traces.recordVideo ? 'recorded locally' : 'off'}`);
        },
        // 8. Optionally save recovery words now and stage an import. The default Wallet needs no words during init.
        wallet: async () => {
            if (!interactive || (await pathExists(join(projectAt(state.root).runtime.root, 'encryption', 'project.json')))) {
                discardWalletDraft();
                state.wallet = false;
                steps.set('wallet', false);
                return;
            }
            shown.add('wallet');
            state.wallet = answered(
                await confirm(terminal, {
                    frame: frame('wallet', 'website logins your agents may need'),
                    question: 'Write down the 12 words for recovery now? The Wallet can save encrypted logins either way.',
                    defaultYes: state.wallet === true,
                    yesLabel: state.walletDraft ? 'Yes, keep the Wallet whose 12 words you wrote down' : 'Yes, show the words and offer a login import',
                    noLabel: 'Later, use the Wallet on this computer',
                }),
            );
            if (!state.wallet) {
                discardWalletDraft();
                answers.set('wallet', 'Wallet: automatic unlock on this computer, recovery words later');
                return;
            }
            await stageWallet();
        },
        // 9. Automatic synchronization: one opt-in decision, default off; "no" asks nothing further.
        autonomy: async () => {
            const raw = await savedConfiguration(state.root);
            const saved = getPath(raw, 'decisionAutonomy.mode');
            const explicit = option<string>(context, 'autonomy');
            const mode = String(explicit ?? saved ?? state.autonomy ?? 'balanced').toLowerCase();
            if (!Object.hasOwn(AUTONOMY_PRESETS, mode)) throw new PtbkError('Unknown autonomy mode.', {kind:'usage'});
            state.autonomy = mode as AutonomyMode;
            if (saved !== undefined || explicit || !interactive) { steps.set('autonomy', false); return; }
            shown.add('autonomy');
            state.autonomy = answered(await selectOne(terminal, {
                frame: frame('autonomy'),
                question: 'How independently should agents make decisions?',
                choices: [
                    { value: 'balanced' as const, label: 'Balanced (recommended)', description: 'Learn from three consistent human precedents; escalate high impact.' },
                    { value: 'cautious' as const, label: 'Cautious', description: 'Ask more often; require five consistent precedents.' },
                    { value: 'autonomous' as const, label: 'Autonomous', description: 'Learn from two consistent precedents; always escalate high impact.' },
                ],
                defaultValue: state.autonomy,
            }));
            answers.set('autonomy', 'Decision autonomy: ' + state.autonomy);
        },
        sync: async () => {
            const saved = await savedConfiguration(state.root);
            const explicit = flag(context, 'auto-sync') ?? (flag(context, 'auto-pull') || flag(context, 'auto-push') ? true : undefined);
            const savedChoice = typeof saved.isAutoSync === 'boolean' ? saved.isAutoSync : undefined;
            const repositoryGit = await inspectGit(await nearestExisting(state.root));
            const ownRepository = repositoryGit.state === 'repository' && canonicalPath(repositoryGit.root) === canonicalPath(state.root);
            const origin = ownRepository ? await existingOrigin(repositoryGit.root) : undefined;
            if (explicit === undefined && savedChoice !== undefined) {
                state.sync = { enabled: savedChoice, reused: true };
                steps.set('sync', false);
                return;
            }
            let enabled = explicit;
            if (enabled === undefined) {
                if (!interactive) {
                    state.sync = { enabled: false, reused: false };
                    steps.set('sync', false);
                    return;
                }
                shown.add('sync');
                enabled = answered(
                    await confirm(terminal, {
                        frame: frame('sync', 'optional: keep a Git remote up to date'),
                        question: 'Synchronize this project automatically with a Git remote? (pull every minute and before work, then push completed work)',
                        defaultYes: false,
                        yesLabel: 'Yes, set up automatic synchronization',
                        noLabel: 'No, keep the project local (default)',
                    }),
                );
            }
            if (!enabled) {
                state.sync = { enabled: false, reused: false };
                answers.set('sync', 'Synchronization: off');
                return;
            }
            if (!commit) throw usageError('Automatic synchronization publishes commits, so it conflicts with --no-commit.', 'init');
            const provider = option<'github' | 'origin' | 'existing'>(context, 'sync-provider');
            const repositoryFlag = option<string>(context, 'github-repository');
            const originUrl = option<string>(context, 'origin-url');
            const visibility = option<'private' | 'public'>(context, 'github-visibility') ?? 'private';
            const github = (value: string): PublicationChoice => {
                const [owner, name] = value.includes('/') ? value.split('/', 2) : [undefined, value];
                return { kind: 'github', owner: owner || undefined, name: name!, visibility };
            };
            let choice: PublicationChoice | undefined;
            if (originUrl) choice = { kind: 'origin', url: originUrl };
            else if (repositoryFlag || provider === 'github') choice = repositoryFlag ? github(repositoryFlag) : undefined;
            else if (provider === 'existing' || provider === 'origin' || (savedChoice === true && origin)) choice = origin ? { kind: 'existing' } : undefined;
            if (!choice && interactive) {
                shown.add('sync');
                if (origin) {
                    // An existing remote is reused explicitly, never silently replaced or duplicated on GitHub.
                    const reuse = answered(await confirm(terminal, { frame: frame('sync'), question: `This repository already has origin ${redactUrl(origin)}. Synchronize with it?`, defaultYes: true, yesLabel: 'Yes, use the existing origin', noLabel: 'No, keep synchronization off' }));
                    if (!reuse) {
                        state.sync = { enabled: false, reused: false };
                        answers.set('sync', 'Synchronization: off');
                        return;
                    }
                    choice = { kind: 'existing' };
                } else {
                    const kind = answered(
                        await selectOne(terminal, {
                            frame: frame('sync', 'where should the project be published?'),
                            question: 'Where should the project be synchronized?',
                            choices: [
                                { value: 'github' as const, label: 'GitHub', description: 'create a new repository (private by default) with your GitHub CLI login and publish this project' },
                                { value: 'origin' as const, label: 'Another Git origin', description: 'enter a remote URL (any Git host or server)' },
                            ],
                            defaultValue: 'github',
                        }),
                    );
                    if (kind === 'origin') {
                        const url = answered(await inputLine(terminal, { frame: frame('sync'), question: 'Remote URL of the Git origin:', validate: (value) => (!value.trim() ? 'Enter a Git remote URL.' : undefined) })).trim();
                        choice = { kind: 'origin', url };
                    } else {
                        const login = await githubLogin(context.env);
                        if (login.problem) say(style.warning(`${marks.warn} ${login.problem} Publication is attempted after the local setup and can be retried later.`));
                        const name = slugify(basename(state.root)) || 'project';
                        const repository = answered(
                            await inputLine(terminal, {
                                frame: frame('sync'),
                                question: 'New GitHub repository (owner/name):',
                                initial: `${login.login ?? ''}${login.login ? '/' : ''}${name}`,
                                validate: (value) => (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value.trim()) || (/^[A-Za-z0-9_.-]+$/.test(value.trim()) && login.login) ? undefined : 'Enter owner/name, e.g. my-company/newsletter.'),
                            }),
                        ).trim();
                        const chosenVisibility = answered(
                            await selectOne(terminal, {
                                frame: frame('sync'),
                                question: 'Visibility of the new repository:',
                                choices: [
                                    { value: 'private' as const, label: 'Private (recommended)', description: 'only people you invite can see it' },
                                    { value: 'public' as const, label: 'Public', description: 'anyone can see the code and its whole history' },
                                ],
                                defaultValue: 'private' as const,
                            }),
                        );
                        const target = github(repository) as Extract<PublicationChoice, { kind: 'github' }>;
                        choice = { ...target, visibility: chosenVisibility };
                        const shownName = `${target.owner ?? login.login ?? '<you>'}/${target.name}`;
                        const ok = answered(await confirm(terminal, { frame: frame('sync'), question: `Create github.com/${shownName} (${chosenVisibility}) and publish this project after the local setup is committed?`, defaultYes: true }));
                        if (!ok) throw new WizardBack('back');
                    }
                }
            }
            if (!choice) {
                missingDecisions.push(origin ? '--sync-provider existing (reuse the existing origin)' : '--github-repository <owner>/<name> or --origin-url <url> (automatic synchronization was enabled)');
                return;
            }
            state.sync = { enabled: true, choice, reused: false };
            answers.set('sync', `Synchronization: ${choice.kind === 'existing' ? `existing origin ${redactUrl(origin ?? '')}` : choice.kind === 'origin' ? `origin ${redactUrl(choice.url)}` : `GitHub ${choice.owner ? `${choice.owner}/` : ''}${choice.name} (${choice.visibility})`}`);
        },
        // 10. Naming (a separate preparatory call), then the unmistakable last step: nothing in the destination is
        // created or changed before this confirmation.
        review: async () => {
            // Unattended init with missing decisions stops before anything is named or applied.
            if (missingDecisions.length) return;
            await nameProject();
            if (!interactive) return;
            shown.add('review');
            const start = flag(context, 'start') !== false;
            for (;;) {
                const summary = [
                    ...(state.title !== undefined ? [`Project: ${state.title}`] : []),
                    `Destination: ${state.root}${state.folderEditable ? ' (new folder)' : ''}${state.nested ? ` (${state.nested.strategy} child)` : ''}`,
                    ...stepOrder.filter((id) => id !== 'destination' && answers.has(id)).map((id) => answers.get(id)!),
                ];
                const choice = answered(
                    await selectOne(terminal, {
                        frame: { ...frame('review', 'check the destination and settings before you confirm', 'waiting-user'), summary },
                        question: state.newProject
                            ? start
                                ? projectSetupCopy.review.body
                                : 'Promptbook will create the project and prepare its first task. The project will stay stopped.'
                            : start
                                ? 'Apply these settings and start the project?'
                                : 'Apply these settings without starting the project?',
                        choices: [
                            { value: 'create' as const, label: state.newProject ? (start ? projectSetupCopy.review.confirm : 'Create project (--no-start)') : start ? 'Apply setup and start' : 'Apply setup (--no-start)' },
                            ...(state.title !== undefined ? [{ value: 'title' as const, label: 'Edit the title', description: state.title }] : []),
                            ...(state.folderEditable ? [{ value: 'folder' as const, label: 'Edit the folder name', description: state.root }] : []),
                        ],
                        defaultValue: 'create' as const,
                        escapeLabel: 'Esc back',
                    }),
                );
                if (choice === 'create') return;
                // Esc in an edit returns to this review, not to the previous step.
                const edited = await inputLine(terminal, {
                    frame: frame('review', choice === 'title' ? 'the project title (shown in its README)' : `one new folder in ${dirname(state.root)}`),
                    question: choice === 'title' ? 'Project title:' : `Folder name (in ${dirname(state.root)}):`,
                    initial: choice === 'title' ? state.title : basename(state.root),
                    validate: (value) => (choice === 'title' ? (value.trim() ? undefined : 'Enter a title.') : projectFolderProblem(value)),
                });
                if (edited === CANCELLED) {
                    if (wasInterrupted()) throw new WizardCancelled('cancelled');
                    continue;
                }
                if (choice === 'title') state.title = edited.replace(/\s+/g, ' ').trim();
                else {
                    const target = join(dirname(state.root), edited.trim());
                    if ((await pathExists(target)) && !((await isDirectory(target)) && (await isFreshDirectory(target)))) {
                        say(style.warning(`${target} already exists and is not empty; choose another name.`));
                        continue;
                    }
                    state.root = target;
                    state.folderChosen = true;
                }
            }
        },
    };

    /** Forgets a staged Wallet (nothing of it was ever written). */
    const discardWalletDraft = (): void => {
        state.walletDraft?.engine.cancelImport();
        state.walletDraft?.engine.cancelSetup();
        state.walletDraft = undefined;
    };

    /**
     * Stages the Wallet in the draft through the same protected operations as later Wallet setup and import: the 12
     * words are shown once and confirmed, and an optional Bitwarden import is previewed and selected. Both stay in
     * memory; the Wallet and the selected logins are written only after the final confirmation.
     */
    const stageWallet = async (): Promise<void> => {
        if (!state.walletDraft) {
            const engine = new WalletSubEngine({
                project: projectAt(state.root),
                env: context.env,
                onChange: () => undefined,
                log: () => undefined,
                draftLifetimeMs: Number.POSITIVE_INFINITY,
                // A staged login is tested with the shared verifier in a temporary browser outside the target folder.
                loginContext: async (origin) => await temporaryLoginContext(origin, { isHeadless: state.browserMode !== 'headful', env: context.env }),
            });
            let words: readonly string[];
            try {
                await engine.initialize();
                ({ words } = await engine.beginSetup());
            } catch (error) {
                state.wallet = false;
                notes.push(`The Wallet was not set up: ${errorMessage(error)} → set it up later on the dashboard Wallet page.`);
                answers.set('wallet', 'Wallet: later (not available on this computer)');
                return;
            }
            if (!(await confirmRecoveryWords(terminal, words, 'Y keeps these words; the Wallet is created with the project'))) {
                engine.cancelSetup();
                state.wallet = false;
                answers.set('wallet', 'Wallet: later (the 12 words were discarded)');
                return;
            }
            state.walletDraft = { engine };
        }
        const draft = state.walletDraft;
        const selected = draft.import?.select.length;
        const offer = answered(
            await confirm(terminal, {
                frame: frame('wallet', 'website logins your agents may need'),
                question: selected
                    ? `${selected} login${selected === 1 ? ' is' : 's are'} selected for import when the project is created. Choose the logins from a Bitwarden export again?`
                    : 'Import website logins from a Bitwarden export now? You choose which ones; they are saved when the project is created. You can also import later on the Wallet page.',
                defaultYes: false,
                yesLabel: selected ? 'Yes, read an export again' : 'Yes, import from an unencrypted Bitwarden JSON export',
                noLabel: selected ? 'No, keep this selection' : 'No, not now',
            }),
        );
        if (offer) {
            draft.import = undefined;
            draft.preview = undefined;
            draft.tested = undefined;
            const outcome = await walletImportFlow(
                terminal,
                {
                    preview: async (path) => (draft.preview = await draft.engine.previewImport({ content: await readFile(path, 'utf8') })),
                    apply: async (id, select, replace) => {
                        draft.import = { draft: id, select, replace };
                        return { outcome: `${select.length} login${select.length === 1 ? '' : 's'} selected; imported when the project is created.` };
                    },
                    cancel: async () => draft.engine.cancelImport(),
                },
                title,
            );
            if (outcome) say(outcome);
            await testStagedLogins(draft);
        }
        const count = draft.import?.select.length;
        const verified = [...(draft.tested?.values() ?? [])].filter((verification) => verification.state === 'verified').length;
        answers.set('wallet', `Wallet: created with the project${count ? `, ${count} imported login${count === 1 ? '' : 's'}${draft.tested?.size ? ` (${verified} verified, ${count - verified} unverified)` : ''}` : ''}`);
    };

    /**
     * Optionally tests the selected logins of the draft with the same verifier as a saved login's Test, in memory: the
     * owner enters a code the website sends and every result stays visible. Whatever cannot finish is saved unverified.
     */
    const testStagedLogins = async (draft: NonNullable<typeof state.walletDraft>): Promise<void> => {
        const selection = draft.import;
        if (!selection?.select.length) return;
        const logins = (draft.preview?.candidates ?? []).filter((candidate) => selection.select.includes(candidate.key));
        const isTesting = answered(
            await confirm(terminal, {
                frame: frame('wallet', 'website logins your agents may need'),
                question: `Test ${logins.length === 1 ? 'this login' : `these ${logins.length} logins`} with a real sign-in now? Each one opens its website in a temporary browser, and you can enter a one-time code here if it sends one. Nothing is saved before the project is created. A login that cannot finish stays unverified.`,
                defaultYes: false,
                yesLabel: 'Yes, test now',
                noLabel: 'No, keep them unverified for now',
            }),
        );
        if (!isTesting) return;
        const tested = new Map<string, WalletVerification>();
        for (const login of logins) {
            say(`Testing ${login.label} (${login.origin})`);
            const running = draft.engine.testImportedLogin({ draft: selection.draft, key: login.key });
            const test = (): ReturnType<WalletSubEngine['importedLoginTest']> => draft.engine.importedLoginTest(login.key);
            const verification = await walletTestFlow(terminal, login.origin, running, {
                progress: test,
                supplyCode: (code) => void draft.engine.supplyTestCode({ id: test()!.id, code }),
                cancel: () => {
                    const current = test();
                    if (current) draft.engine.cancelTest(current.id);
                },
            });
            tested.set(login.label, verification);
            say(`${login.label}: ${verification.reason}`);
        }
        draft.tested = tested;
    };

    /**
     * Uses the same explicit account choice for readiness, the real check, and the initial Router model.
     */
    const setupTool = (plugin: HarnessPlugin): HarnessToolRecord => apiHarnesses?.get(plugin.id)?.tool ??
        nativeSetupTool(plugin, state.newProject ? projectId : undefined);

    /** The preparatory call context of the selected instance in the engine's effective environment. */
    const preparatoryCall = async (id: string): Promise<PreparatoryCall> => {
        if (id === LOCAL_MODELS) {
            // The prepared local route and model, never a hosted default of the same harness.
            const prepared = await localPreparatoryCall(context.env, state.local!.plan, await nearestExisting(state.root));
            if (!prepared.call) throw new Error(prepared.summary);
            return prepared.call;
        }
        const plugin = harnessPlugin(id)!;
        const tool = setupTool(plugin);
        // Use the service-verified executable with the attended invocation's existing environment.
        const env = instanceEnvironment(plugin, tool, apiHarnesses?.get(id)?.credential, context.env);
        const api = tool.authentication === 'API_KEY' ? plugin.setupApiKey : undefined;
        const inspection = state.inspections.get(id)!;
        const catalog = !api?.model && plugin.modelCatalog === 'complete' && plugin.listModels ? await plugin.listModels({ projectRoot: await nearestExisting(state.root), env, tool, executablePath: inspection.executablePath }).catch(() => []) : [];
        const row = pluginDefaultRow(plugin, catalog);
        const checked = state.checks.get(id);
        return { plugin, inspection, env, model: checked?.ok ? checked.model : api?.model ?? row.model, ...(tool.authentication === 'NATIVE' ? { modelCandidates: catalog } : {}), thinkingLevel: api?.thinkingLevel ?? row.thinking, baseUrl: tool.baseUrl };
    };

    /**
     * Names a new project after its harness checks: one working selected harness proposes a title and a safe folder name
     * from the brief's meaning (a distinct preparatory call, not a project task). A blank brief, or no working harness,
     * gets an honest neutral editable name instead. Temporary availability changes try the next verified tool; other
     * unexpected failures still report that nothing was created.
     */
    const nameProject = async (): Promise<void> => {
        if (!state.newProject) return;
        if (options.prepared) {
            state.title = options.prepared.title;
            return;
        }
        const brief = (state.intent?.segments ?? []).map((segment) => (segment.type === 'text' ? segment.text : `[${segment.kind}: ${segment.name}]`)).join('');
        const namers = (state.selected ?? []).filter((id) => state.checks.get(id)?.ok);
        const namer = namers[0];
        const key = `${namer ?? ''}\u0000${brief}`;
        if (state.proposal?.key !== key) {
            const neutral = (): ProposedName => ({ title: state.folderEditable ? NEUTRAL_TITLE : basename(state.root), folder: brief.trim() ? projectFolderName(state.intent?.segments) : 'my-project' });
            let proposal: ProposedName = neutral();
            if (brief.trim()) for (const id of namers) {
                say(style.muted(`Naming the project with ${selectionLabel(id)}${marks.ellipsis}`));
                try {
                    proposal = await proposeProjectName(await preparatoryCall(id), brief);
                    say(`${style.success(marks.ok)} Proposed: ${proposal.title} (${proposal.folder})`);
                    break;
                } catch (error) {
                    if (error instanceof PreparatoryAvailabilityError && id !== LOCAL_MODELS) {
                        state.checks.set(id, { ok: false, summary: error.message, availability: error.availability, durationMs: 0 });
                        const plugin = harnessPlugin(id)!;
                        const tool = setupTool(plugin);
                        recordHarnessAvailability({ projectRoot: state.root, tool, env: instanceEnvironment(plugin, tool, apiHarnesses?.get(id)?.credential, context.env) }, error.availability);
                        say(style.warning(`${plugin.displayName}: live verification deferred; trying the next available tool.`));
                        continue;
                    }
                    throw new PtbkError('The project could not be named.', {
                        kind: 'internal',
                        phase: 'project naming',
                        harness: id,
                        reason: errorMessage(error),
                        effect: 'Nothing was created and nothing was started.',
                        next: ['Run `ptbk init` again.'],
                    });
                }
            }
            state.proposal = { key, ...proposal };
            state.title = proposal.title;
            state.folderChosen = false;
        }
        // Only a new child folder named by the wizard is renamed; an explicitly selected directory never is.
        if (state.folderEditable && !state.folderChosen) state.root = join(dirname(state.root), await freeProjectFolder(dirname(state.root), state.proposal.folder));
    };

    /**
     * Predicts which later steps apply once the destination is known, so `Step X of Y` settles early; each step still
     * corrects its own applicability (a step that turns out to need input is always counted).
     */
    const predictPath = async (): Promise<void> => {
        if (!interactive) return;
        const destination = projectAt(state.root);
        const raw = await savedConfiguration(state.root);
        const local = await inspectLocalInstallation(state.root);
        const saved = await loadSettings(destination, { env: context.env }).catch(() => undefined);
        const remembered = ((raw.initialized ?? {}) as { installation?: string }).installation === 'global';
        steps.set('installation', !(local.usable || local.declaredIn || option<string>(context, 'installation') || remembered));
        steps.set('harnesses', !(option<string[]>(context, 'harness') || flag(context, 'no-harness') || (!interactive && saved && enabledHarnesses(saved).length)));
        steps.set('browser', !(hasBrowserTool(raw) || option<string>(context, 'browser-profile')));
        const tracesSaved = ['traces.isCommitted', 'traces.isVideoIgnored', 'traces.isVideoRecordingEnabled'].every((key) => typeof getPath(raw, key) === 'boolean');
        const tracesFlagged = flag(context, 'commit-traces') !== undefined && flag(context, 'ignore-trace-videos') !== undefined && flag(context, 'record-video') !== undefined;
        steps.set('traces', !(tracesSaved || tracesFlagged));
        steps.set('wallet', !(await pathExists(join(destination.runtime.root, 'encryption', 'project.json'))));
        steps.set('autonomy', getPath(raw, 'decisionAutonomy.mode') === undefined && !option<string>(context, 'autonomy'));
        steps.set('sync', !(typeof raw.isAutoSync === 'boolean' || flag(context, 'auto-sync') !== undefined || flag(context, 'auto-pull') || flag(context, 'auto-push')));
    };

    /** The explicit local setup route applies both to the preview and to its preparation. */
    const localSetupChoices = () => {
        const runtimeFlag = option<string>(context, 'local-runtime')?.trim().toUpperCase().replace(/[\s-]+/g, '_');
        if (runtimeFlag && !INFERENCE_RUNTIME_VARIANTS.includes(runtimeFlag as InferenceRuntimeVariant)) throw usageError(`--local-runtime expects ${INFERENCE_RUNTIME_VARIANTS.join(' or ')}.`, 'init');
        return { ...(runtimeFlag ? { runtime: runtimeFlag as InferenceRuntimeVariant } : {}), ...(option<string>(context, 'local-model') ? { model: option<string>(context, 'local-model')! } : {}), ...(option<string>(context, 'local-endpoint') ? { endpoint: option<string>(context, 'local-endpoint')! } : {}) };
    };

    /**
     * Prepares the Local models choice through the shared local setup (the same journey as `ptbk tool setup-local`):
     * discover, recommend, install/start/download with consent and progress, and verify through the exact local route.
     * Host prerequisites happen before the final confirmation and are not undone by cancelling init; project records
     * are written only by the final setup transaction. A ready preparation is reused after Back.
     */
    const prepareOneLocalModel = async (tools: readonly ToolRecord[], choices: LocalSetupChoices, previouslyDownloaded?: boolean): Promise<LocalSetupResult | undefined> => {
        say(style.muted(`Discovering local model support on this computer${marks.ellipsis}`));
        const discover = async (): Promise<LocalSetupPlan> => planLocalSetup(await discoverLocalSetup(context.env, tools, { ...(choices.endpoint ? { endpoint: choices.endpoint } : {}), ...(choices.runtime ? { runtime: choices.runtime } : {}) }), tools, choices);
        let plan = await discover();
        // The local connection needs the harness executable (shared, global), not its hosted login.
        const plugin = harnessPlugin(harnessPluginId(plan.harness))!;
        if (needsHarnessInstallation(await plugin.inspect({ projectRoot: await nearestExisting(state.root), env: context.env }).catch(() => undefined))) {
            let install = flag(context, 'install-harnesses') !== false;
            if (interactive && flag(context, 'install-harnesses') === undefined && !(process.platform === 'win32' && plugin.id === 'claude-code')) {
                shown.add('harnesses');
                install = answered(await confirm(terminal, { frame: frame('harnesses', 'Local models need a harness'), question: `Local models run through ${plugin.displayName}, which is not installed. Install it globally${plugin.npmPackage ? ` (npm install --global ${plugin.npmPackage})` : ''}? No cloud login is needed for local use.`, defaultYes: true }));
            }
            if (install) {
                say(`Installing ${plugin.displayName}${marks.ellipsis}`);
                const result = await installHarness(plugin, { projectRoot: await nearestExisting(state.root), env: context.env }, (line) => terminal.pretty && terminal.write(style.muted(`    ${line}\n`)));
                say(`${result.outcome === 'installed' ? style.success(marks.ok) : style.error(marks.fail)} ${result.diagnostic}`);
                if (result.outcome === 'installed') changed.push(`Installed ${plugin.displayName} globally`);
                plan = await discover();
            }
        }
        for (const line of describeLocalPlan(plan)) say(`  ${line}`);
        for (const note of plan.notes) say(style.muted(`  ${note}`));
        const failed = (summary: string, result?: LocalSetupResult): undefined => {
            state.local = { plan, ...(result ? { result } : {}) };
            state.checks.set(LOCAL_MODELS, { ok: false, summary, durationMs: result?.check?.durationMs ?? 0 });
            say(`${style.error(marks.fail)} Local models: ${summary}`);
            return undefined;
        };
        if (previouslyDownloaded === false && plan.steps.download) return failed('The previously downloaded model is missing. Review its updated disk requirement.');
        if (plan.problems.length) return failed(plan.problems.join(' '));
        // Noninteractively, selecting local models (--harness local-models) is the decision to prepare them.
        if (interactive && (plan.steps.install || plan.steps.start || plan.steps.download)) {
            shown.add('harnesses');
            const accepted = answered(await confirm(terminal, { frame: frame('harnesses', 'Local models'), question: 'Prepare local models as described? (shared on this computer; cancelling init does not undo it)', defaultYes: true }));
            if (!accepted) return failed('Not prepared (declined).');
        }
        let lastStage = '';
        let lastPercent = -5;
        const result = await prepareLocalSetup(context.env, plan, {
            accepted: true,
            interactive,
            onProgress: (progress) => {
                const percent = progress.totalBytes ? Math.floor(((progress.completedBytes ?? 0) / progress.totalBytes) * 100) : undefined;
                if (progress.stage !== lastStage) say(style.muted(`${marks.arrow} ${progress.message}`));
                else if (percent !== undefined && percent >= lastPercent + 5) say(style.muted(`    ${percent}%`));
                if (percent !== undefined && percent >= lastPercent + 5) lastPercent = percent;
                lastStage = progress.stage;
            },
        });
        for (const step of result.completed) say(style.muted(`  ${marks.ok} ${step}`));
        for (const capability of result.capabilities) say(style.muted(`  ${capability.outcome === 'supported' ? marks.ok : capability.outcome === 'failed' ? marks.warn : '?'} ${capability.name}: ${capability.summary}`));
        if (result.status !== 'ready') return failed(result.summary, result);
        state.local = { plan, result };
        state.checks.set(LOCAL_MODELS, result.check!);
        say(`${style.success(marks.ok)} Local models: ${result.summary}`);
        return result;
    };

    /** The Console and paired browser choose from the same host-discovered model options. */
    const setUpLocalModels = async (tools: readonly ToolRecord[], discovered?: HarnessDiscovery): Promise<void> => {
        if (state.local?.result?.status === 'ready') return;
        const choices = localSetupChoices();
        if (!interactive || choices.model) {
            await prepareOneLocalModel(tools, choices, options.prepared?.localDownload);
            return;
        }
        const discovery = discovered ?? await discoverHarnessChoices(context.env, tools, choices);
        for (;;) {
            const picker = localModelChoices(discovery, state.localSelections);
            const selected = answered(await selectMany(terminal, {
                frame: frame('harnesses', 'Choose local models on the engine host'),
                question: 'Which local models should this project use?',
                choices: picker.choices.filter((item) => choices.runtime !== 'LM_STUDIO' || item.id !== CUSTOM_LOCAL_MODELS)
                    .map((item) => ({ value: item.id, label: item.label, description: item.description ?? undefined, featured: item.featured })),
                initial: picker.initial,
                minimum: 1,
            }));
            const entries = localModelOptions(discovery, state.localSelections);
            const selections = new Map(entries.filter((item) => selected.includes(localModelChoiceId(item.selection)))
                .map((item) => [localModelChoiceId(item.selection), item.selection]));
            if (selected.includes(CUSTOM_LOCAL_MODELS)) {
                const text = answered(await inputLine(terminal, {
                    frame: frame('harnesses', 'Add Ollama models'),
                    question: 'Enter local Ollama model names or tags, separated by commas:',
                    validate: (value) => customOllamaModels(value) ? undefined : 'Enter valid local model names, not cloud tags or URLs.',
                }));
                for (const model of customOllamaModels(text) ?? []) {
                    const item: LocalModelSelection = entries.find((entry) => entry.selection.runtime === 'OLLAMA' && entry.selection.model.toLowerCase() === model.toLowerCase())?.selection
                        ?? { runtime: 'OLLAMA', model, download: true };
                    selections.set(localModelChoiceId(item), item);
                }
            }
            state.localSelections = [...selections.values()];
            const disk = discovery.hardware?.freeDiskBytes;
            const estimate = estimatedSelectedDownload(state.localSelections);
            if (selections.size > MAX_LOCAL_MODEL_SELECTIONS || (disk !== undefined && estimate.bytes * 1.1 > disk)) {
                say(selections.size > MAX_LOCAL_MODEL_SELECTIONS ? 'Select up to ' + MAX_LOCAL_MODEL_SELECTIONS + ' local models now.'
                    : 'The selected models need about ' + formatBytes(estimate.bytes) + ' before overhead. The engine host has ' + formatBytes(disk) + ' available.');
                continue;
            }
            const ready: LocalSetupResult[] = [];
            for (const selection of selections.values()) {
                const result = await prepareOneLocalModel(tools, {
                    ...choices, ...selection,
                    ...(selection.runtime === 'LM_STUDIO' && state.localSelections.some((item) => item.runtime === 'OLLAMA') ? { connectionName: 'codex-lm-studio-local' } : {}),
                }, selection.download);
                if (result) ready.push(result);
            }
            const result = combineLocalSetupResults(ready);
            if (result?.check) {
                state.local = { plan: result.plan, result };
                state.checks.set(LOCAL_MODELS, result.check);
            }
            return;
        }
    };

    /**
     * A real functional check of each selected hosted harness. A recognized temporary restriction is accepted as
     * configured, not verified; app onboarding's saved evidence avoids a second provider call during publication.
     */
    const checkHarnesses = async (selected: readonly string[]): Promise<boolean> => {
        for (const id of selected) {
            const previous = state.checks.get(id);
            if (previous?.ok || previous?.availability) continue;
            const plugin = harnessPlugin(id)!;
            const inspection = state.inspections.get(id);
            const prepared = options.prepared?.deferredHarnesses?.[id];
            let check: FunctionalCheck;
            if (prepared) check = { ok: false, summary: prepared.summary, availability: prepared.availability, durationMs: 0 };
            else if (!inspection?.installed || !inspection.usable) {
                const availability = inspection?.installed && inspection.authenticated !== false && inspection.problem === 'error'
                    ? availabilityFromFailure(inspection.summary) : undefined;
                check = { ok: false, summary: inspection?.summary ?? 'Not inspected.', ...(availability ? { availability } : {}), durationMs: 0 };
            } else {
                say(style.muted(`Testing ${plugin.displayName} with a real request${marks.ellipsis}`));
                check = await functionalCheck(await preparatoryCall(id));
            }
            state.checks.set(id, check);
            if (check.availability && !prepared) {
                const tool = setupTool(plugin);
                recordHarnessAvailability({ projectRoot: state.root, tool, env: instanceEnvironment(plugin, tool, apiHarnesses?.get(id)?.credential, context.env) }, check.availability);
            }
            say(`${check.ok ? style.success(marks.ok) : check.availability ? style.warning(marks.warn) : style.error(marks.fail)} ${plugin.displayName}: ${check.availability ? 'Configured; live verification deferred. ' : ''}${check.summary}`);
        }
        return selected.some((id) => state.checks.get(id)?.ok || state.checks.get(id)?.availability);
    };

    /**
     * Installs, logs in and updates selected harnesses (interactive sub-steps of the Harnesses step).
     */
    const setUpHarnesses = async (selected: string[]): Promise<void> => {
        const projectRoot = await nearestExisting(state.root);
        const place = loginLocation(context.env);
        for (const id of [...selected]) {
            const plugin = harnessPlugin(id)!;
            const tool = setupTool(plugin);
            const credential = apiHarnesses?.get(id)?.credential;
            const context2 = { projectRoot, env: instanceEnvironment(plugin, tool, credential, context.env), tool };
            // The same instance as the background service will see it after detachment or reboot.
            const service = { projectRoot, env: instanceEnvironment(plugin, tool, credential, persistentServiceEnvironment(context.env)), tool };
            const setupContext = process.platform === 'win32' ? service : context2;
            let inspection = await plugin.inspect(setupContext);
            if (needsHarnessInstallation(inspection)) {
                const automaticClaude = process.platform === 'win32' && plugin.id === 'claude-code';
                let install = automaticClaude ? flag(context, 'install-harnesses') !== false : flag(context, 'install-harnesses') === true;
                if (interactive && flag(context, 'install-harnesses') === undefined && !automaticClaude) {
                    shown.add('harnesses');
                    install = answered(await confirm(terminal, { frame: frame('harnesses', `${plugin.displayName} is missing`), question: `${plugin.displayName} is not installed. Install it globally${plugin.npmPackage ? ` (npm install --global ${plugin.npmPackage})` : ''}?`, defaultYes: true }));
                }
                if (install) {
                    say(`Installing ${plugin.displayName}…`);
                    const result = await installHarness(plugin, context2, (line) => terminal.pretty && terminal.write(style.muted(`    ${line}\n`)));
                    say(`${result.outcome === 'installed' ? style.success(marks.ok) : style.error(marks.fail)} ${result.diagnostic}`);
                    if (result.outcome === 'installed') changed.push(`Installed ${plugin.displayName} globally`);
                    inspection = await plugin.inspect(setupContext);
                }
            }
            // A sign-in only this terminal can see (or an executable the service cannot find) is not readiness.
            let serviceProblem = await serviceProblemOf(plugin, inspection, service);
            const deferred = options.prepared?.deferredHarnesses?.[id];
            const serviceTemporary = inspection.installed && inspection.authenticated !== false && serviceProblem
                && !serviceProblem.summary.includes('does not see this sign-in') ? availabilityFromFailure(serviceProblem.summary) : undefined;
            if (interactive && tool.authentication === 'NATIVE' && !deferred && !serviceTemporary) {
                const signIn = await attendHarnessSignIn(terminal, {
                    plugin,
                    context: setupContext,
                    service,
                    place,
                    inspection,
                    serviceProblem,
                    frame: () => frame('harnesses', `${plugin.displayName} needs a login`, 'waiting-user'),
                    exits: [
                        { value: 'remove', label: `Remove ${plugin.displayName} from the selection` },
                        { value: 'defer', label: 'Defer (setup stays incomplete)' },
                    ],
                    say,
                    onPrompt: () => shown.add('harnesses'),
                });
                if (signIn.exit === CANCELLED) answered(CANCELLED);
                if (signIn.exit === 'remove') {
                    selected.splice(selected.indexOf(id), 1);
                    continue;
                }
                ({ inspection, serviceProblem } = signIn);
            }
            // Incomplete readiness keeps its reason for the completion summary and a later retry.
            if (serviceProblem) inspection = { ...inspection, usable: false, summary: `Signed in, but ${serviceProblem.summary}.`, problem: 'error', nextAction: serviceProblem.nextAction };
            state.inspections.set(id, inspection);
        }
        const context2 = { projectRoot, env: context.env };
        const outdated: Array<{ plugin: HarnessPlugin; inspection: HarnessInspection; current?: string; latest?: string }> = [];
        const canDecideUpdates = interactive || option<string>(context, 'update-harnesses') === 'update';
        for (const id of canDecideUpdates ? selected : []) {
            const inspection = state.inspections.get(id);
            if (!inspection?.installed) continue;
            const plugin = harnessPlugin(id)!;
            const version = await checkHarnessVersion(plugin, inspection, context2);
            if (version.outcome === 'outdated') outdated.push({ plugin, inspection, current: version.current, latest: version.latest });
        }
        if (!outdated.length) return;
        let toUpdate: typeof outdated = [];
        const decision = option<string>(context, 'update-harnesses');
        if (decision === 'update') toUpdate = outdated;
        else if (decision === undefined && interactive) {
            shown.add('harnesses');
            if (outdated.length === 1) {
                const item = outdated[0]!;
                if (answered(await confirm(terminal, { frame: frame('harnesses', 'a harness update is available'), question: `${item.plugin.displayName} ${item.current} is outdated (${item.latest} available; shared global installation). Update it?`, defaultYes: true }))) toUpdate = outdated;
            } else {
                const choice = answered(
                    await selectOne(terminal, {
                        frame: frame('harnesses', 'harness updates are available'),
                        question: `${outdated.length} selected harnesses are outdated (${outdated.map((item) => `${item.plugin.displayName} ${item.current} → ${item.latest}`).join(', ')}).`,
                        choices: [
                            { value: 'keep', label: 'Keep current versions' },
                            { value: 'all', label: 'Update all outdated selected harnesses' },
                            { value: 'choose', label: 'Choose individually' },
                        ],
                        defaultValue: 'keep',
                    }),
                );
                if (choice === 'all') toUpdate = outdated;
                else if (choice === 'choose') {
                    const ids = answered(await selectMany(terminal, { frame: frame('harnesses'), question: 'Update which harnesses?', choices: outdated.map((item) => ({ value: item.plugin.id, label: `${item.plugin.displayName} ${item.current} → ${item.latest}` })), initial: [] }));
                    toUpdate = outdated.filter((item) => ids.includes(item.plugin.id));
                }
            }
        }
        for (const item of toUpdate) {
            say(`Updating ${item.plugin.displayName}…`);
            const result = await updateHarness(item.plugin, item.inspection, context2);
            say(`${result.outcome === 'updated' || result.outcome === 'current' ? style.success(marks.ok) : style.warning(marks.warn)} ${result.diagnostic}`);
            if (result.outcome === 'updated') {
                changed.push(result.diagnostic);
                state.checks.delete(item.plugin.id);
            }
            // Updating may change both capabilities and native account discovery. Keep the next functional check
            // bound to the executable and service context that will actually run the project.
            const tool = setupTool(item.plugin);
            const credential = apiHarnesses?.get(item.plugin.id)?.credential;
            const service = { projectRoot, env: instanceEnvironment(item.plugin, tool, credential, persistentServiceEnvironment(context.env)), tool };
            const inspection = await item.plugin.inspect(process.platform === 'win32' ? service : { projectRoot, env: instanceEnvironment(item.plugin, tool, credential, context.env), tool });
            const problem = await serviceProblemOf(item.plugin, inspection, service);
            state.inspections.set(item.plugin.id, problem ? { ...inspection, usable: false, summary: problem.summary, problem: 'error', nextAction: problem.nextAction } : inspection);
        }
        for (const item of outdated.filter((candidate) => !toUpdate.includes(candidate))) alreadyReady.push(`${item.plugin.displayName} kept at ${item.current}`);
    };

    // Questions, with Esc going back to the previous screen.
    const order: StepId[] = ['intent', 'update', 'destination', 'installation', 'harnesses', 'browser', 'traces', 'wallet', 'autonomy', 'sync', 'review'];
    for (let index = 0; index < order.length; ) {
        const id = order[index]!;
        // Named after the destination folder, which the destination step may change.
        context.terminal.title.set({ project: basename(state.root), mode: options.fromStart ? 'Setup' : 'Init' });
        try {
            await stepFunctions[id]();
            index++;
        } catch (error) {
            if (error instanceof EngineUpdated) return { outcome: 'updated-engine', changed: [error.message], alreadyReady, unresolved, notes };
            if (!(error instanceof WizardBack)) throw error;
            let previous = index - 1;
            while (previous >= 0 && !shown.has(order[previous]!)) previous--;
            if (previous < 0) throw new WizardCancelled('back from the first question');
            index = previous;
        }
    }
    if (missingDecisions.length) {
        throw new PtbkError('Initialization needs decisions that were not supplied.', {
            kind: 'incomplete',
            project: state.root,
            reason: missingDecisions.map((decision) => `missing ${decision}`).join('\n'),
            effect: 'Nothing was changed.',
            next: ['Supply the listed flags, or run `ptbk init` in an interactive terminal.'],
        });
    }

    // ── Apply technical setup (no more questions) ────────────────────────────
    if (interactive && terminal.pretty) terminal.write(`\n${style.muted(state.newProject ? 'Creating the project…' : 'Applying the setup…')}\n`);
    let root = state.root;
    const fresh = !(await isDirectory(root)) || (await isFreshDirectory(root));
    // Directories this init creates (e.g. the shared projects folder and the new project in it): under sudo they are
    // handed over to the original user afterwards.
    const createdDirectories = await missingDirectories(root);
    const createdPaths: string[] = [];
    const parentChanges: string[] = [];
    if (state.nested) {
        const prepared = await prepareNestedChild({ parentRoot: state.nested.parentRoot, childRoot: root, strategy: state.nested.strategy, submoduleUrl: state.nested.url });
        parentChanges.push(...prepared.parentChanges);
        changed.push(`Child repository created (${state.nested.strategy === 'ignored' ? 'ignored by the parent' : 'to be registered as a submodule'})`);
    }
    const repository = await ensureGitRepository(root);
    // Use the canonical form Git reports (symlinked temp folders, Windows short names).
    root = canonicalPath(root);
    let project = projectAt(root);
    if (repository.created) changed.push('Git repository initialized');
    else alreadyReady.push(`Git repository ${repository.repositoryRoot}`);
    // Required configuration evolution of an existing project is its own committed pass, before any setup write.
    if (await pathExists(project.configPath)) {
        const maintenance = await maintainProjectConfiguration(project, { commit, env: context.env });
        if (maintenance.migrated) changed.push(`Migrated ptbk.json from ${maintenance.migrated.from} to ${maintenance.migrated.to}${maintenance.migrated.commit ? ` (${maintenance.migrated.commit.slice(0, 8)})` : ''}`);
        if (maintenance.normalized) changed.push(`Normalized ptbk.json spelling${maintenance.normalized.commit ? ` (${maintenance.normalized.commit.slice(0, 8)})` : ''}`);
    }
    const configBefore = (await pathExists(project.configPath)) ? await loadSettings(project, { env: context.env }) : undefined;
    const savedCheck: string | undefined = configBefore ? (setting<string | null | undefined>(configBefore, 'execution.check') ?? undefined) : undefined;
    const installation = state.installation ?? 'existing';
    if (installation === 'existing') {
        const local = await inspectLocalInstallation(root);
        if (local.usable) alreadyReady.push(`ptbk ${local.installedVersion} installed locally (${local.declaredIn})`);
    }
    const selected = (state.selected ?? []).filter((id) => id !== LOCAL_MODELS);
    if (state.local) {
        const result = state.local.result;
        if (result?.status === 'ready') alreadyReady.push(`Local models: ${result.summary}`);
        else notes.push(`Local models were not prepared: ${result?.summary ?? state.checks.get(LOCAL_MODELS)?.summary ?? 'not checked'} → \`ptbk tool setup-local\` adds them later`);
        if (result?.completed.length) notes.push(`Prepared on this computer (shared, kept): ${result.completed.join(' ')}`);
        if (result?.status === 'ready') notes.push(...result.pending);
    }
    for (const id of selected) {
        const plugin = harnessPlugin(id)!;
        const inspection = state.inspections.get(id);
        const check = state.checks.get(id);
        // A tested harness reports its real check; a failed additional one is identified without blocking the working one.
        if (check?.ok) alreadyReady.push(`${plugin.displayName}: ${check.summary}`);
        else if (check?.availability) notes.push(`${plugin.displayName}: configured; live verification deferred. ${check.summary}`);
        else if (check) notes.push(`${plugin.displayName} did not pass its real functional check: ${check.summary}${inspection?.nextAction ? ` → ${inspection.nextAction}` : ''}`);
        else if (inspection?.usable) alreadyReady.push(`${plugin.displayName}: ${inspection.summary}`);
        else unresolved.push(`${plugin.displayName}: ${inspection?.summary ?? 'not inspected'}${inspection?.nextAction ? ` → ${inspection.nextAction}` : ''}`);
    }
    if (!embeddedHarness && !selected.length && state.local?.result?.status !== 'ready' && !(configBefore && enabledHarnesses(configBefore).length)) notes.push('No harness is selected: the agenda runs but waits for tools until one is added (`ptbk tool add HARNESS …`).');

    const tasksDirectory = configBefore ? setting<string>(configBefore, 'paths.tasks') : 'tasks';
    const agentsDirectory = configBefore ? setting<string>(configBefore, 'paths.agents') : 'agents';
    const tracePolicy = state.traces ?? { commit: false, ignoreVideos: true, recordVideo: false };
    const createdManifest = installation === 'local' && !(await pathExists(join(root, 'package.json')));
    // Runtime state and local secrets stay ignored independently of every trace choice.
    const ignore = await ensureRuntimeIgnore(root, [...(createdManifest || (await pathExists(join(root, 'node_modules'))) ? ['node_modules/'] : []), '.env']);
    if (apiHarnesses?.size) {
        const credentials = selected.flatMap((id) => {
            const credential = apiHarnesses.get(id)?.credential;
            return credential ? [{ kind: 'set' as const, name: credential.name, value: credential.value }] : [];
        });
        await editDotEnv(root, credentials, { reason: 'Approved provider keys from engine setup', operation: 'init' });
    }
    if (ignore) createdPaths.push(ignore);
    const savedPolicy = configBefore ? { commit: setting<boolean>(configBefore, 'traces.isCommitted'), ignoreVideos: setting<boolean>(configBefore, 'traces.isVideoIgnored') } : undefined;
    const traceIgnore = await ensureTraceIgnoreRules(root, savedPolicy && configBefore?.interpreted.traces ? savedPolicy : tracePolicy);
    if (traceIgnore) createdPaths.push(traceIgnore);
    // Default roles first: a missing Chatter's initial TURN TO covers the completed role set. They are the useful
    // boilerplate of a blank start; a supplied intent gets relevant specialists from the ordinary first task instead
    // of sample roles. Existing user-owned agents are never touched.
    if (!state.intent || blankIntent(state.intent.segments)) for (const path of await ensureDefaultRoles(root, agentsDirectory)) createdPaths.push(path);
    // Router starts directly runnable: the first selected harness that passed its real check, with its plugin's coded
    // defaults.
    const routerModel = async (): Promise<string | undefined> => {
        // The first working selection in selection order; a prepared local route gives a hard-local concrete MODEL.
        const firstWorking = (state.selected ?? []).find((candidate) => state.checks.get(candidate)?.ok);
        const localPlan = state.local?.result?.status === 'ready' ? state.local.plan : undefined;
        if (firstWorking === LOCAL_MODELS && localPlan?.model) return formatModelRow({ harness: localPlan.harness, model: localPlan.model, ...(localPlan.combination?.defaultThinkingLevel ? { thinking: localPlan.combination.defaultThinkingLevel } : {}), runtime: 'local' });
        const id = selected.find((candidate) => state.checks.get(candidate)?.ok)
            ?? selected.find((candidate) => state.inspections.get(candidate)?.usable)
            ?? selected[0]
            ?? (configBefore ? enabledHarnesses(configBefore)[0] : undefined)
            ?? (embeddedHarness ? harnessPluginId(embeddedHarness.variant) : undefined);
        const plugin = id ? harnessPlugin(id) : undefined;
        if (!plugin) return undefined;
        const prepared = apiHarnesses?.get(plugin.id);
        const api = prepared ? plugin.setupApiKey : undefined;
        const tool = setupTool(plugin);
        const env = instanceEnvironment(plugin, tool, prepared?.credential, context.env);
        const executablePath = state.inspections.get(plugin.id)?.executablePath;
        const catalog = !api?.model && plugin.modelCatalog === 'complete' && plugin.listModels ? await plugin.listModels({ projectRoot: root, env, tool, executablePath }).catch(() => []) : [];
        const row = pluginDefaultRow(plugin, catalog, prepared ? toolRuntime(prepared.tool) : 'official');
        const checked = state.checks.get(plugin.id);
        return formatModelRow({ ...row, model: checked?.ok ? checked.model ?? row.model : api?.model ?? row.model, thinking: api?.thinkingLevel ?? row.thinking });
    };
    // The same core preparation as start: missing roles are created, clean template updates applied; conflicts stay
    // for the engine's ordinary Fixer work (init makes no project model calls).
    const cores = await prepareCoreAgents(root, agentsDirectory, { runtimeRoot: project.runtime.root, routerModel });
    createdPaths.push(...cores.created, ...cores.updated);
    for (const path of await ensureTemplates(root, tasksDirectory)) createdPaths.push(path);
    await ensureDirectory(join(root, tasksDirectory));
    await ensureDirectory(join(root, 'specs'));
    await ensureDirectory(join(root, 'traces'));
    if (fresh && !(await pathExists(join(root, 'README.md')))) {
        await writeFile(join(root, 'README.md'), sampleReadme({ name: state.title ?? project.name }));
        createdPaths.push(join(root, 'README.md'));
    }

    // The user's initial input, preserved verbatim with project-local attachments.
    const newPurpose = !state.purposeRecorded && Boolean(state.intent) && !(await recordedPurpose(root));
    if (newPurpose && state.intent) {
        const specification = join(root, INITIAL_SPECIFICATION);
        const { text, files } = await materializeAttachments(state.intent.segments, { directory: join(root, INITIAL_ASSETS), projectRoot: root, link: (name) => `${INITIAL_ASSETS.split('/').pop()}/${name}` });
        await ensureDirectory(dirname(specification));
        await writeFile(specification, text, { flag: 'wx' });
        createdPaths.push(specification, ...files);
    }

    if (installation === 'local' || createdManifest) {
        if (await ensureManifest(root, project.name)) createdPaths.push(join(root, 'package.json'));
    }
    if (installation === 'local') {
        say(`Installing ptbk ${ENGINE_VERSION} into ${root}…`);
        try {
            const result = await installLocally(root, (line) => terminal.pretty && terminal.write(style.muted(`    ${line}\n`)), context.env);
            if (result.changed) {
                changed.push(`Installed ptbk ${result.version} locally`);
                createdPaths.push(join(root, 'package.json'));
                for (const lock of ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']) if (await pathExists(join(root, lock))) createdPaths.push(join(root, lock));
            }
        } catch (error) {
            unresolved.push(`Local installation: ${errorMessage(error)}`);
        }
    } else if (installation === 'global') {
        const global = await verifyGlobalAvailability(context.env);
        if (global.available) alreadyReady.push(global.note);
        else notes.push(global.note);
    }
    // No check question: a real existing check is kept (even a failing one: that is ordinary repair work); a supplied
    // --check fills a missing one; otherwise the explicit informational placeholder records that validation is absent.
    const suppliedCheck = option<string>(context, 'check');
    let check = savedCheck;
    let saveCheck: string | undefined;
    if (savedCheck !== undefined) {
        if (isCheckPlaceholder(savedCheck)) notes.push('Real automated validation is not configured yet (execution.check holds the informational placeholder).');
        else {
            const validation = await validateCheckCommand(root, savedCheck, context.env);
            if (validation.ok) alreadyReady.push(`Check: ${savedCheck}`);
            else notes.push(`The configured check \`${savedCheck}\` is kept but does not look runnable (${validation.reason}); it is repaired through ordinary work, never replaced by the placeholder.`);
        }
        if (suppliedCheck && suppliedCheck !== savedCheck) notes.push(`Check override for this run only: ${suppliedCheck}`);
    } else if (suppliedCheck) {
        saveCheck = suppliedCheck;
        const validation = await validateCheckCommand(root, suppliedCheck, context.env);
        if (!validation.ok) notes.push(`The supplied check \`${suppliedCheck}\` does not look runnable yet (${validation.reason}).`);
        changed.push(`Check: ${suppliedCheck}`);
    } else {
        saveCheck = CHECK_PLACEHOLDER;
        changed.push('Check: informational placeholder (real automated validation is not configured)');
    }
    if (flag(context, 'defer-check')) notes.push('--defer-check is no longer needed: init does not ask for a check.');
    if (saveCheck !== undefined) check = saveCheck;
    const instructions = await ensureProjectInstructions(root, project.name, check);
    if (instructions) createdPaths.push(instructions);

    // ptbk.json in one write: settings, the simple initial tools (through the shared tool operations), synchronization
    // choice and the initialization marker. A new configuration records the running engine version.
    const file = await readProjectConfigFile(project);
    const timeZone = setting<string>(await loadSettings(project, { env: context.env }), 'timezone');
    const config = canonicalizeConfig(file.raw).raw;
    const suggestedLanguage = options.prepared ? options.prepared.projectLanguage : state.proposal?.projectLanguage;
    const proposedLanguage = config.language === undefined && newPurpose
        ? suggestedLanguage === undefined
            ? await inferProjectLanguage((state.intent?.segments ?? []).flatMap((segment) => segment.type === 'text' ? [segment.text] : []).join('\n')).catch(() => undefined)
            : suggestedLanguage
        : undefined;
    const language = projectLanguageOf(config) ?? proposedLanguage ?? undefined;
    const marker = (file.raw.initialized ?? {}) as { starterTask?: string; installation?: string; engineVersion?: string };
    let firstTask: InitResult['firstTask'];
    const tasksRoot = join(root, tasksDirectory);
    if (newPurpose && !marker.starterTask && !(await hasFirstTask({ root, tasksDirectory, timeZone }))) {
        const blank = blankIntent(state.intent?.segments ?? []);
        const specification = join(root, INITIAL_SPECIFICATION);
        const draftPath = await newTaskPath(tasksRoot, blank ? 'review initialized project' : 'transform project', Date.now(), timeZone);
        const link = relative(dirname(draftPath), specification).split(sep).join('/');
        const content = bootstrapTask({ blank, specificationLink: link, language });
        // A generated name: the readable title plus creation date/time, distinct from every Book of the project.
        const title = generatedName(content.title, { taken: (await BookIndex.load(root, { agents: agentsDirectory, tasks: tasksDirectory })).names(), timeZone });
        await writeFile(draftPath, renderTaskBook({ title, description: content.description, commitments: ['TASK AGENT @Expert', 'TASK ORIGIN initialization'] }), { flag: 'wx' });
        createdPaths.push(draftPath);
        firstTask = { title, path: draftPath };
    }
    const raw = structuredClone(file.raw) as Record<string, unknown>;
    if (!file.exists) raw.promptbookVersion = ENGINE_VERSION;
    const set = (key: string, value: unknown): void => setPath(raw, key, serializeSettingValue(SETTING_SPEC_BY_KEY.get(key)!, value));
    if (saveCheck !== undefined) set('execution.check', saveCheck);
    if (proposedLanguage !== undefined) {
        set('language', proposedLanguage?.tag ?? null);
        if (proposedLanguage?.translations) raw.initialized = { ...(raw.initialized as object | undefined), projectLanguage: proposedLanguage };
    }
    for (const [key, value] of [
        ['traces.isCommitted', tracePolicy.commit],
        ['traces.isVideoIgnored', tracePolicy.ignoreVideos],
        ['traces.isVideoRecordingEnabled', tracePolicy.recordVideo],
    ] as const) {
        if (getPath(raw, key) === undefined) set(key, value);
    }
    if (state.autonomy && (getPath(raw, 'decisionAutonomy.mode') === undefined || option<string>(context, 'autonomy'))) set('decisionAutonomy.mode', state.autonomy);
    if (state.sync && (!state.sync.reused || raw.isAutoSync === undefined)) raw.isAutoSync = state.sync.enabled;
    const existingTools = Array.isArray(raw.tools) ? (raw.tools as unknown[]) : [];
    const typedTools = interpretConfig({ raw, exists: true, diagnostics: [] }).tools;
    const operations: ToolOperation[] = [];
    // One simple browser from the familiar picker; advanced profiles/accounts are managed later.
    const browserProfile = profileFromSpelling(state.browserProfile ?? 'global');
    const firstBrowser = typedTools.find((tool): tool is BrowserToolRecord => tool.type === 'BROWSER');
    if (!firstBrowser && !embeddedHarness) {
        operations.push({ kind: 'add', tool: { type: 'BROWSER', variant: 'CHROME', name: MIGRATED_BROWSER_NAME, profileSource: browserProfile.source, ...(browserProfile.path ? { profilePath: browserProfile.path } : {}), isHeadless: (state.browserMode ?? 'headless') !== 'headful' } });
    } else if (firstBrowser && (option<string>(context, 'browser-profile') !== undefined || option<string>(context, 'browser-mode') !== undefined)) {
        operations.push({ kind: 'modify', name: firstBrowser.name, changes: { ...(option<string>(context, 'browser-profile') !== undefined ? { profileSource: browserProfile.source, profilePath: browserProfile.path ?? null } : {}), ...(option<string>(context, 'browser-mode') !== undefined ? { isHeadless: state.browserMode !== 'headful' } : {}) } });
    }
    if (embeddedHarness && !typedTools.some((tool) => tool.name === embeddedHarness.name)) {
        operations.push({ kind: 'add', tool: embeddedHarness });
    }
    // Keep existing instances and the authentication explicitly chosen in engine setup. Paired onboarding also gives us
    // the still-selected incomplete hosted routes, for the configuration only, not for another install or real check.
    for (const id of options.prepared?.selectedHostedHarnesses ?? selected) {
        const incomplete = options.prepared?.incompleteHarnesses?.get(id);
        if (!selected.includes(id) && !incomplete) continue;
        const variant = harnessVariantOf(id)!;
        const instances = typedTools.filter((tool): tool is HarnessToolRecord => tool.type === 'HARNESS' && tool.variant === variant);
        if (!instances.length) {
            const prepared = apiHarnesses?.get(id);
            const name = typedTools.some((tool) => tool.name === id) ? id + (prepared || incomplete?.authentication === 'API_KEY' ? '-api' : '-native') : id;
            operations.push({ kind: 'add', tool: prepared ? { ...prepared.tool, name, apiKeyEnv: prepared.credential.name } : { ...(incomplete ?? setupTool(harnessPlugin(id)!)), name } });
        } else if (!instances.some((tool) => tool.isEnabled)) operations.push({ kind: 'enable', name: instances[0]!.name });
    }
    // Local models: the runtime and its credential-free connection prepared and verified in the harness step.
    if (state.local?.result?.status === 'ready') for (const draft of state.local.plan.drafts) if (!typedTools.some((tool) => tool.name === draft.name)) operations.push({ kind: 'add', tool: draft });
    // Only a new configuration gets the default desktop record here. Existing configurations use the versioned
    // migration, so rerunning init cannot resurrect a deliberately removed or disabled desktop tool.
    if (!file.exists && !typedTools.some((tool) => tool.type === 'COMPUTER_CONTROL')) {
        const taken = new Set(existingTools.flatMap((tool) => tool && typeof tool === 'object' && typeof (tool as Record<string, unknown>).name === 'string' ? [(tool as Record<string, unknown>).name as string] : []));
        let name = 'computer-control';
        for (let suffix = 2; taken.has(name); suffix++) name = `computer-control-${suffix}`;
        operations.push({ kind: 'add', tool: { type: 'COMPUTER_CONTROL', variant: 'NATIVE', name } });
    }
    const configured = operations.length ? applyToolOperationsToConfig({ ...raw, tools: existingTools }, operations) : canonicalizeConfig(raw).raw;
    const effectiveInstallation = installation === 'existing' ? (marker.installation ?? 'local') : installation;
    if (firstTask || !marker.engineVersion || marker.installation !== effectiveInstallation) {
        configured.initialized = { ...(configured.initialized as object | undefined), engineVersion: marker.engineVersion ?? ENGINE_VERSION, ...(firstTask ? { starterTask: firstTask.title } : {}), installation: effectiveInstallation };
    }
    const text = configText(configured);
    if (text !== file.text) {
        await writeFileAtomic(project.configPath, text);
        createdPaths.push(project.configPath);
    }
    for (const operation of operations) {
        if (operation.kind === 'add') changed.push(`Tool ${operation.tool.name} (${operation.tool.type} ${operation.tool.variant})`);
        else if (operation.kind === 'add-together') for (const tool of operation.tools) changed.push(`Tool ${tool.name} (${tool.type} ${tool.variant})`);
        else changed.push(`Tool ${operation.name}: ${operation.kind}`);
    }
    for (const path of createdPaths) {
        const label = toProjectRelative(root, path);
        if (!changed.includes(label)) changed.push(label);
    }

    // Commit authorized setup artifacts only (never unrelated changes), with the first task's name.
    let commitSha: string | undefined;
    const uniquePaths = [...new Set(createdPaths)];
    if (uniquePaths.length) {
        if (commit) {
            try {
                const outcome = await commitPaths({
                    projectRoot: root,
                    repositoryRoot: repository.repositoryRoot,
                    paths: uniquePaths,
                    subject: prefixedSubject(configBefore ? 'Update project setup' : 'Initialize project', 'project.setup'),
                    trailers: { 'Task-Name': firstTask ? [firstTask.title] : [] },
                    temporaryDirectory: project.runtime.temporary,
                    env: context.env,
                });
                if (outcome.committed) commitSha = outcome.sha;
            } catch (error) {
                unresolved.push(`Setup commit failed: ${errorMessage(error)} → fix the cause and run \`ptbk init\` again (files are preserved)`);
            }
        } else {
            notes.push(`Setup is uncommitted (--no-commit): ${uniquePaths.map((path) => toProjectRelative(root, path)).join(', ')}. The started service keeps this no-commit policy; commit these files before an ordinary committed start.`);
        }
    }
    if (state.intent && newPurpose) await clearSetupDraft(context.cwd);
    if (state.nested?.strategy === 'submodule' && state.nested.url && commitSha) {
        try {
            parentChanges.push(...(await registerSubmodule(state.nested.parentRoot, root, state.nested.url)));
        } catch (error) {
            unresolved.push(`Submodule registration failed: ${errorMessage(error)}`);
        }
    }
    if (parentChanges.length) notes.push(`Parent repository changes left uncommitted: ${parentChanges.map((path) => toProjectRelative(state.nested!.parentRoot, path) || '.').join(', ')}`);
    if (!traceIgnore && !createdPaths.length) alreadyReady.push(`Trace policy: ${traceIgnoreLines(tracePolicy).join(' ')}`);

    // Browser setup is a separate capability: inspect every enabled browser without launching it, and keep an
    // unavailable one visible without making it an essential prerequisite of local setup, publication or start.
    for (const browserTool of interpretConfig({ raw: configured, exists: true, diagnostics: [] }).tools) {
        if (browserTool.type !== 'BROWSER' || !browserTool.isEnabled) continue;
        const browserReadiness = await inspectBrowserTool(project, browserTool, context.env);
        if (browserReadiness.usable) alreadyReady.push(`Browser ${browserTool.name}: ${browserReadiness.summary}`);
        else notes.push(`Browser ${browserTool.name}: ${browserReadiness.summary}${browserReadiness.nextAction ? ` → ${browserReadiness.nextAction}` : ''}. Only work requiring this browser is affected.`);
    }

    // Remote publication is a separate, honestly reported outcome after the committed local setup.
    let publication: PublicationOutcome | undefined;
    if (state.sync?.enabled && state.sync.choice && commitSha !== undefined && !unresolved.length) {
        say('Setting up automatic synchronization…');
        publication = await publishProject(project, repository.repositoryRoot, state.sync.choice, context.env);
        (publication.ok ? changed : notes).push(publication.ok ? publication.message : `Remote publication did not succeed: ${publication.message} Local setup is complete; synchronization stays enabled and retries in the background (or rerun \`ptbk init\`).`);
    } else if (state.sync?.enabled && state.sync.choice && !commitSha && !unresolved.length && !uniquePaths.length) {
        publication = await publishProject(project, repository.repositoryRoot, state.sync.choice, context.env);
        (publication.ok ? alreadyReady : notes).push(publication.ok ? publication.message : `Remote publication did not succeed: ${publication.message}`);
    }

    // The Wallet staged in the draft is created only now, with the words the owner already wrote down, then the selected
    // import is saved (the same protected operations as later Wallet management; no more questions).
    if (state.walletDraft) {
        const { engine, import: selection, tested } = state.walletDraft;
        try {
            engine.relocate(project);
            const outcome = await engine.confirmSetup();
            (outcome.applied ? changed : unresolved).push(outcome.applied ? 'Set up the Wallet (this computer unlocks it automatically)' : `Wallet setup: ${outcome.outcome} → set it up later on the Wallet page`);
            if (outcome.applied && selection) {
                const imported = await engine.applyImport(selection);
                (imported.applied ? changed : notes).push(`Wallet import: ${imported.outcome}`);
                for (const [label, verification] of tested ?? []) {
                    if (verification.state !== 'verified') notes.push(`The imported login "${label}" stays unverified: ${verification.reason} → see it on the Wallet page`);
                }
            }
        } catch (error) {
            unresolved.push(`Wallet: ${errorMessage(error)} → set it up or import later on the Wallet page`);
        }
        state.walletDraft = undefined;
    } else if (state.newProject && intendedUser(context.env).scope === 'direct') {
        // Paired, unattended and --no-start creation use the same Wallet as a running engine.
        // An elevated installer leaves provisioning to the service running as the project owner.
        const wallet = new WalletSubEngine({ project, env: context.env, onChange: () => undefined, log: () => undefined });
        try {
            await wallet.initialize({ provisionIfEmpty: true });
            const view = wallet.view();
            if (view.recoveryPending) changed.push('The Wallet is ready on this computer. Save its 12 words for recovery later from the local Wallet page.');
            else if (view.problem) notes.push(`Wallet: ${view.problem}`);
        } catch (error) {
            notes.push(`Wallet: ${errorMessage(error)}`);
        }
    }
    await handOverCreated(createdDirectories, intendedUser(context.env)).catch((error: unknown) => unresolved.push(`The new project folder could not be handed over to its user: ${errorMessage(error)} → fix its ownership (chown) before running Promptbook without sudo`));

    // Readiness from the saved settings the service will use.
    project = projectAt(root);
    const readiness = await assessReadiness(project, await loadSettings(project, { env: context.env }), context.env);
    for (const problem of readiness.problems) if (!unresolved.some((item) => item.startsWith(problem.message.slice(0, 30)))) unresolved.push(`${problem.message} → ${problem.action}`);
    const ready = readiness.ready && !unresolved.length;
    return { outcome: ready ? 'ready' : 'incomplete', project, newlyInitialized: !configBefore, ...(state.title !== undefined ? { title: state.title } : {}), changed, alreadyReady, unresolved, notes, commit: commitSha, firstTask, publication, synchronization: state.sync?.enabled ?? false };
}

/**
 * Outcome of the automatic background start after setup.
 */
type StartOutcome =
    | { readonly kind: 'started' | 'reused'; readonly snapshot: ServiceSnapshot; readonly note?: string }
    | { readonly kind: 'failed'; readonly reason: string }
    | { readonly kind: 'skipped'; readonly reason: string };

/**
 * Performs the ordinary background start with the init invocation's applicable overrides (one service, never a second
 * worker; an existing service is reused without resetting it).
 */
async function startService(context: CommandContext, project: Project): Promise<StartOutcome> {
    try {
        const overrides = settingOverrides(context);
        const existing = await lookupService(project);
        if (existing.state === 'running') {
            return { kind: 'reused', snapshot: await liveSnapshot(project, existing), note: `The ${existing.record.mode} service (PID ${existing.record.pid}) was already running and keeps its configuration.` };
        }
        const settings = await loadSettings(project, { env: context.env, cli: overrides });
        const persistent = setting<boolean>(settings, 'service.isPersistent');
        const launched = await launchDaemon(project, { cli: overrides, tasksDirectory: tasksOverride(context), persistent, env: context.env });
        let snapshot = await liveSnapshot(project, launched.lookup);
        const deadline = Date.now() + 10_000;
        while (snapshot.phase === 'starting' && Date.now() < deadline) {
            await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
            snapshot = await liveSnapshot(project, launched.lookup);
        }
        return { kind: launched.started ? 'started' : 'reused', snapshot, note: launched.persistence?.note ?? (persistent ? undefined : 'Restart persistence is disabled (--no-persist).') };
    } catch (error) {
        return { kind: 'failed', reason: errorMessage(error) };
    }
}

/**
 * After setup: registers the initialized project for the global dashboard (verified through discovery at its actual
 * path, independent of the launch directory) and performs the ordinary background start of a ready project. Shared by
 * `ptbk init` and the global dashboard's New project.
 */
async function registerAndStart(context: CommandContext, result: InitResult): Promise<StartOutcome | undefined> {
    if (!result.project || (result.outcome !== 'ready' && result.outcome !== 'incomplete')) return undefined;
    // Every initialized project is known to this host: the global dashboard lists it even while stopped or incomplete.
    const known = await ensureKnownProject(result.project, context.env, result.newlyInitialized);
    if (known.problem) context.terminal.write(`${context.terminal.style.warning('Note:')} the project could not be registered for \`ptbk console --global\`: ${known.problem}\n`);
    if (result.outcome !== 'ready') return undefined;
    return flag(context, 'start') === false ? { kind: 'skipped', reason: 'not started (--no-start)' } : await startService(context, result.project);
}

/**
 * The global dashboard's New project: the same initializer as `ptbk init` (every step, Back navigation and the final
 * create-and-start review), with the destination limited to a new child of the shared projects home. Cancellation
 * before confirmation leaves nothing behind. Returns a one-line outcome for the global view and the created project.
 *
 * @private command
 */
export async function newProjectFromGlobalDashboard(context: CommandContext): Promise<{ readonly message: string; readonly projectRoot?: string }> {
    let result: InitResult;
    try {
        result = await initializeProject(context, { homeOnly: true });
    } catch (error) {
        if (error instanceof WizardCancelled) return { message: 'New project cancelled; nothing was created.' };
        return { message: `New project failed: ${errorMessage(error)}` };
    }
    if (result.outcome === 'updated-engine') return { message: 'Promptbook was updated; run New project again with the new version.' };
    const service = await registerAndStart(context, result);
    const name = result.title ?? result.project?.name ?? 'The project';
    if (result.outcome !== 'ready') return { message: `${name} was created, but setup is incomplete: ${result.unresolved[0] ?? 'see ptbk init'}.`, projectRoot: result.project?.root };
    if (service?.kind === 'failed') return { message: `${name} was created, but its engine did not start: ${service.reason}`, projectRoot: result.project?.root };
    return { message: `${name} was created${service?.kind === 'started' || service?.kind === 'reused' ? ' and its agenda is running' : ''}${result.firstTask ? '; Expert starts on it in the background' : ''}.`, projectRoot: result.project?.root };
}

/**
 * Renders init's concise, finite final summary: project, engine version, setup result and confirmed service state,
 * with `ptbk console` as the primary next action.
 */
function renderInitSummary(context: CommandContext, input: { result: InitResult; service?: StartOutcome }): void {
    const { terminal } = context;
    const { style } = terminal;
    const marks = symbols(terminal.unicode);
    const { result, service } = input;
    const root = result.project?.root ?? '';
    const { notes, unresolved } = result;
    const ready = result.outcome === 'ready';
    const running = service?.kind === 'started' || service?.kind === 'reused';
    const snapshot = running ? service.snapshot : undefined;
    const app = appSummaryLine(snapshot?.app);
    const serviceLine = running
        ? `${service.kind === 'started' ? 'running in the background' : 'already running (reused)'} (PID ${snapshot!.service.pid})${snapshot!.service.commitMode === 'no-commit' ? ' · no-commit mode' : ''}`
        : service?.kind === 'failed'
          ? `did not start: ${service.reason}`
          : service?.kind === 'skipped'
            ? service.reason
            : 'not started (setup is incomplete)';
    const commandFor = (command: 'console' | 'stop' | 'start' | 'init'): string => root && root !== canonicalPath(context.cwd) ? projectPathCommand(command, root, context.env) : `ptbk ${command}`;
    const next: Array<[string, string]> = running
        ? [
              [commandFor('console'), 'watch and control the running agenda'],
              [commandFor('stop'), 'stop the background service'],
          ]
        : ready
          ? [[commandFor('start'), service?.kind === 'failed' ? 'start the service after fixing the problem above' : 'start the agenda in the background']]
          : [[commandFor('init'), 'resume setup after resolving the items above']];
    const first = result.firstTask ? `{${result.firstTask.title}} → Expert (${toProjectRelative(root, result.firstTask.path)})` : undefined;
    const headline = !ready ? 'Setup incomplete' : running ? 'Project ready · agenda running' : 'Setup complete · service not running';
    if (!terminal.pretty) {
        const lines = [`${headline}: ${root} (ptbk ${ENGINE_VERSION})`];
        if (result.changed.length) lines.push('Changed:', ...result.changed.map((item) => `  - ${item}`));
        if (result.alreadyReady.length) lines.push('Already ready:', ...result.alreadyReady.map((item) => `  - ${item}`));
        if (unresolved.length) lines.push('Unresolved prerequisites:', ...unresolved.map((item) => `  - ${item}`));
        if (result.commit) lines.push(`Commit: ${result.commit}`);
        if (first) lines.push(`First task: ${first}`);
        lines.push(`Service: ${serviceLine}`);
        if (app) lines.push(app);
        if (running && service.note) lines.push(service.note);
        lines.push(...notes);
        lines.push(`Next: ${next.map(([command, description]) => `${command} (${description})`).join('; ')}`);
        terminal.write(`${lines.join('\n')}\n`);
        return;
    }
    const width = Math.min(terminal.columns(), 110);
    const lines: string[] = [];
    const row = (label: string, value: string): void => {
        wrap(value, width - 18).forEach((line, index) => lines.push(`${index === 0 ? style.bold(label.padEnd(12)) : ' '.repeat(12)}${line}`));
    };
    row('Project', `${result.project?.name ?? ''}  ${style.muted(root)}`);
    row('Setup', `${result.changed.length ? `${result.changed.length} change${result.changed.length === 1 ? '' : 's'}` : 'nothing to change'}${result.commit ? ` committed ${result.commit.slice(0, 8)}` : ''}${result.alreadyReady.length ? style.muted(` · ${result.alreadyReady.length} already ready`) : ''}`);
    if (first) row('First task', first);
    row('Service', running ? style.success(serviceLine) : style.warning(serviceLine));
    if (app) row('App', app.replace(/^App: /, ''));
    if (running && service.note) row('', style.muted(service.note));
    if (unresolved.length) {
        lines.push('', style.bold('Unresolved'));
        for (const item of unresolved) wrap(item, width - 8).forEach((line, index) => lines.push(`${index === 0 ? style.error(marks.fail) : ' '} ${line}`));
    }
    if (result.changed.length && result.changed.length <= 14) lines.push('', style.muted(`Changed: ${result.changed.join(', ')}`));
    for (const note of notes) for (const line of wrap(note, width - 4)) lines.push(style.muted(line));
    lines.push('');
    next.forEach(([command, description], index) => lines.push(`${index === 0 ? style.bold('Next') : '    '}        ${index === 0 ? style.bold(style.accent(command)) : style.accent(command)}  ${style.muted(description)}`));
    terminal.write(`${renderPanel({ title: `${ready ? marks.ok : marks.warn} ${headline}`, titleRight: `ptbk ${ENGINE_VERSION}`, lines, width, tone: ready && running ? 'success' : 'attention', unicode: terminal.unicode, style }).join('\n')}\n`);
}

/**
 * `ptbk init`: finite technical setup, then the ordinary background start of the agenda.
 *
 * @private command
 */
export default async function init(context: CommandContext): Promise<number> {
    if (flag(context, 'with-app')) {
        if (!context.terminal.interactive) throw usageError('Use --prepare-only to start the engine without a terminal.', 'init');
        const allowed = new Set(['with-app', 'interactive', 'terminal-title']);
        if ([...context.explicit].some((name) => !allowed.has(name))) throw usageError('With --with-app, choose the project settings during onboarding.', 'init');
        const { onboardingFromDashboard } = await import('./onboarding.js');
        const { message, projectRoot } = await onboardingFromDashboard(context);
        context.terminal.write(`${message}\n`);
        if (projectRoot && context.terminal.prompts) await context.terminal.prompts({ kind: 'complete', frame: { title: projectSetupCopy.name }, question: 'Setup result', completion: { root: projectRoot, ready: true, running: true } });
        return EXIT.success;
    }
    if (flag(context, 'prepare-only')) {
        const allowed = new Set(['prepare-only', 'link', 'link-stdin', 'setup-link', 'open', 'json', 'persist', 'wait', 'non-interactive', 'interactive', 'raw', 'no-ui', 'terminal-title']);
        if ([...context.explicit].some((name) => !allowed.has(name))) throw usageError('With --prepare-only, project decisions come from onboarding after the engine starts.', 'init');
        const { prepareOnboarding } = await import('./onboarding.js');
        return await prepareOnboarding(context);
    }
    if (['link', 'link-stdin', 'setup-link', 'json'].some((name) => context.explicit.has(name))) throw usageError('Use these engine setup options with --prepare-only.', 'init');
    validateCombinations(context);
    if (flag(context, 'start') === false && (context.explicit.has('port') || context.explicit.has('server'))) {
        throw usageError('--no-start conflicts with service options (--port, --no-server).', 'init');
    }
    let result: InitResult;
    try {
        result = await initializeProject(context);
    } catch (error) {
        if (error instanceof WizardCancelled) {
            // Cancelling the draft never reaches the destination; only global prerequisites (a harness installation or
            // sign-in) may already have happened, and they are not presented as rolled back.
            context.terminal.write(`${context.terminal.style.warning('Initialization cancelled.')} Nothing was created or changed in the destination and nothing was started (global harness installations or sign-ins made meanwhile stay); run \`ptbk init\` to start again.\n`);
            return EXIT.incomplete;
        }
        throw error;
    }
    if (result.outcome === 'updated-engine') return EXIT.success;
    const service = await registerAndStart(context, result);
    const success = result.outcome === 'ready' && (service?.kind === 'started' || service?.kind === 'reused');
    if (success) await celebrate(context.terminal, result.firstTask ? 'All set — Expert starts on your project in the background.' : 'All set — your agenda is running in the background.');
    renderInitSummary(context, { result, service });
    if (context.terminal.prompts) await context.terminal.prompts({ kind: 'complete', frame: { title: 'ptbk init' }, question: 'Initialization result', completion: { root: result.project?.root, ready: result.outcome === 'ready', running: service?.kind === 'started' || service?.kind === 'reused' } });
    if (result.outcome !== 'ready') return EXIT.incomplete;
    if (service?.kind === 'failed') return EXIT.incomplete;
    if (success && result.project) await handOffToDashboard(context, result.project);
    return EXIT.success;
}

/**
 * Interactive init's automatic handoff: a brief cancellable countdown, then the ordinary independent dashboard attached
 * to the service that was just started or reused (never another start, initialization or worker). Skipping it or
 * later closing the viewer leaves the engine running; `--no-console` and raw/no-UI/noninteractive use return
 * without it.
 */
async function handOffToDashboard(context: CommandContext, project: Project): Promise<void> {
    const { terminal } = context;
    if (!wantsDashboardHandoff(context)) return;
    if ((await countdownHandoff(terminal, { label: 'Opening the Project Console' })) === 'skip') return;
    const lookup = await lookupService(project);
    if (lookup.state !== 'running') {
        terminal.write(`${terminal.style.warning('The Project Console cannot attach right now')}; run \`ptbk status\` or \`ptbk console\`.\n`);
        return;
    }
    await attachDashboard(context, project, lookup);
}
