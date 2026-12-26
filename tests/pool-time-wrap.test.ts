import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { AUTO_FILE, seal } from "../src/autostate.ts";
import { poolKey, postItem, readItems, storeOf } from "../src/pool/store.ts";
import { recordPath, rolesDir } from "../src/roles.ts";
import { until, World } from "./fakes.ts";
import { attachLedger, type Task } from "./ledger-fake.ts";
import { repos } from "./topic-fixture.ts";

let world = new World();
afterEach(async () => { await world.stopAll(); world = new World(); });
const start = Date.parse("2031-02-03T04:05:06Z"), minute = 60_000, iso = (at: number) => new Date(at).toISOString();
const far = iso(start + 45 * minute);
const moveOf = (text: string) => {
	const call = /todo (\{[^\n}]*"action":\s*"move"[^\n}]*\})/.exec(text);
	return call && JSON.parse(call[1]!);
};
const textOf = (result: { content: { type: string; text?: string }[] }) => result.content.map(c => c.text).join("\n");

async function rig(ui = false, child = false) {
	const clock = { now: start }, state = world.stateDir, project = repos().sb;
	await world.tower("tower-wA", "wA:t9", "wA:p9").start();
	const a = world.agent({ id: "poster", pane: "wA:p1", tab: "wA:t1", ui, deps: { now: () => clock.now }, env: child ? { PI_SUBAGENT_ID: "kid" } : {} });
	a.cwd = project;
	a.file = join(state, `date_${a.id}.jsonl`);
	const ledger = attachLedger(a, join(state, "moves"));
	await a.start();
	if (!child) await a.promote();
	const auto = () => writeFileSync(join(state, AUTO_FILE), JSON.stringify(seal({ v: 1, rev: 1, on: true, since: iso(start), by: { via: "pi", name: "test" } })));
	const post = (subject: string, until?: number, by = a.id, waitsOn?: string[]) => postItem(state, { by: `session:${by}`, project, now: clock.now, until, waitsOn, task: { subject } });
	const wrap = () => a.tool("boss_wrap", { summary: "Handoff." });
	const list = (tasks: Task[]) => a.entries.push({ customType: "todo/v1", data: { v: 1, nextId: tasks.length + 1, tasks } });
	const result = async (input: Record<string, unknown> = { action: "list" }, isError = false, error?: string) => {
		const details = { action: input.action, partial: true, error }, content = [{ type: "text", text: "ledger reply" }];
		const event = await a.fireChained("tool_result", { toolName: "todo", toolCallId: "c", input, details, content, isError });
		assert.equal(event.details, details);
		const blocks = event.content as typeof content;
		assert.deepEqual(blocks[0], content[0]);
		return blocks.slice(1).map(b => b.text).join("\n");
	};
	const sent = (why: string) => world.broker.delivered.filter(d => d.to === "tower-wA" && d.message.includes(`why=${why}`)).map(d => d.message).join("\n");
	return { a, auto, clock, ledger, list, post, project, result, sent, state, wrap };
}
const task = (id: number, more: Partial<Task> = {}): Task => ({ id, subject: `task ${id}`, status: "pending", metadata: { until: far }, ...more });

test("partial todo results: strictly past 30 minutes, using current ledger and injected clock, never errors or closed rows", async () => {
	const w = await rig();
	w.list([task(1, { status: "in_progress" }), task(2, { status: "completed" }), task(3, { status: "deleted" }), task(4, { metadata: { until: "not a date" } })]);
	for (const delta of [0, 1, -1, 45 * minute, -60 * minute]) {
		w.clock.now = start + 15 * minute - delta;
		const result = await w.result();
		assert.equal(moveOf(result), null);
		assert.equal(Boolean(result), delta > 0, `${delta} ms past threshold`);
	}
	w.clock.now = start;
	assert.equal(moveOf(await w.result({ action: "update" }, true)), null);
	assert.equal(moveOf(await w.result({ action: "update" }, false, "refused")), null);
	const structuredContent = { preserved: true };
	const patches = await w.a.fireAll("tool_result", { toolName: "todo", input: { action: "update", id: 1 }, content: [], details: { partial: true }, structuredContent, isError: false });
	assert.ok(patches.some(p => (p as { structuredContent?: unknown }).structuredContent === structuredContent));
});

