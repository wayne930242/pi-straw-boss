import type { Loan, LoanEnd } from "../contracts/loan.ts";
import type { LineReading } from "../lineboard.ts";
import { able } from "../lineforecast.ts";
import type { Entry, Holder, Past } from "../lines.ts";
import type { Kept } from "../loan.ts";

// What the screen lines say of a loan of his computer: how it ended, and who uses the screen now. Pure: the caller gives the time.

/** How long the borrower keeps the computer after a turn with none of its own in line: it mends its work and runs it again. So long too may a session that handed over be gone before its successor is there. */
export const REST_MS = 5 * 60_000;
/** How long an offer that the borrower does not take keeps the computer. */
const OFFER_MS = 10 * 60_000;
/** Whether what somebody entered, or ran, is the borrower's: its session, one it handed over to, or a subagent below it. */
export type Mine = (e: { session: string; top?: string }) => boolean;
export type End = Omit<NonNullable<Loan["ended"]>, "next">;
/** `gone`, `slept`: since when its session is gone, or sb has it asleep. `since`: the computer itself woke then, and nobody could start a turn before. `wakes`: see `nextOf`. */
export interface Borrower { now: number; gone?: number; slept?: number; since?: number; wakes(e: Entry): boolean }

/** A turn that uses the screen: not one nobody took in time, and not one whose session is gone, which the line only keeps for its return. */
const uses = (h: Holder) => !h.lapsed && !(h.gone && h.entry?.kind === "join");
const holders = (rows: readonly LineReading[]) => rows.flatMap((r) => r.look.holders);
const held = (rows: readonly LineReading[]) => holders(rows).filter(uses);
const HOW: Readonly<Record<Past["end"], LoanEnd>> = { done: "turns-done", failed: "failed", cap: "stopped", stopped: "stopped", dead: "stopped", dropped: "stopped" };
/** A turn that its own agent stopped, with nothing left running, is done: some hold the screen with a command and end it themselves. */
const howOf = (p: Past): LoanEnd => (p.end === "stopped" && !p.boss && !p.behind?.length ? "turns-done" : HOW[p.end]);

const tidy = (how: LoanEnd) => how === "given-back" || how === "turns-done";
const pasts = (rows: readonly LineReading[]) => rows.flatMap((r) => r.past()).sort((a, b) => a.at - b.at);
const leftOf = (p: Past | undefined): { left?: string } => ((programs) => (programs ? { left: programs } : {}))([...new Set((p?.behind ?? []).map((x) => x.program))].slice(0, 3).join(", "));
/** The entries that could run now. */
const ready = (rows: readonly LineReading[], wakes: (e: Entry) => boolean): Entry[] => rows.flatMap((r) => (r.look.pause ? [] : r.look.waiters.filter((w) => able(w) && (!w.parked || wakes(w.entry))).map((w) => w.entry)));

/** How a loan ended, or undefined while it goes on. */
export function endOf(l: Kept, rows: readonly LineReading[], mine: Mine, { now, gone, slept, since = 0, wakes }: Borrower): End | undefined {
	const own = holders(rows).filter((h) => h.entry && mine(h.entry));
	if (own.some((h) => h.entry!.state === "held" && uses(h))) return undefined; // it uses the screen, whatever its session said or became
	if (gone === undefined && l.back === undefined && (ready(rows, wakes).some(mine) || own.some((h) => h.entry!.state === "offered" && !h.gone && now - Math.max(h.entry!.offeredAt ?? 0, since) < OFFER_MS))) return undefined;
	const last = pasts(rows).filter((p) => p.at >= l.from && mine(p)).at(-1), at = Math.max(l.since, last?.at ?? 0), left = leftOf(last);
	if (l.back !== undefined) return { how: "given-back", at: Math.max(at, l.back), ...left };
	if (gone !== undefined) return { how: "session-gone", at: Math.max(at, gone), ...left };
	if (!last) return slept === undefined ? undefined : { how: "given-back", at: Math.max(at, slept) };
	const other = held(rows).some((h) => !h.entry || !mine(h.entry)), over = now - Math.max(last.at, l.later ?? 0, since) >= REST_MS;
	return slept !== undefined || other || over ? { how: howOf(last), at, ...left } : undefined;
}
/** The turn of somebody else that holds the screen, or is next for it. `null`: one this version cannot read. `wakes`: whether sb wakes the sleeping main of an entry for its turn, without the boss. */
export function nextOf(rows: readonly LineReading[], mine: Mine, wakes: (e: Entry) => boolean): Entry | null | undefined {
	for (const h of held(rows)) if (!h.entry || !mine(h.entry)) return h.entry ?? null;
	return ready(rows, wakes).find((e) => !mine(e));
}
/** A turn that runs on the screen, anybody's. */
export const runs = (rows: readonly LineReading[]): Entry | undefined => held(rows).find((h) => h.entry?.state === "held")?.entry;
/** A turn holds the screen, also one this version cannot read. */
export const busy = (rows: readonly LineReading[]) => held(rows).some((h) => h.entry?.state !== "offered");
/** Whether nobody has used the screen for so long that he may come back to it. `since`: the last look that saw it in use, or the wake of the computer. */
export const quiet = (rows: readonly LineReading[], now: number, since = 0): boolean => ((last) => last === 0 || now - Math.max(last, since) >= REST_MS)(pasts(rows).at(-1)?.at ?? 0);
/** An end once others used the screen too: after it, the time, how it ended and what was left are the last turn's. A bad end before that one stays said, also one of somebody else's while the loan stood (`from`). */
export function endAfter(rows: readonly LineReading[], e: End, from: number, mine: Mine): End {
	const all = pasts(rows), last = all.filter((p) => p.at > e.at).at(-1), bad = e.untidy || !tidy(e.how) || all.some((p) => p.at >= from && (p.at > e.at || !mine(p)) && !tidy(howOf(p)));
	if (!last) return bad && tidy(e.how) ? { ...e, untidy: true } : e;
	const how = howOf(last);
	return { at: last.at, how, ...leftOf(last), ...(bad && tidy(how) ? { untidy: true as const } : {}) };
}
