import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { awayOf, holdAway, wakeAway } from '../src/away.ts';
import { type MainCap, capDir, removeCap, writeCap } from '../src/capacity.ts';
import { dropPost } from '../src/pool/drop.ts';
import { claimItem, devicePool, poolKey, postItem, readItem, storeOf, updateItem } from '../src/pool/store.ts';
import { readWaitIndex, waitIndexer } from '../src/pool/waitindex.ts';
import { mirrorCopy } from '../src/pool/waitstore.ts';
import type { ReviveRequest } from '../src/opener.ts';
import { deliverPark, wokenBy } from '../src/parkdelivery.ts';
import type { DeadRow } from '../src/revive.ts';
import { parkedMail } from '../src/parkmail.ts';
import { changePark, loadRecord, parkRole, recordPath, rolesDir, wakeParked } from '../src/roles.ts';
import { CarNotices } from '../src/server/carnotices.ts';
import { createDeadWatch, type DeadWatchDeps } from '../src/server/deadwatch.ts';
import { createPoolWatch } from '../src/server/poolwatch.ts';
import type { TodoFate } from '../src/server/waitresolve.ts';
import { emptyCar } from '../src/train/cars.ts';
import { BOSS, BY_HAND, type Parked } from '../src/waitparking.ts';
import { whereAt } from './where.ts';
import { DAY, HOUR, MIN, owner, type Row, U, W, waiter } from './wait-rig.ts';

// A main sb put away and the links it waits on (docs/specs/2026-12-29-wait-links.md, section 7): the sweep that wakes parked mains (deadwatch.ts, parkwatch.ts) and the look at waits (poolwatch.ts, waitwatch.ts), both real, on one state folder.
// Only Herdr, the broker and the launcher are played: a reopened session is live at once, writes its capacity file as capfill.ts does, and joins.

