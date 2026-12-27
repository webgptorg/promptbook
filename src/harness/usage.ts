import { createHash } from 'node:crypto';
import { runProcess } from '../common/process.js';
import { toolRuntime } from '../tools/model.js';
import { AppServer } from './plugins/openai-codex/app-server.js';
import type { HarnessContext, HarnessInspection } from './types.js';

/** One provider-defined usage meter. Null is unknown, never zero; units and periods need not be standardized. @private harness usage */
export type HarnessUsageMeter = {
    id: string; label: string; kind: string; scope: string | null; usedPercent: number | null;
    used: number | null; total: number | null; remaining: number | null; unit: string | null;
    windowDurationMinutes: number | null; resetsAt: string | null; unlimited: boolean;
};

/** Current account observation only; neither this snapshot nor raw provider data is persisted. @private harness usage */
export type HarnessUsageSnapshot = {
    status: 'fresh' | 'stale' | 'unavailable' | 'unsupported'; observedAt: string | null;
    meters: HarnessUsageMeter[]; plan: string | null; settingsUrl: string | null; sharedWith: string[];
};

/** A provider may expose arbitrary new meter names. Never forward arbitrary objects or diagnostics. */
type RecordValue = Record<string, unknown>;
/** A safe object reader for untrusted provider JSON. */
const obj = (value: unknown): RecordValue => value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
/** Accept only finite, nonnegative quantities. */
const num = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
/** Decimal amounts in Codex's documented spend-control schema may be strings. */
const decimal = (value: unknown): number | null => typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? num(Number(value)) : num(value);
/** Short printable identifiers/labels, never full provider diagnostics. */
const label = (value: unknown): string | null => typeof value === 'string' && /^[\p{L}\p{N} ._:/()+-]{1,256}$/u.test(value) ? value : null;
/** Normalize a provider's ISO timestamp or epoch seconds, without guessing a reset from a window length. */
function reset(value: unknown): string | null {
    const ms = typeof value === 'number' ? value * 1000 : typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(ms) && ms > 0 && ms < 253402300800000 ? new Date(ms).toISOString() : null;
}
/** Use a stable, opaque identifier; a provider can add arbitrary new quota keys. */
function meter(id: string, name: string, fields: Partial<HarnessUsageMeter>): HarnessUsageMeter {
    return { id: createHash('sha256').update(id).digest('hex').slice(0, 24), label: name, kind: 'quota', scope: null, usedPercent: null,
        used: null, total: null, remaining: null, unit: null, windowDurationMinutes: null, resetsAt: null, unlimited: false, ...fields };
}
/** A provider-reported window length, not an assumed set of limits. */
function windowName(minutes: number | null, fallback: string): string {
    if (!minutes) return fallback;
    if (minutes % 1440 === 0) return minutes === 10080 ? 'Weekly limit' : minutes === 1440 ? 'Daily limit' : `${minutes / 1440}-day limit`;
    return minutes % 60 === 0 ? `${minutes / 60}-hour limit` : `${minutes}-minute limit`;
}
/** Percentage only when a positive denominator is actually reported. */
function percent(used: number | null, total: number | null): number | null {
    return used !== null && total !== null && total > 0 ? num(used / total * 100) : null;
}
/** Native provider data, independently of the transport and cached observation time. */
type Reading = { meters: HarnessUsageMeter[]; plan: string | null; stale?: boolean };

