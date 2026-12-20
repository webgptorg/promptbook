import assert from 'node:assert/strict';
import test from 'node:test';
import { FairDispatch } from '../dist/tasks/fair-dispatch.js';

const TWO_HOURS = 2 * 60 * 60_000;

test('ordinary dispatch gives old ready work one turn per four priority starts without reserving idle capacity', () => {
    const dispatch = new FairDispatch();
    dispatch.observe(['oldest'], 0);
    dispatch.observe(['oldest', 'second'], 60_000);
    assert.deepEqual(dispatch.aged(['oldest', 'second'], TWO_HOURS - 1), []);

    for (let i = 0; i < 4; i++) {
        assert.equal(dispatch.owesTurn, false);
        dispatch.started(`fresh high priority ${i}`, false);
    }
    assert.equal(dispatch.owesTurn, true);
    assert.deepEqual(dispatch.aged(['fresh', 'second', 'oldest'], TWO_HOURS + 60_000), ['oldest', 'second']);
    // The oldest needs a busy agent: refusing that claim does not spend the turn or block the next eligible one.
    dispatch.started('second', true);
    assert.equal(dispatch.owesTurn, false);
    assert.deepEqual(dispatch.aged(['second', 'oldest'], TWO_HOURS + 61_000), ['oldest']);
});

test('only uninterrupted eligibility ages a task, and a new occurrence starts fresh', () => {
    const dispatch = new FairDispatch();
    dispatch.observe(['recurring'], 0);
    dispatch.observe([], TWO_HOURS - 1);
    dispatch.observe(['recurring'], TWO_HOURS);
    assert.deepEqual(dispatch.aged(['recurring'], TWO_HOURS), []);
    assert.deepEqual(dispatch.aged(['recurring'], 2 * TWO_HOURS), ['recurring']);
    dispatch.started('recurring', true);
    dispatch.observe(['recurring'], 2 * TWO_HOURS + 1);
    assert.deepEqual(dispatch.aged(['recurring'], 2 * TWO_HOURS + 1), []);
});
