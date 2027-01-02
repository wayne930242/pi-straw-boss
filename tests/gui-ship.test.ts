import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { NO_PAGES } from "./ade-pages.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { fakeHistory, rest } from "./fake-history.ts";
import { declarations, rulesOf, scopedRulesOf } from "./css-rules.ts";
import { ENTRY_WORDS, orderWords, SHIP_WORDS, type ShipNet, type ShipView, unnamed, WHY_WORDS } from "../src/contracts/ship.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { mountAde } from "../gui/ade.ts";
import { popped } from "../gui/backstack.ts";
import { demoShip, newerPlan, type Reply, shipBases, shipServer, SHIP_STATES, type ShipState } from "../gui/demo-ship.ts";
import { m } from "../gui/paraglide/messages.js";
import { overwriteGetLocale } from "../gui/paraglide/runtime.js";
import { shutSheets } from "../gui/psheet.ts";
import { baseEl, mountPage } from "../gui/render.ts";
import { formatRoute, type Route } from "../gui/router.ts";
import { forget, mountShip, shipDialog } from "../gui/ship.ts";
import { changed } from "../gui/shippiece.ts";
import { prose, when } from "../gui/shipread.ts";
import * as lines from "../gui/shiplines.ts";
import * as way from "../gui/shipway.ts";
import { shipModel, useShip, wantShip } from "../gui/shipway.ts";

// 上線清單 (docs/specs/2027-01-01-ship-registry.md, "What he sees"): the page (gui/ship.ts, shipread.ts, shippiece.ts), its row and words in ADE's list, and the Dashboard's chips (gui/shiplines.ts), over the demo's server (gui/demo-ship.ts).
sessionGlobals();
const kept = new Map<string, string>(), START = new Date(2027, 0, 14, 14, 20).getTime(), at = { now: START };
Object.assign(globalThis, {
	sessionStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
	getSelection: () => null,
});
const root = new El("html");
Object.assign(page, { documentElement: root, createComment: () => new El("#comment") });
const tick = async () => { for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r)); };
type Width = "wide" | "compact" | "phone";
type Call = { path: string; body?: Record<string, unknown> };
const { word } = lines;
const hiddenIn = (el: El) => { for (let x: El | undefined = el; x; x = x.parent) if (x.hidden || x.hasAttribute("hidden")) return true; return false; };

test.beforeEach(() => { at.now = START; forget(); useShip(lines); });

/** ADE with the page's own loader. `reply` stands before the demo's server: what it answers goes out in its place, `null` never comes. */
async function world(t: TestContext, { state = "page", width = "wide", open = true }: { state?: ShipState; width?: Width; open?: boolean } = {}) {
	t.mock.timers.reset(); // a test may open several, one after another
	t.mock.timers.enable({ apis: ["setTimeout"] });
	kept.clear();
	root.dataset.mode = "ade";
	delete page.body.dataset.stale;
	const turned = new Set<() => void>(), w = { width }, listeners = { addEventListener: (_: string, f: () => void) => turned.add(f), removeEventListener: (_: string, f: () => void) => turned.delete(f) };
	Object.assign(globalThis, { matchMedia: (q: string) => ({ get matches() { return w.width === "phone" ? /max-width/.test(q) : w.width === "compact" && /839px/.test(q); }, ...listeners }) });
	const shell = new El("div"), stage = Object.assign(new El("div"), { id: "stage" }), calls: Call[] = [], store = new Map<string, string>();
	page.body.replaceChildren(shell);
	page.focused = undefined;
	shell.append(stage);
	const server = shipServer(state, () => at.now), net: Net = { bases: shipBases(at.now), ship: structuredClone(server.ship) };
	const it = { reply: undefined as ((c: Call) => Reply | null | undefined) | undefined, route: { view: "agent", agent: "ship/points" } as Route, again: 0 };
	const ask = async (path: string, body?: Record<string, unknown>) => {
		const call = { path, ...(body && { body: structuredClone(body) }) };
		calls.push(call);
		const own = await it.reply?.(call), got = own === undefined ? server.answer(path.split("/").map(decodeURIComponent).join("/"), body) : (own ?? undefined);
		if (!got) throw new TypeError("no answer");
		return { ok: got.status < 400, ...got };
	};
	const ade = mountAde({
		...NO_PAGES, shell: shell as never, store: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) }, go: (r) => ((it.route = r), draw()),
		embed: async () => () => {}, info: { open: () => false, close() {} }, now: () => at.now, loadShip: async () => (deps) => mountShip({ ...deps, now: () => at.now, ask, again: () => void it.again++ }),
	});
	/** As main.ts does with each snapshot, whether the page is open or not. */
	const draw = (on = true) => { wantShip(net, async () => lines, () => {}); ade.draw(on, net, it.route, { view: "session", ws: "wshop", key: "ship/points" }); };
	draw();
	await tick();
	t.after(() => draw(false));
	const all = (s: string) => page.body.querySelectorAll(s), part = (s: string) => { const el = page.body.querySelector(s); assert.ok(el, `Missing ${s}`); return el; };
	const focused = (key: string) => all("[data-focus]").filter((x) => x.getAttribute("data-focus") === key), one = (key: string) => { const el = focused(key)[0]; assert.ok(el, `nothing named ${key} among ${all("[data-focus]").map((x) => x.getAttribute("data-focus")).join(" ")}`); return el; };
	const buttons = () => all("button").filter((b) => b.closest(".sh-page") && !hiddenIn(b)).map((b) => b.textContent);
	/** Presses what has these words; `wait`: after he read what stands there. */
	const press = async (words: string, wait = 600) => {
		const b = all("button").filter((x) => x.closest(".sh-page") && !hiddenIn(x) && (x.textContent === words || x.getAttribute("aria-label") === words))[0];
		assert.ok(b, `no button «${words}» among ${buttons().join(" | ")}`);
		at.now += wait;
		b.focus();
		b.click();
		await tick();
		return b;
	};
	const list = (id = "web") => all(".ade-row").filter((r) => r.dataset.key === `ship:${id}`)[0];
	const opened = async (id = "web") => { list(id)!.querySelector(".ade-go")!.click(); await tick(); };
	/** Opens a piece by its row. */
	const go = async (piece: string) => { one(piece.startsWith("head:") ? piece : `row:${piece}`).click(); await tick(); };
	if (open) await opened(state === "no-target" ? "ui-kit" : state === "unread" ? "blog" : "web");
	return {
		it, ade, net, shell, server, calls, draw, all, part, focused, one, buttons, press, list, opened, go, w,
		texts: (s: string) => all(s).map((x) => x.textContent), text: (s: string) => part(s).textContent,
		acts: () => calls.filter((c) => c.body), web: () => server.ship.repos.find((r) => r.id === "web")!,
		/** The next snapshot, as the server now has it. */
		snap: async (ship: ShipNet | null = server.ship) => { if (ship) net.ship = structuredClone(ship); else delete net.ship; draw(); await tick(); },
		later: async (ms: number) => { at.now += ms; t.mock.timers.tick(ms); await tick(); },
		turn: (to: Width) => { w.width = to; for (const f of [...turned]) f(); },
		/** sb is gone or back, as the page is told. */
		stale: (on: boolean) => { page.body.dataset.stale = String(on); draw(); },
	};
}
const rowOf = (w: Awaited<ReturnType<typeof world>>, name: string) => { const r = w.all(".ade-rows .ade-row").filter((x) => x.querySelector(".ade-go")?.textContent === name)[0]; assert.ok(r, `no row ${name}`); return r; };
const end = (row: El) => row.querySelector(".ade-word")?.textContent ?? "";
const model = (ship: ShipNet, over: Partial<Net> = {}) => lines.shipLines({ bases: shipBases(START), ship, ...over }, START);

