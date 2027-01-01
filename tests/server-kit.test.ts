import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { holdRole, loadRecord, parkRole, recordPath, rolesDir } from '../src/roles.ts';
import { tellVia } from "../src/server/boardpanel.ts";
import { createHeadlessKit } from "../src/server/kit.ts";
import { readLedger } from '../src/revive.ts';
import { type Channel, type Config, REGISTER } from "../src/state.ts";
import { FakeClient, StubClient } from "./intercom-fakes.ts";
import { FakeBroker, FakeHerdr, until } from "./fakes.ts";

const OUTBOX = "intercom:outbox-request", RESULT = "intercom:outbox-result";
const NS = "straw-boss/tab/7762";
// The wait for a receipt ends one event-loop turn later: the stub's receipt, scheduled in its send, comes first when one comes at all.
const setup = (stateDir?: string) => {
	const client = new StubClient(), kit = createHeadlessKit({ client, env: { PI_INTERCOM_SESSION_ID: "server-aaaa" }, cfg: { stateDir } as Config, receiptWait: () => new Promise((resolve) => setImmediate(resolve)) });
	kit.attach(client);
	const events: Record<string, unknown>[] = [];
	let channel!: Channel;
	kit.pi.events.emit(REGISTER, { namespace: NS, ownerEligible: true, onReady: (c: Channel) => (channel = c), onEvent: (e: Record<string, unknown>) => events.push(e) });
	const results: Record<string, unknown>[] = [];
	kit.pi.events.on(RESULT, (data) => results.push(data as Record<string, unknown>));
	const request = (over: Record<string, unknown> = {}) => kit.pi.events.emit(OUTBOX, { version: 1, requestId: "r1", extensionId: "pi-straw-boss", extensionName: "Pi Straw Boss", to: "tower", message: "hi", ...over });
	return { client, kit, events, channel, results, request };
};

test("the kit is the session's id and the event bus, and any other member of pi throws", () => {
	const { kit } = setup();
	assert.equal(kit.me(), "server-aaaa");
	assert.throws(() => kit.pi.registerTool({} as never), /not available in the sb server/);
	assert.throws(() => kit.pi.on("session_start", () => {}), /not available/);
});

test("registering a namespace tells the broker the capability, hands over a channel at once, and says it is connected", () => {
	const { client, events, channel, kit } = setup();
	assert.deepEqual(client.capabilities, [[{ namespace: NS, ownerEligible: true }]]);
	assert.deepEqual(channel.snapshot(), { connected: true, supported: true });
	assert.deepEqual(events, [{ type: "connection", connected: true, supported: true }]);
	assert.throws(() => kit.pi.events.emit(REGISTER, { namespace: NS, ownerEligible: true, onReady: () => {}, onEvent: () => {} }), /already registered/);
	assert.throws(() => kit.pi.events.emit(REGISTER, { namespace: "Bad Name", ownerEligible: true, onReady: () => {}, onEvent: () => {} }), /Invalid intercom extension namespace/);
});

test("owner, state, claims, and the roster's changes reach the namespace as they do in pi-intercom, and the snapshot follows", () => {
	const { client, events, channel } = setup();
	events.length = 0;
	client.broker({ type: "extension_owner", namespace: NS, ownerId: "server-aaaa", ownerEpoch: "e1" });
	client.broker({ type: "extension_state", namespace: NS, revision: 3, payload: { v: 1, main: "pi-b" } });
	client.broker({ type: "extension_message", namespace: NS, fromSessionId: "pi-b", ownerId: "server-aaaa", ownerEpoch: "e1", payload: { type: "claim", force: false } });
	client.broker({ type: "extension_state_result", namespace: NS, committed: false, revision: 3, reason: "stale" });
	client.broker({ type: "session_left", sessionId: "pi-b" });
	client.broker({ type: "extension_owner", namespace: "other/ns", ownerId: "x", ownerEpoch: "e" });
	assert.deepEqual(channel.snapshot(), { connected: true, supported: true, owner: { sessionId: "server-aaaa", epoch: "e1" }, state: { revision: 3, payload: { v: 1, main: "pi-b" } } });
	assert.deepEqual(events, [
		{ type: "owner", owner: { sessionId: "server-aaaa", epoch: "e1" } },
		{ type: "state", state: { revision: 3, payload: { v: 1, main: "pi-b" } } },
		{ type: "message", fromSessionId: "pi-b", owner: { sessionId: "server-aaaa", epoch: "e1" }, payload: { type: "claim", force: false } },
		{ type: "state_result", committed: false, revision: 3, reason: "stale" },
		{ type: "session_left", sessionId: "pi-b" },
	]);
	client.broker({ type: "extension_owner", namespace: NS });
	assert.equal(channel.snapshot().owner, undefined);
});

