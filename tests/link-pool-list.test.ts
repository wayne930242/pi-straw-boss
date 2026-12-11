import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {capsList} from '../src/link/holdertypes.ts';
import {createPoolLink} from '../src/pool/away.ts';
import {postItem,readItem,poolKey} from '../src/pool/store.ts';
test('pool.list is negotiated separately; a trusted pull asks the home poster and never claims',()=>{
 assert.ok(capsList({hello:false,waits:false,unitStop:false,operate:false,pool:true}).includes('pool.list'));
 const dir=mkdtempSync(join(tmpdir(),'pull-')), it=postItem(dir,{project:dir,by:'session:poster',now:1,task:{subject:'Port parser'}}), told:string[]=[];
 const sink=createPoolLink({stateDir:dir,project:()=>dir,now:()=>2,log:()=>{},tell:(s,msg)=>told.push(`${s} ${msg}`)});
 const input={team:'t',from:'dev',fromLabel:'box',fromAttended:true,level:'none',message:{op:'pull',item:it.id,pushId:'1'.repeat(32)}} as const;
 sink.take(input); assert.equal(told.length,0); sink.take({...input,level:'dispatch'}); assert.match(told[0]!,/poster.*pool.*post/); assert.equal(readItem(dir,poolKey(dir).key,it.id)?.state,'open');
});
