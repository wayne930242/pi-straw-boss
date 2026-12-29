import { HEAD_KEY } from "../src/headkey.ts";
import { inAde } from "./adelimits.ts";
import type { Mark } from "../src/netdata.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { h } from "./dom.ts";
import { groupUnits, nest, type Row } from "./grouping.ts";
import { headDot, seenAt } from "./headpage.ts";
import { MODAL } from "./hotkeys.ts";
import { sheet } from "./backstack.ts";
import { m } from "./sentences.ts"; import { noun, roleName } from "./nouns.ts";
import type { Locale } from "./paraglide/runtime.js";
import { locate } from "./scene.ts";
import { aimUnit, dismiss, showDismissAll } from "./quit.ts"; import { can } from "./boxmodel.ts";
import { aim, aimOpening, fillPlate, html, mark, PLATE, say, sync, text } from "./render.ts";
import { roleWord } from "./unitwords.ts";
import type { Route } from "./router.ts";
import { chainOf, ignored, intent, read as readMove, settles } from "./swipe.ts";

// The phone's quick switch: a swipe to the right from anywhere pulls a drawer out of the left edge, a condensed map of the net, one row per unit grouped
// as the map groups them (the base, its tower, each tab, the units outside the net) with the map's own plate, colours, and names, plus one short word
// for its state. Tapping a row goes to that unit's comms and shuts the drawer, as does a swipe to the left, a tap on the veil, or Escape. It follows the
// finger while dragged and settles open or shut on release (swipe.ts has the rules). A finished subagent's card swiped to the right is dismissed, by the
// same rules: it follows the finger and goes once pulled past HALF of its width or flicked. Only the phone layout has it; it stays current with the net.
// ADE has none of the sideways swipes: its list is a sheet from the bar (psheet.ts).

export { groupUnits, type Group, type Row, type Section } from "./grouping.ts";

const SHORT: Record<Mark, typeof m.short_working> = { working: m.short_working, waiting: m.short_waiting, idle: m.short_idle, done: m.short_done, error: m.short_error, unknown: m.short_unknown, commanding: m.short_commanding };
export const shortState = (state: Mark, ended: boolean, locale?: Locale) => (ended ? m.short_done : SHORT[state])({}, locale && { locale });

/** The drawer's first row: the head tower, there while the net has one (its page opens before the head exists), with its state in one short word. */
export const headEntry = (net: Net | undefined, locale?: Locale): { mark: Mark; word: string } | undefined => (net?.head ? { mark: net.head.mark, word: net.head.state === "absent" ? m.head_state_absent({}, locale && { locale }) : shortState(net.head.mark, false, locale) } : undefined);
/** Whether a row gets the map's Quit here: a main that is idle. A commanding or working one is busy, and a subagent is its launcher's (a finished one is swiped away instead). */
export const quitable = (r: Pick<Row, "role" | "mark">) => r.role === "main" && r.mark === "idle";
const unitEl = () => html(`<div class="unit"><div class="card"><a class="hit"></a>${PLATE}<div class="meta"><span class="name"></span><span class="line"><em class="role"></em><b class="dstate"></b><span class="note"></span></span></div><button type="button" class="quit-btn" data-close="unit" hidden></button></div><div class="subs"></div></div>`);
/** The tower is two buttons in a row, not a card: its comms (its icon, its name, and its state in a word) and + Main (a new main in its base, the map's own button), its subagents under it. */
const towerEl = () => html(`<div class="unit tower-row"><div class="trow"><a class="tower-go">${PLATE}<span class="meta"><span class="name"></span><span class="line"><em class="role"></em><b class="dstate"></b></span></span></a><button type="button" class="pair-btn tower-add"></button></div><div class="subs"></div></div>`);
const sectionEl = () => html(`<section class="dbase"><h3><a></a><small></small></h3><div class="dgroups"></div></section>`);
const groupEl = () => html(`<div class="dgroup"><h4></h4><div class="drows"></div></div>`);
const phone = () => matchMedia("(max-width: 640px)").matches;

