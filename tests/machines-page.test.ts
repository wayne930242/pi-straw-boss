import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { NO_PAGES } from "./ade-pages.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { fakeHistory } from "./fake-history.ts";
import { MACHINE_STATES, type MachineState, machinesFixture, sentFixture } from "./fixtures/machines.ts";
import type { MachinesView } from "../src/contracts/machines.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { mountAde } from "../gui/ade.ts";
import { popped } from "../gui/backstack.ts";
import { mountMachines, senderWords } from "../gui/machines.ts";
import { m } from "../gui/paraglide/messages.js";
import type { Route } from "../gui/router.ts";

// The page 「遠端機器」 (gui/machines.ts) and the way into it (pagedoor.ts), in ADE's page over the made-up answers of tests/fixtures/machines.ts: docs/specs/2026-12-31-remote-machines.md, sections 1, 7 and 8.
sessionGlobals();
Object.assign(globalThis, { sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, getSelection: () => null });
const root = new El("html");
Object.assign(page, { documentElement: root });
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise<void>((r) => setImmediate(r)); };
const NOW = new Date(2026, 11, 31, 6, 40).getTime();
const hiddenIn = (el: El) => { for (let x: El | undefined = el; x; x = x.parent) if (x.hidden || x.hasAttribute("hidden")) return true; return false; };

async function world(t: TestContext, { state = "work", width = "wide", view = machinesFixture(state as MachineState, NOW), open = true }: { state?: MachineState; width?: "wide" | "phone"; view?: MachinesView; open?: boolean } = {}) {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	fakeHistory();
	root.dataset.mode = "ade";
	Object.assign(globalThis, { matchMedia: (q: string) => ({ matches: width === "phone" && /max-width/.test(q), addEventListener() {}, removeEventListener() {} }) });
	const shell = new El("div"), stage = Object.assign(new El("div"), { id: "stage" }), calls: string[] = [], store = new Map<string, string>();
	page.body.replaceChildren(shell);
	page.focused = undefined;
	shell.append(stage);
	const unit = { id: "billing", key: "billing", control: true, name: "billing", role: "main", mark: "idle", subs: [] } as never;
	const server = { view, down: false };
	const count = () => ({ running: server.view.machines.reduce((n, x) => n + x.running, 0), stuck: 0, rev: server.view.rev });
	const net: Net = { bases: [{ id: "harbor", label: "Harbor API", mark: "idle", tower: null, tabs: [{ id: "t", label: "t", units: [unit] }], outposts: [], outside: [] }], machines: count() };
	const route: Route = { view: "agent", agent: "billing" };
	const ask = async (path: string) => {
		calls.push(path);
		if (server.down) throw new TypeError("no answer");
		const body = path === "machines" ? structuredClone(server.view) : path.endsWith("/p_handoff222") ? sentFixture(NOW) : undefined;
		return { ok: Boolean(body), status: body ? 200 : 404, body: (body ?? {}) as never };
	};
	const ade = mountAde({
		...NO_PAGES, shell: shell as never, store: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) }, go: () => {},
		embed: async () => () => {}, info: { open: () => false, close() {} }, now: () => NOW, loadRules: async () => assert.fail("no rules page here"), loadMachines: async () => (deps) => mountMachines({ ...deps, now: () => NOW, ask }),
	});
	const draw = (on = true) => ade.draw(on, net, route, { view: "session", ws: "harbor", key: "billing" });
	draw();
	await tick();
	t.after(() => draw(false));
	const all = (s: string) => page.body.querySelectorAll(s), part = (s: string) => { const el = page.body.querySelector(s); assert.ok(el, `Missing ${s}`); return el; };
	const pageText = () => part(".mx-page").textContent;
	const machine = (i: number) => all(".mx-machine")[i]!;
	const names = (i = 0) => machine(i).querySelectorAll(".mx-what").map((x) => x.textContent);
	const press = async (focus: string) => {
		const b = all("button").find((x) => x.dataset.focus === focus && !hiddenIn(x));
		assert.ok(b, `no button ${focus} among ${all("button").map((x) => x.dataset.focus).join(" | ")}`);
		b.focus();
		b.click();
		await tick();
	};
	if (open) (part(".ade-machines").click(), await tick());
	/** The server has another answer: the snapshot's rev says so. */
	const change = async (edit: (v: MachinesView) => void) => {
		edit(server.view);
		server.view.rev++;
		net.machines = count();
		draw();
		await tick();
	};
	return { ade, net, server, calls, draw, all, part, pageText, machine, names, press, change };
}
const has = (text: string, words: string) => assert.ok(text.includes(words), `«${words}» is not in: ${text}`);
const lacks = (text: string, words: string) => assert.ok(!text.includes(words), `«${words}» should not be in: ${text}`);
const DEV = "harborone22222222222222222";

