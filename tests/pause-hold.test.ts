import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { test } from 'node:test';
import { awayOf, holdAway, keepHeld, lookAway, PauseRefusal, wakeAway } from '../src/away.ts';
import { runPause } from '../src/bosspause.ts';
import { capDir } from '../src/capacity.ts';
import { createQueue, createQueueWatch, queueDir } from '../src/capqueue.ts';
import { opener } from '../src/opener.ts';
import { awaySection, awayText, foldLine } from '../src/parkboard.ts';
import { keepAnswer, waitingForBoss } from '../src/parkboss.ts';
import { deliverPark } from '../src/parkdelivery.ts';
import { parkedMail } from '../src/parkmail.ts';
import { noteMissed, readLedger, takeLock } from '../src/revive.ts';
import { reviveMain } from '../src/reviver.ts';
import { changePark, loadRecord, unpark, wakeParked } from '../src/roles.ts';
import { redRoom } from '../src/server/parkwatch.ts';
import { directRoute } from '../src/server/towerdirect.ts';
import { topicsDir, writeTopic } from '../src/topic.ts';
import { BOSS, conditionOf, DAY, HOUR, mayWake } from '../src/waitparking.ts';
import { id, link, pauseRig, type PauseRig } from './pause-rig.ts';
import { pauseSamples } from './pause-samples.ts';

// 掛起 over work that is already put away (docs/specs/2027-01-01-one-pause.md, slice 1): only his press or his time opens it, and what would have opened it is told then.

const pause = (w: PauseRig, o: { until?: number; why?: string } = {}) => holdAway(w.dir, id, o, w.clock.now).hold;
const resume = (w: PauseRig, words?: string) => wakeAway(w.dir, id, { by: BOSS, words }, w.clock.now)!;
const shut = (why: string) => (error: unknown) => error instanceof PauseRefusal && error.why === why;

