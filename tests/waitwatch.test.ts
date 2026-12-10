import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { writeEnd } from '../src/train/board.ts';
import { devicePool, postItem, updateItem, poolKey } from '../src/pool/store.ts';
import { writeHeir } from '../src/carry.ts';
import { emptyCar } from '../src/train/cars.ts';
import { createPoolWatch } from '../src/server/poolwatch.ts';

const waiter = '01a253b4', other = '01a245c4', successor = '01aa0000';
function rig() {
	const dir = mkdtempSync(join(tmpdir(), 'waitwatch-')), live = new Set([waiter, other]), told: { to: string; text: string }[] = [];
	const cars = ['817d7ebf1', 'a2e6a6c1e'].map(head => emptyCar({ project: 'mp', app: 'v3', tickets: ['MP-6804'], branch: 'uat', head: head.padEnd(40, '0'), coordinator: other }));
	const by = { role: 'train' as const, name: 'train', session: '09-a', workspace: 'ws' };
	const end = (n: number, state: 'returned' | 'landed') => cars[n]!.states.push({ state, at: '2026-12-10T12:00:00Z', by, commit: '9f3c'.padEnd(40, '0'), version: '1.65.0' });
	const tell = async (to: string, text: string) => (told.push({ to, text }), true);
	const deps = { stateDir: dir, now: () => 1_800_000_000_000, log: () => {}, live: () => live, tell, tellTower: async () => false, tellHead: async () => false,
		waitDelivery: async () => ({ live, tell, tower: async (_ws: string | undefined, text: string) => tell('tower', text) }), waitCars: () => cars };
	const cap = { v: 1 as const, session: waiter, open: 1, updated: deps.now(), ready: [], doing: [], waits: [{ id: 38, uid: 't_abcdefghij', links: ['car:817d7ebf1', 'car:a2e6a6c1e'] }] };
	return { dir, live, told, end, deps, cap };
}
test('12/10: each landing of another coordinator’s car wakes #38 once, including after rotation and restart', async () => {
	const w = rig(), watch = createPoolWatch(w.deps);
	await watch.tick([], [w.cap]); w.end(0, 'landed'); await Promise.all([watch.kick(), watch.kick()]);
	assert.deepEqual(w.told.map(t => t.to), [waiter]); assert.match(w.told[0]!.text, /#38.*car:817d7ebf1.*landed.*1 of 2/);
	writeHeir(w.dir, waiter, successor, w.deps.now()); w.live.add(successor);
	w.end(1, 'landed'); await watch.kick();
	assert.deepEqual(w.told.map(t => t.to), [waiter, successor]); assert.match(w.told[1]!.text, /car:a2e6a6c1e.*2 of 2.*clear waitsOn/);
	await createPoolWatch(w.deps).tick([], [{ ...w.cap, session: successor }]); assert.equal(w.told.length, 2);
});
test('train end, pool state, closed todo by id and uid are proofs; ticket, release and missing todos stay open', async () => {
	const w = rig(), watch = createPoolWatch(w.deps), code = '2026-12-09-a';
	writeEnd(w.dir, 'mp', code, { v: 1, outcome: 'none', reason: 'no cars', evidence: 'yard', at: '2026-12-10T12:00:00Z', by: other });
	const item = postItem(w.dir, { project: w.dir, task: { subject: 'follow up' }, now: w.deps.now(), by: 'boss' });
	updateItem(w.dir, poolKey(w.dir).key, item.id, undefined, it => ({ ...it, state: 'dropped' }));
	const links = [`train:${code}`, `item:${item.id}`, `todo:${other}#42`, 'todo:t_zyxwvutsrq', `todo:${other}#43`, 'ticket:MP-6804', 'release:v3/prod@1.65'];
	const caps = [{ ...w.cap, waits: [{ ...w.cap.waits[0]!, links }] }, { ...w.cap, session: other, waits: [], closed: [{ id: 42, uid: 't_zyxwvutsrq' }] }];
	await watch.tick([], caps, undefined, devicePool(w.dir));
	assert.equal(w.told.length, 4); for (const m of w.told) assert.match(m.text, /3 of 7/); assert.match(w.told[1]!.text, /dropped/);
});
test('returned is announced but not reached; an absent waiter goes to the tower', async () => {
	const w = rig(); w.live.delete(waiter); w.end(0, 'returned'); w.end(1, 'landed');
	await createPoolWatch(w.deps).tick([], [w.cap]);
	assert.deepEqual(w.told.map(t => t.to), ['tower', 'tower']); assert.match(w.told[0]!.text, /returned/);
	for (const m of w.told) { assert.match(m.text, /1 of 2/); assert.doesNotMatch(m.text, /clear waitsOn/); }
});
