import { rm } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { promptbookAppData } from '../common/app-data.js';
import { PtbkError } from '../common/errors.js';
import { readJsonIfExists, writeJsonAtomic } from '../common/fs.js';
import { environmentValue, executableMatches, runProcess, searchPath, which } from '../common/process.js';
import { extractVersion } from '../common/semver.js';
import type { HarnessContext, HarnessPlugin } from './types.js';

/** Identity shared by the same harness across projects and authentication modes. */
type ExecutableOwner = Pick<HarnessPlugin, 'id' | 'executable'>;

/** Upper bound for an individual metadata probe. */
const PROBE_TIMEOUT_MS = 15_000;

/**
 * Runs one exact command without starting an interactive shell or sending a model request.
 * @private harness executable discovery
 */
export async function probeHarnessCommand(context: HarnessContext, command: string, args: readonly string[], env = context.env) {
    const result = await runProcess(command, args, { cwd: context.projectRoot, env, timeoutMs: PROBE_TIMEOUT_MS, signal: context.signal, maxOutputBytes: 512 * 1024 });
    return { ok: result.exitCode === 0, output: `${result.stdout}\n${result.stderr}`.trim(), exitCode: result.exitCode, spawnError: result.spawnError };
}

/** A Windows installation points to a file on a specific drive or a fully qualified network path. */
function isWindowsExecutable(path: string): boolean {
    return isAbsolute(path) && /^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/])/i.test(path) && /\.(?:exe|com|cmd|bat)$/i.test(path);
}

/** Selects a private, per-user record; an install cannot overwrite the user's explicit preference. */
function recordPath(plugin: ExecutableOwner, env: NodeJS.ProcessEnv, kind: 'selected' | 'installed'): string {
    return join(promptbookAppData(env), 'harness-executables', `${plugin.id}.${kind}.json`);
}

/** Reads the path only; the engine independently verifies launchability before using it. */
async function readRegistration(plugin: ExecutableOwner, env: NodeJS.ProcessEnv, kind: 'selected' | 'installed'): Promise<string | undefined> {
    const record = await readJsonIfExists<{ path?: unknown }>(recordPath(plugin, env, kind)).catch(() => undefined);
    return typeof record?.path === 'string' && isWindowsExecutable(record.path) ? record.path : undefined;
}

/**
 * Reads the explicitly selected Windows installation for this OS account.
 * @private harness executable discovery
 */
export async function registeredWindowsHarnessExecutable(plugin: ExecutableOwner, env: NodeJS.ProcessEnv): Promise<string | undefined> {
    if (process.platform !== 'win32') return undefined;
    return await readRegistration(plugin, env, 'selected');
}

/**
 * Detects a host-side preference change even while an engine is already running.
 * @private harness executable discovery
 */
export async function windowsHarnessRegistrationKey(plugin: ExecutableOwner, env: NodeJS.ProcessEnv): Promise<string> {
    if (process.platform !== 'win32') return '';
    return JSON.stringify(await Promise.all([readRegistration(plugin, env, 'selected'), readRegistration(plugin, env, 'installed')]));
}

/**
 * Clears the explicit preference and restores managed-install/PATH discovery.
 * @private harness executable discovery
 */
export async function clearWindowsHarnessExecutable(plugin: ExecutableOwner, context: HarnessContext): Promise<void> {
    if (process.platform !== 'win32') throw new PtbkError('Executable registration is available on Windows.', { kind: 'usage' });
    await rm(recordPath(plugin, context.env, 'selected'), { force: true });
}

/** Verifies the exact file and only then records a machine-local preference. */
async function register(plugin: ExecutableOwner, context: HarnessContext, path: string, kind: 'selected' | 'installed'): Promise<{ path: string; version?: string }> {
    if (process.platform !== 'win32') throw new PtbkError('Executable registration is available on Windows.', { kind: 'usage' });
    if (!isWindowsExecutable(path)) throw new PtbkError('Choose an absolute Windows path to an .exe, .com, .cmd or .bat file.', { kind: 'usage' });
    const check = await probeHarnessCommand(context, path, ['--version']);
    context.signal?.throwIfAborted();
    const version = extractVersion(check.output);
    if (!check.ok || (plugin.id === 'claude-code' && !version)) throw new PtbkError(`The selected executable could not run --version: ${path}`, { kind: 'setup' });
    await writeJsonAtomic(recordPath(plugin, context.env, kind), { path }, { mode: 0o600 });
    return { path, version };
}

