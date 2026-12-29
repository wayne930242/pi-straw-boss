import type { RuleAct, RuleChange, RulesView, RuleView } from "../src/contracts/rules.ts";
import { drawState, iconSlot } from "./adestate.ts";
import { narrow, onNarrow } from "./adelimits.ts";
import { sheet } from "./backstack.ts";
import { h, hc, type Kid, nodes, put, tap } from "./dom.ts";
import { type Answer, get, post } from "./post.ts";
import { fold, psheet } from "./psheet.ts";
import { type Form, leftOf, letGo, mountForm } from "./ruleform.ts";
import { clock, type Ending, type Entry, entryOf, listed, live, readRule, rowParts, viewOf } from "./ruleread.ts";
import { m } from "./sentences.ts";

// 規定和偏好 in ADE (docs/specs/2026-12-24-ade.md §4, "Rules and preferences"; the reply and the acts: src/contracts/rules.ts): his standing words, each with what it does, to see, change, end and bring back. A chunk of its own with rules.css, loaded when
// he opens it (ruledoor.ts). On a phone it is a sheet with one step of Back a level, put aside while a form holds something of his; on a wide window ADE's list stays and it takes the conversation's place.
// Only his press on a button changes anything. The page decides no right: an act the server does not offer is left out. While he is on the page no row moves, and a refusal or a lost answer is told in words.

/** A read without a body, an act with one: `rules`, `rules/<id>/<act>`, `toolbox/reload`. */
export type Ask = (path: string, body?: Record<string, unknown>) => Promise<Answer>;
const fromServer: Ask = (path, body) => (body ? post(path, body) : get(path));
export interface PageDeps { /** Puts it where it belongs. */ stand(page: HTMLElement): void; /** The page is off: `rev` is what he has been shown up to, `back` whether the focus is to go back to the button. */ gone(rev?: number, back?: boolean): void; now?(): number; ask?: Ask }

const POLL = 10_000;
/** How long the buttons take no press after others stood in their place, and which do: those that send or lead to it. */
const DEAF = 500, ACTS = /^(act:|letgo|save|cancel|yes|no$|add)/;
type Group = "rules" | "prefs" | "ended";
/** `id`: the entry it is of, `new` for the one he adds. It is told there; elsewhere a line in the list names the entry. */
interface Note { id?: string; text: string; alert?: true; more?: string; act?: [words: string, press: () => void] }
/** The old sessions he said 先不要 about, for as long as the page is loaded. */
let waved = "";

