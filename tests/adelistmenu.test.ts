import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import type { Mark } from "../src/netdata.ts";
import type { Base, Net, PlainPane, Unit } from "../src/contracts/snapshot.ts";
import { actsOf } from "../gui/adeacts.ts";
import { wakeAct } from "../gui/adeaway.ts";
import { type Line, linesOf, mountList } from "../gui/adelist.ts";
import { HOLD, holding } from "../gui/ademenu.ts";
import { stateOf, putFacts } from "../gui/adestate.ts";
import { learn } from "../gui/agent.ts";
import { m } from "../gui/sentences.ts";
import { noun } from "../gui/nouns.ts";
import { SLOP } from "../gui/swipe.ts";
import { overwriteGetLocale } from "../gui/paraglide/runtime.js";

// The menu on a row of ADE's list (ademenu.ts, adeacts.ts; docs/specs/2026-12-24-ade.md §4): which acts each kind of row gets, what a long press is, and that the act goes to the row that was pressed.
sessionGlobals();

const unit = (key: string, mark: Mark = "idle", o: Partial<Unit> = {}): Unit => ({ id: key, key, control: true, name: key, role: "main", mark, subs: [], ...o });
const base = (id: string, units: Unit[], o: Partial<Base> = {}): Base => ({ id, label: id.toUpperCase(), mark: "idle", tower: null, tabs: [{ id: `${id}:t`, label: "t", units }], outposts: [], outside: [], ...o });
const plains = (ws: string, n: number): PlainPane[] => Array.from({ length: n }, (_, i) => ({ id: `${ws}-p${i}`, ws, name: `shell ${i}`, dir: "/work" }));
const known = (net: Net): Net => (learn(net), net);
const MIN = 60_000;
const put = (session: string, more: object = {}) => ({ kind: "parked" as const, state: "waits" as const, session, name: session, project: "Harbor", workspace: "harbor", since: 0, why: "the export", until: 90 * MIN, status: "waiting" as const, ...more });
const closed = (session: string) => ({ kind: "closed" as const, session, name: session, project: "Harbor", workspace: "harbor", why: "", at: 0 });

/** What a row of the listing offers, by the row's name. */
function offered(net: Net, name: string, { live = true, flips = [] as string[], query = "" } = {}) {
	const l = linesOf(net, { flips: new Set(flips), query, at: 0 });
	const line = [...l.top, ...l.rows, ...l.rows.flatMap((x) => x.tower ?? [])].find((x) => x.name === name)!;
	assert.ok(line, `no row ${name}`);
	return actsOf(net, line, (s) => wakeAct(net, s, live)).map((a) => a.do);
}

test("an agent: conversation, terminal, facts, its name, its fold where it has subagents, and Quit last, as far as it may", () => {
	const sub = (key: string, o: Partial<Unit> = {}) => unit(key, "working", { role: "subagent", control: false, ...o });
	const net = known({ bases: [base("harbor", [unit("billing", "working", { subs: [sub("tests")] }), unit("solo"), unit("blind", "idle", { control: false })])] });
	assert.deepEqual(offered(net, "billing"), ["talk", "term", "info", "copy", "fold", "quit"]);
	assert.deepEqual(offered(net, "solo"), ["talk", "term", "info", "copy", "quit"], "no subagents, no fold");
	assert.deepEqual(offered(net, "blind"), ["talk", "info", "copy"], "no terminal and no Quit where the header hides them");
});

test("a remote base that lists no close-unit offers no Quit", () => {
	const box = { device: "d", short: "box", label: "box", team: "crew", state: "live" as const, scope: "team" as const, can: ["input"] };
	const net = known({ bases: [base("far", [unit("remote")], { box })] });
	assert.deepEqual(offered(net, "remote"), ["talk", "term", "info", "copy"]);
	assert.deepEqual(offered(net, "FAR"), ["fold", "copy"], "a project of another computer opens no agent here");
});

test("a tower and the head tower: the head has no facts, and is closed by its own Close while it exists", () => {
	const net = known({ bases: [base("harbor", [], { tower: { key: "lead", name: "lead", mark: "idle", control: true, subs: [] } as never })], head: { key: "head-1", name: "head", mark: "idle", state: "live", subs: [] } as never });
	assert.deepEqual(offered(net, `${noun("role_tower")} · HARBOR`), ["talk", "term", "info", "copy", "quit"]);
	const name = linesOf(net, { flips: new Set(), query: "", at: 0 }).rows.find((l) => l.id === "head")!.name;
	assert.deepEqual(offered(net, name), ["talk", "term", "copy", "quit"]);
	const quit = actsOf(net, linesOf(net, { flips: new Set(), query: "", at: 0 }).rows.find((l) => l.id === "head")!, () => undefined).at(-1)!;
	assert.deepEqual([quit.say, quit.data!.close], [m.head_close(), "head"]);
	net.head!.state = "absent" as never;
	assert.deepEqual(offered(net, name), ["talk", "copy"]);
});

