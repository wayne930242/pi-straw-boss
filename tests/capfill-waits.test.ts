import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readCaps } from '../src/capacity.ts';
import { World } from './fakes.ts';

test('capfill indexes intact link lists and the last 64 closures (including tombstones) locally', async t => {
	const w = new World(); t.after(() => w.stopAll());
	const a = w.agent({ id: '01a253b4', name: 'waiter', pane: 'wA:p1', tab: 'wA:t1' });
	await a.start(); await a.promote();
	const tasks = Array.from({ length: 73 }, (_, i) => ({ id: i + 1, subject: `todo ${i}`, status: i > 2 ? 'completed' : 'pending', ...(i === 0 ? { uid: 't_abcdefghij' } : {}) }));
	const links = ['car:' + 'a'.repeat(40), 'car:' + 'b'.repeat(40)];
	Object.assign(tasks[1]!, { metadata: { waitsOn: links.join(' ') } }); Object.assign(tasks[2]!, { metadata: { waitsOn:'CI car:817d7ebf1', until:'2099-02-01' } });
	const change = async () => { a.entries.push({ customType: 'todo/v1', data: { v: 1, tasks: structuredClone(tasks), nextId: 74 } }); await a.fire('tool_execution_end'); };
	await change(); tasks[0]!.status = 'deleted'; await change();
	const dir = join(w.stateDir, 'capacity'), raw = JSON.parse(readFileSync(join(dir, '01a253b4.json'), 'utf8'));
	const since = raw.waits[0].since[links[0]!]; assert.ok(Number.isSafeInteger(since));
	assert.deepEqual(raw.waits, [{ id: 2, links, since: Object.fromEntries(links.map(l => [l, since])) }, {id:3, links:[], until:Date.parse('2099-02-01')}]); assert.equal(raw.closed.length, 64); assert.deepEqual(raw.closed[0], { id: 1, uid: 't_abcdefghij', gone: true });
	assert.equal(readCaps(dir)[0]?.waits, undefined); assert.deepEqual(readCaps(dir, Date.now(), true)[0]?.closed, raw.closed);
});
