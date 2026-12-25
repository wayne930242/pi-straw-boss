import type { ToolboxQuestion, ToolboxRequest, ToolboxView } from "../src/contracts/toolbox.ts";
import { h } from "./dom.ts";
import { m } from "./sentences.ts";
import { button, group, note, packageTitle } from "./toolentries.ts";

// Acknowledging a notice or dismissing the question must not lose the last undo.
export interface Receipt { message: string; token?: string; ask: boolean; reloading?: ToolboxQuestion }
export function receipt(ask: ToolboxRequest, view: ToolboxView, previous?: Receipt): Receipt | undefined {
	if (ask.op === "reload") return { message: previous?.message ?? "", token: previous?.token, ask: false, reloading: view.question };
	if (!view.changed.length) return previous;
	const action = ask.op === "undo" ? m.tb_reverted : ask.op === "remove" ? m.tb_removed : ask.op === "install" || ask.op === "full" ? m.tb_added :
		ask.op === "update" || ask.op === "updateAll" ? m.tb_updated : ask.op === "switch" || ask.op === "skill" ? ask.on ? m.tb_enabled : m.tb_disabled_one : m.tb_saved;
	const name = view.changed.map(packageTitle).join(", ");
	return { message: action({ name }), token: view.undo, ask: !view.question.pass && !!(view.question.busy + view.question.idle) };
}
export function elsewhere(v: ToolboxView) {
	if (!v.elsewhere.length) return "";
	if (v.elsewhere.some(n => v.changed.includes(n))) return m.tb_merged();
	return v.elsewhere.length > 3 || v.elsewhere.includes("settings") ? m.tb_else_many() : m.tb_else({ names: v.elsewhere.map(packageTitle).join(", ") });
}
function question({ busy, idle }: ToolboxQuestion) {
	const n = String(busy + idle);
	return !idle ? m.tb_busy({ n }) : busy ? m.tb_both({ n, idle: String(idle) }) : idle === 1 ? m.tb_one() : m.tb_idle({ n });
}
export function changeBar(v: ToolboxView, saved: Receipt | undefined, notice: string, change: (request: ToolboxRequest) => void, later: () => void, clear: () => void) {
	const bar = h("div", { class: "tb-bar", role: "status" }), q = v.question;
	if (saved) {
		const undo = saved.token;
		bar.append(group(h("span", null, saved.message), undo && button("tb-quiet tb-undo", m.tb_undo(), () => change({ op: "undo", undo }))));
		if (saved.ask && !q.pass && q.idle + q.busy) bar.append(group(note(question(q)), button("tb-need tb-reload", m.tb_reload(), () => change({ op: "reload" })), button("tb-quiet tb-later", m.tb_later(), later)));
		if (saved.reloading) {
			const list = (busy: boolean) => saved.reloading!.agents.filter(a => a.busy === busy).map(a => a.name).join(", ");
			const now = list(false), after = list(true);
			bar.append(note([now && m.tb_now({ names: now }), after && m.tb_after({ names: after })].filter(Boolean).join(" ") || m.tb_done()));
		}
	}
	if (notice) bar.append(group(note(notice), button("tb-quiet tb-ok", m.tb_ok(), clear)));
	return bar;
}
