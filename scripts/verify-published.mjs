import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { compareVersions } from '../src/common/semver.ts';
import { validateRelease } from './validate-release.mjs';
import { verifyInstalledReadme } from './verify-installed-readme.mjs';

/** Executes registry reads and installations without a shell. */
const execute = promisify(execFile);
/** Every release is verified against the public npm registry. */
const registry = 'https://registry.npmjs.org/';
/** Bounded online requests avoid silently verifying a stale registry cache. */
const registryArguments = ['--registry', registry, '--prefer-online', '--fetch-retries=0', '--fetch-timeout=15000'];
/** npm run exposes its JavaScript entry point so registry commands also work on Windows. */
const npmCli = process.env.npm_execpath;
/**
 * npm publication can return successfully before the public registry serves the release: usually ~5 minutes, but
 * 0.119.0-123 took 18 minutes ("Your package is being processed"), so a 10-minute deadline failed a good release.
 */
const propagationTimeout = 35 * 60_000;
/** Fresh registry reads are spaced out while npm finishes processing the artifact. */
const propagationInterval = 10_000;

/** Rejects an artifact that exists but does not match the intended release. */
function assertPublishedArtifact(release, metadata) {
    assert(metadata && typeof metadata === 'object' && !Array.isArray(metadata), 'The registry returned invalid release metadata.');
    assert.equal(metadata.version, release.version, 'The registry version differs from this release.');
    assert.equal(metadata['dist.tarball'], `${registry}ptbk/-/ptbk-${release.version}.tgz`, 'The registry has no expected ptbk tarball.');
    assert.match(metadata['dist.integrity'] || '', /^sha512-[A-Za-z0-9+/]+={0,2}$/, 'The registry has no SHA-512 artifact integrity.');
}

/** Rejects missing artifacts, a different version, or the wrong release channel. */
export function assertPublishedMetadata(release, metadata) {
    assertPublishedArtifact(release, metadata);
    assert.equal(metadata['dist-tags']?.[release.tag], release.version, `The ${release.tag} dist-tag does not point to this release.`);
}

/**
 * A release that completes after a newer version keeps its exact install available without moving npm's default tag
 * backwards. Refuse to write if the existing default could not be established.
 */
export function publicationChannel(release, defaultVersion) {
    const order = typeof defaultVersion === 'string' ? compareVersions(release.version, defaultVersion) : undefined;
    if (order === undefined) throw new Error('Cannot determine the current npm latest version safely.');
    return order < 0 ? { tag: 'archive', exactOnly: true } : { tag: release.tag, exactOnly: false };
}

/** Read the current public default without relying on the runner's npm metadata cache. */
export async function readDefaultVersion() {
    const { stdout } = await executeNpm(['view', 'ptbk', 'dist-tags', '--json', ...registryArguments], { timeout: 30_000 });
    return JSON.parse(stdout).latest;
}

/** Reads the exact release without npm's separate, hidden fetch retry delays. */
async function readPublishedMetadata(release) {
    const { stdout } = await executeNpm(['view', `ptbk@${release.version}`, 'version', 'dist-tags', 'dist.integrity', 'dist.tarball', '--json', ...registryArguments], { timeout: 30_000 });
    return JSON.parse(stdout);
}

/**
 * Tells whether npm already serves this exact release, so a repeated publication (a re-run or a dispatch that completes
 * the release assets) verifies it instead of failing on npm's refusal to overwrite a version.
 */
export async function isAlreadyPublished(release, { readMetadata = readPublishedMetadata } = {}) {
    try {
        assertPublishedArtifact(release, await readMetadata(release));
        return true;
    } catch (error) {
        if (['E404', 'ETARGET', 'ENOVERSIONS'].includes(registryErrorCode(error))) return false;
        throw error;
    }
}

/** Execute npm without relying on platform shell shims or interpolating registry values. */
function executeNpm(args, options) {
    if (!npmCli) throw new Error('Run registry verification with npm run release:verify.');
    return execute(process.execPath, [npmCli, ...args], options);
}

