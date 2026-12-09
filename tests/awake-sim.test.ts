import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { capDir, writeCap } from "../src/capacity.ts";
import { createQueue, queueDir } from "../src/capqueue.ts";
import { openTable, slotsInForce } from "../src/heavyslots.ts";
import { readSlept, SLEPT_FILE, SLEPT_MAX } from "../src/server/awake.ts";
import { createCapWatch, loadOf } from "../src/server/capwatch.ts";
import { createLoadSampler, type LoadSample } from "../src/server/loadsampler.ts";
import { createRedNotice } from "../src/server/rednotice.ts";

// Seeded simulation of awake time (docs/specs/2026-12-09-load-allocation.md §4, Q6; review RV-W2, whose scripts this keeps). The simulation owns the wall clock, the monotonic clock and the truth: the
// awake time the machine really had. It interleaves awake time, sleeps of seconds to hours, a weekend's hourly dark wakes, stalls both clocks see, wall-clock steps, server restarts (a new process,
// whose monotonic clock starts again), queued launches, damaged `_slept.json` files and spells when it cannot be written (a full disk), samples and capacity looks with the red notice beside them, and checks after each step:
//   S1  a waking sample never changes the level;          S2  a sample after a sleep the process can see is waking;
//   S3  waking begins only after a real sleep, never after a stall or a restart alone (review RV3-F001; the CPU ticks of `os.cpus()` run only while awake);
//   L1  a look whose sample is under 5 truly awake minutes old carries its level (the first row after a sleep keeps the level);
//   Q1  no maximum-wait grant before 60 truly awake minutes; Q2  0 ≤ awakeMs ≤ waitedMs;  Q3  maximum-wait grants at least 15 truly awake minutes apart;
//   R1  the red notice only after 30 truly awake minutes of red;
//   F1  `_slept.json` stays readable with at most 500 spans; F2  a damaged file reads as valid spans only, and nothing throws.
// Clock models: `stops` (Linux: the monotonic clock stops in a suspend) and `mac` (Node's clock on macOS runs on through a sleep). What a model cannot see is left out of its runs, as no rule could
// count it: on the Mac a sleep no longer than a look's interval + 60 s (it hides in an on-time step), and a wall-clock step in the same gap as a sleep; across a restart (no monotonic clock to compare)
// the same short sleeps, and a damaged file (the list in memory is gone with the process). A run spans under 12 days, inside the 14 days the spans are kept. Each failure names its seed and step.
// The anchor runs the fixed seeds below in seconds; a longer search: `AWAKE_SIM_RUNS=200 AWAKE_SIM_FIRST=1000 npm run test:one -- tests/awake-sim.test.ts` (seeds per configuration, and an offset).

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, GB = 1024 ** 3;
const RUNS = Number(process.env.AWAKE_SIM_RUNS) || undefined, OFFSET = Number(process.env.AWAKE_SIM_FIRST) || 0;
type Model = "stops" | "mac";
/** `red`: the load holds the device red, a look follows a sample and awake steps are at most the sampler's minute, so the maximum wait and its pace (Q1, Q3) are what grants. */
interface Config { model: Model; seeds: number; steps: number; restarts?: boolean; short?: boolean; clockSteps?: boolean; corrupt?: boolean; red?: boolean }

