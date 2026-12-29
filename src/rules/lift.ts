import { type Act, type Rule } from "./record.ts";

// Whether a line of the boss ends a rule (docs/specs/2026-12-29-rules.md, What counts as a lift). An agent names the rule and quotes him; this reads the words alone. It leans to accepting: a wrong lift costs him one
// command, since his pane names the way back, and a refused right one costs him the same sentence again. No imports but types.

/** Words of an act in his mouth. */
const ACT_WORDS: Record<Act, RegExp> = {
	"ticket.create": /票|單|(?:可以|恢復|繼續|照|重新)開(?=$|[了吧囉啦])|tickets?|issues?/iu,
	"work.start": /派工|開工|動工|上工|認領|接工作|接單|開始做|dispatch|claim|start(?:ing)? work/iu,
};
/** Words that hold one of the characters above and are about something else. */
const OTHER = /簡單|單純|單一|單獨|單位|單元|單字|訂單|清單|選單|表單|名單|帳單|菜單|貨單|發票|股票|投票|門票|支票/gu;
/** Characters that say nothing about which rule he means. */
const PLAIN = new Set("先不要別停暫時都的了是在有和與或就還再這那個條把被給到為一新開做用可以能會全部所有只好對嗎呢吧啊喔嗯請你我他們麼什怎什也很太更最多少上下中大小前後裡外來去過著得地說看等直收完成對於如果因為所以但而且及其它她");
/** He keeps the ban in this clause, or only asks. */
const KEEPS = /先不|還不|不要|(?<![特個分類性級識區告])別(?![的人處名])|暫時不|暫不|等一下再|晚點再|嗎|為什麼|為何/u;
/** Words of the ban itself: they keep it unless the clause ends it (「停止開票的規定取消」). */
const BANS = /不開|不能|不准|不可|不行|禁止|停止|暫停|停開/u;
/** "No need to stop any more" ends a ban, whatever 不要 it holds. */
const UNSTOP = /(?:不要|不用|不必|不需要|別|取消|解除|結束)再?(?:繼續)?(?:暫停|停開|停止|停|擋|等|禁止|限制)/gu;
const ENDS = /解除|取消|恢復|結束|放行|解禁|\b(?:lift|end|remove)\b/iu;
const GOES_ON = /繼續|維持|保留|留著|照舊|keep|still/iu;
const YES = /^(?:可以|好的?|要|是的?|對|嗯|行|沒問題|同意|確認|就這麼做|就這樣做?|照做|照建議|了|吧|啊|喔|ok(?:ay)?|yes|sure|go ahead|please|[\s，,。.!！、~]+)+$/iu;

const idsIn = (text: string) => new Set([...text.matchAll(/(?<![A-Za-z0-9])R\d+(?![0-9A-Za-z])/giu)].map(([id]) => id.toUpperCase()));
/** The characters and words of a text that carry meaning. */
export function content(text: string): Set<string> {
	const out = new Set<string>();
	for (const [c] of text.matchAll(/\p{Script=Han}/gu)) if (!PLAIN.has(c)) out.add(c);
	for (const [word] of text.toLowerCase().matchAll(/[a-z][a-z0-9_-]{2,}/g)) if (!/^(?:the|and|for|you|not|new|yes|okay|can|now|all|any|this|that|with)$/.test(word)) out.add(word);
	return out;
}
export const shares = (a: string, b: string): boolean => { const y = content(b); return [...content(a)].some((x) => y.has(x)); };

/** Whether a clause is about this rule: a word of its acts, or of its line. A rule that stops nothing has no such word, so one character of its line is too little. */
function about(r: Rule, clause: string): boolean {
	const own = `${r.means}${r.quote}`, bare = clause.replace(OTHER, (word) => (own.includes(word) ? word : ""));
	if (r.effect === "stop" && r.acts?.some((a) => ACT_WORDS[a as Act]?.test(bare))) return true;
	const his = content(bare), hits = [...content(r.means)].filter((x) => his.has(x));
	return hits.length >= (r.effect === "stop" || hits.some((x) => x.length > 1) ? 1 : 2);
}
/** A line of his that says the ban ends: some clause is about the rule, and none that is keeps it. */
function ends(r: Rule, line: string): boolean {
	// His own words for the ban, or its line, name it: what the rest of the clause says of them counts.
	const names = [r.means, r.quote].map((t) => t.replace(/[。.!！]+$/u, "")).filter((t) => content(t).size), parts = (text: string) => text.split(/[，,。；;！!？?\n]+/u);
	let named = false;
	const said = names.reduce((l, t) => l.replaceAll(t, () => ((named = true), "\u0002")), line);
	const clauses = parts(said).map((c) => c.replace(UNSTOP, " ")).filter((c) => c.includes("\u0002") || about(r, c));
	if (named && !clauses.some((c) => ENDS.test(c))) return false; // the ban said again
	return clauses.length > 0 && !clauses.some((c) => KEEPS.test(c) || (BANS.test(c) && !ENDS.test(c)));
}
/** Whether a question names this rule: by its id, his words, or its line. */
const named = (r: Rule, question: string, ids = idsIn(question)) => ids.has(r.id) || question.includes(r.means) || (content(r.quote).size > 0 && question.includes(r.quote.replace(/[。.!！]+$/u, "")));

/** Whether his words, or the question they answer, speak of this rule at all: enough for a change he states with `replaces`. */
export const concerns = (r: Rule, line: string, question = ""): boolean => { const ids = idsIn(line); return ids.size ? ids.has(r.id) : shares(line, `${r.means}${r.quote}`) || named(r, question); };
/** Whether `line`, his answer to `question` if there was one, ends `r`; the others are the rules in force beside it. `fits`: other rules it would end as well, so he has to say which. */
export function liftOf(r: Rule, others: readonly Rule[], line: string, question?: string): { ok: boolean; fits?: Rule[] } {
	const ids = idsIn(line);
	if (ids.has(r.id)) return { ok: !line.split(/[，,。；;！!\n]+/u).some((c) => idsIn(c).has(r.id) && (GOES_ON.test(c) || (KEEPS.test(c) && ENDS.test(c)))) };
	if (ids.size) return { ok: false };
	if (question && (YES.test(line) || (ENDS.test(line) && !KEEPS.test(line)))) {
		const asked = idsIn(question), alone = [...asked].every((id) => id === r.id) && !others.some((o) => o.means !== r.means && named(o, question, asked));
		if (named(r, question, asked)) {
			const twins = asked.has(r.id) ? [] : others.filter((o) => o.means === r.means);
			if (twins.length) return { ok: false, fits: twins };
			return { ok: alone && (ENDS.test(line) || (ENDS.test(question) && !GOES_ON.test(question))) };
		}
		if (asked.size) return { ok: false };
	}
	if (!ends(r, line)) return { ok: false };
	const fits = others.filter((o) => (r.effect !== "stop" || o.effect === "stop") && ends(o, line));
	return fits.length ? { ok: false, fits } : { ok: true };
}
