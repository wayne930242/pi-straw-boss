import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { capDir, type MainFacts, readDevice, writeCap } from "../src/capacity.ts";
import { createQueue, queueDir } from "../src/capqueue.ts";
import { openTable, slotsInForce } from "../src/heavyslots.ts";
import { awakeBetween, noteSlept, readSlept } from "../src/server/awake.ts";
import { runCapacity } from "../src/server/capcli.ts";
import { createCapWatch, loadOf } from "../src/server/capwatch.ts";
import { createLoadSampler, dayOf, type LoadSample, type SamplerDeps } from "../src/server/loadsampler.ts";
import { createRedNotice } from "../src/server/rednotice.ts";
import { fakeClock } from "./fake-clock.ts";

// Wake-aware sampler and awake time (docs/specs/2026-12-09-load-allocation.md §4, slice W2; boss Q6: the 60-minute maximum wait, the 1 h report and the red notice's 30 minutes count awake time only).
// The 12-09 evening: the Mac slept 18:06 to 21:18 with dark wakes, each sample after a sleep read a load of 350 and up, and the admission waits read 3.4 h. Every clock here is the test's: the wall clock
// moves while the monotonic one stands still, which is what a sleep looks like to the sb server.

const MIN = 60_000, GB = 1024 ** 3;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "psb-awake-")); dirs.push(d); return d; };
const cpu = { times: { user: 1, nice: 0, sys: 0, idle: 1, irq: 0 } };

