import assert from "node:assert/strict";
import { test } from "node:test";
import { page, sessionGlobals } from "./fake-dom.ts";
import type { Mark } from "../src/netdata.ts";
import type { Base, Net, PlainPane, Unit } from "../src/contracts/snapshot.ts";
import { type Line, linesOf, mountList, startAt } from "../gui/adelist.ts";
import { learn } from "../gui/agent.ts";
import { m } from "../gui/sentences.ts";
import type { Rest } from "../src/rest.ts";
import { readFileSync } from "node:fs";
import { rulesOf } from "./css-rules.ts";
import { groupUnits as shared } from "../gui/grouping.ts";
import { groupUnits as drawers } from "../gui/drawer.ts";

// ADE's list (docs/specs/2026-12-24-ade.md §4, frame 19): one row for each agent by project, what waits for him loud, the rest quiet, plain terminals last.
sessionGlobals();

const unit = (key: string, mark: Mark = "idle", o: Partial<Unit> = {}): Unit => ({ id: key, key, control: true, name: key, role: "main", mark, subs: [], ...o });
const base = (id: string, units: Unit[], o: Partial<Base> = {}): Base => ({ id, label: id.toUpperCase(), mark: "idle", tower: null, tabs: [{ id: `${id}:t`, label: "t", units }], outposts: [], outside: [], ...o });
const plains = (ws: string, n: number): PlainPane[] => Array.from({ length: n }, (_, i) => ({ id: `${ws}-p${i}`, ws, name: `shell ${i}`, dir: "/work" }));
const known = (net: Net): Net => (learn(net), net);
const none = { flips: new Set<string>(), query: "", at: 0 };
const say = (l: Line) => `${l.sub ? "  " : ""}${l.kind === "project" ? "# " : ""}${l.name}${l.word ? ` [${l.word}]` : ""}${l.fold ? ` ${l.fold}` : ""}${l.here ? " <" : ""}`;

test("the rows: projects in the net's order, one word for a state and none for idle, subagents folded, plain terminals last", () => {
	const net = known({ bases: [
		base("harbor", [unit("billing", "waiting", { subs: [unit("tests", "working", { role: "subagent" })] }), unit("queue", "working"), unit("search"), unit("lead", "commanding"), unit("old", "done"), unit("broken", "error"), unit("odd", "unknown")]),
		base("web", [unit("login")]),
	], plain: [...plains("web", 2), ...plains("harbor", 1)] });
	assert.deepEqual(linesOf(net, none).map(say), [
		"# HARBOR open", "billing [need] shut", "queue [busy]", "search", "lead [busy]", "old [done]", "broken [error]", "odd", "shell 0 [term]",
		"# WEB open", "login", "shell 0 [term]", "shell 1 [term]",
	]);
});

test("folding: a flipped agent shows its subagents, a flipped project only its name, and a fold never hides that somebody inside waits", () => {
	const net = known({ bases: [base("harbor", [unit("billing", "working", { subs: [unit("tests", "waiting", { role: "subagent" }), unit("review", "done", { role: "subagent", ended: true })] })])] });
	const at = (...flips: string[]) => linesOf(net, { ...none, flips: new Set(flips) }).map(say);
	assert.deepEqual(at(), ["# HARBOR open", "billing [need] shut"]);
	assert.deepEqual(at("a:billing"), ["# HARBOR open", "billing [busy] open", "  tests [need]", "  review [done]"]);
	assert.deepEqual(at("p:harbor"), ["# HARBOR [need] shut"]);
});

