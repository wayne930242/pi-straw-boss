import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { inTurn, openQuestions, registerAskRows, rowsTurn } from "../src/askrows.ts";
import { ASK_ROWS_EVENT, type AskRowV1 } from "../src/asktypes.ts";
import { worldOf } from "../src/herdr.ts";
import { type Net, netSource, tookMs } from "../src/net.ts";
import { STOP_MS } from "../src/rest.ts";
import { type AskOpsDeps, startAsks } from "../src/server/askops.ts";
import { carsReply, startCars } from "../src/server/carops.ts";
import { createReloadPasses, START_MS } from "../src/server/reloadpass.ts";
import { reloadReply } from "../src/server/reloadwire.ts";
import { createWatchRead } from "../src/server/watchread.ts";
import { fileOf, type ServerRecord, secretDir, slotOf, writeRecord } from "../src/server/record.ts";
import { callControl, endpointFor, PROTOCOL, proofOf, type Reply, type Request } from "../src/server/socket.ts";
import { callServer } from "../src/server-call.ts";
import type { Kit } from "../src/state.ts";
import { carLink } from "../src/traincar.ts";
import { World } from "./fakes.ts";
import { parkRig } from "./park-rig.ts";
import { TowerWorld } from "./tower-world.ts";

// The sb server on a busy Mac (docs/how-it-works.md, A slow sb server): on 2026-12-31 one reading of the net took 569 and 730 s, and what waited for it stood still. A slow reading holds up nothing that can be answered without it, and an old
// reading calls nobody stopped and closes nothing.

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)); };
/** What a promise gave by the time the event loop has nothing left to do for it, or "held". */
const now = async <T>(p: Promise<T>): Promise<T | "held"> => { let got: { v: T } | undefined; void p.then((v) => void (got = { v }), () => {}); await settle(); return got ? got.v : "held"; };
function gate() { let open!: () => void; const held = new Promise<void>((done) => (open = done)); return { held, open }; }
const net = (units: string[]): Net => ({ bases: [{ id: "wA", label: "Alpha", mark: "idle", tower: null, outposts: [], outside: [], tabs: [{ id: "wA:t1", label: "docs", units: units.map((key) => ({ id: key, key, control: true, name: `${key}-name`, role: "main" as const, mark: "idle" as const, subs: [] })) }] }] });

// --- the reading itself (src/net.ts) ----------------------------------------------------------------------------------------------------------------------------------------------------------------------

test("readings asked for while one runs share the one that comes after it: a pile of callers never puts a reading each before the page's own", async () => {
	const gates = [gate(), gate(), gate()];
	let begun = 0;
	const source = netSource({ run: async () => "{}", sessions: async () => [], world: async () => { await gates[begun++]?.held; return { panes: [], workspaces: [], tabs: [] }; } });
	const first = source.read();
	await settle();
	assert.equal(begun, 1);
	const later = Array.from({ length: 30 }, () => source.read());
	gates[0]!.open();
	const one = await first;
	await settle();
	assert.equal(begun, 2, "one more reading has begun");
	const last = source.read(); // asked for after the second began: that one may not show what changed since
	gates[1]!.open(); gates[2]!.open();
	const nets = await Promise.all(later);
	assert.equal(new Set(nets).size, 1, "the thirty share it");
	assert.notEqual(nets[0], one, "and it began after they asked");
	assert.notEqual(await last, nets[0]);
	assert.equal(begun, 3);
});

// --- the questions' rows (src/server/askops.ts) -------------------------------------------------------------------------------------------------------------------------------------------------------------

let root = "", stops: (() => void)[] = [];
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "psb-answers-"))));
afterEach(() => { for (const stop of stops) stop(); stops = []; rmSync(root, { recursive: true, force: true }); });

/** The Asks over a net whose readings the test ends, on a clock and timers it moves. */
function asks(over: Partial<AskOpsDeps> = {}) {
	let at = 1_000_000;
	const reads: ((n: Net) => void)[] = [], listeners = new Set<(n: Net) => void>(), timers = new Set<{ due: number; fn: () => void }>();
	const told = (n: Net) => (listeners.forEach((cb) => cb(n)), n);
	const watch = { onRead: (cb: (n: Net) => void) => (listeners.add(cb), () => void listeners.delete(cb)), read: () => new Promise<Net>((done) => void reads.push((n) => done(told(n)))), lookup: () => undefined };
	const ops = startAsks({ slot: { dir: root }, now: () => at, watch: () => watch, log: () => {}, timer: (ms, fn) => { const t = { due: at + ms, fn }; timers.add(t); return () => void timers.delete(t); }, ...over });
	stops.push(ops.stop);
	const ask = (r: Record<string, unknown>) => ops.reply(r as unknown as Request)!;
	return {
		ops, told, reads, ask, rows: (session = "main-1", more: object = {}) => ask({ cmd: "asks-rows", session, ...more }),
		pass: (ms: number) => { at += ms; for (const t of [...timers]) if (t.due <= at && timers.delete(t)) t.fn(); },
	};
}
const question = { subject: "Deploy MP-1 now?", questions: [{ question: "Deploy MP-1 now?", options: ["Deploy", "Wait"] }] };
const ids = (r: Awaited<ReturnType<ReturnType<typeof asks>["ask"]>> | "held") => (r === "held" ? r : (r.rows as AskRowV1[] | undefined)?.map((x) => x.id));