test("publish goes to the owner by default, commitState carries the owner's epoch and revision and only the owner may commit", () => {
	const { client, channel } = setup();
	channel.publish({ type: "claim", force: true });
	channel.publish({ n: 1 }, { audience: "capable" });
	assert.throws(() => channel.commitState({ v: 1 }), /not the owner of/);
	client.broker({ type: "extension_owner", namespace: NS, ownerId: "server-aaaa", ownerEpoch: "e9" });
	client.broker({ type: "extension_state", namespace: NS, revision: 4, payload: {} });
	channel.commitState({ v: 1, main: "server-aaaa" });
	channel.commitState({ v: 1 }, 7);
	assert.deepEqual(client.frames, [
		{ type: "extension_publish", namespace: NS, audience: "owner", payload: { type: "claim", force: true } },
		{ type: "extension_publish", namespace: NS, audience: "capable", payload: { n: 1 } },
		{ type: "extension_state_commit", namespace: NS, ownerEpoch: "e9", expectedRevision: 4, payload: { v: 1, main: "server-aaaa" } },
		{ type: "extension_state_commit", namespace: NS, ownerEpoch: "e9", expectedRevision: 7, payload: { v: 1 } },
	]);
	client.connected = false;
	assert.throws(() => channel.publish({}), /not connected/);
	assert.rejects(channel.listSessions(), /not connected/);
});

test('a Straw Link notice can wake its offline owner by id, but never counts as a confirmed forward', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'sb-mail-')), file = join(dir, 'old.jsonl'), path = recordPath(dir, file), at = Date.now();
	mkdirSync(rolesDir(dir));
	writeFileSync(path, JSON.stringify({ role: 'main', workspace: 'wA', tab: 't', pane: 'p', file, at }));
	parkRole(dir, file, 'p', at, { session: 'main-2', name: 'Build', why: 'CI', until: at + 7200000, links: [], tickets: [] });
	const { client, results, request } = setup(dir);
	client.deliver = { delivered: true, delivery: 'queued' };
	request({ requestId: 'forward', to: 'main-2', confirm: true });
	await until(() => results.length === 1, 'forward');
	assert.equal(results[0]?.status, 'blocked'); assert.equal(loadRecord(path)?.park?.wake, undefined);
	request({ requestId: 'notice', to: 'main-2', exact: true, message: 'Link state' });
	await until(() => results.length === 2, 'notice');
	assert.equal(results[1]?.status, 'sent'); assert.match(loadRecord(path)?.park?.wake ?? '', /message/);
	assert.deepEqual(client.sent.map(s => s.text), ['Link state']);
});

test('a broker that has pruned a parked id leaves exact Link mail with sb and starts a wake', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'sb-pruned-')), file = join(dir, 'old.jsonl'), path = recordPath(dir, file), at = Date.now() - 25 * 3600000;
	mkdirSync(rolesDir(dir));
	writeFileSync(path, JSON.stringify({ role: 'main', workspace: 'wA', tab: 't', pane: 'p', file, at }));
	parkRole(dir, file, 'p', at, { session: 'main-2', name: 'Build', why: 'CI', until: at + 48 * 3600000, links: [], tickets: [] });
	const { client, results, request } = setup(dir);
	client.deliver = { delivered: false, reason: 'Session not found', delivery: 'failed' };
	request({ requestId: 'notice', to: 'main-2', exact: true, message: 'Link state after 25 hours' });
	await until(() => results.length === 1, 'notice');
	assert.deepEqual(readLedger(dir, file).missed.map(m => m.text), ['Link state after 25 hours']);
	assert.ok(loadRecord(path)?.park?.wake); assert.equal(results[0]?.status, 'sent');
});

