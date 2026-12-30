import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { delimiter } from 'node:path';
import { test } from 'node:test';
import { ProjectHarnessTools } from '../dist/app/ai-tools.js';
import { EngineApi } from '../dist/app/api/engine-api.js';
import { AccessStore } from '../dist/app/web/access.js';
import { AiToolList } from '../dist/vendor/ai-tools.js';
import { Agenda } from '../dist/engine/agenda.js';
import { projectAt } from '../dist/project/workspace.js';
import { harnessPlugin } from '../dist/harness/registry.js';
import { accountHome, instanceEnvironment, nativeSetupTool } from '../dist/engine/harnesses.js';
import { verifyHarness } from '../dist/onboarding/verify-harness.js';
import { fakeHarness, temporaryDirectory, waitFor } from './helpers.mjs';

/** A real gateway session and strict HTTP binding around an explicitly injected provider port. */
async function fixture(t) {
    const root = await temporaryDirectory(t,'project AI tools');
    const access = await AccessStore.open(root);
    const client = {ip:'127.0.0.1',userAgent:'AI tools test'};
    const owner = await access.addMember({displayName:'Owner',role:'owner'});
    const makeSession = async (member=owner) => {
        const login = await access.signIn(member.id,null,client);
        return access.authenticate(login.token,client);
    };
    const actor = await makeSession();
    const commits = [];
    let signedIn = true;
    let tool = {type:'HARNESS',variant:'CLAUDE_CODE',name:'work-claude',isEnabled:true,authentication:'NATIVE',accountProfile:'old-private-profile'};
    const inspection = () => ({id:'claude-code',displayName:'Claude Code',installed:true,version:'2.1.330',authenticated:signedIn,authentication:signedIn?'account':'none',usable:signedIn,models:[],thinkingLevels:[],capabilities:{mcp:true,readOnly:true},summary:signedIn?'Signed in':'OAuth session expired and could not be refreshed',...(signedIn?{}:{problem:'signed-out'}),checkedAt:Date.now()});
    const plugin = {id:'claude-code',variant:'CLAUDE_CODE',displayName:'Claude Code',accountHomeVariable:'CLAUDE_CONFIG_DIR',
        setupApiKey:{reference:'PTBK_ANTHROPIC_API_KEY',label:'Anthropic API key',url:'https://console.anthropic.com/settings/keys'},inspect:async()=>inspection(),loginMethods:async()=>[]};
    let verifier = async (_plugin,context) => context.env.ANTHROPIC_API_KEY === 'accepted-key' || context.tool.authentication==='NATIVE' && signedIn
        ? {call:{}} : {diagnostic:'Provider refused '+context.env.ANTHROPIC_API_KEY};
    const backend = {
        targets:async()=>[
            {plugin,tool,context:{projectRoot:root,tool,env:{}},inspection:inspection(),configured:true},
            {plugin:{...plugin,id:'gemini',displayName:'Gemini CLI'},tool:{...tool,name:'gemini'},context:{projectRoot:root,env:{}},inspection:{...inspection(),installed:false},configured:false},
            {plugin:{...plugin,id:'qwen-code',displayName:'Qwen Code'},tool:{...tool,name:'qwen-code'},context:{projectRoot:root,env:{}},inspection:{...inspection(),usable:false,problem:'signed-out'},configured:false},
            {plugin:{...plugin,id:'opencode',displayName:'OpenCode'},tool:{...tool,name:'opencode',isEnabled:false},context:{projectRoot:root,env:{}},inspection:{...inspection(),usable:false,problem:'signed-out'},configured:true},
        ],
        prepare:(target,method,key)=>({projectRoot:root,tool:{...target.tool,isEnabled:true,authentication:method==='account'?'NATIVE':'API_KEY',accountProfile:'candidate-'+randomUUID()},env:{ANTHROPIC_API_KEY:key}}),
        commit:async(target,context,key)=>{assert.deepEqual(target.tool,tool,'obsolete configuration must not be replaced');commits.push({method:context.tool.authentication,key});tool=context.tool;signedIn=true;},
        discard:async()=>{},signOut:async()=>{signedIn=false;},
        verify:(...args)=>verifier(...args),
    };
    const tools = new ProjectHarnessTools(backend); t.after(()=>tools.stop());
    const engine = new EngineApi({projectRoot:root,stateDirectory:root,engineId:()=> 'aaaaaaaaaaaaaaaaaaaaaaaaaa',hostname:()=> 'engine.example',dashboardUrl:()=>undefined,security:()=>undefined,ui:()=>({}),aiTools:tools});
    const call = async (path,method='GET',body,who=actor) => {
        const response=await engine.handle(new Request('https://engine.example/api/v1'+path,{method,...(body===undefined?{}:{headers:{'content-type':'application/json'},body:JSON.stringify(body)})}),who,access);
        const text=await response.text();return {status:response.status,body:text?JSON.parse(text):null};
    };
    return {root,access,actor,makeSession,tools,call,commits,backend,setVerifier:next=>{verifier=next;},expire:()=>{signedIn=false;}};
}

