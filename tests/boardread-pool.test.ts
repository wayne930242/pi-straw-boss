import assert from 'node:assert/strict';
import { test } from 'node:test';
import { World } from './fakes.ts';
import { postItem, poolKey, claimItem, postItemOnce } from '../src/pool/store.ts';
import { newDispatch, withOffer } from '../src/pool/dispatch.ts';
test('list and the default board show open work across projects; only all includes a claim', async t => {
 const w = new World(); t.after(()=>w.stopAll()); const a=w.agent({id:'main-a',pane:'wA:p1',tab:'wA:t1'}); a.cwd=w.stateDir; await a.start(); await a.promote();
 const hidden=postItem(w.stateDir,{project:w.stateDir,by:'boss',now:1,task:{subject:'taken'}}); claimItem(w.stateDir,poolKey(w.stateDir).key,hidden.id,{by:'other',now:2});
 const open=postItem(w.stateDir,{project:w.stateDir+'/other',by:'boss',now:2,task:{subject:'available'}});
 const rows=async(all:boolean)=>((await a.tool('pool',{action:'list',all})).details as {items:{id:string}[]}).items.map(i=>i.id);
 assert.deepEqual(await rows(false),[open.id]); assert.deepEqual((await rows(true)).sort(),[open.id,hidden.id].sort());
 const board=(await a.tool('board_read')).details as {pool:{what:string}[],counts:unknown}; assert.deepEqual(board.pool.map(i=>i.what),['available']); assert.deepEqual(board.counts,{pool:1,claimed:1,waits:0});
 const posted=await a.call('pool',{action:'post',what:'a short task',check:'npm test',points:3,ticket:'MP-1'}); assert.equal(posted.isError,false);
 for(const [only,to] of [['jobs','link_job'],['threads','thread'],['held','capacity'],['holds','capacity'],['logbook','tower']]) assert.match(JSON.stringify((await a.tool('board_read',{only})).details),new RegExp(to!));
});

// Tower dispatch A1 (「維持現在的範圍」): a dispatched item is listed to the towers, the offered main or holder and the requester, not to another main.
test('a dispatched item shows only to the main it was offered to and to its requester, in pool list and board_read', async t => {
 const w = new World(); t.after(()=>w.stopAll()); const a=w.agent({id:'main-a',pane:'wA:p1',tab:'wA:t1'}); a.cwd=w.stateDir; await a.start(); await a.promote();
 const mk=(event:string,to:string,req:string)=>{ const it=newDispatch({event,requester:{id:req},tower:'sb-tower-wa',body:event,cwd:w.stateDir,project:poolKey(w.stateDir).project,now:1,uid:'t_'+event.padEnd(10,'a')}); postItemOnce(w.stateDir,withOffer(it,{to,at:Date.now(),by:'run',dlv:'d',tower:'sb-tower-wa'})); return it.id; };
 const mine=mk('offered to a','main-a','other'), asked=mk('asked by a','main-z','main-a'), hidden=mk('not for a','main-z','other');
 const rows=((await a.tool('pool',{action:'list'})).details as {items:{id:string}[]}).items.map(i=>i.id).sort();
 assert.deepEqual(rows,[mine,asked].sort());
 const board=(await a.tool('board_read')).details as {pool:{id:string}[],counts:{pool:number}}; assert.ok(!board.pool.some(i=>i.id===hidden)); assert.equal(board.counts.pool,2);
});
