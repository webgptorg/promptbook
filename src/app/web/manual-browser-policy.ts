import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import ipaddr from 'ipaddr.js';

/**
 * Navigation policy only, not a network sandbox. Validate DNS before an explicit navigation and withhold the
 * screen of a restricted destination. Chromium's subresources and connection-time DNS are not constrained.
 * @private App manual browser
 */
export class ManualBrowserPolicy {
    private readonly approvals = new Map<string, { allowed: boolean; expires: number }>();
    public constructor(
        private readonly refused: (origin: string) => boolean,
        private readonly resolve: (host: string, options: { all: true }) => Promise<LookupAddress[]> = lookup,
    ) {}

    /** A recent, successful DNS check for an exact external HTTPS origin. */
    public allowed(origin: string): boolean {
        const entry = this.approvals.get(origin);
        return Boolean(entry?.allowed && entry.expires > Date.now());
    }

    /** Fail closed with bounded cache; mixed public/private answers are not accepted. */
    public async check(origin: string): Promise<boolean> {
        const cached = this.approvals.get(origin);
        if (cached && cached.expires > Date.now()) return cached.allowed;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const url = new URL(origin);
            const host = url.hostname;
            if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password ||
                !host.includes('.') || host.endsWith('.') || host.startsWith('[') || /^[0-9.]+$/.test(host) ||
                /\.(?:localhost|local|internal|lan|home|test|invalid|example|onion|arpa)$/i.test(host) || this.refused(origin)) return false;
            const addresses = await Promise.race([
                this.resolve(host, { all: true }),
                new Promise<LookupAddress[]>(resolve => { timer = setTimeout(() => resolve([]), 3_000); timer.unref(); }),
            ]);
            const allowed = addresses.length > 0 && addresses.every(({address}) => ipaddr.process(address).range() === 'unicast');
            if (this.approvals.size >= 256) this.approvals.delete(this.approvals.keys().next().value!);
            this.approvals.set(origin, { allowed, expires: Date.now() + (allowed ? 30_000 : 5_000) });
            return allowed;
        } catch { return false; }
        finally { if (timer) clearTimeout(timer); }
    }
}
