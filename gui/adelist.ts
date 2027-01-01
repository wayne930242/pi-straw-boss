import type { Net } from "../src/contracts/snapshot.ts";
import { actsOf, holds, idles, type RowAct, type Wake } from "./adeacts.ts";
import { shownName } from "./adelimits.ts";
import type { rowMenu } from "./ademenu.ts";
import { agentOf, sessionOf } from "./agent.ts";
import { restTurns, whenOf } from "./aderest.ts";
import type { Put } from "./adeaway.ts";
import { attend, drawIcon, drawState, type Finishes, finishes, nextMinute, over, putFacts, STATES, stateOf, type State, waitsOf, iconSlot } from "./adestate.ts";
import { copyText } from "./copy.ts";
import { h, hc, put, tap } from "./dom.ts";
import { groupUnits, nest, type Row } from "./grouping.ts";
import type { ShipTone } from "../src/contracts/ship.ts";
import { noun } from "./nouns.ts";
import { type Answer, post } from "./post.ts";
import { choose } from "./quit.ts";
import { aim, html, sync } from "./render.ts";
import type { Route } from "./router.ts";
import { m } from "./sentences.ts";
import { shipModel } from "./shipway.ts";
import { unitsOf } from "./units.ts";

// ADE's list (docs/specs/2026-12-24-ade.md §4, frames 02 and 08): on top, the group of those he has to act on (需要他的 first, then errors, then stopped ones, the longest wait first); under it the agents by project, in the drawer's grouping, one line each, with the state's icon (adestate.ts) and beside it only what no icon can say: the time it goes on, its place in a queue. The word itself is in the row's title and its link's name, and in the header once he is there (the boss, 12/29: 「狀態顯示可以再更簡潔」).
// A project's tower is no row: it is a button in the heading row, its subagents the project's first rows; it is a row in 要你處理 and in a search.
// A row stands in one of the two places. Subagents are folded under the agent that launched them, more than three plain terminals under one line. What is over does not stay: a finished subagent leaves the list, and "done" is news that goes once he has seen it (adelimits.ts).
export interface Line { id: string; kind: "project" | "agent" | "plain" | "plains" | "label" | "ship"; name: string; state?: State; /** The word it says in 要你處理, a badge under a project, or a project's note. */ say?: string; badge?: string; full?: string; /** The second line in 要你處理, and since when. */ told?: string; since?: number; sub?: true; here?: true; fold?: "open" | "shut"; /** How many subagents its shut fold holds. */ kids?: number; route?: Route; /** The plain terminal it opens. */ plain?: string; /** What its end says in plain words in the place of a badge, how that is coloured, and the place on a ship list that its press opens (shiplines.ts). */ ship?: string; tone?: ShipTone; opens?: [repo: string, piece?: string]; /** A project's tower: the button in its heading row. */ tower?: Line; /** The session's name, where `name` says something else: a search finds it and 複製名稱 takes it. */ called?: string }
/** `top`: 要你處理; `need` of them, `more` not shown. `rows`: the projects. `known`: every line there is, shown or not. */
export interface Listing { top: Line[]; need: number; more: number; rows: Line[]; known: Line[] }
/** This many plain terminals of a project show by themselves. */
const PLAINS = 3;
/** So many stand in 要你處理 before the rest are counted. */
const NEEDS = 5;
/** A project's tower in its heading row: the tower's glyph (the theme's, where it has one), the state's icon, and a word unless it is idle. */
const TOWER = '<a class="ade-tower" aria-haspopup="menu"><svg width="16" height="16" viewBox="0 0 512 512" aria-hidden="true"><use data-icon="tower"/></svg><span class="ade-ico" aria-hidden="true"></span><span></span></a>';
interface Entry { ws?: string; block: Line[] }
const turned = (open: boolean): Line["fold"] => (open ? "open" : "shut");
/** One the server left open (plainclose.ts), with what runs there. */
interface Stay { id: string; program?: string }
const rankOf = (l: Line) => STATES[l.state!]?.rank;
/** Those he seldom talks to stand after a project's other agents, in this order (the boss, 12/31: 「main agent 應該最上面，整合者、部署者、火車應該往下方」); 0 for everyone else. */
const LOW = ["integrator", "releaser", "train"];
const lowOf = (u: Pick<Row, "role" | "duty">) => LOW.indexOf(u.role === "train" ? "train" : (u.duty ?? "")) + 1;
const lifted = (l: Line) => rankOf(l) !== undefined;