const wakes: [string, string, (w: PauseRig) => void | Promise<void>][] = [
	['a link that lands', `${link} landed`, w => w.land()],
	['a message', 'message', w => noteMissed(w.dir, w.file, w.clock.now, 'tower', 'Build is red')],
	['a message whose sender asks for the wake', 'message', w => { noteMissed(w.dir, w.file, w.clock.now, 'tower', 'Build is red'); wakeParked(w.dir, id, 'A message arrived through the sb server.'); }],
	['an answer to its card', 'answer', w => { w.data.answered = 'W7 answered: blue'; }],
	['its own latest time', 'time', w => { w.clock.now = w.at + 11 * DAY; }],
	['a car notice', 'Your car abcdef landed. A notice is waiting.', w => { wakeParked(w.dir, id, 'Your car abcdef landed. A notice is waiting.'); }],
];
for (const [name, what, happens] of wakes) test(`${name} opens nothing under his pause and is told at 繼續`, async () => {
	const w = pauseRig({ links: [link] }); pause(w); await w.look();
	await happens(w); await w.look(); await w.look();
	assert.deepEqual([w.calls.length, w.met(), w.read()?.wake, w.read()?.failed], [0, [what], undefined, undefined]);
	resume(w, 'Go on with the tests'); await w.look(); await w.look();
	assert.equal(w.calls.length, 1); assert.equal(w.told.length, 1); assert.equal(w.read(), undefined);
	const text = w.told[0]!;
	assert.match(text, /^sb: you parked this conversation at .*The boss opened it by hand\./); assert.match(text, /The boss had paused it since /); assert.match(text, /Go on with the tests/);
	assert.match(text, what === 'message' ? /a message, kept below[^]*Build is red/ : what === 'time' ? /its own latest time/ : what === 'answer' ? /an answer to its card/ : new RegExp(what.replace('.', '\\.')));
	assert.ok(readLedger(w.dir, w.file).parkedDelivery?.ends?.includes(what), 'nobody says it again');
});
test('the one rule for writers: no wake, no removal and no replacement gets past his pause, and his press does', () => {
	const w = pauseRig(); pause(w); const at = w.asleep().ended.at, write = (change: Parameters<typeof changePark>[3]) => changePark(w.dir, w.file, at, change);
	assert.equal(wakeParked(w.dir, id, 'Start')?.wake, undefined); assert.deepEqual([w.read()?.wake, w.met()], [undefined, ['Start']]);
	write(p => ({ ...p, wake: 'x', ends: [`${link} landed`, 'time'] })); assert.deepEqual(w.met(), ['Start', `${link} landed`, 'time']);
	write(() => undefined); assert.ok(w.read()); assert.equal(changePark(w.dir, w.file, w.at, () => undefined), undefined); assert.ok(w.read()?.byBoss, 'whoever read it before the press finds another one');
	for (let n = 0; n < 30; n++) wakeParked(w.dir, id, `Reason ${n}`); assert.equal(w.met().length, 20);
	resume(w); write(() => undefined); assert.ok(w.read(), 'not before a look has found that no pi runs it');
	write(p => ({ ...p, away: w.at })); write(() => undefined); assert.equal(w.read(), undefined);
});
test('a turn in the launch queue is noted and its grant stays', async () => {
	const w = pauseRig(), dir = queueDir(capDir(join(w.dir, 'board'))); pause(w); await w.look();
	const { ticket } = createQueue(dir, () => w.clock.now).add({ session: id, name: 'tests', tier: 'normal', points: 1 });
	const tick = () => createQueueWatch(dir, w.dir).tick({ now: w.clock.now, level: 'green', live: new Set(), caps: [], log() {} });
	assert.deepEqual(tick().notices, []); w.clock.now += DAY; tick(); await w.look();
	assert.equal(w.calls.length, 0); assert.match(w.met().join(), /queued launch «tests» is next/); assert.equal(w.met().length, 1);
	assert.ok(createQueue(dir, () => w.clock.now).all().some(t => t.id === ticket.id));
});
test('no check command runs while he has it paused', async () => {
	const w = pauseRig(), ran: string[] = []; changePark(w.dir, w.file, w.at, p => ({ ...p, check: { command: 'x', cwd: w.dir, minutes: 5 }, next: w.at }));
	w.d.parking!.run = async c => { ran.push(c.command); return { code: 0, output: '' }; };
	pause(w); await w.look(); await w.look(8 * DAY); assert.deepEqual([ran, w.calls], [[], []]);
});
test('his time opens it once, by itself, and a picked time never asks him', async () => {
	const w = pauseRig(), until = w.at + 9 * DAY; pause(w, { until, why: 'after the demo' });
	assert.deepEqual(conditionOf(w.read()!), { until }); await w.look(8 * DAY);
	assert.equal(awayOf(w.dir, w.clock.now).needs.length, 0); assert.equal(w.calls.length, 0);
	w.clock.now = until; await w.look(0); await w.look();
	assert.equal(w.calls.length, 1); assert.match(w.told.join(), /The time the boss had set for it has come\.[^]*after the demo/); assert.equal(w.read(), undefined);
});
test('only he continues it: a tower and the head are refused, in words, and nothing of theirs is kept', async () => {
	const w = pauseRig(); pause(w); await w.look();
	for (const by of ['tower Alpha', 'the head tower']) assert.throws(() => wakeAway(w.dir, id, { by, words: 'work' }, w.clock.now), /the boss paused it; only he continues it/);
	await w.look(); assert.deepEqual([w.calls.length, w.met(), readLedger(w.dir, w.file).missed], [0, [], []]);
});
test('he is asked once, after 7 days, not with a picked time and not after 先放著; after 31 days it still holds', async () => {
	const w = pauseRig(); pause(w); await w.look();
	const at = (ms: number) => { w.clock.now = w.at + ms; const a = awayOf(w.dir, w.clock.now); return [a.needs.map(r => r.state), a.rows.map(r => r.state)]; };
	assert.deepEqual(at(7 * DAY), [[], ['waits']], 'it was pressed a moment later'); assert.deepEqual(at(7 * DAY + 1), [['long'], []]);
	keepHeld(w.dir, id, w.clock.now); assert.deepEqual(at(7 * DAY + 2), [[], ['waits']]);
	await w.look(24 * DAY); await w.look(); assert.deepEqual(at(32 * DAY), [[], ['waits']]); assert.equal(w.calls.length, 0); assert.equal(awayOf(w.dir, w.clock.now).rows[0]!.overdue, undefined);
	resume(w); await w.look(); assert.equal(w.calls.length, 1);
	const own = pauseRig(); assert.throws(() => keepHeld(own.dir, id, own.at), shut('open'), 'what he did not pause has nothing to keep');
});

