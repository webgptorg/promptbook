import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoveryNextAt, discoveryOutcome, discoverySchedule, goalDiscoveryPolicy } from '../dist/engine/goal-discovery.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const at = Date.parse('2026-11-05T10:00:00Z');

test('goal discovery preserves custom initial waits within the approved daily bounds', () => {
    for (const [configured, initial] of [[0, MINUTE], [2 * 60 * MINUTE, 2 * 60 * MINUTE], [7 * DAY, DAY]]) {
        const policy = goalDiscoveryPolicy(configured);
        let entry = discoveryOutcome(undefined, 'no-work', 'same', policy, at);
        assert.equal(Date.parse(entry.cooldownUntil) - at, initial);
        for (let round = 2; round < 20; round++) entry = discoveryOutcome(entry, 'no-work', 'same', policy, Date.parse(entry.cooldownUntil));
        assert.equal(Date.parse(entry.cooldownUntil) - Date.parse(entry.lastAt), DAY);
    }
});

test('goal discovery keeps one overdue opportunity and reconciles a backward clock only once', () => {
    const policy = goalDiscoveryPolicy(MINUTE);
    const first = discoveryOutcome(undefined, 'no-work', 'same', policy, at);
    const second = discoveryOutcome(first, 'no-work', 'same', policy, at + MINUTE);
    const overdue = discoverySchedule(second, 'same', policy, at + 7 * DAY);
    assert.equal(overdue, second.schedule, 'the persisted overdue schedule is already due');
    const continued = discoveryOutcome(second, 'no-work', 'same', policy, at + 7 * DAY);
    assert.equal(continued.schedule.rounds, 3);
    assert.equal(Date.parse(continued.cooldownUntil) - Date.parse(continued.lastAt), 4 * MINUTE);

    const now = at - DAY;
    const restored = discoverySchedule(second, 'same', policy, now);
    assert.equal(Date.parse(restored.nextAt), now + 2 * MINUTE);
    const saved = { ...second, schedule: restored, cooldownUntil: restored.nextAt };
    assert.equal(discoverySchedule(saved, 'same', policy, now + 1_000), restored);
    assert.equal(discoveryNextAt(restored, 'changed'), now + MINUTE, 'new evidence still observes a minute of spacing');
});
