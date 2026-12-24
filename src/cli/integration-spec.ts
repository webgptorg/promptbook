import { JSON_OPTION, PRESENTATION_OPTIONS, PROJECT_OPTIONS, type CommandSpec, type OptionSpec } from './spec.js';

/** Shared options for one local integration command. */
const file: OptionSpec = { name: 'file', type: 'string', valueName: '<file>', description: 'Read the configuration from this file. Use - for standard input.' };

/** Command-level help and examples for the protected local integration controls. */
function command(name: string, summary: string, argument?: string, options: readonly OptionSpec[] = [], sample?: string): CommandSpec {
    return {
        name, category: 'Maintain', summary, description: summary,
        arguments: argument ? [{ name: argument, description: argument === 'name' ? 'Saved project integration name.' : argument, required: true }] : [],
        optionGroups: [{ title: 'Integration', options: [...options, JSON_OPTION] }, PROJECT_OPTIONS, PRESENTATION_OPTIONS],
        examples: [{ command: 'ptbk integration ' + name + (sample ? ' ' + sample : argument ? ' <' + argument + '>' : ''), description: summary }],
        run: async context => (await import('./commands/integration.js')).default(context),
    };
}

/** Management belongs to the running project engine through owner-only local IPC. @private CLI */
export const INTEGRATION_COMMAND: CommandSpec = {
    ...command('integration', 'Manage project MCP servers, skills and Wallet credentials.'),
    description: 'Use the running project engine. Save one JSON configuration at a time. Review a local command or private destination before approval. Supply tokens and OAuth returns in a hidden prompt or via standard input.',
    examples: [
        { command: 'ptbk integration list', description: 'Show saved sources, access status and pending requests.' },
        { command: 'ptbk integration preview --source json --file mcp.json', description: 'Review import candidates without installing or running code.' },
        { command: 'ptbk integration save --file crm.json', description: 'Save a single integration using the project configuration.' },
    ],
    subcommands: [
        command('list', 'Show project integrations and outstanding owner actions.'),
        command('save', 'Save one JSON integration definition. Include only a Wallet alias for access.', undefined, [file], '--file crm.json'),
        command('preview', 'Preview import candidates without saving or starting them.', undefined, [
            { name: 'source', type: 'enum', values: ['claude', 'codex', 'cursor', 'json', 'toml'], description: 'A detected client on the engine host or the format of a supplied file.' }, file,
        ], '--source json --file mcp.json'),
        command('approve', 'Authorize the reviewed local command or private destination for this project.', 'name'),
        command('credential', 'Read a protected credential from standard input or a concealed prompt. Never pass the key as an argument.', 'name', [
            { name: 'kind', type: 'enum', values: ['bearer', 'api-key'], defaultText: 'bearer', description: 'Authorization bearer token or API key.' },
            { name: 'header', type: 'string', valueName: '<header>', description: 'Dedicated API key header. Defaults to X-API-Key.' },
        ], 'crm --kind api-key'),
        command('oauth', 'Start OAuth and display the authorization URL. The local callback is handled automatically.', 'name', [
            { name: 'client-id', type: 'string', valueName: '<id>', description: 'Pre-registered public client ID. Otherwise use dynamic registration.' },
        ]),
        command('oauth-finish', 'On a remote engine, paste the complete loopback callback URL into concealed input or pipe it via standard input.'),
        command('test', 'Verify the configured connection and discover available operations.', 'name'),
        command('enable', 'Enable the saved integration.', 'name'),
        command('disable', 'Disable the saved integration.', 'name'),
        command('remove', 'Remove the integration configuration.', 'name'),
        command('forget-credential', 'Remove a saved credential by Wallet alias, including after the integration has been removed.', 'alias'),
        command('approve-script', 'Approve one pending skill script request after examining it in the list.', 'request-id'),
        command('reject', 'Decline a pending setup, script or Wallet access request.', 'request-id'),
        command('dismiss', 'Dismiss the suggestion to import detected local integrations.'),
    ],
};
