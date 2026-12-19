import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { link, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promptbookAppData } from '../common/app-data.js';
import { ensureDirectory, sha256, writeJsonAtomic } from '../common/fs.js';
import { isProcessAlive } from '../common/process.js';

/** Covers the replacement's startup and its bounded supervisor rollback. */
const RESTART_GATE_MS = 30 * 60_000;

/** The installation lock is also the admission gate. Legacy locks have no lease id or handoff. */
type GateRecord = {
    readonly pid: number;
    readonly project: string;
    readonly at: string;
    readonly id?: string;
    readonly restart?: { readonly pid: number; readonly until: number };
};

/**
 * Same-user engines of one installation see the same gate. Claims read it synchronously just before starting,
 * so a peer can report quiescence through its control endpoint without racing a new claim in that engine.
 *
 * @private engine self-update
 */
export class InstallationUpdateGate {
    private readonly path: string;

    public constructor(installation: string, env: NodeJS.ProcessEnv) {
        this.path = join(promptbookAppData(env), 'updates', `${sha256(installation).slice(0, 24)}.lock`);
    }

    /** Read local coordination state, not project-supplied configuration. */
    private read(): GateRecord | undefined {
        try {
            return JSON.parse(readFileSync(this.path, 'utf8')) as GateRecord | undefined;
        } catch {
            return undefined;
        }
    }

    /** A dead worker leaves no gate, unless its live supervisor is still replacing it. */
    private alive(record: GateRecord | undefined): boolean {
        return Boolean(record && (isProcessAlive(record.pid) || (record.restart && record.restart.until > Date.now() && isProcessAlive(record.restart.pid))));
    }

    /** A peer (not the installing project's replacement) must hold new admissions. */
    public heldByPeer(project: string): boolean {
        const holder = this.read();
        return holder?.project !== project && this.alive(holder);
    }

    /** Lock and gate become visible together with a complete record. */
    public async acquire(project: string): Promise<string | undefined> {
        await ensureDirectory(dirname(this.path));
        const id = randomUUID();
        const temporary = `${this.path}.${id}.tmp`;
        const record: GateRecord = { id, pid: process.pid, project, at: new Date().toISOString() };
        try {
            await writeFile(temporary, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    await link(temporary, this.path);
                    return id;
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
                    const holder = this.read();
                    // A legacy writer may be filling a newly created lock. An unreadable record is not a dead owner.
                    if (!holder || this.alive(holder)) return undefined;
                    rmSync(this.path, { force: true });
                }
            }
            return undefined;
        } finally {
            await rm(temporary, { force: true }).catch(() => undefined);
        }
    }

    /** Recheck a lease before changing the loaded installation. */
    public owns(id: string): boolean {
        return this.read()?.id === id;
    }

    /** The verified replacement releases the exact lease after notifying waiting peers. */
    public async handoff(id: string): Promise<boolean> {
        const holder = this.read();
        if (holder?.id !== id) return false;
        await writeJsonAtomic(this.path, { ...holder, restart: { pid: process.ppid, until: Date.now() + RESTART_GATE_MS } }, { mode: 0o600 });
        return true;
    }

    /** Do not remove a subsequent updater's lease. */
    public release(id: string): void {
        if (this.owns(id)) rmSync(this.path, { force: true });
    }
}
