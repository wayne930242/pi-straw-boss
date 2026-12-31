import { CLOSING_WAIT_STATES, WAIT_KEEP_MS } from "../link/kinds.ts";
import type { Item } from "../pool/rule.ts";
import { type Origin, type Part, type Piece, senderNow } from "./piece.ts";
import { changePiece, lastPiece, readPiece, safely } from "./store.ts";
import { type KeptWait, waitsHere } from "./ways.ts";

// When a part of a piece is settled though its main goes on, as the pool and the towers' ledgers say it: for the server's look (server/worklook.ts), and for what a session serves at the moment it posts something, before any look.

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
/** What the pool here says: `item` reads one, `ticket` whether one is still held here (without it, it is), `heirs` who followed a session (without it, whoever has the item may have). */
export interface HeldBy { item(id: string): Item | undefined; ticket?(id: string): boolean; heirs?(session: string): readonly string[] }
/** Whether what the part names is still its piece's: an item claimed by one of its owners or their successors, a ticket that is still held here. */
function open(p: Piece, part: Part, it: Item | undefined, by: HeldBy): boolean {
	if (part.item === undefined) return by.ticket?.(part.ticket!) ?? true;
	const who = it?.claim?.by;
	if (!it || it.state !== "claimed" || who === undefined || it.from?.finished) return false;
	return p.owners.some((o) => o.id === who || (o.kind === "session" && (by.heirs?.(o.id).includes(who) ?? true)));
}
/**
 * When a part that its piece still holds was settled, and whether without having been done; undefined while it is not. The part of a wait ends with the wait, though its main goes on: also one that a turn took up from the wait's own words, which has the
 * wait's id, but not one that was handed on (`parent`, read by `gave`) by a main that still had its piece when the wait closed: that one answered it, and what it handed on is work of its own. What was handed on later, or came from a piece that had
 * ended by then (an adopted wait, a main woken again), ends with the wait. A wait that is gone without a word of its end was not done, as far as anybody can tell.
 */
function settledAt(p: Piece, x: Part, now: number, { waits, unread }: ReturnType<typeof waitsHere>, by: HeldBy, gave: (piece: string) => Piece | undefined): { done: number; lost?: true } | undefined {
	if (x.item !== undefined || x.ticket !== undefined) {
		try {
			const it = x.item === undefined ? undefined : by.item(x.item);
			// A standing item is open again after each round.
			return open(p, x, it, by) ? undefined : { done: now, ...(it && !it.from && (it.every === undefined ? it.state : it.last?.outcome) !== "done" ? { lost: true as const } : {}) };
		} catch { return undefined; } // a busy pool settles nothing
	}
	const w = x.wait !== undefined ? waits.find((y) => y.key === x.wait) : x.origin.ref === undefined ? undefined : waits.find((y) => y.dir === "in" && y.wait === x.origin.ref), key = w?.key ?? x.wait;
	if (key === undefined || unread(key)) return undefined;
	if (!w) return { done: now, lost: true };
	const fate = waitFate(w, now);
	if (!fate || fate.is === "open") return undefined;
	const giver = x.wait === undefined && x.origin.parent !== undefined && x.at <= fate.at ? gave(x.origin.parent) : undefined;
	return giver && (giver.end === undefined || giver.end.at > fate.at) ? undefined : { done: fate.at, ...(fate.is === "lost" ? { lost: true as const } : {}) };
}
/** `p` with each part that is settled marked so, on the disk too while it is open. */
export function settle(stateDir: string, p: Piece, now: number, waits: ReturnType<typeof waitsHere>, by: HeldBy): Piece {
	const how = new Map(p.parts.flatMap((x) => { const got = x.done === undefined ? settledAt(p, x, now, waits, by, (piece) => readPiece(stateDir, piece)) : undefined; return got ? [[keyOf(x), got] as const] : []; }));
	const marked = (q: Piece): Piece => ({ ...q, parts: q.parts.map((y) => (y.done === undefined ? { ...y, ...how.get(keyOf(y)) } : y)) });
	return how.size ? changePiece(stateDir, p.id, marked) ?? marked(p) : p;
}
const keyOf = (x: Part) => JSON.stringify([x.at, x.item, x.ticket, x.wait, x.origin.ref]);
/** The work of `id`, for what it hands on now: what it has finished goes with nothing, also when no look has seen yet that it is. */
export const settleWork = (stateDir: string, id: string, now: number, by: HeldBy): Piece | undefined => safely(stateDir, "settle", () => { const p = lastPiece(stateDir, id); return p && settle(stateDir, p, now, waitsHere(stateDir), by); });
/**
 * Whom `id` serves now, for the item or the wait it posts: the ids of its parts that are not settled. It is written with what is posted, since nothing tells it later: the poster goes on to other work. With none left nobody knows the sender, and only the
 * teams stay, which say who may read of it.
 */
export function servedBy(stateDir: string, id: string, now: number, by: HeldBy): Origin | undefined {
	const p = settleWork(stateDir, id, now, by);
	if (!p) return undefined;
	const { team, teams, ...from } = senderNow(p), its = { ...(team ? { team } : {}), ...(teams ? { teams } : {}), parent: p.id };
	return p.parts.some((x) => x.done === undefined) ? { ...from, ...its } : { kind: "unknown", ...its };
}
