import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { dayOf, type LoadSample } from "./loadsampler.ts";

// `cli.mjs capacity load` and `capacity waits` (docs/specs/2026-12-03-priority-load.md §10): read-only reports from the load monitor's day files (`<state dir>/capacity/load/`) and from server.log,
// with no server asked. `load` prints the hourly load, memory, swap, minutes at each level and the server's own health; `waits` the hours at each level and the admission waits per tier (p50, p95,
// max) from the `admit-granted` lines, which come once launches queue. Exit codes: 0 done, 2 usage.
// Awake time (docs/specs/2026-12-09-load-allocation.md §4): a sample after a sleep says how long the computer slept (`asleepMs`); `load` shows those minutes per hour and counts them at no level, a waking
// sample's lag (the sleep itself) is no server lag, and `waits` reads each grant's awake wait (`awakeMs`), the wall wait only on a line of an older server.

const USAGE = `usage: cli.mjs capacity load [--since 24h] [--json]   (hourly load, memory, swap, minutes per level and asleep, server health from the load monitor's samples)
       cli.mjs capacity waits [--since 24h] [--json]   (hours at each level, and the admission waits per tier in awake time)`;
const MIN = 60_000, LEVELS = ["green", "amber", "red"] as const;
export interface CapCliIo { stateDir: string; /** The server's log (server.log; its rotations .1 to .3 are read too). */ logFile: string; now(): number; out(text: string): void; err(text: string): void }

/** `30m`, `24h`, `7d` in ms; none for anything else. */
const spanOf = (v: string) => ((m) => (m ? Number(m[1]) * { m: MIN, h: 60 * MIN, d: 1440 * MIN }[m[2] as "m" | "h" | "d"] : undefined))(/^(\d{1,4})([mhd])$/.exec(v));
const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Every sample since `since`, oldest first; a line that is not a sample is skipped. */
async function samples(dir: string, since: number): Promise<(LoadSample & { at: number })[]> {
	let names: string[];
	// A day early: a file is named by the local date it was written on, which a time-zone change or a clock step can put a day off its samples' own (review F004).
	try { names = (await readdir(dir)).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n) && n.slice(0, 10) >= dayOf(since - 86_400_000)).sort(); } catch { return []; }
	const out: (LoadSample & { at: number })[] = [];
	for (const n of names) {
		for (const line of (await readFile(join(dir, n), "utf8").catch(() => "")).split("\n")) {
			try {
				const s = JSON.parse(line) as LoadSample, at = Date.parse(s.t);
				if (at >= since && LEVELS.includes(s.level)) out.push({ ...s, at });
			} catch { /* not a sample */ }
		}
	}
	return out.sort((a, b) => a.at - b.at);
}
/** The minutes each sample stands for: up to the next, or the sleep before it, at most 2 (a gap is the server down, not a level); the last stands for one. */
const minutesOf = (list: readonly { at: number; asleepMs?: number }[], i: number) => ((next) => Math.max(0, Math.min(2, ((next ? next.at - (next.asleepMs ?? 0) : list[i]!.at + MIN) - list[i]!.at) / MIN)))(list[i + 1]);
const hourOf = (at: number) => `${dayOf(at)} ${String(new Date(at).getHours()).padStart(2, "0")}:00`;

/** The minutes asleep in each hour: each sample after a sleep stands for the sleep before it, cut at `since`. */
function asleepHours(list: readonly (LoadSample & { at: number })[], since: number): Map<string, number> {
	const by = new Map<string, number>();
	for (const s of list) {
		for (let t = Math.max(since, s.at - (s.asleepMs ?? 0)); t < s.at;) {
			const d = new Date(t), end = Math.min(s.at, new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime());
			by.set(hourOf(t), (by.get(hourOf(t)) ?? 0) + (end - t) / MIN);
			t = end;
		}
	}
	return by;
}

