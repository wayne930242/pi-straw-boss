import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Editor, isKeyRelease, isKeyRepeat, matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Lang } from "./memorycmd.ts";
import type { WaitUi } from "./waitcmd.ts";

// rpiv 2.16's prompt event is outbound; its only inbound event can answer an open tool from anywhere.
// Mirror the questionnaire here instead: no tool invocation, bus listener, or route from a remote answer to `done`.
export interface Tabs { labels: string[]; at: number }
export interface Question {
	lang: Lang; header: string; question: string; options: { label: string; description: string }[];
	tabs?: Tabs; text?: string; editing?: boolean; confirm?: boolean;
}
export type Answer = { kind: "option" | "text"; answer: string } | { kind: "tab"; at: number };
export type AskQuestion = (q: Question, opts: { signal?: AbortSignal; activity?(editing: boolean): void }) => Promise<Answer | undefined>;
const COPY = {
	en: { type: "Type something.", keys: "↑↓ choose · Enter select · Esc back", tabs: "Tab / Shift+Tab: switch card", write: "Enter send · Shift+Enter newline · Esc back", scroll: "PgUp/PgDn: scroll" },
	"zh-TW": { type: "自行輸入。", keys: "↑↓ 選擇 · Enter 確認 · Esc 返回", tabs: "Tab / Shift+Tab 切換卡片", write: "Enter 送出 · Shift+Enter 換行 · Esc 返回", scroll: "PgUp/PgDn 捲動" },
};

// Custom dialogs do not get blocked.ts's select/input/confirm signal. Publish status only, never a prompt or answer.
export function questionStatus(pi: Pick<ExtensionAPI, "events">, active: boolean, label: string) {
	try { pi.events.emit("herdr:blocked", active ? { active, label } : { active }); } catch { /* a stale bus must not interrupt the dialog */ }
}

