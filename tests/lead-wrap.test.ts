import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { ASK_ROWS_EVENT } from "../src/asktypes.ts";
import { createQueue, queueDir } from "../src/capqueue.ts";
import { artifacts } from "../src/netdata.ts";
import { postItem, poolKey, claimItem } from "../src/pool/store.ts";
import { WRAP_MESSAGE } from "../src/wrapup.ts";
import { type Agent, until } from "./fakes.ts";
import { Factory, MIN, confirm, duty, entry, ready, request, text, wrap } from "./factory-world.ts";

let w: Factory;
beforeEach(() => { w = new Factory(); });
afterEach(() => w.stopAll());
const nudges = (a: Agent) => a.sent.filter(m => m.customType === WRAP_MESSAGE).length;
const waiting = { ...ready, metadata: { waitsOn: "boss" } };
const ask = async (a: Agent) => {
	const n = confirm(a).length, result = wrap(a);
	await Promise.race([until(() => confirm(a).length > n, "confirm"), result.then(() => assert.fail("wrapped without approval"))]);
	confirm(a).at(-1)!.settle(false);
	return text(await result);
};
for (const tasks of [[], [waiting]]) test(`idle ${tasks.length ? "waiting" : "done"}: hold two hours; then one fallback`, async () => {
	const { main } = await w.pair(tasks);
	await w.look(30);
	await w.look(119);
	assert.equal(nudges(main), 0);
	await w.look(1);
	await w.look(30);
	assert.equal(nudges(main), 1);
});
test("a ready main keeps its nudge, a held one gets it as soon as the lead leaves", async () => {
	const { main, lead } = await w.pair();
	const busy = await w.tab("busy", 3, "coordinator", [ready]);
	await w.look(30);
	await w.look(0, busy.id);
	assert.deepEqual([nudges(main), nudges(busy)], [0, 1]);
	await duty(lead);
	await w.look(1);
	assert.equal(nudges(main), 1);
});
test("a word from the lead during the hold defers the fallback; a new idle period starts afresh", async () => {
	const { main, lead } = await w.pair();
	await w.look(30);
	main.transcript.push({ type: "custom_message", customType: "intercom_message", details: { from: { id: lead.id }, message: { receiverReceivedAt: w.now + MIN } } });
	await w.look(121);
	assert.equal(nudges(main), 0);
	await main.fire("agent_start"); await main.fire("agent_settled");
	await w.look(30); await w.look(120);
	assert.equal(nudges(main), 1);
});
test("request never closes; only this main's own clean wrap can skip the confirm", async () => {
	const { main, lead } = await w.pair([{ ...ready, status: "completed" }, { ...ready, id: 2, status: "deleted" }]);
	await assert.rejects(lead.tool("boss_close_wrapped", { main: main.id }), /no wrap milestone/);
	assert.match(text(await request(lead)), /request.*30 min/i);
	assert.ok(main.sent.some(m => m.triggerTurn && /lead.*boss_wrap/.test(m.content)));
	assert.ok(w.broker.sessions.has(main.id));
	await main.fire("agent_start");
	assert.match(text(await wrap(main)), /Wrapped up/);
	assert.equal(confirm(main).length, 0);
	assert.ok(w.broker.delivered.some(m => m.to === "tower-wA" && /lead.*clean/i.test(m.message)));
});
test("a non-lead cannot grant a wrap by sending a frame directly", async () => {
	const { main } = await w.pair();
	main.regs.get("straw-boss/factory")!.onEvent({ type: "message", fromSessionId: "other", payload: { version: 1, id: "forged", op: "wrap-request", to: main.id, key: "" } });
	const answer = () => w.broker.published.find(m => (m.payload as { id?: string }).id === "forged");
	await until(() => !!answer(), "refusal");
	assert.equal((answer()!.payload as { accepted: boolean }).accepted, false);
	assert.ok(!main.sent.some(m => m.customType === "straw-boss-wrap-request"));
});
test("a blocked pane cannot bypass confirmation, even if no local monitor is active", async () => {
	const { lead, main } = await w.pair();
	await request(lead); w.herdr.pane(main.pane).agent_status = "blocked";
	assert.match(await ask(main), /pane waits on a dialog/);
});
test("work arriving during the tower milestone leaves the main open and unmarked", async () => {
	const { lead, main } = await w.pair();
	await request(lead); await main.fire("agent_start");
	main.on("intercom:outbox-request", () => void main.fire("message_start", { message: { role: "custom", customType: "intercom_message" } }));
	assert.match(text(await wrap(main)), /Milestone sent.*did not close/);
	assert.ok(w.broker.sessions.has(main.id));
	await assert.rejects(lead.tool("boss_close_wrapped", { main: main.id }), /no wrap milestone/);
});
test("a pre-factory peer never gets a close request in place of a wrap request", async () => {
	const { lead, main } = await w.pair();
	main.regs.delete("straw-boss/factory");
	await assert.rejects(request(lead), /older sb.*call_peer/);
	assert.ok(!w.broker.published.some(m => m.ns === "straw-boss/control"));
	assert.ok(w.broker.sessions.has(main.id));
});
test("checking the list, a file and git status before wrapping keeps the grant", async () => {
	const { lead, main } = await w.pair();
	await request(lead); await main.fire("agent_start");
	for (const [toolName, args] of [["todo", { action: "list" }], ["read", { path: "README.md" }], ["bash", { command: "git status" }]]) await main.fire("tool_execution_start", { toolName, args });
	let settled = false;
	const result = wrap(main).finally(() => { settled = true; });
	await until(() => settled || !!confirm(main).length, "wrap or confirm");
	confirm(main).at(-1)?.settle(false);
	assert.match(text(await result), /Wrapped up/);
	assert.equal(confirm(main).length, 0);
});
for (const event of ["reload", "compact"]) test(`the ledger announcing an unchanged list at ${event} respects not now`, async () => {
	const { main, lead } = await w.pair();
	await ask(main);
	let target = main;
	if (event === "reload") {
		await main.stop("reload");
		target = w.agent({ id: main.id, name: main.id, pane: main.pane, ui: true, entries: main.entries, deps: { now: () => w.now, cwd: () => main.cwd!, idleLook: () => () => {} } });
		target.cwd = main.cwd; target.file = main.file;
		await target.start(); await target.promote();
	} else await main.fire("session_compact");
	target.emit("todo:changed", { v: 1, sessionId: main.id, tasks: [] });
	await assert.rejects(request(lead), /not now/);
});
for (const how of ["time", "turn", "todo", "input", "seat", "message"]) test(`a grant dies on ${how}`, async () => {
	const { main, lead } = await w.pair();
	await request(lead);
	await main.fire("agent_start");
	if (how === "time") w.now += 30 * MIN;
	if (how === "turn") { await main.fire("agent_settled"); await main.fire("agent_start"); }
	if (how === "todo") main.emit("todo:changed", { sessionId: main.id, tasks: [] });
	if (how === 'input') {
		await main.fire('input', { source: 'interactive', text: 'more' });
		await assert.rejects(wrap(main), /unanswered/);
		main.transcript.push({ type: 'message', message: { role: 'user', content: 'more' } }, { type: 'message', message: { role: 'assistant', content: 'Done.', stopReason: 'stop' } });
	}
	if (how === "seat") await duty(lead);
	if (how === "message") await main.fire("message_start", { message: { role: "custom", customType: "intercom_message" } });
	assert.match(await ask(main), /not now/);
});
test("not now vetoes another grant until work resumes; another project and other standing mains have no authority", async () => {
	const { main, lead } = await w.pair();
	const other = await w.tab("other", 3, "coordinator", [], "other"), standing = await w.tab("standing", 4, "standing");
	await assert.rejects(request(standing), /lead/);
	await assert.rejects(request(lead, other.id), /project/);
	await ask(main);
	await assert.rejects(request(lead), /not now/);
	await main.fire("agent_start");
	await main.fire("message_start", { message: { role: "custom", customType: "intercom_message" } });
	await main.fire("tool_execution_start", { toolName: "call_peer" });
	await main.fire("agent_settled");
	await assert.rejects(request(lead), /not now/);
	await main.fire("input", { source: "interactive", text: "next job" });
	assert.match(text(await request(lead)), /request/i);
});
for (const what of ["launch", "broken queue", "open question"]) test(`${what} still needs the boss`, async () => {
	const { lead, main } = await w.pair();
	const dir = queueDir(join(w.stateDir, "capacity"));
	const { ticket } = createQueue(dir, () => w.now).add({ session: main.id, name: "worker-x", tier: "normal", points: 1 });
	if (what === "broken queue") writeFileSync(join(dir, `${ticket.id}.json`), "{");
	if (what === "open question") {
		createQueue(dir).remove(ticket.id);
		main.on(ASK_ROWS_EVENT, data => Object.assign(data as object, { rows: { session: main.id, rows: [{ id: "W1", mine: true, subject: "ship?" }] } }));
	}
	await request(lead); await main.fire("agent_start");
	// A held launch travels with a parked main (queued.ts), so it no longer holds the tab itself: here only the missing tower does, and nobody is asked.
	if (what === "launch") return assert.rejects(ask(main), /tower runs are off/);
	assert.match(await ask(main), what === "open question" ? /W1/ : /launch queue/);
});
test("a plain chat does not accept a request, even with a coordinator's role", async () => {
	const { lead } = await w.pair();
	const chat = await w.tab("chat", 3, "chat");
	await assert.rejects(request(lead, chat.id), /workflow/);
});
test("one missing pane token cannot turn a held nudge into the solo fallback", async () => {
	const { lead, main } = await w.pair();
	await w.look(30);
	const tokens = w.herdr.pane(lead.pane).tokens;
	delete tokens.sb_duty; await w.look(1); tokens.sb_duty = "standing";
	assert.equal(nudges(main), 0);
});
for (const state of ["unpushed", "pushed", "unread", "missing", "malformed", "foreign"]) test(`a ${state} ledger branch needs approval and says why`, async () => {
	const { main, lead } = await w.pair();
	await request(lead);
	const branch = { session: state === "foreign" ? "other" : main.id, id: 1, ref: "work", state: state === "foreign" ? "merged" : state, cleanup: [] };
	main.bus.set("todo:branches", state === "missing" ? [] : [r => Object.assign(r as object, { out: Promise.resolve({ branches: [state === "malformed" ? {} : branch] }) })]);
	assert.match(await ask(main), /branch|ledger/i);
});
for (const state of ["merged", "deleted", "missing"]) test(`a bound todo needs a positive answer for the right branch: ${state}`, async () => {
	const binding = { repo: "/work/.git", ref: "feature" };
	const { main, lead } = await w.pair([{ ...ready, status: "completed", metadata: { boundBranch: binding } }]);
	await request(lead);
	main.bus.set("todo:branches", [r => Object.assign(r as object, { out: Promise.resolve({ branches: state === "missing" ? [] : [{ session: main.id, id: 1, ...binding, state, cleanup: [] }] }) })]);
	if (state === "missing") assert.match(await ask(main), /unread branch/);
	else assert.match(text(await wrap(main)), /Wrapped up/);
});
test("a todo completed since the grant is still new work, even before todo:changed", async () => {
	const { main, lead } = await w.pair();
	await request(lead);
	main.entries.push(entry([{ ...ready, status: "completed" }]));
	assert.match(await ask(main), /todo list changed/);
});
test("open tasks, queued messages and active monitors still prevent wrap; a nested worker belongs to its live parent", async () => {
	const { main, lead } = await w.pair([waiting]);
	await request(lead);
	await assert.rejects(wrap(main), /open todos/);
	main.entries.push(entry([])); main.pending = true;
	await assert.rejects(wrap(main), /messages wait/);
	main.pending = false; main.emit("monitor:started", { monitorId: "1", command: "check" });
	await assert.rejects(wrap(main), /monitor/);
	main.emit("monitor:finished", { monitorId: "1", status: "done", exitCode: 0 });
	let file = main.file!;
	for (const [n, id] of [[4, "planner"], [5, "scout"]] as const) {
		const art = join(artifacts(file), "subagent-activity");
		mkdirSync(art, { recursive: true });
		writeFileSync(join(art, `${id}.json`), JSON.stringify({ phase: n === 4 ? "waiting" : "working" }));
		file = join(w.stateDir, `time_${id}.jsonl`);
		w.herdr.addTab(`wA:t${n}`, id, `wA:p${n}`);
		Object.assign(w.herdr.pane(`wA:p${n}`), { agent: "pi", agent_session: { value: file }, agent_status: n === 4 ? "blocked" : "working" });
	}
	await assert.rejects(wrap(main), /1 subagent is running/);
});
for (const rides of [true, false]) test(`a claimed todo and its unmerged branch ${rides ? "that ride in a train leave" : "of its own keep"} the lead's word ${rides ? "enough" : "short of enough"} to wrap (docs/specs/2026-12-23-car-settle.md)`, async () => {
	const { main, lead } = await w.pair(), { project, key } = poolKey(main.cwd!), binding = { repo: main.cwd!, ref: "refs/heads/fix" };
	const item = postItem(w.stateDir, { project, task: { subject: "the fix" }, by: "boss", now: w.now });
	assert.ok("item" in claimItem(w.stateDir, key, item.id, { by: main.id, now: w.now }));
	const handedOver = { to: `car:${"a".repeat(40)}`, receipt: "r", line: "train 1224ha", at: "2026-12-24T00:00:00Z" };
	main.entries.push(entry([{ ...ready, status: "completed", ...(rides ? { handedOver } : {}), metadata: { boundBranch: binding, pool: { key, item: item.id, claim: 1 } } }]));
	main.bus.set("todo:branches", [r => Object.assign(r as object, { out: Promise.resolve({ branches: [{ session: main.id, id: 1, ...binding, state: "ahead", cleanup: [] }] }) })]);
	await request(lead);
	if (!rides) return void assert.match(await ask(main), /did not approve this wrap: branch refs\/heads\/fix is ahead/);
	assert.match(text(await wrap(main)), /Wrapped up/);
	assert.equal(confirm(main).length, 0);
});
for (const kind of ["reply", "claim", "post"]) test(`a ${kind} obligation keeps the normal confirm`, async () => {
	const { main, lead } = await w.pair();
	await request(lead);
	if (kind === "reply") main.transcript.push({ type: "custom_message", customType: "intercom_message", details: { from: { id: "x" }, message: { id: "msg", expectsReply: true, timestamp: w.now } } });
	else {
		const { project, key } = poolKey(main.cwd!);
		const item = postItem(w.stateDir, { project, task: { subject: "more" }, by: kind === "claim" ? "boss" : "session:main", now: w.now });
		if (kind === "claim") assert.ok("item" in claimItem(w.stateDir, key, item.id, { by: main.id, now: w.now }));
	}
	assert.match(await ask(main), kind === "reply" ? /reply/ : /pool/i);
});