test('mail the broker queued for a put-away main stays with sb too: under his pause sb takes it back from the broker', async () => {
	for (const held of [false, true]) for (const withdrawn of [true, false]) {
		const dir = mkdtempSync(join(tmpdir(), 'sb-queued-')), file = join(dir, 'old.jsonl'), at = Date.now() - 1000;
		mkdirSync(rolesDir(dir)); writeFileSync(recordPath(dir, file), JSON.stringify({ role: 'main', workspace: 'wA', tab: 't', pane: 'p', file, at }));
		parkRole(dir, file, 'p', at, { session: 'main-2', name: 'Build', why: 'CI', until: at + 7200000, links: [], tickets: [] }); if (held) holdRole(dir, file, at, at, {});
		const { client, results, request } = setup(dir); client.deliver = { delivered: true, delivery: 'queued' }; client.cancelMessage = async id => { client.cancelled.push(id); return { id, delivered: withdrawn }; };
		request({ requestId: 'notice', to: 'main-2', exact: true, message: 'Link state', noWake: true }); await until(() => results.length === 1, 'notice');
		assert.equal(results[0]?.status, 'sent'); assert.deepEqual(client.cancelled, held ? ['notice'] : []);
		assert.deepEqual(readLedger(dir, file).missed.map(m => [m.text, m.broker]), [['Link state', { id: 'notice', ...(held && withdrawn && { back: true }) }]]); assert.equal(loadRecord(recordPath(dir, file))?.park?.wake, undefined);
	}
});

test('a notice the server sends itself to a main he has paused is kept, and counts as told', async () => {
	for (const held of [false, true]) for (const gone of [false, true]) {
		const dir = mkdtempSync(join(tmpdir(), 'sb-tell-')), file = join(dir, 'old.jsonl'), at = Date.now() - 1000;
		mkdirSync(rolesDir(dir)); writeFileSync(recordPath(dir, file), JSON.stringify({ role: 'main', workspace: 'wA', tab: 't', pane: 'p', file, at }));
		parkRole(dir, file, 'p', at, { session: 'main-2', name: 'Build', why: 'CI', until: at + 7200000, links: [], tickets: [] }); if (held) holdRole(dir, file, at, at, {});
		const client = new StubClient(); client.deliver = gone ? { delivered: false, reason: 'Session not found', delivery: 'failed' } : { delivered: true, delivery: 'queued' };
		client.cancelMessage = async id => { client.cancelled.push(id); return { id, delivered: true }; };
		const tell = tellVia(() => client, 'server-aaaa', dir, 'capacity_notice'), say = () => tell('main-2', 'Do not continue this claim.', undefined, { messageId: 'n-1' });
		assert.equal(await say(), gone && !held ? false : 'queued'); if (!gone) assert.equal(await say(), 'queued');
		const { missed } = readLedger(dir, file); assert.deepEqual(missed.map(m => m.broker), gone ? held ? [undefined] : [] : [{ id: 'n-1', ...(held && { back: true }) }], 'another try of one message is kept once');
		for (const m of missed) assert.match(m.text, /Do not continue this claim\./); assert.equal(client.cancelled.includes('n-1'), held && !gone); assert.equal(loadRecord(recordPath(dir, file))?.park?.wake, undefined);
	}
});