test("a reading that does not return: after two seconds the rows come from the last one, with its age, and every later question is answered at once; one reading serves them all, and what it brings serves the next question", async () => {
	const w = asks();
	w.told(net(["main-1", "main-2"]));
	await w.ask({ cmd: "ask-open", session: "main-1", name: "docs", ask: question });
	w.pass(60_000);
	const waiting = Array.from({ length: 30 }, (_, i) => w.rows(`main-${i}`));
	assert.equal(await now(waiting[0]!), "held", "a new reading is given its two seconds");
	w.pass(2_000);
	const got = await now(Promise.all(waiting));
	assert.notEqual(got, "held");
	const mine = (got as Awaited<(typeof waiting)[0]>[])[1]!;
	assert.deepEqual([mine.ok, ids(mine), mine.ageMs, (mine.rows as AskRowV1[])[0]!.mine], [true, ["Q1"], 62_000, true]);
	w.pass(30_000);
	const later = await now(w.rows());
	assert.deepEqual([ids(later), (later as { ageMs?: number }).ageMs], [["Q1"], 92_000]);
	await w.ask({ cmd: "ask-open", session: "main-2", name: "api", ask: question });
	assert.deepEqual(ids(await now(w.rows())), ["Q1", "Q2"], "the store's own questions are always the newest");
	assert.equal(w.reads.length, 1, "nobody asked for a second reading");
	w.reads[0]!(net(["main-1", "main-2"]));
	await settle();
	const fresh = await now(w.rows());
	assert.equal((fresh as { ageMs?: number }).ageMs, 0);
	assert.equal(w.reads.length, 1);
});

test("before the first reading ever the answer says so, and never passes for a list with nothing in it", async () => {
	const w = asks(), waiting = w.rows();
	assert.equal(await now(waiting), "held");
	w.pass(2_000);
	const got = await waiting;
	assert.deepEqual([got.ok, got.unread, got.rows], [false, true, undefined]);
	assert.match(String(got.error), /has not read the net yet/);
	w.reads[0]!(net(["main-1"]));
	await settle();
	assert.equal((await w.rows()).ok, true);
});

test("while no reading ever succeeded the answer says so, also right after one that failed: it never passes for a list with nothing in it", async () => {
	let ready = false;
	const w = asks({ watch: () => ({ onRead: () => () => {}, read: async () => { if (!ready) throw new Error("pi-intercom is not connected"); return net(["main-1"]); }, lookup: () => undefined }) });
	for (const more of [{}, { idle: true }, { close: true }]) {
		const got = await now(w.rows("main-1", more));
		assert.notEqual(got, "held", "a reading that failed is not waited for");
		assert.deepEqual([(got as Reply).ok, (got as Reply).unread, (got as Reply).rows], [false, true, undefined]);
		assert.throws(() => openQuestions([], got as Reply), /Cannot read open questions/);
	}
	assert.equal((await asks({ watch: () => undefined }).rows()).unread, true, "nor with nothing to read the net");
	ready = true;
	assert.deepEqual((await w.rows()).rows, []);
});

const stopped = (n: Net, end: number) => { Object.assign(n.bases[0]!.tabs[0]!.units[0]!, { rest: { why: "stopped", end, n: 1 } }); return n; };
test("from an old reading nobody is called stopped: not while the new one is late, and not from one that was late itself", async (t) => {
	const w = asks(), end = 1_000_000 - 2 * STOP_MS, idle = { idle: true };
	w.told(stopped(net(["main-1"]), end));
	assert.equal((await w.rows("main-1", idle)).stopped, end, "a reading of this moment does");
	w.pass(60_000);
	const waiting = w.rows("main-1", idle);
	w.pass(2_000);
	assert.equal(await now(waiting), "held", "the idle question waits for the reading it needs");
	w.pass(18_000);
	const late = await now(waiting);
	assert.notEqual(late, "held");
	assert.deepEqual([(late as { ok: boolean }).ok, (late as { stopped?: number }).stopped], [true, undefined]);
	// A reading that took 12 s ends now: it shows its main as it was 12 s ago.
	t.mock.timers.enable({ apis: ["Date"], now: 5_000 });
	const slow = await netSource({ run: async () => "{}", sessions: async () => [], world: async () => (t.mock.timers.tick(12_000), { panes: [], workspaces: [], tabs: [] }) }).read();
	assert.equal(tookMs(slow), 12_000);
	slow.bases.push(...stopped(net(["main-1"]), end).bases);
	w.reads[0]!(slow);
	await settle();
	const next = w.rows("main-1", idle), rows = w.rows();
	assert.equal(await now(next), "held", "it is old when it comes, so the idle question waits for the one after it");
	w.pass(2_000);
	assert.equal(((await now(rows)) as { ageMs?: number }).ageMs, 14_000, "the rows come from it, as old as its beginning");
	w.pass(18_000);
	assert.equal(((await now(next)) as { stopped?: number }).stopped, undefined);
	w.told(stopped(net(["main-1"]), end));
	assert.equal((await w.rows("main-1", idle)).stopped, end);
});