/**
 * Selects a particular launchable harness on this Windows account, independently of project credentials.
 * @private harness executable discovery
 */
export async function registerWindowsHarnessExecutable(plugin: ExecutableOwner, context: HarnessContext, path: string): Promise<{ path: string; version?: string }> {
    return await register(plugin, context, path, 'selected');
}

/**
 * Records the actual runnable Windows launcher in the npm prefix used for a successful managed install.
 * @private harness executable discovery
 */
export async function recordInstalledWindowsHarness(plugin: ExecutableOwner, context: HarnessContext, prefix: string): Promise<{ path: string; version?: string }> {
    return await register(plugin, context, join(prefix, `${plugin.executable}.cmd`), 'installed');
}

/** Windows-global installation folders that can be absent from an old daemon's PATH. */
function globalDirectories(plugin: ExecutableOwner, env: NodeJS.ProcessEnv): string[] {
    const local = environmentValue(env, 'LOCALAPPDATA');
    const roaming = environmentValue(env, 'APPDATA');
    const home = environmentValue(env, 'USERPROFILE');
    return [
        environmentValue(env, 'NPM_CONFIG_PREFIX'),
        environmentValue(env, 'NVM_SYMLINK'),
        ...(roaming ? [join(roaming, 'npm')] : []),
        ...(local ? [join(local, 'Microsoft', 'WinGet', 'Links')] : []),
        ...(home ? [join(home, '.local', 'bin')] : []),
        ...(home && plugin.id === 'opencode' ? [join(home, '.opencode', 'bin')] : []),
    ].filter((path): path is string => Boolean(path));
}

/**
 * Enumerates known Windows installations without running any launchers.
 * @private harness executable discovery
 */
export async function* windowsHarnessCandidates(plugin: ExecutableOwner, env: NodeJS.ProcessEnv): AsyncGenerator<string> {
    const selected = await registeredWindowsHarnessExecutable(plugin, env);
    const installed = await readRegistration(plugin, env, 'installed');
    const directories = [...searchPath(env), ...globalDirectories(plugin, env)]
        .map((path) => path.replace(/^"(.*)"$/, '$1'))
        .filter((path) => isAbsolute(path));
    const seen = new Set<string>();
    for (const path of [selected, installed]) {
        if (!path || seen.has(path.toLowerCase()) || !(await which(path, env))) continue;
        seen.add(path.toLowerCase());
        yield path;
    }
    for await (const path of executableMatches(plugin.executable, { ...env, PATH: directories.join(delimiter) })) {
        if (!isWindowsExecutable(path) || seen.has(path.toLowerCase())) continue;
        seen.add(path.toLowerCase());
        yield path;
    }
}

/**
 * Resolves the runnable path once, before inspecting authentication or making a model request.
 * @private harness executable discovery
 */
export async function resolveHarnessExecutable(plugin: ExecutableOwner, context: HarnessContext): Promise<{
    path?: string;
    versionProbe?: Awaited<ReturnType<typeof probeHarnessCommand>>;
}> {
    if (context.executablePath || process.platform !== 'win32') {
        const path = context.executablePath ?? await which(plugin.executable, context.env);
        return path ? { path, versionProbe: await probeHarnessCommand(context, path, ['--version']) } : {};
    }
    const limit = AbortSignal.timeout(30_000);
    const bounded = { ...context, signal: context.signal ? AbortSignal.any([context.signal, limit]) : limit };
    let firstFailure;
    for await (const path of windowsHarnessCandidates(plugin, context.env)) {
        if (bounded.signal.aborted) break;
        const probe = await probeHarnessCommand(bounded, path, ['--version']);
        // Some incomplete Claude launchers exit successfully without running the native CLI.
        const versionProbe = plugin.id === 'claude-code' && !extractVersion(probe.output) ? { ...probe, ok: false } : probe;
        if (versionProbe.ok) return { path, versionProbe };
        firstFailure ??= { path, versionProbe };
    }
    context.signal?.throwIfAborted();
    return firstFailure ?? {};
}

/**
 * Resolves the exact command for a native sign-in that has no prior inspection.
 * @private harness executable discovery
 */
export async function harnessLoginExecutable(plugin: ExecutableOwner, context: HarnessContext): Promise<string | undefined> {
    if (process.platform !== 'win32') return await which(plugin.executable, context.env);
    const { path, versionProbe } = await resolveHarnessExecutable(plugin, context);
    return versionProbe?.ok ? path : undefined;
}
