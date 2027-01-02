import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { summary } from "../src/boardlevels.ts";
import { World } from "./fakes.ts";
import { writeLine } from "./lines.ts";

test("only a local main's summary carries its background activity", () => {
	const row = { main: "ci", kind: null, state: "commanding", workspace: "", tab: "", items: [], activity: "waiting for CI" };
	assert.equal(summary({ ...row, session: "ci-session" }).activity, row.activity);
	assert.ok(!Object.hasOwn(summary(row), "activity"), "a remote turn has no local session selector");
});

test("40 mains with 30 items each: list has one physical line per main, query filters, detail opens just one", async (t) => {
	const world = new World(); t.after(() => world.stopAll());
	const tower = world.tower("tower-a", "wA:t9", "wA:p9"); await tower.start();
	for (let i = 0; i < 40; i++) {
		const who = i < 2 ? "duplicate" : `owner-${i}`, items = Array.from({ length: 30 }, (_, j) => ({ t: `checklist-${i}-${j}`, done: j < 7, ticket: `MP-${i}` }));
		const tab = `wA:t${100+i}`, pane = `wA:p${100+i}`;
		world.herdr.addTab(tab, who, pane);
		const a = world.agent({ id: `session-${i}`, name: who, pane, tab }); await a.start(); await a.promote();
		writeLine(join(world.stateDir, "board"), `session-${i}`, { now: `task ${i}`, items }, Date.now(), { who, count: { done: 7, total: 30 } });
	}
	const read = async (args: Record<string, unknown>) => {
		const r = await tower.tool("board_read", { scope: "local", ...args }), text = r.content.map(c => c.type === "text" ? c.text : "").join("");
		assert.deepEqual(r.details, JSON.parse(text)); return { text, hint: (r.details as { hint?: string }).hint, rows: (r.details as { local: { main: string; items?: unknown[]; count: { done: number; total: number } }[] }).local };
	};
	const list = await read({}), lines = list.text.split("\n");
	t.diagnostic(`list: ${lines.length} lines, ${list.text.length} characters for 40 mains × 30 items`);
	assert.ok(lines.length < 60, `list took ${lines.length} lines`);
	assert.equal(lines.filter(l => l.includes('"main":')).length, 40);
	assert.doesNotMatch(list.text, /checklist-/); assert.equal(list.rows.length, 40);
	assert.deepEqual(list.rows[0]!.count, { done: 7, total: 30 });
	for (const filter of [{ name: "OWNER-37" }, { ticket: "mp-37" }, { topic: "Owner-37" }]) {
		const q = await read({ level: "query", ...filter });
		assert.deepEqual(q.rows.map(r => r.main), ["owner-37"]); assert.doesNotMatch(q.text, /checklist-/);
	}
	for (const [topic, mains, said] of [["the owner 37 page", ["owner-37"], /^No topic matches .*by name/], ["billing export", [], /^No topic or main name matches "billing export"\. Try name:/]] as const) {
		const q = await read({ level: "query", topic });
		assert.deepEqual(q.rows.map(r => r.main), mains); assert.match(q.hint ?? "", said);
	}
	for (const name of ["owner-37", "session-37"]) {
		const d = await read({ level: "detail", name });
		assert.equal(d.rows.length, 1); assert.match(d.text, /checklist-37-0/); assert.doesNotMatch(d.text, /checklist-3-/);
	}
	assert.equal((await read({ level: "detail", name: "session-3" })).rows[0]?.main, "owner-3");
	await assert.rejects(read({ level: "detail", name: "duplicate" }), /ambiguous/i);
	await assert.rejects(read({ level: "detail", name: "absent" }), /no matching/i);
	await assert.rejects(read({ level: "detail" }), /name|selector/i);
});