test("a finished subagent leaves the list two minutes after its end, but not while he is on it, while it waits for him, or when it ended without finishing; a search still finds it", () => {
	const over = (key: string, o: Partial<Unit> = {}) => unit(key, "done", { role: "subagent", ended: true, endedAt: 1000, ...o }), at = (ms: number, o: Partial<Parameters<typeof linesOf>[1]> = {}) => linesOf(net, { ...none, flips: new Set(["a:billing"]), at: 1000 + ms, ...o }).map(say).slice(1);
	const net = known({ bases: [base("harbor", [unit("billing", "idle", { subs: [over("review"), over("killed", { endedAt: undefined, since: 1000 }), over("asks", { mark: "waiting" }), over("later", { endedAt: 1000 + 2 ** 40 })] })])] });
	assert.deepEqual(at(119_999), ["billing open", "  review [done]", "  killed [done]", "  asks [need]", "  later [done]"]);
	assert.deepEqual(at(120_000), ["billing open", "  killed [done]", "  asks [need]", "  later [done]"], "no completion, no time: as before");
	assert.deepEqual(at(120_000, { here: "review" })[1], "  review [done] <");
	assert.deepEqual(at(120_000, { query: "review" }), ["  review [done]"]);
	assert.deepEqual(linesOf(known({ bases: [base("harbor", [unit("solo", "idle", { subs: [over("only")] })])] }), { ...none, at: 121_000 }).map(say), ["# HARBOR open", "solo"], "with none left there is no fold");
});

test("done is news: the word goes once he has opened it, or ten minutes after; the next finish says it again", () => {
	const net = (since: number | undefined, mark: Mark = "done") => known({ bases: [base("harbor", [unit("billing", mark, { since }), unit("queue")])] }), timers: { fn(): void; ms: number }[] = [], was = [globalThis.setTimeout, globalThis.clearTimeout];
	Object.assign(globalThis, { setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }), clearTimeout() {} });
	try {
		let at = 5000;
		const list = mountList({ flips: { get: () => new Set(), flip() {} }, plain() {}, now: () => at }), el = list.el as unknown as typeof page.body, word = () => el.all((x) => x.classes.has("ade-row"))[1]!.querySelector(".ade-word")!.textContent;
		page.body.replaceChildren(el as never);
		list.draw(net(5000), "queue");
		assert.equal(word(), m.ade_word_done());
		const lapse = timers.filter((t) => t.ms === 600_000);
		assert.equal(lapse.length, 1, "one timer for the whole list");
		list.draw(net(5000 + 2 ** 40), "queue");
		assert.ok(timers.at(-1)!.ms < 2 ** 31, "a time further ahead than a timer holds would run at once, again and again");
		list.draw(net(5000), "queue");
		at = 605_000;
		lapse[0]!.fn();
		assert.equal(word(), "", "by time alone, with no snapshot");
		list.draw(net(700_000), "queue");
		at = 700_000;
		assert.equal(word(), m.ade_word_done());
		list.draw(net(700_000), "billing");
		assert.equal(word(), "");
		list.draw(net(700_000), "queue");
		assert.equal(word(), "", "seen once is seen");
		list.draw(net(710_000, "working"), "queue");
		list.draw(net(720_000), "queue");
		assert.equal(word(), m.ade_word_done());
		list.draw(net(undefined), "queue");
		assert.equal(word(), m.ade_word_done(), "a time nobody knows is no reason to hide it");
	} finally {
		[globalThis.setTimeout, globalThis.clearTimeout] = was as [typeof setTimeout, typeof clearTimeout];
	}
});

test("the agent he is on is marked, and a subagent he is on is never folded away", () => {
	const net = known({ bases: [base("harbor", [unit("billing", "working", { subs: [unit("tests", "working", { role: "subagent" })] })])] });
	assert.deepEqual(linesOf(net, { ...none, here: "tests" }).map(say), ["# HARBOR open", "billing [busy] open", "  tests [busy] <"]);
	assert.deepEqual(linesOf(net, { ...none, here: "tests", flips: new Set(["p:harbor"]) }).map(say), ["# HARBOR shut"], "a project he folded stays folded");
});