test('AT-01/02/03/04: tools are strict, a real check is coalesced, and an expired sign-in is visible',async t=>{
    const f=await fixture(t);
    const list=await f.call('/ai-tools');assert.equal(list.status,200);
    assert.deepEqual(list.body.items.map(x=>x.id),['claude-code']);
    assert.equal(AiToolList.safeParse(list.body).success,true);
    assert.deepEqual(list.body.availableItems.map(x=>[x.id,x.status,x.problem]),[['gemini-cli','not-configured',null],['qwen-code','not-configured',null],['opencode','disabled',null]]);
    const missing=list.body.availableItems[0];assert.deepEqual(missing.signInMethods,[]);assert.equal(missing.auth,null);
    for (const id of ['gemini-cli','opencode','qwen-code']) {
        assert.equal((await f.call(`/ai-tools/${id}/check`,'POST')).status,404);
        assert.equal((await f.call(`/ai-tools/${id}/credentials`,'DELETE')).status,404);
    }
    let finish;let calls=0;
    f.setVerifier(async()=>{calls++;await new Promise(resolve=>{finish=resolve;});return {call:{}};});
    assert.equal((await f.call('/ai-tools/claude-code/check','POST')).status,202);
    await waitFor(()=>finish);
    assert.equal((await f.call('/ai-tools/claude-code/check','POST')).body.checking,true);
    assert.equal(calls,1);finish();await waitFor(()=>!f.tools.checks.has('claude-code'));
    const ready=(await f.call('/ai-tools/claude-code')).body;assert.equal(ready.status,'signed-in');assert.ok(ready.checkedAt);
    f.expire();const expired=(await f.call('/ai-tools/claude-code')).body;assert.equal(expired.status,'needs-sign-in');assert.equal(expired.problem.code,'sign-in-expired');
    assert.deepEqual(f.tools.changedSince(0),['claude-code']);
});

test('AT-05/06: read/manage permissions and fresh step-up are independent; denials do not change credentials',async t=>{
    const f=await fixture(t);
    for(const path of ['/ai-tools','/ai-tools/claude-code'])assert.equal((await f.call(path,'GET',undefined,{...f.actor,permissions:[]})).status,403);
    assert.equal((await f.call('/ai-tools/claude-code/sign-ins','POST',{method:'api-key',padding:'x'.repeat(65*1024)})).status,413);
    const readOnly={...f.actor,permissions:['ai-tools.read']};
    assert.equal((await f.call('/ai-tools/claude-code/sign-ins','POST',{method:'api-key'},readOnly)).status,403);
    assert.equal((await f.call('/ai-tools/claude-code/credentials','DELETE',undefined,readOnly)).status,403);
    assert.equal((await f.call('/ai-tools/claude-code/sign-ins','POST',{method:'api-key'},{...f.actor,stepUpFresh:false})).status,401);
    assert.deepEqual(f.commits,[]);
    const saved=JSON.parse(await readFile(join(f.root,'access.json'),'utf8'));
    assert.ok(saved.audit.some(x=>x.action==='ai-tool.sign-in.start'&&x.outcome==='denied'));
});

