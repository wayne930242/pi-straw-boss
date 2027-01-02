import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { NO_PAGES } from "./ade-pages.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { rulesOf, scopedRulesOf } from "./css-rules.ts";
import { popped } from "../gui/backstack.ts";
import { fakeHistory, rest } from "./fake-history.ts";
import type { Mark } from "../src/netdata.ts";
import type { Base, Net, Unit } from "../src/contracts/snapshot.ts";
import { mountAde } from "../gui/ade.ts";
import { learn, sessionOf } from "../gui/agent.ts";
import { noun } from "../gui/nouns.ts";
import { m } from "../gui/paraglide/messages.js";
import { formatRoute, type Route } from "../gui/router.ts";

// ADE's page around the session view (gui/ade.ts; docs/specs/2026-12-24-ade.md §4, frames 14 to 20): which agent it opens, what it says with none, and a plain terminal in the middle.
sessionGlobals();

const unit = (key: string, mark: Mark = "idle", o: Partial<Unit> = {}): Unit => ({ id: key, key, control: true, name: key, role: "main", mark, subs: [], ...o });
const base = (id: string, units: Unit[], o: Partial<Base> = {}): Base => ({ id, label: id, mark: "idle", tower: null, tabs: [{ id: `${id}:t`, label: "t", units }], outposts: [], outside: [], ...o });
const settle = () => new Promise((r) => setImmediate(r));

/** The page as main.ts drives it: `go` moves the route and draws again. */
function world(stored: Record<string, string> = {}) {
	const kept = new Map(Object.entries(stored)), shell = new El("div"), shows: string[] = [], w = { went: [] as string[], route: { view: "map" } as Route, net: undefined as Net | undefined, shows, info: false, steps: 0 };
	page.body.replaceChildren(shell);
	const ade = mountAde({
		...NO_PAGES, shell: shell as never, store: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) },
		go: (route) => (w.went.push(formatRoute(route)), (w.route = route), draw()),
		embed: async (key) => (shows.push(`+${key}`), () => void shows.push(`-${key}`)),
		info: { open: () => w.info, close: () => void (w.info = false), back: () => w.steps > 0 && Boolean(w.steps--) }, now: () => 0,
	});
	const draw = (on = true) => ade.draw(on, w.net, w.route, w.route.view === "agent" ? sessionOf(w.route.agent) ?? w.route : w.route);
	const part = (cls: string) => shell.querySelector(`.${cls}`)!;
	return Object.assign(w, { ade, kept, shell, draw, part, seen: (net: Net) => (learn(net), (w.net = net), draw()), press: (name: string) => shell.all((x) => x.classes.has("ade-go") && x.textContent === name)[0]!.click(), start: () => part("ade-start").hidden ? "" : part("ade-start").querySelector("h2")!.textContent });
}

test("ADE goes to an agent by itself: the one he was on, which it keeps on this device, else the one that waits", () => {
	const net: Net = { bases: [base("harbor", [unit("billing"), unit("queue", "waiting")])] }, w = world();
	w.seen(net);
	assert.deepEqual(w.went, ["a/queue"]);
	assert.equal(w.start(), "");
	w.route = { view: "agent", agent: "billing" };
	w.draw();
	const again = world(Object.fromEntries(w.kept));
	again.seen(net);
	assert.deepEqual(again.went, ["a/billing"]);
});

test("following an agent through a handover changes no address: the row and the route are the agent's", () => {
	const w = world();
	w.seen({ bases: [base("harbor", [unit("s1", "working")])] });
	w.seen({ bases: [base("harbor", [unit("s2", "working", { agent: "s1", step: 1, from: "s1" })])] });
	assert.deepEqual(w.went, ["a/s1"]);
	assert.equal(w.shell.all((x) => x.classes.has("ade-go") && x.getAttribute("aria-current") === "page")[0]!.textContent, "s2");
});

test("the header's name leaves out a leading main · in ADE alone, and says a tower in the page's words", async () => {
	const { mountSession } = await import("../gui/session.ts"), { subject } = await import("../gui/scene.ts");
	await import("../gui/chat.ts"); // the view fetches it when it opens
	const shown: string[] = [];
	for (const [mode, name] of [["ade", "main · billing"], ["ade", "tower · Harbor"], ["dashboard", "main · billing"]] as const) {
		const sc = { route: { view: "session", ws: "w1", key: "k" }, net: { bases: [base("w1", [unit("k", "idle", { name })])] }, cards: {}, info: { name, role: "main", state: "live" } } as never, view = new El("div");
		const data = { older: async () => ({ items: [] }), latest: async () => ({ items: [] }), entry: async () => undefined, post: async () => ({ ok: true }) };
		const session = mountSession(sc, { view: view as never, data: () => data as never, openTile() {}, embedTerminal: async () => () => {}, online: () => true, fullScreen() {}, opened() {}, ade: () => mode === "ade" });
		session.open("k");
		await settle();
		await settle();
		// The fake parser leaves the header's content out (fake-dom.ts): stand in the parts the name is written to.
		const part = (tag: string, cls: string, ...kids: El[]) => ((e) => (e.setAttribute("class", cls), e.append(...kids), e))(new El(tag));
		const title = part("span", "head-title");
		view.append(part("header", "comms-head", part("div", "head-id", part("h2", "", title), part("p", "head-line"), part("div", "comms-allies")), part("span", "chan", new El("i"), new El("b")), ...["head-main", "head-viewer", "head-quit", "head-back"].map((cls) => part("button", cls))));
		session.draw(subject(sc)!);
		shown.push(title.textContent);
	}
	assert.deepEqual(shown, ["billing", `${noun("role_tower")} · Harbor`, "main · billing"]);
});

