import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Regenerates `src/vendor/` from a webgptorg/app checkout: the platform's MIT contract packages (`@ptbk/engine-api`,
 * `@ptbk/protocol`, `@ptbk/release-tools`, `@ptbk/gateway-pages`) and the libraries they pin (zod, Sigstore,
 * SimpleWebAuthn, @peculiar/x509), bundled by Bun into one ESM file, plus the gateway pages and a provenance record.
 *
 * Usage: `node scripts/vendor-app-platform.mjs <path to a webgptorg/app checkout with bun install done>`
 *
 * Add `--member-profile-only`, `--browser-handoff-only`, `--project-brief-only`, `--engine-update-priority-only`
 * `--harness-availability-only` or `--ai-tools-only` to refresh focused routes without
 * replacing the engine-pinned base snapshot.
 *
 * The checkout's own code runs only as Bun's bundler input; nothing is executed from it.
 */
const root = fileURLToPath(new URL('..', import.meta.url));
const platform = resolve(process.argv[2] ?? '');
if (!process.argv[2]) {
    process.stderr.write('usage: node scripts/vendor-app-platform.mjs <webgptorg/app checkout>\n');
    process.exit(2);
}
const vendor = join(root, 'src', 'vendor');
const work = join(platform, 'apps', 'mock-engine', 'ptbk-vendor');

/**
 * Runs a command in the platform checkout and returns its trimmed output.
 */
function run(command, args, cwd = platform) {
    return execFileSync(command, args, { cwd, encoding: 'utf8' }).trim();
}

const commit = run('git', ['rev-parse', 'HEAD']);
const dirty = run('git', ['status', '--porcelain', '--untracked-files=no']);
if (dirty) throw new Error(`The platform checkout has local changes; vendor a clean commit.\n${dirty}`);

