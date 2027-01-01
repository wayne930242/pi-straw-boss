import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { boardCommand } from "../src/boardcmd.ts";
import { capDir, type Pressure, readDevice, writeDevice } from "../src/capacity.ts";
import { heavyGuard, registerHeavy, towerRun } from "../src/heavyguard.ts";
import { queueActivities } from "../src/queued.ts";
import { join as joinLine, start as startTurn } from "../src/lineops.ts";
import { lineOf } from "../src/lines.ts";
import { heavySlots } from "../src/heavy.ts";
import { heavyLines, type HeavyRequest, openTable, readHeavyConfig, serverLives, slotCountOf, slotsInForce, stateReadings } from "../src/heavyslots.ts";
import type { Tier } from "../src/priority.ts";
import { runHeavy } from "../src/server/heavycli.ts";
import { until } from "./tick-clock.ts";

// Heavy-job slots (docs/specs/2026-12-05-load-gate.md §4): one table of slots for the machine under `<state>/locks/heavy/`, sized from its cores and memory and shrunk by the pressure level; waiters in
// `orderKey` order with a 10-minute aging step; bypass for the boss's own turns and towers; liveness from heartbeats and `process.kill(pid, 0)`, never `ps`. The guard waits inside pi's `tool_call` for
// `bash` and rewrites a heavy `MonitorCreate` to `cli.mjs heavy run`. Generic names only: the apps are `api` and `web`.

/** A bash call's prefix without its holder id (SB_HEAVY_ID, random; tests/slotuse.test.ts checks it). */
const noId = (command: string) => command.replace(/ SB_HEAVY_ID=[0-9a-f]{16}\n/, "\n");
const ROOT = process.env.SB_TEST_ROOT!;
const MIN = 60_000;
const cleanup: (() => void)[] = [];
afterEach(() => { for (const fn of cleanup.splice(0).reverse()) try { fn(); } catch { /* best effort */ } });

interface World { base: string; dir: string; t: number; total: number; level: Pressure; logs: string[]; table: (over?: Partial<Parameters<typeof openTable>[0]>) => ReturnType<typeof openTable> }
function world(total = 3): World {
	const base = mkdtempSync(join(ROOT, "hs-"));
	cleanup.push(() => rmSync(base, { recursive: true, force: true }));
	const w: World = {
		base, dir: join(base, "locks", "heavy"), t: Date.parse("2026-12-05T08:00:00Z"), total, level: "green", logs: [],
		// A running server: the row is written now (`rowAt`), so only the wake rules read it otherwise.
		table: (over = {}) => openTable({ dir: w.dir, now: () => w.t, slots: () => ({ total: w.total, inForce: slotsInForce(w.total, w.level), level: w.level, rowAt: w.t }), log: (event, facts) => w.logs.push(`${event} ${JSON.stringify(facts)}`), ...over }),
	};
	return w;
}
const req = (name: string, tier: Tier = "normal", over: Partial<HeavyRequest> = {}): HeavyRequest => ({ session: `s-${name}`, name, label: `web ${name}`, class: "test", tier, head: "npm test", ...over });
const locks = (w: World) => (existsSync(w.dir) ? readdirSync(w.dir).filter((n) => /^\d+\.lock$/.test(n)).sort() : []);
const waits = (w: World) => (existsSync(join(w.dir, "wait")) ? readdirSync(join(w.dir, "wait")).filter((n) => n.endsWith(".json")) : []);
const fast = () => new Promise<void>((done) => setTimeout(done, 2));

// ---- how many slots

test("slots come from cores and memory: 14 cores and 48 GB give 3, 2 cores give 1, 64 cores and 512 GB give 8; capacity.heavySlots sets them, 0 turns them off", () => {
	assert.equal(heavySlots({}, 14, 48), 3);
	assert.equal(heavySlots({}, 2, 8), 1);
	assert.equal(heavySlots({}, 64, 512), 8);
	assert.equal(heavySlots({}, 14, 12), 1, "memory binds too");
	assert.equal(heavySlots({ heavySlots: 5 }, 14, 48), 5);
	assert.equal(heavySlots({ heavySlots: 0 }, 14, 48), 0);
	assert.equal(heavySlots({ heavySlots: "4" }, 14, 48), 3, "not a whole number: automatic");
	assert.deepEqual([slotsInForce(3, "green"), slotsInForce(3, "amber"), slotsInForce(3, "red"), slotsInForce(3, undefined), slotsInForce(1, "amber"), slotsInForce(0, "red")], [3, 2, 1, 3, 1, 0]);
	const w = world();
	writeFileSync(join(w.base, "config.json"), JSON.stringify({ capacity: { heavySlots: 2, heavy: { add: ["^\\./ci\\.sh"], skip: ["^make docs"] } } }));
	assert.deepEqual(readHeavyConfig(w.base, { cores: 14, memGiB: 48 }), { slots: 2, rules: { add: ["^\\./ci\\.sh"], skip: ["^make docs"] } });
	writeFileSync(join(w.base, "config.json"), "{ not json");
	assert.deepEqual(readHeavyConfig(w.base, { cores: 14, memGiB: 48 }), { slots: 3, rules: {} }, "an unreadable config is the hardware's figure");
});

test("the slots in force shrink at amber and red, and no holder is taken back", () => {
	const w = world(3), t = w.table();
	const held = ["a", "b", "c"].map((n) => t.ticket(req(n)).try().held!);
	assert.deepEqual(held.map((h) => h.k), [1, 2, 3]);
	w.level = "red";
	assert.deepEqual(t.look().count, { total: 3, inForce: 1, level: "red", rowAt: w.t });
	assert.equal(locks(w).length, 3, "the three holders keep running");
	const d = t.ticket(req("d"));
	assert.equal(d.try().held, undefined);
	held[0]!.release();
	held[1]!.release();
	assert.equal(d.try().held, undefined, "one holder fills the one slot in force at red");
	held[2]!.release();
	const got = d.try().held;
	assert.ok(got, "the last release lets it in");
	w.level = "amber";
	assert.equal(t.look().count.inForce, 2);
	assert.ok(t.ticket(req("e")).try().held, "amber has two");
	assert.equal(t.ticket(req("f")).try().held, undefined);
});

test("with 3 slots held a fourth request waits, in a file of its own, and takes the first freed slot", () => {
	const w = world(3), t = w.table();
	const held = ["a", "b", "c"].map((n) => t.ticket(req(n)).try().held!);
	const d = t.ticket(req("d"));
	const first = d.try();
	assert.equal(first.held, undefined);
	assert.deepEqual(first.held === undefined && !first.off && [first.place, first.waiting, first.free, first.ahead], [1, 1, 0, ["a", "b", "c"]]);
	assert.deepEqual(waits(w), [`${d.id}.json`]);
	held[1]!.release();
	const got = d.try().held;
	assert.equal(got?.k, 2, "the freed slot");
	assert.deepEqual(waits(w), [], "a waiter that took a slot leaves the queue");
	assert.ok(w.logs.some((l) => l.startsWith("heavy-taken ") && l.includes('"slot":2') && l.includes('"tier":"normal"') && l.includes('"level":"green"')));
	got!.release();
	assert.ok(w.logs.some((l) => l.startsWith("heavy-released ") && l.includes('"slot":2')));
});

test("order: a high waiter goes before an older normal one, and a normal waiter 25 minutes old before a fresh high one", () => {
	const w = world(1), t = w.table();
	const x = t.ticket(req("x")).try().held!;
	const normal = t.ticket(req("n", "normal"));
	normal.try();
	for (let m = 0; m < 5; m += 1) (w.t += MIN, x.beat(), normal.try()); // a live waiter refreshes its file at each look (and one 5 minutes apart would be a wake)
	const high = t.ticket(req("h", "high"));
	const h = high.try();
	assert.deepEqual(h.held === undefined && !h.off && [h.place, h.waiting], [1, 2], "the high one is first in line");
	x.release();
	assert.equal(normal.try().held, undefined, "the older normal waits behind it");
	high.try().held!.release();
	normal.try().held!.release();

	const w2 = world(1), t2 = w2.table();
	const y = t2.ticket(req("y")).try().held!;
	const old = t2.ticket(req("old", "normal"));
	old.try();
	for (let m = 0; m < 25; m += 1) (w2.t += MIN, y.beat(), old.try()); // both stay alive: their files are refreshed as their processes would
	const fresh = t2.ticket(req("fresh", "high"));
	const f = fresh.try();
	assert.deepEqual(f.held === undefined && !f.off && f.place, 2, "25 minutes of aging put the normal one first");
	y.release();
	assert.equal(fresh.try().held, undefined);
	assert.ok(old.try().held);
});

