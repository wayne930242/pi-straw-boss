import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { awayOf } from '../src/away.ts';
import { lineOf } from '../src/lines.ts';
import { join as enterLine } from '../src/lineops.ts';
import { createQueue, queueDir } from '../src/capqueue.ts';
import { writeCap } from '../src/capacity.ts';
import type { ReviveRequest } from '../src/opener.ts';
import { postItem } from '../src/pool/store.ts';
import { parkWelcome, type DeadRow } from '../src/revive.ts';
import { loadRecord, recordPath, rolesDir } from '../src/roles.ts';
import { commandRecord } from '../src/seat.ts';
import { createDeadWatch, type DeadWatchDeps } from '../src/server/deadwatch.ts';
import { claimsReply } from '../src/server/claimops.ts';
import { slotOf } from '../src/server/record.ts';
import { callControl } from '../src/server/socket.ts';
import { noteSignal } from '../src/signalseen.ts';
import { FakeHerdr, until, World } from './fakes.ts';
import { answer, hour, link, loop, loopFile, minuteOf, parkRig } from './park-rig.ts';
import { TowerWorld } from './tower-world.ts';

// A tab he closes himself while every open todo waits is put away with those waits; a crash, a Herdr stop and a tab with work left stay what they were (the boss, 2026-12-29).

const MIN = 60_000;
/** The server's look over one workspace with one main in pane wA:p40, live at first. */
function rig(metadata: object = { waitsOn: 'timer', until: new Date(Date.now() + 6 * hour).toISOString() }, record: object = {}) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'sb-hand-'))), dir = join(root, 'state'), sessions = join(root, 'sessions'), clock = { now: Date.now() }, session = randomUUID();
	mkdirSync(rolesDir(dir), { recursive: true }); mkdirSync(sessions);
	const file = join(sessions, `stamp_${session}.jsonl`), role = recordPath(dir, file), herdr = new FakeHerdr(), notices: string[] = [], calls: ReviveRequest[] = [];
	const list = (...tasks: object[]) => {
		writeFileSync(file, [{ type: 'session', version: 3, id: session, cwd: root }, { type: 'session_info', name: 'Weekly cut' }, { type: 'custom', id: 'a', parentId: null, customType: 'todo/v1', data: { v: 1, sessionId: session, tasks, nextId: 9 } }].map(x => JSON.stringify(x)).join('\n') + '\n');
		utimesSync(file, (clock.now - 10 * MIN) / 1000, (clock.now - 10 * MIN) / 1000);
	};
	list({ id: 1, subject: 'Cut the release', status: 'pending', metadata });
	writeFileSync(role, JSON.stringify({ role: 'main', pane: 'wA:p40', tab: 'wA:t40', workspace: 'wA', file, at: clock.now - hour, ...record }));
	const pane = herdr.addPane('wA:p40', 'wA:t40'), data = { live: true, recovering: false, refusal: undefined as string | undefined };
	pane.agent_session = { value: file } as never;
	const d = { stateDir: dir, root: sessions, run: herdr.runFor('none'), now: () => clock.now, sessions: async () => data.live ? [{ id: session, name: 'Weekly cut' }] : [], recovering: () => data.recovering,
		workspaces: async () => [{ workspace: 'wA', checkout: root }], notice: (_ws: string, text: string) => !!notices.push(text), log: (event: string, f: { why?: string }) => { if (/failed/.test(event)) assert.fail(f.why); },
		parking: { red: () => false, answered: () => false, refuses: async () => data.refusal, revive: async (_ws: string, r: ReviveRequest) => { calls.push(r); data.live = true; } } } as unknown as DeadWatchDeps;
	let watch = createDeadWatch(d);
	const sweep = async (ms = 0) => { clock.now += ms; await watch.sweep(); await watch.checksSettled(); };
	/** Herdr closed this pane or tab because somebody asked it to; pi and its place on the net go with it. */
	const gone = () => { data.live = false; pane.agent_session = undefined; };
	const closed = async (event = 'pane_closed', what: object = { pane_id: 'wA:p40', workspace_id: 'wA' }) => { gone(); watch.closed({ event, data: what as Record<string, unknown> }); await watch.closesSettled(); };
	/** Its pi ended: a crash, or a kill. */
	return { d, root, dir, file, role, session, clock, data, list, sweep, closed, dies: gone, event: (event: string, what: Record<string, unknown>) => { watch.closed({ event, data: what }); return watch.closesSettled(); }, notices, calls, read: () => loadRecord(role), restart: () => { watch = createDeadWatch(d); } };
}
async function handPlace(kind: 'join' | 'launch') {
	const w = rig(), { session, dir } = w, now = () => w.clock.now, line = lineOf(dir, 'box2', {}, now), queue = queueDir(join(dir, 'capacity'));
	w.list(); await w.sweep();
	const entry = kind === 'launch' ? createQueue(queue, now).add({ session, name: 'build', tier: 'normal', points: 1 }).ticket.id
		: line.change(t => enterLine(t, line.name, { what: 'test', key: 'test', session, est: { low: MIN, high: MIN }, cap: 2 * MIN, tier: 'normal', head: '', after: { at: now() + hour } }, { session, pid: process.pid, owns: s => s === session }, now()))!.done.id;
	if (kind === 'join') {
		line.change(t => t.put({ ...t.find(entry)!.entry, pid: 2147483647 }));
		assert.ok(line.look().waiters[0]?.entry.left);
	}
	await w.closed(); assert.ok(w.read()?.park?.byHim);
	return { ...w, entry, line, queue };
}
test('repair F001: a hand close clears the pre-park departure before a late return', async () => {
	const w = await handPlace('join'); assert.equal(w.line.see().due, true);
	w.line.change(() => {}); w.clock.now += 20 * MIN; rmSync(w.role);
	assert.equal(w.line.look().waiters[0]?.entry.id, w.entry);
});
for (const kind of ['join', 'launch'] as const) test(`repair F002: an old reader silently removes a parked ${kind}`, async () => {
	const w = await handPlace(kind);
	if (kind === 'join') w.line.change(t => t.out(t.find(w.entry)!.entry));
	else rmSync(join(w.queue, `${w.entry}.json`));
	w.d.parking!.red = () => true; await w.sweep(20 * MIN);
	assert.match(w.read()?.park?.wake ?? '', new RegExp(w.entry));
	w.d.parking!.red = () => false; await w.sweep(MIN); assert.equal(w.calls.length, 1);
});
test('repair F007: a hand close resting on a join has a one-day fallback', async () => {
	const w = await handPlace('join'); assert.equal(w.read()?.park?.until, w.clock.now + 24 * hour);
});
const dead = async (w: ReturnType<typeof rig>) => { await w.sweep(2 * MIN); await w.sweep(2 * MIN); return w.notices.filter(n => /^main_died/.test(n)).length; };

