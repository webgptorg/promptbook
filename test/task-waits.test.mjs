import assert from 'node:assert/strict';
import { test } from 'node:test';
import { domainAttention } from '../dist/engine/attention.js';
import { snapshotEffects } from '../dist/engine/effects.js';
import { tasksByWalletRequest, taskWaits } from '../dist/engine/task-waits.js';

test('task checkpoints name the owning action, not the current reply cursor or task label', () => {
    const project = taskWaits([
        { phase: 'awaiting-user', taskKey: 'one', taskTitle: 'Same label', waitingWallet: 'w1' },
        { phase: 'awaiting-user', taskKey: 'two', taskTitle: 'Same label', waitingWallet: 'w2' },
        { phase: 'awaiting-user', taskKey: 'ask', waitingChat: 'Approve changes', waitingChatMessage: 2, awaitedMessages: 7 },
        { phase: 'awaiting-user', taskKey: 'legacy', waitingChat: 'Approve changes', awaitedMessages: 2 },
        { phase: 'awaiting-user', taskKey: 'ambiguous', waitingChat: 'Approve changes', awaitedMessages: 7 },
    ], new Set(['approvechanges#2']));
    assert.deepEqual(project.get('one'), { kind: 'wallet', requestId: 'w1' });
    assert.deepEqual(project.get('two'), { kind: 'wallet', requestId: 'w2' });
    assert.deepEqual(project.get('ask'), { kind: 'chat-question', chatId: 'Approve changes', questionId: 'approvechanges#2', message: 2 });
    assert.deepEqual(project.get('legacy'), project.get('ask'));
    assert.equal(project.has('ambiguous'), false);
});

test('one action owns Console attention even when two tasks wait for it', () => {
    const waitingFor = { kind: 'wallet', requestId: 'w1' };
    const linked = [
        { ref: '{First}', title: 'First task', readiness: 'awaiting-user', waitingFor, agent: '@Ada' },
        { ref: '{Second}', title: 'Second task', readiness: 'awaiting-user', waitingFor, agent: '@Iris' },
    ];
    const request = { id: 'w1', problem: 'missing', origin: 'https://site.test' };
    const snapshot = {
        wallet: { state: 'ready', pending: [request] }, blockers: [],
        chats: { pings: [], waiting: [] }, queue: linked,
    };
    assert.deepEqual(tasksByWalletRequest(snapshot.queue).get('w1'), linked);
    assert.deepEqual(Object.keys(domainAttention(snapshot)), ['wallet']);
    snapshot.wallet.pending = [{ ...request, seenAt: '2026-01-01T00:00:00Z' }];
    assert.deepEqual(domainAttention(snapshot), {});

    snapshot.queue = [...linked, { ref: '{Independent}', title: 'Independent', readiness: 'awaiting-user', agent: '@Max' }];
    snapshot.chats.pings = [{ id: 'q1', sender: 'Ada', chat: 'Approvals' }];
    snapshot.attention = domainAttention(snapshot);
    assert.deepEqual(snapshot.attention.tasks.owners, ['Max']);
    assert.deepEqual(snapshotEffects(snapshot).map(({ domain }) => domain), ['chats', 'tasks']);
});
