import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createLinkWaits, readWaits, type WaitsDeps } from '../src/server/linkwaits.ts';
import { slotOf } from '../src/server/record.ts';
import { HolderSend } from '../src/link/holdsend.ts';
import { recordRelease, settleReleases } from '../src/pool/releases.ts';
import { addCardWait, MEM, updateMemory, loadMemory } from '../src/server/towermemory.ts';
import { writeSlept } from '../src/server/awake.ts';
import { startLinkWaits } from '../src/server/linkwaitsops.ts';
import { writeService } from '../src/server/towerstore.ts';
import { createAsks } from '../src/server/asks.ts';
import { parkResolver } from '../src/server/waitresolve.ts';
import { registerReportWaits } from '../src/pool/reportwait.ts';
import { claimsReply } from '../src/server/claimops.ts';
import { setWrapEnd } from '../src/wraprecord.ts';
import { waiting } from '../src/waitparking.ts';
import { takeLock } from '../src/server/trainlock.ts';
import type { InboxItem } from '../src/link/store.ts';

test('both guides and references tell the duty how to read and address a box',()=>{
	for(const locale of ['', 'zh-tw/']) for(const page of ['reference/commands','guide/box-duty']) {
		const text=readFileSync(new URL(`../site/src/content/docs/${locale}${page}.md`,import.meta.url),'utf8');
		for(const term of ['boxes:true','only:"boxes"','standing.main']) assert.ok(text.includes(term),`${locale}${page}: ${term}`);
	}
});
import { World, until } from './fakes.ts';
import { writeCloseout, closeoutPath } from '../src/closeout.ts';
import { sendStanding } from '../src/server/standingsend.ts';
const hour = 3600000;
test('a deliberate close identifies the report after intercom has stopped',async t=>{
	const world=new World(), home=mkdtempSync(join(tmpdir(),'report-')), device='a'.repeat(26), from:string[]=[];
	t.after(async()=>{await world.stopAll();rmSync(home,{recursive:true,force:true});});
	const policy={path:'/etc/straw-link/policy.json',uid:501,stat:()=>({uid:0,symlink:false}),writable:()=>false,read:()=>JSON.stringify({unattended:true,trust:{[device]:'dispatch'},delegate:{device},teams:{}})};
	const a=world.agent({id:'alpha',name:'alpha',pane:'wA:p1',tab:'wA:t1',ui:true,deps:{link:{home,policy,tickMs:1e6,ask:async(op,who)=>{if(op.op==='report-close')from.push(who);return {ok:true};}}}});
	await a.start();await a.promote();await a.command('close');await until(()=>a.stopped,'close');await a.stop();assert.deepEqual(from,['alpha']);
});
test('a named notice has a sender for a refusal and lapses in one day',async t=>{
	const r=rig(t); const send=()=>sendStanding({now:Date.now,ws:'w1',identity:'tower',link:async()=>({ok:true,details:{team:'team',waited:true}}),asks:{open(){throw Error();}},waits:r.router,log(){}},{id:'box',label:'box',short:'box'},'notice','note','note',{id:'alpha',name:'alpha'},'missing');
	await send(); const id=r.entries()[0]!.wait;await r.router.take({team:'team',from:'box',text:'not found',wait:{id,state:'declined',owner:'',what:'note',handle:''}} as InboxItem,'w2');assert.deepEqual(r.posts.at(-1)?.to,['alpha']);
	await send();r.step(25*hour);await r.router.tick();assert.equal(r.entries().find(w=>w.n===2)?.state,'expired');
});
test('a reopened main keeps its question across an absence',async t=>{
	const r=rig(t), id='11111111-1111-4111-8111-111111111111',file=join(r.root,`2026-12-26T00-00-00-000Z_${id}.jsonl`);
	writeCloseout(closeoutPath(r.root,file),{v:1,at:Date.now()-hour,step:'closed',main:{session:id,file,name:'m',workspace:'w1'},role:null,lineage:[file],runs:[],taken:{how:'reopen',by:'tower',at:Date.now()-hour/2}} as never);
	r.router.sent('w1',{wait:'e'.repeat(32),device:'controller',team:'team',label:'c',short:'c',raiser:{id,name:'m'},owner:'',what:'choose',plain:false,kind:'question',report:true});await r.router.tick();assert.equal(r.entries()[0]?.state,'open');
});
test('a refusal tells the asker how to read the decision',async t=>{
	const r=rig(t,false,{caps:()=>['tower.wait','tower.approval','report.v1'],delegate:()=>({device:'mac'}),level:()=>'dispatch',member:()=>({team:'team',label:'mac',short:'mac',attended:true}),stillMember:()=>true,send:async()=>({ok:true,details:{team:'team'}})});
	await r.router.reportApproval('w1',{id:'alpha',name:'alpha'},'Proceed?');const w=r.entries()[0]!;
	await r.router.take({team:'team',from:'mac',wait:{id:w.wait,state:'declined',owner:'beta',what:w.what,handle:'',kind:'approval'},text:'no'} as InboxItem,'w1');assert.match(r.posts.at(-1)!.text,/refused.*board_read.*L1/);
});
function rig(t: TestContext, standing = false, extra: Partial<WaitsDeps> = {}) {
	const root = mkdtempSync(join(tmpdir(), 'duty-')), slot = slotOf(root, { HOME: root });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const posts: { to: string[]; text: string }[] = [], sends: string[] = [];
	let now = Date.now(), seq = 0;
	const d: WaitsDeps = {
		slot, now: () => now, log() {}, locale: () => 'en', workspaces: () => ['w1', 'w2'],
		deviceId: () => 'local', selfLabel: () => 'local', caps: () => ['tower.wait', 'tower.standing'],
		box: (_, device) => device === 'box',
		net: async () => ({ sessions: ['alpha','beta','gamma'].map(id => ({ id, name: id, herdrLocation: { paneId: id } })) as never,
			ps: ['alpha','beta','gamma'].map(id => ({ pane_id: id, workspace_id: id === 'alpha' ? 'w1' : 'w2', tokens: {sb_role: 'main', sb_duty: id !== 'alpha' || standing ? 'standing' : 'coordinator'} })) as never }),
		post: async (_, to, text) => (posts.push({ to, text }), true), send: async (ws) => (sends.push(ws), { ok: true }), ...extra,
	};
	const router = createLinkWaits(d);
	const seat = (id = 'beta') => {
		const lock = takeLock(join(root, 'boxes', 'local'), 'main', {train: id, step: 0});
		assert.ok(lock.ok); return lock.release;
	};
	const take = (kind = 'question', from = 'box', owner = '') => router.take({ team: 'team', from, fromShort: 'peer', fromLabel: 'secret-label', text: 'secret-text', wait: { id: (++seq).toString(16).padStart(32, '0'), state: 'open', kind: kind || undefined, owner, what: 'secret-topic', handle: '' } } as InboxItem, 'w1');
	return { root, slot, router, seat, take, posts, sends, entries: () => readWaits(slot, 'w1').entries, cards: () => loadMemory(slot, 'w1').memory.entries,
		step: (ms: number) => { now += ms; }, sleep: (ms: number) => { writeSlept(join(root,'capacity'), [[now, now + ms]]); now += ms; } };
}