test("an outbox request resolves the target by id, name, or id prefix, sends it with the request id, and answers sent", async () => {
	const { client, results, request } = setup();
	client.sessions = [{ id: "server-aaaa", name: "me" }, { id: "tower-1234", name: "Tower" }, { id: "pi-5678", name: "Worker" }];
	request({ requestId: "by-name", to: "tower" });
	request({ requestId: "by-prefix", to: "pi-56", message: "second" });
	await until(() => results.length === 2, "two results");
	assert.deepEqual(client.sent.map((s) => [s.to, s.text, s.messageId]), [["tower-1234", "hi", "by-name"], ["pi-5678", "second", "by-prefix"]]);
	assert.deepEqual(results.map((r) => [r.requestId, r.status, r.messageId, r.extensionId]), [["by-name", "sent", "by-name", "pi-straw-boss"], ["by-prefix", "sent", "by-prefix", "pi-straw-boss"]]);
});

test("an outbox request that cannot go says why: no such session, several, itself, a refusal, a closed socket, a repeated or malformed request", async () => {
	const { client, kit, results, request } = setup();
	client.sessions = [{ id: "server-aaaa", name: "me" }, { id: "a-1", name: "dup" }, { id: "a-2", name: "dup" }, { id: "b-1", name: "ok" }];
	request({ requestId: "none", to: "nobody" });
	request({ requestId: "many", to: "dup" });
	request({ requestId: "self", to: "me" });
	client.deliver = { delivered: false, reason: "gone" };
	request({ requestId: "refused", to: "ok" });
	request({ requestId: "none", to: "ok" });
	request({ requestId: "bad", version: 2 });
	request({ requestId: "empty", message: "  " });
	kit.pi.events.emit(OUTBOX, "nonsense");
	await until(() => results.length === 7, "results");
	const by = (id: string, status?: string) => results.find((r) => r.requestId === id && (!status || r.status === status));
	assert.deepEqual([by("none", "blocked")?.status, by("none", "blocked")?.code], ["blocked", "target_not_found"]);
	assert.deepEqual([by("many")?.status, by("many")?.code], ["blocked", "target_ambiguous"]);
	assert.deepEqual([by("self")?.status, by("self")?.code], ["blocked", "self_target"]);
	assert.deepEqual([by("refused")?.status, by("refused")?.code, by("refused")?.detail], ["failed", "delivery_failed", "gone"]);
	assert.deepEqual([by("bad")?.status, by("bad")?.code], ["rejected", "invalid_request"]);
	assert.equal(results.filter((r) => r.code === "duplicate_request").length, 1);
	client.connected = false;
	request({ requestId: "closed" });
	await until(() => results.length === 8, "the closed result");
	assert.deepEqual([by("closed")?.status, by("closed")?.code], ["failed", "session_unavailable"]);
});

test("MIDRUN5-F002: a send whose outcome pi-intercom does not know, or that threw once the client had it, fails as delivery_unknown, apart from one that failed for certain", async () => {
	const { client, results, request } = setup();
	client.sessions = [{ id: "server-aaaa" }, { id: "b-1", name: "ok" }];
	client.deliver = { delivered: false, reason: "Receiver did not confirm receipt within 5000ms", delivery: "unknown" };
	request({ requestId: "lost", to: "ok" });
	await until(() => results.length === 1, "the lost receipt");
	client.deliver = { delivered: false, reason: "no route", delivery: "failed" };
	request({ requestId: "refused", to: "ok" });
	await until(() => results.length === 2, "the refusal");
	client.send = async () => { throw new Error("Send timeout"); };
	request({ requestId: "timeout", to: "ok" });
	await until(() => results.length === 3, "the timeout");
	assert.deepEqual(results.map((r) => [r.requestId, r.status, r.code, r.detail]), [["lost", "failed", "delivery_unknown", "Receiver did not confirm receipt within 5000ms"], ["refused", "failed", "delivery_failed", "no route"], ["timeout", "failed", "delivery_unknown", "Send timeout"]]);
});