/** Enough for what a step of `hosted` sets off: promises only, no file. A settle at each of its thousands of steps took two minutes on a busy Mac. */
const turns = async () => { for (let i = 0; i < 3; i++) await new Promise((done) => setImmediate(done)); };
/** The Asks on a net that the page's host reads every 10 s, as it does with no page open; each reading takes `ms`. Time is the mocked `Date` and `setTimeout`; `run` moves it on in half seconds, with what a test does at each. */
function hosted(t: TestContext, ms: number) {
	const listeners = new Set<(n: Net) => void>(), end = Date.now() - 2 * STOP_MS, began = Date.now();
	let begun = 0;
	const source = netSource({ run: async () => "{}", sessions: async () => [], world: async () => { begun++; await new Promise<void>((done) => void setTimeout(done, ms)); return { panes: [], workspaces: [], tabs: [] }; } });
	const read = async () => { const n = await source.read(); if (!n.bases.length) n.bases.push(...stopped(net(["main-1"]), end).bases); for (const cb of listeners) cb(n); return n; };
	const ops = startAsks({ slot: { dir: mkdtempSync(join(root, "host-")) }, now: Date.now, watch: () => ({ onRead: (cb) => (listeners.add(cb), () => void listeners.delete(cb)), read, lookup: () => undefined }), log: () => {} });
	stops.push(ops.stop);
	const at = () => Date.now() - began;
	return {
		end, at, begun: () => begun,
		/** A reading for something else, in the same queue, that the Asks never hear of. */
		light: () => void source.read(),
		/** One question, and its answer once it has come, with how long that took. */
		ask: (more: object = {}, session = "main-1") => { const q: { asked: number; took?: number; got?: Reply } = { asked: at() }; void ops.reply({ cmd: "asks-rows", session, ...more } as unknown as Request)!.then((r) => Object.assign(q, { got: r, took: at() - q.asked })); return q; },
		async run(until: () => boolean, step: () => void = () => {}) {
			for (;;) {
				if (at() % 10_000 === 0) void read();
				await turns(); step(); await turns();
				if (until()) return;
				t.mock.timers.tick(500);
			}
		},
	};
}
for (const seconds of [1, 2, 3, 4, 5, 6, 7, 8, 9]) test(`readings of ${seconds} s, one every 10 s: a close check and an idle question asked at any moment get one young enough`, async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000_000 });
	const good = (h: ReturnType<typeof hosted>, q: ReturnType<ReturnType<typeof hosted>["ask"]>, kind: string) => {
		const when = `${kind} at ${q.asked} ms, answered after ${q.took} ms, reading ${String(q.got!.ageMs)} ms old`;
		assert.ok(q.took! <= 10_000, when);
		if (kind === "close") assert.deepEqual(openQuestions([], q.got), [], when);
		else assert.equal(q.got!.stopped, h.end, when);
	};
	for (const kind of ["close", "idle"]) {
		for (let phase = 10_000; phase < 20_000; phase += 500) {
			const h = hosted(t, seconds * 1_000);
			let q: ReturnType<typeof h.ask> | undefined;
			await h.run(() => Boolean(q?.got), () => { if (h.at() === phase) q = h.ask({ [kind]: true }); });
			good(h, q!, kind);
		}
		// One after another, as the checks of one close come: each finds what the one before left running.
		const h = hosted(t, seconds * 1_000), all: ReturnType<typeof h.ask>[] = [];
		await h.run(() => h.at() >= 90_000 && Boolean(all.at(-1)!.got), () => { if (h.at() >= 10_000 && (!all.length || all.at(-1)!.got) && h.at() < 90_000) all.push(h.ask({ [kind]: true })); });
		for (const q of all) good(h, q, kind);
	}
});
test("a light reading of others ahead in the queue: a close check waits for the end of the one it asked for, and gets it young", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000_000 });
	const h = hosted(t, 7_000);
	let q: ReturnType<typeof h.ask> | undefined;
	await h.run(() => Boolean(q?.got), () => { if (h.at() === 9_500) h.light(); if (h.at() === 10_500) q = h.ask({ close: true }); });
	assert.deepEqual([q!.took, q!.got!.ageMs], [13_000, 7_000]);
	assert.deepEqual(openQuestions([], q!.got), []);
});
test("the rows of forty sessions add no reading to those of the page's host, and with readings of 1 s none of them comes from an old one", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000_000 });
	for (const seconds of [1, 5]) {
		const h = hosted(t, seconds * 1_000), all: ReturnType<typeof h.ask>[] = [];
		let n = 0;
		await h.run(() => h.at() >= 100_000, () => { if (h.at() >= 10_000 && h.at() < 90_000) all.push(h.ask({}, `main-${n++ % 40}`)); });
		assert.equal(h.begun(), 11, "one every 10 s from 0 to 100 s");
		for (const q of all) assert.ok(q.took! <= 2_000 && (seconds > 1 || (q.got!.ageMs as number) < 10_000), JSON.stringify(q));
	}
});