test("the same advice is said once an hour; other waits, or the same ones after a gap, are said at once", async () => {
	const w = await rig(), later = { until: iso(start + 600 * minute) }, one = task(1, { metadata: later }), two = task(2, { metadata: later });
	const ids = async () => { const result = await w.result(); assert.equal(moveOf(result), null); return result ? [...result.matchAll(/#(\d+)/g)].map(m => Number(m[1])) : null; };
	w.list([one]);
	assert.deepEqual([await ids(), await ids()], [[1], null]);
	w.list([one, two]);
	assert.deepEqual([await ids(), await ids()], [[1, 2], null]);
	w.clock.now += 61 * minute;
	assert.deepEqual([await ids(), await ids()], [[1, 2], null]);
	w.list([]);
	assert.equal(await ids(), null);
	w.list([one, two]);
	assert.deepEqual(await ids(), [1, 2]);
});

test("45-minute todo: stay open without prompting a move; an explicit move still flushes before approval", async () => {
	const w = await rig(); w.auto();
	const input = { action: "create", subject: "private follow-up", metadata: { until: far } };
	await w.a.tool("todo", input);
	const hint = await w.result(input), call = { action: "move", ids: [1], to: "pool" };
	assert.equal(moveOf(hint), null);
	assert.match(hint, /stay open/i);
	await assert.rejects(w.wrap(), (e: Error) => {
		assert.ok(e.message.includes(`#1 (blocked until ${far})`));
		assert.equal(moveOf(e.message), null);
		assert.doesNotMatch(e.message, /delete/i);
		return true;
	});
	assert.equal((await w.a.call("todo", call)).isError, false);
	const result = await w.wrap();
	assert.deepEqual(result.details, { wrapped: true, auto: true });
	const [item] = readItems(w.state, poolKey(w.project).key);
	assert.equal(item?.until, Date.parse(far));
	for (const text of [w.sent("milestone"), textOf(result)]) {
		assert.ok(text.includes(item!.id) && text.includes(far), text);
		assert.doesNotMatch(text, /private follow-up/);
	}
	assert.equal(w.sent("blocked"), "");
	await until(() => world.gone.has(w.a.id), "wrapped");
});

test("mixed waits and running work are never prompted to move, even with a binding", async () => {
	const w = await rig();
	const store = storeOf(w.project); store.init({ root: w.project });
	const day = iso(start + 24 * 60 * minute);
	const rows = [
		task(1), task(2, { blockedBy: [1] }), task(3, { metadata: { until: day } }),
		task(4, { metadata: { until: far, pool: { key: "key", item: "p_abcdefghij", claim: 1 } } }),
		task(5, { metadata: { until: far, sb: { kind: "lane" } } }),
		task(6, { metadata: { until: far, waitsOn: "item:p_abcdefghij" } }),
		task(7, { blockedBy: [4] }), task(8, { blockedBy: [7] }), task(9), task(10, { metadata: {}, blockedBy: [9] }),
		task(11, { metadata: { until: far, herdr: { id: "live", pane: "wA:p9" } } }),
	];
	w.list(rows);
	assert.equal(moveOf(await w.result()), null);
	store.setBinding({ source: "linear", targets: ["EX"] });
	w.list([]); await w.result(); w.list(rows); // the same advice is not said twice in a row
	assert.equal(moveOf(await w.result()), null);
	writeFileSync(join(w.state, "config.json"), JSON.stringify({ pool: { enabled: false } }));
	assert.equal(moveOf(await w.result()), null);
	await assert.rejects(w.wrap(), (e: Error) => /blocked until/.test(e.message) && /complete or delete #10 only/.test(e.message) && !moveOf(e.message));
});

test("wrap distinguishes a timed claim, train step and invalid link from a movable wait", async () => {
	const w = await rig(), item = w.post("private work", undefined, "other");
	const claim = await w.a.call("pool", { action: "claim", item: item.id });
	assert.equal(claim.isError, false);
	const path = JSON.parse(/todo (\{.*\})\.$/.exec(textOf(claim.result))![1]!).path;
	await w.a.tool("todo", { action: "import", path, append: true });
	await w.a.tool("todo", { action: "update", id: 1, metadata: { until: far } });
	const first = w.ledger.state.tasks[0]!;
	assert.ok(first.metadata?.pool);
	w.list([first, task(2, { metadata: { until: far, sb: { kind: "lane" } } }),
		task(3, { metadata: { until: far, waitsOn: "item:p_abcdefghij" } }), task(4)]);
	let back: Record<string, unknown> | undefined;
	await assert.rejects(w.wrap(), (e: Error) => {
		const call = /pool (\{[^}]*"action":"return"[^}]*\})/.exec(e.message);
		assert.ok(call, e.message); back = JSON.parse(call[1]!);
		assert.equal(back?.item, item.id);
		assert.match(e.message, /#2[^;]*train/i);
		assert.match(e.message, /#3[^;]*item: link/i);
		assert.equal(moveOf(e.message), null);
		assert.doesNotMatch(e.message, /keep each timed wait|complete or delete/);
		return true;
	});
	assert.equal((await w.a.call("pool", back)).isError, false);
	const [returned] = readItems(w.state, poolKey(w.project).key);
	assert.equal(returned?.state, "open"); assert.equal(returned?.until, Date.parse(far));
});

test("todo result does not list panes for owned or run-bound waits; wrap checks liveness before suggesting them", async () => {
	const w = await rig();
	w.list([task(1, { owner: "former" }), task(2, { metadata: { until: far, herdr: { id: "live", pane: "wA:p9" } } }), task(3)]);
	const before = world.herdr.calls.length;
	const hint = await w.result();
	assert.deepEqual(world.herdr.calls.slice(before).filter(([group, cmd]) => group === "pane" && cmd === "list"), []);
	assert.equal(moveOf(hint), null);
	await assert.rejects(w.wrap(), (e: Error) => {
		assert.equal(moveOf(e.message), null);
		assert.match(e.message, /#2[^;]*still runs/i);
		return true;
	});
});

test("a far wait after the 200-row display limit still blocks wrap", async () => {
	const w = await rig(); w.auto();
	w.list([...Array.from({ length: 200 }, (_, i) => task(i + 1, { status: "deleted" })), task(201)]);
	await assert.rejects(w.wrap(), (e: Error) => e.message.includes('#201') && !moveOf(e.message));
});

test("wrap still sees near waits and ordinary work beyond the board preview", async () => {
	const w = await rig(); w.auto();
	const near = iso(start + 20 * minute);
	w.list([...Array.from({ length: 200 }, (_, i) => task(i + 1, { status: "deleted" })), task(201, { metadata: { until: near } }), task(202, { metadata: {} })]);
	await assert.rejects(w.wrap(), (e: Error) => e.message.includes(`#201 (blocked until ${near}), #202`) && !moveOf(e.message));
	assert.equal(w.sent("milestone"), "");
});

test("mixed open todos: keep timed waits, and scope the old deletion advice to untimed rows", async () => {
	const w = await rig();
	w.list([task(1), task(2, { metadata: { waitsOn: "owner" } }), task(3, { metadata: { until: iso(start) } })]);
	await assert.rejects(w.wrap(), (e: Error) => {
		assert.match(e.message, /complete or delete #2, #3 only \(a task you reported blocked to its owner: delete it\)/);
		assert.match(e.message, /keep each timed wait until it moves or its time arrives/);
		assert.equal(moveOf(e.message), null);
		return true;
	});
});

test('an unclaimed pool post waiting on the boss blocks an otherwise automatic wrap', async () => {
	const w = await rig(); w.auto();
	const item = w.post('Waiting for a customer choice through the boss', start + 5 * minute);
	await assert.rejects(w.wrap(), (e: Error) => e.message.includes(item.id) && /name the boss/.test(e.message) && /nothing is due from him now, drop them and post them again/.test(e.message) && /park/.test(e.message));
	assert.equal(w.a.stopped, false); assert.equal(w.sent('milestone'), '');
});

test("both guides limit the wrap rule to the main's own and inherited posts", () => {
	for (const [lang, scope] of [["", /your posts and your predecessors’ posts/i], ["zh-tw/", /你和前任放進工作池的項目/]] as const) {
		const guide = readFileSync(new URL(`../site/src/content/docs/${lang}guide/work-pool.md`, import.meta.url), "utf8");
		assert.match(guide, scope);
	}
});

test("a subagent cannot move a timed todo to the pool", async () => {
	const w = await rig(false, true); w.list([task(1)]);
	assert.equal(moveOf(await w.result()), null);
});

test("only the lineage's timed posts reach the summary, with id and deadline but no private fields", async () => {
	const w = await rig(); w.auto();
	const file = join(w.state, "date_old.jsonl"); mkdirSync(rolesDir(w.state), { recursive: true });
	writeFileSync(recordPath(w.state, file), JSON.stringify({ file, role: "main", pane: "p", workspace: "wA", tab: "t", at: 1, handedOver: { to: w.a.id, rotated: true, at: 2 } }));
	const own = w.post("private own", start + 1), old = w.post("private old", start + 600 * minute, "old", ["car:abcdef1"]), other = w.post("private other", start + 1, "other");
	assert.deepEqual((await w.wrap()).details, { wrapped: true, auto: true });
	const summary = w.sent("milestone");
	for (const it of [own, old]) assert.ok(summary.split("\n").some(l => l.includes(it.id) && l.includes(iso(it.until!))), summary);
	assert.ok(!summary.includes(other.id)); assert.doesNotMatch(summary, /private|abcdef1|Worktrees/);
	await until(() => world.gone.has(w.a.id), "wrapped");
});

for (const kind of ["ordinary", "expired", "link-only"]) test(`mixed ${kind} and timed posts still require the boss, even under auto`, async () => {
	const w = await rig(true); w.auto();
	const parked = w.post("private subject", start + minute), ask = w.post(kind, kind === "expired" ? start : undefined, w.a.id, kind === "link-only" ? ["car:abcdef1"] : undefined);
	const done = w.wrap();
	await until(() => w.a.dialogs.length || w.a.stopped, "confirmation");
	const dialog = w.a.dialogs[0]!, question = String(dialog.second);
	dialog.settle(true);
	assert.deepEqual((await done).details, { wrapped: true });
	await until(() => world.gone.has(w.a.id), "wrapped");
	assert.ok(question.includes(ask.id) && question.includes(kind) && question.includes("Worktrees still present"));
	assert.doesNotMatch(question, /private subject/);
	const summary = w.sent("milestone");
	assert.ok(summary.includes(parked.id) && summary.includes(iso(parked.until!)), summary);
	assert.ok(!summary.includes(ask.id));
});

test("a timed post reaches its deadline during the normal dialog: recheck before accepting yes", async () => {
	const w = await rig(true), parked = w.post("private subject", start + minute);
	const done = w.wrap();
	await until(() => w.a.dialogs.length, "confirmation");
	const dialog = w.a.dialogs[0]!, question = String(dialog.second);
	w.clock.now = parked.until!; dialog.settle(true);
	const result = await done;
	assert.deepEqual(result.details, { wrapped: false });
	assert.match(textOf(result), /unclaimed pool work/);
	assert.ok(question.includes(parked.id) && question.includes(iso(parked.until!)));
	assert.doesNotMatch(question, /Unclaimed pool items|private subject/);
	assert.equal(w.sent("milestone"), "");
});