/** Codex app-server account/rateLimits/read, including every returned limit ID. @private harness usage */
export function codexUsage(value: unknown): Reading {
    const data = obj(value);
    const limits = Object.entries(obj(data.rateLimitsByLimitId));
    if (!limits.length && data.rateLimits) limits.push(['default', data.rateLimits]);
    const meters: HarnessUsageMeter[] = [];
    let plan: string | null = null;
    for (const [id, raw] of limits) {
        const entry = obj(raw);
        plan ??= label(entry.planType);
        const scope = label(entry.limitName) ?? (id === 'default' || id === 'codex' ? null : label(id));
        for (const key of ['primary', 'secondary']) {
            const window = obj(entry[key]);
            const usedPercent = num(window.usedPercent);
            if (usedPercent === null) continue;
            const minutes = num(window.windowDurationMins);
            meters.push(meter(id + ':' + key, windowName(minutes, key === 'primary' ? 'Primary limit' : 'Secondary limit'), { scope, usedPercent, windowDurationMinutes: minutes && minutes > 0 ? minutes : null, resetsAt: reset(window.resetsAt) }));
        }
        const credits = obj(entry.credits);
        const balance = decimal(credits.balance);
        if (balance !== null || credits.unlimited === true || typeof credits.hasCredits === 'boolean') {
            meters.push(meter(id + ':credits', 'Credits', { kind: 'credits', scope, remaining: balance, unit: 'credits', unlimited: credits.unlimited === true }));
        }
        const individual = obj(entry.individualLimit);
        const used = decimal(individual.used);
        const total = decimal(individual.limit);
        const unlimited = individual.limit === 'unlimited';
        const remainingPercent = num(individual.remainingPercent);
        if (used !== null || total !== null || remainingPercent !== null || unlimited) meters.push(meter(id + ':individual', 'Individual spending limit', {
            kind: 'budget', scope, used, total, unlimited, usedPercent: unlimited ? null : percent(used, total) ?? (remainingPercent !== null && remainingPercent <= 100 ? 100 - remainingPercent : null),
            unit: label(individual.unit) ?? 'credit', resetsAt: reset(individual.resetsAt),
        }));
    }
    const available = num(obj(data.rateLimitResetCredits).availableCount);
    if (available !== null) meters.push(meter('resets', 'Limit reset credits', { kind: 'credits', remaining: available, unit: 'credits' }));
    return { meters, plan };
}

/** Claude Code's structured /usage report, not a model response or terminal scrape. @private harness usage */
export function claudeUsage(value: unknown): Reading {
    const data = obj(obj(value).rate_limits);
    const meters: HarnessUsageMeter[] = [];
    for (const [index, raw] of (Array.isArray(data.limits) ? data.limits : []).entries()) {
        const entry = obj(raw);
        const usedPercent = num(entry.percent);
        if (usedPercent === null) continue;
        const kind = label(entry.kind) ?? 'quota';
        const scope = obj(entry.scope);
        const name = label(obj(scope.model).display_name) ?? label(obj(scope.surface).display_name) ?? label(entry.group);
        const minutes = kind === 'five_hour' ? 300 : kind === 'seven_day' || kind.startsWith('weekly_') ? 10080 : null;
        meters.push(meter(kind + ':' + index, windowName(minutes, kind === 'session' ? 'Session limit' : kind.replace(/_/g, ' ')), { scope: name, usedPercent, windowDurationMinutes: minutes, resetsAt: reset(entry.resets_at) }));
    }
    const extra = obj(data.extra_usage);
    if (extra.is_enabled === true) {
        const currency = typeof extra.currency === 'string' && /^[A-Z]{3}$/.test(extra.currency.toUpperCase()) ? extra.currency.toUpperCase() : null;
        const divisor = currency ? 10 ** new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits! : 1;
        const amount = (value: unknown) => { const quantity = num(value); return quantity === null ? null : quantity / divisor; };
        const used = amount(extra.used_credits);
        const total = amount(extra.monthly_limit);
        meters.push(meter('extra', 'Extra usage', { kind: 'budget', used, total, usedPercent: num(extra.utilization) ?? percent(used, total), unit: currency ?? 'minor units', resetsAt: reset(extra.resets_at) }));
    }
    return { meters, plan: null };
}

