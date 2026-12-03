import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { installedDependencyProblems } from './installed-dependencies.mjs';
import { lookUpKnownEngineCheckFailure } from './known-check-failure.mjs';

/** Executes read-only Git checks in the release checkout, without a shell. */
const execute = promisify(execFile);
/** Resolve the checkout from this script rather than the caller's directory. */
const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));
/** npm may encode an explicitly disabled Boolean setting as an empty string. */
const gitTaggingDisabled = ['', 'false', '0'].includes((process.env.npm_config_git_tag_version ?? 'true').toLowerCase());

if (!gitTaggingDisabled) {
    if (process.env.npm_config_tag_version_prefix !== undefined && process.env.npm_config_tag_version_prefix !== 'v') {
        throw new Error('Release tags must use the v prefix to trigger Publish ptbk. Use npm version with --tag-version-prefix=v.');
    }
    const { stdout: branch } = await execute('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: repositoryRoot }).catch(() => {
        throw new Error('Release versioning requires a named Git branch. Check out the release branch before running npm version.');
    });
    if (!branch.trim()) throw new Error('Release versioning requires a named Git branch.');
    const { stdout: status } = await execute('git', ['status', '--porcelain=v1', '--untracked-files=normal'], { cwd: repositoryRoot });
    if (status.trim()) throw new Error('Commit or remove pending tracked and untracked changes before running npm version. No release version was changed.');
}

// The release checks run against the installed packages: a lockfile changed by a pull or merge without a following
// install fails them late with unrelated-looking errors, so the actual cause is named before any check runs.
const dependencyProblems = await installedDependencyProblems(repositoryRoot);
if (dependencyProblems.length) {
    throw new Error(`The installed packages do not match package-lock.json:\n- ${dependencyProblems.join('\n- ')}\nRun npm ci (or npm install, committing a changed lockfile) before npm version. No release version was changed.`);
}

// The complete test suite is no longer repeated here: the hosted check of the tagged commit runs it on every platform
// before npm gets the release (scripts/await-commit-check.mjs). A commit whose engine check already failed is refused,
// because tagging it would only burn a version number on a known failure.
if (!gitTaggingDisabled && !['1', 'true'].includes(process.env.PTBK_RELEASE_IGNORE_FAILED_CHECK ?? '')) {
    const { stdout: head } = await execute('git', ['rev-parse', 'HEAD'], { cwd: repositoryRoot });
    const known = await lookUpKnownEngineCheckFailure(head.trim(), repositoryRoot);
    if (known?.unavailable) {
        process.stdout.write(`The hosted check of HEAD could not be looked up (${known.unavailable}); the publication still waits for it.\n`);
    } else if (known) {
        throw new Error(`The hosted check of HEAD already failed in ${known.jobs.join(', ')}: ${known.url}\nFix it (or re-run the failed jobs) before npm version, or set PTBK_RELEASE_IGNORE_FAILED_CHECK=1 to tag it anyway. No release version was changed.`);
    }
}
