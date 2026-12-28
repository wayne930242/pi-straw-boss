import assert from "node:assert/strict";
import { test } from "node:test";
import { type Facts, named, restNow, restOf, standing, STOP_MS, type Task, wireOf } from "../src/rest.ts";

// The one rule of why an agent rests (src/rest.ts; docs/specs/2026-12-24-ade.md §4).

const NOW = 1_800_000_000_000, MIN = 60_000;
/** An agent that stopped with three todos it can go on with, everything known and nothing running. */
const stopped = (over: Partial<Facts> = {}): Facts => ({ end: NOW - 6 * MIN, todo: { open: 3, free: 3 }, monitor: false, watches: [], loops: { n: 0 }, kids: [], places: [], ...over });
const why = (f: Facts) => ((r) => (typeof r === "object" ? r.why : r))(restOf(f, NOW));

test("the reasons in their order: each one hides those after it", () => {
	const all = stopped({ you: true, turn: true, monitor: true, loops: { n: 1, at: NOW + MIN }, places: [{ line: "box", at: "waiting", place: 3 }], kids: [{ who: "worker" }] });
	assert.equal(why(all), "you");
	assert.equal(why({ ...all, you: false }), "turn");
	const rest = { ...all, you: false, turn: false };
	assert.deepEqual(restOf(rest, NOW), { why: "line", who: "box", n: 3 });
	assert.deepEqual(restOf({ ...rest, places: [] }, NOW), { why: "watch", at: NOW + MIN }, "what it watches, with the next look");
	assert.deepEqual(restOf({ ...rest, places: [], monitor: false }, NOW), { why: "wake", at: NOW + MIN });
	assert.deepEqual(restOf({ ...rest, monitor: false, loops: { n: 0 } }, NOW), { why: "line", who: "box", n: 3 });
	assert.deepEqual(restOf({ ...rest, monitor: false, loops: { n: 0 }, places: [] }, NOW), { why: "wait", who: "worker" });
	assert.deepEqual(restOf(stopped(), NOW), { why: "stopped", end: NOW - 6 * MIN, n: 3 });
});

test("turn run inside a monitor: waiting outranks watching, using and offered do not", () => {
	for (const at of ["using", "offered", "waiting"] as const) {
		const f = stopped({ monitor: true, places: [{ line: "box", at }], watches: [{ who: "CI" }], loops: { n: 1 } });
		assert.equal(why(f), at === "waiting" ? "line" : "watch");
	}
});

test("every two reasons that can hold at once: the higher one is said", () => {
	const holds: [string, Partial<Facts>][] = [
		["you", { you: true }], ["turn", { turn: true }], ["line", { places: [{ line: "box", at: "waiting", place: 3 }] }], ["watch", { monitor: true }], ["wake", { loops: { n: 1, at: NOW + MIN } }], ["wait", { todo: { open: 2, free: 0, wait: { who: "vendor" } } }],
	];
	let pairs = 0;
	for (const [i, [high, a]] of holds.entries()) for (const [low, b] of holds.slice(i + 1)) (assert.equal(why(stopped({ ...b, ...a })), high, `${high} over ${low}`), pairs++);
	assert.equal(pairs, 15);
	// Work it could go on with never hides what runs or will wake it: "stopped" holds with none of them but its own.
	for (const [name, over] of holds.slice(0, 5)) assert.equal(why(stopped(over)), name, `${name}, with work it could go on with`);
});

test("stopped needs every fact: whatever runs, or will wake it, says something else", () => {
	for (const [name, over, is] of [
		["a monitor", { monitor: true }, "watch"], ["a subagent", { kids: [{}] }, "wait"], ["a loop with a time", { loops: { n: 1, at: NOW + 1 } }, "wake"], ["a loop that waits for an event", { loops: { n: 1 } }, "watch"],
		["a boss_watch", { watches: [{ who: "train-a", since: 5 }] }, "watch"], ["a place in a line", { places: [{ line: "box", at: "waiting" }] }, "line"], ["its own turn in a line", { places: [{ line: "box", at: "using" }] }, "using"],
		["a turn offered to it", { places: [{ line: "box", at: "offered" }] }, "using"], ["a quota pause with an end", { paused: NOW + 1 }, "wake"], ["nothing it can go on with", { todo: { open: 2, free: 0 } }, "wait"], ["nothing open", { todo: { open: 0, free: 0 } }, "none"],
	] as [string, Partial<Facts>, string][]) assert.equal(why(stopped(over)), is, name);
	assert.equal(why(stopped({ paused: NOW - 1 })), "stopped", "a pause that is over wakes nobody");
});

