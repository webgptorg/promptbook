import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ENGINE_VERSION } from '../dist/common/version.js';
import { registryPublicationTime } from '../dist/project/release-metadata.js';
import { UiLoader } from '../dist/app/web/ui-loader.js';
import { EngineApi } from '../dist/app/api/engine-api.js';
import { AccessStore, ALL_PERMISSIONS, DESKTOP_OWNER } from '../dist/app/web/access.js';
import { temporaryDirectory } from './helpers.mjs';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-11-28T12:00:00Z');

/** Isolates scheduling from the already-tested signature verifier and release-store transport. */
async function fixture(t, policy = {kind:'auto'}, installed = true) {
    const directory = await temporaryDirectory(t,'UI update timers');
    const loader = new UiLoader({directory,env:{},policy,releaseUrl:'https://store.example/',trust:{policy:{},provenance:{}}});
    // An already served bundle keeps the hourly cadence; without one, the recovery retries apply.
    if (installed) { loader.state.active = {version:'1.0.0',sha256:'0'.repeat(64),logIndex:1,directory:'1.0.0-000000000000',manifest:{files:[]}}; loader.intact = async () => true; }
    let checks = 0;
    loader.checkOnce = async () => { checks++; loader.record('up-to-date','1.0.0'); };
    t.after(() => loader.stop());
    return {directory,loader,checks:() => checks};
}

test('npm release metadata refers to the current exact version, not package modification time or latest', () => {
    const times = JSON.stringify({ '1.0.0-1': '2026-10-01T10:00:00Z', '1.0.0-2': '2026-10-10T10:00:00Z', modified: '2026-10-12T10:00:00Z' });
    assert.equal(registryPublicationTime(times, '1.0.0-1'), '2026-10-01T10:00:00.000Z');
    assert.equal(registryPublicationTime(times, '1.0.0-3'), undefined);
    assert.equal(registryPublicationTime('not JSON', '1.0.0-1'), undefined);
    assert.equal(registryPublicationTime(JSON.stringify({ '1.0.0-1': 'yesterday' }), '1.0.0-1'), undefined);
});

test('UP-01/02: actual periodic deadlines advance and a thrown check cannot disable the next interval', async t => {
    const {loader,checks} = await fixture(t);
    t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:NOW});
    await loader.start(); await loader.running;
    assert.equal(checks(),1);
    assert.equal(Date.parse(loader.status('0'.repeat(64)).nextCheckAt),NOW+HOUR);
    t.mock.timers.tick(HOUR); await loader.running;
    assert.equal(checks(),2);
    const check = loader.checkOnce;
    loader.checkOnce = async () => { throw Error('disk failed'); };
    t.mock.timers.tick(HOUR); await loader.running;
    assert.equal(loader.status('0'.repeat(64)).lastUpdateCheck.outcome,'unavailable');
    assert.equal(Date.parse(loader.status('').nextCheckAt),NOW+3*HOUR);
    loader.checkOnce = check;
    t.mock.timers.tick(HOUR); await loader.running;
    assert.equal(checks(),3);
});

test('UP-03/04: an eligibility timer runs after sleep and does not consume the periodic timer', async t => {
    const {loader,checks} = await fixture(t);
    t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:NOW});
    await loader.start(); await loader.running;
    await loader.act('1.1.0',{kind:'delay-not-elapsed',eligibleAt:new Date(NOW+600_000)},null);
    const due = Date.parse(loader.status('').nextCheckAt);
    assert.ok(due >= NOW+600_000 && due <= NOW+605_000);
    t.mock.timers.tick(605_000); await loader.running;
    assert.equal(checks(),2);
    assert.equal(Date.parse(loader.status('').nextCheckAt),NOW+HOUR);
    t.mock.timers.tick(2*HOUR); await loader.running;
    assert.ok(checks()>=3);
    assert.ok(Date.parse(loader.status('').nextCheckAt)>Date.now());
    assert.ok(Date.parse(loader.status('').nextCheckAt)<=Date.now()+HOUR);
});