/** Extracts npm's registry error code from a failed child process. */
function registryErrorCode(error) {
    if (typeof error?.code === 'string') return error.code;
    const output = `${error?.stderr || ''}\n${error?.stdout || ''}`;
    return output.match(/(?:npm (?:error|ERR!) code\s+|"code"\s*:\s*")([A-Z][A-Z0-9_]+)/)?.[1];
}

/** Missing releases and temporary registry/network failures can resolve during propagation. */
function isRetryableRegistryError(error) {
    const code = registryErrorCode(error);
    return code
        ? /^(?:E404|ETARGET|ENOVERSIONS|E429|E50[0-9]|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|ECONNREFUSED|ENETUNREACH|EAI_AGAIN|ENOTFOUND)$/.test(code)
        : error?.killed === true;
}

/** Waits between fresh reads; injectable polling dependencies keep the fixtures fast. */
function waitForRetry(milliseconds) {
    return new Promise(resolveWait => setTimeout(resolveWait, milliseconds));
}

/** Explains an exhausted propagation deadline without losing the last registry failure. */
function propagationError(release, timeoutMs, attempts, pending) {
    const reason = registryErrorCode(pending) || pending?.message || 'The registry returned no metadata.';
    return new Error(`ptbk@${release.version} did not become available on ${release.tag} within ${timeoutMs / 1000} seconds (${attempts} registry reads). Last result: ${reason}`, { cause: pending });
}

/**
 * Polls until the exact artifact and (unless superseded) release channel are public, with a bounded deadline.
 * Authentication failures and inconsistent artifact metadata fail immediately; an old
 * dist-tag can be a stale registry replica and is retried within the same deadline.
 */
export async function waitForPublishedMetadata(release, {
    exactOnly = false,
    readMetadata = readPublishedMetadata,
    wait = waitForRetry,
    now = () => performance.now(),
    log = message => process.stdout.write(`${message}\n`),
    timeoutMs = propagationTimeout,
    intervalMs = propagationInterval,
} = {}) {
    assert(Number.isFinite(timeoutMs) && timeoutMs > 0, 'The registry propagation timeout must be positive.');
    assert(Number.isFinite(intervalMs) && intervalMs > 0, 'The registry polling interval must be positive.');
    const deadline = now() + timeoutMs;
    let attempts = 0;
    let pending;
    while (true) {
        if (attempts > 0 && now() >= deadline) throw propagationError(release, timeoutMs, attempts, pending);
        attempts++;
        let metadata;
        let registryFailed = false;
        try {
            metadata = await readMetadata(release);
        } catch (error) {
            if (!isRetryableRegistryError(error)) throw error;
            pending = error;
            registryFailed = true;
        }
        if (!registryFailed) {
            assertPublishedArtifact(release, metadata);
            if (exactOnly || metadata['dist-tags']?.[release.tag] === release.version) return metadata;
            pending = new Error(`The ${release.tag} dist-tag does not point to ${release.version}.`);
        }
        const remaining = deadline - now();
        const reason = registryErrorCode(pending) || pending?.message || 'The registry returned no metadata.';
        if (remaining <= 0) {
            throw propagationError(release, timeoutMs, attempts, pending);
        }
        log(`Waiting for npm registry propagation of ptbk@${release.version}: ${reason}`);
        await wait(Math.min(intervalMs, remaining));
    }
}

/**
 * How long an installation keeps retrying a tarball that the registry metadata already lists. npm's CDN caches a 404
 * for `max-age=300`, so this outlasts one cached miss.
 */
const tarballPropagationTimeout = 7 * 60_000;

/**
 * Waits until the registry serves the release tarball, asking with a unique query string. Requesting the plain URL too
 * early is what broke 0.119.0-164: npm's CDN cached that 404 (`max-age=300`) for every user, and the verification
 * itself failed. A cache-busting probe never touches the cache entry that installations use.
 */
export async function waitForPublishedTarball(tarball, {
    fetchTarball = (url) => fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(15_000) }),
    ...options
} = {}) {
    await retryRegistryOperation(async () => {
        const response = await fetchTarball(`${tarball}?ptbk-release-check=${Date.now()}`);
        if (!response.ok) throw Object.assign(new Error(`The registry answered ${response.status} for ${tarball}.`), { code: response.status === 404 ? 'E404' : response.status >= 500 || response.status === 429 ? `E${response.status}` : `HTTP${response.status}` });
    }, { description: 'release tarball', ...options });
}

