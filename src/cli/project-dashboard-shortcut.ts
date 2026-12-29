import type { CommandContext } from './context.js';

/**
 * A copyable command for an absolute project path: no shell directory change is necessary. Single-quote literal
 * arguments for the supported App installer shells (PowerShell on Windows, Git Bash, and POSIX shells).
 * @private CLI dashboard shortcut
 */
export function projectPathCommand(command: 'console' | 'dashboard' | 'start' | 'status' | 'restart' | 'stop' | 'init', root: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
    const powerShell = platform === 'win32' && !env.MSYSTEM;
    const quoted = "'" + root.replaceAll("'", powerShell ? "''" : "'\\''") + "'";
    return `ptbk ${command} --path ${quoted}`;
}

/** Prints the actual project directory, with the copyable dashboard command as the last standalone line. @private CLI dashboard shortcut */
export function writeProjectDashboardShortcut(context: CommandContext, root: string, message = 'Project initialized at'): void {
    context.terminal.write(`${message} ${root}\nOpen its Project Console from any directory:\n${projectPathCommand('console', root, context.env)}\n`);
}
