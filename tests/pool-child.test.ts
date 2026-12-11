import assert from 'node:assert/strict';
import { test } from 'node:test';
import { World } from './fakes.ts';
import { attachLedger } from './ledger-fake.ts';
import { poolKey, readItems } from '../src/pool/store.ts';

test('a child posts as itself, can prepare a wait for its own todo, and never claims', async t => {
	const w = new World(); t.after(() => w.stopAll()); const a = w.agent({id:'child',pane:'wA:p2',tab:'wA:t1',env:{PI_SUBAGENT_ID:'kid'}}); a.cwd = w.stateDir; attachLedger(a,w.stateDir); await a.start(); await a.run();
	assert.ok(a.tools.has('pool'), 'a child has a post-and-wait tool');
	assert.equal((await a.call('pool',{action:'post',what:'Investigate timeout'})).isError,false);
	for (const what of ['multi\nline','x'.repeat(121)]) assert.equal((await a.call('pool',{action:'post',what})).isError,true);
	const [it] = readItems(w.stateDir,poolKey(w.stateDir).key); assert.equal(it!.posted.by,'session:child');
	assert.equal((await a.call('pool',{action:'claim',item:it!.id})).isError,true);
	await a.call('todo',{action:'create',tasks:[{subject:'follow up'}]});
	const r = await a.call('pool',{action:'wait',item:'#1',waitsOn:['car:817d7ebf1']}); assert.equal(r.isError,false); assert.match(r.result.content[0]!.text!, /todo .*"id":1.*car:817d7ebf1/);
});