/** Copilot SDK account.getQuota. A past reset may actually be the provider cache timestamp, so never present it as a reset. @private harness usage */
export function copilotUsage(value: unknown, now = Date.now()): Reading {
    const data = obj(value);
    const details = obj(data.details);
    const meters: HarnessUsageMeter[] = [];
    const snapshots = details.provider === 'copilot' ? obj(details.snapshots) : obj(data.quotaSnapshots);
    const modern = Array.isArray(data.meters);
    let stale = !modern;
    const known = new Set<string>();
    for (const [index, raw] of (Array.isArray(data.meters) ? data.meters : []).entries()) {
        const entry = obj(raw);
        const id = label(entry.id) ?? 'unknown-' + index;
        const left = num(entry.percentRemaining);
        const unlimited = entry.unlimited === true;
        const snapshot = obj(snapshots[id]);
        const used = num(snapshot.usedRequests);
        const total = num(snapshot.entitlementRequests);
        const at = reset(entry.resetsAt);
        const duration = typeof entry.windowDuration === 'string' ? entry.windowDuration.match(/^P(?:(\d+)W|(\d+)D|T(\d+)H|T(\d+)M)$/) : null;
        const minutes = duration ? Number(duration[1] ?? 0) * 10080 + Number(duration[2] ?? 0) * 1440 + Number(duration[3] ?? 0) * 60 + Number(duration[4] ?? 0) : null;
        known.add(id);
        meters.push(meter(id + ':' + index, (label(id) ?? 'Provider limit').replace(/_/g, ' '), {
            scope: label(entry.windowDisplayName), unlimited, used, total,
            usedPercent: unlimited ? null : left !== null && left <= 100 ? 100 - left : percent(used, total),
            unit: snapshot.tokenBasedBilling === true ? 'AI credits' : used !== null || total !== null ? 'requests' : null,
            resetsAt: snapshot.resetDateEstimated === true || !at || Date.parse(at) <= now ? null : at,
            windowDurationMinutes: minutes && minutes > 0 ? minutes : null,
        }));
    }
    for (const [id, raw] of Object.entries(snapshots)) {
        const entry = obj(raw);
        const used = num(entry.usedRequests);
        const total = num(entry.entitlementRequests);
        const unlimited = entry.isUnlimitedEntitlement === true || entry.entitlementRequests === -1;
        const left = num(entry.remainingPercentage);
        const at = details.provider === 'copilot' && num(entry.resetDateEpochMs) !== null
            ? reset(Number(entry.resetDateEpochMs) / 1000) : reset(entry.resetDate);
        if (!known.has(id) && (used !== null || total !== null || left !== null || unlimited)) {
            if (!at || Date.parse(at) <= now + 60_000) stale = true;
            meters.push(meter(id, (label(id) ?? 'Provider limit').replace(/_/g, ' '), { used, total, unlimited,
                usedPercent: unlimited ? null : percent(used, total) ?? (left !== null && left <= 100 ? 100 - left : null),
                unit: entry.tokenBasedBilling === true ? 'AI credits' : 'requests',
                resetsAt: at && Date.parse(at) > now + 60_000 && entry.resetDateEstimated !== true ? at : null }));
        }
        const overage = num(entry.overage);
        const cap = num(entry.overageEntitlement);
        if (cap !== null || overage !== null && overage > 0) meters.push(meter(id + ':overage', 'Additional usage', {
            scope: label(id), kind: 'budget', used: overage, total: cap, usedPercent: percent(overage, cap),
            unit: entry.tokenBasedBilling === true ? 'AI credits' : 'requests',
        }));
    }
    if (details.provider === 'm365' && details.acquisitionStatus === 'succeeded') {
        const snapshot = obj(details.snapshot);
        const used = num(snapshot.consumedQuantity);
        const total = num(snapshot.entitledQuantity);
        const remaining = num(snapshot.availableQuantity);
        if (used !== null || total !== null || remaining !== null || snapshot.entitledQuantity === -1) meters.push(meter('m365:advisory', 'Microsoft 365 AI credits', {
            kind: 'credits', used, total, remaining, unit: 'AI credits', unlimited: snapshot.entitledQuantity === -1,
        }));
    }
    return { meters, plan: null, stale };
}

/** Provider settings links are fixed HTTPS destinations, not provider-returned URLs. @private harness usage */
export function usageSettings(id: string, apiKey: boolean): string | null {
    switch (id) {
        case 'openai-codex': return apiKey ? 'https://platform.openai.com/usage' : 'https://chatgpt.com/codex/settings/usage';
        case 'claude-code': return apiKey ? 'https://console.anthropic.com/settings/usage' : 'https://claude.ai/settings/usage';
        case 'github-copilot': return 'https://github.com/settings/copilot';
        case 'gemini': return apiKey ? 'https://aistudio.google.com/usage' : 'https://gemini.google.com/';
        case 'qwen-code': return 'https://chat.qwen.ai/';
        case 'opencode': return 'https://opencode.ai/';
        default: return null;
    }
}

