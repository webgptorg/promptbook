'use strict';
const { readFile, realpath } = require('node:fs/promises');
const { delimiter, dirname, join } = require('node:path');
/** Shared, presentation-only validation; engine operations remain in the installed CLI. */
const PAGES = new Set(['harnesses', 'system', 'health', 'tools', 'wallet', 'agents', 'chats', 'tasks', 'usage', 'actions', 'history', 'files', 'app', 'sync']);
/** Restricts PTYs to ordinary CLI entry points, with arguments instead of shell interpolation. */
function terminalArguments(kind, projectRoot, page) {
    if (kind === 'global') return ['dashboard', '--global'];
    if (kind === 'setup') return ['init', '--with-app'];
    if (kind === 'init' && projectRoot === undefined) return ['init', '--no-dashboard'];
    if (typeof projectRoot !== 'string' || !projectRoot || projectRoot.includes('\0')) throw new Error('Select a project first.');
    if (kind === 'init') return ['init', '--path', projectRoot, '--no-dashboard'];
    // The same local administrator approval as the CLI-only installation (it explains the helper, then asks sudo).
    if (kind === 'keep-awake-helper') return ['keep-awake', '--install-helper', '--path', projectRoot];
    if (kind !== 'dashboard') throw new Error('Unknown terminal operation.');
    if (page && !PAGES.has(page)) throw new Error('Unknown dashboard page.');
    return ['dashboard', '--path', projectRoot, ...(page ? ['--view', page] : [])];
}

/** Bounds terminal dimensions before passing them to a native PTY. */
function terminalSize(cols, rows) {
    return { cols: Math.max(20, Math.min(500, Math.trunc(Number(cols) || 80))), rows: Math.max(10, Math.min(250, Math.trunc(Number(rows) || 24))) };
}

/** Reads the Windows installers' shared selection before starting the desktop's CLI or engine controller. */
async function managedWindowsRuntime(localAppData, env) {
    const root = join(localAppData, 'Promptbook', 'terminal');
    try {
        const id = (await readFile(join(root, 'bin', 'ptbk-target'), 'ascii')).trim();
        if (!/^[0-9a-f]{64}$/.test(id)) return undefined;
        const target = join(root, 'launchers', id);
        const [nodePath, installation] = await Promise.all([
            realpath(join(target, 'node', 'node.exe')), realpath(join(target, 'cli', 'node_modules', 'ptbk')),
        ]);
        const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'Path';
        const directories = [dirname(nodePath), ...(env[pathKey] || '').split(delimiter).filter(Boolean)];
        return { installation, nodePath, env: { [pathKey]: [...new Set(directories)].join(delimiter) } };
    } catch (error) {
        if (error.code === 'ENOENT') return undefined;
        throw error;
    }
}

module.exports = { PAGES, terminalArguments, terminalSize, managedWindowsRuntime };
