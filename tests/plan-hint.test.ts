import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { GRAPHS } from "../src/duty.ts";
import { PLAN_HINT_END, planHint, registerPlanHint } from "../src/planhint.ts";

// The planning rule when a main plans without a graph (docs/specs/2026-11-26-plan-graph-jit.md; boss 2026-11-26 「sb 在派工當下送規則」).

const PLANNING = readFileSync(new URL("../prompts/planning.md", import.meta.url), "utf8");
type Handler = (event: Record<string, unknown>, ctx?: unknown) => unknown;
type Task = { id: number; subject: string; status: string; graph?: string; metadata?: Record<string, unknown> };

function world(kind: string | undefined, skills: string[] = []) {
	const warnings: string[] = [], ctx = { ui: { notify: (msg: string) => warnings.push(msg) } };
	const handlers = new Map<string, Handler[]>();
	const pi = { getCommands: () => skills.map((name) => ({ source: "skill", name: `skill:${name}` })), on: (type: string, h: Handler) => void handlers.set(type, [...(handlers.get(type) ?? []), h]) };
	let k = kind;
	registerPlanHint(pi as never, () => k, () => PLANNING);
	let n = 0;
	/** A `todo` result whose details are the whole list after the call. */
	const todo = (input: Record<string, unknown>, tasks: Task[]) => {
		const event = { type: "tool_result", toolName: "todo", toolCallId: `t${++n}`, input, content: [{ type: "text", text: "ok" }], details: { tasks, nextId: tasks.length + 1 }, isError: false };
		const out = (handlers.get("tool_result") ?? []).map((h) => h(event)).find((x) => x !== undefined) as { content: { text: string }[] } | undefined;
		return out?.content.slice(1).map((c) => c.text);
	};
	return { todo, warnings, turn: () => handlers.get("before_agent_start")?.forEach((h) => h({}, ctx)), input: (source: string) => (handlers.get("input") ?? []).forEach((h) => h({ source })), kind: (v: string | undefined) => void (k = v), start: () => (handlers.get("session_start") ?? []).forEach((h) => h({}, ctx)) };
}
const create = { action: "create", subject: "insert" };
const plain = (id: number, status = "pending"): Task => ({ id, subject: `task ${id}`, status });
const graphed = (id: number, graph = "fan-out/fan-in"): Task => ({ ...plain(id), metadata: { graph } });

test("the block is planning.md §1 and §2 condensed from the file: every graph name exactly, the todo fields, and its end line, within 1.2 KB", () => {
	const block = planHint(PLANNING);
	for (const g of GRAPHS) assert.ok(!block.includes(`- ${g}:`), `does not restate ${g}`);
	for (const field of ["`subject`", "`owner`", "`description`", "`blockedBy`", "`check`", "`points`", "`metadata.checkpoint`", "- `graph`: exact name from `coordinating` section 1."]) assert.ok(block.includes(field), `names ${field}`);
	assert.ok(block.endsWith(PLAN_HINT_END));
	assert.ok(Buffer.byteLength(block) <= 1200, `the block is ${Buffer.byteLength(block)} bytes`);
	for (const line of block.split("\n").slice(1, -1)) assert.ok(PLANNING.includes(line.replace(/^(- )?(single-loop|fan-out\/fan-in|orchestrator-worker):/, "$1**$2**:").replace(/^(Name the graph|Write the plan as todos): /, "")) || /^(- `blockedBy`|- `check`)/.test(line), `from the file: ${line}`);
});

test("a planning.md that lost a section or a cut text is a file error, not a silent block", () => {
	assert.throws(() => planHint(PLANNING.replace("## 2. Write the plan as todos", "## Two")), /no section 2/);
	assert.throws(() => planHint(PLANNING.replace("Run the rest within the unattended capacity budget.", "")), /no longer hold/);
});

test("a main's first create with no graph gets the block once; the next create does not", () => {
	const w = world("coordinator");
	const first = w.todo({ action: "create", subject: "task 1" }, [plain(1)]);
	assert.equal(first?.length, 1);
	assert.ok(first![0].endsWith(PLAN_HINT_END));
	assert.equal(w.todo({ action: "create", subject: "task 2" }, [plain(1), plain(2)]), undefined);
});

test("a batch create with no graph gets the block", () => {
	const w = world("standing");
	assert.equal(w.todo({ action: "create", tasks: [{ subject: "a" }, { subject: "b" }] }, [plain(1), plain(2)])?.length, 1);
});

