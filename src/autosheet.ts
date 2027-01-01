import { randomUUID } from "node:crypto";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, isKeyRepeat, matchesKey, parseKey } from "@earendil-works/pi-tui";
import { askEditor, AskPage, digitOf, drawAsk, movesInText, stepOf, tabOf, typeLabel, type Review } from "./asklook.ts";
import { clock } from "./autostate.ts";
import { sheetField } from "./sheetfield.ts";
import type { Locale } from "./locale.ts";
import { digestOf, type Reply } from "./owners.ts";
import type { AskRecord } from "./server/askstore.ts";
import type { Round } from "./server/autoround.ts";
import { placesText, TOUCHES } from "./server/needcard.ts";
import { actsOf, cardTitle, type Listed, pending } from "./waitview.ts";

// The sheet owns the only route from a key to an answer. In particular neither the tool's arguments nor a list refresh can add to a selection.
export interface Snapshot { round?: Round; asked?: number; reported?: number; cards: AskRecord[]; waits: Listed }
interface Row {
	key: string; digest: string; name: string; question: string; group: string; label: string;
	card?: AskRecord; wait?: Listed["rows"][number];
}
export interface Mark {
	name: string; digest: string; answerId: string; label: string;
	/** `wait`: own words on a wait card, which go as its reply (waitcmd.ts) and not as a need card's answer. */
	answer: { replies: [Reply]; wait?: { workspace: string; id: string; head?: true } } | { cancel: true } | { workspace: string; press: Record<string, unknown> };
}
export type Marks = Map<string, Mark>;
const reply = (m?: Mark) => m && "replies" in m.answer ? m.answer.replies[0] : undefined;
/** What he typed himself inside a mark. */
export const wordsOf = (m: Mark) => [reply(m)?.text, reply(m)?.note].filter(Boolean).join("\n");
const risk = { production: "正式區", delete: "刪除", access: "權限", money: "花錢", outside: "對外" };
const english = { production: "production", delete: "delete", access: "access", money: "money", outside: "external" };
const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, " ");
const project = (r: AskRecord) => r.asker.workspaceLabel || r.asker.workspace || r.asker.name;
/** A wait card he still has to answer. One he replied to is its tower's to resolve, as `/boss wait` passes it by. */
const waiting = (w: Listed["rows"][number]["wait"]) => pending(w) && (w.state !== "answered" || !!w.press);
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
		if (!waiting(wait)) continue;
		// Bind the press to the server's exact row, before the terminal's second cleaning pass.
		const digest = digestOf([tower.waits.find(w => w.id === wait.id)]);
		result.push({ key: `wait:${tower.workspace}/${wait.id}`, digest, name: `${wait.id} [${tower.label}]`, question: wait.card?.do ?? wait.text, wait: row, group: "wait", label: zh ? "原有等待卡" : "Wait cards" });
	}
	return result;
}
export const openCount = (s: Snapshot) => s.cards.filter(c => c.state === "open").length + s.waits.rows.filter(r => waiting(r.wait)).length;
export function sheetTitle(s: Snapshot, zh: boolean, status = false): string {
	const current = s.round?.state === "collecting", target = current && s.round?.until, count = openCount(s);
	return [zh ? "今晚" : "Tonight", ...(!status && target ? [`${zh ? "做到" : "until"} ${clock(target)}`] : []), ...(current ? [`${s.reported ?? 0}/${s.asked ?? 0} ${zh ? "已回" : "reported"}`] : []), zh ? `${count} 張待決` : `${count} open`, ...(status ? ["/boss auto ask"] : [])].join(" · ");
}
interface Option { label: string; description?: string; answer?: Mark["answer"]; index?: number; clear?: boolean }
interface Draft { key: string; name: string; digest: string; index: number; field: "note" | "text"; text: string }
export interface SheetMemory {
	marks: Marks;
	draft?: Draft; // editor that was still open on exit
	drafts: Map<string, Draft>; // unfinished inline answers and notes on other tabs
}
interface Screen {
	/** Whether a paired device typed into this sheet. */
	typed(): Promise<boolean>;
	memory: SheetMemory; tool: boolean; lang: Locale; ui: Pick<ExtensionContext["ui"], "custom">; first: Snapshot;
	blocked(active: boolean, label: string): void;
	showDraft(name: string, text: string): void;
	/** The cards this sheet may show; `first` and `refresh` hold no others. Marks and drafts of the rest stay as they are and are not sent. */ only?: ReadonlySet<string>;
	signal: AbortSignal; stopped(): string | undefined; now(): number;
	every(fn: () => void, ms: number): () => void; refresh(): Promise<Snapshot>;
}
export interface End { batch?: Marks; reason?: string; changed: string[] }
const quiet = 10 * 60_000;
const versions = (items: Row[]) => items.map(r => `${r.key} ${r.digest}`).join("\n");
/** What the own-words field of a secret card is for: the secret itself is entered by the card's own steps. */
const secretNote = (r: Row, zh: boolean) => r.wait?.wait.card?.type !== "secret" ? undefined : zh ? "只寫訊息，不要貼密鑰" : "A message only. Do not paste the secret";
function choices(r: Row, lang: Locale): Option[] {
	const zh = lang === "zh-TW";
	if (r.wait) {
		const { wait, tower } = r.wait;
		const presses = actsOf(lang, false, tower, wait, { ask: true }).flatMap<Option>(({ label, act }) => {
			const press = act.kind === "press" ? act.json : act.kind === "skip" ? { op: "press", id: wait.id, act: "decline" } : undefined;
			if (!press) return [];
			const choice = press.act === "choose" ? wait.card?.options?.[Number(press.option)] : undefined;
			return [{ label: choice?.label ?? label, description: choice?.then, answer: { workspace: tower.workspace, press } }];
		});
		// His own words stand before the decline, as on a need card.
		const decline = presses.findIndex(o => o.answer && "press" in o.answer && o.answer.press.act === "decline");
		presses.splice(decline < 0 ? presses.length : decline, 0, { label: typeLabel(lang), description: secretNote(r, zh) });
		return presses;
	}
	const c = r.card!, n = c.need!, options = c.questions![0].options;
	const order = [n.recommend, ...options.map((_, i) => i).filter(i => i !== n.recommend)];
	const picks = order.map((index): Option => ({ index, label: options[index] + (index !== n.recommend ? "" : zh ? "（建議）" : " (Recommended)"), answer: { replies: [{ choices: [index] }] } }));
	return [...picks, { label: typeLabel(lang) }, { label: zh ? "拒絕" : "Decline", answer: { cancel: true } }];
}
function context(r: Row, lang: Locale) {
	const zh = lang === "zh-TW", kinds = zh ? risk : english;
	if (r.wait) {
		const { tower, wait } = r.wait;
		return cardTitle(lang, false, tower, wait.card ? { ...wait, card: { ...wait.card, options: [] } } : wait).split("\n").slice(1);
	}
	const n = r.card!.need!, undo = n.undo === false ? zh ? "不能復原" : "irreversible" : `${zh ? "可復原" : "reversible"}: ${n.undo}`;
	return [`${zh ? "原因" : "Why"}: ${n.why}`, `${zh ? "影響範圍" : "Where"}: ${placesText(n.where, lang)}`,
		[...n.touches.map(k => kinds[k]), undo].join(" · "), `${zh ? "建議理由" : "Because"}: ${n.because}`, `${zh ? "未答" : "If unanswered"}: ${n.without}`];
}
function reviewOf(list: Row[], batch: Marks, zh: boolean, unfinished: Draft[]) {
	const picked = list.filter(r => batch.has(r.key)), many = (test: (r: Row) => boolean) => picked.filter(test).length, kinds = zh ? risk : english;
	const declined = many(r => { const a = batch.get(r.key)!.answer; return "cancel" in a || ("press" in a && a.press.act === "decline"); });
	const counts = [TOUCHES.map(k => `${kinds[k]} ${many(r => !!r.card?.need?.touches.includes(k))}`).join(zh ? "、" : ", "),
		`${zh ? "其餘" : "Other"} ${many(r => r.card?.need?.touches.length === 0)} · ${zh ? "等待卡" : "Wait cards"} ${many(r => !!r.wait)} · ${zh ? "不能復原" : "Irreversible"} ${many(r => r.card?.need?.undo === false)} · ${zh ? "拒絕" : "Declined"} ${declined}`];
	const open = list.length - picked.length;
	const prompt = zh ? `送出 ${picked.length} 張 · ${open} 張未答，繼續保留。各項可重複計算。` : `Send ${picked.length} answers · ${open} unanswered stay open. Categories can overlap.`;
	const review = picked.map((r, i): Review => {
		const m = batch.get(r.key)!, note = reply(m)?.note;
		return { group: picked[i - 1]?.group === r.group ? undefined : plain(r.label), label: plain(`${r.name} · ${r.question}`), answer: plain(m.label), note: note && plain(note) };
	});
	const held = new Set(unfinished.map(d => d.key)).size;
	if (held) counts.push(zh ? `${held} 張有未完成的草稿，草稿不會送出` : `${held} cards with unfinished drafts. Drafts will not be sent.`);
	const drafts = unfinished.map(d => `${d.name} · ${zh ? "草稿不會送出" : "Draft not sent"}: ${plain(d.text)}`);
	return { review, counts, prompt, drafts };
}

