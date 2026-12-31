import { readFileSync } from "node:fs";
import { join } from "node:path";
import { safeSession } from "./board.ts";
import { delayOf, loopsOf } from "./loopnext.ts";
import { custodyOf } from "./restpending.ts";

/** Whether a wait names a loop that is over (expired, or deleted) and so wakes nobody. A file that does not read says nothing; pi-todo-monitor tells the end of a monitor itself. */
export function loopOver(dir: string, session: string, wait: string, now: number): boolean {
	if (!wait.startsWith("loop:") || !safeSession(session)) return false;
	try {
		const { loops } = JSON.parse(readFileSync(join(dir, `loops-${session}.json`), "utf8")) as { loops?: { waitId?: string; expiresAt?: number }[] };
		return Array.isArray(loops) && !loops.some((l) => l?.waitId === wait && (l.expiresAt ?? Infinity) > now);
	} catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; } // the last loop of a session may take its file with it
}

/** Capacity counts every active loop. A reload can leave a persisted cron alone only if it cannot fire during the pass. */
export function armedLoop(dir: string, session: string, now: number, pass?: { deadline: number; keeps: boolean; monitors: number }): boolean {
	if (pass?.keeps || !safeSession(session)) return false;
	try {
		const { loops } = JSON.parse(readFileSync(join(dir, `loops-${session}.json`), "utf8"));
		return Array.isArray(loops) && loops.some(l => {
			if (l?.status !== "active" || typeof l.expiresAt !== "number" || l.expiresAt <= now) return false;
			if (!pass) return true;
			if (l.trigger?.type === "event" || l.trigger?.type === "hybrid") {
				if (pass.monitors > 0) return true;
			}
			if (l.trigger?.type !== "cron" && l.trigger?.type !== "hybrid") return true;
			const next = loopsOf({ loops: [l] }, now);
			if (next?.n === 0) return false;
			if (next?.at === undefined || next.at <= pass.deadline) return true;
			// Older schedulers re-arm from the next minute. A delay after the cron minute can still be pending.
			const cron = l.trigger.type === "cron" ? l.trigger.schedule : l.trigger.cron;
			return next.at - delayOf(String(l.id), l.recurring === true, cron) <= now + 60_000;
		});
	} catch { return false; }
}

/**
 * Whether a main waits for something of its own that will wake it, as the capacity watch counts it: a monitor that runs or an armed loop. `says`: the session says a monitor of it runs. It says so for as long as nobody ended the monitor, and
 * nobody does once its place in the custody record is lost (`custodyOf`); so the record decides about monitors, and `"dead"` is the answer when they were all that was said. No row of it, or none that reads: its own word stands.
 * `"far"`: only loops are left, and the first comes later than `within` from now, so a main with work would sleep until then (AN-F004). A loop whose time nobody can tell may come at once.
 */
export function wakesItself(dir: string, session: string, now: number, says: boolean, within: number): boolean | "dead" | "far" {
	if (!safeSession(session)) return says;
	let armed: { trigger?: { type?: unknown; source?: unknown } }[] = [];
	try {
		const { loops } = JSON.parse(readFileSync(join(dir, `loops-${session}.json`), "utf8"));
		armed = Array.isArray(loops) ? loops.filter((l) => l?.status === "active" && typeof l.expiresAt === "number" && l.expiresAt > now) : [];
	} catch { /* it armed none */ }
	const others = armed.filter((l) => !(l.trigger?.type === "event" && String(l.trigger.source).startsWith("monitor:")));
	const at = others.map((l) => loopsOf({ loops: [l] }, now)).map((x) => (x?.n === 0 ? Infinity : (x?.at ?? now))), loops = !at.length ? false : Math.min(...at) - now <= within ? true : "far";
	if (!says && others.length === armed.length) return loops;
	const kept = custodyOf(dir, session);
	if (!kept || kept.jobs.size) return true;
	// A monitor is saved there before it starts: one that is said to run beside a record with no work at all proves the place lost, and then its other loops do not fire either.
	if (loops && (kept.work || !says)) return loops;
	return says ? "dead" : false;
}
