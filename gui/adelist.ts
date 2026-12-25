import type { Net } from "../src/contracts/snapshot.ts";
import { agentOf, sessionOf } from "./agent.ts";
import { alertsOf, rankOf, unitOf } from "./alerts.ts";
import { h } from "./dom.ts";
import { groupUnits, nest, type Row } from "./grouping.ts";
import { noun } from "./nouns.ts";
import { aim, sync } from "./render.ts";
import type { Route } from "./router.ts";
import { m } from "./sentences.ts";
import { unitsOf } from "./units.ts";

// ADE's list (docs/specs/2026-12-24-ade.md §4, frame 19): the agents by project, in the drawer's grouping, one line each. What waits for him is the only loud thing in it; an agent at rest is a dim name with no word.
// Subagents are folded under the agent that launched them, more than three plain terminals under one line, and a fold that hides somebody who waits says so.

/** need: it waits for him. busy: it works, or its subagents do. term: a plain terminal. closing: it handed over and is about to go. None: at rest. */
export type Word = "need" | "error" | "busy" | "done" | "term" | "closing";
export interface Line { id: string; kind: "project" | "agent" | "plain" | "plains"; name: string; word?: Word; sub?: true; here?: true; fold?: "open" | "shut"; route?: Route; /** The plain terminal it opens. */ plain?: string }
const SAY: Record<Word, () => string> = { need: m.ade_word_need, error: m.ade_word_error, busy: m.ade_word_busy, done: m.ade_word_done, term: m.ade_word_term, closing: m.ade_word_closing };
/** This many plain terminals of a project show by themselves. */
const PLAINS = 3;

/** The units that wait for him: a question, a dialog, or a card a tower holds. The card is the agent's that raised it, whose conversation it stands in (adetail.ts), and the tower's only once that agent is gone. */
function waitsOf(net: Net, at: number) {
	const here = new Set(unitsOf(net).map((r) => r.unit.key));
	return new Set([...alertsOf(net, at).values()].filter((a) => !a.trust && rankOf(a) === 0).map((a) => {
		const from = a.wait?.entry?.card?.from?.key, raiser = from && sessionOf(agentOf(from))?.key;
		return raiser && here.has(raiser) ? raiser : unitOf(a);
	}));
}
const wordOf = (r: Pick<Row, "key" | "mark" | "ended">, waits: Set<string>): Word | undefined =>
	waits.has(r.key) ? "need" : r.ended || r.mark === "done" ? "done" : r.mark === "error" ? "error" : r.mark === "working" || r.mark === "commanding" ? "busy" : undefined;

