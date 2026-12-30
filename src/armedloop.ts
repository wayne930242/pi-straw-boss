import { readFileSync } from "node:fs";
import { join } from "node:path";
import { safeSession } from "./board.ts";
import { delayOf, loopsOf } from "./loopnext.ts";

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
