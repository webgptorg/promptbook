import type { IntegrationToolRecord } from '../tools/model.js';
import type { ProjectIntegrationInput } from '../vendor/project-integrations.js';

/** Non-secret fields shared by the two tool types and their management surfaces. @private integrations */
export const INTEGRATION_FIELDS = ['url', 'command', 'args', 'credential', 'envKey'] as const;

/** Reject inline secrets in command lines. Arguments are always public configuration. */
function publicArgument(value: unknown): value is string {
    return (
        typeof value === 'string' &&
        value.length <= 4096 &&
        !/[\x00-\x1f]/.test(value) &&
        !/(?:^|[-_ /])(?:password|passwd|authorization|auth|token|secret|api[-_]?key|bearer|header|cookie|client[-_]?secret)(?:$|[= :])|:\/\/[^/]*@|[?&][\w-]+=|\b(?:sk-|gh[pousr]_|github_pat_)[a-zA-Z0-9_-]{10,}/i.test(
            value,
        )
    );
}

/** Shared validation for hand-edited tools, imports and UI writes. No source text in diagnostics. @private integrations */
export function integrationRecord(entry: Record<string, unknown>, name: string, isEnabled: boolean): IntegrationToolRecord {
    const { type, variant, url, command, args, credential, envKey, description } = entry;
    if (
        name.length > 64 ||
        (credential !== undefined && (typeof credential !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(credential) || credential.length > 64))
    ) {
        throw new Error('Use a kebab-case name and Wallet alias of up to 64 characters.');
    }
    const common = { name, isEnabled, ...(typeof description === 'string' ? { description } : {}), ...(credential ? { credential } : {}) };
    if (type === 'MCP' && variant === 'STDIO') {
        if (
            !command ||
            !publicArgument(command) ||
            url !== undefined ||
            (args !== undefined && (!Array.isArray(args) || args.length > 256 || !args.every(publicArgument)))
        ) {
            throw new Error('STDIO requires a command and optional public args. Place credentials in Wallet.');
        }
        if (
            envKey !== undefined &&
            (typeof envKey !== 'string' ||
                !/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(envKey) ||
                /^(NODE_|LD_|DYLD_|PATH$|HOME$|SHELL$|COMSPEC$|BASH_ENV$|ENV$)/i.test(envKey))
        )
            throw new Error('Invalid Wallet environment binding.');
        return { ...common, type, variant, command, ...(args ? { args } : {}), ...(envKey ? { envKey } : {}) };
    }
    if (
        typeof url !== 'string' ||
        !url.trim() ||
        url.length > 2048 ||
        /[\x00-\x1f?#]/.test(url) ||
        command !== undefined ||
        args !== undefined ||
        envKey !== undefined
    )
        throw new Error('Expected a source without credentials, query, fragment or command.');
    if (type === 'SKILL' && variant === 'LOCAL' && !url.includes('://') && !credential) return { ...common, type, variant, url };
    const address = URL.parse(url);
    if (!address || !['https:', 'http:'].includes(address.protocol) || address.username || address.password || /[\s\\]/.test(url))
        throw new Error('Use an HTTP(S) URL without credentials.');
    if (type === 'MCP' && (variant === 'HTTP' || variant === 'SSE')) return { ...common, type, variant, url };
    if (type === 'SKILL' && variant === 'HTTP') return { ...common, type, variant, url };
    throw new Error('Invalid integration transport.');
}

/** Convert the API representation to the shared, ordered tool list. @private integrations */
export function asRecord({ name, enabled, kind, ...fields }: ProjectIntegrationInput): IntegrationToolRecord {
    const variant = kind === 'skill' ? (/^https?:\/\//i.test(fields.url ?? '') ? 'HTTP' : 'LOCAL') : kind.toUpperCase();
    return integrationRecord({ ...fields, type: kind === 'skill' ? 'SKILL' : 'MCP', variant }, name, enabled);
}

/** Public representation contains only the Wallet alias. @private integrations */
export function asInput(record: IntegrationToolRecord): ProjectIntegrationInput {
    const { type, variant, name, isEnabled, url, command, args, envKey, credential } = record;
    return {
        name,
        enabled: isEnabled,
        kind: type === 'SKILL' ? 'skill' : variant === 'STDIO' ? 'stdio' : variant === 'SSE' ? 'sse' : 'http',
        ...(url ? { url } : {}),
        ...(command ? { command } : {}),
        ...(args ? { args: [...args] } : {}),
        ...(credential ? { credential } : {}),
        ...(envKey ? { envKey } : {}),
    };
}
