import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Found, Net, Unit } from "../src/net.ts";
import { createWatches, HOUR_MS, OWNER_GRACE_MS, PER_HOUR, RATE_MS } from "../src/server/watches.ts";
import { createWatchRead, type WatchNet } from "../src/server/watchread.ts";
import { actionable, signals } from '../src/server/watchsignals.ts';
import { fakeClock } from "./fake-clock.ts";

// The server-owned watches behind `boss_watch` (docs/specs/2026-11-23-lite-b2-d-e-f.md §3.3): each watch runs watch-read's verdict over the server's own readings and wakes its main with one line, at most one a minute per watch, the
// newest state only, 12 an hour per session. Every wait is on a clock the test moves.

const unit = (over: Partial<Unit> = {}): Unit => ({ id: "u1", key: "u1", control: true, name: "build", role: "main", mark: "working", subs: [], ...over });
const netOf = (units: Unit[]): Net => ({ bases: [{ id: "w1", label: "w", mark: "working", tower: null, tabs: [{ id: "t1", label: "t", units }], outposts: [], outside: [] }] });
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise<void>((r) => setImmediate(r)); };
const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function world(o: { file?: string; clock?: ReturnType<typeof fakeClock>; net?: Net } = {}) {
	const clock = o.clock ?? fakeClock(1_700_000_000_000), listeners = new Set<(net: Net) => void>(), gone = new Map<string, Found>();
	let last: Net | undefined = o.net ?? netOf([unit()]);
	const keys = (net: Net | undefined) => (net?.bases ?? []).flatMap((b) => b.tabs.flatMap((t) => t.units.flatMap((u) => [u, ...u.subs])));
	const net: WatchNet = {
		onRead: (cb) => (listeners.add(cb), () => void listeners.delete(cb)),
		last: () => last,
		lookup: (key) => { const u = keys(last).find((x) => x.key === key); return u ? { key, base: "w1", name: u.name, role: u.role, live: true } : gone.get(key); },
		read: async () => last!,
	};
	const timer = (ms: number, fn: () => void) => { let live = true; clock.at(clock.elapsed() + ms, () => live && fn()); return () => void (live = false); };
	const read = createWatchRead({ net, now: clock.now, timer });
	const sent: { session: string; workspace: string; text: string; key: string; state: string }[] = [];
	const owners = new Map<string, boolean>();
	let accept = true;
	const watches = createWatches({
		read: (q) => read.read(q), now: clock.now, timer,
		send: async (to, text, facts) => (accept ? (sent.push({ ...to, text, ...facts }), true) : false),
		owner: (session) => ({ live: owners.get(session) ?? true, workspace: "w1" }),
		...(o.file ? { file: o.file } : {}),
	});
	return {
		clock, watches, sent, owners, gone, read,
		accept: (yes: boolean) => void (accept = yes),
		/** One reading of the GUI host `ms` later. */
		async beat(reading: Net, ms = 2000) { clock.advance(ms); last = reading; for (const cb of listeners) cb(reading); await settle(); },
		async pass(ms: number) { clock.advance(ms); await settle(); },
		async add(over: Record<string, unknown> = {}) { const r = await watches.add({ session: "s1", workspace: "w1", key: "u1", everyChange: true, ...over } as never); await settle(); return r; },
	};
}

test('a default watch retains progress across restart and reports it on the next blocking change', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'quiet-watch-')), file = join(dir, 'watches.json'); dirs.push(dir);
	const w = world({ file }); await w.add({ everyChange: undefined });
	const child = unit({ key: 'child', name: 'worker' });
	await w.beat(netOf([unit({ mark: 'commanding', subs: [child] })]));
	const net = netOf([unit({ subs: [child], todo: { done: 1, total: 3 } })]);
	await w.beat(net); assert.equal(w.sent.length, 0);
	assert.match(JSON.stringify(w.watches.list('s1')), /worker/);
	w.watches.stopAll(); const b = world({ file, clock: w.clock, net }); b.watches.start(); await settle();
	assert.equal(b.sent.length, 0); await b.beat(netOf([unit({ mark: 'waiting' })]));
	assert.match(b.sent[0]!.text, /waiting.*worker.*todo 1\/3/); b.watches.stopAll();
});