test('old box, two standing mains: only the seat gets unowned matters across workspaces; named and attended waits stay local', async t => {
	const r = rig(t, true), leave = r.seat();
	await r.take(); await r.take('notice'); await r.take('approval'); await r.take('', 'box', 'alpha'); await r.take('question', 'peer');
	assert.deepEqual(r.posts.map(p => p.to), [['beta'],['beta'],['beta'],['alpha'],['alpha']]);
	assert.match(r.posts[0]!.text, /L1@w1/);
	assert.deepEqual((await r.router.boxes('beta')).map(w => w.id), ['L1@w1','L2@w1','L3@w1']);
	await assert.rejects(r.router.boxes('gamma'));
	await assert.rejects(r.router.act('gamma','L1@w1','done'));
	await assert.rejects(r.router.act('alpha','L1','done'));
	await assert.rejects(r.router.act('beta','L4@w1','done'));
	await assert.rejects(r.router.act('beta','L5@w1','done'));
	await r.router.act('beta','L1@w1','done','yes'); assert.equal(r.sends.at(-1), 'w1');
	assert.equal((await r.router.boxes('beta')).length, 2);
	leave(); r.seat('gamma'); await r.router.tick();
	assert.deepEqual(r.posts.at(-1)?.to, ['gamma']); assert.equal(r.posts.length, 6);
	assert.deepEqual(r.entries().slice(1,3).map(w => w.toldTo?.[0]?.id), ['gamma','gamma']);
});