/** `validPark` of 0.210.2, whose server and tabs still read these records. */
function oldValidPark(p: any, at: number) {
	const object = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x), strings = (a: unknown) => Array.isArray(a) && a.every(x => typeof x === 'string');
	if (!object(p) || typeof p.session !== 'string' || !p.session || typeof p.name !== 'string' || typeof p.why !== 'string' || typeof p.until !== 'number' || p.until <= at || p.until > at + 30 * DAY) return false;
	if (p.places !== undefined && !Array.isArray(p.places) || p.boss !== undefined && (!object(p.boss) || typeof p.boss.need !== 'string' || typeof p.boss.next !== 'number')) return false;
	if (p.cwd !== undefined && (typeof p.cwd !== 'string' || !isAbsolute(p.cwd)) || ![p.links, p.tickets].every(strings)) return false;
	return (p.wake === undefined || typeof p.wake === 'string') && (p.output === undefined || typeof p.output === 'string');
}
test('a tab of 0.210.2 takes the record, and a wake it writes is only noted', async () => {
	for (const until of [undefined, 3 * DAY, 30 * DAY]) {
		const w = pauseRig(); pause(w, until === undefined ? {} : { until: w.at + until });
		const r = JSON.parse(JSON.stringify(loadRecord(w.path))); assert.ok(oldValidPark(r.park, r.ended.at));
		writeFileSync(w.path, JSON.stringify({ ...r, park: { ...r.park, wake: 'A local intercom message is waiting in the broker mailbox.', wakeAt: w.at } }));
		await w.look(); assert.deepEqual([w.calls.length, w.met(), w.read()?.wake], [0, ['message'], undefined]);
	}
});