/** The rows to draw. `flips`: the folds he turned from how they start (a project open, everything else shut). `query` looks through every fold. */
export function linesOf(net: Net, { flips, query, at, here }: { flips: ReadonlySet<string>; query: string; at: number; /** The session on the page. */ here?: string }): Line[] {
	const waits = waitsOf(net, at), words = query.toLowerCase().split(/\s+/).filter(Boolean), found = (name: string) => words.every((w) => name.toLowerCase().includes(w));
	const said = (word?: Word) => (word ? { word } : {}), mine = (key: string) => (key === here ? { here: true as const } : {});
	const sections = groupUnits(net).map((s) => ({ ...s, agents: s.groups.flatMap((g) => nest(g.rows)) })), first = new Set<string>(), twice = new Set<string>();
	for (const { key } of sections.flatMap((s) => s.agents)) (first.has(agentOf(key)) ? twice : first).add(agentOf(key));
	/** In a handover an agent has two sessions: one stands for it, and the one before is a line under it until its pane is gone. */
	const before = sections.flatMap((s) => s.agents).filter((a) => twice.has(agentOf(a.key)) && sessionOf(agentOf(a.key))?.key !== a.key);
	const projects = sections.flatMap((s): Line[] => {
		const agents = s.agents.filter((a) => !before.includes(a)), plains = (net.plain ?? []).filter((p) => p.ws === s.id), shut = !words.length && flips.has(`p:${s.id}`);
		if (shut) return [{ id: `p:${s.id}`, kind: "project", name: s.label, fold: "shut", ...said(agents.some((a) => [a, ...a.subs].some((r) => waits.has(r.key))) ? "need" : undefined) }];
		const rows = agents.flatMap((a): Line[] => {
			const id = `a:${agentOf(a.key)}`, old = before.filter((b) => agentOf(b.key) === agentOf(a.key)), subs = [...old.flatMap((b) => b.subs), ...a.subs], open = Boolean(words.length) || flips.has(id) || subs.some((c) => c.key === here);
			const own: Line = { id, kind: "agent", name: a.name, route: { view: "agent", agent: agentOf(a.key) }, ...said(!open && subs.some((c) => waits.has(c.key)) ? "need" : wordOf(a, waits)), ...(subs.length && !words.length ? { fold: open ? "open" : "shut" } : {}), ...mine(a.key) };
			return [own, ...[...old, ...(open ? subs : [])].map((c): Line => ({ id: `s:${c.key}`, kind: "agent", sub: true, name: c.name, route: { view: "session", ws: c.ws, key: c.key }, ...said(old.some((b) => b.key === c.key) && !waits.has(c.key) ? "closing" : wordOf(c, waits)), ...mine(c.key) }))];
		});
		const many = !words.length && plains.length > PLAINS, all = many && flips.has(`t:${s.id}`);
		const terms: Line[] = [...(many ? [{ id: `t:${s.id}`, kind: "plains" as const, name: m.ade_terms({ n: String(plains.length) }), fold: all ? ("open" as const) : ("shut" as const) }] : []), ...(many && !all ? [] : plains).map((p): Line => ({ id: `x:${p.id}`, kind: "plain", name: p.name || m.ade_word_term(), word: "term", plain: p.id, ...mine(p.id) }))];
		const shown = [...rows, ...terms].filter((l) => found(l.name));
		return shown.length ? [{ id: `p:${s.id}`, kind: "project", name: s.label, ...(words.length ? {} : { fold: "open" }) }, ...shown] : [];
	});
	const head = net.head, top: Line | undefined = head && { id: "head", kind: "agent", name: noun("head_tower"), route: { view: "head" }, ...said(wordOf({ ...head, ended: false }, waits)), ...mine(head.key) };
	return [...(top && found(top.name) ? [top] : []), ...projects];
}

/** The agent ADE opens by itself: in the project he asked for, or anywhere the one he was on last, else the first that waits, else the first. */
export function startAt(net: Net, { kept, ws, at }: { kept?: string; ws?: string; at: number }): Route | undefined {
	const all = unitsOf(net).filter((r) => !r.sub), own = all.filter((r) => r.base.id === ws), waits = waitsOf(net, at), from = own.length ? own : all;
	const pick = (own.length ? undefined : all.find((r) => agentOf(r.unit.key) === kept)) ?? from.find((r) => waits.has(r.unit.key)) ?? from[0];
	return pick && { view: "agent", agent: agentOf(pick.unit.key) };
}

export interface ListDeps { flips: { get(): ReadonlySet<string>; flip(id: string): void }; /** Opens a plain terminal. */ plain(id: string): void; now?(): number }

