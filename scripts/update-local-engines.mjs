import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareVersions } from '../src/common/semver.ts';

/**
 * Brings every Promptbook engine running on this computer to the version of this checkout, after a release started
 * here (`npm run release:update-local`): waits until npm serves the version, lets the engines install it, and waits
 * until each of them serves it.
 *
 * Engines update themselves: one engine of each installation gets its ordinary prioritized self-update. It drains the
 * work of all engines sharing the installation, installs, verifies its replacement (restoring the previous version
 * when that fails) and asks the others to restart. Unlike `ptbk restart`, this keeps manual pauses.
 */

/** The release belongs to this script's checkout, not to the caller's directory. */
const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));
/** Checks, publication and npm processing usually take under an hour, but queued runners can take most of a night. */
const PUBLICATION_TIMEOUT_MS = 12 * 60 * 60_000;
/** Interval of registry reads while the release is being published. */
const PUBLICATION_INTERVAL_MS = 30_000;
/** A finished workflow is only final after npm had time to process a package it had already uploaded. */
const FAILED_WORKFLOW_GRACE_MS = 20 * 60_000;
/** Active tasks finish before an engine restarts, so this wait is long as well. */
const ENGINES_TIMEOUT_MS = 12 * 60 * 60_000;
/** Interval of engine observations. */
const ENGINES_INTERVAL_MS = 15_000;
/** The same request is not repeated to an engine more often than this. */
const REQUEST_INTERVAL_MS = 5 * 60_000;
/** An engine absent for this long did not merely restart. */
const ABSENT_TIMEOUT_MS = 15 * 60_000;
/** An initialization that is just preparing its harnesses may finish that first. */
const PREPARING_TIMEOUT_MS = 10 * 60_000;
/** A busy computer can take longer to start a replacement than the launcher waits for it. */
const SLOW_START_TIMEOUT_MS = 5 * 60_000;

/** Whether `version` is known and at least `target`. */
function isAtLeast(version, target) {
    const order = version ? compareVersions(version, target) : undefined;
    return order !== undefined && order >= 0;
}

/** One-line description of a failure, including the engine's own reason. */
function describe(error) {
    return [error?.message ?? String(error), error?.details?.reason].filter(Boolean).join(' ').replace(/\s+/g, ' ');
}

/**
 * Waits until npm serves the version. The registry decides, not the workflow's conclusion: a failed desktop job does
 * not prevent the npm publication. A finished, unsuccessful workflow only ends the wait after a grace period, so
 * re-running its failed jobs in the meantime continues it.
 */
export async function waitForRelease(version, { isPublished, readWorkflow, wait, now, log, timeoutMs = PUBLICATION_TIMEOUT_MS, graceMs = FAILED_WORKFLOW_GRACE_MS }) {
    const started = now();
    let failedSince;
    let announced;
    while (!(await isPublished(version))) {
        const workflow = await readWorkflow(version);
        const status = workflow ? `${workflow.status}${workflow.conclusion ? ` (${workflow.conclusion})` : ''} ${workflow.url}` : 'not observable yet';
        if (status !== announced) log(`Waiting for npm to serve ptbk@${version}. Publish workflow: ${status}`);
        announced = status;
        failedSince = workflow?.status === 'completed' && workflow.conclusion !== 'success' ? failedSince ?? now() : undefined;
        if (failedSince !== undefined && now() - failedSince >= graceMs) {
            throw new Error(`The publish workflow ended without releasing ptbk@${version} (${workflow.url}). Re-run its failed jobs with \`gh run rerun ${workflow.databaseId} --failed\`, then run \`npm run release:update-local\`. No local engine was changed.`);
        }
        if (now() - started >= timeoutMs) throw new Error(`npm did not serve ptbk@${version} in time. Run \`npm run release:update-local\` once it is published. No local engine was changed.`);
        await wait(PUBLICATION_INTERVAL_MS);
    }
    log(`npm serves ptbk@${version}.`);
}

/** Asks the first engine of an installation that accepts it to install the release; returns why none did. */
async function requestUpdate(engines, version, log) {
    let reason;
    for (const engine of engines) {
        try {
            const view = await engine.request('update-check', {}, 45_000);
            if (!view.isSupported) {
                reason = view.reason;
                continue;
            }
            // Already accepted, or replacing the installation right now.
            if (view.prioritized || ['installing', 'restarting', 'draining'].includes(view.phase)) return view.reason;
            const offered = view.target ?? view.available;
            if (!isAtLeast(offered, version)) {
                reason = view.lookupProblem ?? view.reason;
                continue;
            }
            // `target` is what the policy installs by itself; an `available` one needs this explicit request.
            const result = await engine.request(view.target ? 'update-prioritize' : 'update-install', { version: offered }, 45_000);
            if (result.applied) {
                log(`${engine.projectRoot}: ${result.outcome}`);
                return undefined;
            }
            reason = result.outcome;
        } catch (error) {
            reason = describe(error);
        }
    }
    return reason;
}

