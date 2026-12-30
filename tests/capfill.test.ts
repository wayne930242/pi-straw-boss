import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { capDir, PAUSE_EVENT, readCaps } from "../src/capacity.ts";
import { World } from "./fakes.ts";
import { HELD_EVENT } from "../src/snooze.ts";
import { ENTRY } from "../src/state.ts";

// A main's capacity file (src/capfill.ts): written from its todo list and the pause seam, the pause cleared by `resumed` or a new turn and kept across a /reload, the file gone at the quit.

let world = new World();
afterEach(async () => { await world.stopAll(); world = new World(); });
let clock = 1_800_000_000_000;
const now = () => (clock += 1000);
const capOf = (id: string) => readCaps(capDir(join(world.stateDir, "board"))).find((c) => c.session === id);
async function main(carry?: unknown[]) {
	const a = world.agent({ id: "a1", name: "api-main", pane: "wA:p1", tab: "wA:t1", deps: { now } });
	if (carry) a.entries.push(...(carry as never[]));
	await a.start();
	await a.promote();
	return a;
}
const setTodos = (a: { entries: unknown[] }, tasks: unknown[]) => a.entries.push({ customType: "rpiv-todo-state", data: { tasks, nextId: tasks.length + 1 } });

test("the todo list's points and the pause seam reach the capacity file; a new turn clears the pause, a /reload keeps it, the quit removes the file", async () => {
	const a = await main();
	setTodos(a, [
		{ id: 1, subject: "api", status: "in_progress", owner: "w-api", metadata: { points: 2 } },
		{ id: 2, subject: "page", status: "pending", blockedBy: [1] },
		{ id: 3, subject: "docs", status: "pending", metadata: { points: 0.5 } },
	]);
	await a.fire("turn_end");
	assert.deepEqual((({ doing, ready, open, pause }) => ({ doing, ready, open, pause }))(capOf("a1")!), { doing: [{ owner: "w-api", points: 2 }], ready: [{ todo: 3, points: 0.5 }], open: 3, pause: undefined });
	const until = Date.parse("2026-11-24T16:02:00Z");
	a.emit(PAUSE_EVENT, { v: 1, state: "paused", reason: "quota", until, detail: "weekly limit · resets Nov 24, 4pm" });
	assert.deepEqual((({ reason, until: u, detail }) => ({ reason, until: u, detail }))(capOf("a1")!.pause!), { reason: "quota", until, detail: "weekly limit · resets Nov 24, 4pm" });
	a.emit(PAUSE_EVENT, { v: 2, state: "resumed", reason: "quota" });
	assert.ok(capOf("a1")!.pause, "a payload of another version is ignored");
	const carry = [...a.entries];
	await a.stop("reload");
	const b = await main(carry);
	await b.fire("turn_end");
	assert.equal(capOf("a1")!.pause?.until, until, "a /reload keeps the pause");
	await b.fire("turn_start");
	assert.equal(capOf("a1")!.pause, undefined, "a new turn clears it");
	b.emit(PAUSE_EVENT, { v: 1, state: "paused", reason: "quota" });
	assert.ok(capOf("a1")!.pause);
	b.emit(PAUSE_EVENT, { v: 1, state: "resumed", reason: "quota" });
	assert.equal(capOf("a1")!.pause, undefined, "resumed clears it");
	await b.stop("quit");
	assert.equal(capOf("a1"), undefined, "the quit removes the file");
});

test("a member writes no capacity file", async () => {
	const a = world.agent({ id: "m1", name: "member", pane: "wA:p1", tab: "wA:t1", deps: { now } });
	await a.start();
	setTodos(a, [{ id: 1, subject: "x", status: "pending" }]);
	await a.fire("turn_end");
	a.emit(PAUSE_EVENT, { v: 1, state: "paused", reason: "quota" });
	assert.equal(capOf("m1"), undefined);
});

