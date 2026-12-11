import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createAgentSession, DefaultResourceLoader, getAgentDir, ModelRuntime, SessionManager, SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { SubagentParams } from "@weihung1017/maestro/pi/subagents/catalog";
import { createWorkerCap } from "../src/workercap.ts";
import { createReservations } from "../src/capres.ts";
import { createQueue, createQueueWatch, queueDir } from "../src/capqueue.ts";
import { writeSubagentSessionPolicy } from "@weihung1017/maestro/adapters/pi/session";
import { createDelivery } from "@weihung1017/maestro/pi/subagents/delivery";
import { createBriefChecks } from '../src/host/brief-checks.ts';
import { resultDelivery } from '../src/host/result-delivery.ts';
import { registerSteer } from "../src/host/steer.ts";
import { simpleApi } from "../src/host/surface.ts";
import { RUN_END_EVENT } from "../src/host/run-end.ts";
import { fakePi } from "./host-fake.ts";

const boundary = 'Session boundary 10928b98-6ca3-4015-a53f-000000000001 is absent from the transcript';
const missing = 'No message found with message.uuid of: 31132550-1f24-4a28-a520-2309f907e3a2';
const name = 'keptends-review', uid = 't_abcdefghij', message = 'Review the next revision.';
const model = 'claude-bridge/claude-opus-5-5';
type Args = Record<string, unknown>;
type Msg = Parameters<ExtensionAPI['sendMessage']>[0];
const text = (s: string) => [{ type: 'text', text: s }];
const msg = (role: string, content: unknown, extra: Args = {}) => ({type: 'message', message: {role, content, ...extra}});

function child(t: TestContext, autoExit = true) {
	const dir = mkdtempSync(join(tmpdir(), 'sb-resume-')), file = join(dir, 'child.jsonl');
	t.after(() => rmSync(dir, {recursive: true, force: true}));
	const roles = join(getAgentDir(), 'agents'); mkdirSync(roles, {recursive:true});
	writeFileSync(join(roles, 'worker.md'), `---\nname: worker\ndescription: works\nauto-exit: ${autoExit}\n---\nWork.\n`);
	writeFileSync(file, JSON.stringify({type:'session', version:3, id:'child', cwd:dir})+'\n');
	let last: string | null = null, seq = 0;
	const add = (entry: Args) => { const id = `r${++seq}`; appendFileSync(file, JSON.stringify({id, parentId:last, ...entry})+'\n'); last = id; };
	add({type:'model_change',provider:'claude-bridge',modelId:'claude-opus-5-5'});
	add({type:'thinking_level_change',thinkingLevel:'high'});
	add(msg('user', text('Inspect the kept-end delivery.')));
	add(msg('assistant', text('The old review found a lost result.'), {stopReason:'stop'}));
	writeSubagentSessionPolicy(file, {owner:'public',agent:'worker',tools:['bash','read'],deniedTools:[]});
	return {dir,file,add};
}

