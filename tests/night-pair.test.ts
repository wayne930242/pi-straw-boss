import {test,afterEach} from 'node:test';
import {World} from './fakes.ts';
import {topicsDir,readTopic} from '../src/topic.ts';
import {claimIds} from '../src/pool/night.ts';
import {recordPath} from '../src/roles.ts';
import {writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {ownTicket,untoldClaims} from '../src/server/boxnight.ts';
const worlds:World[]=[];
afterEach(async()=>{for(const w of worlds.splice(0))await w.stopAll();});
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
 if(session==='waiter'){
  await l.execute({action:'create',subject:'ask duty',waitsOn:'wait:abcdef123456'});
  await l.execute({action:'create',subject:'follow up',blockedBy:[1],metadata:{ticket:'OLD-5'}});
 }
 if(session==='given')await l.execute({action:'create',subject:'given item',metadata:{ticket:'LAB-90'}});
 const free=latest(l),states=new Map<string,Snapshot>();
 for(const ticket of Array.from({length:8},(_,i)=>`LAB-${i+1}`)){
  const result=await l.execute({action:'create',subject:ticket,metadata:{ticket:ticket.toLowerCase()}});
  const working=latest(l);assert.ok(working.tasks.some(t=>t.subject===ticket),JSON.stringify({result,working}));states.set(ticket,working);
  await l.execute({action:'update',id:working.tasks.find(t=>t.subject===ticket)!.id,status:'completed'});
  states.set(ticket+'-done',latest(l));
 }
 return {snapshot:free,states};
}
async function box(device:string,other:string,send:(from:string,m:PoolWire,to:string)=>void=()=>{}){
 const world=new World();worlds.push(world);let opened='';world.autoMains({},()=>opened);
 const tower=world.tower('tower-wA','wA:t7','wA:p7');await tower.start();
 const dir=world.stateDir,slot=slotOf(dir,{HOME:dir}),cap=join(dir,'capacity');mkdirSync(cap,{recursive:true});
 let now=begin,allow=true,heard=0;const wakes:string[]=[],facts:MainFacts[]=[],ledgers=new Map<string,Awaited<ReturnType<typeof ledgerStates>>>();
 const h={deviceId:device,resolveTeammate:()=>({ok:true,team:'t'}),lastHeard:()=>heard,reportDelegate:()=>true,capsFor:()=>['report.v1'],policyOf:()=>({share:'status'}),boxPeers:()=>[other],sendPool:async(_:string,to:string,m:PoolWire)=>send(device,m,to)};
 const make=()=>boxLook(slot,()=>now,async()=>allow);let look=make();
 for(const session of ['waiter','integrator','given','empty']){
  opened=session;const sender=`sender-${session}`,p=`wA:p${facts.length+10}`;
  const agent=world.agent({id:sender,name:sender,pane:p,tab:'wA:t1'});await agent.start();await agent.promote();
  await tower.tool('boss_open_main',{request:`Work on ${session}`,sender,label:session});
  assert.equal(readTopic(topicsDir(dir),session)?.why,'opened by the tower');
  const ledgerDir=join(dir,session);mkdirSync(ledgerDir);ledgers.set(session,await ledgerStates(ledgerDir,session));
  facts.push({session,role:'main',workspace:'w',state:'idle',name:session,duty:session==='integrator'?'integrator':'coordinator',workers:[],worked:begin});
 }
 const gone=new Set<string>(),revived:string[]=[];
 return {dir,device,wakes,ledgers,facts,gone,revived,now:()=>now,restart:()=>{look=make();},allow:(x:boolean)=>allow=x,hear:()=>heard=now,
 async tick(){
  for(const [session,l] of ledgers){
   const {snapshot}=l;
   const list=capTasksOf(snapshot);if(session==='waiter')assert.ok(list.some(t=>t.subject==='ask duty'));
   writeCap(cap,{v:1,session,updated:now,...capOfTodos(list,snapshot),...openOf(list,snapshot),tickets:ticketIndex.build(todosOf({...snapshot,nextId:1+Math.max(0,...snapshot.tasks.map(t=>t.id))})!,[],now)});
  }
  const live=facts.filter(f=>!gone.has(f.session));
  writeDevice(cap,joinCaps({mains:live,caps:readCaps(cap,now,true),budget:2,load1:0,cores:8,unattended:true,now}));
  const count=wakes.length;
  const towers={reportDeaths:()=>[...gone].map(session=>({session,record:{role:'main',workspace:'wA'},verdict:{state:'dead'},key:`dead-${session}`})),reviveReport:async(_:string,id:string)=>{revived.push(id);gone.delete(id);}};
  await look(h as never,'mac',live,towers as never,()=>true,async id=>{assert.ok(['waiter','empty','next'].includes(id));wakes.push(id);return 'delivered';});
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
 // Finishing a ticket now clears the pickup delay on the next ledger sample.
 assert.deepEqual(pair.map(b=>b.wakes.length),[19,18]);
 console.log('night',pair.map(b=>b.wakes.length),taken.size,doubles,summaries.length,summary.match(/finished/g)?.length);
});
test('shared account: two independent lists, one-minute exchange, dark wakes, rotation, crash and three returns',async t=>{
 const mac=tmp(),wire:{from:string;message:PoolWire;to:string;due:number}[]=[],post=seatReporter(mac),seen:string[]=[];
 let i=0,claims=0,doubles=0,refused=0,localStops=0,stopped=0,rotated=false,crashed=false;
 const send=(from:string,message:PoolWire,to:string)=>{wire.push({from,to,message:decodePool(encodePool(message)),due:i+1});};
 const pair=[await box('a','b',send),await box('b','a',send)];
 const tickets=[0,0,0,0,230,355,356,400].map((at,n)=>({at,id:`LAB-${n+1}`,done:0,taken:false}));
 type Ticket=typeof tickets[number];
 type Job={id:string;ticket:Ticket;finish:number};
 const jobs=new Map<string,Job[]>(),pending=new Map<string,{id:string;list:Ticket[];due:number}[]>(),overlap=new Set<string>();
 for(const b of pair){jobs.set(b.device,[]);pending.set(b.device,[]);}
 const list=()=>tickets.filter(x=>x.at<=i&&!x.taken&&!x.done);
 t.mock.timers.enable({apis:['setTimeout']});
 for(;i<480;i++){
  const on=i>=150&&i<160||i>=300&&i<312||i>=470;
  for(const w of [...wire]){
   if(w.due>i||w.to==='mac'&&!on)continue;wire.splice(wire.indexOf(w),1);
   const b=pair.find(x=>x.device===w.to),peer=b&&w.from!=='mac'?{box:b.device,tell:(id:string,text:string)=>{
    const busy=jobs.get(b.device)!,j=busy.find(j=>j.id===id&&text.includes(j.ticket.id));if(!j)return false;
    busy.splice(busy.indexOf(j),1);stopped++;b.ledgers.get(id)!.snapshot=b.ledgers.get(id)!.states.get(j.ticket.id+'-done')!;
    pending.get(b.device)!.push({id,list:list(),due:i+1});return true;
   }}:undefined;
   for(const reply of receiveNight(b?.dir??mac,delivered(w.message,w.from),w.from==='mac',!b,begin+i*minute,peer))send(w.to,reply,w.from);
  }
  for(const b of pair){
   const busy=jobs.get(b.device)!,waiting=pending.get(b.device)!,other=b.device==='a'?'b':'a';
   if(on||i%7===0)b.hear();
   if(b.device==='b'&&i===18){
    const j=busy[0]!;assert.ok(j);const old=j.id,file=join(b.dir,'sessions',`2026-12-26T00-00-00-000Z_${old}.jsonl`);
    mkdirSync(dirname(recordPath(b.dir,file)),{recursive:true});writeFileSync(recordPath(b.dir,file),JSON.stringify({role:'main',pane:'w:p1',tab:'w:t1',workspace:'w',file,at:begin,handedOver:{to:'next',at:b.now()}}));
    b.facts.find(f=>f.session===old)!.session='next';b.ledgers.set('next',b.ledgers.get(old)!);b.ledgers.delete(old);j.id='next';rotated=true;
   }
   if(b.device==='a'&&i===20){b.gone.add(busy[0]!.id);crashed=true;}
   for(const j of [...busy])if(i>=j.finish&&!b.gone.has(j.id)){
    assert.equal(++j.ticket.done,1);busy.splice(busy.indexOf(j),1);const l=b.ledgers.get(j.id)!;l.snapshot=l.states.get(j.ticket.id+'-done')!;
   }
   for(const p of [...waiting])if(p.due===i){
    waiting.splice(waiting.indexOf(p),1);
    assert.deepEqual(claimIds('ttt claim LAB-90','❌ Not claimed: LAB-90'),[]);refused++;
    for(const ticket of p.list){
     if(ticket.done||ownTicket(b.dir,ticket.id))continue;
     const [id]=claimIds(`cd work && ttt claim ${ticket.id} | tail -3`,'Next: bun type-check && bun lint');assert.equal(id,ticket.id);
     ticket.taken=true;claims++;
     const result=sendSelf(b.dir,'t','mac',handleOf(b.device,p.id),ticket.id,b.now(),async(_,to,m)=>send(b.device,m,to),on,[other],p.id,b.device,()=>localStops++);
     t.mock.timers.tick(10001);if(!await result)continue;
     const l=b.ledgers.get(p.id)!;l.snapshot=l.states.get(ticket.id)!;busy.push({id:p.id,ticket,finish:i+25});break;
    }
   }
   // A main considering a list has one turn, even if a second prompt arrives.
   const id=await b.tick();if(id&&!waiting.some(p=>p.id===id))waiting.push({id,list:list(),due:i+(b.device==='a'?3:2)});
  }
  for(const x of tickets)if([...jobs.values()].flat().filter(j=>j.ticket===x).length>1){
   assert.ok(!overlap.has(x.id),`${x.id} worked twice at ${i}: ${JSON.stringify([...jobs])}`);overlap.add(x.id);doubles++;
  }
  if(i===18)assert.ok(nightState(pair[1]!.dir).sent.some(r=>r.session==='next'&&!r.message.ended));
  if(on)for(const r of untoldClaims(mac))await post('seat',begin+i*minute,{device:r.device,label:r.device,at:begin+i*minute,reports:{rows:[],sb:'',points:0,more:0}},undefined,(s,ack)=>{seen.push(s);ack();},r.message);
 }
 t.mock.timers.reset();
 console.log('shared night',pair.map(b=>b.wakes.length),{claims,doubles,refused,localStops,stopped,rotated,crashed,done:tickets.filter(x=>x.done).length,told:seen.filter(s=>s.includes('ended')).length});
 assert.ok(rotated&&crashed&&pair[0]!.revived.length===1&&stopped>0&&refused>0);assert.equal(doubles,stopped);assert.ok(localStops>0);
 assert.deepEqual(pair.map(b=>b.wakes.length),[21,23]);
 for(const x of tickets){assert.equal(x.done,1);assert.equal(seen.filter(s=>s.includes(x.id+' ')&&s.includes('ended')).length,1,x.id);}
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
