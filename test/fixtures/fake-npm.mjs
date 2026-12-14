#!/usr/bin/env node
/**
 * Deterministic fake `npm` for engine self-update fixtures. It reads `npm.json` next to itself
 * (`{ versions, engines?, installDelayMs?, failInstall?, brokenVersions? }`), logs every invocation to `npm.log` and supports only the
 * ptbk package:
 *
 * - `npm view ptbk versions --json` prints the published versions;
 * - `npm view ptbk@<version> engines --json` prints that release's `engines` from `engines[version]` (nothing when absent);
 * - `npm install … ptbk@<version>` in a project with `node_modules/ptbk` rewrites that installation's version and the
 *   project's dependency (keeping dependency vs devDependency) and writes a lock file, like a real local update. A
 *   version listed in `brokenVersions` gets a daemon worker that exits at once (a release that cannot start); any
 *   other version gets the original worker back.
 */
import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(join(here, 'npm.json'), 'utf8'));
const args = process.argv.slice(2);
appendFileSync(join(here, 'npm.log'), `${JSON.stringify({ cwd: process.cwd(), args })}\n`);

if (args[0] === 'view' && args[1]?.startsWith('ptbk@') && args[2] === 'engines') {
    const engines = config.engines?.[args[1].slice('ptbk@'.length)];
    if (engines) process.stdout.write(JSON.stringify(engines));
    process.exit(0);
}
if (args[0] === 'view' && args[1] === 'ptbk') {
    process.stdout.write(JSON.stringify(config.versions));
    process.exit(0);
}
const spec = args.find((arg) => arg.startsWith('ptbk@'));
if (args[0] === 'install' && spec) {
    await new Promise((resolve) => setTimeout(resolve, config.installDelayMs ?? 0));
    if (config.failInstall) {
        process.stderr.write('npm ERR! fake installation failure\n');
        process.exit(1);
    }
    const version = spec.slice('ptbk@'.length);
    const global = args.includes('--global');
    const root = global ? join(args[args.indexOf('--prefix') + 1], 'lib', 'node_modules', 'ptbk') : join(process.cwd(), 'node_modules', 'ptbk');
    const manifestPath = join(root, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, version }, null, 4));
    const worker = join(root, 'dist', 'service', 'worker.js');
    const original = `${worker}.fake-npm-original`;
    if ((config.brokenVersions ?? []).includes(version)) {
        if (!existsSync(original)) copyFileSync(worker, original);
        writeFileSync(worker, "process.stderr.write('fake broken release: the worker cannot start\\n');\nprocess.exit(1);\n");
    } else if (existsSync(original)) copyFileSync(original, worker);
    if (global) process.exit(0);
    const packagePath = join(process.cwd(), 'package.json');
    const project = JSON.parse(readFileSync(packagePath, 'utf8'));
    const field = args.includes('--save-dev') ? 'devDependencies' : 'dependencies';
    project[field] = { ...project[field], ptbk: version };
    writeFileSync(packagePath, `${JSON.stringify(project, null, 2)}\n`);
    writeFileSync(join(process.cwd(), 'package-lock.json'), `${JSON.stringify({ name: project.name, lockfileVersion: 3, packages: { 'node_modules/ptbk': { version } } }, null, 2)}\n`);
    process.exit(0);
}
process.stderr.write(`fake npm: unsupported invocation ${args.join(' ')}\n`);
process.exit(1);