/** A sampler on 14 cores whose load the test sets, over a wall clock and a monotonic one the test moves apart. */
function sampled(o: Partial<SamplerDeps> = {}) {
	const w = { at: new Date(2026, 11, 9, 18, 0).getTime(), mono: 1_000_000, load: 7, lagMax: 40, logs: [] as { event: string; facts: Record<string, unknown> }[], dir: join(tmp(), "load") };
	const sampler = createLoadSampler({
		dir: w.dir, now: () => w.at, mono: () => w.mono, log: (event, facts) => void w.logs.push({ event, facts }), platform: "darwin",
		os: { loadavg: () => [w.load, 1, 1], cores: () => 14, cpus: () => [cpu], totalmem: () => 48 * GB, availableMemory: () => 24 * GB },
		listSwap: async () => [], swap: async () => "total = 0.00M  used = 0.00M  free = 0.00M",
		self: { cpu: () => ({ user: 0, system: 0 }), rss: () => 1, lag: () => ({ p99: 5, max: w.lagMax }) }, ...o,
	});
	/** One sample `ms` after the last, awake (both clocks move) unless `asleep` (the wall clock alone). */
	const after = async (ms: number, asleep = false) => { w.at += ms; if (!asleep) w.mono += ms; return (await sampler.sample())!; };
	const lines = () => readFileSync(join(w.dir, `${dayOf(w.at)}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l) as LoadSample & { waking?: boolean; asleepMs?: number });
	return { w, sampler, after, lines };
}

test("a sample after a 49-minute sleep with load1 365 is waking and leaves green green; 5 awake minutes later samples count again", async () => {
	const { w, sampler, after, lines } = sampled();
	assert.equal((await sampler.sample())!.level, "green");
	await after(MIN);
	w.load = 365;
	w.lagMax = 2_974_265; // the sleep itself, as 12-09's samples carried it
	const woke = await after(49 * MIN, true);
	assert.equal(woke.level, "green", "the load of a wake enters no level");
	assert.equal(lines().at(-1)!.waking, true);
	assert.equal(lines().at(-1)!.asleepMs, 49 * MIN);
	assert.deepEqual(w.logs.filter((l) => l.event === "device-slept").map((l) => l.facts), [{ from: new Date(w.at - 49 * MIN).toISOString(), to: new Date(w.at).toISOString(), wallMs: 49 * MIN, awakeMs: 0 }]);
	assert.equal(w.logs.filter((l) => l.event === "server-health").length, 0, "a waking sample's lag is the sleep, not the server's health");
	w.lagMax = 40;
	const levels: string[] = [];
	for (let i = 0; i < 4; i++) levels.push((await after(MIN)).level);
	assert.deepEqual(levels, ["green", "green", "green", "green"], "within 5 awake minutes of the wake: still waking");
	assert.ok(lines().slice(-4).every((s) => s.waking === true));
	assert.equal((await after(MIN)).level, "green", "5 awake minutes: the sample counts, and amber takes two");
	assert.equal(lines().at(-1)!.waking, undefined);
	assert.equal((await after(MIN)).level, "amber", "counted again");
});

test("a waking sample leaves red red: a red that was clearing before the sleep does not leave on the first sample after it", async () => {
	const { w, sampler, after } = sampled();
	w.load = 30; // 2.1 per core: red after 3 minutes
	await sampler.sample();
	for (let i = 0; i < 3; i++) await after(MIN);
	assert.equal(sampler.latest()!.sample.level, "red");
	w.load = 1;
	for (let i = 0; i < 3; i++) assert.equal((await after(MIN)).level, "red", "clearing");
	const woke = await after(49 * MIN, true);
	assert.equal(woke.level, "red", "the wake's sample neither enters nor leaves a level");
	for (let i = 0; i < 4; i++) assert.equal((await after(MIN)).level, "red");
});

test("a stall the monotonic clock saw too is no sleep: its sample counts", async () => {
	const { w, sampler, after } = sampled();
	await sampler.sample();
	w.load = 30;
	await after(3 * MIN);
	assert.equal((await after(MIN)).level, "amber", "both clocks moved 3 minutes: awake, and counted");
	assert.equal(w.logs.filter((l) => l.event === "device-slept").length, 0);
});

test("the first device row after the server's own sleep carries the level from before it, not green", async () => {
	const { w, sampler, after } = sampled(), dir = join(w.dir, "..");
	w.load = 30;
	await sampler.sample();
	for (let i = 0; i < 3; i++) await after(MIN);
	assert.equal(sampler.latest()!.sample.level, "red");
	const watch = createCapWatch({ dir, now: () => w.at, mono: () => w.mono, log: () => {}, budget: () => undefined, load: () => loadOf(sampler.latest(), w.at, () => ({ load1: 2, cores: 14 }), "darwin", w.mono), unattended: () => false, mains: async () => [], allies: () => [], tell: async () => true });
	assert.equal((await watch.tick())!.pressure, "red");
	w.at += 49 * MIN; // asleep: the look comes before the sampler's first sample after the wake
	assert.equal((await watch.tick())!.pressure, "red", "the level of before the sleep, so the slot table does not read green");
	assert.deepEqual(readSlept(dir), [[w.at - 49 * MIN, w.at]], "the server noted the sleep");
	w.at += 6 * MIN;
	w.mono += 6 * MIN;
	assert.equal((await watch.tick())!.pressure, undefined, "a sample 6 awake minutes old is no reading");
});

test("a ticket queued before a 3-hour sleep is not granted by the maximum wait at wake, only after 60 awake minutes", async () => {
	const root = tmp(), dir = capDir(join(root, "board")), clock = fakeClock(Date.parse("2026-12-09T10:00:00Z")), logs: string[] = [], told: string[] = [];
	let mono = 5_000_000;
	const mains: MainFacts[] = [{ session: "s-web", name: "web", workspace: "w1", role: "main", state: "idle", workers: [] }];
	const watch = createCapWatch({ dir, now: clock.now, mono: () => mono, log: (event, facts) => void logs.push(`${event} ${Object.entries(facts).map(([k, v]) => `${k}=${v}`).join(" ")}`), budget: () => undefined, load: () => ({ load1: 31, cores: 14, pressure: "red" }), unattended: () => false, mains: async () => mains, allies: () => [], tell: async () => true, grant: async (_s, text) => (told.push(text), true) });
	writeCap(dir, { v: 1, session: "s-web", updated: clock.now(), doing: [], ready: [], open: 0 });
	createQueue(queueDir(dir), clock.now).add({ session: "s-web", name: "web-test", tier: "normal", points: 1 });
	const awake = async (minutes: number) => { for (let i = 0; i < minutes; i++) (clock.advance(MIN), (mono += MIN), await watch.tick()); };
	await watch.tick();
	await awake(6);
	clock.advance(3 * 3600_000); // asleep
	await watch.tick();
	assert.deepEqual(told, [], "6 awake minutes: the maximum wait has not come");
	await awake(53);
	assert.deepEqual(told, [], "59 awake minutes");
	await awake(1);
	assert.deepEqual(told, ["sb: «web-test» may start now (it waited over 60 min at full load); call subagent with that name within 10 min."]);
	assert.match(logs.find((l) => l.startsWith("admit-granted "))!, /\bwaitedMs=14400000 awakeMs=3600000 level=red why=maxwait\b/);
});

test("capacity waits reports awake waits: the 12-09 shapes give minutes, not 3.4 h; capacity load shows the asleep minutes and leaves them out of the levels", async () => {
	const root = tmp(), load = join(root, "capacity", "load"), now = new Date(2026, 11, 9, 23, 0).getTime(), out: string[] = [];
	mkdirSync(load, { recursive: true });
	const at = (h: number, m: number) => new Date(2026, 11, 9, h, m).getTime(), row = (t: number, o: Record<string, unknown>) => JSON.stringify({ t: new Date(t).toISOString(), load1: 9, cores: 14, ...o });
	const rows = [...Array.from({ length: 6 }, (_, i) => row(at(18, i), { level: "red" })), row(at(21, 18), { load1: 347, level: "red", waking: true, asleepMs: (3 * 60 + 12) * MIN, lagMaxMs: 3_655_017 }), ...Array.from({ length: 4 }, (_, i) => row(at(21, 19 + i), { load1: 300 - i * 60, level: "red", waking: true })), row(at(21, 23), { level: "red" })];
	writeFileSync(join(load, `${dayOf(now)}.jsonl`), `${rows.join("\n")}\n`);
	writeFileSync(join(root, "server.log"), [
		`${new Date(at(21, 19)).toISOString()} admit-granted id=q1 tier=normal waitedMs=12287118 awakeMs=420000 level=red why=maxwait session=s-web`,
		`${new Date(at(21, 42)).toISOString()} admit-granted id=q2 tier=normal waitedMs=13277748 awakeMs=1860000 level=amber session=s-api`,
	].join("\n"));
	const run = (...argv: string[]) => runCapacity(argv, { stateDir: root, logFile: join(root, "server.log"), now: () => now, out: (t) => void out.push(t), err: () => {} });
	assert.equal(await run("waits", "--json"), 0);
	assert.deepEqual(JSON.parse(out.join("")).tiers, { normal: { n: 2, p50Ms: 420000, p95Ms: 1860000, maxMs: 1860000 } });
	out.length = 0;
	assert.equal(await run("waits"), 0);
	assert.match(out.join(""), /normal: 2 waits · p50 7m · p95 31m · max 31m/);
	out.length = 0;
	assert.equal(await run("load", "--json"), 0);
	const hours = JSON.parse(out.join("")) as { hour: string; samples: number; minutes: Record<string, number>; asleepMinutes?: number; lagMaxMs?: number }[];
	assert.deepEqual(hours.map((h) => [h.hour.slice(11), h.samples, h.minutes.red, h.asleepMinutes]), [["18:00", 6, 6, 54], ["19:00", 0, 0, 60], ["20:00", 0, 0, 60], ["21:00", 6, 6, 18]], "the minute before the sleep stands for itself only");
	assert.equal(hours[3]!.lagMaxMs, undefined, "a waking sample's lag is the sleep");
	out.length = 0;
	assert.equal(await run("load"), 0);
	assert.match(out.join(""), /19:00 .*asleep 60m/);
});

test("the red notice's 30 minutes count awake time only", async () => {
	const dir = tmp(), clock = fakeClock(Date.parse("2026-12-09T10:00:00Z")), told: string[] = [], since = clock.now();
	const notice = createRedNotice({ dir, now: clock.now, log: () => {}, head: () => true, tellHead: async (text) => (told.push(text), true), sessions: () => [], procs: async () => [], cwds: async () => new Map(), exes: async () => new Map(), platform: "darwin", home: "/Users/u" });
	const red = { pressure: "red" as const, levelSince: since, load1: 30, cores: 14 };
	noteSlept(dir, [], [since + 5 * MIN, since + 185 * MIN], since + 185 * MIN); // the server saw the computer asleep 3 hours
	clock.advance(190 * MIN);
	await notice.look(red);
	assert.deepEqual(told, [], "190 minutes of wall time, 10 awake");
	clock.advance(20 * MIN - 1);
	await notice.look(red);
	assert.deepEqual(told, []);
	clock.advance(1);
	await notice.look(red);
	assert.equal(told.length, 1, "30 awake minutes");
	assert.match(told[0]!, /^capacity red-30m · this computer has been red for 30 min awake \(since \d\d:\d\d; asleep 180 min of it\)\./);
	assert.equal(awakeBetween(readSlept(dir), since, clock.now()), 30 * MIN);
});

test("heavy-taken and heavy-released carry the awake time beside the wall time", () => {
	const base = tmp(), logs: string[] = [];
	let wall = Date.parse("2026-12-09T10:00:00Z"), mono = 1_000_000;
	const table = openTable({ dir: join(base, "locks", "heavy"), now: () => wall, mono: () => mono, slots: () => ({ total: 1, inForce: slotsInForce(1, "green"), level: "green", rowAt: wall }), log: (event, facts) => void logs.push(`${event} ${JSON.stringify(facts)}`) });
	const req = (name: string) => ({ session: `s-${name}`, name, label: `web ${name}`, class: "test" as const, tier: "normal" as const, head: "npm test" });
	const a = table.ticket(req("a")).try().held!, b = table.ticket(req("b"));
	assert.equal(b.try().held, undefined);
	a.release();
	(wall += 2000), (mono += 2000);
	wall += 3 * 3600_000; // asleep
	assert.equal(b.try().held, undefined, "the look after a sleep takes nothing for a minute (W1)");
	(wall += 61_000), (mono += 61_000);
	const held = b.try().held!;
	assert.ok(held);
	const taken = JSON.parse(logs.filter((l) => l.startsWith("heavy-taken "))[1]!.slice("heavy-taken ".length));
	assert.deepEqual([taken.waitedMs, taken.awakeMs], [3 * 3600_000 + 63_000, 63_000]);
	(wall += 30_000), (mono += 30_000);
	held.beat();
	wall += 2 * 3600_000; // asleep while it holds
	(wall += 1000), (mono += 1000);
	held.release();
	const released = JSON.parse(logs.filter((l) => l.startsWith("heavy-released ")).at(-1)!.slice("heavy-released ".length));
	assert.deepEqual([released.heldMs, released.awakeMs], [2 * 3600_000 + 31_000, 31_000]);
});
