import type { AwayLook, AwayRow, ParkLine } from "../src/contracts/pause.ts";
import { whenOf } from "./aderest.ts";
import { m } from "./sentences.ts";

// The words of paused work (docs/specs/2027-01-01-one-pause.md, section 8): the pane (paused.ts), the foot of a paused conversation (adeaway.ts), ADE's states (adestate.ts) and the work board (board.ts, away.ts) take them from here. A row says its `condition`, never `until`.

const DAY = 86_400_000;
/** A text a main wrote, cut to a sane length. */
export const cut = (text: string, max = 200) => (text.length > max ? `${text.slice(0, max)}…` : text);
export const longWords = (p: Pick<AwayRow, "since">, now: number) => m.pu_long({ n: Math.floor((now - p.since) / DAY) });

/** What brings it back, or that this has come and it waits for room; none: it waits for him. */
export function conditionWords(p: ParkLine, now: number): string | undefined {
	const c = p.condition;
	// It is to go on and waits for room: its time came, or something else set it off before, his press or a message.
	if (p.status === "red" || p.overdue !== undefined) return `${c?.by === "time" && c.until <= now ? m.pu_due({ time: whenOf(c.until, now) }) : m.pu_ready()}${p.critical ? ` ${m.board_park_critical()}` : ""}`;
	if (!c) return undefined;
	if (c.by === "time") return m.pu_at({ time: new Date(c.until).toDateString() === new Date(now).toDateString() ? m.pu_today({ time: whenOf(c.until, now) }) : whenOf(c.until, now) });
	if (c.by === "answer") return m.pu_answer({ what: cut(p.need ?? p.why) });
	const waits = [...(c.on?.length ? [m.pu_waits({ what: cut(c.on.join(m.pu_and())) })] : []), ...(c.trains ?? []).map((what) => m.pu_waits_train({ what: cut(what) })), ...(c.unnamed ?? []).map((what) => m.pu_waits_unnamed({ what: cut(what) }))];
	return [...(c.by === "check" ? [m.pu_check({ what: cut(p.why) })] : waits.length ? waits : [m.pu_waits({ what: cut(p.why) })]), m.pu_latest({ time: whenOf(c.until, now) })].join(" · ");
}
/** One wait of the opened one: what is to be done, or whose result nothing here names. */
export const waitWords = ({ link, name, unnamed }: NonNullable<AwayLook["waitsFor"]>[number]) => ((of) => (unnamed ? m.pu_item_unnamed(of) : link.startsWith("train:") ? m.pu_item_train(of) : m.pu_item(of)))({ what: cut(name ?? link) });
/** Its second line: why it could not be opened, that it is on its way, what he must answer, or its condition. None for one that only waits for him. */
export function pauseLine(p: AwayRow, now: number): string | undefined {
	if (p.state === "failed") return cut((p.unserved ? m.board_park_unserved() : p.error) ?? "", 400);
	if (p.hold?.stopping) return m.pu_pausing();
	if (p.status === "wake") return m.board_waking();
	if (p.need) return cut(p.need);
	return p.state === "unmet" ? m.board_park_unmet({ why: cut(p.unmet ?? p.why) }) : conditionWords(p, now);
}
/** All of it in one sentence, where no row stands around it. */
export const pauseSays = (p: AwayRow, now: number) => (p.state === "failed" ? m.board_park_failed({ error: pauseLine(p, now)!, command: p.command ?? "" }) : p.state === "long" ? longWords(p, now) : (pauseLine(p, now) ?? m.pu_wait()));
/** The same for the header of its conversation, which has room for a word or a time. */
export const pauseWord = (p: AwayRow, now: number) => (p.hold?.stopping || p.status === "wake" || (p.condition?.by === "time" && p.condition.until > now && p.status !== "red" && !p.need) ? pauseLine(p, now)! : p.condition || p.status === "red" ? m.pu_door() : m.pu_wait());
/** Its mark: the seal for what waits for him, the clock for a time, the hourglass for the rest. */
export const markOf = (p: Pick<ParkLine, "condition">) => (p.condition ? (p.condition.by === "time" ? "wake" : "wait") : "held");
