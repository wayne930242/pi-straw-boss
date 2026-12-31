import type { Pending } from "../src/ask.ts";
import type { Mark } from "../src/netdata.ts";
import type { Shelf } from "../src/documents.ts";
import type { Item, Todo, Tool } from "../src/items.ts";
import type { Net, Queued, RunDialog, TowerService } from "../src/contracts/snapshot.ts";
import type { Monitor } from "../src/monitors.ts";
import { h, replay } from "./dom.ts";
import { createFollow, reach } from "./follow.ts";
import { readAnswered } from "./answered.ts"; import { docCards } from "./doccard.ts";
import { deliverToUnit } from "./blockanswer.ts";
import type { Away } from "./blocks.ts";
import { copyButton } from "./copy.ts";
import { mdBody } from "./mdbody.ts";
import { post } from "./post.ts";
import { onSelectionEnd, selectedIn, selectionEnds } from "./selection.ts";
import type { Post } from "./composer.ts";
import { peek, readBody, readLine, readOf } from "./readcard.ts";
import { m } from "./sentences.ts"; import { noun, roleName } from "./nouns.ts";
import { getLocale } from "./paraglide/runtime.js";
import { html, keyed } from "./render.ts"; import { ICON, kindIcon, senderRef } from "./icons.ts";
import { conversationDivider } from "./towermodel.ts";
import { bossTurn, eventTurn, heard, senderOf, type Turn } from "./towerturns.ts";
import { senderIn } from "./senders.ts";
import { inAde } from "./adelimits.ts";
import { answer, asking, stopped, toolRow } from "./adetalk.ts";
export { mountTail } from "./adetail.ts"; // in this chunk, which the session view loads

// The comms log of one session. The model is pure: items merge by entry id (a repeated one is ignored), tool results attach to their call by
// callId, a reset replaces everything, and at most 600 items stay mounted (the farthest page is dropped and fetched again on scroll).
// The view builds DOM with `h` and the markdown renderer only, never from markup strings, and loads older pages when the top comes into view.

export const CAP = 600;
export type ChangedFile = [path: string] | [path: string, added: number, removed: number];
/** Only the messages mounted in the conversation. A write has no diff to count. */
export function changedFiles(items: readonly Item[]): ChangedFile[] {
	const calls = new Map<string, string>(), files = new Map<string, ChangedFile>();
	for (const item of items) {
		for (const call of item.tools ?? []) if (call.name === "edit" || call.name === "write") calls.set(call.id, call.summary);
		const path = item.callId && calls.get(item.callId);
		if (!path || item.kind !== "result" || item.isError) continue;
		const old = files.get(path);
		files.set(path, !item.edits || old?.length === 1 ? [path] : [path, (old?.[1] ?? 0) + item.edits[0], (old?.[2] ?? 0) + item.edits[1]]);
	}
	return [...files.values()];
}
export interface Page { items: Item[]; before?: string }
export interface Delta { rebuild: boolean; added: Item[]; touched: string[]; dropped: string[]; front: boolean }

export function createChat(cap = CAP) {
	let items: Item[] = [], before: string | undefined, detached = false;
	const ids = new Set<string>(), results = new Map<string, Item>(), owner = new Map<string, string>();
	const forget = (gone: Item[]) => gone.forEach((it) => (ids.delete(it.id), it.tools?.forEach((t) => (owner.delete(t.id), results.delete(t.id)))));
	/** Takes the new items: results go to `results` (touching the call they answer), the rest are returned in order. */
	function take(list: Item[], touched: Set<string>) {
		const shown: Item[] = [];
		for (const it of list) {
			if (ids.has(it.id)) continue;
			ids.add(it.id);
			if (it.kind === "result" && it.callId) {
				results.set(it.callId, it);
				if (owner.has(it.callId)) touched.add(owner.get(it.callId)!);
			} else {
				it.tools?.forEach((t) => owner.set(t.id, it.id));
				shown.push(it);
			}
		}
		return shown;
	}
	const done = (d: Partial<Delta>): Delta => ({ rebuild: false, added: [], touched: [], dropped: [], front: false, ...d });
	return {
		get items() { return items; },
		get before() { return before; },
		get detached() { return detached; },
		result: (callId: string) => results.get(callId),
		reset(page: Page): Delta {
			[items, before, detached] = [[], page.before, false];
			ids.clear(), results.clear(), owner.clear();
			items = take(page.items, new Set());
			return done({ rebuild: true, added: items });
		},
		/** What the newest page adds when it only goes on from the mounted entries: it holds the last of them, and up to there the two agree. Undefined when it does not (another session, a branch move, a gap), or while the end is not mounted. */
		beyond(page: Item[]): Item[] | undefined {
			const result = (it: Item) => it.kind === "result" && Boolean(it.callId), shown = page.filter((it) => !result(it)), last = detached ? -1 : shown.findIndex((it) => it.id === items.at(-1)?.id), n = items.length - 1;
			if (last < 0 || last > n || shown.slice(0, last).some((it, i) => it.id !== items[n - last + i]!.id)) return undefined;
			const rest = new Set(shown.slice(last + 1));
			return page.filter((it) => result(it) || rest.has(it));
		},
		/** New items at the end. While the end is not mounted (an older page pushed it out) they are ignored; "latest" reloads. */
		append(list: Item[]): Delta {
			if (detached) return done({});
			const touched = new Set<string>(), added = take(list, touched);
			items.push(...added);
			const dropped = items.length > cap ? items.splice(0, items.length - cap) : [];
			forget(dropped);
			if (dropped.length) before = items[0]!.id;
			return done({ added, touched: [...touched], dropped: dropped.map((d) => d.id) });
		},
		/** An older page at the front; past the cap the newest items go and the chat is detached from the live end. */
		prepend(page: Page): Delta {
			const touched = new Set<string>(), added = take(page.items, touched);
			items.unshift(...added);
			before = page.before;
			const dropped = items.length > cap ? items.splice(cap) : [];
			forget(dropped);
			if (dropped.length) detached = true;
			return done({ added, touched: [...touched], dropped: dropped.map((d) => d.id), front: true });
		},
	};
}

