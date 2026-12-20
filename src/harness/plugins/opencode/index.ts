import { baseInspection, helpText, numericUsage, observedSessionSupport, parseJsonLine, probe, editedFiles, summarizeToolInput, withAuthentication } from '../../shared.js';
import type { HarnessContext, HarnessEvent, HarnessInspection, HarnessInvocation, HarnessPlugin, HarnessRunRequest, ParserState } from '../../types.js';

/**
 * Provider environment variables OpenCode can use without stored credentials.
 */
const PROVIDER_VARIABLES = [
    'OPENCODE_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'OPENROUTER_API_KEY', 'GROQ_API_KEY', 'XAI_API_KEY', 'DEEPSEEK_API_KEY',
    'MISTRAL_API_KEY', 'TOGETHER_AI_API_KEY', 'FIREWORKS_API_KEY', 'CEREBRAS_API_KEY', 'AZURE_API_KEY', 'ZHIPU_API_KEY', 'MOONSHOT_API_KEY', 'ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL',
];

/**
 * Inspects installation and stored credentials (`opencode auth list`).
 */
async function inspect(context: HarnessContext): Promise<HarnessInspection> {
    const { inspection, executablePath } = await baseInspection(plugin, context);
    if (!executablePath || inspection.problem === 'unstartable') return inspection;
    if (context.tool?.authentication === 'API_KEY' && context.env.OPENCODE_API_KEY) return withAuthentication(inspection, true, 'api', plugin.loginHint);
    const listing = await probe(context, executablePath, ['auth', 'list']);
    const plain = listing.output.replace(/\x1b\[[0-9;]*m/g, '');
    const count = Number(/(\d+)\s+credentials?/i.exec(plain)?.[1] ?? 'NaN');
    if (count > 0) return withAuthentication(inspection, true, 'account', plugin.loginHint);
    if (context.tool?.authentication !== 'NATIVE' && PROVIDER_VARIABLES.some((name) => context.env[name])) return withAuthentication(inspection, true, 'api', plugin.loginHint);
    if (count === 0) return withAuthentication(inspection, false, 'none', plugin.loginHint, 'Installed, but no provider credentials are stored.');
    return withAuthentication(inspection, 'unknown', 'unknown', plugin.loginHint);
}

/** OpenCode's managed service may already have a different credential environment. */
async function standaloneArgs(context: HarnessContext, explicitKey: boolean): Promise<string[]> {
    return explicitKey && context.env.OPENCODE_API_KEY && (await helpText(context, 'opencode', ['--help'])).includes('--standalone') ? ['--standalone'] : [];
}

/** Model catalog from the same OpenCode account context as inference. */
async function listModels(context: HarnessContext): Promise<string[]> {
    const standalone = await standaloneArgs(context, context.tool?.authentication === 'API_KEY');
    const result = await probe(context, 'opencode', [...standalone, 'models']);
    if (!result.ok) return [];
    return result.output
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => /^[\w.-]+\/[\w.:/-]+$/.test(line));
}

/**
 * Builds `opencode run --format json` with automatic permission approval.
 */
async function buildInvocation(request: HarnessRunRequest): Promise<HarnessInvocation> {
    const context = { projectRoot: request.projectRoot, env: request.env, executablePath: request.executablePath, signal: request.signal };
    const help = await helpText(context, 'opencode', ['run', '--help']);
    const standalone = await standaloneArgs(context, request.authentication === 'api');
    const args = [...standalone, 'run', '--format', 'json', ...(request.resumeSessionId ? ['--session', request.resumeSessionId] : [])];
    if (help.includes('--auto') && !request.readOnly) args.push('--auto');
    if (request.model) args.push('--model', request.model);
    if (request.thinkingLevel && help.includes('--variant')) args.push('--variant', request.thinkingLevel);
    args.push(`Read the complete task instructions in the file ${request.promptFile} and follow them exactly.`);
    const configuration: Record<string, unknown> = {};
    if (!request.readOnly) configuration.permission = { edit: 'allow', bash: 'allow', webfetch: 'allow' };
    if (request.mcp) configuration.mcp = { ptbk: { type: 'local', command: [request.mcp.command, ...request.mcp.args], environment: request.mcp.env, enabled: true } };
    return { args, env: { ...request.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(configuration) } };
}