// The snoozable stale reminder (docs/specs/2026-11-28-stale-snooze.md): the main's open todos and its boss_snooze snoozes reach its capacity file, kept across a /reload; a todo's snooze goes with the todo.
test("boss_snooze: the open todos and the snoozes reach the capacity file; refused without a reason, with another field, on a todo not open, or on a key not watched", async () => {
	const ask = async (r: Record<string, unknown>) => (r.cmd === "watch-list" ? { ok: true, watches: [{ key: "train-a", until: clock + 3600_000 }], snoozes: true } : { ok: false, error: "not in this test" });
	const a = world.agent({ id: "a1", name: "api-main", pane: "wA:p1", tab: "wA:t1", deps: { now, ask } });
	await a.start();
	await a.promote();
	const heard: unknown[] = [];
	a.on(HELD_EVENT, (v) => heard.push(v));
	setTodos(a, [{ id: 1, subject: "done", status: "completed" }, { id: 3, subject: "deploy the api", status: "pending" }, { id: 5, subject: "review", status: "in_progress", metadata: { waitsOn: "boss" } }]);
	await a.fire("turn_end");
	assert.deepEqual(capOf("a1")!.todos, [{ id: 3, subject: "deploy the api" }, { id: 5, subject: "review", until: 8.64e15 }]);
	const said = await a.tool("boss_snooze", { why: "CI runs", for: "30m" });
	assert.match((said.content[0] as { text: string }).text, /^Reminder snoozed until \d\d:\d\d \("CI runs"\)\. If your open todos are still unanswered then, sb reminds you again; a new snooze of the main replaces this one\.$/);
	const s = capOf("a1")!.snoozes!;
	assert.deepEqual(s.map((x) => [x.why, x.until - x.at]), [["CI runs", 30 * 60_000]]);
	await a.tool("boss_snooze", { why: "lands next", watch: "train-a", todo: 3 });
	assert.deepEqual(capOf("a1")!.snoozes!.map((x) => [x.why, x.todo, x.watch]), [["CI runs", undefined, undefined], ["lands next", 3, "train-a"]]);
	assert.deepEqual(heard.at(-1), { snoozes: capOf("a1")!.snoozes }, "its bridge hears of them (restfacts.ts)");
	for (const [input, error] of [[{ for: "30m" }, /why/], [{ why: "x", for: "1h", todo: 1 }, /no open todo #1/], [{ why: "x", watch: "other" }, /start boss_watch on it first/]] as const)
		await assert.rejects(a.tool("boss_snooze", input as never), error, JSON.stringify(input));
	const carry = [...a.entries];
	await a.stop("reload");
	const b = world.agent({ id: "a1", name: "api-main", pane: "wA:p1", tab: "wA:t1", deps: { now } }), again: { snoozes?: unknown[] }[] = [];
	b.on(HELD_EVENT, (v) => again.push(v as { snoozes?: unknown[] }));
	b.entries.push(...(carry as never[]));
	await b.start();
	await b.promote();
	await b.fire("turn_end");
	assert.equal(capOf("a1")!.snoozes?.length, 2, "a /reload keeps the snoozes");
	assert.equal(again.at(-1)?.snoozes?.length, 2, "and tells the new bridge");
	setTodos(b, [{ id: 3, subject: "deploy the api", status: "completed" }]);
	await b.fire("turn_end");
	assert.deepEqual(capOf("a1")!.snoozes!.map((x) => x.why), ["CI runs"], "a todo's snooze goes with the todo");
});

// Review snooze-review F003, F004, F006: a server of an older build drops the snoozes it reads, a write that fails keeps nothing, and a todo past the first 100 is still a todo.
test("boss_snooze: refused when no server answers or the server is older than snoozes, and when the file cannot be written; a todo past the 100th is snoozed and kept", async () => {
	let reply: { ok: boolean; [k: string]: unknown } | undefined = { ok: true, watches: [] };
	const ask = async () => (reply ? reply : Promise.reject(new Error("no server")));
	const a = world.agent({ id: "a1", name: "api-main", pane: "wA:p1", tab: "wA:t1", deps: { now, ask } });
	await a.start();
	await a.promote();
	setTodos(a, Array.from({ length: 101 }, (_, i) => ({ id: i + 1, subject: `t${i + 1}`, status: "pending" })));
	await a.fire("turn_end");
	assert.equal(capOf("a1")!.todos?.length, 101, "every open todo reaches the file");
	await assert.rejects(a.tool("boss_snooze", { why: "CI runs", for: "30m" }), /older pi-straw-boss/, "a server without snoozes");
	reply = { ok: true, watches: [], snoozes: false };
	await assert.rejects(a.tool("boss_snooze", { why: "CI runs", for: "30m" }), /does not run the stale reminder/, "a slot whose server runs no reminder (snooze-review2 F004)");
	reply = undefined;
	await assert.rejects(a.tool("boss_snooze", { why: "CI runs", for: "30m" }), /no sb server answers/);
	assert.equal(capOf("a1")!.snoozes, undefined, "nothing was kept");
	reply = { ok: true, watches: [], snoozes: true };
	await a.tool("boss_snooze", { why: "the last one", for: "30m", todo: 101 });
	assert.deepEqual(capOf("a1")!.snoozes!.map((s) => s.todo), [101]);
	const dir = capDir(join(world.stateDir, "board"));
	rmSync(dir, { recursive: true, force: true });
	writeFileSync(dir, "not a folder");
	await assert.rejects(a.tool("boss_snooze", { why: "CI runs", for: "30m" }), /could not be written/);
	rmSync(dir, { force: true });
});

// Review snooze-review2 F001: the capacity file was written from the display parser, which reads a ledger's first 200 records, so 200 completed todos hid the pending one after them.
test("capacity reads the whole ledger: 200 completed todos and then a pending one count open 1, and that todo can be snoozed", async () => {
	const ask = async () => ({ ok: true, watches: [], snoozes: true });
	const a = world.agent({ id: "a1", name: "api-main", pane: "wA:p1", tab: "wA:t1", deps: { now, ask } });
	await a.start();
	await a.promote();
	setTodos(a, [...Array.from({ length: 200 }, (_, i) => ({ id: i + 1, subject: `done ${i + 1}`, status: "completed" })), { id: 201, subject: "the open one", status: "pending", metadata: { points: 2 } }]);
	await a.fire("turn_end");
	const cap = capOf("a1")!;
	assert.deepEqual([cap.open, cap.todos, cap.ready], [1, [{ id: 201, subject: "the open one" }], [{ todo: 201, points: 2 }]]);
	await a.tool("boss_snooze", { why: "after the release", for: "1h", todo: 201 });
	assert.deepEqual(capOf("a1")!.snoozes!.map((s) => s.todo), [201]);
});

// snooze-review2 F005: the main asked the server, was demoted while it waited, and still confirmed the snooze; a later promotion wrote it.
test("boss_snooze: a main demoted while the server is asked is refused, and nothing is kept for a later promotion", async () => {
	let b: ReturnType<typeof world.agent> | undefined, a: ReturnType<typeof world.agent> | undefined;
	const ask = async (r: Record<string, unknown>) => {
		if (r.cmd === "watch-list" && b) {
			await b.command(""); // another session of the tab takes the main over meanwhile (/boss forces it)
			for (let i = 0; i < 100 && a!.tokens.sb_role === "main"; i++) await new Promise((r) => setTimeout(r, 20));
			assert.notEqual(a!.tokens.sb_role, "main", "the old main learned it was replaced");
		}
		return { ok: true, watches: [], snoozes: true };
	};
	a = world.agent({ id: "a1", name: "api-main", pane: "wA:p1", tab: "wA:t1", deps: { now, ask } });
	await a.start();
	await a.promote();
	setTodos(a, [{ id: 3, subject: "deploy the api", status: "pending" }]);
	await a.fire("turn_end");
	b = world.agent({ id: "b1", name: "other", pane: "wA:p2", tab: "wA:t1", deps: { now, ask: async () => ({ ok: true, watches: [], snoozes: true }) } });
	await b.start();
	await assert.rejects(a.tool("boss_snooze", { why: "CI runs", for: "30m" }), /main/);
	assert.equal(capOf("a1")?.snoozes, undefined, "nothing was kept");
	b = undefined;
	await a.promote();
	await a.fire("turn_end");
	assert.equal(capOf("a1")?.snoozes, undefined, "a later promotion writes none");
});

// B1 (docs/specs/2026-12-02-todo-pool.md §8): the board line the auto-fill wrote to the board folder is the capacity file's `line` now; one file per main, one writer.
test("B1: the main's line (now, items, count, who, plan) is in its capacity file, its age moves only with its text", async () => {
	const a = await main();
	a.name = "api work";
	setTodos(a, [{ id: 1, subject: "schema", status: "completed" }, { id: 2, subject: "writer", status: "in_progress", activeForm: "writing the writer" }]);
	await a.fire("turn_end");
	const l = capOf("a1")!.line!;
	assert.deepEqual([l.now, l.items, l.count, l.who, l.plan?.nodes.map((n) => n.id)], ["api work: writing the writer", [{ t: "writer", done: false }, { t: "schema", done: true }], { done: 1, total: 2 }, "api work", [2]]);
	a.emit(PAUSE_EVENT, { v: 1, state: "paused", reason: "quota" });
	assert.equal(capOf("a1")!.line!.at, l.at, "a pause moves the file, not the line's age");
});

// B2 (docs/specs/2026-12-02-todo-pool.md §8): the snooze has a tool of its own, and the line has no hand-written override.
test("B2: a main has boss_snooze and no board_set", async () => {
	const a = await main();
	assert.ok(a.tools.has("boss_snooze"), "boss_snooze");
	assert.ok(!a.tools.has("board_set"), "no board_set");
});

// RV-F002: a /reload keeps the line's own age, and a main that handed over writes no line (G4).
test("B1: a /reload keeps line.at when the text is unchanged; a main with saved.successor writes no line", async () => {
	const a = await main();
	setTodos(a, [{ id: 1, subject: "Ship", status: "in_progress" }]);
	await a.fire("turn_end");
	const at = capOf("a1")!.line!.at;
	const carry = [...a.entries];
	await a.stop("reload");
	const b = await main(carry);
	clock += 600_000;
	await b.fire("turn_end");
	assert.equal(capOf("a1")!.line!.at, at, "the reloaded line keeps its age");
	// The same main after boss_handover: its saved state names a successor (restored from its session entry at the reload).
	const handed = [...b.entries, { customType: ENTRY, data: { successor: { pane: "wA:p9", tab: "wA:t9", at: clock, main: "next" } } }];
	await b.stop("reload");
	const c = await main(handed as never[]);
	setTodos(c, [{ id: 1, subject: "Ship", status: "in_progress" }, { id: 2, subject: "More", status: "pending" }]);
	await c.fire("turn_end");
	assert.equal(capOf("a1")!.line, undefined, "a handed-over main has no line");
});