async function world(t: TestContext, options: {item?:string; refusal?:string; autoExit?:boolean; early?:boolean} = {}) {
	const c = child(t, options.autoExit !== false), f = fakePi('test'), launches: Args[] = [], ends: string[] = [], sent: Msg[] = [];
	const deliver = Promise.withResolvers<Msg>(); f.pi.sendMessage = m => { sent.push(m); deliver.resolve(m); };
	f.pi.events.on(RUN_END_EVENT, e => ends.push((e as {id:string}).id));
	const branch = [{type:'custom',customType:'todo/v1',data:{v:1,nextId:2,tasks:[{id:1,uid,status:'in_progress',subject:'review',owner:name,metadata:{herdr:{id:'old',name,runs:[{id:'old',name,session:c.file}]}}}]}}];
	Object.assign(f.ctx.sessionManager, {getBranch:()=>branch, getSessionFile:()=>join(c.dir,'parent.jsonl')});
	Object.assign(f.ctx, {executeTool:async(tool:string,args:Args) => {
		assert.equal(tool, 'subagent'); launches.push(args);
		return options.refusal ? {isError:true,result:{content:text(options.refusal)}} : {isError:false,result:{content:text('started'),details:{id:'fresh',name,status:'started',sessionFile:join(c.dir,'fresh.jsonl'),launchScriptFile:join(f.ctx.sessionManager.getSessionDir(),'artifacts','s','subagent-scripts','fresh.sh')}}};
	}});
	const api = simpleApi(f.pi,{persistentRole:()=>false,delivery:resultDelivery(f.pi)});
	await f.emit('session_start');
	api.registerTool({name:'subagent_resume',parameters:{},execute:async()=>{
		if (options.early) { c.add(msg('assistant',[],{stopReason:'error',errorMessage:boundary})); api.sendMessage({customType:'subagent_result',display:true,content:'early boundary error',details:{id:'resume',name,exitCode:1,errorMessage:boundary,sessionFile:c.file}}); }
		return {content:text('resumed'),details:{id:'resume',name,status:'started',sessionPath:c.file}};
	}} as never);
	await f.tools[0]!.tool!.execute('call', {sessionPath:c.file,name,message,...options.item && {item:options.item},...options.autoExit===false && {autoExit:false}}, undefined, undefined, f.ctx);
	const end = (errorMessage:string, extra:Args={}, id='resume') => api.sendMessage({customType:'subagent_result',display:true,content:`failed: ${errorMessage}`,details:{id,name,sessionFile:c.file,exitCode:1,errorMessage,...extra}},{triggerTurn:true,deliverAs:'steer'});
	const failure = (err:string) => c.add(msg('assistant', [], {stopReason:'error',errorMessage:err,provider:'claude-bridge',model:'claude-opus-5-5'}));
	return {...c,f,end,failure,launches,ends,sent,delivered:deliver.promise};
}

test('resume forwards the saved non-auto-exit role default', async t => {
	const c = child(t, false), f = fakePi('test');
	const api = simpleApi(f.pi, {persistentRole:()=>false,delivery:resultDelivery(f.pi)});
	let launched: Args | undefined;
	api.registerTool({name:'subagent_resume',parameters:{},execute:async (_id:string, args:Args) => { launched = args; return {content:text('started')}; }} as never);
	await f.tools[0]!.tool!.execute('resume', {sessionPath:c.file,name,message}, undefined, undefined, f.ctx);
	assert.equal(launched?.autoExit, false);
});

for (const err of [boundary, missing, 'Cannot load the session transcript: invalid JSON']) test(`resume before any work: ${err}`, async t => {
	const w = await world(t); w.add(msg('user',text(message))); w.failure(err); w.end(err);
	const first = await w.delivered;
	assert.equal(w.launches.length,1,'failed resume must start one fresh child');
	const {task,...args} = w.launches[0]!;
	assert.deepEqual({name:args.name,agent:args.agent,model:args.model,thinking:args.thinking,tools:args.tools,cwd:args.cwd,item:args.item,fork:args.fork}, {name,agent:'worker',model,thinking:'high',tools:'bash,read',cwd:w.dir,item:uid,fork:false});
	assert.match(String(task),/Inspect the kept-end delivery\.[\s\S]*The old review found a lost result\.[\s\S]*Review the next revision\./);
	assert.match(String(first.content),/resume failed.*fresh.*started/i); assert.equal(String(first.content).split('\n').length,1);
	w.end(err,{},'fresh'); assert.equal(w.sent.length,2,'a fresh child reports as usual, even the same error');
	assert.equal(w.launches.length,1); assert.deepEqual(w.ends,['resume','fresh']);
});

