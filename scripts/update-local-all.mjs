import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** All component scripts use the version in the same engine checkout. */
const root = fileURLToPath(new URL('..', import.meta.url));

/** Run a component in its own Node process with the terminal's ordinary output and exit status. */
async function run(path) {
    const child = spawn(process.execPath, [fileURLToPath(new URL(path, import.meta.url))], { cwd: root, stdio: 'inherit', shell: false });
    const code = await new Promise((resolveExit, reject) => {
        child.once('error', reject);
        child.once('exit', (code, signal) => resolveExit(code ?? signal ?? 1));
    });
    if (code !== 0) throw new Error(`${path} exited with ${code}.`);
}

/** Web publication can run while npm is publishing; a web failure never prevents local updates (or vice versa). */
export async function updateAll({ releaseApp, updateEngines, updateDesktop, log }) {
    const web = Promise.resolve().then(releaseApp);
    const local = Promise.resolve().then(updateEngines).then(updateDesktop);
    const results = await Promise.allSettled([web, local]);
    const labels = ['Web App (dashboard + Relay UI)', 'Local engine + desktop'];
    const problems = [];
    for (const [index, result] of results.entries()) {
        if (result.status === 'fulfilled') log(`${labels[index]}: complete.`);
        else problems.push(`${labels[index]}: ${result.reason.message}`);
    }
    if (problems.length) throw new Error(`Combined release incomplete:\n${problems.map((problem) => `- ${problem}`).join('\n')}\nRetry npm run release:update-local:all without bumping the version.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await updateAll({
        releaseApp: () => run('./release-app.mjs'),
        updateEngines: () => run('./update-local-engines.mjs'),
        updateDesktop: () => run('./update-local-desktop.mjs'),
        log: (message) => process.stdout.write(`${message}\n`),
    }).catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
}