test('a delegate addresses a box main without a standing main in the receiving workspace; another teammate cannot', async t => {
	const declines: string[] = [];
	const r = rig(t, false, {send:async (_,q)=>{if(q.wait?.state==='declined') declines.push(q.text); return {ok:true};}, unattended:()=>true, report:(id,_opener,_team,device)=>id === 'beta' && device === 'controller'});
	assert.equal(await r.take('notice','controller','beta'),true);
	assert.deepEqual(r.posts.map(p=>p.to),[['beta']]);
	assert.equal(await r.take('notice','peer','beta'),true);
	assert.equal(await r.take('notice','controller','gamma'),true);
	assert.equal(declines.length,2); for (const reason of declines) assert.match(reason,/No eligible box main/);
	assert.equal(r.posts.length,1);
});

test('no holder: no bounce, no expiry, one anonymous card and one catch-up for the new seat', async t => {
	const r = rig(t); await r.take(); await r.take('approval'); await r.take('notice');
	assert.equal(r.cards().length, 0); r.step(2*hour); await r.router.tick();
	r.step(8*24*hour); await r.router.tick(); assert.equal(r.cards().length, 1);
	assert.doesNotMatch(JSON.stringify(r.cards()), /secret/); assert.equal(r.entries().filter(w => w.state === 'open').length, 2);
	r.seat(); await r.router.tick(); assert.equal(r.posts.length, 1); assert.deepEqual(r.posts[0]!.to, ['beta']);
});

test('a parked report waits for a real wire answer, not a told receipt; its question never ages out', async t => {
	const r = rig(t), wire = '123456abcdef' + '0'.repeat(20), link = `wait:${wire.slice(0,12)}`;
	r.router.sent('w1', {wait:wire, device:'controller', team:'team',label:'controller',short:'ctrl',raiser:{id:'alpha',name:'alpha'}, owner:'', what:'choose', plain:false, kind:'question', report:true});
	const list = waiting([{id:1,subject:'choose',status:'pending',metadata:{waitsOn:link}}], Date.now());
	assert.deepEqual(list.links,[link]); assert.equal(list.refusal, undefined);
	const answer = (state:string) => r.router.take({team:'team',from:'controller',text:'answer',wait:{id:wire,state,owner:'',what:'choose',handle:''}} as InboxItem,'w1');
	await answer('told'); r.step(8*24*hour); await r.router.tick();
	const fact = () => parkResolver(r.root, Date.now(), [])(link);
	assert.equal((await fact()).knownOpen,true); assert.equal(r.posts.length, 1);
	let before!: () => Promise<void>;
	const todo = {status:'pending', metadata:{waitsOn:`${link} car:1234567`}};
	const pi = {on: (_:string,fn:typeof before) => {before=fn;}, events:{emit: (name:string, q:Record<string,unknown>) => {
		if (name === 'todo:waits') q.out = {sessionId:'alpha', waits:[todo.metadata]};
		if (name === 'todo:settle') {
			assert.equal(q.sessionId,'alpha'); assert.equal(q.link,link); assert.match(String(q.line),/answered/);
			todo.metadata.waitsOn = todo.metadata.waitsOn.split(' ').filter(v => v !== q.link).join(' ');
			q.out = Promise.resolve({ok:true});
		}
	}}};
	registerReportWaits({pi,cfg:{now:Date.now},me:()=> 'alpha'} as never, ()=>'controller', async request => (await claimsReply({slot:r.slot,cars:()=>[]},request as never))!);
	await before(); assert.equal(todo.metadata.waitsOn,`${link} car:1234567`);
	await answer('done'); assert.equal((await fact()).state,'landed');
	await before(); assert.equal(todo.metadata.waitsOn,'car:1234567');
	assert.equal((await parkResolver(r.root,Date.now(),[])('wait:111111111111')).unknown,true);
});

