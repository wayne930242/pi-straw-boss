import assert from "node:assert/strict";
import { test } from "node:test";
import { type Body, parse, type ShipEvent } from "../src/ship/events.ts";
import { aboard, EMPTY, fold, foldAll, gateGreen, goodVerdict, joining, lastOf, secondRun, type State, stepRuns, tested, trim, waiting } from "../src/ship/fold.ts";

// The state of a ship registry is folded from its events (docs/specs/2027-01-01-ship-registry.md, "States" and "Invariants" 9).

const HEAD = (c: string) => c.repeat(40);
const settings = { gate: ["check", "test"], targets: {} };
const on: Body = { ev: "on", why: "test", root: "/r", name: "web", base: "main", gate: settings.gate, targets: [] };
const ready = (entry: string, branch: string, head: string, over: Partial<Extract<Body, { ev: "ready" }>> = {}): Body => ({ ev: "ready", entry, branch, head, base: HEAD("b"), title: `title ${entry}`, tickets: [], owner: { session: "main-1" }, files: 1, lines: 3, tier: "light", tierWhy: "3 lines", seen: {}, ...over });
const join = (id: string, entries: string[], version = "v1"): Body => ({ ev: "join", join: id, version, base: HEAD("b"), entries, settings });
const round = (id: string, entries: string[], head = HEAD("d")): Body => ({ ev: "round", join: id, round: 1, base: HEAD("b"), head, tree: HEAD("e"), entries, resolved: [] });
const run = (id: string, step: string, over: Partial<Extract<Body, { ev: "run" }>> = {}): Body => ({ ev: "run", run: id, kind: "gate", of: "j1", head: HEAD("d"), step, ...over });
const end = (id: string, result: "ok" | "red" | "lost" | "notnow"): Body => ({ ev: "end", run: id, result });
const merged = (id: string, entries: string[], version = "v1"): Body => ({ ev: "merged", version, join: id, commit: HEAD("d"), tree: HEAD("e"), entries });
const lines = (...bodies: (Body & { by?: string })[]): ShipEvent[] => bodies.map((b, i) => ({ v: 1, n: i + 1, at: (i + 1) * 1000, by: "sb", ...b }) as ShipEvent);
const state = (...bodies: (Body & { by?: string })[]): State => foldAll(lines(...bodies));

test("an entry waits, is joined and merged; the version carries it with its number", () => {
	const all = [on, ready("ea", "fix/a", HEAD("a")), join("j1", ["ea"]), round("j1", ["ea"]), run("r1", "check"), end("r1", "ok"), run("r2", "test"), end("r2", "ok"), merged("j1", ["ea"])] as const;
	const at = (n: number) => state(...all.slice(0, n));
	assert.deepEqual(waiting(at(2)).map((e) => e.place), [1]);
	assert.ok(joining(at(3), "ea") && !waiting(at(3)).length, "in a join with no round yet it is being joined");
	const gated = at(6);
	assert.equal(gateGreen(gated, gated.join!, gated.join!.rounds[0]!), false, "one step of two is not green");
	assert.equal(gateGreen(at(8), at(8).join!, at(8).join!.rounds[0]!), true);
	const done = at(9);
	assert.equal(done.entries.ea!.state, "merged");
	assert.equal(done.entries.ea!.version, "v1");
	assert.deepEqual(done.versions.map((v) => [v.version, v.places]), [["v1", [{ id: "ea", place: 1, title: "title ea" }]]]);
	assert.equal(done.join, undefined);
});

test("an entry that comes back names the others of its join, and the version they became", () => {
	const s = state(on, ready("ea", "fix/a", HEAD("a")), ready("eb", "fix/b", HEAD("c")), join("j1", ["ea", "eb"]), { ev: "back", entry: "ea", why: { is: "red" }, run: "r1" }, merged("j1", ["eb"]));
	assert.equal(s.entries.ea!.state, "back");
	assert.deepEqual(s.entries.ea!.left, { join: "j1", others: 1, version: "v1" });
	assert.deepEqual(s.owed.map((o) => [o.is, o.entry]), [["back", "ea"]]);
	assert.equal(fold(s, { v: 1, n: s.n + 1, at: 9, by: "sb", ev: "told", of: s.owed[0]!.n, session: "main-1", name: "web", as: "owner" }).owed.length, 0, "once told, nobody is owed");
});

