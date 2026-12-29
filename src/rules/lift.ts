import type { Act, Exception, Rule } from "./record.ts";

type Ban = Pick<Rule, "id" | "quote" | "means" | "effect" | "acts">;

// Whether a line of the boss ends a rule (docs/specs/2026-12-29-rules.md, What counts as a lift). An agent names the rule and quotes him; this reads the words alone. A wrong lift ends his ban everywhere, and a right line
// it is not sure of costs him one press on a card. So the clause that ends the rule has to be understood whole: a word left over ("bug 的票", "這個", a project's name) means it speaks of something narrower. No imports but types.

interface Words {
	/** What the act is about, and the verbs that open it. */
	thing: RegExp; open: RegExp;
	/** The act as one phrase, and the ban on it. */
	act: RegExp; ban: RegExp;
	/** Every other word of the act a clause that ends the ban may hold. */
	rest: RegExp;
}
const WORDS: Record<Act, Words> = {
	"ticket.create": {
		thing: /票|單|tickets?|issues?/iu, open: /開|建|起票|新增|create|open/iu, act: /(?:重新|繼續)?(?:開放?|建立?|起|新增)新?(?:票|單)/u,
		ban: /(?:先|暫)?(?:不開|停開|停止開|禁止開|不准開|不能開|不要開)新?(?:票|單)?|開新?(?:票|單)的?(?:限制|禁令|規定|管制)/u, rest: /[新票單開建立起]|新增|tickets?|issues?|create|open/giu,
	},
	"work.start": {
		thing: /派工|開工|動工|上工|認領|接單|領票|接票|領單|票|單|工作|開始|dispatch|claim|start|work/iu, open: /派|開工|動工|上工|領|接|開始|dispatch|claim|start/iu, act: /派工|開工|動工|上工|認領|領票|接票|接單|開始(?:工作|派工|做事)/u,
		ban: /(?:先|暫)?(?:不派|停止派|禁止派|不准派|不能派|不要派)工|(?:派工|開工|動工|認領)的?(?:限制|禁令|規定|管制)/u, rest: /派工|開工|動工|上工|認領|[領接票單]|工作|開始|dispatch|claim|start|work/giu,
	},
};
/** Allows the act again. */
const ALLOWS = /可以|恢復|照常|照|繼續|放行|開放|隨便|就開|沒關係|正常/u;
/** Ends the ban itself, and gives the act back. */
const ENDS = /解除|取消|拿掉|撤掉?|撤銷|恢復|結束|放行|開放|解禁|到此為止|作廢|失效|\b(?:lift|end|remove)\b/iu, OPENS = /恢復|放行|開放|解禁|解除/u;
const CANCELS = /不用了|不需要了|不必了/u;
/** "No need to stop any more" ends a ban, whatever 不要 it holds. */
const UNSTOP = /(?:不要|不用|不必|不需要|別)再?(?:繼續)?(?:停開|暫停|停止|停|擋|等|禁止|限制)/gu;
/** He keeps the ban. */
const KEEPS = /先不|還不|不要|(?<![特個分類性級識區告])別(?![的人處名])|暫時不|暫不|不能|不准|不可|不行|不開|不派|不解除|不取消|不恢復|不用[再]?[開建派]|不必[再]?[開建派]|沒有?要|禁止|停止|暫停/u, GOES_ON = /繼續(?!開|建|派|接|領)|維持|保留|留著|照舊|keep|still/iu;
/** One ticket or thing, a kind of them, a time later than now, a condition: none of these ends the rule for all. */
const ONE = /[這那](?!\s*(?:條|項|就|可以|大家|你們|個?\s*(?:\u0002|規定|禁令|限制)))|剛剛|剛才|上次|上面|下面|[一兩二三四五六七八九十幾\d]+\s*[張個筆件條]|[A-Za-z]{2,}-\d+|#\d+/u;
const KIND = /急件|緊急|客戶|客訴|客服|回報|紅燈|重要|只|(?<!解)除了|限(?!制)|部分|有些|某|專案|網站|[大小]的|(?<!全部|所有|一般)的(?:新?票|單)/u;
const LATER = /以後|之後(?!要開|都|就)|等(?!了)|再說|晚點|晚一點|待會|明天|後天|今天|今晚|明早|下週|下個|[週周][一二三四五六日末]|禮拜|星期|月[底初]|過年|\d+[點:/號日]|才|到時|如果|要是|假如|萬一|除非|以前|之前|[開建派工]前|前先|再(?!開|建|派|停|等|擋)/u;
const ASKS = /[?？]|嗎|是不是|可不可以|能不能|有沒有|為什麼|為何|怎麼|誰|什麼(?!票|單|就)/u;
/** Words that say nothing of what the clause is about. */
const FILLER = /可以|恢復|正常|照常|繼續|放行|開放|隨便|沒關係|沒問題|沒事|原樣|狀態|全部|所有|一般|之後|大家|你們|我們|現在|目前|隨時|直接|重新|開始|到此為止|就好|好了|規定|限制|禁令|管制|從|把|那個|這個|那條|這條|這項|那項|什麼|一樣|ok(?:ay)?|r\d+|[了吧啦囉喔啊呢嘛的都也又再要想那則是會有事你我照就起先給好行對\s「」『』"'()（）~、:：]/giu;
const YES = /^(?:可以|好的?|要|是的?|對|嗯|行|沒問題|同意|確認|就這麼做|就這樣做?|照做|照建議|了|吧|啊|喔|ok(?:ay)?|yes|sure|go ahead|please|[\s，,。.!！、~]+)+$/iu;
/** The rule by its own words, once a clause's text is replaced. */
const NAME = "\u0002";

const idsIn = (text: string) => new Set([...text.matchAll(/(?<![A-Za-z0-9])R\d+(?![0-9A-Za-z])/giu)].map(([id]) => id.toUpperCase()));
/** Clauses with the mark that ends each, so that a question stays one. */
const clausesOf = (text: string) => text.match(/[^，,。；;！!？?\n]+[，,。；;！!？?\n]?/gu)?.map((c) => c.replace(/[，,。；;！!\n]$/u, "")).filter((c) => c.trim()) ?? [];
const PLAIN = new Set("先不要別停暫時都的了是在有和與或就還再這那個條把被給到為一新開做用可以能會全部所有只好對嗎呢吧啊喔嗯請你我他們麼什怎什也很太更最多少上下中大小前後裡外來去過著得地說看等直收完成對於如果因為所以但而且及其它她");
/** The characters and words of a text that carry meaning. */
function content(text: string): Set<string> {
	const out = new Set<string>();
	for (const [c] of text.matchAll(/\p{Script=Han}/gu)) if (!PLAIN.has(c)) out.add(c);
	for (const [word] of text.toLowerCase().matchAll(/[a-z][a-z0-9_-]{2,}/g)) if (!/^(?:the|and|for|you|not|new|yes|okay|can|now|all|any|this|that|with)$/.test(word)) out.add(word);
	return out;
}
export const shares = (a: string, b: string): boolean => { const y = content(b); return [...content(a)].some((x) => y.has(x)); };

/** The rule's line and his words for it, the longer first; a bare yes of his names nothing. */
const namesOf = (r: Ban) => [r.means, r.quote].map((t) => t.replace(/[。.!！]+$/u, "").trim()).filter((t) => content(t).size).sort((a, b) => b.length - a.length);
const naming = (r: Ban, text: string) => namesOf(r).reduce((t, name) => t.replaceAll(name, NAME), text);
const actsOf = (r: Ban) => (r.effect === "stop" ? (r.acts ?? []).flatMap((a) => WORDS[a as Act] ?? []) : []);
const narrow = (c: string) => ONE.test(c) || KIND.test(c) || LATER.test(c);
/** Whether nothing of a clause is left once its known words are out. */
const known = (c: string) => c.replaceAll(NAME, "").replace(new RegExp(ENDS, "giu"), "").replace(CANCELS, "").replace(FILLER, "");
const whole = (c: string, w?: Words) => !known(w ? known(c.replace(w.ban, "")).replace(w.rest, "") : c).replace(/[，,。.；;！!\s]/gu, "");

/** Whether one clause ends the rule, for all and from now. */
function endsIn(r: Ban, clause: string): boolean {
	const unstopped = clause.replace(UNSTOP, " "), free = unstopped !== clause;
	if (clause.includes(NAME)) return ENDS.test(clause) && whole(clause);
	return actsOf(r).some((w) => {
		if (w.ban.test(clause)) return (ENDS.test(clause.replace(w.ban, "")) || free) && whole(unstopped, w);
		if (free) return w.act.test(clause) || /停開/u.test(clause) && w.open.test("開") ? whole(unstopped, w) : false;
		if (!w.thing.test(clause) || !whole(clause, w)) return false;
		if (w === WORDS["work.start"] && WORDS["ticket.create"].act.test(clause)) return false;
		return (ALLOWS.test(clause) && (w.open.test(clause.replace(/開放/gu, "")) || /沒關係/u.test(clause))) || (w.act.test(clause) && OPENS.test(clause)) || (/恢復|放行|解禁/u.test(clause) && w.thing.test(clause));
	});
}
/** What of a clause can keep the ban: not the ban it ends, nor a "no need to stop". */
const left = (r: Ban, c: string) => actsOf(r).reduce((t, w) => (ENDS.test(t.replace(w.ban, "")) ? t.replace(w.ban, NAME) : t), c.replace(UNSTOP, " "));
/** A line of his that ends the rule: one clause does, and none narrows it, keeps it or asks. */
function ends(r: Ban, line: string): boolean {
	const clauses = clausesOf(naming(r, line));
	return clauses.some((c) => endsIn(r, c)) && !clauses.some((c) => { const t = left(r, c); return narrow(t) || KEEPS.test(t) || ASKS.test(c) || (c.includes(NAME) && !ENDS.test(c)); });
}
/** Whether a question names this rule: by its id, his words, or its line. */
const named = (r: Ban, question: string, ids = idsIn(question)) => ids.has(r.id) || namesOf(r).some((name) => question.includes(name));
/** Whether the question asks for the end of the rule, now and for all. */
function asksEnd(r: Ban, question: string): boolean {
	const asked = clausesOf(naming(r, question)).filter((c) => ENDS.test(c) || GOES_ON.test(c));
	return asked.some((c) => ENDS.test(c)) && !asked.some((c) => GOES_ON.test(c) || narrow(c.replaceAll(NAME, "")) || /不解除|不取消/u.test(c));
}

/** Whether his words, or the question they answer, speak of this rule at all: enough for a change he states with `replaces`. */
export const concerns = (r: Rule, line: string, question = ""): boolean => { const ids = idsIn(line); return ids.size ? ids.has(r.id) : shares(line, `${r.means}${r.quote}`) || named(r, question); };
/** What he let through when a line opens the act for one kind, thing or project alone: the exception of the rule that covers it, by its number, or 0 when he gave none. */
export function partOf(r: Rule, line: string): { exception: number; e?: Exception } | undefined {
	const part = clausesOf(line).find((c) => actsOf(r).some((w) => w.thing.test(c) && w.open.test(c)) && ALLOWS.test(c) && !KEEPS.test(c) && !ASKS.test(c) && !LATER.test(c));
	if (!part) return undefined;
	const at = (r.except ?? []).findIndex((e) => shares(e.text, part));
	return { exception: at + 1, ...(at >= 0 ? { e: r.except![at]! } : {}) };
}
/** Whether `line`, his answer to `question` if there was one, ends `r`; the others are the rules in force beside it. `fits`: other rules it would end as well, so he has to say which. */
export function liftOf(r: Ban, others: readonly Rule[], line: string, question?: string): { ok: boolean; fits?: Rule[] } {
	const ids = idsIn(line);
	if (ids.has(r.id)) return { ok: clausesOf(line).some((c) => idsIn(c).has(r.id) && (ENDS.test(c) || CANCELS.test(c)) && !KEEPS.test(c) && !GOES_ON.test(c) && !narrow(c) && !ASKS.test(c)) };
	if (ids.size) return { ok: false };
	if (question && !ASKS.test(line) && !GOES_ON.test(line) && !KEEPS.test(line.replace(UNSTOP, " ")) && (YES.test(line) || (ENDS.test(line) && !narrow(line)))) {
		const asked = idsIn(question);
		if (named(r, question, asked)) {
			const twins = asked.has(r.id) ? [] : others.filter((o) => o.means === r.means);
			if (twins.length) return { ok: false, fits: twins };
			const alone = [...asked].every((id) => id === r.id) && !others.some((o) => o.means !== r.means && named(o, question, asked));
			return { ok: alone && (ENDS.test(line) || asksEnd(r, question)) };
		}
		if (asked.size) return { ok: false };
	}
	if (!ends(r, line)) return { ok: false };
	const fits = others.filter((o) => ends(o, line));
	return fits.length ? { ok: false, fits } : { ok: true };
}
