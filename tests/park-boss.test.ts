import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { World, until } from './fakes.ts';
import { commandRecord } from '../src/seat.ts';
import { createDeadWatch, type DeadWatchDeps } from '../src/server/deadwatch.ts';
import { parkRole, parkedRoles, recordPath, rolesDir } from '../src/roles.ts';
import { DAY, HOUR } from '../src/waitparking.ts';
import { deliverPark } from '../src/parkdelivery.ts';
import { readLedger, type DeadRow } from '../src/revive.ts';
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
				await deliverPark(dir, { record, session: request.session, file: record.file } as DeadRow, send, d.now);
			},
		},
	};
	function add(n: number, end = 8 * DAY) {
		const id = `beefface-0000-4000-8000-00000000000${n}`, file = join(root, `stamp_${id}.jsonl`);
		writeFileSync(file, JSON.stringify({ type: 'session', id, cwd: dir }) + '\n');
		writeFileSync(recordPath(dir, file), JSON.stringify({ role: 'main', workspace: 'wA', tab: `t${n}`, pane: `p${n}`, file, at: start }));
		parkRole(dir, file, `p${n}`, start, { session: id, name: `Build ${n}`, why: 'testing', until: start + end, links: [], tickets: [], boss: { need: `File ${n}`, next: start + HOUR } }); return id;
	}
	function grant(id: string) { const l = seat.lock(id); assert.ok(l.ok); seat.write({ holder: id, at: clock.now }); return l.release; }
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
async function holder(w: ReturnType<typeof rig>, input: string[]) {
	const a = w.world.agent({ id: 'alpha', name: 'Alpha', pane: 'wA:p1', tab: 'wA:t1', ui: true, deps: { now: w.d.now } });
	const submit = a.terminalEditor();
	a.file = join(w.dir, 'session_alpha.jsonl'); await a.start(); await a.promote();
	const yes = a.tool('boss_duty', { command: true, reason: 'Handle questions' }); await until(() => a.dialogs.length, 'seat'); a.dialogs[0]!.settle(true); await yes;
	const menus: string[][] = [];
	Object.assign(a.ui, { select: async (_title: string, items: string[]) => { menus.push(items); const pick = input.shift(); return items.find(i => i.includes(pick ?? 'leave')); }, input: async () => input.shift() });
	return { a, submit, menus, show: () => a.fire('message_start', { message: { role: 'custom', customType: 'intercom_message', details: { message: { content: { text: w.prompts.at(-1)?.text } } } } }) };
}
test('one question shows both rows; a path survives failure, drop wakes with his choice and recovery is reported once', async t => {
	const w = rig(); t.after(() => w.world.stopAll()); const path = '/tmp/generated  path.png', h = await holder(w, ['Done', path, 'Drop']);
	const id = w.add(1); w.add(2); w.clock.now += HOUR; await w.sweep(); await h.show();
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
	const w = rig(); t.after(() => w.world.stopAll()); const h = await holder(w, ['Build 2']); w.add(1); w.add(2);
	await h.a.command('wait'); assert.match(h.menus[0]?.join(' ') ?? '', /Wake now.*Build 2.*File 2/);
	assert.deepEqual(w.rows().map(r => !!r.park.wake), [false, true]);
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
