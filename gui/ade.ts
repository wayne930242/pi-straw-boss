import type { Net } from "../src/contracts/snapshot.ts";
import type { Wake } from "./adeacts.ts";
import { mountRest } from "./aderest.ts";
import { again, sheet } from "./backstack.ts";
import { mountList, opener, startAt } from "./adelist.ts";
import { covered, narrow, onNarrow } from "./adelimits.ts";
import { mountPhone } from "./adephone.ts";
import type { mountShip, ShipPage } from "./ship.ts";
import type { NeedDoor, needDoor } from "./need.ts";
import type { mountPaused, Paused } from "./paused.ts";
import { mountFoot } from "./adefoot.ts";
import { moreDoor } from "./pausedoor.ts";
import { type LoadMachines, type LoadRules, machineDoor, ruleDoor } from "./pagedoor.ts";
import { followKeyboard } from "./composer.ts";
import { psheet, refit } from "./psheet.ts";
import { agentOf } from "./agent.ts";
import { h, hc, tap } from "./dom.ts";
import { createPrefs } from "./prefs.ts";
import { formatRoute, type Route } from "./router.ts";
import { m } from "./sentences.ts";

// ADE (docs/specs/2026-12-24-ade.md §4): the list at the left, and in the middle one agent's conversation, which is today's session view (session.ts) laid out by ade.css. This is what stands around it: the list, the words where
// there is no agent to show, and a plain terminal in the middle. A chunk of its own, loaded with ade.css the first time the page is in ADE; main.ts draws it with every snapshot and every route.

type Mount = typeof import("./toolbox.ts").mountToolbox;
interface Tools { el: HTMLElement; box?: ReturnType<Mount> }
export interface AdeDeps {
	loadTools?(): Promise<Mount>;
	toolsDemo?: boolean;
	/** The chunks of the pages it opens: the page names them, since this chunk has a budget to keep. */
	loadRules: LoadRules;
	loadMachines: LoadMachines;
	loadNeed(): Promise<typeof needDoor>;
	loadShip?(): Promise<typeof mountShip>;
	/** The pane of paused work. */
	loadPaused(): Promise<typeof mountPaused>;
	shell: HTMLElement;
	store: Pick<Storage, "getItem" | "setItem">;
	/** Goes to a route in place of the history entry shown. */
	go(route: Route): void;
	/** Shows a terminal inside a host until the function it gives is called. */
	embed(key: string, name: string, host: HTMLElement, end: () => void): Promise<() => void>;
	/** The sheet with an agent's facts (the dossier). */
	info: { open(): boolean; show?(): void; close(): void; /** One step out of a document it shows; false when it shows none. */ back?(): boolean };
	/** 繼續 of one put away, as its foot has it. */
	away?: Wake;
	/** Shows the terminal of the session the page is on, or is going to. */
	terminal?(key: string): void;
	now?(): number;
}
export type Ade = ReturnType<typeof mountAde>;
/** So many turned folds are kept: those of agents long gone fall off the front. */
const FOLDS = 200;