/** The lines to draw. `flips`: the folds he turned from how they start (a project open, everything else shut). `query` looks through every fold and the group. `all`: the group shows every one. */
export function linesOf(net: Net, { flips, query, at, here, read = finishes, all }: { flips: ReadonlySet<string>; query: string; at: number; /** The session on the page. */ here?: string; read?: Finishes; all?: boolean }): Listing {
	const waits = waitsOf(net, at), told = (r: Row) => stateOf({ ...r, tower: r.role === "tower" }, waits, at, read), words = query.toLowerCase().split(/\s+/).filter(Boolean), found = (l: Line) => words.every((w) => (l.called === undefined ? l.name : `${l.name} 塔台 tower ${l.called}`).toLowerCase().includes(w));
	const ship = shipModel(net)?.shipLines(net, at, here), mine = (key: string) => (key === here ? { here: true as const } : {});
	const sections = groupUnits(net).map((s) => ({ ...s, agents: s.groups.flatMap((g) => nest(g.rows)) })), first = new Set<string>(), twice = new Set<string>();
	for (const { key } of sections.flatMap((s) => s.agents)) (first.has(agentOf(key)) ? twice : first).add(agentOf(key));
	/** In a handover an agent has two sessions: one stands for it, and the one before is a line under it until its pane is gone. */
	const before = sections.flatMap((s) => s.agents).filter((a) => twice.has(agentOf(a.key)) && sessionOf(agentOf(a.key))?.key !== a.key);
	const entries: Entry[] = [], lines: { ws: string; label: string; shut: boolean; tower?: Line; rows: Line[] }[] = [];
	for (const s of sections) {
		const agents = s.agents.filter((a) => !before.includes(a)).sort((x, y) => lowOf(x) - lowOf(y)), plains = (net.plain ?? []).filter((p) => p.ws === s.id), shut = !words.length && flips.has(`p:${s.id}`);
		/** The base's own tower, which `groupUnits` puts first. */
		const boss = s.groups[0]!.id === "tower" ? s.agents[0] : undefined;
		let tower: Line | undefined;
		const rows = agents.flatMap((a): Line[] => {
			const up = a === boss, id = `a:${agentOf(a.key)}`, old = before.filter((b) => agentOf(b.key) === agentOf(a.key)), subs = [...old.flatMap((b) => b.subs), ...a.subs].filter((c) => words.length || !c.ended || c.key === here || waits.has(c.key) || at < (over(c) ?? Infinity));
			const line = (c: Row): Line => ({ id: `s:${c.key}`, kind: "agent", sub: true, name: c.name, route: { view: "session", ws: c.ws, key: c.key }, ...(old.some((b) => b.key === c.key) && !waits.has(c.key) ? { state: "closing" as const, say: STATES.closing.word() } : told(c)), ...mine(c.key) });
			const handed = old.map(line), kids = subs.map(line), open = up || Boolean(words.length) || flips.has(id) || subs.some((c) => c.key === here);
			// Those he has to act on leave the fold and the project; what stays behind goes wherever the agent goes.
			for (const l of [...handed, ...kids].filter(lifted)) entries.push({ ws: s.id, block: [{ ...l, sub: undefined }] });
			const stay = kids.filter((l) => !lifted(l));
			const own: Line = { id, kind: "agent", name: up ? `${noun("role_tower")} · ${s.label}` : a.name, ...(up ? { called: a.name } : {}), route: { view: "agent", agent: agentOf(a.key) }, ...told(a), ...(up ? {} : ship?.said(agentOf(a.key))), ...(stay.length && !words.length && !up ? { fold: turned(open), ...(open ? {} : { kids: stay.length }) } : {}), ...mine(a.key) };
			const under = [...handed.filter((l) => !lifted(l)), ...(open ? stay : [])], above = lifted(own) && found(own);
			if (above) entries.push({ ws: s.id, block: up ? [own] : [own, ...under] });
			if (up) return (tower = own), words.length && !lifted(own) ? [own, ...under] : under;
			if (ship && !above && !own.here && lowOf(a) && ship.hides(s.id, a.key, a.role === "train", agents.map((x) => x.key))) return under; // its list stands in its place
			return above ? [] : [own, ...under]; // one the search does not find leaves its subagents in the project
		});
		const many = !words.length && plains.length > PLAINS, unfolded = many && flips.has(`t:${s.id}`);
		const terms: Line[] = [...(many ? [{ id: `t:${s.id}`, kind: "plains" as const, name: m.ade_terms({ n: plains.length }), state: "term" as const, fold: turned(unfolded) }] : []), ...(many && !unfolded ? [] : plains).map((p): Line => ({ id: `x:${p.id}`, kind: "plain", name: p.name || m.ade_word_term(), state: "term", say: m.ade_word_term(), plain: p.id, ...mine(p.id) }))];
		lines.push({ ws: s.id, label: s.label, shut, tower, rows: [...rows, ...(ship?.rows(s.id) ?? []), ...terms].filter(found) });
	}
	const head = net.head, top: Line | undefined = head && { id: "head", kind: "agent", name: noun("head_tower"), route: { view: "head" }, ...stateOf({ ...head, tower: true }, waits, at, read), ...mine(head.key) };
	if (top && lifted(top)) entries.push({ block: [top] });
	for (const l of ship?.needs ?? []) entries.push({ block: [l] });
	// Those sb put away: one that somebody must act on stands above, the rest behind one line at the end, the tabs that closed by themselves behind a second in it.
	const put = net.away, asleep = (p: Put): Line => ({ id: `z:${p.session}`, kind: "agent", sub: true, name: p.name, route: { view: "session", ws: p.workspace, key: p.session }, ...stateOf(putFacts(p), waits, at, read), ...mine(p.session) });
	const resting = [...(put?.needs ?? []), ...(put?.rows ?? [])].map((p) => ({ p, l: asleep(p) })), stay = resting.filter(({ l }) => !lifted(l));
	for (const { p, l } of resting) if (lifted(l)) entries.push({ ws: p.workspace, block: [{ ...l, sub: undefined }] });
	const fold = (id: string, name: string, kids: Line[], more: Partial<Line>): Line[] => {
		const inside = words.length ? kids.filter((l) => l.kind === "agent" && found(l)) : kids, open = Boolean(words.length) || flips.has(id) || kids.some((l) => l.here);
		return inside.length ? [{ id, kind: "project", name, ...(words.length ? {} : { fold: turned(open) }), ...more }, ...(open ? inside : [])] : [];
	};
	const shutTabs = fold("z:closed", m.board_away_closed({ count: put?.closed.length ?? 0 }), (put?.closed ?? []).map(asleep), stay.length ? { kind: "plains", state: "done" } : {});
	const behind = stay.length ? fold("z:away", m.board_away({ count: stay.length }), [...new Set(stay.map(({ p }) => p.project))].flatMap((name): Line[] => [{ id: `z:p:${name}`, kind: "label", name }, ...stay.filter(({ p }) => p.project === name).map(({ l }) => l)]), put!.next === undefined ? {} : { say: m.board_away_next({ time: whenOf(put!.next, at) }) }) : [];
	const last = words.length || !behind.length || behind[0]!.fold === "open" ? [...behind, ...shutTabs] : behind;
	// The order: by kind, then the longest wait first; one whose time nobody knows comes after, in the net's order.
	const since = (e: Entry) => e.block[0]!.since ?? Infinity;
	const matched = entries.map((e) => ({ ...e, block: e.block.filter(found) })).filter((e) => e.block.length).sort((x, y) => rankOf(x.block[0]!)! - rankOf(y.block[0]!)! || (since(x) === since(y) ? 0 : since(x) < since(y) ? -1 : 1));
	const shown = words.length || all ? matched : matched.filter((e, i) => i < NEEDS || e.block.some((l) => l.here));
	const projects = lines.flatMap((p): Line[] => {
		const above = matched.filter((e) => e.ws === p.ws).length, rows = p.shut ? [] : p.rows;
		if (!rows.length && !(!words.length && (above || p.tower)) && !(p.shut && p.rows.length)) return [];
		return [{ id: `p:${p.ws}`, kind: "project", name: p.label, tower: p.tower, ...(words.length || !(above || p.rows.length) ? {} : { fold: turned(!p.shut) }), ...(above ? { say: m.ade_above({ n: above }) } : {}) }, ...rows];
	});
	// Only a row of the group says how long: elsewhere the time is not shown, and a minute that passes writes nothing there.
	const untimed = ({ since: _, badge, ...l }: Line): Line => (l.state ? { ...l, say: l.ship ?? badge, full: [l.full ?? l.say, l.ship].filter(Boolean).join(" · ") } : l), rows = [...(top && !lifted(top) && found(top) ? [top] : []), ...projects, ...(ship?.loose ?? []).filter(([, l]) => found(l)).flat(), ...last].map(untimed);
	return { top: shown.flatMap((e) => e.block.map((l, i) => (i ? untimed(l) : l))), need: matched.length, more: matched.length - shown.length, rows, known: [...matched.flatMap((e) => e.block), ...rows, ...rows.flatMap((l) => l.tower ?? [])] };
}

