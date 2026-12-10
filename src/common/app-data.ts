import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Promptbook's default platform layout under an already resolved home directory.
 *
 * @private application data
 */
export function defaultPromptbookAppData(home: string): string {
    if (process.platform === 'darwin') return join(home, 'Library', 'Application Support', 'Promptbook');
    if (process.platform === 'win32') return join(home, 'AppData', 'Local', 'Promptbook');
    return join(home, '.local', 'share', 'promptbook');
}

/**
 * The current OS user's Promptbook application-data directory (`PTBK_HOME` overrides it).
 *
 * It holds machine-local, per-user data outside any project, such as managed browser profiles and Wallet host unlock.
 * Project and live-engine discovery use the OS account's fixed location instead.
 *
 * @private application data
 */
export function promptbookAppData(env: NodeJS.ProcessEnv = process.env): string {
    if (env.PTBK_HOME) return env.PTBK_HOME;
    if (process.platform === 'win32' && env.LOCALAPPDATA !== undefined) return join(env.LOCALAPPDATA, 'Promptbook');
    if (process.platform !== 'win32' && process.platform !== 'darwin' && env.XDG_DATA_HOME) return join(env.XDG_DATA_HOME, 'promptbook');
    return defaultPromptbookAppData(homedir());
}