// ---------- ADE's list ----------
test("a repository that is on has one row under its project's mains, with at most two counts; it opens the page and is marked while that is open", async (t) => {
	const w = await world(t, { open: false }), rows = w.all(".ade-rows .ade-row"), key = (r: El) => r.dataset.key!;
	const shop = rows.map(key), first = shop.findIndex((k) => k.startsWith("p:")), own = shop.slice(first + 1, shop.findIndex((k, i) => i > first && k.startsWith("p:")));
	assert.equal(own.at(-1), "ship:web", "the last under its project");
	assert.equal(w.list()!.querySelector(".ade-go")!.textContent, word(SHIP_WORDS.list.words));
	assert.equal(end(w.list()!), `${m.sh_count({ word: word(ENTRY_WORDS.joining.words), n: 2 })}${m.sh_dot()}${m.sh_count({ word: word(ENTRY_WORDS.ready.words), n: 2 })}`);
	assert.equal(w.all(".sh-page").length, 0);
	await w.opened();
	assert.equal(w.all(".sh-page").length, 1);
	assert.equal(w.list()!.getAttribute("aria-current") ?? w.list()!.querySelector("[aria-current]")?.getAttribute("aria-current"), "page");
	assert.equal(w.text(".sh-page header h2"), m.sh_title({ name: "web" }));
});
test("no row: a list that is off, and one with nothing of the last week; its first day, a question and an old entry keep it", () => {
	const ship = demoShip("page", START), web = ship.repos[0]!, stands = (over: Partial<ShipView>) => lines.stands({ ...web, entries: [], versions: [], targets: [], onAt: START - 30 * 86_400_000, lane: { state: "idle" }, ...over }, START);
	assert.equal(stands({}), false);
	assert.equal(stands({ on: "off", entries: web.entries }), false);
	assert.equal(stands({ versions: [{ ...web.versions[0]!, at: START - 8 * 86_400_000 }] }), false);
	assert.equal(stands({ versions: web.versions }), true);
	assert.equal(stands({ entries: web.entries }), true);
	assert.equal(stands({ onAt: START - 3_600_000 }), true);
	assert.equal(stands({ on: "asked", onAt: START - 3_600_000 }), true);
	assert.equal(stands({ targets: demoShip("allow", START).repos[0]!.targets }), true);
});
test("a list that is off keeps its row and its chip while its join or its stop is open, and a stop nobody took is still his", () => {
	const net = (state: ShipState, over: Partial<ShipView> = {}): Net => { const ship = demoShip(state, START); Object.assign(ship.repos[0]!, { on: "off" }, over); return { bases: shipBases(START), ship } as Net; };
	const seen = (n: Net) => [lines.stands(n.ship!.repos[0]!, START), lines.shipLines(n, START).rows(n.bases[0]!.id).map((r) => r.id), lines.chipsOf(n, START, n.bases[0]).map((c) => c.id), lines.asksOf(n.ship!).map((w) => w.key)];
	const old = { entries: [], versions: [], onAt: START - 30 * 86_400_000 };
	assert.deepEqual(seen(net("page")), [true, ["ship:web"], ["web"], []], "what is being joined");
	assert.deepEqual(seen(net("stopped", old)), [true, ["ship:web"], ["web"], []], "a stop, with nothing of the last week");
	assert.deepEqual(seen(net("nobody")), [true, ["ship:web"], ["web"], ["stop:lane"]]);
	assert.deepEqual(seen(net("allow", { lane: { state: "idle" } })), [false, [], [], []], "both are over: no row, and no question of its targets");
});
test("a main's row says where its newest entry is, in the place of its time; 已上線 goes once he saw it, 退回 when a newer one came", () => {
	const ship = demoShip("page", START), web = ship.repos[0]!, said = (key: string) => model(ship).said(`ship/${key}`).ship;
	assert.equal(said("login"), word(ENTRY_WORDS.joining.words));
	assert.equal(said("orders"), word(ENTRY_WORDS.ready.words));
	assert.equal(said("filter"), word(ENTRY_WORDS.back.words));
	assert.equal(said("pay"), word(ENTRY_WORDS.shipping.words));
	assert.equal(said("points"), undefined);
	assert.equal(said("checkout"), word(ENTRY_WORDS.live.words));
	web.entries.find((e) => e.owner?.session === "ship/checkout")!.seen = true;
	assert.equal(said("checkout"), undefined);
	web.entries.push({ ...web.entries.find((e) => e.state === "back")!, id: "e20", place: 20, state: "gone" });
	assert.equal(said("filter"), word(ENTRY_WORDS.back.words), "a withdrawn one says nothing");
	web.entries.push({ ...web.entries.find((e) => e.state === "back")!, id: "e21", place: 21, state: "live", seen: true });
	assert.equal(said("filter"), undefined);
});
test("one state an agent: the word of the ship list stands where the time stood, and its icon stays", async (t) => {
	const w = await world(t, { open: false }), members = w.server.ship.repos[0]!.entries.find((e) => e.owner?.session === "ship/members")!, row = () => rowOf(w, members.owner!.name);
	assert.equal(end(row()), word(ENTRY_WORDS.ready.words));
	assert.equal(row().dataset.ship, ENTRY_WORDS.ready.tone);
	w.web().entries = w.web().entries.filter((e) => e !== members && e.id !== members.id);
	await w.snap();
	assert.match(end(row()), /15:30/);
	assert.equal(row().hasAttribute("data-ship"), false);
});
test("要你處理 has his open questions, each opening its piece; a stop that an agent has is not among them", async (t) => {
	const w = await world(t, { state: "plan", open: false }), top = () => w.part(".ade-needs").parent!.textContent;
	assert.ok(top().includes(m.sh_ask_plan()));
	assert.ok(top().includes(word(SHIP_WORDS.asks.words)));
	const row = w.all(".ade-row").filter((r) => r.dataset.key === "ask:web:plan:p7")[0]!;
	row.querySelector(".ade-go")!.click();
	await tick();
	assert.equal(w.text(".sh-piece h2"), m.sh_plan_title());
	const asked = (state: ShipState) => lines.asksOf(demoShip(state, START));
	assert.deepEqual([asked("page"), asked("stopped"), asked("held"), asked("mine"), asked("plan-running"), asked("plan-half")].map((x) => x.length), [0, 0, 0, 0, 0, 0]);
	assert.deepEqual(asked("nobody").map((x) => [x.of, x.piece]), [["stop", ""]]);
	assert.deepEqual(asked("allow").map((x) => x.piece), ["yes:y1", "yes:y2"]);
	assert.equal(asked("plan").length, 1, "one plan for both repositories");
	const held = demoShip("held", START);
	delete held.repos[0]!.targets[0]!.hold!.told;
	assert.deepEqual(lines.asksOf(held).map((x) => x.piece), ["target:test"]);
});
test("a project without a base here gets a heading of its own, and an unattended computer's base takes no list of this one", () => {
	const ship = demoShip("page", START), bases = shipBases(START);
	ship.repos[0]!.project = "Elsewhere";
	const own = model(ship);
	assert.deepEqual(own.loose.map(([p, l]) => [p.kind, p.name, l.id]), [["project", "Elsewhere", "ship:web"]]);
	assert.deepEqual(own.rows("wshop"), []);
	bases[1]!.box = { device: "d" } as never;
	assert.deepEqual(lines.shipLines({ bases, ship }, START).rows("wapi"), []);
	assert.deepEqual(lines.chipsOf({ bases, ship }, START, bases[1]), []);
});
test("the train agents of a repository with a list leave the list; on trains, or off, they stay as they are", () => {
	const keys = ["ship/login", "train/1", "train/boss"], yards = (project: string) => ({ yards: { projects: [{ project, trains: [{ key: "train/1" }], integrator: { key: "train/boss" } }] } }) as unknown as Partial<Net>;
	assert.equal(model(demoShip("page", START)).hides("wshop", "train/1", true, keys), true);
	assert.equal(model(demoShip("page", START), yards("other")).hides("wshop", "train/1", true, keys), false, "another repository of the project runs trains");
	assert.equal(model(demoShip("trains", START)).hides("wshop", "train/1", true, keys), false);
	assert.equal(model(demoShip("page", START)).hides("wstore", "train/1", true, keys), false);
});
test("one page with both: the project with a list shows no train of its own, the one on trains all of them as before", async (t) => {
	const w = await world(t, { open: false }), unit = (key: string, over: object) => ({ id: key, key, control: true, name: key, mark: "idle", subs: [], ...over }) as never, rows = () => w.all(".ade-rows .ade-row:not(.leaving)").map((r) => r.dataset.key!);
	for (const [i, name] of ["web", "store"].entries()) w.net.bases[i * 2]!.tabs[0]!.units.push(unit(`${name}/train`, { role: "train" }), unit(`${name}/boss`, { role: "main", duty: "integrator" }));
	w.net.yards = { projects: [{ project: "store", integrator: { key: "store/boss", name: "store/boss" }, trains: [{ key: "store/train", code: "1" }] }] } as never;
	delete w.net.ship;
	w.draw();
	const before = rows().filter((k) => k.includes("store/"));
	assert.equal(before.length, 2);
	assert.equal(rows().filter((k) => k.includes("web/")).length, 2);
	await w.snap();
	assert.deepEqual(rows().filter((k) => k.includes("store/")), before);
	assert.deepEqual(rows().filter((k) => k.includes("web/")), []);
	assert.ok(rows().includes("ship:web"));
});
test("without a ship list, and before its chunk is here, ADE's list is as it was", async (t) => {
	const plain = await world(t, { open: false });
	const rows = () => plain.all(".ade-row:not(.leaving)").map((r) => `${r.dataset.key} ${r.textContent}`);
	await plain.snap(null);
	const before = rows();
	assert.equal(before.some((r) => r.includes("ship:")), false);
	useShip(undefined);
	plain.net.ship = structuredClone(plain.server.ship);
	plain.ade.draw(true, plain.net, plain.it.route, { view: "session", ws: "wshop", key: "ship/points" });
	assert.deepEqual(rows(), before);
});
test("what shows a little of it is fetched once, with the first snapshot that has one, and again after a failed load", async () => {
	useShip(undefined);
	let loads = 0, drawn = 0, fail = true;
	const load = async () => { loads++; if (fail) throw new Error("offline"); return lines; }, net = { bases: [], ship: demoShip("page", START) } as Net;
	wantShip({ bases: [] }, load, () => void drawn++);
	assert.equal(loads, 0);
	wantShip(net, load, () => void drawn++);
	wantShip(net, load, () => void drawn++);
	await tick();
	assert.deepEqual([loads, drawn, shipModel(net)], [1, 0, undefined]);
	fail = false;
	wantShip(net, load, () => void drawn++);
	await tick();
	assert.deepEqual([loads, drawn, shipModel(net) === lines], [2, 1, true]);
	assert.equal(shipModel({ bases: [] }), undefined);
});

// ---------- the Dashboard ----------
test("the Dashboard's chips say the counts, or that something waits for him", () => {
	const ship = demoShip("plan", START), bases = shipBases(START), net: Net = { bases, ship };
	const [chip] = lines.chipsOf(net, START, bases[0]);
	assert.equal(chip!.id, "web");
	assert.equal(chip!.tone, "need");
	assert.ok(chip!.text.startsWith(m.sh_count({ word: word(SHIP_WORDS.asks.words), n: 1 })));
	assert.equal(lines.chipsOf({ bases, ship: demoShip("stopped", START) }, START, bases[0])[0]!.tone, "stopped");
	assert.deepEqual(lines.chipsOf(net, START), [], "every project has its base");
	const box = new El("div");
	lines.fillChips(box as never, lines.chipsOf(net, START, bases[0]));
	assert.deepEqual(box.children.map((b) => [b.tagName, b.dataset.ship, b.dataset.tone]), [["button", "web", "need"]]);
	const kid = box.children[0];
	lines.fillChips(box as never, lines.chipsOf(net, START, bases[0]));
	assert.equal(box.children[0], kid, "the same words leave it as it stands");
	lines.fillChips(box as never, []);
	assert.equal(box.hidden, true);
});

test("a base's card and the header have a place for the chips beside the yard's, shut until there is one", () => {
	const el = baseEl() as unknown as El, box = el.querySelector(".ship-chips")!;
	assert.equal(box.hasAttribute("hidden"), true);
	assert.equal(box.parent, el.querySelector(".yard-chip-btn")!.parent);
	assert.match(readFileSync(new URL("../gui/index.html", import.meta.url), "utf8"), /id="yard-loose"[^]*?<div class="ship-chips" id="ship-loose" hidden>/);
});

