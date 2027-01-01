import type { Theme } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, Editor, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi, type TUI } from "@earendil-works/pi-tui";
import type { Locale } from "./locale.ts";

// Local drawing, not a questionnaire on rpiv's answer channel. Reference frames and MIT notice: tests/fixtures/ask-look.
export interface Tab { label: string; answered?: boolean }
export interface Choice { label: string; description?: string; confirmed?: boolean }
export interface Review { label: string; answer: string; note?: string; group?: string }
interface Common {
	lang: Locale; tabs?: Tab[]; at?: number; submit?: boolean; index: number; /** What `n` does on the row under the cursor: adds a note, or opens the card's own words. */ notes?: boolean | "own";
	status?: string; warnings?: string[]; hint?: string; collapsed?: boolean;
}
interface Card extends Common {
	header?: string; question: string; context?: string[]; options: Choice[]; wait?: boolean;
	input?: Editor; note?: string; noteDraft?: string; noteEditor?: Editor;
}
interface Submit extends Common {
	review: Review[]; drafts?: string[]; counts?: string[]; prompt: string; actions: string[];
}
type Paint = Pick<Theme, "fg" | "bg" | "bold">;
export const typeLabel = (lang: Locale) => lang === "en" ? "Type something." : "自行輸入。";
export const stepOf = (s: string) => matchesKey(s, "down") ? 1 : matchesKey(s, "up") ? -1 : 0;
export const tabOf = (s: string) => matchesKey(s, "right") || matchesKey(s, "tab") ? 1 : matchesKey(s, "left") || matchesKey(s, "shift+tab") ? -1 : 0;
export const digitOf = (s: string) => (["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const).findIndex(k => matchesKey(s, k));
export function askEditor(tui: TUI, theme: Paint) {
	const muted = (s: string) => theme.fg("muted", s), accent = (s: string) => theme.fg("accent", s);
	const editor = new Editor(tui, { borderColor: s => theme.fg("borderMuted", s), selectList: { selectedText: accent, selectedPrefix: accent, description: muted, scrollInfo: muted, noMatch: muted } });
	editor.disableSubmit = true;
	return editor;
}
export function movesInText(editor: Editor, step: number) {
	const line = editor.getCursor().line;
	return step < 0 ? line > 0 : step > 0 && line < editor.getLines().length - 1;
}
const graphemes = new Intl.Segmenter();
function inline(editor: Editor) {
	const { line, col } = editor.getCursor(), lines = editor.getLines(), row = lines[line] ?? "";
	const [next] = graphemes.segment(row.slice(col)), cell = next?.segment ?? "";
	lines[line] = row.slice(0, col) + CURSOR_MARKER + "\x1b[7m" + (!cell || cell === " " ? "\xa0" : cell) + "\x1b[27m" + row.slice(col + cell.length);
	return lines.join("\n");
}
function tabBar(t: Paint, tabs: Tab[], at: number, submit: boolean, width: number) {
	const cell = (raw: string, i: number, color: "success" | "muted" | "dim") => i === at ? t.bg("selectedBg", t.fg("text", raw)) : t.fg(color, raw);
	const chips = tabs.map((tab, i) => cell(` ${tab.answered ? "■" : "□"} ${tab.label} `, i, tab.answered ? "success" : "muted"));
	if (submit) chips.push(cell(" ✓ Submit ", tabs.length, tabs.every(x => x.answered) ? "success" : "dim"));
	const full = ` ← ${chips.join(" ")} →`;
	if (visibleWidth(full) <= width) return full;
	const lead = ` ${at + 1}/${chips.length} ← `, room = width - visibleWidth(lead) - 2;
	let start = at, end = at + 1, used = visibleWidth(chips[at]);
	while (start || end < chips.length) {
		const left = start > 0 && (end === chips.length || at - start < end - at);
		used += 1 + visibleWidth(chips[left ? start - 1 : end]);
		if (used > room) break;
		if (left) start--; else end++;
	}
	return lead + truncateToWidth(chips.slice(start, end).join(" "), Math.max(1, room), "…") + " →";
}

/** Offsets in the full body, including any pinned heading. Only visible rows count towards the sheet's seen-options check. */
export class AskPage {
	start = 0; end = 0; first = 0; last = 0; max = 0; pinned = 0; fits = false;
	scroll: number | undefined = 0;
	// The numbered line, not a wrapped continuation or description. Review actions live in the fixed footer.
	options: number[] = [];
	actions = 0;
	press(index: number, unseen?: number) {
		if (!this.fits) return false;
		if (this.actions) return index >= 0 && index < this.actions;
		const line = this.options[index];
		if (line === undefined) return false;
		const visible = line >= this.start + this.pinned && line < this.end;
		const reveal = visible ? unseen : line;
		if (reveal === undefined) return true;
		this.scroll = Math.max(0, reveal - this.pinned);
		return false;
	}
	page(data: string) {
		const step = matchesKey(data, "pageDown") ? 1 : matchesKey(data, "pageUp") ? -1 : 0;
		// Several repeats can arrive before the next paint. Accumulate them from the requested offset.
		if (step) this.scroll = Math.min(this.max, Math.max(0, Math.min(this.max, this.scroll ?? this.start) + step * Math.max(1, this.end - this.start - this.pinned - 1)));
		return !!step;
	}
}
export function drawAsk(theme: Paint, width: number, height: number, page: AskPage, v: Card | Submit): string[] {
	const cols = Math.max(1, width), rows = Math.max(1, height), zh = v.lang === "zh-TW", review = "review" in v;
	const cut = (s: string) => truncateToWidth(s, cols, "…"), dim = (s: string) => theme.fg("dim", s), muted = (s: string) => theme.fg("muted", s);
	const accent = (s: string) => theme.fg("accent", s), selected = (s: string) => accent(theme.bold(s));
	const wrap = (s: string) => wrapTextWithAnsi(s, Math.max(2, cols - 2)).map(line => ` ${line}`);
	page.fits = false; page.options = []; page.actions = review ? v.actions.length : 0;
	if (v.collapsed) return [cut(dim(zh ? " Ctrl+] 展開 · Esc 取消 " : " Ctrl+] to expand · Esc to cancel "))];
	const small = () => [cut(accent(zh ? "請放大終端機 · Esc 離開" : "Enlarge the terminal · Esc leave"))];
	if (cols < 18 || rows < 7) return small();
	const border = accent("─".repeat(cols)), top = [border], heading: string[] = [], body: string[] = [], foot = [border, ""];
	if (v.tabs) top.push(tabBar(theme, v.tabs, v.at ?? 0, !!v.submit, cols), "");
	top.push(v.status ? cut(dim(` ${v.status}`)) : "");
	const hints = [zh ? "Enter 選擇" : "Enter to select", zh ? "↑/↓ 移動" : "↑/↓ to navigate"];
	const saved = zh ? "此回答的備註：" : "Note for this answer:";
	let focus = 0, size = 1;
	if (review) {
		heading.push(...wrap(theme.bold(accent(zh ? "檢查你的答案" : "Review your answers"))), "");
		for (const r of v.review) {
			if (r.group) body.push(...wrap(theme.bold(r.group)));
			body.push(...wrap(muted(` ● ${r.label}`)), ...wrap(`   ${muted("→")} ${theme.fg("text", r.answer)}`));
			if (r.note) body.push(...wrap(dim(`     ${saved} ${r.note}`)));
		}
		for (const draft of v.drafts ?? []) body.push(...wrap(muted(draft)));
		for (const line of v.counts ?? []) foot.push(...wrap(line));
		foot.push(...wrap(muted(v.prompt)));
		v.actions.forEach((label, i) => foot.push(`${i === v.index ? "❯" : " "} ${i + 1}. ${i === v.index ? selected(label) : theme.fg("text", label)}`));
	} else {
		if (!v.tabs && v.header) heading.push(...wrap(theme.bg("selectedBg", ` ${v.header} `)), "");
		heading.push(...wrap(theme.bold(v.question)), "");
		page.first = heading.length; // Include the risks above the options when tracking unseen lines.
		for (const line of v.context ?? []) body.push(...wrap(dim(line)));
		if (v.context?.length) body.push("");
		const digits = String(v.options.length).length, indent = " ".repeat(4 + digits), room = cols - indent.length;
		v.options.forEach((o, i) => {
			const active = v.index === i, prefix = `${active ? "❯" : " "} ${String(i + 1).padStart(digits)}. `, before = body.length;
			page.options.push(heading.length + before);
			const label = active && v.input ? inline(v.input) : o.label + (o.confirmed ? " ✔" : "");
			wrapTextWithAnsi(label, room).forEach((s, j) => {
				const line = (j ? indent : prefix) + s;
				body.push(active || o.confirmed ? selected(line) : line);
			});
			if (o.description && !(active && v.input)) for (const s of wrapTextWithAnsi(o.description, room)) body.push(indent + muted(s));
			if (active) { focus = before; size = body.length - before; }
		});
		page.last = heading.length + body.length;
	}
	body.push("");
	if (!review && v.noteEditor) {
		focus = body.length;
		body.push(...wrap(muted(zh ? "備註：" : "Notes:")), ...v.noteEditor.render(cols), "");
		size = body.length - focus;
	} else if (!review && v.note) body.push(cut(` ${dim(`${saved} ${v.note.split("\n")[0]}${v.note.includes("\n") ? " …" : ""}`)}`));
	if (!review && v.noteDraft) body.push(cut(` ${dim(`${zh ? "備註草稿，尚未附上" : "Note draft, not attached"}: ${v.noteDraft}`)}`));
	const editing = !review && (v.input || v.noteEditor);
	if (v.notes && !editing) hints.push(v.notes === "own" ? zh ? "按 n 自行輸入" : "n to type your own" : zh ? "按 n 新增備註" : review ? "n to add a note" : "n to add notes");
	if (v.tabs && !review && !editing) hints.push(zh ? "Tab 切換問題" : "Tab to switch questions");
	hints.push(zh ? "Esc 取消" : "Esc to cancel");
	if (!review) hints.push(zh ? "Ctrl+] 收合" : "Ctrl+] to collapse");
	if (editing) hints.push(zh ? "Shift+Enter 換行" : "Shift+Enter for newline");
	if (!review && v.input) hints.push(zh ? "Ctrl+U 清空" : "Ctrl+U to clear");
	foot.push(` ${truncateToWidth(dim(v.hint ?? hints.join(" · ")), cols - 1, "…")}`);
	for (const warning of v.warnings ?? []) foot.push(...wrap(accent(warning)));
	const available = rows - top.length - foot.length;
	// Leave the conversation visible when possible, but never hide the first option just to meet the 70% cap.
	const room = !review && v.wait ? Math.min(available, Math.max(2, Math.floor(rows * .7) - top.length - foot.length, (page.options[0] ?? 0) + 1)) : available;
	if (room < 2 || (review && foot.some(l => visibleWidth(l) > cols))) return small();
	const pin = room >= heading.length + 3 ? heading.length : 0, window = room - pin;
	const all = [...heading, ...body];
	focus += heading.length;
	if (editing) { const cursor = all.findIndex(s => s.includes(CURSOR_MARKER)); if (cursor >= 0) { focus = cursor; size = 1; } }
	page.max = Math.max(0, all.length - room);
	const follow = focus - pin - Math.floor(Math.max(0, window - size) / 2);
	const offset = Math.min(page.max, Math.max(0, page.scroll ?? follow));
	page.pinned = pin; page.start = offset; page.end = Math.min(all.length, offset + room); page.fits = true;
	const visible = all.slice(offset + pin, page.end);
	if (page.max) {
		const arrow = offset === 0 ? "↓" : offset === page.max ? "↑" : "↕";
		// Use a spacer, not a content row: even the last word of a long question must be reachable.
		top[top.length - 1] = cut(dim(` ${arrow} PgUp/PgDn${v.status ? ` · ${v.status}` : ""}`));
	}
	const result = [...top, ...heading.slice(0, pin), ...visible, ...foot].map(cut);
	if (v.submit && !review && !editing) while (result.length < Math.min(rows, top.length + all.length + foot.length + 3)) result.push("");
	return result;
}
