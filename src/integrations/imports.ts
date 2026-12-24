import { lstatSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { kebabIdentifier } from '../common/naming.js';
import { normalizeAgentName } from '../book/references.js';
import type { ProjectIntegrations, ProjectIntegrationInput, ManageProjectIntegrationsBody } from '../vendor/project-integrations.js';
import { asInput, asRecord } from './config.js';

type Host = ProjectIntegrations['imports'][number];
type Preview = Extract<ManageProjectIntegrationsBody, { op: 'preview' }>;
const limit = 1_048_576;

/** Host discovery never reads file contents. Only these fixed locations can be previewed via the API. */
function location(host: Host): string {
    if (host === 'cursor') return join(homedir(), '.cursor', 'mcp.json');
    if (host === 'codex') return join(homedir(), '.codex', 'config.toml');
    const config =
        process.platform === 'darwin'
            ? join(homedir(), 'Library', 'Application Support')
            : process.platform === 'win32'
              ? (process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'))
              : (process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'));
    return join(config, 'Claude', 'claude_desktop_config.json');
}

/** Available optional post-setup imports. @private integrations */
export function detectedImports(): Host[] {
    return (['claude', 'cursor', 'codex'] as const).filter((host) => {
        try {
            const info = lstatSync(location(host));
            return info.isFile() && info.size <= limit;
        } catch {
            return false;
        }
    });
}

/** Only project-safe fields. Never pass through provider-specific keys, literal env or header values. @private integrations */
export async function previewImports(request: Preview): Promise<ProjectIntegrationInput[]> {
    const { source } = request;
    let text = request.content;
    if (source !== 'json' && source !== 'toml' && text === undefined && detectedImports().includes(source)) {
        text = await readFile(location(source), 'utf8');
    }
    if (!text || Buffer.byteLength(text) > limit) throw new Error('Invalid import size.');
    const config = source === 'codex' || source === 'toml' ? parse(text) : JSON.parse(text);
    const servers = config?.mcp_servers ?? config?.mcpServers;
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) throw new Error('Expected MCP server definitions.');
    const candidates: ProjectIntegrationInput[] = [];
    const seen = new Set<string>();
    for (const [raw, entry] of Object.entries(servers)) {
        const name = kebabIdentifier(raw);
        if (!name || ['ptbk', 'promptbook'].includes(name) || !entry || typeof entry !== 'object') continue;
        const key = normalizeAgentName(name);
        if (seen.has(key)) throw new Error('Duplicate server names.');
        seen.add(key);
        const item = entry as Record<string, unknown>;
        const candidate: ProjectIntegrationInput = { name, enabled: false, kind: 'stdio' };
        if (typeof item.url === 'string') {
            candidate.kind = item.type === 'sse' ? 'sse' : 'http';
            candidate.url = item.url;
            if (item.headers || item.http_headers || item.bearer_token_env_var || item.env_http_headers) candidate.credential = name;
        } else if (typeof item.command === 'string') {
            if (/(?:^|[\\/])ptbk(?:\.cmd|\.exe|\.js)?$/i.test(item.command)) continue;
            candidate.command = item.command;
            // Keep simple package/executable arguments only. Omit opaque, inline and potentially secret values.
            if (
                Array.isArray(item.args) &&
                item.args.every(
                    (arg) =>
                        typeof arg === 'string' &&
                        /^(?:-y|--yes|--stdio|@?[a-zA-Z0-9._-]+\/[a-zA-Z0-9._@/-]+|[.\/][\w./-]+|[\w.-]+(?:\.js|\.py|\.mjs|@latest)|[a-z]+(?:-[a-z]+)+)$/.test(
                            arg,
                        ),
                )
            ) {
                candidate.args = item.args;
            }
            const keys = item.env && typeof item.env === 'object' ? Object.keys(item.env) : [];
            if (keys.length === 1) {
                candidate.envKey = keys[0];
                candidate.credential = name;
            }
        } else continue;
        try {
            candidates.push(asInput(asRecord(candidate)));
        } catch {
            /* Skip invalid or credential-bearing records. */
        }
        if (candidates.length === 1024) break;
    }
    return candidates;
}