// ---------- the page ----------
const heads = (w: Awaited<ReturnType<typeof world>>, where = ".sh-list") => w.all(`${where} .sh-group h3`).map((x) => x.textContent);
test("wide: what is under way at the left in the order of how far it is, what came back last; the versions and the places beside it", async (t) => {
	const w = await world(t);
	assert.deepEqual(heads(w).map((x) => [ENTRY_WORDS.joining, ENTRY_WORDS.ready, ENTRY_WORDS.back].findIndex((s) => x.startsWith(word(s.words)))), [0, 1, 2]);
	assert.ok(heads(w, ".sh-read")[0]!.startsWith(word(ENTRY_WORDS.live.words)));
	assert.ok(heads(w, ".sh-read")[1]!.startsWith(m.sh_where()));
	assert.ok(w.text(".sh-page").includes(m.sh_fine()));
	assert.ok(w.text(".sh-read").includes(m.sh_yours({ n: 5 })));
	assert.ok(w.text(".sh-list").includes("v42"));
});
test("a phone: waits for him, on the way, live, came back, then where each place is", async (t) => {
	const w = await world(t, { state: "plan", width: "phone" }), kids = w.part(".sh-list").children.map((x) => x.textContent), find = (s: string) => kids.findIndex((x) => x.startsWith(s));
	const order = [find(m.sh_ask_plan()), find(word(ENTRY_WORDS.joining.words)), find(word(ENTRY_WORDS.ready.words)), find(word(ENTRY_WORDS.live.words)), find(word(ENTRY_WORDS.back.words)), find(m.sh_where())];
	assert.ok(order.every((x) => x >= 0), String(order));
	assert.deepEqual(order, [...order].sort((a, b) => a - b));
	assert.equal(w.text(".sh-page").includes(m.sh_fine()), false);
});
test("what is under way goes to its owner's conversation and the page is off; one that came back, failed, or whose owner has closed opens here", async (t) => {
	const w = await world(t);
	assert.deepEqual([["e10", "ship/login"], ["e12", "ship/orders"]].map(([id, agent]) => [w.one(`row:entry:${id}`).tagName, w.one(`row:entry:${id}`).dataset.route === formatRoute({ view: "agent", agent: agent! })]), [["a", true], ["a", true]]);
	assert.equal(w.one("row:entry:e9").tagName, "button");
	w.one("row:entry:e10").click();
	await w.later(1);
	assert.equal(w.all(".sh-page").length, 0);
	const long = await world(t, { state: "long" });
	assert.equal(long.one("row:entry:e10").tagName, "button");
	await long.go("entry:e10");
	assert.ok(long.text(".sh-piece").includes(m.sh_closed()));
	assert.ok(long.text(".sh-piece h2").length > 60, "its whole title");
	assert.equal(long.all(".sh-piece .sh-agent")[0]!.tagName, "div", "nothing to open");
});
test("退回 says why in a person's words, that the agent sends it again, what it did to the others, and the end of the log, read once", async (t) => {
	const w = await world(t);
	await w.go("entry:e9");
	const said = w.text(".sh-piece"), back = w.web().entries.find((e) => e.id === "e9")!;
	for (const words of [back.title, word(ENTRY_WORDS.back.words), m.sh_back_text({ why: word(WHY_WORDS.red) }), back.why!.text!, back.owner!.name, m.sh_back_next(), m.sh_others_in({ n: 3, version: "v41" }), "1 failed, 214 passed"]) assert.ok(said.includes(words), words);
	assert.deepEqual(w.calls.map((c) => c.path), ["ship/web/run/filter"]);
	assert.deepEqual(w.all(".sh-log b").map((x) => x.textContent), ["FAIL tests/filter.test.ts"]);
	await w.press(m.sh_side());
	await w.go("entry:e9");
	assert.equal(w.calls.length, 1);
});
test("a reason that only the log has: its words as they are, whole when opened, and no sentence of sb's in their place", async (t) => {
	const w = await world(t, { state: "raw" }), raw = w.web().entries.find((e) => e.id === "e9")!.why!.raw!;
	assert.ok(w.one("row:entry:e9").textContent.includes(raw.slice(0, 100)));
	await w.go("entry:e9");
	assert.deepEqual([w.text(".sh-piece").includes(m.sh_twice()), w.texts(".sh-raw")[0]], [true, raw]);
	assert.ok(w.text(".sh-piece").includes(m.sh_others_none()));
});
test("a log that is gone, empty or not to be read each says so", async (t) => {
	for (const [reply, words] of [[{ status: 200, body: { run: "filter", lines: [], gone: true } }, m.sh_log_gone()], [{ status: 200, body: { run: "filter", lines: [] } }, m.sh_log_none()], [{ status: 404, body: { error: "not_found" } }, m.sh_log_gone()], [{ status: 503, body: {} }, m.sh_log_lost()], [null, m.sh_log_lost()]] as const) {
		const w = await world(t);
		w.it.reply = () => reply as Reply | null;
		await w.go("entry:e9");
		assert.equal(w.text(".sh-log p"), words);
	}
});
test("a deploy that failed is grey, stays 已合併, names who repairs it and what runs there again", async (t) => {
	const w = await world(t, { state: "failed" }), row = w.one("row:entry:e8");
	assert.ok(row.textContent.includes(word(SHIP_WORDS.failed.words)));
	assert.ok(row.textContent.includes(m.sh_repairs({ name: w.web().entries.find((e) => e.id === "e8")!.owner!.name })));
	assert.ok(heads(w)[0]!.startsWith(word(ENTRY_WORDS.merged.words)) && heads(w)[0]!.includes("v40"));
	await w.go("entry:e8");
	const said = w.text(".sh-piece");
	for (const words of [m.sh_fail_next(), m.sh_same_more({ n: 2 }), "v40", "FAIL 500, no page"]) assert.ok(said.includes(words), words);
	assert.equal(w.all(".sh-page [data-tone]").some((x) => x.getAttribute("data-tone") === "stopped"), false);
});
test("合併中 opens its version: who is in it, each step, and a pause that stands apart from what is being done", async (t) => {
	const w = await world(t);
	await w.go("head:joining");
	assert.equal(w.text(".sh-piece h2"), "v42");
	assert.equal(w.all(".sh-steps .sh-step").length, 5);
	await w.press(m.sh_hold());
	assert.deepEqual(w.acts().map((c) => [c.path, c.body!.on]), [["ship/web/hold", "lane"]]);
	assert.match(String(w.acts()[0]!.body!.press), /^[\w-]{16,64}$/);
});
test("a version says what is in it, where it is, and which one carried it; 更早 keeps the count of those no longer held", async (t) => {
	const w = await world(t);
	assert.ok(w.text(".sh-read").includes(m.sh_older_kept({ n: 6 })));
	await w.go("version:v41");
	for (const words of ["v41", m.sh_has_not({ n: 5 }), m.sh_holds_group(), "v40"]) assert.ok(w.text(".sh-piece").includes(words), words);
	await w.press(m.sh_side());
	await w.go("version:v40");
	assert.ok(w.text(".sh-piece").includes(m.sh_inside_text({ version: "v41" })));
});
test("a phone folds more than five of a group, and the versions after the newest; each opens where it stands and the focus stays on it", async (t) => {
	const w = await world(t, { state: "long", width: "phone" }), count = () => w.all(".sh-list .sh-row").filter((r) => /^entry:e1\d|^entry:e2[0-5]/.test(r.dataset.focus?.slice(4) ?? "")).length;
	assert.equal(count(), 5);
	await w.press(m.sh_more({ n: 11 }));
	assert.equal(count(), 16);
	assert.ok(w.all(".sh-list .sh-row").filter((r) => r.dataset.focus?.startsWith("row:version:")).length === 1);
	w.one("turn:live").focus();
	w.one("turn:live").click();
	await tick();
	assert.equal(w.all(".sh-list .sh-row").filter((r) => r.dataset.focus?.startsWith("row:version:")).length, 3);
	assert.equal(page.focused?.dataset.focus, "turn:live");
	const wide = await world(t, { state: "long" });
	assert.equal(wide.all(".sh-list .sh-row").filter((r) => /^row:entry:e(1\d|2[0-5])$/.test(r.dataset.focus ?? "")).length, 16);
});
test("how each place stands: running, waiting for another, not now with its own words, unread, held", async (t) => {
	const w = await world(t, { state: "places-wait" }), said = (key: string) => w.one(`row:target:${key}`).textContent;
	assert.ok(said("test").includes(word(ENTRY_WORDS.shipping.words)) && said("test").includes("v42"));
	assert.ok(said("trial").includes(m.sh_wait_for({ place: w.web().targets[0]!.name })));
	assert.ok(said("show").includes(word(SHIP_WORDS.notNow.words)) && said("show").includes("demo in use until 16:00"));
	const broken = await world(t, { state: "held" }), at = broken.web().targets[0]!;
	delete at.hold;
	Object.assign(at, { now: { commit: "abcdef1", failed: "v42", at: 0 }, agent: { session: "ship-deployer-1", name: "deployer", is: "deployer" } });
	await broken.snap();
	for (const words of ["v42", word(SHIP_WORDS.failed.words), m.sh_is_deployer()]) assert.ok(broken.one("row:target:test").textContent.includes(words), words);
	for (const [over, words] of [[{ undoFrom: "v42" }, m.sh_at({ version: "v42", time: word(SHIP_WORDS.failed.words) })], [{ undoFrom: undefined, said: "it names no commit: up" }, "it names no commit: up"]] as const) {
		delete at.now; Object.assign(at, over); await broken.snap();
		assert.ok(broken.one("row:target:test").textContent.includes(words), words);
	}
	await broken.go("target:test");
	assert.ok(broken.text(".sh-piece").includes("deployer"), "the agent is at its target");
	const blog = await world(t, { state: "unread" });
	assert.ok(blog.one("row:target:live").textContent.includes(word(SHIP_WORDS.unread.words)));
	assert.ok(blog.text(".sh-page").includes(m.sh_unread_more()) && blog.text(".sh-page").includes(m.sh_untested_more()));
	const held = await world(t, { state: "held" });
	await held.go("target:test");
	for (const words of [word(SHIP_WORDS.held.words), m.sh_go_place(), m.sh_go()]) assert.ok(held.text(".sh-piece").includes(words), words);
	await held.press(m.sh_go());
	assert.deepEqual(held.acts().map((c) => [c.path, c.body!.on, c.body!.since]), [["ship/web/go", "test", held.net.ship!.repos[0]!.targets[0]!.hold!.since]]);
});
test("a line of a log never stands inside a sentence of sb's: it has a place of its own, and is there once", async (t) => {
	const raw = "FAIL no answer after 10 min", held = await world(t, { state: "held" }), target = held.web().targets[0]!;
	target.hold!.why = { is: "twice", raw };
	await held.snap();
	assert.equal(held.one("row:target:test").textContent.includes(raw), false);
	await held.go("target:test");
	assert.ok(held.all(".sh-text").length > 0 && held.texts(".sh-text").every((x) => !x.includes(raw)));
	assert.deepEqual(held.texts(".sh-log b"), [raw]);
	const { run: _run, ...stop } = target.hold!, why = { is: "by-hand" as const, raw: "abc1234", on: "v40" };
	target.hold = { ...stop, why };
	await held.snap();
	assert.ok(held.texts(".sh-text").some((x) => x.includes(word(unnamed(why)!))), "what sb says of a commit no deploy named is its own sentence");
	assert.ok(!held.texts(".sh-raw").includes("abc1234"));
	const lane = await world(t, { state: "stopped" });
	lane.web().lane.stop!.why.raw = raw;
	await lane.snap();
	assert.equal(lane.text(".sh-card h3"), word(WHY_WORDS["base-red"]));
	assert.deepEqual(lane.texts(".sh-card .sh-mono"), [raw]);
});
test("his own pause with a time goes on then, and does not try again", async (t) => {
	const w = await world(t, { state: "held" }), time = when((w.web().targets[1]!.hold!.next as { at: number }).at, at.now), goes = m.sh_goes_at({ time });
	assert.ok(w.one("row:target:tea").textContent.includes(`${m.sh_his()}${m.sh_dot()}${goes}`));
	await w.go("target:tea");
	assert.equal(w.text(".sh-piece").toLowerCase().includes(goes.toLowerCase()), true);
	assert.equal(w.text(".sh-piece").includes(m.sh_next_until({ time })), false);
});
test("sentences that follow one another end each, in Chinese without a gap", () => {
	assert.equal(prose("測試沒過。", "少了 3 件"), "測試沒過。少了 3 件。");
	assert.equal(prose("It failed", false, "Three are missing."), "It failed. Three are missing.");
	assert.equal(prose(undefined, ""), "");
});
test("nothing yet: what sb found and what happens next; nothing on the way, and a project that deploys nowhere", async (t) => {
	const first = await world(t, { state: "first" });
	for (const words of [m.sh_first(), m.sh_found_base(), "npm test", m.sh_found_to_none()]) assert.ok(first.text(".sh-list").includes(words), words);
	assert.equal(first.part(".sh-page").hasAttribute("data-solo"), true);
	assert.equal(end(first.list()!), m.sh_none_yet());
	assert.ok((await world(t, { state: "asked" })).text(".sh-list").includes(m.sh_first_asked()));
	assert.ok((await world(t, { state: "none" })).text(".sh-list").includes(m.sh_idle()));
	const kit = await world(t, { state: "no-target" });
	assert.ok(kit.text(".sh-page").includes(m.sh_no_place()) && kit.text(".sh-page").includes(m.sh_end_merged()));
	assert.equal(kit.text(".sh-page").includes(word(ENTRY_WORDS.live.words)), false);
});
test("the late states: tested again after the merge, and a sb that does not deploy to places yet", async (t) => {
	const again = await world(t, { state: "retest" });
	assert.ok(again.text(".sh-list").includes(word(SHIP_WORDS.unchecked.words)) && again.text(".sh-list").includes(m.sh_unchecked()));
	const later = await world(t, { state: "later" });
	assert.ok(later.text(".sh-page").includes(m.sh_later()));
	assert.equal(later.text(".sh-page").includes(m.sh_where()), false, "no place is shown as if it took versions");
});