function mulberry32(a: number) {
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

async function serverRun(c: Config, seed: number): Promise<string[]> {
	const rnd = mulberry32(seed), pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!, between = (a: number, b: number) => Math.floor(a + rnd() * (b - a));
	const root = mkdtempSync(join(tmpdir(), "psb-awake-sim-")), cap = capDir(join(root, "board")), loadDir = join(cap, "load"), trace: string[] = [], bad: string[] = [];
	const start = Date.UTC(2026, 11, 9, 9, 0);
	let wall = start, mono = 0, truth = 0, ticks = 7e6, steppedBack = false, sleptSince = 0, steppedSince = false, wasWaking = false, load = 5, logs: { event: string; facts: Record<string, unknown> }[] = [], told: string[] = [];
	const fail = (i: number, prop: string, detail: string) => bad.push(`${c.model} seed=${seed} step=${i} ${prop}: ${detail}\n    ${trace.slice(-12).join("\n    ")}`);
	const log = (event: string, facts: Record<string, unknown>) => void logs.push({ event, facts });
	const mains = [{ session: "s-web", name: "web", workspace: "w1", role: "main" as const, state: "idle" as const, workers: [] }];
	writeCap(cap, { v: 1, session: "s-web", updated: wall, doing: [], ready: [], open: 0 });
	const queue = createQueue(queueDir(cap), () => wall), tickets = new Map<string, number>(), looks = new Map<number, number>();
	let sampler!: ReturnType<typeof createLoadSampler>, watch!: ReturnType<typeof createCapWatch>, notice!: ReturnType<typeof createRedNotice>;
	let prevLevel: string | undefined, sinceSample = { asleep: 0, any: false }, lastSampleTruth: number | undefined, lastMaxwait: number | undefined;
	const boot = () => {
		mono = between(1_000, 1e7); // a new process: its monotonic clock starts anywhere
		sampler = createLoadSampler({
			dir: loadDir, now: () => wall, mono: () => mono, log, platform: "darwin",
			os: { loadavg: () => [load, 1, 1], cores: () => 14, cpus: () => [{ times: { user: ticks, nice: 0, sys: 0, idle: 0, irq: 0 } }], totalmem: () => 48 * GB, availableMemory: () => 24 * GB },
			listSwap: async () => [], swap: async () => "total = 0.00M  used = 0.00M  free = 0.00M", self: { cpu: () => ({ user: 0, system: 0 }), rss: () => 1, lag: () => ({ p99: 5, max: 40 }) },
		});
		watch = createCapWatch({ dir: cap, now: () => wall, mono: () => mono, log, budget: () => undefined, load: (slept) => loadOf(sampler.latest(), wall, () => ({ load1: 2, cores: 14 }), "darwin", mono, slept), unattended: () => false, mains: async () => mains, allies: () => [], tell: async () => true, grant: async (_s, text) => (told.push(text), true) }, sampler.latest()?.sample.level ?? null);
		notice = createRedNotice({ dir: cap, now: () => wall, log, head: () => true, tellHead: async (text) => (told.push(`NOTICE ${text}`), true), sessions: () => [], procs: async () => [], cwds: async () => new Map(), exes: async () => new Map(), platform: "darwin", home: "/Users/u" });
		prevLevel = sampler.latest()?.sample.level;
		wasWaking = false;
		sinceSample = { asleep: 0, any: false };
		lastSampleTruth = undefined;
	};
	const awake = (ms: number) => void ((wall += ms), (mono += ms), (truth += ms), (ticks += ms));
	const sleep = (ms: number) => void ((wall += ms), (mono += c.model === "mac" ? ms : 0), (sinceSample.asleep += ms), (sleptSince += ms));
	/** Sleeps a model can see: on the Mac, or across a restart, only those past a look's interval + 60 s. */
	const sleepMs = () => (wall - start > 12 * DAY ? 0 : pick(c.short ? [between(5_000, 2 * MIN), between(2 * MIN, HOUR), between(HOUR, 6 * HOUR), between(6 * HOUR, 12 * HOUR)] : [between(2 * MIN + 1_000, HOUR), between(HOUR, 6 * HOUR), between(6 * HOUR, 12 * HOUR)]));
	const look = async (i: number) => {
		logs = [];
		told = [];
		const latest = sampler.latest(), since = latest && !latest.restored && lastSampleTruth !== undefined ? truth - lastSampleTruth : undefined;
		const dev = await watch.tick();
		looks.set(wall, truth);
		trace.push(`${i} look -> ${dev?.pressure}`);
		if (dev && since !== undefined && since < 5 * MIN && !steppedBack && dev.pressure !== latest!.sample.level) fail(i, "L1 a row lost the level of a sample under 5 awake minutes old", `sample ${latest!.sample.level}, row ${dev.pressure}, ${since} ms`);
		for (const l of logs.filter((x) => x.event === "admit-granted")) {
			const id = String(l.facts.id), a = Number(l.facts.awakeMs), w = Number(l.facts.waitedMs), at = tickets.get(id);
			if (!(a >= 0) || (!steppedBack && a > w)) fail(i, "Q2 awakeMs outside [0, waitedMs]", `awakeMs=${a} waitedMs=${w}`);
			if (l.facts.why === "maxwait") {
				if (at !== undefined && truth - at < 60 * MIN) fail(i, "Q1 a maximum-wait grant before 60 awake minutes", `truly ${Math.round((truth - at) / MIN)} min, counted ${Math.round(a / MIN)}, wall ${Math.round(w / MIN)}`);
				if (lastMaxwait !== undefined && truth - lastMaxwait < 15 * MIN - 1_000) fail(i, "Q3 maximum-wait grants under 15 awake minutes apart", `${truth - lastMaxwait} ms`);
				lastMaxwait = truth;
			}
			queue.remove(id);
			tickets.delete(id);
		}
		for (const id of [...tickets.keys()]) if (!existsSync(join(queueDir(cap), `${id}.json`))) tickets.delete(id);
		const file = join(cap, SLEPT_FILE);
		if (existsSync(file)) {
			try {
				const raw = JSON.parse(readFileSync(file, "utf8")) as { slept?: unknown[] } | null;
				if (Array.isArray(raw?.slept) && raw.slept.length > SLEPT_MAX) fail(i, "F1 _slept.json over 500 spans", String(raw.slept.length));
			} catch { /* damaged by the simulation; the next noted sleep writes it anew */ }
		}
		if (!dev) return;
		await notice.look(dev, watch.slept());
		for (const text of told.filter((x) => x.startsWith("NOTICE "))) {
			const at = dev.levelSince !== undefined ? looks.get(dev.levelSince) : undefined;
			if (at !== undefined && truth - at < 30 * MIN) fail(i, "R1 the red notice before 30 awake minutes", `truly ${Math.round((truth - at) / MIN)} min; ${text.split("\n")[0]}`);
		}
	};
	/** As the server starts them (capops.ts `startCap`, loadsampler.ts `startLoadSampler`): one sample and one look at once. */
	const sample = async (i: number) => {
		const s: LoadSample | undefined = await sampler.sample();
		trace.push(`${i} sample load=${load} -> ${s?.level}${s?.waking ? " waking" : ""}`);
		if (!s) return;
		if (s.waking && prevLevel !== undefined && s.level !== prevLevel) fail(i, "S1 a waking sample changed the level", `${prevLevel} -> ${s.level}`);
		if (sinceSample.any && sinceSample.asleep >= (c.model === "mac" ? 2 * MIN + 1 : MIN) && !s.waking && !steppedBack) fail(i, "S2 a sample after a sleep is not waking", `asleep ${sinceSample.asleep} ms`);
		if (s.waking && !wasWaking && sleptSince === 0 && !steppedSince) fail(i, "S3 waking began with no sleep", `${s.asleepMs ?? "?"} ms counted asleep`);
		(prevLevel = s.level), (sinceSample = { asleep: 0, any: true }), (lastSampleTruth = truth), (wasWaking = Boolean(s.waking)), (sleptSince = 0), (steppedSince = false);
	};
	const restart = async (i: number) => (boot(), await sample(i), await look(i));
	try {
		await restart(-1);
		for (let i = 0; i < c.steps; i++) {
			const r = rnd();
			if (r < 0.28) (awake(between(1_000, c.red ? MIN : 2 * MIN)), trace.push(`${i} awake`));
			else if (r < 0.36) ((ms) => (sleep(ms), trace.push(`${i} sleep ${ms}`)))(sleepMs());
			else if (r < 0.37 && wall - start < 10 * DAY) {
				const n = between(5, 40);
				trace.push(`${i} lid closed, ${n} dark wakes`);
				for (let k = 0; k < n; k++) (sleep(HOUR - 20_000), awake(20_000), await look(i));
			} else if (r < 0.40) ((ms) => (awake(ms), trace.push(`${i} stall ${ms}`)))(between(30_000, 15 * MIN));
			else if (r < 0.42 && c.clockSteps) ((ms) => ((wall += ms), (steppedSince = true), ms < 0 && (steppedBack = true), trace.push(`${i} clock step ${ms}`)))(pick([-1, 1]) * between(MIN, 2 * HOUR));
			else if (r < 0.44 && c.restarts) (trace.push(`${i} restart`), await restart(i));
			else if (r < 0.49) {
				if (tickets.size < (c.red ? 12 : 6)) ((t) => (tickets.set(t.id, truth), trace.push(`${i} queue ${t.id}`)))(queue.add({ session: "s-web", name: `w${i}`, tier: pick(["low", "normal", "high"] as const), points: 1 }).ticket);
			} else if (r < 0.495 && c.corrupt) {
				rmSync(join(cap, SLEPT_FILE), { recursive: true, force: true });
				mkdirSync(join(cap, SLEPT_FILE)); // nothing can be written there, as on 12-09's full disk, until the next damage
				trace.push(`${i} _slept.json cannot be written`);
			} else if (r < 0.50 && c.corrupt) {
				rmSync(join(cap, SLEPT_FILE), { recursive: true, force: true });
				writeFileSync(join(cap, SLEPT_FILE), pick(["{not json", "null", '{"slept": [[1, "x"], {"a":1}, [5, 2], [3, 9]]}', '{"slept": 7}', ""]));
				trace.push(`${i} damaged _slept.json`);
				if (readSlept(cap).some(([a, b]) => !(b > a))) fail(i, "F2 readSlept kept a bad span", JSON.stringify(readSlept(cap)));
			} else if (r < 0.75) {
				load = pick(c.red ? [60, 200, 365] : [3, 8, 15, 30, 60, 200, 365]);
				if (c.red) awake(between(50_000, MIN)); // the sampler's minute: red is entered by load held 3 minutes
				await sample(i);
			} else {
				if (c.red) await sample(i); // the sampler's minute comes before the look's, so the row reads red
				await look(i);
			}
		}
	} catch (error) {
		fail(-1, "F2 threw", String((error as Error).stack).slice(0, 400));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
	return bad;
}

const CONFIGS: (Config & { name: string; first: number })[] = [
	// Seed 26: the red notice's count read from a file that could not be written (RV-W2-F003) told a red after 2 awake minutes.
	{ name: "stops, short sleeps, clock steps, damaged files", model: "stops", first: 15, seeds: 12, steps: 220, short: true, clockSteps: true, corrupt: true },
	// Seed 144: a sleep the server slept through a restart (RV-W2-F004) let a ticket with 8 awake minutes through by the maximum wait.
	{ name: "stops, restarts", model: "stops", first: 133, seeds: 12, steps: 220, restarts: true },
	{ name: "mac, restarts", model: "mac", first: 201, seeds: 12, steps: 220, restarts: true },
	{ name: "mac, damaged files", model: "mac", first: 301, seeds: 12, steps: 220, corrupt: true },
	{ name: "stops, red throughout, restarts", model: "stops", first: 401, seeds: 8, steps: 220, restarts: true, red: true },
	{ name: "mac, red throughout, restarts", model: "mac", first: 501, seeds: 8, steps: 220, restarts: true, red: true },
];
for (const c of CONFIGS.map((x) => ({ ...x, first: x.first + OFFSET, seeds: RUNS ?? x.seeds }))) test(`awake-time simulation: ${c.name} (seeds ${c.first}..${c.first + c.seeds - 1}, ${c.steps} steps)`, async () => {
	const bad: string[] = [];
	for (let s = c.first; s < c.first + c.seeds; s++) bad.push(...(await serverRun(c, s)));
	assert.deepEqual(bad.slice(0, 3), [], `${bad.length} violations`);
});

// The slot table's `awakeMs` (heavy-taken, heavy-released): one process's waiters and holders, the same clocks. H1 it is never below 0, H2 never over the wall time, H3 never over the true awake time.
function heavyRun(model: Model, seed: number): string[] {
	const rnd = mulberry32(seed), between = (a: number, b: number) => Math.floor(a + rnd() * (b - a)), pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
	const root = mkdtempSync(join(tmpdir(), "psb-awake-heavy-")), trace: string[] = [], bad: string[] = [];
	let wall = Date.UTC(2026, 11, 9, 9, 0), mono = 1e6, truth = 0, logs: { event: string; facts: Record<string, number> }[] = [];
	const table = openTable({ dir: join(root, "locks", "heavy"), now: () => wall, mono: () => mono, alive: () => true, writer: () => true, slots: () => ({ total: 2, inForce: slotsInForce(2, "green"), level: "green", rowAt: wall }), log: (event, facts) => void logs.push({ event, facts: facts as Record<string, number> }) });
	type Held = NonNullable<ReturnType<ReturnType<typeof table.ticket>["try"]>["held"]>;
	const waiting: { t: ReturnType<typeof table.ticket>; at: number }[] = [], held: { h: Held; at: number }[] = [];
	const check = (i: number, event: string, wallMs: number, at: number) => {
		const f = logs.find((l) => l.event === event)?.facts;
		if (!f) return;
		if (!(f.awakeMs! >= 0)) bad.push(`${model} seed=${seed} step=${i} H1 ${event} awakeMs ${f.awakeMs}`);
		if (f.awakeMs! > wallMs) bad.push(`${model} seed=${seed} step=${i} H2 ${event} awakeMs ${f.awakeMs} over ${wallMs}`);
		if (f.awakeMs! > truth - at) bad.push(`${model} seed=${seed} step=${i} H3 ${event} counts asleep time: ${f.awakeMs} > ${truth - at}\n    ${trace.slice(-8).join("\n    ")}`);
	};
	try {
		for (let i = 0; i < 300; i++) {
			const r = rnd();
			logs = [];
			if (r < 0.3) ((ms) => ((wall += ms), (mono += ms), (truth += ms), trace.push(`${i} awake ${ms}`)))(between(500, 90_000));
			else if (r < 0.4) ((ms) => ((wall += ms), (mono += model === "mac" ? ms : 0), trace.push(`${i} sleep ${ms}`)))(pick(model === "mac" ? [between(2 * MIN, HOUR), between(HOUR, 8 * HOUR)] : [between(5_000, 2 * MIN), between(2 * MIN, HOUR), between(HOUR, 8 * HOUR)]));
			else if (r < 0.43) ((ms) => ((wall += ms), (mono += ms), (truth += ms), trace.push(`${i} stall ${ms}`)))(between(10_000, 10 * MIN));
			else if (r < 0.55) {
				const t = table.ticket({ session: `s${i}`, name: `n${i}`, label: `l${i}`, class: "test", tier: "normal", head: "npm test" }), got = t.try().held, w0 = wall;
				if (got) (held.push({ h: got, at: truth }), check(i, "heavy-taken", 0, truth));
				else waiting.push({ t, at: truth });
				trace.push(`${i} ticket${got ? " taken" : ""} ${w0}`);
			} else if (r < 0.8 && waiting.length) {
				const w = pick(waiting), got = w.t.try().held;
				if (got) (waiting.splice(waiting.indexOf(w), 1), held.push({ h: got, at: truth }), check(i, "heavy-taken", got.waitedMs, w.at));
				trace.push(`${i} try${got ? " taken" : ""}`);
			} else if (r < 0.9 && held.length) (pick(held).h.beat(), trace.push(`${i} beat`));
			else if (held.length) {
				const x = pick(held), before = wall;
				x.h.release();
				held.splice(held.indexOf(x), 1);
				check(i, "heavy-released", logs.find((l) => l.event === "heavy-released")?.facts.heldMs ?? before, x.at);
				trace.push(`${i} release`);
			}
		}
	} finally {
		for (const x of held) x.h.release();
		rmSync(root, { recursive: true, force: true });
	}
	return bad;
}

for (const model of ["stops", "mac"] as const) test(`awake-time simulation: the slot table's awakeMs, ${model} (seeds ${1 + OFFSET}..${OFFSET + (RUNS ?? 30)}, 300 steps)`, () => {
	const bad: string[] = [];
	for (let s = 1 + OFFSET; s <= OFFSET + (RUNS ?? 30); s++) bad.push(...heavyRun(model, s));
	assert.deepEqual(bad.slice(0, 3), [], `${bad.length} violations`);
});