test("more than three plain terminals are one line until it is opened", () => {
	const net = known({ bases: [base("harbor", [unit("billing")])], plain: plains("harbor", 4) }), tail = (...flips: string[]) => linesOf(net, { ...none, flips: new Set(flips) }).slice(2);
	assert.deepEqual(tail().map((l) => [l.kind, l.fold]), [["plains", "shut"]]);
	assert.match(tail()[0]!.name, /4/);
	assert.equal(tail("t:harbor").length, 5);
});

test("a search goes through folds, by any part of a name, and keeps the project above what it found", () => {
	const net = known({ bases: [base("harbor", [unit("billing", "idle", { subs: [unit("Tests", "idle", { role: "subagent" })] }), unit("queue")]), base("web", [unit("login")])], plain: plains("web", 4) });
	const find = (query: string) => linesOf(net, { ...none, flips: new Set(["p:harbor"]), query }).map((l) => l.name);
	assert.deepEqual(find("test"), ["HARBOR", "Tests"]);
	assert.deepEqual(find("shell 3"), ["WEB", "shell 3"]);
	assert.deepEqual(find("nobody"), []);
});

test("a row leads to its agent, by the agent's own id, and stays the same row after a handover; a subagent's leads to its session", () => {
	const before = known({ bases: [base("harbor", [unit("s1", "working", { subs: [unit("kid", "working", { role: "subagent" })] })])] }), row = (net: Net) => linesOf(net, { ...none, flips: new Set(["a:s1"]) }).find((l) => l.kind === "agent" && !l.sub)!;
	assert.deepEqual([row(before).id, row(before).route], ["a:s1", { view: "agent", agent: "s1" }]);
	assert.deepEqual(linesOf(before, { ...none, flips: new Set(["a:s1"]) }).at(-1)!.route, { view: "session", ws: "harbor", key: "kid" });
	const after = known({ bases: [base("harbor", [unit("s2", "working", { agent: "s1", step: 1, from: "s1" })])] });
	assert.deepEqual([row(after).id, row(after).route], ["a:s1", { view: "agent", agent: "s1" }]);
	assert.equal(linesOf(after, { ...none, here: "s2" })[1]!.here, true);
});

test("during a handover the agent is one row, the session that took over, and the one before it is a line under it until its pane is gone", () => {
	const net = known({ bases: [base("harbor", [unit("h1", "working", { subs: [unit("kid", "working", { role: "subagent" })] }), unit("h2", "idle", { agent: "h1", step: 1, from: "h1" }), unit("queue")])] });
	assert.deepEqual(linesOf(net, none).map(say), ["# HARBOR open", "h2 shut", "  h1 [closing]", "queue"]);
	assert.deepEqual(linesOf(net, { ...none, flips: new Set(["a:h1"]) }).map(say), ["# HARBOR open", "h2 open", "  h1 [closing]", "  kid [busy]", "queue"]);
	assert.equal(new Set(linesOf(net, none).map((l) => l.id)).size, 4, "each row has an id of its own");
});

test("a tower's card for him is the agent's that raised it: its row waits, its successor's after a handover, and the tower's own once that agent is gone", () => {
	const net = (units: Unit[]) => known({ bases: [base("harbor", units, { tower: { name: "tower", mark: "idle", key: "t1", control: true, subs: [], service: { state: "standing", memory: { bossWaits: [{ id: "W1", text: "which port?", at: "2026-12-24T00:00:00Z", card: { from: { name: "billing", role: "main", key: "h1" } } }] } } } as never })] });
	const loud = (n: Net) => linesOf(n, none).filter((l) => l.word === "need").map((l) => l.name);
	assert.deepEqual(loud(net([unit("queue"), unit("h1")])), ["h1"]);
	assert.deepEqual(startAt(net([unit("queue"), unit("h1")]), { at: 0 }), { view: "agent", agent: "h1" }, "one press from the answer");
	assert.deepEqual(loud(net([unit("queue"), unit("h2", "idle", { agent: "h1", step: 1, from: "h1" })])), ["h2"]);
	assert.deepEqual(loud(net([unit("queue")])), ["tower"]);
	const returned = net([unit("h1", "idle", { rest: stopped(6, 1) })]);
	Object.assign(returned.bases[0]!.tower!.service!.memory!.bossWaits[0]!, { returned: "raiser" });
	assert.deepEqual(loud(returned), [], "an old alert cannot reopen a returned card in the list");
});