test('passing train steps and individual child finishes appear on the list and next wake, not as separate messages', async () => {
	const w = world(); await w.add({ everyChange: undefined });
	const a = unit({ key: 'a', name: 'alpha' }), b = unit({ key: 'b', name: 'beta' });
	await w.beat(netOf([unit({ subs: [a, b] })]));
	const next = netOf([unit({ subs: [b] })]);
	next.yards = { projects: [{ project: 'p', forming: [], waiting: [], trains: [{ code: '1114-a', state: 'live', key: 'u1', cars: [], steps: [{ id: 1, kind: 'full-check', name: 'unit', status: 'completed', round: 1, waits: [], outcome: 'passed' }] }] }] };
	await w.beat(next); assert.equal(w.sent.length, 0);
	assert.match(JSON.stringify(w.watches.list('s1')), /child finished: alpha.*passed/);
	await w.beat(netOf([unit({ mark: 'done' })]));
	assert.match(w.sent[0]!.text, /mark done.*child started: alpha, beta.*child finished: alpha.*passed/);
	w.watches.stopAll();
});

test('pre-upgrade watches retain progress without waking, then wake on a question and finish', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'legacy-watch-')), file = join(dir, 'watches.json'); dirs.push(dir);
	const w = world({ file });
	writeFileSync(file, JSON.stringify({ watches: [{ session: 's1', key: 'u1', workspace: 'w1', deadline: w.clock.now() + HOUR_MS, pending: { state: 'changed', facts: 'old', line: 'watch u1: changed · mark working', id: 'old', at: w.clock.now() } }] }));
	w.watches.start(); await settle();
	await w.beat(netOf([unit({ mark: 'commanding' })])); assert.equal(w.sent.length, 0);
	await w.beat(netOf([unit({ mark: 'commanding', asks: 1 })]));
	assert.match(w.sent[0]!.text, /asking.*commanding/);
	await w.beat(netOf([unit({ mark: 'commanding', ended: true })]), RATE_MS);
	assert.match(w.sent[1]!.text, /finished/); w.watches.stopAll();
});

test('a failed step wakes even if another step is still running', async () => {
	const w = world(); await w.add({ everyChange: undefined });
	const next = netOf([unit({ role: 'train' })]);
	next.yards = { projects: [{ project: 'p', forming: [], waiting: [], trains: [{ code: '1114-a', state: 'live', key: 'u1', cars: [], steps: [
		{ id: 1, kind: 'full-check', name: 'unit', status: 'completed', round: 1, waits: [], outcome: 'failed' },
		{ id: 2, kind: 'merge', name: 'merge', status: 'in_progress', round: 1, waits: [] }
	] }] }] };
	await w.beat(next); assert.match(w.sent[0]!.text, /step 1 failed/); w.watches.stopAll();
});

test('remote monitor labels are running, and two ledgers can have the same wait number', () => {
	const reading = (monitors: string[], waits: string[], state = 'working') => signals({ ok: true, unit: { monitors, waits: waits.map(id => ({ id })), state } });
	const one = reading(['watch error'], ['L1']), two = reading(['watch error', 'watch error'], ['L1', 'L1']);
	assert.equal(actionable('changed', reading([], []), two), false);
	assert.ok(actionable('changed', two, reading(['watch error'], ['L1','L1'])));
	assert.ok(actionable('waiting', two, reading(two.running, ['L1'])));
	assert.ok(actionable('changed', one, reading(one.running, one.waits, 'held')));
});

for (const mark of ['idle', 'working'] as const) for (const changed of [false, true]) test(`restart absorbs one ${mark === 'idle' ? 'idle' : 'stalled'} repeat, not the next spell (changed facts: ${changed})`, async () => {
	const dir = mkdtempSync(join(tmpdir(), 'watch-spell-')), file = join(dir, 'watches.json'); dirs.push(dir);
	const net = netOf([unit({ mark })]), w = world({ file, net });
	await w.add({ everyChange: undefined, ...(mark === 'idle' ? { idleMs: RATE_MS } : { quietMs: RATE_MS }) });
	for (let i = 0; i < 8; i++) await w.beat(net, 10_000);
	assert.equal(w.sent.length, 1); w.watches.stopAll();
	const b = world({ file, net, clock: w.clock }); b.watches.start(); await settle();
	for (let i = 0; i < 8; i++) await b.beat(net, 10_000);
	assert.equal(b.sent.length, 0, 'a restart alone repeats nothing');
	// A note moves the quiet clock without changing watch facts. An idle spell ends on work.
	await b.beat(netOf([unit({ mark: 'working', note: 'moving' })]));
	const again = netOf([unit({ mark, note: 'moving', ...(changed ? { todo: { done: 1, total: 3 } } : {}) })]);
	for (let i = 0; i < 10; i++) await b.beat(again, 10_000);
	assert.deepEqual(b.sent.map(m => m.state), [mark === 'idle' ? 'idle' : 'stalled']); b.watches.stopAll();
});