test('AT-09/10/11: a refused key is never echoed or committed, prompts cannot be replayed and sessions are isolated',async t=>{
    const f=await fixture(t);
    const started=await f.call('/ai-tools/claude-code/sign-ins','POST',{method:'api-key'});assert.equal(started.status,201);
    const path='/ai-tools/claude-code/sign-ins/'+started.body.id;
    assert.equal(started.body.prompt.canGoBack,false);
    assert.equal((await f.call(path+'/answer','POST',{promptId:started.body.prompt.id,action:'answer',answer:{kind:'harness-login',returnCode:'wrong-kind'}})).status,400);
    assert.equal((await f.call(path+'/answer','POST',{promptId:started.body.prompt.id,action:'alternative',alternativeId:'api-key'})).status,400);
    assert.equal((await f.call(path)).body.prompt.id,started.body.prompt.id);
    const other=await f.makeSession();assert.equal((await f.call(path,'GET',undefined,other)).status,404);
    const secret='private-rejected-key';
    const answer={promptId:started.body.prompt.id,action:'answer',answer:{kind:'secret',value:secret}};
    const refused=await f.call(path+'/answer','POST',answer);assert.equal(refused.status,200);assert.equal(refused.body.prompt.kind,'secret');
    assert.notEqual(refused.body.prompt.id,started.body.prompt.id);assert.ok(refused.body.prompt.error);assert.ok(!JSON.stringify(refused).includes(secret));assert.deepEqual(f.commits,[]);
    assert.equal((await f.call(path+'/answer','POST',answer)).status,409);
    const accepted=await f.call(path+'/answer','POST',{...answer,promptId:refused.body.prompt.id,answer:{kind:'secret',value:'accepted-key'}});
    assert.equal(accepted.status,200);assert.equal(accepted.body.status,'completed');assert.equal(accepted.body.tool.status,'signed-in');assert.equal(f.commits.length,1);
    assert.ok(!JSON.stringify(accepted).includes('accepted-key'));
    assert.ok(!(await readFile(join(f.root,'access.json'),'utf8')).includes(secret));
});

test('AT-11: cancel and session revocation while a check runs prevent a late credential promotion',async t=>{
    const f=await fixture(t);
    for(const revoke of [false,true]){
        const start=await f.call('/ai-tools/claude-code/sign-ins','POST',{method:'api-key'});const path='/ai-tools/claude-code/sign-ins/'+start.body.id;
        let finish;
        f.setVerifier(async()=>{await new Promise(resolve=>{finish=resolve;});return {call:{}};});
        const pending=f.call(path+'/answer','POST',{promptId:start.body.prompt.id,action:'answer',answer:{kind:'secret',value:'accepted-key'}});
        await waitFor(()=>finish);
        if(revoke)await f.access.revokeSessions(session=>session.id===f.actor.sessionId);else assert.equal((await f.call(path,'DELETE')).status,204);
        finish();await pending;
        assert.equal(f.commits.length,0);
    }
});

test('AT-12/14: signing out affects this project and an unadvertised engine refuses AI-tool routes',async t=>{
    const f=await fixture(t);
    const signedOut=await f.call('/ai-tools/claude-code/credentials','DELETE');assert.equal(signedOut.status,200);assert.equal(signedOut.body.status,'needs-sign-in');
    assert.equal((await f.call('/ai-tools/claude-code/credentials','DELETE')).status,200);
    const oldEngine=new EngineApi({projectRoot:f.root,stateDirectory:f.root,engineId:()=> 'aaaaaaaaaaaaaaaaaaaaaaaaaa',hostname:()=> 'engine.example',dashboardUrl:()=>undefined,security:()=>undefined,ui:()=>({})});
    const response=await oldEngine.handle(new Request('https://engine.example/api/v1/ai-tools'),f.actor,f.access);
    assert.equal(response.status,404);assert.equal((await response.json()).code,'capability-not-supported');
});