test("遠端機器 is first in the list's foot with the number that runs on all machines, and only while the snapshot counts machines", async (t) => {
	const w = await world(t, { open: false }), foot = () => w.part(".ade-list").children.filter((x) => x.classes.has("ade-set"));
	assert.ok(foot()[0]!.classes.has("ade-machines"));
	assert.equal(w.part(".ade-machines").textContent, `${m.mx_short()} ${w.net.machines!.running}`);
	delete w.net.machines;
	w.draw();
	assert.equal(w.all(".ade-machines").length, 0);
});

test("on a phone it is in 更多 with how many run, and the page has a tile for each machine", async (t) => {
	const w = await world(t, { width: "phone" });
	assert.ok(w.part(".ade-acts").children.includes(w.part(".ade-machines")));
	assert.equal(w.all(".mx-tile").length, 2);
	has(w.all(".mx-tile")[0]!.textContent, "harbor-01");
	has(w.all(".mx-tile")[1]!.textContent, m.mx_running({ n: 2 }));
	has(w.part(".ade-machines").textContent, m.mx_count({ n: w.net.machines!.running }));
	lacks(w.part(".ade-machines").textContent, m.mx_running({ n: w.net.machines!.running }));
});

test("on a phone a piece opened and left again leaves the tile of the machine he was at", async (t) => {
	const w = await world(t, { width: "phone" }), list = w.part(".mx-list"), at = () => w.all(".mx-tile").findIndex((x) => x.hasAttribute("aria-current"));
	assert.equal(at(), 0);
	await w.press(`piece:${DEV}:w_handoff222`); // over the list, which is hidden: nothing in it has a height or a place
	list.dispatchEvent({ type: "scroll" });
	await w.press("up");
	assert.equal(at(), 0);
});

test("the foot of the list holds in the narrowest list: a short name, no word broken, and in English the notices below", async (t) => {
	const w = await world(t), css = readFileSync(new URL("../gui/ade.css", import.meta.url), "utf8");
	has(w.part(".ade-machines").textContent, m.mx_short());
	assert.match(w.part(".ade-machines").getAttribute("aria-label") ?? "", new RegExp(`^${m.mx_title()}`));
	assert.match(css, /\.ade-set, \.ade-list > \.alert-row > button, \.ade-list > \.roster-btn\) \{ white-space: nowrap; \}/);
	assert.match(css, /html\[lang="en"\]\[data-mode="ade"\] \.ade-list > \.alert-row \{ grid-area: 6 \/ 1 \/ auto \/ -1;/);
});

test("work: both machines, their groups, the mixed, away, queued, hidden and more, the sent rows and the events", async (t) => {
	const w = await world(t), one = w.machine(0).textContent;
	for (const words of ["harbor-01", m.mx_online(), m.mx_running({ n: 16 }), m.mx_group_mac(), m.mx_group_other(), m.mx_by_tab({ name: "交辦流程" }), m.mx_by_ticket(), m.mx_by_self(), m.mx_by_hand(), m.mx_by_unknown(), m.mx_by_view(),
		m.mx_queued({ n: 2 }), m.mx_away_more(), m.mx_asking(), m.mx_parts({ n: 6 }), m.mx_more({ n: 3 }), m.mx_hidden({ n: 2 }), m.mx_lost_more(), m.mx_sent_more({ n: 12 }), m.mx_before(), m.mx_refused(), m.mx_sent_waiting(), m.mx_sent_received(), m.mx_sent_ended(), m.mx_ev_gone(), m.mx_ev_visit()]) has(one, words);
	lacks(one, m.mx_may_run());
	has(w.machine(1).textContent, m.mx_running({ n: 2 }));
});

test("a sent thing from before the records cannot be opened; one with a record opens beside the list", async (t) => {
	const w = await world(t);
	assert.equal(w.all(".mx-row").find((x) => x.dataset.focus === `sent:${DEV}:p_before2222`)!.tagName.toLowerCase(), "div");
	await w.press(`sent:${DEV}:p_handoff222`);
	assert.deepEqual(w.calls.at(-1), `machines/${DEV}/sent/p_handoff222`);
	const read = w.part(".mx-read").textContent;
	for (const words of [m.mx_history(), m.mx_sent_received(), "交辦流程"]) has(read, words);
	await w.press(`sent:${DEV}:p_handoff222`).catch(() => {});
	await w.press("x");
	assert.equal(w.part(".mx-read").textContent, "");
	assert.equal(page.focused!.getAttribute("data-focus"), `sent:${DEV}:p_handoff222`);
});

