import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {createLinkWaits,readWaits} from '../src/server/linkwaits.ts';
import {slotOf} from '../src/server/record.ts';
import {loadMemory} from '../src/server/towermemory.ts';
import {towerDir} from '../src/server/towerstore.ts';
import {takeLock} from '../src/server/trainlock.ts';
import {waitList} from '../src/server/waitlist.ts';
import {opener} from '../src/opener.ts';
import {claimItem,putItem,findItem} from '../src/pool/store.ts';
import {World} from './fakes.ts';
import {boxRecord} from '../src/seat.ts';
import {giveOf} from '../src/pool/give.ts';
const hour=3600000;
function rig(t: TestContext, live:()=>string[],read:()=>string=()=> 'ok') {
	const root = mkdtempSync(join(tmpdir(), 'duty-')), slot = slotOf(root, { HOME: root }); t.after(() => rmSync(root, { recursive: true, force: true }));
	let now = Date.now(), seq = 0; const posts:any[]=[];
	const router = createLinkWaits({ slot, now: () => now, log() {}, locale: () => 'en', workspaces: live, deviceId: () => 'local', selfLabel: () => 'local', caps: () => ['tower.wait','tower.standing'], box: (_:any, d:any) => d === 'box',
		net: async () => {if(read()==='failed')throw Error('net unavailable'); return { sessions: (read()==='partial'?[]:['beta']).map(id => ({ id, name: id, herdrLocation: { paneId: id } })), ps: ['beta'].map(id => ({ pane_id: id, workspace_id: 'w2', tokens: {sb_role: 'main', sb_duty: 'standing'} })) };},
		post: async (_:any,to:any,x:any)=>(posts.push([to,x]),true), send: async () => ({ ok: true }) } as never);
	const lock = takeLock(join(root,'boxes','local'),'main',{train:'beta',step:0});assert.ok(lock.ok);
	const take = () => router.take({ team:'team', from:'box', fromShort:'peer', fromLabel:'l', text:'x', wait:{ id:(++seq).toString(16).padStart(32,'0'), state:'open', kind:'question', owner:'', what:'t', handle:'' } } as never, 'w1');
	return { slot, router, take, posts, step:(ms:number)=>{now+=ms;}, now:()=>now, cards:(ws:string)=>loadMemory(slot,ws).memory.entries.map((e:any)=>[e.state,e.card?.happened]) };
}
for(const gap of ['reload','failed','partial'])test(`open warning survives ${gap} until a complete reading`,async t=>{
 let read='ok';const r=rig(t,()=>['w1','w2'],()=>read);await r.take();r.step(5*hour);await r.router.tick();assert.equal(r.cards('w1')[0][0],'open');
 const seat=boxRecord(r.slot.stateDir);read=gap;if(gap==='reload')seat.write({...seat.read(),heir:'beta',until:r.now()+60000});await r.router.tick();assert.equal(r.cards('w1')[0][0],'open');
 answer(r,1);await r.router.tick();assert.equal(r.cards('w1')[0][0],'open');read='ok';r.step(hour);await r.router.tick();assert.equal(r.cards('w1')[0][0],'resolved');assert.equal(readWaits(r.slot,'w1').entries[0]?.boxWarned,undefined);
 await r.take();r.step(5*hour);await r.router.tick();assert.equal(r.cards('w1').filter((c:string[])=>c[0]==='open').length,1);
});
test('an unreadable ledger stops only closures, not reminders or new warnings',async t=>{
 const r=rig(t,()=>['w1','w2','w3']);await r.take();await r.router.tick();r.posts.length=0;
 const dir=towerDir(r.slot,'w3'),file=join(dir,'linkwaits.json');mkdirSync(dir,{recursive:true});writeFileSync(file,'{');
 r.step(5*hour);await r.router.tick();assert.equal(r.posts.length,1);assert.equal(r.cards('w1')[0][0],'open');
 answer(r,1);await r.router.tick();assert.equal(r.cards('w1')[0][0],'open');rmSync(file);await r.router.tick();assert.equal(r.cards('w1')[0][0],'resolved');
});
for(const seated of [true,false])test(`vacancy warning closes when ${seated?'a duty sits down':'the last question ends'}`,async t=>{
 let read='partial';const r=rig(t,()=>['w1','w2'],()=>read);await r.take();r.step(5*hour);await r.router.tick();assert.equal(r.cards('w1')[0][0],'open');
 if(seated)read='ok';else answer(r,1);await r.router.tick();assert.equal(r.cards('w1')[0][0],'resolved');assert.equal(r.cards('w1').filter((c:string[])=>c[0]==='open').length,Number(seated));
});
test('C1 the workspace of the open card closes; more questions become overdue',async t=>{
	let live=['w1','w2'];const r=rig(t,()=>live);await r.take();r.step(5*hour);await r.router.tick();assert.equal(r.cards('w1').length,1);
	live=['w2'];await r.take();await r.take();r.step(5*hour);await r.router.tick();await r.router.tick();assert.equal(r.cards('w2').filter((c:string[])=>c[0]==='open').length,1);
	assert.ok(waitList({slot:r.slot,now:r.now,locale:'en',auto:()=>undefined} as never,[{workspace:'w2',label:'w2',id:'t2'}] as never,undefined).towers.some((x:any)=>x.waits.length));
});
function answer(r:any,n:number){const walk=(d:string):string[]=>readdirSync(d).flatMap(x=>{const p=join(d,x);return statSync(p).isDirectory()?walk(p):[p];});
	for(const file of walk(r.slot.stateDir)){let j:any;try{j=JSON.parse(readFileSync(file,'utf8'));}catch{continue;}const e=Array.isArray(j.entries)&&j.entries.find((x:any)=>x.n===n&&x.dir==='in');if(e){e.state='done';writeFileSync(file,JSON.stringify(j));}}}