const lead = '01a2eeee-0000-7000-8000-000000000005';
function rig(order: 'sweep first' | 'look first' = 'sweep first') {
	const dir = mkdtempSync(join(tmpdir(), 'away-links-')), root = join(dir, 'sessions'), clock = { now: Date.now() }, live = new Set([lead]);
	mkdirSync(root); mkdirSync(rolesDir(dir), { recursive: true });
	const told: { to: string; text: string }[] = [], opened: string[] = [], cars = [emptyCar({ project: 'demo', app: 'api', tickets: ['EX-1'], branch: 'topic', head: 'abcdef01'.padEnd(40, '0'), coordinator: lead })];
	const caps = new Map<string, MainCap>(), files = new Map<string, { file: string; tasks: Row[] }>(), data: { red: boolean; lead?: string; fate?: TodoFate } = { red: false }, todoFate: TodoFate = (ref) => data.fate?.(ref);
	const index = (session: string, prior?: MainCap['waits']) => {
		const cap: MainCap = { v: 1, session, updated: clock.now, open: 1, doing: [], ready: [], ...waitIndexer([], prior)({ tasks: files.get(session)!.tasks }, clock.now) };
		caps.set(session, cap); writeCap(capDir(join(dir, 'board')), cap);
	};
	/** It closes for good, its list as it is. */
	const quit = (session: string) => { const p = recordOf(session); writeFileSync(p, JSON.stringify({ ...loadRecord(p), ended: { at: clock.now, reason: 'quit' } })); live.delete(session); caps.delete(session); removeCap(capDir(join(dir, 'board')), session); };
	const recordOf = (session: string) => recordPath(dir, files.get(session)!.file);
	/** A live main with its list. */
	const main = (session: string, tasks: Row[]) => {
		const file = files.get(session)?.file ?? join(root, `2026_${session}.jsonl`), had = caps.get(session)?.waits;
		files.set(session, { file, tasks: tasks.map((t) => ({ subject: `todo ${t.id}`, ...t })) });
		writeFileSync(file, `${JSON.stringify({ type: 'session', id: session, cwd: dir })}\n${JSON.stringify({ type: 'custom', id: 's', parentId: null, customType: 'todo/v1', data: { v: 1, sessionId: session, tasks: files.get(session)!.tasks, nextId: 999 } })}\n`);
		writeFileSync(recordOf(session), JSON.stringify({ role: 'main', pane: `p-${session}`, tab: 't', workspace: 'wA', at: clock.now, file }));
		live.add(session); index(session, had);
	};
	/** What parkmain.ts records as the tab closes; its capacity file goes with it. */
	const park = (session: string, more: Partial<Parked> = {}) => {
		const { file, tasks } = files.get(session)!, waits = caps.get(session)?.waits, open = tasks.filter((t) => t.status !== 'completed');
		const dates = open.flatMap((t) => (typeof t.metadata?.until === 'string' ? [Date.parse(t.metadata.until)] : []));
		live.delete(session); caps.delete(session); removeCap(capDir(join(dir, 'board')), session);
		parkRole(dir, file, `p-${session}`, clock.now, { session, name: session.slice(0, 8), cwd: dir, why: 'waits', auto: true, until: Math.min(clock.now + 20 * DAY, ...dates), links: [...new Set((waits ?? []).flatMap((w) => w.links))], tickets: [], ...(waits && { waits }), ...more });
	};
	const tell = async (to: string, text: string) => (told.push({ to, text }), true);
	const dead = createDeadWatch({ stateDir: dir, root, now: () => clock.now, run: async () => JSON.stringify({ result: { panes: [] } }), sessions: async () => [...live].map((id) => ({ id, name: id })), recovering: () => false,
		workspaces: async () => [{ workspace: 'wA', checkout: dir }], notice: (_ws: string, text: string) => !!told.push({ to: 'tower', text }), log(event: string, f: { why?: string }) { if (event === 'dead-sweep-failed') assert.fail(f.why); },
		parking: { red: () => data.red, answered: () => false, cars: () => cars, todoFate,
			/** As reviver.ts does: the session joins, then takes its welcome. */
			revive: async (_ws: string, { session }: ReviveRequest) => {
				const record = loadRecord(recordOf(session!))!; opened.push(session!); live.add(session!); index(session!, readWaitIndex({ waits: record.park?.waits }).waits);
				await deliverPark(dir, { file: record.file, session, record } as unknown as DeadRow, async (to, text) => (told.push({ to, text }), { status: 'sent' }), () => clock.now);
			} } } as unknown as DeadWatchDeps);
	const watch = createPoolWatch({ stateDir: dir, now: () => clock.now, log: (event: string, f: object) => { if (/error|trouble|not$/.test(event)) assert.fail(`${event} ${JSON.stringify(f)}`); }, live: () => live, tell, tellTower: async () => false, tellHead: async () => false, cwdOf: (s: string) => (live.has(s) ? dir : undefined), waitCars: () => cars, todoFate,
		waitDelivery: async () => ({ live, tell, lead: async () => data.lead, tower: async (_ws: string | undefined, text: string) => tell('tower', text) }) } as never);
	const sweep = () => dead.sweep(), look = () => watch.tick([], [...caps.values()], undefined, devicePool(dir));
	return {
		dir, clock, told, opened, cars, data, live, main, park, quit, look, sweep,
		/** One minute of the server, or more; each part looks once. */
		async minute(ms = MIN) { clock.now += ms; for (const part of order === 'sweep first' ? [sweep, look] : [look, sweep]) await part(); },
		async minutes(n: number) { for (let i = 0; i < n; i++) await this.minute(); },
		landed() { cars[0]!.states.push({ state: 'landed', at: new Date(clock.now).toISOString(), by: { role: 'train', name: 'train', session: 's', workspace: 'w' }, commit: '9f3c'.padEnd(40, '0'), version: '1.65.0' }); },
		said: (to = waiter) => told.filter((m) => m.to === to).map((m) => m.text),
		change: (fn: (p: Parked) => Parked) => changePark(dir, files.get(waiter)!.file, loadRecord(recordOf(waiter))!.ended!.at, fn),
		/** What cartodo.ts asks before it wakes the session for a landing. */
		woken: (links: string[]) => wokenBy(dir, files.get(waiter)!.file, clock.now, links),
		record: (session = waiter) => loadRecord(recordOf(session))?.park,
		iso: (after: number) => new Date(clock.now + after).toISOString(),
	};
}
const waits = (waitsOn: string, more: Record<string, unknown> = {}, id = 698, uid = W): Row => ({ id, uid, status: 'pending', metadata: { waitsOn, ...more } });
const work = (status = 'in_progress'): Row => ({ id: 1, uid: U, status });
const parkedNotLive = (r: ReturnType<typeof rig>) => assert.deepEqual(r.told.filter((m) => /not live|has closed|is gone/.test(m.text)), []);