/** A watch on `main-1`, whose readings the test makes: `read` one that takes no time, `slowly` one that begins now and ends `ms` later when its function is called. Both show the mark the session had when they began. */
function watched(t: TestContext, mark: "idle" | "working") {
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000_000 });
	let held: Promise<void> | undefined, last: Net | undefined;
	const source = netSource({ run: async () => "{}", sessions: async () => [], world: async () => { await held; return { panes: [], workspaces: [], tabs: [] }; } }), listeners = new Set<(n: Net) => void>();
	const read = async (showing = mark) => { const n = await source.read(), [base] = net(["main-1"]).bases; base!.tabs[0]!.units[0]!.mark = showing; n.bases.push(base!); last = n; for (const cb of listeners) cb(n); return n; };
	const w = createWatchRead({ net: { onRead: (cb) => (listeners.add(cb), () => void listeners.delete(cb)), last: () => last, lookup: () => undefined, read: () => read() }, now: Date.now, timer: () => () => {} });
	stops.push(w.stop);
	const slowly = async (ms: number) => { const g = gate(); held = g.held; const r = read(); await settle(); return async () => { t.mock.timers.tick(ms); g.open(); held = undefined; await r; await settle(); }; };
	return { w, read: () => read(), slowly, now: (next: typeof mark) => void (mark = next) };
}
for (const [mark, asks, told] of [["idle", { idleMs: 60_000 }, "idle"], ["working", { quietMs: 60_000 }, "stalled"]] as const) test(`a watch counts to the beginning of a reading, not to its end: one of 59 s that began a second after the last is no minute ${told}, and the next one is`, async (t) => {
	const { w, read, slowly } = watched(t, mark);
	await read();
	const first = await w.read({ key: "main-1", ...asks }), waits = w.read({ key: "main-1", ...asks, since: String(first.since) });
	t.mock.timers.tick(1_000);
	await (await slowly(59_000))();
	assert.equal(await now(waits), "held", "nobody saw it after the first second");
	await read();
	assert.equal((await waits).state, told);
});
for (const [mark, asks, told] of [["idle", { idleMs: 60_000 }, "idle"], ["working", { quietMs: 60_000 }, "stalled"]] as const) test(`a watch tells ${told} only from a quick reading: a slow one with the time full tells nothing, and the next quick one does`, async (t) => {
	const { w, read, slowly } = watched(t, mark);
	await read();
	const first = await w.read({ key: "main-1", ...asks }), waits = w.read({ key: "main-1", ...asks, since: String(first.since) });
	t.mock.timers.tick(60_000);
	await (await slowly(10_000))();
	assert.equal(await now(waits), "held", "it shows the unit as it was 10 s ago");
	await (await slowly(9_000))();
	assert.equal((await waits).state, told);
});
test("a watch set again between two readings tells nothing from the last one once that is old, and the next one tells it what the session does", async (t) => {
	const { w, read, slowly, now: becomes } = watched(t, "idle"), asks = { idleMs: 60_000 };
	await read();
	await w.read({ key: "main-1", ...asks });
	t.mock.timers.tick(60_000);
	await (await slowly(9_000))();
	becomes("working");
	t.mock.timers.tick(1_000);
	const first = await w.read({ key: "main-1", ...asks }), waits = w.read({ key: "main-1", ...asks, since: String(first.since) });
	assert.equal(first.state, "changed");
	assert.equal(await now(waits), "held", "the last reading began 10 s ago");
	await read();
	assert.deepEqual([(await waits).state, ((await waits).unit as { mark: string }).mark], ["changed", "working"]);
});
test("a quiet time that a slow reading of over a minute showed in full is told by the next quick one, and a move takes it back", async (t) => {
	for (const moves of [false, true]) {
		const { w, read, slowly, now: becomes } = watched(t, "working"), asks = { quietMs: 60_000 };
		await read();
		const first = await w.read({ key: "main-1", ...asks }), waits = w.read({ key: "main-1", ...asks, since: String(first.since) });
		t.mock.timers.tick(60_000);
		await (await slowly(70_000))();
		assert.equal(await now(waits), "held");
		if (moves) becomes("idle");
		await read();
		assert.equal((await waits).state, moves ? "changed" : "stalled");
		if (!moves) { t.mock.timers.reset(); continue; }
		const again = w.read({ key: "main-1", ...asks, since: String((await waits).since) });
		await read();
		assert.equal(await now(again), "held", "it moved a moment ago");
	}
});
test("a watch over two slow readings in a row, asked again between them, calls a session that began to work during the second not idle but changed", async (t) => {
	const { w, read, slowly, now: becomes } = watched(t, "idle"), idleMs = 300_000;
	await read();
	const first = await w.read({ key: "main-1", idleMs });
	for (let s = 0; s < 240; s += 60) { t.mock.timers.tick(60_000); await read(); }
	t.mock.timers.tick(10_000);
	await (await slowly(100_000))();
	const again = w.read({ key: "main-1", idleMs, since: String(first.since) }); // the hold before it ended after 45 s
	const ends = await slowly(100_000);
	t.mock.timers.tick(5_000);
	becomes("working");
	await ends();
	assert.equal(await now(again), "held");
	await read();
	assert.deepEqual([(await again).state, ((await again).unit as { mark: string }).mark], ["changed", "working"]);
});
test("a watch counts idle time up to the beginning of the last reading: one that took 570 s calls no working session idle, and the next reading shows what it does", async (t) => {
	const { w, read, slowly, now: becomes } = watched(t, "idle");
	await read();
	const first = await w.read({ key: "main-1", idleMs: 300_000 });
	assert.equal(first.state, "changed");
	t.mock.timers.tick(2_000);
	const ends = await slowly(570_000);
	becomes("working"); // from here on, which the reading that runs does not see
	const said = w.read({ key: "main-1", idleMs: 300_000, since: String(first.since) });
	await ends();
	assert.equal(await now(said), "held", "nobody is woken for it");
	await read();
	assert.deepEqual([(await said).state, ((await said).unit as { mark: string }).mark], ["changed", "working"]);
	// One that was working when a slow reading began and is idle at its end has been idle for no time yet; one that stays idle is told.
	becomes("idle");
	const late = await slowly(400_000);
	await late();
	const again = await w.read({ key: "main-1", idleMs: 300_000, since: String((await said).since) });
	assert.equal(again.state, "changed");
	const waits = w.read({ key: "main-1", idleMs: 300_000, since: String(again.since) });
	t.mock.timers.tick(2_000);
	await read();
	assert.equal(await now(waits), "held", "idle for 2 s, whatever the reading before took");
	// Between two readings far apart it may have worked: a minute of that counts, no more.
	await (await slowly(570_000))();
	await read();
	assert.equal(await now(waits), "held", "seen idle twice in ten minutes is not idle for five");
	for (let s = 0; s < 240; s += 60) { assert.equal(await now(waits), "held"); t.mock.timers.tick(60_000); await read(); }
	assert.equal((await waits).state, "idle", "readings a minute apart still tell it");
});