/** The first version with a structured headless /usage result. Older CLI builds must never get an inference prompt. */
function supportsClaudeUsage(version: string | undefined): boolean {
    const parts = version?.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
    if (!parts) return false;
    const [, major, minor, patch] = parts.map(Number);
    return major! > 2 || major === 2 && (minor! > 1 || minor === 1 && patch! >= 273);
}

/** Framing used by the official Copilot SDK's owned CLI stdio transport. */
function frame(id: number, method: string, params: object): string {
    const json = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    return `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`;
}

/** Read account quota over native headless RPC, without creating an agent session or extracting credentials. */
async function readCopilot(context: HarnessContext, executablePath: string): Promise<Reading> {
    let controls: { write: (text: string) => void; end: () => void } | undefined;
    let buffer = Buffer.alloc(0);
    let response: unknown;
    let stage = 1;
    let legacy = false;
    const abort = new AbortController();
    await runProcess(executablePath, ['--headless', '--no-auto-update', '--stdio'], {
        cwd: context.projectRoot, env: context.env, timeoutMs: 20_000, signal: abort.signal, maxOutputBytes: 64 * 1024,
        stdinController: stdin => { controls = stdin; stdin.write(frame(1, 'connect', { supportedTaskKinds: ['agent', 'client', 'shell'] })); },
        onStdoutChunk: chunk => {
            buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
            if (buffer.length > 1024 * 1024) { abort.abort(); return; }
            while (true) {
                const end = buffer.indexOf('\r\n\r\n');
                if (end < 0) return;
                const length = Number(/^Content-Length: (\d+)$/im.exec(buffer.subarray(0, end).toString())?.[1]);
                if (!Number.isSafeInteger(length) || length < 1 || length > 1024 * 1024) { abort.abort(); return; }
                if (buffer.length < end + 4 + length) return;
                const body = buffer.subarray(end + 4, end + 4 + length).toString();
                buffer = buffer.subarray(end + 4 + length);
                let message: RecordValue;
                try { message = obj(JSON.parse(body)); } catch { abort.abort(); return; }
                if (message.id !== stage) continue;
                if (stage === 1 && obj(message.error).code === -32601 && !legacy) {
                    legacy = true; controls?.write(frame(1, 'ping', {}));
                } else if (stage === 1 && !message.error) {
                    stage = 2; controls?.write(frame(2, 'account.getQuota', {}));
                } else {
                    if (stage === 2 && !message.error) response = message.result;
                    controls?.end(); abort.abort(); return;
                }
            }
        },
    });
    return copilotUsage(response);
}

/** Only native, official, metadata-only operations. API keys do not imply access to organization billing. */
async function readNative(context: HarnessContext, inspection: HarnessInspection): Promise<Reading> {
    const path = inspection.executablePath!;
    if (inspection.id === 'openai-codex') {
        const server = await AppServer.open({ executablePath: path, cwd: context.projectRoot, env: context.env, client: 'promptbook-usage' });
        try { return codexUsage(await server.request('account/rateLimits/read')); }
        finally { server.close(); await server.exited; }
    }
    if (inspection.id === 'claude-code') {
        let reading: Reading = { meters: [], plan: null };
        await runProcess(path, ['-p', '/usage', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--restricted', '--tools', '', '--strict-mcp-config', '--setting-sources', ''], {
            cwd: context.projectRoot, env: context.env, timeoutMs: 20_000, maxOutputBytes: 64 * 1024,
            onStdoutLine: line => {
                try { const report = obj(JSON.parse(line)).usage_report; if (report) reading = claudeUsage(report); } catch { /* non-JSON output is not usage */ }
            },
        });
        return reading;
    }
    return await readCopilot(context, path);
}