test('a pane or tab he closes while every todo waits is put away with those waits, listed behind the fold, and comes back at its time', async () => {
	for (const [event, what] of [['pane_closed', { pane_id: 'wA:p40' }], ['tab_closed', { tab_id: 'wA:t40' }], ['pane.closed', { pane_id: 'wA:p40' }]] as const) {
		const until = new Date(Date.now() + 6 * hour).toISOString(), w = rig({ waitsOn: 'car:aabbccd', until }); await w.sweep(); const at = w.clock.now;
		await w.closed(event, what); const { ended, park } = w.read()!;
		assert.deepEqual(ended, { reason: 'parked', at }); assert.deepEqual([park?.session, park?.name, park?.why, park?.until, park?.links, park?.byHim], [w.session, 'Weekly cut', 'Cut the release', Date.parse(until), ['car:aabbccd'], true]);
		assert.equal(awayOf(w.dir, w.clock.now, new Set()).rows[0]?.name, 'Weekly cut'); assert.equal(await dead(w), 0); assert.deepEqual(w.calls, []);
	}
	const w = rig(); await w.sweep(); await w.closed(); await w.sweep(6 * hour); assert.equal(w.calls[0]?.session, w.session, 'its time came');
});
test('a todo that names his time loop comes back before its minute, and the welcome says who closed it and which loops go on', async () => {
	const at = minuteOf(Date.now() + 5 * hour), w = rig({ waitsOn: link }); await w.sweep();
	mkdirSync(join(homedir(), '.pi', 'loops'), { recursive: true }); writeFileSync(join(homedir(), '.pi', 'loops', `loops-${w.session}.json`), JSON.stringify({ nextId: 2, loops: [loop(at)] }));
	await w.closed(); const park = w.read()!.park!; assert.equal(park.until, at - 5 * MIN); assert.equal(park.loops?.[0]?.at, at);
	const text = parkWelcome({ record: w.read() } as unknown as DeadRow, [], at - 5 * MIN); assert.match(text, /The boss closed the tab himself/); assert.match(text, /will wake you.*1 \(/);
});
test('a wait that ends within the hour is a wait all the same when he closes the tab', async () => {
	const w = rig({ waitsOn: 'timer', until: new Date(Date.now() + 20 * MIN).toISOString() }); await w.sweep(); await w.closed(); assert.ok(w.read()?.park);
	await w.sweep(21 * MIN); assert.equal(w.calls.length, 1);
});
test('repair F011: the hand-close note names missing waits without copying todo text', async () => {
	const w = rig({ waitsOn: 'outside' }); await w.sweep(); await w.closed(); assert.equal(await dead(w), 1);
	assert.match(w.notices[0]!, /unclear wait: #1/); assert.doesNotMatch(w.notices[0]!, /Cut the release|outside/);
});
test('with a todo that does not wait, or no todo at all, a closed tab is the death it was', async () => {
	const timer = { id: 1, subject: 'Window', status: 'pending', metadata: { waitsOn: 'timer', until: new Date(Date.now() + 6 * hour).toISOString() } };
	for (const [how, tasks] of Object.entries({ ready: [timer, { id: 2, subject: 'Write the notes', status: 'pending' }], words: [timer, { id: 2, subject: 'Ask', status: 'pending', metadata: { waitsOn: 'Luna replies' } }], none: [{ ...timer, status: 'completed' }] })) {
		const w = rig(); w.list(...tasks); await w.sweep(); await w.closed(); assert.equal(w.read()?.ended, undefined, how); assert.equal(await dead(w), 1, how);
	}
	const over = rig(); over.data.refusal = 'car:aabbccd already settled (landed)'; await over.sweep(); await over.closed(); assert.equal(over.read()?.park, undefined); assert.equal(await dead(over), 1, 'its link had ended');
	const event = rig(); mkdirSync(join(homedir(), '.pi', 'loops'), { recursive: true }); writeFileSync(join(homedir(), '.pi', 'loops', `loops-${event.session}.json`), JSON.stringify({ nextId: 2, loops: [{ ...loop(0), trigger: { type: 'event', source: 'x' } }] })); await event.sweep(); await event.closed(); assert.equal(event.read()?.park, undefined, 'its event loop needs a running pi');
	const kids = rig(); writeCap(join(kids.dir, 'capacity'), { v: 1, session: kids.session, updated: kids.clock.now, open: 1, doing: [], ready: [], runs: ['r1'] }); await kids.sweep(); await kids.closed(); assert.equal(kids.read()?.park, undefined, 'its subagents still work');
});
test('a tab that goes while its pi runs on is put away only once that pi has ended', async () => {
	const moved = rig(); await moved.sweep(); moved.data.live = false; await moved.event('tab_closed', { tab_id: 'wA:t40' }); for (let i = 0; i < 4; i++) await moved.sweep(MIN); assert.equal(moved.read()?.park, undefined, 'its pane stands in another tab, and only the broker lost it');
	moved.dies(); assert.equal(await dead(moved), 1, 'and what ends it later is no hand of his');
	const slow = rig(); await slow.sweep(); await slow.event('pane_closed', { pane_id: 'wA:p40' }); assert.equal(slow.read()?.park, undefined, 'the broker still lists it'); const at = slow.clock.now;
	slow.dies(); await slow.sweep(MIN); assert.deepEqual(slow.read()?.ended, { reason: 'parked', at });
});
test('a crash is no wish to put away: neither a pi that died, nor its leftover pane closed after, nor a Herdr that stopped', async () => {
	const crash = rig(); await crash.sweep(); crash.dies(); assert.equal(await dead(crash), 1); assert.equal(crash.read()?.ended, undefined);
	const left = rig(); await left.sweep(); left.dies(); await left.sweep(2 * MIN); await left.closed(); assert.equal(left.read()?.ended, undefined, 'dead before he closed what was left'); await left.sweep(2 * MIN); assert.equal(left.notices.length, 1);
	const fresh = rig(); await fresh.sweep(); fresh.dies(); utimesSync(fresh.file, fresh.clock.now / 1000, fresh.clock.now / 1000); await fresh.sweep(30_000); await fresh.closed(); assert.equal(fresh.read()?.ended, undefined, 'a file that moved a moment ago is no running pi');
	const killed = rig(undefined, { ended: { at: Date.now() - 20_000, reason: 'signal' } }); killed.dies(); await killed.closed(); assert.equal(killed.read()?.park, undefined, 'a signal ended it before he closed the pane');
	const exited = rig(); await exited.sweep(); await exited.closed('pane_exited'); assert.equal(exited.read()?.ended, undefined);
	const stop = rig(); await stop.sweep(); stop.data.recovering = true; await stop.closed(); assert.equal(stop.read()?.ended, undefined, 'while Herdr brings its panes back');
	const other = rig(); await other.sweep(); await other.closed('pane_closed', { pane_id: 'wA:p41' }); assert.equal(other.read()?.ended, undefined);
});
test('a main that is no coordinator of his, or that was closed, handed over, wrapped or moved, is never put away', async () => {
	for (const record of [{ duty: 'standing' }, { duty: 'integrator' }, { role: 'train', train: { project: 'x', code: '1230a' } }, { openedBy: 'link:device-1' }, { wrapped: 1 }, { handedOver: { at: 1, to: 'next' } }, { ended: { at: 1, reason: 'quit' } }, { ended: { at: 1, reason: 'new' } }]) {
		const w = rig(undefined, record); await w.sweep(); await w.closed(); assert.equal(w.read()?.park, undefined, JSON.stringify(record));
	}
	const gone = rig(); await gone.sweep(); rmSync(gone.role); await gone.closed(); assert.equal(gone.read(), undefined, 'ended for good: no record, nothing comes back');
	const seat = rig(); const lock = commandRecord(seat.dir).lock(seat.session); assert.ok(lock.ok); commandRecord(seat.dir).write({ at: 1, holder: seat.session }); await seat.sweep(); lock.release(); await seat.closed(); assert.equal(seat.read()?.park, undefined, 'the command center even when its process released the lock');
});
test('a server that was down when he ended pi puts the tab away at its next look; one whose link had ended stays a plain quit', async () => {
	for (const refusal of [undefined, 'car:aabbccd already settled (landed)']) {
		const at = Date.now() - 3 * hour, w = rig(undefined, { ended: { at, reason: 'quit', waits: true } }); w.dies(); w.data.refusal = refusal; w.restart(); await w.sweep();
		assert.deepEqual(w.read()?.ended, refusal ? { at, reason: 'quit' } : { at, reason: 'parked' }); assert.equal(w.read()?.park?.byHim, refusal ? undefined : true); assert.deepEqual(w.notices, []);
	}
});

test('the wait is judged as of the moment he ended pi: a time that passed while the Mac slept reopens the tab, and a link without a date is a wait', async () => {
	const at = Date.now() - 9 * hour, quit = { ended: { at, reason: 'quit', waits: true } };
	const slept = rig({ waitsOn: 'timer', until: new Date(at + hour).toISOString() }, quit); slept.dies(); await slept.sweep(); assert.equal(slept.calls.length, 1, 'its time came while nothing ran'); assert.equal(slept.calls[0]?.session, slept.session);
	const open = rig({ waitsOn: 'car:aabbccd' }, quit); open.dies(); await open.sweep(); assert.equal(open.read()?.park?.until, at + 30 * 24 * hour); assert.deepEqual(open.read()?.park?.links, ['car:aabbccd']);
});
test('a link that ended after he ended pi brings the tab back at the next look; one that had ended before leaves a plain quit', async () => {
	for (const [link, after, back] of [['car:aabbccd', 20_000, true], ['car:aabbccd', -20_000, false]] as const) {
		const at = Date.now() - MIN, w = rig({ waitsOn: link }, { ended: { at, reason: 'quit', waits: true } }); w.dies();
		const cars = [{ project: 'x', app: 'x', coordinator: 'c', car: { head: 'aabbccd', tickets: [] }, states: [{ state: 'landed', reason: 'docs', commit: 'abcdef1', at: new Date(at + after).toISOString() }] }] as never;
		w.d.parking!.cars = () => cars; w.d.parking!.refuses = async (session, links, since) => (await claimsReply({ slot: slotOf(w.dir, {}), cars: () => cars }, { cmd: 'park-links', sessions: [session], links, since } as never))!.refusal as string | undefined;
		w.restart(); await w.sweep(); await w.sweep(MIN);
		assert.equal(w.calls.length, back ? 1 : 0, String(after)); if (!back) assert.deepEqual(w.read()?.ended, { at, reason: 'quit' }); assert.deepEqual(w.notices, []);
	}
});
test('one record that cannot be put away does not stop the look at the others', async () => {
	const w = rig(undefined, { ended: { at: Date.now() - hour, reason: 'quit', waits: true } }), failed: string[] = []; w.dies(); w.d.log = (event, f) => void failed.push(`${event}: ${f.why}`);
	w.d.parking!.refuses = async () => { throw new Error('no answer'); }; w.restart(); await w.sweep(); await w.sweep(MIN);
	assert.deepEqual(failed, ['hand-close-failed: no answer', 'hand-close-failed: no answer']); assert.equal(w.read()?.ended?.waits, true, 'tried again');
});

let world = new World();
afterEach(async () => { noteSignal(undefined); await world.stopAll(); loopFile([]); world = new World(); });
test('pi ended by him marks a list that only waits; /new, a signal and a list with work do not', async () => {
	for (const how of ['quit', 'new', 'signal', 'work', 'words'] as const) {
		const w = await parkRig(world, how === 'words' ? 'Luna replies' : 'timer', 6); w.a.transcript.push(answer('Noted.'));
		if (how === 'work') w.ledger.commit([{ id: 1, subject: 'Do now', status: 'pending' }]);
		if (how === 'signal') noteSignal('SIGHUP');
		await w.a.stop(how === 'new' ? 'new' : 'quit'); // the real teardown: pi-intercom has taken its session id back by then
		const { ended } = loadRecord(w.role)!; assert.equal(ended?.reason, how === 'new' || how === 'signal' ? how : 'quit', how); assert.equal(ended?.waits, how === 'quit' ? true : undefined, how);
		noteSignal(undefined); await world.stopAll(); world = new World();
	}
});
test('closing a core view leaves its pi alone, but quitting that pi puts the main away and wakes it on time', async () => {
	const pane = 'core:weekly', view = rig(undefined, { pane }); await view.sweep();
	await view.closed('tab_closed', { tab_id: 'wA:t40' }); assert.equal(view.read()?.park, undefined);
	const quit = rig(undefined, { pane, ended: { at: Date.now(), reason: 'quit', waits: true } }); quit.dies();
	const run = quit.d.run;
	quit.d.run = async args => args[0] === 'pane' && args[1] === 'list' ? JSON.stringify({ result: { panes: [], coreRead: 'ok', coreRows: [] } }) : run(args);
	quit.restart(); await quit.sweep(); assert.equal(quit.read()?.park?.byHim, true);
	await quit.sweep(7 * hour); assert.equal(quit.calls.length, 1);
});
test('a command center that quits releases its seat without leaving a return mark', async () => {
	const w = await parkRig(world), take = w.a.tool('boss_duty', { command: true, reason: 'take questions' });
	await until(() => w.a.dialogs.length, 'the command confirm'); w.a.dialogs[0]!.settle(true); await take;
	await w.a.stop('quit'); assert.equal(loadRecord(w.role)?.ended?.waits, undefined);
});
test('a train confirmed open at quit can land before the very first look', async () => {
	const link = 'train:2026-12-26-a', w = await parkRig(world, link); await w.a.stop('quit');
	const ended = loadRecord(w.role)!.ended!; assert.deepEqual(ended.openLinks, [link]);
	const server = rig({ waitsOn: link }, { ended }); server.dies();
	server.d.parking!.refuses = async (_, links) => links.includes(link) ? 'already settled' : undefined;
	await server.sweep(); assert.equal(server.read()?.park?.byHim, true);
});
test('a slow server at quit gets two seconds in all, then the disk decides and the quit is marked', async t => {
	const make = world.agent.bind(world), asked = Promise.withResolvers<{ deadline?: number; timeoutMs?: number }>();
	t.mock.method(world, 'agent', (options: Parameters<World['agent']>[0]) => {
		const ask = options.deps?.ask;
		if (options.deps && ask) options.deps.ask = (r, opts) => {
			if (r.cmd !== 'park-links') return ask(r, opts);
			asked.resolve(opts); return new Promise(resolve => setTimeout(() => resolve({ ok: true, bossWait: true }), 3000));
		};
		return make(options);
	});
	const w = await parkRig(world, 'todo:t_abcdefghij');
	writeCap(join(w.dir, 'capacity'), { v: 1, session: 'project-a', updated: w.now, open: 0, doing: [], ready: [], closed: [{ id: 1, uid: 't_abcdefghij' }] });
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const quit = w.a.stop('quit'), options = await asked.promise; t.mock.timers.tick(3000); t.mock.timers.reset(); await quit;
	assert.deepEqual([options.timeoutMs, options.deadline], [2000, w.now + 2000]);
	assert.deepEqual(loadRecord(w.role)?.ended, { at: w.now, reason: 'quit' }, 'the late reply cannot overrule the completed todo on disk');
});
test('without a current server, quit records an open pool item but not an unknown car', async () => {
	const item = postItem(world.stateDir, { project: world.stateDir, task: { subject: 'Build it' }, by: 'session:x', now: Date.now() });
	const link = `item:${item.id}`, w = await parkRig(world, `${link} car:fffffff`, 0, false, true);
	await w.a.stop('quit'); assert.deepEqual(loadRecord(w.role)?.ended?.openLinks, [link]);
});
test('a todo already done at quit leaves no return mark for a later look', async () => {
	const w = await parkRig(world, 'todo:t_abcdefghij');
	writeCap(join(w.dir, 'capacity'), { v: 1, session: 'project-a', updated: w.now, open: 0, doing: [], ready: [], closed: [{ id: 1, uid: 't_abcdefghij' }] });
	await w.a.stop('quit'); assert.deepEqual(loadRecord(w.role)?.ended, { at: w.now, reason: 'quit' });
});
test('a new main in the tab he quit in keeps the waits of the one before, until the server has put that away', async () => {
	const w = await parkRig(world, 'timer', 6); w.a.transcript.push(answer('Noted.')); await w.a.stop('quit'); const old = loadRecord(w.role)!; assert.equal(old.ended?.waits, true);
	const next = async (id: string) => { const b = world.agent({ id, name: id, pane: 'wA:p1', tab: 'wA:t1', ui: true }); b.file = join(w.root, `${id}.jsonl`); await b.start(); await b.call('boss_promote'); assert.equal(loadRecord(recordPath(w.dir, b.file))?.role, 'main'); return b; };
	const b = await next('next-main'); assert.deepEqual(loadRecord(w.role), old);
	const plain = { ...old, ended: { at: old.ended!.at, reason: 'quit' } }; writeFileSync(w.role, JSON.stringify(plain)); await b.stop('quit'); await next('third-main'); assert.equal(loadRecord(w.role), undefined, 'a plain quit goes as before');
});
test('the running server hears the close from Herdr and puts the tab away', async () => {
	const tw = new TowerWorld(); tw.setFlag(true); tw.herdr.workspace('wA').worktree = { checkout_path: realpathSync(tw.root) };
	try {
		const s = await tw.start({ towers: { ...tw.options().options.towers, deadMs: 40 } }); await s.handle.ready; await callControl(s.handle.endpoint, tw.record()!.secret, { cmd: 'ensure-tower', workspace: 'wA' });
		const session = randomUUID(), sessions = join(tw.root, 'agent', 'sessions'), file = join(sessions, `stamp_${session}.jsonl`); mkdirSync(sessions, { recursive: true }); mkdirSync(rolesDir(tw.stateDir), { recursive: true });
		const tasks = [{ id: 1, subject: 'Cut the release', status: 'pending', metadata: { waitsOn: 'timer', until: new Date(Date.now() + 6 * hour).toISOString() } }];
		writeFileSync(file, `${JSON.stringify({ type: 'session', version: 3, id: session, cwd: realpathSync(tw.root) })}\n${JSON.stringify({ type: 'custom', id: 'a', parentId: null, customType: 'todo/v1', data: { v: 1, sessionId: session, tasks, nextId: 2 } })}\n`);
		writeFileSync(recordPath(tw.stateDir, file), JSON.stringify({ role: 'main', pane: 'wA:p40', tab: 'wA:t40', workspace: 'wA', file, at: Date.now() }));
		const others = tw.sessions; tw.sessions = [...others, { id: session, name: 'Weekly cut' } as never]; await until(() => tw.expose && !tw.expose.recovering(), 'the recovery window closed'); setTimeout(() => (tw.sessions = others), 0); tw.herdr.emit('tab.closed', 'tab_closed', { tab_id: 'wA:t40', workspace_id: 'wA' });
		await until(() => loadRecord(recordPath(tw.stateDir, file))?.park, 'put away'); assert.equal(loadRecord(recordPath(tw.stateDir, file))?.ended?.reason, 'parked');
	} finally { await tw.close(); }
});
