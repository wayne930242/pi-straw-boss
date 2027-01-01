import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { type TestContext, test } from "node:test";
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
		assert.ok(block?.includes("workers, worktrees and todos proceed with a notice. Only the tower can confirm or widen your topic."), "§5 names the topic gate as it is"); // docs/specs/2026-11-30-topic-mains.md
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

// The `coordinating` skill on the first result that starts or hands out work (boss 1/1 「交接、壓縮 以後這種狀況會比較明顯」): the order to run it stood in the system prompt, and 52 of 98 launching sessions never read it.
const SKILL = "---\nname: coordinating\ndescription: d\n---\n\n# Coordinating\n\nPlace checkpoints.\n";
const HEAD = "sb: this is the whole `coordinating` skill";
type Call = { tool: string; input?: Record<string, unknown>; isError?: boolean; details?: unknown; parent?: string };
const launch: Call = { tool: "subagent", input: { name: "a" } };
const starts: Call = { tool: "todo", input: { action: "update", id: 1, status: "in_progress" }, details: { tasks: [{ ...graphed(1), status: "in_progress" }], nextId: 2 } };

/** A session with its branch: each turn stores one assistant message, runs the result hooks of all its calls, then stores the results, as pi does. */
function desk(t: TestContext, kind: string | null = "coordinator") {
	const dir = mkdtempSync(join(homedir(), "desk-")), file = join(dir, "skills", "coordinating", "SKILL.md");
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, SKILL);
	const branch: Record<string, unknown>[] = [], skill = { path: file as string | undefined };
	let n = 0;
	const add = (entry: Record<string, unknown>) => void branch.push({ id: `e${++n}`, ...entry });
	const say = (role: string, content: unknown, extra?: Record<string, unknown>) => add({ type: "message", message: { role, content, ...extra } });
	const ctx = { cwd: dir, ui: { notify() {} }, sessionManager: { getBranch: () => branch } };
	/** The extension loaded anew over the same branch, as `/reload` or a new process has it. */
	const load = () => {
		const handlers = new Map<string, Handler[]>();
		const pi = { getCommands: () => (skill.path ? [{ source: "skill", name: "skill:coordinating", sourceInfo: { path: skill.path } }] : []), on: (type: string, h: Handler) => void handlers.set(type, [...(handlers.get(type) ?? []), h]) };
		registerPlanHint(pi as never, () => kind ?? undefined, () => PLANNING);
		handlers.get("session_start")?.forEach((h) => h({}, ctx));
		return handlers;
	};
	let handlers = load();
	/** What sb added to each call's result. */
	const turn = (...calls: Call[]) => {
		const ids = calls.map((_, i) => `c${n}-${i}`);
		say("assistant", calls.map((c, i) => ({ type: "toolCall", id: ids[i], name: c.tool, arguments: c.input ?? {} })));
		const results = calls.map((c, i) => {
			if (c.tool === "todo") add({ type: "custom", customType: "rpiv-todo-state", data: c.details }); // the list as the tool stored it while it ran
			const event = { type: "tool_result", toolName: c.tool, toolCallId: ids[i]!, ...(c.parent ? { parentToolCallId: c.parent } : {}), input: c.input ?? {}, content: [{ type: "text", text: "ok" }], details: c.details ?? {}, isError: c.isError ?? false };
			const out = (handlers.get("tool_result") ?? []).map((h) => h(event, ctx)).find((x) => x !== undefined) as { content: { type: string; text: string }[] } | undefined;
			return { event, content: out?.content ?? event.content };
		});
		for (const { event, content } of results) say("toolResult", content, { toolCallId: event.toolCallId, toolName: event.toolName, details: event.details, isError: event.isError });
		return results.map((r) => r.content.slice(1).map((c) => c.text));
	};
	/** How many of the calls' results carry the skill. */
	const carried = (...calls: Call[]) => turn(...calls).flat().filter((text) => text.startsWith(HEAD)).length;
	return { dir, file, branch, skill, add, say, turn, carried, reload: () => void (handlers = load()) };
}

test("the first result of a coordinator or standing main that starts or hands out work carries the whole coordinating skill, once", (t) => {
	const first: Call[] = [launch, { tool: "subagent_resume" }, { tool: "boss_pair" }, { tool: "todo", input: create, details: { tasks: [graphed(1)], nextId: 2 } }, { tool: "todo", input: { action: "create", tasks: [{ subject: "a" }] } }, { tool: "todo", input: { action: "import" } }, starts];
	for (const kind of ["coordinator", "standing"]) for (const call of first) {
		const d = desk(t, kind), block = d.turn(call)[0]!.find((text) => text.startsWith(HEAD))!;
		const [line, blank, ...body] = block.split("\n");
		assert.ok(line!.includes(d.file) && /holds from now on/.test(line!) && /need not (be )?open/.test(line!), line);
		assert.equal(blank, "");
		assert.equal(body.join("\n"), "# Coordinating\n\nPlace checkpoints.", "the file's text, without its frontmatter");
		assert.equal(d.carried(launch), 0, `${kind} ${call.tool}`);
	}
	const idle: Call[] = [{ tool: "todo", input: { action: "update", id: 1, status: "completed" } }, { tool: "todo", input: { action: "list" } }, { tool: "bash", input: { command: "ls" } }, { tool: "subagent_steer" }, { tool: "subagents_list" }];
	assert.equal(desk(t).carried(...idle), 0);
	for (const kind of [null, "worker", "integrator", "releaser"]) assert.equal(desk(t, kind).carried(launch, starts), 0, String(kind)); // null: a member, a train, a tower
});

