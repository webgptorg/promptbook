import { canonicalEnumValue, matchEnum, matchProperty } from '../common/naming.js';
import { compareVersions } from '../common/semver.js';
import { ENGINE_VERSION } from '../common/version.js';
import { environmentReference } from '../tools/environment.js';
import { HARNESS_VARIANTS, THINKING_LEVELS, harnessPluginId, harnessVariantOf, toolRuntime, type BrowserToolRecord, type HarnessToolRecord, type ToolRecord } from '../tools/model.js';
import { parseTools, serializeTool, type ConfigProblem } from '../tools/normalize.js';

/**
 * The fixed version assumed for a configuration without `promptbookVersion`: the version inspected before versioned
 * configuration existed. It never moves with future releases and is never guessed from the document's shape.
 *
 * @private configuration migrations
 */
export const PRE_VERSIONING_BASELINE = '0.119.0-21';

/**
 * One version-targeted transformation of the configuration. A step only transforms its assigned behavior: it never
 * sets `promptbookVersion`, commits or performs task work (the coordinator owns those).
 *
 * @private configuration migrations
 */
export type ConfigurationMigration = {
    /** The engine release that introduced this configuration behavior. */
    readonly target: string;
    /** One-line description for the migration commit body. */
    readonly title: string;
    /** Transforms a clone of the configuration in place; returns explanations and problems needing repair. */
    readonly migrate: (raw: Record<string, unknown>) => { readonly notes: readonly string[]; readonly problems: readonly ConfigProblem[] };
};

/**
 * Version state of a configuration relative to the running engine.
 *
 * @private configuration migrations
 */
export type MigrationPlan =
    /** Saved and running versions are equal: nothing to migrate. */
    | { readonly kind: 'current'; readonly version: string }
    /** The engine is newer: these sparse steps (possibly none) apply, then the version advances to `to`. */
    | { readonly kind: 'migrate'; readonly from: string; readonly to: string; readonly fromBaseline: boolean; readonly steps: readonly ConfigurationMigration[] }
    /** The configuration was written by a newer engine: offer an update, never downgrade. */
    | { readonly kind: 'older-engine'; readonly saved: string; readonly engine: string }
    /** `promptbookVersion` is malformed: a configuration problem, not permission to assume a version. */
    | { readonly kind: 'invalid'; readonly reason: string };

/**
 * Old-to-canonical boolean setting paths of the first migration (values, including false, are preserved).
 *
 * @private configuration migrations
 */
export const LEGACY_BOOLEAN_PATHS: ReadonlyArray<readonly [string, string]> = [
    ['execution.commit', 'execution.isCommitEnabled'],
    ['execution.isolate', 'execution.isIsolated'],
    ['execution.normalizeLineEndings', 'execution.isLineEndingNormalizationEnabled'],
    ['execution.allowCredits', 'execution.isCreditFallbackAllowed'],
    ['execution.questions', 'execution.isQuestionsEnabled'],
    ['execution.preserveLogs', 'execution.isLogPreservationEnabled'],
    ['execution.autoMigrate', 'execution.isAutoMigrateEnabled'],
    ['traces.commit', 'traces.isCommitted'],
    ['traces.ignoreVideos', 'traces.isVideoIgnored'],
    ['traces.recordVideo', 'traces.isVideoRecordingEnabled'],
    ['server.enabled', 'server.isEnabled'],
    ['service.persist', 'service.isPersistent'],
    ['discovery.enabled', 'discovery.isEnabled'],
    ['learning.enabled', 'learning.isEnabled'],
];

/**
 * Name of the browser tool produced from the former singleton browser setting.
 *
 * @private configuration migrations
 */
export const MIGRATED_BROWSER_NAME = 'project-browser';

/**
 * Reads a nested object member (undefined for anything else).
 */
function child(object: Record<string, unknown>, path: string): { parent?: Record<string, unknown>; key: string; value: unknown } {
    const parts = path.split('.');
    let current: unknown = object;
    for (const part of parts.slice(0, -1)) {
        if (current === null || typeof current !== 'object' || Array.isArray(current)) return { key: parts[parts.length - 1]!, value: undefined };
        current = (current as Record<string, unknown>)[part];
    }
    if (current === null || typeof current !== 'object' || Array.isArray(current)) return { key: parts[parts.length - 1]!, value: undefined };
    const parent = current as Record<string, unknown>;
    const key = parts[parts.length - 1]!;
    return { parent, key, value: parent[key] };
}

