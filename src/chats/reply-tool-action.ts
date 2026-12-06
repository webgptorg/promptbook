/** A user-facing meaning of a known harness tool, independent of parameters and outcomes. */
export type ReplyToolAction =
    'task.create' | 'file.read' | 'file.search' | 'file.edit' | 'web.search' | 'web.open' | 'command.run';

/** Exact aliases from the supported harnesses. Unclassified tools must not inherit another tool's label. */
const TOOL_ACTION: ReadonlyMap<string, ReplyToolAction> = new Map([
    ['mcp__ptbk__create_task', 'task.create'],
    ['ptbk.create_task', 'task.create'],
    ['ptbk_create_task', 'task.create'],
    ['Read', 'file.read'],
    ['read', 'file.read'],
    ['read_file', 'file.read'],
    ['Glob', 'file.search'],
    ['glob', 'file.search'],
    ['Grep', 'file.search'],
    ['grep', 'file.search'],
    ['grep_search', 'file.search'],
    ['list_directory', 'file.search'],
    ['Edit', 'file.edit'],
    ['edit', 'file.edit'],
    ['Write', 'file.edit'],
    ['write', 'file.edit'],
    ['write_file', 'file.edit'],
    ['apply_patch', 'file.edit'],
    ['WebSearch', 'web.search'],
    ['websearch', 'web.search'],
    ['web_search', 'web.search'],
    ['google_web_search', 'web.search'],
    ['WebFetch', 'web.open'],
    ['webfetch', 'web.open'],
    ['web_fetch', 'web.open'],
    ['Bash', 'command.run'],
    ['bash', 'command.run'],
    ['shell', 'command.run'],
    ['run_shell_command', 'command.run'],
]);

/**
 * Classifies the existing tool ID without a model call or access to the arguments.
 *
 * The Console copies this portable module when it vendors the App platform.
 * @private
 */
export function replyToolAction(tool: string | null): ReplyToolAction | undefined {
    return tool === null ? undefined : TOOL_ACTION.get(tool);
}