test('the duty can close a failed report by its handle even with no live row',async t=>{
 const r=rig(t),leave=r.seat();t.after(leave);const handle='a'.repeat(16),calls:unknown[]=[];
 const link={policyMode:()=> 'attended',config:()=>({}),holder:{resolveTeammate:()=>({ok:true,id:'box',team:'t'}),attendedOf:()=>false,capsFor:()=>['report.v1'],boxReports:()=>[{team:'t',device:'box',reports:{rows:[],closed:[`${handle} test (open work needs manual revival)`]}}],requestUnitStop:async(_t:string,_id:string,q:unknown)=>{calls.push(q);return {ok:true};}}};
 const panes=['alpha','beta'].map(pane_id=>({pane_id,workspace_id:'w1',tokens:{sb_role:'main',sb_duty:'standing'}}));
 const hub=startLinkWaits({slot:r.slot,env:{},now:Date.now,log(){},run:(async()=>JSON.stringify({result:{panes}})) as never,sessions:async()=>panes.map(p=>({id:p.pane_id,herdrLocation:{paneId:p.pane_id}})) as never,towers:()=>undefined,link:()=>link as never,stops:[],tickMs:false});
 assert.ok((await hub.op({op:'report-stop',device:'box',main:handle},'beta')).ok);assert.deepEqual(calls,[{handle,mode:'quit',reason:'report-close'}]);
});
test('the seat alone drains an upgraded box and sees the deadline before assigning a ticket',async t=>{
 const r=rig(t),leave=r.seat();t.after(leave);let current=false;const sent:unknown[]=[];
 const link={policyMode:()=> 'attended',config:()=>({}),holder:{resolveTeammate:()=>({ok:true,id:'box',team:'t'}),attendedOf:()=>false,capsFor:()=>['report.v1'],sendPool:async(_:string,__:string,m:unknown)=>{sent.push(m);},boxReports:()=>[{team:'t',device:'box',reports:{rows:[{name:'alpha',handle:'a'.repeat(16)}],...(current&&{jobs:0})}}]}};
 const panes=['alpha','beta'].map(pane_id=>({pane_id,workspace_id:'w1',tokens:{sb_role:'main',sb_duty:'standing'}}));
 const hub=startLinkWaits({slot:r.slot,env:{},now:Date.now,log(){},run:(async()=>JSON.stringify({result:{panes}})) as never,sessions:async()=>panes.map(p=>({id:p.pane_id,herdrLocation:{paneId:p.pane_id}})) as never,towers:()=>undefined,link:()=>link as never,stops:[],tickMs:false});
 const drain={op:'box-drain',device:'box',until:'2h'},assign={op:'give-check',device:'box',give:{to:'new',model:'a',replaces:'alpha',brief:'test'}};
 assert.match(String((await hub.op(drain,'beta')).error),/upgraded/);assert.match(String((await hub.op(assign,'beta')).error),/newer/);
 current=true;assert.match(String((await hub.op(drain,'alpha')).error),/duty/);assert.equal(sent.length,0);
 assert.match(String((await hub.op(drain,'beta')).text),/Drain until .*Z queued/);assert.equal(sent.length,1);assert.match(String((await hub.op(assign,'beta')).error),/draining until/);
 assert.match(String((await hub.op({...drain,until:'now'},'beta')).text),/End drain/);assert.equal(sent.length,2);
});

test('new box uses ordinary standing questions for an old controller, durable questions and approvals for a new one, and checks dispatch again', async t => {
	const {slot} = rig(t), device = 'a'.repeat(26), who = 'main-one', caps = ['tower.wait','tower.standing','tower.approval'];
	let dispatch = true, now = Date.now();
	const sent: Record<string,unknown>[] = [];
	const link = {policyMode: () => 'unattended', config: () => ({delegate:{device}}), levelOf: () => dispatch ? 'dispatch' : 'reply',
		holder: {deviceId:'box', resolveTeammate: () => ({ok:true,id:device,team:'a',label:'desk',short:'aaaaaa'}), member: () => ({attended:true}), attendedOf: () => true, capsFor: (_team:string,_id:string,report?:boolean) => caps.includes('report.v1') && !report ? [] : caps},
		request: async (body:Record<string,unknown>) => {sent.push(body);return {ok:true,details:{team:'a',device,id:'1'.repeat(32),waited:true,asked:!!body.awaitsReply}};}};
	writeService(slot,{workspace:'w1',id:'test-tower',label:'unit',name:'tower',pane:'p0',tab:'t0',created:new Date().toISOString(),seq:1});
	const panes = [{pane_id:'p',workspace_id:'w1',tokens:{sb_role:'main',sb_duty:'coordinator'}}];
	const hub = startLinkWaits({slot,env:{},now:()=>now,log(){},run:(async()=>JSON.stringify({result:{panes}})) as never,sessions:async()=>[{id:who,herdrLocation:{paneId:'p'}}] as never,
		towers:()=>({identityOf:()=> 'test-tower',post:async()=>true}) as never,link:()=>link as never,stops:[],asks:createAsks(slot),tickMs:false});
	const ask = (kind:string) => hub.op({op:'standing-send',report:true,kind,device,message:'choose'},who);
	assert.equal((await ask('question')).ok,true); assert.ok(sent[0]!.awaitsReply);
	assert.equal((await ask('approval')).legacy,true); assert.equal(sent.length,1);
	caps.push('report.v1');
	const question = await ask('question'); assert.match(String(question.text), /wait:[a-f0-9]{12}/); assert.equal(sent[1]!.awaitsReply,undefined);
	assert.match(String((await ask('approval')).text), /wait:[a-f0-9]{12}/);
	now += 11*60000; await hub.router.tick(); assert.equal(readWaits(slot,'w1').entries[2]?.state,'open');
	assert.equal(loadMemory(slot,'w1').memory.entries.length,0);
	dispatch=false; assert.equal((await ask('question')).ok,false); assert.equal(sent.length,3);
	assert.equal((await hub.op({op:'report-close',device},who)).count,2);
	assert.deepEqual(readWaits(slot,'w1').entries.map(w=>w.state),['open','cancelled','cancelled']);
});