test("a dropped connection tells every namespace it is gone and fails what was in flight; the reconnection registers the capabilities again", async () => {
	const { client, kit, events, results, request } = setup();
	client.sessions = [{ id: "server-aaaa" }, { id: "tower-1", name: "t" }];
	client.listSessions = () => new Promise(() => {}); // never answers
	request({ requestId: "inflight", to: "t" });
	events.length = 0;
	client.drop();
	assert.deepEqual(events, [{ type: "connection", connected: false, supported: false }, { type: "owner" }]);
	await until(() => results.length === 1, "the failed request");
	assert.equal(results[0]?.code, "session_unavailable");
	const next = new StubClient();
	kit.attach(next);
	events.length = 0;
	await next.connect({} as never, "server-aaaa");
	assert.deepEqual(next.capabilities, [[{ namespace: NS, ownerEligible: true }]]);
	assert.deepEqual(events, [{ type: "connection", connected: true, supported: true }]);
	client.broker({ type: "session_left", sessionId: "x" });
	assert.equal(events.length, 1, "the client that was replaced is no longer listened to");
});

test("a broker without extension-bus-v1 is reported unsupported and gets no capabilities", async () => {
	const client = new StubClient();
	client.features.clear();
	const kit = createHeadlessKit({ client, env: {}, cfg: {} as Config });
	kit.attach(client);
	let channel!: Channel;
	const events: unknown[] = [];
	kit.pi.events.emit(REGISTER, { namespace: NS, ownerEligible: true, onReady: (c: Channel) => (channel = c), onEvent: (e: unknown) => events.push(e) });
	assert.deepEqual(client.capabilities, []);
	assert.equal(channel.snapshot().supported, false);
	assert.deepEqual(events, [{ type: "connection", connected: true, supported: false }]);
});

// FWD-F003 (review of fix/forward-loss): the server's reach sends to a session id it read from the net, and the outbox must not take another session for it when that one is gone.
test("an exact request goes to the session with that id and to no other: no name and no prefix stand in; a queued one stays queued (FWD-F005)", async () => {
	const { client, results, request } = setup();
	client.sessions = [{ id: "server-aaaa", name: "me" }, { id: "sb-tower-w1x0", name: "Tower" }, { id: "pi-5678", name: "pi-1234" }];
	request({ requestId: "by-name", to: "pi-1234", exact: true });
	request({ requestId: "by-prefix", to: "sb-tower-w1", exact: true });
	request({ requestId: "by-id", to: "pi-5678", exact: true });
	await until(() => results.length === 3, "three results");
	const by = (id: string) => results.find((r) => r.requestId === id);
	assert.deepEqual([by("by-name")?.status, by("by-name")?.code], ["blocked", "target_not_found"]);
	assert.deepEqual([by("by-prefix")?.status, by("by-prefix")?.code], ["blocked", "target_not_found"]);
	assert.equal(by("by-id")?.status, "sent");
	assert.deepEqual(client.sent.map((s) => s.to), ["pi-5678"]);
	// A notice (wait_returned, link_wait) keeps the broker's mailbox: the session gets it when it reconnects.
	client.deliver = { delivered: true, delivery: "queued" };
	request({ requestId: "queued", to: "pi-5678", exact: true });
	await until(() => results.length === 4, "the queued result");
	assert.deepEqual([by("queued")?.status, by("queued")?.messageId], ["sent", "queued"]);
	assert.deepEqual(client.cancelled, []);
});

