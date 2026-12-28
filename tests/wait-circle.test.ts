import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type MainCap, capDir, writeCap } from '../src/capacity.ts';
import { registerLinkGuard } from '../src/pool/linkguard.ts';
import { claimItem, poolKey, postItem, updateItem } from '../src/pool/store.ts';
import { circles, circleText, waitGraph } from '../src/pool/waitcircle.ts';
import { waitIndexer } from '../src/pool/waitindex.ts';
import { nameWorld } from '../src/pool/waitnames.ts';
import { createPoolWatch } from '../src/server/poolwatch.ts';
import type { LedgerChange } from '../src/todoledger.ts';
import { carsDir } from '../src/train/board.ts';
import type { Item } from '../src/pool/rule.ts';
import { computer, heir, owner, U, W, waiter, waits } from './wait-rig.ts';
import { newState, plantCar, sha } from './train-archive-rig.ts';

// Waits that close a circle: refused at the write, and found by the server's look when two writes crossed (src/pool/waitcircle.ts).

const NOW = Date.parse('2026-12-29T04:00:00Z'), A = '01a2b1d5-0000-7000-8000-000000000001', B = '01a29cc3-0000-7000-8000-000000000002', C = '01a2ffff-0000-7000-8000-000000000003';
const u = (c: string) => `t_${c.repeat(10)}`;
type Row = { id: number; uid: string; subject: string; status: string; blockedBy?: number[]; metadata?: Record<string, unknown> };
const row = (id: number, uid: string, waitsOn?: string, more: Partial<Row> = {}): Row => ({ id, uid, subject: `todo ${id}`, status: 'pending', ...(waitsOn && { metadata: { waitsOn } }), ...more });
const cap = (session: string, tasks: Row[], at = NOW): MainCap => ({ v: 1, session, updated: at, open: tasks.length, doing: [], ready: [], ...waitIndexer()({ tasks }, at) });

function guard(dir: string, others: MainCap[], me = A) {
	for (const c of others) writeCap(capDir(join(dir, 'board')), c);
	let check!: (change: LedgerChange) => unknown;
	registerLinkGuard({ emit: (_e, data) => { check = (data as { check: typeof check }).check; } }, undefined, () => nameWorld(dir, me, NOW));
	return async (after: Row[], before: Row[], params: Record<string, unknown> = { id: after[0]!.id }) => await check({ op: 'update', params: { action: 'update', waitsOn: after[0]!.metadata?.waitsOn, ...params }, before, after, sessionId: me, cwd: dir } as LedgerChange) as string | undefined;
}
const state = () => mkdtempSync(join(tmpdir(), 'wait-circle-'));

