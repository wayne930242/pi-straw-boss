import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createFork, forksDir, readFork } from "../src/fork.ts";
import { ledgerList, registerForkImport } from "../src/forkimport.ts";
import { rememberForkPriority } from "../src/forktext.ts";
import { handoverSnapshot } from "../src/handovertodo.ts";
import { type Change, openReader } from "../src/history.ts";
import { createBriefChecks } from "../src/host/brief-checks.ts";
import { todoSnapshot } from "../src/peertargets.ts";
import { registerPlanHint } from "../src/planhint.ts";
import { latestCopy } from "../src/server/poolwatch.ts";
import { snapshotOfBranch, snapshotScan, todoOfBranch } from "../src/todo.ts";
import { sessionTasks } from "../src/todoledger.ts";
import { readBoard } from "../src/train/board.ts";
import { header, lines, message, user } from "./sessions.ts";
import { sb } from "./train-fixtures.ts";
import { cleanup, rig } from "./train-guard-rig.ts";

const dir = mkdtempSync(join(process.env.SB_TEST_ROOT!, "todos-"));
after(() => { cleanup(); rmSync(dir, { recursive: true, force: true }); });
const sessionId = "session1", uid = "t_abcdefghij", moveId = "12345678-1234-4567-abcd-123456789abc";
const parent = { session: "/work/main.jsonl", item: uid };
const task = (id: number, subject: string, status = "pending") => ({ id, subject, status });
const entry = (id: string, parentId: string | null, customType: string, data: unknown) => ({ type: "custom", customType, data, id, parentId, timestamp: "2026-12-12T16:00:00.000Z" });
const full = (id: string, parentId: string | null, tasks: unknown[], fields = {}) => entry(id, parentId, "todo/v1", { v: 1, tasks, nextId: tasks.length + 1, sessionId, ...fields });
const delta = (id: string, parentId: string | null, base: string, changes: unknown[], fields = {}) => entry(id, parentId, "todo/delta-v1", { v: 1, base, changes, sessionId, nextId: 2, ...fields });
const old = { ...task(1, "old"), owner: "was", metadata: { waitsOn: "old wait" } };
const start = full("a", null, [old], { parent, receivedMoves: [moveId] });
const now = { ...task(1, "new", "in_progress"), uid, anchor: "npm run focused" };
const other = task(2, "next"), display = { tasks: [task(1, "display")], nextId: 2 };
const result = (id: string, prev: string) => message(id, prev, { role: "toolResult", toolName: "todo", content: [], details: display });

test("a delta replaces whole tasks and headers, appends in supplied order and leaves the checkpoint intact", () => {
	const branch = [start, result("r", "a"), delta("b", "r", "a", [task(3, "third"), now, other], { nextId: 4 }), entry("c", "b", "rpiv-todo-state", display)];
	const tasks = [now, task(3, "third"), other];
	assert.deepEqual(snapshotOfBranch(branch), { v: 1, sessionId, nextId: 4, tasks });
	assert.deepEqual(handoverSnapshot(snapshotOfBranch(branch)).data, { v: 1, nextId: 4, tasks });
	assert.deepEqual(ledgerList(branch), { tasks });
	assert.deepEqual(todoOfBranch(branch), { done: 0, total: 3, now: "new", doing: 1, doingUid: uid });
	assert.deepEqual(snapshotOfBranch([start]), { v: 1, sessionId, nextId: 2, tasks: [old], parent, receivedMoves: [moveId] });
	const tombstone = { ...now, status: "deleted" };
	const end = [...branch, delta("d", "c", "b", [tombstone], { nextId: 4, receivedMoves: [moveId], parent })];
	assert.deepEqual(ledgerList(end), { tasks: [tombstone, ...tasks.slice(1)], receivedMoves: [moveId] });
	assert.deepEqual(snapshotOfBranch([...end, full("reset", "d", [])]), { v: 1, tasks: [], sessionId, nextId: 1 });
});