test('report sends retain only the last tower capabilities overnight', () => {
	const run = {caps:new Map([['controller',{at:0,features:['tower.wait','report.v1','operate/1']} ]])};
	const sender = new HolderSend({now:()=>5*hour,runs:()=>new Map([['team',run]])} as never);
	assert.deepEqual(sender.capsFor('team','controller'),[]);
	assert.deepEqual(sender.capsFor('team','controller',true),['tower.wait','report.v1']);
});

test('a refusal travels as declined even to an old box, never approval or escalation', async t => {
	const states:string[]=[];
	const r=rig(t,false,{caps:()=>['tower.wait','tower.standing','tower.approval'],send:async (_,q)=>{states.push(q.wait!.state);return {ok:true};}}); r.seat(); await r.take('approval');
	await assert.rejects(r.router.act('beta','L1@w1','escalated'));
	await r.router.act('beta','L1@w1','declined','No'); assert.equal(states.at(-1),'declined');
});

test('notices lapse without a card; a new overdue question and a vacancy have independent warnings',async t=>{
	const r=rig(t), leave=r.seat(); await r.take('notice'); r.step(5*hour); await r.router.tick(); assert.equal(r.cards().length,0);
	r.step(20*hour); await r.router.tick(); assert.equal(r.entries()[0]?.state,'expired');
	for(let i=1;i<=2;i++) {await r.take(); r.step(5*hour); await r.router.tick(); await r.router.tick(); assert.equal(r.cards().length,1);assert.match(r.cards()[0]!.card!.happened,new RegExp(`${i} box`));}
	updateMemory(r.slot,'w1',Date.now(),m=>{m.entries[0]!.state='resolved';});await r.router.tick();assert.equal(r.cards().length,1);
	await r.take();r.step(5*hour);await r.router.tick();assert.equal(r.cards().length,2);
	leave(); await r.router.tick(); await r.router.tick(); r.step(3*hour); await r.router.tick(); await r.router.tick(); assert.equal(r.cards().length,3);
});

test('a closed arrival workspace keeps its ledger and the duty answers from its own tower',async t=>{
	let ws=['w1','w2']; const r=rig(t,false,{workspaces:()=>ws}); r.seat(); await r.take(); ws=['w2'];
	r.step(5*hour); await r.router.tick(); assert.equal((await r.router.boxes('beta')).length,1); assert.equal(r.posts.length,2);
	await r.router.act('beta','L1@w1','done','ok'); assert.equal(r.sends.at(-1),'w2'); assert.equal(r.entries()[0]?.state,'done');
});

test('overflow notes and a closing answer retried after one missed post stay with the asker', async t=>{
	const to:string[]=[]; let fail=false;
	const r=rig(t,false,{post:async(_,ids)=>{if(fail){fail=false;return false;}to.push(...ids);return true;}}); r.seat(); const wire='a'.repeat(32);
	r.router.sent('w1',{wait:wire,device:'box',team:'team',label:'box',short:'peer',raiser:{id:'alpha',name:'alpha'},owner:'',what:'my wait',plain:false,kind:'question'});
	for(let i=0;i<5;i++) await r.router.take({team:'team',from:'box',fromShort:'peer',fromLabel:'l',text:'note',wait:{id:String(i).repeat(32),state:'open',kind:'notice',owner:'',what:'note',handle:'',re:wire}} as InboxItem,'w1');
	fail=true; await r.router.take({team:'team',from:'box',fromShort:'peer',fromLabel:'l',text:'answer',wait:{id:wire,state:'done',owner:'',what:'x',handle:''}} as InboxItem,'w1'); await r.router.tick();
	assert.deepEqual(to,Array(6).fill('alpha'));
});

