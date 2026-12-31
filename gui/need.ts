import type { NeedAnswer, NeedCardView, NeedCount, NeedDone, NeedResult, NeedView } from "../src/contracts/need.ts";
import { narrow, onNarrow } from "./adelimits.ts";
import { whenOf } from "./aderest.ts";
import { drawState, iconSlot } from "./adestate.ts";
import { sheet } from "./backstack.ts";
import { h, hc, type Kid, nodes, put, tap } from "./dom.ts";
import { choices, facts, noWay, riskParts, saidOf, TOUCHES, touchPart } from "./needcard.ts";
import { change, draftOf, drop, going, leftOver, markOf, requestsOf, tooLong, wordsOf } from "./needkept.ts";
import { type Answer, get, post } from "./post.ts";
import { psheet } from "./psheet.ts";
import { m } from "./sentences.ts";

// 「留到早上」 in ADE (docs/specs/2026-12-25-auto-alert.md, On the page and the phone; the reply and the answers: src/contracts/need.ts): the questions the mains kept for him, and his answers. A chunk of its own, loaded once the snapshot counts a card (ade.ts).
// Its line stands under 要你處理, and first there while a round collects, since he is wanted then. The page is the one of his rules (rules.css): on a wide window the list and the card he reads take the conversation's place, on a phone it is a sheet with one step of Back a level.
// These cards can say yes to a deployment or a deletion. So a card is answered only from its own page, which he has opened; nothing is marked by a scroll, a swipe or a second press meant for what stood there before; and what goes is what one last list showed, on his press there.

/** A read without a body, his answers with one. */
export type Ask = (path: string, body?: Record<string, unknown>) => Promise<Answer>;
const fromServer: Ask = (path, body) => (body ? post(path, body) : get(path));
interface Deps { /** Puts the page where it belongs, once what was open is shut. */ stand(page: HTMLElement): void; now?(): number; ask?: Ask }
export interface PageDeps extends Deps { round?: NeedCount["round"]; /** The page is off; `back`: whether the focus is to go back. */ gone(back: boolean): void }

const POLL = 10_000;
/** How long what has just come into its place takes no press, and how long he has the last list before it can go. */
const DEAF = 500, READ = 1000;
/** What became of his answer to a card. `over`: nothing more can be said to it. */
interface Told { text: string; more?: string; over?: boolean; /** He has to change it first. */ held?: boolean; done?: boolean }

/** How long a reply may take; then nobody knows whether the answers arrived. */
const REPLY = 45_000;
/** Answers on their way, also after he left the page that sent them: a page opened meanwhile waits for their end before anything on it can be pressed. */
let flight: Promise<void> | undefined;
/** What became of them, when the page that sent them was gone: the next page tells it, or the one that waited. */
const late = new Map<string, { t: Told; words?: string }>();

