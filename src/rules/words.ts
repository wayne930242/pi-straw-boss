import type { Locale } from "../locale.ts";
import { basename } from "node:path";
import { type Rule, stamp } from "./record.ts";

// What the boss reads of his rules in the pane, in English and Traditional Chinese (a pi session has no Paraglide: as memorycmd.ts).

const ex = (r: Rule, sep: string) => (r.except ?? []).map((e) => e.text).join(sep);
/** An answer of his that says little alone: his line shows what it answered. */
const answered = (r: Rule) => (r.about && (r.said.via !== "typed" || Array.from(r.quote).length <= 12) ? r.about : undefined);
const ROLES_EN: Record<string, string> = { main: "main agents", tower: "towers", member: "chatters", train: "trains", child: "subagents" }, ROLES_ZH: Record<string, string> = { main: "主 agent", tower: "塔台", member: "聊天者", train: "火車", child: "子 agent" };
function where(r: Rule, all: string, names: [project: string, folder: string, ticket: string, main: string], roles: Record<string, string>, sep: string): string {
	const s = r.scope, part = (label: string, list: readonly string[] | undefined) => (list?.length ? [`${label} ${list.join(sep)}`.trim()] : []);
	return [...part(names[0], s.projects?.map((p) => basename(p))), ...part(names[1], s.paths), ...part(names[2], s.tickets), ...part("", s.roles?.map((x) => roles[x] ?? x)), ...part(names[3], r.mainNames ?? s.mains)].join(sep) || all;
}
const whereEn = (r: Rule) => where(r, "every session", ["project", "folder", "ticket", "only"], ROLES_EN, ", "), whereZh = (r: Rule) => where(r, "所有分頁", ["專案", "資料夾", "工單", "只限"], ROLES_ZH, "、");
/** Short enough for a press's outcome (MEM.outcome in towermemory.ts), whatever stands around it. */
const clip = (t: string) => { const c = Array.from(t.replace(/\s+/g, " ")); return c.length > 60 ? `${c.slice(0, 59).join("")}…` : c.join(""); };
const WORDS = {
	en: {
		usage: "Usage: /boss rule [list | lift R1 | undo R1]. lift ends a rule everywhere; undo takes back one you never stated, or a lift.",
		noUi: "/boss rule changes a rule only in a pi session with a screen: this one has none, so only the list is allowed.",
		none: "No rule or preference is in force.",
		head: (n: number) => `${n} in force. /boss rule lift R1 ends one everywhere; /boss rule undo R1 takes back one you never stated.`,
		made: (r: Rule) => `${r.kind === "preference" ? "Preference" : "Rule"} ${r.id} noted: ${r.means}. For: ${whereEn(r)}.${answered(r) ? ` You answered 「${r.quote}」 to 「${answered(r)}」.` : ""}${ex(r, ", ") ? ` Exceptions: ${ex(r, ", ")}.` : ""} ${r.end.at !== undefined ? `Until ${stamp(r.end.at)}.` : r.end.event ? `Until ${r.end.event}.` : r.kind === "preference" ? "" : "Until you lift it."} /boss rule undo ${r.id} takes it back.`.replace(/ {2,}/g, " "),
		replaced: (r: Rule) => ` It replaces ${r.replaces}.`,
		withdrawn: (r: Rule, back?: string) => `Preference ${r.id} withdrawn and erased.${back ? ` ${back}, which it had replaced, is in force again.` : ""}`,
		lifted: (r: Rule) => `${r.kind === "preference" ? "Preference" : "Rule"} ${r.id} is lifted everywhere: ${r.means}. /boss rule undo ${r.id} puts it back.`,
		opened: (r: Rule) => `Rule ${r.id} goes on, for ${r.acts?.includes("work.start") ? "starting work" : "new tickets"} alone: ${r.means}. /boss rule undo ${r.id} puts the rest back.`,
		card: (r: Rule, at: string, part?: string) => ({
			happened: `On ${at} you said 「${clip(r.quote)}」. An agent asks whether it still holds.`, do: `End the rule 「${r.means}」 (${r.id}, ${whereEn(r)}, since ${at})?`,
			options: [{ label: "End it for all", then: `${r.id} ends in every session. /boss rule undo ${r.id} puts it back.` }, { label: "Keep it", then: "The rule stays as it is." }, ...(part ? [{ label: `Only allow ${clip(part)}`, then: `The rule stays, and ${part} may go on.` }] : [])],
		}),
		scope: whereEn,
		restored: (r: Rule) => `Rule ${r.id} is in force again: ${r.means}.`,
		clash: (r: Rule, other: string) => `${r.id} stays lifted: ${other} already stops the same thing there. Lift ${other} first.`,
		unknown: (id: string) => `There is no rule ${id}. /boss rule lists those in force.`,
		failed: (why: string) => `Nothing was changed: ${why === "no server" ? "the sb server does not answer" : why}.`,
		odd: (ids: string[]) => `Not understood by this version of sb, so they stop nothing here: ${ids.join(", ")}.`,
		undone: (r: Rule, back?: string) => `${r.id} is taken back: it counts as never stated.${back ? ` ${back}, which it had replaced, is in force again.` : ""}`,
		already: (r: Rule) => `${r.id} had already ended${r.ended ? ` at ${stamp(r.ended.at)}, by ${r.ended.by ?? "you"}` : r.end.at !== undefined ? ` at ${stamp(r.end.at)}` : ""}.`,
		used: (r: Rule) => ((u) => `${r.id} (${r.means}): one exception used, ${r.except?.[u.exception - 1]?.text ?? u.exception}: ${u.for}. Why: ${u.why}`)(r.uses!.at(-1)!),
		row: (r: Rule) => `${r.id}  ${r.means}${r.effect === "stop" ? "" : r.kind === "preference" ? " (preference)" : " (reminder only)"}\n    You said 「${r.quote}」${r.about ? ` to 「${r.about}」` : ""}, ${stamp(r.said.at)}${r.by.name ? `, noted by ${r.by.name}` : ", added by you"}. For: ${whereEn(r)}. ${ex(r, ", ") ? `Exceptions: ${ex(r, ", ")}. ` : ""}${r.end.at !== undefined ? `Until ${stamp(r.end.at)}.` : r.end.event ? `Until ${r.end.event}.` : r.kind === "preference" ? "" : "Until you lift it."}${r.uses?.length ? ` Exceptions used: ${r.uses.length}.` : ""}`,
	},
	"zh-TW": {
		usage: "用法：/boss rule [list | lift R1 | undo R1]。lift 讓規定在所有分頁失效；undo 取消你沒說過的規定，或收回一次解除。",
		noUi: "/boss rule 只能在有畫面的 pi session 裡更改規定；這裡沒有畫面，只能看清單。",
		none: "目前沒有生效中的規定或偏好。",
		head: (n: number) => `生效中 ${n} 條。/boss rule lift R1 讓它在所有分頁失效；/boss rule undo R1 取消你沒說過的那條。`,
		made: (r: Rule) => `已記下${r.kind === "preference" ? "偏好" : "規定"} ${r.id}：${r.means}。範圍：${whereZh(r)}。${answered(r) ? `問你「${answered(r)}」，你答「${r.quote}」。` : ""}${ex(r, "、") ? `例外：${ex(r, "、")}。` : ""}${r.end.at !== undefined ? `到 ${stamp(r.end.at)} 為止。` : r.end.event ? `直到${r.end.event}。` : r.kind === "preference" ? "" : "直到你解除。"}打 /boss rule undo ${r.id} 可取消。`,
		replaced: (r: Rule) => `它取代了 ${r.replaces}。`,
		withdrawn: (r: Rule, back?: string) => `偏好 ${r.id} 已撤回並刪除。${back ? `它取代的 ${back} 恢復生效。` : ""}`,
		lifted: (r: Rule) => `${r.kind === "preference" ? "偏好" : "規定"} ${r.id} 已在所有分頁解除：${r.means}。打 /boss rule undo ${r.id} 可恢復。`,
		opened: (r: Rule) => `規定 ${r.id} 繼續生效，現在只擋${r.acts?.includes("work.start") ? "開始工作" : "開新票"}：${r.means}。打 /boss rule undo ${r.id} 可恢復其餘部分。`,
		card: (r: Rule, at: string, part?: string) => ({
			happened: `你在 ${at} 說過「${clip(r.quote)}」。有 agent 來問這條規定還要不要。`, do: `要解除「${r.means}」這條規定嗎？（${r.id}，範圍：${whereZh(r)}，${at} 起）`,
			options: [{ label: "全部解除", then: `${r.id} 在所有分頁失效；打 /boss rule undo ${r.id} 可恢復。` }, { label: "繼續維持", then: "規定照舊。" }, ...(part ? [{ label: `只放行 ${clip(part)}`, then: `規定照舊，只有 ${part} 可以做。` }] : [])],
		}),
		scope: whereZh,
		restored: (r: Rule) => `規定 ${r.id} 恢復生效：${r.means}。`,
		clash: (r: Rule, other: string) => `${r.id} 維持解除：${other} 已經在擋同一件事。要恢復它，先解除 ${other}。`,
		unknown: (id: string) => `沒有 ${id} 這條規定。打 /boss rule 看生效中的清單。`,
		failed: (why: string) => `沒有更改任何規定：${why === "no server" ? "sb server 沒有回應" : why}。`,
		odd: (ids: string[]) => `這一版 sb 看不懂這幾條，所以在這裡不會擋任何事：${ids.join("、")}。`,
		undone: (r: Rule, back?: string) => `已取消 ${r.id}，當作你沒說過。${back ? `它取代的 ${back} 恢復生效。` : ""}`,
		already: (r: Rule) => `${r.id} 先前已經結束${r.ended ? `（${stamp(r.ended.at)}，${r.ended.by ?? "你"}）` : r.end.at !== undefined ? `（${stamp(r.end.at)} 到期）` : ""}。`,
		used: (r: Rule) => ((u) => `${r.id}（${r.means}）用了一次例外「${r.except?.[u.exception - 1]?.text ?? u.exception}」：${u.for}。理由：${u.why}`)(r.uses!.at(-1)!),
		row: (r: Rule) => `${r.id}  ${r.means}${r.effect === "stop" ? "" : r.kind === "preference" ? "（偏好）" : "（只提醒，不會擋）"}\n    ${stamp(r.said.at)} ${r.about ? `問你「${r.about}」，` : ""}你說「${r.quote}」，${r.by.name ? `由 ${r.by.name} 記下` : "你自己加的"}。範圍：${whereZh(r)}。${ex(r, "、") ? `例外：${ex(r, "、")}。` : ""}${r.end.at !== undefined ? `到 ${stamp(r.end.at)} 為止。` : r.end.event ? `直到${r.end.event}。` : r.kind === "preference" ? "" : "直到你解除。"}${r.uses?.length ? `已用例外 ${r.uses.length} 次。` : ""}`,
	},
};
export const ruleWords = (lang: Locale) => WORDS[lang];
