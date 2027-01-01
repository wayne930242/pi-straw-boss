import { SHIP_WORDS, type ShipEntryView, type ShipLog, type ShipNet, type ShipView } from "../src/contracts/ship.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { inAde, narrow, onNarrow } from "./adelimits.ts";
import { sheet } from "./backstack.ts";
import { h, hc, type Kid, nodes, put, tap } from "./dom.ts";
import { type Answer, get, newId, post } from "./post.ts";
import { psheet, raise } from "./psheet.ts";
import { m } from "./sentences.ts";
import { cut, word } from "./shiplines.ts";
import { gonePiece, type Piece, pieceOf } from "./shippiece.ts";
import { type Act, type Ctx, first, type Group, isNew, listOf, sideOf, waitsHere, when } from "./shipread.ts";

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
interface Sent { id: string; /** What it was for, as it stood then. */ was: string; /** When it was taken. */ done?: number }
/** His presses whose reply never came, or whose effect is not there yet: kept over a page that is shut and opened again. */
const sent = new Map<string, Sent>();
export const forget = () => sent.clear();

export function mountShip({ repo, piece, net, stand, gone, turned = () => {}, again = () => {}, now = Date.now, ask = fromServer, lost = () => document.body?.dataset?.stale === "true" }: ShipDeps) {
	const compact = matchMedia("(max-width: 839px)");
	let all = net, ship: ShipNet = net.ship ?? { repos: [] }, id = repo, open = piece || undefined, heard = now(), stale = lost(), closed = false, busy: string | undefined, listTop = 0, timer: ReturnType<typeof setTimeout> | undefined;
	let note: { at: "list" | "piece"; text: string; alert?: true } | undefined;
	/** The plan he has open, and whether another took its place meanwhile. */
	let planned = ship.plan?.id, fresh = false;
	const unfolded = new Set<string>(), logs = new Map<string, ShipLog | "lost" | undefined>();
	/** Where each entry stands while he is on the list; one that came meanwhile has no place yet. */
	let kept = new Map<string, Group>(), under = false;

	const head = h("header", null), list = hc("div", "sh-list"), pane = hc("div", "sh-read");
	const el = h("section", { class: "sh-page ade-sheet", role: "region", "data-hush": "" }, head, list, pane);
	const step = sheet(() => { back() ? step(true) : leave(true); });
	const view = (): ShipView | undefined => ship.repos.find((v) => v.id === id);
	const level = () => (compact.matches && open !== undefined ? "read" : "list");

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
	/** What a press is for, as it stands now: while that stays the same, pressing again after a lost reply is the same press. */
	function stands(act: Act): string {
		if (act.do === "plan" || act.do === "answer") return `${ship.plan?.id} ${ship.plan?.state}`;
		const v = view();
		if (act.do === "allow") return String(v?.targets.some((t) => t.yes?.id === act.body.id));
		const on = act.body.on;
		return String(on === "lane" ? (v?.lane.state === "stopped" ? v.lane.stop?.since : "") : v?.targets.find((t) => t.target === on)?.hold?.since);
	}
	const keyOf = (act: Act) => `${repoPath(act)} ${JSON.stringify(act.body)}`, acts = new Map<string, Act>();
	/** What a press was for has changed: the next one is another. */
	const settle = () => { for (const [key, act] of acts) if (sent.has(key) && sent.get(key)!.was !== stands(act)) sent.delete(key); };
	async function press(act: Act, at: "list" | "piece") {
		const key = keyOf(act), was = stands(act), mine = sent.get(key)?.was === was && sent.get(key)!.done === undefined ? sent.get(key)! : { id: newId(), was };
		if (busy || stale) return;
		sent.set(key, mine);
		acts.set(key, act);
		[busy, note] = [key, undefined];
		draw();
		const a = await ask(repoPath(act), { press: mine.id, ...act.body }).catch(() => undefined);
		if (!a || a.status >= 500) note = { at, text: m.sh_unsure(), alert: true }; // the same press the next time
		else if (a.ok) (mine.done = now()), (note = { at, text: typeof a.body.text === "string" && a.body.text ? cut(a.body.text, 300) : m.sh_taken() });
		else {
			sent.delete(key);
			const fresh = a.status === 409 ? (a.body.ship as ShipNet | undefined) : undefined, reason = typeof a.body.reason === "string" ? cut(a.body.reason, 300) : "";
			note = fresh && Array.isArray(fresh.repos) ? { at, text: m.sh_moved(), alert: true } : { at, text: reason || m.sh_refused(), alert: true };
			if (!closed && fresh && Array.isArray(fresh.repos)) take(fresh);
		}
		busy = undefined;
		if (closed) return;
		turnedAt = now();
		draw("note");
	}

	// ---------- what the snapshot says ----------
	function take(next: ShipNet) {
		ship = next;
		if (open === "plan" && ship.plan && ship.plan.id !== planned) {
			fresh = ship.plan.state === "asking";
			pane.scrollTop = 0;
		}
		planned = ship.plan?.id;
		settle();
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
	const act = (at: "list" | "piece") => (words: string, a: Act, cls?: string) => {
		const key = keyOf(a), mine = sent.get(key), taken = mine?.done !== undefined && mine.was === stands(a) && now() - mine.done < TAKEN, off = stale || Boolean(busy) || taken;
		acts.set(key, a);
		const b = button(busy === key ? m.sh_sending() : words, `act:${a.do}${a.do === "answer" ? `:${a.body.yes}` : ""}`, () => void (b.getAttribute("aria-disabled") === "true" || deaf() || press(a, at)), cls);
		put(b, "data-act", a.do);
		if (off) put(b, "aria-disabled", "true");
		return b;
	};
	const ctx = (v: ShipView, at: "list" | "piece"): Ctx => ({
		v, ship, now: now(), ...(stale ? { stale: heard } : {}), low: narrow(), one: compact.matches, open, fresh, show: (key) => show(id, key), button, act: act(at), log: logOf,
		unfolded: (key) => unfolded.has(key), turn: (key) => (unfolded.delete(key) || unfolded.add(key), draw(`turn:${key}`)), groupOf: (e) => kept.get(e.id),
		note: (where): Kid => note !== undefined && note.at === where && h("p", { class: "sh-note", role: note.alert ? "alert" : "status", tabindex: "-1", "data-focus": "note" }, note.text),
		opener: (cls) => {
			const base = all.bases.find((b) => !b.box && b.label === v.project);
			if (!base) return undefined;
			const b = button(m.sh_open_agent(), "opener", () => {}, cls);
			[b.dataset.open, b.dataset.ws] = [base.tower ? "main" : "member", base.id]; // main.ts opens it, as ＋ in the list does
			return b;
		},
	});
	const offline = () => h("section", { class: "sh-card", role: "status" }, h("h3", null, m.sh_off()), h("p", null, m.sh_off_more({ time: when(heard, now()) })), hc("div", "sh-acts", button(m.ade_retry(), "again", again)));
	function drawHead(v: ShipView | undefined) {
		const name = m.sh_title({ name: cut(v?.repo ?? id, 60) }), up = level() === "read", x = tap("x", "×");
		put(el, "aria-label", name);
		put(x, "aria-label", m.close());
		put(x, "data-focus", "x");
		x.onclick = () => leave(true);
		const fine = v && !stale && v.on !== "off" && !waitsHere({ ship, v }) && hc("span", "sh-fine", m.sh_fine());
		head.replaceChildren(...nodes(up ? button(word(SHIP_WORDS.list.words), "up", () => void back(), "sh-up") : h("h2", { tabindex: "-1", "data-focus": "head" }, name), !up && fine, narrow() || !inAde() ? x : button(m.tb_back(), "leave", () => leave(true), "sh-leave")));
	}
	/** `want`: what the focus goes to; without one it stays on what took the place of what had it. */
	function draw(want?: string) {
		if (closed) return;
		const active = document.activeElement as HTMLElement | null, inside = Boolean(active && el.contains(active)), was = inside ? active!.dataset.focus : undefined, from = list.contains(active) ? list : pane, tops = [list.scrollTop, pane.scrollTop] as const, v = view(), up = el.dataset.level === "read" && level() === "list";
		for (const key of [...acts.keys()]) if (!sent.has(key)) acts.delete(key);
		const fold = v && isNew(v), shown: Piece | undefined = v && open !== undefined ? pieceOf(ctx(v, "piece"), open) : undefined;
		put(el, "data-level", level());
		el.toggleAttribute("data-solo", !v || fold);
		drawHead(v);
		const warn = stale && offline();
		if (!v) list.replaceChildren(h("p", { class: "sh-dim", role: "status" }, m.sh_gone()));
		else list.replaceChildren(...nodes(warn, ...(fold ? [first(ctx(v, "list"))] : listOf(ctx(v, "list")))));
		const aside = () => button(m.sh_side(), "side", () => void back(), "sh-up");
		pane.replaceChildren(...nodes(...(!v || fold ? [] : open === undefined ? (compact.matches ? [] : sideOf(ctx(v, "piece"))) : [!compact.matches && aside(), compact.matches && warn, hc("div", "sh-piece", ...(shown?.kids ?? gonePiece()))])));
		[list.scrollTop, pane.scrollTop] = [up ? listTop : tops[0], want === "title" ? 0 : tops[1]];
		// The buttons, or what they are for, are others than before.
		const these = `${open} ${shown?.id} ${[...el.querySelectorAll<HTMLElement>("[data-act]")].map((b) => b.dataset.focus).join()} ${[...acts].map(([key, a]) => key + stands(a)).join()}`;
		if (stood !== these) [stood, turnedAt] = [these, now()];
		if (!want && (!inside || active!.isConnected)) return;
		const aim = (name: string | undefined) => { const found = name === undefined ? [] : [...el.querySelectorAll<HTMLElement>("[data-focus]")].filter((x) => x.dataset.focus === name); return found.find((x) => from.contains(x)) ?? found[0]; };
		(aim(want ?? was) ?? aim("title") ?? aim("head") ?? aim("up"))?.focus({ preventScroll: !want?.startsWith("row:") });
	}
	/** Opens a piece, here or of another repository; without one, the list. */
	function show(to: string, key?: string) {
		if (level() === "list") listTop = list.scrollTop;
		const other = to !== id;
		[id, open, note, fresh] = [to, key || undefined, undefined, false];
		if (other) (kept = new Map()), place(), turned();
		pane.scrollTop = 0;
		draw(open === undefined ? "head" : "title");
	}
	/** One level up, or false where there is none. */
	function back(): boolean {
		if (open === undefined) return false;
		const from = open;
		[open, note, fresh] = [undefined, undefined, false];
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
	place();
	if (inAde()) psheet(el, { shut: () => leave(true), tab: "list", open: () => el.isConnected });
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