test('AT-07: a native Codex device sign-in is presented without Back and verified in a fresh private profile',async t=>{
    const f=await fixture(t);
    const fake=await fakeHarness(t,f.root);
    const env={...fake.env,FAKE_CODEX_AUTH_FILE:join(f.root,'signed-in')};
    const script=join(f.root,'fake bin','codex.mjs');
    await writeFile(script,(await readFile(script,'utf8')).replaceAll('https://auth.example.test/codex/device','https://auth.openai.com/codex/device').replace("print('Successfully logged in');","print('Successfully logged in'); await new Promise(resolve => setTimeout(resolve, 1500));"));
    const plugin=harnessPlugin('openai-codex');
    let tool={...nativeSetupTool(plugin),accountProfile:'old-profile'};
    let context={projectRoot:f.root,tool,env:instanceEnvironment(plugin,tool,undefined,env)};
    f.backend.targets=async()=>[{plugin,tool,context,inspection:await plugin.inspect(context),configured:true}];
    f.backend.prepare=()=>{const next={...tool,accountProfile:'candidate-'+randomUUID()};return {projectRoot:f.root,tool:next,env:instanceEnvironment(plugin,next,undefined,env)};};
    f.backend.commit=async(_target,checked)=>{assert.notEqual(checked.env.CODEX_HOME,context.env.CODEX_HOME);tool=checked.tool;context=checked;};
    f.setVerifier(verifyHarness);
    const start=await f.call('/ai-tools/codex/sign-ins','POST',{method:'account'});assert.equal(start.status,201);
    const path='/ai-tools/codex/sign-ins/'+start.body.id;
    const waiting=start.body.prompt?.method==='device-code'?start.body:await waitFor(async()=>{const result=await f.call(path);if(result.status!==200||result.body.status==='completed')throw Error(JSON.stringify({result,tool:await f.call('/ai-tools/codex')}));return result.body.prompt?.method==='device-code'&&result.body;},{timeoutMs:8000});
    assert.equal(waiting.prompt.canGoBack,false);assert.equal(waiting.prompt.userCode,'FAKE-C0DE');
    assert.equal(waiting.prompt.url,'https://auth.openai.com/codex/device');
    const done=await waitFor(async()=>{const result=await f.call(path);return result.body.status==='completed'&&result.body;},{timeoutMs:15_000});
    assert.equal(done.tool.status,'signed-in');
    assert.equal(context.env.CODEX_HOME,accountHome(plugin,tool.accountProfile,env));
});

test('AT-07/08: Claude OSC-8 return-code login retries a refusal with a new prompt and commits only its verified profile',{skip:process.platform==='win32'},async t=>{
    const f=await fixture(t);const plugin=harnessPlugin('claude-code');
    const env={...process.env,PATH:f.root+delimiter+process.env.PATH,PTBK_HOME:f.root};
    await writeFile(join(f.root,'claude'),`#!/bin/sh
case "$*" in
 --version) echo 2.1.330 ;;
 'auth login --help') echo 'claude auth login --claudeai' ;;
 'auth login --claudeai')
  mkdir -p "$CLAUDE_CONFIG_DIR"
  stty -echo
  printf '\\033]8;;https://claude.ai/oauth/authorize?state=fixture\\007Sign in\\033]8;;\\007\\n'
  read -r code && test "$code" = fixture-return && touch "$CLAUDE_CONFIG_DIR/ready" ;;
 'auth status --json')
  if test -f "$CLAUDE_CONFIG_DIR/ready"; then echo '{"loggedIn":true,"authMethod":"oauth"}'; else echo '{"loggedIn":false}'; fi ;;
 -p*) test -f "$CLAUDE_CONFIG_DIR/ready" && echo '{"type":"result","subtype":"success","result":"PONG"}' ;;
esac
`);await chmod(join(f.root,'claude'),0o755);
    let tool=nativeSetupTool(plugin,'existing');let context={projectRoot:f.root,tool,env:instanceEnvironment(plugin,tool,undefined,env)};
    f.backend.targets=async()=>[{plugin,tool,context,inspection:await plugin.inspect(context),configured:true}];
    f.backend.prepare=()=>{const next={...tool,accountProfile:'project-'+randomUUID()};return {projectRoot:f.root,tool:next,env:instanceEnvironment(plugin,next,undefined,env)};};
    f.backend.commit=async(_target,checked)=>{f.commits.push({profile:checked.tool.accountProfile});tool=checked.tool;context=checked;};f.setVerifier(verifyHarness);
    const start=await f.call('/ai-tools/claude-code/sign-ins','POST',{method:'account'});const path='/ai-tools/claude-code/sign-ins/'+start.body.id;
    const waiting=await waitFor(async()=>{const r=await f.call(path);return r.body.prompt?.method==='return-code'&&r.body;},{timeoutMs:10_000});
    const send=(prompt,value)=>f.call(path+'/answer','POST',{promptId:prompt.id,action:'answer',answer:{kind:'harness-login',returnCode:value}});
    await send(waiting.prompt,'rejected-private-code');
    const failed=await waitFor(async()=>{const r=await f.call(path);return r.body.prompt?.status==='failed'&&r.body;},{timeoutMs:10_000});
    assert.notEqual(failed.prompt.id,waiting.prompt.id);assert.ok(!JSON.stringify(failed).includes('rejected-private-code'));assert.equal(f.commits.length,0);
    await send(failed.prompt,null);
    const retry=await waitFor(async()=>{const r=await f.call(path);return r.body.prompt?.status==='waiting'&&r.body;},{timeoutMs:10_000});
    await send(retry.prompt,'fixture-return');
    const done=await waitFor(async()=>{const r=await f.call(path);return r.body.status==='completed'&&r.body;},{timeoutMs:10_000});
    assert.equal(done.tool.status,'signed-in');assert.equal(f.commits.length,1);
    const audit=JSON.parse(await readFile(join(f.root,'access.json'),'utf8')).audit;
    assert.ok(audit.some(entry=>entry.action==='ai-tool.sign-in.complete'&&entry.details?.method==='account'));
});