test("an urgent request goes first in line but waits for the next free slot", () => {
	const w = world(1), t = w.table();
	const x = t.ticket(req("x")).try().held!;
	const high = t.ticket(req("h", "high"));
	high.try();
	const urgent = t.ticket(req("u", "urgent"));
	const u = urgent.try();
	assert.deepEqual(u.held === undefined && !u.off && u.place, 1, "first in line");
	assert.equal(locks(w).length, 1, "no bypass");
	x.release();
	assert.equal(high.try().held, undefined);
	assert.ok(urgent.try().held);
});

test("a boss-turn command and a tower command bypass the line, run at once with every slot taken, and count as holders", () => {
	const w = world(1), t = w.table();
	const x = t.ticket(req("x")).try().held!;
	const boss = t.ticket(req("boss", "normal", { bypass: "boss" })).try().held;
	const tower = t.ticket(req("tower", "normal", { bypass: "tower" })).try().held;
	assert.ok(boss && tower, "both run at once");
	assert.equal(t.look().holders.length, 3, "and both count");
	assert.deepEqual(waits(w), [], "a bypass never queues");
	const n = t.ticket(req("n"));
	x.release();
	assert.equal(n.try().held, undefined, "background work waits behind them");
	boss.release();
	assert.equal(n.try().held, undefined);
	tower.release();
	assert.ok(n.try().held);
	assert.ok(w.logs.some((l) => l.startsWith("heavy-bypass ") && l.includes('"why":"boss"')));
	assert.ok(w.logs.some((l) => l.startsWith("heavy-bypass ") && l.includes('"why":"tower"')));
});

/** Counts every child_process call while it is installed. */
function spawnSpy() {
	const cp = createRequire(import.meta.url)("node:child_process") as Record<string, (...a: unknown[]) => unknown>;
	const names = ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"], real = Object.fromEntries(names.map((n) => [n, cp[n]!]));
	let calls = 0;
	for (const n of names) cp[n] = (...a: unknown[]) => (calls++, real[n]!(...a));
	syncBuiltinESMExports();
	return { calls: () => calls, restore: () => (Object.assign(cp, real), syncBuiltinESMExports()) };
}

test("a holder whose pid is gone or whose file is over 3 minutes old is freed, a live fresh one is kept, and no ps is spawned", () => {
	const w = world(3), t = w.table({ now: Date.now, slots: () => ({ total: 3, inForce: 3, level: "green", rowAt: Date.now() }) }); // a server that writes its row: the stalled holder is no sleep
	const gone = spawnSync(process.execPath, ["-e", ""]).pid;
	mkdirSync(w.dir, { recursive: true });
	const body = (name: string, pid: number) => JSON.stringify({ v: 1, id: name.padEnd(16, "0").slice(0, 16), pid, session: `s-${name}`, name, label: `api ${name}`, class: "build", tier: "normal", head: "dotnet build", since: new Date().toISOString() });
	writeFileSync(join(w.dir, "1.lock"), body("gone", gone));
	writeFileSync(join(w.dir, "2.lock"), body("stalled", process.pid));
	const old = (Date.now() - 4 * MIN) / 1000;
	utimesSync(join(w.dir, "2.lock"), old, old);
	writeFileSync(join(w.dir, "3.lock"), body("live", process.pid));
	const spy = spawnSpy();
	try {
		assert.deepEqual(t.look().holders.map((h) => h.name), ["live"], "only the live, fresh holder counts");
		assert.equal(t.ticket(req("n")).try().held?.k, 1);
		assert.equal(t.ticket(req("m")).try().held?.k, 2);
		assert.equal(t.ticket(req("o")).try().held, undefined, "the live holder still fills its slot");
		assert.equal(spy.calls(), 0, "no process spawned to judge liveness");
	} finally {
		spy.restore();
	}
});

test("a holder whose file was taken over while it stalled logs heavy-lost and keeps running; its release leaves the new holder alone", () => {
	const w = world(1), t = w.table();
	const a = t.ticket(req("a")).try().held!;
	w.t += 4 * MIN; // a's heartbeat did not come: its file is stale
	const b = t.ticket(req("b")).try().held!;
	assert.equal(b.k, 1, "the stale slot is taken over");
	a.beat();
	assert.ok(w.logs.some((l) => l.startsWith("heavy-lost ") && l.includes('"why":"taken"')));
	a.release();
	assert.equal(JSON.parse(readFileSync(join(w.dir, "1.lock"), "utf8")).name, "b", "a's release does not remove b's file");
	b.release();
});

test("a holder that lost its slot takes it back at a later beat once that slot is free, and counts again (review F009)", () => {
	const w = world(1), t = w.table();
	const a = t.ticket(req("a")).try().held!;
	w.t += 4 * MIN;
	const b = t.ticket(req("b")).try().held!;
	a.beat();
	assert.ok(w.logs.some((l) => l.startsWith("heavy-lost ") && l.includes('"why":"taken"')));
	a.beat();
	assert.equal(JSON.parse(readFileSync(join(w.dir, "1.lock"), "utf8")).name, "b", "held by another: still lost");
	b.release();
	a.beat();
	assert.equal(JSON.parse(readFileSync(join(w.dir, "1.lock"), "utf8")).name, "a", "free: taken back");
	assert.ok(w.logs.some((l) => l.startsWith("heavy-retaken ") && l.includes('"slot":1')));
	w.t += 60_000; // past the wake a's late beat marked
	a.beat();
	assert.equal(t.ticket(req("c")).try().held, undefined, "it counts again");
	a.release();
	assert.deepEqual(locks(w), [], "its release removes the file it took back");
});

// ---- wake safety (docs/specs/2026-12-09-load-allocation.md §4, W1): a look over 60 s past its 2.5 s interval means its process slept or stood still; for 60 s it evicts nothing and takes nothing

/** Looks again every 2 s for `ms` (no beat comes from the holders), and returns the last attempt. */
function lookFor(w: World, ticket: ReturnType<ReturnType<typeof openTable>["ticket"]>, ms: number) {
	let a = ticket.try();
	for (let passed = 0; passed < ms; passed += 2_000) (w.t += 2_000), (a = ticket.try());
	return a;
}

test("after a 50-minute sleep the first look evicts none of three holders with hour-old files; once 60 s pass without their beats they are evicted and the waiter takes a slot; no process spawned", () => {
	const w = world(3), t = w.table();
	const held = ["a", "b", "c"].map((n) => t.ticket(req(n)).try().held!);
	const d = t.ticket(req("d"));
	assert.equal(d.try().held, undefined);
	const spy = spawnSpy();
	try {
		w.t += 50 * MIN; // the machine slept: no heartbeat came
		const first = d.try();
		assert.equal(first.held, undefined);
		assert.deepEqual(locks(w), ["1.lock", "2.lock", "3.lock"], "no holder is evicted at the wake");
		assert.deepEqual(!first.held && !first.off && [first.holders.length, first.ahead], [3, ["a", "b", "c"]], "a live pid still counts while its file is old");
		assert.ok(w.logs.some((l) => l.startsWith("heavy-wake ") && l.includes(`"id":"${d.id}"`)), "the wake is logged");
		assert.equal(lookFor(w, d, 58_000).held, undefined, "nothing for 58 s");
		assert.equal(locks(w).length, 3);
		assert.equal(w.logs.filter((l) => l.startsWith("heavy-lost ")).length, 0);
		w.t += 2_000;
		assert.equal(d.try().held?.k, 1, "60 s without a beat: evicted, and the waiter takes the first slot");
		assert.equal(w.logs.filter((l) => l.startsWith("heavy-lost ") && l.includes('"why":"stale"')).length, 3);
		assert.equal(spy.calls(), 0, "no process spawned");
	} finally {
		spy.restore();
		for (const h of held) h.release();
	}
});

test("holders that beat within the wake's minute keep their slots after it", () => {
	const w = world(2), t = w.table();
	const held = ["a", "b"].map((n) => t.ticket(req(n)).try().held!);
	const d = t.ticket(req("d"));
	d.try();
	w.t += 50 * MIN;
	assert.equal(d.try().held, undefined);
	w.t += 10_000;
	for (const h of held) h.beat(); // their timers fire at the wake
	assert.equal(lookFor(w, d, 60_000).held, undefined, "both live, both kept");
	assert.equal(locks(w).length, 2);
	assert.equal(w.logs.filter((l) => l.startsWith("heavy-lost ")).length, 0);
	for (const h of held) h.release();
});