test('an old pending wait ending survives upgrade, and a later idle tick preserves a pending failure', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'watch-held-')), file = join(dir, 'watches.json'); dirs.push(dir);
	const w = world({ file });
	writeFileSync(file, JSON.stringify({ watches: [{ session: 's1', key: 'u1', workspace: 'w1', deadline: w.clock.now() + HOUR_MS, pending: { state: 'waiting', facts: 'old', line: 'watch u1: waiting', id: 'old', at: w.clock.now() } }] }));
	w.watches.start(); await settle(); assert.match(w.sent[0]!.text, /waiting/);
	await w.beat(netOf([unit({ mark: 'error' })])); await w.beat(netOf([unit({ mark: 'idle' })]));
	await w.pass(RATE_MS); assert.match(w.sent[1]!.text, /idle.*mark error/); w.watches.stopAll();
});

test('a different question between readings wakes even when the waiting mark stays', async () => {
	const w = world(); await w.add({ everyChange: undefined });
	for (const callId of ['one', 'two']) await w.beat(netOf([unit({ mark: 'waiting', pending: { callId, tool: 'ask_user_question' } })]), RATE_MS);
	assert.equal(w.sent.length, 2); w.watches.stopAll();
});

test('the hour summary labels progress from each held watch', async () => {
	const w = world({ net: two('working', 'working') });
	for (const key of ['u1', 'u2']) await w.add({ key, everyChange: undefined });
	for (let i = 0; i < PER_HOUR / 2; i++) {
		await w.beat(two('waiting', 'waiting'), RATE_MS + 2000);
		await w.beat(two('working', 'working'), RATE_MS + 2000);
	}
	assert.equal(w.sent.length, PER_HOUR);
	await w.beat(two('error', 'waiting'), RATE_MS + 2000);
	await w.beat(two('idle', 'idle')); await w.pass(HOUR_MS);
	const summary = w.sent.at(-1)!;
	assert.equal(summary.state, 'summary');
	assert.match(summary.text, /u1: changed · mark error/);
	assert.match(summary.text, /u2: changed · mark waiting/);
	w.watches.stopAll();
});

test('a default watch retries and the hour summary names the held alert', async () => {
	const w = world(); await w.add({ everyChange: undefined });
	w.accept(false); await w.beat(netOf([unit({ mark: 'error' })])); w.accept(true); await w.pass(RATE_MS);
	assert.match(w.sent[0]!.text, /mark error/);
	for (let i = 1; i <= PER_HOUR; i++) await w.beat(netOf([unit({ mark: i % 2 ? 'waiting' : 'error' })]), RATE_MS + 2000);
	assert.equal(w.sent.length, PER_HOUR); await w.pass(HOUR_MS);
	assert.match(w.sent.at(-1)!.text, /held.*mark error/); w.watches.stopAll();
});

test('only edges needing attention wake by default', () => {
	const before = signals({ ok: true, unit: { mark: 'working' } });
	for (const state of ['stalled', 'idle', 'offline', 'gone', 'expired', 'finished', 'failed', 'blocked', 'asking']) assert.ok(actionable(state, before, before), state);
	for (const unit of [{ mark: 'waiting' }, { mark: 'error' }, { mark: 'done' }, { mark: 'idle' }, { state: 'blocked' }, { state: 'asking' }, { train: { status: 'stale' } }, { train: { status: 'ended' } }, { train: { status: 'live', step: 'test failed', failedSteps: [1] } }, { monitors: [{ id: '1', status: 'done' }] }]) {
		const after = signals({ ok: true, unit });
		assert.ok(actionable('changed', before, after), JSON.stringify(unit));
		assert.ok(!actionable('changed', after, after));
	}
	for (const unit of [{ waits: [{ id: 'L1' }] }, { monitors: [{ id: '1', status: 'running' }] }, { subs: [{ name: 'a', mark: 'working' }] }]) {
		const active = signals({ ok: true, unit });
		assert.ok(!actionable('changed', before, active)); assert.ok(actionable('changed', active, signals({ ok: true, unit: {} })));
	}
	const busy = signals({ ok: true, unit: { subs: [{ name: 'a', mark: 'working' }, { name: 'b', mark: 'working' }] } });
	assert.ok(!actionable('changed', busy, signals({ ok: true, unit: { train: { status: 'live', step: 'test passed' }, subs: [{ name: 'a', mark: 'done' }, { name: 'b', mark: 'working' }] } })));
});

