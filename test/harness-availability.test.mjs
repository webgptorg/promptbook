import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { availabilityFromFailure, clearHarnessAvailability, harnessAvailabilityIdentity, readHarnessAvailability, recordHarnessAvailability } from '../dist/harness/availability.js';
import { HarnessPool } from '../dist/engine/harnesses.js';
import { resolveRoute, routeRouter } from '../dist/engine/routing.js';
import { applyAssignment } from '../dist/engine/generated.js';
import { AgentCatalog, resolveEffectiveAgent } from '../dist/project/agents.js';
import { resolveSettings } from '../dist/project/config.js';
import { routerBook } from '../dist/project/defaults.js';
import { evaluateTask } from '../dist/tasks/eligibility.js';
import { originalRoutingModel, readTaskBook } from '../dist/tasks/book-task.js';
import { fakeHarness, initRepository, temporaryDirectory } from './helpers.mjs';

const codex = { type: 'HARNESS', variant: 'OPENAI_CODEX', name: 'codex-api', isEnabled: true, authentication: 'API_KEY', apiKey: '${{ env.COMPANY_KEY }}' };
const claude = { type: 'HARNESS', variant: 'CLAUDE_CODE', name: 'claude-native', isEnabled: true, authentication: 'NATIVE' };
const chosen = { harness: 'OPENAI_CODEX', model: 'gpt-5.4', thinking: 'medium', runtime: 'official' };
const chosenRow = 'harness=OPENAI_CODEX model=gpt-5.4 thinking=medium runtime=official';
const quota = { kind: 'quota', recheckAt: '2026-12-19T13:00:00.000Z' };

// A billing refusal is actionable but not a broken executable/credential; ordinary usage windows are not billing alerts.
test('provider availability classifies only explicit quota, billing and transient evidence', () => {
    const now = Date.UTC(2026, 11, 19, 10);
    assert.deepEqual(availabilityFromFailure("You've hit your usage limit. Purchase more credits or try again in 3 hours.", now), quota);
    assert.deepEqual(availabilityFromFailure('HTTP 429: insufficient_quota', now), { kind: 'budget' });
    assert.deepEqual(availabilityFromFailure('HTTP status: 503 Service Unavailable', now), { kind: 'temporary' });
    assert.equal(availabilityFromFailure('Authentication required. HTTP 401. Quota check failed.', now), undefined);
    assert.equal(availabilityFromFailure('Command exited 1. Could not parse JSON.', now), undefined);
});

test('host cooldown is account-scoped, persisted without credentials, and unknown resets back off', async (t) => {
    const root = await temporaryDirectory(t);
    const now = Date.UTC(2026, 11, 19, 10);
    const context = { projectRoot: root, tool: codex, env: { PTBK_HOME: join(root, 'host'), CODEX_API_KEY: 'fixture-secret' } };
    const sameAccount = { ...context, projectRoot: join(root, 'second-project'), tool: { ...codex, name: 'second-name' } };
    const rotated = { ...context, env: { ...context.env, CODEX_API_KEY: 'new-fixture-secret' } };
    assert.equal(recordHarnessAvailability(context, { kind: 'temporary' }, now), 60_000);
    const identity = harnessAvailabilityIdentity(context);
    assert.match(identity, /^[a-f0-9]{64}$/);
    assert.equal(harnessAvailabilityIdentity(sameAccount), identity, 'same account identity survives a different project and tool name');
    assert.notEqual(harnessAvailabilityIdentity(rotated), identity, 'replacement account cannot resume checkpointed provider context');
    assert.deepEqual(readHarnessAvailability(sameAccount, now), { kind: 'temporary', recheckAt: new Date(now + 60_000).toISOString(), toolName: 'second-name' });
    assert.equal(readHarnessAvailability(rotated, now), undefined);
    assert.equal(recordHarnessAvailability(context, { kind: 'temporary' }, now + 30_000), 30_000, 'concurrent failures do not extend a current estimate');
    assert.equal(readHarnessAvailability(context, now + 60_000), undefined);
    assert.equal(recordHarnessAvailability(context, { kind: 'temporary' }, now + 60_000), 120_000);
    assert.equal(recordHarnessAvailability(context, quota, now + 120_000), 3 * 3_600_000 - 120_000, 'a reported reset supersedes an estimate');
    const directory = join(context.env.PTBK_HOME, 'harness-availability');
    for (const file of (await readdir(directory)).filter(file => file.endsWith('.json'))) {
        assert.doesNotMatch(await readFile(join(directory, file), 'utf8'), /fixture-secret|second-name|codex-api/);
    }
    clearHarnessAvailability(rotated);
    assert.equal(readHarnessAvailability(context, now)?.kind, 'quota', 'verification of another credential cannot clear quota');
    clearHarnessAvailability(sameAccount);
    assert.equal(readHarnessAvailability(context, now), undefined);
    assert.equal(harnessAvailabilityIdentity(context), identity, 'manual verification clears cooldown, not the original session account identity');
});