/**
 * Deletes an object that became empty after a move.
 */
function pruneEmpty(raw: Record<string, unknown>, path: string): void {
    const { parent, key, value } = child(raw, path);
    if (parent && value !== null && typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length) delete parent[key];
}

/**
 * Browser variant implied by a legacy executable (a selected Chrome-compatible implementation stays selected).
 */
function browserVariantOf(executable: unknown): BrowserToolRecord['variant'] {
    if (typeof executable !== 'string') return 'CHROME';
    if (/edge/i.test(executable)) return 'EDGE';
    if (/chromium/i.test(executable)) return 'CHROMIUM';
    return 'CHROME';
}

/**
 * Whether two records describe the same instance (recovery of an interrupted pass must not duplicate tools).
 */
function sameInstance(a: ToolRecord, b: ToolRecord): boolean {
    return a.type === b.type && a.variant === b.variant && a.name === b.name;
}

/**
 * The first migration: the former singleton `browser` and per-harness `harnesses` map become named `tools`; known
 * boolean settings get their `is`-prefixed canonical names; autosync is introduced switched off and the superseded
 * auto-pull/auto-push settings are retired. Profiles, sessions, native logins and secrets are never touched.
 */
const UNIFIED_TOOLS_MIGRATION: ConfigurationMigration = {
    target: '0.119.0-22',
    title: 'Unified named tools, canonical configuration spelling and opt-in Git autosync (off)',
    migrate: (raw) => {
        const notes: string[] = [];
        const problems: ConfigProblem[] = [];
        // Canonical boolean names (false is a value, not an omission).
        for (const [legacy, canonical] of LEGACY_BOOLEAN_PATHS) {
            const old = child(raw, legacy);
            if (!old.parent || old.value === undefined) continue;
            const target = child(raw, canonical);
            if (target.value !== undefined && target.value !== old.value) {
                problems.push({ location: `ptbk.json › ${legacy}`, message: `both ${legacy} and ${canonical} are set with different values; ptbk keeps both until one is removed`, severity: 'error' });
                continue;
            }
            delete old.parent[old.key];
            const parts = canonical.split('.');
            let object = raw;
            for (const part of parts.slice(0, -1)) {
                if (object[part] === null || typeof object[part] !== 'object' || Array.isArray(object[part])) object[part] = {};
                object = object[part] as Record<string, unknown>;
            }
            object[parts[parts.length - 1]!] = old.value;
            notes.push(`${legacy} → ${canonical} (${JSON.stringify(old.value)})`);
        }

        // Existing legitimate tool records are kept (never duplicated or overwritten on recovery).
        const existing = parseTools(raw.tools);
        const tools: unknown[] = Array.isArray(raw.tools) ? [...(raw.tools as unknown[])] : [];
        const taken = new Map(existing.tools.map((tool) => [tool.name, tool] as const));
        // `legacy` carries this release's per-tool model preferences as raw fields; a later step converts them.
        const add = (record: ToolRecord, legacy: Readonly<Record<string, unknown>> = {}): boolean => {
            const present = taken.get(record.name);
            if (present) {
                if (sameInstance(present, record)) return true;
                problems.push({ location: `ptbk.json › tools`, message: `a migrated ${record.type} "${record.name}" collides with an existing tool of the same name; the legacy setting is kept for repair`, severity: 'error' });
                return false;
            }
            taken.set(record.name, record);
            tools.push({ ...serializeTool(record), ...legacy });
            return true;
        };

        // The former singleton browser (including its effective default) becomes one named BROWSER tool.
        if (!existing.tools.some((tool) => tool.type === 'BROWSER')) {
            const legacy = raw.browser !== null && typeof raw.browser === 'object' && !Array.isArray(raw.browser) ? (raw.browser as Record<string, unknown>) : {};
            const profileValue = legacy.profile;
            const profile: BrowserToolRecord['profile'] =
                profileValue === undefined || profileValue === 'global'
                    ? { source: 'MANAGED_GLOBAL' }
                    : profileValue === 'isolated'
                      ? { source: 'PROJECT' }
                      : profileValue === 'user'
                        ? { source: 'USER_EXISTING' }
                        : typeof profileValue === 'string' && profileValue.trim()
                          ? { source: 'CUSTOM', path: profileValue }
                          : { source: 'MANAGED_GLOBAL' };
            if (profileValue !== undefined && typeof profileValue !== 'string') problems.push({ location: 'ptbk.json › browser.profile', message: 'expected global, isolated, user or a path; the default managed profile was used', severity: 'warning' });
            const record: BrowserToolRecord = {
                type: 'BROWSER',
                variant: browserVariantOf(legacy.executable),
                name: MIGRATED_BROWSER_NAME,
                isEnabled: true,
                profile,
                isHeadless: legacy.mode !== 'headful',
                ...(typeof legacy.executable === 'string' && legacy.executable.trim() ? { executable: legacy.executable } : {}),
            };
            if (add(record)) {
                const unknown = Object.keys(legacy).filter((key) => !['profile', 'mode', 'executable'].includes(key));
                if (unknown.length) problems.push({ location: 'ptbk.json › browser', message: `unknown browser fields ${unknown.join(', ')} are kept for review`, severity: 'warning' });
                else delete raw.browser;
                notes.push(`browser → tools "${MIGRATED_BROWSER_NAME}" (${record.variant}, profile ${profile.source}${profile.path ? ` ${profile.path}` : ''}, ${record.isHeadless ? 'headless' : 'headful'})`);
            }
        } else if (raw.browser !== undefined) {
            problems.push({ location: 'ptbk.json › browser', message: 'the former browser setting coexists with browser tools; it is ignored and kept for review', severity: 'warning' });
        }

        // Each configured harness becomes a named HARNESS tool, preserving order, enabled state and preferences.
        if (raw.harnesses !== undefined) {
            if (raw.harnesses === null || typeof raw.harnesses !== 'object' || Array.isArray(raw.harnesses)) {
                problems.push({ location: 'ptbk.json › harnesses', message: 'expected an object keyed by harness identifier; kept for repair', severity: 'error' });
            } else {
                const remaining: Record<string, unknown> = {};
                for (const [id, value] of Object.entries(raw.harnesses as Record<string, unknown>)) {
                    const variant = harnessVariantOf(id) ?? matchEnum(id, HARNESS_VARIANTS);
                    if (!variant || value === null || typeof value !== 'object' || Array.isArray(value)) {
                        problems.push({ location: `ptbk.json › harnesses.${id}`, message: 'unknown harness or invalid entry; kept for repair', severity: 'error' });
                        remaining[id] = value;
                        continue;
                    }
                    const entry = value as Record<string, unknown>;
                    const thinking = entry.thinkingLevel === undefined ? undefined : matchEnum(entry.thinkingLevel, THINKING_LEVELS);
                    const models = Array.isArray(entry.models) ? entry.models.filter((model): model is string => typeof model === 'string') : undefined;
                    const reference = typeof entry.apiKeyEnv === 'string' && entry.apiKeyEnv.trim() ? entry.apiKeyEnv.trim() : undefined;
                    let apiKey: string | undefined;
                    if (reference) {
                        try {
                            apiKey = environmentReference(reference);
                        } catch {
                            problems.push({ location: `ptbk.json › harnesses.${id}.apiKeyEnv`, message: 'not a valid environment-variable name; kept for repair', severity: 'error' });
                            remaining[id] = value;
                            continue;
                        }
                    }
                    const record: HarnessToolRecord = {
                        type: 'HARNESS',
                        variant,
                        name: harnessPluginId(variant),
                        isEnabled: entry.enabled !== false,
                        // No durable API-mode authorization existed: native stays native; a reference is inactive metadata.
                        authentication: 'NATIVE',
                        ...(apiKey ? { apiKey } : {}),
                    };
                    const legacyPreferences = {
                        ...(typeof entry.model === 'string' && entry.model ? { model: entry.model } : {}),
                        ...(thinking ? { thinkingLevel: canonicalEnumValue(thinking) } : {}),
                        ...(models ? { models } : {}),
                    };
                    const unknown = Object.keys(entry).filter((key) => !['enabled', 'model', 'thinkingLevel', 'models', 'apiKeyEnv'].includes(key));
                    if (unknown.length || (entry.thinkingLevel !== undefined && !thinking)) {
                        problems.push({ location: `ptbk.json › harnesses.${id}`, message: `fields ${[...unknown, ...(entry.thinkingLevel !== undefined && !thinking ? ['thinkingLevel'] : [])].join(', ')} cannot be represented safely; the entry is kept for repair`, severity: 'error' });
                        remaining[id] = value;
                        continue;
                    }
                    if (!add(record, legacyPreferences)) {
                        remaining[id] = value;
                        continue;
                    }
                    notes.push(`harnesses.${id} → tools "${record.name}" (${record.variant}, ${record.isEnabled ? 'enabled' : 'disabled'}, ${record.authentication}${apiKey ? `, apiKey ${apiKey} kept as inactive metadata` : ''})`);
                }
                if (Object.keys(remaining).length) raw.harnesses = remaining;
                else delete raw.harnesses;
            }
        }
        if (tools.length || raw.tools !== undefined) raw.tools = tools;

        // Synchronization is a single explicit opt-in, off for migrated projects.
        const execution = raw.execution !== null && typeof raw.execution === 'object' && !Array.isArray(raw.execution) ? (raw.execution as Record<string, unknown>) : undefined;
        for (const key of ['autoPull', 'autoPush']) {
            if (execution && execution[key] !== undefined) {
                notes.push(`retired execution.${key} (${JSON.stringify(execution[key])}); Git synchronization is now the single opt-in isAutoSync`);
                delete execution[key];
            }
        }
        if (raw.isAutoSync === undefined) {
            raw.isAutoSync = false;
            notes.push('isAutoSync: false (automatic synchronization stays off until explicitly enabled)');
        }
        for (const path of ['execution', 'traces', 'server', 'service', 'discovery', 'learning']) pruneEmpty(raw, path);
        // The former schema counter is superseded by promptbookVersion (never two competing version sources).
        if (raw.version !== undefined) {
            notes.push(`retired the former schema counter version (${JSON.stringify(raw.version)}); promptbookVersion records the engine version`);
            delete raw.version;
        }
        return { notes, problems };
    },
};

