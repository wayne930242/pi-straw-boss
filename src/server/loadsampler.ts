import { execFileExe } from "../exe.mjs";
import { appendFile, mkdir, readdir, readFile, unlink } from "node:fs/promises";
import { availableParallelism, cpus, loadavg, totalmem } from "node:os";
import { join } from "node:path";
import { PRESSURE, redSpan } from "../pressurefigures.ts";
import { type Pressure, pressureOf } from "../capacity.ts";
import { checkpointAt, restorePressure, savePressure } from "./loadstate.ts";
import { loopLag } from "./costmeter.ts";
import { allocatedSwap, psi60, busyShare, cpuTimes, meminfo, swapUsedMb } from "./load.ts";
import { asleepStep, awakeStep, LATE_MS, type Stamp } from "./awake.ts";

// The local load monitor (docs/specs/2026-12-03-priority-load.md §8): once a minute, inside the sb server, on an unref'd timer, it reads the machine's CPU and memory and the server's own cost with Node
// built-ins only, gives the pressure level (capacity.ts `pressureOf`), and appends one JSON line to `<state dir>/capacity/load/<YYYY-MM-DD>.jsonl` (local date, kept 14 days). Its hysteresis checkpoint protects the launch gate and idle wakes across a restart.
// What it reads, per platform: the load per core on macOS and Linux, the busy share of `os.cpus()` deltas on Windows (whose load is [0,0,0]); the memory available from `process.availableMemory()`,
// or `/proc/meminfo` on Linux, which gives the swap too; macOS swap through one `sysctl` every 10 minutes, the only spawn. Every reading is fail-soft: one that throws, is not a number, or does not exist
// on the platform is unknown, which counts as green, and is logged once per server run. A sample still running when the next is due is skipped, and nothing is thrown out of the sampler.
// Wake safety (docs/specs/2026-12-09-load-allocation.md §4): a step between two samples asleep a minute or more (server/awake.ts: one over its interval + 60 s, unless the monotonic clock visibly
// stopped in it, which only Linux's does; on macOS Node's runs on through a sleep) counts no awake time. It is a sleep, logged once (`device-slept`), only when the computer slept in it: the monotonic
// clock visibly stopped, or the CPU ticks of `os.cpus()` per core, which stop while the computer sleeps and run through a stall, moved over 60 s less than the wall clock (review RV3-F001; no spawn).
// Otherwise the server stood still, which `server-health` tells. Across a restart the checkpoint's last sample and its ticks tell the same, and unknown ticks tell no sleep. The samples within 5 awake
// minutes after a sleep are `waking` and enter or leave no level, for the load of everything waking at once is no load of the work.