test("where ADE opens: the agent he was on, else the one that waits, else the first; in a project he asked for, one of its own; nowhere with no agent", () => {
	const net = known({ bases: [base("harbor", [unit("billing"), unit("queue", "waiting")]), base("web", [unit("login")])] }), at = (kept?: string, ws?: string) => startAt(net, { kept, ws, at: 0 });
	assert.deepEqual([at("login"), at("gone"), at()], [{ view: "agent", agent: "login" }, { view: "agent", agent: "queue" }, { view: "agent", agent: "queue" }]);
	assert.deepEqual(at("billing", "web"), { view: "agent", agent: "login" });
	assert.deepEqual(startAt(known({ bases: [base("harbor", [unit("a"), unit("b")])] }), { at: 0 }), { view: "agent", agent: "a" });
	assert.equal(startAt({ bases: [] }, { at: 0 }), undefined);
});

test("the drawer and ADE's list group the net with one function", () => assert.equal(shared, drawers));

const drawn = (net: Net, o: { here?: string; flips?: string[] } = {}) => {
	const flips = new Set(o.flips), said: string[] = [], list = mountList({ flips: { get: () => flips, flip: (id) => void (flips.has(id) ? flips.delete(id) : flips.add(id)) }, plain: (id) => void said.push(id), now: () => 0 });
	page.body.replaceChildren(list.el as never);
	list.draw(net, o.here);
	const el = list.el as unknown as typeof page.body, rows = () => el.all((x) => x.classes.has("ade-row") && !x.classes.has("leaving"));
	return { list, el, said, rows, texts: () => rows().map((r) => r.querySelector(".ade-go")!.textContent) };
};

test("drawn: a long name is whole in its title, a press on the arrow folds, a press on a plain terminal opens it", () => {
	const name = "one long name that no list of 240 pixels can hold", w = drawn(known({ bases: [base("harbor", [unit("billing", "waiting", { name, subs: [unit("tests", "idle", { role: "subagent" })] })])], plain: plains("harbor", 1) }), { here: "billing" });
	const [project, agent, plain] = w.rows();
	assert.equal(agent!.querySelector(".ade-go")!.title, name);
	assert.equal(agent!.querySelector(".ade-go")!.getAttribute("aria-current"), "page");
	assert.equal(agent!.dataset.word, "need");
	agent!.querySelector(".ade-turn")!.click();
	assert.deepEqual(w.texts(), ["HARBOR", name, "tests", "shell 0"]);
	project!.querySelector(".ade-go")!.click();
	assert.deepEqual(w.texts(), ["HARBOR"]);
	plain!.querySelector(".ade-go")!.click();
	assert.deepEqual(w.said, ["harbor-p0"]);
});

test("F003: Enter in the search opens the first agent still in the list, not one on its way out", () => {
	const w = drawn(known({ bases: [base("harbor", [unit("billing", "waiting"), unit("queue")])] })), box = w.el.querySelector(".ade-search")!, went: string[] = [];
	for (const g of w.el.all((x) => x.classes.has("ade-go"))) g.addEventListener("click", () => void went.push(g.textContent));
	const search = (text: string) => (box.type(text), assert.ok(w.el.all((x) => x.classes.has("leaving")).length, "the rows that left are still drawn"), box.bubble("keydown", { key: "Enter" }));
	search("qqueue");
	assert.equal(went.length, 0, "nobody is found, so nobody is opened");
	box.type("queue");
	for (const g of w.rows().map((r) => r.querySelector(".ade-go")!)) g.addEventListener("click", () => void went.push(g.textContent)); // a row drawn anew
	search("queue");
	assert.deepEqual([...new Set(went)], ["queue"]);
});