test("a record that cannot be read is said so, not left loading; a press reads it again", async (t) => {
	const w = await world(t);
	w.server.down = true;
	await w.press(`sent:${DEV}:p_handoff222`);
	has(w.part(".mx-read").textContent, m.mx_record_unread());
	lacks(w.part(".mx-read").textContent, m.loading());
	w.server.down = false;
	await w.press("again-record");
	has(w.part(".mx-read").textContent, m.mx_history());
});

test("a piece opened says where it is, who sent it, its helpers, commands and what is on the machine", async (t) => {
	const w = await world(t, { width: "phone" });
	await w.press(`piece:${DEV}:w_handoff222`);
	const read = w.part(".mx-read").textContent;
	for (const words of ["harbor-01", m.mx_who_tab({ name: "交辦流程" }), "harbor-api", "核對長度", "npm test -- handoff", "feat/handoff", "3f2a91c", m.mx_unpushed_n({ n: 1, name: "harbor-01" }), m.mx_dirty_n({ n: 2 }), m.mx_what_sent()]) has(read, words);
	await w.press("up");
	assert.equal(w.part(".mx-read").textContent, "");
	assert.equal(page.focused!.getAttribute("data-focus"), `piece:${DEV}:w_handoff222`);
});

test("Back and Escape close one level at a time", async (t) => {
	const w = await world(t, { width: "phone" });
	await w.press(`piece:${DEV}:w_handoff222`);
	assert.equal(w.ade.escape(), true);
	assert.equal(w.all(".mx-page").length, 1);
	assert.equal(w.part(".mx-read").textContent, "");
	assert.equal(w.ade.escape(), true);
	assert.equal(w.all(".mx-page").length, 0);
	popped();
});

test("連不上: the time of the last list, and the work as it was then", async (t) => {
	const w = await world(t, { state: "lost" }), one = w.machine(0).textContent;
	for (const words of [m.mx_lost(), m.mx_last_list({ time: "05:52" }), m.mx_was_running({ n: 16 }), m.mx_work_then({ time: "05:52" }), m.mx_may_run()]) has(one, words);
	lacks(one, m.mx_online());
});

test("partly: online, and the old team's rows say when their list came", async (t) => {
	const w = await world(t, { state: "partly" });
	has(w.machine(0).textContent, m.mx_as_of({ time: "06:14" }));
	has(w.machine(0).textContent, m.mx_online());
});

test("an old version says what it cannot, and its rows carry no time or facts that nothing says", async (t) => {
	const w = await world(t, { state: "old" }), two = w.machine(1).textContent;
	has(two, m.mx_old());
	has(two, m.ade_word_unknown());
	lacks(two, m.mx_since({ time: "06:40" }));
	await w.press(`piece:harbortwo22222222222222222:5f0c2a9be1d47780`);
	has(w.part(".mx-read").textContent, m.mx_old_facts());
	lacks(w.part(".mx-read").textContent, m.mx_folder());
});

for (const [state, words] of [["no-grant", m.mx_no_grant], ["silent", m.mx_none]] as const) test(`${state}: it says so, claims no number, and still shows what was sent where something was`, async (t) => {
	const w = await world(t, { state }), two = w.machine(1).textContent;
	has(two, words());
	lacks(two, m.mx_no_work());
	lacks(two, m.mx_running({ n: 0 }));
	has(two, m.mx_sent());
});

test("empty: nothing runs and nothing was sent", async (t) => {
	const w = await world(t, { state: "empty" });
	for (const words of [m.mx_empty(), m.mx_empty_unsent().trim(), m.mx_no_work(), m.mx_no_events()]) has(w.pageText(), words);
});

test("no state draws a control: every button opens, folds, closes or reads again", async (t) => {
	for (const state of MACHINE_STATES) {
		const w = await world(t, { state, width: "phone" });
		for (const b of w.all("button").filter((x) => x.closest(".mx-page"))) assert.match(b.dataset.focus ?? b.className, /^(piece:|sent:|events:|tile:|x$|up$|leave$|held$|again|to-|psheet|.*grab)/, `${state}: ${b.textContent}`);
		assert.equal(w.all("input").filter((x) => x.closest(".mx-page")).length, 0, state);
		assert.equal(w.all("[role=switch]").length, 0, state);
		w.ade.escape();
		t.mock.timers.reset();
	}
});