test('pool uses a distinct usable account immediately, restores cooldown after restart, and manual verification clears it', async (t) => {
    const root = await temporaryDirectory(t);
    const { env: base } = await fakeHarness(t, root);
    const env = { ...base, COMPANY_KEY: 'first-account', FALLBACK_KEY: 'second-account' };
    const fallback = { ...codex, name: 'codex-fallback', apiKey: '${{ env.FALLBACK_KEY }}' };
    const settings = resolveSettings({ file: { tools: [codex, fallback] } });
    const pool = new HarnessPool(root, settings, env);
    await pool.refresh();
    assert.equal(pool.select('openai-codex')?.name, codex.name);
    const context = pool.context(codex.name);
    pool.markAvailability(codex.name, { diagnostic: 'HTTP 429', availability: { kind: 'quota' } }, context);
    assert.equal(pool.inspectionOf(codex.name)?.availability?.kind, 'quota');
    assert.equal(pool.select('openai-codex')?.name, fallback.name);
    const restarted = new HarnessPool(root, settings, env);
    await restarted.refresh();
    assert.equal(restarted.inspectionOf(codex.name)?.availability?.kind, 'quota');
    assert.equal(restarted.select('openai-codex')?.name, fallback.name);
    restarted.authenticated(restarted.context(codex.name));
    await restarted.refresh();
    assert.equal(restarted.select('openai-codex')?.name, codex.name);
    await pool.refresh();
    assert.equal(pool.select('openai-codex')?.name, codex.name, 'other engine observes verified recovery');
});

test('generated Router and queued assignments fall back across compatible variants, explicit MODEL remains binding', async (t) => {
    const root = await temporaryDirectory(t);
    await initRepository(root);
    await mkdir(join(root, 'agents', '.core'), { recursive: true });
    await mkdir(join(root, 'tasks'), { recursive: true });
    await writeFile(join(root, 'agents', '.core', 'adam.book'), 'AGENT Adam\nFROM Void\n');
    await writeFile(join(root, 'agents', '.core', 'router.book'), routerBook(chosenRow, true));
    await writeFile(join(root, 'agents', 'developer.book'), 'AGENT Developer\nRULE Do the work.\n');
    const toolById = new Map([['openai-codex', codex], ['claude-code', claude]]);
    const models = new Map([[codex.name, 'gpt-5.4'], [claude.name, 'claude-sonnet-4-6']]);
    const availability = new Map([[codex.name, quota]]);
    const inspection = name => ({ usable: !availability.has(name), summary: availability.has(name) ? 'Waiting for quota' : 'Ready.', availability: availability.get(name) });
    const pool = {
        enabled: () => [...toolById.keys()],
        instancesFor: id => toolById.has(id) ? [toolById.get(id)] : [],
        instance: name => [...toolById.values()].find(tool => tool.name === name),
        inspectionOf: inspection,
        select: id => { const tool = toolById.get(id); return tool && inspection(tool.name).usable ? tool : undefined; },
        defaults: async name => ({ model: models.get(name), thinkingLevel: 'medium' }),
        models: async name => [models.get(name)],
        rejectsModel: async () => false,
        baseUrl: () => undefined,
        localRoute: () => undefined,
    };
    const context = { catalog: await AgentCatalog.load(root), pool, settings: resolveSettings({ file: {} }) };
    const router = await resolveEffectiveAgent(context.catalog, '@Router');
    assert.equal((await routeRouter(router, context)).selection?.tool, claude.name);
    const path = join(root, 'tasks', 'work.book');
    const read = async () => readTaskBook({ source: await readFile(path, 'utf8'), path, relativePath: 'tasks/work.book', order: 0, timeZone: 'UTC' });
    await writeFile(path, 'TASK Work\nTASK AGENT @Developer\nTASK PRIORITY 2\n');
    await applyAssignment(await read(), { kind: 'route', model: chosen, notes: [] });
    const assigned = await read();
    const waiting = await evaluateTask(assigned, [assigned], { activeKeys: new Set([assigned.key]), availabilityWaits: new Map([[assigned.key, { until: Date.parse(quota.recheckAt), reason: 'Quota cooldown' }]]), now: Date.parse(quota.recheckAt) - 60_000 });
    assert.deepEqual(waiting, { kind: 'waiting-until', until: Date.parse(quota.recheckAt), reason: 'Quota cooldown' }, 'checkpointed work waits instead of competing for a new claim');
    assert.deepEqual(originalRoutingModel(assigned), { rows: [{}], explicit: false });
    assert.equal((await resolveRoute(assigned, context)).selection?.tool, claude.name);
    assert.equal((await resolveRoute(assigned, context, { allowPreferenceFallback: false })).availability?.kind, 'quota');
    availability.set(claude.name, { kind: 'temporary', recheckAt: '2026-12-19T12:00:00.000Z' });
    const allUnavailable = await routeRouter(router, context);
    assert.equal(allUnavailable.kind, 'blocked');
    assert.equal(allUnavailable.availability.kind, 'temporary');
    availability.delete(claude.name);

    await writeFile(path, `TASK Work\nTASK AGENT @Developer\nTASK PRIORITY 2\nMODEL ${chosenRow}\n`);
    assert.equal((await resolveRoute(await read(), context)).availability?.kind, 'quota', "a user's explicit MODEL is not rewritten");
    await writeFile(path, 'TASK Work\nTASK AGENT @Developer\nTASK PRIORITY 2\nMODEL harness=OPENAI_CODEX\n');
    await applyAssignment(await read(), { kind: 'route', model: chosen, notes: [] });
    assert.equal((await resolveRoute(await read(), context)).availability?.kind, 'quota', 'assignment provenance preserves a partial explicit requirement');
    await writeFile(join(root, 'agents', '.core', 'router.book'), routerBook(chosenRow));
    const pinnedContext = { ...context, catalog: await AgentCatalog.load(root) };
    assert.equal((await routeRouter(await resolveEffectiveAgent(pinnedContext.catalog, '@Router'), pinnedContext)).availability?.kind, 'quota');
});