for (const order of ['sweep first', 'look first'] as const) {
	test(`a parked main's link lands: one wake with that reason and what to do, and no second notice of the same end (${order})`, async () => {
		for (const kind of ['todo', 'car', 'ticket'] as const) {
			const r = rig(order), { project, key } = poolKey(r.dir), it = postItem(r.dir, { project, by: 'boss', now: r.clock.now, task: { subject: 'ticket work' } });
			const link = kind === 'todo' ? `todo:${U}` : kind === 'car' ? 'car:abcdef01' : `item:${it.id}`;
			r.main(owner, [work()]); r.main(waiter, [waits(link)]); await r.minute(); r.park(waiter); await r.minutes(3);
			assert.deepEqual([r.opened, r.said()], [[], []], kind);
			if (kind === 'todo') r.main(owner, [work('completed')]); else if (kind === 'car') r.landed(); else updateItem(r.dir, key, it.id, undefined, (x) => ({ ...x, state: 'done' }));
			await r.minutes(6);
			assert.equal(r.woken([link]), true); assert.equal(r.woken([link, 'car:1234567']), false); await r.minute(DAY + MIN); assert.equal(r.woken([link]), false);
			assert.deepEqual(r.opened, [waiter], kind); assert.equal(r.said().length, 1, `${kind}: ${r.said().join('\n---\n')}`);
			assert.match(r.said()[0]!, new RegExp(`${link}[^\n]*landed`)); assert.match(r.said()[0]!, /Clear that link/); parkedNotLive(r);
		}
	});
}