test('only explicit verified Add promotes an inactive tool; cancelled or rejected attempts remain neutral', async t => {
    const f=await fixture(t);
    const originalTargets=await f.backend.targets();
    let targets=originalTargets.filter(x=>['qwen-code','opencode'].includes(x.plugin.id));
    f.backend.targets=async()=>targets;
    f.backend.commit=async(target,context)=>{
        targets=targets.map(item=>item.plugin.id!==target.plugin.id?item:{...item,configured:true,tool:context.tool,context,
            inspection:{...item.inspection,usable:true,problem:undefined,authenticated:true,authentication:'api'}});
        f.commits.push(target.plugin.id);
    };
    for(const id of ['qwen-code','opencode']) {
        const initial=(await f.call('/ai-tools')).body;
        assert.ok(!initial.items.some(x=>x.id===id));
        const started=await f.call(`/ai-tools/${id}/sign-ins`,'POST',{method:'api-key'});
        const path=`/ai-tools/${id}/sign-ins/${started.body.id}`;
        assert.ok(['not-configured','disabled'].includes(started.body.tool.status));
        const refused=await f.call(path+'/answer','POST',{promptId:started.body.prompt.id,action:'answer',answer:{kind:'secret',value:'rejected-key'}});
        assert.equal(refused.body.tool.problem,null);
        assert.equal((await f.call(path,'DELETE')).status,204);
        assert.ok(!(await f.call('/ai-tools')).body.items.some(x=>x.id===id));
        const retry=await f.call(`/ai-tools/${id}/sign-ins`,'POST',{method:'api-key'});
        const accepted=await f.call(`/ai-tools/${id}/sign-ins/${retry.body.id}/answer`,'POST',{promptId:retry.body.prompt.id,action:'answer',answer:{kind:'secret',value:'accepted-key'}});
        assert.equal(accepted.body.status,'completed');assert.equal(accepted.body.tool.status,'signed-in');
        assert.ok((await f.call('/ai-tools')).body.items.some(x=>x.id===id));
    }
    assert.deepEqual(f.commits,['qwen-code','opencode']);
});

