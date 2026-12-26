import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { World, until } from './fakes.ts';
import { AUTO_FILE, seal } from '../src/autostate.ts';
import { ServerWorld } from './server-world.ts';
import { deferBoss, keepAnswer } from '../src/parkboss.ts';
import { changePark } from '../src/roles.ts';
import { commandRecord } from '../src/seat.ts';
import { createDeadWatch, type DeadWatchDeps } from '../src/server/deadwatch.ts';
import { parkRole, parkedRoles, recordPath, rolesDir } from '../src/roles.ts';
import { DAY, HOUR } from '../src/waitparking.ts';
import { deliverPark } from '../src/parkdelivery.ts';
import { readLedger } from '../src/revive.ts';
import { latestReceipt } from '../src/commandmail.ts';

const start = new Date(2026, 11, 25, 9).getTime(); // Friday
function rig() {
	const world = new World(), dir = world.stateDir, root = join(dir, 'sessions'), seat = commandRecord(dir);
	mkdirSync(root, { recursive: true }); mkdirSync(rolesDir(dir), { recursive: true });
	const clock = { now: start, away: false, red: false, fail: false };
	const rows = () => parkedRoles(dir).sort((a, b) => a.park.session.localeCompare(b.park.session));
	const notices: string[] = [], prompts: { to: string; text: string }[] = [], deliveries: { to: string; text: string }[] = [];
	const send = async (to: string, text: string) => { deliveries.push({ to, text }); return { status: 'sent' }; };
	const d: DeadWatchDeps = { stateDir: dir, root, now: () => clock.now, run: async () => JSON.stringify({ result: { panes: [] } }), sessions: async () => [], recovering: () => false,
		workspaces: async () => [{ workspace: 'wA', checkout: dir }], notice: (_ws, text) => !!notices.push(text), log(event, facts) { if (event === 'dead-sweep-failed') assert.fail(String(facts.why)); },
		parking: { red: () => clock.red, present: () => !clock.away, answered: () => false,
			deliver: async (_ws, to, text) => { prompts.push({ to, text }); return { status: 'sent' }; },
			revive: async (_ws, request) => {
				if (clock.fail) throw new Error('launcher failed');
				const record = rows().find(r => r.park.session === request.session)!;
				await deliverPark(dir, { record, session: request.session, file: record.file, verdict: { state: 'dead', reason: 'parked' } }, send, d.now);
			},
		},
	};
	function add(n: number, end = 8 * DAY) {
		const id = `beefface-0000-4000-8000-00000000000${n}`, file = join(root, `stamp_${id}.jsonl`);
		writeFileSync(file, JSON.stringify({ type: 'session', id, cwd: dir }) + '\n');
		writeFileSync(recordPath(dir, file), JSON.stringify({ role: 'main', workspace: 'wA', tab: `t${n}`, pane: `p${n}`, file, at: start }));
		parkRole(dir, file, `p${n}`, start, { session: id, name: `Build ${n}`, why: 'testing', until: start + end, links: [], tickets: [], boss: { need: `File ${n}`, next: start + HOUR } }); return id;
	}
	function grant(id: string, parkRounds = true) { const l = seat.lock(id); assert.ok(l.ok); seat.write({ holder: id, at: clock.now, parkRounds }); return l.release; }
	return { world, dir, d, clock, rows, prompts, deliveries, notices, grant, add, sweep: () => createDeadWatch(d).sweep() };
}