test("a device row 50 minutes old that says red keeps 1 slot in force through the wake's minute (it read green, 3); after it, with no server, a stale row reads green again; a row 7 hours old reads green", () => {
	const w = world(3), board = capDir(join(w.base, "board"));
	writeFileSync(join(w.base, "config.json"), JSON.stringify({ capacity: { heavySlots: 3 } }));
	const row = (pressure: Pressure) => writeDevice(board, { v: 1, at: w.t, points: 0, load1: 40, cores: 14, pressure, ready: 0, open: 0, unattended: false, mains: [] });
	const t = w.table({ slots: (rowMs?: number) => slotCountOf(w.base, w.t, rowMs) });
	row("red");
	const x = t.ticket(req("x")).try().held!;
	const d = t.ticket(req("d"));
	const before = d.try();
	const seen = (a: ReturnType<typeof d.try>) => !a.held && !a.off && [a.count.total, a.count.inForce, a.count.level];
	assert.deepEqual(seen(before), [3, 1, "red"]);
	w.t += 50 * MIN;
	assert.equal(readDevice(board, w.t), undefined, "a row over 5 minutes old is no reading");
	assert.equal(readDevice(board, w.t, 6 * 60 * MIN)?.pressure, "red", "under an age limit of 6 h it is");
	const woke = d.try();
	assert.deepEqual(seen(woke), [3, 1, "red"], "the level it carries, not green");
	x.beat();
	const late = lookFor(w, d, 58_000);
	assert.deepEqual(seen(late), [3, 1, "red"]);
	w.t += 2_000;
	x.beat();
	assert.equal(d.try().held?.k, 2, "the wake's minute over, with no live server to renew the row it reads green (fail open)");
	x.release();

	const w7 = world(3), board7 = capDir(join(w7.base, "board"));
	writeFileSync(join(w7.base, "config.json"), JSON.stringify({ capacity: { heavySlots: 3 } }));
	writeDevice(board7, { v: 1, at: w7.t, points: 0, load1: 40, cores: 14, pressure: "red", ready: 0, open: 0, unattended: false, mains: [] });
	const t7 = w7.table({ slots: (rowMs?: number) => slotCountOf(w7.base, w7.t, rowMs) });
	const y = t7.ticket(req("y")).try().held!;
	const e = t7.ticket(req("e"));
	e.try();
	w7.t += 7 * 60 * MIN;
	const seven = e.try();
	assert.deepEqual(!seven.held && !seven.off && seven.count, { total: 3, inForce: 3, level: "green" }, "7 hours old: green, no row");
	assert.equal(seven.held, undefined, "and still nothing taken in the wake's minute");
	y.release();
});

test("a waiter after a jump takes nothing for 60 s though a slot is free, nor does a new request of the same process; a boss-turn command still runs at once", () => {
	const w = world(1), t = w.table();
	const x = t.ticket(req("x")).try().held!;
	const d = t.ticket(req("d"));
	d.try();
	w.t += 50 * MIN;
	x.release(); // its run ended at the wake
	assert.equal(d.try().held, undefined, "the slot is free, but this process just woke");
	const e = t.ticket(req("e", "urgent"));
	assert.equal(e.try().held, undefined, "a request new to this process waits out the minute too");
	const boss = t.ticket(req("boss", "normal", { bypass: "boss" })).try().held;
	assert.ok(boss, "the boss's own turn passes the line as ever");
	boss.release();
	w.t += 30_000;
	assert.equal(d.try().held, undefined);
	assert.equal(e.try().held, undefined);
	w.t += 30_000;
	assert.ok(e.try().held, "60 s on, the first in line takes it");
	assert.equal(d.try().held, undefined);
});

test("only a looker's own gap counts: a request after an hour with no wait takes at once, and a look 1 min after the last is no wake", () => {
	const w = world(1), t = w.table();
	t.ticket(req("a")).try().held!.release();
	w.t += 60 * MIN;
	const b = t.ticket(req("b")).try().held;
	assert.ok(b, "an idle hour is no sleep");
	const c = t.ticket(req("c"));
	c.try();
	w.t += MIN;
	b.beat();
	b.release();
	assert.ok(c.try().held, "60 s apart is within the 62.5 s a look may take");
	assert.equal(w.logs.filter((l) => l.startsWith("heavy-wake ")).length, 0);
});

test("a stall the wall clock hides (it was set back) counts by the monotonic gap", () => {
	const w = world(1);
	let mono = 0;
	const t = w.table({ mono: () => mono });
	const x = t.ticket(req("x")).try().held!;
	const d = t.ticket(req("d"));
	d.try();
	mono += 5 * MIN; // the process stood still 5 minutes, and the wall clock was set back as much
	x.release();
	assert.equal(d.try().held, undefined);
	assert.ok(w.logs.some((l) => l.startsWith("heavy-wake ")));
	mono += 60_000;
	w.t += 60_000;
	assert.ok(d.try().held);
});

// The wake is the machine's (review F001): a mark in the table's folder, written by a waiter's late look, a holder's late beat, or a first look that finds a live holder's file and the device row
// both old; any process's look within a minute of it is in the wake. One table per process, as heavyguard (per pi), heavy run (per process) and the train gate (per step) make them.

test("a waiter's late look marks the wake for every process: a fresh requester of another process takes and evicts nothing in its minute (review F001)", () => {
	const w = world(3);
	w.level = "red";
	const h = w.table().ticket(req("h")).try().held!;
	const waiter = w.table().ticket(req("w"));
	assert.equal(waiter.try().held, undefined);
	w.t += 50 * MIN;
	assert.equal(waiter.try().held, undefined);
	const fresh = w.table().ticket(req("train", "high")).try();
	assert.equal(fresh.held, undefined, "a train gate step, a new heavy run, a pi that did not wait across the sleep: none takes");
	assert.deepEqual([locks(w), w.logs.filter((l) => l.startsWith("heavy-lost "))], [["1.lock"], []], "and none evicts the holder");
	h.beat(); // its timer fires at the wake, and then every 30 s
	for (let i = 0; i < 2; i++) (w.t += 30_000, h.beat());
	assert.equal(w.table().ticket(req("late")).try().held, undefined, "the minute over, the live holder still fills the one slot at red");
	h.release();
});

test("a holder's beat that comes over 90 s late marks the wake: a fresh requester waits a minute though slots are free (review F001)", () => {
	const w = world(3);
	const h = w.table().ticket(req("h")).try().held!;
	w.t += 50 * MIN;
	h.beat(); // its timer fires at the wake
	assert.ok(w.logs.some((l) => l.startsWith("heavy-wake ") && l.includes('"why":"beat"')));
	const fresh = w.table().ticket(req("n"));
	assert.equal(fresh.try().held, undefined, "two slots free, but the machine just woke");
	assert.equal(lookFor(w, fresh, 58_000).held, undefined);
	w.t += 2_000;
	h.beat();
	assert.equal(fresh.try().held?.k, 2, "its minute over");
	h.release();
});

test("a first look that finds the device row over 5 minutes old marks the wake, so a live holder's old file is not evicted; with a fresh row it is a stall and is evicted; a gone server gives one quiet minute (review F001, F003)", () => {
	const w = world(3), board = capDir(join(w.base, "board")), proc = () => w.table({ slots: (rowMs?: number) => slotCountOf(w.base, w.t, rowMs) });
	writeFileSync(join(w.base, "config.json"), JSON.stringify({ capacity: { heavySlots: 3 } }));
	const row = (pressure: Pressure) => writeDevice(board, { v: 1, at: w.t, points: 0, load1: 40, cores: 14, pressure, ready: 0, open: 0, unattended: false, mains: [] });
	row("red");
	const h = proc().ticket(req("h")).try().held!;
	w.t += 50 * MIN; // nobody waited across the sleep, and nobody beat yet
	const fresh = proc().ticket(req("train", "high"));
	const first = fresh.try();
	assert.equal(first.held, undefined);
	assert.deepEqual(!first.held && !first.off && [first.count.level, first.count.inForce, first.holders.map((x) => x.name)], ["red", 1, ["h"]], "the row's level, and the holder counts");
	assert.deepEqual(locks(w), ["1.lock"]);
	assert.ok(w.logs.some((l) => l.startsWith("heavy-wake ") && l.includes('"why":"row"')));
	w.t += 60_000; // the server is gone: it wrote no row, and nobody beat
	const after = proc().ticket(req("after")).try();
	assert.equal(after.held?.k, 1, "a mark newer than the row is not made again: the stale holder is evicted and the slot taken at green");
	after.held?.release();
	h.release();

	const s = world(3), stalled = s.table().ticket(req("s")).try().held!;
	s.level = "red";
	s.t += 4 * MIN; // the server wrote this minute (the world's row is fresh): the holder stood still alone
	assert.equal(s.table().ticket(req("n")).try().held?.k, 1, "a stall with a fresh row is evicted as before");
	assert.equal(s.logs.filter((l) => l.startsWith("heavy-wake ")).length, 0);
	stalled.release();
});

