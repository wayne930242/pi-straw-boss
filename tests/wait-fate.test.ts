import assert from 'node:assert/strict';
import { closeSync, ftruncateSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { claimItem, finishItem, poolKey, postItem, readItem, returnItem, updateItem } from '../src/pool/store.ts';
import { recordPath } from '../src/roles.ts';
import { claimsReply } from '../src/server/claimops.ts';
import { waitResolver } from '../src/server/waitresolve.ts';
import { linkEnds } from '../src/server/linkends.ts';
import { parkResolver } from '../src/server/waitresolve.ts';
import { writeEnd } from '../src/train/board.ts';
import { addState, emptyCar } from '../src/train/cars.ts';
import { computer, DAY, heir, HOUR, MIN, other, owner, type Row, U, W, waiter, waits } from './wait-rig.ts';

// What becomes of a wait when its target ends without a live main to say so, or can end no more (docs/specs/2026-12-29-wait-links.md).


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
	assert.match(c.said()[0]!, /todo:t_abcdefghij: deleted, not done \(0 of 1 links reached\)\. It stays blocked: wait on what replaces it/); assert.doesNotMatch(c.said()[0]!, /take #698/);
	await c.look(HOUR); assert.equal(c.said().length, 1);
	const d = computer(); d.main(waiter, [waits(`todo:${U}`)]); d.main(owner, [{ id: 1, uid: U, status: 'completed' }]); d.main(owner, [{ id: 1, uid: U, status: 'deleted' }]);
	await d.look(); assert.match(d.said()[0]!, /: landed.*take #698/);
	const quit = computer(); quit.main(waiter, [waits(`todo:${U}`)]); quit.main(owner, [{ id: 1, uid: U, status: 'deleted' }], { live: false, ended: 'quit' });
	await quit.look(); assert.match(quit.said()[0]!, /deleted, not done/);
});

test('a target on no list, and one on the list of a closed main, are told once after an hour; one that turns up in time is not', async () => {
	const c = computer(); c.main(waiter, [waits(`todo:${U}`)]);
	await c.look(); await c.look(59 * MIN); assert.deepEqual(c.said(), []);
	await c.look(MIN); assert.match(c.said()[0]!, /nothing here can end that wait: no todo list on this computer has it\. It stays blocked: wait on another link/);
	await c.look(HOUR); c.restart(); await c.look(DAY); assert.equal(c.said().length, 1);
	const shut = computer(); shut.main(waiter, [waits(`todo:${U}`)]); shut.main(owner, [{ id: 1, uid: U, status: 'in_progress' }], { live: false, ended: 'quit' });
	await shut.look(); await shut.look(HOUR); assert.match(shut.said()[0]!, /open on the list of main 01a21df7, which has closed/);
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
		assert.deepEqual(c.said(lead ?? 'tower'), []); await c.look(MIN); assert.match(c.said(lead ?? 'tower')[0]!, /#698 of main 01a2b1d5 has waited/);
		c.restart(); await c.look(3 * DAY); assert.deepEqual([c.said().length, c.said(lead ?? 'tower').length, c.said(owner).length], [1, 1, 3]);
	}
});

test('an owner that is gone: the reminder goes to the tower, not to nobody (a parked one: away-links.test.ts)', async () => {
	const c = computer(); c.main(waiter, [waits('car:817d7ebf1')]); c.cars.push(emptyCar({ project: 'mp', app: 'v3', tickets: [], branch: 'uat', head: '817d7ebf1'.padEnd(40, '0'), coordinator: owner })); c.main(owner, [], { live: false, ended: 'quit' });
	await c.look(); await c.look(15 * MIN); assert.match(c.said('tower')[0]!, /Owner 01a21df7.*is not live\. sb: work is waiting on car:817d7ebf1/);
});

test('a car whose file is there but does not read, or that was not looked for, is not called unknown for good', async () => {
	const c = computer(), dir = join(c.dir, 'trainboard', 'mp', 'cars'); mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'api-817d7ebf1234.json'), '{"v":');
	c.main(waiter, [waits('car:817d7ebf1')]); await c.look(); await c.look(3 * DAY);
	assert.deepEqual(c.said().filter((x) => /nothing here can end/.test(x)), []);
	assert.equal((await waitResolver(computer().dir, [], [], [])('car:817d7ebf1')).unmet, undefined);
});