test("a reading that began before a question was asked counts for nothing against its asker: one later miss does not end the question", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
	const w = asks(), held = gate(), reading = netSource({ run: async () => "{}", sessions: async () => [], world: async () => (await held.held, { panes: [], workspaces: [], tabs: [] }) }).read();
	await settle();
	t.mock.timers.tick(90_000); w.pass(90_000);
	const rec = (await w.ask({ cmd: "ask-open", session: "main-1", name: "docs", ask: question })).ask as { id: string };
	t.mock.timers.tick(10_000); w.pass(10_000);
	held.open();
	w.told(Object.assign(await reading, { bases: net([]).bases }));
	w.pass(5_000);
	w.told(net([]));
	assert.equal(w.ops.store.get(rec.id)!.state, "open", "15 s after it was asked");
	w.pass(60_000);
	w.told(net([]));
	assert.equal(w.ops.store.get(rec.id)!.state, "closed");
});
test("a reading that took 570 s ends no question of a session that was away for a moment when it began", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
	const w = asks(), held = gate();
	w.told(net(["main-1"]));
	const rec = (await w.ask({ cmd: "ask-open", session: "main-1", name: "docs", ask: question })).ask as { id: string };
	w.told(net([])); // it reloads, and the next reading begins at once
	const first = w.ops.seen()!.at, reading = netSource({ run: async () => "{}", sessions: async () => [], world: async () => (await held.held, { panes: [], workspaces: [], tabs: [] }) }).read();
	await settle();
	t.mock.timers.tick(570_000); w.pass(570_000);
	held.open();
	w.told(Object.assign(await reading, { bases: net([]).bases }));
	assert.equal(w.ops.store.get(rec.id)!.state, "open");
	assert.equal(w.ops.seen()!.at, first, "whoever goes by the time of the reading sees that none has passed");
	w.pass(60_000);
	w.told(net([]));
	assert.equal(w.ops.store.get(rec.id)!.state, "closed", "one that is still away in a later reading has gone");
});

// --- the cars' rows (src/server/carops.ts) ----------------------------------------------------------------------------------------------------------------------------------------------------------------

test("cars-rows: when the todos' moves are late the rows go out without them, and the moves go out with the session's next question", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const held = gate(), cars = { book: {} as never, notices: {} as never, rows: () => [{ id: "c1" }] as never, todos: { heard: () => {}, ask: async () => { await held.held; return { moves: [{ id: "m1" }], landed: [] }; } } as never };
	const asked = () => carsReply(cars, { cmd: "cars-rows", session: "main-1", todos: true, links: [] })!, first = asked();
	assert.equal(await now(first), "held");
	t.mock.timers.tick(2_000);
	const got = await now(first);
	assert.notEqual(got, "held");
	const { ok, cars: rows, moves } = got as Reply;
	assert.deepEqual([ok, rows, moves], [true, [{ id: "c1" }], undefined]);
	held.open();
	assert.deepEqual((await asked()).moves, [{ id: "m1" }]);
});

test("cars-rows: moves that take 3 s each time still arrive, worked out once at a time, and what waited over a minute for its question is worked out anew", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000_000 });
	let works = 0;
	const cars = { book: {} as never, notices: {} as never, rows: () => [], todos: { heard: () => {}, ask: async () => { const id = `m${++works}`; await new Promise<void>((done) => void setTimeout(done, 3_000)); return { moves: [{ id }], landed: [] }; } } as never };
	const answered: [number, unknown][] = [];
	/** One question, then the 15 s until the next. */
	const question = async () => {
		let got: Reply | undefined, took = 0;
		void carsReply(cars, { cmd: "cars-rows", session: "main-1", todos: true, links: [] })!.then((r) => (got = r));
		for (let s = 0; s < 15; s++) { await settle(); if (!got) took++; t.mock.timers.tick(1_000); }
		answered.push([took, (got?.moves as { id: string }[] | undefined)?.map((m) => m.id)]);
	};
	for (let i = 0; i < 5; i++) await question();
	assert.deepEqual(answered, [[2, undefined], [0, ["m1"]], [2, undefined], [0, ["m2"]], [2, undefined]]);
	t.mock.timers.tick(60_000);
	await question();
	assert.deepEqual(answered.at(-1), [2, undefined]);
	assert.equal(works, 4);
});