test("a fact that could not be read makes it unknown, never stopped", () => {
	for (const field of ["end", "todo", "watches", "loops", "places"] as const) assert.equal(restOf(stopped({ [field]: undefined }), NOW), undefined, field);
	assert.equal(why(stopped({ watches: undefined, monitor: true })), "watch", "what is known is still said");
});

test("just stopped until 5 minutes after the end of its turn, with no new record", () => {
	const r = restOf(stopped({ end: NOW }), NOW) as { why: "stopped"; end: number };
	assert.deepEqual([restNow(r, NOW + STOP_MS - 1), restNow(r, NOW + STOP_MS)], ["just", "stopped"]);
	assert.equal(restNow(undefined, NOW), "unknown");
	assert.equal(restNow({ why: "none" }, NOW), "none");
});

test("which todos can go on: a blocker, a wait, a time to come and a todo handed over hold one; what holds a blocker is named", () => {
	const t = (id: number, over: Partial<Task> = {}): Task => ({ id, subject: `t${id}`, status: "pending", ...over });
	const { open, free, held, due } = standing([
		t(1, { status: "completed" }), t(2, { blockedBy: [1] }), t(3, { waitsOn: "the vendor" }), t(4, { blockedBy: [3] }), t(5, { until: NOW + MIN }), t(6, { until: new Date(NOW - 1).toISOString() }),
		t(7, { blockedBy: [2] }), t(8, { blockedBy: [99] }), t(9, { status: "completed", riding: true, handed: "Integrator took it" }), t(10, { blockedBy: [9] }), t(11, { blockedBy: [12] }), t(12, { blockedBy: [11] }), t(13, { status: "in_progress" }),
	], NOW);
	assert.equal(open, 11);
	assert.deepEqual(free.map((x) => x.id), [2, 6, 8, 13]);
	assert.deepEqual(held.map(({ task, on, at }) => [task.id, on, at]), [[3, "the vendor", undefined], [4, "the vendor", undefined], [5, undefined, NOW + MIN], [7, "t2", undefined], [10, "Integrator took it", undefined], [11, undefined, undefined], [12, undefined, undefined]]);
	assert.equal(due, NOW + MIN, "the list is read again then");
});

test("whom a wait names: a live agent is a link; a code nobody can name says nothing", () => {
	const names = { units: [{ key: "0a1b2c3d-1", name: "api", doing: "t_aaaaaaaaaa" }, { key: "k2", name: "twin" }, { key: "k3", name: "twin" }], items: [{ id: "p_aaaaaaaaaa", subject: "Refund page" }] };
	assert.deepEqual(named("todo:0a1b2c3d#4", names), { who: "api", key: "0a1b2c3d-1" });
	assert.deepEqual(named("todo:t_aaaaaaaaaa", names), { who: "api", key: "0a1b2c3d-1" });
	assert.deepEqual(named("todo:t_bbbbbbbbbb", names), {});
	assert.deepEqual(named("item:p_aaaaaaaaaa", names), { who: "Refund page" });
	assert.deepEqual(named("ticket:MP-12 car:abcdef1", names), { who: "MP-12" });
	assert.deepEqual(named("car:abcdef1", names), {});
	assert.deepEqual(named("api", names), { who: "api", key: "0a1b2c3d-1" });
	assert.deepEqual(named("twin", names), { who: "twin" }, "two agents of one name: no link");
	assert.deepEqual(named("the vendor's answer", names), { who: "the vendor's answer" });
});

test("a wait for a time alone names nobody: its word `timer` is no name", () => {
	assert.deepEqual([named("timer", { units: [] }), named(" timer ", { units: [] }), named("timer fix", { units: [] })], [{}, {}, { who: "timer fix" }]);
});

test("a bridge's word is kept in shape or not at all", () => {
	const good = { turn: true, end: 1, loops: { n: 1, at: 2 }, todo: { open: 2, free: 1, wait: { on: "x\u0007y", at: 3 } }, held: [{ at: 1, until: 2, todo: 3 }], paused: 9, kids: 2 };
	assert.deepEqual(wireOf({ ...good, more: 1 }), { ...good, todo: { open: 2, free: 1, wait: { on: "x y", at: 3 } } });
	for (const bad of [undefined, null, [], "x", { end: "1" }, { turn: 1 }, { loops: { n: -1 } }, { todo: { open: 1 } }, { todo: { open: 1, free: 1, wait: { on: 5 } } }, { held: [{ at: 1 }] }, { held: Array(21).fill({ at: 1, until: 2 }) }]) assert.equal(wireOf(bad), undefined, JSON.stringify(bad));
});
