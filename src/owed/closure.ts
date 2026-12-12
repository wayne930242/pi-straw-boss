import type { Owed } from "../owed.ts";

export const DROPPED_ENTRY = "straw-boss-owed-dropped";
export type DropReason = "asker ended" | "not pending" | "expired";
/** `at` is the ask's arrival: a drop need only stay on the board as long as the ask would have. */
export interface Dropped { id: string; from: string; at: number; reason: DropReason }
export const dropped = (o: Owed, reason: DropReason): Dropped => ({ id: o.id, from: o.from.id, at: o.at, reason });
const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
export function isDrop(v: unknown): v is Dropped {
	return obj(v) && typeof v.id === "string" && typeof v.from === "string" && typeof v.at === "number" && (v.reason === "asker ended" || v.reason === "not pending" || v.reason === "expired");
}

/** Only a broker rejection is authoritative. A reloaded local tracker can say "No pending ask" while the broker still has it; leave that decision to sweepOwed. */
export function closedReply(d: Record<string, unknown>, call: { reply?: true; replyTo?: string; to?: string }, open: ReadonlyMap<string, Owed>): Dropped | undefined {
	let reason: DropReason;
	if (d.delivered === false && d.code === "E_REPLY_TARGET" && d.reason === "Reply target does not match a pending ask") reason = "not pending";
	else if (call.reply && d.delivered === false && d.reason === "Session not found") reason = "asker ended";
	else return;
	const to = call.to, candidates = call.replyTo ? [open.get(call.replyTo)] : [...open.values()].filter(o => o.native && (!to || o.from.id === to || (to.length >= 8 && o.from.id.startsWith(to)) || o.from.name?.toLowerCase() === to.toLowerCase()));
	const ask = candidates.length === 1 && candidates[0];
	return ask && ask.native ? dropped(ask, reason) : undefined;
}