test('a press while Herdr still lists the old pane holds', async () => {
	const w = pauseRig(); w.data.live = { pane: 'p' }; pause(w); await w.look();
	assert.deepEqual([w.told.length, w.read()?.away, w.read()?.pressed], [0, undefined, undefined]); assert.equal(awayOf(w.dir, w.clock.now).rows[0]?.hold?.stopping, true);
	w.data.live = undefined; await w.look(); assert.ok(w.read()?.away); assert.equal(awayOf(w.dir, w.clock.now).rows[0]?.hold?.stopping, undefined); assert.equal(w.calls.length, 0);
});
test('繼續 before the old pane has gone opens it at the look that finds it gone', async () => {
	const w = pauseRig(); w.data.live = { pane: 'p' }; pause(w); resume(w); await w.look(); assert.equal(w.calls.length, 0);
	w.data.live = undefined; await w.look(); assert.equal(w.calls.length, 1); assert.equal(w.read(), undefined);
});
test('a pi that was closing and stays open after all counts as 繼續', async () => {
	const w = pauseRig(); pause(w); unpark(w.dir, w.file, w.at); w.data.live = { pane: 'p' }; await w.look();
	assert.equal(w.told.length, 1); assert.equal(w.read(), undefined);
});
test('a press between the first look of a reopening and its lock opens nothing; one while the lock is taken is refused', async () => {
	const w = pauseRig({ wake: 'due' }); let looks = 0;
	const run = async (args: string[]) => {
		if (args[0] === 'workspace') return JSON.stringify({ result: { workspaces: [{ workspace_id: 'wA', label: 'Demo' }] } });
		assert.equal(args.slice(0, 2).join(' '), 'pane list', 'nothing is opened');
		if (++looks === 1) setImmediate(() => pause(w)); // after the first reading, before the lock
		await new Promise(done => setImmediate(() => setImmediate(done)));
		return JSON.stringify({ result: { panes: [] } });
	};
	await assert.rejects(reviveMain({ stateDir: w.dir, workspaceId: 'wA', cwd: w.dir, sessionsRoot: join(w.dir, 'sessions'), run, sleep: async () => {}, sessions: async () => [], tower: () => ({ id: 'tower', name: 'Tower' }), send: w.send } as never, { session: id, reason: 'due', parkAt: w.at }));
	assert.ok(w.read()?.byBoss); assert.deepEqual(w.told, []);
	const busy = pauseRig(), release = takeLock(busy.dir, busy.file, busy.at);
	assert.throws(() => pause(busy), shut('busy')); release(); assert.equal(pause(busy).stopping, true);
});
test('a pause written between the welcome and the removal keeps the record; one written before the welcome stops it', async () => {
	const w = pauseRig({ wake: 'due' });
	await deliverPark(w.dir, w.row(), async (to, text) => { w.clock.now++; pause(w); return w.send(to, text); }, () => w.clock.now);
	assert.equal(w.told.length, 1); assert.ok(w.read()?.byBoss);
	const row = w.row(); await deliverPark(w.dir, row, w.send, () => w.clock.now); assert.equal(w.told.length, 1, 'held: nothing is sent and nothing removed'); assert.ok(w.read()?.byBoss);
});
test('pressed and then opened by hand before the next look: one welcome, with the kept mail', async () => {
	for (const before of ['繼續', 'the pi alone']) {
		const w = pauseRig(); pause(w); await w.look(); noteMissed(w.dir, w.file, w.clock.now, 'tower', 'Build is red');
		if (before === '繼續') resume(w);
		w.data.live = { pane: 'p9' }; await w.look(); await w.look();
		assert.equal(w.calls.length, 0); assert.equal(w.told.length, 1, before); assert.match(w.told[0]!, /Build is red/); assert.equal(w.read(), undefined);
	}
});
test('a message after a 繼續 that failed leaves the reason in sight, and his next press tries again', async () => {
	const w = pauseRig(); pause(w); await w.look(); w.data.fail = true; resume(w); await w.look(); await w.look();
	assert.match(w.read()?.failed ?? '', /launcher down/); assert.deepEqual(awayOf(w.dir, w.clock.now).needs.map(r => r.state), ['failed']);
	noteMissed(w.dir, w.file, w.clock.now, 'tower', 'Build is red'); wakeParked(w.dir, id, 'A message arrived.'); keepAnswer(w.dir, w.asleep(), 'outside', 'Blue', w.clock.now);
	await w.look(); await w.look(20 * DAY);
	assert.match(w.read()?.failed ?? '', /launcher down/); assert.equal(w.calls.length, 2); assert.ok(w.met().includes('message'));
	w.data.fail = false; resume(w); await w.look(); assert.equal(w.calls.length, 3); assert.equal(w.read(), undefined);
});
test('a second press only sets another time: a new pause over the same waits, with what was met', async () => {
	const w = pauseRig({ links: [link] }), first = pause(w); await w.look(); w.land(); await w.look();
	const second = pause(w, { until: w.clock.now + DAY }); assert.ok(second.at > first.at); assert.equal(second.due, first.due); assert.deepEqual(second.met?.map(m => m.what), [`${link} landed`]);
	assert.equal(w.read()?.byBoss?.since, w.at); assert.equal(second.kept, undefined);
	const due = pauseRig(); wakeParked(due.dir, id, 'A message arrived.'); assert.deepEqual(pause(due).met?.map(m => m.what), ['message'], 'a wake that was due is noted');
	await due.look(); assert.equal(due.calls.length, 0);
});
test('what can be paused: put-away work, until a time ahead of now and within 30 days', () => {
	const w = pauseRig();
	assert.throws(() => holdAway(w.dir, 'nobody', {}, w.at), shut('gone')); assert.throws(() => pause(w, { until: w.at }), /ahead of now/); assert.throws(() => pause(w, { until: w.at + 31 * DAY }), /30 days/);
	assert.throws(() => holdAway(w.dir, 'Alpha', { open: q => q === 'Alpha' }, w.at), shut('running'));
	changePark(w.dir, w.file, w.at, p => ({ ...p, joined: true })); assert.throws(() => holdAway(w.dir, id, { open: () => true }, w.at), shut('running'), 'open again, its welcome still to come');
	assert.equal(w.read()?.byBoss, undefined);
});