/**
 * Updates the running project engines and waits until each serves at least the version. Returns the problems of those
 * that do not. Stopped projects stay stopped.
 */
export async function updateEngines(version, { readEngines, installedVersion, isUpdating, wait, now, log, timeoutMs = ENGINES_TIMEOUT_MS }) {
    const problems = [];
    const pending = new Map();
    for (const engine of await readEngines()) {
        if (isAtLeast(engine.version, version)) continue;
        // Its owning terminal decides when a foreground engine ends.
        if (engine.mode !== 'daemon') problems.push(`${engine.projectRoot} runs ptbk ${engine.version} in a terminal (${engine.mode}); restart it there.`);
        else pending.set(engine.projectRoot, { lastSeen: now(), reason: undefined });
    }
    log(pending.size ? `${pending.size} running engine(s) need ptbk ${version}.` : `Every running background engine already serves ptbk ${version}.`);
    const requested = new Map();
    /** Limits repeated requests to one per interval. */
    const isRequestDue = (key) => {
        if (now() - (requested.get(key) ?? -Infinity) < REQUEST_INTERVAL_MS) return false;
        requested.set(key, now());
        return true;
    };
    const started = now();
    while (pending.size) {
        const installations = new Map();
        for (const engine of await readEngines()) {
            const entry = pending.get(engine.projectRoot);
            if (!entry) continue;
            entry.lastSeen = now();
            if (isAtLeast(engine.version, version)) {
                pending.delete(engine.projectRoot);
                log(`${engine.projectRoot}: serves ptbk ${engine.version}.`);
            } else installations.set(engine.installation, [...(installations.get(engine.installation) ?? []), engine]);
        }
        for (const [installation, engines] of installations) {
            // The updating engine owns the installation until its replacement is verified and the others were asked.
            if (await isUpdating(installation)) continue;
            if (isAtLeast(await installedVersion(installation), version)) {
                for (const engine of engines) {
                    if (!isRequestDue(engine.instanceId)) continue;
                    const outcome = await engine.request('update-restart', {}, 10_000).then((result) => result.outcome, describe);
                    pending.get(engine.projectRoot).reason = outcome;
                    log(`${engine.projectRoot}: ${outcome}`);
                }
            } else if (isRequestDue(installation)) {
                const reason = await requestUpdate(engines, version, log);
                for (const engine of engines) pending.get(engine.projectRoot).reason = reason;
                if (reason) log(`${installation}: ${reason}`);
            }
        }
        const expired = now() - started >= timeoutMs;
        for (const [projectRoot, { lastSeen, reason }] of pending) {
            const absent = now() - lastSeen >= ABSENT_TIMEOUT_MS;
            if (!absent && !expired) continue;
            pending.delete(projectRoot);
            problems.push(absent ? `${projectRoot} stopped and did not come back. Check it with \`ptbk status --path "${projectRoot}"\`.` : `${projectRoot} was not updated in time. ${reason ?? ''}`.trim());
        }
        if (pending.size) await wait(ENGINES_INTERVAL_MS);
    }
    return problems;
}

/**
 * Restarts pending initializations, which have no self-update: their durable drafts stop gracefully and continue from
 * the updated global installation. Returns the problems of those that could not be restarted.
 */
export async function restartOnboardings(version, { readOnboardings, wait, now, log }) {
    const problems = [];
    for (const onboarding of await readOnboardings()) {
        if (isAtLeast(onboarding.version, version)) continue;
        try {
            const deadline = now() + PREPARING_TIMEOUT_MS;
            while (now() < deadline && (await onboarding.isPreparing())) await wait(ENGINES_INTERVAL_MS);
            const served = await onboarding.restart().catch(async (error) => {
                const startDeadline = now() + SLOW_START_TIMEOUT_MS;
                while (now() < startDeadline) {
                    await wait(ENGINES_INTERVAL_MS);
                    const running = await onboarding.servedVersion();
                    if (isAtLeast(running, version)) return running;
                }
                throw error;
            });
            if (!isAtLeast(served, version)) throw new Error(`It started ptbk ${served}.`);
            log(`Initialization ${onboarding.name}: serves ptbk ${served}.`);
        } catch (error) {
            problems.push(`Initialization ${onboarding.name} was not restarted: ${describe(error)}`);
        }
    }
    return problems;
}

/** Environment of the user's shell, without what npm adds for the script it runs. */
function userEnvironment() {
    return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(npm_|INIT_CWD$|NODE_ENV$)/i.test(name)));
}

