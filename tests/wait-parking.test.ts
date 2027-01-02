import assert from 'node:assert/strict';
import { slotOf } from '../src/server/record.ts';
import { towerDir } from '../src/server/towerstore.ts';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { afterEach, test } from 'node:test';
import { World, until } from './fakes.ts';
import { answer, hour, id, link, loop, loopFile, minuteOf, parkRig, said } from './park-rig.ts';
import { changePark, loadRecord, recordPath, parkRole, type RoleRecord } from '../src/roles.ts';
import { holdAway, wakeAway } from '../src/away.ts';
import { noteClosed } from '../src/selfwrap.ts';
import { deliverPark } from '../src/parkdelivery.ts';
import { commandRecord } from '../src/seat.ts';
import { resolveExe } from '../src/exe.mjs';
import { readCaps, writeCap } from '../src/capacity.ts';
import { keptText, readLedger } from '../src/revive.ts';
import { execFileSync } from 'node:child_process';
import { openStore, storeDirFor } from '@weihung1017/work-store';
import { claimOp } from '@weihung1017/work-store/rules';
import { BOSS, BY_HAND, conversation, parkRequest, waiting, waitName, WELCOME } from '../src/waitparking.ts';
import { IDLE_MS, WRAP_MESSAGE } from '../src/wrapup.ts';
import { postItem, readItems, poolKey } from '../src/pool/store.ts';
import { awayCommand } from '../src/parkboard.ts';
import { coreClient } from '../src/sbcore/client.ts';
import { fakeCore } from './fake-core.ts';
import { createQueue, createQueueWatch, queueDir } from '../src/capqueue.ts';
import { lineOf, linesDirOf } from '../src/lines.ts';
import { lockDirOf, takeLock } from '../src/server/trainlock.ts';
import { idleClock } from '../src/idlewake.ts';
import { writeHold } from '../src/hold.ts';
import { bob, TEAM_HEX } from './link/holder-world.ts';
import { HELD_NUDGE, NUDGE_TEXT, AWAY_NUDGE } from '../src/moments.ts';
import { drop, end as endTurn, join as enterLine, placeText, start as startTurn } from '../src/lineops.ts';
import { startLines } from '../src/server/linewatch.ts';
import { parkQueue } from '../src/queued.ts';

test('parking explains the deadline for a delegated timer',()=>{
	assert.match(waiting([{id:1,status:'pending',subject:'x',metadata:{waitsOn:'someone'}}],Date.now()).refusal!,/24 h/);
});

let world = new World();
afterEach(async () => { await world.stopAll(); world = new World(); });
const rig = (...a: Parameters<typeof parkRig> extends [unknown, ...infer R] ? R : never) => parkRig(world, ...a);

