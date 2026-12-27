import type { Base, Net, Unit } from "../src/contracts/snapshot.ts";
import { unitsOf } from "./units.ts"; import { can, type Can } from "./boxmodel.ts";
import { backShuts } from "./backstack.ts";
import { m } from "./sentences.ts";
import type { NetRoute } from "./router.ts";

// Quit: the buttons on the map that close a unit, a tower, a squad, or a base, and what a click on one does; a finished subagent's Dismiss, and the HUD's Dismiss finished (every one at once). A button's data-close names what it closes and its data
// the rest (key, name, role, ws, tab); the click asks first in the page's own dialog (a browser confirm can be dismissed by an attached tool before it is seen), then
// posts close/unit, close/tab, or (for a base, checked first) close/all. The net shows what went, and a refusal says why in the same dialog.

/** Aims a `.quit-btn` at what it closes. `hidden` is for one that may not quit. */
function aim(button: HTMLElement, data: Record<string, string>, label: string, aria?: string, hidden = false) {
	Object.assign(button.dataset, data);
	[button.hidden, button.textContent] = [hidden, label];
	if (aria) button.setAttribute("aria-label", aria);
}
/** What a remote base's box lets through (boxmodel.ts `can`); a local base's units allow everything. */
type Allowed = (action: Can) => boolean;
const all: Allowed = () => true;
/** A unit's own; quitting is the map's alone, and a subagent is its launcher's to quit. A finished subagent is dismissed instead, on every page. A unit of a remote base has the entry only when its box lists it (`allowed`). */
export const aimUnit = (button: HTMLElement, u: { key?: string; name: string; role: string; control?: boolean; ended?: boolean }, allowed: Allowed = all) =>
	u.role === "subagent" && u.ended && u.key ? aim(button, { close: "dismiss", key: u.key, name: u.name, role: u.role }, m.dismiss(), m.dismiss_unit({ name: u.name }), !allowed("dismiss"))
		: aim(button, { close: "unit", key: u.key ?? "", name: u.name, role: u.role }, m.quit(), m.close_unit({ name: u.name }), !(u.control && u.key) || u.role === "subagent" || !allowed("close-unit"));
/** The base's tower alone, its mains back to members. A remote base's tower is the box's own: Quit tower is the box scope's (`tower` in can). */
export const aimTower = (button: HTMLElement, tower: Base["tower"], allowed: Allowed = all) => aim(button, { key: tower?.key ?? "", name: tower?.name ?? "", role: "tower" }, m.quit_tower(), undefined, !tower?.control || !allowed("tower") || !allowed("close-unit"));
/** The Quit in a unit's own session view is the map's for that unit (a tower's as Quit tower), shown only where the map shows one: a finished subagent's Dismiss and a subagent's launcher are the map's alone. */
export function aimSession(button: HTMLElement, hit: { u: { key: string; name: string; role: string; control?: boolean; ended?: boolean }; base: Base } | undefined) {
	button.dataset.close = "unit";
	const allowed: Allowed = (a) => can(hit?.base, a);
	if (hit?.u.role === "tower" && hit.base.tower?.key === hit.u.key) aimTower(button, hit.base.tower, allowed);
	else if (hit) aimUnit(button, hit.u, allowed);
	button.hidden = !hit || button.dataset.close !== "unit" || button.hidden;
}
/** A remote base is never closed from here: it holds the box's tower and other teams' units (decision 9). */
export const aimBase = (button: HTMLElement, b: Base) => aim(button, { ws: b.id, name: b.label }, m.quit(), m.close_base({ name: b.label }), Boolean(b.box));
export const aimSquad = (button: HTMLElement, b: Base, t: { id: string; label: string }) => aim(button, { ws: b.id, name: t.label, tab: t.id }, m.quit(), m.close_squad({ name: t.label }), !can(b, "close-tab"));

const sheet = (text: string, yes?: string): Promise<boolean> => new Promise((done) => {
	const d = document.createElement("dialog"), p = document.createElement("p"), row = document.createElement("div");
	const button = (label: string, cls: string, answer: boolean) => Object.assign(document.createElement("button"), { type: "button", className: cls, textContent: label, onclick: () => (d.close(), done(answer)) });
	[d.className, p.textContent, row.className] = ["sheet", text, "sheet-row"];
	row.append(...(yes ? [button(m.cancel(), "later", false), button(yes, "sheet-yes", true)] : [button(m.close(), "later", false)]));
	d.append(p, row);
	d.addEventListener("close", () => (d.remove(), done(false)));
	document.body.append(d);
	d.showModal();
	backShuts(d);
});

