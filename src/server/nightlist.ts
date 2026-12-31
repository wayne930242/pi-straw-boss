import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clock, REPORT_FILE } from "../autostate.ts";
import type { AskRecord } from "./askstore.ts";
import type { Plan, Round } from "./autoround.ts";
import { type Place, placesText, sansUndo, type Touch } from "./needcard.ts";

// The morning list's part of the need cards and the round (docs/specs/2026-12-25-auto-alert.md, The morning list): what the night rule let go and how to undo it, the cards that wait for the boss, and what each main reached of its
// plan. It stands in the return list of the period (`auto-report.json`, autotower.ts) as one optional field, so a reader that does not know it reads the list as before. Every word is the record's.

export interface RuledRow { q: string; at: string; by: string; question: string; option: string; undo: string; /** In every row: absent in a list written before cards said it. */ where?: Place[] }
export interface OpenRow { q: string; at: string; by: string; question: string; recommend: string; touches: Touch[]; where?: Place[]; undo: boolean }
export interface PlanRow { by: string; tonight: string[]; /** Absent: the main gave no word of it, which is no failure. */ reached?: string[] }
export interface TakenRow { q: string; at: string; by: string; question: string; touches: Touch[]; where?: Place[]; next?: { q: string; question: string; /** What became of it. */ now: "went" | "waits" | "answered" | "closed" } }
export interface GoneRow { q: string; at: string; by: string; question: string; where?: Place[] }
/** A card its raiser ended with words of his: a wait card (waitsettle.ts), which the tower's memory keeps for a day only, or a need card (`id` is `Q<n>`, needsettle.ts). */
export interface SettledRow { workspace: string; id: string; at: string; by: string; card: string; quote: string; where: string }
export interface NightList {
	ruled: RuledRow[]; open: OpenRow[]; plans: PlanRow[];
	/** Cards an asker took back this evening, and what it posted next: a question put in softer words shows here. */
	taken?: TakenRow[];
	/** Cards that closed because their asker was gone with no successor, since the round began. */
	gone?: GoneRow[];
	/** Cards their raiser ended this evening with words it says are his. */
	settled?: SettledRow[];
	/** Every row is an earlier period's, whose list no terminal had printed (`carry`): this period's own part is still to come, or empty. */
	carried?: true;
	/** The cards he answered whose asker has not heard it. */
	unheard?: { q: string; by: string }[];
}
type Card = AskRecord & { need: NonNullable<AskRecord["need"]> };
const iso = (ms: number) => new Date(ms).toISOString();

/** The list of one period; undefined when there is nothing to say. `moved`: the session a session's work is in now; `unread`: when the last list ended that no terminal has printed, whose waiting cards may have closed since then. */
export function nightList(cards: Card[], round: Round | undefined, since: number, until: number, moved: (session: string) => string = (id) => id, unread?: number, noted: SettledRow[] = []): NightList | undefined {
	const within = (ms: number | undefined) => ms !== undefined && ms >= since && ms <= until, q = (r: Card) => `Q${r.n}`, by = (r: Card) => r.asker.name, one = (r: Card) => r.questions![0]!, same = (r: Card) => sansUndo({ ...one(r), need: r.need });
	const mine = round && round.state !== "collecting" && (!round.ended || Date.parse(round.ended) >= since) && Date.parse(round.words[0]!.at) <= until ? round : undefined;
	const list: NightList = {
		ruled: cards.filter((r) => within(r.ruled?.at)).map((r) => ({ q: q(r), at: iso(r.ruled!.at), by: by(r), question: one(r).question, option: one(r).options[r.ruled!.option]!, undo: r.need.undo || "", where: r.need.where })),
		open: cards.filter((r) => r.state === "open").map((r) => ({ q: q(r), at: iso(r.since), by: by(r), question: one(r).question, recommend: one(r).options[r.need.recommend]!, touches: r.need.touches, where: r.need.where, undo: r.need.undo !== false })),
		plans: Object.values(mine?.plans ?? {}).filter((p: Plan) => p.tonight.length || p.reached).map((p) => ({ by: p.name, tonight: p.tonight, ...(p.reached ? { reached: p.reached } : {}) })),
	};
	const from = Math.min(since, mine ? Date.parse(mine.words[0]!.at) : since, unread ?? since), ended = (why: "withdrawn" | "asker-ended") => cards.filter((r) => r.closed?.why === why && r.closed.at >= from && r.closed.at <= until);
	const row = (r: Card): GoneRow => ({ q: q(r), at: iso(r.closed!.at), by: by(r), question: one(r).question, where: r.need.where });
	const taken = ended("withdrawn").map((r): TakenRow => {
		const later = cards.filter((x) => moved(x.asker.session) === moved(r.asker.session) && x.n > r.n && x.since <= until).sort((a, b) => a.n - b.n), next = later.find((x) => same(x) === same(r)) ?? later[0]; // the same card posted again before any other
		return { ...row(r), touches: r.need.touches, ...(next ? { next: { q: q(next), question: one(next).question, now: next.ruled ? "went" : next.state === "open" ? "waits" : next.answer ? "answered" : "closed" } } : {}) };
	});
	const gone = ended("asker-ended").map(row), unheard = cards.filter((r) => r.told && r.told.status !== "delivered" && r.over === undefined).map((r) => ({ q: q(r), by: by(r) }));
	const needs = cards.flatMap((r): SettledRow[] => (r.answer?.said ? [{ workspace: r.asker.workspace ?? "", id: q(r), at: iso(r.answer.at), by: r.answer.said.name, card: one(r).question, quote: r.answer.said.quote, where: r.answer.said.where }] : []));
	const settled = [...noted, ...needs].filter((r) => Date.parse(r.at) >= from && Date.parse(r.at) <= until).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
	return list.ruled.length || list.open.length || list.plans.length || taken.length || gone.length || unheard.length || settled.length ? { ...list, ...(settled.length ? { settled } : {}), ...(taken.length ? { taken } : {}), ...(gone.length ? { gone } : {}), ...(unheard.length ? { unheard } : {}) } : undefined;
}