test('a stale response cannot reactivate a disabled or removed tool', async t => {
    const f=await fixture(t);
    let targets=(await f.backend.targets()).filter(x=>x.plugin.id==='claude-code');
    f.backend.targets=async()=>targets;
    let finish;
    f.setVerifier(async()=>{await new Promise(resolve=>{finish=resolve;});return {call:{}};});
    assert.equal((await f.call('/ai-tools/claude-code/check','POST')).status,202);
    await waitFor(()=>finish);
    targets=targets.map(item=>({...item, tool:{...item.tool,isEnabled:false}}));
    const disabled=(await f.call('/ai-tools')).body;
    assert.deepEqual(disabled.items,[]);assert.equal(disabled.availableItems[0].status,'disabled');assert.equal(disabled.availableItems[0].checking,false);
    finish();await waitFor(()=>!f.tools.checks.has('claude-code'));
    assert.deepEqual((await f.call('/ai-tools')).body.items,[]);
    targets=targets.map(item=>({...item,configured:false,tool:{...item.tool,isEnabled:true}}));
    const removed=(await f.call('/ai-tools/claude-code')).body;
    assert.equal(removed.status,'not-configured');assert.equal(removed.problem,null);assert.equal(removed.checkedAt,null);
});

test('a selected missing tool or non-auth failure remains visible, and credential-free tools never offer sign-in', async t => {
    const f=await fixture(t);
    const base=(await f.backend.targets())[0];
    const local={...base,tool:{...base.tool,authentication:'NONE'}, inspection:{...base.inspection,authentication:'local',usable:true}, plugin:{...base.plugin,inspect:async()=>{throw Error('must not inspect native login for local tool');}}};
    const missing={...(await f.backend.targets())[1],configured:true};
    f.backend.targets=async()=>[local,missing];
    let finish;
    f.setVerifier(async()=>{await new Promise(resolve=>{finish=resolve;});return {diagnostic:'Not signed in at unavailable local endpoint'};});
    const initial=(await f.call('/ai-tools')).body;
    assert.deepEqual(initial.items.map(x=>x.id),['claude-code','gemini-cli']);
    assert.equal(initial.items[0].status,'error');assert.equal(initial.items[0].auth,null);assert.deepEqual(initial.items[0].signInMethods,[]);
    assert.equal(initial.items[1].status,'not-installed');
    assert.equal((await f.call('/ai-tools/claude-code/sign-ins','POST',{method:'account'})).status,422);
    assert.equal((await f.call('/ai-tools/claude-code/credentials','DELETE')).status,404);
    await waitFor(()=>finish);finish();await waitFor(()=>!f.tools.checks.has('claude-code'));
    assert.equal((await f.call('/ai-tools/claude-code')).body.status,'error');
    assert.equal((await f.call('/ai-tools/claude-code')).body.problem.code,'check-failed');
});

test('an enabled but unstartable launcher never asks for credentials or runs verification', async t => {
    const f=await fixture(t);
    const base=(await f.backend.targets())[0];
    const broken={...base,inspection:{...base.inspection,problem:'unstartable',usable:false,summary:'The launcher cannot start.'}};
    f.backend.targets=async()=>[broken];
    let calls=0;
    f.setVerifier(async()=>{calls++;return {call:{}};});
    const result=(await f.call('/ai-tools')).body.items[0];
    assert.equal(result.status,'error');assert.equal(result.problem.code,'check-failed');
    assert.equal(result.auth,null);assert.deepEqual(result.signInMethods,[]);
    const check=await f.call('/ai-tools/claude-code/check','POST');
    assert.equal(check.status,202);assert.equal(check.body.checking,false);
    assert.equal((await f.call('/ai-tools/claude-code/sign-ins','POST',{method:'account'})).status,422);
    assert.equal(calls,0);
});

