import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { AUTO_FILE, seal } from "../src/autostate.ts";
import { capOfTodos, capTasksOf, openOf, writeCap, type MainFacts } from "../src/capacity.ts";
import { tellCap } from "../src/server/capops.ts";
import { createCapWatch } from "../src/server/capwatch.ts";
import { IDLE_MS, WRAP_MESSAGE } from "../src/wrapup.ts";
import { World } from "./fakes.ts";

const now = Date.parse("2026-12-21T12:00:00Z"), min = 60_000;
const pending = { id: 1, subject: "publish", status: "in_progress", metadata: { waitsOn: "boss" } };
const scheduled = { id: 2, subject: "deploy", status: "pending", metadata: { until: new Date(now + 4 * IDLE_MS).toISOString() } };
const free = { id: 3, subject: "review", status: "pending" };

// These are directions to the agent, not a machine-readable approval. In particular a completed questionnaire can be a refusal.
function online(text: string) {
	assert.match(text, /ask_user_question now/);
	assert.equal(text.match(/ask_user_question/g)?.length, 1);
	assert.match(text, /explicit approval.*resume only.*this turn/i);
	assert.match(text, /independent authorized work/i);
	assert.match(text, /idle.*silence.*refusal.*offline.*not approval/i);
	assert.match(text, /do not repeat.*wait_card.*boss_wait_ask/i);
	assert.match(text, /waitsOn.*until/);
}
function away(text: string) {
	assert.doesNotMatch(text, /ask_user_question/);
	assert.match(text, /do not ask.*call_tower.*blocked.*boss/i);
	assert.match(text, /independent authorized work/i);
	assert.match(text, /not approval/i);
}

async function idle(t: TestContext, ui = true) {
	const world = new World();
	t.after(() => world.stopAll());
	let at = now, look!: () => Promise<void>, onProbe = () => {};
	const a = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", ui, deps: {
		now: () => at, idleLook: fn => { look = fn; return () => {}; },
		ask: async r => { if (r.cmd === "watch-list") { onProbe(); return { ok: true, watches: [] }; } return { ok: false }; },
	} });
	await a.start(); await a.call("boss_promote");
	at += IDLE_MS;
	return { a, look, at: (n: number) => { at = n; }, nudges: () => a.sent.filter(m => m.customType === WRAP_MESSAGE),
		probe: (fn: () => void) => { onProbe = fn; },
		auto: () => writeFileSync(join(world.stateDir, AUTO_FILE), JSON.stringify(seal({ v: 1, rev: 1, on: true, since: new Date(at).toISOString(), by: { via: "pi", name: "test" } }))),
		list: (...tasks: unknown[]) => a.entries.push({ customType: "rpiv-todo-state", data: { tasks, nextId: 4 } }),
	};
}

for (const answer of ["approve only staging", "no"]) test(`idle: one turn, no second wake or invented consent on '${answer}'`, async t => {
	const w = await idle(t);
	w.list(pending, scheduled, free);
	await Promise.all([w.look(), w.look()]);
	assert.equal(w.nudges().length, 1);
	assert.equal(w.nudges()[0]!.triggerTurn, true);
	online(w.nudges()[0]!.content);
	await w.a.fire("agent_start");
	const content = [{ type: "text", text: answer }];
	const result = await w.a.fireChained("tool_result", { toolName: "ask_user_question", toolCallId: "q", input: {}, content, isError: false,
		details: { cancelled: false, answers: [{ questionIndex: 0, kind: "option", question: "Publish?", answer }] } });
	assert.deepEqual(result.content, content, "pi returns the actual answer in the ongoing turn");
	await w.a.fire("agent_settled");
	w.at(now + 3 * IDLE_MS); await w.look();
	assert.deepEqual(w.a.sent.filter(m => m.triggerTurn).map(m => m.customType), [WRAP_MESSAGE]);
	assert.deepEqual(w.a.dialogs, [], "sb neither impersonates the question tool nor opens a second dialog");
});

test("idle: explicit waits alone stay asleep; a due todo gets its one wake", async t => {
	const w = await idle(t);
	w.list(pending, scheduled);
	await w.look(); assert.equal(w.nudges().length, 0);
	w.at(now + 4 * IDLE_MS); await w.look();
	assert.equal(w.nudges().length, 1);
});

