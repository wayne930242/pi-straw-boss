import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { type Agent, World } from "./fakes.ts";
import { stamp } from "../src/header.ts";
import { OWED_MESSAGE, OWED_MS, owedDir, owedList, owedOf, reminder, scanOwed } from "../src/owed.ts";

// Owed replies (docs/specs/2026-11-30-topic-mains.md, Owed replies; the night of 11/29 a main missed a reply it owed integ): an ask to a main, or a message marked reply=expected, is owed until the main answers it,
// its asker supersedes it, or 24 hours pass; sb reminds the main at the start of its next turn, once per turn, and the board shows it.

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
const NOW = Date.UTC(2026, 10, 30, 2, 0);
/** pi-intercom's custom message on the branch for one message that reached this session. */
const incoming = (id: string, from: { id: string; name: string }, text: string, o: { expectsReply?: boolean; at?: number; supersedes?: string } = {}) =>
	({ type: "custom_message", customType: "intercom_message", details: { from, message: { id, content: { text }, receiverReceivedAt: o.at ?? NOW - 60_000, ...(o.expectsReply ? { expectsReply: true } : {}), ...(o.supersedes ? { supersedes: o.supersedes } : {}) } } });
const assistant = () => ({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "working" }] } });
const result = (toolName: string, details: Record<string, unknown> = {}, isError = false) => ({ type: "message", message: { role: "toolResult", toolName, toolCallId: "c", isError, details } });
const sent = (to: string, replyTo?: string) => ({ type: "custom", customType: "intercom_sent", data: { to, message: { text: "done", ...(replyTo ? { replyTo } : {}) } } });
const INTEG = { id: "integ-v3-0001", name: "integ v3" };
const TOWER = { id: "sb-tower-wa", name: "tower" };
const towerAsks = (text: string) => stamp({ from: { name: "tower", id: TOWER.id, role: "tower", workspace: "Alpha" }, kind: "tower_reply", scope: "session", to: [{ name: "main", id: "main-1", role: "main" }], reply: true }, text);

test("an ask, and a message whose header says reply=expected, are owed; a plain message is not; each is due once a turn ended after it", () => {
	const list = owedOf([incoming("m1", INTEG, "is MP-1 ready?", { expectsReply: true }), incoming("m2", TOWER, towerAsks("which branch?")), incoming("m3", INTEG, "fyi: landed")], "main-1", NOW);
	assert.deepEqual(list.map((o) => [o.id, o.tower, o.waited, o.text]), [["m1", false, false, "is MP-1 ready?"], ["m2", true, false, "which branch?"]]);
	assert.equal(reminder(list, NOW), undefined, "nothing is due in the turn the ask started");
	const later = owedOf([incoming("m1", INTEG, "is MP-1 ready?", { expectsReply: true }), assistant()], "main-1", NOW);
	assert.match(reminder(later, NOW)!, /^sb: you owe a reply to message that asked for one:\n- integ v3 \(integ-v3\), 1 min ago: «is MP-1 ready\?» \(message m1\): answer with intercom reply \(replyTo: "m1"\)\nAnswer each now/);
});