export function mountNeed({ stand, gone, round, now = Date.now, ask = fromServer }: PageDeps) {
	const compact = matchMedia("(max-width: 839px)");
	let view: NeedView | undefined, read: number | undefined, failed: "lost" | "refused" | undefined, closed = false, busy = Boolean(flight), asking = 0, listTop = 0, timer: ReturnType<typeof setTimeout> | undefined;
	/** The rows, by project, in the order they took their places; `past`: cards that ended elsewhere and still hold words of his. */
	let places: { key: string; label: string; ids: string[] }[] = [], past: string[] = [], open: string | undefined, review: string[] | undefined;
	const seen = new Map<string, NeedCardView>(), told = new Map<string, Told>(), said = new Map<string, string>();
	let note: { text: string; more?: string; alert?: true } | undefined;
	const landed = () => { for (const [id, { t, words }] of late) (told.set(id, t), words !== undefined && said.set(id, words)); late.clear(); };
	landed();
	void flight?.then(() => { if (!closed) (landed(), (busy = false), draw(), void refresh()); });

	const head = h("header", null), list = hc("div", "ru-list"), pane = hc("div", "ru-read"), foot = hc("div", "ru-foot"), wideActs = hc("div", "ru-acts");
	const title = () => ((view ? view.round : round) === "collecting" ? m.nd_first() : m.nd_title());
	const el = h("section", { class: "ru-page nd-page ade-sheet", role: "region", "data-hush": "", "aria-label": title() }, head, list, pane, foot);
	const step = sheet(() => (back() ? step(true) : leave(true)));

	const rec = (id: string | undefined) => (id === undefined ? undefined : seen.get(id)), there = (id: string) => Boolean(view?.cards.some((c) => c.id === id));
	const placed = () => new Set([...places.flatMap((p) => p.ids), ...past]);
	const held = () => ((has) => (view?.cards ?? []).filter((c) => !has.has(c.id)))(placed());
	/** What is told of a card nobody can answer any more, or of an answer that did not go. */
	const toldOf = (id: string): Told | undefined => ((t) => (t?.over || there(id) ? t : draftOf(rec(id)!).sent ? { text: m.nd_ended(), more: m.nd_ended_more(), over: true } : { text: m.nd_gone(), more: m.nd_gone_more(), over: true }))(told.get(id));
	const free = (id: string) => !toldOf(id)?.over, ids = () => places.flatMap((p) => p.ids);
	/** The cards whose answer can go. */
	const ready = () => ids().filter((id) => free(id) && !toldOf(id)?.held && markOf(rec(id)!));
	const at = () => open ?? (compact.matches ? undefined : (ids()[0] ?? past[0]));
	const level = () => (review ? "review" : compact.matches && open === undefined ? "list" : "card");
	/** New cards take their places behind those of their project; no row that stands moves but down. */
	function place() {
		for (const c of held()) {
			const key = c.ws ?? c.project ?? c.asker, group = places.find((p) => p.key === key);
			group ? group.ids.push(c.id) : places.push({ key, label: c.project ?? c.asker, ids: [c.id] });
		}
	}

	// ---------- the server ----------
	function take(next: NeedView) {
		const start = !view;
		view = next;
		for (const c of next.cards) {
			if ((seen.get(c.id)?.digest ?? c.digest) !== c.digest) told.set(c.id, { text: m.nd_changed() }); // what he chose was for the words before
			seen.set(c.id, c);
		}
		if (!start) return;
		for (const c of leftOver(new Set(next.cards.map((c) => c.id)))) (seen.set(c.id, c), past.push(c.id));
		place();
	}
	async function refresh(want?: string) {
		clearTimeout(timer);
		const mine = ++asking, a = await ask("need").catch(() => undefined);
		if (closed || mine !== asking) return;
		const cards = a?.ok && Array.isArray(a.body.cards) ? (a.body.cards as NeedCardView[]) : undefined, was = failed, start = !view, before = JSON.stringify(view);
		if (cards) {
			failed = undefined;
			read = now();
			take({ ...(a!.body.round ? { round: a!.body.round as NeedView["round"] } : {}), cards });
			// What he was about to send is not all there any more: he looks again.
			if (review?.some((id) => !there(id) || !markOf(rec(id)!)) && !busy) (review = undefined), (note = { text: m.nd_moved(), alert: true }), (want = "note");
		} else failed = a && a.status < 500 ? "refused" : "lost";
		if (want || was !== failed || before !== JSON.stringify(view)) draw(want ?? (start && el.contains(document.activeElement) ? (cards ? (compact.matches || !at() ? "head" : `row:${at()}`) : "again") : undefined));
		watch();
	}
	const watch = () => {
		clearTimeout(timer);
		if (!closed) timer = setTimeout(() => (document.hidden || busy ? watch() : void refresh()), POLL);
	};
	const raw = (reason?: string) => (reason ? { more: `${m.ade_raw()} · ${reason}` } : {});
	/** What one answer became: he reads it on its card, and what he typed goes only with an answer that arrived. */
	function settle({ id, outcome, status, by, code, reason }: NeedResult) {
		const c = rec(id);
		if (!c) return;
		const d = draftOf(c), end = (text: string, more?: string) => (told.set(id, { text, over: true, ...(more ? { more } : {}) }), change(c, { pick: undefined }));
		if (outcome === "accepted") (said.set(id, [saidOf(c, d), d.pick === "own" ? "" : d.note.trim()].filter(Boolean).join(m.nd_comma())), told.set(id, { text: m.nd_sent(), over: true, done: true }), drop(id));
		else if (outcome === "closed") end(by ? { terminal: m.nd_by_terminal, gui: m.nd_by_page, phone: m.nd_by_phone, owner: m.nd_by_elsewhere }[by]() : m.nd_gone(), by ? undefined : m.nd_gone_more());
		else if (status === 404) end(m.nd_gone(), m.nd_gone_more());
		else if (outcome === "changed") (change(c, { pick: undefined }), told.set(id, { text: m.nd_changed() }));
		else change(c, {}), told.set(id, code === "secret" ? { text: m.nd_secret(), held: true } : { text: m.nd_refused(), ...raw(reason) });
	}
	function send() {
		if (busy || failed || !review) return;
		const run: Promise<void> = deliver(review).finally(() => (flight = undefined));
		flight = run;
	}
	const reply = (answers: NeedAnswer[]) => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		return Promise.race([ask("need/answer", { answers }).catch(() => undefined), new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), REPLY)))]).finally(() => clearTimeout(timer));
	};
	async function deliver(ids: string[]) {
		const cards = ids.map((id) => rec(id)!), names = new Set<string>();
		let gone = 0, unsure = 0;
		busy = true;
		note = undefined;
		for (const id of ids) told.delete(id);
		draw();
		for (const answers of requestsOf(cards)) {
			going(cards, answers);
			const a = await reply(answers), mine = (t: Told) => answers.forEach((x: NeedAnswer) => told.set(x.id, t));
			if (!a || a.status >= 500) { mine({ text: m.nd_unsure(), more: m.nd_unsure_more() }); break; }
			if (!a.ok || !Array.isArray(a.body.results)) { mine({ text: m.nd_refused(), ...raw(a.body.reason) }); for (const x of answers) change(rec(x.id)!, {}); break; } // it did not arrive: no `sent` stays
			const { results, telling = [] } = a.body as unknown as NeedDone;
			try { for (const r of results) settle(r); } catch { mine({ text: m.nd_unsure(), more: m.nd_unsure_more() }); break; } // a reply this page cannot read says nothing for sure
			for (const name of telling) names.add(name);
			gone += results.filter((r) => r.outcome === "accepted").length;
		}
		// One that failed stopped those after it: they were not tried, though one of them may have gone the time before.
		for (const c of cards) if (!told.has(c.id)) told.set(c.id, draftOf(c).sent ? { text: m.nd_unsure(), more: m.nd_unsure_more() } : { text: m.nd_refused() });
		if (closed) return void told.forEach((t, id) => late.set(id, { t, ...(said.has(id) ? { words: said.get(id)! } : {}) }));
		for (const { id } of cards) if (!told.get(id)?.over && draftOf(rec(id)!).sent) unsure++;
		const left = cards.length - gone - unsure;
		[busy, review, turnedAt] = [false, undefined, now()];
		if (compact.matches) open = undefined;
		note = { text: [gone && m.nd_done({ n: gone }), names.size && m.nd_told({ names: [...names].join(m.nd_comma()) }), unsure && m.nd_unknown({ n: unsure }), left && m.nd_left({ n: left })].filter(Boolean).join(" "), ...(left || unsure ? { alert: true as const } : {}) };
		draw("note");
		void refresh();
	}

	// ---------- his presses ----------
	function show(id: string) {
		if (level() === "list") listTop = list.scrollTop;
		[open, review, note] = [id, undefined, undefined];
		pane.scrollTop = 0;
		draw(compact.matches ? "title" : `row:${id}`);
	}
	function look() {
		if (level() === "list") listTop = list.scrollTop;
		[review, note] = [ready(), undefined];
		pane.scrollTop = 0;
		draw("title");
	}
	/** One level up, or false where there is none. */
	function back(): boolean {
		if (busy && review) return true; // what goes is on its way: he sees what became of it
		if (review) review = undefined;
		else if (compact.matches && open !== undefined) {
			const from = open;
			open = undefined;
			return draw(`row:${from}`), true;
		} else return false;
		return draw(level() === "list" ? "see" : "title"), true;
	}

	// ---------- the page ----------
	/** Since when the buttons, or the card, stand where they do: a second press of a double one, and one meant for what he read before, does nothing. */
	let turnedAt = 0, stands = "", shownAt = 0;
	const button = (words: string, focus: string, press: () => void, o: { cls?: string; off?: boolean; wait?: number } = {}) => {
		const b = tap(`ru-btn ${o.cls ?? ""}`.trim(), words);
		put(b, "data-focus", focus);
		if (o.off || busy) put(b, "aria-disabled", "true");
		b.onclick = () => void (b.getAttribute("aria-disabled") === "true" || Math.abs(now() - turnedAt) < (o.wait ?? 0) || press());
		return b;
	};
	const again = () => button(m.ade_retry(), "again", () => void refresh(), { cls: "ru-solid" });
	const warning = (words: string, more: string) => ((ico, top) => (top.append(ico, words), drawState(top, ico, "error"), h("section", { class: "ru-card", role: "status" }, top, h("p", null, more), hc("div", "ru-acts", again()))))(iconSlot(), h("h3", null));
	const offline = () => failed && view && warning(m.ru_unread_off(), m.nd_off({ time: whenOf(read!, now()) }));
	const noted = () => note && h("div", { class: "ru-card ru-note", role: note.alert ? "alert" : "status", tabindex: "-1", "data-focus": "note" }, h("p", null, note.text), note.more && h("small", null, note.more));

	const icon = (state: "done" | "error") => ((ico) => (drawState(ico, ico, state), ico))(iconSlot());
	function row(id: string) {
		const c = rec(id)!, t = toldOf(id), d = draftOf(c), marked = !t?.over && markOf(c), line = t ? [icon(t.done ? "done" : "error"), hc("span", "ru-where", t.done ? `${t.text} · ${said.get(id)}` : t.text)] : marked ? [icon("done"), hc("span", "ru-where", m.nd_picked({ what: saidOf(c, d) }))] : wordsOf(d).length || d.pick !== undefined ? [tooLong(d) ? m.nd_long() : m.nd_half()] : riskParts(c);
		const b = tap("ru-row", hc("span", "ru-means", c.question), hc("span", "ru-line", ...line));
		put(b, "data-focus", `row:${id}`);
		put(b, "data-need", id);
		if (t?.over) put(b, "data-over", "");
		if (!compact.matches && !review && at() === id) put(b, "aria-current", "true");
		b.onclick = () => busy || show(id);
		return b;
	}
	function drawList() {
		const top = list.scrollTop, n = held().length, group = (label: string, count: number, all: string[]) => hc("section", "ru-group", h("h3", null, h("span", null, label), h("small", null, String(count))), ...all.map(row));
		if (!view) return list.replaceChildren(...nodes(failed ? hc("div", "ru-none", warning(m.nd_unread(), failed === "refused" ? m.ru_unread_sb() : m.nd_unread_more())) : h("p", { class: "ru-dim", role: "status" }, m.loading())));
		if (!placed().size && !n) return list.replaceChildren(...nodes(offline(), hc("div", "ru-none", hc("span", "ru-circle"), h("h2", null, m.nd_none()), h("p", null, m.nd_none_more()))));
		list.replaceChildren(...nodes(offline(), noted(), ...places.map((p) => group(p.label, p.ids.filter(free).length, p.ids)), past.length > 0 && group(m.nd_past(), past.length, past), n > 0 && button(m.nd_held({ n }), "held", () => (place(), draw("head")), { cls: "ru-held" })));
		list.scrollTop = top;
	}

	const heading = (words: string) => hc("div", "ru-top", h("h2", { tabindex: "-1", "data-focus": "title" }, words));
	const quote = (words: string) => hc("blockquote", "ru-quote", words);
	/** The card in the pane stays as it is while he types, whatever a snapshot brings: a composition would end. */
	let drawn = "";
	const cardNote = hc("div", "ru-said");
	const drawNote = (t?: Told) => cardNote.replaceChildren(...nodes(compact.matches && offline(), t && h("div", { class: "ru-card ru-note", role: t.done ? "status" : "alert" }, h("p", null, t.text), t.more && h("small", null, t.more))));
	function drawCard(id: string) {
		const c = rec(id)!, t = toldOf(id), d = draftOf(c), key = JSON.stringify([id, c.digest, t?.over, past.includes(id), busy]), mine = said.has(id) ? [said.get(id)!] : t?.over ? wordsOf(d) : [];
		drawNote(t);
		if (drawn === key) return;
		drawn = key;
		shownAt = now();
		const pick = !t?.over && !busy && choices(c, { may: () => !busy && Math.abs(now() - shownAt) >= DEAF, changed: () => (told.delete(id), drawNote(), drawList(), drawActs()) });
		pane.replaceChildren(...nodes(heading(c.question), cardNote, ...(mine.length ? [hc("p", "ru-when", said.has(id) ? m.nd_said() : m.nd_kept()), ...mine.map(quote)] : []), pick, wideActs, facts(c, now())));
	}
	/** The last list: how many touch each of the things he keeps for himself, then every question with what he answers. */
	function drawReview(sent: string[]) {
		drawn = "";
		const cards = sent.map((id) => rec(id)!), kinds = (Object.keys(TOUCHES) as (keyof typeof TOUCHES)[]).map((k) => [touchPart(k), cards.filter((c) => c.touches.includes(k)).length] as const);
		const count = (name: Kid, n: number) => n > 0 && h("div", null, h("dt", null, name), h("dd", null, m.nd_n({ n }))), rest = ids().filter((id) => free(id) && !sent.includes(id)).length;
		pane.replaceChildren(...nodes(heading(m.nd_review({ n: sent.length })), offline(),
			h("dl", { class: "nd-kinds", "aria-label": m.nd_touch() }, ...nodes(...kinds.map(([name, n]) => count(name, n)), count(noWay(), cards.filter((c) => c.undo === false).length), count(m.nd_plain(), cards.filter((c) => !c.touches.length && c.undo !== false).length))),
			...places.map((p) => ((own) => own.length > 0 && hc("section", "ru-group", h("h3", null, h("span", null, p.label)), ...own.map((c) => {
				const d = draftOf(c), b = tap("ru-row", hc("span", "ru-means", c.question), hc("span", "nd-answer", saidOf(c, d)), d.pick !== "own" && d.note.trim() && hc("span", "nd-answer", m.nd_with({ note: d.note.trim() })));
				put(b, "data-focus", `sent:${c.id}`);
				b.onclick = () => busy || show(c.id);
				return b;
			})))(cards.filter((c) => p.ids.includes(c.id)))),
			rest > 0 && hc("p", "ru-dim", m.nd_rest({ n: rest })), wideActs));
	}
	/** The buttons of what is open: under the choices on a wide window, at the sheet's foot on a phone. */
	function actsOf(): Kid[] {
		if (!view) return [];
		const n = ready().length, see = n > 0 && button(busy ? m.nd_sending() : m.nd_see({ n }), "see", look, { cls: "ru-go", off: Boolean(failed), wait: DEAF });
		if (review) return [button(m.nd_back(), "back", () => void back(), { wait: DEAF }), button(busy ? m.nd_sending() : m.nd_send({ n: review.length }), "send", () => void send(), { cls: "ru-go", off: Boolean(failed), wait: READ })];
		if (level() === "list") return [see];
		const id = at();
		if (!id) return [];
		if (past.includes(id)) return [button(m.nd_drop(), "drop", () => (drop(id), (past = past.filter((x) => x !== id)), (open = undefined), draw("head")), { wait: DEAF })];
		const all = ids(), waits = (x: string) => x !== id && free(x) && draftOf(rec(x)!).pick === undefined, next = [...all.slice(all.indexOf(id) + 1), ...all].find(waits);
		return [free(id) && draftOf(rec(id)!).pick !== undefined && button(m.nd_clear(), "clear", () => (change(rec(id)!, { pick: undefined }), told.delete(id), (drawn = ""), draw("title")), { wait: DEAF }), next && button(m.nd_next(), "next", () => show(next), { cls: see ? "" : "ru-solid", wait: DEAF }), see];
	}
	function drawActs() {
		const acts = nodes(...actsOf()), low = narrow(), these = `${level()} ${at()} ${acts.map((x) => (x as HTMLElement).dataset?.focus).join()}`;
		if (stands !== these) [stands, turnedAt] = [these, now()];
		foot.hidden = !low || !acts.length;
		wideActs.hidden = low || !acts.length;
		(low ? foot : wideActs).replaceChildren(...acts);
	}
	function drawHead() {
		const low = narrow(), x = tap("x", "×"), words = title(), up = level() !== "list" && compact.matches;
		put(el, "aria-label", words);
		put(x, "aria-label", m.close());
		put(x, "data-focus", "x");
		x.onclick = () => leave(true);
		const all = () => ((b) => (put(b, "data-focus", "up"), (b.onclick = () => void back()), b))(tap("ru-up", review ? m.nd_back() : m.ru_all()));
		head.replaceChildren(...nodes(up ? all() : h("h2", { tabindex: "-1", "data-focus": "head" }, words), low ? x : button(m.tb_back(), "leave", () => leave(true))));
	}
	/** `want`: what the focus goes to; it stays where it is without one, on what took the place of what had it. */
	function draw(want?: string) {
		if (closed) return;
		const active = document.activeElement as HTMLElement | null, inside = Boolean(active && el.contains(active)), was = inside ? active!.dataset.focus : undefined, up = compact.matches && el.dataset.level === "read" && level() === "list", id = at(), top = pane.scrollTop;
		put(el, "data-level", level() === "list" ? "list" : "read");
		el.toggleAttribute("data-solo", !view || (!placed().size && !held().length));
		drawHead();
		drawList();
		if (review) drawReview(review);
		else if (view && id !== undefined && level() === "card") drawCard(id);
		else (pane.replaceChildren(), (drawn = ""));
		drawActs();
		if (want !== "title") pane.scrollTop = top;
		if (up) list.scrollTop = listTop; // it was out of sight meanwhile
		if (!want && (!inside || active!.isConnected)) return;
		const aim = (name: string | undefined) => (name === undefined ? undefined : [...el.querySelectorAll<HTMLElement>("[data-focus]")].find((x) => x.dataset.focus === name && !x.closest("[hidden]")));
		(aim(want ?? was) ?? aim("title") ?? aim("head"))?.focus({ preventScroll: !want?.startsWith("row:") });
	}
	el.addEventListener("keydown", (e) => e.repeat && e.key === "Enter" && (e.target as Element).localName !== "textarea" && e.preventDefault()); // held down it would press what has the focus by then
	const turned = () => ((drawn = ""), draw());
	compact.addEventListener?.("change", turned);
	const deaf = onNarrow(turned);
	psheet(el, { shut: () => leave(true), tab: "list", open: () => el.isConnected });
	stand(el);
	step(true);
	draw("head");
	void refresh();
	function leave(focus = false) {
		if (closed) return;
		closed = true;
		++asking;
		clearTimeout(timer);
		compact.removeEventListener?.("change", turned);
		deaf();
		step(false);
		const veil = el.nextElementSibling;
		if (veil?.classList.contains("psheet-veil")) veil.remove();
		el.remove();
		gone(focus);
	}
	return { el, leave, /** The page under it goes elsewhere: what he chose and typed is kept. */ away: () => leave(), /** A level up, or out. */ escape: () => (back() || leave(true), true), /** The snapshot counts otherwise than before. */ changed: () => void (busy || refresh()) };
}
export type NeedPage = ReturnType<typeof mountNeed>;

