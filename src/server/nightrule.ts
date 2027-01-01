import type { AskRecord } from "./askstore.ts";
import type { NeedCard, Touch } from "./needcard.ts";
import { DEPLOY, fold, POINTERS, TEST_PLACE } from "./nightwords.ts";
import { ACTS_TEXT, undoes } from "./undoform.ts";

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

/** What the rule says of a card: it goes, or it waits and why; `undo`: for the form of its undo alone. `spoken`: why the question is no new one (autoround.ts), so its first word stands. */
export type Ruling = { go: true } | { go: false; why: string; undo?: true };
/** Why such a card waits, and that its asker may post it again: only the undo may differ then (autoround.ts `putBefore`). */
export const UNDO_WAITS = `only its \`undo\` keeps it. That field has to begin with an act and name what it acts on, with no condition, doubt or denial. The acts: ${ACTS_TEXT}. When you can undo it so, post the same card again with that act in \`undo\` and nothing else changed: it is judged anew. When there is no way back, leave it`;
export function nightRule({ question, options, need }: NeedCard, spoken?: string): Ruling {
	const wait = (why: string): Ruling => ({ go: false, why });
	if (need.touches.length) return wait(`it touches ${need.touches.join(", ")}, which he keeps for himself`);
	if (need.where.includes("elsewhere")) return wait("it changes something elsewhere: not only in your own work, a test environment or a ticket only your team reads");
	if (need.undo === false) return wait("it cannot be undone");
	const own = need.where.every((p) => p === "own");
	for (const text of [question, ...options, need.why, need.because]) {
		const hit = exceptionIn(text, own);
		if (hit) return wait(`its words say 「${hit.word}」 (${hit.touch}), which he keeps for himself`);
	}
	if (spoken) return wait(spoken);
	return undoes(need.undo) ? { go: true } : { go: false, why: UNDO_WAITS, undo: true };
}

/** What the asker is told of a card the rule let go; its option and undo are the record's. */
export const goText = (r: AskRecord): string => `Go on as you recommended: 「${r.questions![0]!.options[r.ruled!.option]}」. The night rule let it go; the boss has not seen it and agreed to nothing. It covers what the card says and nothing more, and replaces no release gate, hook or trust level. He reads it in the morning under your name with how to undo it: 「${r.need!.undo === false ? "" : r.need!.undo}」.`;
export const waitText = (why: string): string => `It waits for the morning: ${why}. Nobody has agreed to it, so do not do it: set its todo's waitsOn to the boss, and go on with other work.`;