test("a subagent: conversation, facts, its name, and Dismiss once it has ended; never Quit", () => {
	const net = known({ bases: [base("harbor", [unit("billing", "working", { subs: [unit("tests", "working", { role: "subagent" }), unit("review", "done", { role: "subagent", ended: true })] })])] });
	const flips = ["a:billing"];
	assert.deepEqual(offered(net, "tests", { flips }), ["talk", "info", "copy"]);
	assert.deepEqual(offered(net, "review", { flips }), ["talk", "info", "copy", "dismiss"]);
	const l = linesOf(net, { flips: new Set(flips), query: "", at: 0 }).rows.find((x) => x.name === "review")!;
	assert.deepEqual(actsOf(net, l, () => undefined).at(-1)!.data, { close: "dismiss", key: "review", name: "review", role: "subagent" });
});

test("plain terminals, projects and the folds", () => {
	const net = known({ bases: [base("harbor", [unit("billing")])], plain: plains("harbor", 4), away: { room: 1, rows: [put("asleep")], needs: [], closed: [closed("gone")] } });
	assert.deepEqual(offered(net, "HARBOR"), ["add", "fold", "copy"]);
	assert.deepEqual(offered(net, "HARBOR", { query: "billing" }), ["add", "copy"], "a search has no folds");
	assert.deepEqual(offered(net, m.ade_terms({ n: "4" })), ["fold"]);
	const flips = [`t:harbor`, "z:away", "z:closed"];
	assert.deepEqual(offered(net, "shell 1", { flips }), ["open", "copy"]);
	assert.deepEqual(offered(net, m.board_away({ count: "1" }), { flips }), ["fold"]);
	assert.deepEqual(offered(net, m.board_away_closed({ count: "1" }), { flips }), ["fold"]);
	const label = linesOf(net, { flips: new Set(flips), query: "", at: 0 }).rows.find((l) => l.kind === "label")!;
	assert.deepEqual(actsOf(net, label, () => undefined), [], "a project's label in the fold is no row");
});

test("關閉 is the last act of an idle terminal, 關閉 N 個空白的 of a project with two or more; a program that starts takes the act and shuts the open menu", async () => {
	const all = plains("harbor", 3), net = (...idle: number[]) => known({ bases: [base("harbor", [unit("billing")])], plain: all.map((p, i): PlainPane => (idle.includes(i) ? { ...p, idle: true } : p)) });
	assert.deepEqual(offered(net(1), "shell 1"), ["open", "copy", "shut"]);
	assert.deepEqual(offered(net(1), "shell 0"), ["open", "copy"]);
	assert.deepEqual(offered(net(1), "HARBOR"), ["add", "fold", "copy"], "one alone closes by its own row");
	assert.deepEqual(offered(net(0, 1), "HARBOR"), ["add", "fold", "copy", "shut"], "with three or fewer there is no line of terminals to stand on");
	assert.deepEqual(offered(known({ bases: [base("harbor", [unit("billing")])], plain: plains("harbor", 4).map((p) => ({ ...p, idle: true as const })) }), m.ade_terms({ n: "4" })), ["fold", "shut"]);
	const w = await drawn(net(0, 1));
	w.context("shell 1");
	assert.deepEqual(w.items(), [m.ade_open(), m.ade_copy_name(), m.close()]);
	w.list.draw(net(0), undefined);
	assert.equal(w.menu(), undefined);
	w.list.draw(net(0, 1), undefined);
	w.context("shell 1");
	w.press(m.close());
	assert.deepEqual(w.said, ["close harbor-p1"]);
	w.context("HARBOR");
	assert.deepEqual(w.items(), [m.ade_new(), m.ade_collapse(), m.ade_copy_name()], "the one under way is left out, and one alone is no bulk");
});