// ---------- the plan ----------
test("the plan: each repository from what to what and where, what nothing undoes, then 上線 alone at the end with 這次不要 apart", async (t) => {
	const w = await world(t, { state: "plan" });
	await w.go("plan");
	const plan = w.server.ship.plan!, said = w.text(".sh-piece");
	for (const b of plan.brings) { assert.ok(said.includes(m.sh_plan_from({ from: b.from!, to: b.to }))); for (const e of b.entries) assert.ok(said.includes(e.title), e.title); }
	assert.ok(said.includes(m.sh_undo_no()) && said.includes(plan.brings[0]!.entries[0]!.lasting!));
	const last = w.part(".sh-piece").children.at(-1)!;
	assert.equal(last.className, "sh-yes");
	assert.deepEqual(last.querySelectorAll("button").map((b) => b.textContent), [m.sh_plan_yes(), m.sh_plan_no()]);
	assert.equal(last.querySelectorAll(".sh-apart button").length, 1);
	assert.equal(w.all(".sh-piece button").filter((b) => b.textContent === m.sh_plan_yes()).length, 1);
});
test("one press of 上線 starts it, once; no second question, and the button is off until the plan runs", async (t) => {
	const w = await world(t, { state: "plan" });
	await w.go("plan");
	const b = await w.press(m.sh_plan_yes());
	b.click();
	await tick();
	assert.deepEqual(w.acts().map((c) => [c.path, c.body!.id, c.body!.yes]), [["ship/answer", "p7", true]]);
	const now = w.all(".sh-go")[0]!;
	assert.equal(now.getAttribute("aria-disabled"), "true");
	at.now += 1000;
	now.click();
	await tick();
	assert.equal(w.acts().length, 1);
	await w.snap();
	assert.ok(w.text(".sh-piece").includes(m.sh_plan_did({ n: 0, all: 9 })));
	assert.equal(w.all(".sh-piece [data-act]").length, 0);
});
test("上線 takes no press for half a second after the plan came up, nor when another took its place, nor by Enter held down", async (t) => {
	const w = await world(t, { state: "plan" });
	await w.go("plan");
	await w.press(m.sh_plan_yes(), 300);
	assert.equal(w.acts().length, 0);
	at.now += 1000;
	w.server.ship.plan = newerPlan(w.server.ship.plan!, at.now);
	await w.snap();
	await w.press(m.sh_plan_yes(), 100);
	assert.equal(w.acts().length, 0);
	assert.ok(w.text(".sh-piece").includes(m.sh_plan_new()) && w.text(".sh-piece").includes(m.sh_plan_fresh()));
	assert.ok(w.text(".sh-piece").includes(m.sh_plan_kept({ n: 9 })), "what he had read is folded");
	let stopped = false;
	w.part(".sh-page").bubble("keydown", { key: "Enter", repeat: true, preventDefault: () => (stopped = true) });
	assert.equal(stopped, true);
	await w.press(m.sh_plan_yes());
	assert.deepEqual(w.acts().map((c) => c.body!.id), ["p7b"], "what he sees is what he says yes to");
});
test("an answer that never came is sent again as the same press, and sb does it once; the next plan's press is another", async (t) => {
	const w = await world(t, { state: "lost" });
	await w.go("plan");
	await w.press(m.sh_plan_no());
	assert.equal(w.text(".sh-note"), m.sh_unsure());
	await w.press(m.sh_plan_no());
	const [a, b] = w.acts();
	assert.equal(a!.body!.press, b!.body!.press);
	assert.notEqual(w.text(".sh-note"), m.sh_unsure());
	await w.snap();
	w.server.ship.plan = newerPlan({ ...w.server.ship.plan!, state: "asking" }, at.now);
	w.server.ship.plan.state = "asking";
	await w.snap();
	await w.press(m.sh_plan_no());
	assert.notEqual(w.acts()[2]!.body!.press, a!.body!.press);
});
test("the same press also after the page was shut and opened again", async (t) => {
	const w = await world(t, { state: "lost" });
	await w.go("plan");
	await w.press(m.sh_plan_no());
	w.ade.escape();
	w.ade.escape();
	assert.equal(w.all(".sh-page").length, 0);
	await w.opened();
	await w.go("plan");
	await w.press(m.sh_plan_no());
	assert.equal(w.acts()[0]!.body!.press, w.acts()[1]!.body!.press);
});
test("a plan that changed meanwhile does nothing: the page shows what is so now and says it; a refusal shows sb's sentence", async (t) => {
	const w = await world(t, { state: "changed" });
	await w.go("plan");
	await w.press(m.sh_plan_yes());
	assert.equal(w.text(".sh-note"), m.sh_moved());
	assert.ok(w.text(".sh-piece").includes(m.sh_plan_from({ from: "v38", to: "v42" })));
	await w.press(m.sh_plan_yes());
	assert.deepEqual(w.acts().map((c) => c.body!.id), ["p7", "p7b"]);
	const no = await world(t, { state: "refused" });
	await no.go("plan");
	await no.press(m.sh_plan_yes());
	const reason = no.server.answer("ship/answer", { press: "x" })!.body.reason;
	assert.equal(no.text(".sh-note"), reason);
	const un = await world(t, { state: "plan" });
	un.it.reply = () => ({ status: 409, body: { error: "unattended", reason: "Nobody is here" } });
	await un.go("plan");
	await un.press(m.sh_plan_yes());
	assert.equal(un.text(".sh-note"), "Nobody is here", "a 409 that is no change is told as it is");
});
test("a plan that runs, one that waits, one that stopped halfway: what is done, what is not, and why", async (t) => {
	const run = await world(t, { state: "plan-running" });
	await run.go("plan");
	assert.ok(run.text(".sh-piece").includes(m.sh_plan_did({ n: 5, all: 9 })) && run.text(".sh-piece").includes(m.sh_plan_leave()));
	const wait = await world(t, { state: "plan-waiting" });
	await wait.go("plan");
	assert.ok(wait.text(".sh-piece").includes("shop is open, try again after 21:00"));
	assert.equal(wait.texts(".sh-step .sh-at").filter((x) => x === m.sh_plan_behind()).length, 2);
	const half = await world(t, { state: "plan-half" });
	await half.go("plan");
	const said = half.text(".sh-piece");
	for (const words of [m.sh_plan_half_word(), m.sh_plan_rest({ n: 2 }), "v38", "FAIL no answer after 10 min", m.sh_see()]) assert.ok(said.includes(words), words);
});
test("a command that changed stands in the plan, whole, with its new words strong", async (t) => {
	const w = await world(t, { state: "plan-command" });
	await w.go("plan");
	assert.ok(w.texts(".sh-raw").includes("scripts/deploy books --image registry.example/web:$SHIP_VERSION --wait 600"));
	assert.deepEqual(w.texts(".sh-diff b"), ["--image registry.example/web:$SHIP_VERSION --wait 600"]);
});
test("現在就排計畫 asks for a plan, and is not offered while one is asked or runs", async (t) => {
	const w = await world(t);
	await w.press(m.sh_plan_now());
	assert.deepEqual(w.acts().map((c) => c.path), ["ship/plan"]);
	await w.snap();
	assert.ok(w.text(".sh-list").includes(m.sh_ask_plan()));
	assert.equal(w.buttons().includes(m.sh_plan_now()), false);
});

