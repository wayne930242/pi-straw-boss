import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { forAllies } from "../src/board.ts";
import { deriveBoard } from "../src/boardauto.ts";
import { PLAN } from "../src/boardplan.ts";
import { capDir, capOfTodos, capTasksOf, readCaps } from "../src/capacity.ts";
import { type Todo, todosOf } from "../src/items.ts";
import { sanitizeHistory } from "../src/server/operatesanitize.ts";
import { snapshotOfBranch, todoOfBranch } from "../src/todo.ts";
import { historyScan } from "../src/todo/history.ts";
import { World } from "./fakes.ts";
import { El, sessionGlobals } from "./fake-dom.ts";

sessionGlobals();
const { layersOf, planOfTodos } = await import("../gui/plangraph.ts");
const { drawTodos } = await import("../gui/bars.ts");
const { m } = await import("../gui/paraglide/messages.js");
const task = (id: number, extra = {}) => ({ id, subject: `task ${id}`, status: "pending" as const, ...extra });
const snapshot = (tasks: unknown[]) => ({ v: 1, nextId: tasks.length + 1, tasks });
const checkpoint = (tasks: unknown[]) => ({ type: "custom", customType: "todo/v1", id: "a", data: snapshot(tasks) });
const board = (tasks: unknown[]) => deriveBoard({ name: "main", todos: todosOf(snapshot(tasks), "board") })!;
const ids = (rows: readonly { id: number }[]) => rows.map(t => t.id);
const plan = (tasks: unknown[]) => ids(board(tasks).plan!.nodes);
const history = (tasks: unknown[]) => historyScan()([0], [{ todo: "ledger", len: 1 }], async () => checkpoint(tasks));

test("Ledger placements survive delta replay; a temporary prerequisite advances once without changing the journal", () => {
	const start = checkpoint([task(1), task(2), task(3, { order: 0 })]);
	assert.deepEqual(plan(start.data.tasks), [3, 1, 2]);
	const delta = { type: "custom", customType: "todo/delta-v1", id: "b", data: { v: 1, sessionId: "test", base: "a", nextId: 5, changes: [task(4, { order: 1 })] } };
	const saved = snapshotOfBranch([start, delta]) as { tasks: Todo[] };
	assert.deepEqual(ids(saved.tasks), [1, 2, 3, 4]);
	assert.deepEqual(plan(saved.tasks), [3, 4, 1, 2]);
	const moved = [task(1), task(2), task(3, { order: -1, blockedBy: [4] }), task(4)];
	assert.deepEqual(plan(moved), [4, 3, 1, 2]);
	assert.deepEqual(plan([task(1), task(2), task(3, { order: -1 }), task(4)]), [3, 1, 2, 4]);
	assert.deepEqual(ids(moved), [1, 2, 3, 4]);
});

test("finite positions, ID ties, missing positions and shared prerequisites in saved rather than edge order", () => {
	const rows = [task(1, { order: "-3" }), task(2, { order: NaN }), task(3, { order: Infinity }), task(4, { order: 1.5 }), task(5, { order: 1.5, blockedBy: [1] }), task(6, { order: -0.5, blockedBy: [5, 4, 1, 4] })];
	assert.deepEqual(plan(rows), [4, 1, 5, 6, 2, 3]);
	assert.deepEqual(board(rows).text.items.map(i => i.t), [4, 1, 5, 6, 2, 3].map(id => `task ${id}`));
	assert.equal(board(rows).text.now, "main: next task 4");
});

test("the next suggestion skips waits, future deadlines and open blockers, but not expired deadlines or closed blockers", () => {
	const held = [task(1, { order: 1, blockedBy: [3] }), task(2, { metadata: { until: "9999-01-01" } }), task(3, { metadata: { waitsOn: "boss" } })];
	const d = board([...held, task(4, { metadata: { until: "2000-01-01" }, blockedBy: [5, 6] }), task(5, { status: "completed" }), task(6, { status: "deleted" })]);
	assert.equal(d.text.now, "main: next task 4");
	assert.deepEqual(d.count, { done: 1, total: 5 });
	assert.deepEqual(ids(d.plan!.nodes), [3, 1, 2, 4]);
	assert.doesNotMatch(board(held).text.now, /next|done/);
	const cycle = board([task(1, { order: 0, blockedBy: [2] }), task(2, { blockedBy: [1] }), task(3)]);
	assert.equal(cycle.text.now, "main: next task 3");
	assert.deepEqual(ids(cycle.plan!.nodes).sort(), [1, 2, 3]);
});

test("an active summary does not reorder either checklist or graph layer; an operated session keeps that order too", async () => {
	const rows = [task(1, { status: "in_progress", owner: "worker", activeForm: "building" }), task(2), task(3, { order: 0 }), task(4, { order: 1, blockedBy: [3] })];
	const d = board(rows);
	assert.equal(d.text.now, "main: building");
	assert.deepEqual(d.text.items.map(i => i.t), [3, 4, 1, 2].map(id => `task ${id}`));
	const todos = (await history(rows))!;
	assert.deepEqual(ids(todos), [3, 4, 1, 2]);
	const same = (s: string) => s;
	const remote = sanitizeHistory({ key: "s", items: [], reset: true, todos }, { key: same, base: same, tab: same, bad: assert.fail }) as { todos: Todo[] };
	for (const p of [d.plan!, planOfTodos(todos)!, planOfTodos(remote.todos)!]) {
		assert.deepEqual(ids(p.nodes), [3, 4, 1, 2]);
		assert.deepEqual(layersOf(p.nodes).map(ids), [[3, 1, 2], [4]]);
	}
});

