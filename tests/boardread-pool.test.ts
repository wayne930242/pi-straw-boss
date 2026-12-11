import assert from 'node:assert/strict';
import { test } from 'node:test';
import { World } from './fakes.ts';
import { postItem, poolKey, claimItem } from '../src/pool/store.ts';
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
