import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, mock, test } from "node:test";
import { capDir, readCaps } from "../src/capacity.ts";
import { ticketIndex, TICKETS } from "../src/ticketindex.ts";
import { World } from "./fakes.ts";

// The ticket index of a main's capacity file (docs/specs/2026-12-09-owner-lookup.md, slice 2): every open todo with a ticket, then the done ones, 64 at most, each with the time its ticket was first seen on that todo, kept across a
// /reload. It is built only when the todo list changed, and no reader of the board or the device row carries it (tests/ally-egress.test.ts).

let world = new World();
afterEach(async () => { mock.restoreAll(); await world.stopAll(); world = new World(); });
let clock = 1_800_000_000_000;
const now = () => clock;
const raw = (id: string) => JSON.parse(readFileSync(join(capDir(join(world.stateDir, "board")), `${id}.json`), "utf8")) as { tickets?: { id: string; todo: number; status: string; owner?: string; agent?: string; since: number }[]; line?: { items: unknown[]; plan?: { nodes: { id: number }[] } } };
async function main(carry?: unknown[]) {
	const a = world.agent({ id: "a1", name: "api-main", pane: "wA:p1", tab: "wA:t1", deps: { now } });
	if (carry) a.entries.push(...(carry as never[]));
	await a.start();
	await a.promote();
	return a;
}
const setTodos = (a: { entries: unknown[] }, tasks: unknown[]) => a.entries.push({ customType: "rpiv-todo-state", data: { tasks, nextId: tasks.length + 1 } });
/** 35 todos: #3 done with a ticket, #30 pending with a ticket and a bound child, the rest open with none. */
const list = (ticket30 = "MP-30") => Array.from({ length: 35 }, (_, i) => i + 1).map((id) => ({
	id, subject: `step ${id}`, status: id === 3 ? "completed" : "pending",
	...(id === 3 ? { metadata: { ticket: "MP-3" } } : id === 30 ? { owner: "w-30", metadata: { ticket: ticket30, herdr: { id: "wA:p9", name: "w-30" } } } : {}),
}));

test("a todo past the board's 8 items and 20 plan nodes is indexed with its ticket; open ones first, then done; since is kept across a /reload", async () => {
	const a = await main();
	setTodos(a, list());
	await a.fire("turn_end");
	const file = raw("a1");
	assert.ok(file.line!.items.length <= 8 && file.line!.plan!.nodes.every((n) => n.id !== 30), "the line does not reach todo #30");
	assert.deepEqual(file.tickets, [{ id: "MP-30", todo: 30, status: "pending", owner: "w-30", agent: "wA:p9", since: clock }, { id: "MP-3", todo: 3, status: "completed", since: clock }]);
	assert.equal("tickets" in readCaps(capDir(join(world.stateDir, "board"))).find((c) => c.session === "a1")!, false, "the capacity readers leave it out");
	const carry = [...a.entries];
	await a.stop("reload");
	clock += 60_000;
	const b = await main(carry);
	setTodos(b, list().map((t) => (t.id === 30 ? { ...t, status: "in_progress" } : t)));
	await b.fire("turn_end");
	assert.deepEqual(raw("a1").tickets?.map((t) => [t.todo, t.status, t.since]), [[30, "in_progress", clock - 60_000], [3, "completed", clock - 60_000]], "the first sight stays");
	// Another ticket on the same todo is a new sight.
	setTodos(b, list("MP-31"));
	await b.fire("turn_end");
	assert.deepEqual(raw("a1").tickets?.map((t) => [t.id, t.since]), [["MP-31", clock], ["MP-3", clock - 60_000]]);
});

test("a refresh with the same todo list does not build the index again; at most 64 rows", async () => {
	const builds = mock.method(ticketIndex, "build");
	const a = await main();
	setTodos(a, list());
	await a.fire("turn_end");
	const once = builds.mock.callCount();
	assert.ok(once >= 1);
	for (let i = 0; i < 5; i++) await a.fire("tool_execution_end");
	assert.equal(builds.mock.callCount(), once, "no new todo snapshot, no new index");
	setTodos(a, Array.from({ length: 100 }, (_, i) => ({ id: i + 1, subject: `t${i + 1}`, status: i % 2 ? "completed" : "pending", metadata: { ticket: `T-${i + 1}` } })));
	await a.fire("tool_execution_end");
	assert.equal(builds.mock.callCount(), once + 1);
	const rows = raw("a1").tickets!;
	assert.equal(rows.length, TICKETS);
	assert.deepEqual(rows.slice(0, 50).every((r) => r.status === "pending"), true, "the 50 open ones first");
});