test('UP-15: without any served UI a failed check retries with backoff instead of waiting an hour, and stops once installed', async t => {
    const {loader,checks} = await fixture(t,{kind:'auto'},false);
    t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:NOW});
    loader.checkOnce = async () => { checks.count = (checks.count ?? 0) + 1; loader.record('unavailable',null); };
    await loader.start(); await loader.running;
    assert.equal(loader.availability().state,'retrying');
    assert.equal(Date.parse(loader.status('').nextCheckAt),NOW+30_000);
    t.mock.timers.tick(30_000); await loader.running;
    assert.equal(Date.parse(loader.status('').nextCheckAt),NOW+30_000+60_000);
    t.mock.timers.tick(60_000); await loader.running;
    t.mock.timers.tick(120_000); await loader.running;
    assert.equal(checks.count,4);
    assert.equal(Date.parse(loader.status('').nextCheckAt),Date.now()+300_000);
    loader.checkOnce = async () => { loader.state.active = {version:'1.1.0',sha256:'1'.repeat(64),logIndex:2,directory:'1.1.0-111111111111',manifest:{files:[]}}; loader.record('installed','1.1.0'); };
    t.mock.timers.tick(300_000); await loader.running;
    assert.equal(loader.availability().state,'ready');
    assert.equal(Date.parse(loader.status('').nextCheckAt),NOW+HOUR);
    assert.equal(checks(),0);
});

test('UP-16: a refused release without any served UI is reported and retried; manual and unconfigured loaders do not retry', async t => {
    const {loader} = await fixture(t,{kind:'auto'},false);
    t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:NOW});
    loader.checkOnce = async () => loader.record('refused','1.1.0',{reason:'engine-api'});
    await loader.start(); await loader.running;
    assert.deepEqual(loader.availability(),{state:'blocked',reason:'engine-api',eligibleAt:null,nextCheckAt:new Date(NOW+30_000).toISOString().replace('.000Z','Z')});
    const manual = await fixture(t,{kind:'manual'},false);
    await manual.loader.start();
    assert.equal(manual.loader.availability().state,'manual');
    assert.equal(manual.loader.status('').nextCheckAt,null);
    const directory = await temporaryDirectory(t,'UI unconfigured');
    const bare = new UiLoader({directory,env:{},policy:{kind:'auto'}});
    await bare.start(); t.after(() => bare.stop());
    assert.equal(bare.availability().state,'unconfigured');
});

test('UP-17: load() serves the installed UI before start() contacts the store, and runs only once', async t => {
    const {loader,checks} = await fixture(t);
    let intact = 0;
    loader.intact = async () => { intact++; return true; };
    await loader.load(); await loader.load();
    assert.equal(checks(),0);
    assert.equal(loader.availability().state,'ready');
    await loader.start(); await loader.running;
    assert.equal(intact,1);
    assert.equal(checks(),1);
});

test('UP-05/07/10/11: check-now respects delay, manual policy and a shared rate limit; joins a running check', async t => {
    const {loader,checks} = await fixture(t);
    t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:NOW});
    let finish;
    loader.checkOnce = async () => {
        await new Promise(resolve => {finish=resolve;});
        loader.record('refused','1.1.0',{reason:'delay-not-elapsed',eligibleAt:new Date(NOW+600_000)});
    };
    const scheduled = loader.check();
    const requested = loader.checkNow();
    assert.equal((await loader.checkNow()).problem.code,'update-check-too-soon');
    finish(); await scheduled;
    const result = await requested;
    assert.equal(result.kind,'ok');
    assert.equal(result.data.reason,'delay-not-elapsed');
    assert.equal(result.data.eligibleAt,new Date(NOW+600_000).toISOString().replace('.000Z','Z'));
    assert.equal(loader.revision,1);
    assert.equal(checks(),0);
    const manual = await fixture(t,{kind:'manual'});
    await manual.loader.start();
    assert.equal(manual.loader.status('').nextCheckAt,null);
    assert.equal((await manual.loader.checkNow()).problem.code,'update-policy-manual');
    assert.equal(manual.checks(),0);
});