test('his questions, its turn on a red device and the reading of mayWake', async () => {
	const w = pauseRig({ boss: { need: 'the file', next: 0, card: 'W7' } }); assert.equal(waitingForBoss(w.dir).length, 1);
	pause(w); assert.equal(waitingForBoss(w.dir).length, 0); w.clock.now += 20 * DAY; assert.equal(redRoom(w.d).next, undefined);
	assert.equal(mayWake(w.read()!, w.clock.now), 'held'); await w.look(); resume(w); assert.equal(mayWake(w.read()!, w.clock.now), 'his'); assert.equal(redRoom(w.d).next, undefined);
	assert.equal(mayWake(pauseRig().read()!, 0), 'waits');
});
test('a sender and a tower read that he paused it; the text is kept, and no second main is opened', async () => {
	const w = pauseRig(); pause(w); await w.look();
	writeTopic(topicsDir(w.dir), { v: 1, name: 'Build', scope: 'CI', repos: ['demo/api'], session: id, at: w.at, by: 'tower' });
	const open = opener({ stateDir: w.dir, workspaceId: 'wA', cwd: w.dir, sessions: async () => [{ id: 'sender' }], tower: () => ({ id: 'tower', name: 'Tower' }), sleep: async () => {}, send: async () => ({ status: 'sent' }),
		run: async args => { assert.equal(args.join(' '), 'workspace list'); return JSON.stringify({ result: { workspaces: [{ workspace_id: 'wA', label: 'Demo' }] } }); } });
	await assert.rejects(open({ request: 'Continue after CI', topic: { name: 'Build' }, sender: 'sender' }), /the boss paused Build .*open no second main/);
	const notes: string[] = [];
	await directRoute({ stateDir: w.dir, read: async () => ({ sessions: [], ps: [] }), handOff: async () => assert.fail('no hand-off'), book: () => assert.fail('nothing delivered') },
		{ ws: 'wA', from: { id: 'sender' }, message: { id: 'req-1', text: 'Run checks.' }, reply: async () => {}, queue: note => notes.push(note), seen: () => assert.fail('still pending'), log() {} }, 'demo/api');
	assert.match(notes.join(), /the boss paused the owner/);
	const kit = { s: {}, cfg: { now: () => w.clock.now }, guiDir: w.dir, me: () => 'sender' } as never;
	for (const [n, details] of [{ delivery: 'queued', delivered: true }, { delivered: false, reason: 'Session not found' }].entries()) {
		const got = await parkedMail(kit, { content: [], details, input: { to: id, action: 'send', message: `Look ${n}`, ...(n === 0 && { noWake: true }) } } as never, () => false);
		assert.match(JSON.stringify(got), /sb kept this message\. The boss paused it: it reads this when he continues\./); assert.ok(readLedger(w.dir, w.file).missed.some(m => m.text === `Look ${n}`));
	}
	assert.equal(keepAnswer(w.dir, w.asleep(), 'outside', 'Blue', w.clock.now), 'held');
	await w.look(); assert.equal(w.calls.length, 0); assert.ok(w.met().includes('message'));
});

