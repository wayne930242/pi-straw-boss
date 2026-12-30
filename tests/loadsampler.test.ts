import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { createLoadSampler, memoryCritical, type LoadSample, type SamplerDeps } from "../src/server/loadsampler.ts";
import { pressureOf } from "../src/capacity.ts";
import { redText } from "../src/redwhy.ts";
import { loadOf } from "../src/server/capwatch.ts";
import { busyShare, cpuTimes, meminfo, swapUsedMb } from "../src/server/load.ts";

// The local load monitor (docs/specs/2026-12-03-priority-load.md §8): one sample a minute in the sb server, read per platform with no process spawned (but macOS swap every 10 minutes), every
// reading fail-soft (unknown, green, logged once), an overlapping sample skipped, one JSON line a minute in a day file that rolls at midnight and is kept 14 days.

const MIN = 60_000, GB = 1024 ** 3;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "psb-load-")); dirs.push(d); return d; };
/** Local midnight-relative times, so the day files roll where this machine's midnight is. */
const local = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const day = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const cpu = (idle: number, busy: number) => ({ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } });

/** A sampler over fakes: a clock, a log, and `os` readings that each test replaces. */
function world(o: Partial<SamplerDeps> & { at?: number } = {}) {
	const w = { at: o.at ?? local(2026, 12, 3), logs: [] as { event: string; facts: Record<string, unknown> }[], dir: o.dir ?? join(tmp(), "load") };
	const sampler = createLoadSampler({
		dir: w.dir, now: () => w.at, log: (event, facts) => void w.logs.push({ event, facts }), platform: "darwin",
		os: { loadavg: () => [7, 6, 5], cores: () => 14, cpus: () => [cpu(100, 100)], totalmem: () => 48 * GB, availableMemory: () => 12 * GB },
		listSwap: async () => [],
		swap: async () => "total = 14336.00M  used = 12902.50M  free = 1433.50M  (encrypted)",
		self: { cpu: () => ({ user: 0, system: 0 }), rss: () => 300 * 1024 * 1024, lag: () => ({ p99: 12, max: 40 }) },
		...o,
	});
	return { w, sampler, lines: (at = w.at) => { const f = join(w.dir, `${day(at)}.jsonl`); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l) as LoadSample) : []; } };
}

test("a local Mac red trial shortens both exit clocks only for seven wall days", async () => {
	const start = local(2026, 12, 3), end = start + 7 * 1440 * MIN, dir = tmp(), file = join(dir, "red-trial-start");
	const read = async (at: number, platform: NodeJS.Platform = "darwin", root = dir) => {
		const { sampler } = world({ at, platform, dir: root, readText: async () => "" });
		await sampler.sample();
		return loadOf(sampler.latest(), at, () => ({ load1: 1, cores: 1 }), platform);
	};
	for (const bad of ["", "bogus", "1e12", `${start}.5`, `${start + 1}`]) {
		writeFileSync(file, bad);
		assert.equal((await read(start)).redTrialStart, undefined);
	}
	writeFileSync(file, `${start}\n`);
	const row = await read(start);
	assert.equal(row.redTrialStart, start);
	assert.equal((await read(start, "linux")).redTrialStart, undefined);
	assert.equal((await read(start, "darwin", tmp())).redTrialStart, undefined);
	assert.equal((await read(end - 1)).redTrialStart, start);
	assert.equal((await read(end)).redTrialStart, undefined);
	assert.match(redText({ ...row, swapGrowPct: 6 }, undefined, start), /in 10 min.*figure for 5 min/);
	assert.match(redText(row, undefined, end), /figure for 10 min/);
	for (const [since, clearFrom] of [[start, start - MIN], [start - MIN, start]]) {
		const red = { level: "red" as const, hot: 0, since, clearFrom };
		assert.equal(pressureOf(red, row, start + 5 * MIN - 1).level, "red");
		assert.equal(pressureOf(red, row, start + 5 * MIN).level, "amber");
		assert.equal(pressureOf(red, {}, start + 5 * MIN).level, "red");
	}
	const { w, sampler, lines } = world({ at: start, dir, os: { loadavg: () => [30, 0, 0], cores: () => 14 } });
	for (let i = 0; i <= 3; i++, w.at += MIN) assert.equal((await sampler.sample())!.level, ["green", "amber", "amber", "red"][i]);
	assert.equal(lines().at(-1)?.redTrialStart, start);
	const restart = world({ at: w.at, dir, os: { loadavg: () => [1, 0, 0], cores: () => 14, availableMemory: () => 24 * GB, totalmem: () => 48 * GB } });
	for (let i = 0; i <= 10; i++, restart.w.at += MIN) assert.equal((await restart.sampler.sample())!.level, i < 5 ? "red" : i < 10 ? "amber" : "green");
	w.at = end;
	assert.equal((await sampler.sample())!.redTrialStart, undefined);
});