const focused = {
    '--manual-browser-only': {
        name: 'manual-browser',
        minify: true,
        source: [
            "import { LIVE_ROUTES } from '../../../packages/engine-api/src/capabilities/live';",
            'export const MANUAL_BROWSER_ROUTES = [LIVE_ROUTES.listManualBrowserTools, LIVE_ROUTES.openManualBrowser, LIVE_ROUTES.getManualBrowserWallet, LIVE_ROUTES.actManualBrowserWallet, LIVE_ROUTES.getBrowserSession, LIVE_ROUTES.endBrowserSession];',
        ],
    },
    '--member-profile-only': {
        name: 'member-profile',
        source: [
            "import { ME_ROUTES } from '../../../packages/engine-api/src/me';",
            "export { MemberDisplayName } from '../../../packages/engine-api/src/me';",
            'export const MEMBER_PROFILE_ROUTES = [ME_ROUTES.getMyProfile, ME_ROUTES.updateMyProfile];',
        ],
    },
    '--browser-handoff-only': {
        name: 'browser-handoff',
        source: [
            "import { LIVE_ROUTES } from '../../../packages/engine-api/src/capabilities/live';",
            "import { CHAT_ROUTES } from '../../../packages/engine-api/src/chats';",
            'export const BROWSER_HANDOFF_ROUTES = [LIVE_ROUTES.controlBrowserTab, CHAT_ROUTES.listChatEntries];',
        ],
    },
    '--scheduler-status-only': {
        name: 'scheduler-status',
        minify: true,
        source: [
            "import { SCHEDULER_STATUS_ROUTES as routes } from '../../../packages/engine-api/src/capabilities/scheduler-status';",
            'export const SCHEDULER_STATUS_CAPABILITY = routes.getSchedulerStatus.capability;',
            'export const SCHEDULER_STATUS_ROUTES = Object.values(routes);',
        ],
    },
    '--project-integrations-only': {
        name: 'project-integrations',
        minify: true,
        source: [
            "import { PROJECT_INTEGRATION_ROUTES as routes } from '../../../packages/engine-api/src/capabilities/project-integrations';",
            "export { ManageProjectIntegrationsBody, ProjectIntegrationInput, ProjectIntegrations } from '../../../packages/engine-api/src/capabilities/project-integrations';",
            'export const PROJECT_INTEGRATIONS_CAPABILITY = routes.getProjectIntegrations.capability;',
            'export const PROJECT_INTEGRATION_ROUTES = Object.values(routes);',
        ],
    },
    '--decisions-only': {
        name: 'decisions',
        minify: true,
        source: [
            "import { DECISION_ROUTES as routes } from '../../../packages/engine-api/src/capabilities/decisions';",
            'export const DECISIONS_CAPABILITY = routes.listDecisions.capability;',
            'export const DECISION_AUTONOMY_CAPABILITY = routes.getDecisionPolicy.capability;',
            'export const DECISION_ROUTES = Object.values(routes);',
        ],
    },
    '--external-activity-only': {
        name: 'external-activity',
        minify: true,
        source: [
            "import { EXTERNAL_ACTIVITY_ROUTES as routes } from '../../../packages/engine-api/src/capabilities/external-activity';",
            'export const EXTERNAL_ACTIVITY_CAPABILITY = routes.listExternalActivity.capability;',
            "import { KNOWN_CAPABILITIES } from '../../../packages/engine-api/src/capabilities/capability';",
            'export const EXTERNAL_ACTIVITY_CARDS_CAPABILITY = KNOWN_CAPABILITIES.externalActivityCards;',
            'export const EXTERNAL_ACTIVITY_ROUTES = Object.values(routes);',
        ],
    },
    '--project-brief-only': {
        name: 'project-brief',
        source: [
            "import { PROJECT_BRIEF_ROUTES as routes } from '../../../packages/engine-api/src/capabilities/project-brief';",
            'export const PROJECT_BRIEF_ROUTES = Object.values(routes);',
        ],
    },
    '--harness-usage-only': {
        name: 'harness-usage',
        minify: true,
        source: [
            "import { AI_TOOL_ROUTES as routes } from '../../../packages/engine-api/src/capabilities/ai-tools';",
            'export const HARNESS_USAGE_ROUTE = routes.getHarnessUsage;',
        ],
    },
    '--ai-tools-only': {
        name: 'ai-tools',
        source: [
            "import { AI_TOOL_ROUTES as routes } from '../../../packages/engine-api/src/capabilities/ai-tools';",
            "export { AiToolList } from '../../../packages/engine-api/src/capabilities/ai-tools';",
            'export const AI_TOOL_ROUTES = Object.values(routes);',
        ],
    },
    '--engine-update-priority-only': {
        name: 'engine-update-priority',
        source: [
            "import { UPDATES_ROUTES } from '../../../packages/engine-api/src/capabilities/updates';",
            "import { SECURITY_ROUTES } from '../../../packages/engine-api/src/security';",
            "import { createProblem } from '../../../packages/engine-api/src/problem';",
            'export const ENGINE_UPDATE_PRIORITY_CAPABILITY = UPDATES_ROUTES.prioritizeEngineUpdate.capability;',
            'export const ENGINE_UPDATE_MANUAL_CAPABILITY = UPDATES_ROUTES.requestEngineUpdate.capability;',
            'export const ENGINE_UPDATE_PRIORITY_ROUTES = [UPDATES_ROUTES.prioritizeEngineUpdate, UPDATES_ROUTES.requestEngineUpdate, SECURITY_ROUTES.getSecurityOverview];',
            "export const engineUpdateNotPending = () => createProblem('engine-update-not-pending');",
        ],
    },
    '--harness-availability-only': {
        name: 'harness-availability',
        minify: true,
        source: [
            "import { AI_TOOL_ROUTES } from '../../../packages/engine-api/src/capabilities/ai-tools';",
            "import { ONBOARDING_ROUTES } from '../../../packages/engine-api/src/capabilities/onboarding';",
            "import { CHAT_ROUTES } from '../../../packages/engine-api/src/chats';",
            // Only the responses change; the engine's existing request validation, bounds and authorization remain in force.
            'const routes = [...Object.values(ONBOARDING_ROUTES), ...Object.values(AI_TOOL_ROUTES),',
            '  CHAT_ROUTES.listChats, CHAT_ROUTES.listAgentChats, CHAT_ROUTES.createChat, CHAT_ROUTES.getChat,',
            '  CHAT_ROUTES.markChatRead, CHAT_ROUTES.markChatSeen, CHAT_ROUTES.retryChatReply];',
            'export const HARNESS_AVAILABILITY_RESPONSES = Object.fromEntries(routes.map(route => [route.id, Object.values(route.responses)[0]]));',
        ],
    },
}[process.argv[3]];
if (focused) {
    const file = `${focused.name}.js`;
    await rm(work, { recursive: true, force: true });
    await mkdir(work, { recursive: true });
    try {
        await writeFile(join(work, `${focused.name}.ts`), focused.source.join('\n'));
        run('bun', ['build', `${focused.name}.ts`, '--target=node', '--format=esm', ...(focused.minify ? ['--minify'] : []), '--outfile', `out/${file}`], work);
        const bundle = await readFile(join(work, 'out', file), 'utf8');
        await writeFile(join(vendor, file), [
            '// @ts-nocheck',
            '/* eslint-disable */',
            `// Generated by scripts/vendor-app-platform.mjs ${process.argv[3]} from webgptorg/app ${commit}.`,
            '// Uses the engine-api and zod licenses in THIRD_PARTY_LICENSES.md.',
            bundle,
        ].join('\n'));
        process.stdout.write(`Vendored ${focused.name} from webgptorg/app ${commit.slice(0, 12)}.\n`);
    } finally {
        await rm(work, { recursive: true, force: true });
    }
    process.exit(0);
}

// @peculiar/x509 is a transitive dependency (Bun's isolated store), imported by its store path so it is the same copy
// SimpleWebAuthn and Sigstore use.
const store = join(platform, 'node_modules', '.bun');
const x509Dir = (await readdir(store)).filter((name) => name.startsWith('@peculiar+x509@2.')).sort().at(-1);
if (!x509Dir) throw new Error('@peculiar/x509 2.x is not installed in the platform checkout (run bun install there).');
const entry = (await readFile(join(root, 'scripts', 'app-platform', 'entry.ts'), 'utf8')).replace('@@X509@@', relative(work, join(store, x509Dir, 'node_modules', '@peculiar', 'x509')).split(sep).join('/'));

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
await writeFile(join(work, 'entry.ts'), entry);
run('bun', ['build', 'entry.ts', '--target=node', '--format=esm', '--outfile', 'out/app-platform.js', '--metafile=out/meta.json'], work);