/**
 * The configuration side of the Router/Tasker/MODEL contract: former routing defaults and per-tool model settings
 * leave `ptbk.json` (harness plugins own model/thinking defaults; MODEL in Books states requirements). The Book side
 * of the same step moves their meaning into Router's MODEL and instructions, restoring them when it cannot.
 */
const ROUTER_MODEL_MIGRATION: ConfigurationMigration = {
    target: '0.119.0-32',
    title: 'Router and Tasker core roles, shared MODEL requirements and plugin-owned model defaults',
    migrate: (raw) => {
        const notes: string[] = [];
        const problems: ConfigProblem[] = [];
        const routing = raw.routing !== null && typeof raw.routing === 'object' && !Array.isArray(raw.routing) ? (raw.routing as Record<string, unknown>) : undefined;
        for (const key of ['harness', 'model', 'thinkingLevel', 'preferences']) {
            if (routing?.[key] === undefined) continue;
            notes.push(`routing.${key} (${JSON.stringify(routing[key])}) → Router's MODEL/instructions`);
            delete routing[key];
        }
        if (routing && !Object.keys(routing).length) delete raw.routing;
        if (Array.isArray(raw.tools)) {
            for (const entry of raw.tools) {
                if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
                const tool = entry as Record<string, unknown>;
                for (const key of ['model', 'thinkingLevel', 'models']) {
                    if (tool[key] === undefined) continue;
                    notes.push(`tools "${String(tool.name)}".${key} (${JSON.stringify(tool[key])}) → Router's instructions (plugins own the defaults)`);
                    delete tool[key];
                }
            }
        }
        return { notes, problems };
    },
};