export interface HistoryEvent { key: string; state?: string; successor?: string; base?: string; name?: string; role?: string; reset?: boolean; items?: Item[]; before?: string; header?: { id?: string; cwd?: string }; unreadable?: number; todos?: Todo[] | null; /** A tower's headless run: the message it writes now ("" when none; src/watch.ts). */ live?: string; /** The dialogs its runs wait on, on this computer's page only. */ dialogs?: RunDialog[] }
/** `post` stands in for the server's input API (composer.ts) in the dev fixture. */
/** `pic` is the URL of an entry's n-th image. */
export interface Data { older(before: string): Promise<Page>; latest(): Promise<Page>; entry(id: string): Promise<Item | undefined>; pic?(id: string, n: number): string; post?: Post }
export interface Who extends Shelf { key: string; name: string; role: string; mark: Mark; /** The head tower (its words are named for it). */ head?: boolean; note?: string; control?: boolean; ended?: boolean; pending?: Pending; queued?: Queued[]; monitors?: Monitor[]; service?: TowerService; /** A main's kind and the plan's graph (src/net.ts `Unit.duty`, `todo.graph`). */ duty?: string; /** It holds its project's lead seat (`Unit.lead`). */ lead?: true; command?: true; todo?: { graph?: string; done?: number; total?: number; now?: string } }
/** `docFor` opens the document a show_doc path names while its session lists it (doc.ts; `reason` is the call's), `false` when only its own computer can show it, or is undefined. */
export interface ChatDeps { /** `quiet` (Zen, docs/specs/2026-11-24-zen-f.md §3): the message under way is still ash text, with no "Writing now" tag, no caret, no motion, and no live region (a region that grows every 2 s would be read again and again). */ live?: "quiet"; who(): Who; link(name: string): HTMLAnchorElement | undefined; docFor?(path: string, reason?: string): (() => void) | false | undefined; /** The session route's log: for the head it shows the words only (docs/specs/2026-11-06-head-page-minimal.md). Zen's companion log leaves it out and shows the head's cards as before. */ page?: boolean; /** Whether the unit is a remote base's and its box takes no input now (unreachable or ended): its blocks cannot be submitted, with box_answer_blocked shown. Read at every answer and at `box()`. Without it the unit is local. */ away?(): boolean; /** The net, where a notice's sender (`name (id)`, towerturns.ts `senderOf`) is looked up (senders.ts): its role and kind give the notice its icon where the view draws senders. */ net?(): Net | undefined }
/** `reveal` opens the log at an entry (scrolled into view and lit), or with none at the newest entry. `log` is the scrolling log, a focus target. `docs` lets the show_doc cards see which of their documents are listed now. */
export interface Chat { files?(): ChangedFile[]; apply(event: HistoryEvent): void; reveal(at?: string): void; docs(): void; /** The unit's box may have come or gone (`ChatDeps.away`): the blocks drawn read it again. */ box(): void; /** The boss conversation's runs (src/server/runs.ts `LocalRunRow`): a divider opens each in the log, with how it ended once it has. */ runs(rows: ConversationRun[]): void; /** Draws the log again when the page went into ADE or left it. */ look(): void; /** Puts `el` after the last entry, inside what scrolls. */ tail(el: HTMLElement): void; /** The newest assistant entry, and whether the context was compacted after it or a message of his came; nothing while the log's end is not mounted. */ last(): { answer?: Item; compacted?: boolean; followed?: boolean }; log: HTMLElement }
export type ConversationRun = NonNullable<TowerService["localRuns"]>[number];

/** Who an assistant message is from, as its header says: the unit's role, since the page header already names the session. */
/** The chapter divider's reason in the page's language: by the server's code, the raw text only for a code this page does not know. */
export const chapterWhy = (code?: string, text?: string) => ({ first: m.head_why_first, new: m.head_why_new, size: m.head_why_size, unreadable: m.head_why_unreadable } as Record<string, (() => string) | undefined>)[code ?? ""]?.() ?? text ?? "";
export const speaker = (who: { role: string; head?: boolean }) => (who.head ? noun("head_tower") : roleName(who.role));
const clock = (at?: string) => (at ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : "");
const size = (n: number) => (n >= 1024 ? `${(n / 1024).toFixed(n >= 10240 ? 0 : 1)} KB` : `${n} B`);
const NOTICE: Record<string, () => string> = { intercom_message: m.notice_intercom, subagent_result: m.notice_result, subagent_ping: m.notice_ping, subagent_status: m.notice_status, "pi-loop-monitor": m.notice_monitor, "memory-context": m.notice_memory, "doc-review": m.notice_doc_review, "straw-tower": m.notice_tower, "straw-link": m.notice_straw_link };
/** `from` is a notice's sender, when the net names it: a view that draws senders (icons.ts `senderRef`) shows its icon instead of `name`'s. */
const icon = (name: string, duty?: string, from?: { role: string; duty?: string }) => {
	const span = html(`<span class="ava"><svg><use/></svg></span>`);
	const use = span.querySelector("use")!, role = kindIcon(name, duty) ?? ICON[name] ?? name;
	use.dataset.icon = role;
	if (from) use.dataset.sender = kindIcon(from.role, from.duty) ?? ICON[from.role] ?? from.role;
	use.setAttribute("href", senderRef(role, use.dataset.sender));
	return span;
};