function hourly(list: readonly (LoadSample & { at: number })[], since: number) {
	const groups = new Map<string, number[]>(), asleep = asleepHours(list, since);
	list.forEach((s, i) => ((h) => groups.set(h, [...(groups.get(h) ?? []), i]))(hourOf(s.at)));
	for (const h of asleep.keys()) if (!groups.has(h)) groups.set(h, []);
	return [...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([hour, idx]) => {
		const of = (k: Exclude<keyof LoadSample, "t" | "level">): number[] => idx.flatMap((i) => ((v) => (num(v) ? [v] : []))(list[i]![k])), avg = (v: number[]) => r2(v.reduce((a, b) => a + b, 0) / v.length), max = (v: number[]) => Math.max(...v);
		const load = of("load1"), busy = of("busyPct"), mem = of("memPct"), swap = of("swapMb"), cores = of("cores"), cpu = of("serverCpuPct"), rss = of("serverRssMb"), lag = idx.flatMap((i) => (!list[i]!.waking && num(list[i]!.lagMaxMs) ? [list[i]!.lagMaxMs!] : []));
		const minutes = Object.fromEntries(LEVELS.map((l) => [l, r2(idx.filter((i) => list[i]!.level === l).reduce((n, i) => n + minutesOf(list, i), 0))]));
		return {
			hour, samples: idx.length, ...(load.length ? { load1Avg: avg(load), load1Max: r2(max(load)) } : {}), ...(busy.length ? { busyAvgPct: avg(busy), busyMaxPct: r2(max(busy)) } : {}), ...(cores.length ? { cores: max(cores) } : {}),
			...(mem.length ? { memMinPct: r2(Math.min(...mem)) } : {}), ...(swap.length ? { swapMaxMb: r2(max(swap)) } : {}), minutes, ...(asleep.get(hour) ? { asleepMinutes: r2(asleep.get(hour)!) } : {}),
			...(cpu.length ? { serverCpuAvgPct: avg(cpu) } : {}), ...(rss.length ? { serverRssMaxMb: max(rss) } : {}), ...(lag.length ? { lagMaxMs: max(lag) } : {}),
		};
	});
}
type Hour = ReturnType<typeof hourly>[number];
const hourText = (h: Hour) => [
	`${h.hour}  ${h.samples} samples`, ...(h.load1Avg !== undefined ? [`load ${h.load1Avg} / ${h.load1Max}${h.cores !== undefined ? ` on ${h.cores}` : ""}`] : []), ...(h.busyAvgPct !== undefined ? [`busy ${h.busyAvgPct}% / ${h.busyMaxPct}%`] : []),
	...(h.memMinPct !== undefined ? [`mem ≥ ${h.memMinPct}%`] : []), ...(h.swapMaxMb !== undefined ? [`swap ≤ ${h.swapMaxMb} MB`] : []), LEVELS.map((l) => `${l} ${h.minutes[l]}m`).join(" "), ...(h.asleepMinutes !== undefined ? [`asleep ${h.asleepMinutes}m`] : []),
	...(h.serverCpuAvgPct !== undefined || h.serverRssMaxMb !== undefined || h.lagMaxMs !== undefined ? [`server ${[...(h.serverCpuAvgPct !== undefined ? [`${h.serverCpuAvgPct}% cpu`] : []), ...(h.serverRssMaxMb !== undefined ? [`${h.serverRssMaxMb} MB`] : []), ...(h.lagMaxMs !== undefined ? [`lag ≤ ${h.lagMaxMs} ms`] : [])].join(", ")}`] : []),
].join(" · ");

/** The `admit-granted` lines since `since`, from server.log and its rotations: each awake wait by tier (the wall wait of a line that has none). */
async function waitsOf(logFile: string, since: number): Promise<Record<string, number[]>> {
	const by: Record<string, number[]> = {};
	for (const file of [`${logFile}.3`, `${logFile}.2`, `${logFile}.1`, logFile]) {
		for (const line of (await readFile(file, "utf8").catch(() => "")).split("\n")) {
			const m = /^(\S+) admit-granted .*\btier=(\w+).*\bwaitedMs=(\d+)/.exec(line), awake = /\bawakeMs=(\d+)/.exec(line);
			if (m && Date.parse(m[1]!) >= since) (by[m[2]!] ??= []).push(Number(awake?.[1] ?? m[3]));
		}
	}
	return by;
}
/** Nearest-rank percentile of a sorted list. */
const rank = (sorted: readonly number[], p: number) => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
const dur = (ms: number) => (ms < 60 * MIN ? `${Math.round(ms / MIN)}m` : `${r2(ms / 3600_000)}h`);

export async function runCapacity(argv: string[], io: CapCliIo): Promise<number> {
	const [sub = "", ...rest] = argv, flags: Record<string, string | true> = {};
	for (let i = 0; i < rest.length; i++) {
		if (rest[i] === "--json") flags.json = true;
		else if (rest[i] === "--since" && rest[i + 1] !== undefined) flags.since = rest[++i]!;
		else return (io.err(`unknown option ${rest[i]}\n${USAGE}\n`), 2);
	}
	const span = spanOf(typeof flags.since === "string" ? flags.since : "24h");
	if ((sub !== "load" && sub !== "waits") || span === undefined) return (io.err(`${span === undefined ? "--since is a number with m, h or d (30m, 24h, 7d)\n" : ""}${USAGE}\n`), 2);
	const since = io.now() - span, list = await samples(join(io.stateDir, "capacity", "load"), since);
	if (sub === "load") {
		const rows = hourly(list, since);
		io.out(flags.json ? `${JSON.stringify(rows)}\n` : rows.length ? `hour              samples · load avg / max on cores · memory available · swap · minutes per level and asleep · the sb server\n${rows.map(hourText).join("\n")}\n` : "no load samples in this span (the sb server samples once a minute while it runs)\n");
		return 0;
	}
	const hours = Object.fromEntries(LEVELS.map((l) => [l, r2(list.reduce((n, s, i) => n + (s.level === l ? minutesOf(list, i) : 0), 0) / 60)])), waits = await waitsOf(io.logFile, since);
	const tiers = Object.fromEntries(Object.entries(waits).sort().map(([t, v]) => ((s) => [t, { n: s.length, p50Ms: rank(s, 50), p95Ms: rank(s, 95), maxMs: s[s.length - 1]! }])([...v].sort((a, b) => a - b))));
	if (flags.json) return (io.out(`${JSON.stringify({ hours, tiers })}\n`), 0);
	io.out(`levels: ${LEVELS.map((l) => `${l} ${hours[l]!.toFixed(1)} h`).join(" · ")}\n${Object.keys(tiers).length ? Object.entries(tiers).map(([t, s]) => `${t}: ${s.n} waits · p50 ${dur(s.p50Ms)} · p95 ${dur(s.p95Ms)} · max ${dur(s.maxMs)}`).join("\n") : "no admission waits recorded (launches do not queue yet)"}\n`);
	return 0;
}
