/** Local display facts only. A description or classifier match may be shown; never substitute a command, prompt or output. */
export interface HeavyActivity { kind: "heavy"; label: string; at: number; place: number; waiting: number; target?: never }
export type Background = HeavyActivity | { kind: "monitor" | "wake"; label: string; at: number; target?: "monitor" | "loop" };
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
	if ((x.kind === "monitor" || x.kind === "wake") && label(x.label) && whole(x.at)) return { kind: x.kind, label: label(x.label), at: x.at, ...(x.kind === "wake" && (x.target === "monitor" || x.target === "loop") && { target: x.target }) };
}
export const backgroundText = (b: Background, now?: number) => b.kind === "heavy" ? `queued for heavy slot ${b.place} of ${b.waiting} (matched: ${b.label})` : `waiting on ${b.kind === "wake" ? `wake for${b.target ? ` ${b.target}` : ""}` : "monitor"} ${b.label}${now === undefined ? "" : `, ${Math.max(0, Math.floor((now - b.at) / 60_000))} min`}`;
