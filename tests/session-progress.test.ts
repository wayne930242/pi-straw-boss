import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { World } from "./fakes.ts";

async function pane(t: TestContext, options: { child?: boolean; tui?: boolean; zh?: boolean } = {}) {
	const w = new World();
	t.after(() => w.stopAll());
	let at = 1_800_000_000_000, serial = 0;
	const a = w.agent({ id: "local", pane: "wA:p1", tab: "wA:t1", ui: true, deps: { now: () => at },
		env: { LANG: options.zh ? "zh_TW" : "en", ...(options.child && { PI_SUBAGENT_ID: "r1" }) } });
	if (options.tui !== false) a.terminalEditor();
	await a.start();
	a.notices.length = 0;
	const before = [a.sent.length, a.userSent.length, a.aborted, a.world.herdr.keys.length];
	t.after(() => assert.deepEqual([a.sent.length, a.userSent.length, a.aborted, a.world.herdr.keys.length], before, "local warnings never start, steer or interrupt work"));
	const warnings = () => a.notices.filter(n => n.level === "warning").map(n => n.text);
	const turn = (stopReason: string, errorMessage?: string, tool = "", messageEntryId = String(++serial)) => a.fire("turn_end", {
		messageEntryId, message: { role: "assistant", stopReason, errorMessage, get content() { throw Error("no message bodies"); } },
		toolResults: tool ? [{ toolName: tool, isError: false, get content() { throw Error("no tool output"); } }] : [],
	});
	const compact = (firstKeptEntryId: string, summary = "brief", id = String(++serial)) => a.fire("session_compact", { reason: "threshold", compactionEntry: { id, firstKeptEntryId, summary } });
	return { a, warnings, turn, compact, advance: (ms: number) => { at += ms; } };
}

test("repeated length stops warn once with the compaction evidence, not once per retry; a good turn rearms", async t => {
	const { warnings, turn, compact } = await pane(t);
	await turn("length", undefined, "", "once"); await turn("length", undefined, "", "once");
	assert.deepEqual(warnings(), []);
	await turn("length"); await turn("length");
	assert.equal(warnings().length, 1);
	assert.match(warnings()[0]!, /length.*no new compaction.*split/i);
	await turn("stop"); await turn("length"); await compact("next"); await turn("length");
	assert.equal(warnings().length, 2, "a compact between two length stops is not a completed turn");
	assert.doesNotMatch(warnings()[1]!, /no new compaction/i);
});

test("consecutive failed turns include mixed failures; abort, a different tree and an isolated error do not count", async t => {
	const { a, warnings, turn } = await pane(t, { child: true });
	await turn("error"); await turn("aborted"); await turn("error"); await a.fire("session_tree"); await turn("error");
	assert.deepEqual(warnings(), []);
	await turn("error", "secret"); await turn("error");
	assert.equal(warnings().length, 1); assert.match(warnings()[0]!, /error.*check/i);
	await turn("toolUse", undefined, "edit"); await turn("length"); await turn("error");
	assert.equal(warnings().length, 2); assert.doesNotMatch(warnings().join(""), /secret/);
});

test("a terminal worker reports rate-limit errors from its turns without extra provider or compaction hooks", async t => {
	const { a, warnings, turn } = await pane(t, { child: true });
	await turn("error", "HTTP 429"); await turn("error", "Too Many Requests");
	assert.equal(warnings().length, 1);
	assert.match(warnings()[0]!, /rate limit/i);
	assert.deepEqual(a.registered.filter(name => ["after_provider_response", "session_compact_failed"].includes(name)), []);
});

test("provider attempts and stream-only rate limits share one episode, never double count the final error", async t => {
	const { a, warnings, turn } = await pane(t);
	const response = (status: number) => a.fire("after_provider_response", { status, headers: { private: "secret" } });
	await a.fire("turn_start"); await response(429); await turn("error", "HTTP 429 secret");
	assert.deepEqual(warnings(), []);
	await a.fire("turn_start"); await response(429); await response(429); await turn("error", "rate_limit_exceeded");
	assert.equal(warnings().length, 1); assert.match(warnings()[0]!, /rate limit.*retry/i);
	await response(200); await turn("stop");
	await turn("error", "Too Many Requests"); await turn("error", "rate_limit_exceeded secret");
	assert.equal(warnings().length, 2); assert.match(warnings()[1]!, /rate limit/i);
	assert.doesNotMatch(warnings().join(""), /secret/);
	await turn("stop"); await response(429); await response(429);
	assert.equal(warnings().length, 3, "transport retries can happen before turn_end");
});

