import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createBoardPanel} from '../src/server/boardpanel.ts';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createPoolBox,NoTowerYet,type PoolBoxDeps} from '../src/server/poolbox.ts';
import {createPoolWatch} from '../src/server/poolwatch.ts';
import {createPoolLink} from '../src/pool/away.ts';
import {recordPath} from '../src/roles.ts';
import {dropPost} from '../src/pool/drop.ts';
import {bossPool} from '../src/pool/boss.ts';
import {done} from '../src/pool/done.ts';
import {giveWorld,boxLedger,deskId,team} from './box-ledger.ts';
import {writeCloseout,closeoutPath} from '../src/closeout.ts';
import {decide,sendDecision} from '../src/server/giveverdict.ts';
import {sendSelf} from '../src/server/boxnight.ts';
import {seatReporter} from '../src/server/seatdigest.ts';
import {handleOf} from '../src/server/unitstop.ts';
import {handOnClaims} from '../src/pool/lineage.ts';
import {claimFile,findItem,putItem,returnItem,updateItem} from '../src/pool/store.ts';
import {applyGive} from '../src/pool/give.ts';
import {type PoolWire,encodePool,decodePool,homeTake,receivedItem,targetTake,pushed,pushBody} from '../src/link/pool.ts';
import type {Item} from '../src/pool/rule.ts';
const min=60000,id='p_abcdefghij',pushId='c'.repeat(32),result={branch:'none',sha:'none',review:'checked',open:'',results:'red'};
function rig(to='alpha'){
 const dir=mkdtempSync(join(tmpdir(),'give-life-')),mac=join(dir,'desk'),project=join(dir,'repo');mkdirSync(project);mkdirSync(mac);
 let now=Date.now(),offline=false,tower=true;
 const news:string[]=[],messages:PoolWire[]=[],mains=['alpha','beta'];
 const env=giveWorld(dir,()=>now,mains);
 const post:Item={v:1,id,project:join(mac,'repo'),state:'open',kind:'once',task:{subject:'test'},history:[],runs:0,device:{to:'box',give:{to,brief:'check'}},posted:{at:now,by:'session:duty'}};mkdirSync(post.project);
 const head={pushId,item:id},peer={team,label:'box',device:'box',now,pushId};
 putItem(mac,post.project,id,()=>homeTake(pushed(post,peer),{...head,op:'ack'},'box',now).item);
 putItem(dir,project,id,()=>targetTake(receivedItem(pushBody(post),{...peer,item:id,device:deskId,project}),{...head,op:'confirm'},deskId,now).item);
 const key=findItem(dir,id)!.key,item=()=>findItem(dir,id)!.item,desk=()=>findItem(mac,id)!.item;
 const d:PoolBoxDeps={stateDir:dir,now:()=>now,log(){},reports:()=>({box:'box',facts:env.facts(),cwd:()=>project,allowed:()=>true,tell:async(_,s)=>{news.push(s);return 'delivered';}}),send:async(_,__,raw)=>{if(offline)throw Error('asleep');const m=decodePool(encodePool(raw));messages.push(m);updateItem(mac,findItem(mac,id)!.key,id,undefined,x=>'round' in m?applyGive(x,m,'box',now):homeTake(x,m,'box',now).item);},open:async w=>{if(!tower)throw new NoTowerYet('not up');return {main:w.claim.id};}};
 const ledgers=new Map<string,Awaited<ReturnType<typeof boxLedger>>>();
 const ledger=async()=>{const by=item().claim!.by;if(!ledgers.has(by))ledgers.set(by,await boxLedger(dir,project,by,d.now));return ledgers.get(by)!;};
 const seat:string[]=[];
 const tick=async()=>{
  await createPoolBox(d).tick();
  if(!offline)await seatReporter(mac)('duty',now,{device:'box',label:'box',at:now,reports:{sb:'1',points:1,more:0,rows:[]}},async text=>{seat.push(text);return true;});
 };
 return {dir,mac,project,key,news,seat,messages,mains,item,desk,...env,tick,deps:d,step:(n:number)=>now+=n*min,now:d.now,sleep:(s:boolean)=>offline=s,tower:(up:boolean)=>tower=up,
 begin:async()=>{await (await ledger()).begin();assert.ok(item().from?.begun,'real ledger imported');},
 change:async(status:string,results='red')=>{const l=await ledger(),n=item().claim!.n;await l.execute(status==='deleted'?{action:'delete',id:n}:{action:'update',id:n,status,metadata:{report:{...result,results}}});}};
}
import {saveReportMarks} from '../src/server/boxnotice.ts';
const drainBox=(w:ReturnType<typeof rig>)=>saveReportMarks(join(w.dir,'capacity'),{night:{clocks:{},received:[],sent:[],drain:{device:deskId,at:w.now(),until:w.now()+min}}});
test('a drain pauses unclaimed and claimed but unbegun gives, not their results',async()=>{
 const w=rig();drainBox(w);await w.tick();assert.equal(w.item().claim,undefined);assert.deepEqual(w.news,[]);
 w.step(1);await w.tick();assert.ok(w.item().claim);drainBox(w);await assert.rejects(w.begin(),/no receipt/);assert.ok(!w.item().from?.begun);
 const manual=await boxLedger(w.dir,w.project,'alpha',w.now);await assert.rejects(manual.execute({action:'import',path:claimFile(w.dir,w.key,id,1),append:true}),/draining until/);
 w.step(1);await w.begin();drainBox(w);await w.tick();assert.ok(w.desk().away?.begun);
});
test('a reboot during a drain does not spend the absent main budget of a begun give',async()=>{
 const w=rig();await w.tick();await w.begin();await w.tick();w.mains.shift();
 saveReportMarks(join(w.dir,'capacity'),{night:{clocks:{},received:[],sent:[],drain:{device:deskId,at:w.now(),until:w.now()+20*min}}});
 for(let i=0;i<20;i++){await w.tick();w.step(1);}w.mains.unshift('alpha');await w.tick();assert.equal(w.item().state,'claimed');assert.ok(w.item().from?.begun);
});
import {switchReport} from '../src/pool/switch.ts';
test('three failed successor starts five minutes apart send one refusal home and leave the original main alone',async()=>{
 const w=rig('new');w.trust('dispatch',['small']);
 updateItem(w.dir,w.key,id,undefined,x=>({...x,from:{...x.from!,give:{...x.from!.give!,model:'small',replaces:'alpha'}}}));
 const kit={guiDir:w.dir,cfg:{env:{},now:w.now},s:{saved:{}},pi:{events:{emit(){}}},me:()=> 'alpha'},ctx={isIdle:()=>true,hasPendingMessages:()=>false};
 const probe={switching:async()=>({busy:[],keys:[],loop:false,monitor:false})},tries:number[]=[];
 for(let i=0;i<20;i++){
  await w.tick();await switchReport(kit as never,ctx as never,()=>deskId,probe as never,async()=>{tries.push(i);throw Error('model unavailable');});w.step(1);
 }
 assert.deepEqual(tries,[0,5,10]);assert.deepEqual(kit.s.saved,{});assert.equal(w.item().state,'dropped');assert.equal(w.messages.filter(x=>x.op==='refuse').length,1);
 assert.equal(w.seat.filter(text=>/three tries.*model unavailable/.test(text)).length,1);
});
test('a switch refuses a standing main before pinning or opening a successor',async()=>{
 const w=rig('new');w.trust('dispatch',['small']);const reports=w.deps.reports!;
 w.deps.reports=()=>{const r=reports(team,deskId)!;return {...r,facts:r.facts.map(f=>({...f,duty:'standing' as const}))};};
 updateItem(w.dir,w.key,id,undefined,x=>({...x,from:{...x.from!,give:{...x.from!.give!,model:'small',replaces:'alpha'}}}));
 await w.tick();await w.tick();assert.equal(w.item().from?.switching,undefined);assert.match(JSON.stringify(w.messages),/standing main/);
});
test('a switch pins one predecessor, follows the handover and never opens a parallel worker',async()=>{
 const w=rig('new');w.trust('dispatch',['small']);
 updateItem(w.dir,w.key,id,undefined,x=>({...x,from:{...x.from!,give:{...x.from!.give!,model:'small',replaces:'alpha'}}}));
 await w.tick();assert.equal(w.item().claim,undefined);assert.equal(w.item().from?.switching?.id,'alpha');
 journal(w,{handedOver:{at:1,to:'next'}});w.mains[0]='next';await w.tick();assert.equal(w.item().claim,undefined,'an unrelated rotation did not switch models');assert.equal(w.item().from?.switching?.id,'next');
 updateItem(w.dir,w.key,id,undefined,x=>({...x,from:{...x.from!,switching:{id:'next',to:'small-main',why:'switched'}}}));w.mains[0]='small-main';await w.tick();assert.equal(w.item().claim?.by,'small-main');await w.begin();
});
function journal(w:ReturnType<typeof rig>,extra:object={},copy?:object){
 const file=join(w.dir,'2026-12-02T00-00-00-000Z_alpha.jsonl');mkdirSync(join(w.dir,'roles'),{recursive:true});writeFileSync(recordPath(w.dir,file),JSON.stringify({role:'main',file,pane:'w:p',tab:'w:t',workspace:'w',at:1,...extra}));
 if(copy)writeFileSync(file,JSON.stringify({type:'custom',customType:'todo/v1',data:{v:1,nextId:2,tasks:[{id:1,uid:w.item().claim?.uid,subject:'test',metadata:{pool:{key:w.key,item:id,claim:1},report:result},...copy}]}})+'\n');return file;
}
for(const to of ['alpha',handleOf('box','alpha')])test(`rotation before claim: successor imports ${to}`,async()=>{const w=rig(to);journal(w,{handedOver:{at:1,to:'next',rotated:true}});w.mains[0]='next';await w.tick();assert.equal(w.item().claim?.by,'next');await w.begin();await w.tick();assert.ok(w.desk().away?.begun);assert.equal(w.news.length,1);assert.match(w.news[0]!,/Given/);assert.deepEqual(w.seat,[]);});
test('reload, staggered reboot and sleep: only a continuous 15-minute absence ends a give',async()=>{
 for(const claimed of [false,true]){const w=rig();if(claimed){await w.tick();await w.begin();w.step(300);}w.mains.shift();await w.tick();w.step(14);await w.tick();assert.notEqual(w.item().state,'dropped');w.mains.unshift('alpha');await w.tick();assert.equal(w.item().state,'claimed');w.mains.shift();w.step(20);await w.tick();assert.equal(w.item().state,'claimed');w.step(3);await w.tick();w.step(480);await w.tick();assert.equal(w.item().state,'claimed');assert.equal(w.news.length,1);assert.deepEqual(w.seat,[]);for(let i=0;i<4;i++){w.step(3);await w.tick();}assert.equal(w.item().state,'dropped');assert.equal(w.desk().state,'open');assert.equal(w.messages.filter(m=>m.op==='refuse').length,1);}
});
for(const how of ['return','delete','lost trust'] as const)test(`${how} does not re-claim; seat and main each hear once after retry`,async()=>{
 const w=rig();await w.tick();await w.begin();await w.tick();w.news.length=0;w.sleep(true);
 if(how==='return')returnItem(w.dir,w.key,id,{n:1,now:w.now(),why:'wrong project'});else if(how==='delete')await w.change('deleted');else w.trust('forward');
 await w.tick();w.sleep(false);await w.tick();await w.tick();assert.equal(w.item().state,'dropped');assert.equal(w.desk().state,'open');assert.equal(w.news.length,1);assert.equal(w.messages.filter(m=>m.op==='refuse').length,1);
 const reason=how==='delete'?'deleted':how==='return'?'wrong project':'needs dispatch';assert.ok(w.desk().history.at(-1)?.why?.includes(reason));assert.ok(w.news[0]?.includes(reason));assert.equal(w.seat.length,1);assert.ok(w.seat[0]?.includes(reason));
});
test('holds only refuse unclaimed gives; finished survives absence and retry',async()=>{
 const fresh=rig();fresh.hold();await fresh.tick();assert.equal(fresh.item().state,'dropped');assert.equal(fresh.news.length,0);assert.equal(fresh.messages[0]?.op,'refuse');
 const w=rig();await w.tick();await w.begin();w.hold();await w.tick();assert.equal(w.item().state,'claimed');await w.change('completed');w.mains.shift();w.sleep(true);await w.tick();w.step(60);w.sleep(false);await w.tick();await w.tick();assert.equal(w.desk().away?.finished?.results,'red');assert.equal(w.messages.filter(m=>m.op==='finished').length,1);
});
test('rotation before or after import keeps one move and a landing produces a finish',async()=>{
 for(const imported of [false,true]){const w=rig();await w.tick();if(imported)await w.begin();handOnClaims(w.dir,'alpha','next',w.now());w.mains[0]='next';assert.equal(w.item().claim?.by,'next');if(!imported)assert.equal(JSON.parse(readFileSync(claimFile(w.dir,w.key,id,1),'utf8')).to,'next');
 if(!imported)await w.begin();updateItem(w.dir,w.key,id,1,x=>({...x,claim:{...x.claim!,cars:['car:abcdef1234567']}}));w.step(180);
 const watch=createPoolWatch({stateDir:w.dir,now:w.now,log(){},live:()=>new Set(['next']),fate:()=>({is:'landed',at:w.now()-60*min}),slips:()=>[],cwdOf:()=>w.project,tell:async()=>true,tellTower:async()=>true,checkReceived:()=>undefined,budget:()=>9} as never);
 await watch.tick(w.mains.map(session=>({session,name:session,role:'main',workspace:'w',state:'idle',workers:[]})),[],undefined);await w.tick();assert.ok(w.desk().away?.finished);assert.equal(w.item().state,'claimed');assert.equal(w.news.length,1);assert.match(w.seat[0]!,/finished .*Landed: car:abcdef/);}
});
test('a completed ledger copy repairs a busy-store miss, only once while its holder is live',async()=>{
 const w=rig();await w.tick();await w.begin();await w.tick();const file=journal(w);
 const task={id:1,subject:'test',status:'completed',metadata:{pool:{key:w.key,item:id,claim:1},report:result}};
 writeFileSync(file,JSON.stringify({type:'custom',customType:'todo/v1',data:{v:1,nextId:2,tasks:[task]}})+'\n');
 const watch=createPoolWatch({stateDir:w.dir,now:w.now,log(){},live:()=>new Set(w.mains),slips:()=>[],cwdOf:()=>w.project,tell:async()=>true,tellTower:async()=>true,budget:()=>9} as never);
 for(let i=0;i<2;i++){await watch.tick([],[]);await w.tick();}
 assert.equal(w.desk().away?.finished?.results,'red');assert.equal(w.messages.filter(m=>m.op==='finished').length,1);
});
test('withdraw is fenced, not a refusal; duplicate cancel tells the main once',async()=>{
 const w=rig();await w.tick();await w.begin();await w.tick();w.news.length=0;
 const sink=createPoolLink({stateDir:w.dir,now:w.now,log(){},project:()=>w.project,giveAllowed:()=>true});
 for(let i=0;i<2;i++){sink.take({team,from:deskId,fromLabel:'duty',fromAttended:true,level:'dispatch',message:{op:'cancel',item:id,pushId}});await w.tick();}
 assert.equal(w.item().state,'dropped');assert.equal(w.news.length,1);assert.match(w.news[0]!,/withdr|took it back/);assert.deepEqual(w.messages.map(m=>m.op),['begun']);
});
test('a wrap without successor ends the claim; no hold or absence removes finished work',async()=>{
 const w=rig();await w.tick();await w.begin();await w.tick();journal(w,{wrapped:w.now()});w.mains.shift();await w.tick();assert.equal(w.item().state,'dropped');assert.match(w.desk().history.at(-1)!.why!,/closed/);
});
const car='car:abcdef1234567';
for(const fate of ['back','unknown','rides','waits','landed'] as const)for(const gone of [false,true])test(`car ${fate}, gone=${gone}: no stale completion`,async()=>{
 const w=rig();await w.tick();await w.begin();await w.tick();updateItem(w.dir,w.key,id,1,x=>({...x,claim:{...x.claim!,cars:[car]}}));
 journal(w,{},fate==='landed'?{status:'in_progress'}:{status:'completed',handedOver:{to:car,line:'rides',at:new Date(w.now()).toISOString()}});if(gone)w.mains.shift();
 const slip={branch:'feat/x',head:car.slice(4),life:{file:{states:[{state:'returned',at:new Date(w.now()).toISOString(),reason:'tests failed'}]}}};
 const watch=createPoolWatch({stateDir:w.dir,now:w.now,log(){},live:()=>new Set(w.mains),slips:()=>[],fate:()=>fate==='unknown'?undefined:{is:fate,at:w.now()-35*min,slip},cwdOf:()=>w.project,tell:async()=>true,tellTower:async()=>true,budget:()=>9} as never);
 await watch.tick(w.facts(),[]);await w.tick();assert.equal(w.desk().away?.finished,undefined);assert.equal(w.messages.filter(m=>m.op==='finished').length,0);assert.ok(!w.seat.some(s=>s.includes('finished')));
 assert.equal(w.item().state,'claimed');
 if(gone){
  for(let minute=0;minute<20;minute++){w.step(1);await watch.tick(w.facts(),[]);await w.tick();}
  if(fate==='rides'||fate==='waits'){assert.equal(w.item().state,'claimed');assert.deepEqual(w.seat,[]);}
  else {assert.equal(w.item().state,'dropped');assert.match(w.seat[0]!,fate==='back'?/came back: .*tests failed/:fate==='unknown'?/check whether it landed/:/absent/);}
 }
});
for(const target of ['alpha',handleOf('box','alpha')])test(`predecessor still listed: ${target} goes to its successor`,async()=>{
 const w=rig(target);journal(w,{handedOver:{at:w.now(),to:'next'}});w.mains.push('next');await w.tick();assert.equal(w.item().claim?.by,'next');await w.begin();await w.tick();assert.ok(w.desk().away?.begun);
});
for(const wrapped of [true,false])test(`landing after tidying the copy, wrapped=${wrapped}`,async()=>{
 const w=rig();await w.tick();await w.begin();await w.tick();updateItem(w.dir,w.key,id,1,x=>({...x,claim:{...x.claim!,cars:[car]}}));journal(w,wrapped?{wrapped:w.now()}:{});w.mains.shift();
 let landed:number|undefined;
 const watch=createPoolWatch({stateDir:w.dir,now:w.now,log(){},live:()=>new Set(w.mains),slips:()=>[],fate:()=>landed?{is:'landed',at:landed}:{is:'rides',at:w.now()},cwdOf:()=>w.project,tell:async()=>true,tellTower:async()=>true,budget:()=>9} as never);
 const minute=async()=>{w.step(1);await watch.tick(w.facts(),[]);await w.tick();assert.equal(w.item().state,'claimed');};
 for(let i=0;i<20;i++)await minute();assert.deepEqual(w.messages.map(m=>m.op),['begun']);landed=w.now();
 for(let i=0;i<31;i++)await minute();assert.match(w.desk().away?.finished?.results??'',/Landed: car:abcdef/);assert.equal(w.seat.length,1);
});
for(const completed of [false,true])test(`a previous car bounced; rework completed=${completed}`,async()=>{
 const w=rig();await w.tick();await w.begin();await w.tick();w.step(2);const at=w.now();
 const slip={from:'alpha',app:'web',branch:'feat/x',head:car.slice(4),tickets:[],todo:w.item().claim!.uid,at,life:{file:{states:[{state:'returned',reason:'tests failed',at:new Date(at).toISOString()}]}}};
 journal(w,{}, {status:completed?'completed':'in_progress'});
 const watch=createPoolWatch({stateDir:w.dir,now:w.now,log(){},live:()=>new Set(w.mains),slips:()=>[slip],cwdOf:()=>w.project,tell:async()=>true,tellTower:async()=>true,budget:()=>9} as never);
 for(const missing of [false,true,false]){w.step(1);w.mains[0]=missing?'other':'alpha';await watch.tick(w.facts(),[]);await w.tick();assert.equal(w.item().state,'claimed');}
 if(completed)assert.match(w.desk().away?.finished?.results??'',/red.*car:abcdef.*came back/);else assert.deepEqual(w.seat,[]);
});
type World=ReturnType<typeof rig>;
async function started(){const w=rig();await w.tick();await w.begin();await w.tick();return w;}
function watchGive(w:World,options:object={}){
 const watch=createPoolWatch({stateDir:w.dir,now:w.now,log(){},live:()=>new Set(w.mains),slips:()=>[],cwdOf:()=>w.project,tell:async()=>true,tellTower:async()=>true,budget:()=>9,...options} as never);
 return async()=>{w.step(1);await watch.tick(w.facts(),[]);await w.tick();};
}
const receipt=(w:World,state:string)=>({from:'alpha',app:'web',branch:'feat/x',head:car.slice(4),tickets:[],todo:w.item().claim!.uid,at:w.now(),life:{file:{states:[{state,reason:'tests failed',at:new Date(w.now()).toISOString()}]}}});
const linked=(w:World)=>({status:'completed',handedOver:{to:car,line:'rides',at:new Date(w.now()).toISOString()}});
for(const action of ['delete','return'])test(`completion wins over a subsequent ${action} before the next look`,async()=>{
 const w=await started();await w.change('completed');
 if(action==='delete')await w.change('deleted');else returnItem(w.dir,w.key,id,{n:1,now:w.now(),why:'too late'});
 await watchGive(w)();assert.equal(w.desk().away?.finished?.results,'red');assert.equal(w.item().state,'claimed');assert.equal(w.news.length,1);
});
test('retake does not put a landed claim back on a returned give while its main is away',async()=>{
 const w=await started();w.step(1);const slip=receipt(w,'landed');journal(w,{},linked(w));
 const look=watchGive(w,{slips:()=>[slip],fate:()=>({is:'landed',at:slip.at,slip})});await look();w.mains.shift();
 const later:Promise<unknown>[]=[],box=createPoolBox(w.deps);
 const sink=createPoolLink({stateDir:w.dir,now:w.now,log(){},project:()=>w.project,giveAllowed:()=>true,confirmed:it=>{later.push(box.confirmed(it));}});
 await sendDecision(w.mac,decide(w.mac,id,'return','fix it'),{sendPool:async(_,__,m)=>{sink.take({team,from:deskId,fromLabel:'duty',fromAttended:true,level:'dispatch',message:decodePool(encodePool(m))});}},w.now);await Promise.all(later);
 await look();assert.equal(w.item().state,'open');assert.equal(w.item().claim,undefined);w.mains.push('alpha');await look();assert.equal(w.item().claim?.n,2);
 await w.begin();await w.change('completed','second run');await w.tick();assert.equal(w.desk().away?.finished?.results,'second run');
});
for(const open of [true,false])test(`missing journal during rotation retains ${open?'reopened work':'the report'}`,async()=>{
 const w=await started();w.step(1);const slip=receipt(w,'landed');let landed=open;
 journal(w,{},open?{status:'in_progress'}:linked(w));
 const look=watchGive(w,{slips:()=>landed?[slip]:[],fate:()=>({is:landed?'landed':'rides',at:slip.at,slip})});await look();assert.equal(w.desk().away?.finished,undefined);
 journal(w,{handedOver:{at:w.now(),to:'next',rotated:true}});w.mains[0]='next';landed=true;await look();
 if(open)assert.equal(w.desk().away?.finished,undefined);else assert.match(w.desk().away?.finished?.results??'',/Landed: car:abcdef.*red/);
});
for(const known of [true,false])test(`settled handover with no report, landing known=${known}`,async()=>{
 const w=await started();const at=w.now();updateItem(w.dir,w.key,id,1,x=>({...x,claim:{...x.claim!,cars:[car]}}));
 journal(w,{},{...linked(w),metadata:{pool:{key:w.key,item:id,claim:1}},settled:[{link:car,line:'landed',at:new Date(at).toISOString()}]});
 await watchGive(w,{fate:()=>known?{is:'landed',at}:undefined})();assert.match(w.desk().away?.finished?.results??'',/car:abcdef.*no report was written/);
});
test('a completed copy deleted during a ride retains its report, but not a stale ride',async()=>{
 const w=await started();w.step(1);let slip=receipt(w,'rides');journal(w,{}, {status:'completed'});
 const look=watchGive(w,{slips:()=>[slip]});await look();assert.equal(w.item().from?.observed?.car,'flying');
 await w.change('deleted');journal(w,{}, {status:'deleted'});slip=receipt(w,'returned');await look();
 assert.match(w.desk().away?.finished?.results??'',/red.*car:abcdef.*came back/);
});
test('a completion event cannot erase the known ride before the lease looks again',async()=>{
 const w=await started();w.step(1);let slip=receipt(w,'rides');journal(w,{}, {status:'in_progress'});
 const look=watchGive(w,{slips:()=>[slip]});await look();await w.change('completed');await w.tick();assert.equal(w.desk().away?.finished,undefined);
 slip=receipt(w,'returned');journal(w,{}, {status:'completed'});await look();assert.match(w.desk().away?.finished?.results??'',/red.*car:abcdef.*came back/);
});
test('an unread second slip is named even when no car was on the claim',async()=>{
 const w=await started();const first=receipt(w,'landed'),second={...receipt(w,'rides'),app:'api',head:'1234567abcdef',unread:true,life:undefined};
 journal(w,{},{status:'in_progress'});w.mains.shift();const look=watchGive(w,{slips:()=>[first,second]});for(let n=0;n<20;n++)await look();
 assert.match(w.seat[0]!,/check whether it landed: car:1234567abcdef/);
});
test('the lease and box settle a give from one car-book reading per pool look',async()=>{
 const w=await started();
 journal(w,{}, {status:'completed'});
 let reads=0;
 const unread=()=>++reads===1;
 w.deps.unread=unread;
 const box=createPoolBox(w.deps);
 const watch=createPoolWatch({stateDir:w.dir,now:w.now,log(){},live:()=>new Set(w.mains),cwdOf:()=>w.project,tell:async()=>true,tellTower:async()=>true,budget:()=>9,tellHead:async()=>true,unread,
  auto:async(...args)=>{await box.tick(...args);return 0;}});
 await watch.tick(w.facts(),[]);
 assert.equal(reads,1);assert.equal(w.desk().away?.finished,undefined);
 await watch.tick(w.facts(),[]);
 assert.equal(reads,2);assert.equal(w.desk().away?.finished?.results,'red');
});
test('while the car book cannot be read, neither an absent main nor a completed copy ends a give whose car may ride',async()=>{
 for(const done of [false,true]){
  const w=await started();w.step(1);let unread=true;const slip=receipt(w,'rides');w.deps.unread=()=>unread;
  journal(w,{},{status:'in_progress'});const look=watchGive(w,{slips:()=>unread?[]:[slip],unread:()=>unread});
  if(done)await w.change('completed');else w.mains.shift();
  for(let n=0;n<20;n++)await look();
  assert.equal(w.item().state,'claimed');assert.deepEqual(w.messages.map(m=>m.op),['begun']);
  unread=false;await look();assert.equal(w.item().state,'claimed');assert.equal(w.item().from?.observed?.car,'flying');
 }
});
test('loss of trust between selection and claim is reported by the give tick, not a plain drop',async()=>{
 const w=rig();let checks=0;w.deps.checkReceived=()=>++checks===1?undefined:'sender lost dispatch';await w.tick();assert.equal(w.item().state,'open');
 await w.tick();assert.equal(w.item().state,'dropped');assert.match(w.seat[0]!,/sender lost dispatch/);
});
for(const urgent of [true,false])test(`return of duty queues a new give behind the own ticket unless urgent=${urgent}`,async()=>{
 const w=rig();await sendSelf(w.dir,team,deskId,handleOf('box','alpha'),'DEMO-3',w.now(),async()=>{});
 if(urgent)updateItem(w.dir,w.key,id,undefined,x=>({...x,from:{...x.from!,give:{...x.from!.give!,urgent:true}}}));
 await w.tick();assert.equal(w.item().state,urgent?'claimed':'open');
});
test('a night in flight: two real ledger finishes resend after lost receipts, once per ten minutes until got',async()=>{
 for(const main of ['alpha','beta']){
  const w=rig(main);await w.tick();await w.begin();await w.tick();w.sleep(true);await w.change('completed');await w.tick();
  const mac=createPoolLink({stateDir:w.mac,project:()=>w.project,now:w.now,log(){}}),box=createPoolLink({stateDir:w.dir,project:()=>w.project,now:w.now,log(){},giveAllowed:()=>true});
  const sent:PoolWire[]=[],receipts:PoolWire[]=[];
  w.deps.send=async(_,__,raw)=>{const message=decodePool(encodePool(raw));sent.push(message);receipts.push(...mac.take({from:'box',fromLabel:'lab',fromAttended:false,level:'reply',team,message}));};
  w.step(10*60);w.sleep(false);await w.tick();assert.equal(sent.length,1);assert.equal(receipts.length,1);assert.equal(w.desk().away?.finished?.results,'red');
  w.step(9);await w.tick();assert.equal(sent.length,1);w.step(1);await w.tick();assert.equal(sent.length,2);assert.deepEqual(receipts[1],receipts[0]);
  const got=receipts[1]!;box.take({from:deskId,fromLabel:'desk',fromAttended:true,team,level:'dispatch',message:decodePool(encodePool(got))});
  w.step(2*24*60);await w.tick();assert.equal(sent.length,2);assert.equal(w.seat.length,1);
 }
});
test('an expired slip stops holding a tidied completion',async()=>{
 const w=await started();const slip=receipt(w,'rides');let active=true;const look=watchGive(w,{slips:()=>active?[slip]:[]});
 journal(w,{}, {status:'completed'});await look();assert.equal(w.item().from?.observed?.car,'flying');journal(w,{}, {status:'deleted'});active=false;await look();assert.equal(w.desk().away?.finished?.results,'red');
});
test('a lost claim side record logs and returns the give instead of making a second claim',async()=>{
 const w=await started(),root=join(w.dir,'pool');let lost=false;
 for(const name of readdirSync(root,{recursive:true,encoding:'utf8'}))if(name.includes(id)&&name.endsWith('.json')){
  const path=join(root,name),raw=JSON.parse(readFileSync(path,'utf8'));if(raw.claim){delete raw.claim;writeFileSync(path,JSON.stringify(raw));lost=true;}
 }
 assert.ok(lost);const log:string[]=[];w.deps.log=(e,f)=>log.push(`${e} ${f.why}`);await watchGive(w)();await w.tick();assert.equal(w.item().state,'dropped');assert.match(w.seat[0]!,/claim record is missing/);assert.equal(log.filter(x=>x.includes('claim record is missing')).length,1);
});
test('a returned car after deletion is told to the duty once without ending the claim',async()=>{
 const w=await started();const slip=receipt(w,'returned');journal(w,{}, {status:'deleted'});const look=watchGive(w,{slips:()=>[slip]});
 await look();await look();await look();assert.equal(w.item().state,'claimed');assert.equal(w.seat.length,1);assert.match(w.seat[0]!,/came back.*tests failed/);
});
for(const finished of [false,true])test(`head board cannot drop a give; finished=${finished}`,async()=>{
 const w=await started();if(finished){await w.change('completed');await w.tick();}
 const reply=await createBoardPanel({dir:join(w.dir,'capacity')} as never).drop({item:id});assert.equal(reply.status,409);assert.equal(w.item().state,'claimed');
});
test('ordinary local drop paths do not bypass the seat verdict',async()=>{
 const w=await started();assert.match(bossPool(`drop ${id}`,w.dir,w.project,w.now()),/duty/);
 assert.throws(()=>dropPost(w.dir,w.key,id,{by:'tower',tower:true,now:w.now()}),/duty/);
 await w.change('completed');await w.tick();assert.equal(w.desk().away?.finished?.results,'red');
});
for(const imported of [false,true])test(`pool done cannot bypass a give report, imported=${imported}`,async()=>{
 const w=rig();await w.tick();if(imported)await w.begin();const kit={guiDir:w.dir,cfg:{now:w.now,cwd:()=>w.project},me:()=>'alpha',pi:{events:{emit(){}}},s:{branch:()=>[]}} as never;
 await assert.rejects(done(kit,w.key,id,true,h=>h==='alpha','work finished as asked, see release'),/complete .*todo.*metadata.report/);
 if(!imported)await w.begin();await w.change('completed');await w.tick();assert.equal(w.desk().away?.finished?.results,'red');
});
test('a slip landed while the todo was reopened: only the later ledger completion reaches the seat',async()=>{
 const w=rig();await w.tick();await w.begin();await w.tick();journal(w,{}, {status:'in_progress'});w.step(40);
 const at=w.now()-35*min,slip={from:'alpha',app:'web',branch:'feat/x',head:car.slice(4),tickets:[],todo:w.item().claim!.uid,at,life:{file:{states:[{state:'landed',at:new Date(at).toISOString()}]}}};
 const watch=createPoolWatch({stateDir:w.dir,now:w.now,log(){},live:()=>new Set(w.mains),slips:()=>[slip],cwdOf:()=>w.project,tell:async()=>true,tellTower:async()=>true,budget:()=>9} as never);
 await watch.tick(w.facts(),[]);await w.tick();assert.equal(w.desk().away?.finished,undefined);assert.equal(w.seat.length,0);
 await w.change('completed','new result');await w.tick();assert.match(w.seat[0]!,/new result/);assert.ok(!w.seat[0]!.includes('undefined'));
});
test('a returned car still reaches the seat after a wrap and removal of the todo copy',async()=>{
 const w=rig();await w.tick();await w.begin();await w.tick();updateItem(w.dir,w.key,id,1,x=>({...x,claim:{...x.claim!,cars:[car]}}));journal(w,{wrapped:w.now()});w.mains.shift();
 const slip={branch:'feat/x',head:car.slice(4),life:{file:{states:[{state:'returned',at:new Date(w.now()).toISOString(),reason:'tests failed'}]}}};
 const watch=createPoolWatch({stateDir:w.dir,now:w.now,log(){},live:()=>new Set(w.mains),slips:()=>[],fate:()=>({is:'back',slip,at:w.now()}),cwdOf:()=>w.project,tell:async()=>true,tellTower:async()=>true,budget:()=>9} as never);
 await watch.tick(w.facts(),[]);await w.tick();assert.equal(w.item().state,'dropped');assert.match(w.seat[0]!,/tests failed/);assert.equal(w.news.length,1);
});
test('old close-out and planned park do not release the claim',async()=>{
 const w=rig();const file=journal(w);writeCloseout(closeoutPath(w.dir,file),{v:1,at:w.now()-86400000,step:'closed',main:{session:'alpha',file,name:'a',workspace:'w'},role:null,lineage:[file],runs:[]} as never);
 await w.tick();await w.begin();await w.tick();w.mains.shift();await w.tick();assert.equal(w.item().state,'claimed');const at=w.now();journal(w,{ended:{at,reason:'parked'},park:{session:'alpha',name:'a',at,until:at+360*min,file,cwd:w.project,tickets:[],links:['ticket:MP-1'],why:'x'}});
 for(let i=0;i<10;i++){w.step(2);await w.tick();}assert.equal(w.item().state,'claimed');assert.deepEqual(w.messages.map(m=>m.op),['begun']);
});
test('removed sender: stop retries but tell the main once',async()=>{const w=rig();await w.tick();await w.begin();await w.tick();w.news.length=0;w.sleep(true);w.roster(false);await w.tick();await w.tick();assert.equal(w.item().state,'dropped');assert.ok(w.item().from?.reported);assert.equal(w.news.length,1);});
test('return and accept: successor round has one new import, one acceptance and no second decision',async()=>{
 const w=rig();await w.tick();await w.begin();await w.change('completed');await w.tick();assert.equal(w.desk().away?.finished?.results,'red');
 const link={sendPool:async(_:string,__:string,m:PoolWire)=>{updateItem(w.dir,w.key,id,undefined,it=>applyGive(it,decodePool(encodePool(m)),deskId,w.now()));}};
 assert.match(w.seat[0]!,/#1 finished .*red/);w.step(2);await sendDecision(w.mac,decide(w.mac,id,'return','fix it'),link,w.now);await w.tick();assert.equal(w.item().claim?.n,2);await w.begin();await w.change('completed','green');w.step(2);await w.tick();assert.equal(w.desk().away?.finished?.results,'green');assert.match(w.seat.at(-1)!,/#2 finished .*green/);
 await sendDecision(w.mac,decide(w.mac,id,'accept'),link,w.now);await w.tick();assert.throws(()=>decide(w.mac,id,'accept'));await w.tick();assert.equal(w.news.filter(s=>s.includes('accepted')).length,1);assert.equal(w.item().state,'done');assert.equal(w.desk().state,'done');
});
test('one reminder and a retryable tower startup',async()=>{
 const w=rig();for(let i=0;i<12;i++){await w.tick();w.step(11);}assert.equal(w.news.length,2);
 const fresh=rig('new');fresh.trust('dispatch',['small']);fresh.tower(false);await fresh.tick();assert.equal(fresh.item().state,'open');fresh.tower(true);await fresh.tick();assert.equal(fresh.item().claim?.n,1);
 const timeout=rig('new');timeout.trust('dispatch',['small']);timeout.tower(false);await timeout.tick();timeout.step(15);await timeout.tick();assert.equal(timeout.item().state,'dropped');assert.equal(timeout.messages[0]?.op,'refuse');
});
