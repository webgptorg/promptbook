import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isEngineJob } from './await-commit-check.mjs';

/** Runs the GitHub CLI without a shell. */
const execute = promisify(execFile);

/**
 * The engine jobs that already failed in the finished `check.yml` push run of a commit, or `undefined` when nothing is
 * known to be broken (no run yet, a run still in progress, a passing run, or only desktop jobs failing).
 *
 * `npm version` no longer repeats the whole test suite locally: the hosted check of the tagged commit decides whether
 * npm gets the release. A commit whose engine check already failed would only fail that check again half an hour
 * later and burn a version number (0.119.0-136, 0.119.0-144), so the version hook refuses it up front.
 *
 * @returns `{ url, jobs }` of the failed run, or `undefined`
 */
export async function findKnownEngineCheckFailure({ listRuns, listJobs }) {
    const run = (await listRuns()).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    if (run?.status !== 'completed' || run.conclusion !== 'failure') return undefined;
    const jobs = (await listJobs(run.id)).filter((job) => isEngineJob(job.name) && job.conclusion === 'failure').map((job) => job.name);
    return jobs.length ? { url: run.html_url, jobs } : undefined;
}

/**
 * Looks up the known failure of `sha` through the GitHub CLI (`gh`), inside the checkout `cwd`.
 *
 * The lookup is best effort: without `gh`, without authentication or without network the version hook goes on, and
 * the hosted check still gates the publication.
 *
 * @returns the same as `findKnownEngineCheckFailure`, or `{ unavailable: reason }`
 */
export async function lookUpKnownEngineCheckFailure(sha, cwd) {
    const api = async (path) => JSON.parse((await execute('gh', ['api', `repos/{owner}/{repo}/${path}`], { cwd, timeout: 20_000, windowsHide: true })).stdout);
    try {
        return await findKnownEngineCheckFailure({
            listRuns: async () => (await api(`actions/workflows/check.yml/runs?event=push&head_sha=${sha}&per_page=20`)).workflow_runs,
            listJobs: async (id) => (await api(`actions/runs/${id}/jobs?filter=latest&per_page=100`)).jobs,
        });
    } catch (error) {
        return { unavailable: (error.stderr || error.message || String(error)).trim().split('\n')[0] };
    }
}
