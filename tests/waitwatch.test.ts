import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readCaps, writeCap } from '../src/capacity.ts';
import { waitIndexer } from '../src/pool/waitindex.ts';
import { writeEnd } from '../src/train/board.ts';
import { devicePool, postItem, updateItem, poolKey } from '../src/pool/store.ts';
import { closeoutPath, writeCloseout } from '../src/closeout.ts';
import { recordPath, rolesDir } from '../src/roles.ts';
import { writeHeir } from '../src/carry.ts';
import { emptyCar } from '../src/train/cars.ts';
import { whereAt } from './where.ts';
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
test('a deadline wakes a timed todo and item once; links that land before a todo\'s date free it, and never what a claim holds',async()=>{
 const w=rig(); let now=w.deps.now();w.deps.now=()=>now;const until=now+50;const it=postItem(w.dir,{project:w.dir,by:`session:${waiter}`,task:{subject:'timed'},now,until});
 const cap={...w.cap,waits:[{id:2,links:[],until},{id:3,links:['car:817d7ebf1'],until},{id:4,links:['car:817d7ebf1','car:a2e6a6c1e'],until},{id:5,links:['car:817d7ebf1'],until,poolCopy:true as const}]};w.end(0,'landed');
 const tick=()=>createPoolWatch(w.deps).tick([],[cap],undefined,[it]);await tick();assert.equal(w.told.length,1);const lines=w.told[0]!.text.split('\n');assert.deepEqual(lines.filter(l=>/clear waitsOn/.test(l)).map(l=>l.slice(0,10)),['- todo #3 ']);assert.match(lines.find(l=>/#3/.test(l))!,/before its date; clear waitsOn and until/);assert.ok(!w.told.some(m=>/time reached/.test(m.text)));
 now=until;await tick();await tick();assert.equal(w.told.flatMap(m=>m.text.match(/time reached/g)??[]).length,5);assert.match(w.told.at(-1)!.text,/#4: time reached .*Its links have not all ended: look where that stands/);assert.match(w.told.at(-1)!.text,/#3: time reached .*All links reached; clear the wait/);
});
test('only known candidates count in the denominator of a prose wait', async () => {
	const w = rig(); w.end(0, 'landed');
	await createPoolWatch(w.deps).tick([], [{ ...w.cap, waits: [{ id: 38, inferred: true, links: ['car:817d7ebf1', 'car:cafeface', 'train:2026-12-09-a'] }] }]);
	assert.match(w.told[0]!.text, /1 of 1.*clear waitsOn/);
});
test('a stale capacity row cannot hand a guess from prose to the successor, but keeps the explicit deadline', async () => {
	const w = rig(); w.end(0, 'landed');
	writeHeir(w.dir, waiter, successor, w.deps.now()); w.live.add(successor);
	await createPoolWatch(w.deps).tick([], [{ ...w.cap, waits: [{ id: 38, inferred: true, links: ['car:817d7ebf1'], until: w.deps.now() - 5 }] }]);
	assert.deepEqual(w.told.map(t => t.to), [successor]);
	assert.match(w.told[0]!.text, /time reached/);
	assert.doesNotMatch(w.told[0]!.text, /clear waitsOn/);
});
test('12/10: each landing of another coordinator’s car wakes #38 once, including after rotation and restart', async () => {
	const w = rig(), watch = createPoolWatch(w.deps);
	await watch.tick([], [w.cap]); w.end(0, 'landed'); await Promise.all([watch.kick(), watch.kick()]);
	assert.deepEqual(w.told.map(t => t.to), [waiter]); assert.match(w.told[0]!.text, /#38.*car:817d7ebf1.*landed.*1 of 2/);
	writeHeir(w.dir, waiter, successor, w.deps.now()); w.live.add(successor);
	w.end(1, 'landed'); await watch.kick();
	assert.deepEqual(w.told.map(t => t.to), [waiter, successor]); assert.match(w.told[1]!.text, /car:a2e6a6c1e.*2 of 2.*clear waitsOn/);
	await createPoolWatch(w.deps).tick([], [{ ...w.cap, session: successor }]); assert.equal(w.told.length, 2);
});
test('car settle: a session that clears its waits on landed cars itself is not told of a landing, but of a return as before', async () => {
	const w = rig(), watch = createPoolWatch({ ...w.deps, settles: id => id === waiter });
	w.end(0, 'landed'); w.end(1, 'returned');
	await watch.tick([], [w.cap]);
	assert.deepEqual(w.told.map(t => t.to), [waiter]);
	assert.match(w.told[0]!.text, /car:a2e6a6c1e.*returned/);
	await createPoolWatch(w.deps).tick([], [w.cap]);
	assert.match(w.told.at(-1)!.text, /car:817d7ebf1.*landed/, 'and is told when it stops doing so');
});
test('car settle: a todo whose list is gone with it handed over tells what waits on it by its cars; one whose list still lives by that list', async () => {
	const uid = 't_zyxwvutsrq', at = '2026-12-24T00:00:00Z';
	for (const [fate, live, said] of [['rides', false, undefined], ['landed', false, /#38 waits on todo:t_zyxwvutsrq: landed/], ['back', false, /#38 waits on todo:t_zyxwvutsrq: returned: gate red \(branch fix/], ['back', true, undefined], ['landed', true, /: landed/]] as const) {
		const w = rig(), watch = createPoolWatch({ ...w.deps, todoFate: ref => ref === uid ? { where: whereAt(fate, at), holder: other } : undefined });
		const caps = [{ ...w.cap, waits: [{ ...w.cap.waits[0]!, links: [`todo:${uid}`] }] }, ...(live ? [{ ...w.cap, session: other, waits: [] }] : [])];
		await watch.tick([], caps); await watch.tick([], caps);
		assert.equal(w.told.length, said ? 1 : 0, JSON.stringify([fate, live]));
		if (said) assert.match(w.told[0]!.text, said);
	}
});
test('a landed train, pool state, closed todo by id and uid are proofs; ticket, release and missing todos stay open', async () => {
	const w = rig(), watch = createPoolWatch(w.deps), code = '2026-12-09-a';
	writeEnd(w.dir, 'mp', code, { v: 1, outcome: 'landed', commit: 'a'.repeat(40), reason: 'merged', evidence: 'yard', at: '2026-12-10T12:00:00Z', by: other });
	const item = postItem(w.dir, { project: w.dir, task: { subject: 'follow up' }, now: w.deps.now(), by: 'boss' });
	updateItem(w.dir, poolKey(w.dir).key, item.id, undefined, it => ({ ...it, state: 'dropped' }));
	const links = [`train:${code}`, `item:${item.id}`, `todo:${other}#42`, 'todo:t_zyxwvutsrq', `todo:${other}#43`, 'ticket:MP-6804', 'release:v3/prod@1.65'];
	const caps = [{ ...w.cap, waits: [{ ...w.cap.waits[0]!, links }] }, { ...w.cap, session: other, waits: [], closed: [{ id: 42, uid: 't_zyxwvutsrq' }] }];
	await watch.tick([], caps, undefined, devicePool(w.dir));
	assert.equal(w.told.length, 1); assert.match(w.told[0]!.text, new RegExp(`waits on train:${code}: landed; item:${item.id}: dropped, not done; todo:${other}#42: landed; todo:t_zyxwvutsrq: landed \\(3 of 7`));
});
test('two moves close the source numbers, but the UID wakes its waiter only on actual completion', async () => {
	const w = rig(), dir = join(w.dir, 'capacity'), final = '01ab0000', uid = 't_zyxwvutsrq';
	const links = [`todo:${other}#1`, `todo:${successor}#7`, `todo:${uid}`];
	const wait = { ...w.cap, waits: [{ id: 38, links }] };
	const save = (session: string, id: number, status: string, moved?: { moveId: string; from: string; to: string; status: string }) => {
		const prior = readCaps(dir, w.deps.now(), true).find(c => c.session === session);
		const index = waitIndexer(prior?.closed)({ tasks: [{ id, uid, status, moved }] });
		writeCap(dir, { ...w.cap, waits: [], session, ...index });
	};
	const tick = () => createPoolWatch(w.deps).tick([], [wait, ...readCaps(dir, w.deps.now(), true)]);
	save(other, 1, 'pending'); await tick(); assert.equal(w.told.length, 0);
	save(other, 1, 'deleted', { moveId: 'm1', from: other, to: successor, status: 'pending' }); await tick();
	assert.equal(w.told.length, 1, 'the UID is still open before import');
	assert.match(w.told[0]!.text, /todo:01a245c4#1: landed .*1 of 3/);
	save(successor, 7, 'pending'); await tick();
	save(successor, 7, 'in_progress'); await tick(); assert.equal(w.told.length, 1);
	save(successor, 7, 'deleted', { moveId: 'm2', from: successor, to: final, status: 'in_progress' }); await tick();
	save(final, 9, 'in_progress'); await tick();
	assert.equal(w.told.length, 2); assert.match(w.told[1]!.text, /todo:01aa0000#7: landed .*2 of 3/);
	save(final, 9, 'completed'); await tick(); await tick();
	assert.equal(w.told.length, 3); assert.match(w.told[2]!.text, /todo:t_zyxwvutsrq: landed .*3 of 3.*clear waitsOn/);
});

test('minute prune: after seven days keep only tasks still waiting in the same lineage, even across renumbering', async () => {
	const w = rig(), start = w.deps.now(), week = 7 * 86_400_000, sent = () => Object.keys(JSON.parse(readFileSync(join(w.dir, 'pool', '_sent.json'), 'utf8'))).filter(k => k.startsWith('wake:'));
	const watch = createPoolWatch(w.deps); w.end(0, 'landed');
	await watch.tick([], [w.cap, { ...w.cap, session: other }]); assert.equal(sent().length, 2);
	writeHeir(w.dir, waiter, successor, start); w.live.add(successor);
	const imported = { ...w.cap, session: successor, waits: [{ ...w.cap.waits[0]!, id: 71 }] };
	w.deps.now = () => start + week - 1; await watch.tick([], [imported]); assert.equal(sent().length, 2);
	w.deps.now = () => start + week; await watch.tick([], [imported]); assert.deepEqual(sent().map(k => k.split(':')[1]), [waiter]);
	await watch.tick([], []); assert.equal(sent().length, 1, 'a missing cap snapshot cannot prove that a wait ended');
	await watch.tick([], [{ ...imported, waits: [] }]); assert.deepEqual(sent(), []);
});

test('a purged cap does not forget the wakes of a recoverable session or its successor', async () => {
	const w = rig(), day = 86_400_000, start = w.deps.now(), watch = createPoolWatch(w.deps), file = (s: string) => join(w.dir, `${s}.jsonl`);
	w.end(0, 'landed'); await watch.tick([], [w.cap, { ...w.cap, session: other }]);
	mkdirSync(rolesDir(w.dir)); writeFileSync(recordPath(w.dir, file(waiter)), JSON.stringify({ role: 'main', workspace: 'ws', pane: 'p', tab: 't', file: file(waiter), at: start }));
	writeHeir(w.dir, other, successor, start); w.live.add(successor);
	const closed = start + 7 * day;
	writeCloseout(closeoutPath(w.dir, file(successor)), { v: 1, at: closed, step: 'closed', main: { session: successor, file: file(successor), name: 'next', workspace: 'ws' }, lineage: [], runs: [], role: null });
	const unrelated = { ...w.cap, session: 'other-main', waits: [] };
	w.deps.now = () => closed + day; await watch.tick([], [unrelated]);
	const revived = createPoolWatch(w.deps); await revived.tick([], [w.cap, { ...w.cap, session: successor }]);
	assert.equal(w.told.filter(m => m.text.includes('landed')).length, 2, 'the role and the close-out at the reopen deadline both retain the receipts');
	assert.equal(w.told.length, 3, 'one shared reminder for the other car');
	const marks = (kind: string) => Object.keys(JSON.parse(readFileSync(join(w.dir, 'pool', '_sent.json'), 'utf8'))).filter(k => k.startsWith(kind)).map(k => k.split(':')[1]);
	w.deps.now = () => closed + day + 1; await revived.tick([], [unrelated]);
	assert.deepEqual(marks('wake:'), [waiter]); assert.deepEqual(marks('nudge:'), [waiter, successor], 'the reminder is only a millisecond old');
	w.deps.now = () => closed + 8 * day; await revived.tick([], [unrelated]);
	assert.deepEqual(marks('nudge:'), [waiter], 'only the role is still recoverable');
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
	assert.equal(w.told.length, 2); const said = w.told[1]!.text;
	assert.equal(said.match(/ambiguous/g)!.length, 3); assert.match(said, /longer.*SHA.*car:.*todo:<uid>.*0 of 3/i); assert.doesNotMatch(said, /clear waitsOn/);
});

for (const sequence of ['AL', 'LA', 'LAL', 'ALA']) test(`when the car book loses a prefix, only its latest unambiguous landing counts (${sequence})`, async () => {
	const w = rig(), cars = w.deps.waitCars(), first = cars[0]!, second = cars[1]!, collision = { ...first, car: { ...first.car, head: '817d7ebf1'.padEnd(40, 'f') } };
	let time = w.deps.now(), cap = w.cap; w.deps.now = () => time; w.end(0, 'landed');
	for (const [i, state] of [...sequence].entries()) {
		if (i === 1) { writeHeir(w.dir, waiter, successor, time); w.live.add(successor); cap = { ...cap, session: successor }; }
		cars.splice(0, cars.length, first, second, ...(state === 'A' ? [collision] : [])); time++; await createPoolWatch(w.deps).tick([], [cap]);
	}
	w.end(1, 'landed'); cars.splice(0, cars.length, second); time++; await createPoolWatch(w.deps).tick([], [cap]);
	assert.equal(w.told.length, 3, 'no repeated state notice across rotation or restart');
	assert.match(w.told[2]!.text, sequence.endsWith('L') ? /2 of 2.*clear waitsOn/ : /1 of 2/);
});

test('returned is announced but not reached; an absent waiter goes to the tower', async () => {
	const w = rig(); w.live.delete(waiter); w.end(0, 'returned'); w.end(1, 'landed');
	await createPoolWatch(w.deps).tick([], [w.cap]);
	assert.deepEqual(w.told.map(t => t.to), ['tower']);
	assert.match(w.told[0]!.text, /returned.*landed.*1 of 2/); assert.doesNotMatch(w.told[0]!.text, /: clear waitsOn/);
});
