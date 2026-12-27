import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { rulesOf } from "./css-rules.ts";
import { popped } from "../gui/backstack.ts";
import { fakeHistory, rest } from "./fake-history.ts";
import type { Mark } from "../src/netdata.ts";
import type { Base, Net, Unit } from "../src/contracts/snapshot.ts";
import { mountAde } from "../gui/ade.ts";
import { learn, sessionOf } from "../gui/agent.ts";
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
		shell: shell as never, store: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) },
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

test("an address of an agent nobody knows goes to one that is here", () => {
	const w = world();
	w.route = { view: "agent", agent: "long-gone" };
	w.seen({ bases: [base("harbor", [unit("billing")])] });
	assert.deepEqual(w.went, ["a/billing"]);
});

test("F005: the Tab key meets the list after the header and before the conversation", () => {
	const shell = new El("div"), parts = ["hud", "stage", "foot"].map((id) => Object.assign(new El("div"), { id }));
	shell.append(...parts);
	mountAde({ shell: shell as never, store: { getItem: () => null, setItem() {} }, go() {}, embed: async () => () => {}, info: { open: () => false, close() {} } });
	assert.deepEqual(shell.children.slice(0, 5).map((el) => el.id || el.className), ["hud", "ade-list", "ade-menu", "stage", "foot"]);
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
	assert.match(phone, /:is\(\.comms-head, \.ade-plain > header\) \{ padding-left: 200px; \}/);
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

test("ade.css reaches no other mode: every rule is under the mode's root, and the loud colour is only for what waits for him, an error, or a lost connection (frame 18)", () => {
	const rules = rulesOf(css("ade.css"));
	assert.ok(rules.length > 20);
	for (const r of rules) for (const p of r.parts) assert.match(p, /^(:where\()?html\[data-mode="ade"\]/, p);
	for (const r of rules.filter((x) => /--amber|--err/.test(x.body))) for (const p of r.parts) assert.match(p, /need|error|below|connect/, p);
});

test("the switch stands in the map's box in ADE, and the page under it is hidden from the first frame", () => {
	const rules = rulesOf(css("style.css")), of = (part: string) => rules.filter((r) => r.parts.includes(part));
	for (const line of css("style.css").split("\n")) if (/^\s*body:is\(\[data-route="map"\], \[data-route="settings"\]\)(:not\(\[data-recorded\]\) \.shell| \.hud) \{/.test(line)) assert.fail(`ADE's box is not in: ${line.slice(0, 120)}`);
	const boxes = rules.filter((r) => r.parts.some((p) => /^body:is\(\[data-route="map"\], \[data-route="settings"\]\)(:not\(\[data-recorded\]\) \.shell| \.hud)$/.test(p)));
	assert.equal(boxes.length, 4);
	for (const r of boxes) assert.ok(r.parts.some((p) => p.startsWith('[data-mode="ade"] body')), r.selector);
	assert.ok(of('[data-mode="ade"] body:not([data-route="settings"]) #hud > :not(#mode-switch, .alert-row, .hud-pop)').some((r) => /display: none/.test(r.body)));
});

test("in ADE the header's notices and the button of the lines' roster stand in the list's foot, after the settings, where the Tab key meets them last; in the other modes and on the settings page they are back in their place, whatever the header moved meanwhile", async () => {
	const markup = css("index.html"), shell = new DOMParser().parseFromString(markup.slice(markup.indexOf('<div class="shell"'), markup.indexOf('<section class="zoom')), "text/html").body.firstElementChild as unknown as El;
	page.body.replaceChildren(shell);
	const el = (id: string) => page.getElementById(id)! as unknown as HTMLElement, order = () => el("hud").children, was = [...order()].map((x) => x.id);
	const acts = () => [...shell.querySelector(".bar-acts")!.children].map((x) => x.id);
	page.getElementById("bar-pop")!.matches = () => false;
	const { mapFrame } = await import("../gui/mapframe.ts"), frame = mapFrame(el);
	frame("session", false);
	const home = [...order()].map((x) => x.id), bar = acts();
	assert.ok(bar.includes("roster-open"));
	const ade = mountAde({ shell: shell as never, store: { getItem: () => null, setItem() {} }, go() {}, embed: async () => () => {}, info: { open: () => false, close() {} } });
	const net: Net = { bases: [base("harbor", [unit("billing")])] }, to = { view: "agent", agent: "billing" } as Route, at = { view: "session", ws: "harbor", key: "billing" } as Route;
	learn(net);
	ade.draw(true, net, to, at);
	const list = shell.querySelector(".ade-list")!;
	assert.deepEqual(list.children.slice(-4).map((x) => x.id || x.className), ["ade-set ade-tools", "ade-set", "alert-row", "roster-open"]);
	assert.ok(!acts().includes("roster-open"), "the one button, never a copy: its count and what it opens come along");
	assert.ok(list.querySelector("#link-alerts"));
	frame("settings", false);
	frame("session", false);
	ade.draw(false, net, to, at);
	assert.deepEqual([...order()].map((x) => x.id), home);
	assert.deepEqual([...home].sort(), [...was].sort());
	assert.deepEqual(acts(), bar);
});

test("the list's foot is one line: 工具箱, 設定, the notices in plain words; no chip on a line of its own", () => {
	const sheet = css("ade.css"), rules = rulesOf(sheet), of = (part: string) => rules.filter((r) => r.parts.includes(`html[data-mode="ade"] ${part}`)).map((r) => r.body).join(";");
	assert.match(of(".ade-tools"), /grid-area: 5 \/ 1/);
	assert.match(of(".ade-set:not(.ade-tools)"), /grid-area: 5 \/ 2/);
	assert.match(of(".ade-list > .alert-row"), /grid-area: 5 \/ 3/);
	assert.match(of(".ade-list > .roster-btn"), /grid-area: 5 \/ 4/);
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
