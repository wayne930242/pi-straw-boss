import {test} from 'node:test';
import {mkdtempSync,mkdirSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {giveTick,type GiveDeps} from '../src/server/gives.ts';
import {claimFile,findItem,putItem,updateItem} from '../src/pool/store.ts';
import {queueDrain} from '../src/server/boxnight.ts';
import {giveTurns,grantReady} from '../src/server/giveturn.ts';
import {decide,sendDecision} from '../src/server/giveverdict.ts';
import type {PoolBoxDeps} from '../src/server/poolbox.ts';
import type {LinkHolder} from '../src/link/holder.ts';
import assert from 'node:assert/strict';
import {giveOf,finishOf,reportCloseRefusal,giveRefusal,applyGive,verdictFor} from '../src/pool/give.ts';
import {encodePool,decodePool,pushed,receivedItem,targetTake,homeTake,pushBody,type PoolWire} from '../src/link/pool.ts';
import {poolCap} from '../src/pool/cap.ts';
import type {Item} from '../src/pool/rule.ts';
const request={device:'lab',to:'checks',brief:'run checks',what:'checks',points:2,check:'test'};
test('disk-backed give resumes a claim, reports a red end once and imports the next round from a new move file',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'give-')),project=join(dir,'repo'),pushId='3'.repeat(32),id='p_abcdefghij';mkdirSync(project);
 const give=giveOf({...request,files:[{name:'notes.txt',text:'fixture'}]});
 const initial=receivedItem({give,repo:'repo',task:{subject:'checks'},posted:{at:1}},{item:id,pushId,team:'t',device:'desk',project,label:'desk',now:2});
 putItem(dir,project,id,()=>({...initial,from:{...initial.from!,confirmed:3}}));
 const sent:PoolWire[]=[],box:GiveDeps={box:'lab',facts:[{session:'s',name:'checks',role:'main'}],cwd:()=>project,allowed:()=>true,tell:async()=> 'delivered'};
 const deps:PoolBoxDeps={stateDir:dir,now:()=>1000,log(){},checkReceived:()=>undefined,reports:()=>box,send:async(_,__,m)=>{sent.push(roundtrip(m));},open:async()=>{throw Error('unexpected open');}};
 const read=()=>findItem(dir,id)!,tick=()=>giveTick(deps,read().item,async(_,why)=>assert.fail(why));
 await tick();await tick();const {key,item}=read();assert.equal(item.claim?.n,1);assert.equal(item.claim?.by,'s');
 const path=join(dir,'give-files',id,pushId,'notes.txt');assert.equal(statSync(path).mode&0o777,0o400);assert.equal(readFileSync(path,'utf8'),'fixture');
 updateItem(dir,key,id,1,x=>({...x,claim:{...x.claim!,imported:5},from:{...x.from!,begun:6}}));await tick();await tick();
 updateItem(dir,key,id,1,x=>({...x,from:{...x.from!,finished:result}}));await tick();await tick();assert.deepEqual(sent.map(m=>m.op),['begun','finished']);
 const back:PoolWire={op:'verdict',decision:'return',item:id,pushId,round:1,why:'verify output'};
 for(let i=0;i<2;i++){updateItem(dir,key,id,undefined,x=>applyGive(x,back,'desk',9));await tick();}
 assert.equal(read().item.claim?.n,2);const task=(n:number)=>JSON.parse(readFileSync(claimFile(dir,key,id,n),'utf8')).tasks[0];assert.notEqual(task(1).uid,task(2).uid);assert.match(task(2).description,/verify output/);
});
test('a give waits in the existing controller line, then one grant starts it and a result frees the line',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'give-line-')),project=join(dir,'repo'),id='p_abcdefghij';mkdirSync(project);
 const g=giveOf({...request,line:'fixture',est:'1-2m',cap:'3m'}),it:Item={v:1,id,state:'sent',project,kind:'once',posted:{by:'desk',at:1},task:{subject:'check'},runs:0,history:[],device:{to:'lab',give:g},away:{team:'t',device:'lab',label:'lab',pushId:'a'.repeat(32),at:1,acked:2,give:g,round:1}};
 putItem(dir,project,id,()=>it);const sent:PoolWire[]=[],h={sendPool:async(_t:string,_d:string,m:PoolWire)=>{sent.push(roundtrip(m));}} as unknown as LinkHolder;
 let until=Date.now()+7200000;const now=()=>Date.now(),tick=()=>giveTurns(dir,now,h,device=>grantReady({device:'lab',at:now(),reports:{drain:until}},device,now()));
 await tick();assert.equal(sent.length,0);until=0;
 await queueDrain(dir,'t','lab','2h',now(),async()=>{});await tick();assert.equal(sent.length,0,'a pending drain holds new work before the box reports it');
 await queueDrain(dir,'t','lab','now',now()+1,async()=>{});await tick();await tick();assert.deepEqual(sent.map(m=>m.op),['grant']);
 const {key}=findItem(dir,id)!;updateItem(dir,key,id,undefined,x=>({...x,away:{...x.away!,finished:result}}));await tick();assert.equal(sent.length,1);
 const queued=decide(dir,id,'return','check again');
 await assert.rejects(sendDecision(dir,queued,{sendPool:async()=>{throw Error('lost');}},now),/lost/);
 assert.throws(()=>decide(dir,id,'accept'),/already queued/);
 await sendDecision(dir,findItem(dir,id)!.item,h,now);assert.equal(findItem(dir,id)!.item.away?.round,2);
 await sendDecision(dir,queued,h,now);assert.equal(findItem(dir,id)!.item.away?.round,2);
 updateItem(dir,key,id,undefined,x=>({...x,away:{...x.away!,finished:result}}));await sendDecision(dir,decide(dir,id,'accept'),h,now);assert.equal(findItem(dir,id)!.item.state,'done');
});
test('new opens exactly one allowed coordinator for a claim; an unlisted model is refused',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'give-new-')),project=join(dir,'fixture');mkdirSync(project);writeFileSync(join(dir,'config.json'),JSON.stringify({workers:{models:['small']}}));
 const opens:string[]=[],refused:string[]=[];
 const deps:PoolBoxDeps={stateDir:dir,now:()=>2000,log(){},checkReceived:()=>undefined,reports:()=>({box:'lab',facts:[],allowed:()=>true,cwd:()=>project,tell:async()=>false}),send:async()=>{},open:async w=>{assert.equal(w.spec.model,'small');opens.push(w.claim.id);return {main:w.claim.id};}};
 for(const [id,model] of [['p_aaaaaaaaaa','small'],['p_bbbbbbbbbb','unknown']] as const){
 const initial=receivedItem({give:giveOf({...request,to:'new',model}),repo:'fixture',task:{subject:'run'},posted:{at:1}},{item:id,pushId:'1'.repeat(32),team:'t',device:'desk',project,label:'desk',now:2});
 putItem(dir,project,id,()=>({...initial,from:{...initial.from!,confirmed:3}}));
 const tick=()=>giveTick(deps,findItem(dir,id)!.item,async(_,why)=>{refused.push(why);});await tick();if(model==='small')await tick();
 }
 assert.equal(opens.length,1);assert.match(refused.join(' '),/workers.models/);
});
const result={branch:'none',sha:'none',review:'checked',open:'',results:'test failed'};
const roundtrip=(m:PoolWire)=>decodePool(encodePool(m));
const crash=<T>(v:T):T=>JSON.parse(JSON.stringify(v));
test('a restart at every give boundary preserves the round; a duplicate return creates only one next round',()=>{
 const id='p_abcdefghij',pushId='1'.repeat(32),head={item:id,pushId};
 const it:Item={v:1,id,state:'open',project:'/repo',kind:'once',posted:{by:'seat',at:10},task:{subject:'checks',points:2},runs:0,history:[],device:{to:'lab',give:giveOf(request)}};
 const push=roundtrip({op:'push',...head,push:pushBody(it)});assert.ok(push.op==='push');
 let home=crash(pushed(it,{team:'t',device:'lab',label:'lab',pushId,now:11}));assert.equal(home.state,'sending');
 let box=crash(receivedItem(push.push,{...head,project:'/repo',team:'t',device:'desk',label:'desk',now:12}));assert.ok(box.from?.give);
 const ack=homeTake(home,roundtrip({...head,op:'ack'}),'lab',13);home=crash(ack.item!);box=crash(targetTake(box,roundtrip(ack.reply!),'desk',14).item!);assert.equal(home.state,'sent');
 box={...box,state:'claimed',claims:1,claim:{by:'alpha',at:15,n:1,uid:'t_abcdefghij',imported:16}};
 assert.equal(poolCap([box],new Set(),17,()=>undefined).held.size,0);
 for(const op of ['begun','finished'] as const){const m=roundtrip({...head,op,round:1,report:op==='finished'?result:undefined});home=crash(applyGive(home,m,'lab',18)!);assert.equal(applyGive(home,m,'lab',19),undefined);assert.equal(home.state,'sent');}
 box=crash({...box,from:{...box.from!,finished:result}});
 const back=roundtrip(verdictFor(home,'return','repair it'));assert.equal(applyGive(box,back,'intruder',20),undefined);box=crash(applyGive(box,back,'desk',20)!);assert.equal(box.state,'open');assert.equal(box.claims,1);assert.match(box.task.description!,/repair it/);assert.equal(applyGive(box,back,'desk',21),undefined);
 const ok=roundtrip({...head,op:'verdict',round:2,decision:'accept'});box=crash({...box,state:'claimed',claim:{by:'alpha',at:22,n:2},from:{...box.from!,finished:result}});assert.equal(applyGive(box,ok,'desk',23)?.state,'done');
});
test('old box, wrong controller, invalid files, missing results and busy close fail before work',()=>{
 assert.match(giveRefusal('desk','desk',false)!,/newer/);assert.match(giveRefusal('other','desk',true)!,/delegate/);
 for(const busy of ['turn','child','dialog','item','car','standing'])assert.ok(reportCloseRefusal({[busy]:true}));assert.equal(reportCloseRefusal({}),undefined);
 assert.throws(()=>giveOf({...request,files:[{name:'large.txt',text:'x'.repeat(65536)}]}),/large.txt/);
 assert.throws(()=>giveOf({...request,files:[{name:'../escape',text:'x'}]}));assert.equal(giveOf({...request,to:'new',model:'small'}).to,'new');
 assert.throws(()=>finishOf({metadata:{report:{...result,results:''}}}),/result/);assert.equal(finishOf({metadata:{report:result}}).results,'test failed');
});