test('UP-08/12/13: the API enforces permissions, audits and emits updates to a setup-shell event stream', async t => {
    const {directory,loader} = await fixture(t,{kind:'auto'},false);
    const access = await AccessStore.open(directory);
    const engine = new EngineApi({projectRoot:directory,stateDirectory:directory,engineId:()=> 'aaaaaaaaaaaaaaaaaaaaaaaaaa',hostname:()=> 'engine.example',dashboardUrl:()=>undefined,security:()=>undefined,ui:()=>loader.status('0'.repeat(64)),updates:loader});
    const actor = {memberId:'owner',sessionId:'session',displayName:'Owner',role:'owner',permissions:ALL_PERMISSIONS,stepUpFresh:true,client:{ip:'127.0.0.1',userAgent:'test'}};
    const call = (path,who=actor) => engine.handle(new Request('https://engine.example/api/v1'+path,{method:'POST'}),who,access);
    assert.equal((await call('/updates/ui/check',{...actor,permissions:[]})).status,403);
    assert.equal(loader.revision,0);
    const abort = new AbortController();
    const stream = engine.eventStream(abort.signal);
    const next = stream.next();
    const response = await call('/updates/ui/check');
    assert.equal(response.status,200);
    assert.equal((await response.json()).outcome,'up-to-date');
    assert.deepEqual((await next).value.event,{type:'updates.changed',uiVersion:null});
    abort.abort(); await stream.return();
    assert.equal((await call('/updates/ui/check')).status,429);
    const saved = JSON.parse(await readFile(join(directory,'access.json'),'utf8'));
    assert.ok(saved.audit.some(entry=>entry.action==='updates.ui-check' && entry.outcome==='denied'));
    assert.ok(saved.audit.some(entry=>entry.action==='updates.ui-check' && entry.outcome==='success'));
});

test('UP-09: a disabled loader records the same unavailable check it answers, without scheduling or fetching',async t=>{
    const directory=await temporaryDirectory(t,'disabled UI updates');
    const loader=await UiLoader.create({directory,env:{}});await loader.start();t.after(()=>loader.stop());
    const result=await loader.checkNow();assert.equal(result.kind,'ok');assert.equal(result.data.outcome,'unavailable');
    assert.deepEqual(loader.status('').lastUpdateCheck,result.data);assert.equal(loader.status('').nextCheckAt,null);assert.equal(loader.revision,1);
});