// sb lighter, part 3 (2027-01-02): of 1,009 watch wakes in a week, 242 told of a monitor that ended well under a unit that worked on; the watcher did something in 20.
test('a monitor or the last child that ends well under a unit that works on is kept for the next wake; a failure, and an end that leaves the unit at rest, wake', async () => {
	const m = (id: string, status: 'running' | 'done' | 'error', exit?: number) => ({ id, what: id, status, lines: 0, at: 0, ...(exit !== undefined ? { exit } : {}) });
	const w = world(); await w.add({ everyChange: undefined });
	const child = unit({ key: 'c', name: 'alpha' });
	await w.beat(netOf([unit({ monitors: [m('1', 'running')], subs: [child] })]));
	await w.beat(netOf([unit({ monitors: [m('1', 'done', 0)], subs: [child] })]));
	await w.beat(netOf([unit({ monitors: [m('1', 'done', 0)] })]));
	assert.deepEqual(w.sent.map(x => x.text), []);
	assert.match(JSON.stringify(w.watches.list('s1')), /monitor ended: 1.*child finished: alpha/);
	await w.beat(netOf([unit({ monitors: [m('2', 'running'), m('1', 'done', 0)] })]));
	await w.beat(netOf([unit({ monitors: [m('2', 'error', 1), m('1', 'done', 0)] })]));
	assert.equal(w.sent.length, 1); assert.match(w.sent[0]!.text, /monitor ended: 2.*exit 1.*progress: .*monitor ended: 1/);
	await w.beat(netOf([unit({ monitors: [m('3', 'running')] })]), RATE_MS);
	await w.beat(netOf([unit({ mark: 'idle', monitors: [m('3', 'done', 0)] })]));
	assert.equal(w.sent.length, 2); assert.match(w.sent[1]!.text, /monitor ended: 3.*mark idle/);
	w.watches.stopAll();
});

test('a unit idle again after a turn that moved neither its todos nor its train tells nothing new, over a restart too; once they moved it does', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'watch-idle-')), file = join(dir, 'watches.json'); dirs.push(dir);
	const at = (mark: Unit['mark'], done: number) => netOf([unit({ mark, todo: { done, total: 4 } })]);
	const w = world({ file }); await w.add({ everyChange: undefined });
	await w.beat(at('idle', 1)); assert.equal(w.sent.length, 1);
	await w.beat(at('working', 1), RATE_MS); await w.beat(at('idle', 1));
	assert.equal(w.sent.length, 1);
	await w.beat(at('working', 1));
	w.watches.stopAll(); const b = world({ file, clock: w.clock, net: at('working', 1) }); b.watches.start(); await settle();
	await b.beat(at('working', 1)); await b.beat(at('idle', 1)); assert.equal(b.sent.length, 0);
	await b.beat(at('working', 2)); await b.beat(at('idle', 2));
	assert.equal(b.sent.length, 1); assert.match(b.sent[0]!.text, /mark idle.*todo 2\/4/); b.watches.stopAll();
});

test('idle again is news for a unit that shows neither todos nor a train, for one whose child or monitor ended since, and for one at another todo', async () => {
	const m = (status: 'running' | 'done') => ({ id: '1', what: '1', status, lines: 0, at: 0, ...(status === 'done' ? { exit: 0 } : {}) }), child = unit({ key: 'c', name: 'alpha' }), todo = { done: 1, total: 4 };
	const cases: Record<string, [between: Partial<Unit>[], rest: Partial<Unit>]> = {
		bare: [[{}], {}],
		child: [[{ todo, subs: [child] }, { todo }], { todo }],
		monitor: [[{ todo, monitors: [m('running')] }, { todo, monitors: [m('done')] }], { todo, monitors: [m('done')] }],
		'another todo': [[{ todo: { ...todo, now: 'b' } }], { todo: { ...todo, now: 'b' } }],
	};
	for (const [name, [between, rest]] of Object.entries(cases)) {
		const w = world(); await w.add({ everyChange: undefined });
		await w.beat(netOf([unit({ mark: 'idle', ...(name === 'bare' ? {} : { todo: name === 'another todo' ? { ...todo, now: 'a' } : todo }) })])); assert.equal(w.sent.length, 1, name);
		for (const u of between) await w.beat(netOf([unit({ mark: 'working', ...u })]), RATE_MS);
		assert.equal(w.sent.length, 1, name);
		await w.beat(netOf([unit({ mark: 'idle', ...rest })]), RATE_MS); assert.equal(w.sent.length, 2, name); w.watches.stopAll();
	}
});

