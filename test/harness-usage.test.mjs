import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexUsage, claudeUsage, copilotUsage, HarnessUsageService } from '../dist/harness/usage.js';
import { HARNESS_USAGE_ROUTE } from '../dist/vendor/harness-usage.js';

test('Codex reports all buckets, decimal spend, credit balance and reset credits without duplicating legacy bucket', () => {
    const current = codexUsage({
        rateLimits: { primary: { usedPercent: 99 } },
        rateLimitsByLimitId: {
            codex: { planType: 'pro', primary: { usedPercent: 17, windowDurationMins: 300, resetsAt: 1800000000 },
                secondary: { usedPercent: 82, windowDurationMins: 10080 }, credits: { balance: '12.5', hasCredits: true },
                individualLimit: { used: '2.5', limit: '10', unit: 'usd', remainingPercent: 75, resetsAt: 1800010000 } },
            future_model: { limitName: 'Future model', primary: { usedPercent: 0, windowDurationMins: 1440 } },
        },
        rateLimitResetCredits: { availableCount: 2 },
    });
    assert.equal(current.plan, 'pro');
    assert.equal(current.meters.length, 6);
    assert.deepEqual(current.meters.filter(m => m.kind === 'quota').map(m => [m.label, m.usedPercent]), [['5-hour limit', 17], ['Weekly limit', 82], ['Daily limit', 0]]);
    assert.equal(current.meters.find(m => m.kind === 'budget').usedPercent, 25);
    assert.equal(current.meters.find(m => m.label === 'Credits').remaining, 12.5);
    assert.equal(current.meters.find(m => m.label === 'Limit reset credits').remaining, 2);
    assert.equal(current.meters[1].resetsAt, null);
    assert.equal(codexUsage({ rateLimits: { primary: { usedPercent: 6 } } }).meters.length, 1);
    const unlimited = codexUsage({ rateLimits: { individualLimit: { used: '1', limit: 'unlimited', remainingPercent: 100 } } }).meters[0];
    assert.equal(unlimited.unlimited, true);
    assert.equal(unlimited.usedPercent, null);
});

test('Claude structured reports keep arbitrary kinds, scope, missing reset and extra usage', () => {
    const usage = claudeUsage({ rate_limits: { limits: [
        { kind: 'five_hour', group: 'all', percent: 40, resets_at: '2027-01-01T10:00:00Z' },
        { kind: 'seven_day', percent: 80, scope: { model: { display_name: 'Opus' } } },
        { kind: 'new_dynamic', percent: 0 },
        { kind: 'bad', percent: '65' },
    ], extra_usage: { is_enabled: true, utilization: 20, used_credits: 4, monthly_limit: 20 } } });
    assert.equal(usage.meters.length, 4);
    assert.equal(usage.meters[1].scope, 'Opus');
    assert.equal(usage.meters[1].resetsAt, null);
    assert.equal(usage.meters[2].usedPercent, 0);
    assert.equal(usage.meters[3].usedPercent, 20);
    assert.deepEqual(claudeUsage({ rate_limits: null }).meters, []);
});

test('Copilot understands dynamic entitlements, unlimited, stale reset timestamps and missing values', () => {
    const usage = copilotUsage({ quotaSnapshots: {
        premium_interactions: { usedRequests: 60, entitlementRequests: 100, resetDate: '2027-01-01T00:00:00Z' },
        chat: { isUnlimitedEntitlement: true, entitlementRequests: -1 },
        future: { remainingPercentage: 25, resetDate: '2026-12-01T00:00:00Z' },
    } }, Date.parse('2026-12-27T00:00:00Z'));
    assert.equal(usage.meters[0].usedPercent, 60);
    assert.equal(usage.meters[1].unlimited, true);
    assert.equal(usage.meters[1].total, null);
    assert.equal(usage.meters[2].usedPercent, 75);
    assert.equal(usage.meters[2].resetsAt, null);
    assert.equal(usage.stale, true);
});