/** The next time a row changes with no snapshot: a finished one leaves, a "done" goes, one that has just stopped has stopped, or a day begins under a time. */
export const turnsAt = (net: Net, at: number) => Math.min(...groupUnits(net).flatMap((s) => s.groups.flatMap((g) => g.rows)).flatMap((r) => [over(r) ?? Infinity, r.ended ? Infinity : restTurns(r.rest, at)]).filter((t) => t > at));

const MINUTE = 60_000;
/** How long, as short as the row's corner: 21 分, 1 小時, 2 天. */
export const shortSpan = (ms: number) => ((n) => (n < 1 ? m.ade_just_now() : n < 60 ? m.ade_short_minutes({ n }) : n < 1440 ? m.ade_short_hours({ n: Math.floor(n / 60) }) : m.ade_short_days({ n: Math.floor(n / 1440) })))(Math.max(0, Math.floor(ms / MINUTE)));

/** The agent ADE opens by itself: in the project he asked for, or anywhere the one he was on last, else the first that waits, else the first; in the list's order, and one he seldom talks to only when there is no other. */
export function startAt(net: Net, { kept, ws, at }: { kept?: string; ws?: string; at: number }): Route | undefined {
	const all = unitsOf(net).filter((r) => !r.sub), own = all.filter((r) => r.base.id === ws), waits = waitsOf(net, at), turn = net.bases.map((b) => b.id), low = (r: (typeof all)[number]) => ("role" in r.unit ? lowOf(r.unit) : 0);
	const from = [...(own.length ? own : all)].sort((x, y) => turn.indexOf(x.base.id) - turn.indexOf(y.base.id) || low(x) - low(y));
	const pick = (own.length ? undefined : all.find((r) => agentOf(r.unit.key) === kept)) ?? from.find((r) => waits.has(r.unit.key)) ?? from.find((r) => !low(r)) ?? from[0];
	return pick && { view: "agent", agent: agentOf(pick.unit.key) };
}

