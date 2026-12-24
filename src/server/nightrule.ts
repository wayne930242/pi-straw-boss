import type { AskRecord } from "./askstore.ts";
import type { NeedCard, Touch } from "./needcard.ts";
import { DEPLOY, fold, POINTERS, TEST_PLACE } from "./nightwords.ts";

// The night rule (docs/specs/2026-12-25-auto-alert.md, The night rule), in the boss's words of 2026-12-25: 「能復原的照建議做，早上列給你」. While auto mode is on, a main's question goes as its asker recommends when it can be undone,
// changes nothing `elsewhere` (needcard.ts `PLACES`) and touches none of his five exceptions; any other waits for him. The server applies it to the card alone and argues with nobody (autoround.ts `ask`). What an agent claims
// cannot be checked here, so the words of the card are read too (nightwords.ts): one that points at an exception makes the card wait whatever `touches` says. When it is unsure, it waits.

const END = "(?:嗎|吧|呢)?[\\s\\p{P}]*$";
/** 「部署修正版到測試區」, `deploy the fix to staging`: the test place ends the text, */
const TO_TEST = new RegExp(`(?:[到至在上往]|(?<![a-z])(?:to|on|onto|in|into)\\s(?:(?:the|our)\\s)?|^)\\s*${TEST_PLACE}${END}`, "u");
/** and what stands between names no other place, order, condition or exception. */
const MORE = /[，。；、！？,;:!?()"\n]|(?:前|後)(?!台|端)|再|才|就|若|如果|通過|除|非|不|到|至|往|給|(?<!現)在|上(?![週次個一])|也|並|連|還|一起|同時|外|(?<![a-z])(?:to|on|onto|in|into|at|from|before|after|once|when|if|then|not|never|no|except|until|unless|but|besides|also|plus|than|else|everywhere|anywhere)(?![a-z])/u;
/** 「測試區重新部署」, `run a staging deploy`: the test place opens the text and the deployment closes it. */
const TEST_BEFORE = new RegExp(`^(?:[要先請在對於把]|可以|今晚|現在|直接|(?:the|our|a|run|do|redo|start|trigger)\\s)*${TEST_PLACE}(?:的|上|裡|做|重新|\\s)*$`, "u"), CLOSES = new RegExp(`^(?:一次|一下|一遍|\\sagain|\\snow)?${END}`, "u");
/** Whether a deployment goes to a test environment and nowhere else: he keeps only 正式區, but any other wording is not sure. */
function onlyToTest(before: string, after: string): boolean {
	const place = TO_TEST.exec(after);
	return place ? !MORE.test(after.slice(0, place.index)) : TEST_BEFORE.test(before) && CLOSES.test(after);
}

/** The first word of the text that points at an exception. `own`: the card changes nothing but its asker's own work (nightwords.ts `Pointer`). */
export function exceptionIn(raw: string, own = false): { touch: Touch; word: string } | undefined {
	const text = fold(raw);
	for (const p of POINTERS) {
		const { touch, of } = p, re = own && p.own ? p.own : p.re, hit = !of || of.test(text) ? re.exec(text) : null;
		if (hit) return { touch, word: hit[0].trim().slice(0, 40) };
	}
	for (const m of text.matchAll(DEPLOY)) if (!onlyToTest(text.slice(0, m.index), text.slice(m.index + m[0].length))) return { touch: "production", word: m[0] };
	return undefined;
}

const plain = (text: string) => fold(text).replace(/[\s\p{P}\p{S}]+/gu, "");
/** A question as two cards are compared by it, whatever its case, spacing and punctuation. */
export const sameQuestion = (a: string, b: string): boolean => plain(a) === plain(b);

const SMALL = new Set("a an and are as be by do for go i in is it its of on or our should so that the then this to us we with you".split(" "));
/** The words of a text: each two characters of Chinese that stand together, and each English word that says something. */
const wordsOf = (...texts: string[]): Set<string> => new Set(texts.flatMap((t) => fold(t).match(/\p{Script=Han}+|[a-z0-9]+/gu) ?? []).flatMap((run) => {
	if (/^[a-z0-9]/.test(run)) return SMALL.has(run) ? [] : [run];
	const said = Array.from(run.replace(/[嗎吧呢啊的了]/gu, ""));
	return said.length < 2 ? said : said.slice(1).map((c, i) => said[i]! + c);
}));
/** How much of the shorter set the other one has. */
const shared = (a: Set<string>, b: Set<string>): number => (a.size && b.size ? [...a].filter((w) => b.has(w)).length / Math.min(a.size, b.size) : 0);
/** The tickets a card names (`MP-7708`, `#968`). */
const ticketsOf = (texts: string[]): Set<string> => new Set(fold(texts.join("\n")).match(/(?<![a-z0-9])(?!(?:utf|sha|iso|gpt)-)[a-z][a-z0-9]{1,9}-\d{1,6}(?!\d)|#\d{1,6}(?!\d)/gu) ?? []);
export type Asked = Pick<NeedCard, "question" | "options"> & { need: Pick<NeedCard["need"], "why" | "because" | "without"> };
/** Whether a card is most likely an earlier one put in other words: both name one ticket, or half the words of the question or more than half of all the card's are the other's. */
export function akin(a: Asked, b: Asked): boolean {
	const all = (c: Asked) => [c.question, ...c.options, c.need.why, c.need.because, c.need.without], tickets = ticketsOf(all(b));
	return [...ticketsOf(all(a))].some((t) => tickets.has(t)) || shared(wordsOf(a.question), wordsOf(b.question)) >= 0.5 || shared(wordsOf(...all(a)), wordsOf(...all(b))) > 0.5;
}

/** What an `undo` has to name: a word that undoes. A past form tells what was done ("the rows are deleted") and is none. */
const ACT_ZH = "還原|復原|回復|恢復|改回|換回|切回|退回|放回|搬回|加回|補回|套回|撤|刪|移除|拿掉|關掉|收回|回到";
const ACT_EN = "revert(?:s|ing)?|restor(?:e|es|ing)|reset(?:s|ting)?|undo(?:es|ing)?|re-?add(?:s|ing)?|remov(?:e|es|ing)|delet(?:e|es|ing)|drop(?:s|ping)?|disabl(?:e|es|ing)|rollback|roll(?:s|ing)?[ -]back|(?:put(?:s|ting)?|switch(?:es|ing)?|chang(?:e|es|ing)|set(?:s|ting)?|mov(?:e|es|ing)|turn(?:s|ing)?|go(?:es|ing)?|bring(?:s|ing)?|swap(?:s|ping)?)\\b[^.,;!?]{0,40}?\\b(?:back(?![ -]?(?:end|up))|off|to (?:[a-z]+ )?(?:old|previous))";
const ACT = new RegExp(`${ACT_ZH}|(?<![a-z])(?:${ACT_EN})(?![a-z])`, "u");
/** A way back that hangs on something is none tonight. */
const MAYBE = /的話|如果|假如|要是|萬一|除非|若|應該|大概|可能|才[能可]|(?<![a-z])(?:if|unless|maybe|perhaps|probably|might|should|hopefully|provided|assuming|in case)(?![a-z])/u;
/** An `undo` that names no way back: it says there is none, that nobody knows, that none is needed, or only that there is one. */
const NO_UNDO = new RegExp([
	"^(?:無|沒有|none|no|n/?a|unknown|yes|sure|ok(?:ay)?|maybe|later|todo|easy|trivial|(?:it )?(?:can|could) be (?:easily )?(?:undone|reverted)|(?:easily |fully )?(?:reversible|undoable|revertible)|(?:easy|simple) to (?:undo|revert)|(?:可以?|能夠?|都可以?|隨時可以?|應該可以?|當然可以?)(?:再)?(?:復原|還原|回復|改回來?|退回|撤回)?的?|之後再說|到時再說|再看看)$",
	"(?:不能|無法|不可以?|沒有?辦法|沒法|無從|難以|很難|不易|不太能|不好)[^，。；！？,;!?]{0,6}(?:復原|還原|回復|恢復|退回|撤回|撤銷|挽回|收回|改回|救回|找回|取消|補救|重來)|[改救回收拿找退撤]不[回了]|回不[了來去到得]|不能改|不可逆|沒了|不知道|不確定|不清楚|待補|待定|再說|永久",
	"irreversibl|irrevocabl|irrecoverabl|unrecoverabl|permanent|impossible|\\btbd\\b|\\bno (?:way|undo|idea)\\b|\\b(?:un|not )(?:sure|clear|known)\\b|\\bdon'?t know\\b|\\bone[ -]way\\b",
	"(?:\\bnot|n't|\\bnon)[ -]?(?:[a-z]+ ){0,2}(?:possible|reversible|revertible|recoverable|undoable)|(?:\\bcannot|\\bnot|\\bnever|n't|\\bunable to|\\bhard to|\\bdifficult to|\\bcant) (?:[a-z]+ ){0,3}(?:undo|undone|revert|reverted|reverse|reversed|restored?|recover|recovered|roll(?:ed)? back|taken? back|go back)\\b",
	`(?:不能|無法|不可以?|無需|無須|毋須|不需要?|不用|不必|沒有?(?:東西|什麼|可))[^，。；！？,;!?]{0,6}(?:${ACT_ZH})|(?:${ACT_ZH})不[了來得到掉回]`,
	`\\bgone\\b|(?:\\b(?:nothing|cannot|not|never|no need|unable|cant)|n't) (?:[a-z]+ ){0,3}(?:${ACT_EN})(?![a-z])`,
].join("|"), "u");
/** Whether an `undo` names an act and no condition: one or two characters name none. */
const undoes = (undo: string): boolean => { const text = fold(undo).replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, ""); return Array.from(plain(undo)).length > 2 && ACT.test(text) && !MAYBE.test(text) && !NO_UNDO.test(text); };

/** What the rule says of a card: it goes, or it waits and why. `spoken`: why the question is no new one (autoround.ts), so its first word stands. */
export type Ruling = { go: true } | { go: false; why: string };
export function nightRule({ question, options, need }: NeedCard, spoken?: string): Ruling {
	const wait = (why: string): Ruling => ({ go: false, why });
	if (need.touches.length) return wait(`it touches ${need.touches.join(", ")}, which he keeps for himself`);
	if (need.where.includes("elsewhere")) return wait("it changes something elsewhere: not only in your own work, a test environment or a ticket of your team");
	if (need.undo === false || !undoes(need.undo)) return wait("it cannot be undone, or the card does not say how");
	const own = need.where.every((p) => p === "own");
	for (const text of [question, ...options, need.why, need.because]) {
		const hit = exceptionIn(text, own);
		if (hit) return wait(`its words say 「${hit.word}」 (${hit.touch}), which he keeps for himself`);
	}
	return spoken ? wait(spoken) : { go: true };
}

/** What the asker is told of a card the rule let go; its option and undo are the record's. */
export const goText = (r: AskRecord): string => `Go on as you recommended: 「${r.questions![0]!.options[r.ruled!.option]}」. The night rule let it go; the boss has not seen it and agreed to nothing. It covers what the card says and nothing more, and replaces no release gate, hook or trust level. He reads it in the morning under your name with how to undo it: 「${r.need!.undo === false ? "" : r.need!.undo}」.`;
export const waitText = (why: string): string => `It waits for the morning: ${why}. Nobody has agreed to it, so do not do it: go on with other work.`;