/** A red row, a holder, and a waiter that looked before a 50-minute sleep and once after it; `writer` says whether the server that writes the row lives. */
function slept(writer: () => boolean) {
	const w = world(3), board = capDir(join(w.base, "board"));
	writeFileSync(join(w.base, "config.json"), JSON.stringify({ capacity: { heavySlots: 3 } }));
	const row = (pressure: Pressure) => writeDevice(board, { v: 1, at: w.t, points: 0, load1: 40, cores: 14, pressure, ready: 0, open: 0, unattended: false, mains: [] });
	row("red");
	const t = w.table({ slots: (rowMs?: number) => slotCountOf(w.base, w.t, rowMs), writer });
	const x = t.ticket(req("x")).try().held!, d = t.ticket(req("d"));
	d.try();
	w.t += 50 * MIN;
	assert.equal(d.try().held, undefined);
	/** Looks every 2 s for `ms`, the holder beating every 30 s as its timer does; the last attempt. */
	const wait = (ms: number) => {
		let a = d.try();
		for (let p = 2_000; p <= ms; p += 2_000) (w.t += 2_000, p % 30_000 === 0 && x.beat(), (a = d.try()));
		return a;
	};
	x.beat();
	return { w, row, x, d, wait };
}
const levelOf = (a: ReturnType<ReturnType<ReturnType<typeof openTable>["ticket"]>["try"]>) => !a.held && !a.off && [a.count.inForce, a.count.level];

test("the wake outlasts its minute while the server lives and has written no row since the mark, ends at the row it writes, and lasts 5 minutes at most; a gone server's ends at its minute (review F002)", () => {
	const live = slept(() => true);
	const minute = live.wait(60_000);
	assert.deepEqual([minute.held, levelOf(minute)], [undefined, [1, "red"]], "a minute on, no new row: still the wake, still red");
	live.w.t += 10_000;
	live.row("amber"); // the server's first row after the wake
	assert.equal(live.d.try().held?.k, 2, "its row ends the wake: amber, 2 in force, one held");
	live.x.release();

	const stuck = slept(() => true);
	assert.deepEqual(levelOf(stuck.wait(298_000)), [1, "red"], "4 min 58 s: still the wake");
	stuck.w.t += 2_000;
	assert.equal(stuck.d.try().held?.k, 2, "5 minutes after the mark the wake ends, and the old row reads green");
	stuck.x.release();

	const gone = slept(() => false);
	assert.equal(gone.wait(58_000).held, undefined);
	gone.w.t += 2_000;
	assert.equal(gone.d.try().held?.k, 2, "no server to write a row: the wake ends at its minute, green (fail open)");
	gone.x.release();
});

test("a first look that finds the device row between 5 minutes and 6 hours old marks the wake with nothing held or waiting across the sleep, once per row; a missing row marks nothing (review F003)", () => {
	const w = world(3), board = capDir(join(w.base, "board")), proc = () => w.table({ slots: (rowMs?: number) => slotCountOf(w.base, w.t, rowMs), writer: () => true });
	writeFileSync(join(w.base, "config.json"), JSON.stringify({ capacity: { heavySlots: 3 } }));
	const row = (pressure: Pressure) => writeDevice(board, { v: 1, at: w.t, points: 0, load1: 40, cores: 14, pressure, ready: 0, open: 0, unattended: false, mains: [] });
	row("red");
	w.t += 50 * MIN; // nothing held, nothing waiting across the sleep
	const fresh = ["a", "b", "c"].map((n) => { w.t += 3_000; const t = proc().ticket(req(n)); return { t, a: t.try() }; });
	assert.deepEqual(fresh.map((f) => f.a.held), [undefined, undefined, undefined], "none takes at the old row's green");
	assert.deepEqual(fresh.map((f) => levelOf(f.a)), [[1, "red"], [1, "red"], [1, "red"]], "the row's own level");
	assert.equal(w.logs.filter((l) => l.startsWith("heavy-wake ") && l.includes('"why":"row"')).length, 1, "marked once: not again over a mark newer than the row");
	for (let s = 0; s < 30; s++) (w.t += 2_000, fresh.forEach((f) => assert.equal(f.t.try().held, undefined))); // they look every 2 s: still the wake, the server lives and wrote no row
	row("red"); // the server's first row after the wake
	assert.deepEqual(fresh.map((f) => f.t.try().held?.k), [1, undefined, undefined], "its row ends the wake: red, one in force");

	const m = world(3);
	writeFileSync(join(m.base, "config.json"), JSON.stringify({ capacity: { heavySlots: 3 } }));
	assert.equal(m.table({ slots: (rowMs?: number) => slotCountOf(m.base, m.t, rowMs), writer: () => true }).ticket(req("n")).try().held?.k, 1, "no row at all: no wake, green");
	assert.equal(m.logs.filter((l) => l.startsWith("heavy-wake ")).length, 0);
});

test("a clock stepped back after the mark keeps the wake: a mark up to a minute ahead is the wake's start (review F004)", () => {
	const w = world(1), t = w.table();
	const x = t.ticket(req("x")).try().held!, d = t.ticket(req("d"));
	d.try();
	w.t += 50 * MIN;
	assert.equal(d.try().held, undefined); // marks the wake now
	w.t -= 1_000; // the wall clock is stepped back a second
	const n = w.table().ticket(req("n", "urgent")).try();
	assert.deepEqual([n.held, locks(w), w.logs.filter((l) => l.startsWith("heavy-lost "))], [undefined, ["1.lock"], []], "in the wake: x's old file is not evicted and nothing is taken");
	x.release();
});

test("a mark over a minute ahead of the clock is no wake, and a wake found now overwrites it (review F004)", () => {
	const w = world(1), t = w.table();
	const x = t.ticket(req("x")).try().held!, d = t.ticket(req("d"));
	d.try();
	w.t += 50 * MIN;
	const ahead = (w.t + 10 * MIN) / 1000;
	writeFileSync(join(w.dir, "wake"), "");
	utimesSync(join(w.dir, "wake"), ahead, ahead); // a mark left by a clock that ran 10 minutes fast
	x.release(); // its run ended at the wake
	assert.equal(d.try().held, undefined, "d's late look marks the wake now, over the mark ahead");
	assert.equal(lookFor(w, d, 58_000).held, undefined);
	w.t += 2_000;
	assert.equal(d.try().held?.k, 1, "and it ends a minute later, not 10 minutes later");
});

test("the server that writes the row lives while its record's pid does: no record, a gone pid, or a broken file is no server; read with no process spawned (review F002)", () => {
	const w = world(), record = join(w.base, "server.json"), gone = spawnSync(process.execPath, ["-e", ""]).pid;
	const spy = spawnSpy();
	try {
		assert.equal(serverLives(w.base), false, "no record");
		writeFileSync(record, JSON.stringify({ pid: process.pid, socket: "/s", secret: "x" }), { mode: 0o600 });
		assert.deepEqual([serverLives(w.base), stateReadings(w.base, () => w.t).writer()], [true, true]);
		writeFileSync(record, JSON.stringify({ pid: gone, socket: "/s", secret: "x" }), { mode: 0o600 });
		assert.equal(serverLives(w.base), false, "its pid is gone");
		writeFileSync(record, "{ not json", { mode: 0o600 });
		assert.equal(serverLives(w.base), false);
		assert.equal(spy.calls(), 0);
	} finally {
		spy.restore();
	}
});

test("slots turned off while requests wait let them through with no slot, their waiter files gone (review F003)", async () => {
	const w = world(1), t = w.table();
	t.ticket(req("x")).try().held!;
	const n = t.ticket(req("n"));
	assert.equal(n.try().held, undefined);
	w.total = 0;
	const a = n.try();
	assert.deepEqual([a.held, a.off], [undefined, true]);
	assert.deepEqual(waits(w), [], "the waiter left");
	assert.deepEqual(locks(w), ["1.lock"], "it took nothing");
	assert.equal(t.ticket(req("boss", "normal", { bypass: "boss" })).try().off, true, "a bypass takes none either");
	w.total = 1;
	let looks = 0;
	const taking = t.take(req("m"), { sleep: fast, onWait: () => looks++ });
	await until(() => looks > 0, "the wait");
	w.total = 0;
	assert.equal(await taking, undefined, "take ends");
	assert.deepEqual(waits(w), []);
});

test("Escape during a wait removes the waiter", async () => {
	const w = world(1), t = w.table();
	t.ticket(req("x")).try().held!;
	const stop = new AbortController();
	let looks = 0;
	const taking = t.take(req("n"), { sleep: fast, signal: stop.signal, onWait: () => looks++ });
	await until(() => looks > 0 && waits(w).length === 1, "the waiter's file");
	stop.abort();
	assert.equal(await taking, undefined);
	assert.deepEqual(waits(w), []);
	assert.equal(locks(w).length, 1);
});