/** Plain text with line breaks and autolinks (user messages are not markdown). */
function plain(text: string) {
	const out: (Node | string)[] = [];
	let at = 0;
	for (const m of text.matchAll(/https?:\/\/[^\s<>)\]]+/g)) {
		out.push(text.slice(at, m.index), h("a", { href: m[0], rel: "noopener noreferrer", target: "_blank" }, m[0]));
		at = m.index + m[0].length;
	}
	return [...out, text.slice(at)];
}

export function mountChat(root: HTMLElement, data: Data, { who, link, docFor, page, away, live: liveMode, net }: ChatDeps): Chat {
	let pendingQuiet = false; // the live text may clear before its assistant entry arrives
	const ade = () => page === true && inAde();
	let drawnAde = ade(), newest: HTMLElement | undefined;
	const model = createChat(), els = new Map<string, HTMLElement>(), opens = new Set<{ el: HTMLElement; draw(): void; shown?: boolean }>(); // a card the log dropped leaves it
	const docs = () => opens.forEach((o) => (o.el.isConnected ? ((o.shown = true), o.draw()) : o.shown && opens.delete(o)));
	const list = h("div", { class: "chat-list" }), top = h("div", { class: "chat-top" }), foot = h("div", { class: "chat-end" }), pill = h("button", { class: "chat-pill", type: "button", hidden: "" }), empty = h("p", { class: "chat-empty" }, m.no_transmissions());
	const scroller = h("div", { class: "chat-scroll", tabindex: "-1", "aria-label": m.comms_log() }, top, list, foot);
	root.replaceChildren(h("i", { class: "deco", "data-slot": "chat-edge", "aria-hidden": "true" }), scroller, h("i", { class: "deco", "data-slot": "chat-corner", "aria-hidden": "true" }), pill);
	const follow = createFollow();
	let loading = false, loaded = false, target: string | undefined, held: HTMLElement | undefined, release = 0, down = false, coast: ReturnType<typeof setTimeout> | undefined;
	// A finger on the log, a wheel or key moving it up, or the fling after them still coasting (no input and no scroll for 250 ms ends it), hold the log where the user put it: nothing pulls it to the bottom, and
	// when it ends a log still following lands there in one jump. A wheel down at the end holds nothing: the entry lands at once, so the tail of that fling has no new room to glide into.
	// Text selected in the log holds it too (selection.ts: a long press and its handles send no touch event), and so does the redraw of the message that holds it; both wait for the selection to end.
	const selecting = () => selectedIn(scroller), touching = () => down || coast !== undefined || selecting(), coasting = () => (clearTimeout(coast), (coast = setTimeout(() => ((coast = undefined), follow.pinned && !model.detached && !selecting() && toBottom()), 250)));
	const button = (label = follow.button(model.detached)) => (scroller.toggleAttribute("data-reading", !follow.pinned), (pill.hidden = !label), (pill.textContent = label ?? ""));
	const park = () => ((scroller.scrollTop = scroller.scrollHeight), follow.parked(scroller.scrollTop));
	const toBottom = () => (follow.jump(), (held = undefined), park(), button());
	/** Scrolls the anchor into view and lights it; older pages load first when it is not mounted. Gone from the history, the log opens at the end. */
	async function anchor(at: string) {
		loading = true;
		const found = await reach(model, data, at, (d) => change(d)).finally(() => (loading = false));
		const el = els.get(at);
		if (target !== at) return;
		if (!found || !el) return toBottom();
		follow.hold();
		held = el;
		el.scrollIntoView({ block: "center" });
		replay(el, "lit");
		// Entries near it take their real height as they render (content-visibility), so it is kept in view until the user scrolls.
		clearTimeout(release);
		release = window.setTimeout(() => ((held = undefined), el.classList.remove("lit")), 2000);
		button();
	}
	/** On a touch screen the log's box changed its height (the keyboard, a row over the message box) a moment ago, or did and nobody was told yet: what moves the log then is the layout, unless he has his hand on it or is in a field in it, which the browser brings into view. */
	let tall = 0, shook = 0;
	const inField = () => ((at) => Boolean(at) && at !== scroller && scroller.contains(at))(document.activeElement);
	const shaken = () => tall > 0 && !touching() && !inField() && matchMedia("(pointer: coarse)").matches && (scroller.clientHeight !== tall || performance.now() - shook < 400);
	const settle = () => (target ? void anchor(target) : toBottom());
	const fetchBody = (button: HTMLButtonElement, body: HTMLElement, id: string, pick: (it: Item) => string | undefined) => {
		button.disabled = true;
		void data.entry(id).then((full) => {
			const text = full && pick(full);
			if (text === undefined) return void (button.textContent = m.unavailable());
			body.textContent = text;
			button.remove();
		}, () => (button.textContent = m.unavailable()));
	};

	/** An entry's images as thumbnails, each opening the lightbox on it; one that cannot be read says so in its place. */
	function thumbs(id: string, count = 0) {
		if (!count || !data.pic) return null;
		const srcs = Array.from({ length: count }, (_, n) => data.pic!(id, n));
		return h("div", { class: "pics" }, ...srcs.map((src, n) => thumb(src, m.open_image({ n: n + 1 }), m.image_n({ n: n + 1 }), () => [srcs, n])));
	}
	function thumb(src: string, label: string, alt: string, shown: () => [srcs: string[], at: number]) {
		const img = h("img", { src, alt, loading: "lazy", decoding: "async" }), b = h("button", { type: "button", class: "pic", "aria-label": label }, img);
		img.addEventListener("error", () => b.replaceWith(h("em", { class: "pic-gone" }, m.image_unavailable())));
		b.addEventListener("click", () => void import("./lightbox.ts").then(({ lightbox }) => lightbox(...shown())));
		return b;
	}
	/** The pictures an entry's calls read, side by side under their names and stepped through together. `old`: the box it has already, whose pictures stay as they are when another result comes. */
	function gallery(it: Item, old?: HTMLElement | null) {
		const reads = data.pic ? (it.tools ?? []).flatMap((t) => {
			const r = t.name === "read" ? model.result(t.id) : undefined;
			return r?.images && !r.isError ? Array.from({ length: r.images }, (_, n) => ({ src: data.pic!(r.id, n), name: readOf(t).name })) : [];
		}) : [];
		if (!reads.length) return null;
		const box = old ?? h("div", { class: "pics reads" }), kids = () => [...box.children] as HTMLElement[], had = new Map(kids().map((el) => [el.dataset.src, el]));
		if (had.size === reads.length) return box;
		box.replaceChildren(...reads.map(({ src, name }, n) => {
			const kept = had.get(src), label = `${m.open_image({ n: n + 1 })}: ${name}`;
			if (kept) return kept.querySelector(".pic")?.setAttribute("aria-label", label), kept;
			const el = h("figure", null, thumb(src, label, name, () => ((all) => [all, all.indexOf(src)])(kids().map((k) => k.dataset.src!))), h("figcaption", { title: name }, name));
			el.dataset.src = src;
			return el;
		}));
		return box;
	}
	/** The calls drawn, by their cards: the result each was drawn with, its thumbnails, and whether it stood open by itself. */
	const calls = new WeakMap<Element, { r?: Item; pics: HTMLElement | null; open: boolean }>();
	/** A tool call of entry `of` as an action card: its state badge (running, done, failed), name, and one line; arguments (all of them on request) and result inside. */
	function action(t: NonNullable<Item["tools"]>[number], from: Item) {
		const of = from.id;
		const r = model.result(t.id);
		if (t.name === "read") return readAction(t, from, r);
		const body = h("pre", { class: "out" }, r?.text ?? ""), args = h("pre", { class: "args" }, t.args ?? ""), whole = t.cut ? h("button", { class: "more", type: "button" }, m.show_all_arguments()) : null;
		whole?.addEventListener("click", () => fetchBody(whole, args, of, (it) => ((x) => x && `${x.args ?? ""}${x.cut ? `\n${m.cut_at()}` : ""}`)(it.tools?.find((x) => x.id === t.id))));
		const more = r?.more ? h("button", { class: "more", type: "button" }, m.show_all({ size: size(r.bytes ?? 0) })) : null;
		more?.addEventListener("click", () => fetchBody(more, body, r!.id, (it) => it.text));
		// Open beside while the document is listed: the session shows it now, so the server serves it (a card whose document closed stays text). In ADE each document has a card of its own (doccard.ts).
		const show = t.name === "show_doc" ? docFor : undefined, shown = show && ade() ? docCards(t, r, { find: show, known: () => Boolean(net?.()), again: docs }) : undefined;
		const open = show && !ade() ? h("button", { class: "more open", type: "button", hidden: "" }, m.open_beside()) : null;
		open?.addEventListener("click", (event) => (event.preventDefault(), t.summary.split(", ").forEach((p) => (docFor?.(p) || undefined)?.())));
		if (open) opens.add({ el: open, draw: () => (open.hidden = !t.summary.split(", ").some((p) => docFor?.(p))) });
		if (shown) opens.add(shown);
		if (show) queueMicrotask(docs);
		const result = r && h("div", { class: "result" }, r.images ? h("em", null, m.images({ count: r.images })) : null, body, more);
		const card = ade() ? toolRow(t, r, { seconds: r && ran(from, r), aside: open, args: [args, whole], result, whole: () => data.entry(r!.id) }) : h("details", { class: "act" }, h("summary", { "data-mark": r ? (r.isError ? "error" : "done") : "working" }, h("b", { class: "badge" }), h("code", null, t.name), h("span", { class: "sum" }, t.summary), open), args, whole, result);
		const pics = shown?.el ?? (r && thumbs(r.id, r.images)) ?? null; // shown under the card, closed or open
		card.dataset.call = t.id;
		calls.set(card, { r, pics, open: card.hasAttribute("open") });
		return pics ? [card, pics] : [card];
	}
	/** A file read (readcard.ts): its name for its path, no arguments, and its first lines under the closed card; Zen and a message that read more than two keep the lines closed. */
	function readAction(t: Tool, from: Item, r: Item | undefined) {
		const f = readOf(t), { body: result, number } = readBody(f, r, () => data.entry(r!.id), size), line = readLine(f), whole = () => data.entry(r!.id);
		const card = ade() ? toolRow(t, r, { seconds: r && ran(from, r), line, args: [], result, whole }) : h("details", { class: "act", ...(r?.isError && { open: "" }) }, h("summary", { "data-mark": r ? (r.isError ? "error" : "done") : "working" }, h("b", { class: "badge" }), h("code", null, t.name), line), result);
		card.addEventListener("toggle", number, { once: true });
		const pics = liveMode === "quiet" || from.tools!.filter((x) => x.name === "read").length > 2 ? null : peek(f, r, card);
		card.dataset.call = t.id;
		calls.set(card, { r, pics, open: card.hasAttribute("open") });
		return pics ? [card, pics] : [card];
	}
	/** How long a call ran: from its message to its result. Of several calls in one message only the whole is known, so none says. */
	const ran = (it: Item, r: Item) => (it.tools?.length === 1 && it.at && r.at ? Math.max(0, (Date.parse(r.at) - Date.parse(it.at)) / 1000) : undefined);
	const stamp = (it: Item) => h("time", null, clock(it.at));
	/** The flag the server wrote above an event that came back: a run that crashed with it, or one that ended without acting on it. */
	const flagNote = (f: { crashed?: boolean; returned?: boolean } | undefined) => (f?.crashed ? h("small", { class: "boss-flag" }, m.boss_crash_flag()) : f?.returned ? h("small", { class: "boss-flag" }, m.returned_flag()) : null);
	/** The boss's own message: a YOU bubble. `raw` is the whole text, kept as the tooltip when the server's marker lines were taken off. */
	const you = (it: Item, body: string, flags: { crashed?: boolean; returned?: boolean } | undefined, raw: string) => {
		const bubble = h("div", { class: "bubble", title: raw }, flagNote(flags), ...plain(body), thumbs(it.id, it.images));
		return h("article", { class: "tx you" }, h("header", null, copyButton(() => body, () => bubble), stamp(it), h("b", null, noun("you")), icon("user")), bubble);
	};
	/** An incoming message: its label on one collapsed line, its text (and the crash flag, or the verified header folded behind "details") inside. */
	const notice = (it: Item, label: (Node | string)[], body: string, more: { crashed?: boolean; returned?: boolean; raw?: string; from?: string } = {}) => {
		const pre = h("pre", null, body), s = more.from ? senderOf(more.from) : undefined;
		return h("article", { class: "tx sys" }, h("details", { class: "notice" }, h("summary", null, icon("comms", undefined, s && senderIn(net?.(), s.name, s.id)), h("em", null, m.incoming()), ...label, stamp(it)), flagNote(more), pre, copyButton(() => body, () => pre), more.raw ? h("details", { class: "notice-raw" }, h("summary", null, m.notice_details()), h("pre", { class: "raw" }, more.raw)) : null));
	};
	/** A message from a session on this computer: its name (a link to it when the net lists it), its id, and where it comes from; a teammate's message through Straw Link says so too, so the two never read alike. */
	const intercomLabel = (from: string | undefined): (Node | string)[] => {
		const s = senderOf(from);
		return [m.notice_intercom(), " ", (s.name && link(s.name)) || s.name, s.id ? ` (${s.id})` : "", " · ", m.notice_origin_local()];
	};
	const turnLabel = (t: Exclude<Turn, { kind: "boss" }>): (Node | string)[] => {
		if (t.kind === "link") return [{ ask: m.notice_link_ask, reply: m.notice_link_reply, answer: m.notice_link_answer, message: m.notice_link_message }[t.what]({ from: t.from }), " · ", m.notice_origin_teammate()];
		if (t.kind === "intercom") return intercomLabel(t.from);
		return [t.kind === "server" ? m.notice_server() : m.notice_timer()];
	};
	// The blocks drawn, told when the box comes or goes (`box()`); weakly, so a block the log dropped is forgotten.
	const blocks = new Set<WeakRef<{ refresh(): void }>>(), sweep = () => blocks.forEach((ref) => ref.deref() || blocks.delete(ref));
	const gate: Away | undefined = away && { why: () => (away() ? m.box_answer_blocked() : undefined), watch: (v) => (blocks.size >= 256 && sweep(), void blocks.add(new WeakRef(v))) };
	/** An agent message's text: its blocks are pi-better-show's elements, compact, and an answer from one is the boss's message to this unit through the composer's route (blockanswer.ts), locked per session, entry, and block. */
	const textOf = (id: string, text: string) => {
		const key = who().key, route = (b: Record<string, unknown>) => (data.post ? data.post("input", b) : post(`sessions/${encodeURIComponent(key)}/input`, b));
		return mdBody(text, "md", { density: "compact", doc: `chat:${id}`, scope: [key, id], ready: () => readAnswered(key), ...(gate ? { away: gate } : {}), send: (answer, said) => deliverToUnit(route, { entry: id, index: answer.ref!.block, fields: answer.fields })(said) });
	};
	/** Whether the log being drawn is the head's own page (not Zen's log, not another tower's). */
	const bare = () => page === true && who().head === true;
	/** An entry the head's page does not show (docs/specs/2026-11-06-head-page-minimal.md): it keeps its place in the log, hidden. */
	const skipped = () => h("article", { class: "tx skip", hidden: "" });
	const render = (it: Item) => keyed(entry(it), it.id);
	function entry(it: Item): HTMLElement {
		switch (it.kind) {
			case "user": {
				// A run of a tower the sb server runs gets what came to the tower as user turns; the server wrote their first line, and they are not the boss's (towermodel.ts `heard`).
				const said = who().service ? heard(it.text) : undefined;
				if (said) return notice(it, said.kind === "intercom" ? intercomLabel(said.from) : [said.kind === "server" ? m.notice_server() : m.notice_timer()], it.text ?? "", said.kind === "intercom" ? { from: said.from } : {});
				const boss = who().service ? bossTurn(it.text) : undefined; // the server's marker line is not shown
				return you(it, boss ? boss.body : (it.text ?? ""), boss, boss ? (it.text ?? "") : "");
			}
			case "assistant": {
				const me = who();
				if (bare() && !it.text && !it.thought && !it.error && !it.stop) return skipped(); // the head's page shows its words: an entry of tool calls alone is not content there
				const body = h("pre", { class: "thought-text" }), more = it.thought ? h("button", { class: "thought", type: "button" }, it.thought < 0 ? m.thought_redacted() : m.thought_chars({ count: it.thought.toLocaleString() })) : null;
				if (it.thought && it.thought > 0) more?.addEventListener("click", () => fetchBody(more, body, it.id, (full) => full.thoughtText));
				const words = it.text ? textOf(it.id, it.text) : null, fault = ade() ? stopped(it) : it.error;
				return h("article", { class: me.head ? "tx in head" : "tx in" }, icon(me.head ? "crown" : me.role, me.duty), h("div", { class: "tx-body" }, h("header", null, h("b", null, speaker(me)), it.model ? h("span", null, it.model) : null, stamp(it), it.stop && !ade() ? h("span", { class: "stop", "data-mark": "error" }, it.stop) : null, it.text ? copyButton(() => it.text!, () => words) : null), more, body, words && ade() ? answer(words, it.text!) : words, fault ? h("p", { class: "fault" }, fault) : null, ...(bare() ? [] : it.tools ?? []).flatMap((t) => action(t, it)), bare() ? null : gallery(it)));
			}
			case "bash": if (bare()) return skipped();
				if (ade()) return h("article", { class: "tx sys" }, toolRow({ id: it.id, name: "bash", summary: it.command ?? "" }, { ...it, isError: Boolean(it.exit) }, { args: [], result: h("pre", { class: "out" }, it.text ?? ""), whole: () => data.entry(it.id) }));
				return h("article", { class: "tx sys" }, h("details", { class: "act" }, h("summary", { "data-mark": it.exit ? "error" : "done" }, h("b", { class: "badge" }), h("code", null, "shell"), h("span", { class: "sum" }, `! ${it.command}`), it.exit ? h("span", { class: "stop", "data-mark": "error" }, m.exit_code({ code: it.exit })) : null), it.text ? h("pre", { class: "out" }, it.text) : null));
			case "notice": {
				// A run's event is read by what the server sent it as, not by its text (towerturns.ts `eventTurn`); a message to an ally run or a main carries the verified header, folded.
				// The boss's own message is a YOU bubble only in a run of a tower the sb server runs: that is the one writer of `kind: "boss"` (runmode.ts), so anywhere else the same entry is a message another party wrote into a session, and shows as one.
				const turn = eventTurn(it);
				if (turn?.kind === "boss" && who().service) return you(it, turn.body, turn, it.text ?? "");
				if (bare() && (turn?.kind === "server" || turn?.kind === "timer")) return skipped(); // the sb server's own markers are protocol, not something the boss reads
				if (turn && turn.kind !== "boss") return notice(it, turnLabel(turn), turn.body, turn.kind === "link" ? { raw: turn.raw } : { crashed: turn.crashed, ...(turn.returned ? { returned: true } : {}), ...(turn.kind === "intercom" ? { from: turn.from } : {}) });
				return notice(it, [NOTICE[it.type ?? ""]?.() ?? it.type ?? m.notice(), " ", (it.from && link(it.from)) || (it.from ?? "")], it.text ?? "", { from: it.from });
			}
			case "divider": if (it.type === "chapter") return h("article", { class: "tx rule chapter" }, h("p", null, m.head_chapter({ date: it.at ? new Date(it.at).toLocaleDateString(getLocale(), { year: "numeric", month: "short", day: "numeric" }) : "", why: chapterWhy(it.code, it.text) })));
				return h("article", { class: "tx rule" }, h("details", null, h("summary", null, it.type === "compaction" ? m.compacted({ tokens: (it.tokens ?? 0).toLocaleString() }) : m.branch_summary()), h("pre", null, it.text ?? "")));
			default: return h("article", { class: "tx note" }, it.text ?? "", " ", stamp(it));
		}
	}
	function paint(d: Delta, quietId?: string) {
		if (d.rebuild) {
			els.clear();
			list.replaceChildren();
		}
		for (const id of d.dropped) {
			els.get(id)?.remove();
			els.delete(id);
		}
		const made = d.added.map((it) => (els.set(it.id, render(it)), els.get(it.id)!));
		if (d.front) list.prepend(...made);
		else if (live.isConnected) live.before(...made); // it stays where it is: moving it would end a selection in it
		else list.append(...made);
		// A message that just arrived or went out comes in with a motion; older pages and a redraw do not.
		if (loaded && !d.front && !d.rebuild) made.forEach((el, i) => d.added[i]!.id !== quietId && el.classList.add("fresh")); // a quiet log (Zen) takes the entry that replaces the live text in place, with no fade
		empty.remove();
		const svc = who().service;
		empty.textContent = svc?.state === "standing" && !svc.run ? m.tower_empty() : m.no_transmissions(); // a tower the sb server stands in for says what standing by is
		if (!model.items.length) list.append(empty);
		if (ade()) (reasons(d), crown());
		top.hidden = !model.before;
		place();
	}
	/** What the agent said last before it asked him something is what the question is about: it stays open. */
	function reasons(d: Delta) {
		if (!d.front && !d.added.some(asking)) return;
		model.items.forEach((it, i) => {
			const said = asking(it) && model.items.slice(0, i + 1).findLast((x) => x.kind === "user" || (x.kind === "assistant" && x.text));
			if (said && said.kind === "assistant") els.get(said.id)?.setAttribute("data-open", "");
		});
	}
	/** Marks the newest answer, which ADE never folds. The one before it stays open too when he is reading and not at the end. */
	function crown() {
		const it = model.items.findLast((x) => x.kind === "assistant" && x.text), el = it && els.get(it.id);
		if (el === newest) return;
		if (newest && !follow.pinned) newest.dataset.open = "";
		if (newest) delete newest.dataset.newest;
		if (el) el.dataset.newest = "";
		newest = el;
	}
	// A divider for each run of the boss conversation: before the first entry written since the run began (the session file is one line of talk across runs, so the run's own start is the only marker).
	let convRuns: ConversationRun[] = [];
	const rules = new Map<string, { el: HTMLElement; sig: string }>();
	function place() {
		const shown = new Set<string>();
		for (const r of convRuns) {
			const at = Date.parse(r.startedAt), index = model.items.findIndex((it) => it.at !== undefined && Date.parse(it.at) >= at);
			if (index === 0 && model.before) continue; // it began before the part of the log that is mounted
			const anchor = index < 0 ? "" : model.items[index]!.id, sig = JSON.stringify([anchor, conversationDivider(r)]), old = rules.get(r.id);
			shown.add(r.id);
			if (old && old.sig === sig && old.el.isConnected) continue;
			old?.el.remove();
			const say = conversationDivider(r), el = h("article", { class: "tx rule conv-rule" }, h("div", null, h("b", null, say.title), say.ended ? h("small", null, say.ended) : null));
			keyed(el, `run/${r.id}`);
			rules.set(r.id, { el, sig });
			const before = anchor ? els.get(anchor) : undefined;
			before ? before.before(el) : list.append(el);
		}
		for (const [id, rule] of rules) if (!shown.has(id)) (rule.el.remove(), rules.delete(id));
	}
	// A call that just received a result is drawn again in its entry; the entry's other calls stay as they are, open or folded as he left them. An entry that holds the reader's selection waits until the selection is gone (a redraw would drop it).
	const later = new Set<string>();
	const redraw = (id: string, ends: Node[]) => {
		const old = els.get(id), it = model.items.find((x) => x.id === id);
		later.delete(id);
		if (!old || !it) return;
		if (selectedIn(old, ends)) return void later.add(id);
		for (const row of old.querySelectorAll<HTMLElement>(".act")) {
			const was = calls.get(row), t = it.tools?.find((x) => x.id === row.dataset.call), open = row.hasAttribute("open");
			if (!was || !t || was.r === model.result(t.id)) continue;
			const next = action(t, it);
			if (open !== was.open) next[0]!.toggleAttribute("open", open); // he opened or closed it himself
			row.before(...next);
			row.remove(), was.pics?.remove();
		}
		const box = old.querySelector<HTMLElement>(".reads"), pics = bare() ? null : gallery(it, box);
		if (pics && !box) old.querySelector(".tx-body")?.append(pics);
	};
	/** Draws what came in; what is selected is asked first. */
	const change = (d: Delta, quietId?: string, ends = selectionEnds()) => (paint(d, quietId), d.touched.forEach((id) => redraw(id, ends)));
	onSelectionEnd(scroller, () => (((ends) => [...later].forEach((id) => redraw(id, ends)))(selectionEnds()), follow.pinned && !model.detached && !touching() && toBottom()));
	/** Whether the browser keeps the reader's place itself; Safari does not. */
	const anchors = globalThis.CSS?.supports?.("overflow-anchor", "auto") === true;
	/** Changes the log and leaves the entry he reads where it is on the screen. Past the cap entries come in front and go at the end at once, so how much the log grew does not say how far that entry moved. While he reads, a browser with scroll anchoring does it itself (style.css, `data-reading`), except at the very top. */
	function still(change: () => void) {
		if (anchors && scroller.hasAttribute("data-reading") && scroller.scrollTop > 1) return change();
		const edge = scroller.getBoundingClientRect().top, y = (el: HTMLElement) => el.getBoundingClientRect().top;
		let at: HTMLElement | undefined;
		for (const it of model.items) {
			const el = els.get(it.id);
			if (!el || el.hidden) continue;
			if (at && y(el) > edge) break;
			at = el;
		}
		const was = at ? y(at) : 0;
		change();
		const by = at?.isConnected ? y(at) - was : 0;
		if (by) scroller.scrollTop += by; // writing it stops a fling
	}
	const older = async () => {
		if (loading || !model.before || !loaded) return;
		loading = true;
		const read = !follow.pinned;
		try {
			let from: string | undefined, page: Page;
			do {
				from = model.before;
				page = await data.older(from!);
				if (!model.before || (read && follow.pinned)) return; // he went to the end meanwhile, and the page would push it out
			} while (from !== model.before); // past the cap an entry that arrived took the first with it: that one belongs to the page too
			still(() => change(model.prepend(page)));
		} finally {
			loading = false;
		}
		// A short page leaves the top within the sentry's reach, which says nothing again: it looks anew, on the next frame, once the browser has moved the log for the page that came in.
		if (model.before) (clearTimeout(watching), rest(), watch());
	};
	pill.addEventListener("click", () => {
		target = undefined;
		if (model.detached) void data.latest().then((page) => (paint(model.reset(page)), toBottom()));
		else toBottom();
	});
	// Whether the log is near its top (two screens, so he does not run into it and wait; without `anchors` at it, as the offset written then stops a fling) or at its end is read off two sentinels (the end's is in its last pixel, with 80 px of margin below the log), so no geometry is read while it scrolls; a log that is not
	// rendered says nothing. An observer that watches anything makes every running animation cost a frame per vsync, so they watch only while the log scrolls and for a moment after (`watch`).
	const sentries = [new IntersectionObserver((seen) => seen.some((s) => s.isIntersecting) && void older(), { root: scroller, rootMargin: anchors ? "200% 0px 0px" : "0px" }), new IntersectionObserver((seen) => {
		const ended = seen.at(-1)!.isIntersecting;
		if (!scroller.clientHeight) return;
		if (!ended && follow.pinned && !model.detached && shaken()) park(); else follow.scrolled(ended, () => scroller.scrollTop);
		button();
	}, { root: scroller, rootMargin: "0px 0px 67px" })] /* 80 px from the scroll end: the end line sits above 12 px of padding */;
	let watching: ReturnType<typeof setTimeout> | undefined;
	const rest = () => ((watching = undefined), sentries.forEach((s) => s.disconnect()));
	const watch = () => (watching ?? (sentries[0]!.observe(top), sentries[1]!.observe(foot)), clearTimeout(watching), (watching = setTimeout(rest, 600)));
	scroller.addEventListener("scroll", () => (watch(), !follow.far && follow.moved(scroller.scrollTop, () => scroller.scrollHeight - scroller.clientHeight, () => shaken() && (park(), true)) && button(), !down && coast !== undefined && coasting()), { passive: true });
	scroller.addEventListener("wheel", (e) => e.deltaY < 0 && coasting(), { passive: true });
	scroller.addEventListener("keydown", (e) => (["ArrowUp", "PageUp", "Home"].includes(e.key) || (e.key === " " && e.shiftKey)) && coasting(), { passive: true });
	scroller.addEventListener("touchstart", () => ((down = true), clearTimeout(coast), (coast = undefined)), { passive: true });
	for (const end of ["touchend", "touchcancel"]) scroller.addEventListener(end, () => ((down = false), coasting()), { passive: true });
	// The user's own scroll ends the hold, and a later reconnect then opens at the end instead of at the anchor again.
	for (const input of ["wheel", "touchstart", "pointerdown", "keydown"]) scroller.addEventListener(input, () => (held = target = undefined), { passive: true });
	// Entries change height as they render (content-visibility estimates the rest), so a pinned log is kept at the bottom, and a held anchor in view.
	const keep = new ResizeObserver(() => (scroller.clientHeight !== tall && ((shook = tall ? performance.now() : -400), (tall = scroller.clientHeight)), touching() ? follow.parked(scroller.scrollTop) : follow.pinned && !model.detached ? park() : held?.scrollIntoView({ block: "center" })));
	keep.observe(list);
	keep.observe(scroller);

	/** The run's message under way, after the last entry; "" takes it away. */
	const live = liveMode === "quiet" ? h("article", { class: "tx in live live-quiet" }, h("span", { class: "ava", "aria-hidden": "true" }), h("div", { class: "tx-body" }, h("p", { class: "live-text" }))) : h("article", { class: "tx live", "aria-live": "polite" }, h("small", { class: "live-tag" }, m.run_live_label()), h("p", { class: "live-text" }));
	keyed(live, "live");
	function writing(text: string) {
		if (!text) return void live.remove();
		live.querySelector(".live-text")!.textContent = text;
		if (!live.isConnected || live.nextSibling) list.append(live);
		if (follow.pinned && !model.detached && !touching()) toBottom();
	}
	return {
		log: scroller,
		look() {
			if (drawnAde === ade()) return;
			const writes = live.isConnected;
			[drawnAde, newest] = [ade(), undefined];
			paint({ rebuild: true, added: model.items, touched: [], dropped: [], front: false });
			if (writes) list.append(live);
			if (follow.pinned && !model.detached) toBottom();
		},
		tail: (el) => (foot.before(el), keep.observe(el)),
		files: () => changedFiles(model.items),
		last() {
			const at = model.detached ? -1 : model.items.findLastIndex((it) => it.kind === "assistant");
			const after = model.items.slice(at + 1);
			return at < 0 ? {} : { answer: model.items[at], compacted: after.some((it) => it.type === "compaction"), followed: after.some((it) => it.kind === "user") };
		},
		docs,
		box: () => blocks.forEach((ref) => {
			const view = ref.deref();
			if (view) view.refresh();
			else blocks.delete(ref);
		}),
		runs(rows) {
			if (JSON.stringify(rows) === JSON.stringify(convRuns)) return;
			convRuns = rows;
			place();
		},
		apply(e) {
			const replacement = pendingQuiet && !e.reset ? e.items?.find((it) => it.kind === "assistant") : undefined;
			if (e.reset || replacement) pendingQuiet = false;
			if (liveMode === "quiet" && e.live) pendingQuiet = true;
			// A headless run's message under way (src/watch.ts `live`): shown after the log's last entry until the session file has the message, which arrives as an entry and takes its place.
			if (e.live !== undefined || e.reset || e.items?.some((it) => it.kind === "assistant")) writing(e.live !== undefined ? e.live : "");
			// The stream starts over (a mode switch, a reconnection) on a log that is mounted: a page that only goes on from it is added, so a reader stays where he is and a form keeps what was typed in it.
			const more = !e.reset ? e.items : loaded && !loading ? model.beyond(e.items ?? []) : undefined;
			if (e.reset && !more) {
				paint(model.reset({ items: e.items ?? [], before: e.before }));
				loaded = true;
				settle();
			} else if (more?.length) {
				const d = model.append(more), ends = selectionEnds(), holds = touching(), add = () => change(d, replacement?.id, ends);
				follow.pinned && !holds ? add() : still(add); // past the cap the oldest go, over what he reads or holds
				if (follow.arrived(d.added.length, selectedIn(scroller, ends)) && !model.detached && !holds) toBottom();
				else button();
			}
			if (live.isConnected && live.nextSibling) list.append(live); // the message under way stays the last thing in the log
		},
		reveal(at) {
			target = at;
			if (loaded) settle();
		},
	};
}
