import type { Why, Words } from "../contracts/ship.ts";
import { WHY_WORDS } from "../contracts/ship.ts";
import type { Entry } from "./fold.ts";

// What the ship registry says to agents and in the terminal, in the two languages of sb. The words of the states and reasons are the contract's (src/contracts/ship.ts); here are the sentences around them.

export type Lang = "zh" | "en";
export const langOf = (locale: unknown): Lang => (typeof locale === "string" && /^zh/i.test(locale) ? "zh" : "en");
export type Say = (zh: string, en: string) => string;
export const sayIn = (lang: Lang): Say => (zh, en) => (lang === "zh" ? zh : en);
export const word = (lang: Lang, words: Words): string => words[lang === "zh" ? 0 : 1];
export const short = (sha: string): string => sha.slice(0, 7);
/** The marks that change the direction of text: with one in it a line can read as another than it is. */
export const TURNS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
/** What an agent, a commit or a command wrote, as one line of data. */
export const line = (text: string, max = 200): string => { const one = text.replace(TURNS, "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim(); return one.length > max ? `${one.slice(0, max - 1)}…` : one; };
export const whyLine = (lang: Lang, why: Why): string => `${word(lang, WHY_WORDS[why.is])}${why.text ?? why.raw ? `${lang === "zh" ? "：" : ": "}${line((why.text ?? why.raw)!)}` : ""}${why.tried?.length ? triedLine(sayIn(lang), why.tried) : ""}`;
const triedLine = (say: Say, tried: NonNullable<Why["tried"]>): string => { const all = tried.map((t) => `#${t.place}${t.line ? say(`（${line(t.line, 80)}）`, ` (${line(t.line, 80)})`) : ""}`); return say(`。試過但還沒修好：${all.join("、")}`, `. Tried since, and it is not repaired: ${all.join(", ")}`); };
export const since = (lang: Lang, ms: number): string => { const min = Math.max(0, Math.round(ms / 60_000)), h = Math.round(min / 60); return min < 60 ? (lang === "zh" ? `${min} 分鐘` : `${min} min`) : h < 48 ? (lang === "zh" ? `${h} 小時` : `${h} h`) : lang === "zh" ? `${Math.round(h / 24)} 天` : `${Math.round(h / 24)} days`; };

/** What the owner of an entry that came back does next. */
export function repairOf(lang: Lang, e: Entry, base: string): string {
	const say = sayIn(lang);
	switch (e.why?.is) {
		case "behind": return say(`把 ${base} 合進 ${e.branch}，再呼叫 ship。`, `Merge ${base} into it, then call ship again.`);
		case "conflict": return say(`把 ${base} 合進 ${e.branch}、解掉衝突，再呼叫 ship。`, `Merge ${base} into it, resolve the conflict, then call ship again.`);
		default: return say(`在 ${e.branch} 上修好，再呼叫 ship。`, `Repair it on ${e.branch}, then call ship again.`);
	}
}
/** What becomes of the todo of an entry that got off, for the session that has it. */
export function todoOpens(lang: Lang, e: Entry, session: string): string {
	const say = sayIn(lang), todo = e.owner.todo;
	return !todo?.uid ? "" : session === e.owner.session ? say(`Todo #${todo.id} 會重新打開。`, `Todo #${todo.id} opens again.`) : say("它的 todo 會重新打開。", "Its todo opens again.");
}
/** How a stopped lane goes on. `known`: settings that were good are in force. */
export function wayOn(lang: Lang, why: Why, base: string, known: boolean): string {
	const say = sayIn(lang), go = say('修好後用 ship {"do":"go","on":"lane"} 繼續。', 'Then start it again with ship {"do":"go","on":"lane"}.');
	switch (why.is) {
		case "refused": return say(`在 .straw-boss/ship.json 設定 merge（能把 $SHIP_BRANCH 合進 ${base} 的指令），再用 ship go。`, `Set merge in .straw-boss/ship.json (a command that merges $SHIP_BRANCH into ${base}), then go.`);
		case "base-red": return say(`在分支上修好 ${base} 的測試，用 ship 的 urgent 登記。修好的版本合併後，或 ${base} 有新的版本而且通過後，這裡會自己繼續。如果不是 ${base} 的錯，用 ship {"do":"go","on":"lane"} 再試。`, `Repair ${base}'s tests on a branch and ship it with urgent. The lane goes on by itself once that is merged, or ${base} has moved and passes. If the fault was not ${base}'s, start it again with ship {"do":"go","on":"lane"}.`);
		case "another-tree": return say(`在原本的分支上修好 ${base} 上的問題，再用 ship 登記；在別的分支上修的，要加 urgent。修好的版本合併後，這裡會自己繼續；在那之前只有原本分支上的修正和 urgent 的能試。如果不用修，用 ship {"do":"go","on":"lane"} 讓 ${base} 再審一次。`, `Repair it on the branch it came from and ship that; a repair on another branch needs urgent. The lane goes on by itself once it is merged; until then only such a repair and an urgent one may try. If nothing has to be repaired, ship {"do":"go","on":"lane"} has ${base} read once more.`);
		case "not-now": case "offline": case "dirty": return say("sb 每 15 分鐘會自己再試一次。", "sb tries again by itself every 15 minutes.");
		case "settings": return known ? say(`修好 ${base} 上的 .straw-boss/ship.json。在那之前沿用上一次有效的設定。`, `Repair .straw-boss/ship.json on ${base}. Until then the last valid settings stay in force.`)
			: say(`修好 ${base} 上的 .straw-boss/ship.json。在那之前什麼都不會合併，修好後會自己繼續。`, `Repair .straw-boss/ship.json on ${base}. Until then nothing is joined; it goes on by itself afterwards.`);
		case "unknown-event": return say("更新這台電腦的 sb。看得懂之後會自己繼續。", "Update sb on this computer. It goes on by itself once sb can read the record.");
		case "conflict": return say('請其中一件的負責人改好再交，或先撤回一件，再用 ship {"do":"go","on":"lane"} 繼續。', 'Have the owner of one of them change it and ship it again, or withdraw one. Then start it again with ship {"do":"go","on":"lane"}.');
		default: return go;
	}
}