test("idle: an answer queued during the probe takes precedence over a nudge", async t => {
	const w = await idle(t);
	w.probe(() => { w.a.pending = true; });
	await w.look(); assert.equal(w.nudges().length, 0);
	w.a.pending = false; w.probe(() => {});
	await w.look(); assert.equal(w.nudges().length, 1);
});

test("idle: auto switched on during the probe directs parking, not a local question", async t => {
	const w = await idle(t); w.probe(w.auto); await w.look();
	away(w.nudges()[0]!.content);
	const denied = await w.a.fireResult("tool_call", { toolName: "ask_user_question", toolCallId: "q", input: {} });
	assert.equal((denied as { block: boolean }).block, true);
});

test("idle: no UI is not an online boss", async t => {
	const w = await idle(t, false); await w.look(); away(w.nudges()[0]!.content);
});

function stale(t: TestContext, options: { auto?: boolean; unattended?: boolean; budget?: number } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "sb-permission-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	let at = now;
	const main: MainFacts = { session: "owner", name: "owner", workspace: "w1", role: "main", state: "idle", paneStatus: "idle", workers: [], entryUpdated: now };
	const messages: string[] = [], copies: string[] = [], unattended = () => !!options.unattended;
	const list = (...tasks: unknown[]) => {
		const snapshot = { tasks }, parsed = capTasksOf(snapshot);
		writeCap(dir, { v: 1, session: main.session, updated: at, ...capOfTodos(parsed, snapshot), ...openOf(parsed, snapshot) });
	};
	const delivery = { run: async () => "{}", towers: () => undefined, unattended, autoOn: () => !!options.auto,
		tellSession: async (id: string, text: string) => { (id === main.session ? messages : copies).push(text); return "delivered"; } };
	const watch = createCapWatch({ dir, now: () => at, budget: () => options.budget, log: () => {}, load: () => ({ load1: 1, cores: 8 }), unattended,
		mains: async () => [main, { ...main, session: "standing", duty: "standing" }], allies: () => [], tell: (e, took) => tellCap(e, delivery, at, took) });
	return { main, messages, copies, list, tick: (minutes: number) => { at += minutes * min; return watch.tick(); } };
}

test("stale: only the owner gets permission directions, only for due work, once per interval", async t => {
	const w = stale(t);
	w.list(pending, { ...scheduled, metadata: { until: new Date(now + 5 * IDLE_MS).toISOString() } }); await w.tick(121);
	assert.deepEqual(w.messages, []);
	w.list(pending, free); await w.tick(1); await w.tick(1);
	assert.equal(w.messages.length, 1);
	const text = w.messages[0]!;
	online(text); assert.match(text, /#3 "review".*boss_snooze/); assert.doesNotMatch(text, /#1 "publish"/);
	assert.equal(w.copies.length, 0, "the wake is the main's own");
	await w.tick(120); assert.equal(w.messages.length, 2);
	assert.equal(w.copies.length, 1); assert.doesNotMatch(w.copies[0]!, /ask_user_question|boss_snooze/);
});

for (const mode of ["auto", "unattended"] as const) test(`stale: ${mode} does not send a local ask`, async t => {
	const w = stale(t, { [mode]: true }); w.list(free); await w.tick(121); away(w.messages[0]!);
});

test("under: a standing owner parks permission requests even on an attended device with auto off", async t => {
	const w = stale(t, { budget: 4 });
	w.main.duty = "standing"; w.list(free);
	await w.tick(0); await w.tick(11);
	assert.equal(w.messages.length, 1);
	assert.match(w.messages[0]!, /^capacity under /);
	away(w.messages[0]!);
});

test("stale: an open dialog suppresses a duplicate wake even on an unattended device", async t => {
	const w = stale(t, { unattended: true, budget: 4 }); w.list(free);
	w.main.paneStatus = "blocked"; w.main.state = "waiting";
	await w.tick(1); await w.tick(31); assert.deepEqual(w.messages, []);
	w.main.paneStatus = "idle"; w.main.state = "idle";
	await w.tick(1); assert.equal(w.messages.length, 1);
});

test("stale and under on the same look wake the main once, retaining the stale todo list; the observers hear of under", async t => {
	const w = stale(t, { budget: 4 }); w.list(free);
	await w.tick(6); await w.tick(10); await w.tick(1);
	assert.equal(w.messages.length, 1); assert.match(w.messages[0]!, /^capacity stale .*#3 "review"/);
	assert.deepEqual(w.copies.map((text) => text.split(" ")[1]), ["under"]);
});