// Every bundled npm package with its version and license, for the notices file.
const meta = JSON.parse(await readFile(join(work, 'out', 'meta.json'), 'utf8'));
const packages = new Map();
for (const input of Object.keys(meta.inputs)) {
    const at = input.lastIndexOf('node_modules/');
    if (at < 0) continue;
    const parts = input.slice(at + 'node_modules/'.length).split('/');
    const name = parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
    if (!packages.has(name)) packages.set(name, resolve(work, input.slice(0, at + 'node_modules/'.length), name));
}
const notices = [];
const list = [];
for (const [name, dir] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    const licenseFile = (await readdir(dir)).find((file) => /^licen[cs]e/i.test(file));
    const text = licenseFile ? (await readFile(join(dir, licenseFile), 'utf8')).trim() : `Licensed under ${String(manifest.license)} (the package ships no license file).`;
    list.push({ name, version: manifest.version, license: manifest.license });
    notices.push(`## ${name} ${manifest.version} (${String(manifest.license)})\n\n\`\`\`text\n${text}\n\`\`\``);
}
const workspaces = [];
for (const name of ['engine-api', 'protocol', 'release-tools', 'gateway-pages']) {
    const dir = join(platform, 'packages', name);
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    workspaces.push({ name: manifest.name, license: manifest.license });
    const licenseFile = (await readdir(dir)).find((file) => /^licen[cs]e/i.test(file));
    const text = licenseFile ? (await readFile(join(dir, licenseFile), 'utf8')).trim() : `MIT License, Copyright (c) Promptbook (webgptorg/app ${commit}).`;
    notices.unshift(`## ${manifest.name} (webgptorg/app ${commit.slice(0, 12)}, ${String(manifest.license)})\n\n\`\`\`text\n${text}\n\`\`\``);
}

// The declarations are written by hand for the surface the engine uses, so they survive regeneration.
const declarations = await readFile(join(vendor, 'app-platform.d.ts'), 'utf8');
// Separately negotiated routes can outlive a re-pin of the base snapshot.
const focusedFiles = await Promise.all(['project-integrations', 'external-activity', 'member-profile', 'browser-handoff', 'project-brief', 'scheduler-status', 'engine-update-priority', 'harness-availability', 'ai-tools'].flatMap(name => [`${name}.d.ts`, `${name}.js`]).map(async name => {
    const content = await readFile(join(vendor, name)).catch(error => {
        if (error?.code === 'ENOENT') return undefined;
        throw error;
    });
    return { name, content };
}));
await rm(vendor, { recursive: true, force: true });
await mkdir(vendor, { recursive: true });
await writeFile(join(vendor, 'app-platform.d.ts'), declarations);
for (const { name, content } of focusedFiles) if (content !== undefined) await writeFile(join(vendor, name), content);
const bundle = await readFile(join(work, 'out', 'app-platform.js'), 'utf8');
await writeFile(
    join(vendor, 'app-platform.js'),
    `// @ts-nocheck\n/* eslint-disable */\n// Vendored by scripts/vendor-app-platform.mjs from webgptorg/app ${commit}. Do not edit; regenerate.\n// Licenses: see THIRD_PARTY_LICENSES.md next to this file.\n${bundle}`,
);
await cp(join(platform, 'packages', 'gateway-pages', 'pages'), join(vendor, 'gateway-pages'), { recursive: true, filter: (source) => !source.endsWith('.d.ts') });
await writeFile(join(vendor, 'THIRD_PARTY_LICENSES.md'), `# Third-party licenses of the vendored App platform bundle\n\n\`app-platform.js\` and \`gateway-pages/\` are generated from webgptorg/app ${commit}. They contain the following packages.\n\n${notices.join('\n\n')}\n`);
await writeFile(
    join(vendor, 'PROVENANCE.json'),
    `${JSON.stringify({ source: 'https://github.com/webgptorg/app', commit, generatedBy: 'scripts/vendor-app-platform.mjs', bundler: `bun ${run('bun', ['--version'])}`, workspaces, packages: list }, null, 4)}\n`,
);
// The Console also uses this small classifier directly, independently of the bundled wire contract.
await cp(join(platform, 'packages', 'engine-api', 'src', 'reply-tool-action.ts'), join(root, 'src', 'chats', 'reply-tool-action.ts')).catch(error => {
    if (error?.code !== 'ENOENT') throw error; // Older platform revisions did not have this module.
});
await rm(work, { recursive: true, force: true });
const size = (await stat(join(vendor, 'app-platform.js'))).size;
process.stdout.write(`Vendored webgptorg/app ${commit.slice(0, 12)}: ${list.length} packages, ${(size / 1024 / 1024).toFixed(2)} MB.\n`);