test("a bad delta contributes nothing, cannot be a base, and leaves the last valid entry available", () => {
	const b = delta("b", "a", "a", [now]);
	const bad = [
		{ v: 2 }, { base: "a" }, { base: "missing" }, { sessionId: 3 }, { nextId: 0 }, { changes: null },
		{ receivedMoves: [42] }, { parent: { item: uid } }, { changes: [old, old] }, { changes: [old, { ...other, points: -1 }] },
	];
	for (const fields of bad) {
		const scan = snapshotScan(), branch = [start, b, delta("x", "b", "b", [old], fields), delta("z", "x", "x", [old])];
		assert.deepEqual(ledgerList(branch)?.tasks, [now], JSON.stringify(fields));
		assert.deepEqual(scan(branch), { v: 1, nextId: 2, sessionId, tasks: [now] });
		branch.push(delta("ok", "z", "b", [other], { nextId: 3 }));
		assert.deepEqual(scan(branch), { v: 1, nextId: 3, sessionId, tasks: [now, other] });
	}
	assert.equal(ledgerList([b]), undefined);
	assert.equal(snapshotOfBranch([start, { ...b, id: undefined }]), start.data);
	const ambiguous = full("a", null, [old, old]);
	assert.equal(snapshotOfBranch([ambiguous, b]), ambiguous.data);
	assert.deepEqual(snapshotOfBranch([result("r", "a"), b]), display, "orphan delta: keep legacy rpiv fallback");
});

test("an invalid allocator or delta field never advances the base, even when its other rows are valid", () => {
	const bad = [
		{ changes: [task(5, "collision")], nextId: 3 }, { changes: [], nextId: 1 }, { receivedMoves: ["not a move id"] },
		...[{ uid: "bad" }, { origin: { session: "" } }, { moved: {} }, { graph: "fan-out" }, { check: { commands: [""] } },
			{ evidence: [{ command: "test", result: "pass", at: "now", ref: "two words" }] }].map(extra => ({ changes: [{ ...now, ...extra }] })),
	];
	for (const fields of bad) {
		const branch = [start, delta("bad", "a", "a", [now], fields)];
		assert.equal(snapshotOfBranch(branch), start.data, JSON.stringify(fields));
		branch.push(delta("good", "bad", "a", [other], { nextId: 3 }));
		assert.deepEqual(ledgerList(branch)?.tasks, [old, other]);
	}
});

test("partial tool rows never count as a legacy list, even without a checkpoint", async t => {
	const partial = message("p", "r", { role: "toolResult", toolName: "todo", details: { partial: true, tasks: [now], nextId: 2 } });
	const branch = [result("r", "a"), partial], path = join(dir, "partial.jsonl");
	writeFileSync(path, lines([header(sessionId), ...branch]));
	const reader = openReader(path);
	t.after(() => reader.stop());
	assert.equal((await reader.todos())?.[0]?.subject, "display");
	assert.equal(snapshotOfBranch([partial]), undefined);
	assert.equal(snapshotScan()(branch), display);
});

test("only 31 accepted deltas per checkpoint, across every prefix and branch switch", () => {
	const scan = snapshotScan(), branch = [start];
	let prev = "a";
	const tasks: ReturnType<typeof task>[] = [old];
	for (let i = 1; i <= 65; i++) {
		const id = `d${i}`, n = 1 + (i * 17 % (tasks.length + 1));
		const next = task(n, `進度 ${i}\n\"`, i % 2 ? "completed" : "pending");
		if (i === 32) branch.push(full(id, prev, [...tasks]));
		else {
			if (i < 64) tasks[n - 1] = next;
			branch.push(delta(id, prev, prev, [next], { nextId: Math.max(n, tasks.length) + 1 }));
		}
		prev = id;
		const expected = full(id, "", tasks).data;
		assert.deepEqual(scan([...branch]), expected, `incremental #${i}`);
		assert.deepEqual(snapshotOfBranch(branch), expected, `cold #${i}`);
	}
	assert.equal(scan([start]), start.data);
	assert.deepEqual(scan([start, delta("f", "a", "a", [now])]), full("f", "a", [now]).data);
	assert.equal(scan([start, delta("g", "a", "f", [old])]), start.data, "no sibling base");
});