// ---- what the review of 12/29 found

const until = new Date(Date.parse('2026-12-29T04:00:00Z') + 20 * DAY).toISOString(), away = { waitsOn: 'timer', until };
const nobody = (told: { text: string }[]) => told.filter((m) => /no holder|nobody on this computer/.test(m.text));

test('work that is put off to a date has a holder: its waiter is not told that nobody has it', async () => {
	const held: Record<string, (c: ReturnType<typeof computer>) => void> = {
		'a todo of the same main': (c) => c.main(waiter, [waits(`todo:${U}`), { id: 1, uid: U, status: 'pending', metadata: away }]),
		'a todo of another main': (c) => { c.main(waiter, [waits(`todo:${U}`)]); c.main(owner, [{ id: 1, uid: U, status: 'pending', metadata: away }]); },
	};
	for (const [name, set] of Object.entries(held)) {
		const c = computer(); set(c); await c.look(); for (let i = 0; i < 5; i++) await c.look(DAY);
		assert.deepEqual(nobody(c.told), [], name);
	}
});

test('without a holder the notice says what was looked at, and neither that nobody has the work nor to go on without it', async () => {
	const c = computer(), it = postItem(c.dir, { project: poolKey(c.dir).project, by: `session:${heir}`, task: { subject: 'pooled' }, now: c.w.now }); c.main(waiter, [waits(`item:${it.id}`)]);
	await c.look(); await c.look(3 * DAY + 15 * MIN); await c.look(MIN);
	for (const to of [waiter, 'tower']) { const said = c.said(to).at(-1)!; assert.match(said, /no holder.*this computer.*another computer/); assert.doesNotMatch(said, /nobody|go on without/); }
});

