import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { EXIT, PtbkError, usageError } from '../../common/errors.js';
import { incompatibleEngineError, type ControlClient } from '../../service/control.js';
import { readConcealed } from '../../ui/secret.js';
import { ManageProjectIntegrationsBody, type ProjectIntegrationInput, type ProjectIntegrationResult, type ProjectIntegrations } from '../../vendor/project-integrations.js';
import { printJson, selectedProject } from '../common.js';
import { flag, option, type CommandContext } from '../context.js';
import { requireRunningService } from '../lifecycle.js';

/** Limit both source material passed through IPC and accidental pastes. */
const SOURCE_LIMIT = 1_048_576;

/** Bound the input while reading it, including a pipe with no declared length. */
async function boundedStdin(): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of process.stdin) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > SOURCE_LIMIT) throw new PtbkError('Input exceeds 1 MiB.', { kind: 'usage' });
        chunks.push(bytes);
    }
    return Buffer.concat(chunks).toString('utf8');
}

/** Reject malformed input without printing the imported configuration, keys or callback. */
function checked(value: unknown): ManageProjectIntegrationsBody {
    try {
        return ManageProjectIntegrationsBody.parse(value);
    } catch {
        throw new PtbkError('Invalid integration input. Review the required fields with ptbk integration --help.', { kind: 'usage' });
    }
}

/** Read the selected configuration on the operator's machine. No path is sent to the engine. */
async function sourceFile(context: CommandContext, file: string): Promise<string> {
    const path = resolve(context.cwd, file);
    if (file !== '-') {
        const info = await stat(path);
        if (!info.isFile() || info.size > SOURCE_LIMIT) throw new PtbkError('Choose a configuration file of at most 1 MiB.', { kind: 'usage' });
    }
    const content = file === '-' ? await boundedStdin() : await readFile(path, 'utf8');
    if (Buffer.byteLength(content) > SOURCE_LIMIT) throw new PtbkError('The configuration exceeds 1 MiB.', { kind: 'usage' });
    return content;
}

/** Never place API keys or one-time return URLs in argv or shell history. */
async function protectedInput(context: CommandContext, label: string): Promise<string> {
    if (!process.stdin.isTTY) return (await boundedStdin()).replace(/\r?\n$/, '');
    if (!context.terminal.interactive) throw new PtbkError('Pipe the value via standard input or use an interactive terminal.', { kind: 'usage' });
    return await readConcealed(context.terminal, label);
}

/** Send the exact definition inspected by the operator so the engine can reject concurrent changes. */
async function current(client: ControlClient, name: string): Promise<ProjectIntegrationInput> {
    const snapshot = await client.request<ProjectIntegrations>('integration-list');
    const entry = snapshot.items.find(candidate => candidate.name === name);
    if (!entry) throw new PtbkError('No saved integration has that name. Run ptbk integration list.', { kind: 'not-found' });
    const { name: id, enabled, kind, url, command, args, credential, envKey } = entry;
    return { name: id, enabled, kind, url, command, args, credential, envKey };
}

/** Parse operations shared with the App. Validation is repeated on the engine's local trust boundary. */
async function operation(context: CommandContext, client: ControlClient, op: string): Promise<ManageProjectIntegrationsBody> {
    const [name] = context.positionals;
    const file = option<string>(context, 'file');
    switch (op) {
        case 'save': {
            if (!file) throw usageError('Choose a definition with --file <file> or --file -.', 'integration save');
            const source = await sourceFile(context, file);
            let item: unknown;
            try {
                item = JSON.parse(source);
            } catch {
                throw usageError('Expected one JSON integration definition.', 'integration save');
            }
            return checked({ op, item });
        }
        case 'preview': {
            const source = option<string>(context, 'source') ?? (file ? file.endsWith('.toml') ? 'toml' : 'json' : undefined);
            if (!source || (source === 'json' || source === 'toml') !== Boolean(file)) {
                throw usageError('Choose --source claude, cursor or codex, or supply --file for JSON or TOML.', 'integration preview');
            }
            return checked({ op, source, ...(file ? { content: await sourceFile(context, file) } : {}) });
        }
        case 'approve':
        case 'credential':
        case 'oauth': {
            const item = await current(client, name!);
            if (context.terminal.interactive && !flag(context, 'json')) context.terminal.write(JSON.stringify(item, null, 2) + '\n');
            if (op === 'approve') return checked({ op, name, item });
            if (op === 'oauth') return checked({ op, name, item, clientId: option(context, 'client-id') });
            const header = option<string>(context, 'header');
            const kind = option<string>(context, 'kind') ?? 'bearer';
            if (header && kind !== 'api-key') throw usageError('Only --kind api-key supports --header.', 'integration credential');
            return checked({ op, name, item, kind, header, value: await protectedInput(context, 'Integration credential') });
        }
        case 'oauth-finish':
            return checked({ op, callbackUrl: await protectedInput(context, 'Complete OAuth callback URL') });
        case 'approve-script':
            return checked({ op, id: name });
        case 'dismiss':
            return checked({ op });
        default:
            return checked({ op, name });
    }
}

/** The authenticated local channel is separate from the public App API and never logs request bodies.
 * @private CLI integration management
 */
export default async function integration(context: CommandContext): Promise<number> {
    const op = context.path[1] ?? 'list';
    const project = await selectedProject(context);
    const service = await requireRunningService(project, 'manage integrations');
    if (!service.engine.compatible) throw incompatibleEngineError(project, service.record, service.engine);
    const { client } = service;
    if (op === 'list') {
        const view = await client.request<ProjectIntegrations>('integration-list');
        if (flag(context, 'json')) printJson(view);
        else {
            const lines = view.items.map(item => JSON.stringify(item, null, 2));
            if (!lines.length) lines.push('No integrations configured.');
            for (const credential of view.credentials) lines.push('Wallet ' + credential.name + ' (' + credential.kind + ')');
            for (const item of view.attention) lines.push('Pending ' + JSON.stringify(item));
            if (view.imports.length) lines.push('Preview available from ' + view.imports.join(', ') + ' with ptbk integration preview --source <client>.');
            context.terminal.write(lines.join('\n') + '\n');
        }
        return EXIT.success;
    }
    const result = op === 'reject'
        ? await client.request<ProjectIntegrationResult>('integration-reject', { id: context.positionals[0] })
        : await client.request<ProjectIntegrationResult>('integration-manage', await operation(context, client, op), 120_000);
    if (flag(context, 'json')) printJson(result);
    else {
        context.terminal.write(result.message + '\n');
        if (result.authorizationUrl) context.terminal.write(result.authorizationUrl + '\n');
        if (result.candidates) context.terminal.write(JSON.stringify(result.candidates, null, 2) + '\n');
    }
    return EXIT.success;
}