/**
 * Retires only the removed dashboard exposure/presentation settings, including their old spellings. Values are never
 * inspected or included in reports. Shared by version migration and deterministic normalization of current projects.
 *
 * @private configuration migrations
 */
export function retireRemoteDashboardSettings(raw: Record<string, unknown>): string[] {
    const retired: string[] = [];
    for (const rootKey of Object.keys(raw)) {
        const section = matchProperty(rootKey, ['server', 'service']);
        const value = raw[rootKey];
        if (!section || value === null || typeof value !== 'object' || Array.isArray(value)) continue;
        const object = value as Record<string, unknown>;
        for (const key of Object.keys(object)) {
            if (!matchProperty(key, section === 'server' ? ['tunnel'] : ['qr', 'isQrShown'])) continue;
            delete object[key];
            retired.push(`${rootKey}.${key}`);
        }
        // Keep even an empty section: unrelated settings and their structure remain untouched.
    }
    return retired;
}

/**
 * Removed dashboard tunnels and remote credentials have no replacement provider or network setup.
 */
const LOCAL_DASHBOARD_MIGRATION: ConfigurationMigration = {
    target: '0.119.0-35',
    title: 'Retire remote dashboard settings; dashboard and API stay local',
    migrate: (raw) => ({ notes: retireRemoteDashboardSettings(raw).map((path) => `retired ${path}`), problems: [] }),
};

