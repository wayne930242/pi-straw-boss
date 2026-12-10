import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { capDir, type MainFacts, readDevice, writeCap } from "../src/capacity.ts";
import { createQueue, queueDir } from "../src/capqueue.ts";
import { openTable, slotsInForce } from "../src/heavyslots.ts";
import { asleepIn, awakeBetween, awakeStep, noteSlept, readSlept, SLEPT_MAX, type Slept } from "../src/server/awake.ts";
import { runCapacity } from "../src/server/capcli.ts";
import { createCapWatch, loadOf } from "../src/server/capwatch.ts";
import { createLoadSampler, dayOf, type LoadSample, type SamplerDeps } from "../src/server/loadsampler.ts";
import { createRedNotice } from "../src/server/rednotice.ts";
import { fakeClock } from "./fake-clock.ts";

// Wake-aware sampler and awake time (docs/specs/2026-12-09-load-allocation.md §4, slice W2; boss Q6: the 60-minute maximum wait, the 1 h report and the red notice's 30 minutes count awake time only).
// The 12-09 evening: the Mac slept 18:06 to 21:18 with dark wakes, each sample after a sleep read a load of 350 and up, and the admission waits read 3.4 h. Every clock here is the test's: the wall clock
// moves while the computer sleeps; the monotonic one stops with it on Linux (`stops`) and runs on with it on macOS (`mac`: Node's clock is CLOCK_MONOTONIC_RAW there, measured 28.8 h ahead of
// CLOCK_UPTIME_RAW; review RV-W2-F001). Every scenario runs under both, so a fix that only works where the monotonic clock stops fails here.

const MIN = 60_000, GB = 1024 ** 3;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "psb-awake-")); dirs.push(d); return d; };
const cpu = { times: { user: 1, nice: 0, sys: 0, idle: 1, irq: 0 } };
type Model = "stops" | "mac";
const MODELS: readonly Model[] = ["stops", "mac"];
/** What the monotonic clock does over `ms` of sleep in a model. */
const monoAsleep = (model: Model, ms: number) => (model === "mac" ? ms : 0);

