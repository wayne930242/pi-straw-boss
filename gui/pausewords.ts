import type { AwayRow, ParkLine } from "../src/contracts/pause.ts";
import { whenOf } from "./aderest.ts";
import type { Answer } from "./post.ts";
import { m } from "./sentences.ts";
import { refusalText } from "./termwords.ts";

// The words of paused work (docs/specs/2027-01-01-one-pause.md, section 8): the pane (paused.ts), the foot of a paused conversation (adeaway.ts), ADE's states (adestate.ts) and the work board (board.ts, away.ts) take them from here. A row says its `condition`, never `until`.

const DAY = 86_400_000;
/** A text a main wrote, cut to a sane length. */
export const cut = (text: string, max = 200) => (text.length > max ? `${text.slice(0, max)}…` : text);
/** A time of day that says today too. */
export const dayTime = (at: number, now: number) => (new Date(at).toDateString() === new Date(now).toDateString() ? m.pu_today({ time: whenOf(at, now) }) : whenOf(at, now));
export const longWords = (p: Pick<AwayRow, "since">, now: number) => m.pu_long({ n: Math.floor((now - p.since) / DAY) });

/** What brings it back, or that this has come and it waits for room; none: it waits for him. */
export function conditionWords(p: ParkLine, now: number): string | undefined {
	const c = p.condition;
	if (!c) return undefined;
	if (p.status === "red" || p.overdue !== undefined) return `${c.by === "time" ? m.pu_due({ time: whenOf(c.until, now) }) : m.pu_ready()}${p.critical ? ` ${m.board_park_critical()}` : ""}`;
	if (c.by === "time") return m.pu_at({ time: dayTime(c.until, now) });
	if (c.by === "work") return m.pu_waits({ what: cut(c.on?.join(m.pu_and()) || p.why) });
	return c.by === "check" ? m.pu_check({ what: cut(p.why) }) : m.pu_answer({ what: cut(p.need ?? p.why) });
}
/** Its second line: why it could not be opened, that it is on its way, what he must answer, or its condition. None for one that only waits for him. */
export function pauseLine(p: AwayRow, now: number): string | undefined {
	if (p.state === "failed") return cut((p.unserved ? m.board_park_unserved() : p.error) ?? "", 400);
	if (p.hold?.stopping) return m.pu_pausing();
	if (p.status === "wake") return m.pu_going();
	if (p.need) return cut(p.need);
	return p.state === "unmet" ? m.board_park_unmet({ why: cut(p.unmet ?? p.why) }) : conditionWords(p, now);
}
/** All of it in one sentence, where no row stands around it. */
export const pauseSays = (p: AwayRow, now: number) => (p.state === "failed" ? m.board_park_failed({ error: pauseLine(p, now)!, command: p.command ?? "" }) : p.state === "long" ? longWords(p, now) : (pauseLine(p, now) ?? m.pu_wait()));
/** Its mark: the seal for what waits for him, the clock for a time, the hourglass for the rest. */
export const markOf = (p: Pick<ParkLine, "condition">) => (p.condition ? (p.condition.by === "time" ? "wake" : "wait") : "held");

const NO: Record<string, () => string> = { gone: () => m.pu_no_gone(), running: () => m.pu_no_running(), busy: () => m.pu_no_busy(), closed: () => m.pu_no_closed(), open: () => m.pu_no_open() };
/** Why a press did not go: sb's `why` in the page's words, else its reason. An answer that never came leaves it unsure, and he may press again. */
export function pauseRefusal(r: Answer): string {
	if (!r.status) return m.pu_unsure();
	const why = r.body.why;
	if (typeof why === "string" && Object.hasOwn(NO, why)) return NO[why]!();
	return r.body.reason ? cut(r.body.reason, 400) : refusalText(r);
}