test('C2 the duty answers after the card came',async t=>{const r=rig(t,()=>['w1','w2']);await r.take();r.step(5*hour);await r.router.tick();assert.equal(r.cards('w1').length,1);
	answer(r,1);await r.router.tick();assert.ok(r.cards('w1').every((c:string[])=>c[0]!=='open')); });
test('C3 to:new twice from the one duty',async t=>{
	const world=new World();t.after(()=>world.stopAll());const folder=join(mkdtempSync(join(tmpdir(),'n-')),'app');mkdirSync(folder);
	world.herdr.addTab('wA:t7','tower','wA:p7');world.herdr.onAgentStart=(pane:any,args:any)=>void world.agent({id:args[args.indexOf('--session-id')+1]!,name:'main',pane:pane.pane_id,env:{STRAW_BOSS_ROLE:'main'}}).start();
	const o=opener({run:world.herdr.runFor('wA:p7'),sleep:(ms:number)=>new Promise(r=>setTimeout(r,Math.min(ms,2))),workspaceId:'wA',cwd:'/w/alpha',sessions:()=>world.broker.sessionList(),send:async()=>({status:'sent'}),tower:()=>({id:'tower-wA',name:'t'}),stateDir:world.stateDir,workerPanes:()=>new Set()} as never);
	const plan=(id:string,brief:string)=>{putItem(world.stateDir,folder,id,()=>({v:1,id,project:folder,kind:'once',task:{subject:'s'},posted:{by:'link:dev123',at:Date.now()},state:'open',runs:0,history:[],from:{team:'t',device:'dev123',label:'mac',pushId:'1'.repeat(32),at:1,confirmed:1,give:giveOf({to:'new',brief})}}) as never);
		const key=findItem(world.stateDir,id)!.key,sid=crypto.randomUUID(),got=claimItem(world.stateDir,key,id,{by:sid,give:'1'.repeat(32),now:Date.now(),opening:Date.now()+9e5,checkReceived:()=>undefined}) as any;return {...got,id:sid,key};};
	for(const [id,brief] of [['p_aaaaaaaaaa','one'],['p_bbbbbbbbbb','two'],['p_cccccccccc','one']] as const){const p=plan(id,brief);
		const x=await o({request:brief,sender:'link:dev123',peer:{id:'link:dev123',label:'mac',short:'dev123'},duty:'coordinator',poolClaim:p,label:undefined,model:'prov/small'} as never);assert.equal(x.main,p.id);assert.ok(!x.repeated);}
});
