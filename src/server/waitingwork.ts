import type { Item } from "../pool/rule.ts";
import type { Origin } from "../work/piece.ts";
import { waitFate } from "../work/settled.ts";
import { cameFrom, itemOrigin, type KeptWait } from "../work/ways.ts";

/** `passed`: an ally run passed it on, so that how the wait stands counts, and not that the run had done its part. `left`: an item dropped before anybody had it, which takes nothing back that was done. `known`: a teammate's own wait, which says only that a piece which had it did not settle it. */
export interface Waiting { origin: Origin; is: "open" | "done" | "lost"; at: number; passed?: true; left?: true; known?: true }
/**
 * The work that waits here with nobody at it, so no open piece names it: a wait that an ally run passed on (and how it ended) or a main raised, and a pool item that nobody has claimed or that went to another device (and how it ended, which there no
 * piece here says). Whom it is for was written down with it (`work`); one without that says nothing. A standing item's next round is no part of who posted it.
 */
export function waitingWork(o: { waits: readonly KeptWait[]; items: readonly Item[]; now: number }): Waiting[] {
	const waits = o.waits.flatMap((w): Waiting[] => {
		const fate = waitFate(w, o.now), came = cameFrom(w);
		if (!fate) return [];
		if (w.dir === "out") return w.work && fate.is === "open" ? [{ origin: w.work, ...fate }] : [];
		if (w.work) return [{ origin: w.work, ...fate, passed: true }];
		return fate.is === "open" && came?.ref !== undefined ? [{ origin: came, ...fate, known: true }] : [];
	});
	return [...waits, ...o.items.flatMap((it): Waiting[] => {
		if (it.state === "claimed" || it.from || it.every !== undefined) return [];
		const is = it.state === "done" ? "done" : it.state === "dropped" ? "lost" : "open";
		return [{ origin: itemOrigin(it), is, at: is === "open" ? it.posted.at : it.last?.at ?? it.history.at(-1)?.at ?? it.posted.at, ...(is === "lost" ? { left: true as const } : {}) }];
	})];
}
