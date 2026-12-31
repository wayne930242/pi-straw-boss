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
type End = { done: number; lost?: true };
/** The end of a thing, and the team it came by. */
type ThingEnd = { end: End; team?: string };
interface Reads { waits: ReturnType<typeof waitsHere>; by: HeldBy; gave(piece: string): Piece | undefined; now: number }
const endOf = (fate: ReturnType<typeof waitFate>): End | undefined => (!fate || fate.is === "open" ? undefined : { done: fate.at, ...(fate.is === "lost" ? { lost: true as const } : {}) });
/** When the wait that came under the id `ref` closed, or the item `ref` that a device pushed here ended. */
function endOfThing(ref: string, r: Reads): ThingEnd | undefined {
	const w = r.waits.waits.find((y) => y.dir === "in" && y.wait === ref);
	if (w) {
		const end = r.waits.unread(w.key) ? undefined : endOf(waitFate(w, r.now));
		return end && { end, ...(w.team ? { team: w.team } : {}) };
	}
	try {
		const it = r.by.item(ref);
		return it?.from && (it.state === "done" || it.state === "dropped") ? { end: { done: it.last?.at ?? r.now, ...(it.state === "dropped" ? { lost: true as const } : {}) }, team: it.from.team } : undefined;
	} catch { return undefined; }
}
/**
 * Whether what was handed on (`parent`) is work of its own, which outlives the end of the thing it came from: it was handed on before that, by a main that had its piece until then, so that main ended it. What was handed on later, or came from a piece
 * that had ended by then (an adopted wait, a main woken again), ends with the thing. A giver that had finished the item `ref` before its sender accepted it had it until then as well. Of a giver whose record is gone nobody can tell.
 */
function outlives(x: Part, ref: string, end: End, r: Reads): boolean {
	if (x.origin.parent === undefined || x.at > end.done) return false;
	const giver = r.gave(x.origin.parent);
	return !giver || giver.parts.some((y) => y.item === ref && y.done !== undefined && !y.lost) || !((giver.end && giver.end.at <= end.done) || (giver.left && giver.touched <= end.done));
}
/** When a part that names its item, ticket or wait was settled, and whether without having been done; undefined while it is not. A wait that is gone without a word of its end was not done, as far as anybody can tell. */
function settledAt(p: Piece, x: Part, r: Reads): End | undefined {
	if (x.item !== undefined || x.ticket !== undefined) {
		try {
			const it = x.item === undefined ? undefined : r.by.item(x.item);
			// A standing item is open again after each round.
			return open(p, x, it, r.by) ? undefined : { done: r.now, ...(it && !it.from && (it.every === undefined ? it.state : it.last?.outcome) !== "done" ? { lost: true as const } : {}) };
		} catch { return undefined; } // a busy pool settles nothing
	}
	if (r.waits.unread(x.wait!)) return undefined;
	const w = r.waits.waits.find((y) => y.key === x.wait);
	return w ? endOf(waitFate(w, r.now)) : { done: r.now, lost: true };
}
/**
 * The part as the pool and the ledgers have it now, one that is settled marked so. The part of a wait ends with the wait, though its main goes on: also one that a turn took up from the wait's own words, which has the wait's id. Of a part that serves
 * several things (`sent`), each that has ended becomes a part of its own, of the team it came by and without the title, which speaks of all of them; what is left stays open, also when only work without an id is.
 */
function settled(p: Piece, x: Part, r: Reads): Part[] {
	if (x.done !== undefined) return [x];
	if (x.item !== undefined || x.ticket !== undefined || x.wait !== undefined) return [{ ...x, ...settledAt(p, x, r) }];
	const { sent, ref, ...rest } = x.origin, ended = (id: string | undefined) => { const got = id === undefined ? undefined : endOfThing(id, r); return got && !outlives(x, id!, got.end, r) ? got : undefined; };
	if (!sent) return [{ ...x, ...ended(ref)?.end }];
	const ends = sent.map((s) => ({ s, got: ended(s.ref) })), left = ends.flatMap(({ s, got }) => (got ? [] : [s]));
	if (left.length === sent.length) return [x];
	const { device: _device, team, teams, ...from } = rest, { title: _title, ...bare } = x, its = { ...(team ? { team } : {}), ...(teams ? { teams } : {}) };
	const done = ends.flatMap(({ s, got }): Part[] => (got ? [{ ...bare, origin: { ...from, ...(got.team ? { team: got.team } : its), kind: "message", device: s.device, ref: s.ref! }, ...got.end }] : []));
	return left.length ? [{ ...x, origin: { ...rest, sent: left } }, ...done] : rest.kind === "unknown" ? [{ ...x, origin: rest }, ...done] : done;
}
/** `p` with each part that is settled marked so, on the disk too while it is open. */
export function settle(stateDir: string, p: Piece, now: number, waits: ReturnType<typeof waitsHere>, by: HeldBy): Piece {
	const r: Reads = { waits, by, now, gave: (piece) => readPiece(stateDir, piece) };
	const how = new Map(p.parts.flatMap((x) => { const got = settled(p, x, r); return got.length === 1 && got[0]!.done === x.done && got[0]!.origin === x.origin ? [] : [[keyOf(x), got] as const]; }));
	const marked = (q: Piece): Piece => ({ ...q, parts: q.parts.flatMap((y) => how.get(keyOf(y)) ?? [y]) });
	return how.size ? changePiece(stateDir, p.id, marked) ?? marked(p) : p;
}
const keyOf = (x: Part) => JSON.stringify([x.at, x.item, x.ticket, x.wait, x.origin.ref, x.origin.sent, x.done]);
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
