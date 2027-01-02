import type { AwayLook, AwayRow, PauseMet } from "../src/contracts/pause.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { covered } from "./adelimits.ts";
import { shortSpan, whenOf } from "./aderest.ts";
import { drawState, iconSlot, type State } from "./adestate.ts";
import { sheet } from "./backstack.ts";
import { draftBox, wentOff } from "./composer.ts";
import { copyText } from "./copy.ts";
import { h, hc, type Kid, put, tap } from "./dom.ts";
import { noun } from "./nouns.ts";
import { pauseRefusal } from "./pauserefusal.ts";
import { cut, longWords, markOf, pauseLine } from "./pausewords.ts";
import { type Answer, post } from "./post.ts";
import { psheet } from "./psheet.ts";
import { aim } from "./render.ts";
import type { Route } from "./router.ts";
import { m } from "./sentences.ts";

// The pane 「掛起」 (docs/specs/2027-01-01-one-pause.md, section 8): the only list of paused work in ADE, at the right of the conversation, a sheet on a phone. A chunk of its own, loaded with paused.css when its door is first pressed.
// What the page says after a press comes from sb's answer and the snapshot that follows, never from the press. Every text a main wrote is text alone.

export interface PausedDeps {
	/** It shut by its own ×, Escape, Back or a swipe: ade.ts tells the door. */
	shut(): void;
	/** He goes to a conversation: what stands over it goes, since its address may be there already. */
	talk?(): void;
	post?(path: string, body: Record<string, unknown>): Promise<Answer>;
	now?(): number;
}
export type Paused = ReturnType<typeof mountPaused>;

const DAY = 86_400_000;
/** What he was told after a press, and of which pause: its session and `at`, so that a note about an older one goes. `is`: what the snapshot says itself once it is here. */
interface Note { at: number; text: string; is?: "asked" | "held"; /** What its row was when it did not go, or was not sure to: once that changes the note is done. */ of?: string }
const sign = (r: AwayRow) => JSON.stringify([r.state, r.status, r.hold?.stopping]);
const pauseAt = (r: AwayRow) => r.hold?.at ?? r.since;
/** The contract's order, which `needs` and `rows` each have: without a condition first, the oldest first; then by the time they come back. */
const order = (a: AwayRow, b: AwayRow) => Number(Boolean(a.condition)) - Number(Boolean(b.condition)) || (a.condition ? a.condition.until - b.condition!.until : a.since - b.since);
const sessionRoute = (r: AwayRow): Route => ({ view: "session", ws: r.workspace, key: r.session });

/** Puts `kids` in `host`; the focus that was on one of them is on the one of the same class after it, else on `or`. */
function swap(host: HTMLElement, kids: (Node | string)[], or?: HTMLElement | null) {
	const at = document.activeElement as HTMLElement | null, mine = at && at !== host && host.contains(at) ? at.className : undefined;
	host.replaceChildren(...kids);
	if (mine !== undefined) ((mine && host.querySelector<HTMLElement>(`.${mine.split(" ")[0]}`)) || or)?.focus({ preventScroll: true });
}
/** The link of one met, in the words of its state; else sb's own words. */
export function metWords({ what, name }: PauseMet): string {
	if (what === "time") return m.pu_met_time();
	if (what === "message") return m.pu_met_message();
	if (what === "answer") return m.pu_met_answer();
	const [, link, state] = /^(\S+) (landed|dropped|returned|ambiguous)$/.exec(what) ?? [];
	const of = { name: link?.startsWith("train:") ? `${noun("role_train")} ${link.slice(6)}` : cut(name ?? link ?? "") };
	return state === "landed" ? m.pu_met_landed(of) : state === "dropped" ? m.pu_met_dropped(of) : state === "returned" ? m.pu_met_returned(of) : state ? m.pu_met_ambiguous(of) : cut(what);
}
/** One wait of the opened one: what is to be done, or whose result nothing here names. */
export const waitWords = ({ link, name, unnamed }: NonNullable<AwayLook["waitsFor"]>[number]) => ((of) => (unnamed ? m.pu_item_unnamed(of) : link.startsWith("train:") ? m.pu_item_train(of) : m.pu_item(of)))({ what: cut(name ?? link) });
/** The times he can pick without typing one, those still ahead. */
function times(at: number): [number, string][] {
	const day = (plus: number, hour: number) => { const t = new Date(at); t.setDate(t.getDate() + plus); return t.setHours(hour, 0, 0, 0); };
	const monday = (8 - new Date(at).getDay()) % 7 || 7;
	const all: [number, string][] = [[day(0, 18), m.pu_until_today()], [day(1, 8), m.pu_until_tomorrow()], ...(monday > 1 ? [[day(monday, 8), m.pu_until_monday()] as [number, string]] : [])];
	return all.filter(([t]) => t > at);
}
const mark = (state: State, ...kids: Kid[]) => ((ico, row) => (row.append(ico), row.append(...(kids.filter(Boolean) as Node[])), drawState(row, ico, state), row))(iconSlot(), hc("p", "pz-mark"));