test("a reply clears it (pi-intercom's record by replyTo, an sb message by a send to its sender, or an intercom result that names it); a tower's item clears with a call_tower to that tower; a superseded ask, and one past 24 h, are gone", () => {
	const ask = incoming("m1", INTEG, "ready?", { expectsReply: true });
	assert.deepEqual(owedOf([ask, assistant(), sent("someone", "m1")], "main-1", NOW), []);
	// F011 (P2): a send with no replyTo does not answer a native ask; a replyTo answers that one ask only, not the sender's other.
	assert.equal(owedOf([ask, assistant(), sent("integ v3")], "main-1", NOW).length, 1, "a send to the asker is no reply to its ask");
	const second = incoming("m1c", INTEG, "and MP-2?", { expectsReply: true });
	assert.deepEqual(owedOf([ask, second, assistant(), sent("integ v3", "m1")], "main-1", NOW).map((o) => o.id), ["m1c"], "the reply to the first leaves the second");
	const peer = stamp({ from: { name: "integ v3", id: INTEG.id, role: "main" }, kind: "call_peer", scope: "peer", to: [{ name: "main", id: "main-1", role: "main" }], reply: true }, "look at this?");
	assert.deepEqual(owedOf([incoming("p1", INTEG, peer), assistant(), sent("integ v3")], "main-1", NOW), [], "a send to its sender answers an sb message");
	assert.deepEqual(owedOf([ask, result("intercom", { replyTo: "m1" })], "main-1", NOW), []);
	assert.equal(owedOf([ask, result("intercom", { replyTo: "m1" }, true)], "main-1", NOW).length, 1, "a failed reply answers nothing");
	assert.equal(owedOf([sent("integ v3", "m1"), ask], "main-1", NOW).length, 1, "a send before the ask answers nothing");
	const tower = incoming("m2", TOWER, towerAsks("which branch?"));
	assert.deepEqual(owedOf([tower, assistant(), result("call_tower", { towerId: TOWER.id })], "main-1", NOW), []);
	assert.equal(owedOf([ask, result("call_tower", { towerId: TOWER.id })], "main-1", NOW).length, 1, "a call_tower answers no other session's ask");
	// F011: by target only: a call to another workspace's tower does not answer this tower's item.
	assert.equal(owedOf([tower, assistant(), result("call_tower", { towerId: "sb-tower-wb" })], "main-1", NOW).length, 1, "a call to another tower answers nothing here");
	assert.deepEqual(owedOf([ask, incoming("m1b", INTEG, "ready? (2)", { expectsReply: true, supersedes: "m1" })], "main-1", NOW).map((o) => o.id), ["m1b"]);
	assert.deepEqual(owedOf([incoming("m0", INTEG, "old", { expectsReply: true, at: NOW - OWED_MS - 1 })], "main-1", NOW), []);
	assert.deepEqual(owedOf([incoming("m4", { id: "main-1", name: "me" }, "mine", { expectsReply: true })], "main-1", NOW), [], "its own message is no ask to itself");
	const handoff = stamp({ from: { name: "tower", id: TOWER.id, role: "tower" }, kind: "handoff", scope: "main", to: [{ name: "main", id: "main-1", role: "main" }], reply: true }, "Request, verbatim: fix it");
	assert.deepEqual(owedOf([incoming("m5", TOWER, handoff), assistant()], "main-1", NOW), [], "a handoff's answer is the done report its opener tracks, not a reply owed each turn");
});

// The asker changed its display name after the ask. pi-intercom writes just the new name in intercom_sent,
// even though the tool addressed the session by id. A second peer shares the first eight characters of its id.
const asker = { id: "01a234ba-8807-7167-9bb5-b3d6d8f61b83", name: "old name" };
const other = { id: "01a234ba-505f-768a-a53c-4736e5fac605", name: "new name" };
const sbAsk = (from: typeof asker, origin?: string) => incoming(`sb-${from.id}`, from, stamp({ from: { ...from, role: "main" }, kind: "call_peer", scope: "main", to: [], reply: true, origin }, "ready?"));
const sendCall = (id: string, to: string) => ({ type: "toolCall", name: "intercom", id, arguments: { action: "send", to, message: "done" } });
const sendTurn = (...calls: ReturnType<typeof sendCall>[]) => ({ type: "message", message: { role: "assistant", content: calls } });
const remaining = (entries: object[]) => owedOf(entries, "main-1", NOW).map((o) => o.id);

test("a delivered call_peer clears only its resolved sender, even after a rename and with remote provenance", () => {
	for (const origin of [undefined, `remote:${"a".repeat(26)}`]) {
		const asks = [sbAsk(asker, origin), sbAsk(other), incoming("native", asker, "ready?", { expectsReply: true })];
		const peer = (id: string, status: string) => result("call_peer", { id, name: other.name, to: "sender", status });
		assert.deepEqual(remaining([...asks, peer(asker.id, "failed")]), asks.map((a) => a.details.message.id));
		assert.deepEqual(remaining([...asks, peer(asker.id, "sent")]), [`sb-${other.id}`, "native"]);
		const note = sent(other.name);
		const outbox = [{ ...note, data: { ...note.data, extension: { id: "pi-straw-boss", requestId: "out" }, messageId: "out" } }, { type: "custom", customType: "intercom_outbox_result", data: { status: "sent", to: asker.id, messageId: "out" } }];
		assert.deepEqual(remaining([...asks, ...outbox]), [`sb-${other.id}`, "native"], "a sent extension outbox receipt carries the address even without a tool result");
		assert.deepEqual(remaining([...asks, ...outbox, peer(asker.id, "sent")]), [`sb-${other.id}`, "native"], "the display-name receipt does not also clear the wrong peer");
	}
});