test("who has to hear is owed for each entry: one merged with tickets, and nobody where a newer head has the work", () => {
	const owed = (s: State) => s.owed.map((o) => [o.is, o.entry]), told = (s: State, entry?: string) => fold(s, { v: 1, n: s.n + 1, at: 9, by: "sb", ev: "told", of: s.owed[0]!.n, ...(entry ? { entry } : {}), session: "main-1", name: "web", as: "owner" });
	const both = state(on, ready("ea", "fix/a", HEAD("a"), { tickets: ["APP-1"] }), ready("eb", "fix/b", HEAD("c"), { tickets: ["APP-2"] }), ready("ec", "fix/c", HEAD("f")), join("j1", ["ea", "eb", "ec"]), merged("j1", ["ea", "eb", "ec"]));
	assert.deepEqual(owed(both), [["merged", "ea"], ["merged", "eb"]]);
	assert.deepEqual(owed(told(both, "ea")), [["merged", "eb"]], "one of two that the same event ended");
	const joined = [on, ready("ea", "fix/a", HEAD("a")), join("j1", ["ea"])] as const, back: Body = { ev: "back", entry: "ea", why: { is: "red" } };
	assert.deepEqual(owed(state(...joined, ready("eb", "fix/a", HEAD("c"), { after: ["ea"] }), back)), []);
	assert.deepEqual([owed(state(...joined, back)), owed(state(...joined, back, ready("eb", "fix/a", HEAD("c"), { after: ["ea"] })))], [[["back", "ea"]], []], "who ships it again need not hear of it");
	assert.deepEqual(owed(state(...joined, back, ready("eb", "fix/a", HEAD("c")))), [["back", "ea"]], "other work on a branch of that name is not it");
});

test("a newer head of a branch takes the place of the one that waits, in one event", () => {
	const s = state(on, ready("ea", "fix/a", HEAD("a")), ready("eb", "fix/b", HEAD("c")), ready("ec", "fix/a", HEAD("d"), { after: ["ea"] }));
	assert.deepEqual(waiting(s).map((e) => [e.id, e.place]), [["ec", 1], ["eb", 2]]);
	assert.equal(s.entries.ea!.replaced, "ec");
	const other = state(on, ready("ea", "fix/a", HEAD("a")), ready("eb", "fix/a", HEAD("c")));
	assert.deepEqual(waiting(other).map((e) => [e.id, e.place]), [["ea", 1], ["eb", 2]], "other work on a branch of the same name waits beside it");
});

test("a newer head waits beside the one being joined, and takes its place when that one gets off", () => {
	const all = [on, ready("ea", "fix/a", HEAD("a")), ready("eb", "fix/b", HEAD("c")), join("j1", ["ea"]), ready("ec", "fix/a", HEAD("d"), { after: ["ea"] })] as const;
	const s = state(...all);
	assert.deepEqual(aboard(s).map((e) => e.id), ["ea"]);
	assert.deepEqual(waiting(s).map((e) => [e.id, e.place]), [["eb", 2], ["ec", 3]]);
	const left = state(...all, { ev: "left", join: "j1", why: "urgent" });
	assert.deepEqual(waiting(left).map((e) => [e.id, e.place]), [["ec", 1], ["eb", 2]]);
	assert.deepEqual([left.entries.ea!.state, left.entries.ea!.replaced], ["gone", "ec"]);
	const back = state(...all, { ev: "back", entry: "ea", why: { is: "red" } });
	assert.deepEqual([back.entries.ea!.state, back.entries.ec!.place, back.entries.ec!.first], ["back", 1, 3]);
	assert.equal(state(...all, merged("j1", ["ea"])).entries.ec!.place, 3, "merged, it keeps its number");
});

test("off sends home what waits, and what gets off a join afterwards; what is merged stays merged", () => {
	const all = [on, ready("ea", "fix/a", HEAD("a")), ready("eb", "fix/b", HEAD("c")), join("j1", ["ea"]), { ev: "off", why: "test" }] as const;
	const s = state(...all);
	assert.deepEqual([s.entries.ea!.state, s.entries.eb!.state, s.on], ["ready", "gone", "off"]);
	assert.equal(state(...all, { ev: "left", join: "j1", why: "gone" }).entries.ea!.state, "gone");
	assert.equal(state(...all, merged("j1", ["ea"])).entries.ea!.state, "merged");
});

test("a stop is told until somebody heard of it, his own is not, and a red base ends with the next merge", () => {
	const stop = (by?: string): Body & { by?: string } => ({ ev: "hold", on: "lane", why: { is: "base-red" }, ...(by ? { by } : {}) });
	assert.equal(state(on, stop()).owed.length, 1);
	assert.equal(state(on, stop("boss")).owed.length, 0);
	assert.equal(state(on, stop(), { ev: "go", on: "lane" }).owed.length, 0);
	const s = state(on, ready("ea", "fix/a", HEAD("a")), stop(), join("j1", ["ea"]), merged("j1", ["ea"]));
	assert.equal(s.holds.lane, undefined);
});