test('a wait that closes a circle through another main is refused, with the circle; one that does not passes', async () => {
	const write = guard(state(), [cap(B, [row(7, u('b'), `todo:${u('a')}`), row(8, u('c'))])]), mine = row(3, u('a'));
	assert.match((await write([row(3, u('a'), `todo:${u('b')}`)], [mine]))!, /closes a circle: your #3 → #7 of main 01a29cc3 → your #3/);
	assert.match((await write([row(3, u('a'), `todo:${u('c')} todo:01a29cc3#7`)], [mine]))!, /circle/, 'one link of several is enough');
	assert.equal(await write([row(3, u('a'), `todo:${u('c')}`)], [mine]), undefined);
	assert.match((await write([row(3, u('a'), `todo:${u('a')}`)], [mine]))!, /your #3 → your #3/);
});

test('blockedBy counts on both sides: it closes a circle, and it is a step of one', async () => {
	const other = cap(B, [row(7, u('b'), undefined, { blockedBy: [8] }), row(8, u('c'), `todo:${u('a')}`)]), write = guard(state(), [other]);
	assert.match((await write([row(3, u('a'), `todo:${u('b')}`)], [row(3, u('a'))]))!, /your #3 → #7 of main 01a29cc3 → #8 of main 01a29cc3 → your #3/);
	const wait = row(4, u('d'), `todo:${u('b')}`);
	assert.match((await write([row(3, u('a'), undefined, { blockedBy: [4] }), wait], [row(3, u('a')), wait], { id: 3, addBlockedBy: [4], waitsOn: undefined }))!, /circle/);
});

test('a circle runs through a pool item to the todo of its holder', async () => {
	const dir = state(), { project, key } = poolKey(dir), it = postItem(dir, { project, by: `session:${C}`, task: { subject: 'pooled' }, now: NOW });
	const got = claimItem(dir, key, it.id, { by: B, now: NOW }); assert.ok(!('refusal' in got));
	const write = guard(dir, [cap(B, [row(7, got.item.claim!.uid!, `todo:${u('a')}`)])]);
	assert.match((await write([row(3, u('a'), `item:${it.id}`)], [row(3, u('a'))]))!, new RegExp(`your #3 → pool item ${it.id} → #7 of main 01a29cc3 → your #3`));
});

test('what a call did not write is not refused, nor is an import', async () => {
	const write = guard(state(), [cap(B, [row(7, u('b'), `todo:${u('a')}`)])]), ring = row(3, u('a'), `todo:${u('b')}`);
	assert.equal(await write([{ ...ring, status: 'in_progress' }], [ring], { id: 3, waitsOn: undefined, status: 'in_progress' }), undefined);
	assert.equal(await write([ring], [], { action: 'import', waitsOn: undefined }), undefined);
});

test('the look tells each main in a crossed circle once, names one that cuts, the last set, and says when a date loosens it', async () => {
	const dir = state(), live = new Set([A, B]), told: { to: string; text: string }[] = [], w = { now: NOW };
	const tell = async (to: string, text: string) => (told.push({ to, text }), true);
	const deps = { stateDir: dir, now: () => w.now, log: () => {}, live: () => live, tell, tellTower: async () => false, tellHead: async () => false, waitCars: () => [], waitDelivery: async () => ({ live, tell, tower: async (_: unknown, text: string) => tell('tower', text) }) };
	const until = '2026-12-31T00:00:00Z', a = cap(A, [row(3, u('a'), `todo:${u('b')}`)], NOW - 1000), b = cap(B, [row(7, u('b'), undefined, { metadata: { waitsOn: `todo:${u('a')}`, until } })], NOW);
	let watch = createPoolWatch(deps); const look = async (caps: MainCap[], after = 60_000) => { w.now += after; await watch.tick([], caps, undefined, []); };
	await look([a, b]);
	const ring = () => told.filter((m) => /circle/.test(m.text));
	assert.deepEqual(ring().map((m) => m.to).sort(), [A, B].sort());
	const to = (id: string) => ring().find((m) => m.to === id)!.text;
	assert.match(to(B), /your #7 → #3 of main 01a2b1d5 → your #7\. .*You cut it: the wait of your #7 was set last/); assert.match(to(A), /Main 01a29cc3 cuts it at its #7.*Leave your wait as it is/);
	assert.match(to(A), /#7 of main 01a29cc3 also has a date.*2026-12-31T00:00Z/);
	await look([a, b]); watch = createPoolWatch(deps); await look([a, b]); assert.equal(ring().length, 2, 'once, also after a restart');
	await look([a]); await look([a, b]); assert.equal(ring().length, 2, 'a file that was away for a look tells nothing anew');
	await look([a], 25 * 3_600_000); await look([a, b]); assert.equal(ring().length, 4, 'closed again after it was cut');
});

test('two circles are told apart, a wait outside them is none, and the rule for who cuts does not depend on who reads', () => {
	const caps = [cap(A, [row(1, u('a'), `todo:${u('b')}`), row(2, u('c'), `todo:${u('d')}`), row(5, u('e'), `todo:${u('a')}`)]), cap(B, [row(1, u('b'), `todo:${u('a')}`), row(2, u('d'), `todo:${u('c')}`)])];
	const found = circles(waitGraph(caps, [])), again = circles(waitGraph([...caps].reverse(), []));
	assert.equal(found.length, 2); assert.deepEqual(found.map((c) => c.cut.key).sort(), again.map((c) => c.cut.key).sort());
	assert.ok(!found.some((c) => c.nodes.some((n) => n.id === 5))); assert.match(circleText(found[0]!), /#1 of main .* → #1 of main /);
});

test('a car on its way lands without its todo, so it closes no circle; one that came back needs its todo again', async () => {
	const ring = [row(7, u('b'), `todo:${u('a')}`)], car = `car:${sha(1).slice(0, 12)}`;
	for (const [end, refused] of [[undefined, false], ['landed', false], ['returned', true]] as const) {
		const dir = newState(); plantCar(dir, sha(1), { train: '2026-12-28-a', ...(end && { end }) });
		const name = readdirSync(carsDir(dir, 'acme')).find((n) => n.includes(sha(1).slice(0, 12)))!, file = join(carsDir(dir, 'acme'), name);
		writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), todo: u('b') }));
		const write = guard(dir, [cap(B, ring)]), said = await write([row(3, u('a'), car)], [row(3, u('a'))]);
		if (refused) assert.match(said!, /your #3 → #7 of main 01a29cc3 → your #3/, String(end)); else assert.equal(said, undefined, String(end));
	}
	const own = newState(); plantCar(own, sha(1), { end: 'returned' });
	const file = join(carsDir(own, 'acme'), readdirSync(carsDir(own, 'acme'))[0]!); writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), todo: u('a') }));
	assert.equal(await guard(own, [])([row(3, u('a'), car)], [row(3, u('a'))]), undefined, 'its own car is no circle: the waiter hears that it came back');
});

