/** Local display facts only. A description or classifier match may be shown; never substitute a command, prompt or output. */
export interface HeavyActivity { kind: "heavy"; label: string; at: number; place: number; waiting: number; target?: never }
/** A place in a queue (queued.ts): a resource line's, or with `queue` a heavy slot's or a held launch's. `place` is missing where others pass it. */
export interface LineActivity { kind: "line"; label: string; at: number; state: "waiting" | "offered" | "running"; place?: number; queue?: "heavy" | "launch"; target?: never }
/** `last`: of several running monitors, the start of the newest, when that is not this one; `woken`: a wake that fired waits beside the monitor. */
export type Background = HeavyActivity | LineActivity | { kind: "monitor" | "wake"; label: string; at: number; target?: "monitor" | "loop"; last?: number; woken?: true };
export const rec = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object";
export const label = (x: unknown) => typeof x === "string" ? x.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 100) : "";
const whole = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
export function queueFact(match: unknown, at: unknown, place: unknown, waiting: unknown): HeavyActivity | undefined {
	const name = label(match);
	return name && whole(at) && whole(place) && whole(waiting) && place >= 1 && place <= waiting ? { kind: "heavy", label: name, at, place, waiting } : undefined;
}
export function backgroundOf(x: unknown): Background | undefined {
	if (!rec(x)) return;
	if (x.kind === "heavy") return queueFact(x.label, x.at, x.place, x.waiting);
	if (x.kind === "line" && label(x.label) && whole(x.at) && (x.state === "waiting" || x.state === "offered" || x.state === "running")) return { kind: "line", label: label(x.label), at: x.at, state: x.state, ...(whole(x.place) && x.place >= 1 ? { place: x.place } : {}), ...(x.queue === "heavy" || x.queue === "launch" ? { queue: x.queue } : {}) };
	if ((x.kind === "monitor" || x.kind === "wake") && label(x.label) && whole(x.at)) return { kind: x.kind, label: label(x.label), at: x.at, ...(x.kind === "wake" && (x.target === "monitor" || x.target === "loop") && { target: x.target }), ...(x.kind === "monitor" && whole(x.last) && { last: x.last }), ...(x.kind === "monitor" && x.woken === true && { woken: true as const }) };
}
/** `1st`, `2nd`, `11th`: a waiter's place. */
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
/** `2nd in line mac`, `has the turn on mac`, `2nd in line for a heavy slot`. */
export function lineText(b: LineActivity): string {
	const at = b.place ? ordinal(b.place) : undefined;
	if (b.queue === "launch") return `${at ? `${at} in line` : "in line"} to launch a subagent`;
	if (b.queue === "heavy") return b.state === "running" ? "holds a heavy slot" : `${at ? `${at} in line` : "in line"} for a heavy slot`;
	return b.state === "running" ? `has the turn on line ${b.label}` : b.state === "offered" ? `is offered the turn on line ${b.label}` : `${at ? `${at} in line` : "in line"} ${b.label}`;
}
export const backgroundText = (b: Background, now?: number) => b.kind === "line" ? lineText(b) : b.kind === "heavy" ? `queued for heavy slot ${b.place} of ${b.waiting} (matched: ${b.label})` : `waiting on ${b.kind === "wake" ? `wake for${b.target ? ` ${b.target}` : ""}` : "monitor"} ${b.label}${now === undefined ? "" : `, ${Math.max(0, Math.floor((now - b.at) / 60_000))} min`}`;
