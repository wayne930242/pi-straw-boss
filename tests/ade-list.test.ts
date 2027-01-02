import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rulesOf } from "./css-rules.ts";
import { drawHead } from "../gui/adehead.ts";
import { test } from "node:test";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import type { Mark } from "../src/netdata.ts";
import type { Base, Net, PlainPane, Unit } from "../src/contracts/snapshot.ts";
import { type Line, linesOf, mountList, startAt } from "../gui/adelist.ts";
import { putAway, wakeFoot } from "../gui/adeaway.ts";
import { putFacts, stateOf, waitsOf } from "../gui/adestate.ts";
import { barOf, draftOf, joinDraft } from "../gui/composer.ts";
import { shownName } from "../gui/adelimits.ts";
import { learn } from "../gui/agent.ts";
import { whenOf } from "../gui/aderest.ts";
import { sync } from "../gui/render.ts";
import { m } from "../gui/sentences.ts";
import type { Rest } from "../src/rest.ts";
import { groupUnits as shared } from "../gui/grouping.ts";
import { groupUnits as drawers } from "../gui/drawer.ts";
import { settleRests } from "../src/restnet.ts";
import { memorySummary } from "../src/server/towermemory.ts";
import { asksOfNet } from "../src/server/askmirror.ts";
import { noun } from "../gui/nouns.ts";
import { formatRoute } from "../gui/router.ts";

// ADE's list (docs/specs/2026-12-24-ade.md §4, frame 19): one row for each agent by project, what waits for him loud, the rest quiet, plain terminals last.
sessionGlobals();

const unit = (key: string, mark: Mark = "idle", o: Partial<Unit> = {}): Unit => ({ id: key, key, control: true, name: key, role: "main", mark, subs: [], ...o });
const base = (id: string, units: Unit[], o: Partial<Base> = {}): Base => ({ id, label: id.toUpperCase(), mark: "idle", tower: null, tabs: [{ id: `${id}:t`, label: "t", units }], outposts: [], outside: [], ...o });
const plains = (ws: string, n: number): PlainPane[] => Array.from({ length: n }, (_, i) => ({ id: `${ws}-p${i}`, ws, name: `shell ${i}`, dir: "/work" }));
const known = (net: Net): Net => (learn(net), net);
const none = { flips: new Set<string>(), query: "", at: 0 };
const say = (l: Line) => `${l.sub ? "  " : ""}${l.kind === "project" ? "# " : ""}${l.name}${l.state ? ` [${l.state}]` : ""}${l.kind === "project" && l.say ? ` (${l.say})` : ""}${l.fold ? ` ${l.fold}` : ""}${l.here ? " <" : ""}`;
/** An agent at rest with nothing open: 閒著. One with no record is not known. */
const free = { rest: { why: "none" as const } };
const listed = (net: Net, o: Partial<Parameters<typeof linesOf>[1]> = {}) => linesOf(net, { ...none, ...o });
const towerName = (project: string) => `${noun("role_tower")} · ${project}`;
/** The first project's heading row. */
const heading = (net: Net, o: Partial<Parameters<typeof linesOf>[1]> = {}) => listed(net, o).rows.find((l) => l.kind === "project")!;
const every = (net: Net, o: Partial<Parameters<typeof linesOf>[1]> = {}) => ((l) => [...l.top, ...l.rows])(listed(net, o));
const top = (net: Net, o: Partial<Parameters<typeof linesOf>[1]> = {}) => listed(net, o).top.map(say);
const below = (net: Net, o: Partial<Parameters<typeof linesOf>[1]> = {}) => listed(net, o).rows.map(say);
const above = (n: number) => m.ade_above({ n: String(n) });

test("the rows: what needs him on top, then projects in the net's order; every agent says its state; plain terminals last", () => {
	const net = known({ bases: [
		base("harbor", [unit("billing", "waiting", { subs: [unit("tests", "working", { role: "subagent" })] }), unit("queue", "working"), unit("search", "idle", free), unit("lead", "commanding"), unit("old", "done"), unit("broken", "error"), unit("odd", "unknown")]),
		base("web", [unit("login")]),
	], plain: [...plains("web", 2), ...plains("harbor", 1)] });
	assert.deepEqual(top(net), ["billing [need] shut", "broken [error]"]);
	assert.deepEqual(below(net), [
		`# HARBOR (${above(2)}) open`, "queue [busy]", "search [idle]", "lead [busy]", "old [done]", "odd [unknown]", "shell 0 [term]",
		"# WEB open", "login [unknown]", "shell 0 [term]", "shell 1 [term]",
	]);
});

test("in a project his agents come first, then the integrator, the releaser and the trains, each with its subagents; one that needs him stands above all the same", () => {
	const net = known({ bases: [base("harbor", [
		unit("train 1231we", "working", { role: "train" }), unit("ship", "idle", { duty: "releaser", subs: [unit("probe", "working", { role: "subagent" })] }), unit("billing", "idle", { duty: "coordinator" }),
		unit("integ", "idle", { duty: "integrator" }), unit("train 1231gu", "working", { role: "train" }), unit("watch", "idle", { duty: "standing" }), unit("search"),
	])], plain: plains("harbor", 1) });
	const names = (o = {}) => listed(net, o).rows.map((l) => l.name);
	assert.deepEqual(names(), ["HARBOR", "billing", "watch", "search", "integ", "ship", "train 1231we", "train 1231gu", "shell 0"]);
	assert.deepEqual(names({ flips: new Set(["a:ship"]) }).slice(5, 7), ["ship", "probe"]);
	assert.deepEqual(startAt(net, { at: 0 }), { view: "agent", agent: "billing" }, "ADE opens with one of his agents too");
	const held = known({ bases: [base("harbor", [unit("integ", "waiting", { duty: "integrator" }), unit("billing", "working")])] });
	assert.deepEqual(top(held), ["integ [need]"]);
	const both = known({ bases: [base("harbor", [unit("integ", "waiting", { duty: "integrator" }), unit("billing", "waiting")])] });
	assert.deepEqual([top(both), startAt(both, { at: 0 })], [["billing [need]", "integ [need]"], { view: "agent", agent: "billing" }], "both wait: it opens the one the list has first");
});

test("folding: a flipped agent shows its subagents, a flipped project only its name; one that needs him stands above, in no fold", () => {
	const net = known({ bases: [base("harbor", [unit("billing", "working", { subs: [unit("tests", "waiting", { role: "subagent" }), unit("review", "done", { role: "subagent", ended: true })] })])] });
	const at = (...flips: string[]) => below(net, { flips: new Set(flips) });
	assert.deepEqual([top(net), at()], [["tests [need]"], [`# HARBOR (${above(1)}) open`, "billing [busy] shut"]]);
	assert.deepEqual(at("a:billing"), [`# HARBOR (${above(1)}) open`, "billing [busy] open", "  review [done]"]);
	assert.deepEqual(at("p:harbor"), [`# HARBOR (${above(1)}) shut`]);
});

test("a shut agent says how many subagents its fold holds; an open one, a search and one with none say nothing", () => {
	const sub = (key: string, o: Partial<Unit> = {}) => unit(key, "working", { role: "subagent", ...o });
	const net = known({ bases: [base("harbor", [unit("billing", "working", { subs: [sub("api"), sub("ui"), sub("tests", { mark: "waiting" }), sub("old", { ended: true, endedAt: 1 })] }), unit("solo", "working")])] });
	const kids = (o: Partial<Parameters<typeof linesOf>[1]> = {}) => linesOf(net, { flips: new Set(), query: "", at: 200_000, ...o }).rows.filter((l) => l.kind === "agent" && !l.sub).map((l) => [l.name, l.kids]);
	assert.deepEqual(kids(), [["billing", 2], ["solo", undefined]], "the one that waits stands above, the old one has left");
	assert.deepEqual(kids({ flips: new Set(["a:billing"]) }), [["billing", undefined], ["solo", undefined]]);
	assert.deepEqual(kids({ query: "billing" }), [["billing", undefined]]);
	const w = drawn(net, { at: 200_000 }), row = w.rows().find((r) => r.querySelector(".ade-go")!.textContent === "billing")!, note = () => row.querySelector(".ade-kids")!;
	assert.deepEqual([note().textContent, note().title], ["+2", m.ade_kids({ n: "2" })]);
	assert.ok(row.querySelector(".ade-turn")!.getAttribute("aria-label")!.endsWith(m.ade_kids({ n: "2" })), "told with the button that shows them");
	row.querySelector(".ade-turn")!.click();
	assert.equal(note().textContent, "");
});

test("a finished subagent leaves the list two minutes after its end, but not while he is on it, while it waits for him, or when it ended without finishing; a search still finds it", () => {
	const over = (key: string, o: Partial<Unit> = {}) => unit(key, "done", { role: "subagent", ended: true, endedAt: 1000, ...o }), at = (ms: number, o: Partial<Parameters<typeof linesOf>[1]> = {}) => every(net, { flips: new Set(["a:billing"]), at: 1000 + ms, ...o }).map(say).filter((l) => !l.startsWith("#"));
	const net = known({ bases: [base("harbor", [unit("billing", "idle", { ...free, subs: [over("review"), over("killed", { endedAt: undefined, since: 1000 }), over("asks", { mark: "waiting" }), over("later", { endedAt: 1000 + 2 ** 40 })] })])] });
	assert.deepEqual(at(119_999), ["asks [need]", "billing [idle] open", "  review [done]", "  killed [done]", "  later [done]"]);
	assert.deepEqual(at(120_000), ["asks [need]", "billing [idle] open", "  killed [done]", "  later [done]"], "no completion, no time: as before");
	assert.deepEqual(at(120_000, { here: "review" })[2], "  review [done] <");
	assert.deepEqual(at(120_000, { query: "review" }), ["  review [done]"]);
	assert.deepEqual(below(known({ bases: [base("harbor", [unit("solo", "idle", { ...free, subs: [over("only")] })])] }), { at: 121_000 }), ["# HARBOR open", "solo [idle]"], "with none left there is no fold");
});

