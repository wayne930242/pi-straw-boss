import { clean } from "../boardtext.ts";
import { digestOf } from "../owners.ts";
import { secretShaped } from "./waitcard.ts";

// A need card (docs/specs/2026-12-25-auto-alert.md, Where a need lives): a main's question to the boss for the round before he rests, or while he sleeps. The Ask store keeps it as an Ask of kind `need` (askstore.ts). Here
// are its fields and the check of what a main posts: every field that fails is named in one refusal, so a single retry can fix them all, and a refusal never repeats what looked like a secret. The check judges shape, never the claim.

/** What an act touches that he keeps for himself (his five exceptions, 2026-12-25): 正式區, 刪除資料, 誰能看或改資料, 花錢, 對外發送. */
export const TOUCHES = ["production", "delete", "access", "money", "outside"] as const;
export type Touch = (typeof TOUCHES)[number];
/**
 * Where an act changes something. What a main says of a place is easier to state right than which class of risk an act is in, so anything `elsewhere` waits for him at night (nightrule.ts). A test environment is one no customer uses:
 * he named the production area, not the test places.
 */
export const PLACES = ["own", "test", "ticket", "elsewhere"] as const;
export type Place = (typeof PLACES)[number];
const PLACE: Record<Place, { zh: string; means: string }> = {
	own: { zh: "自己的檔案和分支", means: "files only your own work uses, and your own unmerged branches, here or remote" },
	test: { zh: "沒有客戶使用的測試環境", means: "a test environment that no customer uses; a customer's test area is elsewhere" },
	ticket: { zh: "只有自己團隊看的票", means: "a ticket only your own team reads, its text or its state" },
	elsewhere: { zh: "其他地方", means: "anything else, such as any shared branch, another main's work, a machine or a service others use, or a person; at night it waits" },
};
/** The four places as every agent is told them. */
export const WHERE_TEXT = ["`where` lists every place in which the act changes something:", ...PLACES.map((p) => `- ${p}: ${PLACE[p].means}.`), "Unsure: elsewhere."].join("\n");
/** The form of an `undo` (undoform.ts), as every agent is told it. */
export const UNDO_TEXT = "`undo`: begin with what one does, such as `git revert <commit>` or 還原 <file>; false when there is no way back.";
/** What an agent needs to know to fill in a card. */
export const CARD_TEXT = `${WHERE_TEXT}\n${UNDO_TEXT}`;
const english: Record<Place, string> = { own: "Your files and branches", test: "a test environment with no customers", ticket: "a team-only ticket", elsewhere: "other places" };
/** Agent-facing lists keep the codes. The terminal sheet asks for plain labels in one language. */
export function placesText(where: Place[] | undefined, lang?: "en" | "zh-TW") {
	const places = where?.length ? where : (["elsewhere"] as const);
	return places.map(p => lang === "en" ? english[p] ?? "?" : lang ? PLACE[p]?.zh ?? "?" : `${p} (${PLACE[p]?.zh ?? "?"})`).join(lang === "zh-TW" ? "、" : ", ");
}
/** The question and the options hold what an Ask holds (askstore.ts), so nothing is cut when the card is stored. */
export const NEED = { question: 500, option: 120, optionsMin: 2, optionsMax: 8, text: 160 } as const;

/** One card as a main posts it, for the texts that name the command. */
export const CARD_SHAPE = '{"q": "…", "why": "…", "options": ["…", "…"], "recommend": 0, "because": "…", "touches": "none" or ["production", "delete", "access", "money", "outside"], "where": ["own", "test", "ticket", "elsewhere"], "undo": "…" or false, "without": "…"}';

export interface Need {
	/** The round it joined; none when it was posted after auto mode began without one. */
	round?: string;
	why: string;
	/** The index of the option its main recommends, and why that one. */
	recommend: number;
	because: string;
	/** Empty: the main wrote `none`. */
	touches: Touch[];
	/** Every place in which it changes something. */
	where: Place[];
	/** How to undo it; false: it cannot be undone. */
	undo: string | false;
	/** What stops with no answer. */
	without: string;
}
export interface NeedCard { question: string; options: string[]; need: Omit<Need, "round"> }

const FIELDS = new Set(["q", "why", "options", "recommend", "because", "touches", "where", "undo", "without"]);
const SECRET = "looks like a secret or a key; a card never carries one";
const isText = (v: unknown): v is string => typeof v === "string" && v !== "";

