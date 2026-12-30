import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { bindOp } from "@weihung1017/work-store/rules";
import { AUTO_FILE, seal } from "../src/autostate.ts";
import { poolKey, readItems, storeOf } from "../src/pool/store.ts";
import { World } from "./fakes.ts";
import { attachLedger } from "./ledger-fake.ts";
import { repos } from "./topic-fixture.ts";

const now = Date.parse("2026-01-02T03:04:05Z"), minute = 60_000;
const iso = (minutes: number) => new Date(now + minutes * minute).toISOString();

async function rig(t: TestContext, uncertain = false) {
	const w = new World(), { sb, wt } = repos(), store = storeOf(sb), key = poolKey(sb).key;
	t.after(() => w.stopAll());
	store.init({ root: sb }); store.setBinding({ source: "linear", targets: ["APP"] });
	// A slip leaves only from a checkout whose apps.json names its app (sliphome.ts).
	mkdirSync(join(sb, ".straw-boss"), { recursive: true });
	writeFileSync(join(sb, ".straw-boss", "apps.json"), JSON.stringify({ apps: [{ name: "parser", path: ".", tests: { fast: ["bun test"] }, integration: { base: "main", skill: "release", stages: ["merge"], accept: [], targets: {} } }] }));
	w.herdr.workspace("wA").worktree = { checkout_path: sb };
	await w.tower("tower-wA", "wA:t9", "wA:p9").start();
	const a = w.agent({ id: "poster", pane: "wA:p1", tab: "wA:t1", deps: { now: () => now } });
	a.cwd = wt; a.file = join(w.stateDir, `date_${a.id}.jsonl`);
	const ledger = attachLedger(a, join(w.stateDir, "moves"));
	await a.start(); await a.promote(); await a.run();
	const creates: string[] = [];
	a.on("teamwork:create", value => {
		const req = value as { item: string; out?: unknown };
		creates.push(req.item);
		req.out = Promise.resolve().then(() => {
			if (uncertain && creates.length === 2) return { refusal: "ttt create did not finish within 180 s." };
			store.transactSteps(req.item, "sync", [r => bindOp(r, { id: "APP-1", source: "linear", target: "APP", cache: { type: "unstarted" } }, store.info()!, now)]);
			return { ticket: "APP-1" };
		});
	});
	return { a, w, store, key, ledger, creates };
}

test("bound project: a mixed move to the pool, one ticket at exactly 24h, a shared slip and replay", async t => {
	const { a, w, store, key, ledger, creates } = await rig(t);
	const input = { action: "create", tasks: [45, 1440].map(minutes => ({ subject: `private ${minutes}`, metadata: { until: iso(minutes) } })) };
	const created = await a.tool("todo", input);
	const event = await a.fireChained("tool_result", { toolName: "todo", toolCallId: "create", input, ...created, isError: false });
	const text = (event.content as { text: string }[]).map(c => c.text).join("\n");
	assert.match(text, /Stay open: unclear wait: #1 private 45; #2 private 1440\./);
	assert.doesNotMatch(text, /"action":"move"/, "a dated wait is no longer sent to the pool by itself (0.193.0); the move still works when the main asks for it");
	const call = { action: "move", ids: [1, 2], to: "pool" };
	assert.deepEqual(creates, []);
	const follow = async () => {
		const moved = await a.call("todo", call);
		assert.equal(moved.isError, false);
		const { movePath } = moved.result.details as { movePath: string };
		return a.call("pool", { action: "post", move: movePath });
	};
	const posted = await follow();
	assert.equal(posted.isError, false);
	const { items: [short, long] } = posted.result.details as { items: [string, string] };
	assert.deepEqual(creates, [long]);
	assert.equal(store.get(long)?.remote?.id, "APP-1");
	const head = "a".repeat(40);
	const slip = await a.call("call_tower", { why: "shared", reply: false, message: `car: parser | tickets: ${short} | branch: fix/parser | head: ${head} | coordinator: ${a.id}` });
	assert.equal(slip.isError, false);
	assert.deepEqual(store.get(short)?.local.cars, [head]);
	assert.deepEqual((await follow()).result.details, { items: [] });
	await a.fire("agent_end");
	const items = readItems(w.stateDir, key);
	assert.equal(items.length, 2);
	for (const [i, id] of [short, long].entries()) {
		const it = items.find(x => x.id === id)!, source = ledger.state.tasks[i]!;
		assert.equal(source.status, "deleted"); assert.equal(it.movedUid, source.uid);
		assert.equal(it.until, Date.parse(String(source.metadata?.until)));
	}
	assert.deepEqual(creates, [long]);
});

test("wrap lists bound, uncertain and pending moves without retrying ticket creation or publishing private fields", async t => {
	const { a, w, store, key, ledger, creates } = await rig(t, true);
	writeFileSync(join(w.stateDir, AUTO_FILE), JSON.stringify(seal({ v: 1, rev: 1, on: true, since: iso(0), by: { via: "pi", name: "test" } })));
	const tasks = [1440, 1500, 1600].map(minutes => ({ subject: `private ${minutes}`, metadata: { until: iso(minutes), waitsOn: "car:abcdef1" } }));
	await a.tool("todo", { action: "create", tasks });
	const move = async (ids: number[]) => {
		const moved = await a.call("todo", { action: "move", ids, to: "pool" });
		assert.equal(moved.isError, false);
		return (moved.result.details as { movePath: string }).movePath;
	};
	const posted = await a.call("pool", { action: "post", move: await move([1, 2]) });
	assert.equal(posted.isError, true);
	const { items: [bound, uncertain] } = posted.result.details as { items: [string, string] };
	assert.equal(store.get(bound)?.remote?.id, "APP-1");
	assert.ok(store.get(uncertain)?.ext?.sb?.promoting);
	assert.equal((await a.call("pool", { action: "promote", item: uncertain })).isError, true);
	await move([3]);
	assert.deepEqual(readItems(w.stateDir, key).map(i => i.id).sort(), [bound, uncertain].sort());
	const result = await a.tool("boss_wrap", { summary: "Handoff." });
	assert.deepEqual(result.details, { wrapped: true, auto: true });
	const summary = w.broker.delivered.find(d => d.message.includes("why=milestone"))?.message ?? "";
	assert.doesNotMatch(summary, /private|APP-1|abcdef1|ttt create/);
	const items = readItems(w.stateDir, key);
	assert.equal(items.length, 3);
	for (const source of ledger.state.tasks) {
		const item = items.find(i => i.movedUid === source.uid)!;
		assert.equal(summary.split("\n").filter(line => line.includes(item.id) && line.includes(String(source.metadata?.until))).length, 1, summary);
	}
	assert.deepEqual(creates, [bound, uncertain]);
});
