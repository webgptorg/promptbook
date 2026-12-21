import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { EngineApi } from '../dist/app/api/engine-api.js';
import { ALL_PERMISSIONS, DESKTOP_OWNER } from '../dist/app/web/access.js';
import { temporaryDirectory } from './helpers.mjs';

test('scheduler status is negotiated, read-only and requires tasks.read', async (t) => {
    const root = await temporaryDirectory(t, 'app scheduler status');
    let reads = 0;
    const status = { state: 'waiting-for-goals', nextGoalAt: '2026-12-21T10:00:00Z', nextTaskAt: null };
    const agenda = {
        schedulerStatus: () => { reads++; return status; },
        snapshot: () => ({ project: { name: 'Scheduler fixture' }, agents: [] }),
    };
    const api = new EngineApi({
        agenda, projectRoot: root, stateDirectory: join(root, 'api'), engineId: () => undefined,
        hostname: () => 'engine.test', dashboardUrl: () => undefined, security: () => undefined, ui: () => ({}),
    });
    const call = async (path, method = 'GET', permissions = ALL_PERMISSIONS) => {
        const response = await api.handle(new Request(`https://engine.test/api/v1${path}`, { method }), { ...DESKTOP_OWNER, permissions }, {});
        return { status: response.status, body: await response.json() };
    };
    assert.ok((await call('/engine')).body.capabilities.some(({ id, version }) => id === 'scheduler-status' && version === 1));
    assert.deepEqual(await call('/scheduler-status'), { status: 200, body: status });
    assert.deepEqual(await call('/scheduler-status'), { status: 200, body: status });
    assert.equal((await call('/scheduler-status', 'GET', ALL_PERMISSIONS.filter(permission => permission !== 'tasks.read'))).status, 403);
    assert.ok((await call('/scheduler-status', 'POST')).status >= 400);
    assert.equal(reads, 2, 'only authorized GETs reach the snapshot');
});