test("cars-rows: moves whose work never ends are begun once, a failed one is said to the next question, and the session still counts as one that moves its own todos", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let at = 1_000_000, works = 0, fail!: (e: Error) => void;
	const started = startCars({ slot: slotOf(root), stops, client: () => undefined, now: () => at, startOf: () => undefined, log: () => {}, run: async () => "{}" }), todos = started.todos!, cars = { ...started, rows: () => [] };
	t.mock.method(todos, "ask", () => (works++, new Promise((_, reject) => (fail = reject))));
	const question = async () => { const q = carsReply(cars, { cmd: "cars-rows", session: "main-1", todos: true, links: [] })!; await settle(); t.mock.timers.tick(2_000); return now(q); };
	for (let i = 0; i < 6; i++, at += 15_000) assert.deepEqual(((await question()) as Reply).ok, true);
	assert.equal(works, 1);
	assert.equal(todos.settles("main-1"), true, "it asked 15 s ago, however long the work takes");
	fail(new Error("the book is locked"));
	await settle();
	assert.deepEqual(await question(), { ok: false, error: "the book is locked" });
	await question();
	assert.equal(works, 2);
});

test("cars-rows: a read of the roles that runs serves everyone who asks meanwhile, and its second counts from its end", async (t) => {
	let at = 1_000_000, reads = 0;
	const { readdir } = fsp, held = gate();
	t.mock.method(fsp, "readdir", async (...args: Parameters<typeof readdir>) => { if (String(args[0]).endsWith("roles")) { reads++; await held.held; } return Reflect.apply(readdir, fsp, args) as unknown; });
	syncBuiltinESMExports();
	t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
	const { todos } = startCars({ slot: slotOf(root), stops, client: () => undefined, now: () => at, startOf: () => undefined, log: () => {}, run: async () => "{}" });
	const heir = (id: string) => (todos as unknown as { heir(id: string): Promise<string> }).heir(id), before = reads, asked: Promise<string>[] = [];
	for (let i = 0; i < 5; i++, at += 5_000) { asked.push(heir(`main-${i}`)); await settle(); }
	assert.equal(reads - before, 1);
	held.open();
	assert.deepEqual(await Promise.all(asked), ["main-0", "main-1", "main-2", "main-3", "main-4"]);
	at += 900;
	await heir("main-5");
	assert.equal(reads - before, 1, "it ended less than a second ago");
	at += 100;
	await heir("main-6");
	assert.equal(reads - before, 2);
});

test("cars-rows: who took over from whom is read once for all the holders a question asks about", async (t) => {
	let at = 1_000_000, reads = 0;
	const { readdir } = fsp;
	t.mock.method(fsp, "readdir", (...args: Parameters<typeof readdir>) => { if (String(args[0]).endsWith("roles")) reads++; return Reflect.apply(readdir, fsp, args); });
	syncBuiltinESMExports();
	t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
	const { todos } = startCars({ slot: slotOf(root), stops, client: () => undefined, now: () => at, startOf: () => undefined, log: () => {}, run: async () => "{}" });
	const heir = (id: string) => (todos as unknown as { heir(id: string): Promise<string> }).heir(id), before = reads;
	for (let i = 0; i < 30; i++) assert.equal(await heir(`main-${i}`), `main-${i}`);
	assert.equal(reads - before, 1);
	at += 1_000;
	await heir("main-30");
	assert.equal(reads - before, 2, "and again a second later");
});

// --- a reload (src/server/reloadpass.ts) -------------------------------------------------------------------------------------------------------------------------------------------------------------------

test("a reload whose sessions cannot be read in time is refused while whoever asked still waits, and does not start when the reading comes after all", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const held = gate(), logs: string[] = [];
	const passes = createReloadPasses({ dir: join(root, "reload"), now: () => 1_000_000, log: (event) => void logs.push(event), look: async () => (await held.held, []), request: async () => undefined, editor: async () => "empty", type: async () => {}, red: () => false, trainsRun: () => false, hold: () => false, version: () => "2.0.0", every: () => () => {} });
	const asked = reloadReply(passes, { cmd: "reload-start", by: "boss" } as unknown as Request)!;
	assert.equal(await now(asked), "held");
	assert.ok(START_MS < 30_000, "/boss reload gives up after 30 s");
	t.mock.timers.tick(START_MS);
	const got = await now(asked);
	assert.notEqual(got, "held");
	assert.equal((got as Reply).ok, false);
	assert.match(String((got as Reply).error), /no reload was started; try again/);
	held.open();
	await settle();
	assert.deepEqual([passes.status(), logs], [undefined, []]);
	assert.equal((await reloadReply(passes, { cmd: "reload-start", by: "boss" } as unknown as Request)!).ok, true, "asked again, it starts");
	await settle();
});

// --- the server: hello, train_car's registration, the guard's check --------------------------------------------------------------------------------------------------------------------------------------------

