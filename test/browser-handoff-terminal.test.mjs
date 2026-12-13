import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { KeyParser } from '../dist/ui/keys.js';
import { handoffLine, handoffsForTask, listBrowserHandoffs, liveBrowserHandoff, TerminalBrowserHandoffs, waitingChatTargets } from '../dist/ui/browser-handoffs.js';

const offer = {
    id: 'offer-one',
    taskId: 'taxform',
    task: 'Tax form',
    chat: 'Accounting',
    browser: 'chromium',
    reason: 'Confirm the proposed contact information',
    title: 'Prepared form',
    origin: 'https://forms.example',
    state: 'offered',
};

test('a passive chat refresh is scoped to the chat and does not enumerate browser tabs', async () => {
    const calls = [];
    const result = await listBrowserHandoffs(async (...args) => {
        calls.push(args);
        return { handoffs: [offer], tabs: [] };
    }, { chat: 'Accounting' });
    assert.deepEqual(result.handoffs, [offer]);
    assert.deepEqual(calls, [['tab-handoff-list', { chat: 'Accounting', includeTabs: false }]]);
});

test('the task card matches Book identity, showing safe labels and not prompting for a completed handoff', () => {
    const prepared = { ...offer, title: '\u001b[31mPrepared\u001b[0m\nform', outcome: 'not shown', state: 'returned' };
    assert.deepEqual(handoffsForTask([prepared, { ...offer, task: 'Other task', taskId: 'othertask' }], '{Tax form}'), [prepared]);
    assert.match(handoffLine(prepared), /Returned to the agent · Prepared form · https:\/\/forms\.example/);
    assert.doesNotMatch(handoffLine(prepared), /\u001b|\n/);
    assert.equal(liveBrowserHandoff(prepared), false);
});

test('the standalone chooser targets the exact selected active tab, attempts a local viewer and detaches on cleanup', async (t) => {
    const a = { task: 'Tax form', taskId: 'taxform', browser: 'chromium', tabId: 'opaque-a', title: 'Prepared form' };
    const b = { ...a, tabId: 'opaque-b', title: 'Other form' };
    const calls = [];
    const viewerUrls = [];
    const presenter = new TerminalBrowserHandoffs(async (method, params, signal) => {
        calls.push([method, params]);
        if (method === 'tab-handoff-list') return { handoffs: [], tabs: [a, b] };
        if (method === 'tab-handoff-take') return {
            handoff: { ...offer, state: 'controlled' },
            control: { id: 'control-one', browser: a.browser, state: 'controlled' },
            grant: 'test-grant',
        };
        if (method === 'tab-control-poll') {
            await delay(50, undefined, { signal });
            return { version: 1, view: { id: 'control-one', state: 'controlled', browser: a.browser } };
        }
        if (method === 'tab-control-detach') return {};
        throw new Error(`Unexpected call ${method}`);
    }, () => {}, async (url) => {
        viewerUrls.push(url);
        return false;
    });
    t.after(() => presenter.close());
    const terminal = { prompts: async (prompt) => {
        assert.match(prompt.choices[1].description, /Other form/);
        return { action: 'submit', value: 1 };
    } };
    const notice = await presenter.choose(terminal, { task: '{Tax form}' }, (run) => run());
    assert.match(notice, /viewer link shown here/);
    assert.deepEqual(calls.filter(([method]) => method.startsWith('tab-handoff-')), [
        ['tab-handoff-list', { task: 'Tax form', includeTabs: true }],
        ['tab-handoff-take', { taskId: 'taxform', browser: 'chromium', tabId: 'opaque-b' }],
    ]);
    assert.equal(viewerUrls.length, 1);
    assert.equal(new URL(viewerUrls[0]).hostname, '127.0.0.1');
    assert.equal(presenter.waitingLink(offer.id), viewerUrls[0]);
    await presenter.close();
    assert.ok(calls.some(([method]) => method === 'tab-control-detach'));
    assert.equal(calls.some(([method]) => method === 'tab-handoff-return'), false);
});

test('cancelling the handoff chooser never changes ownership', async () => {
    const calls = [];
    const presenter = new TerminalBrowserHandoffs(async (method) => {
        calls.push(method);
        return { handoffs: [offer], tabs: [] };
    }, () => {});
    await presenter.choose({ prompts: async () => ({ action: 'cancel' }) }, { chat: 'Accounting' }, (run) => run());
    assert.deepEqual(calls, ['tab-handoff-list']);
    await presenter.close();
});

test('selecting a handoff card returns only that occurrence, even when the chat has multiple waiting tasks', async () => {
    const calls = [];
    const different = { ...offer, id: 'other-offer', title: 'Unrelated tab', state: 'controlled' };
    const presenter = new TerminalBrowserHandoffs(async (method, params) => {
        calls.push([method, params]);
        if (method === 'tab-handoff-list') return { handoffs: [different, { ...offer, state: 'detached' }], tabs: [] };
        return { handoff: { ...offer, state: 'returned' } };
    }, () => {});
    const terminal = { prompts: async (prompt) => {
        assert.doesNotMatch(JSON.stringify(prompt.choices), /Unrelated tab/);
        assert.equal(prompt.choices[1].label, 'Return control to the agent');
        return { action: 'submit', value: 1 };
    } };
    assert.equal(await presenter.choose(terminal, { chat: 'Accounting' }, (run) => run(), offer.id), 'Returned to the agent');
    assert.deepEqual(calls, [
        ['tab-handoff-list', { chat: 'Accounting', includeTabs: false }],
        ['tab-handoff-return', { id: offer.id }],
    ]);
    await presenter.close();
});

test('the browser chooser shortcut decodes as a key rather than chat text', () => {
    assert.deepEqual(new KeyParser().parse('\x02'), [{ type: 'key', name: 'b', ctrl: true }]);
});

test('a browser invitation is reachable from waiting chats without inventing a question or duplicating a chat', () => {
    const browser = { ...offer, requested: true, waiting: true };
    const snapshot = {
        chats: { waiting: [{ name: 'Existing question' }, { name: 'Accounting' }] },
        browserHandoffs: [
            browser,
            { ...browser, chat: 'Another live chat' },
            { ...browser, chat: 'Already done', state: 'returned' },
            { ...browser, chat: 'Monitoring only', requested: false },
        ],
    };
    assert.deepEqual(waitingChatTargets(snapshot), ['Existing question', 'Accounting', 'Another live chat']);
});
