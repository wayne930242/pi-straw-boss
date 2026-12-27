import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {dismissReport,nightLook,nightState,receiveNight,sendSelf,type NightRow} from '../src/server/boxnight.ts';
import {boxLook,pickupResult} from '../src/server/boxlook.ts';
import {slotOf} from '../src/server/record.ts';
import {handleOf} from '../src/server/unitstop.ts';
import {confirmedIds} from '../src/pool/claimwatch.ts';
import {recordPath} from '../src/roles.ts';
import {encodePool,decodePool} from '../src/link/pool.ts';
import {seatReporter} from '../src/server/seatdigest.ts';
const root=()=>mkdtempSync(join(tmpdir(),'local-')),min=60000,main='a'.repeat(16);
const claim=(d:string,id:string)=>sendSelf(d,'t','mac',id==='first'?main:'b'.repeat(16),'LAB-3',1,async()=>{},false,[],id,'box');
const row={id:'first',handle:main,name:'Amber',open:true,free:false};
const noop=async()=>{};
test('a second main loses immediately but the first main and its heir keep the claim',async()=>{
 const d=root();assert.equal(await claim(d,'first'),true);assert.equal(await claim(d,'second'),false);
 const file=join(d,'sessions','now_first.jsonl'),path=recordPath(d,file);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,JSON.stringify({role:'main',pane:'w:p1',tab:'w:t1',workspace:'w',file,at:1,handedOver:{to:'heir',at:10}}));
 assert.equal(await claim(d,'heir'),true);assert.equal(nightState(d).sent.length,1);
});
test('an unnamed command never takes both new user records',()=>{
 const cmd='for t in $(next); do ttt claim "$t" | tail; done',after=new Set(['LAB-3','LAB-4']);
 assert.deepEqual(confirmedIds(cmd,'',new Set(),after),[]);assert.deepEqual(confirmedIds(cmd,'Local: LAB-3 → in-progress',new Set(),after),['LAB-3']);
});
test('a valid pause is not a tower-mode failure even on exit 1',()=>{
 assert.equal(pickupResult('mode=pause claim=no read=ok board="pause"\n',true),false);
 assert.throws(()=>pickupResult('mode=unknown claim=no read=file board="pause"',true));
 assert.throws(()=>pickupResult('mode=run claim=no read=write board=""',false));
 assert.throws(()=>pickupResult('',true));
});
test('a death row does not keep a claim past fifteen observed minutes',async()=>{
 const d=root();await claim(d,'first');
 for(let i=0;i<=15;i++){
  await nightLook(d,{rows:[{...row,death:'k',stale:true}],now:i*min+1,device:'mac',capable:true,successor:x=>x,tell:async()=>true,revive:noop});
  assert.equal(!!nightState(d).sent[0]?.message.ended,i===15);
 }
 assert.equal(await claim(d,'second'),true);
});
test('a completed todo of an earlier claim does not end a fresh claim',async()=>{
 const d=root();await claim(d,'first');
 await nightLook(d,{rows:[{...row,own:[],completed:['LAB-3']}],now:min,device:'mac',capable:true,tell:async()=>true,revive:noop});
 assert.equal(await claim(d,'second'),false);
});
import {saveReportMarks} from '../src/server/boxnotice.ts';
test('a reboot during a drain keeps the claim and still revives after another server start',async()=>{
 const dir=root(),handle=handleOf('box','first'),slot=slotOf(dir,{HOME:dir});let now=Date.now(),revives=0;
 await sendSelf(dir,'t','mac',handle,'LAB-3',now,noop,false,[],'first','box');
 saveReportMarks(join(dir,'capacity'),{night:{...nightState(dir),last:1,clocks:{[handle]:{id:'first',work:true}},drain:{device:'mac',at:now,until:now+20*min}}});
 const h={deviceId:'box',resolveTeammate:()=>({ok:true,team:'t'}),reportDelegate:()=>true,capsFor:()=>['report.v1'],policyOf:()=>({share:'status'}),lastHeard:()=>now,sendPool:noop};
 const towers={reportDeaths:()=>now<confirmed?[]:[{session:'first',key:'k',record:{role:'main',workspace:'w'},verdict:{state:'dead'}}],reviveReport:async()=>{revives++;}};
 const confirmed=now+3*min;let look=boxLook(slot,()=>now,async()=>true);
 for(let i=0;i<=20;i++,now+=min){if(i===2)look=boxLook(slot,()=>now,async()=>true);await look(h as never,'mac',[],towers as never,()=>true,noop);assert.equal(revives,Number(i===20));assert.ok(!nightState(dir).sent[0]?.message.ended);}
});
for(const state of ['dead','stale'])test(`open todos keep a ${state} main named after failed revives`,async()=>{
 const d=root(),handle=handleOf('box','first');let now=1,tries=0;
 await nightLook(d,{rows:[{...row,handle}],now,device:'mac',capable:true,tell:async()=>true,revive:noop});
 const look=boxLook(slotOf(d,{HOME:d}),()=>now,async()=>true);
 const h={deviceId:'box',resolveTeammate:()=>({ok:true,team:'t'}),reportDelegate:()=>true,capsFor:()=>['report.v1'],policyOf:()=>({share:'status'}),lastHeard:()=>0,sendPool:noop};
 const towers={reportDeaths:()=>[{session:'first',key:'death',record:{role:'main'},verdict:{state}}],reviveReport:async()=>{tries++;throw Error('offline');}};
 for(let i=0;i<45;i++){now+=min;await look(h as never,'mac',[],towers as never,()=>true,noop);}
 assert.equal(tries,state==='dead'?3:0);assert.ok(nightState(d).clocks[handle]?.failed);
 await look(h as never,'mac',[],{reportDeaths:()=>[]} as never,()=>true,noop);assert.ok(nightState(d).clocks[handle]?.failed,'one missing death row must not hide a main with local work');
 await nightLook(d,{rows:[{...row,handle}],now,device:'mac',capable:true,tell:async()=>true,revive:noop});assert.ok(!nightState(d).clocks[handle]?.failed);
});
import {writeCap,writeDevice,joinCaps,type MainFacts} from '../src/capacity.ts';
import {boxSampler} from '../src/server/boxreports.ts';
import {writeHeir} from '../src/carry.ts';
test('a handed-over main left open by a watch gets neither night pickup nor idle notices',async()=>{
 const d=root(),slot=slotOf(d,{HOME:d}),cap=join(d,'capacity'),calls:string[]=[];let now=120*min;
 const h={deviceId:'box',resolveTeammate:()=>({ok:true,team:'t'}),reportDelegate:()=>true,capsFor:()=>['report.v1'],policyOf:()=>({share:'status'}),lastHeard:()=>0,sendPool:noop};
 const facts:MainFacts[]=[{session:'old',name:'old',workspace:'w',role:'main',state:'idle',workers:[],worked:1}];
 const sample=boxSampler(slot,'1',()=>now),look=boxLook(slot,()=>now,async()=>true),tell=async(_:string,text:string)=>{calls.push(text);return 'delivered';};
 writeHeir(d,'old','next',now);
 for(let i=0;i<10;i++,now+=min){const c={v:1 as const,session:'old',updated:now,ready:[],doing:[],open:0};writeCap(cap,c);writeDevice(cap,joinCaps({mains:facts,caps:[c],cores:4,load1:0,budget:3,unattended:true,now}));
 await look(h as never,'mac',facts,undefined,()=>true,tell);const r=await sample('box','mac',facts,[{id:'old'}] as never,()=>true,tell,new Set());assert.equal(r?.rows[0]?.idle,undefined);}
 assert.deepEqual(calls,[]);
});
test('a close ends the naming for this death, not the next one',async()=>{
 const dir=root(),sample=(r:NightRow)=>nightLook(dir,{device:'mac',capable:true,now:1,rows:[r],tell:async()=>true,revive:noop}),dead={...row,death:'death',stale:true};
 await sample(dead);assert.ok(nightState(dir).clocks[main]?.failed);assert.ok(!dismissReport(dir,'other',main));assert.ok(dismissReport(dir,'mac',main));
 await sample(dead);assert.ok(!nightState(dir).clocks[main]?.failed);await sample(row);await sample(dead);assert.ok(nightState(dir).clocks[main]?.failed);
});
test('a stale main disappears from the failed list once its last claim ends',async()=>{
 const d=root(),handle=handleOf('box','first');let now=1;
 await sendSelf(d,'t','mac',handle,'LAB-3',now,noop,false,[],'first','box');
 const look=boxLook(slotOf(d,{HOME:d}),()=>now,async()=>true);
 const h={deviceId:'box',resolveTeammate:()=>({ok:true,team:'t'}),reportDelegate:()=>true,capsFor:()=>['report.v1'],policyOf:()=>({share:'status'}),lastHeard:()=>now,sendPool:noop};
 const towers={reportDeaths:()=>[{session:'first',record:{role:'main'},verdict:{state:'stale'}}]};
 for(let i=0;i<=32;i++,now+=min){
  await look(h as never,'mac',[],towers as never,()=>true,noop);
  if(!i)assert.equal(nightState(d).clocks[handle]?.failed,true);
 }
 assert.equal(nightState(d).clocks[handle]?.failed,false);
});
test('probe at startup and hourly while attended and clear a stale warning',async()=>{
 const dir=root(),asked:number[]=[],logs:string[]=[];
 for(let i=0;i<=120;i++){
  await nightLook(dir,{rows:[],device:'mac',capable:true,now:i*min,heard:i*min,tell:async()=>true,revive:noop,untrusted:i>=70&&i<80?['peer']:[],log:(_,f)=>logs.push(f.message!),pickup:async()=>{asked.push(i);if(i===0)throw Error('bad');return false;}});
  if([60,80].includes(i))assert.equal(nightState(dir).warning,undefined);
 }
 assert.deepEqual(asked,[0,60,120]);assert.deepEqual(logs,['tower-mode missing or failed','Missing dispatch trust for box peer']);
});
test('a lost notice follows a handover until accepted, at most once per five minutes',async()=>{
 const d=root();await claim(d,'first');const calls:string[]=[];
 receiveNight(d,{from:'peer',team:'t',fromAttended:false,fromLabel:'peer',level:'dispatch',message:{op:'self',round:1,item:'p_aaaaaaaaaa',pushId:'e'.repeat(32),main,ticket:'LAB-3',at:0}},false,false,1,{box:'box',tell:id=>{calls.push(id);return false;}});
 for(let i=1;i<=18;i++)await nightLook(d,{rows:[{...row,id:'heir',own:['LAB-3']}],now:i*min+1,heard:i*min,capable:true,device:'mac',tell:async id=>{calls.push(`${i}:${id}`);return i>=10;},successor:()=> 'heir',revive:noop});
 assert.deepEqual(calls,['first','5:heir','10:heir']);
});
test('the peer receipt does not cancel a missed stop, but finishing the local todo does',async()=>{
 const d=root();await claim(d,'first');const first=nightState(d).sent[0]!.message;
 const peer={from:'peer',team:'t',fromAttended:false,fromLabel:'peer',level:'dispatch'};
 receiveNight(d,{...peer,message:{...first,pushId:'e'.repeat(32),at:0}},false,false,1,{box:'box',tell:()=>false});
 receiveNight(d,{...peer,from:'mac',fromAttended:true,message:{op:'got',what:'self',round:2,item:first.item,pushId:first.pushId}},true,false,2);
 assert.equal(nightState(d).sent.length,0);assert.equal(nightState(d).stops?.length,1);
 await nightLook(d,{device:'mac',capable:true,rows:[{...row,completed:['LAB-3']}],now:6*min,revive:noop,tell:async()=>assert.fail('already finished')});
 assert.equal(nightState(d).stops?.length,0);
});
for(const outcome of ['done','gone','unmatched'])test(`report actual end: ${outcome}`,async()=>{
 const d=root();await claim(d,'first');
 for(let i=0;i<=31;i++){
  const rows:NightRow[]=i&&outcome==='gone'?[]:[{...row,own:i||outcome==='unmatched'?[]:['LAB-3'],completed:i&&outcome==='done'?['lab-3']:[]}];
  await nightLook(d,{rows,now:i*min+1,heard:i*min,device:'mac',capable:true,successor:x=>x,tell:async()=>true,revive:noop});
 }
 const message=decodePool(encodePool(nightState(d).sent[0]!.message));assert.ok(message.op==='self'&&message.ended);
 let text='';await seatReporter(root())('desk',40*min,{device:'box',label:'test',at:40*min,reports:{rows:[],sb:'',points:0,more:0}},async s=>{text=s;return true;},undefined,message);
 if(outcome==='done')assert.match(text,/and ended it/);else {assert.match(text,/end unknown/);assert.match(text,/Amber/);assert.match(text,outcome==='gone'?/absent/:/alive/);}
});
for(const state of ['absent','returned','live'])test(`remove a failed revival from the list: ${state}`,async()=>{
 const d=root(),sample=(rows:NightRow[],now:number)=>nightLook(d,{device:'mac',capable:true,now,rows,revive:noop,tell:async()=>true});
 await sample([{...row,death:'k',stale:true}],0);assert.ok(nightState(d).clocks[main]?.failed);
 await sample(state==='absent'?[]:state==='live'?[row]:[{...row,death:'k',open:false}],min);
 assert.ok(!nightState(d).clocks[main]?.failed);
});
