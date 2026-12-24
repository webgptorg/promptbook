import { normalizeAgentName } from '../book/references.js';
import { ENGINE_VERSION } from '../common/version.js';
import type { ProjectIntegrationInput as Input } from '../vendor/project-integrations.js';
import type { ResolvedIntegrationCredential as Credential } from '../wallet/integration-credentials.js';

/** One explicit operation, scoped by the caller to a single resolved project entry. @private integrations */
export type Invocation = {
    action: 'list' | 'tool' | 'resource' | 'prompt' | 'skill' | 'script';
    name?: string;
    args?: Record<string, unknown>;
    path?: string;
    argv?: string[];
};

/** A remote challenge, never the challenge headers or body. @private integrations */
export class AccessRequired extends Error {}

/** A failure with a fixed, safe explanation for the caller. @private integrations */
export class IntegrationProblem extends Error {}

/** Credentials are supplied directly to the transport. Never accept extra headers from a Book or model. @private integrations */
export function authorize(headers: Headers, credential?: Credential): void {
    if (credential) headers.set(credential.header, credential.kind === 'api-key' ? credential.value : 'Bearer ' + credential.value);
}

/** Whole-call lifetime, including discovery, pagination and server-initiated requests. */
type Connection = {
    root: string;
    item: Input;
    credential?: Credential;
    approved: boolean;
    signal: AbortSignal;
    progress?: (current: number, total?: number) => void;
    elicitation?: (message: string) => void;
};

/** One server per connection. Never probe another transport or retry a mutation after dispatch. @private integrations */
export async function runMcp(options: Connection, operation: Invocation) {
    const { item, credential, approved, root, signal } = options;
    if (!approved && item.kind === 'stdio') throw new IntegrationProblem('Review the local command before starting it.');
    const [
        { Client, SSEClientTransport, StreamableHTTPClientTransport },
        { StdioClientTransport },
        { SkillsClient, SKILLS_EXTENSION_ID },
        { protectedFetch },
    ] = await Promise.all([
        import('@modelcontextprotocol/client'),
        import('@modelcontextprotocol/client/stdio'),
        import('@modelcontextprotocol/client/ext/skills'),
        import('./network.js'),
    ]);
    const client = new Client(
        { name: 'promptbook', version: ENGINE_VERSION },
        {
            versionNegotiation: { mode: item.kind === 'sse' ? 'legacy' : 'auto', probe: { timeoutMs: 3000 } },
            capabilities: { extensions: { [SKILLS_EXTENSION_ID]: {} }, elicitation: { form: {} } },
            logger: {},
            listMaxPages: 16,
        },
    );
    let challenged = false;
    const send = async (input: string | URL, init?: RequestInit) => {
        const url = new URL(input);
        const endpoint = new URL(item.url!);
        // Legacy SSE negotiates a same-origin POST endpoint. Streamable HTTP always uses one exact URL.
        if (url.href !== endpoint.href && !(item.kind === 'sse' && url.origin === endpoint.origin && init?.method === 'POST')) {
            throw new IntegrationProblem('Unexpected MCP destination.');
        }
        const headers = new Headers(init?.headers);
        authorize(headers, credential);
        const response = await protectedFetch(
            url,
            { ...init, headers, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal },
            approved,
        );
        if (response.status === 401 || response.status === 403) challenged = true;
        return response;
    };
    const transport =
        item.kind === 'stdio'
            ? new StdioClientTransport({
                  command: item.command!,
                  args: item.args,
                  cwd: root,
                  stderr: 'ignore',
                  maxBufferSize: 2 * 1024 * 1024,
                  env: credential && item.envKey ? { [item.envKey]: credential.value } : {},
              })
            : item.kind === 'sse'
              ? new SSEClientTransport(new URL(item.url!), { fetch: send, eventSourceInit: { fetch: send } })
              : new StreamableHTTPClientTransport(new URL(item.url!), { fetch: send });
    const request = {
        signal,
        timeout: 25_000,
        onprogress: ({ progress, total }: { progress: number; total?: number }) => options.progress?.(progress, total),
    };
    client.setRequestHandler('elicitation/create', async ({ params }) => {
        // A model cannot consent on behalf of the owner or answer an untrusted request for confidential information.
        options.elicitation?.(params.message);
        return { action: 'decline' };
    });
    try {
        signal.throwIfAborted();
        await client.connect(transport, { signal, timeout: 12_000 });
        const capabilities = client.getServerCapabilities();
        const skills = new SkillsClient(client, { skipInvalid: true });
        const { name, args = {} } = operation;
        if (operation.action === 'list') {
            const tools = capabilities?.tools ? (await client.listTools({}, request)).tools : [];
            const resources = capabilities?.resources ? (await client.listResources({}, request)).resources : [];
            const prompts = capabilities?.prompts ? (await client.listPrompts({}, request)).prompts : [];
            const entries = skills.supported ? (await skills.list(undefined, request)).skills : [];
            return { tools, resources, prompts, skills: entries.map(({ frontmatter: { name, description } }) => ({ name, description })) };
        }
        if (!name) throw new IntegrationProblem('Specify the exact advertised operation name or resource URI.');
        if (operation.action === 'resource' && capabilities?.resources) return await client.readResource({ uri: name }, request);
        if (operation.action === 'prompt' && capabilities?.prompts && Object.values(args).every((value) => typeof value === 'string')) {
            return await client.getPrompt({ name, arguments: args as Record<string, string> }, request);
        }
        if (operation.action === 'tool' && capabilities?.tools) {
            const matches = (await client.listTools({}, request)).tools.filter((tool) => tool.name === name);
            if (matches.length !== 1) throw new IntegrationProblem('Select a unique tool from this server.');
            const { AjvJsonSchemaValidator } = await import('@modelcontextprotocol/client/validators/ajv');
            const validator = new AjvJsonSchemaValidator();
            const validate = validator.getValidator(matches[0].inputSchema as Parameters<typeof validator.getValidator>[0]);
            if (!validate(args).valid) throw new IntegrationProblem('Arguments do not match the advertised tool schema.');
            return await client.callTool({ name, arguments: args }, request);
        }
        if (operation.action === 'skill' && skills.supported) {
            const matches = (await skills.list(undefined, request)).skills.filter(
                (skill) => normalizeAgentName(skill.frontmatter.name) === normalizeAgentName(name),
            );
            if (matches.length !== 1) throw new IntegrationProblem('Select a unique skill from this server.');
            const file = await skills.read(matches[0], operation.path, request);
            return { name, verified: file.verified, text: file.text ?? new TextDecoder().decode(file.bytes) };
        }
        throw new IntegrationProblem('This operation is not available on the selected server.');
    } catch (error) {
        if (challenged) throw new AccessRequired();
        throw error;
    } finally {
        if (transport instanceof StreamableHTTPClientTransport && transport.sessionId && !signal.aborted) {
            await transport.terminateSession().catch(() => undefined);
        }
        await client.close().catch(() => undefined);
    }
}
