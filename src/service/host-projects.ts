import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { listOnboardings, onboardingAt, onboardingTarget, publishedByOnboarding, validOnboardingFolder, type DraftStep } from '../onboarding/draft.js';
import { readKnownProjects, type KnownProject } from './known-projects.js';

/** Project identity available before the owner confirms a folder. @private host discovery */
type InitializingProject = { readonly engineId: string; readonly projectName: string; readonly stagingRoot: string; readonly step: DraftStep };

/** Durable host inventory shared by the global console and the bare CLI picker. @private host discovery */
type HostProjects = {
    readonly known: readonly KnownProject[];
    readonly initializing: readonly InitializingProject[];
    readonly publishedIds: ReadonlyMap<string, string>;
    readonly problem?: string;
};

/** Reads the user's existing drafts and registered projects without opening a service or registering a staging directory. @private host discovery */
export async function readHostProjects(env: NodeJS.ProcessEnv = process.env): Promise<HostProjects> {
    let problem: string | undefined;
    const unreadable = (): void => { problem = 'Some saved project initializations could not be read.'; };
    const drafts = await listOnboardings(env, unreadable).catch(() => {
        unreadable();
        return [];
    });
    // Completion is recorded after registration. Reading in this order also covers a worker finishing during refresh.
    const known = await readKnownProjects(env);
    const registered = new Map(known.entries.map((entry) => [entry.projectRoot, entry]));
    const publishedIds = new Map<string, string>();
    const completedDates = new Map<string, string>();
    const initializing: InitializingProject[] = [];
    for (const draft of drafts) {
        if (typeof draft.step !== 'string' || !/^[a-z][a-z-]*$/.test(draft.step)) {
            unreadable();
            continue;
        }
        const staging = onboardingAt(draft.engineId, env);
        if (typeof draft.folder === 'string' && validOnboardingFolder(draft.folder)) {
            const target = onboardingTarget(staging, draft.folder);
            // A proposed name can still belong to another project, even one registered at the same path.
            if (registered.has(target.root) && await publishedByOnboarding(target, draft.engineId).catch(() => false)) {
                publishedIds.set(target.root, draft.engineId);
                if (draft.step === 'done' && !registered.get(target.root)?.initializedAt) {
                    // The private receipt is written last and is not updated by later starts. This also covers
                    // old registry records whose original initialization date was never explicitly stored.
                    const receipt = await lstat(join(staging.root, 'onboarding.json')).catch(() => undefined);
                    if (receipt?.isFile()) completedDates.set(target.root, receipt.mtime.toISOString());
                }
                continue;
            }
        }
        if (draft.step !== 'done') {
            const projectName = typeof draft.title === 'string' && draft.title ? draft.title : `Project ${draft.engineId.slice(0, 8)}`;
            initializing.push({ engineId: draft.engineId, projectName, stagingRoot: staging.root, step: draft.step });
        }
    }
    // Do not infer legacy initialization from an arbitrary project's registry entry (which could instead be
    // its first start on this host). This read-only fallback is tied to a verified completed App receipt.
    const entries = known.entries.map((entry) => !entry.initializedAt && completedDates.has(entry.projectRoot)
        ? { ...entry, initializedAt: completedDates.get(entry.projectRoot) } : entry);
    return { known: entries, initializing, publishedIds, problem: [known.problem, problem].filter(Boolean).join(' ') || undefined };
}