/** Connects the steps above to npm, GitHub and the engines of this OS user. */
async function main() {
    const { version } = JSON.parse(await readFile(join(repositoryRoot, 'package.json'), 'utf8'));
    /** The release checks built these modules. */
    const load = (path, root = repositoryRoot) => import(pathToFileURL(join(root, 'dist', path)).href);
    const [{ runProcess }, { lookupService }, { readRegistry }, { projectAt }, { InstallationUpdateGate }, { listOnboardings, onboardingAt }, { stopService }, { detectInstallation }, { installEngineVersion }] = await Promise.all([
        load('common/process.js'), load('service/control.js'), load('service/discovery.js'), load('project/workspace.js'), load('engine/update-gate.js'),
        load('onboarding/draft.js'), load('service/launcher.js'), load('common/version.js'), load('project/self-update.js'),
    ]);
    const env = userEnvironment();
    const run = (command, args) => runProcess(command, args, { cwd: repositoryRoot, env, timeoutMs: 60_000 });
    const clock = {
        now: () => Date.now(),
        wait: (milliseconds) => new Promise((resolveWait) => setTimeout(resolveWait, milliseconds)),
        log: (message) => process.stdout.write(`${new Date().toLocaleTimeString()} ${message}\n`),
    };
    /** Version on disk of one installation. */
    const installedVersion = async (root) => await readFile(join(root, 'package.json'), 'utf8').then((text) => JSON.parse(text).version, () => undefined);

    await waitForRelease(version, {
        ...clock,
        isPublished: async () => {
            const result = await run('npm', ['view', `ptbk@${version}`, 'dist.tarball', '--json', '--prefer-online']);
            if (result.exitCode !== 0 || !result.stdout.trim()) return false;
            // The query avoids caching a premature 404 of the plain tarball address for everyone.
            const tarball = `${JSON.parse(result.stdout)}?ptbk-local-update=${Date.now()}`;
            return await fetch(tarball, { method: 'HEAD', signal: AbortSignal.timeout(15_000) }).then((response) => response.ok, () => false);
        },
        // Informative only: without the GitHub CLI the registry is still polled.
        readWorkflow: async () => {
            const result = await run('gh', ['run', 'list', '--workflow', 'publish.yml', '--branch', `v${version}`, '--limit', '1', '--json', 'databaseId,status,conclusion,url']);
            try { return result.exitCode === 0 ? JSON.parse(result.stdout)[0] : undefined; } catch { return undefined; }
        },
    });

    const problems = await updateEngines(version, {
        ...clock,
        installedVersion,
        isUpdating: (root) => new InstallationUpdateGate(root, env).heldByPeer(''),
        readEngines: async () => {
            const registry = await readRegistry(env);
            if (registry.problem) throw new Error(registry.problem);
            const engines = await Promise.all(registry.entries.map(async (entry) => {
                const lookup = await lookupService(projectAt(entry.projectRoot));
                if (lookup.state !== 'running' || lookup.record.instanceId !== entry.instanceId) return undefined;
                return {
                    projectRoot: entry.projectRoot, instanceId: entry.instanceId, mode: entry.mode, installation: entry.installation, version: entry.engineVersion,
                    request: (method, params, timeoutMs) => lookup.client.request(method, params, timeoutMs),
                };
            }));
            return engines.filter(Boolean);
        },
    });

    // The `ptbk` command and new engines use the global installation even when no running engine updated it.
    const globalModules = (await run('npm', ['root', '--global'])).stdout.trim();
    if (!globalModules) throw new Error('npm did not report its global installation directory.');
    const globalRoot = join(globalModules, 'ptbk');
    if (!isAtLeast(await installedVersion(globalRoot), version)) {
        const gate = new InstallationUpdateGate(globalRoot, env);
        const lease = await gate.acquire(repositoryRoot);
        if (!lease) throw new Error('Another engine is updating the global installation. Run `npm run release:update-local` again shortly.');
        try {
            clock.log(`Installing ptbk ${version} globally.`);
            await installEngineVersion({ ...detectInstallation(globalRoot, version), scope: 'global' }, version, { env });
        } finally {
            gate.release(lease);
        }
    }

    problems.push(...await restartOnboardings(version, {
        ...clock,
        readOnboardings: async () => {
            const drafts = await listOnboardings(env, () => clock.log('An unreadable initialization was skipped.'));
            const running = await Promise.all(drafts.filter((draft) => draft.step !== 'done').map(async (draft) => {
                const project = onboardingAt(draft.engineId, env);
                const lookup = await lookupService(project);
                if (lookup.state !== 'running') return undefined;
                return {
                    name: draft.engineId, version: lookup.record.engineVersion,
                    servedVersion: async () => {
                        const current = await lookupService(project);
                        return current.state === 'running' ? current.record.engineVersion : undefined;
                    },
                    isPreparing: async () => {
                        const view = await lookup.client.request('onboarding-state');
                        return view.step === 'prepare' && view.onboarding.status === 'working';
                    },
                    restart: async () => {
                        // The replacement runs from the installation that launches it, so never launch it from this checkout.
                        const { launchOnboarding } = await load('onboarding/local.js', globalRoot);
                        const stopped = await stopService(project, { force: false });
                        if (!stopped.stopped) throw new Error(stopped.message);
                        return (await launchOnboarding(project, env)).lookup.record.engineVersion;
                    },
                };
            }));
            return running.filter(Boolean);
        },
    }));

    if (problems.length) throw new Error(`ptbk ${version} is published, but not everything on this computer runs it:\n- ${problems.join('\n- ')}`);
    clock.log(`Every running Promptbook engine on this computer serves ptbk ${version}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
}