test('a unit idle again after a question or an error that was told is news, at the same todo too', async () => {
	for (const between of ['waiting', 'error'] as const) {
		const w = world(), at = (mark: Unit['mark']) => netOf([unit({ mark, todo: { done: 1, total: 4 } })]); await w.add({ everyChange: undefined });
		for (const mark of ['idle', 'working', between, 'working', 'idle'] as const) await w.beat(at(mark), RATE_MS);
		assert.equal(w.sent.length, 3, between); assert.match(w.sent[2]!.text, /mark idle/); w.watches.stopAll();
	}
});

const marks = ["waiting", "error", "working"] as const;
const two = (a: Unit["mark"], b: Unit["mark"]) => netOf([unit({ mark: a }), unit({ id: "u2", key: "u2", name: "api", mark: b })]);
/** Two watches, u1 and u2, and `n` messages of u1 `ms` apart: the hour's bucket starts at the first. Each reading comes 2 s after the clock moved, so watch-read's own reading of a long gap (of the state before) has landed first. */
async function twoWatches(n: number, ms: number) {
	const w = world({ net: two("working", "working") });
	await w.add();
	await w.add({ key: "u2" });
	for (let i = 0; i < n; i++) (await w.pass(ms - 2000), await w.beat(two(marks[i % 3], "working")));
	assert.equal(w.sent.length, n);
	return w;
}
/** 11 messages five minutes apart, then the clock at 59 minutes: u1's minute is long over and one message is left in the hour. */
async function nearTheEnd() {
	const w = await twoWatches(PER_HOUR - 1, 300_000);
	await w.pass(HOUR_MS - (PER_HOUR - 2) * 300_000 - 60_000);
	return w;
}

test("adding a watch reads the unit once and sends nothing; a change is sent at once, a second within the minute waits and only the newest goes out", async () => {
	const w = world();
	const added = await w.add();
	assert.equal(added.ok, true, JSON.stringify(added));
	assert.match(String((added.watch as { line: string }).line), /^watch u1: .*mark working/);
	assert.equal(w.sent.length, 0, "the state at the add is the baseline");
	await w.beat(netOf([unit({ mark: "waiting" })]));
	assert.equal(w.sent.length, 1);
	assert.match(w.sent[0]!.text, /^watch u1: changed .*mark waiting/);
	assert.deepEqual([w.sent[0]!.session, w.sent[0]!.workspace, w.sent[0]!.key, w.sent[0]!.state], ["s1", "w1", "u1", "changed"]);
	await w.beat(netOf([unit({ mark: "error" })]));
	await w.beat(netOf([unit({ mark: "done" })]));
	assert.equal(w.sent.length, 1, "within the minute nothing more goes out");
	await w.pass(RATE_MS);
	assert.equal(w.sent.length, 2, "one message when the minute is up");
	assert.match(w.sent[1]!.text, /mark done/);
	assert.ok(!w.sent.some((m) => /mark error/.test(m.text)), "a state that was overtaken is never sent");
});

test("a state equal to the one last sent is not sent again", async () => {
	const w = world();
	await w.add();
	await w.beat(netOf([unit({ mark: "waiting" })]));
	await w.beat(netOf([unit({ mark: "working" })]));
	await w.beat(netOf([unit({ mark: "waiting" })]));
	await w.pass(RATE_MS * 2);
	assert.deepEqual(w.sent.map((m) => /mark (\w+)/.exec(m.text)?.[1]), ["waiting"], "the newest state is what was sent already");
});

