import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {boxWorld} from './box-world.ts';
import {runPool} from '../src/pool/cli.ts';
import {reserveTicket} from '../src/pool/tickets.ts';
import {devicePool} from '../src/pool/store.ts';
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
 assert.match(await sample(),/empty/);now+=hour;assert.equal(script('ci-shard'),0);assert.doesNotMatch(await sample(),/drain/);
});
test('no local tracker claims, revivals or away wakes during the drain; at expiry a free main wakes',async()=>{
 const dir=root(),calls:string[]=[];mark(dir);
 assert.match(JSON.stringify(reserveTicket(dir,{session:'a',cwd:dir,ticket:'TEST-1',now:at})),/drain.*1970/);
 for(let i=0;i<=60;i++)await nightLook(dir,{device:'mac',capable:true,now:at+i*60000,rows:[{id:'a',handle:'a',open:false,free:true},...(i<60?[{id:'b',handle:'b',open:true,free:false,death:'k',restart:true}]:[])],revive:async()=>{calls.push('revive');},tell:async()=>{calls.push(String(i));return true;}});
 assert.deepEqual(calls,['60']);
});