test("allocated swap sums only swapfiles and growth drops an old minimum after eleven samples", async () => {
	let size = 0, calls = 0;
	const { w, sampler } = world({ listSwap: async () => ["swapfile0", "swapfile1", "unrelated"], swapBytes: async p => { assert.match(p, /swapfile[01]$/); return size; }, swap: async () => (calls++, "used = 1M") });
	for (let i = 0; i <= 11; i++, w.at += MIN) {
		size = (i ? 6 : 0) * GB;
		const s = (await sampler.sample())!;
		assert.equal(s.swapPct, i ? 25 : 0);
		assert.equal(s.swapGrowPct, i && i <= 10 ? 25 : 0);
	}
	assert.equal(calls, 2);
});

test("late ticks keep the eleventh sample as the growth baseline", async () => {
	let size = 0;
	const { w, sampler } = world({ listSwap: async () => ["swapfile0"], swapBytes: async () => size });
	let s: LoadSample | undefined;
	for (let i = 0; i <= 10; i++, w.at += MIN + 1000) {
		size = (i ? 6 : 0) * GB;
		s = (await sampler.sample())!;
	}
	assert.equal(s!.swapGrowPct, 12.5, "ten ticks 61 s apart still measure against the first");
});

test("missing swap directory is unknown once", async () => {
	const { w, sampler } = world({listSwap: async () => { throw Error("ENOENT"); }});
	for (let i = 0; i < 2; i++) assert.equal((await sampler.sample())!.swapPct, undefined);
	assert.equal(w.logs.filter(l => l.facts.metric === "swapfiles").length, 1);
});

test("the readings' parsers: CPU busy from two cpus() snapshots, /proc/meminfo, macOS vm.swapusage", () => {
	const a = cpuTimes([cpu(100, 50), cpu(100, 50)])!, b = cpuTimes([cpu(130, 120), cpu(110, 140)])!;
	assert.deepEqual(a, { idle: 200, total: 300 });
	assert.equal(busyShare(a, b), 80, "Δidle 40 of Δtotal 200: 80 % busy");
	assert.equal(busyShare(b, b), undefined, "no time passed: unknown");
	assert.equal(cpuTimes([]), undefined);
	const text = "MemTotal:       16384000 kB\nMemFree:         1000000 kB\nMemAvailable:    4096000 kB\nSwapTotal:       2097152 kB\nSwapFree:        1048576 kB\n";
	assert.deepEqual(meminfo(text), { memPct: 25, swapMb: 1024, swapPct: 6.4 });
	assert.deepEqual(meminfo("MemTotal: 0 kB\n"), {}, "nothing usable: both unknown");
	assert.equal(swapUsedMb("total = 2048.00M  used = 1234.50M  free = 813.50M  (encrypted)"), 1234.5);
	assert.equal(swapUsedMb("total = 2.00G  used = 1.50G  free = 0.50G"), 1536);
	assert.equal(swapUsedMb("garbage"), undefined);
});