test(`at most ${PER_HOUR} messages an hour per session; the changes after them come as one summary line when the hour turns`, async () => {
	const w = world();
	await w.add();
	for (let i = 0; i < PER_HOUR + 2; i++) await w.beat(netOf([unit({ mark: marks[i % 3] })]), RATE_MS + 1000);
	assert.equal(w.sent.length, PER_HOUR, "the 13th and 14th changes are held");
	const first = w.sent.length;
	await w.pass(HOUR_MS);
	assert.equal(w.sent.length, first + 1, "one summary line");
	assert.match(w.sent.at(-1)!.text, /2 more watch changes/);
	assert.match(w.sent.at(-1)!.text, /boss_watch/);
	assert.match(w.sent.at(-1)!.text, /u1 changed/, "the summary names the newest state of each watch it held");
});

// RV3-F001: a change that reaches the cap through its watch's minute (the timer, not the reading) is held like any other: counted, named in the summary, and told only once it was sent or summarized.
test("at the cap, a change that waits out its watch's minute is held and counted: the summary names it", async () => {
	const w = world();
	await w.add();
	for (let i = 0; i < PER_HOUR; i++) await w.beat(netOf([unit({ mark: marks[i % 3] })]), RATE_MS + 1000);
	assert.equal(w.sent.length, PER_HOUR);
	await w.beat(netOf([unit({ mark: "done" })])); // 2 s after the 12th message
	await w.pass(RATE_MS);
	assert.equal(w.sent.length, PER_HOUR, "held by the cap");
	await w.pass(HOUR_MS);
	assert.equal(w.sent.length, PER_HOUR + 1);
	assert.match(w.sent.at(-1)!.text, /^watch: 1 more watch change in .*newest: u1 changed\./);
});

test("a watch in its minute when another takes the hour's 12th message is held and counted when the minute ends", async () => {
	const w = await twoWatches(PER_HOUR - 2, RATE_MS + 1000);
	await w.pass(RATE_MS - 1000);
	await w.beat(two("done", "working")); // u1 takes the 11th
	await w.beat(two("working", "working")); // u1 again, 2 s later: it waits for its minute
	await w.beat(two("working", "waiting")); // u2 takes the 12th
	assert.deepEqual([w.sent.length, w.sent.at(-1)!.key], [PER_HOUR, "u2"]);
	await w.pass(RATE_MS);
	assert.equal(w.sent.length, PER_HOUR, "u1 is held when its minute ends");
	await w.pass(HOUR_MS);
	assert.equal(w.sent.length, PER_HOUR + 1);
	assert.match(w.sent.at(-1)!.text, /^watch: 1 more watch change in .*newest: u1 changed\./);
});

test("a change still in its watch's minute when the hour turns is not marked told: it goes out when the minute ends", async () => {
	const w = await nearTheEnd();
	await w.beat(two("done", "working")); // u1 takes the 12th at 59 m 2 s
	await w.beat(two("done", "waiting")); // u2 held at once; the hour turns at 60 m
	await w.beat(two("working", "waiting")); // u1 in its minute, free at 60 m 2 s
	await w.pass(55_000);
	assert.equal(w.sent.length, PER_HOUR + 1);
	assert.match(w.sent.at(-1)!.text, /^watch: 1 more watch change in .*newest: u2 changed\./, "the summary holds u2 only");
	await w.pass(RATE_MS);
	assert.equal(w.sent.length, PER_HOUR + 2);
	assert.deepEqual([w.sent.at(-1)!.key, /mark (\w+)/.exec(w.sent.at(-1)!.text)?.[1]], ["u1", "working"]);
});

test("an hour whose timer runs late keeps its held changes: a watch's minute that ends first is counted in the same summary", async () => {
	const w = await nearTheEnd();
	await w.beat(two("done", "working")); // u1 takes the 12th at 59 m 2 s
	await w.beat(two("working", "working")); // u1 in its minute: its timer is set before the hour's
	await w.beat(two("working", "waiting")); // u2 held; the hour's timer is set
	// One move of the clock runs both timers in the order they were set: the hour's runs after u1's, as a timer late under load.
	await w.pass(RATE_MS);
	assert.equal(w.sent.length, PER_HOUR + 1);
	assert.match(w.sent.at(-1)!.text, /^watch: 2 more watch changes .*newest: (u1 changed; u2 changed|u2 changed; u1 changed)\./);
});

