import type { Act, Rule } from "./record.ts";

// When a line the boss typed ends a rule (docs/specs/2026-12-29-rules.md, Lifting): his whole line is one of the forms below, or names the rule's id with an end word and nothing else. A longer sentence is never judged:
// sb asks him with its own card (src/server/rulecard.ts). No imports but types.

/** `open`: the whole lines that open an act again. `ban`: words that state its ban; one after such a line, and the line counts no more. */
const FORMS: Record<Act, { open: readonly string[]; ban: RegExp }> = {
	"ticket.create": { open: ["可以開票", "可以開新票", "可以開單", "開放開票", "恢復開票", "恢復開新票", "可以繼續開票", "解除開票限制"], ban: /不(?:要|能|准)?再?開新?[票單]|停開|別再?開新?[票單]|停止開[票單]/u },
	"work.start": { open: ["可以派工", "可以開工", "可以開始新工作", "可以開新工作", "開放派工", "恢復派工", "可以繼續派工", "解除派工限制"], ban: /不(?:要|能|准)?再?(?:派工|開工|開始新?工作)|別再?(?:派工|開工)|停止派工|停工/u },
};
/** Opens everything, when one rule alone is in force. */
const ALL = "都可以開";
const IDS = String.raw`R\d+(?:[\s、,，和跟與及]+R\d+)*`, END = "(?:解除|取消|結束|lift|end)", BY_ID = new RegExp(String.raw`^(?:${END}\s*(${IDS})|(${IDS})\s*${END})$`, "iu");

/** His line without the marks at its ends (a question mark stays) and the words that only soften it. */
function bare(line: string): string {
	let t = line, was: string;
	do (was = t, t = t.replace(/^[\s。.!！~，,、「」"]+|[\s。.!！~，,、「」"]+$/gu, "").replace(/^(?:好|OK|那)(?!$)|[了吧啊喔]$/giu, "")); while (t !== was);
	return t;
}
type Ban = Pick<Rule, "id" | "effect" | "acts">;
/** What his line opens of `r`: every act, or some of them; undefined: it ends nothing. `others`: the rules in force beside it. `fits`: those the line would open as well, so sb asks him which. */
export function liftOf(r: Ban, others: readonly Ban[], line: string): { all?: true; acts?: string[]; fits?: Ban[] } | undefined {
	const t = bare(line), ids = BY_ID.exec(t.replace(/^可以\s*/u, ""));
	if (ids) return new Set((ids[1] ?? ids[2])!.toUpperCase().match(/R\d+/g)).has(r.id) ? { all: true } : undefined;
	const stops = others.filter((o) => o.effect === "stop");
	if (r.effect !== "stop") return undefined;
	if (t === ALL) return stops.length ? { fits: stops } : { all: true };
	const said = t.replace(/^可以(?=恢復|開放|解除)/u, ""), acts = (r.acts ?? []).filter((a) => FORMS[a as Act]?.open.includes(said));
	if (!acts.length) return undefined;
	const fits = stops.filter((o) => o.acts?.some((a) => acts.includes(a)));
	return fits.length ? { fits } : acts.length === r.acts!.length ? { all: true } : { acts };
}
/** Whether a line of his states this ban again: in its words, or in a word of its acts. */
export const restates = (r: Pick<Rule, "means" | "quote" | "acts">, line: string): boolean =>
	[r.means, r.quote].some((t) => content(t).size > 0 && line.includes(bare(t))) || Boolean(r.acts?.some((a) => FORMS[a as Act]?.ban.test(line)));

const PLAIN = new Set("先不要別停暫時都的了是在有和與或就還再這那個條把被給到為一新開做用可以能會全部所有只好對嗎呢吧啊喔嗯請你我他們麼什怎什也很太更最多少上下中大小前後裡外來去過著得地說看等直收完成對於如果因為所以但而且及其它她");
/** The characters and words of a text that carry meaning. */
function content(text: string): Set<string> {
	const out = new Set<string>();
	for (const [c] of text.matchAll(/\p{Script=Han}/gu)) if (!PLAIN.has(c)) out.add(c);
	for (const [word] of text.toLowerCase().matchAll(/[a-z][a-z0-9_-]{2,}/g)) if (!/^(?:the|and|for|you|not|new|yes|okay|can|now|all|any|this|that|with)$/.test(word)) out.add(word);
	return out;
}
export const shares = (a: string, b: string): boolean => { const y = content(b); return [...content(a)].some((x) => y.has(x)); };
/** Whether his words, or the question they answer, speak of this rule at all: enough for a change he states with `replaces`. */
export const concerns = (r: Rule, line: string, question = ""): boolean => { const ids: string[] = line.toUpperCase().match(/\bR\d+\b/g) ?? []; return ids.length ? ids.includes(r.id) : shares(line, `${r.means}${r.quote}`) || question.toUpperCase().includes(r.id) || question.includes(r.means); };