test('a landing the predecessor alone was told of reaches the successor a day later, once; so do a deletion and a dead end', async () => {
	for (const [end, said] of [['completed', /landed.*take #698/], ['deleted', /deleted, not done/]] as const) {
		const c = computer(), wait = waits(`todo:${U}`); c.main(owner, [{ id: 1, uid: U, status: 'pending' }, wait]);
		await c.look(); c.main(owner, [{ id: 1, uid: U, status: end }, wait]); await c.look(MIN); assert.equal(c.said(owner).length, 1);
		c.main(owner, [{ id: 1, uid: U, status: end }, wait], { live: false, ended: 'quit', to: waiter, before: [[{ id: 1, uid: U, status: 'pending' }, wait]] }); c.main(waiter, [wait]);
		await c.look(23 * HOUR); assert.deepEqual(c.said(), [], 'the predecessor may have passed it on');
		for (let i = 0; i < 6; i++) await c.look(DAY);
		assert.equal(c.said().filter((t) => said.test(t)).length, 1, end);
	}
	const c = computer(); c.main(owner, [waits('car:817d7ebf1')]); await c.look(); await c.look(DAY); assert.equal(c.said(owner).length, 1);
	c.main(owner, [waits('car:817d7ebf1')], { live: false, ended: 'quit', to: waiter }); c.main(waiter, [waits('car:817d7ebf1')]);
	await c.look(DAY); await c.look(DAY); assert.equal(c.said().filter((t) => /no car with this head/.test(t)).length, 1);
});

test('what this computer has no record of may still come: the notice says so, and names no deletion', async () => {
	const c = computer(); c.main(waiter, [waits('car:817d7ebf1')]); await c.look(); await c.look(DAY);
	assert.match(c.said()[0]!, /no car with this head was ever sent here.*may still come.*ends by itself/); assert.doesNotMatch(c.said()[0]!, /nothing here can end|delete|stays blocked/);
	const by = { role: 'main' as const, name: 'i', session: owner, workspace: 'w' };
	c.cars.push(addState(emptyCar({ project: 'mp', app: 'v3', tickets: ['MP-1'], branch: 'b', head: '817d7ebf1'.padEnd(40, '0'), coordinator: owner }), { state: 'landed', at: new Date(c.w.now).toISOString(), by, fields: { commit: 'f'.repeat(40), version: '1.0.0' } }));
	await c.look(MIN); assert.match(c.said()[1]!, /landed.*take #698/);
});

test('a pool copy given back is open in the pool, not deleted; when the item then ends, that is what is told', async () => {
	for (const live of [true, false]) {
		const c = computer(), { project, key } = poolKey(c.dir), it = postItem(c.dir, { project, by: `session:${heir}`, task: { subject: 'pooled' }, now: c.w.now });
		const got = claimItem(c.dir, key, it.id, { by: owner, now: c.w.now }); assert.ok(!('refusal' in got)); const uid = got.item.claim!.uid!, metadata = { pool: { key, item: it.id, claim: got.n } };
		c.main(waiter, [waits(`todo:${uid}`)]); c.main(owner, [{ id: 1, uid, status: 'pending', metadata }]); await c.look();
		c.main(owner, [{ id: 1, uid, status: 'deleted', metadata }], live ? {} : { live, ended: 'quit' }); assert.ok(returnItem(c.dir, key, it.id, { n: got.n, now: c.w.now, why: 'not now' }));
		assert.equal(readItem(c.dir, key, it.id)!.state, 'open');
		await c.look(11 * MIN); assert.deepEqual(c.said(), []);
		const again = claimItem(c.dir, key, it.id, { by: heir, now: c.w.now }); assert.ok(!('refusal' in again)); finishItem(c.dir, key, it.id, { n: again.n, now: c.w.now });
		await c.look(11 * MIN); assert.match(c.said()[0]!, /landed.*take #698/, `live ${live}`);
	}
});

test('a todo moved to the pool ends with its item: a dropped one is told as not done', async () => {
	const c = computer(), { project, key } = poolKey(c.dir), it = postItem(c.dir, { project, by: `session:${owner}`, task: { subject: 'pooled', uid: U }, movedUid: U, now: c.w.now });
	c.main(waiter, [waits(`todo:${U}`)]); c.main(owner, [{ id: 1, uid: U, status: 'deleted', moved: { moveId: 'm', from: owner, to: 'pool', status: 'pending' } }]); await c.look(); assert.deepEqual(c.said(), []);
	updateItem(c.dir, key, it.id, undefined, (x) => ({ ...x, state: 'dropped' }));
	await c.look(MIN); await c.look(MIN); assert.equal(c.said().filter((t) => /not done/.test(t)).length, 1);
	const swept = computer(); swept.main(waiter, [waits(`todo:${U}`)]); swept.main(owner, [{ id: 1, uid: U, status: 'deleted', moved: { moveId: 'm', from: owner, to: 'pool', status: 'pending' } }]);
	await swept.look(); await swept.look(2 * HOUR); assert.deepEqual(swept.said().filter((t) => /no todo list/.test(t)), [], 'its list has it: it moved away');
});

test('the day a wait has before it counts as a dead end goes on over a handover', async () => {
	const c = computer(); c.main(owner, [waits('car:817d7ebf1')]); await c.look(); await c.look(20 * HOUR);
	c.main(owner, [waits('car:817d7ebf1')], { live: false, ended: 'quit', to: waiter }); c.main(waiter, [waits('car:817d7ebf1')]);
	await c.look(MIN); await c.look(5 * HOUR); assert.match(c.said().join('\n'), /no car with this head/);
});

test('a todo cleared away after it was completed is done, one reopened first is not; the list itself says, live or quit', async () => {
	const at = (status: string): Row[] => [{ id: 1, uid: U, status }];
	for (const live of [true, false]) for (const [before, done] of [[[at('pending')], false], [[at('pending'), at('completed')], true], [[at('completed'), at('in_progress')], false]] as const) {
		const c = computer(); c.main(owner, at('deleted'), { ...(!live && { live, ended: 'quit' }), before: [...before] }); c.main(waiter, [waits(`todo:${U}`)]);
		await c.look(); assert.match(c.said()[0] ?? 'silent', done ? /landed.*take #698/ : /deleted, not done/, JSON.stringify([live, before.map((x) => x[0]!.status)]));
	}
});

test('a guess from prose ends no date and clears no wait: the words may name more than the car', async () => {
	const by = { role: 'main' as const, name: 'i', session: owner, workspace: 'w' }, head = 'a2e6a6c1e'.padEnd(40, '0');
	for (const more of [{ until }, {}]) {
		const c = computer(); c.cars.push(addState(emptyCar({ project: 'mp', app: 'v3', tickets: ['MP-1'], branch: 'b', head, coordinator: owner }), { state: 'landed', at: '2026-12-28T13:00:00Z', by, fields: { commit: 'f'.repeat(40), version: '1.0.0' } }));
		c.main(waiter, [waits('a2e6a6c1e is live; Luna confirms the numbers', more)]); await c.look();
		assert.doesNotMatch(c.said().join('\n'), /: clear waitsOn|clear waitsOn and until/); if (!until) assert.match(c.said()[0]!, /if that is all it waits for/i);
	}
});

test('a main may be parked on a todo sb cannot find (docs/how-it-works.md, boss_wrap park)', async () => {
	const { dir } = computer(), reply = await claimsReply({ slot: { stateDir: dir, dir } as never, cars: () => [], slips: () => [] }, { cmd: 'park-links', sessions: ['s'], links: ['todo:t_abcdefghij'] } as never);
	assert.equal((reply as { refusal?: string }).refusal, undefined);
});

test('one message for each main and look, with one line for each wait', async () => {
	const c = computer(), V = 't_aaaaaaaaaa'; c.main(owner, [{ id: 1, uid: U, status: 'completed' }, { id: 2, uid: V, status: 'deleted' }]);
	c.main(waiter, [waits(`todo:${U} todo:${V}`), { ...waits(`todo:${U}`), id: 7, uid: 't_bbbbbbbbbb' }]);
	await c.look(); assert.equal(c.said().length, 1); const lines = c.said()[0]!.split('\n'); assert.equal(lines.length, 3);
	assert.match(lines[1]!, /#698 waits on todo:t_abcdefghij: landed; todo:t_aaaaaaaaaa: deleted, not done \(1 of 2 links reached\)/); assert.match(lines[2]!, /#7 waits on todo:t_abcdefghij: landed.*take #7/);
	c.restart(); await c.look(MIN); assert.equal(c.said().length, 1);
});

// ---- what the second review of 12/29 found

const list = (status: string, more: Partial<Row> = {}): Row[] => [{ id: 1, uid: U, status, ...more }];

test('a main on an older sb writes a deletion like a completion: its list tells them apart', async () => {
	const c = computer(); c.main(waiter, [waits(`todo:${U}`)]); c.main(owner, list('pending')); await c.look();
	c.main(owner, list('deleted'), { before: [list('pending')] }); c.older(owner); await c.look(MIN);
	assert.match(c.said().join('\n'), /deleted, not done/); assert.doesNotMatch(c.said().join('\n'), /take #698/);
	const done = computer(); done.main(waiter, [waits(`todo:${U}`)]); done.main(owner, list('deleted'), { before: [list('pending'), list('completed')] }); done.older(owner);
	await done.look(); assert.match(done.said()[0]!, /landed.*take #698/);
});

test('a pool copy given back is not reached by its number either', async () => {
	const c = computer(), { project, key } = poolKey(c.dir), it = postItem(c.dir, { project, by: `session:${heir}`, task: { subject: 'pooled' }, now: c.w.now });
	const got = claimItem(c.dir, key, it.id, { by: owner, now: c.w.now }); assert.ok(!('refusal' in got)); const uid = got.item.claim!.uid!, metadata = { pool: { key, item: it.id, claim: got.n } };
	c.main(waiter, [waits('todo:01a21df7#1')]); c.main(owner, [{ id: 1, uid, status: 'pending', metadata }]); await c.look();
	c.main(owner, [{ id: 1, uid, status: 'deleted', metadata }]); assert.ok(returnItem(c.dir, key, it.id, { n: got.n, now: c.w.now, why: 'not now' }));
	await c.look(MIN); assert.deepEqual(c.said(), []);
});

test('a move reaches the link to the old number, also when the main that took the todo deletes it', async () => {
	const c = computer(); c.main(waiter, [waits('todo:01a21df7#1')]);
	c.main(owner, list('deleted', { moved: { moveId: 'm', from: owner, to: heir, status: 'pending' } })); c.main(heir, [{ id: 4, uid: U, status: 'deleted' }], { before: [[{ id: 4, uid: U, status: 'pending' }]] });
	await c.look(); assert.match(c.said()[0] ?? 'silent', /landed.*take #698/);
});

test('at its date a guess from prose clears no wait, and a timer is not told that its date says nothing', async () => {
	const by = { role: 'main' as const, name: 'i', session: owner, workspace: 'w' }, head = 'a2e6a6c1e'.padEnd(40, '0'), day = new Date(Date.parse('2026-12-29T04:00:00Z') + DAY).toISOString(), c = computer();
	c.cars.push(addState(emptyCar({ project: 'mp', app: 'v3', tickets: ['MP-1'], branch: 'b', head, coordinator: owner }), { state: 'landed', at: '2026-12-28T13:00:00Z', by, fields: { commit: 'f'.repeat(40), version: '1.0.0' } }));
	c.main(waiter, [waits('a2e6a6c1e is live; Luna confirms the numbers', { until: day })]); await c.look(); await c.look(DAY);
	assert.match(c.said().at(-1)!, /time reached .*if that is all it waits for/); assert.doesNotMatch(c.said().join('\n'), /All links reached; clear the wait/);
	const timer = computer(); timer.main(waiter, [waits('timer', { until: day })]); await timer.look(); await timer.look(DAY); assert.match(timer.said()[0]!, /time reached/); assert.doesNotMatch(timer.said()[0]!, /says nothing/);
});

test('a session file longer than one string says too that a cleared todo was completed first', async () => {
	const c = computer(), file = join(c.dir, `2026_${owner}.jsonl`); c.main(waiter, [waits(`todo:${U}`)]);
	c.main(owner, list('deleted'), { live: false, ended: 'quit', before: [list('pending'), list('completed')] });
	// The conversation between the two states is a hole in the file, with a line end in each MB.
	const lines = readFileSync(file, 'utf8').trimEnd().split('\n'), last = `\n${lines.pop()!}\n`, first = `${lines.join('\n')}\n`, mb = 1 << 20, size = 540 * mb, fd = openSync(file, 'w');
	ftruncateSync(fd, size); writeSync(fd, first, 0); for (let at = mb; at < size; at += mb) writeSync(fd, '\n', at); writeSync(fd, last, size); closeSync(fd);
	assert.ok(statSync(file).size > 0x1fffffe8); await c.look(); assert.match(c.said()[0] ?? 'silent', /landed.*take #698/);
});

test('the day of a dead end goes on when no main has the wait for a look of the handover', async () => {
	const c = computer(); c.main(owner, [waits('car:817d7ebf1')]); await c.look(); await c.look(20 * HOUR);
	c.main(owner, [waits('car:817d7ebf1')], { live: false, ended: 'quit', to: waiter }); c.main(waiter, []); c.main(heir, [{ id: 3, uid: 't_cccccccccc', status: 'pending', metadata: { waitsOn: 'car:a2e6a6c1e' } }]); await c.look(MIN);
	c.main(waiter, [waits('car:817d7ebf1')]); await c.look(MIN); await c.look(5 * HOUR); assert.match(c.said().join('\n'), /no car with this head/);
});

test('a dead end that turned up and is missed again is told anew, an hour after it went', async () => {
	const c = computer(), dead = () => c.said().filter((t) => /nothing here can end/.test(t)).length; c.main(waiter, [waits(`todo:${U}`)]); await c.look(); await c.look(HOUR); assert.equal(dead(), 1);
	c.main(owner, list('pending')); await c.look(MIN); await c.look(HOUR); c.main(owner, list('pending'), { live: false, ended: 'quit' });
	await c.look(11 * MIN); await c.look(30 * MIN); assert.equal(dead(), 1); await c.look(HOUR); await c.look(HOUR); await c.look(HOUR); assert.equal(dead(), 2);
});

test('a wait set again on a todo that was reopened is woken by its second completion', async () => {
	const c = computer(); c.main(waiter, [waits(`todo:${U}`)]); c.main(owner, list('in_progress')); await c.look();
	c.main(owner, list('completed')); await c.look(MIN); assert.equal(c.said().length, 1);
	c.main(waiter, [{ id: 698, uid: W, status: 'in_progress' }]); await c.look(MIN); c.main(owner, list('in_progress')); await c.look(HOUR);
	c.main(waiter, [waits(`todo:${U}`)]); await c.look(MIN); c.main(owner, list('completed')); await c.look(HOUR); assert.equal(c.said().length, 2); await c.look(HOUR); assert.equal(c.said().length, 2);
	c.main(owner, list('in_progress')); await c.look(HOUR); c.main(owner, list('completed')); await c.look(HOUR); assert.equal(c.said().length, 2, 'a wait that stood all along was told already');
});

test('a todo completed, reopened and deleted within minutes is told as deleted: what its list said before is asked again', async () => {
	const c = computer(); c.main(waiter, [waits(`todo:${U}`)]); c.main(owner, list('completed')); await c.look(); assert.match(c.said()[0]!, /landed/);
	c.main(owner, list('in_progress'), { before: [list('completed')] }); await c.look(MIN); c.main(owner, list('deleted'), { before: [list('completed'), list('in_progress')] });
	await c.look(MIN); assert.match(c.said()[1] ?? 'silent', /deleted, not done/);
});

test('a list that `todo clear` emptied still says what became of its todos', async () => {
	for (const [before, said] of [[[list('pending'), list('completed')], /landed.*take #698/], [[list('pending')], /deleted, not done/]] as const) {
		const c = computer(); c.main(waiter, [waits(`todo:${U}`)]); c.main(owner, [], { live: false, ended: 'quit', before: [...before] });
		await c.look(); assert.match(c.said()[0] ?? 'silent', said);
	}
});

test('a main that cannot be told, or a lead that cannot be looked up, holds back no other main', async () => {
	const c = computer(), V = 't_aaaaaaaaaa'; c.main(owner, [...list('completed'), { id: 2, uid: V, status: 'pending' }]);
	c.broken.set(waiter, 'throws'); c.main(waiter, [waits(`todo:${U}`)]); c.main(heir, [{ ...waits(`todo:${U}`), id: 5, uid: 't_bbbbbbbbbb' }]);
	await c.look(); assert.match(c.said(heir)[0] ?? 'silent', /landed.*take #5/); assert.ok(c.logged.includes('wait-told-not'));
	c.broken.clear(); await c.look(MIN); assert.match(c.said()[0] ?? 'silent', /landed.*take #698/, 'tried again at the next look'); assert.equal(c.said(heir).length, 1);
	const d = computer(); d.lead.throws = true; d.main(waiter, [waits(`todo:${U}`)]); d.main(owner, list('pending')); await d.look();
	for (const t of [15 * MIN, DAY, DAY, DAY]) await d.look(t);
	d.main(heir, [{ id: 9, uid: V, status: 'completed' }, { ...waits(`todo:${V}`), id: 5, uid: 't_bbbbbbbbbb' }]); await d.look(MIN);
	assert.match(d.said(heir)[0] ?? 'silent', /landed.*take #5/); assert.match(d.said('tower')[0] ?? 'silent', /#698 of main 01a2b1d5 has waited/, 'the tower stands in for the lead'); assert.ok(d.logged.includes('wait-lead-unread'));
});

// sb lighter, part 3 (2027-01-02): "nothing to answer", it says, and 16 of 25 in 36 hours were answered by nothing. The first still wakes: an idle standing main has no other reminder (LT-F002).
test('the first reminder that work waits on an owner wakes it, the later ones are notes for its next turn; the end of a wait still wakes its waiter', async () => {
	const c = computer(); c.main(owner, [{ id: 1, uid: U, status: 'in_progress' }]); c.main(waiter, [{ id: 2, uid: W, status: 'pending', metadata: { waitsOn: `todo:${U}` } }]);
	await c.look(); await c.look(16 * MIN);
	for (const t of [DAY, DAY]) await c.look(t);
	const reminders = c.told.filter((m) => m.to === owner); for (const m of reminders) assert.match(m.text, /work is waiting on/);
	assert.deepEqual(reminders.map((m) => m.calm), [undefined, true, true]);
	c.main(owner, [{ id: 1, uid: U, status: 'completed' }]); await c.look(); await c.look();
	const ends = c.told.filter((m) => m.to === waiter); assert.equal(ends.length, 1); assert.equal(ends[0]!.calm, undefined);
});