test("after a compaction it comes once more", (t) => {
	const d = desk(t);
	assert.equal(d.carried(launch), 1);
	d.add({ type: "compaction", summary: "s", firstKeptEntryId: "e1" });
	assert.equal(d.carried(launch), 1);
	assert.equal(d.carried(launch), 0);
});

test("a takeover's session gets it once in all: a todo set in progress, then a launch; one that holds the text already gets nothing", (t) => {
	const d = desk(t);
	d.add({ type: "custom", customType: "straw-boss", data: { rotation: { from: "old" } } });
	d.say("user", "Straw Boss: Docs (session old) started this session in the same pane with boss_rotate");
	assert.equal(d.carried(starts), 1);
	assert.equal(d.carried(launch), 0);
	const held = desk(t);
	held.turn({ tool: "read", input: { path: held.file } }); // carried along into the successor's branch
	held.add({ type: "custom", customType: "straw-boss", data: { rotation: { from: "old" } } });
	assert.equal(held.carried(starts, launch), 0);
});

test("a new session start with nothing read brings it; /reload does not while it is in view", (t) => {
	const d = desk(t);
	assert.equal(d.carried(launch), 1);
	d.reload();
	assert.equal(d.carried(launch), 0);
	d.branch.length = 0; d.reload(); // /new
	assert.equal(d.carried(launch), 1);
});

test("a read or bash call on the file, or /skill:coordinating, since the last compaction counts as read", (t) => {
	const seen: ((d: ReturnType<typeof desk>) => void)[] = [
		(d) => d.turn({ tool: "read", input: { path: d.file } }),
		(d) => d.turn({ tool: "read", input: { path: relative(d.dir, d.file), offset: 1 } }),
		(d) => d.turn({ tool: "read", input: { path: `~/${relative(homedir(), d.file)}` } }),
		(d) => d.turn({ tool: "bash", input: { command: `sed -n 1,80p ${d.file}` } }),
		(d) => d.turn({ tool: "bash", input: { command: `cat ~/${relative(homedir(), d.file)}` } }),
		(d) => d.say("user", [{ type: "text", text: `<skill name="coordinating" location="${d.file}">\nbody\n</skill>\n\ngo on` }]),
	];
	for (const [i, read] of seen.entries()) { const d = desk(t); read(d); assert.equal(d.carried(launch), 0, String(i)); }
	const unseen: ((d: ReturnType<typeof desk>) => void)[] = [
		(d) => d.turn({ tool: "read", input: { path: d.file }, isError: true }),
		(d) => d.turn({ tool: "read", input: { path: join(d.dir, "skills", "coding", "SKILL.md") } }),
		(d) => d.turn({ tool: "bash", input: { command: "grep -r coordinating src" } }),
		(d) => d.say("user", "run coordinating"),
		(d) => (d.turn({ tool: "read", input: { path: d.file } }), d.add({ type: "compaction" })),
	];
	for (const [i, read] of unseen.entries()) { const d = desk(t); read(d); assert.equal(d.carried(launch), 1, String(i)); }
});

test("a failed launch, or one a script makes (the model sees no result of it), carries nothing and does not use it up", (t) => {
	const d = desk(t);
	assert.equal(d.carried({ ...launch, isError: true }), 0);
	assert.equal(d.carried({ ...launch, details: { error: "herdr not available" } }), 0);
	assert.equal(d.carried({ ...launch, parent: "c0/1" }), 0);
	assert.equal(d.carried(launch), 1);
});

test("the calls of one message get it once between them", (t) => {
	assert.deepEqual(desk(t).turn(launch, launch, starts).map((added) => added.length), [1, 0, 0]);
});

test("a skill that is not loaded or cannot be read adds nothing", (t) => {
	const d = desk(t);
	d.skill.path = undefined;
	assert.equal(d.carried(launch), 0);
	d.skill.path = join(d.dir, "gone", "SKILL.md");
	assert.deepEqual(d.turn(launch), [[]]);
});

test("beside the skill, planning.md's graph block keeps its todo fields alone: no rule stands in both", (t) => {
	const plainTodo: Call = { tool: "todo", input: create, details: { tasks: [plain(1)], nextId: 2 } };
	const [skill, hint, ...rest] = desk(t).turn(plainTodo)[0]!;
	assert.ok(skill!.startsWith(HEAD));
	assert.deepEqual(rest, []);
	assert.ok(hint!.endsWith(PLAN_HINT_END));
	for (const field of ["`subject`", "`owner`", "`description`", "`blockedBy`", "`graph`", "`check`", "`points`", "`metadata.checkpoint`"]) assert.ok(hint!.includes(field), `names ${field}`);
	for (const rule of [/promised outcome/, /required output/, /artifact path/, /`visual` verdict/, /checkpoint todo ID/, /one todo per task/]) assert.doesNotMatch(hint!, rule);
	const [launched, beside] = desk(t).turn(launch, plainTodo);
	assert.ok(launched![0]!.startsWith(HEAD));
	assert.deepEqual(beside, [hint], "the skill on another result of the same message counts too");
	const read = desk(t);
	read.turn({ tool: "read", input: { path: read.file } });
	assert.deepEqual(read.turn(plainTodo)[0], [planHint(PLANNING)], "with the skill read, the block stands as it was");
});
