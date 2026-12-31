import { join } from 'node:path';
import { PtbkError } from '../common/errors.js';
import { readTextIfExists } from '../common/fs.js';
import { shortHash } from '../common/ids.js';
import type { Project } from '../project/workspace.js';

/**
 * Windows SCM registration name for a canonical project. The installed marker is intentionally project-local;
 * the operating system still enforces the service identity and control permissions.
 * @private Windows service deployment
 */
export function windowsServiceName(project: Project): string {
    return `ptbk-service-${shortHash(project.root, 12)}`;
}

/**
 * Reads the opt-in marker created by the administrator's installer. A corrupt marker fails closed, not into a
 * second login daemon. No marker is read on other systems.
 * @private Windows service deployment
 */
export async function windowsServiceRegistration(project: Project): Promise<string | undefined> {
    if (process.platform !== 'win32') return undefined;
    const marker = await readTextIfExists(join(project.runtime.service, 'windows-service.txt'));
    if (marker === undefined) return undefined;
    const name = windowsServiceName(project);
    if (marker.trim() !== name) throw new PtbkError('Invalid Windows Service registration marker.', {
        kind: 'conflict', project: project.root, next: ['Have the administrator verify or remove the Windows Service registration.'],
    });
    return name;
}

/**
 * True only for the selected project launched by the SCM bridge. This is placement selection, not authentication.
 * @private Windows service deployment
 */
export function isWindowsServiceHost(name: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
    return name !== undefined && env.PTBK_WINDOWS_SERVICE === name;
}

/**
 * Prevents an independent process from launching a service-managed project. Controls of an existing owner are
 * unaffected; starting or uninstalling its OS service requires the host's normal SCM permissions.
 * @private Windows service deployment
 */
export function windowsServiceStartError(project: Project, name: string): PtbkError {
    return new PtbkError('This project is managed by Windows Service Control Manager.', {
        kind: 'conflict', project: project.root,
        effect: 'No independent daemon or foreground engine was started.',
        next: [`Start-Service -Name '${name}' (administrator or delegated service operator), then use ptbk resume if paused.`],
    });
}
