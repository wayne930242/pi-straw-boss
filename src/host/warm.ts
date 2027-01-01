import { QUEUE_WARM_MS } from "../heavy/waits.ts";

/** Wakes in a row with nothing else between: a fourth costs more than reading the conversation cold once (36 h of 2027-01-01: 0.32 a wake at 50 minutes, 0.93 a cold read). */
export const WARM_MAX = 3;
/** How long the cache lasts. Once it is gone, a wake would pay the cold read it is there to avoid. */
const CACHE_MS = 60 * 60_000;

interface Heard { role?: string; stopReason?: string; timestamp?: number; details?: { warm?: boolean } }
/** A reply that read the cache; a turn that failed read none. */
const isReply = (m: Heard | undefined) => m?.role === "assistant" && m.stopReason !== "error";

/** When the session last replied before this load of sb. */
export function lastReply(branch: readonly { type: string; message?: unknown }[]): number | undefined {
	return (branch.findLast((e) => e.type === "message" && isReply(e.message as Heard))?.message as Heard | undefined)?.timestamp;
}

/** The one clock of a session whose children only queue: its one-hour prompt cache is kept by its own last reply (`before`: that of an earlier load), so it is woken 50 minutes after that, not by each child's wait. */
export function warmClock(before: () => number | undefined) {
	let last: number | undefined, woken = Number.NEGATIVE_INFINITY, row = 0, opens = false;
	return {
		/** A turn starts: its first message says what for. */
		turn() { opens = true; },
		/** A message pi starts in this session. The row ends with the boss's word and with a turn for anything but the wake; what comes up inside the wake's own turn is no news. */
		heard(message: unknown, now: number) {
			const m = message as Heard | undefined;
			if (m?.role === "system") return; // a changed prompt or tool set goes before the turn's first message
			if (isReply(m)) last = now;
			else if (m?.role === "user" || (opens && m?.role !== "assistant" && !m?.details?.warm)) row = 0;
			opens = false;
		},
		due(idle: boolean, now: number) {
			if (!idle || row >= WARM_MAX) return false; // at rest the session can be read
			last ??= before();
			return last !== undefined && now - Math.max(last, woken) >= QUEUE_WARM_MS && now - last < CACHE_MS;
		},
		sent(now: number) { woken = now; row++; },
	};
}