test("memory is critically short only at the kernel's level 4 on macOS; another system, or a level that cannot be read, never says so", async () => {
	for (const [level, critical] of [["1\n", false], ["2\n", false], ["4\n", true]] as const) assert.equal(await memoryCritical("darwin", async () => level), critical);
	assert.equal(await memoryCritical("darwin", async () => { throw new Error("sysctl is not found"); }), false);
	assert.equal(await memoryCritical("linux", async () => "4"), false);
});

test("on Windows the CPU is the busy share of os.cpus() deltas, the load is not read, and swap is unknown and logged once", async () => {
	let times = [cpu(1000, 1000)], loadRead = 0;
	const { w, sampler } = world({ platform: "win32", os: { loadavg: () => (loadRead++, [0, 0, 0]), cores: () => 1, cpus: () => times, totalmem: () => 16 * GB, availableMemory: () => 4 * GB } });
	const first = (await sampler.sample())!;
	assert.equal(first.busyPct, undefined, "the first sample has nothing to compare with");
	assert.equal(first.load1, undefined);
	assert.equal(first.memPct, 25);
	assert.equal(first.swapMb, undefined);
	times = [cpu(1006, 1054)]; // 60 ms of 1 core idle 6: 90 % busy
	w.at += MIN;
	const second = (await sampler.sample())!;
	assert.equal(second.busyPct, 90);
	w.at += MIN;
	await sampler.sample();
	assert.equal(loadRead, 0, "loadavg is [0,0,0] on Windows: never read");
	const unknown = w.logs.filter((l) => l.event === "load-metric-unknown");
	assert.deepEqual(unknown.map((l) => [l.facts.metric, l.facts.platform]), [["swap", "win32"]], "logged once per server run");
});

test("on Linux the memory and swap come from one /proc/meminfo read, not from availableMemory", async () => {
	let avail = 0, read: string[] = [];
	const { sampler } = world({
		platform: "linux", os: { loadavg: () => [3.5, 1, 1], cores: () => 7, cpus: () => [cpu(1, 1)], totalmem: () => 8 * GB, availableMemory: () => (avail++, 8 * GB) },
		readText: async (file) => (read.push(file), file === "/proc/pressure/memory" ? "some avg10=9 avg60=10.25 avg300=3\nfull avg10=0 avg60=6 avg300=2" : "MemTotal: 1000 kB\nMemAvailable: 87 kB\nSwapTotal: 4096 kB\nSwapFree: 1024 kB\n"),
		swap: async () => assert.fail("no spawn on Linux"),
	});
	const s = (await sampler.sample())!;
	assert.deepEqual([s.load1, s.cores, s.memPct, s.swapMb, s.busyPct], [3.5, 7, 8.7, 3, undefined]);
	assert.deepEqual(read, ["/proc/meminfo", "/proc/pressure/memory"]);
	assert.deepEqual([s.psiSome60, s.psiFull60], [10.25, 6]);
	assert.equal(avail, 0);
});

test("a reading that throws or is not a number is unknown, counts as green, is logged once, and never throws out of the sampler", async () => {
	const { w, sampler } = world({
		os: { loadavg: () => { throw new Error("no loadavg here"); }, cores: () => 14, cpus: () => [cpu(1, 1)], totalmem: () => 48 * GB, availableMemory: () => Number.NaN },
		swap: async () => { throw new Error("sysctl: not found"); },
		self: { cpu: () => { throw new Error("x"); }, rss: () => Number.POSITIVE_INFINITY, lag: () => undefined },
	});
	for (let i = 0; i < 4; i++) {
		const s = (await sampler.sample())!;
		assert.equal(s.level, "green");
		assert.equal(s.load1, undefined);
		assert.equal(s.memPct, undefined);
		assert.equal(s.swapMb, undefined);
		w.at += 10 * MIN;
	}
	const unknown = w.logs.filter((l) => l.event === "load-metric-unknown").map((l) => l.facts.metric).sort();
	assert.deepEqual(unknown, ["cpu", "mem", "serverCpu", "serverRss", "swap"], "each once, though read four times");
	assert.match(String(w.logs.find((l) => l.facts.metric === "cpu")!.facts.why), /no loadavg here/);
	// A missing /proc/meminfo on Linux: the memory falls back to availableMemory, logged once.
	const linux = world({ platform: "linux", readText: async () => { throw new Error("ENOENT"); } });
	const s = (await linux.sampler.sample())!;
	assert.equal(s.memPct, 25);
	assert.equal((await linux.sampler.sample())!.psiFull60, undefined);
	assert.deepEqual(linux.w.logs.filter((l) => l.event === "load-metric-unknown").map((l) => l.facts.metric), ["meminfo", "psi"]);
});