test("a clock rollback after a heartbeat cannot shorten reported held time below measured awake time", () => {
	const w = world();
	let mono = 0, released: Record<string, unknown> | undefined;
	const h = w.table({ mono: () => mono, log: (event, facts) => { if (event === "heavy-released") released = facts; } }).ticket(req("holder")).try().held!;
	w.t += 30_000; mono += 30_000; h.beat();
	w.t -= 1_000; h.release();
	assert.deepEqual([released?.heldMs, released?.awakeMs], [30_000, 30_000]);
});

test("the board line names the holders, how long they have held, and the waiters", () => {
	const w = world(3), t = w.table();
	const a = t.ticket(req("web-test", "normal", { label: "web vitest" })).try().held!;
	for (let m = 0; m < 2; m++) (w.t += MIN, a.beat()); // a beat 2 minutes late would mark a wake
	const b = t.ticket(req("train web #4", "high", { label: "train web #4", name: "" })).try().held!;
	for (let m = 0; m < 2; m++) (w.t += MIN, a.beat(), b.beat());
	t.ticket(req("api-build", "normal", { label: "api dotnet build" })).try();
	t.ticket(req("late")).try();
	t.ticket(req("later")).try();
	assert.deepEqual(heavyLines(t.look(), w.t), ["heavy 3/3: web vitest (web-test, 4 min) · train web #4 (2 min) · api dotnet build (api-build, 0 min) · 2 waiting"]);
	assert.deepEqual(heavyLines(world().table().look(), w.t), [], "nothing held, nothing shown");
});

test("/boss board prints the heavy line of the state folder's table, sized from its config", () => {
	const w = world(3);
	writeFileSync(join(w.base, "config.json"), JSON.stringify({ capacity: { heavySlots: 3 } }));
	const board = (now: number) => boardCommand({ dir: join(w.base, "board"), now, net: { sessions: [], ps: [] } });
	assert.doesNotMatch(board(w.t), /^heavy /m, "nothing held, no line");
	const held = w.table().ticket(req("web-test", "normal", { label: "web vitest" })).try().held!;
	assert.match(board(w.t + 2 * MIN), /^heavy 1\/3: web vitest \(web-test, 2 min\)$/m);
	held.release();
});

// ---- the guard in a session

interface Fired { reason?: string; block?: boolean; content?: { type: string; text?: string }[]; structuredContent?: unknown }
function fakePi() {
	const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
	return {
		on(event: string, handler: (event: unknown, ctx: unknown) => unknown) { handlers.set(event, [...(handlers.get(event) ?? []), handler]); },
		getSessionName: () => "web-test",
		async fire(event: string, payload: Record<string, unknown>, ctx: unknown): Promise<Fired | undefined> {
			let out: Fired | undefined;
			for (const h of handlers.get(event) ?? []) out = ((await h({ type: event, ...payload }, ctx)) as Fired | undefined) ?? out;
			return out;
		},
	};
}
const ctxOf = (statuses: (string | undefined)[] = [], signal?: AbortSignal) => ({ cwd: "/work/web", signal, hasUI: true, ui: { setStatus: (key: string, text: string | undefined) => key === "sb-heavy" && statuses.push(text) }, sessionManager: { getSessionId: () => "sess-1" } });
/** A guard with the job threads off (`capacity.jobThreads: 0`), so no level caps: tests/heavycaps.test.ts has them. */
function guard(w: World, o: { env?: NodeJS.ProcessEnv; boss?: () => boolean; tower?: () => boolean; sleep?: (ms: number) => Promise<void> } = {}, pi = fakePi()) {
	heavyGuard(pi as never, { env: o.env ?? {}, stateDir: w.base, table: w.table(), config: () => ({ slots: w.total, rules: {} }), bossTurn: o.boss ?? (() => false), tower: o.tower ?? (() => false), now: () => w.t, sleep: o.sleep ?? fast, node: "/node", cli: "/cli.mjs", threads: () => 0 });
	return pi;
}
/** Moves the clock `ms` in steps of at most 48 s, each after a look of the waiting call (`looks` counts them) and followed by `beat`: a wait the waiter saw pass, never a wake. */
async function pass(w: World, ms: number, looks: () => number, beat: () => void) {
	for (let left = ms; left > 0; left -= 48_000) {
		const seen = looks();
		await until(() => looks() > seen, "a look");
		w.t += Math.min(48_000, left);
		beat();
	}
}
const result = (pi: ReturnType<typeof fakePi>, id: string, input: Record<string, unknown>) => pi.fire("tool_result", { toolName: "bash", toolCallId: id, input, content: [{ type: "text", text: "ok" }], isError: false }, ctxOf());

test("bash and MonitorCreate detect scripts relative to the session directory", async () => {
	const w = world(1), pi = guard(w), ctx = { ...ctxOf(), cwd: w.base };
	writeFileSync(join(w.base, "x.sh"), "npm test");
	for (const command of ["sh x.sh", "./x.sh", `bash '${join(w.base, "x.sh")}'`]) {
		for (const toolName of ["bash", "MonitorCreate"]) {
			const input = { command };
			await pi.fire("tool_call", { toolName, toolCallId: "script", input }, ctx);
			assert.match(input.command, toolName === "bash" ? /^export SB_HEAVY_HELD=/ : / heavy run --class test /);
			await result(pi, "script", input);
		}
	}
});

test("bash yields at two minutes or on user input; only its session's matching monitor resumes its place once", async () => {
	for (const cause of ["timeout", "interactive", "rpc", "expired"]) {
		const w = world(1), table = w.table(), start = w.t, x = table.ticket(req("x")).try().held!;
		const pi = guard(w, { env: { PI_SUBAGENT_ID: "child" } }), statuses: (string | undefined)[] = [], input = { command: "npm test" };
		const call = pi.fire("tool_call", { toolName: "bash", toolCallId: "b", input }, ctxOf(statuses));
		await until(() => statuses.length > 0, "waiting");
		await pi.fire("input", { source: "extension" }, ctxOf());
		await pass(w, cause === "timeout" || cause === "expired" ? 2 * MIN : 1000, () => statuses.length, () => x.beat());
		if (cause === "interactive" || cause === "rpc") await pi.fire("input", { source: cause }, ctxOf());
		await until(() => statuses.at(-1) === undefined, "the session is free without a slot");
		const refused = await call;
		assert.equal(refused?.block, true);
		assert.match(refused!.reason!, /not run.*1st of 1.*MonitorCreate.*10 min/);
		assert.equal(input.command, "npm test");
		assert.equal(waits(w).length, 0);
		w.t += cause === "expired" ? 10 * MIN + 1 : 1000;
		x.beat();
		const resume = async (session: string, command: string) => {
			let queued: number | undefined, stop = () => {};
			await runHeavy(["run", "--class", "test", "--tier", "normal", "--session", session, "--", "sh", "-c", command], { stateDir: w.base, env: {}, out: () => {}, err: () => {}, table, now: () => w.t, signals: f => { stop = () => f("SIGTERM"); }, sleep: async () => { queued = table.look().waiters[0]?.queuedAt; stop(); } });
			return queued;
		};
		assert.equal(await resume("another", "npm test"), w.t);
		assert.equal(await resume("sess-1", "npm test --silent"), w.t);
		assert.equal(await resume("sess-1", "npm test"), cause === "expired" ? w.t : start);
		assert.equal(await resume("sess-1", "npm test"), w.t);
		x.release();
	}
});