test('usage contract is read only and unsupported API keys never launch a provider', async () => {
    assert.equal(HARNESS_USAGE_ROUTE.permission, 'ai-tools.read');
    assert.deepEqual(HARNESS_USAGE_ROUTE.capability, { id: 'ai-tool-usage', version: 1 });
    assert.equal(HARNESS_USAGE_ROUTE.query.safeParse({ refresh: 'true' }).success, true);
    assert.equal(HARNESS_USAGE_ROUTE.query.safeParse({ refresh: 'false' }).success, false);
    const service = new HarnessUsageService();
    const snapshot = await service.read({ projectRoot: '.', env: {}, tool: { name: 'test', authentication: 'API_KEY' } }, { id: 'openai-codex', executablePath: '/definitely-not-a-command', installed: true }, true);
    assert.equal(snapshot.status, 'unsupported');
    assert.equal(snapshot.settingsUrl, 'https://platform.openai.com/usage');
    assert.equal(HARNESS_USAGE_ROUTE.responses[200].schema.safeParse(snapshot).success, true);
});

test('modern Copilot meters prefer dynamic windows and detailed budget data over deprecated monthly snapshots', () => {
    const current = copilotUsage({
        meters: [
            { id: 'daily', percentRemaining: 93, resetsAt: '2027-01-01T10:00:00Z', unlimited: false, windowDuration: 'P1D', windowDisplayName: 'Daily' },
            { id: 'premium_interactions', percentRemaining: 45, unlimited: false, windowDisplayName: 'Monthly' },
        ],
        details: { provider: 'copilot', snapshots: { premium_interactions: { usedRequests: 55, entitlementRequests: 100, tokenBasedBilling: true, overage: 5, overageEntitlement: 10 } } },
        quotaSnapshots: { premium_interactions: { usedRequests: 99 } },
    }, Date.parse('2026-12-27T00:00:00Z'));
    assert.equal(current.stale, false);
    assert.equal(current.meters.length, 3);
    assert.equal(current.meters[0].windowDurationMinutes, 1440);
    assert.equal(current.meters[0].usedPercent, 7);
    assert.equal(current.meters[1].unit, 'AI credits');
    assert.equal(current.meters[2].usedPercent, 50);
});

test('Claude extra spend uses the documented minor currency units, not an estimated session cost', () => {
    const reading = claudeUsage({ session: { total_cost_usd: 100 }, rate_limits: { extra_usage: { is_enabled: true, monthly_limit: 10000, used_credits: 1234, currency: 'USD' } } });
    assert.equal(reading.meters[0].used, 12.34);
    assert.equal(reading.meters[0].total, 100);
    assert.equal(reading.meters[0].unit, 'USD');
    assert.equal(reading.meters[0].usedPercent, 12.34);
});

test('cache coalesces concurrent readers, throttles manual refresh, keeps only the last snapshot, and invalidates on connection change', async () => {
    let now = Date.parse('2026-12-27T00:00:00Z');
    let calls = 0;
    let fail = false;
    let release;
    const service = new HarnessUsageService(async () => {
        calls++;
        if (fail) throw new Error('provider is down');
        await new Promise(resolve => { release = resolve; });
        return codexUsage({ rateLimits: { primary: { usedPercent: calls } } });
    }, () => now);
    const context = { projectRoot: '.', env: {}, tool: { name: 'one', variant: 'OPENAI_CODEX', accountProfile: 'shared', authentication: 'NATIVE' } };
    const inspection = { id: 'openai-codex', executablePath: '/fake', installed: true, authenticated: true };
    const first = service.read(context, inspection, false, ['two']);
    const second = service.read({ ...context, tool: { ...context.tool, name: 'two' } }, inspection, false, ['one']);
    assert.equal(calls, 1);
    release();
    assert.deepEqual((await first).sharedWith, ['two']);
    assert.deepEqual((await second).sharedWith, ['one']);
    assert.equal((await service.read(context, inspection, true, ['two'])).meters[0].usedPercent, 1);
    now += 20_000;
    fail = true;
    const stale = await service.read(context, inspection, true, ['two']);
    assert.equal(stale.status, 'stale');
    assert.equal(stale.meters[0].usedPercent, 1);
    assert.equal(stale.observedAt, '2026-12-27T00:00:00.000Z');
    service.invalidate();
    const missing = await service.read(context, inspection, true, ['two']);
    assert.equal(missing.status, 'unavailable');
    assert.deepEqual(missing.meters, []);
});