// The fake CLI runs real provider turns; stub only the local IPC transport to make the test portable to sandboxes.
test('read-only consultation retries an early capacity refusal within its logical call budget, not after output', async (t) => {
    const { teamTools } = await import('../dist/engine/team.js');
    const { ToolBridge } = await import('../dist/engine/bridge.js');
    const { projectAt } = await import('../dist/project/workspace.js');
    t.mock.method(ToolBridge, 'start', async () => ({ launch: () => ({ command: process.execPath, args: [], env: {} }), close: async () => {} }));
    const root = await temporaryDirectory(t);
    const { env: base, log } = await fakeHarness(t, root);
    const script = join(root, 'fake bin', 'codex.mjs');
    const fake = await readFile(script, 'utf8');
    await writeFile(script, fake.replace("if (prompt.startsWith('# Consultation')) {", `if (prompt.startsWith('# Consultation')) {
        if (process.env.CODEX_API_KEY === 'first-account') {
            if (prompt.includes('PARTIAL_CONSULT')) message('Consultation has already generated substantive output.');
            print({ type: 'turn.failed', error: { message: 'HTTP 429: usage limit reached' } });
            process.exit(1);
        }`));
    await initRepository(root);
    await mkdir(join(root, 'agents', '.core'), { recursive: true });
    await writeFile(join(root, 'agents', '.core', 'adam.book'), 'AGENT Adam\nFROM Void\n');
    await writeFile(join(root, 'agents', 'advisor.book'), 'AGENT Advisor\nRULE Answer.\n');
    const fallback = { ...codex, name: 'codex-fallback', apiKey: '${{ env.FALLBACK_KEY }}' };
    const settings = resolveSettings({ file: { tools: [codex, fallback], team: { maxCalls: 1 } } });
    const pool = new HarnessPool(root, settings, { ...base, COMPANY_KEY: 'first-account', FALLBACK_KEY: 'second-account' });
    await pool.refresh();
    const context = {
        project: projectAt(root), catalog: await AgentCatalog.load(root), pool, settings,
        task: { ref: 'task', title: 'Task' }, agentName: 'Developer', harness: 'openai-codex', depth: 0,
        budget: { calls: 0 }, questionsAllowed: false, signal: new AbortController().signal,
        onUserChat: () => {}, onActivity: () => {},
    };
    const consult = teamTools(context).find(tool => tool.name === 'consult');
    const reply = await consult.handler({ agent: '@Advisor', question: 'What should we do?' });
    assert.match(reply.text, /Fixture advice/);
    assert.equal(reply.isError, undefined);
    assert.equal(context.budget.calls, 1, 'one consultation question, even with an alternate connection');
    const turns = () => readFile(log, 'utf8').then(text => text.trim().split('\n').map(line => JSON.parse(line)));
    assert.deepEqual((await turns()).map(turn => turn.apiKey), ['first-account', 'second-account']);
    pool.authenticated(pool.context(codex.name));
    await pool.refresh();
    context.budget.calls = 0;
    const partial = await consult.handler({ agent: '@Advisor', question: 'PARTIAL_CONSULT' });
    assert.equal(partial.isError, true);
    assert.deepEqual((await turns()).map(turn => turn.apiKey), ['first-account', 'second-account', 'first-account'], 'no replay after provider issued substantive output');
});