test("held changes whose summary the session did not take go out on their own a minute later", async () => {
	const w = world();
	await w.add();
	for (let i = 0; i < PER_HOUR; i++) await w.beat(netOf([unit({ mark: marks[i % 3] })]), RATE_MS + 1000);
	await w.beat(netOf([unit({ mark: "done" })]), RATE_MS + 1000);
	assert.equal(w.sent.length, PER_HOUR, "held");
	w.accept(false);
	await w.pass(HOUR_MS);
	assert.equal(w.sent.length, PER_HOUR, "the summary was not taken");
	w.accept(true);
	await w.pass(RATE_MS);
	assert.equal(w.sent.length, PER_HOUR + 1);
	assert.deepEqual([w.sent.at(-1)!.key, /mark (\w+)/.exec(w.sent.at(-1)!.text)?.[1]], ["u1", "done"]);
});

test("a unit that leaves the net is sent as gone, and the watch ends", async () => {
	const w = world();
	await w.add();
	await w.beat(netOf([]));
	for (let i = 0; i < 12; i++) await w.pass(10_000);
	assert.equal(w.sent.length, 1);
	assert.match(w.sent[0]!.text, /^watch u1: gone/);
	assert.deepEqual((w.watches.list("s1").watches as unknown[]).length, 0);
	await w.beat(netOf([unit({ mark: "waiting" })]), RATE_MS);
	assert.equal(w.sent.length, 1);
});

test("stop ends a watch; the same key added again replaces the old watch", async () => {
	const w = world();
	await w.add();
	await w.add({ quietMs: 120_000 });
	assert.equal((w.watches.list("s1").watches as unknown[]).length, 1, "one watch per session and key");
	assert.equal(w.watches.stop("s1", "u1").ok, true);
	await w.beat(netOf([unit({ mark: "waiting" })]));
	await w.pass(RATE_MS);
	assert.equal(w.sent.length, 0);
	assert.equal(w.watches.stop("s1", "u1").ok, false, "no such watch now");
});

test("a session that leaves the net loses its watches once it has been gone for the grace", async () => {
	const w = world();
	await w.add();
	w.owners.set("s1", false);
	for (let t = 0; t < OWNER_GRACE_MS; t += 60_000) await w.beat(netOf([unit()]), 60_000);
	await w.beat(netOf([unit({ mark: "waiting" })]), 60_000);
	assert.equal((w.watches.list("s1").watches as unknown[]).length, 0);
	assert.equal(w.sent.length, 0);
});

test("a restart of the server keeps the watches and sends no duplicate of what was told", async () => {
	const dir = mkdtempSync(join(tmpdir(), "psb-watches-")), file = join(dir, "watches.json");
	dirs.push(dir);
	const a = world({ file });
	await a.add({ quietMs: 120_000 });
	await a.beat(netOf([unit({ mark: "waiting" })]));
	assert.equal(a.sent.length, 1);
	a.watches.stopAll();
	a.read.stop();
	const b = world({ file, clock: a.clock, net: netOf([unit({ mark: "waiting" })]) });
	b.watches.start();
	await b.beat(netOf([unit({ mark: "waiting" })]));
	await b.pass(RATE_MS);
	assert.equal(b.sent.length, 0, "the same facts after a restart are no change");
	assert.equal((b.watches.list("s1").watches as { key: string; quietMs?: number }[])[0]?.quietMs, 120_000);
	await b.beat(netOf([unit({ mark: "done" })]));
	assert.equal(b.sent.length, 1);
	assert.match(b.sent[0]!.text, /mark done/);
});

test("an unknown key is refused at once; the 9th watch of a session is refused", async () => {
	const w = world();
	assert.match(String((await w.add({ key: "nope" })).error), /unknown key nope/);
	const units = Array.from({ length: 9 }, (_, i) => unit({ id: `u${i}`, key: `u${i}` }));
	await w.beat(netOf(units));
	for (let i = 0; i < 8; i++) assert.equal((await w.add({ key: `u${i}` })).ok, true, `watch ${i}`);
	assert.match(String((await w.add({ key: "u8" })).error), /at most 8 watches/);
	assert.match(String((await w.add({ key: "u1", untilMs: 49 * 3_600_000 })).error), /until is at most 48h/);
});

test("a message the session did not take is tried again a minute later", async () => {
	const w = world();
	await w.add();
	w.accept(false);
	await w.beat(netOf([unit({ mark: "waiting" })]));
	assert.equal(w.sent.length, 0);
	w.accept(true);
	await w.pass(RATE_MS);
	assert.equal(w.sent.length, 1);
	assert.match(w.sent[0]!.text, /mark waiting/);
});