export const SAMPLE_MS = 60_000, SWAP_EVERY_MS = 10 * 60_000, PRESSURE_LOG_MS = 10 * 60_000, KEEP_DAYS = 14, HEALTH_LAG_MS = 1000;
/** A step asleep this long is a sleep; the samples this many awake ms after it are waking. */
export const SLEPT_MS = 60_000, WAKING_MS = 5 * 60_000;
/** One line of a day file. Every reading but the time and the level may be missing: it was unknown. */
export interface LoadSample { t: string; redTrialStart?: number; load1?: number; cores?: number; busyPct?: number; memPct?: number; swapMb?: number; swapPct?: number; swapGrowPct?: number; psiSome60?: number; psiFull60?: number; level: Pressure; serverCpuPct?: number; serverRssMb?: number; lagP99Ms?: number; lagMaxMs?: number; /** Within 5 awake minutes of a sleep: its level is the one of before. */ waking?: true; /** On the first sample after a sleep: how long the computer slept before it. */ asleepMs?: number }
type CpuInfo = { times: { user: number; nice: number; sys: number; idle: number; irq: number } };
export interface SamplerOs { loadavg(): number[]; cores(): number; cpus(): CpuInfo[]; totalmem(): number; availableMemory(): number }
export interface SamplerSelf { cpu(): { user: number; system: number }; rss(): number; /** The event loop's delay since the last call, in ms, and a reset; undefined when it cannot be read. */ lag(): { p99?: number; max?: number } | undefined }
export interface SamplerDeps {
	/** `<state dir>/capacity/load`. */
	dir: string;
	now(): number;
	/** The monotonic clock (`performance.now`): it stops in a Linux suspend, and runs on through a Mac's sleep. */
	mono?(): number;
	/** The interval between samples (`SAMPLE_MS`): a step over it + 60 s is a sleep or a stand-still. */
	every?: number;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	platform?: NodeJS.Platform;
	os?: Partial<SamplerOs>;
	/** A text file read whole (Linux: `/proc/meminfo`). */
	readText?(file: string): Promise<string>;
	/** macOS: `sysctl -n vm.swapusage`'s output. */
	swap?(): Promise<string>;
	listSwap?(dir: string): Promise<string[]>;
	swapBytes?(file: string): Promise<number>;
	self?: Partial<SamplerSelf>;
	keepDays?: number;
}
interface Latest { at: number; sample: LoadSample; /** Only the pressure level and original sample time were restored. */ restored?: true; /** The monotonic clock at the sample, so a reader tells its awake age. */ mono?: number }
export interface LoadSampler {
	/** One sample: read, levelled, logged and written; undefined when the last is still running. Never rejects. */
	sample(): Promise<LoadSample | undefined>;
	/** The last sample and when it was taken; before a first new sample, only the level of a recent checkpoint. */
	latest(): Latest | undefined;
	stop(): void;
}
type Metric = "ticks" | "swapfiles" | "psi" | "cpu" | "mem" | "meminfo" | "swap" | "serverCpu" | "serverRss" | "lag";

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const round = (n: number, places = 1) => Math.round(n * 10 ** places) / 10 ** places;
/** `YYYY-MM-DD` of the local date: the day files roll at this machine's midnight. */
export const dayOf = (at: number) => ((d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)(new Date(at));
const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
const realOs: SamplerOs = { loadavg, cores: availableParallelism, cpus, totalmem, availableMemory: () => process.availableMemory() };
// Through exe.mjs like every program sb starts: resolved on PATH, never by a bare name, and bound by a `deadline` that ends it (todo #155). Not found or past 2 s, the swap is unknown.
const sysctl = (name: string) => new Promise<string>((resolve, reject) => void execFileExe("sysctl", ["-n", name], { encoding: "utf8", deadline: 2000 }, (error: Error | null, out: string) => (error ? reject(error) : resolve(String(out)))));
const sysctlSwap = () => sysctl("vm.swapusage");
/** The kernel's own word that memory is critically short: macOS level 4 (1 normal, 2 warning). Not known elsewhere, or when it cannot be read: false. */
export const memoryCritical = (platform: string = process.platform, read = () => sysctl("kern.memorystatus_vm_pressure_level")): Promise<boolean> => platform === "darwin" ? read().then((out) => out.trim() === "4", () => false) : Promise.resolve(false);
export function createLoadSampler(d: SamplerDeps): LoadSampler {
	const platform = d.platform ?? process.platform, os = { ...realOs, ...d.os }, keep = d.keepDays ?? KEEP_DAYS, delay = d.self?.lag ? undefined : loopLag(); // its window of the server's one histogram (costmeter.ts, review F002): no timer of its own
	const self: SamplerSelf = { cpu: () => process.cpuUsage(), rss: () => process.memoryUsage.rss(), lag: delay ? () => delay.window() : () => undefined, ...d.self };
	const told = new Set<Metric | "file" | "checkpoint">(), saved = restorePressure(d.dir, d.now(), d.log), every = d.every ?? SAMPLE_MS;
	let state = saved?.state, last: Latest | undefined = saved && { at: saved.at, sample: { t: new Date(saved.at).toISOString(), level: saved.state.level }, restored: true };
	let busy = false, lastCpu: { idle: number; total: number } | undefined, lastSelf: { at: number; used: number } | undefined;
	let swapAt: number | undefined, swapMb: number | undefined, day: string | undefined, logged: { level: Pressure; at: number } | undefined;
	/** The last sample's two clocks, and the awake ms since the last sleep while its samples are waking. */
	let stamp: Stamp | undefined, wakeAwake: number | undefined, lastSaved = checkpointAt(d.dir), lastTicks: number | undefined; // the last sample before this process, until its first; the ticks per core at the last sample
	const mono = d.mono ?? (() => performance.now());
	const unknown = (metric: Metric, why: unknown): undefined => {
		if (!told.has(metric)) (told.add(metric), d.log("load-metric-unknown", { metric, platform, why: String(why instanceof Error ? why.message : why).replace(/\s+/g, " ").slice(0, 200) }));
		return undefined;
	};
	/** One reading in its own try: what throws or fails `ok` is unknown. */
	const read = <T>(metric: Metric, take: () => T, ok: (v: T) => boolean = isNum): T | undefined => {
		try { const v = take(); return ok(v) ? v : unknown(metric, `not a number: ${String(v)}`); } catch (error) { return unknown(metric, error); }
	};
	const readAsync = async <T>(metric: Metric, take: () => Promise<T>, ok: (v: T) => boolean = isNum): Promise<T | undefined> => {
		try { const v = await take(); return ok(v) ? v : unknown(metric, `not a number: ${String(v)}`); } catch (error) { return unknown(metric, error); }
	};
	const memOf = () => read("mem", () => round((os.availableMemory() / os.totalmem()) * 100), (v) => isNum(v) && v >= 0 && v <= 100);

	const textOf = d.readText ?? ((file: string) => readFile(file, "utf8"));
	const window: { at: number; pct: number | undefined }[] = [];
	async function memory(now: number) {
		if (platform === "linux") {
			const text = await readAsync("meminfo", () => textOf("/proc/meminfo"), (v) => typeof v === "string"), m = text !== undefined ? meminfo(text) : undefined;
			if (m && m.memPct === undefined) unknown("meminfo", "no MemTotal or MemAvailable"); // the memory falls back to availableMemory
			if (m && m.swapMb === undefined) unknown("swap", "no SwapTotal or SwapFree");
			const textPsi = await readAsync("psi", () => textOf("/proc/pressure/memory"), v => typeof v === "string");
			const psi = (kind: "some" | "full") => textPsi === undefined ? undefined : read("psi", () => psi60(textPsi, kind));
			return { memPct: m?.memPct ?? memOf(), swapMb: m?.swapMb, swapPct: m?.swapPct, psiSome60: psi("some"), psiFull60: psi("full") };
		}
		if (platform !== "darwin") return (unknown("swap", `not read on ${platform}`), { memPct: memOf() });
		if (swapAt === undefined || now - swapAt >= SWAP_EVERY_MS) (swapAt = now, swapMb = await readAsync("swap", async () => swapUsedMb(await (d.swap ?? sysctlSwap)())));
		const swapPct = await readAsync("swapfiles", async () => (await allocatedSwap(d.listSwap, d.swapBytes)) / os.totalmem() * 100);
		return { memPct: memOf(), swapMb, swapPct };
	}

	async function take(): Promise<LoadSample> {
		const now = d.now(), at = { wall: now, mono: mono() }, cores = read("cpu", () => os.cores(), (n) => isNum(n) && n > 0);
		// Across a restart there is no monotonic clock to compare: a gap since the checkpoint's last sample over the interval + 60 s is all asleep or stood still (RV-W2-F004).
		const saved = stamp ? undefined : lastSaved, restart = saved !== undefined && now - saved.at > every + LATE_MS, gap = stamp ? now - stamp.wall : restart ? now - saved.at : 0;
		const asleep = stamp ? asleepStep(stamp, at, every) : restart ? gap : 0, step = stamp ? awakeStep(stamp, at, every) : 0;
		const ticks = read("ticks", () => ((c) => (cpuTimes(c)?.total ?? NaN) / c.length)(os.cpus())), before = stamp ? lastTicks : saved?.ticks;
		const cpuGap = ticks !== undefined && before !== undefined && ticks >= before ? ticks - before : undefined; // ticks that went back (a reboot) tell nothing
		// A sleep, not a stand-still: the monotonic clock or the CPU ticks stopped over 60 s of the gap. Unknown ticks: in one process a late step is taken as a sleep (nearly all are); across a restart, not.
		const slept = asleep >= SLEPT_MS && ((stamp !== undefined && at.mono - stamp.mono <= gap - LATE_MS) || (cpuGap !== undefined ? cpuGap < gap - LATE_MS : !restart));
		(lastSaved = undefined), (lastTicks = ticks);
		if (slept) {
			d.log("device-slept", { from: new Date(now - asleep - step).toISOString(), to: new Date(now).toISOString(), wallMs: asleep + step, awakeMs: step, ...(restart && { restart }) });
			wakeAwake = 0;
			if (state) state = (({ redFrom: _r, clearFrom: _c, ...held }) => held)(state); // figures held before a sleep are not held across it
		} else if (wakeAwake !== undefined && (wakeAwake += step) >= WAKING_MS) wakeAwake = undefined;
		stamp = at;
		const waking = wakeAwake !== undefined;
		let load1: number | undefined, busyPct: number | undefined;
		if (platform === "win32") {
			const t = read("cpu", () => cpuTimes(os.cpus()), (v) => v !== undefined);
			busyPct = t && lastCpu ? busyShare(lastCpu, t) : undefined;
			lastCpu = t;
		} else load1 = read("cpu", () => os.loadavg()[0]);
		const { memPct, swapMb: swap, swapPct, psiSome60, psiFull60 } = await memory(now);
		window.push({ at: now, pct: swapPct });
		while (window.length > 11 || window[0]!.at < now - SWAP_EVERY_MS - SAMPLE_MS / 2) window.shift();
		const swapGrowPct = isNum(swapPct) ? swapPct - Math.min(...window.flatMap(s => isNum(s.pct) ? [s.pct] : [])) : undefined;
		const signals = { ...(isNum(swapPct) && { swapPct }), ...(isNum(swapGrowPct) && { swapGrowPct }), ...(isNum(psiSome60) && { psiSome60 }), ...(isNum(psiFull60) && { psiFull60 }) };
		const used = read("serverCpu", () => ((u) => u.user + u.system)(self.cpu())), rss = read("serverRss", () => self.rss()), lag = read("lag", () => self.lag(), () => true);
		const serverCpuPct = used !== undefined && lastSelf && now > lastSelf.at ? round(((used - lastSelf.used) / 1000 / (now - lastSelf.at)) * 100) : undefined;
		lastSelf = used !== undefined ? { at: now, used } : undefined;
		const raw = platform === "darwin" ? await readFile(join(d.dir, "red-trial-start"), "utf8").catch(() => "") : "";
		const start = /^\d{13}\n?$/.test(raw) ? Number(raw) : undefined;
		const trial = start !== undefined && redSpan(start, now) !== PRESSURE.redMs ? { redTrialStart: start } : {};
		state = pressureOf(state, { load1, cores, busyPct, memPct, ...trial, ...signals, ...(waking && { waking }) }, now);
		const facts = { ...signals, ...(load1 !== undefined ? { load1: round(load1, 2) } : {}), ...(cores !== undefined ? { cores } : {}), ...(busyPct !== undefined ? { busyPct } : {}), ...(memPct !== undefined ? { memPct } : {}), ...(swap !== undefined ? { swapMb: swap } : {}) };
		const sample: LoadSample = {
			t: new Date(now).toISOString(), ...trial, ...facts, level: state.level, ...(serverCpuPct !== undefined ? { serverCpuPct } : {}), ...(rss !== undefined ? { serverRssMb: Math.round(rss / 1048576) } : {}),
			...(isNum(lag?.p99) ? { lagP99Ms: lag.p99 } : {}), ...(isNum(lag?.max) ? { lagMaxMs: lag.max } : {}), ...(waking ? { waking: true as const } : {}), ...(slept ? { asleepMs: asleep } : {}),
		};
		if (!logged || logged.level !== state.level || now - logged.at >= PRESSURE_LOG_MS) (d.log("capacity-pressure", { level: state.level, ...facts, ...(waking && { waking }) }), (logged = { level: state.level, at: now }));
		if (!waking && (sample.lagMaxMs ?? 0) > HEALTH_LAG_MS) d.log("server-health", { lagMaxMs: sample.lagMaxMs!, ...(serverCpuPct !== undefined ? { cpuPct: serverCpuPct } : {}), ...(sample.serverRssMb !== undefined ? { rssMb: sample.serverRssMb } : {}) });
		await write(now, sample);
		try { savePressure(d.dir, now, state, ticks); } catch (e) { if (!told.has("checkpoint")) { told.add("checkpoint"); d.log("load-state-write-failed", { reason: (e as NodeJS.ErrnoException).code ?? "write failed" }); } }
		last = { at: now, sample, mono: at.mono };
		return sample;
	}

	/** Appends the line; a new day makes the folder and drops the files older than `keep` days. A failure is logged once and costs only the line. */
	async function write(now: number, sample: LoadSample): Promise<void> {
		try {
			const name = dayOf(now);
			if (name !== day) {
				await mkdir(d.dir, { recursive: true, mode: 0o700 });
				const cut = ((t) => dayOf(new Date(t.getFullYear(), t.getMonth(), t.getDate() - keep, 12).getTime()))(new Date(now));
				for (const f of await readdir(d.dir)) if (DAY_FILE.test(f) && f.slice(0, 10) < cut) await unlink(join(d.dir, f)).catch(() => undefined);
				day = name;
			}
			await appendFile(join(d.dir, `${name}.jsonl`), `${JSON.stringify(sample)}\n`, { mode: 0o600 });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") day = undefined; // the folder went: the next sample makes it again (review F003)
			if (!told.has("file")) (told.add("file"), d.log("load-write-failed", { text: String((error as Error).message).slice(0, 200) }));
		}
	}

	return {
		async sample() {
			if (busy) return undefined;
			busy = true;
			try { return await take(); } catch (error) { d.log("load-sample-failed", { text: String((error as Error).message).slice(0, 200) }); return undefined; } finally { busy = false; }
		},
		latest: () => last,
		stop: () => delay?.stop(),
	};
}

/** The sampler of this server: one sample now and one a minute on an unref'd timer. Returns it with its stop. */
export function startLoadSampler(d: SamplerDeps): LoadSampler {
	const sampler = createLoadSampler(d), timer = setInterval(() => void sampler.sample(), d.every ?? SAMPLE_MS);
	timer.unref?.();
	void sampler.sample();
	return { ...sampler, stop: () => (clearInterval(timer), sampler.stop()) };
}