export function mountList({ flips, plain, now = Date.now }: ListDeps) {
	const box = h("input", { type: "search", class: "ade-search", autocomplete: "off", spellcheck: "false" }), add = h("button", { type: "button", class: "ade-add" }, "＋"), rows = h("div", { class: "ade-rows" }), none = h("p", { class: "ade-none", role: "status" });
	const below = h("button", { type: "button", class: "ade-below", hidden: "" }), settings = h("a", { class: "ade-set" });
	const find = h("div", { class: "ade-find" }, box, add), el = h("nav", { class: "ade-list" }, find, none, rows, below, settings);
	let net: Net = { bases: [] }, here: string | undefined, lines: Line[] = [];
	const make = (l: Line) => {
		const fold = h("button", { type: "button", class: "ade-turn" }), go = l.route ? h("a", { class: "ade-go" }) : h("button", { type: "button", class: "ade-go" });
		const flip = () => (flips.flip(l.id), redraw());
		fold.onclick = flip;
		if (!l.route) go.onclick = () => (l.plain ? plain(l.plain) : flip());
		return h("div", { class: "ade-row", "data-kind": l.kind }, fold, go, h("b", { class: "ade-word", "aria-hidden": "true" }));
	};
	/** Only what differs is written: a snapshot that changes one state touches one row. */
	const fill = (row: HTMLElement, l: Line) => {
		const [fold, go, word] = row.children as unknown as [HTMLElement, HTMLElement, HTMLElement], say = l.word ? SAY[l.word]() : "";
		const put = (on: HTMLElement, name: string, value: string | undefined) => on.getAttribute(name) !== (value ?? null) && (value === undefined ? on.removeAttribute(name) : on.setAttribute(name, value));
		if (go.textContent !== l.name) [go.textContent, go.title] = [l.name, l.name];
		if (word.textContent !== say) word.textContent = say;
		put(go, "aria-label", say ? `${l.name}, ${say}` : undefined); // the word is told with the link
		put(row, "data-word", l.word);
		put(row, "data-sub", l.sub && "");
		put(row, "data-fold", l.fold);
		put(fold, "aria-expanded", l.fold && String(l.fold === "open"));
		put(fold, "aria-label", l.fold && (l.fold === "open" ? m.ade_fold({ name: l.name }) : m.ade_unfold({ name: l.name })));
		if (l.kind === "project" || l.kind === "plains") (put(go, "aria-expanded", l.fold && String(l.fold === "open")), put(fold, "tabindex", "-1"));
		put(go, "aria-current", l.here && "page");
		if (l.route) aim(go, l.route);
	};
	/** The waiting ones under the visible part of the list. */
	const under = () => {
		const foot = rows.scrollTop + rows.clientHeight, els = new Map([...rows.children].filter((e) => !e.classList.contains("leaving")).map((e) => [(e as HTMLElement).dataset.key, e as HTMLElement]));
		return lines.flatMap((l) => ((e) => (l.word === "need" && e && e.offsetTop + e.offsetHeight / 2 > foot ? [e] : []))(els.get(l.id)));
	};
	const count = () => {
		const n = rows.clientHeight ? under().length : 0, say = n ? m.ade_below({ n: String(n) }) : "";
		below.hidden = !n;
		if (below.textContent !== say) below.textContent = say;
	};
	function redraw() {
		lines = linesOf(net, { flips: flips.get(), query: box.value.trim(), at: now(), here });
		sync(rows, lines, make, fill);
		const say = box.value.trim() && !lines.length ? m.ade_none() : "";
		none.hidden = !say;
		if (none.textContent !== say) none.textContent = say;
		// ＋ opens an agent in the project on the page, else in the first one; a project of another computer opens none here, and with no project at all it asks for a folder.
		const on = net.bases.find((b) => !b.box && (b.tabs.some((t) => t.units.some((u) => u.key === here || u.subs.some((s) => s.key === here))) || b.tower?.key === here || net.plain?.some((p) => p.id === here && p.ws === b.id))) ?? net.bases.find((b) => !b.box);
		opener(add, on);
		add.setAttribute("aria-label", on ? m.ade_new_in({ name: on.label }) : m.ade_pick_folder());
		add.title = add.getAttribute("aria-label")!;
		count();
	}
	box.oninput = redraw;
	box.addEventListener("keydown", (e) => {
		if (e.key === "Escape" && box.value) (e.preventDefault(), (box.value = ""), redraw());
		if (e.key === "Enter" && !e.isComposing) [...rows.querySelectorAll<HTMLElement>(".ade-row:not(.leaving) .ade-go")].find((g) => g.hasAttribute("data-route"))?.click();
	});
	below.onclick = () => under()[0]?.scrollIntoView({ block: "center" });
	rows.addEventListener("scroll", count);
	new ResizeObserver(count).observe(rows);
	aim(settings, { view: "settings" });
	return {
		el, /** Its foot: the way to the settings. */ settings,
		draw(next: Net, at: string | undefined) {
			[net, here] = [next, at];
			// The words are read at each draw: the language or the theme's words can change while the list stands.
			[box.placeholder, settings.textContent] = [m.ade_search(), m.settings()];
			box.setAttribute("aria-label", m.ade_search());
			el.setAttribute("aria-label", m.ade_list());
			redraw();
		},
	};
}
/** Aims a button at the dialog that opens an agent in `base` (main.ts opens it): a main beside a tower, a member without one; with no base, the one that picks a folder. */
export function opener(button: HTMLElement, base: Net["bases"][number] | undefined) {
	button.dataset.open = !base ? "base" : base.tower ? "main" : "member";
	if (base) button.dataset.ws = base.id;
	else delete button.dataset.ws;
}