test("F005: a row's link says the agent's state with its name", () => {
	const w = drawn(known({ bases: [base("harbor", [unit("billing", "waiting"), unit("queue")])] })), name = (g: typeof page.body) => [g.getAttribute("aria-label") ?? g.textContent];
	assert.deepEqual(w.el.all((x) => x.classes.has("ade-go")).flatMap(name).slice(-2), [`billing, ${m.ade_word_need()}`, "queue"]);
});

test("the line at the foot counts the waiting ones under the visible part, and is gone at none", () => {
	const w = drawn(known({ bases: [base("harbor", [unit("a", "waiting"), unit("b"), unit("c", "waiting"), unit("d", "waiting")])] })), rows = w.el.querySelector(".ade-rows")!, below = w.el.querySelector(".ade-below")!;
	w.rows().forEach((r, i) => Object.assign(r, { offsetTop: i * 28, offsetHeight: 28 }));
	rows.clientHeight = 70;
	rows.bubble("scroll", {});
	assert.deepEqual([below.hidden, /2/.test(below.textContent)], [false, true]);
	rows.scrollTop = 200;
	rows.bubble("scroll", {});
	assert.equal(below.hidden, true);
});

test("60 agents in 9 projects: a snapshot that changes one state changes one row", () => {
	const many = (busy: number): Net => known({ bases: Array.from({ length: 9 }, (_, b) => base(`b${b}`, Array.from({ length: b < 6 ? 7 : 6 }, (_, i) => unit(`b${b}u${i}`, b * 7 + i === busy ? "working" : "idle")))) });
	const w = drawn(many(1)), was = w.rows(), words = () => w.rows().map((r) => r.dataset.word ?? "");
	assert.equal(was.length, 69);
	const before = words(), began = performance.now();
	for (let i = 0; i < 100; i++) w.list.draw(many(i % 2 ? 1 : 2), undefined);
	console.log(`60 agents, 9 projects: ${((performance.now() - began) / 100).toFixed(2)} ms for each redraw, in the tests' DOM`);
	w.list.draw(many(2), undefined);
	assert.deepEqual(w.rows().map((r, i) => r === was[i]), was.map(() => true), "no row is built again");
	assert.equal(words().filter((x, i) => x !== before[i]).length, 2);
});

test("a search that finds nobody says so and what to do; the line is gone with the search", () => {
	const w = drawn(known({ bases: [base("harbor", [unit("billing")])] })), box = w.el.querySelector(".ade-search")!, none = w.el.querySelector(".ade-none")!;
	assert.equal(none.hidden, true);
	box.type("zebra");
	assert.deepEqual([none.hidden, none.textContent], [false, m.ade_none()]);
	box.type("bill");
	assert.deepEqual([none.hidden, none.textContent], [true, ""]);
	assert.notEqual(m.ade_none({}, { locale: "en" }), m.ade_none({}, { locale: "zh-TW" }));
});

// Why an agent rests (docs/specs/2026-12-24-ade.md §4, frames 01, 10, 12, 23).
const NOW = new Date(2026, 11, 25, 14, 20).getTime(), MIN = 60_000, stopped = (ago = 6, n = 3): Rest => ({ why: "stopped", end: NOW - ago * MIN, n });
const reads = (net: Net, o: Partial<Parameters<typeof linesOf>[1]> = {}) => linesOf(net, { ...none, at: NOW, ...o }).filter((l) => l.kind !== "project" || l.word).map((l) => [l.name, l.word, l.say, l.full]);