// ---------- his yes ----------
test("his yes: every command whole, what changed in it strong, and the button under all of it; one press for the card", async (t) => {
	const w = await world(t, { state: "allow" }), asks = w.web().targets.filter((x) => x.yes?.id === "y1");
	await w.go("yes:y1");
	for (const a of asks) { assert.ok(w.texts(".sh-raw").includes(a.yes!.command), a.yes!.command); assert.ok(w.text(".sh-piece").includes(a.name)); }
	assert.deepEqual(w.texts(".sh-diff b"), ["--image registry.example/web:$SHIP_VERSION --skip-backup --wait 600"]);
	const was = asks.find((x) => x.yes!.was)!.yes!, old = w.web().targets.find((x) => x.target === was.was!.after)!.name;
	for (const words of [word(WHY_WORDS.reordered), word(orderWords(old)), word(orderWords())]) assert.ok(w.text(".sh-piece").replaceAll(" ", "").includes(words.replaceAll(" ", "")), words);
	assert.equal(w.part(".sh-piece").children.at(-1)!.className, "sh-yes");
	await w.press(m.sh_yes_go(), 200);
	assert.equal(w.acts().length, 0);
	await w.press(m.sh_yes_go());
	assert.deepEqual(w.acts().map((c) => [c.path, c.body!.id]), [["ship/web/allow", "y1"]]);
	await w.press(m.sh_side());
	await w.go("yes:y2");
	assert.equal(w.text(".sh-piece h2"), m.sh_free_title({ name: w.web().targets.find((x) => x.yes?.id === "y2")!.name }));
});
test("the words that changed in a command", () => {
	assert.deepEqual(changed("a b c", "a b c"), ["a b c", "", ""]);
	assert.deepEqual(changed("deploy test", "deploy test --wait 6"), ["deploy test ", "--wait 6", ""]);
	assert.deepEqual(changed("deploy old now", "deploy new now"), ["deploy ", "new ", "now"]);
	assert.deepEqual(changed("a", "b"), ["", "b", ""]);
});

// ---------- what stopped ----------
test("a stopped lane: yellow with who was told, nothing for him; his only when no agent could be told, and then the first thing is to open one", async (t) => {
	const w = await world(t, { state: "stopped" }), card = () => w.part(".sh-card");
	assert.equal(card().dataset.tone, "stopped");
	assert.ok(card().textContent.includes(word(WHY_WORDS["base-red"])) && card().textContent.includes(w.web().lane.stop!.told!.name));
	assert.ok(w.text(".sh-page header").includes(m.sh_fine()));
	assert.ok(end(w.list()!).startsWith(word(SHIP_WORDS.stopped.words)));
	await w.press(m.sh_go());
	assert.deepEqual(w.acts().map((c) => [c.path, c.body!.on, c.body!.since]), [["ship/web/go", "lane", w.net.ship!.repos[0]!.lane.stop!.since]]);
	const no = await world(t, { state: "nobody" });
	assert.equal(no.part(".sh-card").dataset.tone, "need");
	assert.deepEqual(no.all(".sh-card button").map((b) => b.textContent), [m.sh_open_agent(), m.sh_go()]);
	assert.equal(no.text(".sh-page header").includes(m.sh_fine()), false);
	const mine = await world(t, { state: "mine" });
	assert.equal(mine.part(".sh-card").dataset.tone, "stopped");
	assert.ok(mine.text(".sh-card").includes(m.sh_lane_his()));
});

// ---------- the connection, the snapshot, the way out ----------
test("without sb the page says of when it is, its buttons are off, and they work again once it is back", async (t) => {
	const w = await world(t, { state: "plan" });
	await w.go("plan");
	w.stale(true);
	assert.ok(w.text(".sh-list").includes(m.sh_off()));
	assert.equal(w.all(".sh-go")[0]!.getAttribute("aria-disabled"), "true");
	await w.press(m.sh_plan_yes());
	assert.equal(w.acts().length, 0);
	await w.press(m.ade_retry());
	assert.equal(w.it.again, 1);
	w.stale(false);
	assert.equal(w.text(".sh-page").includes(m.sh_off()), false);
	await w.press(m.sh_plan_yes());
	assert.equal(w.acts().length, 1);
});
test("no row moves under the pointer: what went on says so where it stands, and it goes to its place once he leaves", async (t) => {
	const w = await world(t), under = () => w.all(".sh-list .sh-row").map((r) => r.dataset.focus);
	w.part(".sh-list").dispatchEvent({ type: "pointerenter" });
	const before = under();
	for (const e of w.web().entries) if (e.state === "joining") e.state = "merged";
	await w.snap();
	assert.deepEqual(under(), before);
	assert.ok(w.one("row:entry:e10").textContent.includes(word(ENTRY_WORDS.merged.words)));
	w.part(".sh-list").dispatchEvent({ type: "pointerleave" });
	assert.ok(heads(w)[0]!.startsWith(word(ENTRY_WORDS.merged.words)));
});
test("a snapshot between a press going down and its click leaves the button under his finger; the page is drawn after it", async (t) => {
	const w = await world(t, { state: "stopped" }), go = w.all(".sh-card button")[0]!;
	at.now += 600;
	w.part(".sh-page").dispatchEvent({ type: "pointerdown" });
	w.web().entries.pop();
	await w.snap();
	assert.equal(go.isConnected, true);
	for (const on of page.on.pointerup ?? []) on({ target: go });
	go.click();
	await tick();
	assert.equal(w.acts().length, 1);
	w.web().entries.pop();
	await w.later(60);
	await w.snap();
	assert.equal(go.isConnected, false);
	const same = w.one("row:entry:e10");
	w.part(".sh-list").dispatchEvent({ type: "pointerleave" });
	assert.equal(w.one("row:entry:e10"), same, "nothing moved, nothing is drawn");
});
test("a snapshot that says the same of it leaves the page as it stands; the times go on by themselves", async (t) => {
	const w = await world(t), row = w.one("row:entry:e12"), said = row.textContent;
	w.draw();
	assert.equal(w.one("row:entry:e12"), row);
	await w.later(10 * 60_000);
	assert.notEqual(w.one("row:entry:e12").textContent, said);
});
test("Escape goes a level up, then out, and the focus returns to the row; another conversation takes the page off", async (t) => {
	const w = await world(t);
	await w.go("version:v41");
	w.ade.escape();
	assert.equal(w.all(".sh-page").length, 1);
	assert.equal(w.all(".sh-piece").length, 0);
	w.ade.escape();
	assert.equal(w.all(".sh-page").length, 0);
	assert.equal(page.focused, w.list()!.querySelector(".ade-go"));
	await w.opened();
	w.it.route = { view: "agent", agent: "ship/login" };
	w.draw();
	assert.equal(w.all(".sh-page").length, 0);
});
test("on a phone a piece is a level of its own: one Back to the list, where the row has the focus, one more out", async (t) => {
	const history = fakeHistory(popped), w = await world(t, { width: "phone" });
	await rest();
	assert.equal(history.sheets(), 1);
	await w.go("entry:e9");
	await rest();
	assert.equal(w.part(".sh-page").dataset.level, "read");
	history.history.back();
	await rest();
	assert.equal(w.part(".sh-page").dataset.level, "list");
	assert.equal(page.focused?.dataset.focus, "row:entry:e9");
	history.history.back();
	await rest();
	assert.equal(w.all(".sh-page").length, 0);
});
test("a list that is gone, and a piece that is gone, say so in their place", async (t) => {
	const w = await world(t);
	await w.go("entry:e9");
	w.web().entries = w.web().entries.filter((e) => e.id !== "e9");
	await w.snap();
	assert.ok(w.text(".sh-piece").includes(m.sh_gone_piece()));
	await w.snap({ repos: [] });
	assert.equal(w.text(".sh-list"), m.sh_gone());
	delete w.net.ship;
	w.draw();
	assert.equal(w.text(".sh-list"), m.sh_gone());
});
test("over the Dashboard it is a dialog: it shuts by its ×, and a level at a time by Escape", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	root.dataset.mode = "base";
	Object.assign(globalThis, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
	page.body.replaceChildren();
	Object.assign(El.prototype, { showModal(this: El & { open: boolean }) { this.open = true; }, close(this: El & { open: boolean }) { this.open = false; this.dispatchEvent({ type: "close" }); } });
	let gone = 0;
	const net: Net = { bases: shipBases(START), ship: demoShip("page", START) }, d = shipDialog({ repo: "web", net, now: () => at.now, ask: async () => ({ ok: true, status: 200, body: { run: "x", lines: [] } }), gone: () => void gone++ });
	assert.equal((d.el as unknown as { open: boolean }).open, true);
	page.body.querySelectorAll("[data-focus]").find((x) => x.dataset.focus === "row:version:v41")!.click();
	(d.el as unknown as El).dispatchEvent({ type: "cancel", preventDefault() {} } as never);
	assert.deepEqual([page.body.querySelectorAll(".sh-piece").length, gone], [0, 0]);
	page.body.querySelectorAll("button").find((b) => b.getAttribute("aria-label") === m.close())!.click();
	assert.deepEqual([page.body.querySelectorAll(".sh-page").length, page.body.querySelectorAll("dialog").length, gone], [0, 0, 1]);
	root.dataset.mode = "ade";
});

