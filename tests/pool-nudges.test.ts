import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claimOp, releaseOp } from '@weihung1017/work-store/rules';
import { type MainCap, readCaps, writeCap } from '../src/capacity.ts';
import { writeHeir } from '../src/carry.ts';
import { closeoutPath, writeCloseout } from '../src/closeout.ts';
import { claimItem, devicePool, finishItem, poolKey, postItem, readItem, storeOf } from '../src/pool/store.ts';
import { reserveTicket } from '../src/pool/tickets.ts';
import { readWaitIndex, waitIndexer } from '../src/pool/waitindex.ts';
import { mirrorCopy } from '../src/pool/waitstore.ts';
import { poolWait } from '../src/pool/waittool.ts';
import { createPoolWatch, type PoolWatchDeps } from '../src/server/poolwatch.ts';
import { writeEnd, writeYard } from '../src/train/board.ts';
import { emptyCar } from '../src/train/cars.ts';

const start = Date.parse('2026-12-10T00:00:00Z'), first = 15 * 60_000, day = 86_400_000;
const poster = '01a245c4', owner = '01a253b4', heir = '01aa0000', other = '01bb0000', uid = 't_abcdefghij';
const car = 'car:abcdef01', code = '2026-12-10-a', canary = 'PRIVATE 工作\n\u001b[1m';
const cap = (session: string, facts: Partial<MainCap> = {}): MainCap => ({ v: 1, session, updated: start, open: 1, ready: [], doing: [], ...facts });
const waits = (...links: string[]) => cap(poster, { waits: [{ id: 7, uid, links }] });
function rig() {
	const dir = mkdtempSync(join(tmpdir(), 'pool-nudge-')), { project, key } = poolKey(dir), live = new Set([poster, owner, other]);
	let now = start, accepted = true;
	const notices: { to: string; text: string; key: string }[] = [];
	const tell = async (to: string, text: string, key: string) => (notices.push({ to, text, key }), accepted);
	const cars = [emptyCar({ project: 'demo', app: 'api', tickets: ['EX-1'], branch: canary, head: car.slice(4).padEnd(40, '0'), coordinator: owner })];
	const deps: PoolWatchDeps = { stateDir: dir, now: () => now, live: () => live, waitCars: () => cars,
		waitDelivery: async () => ({ live, tell, tower: async (ws, text, key) => tell(`tower:${ws}`, text, key) }),
		tell: async () => true, tellHead: async () => true, tellTower: async () => true,
		log: (event, facts) => { if (event.endsWith('error')) assert.fail(JSON.stringify(facts)); } };
	const post = (waitsOn: string[] = [], until?: number) => postItem(dir, { project, by: `session:${poster}`, now, waitsOn, until, task: { subject: canary, metadata: { cwd: project } } });
	const claim = (id: string, by = owner) => {
		const got = claimItem(dir, key, id, { by, now }); assert.ok(!('refusal' in got)); return got;
	};
	const replace = (item: string, waitsOn: string[]) => poolWait(dir, key, poster, [], { item, waitsOn }, now);
	const tick = async (...caps: MainCap[]) => { const watch = createPoolWatch(deps); await watch.tick([], caps, undefined, devicePool(dir)); return watch; };
	return { dir, project, key, cars, live, notices, post, claim, replace, tick, at: (ms: number) => now = start + ms, accept: (ok: boolean) => accepted = ok };
}

test('an open item nudges the coordinator at 15 min, then daily three times total across restarts, tells the poster and the tower once, then wakes the poster on landing', async () => {
	const w = rig(); w.post([car]);
	for (const [time, count] of [[first - 1, 0], [first, 1], [first + day - 1, 1], [first + day, 2], [first + 3 * day, 3], [first + 4 * day - 1, 3], [first + 4 * day, 5], [first + 12 * day, 5]] as const) {
		w.at(time); const watch = await w.tick(); await Promise.all([watch.kick(), watch.kick()]);
		assert.equal(w.notices.length, count, `at ${time}`);
	}
	assert.deepEqual(w.notices.map(n => n.to), [owner, owner, owner, poster, 'tower:undefined']);
	for (const n of w.notices) { assert.match(n.text, /car:abcdef01/); assert.doesNotMatch(n.text, /PRIVATE|工作|\n|\x1b/); }
	assert.equal(new Set(w.notices.map(n => n.key)).size, 5);
	w.cars[0]!.states.push({ state: 'landed', at: new Date(start).toISOString(), by: { role: 'train', session: other, name: 'train' } });
	await w.tick(); await w.tick(); assert.equal(w.notices.length, 6); assert.equal(w.notices.at(-1)!.to, poster);
});