test("a sample still running when the next is due is skipped, not stacked", async () => {
	let release!: () => void, reads = 0;
	const gate = new Promise<void>((r) => (release = r));
	const { w, sampler, lines } = world({ platform: "linux", readText: async () => (reads++, await gate, "MemTotal: 100 kB\nMemAvailable: 50 kB\n") });
	const first = sampler.sample();
	w.at += MIN;
	assert.equal(await sampler.sample(), undefined, "skipped while the first runs");
	release();
	assert.equal((await first)!.memPct, 50);
	assert.equal(reads, 2);
	assert.equal(lines().length, 1);
	w.at += MIN;
	assert.ok(await sampler.sample(), "the next one runs");
});

test("the samples go to one JSON line a minute in a day file that rolls at local midnight; files older than 14 days go", async () => {
	const dir = join(tmp(), "load"), at = local(2026, 12, 3, 23, 59);
	mkdirSync(dir, { recursive: true });
	const back = (days: number) => day(new Date(2026, 11, 3 - days, 12).getTime());
	for (const n of [20, 15, 14, 1]) writeFileSync(join(dir, `${back(n)}.jsonl`), "{}\n");
	writeFileSync(join(dir, "notes.txt"), "kept");
	const { w, sampler, lines } = world({ dir, at });
	await sampler.sample();
	assert.deepEqual(readdirSync(dir).filter((n) => n < "2026-11-20").sort(), [`${back(14)}.jsonl`], "on 12-03 the 14 days back to 11-19 stay");
	w.at = local(2026, 12, 4, 0, 0);
	await sampler.sample();
	w.at = local(2026, 12, 4, 0, 1);
	await sampler.sample();
	assert.equal(lines(at).length, 1);
	assert.equal(lines(w.at).length, 2);
	const kept = readdirSync(dir).sort();
	assert.deepEqual(kept, [`${back(1)}.jsonl`, "2026-12-03.jsonl", "2026-12-04.jsonl", "notes.txt", "pressure.json"].sort(), "at the roll to 12-04, 11-19 goes too");
	const s = lines(w.at)[1]!;
	assert.deepEqual(Object.keys(s).sort(), ["cores", "lagMaxMs", "lagP99Ms", "level", "load1", "memPct", "serverCpuPct", "serverRssMb", "swapGrowPct", "swapMb", "swapPct", "t"]);
	assert.equal(s.t, new Date(w.at).toISOString());
	assert.ok(JSON.stringify(s).length < 400, "about 300 bytes a line");
});

test("macOS swap is read through one spawn every 10 minutes, its last value carried between", async () => {
	let spawns = 0;
	const { w, sampler } = world({ swap: async () => (spawns++, "total = 2048.00M  used = 1024.00M  free = 1024.00M") });
	const swaps: (number | undefined)[] = [];
	for (let i = 0; i < 21; i++) { swaps.push((await sampler.sample())!.swapMb); w.at += MIN; }
	assert.equal(spawns, 3, "minutes 0, 10 and 20");
	assert.ok(swaps.every((s) => s === 1024));
});

