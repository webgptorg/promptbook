import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { EngineApi } from '../dist/app/api/engine-api.js';
import { loadEngineIdentity } from '../dist/app/identity.js';
import { parseAppLink, readRegistration, storeRegistration } from '../dist/app/registration.js';
import { appSettings } from '../dist/app/settings.js';
import { onboardingDocuments, onboardingPage } from '../dist/app/web/onboarding-page.js';
import { AccessStore } from '../dist/app/web/access.js';
import { Gateway, SESSION_COOKIE_NAME } from '../dist/app/web/gateway.js';
import { harnessTerminalPage } from '../dist/app/web/harness-terminal.js';
import { HarnessPool, instanceEnvironment, nativeSetupTool } from '../dist/engine/harnesses.js';
import { loadSettings } from '../dist/project/config.js';
import { harnessLoginMethods } from '../dist/harness/maintenance.js';
import { harnessPlugin } from '../dist/harness/registry.js';
import { readOnboarding, saveOnboarding } from '../dist/onboarding/draft.js';
import { initializeStaged } from '../dist/onboarding/finish.js';
import { OnboardingSession } from '../dist/onboarding/session.js';
import { readPreparedApiHarness, savePreparedApiKey } from '../dist/onboarding/credentials.js';
import { OnboardingUploads } from '../dist/onboarding/uploads.js';
import { api } from '../dist/vendor/app-platform.js';
import { projectAt } from '../dist/project/workspace.js';
import { lookupService } from '../dist/service/control.js';
import { launchDaemon, stopService } from '../dist/service/launcher.js';
import { fakeHarness, git, temporaryDirectory, waitFor } from './helpers.mjs';

/** A temporary pending service, outside any project's worktree. */
async function pending(t, cleanup = []) {
    const home = await temporaryDirectory(t, 'ptbk onboarding', cleanup);
    const parent = join(home, '.ptbk-onboarding');
    const initial = projectAt(join(parent, 'temporary'));
    await mkdir(initial.root, { recursive: true, mode: 0o700 });
    const identity = await loadEngineIdentity(initial.runtime.app, { create: true });
    const project = projectAt(join(parent, identity.engineId));
    await rename(initial.root, project.root);
    const draft = { version: 1, engineId: identity.engineId, step: 'intent', promptId: randomUUID(), deferred: false };
    await saveOnboarding(project, draft);
    return { home, project, draft, identity };
}

/** Constructs an answer to the exact currently displayed prompt. */
function answer(state, value) {
    return { promptId: state.prompt.id, action: 'answer', answer: value };
}

test('pending setup serves the signed UI through the gateway and uses the built-in page only without a bundle', async t => {
    const { project, draft } = await pending(t);
    const session = new OnboardingSession(project, draft, new OnboardingUploads(join(project.root, 'uploads')), {}, async () => assert.fail('not confirmed'));
    const cookie = 'a'.repeat(22);
    let approved = true;
    const ui = { serve: async () => approved ? new Response('<title>Platform setup</title>') : undefined };
    const gateway = new Gateway({ access: { authenticate: token => token === cookie ? { role: 'owner', sessionId: 'test' } : undefined },
        documents: (request, actor) => onboardingDocuments(request, actor, session, ui, draft.engineId) });
    const request = authenticated => new Request('https://engine.example.test/', { headers: { host: 'engine.example.test', accept: 'text/html', ...(authenticated ? { cookie: SESSION_COOKIE_NAME + '=' + cookie } : {}) } });
    const connection = { hostname: 'engine.example.test', clientIp: '127.0.0.1' };
    const anonymous = await gateway.handle(request(false), connection);
    assert.equal(anonymous.status, 303);
    assert.match(anonymous.headers.get('location'), /sign-in/);
    assert.match(await (await gateway.handle(request(true), connection)).text(), /Platform setup/);
    approved = false;
    assert.match(await (await gateway.handle(request(true), connection)).text(), /Loading project setup/);
});

test('an additional harness failure remains visible with the real completed check and review details', async t => {
    const { home, project, draft } = await pending(t);
    const fixture = await fakeHarness(t, home);
    const plugin = harnessPlugin('claude-code');
    const inspect = plugin.inspect;
    plugin.inspect = async () => { throw new Error('PRIVATE_PROVIDER_DIAGNOSTIC'); };
    t.after(() => { plugin.inspect = inspect; });
    const apiPlugin = harnessPlugin('qwen-code');
    const inspectApi = apiPlugin.inspect;
    apiPlugin.inspect = plugin.inspect;
    t.after(() => { apiPlugin.inspect = inspectApi; });
    // A formerly verified key in the private draft no longer passes preparation. The explicit billing mode remains,
    // but that unsuccessful route must not get a credential copied into the final project.
    await savePreparedApiKey(project.root, apiPlugin, 'fixture-stale-key');
    const session = new OnboardingSession(project, draft, new OnboardingUploads(join(project.root, 'uploads')), fixture.env, async () => assert.fail('not confirmed'));
    t.after(() => session.stop());
    await session.answer(answer(session.state(), { kind: 'text', text: '', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['claude-code', 'openai-codex', 'qwen-code'] }));
    await waitFor(() => session.state().prompt?.title === 'Project name');
    const state = session.state();
    assert.equal(state.activity.find(item => item.id === 'openai-codex-check').status, 'done');
    const failed = state.activity.find(item => item.id === 'claude-code-check');
    assert.equal(failed.status, 'failed');
    assert.ok(failed.detail);
    assert.doesNotMatch(JSON.stringify(state), /PRIVATE_PROVIDER_DIAGNOSTIC/);
    await session.answer(answer(state, { kind: 'text', text: 'Browser project', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'text', text: 'browser-project', fileIds: [] }));
    assert.equal(session.state().prompt.title, 'Decision autonomy');
    assert.deepEqual(session.state().prompt.initial, ['balanced']);
    await session.answer(answer(session.state(), {kind:'choice',choiceIds:['cautious']}));
    const review = session.state();
    assert.equal(review.canDefer, false);
    assert.equal(review.prompt.title, 'Review your project setup');
    assert.match(review.prompt.question, /first task/);
    assert.equal(review.prompt.confirmLabel, 'Create and start project');
    assert.equal(review.prompt.declineLabel, 'Edit folder');
    assert.deepEqual(review.prompt.details.map(item => item.label), ['Project', 'Folder', 'AI tools', 'AI tools needing setup', 'Decision autonomy']);
    assert.equal(review.prompt.details[0].text, 'Browser project');
    assert.equal(review.prompt.details[1].text, 'browser-project');
    assert.equal(review.prompt.details[2].text, 'OpenAI Codex', 'only verified routes are used for project creation checks');
    assert.equal(review.prompt.details[3].text, 'Claude Code, Qwen Code');
    assert.equal(review.activity.find(item => item.id === failed.id).status, 'failed');
    api.ENGINE_API_ROUTES.getOnboarding.responses[200].schema.parse(review);
    const saved = await readOnboarding(project);
    assert.deepEqual(saved.harnesses, ['openai-codex']);
    assert.deepEqual(saved.selectedHarnesses, ['claude-code', 'openai-codex', 'qwen-code']);
    const restored = new OnboardingSession(project, saved, session.uploads, fixture.env, async () => assert.fail('not confirmed'));
    assert.deepEqual(restored.state(), review);

    // A real staged-project write: do not retry failed preparation and do not infer unselected installed tools.
    const built = projectAt(join(project.root, 'workspace', 'browser-project'));
    await initializeStaged(project, built, { ...saved, step: 'create' }, session.uploads, fixture.env);
    const config = JSON.parse(await readFile(built.configPath, 'utf8'));
    assert.equal(config.decisionAutonomy.mode, 'CAUTIOUS');
    const tools = config.tools.filter(tool => tool.type === 'HARNESS');
    assert.deepEqual(tools.map(tool => [tool.name, tool.authentication, tool.isEnabled]), [
        ['claude-code', 'NATIVE', true], ['openai-codex', 'NATIVE', true], ['qwen-code', 'API_KEY', true],
    ]);
    assert.equal(tools[0].accountProfile, 'project-' + saved.engineId);
    assert.equal(tools[2].apiKey, '${{ env.' + apiPlugin.setupApiKey.reference + ' }}');
    assert.doesNotMatch(JSON.stringify(config), /fixture-stale-key/);
    assert.doesNotMatch(await readFile(join(built.root, '.env'), 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; return ''; }), /fixture-stale-key/);
    assert.deepEqual(JSON.parse(await git(built.root, ['show', 'HEAD:ptbk.json'])), config);
    assert.match(await readFile(join(built.root, 'agents', '.core', 'router.book'), 'utf8'), /^MODEL harness=OPENAI_CODEX /m);

    // Reopening the picker after a successful route check must keep the owner's incomplete choices checked.
    for (let count = 0; count < 4; count++) await restored.answer({ promptId: restored.state().prompt.id, action: 'back' });
    assert.deepEqual(restored.state().prompt.initial, ['claude-code', 'openai-codex', 'qwen-code']);
    await restored.answer(answer(restored.state(), { kind: 'choice', choiceIds: ['openai-codex'] }));
    await waitFor(() => restored.state().prompt?.title === 'Project name');
    assert.deepEqual((await readOnboarding(project)).selectedHarnesses, ['openai-codex']);
    await restored.stop();
});

