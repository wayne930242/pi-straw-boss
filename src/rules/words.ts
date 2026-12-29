import type { Locale } from "../locale.ts";
import { type Rule, stamp } from "./record.ts";

// What the boss reads of his rules in the pane, in English and Traditional Chinese (a pi session has no Paraglide: as memorycmd.ts).

const ex = (r: Rule, sep: string) => (r.except ?? []).map((e) => e.text).join(sep);
const WORDS = {
	en: {
		usage: "Usage: /boss rule [list | lift R1 | undo R1]. lift ends a rule everywhere; undo takes back one you never stated.",
		noUi: "/boss rule changes a rule only in a pi session with a screen: this one has none, so only the list is allowed.",
		none: "No rule or preference is in force.",
		head: (n: number) => `${n} in force. /boss rule lift R1 ends one everywhere; /boss rule undo R1 takes back one you never stated.`,
		made: (r: Rule) => `${r.kind === "preference" ? "Preference" : "Rule"} ${r.id} noted: ${r.means}.${ex(r, ", ") ? ` Exceptions: ${ex(r, ", ")}.` : ""} ${r.end.at !== undefined ? `Until ${stamp(r.end.at)}.` : r.kind === "preference" ? "" : "Until you lift it."} /boss rule undo ${r.id} takes it back.`.replace(/ {2,}/g, " "),
		replaced: (r: Rule) => ` It replaces ${r.replaces}.`,
		lifted: (r: Rule) => `Rule ${r.id} is lifted everywhere: ${r.means}.`,
		undone: (r: Rule) => `${r.id} is taken back: it counts as never stated.`,
		already: (r: Rule) => `${r.id} had already ended${r.ended ? ` at ${stamp(r.ended.at)}, by ${r.ended.by ?? "you"}` : r.end.at !== undefined ? ` at ${stamp(r.end.at)}` : ""}.`,
		used: (r: Rule) => ((u) => `${r.id} (${r.means}): one exception used, ${r.except?.[u.exception - 1]?.text ?? u.exception}: ${u.for}. Why: ${u.why}`)(r.uses!.at(-1)!),
		row: (r: Rule) => `${r.id}  ${r.means}${r.effect === "stop" ? "" : r.kind === "preference" ? " (preference)" : " (reminder only)"}\n    You said 「${r.quote}」${r.about ? ` to 「${r.about}」` : ""}, ${stamp(r.said.at)}, noted by ${r.by.name}. ${ex(r, ", ") ? `Exceptions: ${ex(r, ", ")}. ` : ""}${r.end.at !== undefined ? `Until ${stamp(r.end.at)}.` : r.kind === "preference" ? "" : "Until you lift it."}${r.uses?.length ? ` Exceptions used: ${r.uses.length}.` : ""}`,
	},
	"zh-TW": {
		usage: "用法：/boss rule [list | lift R1 | undo R1]。lift 讓規定在所有分頁失效；undo 取消你沒說過的規定。",
		noUi: "/boss rule 只能在有畫面的 pi session 裡更改規定；這裡沒有畫面，只能看清單。",
		none: "目前沒有生效中的規定或偏好。",
		head: (n: number) => `生效中 ${n} 條。/boss rule lift R1 讓它在所有分頁失效；/boss rule undo R1 取消你沒說過的那條。`,
		made: (r: Rule) => `已記下${r.kind === "preference" ? "偏好" : "規定"} ${r.id}：${r.means}。${ex(r, "、") ? `例外：${ex(r, "、")}。` : ""}${r.end.at !== undefined ? `到 ${stamp(r.end.at)} 為止。` : r.kind === "preference" ? "" : "直到你解除。"}打 /boss rule undo ${r.id} 可取消。`,
		replaced: (r: Rule) => `它取代了 ${r.replaces}。`,
		lifted: (r: Rule) => `規定 ${r.id} 已在所有分頁解除：${r.means}。`,
		undone: (r: Rule) => `已取消 ${r.id}，當作你沒說過。`,
		already: (r: Rule) => `${r.id} 先前已經結束${r.ended ? `（${stamp(r.ended.at)}，${r.ended.by ?? "你"}）` : r.end.at !== undefined ? `（${stamp(r.end.at)} 到期）` : ""}。`,
		used: (r: Rule) => ((u) => `${r.id}（${r.means}）用了一次例外「${r.except?.[u.exception - 1]?.text ?? u.exception}」：${u.for}。理由：${u.why}`)(r.uses!.at(-1)!),
		row: (r: Rule) => `${r.id}  ${r.means}${r.effect === "stop" ? "" : r.kind === "preference" ? "（偏好）" : "（只提醒，不會擋）"}\n    ${stamp(r.said.at)} ${r.about ? `問你「${r.about}」，` : ""}你說「${r.quote}」，由 ${r.by.name} 記下。${ex(r, "、") ? `例外：${ex(r, "、")}。` : ""}${r.end.at !== undefined ? `到 ${stamp(r.end.at)} 為止。` : r.kind === "preference" ? "" : "直到你解除。"}${r.uses?.length ? `已用例外 ${r.uses.length} 次。` : ""}`,
	},
};
export const ruleWords = (lang: Locale) => WORDS[lang];