test("the level is the sampler's: logged on each change and every 10 minutes, and a stalled loop raises server-health", async () => {
	let load = 30, lagMax = 40;
	const { w, sampler } = world({ os: { loadavg: () => [load, 1, 1], cores: () => 14, cpus: () => [cpu(1, 1)], totalmem: () => 48 * GB, availableMemory: () => 24 * GB }, self: { cpu: () => ({ user: 0, system: 0 }), rss: () => 1, lag: () => ({ p99: 5, max: lagMax }) } });
	const levels: string[] = [];
	for (let i = 0; i < 4; i++) { levels.push((await sampler.sample())!.level); w.at += MIN; }
	assert.deepEqual(levels, ["green", "amber", "amber", "red"]);
	assert.equal(sampler.latest()!.sample.level, "red");
	const pressure = w.logs.filter((l) => l.event === "capacity-pressure");
	assert.deepEqual(pressure.map((l) => l.facts.level), ["green", "amber", "red"], "the first sample, then each change");
	assert.equal(pressure[2]!.facts.load1, 30);
	load = 29;
	for (let i = 0; i < 10; i++) { await sampler.sample(); w.at += MIN; }
	assert.equal(w.logs.filter((l) => l.event === "capacity-pressure").length, 4, "and again 10 minutes after the last line");
	assert.equal(w.logs.filter((l) => l.event === "server-health").length, 0);
	lagMax = 1500;
	await sampler.sample();
	assert.deepEqual(w.logs.filter((l) => l.event === "server-health").map((l) => l.facts.lagMaxMs), [1500]);
});

// Review F002: one event-loop histogram for the server (the cost meter's, 50 wakeups a second, 3,000 a minute); the sampler reads its own window of it and adds no timer of its own.
test("the sampler and the cost meter read one shared event-loop histogram, each its own window, and it stops with its last reader", async () => {
	const { sharedLoopDelay } = await import("../src/server/costmeter.ts");
	let made = 0, enabled = false, max = 0, p99 = 0, count = 0;
	const fake = { enable: () => (enabled = true), disable: () => (enabled = false), reset: () => ((max = 0), (p99 = 0), (count = 0)), get max() { return max * 1e6; }, get count() { return count; }, percentile: () => p99 * 1e6 };
	const shared = sharedLoopDelay(() => (made++, fake as never));
	const meter = shared.reader(), sampler = shared.reader();
	assert.equal(made, 1, "one histogram for both");
	assert.ok(enabled);
	(max = 900), (p99 = 30), (count = 5);
	assert.deepEqual(sampler.window(), { p99: 30, max: 900 }, "the sampler's minute");
	(max = 40), (p99 = 10), (count = 5);
	assert.deepEqual(sampler.window(), { p99: 10, max: 40 }, "its next minute: the stall is behind it");
	assert.equal(meter.read(), 900, "the meter's window since its own last read still holds the stall");
	assert.equal(meter.read(), undefined, "nothing since");
	meter.stop();
	assert.ok(enabled, "the sampler still reads");
	sampler.stop();
	assert.equal(enabled, false, "the last reader gone: disabled");
	assert.doesNotMatch(readFileSync(new URL("../src/server/loadsampler.ts", import.meta.url), "utf8"), /monitorEventLoopDelay/, "the sampler makes no histogram of its own");
});

// Review F003: the folder removed under a running server (a prune, a hand) is made again on the next sample, not on the next day.
test("an append that fails because the folder is gone makes the folder again on the next sample", async () => {
	const { w, sampler, lines } = world();
	await sampler.sample();
	rmSync(w.dir, { recursive: true });
	w.at += MIN;
	await sampler.sample();
	assert.deepEqual(w.logs.filter((l) => l.event === "load-write-failed").length, 1, "the lost line is logged");
	w.at += MIN;
	await sampler.sample();
	assert.equal(lines().length, 1, "the next sample is written, the same day");
});