export async function drawSheet(d: Screen): Promise<End> {
	const { memory, lang, signal } = d, { marks, drafts } = memory, zh = lang === "zh-TW", left = zh ? "已離開" : "Closed";
	const changed: string[] = [], seen = new Map<string, string>(), mine = (key: string) => d.only?.has(key) ?? true;
	const aside = memory.draft;
	if (aside && !mine(aside.key)) (drafts.set(aside.field === "text" ? `text:${aside.key}` : `note:${aside.index}:${aside.key}`, aside), memory.draft = undefined);
	let snapshot = d.first, list = rows(snapshot, zh), at = 0, hint = "", index = 0;
	let collapsed = false, drawn = false;
	let confirm: Marks | undefined, read: number | undefined, pendingSend: Marks | undefined;
	// The question under the cursor after it was answered or withdrawn elsewhere: no other card may take its place.
	let gone: Row | undefined, previous: { row: Row | undefined; at: number } = { row: undefined, at: 0 };
	let page = new AskPage(), widthSeen = 0, shown = new Set<number>(), unseen: number | undefined;
	let edit: { field: Draft["field"]; row: Row; editor: ReturnType<typeof sheetField>; closed?: boolean; reading?: boolean } | undefined;
	const current = () => edit?.row ?? gone ?? list[at];
	const optionsOf = (r: Row) => [...choices(r, lang), ...(marks.has(r.key) ? [{ label: zh ? "清除答案，保留問題" : "Clear answer and leave open", clear: true } as Option] : [])];
	const selected = (r: Row, o: Option) => {
		const m = marks.get(r.key);
		if (!m || o.clear) return false;
		if (o.index !== undefined) return reply(m)?.choices?.[0] === o.index;
		if (!o.answer) return reply(m)?.text !== undefined;
		return JSON.stringify(o.answer) === JSON.stringify(m.answer);
	};
	/** An option by its own words: a new recommendation changes its label and its row. */
	const nameOf = (r: Row, o?: Option) => o?.index === undefined ? o?.label : r.card!.questions![0].options[o.index];
	const visit = (to: number) => {
		if (!confirm) previous = { row: gone ?? list[at], at };
		at = to; gone = undefined; pendingSend = undefined; read = undefined; drawn = false;
		confirm = list.length && at === list.length ? new Map([...marks].filter(([key]) => mine(key))) : undefined;
		const r = list[at]; index = r ? Math.max(0, optionsOf(r).findIndex(o => selected(r, o))) : 0;
		page = new AskPage(); shown = new Set(); unseen = 0; // Arrows can reach the editor before the first card paint.
	};
	const clamp = (i: number) => Math.max(0, Math.min(i, list.length - 1));
	/** To this question wherever it is now; if it is no longer open, to what it was, never to the card now in its place. */
	const goTo = (row: Row | undefined, position: number) => {
		const i = list.findIndex(r => r.key === row?.key);
		visit(i >= 0 ? i : clamp(position));
		if (i < 0 && row) (gone = row, at = Math.min(position, list.length));
	};
	const backToCard = () => goTo(previous.row, previous.at);
	const lose = (key: string) => { const m = marks.get(key), words = m && wordsOf(m); if (words) d.showDraft(m.name, words); };
	const removeDraft = (id: string, keepWords: boolean) => {
		const draft = drafts.get(id); if (draft && keepWords) d.showDraft(draft.name, draft.text);
		drafts.delete(id);
	};
	/** Whether `n` on this row writes a note: a decline carries none, so there it opens his own words, which answer the card instead. */
	const takesNote = (r: Row, o: Option | undefined) => !!r.card && !!o && !(o.answer && "cancel" in o.answer) && (o.index !== undefined || selected(r, o));
	// A note belongs to a displayed option of one digest, never to whichever row is chosen next.
	const draftId = (r: Row, field: Draft["field"], i = index) => field === "text" ? `text:${r.key}` : `note:${i}:${r.key}`;
	const unfinished = () => [...drafts.values()].filter(d => mine(d.key) && d.text.trim());
	const mark = (r: Row, label: string, answer: Mark["answer"], edited?: Draft["field"]) => {
		const old = reply(marks.get(r.key)), next = "replies" in answer ? answer.replies[0] : undefined;
		if ((old?.text && edited !== "text" && old.text !== next?.text) || (old?.note && edited !== "note" && old.note !== next?.note)) lose(r.key);
		marks.set(r.key, { name: r.name, digest: r.digest, answerId: randomUUID(), label, answer });
	};
	const pick = (r: Row, o: Option) => {
		if (o.answer && "cancel" in o.answer) {
			const prior = reply(marks.get(r.key));
			if (prior?.note) {
				const i = optionsOf(r).findIndex(option => selected(r, option));
				drafts.set(draftId(r, "note", i), { key: r.key, digest: r.digest, name: r.name, field: "note", index: i, text: prior.note });
			}
			return mark(r, o.label, o.answer, "note");
		}
		if (o.index === undefined) return mark(r, o.label, o.answer!);
		const id = draftId(r, "note"), note = drafts.get(id)?.text ?? (selected(r, o) ? reply(marks.get(r.key))?.note : undefined);
		drafts.delete(id);
		mark(r, o.label, { replies: [{ choices: [o.index], ...(note?.trim() ? { note } : {}) }] });
	};
	const eligible = () => {
		const held = new Set(unfinished().map(d => d.key));
		return list.filter(r => r.card && seen.get(r.key) === r.digest && !marks.has(r.key) && !held.has(r.key));
	};
	const actsOn = () => confirm && versions(index === 2 ? eligible() : list.filter(r => confirm!.has(r.key)));
	const update = (s: Snapshot) => {
		const before = current(), chosen = !confirm && !gone && before ? nameOf(before, optionsOf(before)[index]) : undefined;
		const next = rows(s, zh), same = next.findIndex(r => r.key === before?.key), invalid: string[] = [];
		for (const [key, m] of marks) if (mine(key) && !next.some(r => r.key === key && r.digest === m.digest)) { lose(key); marks.delete(key); invalid.push(m.name); }
		for (const [id, draft] of drafts) if (mine(draft.key) && !next.some(r => r.key === draft.key && r.digest === draft.digest)) removeDraft(id, true);
		const wasReview = !!confirm;
		const moved = !confirm && !edit?.closed && (before ? before !== gone && before.digest !== next[same]?.digest : next.length > 0);
		if (moved && before && !invalid.includes(before.name)) invalid.push(before.name);
		list = next; snapshot = s;
		if (wasReview) {
			if (invalid.length) goTo(previous.row, previous.at);
			else at = list.length;
		} else if (same >= 0) {
			at = same;
			// On a changed card the cursor keeps his option, or stands on none: never on one he did not go to.
			if (!edit) { if (moved || gone) { visit(same); index = chosen === undefined ? -1 : optionsOf(next[same]).findIndex(o => nameOf(next[same], o) === chosen); } }
			else { gone = undefined; if (moved) edit.closed = true; }
		} else if (before) {
			gone = before; at = Math.min(at, list.length);
			if (edit) edit.closed = true;
		} else if (next.length) visit(0);
		if (invalid.length) {
			hint = `${invalid.join(", ")}: ${zh ? "已變更或關閉，未勾選" : "changed or closed; unmarked"}`;
			changed.push(hint);
		}
	};
	update(snapshot); visit(at);
	let stop = () => {}, stopKey = () => {}, stopRead = () => {}, stopHeld = () => {}, close = () => {}, result: End = { changed, reason: left };
	const abort = () => close();
	const mount = { overlay: true, overlayOptions: { anchor: "bottom-center", width: "100%", maxHeight: "100%" }, blocked: { kind: "question", message: zh ? "今晚的決策清單" : "Tonight’s decisions" } } as const;
	d.blocked(true, mount.blocked.message);
	try {
		await d.ui.custom<void>((tui, theme, keys, done) => {
			let settled = false, checking = false, active = d.now(), focused = true;
			let failedSince: number | undefined, waiting: { on: string | undefined } | undefined;
			const renewed = zh ? "清單剛更新，請再按一次" : "The list just changed. Press the key again";
			const offline = zh ? "伺服器沒有回應，暫停送出" : "Server not responding. Sending paused";
			const saveDraft = (leaving: boolean) => {
				if (!edit) return;
				const { row, field, editor, closed } = edit, text = editor.words();
				const draft = { key: row.key, name: row.name, digest: row.digest, index, field, text };
				if (text.trim() && closed) d.showDraft(row.name, text);
				else if (text.trim() && leaving) memory.draft = draft;
				else if (text.trim() && (field === "note" || text !== reply(marks.get(row.key))?.text)) drafts.set(draftId(row, field), draft);
				edit = undefined;
			};
			const finish = (reason?: string, batch?: Marks) => {
				if (settled) return;
				settled = true; saveDraft(true);
				result = { changed, reason, batch }; done();
			};
			close = () => finish(zh ? "已中止" : "Stopped");
			signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) queueMicrotask(close);
			// The review begins on Back, and only a ↓ goes to Send: a sheet he did not open himself, or one a paired device typed into.
			let byArrow = d.tool;
			let lastKey = -Infinity, held: { data: string; lines: number } | undefined;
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
					const old = versions(list); update(next);
					if (waiting && waiting.on !== actsOn()) {
						stopKey(); waiting = undefined;
						if (!hint) hint = renewed;
					}
					const sends = () => pendingSend && confirm === pendingSend && drawn && !d.stopped() && !signal.aborted;
					if (sends()) {
						const far = !byArrow && await d.typed();
						if (settled) return;
						// His phone shows the screen later than it is drawn here, so its Enter may have been meant for the card before: from now on Send takes a ↓ first, as in a sheet he did not open.
						if (sends()) { if (!far) return finish(undefined, pendingSend); byArrow = true; index = 0; read = undefined; drawn = false; }
					}
					if (!confirm && versions(list) !== old) drawn = false;
				} catch {
					if (!settled) failedSince ??= d.now();
				} finally { checking = false; pendingSend = undefined; if (!settled) tui.requestRender(); }
			};
			stop = d.every(() => void refresh(), 2000);
			// How long he could read the counts, in ticks and not by the clock: while the process stands still he sees nothing new, but his keys wait.
			stopRead = d.every(() => { if (read !== undefined) read++; }, 100);
			const tooSoon = () => read === undefined || read < 10;
			const begin = (field: Draft["field"], value?: string) => {
				const row = current(), editor = sheetField(askEditor(tui, theme), field, zh), id = draftId(row, field);
				editor.view.focused = focused;
				const prior = reply(marks.get(row.key));
				const saved = field === "text" ? prior?.text : selected(row, optionsOf(row)[index]) ? prior?.note : undefined;
				editor.set(value ?? drafts.get(id)?.text ?? saved ?? "");
				drafts.delete(id); edit = { field, row, editor }; page.scroll = undefined;
			};
			const draft = memory.draft;
			if (draft) {
				const i = list.findIndex(r => r.key === draft.key && r.digest === draft.digest);
				if (i >= 0) { visit(i); index = draft.index; begin(draft.field, draft.text); }
				else {
					hint = zh ? "草稿所屬的卡片已變更或關閉，未套用" : "Draft not applied: card changed or closed";
					d.showDraft(draft.name, draft.text);
				}
				memory.draft = undefined;
			}
			const advance = () => {
				const remaining = (r: Row) => !marks.has(r.key);
				let next = list.findIndex((r, i) => i > at && remaining(r));
				if (next < 0) next = list.findIndex(remaining);
				visit(next < 0 ? list.length : next);
			};
			const reviewKey = (step: number, enter: boolean) => {
				const sendRow = Number(byArrow), backRow = 1 - sendRow;
				if (step) {
					if (!drawn) return;
					const next = byArrow && index === 2 && step < 0 ? backRow : (index + step + 3) % 3;
					// Only a fresh ↓ from Back after the counts were visible can select Send in such a sheet.
					if (byArrow && ((next === sendRow && tooSoon()) || (pendingSend && index === sendRow && step > 0))) return;
					index = next; hint = ""; pendingSend = undefined; drawn = false; return;
				}
				if (!enter || index === backRow) return backToCard();
				if (index === 2) {
					for (const r of eligible()) { const o = choices(r, lang)[0]; mark(r, o.label, o.answer!); }
					visit(list.length); return;
				}
				if (tooSoon()) {
					hint = zh ? "太快，沒有送出。請看過張數再送" : "Too soon, nothing sent. Read the counts first";
					read = undefined; drawn = false; return;
				}
				// The hint goes first: with "Checking…" under it the confirmation may no longer fit, and one that does not fit sends nothing.
				if (failedSince === undefined && confirm?.size) { hint = ""; void refresh(confirm); }
			};
			const confirmKey = (data: string) => !keys.matches?.(data, "tui.input.newLine") && (keys.matches?.(data, "tui.select.confirm") || keys.matches?.(data, "tui.input.submit") || matchesKey(data, "enter"));
			const canPress = (target: number) => {
				if (page.press(target, edit?.field === "note" ? undefined : unseen)) return true;
				if (edit?.field === "text" && unseen !== undefined) edit.reading = true;
				drawn = false; return false;
			};
			const key = (data: string, waited = false) => {
				const r = current(), back = matchesKey(data, "escape"), enter = confirmKey(data), step = stepOf(data), tab = tabOf(data);
				if (edit) {
					const { field, editor, closed } = edit;
					if (matchesKey(data, "tab") || matchesKey(data, "shift+tab")) return;
					if (closed && back) {
						const chosen = nameOf(r, optionsOf(r)[index]);
						saveDraft(false);
						if (gone) drawn = false;
						else { visit(clamp(at)); index = optionsOf(list[at]).findIndex(o => nameOf(list[at], o) === chosen); } // as `update` leaves it when no editor is open
						return;
					}
					// A note which cannot be applied must not trap Esc or become part of an answer.
					if (back && (field === "text" || failedSince !== undefined || !drawn || (editor.words().trim() && !editor.valid()))) return finish(left);
					if (enter || back) {
						if (closed || failedSince !== undefined || !drawn) return;
						const text = editor.words();
						if (!editor.valid() && !(field === "note" && !text.trim())) return;
						if (enter && !canPress(index)) return;
						if (field === "text") {
							const prior = reply(marks.get(r.key)), note = prior?.text ? prior.note : undefined;
							const w = r.wait, wait = w && { workspace: w.tower.workspace, id: w.wait.id, ...(w.tower.head ? { head: true as const } : {}) };
							mark(r, text, { replies: [{ text, ...(note ? { note } : {}) }], ...(wait ? { wait } : {}) }, "text"); edit = undefined; return advance();
						}
						const prior = marks.get(r.key), saved = reply(prior);
						if (prior && saved && selected(r, optionsOf(r)[index])) {
							const answer = saved.text ? { text: saved.text } : { choices: saved.choices };
							mark(r, prior.label, { replies: [{ ...answer, ...(text.trim() ? { note: text } : {}) }] }, "note"); edit = undefined;
						}
						else saveDraft(false);
						page.scroll = undefined; drawn = false; return;
					}
					if (step && (closed || field === "note" || movesInText(editor.view, step))) return editor.view.handleInput(data);
					if (!step) {
						page.scroll = undefined;
						if (matchesKey(data, "ctrl+u")) editor.set(""); else editor.input(data);
						return;
					}
					saveDraft(false);
				}
				if (back) return finish(left);
				if (gone) {
					// Nothing here can be chosen, and ↑ or ↓ may have been meant for its options: only a key that changes cards leaves it.
					if (tab) { hint = ""; visit(tab > 0 ? at : (at + list.length) % (list.length + 1)); }
					return;
				}
				if (!list.length) return;
				if (tab) { hint = ""; return visit((at + tab + list.length + 1) % (list.length + 1)); }
				if (!drawn && !step && !waited) return;
				if (confirm) { if (!enter || canPress(index)) reviewKey(step, enter); return; }
				hint = "";
				const options = optionsOf(r), digit = digitOf(data);
				if (step) {
					index = (Math.max(index, step < 0 ? 0 : -1) + step + options.length) % options.length; page.scroll = undefined; drawn = false;
					if (!options[index].answer && !options[index].clear) begin("text");
					return;
				}
				if (matchesKey(data, "n")) {
					// Always a field, on the first press: the row's note where it takes one, else the card's own words. Only the answer's Enter asks for the card's text to have been read.
					if (!page.fits) return;
					const o = options[index];
					if (takesNote(r, o)) return begin("note");
					index = options.findIndex(o => !o.answer && !o.clear); return begin("text");
				}
				if (!enter && !options[digit] || (digit < 0 && index < 0)) return;
				if (!canPress(digit >= 0 ? digit : index)) return;
				if (digit >= 0) index = digit;
				const o = options[index];
				if (o.clear) { lose(r.key); marks.delete(r.key); visit(at); return; }
				if (!o.answer) return begin("text");
				pick(r, o); advance();
			};
			const release = () => { const enter = held; stopHeld(); held = undefined; if (enter && !settled) key(enter.data); };
			return {
				get focused() { return focused; }, set focused(v: boolean) { focused = v; if (edit) edit.editor.view.focused = v; },
				invalidate: () => edit?.editor.view.invalidate(),
				handleInput(data) {
					if (settled || signal.aborted || isKeyRelease(data)) return;
					const no = d.stopped(); if (no) return finish(no);
					active = d.now(); stopKey(); waiting = undefined;
					if (held) {
						if (data === "\n") return; // the rest of a pasted line end
						if (confirmKey(data)) { held.lines++; return; }
						// Words right behind an Enter in an editor are the next line of a paste no terminal marked. Any other key lets the Enter through first.
						if (edit && /^[^\x00-\x08\x0a-\x1f\x7f]/.test(data)) {
							stopHeld(); edit.editor.input("\n".repeat(held.lines)); held = undefined;
							if (matchesKey(data, "tab")) { edit.editor.input("\t"); lastKey = active; return tui.requestRender(); } // that line is indented
						}
						else release();
						if (settled) return;
					}
					const repeat = isKeyRepeat(data), arrow = !!stepOf(data), enter = confirmKey(data);
					// pi hands a bracketed paste over as one event. Time between keys says nothing: a stalled process handles separate presses together.
					// Only where a wrong key could send, on the confirmation, do keys under 30 ms apart count as a burst too.
					const paste = data.length > 1 && !parseKey(data), burst = paste || (!!confirm && active - lastKey < 30);
					lastKey = active;
					if (matchesKey(data, "ctrl+]")) {
						collapsed = !collapsed; drawn = false; pendingSend = undefined; read = undefined;
						tui.requestRender(); return;
					}
					if (collapsed) { if (matchesKey(data, "escape")) finish(left); return; }
					if (confirm && (digitOf(data) >= 0 || matchesKey(data, "0"))) return;
					if (!edit && page.page(data)) { tui.requestRender(); return; }
					if (edit && !enter) {
						if (!repeat || matchesKey(data, "backspace") || matchesKey(data, "left") || matchesKey(data, "right")) key(data);
					} else if ((repeat || burst) && (!arrow || confirm)) {
						if (confirm && !(byArrow && arrow)) backToCard();
					} else if (edit) {
						held = { data, lines: 1 }; stopHeld = d.every(() => { release(); if (!settled) tui.requestRender(); }, 10);
					} else if (drawn && confirm && enter) {
						// The target must be visible both at the key and after the burst guard, even across a resize.
						if (!canPress(index)) return tui.requestRender();
						// Wait for the trailing edge too: the first key of a burst must not act on its own.
						waiting = { on: actsOn() };
						stopKey = d.every(() => {
							if (d.now() - lastKey < 30) return;
							const on = waiting?.on; stopKey(); waiting = undefined; if (settled || signal.aborted) return;
							if (on !== actsOn()) { hint = renewed; return tui.requestRender(); }
							const why = d.stopped(); if (why) return finish(why);
							key(data, true); if (!settled) tui.requestRender();
						}, 30);
					} else key(data);
					if (!settled) tui.requestRender();
				},
				render(width) {
					const warnings = [hint, failedSince !== undefined ? offline : ""].filter(Boolean);
					const tabs = list.map(r => ({ label: plain(r.name), answered: marks.has(r.key) }));
					const common = { lang, tabs: tabs.length ? tabs : undefined, at, index, submit: true, status: sheetTitle(snapshot, zh), warnings, collapsed };
					const height = Math.max(1, tui.terminal.rows - 1);
					if (confirm) {
						const actions = zh ? ["送出答案", "返回修改", `採用看過且未答的建議（${eligible().length} 張）`] : ["Submit answers", "Back to edit", `Use seen recommendations (${eligible().length})`];
						if (byArrow) [actions[0], actions[1]] = [actions[1], actions[0]];
						if (pendingSend) warnings.push(zh ? "檢查中" : "Checking…");
						const hint = byArrow ? zh ? "↓ 移到「送出答案」，再按 Enter · Esc 取消" : "↓ to Submit answers, then Enter · Esc to cancel" : undefined;
						const lines = drawAsk(theme, width, height, page, { ...common, ...reviewOf(list, confirm, zh, unfinished()), actions, hint });
						drawn = page.fits;
						if (drawn) read ??= 0; else read = undefined;
						return lines;
					}
					const r = current();
					if (gone && !edit) {
						drawn = false; tabs.splice(at, 0, { label: plain(gone.name), answered: false });
						warnings.push(zh ? "這張卡已回答、撤回或更換 · Tab 看下一張" : "This card was answered or withdrawn · Tab for the next");
						return drawAsk(theme, width, height, page, { ...common, tabs, question: plain(`${gone.label} · ${gone.name}　${gone.question}`), options: [] });
					}
					if (!r) { drawn = false; return drawAsk(theme, width, height, page, { ...common, question: zh ? "目前沒有待決卡片" : "No open cards", options: [] }); }
					const prior = reply(marks.get(r.key)), draft = drafts.get(`text:${r.key}`)?.text;
					const options = optionsOf(r).map(o => ({ label: plain(!o.answer && !o.clear ? draft ?? prior?.text ?? o.label : o.label),
						description: o.description && plain(o.description), confirmed: selected(r, o) && !(!o.answer && draft && draft !== prior?.text) }));
					const noteDraft = drafts.get(draftId(r, "note")), row = optionsOf(r)[index], secret = secretNote(r, zh);
					const noted = takesNote(r, row);
					if (edit) warnings.push(edit.editor.status());
					if (edit?.field === "text" && secret) warnings.push(secret);
					if (edit?.closed) warnings.push(zh ? "這張卡已回答或撤回，未送出。可複製文字 · Esc 返回" : "Already answered or withdrawn. Not sent. Copy your text · Esc back");
					const lines = drawAsk(theme, width, height, page, { ...common, question: plain(`${r.label} · ${r.name}${r.card ? ` · ${r.card.asker.name}` : ""}　${r.question}`),
						context: context(r, lang).map(plain), options, notes: noted || "own", note: prior?.note,
						noteDraft: noteDraft && plain(noteDraft.text),
						input: edit?.field === "text" ? edit.editor.view : undefined, noteEditor: edit?.field === "note" ? edit.editor.view : undefined });
					drawn = page.fits;
					// Keep the inline editor and cursor while Enter pages through missing context.
					if (drawn && (!edit || (edit.reading && unseen !== undefined))) {
						if (widthSeen !== width) { shown.clear(); widthSeen = width; }
						for (let i = Math.max(page.first, page.start + page.pinned); i < Math.min(page.last, page.end); i++) shown.add(i);
						let missing = page.first; while (shown.has(missing)) missing++;
						unseen = missing < page.last ? missing : undefined;
						if (unseen === undefined) seen.set(r.key, r.digest);
					}
					return lines;
				},
			};
		}, mount);
	} finally { d.blocked(false, mount.blocked.message); stopKey(); stopRead(); stopHeld(); stop(); signal.removeEventListener("abort", abort); }
	return result;
}