test("text from a machine stays text", async (t) => {
	const view = machinesFixture("work", NOW), bad = `<img src=x onerror=alert(1)>`, one = view.machines[0]!;
	one.label = bad;
	Object.assign(one.rows[0]!, { title: bad, project: bad, helpers: [{ name: bad, state: "working" }], commands: [{ name: bad, since: NOW }], stays: { folder: `javascript:${bad}`, branch: bad, head: bad } });
	one.sent[0]!.title = bad;
	const w = await world(t, { view });
	await w.press(`piece:${DEV}:w_handoff222`);
	has(w.part(".mx-read").textContent, bad);
	assert.equal(w.all("img").length, 0);
	assert.equal(w.all("a").filter((x) => x.closest(".mx-page")).length, 0, "no path is a link");
});

test("a new rev reads the list again and moves no row: what came in waits for his press", async (t) => {
	const w = await world(t), before = w.names();
	assert.equal(w.calls.length, 1);
	w.draw();
	await tick();
	assert.equal(w.calls.length, 1, "the same rev reads nothing");
	await w.change((v) => {
		const one = v.machines[0]!, [first, second] = one.rows;
		one.rows = [{ ...second!, id: "w_new2222222", title: "新來的一件" }, { ...second!, state: { is: "idle" } }, { ...first!, title: first!.title }, ...one.rows.slice(3)];
	});
	assert.equal(w.calls.length, 2);
	assert.deepEqual(w.names(), before);
	has(w.machine(0).textContent, m.mx_off_list());
	const seen: string[] = [], El = w.machine(0).constructor as { prototype: { scrollIntoView(): void } }, was = El.prototype.scrollIntoView;
	El.prototype.scrollIntoView = function (this: HTMLElement) { seen.push(this.dataset.device!); };
	t.after(() => void (El.prototype.scrollIntoView = was));
	await w.press("held");
	has(w.machine(0).textContent, "新來的一件");
	assert.deepEqual(seen, [DEV], "he is taken to the machine it is on");
});

test("when the last piece ends, its row stays where it is: that nothing runs is said at the machine, not above the rows", async (t) => {
	const w = await world(t), before = w.names();
	await w.change((v) => { for (const x of v.machines) Object.assign(x, { rows: [], running: 0 }); });
	assert.deepEqual(w.names(), before);
	has(w.pageText(), m.mx_no_work());
	lacks(w.pageText(), m.mx_empty());
});

test("a read that fails keeps what was read and says from when it is; the next rev or a press reads again", async (t) => {
	const w = await world(t);
	w.server.down = true;
	await w.change(() => {});
	has(w.pageText(), m.mx_stale({ time: "06:40" }));
	has(w.pageText(), "harbor-01");
	w.server.down = false;
	await w.press("again");
	lacks(w.pageText(), m.mx_stale({ time: "06:40" }));
});

const rowOf = (w: Awaited<ReturnType<typeof world>>, id: string) => w.all(".mx-row").find((x) => x.dataset.focus === `piece:${DEV}:${id}`)!;

test("an old version with nothing listed makes no claim about work", async (t) => {
	const view = machinesFixture("old", NOW);
	Object.assign(view.machines[1]!, { rows: [], groups: [], running: 0 });
	const w = await world(t, { view });
	has(w.machine(1).textContent, m.mx_old_only());
	lacks(w.machine(1).textContent, m.mx_no_work());
	await w.change((v) => void (v.machines[1]!.reach = "lost"));
	lacks(w.machine(1).textContent, m.mx_was_running({ n: 0 }));
});

test("a machine that nothing has come from is not said to be connected", async (t) => {
	const view = machinesFixture("silent", NOW);
	view.machines[1]!.reach = "online";
	const w = await world(t, { view });
	has(w.machine(1).textContent, m.mx_none());
	lacks(w.machine(1).textContent, m.mx_online());
});

test("an opened piece says that another team's work is in it, also with one part listed: no single sender stands for all", async (t) => {
	const view = machinesFixture("work", NOW), row = view.machines[0]!.rows.find((r) => r.id === "w_handoff222")!;
	assert.equal(row.parts.length, 1);
	row.partsMore = 2;
	const w = await world(t, { view });
	await w.press(`piece:${DEV}:w_handoff222`);
	has(w.part(".mx-read").textContent, m.mx_also());
	has(w.part(".mx-read").textContent, m.mx_parts_unlisted({ n: 2 }));
});

