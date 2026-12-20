/** Only time spent eligible for dispatch counts. */
const MAX_READY_WAIT_MS = 2 * 60 * 60_000;

/** Leave four ordinary priority starts between opportunities that bypass priority. */
const PRIORITY_STARTS_PER_TURN = 4;

/**
 * Preserves configured priority, but gives the oldest eligible occurrence a bounded share of compatible starts.
 * The caller still checks resources and claims the work. Skipping a blocked candidate does not spend the turn.
 *
 * @private task scheduling
 */
export class FairDispatch {
    private readonly readySince = new Map<string, number>();
    private priorityStarts = 0;

    /** Tracks continuously ready occurrences, not definitions waiting on conditions or already claimed. */
    public observe(ready: Iterable<string>, now: number): void {
        const keys = new Set(ready);
        for (const key of this.readySince.keys()) {
            if (!keys.has(key)) this.readySince.delete(key);
        }
        for (const key of keys) {
            if (!this.readySince.has(key)) this.readySince.set(key, now);
        }
    }

    /** Returns the aged queue in FIFO order. Only use it when the priority burst is spent. */
    public aged(ready: Iterable<string>, now: number): string[] {
        return [...ready]
            .filter((key) => now - (this.readySince.get(key) ?? now) >= MAX_READY_WAIT_MS)
            .sort((a, b) => this.readySince.get(a)! - this.readySince.get(b)!);
    }

    /** Whether the next compatible start can go to aged work, if there is any. */
    public get owesTurn(): boolean {
        return this.priorityStarts >= PRIORITY_STARTS_PER_TURN;
    }

    /** Counts only actual admissions, independently of how or when the run finishes. */
    public started(key: string, aged: boolean): void {
        this.readySince.delete(key);
        this.priorityStarts = aged ? 0 : Math.min(PRIORITY_STARTS_PER_TURN, this.priorityStarts + 1);
    }
}