test('temporary provider restrictions settle onboarding without a sign-in or skip and survive draft restoration', async t => {
    for (const [error, kind] of [
        ['Usage limit reached; try again in 2 hours', 'quota'],
        ['HTTP status 503: service unavailable', 'temporary'],
        ['insufficient_quota', 'budget'],
    ]) {
        const { home, project, draft } = await pending(t);
        const fixture = await fakeHarness(t, home);
        const env = { ...fixture.env, FAKE_CODEX_CHECK_ERROR: error };
        const uploads = new OnboardingUploads(join(project.root, 'uploads'));
        const confirmed = Promise.withResolvers();
        let session = new OnboardingSession(project, draft, uploads, env, async final => { confirmed.resolve(final); });
        t.after(() => session.stop());
        await session.answer(answer(session.state(), { kind: 'text', text: 'Create a project', fileIds: [] }));
        await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['openai-codex'] }));
        await waitFor(() => session.state().prompt?.title === 'Project name');
        assert.equal(session.signInOptions(), undefined, 'no login is requested for a temporary restriction');
        const activity = session.state().activity.find(item => item.id === 'openai-codex-check');
        assert.equal(activity.status, 'done');
        assert.equal(activity.availability.kind, kind);
        assert.match(activity.detail, /live verification deferred/i);
        let saved = await readOnboarding(project);
        assert.deepEqual(saved.harnesses, ['openai-codex']);
        assert.equal(saved.deferredHarnesses['openai-codex'].availability.kind, kind);
        await session.stop();
        session = new OnboardingSession(project, saved, uploads, env, async final => { confirmed.resolve(final); });
        assert.equal(session.state().activity.find(item => item.id === 'openai-codex-check').availability.kind, kind);
        await session.answer(answer(session.state(), { kind: 'text', text: 'Deferred project', fileIds: [] }));
        await session.answer(answer(session.state(), { kind: 'text', text: 'deferred-project', fileIds: [] }));
        assert.deepEqual(session.state().prompt.initial, ['balanced']);
        await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['balanced'] }));
        await session.answer(answer(session.state(), { kind: 'confirm', confirmed: true }));
        saved = await confirmed.promise;
        assert.equal(saved.autonomy, 'balanced');
        assert.deepEqual(saved.harnesses, ['openai-codex']);
        assert.equal(saved.deferredHarnesses['openai-codex'].availability.kind, kind);
    }
});

test('Codex can finish while the first tool is still being checked; skipping its key prompt preserves Codex', { skip: process.platform === 'win32' }, async (t) => {
    const { home, project, draft } = await pending(t);
    const { env, variant } = await fakeApiHarness(t, home, 'qwen-code');
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const inspect = variant.inspect;
    variant.inspect = async context => {
        started.resolve();
        await release.promise;
        return await inspect(context);
    };
    t.after(() => { variant.inspect = inspect; });
    const session = new OnboardingSession(project, draft, new OnboardingUploads(join(project.root, 'uploads')), { ...env, HOME: home }, async () => assert.fail());
    t.after(() => { release.resolve(); return session.stop(); });
    await session.answer(answer(session.state(), { kind: 'text', text: '', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['qwen-code', 'openai-codex'] }));
    try {
        await started.promise;
        await waitFor(() => session.state().activity.some(item => item.id === 'openai-codex-check' && item.status === 'done'));
        assert.equal(session.state().prompt, null);
    } finally {
        release.resolve();
    }

    const login = await waitFor(() => session.state().prompt ?? false);
    assert.equal(login.declineLabel, 'Skip Qwen Code');
    const key = await session.answer({ promptId: login.id, action: 'alternative', alternativeId: 'api-key' });
    assert.equal(key.prompt.kind, 'secret');
    const skip = { promptId: key.prompt.id, action: 'alternative', alternativeId: 'skip-harness' };
    await session.answer(skip);
    await assert.rejects(session.answer(skip), /changed/);
    await waitFor(() => session.state().prompt?.title === 'Project name');
    const saved = await readOnboarding(project);
    assert.deepEqual(saved.harnesses, ['openai-codex']);
    assert.deepEqual(saved.selectedHarnesses, ['openai-codex']);
    assert.deepEqual(saved.activity.map(({ id, status }) => [id, status]).sort(), [
        ['openai-codex-check', 'done'], ['qwen-code-check', 'skipped'],
    ]);

    await session.answer(answer(session.state(), { kind: 'text', text: 'Skip test', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'text', text: 'skip-test', fileIds: [] }));
    assert.equal(session.state().prompt.title, 'Decision autonomy');
    await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['balanced'] }));
    assert.deepEqual(session.state().prompt.details.slice(2, 4), [
        { label: 'AI tools', text: 'OpenAI Codex' }, { label: 'Skipped AI tools', text: 'Qwen Code' },
    ]);
});

test('skip can advance to another pending sign-in, but not discard the only remaining tool', { skip: process.platform === 'win32' }, async (t) => {
    const { home, project, draft } = await pending(t);
    const { env } = await fakeApiHarness(t, home, 'qwen-code');
    const gemini = join(home, 'provider-bin', 'gemini');
    await writeFile(gemini, '#!/bin/sh\nif test "$1" = --version; then echo 1.0.0; else exit 1; fi\n', { mode: 0o755 });
    await mkdir(join(home, '.qwen'));
    await writeFile(join(home, '.qwen', 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'openai' } } }));
    const session = new OnboardingSession(project, draft, new OnboardingUploads(join(project.root, 'uploads')), { ...env, HOME: home }, async () => assert.fail());
    t.after(() => session.stop());
    await session.answer(answer(session.state(), { kind: 'text', text: '', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['qwen-code', 'gemini'] }));
    const qwen = await waitFor(() => session.state().prompt?.title === 'Qwen Code sign-in' && session.state());
    assert.match(qwen.prompt.error, /OpenAI-compatible API key, not a Qwen account/);
    assert.equal(qwen.prompt.declineLabel, 'Skip Qwen Code');
    await session.answer(answer(qwen, { kind: 'confirm', confirmed: false }));
    const second = await waitFor(() => session.state().prompt?.title === 'Gemini CLI sign-in' && session.state());
    assert.equal(second.prompt.declineLabel, 'Choose AI tools');
    const key = await session.answer({ promptId: second.prompt.id, action: 'alternative', alternativeId: 'api-key' });
    assert(!key.prompt.alternatives.some(item => item.id === 'skip-harness'));
    await assert.rejects(session.answer({ promptId: key.prompt.id, action: 'alternative', alternativeId: 'skip-harness' }), /offered action/);
    assert.deepEqual((await readOnboarding(project)).harnesses, ['gemini']);
});