test('a reboot does not withdraw a question; its raiser can still cancel',async t=>{
	const r=rig(t); const wire='a'.repeat(32);
	r.router.sent('w1',{wait:wire,device:'controller',team:'team',label:'c',short:'c',raiser:{id:'absent',name:'absent'},owner:'',what:'choose',plain:false,kind:'question',report:true});
	for(let i=0;i<3;i++) await r.router.tick(); assert.equal(r.entries()[0]?.state,'open');
	await r.router.cancel('absent','controller',wire); assert.equal(r.entries()[0]?.state,'cancelled');
});

test('a confirmed wrap withdraws the report even with an empty broker',async t=>{
	const r=rig(t,false,{net:async()=>({sessions:[],ps:[]})});
	r.router.sent('w1',{wait:'b'.repeat(32),device:'controller',team:'team',label:'c',short:'c',raiser:{id:'alpha',name:'alpha'},owner:'',what:'choose',plain:false,kind:'question',report:true});
	await setWrapEnd(r.root,'alpha',true); await r.router.tick(); assert.equal(r.entries()[0]?.state,'cancelled');
});

test('a todo riding a car remains a known open target',async t=>{
	const r=rig(t); const resolve=parkResolver(r.root,Date.now(),[],()=>({holder:'alpha',where:{is:'rides'}} as never));
	assert.equal((await resolve('todo:t_abcdefghij')).knownOpen,true);
});

test('a future release is known only for a tracked app and environment',async t=>{
	const r=rig(t); await recordRelease(r.root,{link:'release:demo/web@1',at:Date.now(),workspace:'w1',from:{id:'alpha',name:'alpha'}}); await settleReleases(r.root,Date.now());
	const check=async (l:string)=>(await claimsReply({slot:r.slot,cars:()=>[]},{cmd:'park-links',box:true,sessions:['alpha'],links:[l]} as never))?.refusal;
	assert.ok(await check('release:demo/other@2')); assert.equal(await check('release:demo/web@2'),undefined);
});

test('a full list does not abort a sweep or lose the warning',async t=>{
	const r=rig(t); r.seat(); await r.take();
	updateMemory(r.slot,'w1',Date.now(),m=>{for(let i=0;i<MEM.wait;i++) addCardWait(m,Date.now(),'x',{ok:true,card:{type:'action',lang:'en',happened:'h'+i,do:'d'+i,after:'a'},from:'self'},undefined,false);});
	r.step(5*hour); await r.router.tick(); await r.router.tick(); assert.equal(loadMemory(r.slot,'w2').memory.entries.length,1);
});