test("a session missing from a reading for a moment under load keeps its watch; one that stays away ends it once", async () => {
	for (const known of [true, false]) {
		const w = world(); await w.add();
		if (known) w.gone.set("u1", { key: "u1", base: "w1", name: "build", role: "main", live: false });
		await w.beat(netOf([]));
		for (let i = 0; i < 3; i++) await w.pass(10_000);
		assert.deepEqual([w.sent.length, (w.watches.list("s1").watches as unknown[]).length], [0, 1]);
		await w.beat(netOf([unit()]));
		for (let i = 0; i < 12; i++) await w.pass(10_000);
		assert.deepEqual([w.sent.length, (w.watches.list("s1").watches as unknown[]).length], [0, 1], "back: the next absence counts from its own start");
		await w.beat(netOf([unit({ mark: "waiting" })])); await w.pass(RATE_MS);
		assert.match(w.sent[0]!.text, /mark waiting/, "still watched");
		await w.beat(netOf([]));
		for (let i = 0; i < 12; i++) await w.pass(10_000);
		assert.deepEqual([w.sent.map((x) => x.state).at(-1), w.sent.length, (w.watches.list("s1").watches as unknown[]).length], ["gone", 2, 0]);
		w.watches.stopAll();
	}
	const w = world(); await w.add();
	w.gone.set("u1", { key: "u1", base: "w1", name: "build", role: "main", live: false, successor: "u2" } as Found);
	await w.beat(netOf([])); await w.pass(RATE_MS);
	assert.deepEqual(w.sent.map((x) => x.state), ["gone"], "a handover is certain at once");
	w.watches.stopAll();
});

test("ward-review F010: a change a restart found waiting, on a unit gone by the first reading, ends the watch with gone", async () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-watches-f010-")), file = join(dir, "watches.json");
	dirs.push(dir);
	const a = world({ file });
	await a.add();
	a.accept(false);
	await a.beat(netOf([unit({ mark: "waiting" })]));
	assert.equal(a.sent.length, 0, "the change waits: the session does not take it");
	a.watches.stopAll();
	a.read.stop();
	const b = world({ file, clock: a.clock, net: netOf([]) });
	b.watches.start();
	await b.beat(netOf([]));
	for (let i = 0; i < 12; i++) await b.pass(10_000);
	assert.deepEqual(b.sent.map((x) => x.state), ["gone"]);
	assert.deepEqual(b.watches.list("s1").watches, []);
});

// Review snooze-review F002: a watch that ended left the facts at once, so a snooze on it could not tell when it ended.
test("facts: a watch that ended stays listed with its end for a day, and shields nothing", async () => {
	const w = world();
	await w.add();
	const added = w.clock.now();
	await w.pass(5 * 60_000);
	assert.equal(w.watches.stop("s1", "u1").ok, true);
	const stopped = w.clock.now();
	assert.deepEqual(w.watches.facts("s1"), [{ key: "u1", added, toldAt: added, ended: stopped }]);
	assert.equal(w.watches.has("s1"), false, "no live watch");
	await w.pass(24 * 3600_000 + 1);
	assert.deepEqual(w.watches.facts("s1"), [], "gone after a day");
});

// snooze-review2 F006: the ends were kept in memory only, so a restart before the capacity watch's next look lost a stop, and a snooze on that watch fell back to its own time.
test("facts: a watch's end outlives a restart, for a day", async () => {
	const dir = mkdtempSync(join(tmpdir(), "psb-watches-")), file = join(dir, "watches.json");
	dirs.push(dir);
	const a = world({ file });
	await a.add();
	const added = a.clock.now();
	await a.pass(5 * 60_000);
	assert.equal(a.watches.stop("s1", "u1").ok, true);
	const stopped = a.clock.now();
	a.watches.stopAll();
	a.read.stop();
	const b = world({ file, clock: a.clock });
	b.watches.start();
	assert.deepEqual(b.watches.facts("s1"), [{ key: "u1", added, toldAt: added, ended: stopped }], "the next server knows the end");
	await b.pass(24 * 3600_000 + 1);
	assert.deepEqual(b.watches.facts("s1"), [], "gone after a day");
	b.watches.stopAll();
	b.read.stop();
	const c = world({ file, clock: a.clock });
	c.watches.start();
	assert.deepEqual(c.watches.facts("s1"), [], "a restart past the day does not bring it back");
	c.watches.stopAll();
	c.read.stop();
});
