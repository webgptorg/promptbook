import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathExists } from '../common/fs.js';
import { searchPath } from '../common/process.js';
import { extractVersion } from '../common/semver.js';
import type { HarnessContext, HarnessEvent, HarnessInspection, HarnessPlugin, HarnessSessionSupport, ParserState } from './types.js';

import { probeHarnessCommand, resolveHarnessExecutable } from './windows-executables.js';

/**
 * Runs a read-only metadata probe of the selected harness executable.
 * @private harness plugin helpers
 */
export function probe(context: HarnessContext, executable: string, args: readonly string[], env?: NodeJS.ProcessEnv): ReturnType<typeof probeHarnessCommand> {
    return probeHarnessCommand(context, context.executablePath ?? executable, args, env);
}

/**
 * Cache of help texts per executable path (help output is stable within one process).
 */
const helpCache = new Map<string, Promise<string>>();

/**
 * Reads (and caches) the help text of a harness subcommand to detect supported flags.
 *
 * @private harness plugin helpers
 */
export function helpText(context: HarnessContext, executable: string, args: readonly string[]): Promise<string> {
    const key = `${context.executablePath ?? executable}\0${args.join(' ')}\0${searchPath(context.env).join('\0')}`;
    let cached = helpCache.get(key);
    if (!cached) {
        cached = probe(context, executable, args).then((result) => result.output);
        helpCache.set(key, cached);
    }
    return cached;
}

/**
 * Session support observed from the installed release's own help, so each capability holds for the version actually
 * in use. Turn-by-turn adapters take input between turns only: a change to a running turn interrupts it first.
 *
 * @private harness plugin helpers
 */
export function observedSessionSupport(options: {
    /** Executable. */
    readonly executable: string;
    /** Help command to read. */
    readonly help: readonly string[];
    /** Text of the help that shows continuation of a session by its identifier (absent: none is integrated). */
    readonly continueFlag?: string;
    /** Why continuation is unavailable, when no flag exists. */
    readonly continueNote?: string;
    /** Help text showing a client that opens a session by identifier. */
    readonly client?: { readonly help: readonly string[]; readonly flag: string; readonly args: (providerId: string) => readonly string[]; readonly returnHint: string };
}): HarnessSessionSupport {
    return {
        capabilities: async (context) => {
            const help = options.continueFlag ? await helpText(context, options.executable, options.help) : '';
            const continueInput = Boolean(options.continueFlag && help.includes(options.continueFlag));
            const clientHelp = options.client ? await helpText(context, options.executable, options.client.help) : '';
            const nativeClient = Boolean(options.client && clientHelp.includes(options.client.flag));
            return {
                continueInput,
                liveSteering: false,
                interrupt: true,
                nativeClient,
                nativeWatch: false,
                sharedControl: false,
                notes: [
                    ...(continueInput ? [] : [options.continueNote ?? 'This release cannot continue a session by its identifier: a next input starts a new session.']),
                    'A running turn takes no further input: a change interrupts it at its safe point and work continues with the change.',
                    ...(nativeClient ? ['The native client opens this session only while no turn runs in it; a running autonomous turn cannot be joined.'] : ['No native client of this release can open this session, so the common view stays the way to inspect it.']),
                    ...(nativeClient ? ['Its client cannot be kept from sending input, so Watch only uses the common read-only event view.', 'Its client and Promptbook cannot order their inputs in one session, so shared control is unavailable.'] : []),
                ],
            };
        },
        ...(options.client ? { nativeClientArgs: options.client.args, nativeReturn: options.client.returnHint } : {}),
    };
}

/**
 * Starts an inspection: locates the executable and reads its version.
 *
 * Returns `undefined` fields for a missing installation, with an actionable summary.
 *
 * @private harness plugin helpers
 */