export function mountPaused({ shut, talk: toTalk, post: send = post, now = Date.now }: PausedDeps) {
	const up = tap("pz-up"), title = h("h2", { tabindex: "-1" }), x = tap("x", "×"), list = hc("div", "pz-list"), read = hc("div", "pz-read"), foot = hc("div", "pz-foot");
	const el = h("aside", { class: "pz ade-sheet", "data-hush": "" }, h("header", null, up, title, x), list, read, foot);
	el.hidden = true;
	let net: Net | undefined, live = true, piece: string | undefined, flying: string | undefined, menu = false, other = false, under = false, late = false, scrolled = 0;
	const notes = new Map<string, Note>();
	const all = () => (net?.away ? [...net.away.needs, ...net.away.rows] : []);
	const find = (session: string | undefined) => all().find((r) => r.session === session);

	// ---------- the list ----------
	const groups = (["wait", "cond"] as const).map((key) => {
		const name = h("h3", null), count = hc("span", "pz-count"), ul = h("ul", null);
		return { key, name, count, ul, el: h("section", { "data-group": key }, hc("div", "pz-group", name, count), ul) };
	});
	const none = hc("p", "pz-none"), rows = new Map<string, ReturnType<typeof make>>();
	list.append(none);
	function make(session: string) {
		const ico = iconSlot(), name = tap("pz-name"), rest = hc("span", "pz-rest"), go = tap("pz-go"), li = h("li", { class: "pz-row", "data-session": session }, ico, hc("span", "pz-words", name, rest));
		name.onclick = () => open(session);
		go.onclick = () => { const r = find(session); if (r) void press(r, "board/wake", {}); };
		return { li, ico, name, rest, go, drawn: "" };
	}
	/** What stands in the list, with the group each is in. While his pointer or the keyboard's focus is there no row moves under him: each keeps its place and says what became of it. */
	let shown: { r: AwayRow; cond: boolean }[] = [];
	const held = () => under || ((at) => Boolean(at && list.contains(at) && at.matches(":focus-visible")))(document.activeElement);
	function settle(free: boolean) {
		const next = all().sort(order).map((r) => ({ r, cond: Boolean(r.condition) }));
		const places = (a: typeof shown) => a.map((s) => `${s.r.session} ${s.cond}`).join();
		late = false;
		if (free || !held() || !shown.length) return (shown = next);
		const fresh = new Map(next.map((s) => [s.r.session, s.r]));
		shown = shown.map((s) => ({ ...s, r: fresh.get(s.r.session) ?? s.r }));
		late = places(shown) !== places(next);
		return shown;
	}
	const catchUp = () => void (late && !held() && draw());
	list.addEventListener("pointerenter", () => (under = true));
	list.addEventListener("pointerleave", () => ((under = false), catchUp()));
	list.addEventListener("focusout", () => void (late && setTimeout(catchUp))); // the focus is nowhere for a moment while it moves
	/** The command that opens by hand one sb could not open. */
	const command = (r: AwayRow) => {
		if (r.state !== "failed" || !r.command) return [];
		const copy = tap("pz-copy", m.pu_copy());
		copy.onclick = () => void copyText(r.command!);
		return [h("code", { class: "pz-cmd" }, r.command), copy];
	};
	/** A link to a conversation; one that opens in a new tab or window changes nothing here. */
	const leads = (e: MouseEvent) => void (e.metaKey || e.ctrlKey || e.shiftKey || (covered() && close(), toTalk?.()));
	/** The second line: what he must answer leads to its conversation. */
	const lineOf = (r: AwayRow) => {
		const words = pauseLine(r, now());
		if (!words) return [];
		if (!r.need) return [hc("span", "pz-line", words)];
		const a = hc("a", "pz-line", words);
		aim(a, sessionRoute(r));
		a.onclick = leads;
		return [a];
	};
	function fill(r: AwayRow) {
		const row = rows.get(r.session) ?? make(r.session), gone = !find(r.session), long = r.state === "long", since = long ? h("b", null, longWords(r, now())) : shortSpan(now() - r.since), note = notes.get(r.session)?.text;
		rows.set(r.session, row);
		const drawn = JSON.stringify([r, note, String(long ? longWords(r, now()) : since), pauseLine(r, now())]);
		row.name.textContent = cut(r.name, 120);
		row.li.toggleAttribute("data-hollow", Boolean(r.hold?.stopping));
		drawState(row.li, row.ico, markOf(r));
		if (drawn !== row.drawn) {
			row.drawn = drawn;
			swap(row.rest, [...lineOf(r), hc("span", "pz-sub", since, ` · ${cut(r.project, 60)}`), ...command(r), ...(note ? [h("p", { class: "pz-note", role: "status" }, note)] : [])], row.name);
		}
		if (r.hold?.stopping || r.status === "wake") {
			if (document.activeElement === row.go) row.name.focus({ preventScroll: true });
			row.go.remove();
		}
		else {
			if (!row.li.contains(row.go)) row.li.append(row.go);
			row.go.textContent = m.pu_go();
			row.go.disabled = gone || !live || Boolean(flying);
		}
		return row.li;
	}
	function drawList(free: boolean) {
		const places = settle(free);
		for (const g of groups) {
			const mine = places.filter((s) => s.cond === (g.key === "cond"));
			[g.name.textContent, g.count.textContent] = [g.key === "wait" ? m.pu_wait() : m.pu_cond(), String(mine.length)];
			if (!mine.length) g.el.remove();
			else if (!list.contains(g.el)) list.insertBefore(g.el, g.key === "wait" ? list.firstElementChild : none);
			mine.forEach((s, i) => { const li = fill(s.r); if (g.ul.children[i] !== li) g.ul.insertBefore(li, g.ul.children[i] ?? null); });
			for (const li of [...g.ul.children].slice(mine.length)) li.remove();
		}
		for (const session of [...rows.keys()]) if (!places.some((s) => s.r.session === session)) rows.delete(session);
		none.textContent = m.pu_none();
		none.hidden = places.length > 0;
	}

	// ---------- one, opened ----------
	/** What `board/look` said of the opened one, or why it said nothing; `of`: the facts it was read for. */
	let seen: { session: string; of: string; look?: AwayLook; error?: string } | undefined, drawn = "";
	function look(r: AwayRow) {
		const of = JSON.stringify([pauseAt(r), r.state, r.status, r.hold?.met?.length]);
		if (seen?.session === r.session && seen.of === of) return;
		const mine = (seen = { session: r.session, of, look: seen?.session === r.session ? seen.look : undefined } as NonNullable<typeof seen>);
		void send("board/look", { session: r.session }).catch((): Answer => ({ ok: false, status: 0, body: {} })).then((a) => {
			if (seen !== mine) return;
			if (a.ok) mine.look = (a.body as unknown as { look: AwayLook }).look;
			else mine.error = a.status ? pauseRefusal(a) : m.pu_unread();
			draw();
		});
	}
	function drawRead(r: AwayRow) {
		const got = seen?.session === r.session ? seen : undefined, l = got?.look, at = now();
		const sig = JSON.stringify([r, l, got?.error, at - (at % 60_000)]);
		if (sig === drawn) return;
		drawn = sig;
		const state = mark(markOf(r), h("b", null, r.state === "long" ? longWords(r, at) : at - r.since < 60_000 ? m.pu_fresh() : m.pu_for({ span: shortSpan(at - r.since) })), lineOf(r)[0] ?? h("span", null, m.pu_wait()));
		state.className = "pz-state";
		state.toggleAttribute("data-long", r.state === "long");
		state.toggleAttribute("data-hollow", Boolean(r.hold?.stopping));
		// What the work itself waits for: under his pause that is what it was waiting for.
		const on = [...new Set(l?.waitsFor?.map(waitWords))], waits = on.length ? on : [cut(r.why)], latest = m.pu_latest({ time: whenOf(r.hold ? r.hold.due : (r.condition?.until ?? r.until), at) });
		const met = [...new Map((l?.hold?.met ?? r.hold?.met ?? []).map((x) => [x.what, x])).values()];
		const card = hc("section", "pz-card", h("h4", null, r.hold ? m.pu_was() : m.pu_is()), ...waits.map((words) => mark(r.condition?.by === "time" && !r.hold ? "wake" : "wait", h("span", null, words), h("small", null, latest))),
			met.length ? h("h4", null, m.pu_met()) : null, ...met.map((x) => mark("done", h("span", null, metWords(x)), h("small", null, whenOf(x.at, at)))));
		const by = r.hold ? "boss" : (r.by ?? "sb"), who = { time: whenOf(r.since, at) };
		const fact = (name: string, value: string) => h("div", null, h("dt", null, name), h("dd", null, value));
		const facts = h("dl", null, fact(m.pu_by(), by === "boss" ? m.pu_by_you(who) : by === "sb" ? m.pu_by_sb(who) : by === "main" ? m.pu_by_main(who) : m.pu_by_tab(who)),
			r.hold?.why ? fact(m.pu_reason(), cut(r.hold.why, 300)) : null, l?.mail ? fact(m.pu_mail(), l.mail === 1 ? m.pu_mail_one() : m.pu_mail_n({ n: l.mail })) : null, fact(m.pu_project(), cut(r.project, 60)));
		const talk = hc("a", "pz-talk", m.pu_talk());
		aim(talk, sessionRoute(r));
		talk.onclick = leads;
		const words = l ? [h("h4", null, m.pu_last()), h("p", { class: "pz-answer" }, l.answer ? cut(l.answer, 2000) : m.board_away_silent()),
			...(l.todos.length ? [h("h4", null, m.pu_todos()), h("ul", { class: "pz-todos" }, ...l.todos.map((t) => h("li", { "data-done": String(t.status === "completed") }, `#${t.id} ${cut(t.subject)}`)))] : [])] : [h("p", { class: "pz-answer", role: "status" }, got?.error ?? m.board_away_reading())];
		swap(read, [h("h3", { class: "pz-title", tabindex: "-1" }, cut(r.name, 120)), state, ...command(r), card, facts, talk, ...words]);
	}

	// ---------- its foot ----------
	/** The box, the buttons, the times and the note of the opened one, made once for each that he opens, so that a snapshot takes neither his words nor the focus. */
	let bar: ReturnType<typeof footOf> | undefined;
	function footOf(session: string) {
		const box = h("textarea", { rows: "1", maxlength: "2000", placeholder: m.board_away_words(), "aria-label": m.board_away_words() }), acts = hc("div", "pz-acts"), whens = hc("div", "pz-menu"), note = h("p", { class: "pz-note", role: "status" });
		const when = h("input", { class: "pz-date", type: "datetime-local", "aria-label": m.pu_until_other() });
		foot.replaceChildren(box, acts, whens, note);
		return { session, box, take: draftBox(session, box), acts, whens, note, when, drawn: "" };
	}
	function drawFoot(r: AwayRow) {
		const mine = bar?.session === r.session ? bar : (bar = footOf(r.session)), busy = Boolean(r.hold?.stopping) || r.status === "wake", note = notes.get(r.session)?.text;
		mine.box.hidden = busy;
		mine.take(); // its conversation writes the same draft
		if (mine.note.textContent !== (note ?? "")) {
			mine.note.textContent = note ?? "";
			if (note) mine.note.scrollIntoView({ block: "nearest" });
		}
		mine.note.hidden = !note;
		foot.hidden = busy && !note;
		const at = now(), long = r.state === "long", timed = !busy && !long && r.state !== "failed";
		if (!timed) menu = other = false;
		mine.whens.hidden = !menu;
		const sig = JSON.stringify([busy, long, r.state, Boolean(r.condition), menu, other, menu && times(at)]);
		if (sig !== mine.drawn) {
			mine.drawn = sig;
			const button = (cls: string, words: string, go: (r: AwayRow) => void) => { const b = tap(cls, words); b.onclick = () => { const now = find(mine.session); if (now) go(now); }; return b; };
			const pause = (r: AwayRow, until?: number) => { menu = other = false; void press(r, "board/pause", until === undefined ? {} : { until }); };
			const resume = button("pz-resume", m.pu_go(), (r) => { const text = mine.box.value.trim(); void press(r, "board/wake", text ? { text } : {}); });
			const until = button("pz-when", m.pu_until(), () => { menu = !menu; other = false; draw(); });
			until.setAttribute("aria-expanded", String(menu));
			const second = long ? button("pz-keep", m.pu_keep(), (r) => void press(r, "board/keep", {})) : timed ? (r.condition ? hc("span", "pz-split", button("pz-hold", m.pu_hold(), (r) => pause(r)), until) : until) : undefined;
			swap(mine.acts, busy ? [] : [resume, ...(second ? [second] : [])], read.querySelector<HTMLElement>(".pz-title"));
			const till = (r: AwayRow, to: number) => {
				const from = now();
				if (to > from && to <= from + 30 * DAY) return pause(r, to);
				notes.set(r.session, { at: pauseAt(r), text: m.pu_until_bad() });
				draw();
			};
			const set = button("pz-set", m.pu_until_set(), (r) => till(r, new Date(mine.when.value).getTime()));
			const type = button("pz-type", m.pu_until_other(), () => { other = !other; draw(); });
			swap(mine.whens, menu ? [h("p", null, m.pu_until_head()), ...times(at).map(([t, words]) => button(`pz-time-${t} pz-time`, words, (r) => till(r, t))), type, ...(other ? [hc("div", "pz-other", mine.when, set)] : [])] : [], mine.acts.querySelector<HTMLElement>(".pz-when"));
			type.classList.add("pz-time");
		}
		for (const b of foot.querySelectorAll<HTMLButtonElement>("button")) b.disabled = !live || Boolean(flying);
	}

	// ---------- presses ----------
	async function press(r: AwayRow, path: "board/wake" | "board/keep" | "board/pause", body: Record<string, unknown>) {
		if (flying || !live) return;
		let at = pauseAt(r);
		const from = document.activeElement as HTMLElement | null, mine = Boolean(from && el.contains(from));
		flying = r.session;
		notes.delete(r.session);
		draw();
		const a = await send(path, { session: r.session, ...body }).catch((): Answer => ({ ok: false, status: 0, body: {} }));
		flying = undefined;
		let text: string, is: Note["is"], of: string | undefined;
		if (!a.ok) [text, of] = [pauseRefusal(a, path === "board/pause"), sign((a.status && find(r.session)) || r)];
		else if (path === "board/wake") {
			[text, is] = [a.body.status === "waiting for room" ? m.pu_room() : a.body.status === "already asked" ? m.pu_already() : m.pu_asked(), "asked"];
			if (body.text) wentOff(r.session, String(body.text));
		} else if (path === "board/pause") [text, is, at] = [m.pu_held_ok(), "held", (a.body as { hold?: { at: number } }).hold?.at ?? at];
		else text = m.pu_kept_ok();
		notes.set(r.session, { at, text, is, of });
		draw();
		rows.get(r.session)?.li.querySelector(".pz-note")?.scrollIntoView({ block: "nearest" });
		// A button that was off lost the focus: it is on that one again, or on what stands in its place.
		if (mine && (!document.activeElement || document.activeElement === document.body)) (from!.isConnected ? from! : piece === undefined ? (rows.get(r.session)?.name ?? title) : read.querySelector<HTMLElement>(".pz-title"))?.focus({ preventScroll: true });
	}

	// ---------- the whole ----------
	/** `free`: his own press changed what is shown, so the rows take their places at once. */
	function draw(free = false) {
		if (el.hidden) return;
		const on = document.activeElement, mine = !on || on === document.body || el.contains(on);
		for (const [session, n] of notes) {
			const r = find(session);
			if (!r || pauseAt(r) > n.at || (n.is === "asked" && r.status === "wake") || (n.is === "held" && r.hold?.at === n.at) || (n.of !== undefined && n.of !== sign(r))) notes.delete(session);
		}
		const r = find(piece), left = piece !== undefined && !r;
		if (left) piece = undefined;
		[up.textContent, title.textContent] = [`‹ ${m.pu_door()}`, m.pu_door()];
		put(el, "aria-label", m.pu_door());
		x.setAttribute("aria-label", m.close());
		up.hidden = !r;
		title.hidden = Boolean(r);
		list.hidden = Boolean(r);
		read.hidden = foot.hidden = !r;
		drawList(free || Boolean(r));
		if (r) (look(r), drawRead(r), drawFoot(r));
		else if (left && mine) title.focus(); // never out of the message box he writes in
	}
	function open(session: string) {
		scrolled = list.scrollTop;
		piece = session;
		[menu, other, drawn] = [false, false, ""];
		if (seen) seen.of = ""; // it is read again, and what was read stands until then
		draw(true);
		read.scrollTop = 0;
		read.querySelector<HTMLElement>(".pz-title")?.focus();
	}
	function toList() {
		const from = piece;
		piece = undefined;
		menu = other = false;
		draw(true);
		list.scrollTop = scrolled;
		(rows.get(from!)?.name ?? title).focus();
	}
	function hide() {
		el.hidden = true;
		piece = undefined;
		under = menu = other = false;
		step(false);
	}
	function close() {
		if (el.hidden) return;
		hide();
		shut();
	}
	const step = sheet(() => {
		if (el.hidden) return;
		if (piece === undefined) return close();
		toList();
		step(true);
	});
	up.onclick = toList;
	x.onclick = close;

	return {
		el, hide,
		show() {
			el.hidden = false;
			step(true);
			psheet(el, { shut: close, tab: "paused", open: () => !el.hidden });
			draw(true);
		},
		/** The snapshot as it is now; `up`: sb answers the page. */
		draw(next: Net | undefined, up: boolean) {
			if (up && !live && seen?.error) seen = undefined; // what could not be read is asked for again
			[net, live] = [next, up];
			draw();
		},
		/** One level up, then shut; false when it does not stand. */
		escape(): boolean {
			if (el.hidden) return false;
			if (menu) ((menu = other = false), draw());
			else if (piece !== undefined) toList();
			else close();
			return true;
		},
	};
}