const answer = (r: ReturnType<typeof rig>) => r.router.escalate('w1', { team: 'team', device: 'box', label: 'box', short: 'peer', what: 'secret-topic', kind: 'wait', text: 'the answer', fallbackReply: true, expects: false, lead: true });
test('an answer from a box: the duty main gets, reads and closes it as before, and however long it waits it makes no card', async t => {
	const r = rig(t); r.seat(); await answer(r);
	assert.deepEqual([r.posts.map(p => p.to), r.entries()[0]!.kind, r.entries()[0]!.dutyId], [[['beta']], 'reply', 'beta']);
	for (let i = 0; i < 6; i++) { r.step(hour); await r.router.tick(); }
	assert.deepEqual([r.cards().length, r.entries()[0]!.state], [0, 'told']);
	assert.deepEqual((await r.router.boxes('beta')).map(w => w.id), ['L1@w1']);
	await assert.rejects(r.router.act('alpha', 'L1', 'done'));
	await r.router.act('beta', 'L1@w1', 'done');
	assert.equal(r.entries()[0]!.state, 'done');
});
test('an answer told to a duty main that left goes on after two looks: to a standing main, else to the tower; never to a card', async t => {
	for (const standing of [true, false]) {
		const notices: string[] = [], r = rig(t, standing, { notify: (_ws, text) => (notices.push(text), true) }), leave = r.seat();
		await answer(r); leave();
		await r.router.tick();
		assert.equal(r.entries()[0]!.toldTo?.[0]?.id, 'beta', 'one look is no proof');
		for (let i = 0; i < 4; i++) { r.step(hour); await r.router.tick(); }
		assert.deepEqual([r.cards().length, notices.length, r.entries()[0]!.state, r.posts.at(-1)!.to], standing ? [0, 0, 'told', ['alpha']] : [0, 1, 'done', ['beta']]);
	}
});
test('one look that misses the duty main, or shows nobody, sends an answer nowhere: the duty main has it at the next', async t => {
	const none = { sessions: [] as never, ps: [] as never };
	for (const look of ['blank', 'partial'] as const) for (const told of [false, true]) {
		let odd = !told; const notices: string[] = [];
		const all = ['alpha','beta'].map(id => ({ id, name: id, herdrLocation: { paneId: id } })), ps = ['alpha','beta'].map(id => ({ pane_id: id, workspace_id: id === 'alpha' ? 'w1' : 'w2', tokens: { sb_role: 'main', sb_duty: id === 'beta' ? 'standing' : 'coordinator' } }));
		const r = rig(t, false, { notify: (_ws, text) => (notices.push(text), true), net: async () => !odd ? { sessions: all as never, ps: ps as never } : look === 'blank' ? none : { sessions: all.slice(0, 1) as never, ps: ps.slice(0, 1) as never } });
		r.seat(); await answer(r);
		if (told) { odd = true; await r.router.tick(); if (look === 'blank') await r.router.tick(); }
		odd = false; await r.router.tick();
		assert.deepEqual([look, told, notices.length, r.entries()[0]!.state, r.entries()[0]!.toldTo?.[0]?.id], [look, told, 0, 'told', 'beta']);
	}
});
test('an empty seat: a question from a box still makes the one card, and an answer beside it is not counted', async t => {
	const r = rig(t, false, { notify: () => false }); await r.take(); await answer(r);
	r.step(3*hour); await r.router.tick();
	assert.equal(r.cards().length, 1);
	assert.match(r.cards()[0]!.card!.happened, /\b1 box matters wait/);
});
test('one missed look keeps the duty claim',async t=>{
	const r=rig(t,true);const leave=r.seat();await r.take();await r.router.act('beta','L1@w1','taken');leave();await r.router.tick();r.seat();await r.router.tick();
	assert.equal(r.entries()[0]?.state,'taken');assert.equal(r.posts.length,1);
});

test('sleep does not count toward the two-hour reminder or the four-hour card', async t => {
	const r = rig(t); r.seat(); await r.take(); r.step(hour); r.sleep(6*hour); await r.router.tick();
	assert.equal(r.posts.length, 1); assert.equal(r.cards().length, 0);
	r.step(hour); await r.router.tick(); await r.router.tick(); assert.equal(r.posts.length, 2);
	r.step(2*hour); await r.router.tick(); await r.router.tick(); assert.equal(r.cards().length, 1);
	assert.doesNotMatch(JSON.stringify(r.cards()), /secret/);
});

test('on a box, a wait for one main it may reach goes to that main in its own workspace; for another it stays where it arrived', async t => {
	const r = rig(t, false, { unattended: () => true, box: () => false, report: id => id === 'gamma' });
	const at = (ws: string) => readWaits(r.slot, ws).entries.map(w => [w.owner, w.toldTo?.map(m => m.name)]);
	await r.take('', 'mac', 'gamma');
	assert.deepEqual([at('w1'), at('w2')], [[], [['gamma', ['gamma']]]]);
	await r.take('', 'mac', 'beta');
	assert.deepEqual(at('w1').map(([owner]) => owner), ['beta'], 'a main this device may not reach keeps the old way');
	await r.take('', 'mac', 'alpha');
	assert.deepEqual(at('w1').at(-1), ['alpha', ['alpha']], 'an owner where it arrived is told there');
	const lost = (owner: string, id: string) => r.router.take({ team: 'team', from: 'mac', fromShort: 'mac', fromLabel: 'mac', text: 'x', wait: { id: id.repeat(32), state: 'open', owner, what: 'x', handle: '' } } as InboxItem, undefined);
	assert.equal(await lost('gamma', 'a'), true, 'no tower serves the project: it still reaches its main');
	assert.deepEqual(at('w2').at(-1), ['gamma', ['gamma']]);
	assert.equal(await lost('beta', 'b'), false, 'a main it may not reach leaves it to the holder, as before');
});