/** Fake only the npm download; use real Windows cmd launchers and the engine's actual install/registration code. */
async function windowsClaudeNpmFixture(bin, home, { recover = false } = {}) {
    const calls = join(home, 'claude-npm-calls.jsonl');
    const good = join(bin, 'working-claude.cjs');
    await writeFile(good, `
const args = process.argv.slice(2);
if (args[0] === '--version') console.log('2.1.346 (Claude Code)');
else if (args.join(' ') === 'auth status --json') console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }));
else if (args[0] === '-p') console.log(JSON.stringify({ type: 'result', result: 'PONG' }));
else if (args[0] === '--help') console.log('Usage: claude --model <model>');
else process.exit(1);
`);
    await writeFile(join(bin, 'npm.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0npm.cjs" %*\r\n`);
    await writeFile(join(bin, 'npm.cjs'), `
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('12.1.0'); process.exit(0); }
const log = ${JSON.stringify(calls)};
const count = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\\n').length : 0;
fs.appendFileSync(log, JSON.stringify(args) + '\\n');
if (args[0] !== 'install' || !args.includes('--global') || !args.includes('--include=optional') ||
    !args.includes('--ignore-scripts=false') || !args.includes('--allow-scripts=@anthropic-ai/claude-code') ||
    !args.includes('@anthropic-ai/claude-code')) process.exit(2);
const prefix = args[args.indexOf('--prefix') + 1];
// First npm exit is 0 but the launcher is still broken; the second fresh tree can recover.
fs.copyFileSync(path.join(__dirname, ${recover} && count > 0 ? 'working-claude.cjs' : 'broken-claude.cjs'), path.join(prefix, 'claude.cjs'));
fs.writeFileSync(path.join(prefix, 'claude.cmd'), ${JSON.stringify(`@echo off\r\n"${process.execPath}" "%~dp0claude.cjs" %*\r\n`)});
`);
    return calls;
}

/** A Windows version probe must never invoke the broken launcher for auth or inference. */
async function brokenWindowsClaude(bin, marker) {
    await writeFile(join(bin, 'broken-claude.cjs'), `
if (process.argv[2] === '--version') console.error('claude.exe is not compatible with the version of Windows you are running.');
else require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'unexpected');
process.exit(1);
`);
    await writeFile(join(bin, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0broken-claude.cjs" %*\r\n`);
}

test('Windows onboarding automatically repairs a broken Claude launcher and verifies the replacement', { skip: process.platform !== 'win32' }, async (t) => {
    const { home, project, draft } = await pending(t);
    const { env } = await fakeHarness(t, home);
    const bin = join(home, 'fake bin');
    const marker = join(home, 'unexpected-sign-in');
    await brokenWindowsClaude(bin, marker);
    const calls = await windowsClaudeNpmFixture(bin, home, { recover: true });
    const isolated = { ...env, USERPROFILE: home, HOME: home, LOCALAPPDATA: join(home, 'Local'), APPDATA: join(home, 'Roaming'), NVM_SYMLINK: '', NPM_CONFIG_PREFIX: '' };
    const session = new OnboardingSession(project, draft, new OnboardingUploads(join(project.root, 'uploads')), isolated, async () => assert.fail());
    t.after(() => session.stop());
    await session.answer(answer(session.state(), { kind: 'text', text: '', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['claude-code', 'openai-codex'] }));
    await waitFor(() => session.state().prompt?.title === 'Project name');
    const activity = session.state().activity;
    assert.equal(activity.find(item => item.id === 'claude-code-install').status, 'done');
    assert.equal(activity.find(item => item.id === 'claude-code-check').status, 'done');
    assert.deepEqual((await readOnboarding(project)).harnesses, ['claude-code', 'openai-codex']);
    const installs = (await readFile(calls, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(installs.length, 2);
    const prefixes = installs.map(args => args[args.indexOf('--prefix') + 1]);
    assert.notEqual(prefixes[0], prefixes[1]);
    await assert.rejects(stat(prefixes[0]), { code: 'ENOENT' });
    await assert.rejects(stat(marker), { code: 'ENOENT' });
    assert.match(await readFile(join(bin, 'broken-claude.cjs'), 'utf8'), /not compatible/);
    const saved = JSON.parse(await readFile(join(env.PTBK_HOME, 'harness-executables', 'claude-code.installed.json'), 'utf8'));
    assert.equal(saved.path, join(prefixes[1], 'claude.cmd'));
    const after = await harnessPlugin('claude-code').inspect({ projectRoot: project.root, env: isolated });
    assert.equal(after.executablePath, saved.path);
    assert.equal(after.version, '2.1.346');
});

test('an unlaunchable Claude executable is an installation problem, not an account prompt', async (t) => {
    const { home, project, draft } = await pending(t);
    const { env } = await fakeHarness(t, home);
    const bin = join(home, 'fake bin');
    const marker = join(home, 'unexpected-sign-in');
    const script = join(bin, 'broken-claude.cjs');
    await writeFile(script, `
if (process.argv[2] === '--version') console.error('claude.exe is not compatible with the version of Windows you are running.');
else require('node:fs').writeFileSync(process.env.CLAUDE_FIXTURE_UNEXPECTED_SIGN_IN, 'unexpected');
process.exit(1);
`);
    let npmCalls;
    if (process.platform === 'win32') {
        await writeFile(join(bin, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0broken-claude.cjs" %*\r\n`);
        npmCalls = await windowsClaudeNpmFixture(bin, home);
    } else {
        await writeFile(join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
    }
    const session = new OnboardingSession(project, draft, new OnboardingUploads(join(project.root, 'uploads')),
        { ...env, USERPROFILE: home, HOME: home, LOCALAPPDATA: join(home, 'Local'), APPDATA: join(home, 'Roaming'), NVM_SYMLINK: '', NPM_CONFIG_PREFIX: '', CLAUDE_FIXTURE_UNEXPECTED_SIGN_IN: marker }, async () => assert.fail());
    t.after(() => session.stop());
    await session.answer(answer(session.state(), { kind: 'text', text: '', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['claude-code', 'openai-codex'] }));
    await waitFor(() => session.state().prompt?.title === 'Project name');
    const failed = session.state().activity.find(item => item.id === 'claude-code-check');
    assert.equal(failed.status, 'failed');
    assert.match(failed.detail, /Windows could not run.*claude --version/);
    if (npmCalls) {
        assert.equal(session.state().activity.find(item => item.id === 'claude-code-install').status, 'failed');
        assert.equal((await readFile(npmCalls, 'utf8')).trim().split('\n').length, 2);
        await assert.rejects(stat(join(env.PTBK_HOME, 'harness-executables', 'claude-code.installed.json')), { code: 'ENOENT' });
    }
    await assert.rejects(stat(marker), { code: 'ENOENT' });
    assert.deepEqual((await readOnboarding(project)).harnesses, ['openai-codex']);
});

test('skipping a device-code prompt stops that challenge and keeps the verified tool', { skip: process.platform === 'win32' }, async (t) => {
    const { home, project, draft } = await pending(t);
    const { env } = await fakeHarness(t, home);
    const bin = join(home, 'fake bin');
    await writeFile(join(bin, 'copilot'), `#!/bin/sh
case "$*" in
    --version) echo 1.0.0;;
    'login --help') echo --device-code;;
    'login --device-code')
        printf 'To authenticate, visit https://github.com/login/device and enter code ABCD-1234\n'
        exec sleep 60;;
esac
`, { mode: 0o755 });
    const session = new OnboardingSession(project, draft, new OnboardingUploads(join(project.root, 'uploads')),
        { ...env, COPILOT_HOME: join(home, 'copilot-home') }, async () => assert.fail());
    t.after(() => session.stop());
    await session.answer(answer(session.state(), { kind: 'text', text: '', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['github-copilot', 'openai-codex'] }));
    const prompt = await waitFor(() => session.state().prompt?.kind === 'harness-login' && session.state().prompt);
    assert.equal(prompt.userCode, 'ABCD-1234');
    api.ENGINE_API_ROUTES.getOnboarding.responses[200].schema.parse(session.state());
    await session.answer({ promptId: prompt.id, action: 'alternative', alternativeId: 'skip-harness' });
    await waitFor(() => session.state().prompt?.title === 'Project name', { timeoutMs: 8_000 });
    assert.deepEqual((await readOnboarding(project)).harnesses, ['openai-codex']);
    assert.doesNotMatch(JSON.stringify(await readOnboarding(project)), /ABCD-1234/);
});

test('Claude uses a stable private profile for each engine from the first check through restart', async (t) => {
    const first = await pending(t);
    const second = await pending(t);
    const plugin = harnessPlugin('claude-code');
    const env = { HOME: first.home, CLAUDE_CONFIG_DIR: '/legacy', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/shared' };
    const profile = project => instanceEnvironment(plugin, nativeSetupTool(plugin, project.draft.engineId), undefined, env);
    assert.notEqual(profile(first).CLAUDE_CONFIG_DIR, profile(second).CLAUDE_CONFIG_DIR);
    assert.equal(profile(first).CLAUDE_SECURESTORAGE_CONFIG_DIR, profile(first).CLAUDE_CONFIG_DIR);
    assert.equal(profile(first).CLAUDE_CONFIG_DIR, profile({ draft: await readOnboarding(first.project) }).CLAUDE_CONFIG_DIR);
    assert.equal(instanceEnvironment(plugin, nativeSetupTool(plugin), undefined, env).CLAUDE_CONFIG_DIR, '/legacy');
});

test('changing tools during a sign-in drops stale activity and verifies only the new selection', { skip: process.platform === 'win32' }, async (t) => {
    const { home, project, draft } = await pending(t);
    const { env } = await fakeApiHarness(t, home, 'gemini');
    const session = new OnboardingSession(project, draft, new OnboardingUploads(join(project.root, 'uploads')), env, async () => assert.fail());
    t.after(() => session.stop());
    await session.answer(answer(session.state(), { kind: 'text', text: '', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['gemini'] }));
    const login = await waitFor(() => session.signInOptions() && session.state());
    const back = await session.answer({ promptId: login.prompt.id, action: 'back' });
    assert.deepEqual(back.activity, []);
    const empty = await session.answer(answer(back, { kind: 'choice', choiceIds: [] }));
    assert.deepEqual(empty.prompt.initial, []);
    assert.match(empty.prompt.error, /at least one/);
    await session.answer(answer(empty, { kind: 'choice', choiceIds: ['openai-codex'] }));
    await assert.rejects(session.answer(answer(login, { kind: 'confirm', confirmed: true })), /changed/);
    await waitFor(() => session.state().prompt?.title === 'Project name');
    assert.deepEqual(session.state().activity.map(({ id, status }) => [id, status]), [['openai-codex-check', 'done']]);
    assert.deepEqual((await readOnboarding(project)).harnesses, ['openai-codex']);
});

test('an apparently signed-in Gemini that fails inference offers sign-in and shows a redacted CLI diagnostic', { skip: process.platform === 'win32' }, async (t) => {
    const { home, project, draft } = await pending(t);
    const { env } = await fakeApiHarness(t, home, 'gemini');
    const config = join(env.GEMINI_CLI_HOME, '.gemini');
    await mkdir(config, { recursive: true });
    await writeFile(join(config, 'oauth_creds.json'), '{}');
    await writeFile(join(home, 'provider-bin', 'gemini'), `#!/bin/sh
if test "$1" = '--version'; then echo 3.0.0; else echo 'Workspace access denied for fixture-secret-value' >&2; exit 1; fi
`);
    const session = new OnboardingSession(project, draft, new OnboardingUploads(join(project.root, 'uploads')), { ...env, TEST_ACCESS_TOKEN: 'fixture-secret-value' }, async () => assert.fail());
    t.after(() => session.stop());
    await session.answer(answer(session.state(), { kind: 'text', text: '', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['gemini'] }));
    const state = await waitFor(() => session.signInOptions() && session.state());
    assert.match(state.prompt.error, /Workspace access denied/);
    assert.doesNotMatch(JSON.stringify(state), /fixture-secret-value/);
    assert(state.prompt.alternatives.some(item => item.id === 'api-key'));
});

test('a rootless server with systemd 255 can review and create its project with an actionable Wallet notice', { skip: process.platform !== 'linux' }, async t => {
    const { home, project, draft } = await pending(t);
    const { env } = await fakeHarness(t, home);
    delete env.PTBK_HOST_UNLOCK;
    const executable = join(home, 'fake bin', 'systemd-creds');
    await writeFile(executable, '#!/bin/sh\nif test "$1" = --user; then echo "Unknown option --user" >&2; else echo "Permission denied" >&2; fi\nexit 1\n', { mode: 0o755 });
    let created = false;
    const session = new OnboardingSession(project, draft, new OnboardingUploads(join(project.root, 'uploads')), env, async (_, save) => { created = true; await save({ step: 'done' }); });
    t.after(() => session.stop());
    await session.answer(answer(session.state(), { kind: 'text', text: '', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['openai-codex'] }));
    await waitFor(() => session.state().prompt?.title === 'Project name');
    await session.answer(answer(session.state(), { kind: 'text', text: 'Database', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'text', text: 'database', fileIds: [] }));
    assert.equal(session.state().prompt.title, 'Decision autonomy');
    assert.deepEqual(session.state().prompt.initial, ['balanced']);
    await session.answer(answer(session.state(), {kind:'choice',choiceIds:['cautious']}));
    const review = session.state();
    assert.match(review.prompt.details.find(item => item.label === 'Wallet').text, /Wallet cannot save logins.*systemd 256/i);
    api.ENGINE_API_ROUTES.getOnboarding.responses[200].schema.parse(review);
    await session.answer(answer(review, { kind: 'confirm', confirmed: true }));
    await waitFor(() => created);
});

test('an HTTPS pairing URL supplies the dashboard and its origin survives a fresh process', async (t) => {
    const { project, identity } = await pending(t);
    const code = 'a'.repeat(26);
    const origin = 'https://dashboard.example.test:444';
    const link = origin + '/link#' + code;
    assert.deepEqual(parseAppLink(link, {}).linkCode, code);
    assert.equal(parseAppLink(link, {}).settings.dashboardUrl, origin);
    assert.equal(parseAppLink(code, {}).settings.dashboardUrl, 'https://app.ptbk.io', 'a bare code goes to the default dashboard');
    // A conflicting PTBK_DASHBOARD_URL is refused, naming both origins.
    assert.throws(() => parseAppLink(link, { PTBK_DASHBOARD_URL: 'https://another.example.test' }), /at https:\/\/dashboard\.example\.test:444, but PTBK_DASHBOARD_URL is https:\/\/another\.example\.test/);
    const refusals = [
        [link.replace('https:', 'http:'), /must start with https:\/\//],
        [link.replace('/link', '/wrong'), /must have the path \/link/],
        [link.replace('/link#', '/link?token=abc#'), /must not contain a query/],
        [link.replace('dashboard.', 'user@dashboard.'), /must not contain a user name or password/],
        [`${origin}/link#${'a'.repeat(25)}`, /must end with #<link code>/],
        ['not a link', /neither a link URL nor a link code/],
    ];
    for (const [invalid, rule] of refusals) {
        // Each refusal names the rule, never the value (it carries the link code).
        assert.throws(() => parseAppLink(invalid, {}), (error) => rule.test(error.message) && !error.message.includes(code.slice(0, 25)));
    }
    const engineDomain = 'engines.example.test';
    await storeRegistration(project.runtime.app, { v: 1, engineId: identity.engineId, engineDomain, hostname: identity.engineId + '.' + engineDomain,
        dashboardUrl: origin, relays: ['relay.example.test'], registeredAt: new Date().toISOString() });
    assert.equal((await readRegistration(project.runtime.app, identity, appSettings({}))).dashboardUrl, origin);
});

test('onboarding API keeps uploads and answers private, rejects stale clients, and resumes the next step from disk', async (t) => {
    const { project, draft } = await pending(t);
    const uploads = new OnboardingUploads(join(project.root, 'uploads'));
    const session = new OnboardingSession(project, draft, uploads, {}, async () => assert.fail('not confirmed'));
    const access = await AccessStore.open(project.runtime.app);
    const engine = new EngineApi({ onboarding: session, projectRoot: project.root, stateDirectory: project.runtime.app, engineId: () => draft.engineId,
        hostname: () => draft.engineId + '.engines.example.test', dashboardUrl: () => null, security: () => undefined, ui: () => ({}) });
    const owner = { memberId: 'owner', role: 'owner', permissions: ['settings.manage', 'files.read', 'files.write', 'agents.read'] };
    const outsider = { memberId: 'guest', role: 'member', permissions: ['files.read', 'files.write'] };
    const call = (route, init, actor = owner) => engine.handle(new Request('https://engine.example.test/api/v1' + route, init), actor, access);
    const before = await (await call('/onboarding')).json();
    assert.equal(before.prompt.kind, 'text');
    assert.equal(before.prompt.title, 'About your project');
    assert.equal(before.prompt.question, 'What would you like Promptbook to help you with?');
    assert.match(before.prompt.placeholder, /draft replies/);
    assert.match(before.prompt.hint, /without a description or files/);
    assert.equal(before.prompt.required, false);
    assert.equal(before.prompt.attachments, true);
    assert.equal(before.canDefer, false);
    assert.deepEqual(before.activity, []);
    assert.deepEqual(before.prompt.details, []);
    assert.deepEqual(before.prompt.alternatives, []);
    api.ENGINE_API_ROUTES.getOnboarding.responses[200].schema.parse(before);
    const abort = new AbortController();
    const events = await call('/events', { signal: abort.signal });
    assert.equal(events.status, 200);
    const reader = events.body.getReader();
    const reading = reader.read();
    abort.abort();
    assert.equal((await reading).done, true, 'the pre-project event subscription closes cleanly');
    await reader.cancel();
    const body = new FormData();
    body.append('file', new Blob(['example attachment'], { type: 'text/plain' }), 'brief.txt');
    body.append('name', 'brief.txt');
    body.append('purpose', 'upload');
    const upload = { method: 'POST', body };
    assert.equal((await call('/files', upload, outsider)).status, 403);
    const uploaded = await call('/files', upload);
    assert.equal(uploaded.status, 201, await uploaded.clone().text());
    const file = await uploaded.json();
    const downloaded = await call('/files/' + file.id + '/content');
    assert.equal(await downloaded.text(), 'example attachment');
    assert.equal(downloaded.headers.get('content-disposition'), 'attachment');
    const response = answer(before, { kind: 'text', text: 'Keep this verbatim.', fileIds: [file.id] });
    const post = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(response) };
    const competing = await Promise.all([call('/onboarding/answer', post), call('/onboarding/answer', post)]);
    assert.deepEqual(competing.map((result) => result.status).sort(), [200, 409]);
    assert.equal((await call('/files/' + file.id, { method: 'DELETE' })).status, 403);
    const deferred = await call('/onboarding/defer', { method: 'POST' });
    assert.equal(deferred.status, 409);
    assert.equal((await deferred.json()).code, 'onboarding-not-deferrable');
    const saved = await readOnboarding(project);
    const reattached = new OnboardingSession(project, saved, uploads, {}, async () => assert.fail('not confirmed'));
    assert.equal(reattached.state().deferred, false);
    assert.equal(reattached.state().canDefer, false);
    assert.equal(reattached.state().prompt.kind, 'choice');
    assert.deepEqual(saved.fileIds, [file.id]);
    assert.equal(saved.intent, 'Keep this verbatim.');
    await reattached.answer({ promptId: reattached.state().prompt.id, action: 'back' });
    assert.equal(reattached.state().prompt.initial, saved.intent);
    assert.equal(reattached.state().deferred, false);
});

test('paired setup stores the inferred language with the brief rather than prompting for a UI language', async (t) => {
    const { home, project, draft } = await pending(t);
    const { env } = await fakeHarness(t, home);
    env.FAKE_CODEX_PROJECT_LANGUAGE = 'fr';
    const session = new OnboardingSession(project, draft, new OnboardingUploads(join(project.root, 'uploads')), env, async () => assert.fail('not confirmed'));
    t.after(() => session.stop());
    const intent = 'Prépare une lettre d’information.';
    await session.answer(answer(session.state(), { kind: 'text', text: intent, fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['openai-codex'] }));
    await waitFor(() => session.state().prompt?.title === 'Project name');
    const prepared = await readOnboarding(project);
    assert.equal(prepared.intent, intent);
    assert.equal(prepared.projectLanguage?.tag, 'fr');
});

test('the daemon waits without a project, restores a draft, then publishes one agenda under the same engine identity', { timeout: 90_000 }, async (t) => {
    const cleanup = [];
    const { home, project, identity } = await pending(t, cleanup);
    const { env } = await fakeHarness(t, home);
    env.FAKE_CODEX_PROJECT_LANGUAGE = 'fr';
    const root = join(home, 'project-result');
    const finalProject = projectAt(root);
    cleanup.push(() => stopService(project, { force: true }), () => stopService(finalProject, { force: true }));
    const run = () => launchDaemon(project, { env, cli: {}, persistent: false, onboarding: true });
    const first = await run();
    const client = first.lookup.client;
    const state = async (target = client) => (await target.request('onboarding-state')).onboarding;
    await assert.rejects(stat(root), { code: 'ENOENT' });
    assert.equal((await client.request('app-status')).engineId, identity.engineId);
    const filePath = join(home, 'brief.txt');
    await writeFile(filePath, 'A private attachment.');
    const uploaded = await client.request('onboarding-upload', { path: filePath });
    await client.request('onboarding-answer', answer(await state(), { kind: 'text', text: 'Prépare une lettre d’information.', fileIds: [uploaded.id] }));
    await assert.rejects(client.request('onboarding-defer'), /Finish creating/);
    await client.request('stop');
    await waitFor(async () => (await lookupService(project)).state === 'stopped', { timeoutMs: 10_000 });
    const second = (await run()).lookup.client;
    assert.equal((await state(second)).deferred, false);
    await second.request('onboarding-answer', answer(await state(second), { kind: 'choice', choiceIds: ['openai-codex'] }));
    await waitFor(async () => (await state(second)).prompt?.title === 'Project name', { timeoutMs: 15_000 });
    const name = await state(second);
    await second.request('onboarding-answer', answer(name, { kind: 'text', text: 'Project result', fileIds: [] }));
    await second.request('onboarding-answer', answer(await state(second), { kind: 'text', text: 'project-result', fileIds: [] }));
    assert.deepEqual((await state(second)).prompt.initial, ['balanced']);
    await second.request('onboarding-answer', answer(await state(second), { kind: 'choice', choiceIds: ['balanced'] }));
    await assert.rejects(stat(root), { code: 'ENOENT' });
    await second.request('onboarding-answer', answer(await state(second), { kind: 'confirm', confirmed: true }));
    await waitFor(async () => {
        const saved = await readOnboarding(project);
        if (saved.error) throw new Error(saved.error);
        return saved.step === 'done';
    }, { timeoutMs: 25_000 });
    const linked = await loadEngineIdentity(finalProject.runtime.app, { create: false });
    assert.equal(linked.engineId, identity.engineId);
    const running = await lookupService(finalProject);
    assert.equal(running.state, 'running');
    const { readKnownProject } = await import('../dist/service/known-projects.js');
    assert.ok((await readKnownProject(finalProject.root, env)).initializedAt, 'App publication registers its real path for the recent picker');
    const wallet = await running.client.request('wallet');
    assert.equal(wallet.state, 'ready');
    assert.equal(wallet.recoveryPending, true, 'paired project creation never asks for words');
    assert.equal((await readFile(join(root, 'specs', '_initial.md'), 'utf8')).trim(), 'Prépare une lettre d’information.\n\n[brief.txt](_initial/brief.txt)');
    assert.equal(await readFile(join(root, 'specs', '_initial', 'brief.txt'), 'utf8'), 'A private attachment.');
    const firstCommit = (await git(root, ['rev-list', '--max-parents=0', 'HEAD'])).trim();
    const initialTree = await git(root, ['ls-tree', '-r', '--name-only', firstCommit]);
    const starterTasks = initialTree.split('\n').filter((path) => /^tasks\/[^/]+\.book$/.test(path));
    assert.equal(starterTasks.length, 1);
    const initialConfig = JSON.parse(await git(root, ['show', `${firstCommit}:ptbk.json`]));
    assert.equal(initialConfig.language, 'fr');
    assert.equal(initialConfig.decisionAutonomy.mode, 'BALANCED');
    const initialTask = await git(root, ['show', `${firstCommit}:${starterTasks[0]}`]);
    assert.match(initialTask, /^TASK Préparer le projet selon le cahier des charges initial — /m);
    assert.match(initialTask, /^TASK AGENT @Expert$/m);
    assert.equal((await readdir(home)).filter((name) => name.startsWith('project-result')).length, 1);
});

test('the Codex adapter presents the native device challenge without exposing other CLI output', async (t) => {
    const root = await temporaryDirectory(t);
    const { env } = await fakeHarness(t, root);
    const [method] = await harnessLoginMethods(harnessPlugin('openai-codex'), { env, projectRoot: root }, 'remote');
    const url = 'https://auth.openai.com/codex/device';
    const native = 'Open this link in your browser\n' + url + '\n2. Enter this one-time code (expires in 15 minutes)\n  \u001b[94mFAKE-C0DE\u001b[0m\nOther untrusted CLI output';
    assert.deepEqual(method.deviceChallenge(native), { url, userCode: 'FAKE-C0DE' });
    assert.equal(method.deviceChallenge(native.replace(url, 'https://example.test/')), undefined);
});

test('the pending engine ships a same-origin onboarding script', async () => {
    const page = await onboardingPage(new Request('https://engine.example.test/'));
    assert.match(await page.text(), /<script type="module" src="\/_ptbk\/onboarding\.js"><\/script>/);
    const script = await onboardingPage(new Request('https://engine.example.test/_ptbk/onboarding.js'));
    assert.match(script.headers.get('content-type'), /javascript/);
    assert.doesNotMatch(await script.text(), /innerHTML|eval\(/);
});

for (const mode of ['return-code', 'terminal', 'api-key']) test('the owner can complete Claude Code sign-in with ' + mode, { skip: process.platform === 'win32' }, async (t) => {
    const { home, project, draft } = await pending(t);
    const bin = join(home, 'fake bin');
    await mkdir(bin);
    const code = 'fixture-one-time-code';
    const marker = join(home, 'claude-ready');
    const recorded = JSON.parse(await readFile(new URL('./fixtures/claude-code-2.1.330-login.json', import.meta.url), 'utf8'));
    const loginOutput = join(home, 'claude-login-output');
    await writeFile(loginOutput, recorded.output);
    const executable = join(bin, 'claude');
    await writeFile(executable, `#!/bin/sh
case "$*" in
  --version) echo '2.1.330 (Claude Code)' ;;
  'auth status --json')
    if test -f "$TEST_CLAUDE_STATE"; then echo '{"loggedIn":true,"authMethod":"oauth"}'; else echo '{"loggedIn":false}'; fi ;;
  'auth login --help') echo 'Usage: claude auth login --claudeai' ;;
  'auth login --claudeai')
    test -t 0 && test -t 1 || exit 1
    stty -echo
    cat "$TEST_CLAUDE_LOGIN_OUTPUT"
    IFS= read -r code
    test "$code" = '${code}' && touch "$TEST_CLAUDE_STATE" ;;
  -p*) test -f "$TEST_CLAUDE_STATE" || { test "$ANTHROPIC_API_KEY" = 'fixture-anthropic' && test -n "$CLAUDE_CONFIG_DIR" && test -z "$CLAUDE_CODE_OAUTH_TOKEN"; } || exit 1
       echo '{"type":"result","subtype":"success","result":"PONG"}' ;;
esac
`);
    await chmod(executable, 0o755);
    const env = { ...process.env, PATH: bin + delimiter + process.env.PATH, TEST_CLAUDE_STATE: marker, TEST_CLAUDE_LOGIN_OUTPUT: loginOutput };
    const uploads = new OnboardingUploads(join(project.root, 'uploads'));
    const session = new OnboardingSession(project, draft, uploads, env, async () => assert.fail('not confirmed'));
    t.after(() => session.stop());
    await session.answer(answer(session.state(), { kind: 'text', text: '', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['claude-code'] }));
    await waitFor(() => session.state().prompt?.kind === 'harness-login', { timeoutMs: 6000, intervalMs: 40 });
    if (mode === 'api-key') {
        const waiting = session.state();
        assert(waiting.prompt.alternatives.some(item => item.id === 'api-key'));
        await session.answer({ promptId: waiting.prompt.id, action: 'alternative', alternativeId: 'api-key' });
        const secret = await waitFor(() => session.state().prompt?.kind === 'secret' && session.state(), { timeoutMs: 6000 });
        assert.equal(secret.prompt.helpUrl, 'https://console.anthropic.com/settings/keys');
        await session.answer(answer(secret, { kind: 'secret', value: 'fixture-anthropic' }));
        await waitFor(() => session.state().prompt?.title === 'Project name', { timeoutMs: 6000 });
        assert.equal((await readPreparedApiHarness(project.root, harnessPlugin('claude-code'))).credential.name, 'PTBK_ANTHROPIC_API_KEY');
        assert(!JSON.stringify(await readOnboarding(project)).includes('fixture-anthropic'));
        return;
    }
    if (mode === 'return-code') {
        const waiting = session.state();
        assert.equal(waiting.prompt.method, 'return-code');
        assert.equal(waiting.prompt.url, recorded.url);
        await assert.rejects(session.answer(answer(waiting, { kind: 'harness-login', returnCode: 'code\nextra-input' })), /one line/);
        await session.answer(answer(waiting, { kind: 'harness-login', returnCode: code }));
        await assert.rejects(session.answer(answer(waiting, { kind: 'harness-login', returnCode: code })), /changed/);
        await waitFor(() => session.state().prompt?.title === 'Project name', { timeoutMs: 6000, intervalMs: 40 });
        assert.doesNotMatch(JSON.stringify(await readOnboarding(project)), new RegExp(code + '|fixture-state'));
        return;
    }
    await session.prepareTerminal();
    await waitFor(() => session.view().nativeLogin, { timeoutMs: 6000, intervalMs: 40 });
    const waiting = session.state();
    const hostname = 'engine.example.test';
    const path = '/_ptbk/harness-terminal';
    assert.equal(session.signInOptions().apiKey.label, 'Anthropic API key');
    const inactive = await harnessTerminalPage(new Request(`https://${hostname}${path}`), { role: 'owner' }, { signInOptions: () => undefined, prepareTerminal: async () => {} });
    assert.equal(inactive.status, 404);
    const cookies = { owner: 'a'.repeat(22), outsider: 'b'.repeat(22), second: 'c'.repeat(22) };
    const actors = {
        [cookies.owner]: { role: 'owner', sessionId: 'first' },
        [cookies.outsider]: { role: 'member', sessionId: 'member' },
        [cookies.second]: { role: 'owner', sessionId: 'second' },
    };
    const gateway = new Gateway({
        access: { authenticate: (token) => actors[token] },
        documents: (request, actor) => harnessTerminalPage(request, actor, session),
    });
    const id = randomUUID();
    const send = (command, cookie = cookies.owner, origin = `https://${hostname}`) => gateway.handle(new Request(`https://${hostname}${path}`, {
        method: 'POST', headers: { host: hostname, origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', ...(cookie ? { cookie: `${SESSION_COOKIE_NAME}=${cookie}` } : {}) },
        body: JSON.stringify({ id, promptId: waiting.prompt.id, ...command }),
    }), { hostname, clientIp: '127.0.0.1' });
    const page = await gateway.handle(new Request(`https://${hostname}${path}`, { headers: { host: hostname, cookie: `${SESSION_COOKIE_NAME}=${cookies.owner}` } }), { hostname });
    const html = await page.text();
    const nonce = /nonce="([^"]+)"/.exec(html)?.[1];
    assert(nonce);
    assert.doesNotMatch(html, /type="password"/);
    assert(page.headers.get('content-security-policy').includes(`style-src 'self' 'nonce-${nonce}'`));
    assert(page.headers.get('content-security-policy').includes("script-src 'self'"));
    assert.equal((await send({ action: 'start' }, null)).status, 401);
    assert.equal((await send({ action: 'start' }, cookies.outsider)).status, 403);
    assert.equal((await send({ action: 'start' }, cookies.owner, 'https://another.test')).status, 403);
    assert.equal((await send({ action: 'start', promptId: randomUUID() })).status, 409);
    assert.equal((await send({ action: 'start' })).status, 200);
    assert.equal((await send({ action: 'read', offset: 0 }, cookies.second)).status, 409);
    await assert.rejects(session.terminal('local', { id: randomUUID(), promptId: waiting.prompt.id, action: 'start' }), /already open/);
    await waitFor(async () => (await (await send({ action: 'read', offset: 0 })).json()).output.includes('Paste code here if prompted'), { timeoutMs: 5000, intervalMs: 40 });
    assert.equal((await send({ action: 'write', data: code + '\r' })).status, 200);
    const frame = await waitFor(async () => {
        const current = await (await send({ action: 'read', offset: 0 })).json();
        return current.done && current;
    }, { timeoutMs: 5000, intervalMs: 40 });
    assert(!frame.output.includes(code), 'the provider prompt controls echo');
    await session.answer(answer(waiting, { kind: 'confirm', confirmed: true }));
    await waitFor(() => session.state().prompt?.title === 'Project name', { timeoutMs: 6000, intervalMs: 40 });
    assert.doesNotMatch(JSON.stringify(await readOnboarding(project)), new RegExp(code));
    assert.equal((await send({ action: 'read', offset: 0 })).status, 409);
});

/** Produces the native adapter outputs and refuses any credential, endpoint or model other than the test choice. */
async function fakeApiHarness(t, home, id, providerError = false) {
    const bin = join(home, 'provider-bin');
    await mkdir(bin);
    const variant = harnessPlugin(id);
    const setup = variant.setupApiKey;
    const key = 'fixture-key-' + id;
    const executable = join(bin, variant.executable);
    const scope = id === 'gemini'
        ? 'test -n "$GEMINI_CLI_HOME" && test -z "$GOOGLE_GENAI_USE_VERTEXAI"'
        : id === 'qwen-code'
          ? `test "$OPENAI_BASE_URL" = '${setup.baseUrl}' && case "$*" in *'--auth-type openai'*) true;; *) exit 1;; esac`
          : 'test -n "$XDG_DATA_HOME" && case "$*" in *\'--variant high\'*) true;; *) exit 1;; esac';
    await writeFile(executable, `#!/bin/sh
case "$*" in
    --version) echo 3.0.0; exit ;;
    --help) echo --standalone; exit ;;
    'run --help') echo --variant; exit ;;
    'auth list') echo '0 credentials'; exit ;;
esac
test "$${variant.apiKeyVariable}" = '${key}' || exit 1
${scope} || exit 1
case "$*" in *'--model ${setup.model}'*) ;; *) exit 1 ;; esac
${providerError ? "echo 'HTTP status 503: service unavailable' >&2; exit 1" : ''}
if test '${id}' = 'opencode'; then
    echo '{"type":"text","part":{"text":"PONG"}}'
else
    echo '{"type":"message","role":"assistant","content":"PONG"}'
fi
`);
    await chmod(executable, 0o755);
    const { env } = await fakeHarness(t, home);
    const clean = { ...env, PATH: bin + delimiter + env.PATH, GEMINI_CLI_HOME: join(home, 'gemini-home') };
    delete clean.GOOGLE_GENAI_USE_VERTEXAI;
    delete clean.GEMINI_API_KEY;
    delete clean.GOOGLE_API_KEY;
    delete clean.DASHSCOPE_API_KEY;
    delete clean.QWEN_API_KEY;
    return { env: clean, key, variant };
}

test('the three API-key forms reject stale and invalid keys and keep accepted keys outside the draft', { skip: process.platform === 'win32' }, async (t) => {
    for (const id of ['gemini', 'qwen-code', 'opencode']) {
        await t.test(id, async (st) => {
            const { home, project, draft } = await pending(st);
            const { env, key, variant } = await fakeApiHarness(st, home, id);
            const session = new OnboardingSession(project, draft, new OnboardingUploads(join(project.root, 'uploads')), env, async () => assert.fail('not confirmed'));
            st.after(() => session.stop());
            await session.answer(answer(session.state(), { kind: 'text', text: '', fileIds: [] }));
            await session.answer(answer(session.state(), { kind: 'choice', choiceIds: [id] }));
            const options = await waitFor(() => session.signInOptions(), { timeoutMs: 6000, intervalMs: 40 });
            assert.equal(options.apiKey.label, variant.setupApiKey.label);
            const hostname = 'engine.example.test';
            const path = '/_ptbk/harness-terminal';
            const owner = { role: 'owner', sessionId: 'first' };
            const page = await harnessTerminalPage(new Request('https://' + hostname + path), owner, session);
            assert.doesNotMatch(await page.text(), /type="password"/);
            const deprecated = await harnessTerminalPage(new Request('https://' + hostname + path, {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'api-key', promptId: options.promptId, value: key }),
            }), owner, session);
            assert.equal(deprecated.status, 400);
            const access = await AccessStore.open(project.runtime.app);
            const engine = new EngineApi({ onboarding: session, projectRoot: project.root, stateDirectory: project.runtime.app,
                engineId: () => draft.engineId, hostname: () => hostname, dashboardUrl: () => null, security: () => undefined, ui: () => ({}) });
            const actor = { ...owner, memberId: 'owner', permissions: ['settings.manage'] };
            const keyPrompt = async () => {
                const state = session.state();
                return await session.answer({ promptId: state.prompt.id, action: 'alternative', alternativeId: 'api-key' });
            };
            let secret = await keyPrompt();
            api.ENGINE_API_ROUTES.getOnboarding.responses[200].schema.parse(secret);
            assert.equal(secret.prompt.kind, 'secret');
            assert.equal(secret.prompt.helpUrl, variant.setupApiKey.url);
            assert.equal(secret.prompt.initial, undefined);
            await session.answer({ promptId: secret.prompt.id, action: 'back' });
            await assert.rejects(session.answer(answer(secret, { kind: 'secret', value: key })), /changed/);
            secret = await keyPrompt();
            const submitKey = (promptId, value, subject = actor) => engine.handle(new Request('https://' + hostname + '/api/v1/onboarding/answer', {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ promptId, action: 'answer', answer: { kind: 'secret', value } }),
            }), subject, access);
            assert.equal((await submitKey(secret.prompt.id, key, { ...actor, role: 'member', permissions: [] })).status, 403);
            assert.equal((await submitKey(randomUUID(), key)).status, 409);
            assert.equal((await submitKey(secret.prompt.id, 'fixture-invalid-key')).status, 200);
            await waitFor(() => session.state().prompt?.kind === 'secret' && session.state().prompt.error, { timeoutMs: 6000, intervalMs: 40 });
            assert(!JSON.stringify(session.state()).includes('fixture-invalid-key'));
            assert.equal(await readPreparedApiHarness(project.root, variant), undefined);
            secret = session.state();
            assert.equal((await submitKey(secret.prompt.id, key)).status, 200);
            await waitFor(() => session.state().prompt?.title === 'Project name', { timeoutMs: 6000, intervalMs: 40 });
            assert(!JSON.stringify(await readOnboarding(project)).includes(key));
            assert(!JSON.stringify(session.view()).includes(key));
            assert.equal((await readPreparedApiHarness(project.root, variant)).credential.value, key);
            assert.equal((await submitKey(secret.prompt.id, key)).status, 409);
        });
    }
});

test('new onboarding key stays private and verification is deferred on a temporary provider outage', { skip: process.platform === 'win32' }, async (t) => {
    const { home, project, draft } = await pending(t);
    const { env, key, variant } = await fakeApiHarness(t, home, 'qwen-code', true);
    const session = new OnboardingSession(project, draft, new OnboardingUploads(join(project.root, 'uploads')), env, async () => assert.fail('not confirmed'));
    t.after(() => session.stop());
    await session.answer(answer(session.state(), { kind: 'text', text: '', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['qwen-code'] }));
    const options = await waitFor(() => session.signInOptions());
    await session.useApiKey(options.promptId, key);
    await waitFor(() => session.state().prompt?.title === 'Project name');
    const saved = await readOnboarding(project);
    assert.deepEqual(saved.harnesses, ['qwen-code']);
    assert.equal(saved.deferredHarnesses['qwen-code'].availability.kind, 'temporary');
    assert(!JSON.stringify(saved).includes(key));
    assert(!JSON.stringify(session.state()).includes(key));
    assert.equal((await readPreparedApiHarness(project.root, variant)).credential.value, key);
});

test('a selected API key survives engine restart and reaches the ignored .env and the matching Router endpoint', { skip: process.platform === 'win32', timeout: 90_000 }, async (t) => {
    const cleanup = [];
    const { home, project } = await pending(t, cleanup);
    const { env, key, variant } = await fakeApiHarness(t, home, 'qwen-code');
    const root = join(home, 'api-project');
    const finalProject = projectAt(root);
    cleanup.push(() => stopService(project, { force: true }), () => stopService(finalProject, { force: true }));
    const run = () => launchDaemon(project, { env, cli: {}, persistent: false, onboarding: true });
    let client = (await run()).lookup.client;
    const view = () => client.request('onboarding-state');
    const send = async (value) => await client.request('onboarding-answer', answer((await view()).onboarding, value));
    await send({ kind: 'text', text: '', fileIds: [] });
    await send({ kind: 'choice', choiceIds: ['qwen-code'] });
    const options = await waitFor(async () => (await view()).nativeLogin, { timeoutMs: 12_000, intervalMs: 40 });
    await client.request('onboarding-api-key', { promptId: options.promptId, value: key });
    await waitFor(async () => (await view()).onboarding.prompt?.title === 'Project name', { timeoutMs: 8000, intervalMs: 40 });
    await client.request('stop');
    await waitFor(async () => (await lookupService(project)).state === 'stopped', { timeoutMs: 12_000 });
    client = (await run()).lookup.client;
    await send({ kind: 'text', text: 'API project', fileIds: [] });
    await send({ kind: 'text', text: 'api-project', fileIds: [] });
    assert.deepEqual((await view()).onboarding.prompt.initial, ['balanced']);
    await send({ kind: 'choice', choiceIds: ['autonomous'] });
    await send({ kind: 'confirm', confirmed: true });
    await waitFor(async () => {
        const saved = await readOnboarding(project);
        if (saved.error) throw new Error(saved.error);
        return saved.step === 'done';
    }, { timeoutMs: 25_000 });
    const config = JSON.parse(await readFile(finalProject.configPath, 'utf8'));
    assert.equal(config.decisionAutonomy.mode, 'AUTONOMOUS');
    assert.deepEqual(config.tools.find(({ variant: tool }) => tool === variant.variant), {
        type: 'HARNESS', variant: 'QWEN_CODE', name: 'qwen-code', isEnabled: true, authentication: 'API_KEY',
        apiKey: '${{ env.PTBK_QWEN_CODE_API_KEY }}', baseUrl: variant.setupApiKey.baseUrl,
    });
    const router = await readFile(join(root, 'agents', '.core', 'router.book'), 'utf8');
    assert(router.includes('model=' + variant.setupApiKey.model));
    assert(router.includes('runtime=' + variant.setupApiKey.baseUrl));
    const pool = new HarnessPool(root, await loadSettings(finalProject, { env }), env);
    await pool.refresh();
    assert.equal((await pool.defaults('qwen-code')).model, variant.setupApiKey.model);
    assert.equal((await git(root, ['check-ignore', '.env'])).trim(), '.env');
    assert(!(await git(root, ['ls-files'])).split('\n').includes('.env'));
    assert((await readFile(join(root, '.env'), 'utf8')).includes('PTBK_QWEN_CODE_API_KEY=' + key));
    assert.equal(await readPreparedApiHarness(project.root, variant), undefined);
});

test('Copilot presents its device code first and opens a private PTY fallback on demand', { skip: process.platform === 'win32' }, async (t) => {
    const { home, project, draft } = await pending(t);
    const bin = join(home, 'copilot-bin');
    const config = join(home, 'copilot-home');
    await mkdir(bin);
    await mkdir(config);
    const executable = join(bin, 'copilot');
    await writeFile(executable, `#!/bin/sh
case "$*" in
  --version) echo '1.0.0';;
  'login --help') echo '--device-code --web-flow';;
  'login --device-code')
    if ! test -t 0; then
        printf 'To authenticate, visit https://github.com/login/device and enter code ABCD-1234\n'
        sleep 30
    else
        printf 'Complete the CLI sign-in\n'
        IFS= read -r answer
        test "$answer" = 'yes' && printf '{"last_logged_in_user":"test"}\n' > "$COPILOT_HOME/config.json"
    fi;;
  -p*) test -f "$COPILOT_HOME/config.json" && echo PONG;;
esac
`);
    await chmod(executable, 0o755);
    const env = { ...process.env, PATH: bin + delimiter + process.env.PATH, COPILOT_HOME: config, COPILOT_GITHUB_TOKEN: '', GITHUB_TOKEN: '', GH_TOKEN: '' };
    const session = new OnboardingSession(project, draft, new OnboardingUploads(join(project.root, 'uploads')), env, async () => assert.fail('not confirmed'));
    t.after(() => session.stop());
    await session.answer(answer(session.state(), { kind: 'text', text: '', fileIds: [] }));
    await session.answer(answer(session.state(), { kind: 'choice', choiceIds: ['github-copilot'] }));
    const prompt = await waitFor(() => session.state().prompt?.kind === 'harness-login' && session.state().prompt, { timeoutMs: 20000, intervalMs: 40 });
    assert.equal(prompt.userCode, 'ABCD-1234');
    assert.equal(prompt.url, 'https://github.com/login/device');
    assert.throws(() => session.useTerminal(randomUUID()), /changed/);
    session.useTerminal(prompt.id);
    const { promptId } = await waitFor(() => session.signInOptions(), { timeoutMs: 20000, intervalMs: 40 });
    const id = randomUUID();
    const send = (action, params = {}) => session.terminal('local', { id, promptId, action, ...params });
    await send('start');
    await waitFor(async () => (await send('read', { offset: 0 })).output.includes('Complete the CLI sign-in'), { timeoutMs: 20000, intervalMs: 40 });
    await send('write', { data: 'yes\r' });
    await waitFor(async () => (await send('read', { offset: 0 })).done, { timeoutMs: 20000, intervalMs: 40 });
    await session.answer(answer(session.state(), { kind: 'confirm', confirmed: true }));
    await waitFor(() => session.state().prompt?.title === 'Project name', { timeoutMs: 20000, intervalMs: 40 });
    assert.doesNotMatch(JSON.stringify(await readOnboarding(project)), /ABCD-1234/);
});

test('browser setup milestone requires the current owner passkey and an authenticated wizard read, including after restart and reset', async (t) => {
    const { project, draft } = await pending(t);
    const uploads = new OnboardingUploads(join(project.root, 'uploads'));
    const newSession = (saved) => new OnboardingSession(project, saved, uploads, {}, async () => assert.fail('not confirmed'));
    let session = newSession(draft);
    const access = await AccessStore.open(project.runtime.app);
    const hostname = 'engine.example.test';
    const credential = (id) => ({ credentialId: id, name: 'Passkey', publicKey: 'AA', counter: 0, transports: [], attachment: null, backedUp: false, rpId: hostname });
    const client = { ip: '127.0.0.1', userAgent: 'test' };
    const registerOwner = async (id) => {
        const { secret } = await access.createSetupSecret();
        const { member, passkey } = await access.completeSetup(secret, credential(id), client);
        return (await access.signIn(member.id, passkey.id, client)).token;
    };
    const gateway = () => {
        const engine = new EngineApi({ onboarding: session, projectRoot: project.root, stateDirectory: project.runtime.app,
            engineId: () => draft.engineId, hostname: () => hostname, dashboardUrl: () => null, security: () => undefined, ui: () => ({}) });
        return new Gateway({ access, api: (request, actor) => engine.handle(request, actor, access), documents: async () => new Response('wizard') });
    };
    const read = (path, token) => gateway().handle(new Request('https://' + hostname + path, { headers: {
        host: hostname, ...(token ? { cookie: SESSION_COOKIE_NAME + '=' + token } : {}), 'user-agent': client.userAgent,
    } }), { hostname, clientIp: client.ip });

    assert.equal(session.ownerSetupProgress(access), 'waiting-for-passkey');
    assert.equal((await read('/api/v1/onboarding')).status, 401);
    const first = await registerOwner('owner-first');
    assert.equal(session.ownerSetupProgress(access), 'waiting-for-browser', 'WebAuthn enrollment alone is not enough');
    assert.equal((await read('/', first)).status, 200);
    assert.equal(session.ownerSetupProgress(access), 'waiting-for-browser', 'an HTML shell alone is not enough');
    assert.equal((await read('/api/v1/onboarding', first)).status, 200);
    assert.equal(session.ownerSetupProgress(access), 'ready');
    const saved = await readOnboarding(project);
    assert.equal(saved.step, 'intent', 'does not submit or skip the About your project prompt');
    assert.equal(saved.promptId, draft.promptId);
    session = newSession(saved);
    assert.equal(session.ownerSetupProgress(access), 'ready', 'persisted receipt survives worker restart');

    await access.resetOwner();
    assert.equal(session.ownerSetupProgress(access), 'waiting-for-passkey');
    const replacement = await registerOwner('owner-replacement');
    assert.equal(session.ownerSetupProgress(access), 'waiting-for-browser', 'the old owner receipt cannot count for the new owner');
    assert.equal((await read('/api/v1/onboarding', first)).status, 401);
    assert.equal(session.ownerSetupProgress(access), 'waiting-for-browser');
    assert.equal((await read('/api/v1/onboarding', replacement)).status, 200);
    assert.equal(session.ownerSetupProgress(access), 'ready');
    assert.notEqual((await readOnboarding(project)).browserSetupOwnerId, saved.browserSetupOwnerId);
});