/** The most rows of a kind that go on from list to list. */
const CARRY_MAX = 500;
/** The list of this period with what the last one held and no terminal has printed: a decision made without him is never lost because two periods ended before he read the first. What waits is always as it stands now. */
export function carry(now: NightList | undefined, left: NightList | undefined): NightList | undefined {
	if (!left) return now;
	const rows = <T extends { q: string }>(old: T[] | undefined, own: T[] | undefined): T[] => { const mine = own ?? []; return [...(Array.isArray(old) ? old : []).filter((r) => !mine.some((m) => m.q === r.q)), ...mine].slice(-CARRY_MAX); };
	const ruled = rows(left.ruled, now?.ruled), taken = rows(left.taken, now?.taken), gone = rows(left.gone, now?.gone), plans = [...(Array.isArray(left.plans) ? left.plans : []).filter((p) => !now?.plans.some((m) => m.by === p.by)), ...(now?.plans ?? [])].slice(-CARRY_MAX);
	const settled = [...(Array.isArray(left.settled) ? left.settled : []).filter((r) => !now?.settled?.some((m) => m.workspace === r.workspace && m.id === r.id && m.at === r.at)), ...(now?.settled ?? [])].slice(-CARRY_MAX);
	if (!now && !ruled.length && !taken.length && !gone.length && !plans.length && !settled.length) return undefined;
	const { taken: _taken, gone: _gone, settled: _settled, ...own } = now ?? { open: [], carried: true as const };
	return { ...own, ruled, plans, ...(taken.length ? { taken } : {}), ...(gone.length ? { gone } : {}), ...(settled.length ? { settled } : {}) };
}

const NEXT: Record<NonNullable<TakenRow["next"]>["now"], string> = { went: "the night rule let it go", waits: "it waits for you", answered: "you answered it", closed: "it closed with no answer" };
const said = (lines: string[]) => lines.map((l) => `「${l}」`).join("; ");
const place = (r: { where?: Place[] }) => `Where: ${placesText(r.where)}.`;
/** The cards as `/boss auto off` prints them: what was decided without him first, then what waits. */
export function cardLines(n: NightList): string[] {
	const out: string[] = [];
	if (n.ruled.length) out.push(`Decided by the night rule, not by you (${n.ruled.length}); to undo one, tell its main:`, ...n.ruled.map((r) => `- ${r.q} at ${clock(r.at)}, ${r.by}: 「${r.question}」 → 「${r.option}」. Undo: 「${r.undo}」 ${place(r)}`));
	if (n.open.length) out.push(`Questions that wait for you (${n.open.length}); nobody has decided them. Answer with /boss auto ask:`, ...n.open.map((r) => `- ${r.q}, ${r.by}: 「${r.question}」 It recommends 「${r.recommend}」. ${place(r)}${r.touches.length ? ` Touches ${r.touches.join(", ")}.` : ""}${r.undo ? "" : " Cannot be undone."}`));
	if (n.taken?.length) out.push(`Questions their asker took back (${n.taken.length}); each closed with no answer on the card:`, ...n.taken.map((r) => `- ${r.q}, ${r.by}: 「${r.question}」 ${place(r)}${r.touches.length ? ` Touches ${r.touches.join(", ")}.` : ""}${r.next ? ` Next it posted ${r.next.q} 「${r.next.question}」: ${NEXT[r.next.now]}.` : ""}`));
	if (n.gone?.length) out.push(`Questions that closed because their asker left (${n.gone.length}); each closed with no answer on the card:`, ...n.gone.map((r) => `- ${r.q}, ${r.by}: 「${r.question}」 ${place(r)}`));
	const ended = (rows: SettledRow[], head: string) => { if (rows.length) out.push(`${head} (${rows.length}); if you did not say them, ${rows[0]!.id.startsWith("Q") ? "tell that main, which asks you again" : "take the card back within a day with /boss memory reopen"}:`, ...rows.map((r) => `- ${r.id} at ${clock(r.at)}, ${r.by}: ${r.card} 「${r.quote}」 (${r.where})`)); };
	const [asked = [], waited = []] = [n.settled?.filter((r) => r.id.startsWith("Q")), n.settled?.filter((r) => !r.id.startsWith("Q"))];
	ended(waited, "Wait cards ended with words their raiser says are yours");
	ended(asked, "Questions ended with words their asker says are yours");
	if (n.unheard?.length) out.push(`Your answer has not reached its asker: ${n.unheard.map((r) => `${r.q} (${r.by})`).join(", ")}.`);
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