test("done is news: the word goes once he has opened it, or ten minutes after; the next finish says it again", () => {
	const net = (since: number | undefined, mark: Mark = "done") => known({ bases: [base("harbor", [unit("billing", mark, { since }), unit("queue")])] }), timers: { fn(): void; ms: number }[] = [], was = [globalThis.setTimeout, globalThis.clearTimeout];
	Object.assign(globalThis, { setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }), clearTimeout() {} });
	try {
		let at = 5000;
		const list = mountList({ flips: { get: () => new Set(), flip() {} }, plain() {}, now: () => at }), el = list.el as unknown as typeof page.body, word = () => el.all((x) => x.classes.has("ade-row") && x.dataset.kind === "agent")[0]!.querySelector(".ade-go")!.title.split(" · ")[1];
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
		assert.equal(word(), m.ade_why_none(), "by time alone, with no snapshot");
		list.draw(net(700_000), "queue");
		at = 700_000;
		assert.equal(word(), m.ade_word_done());
		list.draw(net(700_000), "billing");
		assert.equal(word(), m.ade_word_done(), "while he is on it, it stays what it was when he got there");
		list.draw(net(700_000), "queue");
		assert.equal(word(), m.ade_why_none(), "seen once is seen");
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
	assert.deepEqual(below(net, { here: "tests" }), ["# HARBOR open", "billing [busy] shut", "  tests [busy] <"]);
	assert.deepEqual(below(net, { here: "tests", flips: new Set(["p:harbor"]) }), ["# HARBOR shut", "billing [busy]", "  tests [busy] <"], "in a shut project it stands alone, under its agent");
	assert.deepEqual(below(net, { here: "billing", flips: new Set(["p:harbor", "a:billing"]) }), ["# HARBOR shut", "billing [busy] <"]);
	assert.deepEqual(below(net, { here: "else", flips: new Set(["p:harbor"]) }), ["# HARBOR shut"]);
	const shells = known({ bases: [base("harbor", [unit("billing", "working")])], plain: plains("harbor", 5) });
	assert.deepEqual(below(shells, { here: "harbor-p3" }).slice(2).map((l) => l.replace(/ \[term\]/, "")), [`${m.ade_terms({ n: "5" })} shut`, "shell 3 <"], "and a terminal under the line of them");
});

test("more than three plain terminals are one line until it is opened", () => {
	const net = known({ bases: [base("harbor", [unit("billing")])], plain: plains("harbor", 4) }), tail = (...flips: string[]) => listed(net, { flips: new Set(flips) }).rows.slice(2);
	assert.deepEqual(tail().map((l) => [l.kind, l.fold]), [["plains", "shut"]]);
	assert.match(tail()[0]!.name, /4/);
	assert.equal(tail("t:harbor").length, 5);
});

// Names leave out a leading 「main · 」 (the boss's picture, 12/29), and a leading 「tower · 」 is said in the page's words, so a tower never reads as its project or as the main of the same name: what is drawn, never the session's name.
test("a row shows its name without a leading main ·, and a second tower's as 塔台 ·; so does 看下一位; a search finds the whole name, and one that would be empty keeps it", () => {
	const names = ["main · billing", "tower · scout", "main · ", "the main · road"], net = known({ bases: [base("harbor", names.map((name, i) => unit(`u${i}`, i ? "working" : "waiting", { name })))] });
	const next: string[] = [], list = mountList({ flips: { get: () => new Set(), flip() {} }, plain() {}, drawn: (_, l) => next.push(shownName(l!)) });
	page.body.replaceChildren(list.el as never);
	list.draw(net, undefined);
	const all = (list.el as unknown as typeof page.body).all((x) => x.classes.has("ade-go")), go = all[0]!;
	assert.deepEqual(all.map((x) => x.textContent), ["billing", "HARBOR", towerName("scout"), "main · ", "the main · road"]);
	assert.deepEqual([next.at(-1), go.title, go.getAttribute("aria-label")!.split(", ")[0]], ["billing", "billing", "billing"]);
	assert.deepEqual(linesOf(net, { ...none, query: "main · billing" }).top.map((l) => [l.name, shownName(l)]), [["main · billing", "billing"]], "the line keeps the session's name");
	assert.equal(shownName({ name: "tower · HARBOR", called: "boss seat" } as never), "tower · HARBOR", "one the list named itself stays whole");
});

test("a search goes through folds, by any part of a name, and keeps the project above what it found", () => {
	const net = known({ bases: [base("harbor", [unit("billing", "idle", { subs: [unit("Tests", "idle", { role: "subagent" })] }), unit("queue")]), base("web", [unit("login")])], plain: plains("web", 4) });
	const find = (query: string) => every(net, { flips: new Set(["p:harbor"]), query }).map((l) => l.name);
	assert.deepEqual(find("test"), ["HARBOR", "Tests"]);
	assert.deepEqual(find("shell 3"), ["WEB", "shell 3"]);
	assert.deepEqual(find("nobody"), []);
});

test("a row leads to its agent, by the agent's own id, and stays the same row after a handover; a subagent's leads to its session", () => {
	const before = known({ bases: [base("harbor", [unit("s1", "working", { subs: [unit("kid", "working", { role: "subagent" })] })])] }), row = (net: Net) => every(net, { flips: new Set(["a:s1"]) }).find((l) => l.kind === "agent" && !l.sub)!;
	assert.deepEqual([row(before).id, row(before).route], ["a:s1", { view: "agent", agent: "s1" }]);
	assert.deepEqual(every(before, { flips: new Set(["a:s1"]) }).at(-1)!.route, { view: "session", ws: "harbor", key: "kid" });
	const after = known({ bases: [base("harbor", [unit("s2", "working", { agent: "s1", step: 1, from: "s1" })])] });
	assert.deepEqual([row(after).id, row(after).route], ["a:s1", { view: "agent", agent: "s1" }]);
	assert.equal(every(after, { here: "s2" })[1]!.here, true);
});

test("during a handover the agent is one row, the session that took over, and the one before it is a line under it until its pane is gone", () => {
	const net = known({ bases: [base("harbor", [unit("h1", "working", { subs: [unit("kid", "working", { role: "subagent" })] }), unit("h2", "idle", { agent: "h1", step: 1, from: "h1", ...free }), unit("queue", "idle", free)])] });
	assert.deepEqual(below(net), ["# HARBOR open", "h2 [idle] shut", "  h1 [closing]", "queue [idle]"]);
	assert.deepEqual(below(net, { flips: new Set(["a:h1"]) }), ["# HARBOR open", "h2 [idle] open", "  h1 [closing]", "  kid [busy]", "queue [idle]"]);
	assert.equal(new Set(every(net).map((l) => l.id)).size, 4, "each row has an id of its own");
});

