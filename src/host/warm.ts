import { QUEUE_WARM_MS } from "../heavy/waits.ts";

/** Wakes in a row with nothing else between: a fourth costs more than reading the conversation cold once (36 h of 2027-01-01: 0.32 a wake at 50 minutes, 0.93 a cold read). */
export const WARM_MAX = 3;

/** The one clock of a session whose children only queue: its one-hour prompt cache is kept by its own last reply, so it is woken 50 minutes after that, not by each child's wait. */
export function warmClock(start: number) {
	let last = start, row = 0;
	return {
		/** A message pi starts in this session: a reply read the cache, and anything but the wake itself ends the row. */
		heard(message: unknown, now: number) {
			const m = message as { role?: string; details?: { warm?: boolean } } | undefined;
			if (m?.role === "assistant") last = now;
			else if (!m?.details?.warm) row = 0;
		},
		due: (idle: boolean, now: number) => idle && row < WARM_MAX && now - last >= QUEUE_WARM_MS,
		sent(now: number) { last = now; row++; },
	};
}