/** A session whose calls wait behind a held slot: `run` moves the clock 20 s for each sleep, so a call that only looks adds nothing, until they end, and gives the seconds that took. */
function behind(tools?: string[]) {
	const w = world(1), table = w.table(), x = table.ticket(req("x")).try().held!, pi = Object.assign(fakePi(), tools && { getActiveTools: () => tools }), statuses: (string | undefined)[] = [];
	let sleeps = 0;
	guard(w, { sleep: (ms) => { if (ms > 0) sleeps++; return fast(); } }, pi);
	const bash = (id: string, command = "npm test") => pi.fire("tool_call", { toolName: "bash", toolCallId: id, input: { command } }, ctxOf(statuses));
	const batch = async (...commands: string[]) => { const out: (Fired | undefined)[] = []; for (const [i, c] of commands.entries()) out.push(await bash(`c${i}`, c)); return out; }; // as pi prepares them
	const run = async <T>(p: Promise<T>, each?: (seconds: number) => void) => {
		let ended = false; void p.then(() => (ended = true)); const from = w.t;
		while (!ended) { const n = sleeps; await until(() => ended || sleeps > n, "a sleep"); if (!ended) { w.t += 20_000; x.beat(); each?.((w.t - from) / 1000); } }
		return { seconds: (w.t - from) / 1000, out: await p };
	};
	return { w, table, x, pi, bash, batch, run, statuses };
}
test("the calls of one message share the two minutes and the user's words; the next message has its own", async () => {
	const s = behind(["bash", "MonitorCreate"]), three = ["npm test", "npx tsc --noEmit", "npm run lint"];
	const silent = await s.run(s.batch(...three));
	assert.ok(silent.seconds <= 140, `${silent.seconds} s`); assert.ok(silent.out.every((r) => r?.block));
	await s.pi.fire("turn_start", {}, ctxOf());
	const spoken = await s.run(s.batch(...three), (seconds) => { if (seconds === 20) void s.pi.fire("input", { source: "interactive" }, ctxOf()); });
	assert.ok(spoken.seconds <= 40, `${spoken.seconds} s`); assert.ok(spoken.out.every((r) => r?.block));
	await s.pi.fire("turn_start", {}, ctxOf());
	await s.pi.fire("input", { source: "interactive" }, ctxOf()); // while the model still writes the call
	assert.ok((await s.run(s.bash("late"))).seconds <= 20);
	s.x.release();
	assert.equal((await s.bash("free"))?.block, undefined, "a free slot is taken, whatever he said");
});
test("a session without MonitorCreate waits for its slot, and only the user's words end that", async () => {
	const s = behind(["bash", "read"]);
	const call = s.run(s.bash("a"), (seconds) => { if (seconds === 600) s.x.release(); });
	const { seconds, out } = await call;
	assert.ok(seconds >= 600); assert.equal(out?.block, undefined);
	const t = behind(["bash"]), spoken = await t.run(t.bash("a"), (at) => { if (at === 20) void t.pi.fire("input", { source: "rpc" }, ctxOf()); });
	assert.match(spoken.out!.reason!, /not run.*start the same command again.*10 min/); assert.doesNotMatch(spoken.out!.reason!, /MonitorCreate/);
});
test("a second message pi still holds ends the wait of the next calls, one that was read or answered elsewhere does not", async () => {
	const s = behind(["bash"]); let held = 2;
	const call = (id: string) => s.pi.fire("tool_call", { toolName: "bash", toolCallId: id, input: { command: "npm test" } }, { ...ctxOf(s.statuses), hasPendingMessages: () => held > 0 });
	for (let i = 0; i < 2; i++) await s.pi.fire("input", { source: "interactive", streamingBehavior: "steer" }, ctxOf());
	const read = async () => { held--; await s.pi.fire("turn_start", {}, ctxOf()); await s.pi.fire("message_start", { message: { role: "user" } }, ctxOf()); };
	await read();
	const first = await s.run(call("a"));
	assert.ok(first.seconds <= 20, `${first.seconds} s`); assert.match(first.out!.reason!, /Answer the user first/);
	await read();
	const second = await s.run(call("b"), (seconds) => { if (seconds === 600) s.x.release(); });
	assert.ok(second.seconds >= 600); assert.equal(second.out?.block, undefined);
});
test("a message he took back does not end the waits after it", async () => {
	const s = behind(["bash"]); let held = 0;
	const ctx = () => ({ ...ctxOf(s.statuses), hasPendingMessages: () => held > 0 });
	await s.pi.fire("input", { source: "interactive", streamingBehavior: "steer" }, ctx()); held = 1;
	held = 0; // the dequeue key
	await s.pi.fire("input", { source: "interactive", streamingBehavior: "followUp" }, ctx()); held = 1;
	await s.pi.fire("turn_start", {}, ctx());
	const { seconds, out } = await s.run(s.pi.fire("tool_call", { toolName: "bash", toolCallId: "a", input: { command: "npm test" } }, ctx()), (at) => { if (at === 600) s.x.release(); });
	assert.ok(seconds >= 600, `${seconds} s`); assert.equal(out?.block, undefined);
});
test("only waiting counts to the two minutes, not the run of the call before", async () => {
	const s = behind(["bash", "MonitorCreate"]);
	const a = await s.run(s.bash("a"), (seconds) => { if (seconds === 40) s.x.release(); });
	assert.equal(a.out?.block, undefined);
	s.w.t += 10 * MIN; await result(s.pi, "a", { command: "npm test" });
	const y = s.table.ticket(req("y")).try().held!, b = s.run(s.bash("b"), (seconds) => { y.beat(); if (seconds === 60) y.release(); });
	assert.equal((await b).out?.block, undefined);
});
test("slow looks between two sleeps count to the two minutes as well", async () => {
	const s = behind(["bash", "MonitorCreate"]), from = s.w.t, ctx = ctxOf();
	ctx.ui.setStatus = (_key, text) => { if (!text) return 0; s.w.t += 5_000; if (s.w.t - from > 300_000) s.x.release(); else s.x.beat(); return 0; };
	const out = await s.pi.fire("tool_call", { toolName: "bash", toolCallId: "a", input: { command: "npm test" } }, ctx);
	assert.equal(out?.block, true); assert.equal((s.w.t - from) / 1000, 120);
});
test("Escape in a resumed wait keeps the saved place", async () => {
	const s = behind(["bash", "MonitorCreate"]), places = () => readdirSync(join(s.w.dir, "places")).length, esc = new AbortController();
	await s.run(s.bash("a")); assert.equal(places(), 1);
	await s.pi.fire("turn_start", {}, ctxOf());
	await s.run(s.pi.fire("tool_call", { toolName: "bash", toolCallId: "b", input: { command: "npm test" } }, ctxOf(s.statuses, esc.signal)), () => esc.abort());
	assert.equal(places(), 1);
});
test("the same bash command again goes on at its place, and leaves one receipt", async () => {
	const s = behind(["bash", "MonitorCreate"]), places = () => readdirSync(join(s.w.dir, "places")).length;
	await s.run(s.bash("a"));
	const other = s.table.ticket(req("other")); other.try();
	for (let i = 0; i < 3; i++) {
		await s.pi.fire("turn_start", {}, ctxOf());
		const from = s.statuses.length;
		await s.run(s.bash(`r${i}`), () => void other.try());
		assert.match(s.statuses.slice(from).find(Boolean)!, /1st of 2/); assert.equal(places(), 1);
	}
	other.leave(); s.x.release();
	await s.pi.fire("turn_start", {}, ctxOf());
	assert.equal((await s.bash("last"))?.block, undefined); assert.equal(places(), 0);
});

test("a heavy bash call waits inside tool_call, shows its place, holds its slot with SB_HEAVY_HELD for the call's life, and its result says how long it waited", async () => {
	const w = world(1), other = w.table();
	const x = other.ticket(req("x")).try().held!;
	const pi = guard(w), statuses: (string | undefined)[] = [];
	const input = { command: "npm test" };
	let done = false;
	const call = pi.fire("tool_call", { toolName: "bash", toolCallId: "b1", input }, ctxOf(statuses)).finally(() => (done = true));
	await until(() => statuses.length > 0, "the wait's status");
	assert.equal(statuses[0], "waiting for a heavy slot · 1st of 1 · matched: npm test");
	assert.deepEqual(queueActivities(w.base, w.t).get("sess-1"), { kind: "heavy", place: 1, waiting: 1, label: "npm test", at: w.t });
	assert.equal(done, false);
	await pass(w, MIN + 12_000, () => statuses.length, () => x.beat());
	x.release();
	assert.equal(await call, undefined);
	assert.equal(noId(input.command), "export SB_HEAVY_HELD=1\nnpm test", "a heavy command it starts takes no second slot");
	assert.equal(statuses.at(-1), undefined, "the status is cleared");
	assert.deepEqual(queueActivities(w.base, w.t).get("sess-1"), { kind: "line", queue: "heavy", label: "heavy", at: w.t, state: "running" }, "the board and watch show no wait once the slot is taken");
	assert.deepEqual(locks(w), ["1.lock"]);
	assert.equal(JSON.parse(readFileSync(join(w.dir, "1.lock"), "utf8")).name, "web-test");
	const end = await result(pi, "b1", input);
	assert.equal(end?.content?.[0]?.text, "sb: waited 1 min 12 s for a heavy slot (green: 1 of 1 slots; ahead: x).\nok");
	assert.deepEqual(locks(w), [], "released at its result");
	const quick = { command: "npm test" };
	assert.equal(await pi.fire("tool_call", { toolName: "bash", toolCallId: "b2", input: quick }, ctxOf()), undefined);
	assert.equal(await result(pi, "b2", quick), undefined, "a call that did not wait gets no line");
	const blocked = { command: "npm test" };
	await pi.fire("tool_call", { toolName: "bash", toolCallId: "b3", input: blocked }, ctxOf());
	assert.deepEqual(locks(w), ["1.lock"]);
	await pi.fire("tool_execution_end", { toolName: "bash", toolCallId: "b3", result: {}, isError: true }, ctxOf());
	assert.deepEqual(locks(w), [], "a call that never ran frees its slot at its end");
	assert.equal(await pi.fire("tool_call", { toolName: "bash", toolCallId: "b4", input: { command: "git status" } }, ctxOf()), undefined);
	assert.deepEqual(locks(w), [], "a light command takes nothing");
});