test('taking a link or a prerequisite away is never refused, though a circle stands; a new edge is', async () => {
	const other = cap(B, [row(7, u('b'), `todo:${u('a')}`), row(8, u('c'))]), write = guard(state(), [other]), ring = `todo:${u('b')}`, free = `todo:${u('c')}`;
	assert.equal(await write([row(3, u('a'), ring)], [row(3, u('a'), `${ring} ${free}`)]), undefined, 'a link less');
	const was = [row(3, u('a'), undefined, { blockedBy: [2, 4] }), row(2, u('d'), ring), row(4, u('e'))];
	assert.equal(await write([{ ...was[0]!, blockedBy: [2] }, was[1]!, was[2]!], was, { id: 3, removeBlockedBy: [4], waitsOn: undefined }), undefined, 'a prerequisite less');
	assert.match((await write([row(3, u('a'), `${free} ${ring}`)], [row(3, u('a'), free)]))!, /circle/, 'one new edge of two');
});

test('a todo of a ticket may wait until the tracker closes that ticket', () => {
	const dir = state(), { project, key } = poolKey(dir), it = postItem(dir, { project, by: `session:${C}`, task: { subject: 'MP-1 page' }, now: NOW }), got = claimItem(dir, key, it.id, { by: A, now: NOW }); assert.ok(!('refusal' in got));
	const bound = { ...got.item, source: { id: 'MP-1', kind: 'linear' } } as unknown as Item, mine = cap(A, [row(3, got.item.claim!.uid!, 'ticket:MP-1')]);
	assert.deepEqual(circles(waitGraph([mine], [bound])), []);
	const ring = [cap(A, [row(3, got.item.claim!.uid!, `todo:${u('b')}`)]), cap(B, [row(7, u('b'), 'ticket:MP-1')])];
	assert.equal(circles(waitGraph(ring, [bound])).length, 1, 'but not a todo of somebody that waits for this one');
});

test('a circle through a parked main is refused at the write, found by the look, and cut by the main that is awake', async () => {
	const ring: Row = { id: 1, uid: U, subject: 'x', status: 'pending', metadata: { waitsOn: `todo:${W}` } }, c = computer();
	c.main(owner, [ring], { live: false, ended: 'parked' }); c.main(waiter, [waits(`todo:${U}`)]);
	await c.look(); await c.look(60_000); assert.deepEqual(c.told.map((m) => m.to), [waiter]);
	assert.match(c.said()[0]!, /your #698 → #1 of main 01a21df7 \(parked\) → your #698.*You cut it/);
	assert.match((await guard(c.dir, [], waiter)([waits(`todo:${U}`) as never], [{ ...waits('Luna') } as never]))!, /closes a circle: your #698 → #1 of main 01a21df7 \(parked\)/);
	const asleep = computer(); asleep.main(owner, [ring, { id: 2, uid: u('d'), status: 'pending', blockedBy: [1] }, { id: 3, uid: u('e'), status: 'pending' }], { live: false, ended: 'parked' });
	asleep.main(heir, [{ id: 698, uid: W, status: 'pending', metadata: { waitsOn: `todo:${U}` } }], { live: false, ended: 'parked' }); await asleep.look(); await asleep.look(60_000);
	assert.deepEqual(asleep.told.map((m) => m.to), ['tower'], 'all parked: the tower hears of it, once');
});

test('a circle is told once although one of its mains hands over; the successor hears of it when it still stands a day later', async () => {
	const c = computer(), ring: Row = { id: 1, uid: U, subject: 'x', status: 'pending', metadata: { waitsOn: `todo:${W}` } }, said = (to: string) => c.said(to).filter((t) => /circle/.test(t)).length;
	c.main(waiter, [waits(`todo:${U}`)]); c.main(owner, [ring]); await c.look(); assert.deepEqual([said(waiter), said(owner)], [1, 1]);
	c.main(owner, [ring], { live: false, ended: 'quit', to: heir }); c.main(heir, [ring]); await c.look(60_000);
	assert.deepEqual([said(waiter), said(heir)], [1, 0]);
	await c.look(86_400_000); await c.look(86_400_000); await c.look(86_400_000); assert.deepEqual([said(waiter), said(heir)], [1, 1]);
});

test('a circle through a pool item whose poster is parked, or handed over to a parked main, is cut by the main that is awake', async () => {
	for (const handed of [false, true]) {
		const c = computer(), { project, key } = poolKey(c.dir); c.main(owner, [], { live: false, ended: 'parked' }); if (handed) c.main(heir, [], { live: false, ended: 'quit', to: owner });
		const it = postItem(c.dir, { project, by: `session:${handed ? heir : owner}`, task: { subject: 'pooled', metadata: { waitsOn: `todo:${W}` } }, now: c.w.now }); c.main(waiter, [waits(`item:${it.id}`)]);
		assert.ok(updateItem(c.dir, key, it.id, undefined, (x) => ({ ...x, waitSince: { [`todo:${W}`]: c.w.now + 1 } })));
		await c.look(); await c.look(60_000); assert.match(c.said().join('\n'), /circle.*You cut it: the wait of your #698/, `handed over ${handed}`); assert.equal(c.told.length, 1);
	}
});
