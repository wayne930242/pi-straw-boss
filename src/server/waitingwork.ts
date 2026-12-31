import { CLOSING_WAIT_STATES } from "../link/kinds.ts";
import type { Item } from "../pool/rule.ts";
import type { Origin } from "../work/piece.ts";
import { cameFrom, itemOrigin, type KeptWait } from "../work/ways.ts";
import { WAIT_KEEP_MS } from "./linkwaits.ts";

/**
 * How a wait stands, and since when: done only when it was answered as done, and lost when it was declined, withdrawn or expired. One older than a wait is kept has expired, also where no tower is left to say so. A notice asks for nothing, so it says
 * nothing.
 */
export function waitFate(w: Pick<KeptWait, "kind" | "state" | "since" | "at">, now: number): { is: "open" | "done" | "lost"; at: number } | undefined {
	if (w.kind === "notice" || !w.state) return undefined;
	const since = w.since ?? 0;
	if (CLOSING_WAIT_STATES.has(w.state)) return { is: w.state === "done" ? "done" : "lost", at: w.at ?? since };
	return now - since >= WAIT_KEEP_MS ? { is: "lost", at: since + WAIT_KEEP_MS } : { is: "open", at: since };
}
/** `passed`: an ally run passed it on, so that how the wait stands counts, and not that the run had done its part. `known`: a teammate's own wait, which says only that a piece which had it did not settle it. */
export interface Waiting { origin: Origin; is: "open" | "done" | "lost"; at: number; passed?: true; known?: true }
/**
 * The work that waits here with nobody at it, so no open piece names it: a wait that an ally run passed on (and how it ended) or a main raised, and a pool item that nobody has claimed or that went to another device (and that it was done, which there no piece here says). A standing item's next round is no
 * part of who posted it. `sender`: who a session here worked for at a time.
 */
export function waitingWork(o: { waits: readonly KeptWait[]; items: readonly Item[]; now: number; sender: (session: string, at: number) => Origin | undefined }): Waiting[] {
	const waits = o.waits.flatMap((w): Waiting[] => {
		const fate = waitFate(w, o.now);
		if (!fate) return [];
		if (w.work) return [{ origin: w.work, ...fate, passed: true }];
		if (fate.is !== "open") return [];
		const raised = w.dir === "out" && w.raiser?.id ? o.sender(w.raiser.id, w.since ?? o.now) : undefined, came = cameFrom(w);
		return raised ? [{ origin: raised, ...fate }] : came?.ref !== undefined ? [{ origin: came, ...fate, known: true }] : [];
	});
	return [...waits, ...o.items.flatMap((it): Waiting[] => {
		const is = it.state === "done" ? "done" : it.state === "open" || it.state === "sending" || it.state === "sent" ? "open" : undefined;
		return is && !it.from && it.every === undefined ? [{ origin: itemOrigin(it, o.sender), is, at: is === "done" ? it.last?.at ?? it.posted.at : it.posted.at }] : [];
	})];
}
