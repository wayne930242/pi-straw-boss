import { CLOSING_WAIT_STATES } from "../link/kinds.ts";
import type { Item } from "../pool/rule.ts";
import { readItems, readPools } from "../pool/store.ts";
import type { Origin } from "../work/piece.ts";
import { senderOf } from "../work/store.ts";
import { cameFrom, itemOrigin, waitsHere } from "../work/ways.ts";

/**
 * The work that waits here with nobody at it, so no open piece names it: a wait that an ally run passed on or a main raised and that is not closed, and a pool item that nobody has claimed or that went to another device. `known`: a teammate's own wait, which
 * says only that a piece which had it did not settle it. A notice asks for nothing, and a standing item's next round is no part of who posted it.
 */
export function waitingWork(stateDir: string): { origin: Origin; at: number; known?: true }[] {
	const waits = waitsHere(stateDir).flatMap((w) => {
		if (w.kind === "notice" || !w.state || CLOSING_WAIT_STATES.has(w.state)) return [];
		const at = w.since ?? 0, origin = w.work ?? (w.dir === "out" ? w.raiser?.id && senderOf(stateDir, w.raiser.id) : undefined), came = cameFrom(w);
		return origin ? [{ origin, at }] : came?.ref !== undefined ? [{ origin: came, at, known: true as const }] : [];
	});
	let items: Item[] = [];
	try { items = readPools(stateDir).flatMap((p) => readItems(stateDir, p.key)); } catch { /* a pool that cannot be read says nothing */ }
	return [...waits, ...items.flatMap((it) => (!it.from && it.every === undefined && (it.state === "open" || it.state === "sending" || it.state === "sent") ? [{ origin: itemOrigin(stateDir, it), at: it.posted.at }] : []))];
}