export async function baseInspection(
    plugin: Pick<HarnessPlugin, 'id' | 'displayName' | 'executable' | 'npmPackage' | 'thinkingLevels' | 'capabilities' | 'homepage'>,
    context: HarnessContext,
): Promise<{ inspection: HarnessInspection; executablePath?: string; versionProbe?: Awaited<ReturnType<typeof probe>> }> {
    const { path: executablePath, versionProbe } = await resolveHarnessExecutable(plugin, context);
    const now = Date.now();
    if (!executablePath) {
        return {
            inspection: {
                id: plugin.id,
                displayName: plugin.displayName,
                installed: false,
                authenticated: false,
                authentication: 'none',
                usable: false,
                models: [],
                thinkingLevels: plugin.thinkingLevels,
                capabilities: plugin.capabilities,
                summary: `\`${plugin.executable}\` was not found on PATH.`,
                problem: 'missing',
                nextAction: plugin.npmPackage ? `Install it globally: npm install --global ${plugin.npmPackage}` : `Install ${plugin.displayName} (${plugin.homepage}).`,
                checkedAt: now,
            },
        };
    }
    const unstartable = process.platform === 'win32' && !versionProbe?.ok;
    return {
        executablePath,
        versionProbe,
        inspection: {
            id: plugin.id,
            displayName: plugin.displayName,
            installed: true,
            executablePath,
            version: versionProbe?.ok || process.platform !== 'win32' ? extractVersion(versionProbe?.output ?? '') : undefined,
            authenticated: 'unknown',
            authentication: 'unknown',
            usable: false,
            models: [],
            thinkingLevels: plugin.thinkingLevels,
            capabilities: plugin.capabilities,
            summary: unstartable ? `${plugin.displayName} could not run --version using ${executablePath}.` : 'Installed.',
            ...(unstartable ? { problem: 'unstartable' as const, nextAction: `Repair this installation or choose a working file with ptbk tool executable ${plugin.id} --file <path>.` } : {}),
            checkedAt: now,
        },
    };
}

/**
 * Completes an inspection from an authentication observation.
 *
 * @private harness plugin helpers
 */
export function withAuthentication(
    inspection: HarnessInspection,
    authenticated: boolean | 'unknown',
    authentication: HarnessInspection['authentication'],
    loginHint: string,
    detail?: string,
): HarnessInspection {
    if (authenticated === false) {
        return { ...inspection, authenticated, authentication, usable: false, summary: detail ?? 'Installed but signed out.', problem: 'signed-out', nextAction: loginHint };
    }
    const label = authentication === 'account' ? 'account login' : authentication === 'api' ? 'API key' : authenticated === 'unknown' ? 'authentication not verifiable without a model call' : 'authenticated';
    return { ...inspection, authenticated, authentication, usable: true, summary: detail ?? `Ready (${label}${inspection.version ? `, v${inspection.version}` : ''}).` };
}

/**
 * Absolute path in the user's home directory.
 *
 * @private harness plugin helpers
 */
export function homePath(...segments: string[]): string {
    return join(homedir(), ...segments);
}

/**
 * Home directory the harness CLI sees with this invocation environment (the engine user's home otherwise).
 *
 * @private harness plugin helpers
 */
export function contextHome(env: NodeJS.ProcessEnv): string {
    return (process.platform === 'win32' ? env.USERPROFILE || env.HOME : env.HOME) || homedir();
}

/**
 * Checks whether any listed file exists.
 *
 * @private harness plugin helpers
 */
export async function anyExists(paths: readonly string[]): Promise<boolean> {
    for (const path of paths) if (await pathExists(path)) return true;
    return false;
}

/**
 * Provider-native numeric usage fields of a usage object; nested objects (e.g. OpenCode's `cache: { read, write }`)
 * are flattened one level as `cache.read`, so no exposed category is lost. Non-numeric values are dropped.
 *
 * @private harness plugin helpers
 */
export function numericUsage(value: unknown): Record<string, number> {
    const usage: Record<string, number> = {};
    if (!value || typeof value !== 'object') return usage;
    for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
        if (typeof field === 'number' && Number.isFinite(field)) usage[key] = field;
        else if (field && typeof field === 'object' && !Array.isArray(field)) {
            for (const [inner, nested] of Object.entries(field as Record<string, unknown>)) if (typeof nested === 'number' && Number.isFinite(nested)) usage[`${key}.${inner}`] = nested;
        }
    }
    return usage;
}

/**
 * Parses a JSON line, returning `undefined` for non-JSON output.
 *
 * @private harness plugin helpers
 */