/**
 * Runs `operation` again while it fails with a temporary registry error, within a bounded deadline. The metadata and
 * the tarball are served separately: 0.119.0-164 failed with `404 Not Found - GET .../ptbk-0.119.0-164.tgz` after its
 * metadata appeared.
 */
export async function retryRegistryOperation(operation, {
    description,
    wait = waitForRetry,
    now = () => performance.now(),
    log = message => process.stdout.write(`${message}\n`),
    timeoutMs = tarballPropagationTimeout,
    intervalMs = propagationInterval,
} = {}) {
    const deadline = now() + timeoutMs;
    while (true) {
        try {
            return await operation();
        } catch (error) {
            const remaining = deadline - now();
            if (!isRetryableRegistryError(error) || remaining <= 0) throw error;
            log(`Waiting for npm registry propagation (${description}): ${registryErrorCode(error) || error.message}`);
            await wait(Math.min(intervalMs, remaining));
        }
    }
}

/** Verifies exact registry metadata and local/global installs through the default tag or the exact older version. */
export async function verifyPublished(release, { exactOnly = false } = {}) {
    release ||= await validateRelease();
    const metadata = await waitForPublishedMetadata(release, { exactOnly });
    await waitForPublishedTarball(metadata['dist.tarball']);
    const temporary = await mkdtemp(join(tmpdir(), 'ptbk-registry-'));
    try {
        const local = join(temporary, 'local project');
        const prefix = join(temporary, 'global prefix');
        await mkdir(local);
        await writeFile(join(local, 'package.json'), '{"name":"ptbk-registry-fixture","version":"0.0.0","private":true}\n');
        // Check the default received by users, or the exact version when it did not move latest.
        // Set the default tag explicitly so ambient npm configuration cannot select another channel.
        const installArguments = ['--ignore-scripts', '--no-audit', '--no-fund', '--tag=latest', ...registryArguments, exactOnly ? `ptbk@${release.version}` : 'ptbk'];
        const selector = exactOnly ? 'version-pinned' : 'default';
        await retryRegistryOperation(() => executeNpm(['install', ...installArguments], { cwd: local, timeout: 60_000 }), { description: 'local installation' });
        await verifyInstalledReadme(local);
        const localExecutable = process.platform === 'win32' ? join(local, 'node_modules', 'ptbk', 'bin', 'ptbk.js') : join(local, 'node_modules', '.bin', 'ptbk');
        const installed = await execute(process.platform === 'win32' ? process.execPath : localExecutable, process.platform === 'win32' ? [localExecutable, '--version'] : ['--version'], { cwd: local, timeout: 15_000 });
        assert.equal(installed.stdout.trim(), release.version, `The ${selector} registry-installed local executable reports a different version.`);
        await retryRegistryOperation(() => executeNpm(['install', '--global', '--prefix', prefix, ...installArguments], { cwd: local, timeout: 60_000 }), { description: 'global installation' });
        const globalExecutable = process.platform === 'win32' ? join(prefix, 'node_modules', 'ptbk', 'bin', 'ptbk.js') : join(prefix, 'bin', 'ptbk');
        const installedGlobal = await execute(process.platform === 'win32' ? process.execPath : globalExecutable, process.platform === 'win32' ? [globalExecutable, '--version'] : ['--version'], { cwd: local, timeout: 15_000 });
        assert.equal(installedGlobal.stdout.trim(), release.version, `The ${selector} registry-installed global executable reports a different version.`);
        process.stdout.write(`Verified published ptbk@${release.version} (${exactOnly ? 'superseded, exact version' : release.tag}), artifact integrity, and ${selector} local/global executable installations.\n`);
    } finally {
        await rm(temporary, { recursive: true, force: true });
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const release = await validateRelease();
    await verifyPublished(release, publicationChannel(release, await readDefaultVersion()));
}