/** A stored need as this build reads it: one written before `where` was asked for says nothing of its place, so it is `elsewhere`. */
export const placed = (n: Need): Need => (n.where ? n : { ...n, where: ["elsewhere"] });
/** Whether a stored `need` has the shape this build writes (`placed` fills in a missing `where`); a record that fails is skipped at the server's start. */
export function isNeed(value: unknown): value is Need {
	const n = value as Partial<Need> | null | undefined;
	return typeof n === "object" && n !== null && isText(n.why) && isText(n.because) && isText(n.without) && Number.isInteger(n.recommend) && (n.undo === false || isText(n.undo)) && Array.isArray(n.touches) && n.touches.every((t) => TOUCHES.includes(t)) && (n.where === undefined || (Array.isArray(n.where) && n.where.length > 0 && n.where.every((p) => PLACES.includes(p)))) && (n.round === undefined || isText(n.round));
}

/** One posted card, checked: the card cleaned as wait cards are, or a line for every field that fails. */
export function checkNeed(raw: unknown): { card?: NeedCard; lines: string[] } {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { lines: ["- need: an object with q, why, options, recommend, because, touches, where, undo and without"] };
	const r = raw as Record<string, unknown>, lines: string[] = [], fail = (field: string, what: string) => void lines.push(`- ${field}: ${what}`);
	const text = (name: string, max: number, what: string): string => {
		const value = clean(r[name], 1_000_000);
		if (!value) fail(name, `missing. ${what}`);
		else if (secretShaped(value)) fail(name, SECRET);
		else if (value.length > max) fail(name, `too long: ${value.length} characters, at most ${max}`);
		return value;
	};
	const question = text("q", NEED.question, "The question he answers."), why = text("why", NEED.text, "Why it comes up.");
	const options = Array.isArray(r.options) ? r.options.map((o) => clean(o, 1_000_000)) : [], bad = options.findIndex((o) => !o || o.length > NEED.option), hidden = options.findIndex((o) => secretShaped(o));
	if (options.length < NEED.optionsMin || options.length > NEED.optionsMax) fail("options", `${NEED.optionsMin} to ${NEED.optionsMax} options, each a line of text`);
	else if (hidden >= 0) fail("options", `option ${hidden + 1} ${SECRET}`);
	else if (bad >= 0) fail("options", `option ${bad + 1} needs 1 to ${NEED.option} characters`);
	else if (new Set(options).size < options.length) fail("options", "two options say the same");
	const recommend = r.recommend as number;
	if (!Number.isInteger(recommend) || recommend < 0 || recommend >= Math.max(1, options.length)) fail("recommend", "the index of the option you recommend, from 0");
	const because = text("because", NEED.text, "Why you recommend that option.");
	const said = typeof r.touches === "string" ? [r.touches] : Array.isArray(r.touches) ? [...new Set(r.touches as unknown[])] : [], none = said.length === 1 && said[0] === "none";
	if (!none && (!said.length || !said.every((t) => (TOUCHES as readonly unknown[]).includes(t)))) fail("touches", `say which it touches (${TOUCHES.join(", ")}), or "none"`);
	const where = typeof r.where === "string" ? [r.where] : Array.isArray(r.where) ? [...new Set(r.where as unknown[])] : [];
	if (!where.length || !where.every((p) => (PLACES as readonly unknown[]).includes(p))) fail("where", `say every place in which it changes something: ${PLACES.join(", ")}`);
	const undo = r.undo === false ? false : text("undo", NEED.text, `How to undo it. ${UNDO_TEXT}`), without = text("without", NEED.text, "What stops when he does not answer.");
	// A field the card has no place for would be dropped without a word, and its writer would think he saw it.
	for (const name of Object.keys(r).filter((k) => !FIELDS.has(k))) fail(secretShaped(name) ? "(withheld)" : clean(name, 40) || "?", "no such field on a card");
	return lines.length ? { lines } : { card: { question, options, need: { why, recommend, because, touches: none ? [] : (said as Touch[]), where: where as Place[], undo, without } }, lines };
}

/** The lines of a refused card or report, with the places explained once when one of them failed. */
export const refusalLines = (lines: string[]): string => [...lines, ...(lines.some((l) => /^- (?:needs\[\d+\]\.)?where: /.test(l)) ? [WHERE_TEXT] : [])].join("\n");

/** Over everything the boss is shown of the card: an answer names it, so it holds for these words and facts alone, and the same card posted again is known. */
export const needDigest = ({ question, options, need: n }: NeedCard): string => digestOf(["need", question, options, n.why, n.recommend, n.because, n.touches, n.where, n.undo, n.without]);
/** A card without its undo: the same for one posted again with another undo and nothing else changed (autoround.ts `putBefore`). */
export const sansUndo = (card: NeedCard): string => needDigest({ ...card, need: { ...card.need, undo: false } });
