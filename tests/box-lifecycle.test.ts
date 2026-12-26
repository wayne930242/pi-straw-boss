import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createPoolBox,NoTowerYet,type PoolBoxDeps} from '../src/server/poolbox.ts';
import {createPoolWatch} from '../src/server/poolwatch.ts';
import {createPoolLink} from '../src/pool/away.ts';
import {recordPath} from '../src/roles.ts';
import {registerPoolFence} from '../src/pool/fence.ts';
import {handOnClaims} from '../src/pool/lineage.ts';
import {claimFile,findItem,putItem,returnItem,updateItem} from '../src/pool/store.ts';
import {applyGive} from '../src/pool/give.ts';
import {type PoolWire,encodePool,decodePool,homeTake,receivedItem,targetTake,pushed,pushBody} from '../src/link/pool.ts';
import type {Item} from '../src/pool/rule.ts';
const min=60000,id='p_abcdefghij',pushId='c'.repeat(32),result={branch:'none',sha:'none',review:'checked',open:'',results:'red'};
function rig(to='alpha'){
 const dir=mkdtempSync(join(tmpdir(),'give-life-')),mac=join(dir,'desk'),project=join(dir,'repo');mkdirSync(project);mkdirSync(mac);
 let now=Date.now(),no:string|undefined,offline=false,tower=true;
 const news:string[]=[],messages:PoolWire[]=[],mains=['alpha','beta'];
 const post:Item={v:1,id,project:join(mac,'repo'),state:'open',kind:'once',task:{subject:'test'},history:[],runs:0,device:{to:'box',give:{to,brief:'check'}},posted:{at:now,by:'session:duty'}};mkdirSync(post.project);
 const head={pushId,item:id},peer={team:'t',label:'box',device:'box',now,pushId};
 putItem(mac,post.project,id,()=>homeTake(pushed(post,peer),{...head,op:'ack'},'box',now).item);
 putItem(dir,project,id,()=>targetTake(receivedItem(pushBody(post),{...peer,item:id,device:'desk',project}),{...head,op:'confirm'},'desk',now).item);
 const key=findItem(dir,id)!.key,item=()=>findItem(dir,id)!.item,desk=()=>findItem(mac,id)!.item;
 const d:PoolBoxDeps={stateDir:dir,now:()=>now,log(){},checkReceived:()=>no,reports:()=>({box:'box',facts:mains.map(session=>({role:'main',session,name:session})),cwd:()=>project,allowed:()=>true,tell:async(_,s)=>{news.push(s);return 'delivered';}}),send:async(_,__,raw)=>{if(offline)throw Error('asleep');const m=decodePool(encodePool(raw));messages.push(m);updateItem(mac,findItem(mac,id)!.key,id,undefined,x=>'round' in m?applyGive(x,m,'box',now):homeTake(x,m,'box',now).item);},open:async w=>{if(!tower)throw new NoTowerYet('not up');return {main:w.claim.id};}};
 const listeners=new Map<string,((v:unknown)=>void)[]>();const events={on:(e:string,f:(v:unknown)=>void)=>listeners.set(e,[...listeners.get(e)??[],f]),emit:(e:string,v:unknown)=>listeners.get(e)?.forEach(f=>f(v))};
 registerPoolFence({pi:{events},cfg:{now:d.now,cwd:()=>project},guiDir:dir,me:()=>mains[0],s:{}} as never);
 return {dir,project,key,news,messages,mains,item,desk,tick:()=>createPoolBox(d).tick(),step:(n:number)=>now+=n*min,now:d.now,refuse:(s:string)=>no=s,sleep:(s:boolean)=>offline=s,tower:(up:boolean)=>tower=up,
 begin:()=>updateItem(dir,key,id,1,x=>({...x,claim:{...x.claim!,imported:now},from:{...x.from!,begun:now}})),
 change:(status:string)=>events.emit('todo:changed',{sessionId:mains[0],tasks:[{id:1,uid:item().claim!.uid,status,subject:'test',metadata:{pool:{key,item:id,claim:1},report:result}}]})};
}
test('reload, staggered reboot and sleep: only a continuous 15-minute absence ends a give',async()=>{
 for(const claimed of [false,true]){const w=rig();if(claimed){await w.tick();w.begin();w.step(300);}w.mains.shift();await w.tick();w.step(14);await w.tick();assert.notEqual(w.item().state,'dropped');w.mains.unshift('alpha');await w.tick();assert.equal(w.item().state,'claimed');w.mains.shift();w.step(20);await w.tick();assert.equal(w.item().state,'claimed');w.step(15);await w.tick();assert.equal(w.item().state,'dropped');assert.equal(w.desk().state,'open');assert.equal(w.messages.filter(m=>m.op==='refuse').length,1);}
});
for(const how of ['return','delete','lost trust'] as const)test(`${how} does not re-claim; seat and main each hear once after retry`,async()=>{
 const w=rig();await w.tick();w.begin();await w.tick();w.news.length=0;w.sleep(true);
 if(how==='return')returnItem(w.dir,w.key,id,{n:1,now:w.now(),why:'wrong project'});else if(how==='delete')w.change('deleted');else w.refuse('lost trust');
 await w.tick();w.sleep(false);await w.tick();await w.tick();assert.equal(w.item().state,'dropped');assert.equal(w.desk().state,'open');assert.equal(w.news.length,1);assert.equal(w.messages.filter(m=>m.op==='refuse').length,1);
 const reason=how==='delete'?'deleted':how==='return'?'wrong project':'lost trust';assert.ok(w.desk().history.at(-1)?.why?.includes(reason));assert.ok(w.news[0]?.includes(reason));
});
test('holds only refuse unclaimed gives; finished survives absence and retry',async()=>{
 const fresh=rig();fresh.refuse('this computer is held by another controller');await fresh.tick();assert.equal(fresh.item().state,'dropped');assert.equal(fresh.news.length,0);assert.equal(fresh.messages[0]?.op,'refuse');
 const w=rig();await w.tick();w.begin();w.refuse('this computer is held by another controller');await w.tick();assert.equal(w.item().state,'claimed');w.change('completed');w.mains.shift();w.sleep(true);await w.tick();w.step(60);w.sleep(false);await w.tick();await w.tick();assert.equal(w.desk().away?.finished?.results,'red');assert.equal(w.messages.filter(m=>m.op==='finished').length,1);
});
test('rotation before or after import keeps one move and a landing produces a finish',async()=>{
 for(const imported of [false,true]){const w=rig();await w.tick();if(imported)w.begin();handOnClaims(w.dir,'alpha','next',w.now());w.mains[0]='next';assert.equal(w.item().claim?.by,'next');if(!imported)assert.equal(JSON.parse(readFileSync(claimFile(w.dir,w.key,id,1),'utf8')).to,'next');
 w.begin();updateItem(w.dir,w.key,id,1,x=>({...x,claim:{...x.claim!,cars:['car:abcdef1234567']}}));w.step(180);
 const watch=createPoolWatch({stateDir:w.dir,now:w.now,log(){},live:()=>new Set(['next']),fate:()=>({is:'landed',at:w.now()-60*min}),slips:()=>[],cwdOf:()=>w.project,tell:async()=>true,tellTower:async()=>true,checkReceived:()=>undefined,budget:()=>9} as never);
 await watch.tick(w.mains.map(session=>({session,name:session,role:'main',workspace:'w',state:'idle',workers:[]})),[],undefined);await w.tick();assert.ok(w.desk().away?.finished);assert.equal(w.item().state,'claimed');}
});
test('a completed ledger copy repairs a busy-store miss, only once while its holder is live',async()=>{
 const w=rig();await w.tick();w.begin();await w.tick();const file=join(w.dir,'2026-12-02T00-00-00-000Z_alpha.jsonl');mkdirSync(join(w.dir,'roles'),{recursive:true});writeFileSync(recordPath(w.dir,file),JSON.stringify({role:'main',file,pane:'w:p',tab:'w:t',workspace:'w',at:1}));
 const task={id:1,subject:'test',status:'completed',metadata:{pool:{key:w.key,item:id,claim:1},report:result}};
 writeFileSync(file,JSON.stringify({type:'custom',customType:'todo/v1',data:{v:1,nextId:2,tasks:[task]}})+'\n');
 const watch=createPoolWatch({stateDir:w.dir,now:w.now,log(){},live:()=>new Set(w.mains),slips:()=>[],cwdOf:()=>w.project,tell:async()=>true,tellTower:async()=>true,budget:()=>9} as never);
 for(let i=0;i<2;i++){await watch.tick([],[]);await w.tick();}
 assert.equal(w.desk().away?.finished?.results,'red');assert.equal(w.messages.filter(m=>m.op==='finished').length,1);
});
test('withdraw is fenced, not a refusal; duplicate cancel tells the main once',async()=>{
 const w=rig();await w.tick();w.begin();await w.tick();w.news.length=0;
 const sink=createPoolLink({stateDir:w.dir,now:w.now,log(){},project:()=>w.project,giveAllowed:()=>true});
 for(let i=0;i<2;i++){sink.take({team:'t',from:'desk',fromLabel:'duty',fromAttended:true,level:'dispatch',message:{op:'cancel',item:id,pushId}});await w.tick();}
 assert.equal(w.item().state,'dropped');assert.equal(w.news.length,1);assert.match(w.news[0]!,/withdr|took it back/);assert.deepEqual(w.messages.map(m=>m.op),['begun']);
});
test('a wrap without successor ends the claim; no hold or absence removes finished work',async()=>{
 const w=rig();await w.tick();w.begin();await w.tick();const file=join(w.dir,'2026-12-02T00-00-00-000Z_alpha.jsonl');mkdirSync(join(w.dir,'roles'),{recursive:true});writeFileSync(recordPath(w.dir,file),JSON.stringify({role:'main',file,pane:'w:p',tab:'w:t',workspace:'w',at:1,wrapped:w.now()}));w.mains.shift();await w.tick();assert.equal(w.item().state,'dropped');assert.match(w.desk().history.at(-1)!.why!,/closed/);
});
test('one reminder and a retryable tower startup',async()=>{
 const w=rig();for(let i=0;i<12;i++){await w.tick();w.step(11);}assert.equal(w.news.length,2);
 const fresh=rig('new');writeFileSync(join(fresh.dir,'config.json'),JSON.stringify({workers:{models:['small']}}));fresh.tower(false);await fresh.tick();assert.equal(fresh.item().state,'open');fresh.tower(true);await fresh.tick();assert.equal(fresh.item().claim?.n,1);
 const timeout=rig('new');writeFileSync(join(timeout.dir,'config.json'),JSON.stringify({workers:{models:['small']}}));timeout.tower(false);await timeout.tick();timeout.step(15);await timeout.tick();assert.equal(timeout.item().state,'dropped');assert.equal(timeout.messages[0]?.op,'refuse');
});
