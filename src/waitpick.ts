import type { Lang, ViewEntry } from "./memorycmd.ts";
import { plain } from "./safetext.ts";
import type { Question, Tabs } from "./waitquestion.ts";
import { type Act, actsOf, cardTitle, type Nav, type Tower, towerWord, WORDS } from "./waitview.ts";
import type { WaitUi } from "./waitcmd.ts";

const COPY = {
	en: { reply: "Write a message to the tower (not a secret).", skip: "Give an optional reason, then confirm.", switch: "Bring the raiser's tab forward.", next: "Leave this card open and show the next one.", back: "Leave this card without pressing it.", restate: "Ask the tower to record the request with buttons.", reason: "Type a reason, or press Enter to leave it blank.", keep: "Keep the card open", cancel: "Do not send a skip." },
	"zh-TW": { reply: "寫給塔台的訊息，請勿填入密鑰。", skip: "可填寫原因，確認後才會略過。", switch: "切換到提出者的分頁。", next: "保留這張卡片，查看下一張。", back: "離開卡片，不執行動作。", restate: "請塔台把這項要求重寫成有選項的卡片。", reason: "輸入原因，或直接按 Enter 留白。", keep: "保留卡片", cancel: "不送出略過通知。" },
};
interface Pick { chosen?: Act; text?: string; tab?: number }
export async function pickAct(ui: WaitUi, lang: Lang, auto: boolean, tower: Tower, e: ViewEntry, nav: Nav, opts: { signal?: AbortSignal }, tabs?: Tabs): Promise<Pick> {
	const acts = actsOf(lang, auto, tower, e, nav);
	// The questionnaire draws these choices and their consequences itself. The plain select still needs the full title.
	const question = cardTitle(lang, auto, tower, ui.question && e.card?.options && !e.press ? { ...e, card: { ...e.card, options: [] } } : e);
	if (!ui.question) {
		const label = await ui.select(question, acts.map((a) => a.label), opts);
		return { chosen: acts.find((a) => a.label === label)?.act };
	}
	const w = COPY[lang], options = acts.map(({ label, act }) => {
		if (act.kind !== "press") return { label, description: w[act.kind] };
		const choice = act.json.act === "choose" ? e.card?.options?.[Number(act.json.option)] : undefined;
		return choice ? { label: `${Number(act.json.option) + 1}) ${choice.label}`, description: choice.then } : { label, description: act.json.act === "restate" ? w.restate : act.json.act === "secret" ? act.what : e.card?.after || e.card?.do || act.what };
	});
	const answer = await ui.question({ lang, header: e.id, question, options, tabs, ...(e.card?.type !== "secret" ? { text: w.reply } : {}) }, opts);
	if (opts.signal?.aborted || !answer) return {};
	if (answer.kind === "tab") return { tab: answer.at };
	if (answer.kind === "text") return e.card?.type === "secret" ? {} : { chosen: { kind: "reply" }, text: answer.answer };
	return { chosen: acts[options.findIndex((o) => o.label === answer.answer)]?.act };
}

export async function readText(ui: WaitUi, lang: Lang, header: string, title: string, skip: boolean, opts: { signal?: AbortSignal }) {
	if (!ui.question) return ui.input(title, undefined, opts);
	const a = await ui.question({ lang, header, question: title, options: [], editing: true, reason: skip, text: COPY[lang][skip ? "reason" : "reply"] }, opts);
	return !opts.signal?.aborted && a?.kind === "text" ? a.answer : undefined;
}
export async function confirmSkip(ui: WaitUi, lang: Lang, tower: Tower, e: ViewEntry, reason: string, opts: { signal?: AbortSignal }) {
	const w = WORDS[lang], msg = w.skipBody(towerWord(lang, tower), e.card?.from?.name);
	if (!ui.question) return ui.confirm(w.skipTitle, msg, opts);
	const q: Question = { lang, header: e.id, question: [w.skipTitle, msg, plain(reason)].filter(Boolean).join("\n"), confirm: true, options: [{ label: COPY[lang].keep, description: COPY[lang].cancel }, { label: w.skip, description: msg }] };
	const a = await ui.question(q, opts);
	return !opts.signal?.aborted && a?.kind === "option" && a.answer === w.skip;
}