test('Agenda projects only enabled records, not installed host adapters; disabling emits an AI-tool event', async t => {
    const root=await temporaryDirectory(t,'real selected AI tools');
    const fake=await fakeHarness(t,root);
    const project=projectAt(root);
    const codex={type:'HARNESS',variant:'OPENAI_CODEX',name:'primary',isEnabled:true,authentication:'NATIVE'};
    const disabled={...codex,name:'disabled-first',isEnabled:false};
    const save=tools=>writeFile(project.configPath,JSON.stringify({tools}));
    // Disabled first record must never shadow the enabled same-variant account.
    await save([disabled,codex]);
    const agenda=new Agenda({project,env:fake.env,mode:'foreground',instanceId:'selected-fixture',cli:{},persistent:false});
    await agenda.refreshLive();
    const backend=agenda.harnessToolsBackend();
    const targets=await backend.targets();
    const selected=targets.find(item=>item.plugin.id==='openai-codex');
    assert.equal(selected.tool.name,'primary');assert.equal(selected.configured,true);
    for(const item of targets.filter(item=>item.plugin.id!=='openai-codex')) {assert.equal(item.configured,false);assert.equal(item.inspection.authenticated,'unknown');}
    const events=[];
    const unsubscribe=backend.onConfigurationChange(id=>events.push(id));t.after(unsubscribe);
    await save([disabled,{...codex,isEnabled:false}]);await agenda.refreshLive();
    const disabledTarget=(await backend.targets()).find(item=>item.plugin.id==='openai-codex');
    assert.equal(disabledTarget.tool.isEnabled,false);assert.equal(disabledTarget.inspection.authenticated,'unknown');
    assert.ok(events.includes('openai-codex'));
    const managed=await backend.managedTargets();
    assert.deepEqual(managed.map(item=>item.tool.name),['disabled-first','primary']);
    assert.notEqual(managed[0].instanceId,managed[1].instanceId);
    assert.ok(events.includes(managed[1].instanceId));
});

test('named management keeps same-provider connections separate and rejects stale or provider-addressed writes', async t => {
    const f=await fixture(t);
    const base=(await f.backend.targets())[0];
    let records=[{...base,instanceId:'instance-first'}, {...base,instanceId:'instance-second',tool:{...base.tool,name:'second-claude',isEnabled:false}}];
    f.backend.managedTargets=async()=>records;
    let writes=0;
    f.backend.manage=async (request,target)=>{
        assert.equal(target.instanceId,'instance-second'); writes++;
        records=records.map(record=>record.instanceId===target.instanceId?{...record,tool:{...record.tool,name:request.name}}:record);
        return {status:'applied',summary:'Renamed',notes:[]};
    };
    const list=await f.call('/ai-tool-management');
    assert.equal(list.status,200);
    assert.deepEqual(list.body.items.map(item=>item.tool.id),['instance-first','instance-second']);
    const second=list.body.items[1];
    const request={action:'rename',name:'backup-claude',id:second.tool.id,revision:second.revision};
    assert.equal((await f.call('/ai-tool-management','POST',{...request,id:'claude-code'})).status,409);
    assert.equal((await f.call('/ai-tool-management','POST',{...request,revision:'stale'})).status,409);
    assert.equal(writes,0);
    const changed=await f.call('/ai-tool-management','POST',request);
    assert.equal(changed.status,200);
    assert.equal(changed.body.inventory.items[1].instanceName,'backup-claude');
    assert.equal(writes,1);
    assert.equal((await f.call('/ai-tool-management','POST',request)).status,409);
});

test('harness usage capability is optional, permission-gated, and does not run functional checks', async t => {
    const f = await fixture(t);
    const path = '/ai-tool-usage/claude-code';
    assert.equal((await f.call(path)).body.code, 'capability-not-supported');
    const seen = [];
    f.backend.usage = async (target, refresh) => {
        seen.push([target.tool.name, refresh]);
        return { status: 'fresh', observedAt: '2026-12-27T00:00:00.000Z', meters: [], plan: null, settingsUrl: 'https://claude.ai/settings/usage', sharedWith: [] };
    };
    f.setVerifier(async () => { throw new Error('A usage read must not run a model check'); });
    assert.equal((await f.call(path, 'GET', undefined, { ...f.actor, permissions: [] })).status, 403);
    assert.equal((await f.call('/ai-tool-usage/gemini-cli')).status, 404);
    assert.equal((await f.call(path + '?refresh=false')).status, 400);
    assert.equal((await f.call(path)).status, 200);
    assert.equal((await f.call(path + '?refresh=true')).status, 200);
    assert.deepEqual(seen, [['work-claude', false], ['work-claude', true]]);
});