test("put away: it is looked back at, and woken only where the foot's button is on", () => {
	const net = known({ bases: [base("harbor", [unit("billing")])], away: { room: 1, rows: [put("asleep"), put("waking", { status: "wake" })], needs: [put("failed", { state: "failed", status: "failed", error: "gone", command: "pi" })], closed: [closed("gone")] } });
	const flips = ["z:away", "z:closed"];
	assert.deepEqual(offered(net, "asleep", { flips }), ["talk", "copy", "wake"]);
	assert.deepEqual(offered(net, "failed", { flips }), ["talk", "copy", "wake"]);
	assert.deepEqual(offered(net, "waking", { flips }), ["talk", "copy"]);
	assert.deepEqual(offered(net, "asleep", { flips, live: false }), ["talk", "copy"], "the foot's button is off while the stream is down");
	const l = linesOf(net, { flips: new Set(flips), query: "", at: 0 }).rows.find((x) => x.name === "gone")!;
	assert.deepEqual(actsOf(net, l, (x) => wakeAct(net, x, true)).map((a) => [a.do, a.say]), [["talk", m.direct_open()], ["copy", m.ade_copy_name()], ["wake", m.board_away_again()]]);
});

test("a menu is titled by the name the row shows, and 複製名稱 takes the session's whole name", async (t) => {
	const w = await drawn(known({ bases: [base("harbor", [unit("billing", "working", { name: "main · billing" })])] })), copied: string[] = [], was = globalThis.navigator.clipboard;
	Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
	t.after(() => void Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: was }));
	w.context("billing");
	assert.equal(w.menu()!.getAttribute("aria-label"), "billing");
	w.press(m.ade_copy_name());
	assert.deepEqual(copied, ["main · billing"]);
});

test("a long press fires after HOLD ms, and its lifting is swallowed", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let fired = 0;
	const hold = holding(() => (fired++, true));
	hold.down(10, 10, 1);
	hold.move(10 + SLOP, 10, 1); // no more than SLOP
	t.mock.timers.tick(HOLD - 1);
	assert.equal(fired, 0);
	t.mock.timers.tick(1);
	assert.equal(fired, 1);
	assert.equal(hold.move(200, 10, 1), true, "what the finger does after is the menu's");
	assert.equal(hold.up(), true);
	assert.equal(hold.up(), false);
});

test("a long press is called off by a move, a scroll, a second finger and lifting early; a row with no menu takes none", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let fired = 0, takes = true;
	const hold = holding(() => (fired++, takes));
	const run = (off: () => void) => {
		hold.down(10, 10, 1);
		off();
		t.mock.timers.tick(HOLD);
		assert.equal(hold.up(), false);
	};
	run(() => assert.equal(hold.move(10, 10 + SLOP + 1, 1), false));
	run(() => assert.equal(hold.move(10, 10, 2), false));
	run(() => hold.down(50, 50, 2));
	run(() => hold.cancel()); // a scroll
	assert.equal(fired, 0);
	hold.down(10, 10, 1);
	t.mock.timers.tick(HOLD - 1);
	assert.equal(hold.up(), false, "an early lift is a press");
	t.mock.timers.tick(HOLD);
	assert.equal(fired, 0);
	takes = false;
	run(() => {});
	assert.equal(fired, 1);
});

/** The list as the page has it, with what its menu did. The menu is a chunk of its own, which is here a turn after the list mounts. */
async function drawn(net: Net, flips: string[] = []) {
	const said: string[] = [], flipped = new Set(flips), list = mountList({ flips: { get: () => flipped, flip: (id) => void (flipped.has(id) ? flipped.delete(id) : flipped.add(id)) }, plain: (id) => void said.push(`plain ${id}`), show: (what) => void said.push(what), now: () => 0, close: (ids) => (said.push(`close ${ids}`), new Promise(() => {})) });
	page.body.replaceChildren(list.el as never);
	list.draw(net, undefined);
	await new Promise<void>((r) => setImmediate(r));
	const el = list.el as unknown as El;
	const row = (name: string) => el.all((x) => x.classes.has("ade-row")).find((r) => r.querySelector(".ade-go")!.textContent === name)!;
	const context = (name: string, more: object = {}) => {
		let prevented = false;
		row(name).querySelector(".ade-go")!.bubble("contextmenu", { button: 2, clientX: 5, clientY: 5, shiftKey: false, preventDefault: () => void (prevented = true), ...more });
		return prevented;
	};
	const menu = () => page.body.all((x) => x.classes.has("ade-pop") && !x.hidden)[0];
	const items = () => menu()?.all((x) => x.classes.has("ade-item")).map((x) => x.textContent) ?? [];
	const press = (say: string) => menu()!.all((x) => x.classes.has("ade-item")).find((x) => x.textContent === say)!.click();
	return { list, el, said, row, context, menu, items, press };
}