test("the last run of a step counts, and the second run after a red one is known", () => {
	const s = state(on, ready("ea", "fix/a", HEAD("a")), join("j1", ["ea"]), round("j1", ["ea"]), run("r1", "check"), end("r1", "red"), run("r2", "check", { on: "base", head: HEAD("b") }), end("r2", "ok"), run("r3", "check"));
	assert.equal(lastOf(stepRuns(s, "j1", HEAD("d"), "check")), "open");
	assert.equal(lastOf(stepRuns(s, "j1", HEAD("b"), "check", "base")), "ok");
	assert.equal(secondRun(s, s.join!)?.run, "r3");
	const next = (r3: "ok" | "red") => ((x) => secondRun(x, x.join!)?.run)(state(on, ready("ea", "fix/a", HEAD("a")), join("j1", ["ea"]), round("j1", ["ea"]), run("r1", "check"), end("r1", "red"), run("r3", "check"), end("r3", r3), round("j1", ["ea"], HEAD("f"))));
	assert.deepEqual([next("ok"), next("red")], ["r3", undefined], "a green one counts for the join, a red one for its head");
});

test("a version that passes clears who was blamed beneath it, and what was tried on a tip counts until a go", () => {
	const all = [on, ready("ea", "fix/a", HEAD("a")), ready("eb", "fix/b", HEAD("c")), join("j1", ["ea"]), { ...merged("j1", ["ea"]), unchecked: true }, { ev: "blame", entry: "ea", why: { is: "read", text: "odd" }, run: "r1" }, { ev: "hold", on: "lane", why: { is: "another-tree" } }, join("j2", ["eb"], "v2"), round("j2", ["eb"]), { ev: "left", join: "j2", why: "another-tree", line: "odd" }, { ev: "hold", on: "lane", why: { is: "another-tree", tried: [{ place: 2, line: "odd" }] } }] as Body[];
	const s = state(...all);
	assert.deepEqual(s.tried, { tip: HEAD("b"), sets: [{ entries: ["eb"], line: "odd", since: true }] });
	assert.deepEqual([s.holds.lane!.since, tested(s, s.entries.ea!), s.entries.ea!.blamed], [7000, false, "r1"], "the same stop since then");
	assert.equal(state(...all, { ev: "go", on: "lane" }).tried, undefined);
	const good = state(...all, join("j3", ["eb"], "v2"), merged("j3", ["eb"], "v2"));
	assert.deepEqual([good.holds, tested(good, good.entries.ea!), good.entries.ea!.blamed, good.entries.ea!.why, good.owed.filter((o) => o.is === "blame")], [{}, true, undefined, undefined, []]);
	for (let cut = 0; cut <= all.length; cut++) assert.deepEqual(foldAll(lines(...all), JSON.parse(JSON.stringify(foldAll(lines(...all).slice(0, cut)))) as State), s, `cut at ${cut}`);
});

test("a stop for a fault on the base that somebody was told of is not told again in the same words, until a version passes or somebody says go", () => {
	const fault = (text: string): Body => ({ ev: "hold", on: "lane", why: { is: "another-tree", text } }), heard: Body = { ev: "told", of: 2, session: "lead-1", name: "lead", as: "lead" }, moved: Body = { ev: "go", on: "lane" }, go: Body & { by: string } = { ...moved, by: "session:lead-1" };
	const owes = (...bodies: (Body & { by?: string })[]) => state(on, fault("odd"), ...bodies).owed.filter((o) => o.is === "hold").length;
	assert.deepEqual([owes(heard, moved, fault("odd")), owes(moved, fault("odd")), owes(heard, moved, fault("worse")), owes(heard, go, fault("odd"))], [0, 1, 1, 1]);
	assert.equal(owes(heard, ready("ea", "fix/a", HEAD("a")), join("j1", ["ea"]), merged("j1", ["ea"]), fault("odd")), 1, "it passed in between");
	assert.equal(state(on, fault("odd"), heard, moved, fault("odd")).told[5]?.session, "lead-1", "who knows is still named");
});

test("the newest verdict on a commit decides, and one with a P1 is not good", () => {
	const v = (ok: boolean, level?: "P1" | "P2"): Body => ({ ev: "verdict", head: HEAD("a"), ok, findings: level ? [{ level, text: "x" }] : [] });
	assert.ok(goodVerdict(state(v(false), v(true, "P2")), HEAD("a")));
	assert.equal(goodVerdict(state(v(true), v(false)), HEAD("a")), undefined);
	assert.equal(goodVerdict(state(v(true, "P1")), HEAD("a")), undefined);
	assert.equal(goodVerdict(state(v(true)), HEAD("c")), undefined, "it counts for the head it names");
});