test("intercom send matches the delivered tool call's full or short id, not the new display name", () => {
	const asks = [sbAsk(asker), sbAsk(other)];
	for (const to of [asker.id, asker.id.slice(0, 13)]) {
		const turn = sendTurn(sendCall("c", to), sendCall("other-call", other.id));
		const note = sent(other.name), label = { ...note, data: { ...note.data, messageId: "out" } };
		const receipt = (d: object) => result("intercom", { recipientLabel: other.name, messageId: "out", ...d });
		const before = [...asks, turn].map((e, i) => ({ ...e, id: `e${i}` }));
		assert.deepEqual(remaining([...before, receipt({ error: true, delivered: false })]), asks.map((a) => a.details.message.id));
		const all = [...before, label, receipt({ delivered: true })];
		assert.deepEqual(remaining(all), [`sb-${other.id}`]);
		assert.deepEqual(owedList(scanOwed(all, "main-1", NOW, scanOwed(before, "main-1", NOW)), NOW).map((o) => o.id), [`sb-${other.id}`]);
	}
	const native = incoming("native", asker, "ready?", { expectsReply: true });
	assert.deepEqual(remaining([...asks, native, sendTurn(sendCall("c", asker.id)), result("intercom", { delivered: true, replyTo: "native" })]), asks.map((a) => a.details.message.id), "a broker-inferred replyTo clears only that pending ask, not the sender's sb request");
	assert.deepEqual(remaining([...asks, sent(`renamed (${asker.id.slice(0, 13)})`)]), [`sb-${other.id}`], "use the whole disambiguating prefix in a broker label");
});

/** One turn of a main: the messages its `before_agent_start` handlers return, then the turn's end. */
const turn = async (a: Agent) => {
	const out = (await a.fireAll("before_agent_start", { prompt: "go", systemPromptOptions: { sections: {} } })) as { message?: { customType: string; content: string; display?: boolean } }[];
	await a.fire("turn_end");
	return out.flatMap((r) => (r.message?.customType === OWED_MESSAGE ? [r.message] : []));
};

test("a main is reminded at its next turn, once per turn, sees it on the board, and the reply clears it; the board line goes with it", async () => {
	const a = world.agent({ id: "main-1", name: "sb main", pane: "wA:p1", tab: "wA:t1" });
	await a.start();
	await a.promote();
	a.transcript.push(incoming("m1", INTEG, "is MP-5730 ready for ws01?", { expectsReply: true, at: Date.now() - 120_000 }) as never);
	assert.deepEqual(await turn(a), [], "the turn the ask started has no reminder");
	const file = join(owedDir(world.stateDir), "main-1.json");
	assert.ok(existsSync(file), "the board's file is written at the turn's end");
	const board = (await a.tool("board_read", { level: "detail", name: "sb main" })).details as { local: { main: string; owed?: { from: string; text: string }[] }[] };
	assert.deepEqual(board.local.find((r) => r.main === "sb main")?.owed?.map((o) => [o.from, o.text]), [["integ v3", "is MP-5730 ready for ws01?"]]);
	a.transcript.push(assistant() as never);
	const [first, ...more] = await turn(a);
	assert.equal(more.length, 0, "one reminder message per turn");
	assert.equal(first?.display, false);
	assert.match(first!.content, /you owe a reply.*integ v3.*«is MP-5730 ready for ws01\?» \(message m1\)/s);
	assert.equal((await turn(a)).length, 1, "the next turn reminds again while it is owed");
	a.transcript.push(result("intercom", { replyTo: "m1" }) as never);
	assert.deepEqual(await turn(a), [], "answered: no reminder");
	assert.ok(!existsSync(file), "and nothing left on the board");
	const member = world.agent({ id: "member-1", pane: "wA:p2", tab: "wA:t1" });
	await member.start();
	member.transcript.push(incoming("m9", INTEG, "you there?", { expectsReply: true }) as never, assistant() as never);
	assert.deepEqual(await turn(member), [], "a member is not a main: no owed replies");
});