test("an address of an agent nobody knows goes to one that is here", () => {
	const w = world();
	w.route = { view: "agent", agent: "long-gone" };
	w.seen({ bases: [base("harbor", [unit("billing")])] });
	assert.deepEqual(w.went, ["a/billing"]);
});

test("F005: the Tab key meets the list after the header and before the conversation", () => {
	const shell = new El("div"), parts = ["hud", "stage", "foot"].map((id) => Object.assign(new El("div"), { id }));
	shell.append(...parts);
	mountAde({ ...NO_PAGES, shell: shell as never, store: { getItem: () => null, setItem() {} }, go() {}, embed: async () => () => {}, info: { open: () => false, close() {} } });
	assert.deepEqual(shell.children.slice(0, 5).map((el) => el.id || el.className), ["hud", "ade-list", "ade-menu", "pz-doors", "stage"]);
});

test("with no project it asks for a folder, with no agent for one, and it says nothing before the first snapshot", () => {
	const w = world();
	w.draw();
	assert.equal(w.start(), "");
	w.seen({ bases: [] });
	assert.equal(w.start(), m.ade_no_project());
	assert.equal(w.part("ade-start").querySelector("button")!.dataset.open, "base");
	w.seen({ bases: [base("harbor", [])] });
	assert.equal(w.start(), m.ade_no_agent());
	const add = w.part("ade-start").querySelector("button")!;
	assert.deepEqual([add.dataset.open, add.dataset.ws], ["member", "harbor"]);
	assert.deepEqual(w.went, []);
	w.seen({ bases: [base("harbor", [unit("billing")])] });
	assert.deepEqual([w.start(), w.went], ["", ["a/billing"]]);
});

test("a plain terminal opens in the middle, once, and goes when he goes to an agent, when it closes, and with the mode", async () => {
	const net = (plain: Net["plain"]): Net => ({ bases: [base("harbor", [unit("billing"), unit("queue")])], ...(plain ? { plain } : {}) }), shell = [{ id: "p1", ws: "harbor", name: "dev server", dir: "/work/harbor" }], w = world();
	w.seen(net(shell));
	w.info = true;
	w.press("dev server");
	w.seen(net(shell));
	await settle();
	assert.equal(w.info, false, "the sheet tells of the agent: it shuts");
	assert.deepEqual([w.shows, w.part("ade-plain").hidden, w.part("ade-plain").querySelector("h2")!.textContent], [["+grant:p1"], false, "dev server"]);
	w.route = { view: "agent", agent: "queue" };
	w.draw();
	assert.deepEqual([w.shows, w.part("ade-plain").hidden], [["+grant:p1", "-grant:p1"], true]);
	w.press("dev server");
	await settle();
	w.seen(net(undefined));
	assert.deepEqual([w.shows.at(-1), w.part("ade-plain").hidden], ["-grant:p1", true]);
	w.seen(net(shell));
	w.press("dev server");
	await settle();
	w.draw(false);
	assert.equal(w.shows.at(-1), "-grant:p1", "no terminal is read for a mode that is not on");
	assert.equal(w.shell.querySelector(".ade-list")!.hidden, true);
});

test("Escape closes what is open, one at a time, and leaves the agent never", () => {
	const w = world();
	w.seen({ bases: [base("harbor", [unit("billing")])] });
	w.info = true;
	assert.deepEqual([w.ade.escape(), w.info, w.ade.escape()], [true, false, false]);
	assert.deepEqual(w.went, ["a/billing"]);
	[w.info, w.steps] = [true, 2];
	assert.deepEqual([w.ade.escape(), w.ade.escape(), w.info, w.ade.escape(), w.info], [true, true, true, true, false], "first out of the document it shows, a step at a time");
});

const css = (f: string) => readFileSync(new URL(`../gui/${f}`, import.meta.url), "utf8");
test("on a phone the agent's name stands beside the switch in both languages, and no notice covers the conversation or the search", () => {
	const sheet = css("ade.css"), phone = sheet.slice(sheet.indexOf("@media (max-width: 640px)"));
	assert.match(phone, /:is\(\.comms-head, \.ade-plain > header\) \{ padding-left: calc\(max\(12px, env\(safe-area-inset-left\)\) \+ 146px\); \}/, "the list's button left the top row: the name starts after the switch");
	assert.match(phone, /\.shell > \.ade-list \{ display: none; \}/, "the notices are in the list (below), which shows in the open drawer alone");
});

