import { textDigest } from './state.js';
import { ensurePrivateDirectory, readPrivateFile, removePrivateFile, writePrivateFile } from '../files.js';
import { api, type ContractSchema } from '../../vendor/app-platform.js';
import { PtbkError } from '../../common/errors.js';

/** The App keeps recent editor revisions locally. The project's complete publication history is still in Git. */
const MAX_REVISIONS = 32;
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024;

/** A Book snapshot as the App contract exposes it. @private App Book editor history */
export type AppBookRevision = {
    readonly id: string;
    readonly agentId: string;
    readonly source: string;
    readonly createdBy: string;
    readonly createdAt: string;
};

/** A cached head needs only the digest, not a second copy of the Book. */
type BookRevisionHead = Omit<AppBookRevision, 'source'> & { readonly digest: string };

/** The exact vendor schema also checks restored local snapshots. */
const revisionSchema = api.Revision as ContractSchema<AppBookRevision>;

/** A namespace in the engine's private App state, never in the dashboard or a Git commit. */
function archiveName(agentId: string): string {
    return `book-revisions-${textDigest(agentId)}.json`;
}

/**
 * Recent versions saved through the App, with the original baseline. The caller serializes writes with Book saves.
 * The current source remains the actual project file, even if changed outside the App. No copies leave the engine.
 *
 * @private App Book editor history
 */
export class AppBookHistory {
    private readonly heads = new Map<string, BookRevisionHead | undefined>();

    public constructor(private readonly directory: string) {}

    /** The last App snapshot if the source is unchanged. Normal source reads do not load revision bodies again. */
    public async matchingHead(agentId: string, digest: string): Promise<BookRevisionHead | undefined> {
        if (!this.heads.has(agentId)) {
            const newest = (await this.read(agentId))[0];
            if (!this.heads.has(agentId)) this.cacheHead(agentId, newest);
        }
        const head = this.heads.get(agentId);
        return head?.digest === digest ? head : undefined;
    }

    /** Updates the lightweight head after a durable save. */
    private cacheHead(agentId: string, revision: AppBookRevision | undefined): void {
        if (!revision) this.heads.set(agentId, undefined);
        else {
            const { source, ...metadata } = revision;
            this.heads.set(agentId, { ...metadata, digest: textDigest(source) });
        }
    }

    /** Loads the newest snapshots first, refusing any inconsistent archive rather than replacing it silently. */
    public async read(agentId: string): Promise<readonly AppBookRevision[]> {
        const text = await readPrivateFile(this.directory, archiveName(agentId));
        if (text === undefined) return [];
        try {
            const rows: unknown = JSON.parse(text);
            if (!Array.isArray(rows) || rows.length > MAX_REVISIONS || Buffer.byteLength(text) > MAX_ARCHIVE_BYTES) {
                throw new Error('archive bounds');
            }
            return rows.map((row) => {
                const revision = revisionSchema.parse(row);
                if (revision.agentId !== agentId) throw new Error('nonmatching agent');
                return revision;
            });
        } catch {
            throw new PtbkError('A local App Book revision archive could not be read.', { kind: 'configuration' });
        }
    }

    /** Writes a bounded archive atomically, newest first. Identical revision IDs are retained just once. */
    public async remember(known: readonly AppBookRevision[], revision: AppBookRevision): Promise<readonly AppBookRevision[]> {
        if (known[0]?.id === revision.id) return known;
        const rows = [revision, ...known.filter((entry) => entry.id !== revision.id)].slice(0, MAX_REVISIONS);
        let text = JSON.stringify(rows);
        while (Buffer.byteLength(text) > MAX_ARCHIVE_BYTES && rows.length > 1) {
            rows.pop();
            text = JSON.stringify(rows);
        }
        await ensurePrivateDirectory(this.directory);
        await writePrivateFile(this.directory, archiveName(revision.agentId), text);
        this.cacheHead(revision.agentId, revision);
        return rows;
    }

    /** Removes the App history for a deleted identity. The project's Git history is not changed. */
    public async forget(agentId: string): Promise<void> {
        this.heads.delete(agentId);
        await removePrivateFile(this.directory, archiveName(agentId));
    }
}
