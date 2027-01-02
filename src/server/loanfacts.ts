import type { LoanEnd } from "../contracts/loan.ts";
import type { LineReading } from "../lineboard.ts";
import { canTake } from "../lineforecast.ts";
import type { Entry, Holder, Past } from "../lines.ts";
import type { Kept } from "../loan.ts";

// What the screen lines say of a loan of his computer: how it ended, and who uses the screen now. Pure: no clock decides anything here, only a turn that ended, a session that is gone, and a word that gave it back.

/** Whether what somebody entered, or ran, is the borrower's: its session, one it handed over to, or a subagent below it. */
export type Mine = (e: { session: string; top?: string }) => boolean;
export interface End { how: LoanEnd; at: number; left?: string }

/** A turn that uses the screen: not one nobody took in time, and not one whose session is gone, which the line only keeps for its return. */
const uses = (h: Holder) => !h.lapsed && !(h.gone && h.entry?.kind === "join");
const held = (rows: readonly LineReading[]) => rows.flatMap((r) => r.look.holders.filter(uses));
const HOW: Readonly<Record<Past["end"], LoanEnd>> = { done: "turns-done", failed: "failed", cap: "stopped", stopped: "stopped", dead: "stopped", dropped: "stopped" };

/** How a loan ended, or undefined while it goes on. `gone`: its session is. */
export function endOf(l: Kept, rows: readonly LineReading[], mine: Mine, gone: boolean, now: number): End | undefined {
	if (held(rows).some((h) => h.entry && mine(h.entry))) return undefined; // it uses the screen, whatever its session said or became
	const last = rows.flatMap((r) => r.past()).filter((p) => p.at >= l.from && mine(p)).sort((a, b) => a.at - b.at).at(-1), at = Math.max(l.since, last?.at ?? 0);
	const programs = [...new Set((last?.behind ?? []).map((x) => x.program))].slice(0, 3).join(", "), left = programs ? { left: programs } : {};
	if (!gone && rows.some((r) => r.look.waiters.some((w) => !w.kept && mine(w.entry)))) return undefined;
	if (l.back !== undefined) return { how: "given-back", at: Math.max(at, l.back), ...left };
	if (gone) return { how: "session-gone", at: now, ...left };
	return last && { how: HOW[last.end], at, ...left };
}
/** The turn of somebody else that holds the screen, or is next for it. `null`: one this version cannot read. */
export function nextOf(rows: readonly LineReading[], mine: Mine): Entry | null | undefined {
	for (const h of held(rows)) if (!h.entry || !mine(h.entry)) return h.entry ?? null;
	return rows.flatMap((r) => (r.look.pause ? [] : r.look.waiters.filter((w) => canTake(w) && !mine(w.entry))))[0]?.entry;
}
/** When the last turn that is not the borrower's ended, at `from` or later. */
export const othersEnd = (rows: readonly LineReading[], mine: Mine, from: number): number | undefined => rows.flatMap((r) => r.past()).filter((p) => p.at >= from && !mine(p)).map((p) => p.at).sort((a, b) => a - b).at(-1);