export interface ListDeps { /** Opens a ship list; refused when its page did not load. */ ship?(...opens: NonNullable<Line["opens"]>): Promise<unknown>; flips: { get(): ReadonlySet<string>; flip(id: string): void }; /** Opens a plain terminal. */ plain(id: string): void; /** Closes terminals where nothing runs. */ close?(ids: string[]): Promise<Answer>; /** 立即喚醒 of one put away. */ away?: Wake; /** The facts of the agent on the page, or the terminal of `key`, once the page is on it. */ show?(what: "term" | "info", key?: string): void; now?(): number; /** Told at each draw: how many need him, and the first of them that is not on the page; a search changes neither. */ drawn?(need: number, next: Line | undefined): void }

/** Each writes only what differs. */
const write = (on: HTMLElement, value: string) => on.textContent !== value && ((on.textContent = value), true);
const titled = (on: HTMLElement, value: string) => on.title !== value && (on.title = value);
/** A timer that holds no process open: a test run ends while somebody waits. */
const later = (then: () => void, ms: number) => {
	const t = setTimeout(then, ms);
	(t as unknown as { unref?(): void }).unref?.();
	return t;
};

export function mountList({ flips, plain, ship = async () => {}, away = () => undefined, show = () => {}, now = Date.now, drawn, close = (ids) => post("close/plain", { ids }) }: ListDeps) {
	const box = h("input", { type: "search", class: "ade-search", autocomplete: "off", spellcheck: "false" }), add = tap("ade-add", "＋"), rows = hc("div", "ade-rows"), none = h("p", { class: "ade-none", role: "status" });
	const title = h("span", null), tally = hc("b", "ade-needs-count"), heading = hc("h3", "ade-needs-head", title, tally), top = hc("div", "ade-top"), quiet = hc("p", "ade-needs-none"), more = tap("ade-needs-more");
	const needs = hc("section", "ade-needs", heading, top, quiet, more), settings = hc("a", "ade-set");
	const tools = tap("ade-set ade-tools", m.tb_title());
	const find = hc("div", "ade-find", box, add), el = hc("nav", "ade-list", find, none, needs, rows, tools, settings);
	let net: Net = { bases: [] }, seen = net, here: string | undefined, listing: Listing = { top: [], need: 0, more: 0, rows: [], known: [] }, clock: ReturnType<typeof setTimeout> | undefined;
	/** The pointer is over the list; a newer arrangement waits for him to leave; every one of the group is shown; the agent whose row was brought into view, and whether the list had a height. */
	let under = false, stale = false, all = false, scrolled: string | undefined, sized = false;
	/** The terminals he has closed, whatever a snapshot from before says; and what a row says of a close, by the line's id. */
	const gone = new Set<string>(), notes = new Map<string, Partial<Line>>();
	const left = (from: Net): Net => ({ ...from, plain: from.plain?.flatMap((p) => (gone.has(p.id) ? [] : notes.get(`x:${p.id}`)?.state === "closing" ? { ...p, idle: undefined } : p)) });
	const make = (l: Line) => {
		const fold = tap("ade-turn"), go = l.route ? hc("a", "ade-go") : l.kind === "label" ? hc("span", "ade-go") : tap("ade-go");
		const flip = () => (flips.flip(l.id), redraw(true));
		fold.onclick = flip;
		if (!l.route && l.kind !== "label") go.onclick = () => (l.opens ? void (notes.delete(l.id), ship(...l.opens).catch(() => (notes.set(l.id, { ship: m.ade_retry(), say: m.ade_retry() }), redraw(true)))) : l.plain ? plain(l.plain) : (row.dataset.fold || box.value) && flip()); // a project with a tower alone has nothing to fold
		const line = h("span", { class: "ade-line", "aria-hidden": "true" }, hc("b", "ade-word"), hc("span", "ade-told"), hc("span", "ade-kids"));
		const row = h("div", { class: "ade-row", "data-kind": l.kind }, fold, iconSlot(), go, line, h("span", { class: "ade-time", "aria-hidden": "true" }));
		if (l.plain || l.id.startsWith("t:")) {
			const b = tap("ade-shut"); // always there, so the row keeps its place for it
			if (l.plain) drawIcon(b, "shut");
			b.onclick = (e) => void (e.detail > 1 || shut(l)); // the second press of a double one meant this row, and the next may stand here by then
			row.append(b);
		}
		return row;
	};
	/** Only what differs is written: a snapshot that changes one state touches one row. */
	const fill = (row: HTMLElement, own: Line) => {
		const l = { ...own, ...notes.get(own.id) };
		const [fold, ico, go, line, time] = row.children as unknown as HTMLElement[] as [HTMLElement, HTMLElement, HTMLElement, HTMLElement, HTMLElement];
		const [word, told, kids] = line.children as unknown as [HTMLElement, HTMLElement, HTMLElement], within = l.kids ? m.ade_kids({ n: l.kids }) : "", say = l.say ?? "", all = l.full ?? say, name = shownName(l), title = l.full ? `${name} · ${l.full}` : name, expanded = l.fold && String(l.fold === "open");
		write(go, name);
		titled(go, title);
		write(word, say);
		titled(word, l.full ?? "");
		write(told, l.told ?? "");
		write(kids, l.kids ? `+${l.kids}` : "");
		titled(kids, within);
		write(time, l.since === undefined ? "" : shortSpan(now() - l.since));
		put(go, "aria-label", all ? `${name}, ${all}` : undefined); // the word is told with the link
		if (row.getAttribute("data-word") !== (l.state ?? null) && l.state) drawState(row, ico, l.state);
		put(row, "data-word", l.state);
		put(row, "data-sub", l.sub && "");
		put(row, "data-ship", l.tone);
		put(row, "data-fold", l.fold);
		put(fold, "aria-expanded", expanded);
		put(fold, "aria-label", l.fold && (l.fold === "open" ? m.ade_fold({ name }) : [m.ade_unfold({ name }), within].filter(Boolean).join(", ")));
		if (l.kind === "project" || l.kind === "plains") (put(go, "aria-expanded", expanded), put(fold, "tabindex", "-1"));
		put(go, "aria-current", l.here && "page");
		put(go, "aria-haspopup", l.kind === "agent" || l.kind === "plain" || l.fold || l.id.startsWith("p:") ? "menu" : undefined);
		if (l.route) aim(go, l.route);
		const b = row.querySelector<HTMLButtonElement>(".ade-shut");
		if (b) {
			const n = idles(net, l.id.slice(2)).length, off = n < (l.plain ? 1 : 2);
			if (l.plain) put(b, "aria-label", m.close_tile({ title: name }));
			else if (!off) write(b, m.ade_shut_all({ n }));
			if ((b.disabled = off && l.state !== "closing") && document.activeElement === b) go.focus();
		}
		const t = l.tower, button = row.querySelector<HTMLElement>(".ade-tower") ?? (t && row.appendChild(html(TOWER))); // last, after the name in the Tab order; its column is at the row's right
		if (!t) return void button?.remove();
		const [, mark, said] = button!.children as unknown as [HTMLElement, HTMLElement, HTMLElement], label = `${t.name}, ${t.full ?? t.say}`;
		drawState(button!, mark, t.state!);
		write(said, t.state === "idle" ? "" : t.say!);
		for (const [name, value] of [["data-key", t.id], ["title", label], ["aria-label", label], ["aria-current", t.here && "page"]] as const) put(button!, name, value);
		aim(button!, t.route!);
	};
	/** The line of a row, or of a tower's button. */
	const lineOf = (on: HTMLElement) => [...listing.top, ...listing.rows, ...listing.rows.flatMap((l) => l.tower ?? [])].find((l) => l.id === on.dataset.key);
	/** What the menu's acts press: the row as a press would, then what the page has for the rest. Quit and Dismiss are quit.ts's, by the data on their own button. */
	function press(a: RowAct, l: Line, row: HTMLElement) {
		const go = () => (row.querySelector<HTMLElement>(".ade-go") ?? row).click(), name = l.called ?? l.name;
		if (a.do === "talk" || a.do === "open") go();
		if (a.do === "term" || a.do === "info") (go(), show(a.do, a.key));
		if (a.do === "copy") void copyText(name).then((ok) => void (ok || choose(name, [])));
		if (a.do === "fold") (flips.flip(l.id), redraw(true));
		if (a.do === "wake") a.press!();
		if (a.do === "shut") void shut(l);
		if (a.do === "add") {
			const b = h("button", { type: "button" });
			opener(b, a.base);
			el.append(b); // in the list, so its press is heard as ＋'s is: main.ts opens, the drawer shuts
			b.click();
			b.remove();
		}
	}
	/** Closes the terminals of a line where nothing runs, with no question. The server looks again, and what it leaves open says why on its row. */
	async function shut(l: Line) {
		const ids = idles(net, l.id.slice(2)), mine = [l.id, ...ids.map((id) => `x:${id}`)];
		const say = (id: string, word: string, state: State = "term") => notes.set(id, { say: word, full: word, state }), told = () => ((net = left(seen)), redraw(true));
		if (!ids.length) return;
		for (const id of mine) say(id, m.ade_word_closing(), "closing");
		told();
		const { closed = [], stayed = ids.map((id) => ({ id })) as Stay[] } = ((await close(ids).catch(() => undefined))?.body ?? {}) as { closed?: string[]; stayed?: Stay[] };
		for (const id of mine) notes.delete(id);
		for (const id of closed) gone.add(id);
		for (const { id, program } of stayed) say(`x:${id}`, program ? m.ade_shut_running({ name: program }) : m.ade_shut_not());
		if (!l.plain && stayed.length) say(l.id, m.ade_shut_left({ n: stayed.length }));
		told();
		later(() => (mine.forEach((id) => notes.get(id)?.state === "term" && notes.delete(id)), redraw()), 10_000);
	}
	/** What the open menu was opened with. */
	let given: RowAct[] = [];
	/** A chunk of its own (ademenu.ts), asked for as the list mounts, so this one keeps its budget; until it is here there is no menu. */
	let rows_: ReturnType<typeof rowMenu> | undefined;
	const menu = { row: () => rows_?.row(), close: () => rows_?.close() };
	let asked = false;
	/** Asked for as the list mounts, and again with a later draw after it failed to load. */
	const wantMenu = () => void (asked || ((asked = true), import("./ademenu.ts").then((chunk) => (rows_ = chunk.rowMenu(el, ".ade-tower, .ade-row", (row) => {
		const l = lineOf(row);
		return l && { name: shownName(l), state: l.state && STATES[l.state].word(), acts: (given = actsOf(net, l, away)).map((a) => ({ say: a.say, data: a.data, danger: a.do === "quit", press: () => press(a, l, row) })) };
	}, () => void setTimeout(() => catchUp()))), () => (asked = false))));
	wantMenu();
	/** The pointer, or the keyboard's focus, is on what the list shows: a focus that a press of the mouse left there holds nothing, and neither does the search, whose focus a browser shows after a press too. */
	const held = () => Boolean(menu.row()) || under || ((at) => Boolean(at && at !== el && at !== box && el.contains(at) && at.matches(":focus-visible")))(document.activeElement);
	/** While he is in the list no row moves under him: the places stay, and what each says goes on. */
	const settle = (next: Listing, free: boolean): Listing => {
		const places = (l: Listing) => JSON.stringify([l.top.map((x) => x.id), l.rows.map((x) => x.id), l.need]);
		stale = false;
		if (free || !held() || !listing.known.length) return next;
		const fresh = new Map(next.known.map((l) => [l.id, l]));
		const keep = (l: Line): Line => ((now) => (!now ? l : l.kind === "project" ? { ...now, say: l.say } : { ...now, sub: l.sub }))(fresh.get(l.id));
		const same = { ...listing, top: listing.top.map(keep), rows: listing.rows.map(keep), known: next.known };
		stale = places(same) !== places(next);
		return same;
	};
	/** The open agent's row comes into view when the agent changes, or the list comes into view; no snapshot scrolls it. */
	const reveal = () => {
		const agent = here && agentOf(here);
		if (!agent || agent === scrolled) return;
		// The last of them: a tower that stands in 要你處理 too brings its project's row.
		const row = [...el.querySelectorAll<HTMLElement>('.ade-row:not(.leaving) [aria-current="page"]')].at(-1)?.closest<HTMLElement>(".ade-row");
		if (!row) return;
		scrolled = agent;
		row.scrollIntoView({ block: "nearest" });
	};
	/** `free`: his own press changed what is shown, so it applies at once. */
	function redraw(free = false) {
		const at = now(), query = box.value.trim();
		const fresh = linesOf(net, { flips: flips.get(), query, at, here, all }), pressed = menu.row(), old = pressed && lineOf(pressed);
		if (old && !holds(given, actsOf(net, old, away))) menu.close(); // the one it was opened on is gone, another session stands for it, or it may not do that any more
		listing = settle(fresh, free);
		const focused = document.activeElement?.closest(".ade-row"), leaves = (row: Element) => row.classList.contains("leaving");
		sync(top, listing.top, make, fill);
		sync(rows, listing.rows, make, fill);
		if (focused && rows.contains(focused) && leaves(focused)) { // the row under the focus goes: the next one has it, else the one before
			const all = [...rows.children], at = all.indexOf(focused), stays = (row: Element) => !leaves(row);
			(all.slice(at).find(stays) ?? all.slice(0, at).findLast(stays))?.querySelector<HTMLElement>(".ade-go")?.focus({ preventScroll: true });
		}
		const turns = [turnsAt(net, at), ...listing.top.flatMap((l) => (l.since === undefined ? [] : [nextMinute(l.since, at)]))], next = Math.min(...turns);
		clearTimeout(clock);
		if (next < Infinity) clock = later(() => el.hidden || redraw(), Math.min(next - at, 2 ** 31 - 1)); // more than a timer holds would run at once
		const some = listing.top.length > 0, say = query && !some && !listing.rows.length ? m.ade_none() : "";
		none.hidden = !say;
		write(none, say);
		needs.hidden = Boolean(query) && !some; // a search that finds nobody up here says nothing about who waits
		heading.hidden = !some;
		quiet.hidden = some;
		const count = String(listing.need), rest = listing.more ? m.ade_needs_more({ n: listing.more }) : all && !query && listing.need > NEEDS ? m.ade_needs_less() : "";
		if (write(tally, count)) heading.append(tally); // put in again: a theme draws its ring anew
		more.hidden = !rest;
		write(more, rest);
		put(more, "aria-expanded", String(all));
		// ＋ opens an agent in the project on the page, else in the first one; a project of another computer opens none here, and with no project at all it asks for a folder.
		const on = net.bases.find((b) => !b.box && (b.tabs.some((t) => t.units.some((u) => u.key === here || u.subs.some((s) => s.key === here))) || b.tower?.key === here || net.plain?.some((p) => p.id === here && p.ws === b.id))) ?? net.bases.find((b) => !b.box);
		opener(add, on);
		put(add, "aria-label", on ? m.ade_new_in({ name: on.label }) : m.ade_pick_folder());
		add.title = add.getAttribute("aria-label")!;
		reveal();
		if (drawn) {
			const every = query ? linesOf(net, { flips: flips.get(), query: "", at, here }) : fresh; // neither a search nor a held list changes who is next, nor how many the phone's bar counts: the search's words can stay when the list is shut
			drawn(every.need, every.top.find((l) => !l.here && l.route && l.state && lifted(l)));
		}
	}
	box.oninput = () => redraw(true);
	box.addEventListener("keydown", (e) => {
		if (e.key === "Escape" && box.value) (e.preventDefault(), (box.value = ""), redraw(true));
		if (e.key === "Enter" && !e.isComposing) [...el.querySelectorAll<HTMLElement>(".ade-row:not(.leaving) .ade-go")].find((g) => g.hasAttribute("data-route"))?.click();
	});
	// Enter held down on a cross goes on in the row that has the focus by then: it would open that one.
	el.addEventListener("keydown", (e) => e.repeat && e.key === "Enter" && e.preventDefault());
	more.onclick = () => ((all = !all), redraw(true));
	const catchUp = () => void (stale && !held() && redraw());
	el.addEventListener("pointerenter", () => (under = true));
	el.addEventListener("pointerleave", () => ((under = false), catchUp()));
	el.addEventListener("focusout", () => void (stale && setTimeout(catchUp))); // the focus is nowhere for a moment while it moves
	new ResizeObserver(() => {
		const has = rows.clientHeight > 0;
		if (has && !sized) (scrolled = undefined), reveal();
		sized = has;
	}).observe(rows);
	aim(settings, { view: "settings" });
	return {
		el, tools, menu, /** Its foot: the way to the settings. */ settings,
		draw(next: Net, at: string | undefined) {
			wantMenu();
			[seen, net, here] = [next, left(next), at];
			// The words are read at each draw: the language or the theme's words can change while the list stands.
			[box.placeholder, settings.textContent] = [m.ade_search(), m.settings()];
			put(box, "aria-label", m.ade_search());
			put(el, "aria-label", m.ade_list());
			[title.textContent, quiet.textContent] = [m.ade_needs(), m.ade_needs_none()];
			put(needs, "aria-label", m.ade_needs());
			if (el.hidden) under = false; // hidden from under the pointer, which never left
			attend(unitsOf(net).map((r) => r.unit), here, now());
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
