import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {capsList} from '../src/link/holdertypes.ts';
import {createPoolLink} from '../src/pool/away.ts';
import {postItem,readItem,poolKey} from '../src/pool/store.ts';
test('unaddressed eligible pulls start a push, tell the poster only after ack, and blocked pulls stay home',()=>{
 const dir=mkdtempSync(join(tmpdir(),'auto-pull-')), post=(after?:string[])=>postItem(dir,{project:dir,by:'session:poster',now:1,after,task:{subject:'Port parser'}}),it=post(),blocked=post([it.id]),told:string[]=[];
 const sink=createPoolLink({stateDir:dir,project:()=>dir,now:()=>2,log:()=>{},pullRefusal:()=>undefined,tell:(s,msg)=>told.push(`${s} ${msg}`)});
 const input={team:'t',from:'dev',fromLabel:'box',fromAttended:false,level:'dispatch',message:{op:'pull',item:it.id,pushId:'1'.repeat(32)}} as const;
 const [push]=sink.take(input);assert.equal(push?.op,'push');assert.equal(told.length,0);assert.equal(readItem(dir,poolKey(dir).key,it.id)?.state,'sending');
 sink.take({...input,message:{op:'ack',item:it.id,pushId:push!.pushId}});assert.match(told[0]!,/poster.*box/);
 const [no]=sink.take({...input,message:{...input.message,item:blocked.id}});assert.equal(no?.op,'refuse');assert.equal(readItem(dir,poolKey(dir).key,blocked.id)?.state,'open');
});
test('pool.list is negotiated separately; a trusted pull asks the home poster and never claims',()=>{
 assert.ok(capsList({hello:false,waits:false,unitStop:false,operate:false,pool:true}).includes('pool.list'));
 const dir=mkdtempSync(join(tmpdir(),'pull-')), it=postItem(dir,{project:dir,by:'session:poster',now:1,for:{session:'directed',until:60},task:{subject:'Port parser'}}), told:string[]=[];
 const sink=createPoolLink({stateDir:dir,project:()=>dir,now:()=>2,log:()=>{},tell:(s,msg)=>told.push(`${s} ${msg}`)});
 const input={team:'t',from:'dev',fromLabel:'box',fromAttended:true,level:'none',message:{op:'pull',item:it.id,pushId:'1'.repeat(32)}} as const;
 sink.take(input); assert.equal(told.length,0); sink.take({...input,level:'dispatch'}); assert.match(told[0]!,/poster.*pool.*post/); assert.equal(readItem(dir,poolKey(dir).key,it.id)?.state,'open');
});