test("two compaction failures or a repeated kept boundary warn once, never for an abort or duplicate entry", async t => {
	const { a, warnings, compact } = await pane(t);
	const fail = (aborted: boolean) => a.fire("session_compact_failed", { reason: "overflow", aborted, errorMessage: "secret" });
	await fail(true); await fail(false); assert.deepEqual(warnings(), []);
	await fail(false); await fail(false);
	assert.equal(warnings().length, 1); assert.match(warnings()[0]!, /compaction.*fail.*check/i);
	await compact("a", "ok", "c"); await compact("a", "ok", "c"); assert.equal(warnings().length, 1);
	await compact("a"); await compact("a"); assert.equal(warnings().length, 2);
	assert.match(warnings()[1]!, /compaction.*same.*boundary/i);
	await compact("b"); await compact("b"); assert.equal(warnings().length, 3);
});

test("an oversized summary warns without reproducing any of it; a smaller one clears the episode", async t => {
	const { warnings, compact } = await pane(t, { zh: true });
	const long = "secret".padEnd(32_768, "x");
	await compact("a", long.slice(1)); assert.deepEqual(warnings(), []);
	await compact("b", long); await compact("c", long);
	assert.equal(warnings().length, 1); assert.match(warnings()[0]!, /摘要.*32768/);
	assert.doesNotMatch(warnings()[0]!, /secret/);
	await compact("d"); await compact("e", long); assert.equal(warnings().length, 2);
});

test("only fast repeated status checks with unchanged todo and monitor activity warn; progress and other tools break the run", async t => {
	const { a, warnings, turn, advance } = await pane(t);
	const poll = async (n: number, ms = 5000, tool = "MonitorList") => { for (let i = 0; i < n; i++) { advance(ms); await turn("toolUse", undefined, tool); } };
	await poll(8, 90_000); await poll(8, 1000, "thread_wait"); await poll(8, 1000, "edit");
	await poll(4); a.entries.push({ customType: "rpiv-todo-state", data: { nextId: 2, tasks: [{ id: 1, subject: "test", status: "in_progress" }] } });
	await poll(4); a.emit("monitor:started", { monitorId: "1" }); await poll(4);
	a.emit("monitor:output", { monitorId: "1", line: "progress" }); await poll(4);
	assert.deepEqual(warnings(), []);
	await poll(35); assert.equal(warnings().length, 1); assert.match(warnings()[0]!, /status.*monitor/i);
	a.emit("monitor:finished", { monitorId: "1", status: "completed" }); await poll(5);
	assert.equal(warnings().length, 2);
});

test("recurring loop wakes count once per handled wake, not per fire; monitor completions and actual work are not polls", async t => {
	const { a, warnings, turn, advance } = await pane(t);
	const wake = async (tool = "", monitor = false) => {
		advance(60_000);
		for (let n = 0; n < 5; n++) a.emit("loop:fire", { loopId: "7", recurring: true, ...(monitor && { monitorOutcome: { monitorId: "8" } }) });
		await a.fire("message_start", { message: { role: "custom", customType: "pi-loop-monitor", details: { loopIds: ["7"] } } });
		if (tool) await turn("toolUse", undefined, tool);
		await turn("stop"); await a.fire("agent_settled");
	};
	for (let n = 0; n < 6; n++) { await wake("", true); await wake("write"); }
	for (let n = 0; n < 4; n++) await wake();
	assert.deepEqual(warnings(), []);
	for (let n = 0; n < 16; n++) await wake();
	assert.equal(warnings().length, 1); assert.match(warnings()[0]!, /loop.*7.*interval/i);
});

test("a warning never blocks a manual request or a wait; unrelated token counts are not rate limits", async t => {
	const { a, warnings, turn } = await pane(t);
	await turn("error", "4290"); await turn("error", "request exceeded the context by 429 tokens");
	assert.equal(warnings().length, 1); assert.doesNotMatch(warnings()[0]!, /rate limit/i);
	assert.ok((await a.fireAll("input", { source: "interactive", text: "check the build" })).every(r => !r || (r as { action?: string }).action === "continue"));
	for (const toolName of ["thread_wait", "MonitorList", "LoopUpdate"]) {
		const results = await a.fireAll("tool_call", { toolCallId: toolName, toolName, input: { id: "1" } });
		assert.ok(!results.some(r => (r as { block?: boolean } | undefined)?.block), toolName);
	}
});

test("no UI notices for non-terminal sessions, even when the client can receive notifications", async t => {
	const { warnings, turn } = await pane(t, { tui: false });
	await turn("length"); await turn("length"); assert.deepEqual(warnings(), []);
});
