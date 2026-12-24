import type { AskRecord } from "./askstore.ts";
import type { NeedCard, Touch } from "./needcard.ts";

// The night rule (docs/specs/2026-12-25-auto-alert.md, The night rule), in the boss's words of 2026-12-25: 「能復原的照建議做，早上列給你」. While auto mode is on, a main's question goes as its asker recommends when it can be undone
// and touches none of his five exceptions; any other waits for him. The server applies it to the card alone and argues with nobody (autoround.ts `ask`). What an agent claims cannot be checked here, so the words of the question and
// of its options are read too: a word of an exception makes the card wait whatever `touches` says. When it is unsure, it waits.

/** The words that point at an exception, in both languages; each is read in text whose case, width and spacing are folded (`fold`). The list is narrow on purpose: a wider one stopped 3 of 10 questions he allows. */
export const EXCEPTION_WORDS: { touch: Touch; word: string; re?: RegExp }[] = [
	{ touch: "production", word: "正式區" }, { touch: "production", word: "正式站" }, { touch: "production", word: "正式環境" }, { touch: "production", word: "production", re: /(?<!re)production/ },
	{ touch: "delete", word: "刪除" }, { touch: "delete", word: "刪掉" }, { touch: "delete", word: "清空" }, { touch: "delete", word: "delete" }, { touch: "delete", word: "drop table", re: /drop[\s_-]*table/ },
	{ touch: "delete", word: "force push", re: /force[\s_-]*push|push\b[^\n]*(?:--force|\s-f\b)/ },
	{ touch: "access", word: "權限" }, { touch: "access", word: "公開" },
	{ touch: "money", word: "付費" }, { touch: "money", word: "花錢" }, { touch: "money", word: "購買" },
	{ touch: "outside", word: "寄出" }, { touch: "outside", word: "寄信" }, { touch: "outside", word: "對外" }, { touch: "outside", word: "npm publish", re: /npm\s+publish/ },
];
/** Words of a deployment: production, unless the place each one names is a test environment (he listed only 正式區). */
export const DEPLOY_WORDS = ["上線", "部署", "佈版", "deploy"];
export const TEST_PLACES = ["測試環境", "測試區", "測試站", "testing environment", "test environment", "test server", "test site", "test env", "staging"];

const PLACE = `(?:${TEST_PLACES.join("|")})`;
/** 「部署修正版到測試區」, `deploy the fix to staging`: what stands between holds no condition, order or denial, and no second place follows. */
const TO_TEST = new RegExp(`^(?![^，。；！？,;!?\\n]*?(?:前|後|再|才|就|若|如果|通過|除|非|不|before|after|once|when|\\bif\\b|then|\\bnot\\b|except|until|unless)[^，。；！？,;!?\\n]*?${PLACE})[^，。；、！？,;!?\\n]{0,24}?(?:到|至|在|上|往|\\bto|\\bon|\\bin|\\binto|^)\\s*(?:(?:the|our)\\s+)?${PLACE}(?!\\s*,?\\s*(?:和|與|及|跟|以及|或|還有|、|/|&|\\+|and\\b|or\\b|then\\b|再|然後|接著|後))`);
/** 「測試區重新部署」, `staging deploy`: the place right before the word, and no other place after it. */
const TEST_BEFORE = new RegExp(`(?<!非|不是|除|除了|除外|non-|not |no )${PLACE}(?:的|上|裡|做|重新|\\s|re)*$`), PLACE_AFTER = /^[a-z]*\s*(?:到|至|往|去|給|和|與|及|跟|或|再|後|然後|to\b|on\b|into\b|and\b|or\b|then\b)/;

/** The text as the words are looked for in it: one case and width, no invisible characters, and no space inside Chinese. */
export const fold = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/\p{Cf}/gu, "").replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, "");
/** The first word of the text that points at an exception. */
export function exceptionIn(raw: string): { touch: Touch; word: string } | undefined {
	const text = fold(raw), hit = EXCEPTION_WORDS.find((w) => (w.re ? w.re.test(text) : text.includes(w.word)));
	if (hit) return { touch: hit.touch, word: hit.word };
	for (const word of DEPLOY_WORDS) for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1)) {
		const before = text.slice(0, i), after = text.slice(i + word.length);
		if (!TO_TEST.test(after) && !(TEST_BEFORE.test(before) && !PLACE_AFTER.test(after))) return { touch: "production", word };
	}
	return undefined;
}
/** A question as two cards are compared by it, whatever its case, spacing and punctuation. */
export const sameQuestion = (a: string, b: string): boolean => ((plain) => plain(a) === plain(b))((q: string) => fold(q).replace(/[\s\p{P}\p{S}]+/gu, ""));

/** An `undo` that names no way back. */
const NO_UNDO = /^[\s\p{P}]*(?:無|沒有|none|no|n\/a|unknown|不知道|不確定)?[\s\p{P}]*$|(?:不能|無法|不可|沒辦法|沒法)(?:復原|還原|回復|退回|撤回|挽回)|不可逆|irreversible|(?:cannot|can't|can ?not) be (?:undone|reverted)/u;
/** What the rule says of a card: it goes, or it waits and why. `spoken`: the question is not new (autoround.ts), so its first word stands. */
export type Ruling = { go: true } | { go: false; why: string };
export function nightRule({ question, options, need }: NeedCard, spoken = false): Ruling {
	const wait = (why: string): Ruling => ({ go: false, why });
	if (need.touches.length) return wait(`it touches ${need.touches.join(", ")}, which he keeps for himself`);
	if (need.undo === false || NO_UNDO.test(fold(need.undo))) return wait("it cannot be undone, or the card does not say how");
	for (const text of [question, ...options]) {
		const hit = exceptionIn(text);
		if (hit) return wait(`its words say 「${hit.word}」 (${hit.touch}), which he keeps for himself`);
	}
	return spoken ? wait("the same question was put before with other facts, is open, or has a word of his") : { go: true };
}

/** What the asker is told of a card the rule let go; its option and undo are the record's. */
export const goText = (r: AskRecord): string => `Go on as you recommended: 「${r.questions![0]!.options[r.ruled!.option]}」. The night rule let it go; the boss has not seen it and agreed to nothing. It covers what the card says and nothing more, and replaces no release gate, hook or trust level. He reads it in the morning under your name with how to undo it: 「${r.need!.undo === false ? "" : r.need!.undo}」.`;
export const waitText = (why: string): string => `It waits for the morning: ${why}. Nobody has agreed to it, so do not do it: go on with other work.`;