test("a reloaded reply tracker missing an ask does not clear it until the broker record is gone", async () => {
	const main = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", env: { PI_CODING_AGENT_DIR: world.stateDir } });
	await main.start(); await main.promote();
	const id = "3e0df8f2", now = Date.now(), ask = incoming(id, asker, "hold?", { expectsReply: true, at: now });
	const call = { type: "message", message: { role: "assistant", content: [{ ...sendCall("c", asker.id), arguments: { action: "reply", replyTo: id, message: "done" } }] } };
	const refused = (named: string) => ({ type: "message", message: { ...result("intercom", { error: true }).message, content: [{ type: "text", text: `Failed to reply: No pending ask with message ID "${named}". Run \`pending\` to see waiting asks, or use \`send\` for a new message.` }] } });
	const dir = join(world.stateDir, "intercom", "pending-asks"), record = join(dir, `${id}.json`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(record, JSON.stringify({ messageId: id, asker: { sessionId: asker.id }, target: { sessionId: "main-1" }, expiresAt: now + 600_000 }));
	main.transcript.push(ask, call, refused(id));
	assert.match((await turn(main))[0]?.content ?? "", /message 3e0df8f2\)/, "the broker still has the ask");
	unlinkSync(record);
	assert.deepEqual(await turn(main), []);
	const board = JSON.parse(readFileSync(join(owedDir(world.stateDir), "main-1.json"), "utf8"));
	assert.deepEqual(board.dropped.map((r: { id: string; reason: string }) => [r.id, r.reason]), [[id, "not pending"]]);
});

test("a subagent owner's bye clears its ask without a broker reading, not one from a later use of its pid", async () => {
	const main = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1" });
	await main.start(); await main.promote();
	const from = { ...asker, pid: process.pid, trustedLocal: true }, end = Date.now() - 1000;
	main.transcript.push(incoming("old", from, "old?", { expectsReply: true, at: end - 100 }), incoming("new", from, "new?", { expectsReply: true, at: end + 100 }), assistant());
	const dir = join(world.stateDir, "procs"); mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "owners.json"), JSON.stringify({ v: 1, owners: [{ pid: process.pid, subagentId: "run-1", helloAt: end - 1000, ended: { at: end, reason: "bye" } }] }));
	assert.match((await turn(main))[0]!.content, /owe a reply[^]*message new\)/);
});

test("an sb request remains owed after a main's pid exits or when a subagent did not say bye", async () => {
	const main = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1" });
	await main.start(); await main.promote();
	const child = spawnSync(process.execPath, ["-e", ""]); assert.equal(child.status, 0);
	const peer = { ...asker, pid: child.pid, trustedLocal: true }, now = Date.now();
	main.transcript.push(incoming("peer", peer, sbAsk(asker).details.message.content.text, { at: now }), assistant());
	const dir = join(world.stateDir, "procs"); mkdirSync(dir, { recursive: true });
	for (const facts of [undefined, { ended: { at: now, reason: "bye" } }, { subagentId: "run-1", ended: { at: now, reason: "pid gone" } }]) {
		if (facts) writeFileSync(join(dir, "owners.json"), JSON.stringify({ v: 1, owners: [{ pid: child.pid, helloAt: now - 100, ...facts }] }));
		assert.match((await turn(main))[0]?.content ?? "", /message peer\): answer with intercom send/);
	}
});