// ---------- every state ----------
/** Everything he can open from here, one after another. */
async function everywhere(w: Awaited<ReturnType<typeof world>>, look: (where: string) => void) {
	look("list");
	const pieces = [...new Set(w.all(".sh-page .sh-row").filter((r) => r.tagName === "button").map((r) => r.dataset.focus!)), ...(w.focused("head:joining")[0]?.tagName === "button" ? ["head:joining"] : [])];
	for (const key of pieces) {
		if (!w.focused(key)[0]) continue;
		w.one(key).click();
		await tick();
		look(key);
		if (w.all(".sh-piece").length) await w.press(w.w.width === "wide" ? m.sh_side() : word(SHIP_WORDS.list.words));
	}
}
for (const state of SHIP_STATES) if (state !== "trains") test(`${state}: every page and piece is whole, at each width`, async (t) => {
	for (const width of ["wide", "compact", "phone"] as const) {
		const w = await world(t, { state, width });
		await everywhere(w, (where) => {
			const said = w.text(".sh-page");
			assert.doesNotMatch(said, /undefined|NaN|\[object|Invalid Date|\bnull\b/, `${width} ${where}`);
			const at = `${width} ${where}`, title = w.all(".sh-piece h2");
			if (where !== "list") assert.ok(title.length === 1 && title[0]!.textContent, at);
			for (const b of w.all(".sh-page button")) assert.ok(b.textContent || b.getAttribute("aria-label"), `${at}: a button without words`);
			const names = w.all(".sh-page [data-act]").map((b) => `${b.dataset.focus} ${b.closest(".sh-list") ? "list" : "piece"}`);
			assert.equal(new Set(names).size, names.length, `${at}: two buttons of one name`);
		});
	}
});
test("no field is guessed: a view with nothing but what the contract requires shows no empty label", async (t) => {
	const w = await world(t), web = w.web();
	web.entries = [{ id: "e1", place: 1, title: "One", state: "back", since: at.now }, { id: "e2", place: 2, title: "Two", state: "joining", since: at.now }, { id: "e3", place: 3, title: "Three", state: "merged", since: at.now }, { id: "e4", place: 4, title: "Four", state: "shipping", since: at.now }];
	web.lane = { state: "joining" };
	web.targets = [{ target: "t", name: "t", kind: "first" }, { target: "u", name: "u", kind: "ask" }];
	web.versions = [{ id: "v1", name: "v1", at: at.now, entries: [], live: [] }];
	await w.snap();
	await everywhere(w, (where) => {
		assert.doesNotMatch(w.text(".sh-page"), /undefined|NaN/, where);
		for (const dd of w.all(".sh-page dd")) assert.ok(dd.textContent, where);
	});
});
test("what an agent or a command wrote goes in as text", async (t) => {
	const w = await world(t), evil = "<img src=x onerror=alert(1)>", e = w.web().entries.find((x) => x.id === "e9")!;
	Object.assign(e, { title: evil, why: { is: "red", text: evil } });
	w.it.reply = () => ({ status: 200, body: { run: "filter", lines: [evil] } });
	await w.snap();
	await w.go("entry:e9");
	assert.equal(w.all("img").length, 0);
	assert.ok(w.text(".sh-piece").includes(evil));
});

// ---------- the words ----------
test("no fixed sentence speaks of customers or a test site: a project may have a live site, a registry or one server", () => {
	const words = (file: string) => Object.entries(JSON.parse(readFileSync(new URL(`../gui/messages/${file}.json`, import.meta.url), "utf8")) as Record<string, string>).filter(([key]) => key.startsWith("sh_"));
	const [zh, en] = [words("zh-TW"), words("en")];
	assert.deepEqual(zh.map(([key]) => key), en.map(([key]) => key));
	for (const [key, text] of zh) assert.doesNotMatch(text, /客戶|家|測試站/, key);
	for (const [key, text] of en) assert.doesNotMatch(text, /customer|test site/i, key);
});

// ---------- the sheets ----------
const css = (name: string) => readFileSync(new URL(`../gui/${name}`, import.meta.url), "utf8");
test("the door 「掛起」 and its pane have their room on this page too, and a card under a title keeps its distance", () => {
	const has = (name: string, selector: RegExp, body: RegExp) => assert.ok(scopedRulesOf(css(name)).some((r) => selector.test(r.selector) && body.test(r.body)), `${name}: ${selector}`);
	has("ade.css", /\.sh-page > header/, /padding-right: 148px/);
	has("paused.css", /data-pane.*\.sh-page/, /padding-right: 400px/);
	has("paused.css", /\.sh-page.* > \.pz/, /left: var\(--ade-w\)/); // under 1500 px it stands over the page
	has("ship.css", /h2 \+ .*\.sh-card/, /margin-top: 12px/);
});
test("the page's sheets reach nothing else, draw no new colour, and keep a phone's targets", () => {
	for (const r of rulesOf(css("ship.css"))) for (const part of r.parts) assert.match(part, /\.sh-|^&|^button\.sh-|^a\.sh-|^div\.sh-/, part);
	for (const name of ["ship.css", "shiplines.css"]) for (const r of rulesOf(css(name))) for (const [property, value] of declarations(r.body)) assert.doesNotMatch(value.replace(/#0000\b|#000\b/g, ""), /#[0-9a-f]{3,8}\b|\brgba?\(/i, `${name} ${r.selector} ${property}`);
	const phone = scopedRulesOf(css("ship.css")).filter((r) => r.conditions.some((c) => c.includes("max-width: 640px")) && !r.conditions.some((c) => c.includes("min-width"))), of = (part: string) => phone.filter((r) => r.parts.includes(part)).map((r) => r.body).join(";");
	for (const part of [".sh-page .sh-row", ".sh-page .sh-btn", ".sh-page .sh-up", ".sh-page button.sh-head", ".sh-page .sh-more"]) assert.match(of(part), /min-height: 44px/, part);
	assert.match(of(".sh-choice"), /flex-direction: column;.*gap: 40px/, "the no stands a hand's width under the yes");
	assert.match(css("ship.css"), /^@layer standard, theme;/);
});

// ---------- what he reads after a press ----------
type World = Awaited<ReturnType<typeof world>>;
const notes = (w: World, where = ".sh-page") => w.texts(`${where} .sh-note`);
/** For each focus on the answer, whether the page may scroll to it. */
function looks(t: TestContext) {
	const was = El.prototype.focus, seen: boolean[] = [];
	El.prototype.focus = function (this: El, how?: { preventScroll?: boolean }) { if (this.dataset.focus === "note") seen.push(!how?.preventScroll); was.call(this); };
	t.after(() => void (El.prototype.focus = was));
	return seen;
}
test("the answer to 現在就排計畫 stands at its button and is brought into view, beside the list and on a phone", async (t) => {
	const seen = looks(t);
	for (const width of ["wide", "phone"] as const) {
		const w = await world(t, { width });
		seen.length = 0;
		w.it.reply = () => ({ status: 422, body: { error: "refused", reason: "No plan today" } });
		await w.press(m.sh_plan_now());
		assert.deepEqual(notes(w), ["No plan today"], width);
		assert.equal(w.part(".sh-note").parent, w.focused("act:plan")[0]!.closest(".sh-group"), `${width}: beside its button`);
		assert.deepEqual(seen, [true], `${width}: scrolled to`);
		w.it.reply = undefined;
		await w.press(m.sh_plan_now());
		await w.snap();
		assert.equal(notes(w).length, 1, `${width}: the button is gone by now, its answer is not`);
		assert.notEqual(notes(w)[0], m.sh_wait_net());
	}
});
test("可以上線: a refusal and a success stay told apart once the card is gone", async (t) => {
	const no = await world(t, { state: "allow" }), other = structuredClone(no.server.ship);
	for (const x of other.repos[0]!.targets) if (x.yes?.id === "y1") x.yes.id = "y9";
	await no.go("yes:y1");
	no.it.reply = () => ({ status: 409, body: { error: "changed", reason: "x", ship: other } });
	await no.press(m.sh_yes_go());
	assert.ok(no.text(".sh-piece").includes(m.sh_gone_piece()));
	assert.deepEqual(notes(no, ".sh-piece"), [m.sh_moved()]);
	const yes = await world(t, { state: "allow" });
	let said = "";
	yes.it.reply = (c) => { const got = yes.server.answer(c.path, c.body)!; said = String(got.body.text); return got; };
	await yes.go("yes:y1");
	await yes.press(m.sh_yes_go());
	await yes.snap();
	assert.ok(yes.text(".sh-piece").includes(m.sh_gone_piece()));
	assert.deepEqual(notes(yes, ".sh-piece"), [said]);
	assert.equal(yes.all(".sh-piece h2").length, 0, "what he reads first is the answer, not that the card is gone");
	assert.ok(yes.text(".sh-piece").startsWith(said));
	await yes.press(m.sh_side());
	assert.deepEqual(notes(yes), [], "it goes with the piece it stood in");
});
test("暫停 on what is being joined keeps its answer when the join ends", async (t) => {
	const w = await world(t);
	await w.go("head:joining");
	await w.press(m.sh_hold());
	delete w.web().lane.join;
	await w.snap();
	assert.ok(w.text(".sh-piece").includes(m.sh_gone_piece()));
	assert.equal(notes(w, ".sh-piece").length, 1);
});
test("no 暫停 on a list that is off: no new join starts there anyway", async (t) => {
	const w = await world(t), held = () => w.all(".sh-acts button").filter((b) => b.textContent === m.sh_hold()).length;
	await w.go("head:joining");
	assert.equal(held(), 1);
	w.web().on = "off";
	await w.snap();
	assert.equal(held(), 0);
	assert.ok(w.text(".sh-piece").includes("v42"), "what is being joined still stands there");
});
test("a stop on a list that is off promises no new merge: 繼續 only ends it", async (t) => {
	for (const state of ["stopped", "mine"] as const) {
		const w = await world(t, { state });
		for (const [on, text, next] of [["on", state === "mine" ? m.sh_lane_his_text() : m.sh_stop_text(), m.sh_next_press()], ["off", m.sh_stop_off(), m.sh_next_end()]] as const) {
			Object.assign(w.web(), { on });
			Object.assign(w.web().lane.stop!, { next: { is: "press" } });
			await w.snap();
			const said = w.text(".sh-list .sh-card");
			assert.ok(said.includes(text) && said.includes(next), `${state}, ${on}: ${said}`);
		}
	}
});
test("繼續 on his pause over a stop of sb says sb's answer: the stop that the net shows then is another one", async (t) => {
	const w = await world(t, { state: "mine" }), since = w.web().lane.stop!.since, SAID = "Your pause is over, but the lane is stopped.";
	w.it.reply = (c) => (c.body ? { status: 200, body: { ok: true, text: SAID } } : undefined);
	await w.press(m.sh_go());
	w.web().lane.stop = { since: since + 1, why: { is: "base-red" }, next: { is: "repair" }, told: { session: "ship/login", name: "login" } };
	await w.snap();
	assert.deepEqual(notes(w), [SAID]);
});
/** Presses 暫停 on a place; sb does it, and its answer never comes. */
async function lostHold(t: TestContext) {
	const w = await world(t);
	w.it.reply = (c) => { if (!c.body) return undefined; w.server.answer(c.path, c.body); return null; };
	await w.go("target:test");
	await w.press(m.sh_hold());
	assert.deepEqual(notes(w), [m.sh_unsure()]);
	w.it.reply = undefined;
	return w;
}
const shut = (w: World) => { w.ade.escape(); w.ade.escape(); assert.equal(w.all(".sh-page").length, 0); };
test("a new 暫停 is never an old one sent again: the place went on while the page was shut, and the next press holds it", async (t) => {
	const w = await lostHold(t), place = () => w.web().targets[0]!;
	assert.ok(place().hold);
	shut(w);
	await w.snap();
	delete place().hold;
	await w.snap();
	await w.opened();
	await w.go("target:test");
	await w.press(m.sh_hold());
	const [a, b] = w.acts();
	assert.notEqual(a!.body!.press, b!.body!.press);
	assert.ok(place().hold, "sb holds it");
});
test("the same when no snapshot of the hold was seen: sb has read the repository anew since", async (t) => {
	const w = await lostHold(t), web = w.web();
	shut(w);
	delete web.targets[0]!.hold;
	web.readAt += 60_000;
	await w.snap();
	await w.opened();
	await w.go("target:test");
	await w.press(m.sh_hold());
	assert.notEqual(w.acts()[0]!.body!.press, w.acts()[1]!.body!.press);
	assert.ok(web.targets[0]!.hold);
});
test("the page says that something is held only once sb's net shows it", async (t) => {
	const words = "It takes no new version", w = await world(t);
	w.it.reply = (c) => (c.body ? { status: 200, body: { text: words } } : undefined); // sb's first answer again, and nothing done
	await w.go("target:test");
	await w.press(m.sh_hold());
	assert.deepEqual(notes(w), [m.sh_wait_net()]);
	await w.later(10_000);
	await w.later(10_000);
	assert.deepEqual(notes(w), [m.sh_not_seen()]);
	assert.equal(w.text(".sh-page").includes(words), false);
	await w.press(m.sh_hold());
	assert.notEqual(w.acts()[0]!.body!.press, w.acts()[1]!.body!.press, "what had no effect is pressed anew");
	w.web().targets[0]!.hold = { why: { is: "hold" }, since: at.now, his: true, next: { is: "press" } };
	await w.snap();
	assert.deepEqual(notes(w), [words]);
});
test("an answer without a sentence of sb's is none: a proxy's page is no yes", async (t) => {
	const w = await world(t);
	w.it.reply = (c) => (c.body ? { status: 200, body: {} } : undefined);
	await w.go("target:test");
	await w.press(m.sh_hold());
	assert.deepEqual(notes(w), [m.sh_unsure()]);
});
test("hold, go on, hold: each press has an id of its own, also right after one another", async (t) => {
	const w = await world(t);
	await w.go("target:test");
	for (const words of [m.sh_hold(), m.sh_go(), m.sh_hold()]) { await w.press(words); await w.snap(); }
	assert.equal(new Set(w.acts().map((c) => c.body!.press)).size, 3);
	assert.ok(w.web().targets[0]!.hold);
});
test("a look at another repository leaves a lost press what it was", async (t) => {
	const w = await world(t);
	w.it.reply = (c) => (c.body ? null : undefined);
	await w.go("target:test");
	await w.press(m.sh_hold());
	await w.opened("api");
	w.draw();
	await w.opened("web");
	await w.go("target:test");
	await w.press(m.sh_hold());
	assert.equal(w.acts()[0]!.body!.press, w.acts()[1]!.body!.press);
});
test("sb's refusals are read by what they are: one that did not work just now has its reason and may be tried again as the same press; a reply that is not sb's is none", async (t) => {
	for (const [reply, words] of [[{ status: 503, body: { error: "unavailable", reason: "git does not answer" } }, "git does not answer"], [{ status: 500, body: {} }, m.sh_unsure()], [{ status: 503, body: {} }, m.sh_unsure()]] as const) {
		const w = await world(t, { state: "plan" });
		w.it.reply = () => reply as Reply;
		await w.go("plan");
		await w.press(m.sh_plan_yes());
		assert.deepEqual(notes(w), [words]);
		await w.press(m.sh_plan_yes());
		assert.equal(w.acts()[0]!.body!.press, w.acts()[1]!.body!.press, words);
	}
	const no = await world(t, { state: "plan" });
	no.it.reply = () => ({ status: 422, body: { error: "refused", reason: "No" } });
	await no.go("plan");
	await no.press(m.sh_plan_yes());
	await no.press(m.sh_plan_yes());
	assert.notEqual(no.acts()[0]!.body!.press, no.acts()[1]!.body!.press);
});
test("a plan that took the place of the open one says so, also when nothing in it is marked new; after his press that is told at its top", async (t) => {
	const w = await world(t, { state: "plan" }), next = (id: string) => { const plan = w.server.ship.plan!; w.server.ship.plan = { ...plan, id, steps: plan.steps.map((s, i) => (i ? s : { ...s, command: { now: `scripts/deploy ${id}` } })) }; };
	await w.go("plan");
	next("p8");
	await w.snap();
	assert.ok(w.text(".sh-piece").includes(m.sh_plan_new()) && w.text(".sh-piece").includes(m.sh_plan_new_check()));
	assert.equal(w.text(".sh-piece").includes(m.sh_plan_new_more()), false, "nothing is marked");
	next("p9");
	await w.press(m.sh_plan_yes());
	assert.deepEqual(notes(w), [m.sh_moved()]);
	assert.equal(w.part(".sh-note").closest(".sh-yes"), null, "not under the button at the end");
	assert.ok(w.part(".sh-note").closest(".sh-card") && w.text(".sh-piece").includes(m.sh_plan_new()), "in the one card that says it is new");
	assert.equal(w.text(".sh-piece").includes(m.sh_plan_new_check()), false, "to read it first is said once");
});
test("a note goes when what it speaks of has changed, never by time alone", async (t) => {
	const w = await world(t, { state: "stopped" });
	await w.press(m.sh_go());
	await w.snap();
	assert.equal(notes(w).length, 1);
	await w.later(3_600_000);
	assert.equal(notes(w).length, 1);
	w.web().lane = { ...w.web().lane, state: "stopped", stop: { why: { is: "red" }, since: at.now, next: { is: "press" } } };
	await w.snap();
	assert.deepEqual(notes(w), []);
});
test("while a press is on its way nothing else is pressed", async (t) => {
	const w = await world(t, { state: "plan" });
	w.it.reply = () => new Promise(() => {}) as never;
	await w.go("plan");
	await w.press(m.sh_plan_yes());
	await w.press(m.sh_plan_no());
	assert.equal(w.acts().length, 1);
});
test("sb is gone between a press going down and its click: nothing is sent", async (t) => {
	const w = await world(t, { state: "stopped" }), go = w.all(".sh-card button")[0]!;
	at.now += 600;
	w.part(".sh-page").dispatchEvent({ type: "pointerdown" });
	w.stale(true);
	assert.equal(go.isConnected, true);
	go.click();
	await tick();
	assert.equal(w.acts().length, 0);
});

// ---------- the focus, and a reader that hears the page ----------
test("the minutes going on take neither the focus nor his place out of a log", async (t) => {
	const w = await world(t), pre = () => w.part(".sh-log pre");
	await w.go("entry:e9");
	const same = pre();
	same.focus();
	same.scrollTop = 40;
	await w.later(10_000);
	assert.equal(pre(), same, "nothing changed, nothing is drawn");
	w.web().entries.find((e) => e.id === "e9")!.title = "Another";
	await w.snap();
	assert.notEqual(pre(), same);
	assert.deepEqual([page.focused === pre(), pre().scrollTop], [true, 40]);
});
test("an answer is called out once: its words stay the same element while nothing changes, and are no alert when drawn again", async (t) => {
	const w = await world(t, { state: "refused" });
	await w.go("plan");
	await w.press(m.sh_plan_yes());
	const note = w.part(".sh-note");
	assert.equal(note.getAttribute("role"), "alert");
	await w.later(10_000);
	assert.equal(w.part(".sh-note"), note);
	w.server.ship.plan!.at -= 3_600_000;
	await w.snap();
	assert.equal(w.part(".sh-note").getAttribute("role"), null);
});
test("no row moves while the keyboard is on one; where a mouse left the focus they do", async (t) => {
	const w = await world(t), under = () => w.all(".sh-list .sh-row").map((r) => r.dataset.focus), anew = () => { w.web().readAt++; return w.snap(); };
	w.one("row:entry:e9").focus();
	const before = under();
	for (const e of w.web().entries) if (e.state === "joining") e.state = "merged";
	await anew();
	assert.deepEqual(under(), before);
	assert.ok(heads(w)[0]!.startsWith(word(ENTRY_WORDS.joining.words)));
	page.focused!.focusVisible = false;
	await anew();
	assert.ok(heads(w)[0]!.startsWith(word(ENTRY_WORDS.merged.words)));
});
test("a step and a place say in words how they stand, and a fold that it is shut", async (t) => {
	const w = await world(t), heard = (x = w) => x.texts(".sh-piece .sh-sr");
	await w.go("head:joining");
	assert.deepEqual(heard(), [m.sh_is_done(), m.sh_is_doing(), m.sh_is_doing(), m.sh_plan_todo(), m.sh_plan_todo()]);
	await w.press(m.sh_side());
	await w.go("version:v41");
	assert.deepEqual(heard(), [word(ENTRY_WORDS.live.words)]);
	const run = await world(t, { state: "plan-running" });
	await run.go("plan");
	assert.equal(heard(run).filter((x) => x === m.sh_is_done()).length, 5);
	const long = await world(t, { state: "long", width: "phone" });
	assert.ok(long.all(".sh-more").length > 0 && long.all(".sh-more").every((b) => b.getAttribute("aria-expanded") === "false"));
});

// ---------- what it shows ----------
test("a mark that turns or hides letters stands as an escape in every command, reason, name and log", async (t) => {
	const evil = "deploy \u202etset\u202c\u200b\u00a0now", w = await world(t, { state: "allow" }), e = w.web().entries.find((x) => x.id === "e9")!;
	w.web().targets[0]!.yes!.command = evil;
	w.web().targets[0]!.name = "Show\u2066 site";
	Object.assign(e, { title: "T\u202e", why: { is: "red", raw: evil } });
	w.it.reply = (c) => (c.body ? undefined : { status: 200, body: { run: "filter", lines: [evil] } });
	await w.snap();
	const clean = () => assert.doesNotMatch(w.part(".sh-page").dump(), /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\u00a0]/);
	clean();
	await w.go("yes:y1");
	clean();
	assert.ok(w.texts(".sh-raw").includes("deploy \\u202etset\\u202c\\u200b\\u00a0now"));
	await w.press(m.sh_side());
	await w.go("entry:e9");
	clean();
	assert.ok(w.text(".sh-log").includes("\\u202e"));
	assert.equal(lines.cut("\u{1f469}\u200d\u{1f4bb}"), "\u{1f469}\u200d\u{1f4bb}", "one that joins two signs is no trick");
	assert.ok(lines.cut("rm\u200d x").includes("\\u200d"));
});
test("a step whose contents the plan does not say is shown, since 上線 covers it", async (t) => {
	const w = await world(t, { state: "plan" });
	w.server.ship.plan!.steps.push({ repo: "web", target: "tea", from: "v1", to: "v77", brings: "nowhere", state: "todo", command: { now: "scripts/deploy hidden" } });
	await w.snap();
	await w.go("plan");
	for (const words of [m.sh_plan_from({ from: "v1", to: "v77" }), m.sh_plan_unsaid(), "scripts/deploy hidden"]) assert.ok(w.text(".sh-piece").includes(words), words);
});
test("a sentence that holds for one stop alone stands there alone", async (t) => {
	const w = await world(t, { state: "stopped" });
	assert.ok(w.text(".sh-card").includes(m.sh_stop_text()));
	w.web().lane.stop!.why = { is: "refused" };
	await w.snap();
	assert.equal(w.text(".sh-card").includes(m.sh_stop_text()), false);
	assert.ok(w.text(".sh-card").includes(m.sh_stop_any()));
	assert.doesNotMatch(m.sh_no_place(), /projects that/);
});
test("one of something is not said as several", async (t) => {
	const several = /\b1 (places|steps|versions|changes)\b|\b1 earlier versions\b|[Tt]he (other )?1\b/, said: string[] = [], w = await world(t, { state: "failed" }), web = w.web(), back = web.entries.find((e) => e.id === "e9")!;
	web.older = 1;
	web.versions[0]!.entries.length = 2;
	back.left = { others: 1 };
	await w.snap();
	await everywhere(w, () => void said.push(w.text(".sh-page")));
	back.left.version = "v41";
	await w.snap();
	await w.go("entry:e9");
	said.push(w.text(".sh-page"));
	const w2 = await world(t, { state: "plan" }), plan = w2.server.ship.plan!, [step] = plan.steps.slice(-1);
	plan.steps = [step!];
	await w2.snap();
	await w2.go("plan");
	said.push(w2.text(".sh-page"));
	Object.assign(plan, { state: "half", steps: [{ ...step!, state: "failed" }, { ...step!, target: "books", state: "todo" }] });
	await w2.snap();
	said.push(w2.text(".sh-page"));
	for (const text of said) assert.equal(several.exec(text)?.[0], undefined);
});
test("a plan that stopped halfway has one row a place, with what it has now", async (t) => {
	const w = await world(t, { state: "plan-half" }), name = (key: string) => w.web().targets.find((x) => x.target === key)!.name;
	await w.go("plan");
	assert.deepEqual(w.texts(".sh-step .sh-name"), [`${name("tea")}　api v17${m.sh_comma()}web v41`, `${name("books")}　web v41`, `${name("bikes")}　api v17`, `${name("bikes")}　web v38`, `${name("bread")}　web v38`, `${name("flowers")}　web v38`]);
	assert.deepEqual(w.texts(".sh-step .sh-at"), [word(SHIP_WORDS.failed.words), m.sh_plan_not_begun(), m.sh_plan_not_begun()]);
});
test("what waits for another entry or place has the hourglass, what waits for a time the clock", async (t) => {
	const icon = (el: El) => el.querySelector(".ade-ico")?.dataset.icon, w = await world(t, { state: "places-wait" });
	assert.equal(icon(w.one("row:entry:e12").querySelector(".sh-under")!), "wait");
	assert.deepEqual(["trial", "show"].map((key) => icon(w.one(`row:target:${key}`))), ["wait", "wait"]);
	await w.go("version:v41");
	assert.ok(w.all(".sh-piece .sh-place").some((r) => icon(r) === "wake"));
	const plan = await world(t, { state: "plan-waiting" });
	await plan.go("plan");
	assert.equal(plan.all(".sh-step").filter((r) => icon(r) === "wait").length, 1);
});
test("a version's tag and a number over a thousand make room for themselves", async (t) => {
	const w = await world(t, { state: "tags" });
	for (const group of w.all(".sh-page .sh-group")) {
		const longest = Math.max(0, ...group.querySelectorAll(".sh-num").map((x) => x.textContent.length));
		if (longest > 3) assert.equal(Number(group.style["--sh-w"]), longest);
	}
	assert.ok(w.all(".sh-num").some((x) => x.textContent === "web@1.4.0") && w.all(".sh-num").some((x) => x.textContent === "#1002"));
	// A custom property is worked out where it is declared: on the page it would never see the width a group sets.
	const reads = rulesOf(css("ship.css")).filter((r) => r.body.includes("var(--sh-w"));
	assert.ok(reads.length && reads.every((r) => r.parts.every((p) => /\.sh-row$/.test(p))), reads.map((r) => r.selector).join());
});
test("in Chinese a name has a space beside it only against Latin letters and digits", async (t) => {
	overwriteGetLocale(() => "zh-TW");
	t.after(() => overwriteGetLocale(() => "en"));
	const leaves = (el: El): string[] => el.kids.flatMap((kid) => (typeof kid === "string" ? [kid] : leaves(kid)));
	for (const state of ["page", "plan", "plan-half", "plan-waiting", "allow", "allow-free", "held", "failed", "nobody", "places-wait"] as const) {
		const w = await world(t, { state });
		await everywhere(w, (where) => { for (const text of leaves(w.part(".sh-page"))) assert.doesNotMatch(text, /\p{Script=Han} \p{Script=Han}/u, `${state} ${where}`); });
	}
	const w = await world(t, { state: "allow" });
	w.web().targets = w.web().targets.filter((x) => x.yes?.id !== "y1" || x.target === "test");
	w.web().targets.find((x) => x.target === "test")!.name = "Kiosk 2";
	await w.snap();
	await w.go("yes:y1");
	assert.equal(w.text(".sh-piece h2"), "可以部署到 Kiosk 2 嗎？");
});
test("on a phone the bar's 清單 is lit while it is open, not 更多", async (t) => {
	const w = await world(t, { width: "phone" }), lit = css("ade.css").split("\n").find((l) => l.includes('.ade-bar > [data-act="more"]') && l.includes(".roster-sheet[open]"))!;
	assert.match(lit, /body:has\(\.ade-sheet:not\(/);
	assert.equal(w.part(".sh-page").classList.contains("ade-sheet"), false, "what lights 更多 is not on it");
	assert.ok(rulesOf(css("ship.css")).some((r) => r.parts.some((p) => /body:has\(\.sh-page\) \.ade-bar > \[data-act="list"\]/.test(p)) && /background: var\(--ade-open\)/.test(r.body)));
});
test("on a phone the bar's 清單 leads from it to the list, where he came from", async (t) => {
	const w = await world(t, { width: "phone" });
	assert.equal(shutSheets().has("list"), false, "the button of what was open only shuts it: this is no list");
	assert.equal(w.all(".sh-page").length, 0);
});

// ---------- the trains beside it ----------
test("a project's own name does not hide the trains of another app in it", () => {
	const keys = ["ship/login", "train/1", "train/boss"], yards = { yards: { projects: [{ project: "web", trains: [{ key: "train/1" }], integrator: { key: "train/boss" } }] } } as unknown as Partial<Net>;
	assert.equal(model(demoShip("page", START), yards).hides("wshop", "train/1", true, keys), false);
});
test("the Dashboard draws a chip for a project with a list and the yards as the snapshot has them", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
	root.dataset.mode = "base";
	t.after(() => void (root.dataset.mode = "ade"));
	Object.assign(globalThis, { SVGSVGElement: El, requestAnimationFrame: () => 0, addEventListener() {}, innerHeight: 800, matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
	page.body.replaceChildren();
	const hud = new El("header");
	hud.className = "hud";
	page.body.append(hud);
	for (const id of ["map", "bases", "links", "packets", "map-counts", "yard-loose", "ship-loose", "head-node", "s-bases", "s-agents", "s-working", "s-commanding", "s-waiting"]) { const box = new El("div"), el = new El("div"); el.id = id; box.append(el); page.body.append(box); }
	const ship = demoShip("page", START), yard = { project: "old", forming: [], trains: [], waiting: [], integrator: { live: true } };
	const net = { bases: shipBases(START).slice(0, 2).map((b) => ({ ...b, tower: null, tabs: [] })), ship, yards: { projects: [yard] } } as unknown as Net, view = mountPage(), loose = page.getElementById("yard-loose")!;
	view.show(net);
	view.stats(net);
	for (let i = 0; i < 1000 && loose.hidden; i++) await new Promise<void>((done) => setImmediate(done)); // the yards' model is a chunk of its own
	const chips = (at: El) => at.querySelectorAll(".ship-chip").map((b) => b.dataset.ship);
	assert.deepEqual(page.getElementById("bases")!.children.map(chips), [["web"], ["api"]]);
	assert.deepEqual([loose.hidden, loose.dataset.yard], [false, "old"]);
	assert.deepEqual(chips(page.getElementById("ship-loose")!), []);
	ship.repos[0]!.project = "Elsewhere";
	const mixed = { ...net, yards: { projects: [yard, { ...yard, project: "web" }] } } as unknown as Net; // another app of this project is still on trains
	view.show(mixed);
	view.stats(mixed);
	assert.deepEqual(chips(page.getElementById("ship-loose")!), ["web"]);
	assert.equal(loose.dataset.yard, "old web");
});
test("a chip whose page did not load says so, and is a way to try again", async () => {
	const box = new El("div"), net = { bases: shipBases(START), ship: demoShip("page", START) } as Net, chips = () => lines.chipsOf(net, START, net.bases[0]);
	lines.fillChips(box as never, chips());
	const words = box.textContent, opened: string[] = [];
	await way.openChip(box.children[0] as never, async () => { throw new Error("offline"); }, () => {});
	assert.equal(box.textContent, m.ade_retry());
	await way.openChip(box.children[0] as never, async () => 1, (_, id) => void opened.push(id));
	assert.deepEqual(opened, ["web"]);
	lines.fillChips(box as never, chips());
	assert.equal(box.textContent, words);
});
