import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { World } from "./fakes.ts";
import { attachLedger } from "./ledger-fake.ts";
import { repos } from "./topic-fixture.ts";

// The advice on waits that sb adds to a `todo` result (src/pool/timehint.ts): once a day for the same waits, again when another joins them, and none for a standing main.

const HOUR = 3_600_000, start = Date.parse("2026-01-02T03:04:05Z"), HINT = /unclear wait|Only long waits/;

async function main(t: TestContext) {
	const w = new World(), clock = { at: start };
	t.after(() => w.stopAll());
	await w.tower("tower-wA", "wA:t9", "wA:p9").start();
	const a = w.agent({ id: "waiter", pane: "wA:p1", tab: "wA:t1", deps: { now: () => clock.at } });
	a.cwd = repos().wt; a.file = join(w.stateDir, `date_${a.id}.jsonl`);
	attachLedger(a, join(w.stateDir, "moves"));
	await a.start(); await a.promote(); await a.run();
	/** One `todo` call as the session sees it: what sb adds to its result, if anything. */
	const todo = async (input: Record<string, unknown>) => {
		const result = await a.tool("todo", input), event = await a.fireChained("tool_result", { toolName: "todo", toolCallId: "x", input, ...result, isError: false });
		return (event.content as { text: string }[]).map((c) => c.text).filter((x) => HINT.test(x));
	};
	const wait = (subject: string) => todo({ action: "create", subject, metadata: { until: new Date(clock.at + 90 * 24 * HOUR).toISOString() } }), list = () => todo({ action: "list" });
	return { a, clock, wait, list, todo };
}

test("the advice on the same waits comes once in 24 hours, whatever else changes, and once more when a new wait joins", async (t) => {
	const m = await main(t);
	assert.match((await m.wait("first")).join(), /unclear wait: #1 first/);
	for (let i = 0; i < 3; i++) (m.clock.at += 2 * HOUR, assert.deepEqual(await m.list(), []));
	assert.deepEqual(await m.todo({ action: "update", id: 1, subject: "first, reworded" }), [], "the words of a wait are no new wait");
	assert.match((await m.wait("second")).join(), /#1 .*#2 second/);
	assert.deepEqual(await m.todo({ action: "update", id: 2, status: "completed" }), [], "one less is nothing new");
	m.clock.at += 24 * HOUR - 1;
	assert.deepEqual(await m.list(), []);
	m.clock.at += 1;
	assert.match((await m.list()).join(), /unclear wait: #1 /);
});

test("a reload of the tab brings no advice back", async (t) => {
	const m = await main(t);
	assert.equal((await m.wait("first")).length, 1);
	await m.a.fire("session_shutdown", { reason: "reload" });
	await m.a.fire("session_start", { reason: "reload" });
	assert.deepEqual(await m.list(), []);
});

test("a standing main gets no advice on its waits; once it coordinates again it does", async (t) => {
	const m = await main(t);
	await m.a.tool("boss_duty", { duty: "standing", reason: "watch" });
	assert.deepEqual([await m.wait("first"), await m.wait("second")], [[], []]);
	await m.a.tool("boss_duty", { duty: "coordinator", reason: "back" });
	assert.match((await m.list()).join(), /#1 first; #2 second/);
});