/**
 * Parses `opencode run --format json` events.
 */
function parseLine(line: string, state: ParserState): HarnessEvent[] {
    const event = parseJsonLine(line);
    if (!event) return [];
    const part = (event.part ?? {}) as Record<string, unknown>;
    // Every event names its session; the first one is the session's identity.
    if (typeof event.sessionID === 'string' && !state.sessionReported) {
        state.sessionReported = true;
        return [{ type: 'session', id: event.sessionID }, ...parseLine(line, state)];
    }
    switch (event.type) {
        case 'text':
            return typeof part.text === 'string' && part.text.trim() ? [{ type: 'message', text: part.text }] : [];
        case 'reasoning':
            return typeof part.text === 'string' ? [{ type: 'reasoning', text: part.text }] : [];
        case 'tool_use': {
            const toolState = (part.state ?? {}) as Record<string, unknown>;
            const paths = editedFiles(part.tool, toolState.input);
            return [{ type: 'activity', tool: String(part.tool ?? 'tool'), detail: summarizeToolInput(toolState.input), text: `${String(part.tool ?? 'tool')} ${summarizeToolInput(toolState.input)}`.trim() }, ...(paths.length ? [{ type: 'files' as const, paths }] : [])];
        }
        case 'step_finish': {
            // Each finished step reports its own increment.
            return [{ type: 'usage', usage: numericUsage(part.tokens), costUsd: typeof part.cost === 'number' ? part.cost : undefined, semantics: 'delta' }];
        }
        case 'error': {
            const error = (event.error ?? {}) as Record<string, unknown>;
            const data = (error.data ?? {}) as Record<string, unknown>;
            return [{ type: 'turn-failed', text: String(data.message ?? error.message ?? error.name ?? 'OpenCode reported an error.') }];
        }
        default:
            return [];
    }
}

/**
 * OpenCode integration.
 *
 * @private harness plugin
 */
export const plugin: HarnessPlugin = {
    id: 'opencode',
    variant: 'OPENCODE',
    apiKeyVariable: 'OPENCODE_API_KEY',
    ambientApiKeyVariables: PROVIDER_VARIABLES,
    // Provider credentials stored by `opencode auth login` must not replace the configured key: API_KEY uses its own data home.
    apiKeyProfile: { home: 'XDG_DATA_HOME' },
    setupApiKey: {
        reference: 'PTBK_OPENCODE_API_KEY', label: 'OpenCode Console API key', url: 'https://opencode.ai/auth',
        model: 'opencode/claude-sonnet-4-5', thinkingLevel: 'high', profile: { home: 'XDG_DATA_HOME' },
    },
    displayName: 'OpenCode',
    featured: false,
    executable: 'opencode',
    npmPackage: 'opencode-ai',
    homepage: 'https://opencode.ai/docs/cli/',
    thinkingLevels: ['low', 'medium', 'high', 'max'],
    thinkingLabel: 'variant (--variant)',
    defaultModel: 'anthropic/claude-sonnet-4-5',
    defaultThinkingLevel: 'medium',
    modelCatalog: 'complete',
    endpoints: { official: 'https://opencode.ai', custom: false },
    capabilities: { mcp: true, readOnly: false },
    priceList: {
        providers: [
            { catalog: 'anthropic', modelPrefixes: ['anthropic/'] },
            { catalog: 'openai', modelPrefixes: ['openai/'] },
            { catalog: 'gemini', modelPrefixes: ['google/'] },
        ],
    },
    loginArgs: ['auth', 'login'],
    loginHint: 'Run `opencode auth login` to store provider credentials.',
    selfUpdateArgs: ['upgrade'],
    inspect,
    listModels,
    buildInvocation,
    parseLine,
    sessions: observedSessionSupport({ executable: 'opencode', help: ['run', '--help'], continueFlag: '--session' }),
};