test('one owner reminder covers the same link on two todos and an item; retries and the cap apply to each wait', async () => {
	const w = rig(), c = waits(car); c.waits!.push({ id: 8, uid: 't_zyxwvutsrq', links: [car] }); w.post([car]);
	w.at(first); w.accept(false); await w.tick(c); assert.equal(w.notices.length, 1);
	w.accept(true); await w.tick(c); assert.equal(w.notices[0]!.key, w.notices[1]!.key);
	for (let i = 1; i <= 3; i++) { w.at(first + i * day); await w.tick(c); }
	await w.tick(c); // the lead's or the tower's word comes a look after the waiter's
	assert.deepEqual(w.notices.map(n => n.to), [owner, owner, owner, owner, poster, 'tower:undefined'], 'one failed attempt and three delivered reminders; then one message to the waiter and one to the tower, with a line for both todos and one for the item');
	for (const n of w.notices.slice(4)) assert.match(n.text, /^sb: 2 notices about waits, one line each:\n- .*todo #7, todo #8 .*have waited.*\n- .*has waited/);
	assert.equal(Object.keys(journal(w.dir)).filter(k => k.startsWith('nudge:') && k.endsWith(':5')).length, 3);
});

test('a moved todo nudges another owner, never the waiter or its successor', async () => {
	const w = rig(), target = 't_zyxwvutsrq', wait = waits(`todo:${target}`);
	const tasks = [{ id: 9, uid: target, status: 'pending' }];
	const index = waitIndexer()({ tasks }, start);
	w.at(first);
	await w.tick({ ...wait, ...index, waits: wait.waits });
	w.at(first + day);
	writeHeir(w.dir, poster, heir, start); w.live.add(heir);
	await w.tick(wait, cap(heir, index));
	await w.tick({ ...wait, session: heir }, cap(poster, index));
	assert.equal(w.notices.length, 0);
	await w.tick(wait, cap(owner, index));
	assert.deepEqual(w.notices.map(n => n.to), [owner]);
});

const journal = (dir: string) => JSON.parse(readFileSync(join(dir, 'pool', '_sent.json'), 'utf8')) as Record<string, number>;
test('an ended lineage leaves no reminder rows behind once the seven-day retention expires', async () => {
	const w = rig(); w.at(first); await w.tick(waits(car)); assert.equal(w.notices.length, 1);
	const rows = () => Object.keys(journal(w.dir)).filter(k => k.startsWith('nudge:'));
	w.at(first + 7 * day - 1); await w.tick(cap(owner)); assert.equal(rows().length, 1);
	w.at(first + 7 * day); await w.tick(cap(owner)); assert.deepEqual(rows(), []);
});

test('a failed delivery retries the same id; handover of both ends, renumbering and a tower fallback preserve spacing', async () => {
	const w = rig(), c = waits(car); w.at(first); w.accept(false); await w.tick(c);
	w.accept(true); w.at(first + 1000); await w.tick(c);
	assert.deepEqual(w.notices.map(n => n.to), [owner, owner]); assert.equal(w.notices[0]!.key, w.notices[1]!.key);
	writeHeir(w.dir, owner, heir, start); writeHeir(w.dir, poster, other, start); w.live.add(heir);
	const moved = cap(other, { updated: w.at(first + day), waits: [{ id: 92, uid, links: [car] }] });
	await w.tick(moved); assert.equal(w.notices.length, 2);
	w.at(first + day + 1000); await w.tick(moved); assert.equal(w.notices.at(-1)!.to, heir);
	const file = join(w.dir, `${heir}.jsonl`); w.live.delete(heir);
	writeCloseout(closeoutPath(w.dir, file), { v: 1, at: start, step: 'closed', main: { session: heir, file, name: canary, workspace: 'here' }, lineage: [], runs: [], role: null });
	w.at(first + 2 * day + 1000); await w.tick(moved); w.at(first + 4 * day); await w.tick(moved); await w.tick(moved);
	assert.deepEqual(w.notices.map(n => n.to), [owner, owner, heir, 'tower:here', other, 'tower:undefined']); assert.ok(w.notices.every(n => !/PRIVATE/.test(n.text)));
});

test('a train goes to the integrator, not the train; a forming train uses its yard, and an ended or ambiguous train gets no nudge', async () => {
	const w = rig(), next = '2026-12-10-b', iso = new Date(start).toISOString();
	w.cars[0]!.states.push({ state: 'received', train: code, at: iso, by: { role: 'main', name: canary, session: other } });
	const yard = (project: string) => writeYard(w.dir, { v: 1, project, updated: iso, writer: { pid: 10, started: iso, session: owner }, trains: [{ code: next, status: 'forming', app: 'api', cars: [] }] });
	yard('demo'); const c = waits(`train:${code}`, `train:${next}`);
	w.at(first); await w.tick(c); assert.deepEqual(w.notices.map(n => n.to).sort(), [owner, other].sort());
	writeEnd(w.dir, 'demo', code, { v: 1, outcome: 'none', reason: 'no cars', at: iso, by: other, evidence: 'yard' });
	yard('second'); w.at(day + first); await w.tick(c); assert.deepEqual(w.notices.slice(2).map(n => n.to), [poster]); assert.match(w.notices[2]!.text, /landed nothing; .*ambiguous/);
});

test('local capacity proves open todo by uid or by prefix and id, never by prefix alone; a claimed item goes to its holder', async () => {
	const w = rig(), held = w.claim(w.post().id), target = 't_zyxwvutsrq';
	const tasks = [{ id: 1, uid: target, subject: canary, status: 'pending' }, { id: 2, subject: canary, status: 'in_progress' }];
	const dir = join(w.dir, 'capacity'); writeCap(dir, cap(owner, { ...waitIndexer()({ tasks }, start), todos: tasks }));
	const c = waits(`todo:${target}`, `todo:${owner}#2`, `todo:${owner}#7`, `item:${held.item.id}`);
	w.at(first); await w.tick(c, ...readCaps(dir, start, true));
	assert.deepEqual(w.notices.map(n => n.to), [owner]); assert.equal(w.notices[0]!.text.split('\n').length, 4);
	assert.ok(!w.notices[0]!.text.includes(canary) && !w.notices[0]!.text.includes('#7'));
	assert.doesNotMatch(JSON.stringify(readCaps(dir)), /t_zyxwvutsrq/);
	w.at(day + first); await w.tick(c, cap(owner, { closed: [{ id: 2, uid: target }] }));
	assert.deepEqual(w.notices.slice(1).map(n => n.to), [poster, owner]); assert.match(w.notices[1]!.text, /todo #7 .*#7, and nothing here can end that wait.*2 of 4/s);
});

test('ticket ownership uses the first doing hit, not a pending todo; a confirmed local ticket claim is enough without a todo', async () => {
	const w = rig(), dir = join(w.dir, 'capacity'), store = storeOf(w.project);
	w.post(); store.setBinding({ source: 'linear', targets: ['EX'] });
	const record = store.create('sync', { local: { title: canary, state: 'open' }, remote: { id: 'EX-2', target: 'EX', source: 'linear' } });
	assert.ok(!('refusal' in reserveTicket(w.dir, { cwd: w.project, ticket: 'EX-2', session: owner, now: start })));
	store.transactSteps(record.uid, 'ttt', [x => claimOp(x, { kind: 'user', user: 'me' }, { now: start, who: { user: 'me' }, link: () => undefined })]);
	const ticket = (id: string) => ({ id, todo: 8, status: 'in_progress' as const, since: start });
	writeCap(dir, cap(owner, { tickets: [{ ...ticket('EX-1'), status: 'pending' }] }));
	writeCap(dir, cap(other, { tickets: [ticket('ex-1')] }));
	const tick = () => w.tick(waits('ticket:EX-1', 'ticket:EX-2'), ...readCaps(dir, start, true));
	w.at(first); await tick(); assert.deepEqual(w.notices.map(n => n.to), [other, owner]);
	store.transactSteps(record.uid, 'sync', [x => releaseOp(x, { outcome: 'done', now: start + day, why: 'done' })]);
	w.at(day + first); await tick(); assert.equal(w.notices.filter(n => n.to === owner).length, 1); assert.ok(w.notices.some(n => n.to === poster && /EX-2.*landed/.test(n.text)));
});

test('wait age is per link, survives a cap refresh, and resets on removal and re-addition between looks', async () => {
	for (const kind of ['item', 'todo']) {
		const w = rig(), id = w.post().id; let index = waitIndexer(), c = cap(poster);
		const set = (ms: number, links: string[]) => {
			const now = w.at(ms); if (kind === 'item') return w.replace(id, links);
			const rows = readWaitIndex({ ...index({ tasks: [{ id: 7, uid, status: 'pending', metadata: { waitsOn: links.join(' ') } }] }, now) });
			index = waitIndexer([], rows.waits); c = cap(poster, { updated: now, ...rows });
		};
		set(day, [car]); set(day + first - 1, [car, 'car:1234567']); await w.tick(c); assert.equal(w.notices.length, 0, kind);
		w.at(day + first); await w.tick(c); assert.equal(w.notices.length, 1, kind);
		set(day + first + 1, []); set(day + first + 2, [car]); await w.tick(c); assert.equal(w.notices.length, 1);
		w.at(day + 2 * first + 2); await w.tick(c); assert.equal(w.notices.length, 2, kind);
		assert.notEqual(w.notices[0]!.key, w.notices[1]!.key); set(3 * day, []); await w.tick(c); assert.equal(w.notices.length, 2);
	}
});

test('an imported todo and its mirror nudge once; a stale copy cannot nudge after the claim ends', async () => {
	const w = rig(), { item, n } = w.claim(w.post().id, other), now = w.at(day);
	const task = { id: 42, uid: item.claim!.uid, status: 'pending', subject: canary, metadata: { waitsOn: car, pool: { item: item.id, key: w.key, claim: n } } };
	mirrorCopy(w.dir, w.key, readItem(w.dir, w.key, item.id)!, task, now);
	const c = cap(other, { updated: now, ...waitIndexer()({ tasks: [task] }, now) });
	await w.tick(c); assert.equal(w.notices.length, 0); w.at(day + first); await w.tick(c); await w.tick(c);
	assert.deepEqual(w.notices.map(n => n.to), [owner]);
	finishItem(w.dir, w.key, item.id, { n, now: w.at(2 * day) }); w.at(3 * day); await w.tick(c);
	assert.deepEqual(w.notices.map(n => n.to), [owner]);
});

test('no nudge during a time block or on unknown, ambiguous, returned, dropped or resolved waits', async () => {
	const w = rig(), c = waits(car, 'release:api/prod@1.2', 'car:7654321');
	w.post([car], start + day); w.at(first); await w.tick({ ...c, waits: [{ ...c.waits![0]!, until: start + day }] }); assert.equal(w.notices.length, 0);
	const one = w.cars[0]!; w.cars.push({ ...one, car: { ...one.car, head: car.slice(4).padEnd(40, 'f') } });
	await w.tick(c); w.cars.pop();
	for (const state of ['returned', 'dropped', 'landed'] as const) {
		one.states = [{ state, at: new Date(start).toISOString(), by: { role: 'train', session: other, name: 'train' } }]; await w.tick(c);
	}
	assert.ok(w.notices.every(n => n.to === poster));
});

test('seed 1241: every look respects age, successful-send spacing and the cap across clock jumps, retries and restarts', async () => {
	const w = rig(), c = waits(car); let seed = 1241, ms = 0, last = -Infinity, count = 0;
	for (let i = 0; i < 32; i++) {
		seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
		ms += [first, -first, 3 * day, day - 1, 1000][seed % 5]!; w.at(ms);
		const ok = seed % 3 !== 0; w.accept(ok); const before = w.notices.length; await w.tick(c);
		// The third reminder is followed by a word to the waiter and one to the tower, each until it is delivered.
		const due = count < 3 ? ms >= first && ms - last >= day : count === 3 ? ms - last >= day : count === 4;
		assert.equal(w.notices.length - before, due ? 1 : 0, `look ${i} at ${ms}`);
		if (due && ok) { last = ms; count++; }
	}
	assert.equal(count, 5);
});
