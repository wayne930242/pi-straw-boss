import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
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
test('minute prune: after seven days keep only tasks still waiting in the same lineage, even across renumbering', async () => {
	const w = rig(), start = w.deps.now(), week = 7 * 86_400_000, sent = () => Object.keys(JSON.parse(readFileSync(join(w.dir, 'pool', '_sent.json'), 'utf8'))).filter(k => k.startsWith('wake:'));
	const watch = createPoolWatch(w.deps); w.end(0, 'landed');
	await watch.tick([], [w.cap, { ...w.cap, session: other }]); assert.equal(sent().length, 2);
	writeHeir(w.dir, waiter, successor, start); w.live.add(successor);
	const imported = { ...w.cap, session: successor, waits: [{ ...w.cap.waits[0]!, id: 71 }] };
	w.deps.now = () => start + week - 1; await watch.tick([], [imported]); assert.equal(sent().length, 2);
	w.deps.now = () => start + week; await watch.tick([], [imported]); assert.deepEqual(sent().map(k => k.split(':')[1]), [waiter]);
	await watch.tick([], []); assert.deepEqual(sent(), []);
});

test('a snapshot import or appended move keeps the ledger UID: a renumbered wait gets no second landing', async () => {
	const w = rig(); w.end(0, 'landed'); await createPoolWatch(w.deps).tick([], [w.cap]);
	writeHeir(w.dir, waiter, successor, w.deps.now()); w.live.add(successor);
	const received = { ...w.cap, session: successor, waits: [{ ...w.cap.waits[0]!, id: 71 }] };
	await createPoolWatch(w.deps).tick([], [received]); assert.equal(w.told.length, 1);
	const fresh = { ...received, waits: [{ ...received.waits[0]!, uid: 't_zyxwvutsrq' }] };
	await createPoolWatch(w.deps).tick([], [fresh]); assert.equal(w.told.length, 2, 'distinct todo with the same local id and wait still receives its own notice');
});

test('ambiguous car prefix, train code and session8: one actionable notice each, no permission to clear the wait', async () => {
	const w = rig(), code = '2026-12-09-a', wait = { ...w.cap, waits: [{ id: 38, links: ['car:817d7ebf1', `train:${code}`, `todo:${other}#42`] }] };
	w.end(0, 'landed'); await createPoolWatch(w.deps).tick([], [wait]); // an earlier landing for this prefix is no proof once it collides
	for (const p of ['mp', 'skald']) writeEnd(w.dir, p, code, { v: 1, outcome: 'none', reason: 'no cars', evidence: 'yard', at: '2026-12-10T12:00:00Z', by: other });
	const car = w.deps.waitCars()[0]!; w.deps.waitCars().push({ ...car, car: { ...car.car, head: '817d7ebf1'.padEnd(40, 'f') } });
	const caps = [wait, ...['-one', '-two'].map(suffix => ({ ...w.cap, waits: [], session: other + suffix, closed: [{ id: 42 }] }))];
	await createPoolWatch(w.deps).tick([], caps); await createPoolWatch(w.deps).tick([], caps);
	const messages = w.told.slice(1).map(m => m.text); assert.equal(messages.length, 3);
	for (const m of messages) { assert.match(m, /ambiguous.*0 of 3/); assert.doesNotMatch(m, /clear waitsOn/); }
	assert.match(messages[0]!, /longer.*SHA/i); assert.match(messages[1]!, /car:/); assert.match(messages[2]!, /todo:<uid>/);
});

test('returned is announced but not reached; an absent waiter goes to the tower', async () => {
	const w = rig(); w.live.delete(waiter); w.end(0, 'returned'); w.end(1, 'landed');
	await createPoolWatch(w.deps).tick([], [w.cap]);
	assert.deepEqual(w.told.map(t => t.to), ['tower', 'tower']); assert.match(w.told[0]!.text, /returned/);
	for (const m of w.told) { assert.match(m.text, /1 of 2/); assert.doesNotMatch(m.text, /clear waitsOn/); }
});
