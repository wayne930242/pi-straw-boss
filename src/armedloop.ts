import { readFileSync } from "node:fs";
import { join } from "node:path";
import { safeSession } from "./board.ts";
import { loopsOf } from "./loopnext.ts";

/** Capacity counts every active loop. A reload can leave a persisted cron alone only if it cannot fire during the pass. */
export function armedLoop(dir: string, session: string, now: number, pass?: { deadline: number; keeps: boolean; monitors: number }): boolean {
	if (!safeSession(session)) return false;
	try {
		const { loops } = JSON.parse(readFileSync(join(dir, `loops-${session}.json`), "utf8"));
		return Array.isArray(loops) && loops.some(l => {
			if (l?.status !== "active" || typeof l.expiresAt !== "number" || l.expiresAt <= now) return false;
			if (!pass) return true;
			if (l.trigger?.type === "event" || l.trigger?.type === "hybrid") {
				if (pass.monitors > 0) return true;
			}
			if (l.trigger?.type !== "cron" && l.trigger?.type !== "hybrid") return !pass.keeps;
			const next = loopsOf({ loops: [l] }, now);
			return next?.n !== 0 && (next?.at === undefined || next.at <= pass.deadline);
		});
	} catch { return false; }
}
