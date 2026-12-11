import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pullOp} from '../src/server/poolpull.ts';
import {writeHeir} from '../src/carry.ts';
import {poolHeadlines,readPoolReport} from '../src/link/poolheadlines.ts';
import {capsList} from '../src/link/holdertypes.ts';
import {createPoolLink} from '../src/pool/away.ts';
import {postItem,readItem,poolKey,postItemOnce} from '../src/pool/store.ts';
import {newDispatch} from '../src/pool/dispatch.ts';
test('dispatch headlines keep Chinese titles without terminal escapes or directional marks on send and receive',()=>{
 const dir=mkdtempSync(join(tmpdir(),'headline-')), what='修正\u001b[31m報價單\u202e\n篩選';const it=postItem(dir,{project:dir,by:'boss',now:1,task:{subject:what}}), report=poolHeadlines([it],'dispatch');for(const title of [report.items![0]!.what, readPoolReport(JSON.stringify({count:1,items:[{...report.items![0],what}]})).items![0]!.what]) {assert.match(title,/修正.*報價單.*篩選/);assert.doesNotMatch(title,/[\u001b\u202e\n]|\[31m/);}
});
test('unaddressed eligible pulls start a push, tell the poster only after ack, and blocked pulls stay home',()=>{
 const dir=mkdtempSync(join(tmpdir(),'auto-pull-')), post=(after?:string[])=>postItem(dir,{project:dir,by:'session:poster',now:1,after,task:{subject:'Port parser'}}),it=post(),blocked=post([it.id]),told:string[]=[];
 const sink=createPoolLink({stateDir:dir,project:()=>dir,now:()=>2,log:()=>{},pullRefusal:()=>undefined,tell:(s,msg)=>told.push(`${s} ${msg}`)});
 const input={team:'t',from:'dev',fromLabel:'box',fromAttended:false,level:'dispatch',message:{op:'pull',item:it.id,pushId:'1'.repeat(32)}} as const;
 const [push]=sink.take(input);assert.equal(push?.op,'push');assert.equal(told.length,0);assert.equal(readItem(dir,poolKey(dir).key,it.id)?.state,'sending');
 sink.take({...input,message:{op:'ack',item:it.id,pushId:push!.pushId}});assert.match(told[0]!,/poster.*box/);
 const [no]=sink.take({...input,message:{...input.message,item:blocked.id}});assert.equal(no?.op,'refuse');assert.equal(readItem(dir,poolKey(dir).key,blocked.id)?.state,'open');
});
test('directed pulls ask the poster’s current successor; only that session can approve',async()=>{
 assert.ok(capsList({hello:false,waits:false,unitStop:false,operate:false,pool:true}).includes('pool.list'));
 const dir=mkdtempSync(join(tmpdir(),'pull-')), it=postItem(dir,{project:dir,by:'session:poster',now:1,for:{session:'directed',until:60},task:{subject:'Port parser'}}), told:string[]=[];
 const sink=createPoolLink({stateDir:dir,project:()=>dir,now:()=>2,log:()=>{},tell:(s,msg)=>told.push(`${s} ${msg}`)});
 const input={team:'t',from:'dev',fromLabel:'box',fromAttended:true,level:'none',message:{op:'pull',item:it.id,pushId:'1'.repeat(32)}} as const;
 writeHeir(dir,'poster','successor',2); sink.take(input); assert.equal(told.length,0); sink.take({...input,level:'dispatch'}); assert.match(told[0]!,/^successor .*pool.*post/); assert.equal(readItem(dir,poolKey(dir).key,it.id)?.state,'open');
 const t={team:'t',device:'dev',short:'dev',label:'box',poolOk:true,attended:false}, h={resolveTeammate:()=>({ok:true as const,...t,id:'dev'}),capsFor:()=>['pool.list'],sendPool:async()=>{},dispatchPeer:()=>true};
 const d={stateDir:dir,now:()=>3,self:()=>'home',attended:()=>true,targets:()=>[t],teamProject:()=>dir,send:async()=>{},log:()=>{}};
 const approve=(from:string)=>pullOp(h,d,{from,device:'dev',item:it.id,approve:true});for(const from of ['unrelated','poster'])await assert.rejects(approve(from),/home poster/);assert.equal((await approve('successor')).ok,true);
});
// Tower dispatch A1 (「維持現在的範圍」): a dispatched item reaches no peer, neither its headline nor its count, and a pull of it is refused.
test('a dispatch peer gets neither the headline nor the count of a dispatched item, and cannot pull it',()=>{
 const dir=mkdtempSync(join(tmpdir(),'headline-d-')), plain=postItem(dir,{project:dir,by:'boss',now:1,task:{subject:'plain'}});
 const d=newDispatch({event:'ev',requester:{id:'req'},tower:'sb-tower-wa',body:'secret work',cwd:dir,project:poolKey(dir).project,now:1,uid:'t_aaaaaaaaaa'}); postItemOnce(dir,d);
 const items=[plain,readItem(dir,poolKey(dir).key,d.id)!], report=poolHeadlines(items,'dispatch');
 assert.equal(report.count,1); assert.deepEqual(report.items!.map(i=>i.what),['plain']); assert.equal(poolHeadlines(items,'status').count,1);
 const sink=createPoolLink({stateDir:dir,project:()=>dir,now:()=>2,log:()=>{},pullRefusal:()=>undefined,tell:()=>{}});
 const out=sink.take({team:'t',from:'dev',fromLabel:'box',fromAttended:false,level:'dispatch',message:{op:'pull',item:d.id,pushId:'2'.repeat(32)}} as const);
 assert.notEqual(out[0]?.op,'push'); assert.equal(readItem(dir,poolKey(dir).key,d.id)?.state,'open');
});
