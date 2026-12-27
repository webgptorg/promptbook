#!/usr/bin/env node
/**
 * Experimental browser audio compatibility probe; deliberately not used by the engine yet.
 * Usage: node scripts/probe-browser-audio.mjs /path/to/chrome
 * On Linux it creates its own PulseAudio null sink, measures monitor output and removes the sink afterwards.
 * Only synthesized test tones in fresh profiles are captured. No external URLs, user profiles or persistent media.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

/** Keep recordings and subprocess output strictly bounded. */
const MAX_BYTES = 16 * 1024 * 1024;
/** Test tones, separated so a mix of two tabs cannot pass as isolated capture. */
const FREQUENCIES = [440, 880];
/** All measurements use 48 kHz mono signed PCM. */
const RATE = 48000;

/** Run a fixture tool without invoking a shell or allowing unlimited output. */
function command(file, args, input) {
    const result = spawnSync(file, args, { input, maxBuffer: MAX_BYTES, timeout: 20_000 });
    if (result.error || result.status !== 0) {
        throw new Error(`${file} failed: ${result.error?.message ?? result.stderr.toString().slice(-1000)}`);
    }
    return result.stdout;
}

/** A minimal NUL-framed CDP test client over Chrome-owned child pipes. No new network listener. */
class PipeCdp {
    #next = 0;
    #pending = new Map();
    #buffer = Buffer.alloc(0);