test("a reading that never returns, at the server: hello, the registration of train_car and the guard's read answer, and the questions' rows say the net was not read yet, then come with the age of the last reading", async () => {
	const tw = new TowerWorld();
	const pid = 4242, session = "main-1", pane = "wA:p1";
	let hold = gate(), skew = 0, worlds = 0;
	try {
		tw.herdr.panes.push({ pane_id: pane, tab_id: "wA:t1", workspace_id: "wA", tokens: { sb_role: "main" }, processes: [{ name: "node", pid, argv0: "pi" }] } as never);
		tw.sessions = [{ id: session, name: "docs", status: "idle", herdrLocation: { status: "current", workspace: { id: "wA", label: "Alpha" }, tab: { id: "wA:t1", label: "work" }, paneId: pane } }] as never;
		const run = tw.herdr.runFor("none"), world = worldOf(run), base = tw.options().options;
		const s = await tw.start({ now: () => Date.now() + skew, startOf: (p) => `T-${p}`, herdr: { ...base.herdr, run, world: async (tabsOf?: string) => { worlds++; await hold.held; return world(tabsOf); } } });
		await s.handle.ready;
		const secret = tw.record()!.secret, call = (cmd: Record<string, unknown>) => callControl(s.handle.endpoint, secret, cmd as { cmd: string });
		const unread = (await call({ cmd: "asks-rows", session })).reply!;
		assert.ok(worlds > 0, "a reading is under way");
		assert.deepEqual([unread.ok, unread.unread], [false, true], String(unread.error));
		assert.equal((await callControl(s.handle.endpoint, secret, undefined)).hello.pid, s.pid, "hello");
		const registered = (await call({ cmd: "cars-register", session, pid, started: `T-${pid}`, pane, request: "a".repeat(64) })).reply!;
		assert.equal(registered.ok, true, String(registered.error));
		assert.equal((await call({ cmd: "cars-check", secret: registered.secret })).reply!.ok, true);
		const read = (await call({ cmd: "cars-read", project: "acme", secret: registered.secret })).reply!;
		assert.deepEqual([read.ok, read.cars], [true, []], String(read.error));
		hold.open();
		let seen = unread;
		while (!seen.ok) seen = (await call({ cmd: "asks-rows", session })).reply!; // the reading ends in its own time
		assert.deepEqual(seen.rows, []);
		hold = gate();
		skew = 60_000;
		const old = (await call({ cmd: "asks-rows", session })).reply!;
		assert.deepEqual([old.ok, old.rows, old.stopped], [true, [], undefined], String(old.error));
		assert.ok((old.ageMs as number) >= 60_000, `aged ${String(old.ageMs)} ms`);
	} finally {
		hold.open();
		await tw.close();
	}
});

/** A server that keeps its hello back on the first `late` connections, as one under load does. */
async function lateServer(t: TestContext, late: number) {
	const env = { HOME: root, PI_CODING_AGENT_DIR: join(root, "agent") }, stateDir = join(root, "agent", "straw-boss"), slot = slotOf(stateDir, env), path = endpointFor(slot), secret = "s".repeat(64), nonce = "ab".repeat(16), sockets = new Set<Socket>(), asked: string[] = [];
	let connections = 0;
	const server = createServer((conn) => {
		const n = ++connections;
		sockets.add(conn);
		conn.on("close", () => sockets.delete(conn)).on("error", () => {});
		let buffer = "";
		conn.setEncoding("utf8").on("data", (chunk: string) => {
			buffer += chunk;
			for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
				const frame = JSON.parse(buffer.slice(0, at)) as Record<string, string>;
				buffer = buffer.slice(at + 1);
				if (frame.cmd === "hello") n > late && conn.write(`${JSON.stringify({ ok: true, v: PROTOCOL, nonce, proof: proofOf(secret, "server", frame.nonce!, nonce) })}\n`);
				else if (frame.cmd === "auth") conn.write(`${JSON.stringify({ ok: true, pid: process.pid })}\n`);
				else (asked.push(frame.cmd!), conn.write(`${JSON.stringify({ ok: false, error: "refused by the server" })}\n`));
			}
		});
	});
	secretDir(slot.dir);
	await new Promise<void>((done) => server.listen(path, done));
	t.after(() => new Promise<void>((done) => { for (const s of sockets) s.destroy(); server.close(() => done()); }));
	writeRecord(slot, { pid: process.pid, started: "T", version: "0.44.0", herdr: slot.herdr, mode: "detached", desk: false, intercom: { transport: "default" }, log: fileOf(slot, "log"), socket: path, secret, intercomId: "sb-server-00000000" } as ServerRecord);
	return { env, stateDir, asked, connections: () => connections };
}
test("train_car and the guard ask a server whose hello comes late again, and send the request once; a poll that comes again by itself does not", async (t) => {
	const s = await lateServer(t, 3);
	assert.equal(await callServer(s.env, s.stateDir)({ cmd: "asks-rows", session: "main-1" }, 100), undefined);
	assert.equal(s.connections(), 1, "the poll asks once");
	assert.deepEqual(await callServer(s.env, s.stateDir, { load: () => 0, helloMs: 100 })({ cmd: "cars-check", secret: "x" }), { ok: false, error: "refused by the server" }, "the server's own refusal comes back as it is");
	assert.deepEqual([s.asked, s.connections()], [["cars-check"], 4]);
});
test("the link of a session's train_car and guard is the patient one", async (t) => {
	const s = await lateServer(t, 1), kit = { cfg: { env: s.env, server: {} }, guiDir: s.stateDir, pi: { on() {} }, me: () => "main-1", s: { at: { paneId: "wA:p1" } } } as unknown as Kit;
	await assert.rejects(carLink(kit, [], { load: () => 0, helloMs: 100 }).client.ensure(), /refused by the server/, "the server's word, not that it did not answer");
	assert.equal(s.connections(), 2);
});
test("nobody answered: a patient caller gets nothing, never an answer it could take for the server's", async (t) => {
	const s = await lateServer(t, Infinity);
	assert.equal(await callServer(s.env, s.stateDir, { load: () => 0, helloMs: 50, patienceMs: 400 })({ cmd: "cars-check", secret: "x" }), undefined);
	assert.deepEqual(s.asked, []);
	assert.ok(s.connections() > 1);
});