test("the first row is 48 px from the top of the window at every width, and a phone's starts 4 px down or under its notch; the switch stands in it", () => {
	const sheet = css("ade.css"), rules = rulesOf(sheet), of = (part: string) => rules.filter((r) => r.parts.includes(part)).map((r) => r.body).join(";");
	assert.match(of('html[data-mode="ade"]'), /--ade-h: 48px; --ade-c: 0px;/);
	assert.equal([...sheet.matchAll(/--ade-h: [^;]+;/g)].length, 2, "one height, and the phone's");
	assert.match(sheet.slice(sheet.indexOf("@media (max-width: 640px)")), /--ade-c: max\(4px, env\(safe-area-inset-top\)\); --ade-h: calc\(var\(--ade-c\) \+ 48px\);/);
	assert.match(of('html[data-mode="ade"] body:not([data-route="settings"]) .shell'), /padding: var\(--ade-c\) 8px 0/);
	assert.match(of('html[data-mode="ade"] .head-id > p'), /flex: 1 1 0/, "the grey text takes what is left: the name is cut after it");
	assert.match(of('html[data-mode="ade"] body:not([data-route="settings"]) #hud'), /min-height: 0; height: calc\(var\(--ade-h\) - var\(--ade-c\)\); padding: 0; border: 0/);
});

