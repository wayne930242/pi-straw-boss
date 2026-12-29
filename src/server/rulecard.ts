import { readAuto } from "../autostate.ts";
import { HEAD_KEY } from "../headkey.ts";
import { type Rule, stamp } from "../rules/record.ts";
import { ruleWords } from "../rules/words.ts";
import type { Slot } from "./record.ts";
import { addCardWait, type Entry, loadMemory, Refused, resolveWait, type RuleAsk, updateMemory } from "./towermemory.ts";
import { readHeadService, readService, listServices, towerKeys } from "./towerstore.ts";
import type { Lang, Raiser } from "./waitcard.ts";

// The card sb itself writes when a line of the boss does not end a rule by itself (docs/specs/2026-12-29-rules.md, Lifting): a wait card, so his pane, the page, the phone and `/boss wait` show the same one, auto mode parks
// it, and the first press wins. No word of it is an agent's. The entry carries what it asks (`rule`), and the press is read by the option's place (ruleops.ts `pressRule`), never by its text.

/** The options in their order: end it for all, keep it, and let one part through when the caller named one. */
export const LIFT = 0, KEEP = 1, OPEN = 2;
type Kept = { workspace: string; entry: Entry };
/** The open cards about these rules, in every tower's memory: there is one per rule on this computer. */
function cardsOf(slot: Slot, ids: readonly string[]): Kept[] {
	return [HEAD_KEY, ...towerKeys(slot)].flatMap((workspace) => loadMemory(slot, workspace).memory.entries.flatMap((entry) => (entry.rule && ids.includes(entry.rule.id) && !entry.press && (entry.state === "open" || entry.state === "answered") ? [{ workspace, entry }] : [])));
}
export interface CardAsk { rule: Rule; part?: Pick<RuleAsk, "scope" | "text">; raiser: Raiser; workspace?: string; lang: Lang; now: number }
/** The open card of the rule, or a new one in the caller's tower, else the head's. `other`: the card was there before and does not offer this part. */
export function askCard(slot: Slot, q: CardAsk): { workspace: string; id: string; other?: true } {
	const old = cardsOf(slot, [q.rule.id]), open = old.find((c) => c.entry.state === "open");
	if (open) return { workspace: open.workspace, id: open.entry.id, ...(q.part && q.part.text !== open.entry.rule!.text ? { other: true as const } : {}) };
	const workspace = q.workspace && readService(slot, q.workspace) ? q.workspace : readHeadService(slot) ? HEAD_KEY : listServices(slot)[0]?.workspace;
	if (!workspace) throw new Refused(`No tower runs here to hold the card. Ask him to type /boss rule lift ${q.rule.id}.`);
	closeCards(slot, [q.rule.id], q.now); // one he answered in words: they went to its asker, and the question is put again
	const auto = readAuto(slot.stateDir), card = ruleWords(q.lang).card(q.rule, stamp(q.rule.said.at), q.part?.text);
	const entry = updateMemory(slot, workspace, q.now, (m) => {
		const e = addCardWait(m, q.now, "rule", { ok: true, card: { type: "choice", lang: q.lang, ...card }, from: "self" }, q.raiser, auto.kind === "ok" && auto.state.on);
		e.rule = { id: q.rule.id, ...q.part };
		return e;
	}).value;
	return { workspace, id: entry.id };
}
/** The rule ended another way: its card asks nothing any more. */
export function closeCards(slot: Slot, ids: readonly string[], now: number): void {
	for (const { workspace, entry } of cardsOf(slot, ids)) try { updateMemory(slot, workspace, now, (m) => void resolveWait(m, entry.id, undefined, now)); } catch { /* it went meanwhile */ }
}