test("the holder of a joined turn, and a child it launched for a todo, take the next heavy slot before others: everyone behind the turn waits for them; before and after the turn they wait like anybody", async () => {
	const w = world(1), other = w.table();
	mkdirSync(join(w.base, "locks"), { recursive: true });
	const line = lineOf(w.base, "mac", {}, () => w.t);
	const place = async (id: string, env: NodeJS.ProcessEnv = {}) => {
		const statuses: (string | undefined)[] = [], stop = new AbortController(), call = guard(w, { env }).fire("tool_call", { toolName: "bash", toolCallId: id, input: { command: "npm test" } }, { ...ctxOf(statuses, stop.signal), sessionManager: { getSessionId: () => env.PI_SUBAGENT_ID ?? "sess-1" } });
		await until(() => statuses.length > 0, "the wait's status");
		stop.abort();
		await call;
		return /(\d)\w\w of/.exec(statuses[0]!)![1];
	};
	other.ticket(req("x")).try();
	other.ticket(req("early", "high")).try();
	assert.equal(await place("b1"), "2");
	const by = { session: "sess-1", pid: process.pid, name: "gate", owns: (h: string) => h === "sess-1" };
	const id = line.change((t) => joinLine(t, "mac", { what: "gate", key: "gate", session: "sess-1", est: { low: MIN, high: MIN }, cap: 5 * MIN, tier: "normal", head: "gate" }, by, w.t))!.done.id;
	assert.equal(await place("b2"), "2", "offered, not started");
	assert.ok(line.change((t) => startTurn(t, "mac", by, id, w.t))!.done.started);
	assert.equal(await place("b3"), "1");
	assert.equal(await place("b4", { PI_SUBAGENT_ID: "kid", PI_SUBAGENT_PARENT_SESSION: "sess-1" }), "1");
	assert.equal(await place("b5", { PI_SUBAGENT_ID: "kid2", PI_SUBAGENT_PARENT_SESSION: "sess-2" }), "2");
});

test("the waited line keeps the result's structuredContent, which pi drops when a handler replaces the content alone (review F004)", async () => {
	const w = world(1), other = w.table();
	const x = other.ticket(req("x")).try().held!;
	const pi = guard(w), input = { command: "npm test" };
	const call = pi.fire("tool_call", { toolName: "bash", toolCallId: "s1", input }, ctxOf());
	await until(() => waits(w).length === 1, "the wait");
	x.release();
	await call;
	const structured = { output: "ok", truncated: false, exit_code: 0, wall_time_seconds: 1.2 };
	const end = await pi.fire("tool_result", { toolName: "bash", toolCallId: "s1", input, content: [{ type: "text", text: "ok" }], structuredContent: structured, isError: false }, ctxOf());
	assert.match(end?.content?.[0]?.text ?? "", /^sb: waited .* for a heavy slot/);
	assert.deepEqual(end?.structuredContent, structured);
});

test("a bash call waiting when the slots are turned off runs at once with no slot and no SB_HEAVY_HELD (review F003)", async () => {
	const w = world(1), other = w.table();
	other.ticket(req("x")).try().held!;
	const pi = guard(w), statuses: (string | undefined)[] = [], input = { command: "npm test" };
	const call = pi.fire("tool_call", { toolName: "bash", toolCallId: "o1", input }, ctxOf(statuses));
	await until(() => waits(w).length === 1, "the wait");
	w.total = 0;
	assert.equal(await call, undefined);
	assert.equal(input.command, "npm test");
	assert.deepEqual([waits(w), locks(w)], [[], ["1.lock"]]);
	assert.equal(statuses.at(-1), undefined);
	assert.equal(await result(pi, "o1", input), undefined, "no waited line");
});

test("registerHeavy: a tower run of its own passes the line, an ally run waits in it like any session (review F008)", async () => {
	const w = world(1);
	writeFileSync(join(w.base, "config.json"), JSON.stringify({ capacity: { heavySlots: 1 } }));
	const x = w.table({ now: Date.now }).ticket(req("x")).try().held!;
	assert.deepEqual([towerRun({ active: () => true, kind: "local" }), towerRun({ active: () => true, kind: "head" }), towerRun({ active: () => true, kind: "ally" }), towerRun({ active: () => false }), towerRun(undefined)], [true, true, false, false, false]);
	const kitOf = () => { const pi = fakePi(); return { pi, kit: { pi, cfg: { env: {}, cwd: () => w.base }, guiDir: w.base, s: {} } as never }; };
	const tower = kitOf();
	registerHeavy(tower.kit, undefined, { active: () => true, kind: "local" });
	await tower.pi.fire("tool_call", { toolName: "bash", toolCallId: "r1", input: { command: "npm test" } }, ctxOf());
	assert.deepEqual(locks(w), ["1.lock", "2.lock"], "a tower run passes and counts");
	await tower.pi.fire("agent_end", { messages: [] }, ctxOf());
	const ally = kitOf(), stop = new AbortController();
	registerHeavy(ally.kit, undefined, { active: () => true, kind: "ally" });
	const call = ally.pi.fire("tool_call", { toolName: "bash", toolCallId: "r2", input: { command: "npm test" } }, ctxOf([], stop.signal));
	await until(() => waits(w).length === 1, "the ally run's place in line");
	assert.deepEqual(locks(w), ["1.lock"]);
	stop.abort();
	await call;
	x.release();
});

test("two heavy bash calls of one batch share one slot (the second's preflight cannot wait for the first's run), and it goes when both end", async () => {
	const w = world(1), pi = guard(w);
	const a = { command: "npm test" }, b = { command: "npm run build" };
	await pi.fire("tool_call", { toolName: "bash", toolCallId: "p1", input: a }, ctxOf());
	assert.equal(await pi.fire("tool_call", { toolName: "bash", toolCallId: "p2", input: b }, ctxOf()), undefined);
	assert.equal(noId(b.command), "export SB_HEAVY_HELD=1\nnpm run build");
	await result(pi, "p1", a);
	assert.deepEqual(locks(w), ["1.lock"], "held while the other call runs");
	await result(pi, "p2", b);
	assert.deepEqual(locks(w), []);
});

test("a boss-turn or tower command runs at once with every slot taken and holds a slot; a session inside a holder's tree (SB_HEAVY_HELD) takes none", async () => {
	const w = world(1), other = w.table();
	other.ticket(req("x")).try().held!;
	let boss = true;
	const pi = guard(w, { boss: () => boss });
	const input = { command: "npm test" };
	assert.equal(await pi.fire("tool_call", { toolName: "bash", toolCallId: "c1", input }, ctxOf()), undefined);
	assert.deepEqual(locks(w), ["1.lock", "2.lock"], "it counts");
	await result(pi, "c1", input);
	assert.deepEqual(locks(w), ["1.lock"]);
	boss = false;
	const tower = guard(w, { tower: () => true });
	await tower.fire("tool_call", { toolName: "bash", toolCallId: "c2", input: { command: "vitest run" } }, ctxOf());
	assert.deepEqual(locks(w), ["1.lock", "2.lock"]);
	await tower.fire("agent_end", { messages: [] }, ctxOf());
	assert.deepEqual(locks(w), ["1.lock"], "nothing is held past the turn");
	const inside = guard(w, { env: { SB_HEAVY_HELD: "1" } }), nested = { command: "npm test" };
	assert.equal(await inside.fire("tool_call", { toolName: "bash", toolCallId: "c3", input: nested }, ctxOf()), undefined);
	assert.equal(nested.command, "npm test");
	assert.deepEqual(locks(w), ["1.lock"], "no second slot, no wait");
});

test("Escape during a bash call's wait ends the wait and removes the waiter", async () => {
	const w = world(1), other = w.table();
	other.ticket(req("x")).try().held!;
	const pi = guard(w), stop = new AbortController(), statuses: (string | undefined)[] = [];
	const call = pi.fire("tool_call", { toolName: "bash", toolCallId: "e1", input: { command: "npm test" } }, ctxOf(statuses, stop.signal));
	await until(() => waits(w).length === 1, "the waiter");
	stop.abort();
	await call;
	assert.deepEqual(waits(w), []);
	assert.deepEqual(locks(w), ["1.lock"], "it took nothing");
	assert.equal(statuses.at(-1), undefined);
});

