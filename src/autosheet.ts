import { randomUUID } from "node:crypto";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Editor, isKeyRelease, isKeyRepeat, matchesKey, parseKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { clock } from "./autostate.ts";
import { sheetField } from "./sheetfield.ts";
import type { Locale } from "./locale.ts";
import { digestOf, type Reply } from "./owners.ts";
import type { AskRecord } from "./server/askstore.ts";
import type { Round } from "./server/autoround.ts";
import { placesText, TOUCHES, type Touch } from "./server/needcard.ts";
import { actsOf, cardTitle, type Listed, pending } from "./waitview.ts";

// The sheet owns the only route from a key to an answer. In particular neither the tool's arguments nor a list refresh can add to a selection.
export interface Snapshot { round?: Round; asked?: number; reported?: number; cards: AskRecord[]; waits: Listed }
interface Row {
	key: string; digest: string; name: string; question: string; group: string; label: string;
	card?: AskRecord; wait?: Listed["rows"][number];
}
export interface Mark {
	name: string; digest: string; answerId: string; label: string;
	answer: { replies: [Reply] } | { cancel: true } | { workspace: string; press: Record<string, unknown> };
}
export type Marks = Map<string, Mark>;
/** What he typed himself inside a mark. */
export const wordsOf = ({ answer }: Pick<Mark, "answer">) => "replies" in answer ? answer.replies[0].note ?? answer.replies[0].text : undefined;
const risk = { production: "正式區", delete: "刪除", access: "權限", money: "花錢", outside: "對外" };
const english = { production: "production", delete: "delete", access: "access", money: "money", outside: "external" };
const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, " ");
const project = (r: AskRecord) => r.asker.workspaceLabel || r.asker.workspace || r.asker.name;
function rows(s: Snapshot, zh: boolean): Row[] {
	const groups = new Map<string, Row[]>();
	for (const c of s.cards) {
		if (c.state !== "open" || c.kind !== "need" || !c.need || !c.digest || !c.questions?.[0]) continue;
		const group = `need:${c.asker.workspace || project(c)}`;
		if (!groups.has(group)) groups.set(group, []);
		groups.get(group)!.push({ key: c.id, digest: c.digest, name: `Q${c.n}`, question: c.questions[0].question, card: c, group, label: project(c) });
	}
	const result = [...groups.values()].flat();
	for (const row of s.waits.rows) {
		const { wait, tower } = row;
		if (!pending(wait)) continue;
		// Bind the press to the server's exact row, before the terminal's second cleaning pass.
		const digest = digestOf([tower.waits.find(w => w.id === wait.id)]);
		result.push({ key: `wait:${tower.workspace}/${wait.id}`, digest, name: `${wait.id} [${tower.label}]`, question: wait.card?.do ?? wait.text, wait: row, group: "wait", label: zh ? "原有等待卡" : "Wait cards" });
	}
	return result;
}
export const openCount = (s: Snapshot) => s.cards.filter(c => c.state === "open").length + s.waits.rows.filter(r => pending(r.wait)).length;
export function sheetTitle(s: Snapshot, zh: boolean, status = false): string {
	const current = s.round?.state === "collecting", target = current && s.round?.until, count = openCount(s);
	return [zh ? "今晚" : "Tonight", ...(!status && target ? [`${zh ? "做到" : "until"} ${clock(target)}`] : []), ...(current ? [`${s.reported ?? 0}/${s.asked ?? 0} ${zh ? "已回" : "reported"}`] : []), zh ? `${count} 張待決` : `${count} open`, ...(status ? ["/boss auto ask"] : [])].join(" · ");
}
interface Option { label: string; answer?: Mark["answer"]; index?: number }
interface Detail { row: Row; closed?: boolean; width?: number; shown?: Set<number>; unseen?: number; options: Option[]; index: number; scroll: number; follow: boolean; editing?: "note" | "text" }
export interface SheetMemory {
	marks: Marks;
	draft?: { key: string; name: string; digest: string; index: number; field: "note" | "text"; text: string };
}
interface Screen {
	memory: SheetMemory; /** It came up without a key he just pressed: locked at first, and with a send row. */ tool: boolean; lang: Locale; ui: Pick<ExtensionContext["ui"], "custom">; first: Snapshot;
	blocked(active: boolean, label: string): void;
	showDraft(name: string, text: string): void;
	signal: AbortSignal; stopped(): string | undefined; now(): number;
	every(fn: () => void, ms: number): () => void; refresh(): Promise<Snapshot>;
}
export interface End { batch?: Marks; reason?: string; changed: string[] }
const quiet = 10 * 60_000;
export async function drawSheet(d: Screen): Promise<End> {
	const { memory, lang, signal } = d, { marks } = memory, zh = lang === "zh-TW", kinds = zh ? risk : english, left = zh ? "已離開" : "Closed";
	const changed: string[] = [], seen = new Map<string, string>();
	let snapshot = d.first, list = rows(snapshot, zh), at = 0, top = 0, detail: Detail | undefined, confirm: Marks | undefined, hint = "";
	let locked = d.tool || !!memory.draft, unlocking = false;
	// The confirmation: whether the cursor is on its send row, and when its frame was first on screen.
	let sendRow = false, confirmAt = 0;
	const current = () => list[at], choices = (r: Row): Option[] => {
		if (r.wait) {
			const { wait, tower } = r.wait;
			return actsOf(lang, false, tower, wait, { ask: true }).flatMap<Option>(({ label, act }) => {
				const press = act.kind === "press" ? act.json : act.kind === "skip" ? { op: "press", id: wait.id, act: "decline" } : undefined;
				return press ? [{ label, answer: { workspace: tower.workspace, press } }] : [];
			});
		}
		const c = r.card!, n = c.need!, options = c.questions![0]!.options;
		const order = [n.recommend, ...options.map((_, i) => i).filter(i => i !== n.recommend)];
		const picks = order.map((index): Option => ({ index, label: options[index]! + (index !== n.recommend ? "" : zh ? "（建議）" : " (recommended)"), answer: { replies: [{ choices: [index] }] } }));
		return [...picks, { label: zh ? "自己寫" : "Write my answer" }, { label: zh ? "拒絕" : "Decline", answer: { cancel: true } }];
	};
	const lose = (key: string) => { const m = marks.get(key), words = m && wordsOf(m); if (words) d.showDraft(m.name, words); };
	const unmark = (key: string) => { lose(key); return marks.delete(key); };
	const field = (answer?: Mark["answer"]) => !answer || !("replies" in answer) ? undefined : answer.replies[0].note !== undefined ? "note" : answer.replies[0].text !== undefined ? "text" : undefined;
	const mark = (r: Row, label: string, answer: Mark["answer"]) => {
		// Words he just edited are his to change. Those of the other kind were not in the editor.
		if (field(answer) !== field(marks.get(r.key)?.answer)) lose(r.key);
		marks.set(r.key, { name: r.name, digest: r.digest, answerId: randomUUID(), label, answer });
	};
	const recommend = (r: Row) => { if (r.card && seen.get(r.key) === r.digest && !marks.has(r.key)) { const o = choices(r)[0]!; mark(r, o.label, o.answer!); } };
	const risks = (r: Row) => {
		const n = r.card?.need;
		return n ? [...n.touches.map(k => kinds[k]), n.undo === false ? zh ? "不能復原" : "irreversible" : zh ? "可復原" : "reversible"].join(zh ? " · " : ", ") : "";
	};
	/** The card versions a key of the list acts on. One never shown is not among them. */
	const actsOn = (data: string) => {
		const r = current(), all = data === "A" || matchesKey(data, "shift+a");
		if (confirm || !r) return "";
		if (matchesKey(data, "space")) return versions([r]);
		return versions(list.filter(x => (all || x.group === r.group) && seen.get(x.key) === x.digest));
	};
	const versions = (items: Row[]) => items.map(r => `${r.key} ${r.digest}`).join("\n");
	const counts = () => {
		const picked = list.filter(r => confirm!.has(r.key)), many = (test: (r: Row) => boolean) => picked.filter(test).length;
		const declined = many(r => { const a = confirm!.get(r.key)!.answer; return "cancel" in a || ("press" in a && a.press.act === "decline"); });
		return [zh ? `送出 ${picked.length} 張` : `Send ${picked.length} answers`, TOUCHES.map((k: Touch) => `${kinds[k]} ${many(r => !!r.card?.need?.touches.includes(k))}`).join(zh ? "、" : ", "),
			`${zh ? "其餘" : "Other"} ${many(r => r.card?.need?.touches.length === 0)} · ${zh ? "等待卡" : "Wait cards"} ${many(r => !!r.wait)} · ${zh ? "不能復原" : "Irreversible"} ${many(r => r.card?.need?.undo === false)} · ${zh ? "拒絕" : "Declined"} ${declined}`,
			zh ? "勾選的卡片都曾顯示。同一張可能涉及多項。沒勾的繼續等你。" : "All marked cards have been on screen. Categories can overlap. Unmarked cards stay open."];
	};
	// Keep the current card on the same terminal line when a preceding group grows or shrinks.
	const lineOf = (items: Row[], i: number) => i + new Set(items.slice(0, i + 1).map(r => r.group)).size;
	const update = (s: Snapshot) => {
		const before = current(), next = rows(s, zh), same = next.findIndex(r => r.key === before?.key), invalid = [];
		for (const [key, m] of marks) if (!next.some(r => r.key === key && r.digest === m.digest)) { unmark(key); invalid.push(m.name); }
		// Cards in a list that was empty are new under his fingers as well.
		const displaced = before ? before.digest !== next[same]?.digest : next.length > 0;
		if (displaced) {
			if (detail?.editing) detail.closed = true; else detail = undefined;
			if (before && !invalid.includes(before.name)) invalid.push(before.name);
		}
		if (!detail?.editing && (displaced || (confirm && invalid.length))) { locked = true; unlocking = false; }
		if (invalid.length) {
			confirm = undefined;
			hint = `${invalid.join(", ")}: ${zh ? "已變更或關閉，未勾選" : "changed or closed; unmarked"}`;
			changed.push(hint);
		}
		const to = same >= 0 ? same : Math.max(0, Math.min(at, next.length - 1));
		if (same >= 0) top += lineOf(next, to) - lineOf(list, at);
		at = to; list = next; snapshot = s;
	};
	update(snapshot);
	let stop = () => {}, stopKey = () => {}, close = () => {}, result: End = { changed, reason: left };
	const abort = () => close();
	const mount = { overlay: true, overlayOptions: { anchor: "bottom-center", width: "100%", maxHeight: "100%" }, blocked: { kind: "question", message: zh ? "今晚的決策清單" : "Tonight’s decisions" } } as const;
	d.blocked(true, mount.blocked.message);
	try {
		await d.ui.custom<void>((tui, theme, _keys, done) => {
			let settled = false, checking = false, active = d.now(), drawn = false, editor: ReturnType<typeof sheetField> | undefined, focused = true;
			let failedSince: number | undefined, pendingSend: Marks | undefined, waiting: { data: string; on: string } | undefined;
			const renewed = zh ? "清單剛更新，請再按一次" : "The list just changed. Press the key again";
			const offline = zh ? "伺服器沒有回應，暫停送出" : "Server not responding. Sending paused";
			const finish = (reason?: string, batch?: Marks) => {
				if (settled) return;
				settled = true;
				if (editor && detail?.editing && editor.words()) {
					const { row, index, editing } = detail;
					if (detail.closed) d.showDraft(row.name, editor.words());
					else memory.draft = { key: row.key, name: row.name, digest: row.digest, index, field: editing, text: editor.words() };
				}
				result = { changed, reason, batch }; done();
			};
			close = () => finish(zh ? "已中止" : "Stopped");
			signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) queueMicrotask(close);
			let lastKey = -Infinity;
			const refresh = async (batch?: Marks) => {
				if (settled) return;
				const no = d.stopped(); if (no) return finish(no);
				if (failedSince !== undefined && d.now() - failedSince >= 60_000) return finish(offline);
				if (failedSince === undefined && d.now() - active >= quiet) return finish(zh ? "十分鐘沒有按鍵" : "Idle for ten minutes");
				if (batch) { pendingSend = batch; tui.requestRender(); }
				if (checking) return;
				checking = true;
				try {
					const next = await d.refresh(); if (settled) return;
					failedSince = undefined;
					if (next.waits.auto || next.round?.state === "night") return finish(zh ? "自動模式已開啟" : "Auto mode started");
					if (snapshot.round?.id !== next.round?.id || snapshot.round?.state !== next.round?.state) return finish(zh ? "本輪已結束或換輪" : "The round ended or changed");
					// An Enter can join this look. Validate the marks before accepting it, even for a dedicated final look.
					const shown = versions(list); update(next);
					if (waiting && (locked || waiting.on !== actsOn(waiting.data))) {
						stopKey(); waiting = undefined;
						if (!locked) hint = renewed;
					}
					if (pendingSend && confirm === pendingSend && drawn && !d.stopped() && !signal.aborted) return finish(undefined, pendingSend);
					if (!confirm && versions(list) !== shown) drawn = false;
				} catch {
					if (!settled) failedSince ??= d.now();
				} finally { checking = false; pendingSend = undefined; if (!settled) tui.requestRender(); }
			};
			stop = d.every(() => void refresh(), 2000);
			const accent = (s: string) => theme.fg("accent", s), dim = (s: string) => theme.fg("dim", s);
			const edit = (type: "note" | "text") => {
				editor = sheetField(new Editor(tui, { borderColor: accent, selectList: { selectedText: accent, selectedPrefix: accent, description: dim, scrollInfo: dim, noMatch: dim } }), type, zh);
				detail!.editing = type; editor.view.focused = focused;
				const prev = marks.get(current()!.key)?.answer;
				if (prev && "replies" in prev) editor.set(prev.replies[0][type] ?? "");
			};
			const draft = memory.draft;
			if (draft) {
				const i = list.findIndex(r => r.key === draft.key && r.digest === draft.digest);
				if (i >= 0) {
					at = i; const row = list[i]!;
					detail = { row, index: draft.index, options: choices(row), follow: true, scroll: 0 };
					edit(draft.field); editor!.set(draft.text);
				} else {
					hint = zh ? "草稿所屬的卡片已變更或關閉，未套用" : "Draft not applied: card changed or closed";
					d.showDraft(draft.name, draft.text);
				}
				memory.draft = undefined;
			}
			// `waited`: pressed on a frame that showed its cards, which have not changed since.
			const key = (data: string, waited = false) => {
				const r = detail?.row ?? current(), back = matchesKey(data, "escape"), enter = matchesKey(data, "enter"), step = matchesKey(data, "down") ? 1 : matchesKey(data, "up") ? -1 : 0;
				if (confirm) {
					if (back) return finish(left);
					// Nobody asked for a sheet the agent opened, so he may still be typing for elsewhere, and a sentence can hold an `s` and an Enter with any pause between. Only an arrow is never part of a text.
					if (d.tool && step) { if (drawn && sendRow !== step > 0 && (step < 0 || lastKey - confirmAt >= 1000)) { sendRow = step > 0; pendingSend = undefined; drawn = false; } return; }
					if (enter && !drawn) return;
					const early = enter && lastKey - confirmAt < 1000;
					if (early) { locked = true; unlocking = false; hint = zh ? "太快，沒有送出。請看過張數再送" : "Too soon, nothing sent. Read the counts first"; }
					if (!enter || early || (d.tool && !sendRow)) { confirm = undefined; drawn = false; }
					else if (failedSince === undefined) void refresh(confirm);
					return;
				}
				if (detail && r) {
					const o = detail.options[detail.index]!;
					if (detail.editing && editor) {
						if (back) {
							if (detail.closed) { if (editor.words()) d.showDraft(r.name, editor.words()); detail = undefined; drawn = false; }
							else detail.editing = undefined;
							editor = undefined; return;
						}
						if (step) return editor.view.handleInput(data);
						if (enter) {
							if (detail.closed || failedSince !== undefined) return;
							if (!editor.valid()) return;
							const text = editor.words();
							if (detail.editing === "note") mark(r, `${o.label} + ${text}`, { replies: [{ choices: [o.index!], note: text }] });
							else mark(r, text, { replies: [{ text }] });
							detail = undefined; editor = undefined; drawn = false;
						} else editor.input(data);
						return;
					}
					if (back) { detail = undefined; drawn = false; }
					else if (step) { detail.index = Math.max(0, Math.min(detail.options.length - 1, detail.index + step)); detail.follow = true; drawn = false; }
					else if (matchesKey(data, "pageUp") || matchesKey(data, "pageDown")) { detail.follow = false; detail.scroll += (matchesKey(data, "pageUp") ? -1 : 1) * Math.max(1, Math.floor(tui.terminal.rows / 2)); }
					else if ((enter || matchesKey(data, "n")) && (!drawn || detail.unseen !== undefined)) {
						if (detail.unseen !== undefined) { detail.scroll = detail.unseen; detail.follow = false; }
					} else if (o.index !== undefined && matchesKey(data, "n")) edit("note");
					else if (enter) { if (o.answer) { mark(r, o.label, o.answer); detail = undefined; drawn = false; } else edit("text"); }
					return;
				}
				if (back) return finish(left);
				if (!r || (!drawn && !step && !waited)) return;
				hint = "";
				if (step) { at = Math.max(0, Math.min(list.length - 1, at + step)); drawn = false; }
				else if (enter || (matchesKey(data, "space") && r.wait && !marks.has(r.key))) {
					detail = { row: r, options: choices(r), index: 0, scroll: 0, follow: false }; drawn = false;
				} else if (matchesKey(data, "space")) { if (!unmark(r.key)) recommend(r); }
				else if (data === "A" || matchesKey(data, "shift+a")) list.forEach(recommend);
				else if (matchesKey(data, "a")) list.filter(x => x.group === r.group).forEach(recommend);
				else if (matchesKey(data, "s") && marks.size) { confirm = new Map(marks); sendRow = false; confirmAt = 0; drawn = false; }
			};
			return {
				get focused() { return focused; }, set focused(v: boolean) { focused = v; if (editor) editor.view.focused = v; },
				invalidate: () => editor?.view.invalidate(),
				handleInput(data) {
					if (settled || signal.aborted || isKeyRelease(data)) return;
					const no = d.stopped(); if (no) return finish(no);
					active = d.now(); stopKey(); waiting = undefined;
					const repeat = isKeyRepeat(data), arrow = matchesKey(data, "up") || matchesKey(data, "down");
					const adjacent = active - lastKey < 30, burst = adjacent || (data.length > 1 && !parseKey(data));
					lastKey = active;
					// Only a run of arrows can unlock, and none that began before the lock. Text on either edge of the same burst keeps the gate shut.
					if (!adjacent) unlocking = false;
					if (locked || unlocking) {
						if (matchesKey(data, "escape")) return finish(left);
						if (!arrow || (locked && (adjacent || repeat))) {
							locked = true; unlocking = false; tui.requestRender(); return;
						}
						locked = false; unlocking = true;
					}
					if (detail?.editing) {
						if (!repeat || matchesKey(data, "backspace") || matchesKey(data, "left") || matchesKey(data, "right")) key(data);
					} else if ((repeat || burst) && (!arrow || confirm)) {
						if (confirm && !(d.tool && arrow)) { confirm = undefined; drawn = false; }
					} else if (drawn && (confirm ? matchesKey(data, "enter") : !detail && (matchesKey(data, "space") || matchesKey(data, "a") || matchesKey(data, "shift+a") || data === "A"))) {
						// Wait for the trailing edge too: the first key of a burst must not act on its own.
						waiting = { data, on: actsOn(data) };
						stopKey = d.every(() => {
							if (d.now() - lastKey < 30) return;
							const on = waiting?.on; stopKey(); waiting = undefined; if (settled || signal.aborted) return;
							if (on !== actsOn(data)) { hint = renewed; return tui.requestRender(); } // a card was painted since
							const why = d.stopped(); if (why) return finish(why);
							key(data, true); if (!settled) tui.requestRender();
						}, 30);
					} else key(data);
					if (!settled) tui.requestRender();
				},
				render(width) {
					drawn = true;
					const cols = Math.max(1, width), height = Math.max(1, tui.terminal.rows - 1 - Number(failedSince !== undefined) - Number(locked)), cut = (s: string, n = cols) => truncateToWidth(s, Math.max(1, n));
					const wrap = (s: string) => wrapTextWithAnsi(s, Math.max(2, cols)).map(l => cut(l));
					const frame = (title: string, body: string[], keys: string) => {
						const lines = [accent(cut(title)), ...body, ...wrap(keys).map(dim)].slice(-height);
						if (failedSince !== undefined) lines.push(accent(cut(offline)));
						if (locked) lines.push(accent(cut(zh ? "按 ↑ 或 ↓ 開始作答，Esc 先關閉" : "Press ↑ or ↓ to begin; Esc closes")));
						return lines.slice(-Math.max(1, tui.terminal.rows - 1));
					};
					const more = (above: number, below: number, unit: string) => {
						const n = (count: number) => zh ? `${count} ${unit}` : `${count} more`;
						return above || below ? [dim(cut([...(above ? [`↑ ${n(above)}`] : []), ...(below ? [`↓ ${n(below)}`] : [])].join(" / ")))] : [];
					};
					if (confirm) {
						const [title, ...rest] = counts();
						const picks = zh ? ["回到清單", `送出這 ${confirm.size} 張`] : ["Back to the list", `Send (${confirm.size})`];
						const body = [...rest, ...(d.tool ? picks.map((s, i) => `${i === Number(sendRow) ? "❯" : " "} ${s}`) : [])].flatMap(wrap);
						const keys = pendingSend === confirm ? zh ? "檢查中" : "Checking…" : d.tool ? zh ? "↓ 移到「送出」，再按 Enter · Esc 離開不送" : "↓ to the send row, then Enter · Esc leave without sending" : zh ? "Enter 確認送出 · ← 修改 · Esc 離開不送" : "Enter confirm · ← edit · Esc leave without sending";
						if (visibleWidth(title!) > cols || 1 + body.length + wrap(keys).length > height) {
							drawn = false;
							return frame(zh ? "請放大終端機以核對張數" : "Enlarge the terminal to see all counts", [], zh ? "← 修改 · Esc 離開不送" : "← edit · Esc leave without sending");
						}
						confirmAt ||= d.now();
						return frame(title!, body, keys);
					}
					const r = detail?.row ?? current();
					if (detail && r) {
						const c = r.card, n = c?.need, prior = marks.get(r.key)?.answer;
						const lines = r.wait ? cardTitle(lang, false, r.wait.tower, r.wait.wait).split("\n") : [r.question, risks(r), `${zh ? "影響範圍" : "Where"}: ${placesText(n!.where)}`, `${zh ? "原因" : "Why"}: ${n!.why}`, `${zh ? "建議理由" : "Because"}: ${n!.because}`, `${zh ? "復原" : "Undo"}: ${n!.undo || (zh ? "不能復原" : "irreversible")}`, `${zh ? "未答" : "If unanswered"}: ${n!.without}`];
						const body = lines.flatMap(l => wrap(plain(l))), starts: number[] = [];
						if (prior) body.push(...wrap(`${zh ? "已勾選" : "Marked"}: ${plain(marks.get(r.key)!.label)}`));
						for (const [i, o] of detail.options.entries()) { starts.push(body.length); body.push(...wrap(`${i === detail.index ? "❯" : " "} ${plain(o.label)}`)); }
						const opt = detail.options[detail.index]!, note = opt.index !== undefined;
						const keys = detail.closed ? zh ? "這張卡已回答或撤回，未送出。可複製文字 · Esc 返回" : "Already answered or withdrawn. Not sent. Copy your text · Esc back" : detail.editing ? zh ? "Enter 勾選 · Shift+Enter 換行 · ←→ 移動 · Backspace 刪字 · Esc 放棄編輯" : "Enter mark · Shift+Enter newline · ←→ move · Backspace erase · Esc discard edit" : zh ? `↑↓ 選擇 · Enter 勾選${note ? " · n 加條件" : ""} · PgUp/PgDn 捲動 · Esc 返回` : `↑↓ pick · Enter mark${note ? " · n add condition" : ""} · PgUp/PgDn scroll · Esc back`;
						const field = editor ? [...editor.view.render(Math.max(3, cols)).map(s => cut(s)), ...wrap(editor.status())] : [];
						const room = Math.max(1, height - wrap(keys).length - 2 - field.length);
						if (detail.follow) detail.scroll = Math.min(starts[detail.index]!, Math.max(detail.scroll, (starts[detail.index + 1] ?? body.length) - room));
						detail.scroll = Math.max(0, Math.min(detail.scroll, body.length - room));
						const end = Math.min(body.length, detail.scroll + room);
						if (!detail.editing) {
							if (detail.width !== cols) { detail.width = cols; detail.shown = new Set(); }
							const first = starts[0]!, fits = height >= wrap(keys).length + 3;
							if (fits) for (let i = Math.max(first, detail.scroll); i < end; i++) detail.shown!.add(i);
							let missing = first; while (detail.shown!.has(missing)) missing++;
							detail.unseen = missing < body.length ? missing : undefined;
						}
						const title = detail.editing ? detail.editing === "note" ? `${zh ? "條件" : "Condition"}: ${opt.label}` : zh ? "自己寫" : "Your answer" : `${r.name} · ${r.label}${c ? ` · ${c.asker.name}` : ""}`;
						return frame(plain(title), [...body.slice(detail.scroll, end), ...more(detail.scroll, body.length - end, "行"), ...field], keys);
					}
					const actions = zh ? "↑↓ 移動 · 空白 勾選 · 曾顯示的建議：a 本組 · A 全部" : "↑↓ move · Space mark · Shown recommendations: a group · A all";
					const submit = zh ? "Enter 看內容或改答案 · s 送出 · Esc 離開" : "Enter view/edit · s send · Esc leave";
					const keys = [actions, submit].join(visibleWidth(`${actions} · ${submit}`) > cols ? "\n" : " · ");
					const spaceLeft = height - wrap(keys).length - 2 - Number(!!hint);
					if (spaceLeft < 1) { drawn = false; return frame("", [], zh ? "請放大終端機 · Esc 離開" : "Enlarge the terminal · Esc leave"); }
					const room = spaceLeft, line = lineOf(list, at);
					top = Math.min(line, Math.max(top, line - room + 1));
					const body: string[] = Array(Math.max(0, -top)).fill(""), sizes = new Map<string, number>();
					for (const item of list) sizes.set(item.group, (sizes.get(item.group) ?? 0) + 1);
					let pos = 0, above = 0, visible = 0;
					for (const [i, item] of list.entries()) {
						if (item.group !== list[i - 1]?.group && pos++ >= top) body.push(accent(cut(`${plain(item.label)}（${sizes.get(item.group)}）`)));
						if (pos++ < top) { above++; continue; }
						if (body.length >= room) break;
						visible++;
						const m = marks.get(item.key), tag = `${i === at ? "❯" : " "} ${m ? "✓" : "·"} ${plain(item.name)} `, flags = risks(item);
						const answer = m?.label ?? (item.card ? choices(item)[0]!.label : zh ? "逐張選擇" : "choose individually"), available = cols - visibleWidth(tag + flags + " →  ");
						if (available >= 8) seen.set(item.key, item.digest);
						const space = Math.floor(available * .53), q = cut(plain(item.question), space), label = cut(plain(answer), available - space);
						const pad = (text: string, width: number) => text + " ".repeat(Math.max(0, width - visibleWidth(text)));
						body.push(cut(`${tag}${pad(q, space)} → ${pad(label, available - space)} ${flags}`));
					}
					if (!list.length) body.push(cut(zh ? "目前沒有待決卡片" : "No open cards"));
					return frame(sheetTitle(snapshot, zh), [...body.slice(0, room), ...more(above, list.length - above - visible, "張"), ...(hint ? [cut(plain(hint))] : [])], keys);
				},
			};
		}, mount);
	} finally { d.blocked(false, mount.blocked.message); stopKey(); stop(); signal.removeEventListener("abort", abort); }
	return result;
}