test("order is applied to all predecessors before the 50-edge, 200-row and plan cuts, without recursion", async () => {
	const n = 12_000;
	const rows = Array.from({ length: n }, (_, i) => task(i + 1, { ...(i === 0 && { order: 0 }), ...(i < n - 1 && { blockedBy: [i + 2] }) }));
	const shown = (await history(rows))!;
	assert.equal(shown.length, 200);
	assert.equal(planOfTodos(shown)!.cut, n - PLAN.nodes);
	assert.deepEqual(ids(shown.slice(0, 3)), [n, n - 1, n - 2]);
	assert.deepEqual(ids(planOfTodos(shown)!.nodes), Array.from({ length: PLAN.nodes }, (_, i) => n - i));
	const fan = [task(1, { order: -1, blockedBy: Array.from({ length: 60 }, (_, i) => i + 2) }), ...Array.from({ length: 59 }, (_, i) => task(i + 2)), task(61, { order: 1 })];
	assert.deepEqual(plan(fan).slice(0, 3), [61, 2, 3]);
});

test("the written board finds eligible work even beyond 200 waits; counts survive a file read and only the count reaches allies", async () => {
	const world = new World();
	try {
		const a = world.agent({ id: "a1", name: "main", pane: "wA:p1", tab: "wA:t1" });
		await a.start(); await a.promote();
		const rows = [...Array.from({ length: 225 }, (_, i) => task(i + 1, { metadata: { waitsOn: "boss" } })), task(226, { status: "completed" }), task(227), task(228, { order: 0, blockedBy: [229] }), task(229, { metadata: { waitsOn: "review" } })];
		const { data, customType } = checkpoint(rows);
		const view = new El("div"), box = new El("details"), summary = new El("summary");
		box.className = "todos";
		summary.append(new El("b"), new El("span"));
		box.append(summary, new El("ol")); view.append(box);
		drawTodos(view as never, await history(rows));
		assert.equal(summary.querySelector("b")!.textContent, m.todos_count({ done: 1, total: 229 }));
		assert.equal(box.querySelector(".plan-cut")!.textContent, m.plan_cut({ count: 228 - PLAN.nodes }));
		a.entries.push({ customType, data });
		await a.fire("turn_end");
		const cap = readCaps(capDir(join(world.stateDir, "board"))).find(c => c.session === "a1")!, line = cap.line!;
		assert.equal(line.now, "main: next task 227");
		assert.deepEqual(line.items.slice(0, 2).map(i => i.t), ["task 229", "task 228"]);
		assert.equal(line.items.length, 8);
		assert.deepEqual(ids(line.plan!.nodes).slice(0, 3), [229, 228, 1]);
		assert.equal(line.plan!.cut, 228 - PLAN.nodes);
		assert.deepEqual(line.count, { done: 1, total: 229 });
		assert.deepEqual(forAllies({ ...line, src: "todo" }), { now: "main (1/229)", items: [] });
		const facts = capOfTodos(capTasksOf(data), data);
		assert.deepEqual([cap.open, cap.ready, cap.doing], [facts.open, facts.ready, facts.doing]);
	} finally { await world.stopAll(); }
});

test("without a position legacy ID and active order hold, and train step summaries never follow display order", () => {
	const rows = [task(2, { order: null }), task(1, { blockedBy: [2] })];
	assert.deepEqual(plan(rows), [1, 2]);
	assert.equal(board(rows).text.now, "main: next task 1");
	const metadata = { sb: { kind: "check" } };
	assert.deepEqual(ids(todoOfBranch([checkpoint([task(1, { metadata }), task(2, { metadata, order: -1 })])])!.steps!), [1, 2]);
});

test("the todo entries read ahead at once stay under about 4 MB, and one larger entry is still read", async () => {
	const MB = 1 << 20, entries = Array.from({ length: 12 }, () => ({ todo: "ledger" as const, len: 3 * MB })), sizes: number[] = [];
	let held = 0;
	await historyScan<(typeof entries)[number]>()(entries.map((_, i) => i), entries, async (e) => { sizes.push((held += e.len)); await new Promise((done) => setImmediate(done)); held -= e.len; return undefined; });
	assert.equal(sizes.length, 12);
	assert.equal(Math.max(...sizes), 6 * MB, "two at once: the second one passes the bound, no third is added");
});

test("in a list of more than 200 what is open stays, and of what is done the newest", () => {
	const tasks = Array.from({ length: 267 }, (_, i) => ({ id: i + 1, subject: `t${i + 1}`, status: i === 3 || i >= 260 ? "in_progress" : "completed" })), rows = todosOf({ nextId: 268, tasks })!;
	assert.equal(rows.length, 200);
	assert.deepEqual(rows.filter((t) => t.status === "in_progress").map((t) => t.id), [4, 261, 262, 263, 264, 265, 266, 267]);
	assert.deepEqual([rows[0]!.id, rows[1]!.id], [4, 69], "in their order");
	const many = Array.from({ length: 250 }, (_, i) => ({ id: i + 1, subject: `t${i + 1}`, status: i === 0 ? "in_progress" : "pending" })), shown = todosOf({ nextId: 251, tasks: many })!;
	assert.deepEqual([shown.length, shown[0]!.id, shown[1]!.id], [200, 1, 52], "work in progress never falls out");
});