export function waitUi(pi: Pick<ExtensionAPI, "getAllTools" | "events">, ctx: ExtensionContext): WaitUi {
	const ui = ctx.ui;
	if (ctx.mode !== "tui" || typeof ui.custom !== "function") return ui;
	const owner = pi.getAllTools().find((t) => t.name === "ask_user_question")?.sourceInfo;
	if (!owner || !(/^npm:@juicesharp\/rpiv-ask-user-question(?:@|$)/.test(owner.source) || /(?:^|\/)@juicesharp\/rpiv-ask-user-question\//.test(owner.path?.replaceAll("\\", "/") ?? ""))) return ui;
	const status = (active: boolean, label: string) => questionStatus(pi, active, label);
	return { select: ui.select.bind(ui), input: ui.input.bind(ui), confirm: ui.confirm.bind(ui), question: localQuestion(ui, status) };
}

function localQuestion(ui: Pick<ExtensionContext["ui"], "custom">, status: (active: boolean, label: string) => void): AskQuestion {
	return async (q, opts) => {
		if (opts.signal?.aborted) return;
		const w = COPY[q.lang], options = [...q.options, ...(q.text ? [{ label: w.type, description: q.text }] : [])];
		let abort: (() => void) | undefined;
		const message = q.lang === "en" ? "Waiting for your answer" : "等你回答", mount = { signal: opts.signal, overlay: true, overlayOptions: { anchor: "bottom-center", width: "100%", maxHeight: "100%" }, blocked: { kind: "question", message } } as const;
		status(true, message);
		try {
			return await ui.custom<Answer | undefined>((tui, theme, _keys, done) => {
				let index = q.editing ? options.length - 1 : 0, editing = !!q.editing, settled = false, scroll = 0, maxScroll = 0, follow = false;
				const finish = (answer?: Answer) => { if (!settled) { settled = true; done(opts.signal?.aborted ? undefined : answer); } };
				abort = () => finish();
				opts.signal?.addEventListener("abort", abort, { once: true });
				if (opts.signal?.aborted) queueMicrotask(abort);
				const accent = (s: string) => theme.fg("accent", s), dim = (s: string) => theme.fg("dim", s);
				const editor = new Editor(tui, { borderColor: accent, selectList: { selectedText: accent, selectedPrefix: accent, description: dim, scrollInfo: dim, noMatch: dim } });
				editor.focused = editing;
				editor.onSubmit = (answer) => finish({ kind: "text", answer });
				return {
					invalidate: () => editor.invalidate(),
					render(width) {
						const cols = Math.max(1, width), rows = Math.max(1, Math.floor(tui.terminal.rows * .7) - 2);
						const wrap = (s: string) => wrapTextWithAnsi(s, Math.max(2, cols)).map((l) => truncateToWidth(l, cols));
						const tabs = q.tabs, chips = tabs ? [accent(`[${tabs.labels[tabs.at]}]`), ...tabs.labels.slice(tabs.at + 1, tabs.at + 3).map(dim)].join("  ") : accent(`[${q.header}]`);
						const body = wrap(q.question), starts: number[] = [];
						for (const [i, o] of options.entries()) {
							starts.push(body.length);
							const label = `${i === index ? "❯" : " "} ${o.label.startsWith(`${i + 1}) `) ? o.label : `${i + 1}. ${o.label}`}`;
							body.push(...wrap(i === index ? accent(label) : label), ...wrap(dim(`     ${o.description}`)));
						}
						const field = editing ? editor.render(Math.max(3, cols)).map((s) => truncateToWidth(s, cols)) : [];
						const room = Math.max(1, rows - field.length);
						maxScroll = Math.max(0, body.length - room);
						if (follow) scroll = Math.min(starts[index] ?? 0, Math.max(scroll, (starts[index + 1] ?? body.length) - room));
						scroll = Math.min(maxScroll, Math.max(0, scroll));
						const hint = editing ? w.write : [w.keys, ...(tabs && tabs.labels.length > 1 ? [w.tabs] : []), ...(maxScroll ? [w.scroll] : [])].join(" · ");
						return [truncateToWidth(chips, cols), ...body.slice(scroll, scroll + room), ...field, truncateToWidth(dim(hint), cols)];
					},
					handleInput(data) {
						if (settled || opts.signal?.aborted || isKeyRelease(data) || (isKeyRepeat(data) && matchesKey(data, "enter"))) return;
						if (matchesKey(data, "escape")) return finish();
						if (editing) { editor.handleInput(data); return tui.requestRender(); }
						const tabs = q.tabs;
						if (tabs && tabs.labels.length > 1 && (["tab", "right", "shift+tab", "left"] as const).some((k) => matchesKey(data, k))) {
							const step = matchesKey(data, "left") || matchesKey(data, "shift+tab") ? -1 : 1;
							return finish({ kind: "tab", at: (tabs.at + step + tabs.labels.length) % tabs.labels.length });
						}
						const digit = /^[1-9]$/.test(data) ? Number(data) - 1 : -1;
						if (digit >= 0 && digit < options.length) {
							if (q.options[digit]) return finish({ kind: "option", answer: options[digit]!.label });
							index = digit; editing = editor.focused = true; follow = true;
						} else if (matchesKey(data, "pageUp") || matchesKey(data, "pageDown")) { follow = false; scroll = Math.max(0, Math.min(maxScroll, scroll + (matchesKey(data, "pageUp") ? -1 : 1) * Math.max(1, Math.floor(tui.terminal.rows / 2)))); }
						else if (matchesKey(data, "up")) { follow = true; index = Math.max(0, index - 1); }
						else if (matchesKey(data, "down")) { follow = true; index = Math.min(options.length - 1, index + 1); }
						else if (matchesKey(data, "enter")) {
							const opt = q.options[index];
							if (opt) return finish({ kind: "option", answer: opt.label });
							editing = editor.focused = true; follow = true;
						} else return;
						opts.activity?.(editing); tui.requestRender();
					},
				};
			}, mount);
		} finally { if (abort) opts.signal?.removeEventListener("abort", abort); status(false, message); }
	};
}