test("an invalid delta uses no slot; all file readers stop at 31 until a new valid checkpoint", async t => {
	const branch = [start, delta("bad", "a", "missing", [old])];
	for (let i = 1; i <= 31; i++) branch.push(delta(`d${i}`, i === 1 ? "bad" : `d${i - 1}`, i === 1 ? "a" : `d${i - 1}`, [{ ...claimed, subject: `step ${i}` }]));
	const path = join(dir, "depth.jsonl");
	writeFileSync(path, lines([header(sessionId), ...branch]));
	const reader = openReader(path);
	t.after(() => reader.stop());
	assert.equal((await reader.todos())?.[0]?.subject, "step 31");
	appendFileSync(path, lines([full("invalid", "d31", [], { nextId: 0 }), delta("extra", "invalid", "d31", [completed])]));
	const check = async (subject: string) => {
		assert.equal((await reader.todos())?.[0]?.subject, subject);
		assert.equal(sessionTasks(path, sessionId)[0]?.subject, subject);
		assert.deepEqual(todoSnapshot(path)?.tasks, sessionTasks(path, sessionId));
		assert.equal(latestCopy(path, "work", 2)?.subject, subject);
	};
	await check("step 31");
	appendFileSync(path, lines([full("reset", "extra", [old]), delta("fresh", "reset", "reset", [completed])]));
	await check("new");
});

test("hot reads keep the snapshot on ordinary appends and never re-open the old checkpoint", () => {
	let reads = 0;
	const watched = { ...start, get data() { reads++; return start.data; } };
	const branch: unknown[] = [watched], scan = snapshotScan(), brief = createBriefChecks();
	const session = { getBranch: () => [...branch], getSessionId: () => sessionId };
	scan(branch); brief.row(uid, session);
	const before = reads;
	branch.push(delta("b", "a", "a", [now]));
	const current = scan(branch);
	assert.equal(brief.row(uid, session)?.subject, "new");
	branch.push(result("r", "b"));
	assert.equal(scan([...branch]), current);
	assert.match(brief(uid, session)!, /Your check: npm run focused/);
	assert.equal(reads, before);
});

const claimed = { ...now, metadata: { pool: { item: "work", claim: 2 } } };
const completed = { ...claimed, status: "completed", evidence: [{ command: "npm test", result: "pass", at: "2026-12-12T16:00:00.000Z", sha: "abc" }] };
const forked = [header(sessionId), start, delta("b", "a", "a", [claimed]), user("q", "b", "x".repeat((1 << 20) + 9)), delta("c", "q", "b", [completed]),
	full("sibling", "a", [{ ...claimed, subject: "sibling" }]), delta("bad", "c", "sibling", [old]), result("leaf", "bad")];
for (const reader of ["session import", "peer lookup", "pool claim"] as const) test(`${reader} follows pi parents across chunks, not the newest physical ledger entry`, () => {
	const path = join(dir, `${reader}.jsonl`);
	writeFileSync(path, lines(forked) + '{"type":"custom"');
	if (reader === "session import") {
		assert.deepEqual(sessionTasks(path, sessionId), [completed]);
		assert.deepEqual(sessionTasks(path, "another"), []);
	} else if (reader === "peer lookup") assert.deepEqual(todoSnapshot(path)?.tasks, [completed]);
	else {
		assert.deepEqual(latestCopy(path, "work", 2), completed);
		assert.equal(latestCopy(path, "work", 1), undefined);
		writeFileSync(path, lines([...forked, full("clear", "leaf", [])]));
		assert.deepEqual(latestCopy(path, "work", 2), completed, "last snapshot carrying this claim on the same branch");
	}
	writeFileSync(path, lines([...forked, user("back", "a", "rewind")]));
	assert.equal(latestCopy(path, "work", 2), undefined, "claim on a sibling only");
	assert.deepEqual(todoSnapshot(path)?.tasks, [old]);
});

