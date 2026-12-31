import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendChatModel, parseChatBook } from '../dist/chats/chat-book.js';
import { Agenda } from '../dist/engine/agenda.js';
import { ProjectHarnessTools } from '../dist/app/ai-tools.js';

const codex = { rows: [{ harness: 'OPENAI_CODEX', model: 'gpt-5', runtime: 'official' }], explicit: true };
const claude = { rows: [{ harness: 'CLAUDE_CODE', model: 'sonnet', runtime: 'official' }], explicit: true };
const prefix = 'CHAT Example\nCHAT MEMBER @User\nCHAT MEMBER @Chatter\n';

test('chat recognizes a recorded model as a preference but preserves the previous explicit constraint', () => {
    const unpinned = appendChatModel(prefix, codex);
    assert.deepEqual(parseChatBook(unpinned).modelRequirement, { rows: [{}], explicit: false });
    const constrained = appendChatModel(prefix + 'MODEL runtime=official\n', codex);
    const parsed = parseChatBook(appendChatModel(constrained, claude));
    assert.deepEqual(parsed.modelRequirement, { rows: [{ runtime: 'official' }], explicit: true });
    const edited = unpinned.replace('MODEL harness=OPENAI_CODEX model=gpt-5', 'MODEL harness=OPENAI_CODEX model=gpt-5-mini');
    assert.equal(parseChatBook(edited).modelRequirement, undefined, 'an edited selection is no longer an automatic preference');
    assert.equal(parseChatBook(prefix + 'MODEL harness=OPENAI_CODEX model=gpt-5\n').modelRequirement, undefined, 'legacy/explicit MODEL is never silently relaxed');
});

test('chat schedules the provider deadline, not sign-in or the generic short retry', async () => {
    const recheckAt = new Date(Date.now() + 3 * 3600000).toISOString();
    let schedule;
    const fake = {
        stopRequested: false, ownedWork: new AbortController(), options: { env: {} }, timeZone: 'UTC',
        chats: { find: async () => ({ chat: parseChatBook(prefix + 'CHAT MESSAGE @User 2026-12-19T03:05:00Z\nHello\n') }) },
        chatRechecks: new Map(), toolConditions: () => 'unchanged',
        aiToolNeedingSignIn: () => assert.fail('quota must not ask for sign-in'),
        armChatRecheck: (_name, value) => { schedule = value; }, saveChatRechecks: async () => {}, log: () => {},
    };
    await Agenda.prototype.chatReplyFailed.call(fake, 'Example', 'Provider quota', undefined, { kind: 'quota', recheckAt, toolName: 'Codex' });
    assert.equal(schedule.nextAt, recheckAt);
    assert.equal(schedule.aiToolId, undefined);
    assert.deepEqual(schedule.availability, { kind: 'quota', recheckAt, toolName: 'Codex' });
});

test('configured unavailable tool does not launch a paid initial check or ask to sign in', async t => {
    const recheckAt = new Date(Date.now() + 3600000).toISOString();
    const tool = { name: 'codex', variant: 'OPENAI_CODEX', isEnabled: true, authentication: 'NATIVE' };
    const plugin = { id: 'openai-codex', displayName: 'OpenAI Codex', accountHomeVariable: 'CODEX_HOME' };
    const inspection = { installed: true, authentication: 'account', authenticated: true, usable: false, summary: 'Limit', availability: { kind: 'quota', recheckAt } };
    const tools = new ProjectHarnessTools({ targets: async () => [{ tool, plugin, inspection, configured: true, context: { projectRoot: '.', env: {}, tool } }], verify: async () => assert.fail('cooldown must be honored') });
    t.after(() => tools.stop());
    const view = (await tools.list()).data.items[0];
    assert.equal(view.status, 'error');
    assert.equal(view.problem.code, 'quota-exceeded');
    assert.equal(view.availability.recheckAt, recheckAt);
    assert.equal(view.checking, false);
});

test('an unstartable tool takes precedence over stale provider availability and is never checked or offered sign-in', async t => {
    const recheckAt = new Date(Date.now() + 3600000).toISOString();
    const tool = { name: 'codex', variant: 'OPENAI_CODEX', isEnabled: true, authentication: 'NATIVE' };
    const plugin = { id: 'openai-codex', displayName: 'OpenAI Codex', accountHomeVariable: 'CODEX_HOME' };
    const inspection = { installed: true, authentication: 'account', authenticated: true, usable: false, summary: 'Limit', availability: { kind: 'quota', recheckAt } };
    let attemptedChecks = 0;
    const tools = new ProjectHarnessTools({ targets: async () => [{ tool, plugin, inspection, configured: true, context: { projectRoot: '.', env: {}, tool } }], verify: async () => { attemptedChecks++; throw new Error('check unexpectedly invoked'); } });
    t.after(() => tools.stop());
    assert.equal((await tools.list()).data.items[0].availability.kind, 'quota');
    inspection.problem = 'unstartable';
    inspection.summary = 'The installed Windows executable could not be launched.';
    for (const view of [(await tools.list()).data.items[0], (await tools.get('codex')).data, (await tools.check('codex')).data]) {
        assert.equal(view.status, 'error');
        assert.equal(view.problem.code, 'check-failed');
        assert.match(view.problem.message, /could not be launched/);
        assert.equal(view.availability, undefined);
        assert.deepEqual(view.signInMethods, []);
        assert.equal(view.checking, false);
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attemptedChecks, 0);
});