test("a request that must be confirmed counts only when the session with that id took it: queued is withdrawn and fails, a receipt from another session is a redirect, and with no receipt the target must still be the same live session", async () => {
	const { client, results, request } = setup();
	client.sessions = [{ id: "server-aaaa", name: "me" }, { id: "integ-1", name: "integ acme", endpointEpoch: "e1" } as never, { id: "integ-2", name: "integ acme 2" }];
	const by = (id: string) => results.find((r) => r.requestId === id);
	const go = async (requestId: string, n: number) => (request({ requestId, to: "integ-1", exact: true, confirm: true }), await until(() => results.length === n, requestId));
	await go("receipt", 1);
	assert.deepEqual([by("receipt")?.status, by("receipt")?.messageId], ["sent", "receipt"]);
	client.deliver = { delivered: true, delivery: "queued" };
	await go("queued", 2);
	assert.deepEqual([by("queued")?.status, by("queued")?.code, by("queued")?.messageId], ["failed", "target_offline", "queued"]);
	assert.match(String(by("queued")?.detail), /^Session "integ-1" went offline before delivery; the broker's queued copy was withdrawn$/);
	assert.deepEqual(client.cancelled, ["queued"]);
	// pi-intercom's broker hands a message for a session that just left to the one live session of its name and folder: the receipt comes from that one.
	client.deliver = { delivered: true };
	client.receiptFrom = "integ-2";
	await go("moved", 3);
	assert.deepEqual([by("moved")?.status, by("moved")?.code], ["failed", "redirected"]);
	assert.match(String(by("moved")?.detail), /^The broker handed it to session integ-2, not to integ-1: it did not reach the session it was for$/);
	// A receiver that sends no receipts: the target is looked up again after the send.
	client.receiptFrom = null;
	await go("silent-live", 4);
	assert.equal(by("silent-live")?.status, "sent");
	const send = client.send.bind(client);
	client.send = async (to, options) => ((client.sessions = client.sessions.filter((x) => x.id !== "integ-1")), send(to, options));
	await go("silent-gone", 5);
	assert.deepEqual([by("silent-gone")?.status, by("silent-gone")?.code], ["failed", "unconfirmed"]);
	assert.match(String(by("silent-gone")?.detail), /^Session integ-1 sent no receipt and is no longer the same live session after the send: the broker may have handed the message to another session$/);
});

// FWD-F006 (third review of fix/forward-loss): the check after a missing receipt.
test("a confirmed send with no receipt in time reads the receipts again after its look at the net: one from another session that came during the look is a redirect", async () => {
	const { client, results, request } = setup();
	client.sessions = [{ id: "server-aaaa", name: "me" }, { id: "integ-1", name: "integ acme", endpointEpoch: "e1" } as never];
	client.receiptFrom = null;
	const list = client.listSessions;
	// The successor's receipt comes while the server looks at the net, after the wait for a receipt ended.
	client.listSessions = async () => (client.broker({ type: "message_receipt", from: { id: "integ-2" }, receipt: { messageId: "late", status: "receiver_received", timestamp: Date.now() } }), list());
	request({ requestId: "late", to: "integ-1", exact: true, confirm: true });
	await until(() => results.length === 1, "the result");
	assert.deepEqual([results[0]?.status, results[0]?.code], ["failed", "redirected"]);
	assert.match(String(results[0]?.detail), /^The broker handed it to session integ-2, not to integ-1/);
});

test("a confirmed send with no receipt counts only for a target whose endpoint epoch is known and the same after the send: a live id with no epoch is unconfirmed", async () => {
	const { client, results, request } = setup();
	client.sessions = [{ id: "server-aaaa", name: "me" }, { id: "integ-1", name: "integ acme" }];
	client.receiptFrom = null;
	request({ requestId: "no-epoch", to: "integ-1", exact: true, confirm: true });
	await until(() => results.length === 1, "the result");
	assert.deepEqual([results[0]?.status, results[0]?.code], ["failed", "unconfirmed"]);
	assert.match(String(results[0]?.detail), /^Session integ-1 sent no receipt, and no endpoint epoch shows it is the same live session after the send/);
});

test("the test broker's client hears a receipt only from the client that took the message: a peer that takes no messages sends none (FWD-F007)", async () => {
	const broker = new FakeBroker(new FakeHerdr()), a = new FakeClient(broker, "wA:p1"), b = new FakeClient(broker, "wA:p2");
	await a.connect({ name: "a" } as never, "a-1");
	await b.connect({ name: "b" } as never, "b-1");
	broker.connect({ id: "raw-1", name: "raw", pane: "wA:p3", regs: new Map() });
	const heard: [unknown, unknown][] = [];
	a.onBrokerMessage((m) => void (m.type === "message_receipt" && heard.push([(m.from as { id: string }).id, (m.receipt as { messageId: string }).messageId])));
	assert.equal((await a.send("raw-1", { text: "x", messageId: "to-raw" })).delivered, true);
	assert.equal((await a.send("b-1", { text: "y", messageId: "to-b" })).delivered, true);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(heard, [["b-1", "to-b"]]);
});