test('links of two todos that ended in one minute are one wake that names both; one that ends later is told by itself', async () => {
	const r = rig(), { project, key } = poolKey(r.dir), it = postItem(r.dir, { project, by: 'boss', now: r.clock.now, task: { subject: 'other work' } });
	r.main(owner, [work()]); r.main(waiter, [waits(`todo:${U}`), waits('car:abcdef01', {}, 700, 't_bcdefghijk'), waits(`item:${it.id}`, {}, 701, 't_cdefghijkl')]); await r.minute(); r.park(waiter); await r.minute();
	r.main(owner, [work('completed')]); r.landed(); await r.minutes(4);
	assert.equal(r.said().length, 1); assert.match(r.said()[0]!, new RegExp(`todo:${U}: landed; car:abcdef01 .*landed in 1\\.65\\.0`));
	updateItem(r.dir, key, it.id, undefined, (x) => ({ ...x, state: 'done' })); await r.minutes(3);
	assert.equal(r.said().length, 2); assert.match(r.said()[1]!, /#701 waits on item:.*clear waitsOn and take #701/);
});

test('a wait set anew after the wake is told of its own end', async () => {
	const r = rig(); r.main(owner, [work()]); r.main(waiter, [waits(`todo:${U}`)]); r.park(waiter); r.main(owner, [work('completed')]); await r.minutes(3); assert.equal(r.said().length, 1);
	r.main(waiter, [{ id: 698, uid: W, status: 'completed' }]); await r.minute();
	r.main(waiter, [waits(`todo:${U}`, {}, 702, 't_defghijklm')]); await r.minutes(2);
	assert.equal(r.said().length, 2); assert.match(r.said()[1]!, /#702 waits on/);
});

test('a parked main whose wait ended without success is woken with that end, said once, and stands outside the fold until it is open', async () => {
	const r = rig(); r.data.red = true;
	r.main(owner, [work()]); r.main(waiter, [waits(`todo:${U}`)]); await r.minute(); r.park(waiter); r.main(owner, [work('deleted')]); await r.minutes(2);
	assert.deepEqual(awayOf(r.dir, r.clock.now).needs.map((x) => [x.session, x.unmet]), [[waiter, `todo:${U}: deleted, not done`]]);
	r.data.red = false; await r.minutes(4);
	assert.deepEqual(r.opened, [waiter]); assert.equal(r.said().length, 1); assert.match(r.said()[0]!, /deleted, not done[^]*stay blocked/); parkedNotLive(r);
});

test('a wait nothing here can end wakes the parked main: after an hour when every place was read, after a day when it may still come; the clock runs on over the pause', async () => {
	for (const [link, ms, why] of [['todo:t_mmmmmmmmmm', HOUR, 'no todo list on this computer has it'], ['release:demo/prod@2.0.0', DAY, 'no release of this app']] as const) {
		const r = rig(); r.data.red = true;
		r.main(waiter, [waits(link)]); await r.minute(); r.park(waiter); await r.minute(ms - 2 * MIN);
		assert.equal(r.record()?.wake, undefined, 'not before its time'); await r.minute(2 * MIN); await r.minute();
		const [row] = awayOf(r.dir, r.clock.now).needs; assert.equal(row?.session, waiter, link); assert.match(row?.unmet ?? '', new RegExp(`^${link}: ${why}`));
		r.data.red = false; await r.minutes(5); await r.minute(DAY + MIN); await r.minutes(3);
		assert.deepEqual(r.opened, [waiter]); assert.equal(r.said().length, 1, r.said().join('\n---\n')); assert.ok(r.said()[0]!.includes(why)); assert.match(r.said()[0]!, ms === HOUR ? /wait on another link/ : /may still come/);
		assert.deepEqual(r.said('tower'), []);
	}
});

test('a main that heard that nothing can end its wait and keeps it is parked without being woken for it again', async () => {
	const r = rig(); r.main(waiter, [waits('release:demo/prod@2.0.0')]); await r.minute(); await r.minute(DAY + MIN); assert.equal(r.said().length, 1);
	r.park(waiter); for (let day = 0; day < 5; day++) await r.minute(DAY);
	assert.deepEqual(r.opened, []); assert.equal(r.said().length, 1); assert.deepEqual(awayOf(r.dir, r.clock.now).needs, []);
});

test('woken by a message as its link lands, the main hears of both in that one wake', async () => {
	const r = rig(); r.main(waiter, [waits('car:abcdef01')]); await r.minute(); r.park(waiter); r.landed();
	wakeParked(r.dir, waiter, 'Your car abcdef01 landed. A notice is waiting.'); await r.minutes(5);
	assert.deepEqual(r.opened, [waiter]); assert.equal(r.said().length, 1, r.said().join('\n---\n')); assert.match(r.said()[0]!, /A notice is waiting\. car:abcdef01 .*landed/);
});

test('his press on a tab that is already being woken stays his input when a link lands in the same minute', async () => {
	const r = rig(); r.data.red = true; r.main(waiter, [waits('car:abcdef01')]); await r.minute(); r.park(waiter); wakeParked(r.dir, waiter, 'A message arrived.'); await r.minute();
	r.landed(); assert.match(wakeAway(r.dir, waiter, { by: BOSS }, r.clock.now)!.text, /./); r.data.red = false; await r.minutes(4);
	assert.equal(r.said().length, 1, r.said().join('\n---\n')); const [first] = r.said()[0]!.split('\n'); assert.match(first!, /A message arrived\..*car:abcdef01 .*landed/); assert.ok(first!.endsWith(BY_HAND), first);
});

test('a reopened main that closed before it took its welcome gets one of its own, with the end, and no second notice', async () => {
	const r = rig(); r.data.red = true; r.main(owner, [work()]); r.main(waiter, [waits(`todo:${U}`)]); await r.minute(); r.park(waiter); r.main(owner, [work('completed')]); await r.minutes(2);
	r.change((p) => ({ ...p, joined: true, joinedAt: r.clock.now })); await r.minute(11 * MIN); await r.minutes(3);
	assert.deepEqual(r.opened, [waiter], 'one that joined and closed again has its turn on red'); assert.equal(r.said().length, 1, r.said().join('\n---\n')); assert.match(r.said()[0]!, new RegExp(`todo:${U}: landed`));
});

test('a message that wakes a main whose reopening had failed brings the end along again', async () => {
	const r = rig(); r.data.red = true; r.main(owner, [work()]); r.main(waiter, [waits(`todo:${U}`)]); await r.minute(); r.park(waiter); r.main(owner, [work('completed')]); await r.minutes(2);
	r.change((p) => ({ ...p, failed: 'launcher down', told: true })); wakeParked(r.dir, waiter, 'A message arrived.'); r.data.red = false; await r.minutes(4);
	assert.equal(r.said().length, 1, r.said().join('\n---\n')); assert.match(r.said()[0]!, new RegExp(`A message arrived\\. todo:${U}: landed`));
});

test('an owner that parks after its third reminder has somebody at work: the waiter is not told that nobody answers', async () => {
	const r = rig(); r.main(owner, [work()]); r.main(waiter, [waits(`todo:${U}`)]); await r.minute(); await r.minute(16 * MIN); await r.minute(DAY + MIN); await r.minute(DAY + MIN); assert.equal(r.said(owner).length, 3);
	r.main(owner, [waits('car:abcdef01', {}, 1, U)]); r.park(owner); for (let day = 0; day < 4; day++) await r.minute(DAY + MIN);
	assert.deepEqual([r.said(), r.said('tower').filter((t) => /#698/.test(t)), r.said(owner).length], [[], [], 3]);
});

test('an approval that is late on an item of a parked main goes to the lead, not to the parked main or its tower', async () => {
	const r = rig(), { project } = poolKey(r.dir); r.data.lead = lead; r.main(owner, [work()]); r.main(waiter, [waits(`todo:${U}`)]);
	const it = postItem(r.dir, { project, by: `session:${waiter}`, now: r.clock.now, until: r.clock.now + HOUR, task: { subject: 'after his word', metadata: { waitsOn: 'approval from the boss' } } } as never);
	await r.minute(); r.park(waiter); await r.minute(HOUR); await r.minutes(3);
	assert.deepEqual(r.told.filter((m) => /approval/.test(m.text)).map((m) => m.to), [lead]); assert.match(r.said(lead).find((t) => /approval/.test(t))!, new RegExp(it.id)); assert.deepEqual([r.opened, r.said()], [[], []]);
});

test('a wake that never opened the tab does not count as told: opened by hand, the main hears of the end itself', async () => {
	for (const how of ['landed', 'nothing can end it'] as const) {
		const r = rig(), link = how === 'landed' ? `todo:${U}` : 'todo:t_mmmmmmmmmm'; r.data.red = true;
		r.main(owner, [work()]); r.main(waiter, [waits(link)]); await r.minute(); r.park(waiter); if (how === 'landed') r.main(owner, [work('completed')]);
		await r.minute(HOUR + MIN); await r.minute(); assert.ok(r.record()?.ends?.length, how); r.change((p) => ({ ...p, failed: 'launcher down', told: true }));
		assert.match(wakeAway(r.dir, waiter, { by: BOSS }, r.clock.now)!.text, /^Continuing /); r.data.red = false; await r.minutes(4);
		assert.deepEqual([r.opened, r.said().length], [[waiter], 2], how); assert.match(r.said()[0]!, /opened it by hand\./); assert.match(r.said()[1]!, new RegExp(`#698 waits on ${link}`));
	}
});

test('a pool item a parked main posted wakes it when the item can go no further, and not when it only moved on', async () => {
	for (const state of ['dropped', 'done'] as const) {
		const r = rig(), { project, key } = poolKey(r.dir), first = postItem(r.dir, { project, by: 'boss', now: r.clock.now, task: { subject: 'first' } });
		r.main(owner, [work()]); r.main(waiter, [waits(`todo:${U}`)]); postItem(r.dir, { project, by: `session:${waiter}`, now: r.clock.now, waitsOn: [`item:${first.id}`], task: { subject: 'second' } });
		await r.minute(); r.park(waiter); updateItem(r.dir, key, first.id, undefined, (x) => ({ ...x, state })); await r.minutes(5);
		assert.deepEqual(r.opened, state === 'dropped' ? [waiter] : []); parkedNotLive(r);
		if (state === 'dropped') { assert.equal(r.said().length, 1); assert.match(r.said()[0]!, /p_\w+ waits on item:\w+: dropped, not done[^]*pool wait/); }
	}
});

test('a claimed item of a parked main and its todo are one wait: one wake, nothing to the tower', async () => {
	const r = rig(), { project, key } = poolKey(r.dir), it = postItem(r.dir, { project, by: 'boss', now: r.clock.now, task: { subject: 'after the car' } });
	const got = claimItem(r.dir, key, it.id, { by: waiter, now: r.clock.now }); assert.ok(!('refusal' in got), JSON.stringify(got));
	const held = readItem(r.dir, key, it.id)!, todo = waits('car:abcdef01', { pool: { item: it.id, key, claim: held.claim!.n } }, 7, held.claim!.uid); mirrorCopy(r.dir, key, held, { subject: 'after the car', ...todo } as never, r.clock.now);
	r.main(waiter, [todo]); await r.minute(); r.park(waiter); r.landed(); await r.minutes(5);
	assert.deepEqual(r.opened, [waiter]); assert.equal(r.said().length, 1); assert.deepEqual(r.said('tower'), []);
});

test('a parked waiter still has its owner reminded, three times in all, and the last word goes once to the lead, or the tower, without a wake', async () => {
	for (const who of [lead, 'tower']) {
		const r = rig(); if (who === lead) r.data.lead = lead;
		r.main(owner, [work()]); r.main(waiter, [waits(`todo:${U}`)]); const day = r.iso(0).slice(0, 10); await r.minute(); await r.minute(16 * MIN); assert.equal(r.said(owner).length, 1);
		r.park(waiter); for (let i = 0; i < 8; i++) { await r.minute(DAY); await r.minute(); }
		assert.equal(r.said(owner).length, 3, 'the count goes on over the pause'); assert.deepEqual(r.opened, []); assert.deepEqual(r.said(), []);
		assert.equal(r.said(who).length, 1); assert.match(r.said(who)[0]!, new RegExp(`#698 of main 01a2b1d5 \\(parked\\) has waited on todo:${U} since ${day}.*owner 01a21df7 was reminded three times`)); parkedNotLive(r);
	}
});

test('the count and the start of a wait stand over a pause and the reopening', async () => {
	const r = rig(); r.main(owner, [work()]); r.main(waiter, [waits(`todo:${U}`, { until: r.iso(30 * HOUR) })]); await r.minute(); r.park(waiter); await r.minute(31 * HOUR); await r.minutes(3);
	assert.deepEqual(r.opened, [waiter]); const before = r.said(owner).length;
	await r.minutes(20); assert.equal(r.said(owner).length, Math.max(before, 1), 'no new round of reminders because the tab was closed');
});

test('a parked owner is not reminded, nor its tower, and its waiter is not told that nobody answers: its own wait or its date wakes it', async () => {
	const r = rig(); r.data.lead = lead; r.main(owner, [{ ...work('pending'), metadata: { waitsOn: 'car:abcdef01' } }]); r.main(waiter, [waits(`todo:${U}`)]); await r.minute(); r.park(owner);
	for (let i = 0; i < 9; i++) { await r.minute(DAY); await r.minute(); }
	assert.deepEqual(r.told.filter((m) => m.to !== lead), []); assert.deepEqual(r.opened, []); assert.equal(r.said(lead).length, 4, 'what the parked owner waits for is still minded: three reminders and the last word');
	r.landed(); await r.minutes(3); assert.deepEqual(r.opened, [owner]); assert.equal(r.said(owner).filter((t) => /landed/.test(t)).length, 1);
	r.main(owner, [work()]); await r.minutes(2); assert.equal(r.said(owner).filter((t) => /work is waiting on/.test(t)).length, 1, 'open again, it is reminded like any other');
});

test('a ticket on the list of a parked main has a holder: nobody is told that this computer names none', async () => {
	for (const parked of [true, false]) {
		const r = rig(), { project } = poolKey(r.dir), store = storeOf(project); postItem(r.dir, { project, by: 'boss', now: r.clock.now, task: { subject: 'x' } });
		store.setBinding({ source: 'linear', targets: ['EX'] }); store.create('sync', { local: { title: 'the page', state: 'open' }, remote: { id: 'EX-2', target: 'EX', source: 'linear' } } as never);
		r.main(owner, [{ ...waits('car:abcdef01', { ticket: 'EX-2' }, 1, U) }]); r.main(waiter, [waits('ticket:EX-2')]); await r.minute();
		if (parked) r.park(owner, { tickets: ['ex-2'] }); else r.main(owner, []);
		for (let day = 0; day < 5; day++) { await r.minute(DAY); await r.minute(); }
		assert.equal(r.said().filter((t) => /found no holder/.test(t)).length, parked ? 0 : 1, `parked ${parked}: ${r.said().join('\n')}`);
	}
});

test('a parked owner that could not be reopened is no owner at work: the tower is reminded, in those words', async () => {
	const r = rig(); r.main(owner, [{ ...work('pending'), metadata: { waitsOn: 'car:abcdef01' } }]); r.main(waiter, [waits(`todo:${U}`)]); await r.minute(); r.park(owner, { failed: 'launcher down', told: true });
	await r.minute(16 * MIN); assert.equal(r.said('tower').length, 1); assert.match(r.said('tower')[0]!, /^Owner 01a21df7\S* is parked and could not be reopened\. .*work is waiting on/);
});

test('a circle: the parked main in it hears nothing, the one that is awake cuts it, once', async () => {
	const r = rig(); r.main(owner, [waits(`todo:${W}`, {}, 1, U)]); r.park(owner); r.main(waiter, [waits(`todo:${U}`)]); await r.minutes(3); await r.minute(DAY); await r.minutes(3);
	assert.equal(r.said().filter((t) => /circle/.test(t)).length, 1); assert.match(r.said().find((t) => /circle/.test(t))!, /\(parked\).*You cut it/); assert.deepEqual(r.said(owner), []); assert.deepEqual(r.opened, []);
	const all = rig(); all.main(owner, [waits(`todo:${W}`, {}, 1, U)]); all.main(waiter, [waits(`todo:${U}`)]); all.park(owner); all.park(waiter); await all.minutes(3);
	assert.equal(all.said('tower').length, 1); assert.match(all.said('tower')[0]!, /circle among parked mains.*Wake main/); assert.deepEqual(all.opened, []);
	const his = rig(); his.main(owner, [waits(`todo:${W}`, {}, 1, U)]); his.main(waiter, [waits(`todo:${U}`)]); for (const s of [owner, waiter]) { his.park(s); holdAway(his.dir, s, {}, his.clock.now); } await his.minutes(3);
	assert.equal(his.said('tower').length, 1); assert.match(his.said('tower')[0]!, /The boss paused main \S+: ask him to continue it, then have it change/, 'no tower is told to wake what it may not'); assert.deepEqual(his.opened, []);
});

test('a date that is reached wakes the parked main, and it is not told of the same date again', async () => {
	const r = rig(); r.main(waiter, [waits('timer', { until: r.iso(3 * HOUR) }), waits('car:abcdef01', { until: r.iso(3 * HOUR) }, 700, 't_bcdefghijk')]); await r.minute(); r.park(waiter);
	await r.minute(3 * HOUR); await r.minutes(5);
	assert.deepEqual(r.opened, [waiter]); assert.equal(r.said().length, 1, r.said().join('\n---\n')); assert.match(r.said()[0]!, /deadline arrived[^]*A date is no answer/); parkedNotLive(r);
});

/** What the car book says of a todo whose car ended at `at`. */
const ended = (ref: string, holder: string, is: 'back' | 'landed', at: number): TodoFate => (asked) => (asked === ref ? { holder, where: whereAt(is, new Date(at).toISOString()) } : undefined);
const V = 't_bcdefghijk';

test('a paused main is not woken by the older car of its own open todo, also when the pause was written with a link to it; what that todo waits for wakes it', async () => {
	for (const is of ['back', 'landed'] as const) for (const inner of [`todo:${V}`, `todo:${waiter.slice(0, 8)}#5`]) {
		const r = rig(); r.data.fate = ended(inner.slice(5), waiter, is, r.clock.now - 5 * HOUR);
		r.main(waiter, [waits(inner), waits('car:abcdef01', {}, 5, V)]); await r.minute(); r.park(waiter); assert.ok(r.record()?.links.includes(inner), 'as sb 0.212.0 wrote it'); await r.minutes(5);
		assert.deepEqual([r.opened, r.said()], [[], []], `${is} ${inner}`);
		r.landed(); await r.minutes(3); assert.deepEqual(r.opened, [waiter]); assert.match(r.said()[0]!, /car:abcdef01 .*landed/); assert.doesNotMatch(r.said()[0]!, /returned/);
	}
});

/** A wake for the older car of its own open todo, as sb 0.212.0 asked for it, that still waits for room. */
const standing = (r: ReturnType<typeof rig>) => {
	r.data.red = true; r.data.fate = ended(V, waiter, 'back', r.clock.now - 5 * HOUR);
	return { wake: `todo:${V}: returned: gate red`, wakeAt: r.clock.now, red: true as const, unmet: true as const, ends: [`todo:${V} returned`], advice: 'x' };
};
test('a message that the broker has for a paused main opens it, also when a wake for the older car of its own open todo stands already', async () => {
	const r = rig(); r.main(waiter, [waits(`todo:${V}`), waits('car:abcdef01', {}, 5, V)]); await r.minute(); r.park(waiter, standing(r));
	const reply = await parkedMail({ s: {} as never, cfg: { now: () => r.clock.now } as never, guiDir: r.dir, me: () => lead }, { content: [], details: { delivery: 'queued', delivered: true, messageId: 'm1' }, input: { to: waiter, action: 'send', message: 'stop: the order changed' } } as never, () => false);
	await r.minutes(30); assert.match(JSON.stringify(reply), /sb has asked for its wake/); assert.deepEqual(r.opened, [waiter]);
});
test('a car of its own that came back opens a paused main, also when such a wake stands already', async () => {
	const r = rig(); r.main(waiter, [waits(`todo:${V}`), waits('ticket:APP-9', {}, 5, V)]); await r.minute(); r.park(waiter, { links: [`todo:${V}`], ...standing(r) });
	const file = emptyCar({ project: 'demo', app: 'web', tickets: ['APP-7'], branch: 'other', head: 'cccc3333'.padEnd(40, '0'), coordinator: waiter }), by = { role: 'main' as const, name: 'i', session: 's', workspace: 'wA' }, at = new Date(r.clock.now).toISOString();
	file.states.push({ state: 'received', at, by, train: '2027-01-01-a', departs: 'next' } as never, { state: 'returned', at, by, reason: 'gate red' } as never);
	const notice = { attempts: [] }, book = { pending: () => [{ project: 'demo', name: 'x.json', file, entry: file.states[1]!, notice }], lapsed: () => [], noticeOf: () => notice, updateNotice: (_p: string, _n: string, _e: unknown, fn: (x: object) => void) => fn(notice) };
	const notices = new CarNotices({ stateDir: r.dir, now: () => r.clock.now, log() {}, intercom: () => ({ listSessions: async () => [], send: async () => ({ delivered: false }) }), tower: () => 'tower', book } as never);
	for (let i = 0; i < 40 && !r.opened.length; i++) { await notices.tick(); await r.minute(); }
	assert.deepEqual(r.opened, [waiter]);
});

test('a todo of a paused main is open for those that wait on it, whatever became of its older car', async () => {
	for (const is of ['back', 'landed'] as const) for (const asleep of [true, false]) {
		const r = rig(); r.data.fate = ended(U, owner, is, r.clock.now - 5 * HOUR);
		r.main(owner, [waits('car:abcdef01', {}, 1, U)]); r.main(waiter, [waits(`todo:${V}`, {}, 30), waits(`todo:${U}`, {}, 5, V)]); await r.minute(); r.park(owner); if (asleep) r.park(waiter); await r.minutes(5);
		assert.deepEqual([r.opened, r.said()], [[], []], `${is}, waiter paused: ${asleep}`);
	}
});

test('a todo that came back while its main was paused, and is not open again there, still wakes it; a landing since the pause is a landing', async () => {
	const handed: Row = { id: 1, uid: U, status: 'completed', handedOver: { to: 'car:bcdef012', at: '2026-12-30T00:00:00Z' } };
	const r = rig(); r.main(waiter, [handed, waits(`todo:${U}`)]); await r.minute(); r.park(waiter); r.data.fate = ended(U, waiter, 'back', r.clock.now + 30_000); await r.minutes(3);
	assert.deepEqual(r.opened, [waiter]); assert.match(r.said()[0]!, new RegExp(`todo:${U}: returned: gate red`));
	const s = rig(); s.main(owner, [waits('timer', { until: s.iso(20 * HOUR) }, 1, U)]); s.main(waiter, [waits(`todo:${U}`)]); await s.minute(); s.park(owner); s.park(waiter); s.data.fate = ended(U, owner, 'landed', s.clock.now + 30_000); await s.minutes(3);
	assert.deepEqual(s.opened, [waiter]); assert.match(s.said()[0]!, new RegExp(`todo:${U}: landed`));
});

test('a todo opened again after its car landed, whose main then closed for good, is open there and not landed; one whose car landed after the close is', async () => {
	for (const [late, asleep] of [[false, true], [false, false], [true, true]] as const) {
		const r = rig(); r.data.fate = ended(U, owner, 'landed', r.clock.now - 5 * HOUR); r.main(owner, [waits('timer', { until: r.iso(20 * HOUR) }, 1, U)]); r.main(waiter, [waits(`todo:${U}`)]); await r.minute(); if (asleep) r.park(waiter); r.quit(owner);
		if (late) r.data.fate = ended(U, owner, 'landed', r.clock.now + 30_000);
		await r.minutes(3); assert.deepEqual(r.opened, late ? [waiter] : []); assert.equal(/: landed/.test(r.told.map((m) => m.text).join()), late, r.said().join());
		if (!late) { await r.minutes(70); assert.match(r.told.map((m) => m.text).join('\n'), /it is open on the list of main 01a21df7, which has closed/); }
	}
});
test('a paused main’s copy of a pool item ends with the item, while its list still has it open', async () => {
	for (const state of ['done', 'dropped'] as const) {
		const r = rig(), { project, key } = poolKey(r.dir), it = postItem(r.dir, { project, by: 'boss', now: r.clock.now, task: { subject: 'shared work' } });
		r.main(owner, [waits('timer', { until: r.iso(20 * HOUR), pool: { item: it.id, key, claim: 1 } }, 1, U)]); r.main(waiter, [waits(`todo:${U}`)]); await r.minute(); r.park(owner); r.park(waiter); await r.minutes(2); assert.deepEqual(r.opened, []);
		if (state === 'dropped') dropPost(r.dir, key, it.id, { by: 'boss', now: r.clock.now, tower: true }); else updateItem(r.dir, key, it.id, undefined, (x) => ({ ...x, state, last: { at: r.clock.now, outcome: state } }));
		await r.minutes(3); assert.deepEqual(r.opened, [waiter], state); assert.match(r.said()[0]!, state === 'done' ? /landed/ : /dropped, not done/);
	}
});