/** The line in `list`, ADE's list, which opens the page. */
export function needDoor({ list, ...deps }: Deps & { list: HTMLElement }) {
	const ico = iconSlot(), words = h("span", null), count = h("small", null), el = tap("nd-line", ico, words, count);
	let page: NeedPage | undefined, need: NeedCount | undefined, was = "";
	/** The line may be gone by then, and on a phone the list it stands in is shut. */
	const home = () => (narrow() ? document.querySelector<HTMLElement>('.ade-bar [data-act="list"]') : el.isConnected ? el : list.querySelector<HTMLElement>(".ade-search"));
	const gone = (back: boolean) => ((page = undefined), put(el, "aria-current", undefined), back && home()?.focus());
	el.onclick = () => {
		if (page) return;
		page = mountNeed({ ...deps, gone, ...(need?.round ? { round: need.round } : {}) });
		put(el, "aria-current", "page");
	};
	return {
		el, page: () => page,
		draw(next: NeedCount | undefined) {
			const now = JSON.stringify(next ?? null), first = next?.round === "collecting", box = list.querySelector<HTMLElement>(".ade-needs");
			need = next;
			if (!next) el.remove();
			else {
				const head = box?.firstElementChild;
				if (first ? head?.nextElementSibling !== el : box?.lastElementChild !== el) first ? head?.after(el) : box?.append(el);
				const name = first ? m.nd_first() : m.nd_title();
				[words.textContent, count.textContent] = [name, String(next.open)];
				put(el, "aria-label", `${name} · ${m.nd_n({ n: next.open })}`);
				el.toggleAttribute("data-first", first);
				drawState(el, ico, first ? "need" : "wake");
			}
			if (was && was !== now) page?.changed();
			was = now;
		},
	};
}
export type NeedDoor = ReturnType<typeof needDoor>;