test('the rows have the fields of the samples that the page is drawn from', async () => {
	const now = Date.now(), s = pauseSamples(now), shape = (r: object) => Object.keys(JSON.parse(JSON.stringify(r))).sort();
	const row = async (more: Parameters<typeof pauseRig>[0], act: (w: PauseRig) => unknown) => { const w = pauseRig(more); await act(w); const a = awayOf(w.dir, w.clock.now); return [...a.needs, ...a.rows][0]!; };
	const held = async (w: PauseRig) => { pause(w); await w.look(); };
	assert.deepEqual(shape(await row({}, held)), shape(s.his)); assert.deepEqual(shape(await row({}, w => pause(w))), shape(s.stopping));
	const timed = await row({}, async w => { pause(w, { until: w.at + 2 * HOUR, why: 'later' }); await w.look(); }); assert.deepEqual([shape(timed), shape(timed.hold!)], [shape(s.timed), shape(s.timed.hold!)]);
	const linked = await row({ links: [link] }, () => {}); assert.deepEqual([shape(linked), linked.condition?.by, linked.condition?.on], [shape(s.link), 'work', [link]]);
	const clock = await row({ auto: undefined }, () => {}); assert.deepEqual([shape(clock), clock.condition?.by, clock.by], [shape(s.clock), 'time', 'main']);
	assert.deepEqual(shape(await row({}, async w => { await held(w); w.data.fail = true; resume(w); await w.look(); await w.look(); })), shape(s.failed));
	const waking = await row({}, async w => { await held(w); resume(w); }); assert.deepEqual([shape(waking), waking.status], [shape(s.waking), 'wake']);
	const asks = await row({ auto: undefined, boss: { need: 'Which blue?', next: 0, card: 'W7' } }, () => {}); assert.deepEqual([shape(asks), asks.condition?.by], [shape(s.answer), 'answer']);
	const room = await row({ auto: undefined, byHim: true, until: Date.now() + 2 * HOUR }, async w => { w.d.parking!.red = () => true; await w.look(2 * HOUR + 120_000); }); assert.deepEqual([shape(room), room.status, room.by], [shape(s.room), 'red', 'tab']);
});
test('the terminal: two groups, /boss pause and /boss resume, and what a look says', async () => {
	const w = pauseRig({ links: [link] }), lines = () => awayText(w.dir, w.clock.now, new Set()).split('\n');
	assert.equal(lines()[1], 'With a condition (1)');
	const say = (text: string, lang: 'en' | 'zh-TW' = 'en') => runPause(text, { dir: w.dir, lang, now: w.clock.now, me: 'self', open: async () => [{ id: 'self', name: 'Alpha' }], sweep() {} });
	assert.equal(await say('park'), undefined); assert.match((await say('pause'))!, /running main cannot be paused yet/); assert.match((await say('pause Alpha', 'zh-TW'))!, /還不能掛起/); assert.match((await say('pause Build until yesterday'))!, /ISO time/); assert.match((await say('pause nobody'))!, /Nothing paused/);
	assert.match((await say('pause Build -- not before the demo'))!, /Build is paused\. It comes back when you continue it/); await w.look(); noteMissed(w.dir, w.file, w.clock.now, 'tower', 'Build is red'); await w.look(2 * DAY);
	assert.deepEqual(lines().slice(0, 3), ['Paused: 1 · 1 until the boss continues', 'Waiting for you to continue (1)', `  Build · ${w.dir.split('/').at(-1)} · not before the demo · paused 2 days`]);
	const look = lookAway(w.dir, 'Build', w.clock.now)!; assert.deepEqual([look.mail, look.waitsFor, look.by, look.hold?.met?.map(m => m.what)], [1, [{ link }], 'boss', ['message']]);
	const read = JSON.stringify(awaySection(w.dir, w.clock.now, new Set(), { name: 'build' })); assert.match(read, /only when the boss continues it; paused for 2 days/); assert.doesNotMatch(read, /overdue/);
	assert.match((await say(`pause Build until ${new Date(w.clock.now + DAY).toISOString()}`, 'zh-TW'))!, /已把「Build」掛起。.*會自己繼續/); assert.equal(lines()[1], 'With a condition (1)'); assert.doesNotMatch(foldLine(awayOf(w.dir, w.clock.now), w.clock.now)!, /until the boss/);
	assert.match((await say('resume Build -- start with the tests'))!, /Continuing Build/); await w.look(); assert.equal(w.calls.length, 1); assert.match(w.told[0]!, /start with the tests/);
});
