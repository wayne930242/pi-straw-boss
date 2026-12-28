import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type MainCap, capDir, writeCap } from '../src/capacity.ts';
import { waitIndexer } from '../src/pool/waitindex.ts';
import { recordPath, rolesDir } from '../src/roles.ts';
import { waitResolver } from '../src/server/waitresolve.ts';
import { linkEnds } from '../src/server/linkends.ts';
import { parkResolver } from '../src/server/waitresolve.ts';
import { createPoolWatch } from '../src/server/poolwatch.ts';
import { writeEnd } from '../src/train/board.ts';

// What becomes of a wait when its target ends without a live main to say so, or can end no more (docs/specs/2026-12-29-wait-links.md).

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, U = 't_abcdefghij', W = 't_zyxwvutsrq';
const waiter = '01a2b1d5-0000-7000-8000-000000000001', owner = '01a21df7-0000-7000-8000-000000000002', heir = '01a29c65-0000-7000-8000-000000000003', other = '01a2ffff-0000-7000-8000-000000000004';
type Row = { id: number; uid?: string; subject?: string; status: string; metadata?: Record<string, unknown>; blockedBy?: number[]; moved?: unknown; handedOver?: unknown };

function computer() {
	const dir = mkdtempSync(join(tmpdir(), 'wait-fate-')), live = new Set([waiter]), told: { to: string; text: string }[] = [];
	const w = { now: Date.parse('2026-12-29T04:00:00Z') };
	const caps = new Map<string, MainCap>(), index = new Map<string, ReturnType<typeof waitIndexer>>();
	const tell = async (to: string, text: string) => (told.push({ to, text }), true);
	const lead: { of?: string } = {};
	const deps = { stateDir: dir, cwdOf: () => dir, now: () => w.now, log: () => {}, live: () => live, tell, tellTower: async () => false, tellHead: async () => false, waitCars: () => [],
		waitDelivery: async () => ({ live, tell, lead: async () => lead.of, tower: async (_ws: string | undefined, text: string) => tell('tower', text) }) };
	let watch = createPoolWatch(deps);
	return {
		dir, live, told, w, lead,
		/** A main's list as its session file and, while it runs, its capacity file have it. */
		main(session: string, tasks: Row[], o: { live?: boolean; ended?: string; to?: string } = {}) {
			const all = tasks.map((t) => ({ subject: `todo ${t.id}`, ...t })), file = join(dir, `2026_${session}.jsonl`);
			writeFileSync(file, `${JSON.stringify({ type: 'custom', id: 'a', parentId: null, customType: 'todo/v1', data: { v: 1, sessionId: session, tasks: all, nextId: 999 } })}\n`);
			mkdirSync(rolesDir(dir), { recursive: true });
			writeFileSync(recordPath(dir, file), JSON.stringify({ role: 'main', pane: 'p', tab: 't', workspace: 'w', at: 1, file, ...(o.ended && { ended: { at: 2, reason: o.ended } }), ...(o.to && { handedOver: { at: 2, to: o.to } }) }));
			if (o.live === false) { live.delete(session); caps.delete(session); return; }
			live.add(session);
			if (!index.has(session)) index.set(session, waitIndexer());
			caps.set(session, { v: 1, session, updated: w.now, open: all.length, doing: [], ready: [], ...index.get(session)!({ tasks: all }, w.now) });
			writeCap(capDir(join(dir, 'board')), caps.get(session)!);
		},
		async look(after = 0) { w.now += after; await watch.tick([], [...caps.values()], undefined, []); },
		restart() { watch = createPoolWatch(deps); },
		said: (to = waiter) => told.filter((m) => m.to === to).map((m) => m.text),
	};
}
const waits = (link: string, more: Record<string, unknown> = {}): Row => ({ id: 698, uid: W, status: 'pending', metadata: { waitsOn: link, ...more } });