test("a piece that has left the list shows nobody at work and nothing running, and what is on the machine as last reported", async (t) => {
	const w = await world(t);
	await w.press(`piece:${DEV}:w_handoff222`);
	has(rowOf(w, "w_handoff222").textContent, "+2");
	await w.change((v) => void (v.machines[0]!.rows = v.machines[0]!.rows.filter((r) => r.id !== "w_handoff222")));
	const read = w.part(".mx-read").textContent;
	for (const words of ["核對長度", "npm test -- handoff", m.mx_helpers(), m.mx_commands()]) lacks(read, words);
	for (const words of [m.mx_stays_then(), "feat/handoff"]) has(read, words);
	lacks(rowOf(w, "w_handoff222").textContent, "+2");
});

test("parts with other words for one sender are not said to be from different ones", async (t) => {
	const view = machinesFixture("work", NOW), row = view.machines[0]!.rows.find((r) => r.id === "w_handoff222")!;
	row.mixed = true;
	const w = await world(t, { view });
	lacks(rowOf(w, "w_handoff222").textContent, m.mx_mixed({ names: "" }).trim());
});

test("what comes in pushes no row down: the notices float at the foot, and a scrolled list makes up for what stands above", async (t) => {
	const make = document.createElement;
	let above = 0;
	t.after(() => void (document.createElement = make));
	document.createElement = ((tag: string) => {
		const el = make.call(document, tag) as unknown as El, top = 300 + above; // a row stands where it was drawn
		return Object.defineProperty(el, "offsetTop", { get: () => (el.classes.has("mx-row") ? top : 0) });
	}) as never;
	const w = await world(t), list = w.part(".mx-list"), foot = () => list.children.at(-1)!;
	list.scrollTop = 200;
	above = 40;
	await w.change((v) => void (v.machines[0]!.rows = [{ ...v.machines[0]!.rows[0]!, id: "w_new2222222" }, ...v.machines[0]!.rows]));
	assert.ok(foot().classes.has("mx-float"));
	has(foot().textContent, m.mx_new({ n: 1 }));
	assert.equal(w.machine(0).querySelectorAll(".mx-held").length, 0, "nothing of it stands above a row");
	assert.equal(list.scrollTop, 240);
	w.server.down = true;
	above = 0;
	await w.change(() => {});
	has(foot().textContent, m.mx_stale({ time: "06:40" }));
	assert.equal(list.scrollTop, 200);
	assert.match(readFileSync(new URL("../gui/machines.css", import.meta.url), "utf8"), /\.mx-float \{ position: sticky; bottom: 0;/);
});

test("a running command is told with when it started, which stays true on a page left open", async (t) => {
	const w = await world(t);
	await w.press(`piece:${DEV}:w_handoff222`);
	has(w.part(".mx-read").textContent, m.mx_pair({ a: "npm test -- handoff", b: m.mx_since({ time: "06:36" }) }));
});

test("a sent thing of a machine that cannot be reached says from when its list is", async (t) => {
	const w = await world(t, { state: "lost" });
	await w.press(`sent:${DEV}:p_handoff222`);
	has(w.part(".mx-read").textContent, m.mx_last_list({ time: "05:52" }));
});

test("a read that fails while something is open says so beside it too", async (t) => {
	const w = await world(t, { width: "phone" });
	await w.press(`piece:${DEV}:w_handoff222`);
	w.server.down = true;
	await w.change(() => {});
	has(w.part(".mx-read").textContent, m.mx_stale({ time: "06:40" }));
	w.server.down = false;
	await w.press("again-read");
	lacks(w.part(".mx-read").textContent, m.mx_stale({ time: "06:40" }));
});

test("a group counts the rows that are still on the list", async (t) => {
	const w = await world(t), group = () => w.machine(1).querySelectorAll("h5")[0]!.textContent;
	has(group(), m.mx_count({ n: 1 }));
	await w.change((v) => void (v.machines[1]!.rows = v.machines[1]!.rows.filter((r) => r.id !== "w_webbatch22")));
	has(group(), m.mx_group_mac());
	lacks(group(), m.mx_count({ n: 1 }));
});

test("who sent it, each way", () => {
	assert.equal(senderWords({ is: "view", device: "d", label: "小林" }), m.mx_by_their_view({ name: "小林" }));
	assert.equal(senderWords({ is: "device", device: "d", label: "小林" }, true), "小林");
});