    constructor(child) {
        this.child = child;
        child.stdio[4].on('data', (chunk) => {
            this.#buffer = Buffer.concat([this.#buffer, chunk]);
            if (this.#buffer.length > MAX_BYTES) return this.#reject(new Error('CDP reply exceeded probe limit'));
            let end;
            while ((end = this.#buffer.indexOf(0)) >= 0) {
                const message = JSON.parse(this.#buffer.subarray(0, end).toString());
                this.#buffer = this.#buffer.subarray(end + 1);
                const pending = this.#pending.get(message.id);
                if (!pending) continue;
                this.#pending.delete(message.id);
                clearTimeout(pending.timer);
                if (message.error) pending.reject(new Error(message.error.message));
                else pending.resolve(message.result ?? {});
            }
        });
        child.stdio[3].on('error', (error) => this.#reject(error));
        child.stdio[4].on('error', (error) => this.#reject(error));
        child.once('error', (error) => this.#reject(error));
        child.once('exit', (code, signal) => this.#reject(new Error(`Chrome exited (${code ?? signal})`)));
    }

    /** Reject in-flight fixture commands when the browser disappears. */
    #reject(error) {
        for (const { reject, timer } of this.#pending.values()) {
            clearTimeout(timer);
            reject(error);
        }
        this.#pending.clear();
    }

    /** Send exactly one bounded CDP command. */
    send(method, params = {}, sessionId) {
        const id = ++this.#next;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.#pending.delete(id);
                reject(new Error(`CDP timeout: ${method}`));
            }, 15_000);
            this.#pending.set(id, { resolve, reject, timer });
            this.child.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
        });
    }
}

/** Measure signal magnitude at an exact frequency in bounded windows (phase independent). */
export function measureTone(samples, frequency, rate = RATE) {
    let peak = 0;
    const window = Math.floor(rate / 4);
    for (let offset = 0; offset + window * 2 <= samples.length; offset += window * 2) {
        let sin = 0;
        let cos = 0;
        for (let i = 0; i < window; i++) {
            const sample = samples.readInt16LE(offset + i * 2) / 32768;
            const phase = 2 * Math.PI * frequency * i / rate;
            sin += sample * Math.sin(phase);
            cos += sample * Math.cos(phase);
        }
        peak = Math.max(peak, 2 * Math.hypot(sin, cos) / window);
    }
    return peak;
}

/** Decode the captured fixture, without writing the audio or video to the project. */
function decodeAudio(media) {
    return command('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'], media);
}

/** Accumulate a bounded CDP IO stream; an early EOF during recording is not proof of completion. */
async function readMedia(cdp, handle, sessionId) {
    const chunks = [];
    let offset = 0;
    while (offset < MAX_BYTES) {
        const result = await cdp.send('IO.read', { handle, offset, size: 65536 }, sessionId);
        const bytes = Buffer.from(result.data ?? '', result.base64Encoded ? 'base64' : 'utf8');
        chunks.push(bytes);
        offset += bytes.length;
        if (result.eof || bytes.length === 0) return Buffer.concat(chunks);
    }
    throw new Error('CDP recording exceeded probe limit');
}

/** Create a fresh page and enable one test oscillator. */
async function toneTab(cdp, frequency) {
    const { targetId } = await cdp.send('Target.createTarget', { url: `data:text/html,<title>Promptbook Audio ${frequency}</title>` });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const result = await cdp.send('Runtime.evaluate', {
        expression: `(async () => {
            const context = new AudioContext();
            const oscillator = context.createOscillator();
            const gain = context.createGain();
            oscillator.frequency.value = ${frequency};
            gain.gain.value = 0.2;
            oscillator.connect(gain).connect(context.destination);
            await context.resume();
            oscillator.start();
            globalThis.ptbkAudioFixture = { context, oscillator };
            return context.state;
        })()`,
        userGesture: true, awaitPromise: true, returnByValue: true,
    }, sessionId);
    assert.equal(result.result?.value, 'running', 'test oscillator must actually run');
    return sessionId;
}

/** Monitor only a private virtual sink; never record a physical speaker or microphone. */
async function monitorSink(name) {
    const child = spawn('parec', ['--device', `${name}.monitor`, '--raw', '--format=s16le', '--rate=48000', '--channels=1'], {
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    let size = 0;
    let problem;
    child.stdout.on('data', (chunk) => {
        size += chunk.length;
        if (size <= MAX_BYTES) chunks.push(chunk);
    });
    child.stderr.on('data', (chunk) => { problem = chunk.toString().slice(-1000); });
    child.on('error', (error) => { problem = error.message; });
    const closed = new Promise((resolve) => child.once('close', resolve));
    await delay(300);
    return async () => {
        child.kill();
        await closed;
        assert.ok(!problem, `virtual sink capture failed: ${problem}`);
        assert.ok(size > RATE * 2, 'virtual sink returned no measurable samples');
        assert.ok(size <= MAX_BYTES, 'virtual sink recording exceeded limit');
        return Buffer.concat(chunks);
    };
}

/** Install only a disposable, unsigned test extension. The key is public; no private key is retained. */
async function fixtureExtension(profile) {
    const key = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxKW1UYowk/e//fSOoH9sZNkL6GqsdTRso8+pi9HD5vG7RhnGvlcjVjFOQS1s9/F1+bnpKII5pFx825ZtY2W0wznuMyBp77w0NpYcT98DEf5tT4OUUvnjxuBsgOGiI/SaMXlFiEuPEafISTCQ3PFs29sIzEWu9qaVLqHXewMSuWoVSZ8TbMw2erClNwJRoHwqvDboaqifjadY1fL8FTJKHAytVSMop4d47TouFvFPfewAro7GHK+NW3zllfpJTREhaMOlrEy+l8VeT6an7VhA9sKhAyvTSben9ZNk3RFRMVl4bk/G+kf4aZEtyAii0kCO98nBBu7iAdFQp53P/dUSIQIDAQAB';
    const id = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
    const directory = join(profile, 'audio-probe-extension');
    await mkdir(directory);
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Promptbook audio test fixture', version: '1.0', key, permissions: ['tabs', 'tabCapture'] }));
    await writeFile(join(directory, 'capture.html'), '<!doctype html><title>Promptbook audio test fixture</title>');
    return { id, directory };
}

/** Test audio-only chunks while both source tabs are still playing, without connecting to speakers. */
async function probeExtension(cdp, extension) {
    const { targetId } = await cdp.send('Target.createTarget', { url: `chrome-extension://${extension.id}/capture.html` });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await delay(500);
    const captured = await cdp.send('Runtime.evaluate', {
        expression: `(async () => {
            const tabs = await chrome.tabs.query({});
            const results = [];
            const active = [];
            try {
                for (const frequency of ${JSON.stringify(FREQUENCIES)}) {
                    const tab = tabs.find((candidate) => candidate.title === 'Promptbook Audio ' + frequency);
                    if (!tab) throw new Error('Test tab not found: ' + frequency);
                    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
                    const stream = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } }, video: false });
                    const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
                    const chunks = [];
                    recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
                    recorder.start(250);
                    active.push({ stream, recorder, chunks });
                }
                await new Promise((resolve) => setTimeout(resolve, 2000));
                for (const { chunks } of active) {
                    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
                    results.push(btoa(String.fromCharCode(...bytes)));
                }
                return results;
            } finally {
                for (const { stream, recorder } of active) {
                    if (recorder.state !== 'inactive') recorder.stop();
                    for (const track of stream.getTracks()) track.stop();
                }
            }
        })()`,
        userGesture: true, awaitPromise: true, returnByValue: true,
    }, sessionId);
    assert.ok(!captured.exceptionDetails, captured.exceptionDetails?.exception?.description ?? 'extension capture failed');
    assert.equal(captured.result?.value?.length, 2, 'extension must capture both tabs');
    for (let i = 0; i < FREQUENCIES.length; i++) {
        const pcm = decodeAudio(Buffer.from(captured.result.value[i], 'base64'));
        const levels = FREQUENCIES.map((frequency) => measureTone(pcm, frequency));
        console.log(`Extension live tab ${i} levels:`, levels);
        assert.ok(levels[i] > 0.02, 'extension must preserve source audio before stop');
        assert.ok(levels[1 - i] < 0.01, 'extension must not hear the other tab');
    }
}

/** Run one isolated browser, compare its tab captures and (on Linux) the host sink. */
async function probe(executable, mode, sink) {
    const muted = mode !== 'baseline';
    const profile = await mkdtemp(join(tmpdir(), 'ptbk-audio-probe-'));
    if (mode === 'profile-sound-block' || mode === 'extension') {
        const directory = join(profile, 'Default');
        await mkdir(directory);
        await writeFile(join(directory, 'Preferences'), JSON.stringify({ profile: { default_content_setting_values: { sound: 2 } } }));
    }
    const extension = mode === 'extension' ? await fixtureExtension(profile) : undefined;
    const child = spawn(executable, [
        '--headless=new', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', '--autoplay-policy=no-user-gesture-required',
        '--window-size=320,240', `--user-data-dir=${profile}`,
        // Test-only Chrome for Testing flags, never run in a user's existing browser.
        ...(extension ? [`--load-extension=${extension.directory}`, `--allowlisted-extension-id=${extension.id}`] : []),
        // Only for the disposable CI runner, never the engine or a personal profile.
        ...(process.env.PTBK_AUDIO_PROBE_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
        'about:blank',
    ], {
        env: { ...process.env, ...(sink ? { PULSE_SINK: sink } : {}) },
        stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    });
    const closed = new Promise((resolve) => child.once('close', resolve));
    const cdp = new PipeCdp(child);
    let diagnostics = '';
    child.stderr.on('data', (chunk) => { diagnostics = (diagnostics + chunk).slice(-1800); });
    let finishMonitor;
    try {
        const version = await cdp.send('Browser.getVersion');
        console.log(`Testing ${version.product} with mode=${mode}`);
        finishMonitor = sink ? await monitorSink(sink) : undefined;
        const sessions = [];
        for (const frequency of FREQUENCIES) sessions.push(await toneTab(cdp, frequency));
        if (extension) {
            // Measure host silence before, during and after the live capture. A null sink
            // can buffer its first monitor samples for several seconds while idle.
            await delay(2500);
            await probeExtension(cdp, extension);
            await delay(1500);
            if (finishMonitor) {
                const host = await finishMonitor();
                finishMonitor = undefined;
                const levels = FREQUENCIES.map((frequency) => measureTone(host, frequency));
                console.log('Extension host monitor tone magnitudes:', levels);
                assert.ok(Math.max(...levels) < 0.003, 'phantom audio reached host sink');
            }
            return;
        }
        const handles = [];
        for (const session of sessions) {
            handles.push((await cdp.send('Page.startScreenRecording', {
                audio: true, maxWidth: 160, maxHeight: 120, frameRate: 2,
            }, session)).stream);
        }
        await delay(3500);
        // Check whether each recording already provides decodable audio while still running.
        // This is a feasibility measurement, not a declaration that CDP is a low-latency transport.
        const live = [];
        for (let i = 0; i < handles.length; i++) {
            try {
                const pcm = decodeAudio(await readMedia(cdp, handles[i], sessions[i]));
                live.push(FREQUENCIES.map((frequency) => measureTone(pcm, frequency)));
            } catch (error) {
                console.log(`Live read for tab ${i}: ${error.message}`);
                live.push(null);
            }
        }
        if (finishMonitor) {
            const host = await finishMonitor();
            finishMonitor = undefined;
            const levels = FREQUENCIES.map((frequency) => measureTone(host, frequency));
            console.log('Host monitor tone magnitudes:', levels);
            if (muted) assert.ok(Math.max(...levels) < 0.003, 'phantom audio reached host sink');
            else assert.ok(Math.max(...levels) > 0.02, 'baseline must prove the host monitor hears the fixture');
        }
        const captures = [];
        for (let i = 0; i < sessions.length; i++) {
            const ended = await cdp.send('Page.stopScreenRecording', {}, sessions[i]);
            const handle = ended.stream ?? handles[i];
            const media = await readMedia(cdp, handle, sessions[i]);
            await cdp.send('IO.close', { handle }, sessions[i]);
            const pcm = decodeAudio(media);
            const levels = FREQUENCIES.map((frequency) => measureTone(pcm, frequency));
            captures.push(levels);
            console.log(`Tab ${i} recorded levels:`, levels);
            assert.ok(levels[i] > 0.02, `tab ${i} must retain its own audio even when muted`);
            assert.ok(levels[1 - i] < 0.01, `tab ${i} must not contain the other tab's audio`);
        }
        console.log('Finished capture tone magnitudes:', captures);
        console.log('Decodable pre-stop capture magnitudes (null = unavailable):', live);
    } catch (error) {
        console.error(diagnostics);
        throw error;
    } finally {
        if (finishMonitor) await finishMonitor().catch(() => undefined);
        child.kill();
        await closed;
        await rm(profile, { recursive: true, force: true });
    }
}

/** Test audible baseline only with a private Linux null sink, then compare muted capture. */
async function main() {
    const executable = process.argv[2];
    assert.ok(executable, 'Pass the path to a recent Chrome for Testing executable');
    let module;
    try {
        if (process.platform === 'linux') {
            const sink = `ptbk_audio_probe_${process.pid}`;
            module = command('pactl', ['load-module', 'module-null-sink', `sink_name=${sink}`]).toString().trim();
            await probe(executable, 'baseline', sink);
            // Measure the profile sound setting even if the global mute flag drops source audio.
            const results = [];
            for (const mode of ['profile-sound-block', 'extension']) {
                try { await probe(executable, mode, sink); }
                catch (error) { console.error(`${mode}:`, error); results.push(error); }
            }
            if (results.length) throw new AggregateError(results, 'One or more candidate probes failed');
        } else {
            // No system-wide loopback: this proves only that muted Chrome retains isolated tab capture.
            console.log('Physical speaker silence needs separate verification on this OS.');
            await probe(executable, 'profile-sound-block');
        }
    } finally {
        if (module) command('pactl', ['unload-module', module]);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await main();
}
