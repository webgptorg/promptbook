import { chmod, lchown, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { defaultPromptbookAppData, promptbookAppData } from '../common/app-data.js';
import { writeJsonAtomic } from '../common/fs.js';
import { intendedUser, missingDirectories } from '../common/user-home.js';

/**
 * Shared location for durable projects and live-engine discovery. The ordinary CLI and desktop use the OS account's
 * home, not shell-specific data locations. PTBK_HOME still selects an explicit sandbox, and Android is app-scoped.
 *
 * @private host registry
 */
export function hostRegistryRoot(env: NodeJS.ProcessEnv): string {
    if (env.PTBK_HOME || process.platform === 'android') return promptbookAppData(env);
    return defaultPromptbookAppData(intendedUser(env).home);
}

/**
 * Writes only this private registry record. If sudo acts for a validated user, hand over the newly created paths and
 * record so that the ordinary dashboard can read and update them afterwards.
 *
 * @private host registry
 */
export async function writeHostRegistryRecord(path: string, value: unknown, env: NodeJS.ProcessEnv): Promise<void> {
    const directory = dirname(path);
    const user = !env.PTBK_HOME && process.getuid?.() === 0 && env.SUDO_USER ? intendedUser(env) : undefined;
    if (user?.scope === 'sudo' && user.uid !== undefined && user.gid !== undefined) {
        // Only hand over directories that this operation actually creates. A concurrent writer may create one first.
        for (const missing of await missingDirectories(directory)) {
            try {
                await mkdir(missing, { mode: missing === directory ? 0o700 : 0o755 });
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
                throw error;
            }
            await lchown(missing, user.uid, user.gid);
        }
    } else {
        await mkdir(directory, { recursive: true });
        await chmod(directory, 0o700).catch(() => undefined);
    }
    await writeJsonAtomic(path, value, { mode: 0o600 });
    if (user?.scope === 'sudo' && user.uid !== undefined && user.gid !== undefined) await lchown(path, user.uid, user.gid);
}
