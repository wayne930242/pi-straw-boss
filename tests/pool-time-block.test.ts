import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {untilInput} from '../src/pool/timeblock.ts';
import {poolWait} from '../src/pool/waittool.ts';
import {claimable} from '../src/pool/rule.ts';
import {postItem,poolKey} from '../src/pool/store.ts';
import {poolList} from '../src/pool/list.ts';
import {poolHeadlines} from '../src/link/poolheadlines.ts';
import {pushItem} from '../src/pool/away.ts';
/** No link reached: the store's links of an empty pool. */
const none = () => undefined;
test('post and wait accept duration and ISO time; a time-only update preserves after',()=>{
 const dir=mkdtempSync(join(tmpdir(),'deadline-')),key=poolKey(dir).key,post=(after?:string[])=>postItem(dir,{project:dir,by:'session:boss',task:{subject:'timed'},now:10,after}),dep=post(),it=post([dep.id]);
 assert.equal(untilInput('2h',100),7200100);assert.equal(untilInput('1970-01-01T00:00:10Z',100),10000);assert.throws(()=>untilInput('later',100),/ISO/);
 poolWait(dir,key,'boss',[],{item:it.id,until:'2h'},100);assert.deepEqual(poolList(dir,100).items.find(r=>r.id===it.id)?.waitsOn,[`item:${dep.id} open`]);
});
test('a time-blocked item stays home until the precise deadline; only dispatch sees the time wait kind',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'until-')),it=postItem(dir,{project:dir,by:'session:boss',task:{subject:'timed job'},now:1,until:50});
 assert.equal(claimable(it,[it],49, undefined, none),false);assert.equal(claimable(it,[it],50, undefined, none),true);
 assert.equal(poolList(dir,49).items[0]?.until,new Date(50).toISOString());assert.deepEqual(poolHeadlines([it],'dispatch',49).items?.[0]?.waits,['time']);assert.deepEqual(poolHeadlines([it],'none',49),{count:1});
 await assert.rejects(pushItem({stateDir:dir,key:poolKey(dir).key,id:it.id,target:{team:'t',device:'d',label:'box'},now:49,send:async()=>assert.fail('premature push')}),/not open|blocked/);
});
