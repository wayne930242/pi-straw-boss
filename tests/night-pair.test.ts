import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ledgerList} from '../src/forkimport.ts';
import {boxLedger} from './box-ledger.ts';
import {capTasksOf,capOfTodos,openOf,writeCap,writeDevice,readCaps,joinCaps,type MainFacts} from '../src/capacity.ts';
import {ticketIndex} from '../src/ticketindex.ts';
import {todosOf} from '../src/items.ts';
import {slotOf} from '../src/server/record.ts';
import {boxLook} from '../src/server/boxlook.ts';
import {nightState,receiveNight,sendSelf,flushRules,queueRule} from '../src/server/boxnight.ts';
import {handleOf} from '../src/server/unitstop.ts';
import {decodePool,encodePool,homeTake,pushed,type PoolWire} from '../src/link/pool.ts';
import {writeHold} from '../src/hold.ts';
import {createPoolLink} from '../src/pool/away.ts';
import {putItem} from '../src/pool/store.ts';
import {seatReporter} from '../src/server/seatdigest.ts';
const minute=60000,tmp=()=>mkdtempSync(join(tmpdir(),'pair-')),begin=Date.parse('2026-12-26T01:00:00Z');
const delivered=(message:PoolWire,from:string)=>({message:decodePool(encodePool(message)),team:'t',from,fromLabel:from,fromAttended:from==='mac',level:'dispatch'});
interface Snapshot {v:number;tasks:{id:number;subject:string}[]}
const latest=(l:Awaited<ReturnType<typeof boxLedger>>):Snapshot=>({v:1,tasks:(ledgerList(l.branch())?.tasks??[]) as Snapshot['tasks']});
async function ledgerStates(dir:string,session:string){
 const l=await boxLedger(dir,dir,session,()=>begin);
 if(session==='waiter')await l.execute({action:'create',subject:'ask duty',waitsOn:'wait:abcdef123456'});
 if(session==='given')await l.execute({action:'create',subject:'given item',metadata:{ticket:'LAB-90'}});
 const free=latest(l),states=new Map<string,Snapshot>();
 for(const ticket of ['LAB-1','LAB-2','LAB-3']){
  const result=await l.execute({action:'create',subject:ticket,metadata:{ticket:ticket.toLowerCase()}});
  const working=latest(l);assert.ok(working.tasks.some(t=>t.subject===ticket),JSON.stringify({result,working}));states.set(ticket,working);
  await l.execute({action:'update',id:working.tasks.find(t=>t.subject===ticket)!.id,status:'completed'});
  states.set(ticket+'-done',latest(l));
 }
 return {snapshot:free,states};
}
async function box(device:string,other:string,send:(from:string,m:PoolWire)=>void=()=>{}){
 const dir=tmp(),slot=slotOf(dir,{HOME:dir}),cap=join(dir,'capacity');mkdirSync(cap,{recursive:true});
 let now=begin,allow=true,heard=0;const wakes:string[]=[],facts:MainFacts[]=[],ledgers=new Map<string,Awaited<ReturnType<typeof ledgerStates>>>();
 const h={deviceId:device,resolveTeammate:()=>({ok:true,team:'t'}),lastHeard:()=>heard,reportDelegate:()=>true,capsFor:()=>['report.v1'],policyOf:()=>({share:'status'}),boxPeers:()=>[other],sendPool:async(_:string,to:string,m:PoolWire)=>{if(to==='mac')send(device,m);}};
 const make=()=>boxLook(slot,()=>now,async()=>allow);let look=make();
 for(const session of ['waiter','integrator','given','empty']){
  const ledgerDir=join(dir,session);mkdirSync(ledgerDir);ledgers.set(session,await ledgerStates(ledgerDir,session));
  facts.push({session,role:'main',workspace:'w',state:'idle',name:session,duty:session==='integrator'?'integrator':'coordinator',workers:[],worked:begin});
 }
 return {dir,device,wakes,ledgers,now:()=>now,restart:()=>{look=make();},allow:(x:boolean)=>allow=x,hear:()=>heard=now,
 async tick(){
  for(const [session,l] of ledgers){
   const {snapshot}=l;
   const list=capTasksOf(snapshot);if(session==='waiter')assert.ok(list.some(t=>t.subject==='ask duty'));
   writeCap(cap,{v:1,session,updated:now,...capOfTodos(list,snapshot),...openOf(list,snapshot),tickets:ticketIndex.build(todosOf(snapshot)??[],[],now)});
  }
  writeDevice(cap,joinCaps({mains:facts,caps:readCaps(cap,now,true),budget:2,load1:0,cores:8,unattended:true,now}));
  const count=wakes.length;
  await look(h as never,'mac',facts,undefined,()=>true,async id=>{assert.ok(['waiter','empty'].includes(id));wakes.push(id);return 'delivered';});
  now+=minute;assert.ok(wakes.length<=count+1);return wakes[count];
 }};
}
test('eight hours, real waiting ledger, two boxes, staggered pickup, a restart and a late ticket',async()=>{
 const inbox:{message:PoolWire;from:string}[]=[],send=(from:string,message:PoolWire)=>{inbox.push({message,from});};
 const pair=[await box('a','b',send),await box('b','a',send)],mac=tmp(),taken=new Set<string>(),stock=['LAB-1','LAB-2'],jobs=new Map<string,{until:number;main:string;ticket:string}>();let doubles=0;
 for(let i=0;i<480;i++){
  if(i===240)for(const b of pair)b.restart();if(i===355)stock.push('LAB-3');
  for(const b of pair){
   for(const [key,prev] of jobs)if(key.startsWith(b.device+':')&&i>=prev.until){const l=b.ledgers.get(prev.main)!;l.snapshot=l.states.get(prev.ticket+'-done')!;jobs.delete(key);}
   const id=await b.tick();if(!id)continue;
   if(b.wakes.length===1)assert.equal(i,b.device==='a'?5:6);
   const ticket=stock.shift();if(!ticket)continue;
   if(taken.has(ticket))doubles++;taken.add(ticket);
   await sendSelf(b.dir,'t','mac',handleOf(b.device,id),ticket,b.now(),async(_,__,message)=>{inbox.push({message,from:b.device});});
   const l=b.ledgers.get(id)!;l.snapshot=l.states.get(ticket)!;
   jobs.set(`${b.device}:${id}`,{main:id,until:i+3,ticket});
  }
 }
 assert.equal(jobs.size,0);assert.equal(stock.length,0);assert.equal(doubles,0);assert.equal(taken.size,3);
 for(const {message,from} of inbox){const receipt=receiveNight(mac,delivered(message,from),false,true,begin+480*minute)[0]!;receiveNight(pair.find(b=>b.device===from)!.dir,delivered(receipt,'mac'),true,false,begin+480*minute);}
 assert.equal(nightState(mac).received.filter(x=>x.message.ended).length,3);assert.ok(pair.every(b=>!nightState(b.dir).sent.length));
 const post=seatReporter(mac),summaries:string[]=[],acks:(()=>void)[]=[];
 for(const b of pair){
  const id=b.device==='a'?'p_aaaaaaaaaa':'p_bbbbbbbbbb';
  const pushId=b.device.repeat(32),project=join(mac,'repo');mkdirSync(project,{recursive:true});
  putItem(mac,project,id,()=>homeTake(pushed({id,state:'open',project,kind:'once',v:1,runs:0,posted:{by:'session:duty',at:begin},task:{subject:'review'},history:[],device:{to:b.device,give:{to:'given',brief:'check'}}},{team:'t',device:b.device,now:begin,label:b.device,pushId}),{op:'ack',pushId,item:id},b.device,begin).item);
  const sink=createPoolLink({stateDir:mac,now:b.now,log(){},project:()=>project});
  for(let k=0;k<2;k++)assert.equal(sink.take(delivered({op:'finished',item:id,pushId,round:1,report:{branch:'none',sha:'none',results:'pass',review:'yes',open:''}},b.device))[0]?.op,'got');
 }
 for(let pass=0;pass<2;pass++){
  const lines:string[]=[];
  for(const b of pair)await post('seat',b.now(),{device:b.device,label:b.device,at:b.now(),reports:{sb:'current',points:0,rows:[],more:0}},undefined,(line,ack)=>{lines.push(line);acks.push(ack);});
  if(lines.length)summaries.push(lines.join('\n'));
  for(const ack of acks.splice(0))ack();
 }
 assert.equal(summaries.length,1);const summary=summaries[0]!;assert.equal(summary.match(/finished/g)?.length,2);
 // Two eligible mains per box: five empty searches each (5, 65, 185, 305, 425), plus three claims.
 assert.deepEqual(pair.map(b=>b.wakes.length),[12,11]);
 console.log('night',pair.map(b=>b.wakes.length),taken.size,doubles,summaries.length,summary.match(/finished/g)?.length);
});
test('a hold or disabled pickup prevents a wake; after release a waiting main can pick',async()=>{
 const b=await box('a','b');b.allow(false);for(let i=0;i<8;i++)await b.tick();assert.equal(b.wakes.length,0);b.allow(true);
 writeHold(join(b.dir,'capacity'),{v:1,at:b.now(),held:{team:'t',device:'mac',label:'m',short:'m',by:'desk',byName:'desk',since:b.now()}});await b.tick();assert.equal(b.wakes.length,0);
 writeHold(join(b.dir,'capacity'),{v:1,at:b.now()});await b.tick();assert.equal(b.wakes.length,1);
});
test('a rule waits on disk for the addressed device and stops on its receipt',async()=>{
 const dir=tmp(),b=tmp();let count=0;
 await queueRule(dir,'t','b','docs',0,async()=>{throw Error('offline');});
 for(const at of [minute,10*minute,20*minute])await flushRules(dir,at,async(_,__,m)=>{count++;const got=receiveNight(b,delivered(m,'mac'),true,false,at)[0]!;receiveNight(dir,delivered(got,'b'),false,true,at);});
 assert.equal(count,1);assert.equal(nightState(b).rule?.text,'docs');assert.equal(nightState(dir).rules?.[0]?.got,true);
});
test('earlier device wins the same shared-account claim and the loser never releases at the tracker',async()=>{
 const a=tmp(),b=tmp(),main='a'.repeat(16),notice:string[]=[];
 for(const dir of [a,b])await sendSelf(dir,'t','mac',main,'LAB-4',1,async()=>{},false,[],'me');
 const x=nightState(a).sent[0]!.message,y=nightState(b).sent[0]!.message;
 for(const [dir,box,from,m] of [[a,'a','b',y],[b,'b','a',x]] as const)receiveNight(dir,delivered(m,from),false,false,2,{box,tell:(_,text)=>notice.push(text)});
 assert.ok(!nightState(a).sent[0]?.message.ended);assert.equal(nightState(b).sent[0]?.message.ended,true);assert.equal(notice.length,1);assert.match(notice[0]!,/Do not release/);
});