test("ade.css reaches no other mode: every rule is under the mode's root, and the loud colour is only for what waits for him, an error, a lost connection, or the menu's act that ends something (frame 18)", () => {
	const rules = rulesOf(css("ade.css"));
	assert.ok(rules.length > 20);
	for (const r of rules) for (const p of r.parts) assert.match(p, /^(:where\()?html\[data-mode="ade"\]/, p);
	for (const r of rules.filter((x) => /--amber|--err/.test(x.body))) for (const p of r.parts) assert.match(p, /need|error|below|connect|ade-danger/, p);
});

test("the switch stands in the map's box in ADE, and the page under it is hidden from the first frame", () => {
	const rules = rulesOf(css("style.css")), of = (part: string) => rules.filter((r) => r.parts.includes(part));
	for (const line of css("style.css").split("\n")) if (/^\s*body:is\(\[data-route="map"\], \[data-route="settings"\]\)(:not\(\[data-recorded\]\) \.shell| \.hud) \{/.test(line)) assert.fail(`ADE's box is not in: ${line.slice(0, 120)}`);
	const boxes = rules.filter((r) => r.parts.some((p) => /^body:is\(\[data-route="map"\], \[data-route="settings"\]\)(:not\(\[data-recorded\]\) \.shell| \.hud)$/.test(p)));
	assert.equal(boxes.length, 4);
	for (const r of boxes) assert.ok(r.parts.some((p) => p.startsWith('[data-mode="ade"] body')), r.selector);
	assert.ok(of('[data-mode="ade"] body:not([data-route="settings"]) #hud > :not(#mode-switch, .alert-row, .hud-pop)').some((r) => /display: none/.test(r.body)));
});

test("in ADE the button of the lines' roster stands in the list's foot and the header's notices under its 更多, before the settings; in the other modes and on the settings page they are back in their place, whatever the header moved meanwhile", async () => {
	const markup = css("index.html"), shell = new DOMParser().parseFromString(markup.slice(markup.indexOf('<div class="shell"'), markup.indexOf('<section class="zoom')), "text/html").body.firstElementChild as unknown as El;
	page.body.replaceChildren(shell);
	const el = (id: string) => page.getElementById(id)! as unknown as HTMLElement, order = () => el("hud").children, was = [...order()].map((x) => x.id);
	const acts = () => [...shell.querySelector(".bar-acts")!.children].map((x) => x.id);
	page.getElementById("bar-pop")!.matches = () => false;
	const { mapFrame } = await import("../gui/mapframe.ts"), frame = mapFrame(el);
	frame("session", false);
	const home = [...order()].map((x) => x.id), bar = acts();
	assert.ok(bar.includes("roster-open"));
	const ade = mountAde({ ...NO_PAGES, shell: shell as never, store: { getItem: () => null, setItem() {} }, go() {}, embed: async () => () => {}, info: { open: () => false, close() {} } });
	const net: Net = { bases: [base("harbor", [unit("billing")])] }, to = { view: "agent", agent: "billing" } as Route, at = { view: "session", ws: "harbor", key: "billing" } as Route;
	learn(net);
	ade.draw(true, net, to, at);
	const list = shell.querySelector(".ade-list")!;
	const foot = list.querySelector(".ade-foot")!, named = (x: El) => x.id || x.className;
	assert.equal(list.children.at(-1), foot);
	assert.deepEqual(foot.children.map(named), ["pz-door", "roster-open", "ade-more", "ade-more"]);
	assert.deepEqual(foot.children.at(-1)!.children.map(named), ["ade-set ade-tools", "alert-row", "ade-set"]);
	assert.ok(!acts().includes("roster-open"), "the one button, never a copy: its count and what it opens come along");
	const more = foot.querySelector(".ade-more")!, alert = list.querySelector("#link-alerts")!, pair = list.querySelector("#lan-wait")!;
	/** What 更多 says with these two as they are. */
	const asks = (state?: string, pairs = false) => {
		alert.hidden = state === undefined;
		if (state) alert.dataset.state = state;
		pair.hidden = !pairs;
		ade.draw(true, net, to, at);
		return [more.hasAttribute("data-need"), more.getAttribute("aria-label")];
	};
	assert.deepEqual(asks(), [false, null]);
	assert.deepEqual(asks("done"), [false, null], "news that asks nothing of him");
	for (const on of [asks("waiting"), asks("error"), asks(undefined, true)]) assert.deepEqual(on, [true, `${m.menu_more()} · ${m.ade_needs()}`]);
	asks();
	frame("settings", false);
	frame("session", false);
	ade.draw(false, net, to, at);
	assert.deepEqual([...order()].map((x) => x.id), home);
	assert.deepEqual([...home].sort(), [...was].sort());
	assert.deepEqual(acts(), bar);
});

test("the list's foot is one line that stays inside the list, and the notices under 更多 are plain words", () => {
	const sheet = css("ade.css"), rules = rulesOf(sheet), of = (part: string) => rules.filter((r) => r.parts.includes(`html[data-mode="ade"] ${part}`)).map((r) => r.body).join(";");
	assert.match(of(".ade-foot"), /display: flex; min-width: 0;/);
	assert.doesNotMatch(of(".ade-foot"), /wrap/);
	for (const rule of [/flex: 0 1 auto/, /min-width: 0/, /overflow: hidden/, /text-overflow: ellipsis/, /white-space: nowrap/]) assert.match(of(".ade-foot > button"), rule);
	assert.match(of(".ade-foot > .ade-more"), /flex: none/, "a longer word gives way before 更多 does");
	assert.ok(rules.some((r) => r.parts.includes('html[data-mode="ade"] .ade-foot > button') && /padding-inline: 4px/.test(r.body)), "in the narrower list the words stand closer, so no number is cut");
	assert.match(of(".ade-foot > .ade-pop:not(:popover-open)"), /display: none/, "menu.ts shows a shut menu's items in place above 640 px");
	assert.match(of(":is(.ade-list, .ade-sheet) .alert-row #link-alerts :is(.link-wide, .link-compact)"), /display: none/);
	assert.match(of(":is(.ade-list, .ade-sheet) .alert-row .link-ade"), /display: inline/);
	assert.match(of(":is(.ade-list, .ade-sheet) .alert-row .tog::before"), /content: none/);
	assert.ok(rulesOf(css("style.css")).some((r) => r.parts.includes(".link-ade") && /display: none/.test(r.body)), "elsewhere the header keeps its own words");
});

test("a notice's popover opens in ADE too: the header hides its other parts, not that one, and it hangs over a button at the page's foot", async () => {
	assert.match(css("style.css"), /\[data-mode="ade"\] body:not\(\[data-route="settings"\]\) :is\(#mode-switch, \.alert-row, #hud > \.hud-pop\) \{ pointer-events: auto; \}/);
	const { hang } = await import("../gui/render.ts"), g = globalThis as Record<string, unknown>, was = [g.innerHeight, g.innerWidth];
	Object.assign(g, { innerHeight: 900, innerWidth: 1440 });
	try {
		const hung = (top: number) => { const pop = Object.assign(new El("div"), { offsetHeight: 300, offsetWidth: 340 }), button = Object.assign(new El("button"), { getBoundingClientRect: () => ({ top, bottom: top + 28, right: 200 }) }); hang(pop as never, button as never); return pop.style.top; };
		assert.deepEqual([hung(20), hung(830)], ["56px", "522px"]);
	} finally {
		Object.assign(g, { innerHeight: was[0], innerWidth: was[1] });
	}
});

test("a low window: the conversation keeps six lines, and the page under the header scrolls to every control", () => {
	const of = (part: string) => rulesOf(css("ade.css")).filter((r) => r.parts.includes(`html[data-mode="ade"] ${part}`)).map((r) => r.body).join(";");
	assert.match(of(".comms-in"), /overflow: hidden auto/);
	assert.match(of(".comms-in > .chat-root"), /flex: 1 0 0; min-height: 160px/);
	assert.match(of(".comms-in > .comms-head"), /position: sticky; z-index: 2; top: 0; background: var\(--bg\)/);
	assert.match(of(".comms-in > *"), /flex: none/);
});

test("P3-4: at its end the conversation hands the wheel on to the page under it, which keeps it from the browser; the commands under the box go on to a second line, so none is cut", () => {
	const talk = css("adetalk.css"), rules = rulesOf(css("ade.css"));
	assert.match(talk, /^\t\.chat-scroll \{[^}]*overscroll-behavior: auto;/m, "style.css contains it, for the other modes");
	assert.match(rules.find((r) => r.parts.includes('html[data-mode="ade"]:has(> body:not([data-route="settings"]))'))?.body ?? "", /overscroll-behavior: none/);
	assert.match(talk, /^\t\.cmd-buttons \{[^}]*flex-wrap: wrap;[^}]*overflow: visible;/m);
});

test("P3-3: the search field has one ring: it lies on the field's own border", () => {
	const ring = rulesOf(css("ade.css")).find((r) => r.parts.includes('html[data-mode="ade"] .ade-list .ade-search:focus-visible'))?.body ?? "", field = rulesOf(css("ade.css")).find((r) => r.parts.includes('html[data-mode="ade"] .ade-search'))!.body;
	assert.match(field, /border: 1px solid/);
	assert.match(ring, /outline-offset: -1px/, "2 px wide, from 1 px inside the edge to 1 px outside it");
});

test("in the details each agent under this one is a row as wide as the sheet, so its name is cut in the row and never runs out of it", () => {
	const row = rulesOf(css("ade.css")).find((r) => r.parts.includes('html[data-mode="ade"] .dossier .token'))!;
	assert.match(row.body, /grid-template-columns: 28px minmax\(0, 1fr\)/);
	assert.match(row.body, /width: calc\(100% \+ 16px\); margin-inline: -8px;[^}]*padding: 4px 8px/, "its words start where the other rows' do, its ground 8 px before");
	assert.match(rulesOf(css("ade.css")).find((r) => r.parts.includes('html[data-mode="ade"] .dossier .formation'))!.body, /grid-template-columns: minmax\(0, 1fr\)/, "one column of the sheet's width: style.css centres the row's content, which made it as narrow as its words");
});

test("a plain terminal in the middle is one step of the history: Back shows the agent's conversation again", async (t) => {
	const h = fakeHistory(popped), root = new El("html"), was = (document as any).documentElement;
	root.dataset.mode = "ade";
	Object.assign(document, { documentElement: root });
	t.after(() => void Object.assign(document, { documentElement: was }));
	const net: Net = { bases: [base("harbor", [unit("billing")])], plain: [{ id: "p1", ws: "harbor", name: "dev server", dir: "/work" }] }, w = world();
	w.seen(net);
	w.press("dev server");
	await rest();
	assert.deepEqual([w.part("ade-plain").hidden, h.sheets()], [false, 1]);
	h.history.back();
	await rest();
	assert.deepEqual([w.part("ade-plain").hidden, w.shows.at(-1), h.sheets(), w.went], [true, "-grant:p1", 0, ["a/billing"]]);
});

// The phone (docs/specs/2026-12-24-ade.md §4, frames 05, 13 and 15 to 18): what he presses most stands at the bottom.
/** The page on a phone, with the session view's comms standing as session.ts draws them: the header's two buttons, the composer with its command row. */
function phone(t: import("node:test").TestContext) {
	const was = globalThis.matchMedia, drawn: string[] = [];
	Object.assign(globalThis, { matchMedia: () => ({ matches: true }) });
	const toggle = () => { drawn.push("list"); const open = page.body.querySelector(".drawer"); open && open.classList.toggle("on"); };
	Object.assign(page, { dispatchEvent: toggle }); // the fake page sends no events of its own
	const w = world(), drawer = new El("aside");
	t.after(() => void (Object.assign(globalThis, { matchMedia: was }), Reflect.deleteProperty(page, "dispatchEvent")));
	drawer.setAttribute("class", "drawer");
	page.body.append(drawer);
	const el = (tag: string, cls: string, text = "") => { const x = new El(tag); if (cls) x.setAttribute("class", cls); if (text) x.textContent = text; return x; };
	const comms = el("div", "comms-in"), head = el("header", "comms-head"), modes = el("div", "modes"), term = el("button", ""), info = el("button", "head-info"), composer = el("div", "composer-root"), form = el("form", "composer"), buttons = el("div", "cmd-buttons"), slash = el("button", "cmd-slash", "/");
	term.setAttribute("data-mode", "term");
	const command = (name: string, words: string) => { const b = el("button", "cmd"); b.setAttribute("title", `/${name}`); b.append(el("span", "", words)); b.onclick = () => void drawn.push(`/${name}`); return b; };
	buttons.append(command("compact", "壓縮對話"), command("model", "換模型"));
	term.onclick = () => void drawn.push("term");
	info.onclick = () => void drawn.push("info");
	slash.onclick = () => void drawn.push("slash");
	modes.append(term), head.append(modes, info), form.append(slash, buttons), composer.append(form), comms.append(head, composer);
	w.shell.append(comms);
	const bar = () => w.part("ade-bar"), tab = (act: string) => bar().children.find((x) => x.getAttribute("data-act") === act)!;
	return Object.assign(w, { drawn, bar, tab, sheet: () => w.part("ade-sheet"), comms, composer });
}
const asking = (key: string, since: number, question: string) => unit(key, "waiting", { since, pending: { callId: key, tool: "ask_user_question", ask: { question, options: [], multiple: false, freeform: true } } });

test("on a phone a bar stands at the bottom: 清單 with the number that need him, 終端機, 掛起, 更多 with 資訊 its first line; each presses what the header and the drawer have", (t) => {
	const w = phone(t);
	w.seen({ bases: [base("harbor", [unit("billing"), asking("queue", -60_000, "Delete the 17?"), unit("halted", "error")])] });
	assert.deepEqual(w.bar().children.map((x) => x.getAttribute("data-act")), ["list", "term", "paused", "more"]);
	const count = w.tab("list").querySelector(".ade-need-count")!;
	assert.deepEqual([count.textContent, count.hidden, w.tab("list").getAttribute("aria-label")], ["2", false, m.ade_bar_list_need({ n: "2" })]);
	assert.deepEqual(w.bar().children.map((x) => x.textContent.replace(/\d/g, "")), [m.ade_bar_list(), `${m.terminal()}${m.ade_to_chat()}`, m.pu_door(), m.menu_more()]);
	w.drawn.length = 0;
	w.tab("term").click();
	w.tab("more").click();
	const first = w.sheet().querySelectorAll("button").filter((b) => !b.classList.contains("x") && !b.classList.contains("psheet-grab"))[0]!;
	assert.equal(first.textContent, m.ade_info());
	first.click();
	assert.equal(w.sheet().hidden, true);
	w.tab("list").click();
	assert.deepEqual(w.drawn, ["term", "info", "list"]);
});

test("看下一位 stands over the message box while another needs him: the first of the group without the open one, one tap to it; gone when nobody else does", (t) => {
	const w = phone(t);
	const net: Net = { bases: [base("harbor", [unit("billing"), asking("late", -60_000, "Now?"), asking("early", -900_000, "Delete the 17?")])] };
	w.route = { view: "agent", agent: "billing" };
	w.seen(net);
	const next = () => w.comms.querySelector(".ade-next");
	assert.deepEqual([next()!.querySelector("b")!.textContent, next()!.getAttribute("href"), next()!.nextElementSibling === w.composer], ["early", formatRoute({ view: "agent", agent: "early" }), true]);
	w.route = { view: "agent", agent: "early" };
	w.draw();
	assert.equal(next()!.querySelector("b")!.textContent, "late", "without the one he is on");
	w.seen({ bases: [base("harbor", [unit("billing"), unit("late"), asking("early", -900_000, "Delete the 17?")])] });
	assert.equal(next(), null);
});

test("更多 comes up with the agent's commands, then 新增 agent, 工具箱, the notices and 設定, which left the list's foot; a press does it and shuts the sheet", (t) => {
	const w = phone(t);
	w.seen({ bases: [base("harbor", [unit("billing")])] });
	const sheet = w.sheet();
	assert.equal(sheet.hidden, true);
	w.drawn.length = 0;
	w.tab("more").click();
	assert.equal(sheet.hidden, false);
	const items = () => sheet.querySelector(".ade-cmds")!.children;
	assert.deepEqual(items().map((x) => x.querySelector("span")!.textContent), ["壓縮對話", "換模型", m.ade_other_cmds()]);
	assert.equal(items()[0]!.querySelector("small")!.textContent, m.ade_compact_does());
	assert.deepEqual(sheet.querySelectorAll("h3").map((x) => x.textContent), [m.ade_this_agent(), m.ade_all()]);
	const acts = sheet.querySelector(".ade-acts")!.children;
	assert.equal(acts[0]!.textContent, m.ade_new());
	const foot = page.body.querySelector(".ade-list")!;
	assert.ok(sheet.querySelector(".ade-tools") && !foot.querySelector(".ade-tools") && !foot.querySelector(".ade-set") && !foot.querySelector(".alert-row"), "the list's foot moved here");
	items()[0]!.click();
	assert.deepEqual([w.drawn, sheet.hidden], [["/compact"], true]);
	w.tab("more").click();
	assert.equal(w.ade.escape(), true);
	assert.equal(sheet.hidden, true, "Escape shuts it");
});

test("Back shuts 更多 and stays with the agent", async (t) => {
	const h = fakeHistory(popped), root = (page as { documentElement?: unknown }).documentElement, mine = new El("html");
	mine.dataset.mode = "ade";
	Object.assign(page, { documentElement: mine });
	t.after(() => void Object.assign(page, { documentElement: root }));
	const w = phone(t);
	w.seen({ bases: [base("harbor", [unit("billing")])] });
	w.tab("more").click();
	await rest();
	assert.equal(h.sheets(), 1);
	const went = [...w.went];
	h.history.back();
	await rest();
	assert.deepEqual([w.sheet().hidden, h.sheets(), w.went], [true, 0, went]);
});

test("on a phone the list comes up from the bottom as a sheet over the bar, the search last; the bar goes while the keyboard is open", () => {
	const sheet = css("ade.css"), phoned = sheet.slice(sheet.indexOf("@media (max-width: 640px)"));
	assert.match(phoned, /--ade-bar: calc\(56px \+ env\(safe-area-inset-bottom\)\)/);
	assert.match(phoned, /html\[data-mode="ade"\]\[data-kbd\][^{]*\{[^}]*--ade-bar: 0px/);
	assert.match(phoned, /\.drawer \{[^}]*translateY\(calc\(\(1 - var\(--dk, 0\)\) \* 100%\)\)/);
	assert.match(phoned, /\.ade-find \{[^}]*grid-area: 4 \/ 1/);
	assert.match(phoned, /\.comms-in \{[^}]*height: calc\(var\(--vvh, 100dvh\) - var\(--ade-bar\)\)/);
	assert.match(phoned, /\.ade-plain \{[^}]*top: var\(--vvt, 0px\)[^}]*height: calc\(var\(--vvh, 100dvh\) - var\(--ade-bar\)\)/, "a plain terminal's keys stay over the keyboard too");
	assert.match(sheet.slice(0, sheet.indexOf("@media (max-width: 640px)")), /:is\(\.ade-bar, \.ade-sheet, \.ade-next, \.ade-rows-fold\) \{ display: none; \}/);
});

test("on a phone the todos and the monitors are one row that says what each holds and opens to them; what he has queued stays in view", async (t) => {
	const { drawRowsFold, mountRowsFold } = await import("../gui/bars.ts");
	const view = new El("div"), row = new El("button");
	row.setAttribute("class", "ade-rows-fold");
	row.setAttribute("aria-expanded", "false");
	row.hidden = true;
	view.append(row);
	mountRowsFold(view as never);
	const todos = [{ id: 1, subject: "a", status: "completed" }, { id: 2, subject: "b", status: "pending" }] as never;
	drawRowsFold(view as never, true, todos, 1);
	assert.deepEqual([row.hidden, row.children.map((x) => x.textContent)], [false, [m.todos_count({ done: 1, total: 2 }), m.ade_rows_background({ n: "1" })]]);
	row.click();
	assert.equal(row.getAttribute("aria-expanded"), "true");
	drawRowsFold(view as never, true, [], 0);
	assert.equal(row.hidden, true);
	drawRowsFold(view as never, false, todos, 1);
	assert.equal(row.hidden, true, "no other mode has the row");
	t.diagnostic("the rows under it are hidden by ade.css");
	assert.match(css("ade.css"), /\.ade-rows-fold\[aria-expanded="false"\]:not\(\[hidden\]\) ~ :is\(\.todos, \.monitors\) \{ display: none; \}/, "and a row with nothing to say hides nothing");
});

test("on a phone in ADE, Back shuts a modal dialog over the page and stays on it; a wider window or another mode takes no step", async (t) => {
	const { backShuts } = await import("../gui/backstack.ts");
	const h = fakeHistory(popped), root = (page as { documentElement?: unknown }).documentElement, mine = new El("html"), was = globalThis.matchMedia;
	mine.dataset.mode = "ade";
	Object.assign(page, { documentElement: mine });
	t.after(() => void (Object.assign(page, { documentElement: root }), Object.assign(globalThis, { matchMedia: was })));
	const open = () => {
		const d = new El("dialog"), closed: string[] = [];
		(d as unknown as { close(): void }).close = () => (closed.push("closed"), d.bubble("close"));
		backShuts(d as never);
		return { d, closed };
	};
	Object.assign(globalThis, { matchMedia: () => ({ matches: true }) });
	const phoned = open();
	await rest();
	assert.equal(h.sheets(), 1);
	h.history.back();
	await rest();
	assert.deepEqual([phoned.closed, h.sheets()], [["closed"], 0]);
	Object.assign(globalThis, { matchMedia: () => ({ matches: false }) });
	const wide = open();
	await rest();
	assert.equal(h.sheets(), 0);
	wide.d.bubble("close");
});

test("turned on its side the phone is a wide screen: 更多 shuts and the list's foot is back at once", (t) => {
	const was = globalThis.matchMedia;
	let narrowed = true, changed: (() => void) | undefined;
	Object.assign(globalThis, { matchMedia: () => ({ get matches() { return narrowed; }, addEventListener: (_: string, f: () => void) => (changed = f) }) });
	t.after(() => void Object.assign(globalThis, { matchMedia: was }));
	const w = world();
	w.seen({ bases: [base("harbor", [unit("billing")])] });
	const list = page.body.querySelector(".ade-list")!;
	assert.equal(list.querySelector(".ade-tools"), null, "on a phone the foot is in 更多");
	narrowed = false;
	changed!();
	assert.ok(list.querySelector(".ade-tools") && list.querySelector(".ade-set"));
});

test("on a phone 鍵盤 and 符合寬度 in the pad have their word in the middle, as the other keys", () => {
	const sheet = css("ade.css"), phone = sheet.slice(sheet.indexOf("@media (max-width: 640px)"));
	const body = /:is\(\.pad-key, \.pad-kb > button, \.pad-fit > button\) \{([^}]*)\}/.exec(phone)?.[1] ?? "";
	assert.match(body, /display: flex; align-items: center; justify-content: center;/);
});

test("on a wide screen the pad's keys go and what it says of a key stays: refused, or to be confirmed", () => {
	const sheet = css("ade.css"), wide = sheet.slice(sheet.indexOf("@media (min-width: 641px)"), sheet.indexOf("@media (max-width: 640px)"));
	assert.match(wide, /:is\(\.term-root, \.ade-shell\) :is\(\.pad > :not\(\.pad-note\), \.pad:has\(> \.pad-note:empty\)\) \{ display: none; \}/);
	assert.doesNotMatch(wide, /\.pad \{ display: none/);
});

/** A window that can cross 640 px: every listener hears it, and how many there are can be asked. */
function turning(t: import("node:test").TestContext, narrowed: boolean) {
	const was = globalThis.matchMedia, root = (page as { documentElement?: unknown }).documentElement, mine = new El("html"), on = new Set<() => void>();
	mine.dataset.mode = "ade";
	const query = { get matches() { return narrowed; }, addEventListener: (_: string, f: () => void) => void on.add(f), removeEventListener: (_: string, f: () => void) => void on.delete(f) };
	Object.assign(globalThis, { matchMedia: () => query });
	Object.assign(page, { documentElement: mine });
	t.after(() => void (Object.assign(globalThis, { matchMedia: was }), Object.assign(page, { documentElement: root })));
	return { listeners: () => on.size, to(next: boolean) { narrowed = next; for (const f of [...on]) f(); } };
}

test("ADE-F006: a dialog opened on the phone's side has its step once the phone is upright, so Back shuts it; the step goes when it is turned back, and no listener is left", async (t) => {
	const { backShuts } = await import("../gui/backstack.ts"), h = fakeHistory(popped), w = turning(t, false), closed: string[] = [];
	const open = (name: string) => { const d = new El("dialog"); (d as unknown as { close(): void }).close = () => (closed.push(name), d.bubble("close")); backShuts(d as never); return d; };
	const under = open("roster"), over = open("quit");
	await rest();
	assert.equal(h.sheets(), 0);
	w.to(true);
	await rest();
	assert.equal(h.sheets(), 2);
	h.history.back();
	await rest();
	assert.deepEqual([closed, h.sheets()], [["quit"], 1], "the one on top");
	w.to(false);
	await rest();
	assert.equal(h.sheets(), 0, "a wide window's box takes no step");
	w.to(true);
	await rest();
	assert.equal(h.sheets(), 1);
	under.bubble("close"), over.bubble("close");
	await rest();
	assert.deepEqual([h.sheets(), w.listeners()], [0, 0]);
	w.to(false), w.to(true);
	await rest();
	assert.equal(h.sheets(), 0, "one that is shut comes back with no turn");
});

test("ADE-F007: crossing 640 px moves the list at once, shuts the drawer with its step, and leaves the other modes' drawer be", async (t) => {
	const { sheet } = await import("../gui/backstack.ts"), h = fakeHistory(popped), turn = turning(t, true), drawer = new El("aside") as El & { inert: boolean };
	const step = sheet(() => settled(false)), settled = (on: boolean) => { drawer.inert = !on; drawer.classList.toggle("on", on); step(on); };
	drawer.setAttribute("class", "drawer");
	drawer.inert = true;
	Object.assign(page, { dispatchEvent: () => settled(Boolean(drawer.inert)) }); // drawer.ts turns it over
	t.after(() => void Reflect.deleteProperty(page, "dispatchEvent"));
	const w = world();
	page.body.append(drawer);
	w.seen({ bases: [base("harbor", [unit("billing"), unit("queue", "waiting")])] });
	const list = page.body.querySelector(".ade-list")!;
	assert.equal(list.parent, drawer);
	w.part("ade-menu").click();
	await rest();
	assert.deepEqual([drawer.inert, h.sheets()], [false, 1]);
	turn.to(false);
	await rest();
	assert.deepEqual([list.parent === w.shell, drawer.inert, h.sheets()], [true, true, 0]);
	turn.to(true);
	await rest();
	assert.deepEqual([list.parent === drawer, drawer.inert], [true, true], "upright again: in the sheet, which stays shut");
	w.draw(false);
	settled(true);
	turn.to(false);
	assert.equal(drawer.inert, false, "not ADE's to shut");
	settled(false);
	await rest();
});

test("ADE-F009: the phone's bar is hidden until there is a net to name its buttons with", (t) => {
	const w = phone(t);
	assert.equal(w.bar().hidden, true);
	w.draw();
	assert.equal(w.bar().hidden, true);
	w.seen({ bases: [base("harbor", [unit("billing")])] });
	assert.deepEqual([w.bar().hidden, w.bar().children.every((x) => x.textContent)], [false, true]);
});

test("the tower's button is a target of its own: 28 px high at least, 44 by 44 on a phone, in a column of its own at the heading row's right, past the fold arrow", () => {
	const rules = scopedRulesOf(css("ade.css")), of = (part: string, phone: boolean) => rules.filter((r) => r.parts.includes(part) && r.conditions.some((c) => c.includes("max-width: 640px")) === phone).map((r) => r.body).join(";");
	const button = 'html[data-mode="ade"] .ade-row > .ade-tower';
	assert.match(of(button, false), /grid-area: 1 \/ 4;.*height: 28px;/);
	assert.match(of(button, true), /min-width: 44px; height: 44px;/);
	assert.match(of('html[data-mode="ade"] .ade-row[data-kind="project"]', false), /grid-template-columns: minmax\(0, 1fr\) auto auto auto;/);
	assert.match(of('html[data-mode="ade"] .ade-row[data-kind="project"] > .ade-turn', false), /grid-area: 1 \/ 3;/);
});
