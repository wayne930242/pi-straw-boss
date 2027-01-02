import type { LoanEnd } from "../contracts/loan.ts";
import type { LineReading } from "../lineboard.ts";
import { able } from "../lineforecast.ts";
import type { Entry, Holder, Past } from "../lines.ts";
import type { Kept } from "../loan.ts";

// What the screen lines say of a loan of his computer: how it ended, and who uses the screen now. Pure: the caller gives the time.

/** How long the borrower keeps the computer after a turn with none of its own in line: it mends its work and runs it again. So long too may a session that handed over be gone before its successor is there. */
export const REST_MS = 5 * 60_000;
/** Whether what somebody entered, or ran, is the borrower's: its session, one it handed over to, or a subagent below it. */
export type Mine = (e: { session: string; top?: string }) => boolean;
export interface End { how: LoanEnd; at: number; left?: string }
/** `gone`, `slept`: since when its session is gone, or sb has it asleep. `since`: the computer itself woke then, and nobody could start a turn before. */
export interface Borrower { now: number; gone?: number; slept?: number; since?: number }

/** A turn that uses the screen: not one nobody took in time, and not one whose session is gone, which the line only keeps for its return. */
const uses = (h: Holder) => !h.lapsed && !(h.gone && h.entry?.kind === "join");
const holders = (rows: readonly LineReading[]) => rows.flatMap((r) => r.look.holders);
const held = (rows: readonly LineReading[]) => holders(rows).filter(uses);
const HOW: Readonly<Record<Past["end"], LoanEnd>> = { done: "turns-done", failed: "failed", cap: "stopped", stopped: "stopped", dead: "stopped", dropped: "stopped" };
/** A turn that its own agent stopped, with nothing left running, is done: some hold the screen with a command and end it themselves. */
const howOf = (p: Past): LoanEnd => (p.end === "stopped" && !p.boss && !p.behind?.length ? "turns-done" : HOW[p.end]);

/** How a loan ended, or undefined while it goes on. */
export function endOf(l: Kept, rows: readonly LineReading[], mine: Mine, { now, gone, slept, since = 0 }: Borrower): End | undefined {
	const own = holders(rows).filter((h) => h.entry && mine(h.entry));
	if (own.some(uses)) return undefined; // it uses the screen, whatever its session said or became
	if (gone === undefined && rows.some((r) => r.look.waiters.some((w) => !w.kept && mine(w.entry)))) return undefined;
	if (gone === undefined && l.back === undefined && own.some((h) => !h.gone)) return undefined; // an offer it has yet to take
	const last = rows.flatMap((r) => r.past()).filter((p) => p.at >= l.from && mine(p)).sort((a, b) => a.at - b.at).at(-1), at = Math.max(l.since, last?.at ?? 0);
	const programs = [...new Set((last?.behind ?? []).map((x) => x.program))].slice(0, 3).join(", "), left = programs ? { left: programs } : {};
	if (l.back !== undefined) return { how: "given-back", at: Math.max(at, l.back), ...left };
	if (gone !== undefined) return { how: "session-gone", at: Math.max(at, gone), ...left };
	if (!last) return slept === undefined ? undefined : { how: "given-back", at: Math.max(at, slept) };
	const other = held(rows).some((h) => !h.entry || !mine(h.entry)), over = now - Math.max(last.at, l.later ?? 0, since) >= REST_MS;
	return slept !== undefined || other || over ? { how: howOf(last), at, ...left } : undefined;
}
/** The turn of somebody else that holds the screen, or is next for it. `null`: one this version cannot read. `wakes`: whether sb wakes the sleeping main of an entry for its turn, without the boss. */
export function nextOf(rows: readonly LineReading[], mine: Mine, wakes: (e: Entry) => boolean): Entry | null | undefined {
	for (const h of held(rows)) if (!h.entry || !mine(h.entry)) return h.entry ?? null;
	return rows.flatMap((r) => (r.look.pause ? [] : r.look.waiters.filter((w) => able(w) && (!w.parked || wakes(w.entry)) && !mine(w.entry))))[0]?.entry;
}
/** A turn that runs on the screen, anybody's. */
export const runs = (rows: readonly LineReading[]): Entry | undefined => held(rows).find((h) => h.entry?.state === "held")?.entry;
/** When the last turn that is not the borrower's ended, at `from` or later. */
export const othersEnd = (rows: readonly LineReading[], mine: Mine, from: number): number | undefined => rows.flatMap((r) => r.past()).filter((p) => p.at >= from && !mine(p)).map((p) => p.at).sort((a, b) => a - b).at(-1);