test("a tower's card for him is the agent's that raised it: its row waits, its successor's after a handover, and the tower's own once that agent is gone", () => {
	const net = (units: Unit[]) => known({ bases: [base("harbor", units, { tower: { name: "tower", mark: "idle", key: "t1", control: true, subs: [], service: { state: "standing", memory: { bossWaits: [{ id: "W1", text: "which port?", at: "2026-12-24T00:00:00Z", card: { from: { name: "billing", role: "main", key: "h1" } } }] } } } as never })] });
	const loud = (n: Net) => every(n).filter((l) => l.state === "need").map((l) => l.name);
	assert.deepEqual(loud(net([unit("queue"), unit("h1")])), ["h1"]);
	assert.deepEqual(startAt(net([unit("queue"), unit("h1")]), { at: 0 }), { view: "agent", agent: "h1" }, "one press from the answer");
	assert.deepEqual(loud(net([unit("queue"), unit("h2", "idle", { agent: "h1", step: 1, from: "h1" })])), ["h2"]);
	assert.deepEqual(loud(net([unit("queue")])), [towerName("HARBOR")]);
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

test("a fold shuts also while he is on one of its rows, and shows that one alone; where he goes opens and shuts nothing", () => {
	const kid = (key: string) => unit(key, "working", { role: "subagent" }), net = known({ bases: [base("harbor", [unit("billing", "working", { subs: [kid("tests"), kid("docs"), kid("notes")] })])] });
	const w = drawn(net, { here: "tests", flips: ["a:billing"] }), turn = () => w.rows()[1]!.querySelector(".ade-turn")!.click(), count = () => w.rows()[1]!.querySelector(".ade-kids")!.textContent;
	assert.deepEqual([w.texts(), count()], [["HARBOR", "billing", "tests", "docs", "notes"], ""]);
	turn();
	assert.deepEqual([w.texts(), count()], [["HARBOR", "billing", "tests"], "+2"], "the one he reads stays, the others are counted");
	w.list.draw(net, "docs");
	assert.deepEqual(w.texts(), ["HARBOR", "billing", "docs"], "another one in it: that one instead, and it stays shut");
	w.list.draw(net, "billing");
	assert.deepEqual([w.texts(), count()], [["HARBOR", "billing"], "+3"], "none of them");
	turn();
	w.list.draw(net, "tests");
	assert.deepEqual(w.texts(), ["HARBOR", "billing", "tests", "docs", "notes"], "opened, it is open wherever he is");
	const gone = { session: "gone", name: "Old check", workspace: "harbor", project: "harbor", kind: "closed", at: 0 }, away = { needs: [], rows: [], closed: [gone, { ...gone, session: "older", name: "Older check" }], room: 0 } as unknown as Net["away"];
	const z = drawn(known({ bases: [base("harbor", [unit("billing")])], away }), { here: "gone" });
	assert.deepEqual(z.texts().slice(2), [m.board_away_closed({ count: 2 }), "Old check"]);
	z.rows()[2]!.querySelector(".ade-go")!.click();
	assert.deepEqual(z.texts().slice(2), [m.board_away_closed({ count: 2 }), "Old check", "Older check"]);
});

test("the drawer and ADE's list group the net with one function", () => assert.equal(shared, drawers));

const drawn = (net: Net, o: { here?: string; flips?: string[]; at?: number } = {}) => {
	const flips = new Set(o.flips), said: string[] = [], list = mountList({ flips: { get: () => flips, flip: (id) => void (flips.has(id) ? flips.delete(id) : flips.add(id)) }, plain: (id) => void said.push(id), now: () => o.at ?? 0 });
	page.body.replaceChildren(list.el as never);
	list.draw(net, o.here);
	const el = list.el as unknown as typeof page.body, rows = () => el.all((x) => x.classes.has("ade-row") && !x.classes.has("leaving"));
	return { list, el, said, rows, texts: () => rows().map((r) => r.querySelector(".ade-go")!.textContent) };
};

test("drawn: a long name is whole in its title, a press on the arrow folds, a press on a plain terminal opens it", () => {
	const name = "one long name that no list of 300 pixels can hold", w = drawn(known({ bases: [base("harbor", [unit("billing", "waiting", { name, subs: [unit("tests", "idle", { role: "subagent", ...free })] })])], plain: plains("harbor", 1) }), { here: "billing" });
	const [agent, project, plain] = w.rows();
	assert.equal(agent!.querySelector(".ade-go")!.title, name);
	assert.equal(agent!.querySelector(".ade-go")!.getAttribute("aria-current"), "page");
	assert.equal(agent!.dataset.word, "need");
	agent!.querySelector(".ade-turn")!.click();
	assert.deepEqual(w.texts(), [name, "tests", "HARBOR", "shell 0"], "a fold goes with its agent, under it");
	project!.querySelector(".ade-go")!.click();
	assert.deepEqual(w.texts(), [name, "tests", "HARBOR"]);
	w.rows()[2]!.querySelector(".ade-go")!.click();
	w.rows().at(-1)!.querySelector(".ade-go")!.click();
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

test("F005: a row's link says the agent's state with its name; the icon is hidden from a reader", () => {
	const w = drawn(known({ bases: [base("harbor", [unit("billing", "waiting"), unit("queue", "idle", free)])] })), link = (name: string) => w.el.all((x) => x.classes.has("ade-go") && x.textContent === name)[0]!;
	assert.deepEqual(["billing", "queue"].map((n) => link(n).getAttribute("aria-label")), [`billing, ${m.ade_word_need()}`, `queue, ${m.ade_why_none()}`]);
	for (const row of w.rows().filter((r) => r.dataset.kind === "agent")) assert.equal(row.querySelector(".ade-ico")!.getAttribute("aria-hidden"), "true");
	assert.deepEqual(w.rows().filter((r) => r.dataset.kind === "agent").map((r) => r.querySelector(".ade-ico")!.dataset.icon), ["need", "idle"]);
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
const reads = (net: Net, o: Partial<Parameters<typeof linesOf>[1]> = {}) => every(net, { at: NOW, ...o }).filter((l) => l.kind !== "project").map((l) => [l.name, l.state, l.say, l.full] as const);
/** What each unit is said to be, in its header and in full. */
const told = (units: Unit[]) => Object.fromEntries(units.map((u) => [u.key, ((t) => [t.state, t.say, t.full])(stateOf(u, new Map(), NOW))]));
const by = (net: Net, o: Partial<Parameters<typeof linesOf>[1]> = {}) => Object.fromEntries(reads(net, o).map((r) => [r[0], r.slice(1)]));

test("a line says why its agent rests, in short and in full; at rest with nothing open it says 閒著, and a reason nobody knows never reads so", () => {
	const at = (d: number, h: number) => new Date(2026, 11, d, h).getTime(), monitors: Unit["monitors"] = [{ id: "0", what: "old", status: "done", lines: 0, at: 0 }, { id: "1", what: "CI", status: "running", lines: 0, at: 0 }];
	const cases: [Rest | undefined, Partial<Unit>, string, string, string?][] = [
		[stopped(), {}, "stopped", m.ade_why_stopped(), m.ade_why_stopped_full({ n: "3" })], [{ why: "watch" }, { mark: "commanding", monitors }, "watch", m.ade_why_watch(), m.ade_why_watch_full({ what: "CI" })], [{ why: "watch", who: "train-a" }, {}, "watch", m.ade_why_watch(), m.ade_why_watch_full({ what: "train-a" })],
		[{ why: "wake", at: at(25, 15) }, {}, "wake", m.ade_why_wake({ time: "15:00" }), m.ade_why_wake_full({ time: "15:00" })], [{ why: "wake", at: at(26, 9) }, {}, "wake", m.ade_why_wake({ time: m.ade_time_tomorrow({ time: "09:00" }) }), m.ade_why_wake_full({ time: m.ade_time_tomorrow({ time: "09:00" }) })], [{ why: "wake", at: at(28, 8), quota: true }, {}, "wake", m.ade_why_wake({ time: "12/28 08:00" }), m.ade_why_quota({ time: "12/28 08:00" })],
		[{ why: "line", who: "box", n: 3 }, {}, "line", m.ade_why_line({ n: "3" }), m.ade_why_line_full({ n: "3", line: "box" })], [{ why: "line", who: "box" }, {}, "line", m.ade_why_queue(), m.ade_why_queue_full({ line: "box" })], [{ why: "wait", who: "api" }, {}, "wait", m.ade_why_wait({ who: "api" }), m.ade_why_wait({ who: "api" })], [{ why: "wait" }, {}, "wait", m.ade_why_wait_some(), m.ade_why_wait_some()], [{ why: "wait", at: at(25, 16) }, {}, "wait", m.ade_why_until({ time: "16:00" }), m.ade_why_until({ time: "16:00" })],
		[{ why: "using", who: "box" }, {}, "line", m.ade_why_using()],
		[stopped(4), {}, "idle", m.ade_why_none()], [{ why: "none" }, {}, "idle", m.ade_why_none()],
		[undefined, {}, "unknown", m.ade_word_unknown()], [{ why: "lapsed" }, {}, "unknown", m.ade_word_unknown()], [{ why: "inherited" }, {}, "unknown", m.ade_word_unknown()], [{ why: "memory" }, {}, "unknown", m.ade_word_unknown()], [undefined, { mark: "unknown" }, "unknown", m.ade_word_unknown()],
	];
	const units = cases.map(([rest, o], i) => unit(`u${i}`, "idle", { ...o, ...(rest ? { rest } : {}) }));
	const got = told(units);
	assert.deepEqual(cases.map((_, i) => got[`u${i}`]!.slice(0, 2)), cases.map(([, , state, said]) => [state, said]));
	assert.deepEqual(cases.map((c, i) => (c[4] === undefined ? undefined : got[`u${i}`]![2])), cases.map((c) => c[4]));
});

test("a row under a project shows its icon and only what no icon says: a time, a place in a queue; the word is its title and its link's name", () => {
	const at = new Date(2026, 11, 25, 15).getTime();
	const cases: [string, Partial<Unit>, string, string][] = [
		["a", { rest: { why: "wake", at } }, "15:00", m.ade_why_wake_full({ time: "15:00" })], ["b", { rest: { why: "line", who: "box", n: 4 } }, m.ade_badge_place({ n: "4" }), m.ade_why_line_full({ n: "4", line: "box" })], ["c", { rest: { why: "wait", at } }, "15:00", m.ade_why_until({ time: "15:00" })],
		["d", { rest: { why: "wait", who: "the vendor" } }, "", m.ade_why_wait({ who: "the vendor" })], ["e", { rest: { why: "none" } }, "", m.ade_why_none()], ["f", { mark: "working" }, "", m.ade_word_busy()], ["g", { rest: { why: "line", who: "box" } }, "", m.ade_why_queue_full({ line: "box" })],
	];
	const w = drawn(known({ bases: [base("harbor", cases.map(([key, o]) => unit(key, "idle", o)))] }), { at: NOW }), rows = w.rows().slice(1);
	assert.deepEqual(rows.map((r) => [r.querySelector(".ade-go")!.textContent, r.querySelector(".ade-word")!.textContent, r.querySelector(".ade-go")!.title, r.querySelector(".ade-go")!.getAttribute("aria-label")]), cases.map(([key, , badge, word]) => [key, badge, `${key} · ${word}`, `${key}, ${word}`]));
});

test("one that waits for its subagents says so, and names which only in full; another agent's name is said", () => {
	const got = told([unit("a", "commanding", { rest: { why: "wait", who: "core-check", key: "kid" }, subs: [unit("kid", "working", { role: "subagent", name: "core-check" })] }), unit("b", "idle", { rest: { why: "wait", who: "a", key: "a" } })]);
	assert.deepEqual([got.a, got.b], [["wait", m.ade_why_kid(), m.ade_why_kid_full({ who: "core-check" })], ["wait", m.ade_why_wait({ who: "a" }), m.ade_why_wait({ who: "a" })]]);
});

test("one whose reason nobody knows says how many todos it has left, and in full what it wrote it is at; with none left, that the state is not known", () => {
	const todo = { done: 39, total: 44, now: "waits for 09:30" };
	const got = told([unit("a", "idle", { todo }), unit("b", "idle", { todo: { done: 2, total: 2 } }), unit("c", "idle", { todo, rest: { why: "inherited" } }), unit("d", "unknown", { todo })]), left = ["unknown", m.ade_left({ n: "5" }), [m.ade_why_unknown(), m.ade_left({ n: "5" }), "waits for 09:30"].join(" · ")];
	assert.deepEqual([got.a, got.b![1], got.c, got.d![1]], [left, m.ade_word_unknown(), left, m.ade_word_unknown()]);
});

test("the server's needs-you record survives silent cards, folds, and a working mark", () => {
	const kid = unit("kid", "working", { role: "subagent", rest: { why: "you", answer: "card" } as unknown as Rest });
	const net = known({ bases: [base("acme", [unit("a", "idle", { subs: [kid] })])] });
	for (const flip of ["", "a:a", "p:acme"]) assert.equal(by(net, { flips: new Set([flip]) }).kid![0], "need");
});

test("what waits for him, an error and its own work come before the reason; the reason comes before a finish; a session of an older sb says what it can", () => {
	const word = (mark: Mark, rest?: Rest) => reads(known({ bases: [base("harbor", [unit("a", mark, { ...(rest ? { rest } : {}) })])] }))[0]![1];
	assert.deepEqual([word("waiting", stopped()), word("error", stopped()), word("working", stopped()), word("done", stopped()), word("done", stopped(1)), word("commanding", { why: "none" })], ["need", "error", "busy", "stopped", "done", "idle"]);
	assert.deepEqual([word("commanding"), word("idle"), word("done")], ["busy", "unknown", "done"]);
	const tower = known({ bases: [base("harbor", [], { tower: { name: "tower", mark: "idle", key: "t9", control: true, subs: [] } })] });
	assert.equal(heading(tower).tower!.state, "idle", "no server gives a tower a reason: its mark says all there is");
});

// 要你處理 (frames 02 and 08): 等你, then 出錯, then 停住了, the longest wait first in each.
const asks = (question: string) => ({ callId: "c", tool: "ask_user_question", ask: { question, options: [], multiple: false, freeform: true } });
const mixed = () => known({ bases: [
	base("harbor", [unit("new-ask", "waiting", { since: NOW - 6 * MIN, pending: asks("Which port?") }), unit("halted", "idle", { rest: stopped(14, 3) }), unit("broke", "error", { since: NOW - 3 * MIN }), unit("busy", "working")]),
	base("web", [unit("old-ask", "waiting", { since: NOW - 21 * MIN, pending: { callId: "d", tool: "ask_user_question", asks: [asks("Delete the 17?").ask, asks("and?").ask] } }), unit("longer-halted", "done", { rest: stopped(90, 1) })]),
] });

test("要你處理: what needs him, by kind and then the longest wait; each says what it asks or can go on with; an error says its word only; the project says how many are above", () => {
	const l = listed(mixed(), { at: NOW });
	assert.deepEqual(l.top.map((r) => [r.name, r.state, r.told, r.since]), [
		["old-ask", "need", "Delete the 17?", NOW - 21 * MIN], ["new-ask", "need", "Which port?", NOW - 6 * MIN], ["broke", "error", undefined, NOW - 3 * MIN],
		["longer-halted", "stopped", m.ade_can_go({ n: "1" }), NOW - 90 * MIN], ["halted", "stopped", m.ade_can_go({ n: "3" }), NOW - 14 * MIN],
	]);
	assert.equal(l.need, 5);
	assert.ok(l.rows.every((r) => r.since === undefined), "only the group says how long, so a minute that passes writes no other row");
	assert.deepEqual(l.rows.map(say), [`# HARBOR (${above(3)}) open`, "busy [busy]", `# WEB (${above(2)}) open`], "a row is there once, and a project whose agents are all above keeps its head");
	assert.deepEqual(every(mixed(), { at: NOW, query: "halted" }).map((r) => r.name), ["longer-halted", "halted"], "a search looks through the group");
	assert.deepEqual(every(mixed(), { at: NOW, query: "busy" }).map((r) => r.name), ["HARBOR", "busy"], "and through the projects");
});

test("要你處理 shows five and counts the rest; the one he is on is shown wherever it stands", () => {
	const net = known({ bases: [base("harbor", Array.from({ length: 8 }, (_, i) => unit(`a${i}`, "waiting", { since: i + 1 })))] });
	const names = (o: Partial<Parameters<typeof linesOf>[1]> = {}) => listed(net, o).top.map((r) => r.name);
	assert.deepEqual([names(), listed(net).more, listed(net).need], [["a0", "a1", "a2", "a3", "a4"], 3, 8]);
	assert.deepEqual([names({ here: "a6" }), listed(net, { here: "a6" }).more], [["a0", "a1", "a2", "a3", "a4", "a6"], 2]);
	assert.deepEqual([names({ all: true }).length, listed(net, { all: true }).more], [8, 0]);
	assert.equal(names({ query: "a" }).length, 8, "a search shows all it finds");
});

test("drawn: the group's title counts, its rows say what and how long, the rest opens on a press, and with nobody it is one line in the same place", () => {
	const w = drawn(mixed(), { at: NOW }), box = w.el.querySelector(".ade-needs")!, row = (name: string) => w.rows().find((r) => r.querySelector(".ade-go")!.textContent === name)!;
	assert.ok(box.querySelector(".ade-needs-head")!.textContent.startsWith(m.ade_needs()));
	assert.equal(box.querySelector(".ade-needs-count")!.textContent, "5");
	const old = row("old-ask");
	assert.deepEqual([old.querySelector(".ade-word")!.textContent, old.querySelector(".ade-told")!.textContent, old.querySelector(".ade-time")!.textContent], [m.ade_word_need(), "Delete the 17?", m.ade_short_minutes({ n: "21" })]);
	assert.equal(row("longer-halted").querySelector(".ade-time")!.textContent, m.ade_short_hours({ n: "1" }));
	assert.equal(row("old-ask").querySelector(".ade-go")!.getAttribute("aria-label"), `old-ask, ${m.ade_word_need()} · Delete the 17?`);
	assert.deepEqual([box.querySelector(".ade-needs-none")!.hidden, box.querySelector(".ade-needs-more")!.hidden], [true, true]);
	const many = known({ bases: [base("harbor", Array.from({ length: 7 }, (_, i) => unit(`a${i}`, "waiting")))] });
	w.list.draw(many, undefined);
	const more = box.querySelector(".ade-needs-more")!;
	assert.deepEqual([more.hidden, more.textContent, w.texts().length], [false, m.ade_needs_more({ n: "2" }), 6]);
	more.click();
	assert.deepEqual([more.textContent, more.getAttribute("aria-expanded"), w.texts().length], [m.ade_needs_less(), "true", 8]);
	w.list.draw(known({ bases: [base("harbor", [unit("a", "working")])] }), undefined);
	assert.deepEqual([box.querySelector(".ade-needs-none")!.hidden, box.querySelector(".ade-needs-none")!.textContent, box.querySelector(".ade-needs-head")!.hidden, more.hidden], [false, m.ade_needs_none(), true, true]);
});

test("no row moves under him: while the pointer or the keyboard is in the list, order and group wait and the words go on; on leaving, it catches up", async () => {
	const net = (b: Mark, since = 2) => known({ bases: [base("harbor", [unit("a", "waiting", { since }), unit("b", b, { since: 1 }), unit("c", "working")])] });
	const w = drawn(net("working"), { at: 10 * MIN }), tick = () => new Promise((r) => setTimeout(r, 1));
	const where = () => [w.el.querySelector(".ade-top")!, w.el.querySelector(".ade-rows")!].map((box) => box.all((x) => x.classes.has("ade-row") && !x.classes.has("leaving") && x.dataset.kind === "agent").map((r) => `${r.querySelector(".ade-go")!.textContent} ${r.dataset.word}`));
	assert.deepEqual(where(), [["a need"], ["b busy", "c busy"]]);
	const enter = () => w.el.dispatchEvent({ type: "pointerenter" }), leave = () => w.el.dispatchEvent({ type: "pointerleave" });
	enter();
	w.list.draw(net("waiting"), undefined);
	assert.deepEqual(where(), [["a need"], ["b need", "c busy"]], "b says it, and stays where it is");
	leave();
	assert.deepEqual(where(), [["b need", "a need"], ["c busy"]]);
	const link = w.el.all((x) => x.classes.has("ade-go") && x.textContent === "c")[0]!;
	link.focus();
	w.list.draw(net("working"), undefined);
	assert.deepEqual(where(), [["b busy", "a need"], ["c busy"]]);
	link.blur();
	await tick();
	assert.deepEqual(where(), [["a need"], ["b busy", "c busy"]]);
	link.focusVisible = false; // a press of the mouse, not the keyboard
	link.focus();
	w.list.draw(net("waiting"), undefined);
	assert.deepEqual(where(), [["b need", "a need"], ["c busy"]], "a focus that a click left holds nothing");
	link.blur();
});

test("his own press applies at once, also while the pointer is there", () => {
	const net = known({ bases: [base("harbor", [unit("billing", "working", { subs: [unit("tests", "working", { role: "subagent" })] })])] }), w = drawn(net);
	w.el.dispatchEvent({ type: "pointerenter" });
	w.rows()[1]!.querySelector(".ade-turn")!.click();
	assert.deepEqual(w.texts(), ["HARBOR", "billing", "tests"]);
});

test("he goes on from a row that a shut fold showed for him alone: it keeps its place while the pointer is there, and only the new one is marked", () => {
	const net = known({ bases: [base("harbor", [unit("billing"), unit("tests")]), base("web", [unit("login")])] }), w = drawn(net, { here: "tests", flips: ["p:harbor"] });
	const marked = () => w.rows().filter((r) => r.querySelector(".ade-go")!.getAttribute("aria-current") === "page").map((r) => r.querySelector(".ade-go")!.textContent);
	assert.deepEqual([w.texts(), marked()], [["HARBOR", "tests", "WEB", "login"], ["tests"]]);
	w.el.dispatchEvent({ type: "pointerenter" });
	w.list.draw(net, "login");
	assert.deepEqual([w.texts(), marked()], [["HARBOR", "tests", "WEB", "login"], ["login"]]);
	w.el.dispatchEvent({ type: "pointerleave" });
	assert.deepEqual([w.texts(), marked()], [["HARBOR", "WEB", "login"], ["login"]]);
});

test("the open agent's row is scrolled into view when the agent changes, not with every snapshot", () => {
	const net = () => known({ bases: [base("harbor", [unit("a"), unit("b")])] }), w = drawn(net()), seen: string[] = [];
	const spy = () => { for (const r of w.rows()) r.scrollIntoView = () => void seen.push(r.querySelector(".ade-go")!.textContent); };
	spy();
	w.list.draw(net(), "a");
	w.list.draw(net(), "a");
	w.list.draw(net(), "b");
	w.list.draw(net(), "b");
	assert.deepEqual(seen, ["a", "b"]);
});

test("a shut fold says its agent's own state: a subagent that stopped stands above by itself", () => {
	const kid = unit("kid", "idle", { role: "subagent", rest: stopped(6, 2) }), net = known({ bases: [base("harbor", [unit("top", "commanding", { rest: { why: "wait", who: "kid", key: "kid" }, subs: [kid, unit("other", "working", { role: "subagent" })] })])] });
	assert.deepEqual(listed(net, { at: NOW }).top.map(say), ["kid [stopped]"]);
	assert.deepEqual(below(net, { at: NOW, flips: new Set(["a:top"]) }), [`# HARBOR (${above(1)}) open`, "top [wait] open", "  other [busy]"]);
});

test("a stop he has taken note of leaves 要你處理, its count and 看下一位 for its project, quiet; the next stop is back", () => {
	const u = unit("halted", "idle", { rest: stopped(14, 3) }), kid = unit("kid", "idle", { role: "subagent", rest: stopped(20, 2) }), net = known({ bases: [base("harbor", [u, unit("top", "commanding", { rest: { why: "wait", who: "kid", key: "kid" }, subs: [kid] })])] });
	assert.deepEqual([listed(net, { at: NOW }).top.map(say), listed(net, { at: NOW }).need], [["kid [stopped]", "halted [stopped]"], 2]);
	localStorage.setItem("sb.ade.stops", `halted/${u.rest!.end} kid/${kid.rest!.end}`);
	try {
		const got = listed(net, { at: NOW }), row = got.rows.find((l) => l.name === "halted")!;
		assert.deepEqual([got.top, got.need, row.state, row.say, row.full], [[], 0, "idle", undefined, m.ade_why_stopped_full({ n: "3" })]);
		const told = stateOf(u, waitsOf(net, NOW), NOW);
		assert.deepEqual([told.state, told.say, told.since], ["idle", m.ade_why_stopped(), u.rest!.end], "the header says the word, in grey");
		const back = known({ bases: [base("harbor", [unit("halted", "idle", { rest: { ...u.rest!, end: u.rest!.end! - 340 } })])] });
		assert.deepEqual(listed(back, { at: NOW }).top, [], "F001: after a reload the same stop is dated by its last message, a little earlier");
		const next = known({ bases: [base("harbor", [unit("halted", "idle", { rest: stopped(6, 3) })])] });
		assert.deepEqual(listed(next, { at: NOW }).top.map(say), ["halted [stopped]"]);
	} finally {
		localStorage.removeItem("sb.ade.stops");
	}
});

test("one that just stopped turns by the page's own timer, and the row's title and label hold the whole reason", () => {
	const timers: { fn(): void; ms: number }[] = [], was = [globalThis.setTimeout, globalThis.clearTimeout];
	Object.assign(globalThis, { setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }), clearTimeout() {} });
	try {
		let at = NOW;
		const list = mountList({ flips: { get: () => new Set(), flip() {} }, plain() {}, now: () => at }), el = list.el as unknown as typeof page.body, row = () => el.all((x) => x.classes.has("ade-row") && !x.classes.has("leaving") && x.dataset.kind === "agent")[0]!, go = () => row().querySelector(".ade-go")!;
		page.body.replaceChildren(el as never);
		list.draw(known({ bases: [base("harbor", [unit("billing", "idle", { rest: stopped(2) })])] }), undefined);
		assert.deepEqual([row().querySelector(".ade-word")!.textContent, go().title, go().getAttribute("aria-label")], ["", `billing · ${m.ade_why_none()}`, `billing, ${m.ade_why_none()}`]);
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


test("one that finished says 完成 in the list and in its header while he is on it, past ten minutes too, and neither does once he has left it", () => {
	const net = known({ bases: [base("harbor", [unit("fin", "done", { since: 5000 }), unit("queue")])] }), head = new El("div");
	head.append(new El("h2"), new El("p"));
	let at = 6000;
	const list = mountList({ flips: { get: () => new Set(), flip() {} }, plain() {}, now: () => at }), el = list.el as unknown as typeof page.body;
	const row = () => el.all((x) => x.classes.has("ade-row") && x.querySelector(".ade-go")!.textContent === "fin")[0]!.querySelector(".ade-go")!.title.split(" · ")[1];
	const header = () => (drawHead(head as never, net, net.bases[0]!.tabs[0]!.units[0]!, { info() {}, error() {}, now: () => at }), head.querySelector(".ade-is b")!.textContent);
	const show = (on: string) => (on === "fin" ? [header(), (list.draw(net, on), row())] : [(list.draw(net, on), row())]);
	page.body.replaceChildren(el as never);
	assert.deepEqual(show("fin"), [m.ade_word_done(), m.ade_word_done()], "the header is drawn before the list (main.ts)");
	at += 20 * MIN;
	assert.deepEqual(show("fin"), [m.ade_word_done(), m.ade_word_done()]);
	assert.deepEqual(show("queue"), [m.ade_why_none()]);
	assert.deepEqual(show("fin"), [m.ade_why_none(), m.ade_why_none()], "back on it, the news is gone");
});

// The conversation's header (frames 02 and 08).
test("the header says the list's state and how long; a stop's and an error's pill are buttons to what he can do", () => {
	const head = new El("div"), pressed: string[] = [];
	head.append(new El("h2"), new El("p"));
	const acts = { info: () => void pressed.push("info"), error: () => void pressed.push("error"), now: () => NOW };
	const show = (mark: Mark, o: Partial<Unit> = {}) => {
		const u = unit("a", mark, o), net = known({ bases: [base("harbor", [u])] });
		drawHead(head as never, net, u, acts);
		const is = head.querySelector(".ade-is")!, span = head.querySelector(".ade-for")!;
		return [is.tagName.toUpperCase(), is.dataset.state, is.dataset.look, is.textContent, span.hidden ? "" : span.textContent, is.querySelector(".ade-ico")!.dataset.icon];
	};
	const span = (n: number) => m.ade_minutes({ n: String(n) });
	assert.deepEqual(show("waiting", { since: NOW - 6 * MIN }), ["SPAN", "need", "solid", m.ade_word_need(), m.ade_asked_for({ span: span(6) }), "need"]);
	assert.deepEqual(show("error", { since: NOW - 3 * MIN }), ["BUTTON", "error", "solid", m.ade_word_error(), m.ade_ago({ span: span(3) }), "error"]);
	head.querySelector(".ade-is")!.click();
	assert.deepEqual(show("idle", { rest: stopped(14) }), ["BUTTON", "stopped", "soft", m.ade_why_stopped(), m.ade_stopped_for({ span: span(14) }), "stopped"]);
	head.querySelector(".ade-is")!.click();
	assert.deepEqual(pressed, ["error", "info"]);
	assert.deepEqual(show("working", { since: NOW - 2 * MIN }), ["SPAN", "busy", undefined, m.ade_word_busy(), m.ade_since_for({ span: span(2) }), "busy"]);
	assert.deepEqual(show("idle", free), ["SPAN", "idle", undefined, m.ade_why_none(), "", "idle"]);
	assert.deepEqual([head.all((x) => x.classes.has("ade-is")).length, head.children.map((x) => x.className || x.tagName.toUpperCase())], [1, ["H2", "ade-is", "ade-for", "P"]]);
	drawHead(head as never, undefined, undefined, acts);
	assert.deepEqual(head.children.map((x) => x.tagName.toUpperCase()), ["H2", "P"], "a session the net does not know has no state to say");
});

test("an agent in the group keeps its fold: the subagents that need nothing of him stand under it when he opens it, and are not counted", () => {
	const net = known({ bases: [base("harbor", [unit("lead", "error", { subs: [unit("kid", "working", { role: "subagent" })] })])] }), flips = new Set(["a:lead"]);
	assert.deepEqual(top(net), ["lead [error] shut"]);
	assert.deepEqual([top(net, { flips }), listed(net, { flips }).need, below(net, { flips })], [["lead [error] open", "  kid [busy]"], 1, [`# HARBOR (${above(1)}) open`]]);
	const rules = rulesOf(readFileSync(new URL("../gui/ade.css", import.meta.url), "utf8")), of = (part: string) => rules.filter((r) => r.parts.includes(part)).map((r) => r.body).join(";");
	assert.doesNotMatch(of('html[data-mode="ade"] .ade-top .ade-turn'), /display: none/, "its arrow is there to shut it again");
	assert.match(of('html[data-mode="ade"] .ade-top .ade-row[data-sub]'), /height: 28px/, "a line, as in its project");
});

test("a dialog the page relays says what it asks: a select by the first line of its title, a questions dialog by its first question", () => {
	const relayed = (key: string, answer: object) => unit(key, "waiting", { since: 0, pending: { callId: key, tool: "robot_hand", answer: { dialog: key, digest: "0".repeat(64), ...answer } } });
	const net = known({ bases: [base("harbor", [
		relayed("hand", { select: { title: "Robot Hand — Deploy needs your sudo password\n\n  ! npm run deploy", choices: [{ label: "No" }] } }),
		relayed("form", { questions: [{ question: "Which port?", options: [], multiple: false }] }),
	])] });
	assert.deepEqual(listed(net).top.map((l) => [l.name, l.told]).sort(), [["form", "Which port?"], ["hand", "Robot Hand — Deploy needs your sudo password"]]);
});

test("under a minute it says 剛剛, in the row's corner and beside the name, never a count of none", () => {
	const net = known({ bases: [base("harbor", [unit("new-ask", "waiting", { since: NOW - 20_000, pending: asks("Which port?") })])] });
	const w = drawn(net, { at: NOW });
	assert.equal(w.rows()[0]!.querySelector(".ade-time")!.textContent, m.ade_just_now());
	const head = new El("div");
	head.append(new El("h2"), new El("p"));
	drawHead(head as never, net, net.bases[0]!.tabs[0]!.units[0]!, { info() {}, error() {}, now: () => NOW });
	assert.equal(head.querySelector(".ade-for")!.textContent, m.ade_just_now());
});

// One question is one row and one count, on the agent whose conversation has the card to answer.
const entry = (id: string, session: string, o: object = {}) => ({ kind: "wait", for: "boss", state: "open", id, text: "Pick a port", at: new Date(NOW - MIN).toISOString(), card: { type: "action", lang: "en", happened: "Two are free.", do: "Do it", from: { id: session, name: session, role: "session" } }, ...o });
/** The net with the cards of `entries` on its tower, or on the head tower, read and settled as the server does: a unit's session is `pi-<key>`. */
const carded = (units: Unit[], entries: object[], { head = false, cut = false } = {}) => {
	const memory = memorySummary({ rev: 1, entries, proposals: [] } as never, NOW), service = { state: "standing", memory }, net: Net = { lines: { lines: [] } as never, bases: [base("harbor", units, { tower: { name: "tower", mark: "idle", key: "t1", control: true, subs: [], ...(head ? {} : { service }) } as never })], ...(head ? { head: { key: "hd", name: "head", mark: "idle", state: "standing", asks: [], service } as never } : {}) };
	for (const w of memory.bossWaits) cut ? (delete w.card, (w.cut = true)) : delete w.card!.from!.id; // as buildNet leaves them
	settleRests(net, { said: (key) => ({ session: `pi-${key}`, rest: { started: NOW - 3 * 864e5, end: NOW - 6 * MIN, loops: { n: 0 }, todo: { open: 0, free: 0 } } }), watches: { facts: () => [], list: () => ({}) }, now: NOW });
	return known(net);
};

for (const head of [false, true]) for (const [how, more] of [["open", {}], ["listed", { listed: true }], ["parked", { parked: true }]] as const) test(`ADE-F001: a subagent's ${how} card on ${head ? "the head tower" : "its tower"} is one row, the subagent's, whose conversation has it; the other modes read it as before`, async () => {
	const { raisedBy } = await import("../gui/adetail.ts");
	const net = carded([unit("main", "idle", { subs: [unit("kid", "idle", { role: "subagent" })] })], [entry("W1", "pi-kid", more)], { head }), l = listed(net, { at: NOW });
	assert.deepEqual([l.need, l.top.map((r) => [r.name, r.state])], [1, [["kid", "need"]]]);
	if (how === "open" && !head) assert.equal(l.top[0]!.told, "Do it");
	assert.deepEqual(raisedBy(net, "kid").map((r) => r.wait.id), ["W1"]);
	const wait = (head ? net.head!.service : net.bases[0]!.tower!.service)!.memory!.bossWaits[0]!;
	assert.equal(wait.card!.from!.key, undefined, "Dashboard and Zen link and count a card by this");
	assert.deepEqual(asksOfNet(net, { now: NOW }).entries.map((e) => e.asker.session), [head ? "hd" : "t1"]);
});

test("ADE-F001: one row too for a card cut from the snapshot, and for one raised before a handover that is still going on", async () => {
	const { raisedBy } = await import("../gui/adetail.ts"), rows = (net: Net) => ((l) => [l.need, l.top.map(say)])(listed(net, { at: NOW }));
	const cut = carded([unit("main")], [entry("W1", "pi-main")], { cut: true });
	assert.deepEqual([rows(cut), raisedBy(cut, "main").length], [[1, ["main [need]"]], 1]);
	const both = carded([unit("h1"), unit("h2", "idle", { agent: "h1", step: 1, from: "h1" })], [entry("W1", "pi-h1")]);
	assert.deepEqual(rows(both), [1, ["h2 [need]", "  h1 [closing]"]]);
});

test("ADE-F001: a card he has answered stays in the subagent's conversation until its tower is done with it, and waits for him no more", async () => {
	const { raisedBy } = await import("../gui/adetail.ts"), at = new Date(NOW).toISOString();
	const net = carded([unit("main", "idle", { subs: [unit("kid", "idle", { role: "subagent" })] })], [entry("W1", "pi-kid", { state: "answered", answered: at, press: { act: "done", at } })]);
	assert.deepEqual([listed(net, { at: NOW }).need, raisedBy(net, "kid").length], [0, 1]);
});

test("ADE-F002: the head tower's own card stands in 要你處理, with its question; an agent's card on the head is the agent's, with its question", () => {
	const wait = (from?: object) => ({ id: "W1", text: "Which box?", at: new Date(NOW - 3 * MIN).toISOString(), ...(from ? { card: { type: "action", lang: "en", happened: "Both are up.", do: "Pick the box", from } } : {}) });
	const net = (w: object) => known({ bases: [base("harbor", [unit("a", "idle", free)])], head: { key: "hd", name: "head", mark: "idle", state: "standing", asks: [], service: { state: "standing", memory: { bossWaits: [w] } } } as never });
	const rows = (n: Net) => listed(n, { at: NOW }).top.map((l) => [l.id, l.state, l.told, l.since]);
	assert.deepEqual(rows(net(wait({ name: "head", role: "tower", key: "hd" }))), [["head", "need", "Pick the box", NOW - 3 * MIN]]);
	assert.deepEqual(rows(net(wait())), [["head", "need", "Which box?", NOW - 3 * MIN]]);
	assert.deepEqual(rows(net(wait({ name: "a", role: "main", key: "a" }))), [["a:a", "need", "Pick the box", NOW - 3 * MIN]]);
	assert.deepEqual(rows(net({ ...wait(), answered: "yes" })), []);
	const kid = carded([unit("main", "idle", { subs: [unit("kid", "idle", { role: "subagent" })] })], [entry("W1", "pi-kid")], { head: true });
	assert.deepEqual(rows(kid), [["s:kid", "need", "Do it", NOW - MIN]], "a subagent's too");
});

test("ADE-F003: a search that finds only a working subagent of one that waits leaves it in its project; the title and the rows agree, and the phone's badge counts all who need him", () => {
	const net = known({ bases: [base("harbor", [unit("billing", "waiting", { subs: [unit("review-a", "working", { role: "subagent" }), unit("review-b", "waiting", { role: "subagent" })] }), unit("queue", "waiting")])] });
	const l = listed(net, { query: "review" });
	assert.deepEqual([l.need, l.top.map(say), l.rows.map(say)], [1, ["review-b [need]"], [`# HARBOR (${above(1)})`, "  review-a [busy]"]]);
	assert.deepEqual([top(net, { query: "billing" }), listed(net, { query: "i" }).top.map(say)], [["billing [need]"], ["review-b [need]", "billing [need]", "  review-a [busy]"]], "under one that is found it stays");
	const badges: [number, string | undefined][] = [], list = mountList({ flips: { get: () => new Set(), flip() {} }, plain() {}, now: () => 0, drawn: (need, next) => void badges.push([need, next?.name]) }), el = list.el as unknown as typeof page.body;
	page.body.replaceChildren(el as never);
	list.draw(net, undefined);
	const said = () => [badges.at(-1)![0], Number(el.querySelector(".ade-needs-count")!.textContent), el.querySelector(".ade-top")!.all((x) => x.classes.has("ade-row") && !x.classes.has("leaving") && x.dataset.word === "need").length];
	assert.deepEqual(said(), [3, 3, 3]);
	const next = badges.at(-1)![1];
	el.querySelector(".ade-search")!.type("review");
	assert.deepEqual([said(), badges.at(-1)![1]], [[3, 1, 1], next], "the badge and who is next are no matter of the search: its words can stay when the list is shut");
});

test("ADE-F004: the time is the question's, not that of the work it goes on with, and it orders the group; a card with no alert has no time", () => {
	const wait = (key: string, ago: number, more: object = {}) => ({ id: `W-${key}`, text: "?", at: new Date(NOW - ago * MIN).toISOString(), card: { do: key, from: { name: key, role: "main", key } }, ...more });
	const you = { why: "you", answer: "card" } as const;
	const net = known({ bases: [base("harbor", [unit("fresh", "working", { since: NOW - 120 * MIN, rest: you }), unit("quiet", "working", { since: NOW - 240 * MIN, rest: you }), unit("asks", "waiting", { since: NOW - 30 * MIN, rest: { why: "you", answer: "terminal" } })], { tower: { name: "tower", mark: "idle", key: "t1", control: true, subs: [], service: { state: "standing", memory: { bossWaits: [wait("fresh", 1), wait("quiet", 200, { listed: true })] } } } as never })] });
	assert.deepEqual(listed(net, { at: NOW }).top.map((l) => [l.name, l.since]), [["asks", NOW - 30 * MIN], ["fresh", NOW - MIN], ["quiet", undefined]]);
	const head = new El("div"), header = (i: number) => (drawHead(head as never, net, net.bases[0]!.tabs[0]!.units[i]!, { info() {}, error() {}, now: () => NOW }), head.querySelector(".ade-for")!);
	head.append(new El("h2"), new El("p"));
	assert.equal(header(0).textContent, m.ade_asked_for({ span: m.ade_minutes({ n: "1" }) }));
	assert.deepEqual([header(1).textContent, header(1).hidden], ["", true]);
});

test("ADE-F005: the header turns to 停住了 by its own timer, as the list does, with its button; one timer at a time, and none once it is gone", () => {
	const timers = new Map<number, { fn(): void; ms: number }>(), was = [globalThis.setTimeout, globalThis.clearTimeout], head = new El("div");
	let at = NOW, n = 0, pressed = 0;
	Object.assign(globalThis, { setTimeout: (fn: () => void, ms: number) => (timers.set(++n, { fn, ms }), n), clearTimeout: (id: number) => void timers.delete(id) });
	/** Runs the one timer that is armed, when it is due. */
	const fire = () => { const [[id, t]] = [...timers] as [[number, { fn(): void; ms: number }]]; timers.delete(id); at += t.ms; t.fn(); return t.ms; };
	try {
		const u = unit("a", "idle", { since: NOW - 6 * MIN, rest: stopped(4.5) }), net = known({ bases: [base("harbor", [u])] }), draw = (x?: Unit) => drawHead(head as never, net, x, { info: () => void pressed++, error() {}, now: () => at }), is = () => head.querySelector(".ade-is")!;
		head.append(new El("h2"), new El("p"));
		page.body.replaceChildren(head);
		draw(u), draw(u);
		assert.deepEqual([is().dataset.state, timers.size], ["idle", 1]);
		assert.equal(fire(), MIN / 2);
		assert.deepEqual([is().dataset.state, is().tagName.toUpperCase(), head.querySelector(".ade-for")!.textContent, timers.size], ["stopped", "BUTTON", m.ade_stopped_for({ span: m.ade_minutes({ n: "5" }) }), 1]);
		is().click();
		assert.equal(pressed, 1);
		assert.equal(fire(), MIN);
		assert.equal(head.querySelector(".ade-for")!.textContent, m.ade_stopped_for({ span: m.ade_minutes({ n: "6" }) }));
		draw();
		assert.equal(timers.size, 0);
		draw(unit("a", "idle", { rest: stopped(0) }));
		assert.equal(timers.size, 1, "one with no time to show turns too");
		assert.ok([...timers.values()][0]!.ms <= MIN, "a header that is gone, and the conversation it stands in, is let go within a minute, not when its state turns");
		for (let i = 0; i < 5 && is().dataset.state !== "stopped"; i++) fire();
		assert.deepEqual([is().dataset.state, timers.size], ["stopped", 1], "and it still turns when it is due");
		head.remove();
		fire();
		assert.equal(timers.size, 0, "a header that left the page is not drawn again");
	} finally {
		[globalThis.setTimeout, globalThis.clearTimeout] = was as [typeof setTimeout, typeof clearTimeout];
	}
});

test("ADE-F008: the search box he clicked holds nothing: one that starts to need him enters the group; a row the keyboard is on still holds", () => {
	const net = (b: Mark) => known({ bases: [base("harbor", [unit("a", "waiting", { since: 1 }), unit("b", b, { since: 2 })])] }), w = drawn(net("working")), group = () => w.el.querySelector(".ade-top")!.all((x) => x.classes.has("ade-row") && !x.classes.has("leaving")).length;
	const box = w.el.querySelector(".ade-search")!;
	w.el.dispatchEvent({ type: "pointerenter" });
	box.focus(); // a text field's focus shows, however it came there
	w.el.dispatchEvent({ type: "pointerleave" });
	w.list.draw(net("waiting"), undefined);
	assert.deepEqual([group(), w.el.querySelector(".ade-needs-count")!.textContent], [2, "2"]);
	box.blur();
	w.el.all((x) => x.classes.has("ade-go"))[0]!.focus();
	w.list.draw(net("working"), undefined);
	assert.equal(group(), 2);
});

// The mains sb put away (docs/specs/2026-12-26-wait-parking.md, "The list"), in ADE.
type Away = NonNullable<Net["away"]>;
const HOUR = 60 * MIN, asleep = (session: string, o: Partial<Away["rows"][number]> = {}): Away["rows"][number] => ({ kind: "parked", state: "waits", session, name: session, project: "Harbor", workspace: "harbor", since: NOW - HOUR, why: `the ${session}`, until: NOW + HOUR, status: "waiting", ...o });
const ended = (session: string): Away["closed"][number] => ({ kind: "closed", session, name: session, project: "Web", workspace: "web", why: "", at: NOW - HOUR });
const away = (o: Partial<Away>): Away => ({ rows: [], needs: [], closed: [], room: 0, ...o });

test("paused work is the pane's, not the list's; the tabs that closed by themselves are one folded line at the end", () => {
	const net = known({ bases: [base("harbor", [unit("queue", "working")])], away: away({ rows: [asleep("report"), asleep("import", { project: "Orchard", until: NOW + 2 * HOUR })], closed: [ended("copy")], next: NOW + HOUR }) });
	const at = (...flips: string[]) => below(net, { at: NOW, flips: new Set(flips) }), shut = `# ${m.board_away_closed({ count: "1" })}`;
	assert.deepEqual(at(), ["# HARBOR open", "queue [busy]", `${shut} shut`]);
	assert.deepEqual(at("z:closed").slice(-2), [`${shut} open`, "  copy [done]"]);
	assert.deepEqual(below(net, { at: NOW, here: "copy" }).slice(2, 3), [`${shut} shut`], "one he is on opens no fold");
	assert.deepEqual(below(net, { at: NOW, here: "copy" }).slice(3), ["  copy [done] <"], "and is never folded away");
	assert.deepEqual(below(net, { at: NOW, query: "cop" }), [shut, "  copy [done]"], "a search goes through the fold");
	assert.equal(linesOf(net, { ...none, at: NOW }).known.find((l) => l.name === "report" || l.name === "import"), undefined);
	assert.deepEqual(below(known({ bases: [], away: away({}) }), { at: NOW }), []);
});

test("one put away that somebody must act on stands in 要你處理: it could not be opened again, its wait can no longer be met, or it waits for his answer", () => {
	const net = known({ bases: [base("harbor", [unit("queue", "working")])], away: away({ needs: [asleep("a", { state: "failed", status: "failed", error: "no pane", command: "pi --session x" }), asleep("b", { state: "unmet", unmet: "the vendor closed" }), asleep("c", { state: "boss", need: "Which date?" })], rows: [asleep("d", { status: "red" })] }) });
	const got = listed(net, { at: NOW });
	assert.deepEqual(got.top.map((l) => [l.name, l.state, l.told]), [["c", "need", "Which date?"], ["a", "error", undefined], ["b", "stopped", m.board_park_unmet({ why: "the vendor closed" })]]);
	assert.equal(got.need, 3);
	assert.deepEqual(got.rows.map(say), [`# HARBOR (${above(3)}) open`, "queue [busy]"]);
	assert.equal(got.top[1]!.full, m.board_park_failed({ error: "no pane", command: "pi --session x" }));
});

test("one that should have been opened again says that it is late, and with no memory left why nothing opens", () => {
	const late = m.board_park_overdue({ time: whenOf(NOW - MIN, NOW) }), row = (session: string, o: Partial<Away["rows"][number]> = {}) => asleep(session, { until: NOW - MIN, overdue: NOW - MIN, ...o });
	const net = known({ bases: [], away: away({ needs: [row("b", { state: "overdue", status: "wake" }), row("c", { state: "overdue", critical: true }), row("d", { state: "overdue", need: "Which date?" })] }) });
	const got = listed(net, { at: NOW });
	assert.deepEqual(got.top.map((l) => [l.name, l.state, l.say, l.told]), [["d", "need", m.ade_word_need(), "Which date?"], ["b", "stopped", m.ade_put_late(), late], ["c", "stopped", m.ade_put_late(), `${late} ${m.board_park_critical()}`]]);
	// One that is just past its time waits for room: it says so, and never a time that has passed as one to come.
	const soon = row("a", { status: "red", condition: { by: "time", until: NOW - MIN } }), said = stateOf(putFacts(soon), new Map(), NOW);
	assert.deepEqual([said.state, said.say, said.full], ["wake", m.pu_door(), m.pu_due({ time: whenOf(NOW - MIN, NOW) })]);
});

test("a tower's card that one put away raised is its row, once, with the question", () => {
	const wait = { id: "W1", text: "Which date?", from: "c", raiser: "c", at: NOW - 5 * MIN } as never;
	const net = known({ bases: [base("harbor", [unit("queue", "working")], { tower: { ...unit("tower"), role: "tower", service: { state: "asleep", localRuns: [], allyRuns: [], memory: { bossWaits: [wait] } } } as never })], away: away({ needs: [asleep("c", { state: "boss", need: "W1 · Which date?" })] }) });
	assert.deepEqual([...waitsOf(net, NOW).keys()], ["c"]);
	assert.deepEqual(top(net, { at: NOW }), ["c [need]"]);
});

test("the foot of one put away says what it waits for and wakes it once, with the words he typed; a refusal is said and lets him press again", async () => {
	const sent: unknown[] = [], answers = [{ ok: false, status: 409, body: { reason: "is open again" } }, { ok: true, status: 200, body: {} }], post = async (path: string, body: unknown) => (sent.push([path, body]), answers.shift()!);
	const net = known({ bases: [], away: away({ rows: [asleep("report")], closed: [ended("copy")] }) }), foot = () => wakeFoot(putAway(net, "report")!, { live: true, at: NOW, post }) as unknown as typeof page.body;
	joinDraft("report", "half a\nmessage");
	const [say, box, go] = foot().children as unknown as [HTMLElement, HTMLInputElement, HTMLButtonElement];
	assert.deepEqual([say.textContent, go.textContent, go.disabled], [stateOf(putFacts(putAway(net, "report")!), new Map(), NOW).full, m.board_wake(), false]);
	assert.equal(box.value, "half a\nmessage", "what he typed before it was put away is there");
	box.value = " go on "; (box as unknown as { oninput(): void }).oninput(); go.click();
	assert.equal(go.disabled, true, "one press");
	await new Promise((r) => setTimeout(r));
	assert.deepEqual([say.textContent, go.disabled, box.value], ["is open again", false, " go on "]);
	go.click();
	await new Promise((r) => setTimeout(r));
	assert.deepEqual([box.value, draftOf("report")], ["", ""], "what went leaves the box");
	assert.deepEqual([sent, go.disabled, go.textContent], [[["board/wake", { session: "report", text: "go on" }], ["board/wake", { session: "report", text: "go on" }]], true, m.board_waking()]);
	const other = wakeFoot(putAway(net, "copy")!, { live: false, at: NOW, post }) as unknown as typeof page.body;
	assert.deepEqual([true, false].map((live) => barOf({ name: "copy", live, online: live, control: false, mark: "idle", foot: other as never })), ["", ""], "it stands where the box did, also while the stream still says live");
	assert.deepEqual([other.children[2]!.textContent, (other.children[2] as unknown as HTMLButtonElement).disabled], [m.board_away_again(), true], "with no connection nothing goes");
});

// A project's tower is one button in its heading row (the boss, 12/29: 「塔台按照你的建議處理」, card Q4069).
const towered = (o: Partial<Unit> = {}, units: Unit[] = [unit("billing", "working")]) => known({ bases: [base("harbor", units, { tower: { name: "tower · Harbor", mark: "idle", key: "t1", control: true, subs: [], ...o } as never, ...(units.length ? {} : { tabs: [] }) })] });

test("a project's tower is no row: it is one button in the heading row, with its state; folded, and with nothing but a tower, the heading row still has it", () => {
	const net = towered(), button = () => heading(net).tower!;
	assert.deepEqual(below(net), ["# HARBOR open", "billing [busy]"]);
	assert.deepEqual([button().name, button().state, button().route, button().here], [towerName("HARBOR"), "idle", { view: "agent", agent: "t1" }, undefined]);
	assert.equal(heading(net, { here: "t1" }).tower!.here, true);
	const shut = { flips: new Set(["p:harbor"]) };
	assert.deepEqual([below(net, shut), heading(net, shut).tower!.state], [["# HARBOR shut"], "idle"]);
	assert.deepEqual(below(towered({ mark: "working" }, [])), ["# HARBOR"], "nothing to fold");
	assert.equal(heading(towered({ mark: "working" }, [])).tower!.state, "busy");
	assert.equal(heading(known({ bases: [base("harbor", [unit("billing")])] })).tower, undefined);
});

test("while the pointer is in the list a tower in 要你處理 goes on saying its state, as its button does", () => {
	const w = drawn(towered({ mark: "waiting" })), top = () => w.el.querySelector(".ade-top")!.all((x) => x.classes.has("ade-row") && !x.classes.has("leaving")).map((r) => r.dataset.word), button = () => w.el.querySelector(".ade-tower")!.querySelector(".ade-ico")!.dataset.icon;
	assert.deepEqual([top(), button()], [["need"], "need"]);
	w.el.dispatchEvent({ type: "pointerenter" });
	w.list.draw(towered({ mark: "working" }), undefined);
	assert.deepEqual([top(), button()], [["busy"], "busy"], "answered elsewhere: no row goes on waiting for him");
	w.el.dispatchEvent({ type: "pointerleave" });
	assert.deepEqual(top(), []);
});

test("a tower that needs him, has failed or has stopped stands in 要你處理 as tower · project, and its button stays and says the same", () => {
	for (const [o, state] of [[{ mark: "waiting" }, "need"], [{ mark: "error" }, "error"], [{ rest: stopped() }, "stopped"]] as const) {
		const net = towered(o);
		assert.deepEqual([top(net, { at: NOW }), below(net, { at: NOW })], [[`${towerName("HARBOR")} [${state}]`], [`# HARBOR (${above(1)}) open`, "billing [busy]"]], state);
		assert.equal(heading(net, { at: NOW }).tower!.state, state);
	}
});

test("the tower's subagents are the first rows of its project, with no row above them; one that needs him stands on top, a finished one leaves as before", () => {
	const sub = (key: string, mark: Mark, o: Partial<Unit> = {}) => unit(key, mark, { role: "subagent", ...o });
	const net = towered({ subs: [sub("triage", "working"), sub("swept", "done", { ended: true, endedAt: 1000 }), sub("asks", "waiting")] });
	assert.deepEqual(top(net, { at: 2000 }), ["asks [need]"]);
	assert.deepEqual(below(net, { at: 2000 }), [`# HARBOR (${above(1)}) open`, "  triage [busy]", "  swept [done]", "billing [busy]"]);
	assert.deepEqual(below(net, { at: 121_000 }), [`# HARBOR (${above(1)}) open`, "  triage [busy]", "billing [busy]"]);
	assert.deepEqual(below(net, { at: 2000, flips: new Set(["p:harbor"]) }), [`# HARBOR (${above(1)}) shut`]);
});

test("a search finds a tower by 塔台, tower and its project's name, and shows it as a row", () => {
	const net = towered({ name: "boss seat" });
	for (const query of ["塔台", "Tower", "harbor"]) assert.equal(every(net, { query }).some((l) => l.kind === "agent" && l.name === towerName("HARBOR")), true, query);
	assert.deepEqual(every(net, { query: "billing" }).map((l) => l.name), ["HARBOR", "billing"]);
	assert.deepEqual(top(towered({ mark: "waiting" }), { query: "塔台" }), [`${towerName("HARBOR")} [need]`]);
});

test("drawn: the tower's button follows the name, says tower, project and state, shows its word only when it is not idle, is marked while open and brings its row into view", () => {
	const w = drawn(towered()), row = () => w.rows().find((r) => r.querySelector(".ade-go")!.textContent === "HARBOR")!, button = () => row().querySelector(".ade-tower")!;
	const said = () => [button().children[2]!.textContent, button().getAttribute("aria-label"), button().getAttribute("aria-current"), button().querySelector(".ade-ico")!.dataset.icon];
	assert.deepEqual(said(), ["", `${towerName("HARBOR")}, ${m.ade_why_none()}`, null, "idle"]);
	assert.ok(row().children.indexOf(row().querySelector(".ade-go")!) < row().children.indexOf(button()), "the Tab key meets it after the name");
	assert.deepEqual([button().tagName, button().getAttribute("data-route"), button().getAttribute("aria-haspopup")], ["a", formatRoute({ view: "agent", agent: "t1" }), "menu"]);
	const seen: string[] = [];
	for (const r of w.rows()) r.scrollIntoView = () => void seen.push(r.querySelector(".ade-go")!.textContent);
	w.list.draw(towered({ mark: "working" }), "t1");
	assert.deepEqual(said(), [m.ade_word_busy(), `${towerName("HARBOR")}, ${m.ade_word_busy()}`, "page", "busy"]);
	assert.deepEqual(seen, ["HARBOR"]);
	w.list.draw(known({ bases: [base("harbor", [unit("billing")])] }), undefined);
	assert.equal(row().querySelector(".ade-tower"), null);
});

test("a row that goes moves none of the rows after it: one put in again would draw its stroke again", () => {
	const list = new El("div"), make = () => new El("a") as unknown as HTMLElement, draw = (...ids: string[]) => sync(list as unknown as Element, ids.map((id) => ({ id })), make, () => {});
	draw("a", "b", "open", "c");
	const moved: string[] = [], put = list.insertBefore;
	list.insertBefore = function (this: El, node, ref) { return moved.push(node.dataset.key!), put.call(this, node, ref) as typeof node; } as typeof put;
	draw("b", "open", "c");
	assert.deepEqual(moved, []);
	draw("b", "new", "open", "c");
	assert.deepEqual(moved, ["new"]);
	assert.deepEqual(list.children.filter((x) => !x.classList.contains("leaving")).map((x) => x.dataset.key), ["b", "new", "open", "c"]);
});

// --- closing an idle terminal --------------------------------------------------------------------------------------------------------------------------------------------

/** Terminals of the project HARBOR, those named in `idle` with nothing running. */
const shells = (n: number, ...idle: number[]) => plains("harbor", n).map((p, i): PlainPane => (idle.includes(i) ? { ...p, idle: true } : p));
type Said = { status?: number; closed?: string[]; stayed?: { id: string; error: string; program?: string }[] };
const terms = (plain: PlainPane[], flips: string[] = []) => {
	const on = new Set(flips), sent: string[][] = [], opened: string[] = [], wait: ((r: Said | undefined) => void)[] = [], net = (plain: PlainPane[]) => known({ bases: [base("harbor", [unit("billing")])], plain });
	const list = mountList({ flips: { get: () => on, flip: (id) => void (on.has(id) ? on.delete(id) : on.add(id)) }, plain: (id) => void opened.push(id), now: () => 0, close: (ids) => (sent.push(ids), new Promise((done, fail) => wait.push((r) => (r ? done({ ok: (r.status ?? 200) === 200, status: r.status ?? 200, body: { ...r } }) : fail(new Error("offline")))))) });
	page.body.replaceChildren(list.el as never);
	const el = list.el as unknown as El, draw = (next: PlainPane[]) => list.draw(net(next), undefined);
	draw(plain);
	const row = (name: string) => el.all((x) => x.classes.has("ade-row") && !x.classes.has("leaving")).find((r) => r.querySelector(".ade-go")!.textContent === name)!;
	const button = (name: string) => row(name)?.querySelector(".ade-shut"), offered = (name: string) => Boolean(button(name) && !button(name)!.disabled);
	const answer = async (r?: Said) => { wait.shift()!(r); for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done)); };
	return { el, draw, row, button, offered, answer, sent, opened, word: (name: string) => row(name).querySelector(".ade-word")!.textContent };
};

test("a terminal where nothing runs has a close button with a name; one where something runs has the place of it and no button, so its row never changes", () => {
	const w = terms(shells(3, 0, 2));
	assert.deepEqual(["shell 0", "shell 1", "shell 2"].map(w.offered), [true, false, true]);
	assert.equal(w.button("shell 0")!.getAttribute("aria-label"), m.close_tile({ title: "shell 0" }));
	assert.ok(w.button("shell 0")!.querySelector("svg"), "a drawn cross");
	assert.equal(w.button("billing"), null, "an agent's row has none");
	const kept = w.button("shell 1");
	w.draw(shells(3, 1));
	assert.deepEqual(["shell 0", "shell 1", "shell 2"].map(w.offered), [false, true, false]);
	assert.equal(w.button("shell 1"), kept);
	const rules = rulesOf(readFileSync(new URL("../gui/ade.css", import.meta.url), "utf8")), of = (part: string) => rules.filter((r) => r.parts.includes(`html[data-mode="ade"] ${part}`)).map((r) => r.body).join(";");
	assert.match(of(".ade-shut:disabled"), /visibility: hidden/, "it keeps its place, and neither the Tab key nor a reader meets it");
	assert.match(of(".ade-row > .ade-shut"), /min-width: 44px; height: 44px/, "a finger's size on a phone");
});

test("one press closes it with no question: the row says so while it goes, a second press does nothing, and the focus goes to the next row", async () => {
	const w = terms(shells(3, 0, 1)), cross = w.button("shell 1")!;
	cross.focus();
	cross.click();
	assert.equal(page.body.all((x) => x.tagName === "dialog").length, 0);
	assert.deepEqual([w.sent, w.word("shell 1")], [[["harbor-p1"]], m.ade_word_closing()]);
	assert.equal(page.activeElement, cross, "it stays under the finger while it goes, so a second press meets it and not the row");
	cross.click();
	assert.deepEqual([w.sent.length, w.opened], [1, []]);
	await w.answer({ closed: ["harbor-p1"], stayed: [] });
	assert.equal(w.row("shell 1"), undefined, "before the next snapshot, and though he is in the list");
	assert.equal(page.activeElement, w.row("shell 2").querySelector(".ade-go"));
	w.draw(shells(3, 0, 1));
	assert.equal(w.row("shell 1"), undefined, "a snapshot from before brings it not back");
	w.button("shell 0")!.onclick!({ detail: 2 });
	assert.equal(w.sent.length, 1, "the second press of a double one is not for the row that took its place");
	w.button("shell 0")!.focus();
	w.draw(shells(3));
	assert.equal(page.activeElement, w.row("shell 0").querySelector(".ade-go"), "a program that starts takes the button, not the focus");
	assert.deepEqual(w.opened, []);
});

test("Enter held down on the cross opens nothing in the row that has the focus then; pressed anew it does", async () => {
	const w = terms(shells(3, 0, 1)), key = (on: El, repeat: boolean) => { let stopped = false; on.bubble("keydown", { key: "Enter", repeat, target: on, preventDefault: () => (stopped = true) }); return stopped; };
	w.button("shell 1")!.focus();
	w.button("shell 1")!.click();
	await w.answer({ closed: ["harbor-p1"], stayed: [] });
	const next = page.activeElement as unknown as El;
	assert.equal(next, w.row("shell 2").querySelector(".ade-go"));
	assert.deepEqual([key(next, true), key(next, false)], [true, false]);
});

test("the last row closed gives the focus to the one before", async () => {
	const w = terms(shells(1, 0));
	w.button("shell 0")!.focus();
	w.button("shell 0")!.click();
	await w.answer({ closed: ["harbor-p0"], stayed: [] });
	assert.equal(page.activeElement, w.row("billing").querySelector(".ade-go"));
});

test("a refusal is said on the row, with the program's name; so is an answer that never came; both go after a while", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const w = terms(shells(2, 0, 1));
	w.button("shell 0")!.click();
	await w.answer({ status: 409, closed: [], stayed: [{ id: "harbor-p0", error: "running", program: "vim" }] });
	assert.equal(w.word("shell 0"), m.ade_shut_running({ name: "vim" }));
	assert.match(w.word("shell 0"), /vim/);
	assert.equal(w.row("shell 0").querySelector(".ade-go")!.getAttribute("aria-label"), `shell 0, ${m.ade_shut_running({ name: "vim" })}`);
	w.button("shell 1")!.click();
	await w.answer(undefined);
	assert.equal(w.word("shell 1"), m.ade_shut_not());
	assert.equal(w.offered("shell 1"), true, "he may try again");
	t.mock.timers.tick(10_000);
	assert.deepEqual(["shell 0", "shell 1"].map(w.word), ["", ""]);
});

test("two or more idle ones close together from the line of terminals, which says how many stayed", async () => {
	const line = m.ade_terms({ n: "5" }), w = terms(shells(5, 0, 1, 3)), n = (n: number) => m.ade_shut_all({ n: String(n) });
	assert.equal(w.button(line)!.textContent, n(3));
	w.draw(shells(5, 2));
	assert.equal(w.offered(line), false, "one alone has its own button");
	w.draw(shells(5, 0, 1, 3));
	w.button(line)!.click();
	w.button(line)!.click();
	assert.deepEqual([w.sent, w.word(line)], [[["harbor-p0", "harbor-p1", "harbor-p3"]], m.ade_word_closing()]);
	await w.answer({ closed: ["harbor-p0"], stayed: [{ id: "harbor-p1", error: "running", program: "make" }, { id: "harbor-p3", error: "gone" }] });
	assert.equal(w.word(m.ade_terms({ n: "4" })), m.ade_shut_left({ n: "2" }));
	assert.deepEqual(w.opened, []);
});
