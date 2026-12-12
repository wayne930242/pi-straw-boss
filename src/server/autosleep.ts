import { cpus } from "node:os";
import { cpuTimes } from "./load.ts";

// As in loadsampler.ts, idle time counts: these ticks stop during sleep, not while the sb server is stalled.
export function deviceTicks(): number | undefined {
	const cores = cpus(), times = cpuTimes(cores);
	return times && times.total / cores.length;
}
export interface SleepClock { at: number; ticks: number; sleptMs: number; resumeAt?: number }
export function sleepOf(s?: SleepClock): SleepClock | undefined {
	return s && [s.at, s.ticks, s.sleptMs, s.resumeAt ?? 0].every(n => Number.isFinite(n) && n >= 0) ? s : undefined;
}

/** Only a measured gap counts. A missing or reset counter breaks the comparison. A short dark wake
 * is no time to start a run: wait one watch tick after the last sleep before reading the net. */
export function sampleSleep(before: SleepClock | undefined, at: number, read: () => number | undefined): SleepClock {
	let ticks: number | undefined;
	try { ticks = read(); } catch { /* the counter is unavailable */ }
	if (ticks === undefined || !Number.isFinite(ticks) || ticks < 0) ticks = 0;
	const elapsed = before ? at - before.at : 0;
	const gap = before && before.ticks > 0 && ticks >= before.ticks ? elapsed - (ticks - before.ticks) : 0;
	// Across long server restarts Mac CPU ticks can drift roughly half a percent behind uptime.
	const slept = gap >= Math.max(60_000, elapsed * 0.01) ? Math.round(gap) : 0;
	const resumeAt = slept ? at + 30_000 : before?.resumeAt;
	return { at, ticks, sleptMs: (before?.sleptMs ?? 0) + slept, ...(resumeAt && resumeAt > at ? { resumeAt } : {}) };
}
