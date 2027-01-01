import { SHIP_WORDS, type ShipEntryView, type ShipLog, type ShipNet, type ShipView } from "../src/contracts/ship.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { inAde, narrow, onNarrow } from "./adelimits.ts";
import { sheet } from "./backstack.ts";
import { h, hc, type Kid, nodes, put, tap } from "./dom.ts";
import { type Answer, get, newId, post } from "./post.ts";
import { psheet, raise } from "./psheet.ts";
import { m } from "./sentences.ts";
import { type Act, cut, line, readOf, sent, settle, stateOf, word } from "./shiplines.ts";
import { gonePiece, type Piece, pieceOf } from "./shippiece.ts";
import { type Ctx, first, type Group, isNew, listOf, type NoteAt, sideOf, waitsHere, when } from "./shipread.ts";

// 上線清單 of one repository (docs/specs/2027-01-01-ship-registry.md, "What he sees"; what the server says and his presses: src/contracts/ship.ts): what waits for him, what is under way, what is live, what came back and why. A chunk of its own with ship.css,
// opened by a row of ADE's list (ade.ts) or a chip of the Dashboard (main.ts). In ADE it stands beside the list, or is a sheet with one step of Back a level on a phone; over the Dashboard it is a dialog. It reads the snapshot alone; only a log is asked for.
// A press can ship to every place he has. So it names what he saw, it does nothing for a moment after what stands there has changed, and the same press sent again after a lost reply is the same one to the server.

/** A read without a body, his presses with one. */
export type Ask = (path: string, body?: Record<string, unknown>) => Promise<Answer>;
const fromServer: Ask = (path, body) => (body ? post(path, body) : get(path));
export interface ShipDeps {
	repo: string; piece?: string; net: Net;
	/** Puts the page where it belongs, once what was open is shut. */
	stand(page: HTMLElement): void;
	/** The page is off; `back`: whether the focus is to go back to what opened it. */
	gone(back: boolean, repo: string): void;
	/** It shows another repository now. */
	turned?(): void;
	/** Connects to sb again. */
	again?(): void;
	now?(): number; ask?: Ask;
	/** sb is not reached, as the page knows it (main.ts). */
	lost?(): boolean;
}
export type ShipPage = ReturnType<typeof mountShip>;

/** How long what has just come into its place takes no press. */
const DEAF = 500;
/** How long a press that was taken stays off while the snapshot does not tell of it yet. */
const TAKEN = 10_000;
/** What a press came to. `in`: the piece it was pressed in. `done`: sb's words for what it did, until its net shows it. `stood`: how what it speaks of stands, for as long as the note holds. `shown`: what he was told last, and where. */
interface Note { key: string; repo: string; act: Act; at: NoteAt; in?: string; text: string; alert: boolean; done?: string; stood: string; since: number; shown?: string }
export const forget = () => sent.clear();