for (const [label,err,work,extra] of [
	['ordinary model failure','provider overloaded',false,{}], ['cancel',boundary,false,{error:'cancelled',cancellation:{}}], ['interrupted',missing,false,{exitCode:130}], ['after a tool call',boundary,true,{}], ['an unrelated auth session','Authentication session expired',false,{}], ['session credentials','Failed to load session credentials',false,{}],
] as const) test(`no fresh child: ${label}`, async t => {
	const w=await world(t); if(work) w.add(msg('assistant',[{type:'toolCall',name:'read'}],{stopReason:'toolUse'})); w.failure(err); w.end(err,extra);
	assert.equal((await w.delivered).content,`failed: ${err}`); assert.deepEqual(w.launches,[]);
});

test('a provider that cannot open its session need not have appended an assistant message',async t => {
	const w = await world(t); w.end('No conversation found with session ID: 1234'); await w.delivered;
	assert.equal(w.launches.length,1);
});

test('an incomplete tail is not proof that no tool ran',async t => {
	const w = await world(t); appendFileSync(w.file,'{"type":"message",'); w.end(boundary);
	assert.equal((await w.delivered).content,`failed: ${boundary}`); assert.equal(w.launches.length,0);
});

test('a refused fresh launch whose notice throws is retried at settle', async t => {
	const w = await world(t,{refusal:'launch refused'}), attempted = Promise.withResolvers<void>();
	const accept = w.f.pi.sendMessage;
	w.f.pi.sendMessage = () => { attempted.resolve(); throw new Error('send unavailable'); };
	w.failure(boundary); w.end(boundary); await attempted.promise;
	w.f.pi.sendMessage = accept; await w.f.emit('agent_settled');
	assert.match(String(w.sent[0]?.content),/fresh launch not confirmed/); assert.equal(w.launches.length,1);
});

test('another parent session does not inherit authority to start the fallback',async t => {
	const w = await world(t); Object.assign(w.f.ctx.sessionManager,{getSessionId:()=> 'new-parent'}); w.failure(boundary); w.end(boundary);
	assert.equal((await w.delivered).content,`failed: ${boundary}`); assert.equal(w.launches.length,0);
});

test('the normal launch gate refuses a replacement: return its reason, never claim a child started',async t => {
	const w = await world(t,{refusal:'red: this launch waits for its grant'}); w.failure(boundary); w.end(boundary);
	const notice = await w.delivered; assert.equal(w.launches.length,1); assert.match(String(notice.content),/waits for its grant/); assert.doesNotMatch(String(notice.content),/fresh child (was )?started/i);
});

test('even a child that reports before the start acknowledgement returns gets one replacement',async t => {
	const w = await world(t,{early:true}); const notice = await w.delivered;
	assert.match(String(notice.content),/fresh child started/); assert.equal(w.launches.length,1);
});

test('the resume item supplies checks, never rebinds the fresh child to another todo',async t => {
	const w = await world(t,{item:'t_anothertod',autoExit:false}); w.failure(boundary); w.end(boundary); await w.delivered;
	assert.equal(w.launches[0]?.item,uid); assert.equal(w.launches[0]?.interactive,true);
});

test('a fresh brief replaces the launch-time checks with one current block', async t => {
	const w = await world(t), sm = w.f.ctx.sessionManager, ledger = sm.getBranch()[0] as unknown as {data:{tasks:{anchor?:string}[]}};
	ledger.data.tasks[0]!.anchor = 'old check';
	const original = 'Inspect the kept-end delivery.', oldBlock = createBriefChecks()(uid,sm); assert.ok(oldBlock);
	const changed = structuredClone(ledger); changed.data.tasks[0]!.anchor = 'current check';
	Object.assign(sm,{getBranch:()=>[ledger,msg('toolResult',[],{toolName:'subagent',details:{status:'started',sessionFile:w.file,item:uid,task:`${original}\n\n${oldBlock}`}}),changed]});
	w.failure(boundary); w.end(boundary); await w.delivered;
	const brief = `${w.launches[0]?.task}\n\n${createBriefChecks()(uid,sm)}`;
	assert.ok(brief.includes(original)); assert.equal(brief.match(/Your check:/g)?.length,1); assert.match(brief,/Your check: current check/);
});

