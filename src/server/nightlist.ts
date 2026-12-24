import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clock, REPORT_FILE } from "../autostate.ts";
import type { AskRecord } from "./askstore.ts";
import type { Plan, Round } from "./autoround.ts";
import type { Touch } from "./needcard.ts";

// The morning list's part of the need cards and the round (docs/specs/2026-12-25-auto-alert.md, The morning list): what the night rule let go and how to undo it, the cards that wait for the boss, and what each main reached of its
// plan. It stands in the return list of the period (`auto-report.json`, autotower.ts) as one optional field, so a reader that does not know it reads the list as before. Every word is the record's.

export interface RuledRow { q: string; at: string; by: string; question: string; option: string; undo: string }
export interface OpenRow { q: string; at: string; by: string; question: string; recommend: string; touches: Touch[]; undo: boolean }
export interface PlanRow { by: string; tonight: string[]; /** Absent: the main gave no word of it, which is no failure. */ reached?: string[] }
export interface NightList {
	ruled: RuledRow[]; open: OpenRow[]; plans: PlanRow[];
	/** Cards that closed because their asker was gone with no successor. */
	gone?: number;
	/** The cards he answered whose asker has not heard it. */
	unheard?: { q: string; by: string }[];
}
type Card = AskRecord & { need: NonNullable<AskRecord["need"]> };
const iso = (ms: number) => new Date(ms).toISOString();

/** The list of one period; undefined when there is nothing to say. */
export function nightList(cards: Card[], round: Round | undefined, since: number, until: number): NightList | undefined {
	const within = (ms: number | undefined) => ms !== undefined && ms >= since && ms <= until, q = (r: Card) => `Q${r.n}`, by = (r: Card) => r.asker.name, one = (r: Card) => r.questions![0]!;
	const mine = round && round.state !== "collecting" && (!round.ended || Date.parse(round.ended) >= since) && Date.parse(round.words[0]!.at) <= until ? round : undefined;
	const list: NightList = {
		ruled: cards.filter((r) => within(r.ruled?.at)).map((r) => ({ q: q(r), at: iso(r.ruled!.at), by: by(r), question: one(r).question, option: one(r).options[r.ruled!.option]!, undo: r.need.undo || "" })),
		open: cards.filter((r) => r.state === "open").map((r) => ({ q: q(r), at: iso(r.since), by: by(r), question: one(r).question, recommend: one(r).options[r.need.recommend]!, touches: r.need.touches, undo: r.need.undo !== false })),
		plans: Object.values(mine?.plans ?? {}).filter((p: Plan) => p.tonight.length || p.reached).map((p) => ({ by: p.name, tonight: p.tonight, ...(p.reached ? { reached: p.reached } : {}) })),
	};
	const gone = cards.filter((r) => r.closed?.why === "asker-ended" && within(r.closed.at)).length, unheard = cards.filter((r) => r.told && r.told.status !== "delivered" && r.over === undefined).map((r) => ({ q: q(r), by: by(r) }));
	return list.ruled.length || list.open.length || list.plans.length || gone || unheard.length ? { ...list, ...(gone ? { gone } : {}), ...(unheard.length ? { unheard } : {}) } : undefined;
}

const said = (lines: string[]) => lines.map((l) => `「${l}」`).join("; ");
/** The cards as `/boss auto off` prints them: what was decided without him first, then what waits. */
export function cardLines(n: NightList): string[] {
	const out: string[] = [];
	if (n.ruled.length) out.push(`Decided by the night rule, not by you (${n.ruled.length}); to undo one, tell its main:`, ...n.ruled.map((r) => `- ${r.q} at ${clock(r.at)}, ${r.by}: 「${r.question}」 → 「${r.option}」. Undo: 「${r.undo}」`));
	if (n.open.length) out.push(`Questions that wait for you (${n.open.length}); nobody has decided them, and you answer each in its main's own pane:`, ...n.open.map((r) => `- ${r.q}, ${r.by}: 「${r.question}」 It recommends 「${r.recommend}」.${r.touches.length ? ` Touches ${r.touches.join(", ")}.` : ""}${r.undo ? "" : " Cannot be undone."}`));
	if (n.unheard?.length) out.push(`Your answer has not reached its asker: ${n.unheard.map((r) => `${r.q} (${r.by})`).join(", ")}.`);
	if (n.gone) out.push(`${n.gone} question${n.gone > 1 ? "s" : ""} closed because the asker left.`);
	return out;
}
/** Each main's plan against what it says it reached. */
export const planLines = (n: NightList): string[] => (!n.plans.length ? [] : ["What each main planned and reached:", ...n.plans.map((p) => `- ${p.by}: planned ${p.tonight.length ? said(p.tonight) : "nothing"}. ${p.reached ? `Reached ${p.reached.length ? said(p.reached) : "nothing"}.` : "No word of what it reached."}`)]);
/** The lines of the last return list, for `/boss auto` in a pane that did not end the period; none when the file does not read. */
export function lastNightLines(dir: string): string[] {
	try {
		const { night } = JSON.parse(readFileSync(join(dir, REPORT_FILE), "utf8")) as { night?: NightList };
		return night ? [...cardLines(night), ...planLines(night)] : [];
	} catch {
		return [];
	}
}