test("a create whose open todos name a graph gets nothing, nor does a list with nothing open, nor an update", () => {
	const w = world("coordinator");
	assert.equal(w.todo({ action: "create", subject: "task 1" }, [graphed(1), plain(2)]), undefined);
	assert.equal(w.todo({ action: "create", subject: "task 1" }, [plain(1, "completed")]), undefined);
	assert.equal(w.todo({ action: "update", id: 1, status: "in_progress" }, [plain(1, "in_progress")]), undefined);
	assert.equal(w.todo({ action: "create", subject: "train" }, [{ ...plain(1), metadata: { sb: { kind: "lane" } } }]), undefined, "a train step is no plan");
});

test("a todo's own `graph` field counts (pi-todo-ledger 0.4.0), and so does a legacy metadata.graph; a graph field that is no name of section 1 does not", () => {
	assert.equal(world("coordinator").todo({ action: "create", subject: "a", graph: "orchestrator-worker" }, [{ ...plain(1), graph: "orchestrator-worker" }]), undefined);
	assert.equal(world("coordinator").todo({ action: "create", subject: "a" }, [graphed(1, "single-loop")]), undefined);
	assert.ok(world("coordinator").todo({ action: "create", subject: "a", graph: "fan-out" }, [{ ...plain(1), graph: "fan-out" }]));
});

test("once more only after the open todos named a graph and then again named none", () => {
	const w = world("coordinator");
	assert.ok(w.todo({ action: "create", subject: "a" }, [plain(1)]));
	assert.equal(w.todo({ action: "create", subject: "b" }, [plain(1), plain(2)]), undefined);
	assert.equal(w.todo({ action: "update", id: 1, metadata: { graph: "single-loop" } }, [graphed(1, "single-loop"), plain(2)]), undefined);
	assert.equal(w.todo({ action: "create", subject: "c" }, [graphed(1, "single-loop"), plain(2), plain(3)]), undefined);
	assert.ok(w.todo({ action: "create", subject: "d" }, [{ ...graphed(1), status: "completed" }, plain(2, "completed"), plain(3, "completed"), plain(4)]), "a new plan with no graph");
	assert.equal(w.todo({ action: "create", subject: "e" }, [plain(4), plain(5)]), undefined);
});

test("a create during existing work carries §5 once per boss input, independent of graph advice", () => {
	for (const kind of ["coordinator", "standing"]) {
		const w = world(kind), running = { ...graphed(1), status: "in_progress" };
		assert.equal(w.todo(create, [running]), undefined, "the todo created by this call does not count");
		const block = w.todo(create, [running, plain(2)])?.[0];
		assert.ok(block?.includes("`coordinating` mid-plan insert step"));
		assert.ok(block?.includes("boss_rename"));
		assert.ok(block?.includes("once the tower records your topic, sb refuses its worker, worktree, or todo; while it is provisional, sb lets them through and tells you to ask the tower to confirm"), "§5 names the topic gate as it is"); // docs/specs/2026-11-30-topic-mains.md
		assert.ok(block?.includes("`call_tower` `why: route`"), "and how to send the work");
		assert.ok(Buffer.byteLength(block!) <= 1200);
		w.input("extension");
		assert.equal(w.todo(create, [running, plain(2), plain(3)]), undefined);
		w.input("interactive");
		assert.deepEqual(w.todo(create, [running, plain(2), plain(3), plain(4)]), [block]);
		assert.equal(world(kind).todo({ action: "create", tasks: [{subject: "a"}, {subject: "b"}] }, [running, plain(2)]), undefined);
	}
	for (const kind of [undefined, "member", "worker", "train", "integrator", "tower"]) assert.equal(world(kind).todo(create, [{ ...graphed(1), status: "in_progress" }, plain(2)]), undefined);
});

test("no member, worker, integrator, train, or tower gets it", () => {
	for (const kind of [undefined, "worker", "integrator"]) assert.equal(world(kind).todo({ action: "create", subject: "a" }, [plain(1)]), undefined, String(kind));
});

test("missing coordinating warns once for a main, including a late promotion, without blocking its plan", () => {
	for (const kind of ["coordinator", "standing", "integrator"]) {
		const w = world(undefined); w.start(); w.turn(); assert.deepEqual(w.warnings, []);
		w.kind(kind); w.turn(); w.turn(); assert.equal(w.warnings.length, 1); assert.match(w.warnings[0]!, /`coordinating` skill is not installed/);
		assert.equal(Boolean(w.todo(create, [plain(1)])), kind !== "integrator", "warnings do not change graph hint routing");
		const present = world(kind, ["coordinating"]); present.start(); present.turn(); assert.deepEqual(present.warnings, []);
		const missing = world(kind); missing.start(); missing.turn(); assert.equal(missing.warnings.length, 1);
	}
});