export function mountRules({ stand, gone, now = Date.now, ask = fromServer }: PageDeps) {
	const compact = matchMedia("(max-width: 839px)");
	let view: RulesView | undefined, read: number | undefined, closed = false, shownRev: number | undefined;
	/** No answer: since when what is shown is old, or, with nothing to show, that it could not be read. */
	let failed: "lost" | "refused" | undefined;
	let places: Record<Group, string[]> = { rules: [], prefs: [], ended: [] }, unfolded = false, open: string | undefined, form: Form | undefined, sure = false, busy = false;
	/** An act whose answer never came, by what tells that it was done. `form`: the one it came from, which opens again as it is. */
	let lost: { form?: Form; id?: string; done(v: RulesView): boolean; then(): void } | undefined;
	/** What he ended on this page, and each entry as it was last seen: one whose record is gone keeps its row until he leaves. */
	const just = new Map<string, Ending>(), seen = new Map<string, Entry>();
	let note: Note | undefined, reloaded: string | undefined, timer: ReturnType<typeof setTimeout> | undefined, asking = 0, listTop = 0;

	const head = h("header", null), list = hc("div", "ru-list"), pane = hc("div", "ru-read"), foot = hc("div", "ru-foot");
	const el = h("section", { class: "ru-page ade-sheet", role: "region", "data-hush": "", "aria-label": m.ru_title() }, head, list, pane, foot);
	const step = sheet(() => { if (!back()) leave(true); else if (!el.hasAttribute("data-aside")) step(true); });

	const rec = (id: string | undefined) => (id === undefined ? undefined : (view?.rules.find((r) => r.id === id) ?? seen.get(id)));
	const there = (id: string) => Boolean(view?.rules.some((r) => r.id === id));
	const groupOf = (r: RuleView): Group => (!live(r) ? "ended" : r.kind === "rule" ? "rules" : "prefs");
	const placed = () => new Set(Object.values(places).flat());
	/** The entries that came in since the rows took their places: they wait for his press. */
	const held = () => ((has) => (view?.rules ?? []).filter((r) => !has.has(r.id)))(placed());
	/** New first, else the newest first. */
	function place() {
		const all = view!.rules, by = (g: Group) => all.filter((r) => groupOf(r) === g).sort((a, b) => (g === "ended" ? (b.ended?.at ?? b.since) - (a.ended?.at ?? a.since) : Number(b.unseen ?? false) - Number(a.unseen ?? false) || b.since - a.since)).map((r) => r.id);
		places = { rules: by("rules"), prefs: by("prefs"), ended: by("ended") };
		shownRev = view!.rev;
	}
	const first = () => places.rules[0] ?? places.prefs[0] ?? (unfolded ? places.ended[0] : undefined);
	/** Which entry the reading column shows: a wide window always has one. */
	const at = () => open ?? (compact.matches ? undefined : first());
	const level = () => (form || (compact.matches && open !== undefined) ? "read" : "list");

	// ---------- the server ----------
	const said = (path: string, body?: Record<string, unknown>) => ask(path, body).then((a) => (a.status >= 500 ? undefined : a), () => undefined);
	function take(next: RulesView) {
		const start = !view;
		view = next;
		for (const r of next.rules) seen.set(r.id, r);
		for (const id of [...just.keys()]) if (there(id) && live(rec(id)!)) just.delete(id); // brought back elsewhere
		if (start) place();
		else if (!held().length) shownRev = next.rev;
	}
	async function refresh() {
		clearTimeout(timer);
		const mine = ++asking, answer = await ask("rules").catch(() => undefined);
		if (closed || mine !== asking) return;
		const next = answer?.ok && Array.isArray(answer.body.rules) ? viewOf(answer.body) : undefined, was = failed, start = !view;
		if (next) {
			const same = JSON.stringify(next) === JSON.stringify(view), told = lost && !busy;
			failed = undefined;
			read = now();
			take(next);
			if (told) settle(next);
			if (!same || was || start || told) draw(start && el.contains(document.activeElement) ? (compact.matches || !at() ? "title" : `row:${at()}`) : undefined);
		} else {
			failed = answer && answer.status < 500 ? "refused" : "lost";
			if (was !== failed) draw(start && !was ? "again" : undefined);
		}
		watch();
	}
	const watch = () => {
		clearTimeout(timer);
		if (!closed) timer = setTimeout(() => (document.hidden || busy || el.hasAttribute("data-aside") ? watch() : void refresh()), POLL);
	};
	/** sb answers again: whether the act whose answer was lost has been done. */
	function settle(v: RulesView) {
		const it = lost!;
		lost = note = undefined;
		it.done(v) ? it.then() : (note = { id: it.id ?? "new", text: it.id === undefined ? m.ru_not_added() : m.ru_not_done(), alert: true });
	}
	const absorb = (r: unknown) => {
		if (!r || !view) return;
		const next = entryOf(r), known = there(next.id);
		view = { ...view, rules: known ? view.rules.map((x) => (x.id === next.id ? next : x)) : [...view.rules, next] };
		seen.set(next.id, next);
	};
	/** Sends one act: once, and never again by itself. `then` runs when it is done, now or when a lost answer turns out so. */
	async function send(path: string, body: Record<string, unknown>, o: { form?: Form; id?: string; done(v: RulesView): boolean; then(answer?: Answer): void; stale?(r: RuleView, c?: RuleChange): void }) {
		if (busy || failed || !view) return;
		const of = o.id ?? "new";
		[busy, note, lost] = [true, undefined, undefined];
		++asking; // a read from before the act says nothing of it
		draw();
		const a = await said(path, body);
		if (closed) return;
		[busy, turnedAt] = [false, now()];
		if (!a) {
			lost = o;
			note = { id: of, text: m.ru_no_reply(), alert: true };
			draw();
			return void refresh();
		}
		if (a.ok) {
			absorb(a.body.rule);
			o.then(a);
			draw("next");
			return void refresh();
		}
		const { rule, changed, clash } = a.body as { rule?: RuleView; changed?: RuleChange; clash?: string };
		if (a.status === 409 && clash !== undefined) {
			const other = rec(clash);
			note = { id: of, alert: true, text: other ? m.ru_clash({ id: other.id, means: other.means }) : m.ru_clash_some(), ...(other && { act: [m.ru_clash_see(), () => show(other.id)] }) };
		} else if (a.status === 409 && rule) {
			absorb(rule);
			o.stale ? o.stale(entryOf(rule), changed) : (note = { id: of, text: m.ru_moved(), alert: true });
		} else {
			const reason = typeof a.body.reason === "string" ? a.body.reason : "";
			note = { id: of, alert: true, text: a.status === 403 ? m.ru_not_here() : a.status === 404 ? m.ru_gone() : m.ru_refused(), ...(a.status !== 403 && a.status !== 404 && reason && { more: `${m.ade_raw()} · ${reason}` }) };
		}
		draw();
		void refresh();
	}

	// ---------- his presses ----------
	/** He goes elsewhere: what he has seen told is done with. */
	const levelled = () => ((sure = false), here() && (note = undefined));
	function show(id: string) {
		if (level() === "list") listTop = list.scrollTop;
		levelled();
		[open, form] = [id, undefined];
		if (places.ended.includes(id)) unfolded = true;
		pane.scrollTop = 0;
		draw(compact.matches ? "title" : `row:${id}`);
	}
	function act(r: RuleView, what: Exclude<RuleAct, "edit">) {
		if (what === "delete" && !sure) return (sure = true), draw("no");
		sure = false;
		const mineIn = (v: RulesView) => v.rules.find((x) => x.id === r.id);
		void send(`rules/${encodeURIComponent(r.id)}/${what}`, { rev: r.rev }, {
			id: r.id,
			done: (v) => ((x) => (what === "delete" ? !x : what === "restore" ? Boolean(x && live(x)) : what === "undo" ? x?.state === "undone" : x?.state === "lifted"))(mineIn(v)),
			then: () => {
				if (what === "restore") return void just.delete(r.id);
				just.set(r.id, what);
				if (what === "delete") view = { ...view!, rules: view!.rules.filter((x) => x.id !== r.id) };
			},
		});
	}
	const begin = (rule?: RuleView) => mountForm({ rule, view: view!, now, changed: () => (here() && (note = undefined), drawHead(), drawActs()) });
	function edit(rule?: RuleView) {
		if (!view) return;
		if (level() === "list") listTop = list.scrollTop;
		levelled();
		form = (lost?.id === rule?.id && lost?.form) || begin(rule);
		pane.scrollTop = 0;
		draw(narrow() && rule ? "head" : "means");
	}
	function save() {
		const mine = form;
		if (!mine || busy || failed) return;
		const wrong = mine.wrong(), id = mine.id;
		if (wrong) return (note = { text: wrong[0], alert: true }), draw(wrong[1]), formNote.scrollIntoView({ block: "nearest" });
		const line = mine.line(), sent = mine.mark(), had = new Set(view!.rules.map((r) => r.id)), body = mine.body() as unknown as Record<string, unknown>, end = () => ((form && form !== mine && form.id === id) || mine.drop(), form === mine && (form = undefined)); // the slot may be another form's by now
		if (id !== undefined && Object.keys(body).length === 1) return end(), draw("title"); // nothing changed
		void send(id === undefined ? "rules" : `rules/${encodeURIComponent(id)}/edit`, body, {
			id, form: mine,
			done: (v) => (id === undefined ? v.rules.some((r) => !had.has(r.id) && r.means === line) : ((r) => Boolean(r && live(r) && sent.done(r)))(v.rules.find((r) => r.id === id))),
			then: (a) => {
				const got = id === undefined ? (rec((a?.body.rule as RuleView | undefined)?.id) ?? view!.rules.find((r) => !had.has(r.id) && r.means === line)) : rec(id), on = got && !sent.same(), here = form === mine;
				if (!on) end();
				else if (id !== undefined) mine.rebase(got);
				else (mine.moveTo(got), here && (form = begin(got)));
				if (on) note = { id: got.id, text: m.ru_saved_on(), alert: true };
				if (id !== undefined || !got) return;
				// His own new entry stands on top of its group: the one row his press puts among the others.
				placed().has(got.id) || places[groupOf(got)].unshift(got.id);
				if (here) open = compact.matches && !on ? undefined : got.id;
			},
			stale: (r, c) => {
				if (form !== mine) return void (note = { id, text: m.ru_moved(), alert: true });
				if (!mine.merge(r, c)) return void (form = undefined); // what he wrote stands on the ended entry (`left`)
				note = mine.asking() ? undefined : { id, text: m.ru_merged(), alert: true };
				pane.scrollTop = 0;
			},
		});
	}
	const cancel = () => (form?.drop(), lost && (lost.form = undefined), levelled(), (form = undefined), draw(open === undefined || !compact.matches ? "add" : "title"));
	/** One level up, or false where there is none. A form that holds something of his is put aside on a phone; elsewhere it is kept, and opens again as he left it. */
	function back(): boolean {
		if (el.hasAttribute("data-aside")) return false;
		if (sure) levelled();
		else if (form) {
			if (form.touched() && fold(el)) return true;
			levelled();
			form = undefined;
		} else if (compact.matches && open !== undefined) {
			const from = open;
			levelled();
			open = undefined;
			draw(`row:${from}`);
			return true;
		} else return false;
		draw(level() === "read" || !compact.matches ? "title" : "add");
		return true;
	}
	async function reload() {
		busy = true;
		draw();
		const a = await said("toolbox/reload", {});
		if (closed) return;
		busy = false;
		const agents = a?.ok ? ((a.body.question as { agents?: { name: string; busy: boolean }[] } | undefined)?.agents ?? []) : [], of = (b: boolean) => listed(agents.filter((x) => x.busy === b).map((x) => x.name));
		reloaded = [of(false) && m.tb_now({ names: of(false) }), of(true) && m.tb_after({ names: of(true) })].filter(Boolean).join(" ") || m.ru_old_not();
		draw();
	}

	// ---------- the page ----------
	const button = (words: string, focus: string, press: () => void, o: { cls?: string; off?: boolean } = {}) => {
		const b = tap(`ru-btn ${o.cls ?? ""}`.trim(), words);
		put(b, "data-focus", focus);
		if (o.off || busy) put(b, "aria-disabled", "true");
		b.onclick = () => void (b.getAttribute("aria-disabled") === "true" || (ACTS.test(focus) && Math.abs(now() - turnedAt) < DEAF) || press());
		return b;
	};
	const card = (title: string, text: string, o: { icon?: true; acts?: Kid[] } = {}) => {
		const ico = o.icon && iconSlot(), top = h("h3", null, ico, title);
		if (ico) drawState(top, ico, "error");
		return h("section", { class: "ru-card", role: "status" }, top, h("p", null, text), o.acts && hc("div", "ru-acts", ...o.acts));
	};
	const again = () => button(m.ade_retry(), "again", () => void refresh(), { cls: "ru-solid" });
	const offline = () => failed && view && card(m.ru_unread_off(), m.ru_off({ time: clock(read!) }), { icon: true, acts: [again()] });
	/** Whether what he has open is what the note is of. */
	const here = () => !note || note.id === undefined || (form ? (form.id ?? "new") === note.id : !(compact.matches && open === undefined) && at() === note.id);
	const elsewhere = () => note && !here() && ((id, r) => button(m.ru_of({ means: r?.means ?? m.ru_add(), text: note.text }), "told", () => (r ? show(id) : edit()), { cls: "ru-held" }))(note.id!, rec(note.id));
	/** What he changed of an entry that has ended meanwhile. */
	function left(r: RuleView) {
		const his = view && !live(r) ? leftOf(r.id, view, now()) : [];
		return his.length > 0 && h("div", { class: "ru-card ru-note", role: "status" }, h("p", null, m.ru_over()), ...his.map(([name, words]) => h("p", null, h("small", null, name), " ", words)), hc("div", "ru-acts", button(m.ru_over_drop(), "letgo", () => (letGo(r.id), draw("title")))));
	}
	const noted = () => note && here() && h("div", { class: "ru-card ru-note", role: note.alert ? "alert" : "status" }, h("p", null, note.text), note.more && h("small", null, note.more), note.act && hc("div", "ru-acts", button(note.act[0], "see", note.act[1])));
	const addButton = () => view?.mayAdd && button(m.ru_add(), "add", () => edit(), { off: Boolean(failed) });
	function old() {
		const olds = view!.oldSessions, key = olds.map((o) => o.session).sort().join(" ");
		if (!olds.length || waved === key) return;
		const names = olds.length > 3 ? m.ru_names({ names: listed(olds.slice(0, 2).map((o) => o.name)), n: olds.length - 2 }) : listed(olds.map((o) => o.name), "and");
		return card(m.ru_old({ n: olds.length }), reloaded ?? m.ru_old_more({ names }), { acts: [!reloaded && button(m.tb_reload(), "reload", () => void reload(), { cls: "ru-solid", off: Boolean(failed) }), button(reloaded ? m.close() : m.tb_later(), "later", () => ((waved = key), draw("title")))] });
	}
	const empty = () => hc("div", "ru-none", hc("span", "ru-circle"), h("h2", null, m.ru_none()), h("p", null, m.ru_none_more()), !narrow() && addButton());
	const unread = () => hc("div", "ru-none", card(m.ru_unread(), failed === "refused" ? m.ru_unread_sb() : m.ru_unread_more(), { icon: true, acts: [again()] }));

	function row(id: string) {
		const r = rec(id)!, ended = there(id) ? just.get(id) : "delete", b = tap("ru-row", ...rowParts(r, now(), ended));
		put(b, "data-focus", `row:${id}`);
		put(b, "data-rule", id);
		if (!live(r) || ended) put(b, "data-over", "");
		if (r.unseen && live(r)) put(b, "data-new", "");
		if (!compact.matches && at() === id && !(form && form.id === undefined)) put(b, "aria-current", "true");
		b.onclick = () => show(id);
		return b;
	}
	/** Where the rows begin: what comes in above them moves none of them in a list he has scrolled. */
	const rowsAt = () => list.querySelector<HTMLElement>(".ru-group")?.offsetTop ?? 0;
	function drawList() {
		const top = list.scrollTop, from = rowsAt(), n = held().length;
		if (!view) return list.replaceChildren(...nodes(failed ? unread() : h("p", { class: "ru-dim", role: "status" }, m.loading())));
		if (!placed().size && !n) return list.replaceChildren(...nodes(offline(), old(), empty(), elsewhere()));
		const count = (g: Group) => (g === "ended" ? places.ended.filter((id) => there(id) && !live(rec(id)!)).length : view!.rules.filter((r) => groupOf(r) === g).length);
		const section = (g: "rules" | "prefs", words: string) => places[g].length > 0 && hc("section", "ru-group", h("h3", null, h("span", null, words), h("small", null, String(count(g)))), ...places[g].map(row));
		const turn = tap("ru-turn", h("span", null, m.ru_ended()), h("small", null, String(count("ended"))));
		put(turn, "aria-expanded", String(unfolded));
		put(turn, "data-focus", "ended");
		turn.onclick = () => ((unfolded = !unfolded), draw("ended"));
		list.replaceChildren(...nodes(offline(), old(),
			section("rules", m.ru_short()), section("prefs", m.ru_prefs()), places.ended.length > 0 && hc("section", "ru-group ru-past", turn, ...(unfolded ? places.ended.map(row) : [])),
			elsewhere(), n > 0 && button(m.ru_held({ n }), "held", () => (place(), draw("title")), { cls: "ru-held" }))); // under the rows, and in sight (rules.css)
		list.scrollTop = top && top + rowsAt() - from;
	}
	/** The buttons of what is open: under the title on a wide window, at the sheet's foot on a phone. */
	function actsOf(): Kid[] {
		const off = Boolean(failed);
		if (form) {
			const no = button(m.cancel(), "cancel", cancel), go = button(form.go(), "save", save, { cls: "ru-go", off });
			return narrow() ? [no, go] : [go, no];
		}
		const id = level() === "list" && compact.matches ? undefined : at(), r = rec(id);
		if (!r) return compact.matches && narrow() && view ? [addButton()] : [];
		if (!there(r.id)) return [];
		if (sure) return [hc("p", "ru-sure", m.ru_purge_ask()), button(m.ru_purge_no(), "no", () => ((sure = false), draw("act:delete"))), button(m.ru_purge_yes(), "yes", () => act(r, "delete"), { cls: "ru-solid", off })];
		const names: Record<RuleAct, () => string> = { undo: m.ru_unsay, edit: m.ru_edit, lift: r.kind === "preference" ? m.ru_drop : m.ru_lift, delete: m.ru_purge, restore: m.ru_restore };
		const mine = (live(r) ? (["undo", "edit", "lift"] as const) : just.has(r.id) ? (["restore"] as const) : (["delete", "restore"] as const)).filter((a) => r.may.includes(a));
		return mine.map((a, i) => button(names[a](), `act:${a}`, () => (a === "edit" ? edit(r) : act(r, a)), { cls: i === mine.length - 1 && a !== "delete" ? "ru-solid" : "", off }));
	}
	const wideActs = hc("div", "ru-acts");
	/** The buttons he sees and of which rev, and since when: what takes their place would get the second press of a double one, or one meant for what he read. */
	let stands = "", turnedAt = 0;
	function drawActs() {
		const acts = nodes(...actsOf()), low = narrow(), these = acts.map((x) => (x as HTMLElement).dataset?.focus).join() + rec(at())?.rev;
		if (stands !== these) [stands, turnedAt] = [these, now()];
		foot.hidden = !low || !acts.length;
		wideActs.hidden = low || !acts.length;
		(low ? foot : wideActs).replaceChildren(...acts);
	}
	const formNote = hc("div", "ru-said"), formHead = h("h2", { tabindex: "-1", "data-focus": "title" });
	function drawRead() {
		const top = pane.scrollTop, id = at(), r = rec(id);
		if (form) {
			formHead.textContent = form.title();
			formNote.replaceChildren(...nodes(offline(), noted()));
			const kids = [...(narrow() ? [] : [formHead]), form.el, formNote, wideActs];
			if (pane.children[pane.children.length - 3] !== form.el || pane.contains(formHead) === narrow()) (pane.replaceChildren(...kids), form.fit()); // in place while he types: a composition would end
			return;
		}
		const warn = hc("div", "ru-said", compact.matches && offline(), noted(), r && left(r));
		if (!view || !r || (compact.matches && open === undefined)) return pane.replaceChildren();
		if (!there(r.id)) pane.replaceChildren(...nodes(hc("div", "ru-top", h("h2", { tabindex: "-1", "data-focus": "title" }, r.means)), warn, hc("div", "ru-card", h("p", null, m.ru_is_deleted()))));
		else pane.replaceChildren(...nodes(...readRule(r, view, now(), { just: just.get(r.id), acts: wideActs, note: warn.children.length > 0 && warn })));
		pane.scrollTop = top;
	}
	function drawHead() {
		const low = narrow(), up = compact.matches && level() === "read" && !form, x = tap("x", "×"), title = (words: string) => h("h2", { tabindex: "-1", "data-focus": "head" }, words);
		put(x, "aria-label", m.close());
		put(x, "data-focus", "x");
		x.onclick = () => leave(true);
		const all = () => {
			const b = tap("ru-up", m.ru_all());
			put(b, "data-focus", "up");
			b.onclick = () => void back();
			return b;
		};
		head.replaceChildren(...nodes(up ? all() : title(form && low ? form.title() : m.ru_title()), !low && placed().size > 0 && addButton(), low ? x : button(m.tb_back(), "leave", () => leave(true))));
	}
	/** `want`: what the focus goes to; `next` where the pressed button is gone. */
	function draw(want?: string) {
		if (closed) return;
		const active = document.activeElement as HTMLElement | null, inside = Boolean(active && el.contains(active)), was = inside ? active!.dataset.focus : undefined, up = compact.matches && el.dataset.level === "read" && level() === "list";
		put(el, "data-level", level());
		el.toggleAttribute("data-solo", !form && (!view || (!placed().size && !held().length)));
		drawHead();
		drawList();
		drawActs();
		drawRead();
		if (up) list.scrollTop = listTop; // it was out of sight meanwhile
		const aim = (id: string | undefined) => (id === undefined ? undefined : [...el.querySelectorAll<HTMLElement>("[data-focus]")].find((x) => x.dataset.focus === id && !x.closest("[hidden]")));
		if (inside && active!.isConnected && (!want || want === "next")) return;
		const to = want && want !== "next" ? (aim(want) ?? aim("title") ?? aim("head")) : was !== undefined ? (aim(was) ?? aim("title") ?? aim("head")) : undefined;
		to?.focus({ preventScroll: !want?.startsWith("row:") });
	}
	el.addEventListener("keydown", (e) => e.repeat && e.key === "Enter" && e.preventDefault()); // held down it would press what has the focus by then
	const turned = () => ((sure = false), el.hasAttribute("data-aside") && !narrow() && fold(el, false), draw());
	compact.addEventListener?.("change", turned);
	const deaf = onNarrow(turned);
	psheet(el, { shut: () => leave(true), tab: "more", open: () => el.isConnected, holds: () => Boolean(form?.touched()), aside: (folded) => (step(!folded), folded || void refresh()) });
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
		// Told as he leaves, so 新 stays while he reads. One that is lost leaves them new, which the next visit tells again.
		if (shownRev !== undefined && [...placed()].some((id) => rec(id)?.unseen)) void ask("rules/seen", { rev: shownRev }).catch(() => {});
		gone(shownRev, focus);
	}
	return {
		el, leave,
		/** Brings a sheet that was put aside back. */
		unfold: () => void fold(el, false),
		/** The page under it goes elsewhere: what he put aside stays aside. */
		away: () => void (el.hasAttribute("data-aside") || leave()),
		/** A level up, or out; false with nothing to close. */
		escape: () => !el.hasAttribute("data-aside") && (back() || leave(true), true),
	};
}
export type RulesPage = ReturnType<typeof mountRules>;