test("a right click opens the menu on the row and marks it; Shift leaves the browser's; a label has none", async () => {
	const w = await drawn(known({ bases: [base("harbor", [unit("billing"), unit("queue")])] }));
	assert.equal(w.row("billing").querySelector(".ade-go")!.getAttribute("aria-haspopup"), "menu");
	assert.equal(w.context("billing", { shiftKey: true }), false);
	assert.equal(w.menu(), undefined);
	assert.equal(w.context("billing"), true);
	assert.equal(w.row("billing").getAttribute("data-menu"), "");
	assert.deepEqual(w.items(), [m.direct_open(), m.terminal(), m.ade_info(), m.ade_copy_name(), m.ade_quit()]);
	assert.equal(w.context("queue"), true);
	assert.equal(w.row("billing").getAttribute("data-menu"), null, "one menu at a time");
});

test("the act goes to the row that was pressed, however the list would reorder; the menu closes when that agent is gone", async () => {
	const first = known({ bases: [base("harbor", [unit("billing"), unit("queue")])] }), w = await drawn(first);
	const went: string[] = [];
	for (const name of ["billing", "queue"]) w.row(name).querySelector(".ade-go")!.addEventListener("click", () => went.push(name));
	w.context("queue");
	const names = () => w.el.all((x) => x.classes.has("ade-row")).map((r) => r.querySelector(".ade-go")!.textContent);
	const before = names();
	w.list.draw(known({ bases: [base("harbor", [unit("queue", "error"), unit("billing")])] }), undefined);
	assert.deepEqual(names(), before, "no row moves under him");
	assert.deepEqual(w.items().length, 5);
	w.press(m.direct_open());
	assert.deepEqual(went, ["queue"]);
	assert.equal(w.menu(), undefined);
	w.context("queue");
	w.list.draw(known({ bases: [base("harbor", [unit("billing")])] }), undefined);
	assert.equal(w.menu(), undefined, "gone");
});

test("what the menu was opened with holds no longer: it closes, so 結束 never names the session before a handover, nor one it may not end now; other news leave it open", async () => {
	const w = await drawn(known({ bases: [base("harbor", [unit("s1"), unit("queue")])] }));
	const end = () => w.menu()?.all((x) => x.classes.has("ade-danger"))[0]?.dataset.key;
	w.context("s1");
	assert.equal(end(), "s1");
	w.list.draw(known({ bases: [base("harbor", [unit("s1", "working", { subs: [unit("kid", "working", { role: "subagent" })] }), unit("queue", "error")])] }), undefined);
	assert.equal(end(), "s1", "a new state, a subagent more: the menu stays");
	w.list.draw(known({ bases: [base("harbor", [unit("s2", "working", { name: "s1", agent: "s1", step: 1, from: "s1" }), unit("queue")])] }), undefined);
	assert.equal(w.menu(), undefined, "another session stands for the agent now");
	w.context("s1");
	assert.equal(end(), "s2");
	w.list.draw(known({ bases: [base("harbor", [unit("s2", "working", { name: "s1", agent: "s1", step: 1, from: "s1", control: false }), unit("queue")])] }), undefined);
	assert.equal(w.menu(), undefined, "its Quit is gone from the page too");
});

test("a small menu stays when the window only grows taller, as when a touch keyboard goes; a new width or a lower window shuts it", async () => {
	const g = globalThis as unknown as { addEventListener?: unknown; innerWidth?: number; innerHeight?: number }, was = [g.addEventListener, g.innerWidth, g.innerHeight] as const, on: (() => void)[] = [];
	try {
		Object.assign(g, { addEventListener: (type: string, run: () => void) => void (type === "resize" && on.push(run)), innerWidth: 900, innerHeight: 400 });
		const w = await drawn(known({ bases: [base("harbor", [unit("billing")])] })), size = (width: number, height: number) => { Object.assign(g, { innerWidth: width, innerHeight: height }); for (const run of on) run(); return Boolean(w.menu()); };
		w.context("billing");
		assert.equal(size(900, 700), true);
		assert.equal(size(800, 700), false);
		w.context("billing");
		assert.equal(size(800, 500), false);
	} finally {
		[g.addEventListener, g.innerWidth, g.innerHeight] = was;
	}
});