/**
 * The shared task/chat work-count limit no longer exists. The migration records the historical value in its notes and
 * removes the setting, which never caps work again.
 */
const SHARED_WORK_LIMIT_MIGRATION: ConfigurationMigration = {
    target: '0.119.0-45',
    title: 'Retire the shared work-count limit',
    migrate: (raw) => {
        const notes: string[] = [];
        const execution = raw.execution !== null && typeof raw.execution === 'object' && !Array.isArray(raw.execution) ? (raw.execution as Record<string, unknown>) : undefined;
        if (execution?.maxConcurrentWork !== undefined) {
            notes.push(`retired execution.maxConcurrentWork (${JSON.stringify(execution.maxConcurrentWork)}); there is no shared work-count limit anymore`);
            delete execution.maxConcurrentWork;
        }
        return { notes, problems: [] };
    },
};

/**
 * Adds the native desktop tool once. Subsequent removal is intentional because the saved version advances past this
 * step; interrupted migration is idempotent and existing disabled/native records are never overwritten.
 */
const COMPUTER_CONTROL_MIGRATION: ConfigurationMigration = {
    target: '0.119.0-97',
    title: 'Native computer control and private opt-in visual traces',
    migrate: (raw) => {
        const notes: string[] = [];
        const problems: ConfigProblem[] = [];
        if (raw.tools !== undefined && !Array.isArray(raw.tools)) {
            problems.push({ location: 'ptbk.json › tools', message: 'expected an ordered array; repair it before adding computer control', severity: 'error' });
            return { notes, problems };
        }
        const tools = Array.isArray(raw.tools) ? [...raw.tools] : [];
        const existing = parseTools(tools);
        // Tolerant recognition also protects a disabled entry with an unrelated invalid field from replacement.
        if (!existing.tools.some((tool) => tool.type === 'COMPUTER_CONTROL') && !tools.some((tool) => {
            if (!tool || typeof tool !== 'object' || Array.isArray(tool)) return false;
            const entry = tool as Record<string, unknown>;
            const key = Object.keys(entry).find((key) => matchProperty(key, ['type']) === 'type');
            return key !== undefined && matchEnum(entry[key], ['COMPUTER_CONTROL']) !== undefined;
        })) {
            const names = new Set([...existing.tools.map((tool) => tool.name), ...tools.flatMap((tool) => tool && typeof tool === 'object' && typeof (tool as Record<string, unknown>).name === 'string' ? [(tool as Record<string, unknown>).name as string] : [])]);
            let name = 'computer-control';
            for (let suffix = 2; names.has(name); suffix++) name = `computer-control-${suffix}`;
            tools.push(serializeTool({ type: 'COMPUTER_CONTROL', variant: 'NATIVE', name, isEnabled: true }));
            raw.tools = tools;
            notes.push(`added enabled native desktop tool ${name}; OS permissions are inspected separately`);
        }
        if (raw.traces === undefined) raw.traces = {};
        if (raw.traces && typeof raw.traces === 'object' && !Array.isArray(raw.traces)) {
            const traces = raw.traces as Record<string, unknown>;
            if (traces.isVideoRecordingEnabled === undefined) { traces.isVideoRecordingEnabled = false; notes.push('visual recording defaults to off'); }
            if (traces.isVideoIgnored === undefined) traces.isVideoIgnored = true;
        }
        return { notes, problems };
    },
};

/**
 * Local inference schema expansion (`INFERENCE_RUNTIME`, harness `inferenceRuntime`, `authentication: NONE`): purely
 * additive, so nothing is rewritten. Existing endpoints, authentication, logins, disabled records, names, order and
 * MODEL stay as they are, and no local setup happens. A legacy `baseUrl: LOCAL` without a runtime association cannot be
 * bound by guessing; it is preserved with an actionable diagnostic (the explicit setup or a modify binds it).
 */