test("a line says why its agent rests, in short and in full; it says nothing for one that just stopped, has nothing open, holds a turn, or whose reason is not known", () => {
	const at = (d: number, h: number) => new Date(2026, 11, d, h).getTime(), monitors: Unit["monitors"] = [{ id: "0", what: "old", status: "done", lines: 0, at: 0 }, { id: "1", what: "CI", status: "running", lines: 0, at: 0 }];
	const cases: [Rest | undefined, Partial<Unit>, string | undefined, string?][] = [
		[stopped(), {}, m.ade_why_stopped(), m.ade_why_stopped_full({ n: "3" })], [{ why: "watch" }, { mark: "commanding", monitors }, m.ade_why_watch(), m.ade_why_watch_full({ what: "CI" })], [{ why: "watch", who: "train-a" }, {}, m.ade_why_watch(), m.ade_why_watch_full({ what: "train-a" })],
		[{ why: "wake", at: at(25, 15) }, {}, m.ade_why_wake({ time: "15:00" }), m.ade_why_wake_full({ time: "15:00" })], [{ why: "wake", at: at(26, 9) }, {}, m.ade_why_wake({ time: m.ade_time_tomorrow({ time: "09:00" }) }), m.ade_why_wake_full({ time: m.ade_time_tomorrow({ time: "09:00" }) })], [{ why: "wake", at: at(28, 8), quota: true }, {}, m.ade_why_wake({ time: "12/28 08:00" }), m.ade_why_quota({ time: "12/28 08:00" })],
		[{ why: "line", who: "box", n: 3 }, {}, m.ade_why_line({ n: "3" }), m.ade_why_line_full({ n: "3", line: "box" })], [{ why: "line", who: "box" }, {}, m.ade_why_queue(), m.ade_why_queue_full({ line: "box" })], [{ why: "wait", who: "api" }, {}, m.ade_why_wait({ who: "api" }), m.ade_why_wait({ who: "api" })], [{ why: "wait" }, {}, m.ade_why_wait_some(), m.ade_why_wait_some()], [{ why: "wait", at: at(25, 16) }, {}, m.ade_why_until({ time: "16:00" }), m.ade_why_until({ time: "16:00" })],
		[stopped(4), {}, undefined], [{ why: "none" }, {}, undefined], [{ why: "using", who: "box" }, {}, undefined], [undefined, {}, undefined],
	];
	const units = cases.map(([rest, o], i) => unit(`u${i}`, "idle", { ...o, ...(rest ? { rest } : {}) }));
	assert.deepEqual(reads(known({ bases: [base("harbor", units)] })), cases.map(([rest, , say, full], i) => [`u${i}`, say === undefined ? undefined : rest!.why === "stopped" ? "stopped" : "rest", say, full]));
});

test("the server's needs-you record survives silent cards, folds, and a working mark", () => {
	const kid = unit("kid", "working", { role: "subagent", rest: { why: "you", answer: "card" } as unknown as Rest });
	const net = known({ bases: [base("acme", [unit("a", "idle", { subs: [kid] })])] });
	for (const flip of ["", "a:a", "p:acme"]) assert.equal(reads(net, { flips: new Set([flip]) }).at(-1)?.[1], "need");
});

test("what waits for him, an error and its own work come before the reason; the reason comes before a finish; a session of an older sb says what it said", () => {
	const word = (mark: Mark, rest?: Rest) => reads(known({ bases: [base("harbor", [unit("a", mark, { ...(rest ? { rest } : {}) })])] }))[0]![1];
	assert.deepEqual([word("waiting", stopped()), word("error", stopped()), word("working", stopped()), word("done", stopped()), word("done", stopped(1)), word("commanding", { why: "none" })], ["need", "error", "busy", "stopped", "done", undefined]);
	assert.deepEqual([word("commanding"), word("idle"), word("done")], ["busy", undefined, "done"]);
});