test('the browser sees a queued engine release and can raise its priority independently of the UI loader', { timeout: 5000 }, async (t) => {
    const { directory, loader } = await fixture(t);
    const access = await AccessStore.open(directory);
    const automatic = { isAutoUpdateEnabled: true, source: 'default' };
    const at = new Date(NOW).toISOString();
    let update = { current: '0.119.0-150', installation: { scope: 'local', root: '/host/private' }, phase: 'idle', reason: '', policy: automatic, isSupported: true };
    const requested = [];
    const manualRequests = [];
    let wake;
    let ready;
    const waiting = new Promise((resolve) => { ready = resolve; });
    const agenda = {
        get engineUpdate() { return update; },
        prioritizeEngineUpdate: async (version) => {
            requested.push(version);
            if (update.target !== version) return false;
            update = { ...update, canPrioritize: false, prioritized: true };
            return true;
        },
        requestPrioritizedEngineUpdate: async (version) => {
            manualRequests.push(version);
            if (update.policy.isAutoUpdateEnabled || update.available !== version || !update.isSupported) return false;
            update = { ...update, target: version, canPrioritize: false, prioritized: true };
            return true;
        },
        currentRevision: 0,
        snapshot: () => ({ agents: [], project: { name: 'Test' } }),
        chatList: async () => [],
        taskReadSnapshot: async () => ({ inventory: [], tasks: [], active: [] }),
        waitForChange: () => new Promise((resolve) => { wake = resolve; ready(); }),
    };
    const engine = new EngineApi({ agenda, projectRoot: directory, stateDirectory: directory, engineId: () => undefined, hostname: () => undefined, dashboardUrl: () => undefined, security: () => undefined, ui: () => loader.status('0'.repeat(64)) });
    const call = (path, method, who = DESKTOP_OWNER, body) => engine.handle(new Request(`https://engine.example/api/v1${path}`, {
        method,
        ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    }), who, access);
    const read = async (path) => {
        const response = await call(path, 'GET');
        assert.equal(response.status, 200);
        return await response.json();
    };
    assert.equal((await read('/security')).update.checkedAt, null);
    assert.equal((await read('/security')).engine.installedAt, null);
    update = { ...update, lastOutcome: { outcome: 'verified', from: '0.1.0', to: ENGINE_VERSION, at } };
    assert.equal((await read('/security')).engine.installedAt, at);
    update = { ...update, lastOutcome: { ...update.lastOutcome, to: '0.1.0' } };
    assert.equal((await read('/security')).engine.installedAt, null);
    delete update.lastOutcome;
    const capabilities = (await read('/engine')).capabilities;
    assert.ok(capabilities.some(({ id, version }) => id === 'engine-update-priority' && version === 1));
    assert.ok(!capabilities.some(({ id }) => id === 'updates'));
    assert.ok(capabilities.some(({ id, version }) => id === 'engine-update-manual' && version === 1));
    update = { ...update, checkedAt: at, lookupProblem: 'npm is offline' };
    assert.equal((await read('/security')).update.checkedAt, null, 'a failed attempt is not a successful check');

    const abort = new AbortController();
    t.after(() => abort.abort());
    const stream = engine.eventStream(abort.signal, DESKTOP_OWNER, access);
    const next = stream.next();
    await waiting;
    update = { ...update, lookupProblem: undefined, phase: 'waiting', target: '0.119.0-166', available: '0.119.0-166', canPrioritize: true };
    wake();
    assert.deepEqual((await next).value.event, { type: 'updates.changed', uiVersion: null });
    abort.abort();
    await stream.return();
    assert.deepEqual((await read('/security')).update, { status: 'pending', policy: 'auto', pinnedVersion: null, availableVersion: '0.119.0-166', eligibleAt: null, checkedAt: at, command: 'npx --no-install ptbk update', canPrioritize: true, prioritized: false });

    const prioritize = '/updates/engine/prioritize';
    const body = { version: '0.119.0-166' };
    assert.equal((await call(prioritize, 'POST', { ...DESKTOP_OWNER, permissions: [] }, body)).status, 403);
    assert.equal((await call(prioritize, 'POST', DESKTOP_OWNER, { ...body, force: true })).status, 400);
    assert.deepEqual(requested, [], 'invalid and unauthorized requests never reach the updater');
    const stale = await call(prioritize, 'POST', DESKTOP_OWNER, { version: '0.119.0-165' });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, 'engine-update-not-pending');
    const accepted = await call(prioritize, 'POST', DESKTOP_OWNER, body);
    assert.equal(accepted.status, 204);
    assert.equal(await accepted.text(), '');
    assert.equal((await read('/security')).update.prioritized, true);
    assert.equal((await read('/security')).update.canPrioritize, false);

    update = { ...update, phase: 'draining', reason: 'another project in /private/path is working', progress: { reason: 'draining', since: at, activeWork: 1 } };
    const draining = await read('/security');
    assert.deepEqual(draining.update.progress, { reason: 'draining', since: at, activeWork: 1 });
    assert.doesNotMatch(JSON.stringify(draining.update), /private\/path/);

    update = { ...update, phase: 'idle', progress: undefined, target: undefined, policy: { isAutoUpdateEnabled: false, source: 'ptbk.json' } };
    assert.equal((await read('/security')).update.status, 'available');
    assert.equal((await read('/security')).update.policy, 'manual');
    assert.equal((await read('/settings')).updatePolicy.policy, 'manual');
    assert.equal((await call('/security', 'GET', { ...DESKTOP_OWNER, permissions: [] })).status, 403);
    const install = '/updates/engine/install';
    assert.equal((await call(install, 'POST', { ...DESKTOP_OWNER, permissions: [] }, body)).status, 403);
    const stepUp = await call(install, 'POST', { ...DESKTOP_OWNER, stepUpFresh: false }, body);
    assert.equal(stepUp.status, 401);
    assert.equal((await stepUp.json()).code, 'step-up-required');
    assert.equal((await call(install, 'POST', DESKTOP_OWNER, { ...body, force: true })).status, 400);
    assert.deepEqual(manualRequests, [], 'no rejected authorization or invalid body reaches the updater');
    assert.equal((await call(install, 'POST', DESKTOP_OWNER, { version: '0.119.0-165' })).status, 409);
    assert.equal((await call(install, 'POST', DESKTOP_OWNER, body)).status, 204);
    assert.deepEqual(manualRequests, ['0.119.0-165', '0.119.0-166']);
    assert.equal((await read('/security')).update.prioritized, true);
    assert.equal((await read('/security')).update.policy, 'manual');
    const saved = JSON.parse(await readFile(join(directory, 'access.json'), 'utf8'));
    assert.ok(saved.audit.some(entry => entry.action === 'updates.engine-prioritize' && entry.outcome === 'denied'));
    assert.ok(saved.audit.some(entry => entry.action === 'updates.engine-prioritize' && entry.outcome === 'success'));

    update = { ...update, phase: 'unsupported', installation: { scope: 'bundled', root: '/host/bundle' }, isSupported: false };
    delete update.target;
    assert.ok(!(await read('/engine')).capabilities.some(({ id }) => id === 'engine-update-manual'));
    assert.equal((await call(install, 'POST', DESKTOP_OWNER, body)).status, 404);
    const bundled = (await read('/security')).update;
    assert.equal(bundled.availableVersion, '0.119.0-166');
    assert.equal(bundled.command, null, 'never suggest replacing a bundled copy via npm');
});
