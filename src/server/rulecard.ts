import { readAuto } from "../autostate.ts";
import { HEAD_KEY } from "../headkey.ts";
import { type Rule, scopeKey, stamp, standingOf } from "../rules/record.ts";
import { ruleWords } from "../rules/words.ts";
import type { Slot } from "./record.ts";
import { addCardWait, type Entry, lapsed, loadMemory, Refused, resolveWait, type RuleAsk, updateMemory } from "./towermemory.ts";
import { readHeadService, readService, listServices, towerKeys } from "./towerstore.ts";
import type { Lang, Raiser } from "./waitcard.ts";

// The card sb itself writes when a line of the boss does not end a rule by itself (docs/specs/2026-12-29-rules.md, Lifting): a wait card, so his pane, the page, the phone and `/boss wait` show the same one, auto mode parks
// it, and the first press wins. No word of it is an agent's. The entry carries what it asks (`rule`), and the press is read by the option's place (ruleops.ts `pressRule`), never by its text.

/** The options in their order: end it for all, keep it, and let one part through when the caller named one. */
export const LIFT = 0, KEEP = 1, OPEN = 2;
type Kept = { workspace: string; entry: Entry };
/** Include recent presses as well as open cards in every tower's memory. */
function cardsOf(slot: Slot, ids: readonly string[]): Kept[] {
	return [HEAD_KEY, ...towerKeys(slot)].flatMap((workspace) => loadMemory(slot, workspace).memory.entries.flatMap((entry) => (entry.rule && ids.includes(entry.rule.id) ? [{ workspace, entry }] : [])));
}
export interface CardAsk { rule: Rule; review?: RuleAsk["review"]; part?: Pick<RuleAsk, "scope" | "text">; raiser?: Raiser; /** Whether he typed a line about the rule since then: his own word ends the pause after "keep". */ spoke?(since: number): boolean; workspace?: string; lang: Lang; now: number }
/** Whether he can still press it: the lists leave out a lapsed card, and one of a tower that closed. */
const pressable = (slot: Slot, { workspace, entry }: Kept, now: number) => !entry.press && entry.state === "open" && !lapsed(entry, now) && Boolean(workspace === HEAD_KEY ? readHeadService(slot) : readService(slot, workspace));
/** The open card of the rule that he can press, or a new one in the caller's tower, else the head's. `other`: the card was there before and does not offer this part. */
export function askCard(slot: Slot, q: CardAsk): { workspace: string; id: string; other?: true } {
	const cards = cardsOf(slot, [q.rule.id]), open = cards.find((c) => pressable(slot, c, q.now));
	// Recover a write interrupted between card and rule, even after the card lapsed.
	const delivered = q.review && cards.find(({ entry: e }) => e.rule?.review?.standing === q.review!.standing && !e.press && e.state === "open");
	if (delivered) return { workspace: delivered.workspace, id: delivered.entry.id };
	if (open && (!open.entry.rule?.review || open.entry.rule.review.standing === standingOf(q.rule))) return { workspace: open.workspace, id: open.entry.id, ...(q.review || (q.part && q.part.text !== open.entry.rule!.text) ? { other: true as const } : {}) };
	if (cards.some(({ entry: e }) => e.press?.act === "choose" && e.press.option === KEEP && q.now - Date.parse(e.press.at) < 600_000 && !q.spoke?.(Date.parse(e.press.at)) && (!q.part || scopeKey(e.rule?.scope) === scopeKey(q.part.scope)))) throw new Refused(`He just kept ${q.rule.id}. Do not ask again unless he brings it up or needs a different part; /boss rule lift ${q.rule.id}, typed by him, ends it at once.`);
	const workspace = q.workspace && readService(slot, q.workspace) ? q.workspace : readHeadService(slot) ? HEAD_KEY : listServices(slot)[0]?.workspace;
	if (!workspace) throw new Refused(`No tower runs here to hold the card. Ask him to type /boss rule lift ${q.rule.id}.`);
	closeCards(slot, [q.rule.id], q.now); // one he answered in words (they went to its asker), or can no longer press: the question is put again
	const auto = readAuto(slot.stateDir), card = ruleWords(q.lang).card(q.rule, stamp(q.rule.said.at), q.part?.text);
	if (q.review) {
		const date = stamp(q.review.until), en = q.lang === "en";
		card.happened = en ? "This rule has no end. It stays in force unless you end it." : "這條規定沒有期限。你沒解除前仍然有效。";
		card.options[KEEP]!.then = en ? "Ask again in seven days." : "七天後再問。";
		card.options.push(en ? { label: `Until ${date}`, then: "End then. For another date, edit the rule on the Rules page." } : { label: `到 ${date} 為止`, then: "屆時自動解除。其他日期可到規定頁修改。" });
	}
	const entry = updateMemory(slot, workspace, q.now, (m) => {
		const e = addCardWait(m, q.now, "rule", { ok: true, card: { type: "choice", lang: q.lang, ...card }, from: "self" }, q.raiser, auto.kind === "ok" && auto.state.on);
		e.rule = { id: q.rule.id, ...q.part, ...(q.review ? { review: q.review } : {}) };
		return e;
	}).value;
	return { workspace, id: entry.id };
}
/** The rule ended another way: its card asks nothing any more. */
export function closeCards(slot: Slot, ids: readonly string[], now: number, weekly = false): void {
	for (const { workspace, entry } of cardsOf(slot, ids)) if (!entry.press && (!weekly || entry.rule?.review) && (entry.state === "open" || entry.state === "answered")) try { updateMemory(slot, workspace, now, (m) => void resolveWait(m, entry.id, undefined, now)); } catch { /* it went meanwhile */ }
}