/** How long after a sheet opened a pointer's press on a danger choice is not taken: the second press of a double one was meant for what stood there before. A key's is, since the focus starts on Cancel. */
const PRESS_MS = 500;
/** The page's confirm with more than one yes: a Cancel and one button per choice, in order (with no choice, a notice with Close). Cancel has the focus, so an Enter does not take a choice. A `danger` choice is the heavier one (a solid fill and a border, not colour alone), a `plain` one an ordinary button. Resolves the chosen value, or undefined when cancelled or dismissed (an Escape, a click away). */
export const choose = <T extends string>(text: string, choices: { label: string; value: T; tone?: "danger" | "plain" }[]): Promise<T | undefined> => new Promise((done) => {
	const d = document.createElement("dialog"), p = document.createElement("p"), row = document.createElement("div");
	const opened = performance.now(), button = (label: string, cls: string, value?: T, danger = false) => Object.assign(document.createElement("button"), { type: "button", className: cls, textContent: label, onclick: (e?: MouseEvent) => { if (!(danger && e?.detail && e.timeStamp - opened < PRESS_MS)) (d.close(), done(value)); } });
	const first = button(choices.length ? m.cancel() : m.close(), "later");
	[d.className, p.textContent, row.className] = ["sheet", text, "sheet-row"];
	row.append(first, ...choices.map((c) => button(c.label, c.tone === "danger" ? "sheet-yes sheet-danger" : c.tone === "plain" ? "later" : "sheet-yes", c.value, c.tone === "danger")));
	d.append(p, row);
	d.addEventListener("close", () => (d.remove(), done(undefined)));
	document.body.append(d);
	d.showModal();
	backShuts(d);
	first.focus();
});

/** The keys of the finished subagents the Dismiss finished button can hide: this computer's, as the server counts them (net.ts: the subagents of the tower, of each tab's units, and of the outside units), and an ally box's while its session is live and the box lists `dismiss` (boxmodel.ts `can`). */
const endedRows = (net: Net) => unitsOf(net).filter((r) => r.sub && "ended" in r.unit && r.unit.ended && can(r.base, "dismiss"));
export const endedSubs = (net: Net): string[] => endedRows(net).map((r) => r.unit.key);

/** The HUD's Dismiss finished button: shown only while a finished subagent is on the net, and says how many. */
export function showDismissAll(button: HTMLElement, net: Net) {
	const n = endedSubs(net).length;
	button.hidden = !n;
	if (n) button.textContent = m.dismiss_all({ count: n });
}

/** Dismisses finished subagents, one by key or all; a refusal or no answer says why in the page's dialog. Resolves whether it went. */
export const dismiss = (body: { key: string } | { all: true }) => import("./post.ts").then(({ post }) => post("dismiss", body)).then((r) => r.ok || (sheet(r.body.reason ?? m.refused({ status: r.status })), false), () => (sheet(m.no_answer()), false));

/**
 * Dismiss finished: this computer's finished subagents by the server's `all`, and each ally box's by its own key, as one row's Dismiss sends it (an `all` never reaches a box: it would hide the finished units of every team on it, operateroutes.ts).
 * The first refusal says why once (`dismiss` shows it) and stops the rest. Resolves whether everything went.
 */
export async function dismissFinished(net: Net | undefined, send: (body: { key: string } | { all: true }) => Promise<boolean> = dismiss): Promise<boolean> {
	if (!(await send({ all: true }))) return false;
	for (const { unit: { key } } of net ? endedRows(net).filter((r) => r.base.box) : []) if (!(await send({ key }))) return false;
	return true;
}

export interface QuitDeps { route(): NetRoute; net(): Net | undefined; go(route: NetRoute): void }

/** A view of what was just closed goes up to what is left: a closed base to the map, a closed squad or unit to its base. */
export function leave(d: DOMStringMap, { route, net, go }: QuitDeps) {
	const current = route();
	if (!("ws" in current)) return;
	if (d.close === "base") return void (current.ws === d.ws && go({ view: "map" }));
	const keys = (units: Unit[]): string[] => units.flatMap((u) => [u.key, ...keys(u.subs)]);
	const tab = d.close === "tab" && current.ws === d.ws ? net()?.bases.find((x) => x.id === d.ws)?.tabs.find((t) => t.id === d.tab) : undefined;
	if (current.view === "session" && (d.close === "unit" ? current.key === d.key : tab && keys(tab.units).includes(current.key))) go({ view: "workspace", ws: current.ws });
}

export function mountQuit(deps: QuitDeps) {
	document.addEventListener("click", (event) => {
		const b = (event.target as Element | null)?.closest?.<HTMLElement>("button[data-close]"), d = b?.dataset;
		if (!b || !d) return;
		event.preventDefault();
		if (d.close === "head") return void sheet(m.head_close_ask(), m.head_close()).then((yes) => yes && (b.toggleAttribute("disabled", true), import("./post.ts").then(({ post }) => post("head/close", {})).then((r) => r.ok || sheet(r.body.reason ?? m.refused({ status: r.status })), () => sheet(m.no_answer())).finally(() => b.toggleAttribute("disabled", false))));
		if (d.close === "dismiss") return void dismiss({ key: d.key! });
		if (d.close === "dismiss-all") return void dismissFinished(deps.net());
		const ask = d.close === "base" ? m.close_base_ask : d.close === "tab" ? m.close_squad_ask : d.role === "tower" ? m.close_tower_ask : m.close_unit_ask;
		void sheet(ask({ name: d.name ?? "" }), m.quit()).then((yes) => {
			if (!yes) return;
			b.toggleAttribute("disabled", true);
			void import("./post.ts").then(({ post }) => post(`close/${d.close === "base" ? "all" : d.close}`, d.close === "unit" ? { key: d.key } : { workspace: d.ws, ...(d.tab && { tab: d.tab }), }))
				.then((r) => (r.ok ? leave(d, deps) : sheet(r.body.reason ?? m.refused({ status: r.status }))), () => sheet(m.no_answer())).finally(() => b.toggleAttribute("disabled", false));
		});
	});
}