test('native read transports ask only for metadata using the selected executable and profile', async t => {
    const root = await mkdtemp(join(tmpdir(), 'ptbk-usage-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const script = join(root, 'provider.mjs');
    const launcher = join(root, process.platform === 'win32' ? 'provider.cmd' : 'provider');
    await writeFile(launcher, process.platform === 'win32' ? '@echo off\r\n"' + process.execPath + '" "' + script + '" %*\r\n' : '#!/bin/sh\nexec "' + process.execPath + '" "' + script + '" "$@"\n');
    if (process.platform !== 'win32') await chmod(launcher, 0o755);
    await writeFile(script, `
        import readline from 'node:readline';
        const argv = process.argv.slice(2);
        if (process.env.PTBK_USAGE_FIXTURE !== 'selected-account') process.exit(1);
        if (argv[0] === 'app-server') {
            readline.createInterface({input: process.stdin}).on('line', line => {
                const r = JSON.parse(line);
                if (r.method === 'initialize') console.log(JSON.stringify({id:r.id,result:{}}));
                else if (r.method === 'account/rateLimits/read') console.log(JSON.stringify({id:r.id,result:{rateLimits:{primary:{usedPercent:42}}}}));
                else if (r.method !== 'initialized') process.exit(2);
            });
        } else if (argv[0] === '-p' && argv[1] === '/usage') {
            console.log(JSON.stringify({type:'assistant',usage_report:{rate_limits:{limits:[{kind:'weekly_all',percent:57}]}}}));
        } else if (argv.includes('--headless') && argv.includes('--stdio')) {
            let buffer = Buffer.alloc(0);
            process.stdin.on('data', chunk => {
                buffer = Buffer.concat([buffer,chunk]);
                while (true) {
                    const end = buffer.indexOf('\\r\\n\\r\\n');
                    if (end < 0) return;
                    const length = Number(buffer.subarray(0,end).toString().split(':')[1]);
                    if (buffer.length < end + 4 + length) return;
                    const r = JSON.parse(buffer.subarray(end+4,end+4+length).toString());
                    buffer = buffer.subarray(end+4+length);
                    const result = r.method === 'connect' ? {protocolVersion:3} : r.method === 'account.getQuota' ? {meters:[{id:'premium_interactions',windowDisplayName:'Týden',percentRemaining:30,unlimited:false}]} : null;
                    if (!result) process.exit(3);
                    const json = JSON.stringify({jsonrpc:'2.0',id:r.id,result});
                    const header = 'Content-Length: ' + Buffer.byteLength(json) + '\\r\\n\\r\\n';
                    process.stdout.write(header);
                    process.stdout.write(json);
                }
            });
        } else process.exit(4);
    `);
    const service = new HarnessUsageService();
    for (const [id, variant, expected] of [['openai-codex','OPENAI_CODEX',42], ['claude-code','CLAUDE_CODE',57], ['github-copilot','GITHUB_COPILOT',70]]) {
        const outcome = await service.read({projectRoot:root,env:{...process.env, PTBK_USAGE_FIXTURE:'selected-account', CLAUDE_CODE_OAUTH_TOKEN:undefined, ANTHROPIC_BASE_URL:undefined, COPILOT_PROVIDER_BASE_URL:undefined},tool:{name:id,variant,authentication:'NATIVE'}},
            {id,version:'2.1.330',installed:true,authenticated:true,executablePath:launcher});
        assert.equal(outcome.status,'fresh',id);
        assert.equal(outcome.meters[0].usedPercent,expected,id);
    }
});