export function mountShip({ repo, piece, net, stand, gone, turned = () => {}, again = () => {}, now = Date.now, ask = fromServer, lost = () => document.body?.dataset?.stale === "true" }: ShipDeps) {
	const compact = matchMedia("(max-width: 839px)");
	let all = net, ship: ShipNet = net.ship ?? { repos: [] }, id = repo, open = piece || undefined, heard = now(), stale = lost(), closed = false, busy: string | undefined, listTop = 0, timer: ReturnType<typeof setTimeout> | undefined;
	let note: Note | undefined;
	/** The plan he has open, and whether another took its place meanwhile. */
	let planned = ship.plan?.id, fresh = false;
	const unfolded = new Set<string>(), logs = new Map<string, ShipLog | "lost" | undefined>();
	/** Where each entry stands while he is on the list; one that came meanwhile has no place yet. */
	let kept = new Map<string, Group>(), under = false;

	const head = h("header", null), list = hc("div", "sh-list"), pane = hc("div", "sh-read");
	const el = h("section", { class: "sh-page", role: "region", "data-hush": "" }, head, list, pane);
	const step = sheet(() => { back() ? step(true) : leave(true); });
	const view = (): ShipView | undefined => ship.repos.find((v) => v.id === id);
	const level = () => (compact.matches && open !== undefined && view() ? "read" : "list");

	// ---------- where the rows stand ----------
	const natural = (e: ShipEntryView): Group | undefined => (e.state === "live" || e.state === "gone" ? undefined : e.state);
	/** The pointer is over the list, or the keyboard's focus is on a row of it: no row moves under him, and each says what became of it. */
	const held = () => under || ((at) => Boolean(at && list.contains(at) && at.matches(":focus-visible")))(document.activeElement);
	/** Puts each entry where it belongs; whether any moved by it. */
	function place(): boolean {
		if (held() && kept.size) return false;
		const before = JSON.stringify([...kept]);
		kept = new Map((view()?.entries ?? []).flatMap((e) => ((g) => (g ? [[e.id, g] as const] : []))(natural(e))));
		return before !== JSON.stringify([...kept]);
	}

	// ---------- his presses ----------
	const repoPath = (act: Act) => (act.do === "plan" || act.do === "answer" ? `ship/${act.do}` : `ship/${encodeURIComponent(id)}/${act.do}`);
	const keyOf = (act: Act) => `${repoPath(act)} ${JSON.stringify(act.body)}`, acts = new Map<string, Act>();
	/** Where a button of this kind stands, and its answer. */
	const placeOf = (act: Act): NoteAt => (act.do === "plan" ? "where" : act.do === "go" && act.body.on === "lane" ? "stop" : "piece");
	async function press(act: Act) {
		if (stale) return; // it went while his finger was down
		settle(ship);
		const key = keyOf(act), repo = id, at = placeOf(act), had = sent.get(key), mine = had && had.done === undefined ? had : { id: newId(), repo, act, was: stateOf(ship, repo, act), read: readOf(ship, repo, act) };
		const told = (text: string, more: Partial<Note> = {}) => void (note = { key, repo, act, at, in: where, text, alert: true, stood: stateOf(ship, repo, act), since: now(), ...more }), where = open;
		sent.set(key, mine);
		[busy, note] = [key, undefined];
		draw();
		const a = await ask(repoPath(act), { press: mine.id, ...act.body }).catch(() => undefined), error = a?.body.error, reason = typeof a?.body.reason === "string" ? cut(a.body.reason, 300) : "", next = a?.body.ship as ShipNet | undefined;
		if (a?.ok && typeof a.body.text === "string" && a.body.text) { // what sb says it did is shown once its net shows it too
			mine.done = now();
			told(m.sh_wait_net(), { alert: false, done: cut(a.body.text, 300), stood: mine.was });
		} else if (!a || a.ok || (a.status >= 500 && !(error && reason))) told(m.sh_unsure(), { stood: mine.was }); // the same press the next time
		else {
			if (error !== "unavailable") sent.delete(key);
			const moved = error === "changed" && Array.isArray(next?.repos);
			if (moved && !closed) take(next!);
			told(moved ? m.sh_moved() : reason || m.sh_refused());
		}
		busy = undefined;
		if (closed) return;
		turnedAt = now();
		judge();
		draw(note && here(note) ? "note" : undefined); // he may have gone elsewhere meanwhile: then it waits for him there
	}
	/** What the note says, by the net that is here now: sb's own words once the net shows what they tell of, and nothing once that has changed again. */
	function judge() {
		if (!note) return;
		const { act, repo, done } = note, state = stateOf(ship, repo, act);
		if (done !== undefined && shows(act, repo, state !== note.stood)) note = { ...note, text: done, done: undefined, stood: state };
		else if (state !== note.stood) note = undefined;
		else if (done !== undefined && now() - note.since >= TAKEN) sent.delete(note.key), (note.text = m.sh_not_seen());
	}
	/** Whether the net shows what a press did. `moved`: it is otherwise than at the press. */
	function shows(act: Act, repo: string, moved: boolean): boolean {
		if (!moved) return false;
		const v = ship.repos.find((x) => x.id === repo);
		if (act.do === "hold" || act.do === "go") {
			const stop = act.body.on === "lane" ? (v?.lane.state === "stopped" ? v.lane.stop : undefined) : v?.targets.find((t) => t.target === act.body.on)?.hold;
			return act.do === "hold" ? Boolean(stop) : stop?.since !== act.body.since; // under his pause there may be a stop of sb: another one
		}
		return act.do === "allow" || (act.do === "plan" ? ship.plan?.state === "asking" : !ship.plan || ship.plan.id === act.body.id);
	}
	/** The note as an element, if it belongs there, and whether it has its place in this drawing. */
	let stands = false;
	const here = (n: Note) => n.repo === id && (n.at !== "piece" || n.in === open);
	const noteAt = (at: NoteAt): Kid => {
		if (note?.at !== at || !here(note)) return false;
		stands = true;
		return h("p", { class: "sh-note", tabindex: "-1", "data-focus": "note" }, note.text);
	};

	// ---------- what the snapshot says ----------
	function take(next: ShipNet) {
		ship = next;
		if (open === "plan" && ship.plan && ship.plan.id !== planned) {
			fresh = ship.plan.state === "asking";
			pane.scrollTop = 0;
		}
		planned = ship.plan?.id;
		settle(ship);
		judge();
		place();
	}
	/** A log is read once, when he opens what it is of. */
	function logOf(run: string): ShipLog | "lost" | undefined {
		if (logs.has(run)) return logs.get(run);
		logs.set(run, undefined);
		void ask(`ship/${encodeURIComponent(id)}/run/${encodeURIComponent(run)}`).catch(() => undefined).then((a) => {
			logs.set(run, a?.ok && Array.isArray(a.body.lines) ? (a.body as unknown as ShipLog) : a?.status === 404 ? { run, lines: [], gone: true } : "lost");
			if (!closed) draw();
		});
		return undefined;
	}

	// ---------- the page ----------
	/** Since when the buttons stand where they do. */
	let turnedAt = 0, stood = "";
	const deaf = () => Math.abs(now() - turnedAt) < DEAF;
	const button = (words: string, focus: string, run: () => void, cls = "") => {
		const b = tap(`sh-btn ${cls}`.trim(), words);
		put(b, "data-focus", focus);
		b.onclick = run;
		return b;
	};
	const act = (words: string, a: Act, cls?: string) => {
		const key = keyOf(a), mine = sent.get(key), taken = mine?.done !== undefined && now() - mine.done < TAKEN, off = stale || Boolean(busy) || taken;
		acts.set(key, a);
		const b = button(busy === key ? m.sh_sending() : words, `act:${a.do}${a.do === "answer" ? `:${a.body.yes}` : ""}`, () => void (b.getAttribute("aria-disabled") === "true" || deaf() || press(a)), cls);
		put(b, "data-act", a.do);
		if (off) put(b, "aria-disabled", "true");
		return b;
	};
	const ctx = (v: ShipView): Ctx => ({
		v, ship, now: now(), ...(stale ? { stale: heard } : {}), low: narrow(), one: compact.matches, open, fresh, show: (key) => show(id, key), button, act, log: logOf,
		unfolded: (key) => unfolded.has(key), turn: (key) => (unfolded.delete(key) || unfolded.add(key), draw(`turn:${key}`)), groupOf: (e) => kept.get(e.id),
		note: noteAt,
		opener: (cls) => {
			const base = all.bases.find((b) => !b.box && b.label === v.project);
			if (!base) return undefined;
			const b = button(m.sh_open_agent(), "opener", () => {}, cls);
			[b.dataset.open, b.dataset.ws] = [base.tower ? "main" : "member", base.id]; // main.ts opens it, as ＋ in the list does
			return b;
		},
	});
	const offline = () => h("section", { class: "sh-card", role: "status" }, h("h3", null, m.sh_off()), h("p", null, line(m.sh_off_more, { time: when(heard, now()) })), hc("div", "sh-acts", button(m.ade_retry(), "again", again)));
	function drawHead(v: ShipView | undefined) {
		const name = m.sh_title({ name: cut(v?.repo ?? id, 60) }), up = level() === "read", x = tap("x", "×");
		put(el, "aria-label", name);
		put(x, "aria-label", m.close());
		put(x, "data-focus", "x");
		x.onclick = () => leave(true);
		const fine = v && !stale && v.on !== "off" && !waitsHere({ ship, v }) && hc("span", "sh-fine", m.sh_fine());
		fill(head, nodes(up ? button(word(SHIP_WORDS.list.words), "up", () => void back(), "sh-up") : h("h2", { tabindex: "-1", "data-focus": "head" }, name), !up && fine, narrow() || !inAde() ? x : button(m.tb_back(), "leave", () => leave(true), "sh-leave")), false);
	}
	/** Puts `kids` in the place of what stands in `host`, unless they are the same: then it stays, with the focus, what he has scrolled and what a reader has read. */
	const drawn = new Map<HTMLElement, string>();
	function fill(host: HTMLElement, kids: (Node | string)[], anew: boolean) {
		const next = h("div", null, ...kids), html = next.innerHTML;
		if (!anew && drawn.get(host) === html) return;
		drawn.set(host, html);
		host.replaceChildren(...kids);
	}
	/** `want`: what the focus goes to; without one it stays on what took the place of what had it. */
	function draw(want?: string) {
		if (closed) return;
		const active = document.activeElement as HTMLElement | null, inside = Boolean(active && el.contains(active)), was = inside ? active!.dataset.focus : undefined, from = list.contains(active) ? list : pane, tops = [list.scrollTop, pane.scrollTop] as const, v = view(), up = el.dataset.level === "read" && level() === "list";
		acts.clear();
		stands = false;
		const c = v && ctx(v), fold = v && isNew(v), shown: Piece | undefined = c && open !== undefined ? pieceOf(c, open) : undefined, warn = stale && offline(), one = compact.matches;
		const aside = () => button(m.sh_side(), "side", () => void back(), "sh-up");
		const right = nodes(...(!c || fold ? [] : open === undefined ? (one ? [] : sideOf(c)) : [!one && aside(), one && warn, hc("div", "sh-piece", ...(shown?.kids ?? gonePiece(c)))]));
		const left = nodes(warn, ...(!c ? [h("p", { class: "sh-dim", role: "status" }, m.sh_gone())] : fold ? [first(c)] : listOf(c)));
		if (!stands && note && (note.at !== "piece" || !c)) left.unshift(...nodes(noteAt(note.at))); // the card it was pressed on is gone
		// The buttons, or what they are for, are others than before.
		const these = `${id} ${open} ${shown?.id} ${[...acts].map(([key, a]) => key + stateOf(ship, id, a)).join()}`, anew = stood !== these, log = pane.querySelector<HTMLElement>(".sh-log pre"), deep = log?.scrollTop ?? 0;
		put(el, "data-level", level());
		el.toggleAttribute("data-solo", !v || fold);
		drawHead(v);
		fill(list, left, anew);
		fill(pane, right, anew);
		[list.scrollTop, pane.scrollTop] = [up ? listTop : tops[0], want === "title" ? 0 : tops[1]];
		const same = deep ? pane.querySelector<HTMLElement>(".sh-log pre") : null;
		if (same && same.dataset.focus === log!.dataset.focus) same.scrollTop = deep;
		if (anew) [stood, turnedAt] = [these, now()];
		const said = note && el.querySelector<HTMLElement>(".sh-note"), told = said ? `${note!.text} ${said.parentElement!.className}` : undefined, news = Boolean(said) && note!.shown !== told;
		if (said && news) { // called out once, and brought into view
			if (!note!.shown?.startsWith(note!.text)) put(said, "role", note!.alert ? "alert" : "status");
			note!.shown = told;
			if ((want ?? was) !== "note") said.scrollIntoView({ block: "nearest" });
		}
		if (!want && (!inside || active!.isConnected)) return;
		const aim = (name: string | undefined) => { const found = name === undefined ? [] : [...el.querySelectorAll<HTMLElement>("[data-focus]")].filter((x) => x.dataset.focus === name); return found.find((x) => from.contains(x)) ?? found[0]; }, to = aim(want ?? was) ?? aim("title") ?? aim("head") ?? aim("up");
		to?.focus({ preventScroll: !want?.startsWith("row:") && !(news && to === said) });
	}
	/** Opens a piece, here or of another repository; without one, the list. */
	function show(to: string, key?: string) {
		if (level() === "list") listTop = list.scrollTop;
		const other = to !== id;
		if (note?.shown) note = undefined;
		[id, open, fresh] = [to, key || undefined, false];
		if (other) (kept = new Map()), place(), turned();
		pane.scrollTop = 0;
		draw(open === undefined ? "head" : "title");
	}
	/** One level up, or false where there is none. */
	function back(): boolean {
		if (open === undefined) return false;
		const from = open;
		if (note?.shown) note = undefined;
		[open, fresh] = [undefined, false];
		place();
		draw(compact.matches ? `row:${from}` : "head");
		return true;
	}
	/** The times go on, and a lost connection shows, without a snapshot. */
	const tick = () => {
		clearTimeout(timer);
		timer = setTimeout(() => (document.hidden || (el.contains(document.getSelection?.()?.anchorNode ?? null) && document.getSelection()!.toString()) || sync(), tick()), 10_000); // what he is copying stays as it is
		(timer as unknown as { unref?(): void }).unref?.();
	};
	function sync() {
		stale = lost();
		judge();
		redraw();
	}
	/** Between a press going down and its click nothing is drawn anew: the button under his finger would be another, and the press lost. */
	let down = false, missed = false;
	const redraw = () => void (down ? (missed = true) : draw()), settled = () => closed || held() || (place() && redraw()), off = new AbortController();
	const up = () => down && setTimeout(() => ((down = false), missed && ((missed = false), draw())), 50); // the click comes after it
	el.addEventListener("pointerdown", () => (down = true));
	for (const type of ["pointerup", "pointercancel"]) document.addEventListener(type, up, { signal: off.signal });
	el.addEventListener("keydown", (e) => e.repeat && e.key === "Enter" && e.preventDefault()); // held down it would press what has the focus by then
	el.addEventListener("click", (e) => (e.target as Element).closest?.("a[data-route]") && setTimeout(() => leave(), 0)); // he goes to an agent's conversation, which may be the one under the page; the router takes the press first
	list.addEventListener("pointerenter", () => (under = true));
	list.addEventListener("pointerleave", () => ((under = false), settled()));
	list.addEventListener("focusout", () => setTimeout(settled, 0));
	const turn = () => draw();
	compact.addEventListener?.("change", turn);
	const still = onNarrow(turn), watch = new MutationObserver(sync);
	if (document.body) watch.observe(document.body, { attributes: true, attributeFilter: ["data-stale"] });
	settle(ship);
	place();
	// It names no button of the bar: 清單 shuts it and opens the list he came from.
	if (inAde()) psheet(el, { shut: () => leave(true), open: () => el.isConnected });
	stand(el);
	if (inAde()) step(true);
	draw(open === undefined ? "head" : "title");
	tick();
	function leave(focus = false) {
		if (closed) return;
		closed = true;
		clearTimeout(timer);
		watch.disconnect();
		off.abort();
		compact.removeEventListener?.("change", turn);
		still();
		step(false);
		const veil = el.nextElementSibling;
		if (veil?.classList.contains("psheet-veil")) veil.remove();
		el.remove();
		gone(focus, id);
	}
	return {
		el, leave, show,
		/** The repository on it. */
		repo: () => id,
		/** The page under it goes elsewhere. */
		away: () => leave(),
		/** A level up, or out. */
		escape: () => (back() || leave(true), true),
		/** A snapshot came. */
		net(next: Net) {
			if (closed) return;
			const before = `${stale} ${JSON.stringify(ship)}`;
			[all, stale] = [next, lost()];
			if (!stale) heard = now();
			take(next.ship ?? { repos: [] });
			if (before !== `${stale} ${JSON.stringify(ship)}`) redraw(); // a snapshot that says the same of it leaves the page as it stands
		},
	};
}

/** The page over the Dashboard, in a dialog of its own. */
export function shipDialog({ gone, ...deps }: Omit<ShipDeps, "stand" | "gone"> & { gone(): void }) {
	const d = h("dialog", { class: "sheet sh-over" });
	let page: ShipPage | undefined, over = false;
	const end = () => {
		if (over) return; // the page that leaves and the dialog that closes each come here again
		over = true;
		page?.leave();
		if (d.open) d.close();
		d.remove();
		gone();
	};
	document.body.append(d);
	page = mountShip({ ...deps, stand: (el) => (d.append(el), raise(d)), gone: end });
	d.addEventListener("cancel", (e) => (e.preventDefault(), page!.escape()));
	d.addEventListener("close", end);
	d.addEventListener("click", (e) => e.target === d && end());
	return { net: page.net, el: d };
}