// --- the session's side (src/askrows.ts) ------------------------------------------------------------------------------------------------------------------------------------------------------------------------

test("one asks-rows of a session at a time, whoever asks: the next waits for the answer, then asks for itself; other requests are not held", async () => {
	const turn = rowsTurn(), gates = [gate(), gate(), gate()], sent: string[] = [];
	let n = 0;
	const send = async (r: Record<string, unknown>) => { sent.push(`${String(r.cmd)}${r.idle ? " idle" : ""}`); if (r.cmd === "asks-rows") await gates[n++]!.held; return { ok: true }; };
	const ask = inTurn(send, turn)!, poll = turn(() => send({ cmd: "asks-rows" }));
	await settle();
	const idle = ask({ cmd: "asks-rows", idle: true }, { start: "never" }), close = ask({ cmd: "asks-rows" }, { start: "never" });
	assert.deepEqual(await now(ask({ cmd: "watch-list" }, { start: "never" })), { ok: true });
	assert.deepEqual(sent, ["asks-rows", "watch-list"]);
	gates[0]!.open(); await poll; await settle();
	assert.deepEqual(sent, ["asks-rows", "watch-list", "asks-rows idle"]);
	gates[1]!.open(); await idle; await settle();
	assert.equal(sent.length, 4);
	gates[2]!.open(); await close;
	const failing = turn(async () => { throw new Error("no answer"); });
	await assert.rejects(failing);
	assert.equal(await turn(async () => "next"), "next", "a question that failed holds up nobody");
});

const row = (over: Partial<AskRowV1> = {}): AskRowV1 => ({ id: "Q1", subject: "Deploy?", asker: "docs", where: "Alpha", kind: "boss", since: 0, mine: true, ...over });
test("a close check takes an old reading for no proof that nothing waits, and names what it knows", () => {
	assert.deepEqual(openQuestions([], { ok: true, rows: [], ageMs: 9_999 }), []);
	assert.deepEqual(openQuestions([], { ok: true, rows: [row({ mine: false })] }), [], "a server that names no age read the net for the answer");
	assert.throws(() => openQuestions([], { ok: true, rows: [], ageMs: 10_000 }), /Cannot read open questions/);
	assert.throws(() => openQuestions([], undefined), /Cannot read open questions/);
	assert.throws(() => openQuestions([], { ok: false, unread: true }), /Cannot read open questions/);
	assert.deepEqual(openQuestions(["W1"], { ok: true, rows: [row({ wait: "W1", subject: "W1 (/boss wait): Look" }), row()] }), ["W1", "Deploy?"]);
	assert.deepEqual(openQuestions(["W1"], { ok: true, rows: [row()], ageMs: 60_000 }), ["W1", "Deploy?", "other questions (unreadable)"]);
	assert.deepEqual(openQuestions(["W1"], undefined), ["W1", "other questions (unreadable)"]);
});

test("two close checks of a session at once: the second asks the server only after the answer to the first", async () => {
	const world = new World(), held = gate();
	let asked = 0;
	const closes: unknown[] = [];
	try {
		const w = await parkRig(world);
		w.links.rows = async (r) => { asked++; closes.push(r.close); await held.held; };
		const both = Promise.allSettled([w.ask(), w.ask()]);
		while (!asked) await settle();
		await settle();
		assert.equal(asked, 1);
		held.open();
		await both;
		assert.ok(asked > 1, "the second asked for itself");
		assert.ok(closes.every((c) => c === true), "each says it is a close check, so the server waits for a reading that proves something");
	} finally { held.open(); await world.stopAll(); }
});

test("a main with a proper wait is not parked by itself on an old reading of its questions", async () => {
	const world = new World();
	try {
		assert.equal(await (await parkRig(world, "timer", 4, false, false, "old")).parks(31), false);
	} finally { await world.stopAll(); }
	const again = new World();
	try {
		assert.equal(await (await parkRig(again, "timer", 4)).parks(31), true, "on a new one it is");
	} finally { await again.stopAll(); }
});

test("rows of an old reading are shown with their age, and count as old for whoever acts on them", async () => {
	const probes: ((d: unknown) => void)[] = [], pi = { on: () => {}, events: { emit: () => {}, on: (_c: string, h: (d: unknown) => void) => (probes.push(h), () => {}) } };
	let reply: Record<string, unknown> = { ok: true, rows: [row({ since: 0 })], ageMs: 300_000 };
	const at = 1_000_000, make = (lang: "en" | "zh-TW") => registerAskRows({ pi: pi as never, me: () => "main-1", enabled: () => true, call: async () => reply as never, branch: () => [], lang: () => lang, now: () => at, every: 0 });
	const rows = make("en");
	assert.match(await rows.text(), /^As the net stood 5m ago[^\n]*\nQuestions waiting on you \(1\):/);
	assert.match(await make("zh-TW").text(), /^這是 5m 前/);
	assert.equal(rows.answered(), at - 300_000);
	const probe: { rows?: { rows: unknown[] } } = {};
	assert.equal(ASK_ROWS_EVENT, "straw-boss:ask-rows:v1");
	probes[0]!(probe);
	assert.equal(probe.rows!.rows.length, 1, "the boss still sees them");
	reply = { ok: false, unread: true, error: "x" };
	assert.match(await rows.text(), /has not read the net yet/);
	reply = { ok: true, rows: [], ageMs: 300 };
	assert.equal(await rows.text(), "No question waits on you.");
});