export function mountDrawer(off: () => boolean = () => false) {
	const body = h("div", { class: "drawer-body" }), close = h("button", { type: "button", class: "x", "aria-label": m.drawer_close() }, "×");
	// Below the list, stuck to the bottom within a thumb's reach: the HUD's own Dismiss finished (quit.ts: the same click, the same request), there while a finished subagent is, and under it the way back to the map.
	const home = h("a", { class: "drawer-map" }, m.drawer_map()), sweep = h("button", { type: "button", class: "pair-btn", "data-close": "dismiss-all", hidden: "" }), top = h("div", { class: "drawer-sweep", hidden: "" }, sweep);
	aim(home, { view: "map" });
	const front = html(`<a class="drawer-head"><svg viewBox="0 0 512 512" aria-hidden="true"><use data-icon="crown"/></svg><span class="name"></span><b class="dstate"></b></a>`);
	front.hidden = true;
	aim(front, { view: "head" });
	const panel = h("aside", { class: "drawer", "aria-label": m.drawer_label() }, h("header", null, h("b", null, m.drawer_title()), close), front, body, h("footer", { class: "drawer-foot" }, top, home)), veil = h("div", { class: "drawer-veil" });
	document.body.append(veil, panel);
	let latest: Net | undefined, here: string | undefined, atHead = false, open = false, x = 0, width = 0, t: { x0: number; y0: number; mode: "wait" | "drag" | "pass" | "card"; was: boolean; sel: string; base: number; last: number; at: number; v: number; card?: HTMLElement } | undefined;
	const draw = () => {
		const entry = headEntry(latest);
		front.hidden = !entry;
		if (entry) (mark(front, entry.mark), text(front, ".name", noun("head_tower")), text(front, ".dstate", entry.word), front.classList.toggle("current", atHead), front.toggleAttribute("data-news", headDot(latest?.head, seenAt()) && !atHead));
		showDismissAll(sweep, latest ?? { bases: [] });
		top.hidden = sweep.hidden;
		const fillRow = (el: HTMLElement, r: Row & { subs?: Row[] }) => {
			aim(el.querySelector(".hit")!, { view: "session", ws: r.ws, key: r.key });
			el.querySelector(".hit")!.setAttribute("aria-label", `${r.name}: ${shortState(r.mark, r.ended)}`);
			el.classList.toggle("current", r.key === here);
			el.toggleAttribute("data-dismiss", r.role === "subagent" && r.ended); // swiped to the right, it goes (quit.ts aimUnit's rule)
			el.dataset.key = r.key;
			mark(el, r.mark);
			fillPlate(el.querySelector(".plate")!, r.role, r.mark, undefined, locate(latest, r.key)?.u.duty);
			text(el, ".name", r.name);
			text(el, ".role", ((u) => (u ? roleWord(u.role, u.duty, undefined, u.lead) : roleName(r.role)))(locate(latest, r.key)?.u));
			text(el, ".dstate", shortState(r.mark, r.ended));
			say(el, ".note", r.note, r.mark, r.note ? undefined : "");
			// Quit is the map's (quit.ts: the same confirmation, request, and refusals), for a main that is idle.
			const quit = el.querySelector<HTMLElement>(":scope > .card > .quit-btn")!;
			if (quitable(r)) aimUnit(quit, r, (a) => can(latest?.bases.find((b) => b.id === r.ws), a));
			else quit.hidden = true;
			sync(el.querySelector(".subs")!, r.subs ?? [], unitEl, fillRow);
		};
		const fillTower = (el: HTMLElement, r: Row & { subs: Row[] }) => {
			const go = el.querySelector(".tower-go")!, add = el.querySelector<HTMLElement>(".tower-add")!, base = latest?.bases.find((b) => b.id === r.ws);
			aim(go, { view: "session", ws: r.ws, key: r.key });
			go.setAttribute("aria-label", `${r.name}: ${shortState(r.mark, r.ended)}`);
			el.classList.toggle("current", r.key === here);
			el.dataset.key = r.key;
			mark(el, r.mark);
			fillPlate(go.querySelector(".plate")!, "tower", r.mark);
			text(go, ".name", r.name);
			text(go, ".role", roleName("tower"));
			text(go, ".dstate", shortState(r.mark, r.ended));
			add.hidden = !base;
			if (base) (aimOpening(add, base), add.setAttribute("aria-label", m.open_main_title({ base: base.label }))); // the map's button aimed at the base, with its words
			sync(el.querySelector(".subs")!, r.subs, unitEl, fillRow);
		};
		sync(body, groupUnits(latest ?? { bases: [] }), sectionEl, (el, s) => {
			mark(el, s.mark);
			text(el, "h3 a", s.label);
			aim(el.querySelector("h3 a")!, { view: "workspace", ws: s.id });
			text(el, "small", m.unit_count({ count: s.groups.reduce((n, g) => n + g.rows.length, 0) }));
			sync(el.querySelector(".dgroups")!, s.groups, groupEl, (g, group) => {
				text(g, "h4", group.label ?? "");
				g.querySelector("h4")!.toggleAttribute("hidden", !group.label);
				if (group.id === "tower") sync(g.querySelector(".drows")!, nest(group.rows), towerEl, fillTower);
				else sync(g.querySelector(".drows")!, nest(group.rows), unitEl, fillRow);
			});
		});
	};
	/** Puts the drawer `px` out of the left edge (0 hides it, its width shows it whole) and dims the page behind it to match. */
	const place = (px: number) => {
		x = Math.max(0, Math.min(width, px));
		panel.style.setProperty("--dx", `${x}px`);
		panel.style.setProperty("--dk", String(width ? x / width : 0)); // how far out, of 1: ADE's sheet comes up from the foot by it (ade.css)
		veil.style.opacity = String(width ? x / width : 0);
		veil.style.pointerEvents = x > 0 ? "auto" : "none";
	};
	const step = sheet(() => settle(false)); // in ADE Back shuts it
	const settle = (to: boolean) => {
		step((open = to));
		panel.classList.toggle("on", to);
		panel.inert = !to;
		document.documentElement.classList.remove("drawer-drag");
		place(to ? width : 0);
	};
	const begin = () => {
		width = panel.offsetWidth;
		draw();
		panel.classList.add("on");
		document.documentElement.classList.add("drawer-drag");
	};
	panel.inert = true;
	document.addEventListener("touchstart", (e) => {
		const el = e.target as Element, inside = panel.contains(el) || el === veil;
		t = undefined;
		if (inAde() || !phone() || off() || e.touches.length !== 1 || document.querySelector(MODAL) || (open ? !inside : ignored(chainOf(el), Boolean(getSelection()?.toString())))) return;
		const p = e.touches[0]!;
		const card = open ? el.closest<HTMLElement>(".unit[data-dismiss] > .card") ?? undefined : undefined;
		t = { x0: p.clientX, y0: p.clientY, mode: "wait", was: open, sel: getSelection()?.toString() ?? "", base: x, last: p.clientX, at: performance.now(), v: 0, card };
	}, { passive: true });
	document.addEventListener("touchmove", (e) => {
		if (!t || t.mode === "pass") return;
		const p = e.touches[0]!, dx = p.clientX - t.x0, dy = p.clientY - t.y0;
		if (t.mode === "wait") {
			const read = readMove(dx, dy, t.was, Boolean(getSelection()?.toString()) && getSelection()!.toString() !== t.sel);
			if (read === "wait") return;
			// Rightwards on the open drawer is a finished subagent's card's, to dismiss it; the drawer has no use for it.
			if (read === "pass" && t.card && intent(dx, dy, false) === "drag") {
				t.mode = "card";
				t.card.classList.add("swiping");
			} else if (read === "pass") return void (t.mode = "pass");
			else {
				t.mode = "drag";
				begin();
			}
		}
		e.preventDefault(); // a drag under way is the drawer's; a vertical move never gets here
		const now = performance.now();
		t.v = (p.clientX - t.last) / Math.max(1, now - t.at);
		[t.last, t.at] = [p.clientX, now];
		if (t.mode !== "card") return place(t.base + dx);
		const pull = Math.max(0, dx);
		t.card!.style.setProperty("--sx", `${pull}px`);
		t.card!.style.setProperty("--so", String(1 - pull / t.card!.offsetWidth));
	}, { passive: false });
	/** A card let go: it goes when pulled far or fast enough (a cancelled touch never dismisses), else it slides back. */
	const release = (card: HTMLElement, gone: boolean) => {
		card.classList.remove("swiping");
		card.style.removeProperty("--sx");
		card.style.removeProperty("--so");
		if (!gone) return;
		card.classList.add("gone"); // out to the right; the net's next snapshot takes its row away
		void dismiss({ key: card.parentElement!.dataset.key! }).then((ok) => ok || card.classList.remove("gone"));
	};
	const lift = (e: TouchEvent) => {
		const done = t;
		t = undefined;
		if (done?.mode === "drag") settle(settles(x, width, done.v));
		if (done?.mode === "card") release(done.card!, e.type === "touchend" && settles(Math.max(0, done.last - done.x0), done.card!.offsetWidth, done.v));
	};
	document.addEventListener("touchend", lift);
	document.addEventListener("touchcancel", lift);
	veil.addEventListener("click", () => settle(false));
	panel.addEventListener("click", (e) => (e.target as Element).closest("a[data-route], button[data-open], .x") && settle(false)); // the router goes on to the unit, main.ts opens the tile
	document.addEventListener("click", (e) => open && ((at) => at.closest("a[data-route]")?.closest("#link-alerts-pop") || at.closest("#lan-wait"))(e.target as Element) && settle(false)); // a notice read in ADE's list leads to the settings page, which is behind it
	document.addEventListener("keydown", (e) => open && e.key === "Escape" && !document.querySelector(MODAL) && (e.preventDefault(), settle(false)), true); // a popover or dialog over it closes first, by the browser's own hand
	document.addEventListener("sb-drawer", () => (open || begin(), settle(!open))); // the demo's toolbar
	return {
		/** The net as it is now; the list follows it while the drawer is out. */
		net(next: Net) {
			latest = next;
			if (open) draw();
		},
		/** The route shown, so its unit is marked in the list. */
		route(r: Route) {
			here = r.view === "session" ? r.key : undefined;
			atHead = r.view === "head" || (r.view === "session" && r.ws === HEAD_KEY);
			home.toggleAttribute("aria-current", r.view === "map");
			if (open) draw();
		},
	};
}
export type Drawer = ReturnType<typeof mountDrawer>;
