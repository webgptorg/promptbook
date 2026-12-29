import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measureTone } from '../scripts/probe-browser-audio.mjs';

/** A local synthetic signal, no browser or audio device required. */
function fixture(frequencies, rate = 48000, seconds = 1) {
    const pcm = Buffer.alloc(rate * seconds * 2);
    for (let i = 0; i < pcm.length / 2; i++) {
        const sample = frequencies.reduce((sum, frequency) => sum + 0.1 * Math.sin(2 * Math.PI * frequency * i / rate), 0);
        pcm.writeInt16LE(Math.round(sample * 32767), i * 2);
    }
    return pcm;
}

test('audio probe detects silence, an isolated tone, and a cross-tab mix', () => {
    assert.equal(measureTone(fixture([]), 440), 0);
    const isolated = fixture([440]);
    assert.ok(measureTone(isolated, 440) > 0.09);
    assert.ok(measureTone(isolated, 880) < 0.001);
    const mixed = fixture([440, 880]);
    assert.ok(measureTone(mixed, 440) > 0.09);
    assert.ok(measureTone(mixed, 880) > 0.09);
});

test('audio probe catches a short burst after silence instead of averaging it away', () => {
    const burst = Buffer.concat([fixture([], 48000, 2), fixture([880]), fixture([], 48000, 2)]);
    assert.ok(measureTone(burst, 880) > 0.09);
});