test('a waiter wakes when the other main completes the todo, also when that main quits before the server looks', async () => {
	const c = computer(); c.main(waiter, [waits(`todo:${U}`)]); c.main(owner, [{ id: 1, uid: U, status: 'in_progress' }]);
	await c.look(); assert.deepEqual(c.said(), []);
	c.main(owner, [{ id: 1, uid: U, status: 'completed' }], { live: false, ended: 'quit' });
	await c.look(MIN); assert.match(c.said()[0]!, /#698 waits on todo:t_abcdefghij: landed.*clear waitsOn and take #698/);
	await c.look(MIN); c.restart(); await c.look(HOUR); assert.equal(c.said().length, 1);
});

test('12/29: a todo the predecessor completed wakes the successor that inherited the wait; by its number too', async () => {
	for (const link of [`todo:${U}`, '01a21df7#696']) {
		const c = computer(); c.main(owner, [{ id: 696, uid: U, status: 'completed' }, { ...waits('x'), status: 'pending' }], { live: false, to: waiter });
		c.main(waiter, [waits(link.startsWith('todo:') ? link : `todo:${link}`)]);
		await c.look(); assert.match(c.said()[0]!, /landed.*take #698/, link);
	}
});

test('a stale copy in an older list outweighs nothing: finished later is finished, open in the parked successor is open', async () => {
	const c = computer(); c.main(owner, [{ id: 1, uid: U, status: 'pending' }], { live: false, to: heir }); c.main(waiter, [waits(`todo:${U}`)]);
	c.main(heir, [{ id: 1, uid: U, status: 'in_progress' }], { live: false, ended: 'parked' });
	await c.look(); assert.deepEqual(c.said(), []);
	c.main(heir, [{ id: 1, uid: U, status: 'completed' }], { live: false, ended: 'quit' });
	await c.look(11 * MIN); assert.match(c.said()[0]!, /landed/);
});

test('a parked waiter is woken by the same proof', async () => {
	const c = computer(); c.main(owner, [{ id: 1, uid: U, status: 'completed' }], { live: false, ended: 'quit' });
	assert.equal((await parkResolver(c.dir, c.w.now, [])(`todo:${U}`)).state, 'landed');
	c.main(heir, [{ id: 2, uid: W, status: 'in_progress' }], { live: false, ended: 'parked' });
	assert.deepEqual(await parkResolver(c.dir, c.w.now, [])(`todo:${W}`), { state: 'open', knownOpen: true, owners: [heir] });
});

// ---- 7. can no longer be met

test('a deleted todo is told as deleted, not done, and never as reached; one completed first and cleared away later is done', async () => {
	const c = computer(); c.main(waiter, [waits(`todo:${U}`)]); c.main(owner, [{ id: 1, uid: U, status: 'pending' }]); await c.look();
	c.main(owner, [{ id: 1, uid: U, status: 'deleted' }]); await c.look(MIN);
	assert.match(c.said()[0]!, /todo:t_abcdefghij: deleted, not done \(0 of 1 links reached\)\.$/); assert.doesNotMatch(c.said()[0]!, /take #698/);
	await c.look(HOUR); assert.equal(c.said().length, 1);
	const d = computer(); d.main(waiter, [waits(`todo:${U}`)]); d.main(owner, [{ id: 1, uid: U, status: 'completed' }]); d.main(owner, [{ id: 1, uid: U, status: 'deleted' }]);
	await d.look(); assert.match(d.said()[0]!, /: landed.*take #698/);
	const quit = computer(); quit.main(waiter, [waits(`todo:${U}`)]); quit.main(owner, [{ id: 1, uid: U, status: 'deleted' }], { live: false, ended: 'quit' });
	await quit.look(); assert.match(quit.said()[0]!, /deleted, not done/);
});

test('a target on no list, and one on the list of a closed main, are told once after an hour; one that turns up in time is not', async () => {
	const c = computer(); c.main(waiter, [waits(`todo:${U}`)]);
	await c.look(); await c.look(59 * MIN); assert.deepEqual(c.said(), []);
	await c.look(MIN); assert.match(c.said()[0]!, /nothing here can end that wait: no todo list on this computer has it\. Use another link/);
	await c.look(HOUR); c.restart(); await c.look(DAY); assert.equal(c.said().length, 1);
	const shut = computer(); shut.main(waiter, [waits(`todo:${U}`)]); shut.main(owner, [{ id: 1, uid: U, status: 'in_progress' }], { live: false, ended: 'quit' });
	await shut.look(); await shut.look(HOUR); assert.match(shut.said()[0]!, /open on the list of main 01a21df7, which is closed/);
	const late = computer(); late.main(waiter, [waits(`todo:${U}`)]); await late.look(); await late.look(30 * MIN);
	late.main(owner, [{ id: 1, uid: U, status: 'pending' }]); await late.look(20 * MIN); await late.look(20 * MIN); assert.deepEqual(late.said().filter((x) => /nothing here/.test(x)), []);
});

test('a list that does not read is "not known now": nobody is told that the wait cannot be met', async () => {
	const c = computer(); c.main(waiter, [waits(`todo:${U}`)]);
	const file = join(c.dir, `2026_${owner}.jsonl`); mkdirSync(file); // stands there and does not read
	writeFileSync(recordPath(c.dir, file), JSON.stringify({ role: 'main', pane: 'p', tab: 't', workspace: 'w', at: 1, file }));
	await c.look(); await c.look(2 * HOUR); assert.deepEqual(c.said(), []);
});

test('a car, a ticket, a train and a release nobody here knows have a day to turn up', async () => {
	for (const [link, why] of [['car:817d7ebf1', /no car with this head/], ['ticket:MP-1', /no record of the ticket/], ['train:2026-12-28-in', /no train with this code/], ['release:api/prod@1.2.0', /no release of this app and environment/]] as const) {
		const c = computer(); c.main(waiter, [waits(link)]);
		await c.look(); await c.look(23 * HOUR); assert.deepEqual(c.said(), [], link);
		await c.look(HOUR); assert.match(c.said()[0]!, why); await c.look(5 * DAY); assert.equal(c.said().length, 1, link);
	}
});

test('a train that ended and landed nothing is told so, not as reached', async () => {
	const c = computer(), code = '2026-12-28-in'; c.main(waiter, [waits(`train:${code}`)]);
	writeEnd(c.dir, 'mp', code, { v: 1, outcome: 'none', reason: 'no cars', evidence: 'yard', at: '2026-12-28T12:00:00Z', by: owner });
	await c.look(); assert.match(c.said()[0]!, /ended and landed nothing \(0 of 1/);
	assert.deepEqual(await linkEnds(c.dir, () => [], () => c.w.now)(`train:${code}`), { line: 'train 1228in ended and landed nothing', at: new Date(c.w.now).toISOString(), none: true });
});

// ---- 8. after the third reminder

test('the owner hears at 15 min and daily, three times; a day after the third the waiter hears, and the lead or the tower', async () => {
	for (const lead of [undefined, other]) {
		const c = computer(); c.lead.of = lead; if (lead) c.main(other, []);
		c.main(waiter, [waits(`todo:${U}`)]); c.main(owner, [{ id: 1, uid: U, status: 'pending' }]);
		await c.look(); await c.look(15 * MIN); assert.equal(c.said(owner).length, 1);
		await c.look(DAY); await c.look(DAY); assert.equal(c.said(owner).length, 3); assert.deepEqual(c.said(), []);
		await c.look(DAY - MIN); assert.deepEqual(c.said(), []);
		await c.look(MIN); assert.match(c.said()[0]!, /#698 has waited on todo:t_abcdefghij since 2026-12-29 04:00 UTC; its owner 01a21df7 was reminded three times/);
		assert.match(c.said(lead ?? 'tower')[0]!, /#698 of main 01a2b1d5 has waited/);
		c.restart(); await c.look(3 * DAY); assert.deepEqual([c.said().length, c.said(lead ?? 'tower').length, c.said(owner).length], [1, 1, 3]);
	}
});

test('an owner that is parked or gone: the reminder goes to the tower, not to nobody', async () => {
	const c = computer(); c.main(waiter, [waits(`todo:${U}`)]); c.main(owner, [{ id: 1, uid: U, status: 'pending' }], { live: false, ended: 'parked' });
	await c.look(); await c.look(15 * MIN); assert.match(c.said('tower')[0]!, /Owner 01a21df7.*is not live\. sb: work is waiting on todo:t_abcdefghij/);
});

test('a car whose file is there but does not read, or that was not looked for, is not called unknown for good', async () => {
	const c = computer(), dir = join(c.dir, 'trainboard', 'mp', 'cars'); mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'api-817d7ebf1234.json'), '{"v":');
	c.main(waiter, [waits('car:817d7ebf1')]); await c.look(); await c.look(3 * DAY);
	assert.deepEqual(c.said().filter((x) => /nothing here can end/.test(x)), []);
	assert.equal((await waitResolver(computer().dir, [], [], [])('car:817d7ebf1')).unmet, undefined);
});