/** The CPU tick time per core of `os.cpus()` (summed over a core's states), which stops while the computer sleeps and runs through a stall; one core's entry carries it. */
const ticked = (ms: number) => [{ times: { user: ms, nice: 0, sys: 0, idle: 0, irq: 0 } }];
/** A sampler on 14 cores whose load the test sets, over a wall clock and a monotonic one the test moves apart, and the CPU ticks, which move only while awake. */
function sampled(o: Partial<SamplerDeps> = {}, model: Model = "stops", ticks = { ms: 5_000_000 }, start = new Date(2026, 11, 9, 18, 0).getTime()) {
	const w = { at: start, mono: 1_000_000, ticks, load: 7, lagMax: 40, logs: [] as { event: string; facts: Record<string, unknown> }[], dir: join(tmp(), "load") };
	const sampler = createLoadSampler({
		dir: w.dir, now: () => w.at, mono: () => w.mono, log: (event, facts) => void w.logs.push({ event, facts }), platform: "darwin",
		os: { loadavg: () => [w.load, 1, 1], cores: () => 14, cpus: () => ticked(w.ticks.ms), totalmem: () => 48 * GB, availableMemory: () => 24 * GB },
		listSwap: async () => [], swap: async () => "total = 0.00M  used = 0.00M  free = 0.00M",
		self: { cpu: () => ({ user: 0, system: 0 }), rss: () => 1, lag: () => ({ p99: 5, max: w.lagMax }) }, ...o,
	});
	/** One sample `ms` after the last, awake (both clocks and the ticks move) unless `asleep` (the wall clock, and on the Mac the monotonic one). */
	const after = async (ms: number, asleep = false) => { w.at += ms; w.mono += asleep ? monoAsleep(model, ms) : ms; w.ticks.ms += asleep ? 0 : ms; return (await sampler.sample())!; };
	const lines = () => readFileSync(join(w.dir, `${dayOf(w.at)}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l) as LoadSample & { waking?: boolean; asleepMs?: number });
	return { w, sampler, after, lines };
}

for (const model of MODELS) test(`${model}: a sample after a 49-minute sleep with load1 365 is waking and leaves green green; 5 awake minutes later samples count again`, async () => {
	const { w, sampler, after, lines } = sampled({}, model);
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

for (const model of MODELS) test(`${model}: a waking sample leaves red red: a red that was clearing before the sleep does not leave on the first sample after it`, async () => {
	const { w, sampler, after } = sampled({}, model);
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

// The spec's "Per process" rule (§4): a step past its expected interval by 60 s means the process slept or stood still, whatever the clocks say; on the Mac nothing else can tell. Such a step counts
// no awake time unless the monotonic clock visibly stopped in it (it moved 60 s or more less than the wall clock: Linux), where its own gap is the awake part.
test("awakeStep: an on-time step counts the smaller gap; a late one counts nothing, unless the monotonic clock visibly stopped in it", () => {
	const at = (wall: number, mono: number) => ({ wall, mono }), o = at(0, 0), every = MIN;
	assert.equal(awakeStep(o, at(MIN, MIN), every), MIN, "on time, both clocks");
	assert.equal(awakeStep(o, at(2 * MIN, 2 * MIN), every), 2 * MIN, "interval + 60 s is still on time");
	assert.equal(awakeStep(o, at(90_000, 30_000), every), 30_000, "on time, the monotonic clock stopped 60 s (Linux): its gap");
	assert.equal(awakeStep(o, at(49 * MIN, 49 * MIN), every), 0, "late, both clocks moved (a Mac sleep, or a stall): asleep");
	assert.equal(awakeStep(o, at(49 * MIN, 20_000), every), 20_000, "late, the monotonic clock stopped (Linux sleep): its gap");
	assert.equal(awakeStep(o, at(2 * MIN + 1, 2 * MIN + 1), every), 0, "1 ms past interval + 60 s");
	assert.equal(awakeStep(o, at(-5 * MIN, 20_000), every), 0, "the wall clock set back");
	assert.equal(awakeStep(o, at(3 * 3600_000, 2_000), 2_500), 2_000, "a waiter's interval");
});

// Review RV3-F001: a stall (the machine awake, the server standing still) counts no awake time, as the rule decides, but it is no sleep: the 5 waking minutes, which hold the level (green
// included, so grants could come earlier), start only on a real sleep. The CPU ticks of `os.cpus()` tell them apart: they stop while the computer sleeps and run through a stall.
/** The reviewer's shape: 5 green samples, the load rises to 40 on 14 cores, a gap of `gap` ms of the given kind, then samples a minute apart; the levels after the gap. */
async function afterGap(model: Model, kind: "none" | "stall" | "sleep", gap = 130_000) {
	const x = sampled({}, model);
	x.w.load = 3;
	await x.sampler.sample();
	for (let i = 0; i < 4; i++) await x.after(MIN);
	x.w.load = 40;
	const levels: string[] = [];
	const first = kind === "none" ? await x.after(MIN) : await x.after(gap, kind === "sleep");
	levels.push(`${first.level}${first.waking ? "*" : ""}`);
	for (let i = 0; i < 7; i++) levels.push(((s) => `${s.level}${s.waking ? "*" : ""}`)(await x.after(MIN)));
	return { levels, slept: x.w.logs.filter((l) => l.event === "device-slept").length };
}

for (const model of MODELS) test(`${model}: a stall over the interval + 60 s is no sleep: no waking, amber at the second sample as with no gap; a sleep of the same length is waking`, async () => {
	const none = await afterGap(model, "none"), stall = await afterGap(model, "stall"), sleep = await afterGap(model, "sleep");
	assert.deepEqual(none.levels.slice(0, 2), ["green", "amber"]);
	assert.deepEqual(stall.levels.slice(0, 2), ["green", "amber"], "130 s stood still with the CPU ticks running: counted at once");
	assert.equal(stall.slept, 0, "no device-slept for a stall");
	assert.deepEqual(sleep.levels.slice(0, 6), ["green*", "green*", "green*", "green*", "green*", "green"], "130 s asleep (the ticks stopped): waking 5 awake minutes");
	assert.equal(sleep.slept, 1);
});

/** Samplers over one checkpoint folder and one machine's ticks, as a server restarted on the same computer at `wall`. */
function restarted(model: Model) {
	const first = sampled({}, model), ticks = first.w.ticks;
	const at = (wall: number) => sampled({ dir: first.w.dir }, model, ticks, wall);
	return { first, ticks, at };
}

for (const model of MODELS) test(`${model}: a restart starts no waking unless the CPU ticks show the computer slept; then device-slept restart: true and waking`, async () => {
	const { first, ticks, at } = restarted(model);
	first.w.load = 3;
	await first.sampler.sample();
	await first.after(MIN);
	const t = first.w.at;
	ticks.ms += 130_000; // the server was down 130 s; the computer was awake
	const up = at(t + 130_000);
	up.w.load = 40;
	const levels = [(await up.sampler.sample())!.level, (await up.after(MIN)).level];
	assert.deepEqual(levels, ["green", "amber"], "a restart alone: amber at the second sample");
	assert.equal(up.w.logs.filter((l) => l.event === "device-slept").length, 0);
	const t2 = up.w.at; // the computer sleeps 30 minutes with the server down: the ticks stand still
	const woke = at(t2 + 30 * MIN);
	woke.w.load = 365;
	const s = (await woke.sampler.sample())!;
	assert.deepEqual([s.waking, s.asleepMs, s.level], [true, 30 * MIN, "green"], "the ticks stopped: a sleep across the restart, waking (its checkpoint is too old to restore a level), its load enters none");
	assert.deepEqual(woke.w.logs.find((l) => l.event === "device-slept")?.facts, { from: new Date(t2).toISOString(), to: new Date(t2 + 30 * MIN).toISOString(), wallMs: 30 * MIN, awakeMs: 0, restart: true });
});

for (const model of MODELS) test(`${model}: the first device row after the server's own sleep carries the level from before it, not green`, async () => {
	const { w, sampler, after } = sampled({}, model), dir = join(w.dir, "..");
	w.load = 30;
	await sampler.sample();
	for (let i = 0; i < 3; i++) await after(MIN);
	assert.equal(sampler.latest()!.sample.level, "red");
	const watch = createCapWatch({ dir, now: () => w.at, mono: () => w.mono, log: () => {}, budget: () => undefined, load: (slept) => loadOf(sampler.latest(), w.at, () => ({ load1: 2, cores: 14 }), "darwin", w.mono, slept), unattended: () => false, mains: async () => [], allies: () => [], tell: async () => true });
	assert.equal((await watch.tick())!.pressure, "red");
	w.at += 49 * MIN; // asleep: the look comes before the sampler's first sample after the wake
	w.mono += monoAsleep(model, 49 * MIN);
	assert.equal((await watch.tick())!.pressure, "red", "the level of before the sleep, so the slot table does not read green");
	assert.deepEqual(readSlept(dir), [[w.at - 49 * MIN, w.at]], "the server noted the sleep");
	assert.deepEqual(watch.slept(), readSlept(dir), "and keeps it in memory");
	const rows: (string | undefined)[] = [];
	for (let i = 0; i < 6; i++) (w.at += MIN), (w.mono += MIN), rows.push((await watch.tick())!.pressure);
	assert.deepEqual(rows, ["red", "red", "red", "red", "red", undefined], "a sample 6 awake minutes old is no reading");
});

for (const model of MODELS) test(`${model}: the capacity watch notes a sleep across a restart from its last look on disk`, async () => {
	const dir = tmp(), clock = fakeClock(Date.parse("2026-12-09T10:00:00Z"));
	const make = (mono: number) => createCapWatch({ dir, now: clock.now, mono: () => mono, log: () => {}, budget: () => undefined, load: () => ({ load1: 2, cores: 14 }), unattended: () => false, mains: async () => [], allies: () => [], tell: async () => true });
	await make(model === "mac" ? 9e6 : 1e6).tick();
	clock.advance(90_000);
	await make(5_000).tick(); // a new process: its monotonic clock starts again
	assert.deepEqual(readSlept(dir), [], "a restart 90 s after the last look: on time");
	const last = clock.now();
	clock.advance(3 * 3600_000);
	const third = make(7_000);
	await third.tick();
	assert.deepEqual(readSlept(dir), [[last, last + 3 * 3600_000]], "3 hours since the last look: slept or stood still");
	assert.deepEqual(third.slept(), readSlept(dir));
});

/** A capacity watch at red over the test's two clocks, with one main and the launch queue; `awake` looks once a minute on both clocks, `sleep` moves the wall clock (and the Mac's monotonic one). */
function redWatch(model: Model) {
	const root = tmp(), dir = capDir(join(root, "board")), clock = fakeClock(Date.parse("2026-12-09T10:00:00Z")), logs: string[] = [], told: string[] = [];
	let mono = 5_000_000;
	const mains: MainFacts[] = [{ session: "s-web", name: "web", workspace: "w1", role: "main", state: "idle", workers: [] }];
	const watch = createCapWatch({ dir, now: clock.now, mono: () => mono, log: (event, facts) => void logs.push(`${event} ${Object.entries(facts).map(([k, v]) => `${k}=${v}`).join(" ")}`), budget: () => undefined, load: () => ({ load1: 31, cores: 14, pressure: "red" }), unattended: () => false, mains: async () => mains, allies: () => [], tell: async () => true, grant: async (_s, text) => (told.push(text), true) });
	writeCap(dir, { v: 1, session: "s-web", updated: clock.now(), doing: [], ready: [], open: 0 });
	const queue = createQueue(queueDir(dir), clock.now);
	const awake = async (minutes: number) => { for (let i = 0; i < minutes; i++) (clock.advance(MIN), (mono += MIN), await watch.tick()); };
	const sleep = (ms: number) => void (clock.advance(ms), (mono += monoAsleep(model, ms)));
	return { dir, clock, logs, told, watch, queue, awake, sleep, grants: () => logs.filter((l) => l.startsWith("admit-granted ")) };
}

for (const model of MODELS) test(`${model}: a ticket queued before a 3-hour sleep is not granted by the maximum wait at wake, only after 60 awake minutes`, async () => {
	const { told, watch, queue, awake, sleep, grants } = redWatch(model);
	queue.add({ session: "s-web", name: "web-test", tier: "normal", points: 1 });
	await watch.tick();
	await awake(6);
	sleep(3 * 3600_000);
	await watch.tick();
	assert.deepEqual(told, [], "6 awake minutes: the maximum wait has not come");
	await awake(53);
	assert.deepEqual(told, [], "59 awake minutes");
	await awake(1);
	assert.deepEqual(told, ["sb: «web-test» may start now (it waited over 60 min at full load); call subagent with that name within 10 min."]);
	assert.match(grants()[0]!, /\bwaitedMs=14400000 awakeMs=3600000 level=red why=maxwait\b/);
});

// Decided 2026-12-10: the 15 minutes between maximum-wait grants count awake time too, so a second ticket is not granted right at the wake because wall time passed in the sleep; a grant's 10-minute life stays wall time.
for (const model of MODELS) test(`${model}: the pace between maximum-wait grants counts awake time: a second ticket is not granted at the wake`, async () => {
	const { told, watch, queue, awake, sleep, grants } = redWatch(model);
	queue.add({ session: "s-web", name: "web-a", tier: "normal", points: 1 });
	queue.add({ session: "s-web", name: "web-b", tier: "normal", points: 1 });
	await watch.tick();
	await awake(60);
	assert.equal(told.length, 1, "the first ticket after 60 awake minutes");
	await awake(1);
	sleep(3 * 3600_000);
	await watch.tick();
	assert.equal(told.length, 1, "1 awake minute since the last maximum-wait grant: none at the wake");
	await awake(13);
	assert.equal(told.length, 1, "14 awake minutes");
	await awake(1);
	assert.equal(told.length, 2, "15 awake minutes");
	assert.ok(grants().every((l) => / why=maxwait /.test(l)));
});

// RV-W2-F002: the lid closed Friday evening with a 20-second dark wake each hour. The spans are kept 14 days, so a ticket queued before them and a red seen before them still count them out after the weekend.
for (const model of MODELS) test(`${model}: a weekend with the lid closed and hourly dark wakes grants nothing by the maximum wait and sends no red notice`, async () => {
	const { dir, clock, told, watch, queue, awake, sleep } = redWatch(model), notices: string[] = [];
	const notice = createRedNotice({ dir, now: clock.now, log: () => {}, head: () => true, tellHead: async (text) => (notices.push(text), true), sessions: () => [], procs: async () => [], cwds: async () => new Map(), exes: async () => new Map(), platform: "darwin", home: "/Users/u" });
	queue.add({ session: "s-web", name: "web-test", tier: "normal", points: 1 });
	await notice.look((await watch.tick())!, watch.slept());
	await awake(10); // 10 awake minutes of red, then the lid closes
	for (let h = 1; h <= 50; h++) {
		sleep(3600_000 - 20_000);
		clock.advance(20_000);
		await notice.look((await watch.tick())!, watch.slept());
	}
	assert.deepEqual([told, notices], [[], []], "about 27 minutes awake in 50 hours: no grant, no notice");
	assert.ok(asleepIn(watch.slept(), clock.now() - 50 * 3600_000, clock.now()) >= 49 * 3600_000, "every night of the weekend kept");
});

test("past 500 spans the two oldest merge, none is dropped: the sleep they cover stays asleep", () => {
	const dir = tmp(), H = 3600_000, t0 = Date.parse("2026-12-01T00:00:00Z");
	let spans: Slept[] = [];
	for (let i = 0; i < SLEPT_MAX + 3; i++) spans = noteSlept(dir, spans, [t0 + i * 30 * MIN, t0 + i * 30 * MIN + 20 * MIN], t0 + i * 30 * MIN + 20 * MIN);
	assert.equal(spans.length, SLEPT_MAX);
	assert.deepEqual(spans[0], [t0, t0 + 110 * MIN], "the four oldest merged into one: the gaps between them count asleep, which only delays");
	assert.deepEqual(readSlept(dir), spans);
	assert.equal(awakeBetween(spans, t0, t0 + 150 * MIN), 20 * MIN, "the awake minutes after the merged span");
	writeFileSync(join(dir, "_slept.json"), JSON.stringify({ v: 1, slept: Array.from({ length: 700 }, (_, i) => [t0 + i * H, t0 + i * H + 30 * MIN]) }));
	const read = readSlept(dir);
	assert.equal(read.length, SLEPT_MAX, "a longer file reads bounded");
	assert.equal(read[0]![0], t0, "from its oldest span");
	const now = t0 + 30 * 24 * H;
	assert.deepEqual(noteSlept(dir, [[t0, t0 + H], [now - 13 * 24 * H, now - 13 * 24 * H + H]], [now - MIN, now], now), [[now - 13 * 24 * H, now - 13 * 24 * H + H], [now - MIN, now]], "kept 14 days");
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

test("the red notice's 30 minutes count awake time only, from the watch's list in memory: a file that did not write counts nothing awake", async () => {
	const dir = tmp(), clock = fakeClock(Date.parse("2026-12-09T10:00:00Z")), told: string[] = [], since = clock.now();
	const notice = createRedNotice({ dir, now: clock.now, log: () => {}, head: () => true, tellHead: async (text) => (told.push(text), true), sessions: () => [], procs: async () => [], cwds: async () => new Map(), exes: async () => new Map(), platform: "darwin", home: "/Users/u" });
	const red = { pressure: "red" as const, levelSince: since, load1: 30, cores: 14 };
	const slept: Slept[] = [[since + 5 * MIN, since + 185 * MIN]]; // the server saw the computer asleep 3 hours
	writeFileSync(join(dir, "_slept.json"), "{not json"); // its write failed (RV-W2-F003): the disk says nothing
	clock.advance(190 * MIN);
	await notice.look(red, slept);
	assert.deepEqual(told, [], "190 minutes of wall time, 10 awake");
	clock.advance(20 * MIN - 1);
	await notice.look(red, slept);
	assert.deepEqual(told, []);
	clock.advance(1);
	await notice.look(red, slept);
	assert.equal(told.length, 1, "30 awake minutes");
	assert.match(told[0]!, /^capacity red-30m · this computer has been red for 30 min awake \(since \d\d:\d\d; asleep 180 min of it\)\./);
});

test("a sleep whose file write fails is still in the watch's list, which the red notice reads", async () => {
	const dir = tmp(), clock = fakeClock(Date.parse("2026-12-09T10:00:00Z")), logs: string[] = [];
	mkdirSync(join(dir, "_slept.json")); // nothing can be written there
	const watch = createCapWatch({ dir, now: clock.now, mono: () => 1e6, log: (event) => void logs.push(event), budget: () => undefined, load: () => ({ load1: 2, cores: 14 }), unattended: () => false, mains: async () => [], allies: () => [], tell: async () => true });
	await watch.tick();
	clock.advance(3 * 3600_000);
	await watch.tick();
	assert.ok(logs.includes("capacity-error"));
	assert.deepEqual(watch.slept(), [[clock.now() - 3 * 3600_000, clock.now()]]);
});

for (const model of MODELS) test(`${model}: heavy-taken and heavy-released carry the awake time beside the wall time`, () => {
	const base = tmp(), logs: string[] = [];
	let wall = Date.parse("2026-12-09T10:00:00Z"), mono = 1_000_000;
	const table = openTable({ dir: join(base, "locks", "heavy"), now: () => wall, mono: () => mono, slots: () => ({ total: 1, inForce: slotsInForce(1, "green"), level: "green", rowAt: wall }), log: (event, facts) => void logs.push(`${event} ${JSON.stringify(facts)}`) });
	const req = (name: string) => ({ session: `s-${name}`, name, label: `web ${name}`, class: "test" as const, tier: "normal" as const, head: "npm test" });
	const a = table.ticket(req("a")).try().held!, b = table.ticket(req("b"));
	assert.equal(b.try().held, undefined);
	a.release();
	(wall += 2000), (mono += 2000);
	(wall += 3 * 3600_000), (mono += monoAsleep(model, 3 * 3600_000)); // asleep
	assert.equal(b.try().held, undefined, "the look after a sleep takes nothing for a minute (W1)");
	(wall += 61_000), (mono += 60_999.75); // fractional monotonic time rounds up in heavy-taken
	const held = b.try().held!;
	assert.ok(held);
	// On the Mac the late look's step counts nothing, its 2 s awake before the sleep included: the cost of a clock that runs through sleep, which only errs late.
	const taken = JSON.parse(logs.filter((l) => l.startsWith("heavy-taken "))[1]!.slice("heavy-taken ".length));
	assert.deepEqual([taken.waitedMs, taken.awakeMs], [3 * 3600_000 + 63_000, model === "mac" ? 61_000 : 63_000]);
	(wall += 30_000), (mono += 29_999.75); // likewise in heavy-released
	held.beat();
	(wall += 2 * 3600_000), (mono += monoAsleep(model, 2 * 3600_000)); // asleep while it holds
	(wall += 1000), (mono += 1000);
	held.release();
	const released = JSON.parse(logs.filter((l) => l.startsWith("heavy-released ")).at(-1)!.slice("heavy-released ".length));
	assert.deepEqual([released.heldMs, released.awakeMs], [2 * 3600_000 + 31_000, model === "mac" ? 30_000 : 31_000]);
});

// Review RV3-F002: a look that runs over its interval makes the next step late, which counts asleep; such looks are logged, so the field shows whether they happen.
test("a capacity look that runs over its interval logs capacity-look-slow with its length; one within it logs nothing", async () => {
	const dir = tmp(), clock = fakeClock(Date.parse("2026-12-09T10:00:00Z")), logs: string[] = [];
	let takes = 30_000, mono = 1e6;
	const watch = createCapWatch({ dir, now: clock.now, mono: () => mono, every: MIN, log: (event, facts) => void logs.push(`${event} ${JSON.stringify(facts)}`), budget: () => undefined, load: () => ({ load1: 2, cores: 14 }), unattended: () => false,
		mains: async () => (clock.advance(takes), (mono += takes), []), allies: () => [], tell: async () => true });
	await watch.tick();
	assert.deepEqual(logs.filter((l) => l.startsWith("capacity-look-slow")), [], "30 s: within its minute");
	takes = 130_000;
	await watch.tick();
	assert.deepEqual(logs.filter((l) => l.startsWith("capacity-look-slow")), ['capacity-look-slow {"ms":130000,"everyMs":60000}']);
});
