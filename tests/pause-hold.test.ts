import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';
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
import { createDeadWatch } from '../src/server/deadwatch.ts';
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
	keepHeld(w.dir, id, w.clock.now); keepHeld(w.dir, id, w.clock.now); assert.deepEqual(at(7 * DAY + 2), [[], ['waits']]);
	await w.look(24 * DAY); await w.look(); assert.deepEqual(at(32 * DAY), [[], ['waits']]); assert.equal(w.calls.length, 0); assert.equal(awayOf(w.dir, w.clock.now).rows[0]!.overdue, undefined);
	resume(w); await w.look(); assert.equal(w.calls.length, 1);
	const early = pauseRig(); pause(early); await early.look(); assert.throws(() => keepHeld(early.dir, id, early.at + 6 * DAY), /not asked about it yet/); early.clock.now = early.at + 8 * DAY; assert.equal(early.read()?.byBoss?.kept, undefined);
	assert.deepEqual(awayOf(early.dir, early.clock.now).needs.map(r => r.state), ['long'], 'an answer before the question is none');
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
/** What a tab of 0.210.2 writes: its own fields over the record, past every rule of today. */
const oldWrite = (w: PauseRig, more: object) => { const r = JSON.parse(JSON.stringify(loadRecord(w.path))); writeFileSync(w.path, JSON.stringify({ ...r, park: { ...r.park, ...more } })); return r; };
const IN_BROKER = 'A local intercom message is waiting in the broker mailbox.';
test('a tab of 0.210.2 takes the record, and a wake it writes is only noted; the welcome does not promise a text that only intercom had', async () => {
	for (const until of [undefined, 3 * DAY, 30 * DAY]) {
		const w = pauseRig(); pause(w, until === undefined ? {} : { until: w.at + until });
		const r = oldWrite(w, { wake: IN_BROKER, wakeAt: w.at }); assert.ok(oldValidPark(r.park, r.ended.at));
		await w.look(); assert.deepEqual([w.calls.length, w.met(), w.read()?.wake], [0, ['message'], undefined]);
		await w.look(2 * DAY); resume(w); await w.look(); assert.equal(w.told.length, 1);
		assert.match(w.told[0]!, /a message that only intercom had, which forgets it after a day[^]*ask those who write to you/); assert.doesNotMatch(w.told[0]!, /kept below/);
	}
});
test('a text that sb keeps does not hide that another one was with intercom alone', async () => {
	for (const order of ['pause first', 'message first']) {
		const w = pauseRig(); if (order === 'pause first') { pause(w); await w.look(); }
		oldWrite(w, { wake: IN_BROKER, wakeAt: w.at }); if (order === 'message first') pause(w);
		await w.look(); noteMissed(w.dir, w.file, w.clock.now, 'tower', 'Build is red'); await w.look(2 * DAY); resume(w); await w.look();
		assert.match(w.told[0]!, /a message, kept below; and one that only intercom had[^]*Build is red/, order);
	}
});
const mailKit = (w: PauseRig, live?: { id: string; name: string }[]) => ({ s: live ? { c: { listSessions: async () => live } } : {}, cfg: { now: () => w.clock.now }, guiDir: w.dir, me: () => 'sender' }) as never;
/** pi-intercom's tool result for a message to the main, as sb reads it. */
const mail = async (w: PauseRig, details: object, input: object) => JSON.stringify(await parkedMail(mailKit(w), { content: [], details, input: { to: id, action: 'send', ...input } } as never, () => false) ?? null);
const queued = (w: PauseRig, message: string, messageId = 'm-1', more: object = {}) => mail(w, { delivered: true, delivery: 'queued', messageId }, { message, ...more });
/** What pi-intercom leaves in the conversation once the broker has brought a message. */
const brings = (w: PauseRig, messageId: string, text: string) => appendFileSync(w.file, `${JSON.stringify({ type: 'custom_message', customType: 'intercom_message', details: { from: { id: 'sender' }, message: { id: messageId, content: { text } } } })}\n`);
test('a message the broker took just before the press is kept by sb: told after a day, with a mark within it, and once when it has come already', async () => {
	for (const [after, comes] of [[2 * DAY, false], [HOUR, false], [HOUR, true]] as const) {
		const w = pauseRig(); await queued(w, 'The release is at 5'); pause(w); await w.look(); assert.deepEqual([w.calls.length, w.met()], [0, ['message']]);
		await w.look(after); if (comes) brings(w, 'm-1', 'The release is at 5');
		resume(w); await w.look(); assert.equal(w.told.length, 1); assert.equal(w.read(), undefined); assert.deepEqual(readLedger(w.dir, w.file).missed, []);
		if (comes) assert.doesNotMatch(w.told[0]!, /The release is at 5|kept below/);
		else assert.match(w.told[0]!, after > DAY ? /a message, kept below[^]*\nMessage from sender: The release is at 5/ : /a message, kept below[^]*\nMessage from sender \(it may come through intercom as well[^)]*\): The release is at 5/);
	}
});
test('without his pause a message the broker holds is not told by sb, wakes nothing by itself and is no kept mail', async () => {
	const w = pauseRig(); await queued(w, 'For your information', 'm-1', { noWake: true });
	assert.equal(w.read()?.wake, undefined); await w.look(); assert.equal(w.calls.length, 0); assert.equal(lookAway(w.dir, id, w.clock.now)?.mail, undefined);
	await queued(w, 'The release is at 5', 'm-2'); assert.equal(w.read()?.wake, 'An intercom message is waiting in the broker mailbox.'); await w.look();
	assert.equal(w.calls.length, 1); assert.equal(w.told.length, 1); assert.doesNotMatch(w.told[0]!, /Message from|For your information|release is at 5/);
	assert.equal(w.read(), undefined); assert.deepEqual(readLedger(w.dir, w.file).missed, []);
});
test('whatever way a message to a paused main is refused, sb keeps it and says so', async () => {
	const w = pauseRig(); pause(w); await w.look();
	for (const [n, reason] of ['Target session is not currently connected; blocking asks are not queued', 'Session not found', 'Recipient went away'].entries()) {
		const got = await mail(w, { error: true, messageId: `a-${n}`, delivered: false, reason }, { action: 'ask', message: `Which port ${n}?` });
		assert.match(got, /is paused, and sb kept this message\. The boss paused it: it reads this when he continues\. Do not send it again, and expect no answer before that/, reason); assert.doesNotMatch(got, /boss_revive_main|until its wait ends/);
	}
	assert.match(await mail(w, { delivered: false, reason: 'Session not found' }, { action: 'handover' }), /only he continues it/);
	const named = await mail(w, { delivered: false, reason: 'Multiple sessions named "Build" are connected. Use the session ID instead.' }, { to: 'Build', message: 'For one of them' }); assert.match(named, /sb kept this message/, 'sb knows one of that name');
	assert.deepEqual(readLedger(w.dir, w.file).missed.map(m => m.text), ['Which port 0?', 'Which port 1?', 'Which port 2?', 'For one of them']);
	await w.look(); resume(w); await w.look(); assert.equal(w.calls.length, 1); assert.doesNotMatch(w.told[0]!, /as well/, 'the broker took none of them');
});
test('a refusal by name that a live session of that name gave is not kept for the paused one', async () => {
	const w = pauseRig(); pause(w); await w.look(); const live = [{ id: 'aaaaaaaa-1', name: 'Build' }];
	const ask = async (to: string, others: typeof live, remote = false) => JSON.stringify(await parkedMail(mailKit(w, others), { content: [], details: { error: true, messageId: 'x', delivered: false, outcomeKnown: true, reason: 'Mutual ask refused' }, input: { to, action: 'ask', message: 'Which port?' } } as never, () => remote) ?? null);
	assert.match(await ask('Build', live), /2 sessions sb knows go by Build/); assert.equal(await ask('Build', live, true), 'null', 'a teammate hears nothing of the others'); assert.deepEqual(readLedger(w.dir, w.file).missed, []);
	for (const [n, [to, others, remote]] of ([['Build', [], false], ['Build', [], true], [id, live, false]] as const).entries()) { assert.match(await ask(to, [...others], remote), /sb kept this message/); assert.equal(readLedger(w.dir, w.file).missed.length, n + 1); }
	assert.match(JSON.stringify(await parkedMail(mailKit(w, []), { content: [], details: { delivered: false, reason: 'Session not found' }, input: { to: 'Build', action: 'send', message: 'By name' } } as never, () => false)), /is paused, and sb kept this message/);
});
test('of a handover sb has no text: the sender reads that and how to send it, and the main that one was with intercom alone', async () => {
	const handover = { action: 'handover', message: 'Finish the release' };
	for (const when of ['under the pause', 'before it', 'before it, after a message', 'refused']) {
		const w = pauseRig(); if (when === 'under the pause' || when === 'refused') { pause(w); await w.look(); }
		if (when.endsWith('a message')) await queued(w, 'The release is at 5');
		const got = when === 'refused' ? await mail(w, { delivered: false, reason: 'Session not found' }, handover) : await queued(w, 'Finish the release', 'h-1', handover);
		if (when === 'under the pause' || when === 'refused') { assert.match(got, /sb has no text of it\. Write all of it into the message of a send to its full id/); assert.doesNotMatch(got, /sb kept/); } else pause(w);
		assert.ok(!readLedger(w.dir, w.file).missed.some(m => /Finish/.test(m.text))); await w.look(2 * DAY); resume(w); await w.look(); assert.equal(w.told.length, 1); assert.doesNotMatch(w.told[0]!, /Finish the release/);
		if (when === 'refused') assert.doesNotMatch(w.told[0]!, /only intercom/); else assert.match(w.told[0]!, when.endsWith('a message') ? /kept below; and one that only intercom had[^]*The release is at 5/ : /a message that only intercom had/, when);
	}
});
test('a message of an older tab is named also when a new tab wrote in the same minute before the press', async () => {
	for (const first of ['old', 'new', 'server']) {
		const w = pauseRig(); if (first === 'old') oldWrite(w, { wake: IN_BROKER, wakeAt: w.at }); if (first === 'server') { noteMissed(w.dir, w.file, w.clock.now, 'server', 'The release is at 5', undefined, false, { id: 'k-1' }); wakeParked(w.dir, id, 'A message arrived through the sb server.'); } else await queued(w, 'The release is at 5'); // over a wake that stands, an older tab writes nothing
		pause(w); await w.look(2 * DAY); resume(w); await w.look();
		assert.match(w.told[0]!, first === 'old' ? /kept below; and one that only intercom had[^]*The release is at 5/ : /kept below; if a tab with an older sb wrote just then too, only intercom had that one[^]*The release is at 5/, first);
	}
});
test('what the broker gave back is told without the mark, and not at all when the session had read it', async () => {
	for (const byBoss of [true, false]) for (const read of [true, false]) {
		const w = pauseRig(); if (byBoss) { pause(w); await w.look(); } noteMissed(w.dir, w.file, w.clock.now, 'server', 'Link state', undefined, false, { id: 'n-1', back: true });
		if (read) brings(w, 'n-1', 'Link state'); w.data.live = { pane: 'p9' }; await w.look();
		assert.equal(w.told.length, 1); if (read) assert.doesNotMatch(w.told[0]!, /Link state/); else assert.match(w.told[0]!, /\nMessage from server: Link state/);
	}
});
test('the kept text says how many attachments there were, and that intercom alone had them', async () => {
	for (const when of ['under the pause', 'before it', 'refused']) {
		const w = pauseRig(), attachments = [{ name: 'a.log', content: 'secret' }, { name: 'b.log', content: 'secret' }]; if (when !== 'before it') { pause(w); await w.look(); }
		if (when === 'refused') await mail(w, { delivered: false, reason: 'Session not found' }, { message: 'See the logs', attachments }); else await queued(w, 'See the logs', 'm-1', { attachments });
		if (when === 'before it') pause(w); await w.look(2 * DAY); resume(w); await w.look();
		assert.match(w.told[0]!, when === 'refused' ? /See the logs \(with 2 attachments, which did not arrive\)/ : /See the logs \(with 2 attachments, which went through intercom alone; it forgets them after a day\)/, when); assert.doesNotMatch(w.told[0]!, /secret/);
	}
});
test('cards that cannot be read hold up neither his press nor his time nor an opening by hand, and are named', async () => {
	for (const how of ['press', 'time', 'hand']) {
		const w = pauseRig(); pause(w, how === 'time' ? { until: w.at + HOUR } : {}); await w.look(); w.d.parking!.answered = () => { throw new Error('the cards cannot be read'); };
		await w.look(); assert.deepEqual([w.calls.length, w.read()?.unread], [0, ['its wait for an answer']]);
		if (how === 'press') resume(w); if (how === 'time') w.clock.now = w.at + HOUR; if (how === 'hand') w.data.live = { pane: 'p9' }; await w.look();
		assert.deepEqual([w.told.length, w.read()], [1, undefined], how); assert.match(w.told[0]!, /sb could not see whether these ended: its wait for an answer/);
	}
});
test('「Wake now」 in /boss wait of a tab of 0.210.2 is his press', async () => {
	for (const open of [false, true]) {
		const w = pauseRig({ links: [link] }); pause(w); await w.look(); oldWrite(w, { wake: 'The boss requested a wake in /boss wait.' });
		if (open) w.data.live = { pane: 'p9' };
		await w.look(); await w.look(); assert.deepEqual([w.calls.length, w.told.length, w.read()], [open ? 0 : 1, 1, undefined]); assert.match(w.told[0]!, /The boss opened it by hand\./); assert.doesNotMatch(w.told[0]!, /Meanwhile/);
	}
});