const LOCAL_INFERENCE_MIGRATION: ConfigurationMigration = {
    target: '0.119.0-104',
    title: 'Local model runtimes and credential-free harness connections (additive; no automatic local setup)',
    migrate: (raw) => {
        const problems: ConfigProblem[] = [];
        if (!Array.isArray(raw.tools)) return { notes: [], problems };
        const legacy = parseTools(raw.tools).tools.filter((tool) => tool.type === 'HARNESS' && toolRuntime(tool) === 'local' && !tool.inferenceRuntime);
        for (const tool of legacy) {
            problems.push({
                location: `ptbk.json › tools "${tool.name}"`,
                message: `baseUrl LOCAL has no local model runtime, so ${tool.name} stays unusable until it is bound: run \`ptbk tool setup-local\`, or \`ptbk tool modify ${tool.name} --inference-runtime <runtime> --authentication NONE\` (nothing was guessed or installed)`,
                severity: 'warning',
            });
        }
        return { notes: legacy.length ? [`kept ${legacy.map((tool) => tool.name).join(', ')} unchanged (legacy LOCAL endpoint without a runtime binding)`] : [], problems };
    },
};

/** Book terminology is migrated transactionally by the corresponding Book step. */
const BOOK_TERMINOLOGY_MIGRATION: ConfigurationMigration = {
    target: '0.121.0-0',
    title: 'Book terminology: TURN TO and OPERATIONAL task purpose',
    migrate: () => ({ notes: [], problems: [] }),
};

/**
 * Every registered configuration migration (sparse: most releases have none).
 *
 * @private configuration migrations
 */
export const CONFIGURATION_MIGRATIONS: readonly ConfigurationMigration[] = [UNIFIED_TOOLS_MIGRATION, ROUTER_MODEL_MIGRATION, LOCAL_DASHBOARD_MIGRATION, SHARED_WORK_LIMIT_MIGRATION, COMPUTER_CONTROL_MIGRATION, LOCAL_INFERENCE_MIGRATION, BOOK_TERMINOLOGY_MIGRATION];

/**
 * Compares the saved configuration version with the running engine and selects the applicable ordered steps
 * (`saved < target <= engine`). A missing version means the fixed pre-versioning baseline.
 *
 * @private configuration migrations
 */
export function planConfigurationMigration(raw: Readonly<Record<string, unknown>>, engineVersion: string = ENGINE_VERSION, migrations: readonly ConfigurationMigration[] = CONFIGURATION_MIGRATIONS): MigrationPlan {
    const saved = raw.promptbookVersion;
    if (saved !== undefined && typeof saved !== 'string') return { kind: 'invalid', reason: `promptbookVersion must be a version string such as "${engineVersion}" (got ${JSON.stringify(saved)})` };
    const from = saved ?? PRE_VERSIONING_BASELINE;
    const comparison = compareVersions(engineVersion, from);
    if (comparison === undefined) return { kind: 'invalid', reason: `promptbookVersion "${from}" is not a semantic version; fix it (ptbk never assumes a version or downgrades)` };
    if (comparison === 0) return { kind: 'current', version: from };
    if (comparison < 0) return { kind: 'older-engine', saved: from, engine: engineVersion };
    const steps = migrations
        .filter((migration) => (compareVersions(migration.target, from) ?? 0) > 0 && (compareVersions(migration.target, engineVersion) ?? 1) <= 0)
        .sort((a, b) => compareVersions(a.target, b.target) ?? 0);
    return { kind: 'migrate', from, to: engineVersion, fromBaseline: saved === undefined, steps };
}

/**
 * Applies a planned pass to a clone (pure): every step in order, then the version advance. Never touches the input.
 *
 * @private configuration migrations
 */
export function applyConfigurationMigration(raw: Readonly<Record<string, unknown>>, plan: Extract<MigrationPlan, { kind: 'migrate' }>): { raw: Record<string, unknown>; notes: Array<{ target: string; title: string; notes: readonly string[] }>; problems: ConfigProblem[] } {
    const result = structuredClone(raw) as Record<string, unknown>;
    const notes: Array<{ target: string; title: string; notes: readonly string[] }> = [];
    const problems: ConfigProblem[] = [];
    for (const step of plan.steps) {
        const outcome = step.migrate(result);
        notes.push({ target: step.target, title: step.title, notes: outcome.notes });
        problems.push(...outcome.problems);
    }
    // The coordinator alone stamps the version; it stays first among the root keys for readability.
    const { promptbookVersion: _previous, ...rest } = result;
    void _previous;
    return { raw: { promptbookVersion: plan.to, ...rest }, notes, problems };
}
