import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, isKeyRepeat, matchesKey } from "@earendil-works/pi-tui";
import { askEditor, AskPage, digitOf, drawAsk, movesInText, stepOf, tabOf, typeLabel } from "./asklook.ts";
import type { Lang } from "./memorycmd.ts";
import type { WaitUi } from "./waitcmd.ts";

// rpiv 2.16's prompt event is outbound; its only inbound event can answer an open tool from anywhere.
// Mirror the questionnaire here instead: no tool invocation, bus listener, or route from a remote answer to `done`.
export interface Tabs { labels: string[]; at: number; answered?: boolean[] }
export interface Question {
	lang: Lang; header: string; question: string; options: { label: string; description: string }[];
	tabs?: Tabs; text?: string; editing?: boolean; confirm?: boolean; reason?: boolean;
}
export type Answer = { kind: "option" | "text"; answer: string } | { kind: "tab"; at: number };
export type AskQuestion = (q: Question, opts: {
	signal?: AbortSignal; activity?(editing: boolean, typed?: boolean): void;
	draft?: { text?: string; save(text: string): void; any(): boolean };
}) => Promise<Answer | undefined>;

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
		const options = q.options.map(({ label, description }, i) => ({ label: label.replace(new RegExp(`^${i + 1}\\) `), ""), description }));
		const tabs = q.tabs && q.tabs.labels.length > 1 ? q.tabs : undefined, count = options.length + Number(!!q.text);
		let abort: (() => void) | undefined;
		const message = q.lang === "en" ? "Waiting for your answer" : "等你回答", mount = { signal: opts.signal, overlay: true, overlayOptions: { anchor: "bottom-center", width: "100%", maxHeight: "100%" }, blocked: { kind: "question", message } } as const;
		status(true, message);
		try {
			return await ui.custom<Answer | undefined>((tui, theme, keys, done) => {
				let index = q.editing ? options.length : 0, settled = false, collapsed = false;
				const finish = (answer?: Answer) => { if (!settled) { settled = true; done(opts.signal?.aborted ? undefined : answer); } };
				abort = () => finish();
				opts.signal?.addEventListener("abort", abort, { once: true });
				if (opts.signal?.aborted) queueMicrotask(abort);
				const editor = askEditor(tui, theme), page = new AskPage(), editing = () => index === options.length && !!q.text;
				if (opts.draft?.text) editor.setText(opts.draft.text);
				const activity = () => {
					const text = editor.getExpandedText();
					opts.draft?.save(text);
					const typed = opts.draft?.any() ?? !!text.trim();
					opts.activity?.(editing() || typed, typed);
				};
				activity();
				return {
					invalidate: () => editor.invalidate(),
					render(width) {
						return drawAsk(theme, width, tui.terminal.rows, page, { ...q, wait: true, index, collapsed, tabs: tabs?.labels.map((label, i) => ({ label, answered: tabs.answered?.[i] })), at: tabs?.at,
							options: q.text ? [...options, { label: editor.getText() || typeLabel(q.lang) }] : options,
							input: editing() ? editor : undefined, context: q.editing && q.text ? [q.text] : undefined });
					},
					handleInput(data) {
						if (settled || opts.signal?.aborted || isKeyRelease(data)) return;
						if (matchesKey(data, "escape")) return finish();
						if (matchesKey(data, "ctrl+]")) { collapsed = !collapsed; page.fits = false; return tui.requestRender(); }
						if (collapsed) return;
						const step = stepOf(data), tab = tabOf(data), digit = digitOf(data);
						const enter = !keys.matches?.(data, "tui.input.newLine") && (keys.matches?.(data, "tui.select.confirm") || keys.matches?.(data, "tui.input.submit") || matchesKey(data, "enter"));
						if (isKeyRepeat(data) && (enter || (!editing() && digit >= 0))) return;
						if (enter || (!editing() && digit >= 0 && digit < count)) {
							if (!page.press(enter ? index : digit)) return tui.requestRender();
						}
						if (editing() && (!step || movesInText(editor, step))) {
							if (enter) {
								const answer = editor.getExpandedText();
								if (answer.trim() || q.editing) finish({ kind: "text", answer });
								return;
							}
							if (matchesKey(data, "ctrl+u")) editor.setText(""); else editor.handleInput(data);
						} else if (tabs && tab) return finish({ kind: "tab", at: (tabs.at + tab + tabs.labels.length) % tabs.labels.length });
						else if (page.page(data)) return tui.requestRender();
						else if (step) index = (index + step + count) % count;
						else if (enter || (digit >= 0 && digit < count)) {
							if (!enter) index = digit;
							if (q.options[index]) return finish({ kind: "option", answer: q.options[index].label });
						} else return;
						page.scroll = undefined; activity(); tui.requestRender();
					},
				};
			}, mount);
		} finally { if (abort) opts.signal?.removeEventListener("abort", abort); status(false, message); }
	};
}