test("the next reminder reconciles old board rows with scoped pending records and records each drop", async () => {
	const dir = join(world.stateDir, "intercom", "pending-asks"), prefix = createHash("sha256").update("team").digest("hex");
	const main = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", env: { PI_CODING_AGENT_DIR: world.stateDir, PI_INTERCOM_SCOPE_ID: "team" } });
	await main.start(); await main.promote();
	const now = Date.now(), native = (id: string) => incoming(id, asker, id, { expectsReply: true, at: now });
	main.transcript.push(native("keep"), native("expired"), native("cancelled"), assistant());
	const board = join(owedDir(world.stateDir), "main-1.json");
	assert.match((await turn(main))[0]!.content, /owe 3 replies/, "an unavailable broker directory is not proof of absence");
	mkdirSync(dir, { recursive: true });
	const record = (id: string, expiresAt: number) => writeFileSync(join(dir, `${prefix}-${id}.json`), JSON.stringify({ askId: id, messageId: id, asker: { sessionId: asker.id }, target: { sessionId: "main-1" }, expiresAt }));
	record("keep", now + 600_000); record("expired", now - 1);
	assert.match((await turn(main))[0]!.content, /owe a reply[^]*message keep\)/);
	const rows = () => JSON.parse(readFileSync(board, "utf8"));
	assert.deepEqual(rows().items.map((r: { text: string }) => r.text), ["keep"]);
	assert.deepEqual(rows().dropped.map((r: { id: string; reason: string }) => [r.id, r.reason]).sort(), [["cancelled", "not pending"], ["expired", "expired"]]);
	unlinkSync(join(dir, `${prefix}-keep.json`));
	assert.deepEqual(await turn(main), []);
	assert.deepEqual(rows().items, []);
	assert.equal(rows().dropped.length, 3);
	assert.deepEqual(owedOf([...main.transcript, ...main.entries.map(e => ({ type: "custom", ...e }))], "main-1", Date.now()), [], "the session branch also records the drops for reload, rotate and fork");
});

// F011: pi-intercom refuses a replyTo for a message that was no native ask of its own, so the reminder names a way that reaches the asker.
test("an sb message marked reply=expected is answered by a send to its sender, a native ask by intercom reply, a tower's by call_tower", () => {
	const peer = stamp({ from: { name: "ttt main", id: "main-ttt1", role: "main", workspace: "Alpha" }, kind: "call_peer", scope: "peer", to: [{ name: "main", id: "main-1", role: "main" }], reply: true }, "can you look at the claim race?");
	const list = owedOf([incoming("p1", { id: "main-ttt1", name: "ttt main" }, peer), incoming("n1", INTEG, "ready?", { expectsReply: true }), incoming("t1", TOWER, towerAsks("which branch?")), assistant()], "main-1", NOW);
	assert.deepEqual(list.map((o) => [o.id, o.native, o.tower]), [["p1", false, false], ["n1", true, false], ["t1", false, true]]);
	const text = reminder(list, NOW)!;
	assert.match(text, /«can you look at the claim race\?» \(message p1\): answer with intercom send \(to: "main-ttt1"\) without replyTo; this is an sb request, not an intercom pending ask/);
	assert.match(text, /\(message n1\): answer with intercom reply \(replyTo: "n1"\)/);
	assert.match(text, /\(message t1\): answer with call_tower/);
});

// F012: a turn reads only what the branch gained since the last read; a branch that changed under it is read again whole.
test("the scan goes on from where it stopped on the same branch, and starts over on another", () => {
	const withId = <T extends object>(id: string, e: T) => ({ id, ...e });
	const a = [withId("e1", incoming("m1", INTEG, "ready?", { expectsReply: true })), withId("e2", assistant())];
	const first = scanOwed(a, "main-1", NOW);
	assert.equal(first.count, 2);
	const b = [...a, withId("e3", incoming("m2", INTEG, "and MP-2?", { expectsReply: true })), withId("e4", result("intercom", { replyTo: "m1" }))];
	const next = scanOwed(b, "main-1", NOW, first);
	assert.deepEqual(owedList(next, NOW), owedOf(b, "main-1", NOW), "the same answer as a whole read");
	assert.deepEqual(owedList(next, NOW).map((o) => [o.id, o.waited]), [["m2", false]]);
	assert.equal(first.open.size, 1, "the earlier scan is not changed by the next");
	const other = [withId("x1", incoming("m3", INTEG, "other branch", { expectsReply: true })), withId("x2", assistant()), withId("x3", assistant())];
	assert.deepEqual(owedList(scanOwed(other, "main-1", NOW, next), NOW).map((o) => o.id), ["m3"], "another branch is read whole");
	// F012 (P3): what lapsed since the last scan is dropped when the scan goes on, not only hidden.
	assert.equal(scanOwed([...b, withId("e5", assistant())], "main-1", NOW + OWED_MS, next).open.size, 0, "the lapsed m2 is gone from the scan");
});