export function parseJsonLine(line: string): Record<string, unknown> | undefined {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) return undefined;
    try {
        const value = JSON.parse(trimmed) as unknown;
        return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Short one-line summary of a tool invocation input.
 *
 * @private harness plugin helpers
 */
export function summarizeToolInput(input: unknown): string {
    if (!input || typeof input !== 'object') return typeof input === 'string' ? input.slice(0, 120) : '';
    const record = input as Record<string, unknown>;
    for (const key of ['command', 'cmd', 'file_path', 'path', 'filePath', 'pattern', 'url', 'query', 'description', 'title', 'name', 'agent']) {
        const value = record[key];
        if (typeof value === 'string' && value) return value.replace(/\s+/g, ' ').slice(0, 120);
        if (Array.isArray(value) && value.length) return value.join(' ').replace(/\s+/g, ' ').slice(0, 120);
    }
    return '';
}

/**
 * Tool names whose invocation changes the file named in its input (Claude Code, Gemini CLI, Qwen Code, OpenCode, …).
 */
const FILE_EDITING_TOOL = /^(write|edit|multiedit|multi_edit|notebookedit|notebook_edit|write_file|replace|edit_file|create_file|apply_patch|str_replace(_based_edit_tool|_editor)?)$/i;

/**
 * Files a tool invocation reports changing (empty for reading or other tools).
 *
 * @private harness plugin helpers
 */
export function editedFiles(tool: unknown, input: unknown): string[] {
    if (typeof tool !== 'string' || !FILE_EDITING_TOOL.test(tool.replace(/^.*[.:]/, '')) || !input || typeof input !== 'object') return [];
    const record = input as Record<string, unknown>;
    return ['file_path', 'filePath', 'path', 'notebook_path', 'absolute_path']
        .map((key) => record[key])
        .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
        .slice(0, 1);
}

/**
 * Tolerant parser for Claude-style and Gemini-style `stream-json` events.
 *
 * @private harness plugin helpers
 */
export function parseStreamJson(line: string, state: ParserState): HarnessEvent[] {
    const event = parseJsonLine(line);
    if (!event) return [];
    const events: HarnessEvent[] = [];
    const type = event.type;
    if (type === 'system' && event.subtype === 'init') {
        if (typeof event.model === 'string') events.push({ type: 'model', model: event.model });
        if (typeof event.session_id === 'string') events.push({ type: 'session', id: event.session_id });
    } else if (type === 'init') {
        if (typeof event.model === 'string') events.push({ type: 'model', model: event.model });
        if (typeof event.session_id === 'string') events.push({ type: 'session', id: event.session_id });
    } else if (type === 'assistant') {
        const message = event.message as { content?: unknown } | undefined;
        const content = Array.isArray(message?.content) ? (message!.content as Array<Record<string, unknown>>) : [];
        const texts: string[] = [];
        for (const block of content) {
            if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
            else if (block.type === 'thinking' && typeof block.thinking === 'string') events.push({ type: 'reasoning', text: block.thinking });
            else if (block.type === 'tool_use') {
                events.push({ type: 'activity', tool: String(block.name), detail: summarizeToolInput(block.input), text: `${String(block.name)} ${summarizeToolInput(block.input)}`.trim() });
                const paths = editedFiles(block.name, block.input);
                if (paths.length) events.push({ type: 'files', paths });
            }
        }
        if (texts.length) events.push({ type: 'message', text: texts.join('\n') });
    } else if (type === 'message') {
        if (event.role === 'assistant' && typeof event.content === 'string') {
            if (event.delta) {
                state.pendingText += event.content;
                events.push({ type: 'partial', text: state.pendingText });
            } else events.push({ type: 'message', text: event.content });
        }
    } else if (type === 'tool_use') {
        if (state.pendingText) {
            events.push({ type: 'message', text: state.pendingText });
            state.pendingText = '';
        }
        events.push({ type: 'activity', tool: String(event.tool_name ?? event.name ?? 'tool'), detail: summarizeToolInput(event.parameters ?? event.input), text: `${String(event.tool_name ?? event.name ?? 'tool')} ${summarizeToolInput(event.parameters ?? event.input)}`.trim() });
        const paths = editedFiles(event.tool_name ?? event.name, event.parameters ?? event.input);
        if (paths.length) events.push({ type: 'files', paths });
    } else if (type === 'result') {
        if (state.pendingText) {
            events.push({ type: 'message', text: state.pendingText });
            state.pendingText = '';
        }
        if (typeof event.result === 'string' && event.result) events.push({ type: 'message', text: event.result });
        const usage = (event.usage ?? (event.stats as Record<string, unknown> | undefined)?.models) as Record<string, unknown> | undefined;
        const numeric = numericUsage(usage);
        if (Object.keys(numeric).length || typeof event.total_cost_usd === 'number') {
            // The final result reports the totals of the whole run.
            events.push({ type: 'usage', usage: numeric, costUsd: typeof event.total_cost_usd === 'number' ? event.total_cost_usd : undefined, semantics: 'cumulative' });
        }
        if (event.is_error === true || (typeof event.status === 'string' && event.status !== 'success')) {
            events.push({ type: 'turn-failed', text: String(event.result ?? event.error ?? event.subtype ?? event.status ?? 'The harness reported an unsuccessful result.') });
        }
    } else if (type === 'error') {
        events.push({ type: 'error', text: String((event.error as { message?: string } | undefined)?.message ?? event.message ?? JSON.stringify(event)) });
    }
    return events;
}
