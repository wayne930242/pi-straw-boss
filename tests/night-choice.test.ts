import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chooseNight,claimIds,claimCommands,firstClaim,type Candidate} from '../src/pool/night.ts';
import {nightLook,nightState,sendSelf,receiveNight} from '../src/server/boxnight.ts';
import {createPool} from '../src/pool/tool.ts';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const min=60000,dir=()=>mkdtempSync(join(tmpdir(),'pick-'));
const base:Candidate={id:'a',capable:true,free:true,looks:5,missing:5*min,rest:1};
for(const [what,patch,room,answer] of [
 ['free',{},1,'a'],['budget',{},0,undefined],['recent wake',{wake:51*min,reserved:51*min,tries:1},1,undefined],['search',{wake:51*min,tries:1},2,'b'],['first retry',{wake:0,tries:1},1,'a'],['second retry',{wake:0,tries:2},1,'a'],['work ended',{wake:0,tries:2,ended:true},1,'a'],['integrator',{exclude:true},1,'b'],['freeze',{frozen:true},1,'b'],['offset',{offset:1},1,'b'],['stale job',{dead:true,open:true,restart:true},0,'a'],['failed',{dead:true,open:true,failures:3},1,'b'],['just failed',{dead:true,open:true,retryAt:61*min},1,'b'],['retry',{dead:true,open:true,retryAt:60*min},0,'a']
] as const)test(what,()=>assert.equal(chooseNight([{...base,id:'b',rest:2},{...base,...patch}],60*min,room)?.id,answer));
for(const cmd of ['cd repo && ttt claim DEMO-1 && ttt assign DEMO-1','X=y ttt start "DEMO-1" | tail','cd x; ttt claim --order auto --project x \'DEMO-1\' 2>&1','env X=y "ttt" claim demo-1'])test(cmd,()=>{
 assert.deepEqual(claimCommands(cmd),['DEMO-1']);assert.deepEqual(claimIds(cmd,'👷 DEMO-1: task\nNot claimed: DEMO-2'),['DEMO-1']);assert.deepEqual(claimIds(cmd,'Not claimed: DEMO-1'),[]);
});
test('the pool tool reports confirmed shell and team claims and blocks a claim reported by a peer',async()=>{
 const root=dir(),sent:string[]=[];
 const handlers=new Map<string,((e:unknown,ctx:unknown)=>unknown)[]>();
 const pi={registerTool(){},on:(k:string,f:(e:unknown,ctx:unknown)=>unknown)=>handlers.set(k,[...handlers.get(k)??[],f]),events:{on(){},emit(){}},getSessionName:()=> 'unit',getActiveTools:()=>[],setActiveTools(){}};
 createPool({pi,cfg:{now:()=>0,cwd:()=>root,env:{}},s:{isTower:false,isTrain:false,branch:()=>[],saved:{}},me:()=> 'me',role:()=> 'main',guiDir:root} as never,{linked:()=>true,reportTo:()=> 'mac',give:async op=>{sent.push(String(op.ticket));return 'ok';},duty:()=> 'coordinator',remote:()=>false,topic:()=>undefined,attended:()=>false});
 const fire=async(k:string,e:unknown)=>{for(const f of handlers.get(k)??[]){const r=await f(e,{cwd:root,sessionManager:{getBranch:()=>[]}}) as {block?:boolean}|undefined;if(r?.block)return true;}return false;};
 const input={command:'cd test && ttt claim DEMO-1 DEMO-2; ttt assign DEMO-2'};
 await fire('tool_result',{toolName:'bash',input,content:[{type:'text',text:'👷 DEMO-2: task\nNot claimed: DEMO-1'}],isError:true});
 await fire('tool_result',{toolName:'team_work',input:{action:'start'},details:{action:'start',ticket:'DEMO-3',claimed:true},content:[]});
 assert.deepEqual(sent,['DEMO-2','DEMO-3']);
 receiveNight(root,{team:'t',from:'other',fromLabel:'lab',fromAttended:false,level:'dispatch',message:{op:'self',item:'p_aaaaaaaaaa',round:1,pushId:'e'.repeat(32),main:'a'.repeat(16),at:0,ticket:'demo-2'}},false,false,0,{box:'box'});
 assert.equal(await fire('tool_call',{toolName:'bash',input}),true);
});
test('result, not args, including partial success',()=>{
 for(const arg of ['--help','next','--dry-run DEMO-1'])assert.deepEqual(claimIds(`ttt claim ${arg}`,'👷 DEMO-1: task'),[]);
 assert.deepEqual(claimIds('ttt claim DEMO-1 DEMO-2','{"claimed":[{"id":"DEMO-2"}],"refused":[{"id":"DEMO-1"}]}'),['DEMO-2']);
 assert.equal(firstClaim(1,'z',2,'a'),true);assert.equal(firstClaim(1,'z',1,'a'),false);
});
test('a search and a scout do not reset backoff; a completed give does',async()=>{
 const root=dir(),wakes:number[]=[];
 for(let i=0;i<=190;i++)await nightLook(root,{device:'mac',now:i*min,capable:true,rows:[{id:'a',handle:'a',free:i%3!==0&&i!==187,open:false,job:i===187,working:i%3===0}],tell:async()=>{wakes.push(i);return true;},revive:async()=>{}});
 assert.deepEqual(wakes,[5,35,65,95,125,155,185,188]);
});
test('a rotated claim follows its successor and ends only after fifteen observed minutes without the main',async()=>{
 const root=dir(),main='a'.repeat(16);await sendSelf(root,'t','mac',main,'DEMO-1',0,async()=>{},false,[],'before');
 const base={device:'mac',capable:true,tell:async()=>true,revive:async()=>{},successor:()=> 'after'};
 await nightLook(root,{...base,now:min,rows:[{id:'after',handle:'b'.repeat(16),open:true,free:false,own:['demo-1']}]});
 const active=nightState(root).sent[0]!;assert.equal(active.session,'after');assert.ok(active.worked);
 for(let i=2;i<=16;i++){await nightLook(root,{...base,now:i*min,rows:[]});assert.equal(!!nightState(root).sent[0]!.message.ended,i===16);}
});
test('a reboot revives every open report once; a service restart alone revives none, stale work is named',async()=>{
 const root=dir(),revived:string[]=[];
 for(let i=0;i<5;i++)await nightLook(root,{device:'mac',capable:true,now:(i+1)*min,heard:(i+1)*min,rows:['a','b','c','d'].map(id=>({id,handle:id,free:false,death:`key-${id}`,open:id!=='d',stale:id==='c',restart:i>0})),tell:async()=>true,revive:async id=>{revived.push(id);}}).then(()=>assert.equal(revived.length,Math.min(i,2)));
 assert.deepEqual(revived,['a','b']);const clocks=nightState(root).clocks;assert.ok(clocks.c?.failed);assert.ok(clocks.d?.closed);
});
test('a failed opener has two more chances five minutes apart, never on a server restart alone',async()=>{
 const root=dir(),attempts:number[]=[];for(let i=0;i<30;i++)await nightLook(root,{device:'mac',now:i*min,heard:i===0?0:undefined,capable:true,rows:[{id:'a',handle:'a',death:'d',free:false,open:true}],tell:async()=>true,revive:async()=>{attempts.push(i);throw Error('not ready');}});
 assert.deepEqual(attempts,[5,10,15]);assert.equal(nightState(root).clocks.a?.failed,true);
});
test('unmatched claim never blocks pickup, expires at 30 minutes, receipt tombstone expires at seven days',async()=>{
 const root=dir(),home=dir(),main='a'.repeat(16),sends:string[]=[];
 await sendSelf(root,'t','mac',main,'DEMO-1',0,async()=>{});
 for(let i=0;i<=30;i++)await nightLook(root,{device:'mac',now:i*min,capable:true,rows:[{id:'a',handle:main,open:false,free:true,own:[]}],tell:async id=>{sends.push(id);return true;},revive:async()=>{}});
 const message=nightState(root).sent[0]!.message;assert.equal(message.ended,true);assert.ok(sends.length);
 const take=(now:number)=>receiveNight(home,{team:'t',from:'b',fromLabel:'lab',fromAttended:false,level:'reply',message},false,true,now);take(30*min);take(9*86400000);assert.equal(nightState(home).received.length,0);
});