test("history reads the active branch initially, then emits delta-only updates and resets on a branch change", async t => {
	const path = join(dir, "history.jsonl");
	writeFileSync(path, lines(forked));
	const reader = openReader(path), changes: Change[] = [];
	t.after(() => reader.stop());
	reader.subscribe(c => changes.push(c));
	await reader.ready;
	assert.equal((await reader.todos())?.[0]?.status, "completed");
	appendFileSync(path, lines([delta("more", "leaf", "c", [other], { nextId: 3 })]));
	await reader.page();
	assert.deepEqual(changes.at(-1)?.todos?.map(t => t.subject), ["new", "next"]);
	appendFileSync(path, lines([delta("switch", "a", "a", [task(1, "fork")])]));
	await reader.page();
	assert.equal(changes.at(-1)?.reset, true);
	assert.equal(changes.at(-1)?.todos?.[0]?.subject, "fork");
	appendFileSync(path, lines([full("large", "switch", [{ ...other, description: "x".repeat(1 << 20) }], { nextId: 3 }), delta("after", "large", "large", [task(2, "after")], { nextId: 3 })]));
	assert.equal((await reader.todos())?.[0]?.subject, "after", "a checkpoint larger than a chat preview still supplies its base");
});

test("the source's moved tombstone is read from a delta, and the recipient uses its ledger rather than the display result", async () => {
	const to = "new-main", movePath = join(dir, "move.json"), source = { id: sessionId, name: "source", cwd: dir, workspace: "w" };
	createFork(forksDir(dir), { v: 1, id: to, source, ids: [1], tasks: [now], topic: { name: "work", scope: "work", repos: [] }, why: "split", replies: [], step: "opened", at: 1, asks: 1, moveId, movePath });
	const metadata = { priority: "urgent", ticket: "ticket-1" }, moved = { from: sessionId, to, moveId, at: "2026-12-12T16:00:00.000Z", status: now.status };
	rememberForkPriority(dir, { getSessionId: () => sessionId, getBranch: () => [start, delta("b", "a", "a", [{ ...now, status: "deleted", metadata, moved }])] }, to);
	assert.deepEqual(readFork(forksDir(dir), to)?.tasks, [{ ...now, metadata }]);
	const origin = { session: sessionId, id: 1 }, branch = () => [full("m", null, [old], { sessionId: to }), delta("n", "m", "m", [{ ...other, origin }], { sessionId: to, nextId: 3, receivedMoves: [moveId] })];
	const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
	const pi = { on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, handler) };
	registerForkImport({ pi, s: { branch }, guiDir: dir, me: () => to, cfg: { now: () => 2 } } as never, { callTower: async () => "" } as never);
	await handlers.get("tool_result")!({ toolName: "todo", input: { action: "import", path: movePath, append: true }, details: { tasks: [{ ...task(9, "stale"), origin }] } }, { cwd: dir });
	assert.deepEqual(readFork(forksDir(dir), to)?.imported?.ids, [{ from: 1, to: 2 }]);
});

test("the planning hint and train board never prefer display rows to the committed list", async () => {
	const r = rig({ todo: "ledger" });
	r.entries.push(start, delta("b", "a", "a", [{ ...now, metadata: { sb: sb() } }]));
	const event = { toolName: "todo", input: { action: "create" }, content: [], details: display };
	await r.fire("tool_result", event);
	const board = readBoard(r.boardFile);
	assert.ok(board.ok);
	assert.equal(board.board.steps[0]?.status, "in_progress");
	let hook: ((event: unknown, ctx: unknown) => unknown) | undefined;
	registerPlanHint({ on: (name: string, h: typeof hook) => { if (name === "tool_result") hook = h; } } as never, () => "coordinator", () => { throw new Error("a train step should not prompt for a graph"); });
	assert.equal(hook!(event, r.ctx), undefined);
});