/** One look at `at`. A loop that never awaits would hold the whole process, so the clock itself ends it. */
async function bounded(w: PauseRig, at: number, more: object = {}) {
	let reads = 0; w.clock.now = at;
	const d = { ...w.d, now: () => { if (++reads > 500) throw new Error('the look does not end'); return at; }, ...more };
	await createDeadWatch(d as never).sweep(); assert.ok(reads <= 500, 'the look ends');
}
test('a pause with a time that he opens by hand around it: one welcome, and the look ends', { timeout: 20_000 }, async () => {
	for (const how of ['30 seconds before', 'before, the server recovering', 'days after', 'after 繼續']) {
		const w = pauseRig(), until = w.at + HOUR; pause(w, { until }); await w.look();
		if (how === 'after 繼續') resume(w);
		w.data.live = { pane: 'p9' }; if (how === 'before, the server recovering') await bounded(w, until - 5 * 60_000, { recovering: () => true });
		await bounded(w, how === 'days after' ? until + 2 * DAY : until + 20_000);
		assert.deepEqual([w.calls.length, w.told.length, w.read()], [0, 1, undefined], how);
	}
});
test('a delivery ends when the record comes back and no mail is left', { timeout: 20_000 }, async () => {
	const w = pauseRig(), until = w.at + HOUR; pause(w, { until }); await w.look(); let reads = 0;
	await deliverPark(w.dir, w.row(), w.send, () => { if (++reads > 500) throw new Error('the delivery does not end'); return until + 1; });
	assert.equal(w.told.length, 1); assert.ok(w.read()?.byBoss, 'his time is no press yet: the next look makes it one'); await w.look(0);
});
test('a link that ended since the last look is told at 繼續, and one that cannot be read is not called open', async () => {
	for (const how of ['繼續', 'by hand', 'his time']) {
		const w = pauseRig({ links: [link] }); pause(w, how === 'his time' ? { until: w.at + HOUR } : {}); await w.look(); w.land();
		if (how === '繼續') resume(w); else if (how === 'by hand') w.data.live = { pane: 'p9' }; else w.clock.now = w.at + HOUR;
		if (how === '繼續') await createDeadWatch(w.d).sweep('press'); else await w.look();
		assert.equal(w.told.length, 1, how); assert.match(w.told[0]!, new RegExp(`Meanwhile, without waking you: ${link} landed`), how); assert.ok(readLedger(w.dir, w.file).parkedDelivery?.ends?.includes(`${link} landed`));
	}
	const w = pauseRig({ links: [link] }); pause(w); await w.look(); w.d.parking!.todoFate = () => { throw new Error('the car book cannot be read'); };
	resume(w); await w.look(); assert.equal(w.told.length, 1, 'his press is not held up by it'); assert.match(w.told[0]!, new RegExp(`sb could not see whether these ended: ${link}`)); assert.doesNotMatch(w.told[0]!, /None of its waits ended/);
	const open = pauseRig(); pause(open); await open.look(); resume(open); await open.look(); assert.match(open.told[0]!, /None of its waits ended meanwhile/);
});
test('opened by hand and closed before its welcome: his pause stands again as he had set it', async () => {
	for (const until of [undefined, DAY]) for (const tries of [1, 3]) {
		const w = pauseRig({ links: [link] }); pause(w, { ...(until && { until: w.at + until }) }); await w.look();
		const { deliver } = w.d.parking!; w.data.live = { pane: 'p9' }; w.d.parking!.deliver = async () => { throw new Error('The parked conversation disconnected before delivery'); };
		for (let n = 0; n < tries; n++) await w.look();
		w.data.live = undefined; w.d.parking!.deliver = deliver; await w.look(); const p = w.read()!; assert.deepEqual([p.pressed, p.hand, p.failed, p.failures, p.wake], [undefined, undefined, undefined, undefined, undefined]);
		w.land(); noteMissed(w.dir, w.file, w.clock.now, 'tower', 'Build is red'); await w.look(); await w.look();
		assert.deepEqual([w.calls.length, w.told.length, w.met()], [0, 0, ['message', `${link} landed`]]);
		if (until) await w.look(until); else { resume(w); await w.look(); }
		assert.equal(w.calls.length, 1); assert.equal(w.told.length, 1); assert.equal(w.read(), undefined); assert.match(w.told[0]!, /Build is red/);
	}
});
test('his reason reaches no terminal with control characters', async () => {
	const w = pauseRig(); assert.equal(pause(w, { why: ' a\u001b[2Jb\u202e ' }).why, 'a\\x1b[2Jb\\u202e'); await w.look();
	assert.doesNotMatch(awayText(w.dir, w.clock.now, new Set()), /[\u001b\u202e]/); assert.equal(pause(w, { why: '  ' }).why, undefined);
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
	const linked = await row({ links: [link] }, () => {}); assert.deepEqual([shape(linked), linked.condition?.by, linked.condition?.on], [shape(s.link), 'work', undefined], 'nothing names the link: the why stands for it, never a bare uid');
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
