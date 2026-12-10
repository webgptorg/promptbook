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
    const registered = new Set(known.entries.map((entry) => entry.projectRoot));
    const publishedIds = new Map<string, string>();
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
                continue;
            }
        }
        if (draft.step !== 'done') {
            const projectName = typeof draft.title === 'string' && draft.title ? draft.title : `Project ${draft.engineId.slice(0, 8)}`;
            initializing.push({ engineId: draft.engineId, projectName, stagingRoot: staging.root, step: draft.step });
        }
    }
    return { known: known.entries, initializing, publishedIds, problem: [known.problem, problem].filter(Boolean).join(' ') || undefined };
}