test('an idle main with an unclear wait is prompted to repair it and park, not to close the todo', async () => {
	const w = await rig('release desk says so', 0);
	const [notice] = await w.look();
	assert.match(String(notice?.content), /unclear wait: #1[^]*boss_wrap[^]*summary/);
	assert.equal((await w.look()).length, 1);
	assert.equal(w.a.stopped, false);
});

test('a dated loop lets the prompt name ready and unclear work; an event loop holds it', async () => {
	const w = await rig('', 0), at = w.now + 48 * hour;
	w.ledger.commit([{ id: 1, subject: 'Build', status: 'pending' }, { id: 2, subject: 'Cut', status: 'pending', metadata: { waitsOn: 'timer' } }]);
	loopFile([loop(at, { trigger: { type: 'event' } })]); assert.equal((await w.look()).length, 0);
	loopFile([loop(at)]); assert.match(String((await w.look())[0]?.content), /#1[^]*#2[^]*until[^]*boss_wrap/);
	await assert.rejects(w.ask(), /#1[^]*#2/);
});

test('a capacity notice alone does not buy a second parking prompt', async () => {
	const w = await rig('outside', 0);
	assert.equal((await w.look()).length, 1);
	await w.a.fire('agent_start'); await w.a.fire('agent_settled');
	await w.a.fire('agent_start');
	await w.a.fire('message_start', { message: { role: 'custom', customType: 'intercom_message', details: { message: { content: { text: '[straw net kind=capacity_notice] room' } } } } });
	await w.a.fire('agent_settled'); w.clock.now += hour; await w.tick();
	assert.equal(w.a.sent.filter(m => m.customType === WRAP_MESSAGE).length, 1);
});

test('a timer alone explains why the board cannot follow a baton', async () => {
	const w = await rig(); assert.ok(await w.parks(10)); await w.a.stop('quit');
	assert.match(loadRecord(w.role)?.park?.why ?? '', /Build window.*no .*link/i);
});

test('a launch is a baton only for its own todo, never a substitute for another wait', async () => {
	const w = await rig('', 0), todo = { id: 1, uid: 't_abcdefghij', subject: 'Build', status: 'pending' as const };
	createQueue(queueDir(join(w.dir, 'capacity')), () => w.clock.now).add({ session: id, name: 'worker', tier: 'normal', points: 1, todo: 1, uid: todo.uid });
	w.ledger.commit([todo, { id: 2, subject: 'Read', status: 'pending' }]);
	await assert.rejects(w.ask(), /ready or due: #2\./);
	w.ledger.commit([todo]); await w.ask();
});

function queuedPlace(w: Awaited<ReturnType<typeof rig>>, kind: 'launch' | 'join') {
	const now = () => w.clock.now, dir = queueDir(join(w.dir, 'capacity')), uid = 't_abcdefghij';
	const line = lineOf(w.dir, 'box2', {}, now), by = { session: id, pid: process.pid, owns: (s: string) => s === id };
	w.ledger.commit([{ id: 1, uid, subject: 'Build', status: 'pending' }]);
	const entry = kind === 'launch' ? createQueue(dir, now).add({ session: id, name: 'worker', tier: 'normal', points: 1, todo: 1, uid }).ticket.id
		: line.change(t => enterLine(t, 'box2', { what: 'smoke', key: 'smoke', session: id, est: { low: 60000, high: 120000 }, cap: 180000, tier: 'normal', head: '', todo: uid, after: { at: now() + hour } }, by, now()))!.done.id;
	return { now, dir, entry, line };
}
for (const kind of ['launch', 'join'] as const) {
	test(`F004: automatic park follows a ${kind} without a model turn`, async () => {
		const w = await rig(); queuedPlace(w, kind);
		assert.equal(await w.parks(10), true); assert.equal(w.a.sent.some(m => m.customType === WRAP_MESSAGE), false);
	});
	test(`F002: a ${kind} promoted during the final link check keeps the tab open`, async () => {
		const w = await rig(), { now, dir, line } = queuedPlace(w, kind);
		await w.ask();
		w.links.beforeReply = () => {
			if (kind === 'launch') createQueueWatch(dir, w.dir).tick({ now: now(), level: 'green', live: new Set([id]), caps: [], log() {} });
			else { w.clock.now += hour; line.change(() => {}); assert.equal(line.look().holders[0]?.entry?.state, 'offered'); }
		};
		await w.a.fire('agent_settled'); await until(() => w.a.stopped || w.a.notices.some(n => n.text.includes('Not parked')), 'decision');
		assert.equal(w.a.stopped, false); assert.equal(loadRecord(w.role)?.park, undefined);
		assert.ok(w.a.notices.some(n => /offer|grant/.test(n.text)));
	});
}
test('repair F003: a red box wakes the parked front but offers the free turn behind it', async () => {
	const w = await rig(), { line, now, entry } = queuedPlace(w, 'join');
	await w.ask(); await w.a.fire('agent_settled'); await until(() => w.a.stopped, 'park'); await w.a.stop('quit');
	const session = 'other'; w.clock.now++;
	const next = line.change(t => enterLine(t, line.name, { what: 'next', key: 'next', session, est: { low: 60000, high: 120000 }, cap: 180000, tier: 'normal', head: '', after: { at: w.now + hour } }, { session, pid: process.pid, owns: s => s === session }, now()))!.done.id;
	w.clock.now += hour;
	const watch = startLines({ stateDir: w.dir, env: {}, now, log() {}, run: world.herdr.runFor('wA:p1'), sessions: async () => [{ id: session, pid: process.pid, name: 'Next' }], towers: () => undefined, tell: async () => false });
	await watch.tick(); // no revive while the box is red
	assert.match(loadRecord(w.role)?.park?.wake ?? '', /box2/);
	assert.equal(line.look().holders[0]?.entry?.id, next);
	assert.equal(line.look().waiters[0]?.entry.id, entry);
	rmSync(w.role); line.change(t => drop(t, line.name, next, 'finished', now()));
	assert.equal(line.look().holders[0]?.entry?.id, entry);
});

test('repair F003: a command passes the parked front without a server tick', async () => {
	const w = await rig(), { line, entry } = queuedPlace(w, 'join');
	await w.ask(); await w.a.fire('agent_settled'); await until(() => w.a.stopped, 'park'); await w.a.stop('quit');
	w.clock.now += hour;
	const ticket = line.enter({ what: 'command', key: 'command', session: 'other', est: { low: 60000, high: 120000 }, cap: 180000, tier: 'normal', head: '' })!;
	const { turn } = ticket.try(); assert.ok(turn); turn.end('done');
	assert.equal(line.look().waiters[0]?.entry.id, entry);
});
test('repair F004: held ready work gets only the held instruction and unclear waits', async () => {
	const w = await rig('', 0), at = w.now + IDLE_MS;
	w.ledger.commit([{ id: 1, subject: 'Build', status: 'pending' }, { id: 2, subject: 'Wait', status: 'pending', metadata: { waitsOn: 'somebody' } }]);
	writeHold(join(w.dir, 'capacity'), { v: 1, at, held: { team: TEAM_HEX, device: bob.id, label: 'mac', short: bob.shortId, by: '0123456789abcdef', byName: 'work-on', since: at } });
	const text = String((await w.look())[0]?.content);
	assert.ok(text.startsWith(HELD_NUDGE)); assert.match(text, /unclear wait: #2/); assert.doesNotMatch(text, /#1|Do it first|Finish ready/);
});
test('repair F004: due work keeps permission text before its number', async () => {
	const w = await rig('timer', 0.25), text = String((await w.look())[0]?.content);
	assert.ok([NUDGE_TEXT, AWAY_NUDGE].some(n => text.startsWith(n))); assert.match(text, /#1/);
});
test('repair F005: a returned main with a proper loop wait gets no prompt', async () => {
	const w = await rig(link, 0); loopFile([loop(minuteOf(w.now + 4 * hour))]);
	w.a.transcript.push(mail(`${WELCOME}noon for CI. The wake deadline arrived.`, w.now), answer('Nothing new.'));
	assert.equal((await w.look()).length, 0);
});
test('repair F006: a completed prerequisite cannot block a parked launch', async () => {
	const w = await rig(), { dir, now } = queuedPlace(w, 'launch');
	createQueue(dir, now).add({ session: id, name: 'worker', tier: 'normal', points: 1, todo: 1, uid: 't_abcdefghij', needs: [3] });
	w.ledger.state.nextId = 4;
	w.ledger.commit([{ id: 1, uid: 't_abcdefghij', subject: 'Build', status: 'pending', blockedBy: [3] }, { id: 3, subject: 'Prep', status: 'completed' }]);
	await w.ask(); await w.a.fire('agent_settled'); await until(() => w.a.stopped, 'park'); await w.a.stop('quit');
	const tick = createQueueWatch(dir, w.dir).tick({ now: now(), level: 'green', live: new Set(), caps: [], log() {} });
	assert.equal(tick.tickets[0]?.granted?.untold, true);
});
test('repair F007: a place alone caps even an explicit long park at one day', async () => {
	const w = await rig(); queuedPlace(w, 'launch'); await w.ask({ until: w.when(72) }); await w.a.fire('agent_settled'); await until(() => w.a.stopped, 'park');
	assert.equal(loadRecord(w.role)?.park?.until, w.now + 24 * hour);
});
test('repair F008: an unsent draft suppresses the unclear wait prompt', async () => {
	const w = await rig('outside', 0); Object.assign(w.a.ui, { getEditorText: () => 'typing' }); assert.equal((await w.look()).length, 0);
});
test('repair F009: quit retries a line step that finishes during the fence', async t => {
	const w = await rig(), { line, now } = queuedPlace(w, 'join');
	parkRole(w.dir, w.file, 'wA:p1', now(), { session: id, name: 'main', why: 'queue', links: [], tickets: [], until: now() + 2 * hour });
	const lock = takeLock(join(linesDirOf(lockDirOf(w.dir)), line.name), 'step', { train: line.name, step: 0, pid: process.pid }); assert.ok(lock.ok);
	t.mock.method(Atomics, 'wait', () => { lock.release(); return 'ok'; });
	assert.equal(parkQueue(w.dir, id, w.file, now()).busy, false);
});
test('repair F010: a capacity turn starts idle time at settlement', () => {
	let now = 0; const c = idleClock(() => now, IDLE_MS); c.start(); c.input(true); now += hour; c.settle();
	now += 60_000; assert.equal(c.due(false), false); now += IDLE_MS; assert.equal(c.due(false), true);
});

test('F002: an in-flight line step cannot outlive the final quit check', async () => {
	const w = await rig(), { line, now } = queuedPlace(w, 'join');
	line.change(t => {
		assert.equal(t.look().waiters[0]?.parked, undefined);
		parkRole(w.dir, w.file, 'wA:p1', now(), { session: id, name: 'main', why: 'queue', links: [], tickets: [], until: now() + 2 * hour });
		assert.equal(parkQueue(w.dir, id, w.file, now()).busy, true, 'a writer still holds the old snapshot');
	});
	assert.equal(parkQueue(w.dir, id, w.file, now()).busy, false);
});

test('F002: a published park prevents an offer while the old pid still lives', async () => {
	const w = await rig(), { line, entry } = queuedPlace(w, 'join');
	await w.ask(); await w.a.fire('agent_settled'); await until(() => w.a.stopped, 'quit requested');
	assert.ok(loadRecord(w.role)?.park); w.clock.now += hour;
	line.change(() => {});
	assert.equal(line.look().holders.length, 0);
	assert.equal(line.look().waiters.find(x => x.entry.id === entry)?.parked, true);
});

test('F001: a failed welcome cannot cost a joined session its launch', async () => {
	const w = await rig(), { now, dir, entry } = queuedPlace(w, 'launch');
	await w.ask(); await w.a.fire('agent_settled'); await until(() => w.a.stopped, 'park'); await w.a.stop('quit');
	changePark(w.dir, w.file, loadRecord(w.role)!.ended!.at, p => ({ ...p, joined: true }));
	const watch = createQueueWatch(dir, w.dir), tick = () => watch.tick({ now: now(), level: 'red', live: new Set(), caps: [], log() {} });
	tick(); w.clock.now += hour / 2; assert.equal(tick().tickets[0]?.id, entry);
});
for (const end of ['dropped', 'done'] as const) test(`F003: a ${end} join wakes its parked owner`, async () => {
	const w = await rig(), { now, line, entry } = queuedPlace(w, 'join');
	await w.ask(); await w.a.fire('agent_settled'); await until(() => w.a.stopped, 'park'); await w.a.stop('quit');
	line.change(t => end === 'dropped' ? drop(t, line.name, entry, 'obsolete', now()) : t.out({ ...t.find(entry)!.entry, end, news: 'Another run carried your work' }));
	const watch = startLines({ stateDir: w.dir, env: {}, now, log() {}, run: world.herdr.runFor('wA:p1'), sessions: async () => [], towers: () => undefined, tell: async () => false });
	await watch.tick(); assert.match(loadRecord(w.role)?.park?.wake ?? '', /obsolete|carried/);
});

test('a place that is dropped under his pause is noted once, and not sent over and over to a closed tab', async () => {
	const w = await rig(), now = () => w.clock.now, line = lineOf(w.dir, 'box2', {}, now); let sent = 0;
	const entry = line.change(t => enterLine(t, 'box2', { what: 'smoke', key: 'smoke', session: id, est: { low: 60000, high: 120000 }, cap: 180000, tier: 'normal', head: '', after: { at: now() + hour } }, { session: id, pid: process.pid, owns: s => s === id }, now()))!.done.id;
	await w.ask(); await w.a.fire('agent_settled'); await until(() => w.a.stopped, 'park'); await w.a.stop('quit'); holdAway(w.dir, id, {}, now());
	line.change(t => drop(t, line.name, entry, 'obsolete', now()));
	const watch = startLines({ stateDir: w.dir, env: {}, now, log() {}, run: world.herdr.runFor('wA:p1'), sessions: async () => [], towers: () => undefined, tell: async () => { sent++; return false; } });
	await watch.tick(); w.clock.now += 10 * 60_000; await watch.tick();
	const park = loadRecord(w.role)?.park; assert.equal(park?.wake, undefined); assert.match(park?.met?.map(m => m.what).join() ?? '', /obsolete/); assert.deepEqual([park?.met?.length, sent], [1, 0]);
});

test('a held launch survives parking and a server restart; a grant wakes its owner and remains untold', async () => {
	const w = await rig(), dir = queueDir(join(w.dir, 'capacity')), now = () => w.clock.now;
	const ticket = createQueue(dir, now).add({ session: id, name: 'worker', tier: 'normal', points: 1 }).ticket;
	w.ledger.commit([]);
	assert.match(String((await w.look())[0]?.content), /launch[^]*boss_wrap/);
	await w.a.tool('boss_wrap', { park: {} }); await w.a.fire('agent_settled'); await until(() => w.a.stopped, 'park with launch'); await w.a.stop('quit');
	const tick = (watch: ReturnType<typeof createQueueWatch>, level: 'green' | 'red') => watch.tick({ now: now(), level, live: new Set(), caps: [], log() {} });
	const watch = createQueueWatch(dir, w.dir);
	tick(watch, 'red'); w.clock.now += hour / 4;
	assert.deepEqual(tick(watch, 'red').tickets, [ticket]);
	assert.equal(loadRecord(w.role)?.park?.wake, undefined);
	const granted = tick(createQueueWatch(dir, w.dir), 'green');
	assert.equal(granted.tickets[0]?.granted?.untold, true);
	assert.match(loadRecord(w.role)?.park?.wake ?? '', /worker/);
	assert.doesNotMatch(loadRecord(w.role)?.park?.wake ?? '', /may start now/);
	assert.equal(granted.notices.length, 0);
	w.clock.now += hour; tick(watch, 'red');
	rmSync(w.role);
	const back = watch.tick({ now: now(), level: 'red', live: new Set([id]), caps: [], log() {} });
	assert.equal(back.notices[0]?.id, ticket.id); assert.equal(back.tickets[0]?.granted?.at, now());
});

test('a joined place outlives the dead pid while parked and wakes the main when eligible', async () => {
	const w = await rig(), now = () => w.clock.now, line = lineOf(w.dir, 'box2', {}, now), at = now() + hour;
	const entry = line.change(t => enterLine(t, 'box2', { what: 'smoke', key: 'smoke', session: id, est: { low: 60000, high: 120000 }, cap: 180000, tier: 'normal', head: '', after: { at } }, { session: id, pid: process.pid, owns: s => s === id }, now()))!.done.id;
	await w.ask(); await w.a.fire('agent_settled'); await until(() => w.a.stopped, 'park in line'); await w.a.stop('quit');
	line.change(t => t.put({ ...t.find(entry)!.entry, pid: 2147483647 }));
	let back = false;
	const events: string[] = [];
	const watch = startLines({ stateDir: w.dir, env: {}, now, log(event, facts) { events.push(`${event}: ${JSON.stringify(facts)}`); }, run: world.herdr.runFor('wA:p1'), sessions: async () => back ? [{ id, pid: process.pid, name: 'Release watch' }] : [], towers: () => undefined, tell: async () => false });
	await watch.tick(); w.clock.now += hour / 2; await watch.tick();
	assert.equal(line.look().waiters[0]?.entry.id, entry);
	assert.equal(loadRecord(w.role)?.park?.wake, undefined);
	w.clock.now = at; await watch.tick();
	assert.match(loadRecord(w.role)?.park?.wake ?? '', /box2/);
	assert.equal(line.look().holders.length, 0, 'no turn held by a sleeping process');
	w.clock.now += hour; await watch.tick();
	w.clock.now += 60_000; // let the simulated machine wake end before a turn passes
	back = true; rmSync(w.role); await watch.tick();
	assert.equal(line.look().holders[0]?.entry?.offeredAt, now(), `the answer window starts after adoption: ${events.join('; ')} ${JSON.stringify(line.look())}`);
});

test('a main whose todos all wait parks after ten idle minutes: no turn, no compaction, nothing posted', async () => {
	const w = await rig('car:aabbccd'); let compacted = 0;
	Object.assign(w.a['ctx'] as object, { getContextUsage: () => ({ tokens: 300_000 }), compact: (o: { onComplete(): void }) => { compacted++; o.onComplete(); } });
	assert.equal(await w.parks(9), false);
	assert.equal(await w.parks(10), true); await w.a.stop('quit');
	const park = loadRecord(w.role)?.park;
	assert.equal(park?.until, w.now + 4 * hour); assert.equal(park?.why, 'Build window'); assert.equal(park?.auto, true);
	assert.deepEqual(w.a.sent.filter(m => m.customType === WRAP_MESSAGE), []); assert.equal(compacted, 0);
	assert.equal(readItems(w.dir, poolKey(w.cwd).key).length, 0);
	assert.match(awayCommand(w.dir, 'wake', 'nobody', w.now), /Nothing paused/); assert.match(awayCommand(w.dir, 'wake', 'Release watch', w.now), /Continuing Release watch/); assert.match(loadRecord(w.role)?.park?.wake ?? '', /boss/);
});
test('thirty minutes since the boss wrote, a question to him, his draft, a queued message and an open card each keep the idle tab', async () => {
	const say = (message: object) => ({ type: 'message', message });
	for (const how of ['recent', 'question', 'draft', 'queued', 'card', 'standing'] as const) {
		const w = await rig('timer', 4, how === 'card');
		if (how === 'recent') w.a.transcript.push(say({ role: 'user', content: 'Go.', timestamp: w.now + 5 * 60_000 }), say({ role: 'assistant', content: 'Done.', stopReason: 'stop' }));
		if (how === 'question') w.a.transcript.push(say({ role: 'assistant', content: 'Deploy?', stopReason: 'stop' }));
		if (how === 'draft') Object.assign(w.a.ui, { getEditorText: () => 'wait' });
		if (how === 'queued') w.a.pending = true;
		if (how === 'standing') await w.a.tool('boss_duty', { duty: 'standing', reason: 'watch' });
		assert.equal(await w.parks(34), false, how);
		if (how === 'recent') assert.equal(await w.parks(35), true);
		else assert.equal(loadRecord(w.role)?.ended, undefined, how);
		await world.stopAll(); world = new World();
	}
});
const mail = (text: string, at = Date.now()) => ({ type: 'custom_message', customType: 'intercom_message', timestamp: new Date(at).toISOString(), details: { from: { id: 'worker' }, message: { content: { text } } } }) as never;
test('a question to him holds the tab until he writes, also when other answers follow it', async () => {
	const w = await rig('timer', 9);
	w.a.transcript.push(answer('Both work. Deploy tonight or tomorrow?'), mail('worker: done'), answer('Noted, the worker is done.'), mail('worker: tests pass'), answer('Noted.'));
	assert.equal(await w.parks(34), false);
	w.a.transcript.push(said({ role: 'user', content: 'Tomorrow.', timestamp: w.now + 10 * 60_000 }), answer('Tomorrow it is.')); assert.equal(await w.parks(45), true);
});
test('his opening a parked tab by hand answers no question asked before it, and starts his thirty minutes', async () => {
	const back = (at: number) => mail(`${WELCOME}noon for CI. ${BY_HAND}\nThat settles none of your waits.`, at);
	const seen = conversation([answer('Nothing new.'), back(Date.parse('2026-01-02T03:00:00Z')), answer('Here.')]); assert.deepEqual([seen.at, seen.answered], [Date.parse('2026-01-02T03:00:00Z'), true]);
	assert.equal(conversation([back(1), answer('Here.'), mail(`${WELCOME}noon for CI. The wake deadline arrived.`)]).at, 1, 'a timer is not his hand');
	for (const [asked, parks] of [['A or B?', false], ['Nothing new.', true]] as const) {
		const w = await rig('timer', 9); w.a.transcript.push(answer(asked), back(w.now), answer('Here.'));
		assert.equal(await w.parks(75), parks, asked); await world.stopAll(); world = new World();
	}
});
for (const status of ['herdr-type', 'herdr-run', 'clipboard']) test(`a command handed to him (${status}) holds the tab until its result is back or he writes`, async () => {
	const w = await rig(), hand = () => said({ role: 'toolResult', toolName: 'robot_hand', toolCallId: 'x', details: { command: 'sudo x', status }, content: [] }), back = { type: 'custom_message', customType: 'robot-hand-herdr', content: 'exit 0' } as never;
	w.a.transcript.push(hand(), answer('It is in the pane below; press Enter there.')); assert.equal(await w.parks(34), false);
	if (status === 'clipboard') w.a.transcript.push(said({ role: 'user', content: 'Ran it.', timestamp: w.now }), answer('Good.'));
	else { w.a.transcript.push(hand(), back, answer('One is back.')); assert.equal(await w.parks(45), false, 'one of two'); w.a.transcript.push(back, answer('Both are back.')); }
	assert.equal(await w.parks(56), true);
});
test('a command he declined, or one whose turn waited for it, holds nothing', async () => {
	const w = await rig();
	for (const details of [{ status: 'cancel' }, { status: 'refuse' }, { status: 'herdr-type', run: 'ran' }]) w.a.transcript.push(said({ role: 'toolResult', toolName: 'robot_hand', details, content: [] }));
	w.a.transcript.push(answer('Noted.')); assert.equal(await w.parks(34), true);
});
/** The workspace's waits between this computer and a teammate's, as the server keeps them. */
function linkWaits(w: Awaited<ReturnType<typeof rig>>, ...entries: object[]) {
	const dir = towerDir(slotOf(w.dir, { HOME: w.root, PI_CODING_AGENT_DIR: w.root }), 'wA'); mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'linkwaits.json'), JSON.stringify({ v: 1, next: 9, entries: entries.map((e, i) => ({ n: i + 1, device: 'd', team: 't', short: 'd', label: 'mac', what: 'merge', owner: '', wait: `${i}`.repeat(32), since: Date.now(), at: Date.now(), ...e })) }));
}
const itself = { id, name: 'Release watch' }, another = { id: 'other', name: 'docs' };
for (const [what, entry] of Object.entries({ 'it raised': { dir: 'out', kind: 'wait', state: 'taken', raiser: itself }, 'it took': { dir: 'in', kind: 'wait', state: 'taken', claimedBy: itself }, 'only it was told': { dir: 'in', kind: 'wait', state: 'told', toldTo: [itself] } }))
	test(`an open wait with a teammate's device that ${what} keeps the tab, though every todo waits on a date`, async () => {
		const w = await rig(); linkWaits(w, entry); assert.equal(await w.parks(10), false);
		await assert.rejects(w.ask(), /L1 .*teammate/); linkWaits(w, { ...entry, state: 'done' }); assert.equal(await w.parks(21), true);
	});
test("a teammate's wait that stands without this tab does not keep it: another main's, one another main was told too, a report, a notice it sent", async () => {
	const w = await rig(); linkWaits(w, { dir: 'out', kind: 'wait', state: 'taken', raiser: another }, { dir: 'in', kind: 'wait', state: 'told', toldTo: [itself, another] }, { dir: 'out', kind: 'question', state: 'taken', report: true, raiser: itself }, { dir: 'out', kind: 'notice', state: 'open', raiser: itself });
	assert.equal(await w.parks(10), true);
});
test("the last open main told of a teammate's wait keeps its tab: the others are put away", async () => {
	const w = await rig(), file = join(w.root, 'sessions', 'time_other.jsonl'), at = Date.now(); linkWaits(w, { dir: 'in', kind: 'wait', state: 'told', toldTo: [itself, another] });
	writeFileSync(recordPath(w.dir, file), JSON.stringify({ role: 'main', workspace: 'wA', tab: 't', pane: 'p', file, at })); parkRole(w.dir, file, 'p', at, { session: 'other', name: 'docs', why: 'x', until: at + 9 * hour, links: [], tickets: [] });
	assert.equal(await w.parks(10), false);
});
test('todos that only block each other are no wait', () => {
	const now = Date.now(), blocked = (n: number, by: number) => ({ id: n, subject: `Step ${n}`, status: 'pending' as const, blockedBy: [by] });
	const rows = [{ id: 1, subject: 'Build', status: 'pending' as const, metadata: { waitsOn: 'timer', until: new Date(now + 6 * hour).toISOString() } }, blocked(2, 3), blocked(3, 2), blocked(4, 3), blocked(6, 5), blocked(5, 1)];
	assert.deepEqual(waiting(rows, now).unclear, [2, 3, 4]); assert.match(waiting(rows, now).refusal!, /#2 Step 2; #3 Step 3; #4 Step 4/); assert.equal(waiting(rows.filter(r => r.id < 2 || r.id > 4), now).refusal, undefined);
});
test('a link to an open todo of the same list is an order inside it: what the tab waits for is that todo’s own wait, and a circle of such links is named', () => {
	const now = Date.now(), uid = 't_abcdefghij', row = (n: number, waitsOn: string, more: object = {}) => ({ id: n, subject: `Step ${n}`, status: 'pending' as const, metadata: { waitsOn, ...more } });
	const list = (...rows: object[]) => waiting(rows as never, now, false, undefined, undefined, undefined, id);
	for (const inner of [`todo:${uid}`, `todo:${id.slice(0, 8)}#5`]) {
		const got = list(row(30, inner), { ...row(5, 'car:aabbccd'), uid });
		assert.deepEqual([got.links, got.refusal, waitName(got)], [['car:aabbccd'], undefined, 'Step 5 (+1)'], inner);
		assert.deepEqual(list(row(30, `${inner} train:2026-12-26-a`), { ...row(5, 'car:aabbccd'), uid }).links, ['train:2026-12-26-a', 'car:aabbccd'], 'a wait beside it counts');
		assert.deepEqual(list(row(30, inner), { ...row(5, 'car:aabbccd'), uid, status: 'completed' }).links, [inner], 'one that is not open on the list is a wait like any other');
		const circle = list(row(30, inner), { ...row(5, 'todo:t_bcdefghijk'), uid }, { ...row(6, `todo:${uid}`), uid: 't_bcdefghijk' });
		assert.deepEqual(circle.unclear, [30, 5, 6]); assert.match(circle.refusal!, /#30, #5, #6: they only wait for each other/);
	}
	const until = new Date(now + 6 * hour).toISOString(); assert.equal(list(row(30, `todo:${uid}`, { until }), { ...row(5, 'car:aabbccd'), uid }).earliest, Date.parse(until), 'its own date stands');
	assert.deepEqual(list(row(30, 'todo:0badf00d#5'), row(5, 'car:aabbccd')).links, ['todo:0badf00d#5', 'car:aabbccd'], 'the number of another main’s list');
});
test('a refused try stays silent and asks nobody again for ten minutes', async () => {
	const w = await rig('timer'), { herdr } = world, all = [...herdr.panes];
	herdr.panes.splice(0, herdr.panes.length, herdr.pane('wA:p1'));
	assert.equal(await w.parks(11), false);
	herdr.panes.splice(0, herdr.panes.length, ...all);
	assert.equal(await w.parks(20), false); assert.equal(w.a.sent.some(m => /parked|last pane/i.test(String(m.content))), false);
	assert.equal(await w.parks(21), true);
});
test('a time loop comes back with the session: the pause ends before its minute, and the todo that names it is a clear wait', async () => {
	const at = minuteOf(Date.now() + 3 * hour);
	for (const [wait, hours] of [[link, 0], [link, 4], ['timer', 6]] as const) {
		const w = await rig(wait, hours); loopFile([loop(at)]);
		assert.equal(await w.parks(10), true, `${wait} ${hours}`); await w.a.stop('quit');
		assert.equal(loadRecord(w.role)?.park?.until, at - 5 * 60_000); assert.deepEqual(loadRecord(w.role)?.park?.loops?.map(({ ends: _, ...l }) => l), [{ id: '1', at, kind: 'once', what: 'look again' }]);
		await world.stopAll(); world = new World();
	}
});
test('when each wait was set goes with the pause and comes back with the session, though its capacity file went', async () => {
	const w = await rig('car:aabbccd'), caps = () => readCaps(join(w.dir, 'capacity'), w.now, true).find(c => c.session === id)?.waits;
	await w.a.fire('tool_execution_end', {}); const since = caps()?.[0]?.since; assert.ok(since?.['car:aabbccd']);
	assert.equal(await w.parks(10), true); await w.a.stop('quit'); assert.equal(caps(), undefined); assert.deepEqual(loadRecord(w.role)?.park?.waits?.[0]?.since, since);
	w.clock.now += 5 * hour; const b = world.agent({ id, name: 'Release watch', pane: 'wA:p1', tab: 'wA:t1', ui: true, deps: { now: () => w.clock.now } }); b.file = w.file; b.cwd = w.cwd; b.entries.push(...w.a.entries); await b.start(); await b.call('boss_promote'); await b.fire('tool_execution_end', {});
	assert.deepEqual(caps()?.[0]?.since, since);
});
test('the reopened session notes when it joined, and its welcome counts no loop as missed whose minute came later', async () => {
	const at = minuteOf(Date.now() + 3 * hour), w = await rig('timer', 6); loopFile([loop(at)]);
	assert.equal(await w.parks(10), true); await w.a.stop('quit'); const record = loadRecord(w.role)! as RoleRecord & { file: string }, texts: string[] = [];
	w.clock.now = at - 30_000; const b = world.agent({ id, name: 'Release watch', pane: 'wA:p1', tab: 'wA:t1', ui: true, deps: { now: () => w.clock.now } }); b.file = w.file; b.cwd = w.cwd; await b.start(); await b.call('boss_promote');
	assert.equal(loadRecord(w.role)?.park?.joinedAt, at - 30_000); w.clock.now = at + 60_000;
	await deliverPark(w.dir, { record, session: id, file: w.file, verdict: { state: 'live', reason: '' } }, async (_to, text) => (texts.push(text), { status: 'sent' }), () => w.clock.now);
	assert.match(texts[0]!, /still to come will wake you.*1 \(/); assert.doesNotMatch(texts[0]!, /One-shot/);
});
/** Parks by itself for a one-shot loop at `at`. `open` starts pi on its file again (`gap`: how long its own Herdr takes to answer before it is a main); `deliver` is the server's try to hand it its message. */
async function parkedFor(at: number) {
	const w = await rig('timer', 6), texts: string[] = [], ids: string[] = []; loopFile([loop(at)]); assert.equal(await w.parks(10), true); await w.a.stop('quit');
	const open = async (n: number, { gap = 0, pane = `wA:p2${n}`, reason = 'startup' } = {}) => {
		if (!world.herdr.panes.some(p => p.pane_id === pane)) { world.herdr.addTab(pane.replace('p', 't'), `again ${n}`); world.herdr.addPane(pane, pane.replace('p', 't')); }
		const run = world.herdr.runFor(pane) as (...a: unknown[]) => Promise<string>; let slow = gap;
		const b = world.agent({ id, name: 'Release watch', pane, tab: pane.replace('p', 't'), ui: true, deps: { now: () => w.clock.now, run: ((...a: unknown[]) => { w.clock.now += slow; slow = 0; return run(...a); }) as never } });
		b.file = w.file; b.cwd = w.cwd; await b.fire('session_start', { reason }); await world.quiet(); await b.call('boss_promote'); return b;
	};
	const deliver = (status: string) => deliverPark(w.dir, { record: loadRecord(w.role)! as RoleRecord & { file: string }, session: id, file: w.file, verdict: { state: 'live', reason: '' } }, async (_to, text, mail) => (texts.push(text), ids.push(mail), { status }), () => w.clock.now);
	return { w, open, deliver, texts, ids };
}
for (const pane of ['another pane', 'the same pane']) test(`a first reopening that closed before its message arrived, then one after the loop's minute, in ${pane}: that welcome hands the round over`, async () => {
	const at = minuteOf(Date.now() + 3 * hour), { w, open, deliver, texts, ids } = await parkedFor(at), seat = pane === 'the same pane' ? { pane: 'wA:p21' } : {};
	w.clock.now = at - 4 * 60_000; const b = await open(1); await assert.rejects(deliver('failed')); await assert.rejects(deliver('failed'));
	assert.equal(texts[1], texts[0], 'one opening, one text: the broker refuses another under the same id'); assert.equal(ids[1], ids[0]); await b.stop('quit');
	w.clock.now = at + 10 * 60_000; await open(2, seat); await deliver('sent');
	assert.match(texts.at(-1)!, /One-shot loops never fire.*1 \(/); assert.notEqual(ids.at(-1), ids[0]);
});
test('the minute passes while pi starts: its loops were armed before, so the welcome hands nothing over', async () => {
	const at = minuteOf(Date.now() + 3 * hour), { w, open, deliver, texts } = await parkedFor(at);
	w.clock.now = at - 10_000; await open(1, { gap: 30_000 }); assert.ok(w.clock.now > at); await deliver('sent');
	assert.doesNotMatch(texts.at(-1)!, /One-shot loops never fire/); assert.match(texts.at(-1)!, /still to come/);
});
test('a reload before the message arrives moves no loop to the missed ones: the running pi has fired it', async () => {
	const at = minuteOf(Date.now() + 3 * hour), { w, open, deliver, texts } = await parkedFor(at);
	w.clock.now = at - 60_000; const b = await open(1); await b.stop('reload'); w.clock.now = at + 60_000; await open(1, { reason: 'reload' }); await deliver('sent');
	assert.equal(loadRecord(w.role)?.park, undefined); assert.doesNotMatch(texts.at(-1)!, /One-shot loops never fire/);
});
test('both reopenings failed and he wakes it hours later: the welcome is written anew, with his hand and the missed loop', async () => {
	const at = minuteOf(Date.now() + 3 * hour), { w, open, deliver, texts } = await parkedFor(at);
	for (const n of [1, 2]) { w.clock.now = at - (5 - n) * 60_000; const b = await open(n); await assert.rejects(deliver('failed')); await b.stop('quit'); }
	changePark(w.dir, w.file, loadRecord(w.role)!.ended!.at, p => ({ ...p, failed: 'It did not take its message', failures: 2 })); w.clock.now = at + 3 * hour; wakeAway(w.dir, id, { by: BOSS }, w.clock.now);
	await open(3); await deliver('sent'); assert.match(texts.at(-1)!, /The boss opened it by hand/); assert.match(texts.at(-1)!, /One-shot loops never fire.*1 \(/);
});
/** What reaches a tab between sb's order to quit and the end of its pi, as it parks by itself. */
for (const how of ['draft', 'typed', 'extension', 'another agent'] as const) test(`what reaches a tab after parking asked it to quit is kept under its own name and wakes it: ${how}`, async () => {
	const w = await rig('timer', 6), ctx = w.a['ctx'] as { shutdown(): void }, quit = ctx.shutdown, words = how === 'another agent' ? '[straw net from=worker kind=call_peer] The build is red.' : 'words at the last second';
	ctx.shutdown = () => void (async () => {
		if (how === 'draft') Object.assign(w.a.ui, { getEditorText: () => words });
		else for (const h of w.a['handlers'].get('input') ?? []) await h({ type: 'input', text: words, source: how === 'extension' ? 'extension' : 'interactive' }, w.a['ctx']);
		quit();
	})();
	await w.parks(10); await w.a.stop('quit');
	assert.deepEqual(readLedger(w.dir, w.file).missed.map(m => [m.from, m.text]), [[how === 'draft' ? 'a draft the boss had not sent' : how === 'typed' ? BOSS : 'input during shutdown', words]]); assert.ok(loadRecord(w.role)?.park?.wake);
});
test('a loop on an event, one without a time, an unreadable file or a loop of another session keeps the tab', async () => {
	const at = Date.now() + 3 * hour, event = { trigger: { type: 'event', source: 'ready' } };
	const hybrid = { trigger: { type: 'hybrid', cron: '0 1 * * *', event: { source: 'ready' }, debounceMs: 0 } };
	for (const [loops, why] of [[[loop(at), loop(at, event)], /event/], [[loop(at, hybrid)], /event/], [[loop(at, { trigger: { type: 'dynamic' }, dynamic: { awaitingUpdate: true } })], /event/], [[loop(at, { status: '?' })], /could not be read/]] as const) {
		const w = await rig('timer', 6); loopFile([...loops]);
		await assert.rejects(w.ask(), why); assert.equal(await w.parks(10), false);
		await world.stopAll(); world = new World();
	}
	const w = await rig(link, 6); loopFile([loop(at, { waitId: 'loop:other' })]);
	await assert.rejects(w.ask(), /unclear wait: #1/); loopFile([loop(at, { status: 'paused' })]); await assert.rejects(w.ask(), /unclear wait: #1/);
});
test('no flapping: a loop due within the hour keeps the tab, and a tab that came back stays an hour', async () => {
	const often = await rig(link, 0); loopFile([loop(0, { recurring: true, trigger: { type: 'cron', schedule: '*/30 * * * *' } })]);
	for (const m of [10, 31, 62, 93, 200]) assert.equal(await often.parks(m), false, `${m} min`);
	await world.stopAll(); world = new World();
	const w = await rig('timer', 9), text = 'sb: you parked this conversation at noon for CI.';
	w.a.transcript.push({ type: 'custom_message', customType: 'intercom_message', timestamp: new Date(w.now).toISOString(), details: { message: { content: { text } } } } as never, { type: 'message', message: { role: 'assistant', content: 'Nothing new.', stopReason: 'stop' } });
	assert.equal(await w.parks(31), false); assert.equal(await w.parks(59), false);
	assert.deepEqual(w.a.sent.filter(m => m.customType === WRAP_MESSAGE), []);
	assert.equal(await w.parks(60), true);
});
test('a todo blocked by a waiting one waits with it; one blocked by finished work is ready', async () => {
	const w = await rig(), first = { id: 1, subject: 'Build', status: 'pending' as const, metadata: { waitsOn: 'timer', until: w.when(6) } };
	w.ledger.commit([first, { id: 2, subject: 'Ship', status: 'pending', blockedBy: [1] }]); await w.ask(); await w.a.tool('boss_wrap', { park: false });
	w.ledger.commit([first, { id: 2, subject: 'Ship', status: 'pending', blockedBy: [3] }, { id: 3, subject: 'Test', status: 'completed' }]); await assert.rejects(w.ask(), /ready/);
	w.ledger.commit([first, { id: 2, subject: 'Ship', status: 'pending', blockedBy: [1], metadata: { waitsOn: 'approval' } }]); await assert.rejects(w.ask(), /unclear wait: #2/);
});

test('a known end one hour away stays; an overdue timer or ready work cannot park', async () => {
	const w = await rig('timer', 1.5); assert.equal((await w.look()).length, 0);
	await assert.rejects(w.ask(), /hour/);
	w.clock.now += 2 * hour; await assert.rejects(w.ask(), /ready|due/);
	w.ledger.commit([{ id: 1, subject: 'Do now', status: 'pending' }]); await assert.rejects(w.ask(), /ready/);
});
for (const wait of ['customer choice through the boss', '等客戶回覆，由老闆轉達', 'unknown', 'approval', 'plain CLI reply', 'direct broker on another machine']) test(`stay reachable: ${wait}`, async () => {
	const w = await rig(wait);
	assert.match(String((await w.look())[0]?.content), /#1/);
	await assert.rejects(w.ask(), /unclear.*timer/i);
	assert.equal(loadRecord(w.role)?.ended, undefined);
});
test('a main with an unanswered card neither parks nor wraps, even after clearing its ledger', async () => {
	const w = await rig('timer', 4, true);
	await assert.rejects(w.ask(), /W7/);
	w.ledger.commit([]);
	await assert.rejects(w.a.tool('boss_wrap', { summary: 'Done' }), /W7/);
});
const boss = { need: '請交付檔案。' };
test('ordinary wrap keeps the known open card when the other questions are unreadable', async () => {
	const w = await rig('timer', 4, true, false, true); w.ledger.commit([]);
	const wrap = w.a.tool('boss_wrap', { summary: 'Done' });
	await Promise.race([assert.rejects(wrap, /W7/), until(() => w.a.dialogs.length, 'unexpected confirm').then(() => assert.fail('offered wrap'))]);
});
test('a holder without round support cannot receive a delegated wait', async t => {
	const w = await rig(); t.after(seat(w.dir)); commandRecord(w.dir).write({ at: w.now, holder: 'holder' });
	await assert.rejects(w.ask({ boss: { ...boss, for: 'Release watch' } }), /command center/);
});
test('a late first ask is brought forward for a night deadline, but an unspecified time still waits half an hour', () => {
	const now = new Date(2026, 11, 25, 15).getTime(), until = new Date(now + 8 * hour).toISOString();
	const next = (at: number, askAt?: string) => parkRequest({ until, why: 'sample', boss: { need: 'File?', askAt } }, waiting([], at, false, {}), at, '/', id, 'Test').boss?.next;
	assert.equal(next(now, until), now + 5 * hour);
	assert.equal(next(now + 5.75 * hour), now + 6.25 * hour);
});
test('a parked reply through the command center covers the earlier question, ordinary mail does not', async () => {
	const w = await rig();
	const mail = (text: string, dlv?: string) => ({ type: 'custom_message', customType: 'intercom_message', details: { message: { content: { text: `sb: you parked this conversation at noon.\n${keptText([{ from: 'center', at: w.now, text, dlv }])}` } } } });
	w.a.transcript.push({ type: 'message', message: { role: 'assistant', content: 'Which file?', stopReason: 'stop' } }, mail('Other news.'));
	assert.doesNotMatch(String((await w.look())[0]?.content), /boss_wrap/);
	w.a.transcript.push(mail(`The boss's words through the command center at noon: "blue.csv"`, '0123456789abcdef'));
	await assert.rejects(w.ask(), /unanswered/); w.a.transcript.push({ type: 'message', message: { role: 'assistant', content: 'Got it.', stopReason: 'stop' } });
	await w.ask(); await w.a.tool('boss_wrap', { park: false });
});
test('card alone gets an idle parking hint', async t => {
	const w = await rig('timer', 4, true); t.after(seat(w.dir)); w.ledger.commit([]); await w.look();
	assert.ok(w.a.sent.some(m => /boss_wrap.*boss:.*card/.test(m.content)));
});
function seat(dir: string) {
	const r = commandRecord(dir), lock = r.lock('holder'); assert.ok(lock.ok);
	r.write({ at: Date.now(), holder: 'holder', parkRounds: true }); return lock.release;
}
test('only his named wait moves to the seat; another todo or vacancy keeps the tab', async t => {
	const w = await rig('boss'), input = { boss: { ...boss, todo: 1, askAt: w.when(3) } };
	await assert.rejects(w.ask(input), /command center/i);
	const leave = seat(w.dir); t.after(leave);
	await assert.rejects(w.ask(), /unclear/);
	await assert.rejects(w.ask({ boss: { ...boss, todo: 1, need: '' } }), /need/);
	await assert.rejects(w.ask({ boss }), /unclear/);
	await w.ask(input);
	leave(); await w.a.fire('agent_settled'); await until(() => w.a.notices.some(x => x.text.includes('Not parked')), 'seat rechecked');
	assert.equal(loadRecord(w.role)?.park, undefined);
});
test('the open card is a wait even with no todo; only naming that card covers it', async t => {
	const w = await rig('timer', 4, true); t.after(seat(w.dir)); w.ledger.commit([]);
	await assert.rejects(w.ask({ boss }), /W7/);
	await assert.rejects(w.ask({ boss: { ...boss, card: 'W3' } }), /W7/);
	await w.ask({ boss: { ...boss, card: 'W7' } }); await w.a.fire('agent_settled'); await until(() => w.a.stopped, 'card parked');
	assert.equal(loadRecord(w.role)?.park?.boss?.card, 'W7');
	assert.equal(loadRecord(w.role)?.park?.boss?.next, w.now + hour / 2);
});
test('an old server does not close a tab with a delegated wait, even when there are no links', async t => {
	const w = await rig('timer', 4, false, true); t.after(seat(w.dir));
	await assert.rejects(w.ask({ boss }), /server.*boss wait/);
});

test('one failed compaction still parks the same file with all links and the earliest timer, without a pool post', async () => {
	const w = await rig('train:2026-12-26-a car:aabbccd'); let attempts = 0;
	Object.assign(w.a['ctx'] as object, { getContextUsage: () => ({ tokens: 100001 }), compact: (o: { onError(e: Error): void }) => { attempts++; o.onError(new Error('model offline')); } });
	await w.ask(); await w.a.fire('agent_settled');
	await until(() => w.a.stopped, 'parked'); await w.a.stop('quit');
	const r = JSON.parse(readFileSync(w.role, 'utf8'));
	assert.equal(attempts, 1); assert.equal(r.ended.reason, 'parked'); assert.equal(r.park.until, w.now + 4 * hour);
	assert.deepEqual(r.park.links, ['train:2026-12-26-a', 'car:aabbccd']);
	assert.equal(readItems(w.dir, poolKey(w.cwd).key).length, 0); assert.ok(existsSync(w.file));
});
test('an explicit withdrawal ends an accepted pause without a word; what another program types cancels it, and says so', async () => {
	const w = await rig(); await w.ask();
	const notices = () => w.a.sent.filter(m => m.customType === 'straw-boss-close-refused');
	await w.a.tool('boss_wrap', { park: false }); await w.a.fire('agent_settled');
	assert.equal(notices().length, 0);
	await w.ask(); await w.a.fire('input', { source: 'extension', text: 'correction' }); await w.a.fire('agent_settled');
	assert.equal(notices().length, 1); assert.match(String(notices()[0]!.content), /Not parked/);
	assert.equal(w.a.stopped, false); assert.equal(loadRecord(w.role)?.ended, undefined);
});
/** A pause accepted in a turn that still runs, and the turns that wakes of its own monitors start after it (2026-12-29). */
async function pausedTurn() {
	const w = await rig('timer', 6), { a } = w; a.idle = false; await a.fire('agent_start'); await w.ask();
	const settle = async ({ more = false, stop = 'stop' } = {}) => { a.transcript.push(said({ role: 'assistant', content: 'Noted.', stopReason: stop })); a.idle = !more; await a.fire('agent_settled'); await new Promise(r => setImmediate(r)); await world.quiet(); };
	const wake = async () => { a.idle = false; await a.fire('agent_start'); await a.fire('message_start', { message: { role: 'custom', customType: 'pi-loop-monitor', content: 'Loop #12 fired', details: { loopId: '12' } } }); };
	const refused = () => a.sent.filter(m => m.customType === 'straw-boss-close-refused').map(m => String(m.content));
	return { ...w, settle, wake, refused, ended: () => until(() => a.stopped || refused().length > 0, 'parked or refused') };
}
test('an accepted pause stands through queued wakes of its own monitors; asked again, it says so', async () => {
	const w = await pausedTurn(); await w.settle({ more: true });
	for (const more of [true, true, false]) { await w.wake(); assert.deepEqual(w.refused(), []); assert.match(JSON.stringify(await w.ask()), /already accepted/); await w.settle({ more }); }
	await w.ended(); assert.equal(w.a.stopped, true); assert.deepEqual(w.refused(), []); await w.a.stop('quit'); assert.equal(loadRecord(w.role)?.ended?.reason, 'parked');
});
for (const [how, why] of [['ready work', /ready/], ['a failed turn', /without a normal answer/]] as const) test(`${how} after a wake keeps the tab an accepted pause would close`, async () => {
	const w = await pausedTurn(); await w.settle({ more: true }); await w.wake();
	if (how === 'ready work') w.ledger.commit([{ id: 1, subject: 'Read the red run', status: 'pending' }]);
	await w.settle({ stop: how === 'a failed turn' ? 'error' : 'stop' }); await w.ended();
	assert.equal(w.a.stopped, false); assert.equal(w.refused().length, 1); assert.match(w.refused()[0]!, why); assert.equal(loadRecord(w.role)?.ended, undefined);
});
test('a queued local intercom message asks to wake the parked owner but is not copied into the role', async () => {
	const w = await rig(), to = 'abcdef01-0000-4000-8000-000000000000', file = join(w.root, 'other.jsonl'), path = recordPath(w.dir, file);
	writeFileSync(path, JSON.stringify({ role: 'main', pane: 'other', workspace: 'wA', tab: 'wA:t10', file, at: w.now }));
	parkRole(w.dir, file, 'other', w.now, { session: to, name: 'Build', until: w.now + 2 * hour, why: 'CI', tickets: [], links: [] });
	await w.a.fire('tool_result', { toolName: 'intercom', input: { action: 'send', to, message: 'private text' }, details: { delivery: 'queued' }, content: [] });
	assert.match(loadRecord(path)?.park?.wake ?? '', /intercom/); assert.doesNotMatch(readFileSync(path, 'utf8'), /private text/);
});

test('local send to a pruned parked session keeps the message before waking it', async () => {
	const w = await rig(), to = 'abcdef01-0000-4000-8000-000000000000', file = join(w.root, 'other.jsonl'), path = recordPath(w.dir, file);
	writeFileSync(path, JSON.stringify({ role: 'main', pane: 'other', workspace: 'wA', tab: 'wA:t10', file, at: w.now }));
	parkRole(w.dir, file, 'other', w.now, { session: to, name: 'Build', until: w.now + 2 * hour, why: 'CI', tickets: [], links: [] });
	await w.a.fire('tool_result', { toolName: 'intercom', input: { action: 'send', to, message: 'private text' }, details: { delivery: 'failed', reason: 'Session not found' } });
	assert.match(loadRecord(path)?.park?.wake ?? '', /message/); assert.deepEqual(readLedger(w.dir, file).missed.map(m => m.text), ['private text']);
});

test('mail to a parked main says which main it is, by its full id, and what wakes it; delivered mail says nothing', async () => {
	const w = await rig(), to = 'abcdef01-0000-4000-8000-000000000000', file = join(w.root, `stamp_${to}.jsonl`), path = recordPath(w.dir, file), body = { content: [{ type: 'text', text: 'broker' }] };
	const park = () => { writeFileSync(path, JSON.stringify({ role: 'main', pane: 'other', workspace: 'wB', tab: 'wB:t10', file, at: w.now })); parkRole(w.dir, file, 'other', w.now, { session: to, name: 'Patreon 公告', until: w.now + 2 * hour, why: 'CI', tickets: [], links: [] }); };
	const mail = async (input: object, details: object) => { park(); const got = await w.a.fireResult('tool_result', { toolName: 'intercom', input: { action: 'send', message: 'hello', ...input }, details, ...body }) as { content: { text: string }[] } | undefined; return { all: got?.content.map(c => c.text), text: got?.content.at(-1)?.text ?? '', wake: loadRecord(path)?.park?.wake }; };
	const queued = { delivered: true, delivery: 'queued', outcomeKnown: true }, refused = (code: string, reason = code) => ({ delivered: false, delivery: 'failed', outcomeKnown: true, code, reason });
	const who = new RegExp(`«Patreon 公告» \\(session ${to}, parked in workspace wB\\) is a parked main`);
	for (const name of [to, to.slice(0, 8), 'patreon 公告']) {
		const got = await mail({ to: name, noWake: true }, queued);
		assert.equal(got.wake, undefined); assert.equal(got.all?.[0], 'broker'); assert.equal(got.all?.length, 2); assert.match(got.text, who); assert.match(got.text, /does not wake it.*24 hours.*tower of its workspace/); assert.doesNotMatch(got.text, /\n/);
	}
	const woke = await mail({ to }, queued); assert.match(woke.wake ?? '', /intercom/); assert.match(woke.text, who); assert.match(woke.text, /asked for its wake/); assert.doesNotMatch(woke.text, /does not wake/);
	for (const details of [{ error: true, ...refused('E_TARGET_DISCONNECTED') }, { error: true, ...refused('E_TARGET_NOT_FOUND', 'Session not found') }]) {
		const got = await mail({ to, action: 'ask' }, details); assert.equal(got.wake, undefined); assert.match(got.text, who); assert.match(got.text, /did not reach it and does not wake it/);
	}
	const kept = await mail({ to }, refused('E_TARGET_NOT_FOUND', 'Session not found')); assert.match(kept.text, new RegExp(`sb kept the text for «Patreon 公告» \\(session ${to}, parked in workspace wB\\)`)); assert.match(kept.wake ?? '', /in sb/);
	for (const details of [{ delivered: true, delivery: 'socket', outcomeKnown: true }, { recipientLabel: 'Patreon 公告' }, { ...refused('E_X'), outcomeKnown: false }]) assert.equal((await mail({ to }, details)).all, undefined);
	assert.equal((await mail({ to: 'nobody here' }, refused('E_TARGET_NOT_FOUND'))).all, undefined);
	world.broker.sessions.set(to, { id: to, name: 'Patreon 公告', regs: new Map() } as never); assert.equal((await mail({ to }, refused('E_MUTUAL_ASK'))).all, undefined, 'it is open: its record stays until it took its first message');
});
test('a chatter, who sees no main on the board, learns none from the answer to its mail', async () => {
	const w = await rig(), to = 'abcdef01-0000-4000-8000-000000000000', file = join(w.root, `stamp_${to}.jsonl`), path = recordPath(w.dir, file);
	const chatter = world.agent({ id: 'chatter-1', name: 'helper', pane: 'wA:p7', tab: 'wA:t1' }); world.herdr.addPane('wA:p7', 'wA:t1', 'pi'); await chatter.start(); assert.equal(world.herdr.pane('wA:p7').tokens.sb_role, 'member');
	const mail = async (input: object, details: object) => { writeFileSync(path, JSON.stringify({ role: 'main', pane: 'other', workspace: 'wB', tab: 'wB:t10', file, at: w.now })); parkRole(w.dir, file, 'other', w.now, { session: to, name: 'Secret plan', until: w.now + 2 * hour, why: 'CI', tickets: [], links: [] });
		return JSON.stringify(await chatter.fireResult('tool_result', { toolName: 'intercom', input: { action: 'send', to: 'abcdef01', message: 'hello', ...input }, details, content: [{ type: 'text', text: 'broker' }] }) ?? ''); };
	for (const got of [await mail({}, { delivered: true, delivery: 'queued' }), await mail({ noWake: true }, { delivered: true, delivery: 'queued' }), await mail({}, { delivered: false, delivery: 'failed', outcomeKnown: true, reason: 'Session not found' })]) assert.doesNotMatch(got, /Secret plan|wB/);
	assert.match(loadRecord(path)?.park?.wake ?? '', /in sb/, 'the message still wakes it');
});
test('a short id that several sessions share lists each full id and name sb knows, once', async () => {
	const w = await rig(), ids = ['1111', '2222', '3333', '4444'].map(n => `abcdef01-${n}-4000-8000-000000000000`), short = 'abcdef01', at = (id: string) => join(w.root, `stamp_${id}.jsonl`);
	const role = (id: string, pane: string) => writeFileSync(recordPath(w.dir, at(id)), JSON.stringify({ role: 'main', pane, workspace: 'wB', tab: `wB:${pane}`, file: at(id), at: w.now }));
	for (const [i, name] of ['Posts', 'Maps'].entries()) { role(ids[i]!, `p${i}`); parkRole(w.dir, at(ids[i]!), `p${i}`, w.now, { session: ids[i]!, name, until: w.now + 2 * hour, why: 'CI', tickets: [], links: [] }); }
	writeFileSync(at(ids[2]!), JSON.stringify({ type: 'session', id: ids[2] }) + '\n' + JSON.stringify({ type: 'session_info', name: 'Old one' }) + '\n'); role(ids[2]!, 'p2');
	role(ids[3]!, 'p3'); noteClosed(w.dir, at(ids[3]!), { at: w.now, session: ids[3]!, name: 'Wrapped', why: 'done', done: [] }); rmSync(recordPath(w.dir, at(ids[3]!)));
	const details = { delivered: false, delivery: 'failed', outcomeKnown: true, code: 'E_AMBIGUOUS_TARGET', reason: `Multiple disconnected sessions named "${short}" can receive queued mail.` };
	const got = await w.a.fireResult('tool_result', { toolName: 'intercom', input: { action: 'send', to: short, message: 'hello' }, details, content: [{ type: 'text', text: 'broker' }] }) as { content: { text: string }[] };
	const text = got.content.at(-1)!.text; assert.equal(got.content.length, 2);
	for (const [i, name] of ['Posts', 'Maps', 'Old one', 'Wrapped'].entries()) assert.equal(text.split(`«${name}» (session ${ids[i]}`).length, 2, name);
	assert.match(text, /Posts» \(session [^)]*parked in workspace wB\)/); assert.doesNotMatch(text, /Old one» \([^)]*parked/); assert.match(text, /full id/); assert.equal(loadRecord(recordPath(w.dir, at(ids[0]!)))?.park?.wake, undefined);
});

test('settled todo links block the reminder and the call, including extra watch links', async () => {
	const w = await rig('todo:t_abcdefghij');
	writeCap(join(w.dir, 'capacity'), { v: 1, session: 'project-a', updated: w.now, open: 0, doing: [], ready: [], closed: [{ id: 1, uid: 't_abcdefghij' }] });
	assert.doesNotMatch(String((await w.look())[0]?.content), /boss_wrap/);
	await assert.rejects(w.ask(), /already settled/);
	w.ledger.commit([{ id: 1, subject: 'timer', metadata: { until: w.when(6), waitsOn: 'timer' }, status: 'pending' }]);
	await assert.rejects(w.ask({ watch: ['todo:t_abcdefghij'] }), /already settled/);
	await assert.rejects(w.ask({ watch: ['car:dead777'] }), /unknown|unclear/);
});

test('uncommitted files stay in the folder the session comes back to, so they do not hold the tab', async () => {
	const w = await rig(); execFileSync(resolveExe('git'), ['init', '-q', w.cwd]);
	writeFileSync(join(w.cwd, 'pending.txt'), 'draft');
	assert.equal(await w.parks(10), true); assert.equal(readFileSync(join(w.cwd, 'pending.txt'), 'utf8'), 'draft');
});

test('the workspace must have a second pane and its own live tower', async () => {
	const w = await rig(), { herdr } = world, ws = herdr.workspaces[0]!;
	ws.tokens = { tower: 'missing-service' };
	await assert.rejects(w.ask(), /live tower/);
});

test('closing the last pane cannot strand the parked records', async () => {
	const w = await rig(), { herdr } = world;
	herdr.panes.splice(0, herdr.panes.length, herdr.pane('wA:p1'));
	await assert.rejects(w.ask(), /last pane/);
});

for (const view of [false, true]) test(`a main in core holds no Herdr workspace open for one that parks, its view does (${view})`, async t => {
	const home = mkdtempSync(join(tmpdir(), 'sb-park-core-')), core = await fakeCore(home); t.after(() => core.close());
	writeFileSync(join(world.stateDir, 'config.json'), JSON.stringify({ towerRuns: { enabled: false }, core: { home } })); // rig() turns the runs on once the session stands
	await coreClient(home).request({ op: 'open', id: 'm1', key: 'm1', argv: ['pi'], cwd: home, labels: { group: 'wA' }, on_loss: 'restore', resume: { argv: ['pi', '--session', 'x'], cwd: home } });
	const w = await rig(), { herdr } = world;
	herdr.panes.splice(0, herdr.panes.length, herdr.pane('wA:p1'));
	if (view) { herdr.addPane('wA:p5', 'wA:t5', 'shell'); herdr.pane('wA:p5').tokens.sb_view = 'm1'; await w.ask(); }
	else await assert.rejects(w.ask(), /last pane/);
});

test('late input after the quit request does not undo an ordinary wrap', async () => {
	const w = await rig(); w.ledger.commit([]);
	const call = w.a.tool('boss_wrap', { summary: 'Done' });
	await until(() => w.a.dialogs.length, 'confirm wrap'); w.a.dialogs.at(-1)!.settle(true); await call;
	await until(() => w.a.stopped, 'irreversible quit');
	await w.a.fire('input', { source: 'interactive', text: 'late' }); await w.a.fire('agent_start');
	// The role record goes with this close, so only the session's own marks say whether the wrap stands.
	const marks = w.a.entries.flatMap(e => e.data && typeof e.data === 'object' && 'wrapped' in e.data ? [e.data.wrapped] : []);
	assert.equal(typeof marks.at(-1), 'number');
});

test('both reviews: prose cannot prove a timer, in either language or even for dates', async () => {
	const w = await rig(''), accepted: string[] = [];
	for (const subject of [
		'等業主回信', '等廠商報價', '等 Molly 給檔案', '待主管決定', '等洪偉看過', '等窗口回報', "waiting on Molly's email", '等客戶回信', 'waiting for approval', "wait for the vendor's quote", 'after the owner decides', '業主簽約後接續',
		'業主週五給圖檔後匯入', '跟 Molly 拿新版報價單', '收到廠商報價後更新成本表', '催林經理簽核報銷單', '1/6 問業主圖面改好了沒',
		'Import the CAD files once Molly sends them', 'Hear back from Acme on the contract', 'Follow up with Legal on the NDA', '等客戶確認樣品照片', "Wait for Kevin's go-ahead before the migration",
		'1/5 早上看夜間備份有沒有成功', '元旦後把維護公告撤下', '下週一重跑效能測試，比對數字', 'Check the error rate a week into the rollout', 'Rotate the staging certificate on Jan 8', '1/8 更新 staging 憑證',
		'等 1/5 凌晨備份跑完再看結果', '1/10 檢查使用者註冊數', 'After the Jan 5 release window, check the logs', 'Re-run the login e2e on Jan 5', 'Build window',
	]) {
		w.ledger.commit([{ id: 1, subject, metadata: { until: w.when(6) }, status: 'pending' }]);
		try { await w.ask(); accepted.push(subject); await w.a.tool('boss_wrap', { park: false }); }
		catch (e) { assert.match((e as Error).message, /waitsOn/); }
	}
	assert.deepEqual(accepted, []);
	const text = String((await w.look())[0]?.content); assert.match(text, /timer/); assert.match(text, /Fill missing waits.*boss_wrap/);
	await w.ask({ watch: { command: 'exit 75', cwd: w.cwd, minutes: 5 } });
});

test('a timer requires until; a timer or a valid link decides without reading the words', async () => {
	const w = await rig('timer', 0); await assert.rejects(w.ask(), /timer.*until/);
	for (const waitsOn of ['timer', 'car:abcd123']) {
		w.ledger.commit([{ id: 1, subject: '檢查使用者註冊數', description: 'login', status: 'pending', metadata: { waitsOn, until: w.when(6) } }]);
		await w.ask({ why: 'login' }); await w.a.tool('boss_wrap', { park: false });
	}
});

test('CH4-F001: a question holds the idle pause hint, not explicit parking', async () => {
	const w = await rig();
	w.a.transcript.push({ type: 'message', message: { role: 'assistant', content: '要部署嗎？', stopReason: 'stop' } });
	assert.doesNotMatch(String((await w.look())[0]?.content), /boss_wrap/);
	await w.ask(); await w.a.tool('boss_wrap', { park: false });
	w.a.transcript.push({ type: 'message', message: { role: 'user', content: '第二份。' } }); await assert.rejects(w.ask(), /unanswered/);
	w.a.transcript.push({ type: 'message', message: { role: 'assistant', content: '收到。', stopReason: 'stop' } }); await w.ask();
});

test('CH4-F001: an open page blocks the reminder but not explicit parking; a skipped question blocks both', async () => {
	const w = await rig(), say = (message: unknown) => w.a.transcript.push({ type: 'message', message });
	say({ role: 'toolResult', toolName: 'show_doc', content: [] }); say({ role: 'assistant', content: '表單已經開在瀏覽器，請填完送出。' });
	assert.doesNotMatch(String((await w.look())[0]?.content), /boss_wrap/);
	await w.ask(); await w.a.tool('boss_wrap', { park: false });
	w.a.transcript.push({ type: 'custom_message', customType: 'better-show' }); await assert.rejects(w.ask(), /unanswered/); say({ role: 'assistant', content: 'Thanks.', stopReason: 'stop' }); await w.ask(); await w.a.tool('boss_wrap', { park: false });
	say({ role: 'assistant', content: 'Which?' }); say({ role: 'toolResult', toolName: 'ask_user_question', details: { answers: [], unanswered: [1] } });
	await assert.rejects(w.ask(), /unanswered question/);
	say({ role: 'toolResult', toolName: 'ask_user', details: {} }); say({ role: 'assistant', content: 'Thanks.', stopReason: 'stop' }); await w.ask();
});

test('a ticket or pool item without a record here is refused; an open one with a record parks, a claimed ticket too', async () => {
	const w = await rig(), item = postItem(w.dir, { project: w.cwd, task: { subject: 'Build' }, by: 'boss', now: w.now });
	for (const link of ['ticket:DEMO-99999', 'item:p_abcdefghij']) await assert.rejects(w.ask({ watch: [link] }), /no record on this computer/);
	const store = openStore(storeDirFor(w.cwd).dir), bound = { target: 'EX', source: 'linear' as const, cache: { type: 'unstarted' } };
	store.setBinding({ source: 'linear', targets: ['EX'] });
	const [, claimed] = ['EX-4', 'EX-5'].map(id => store.create('sync', { local: { title: 'Issue', state: 'open' }, remote: { id, ...bound } }).uid);
	store.transactSteps(claimed!, 'ttt', [x => claimOp(x, { kind: 'user', user: 'me' }, { now: w.now, who: { user: 'me' }, link: () => undefined })]);
	for (const link of [`item:${item.id}`, 'ticket:EX-4', 'ticket:EX-5']) { await w.ask({ watch: [link] }); await w.a.tool('boss_wrap', { park: false }); }
});

test('a real tool or card answer counts, a cancellation does not', async () => {
	const w = await rig();
	const say = (message: unknown) => w.a.transcript.push({ type: 'message', message });
	const accept = async () => { say({ role: 'assistant', content: 'Noted.', stopReason: 'stop' }); await w.ask(); await w.a.tool('boss_wrap', { park: false }); };
	for (const toolName of ['ask_user_question', 'boss_wait_ask']) {
		say({ role: 'toolResult', toolName, details: { cancelled: true } });
		await w.ask(); await w.a.tool('boss_wrap', { park: false });
		say({ role: 'toolResult', toolName, details: { answered: true } });
		await assert.rejects(w.ask(), /unanswered/); await accept();
	}
	say({ role: 'assistant', content: 'Proceed?' });
	w.a.transcript.push({ type: 'custom_message', customType: 'intercom_message', details: { message: { content: { text: '[straw net from=tower id=sb-tower-wa role=tower kind=wait_card wait=W1] done' } } } });
	await accept();
});

test('a tower that cannot reopen this file never lets it close', async () => {
	const w = await rig();
	writeFileSync(join(w.dir, 'config.json'), JSON.stringify({ towerRuns: { enabled: false } }));
	await assert.rejects(w.ask(), /tower runs/);
	writeFileSync(join(w.dir, 'config.json'), '{}');
	world.herdr.workspaces[0]!.worktree = { checkout_path: join(w.root, 'different') };
	await assert.rejects(w.ask(), /outside/);
});
test('a queued message blocks parking, his draft does not, and input undoes a wrap before pi quits', async () => {
	const w = await rig();
	w.a.pending = true; await assert.rejects(w.ask(), /queued/); w.a.pending = false;
	Object.assign(w.a.ui, { getEditorText: () => 'wait a moment' }); await w.ask(); await w.a.tool('boss_wrap', { park: false });
	Object.assign(w.a.ui, { getEditorText: () => '' }); w.ledger.commit([]);
	const call = w.a.tool('boss_wrap', { summary: 'Done' });
	await until(() => w.a.dialogs.length, 'confirm wrap'); w.a.dialogs.at(-1)!.settle(true); await call;
	await w.a.fire('input', { source: 'interactive', text: 'one more correction' });
	assert.equal(loadRecord(w.role)?.wrapped, undefined); assert.equal(w.a.stopped, false);
});
test('no deadline past 30 days, bad link, out-of-range interval or check in another folder', async () => {
	const w = await rig();
	await assert.rejects(w.ask({ until: w.when(721) }), /30 days/);
	await assert.rejects(w.ask({ watch: ['item:bad'] }), /link/);
	await assert.rejects(w.ask({ watch: { command: 'exit 75', cwd: w.cwd, minutes: 4 } }), /5.*60/);
	await assert.rejects(w.ask({ watch: { command: 'exit 75', cwd: w.root, minutes: 5 } }), /folder/);
});

test('the last ask before a deadline leaves room for a retry, and a morning deadline is asked about at nine', async () => {
	const { lastAsk } = await import('../src/waitparking.ts'), at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();
	assert.equal(lastAsk(at(10, 6)), at(9, 20)); assert.equal(lastAsk(at(10, 23)), at(10, 20)); assert.equal(lastAsk(at(10, 9)), at(9, 20));
	assert.equal(lastAsk(at(10, 9, 45)), at(10, 9)); assert.equal(lastAsk(at(10, 15)), at(10, 14));
});

/** Another main on this computer with one open todo, by its capacity file and its session file. */
function deskMain(dir: string, at: number) {
	const desk = '01a29cc3-0000-7000-8000-000000000002', uid = 't_abcdefghij', tasks = [{ id: 2, uid, subject: 'Weekly cut', status: 'in_progress' }], file = join(dir, `desk_${desk}.jsonl`);
	writeFileSync(file, `${JSON.stringify({ type: 'session', id: desk })}\n${JSON.stringify({ type: 'custom', id: 'a', parentId: null, customType: 'todo/v1', data: { v: 1, sessionId: desk, tasks, nextId: 9 } })}\n`);
	writeFileSync(recordPath(dir, file), JSON.stringify({ role: 'main', pane: 'pd', tab: 'td', workspace: 'wD', at, file }));
	writeCap(join(dir, 'capacity'), { v: 1, session: desk, updated: at, open: 1, doing: [], ready: [], waitTodos: [{ id: 2, uid }], line: { at, now: 'x', items: [], who: 'release desk' } });
	return { uid, file, desk };
}
test('refused for a wait in words, the parking hint and the call give the link the todo tool gives, and with it the main parks', async () => {
	const w = await rig('release desk says so', 0), { uid } = deskMain(w.dir, w.now);
	const [guard] = [...w.ledger.guards].filter(([id]) => id === 'sb-wait-links'), task = { id: 1, subject: 'Build window', status: 'pending', metadata: { waitsOn: 'release desk says so' } };
	const tool = await guard![1].check({ op: 'create', params: { action: 'create', subject: 'Build window', waitsOn: 'release desk says so' }, before: [], after: [task], sessionId: id, cwd: w.cwd }) as string;
	const offer = /release desk"?: (todo:\S+ \(#2 "Weekly cut"\))/.exec(tool)?.[1]; assert.equal(offer, `todo:${uid} (#2 "Weekly cut")`);
	await assert.rejects(w.ask(), (e: Error) => /unclear wait: #1/.test(e.message) && e.message.includes(offer!));
	assert.equal(await w.parks(10), false); const [said, more] = await w.look(); assert.ok(String(said!.content).includes(offer!), String(said!.content)); assert.equal(more, undefined);
	const waitsOn = offer!.split(' ')[0]!, next = { ...task, metadata: { waitsOn } };
	assert.equal(await guard![1].check({ op: 'update', params: { action: 'update', id: 1, waitsOn }, before: [task], after: [next], sessionId: id, cwd: w.cwd }), undefined);
	w.ledger.commit([next as never]); assert.equal(await w.parks(41), true);
});
test('the advice that sb adds to a todo result gives that link too', async () => {
	const w = await rig('release desk says so', 4), { uid } = deskMain(w.dir, w.now), result = await w.a.tool('todo', { action: 'list' });
	const event = await w.a.fireChained('tool_result', { toolName: 'todo', toolCallId: 'x', input: { action: 'list' }, ...result, isError: false });
	assert.match((event.content as { text: string }[]).map(c => c.text).join('\n'), new RegExp(`unclear wait: #1[^]*todo:${uid}`));
});
test('the todo tool lets the waits through that parking can check: a loop and a timer', async () => {
	const w = await rig(), guard = [...w.ledger.guards].find(([id]) => id === 'sb-wait-links')![1];
	for (const metadata of [{ waitsOn: link }, { waitsOn: 'timer', until: w.when(4) }]) {
		loopFile([loop(w.now + 3 * hour)]);
		const params = { action: 'create', subject: 'x', ...metadata }, task = { id: 1, subject: 'x', status: 'pending', metadata };
		assert.equal(await guard.check({ op: 'create', params, before: [], after: [task], sessionId: id, cwd: w.cwd }), undefined);
		w.ledger.commit([task as never]); await w.ask(); await w.a.tool('boss_wrap', { park: false });
	}
	loopFile([]);
});
test('one word before it stays: a main with an old wait in words hears once what to settle; one that parks in the same quiet minutes hears nothing', async () => {
	const w = await rig('Luna replies', 0); w.ledger.commit([{ id: 1, uid: 't_bcdefghijk', subject: 'Build window', status: 'pending', metadata: { waitsOn: 'Luna replies', until: new Date(w.now + 60_000).toISOString() } } as never]);
	for (const minute of [5, 10, 20, 30, 31, 40, 60, 120, 600]) assert.equal(await w.parks(minute), false);
	const told = w.a.sent.filter(m => m.customType === WRAP_MESSAGE); assert.equal(told.length, 1); assert.match(String(told[0]!.content), /entries to settle.*#1 "Build window"/);
	await world.stopAll(); world = new World();
	const p = await rig('car:aabbccd'); for (const minute of [5, 9]) assert.equal(await p.parks(minute), false);
	assert.equal(await p.parks(10), true); assert.deepEqual(p.a.sent.filter(m => m.customType === WRAP_MESSAGE), []);
});

/** A line a parked main and others share: `other` joins beside it, and a look of the server. */
function shared(w: Awaited<ReturnType<typeof rig>>, line: ReturnType<typeof lineOf>) {
	const now = () => w.clock.now, est = { low: 60000, high: 120000 }, cap = 180000, by = (session: string) => ({ session, pid: process.pid, owns: (s: string) => s === session });
	const watch = startLines({ stateDir: w.dir, env: {}, now, log() {}, run: world.herdr.runFor('wA:p1'), sessions: async () => [{ id: 'other', pid: process.pid, name: 'Next' }, { id: 'third', pid: process.pid, name: 'Third' }], towers: () => undefined, tell: async () => false });
	return {
		now, watch, wake: () => loadRecord(w.role)?.park?.wake,
		join: (session: string, more: object = {}) => line.change(t => enterLine(t, line.name, { what: session, key: session, session, est, cap, tier: 'normal', head: '', ...more }, by(session), now()))!.done.id,
		start: (session: string) => line.change(t => startTurn(t, line.name, by(session), undefined, now())),
		end: (session: string, how: 'done' | 'yielded' = 'done') => line.change(t => endTurn(t, line.name, by(session), undefined, how, now())),
		command: (key: string) => line.enter({ what: key, key, session: 'other', est, cap, tier: 'normal', head: '' })!,
		park: async () => { await w.ask(); await w.a.fire('agent_settled'); await until(() => w.a.stopped, 'park'); await w.a.stop('quit'); w.clock.now += 1000; },
	};
}
const first = (line: ReturnType<typeof lineOf>) => line.look().holders[0]?.entry?.session;

test('R2-F001: a parked main at the front of a busy line is woken once it was passed, and not before', async () => {
	const w = await rig(), line = lineOf(w.dir, 'box2', {}, () => w.clock.now), l = shared(w, line);
	l.join('other'); l.start('other'); w.clock.now += 1000;
	queuedPlace(w, 'join'); await l.park();
	w.clock.now += hour; l.join('third');
	await l.watch.tick(); assert.equal(l.wake(), undefined, 'the turn did not move');
	l.end('other'); assert.equal(first(line), 'third');
	await l.watch.tick(); assert.match(l.wake() ?? '', /box2 comes up/);
});
test('R2-F001: a main whose turn comes next neither parks nor hears that it is idle', async () => {
	const w = await rig(), line = lineOf(w.dir, 'box2', {}, () => w.clock.now), l = shared(w, line);
	l.join('other'); l.start('other'); w.clock.now += 1000; const behind = l.join('third'); w.clock.now += 1000;
	l.join(id); w.clock.now += 1000;
	assert.equal(parkQueue(w.dir, id, w.file, l.now()).busy, false, 'the second waits like any other');
	line.change(t => drop(t, line.name, behind, 'finished', l.now()));
	assert.equal(parkQueue(w.dir, id, w.file, l.now()).busy, true);
	assert.equal(parkQueue(w.dir, id, w.file, l.now(), true).places.length, 1, 'a hand close keeps the place');
	await assert.rejects(w.ask(), /next in line/);
	assert.equal(await w.parks(10), false); assert.equal((await w.look()).length, 0);
});
test('R2-F003: a parked booking is woken before its time and keeps the line for five minutes', async () => {
	const w = await rig(), line = lineOf(w.dir, 'box2', {}, () => w.clock.now), l = shared(w, line), at = w.now + 2 * hour;
	l.join(id, { booked: at, after: { at } }); await l.park();
	w.clock.now = at - 15 * 60_000; await l.watch.tick(); assert.equal(l.wake(), undefined);
	w.clock.now = at - 9 * 60_000; await l.watch.tick(); assert.match(l.wake() ?? '', /box2/);
	w.clock.now = at + 60_000; assert.equal(l.command('early').try().turn, undefined);
	w.clock.now = at + 6 * 60_000; const { turn } = l.command('late').try(); assert.ok(turn); turn.end('done');
});
test('R2-F004: a yielded turn goes past a parked front to the next that can take it', async () => {
	const w = await rig(), line = lineOf(w.dir, 'box2', {}, () => w.clock.now), l = shared(w, line);
	l.join('other'); l.start('other'); w.clock.now += 1000;
	queuedPlace(w, 'join'); await l.park();
	w.clock.now += hour; l.join('third');
	l.end('other', 'yielded'); assert.equal(first(line), 'third');
});
test('R2-F008: a waiter behind a parked front reads the same place where it waits as on the list', async () => {
	const w = await rig(), line = lineOf(w.dir, 'box2', {}, () => w.clock.now), l = shared(w, line);
	l.join('other'); l.start('other'); w.clock.now += 1000;
	queuedPlace(w, 'join'); await l.park();
	w.clock.now += hour; const waits = l.command('build'), at = waits.try();
	assert.deepEqual([at.place, at.waiting], [2, 2]);
	assert.match(placeText(line.look(), waits.entry.id, l.now()), /^2nd in line/);
	waits.leave();
});
test('R2-F002: proper waits with an open card: one reminder names the card', async () => {
	const w = await rig('timer', 4, true);
	assert.equal(await w.parks(10), false);
	const [notice, more] = await w.look();
	assert.match(String(notice?.content), /waiting for the boss on W\d+/); assert.equal(more, undefined);
});
test('R2-F005: one unclear wait is told once however often a loop starts a turn; a new one or his words tell again', async () => {
	const w = await rig('Luna replies', 0), count = () => w.a.sent.filter(m => m.customType === WRAP_MESSAGE).length;
	const turn = async () => { await w.a.fire('agent_start'); await w.a.fire('agent_settled'); w.clock.now += IDLE_MS; await w.tick(); };
	await w.look(); await w.a.fire('agent_start'); await w.a.fire('agent_settled'); assert.equal(count(), 1);
	for (let i = 0; i < 5; i++) await turn();
	assert.equal(count(), 1);
	w.ledger.commit([{ id: 1, subject: 'Build window', status: 'pending', metadata: { waitsOn: 'Luna replies' } }, { id: 2, subject: 'Cut', status: 'pending', metadata: { waitsOn: 'somebody' } }]);
	await turn(); assert.equal(count(), 2); await w.a.fire('agent_start'); await w.a.fire('agent_settled');
	await w.a.fire('input', { source: 'interactive', text: 'go on' }); w.a.transcript.push(said({ role: 'user', content: 'go on' }), answer('I will.')); await turn(); assert.equal(count(), 3);
});

/** This main's place comes next, behind the turn of `other`. */
async function nextInLine(todos: 'none' | 'done' | 'its own') {
	const w = await rig(), line = lineOf(w.dir, 'box2', {}, () => w.clock.now), l = shared(w, line);
	l.join('other'); l.start('other'); w.clock.now += 1000; l.join(id, { todo: 't_abcdefghij' }); w.clock.now += 1000;
	w.ledger.commit(todos === 'none' ? [] : [{ id: 1, uid: 't_abcdefghij', subject: 'Build', status: todos === 'done' ? 'completed' : 'pending' }]);
	assert.equal(parkQueue(w.dir, id, w.file, l.now()).busy, true);
	return { ...w, line };
}
for (const todos of ['none', 'done', 'its own'] as const) test(`IP3-F001: a wrap of a main that comes next is refused and its place stays (todos: ${todos})`, async () => {
	const w = await nextInLine(todos);
	for (const input of [{ summary: 'Waits for box2.' }, { park: {} }]) await assert.rejects(w.a.tool('boss_wrap', input), /next in line/, JSON.stringify(input));
	assert.equal(w.a.stopped, false); assert.equal(loadRecord(w.role)?.ended, undefined);
	assert.equal(w.line.look().waiters.some(x => x.entry.session === id), true);
});
test('IP3-F001: a main that comes next and is quit by hand is put away, not ended', async () => {
	const w = await nextInLine('its own'); await w.a.stop('quit');
	assert.equal(loadRecord(w.role)?.ended?.waits, true);
});
test('IP3-F002, F003: an unclear wait is told again for its own words, not for what another main does', async () => {
	const w = await rig('Luna replies', 0), count = () => w.a.sent.filter(m => m.customType === WRAP_MESSAGE).length;
	const turn = async (waitsOn: string, more: object = {}) => { w.ledger.commit([{ id: 1, subject: 'Build window', status: 'pending', metadata: { waitsOn, ...more } }]); await w.a.fire('agent_start'); await w.a.fire('agent_settled'); w.clock.now += IDLE_MS; await w.tick(); return count(); };
	assert.equal(await turn('Luna replies'), 1); assert.equal(await turn('Luna replies'), 1);
	assert.equal(await turn('the customer signs the contract'), 2); assert.equal(await turn('the customer signs the contract'), 2);
	assert.equal(await turn('timer', { until: new Date(w.clock.now + IDLE_MS + 50 * 60_000).toISOString() }), 2, 'within the hour it neither parks nor needs a word');
	assert.equal(await turn('the customer signs the contract'), 3, 'it was a proper wait in between');
});
test('IP3-F004: what was told is not checked in full again at each look', async () => {
	const w = await rig(), line = lineOf(w.dir, 'box2', {}, () => w.clock.now), l = shared(w, line); let asked = 0;
	l.join('other'); l.start('other'); w.clock.now += 1000; l.join('third'); w.clock.now += 1000; l.join(id); w.ledger.commit([]);
	const count = () => w.a.sent.filter(m => m.customType === WRAP_MESSAGE).length;
	await w.look(); assert.equal(count(), 1);
	for (let i = 0; i < 2; i++) { await w.a.fire('agent_start'); await w.a.fire('agent_settled'); } // the reminder's own turn, then one a loop starts
	w.links.beforeReply = () => void asked++; w.clock.now += IDLE_MS; await w.tick();
	assert.deepEqual([count(), asked], [1, 1], 'looked at in full once, and not told again'); asked = 0;
	for (let i = 0; i < 5; i++) { w.clock.now += 60_000; await w.tick(); }
	assert.equal(asked, 0);
	w.clock.now += 10 * 60_000; await w.tick(); assert.equal(asked, 1, 'and once more after ten minutes');
	w.ledger.commit([{ id: 1, subject: 'Build window', status: 'pending', metadata: { waitsOn: 'somebody else' } }]); w.clock.now += 60_000; await w.tick();
	assert.equal(count(), 2, 'a change counts at once');
});
