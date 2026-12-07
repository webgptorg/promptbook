import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, statSync } from 'node:fs';
import { lchown, lstat, readdir } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { PtbkError } from './errors.js';

/**
 * The OS account Promptbook acts for and its actual home directory.
 *
 * @private user home and identity
 */
export type IntendedUser = {
    /** Account name when known. */
    readonly name?: string;
    /** Actual home directory of that account. */
    readonly home: string;
    /** POSIX user/group ids of that account when known. */
    readonly uid?: number;
    readonly gid?: number;
    /**
     * `sudo`: the process runs elevated on behalf of the validated original invoking user (its home and project scope
     * are used, not root's); `direct`: the process's own account.
     */
    readonly scope: 'direct' | 'sudo';
    /** Why the original invoking user of an elevated launch could not be validated (the process's own account is used). */
    readonly problem?: string;
};

/**
 * One account record of the system account database.
 */
type AccountRecord = { readonly name: string; readonly uid: number; readonly gid: number; readonly home: string };

/**
 * Looks up an account in the system account database (`getent`/`/etc/passwd` on Linux, directory services on macOS).
 */
function lookupAccount(name: string): AccountRecord | undefined {
    const parse = (line: string): AccountRecord | undefined => {
        const [user, , uid, gid, , home] = line.split(':');
        return user === name && uid && gid && home ? { name: user, uid: Number(uid), gid: Number(gid), home } : undefined;
    };
    if (process.platform === 'darwin') {
        try {
            const read = (key: string): string => execFileSync('dscl', ['.', '-read', `/Users/${name}`, key], { encoding: 'utf8', timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'] }).replace(new RegExp(`^${key}:\\s*`), '').trim();
            return { name, uid: Number(read('UniqueID')), gid: Number(read('PrimaryGroupID')), home: read('NFSHomeDirectory') };
        } catch {
            return undefined;
        }
    }
    try {
        const found = parse(execFileSync('getent', ['passwd', name], { encoding: 'utf8', timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim());
        if (found) return found;
    } catch {
        // Fall back to the local account file.
    }
    try {
        for (const line of readFileSync('/etc/passwd', 'utf8').split('\n')) {
            const found = parse(line);
            if (found) return found;
        }
    } catch {
        // No local account file.
    }
    return undefined;
}

/**
 * Resolves the intended OS account and its actual home, shared by init defaults, the known-project registry and
 * engine discovery. An ordinary launch uses the home registered for the OS account, not the shell's environment. A launch
 * through `sudo` on behalf of a non-root user keeps that **original user's** home and scope even when the effective
 * account or `HOME` is root's, but only after validating `SUDO_USER`/`SUDO_UID` against the account database; a
 * direct root launch uses root's own home. No path is hardcoded and no tilde is expanded.
 *
 * @private user home and identity
 */
export function intendedUser(env: NodeJS.ProcessEnv = process.env): IntendedUser {
    const own = (): { name?: string; home: string; uid?: number; gid?: number } => {
        // Android's bundled Node runs inside the app sandbox. Its launcher supplies the app's private HOME.
        if (process.platform === 'android') return { home: homedir() };
        try {
            const info = userInfo();
            // os.homedir() consults HOME or USERPROFILE first. Setup and the host registry must use the OS account.
            if (!isAbsolute(info.homedir)) throw new Error('The system account has no absolute home directory.');
            return { name: info.username, home: info.homedir, ...(info.uid >= 0 ? { uid: info.uid, gid: info.gid } : {}) };
        } catch (cause) {
            throw new PtbkError('The Promptbook user scope could not be resolved from the OS account.', { kind: 'configuration', cause });
        }
    };
    const elevated = process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() === 0;
    const sudoUser = env.SUDO_USER?.trim();
    if (!elevated || !sudoUser || sudoUser === 'root') return { ...own(), scope: 'direct' };
    const account = lookupAccount(sudoUser);
    const claimedUid = env.SUDO_UID === undefined ? undefined : Number(env.SUDO_UID);
    if (!account || claimedUid === undefined || account.uid !== claimedUid || account.uid <= 0 || !Number.isSafeInteger(account.gid) || account.gid < 0 || !isAbsolute(account.home)) {
        return { ...own(), scope: 'direct', problem: `The original user of this sudo launch ("${sudoUser}") could not be validated in the account database.` };
    }
    return { name: account.name, home: account.home, uid: account.uid, gid: account.gid, scope: 'sudo' };
}

/**
 * Selects an available home-based projects container without changing existing files. When a file blocks
 * `<home>/ptbk/project`, try `ptbk-projects`, then numbered siblings. Preserve permission and other OS errors.
 *
 * @private shared default-location policy, including the pre-Node Windows installer
 */
export function projectsRootForHome(home: string): string {
    /** Checks existing ancestors without creating a directory or replacing an occupied item. */
    const available = (path: string): boolean => {
        for (let current = path; ; current = dirname(current)) {
            try {
                const entry = lstatSync(current);
                if (!entry.isSymbolicLink()) return entry.isDirectory();
                try {
                    return statSync(current).isDirectory();
                } catch (error) {
                    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
                    throw error;
                }
            } catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (code === 'ENOTDIR') return false;
                if (code !== 'ENOENT') throw error;
                if (dirname(current) === current) throw error;
            }
        }
    };
    for (let index = 0; index < 100; index++) {
        const candidate = index === 0 ? join(home, 'ptbk', 'project') : join(home, index === 1 ? 'ptbk-projects' : `ptbk-projects-${index}`);
        if (available(candidate)) return candidate;
    }
    throw new Error('No available home-based projects location was found. Choose a projects folder explicitly.');
}

/**
 * The shared home-based container for new projects, with a non-destructive fallback when a file blocks the preferred
 * `<home>/ptbk/project/`. This is only a filesystem container, never a project or repository.
 *
 * @private user home and identity
 */
export function sharedProjectsRoot(env: NodeJS.ProcessEnv = process.env): string {
    return projectsRootForHome(intendedUser(env).home);
}

/**
 * The directories that do not exist yet on the way to a destination (outermost first): exactly what creating it adds.
 *
 * @private user home and identity
 */
export async function missingDirectories(destination: string): Promise<string[]> {
    const missing: string[] = [];
    for (let directory = resolve(destination); ; directory = dirname(directory)) {
        const exists = await lstat(directory).then(
            () => true,
            () => false,
        );
        if (exists || dirname(directory) === directory) break;
        missing.unshift(directory);
    }
    return missing;
}

/**
 * After an elevated (`sudo`) creation on behalf of the original user, hands the directories this operation created,
 * and everything inside the innermost one (the new project), over to that user, so the project is not left root-only.
 * Nothing else is touched: no unrelated or pre-existing path changes ownership. A no-op for ordinary launches.
 *
 * @private user home and identity
 */
export async function handOverCreated(created: readonly string[], user: IntendedUser = intendedUser()): Promise<void> {
    if (user.scope !== 'sudo' || user.uid === undefined || user.gid === undefined || !created.length) return;
    const { uid, gid } = user;
    const walk = async (path: string): Promise<void> => {
        await lchown(path, uid, gid);
        const stats = await lstat(path);
        if (!stats.isDirectory()) return;
        for (const entry of await readdir(path)) await walk(join(path, entry));
    };
    for (const directory of created.slice(0, -1)) await lchown(directory, uid, gid);
    await walk(created[created.length - 1]!);
}