export function mountAde({ shell, store, go, embed, info, away, terminal, toolsDemo, loadTools = async () => (await Promise.all([import("./toolbox.ts"), import("./toolbox.css")]))[0].mountToolbox, loadRules, loadMachines, loadNeed, loadShip, loadPaused, now = Date.now }: AdeDeps) {
	const prefs = createPrefs(store), flips = new Set(prefs.get("adeFolds").split(" ").filter(Boolean));
	let net: Net | undefined, route: Route = { view: "map" }, at: Route = route, lost = false, term: { id: string; under: Route; off?: () => void } | undefined;
	const flip = (id: string) => {
		if (!flips.delete(id)) flips.add(id);
		prefs.set("adeFolds", [...flips].slice(-FOLDS).join(" "));
	};
	const phone = mountPhone(shell);
	followKeyboard(); // a plain terminal has a keyboard too, also with no conversation mounted yet
	const list = mountList({ flips: { get: () => flips, flip }, plain: (id) => (uncover(), open(id)), ship: (repo, piece) => (uncover(), openShip(repo, piece)), away, show: (what, key) => (what === "term" ? terminal?.(key!) : info.show?.()), now, drawn: phone.needs });
	const title = h("h2", null), why = h("p", null), act = tap("ade-act"), start = h("section", { class: "ade-start", hidden: "" }, title, why, act);
	const name = h("h2", null), dir = h("small", null), host = hc("div", "ade-shell"), plain = h("section", { class: "ade-plain", hidden: "" }, h("header", null, name, dir), host);
	start.hidden = plain.hidden = true;
	// A phone has the list in the drawer (drawer.ts), pulled out of the edge or by this button.
	const menu = h("button", { type: "button", class: "ade-menu", "aria-label": m.ade_list() });
	const drawer = () => document.dispatchEvent(new Event("sb-drawer"));
	menu.onclick = drawer;
	shell.append(menu, start, plain);
	shell.querySelector("#stage")?.before(menu); // the Tab key goes as the eye does: the switch, the list, the conversation
	shell.append(phone.sheet, phone.bar); // and on a phone the bar last, where it stands
	// The pane of paused work (paused.ts) is asked for when its door is first pressed, or when it was left open.
	let pane: Paused | undefined, loading: Promise<unknown> | undefined, paused = prefs.get("adePaused"), failed = false;
	const facts = moreDoor(() => shell.querySelector<HTMLElement>(".head-info")?.click()), foot = mountFoot(() => turnPane(!paused));
	shell.querySelector("#stage")?.before(facts.el);
	list.el.append(foot.el);
	const live = () => document.body.dataset.stale !== "true";
	/** `on`: ADE is on show. */
	function drawPaused(on: boolean) {
		const n = (net?.away?.needs.length ?? 0) + (net?.away?.rows.length ?? 0), open = on && paused;
		facts.draw(on);
		foot.draw(n, paused, failed ? m.ade_retry() : undefined);
		phone.paused(n, failed ? m.ade_retry() : undefined);
		shell.toggleAttribute("data-pane", open && Boolean(pane));
		if (!open) return pane?.hide();
		if (pane) return void (pane.el.hidden ? pane.show() : 0, pane.draw(net, live()));
		loading ??= loadPaused().then(
			(mount) => {
				pane = mount({ shut: () => (turnPane(false), narrow() || foot.door.focus()), talk: toTalk });
				phone.sheet.before(pane.el);
				pane.draw(net, live());
				drawPaused(!menu.hidden);
			},
			() => ((loading = undefined), (paused = false), (failed = true), drawPaused(!menu.hidden)),
		);
	}
	/** He goes to a conversation: what stands over it goes. */
	const toTalk = () => (leave(false), shut("away"));
	function turnPane(to: boolean) {
		prefs.set("adePaused", (paused = to));
		failed = false;
		if (to) (info.close(), phone.close(), shutList());
		drawPaused(true);
	}
	/** Where the pane stands over the conversation, what he opens from the list takes its place again. */
	const uncover = () => void (paused && covered() && turnPane(false));
	list.el.addEventListener("click", (e) => void ((e.target as Element).closest?.('a, .ade-set, .ade-tower, .nd-line') && uncover()));
	const shutList = () => ((panel) => panel && !panel.inert && drawer())(document.querySelector<HTMLElement>(".drawer"));
	/** On a phone the list stands in the drawer, once that chunk is here, and moves with it. */
	const phoned = (el: HTMLElement) => {
		const drawn = narrow() && document.querySelector<HTMLElement>(".drawer");
		if (drawn) psheet(drawn, { shut: drawer, tab: "list", open: () => drawn.classList.contains("on") });
		if (el.parentNode !== (drawn || shell)) drawn ? drawn.append(el) : menu.before(el);
	};

	phoned(list.el);
	/** In the foot's line the button of the lines' roster stands after 掛起, and under 更多 are 工具箱, the notices of the header (a phone that asks to pair, a team's alert) and 設定. In the other modes the notices are back in the header, before its popovers, and the roster's button behind auto mode's switch.
	    A phone has no foot: all of it, 工具箱 and 設定 too, stands in the sheet of 更多 (adephone.ts). */
	const notices = shell.querySelector("#alert-row"), popovers = shell.querySelector("#done-pop"), roster = shell.querySelector("#roster-open"), auto = shell.querySelector("#auto-sw");
	const footed = (on: boolean) => {
		const low = on && narrow(), more = low ? phone.acts : foot.menu, mine = (el: Element) => list.el.contains(el) || phone.acts.contains(el);
		if (!more.contains(list.tools)) more.append(list.tools, list.settings);
		if (notices && popovers) on ? more.contains(notices) || (low ? more.append(notices) : list.settings.before(notices)) : mine(notices) && popovers.before(notices);
		if (roster && auto) on ? (low ? more : foot.el).contains(roster) || (low ? more.append(roster) : foot.door.after(roster)) : mine(roster) && auto.after(roster);
	};
	if (notices) foot.watch(notices);
	// A phone turned on its side is a wide screen: the list and its foot are in their place at once, not at the next snapshot, and what a wide screen does not show is shut, with its step of the history.
	onNarrow(() => {
		const on = !menu.hidden;
		phone.close();
		if (on) shutList();
		refit();
		phoned(list.el);
		footed(on);
		if (on && net) (doors(net), show());
	});

	// The conversation stays mounted at its own route, including any unfinished message.
	const stage = shell.querySelector("#stage");
	let tools: Tools | undefined;
	// Back closes the toolbox (a step at a time, as Escape does) and a plain terminal.
	const toolsStep = sheet(() => (tools?.box?.back() ? toolsStep(true) : leave())), plainStep = sheet(() => (close(), show()));
	function leave(focus = true) {
		if (!tools) return;
		toolsStep(false);
		tools.box?.close(); tools.el.remove(); tools = undefined;
		stage?.removeAttribute("inert"); shell.removeAttribute("data-tools");
		list.el.hidden = false; menu.onclick = drawer; menu.setAttribute("aria-label", m.ade_list());
		if (focus) (list.el.closest(".drawer") ? phone.more : foot.more).focus();
	}
	list.tools.onclick = () => openTools();
	/** A page of the list's takes the conversation's place, and that of another. */
	const stand = (page: HTMLElement) => (foot.menu.hidePopover?.(), shut("away"), shutList(), phone.close(), close(), info.close(), show(), menu.after(page), uncover(), page.addEventListener("click", uncover));
	const rules = ruleDoor(loadRules, stand, () => (narrow() ? phone.more : rules.el).focus());
	const remote = machineDoor(loadMachines, stand, () => (narrow() ? phone.more : foot.more).focus());
	/** 規定 stands before 更多, and 遠端機器 first under it; on a phone both are in its sheet, 遠端機器 first. */
	const doors = (snap: Net | undefined) => (rules.draw(snap?.rules, narrow() ? list.tools : foot.more), remote.draw(snap?.machines, narrow() && rules.el.isConnected ? rules.el : list.tools));
	/** The questions kept for him (need.ts): their line comes with the first of them. */
	let late: NeedDoor | undefined, coming: Promise<unknown> | undefined;
	const kept = (need: Net["need"]) => (late ? late.draw(need) : need && (coming ??= loadNeed().then((door) => (late = door({ list: list.el, stand })).draw(net?.need)).catch(() => (coming = undefined)))); // the next snapshot tries again
	/** 上線清單 of a repository (ship.ts): a row of the list opens it, or turns the open one to another piece. */
	let ship: ShipPage | undefined, opening = 0;
	async function openShip(repo: string, piece?: string) {
		if (ship) return ship.show(repo, piece);
		const mine = ++opening, mount = await loadShip!();
		if (mine !== opening || !net?.ship || list.el.hidden) return;
		ship = mount({ stand, repo, piece, net, gone: (back, id) => ((ship = undefined), show(), back && (narrow() ? shell.querySelector<HTMLElement>('.ade-bar [data-act="list"]') : list.el.querySelector<HTMLElement>(`[data-key="ship:${id}"] .ade-go`))?.focus()), turned: () => show() });
		show();
	}
	const pages = () => [ship, remote.page(), rules.page(), late?.page()], shut = (how: "away" | "leave") => pages().forEach((p) => p?.[how]());
	list.el.addEventListener("click", (e) => (e.target as Element).closest?.("a[data-route]") && shut("away")); // the agent under the page too, whose address is there already
	async function openTools(target?: import("../src/contracts/loaded.ts").LoadedTarget) {
		if (tools || list.el.hidden) return;
		foot.menu.hidePopover?.(); // the list goes, and would bring it back
		shut("leave");
		phone.close();
		shutList();
		close(); if (info.open()) info.close(); show();
		const el = h("section", { class: "toolbox", "aria-label": m.tb_title(), "data-hush": "" }, m.loading());
		const current: Tools = { el }; tools = current;
		toolsStep(true);
		list.tools.textContent = m.tb_title(); menu.setAttribute("aria-label", m.tb_back());
		list.el.hidden = true; stage?.setAttribute("inert", ""); shell.setAttribute("data-tools", "");
		menu.onclick = () => leave(); menu.after(el); uncover(); el.addEventListener("click", uncover);
		try {
			const mount = await loadTools();
			if (tools === current) current.box = mount({ el, prefs, target, leave: () => leave() });
		} catch {
			if (tools !== current) return;
			leave(); list.tools.textContent = `${m.tb_title()} · ${m.ade_retry()}`;
			if (!narrow()) foot.menu.showPopover?.(); // where it says so
		}
	}
	function close() {
		term?.off?.();
		term = undefined;
		plainStep(false);
	}
	/** A plain terminal takes the middle; the agent under it stays the page's address, and any other route closes it. */
	function open(id: string) {
		const p = net?.plain?.find((x) => x.id === id);
		if (list.el.closest(".drawer")) drawer(); // shuts it: the terminal is behind it
		if (!p || term?.id === id) return;
		close();
		shut("away");
		info.close(); // the sheet tells of the agent, not of this terminal
		const mine = (term = { id, under: route } as NonNullable<typeof term>);
		plainStep(true);
		void embed(`grant:${id}`, p.name || m.ade_word_term(), host, () => {}).then((off) => (term === mine ? (mine.off = off) : off()));
		show();
	}
	function show() {
		const p = term && net?.plain?.find((x) => x.id === term!.id);
		if (term && (!p || term.under !== route)) close();
		plain.hidden = !term;
		if (p && term) [name.textContent, dir.textContent] = [p.name || m.ade_word_term(), p.dir ?? ""];
		const none = lost && !term, base = net?.bases.find((b) => !b.box);
		start.hidden = !none;
		if (none) {
			[title.textContent, why.textContent, act.textContent] = base ? [m.ade_no_agent(), m.ade_no_agent_more(), m.ade_new()] : [m.ade_no_project(), m.ade_no_project_more(), m.ade_pick_folder()];
			opener(act, base);
		}
		shell.toggleAttribute("data-ade-over", none || Boolean(term));
		phone.draw(true, none || Boolean(term));
		if (net) list.draw(net, term ? term.id : ship ? `ship:${ship.repo()}` : "key" in at ? at.key : at.view === "head" ? net.head?.key : undefined);
	}
	return {
		mountRest, openTools,
		/** He goes to a conversation from a part that is none of ADE's own (the line of the lent Mac, loan.ts): all that stands over it goes. */
		talk: () => void (menu.hidden ? paused && covered() && prefs.set("adePaused", (paused = false)) : (uncover(), toTalk(), phone.close(), shutList(), close(), info.close(), show())),
		/** `on`: the page is in ADE, and not on the settings page. `shown`: the session the route stands for (pagecore.ts `drawn`). */
		draw(on: boolean, snap: Net | undefined, to: Route, shown: Route) {
			if (!on || formatRoute(route) !== formatRoute(to)) (leave(false), shut("away"));
			if (on && menu.hidden) again();
			menu.hidden = !on; list.el.hidden = !on || !!tools;
			footed(on);
			if (on) doors(snap), kept(snap?.need);
			refit();
			if (!on) return void (list.menu.close(), close(), phone.draw(false, false), drawPaused(false), (start.hidden = plain.hidden = true), shell.removeAttribute("data-ade-over"));
			[net, route, at] = [snap, to, shown];
			// A sheet that was left open does not come back over a phone's page.
			if (paused && !pane && !loading && narrow()) paused = false;
			drawPaused(true);
			if (!net) return;
			ship?.net(net);
			// ADE has no map and no page for a project, and an address can name an agent that is gone: it goes to one that is here.
			lost = to.view === "map" || to.view === "workspace" || ("ws" in shown && !shown.ws); // no session of that agent was ever told of
			const next = lost ? startAt(net, { kept: prefs.get("adeAgent") ?? undefined, ws: to.view === "workspace" ? to.ws : undefined, at: now() }) : undefined;
			if (next && formatRoute(next) !== formatRoute(to)) return go(next);
			if ("key" in shown && shown.ws && prefs.get("adeAgent") !== agentOf(shown.key)) prefs.set("adeAgent", agentOf(shown.key));
			phoned(list.el);
			show();
			if (toolsDemo) { toolsDemo = false; requestAnimationFrame(() => void openTools()); }
		},
		/** Escape closes what is open over the conversation; true when it had something to close. */
		escape(): boolean {
			if (pane && paused && !narrow() && covered() && (tools || pages().some(Boolean))) return pane.escape(); // it is the one on top
			if (tools) { if (!tools.box?.back()) leave(); return true; }
			if (pane?.el.contains(document.activeElement)) return pane.escape();
			if (phone.close() || pages().some((p) => p?.escape())) return true;
			if (!info.open()) return pane?.escape() ?? false;
			if (info.back?.()) return true;
			info.close();
			return true;
		},
	};
}
