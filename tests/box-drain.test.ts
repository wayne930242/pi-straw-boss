import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {boxWorld} from './box-world.ts';
import {runPool} from '../src/pool/cli.ts';
import {reserveTicket} from '../src/pool/tickets.ts';
import {devicePool,postItem,claimItem,poolKey,poolDir} from '../src/pool/store.ts';
import {boxSampler} from '../src/server/boxreports.ts';
import {writeDevice,joinCaps} from '../src/capacity.ts';
import {reportList,parseReports} from '../src/link/reports.ts';
import {slotOf} from '../src/server/record.ts';
import {nightLook,nightHead,receiveNight,nightState,flushRules} from '../src/server/boxnight.ts';
import * as night from '../src/server/boxnight.ts';
import * as gates from '../src/pool/night.ts';
test('one start table: exact expiry, hold, freeze, pause, pickup switch and local models',()=>{
 for(const [facts,why] of [[{},undefined],[{until:10},undefined],[{until:11,held:true},/drain until|draining until/],[{held:true},/held/],[{frozen:true},/frozen/],[{paused:true},/paused/],[{pickup:false},/tower-mode/],[{model:'a'},/workers.models/],[{model:'a',models:['ab']},/workers.models/],[{model:'a',models:['a']},undefined]] as const){
  const reason=gates.startRefusal({now:10,...facts});if(why)assert.match(reason!,why);else assert.equal(reason,undefined);
 }
});
import {saveReportMarks} from '../src/server/boxnotice.ts';
import {encodePool,decodePool,type PoolWire} from '../src/link/pool.ts';
const hour=3600000,at=1000,root=()=>mkdtempSync(join(tmpdir(),'drain-'));
const ask=(until=at+4*hour,start=at):PoolWire=>({...nightHead(),op:'drain',at:start,until});
const incoming=(message:PoolWire)=>({message,team:'t',from:'mac',fromAttended:true,fromLabel:'desk',level:'dispatch' as const,sentAt:at});
const mark=(dir:string)=>saveReportMarks(join(dir,'capacity'),{night:{clocks:{},received:[],sent:[],drain:{device:'mac',at,until:at+hour}}});
test('only the attended dispatch delegate drains, and replay never extends, or undoes a release',()=>{
 const dir=root(),start=decodePool(encodePool(ask())),m=incoming(start);
 for(const [delegate,fromAttended,level] of [[false,true,'dispatch'],[true,false,'dispatch'],[true,true,'reply']] as const){
  assert.deepEqual(receiveNight(dir,{...m,fromAttended,level},delegate,false,at),[]);assert.equal(nightState(dir).drain,undefined);
 }
 assert.throws(()=>decodePool(encodePool(ask(at+4*hour+1))),/drain/);
 const got=receiveNight(dir,m,true,false,at)[0]!;assert.equal(decodePool(encodePool(got)).op,'got');
 assert.equal(nightState(dir).drain?.until,at+4*hour);
 receiveNight(dir,m,true,false,at+hour);assert.equal(nightState(dir).drain?.until,at+4*hour);
 receiveNight(dir,incoming(ask(at+5*hour,at+hour)),true,false,at+hour);assert.equal(nightState(dir).drain?.until,at+5*hour);
 receiveNight(dir,incoming(ask(0,at+hour+1)),true,false,at+hour+1);receiveNight(dir,m,true,false,at+hour+2);assert.equal(nightState(dir).drain?.until,0);
});
test('a queued drain survives restart, retries alongside the rule and stops on receipt',async()=>{
 const dir=root(),box=root(),sent:PoolWire[]=[],send=async(_:string,__:string,m:PoolWire)=>{sent.push(decodePool(encodePool(m)));};
 await night.queueRule(dir,'t','box','only docs',at,send);
 await night.queueDrain(dir,'t','box','4h',at,send);
 await assert.rejects(night.queueDrain(dir,'t','box','241m',at,send),/4 hours/);
 await assert.rejects(night.queueDrain(dir,'t','box',undefined,at,send),/until/);
 await flushRules(dir,at+hour,send);assert.deepEqual(sent.map(m=>m.op),['rule','drain','rule','drain']);
 const got=receiveNight(box,incoming(sent[3]!),true,false,at+hour)[0]!;
 receiveNight(dir,{...incoming(got),from:'box',fromAttended:false},false,true,at+hour);
 await flushRules(dir,at+2*hour,send);assert.equal(sent.length,5);assert.equal(sent.at(-1)?.op,'rule');
 await night.queueDrain(dir,'t','box','now',at+2*hour,send);assert.equal(sent.at(-1)?.op,'drain');
});
test('draining keeps capacity accounting but wakes no main with idle work',async()=>{
 const {w,make,pass}=boxWorld({unattended:true,budget:4}),at=w.clock.now();
 saveReportMarks(w.dir,{night:{clocks:{},received:[],sent:[],drain:{device:'mac',at,until:at+hour}}});
 const watch=make(),ready=()=>w.cap('s-a',[{id:1}]);await pass(watch,59,ready);
 assert.equal(w.row?.ready,1);assert.deepEqual(w.told,[]);await pass(watch,2,ready);assert.ok(w.told.length);
});
import {lineOf} from '../src/lines.ts';
import {changed,join as joinLine,start} from '../src/lineops.ts';
import {writeRun} from '../src/jobs/ledger.ts';
test('a drain holds new command turns and joined offers, but lets the holder finish',async()=>{
 const dir=root();let now=at;const line=lineOf(dir,'lab',{},()=>now),by={session:'main',pid:process.pid,owns:(id:string)=>id==='main'};
 const req={what:'gate',key:'a',session:by.session,est:{low:60000,high:120000},cap:300000,tier:'normal' as const,head:''};
 const held=line.enter(req)!.try().turn!;assert.ok(held);mark(dir);held.end('done');
 const run=line.enter({...req,key:'b'})!,turn=run.try().turn;if(turn)turn.end('done');assert.ok(!turn);assert.match(line.look().pause?.why??'',/draining until .*1970/);run.leave();
 const joined=await changed(line,t=>joinLine(t,'lab',{...req,key:'c'},by,now));assert.match(joined.text,/draining until/);
 const take=()=>changed(line,t=>start(t,'lab',by,joined.id,now));assert.equal((await take()).started,false);now+=hour;assert.equal((await take()).started,true);
});
import {capTasksOf,capOfTodos,openOf,writeCap} from '../src/capacity.ts';
import {parseTurn} from '../src/server/turnargs.ts';
for(const who of ['child at give','child at ticket','main at own todo','pending'])test(`a drain lets begun work finish: ${who}`,()=>{
 const dir=root(),child=who.startsWith('child'),session='main',runs=child?['run-1']:[];
 const snap={v:1,nextId:2,tasks:[{id:1,subject:'test',status:who==='pending'?'pending':'in_progress',...(child&&{owner:'kid'})}]},tasks=capTasksOf(snap);
 writeCap(join(dir,'capacity'),{v:1,session,updated:at,...capOfTodos(tasks,snap),...openOf(tasks,snap),runs});
 if(who==='child at give'){
  const item=postItem(dir,{project:dir,task:{subject:'work'},by:'link:desk',now:at});
  claimItem(dir,poolKey(dir).key,item.id,{by:session,now:at});
 }
 if(who==='child at ticket')assert.ok(!('refusal' in reserveTicket(dir,{session,cwd:dir,ticket:'TEST-4',now:at})));
 mark(dir);const asked=parseTurn('run',['--line','lab','--what','suite','--est','2m','--cap','10m','--','npm','test'],child?{PI_INTERCOM_SESSION_ID:'kid',PI_SUBAGENT_ID:'run-1'}:{PI_INTERCOM_SESSION_ID:session},at,dir);
 assert.ok(typeof asked==='object');assert.equal(asked.req.session,child?'run-1':session);
 const run=lineOf(dir,'lab',{},()=>at+60000).enter(asked.req)!;
 const turn=run.try().turn;assert.equal(!!turn,who!=='pending');if(turn)turn.end('done');else run.leave();
});
test('an unreadable ticket claim cannot break a drained line',()=>{
 const dir=root(),key=poolKey(dir).key,line=lineOf(dir,'lab',{},()=>at+1);
 const req={what:'gate',key:'test',session:'live',est:{low:60000,high:120000},cap:300000,tier:'normal' as const,head:''};
 const running=line.enter(req)!.try().turn!;
 assert.ok(!('refusal' in reserveTicket(dir,{session:'old',cwd:dir,ticket:'TEST-5',now:at})));
 writeFileSync(join(poolDir(dir,key),'tickets','test-5.json'),'{');
 assert.ok(!('refusal' in reserveTicket(dir,{session:'begun',cwd:dir,ticket:'TEST-6',now:at})));mark(dir);
 const fresh=line.enter({...req,key:'new',session:'new'})!;assert.ok(!fresh.try().turn);running.end('done');assert.equal(line.look().holders.length,0);fresh.leave();
 const turn=line.enter({...req,key:'good',session:'begun'})!.try().turn;assert.ok(turn,'a readable ticket in the same pool still counts');turn.end('done');
});
test('a waiting new command cannot hold up a begun task on the same drained line',async()=>{
 const dir=root(),line=lineOf(dir,'lab',{},()=>at+1),req={what:'gate',key:'test',session:'new',est:{low:60000,high:120000},cap:300000,tier:'normal' as const,head:''};mark(dir);
 writeCap(join(dir,'capacity'),{v:1,session:'begun',updated:at,doing:[{todo:1,owner:'begun',points:1}],ready:[],open:1});
 const waiting=line.enter(req)!,running=line.enter({...req,session:'begun',key:'old'})!;
 assert.ok(!waiting.try().turn);const turn=running.try().turn;assert.ok(turn);turn.end('done');assert.ok(!waiting.try().turn);waiting.leave();
});
for(const kind of ['ticket','pool','night'])test(`a prior ${kind} claim can join and run after a drain starts`,async()=>{
 const dir=root(),session='begun',line=lineOf(dir,'lab',{},()=>at+1);
 if(kind==='ticket')assert.ok(!('refusal' in reserveTicket(dir,{session,cwd:dir,ticket:'TEST-3',now:at-1})));
 if(kind==='pool'){
  const it=postItem(dir,{project:dir,task:{subject:'run'},by:'other',now:at-1});
  claimItem(dir,poolKey(dir).key,it.id,{by:session,now:at-1});
 }
 if(kind==='night')writeCap(join(dir,'capacity'),{v:1,session,updated:at,doing:[],ready:[],open:1,tickets:[{todo:1,id:'TEST-3',status:'in_progress',since:at-1}]});
 mark(dir);const req={what:'test',session,key:'test',est:{low:60000,high:120000},cap:300000,tier:'normal' as const,head:''},by={session,pid:process.pid,owns:(s:string)=>s===session};
 const id=await changed(line,t=>joinLine(t,'lab',req,by,at+1).id);
 assert.ok(await changed(line,t=>start(t,'lab',by,id,at+1).started));
});
test('empty needs a fresh look and counts evidence and tower runs, not idle todos',async()=>{
 const dir=root(),slot=slotOf(dir,{HOME:dir}),cap=join(dir,'capacity');let runs=0;
 receiveNight(dir,incoming(ask(at+hour,at-100)),true,false,at);
 const sampler=boxSampler(slot,'1',()=>at+1,undefined,undefined,()=>runs);
 const sample=async()=>sampler('box','mac',[],[],()=>true,async()=>true,new Set());
 const row=joinCaps({mains:[],caps:[],cores:4,load1:0,unattended:true,now:at});writeDevice(cap,row);assert.equal((await sample())?.empty,false);
 const facts=[{session:'main',name:'test',workspace:'w',role:'main' as const,state:'idle' as const,paneStatus:'idle',workers:[]}];
 const caps=[{v:1 as const,session:'main',updated:at+1,doing:[],ready:[{todo:1,points:1}],open:1,todos:[{id:1,subject:'open'}]}];
 writeDevice(cap,joinCaps({mains:facts,caps,cores:4,load1:0,unattended:true,now:at+1}));
 const idle=await sampler('box','mac',facts,[],()=>true,async()=>true,new Set());assert.ok(idle?.empty);assert.match(reportList('lab',idle,at+1),/1 idle with todos/);
 const waitingFacts=facts.map(f=>({...f,places:[{queue:'line' as const,line:'lab',at:'waiting' as const,since:at}]}));
 writeDevice(cap,joinCaps({mains:waitingFacts,caps,cores:4,load1:0,unattended:true,now:at+1}));
 const waiting=await sampler('box','mac',waitingFacts,[],()=>true,async()=>true,new Set());assert.ok(waiting?.empty,'a waiting place alone is not running');runs=1;assert.equal((await sample())?.empty,false);runs=0;
 writeRun(dir,{v:1,id:'a'.repeat(32),kind:'evidence',team:'t',from:'desk',fromLabel:'desk',request:{kind:'evidence',name:'q',query:'test',why:'check',tier:'normal',by:'worker'},sentAt:at,at,state:'running'});
 const p=await sample();assert.equal(p?.jobs,1);assert.equal(p?.empty,false);
});
test('remote gates and CI shards count until done, cannot start during a drain, can renew and finish',async()=>{
 const dir=root(),slot=slotOf(dir,{HOME:dir}),project=join(dir,'repo');mkdirSync(project);let now=at,out='';
 const run=(...args:string[])=>runPool(args,{stateDir:dir,out:s=>out=s,err:s=>out=s,now:()=>now});
 const script=(name:string)=>run('run','--label',name,'--project',project,'--subject',name,'--points','1','--pid',String(process.pid));
 const sample=async()=>{writeDevice(join(dir,'capacity'),joinCaps({mains:[],caps:[],cores:4,load1:0,unattended:true,now}));const p=await boxSampler(slot,'1',()=>now)('box','mac',[],[],()=>true,async()=>true,new Set());return reportList('lab',parseReports(JSON.stringify(p)),now);};
 assert.equal(script('remote-gate'),0);const first=JSON.parse(out);assert.equal(script('ci-shard'),0);const second=JSON.parse(out);mark(dir);
 const before=await sample();assert.match(before,/2 jobs/);assert.doesNotMatch(before,/empty/);assert.match(before,/drain.*1970/);
 for(const name of ['remote-gate','ci-shard']){assert.equal(script(name),1);assert.match(out,/drain.*1970/);}
 assert.equal(devicePool(dir)?.length,2);
 for(const job of [first,second])for(const op of ['renew','done'])assert.equal(run(op,'--item',job.item,'--claim',String(job.claim)),0);
 now++;assert.match(await sample(),/empty/);now+=hour;assert.equal(script('ci-shard'),0);assert.doesNotMatch(await sample(),/drain/);
});
test('no local tracker claims, revivals or away wakes during the drain; at expiry a free main wakes',async()=>{
 const dir=root(),calls:string[]=[];mark(dir);
 assert.match(JSON.stringify(reserveTicket(dir,{session:'a',cwd:dir,ticket:'TEST-1',now:at})),/drain.*1970/);
 for(let i=0;i<=60;i++)await nightLook(dir,{device:'mac',capable:true,now:at+i*60000,rows:[{id:'a',handle:'a',open:false,free:true},...(i<60?[{id:'b',handle:'b',open:true,free:false,death:'k',restart:true}]:[])],revive:async()=>{calls.push('revive');},tell:async()=>{calls.push(String(i));return true;}});
 assert.deepEqual(calls,['60']);
});
