import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type MainCap, capDir, writeCap } from '../src/capacity.ts';
import { registerLinkGuard } from '../src/pool/linkguard.ts';
import { claimItem, poolKey, postItem } from '../src/pool/store.ts';
import { circles, circleText, waitGraph } from '../src/pool/waitcircle.ts';
import { waitIndexer } from '../src/pool/waitindex.ts';
import { nameWorld } from '../src/pool/waitnames.ts';
import { createPoolWatch } from '../src/server/poolwatch.ts';
import type { LedgerChange } from '../src/todoledger.ts';
import { carsDir } from '../src/train/board.ts';
import { newState, plantCar, sha } from './train-archive-rig.ts';

// Waits that close a circle: refused at the write, and found by the server's look when two writes crossed (src/pool/waitcircle.ts).

const NOW = Date.parse('2026-12-29T04:00:00Z'), A = '01a2b1d5-0000-7000-8000-000000000001', B = '01a29cc3-0000-7000-8000-000000000002', C = '01a2ffff-0000-7000-8000-000000000003';
const u = (c: string) => `t_${c.repeat(10)}`;
type Row = { id: number; uid: string; subject: string; status: string; blockedBy?: number[]; metadata?: Record<string, unknown> };
const row = (id: number, uid: string, waitsOn?: string, more: Partial<Row> = {}): Row => ({ id, uid, subject: `todo ${id}`, status: 'pending', ...(waitsOn && { metadata: { waitsOn } }), ...more });
const cap = (session: string, tasks: Row[], at = NOW): MainCap => ({ v: 1, session, updated: at, open: tasks.length, doing: [], ready: [], ...waitIndexer()({ tasks }, at) });

function guard(dir: string, others: MainCap[]) {
	for (const c of others) writeCap(capDir(join(dir, 'board')), c);
	let check!: (change: LedgerChange) => unknown;
	registerLinkGuard({ emit: (_e, data) => { check = (data as { check: typeof check }).check; } }, undefined, () => nameWorld(dir, A, NOW));
	return async (after: Row[], before: Row[], params: Record<string, unknown> = { id: after[0]!.id }) => await check({ op: 'update', params: { action: 'update', waitsOn: after[0]!.metadata?.waitsOn, ...params }, before, after, sessionId: A, cwd: dir } as LedgerChange) as string | undefined;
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