test("the menu on a tower's button is its agent's, on the rest of the heading row the project's; 複製名稱 takes the session's name; a handover closes it", async (t) => {
	const towered = (o: Partial<Unit> = {}) => known({ bases: [base("harbor", [unit("billing")], { tower: { name: "tower · Harbor", mark: "idle", key: "t1", control: true, subs: [], ...o } as never })] });
	const w = await drawn(towered()), button = () => w.el.querySelector(".ade-tower")!, copied: string[] = [], was = globalThis.navigator.clipboard;
	Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
	t.after(() => void Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: was }));
	const onButton = () => button().bubble("contextmenu", { button: 2, clientX: 5, clientY: 5, shiftKey: false, preventDefault() {} });
	const end = () => w.menu()?.all((x) => x.classes.has("ade-danger"))[0]?.dataset.key;
	onButton();
	assert.deepEqual(w.items(), [m.direct_open(), m.terminal(), m.ade_info(), m.ade_copy_name(), m.ade_quit()]);
	assert.deepEqual([button().getAttribute("data-menu"), w.row("HARBOR").getAttribute("data-menu"), end()], ["", null, "t1"]);
	w.press(m.ade_copy_name());
	assert.deepEqual(copied, ["tower · Harbor"]);
	const went: string[] = [];
	button().addEventListener("click", () => went.push("tower"));
	onButton();
	w.press(m.direct_open());
	assert.deepEqual(went, ["tower"]);
	w.context("HARBOR");
	assert.deepEqual([w.items(), w.row("HARBOR").getAttribute("data-menu")], [[m.ade_new(), m.ade_collapse(), m.ade_copy_name()], ""]);
	onButton();
	w.list.draw(towered({ key: "t2", agent: "t1", step: 1, from: "t1" }), undefined);
	assert.equal(w.menu(), undefined, "another session stands for the tower now");
	onButton();
	assert.equal(end(), "t2");
});

test("the acts press what the page has: the facts after the row, the fold, the ＋ of the project, Quit by quit.ts's own data", async () => {
	const net = known({ bases: [base("harbor", [unit("billing", "idle", { subs: [unit("tests", "idle", { role: "subagent" })] })])] }), w = await drawn(net);
	w.context("billing");
	w.press(m.ade_info());
	assert.deepEqual(w.said, ["info"]);
	w.context("billing");
	w.press(m.ade_expand());
	assert.ok(w.row("tests"), "unfolded");
	const opened: unknown[] = [];
	w.el.addEventListener("click", (e: { target: El }) => e.target.dataset.open && opened.push([e.target.dataset.open, e.target.dataset.ws]));
	w.context("HARBOR");
	w.press(m.ade_new());
	assert.deepEqual(opened, [["member", "harbor"]]);
	w.context("billing");
	const quit = w.menu()!.all((x) => x.classes.has("ade-item")).at(-1)!;
	assert.deepEqual([quit.textContent, quit.dataset.close, quit.dataset.key, quit.classes.has("ade-danger")], [m.ade_quit(), "unit", "billing", true]);
});

test("the keyboard's menu key and Shift+F10 open it on the focused row", async () => {
	for (const key of [{ key: "ContextMenu" }, { key: "F10", shiftKey: true }]) {
		const w = await drawn(known({ bases: [base("harbor", [unit("billing")])] }));
		const go = w.row("billing").querySelector(".ade-go")!;
		go.focus();
		go.bubble("keydown", key);
		assert.ok(w.menu(), key.key);
		assert.equal(page.activeElement.textContent, m.direct_open(), "focus on the first item");
	}
});

test("an overdue one's late line joins its two sentences by the page's language", () => {
	const late = put("late", { state: "overdue", overdue: 30 * MIN, critical: true });
	for (const [locale, gap] of [["zh-TW", ""], ["en", " "]] as const) {
		overwriteGetLocale(() => locale);
		const told = stateOf(putFacts(late), new Map(), 60 * MIN);
		assert.ok(told.told!.includes(`${gap}${m.board_park_critical()}`) && !(gap === "" && told.told!.includes(` ${m.board_park_critical()}`)), told.told!);
	}
});

test("a row's menu on a phone is the list's: it does not light 更多 in the bar", () => {
	const css = readFileSync(new URL("../gui/ade.css", import.meta.url), "utf8"), lights = css.split("\n").find((l) => l.includes(".roster-sheet[open]") && l.includes(`[data-act="more"]`))!;
	assert.match(lights, /\.ade-sheet:not\(\[hidden\], \.ade-pop, \[data-aside\][,)]/);
});