// F011 (P2): only a call that succeeded answers, and a native ask, even a tower's, is answered by an intercom reply to its id, never by call_tower.
test("a refused reply answers nothing, and a tower's native ask is answered by intercom reply to its id alone", () => {
	const ask = incoming("m1", INTEG, "ready?", { expectsReply: true });
	assert.equal(owedOf([ask, assistant(), result("intercom", { error: true, replyTo: "m1" })], "main-1", NOW).length, 1, "pi-intercom's refusal names the replyTo it refused");
	assert.equal(owedOf([ask, assistant(), result("intercom", { delivered: false, replyTo: "m1" })], "main-1", NOW).length, 1, "an undelivered reply");
	const towerAsk = incoming("t1", TOWER, "which branch?", { expectsReply: true });
	const [item] = owedOf([towerAsk, assistant()], "main-1", NOW);
	assert.deepEqual([item!.native, item!.tower], [true, false]);
	assert.match(reminder([item!], NOW)!, /\(message t1\): answer with intercom reply \(replyTo: "t1"\)/);
	assert.equal(owedOf([towerAsk, assistant(), result("call_tower", { towerId: TOWER.id })], "main-1", NOW).length, 1, "a call_tower does not answer the tower's native ask");
	assert.deepEqual(owedOf([towerAsk, assistant(), result("intercom", { replyTo: "t1" })], "main-1", NOW), [], "its id does");
});

// B4 (boss 2026-12-06): the reminder fired twice for an ask pi-intercom already called no longer open. Its refusal of a reply to a closed ask (E_REPLY_TARGET), and of one whose asker left, dismiss
// the ask there, so they clear the owed reply here too, by the replyTo the call named or the one native ask of the asker it addressed; any other refusal answers nothing.
test("an ask pi-intercom reports no longer open clears the owed reply; another refusal does not", () => {
	const ask = incoming("m1", INTEG, "ready?", { expectsReply: true }), other = incoming("m9", { id: "peer-0002", name: "peer" }, "and you?", { expectsReply: true });
	const call = (id: string, args: Record<string, unknown>) => ({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", name: "intercom", id, arguments: { message: "done", ...args } }] } });
	const answer = (id: string, details: Record<string, unknown>) => ({ type: "message", message: { role: "toolResult", toolName: "intercom", toolCallId: id, isError: false, details } });
	const closed = { delivered: false, delivery: "failed", code: "E_REPLY_TARGET", reason: "Reply target does not match a pending ask", error: true };
	assert.deepEqual(remaining([ask, other, assistant(), call("r1", { action: "reply", replyTo: "m1" }), answer("r1", closed)]), ["m9"], "a reply refused as closed, by its replyTo");
	assert.deepEqual(remaining([ask, other, assistant(), call("r2", { action: "reply", to: INTEG.id }), answer("r2", closed)]), ["m9"], "by the asker it named");
	assert.deepEqual(remaining([ask, assistant(), call("r3", { action: "reply" }), answer("r3", closed)]), [], "the one native ask open");
	assert.deepEqual(remaining([ask, other, assistant(), call("r4", { action: "send", to: "integ v3", replyTo: "m1" }), answer("r4", closed)]), ["m9"], "a send with replyTo refused as closed");
	assert.deepEqual(remaining([ask, other, assistant(), call("r5", { action: "reply", replyTo: "m1" }), answer("r5", { delivered: false, reason: "Session not found" })]), ["m9"], "a reply whose asker left");
	assert.deepEqual(remaining([ask, other, assistant(), call("r6", { action: "reply" }), answer("r6", closed)]), ["m1", "m9"], "two asks open and none named: nothing is guessed");
	assert.deepEqual(remaining([ask, assistant(), call("r7", { action: "reply", replyTo: "m1" }), answer("r7", { delivered: false, code: "E_TIMEOUT", reason: "timed out", error: true })]), ["m1"], "another refusal answers nothing");
	assert.deepEqual(remaining([ask, assistant(), call("r8", { action: "send", to: "integ v3", replyTo: "m1" }), answer("r8", { delivered: false, reason: "Session not found" })]), ["m1"], "a send's lost session is not intercom's dismissal");
	// Review R-F001: the broker answers E_REPLY_TARGET also for a reply aimed at the wrong one of an asker's open asks ("the pending ask"); pi-intercom keeps that ask, and so does the owed list.
	assert.deepEqual(remaining([ask, assistant(), call("r9", { action: "reply", replyTo: "m1" }), answer("r9", { ...closed, reason: "Reply target does not match the pending ask" })]), ["m1"], "a reply to the wrong ask: the ask is still open");
});