test('two file waits, no question while away; one wake at return even after a server restart, addressed to the new seat after a pass', async t => {
	const w = rig(), leave = w.grant('A'); t.after(leave); w.add(1); w.add(2);
	await w.sweep(); assert.equal(w.prompts.length, 0);
	w.clock.now += HOUR; w.clock.away = true; await w.sweep(); assert.equal(w.prompts.length, 0);
	w.clock.away = false; await w.sweep(); await w.sweep();
	assert.deepEqual(w.prompts.map(x => x.to), ['A']);
	leave(); t.after(w.grant('B')); await w.sweep(); assert.deepEqual(w.prompts.map(x => x.to), ['A', 'B']);
});
async function holder(w: ReturnType<typeof rig>, input: string[], server?: ServerWorld) {
	const ticks = new Set<() => void>();
	const a = w.world.agent({ id: 'alpha', name: 'Alpha', pane: 'wA:p1', tab: 'wA:t1', ui: true, deps: { now: w.d.now, server: server?.server(server.ctx()), face: { every: fn => { ticks.add(fn); return () => { ticks.delete(fn); }; } } } });
	const submit = a.terminalEditor();
	a.file = join(w.dir, 'session_alpha.jsonl'); await a.start(); await a.promote();
	const yes = a.tool('boss_duty', { command: true, reason: 'Handle questions' }); await until(() => a.dialogs.length, 'seat'); a.dialogs[0]!.settle(true); await yes;
	const menus: string[][] = [], titles: string[] = [];
	Object.assign(a.ui, { select: async (title: string, items: string[]) => { titles.push(title); menus.push(items); const pick = input.shift(); return items.find(i => i.includes(pick ?? 'leave')); }, input: async () => input.shift() });
	return { a, submit, menus, titles, tick: () => ticks.forEach(fn => fn()), show: () => a.fire('message_start', { message: { role: 'custom', customType: 'intercom_message', details: { message: { content: { text: w.prompts.at(-1)?.text } } } } }) };
}
test('one question shows both rows; a path survives failure, drop wakes with his choice and recovery is reported once', async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const path = '/tmp/generated  path.png', h = await holder(w, ['Done', path, 'Drop']);
	const id = w.add(1); w.add(2); w.clock.now += HOUR; await w.sweep(); await h.show();
	await until(() => w.rows().every(r => r.park.wake), 'both answers');
	assert.match(h.menus[0]!.join(' '), /Build 1.*File 1/); assert.match(h.menus[0]!.join(' '), /Build 2.*File 2/);
	assert.equal(latestReceipt(w.dir, 'out')?.received, false);
	w.clock.fail = true; await w.sweep(); await w.sweep(); await w.sweep(); assert.equal(w.notices.length, 2);
	const row = w.rows()[0]!; assert.equal(row.park.session, id); assert.match(readLedger(w.dir, row.file).missed[0]!.text, /generated  path/);
	w.clock.fail = false; w.d.sessions = async () => w.rows().map(r => ({ id: r.park.session, name: r.park.name }));
	w.d.parking!.deliver = async (_ws, to, text) => { w.deliveries.push({ to, text }); return { status: 'sent' }; };
	await w.sweep(); assert.equal(w.deliveries.length, 2); assert.ok(w.deliveries.find(x => x.to === id)!.text.includes(path));
	assert.match(w.deliveries.find(x => x.to !== id)!.text, /drop/i); assert.deepEqual(w.rows(), []); assert.equal(latestReceipt(w.dir, 'out')?.received, true);
});
test('not yet: choose a date, or next working day at ten. Ask before a deadline, at most twice a day across all rows', async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const later = start + 3 * HOUR;
	const h = await holder(w, ['Not yet', '', 'Not yet', new Date(later).toISOString(), 'Not yet', '']);
	w.add(1); w.add(2); w.add(3, 6 * HOUR); w.clock.now += HOUR; await w.sweep(); await h.show();
	await until(() => w.rows()[2]?.park.boss?.next === start + 5 * HOUR, 'last date recorded');
	assert.deepEqual(w.rows().map(r => r.park.boss?.next), [start + 3 * DAY + HOUR, later, start + 5 * HOUR]);
	w.clock.now = later; await w.sweep(); await h.show(); w.clock.now = start + 5 * HOUR; await w.sweep(); assert.equal(w.prompts.length, 2);
});
test('the holder can give the parked main an unsolicited verbatim quote through call_peer', async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const h = await holder(w, []), id = w.add(1);
	const { submit } = h, quote = 'Here is the file: /tmp/blue.csv'; submit(quote);
	await h.a.fire('input', { source: 'interactive', text: quote }); await h.a.fire('message_start', { message: { role: 'user', content: quote } });
	await h.a.tool('call_peer', { to: 'main', of: id, quote, message: 'File received' }); await w.sweep();
	assert.deepEqual(w.deliveries.map(x => x.to), [id]); assert.ok(w.deliveries[0]!.text.includes(quote)); assert.deepEqual(w.rows(), []);
});
test('an answer begun at one holder finishes at the original tab even across a handover', async t => {
	const w = rig(); t.after(() => w.world.stopAll()); w.clock.now += HOUR; const h = await holder(w, ['Done']), id = w.add(1);
	let finish: (answer: string) => void = () => assert.fail('no input');
	let opened = false; Object.assign(h.a.ui, { input: () => new Promise<string>(resolve => { finish = resolve; opened = true; }) });
	await w.sweep(); const showing = h.show(); await until(() => opened, 'input');
	w.world.autoMains({ now: w.d.now }); const handoff = join(w.dir, 'handoff.md'); writeFileSync(handoff, 'Keep asking.');
	await h.a.tool('boss_handover', { handoff, reason: 'context' });
	const b = w.world.agents.find(x => x.id.startsWith('opened-'))!; await b.fire('agent_settled'); await w.world.quiet();
	assert.equal(commandRecord(w.dir).owner(), b.id); finish('The blue sample.'); await showing; await w.sweep();
	assert.deepEqual(w.deliveries.map(x => x.to), [id]); assert.match(w.deliveries[0]!.text, /The blue sample/);
});
test('/boss wait shows which tab needs a file and can wake that tab only', async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const sw = new ServerWorld(); t.after(() => sw.close()); const h = await holder(w, ['Build 2'], sw); w.add(1); w.add(2);
	await h.a.command('wait'); assert.match(h.menus[0]?.join(' ') ?? '', /Wake now.*Build 2.*File 2/);
	assert.deepEqual(w.rows().map(r => !!r.park.wake), [false, true]);
});
for (const end of [14, 21]) test(`an overnight deadline at +${end} hours gets the last daytime slot`, t => {
	const w = rig(); t.after(w.grant('A')); w.add(1, end * HOUR); deferBoss(w.dir, w.rows()[0]!, start + 6 * HOUR);
	assert.equal(w.rows()[0]!.park.boss!.next, start + 12 * HOUR - 60000);
});
test('Friday spent both rounds before he left; Saturday does not cost him a round', async t => {
	const w = rig(); t.after(w.grant('A')); w.add(1); const seat = commandRecord(w.dir); seat.write({ ...seat.read(), rounds: [start, start + HOUR] });
	w.clock.now += 2 * HOUR; w.clock.away = true; await w.sweep(); w.clock.now += DAY; w.clock.away = false; await w.sweep();
	assert.equal(w.prompts.length, 0); assert.equal(w.rows()[0]!.park.boss!.next, start + 3 * DAY + HOUR);
});
test('View card reports an unreadable card once and keeps the same row', async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const h = await holder(w, ['View card', 'Not now']); w.add(1); const r = w.rows()[0]!;
	changePark(w.dir, r.file, r.ended.at, p => ({ ...p, boss: { ...p.boss!, card: 'W1' } }));
	w.clock.now += HOUR; await w.sweep(); await h.show(); await w.world.quiet();
	assert.equal(h.a.notices.filter(m => /W1.*read/.test(m.text)).length, 1); assert.deepEqual(h.menus[1], h.menus[0]);
});
for (const end of ['timeout', 'wake', 'live']) test(`protect the reply while typing: ${end}`, async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const h = await holder(w, ['Done']), id = w.add(1); w.clock.now += HOUR;
	const input = Promise.withResolvers<string | undefined>(), seen: AbortSignal[] = [];
	Object.assign(h.a.ui, { input: (_title: string, _hint: unknown, opts: { signal: AbortSignal }) => { seen.push(opts.signal); opts.signal.addEventListener('abort', () => input.resolve(undefined)); return input.promise; } });
	await w.sweep(); await h.show(); await until(() => seen.length, 'input'); h.submit.key('private draft', '');
	const r = w.rows()[0]!;
	if (end === 'timeout') {
		w.clock.now += 61000; h.tick(); assert.equal(seen[0]!.aborted, false); w.clock.now += 239000; h.tick(); await w.world.quiet();
		assert.equal(seen[0]!.aborted, true); assert.equal(h.a.notices.filter(n => /not sent/.test(n.text)).length, 1); assert.doesNotMatch(JSON.stringify(h.a.notices), /private draft/); return;
	}
	changePark(w.dir, r.file, r.ended.at, p => ({ ...p, wake: 'ready' }));
	if (end === 'wake') { h.tick(); assert.equal(seen[0]!.aborted, false); input.resolve('blue'); await w.world.quiet(); assert.match(readLedger(w.dir, r.file).missed[0]!.text, /blue/); return; }
	await w.sweep(); const live = w.world.agent({ id, name: 'Build 1', pane: 'wA:p2', tab: 'wA:t2' }); await live.start(); await live.promote();
	input.resolve('blue'); await w.world.quiet(); const hit = w.world.broker.delivered.find(x => x.to === id && x.message.includes('blue')); assert.ok(hit);
	assert.equal(latestReceipt(w.dir, 'out')?.received, false);
	await live.fire('message_start', { message: { role: 'custom', customType: 'intercom_message', details: { from: { id: h.a.id }, message: { content: { text: hit.message } } } } });
	assert.equal(latestReceipt(w.dir, 'out')?.received, true);
});
test('a new confirm waits for the typed reply, then takes the slot without a second round menu', async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const h = await holder(w, ['Done']); w.add(1); w.add(2); w.clock.now += HOUR;
	const input = Promise.withResolvers<string>(), entered = Promise.withResolvers<void>();
	Object.assign(h.a.ui, { input: () => { entered.resolve(); return input.promise; } });
	await w.sweep(); await h.show(); await entered.promise;
	const give = h.a.tool('boss_duty', { command: false, reason: 'leaving' }); await w.world.quiet();
	assert.equal(h.a.dialogs.length, 1); input.resolve('sent first'); await until(() => h.a.dialogs.length === 2, 'confirm');
	assert.equal(h.menus.length, 1); assert.match(readLedger(w.dir, w.rows()[0]!.file).missed[0]!.text, /sent first/);
	h.a.dialogs[1]!.settle(true); await give;
});
test('a long need is complete once in the title, with one-line options and the act first', async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const h = await holder(w, []); w.add(1); const r = w.rows()[0]!;
	const need = 'Please review ' + '這份資料'.repeat(100);
	changePark(w.dir, r.file, r.ended.at, p => ({ ...p, boss: { ...p.boss!, need } }));
	w.clock.now += HOUR; await w.sweep(); await h.show(); await until(() => h.menus.length, 'round');
	assert.equal(h.titles[0]!.split(need).length, 2); assert.match(h.menus[0]![1]!, /^Done.*Build 1.*Please review/);
	assert.ok(h.menus[0]!.every(o => !o.includes(need) && !o.includes('\n')));
});
test('a crossing wake keeps the reply and the redraw omits both answered rows', async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const h = await holder(w, ['Done']); w.add(1); w.add(2); w.add(3);
	Object.assign(h.a.ui, { input: async () => {
		const rows = w.rows(); changePark(w.dir, rows[0]!.file, rows[0]!.ended.at, p => ({ ...p, wake: 'check ended' }));
		keepAnswer(w.dir, rows[1]!, 'outside', 'received elsewhere', w.clock.now); return '/tmp/generated.csv';
	} });
	w.clock.now += HOUR; await w.sweep(); await h.show(); await until(() => h.menus.length === 2, 'redraw');
	assert.doesNotMatch(h.menus[1]!.join(' '), /Build [12]/); assert.match(h.menus[1]![1]!, /3\. Build 3/);
	await w.sweep(); assert.equal(w.deliveries.length, 2); assert.ok(w.deliveries.some(d => d.text.includes('/tmp/generated.csv')));
});
test('no wake menu without a server', async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const h = await holder(w, ['Build 1']); w.add(1); await h.a.command('wait');
	assert.equal(h.menus.length, 0); assert.equal(w.rows()[0]?.park.wake, undefined);
});
test('the outcome of a card closed without a press wakes its tab instead of asking again', async t => {
	const w = rig(); t.after(w.grant('A')); w.add(1); const r = w.rows()[0]!;
	changePark(w.dir, r.file, r.ended.at, p => ({ ...p, boss: { ...p.boss!, card: 'W1' } }));
	w.d.parking!.answered = (_ws, _session, _since, card) => card === 'W1' && 'W1 resolved';
	w.clock.now += HOUR; await w.sweep(); assert.equal(w.prompts.length, 0); assert.match(w.deliveries[0]!.text, /W1 resolved/);
});
test('another running tower carries the round without a head or local tower', async () => {
	const { wakeCarrier } = await import('../src/server/towercore.ts');
	const live = { client: 'other', stopped: false };
	assert.equal(wakeCarrier([undefined, { client: 'gone', stopped: true }, live]), live);
});
test('legacy seat is vacant for rounds', async t => {
	const w = rig(); t.after(w.grant('old', false)); w.add(1); w.clock.now += HOUR; await w.sweep();
	assert.equal(w.prompts.length, 0); assert.equal(w.deliveries.length, 1);
});
test('a due row after closing with both rounds spent does not slip through on Saturday', async t => {
	const w = rig(); t.after(w.grant('A')); w.add(1); w.clock.now = start + 13 * HOUR;
	const seat = commandRecord(w.dir); seat.write({ ...seat.read(), rounds: [start, start + HOUR] }); await w.sweep();
	w.clock.now = start + DAY; await w.sweep(); assert.equal(w.prompts.length, 0);
});
test('night is quiet; after two rounds the next ask goes to the next working morning', async t => {
	const w = rig(); t.after(w.grant('A')); w.add(1); w.clock.now = start + 12 * HOUR; await w.sweep();
	w.clock.now += 3 * HOUR; await w.sweep(); assert.equal(w.prompts.length, 0);
	w.clock.now += 9 * HOUR; const seat = commandRecord(w.dir); seat.write({ ...seat.read(), rounds: [w.clock.now, w.clock.now] }); await w.sweep();
	assert.equal(w.rows()[0]!.park.boss!.next, start + 3 * DAY + HOUR);
});
test('a prompt that reaches the editor at 21:00 does not count', async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const h = await holder(w, []); w.add(1);
	w.clock.now = start + 12 * HOUR - 1; await w.sweep(); w.clock.now++; await h.show(); await w.world.quiet();
	assert.equal(h.menus.length, 0); assert.equal(commandRecord(w.dir).read().rounds?.length ?? 0, 0);
});
test('not yet survives a new round key', t => {
	const w = rig(); t.after(w.grant('A')); w.add(1); const r = w.rows()[0]!;
	changePark(w.dir, r.file, r.ended.at, p => ({ ...p, boss: { ...p.boss!, round: 'new' } })); deferBoss(w.dir, r, start, start + DAY);
	assert.equal(w.rows()[0]!.park.boss!.next, start + DAY);
});
test('draft prevents counting; safe first option and stable numbers; escape retries in three hours', async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const h = await holder(w, ['Drop', 'Not now']); w.add(1); w.add(2);
	Object.assign(h.a.ui, { getEditorText: () => 'writing' }); w.clock.now += HOUR; await w.sweep(); await h.show();
	assert.equal(commandRecord(w.dir).read().rounds?.length ?? 0, 0);
	Object.assign(h.a.ui, { getEditorText: () => '' }); w.clock.now += 600000; await w.sweep(); await h.show(); await until(() => h.menus.length === 2, 'redraw');
	assert.equal(h.menus[0]![0], 'Not now'); assert.match(h.menus[1]![1]!, /Done.*2.*Build 2/);
	assert.equal(w.rows()[1]!.park.boss!.next, w.clock.now + 3 * HOUR);
});
for (const end of ['quiet', 'answered', 'shutdown', 'auto', 'seat']) test(`the round releases the handler and aborts on ${end}`, async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const h = await holder(w, []); w.add(1); w.clock.now += HOUR; await w.sweep();
	let signal: AbortSignal | undefined, returned = false;
	Object.assign(h.a.ui, { select: (_: string, _items: string[], opts: {signal?: AbortSignal}) => new Promise<void>(resolve => { signal = opts.signal; signal?.addEventListener('abort', () => resolve()); }) });
	void h.show().then(() => { returned = true; }); await until(() => returned && signal, 'nonblocking dialog');
	if (end === 'quiet') w.clock.now += 60000;
	if (end === 'answered') keepAnswer(w.dir, w.rows()[0]!, 'outside', 'done', w.clock.now);
	if (end === 'auto') {
		writeFileSync(join(w.dir, AUTO_FILE), JSON.stringify(seal({ v: 1, rev: 1, on: true, since: new Date(w.clock.now).toISOString(), by: { via: 'pi', name: 'test' } })));
		await h.a.fire('tool_execution_start', { toolCallId: 'now', toolName: 'board_read', args: {} });
	}
	if (end === 'seat') {
		const give = h.a.tool('boss_duty', { command: false, reason: 'leaving' }); await until(() => h.a.dialogs.length > 1, 'leave'); h.a.dialogs.at(-1)!.settle(true); await give;
	}
	if (end === 'shutdown') await h.a.stop(); h.tick(); assert.ok(signal?.aborted);
});
for (const failed of [false, true]) test(`quote by exact name after wake, twice failed: ${failed}`, async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const h = await holder(w, []); w.add(1); const r = w.rows()[0]!;
	changePark(w.dir, r.file, r.ended.at, p => ({ ...p, wake: 'ready' })); w.clock.fail = failed; w.clock.red = !failed; await w.sweep(); await w.sweep();
	assert.equal(!!w.rows()[0]!.park.failed, failed); const quote = 'Use the blue sample.'; h.submit(quote);
	await h.a.fire('input', { source: 'interactive', text: quote }); await h.a.fire('message_start', { message: { role: 'user', content: quote } });
	await h.a.tool('call_peer', { to: 'main', of: 'Build 1', quote, message: 'Sample' }); w.clock.fail = w.clock.red = false; await w.sweep();
	assert.equal(w.deliveries.length, 1); assert.ok(w.deliveries[0]!.text.includes(quote));
});
test('several red sweeps must not build a backlog of immediate vacancy wakes', async () => {
	const w = rig(); for (let i = 1; i <= 7; i++) w.add(i);
	w.clock.red = true; await w.sweep(); await w.sweep(); await w.sweep();
	w.clock.red = false; await w.sweep(); assert.ok(w.deliveries.length > 0 && w.deliveries.length <= 3);
	await w.sweep(); await w.sweep(); assert.equal(w.deliveries.length, 7);
});
test('vacancy reopens a few at a time; red pressure delays both conversations', async () => {
	const w = rig(); w.add(1); w.add(2); w.clock.red = true; await w.sweep();
	assert.equal(w.deliveries.length, 0); assert.ok(w.rows().every(r => r.park.red));
	w.clock.red = false; await w.sweep(); assert.equal(w.deliveries.length, 2); assert.deepEqual(w.rows(), []);
});
