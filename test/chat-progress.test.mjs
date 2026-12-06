import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replyProgressBody, replyProgressLine } from '../dist/ui/reply-progress.js';

/** An already recorded tool event from the engine's chat progress. */
function toolStep(tool, text) {
    return { kind: 'tool', tool, text, level: 'info' };
}

test('describes known tools while keeping their exact IDs and omitting arguments', () => {
    assert.equal(replyProgressLine(toolStep('mcp__ptbk__create_task', 'Publish to Facebook')), 'Creating a task · mcp__ptbk__create_task');
    assert.equal(replyProgressLine(toolStep('web_search', 'ponožky')), 'Searching the web · web_search');
    assert.equal(replyProgressLine(toolStep('WebSearch', 'ponožky')), 'Searching the web · WebSearch');
});

test('unknown tools get a neutral label and cannot add terminal control sequences', () => {
    assert.equal(
        replyProgressLine(toolStep('\x1b[31mmcp__example__lookup\x1b[0m\x07', 'private input')),
        'Working on the next step · mcp__example__lookup',
    );
});

test('saved progress keeps partial output and notes without repeating the old tool argument', () => {
    const saved = '- web_search ponožky\n\nPartial reply.\n\n(unfinished reply: interrupted)';
    assert.equal(
        replyProgressBody(saved, [toolStep('web_search', 'ponožky')]),
        'Searching the web · web_search\n\nPartial reply.\n\n(unfinished reply: interrupted)',
    );
    assert.equal(replyProgressBody(saved, undefined), saved);
});