/** Five-minute memory-only cache, with in-flight deduplication and a minimum interval for explicit refreshes. @private harness usage */
export class HarnessUsageService {
    private readonly previous = new Map<string, { at: number; snapshot: HarnessUsageSnapshot }>();
    private readonly pending = new Map<string, Promise<HarnessUsageSnapshot>>();
    private generation = 0;

    /** Injectable provider reader and clock keep cache behavior deterministic in tests. */
    public constructor(private readonly reader = readNative, private readonly clock = Date.now) {}

    /** Clear previous observations on account/config transitions; in-flight reads cannot repopulate them. */
    public invalidate(): void {
        this.generation++;
        this.previous.clear();
        this.pending.clear();
    }

    /** Fetch a snapshot for this exact configured connection without sending a model request. */
    public async read(context: HarnessContext, inspection: HarnessInspection, refresh = false, sharedWith: string[] = []): Promise<HarnessUsageSnapshot> {
        const settingsUrl = usageSettings(inspection.id, context.tool?.authentication === 'API_KEY');
        const empty = (status: HarnessUsageSnapshot['status']): HarnessUsageSnapshot => ({ status, observedAt: null, meters: [], plan: null, settingsUrl, sharedWith });
        if (!context.tool || context.tool.authentication !== 'NATIVE' || toolRuntime(context.tool) !== 'official' ||
            !['openai-codex', 'claude-code', 'github-copilot'].includes(inspection.id) ||
            inspection.id === 'claude-code' && (!supportsClaudeUsage(inspection.version) || Boolean(context.env.CLAUDE_CODE_OAUTH_TOKEN) ||
                Boolean(context.env.ANTHROPIC_BASE_URL && context.env.ANTHROPIC_BASE_URL !== 'https://api.anthropic.com') ||
                Boolean(context.env.CLAUDE_CODE_USE_BEDROCK || context.env.CLAUDE_CODE_USE_VERTEX || context.env.CLAUDE_CODE_USE_FOUNDRY)) ||
            inspection.id === 'github-copilot' && Boolean(context.env.COPILOT_PROVIDER_BASE_URL)) return empty('unsupported');
        if (!inspection.executablePath || inspection.problem === 'unstartable' || inspection.authenticated === false || !inspection.installed) return empty('unavailable');
        // Explicit profile identity only: do not infer equality from a subscription name. No credential strings are stored.
        const key = createHash('sha256').update(JSON.stringify([sharedWith.length && context.tool.accountProfile ? context.tool.accountProfile : context.tool.name, context.tool.accountProfile, context.tool.variant, context.tool.authentication, toolRuntime(context.tool), inspection.id, inspection.version, settingsUrl, context.env.CODEX_HOME, context.env.CLAUDE_CONFIG_DIR, context.env.HOME, context.env.USERPROFILE, context.env.COPILOT_HOME, context.env.CLAUDE_SECURESTORAGE_CONFIG_DIR])).digest('hex');
        const old = this.previous.get(key);
        const now = this.clock();
        const active = this.pending.get(key);
        if (active) return { ...await active, sharedWith };
        if (old && now - old.at < (refresh ? 15_000 : 300_000)) return { ...old.snapshot, sharedWith };
        const generation = this.generation;
        const operation = (async () => {
            let snapshot: HarnessUsageSnapshot;
            try {
                const current = await this.reader(context, inspection);
                snapshot = current.meters.length ? { ...empty(current.stale ? 'stale' : 'fresh'), observedAt: current.stale ? null : new Date(this.clock()).toISOString(), meters: current.meters.slice(0, 128), plan: current.plan } : empty('unavailable');
            } catch { snapshot = empty('unavailable'); }
            if (generation !== this.generation) return empty('unavailable');
            if (snapshot.status === 'unavailable' && old?.snapshot.meters.length) snapshot = { ...old.snapshot, status: 'stale', sharedWith };
            this.previous.set(key, { at: this.clock(), snapshot });
            while (this.previous.size > 256) this.previous.delete(this.previous.keys().next().value!);
            return snapshot;
        })();
        this.pending.set(key, operation);
        try { return await operation; }
        finally { if (this.pending.get(key) === operation) this.pending.delete(key); }
    }
}
