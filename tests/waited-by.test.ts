import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { capDir, writeCap } from "../src/capacity.ts";
import { recordPath } from "../src/roles.ts";
import { World } from "./fakes.ts";
import { attachLedger } from "./ledger-fake.ts";
import { repos } from "./topic-fixture.ts";

// A main whose todo others wait for sees who, once, in the result of its next `todo` call (src/pool/waitedby.ts).

const NOW = Date.parse("2026-12-29T04:00:00Z"), waiter = "01a2b1d5-0000-7000-8000-000000000001";
async function owner(t: TestContext) {
	const w = new World(); t.after(() => w.stopAll());
	await w.tower("tower-wA", "wA:t9", "wA:p9").start();
	const a = w.agent({ id: "01a29cc3-0000-7000-8000-000000000002", name: "release desk", pane: "wA:p1", tab: "wA:t1", deps: { now: () => NOW } });
	a.cwd = repos().wt; a.file = join(w.stateDir, `date_${a.id}.jsonl`);
	const ledger = attachLedger(a, join(w.stateDir, "moves"));
	await a.start(); await a.promote(); await a.run();
	const todo = async (input: Record<string, unknown>) => {
		const result = await a.tool("todo", input), event = await a.fireChained("tool_result", { toolName: "todo", toolCallId: "x", input, ...result, isError: false });
		return (event.content as { text: string }[]).map((c) => c.text).filter((x) => /others wait/.test(x)).join("\n");
	};
	const waits = (links: string[], id = 698) => writeCap(capDir(join(w.stateDir, "board")), { v: 1, session: waiter, updated: NOW, open: 1, doing: [], ready: [], waits: [{ id, uid: id === 698 ? "t_abcdefghij" : "t_abcdefghik", links }], line: { at: NOW, now: "x", items: [], who: "integ moldplan" } });
	return { w, a, ledger, todo, waits };
}

test("the owner of a todo hears once who waits for it, by its uid or its number, again for another waiter, and not after a reload", async (t) => {
	const { a, ledger, todo, waits } = await owner(t);
	assert.equal(await todo({ action: "create", subject: "Weekly cut" }), "");
	const uid = ledger.state.tasks[0]!.uid!;
	waits([`todo:${uid}`]);
	assert.match(await todo({ action: "list" }), /#1 "Weekly cut" ← 01a2b1d5 #698 \(integ moldplan\)/);
	assert.equal(await todo({ action: "list" }), "");
	await a.fire("session_shutdown", { reason: "reload" }); await a.fire("session_start", { reason: "reload" });
	assert.equal(await todo({ action: "list" }), "");
	waits(["todo:01a29cc3#1"], 700);
	assert.match(await todo({ action: "list" }), /← 01a2b1d5 #700/);
	await todo({ action: "update", id: 1, status: "completed" });
	waits([`todo:${uid}`], 701);
	assert.equal(await todo({ action: "list" }), "", "a finished todo keeps nobody waiting");
});

test("a waiter that sb put away waits all the same, and is named as parked", async (t) => {
	const { w, ledger, todo } = await owner(t); await todo({ action: "create", subject: "Weekly cut" });
	const file = join(w.stateDir, `date_${waiter}.jsonl`), uid = ledger.state.tasks[0]!.uid!, tasks = [{ id: 698, uid: "t_abcdefghij", subject: "ship", status: "pending", metadata: { waitsOn: `todo:${uid}` } }];
	writeFileSync(file, `${JSON.stringify({ type: "custom", id: "a", parentId: null, customType: "todo/v1", data: { v: 1, sessionId: waiter, tasks, nextId: 999 } })}\n`);
	writeFileSync(recordPath(w.stateDir, file), JSON.stringify({ role: "main", pane: "p", tab: "t", workspace: "wB", at: 1, file, ended: { at: NOW, reason: "parked" }, park: { session: waiter, name: "integ moldplan", why: "waits", until: NOW + 86_400_000, links: [`todo:${uid}`], tickets: [] } }));
	assert.match(await todo({ action: "list" }), /#1 "Weekly cut" ← 01a2b1d5 #698 \(integ moldplan, parked\)/);
	assert.equal(await todo({ action: "list" }), "");
});