test('the replacement is addressable by its fresh run ID, but a copied notice is not proof of ownership',async t => {
	const w = await world(t); w.failure(boundary); w.end(boundary); const m = await w.delivered;
	Object.assign(w.f.ctx.sessionManager,{getEntries:()=>[{...m,type:'custom_message'}]}); registerSteer(w.f.pi);
	const steer = w.f.tools.findLast(d=>d.name==='subagent_steer')!.tool!;
	const call = async()=>await steer.execute('steer',{id:'fresh',message:'next'},undefined,undefined,w.f.ctx) as {details:{resume?:{sessionPath:string}}};
	assert.equal((await call()).details.resume?.sessionPath,join(w.dir,'fresh.jsonl'));
	Object.assign(w.f.ctx.sessionManager,{getSessionId:()=>'another'}); assert.equal((await call()).details.resume,undefined);
});

test('a changed tool restriction is reported, not dropped to make a fresh launch possible',async t => {
	const w = await world(t); writeSubagentSessionPolicy(w.file,{owner:'public',agent:'worker',deniedTools:['write']}); w.failure(boundary); w.end(boundary);
	assert.match(String((await w.delivered).content),/tool policy/); assert.deepEqual(w.launches,[]);
});

// A real Pi session, after the parent tool call and its entire turn have returned. Only the child process is a stub. The normal tool hooks own admission, consume the grant and see the new run/todo acknowledgement.
for (const granted of [false,true]) test(`Pi's launch pipeline at red, grant=${granted}`,async t => {
	const c = child(t), queue = createQueue(queueDir(c.dir),Date.now), sm = SessionManager.inMemory(), parent = sm.getSessionId();
	const agentDir = join(c.dir,'agent'); mkdirSync(agentDir);
	const cap = createWorkerCap({session:()=>parent, budget:()=>undefined, attended:()=>true, room:()=>({points:1,pressure:'red'}),store:createReservations(c.dir,Date.now),queue});
	if (granted) {
		assert.ok(cap.admit('prepare',{name,agent:'worker'}));
		createQueueWatch(queueDir(c.dir)).tick({now:Date.now(),level:'green',live:new Set([parent]),caps:[],log:()=>{}});
		assert.ok(queue.all()[0]?.granted);
	}
	const wanted = Promise.withResolvers<Msg>(), finished = Promise.withResolvers<void>(), nested: string[] = [], bound: unknown[] = [];
	const faux = createFauxCore({models:[{id:'faux'}]});
	const runtime = await ModelRuntime.create({authPath:join(agentDir,'auth.json'),modelsPath:null,refreshOnCreate:false});
	runtime.registerProvider('faux',{api:faux.api as never,baseUrl:'http://faux.invalid',apiKey:'x',streamSimple:faux.streamSimple as never,models:[{id:'faux',name:'faux',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:100000,maxTokens:4000}]});
	let api!: ExtensionAPI;
	const loader = new DefaultResourceLoader({cwd:c.dir,agentDir,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true,extensionFactories:[pi=>{
		api=simpleApi(Object.assign(Object.create(pi) as ExtensionAPI,{sendMessage:((m,o)=>{if (!granted && String(m.content).includes('under full load')) createQueueWatch(queueDir(c.dir)).tick({now:Date.now(),level:'green',live:new Set([parent]),caps:[],log:()=>{}}); pi.sendMessage(m,o);wanted.resolve(m); if (m.content === 'Finished fresh review.') finished.resolve();}) as ExtensionAPI['sendMessage']}),{persistentRole:()=>false});
		pi.on('tool_call',(e,ctx)=>{if(e.toolName==='subagent') {nested.push(e.parentToolCallId ?? 'no parent');return cap.admit(e.toolCallId,e.input,()=>ctx.sessionManager.getBranch());}});
		pi.on('tool_result',e=>{if(e.toolName==='subagent') {cap.ran(e.toolCallId,e.isError);bound.push(e.input.item); api.sendMessage({customType:'subagent_result',display:true,content:'Finished fresh review.',details:{id:'fresh',name,sessionFile:join(c.dir,'new.jsonl'),exitCode:0}},{triggerTurn:false});}});
		api.registerTool({name:'subagent_resume',label:'resume',description:'resume',parameters:Type.Object({sessionPath:Type.String(),name:Type.String(),message:Type.String()}),execute:async()=>({content:text('resumed') as never,details:{id:'resumed',status:'started',name,sessionPath:c.file}})});
		api.registerTool({name:'subagent',label:'launch',description:'launch',parameters:SubagentParams as never,execute:async()=>({content:text('launched') as never,details:{id:'fresh',status:'started',name,item:uid,sessionFile:join(c.dir,'new.jsonl')}})});
	}]});
	await loader.reload();
	const {session} = await createAgentSession({cwd:c.dir,agentDir,resourceLoader:loader,modelRuntime:runtime,model:runtime.getModel('faux','faux')!,sessionManager:sm,settingsManager:SettingsManager.inMemory({})} as never);
	t.after(()=>session.dispose()); await session.bindExtensions({} as never);
	sm.appendCustomEntry('todo/v1',{v:1,nextId:2,tasks:[{id:1,uid,subject:'review',status:'in_progress',owner:name,metadata:{herdr:{id:'old',name,runs:[{id:'old',name,session:c.file}]}}}]});
	faux.setResponses([fauxAssistantMessage([fauxToolCall('subagent_resume',{name,message,sessionPath:c.file})]),fauxAssistantMessage('Waiting for the result.'),fauxAssistantMessage([fauxToolCall('subagent_resume',{name,message,sessionPath:c.file})]),fauxAssistantMessage('Waiting again.')]);
	await session.prompt('Resume the review.'); assert.ok(session.isIdle);
	const failResume = async () => {
	c.add(msg('assistant',[],{stopReason:'error',errorMessage:boundary}));
	await createDelivery({runtime:{runningSubagents:new Map(),liveApi:api} as never,updateWidget() {},startPersistentStopTimeout() {}}).deliverPiCompletion(
		{id:'resumed',name,lifecycle:{delivery:'pending'}} as never,
		{run:{},name,sessionFile:c.file,elapsed:4,exitCode:1,errorMessage:boundary,summary:boundary,summarySource:'child-error'} as never,
		{id:'resumed',name,prompt:message,role:'',cwd:c.dir} as never,{readResumeResult:()=>({sessionFile:c.file})} as never);

	};
	const settled = Promise.withResolvers<void>();
	const unsubscribe = session.subscribe(e => { if (e.type === 'agent_end') settled.resolve(); }); t.after(unsubscribe);
	await failResume();
	const notice=await wanted.promise;
	assert.equal(nested.length,1,'the automatic launch reached Pi tool_call after its parent settled'); assert.notEqual(nested[0],'no parent');
	if(granted) { assert.match(String(notice.content),/fresh child started/); await finished.promise; assert.deepEqual(queue.all(),[]); assert.deepEqual(bound,[uid]); assert.deepEqual(session.messages.filter(m=>m.role==='custom').map(m=>m.role==='custom' && m.content).slice(-2),[notice.content,'Finished fresh review.']); }
	else {
		assert.match(String(notice.content),/under full load/); assert.match(String(notice.content),/after the grant.*repeat the same subagent_resume.*saved settings and brief/i);
		assert.equal(queue.all()[0]?.name,name); assert.deepEqual(bound,[]);
		await settled.promise; await session.agent.waitForIdle();
		assert.ok(queue.all()[0]?.granted); await failResume(); await finished.promise;
		assert.equal(nested.length,2); assert.deepEqual(queue.all(),[]); assert.deepEqual(bound,[uid]);
	}
	await session.agent.waitForIdle();
});