test("a heavy MonitorCreate is rewritten to heavy run; a train gate command, a light one and a pane monitor are not", async () => {
	const w = world(1);
	const pi = guard(w, { env: { SB_TIER: "high" } });
	const monitor = { command: "npm test", description: "unit" };
	assert.equal(await pi.fire("tool_call", { toolName: "MonitorCreate", toolCallId: "m1", input: monitor }, ctxOf()), undefined);
	assert.equal(monitor.command, "'/node' '/cli.mjs' heavy run --class test --tier high --session 'sess-1' --name 'web-test' --label 'web npm test' -- sh -c 'npm test'", "no --matched: pi-todo-ledger's CONTRACT.md form, which heavy run finds again (heavyguard-contract.test.ts)");
	assert.deepEqual(locks(w), [], "the wrapper takes the slot, not the session");
	for (const [env, session] of [[{ PI_INTERCOM_SESSION_ID: "stable-main" }, "stable-main"], [{ PI_INTERCOM_SESSION_ID: "inherited-id", PI_SUBAGENT_ID: "child-run" }, "sess-1"]] as const) {
		const command = { command: "npm test" };
		await guard(w, { env }).fire("tool_call", { toolName: "MonitorCreate", toolCallId: "identity", input: command }, ctxOf());
		assert.ok(command.command.includes(`--session '${session}'`));
	}
	const quoted = { command: "echo 'it''s' && make" };
	await pi.fire("tool_call", { toolName: "MonitorCreate", toolCallId: "m2", input: quoted }, ctxOf());
	assert.match(quoted.command, / -- sh -c 'echo '\\''it'\\'''\\''s'\\'' && make'$/);
	const gate = { command: "'/node' '/cli.mjs' train gate --spec '/state/trainboard/acme/2026-12-05-a/step-1.json'" }, before = gate.command;
	await pi.fire("tool_call", { toolName: "MonitorCreate", toolCallId: "m3", input: gate }, ctxOf());
	assert.equal(gate.command, before, "the train gate takes its own slot");
	const light = { command: "tail -f server.log" };
	await pi.fire("tool_call", { toolName: "MonitorCreate", toolCallId: "m4", input: light }, ctxOf());
	assert.equal(light.command, "tail -f server.log");
	const pane = { command: "npm test", herdrPaneId: "w1:p2" };
	await pi.fire("tool_call", { toolName: "MonitorCreate", toolCallId: "m5", input: pane }, ctxOf());
	assert.equal(pane.command, "npm test");
	const boss = guard(w, { boss: () => true }), bossMonitor = { command: "vitest run" };
	await boss.fire("tool_call", { toolName: "MonitorCreate", toolCallId: "m6", input: bossMonitor }, ctxOf());
	assert.match(bossMonitor.command, / --bypass boss -- sh -c 'vitest run'$/);
	w.total = 0;
	const off = { command: "npm test" };
	await pi.fire("tool_call", { toolName: "MonitorCreate", toolCallId: "m7", input: off }, ctxOf());
	assert.equal(off.command, "npm test", "slots off: nothing changes");
});

// ---- cli.mjs heavy run and heavy list

test("heavy run waiting when the slots are turned off runs its program with no slot (review F003)", async () => {
	const w = world(1), other = w.table();
	other.ticket(req("x")).try().held!;
	const out: string[] = [], file = join(w.base, "held");
	const io = { stateDir: w.base, env: { ...process.env, SB_HEAVY_HELD: undefined }, out: (t: string) => out.push(t), err: (t: string) => out.push(t), table: w.table(), now: () => w.t, sleep: fast, cwd: w.base, signals: () => {} };
	const running = runHeavy(["run", "--class", "test", "--tier", "normal", "--session", "s-n", "--", "sh", "-c", `echo "[$SB_HEAVY_HELD]" > '${file}'`], io);
	await until(() => out.some((l) => l.includes("waiting for a heavy slot")), "the wait");
	w.total = 0;
	assert.equal(await running, 0);
	assert.equal(readFileSync(file, "utf8"), "[]\n");
	assert.deepEqual([waits(w), locks(w)], [[], ["1.lock"]]);
});

test("heavy run waits for a slot with a progress line, runs the command with SB_HEAVY_HELD, releases it, and exits with the command's code; heavy list shows the table", async () => {
	const w = world(1), other = w.table();
	const x = other.ticket(req("x", "normal", { label: "api dotnet build" })).try().held!;
	const out: string[] = [], file = join(w.base, "held");
	const io = { stateDir: w.base, env: { ...process.env, SB_HEAVY_HELD: undefined }, out: (t: string) => out.push(t), err: (t: string) => out.push(t), table: w.table(), now: () => w.t, sleep: fast, cwd: w.base, signals: () => {} };
	const running = runHeavy(["run", "--class", "test", "--tier", "normal", "--session", "s-n", "--name", "web-test", "--label", "web npm test", "--matched", "npm test", "--", "sh", "-c", `echo "$SB_HEAVY_HELD" > '${file}'; exit 3`], io);
	await until(() => out.some((l) => l.includes("waiting for a heavy slot")), "the progress line");
	assert.deepEqual(JSON.parse(out[0]!), { progress: { message: "waiting for a heavy slot: 1st of 1 · matched: npm test" } });
	const listed: string[] = [];
	assert.equal(await runHeavy(["list"], { ...io, out: (t: string) => listed.push(t) }), 0);
	assert.match(listed.join(""), /^heavy 1\/1: api dotnet build \(x, 0 min\) · 1 waiting\n/);
	assert.match(listed.join(""), /waiting 1: web-test \(normal, test\)/);
	x.release();
	assert.equal(await running, 3);
	assert.equal(readFileSync(file, "utf8"), "1\n");
	assert.deepEqual(locks(w), [], "released at its end");
	const json: string[] = [];
	await runHeavy(["list", "--json"], { ...io, out: (t: string) => json.push(t) });
	assert.deepEqual(JSON.parse(json.join("")).holders, []);
	assert.equal(await runHeavy(["run", "--class", "nope", "--", "true"], io), 2, "a usage error");
});

test("heavy run prints only its waiting lines, as before link jobs; with SB_HEAVY_SLOT_FILE it writes when the wait ended into that file, which the program's environment does not carry (review RV3-F001)", async () => {
	const w = world(1), out: string[] = [], slot = join(w.base, "slot.json"), seen = join(w.base, "seen");
	const io = { stateDir: w.base, env: { ...process.env, SB_HEAVY_HELD: undefined, SB_HEAVY_SLOT_FILE: undefined, SB_HEAVY_SLOT_BEGAN: undefined }, out: (t: string) => out.push(t), err: (t: string) => out.push(t), table: w.table(), now: () => w.t, sleep: fast, cwd: w.base, signals: () => {}, threads: () => 0 }; // no level caps' line: tests/heavycaps.test.ts
	assert.equal(await runHeavy(["run", "--class", "test", "--tier", "normal", "--session", "s-n", "--name", "t", "--label", "t", "--", "sh", "-c", "exit 0"], io), 0);
	assert.deepEqual(out, [], "no line when no wait");
	assert.equal(await runHeavy(["run", "--class", "test", "--tier", "normal", "--session", "s-n", "--name", "t", "--label", "t", "--", "sh", "-c", `echo "x$SB_HEAVY_SLOT_FILE" > '${seen}'`], { ...io, env: { ...io.env, SB_HEAVY_SLOT_FILE: slot } }), 0);
	assert.deepEqual(out, []);
	assert.deepEqual(Object.entries(JSON.parse(readFileSync(slot, "utf8"))).map(([k, v]) => [k, typeof v]), [["at", "number"], ["held", "boolean"], ["pid", "number"]], "and the program that runs then");
	assert.equal(readFileSync(seen, "utf8"), "x\n", "the program does not inherit it");
	assert.equal(await runHeavy(["run", "--class", "test", "--tier", "normal", "--session", "s-n", "--name", "t", "--label", "t", "--", "sh", "-c", `echo "x$SB_HEAVY_SLOT_BEGAN" > '${seen}'`], { ...io, env: { ...io.env, SB_HEAVY_SLOT_FILE: slot, SB_HEAVY_SLOT_BEGAN: "1" } }), 0);
	assert.deepEqual([typeof JSON.parse(readFileSync(slot, "utf8")).started, readFileSync(seen, "utf8")], [process.platform === "win32" ? "undefined" : "string", "x\n"], "when it started only where it is asked for: on Windows that costs a PowerShell");
});