test("a shut fold says that somebody inside stopped, and who; open, each says its own; a shut project says it too; he comes first", () => {
	const kid = unit("kid", "idle", { role: "subagent", rest: stopped(6, 2) }), top = (o: Partial<Unit> = {}) => unit("top", "commanding", { rest: { why: "wait", who: "kid", key: "kid" }, subs: [kid, unit("other", "working", { role: "subagent" })], ...o }), net = (...units: Unit[]) => known({ bases: [base("harbor", units)] });
	assert.deepEqual(reads(net(top())), [["top", "stopped", m.ade_why_stopped(), m.ade_why_stopped_kid({ name: "kid", n: "2" })]]);
	assert.deepEqual(reads(net(top()), { flips: new Set(["a:top"]) }).map((r) => r.slice(0, 3)), [["top", "rest", m.ade_why_wait({ who: "kid" })], ["kid", "stopped", m.ade_why_stopped()], ["other", "busy", undefined]]);
	assert.equal(reads(net(top({ mark: "working" })))[0]![1], "busy", "its own turn may be about them");
	assert.equal(reads(net(top({ subs: [kid, unit("asks", "waiting", { role: "subagent" })] })))[0]![1], "need");
	assert.deepEqual(reads(net(top()), { flips: new Set(["p:harbor"]) }).map((r) => r.slice(0, 2)), [["HARBOR", "stopped"]]);
	assert.deepEqual(reads(net(top(), unit("x", "waiting")), { flips: new Set(["p:harbor"]) }).map((r) => r.slice(0, 2)), [["HARBOR", "need"]]);
});

test("one that just stopped turns by the page's own timer, and the row's title and label hold the whole reason", () => {
	const timers: { fn(): void; ms: number }[] = [], was = [globalThis.setTimeout, globalThis.clearTimeout];
	Object.assign(globalThis, { setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }), clearTimeout() {} });
	try {
		let at = NOW;
		const list = mountList({ flips: { get: () => new Set(), flip() {} }, plain() {}, now: () => at }), el = list.el as unknown as typeof page.body, row = () => el.all((x) => x.classes.has("ade-row"))[1]!, go = () => row().querySelector(".ade-go")!;
		page.body.replaceChildren(el as never);
		list.draw(known({ bases: [base("harbor", [unit("billing", "idle", { rest: stopped(2) })])] }), undefined);
		assert.deepEqual([row().querySelector(".ade-word")!.textContent, go().title, go().getAttribute("aria-label")], ["", "billing", null]);
		const due = timers.filter((t) => t.ms === 3 * MIN);
		assert.equal(due.length, 1);
		at += 3 * MIN;
		due[0]!.fn();
		const full = m.ade_why_stopped_full({ n: "3" });
		assert.deepEqual([row().querySelector(".ade-word")!.textContent, row().dataset.word, go().title, go().getAttribute("aria-label")], [m.ade_why_stopped(), "stopped", `billing · ${full}`, `billing, ${full}`]);
	} finally {
		[globalThis.setTimeout, globalThis.clearTimeout] = was as [typeof setTimeout, typeof clearTimeout];
	}
});

test("the foot counts those who wait for him, else those that stopped, and only the first is loud", () => {
	const foot = (...units: Unit[]) => {
		const w = drawn(known({ bases: [base("harbor", [unit("a"), unit("b"), ...units])] }), {}), rows = w.el.querySelector(".ade-rows")!, below = w.el.querySelector(".ade-below")!;
		w.rows().forEach((r, i) => Object.assign(r, { offsetTop: i * 28, offsetHeight: 28 }));
		rows.clientHeight = 70;
		rows.bubble("scroll", {});
		return [below.textContent, below.dataset.word];
	};
	const quiet = { rest: { why: "stopped" as const, end: -10 * MIN, n: 1 } };
	assert.deepEqual(foot(unit("c", "idle", quiet), unit("d", "idle", quiet)), [m.ade_below_stopped({ n: "2" }), "stopped"]);
	assert.deepEqual(foot(unit("c", "idle", quiet), unit("d", "waiting")), [m.ade_below({ n: "1" }), "need"]);
	const rules = rulesOf(readFileSync(new URL("../gui/ade.css", import.meta.url), "utf8")).filter((r) => r.parts.some((p) => p.includes('[data-word="stopped"]')));
	assert.ok(rules.length >= 2);
	for (const r of rules) assert.doesNotMatch(r.body, /amber|--err/);
});