test("an event of an unknown type or a newer version is kept as such, and the rest still folds", () => {
	for (const line of ['{"v":1,"n":2,"at":5,"by":"sb","ev":"teleport"}', '{"v":2,"n":2,"at":5,"by":"sb","ev":"go","on":"lane"}', "{not json"]) {
		const s = fold(fold(EMPTY, lines(on)[0]!), parse(line));
		assert.ok(s.unknown, line);
		assert.ok(fold(s, { v: 1, n: 3, at: 6, by: "sb", ...ready("ea", "fix/a", HEAD("a")) } as ShipEvent).entries.ea);
	}
});

test("folding again, or from the state at any cut, gives the same state", () => {
	const all = lines(on, ready("ea", "fix/a", HEAD("a")), ready("eb", "fix/b", HEAD("c")), join("j1", ["ea"]), round("j1", ["ea"]), run("r1", "check"), end("r1", "red"), { ev: "back", entry: "ea", why: { is: "red" } }, { ev: "left", join: "j1", why: "empty" }, join("j2", ["eb"]), merged("j2", ["eb"]), { ev: "hold", on: "lane", why: { is: "refused" } });
	const whole = foldAll(all);
	for (let cut = 0; cut <= all.length; cut++) {
		const kept = JSON.parse(JSON.stringify(foldAll(all.slice(0, cut)))) as State;
		assert.deepEqual(foldAll(all, kept), whole, `cut at ${cut}`);
	}
	assert.deepEqual(trim(whole, 20_000), whole, "nothing is old yet");
	const later = trim(whole, 31 * 24 * 3600_000);
	assert.deepEqual([Object.keys(later.entries), later.merged, later.places], [[], 1, 2]);
});

test("what stops the lane beneath his pause is owed at once, and stands when he lifts the pause", () => {
	const pause: Body & { by: string } = { ev: "hold", on: "lane", why: { is: "hold" }, by: "boss" }, refused: Body = { ev: "hold", on: "lane", why: { is: "refused" } }, go: Body = { ev: "go", on: "lane" };
	const paused = state(on, pause, refused);
	assert.deepEqual([paused.holds.lane!.why.is, paused.holds.lane!.under!.why.is, paused.owed.map((o) => o.n)], ["hold", "refused", [3]]);
	const lifted = state(on, pause, refused, { ...pause, until: 9 }, go);
	assert.deepEqual([lifted.holds.lane!.why.is, lifted.owed.length], ["refused", 1], "also where he changed until when");
	assert.deepEqual([state(on, pause, refused, go, go).holds, state(on, pause, refused, go, go).owed], [{}, []]);
});

test("his pause over a stop of sb keeps that stop beneath, but not one that lifts by itself; a repaired base ends it there too", () => {
	const pause: Body & { by: string } = { ev: "hold", on: "lane", why: { is: "hold" }, by: "boss" }, go: Body = { ev: "go", on: "lane" }, stop = (is: "another-tree" | "not-now" | "base-red", until?: number): Body => ({ ev: "hold", on: "lane", why: { is }, ...(until ? { until } : {}) });
	const paused = state(on, stop("another-tree"), { ...pause, until: 9 });
	assert.deepEqual([paused.holds.lane!.why.is, paused.holds.lane!.until, paused.holds.lane!.under?.why.is, paused.owed.map((o) => o.n)], ["hold", 9, "another-tree", [2]]);
	assert.equal(state(on, stop("another-tree"), pause, { ...pause, until: 9 }, go).holds.lane?.why.is, "another-tree", "also where he changed until when");
	assert.deepEqual(state(on, stop("not-now", 9), pause, go).holds, {});
	assert.deepEqual(state(on, ready("ea", "fix/a", HEAD("a")), stop("base-red"), join("j1", ["ea"]), pause, merged("j1", ["ea"]), go).holds, {});
});

test("an entry that a version carries already is added to it, and repairs no red base", () => {
	const s = state(on, ready("ea", "fix/a", HEAD("a")), ready("eb", "fix/b", HEAD("c")), join("j1", ["ea"]), merged("j1", ["ea"]), { ev: "hold", on: "lane", why: { is: "base-red" } }, join("j2", ["eb"], "v2"), merged("j1", ["eb"]));
	assert.deepEqual([s.versions.map((v) => [v.version, v.entries, v.places.map((p) => p.place)]), s.merged, s.entries.eb!.state, s.entries.eb!.version, s.holds.lane?.why.is], [[["v1", ["ea", "eb"], [1, 2]]], 1, "merged", "v1", "base-red"]);
});

test("a blame whose reason is the deployer's words alone, as the first registries had it, reads as one for the deploy", () => {
	const s = state(on, ready("ea", "fix/a", HEAD("a")), join("j1", ["ea"]), merged("j1", ["ea"]), { ev: "blame", entry: "ea", target: "test", why: "its setting is missing" as never, run: "r1" });
	assert.deepEqual(s.entries.ea!.why, { is: "deploy", text: "its setting is missing" });
});
