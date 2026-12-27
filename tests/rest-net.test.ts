import assert from "node:assert/strict";
import { test } from "node:test";
import type { BossWait, Net, Unit } from "../src/contracts/snapshot.ts";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { memorySummary } from "../src/server/towermemory.ts";
import { createAsk } from "../src/server/jobask.ts";
import { writeAsk, readAsk } from "../src/jobs/ledger.ts";
import { replyDue } from "../src/restpending.ts";
import { trackRest } from "../src/restfacts.ts";
import { trackMonitors } from "../src/monitors.ts";
import type { Bus } from "../src/owners.ts";
import { wireOf } from "../src/rest.ts";
import type { RestWire } from "../src/rest.ts";
import { settleRests, type WatchBook } from "../src/restnet.ts";

// The server's half of why an agent rests (src/restnet.ts): the session's word, the net, the watches and the lines, joined into one short record per unit.

const NOW = 1_800_000_000_000, MIN = 60_000;
const unit = (key: string, over: Partial<Unit> = {}): Unit => ({ id: key, key, control: true, name: `${key}-name`, role: "main", mark: "idle", subs: [], ...over });
const STOPPED: RestWire = { started: NOW - 2 * 864e5, end: NOW - 6 * MIN, loops: { n: 0 }, todo: { open: 3, free: 3 } };
const line = (session: string, state?: string) => ({ line: "box", width: 1, holders: state ? [{ entry: { session, state } }] : [], waiters: state ? [] : [{ entry: { session: "other" } }, { entry: { session } }] });
const netOf = (units: Unit[], over: Partial<Net> = {}): Net => ({ bases: [{ id: "w", label: "W", mark: "idle", tower: null, outposts: [], outside: [], tabs: [{ id: "t", label: "t", units }] }], lines: { lines: [] } as unknown as Net["lines"], ...over });
const book = (rows: Record<string, { key: string; added?: number; toldAt?: number; ended?: number; item?: string }[]> = {}): WatchBook => ({
	facts: (s) => (rows[s] ?? []).map(({ key, added = 5, toldAt = 5, ended }) => ({ key, added, toldAt, ...(ended !== undefined ? { ended } : {}) })),
	list: (s) => ({ ok: true, watches: (rows[s] ?? []).map(({ key, item }) => ({ key, ...(item ? { ward: { pane: key, file: "f", item } } : {}) })) }),
});
function rest(u: Unit, wire: RestWire | undefined = STOPPED, { watches = book() as WatchBook | null, net = {} as Partial<Net>, others = [] as Unit[], session = u.key } = {}) {
	settleRests(netOf([u, ...others], net), { said: (key) => (key === u.key && wire ? { session, rest: wire } : undefined), watches: watches ?? undefined, now: NOW });
	return u.rest;
}

test("main, worker and subagent alike: stopped, with since when and how many todos", () => {
	const kid = unit("kid", { role: "subagent" }), top = unit("top", { subs: [kid] });
	settleRests(netOf([top, unit("m", { role: "member" })]), { said: (key) => ({ session: key, rest: STOPPED }), watches: book(), now: NOW });
	assert.deepEqual(kid.rest, { why: "stopped", end: NOW - 6 * MIN, n: 3 });
	assert.deepEqual(top.rest, { why: "wait", who: "kid-name", key: "kid" }, "a subagent that has not ended is waited for");
});

for (const [state, extra, open] of [["open", {}, true], ["listed", { listed: true }, true], ["parked", { parked: true }, true], ["answered", { answered: "yes" }, false], ["settled", { state: "resolved" }, false], ["returned", { returned: "raiser" }, false]] as const) test(`boss card: ${state}, including the head and a handover`, () => {
	const wait = { id: "W1", text: "Which port?", at: new Date(NOW).toISOString(), card: { from: { key: "a", name: "A", role: "main" } }, ...extra } as BossWait;
	const tower = { key: "tower", subs: [], service: { memory: { bossWaits: [wait] } } };
	for (const head of [false, true]) {
		const a = unit("a"), b = unit("b", { agent: "a", step: 1 }), c = unit("c"), net = netOf([a, b, c]);
		if (head) net.head = tower as never;
		else net.bases[0]!.tower = tower as never;
		settleRests(net, { said: (session) => ({ session, rest: STOPPED }), watches: book(), now: NOW });
		assert.deepEqual([a.rest?.why, b.rest?.why, c.rest?.why], [open ? "you" : "stopped", open ? "you" : "stopped", "stopped"]);
	}
});

for (const [hours, due, state, expected] of [[1, false, "open", "you"], [25, false, "open", "lapsed"], [100, false, "open", "lapsed"], [1, true, "open", "lapsed"], [25, false, "answered", "stopped"], [25, false, "resolved", "stopped"], [100, false, "expired", "stopped"]] as const) test(`memory: ${state} at ${hours}h, past due ${due}`, () => {
	const entry = { kind: "wait", for: "boss", state, id: "W1", text: "Port?", at: new Date(NOW - hours * 3600_000).toISOString(), ...(due ? { due: new Date(NOW - MIN).toISOString() } : {}), card: { happened: "Choose", do: "Port?", from: { id: "a", name: "A", role: "main" } } };
	const memory = memorySummary({ rev: 1, entries: [entry], proposals: [] } as never, NOW);
	assert.equal(memory.waits, Number(expected === "you"));
	if (expected === "lapsed") assert.deepEqual(memory.bossWaits, []);
	if (expected === "lapsed") assert.ok(!JSON.stringify(memory).includes('"a"'));
	assert.equal(rest(unit("a"), STOPPED, { net: { head: { service: { memory } } as never } })?.why, expected);
});

for (const hours of [1, 25]) test(`a subagent's own card at ${hours}h names its intercom session, not its run`, () => {
	const entry = { kind: "wait", for: "boss", state: "open", id: "W1", text: "Port?", at: new Date(NOW - hours * 3600_000).toISOString(), card: { happened: "Choose", do: "Port?", from: { id: "pi", name: "worker", role: "session" } } };
	const memory = memorySummary({ rev: 1, entries: [entry], proposals: [] } as never, NOW);
	const kid = unit("run", { role: "subagent" }), top = unit("main", { subs: [kid] });
	settleRests(netOf([top], { head: { service: { memory } } as never }), { said: (key) => ({ session: key === "run" ? "pi" : key, rest: STOPPED }), watches: book(), now: NOW });
	assert.deepEqual([top.rest?.why, kid.rest?.why], ["wait", hours === 1 ? "you" : "lapsed"]);
});

test("ADE-F001: a card says which agent of the net raised it, where it names none itself; a session the net does not have is never told", () => {
	const entry = (id: string, session: string) => ({ kind: "wait", for: "boss", state: "open", id, text: "Port?", at: new Date(NOW).toISOString(), card: { happened: "Choose", do: "Port?", from: { id: session, name: "worker", role: "session" } } });
	const memory = memorySummary({ rev: 1, entries: [entry("W1", "pi"), entry("W2", "stranger"), entry("W3", "main")], proposals: [] } as never, NOW);
	memory.bossWaits[2]!.card!.from!.key = "main"; // as buildNet puts it
	settleRests(netOf([unit("main", { subs: [unit("run", { role: "subagent" })] })], { head: { service: { memory } } as never }), { said: (key) => ({ session: key === "run" ? "pi" : key, rest: STOPPED }), watches: book(), now: NOW });
	assert.deepEqual(memory.bossWaits.map((w) => w.raiser), ["run", undefined, undefined]);
});

for (const head of [false, true]) test(`unreadable ${head ? "head" : "workspace"} memory cannot rule out a card`, () => {
	const kid = unit("kid", { role: "subagent" }), a = unit("a"), b = unit("b"), outside = unit("p", { role: "outside" }), asking = unit("q", { mark: "waiting" });
	const net = netOf([a, asking]), base = net.bases[0]!;
	base.outside.push(outside);
	net.bases.push({ ...netOf([b]).bases[0]!, id: "w2" });
	base.tower = { key: "local", subs: [kid] } as never;
	const bad = { service: { memory: { problem: "unreadable", bossWaits: [] } } };
	if (head) net.head = bad as never;
	else Object.assign(base.tower!, bad);
	settleRests(net, { said: (session) => ({ session, rest: STOPPED }), watches: book(), now: NOW });
	assert.deepEqual([a, outside, kid, b, asking].map(u => u.rest?.why), ["memory", "memory", "memory", head ? "memory" : "stopped", "you"]);
});

test("a terminal dialog or an open boss ask outranks work and all rests", () => {
	assert.deepEqual(rest(unit("a", { mark: "waiting" })), { why: "you", answer: "terminal" });
	assert.deepEqual(rest(unit("a", { mark: "working", pending: { tool: "ask_user_question", callId: "1", answer: {} } as never })), { why: "you", answer: "conversation" });
	assert.equal(rest(unit("a", { asks: 1 }))?.why, "you");
});

test("no record while it works or has ended, for an older session, or for another computer", () => {
	for (const mark of ["working", "error", "unknown"] as const) assert.equal(rest(unit("a", { mark })), undefined, mark);
	assert.equal(rest(unit("a", { ended: true })), undefined);
	assert.equal(rest(unit("a"), { ...STOPPED, turn: true }), undefined, "its own turn");
	const old = unit("a");
	settleRests(netOf([old]), { said: () => undefined, watches: book(), now: NOW });
	assert.equal("rest" in old, false, "an older session says nothing");
	const away = unit("a"), net = netOf([away]);
	net.bases[0]!.box = { label: "gx" } as never;
	settleRests(net, { said: () => ({ session: "a", rest: STOPPED }), watches: book(), now: NOW });
	assert.equal(away.rest, undefined);
	assert.equal(rest(unit("a", { compact: { running: true } })), undefined, "it compacts");
});

test("not known without the watches or the lines", () => {
	assert.equal(rest(unit("a"), STOPPED, { watches: null }), undefined);
	assert.equal(rest(unit("a"), STOPPED, { net: { lines: undefined } }), undefined);
});

test("watching: a monitor, or a boss_watch, which names a live agent, a ward's item, or its own key", () => {
	assert.deepEqual(rest(unit("a", { mark: "commanding", monitors: [{ id: "1", what: "CI", status: "running", lines: 0, at: 1 }] }), { ...STOPPED, loops: { n: 1, at: NOW + MIN } }), { why: "watch", at: NOW + MIN });
	assert.equal(rest(unit("a", { monitors: [{ id: "1", what: "CI", status: "done", lines: 0, at: 1 }] }))!.why, "stopped", "one that is over watches nothing");
	assert.deepEqual(rest(unit("a"), STOPPED, { watches: book({ a: [{ key: "b" }] }), others: [unit("b")] }), { why: "watch", who: "b-name", key: "b", since: 5 });
	assert.deepEqual(rest(unit("a"), STOPPED, { watches: book({ a: [{ key: "ward:wA:p1", item: "MP-1" }] }) }), { why: "watch", who: "MP-1", since: 5 });
	assert.deepEqual(rest(unit("a"), STOPPED, { watches: book({ a: [{ key: "ward:wA:p1" }] }) }), { why: "watch", since: 5 }, "a pane's code is no name");
	assert.deepEqual(rest(unit("a"), STOPPED, { watches: book({ a: [{ key: "train-a" }] }) }), { why: "watch", who: "train-a", since: 5 });
	assert.equal(rest(unit("a"), STOPPED, { watches: book({ a: [{ key: "b", ended: 9 }] }) })!.why, "stopped");
});

test("a loop that fired and whose turn is still to come is not stopped", () => {
	assert.equal(rest(unit("a", { background: { kind: "wake", label: "#1", at: 1 } }))!.why, "watch");
});

test("a place in a line, by the unit's key or its session's id; the heavy slot; its own turn", () => {
	const lines = (l: unknown) => ({ net: { lines: { lines: [l] } as unknown as Net["lines"] } });
	assert.deepEqual(rest(unit("a"), STOPPED, lines(line("a"))), { why: "line", who: "box", n: 2 });
	assert.deepEqual(rest(unit("a"), STOPPED, { ...lines(line("S9")), session: "S9" }), { why: "line", who: "box", n: 2 });
	assert.deepEqual(rest(unit("a"), STOPPED, lines(line("a", "held"))), { why: "using", who: "box" });
	assert.deepEqual(rest(unit("a", { background: { kind: "heavy", label: "vitest", at: 1, place: 2, waiting: 3 } })), { why: "line", who: "vitest", n: 2 });
});

test("a monitor does not hide a queued resource, heavy slot or launch", () => {
	const u = () => unit("kid", { role: "subagent", mark: "commanding", monitors: [{ id: "1", what: "build", status: "running", at: NOW, lines: 0 }] });
	const l = line("pi"); Object.assign(l.waiters[1]!.entry, { id: "next" });
	const read = (net: Partial<Net>) => rest(u(), STOPPED, { net, session: "pi" });
	assert.deepEqual(read({ lines: { lines: [l as never] } }), { why: "line", who: "box", n: 2, entry: "next" });
	assert.equal(read({ lines: { lines: [line("pi", "held") as never] } })?.why, "watch");
	assert.equal(read({ lines: { lines: [], heavy: { holders: [], inForce: 1, waiters: [{ session: "pi", id: "j", label: "build", since: NOW }] } } })?.why, "line");
	assert.equal(read({ board: [{ session: "pi", queued: ["test"] } as never] })?.why, "line");
});

test("queued launches follow the requester, even under a different session id", () => {
	for (const role of ["main", "member", "subagent"] as const) {
		const got = rest(unit("a", { role }), STOPPED, { session: "pi", net: { board: [{ session: "pi", queued: ["web-test"] } as never] } });
		assert.deepEqual(got, { why: "line", who: "web-test" });
	}
});

test("a place that only the queues know, such as a predecessor's kept for its successor, is a reason to rest, never a stop", () => {
	const at = (over: object) => rest(unit("a", { background: { kind: "line", label: "mac", at: 1, state: "waiting", ...over } as Unit["background"] }));
	assert.deepEqual(at({ place: 3 }), { why: "line", who: "mac", n: 3 });
	assert.deepEqual(at({ label: "launch", queue: "launch", place: 2 }), { why: "line", who: "launch", n: 2 });
	assert.deepEqual(at({ state: "running" }), { why: "using", who: "mac" });
	assert.deepEqual(rest(unit("a", { background: { kind: "line", label: "mac", at: 1, state: "waiting", place: 3 } }), STOPPED, { net: { lines: { lines: [line("a") as never] } } }), { why: "line", who: "box", n: 2 }, "what the line's reading says comes first");
});

test("an offer nobody took, a place kept for a process that is gone, and the turn of a dead one hold nobody: the agent stopped", () => {
	const at = (l: object) => rest(unit("a"), STOPPED, { net: { lines: { lines: [{ line: "box", width: 1, holders: [], waiters: [], ...l } as never] } } })?.why, e = (state: string) => ({ session: "a", state });
	assert.deepEqual([at({ holders: [{ entry: e("offered") }] }), at({ holders: [{ entry: e("offered"), lapsed: true }] }), at({ holders: [{ entry: e("held"), gone: true }] })], ["using", "stopped", "stopped"]);
	assert.deepEqual([at({ waiters: [{ entry: e("waiting") }] }), at({ waiters: [{ entry: e("waiting"), kept: true }] })], ["line", "stopped"]);
});

test("a heavy slot itself is visible even without a background event", () => {
	const job = { id: "j", session: "pi", label: "build", since: NOW };
	for (const held of [false, true]) {
		const lines = { lines: [], heavy: { inForce: 1, waiters: held ? [] : [job], holders: held ? [job] : [] } };
		assert.deepEqual(rest(unit("a", { role: "subagent" }), STOPPED, { session: "pi", net: { lines } }), held ? { why: "using", who: "build" } : { why: "line", who: "build", n: 1 });
	}
});

function fromSession(entries: unknown[], moving = false) {
	const dir = mkdtempSync(join(tmpdir(), "sb-rest-custody-")), handlers = new Map<string, ((d: unknown) => void)[]>();
	const bus = { on: (ch: string, h: (d: unknown) => void) => (handlers.set(ch, [...(handlers.get(ch) ?? []), h]), () => {}), emit: (ch: string, d: unknown) => handlers.get(ch)?.forEach((h) => h(d)) } as unknown as Bus;
	const deps = { loopsDir: dir, session: () => "pi", branch: () => [{ type: "message", timestamp: new Date(NOW - 7 * MIN).toISOString() }, ...entries], snapshot: () => ({ tasks: [{ id: 1, subject: "work", status: "pending" }] }), idle: () => true, kids: () => 0, gone: () => false, moving: () => moving, now: () => NOW };
	const track = trackRest(bus, deps), monitors = trackMonitors(bus, () => {}, { throttleMs: 0 });
	const look = () => { track.look(); return rest(unit("a", { monitors: monitors.list() }), wireOf(track.wire()))?.why; };
	return { dir, track, bus, look, close() { monitors.off(); track.off(); rmSync(dir, { recursive: true, force: true }); } };
}

for (const [name, goal, why] of [["timer", { status: "active", waiting: { reason: "reply", resumeAt: NOW + MIN } }, "wake"], ["event", { status: "active", waiting: { reason: "reply" } }, "watch"], ["bad timer", { status: "active", waiting: { reason: "reply", resumeAt: "?" } }, undefined], ["unknown", { status: "future" }, undefined]] as const) test(`newest goal-state: ${name}`, (t) => {
	const entries: unknown[] = [{ type: "custom", customType: "goal-state", data: { goal } }], s = fromSession(entries);
	t.after(s.close); s.track.start(); assert.equal(s.look(), why);
	entries.push({ type: "custom", customType: "goal-state", data: { goal: null } });
	s.track.settled(); assert.equal(s.look(), "stopped");
});

for (const transfer of [false, true]) test(`a silent restore after ${transfer ? "a transfer" : "a crash"} leaves the monitor count unknown until finished`, (t) => {
	const s = fromSession([]); t.after(s.close);
	if (transfer) { s.track.start(); assert.equal(s.look(), "stopped"); }
	const folder = join(s.dir, "monitor-v1"); mkdirSync(folder);
	const db = new DatabaseSync(join(folder, "custody.sqlite"));
	try {
		db.exec("CREATE TABLE owners (id TEXT PRIMARY KEY, work TEXT, installing TEXT)");
		db.prepare("INSERT INTO owners VALUES (?, ?, NULL)").run("pi", JSON.stringify({ jobs: [{ id: "7" }, { id: "8", handled: true }] }));
	} finally { db.close(); }
	if (transfer) s.bus.emit("todo-monitor:transfer", { v: 1, op: "claim", to: "pi", out: { ok: true } });
	else s.track.start();
	assert.equal(s.look(), undefined);
	s.bus.emit("monitor:output", { monitorId: "7", line: "step", outputLines: 1 }); assert.equal(s.look(), "watch");
	s.bus.emit("monitor:finished", { monitorId: "7", status: "completed" }); assert.equal(s.look(), "stopped");
});

test("retry custody after the lock lifts at the next settled turn, not every look", (t) => {
	const s = fromSession([]); t.after(s.close);
	mkdirSync(join(s.dir, "monitor-v1"));
	const db = new DatabaseSync(join(s.dir, "monitor-v1", "custody.sqlite"));
	try {
		db.exec("CREATE TABLE owners (id TEXT PRIMARY KEY, work TEXT, installing TEXT); BEGIN EXCLUSIVE");
		s.track.start(); assert.equal(s.look(), undefined);
		db.exec("ROLLBACK"); assert.equal(s.look(), undefined);
		s.track.began(); s.track.settled(); s.look(); assert.equal(s.track.wire().uncertain, undefined);
	} finally { db.close(); }
});

test("a reload or rotation in flight is not a stop", (t) => {
	const s = fromSession([], true); t.after(s.close); s.track.start(); assert.equal(s.look(), undefined);
});

for (const toolName of ["call_peer", "call_tower"]) test(`an expected ${toolName} reply until the sender answers`, (t) => {
	const entries: unknown[] = [{ type: "message", message: { role: "assistant", content: [{ type: "toolCall", name: toolName, id: "c", arguments: { ask: true, reply: true } }] } }, { type: "message", timestamp: new Date(NOW - 8 * MIN).toISOString(), message: { role: "toolResult", toolCallId: "c", toolName, details: { status: "sent", ...(toolName === "call_peer" ? { id: "other", ask: true } : { towerId: "other" }) } } }];
	const s = fromSession(entries); t.after(s.close); s.track.start(); assert.equal(s.look(), undefined);
	assert.equal(wireOf(s.track.wire())?.replyUntil, NOW - 8 * MIN + 864e5);
	entries.push({ type: "custom_message", customType: "intercom_message", details: { from: { id: "other" }, message: { id: "answer" } } });
	s.track.touched(); assert.equal(s.look(), "stopped");
	assert.equal(wireOf(s.track.wire())?.replyUntil, 0);
	assert.equal(wireOf({ replyUntil: -1 }), undefined);
});

test("of two calls in a turn, the last reply deadline counts even if the earlier result is a peer's", () => {
	const calls = [{ type: "message", message: { role: "assistant", content: [{ id: "t", name: "call_tower", arguments: { reply: true } }] } },
		{ type: "message", timestamp: new Date(NOW - MIN).toISOString(), message: { role: "toolResult", toolName: "call_peer", details: { status: "sent", id: "peer", ask: true } } },
		{ type: "message", timestamp: new Date(NOW).toISOString(), message: { role: "toolResult", toolName: "call_tower", toolCallId: "t", details: { status: "sent", towerId: "tower" } } }];
	assert.equal(replyDue(calls, NOW), NOW + 864e5);
});

test("server wakes follow even an intermediate predecessor", () => {
	const u = unit("c", { agent: "a", from: "b", step: 2 });
	const sources = { said: (session: string) => ({ session, rest: STOPPED }), watches: book(), now: NOW, waking: new Set(["b"]), agentOf: (id: string) => id === "b" ? "a" : id };
	settleRests(netOf([u]), sources); assert.equal(u.rest?.why, "watch");
});

test("an inherited peer ask cannot be ruled out for the successor's first day", () => {
	const result = (age: number) => rest(unit("b", { agent: "a", from: "a", step: 1 }), wireOf({ ...STOPPED, started: NOW - age }))?.why;
	assert.equal(result(6 * MIN), "inherited"); assert.equal(result(864e5), "stopped");
});

test("a queued request stops promising a wake after a day without news, without changing the ledger", (t) => {
	const stateDir = mkdtempSync(join(tmpdir(), "sb-rest-job-")), id = "a".repeat(32);
	t.after(() => rmSync(stateDir, { recursive: true, force: true }));
	let now = NOW;
	writeAsk(stateDir, { v: 1, id, session: "a", at: NOW - 864e5, states: [{ op: "queued", at: NOW }] } as never);
	let presence = 0;
	const open = () => createAsk({ stateDir, now: () => now, holder: () => ({ lastPresence: () => presence }) } as never);
	const asks = open(); assert.ok(asks.waking().has("a"));
	now += 864e5; presence = now; assert.ok(asks.waking().has("a"));
	now += 864e5; assert.ok(!asks.waking().has("a")); assert.ok(!open().waking().has("a"));
	assert.equal(readAsk(stateDir, id)?.states.at(-1)?.op, "queued");
});

test("a queued job older than a day counts silence from server start until the device is heard", (t) => {
	const stateDir = mkdtempSync(join(tmpdir(), "sb-rest-restart-")), id = "b".repeat(32);
	t.after(() => rmSync(stateDir, { recursive: true, force: true }));
	writeAsk(stateDir, { v: 1, id, session: "a", at: NOW - 3 * 864e5, states: [{ op: "queued", at: NOW - 2 * 864e5 }] } as never);
	let now = NOW, presence: number | undefined;
	const asks = createAsk({ stateDir, now: () => now, holder: () => ({ lastPresence: () => presence }) } as never);
	now += 864e5 - 1; assert.ok(asks.waking().has("a"));
	now++; assert.ok(!asks.waking().has("a"), "not a day after the first reading");
	presence = now; assert.ok(asks.waking().has("a"));
	now += 864e5; assert.ok(!asks.waking().has("a"));
});

test("shared needs an explicit reply; other tower modes follow their defaults", () => {
	const due = (args: object) => replyDue([{ type: "message", message: { role: "assistant", content: [{ id: "c", name: "call_tower", arguments: args }] } }, { type: "message", timestamp: new Date(NOW).toISOString(), message: { role: "toolResult", toolCallId: "c", toolName: "call_tower", details: { status: "sent", towerId: "t" } } }], NOW);
	for (const args of [{ why: "shared" }, { why: "route", route: "desk" }, { linkWait: {} }, { waitsOn: { cancel: true } }, { why: "blocked", reply: false }]) assert.equal(due(args), undefined);
	for (const args of [{ why: "shared", reply: true }, { why: "milestone" }, { why: "blocked" }, { waitsOn: {} }, { boss: {} }]) assert.equal(due(args), NOW + 864e5);
});

test("server promises a wake for remote work, not for another session's", () => {
	const a = unit("a"), b = unit("b"), sources = { said: (session: string) => ({ session, rest: STOPPED }), watches: book(), now: NOW, waking: new Set(["a"]) };
	settleRests(netOf([a, b]), sources);
	assert.deepEqual([a.rest?.why, b.rest?.why], ["watch", "stopped"]);
});

test("snoozed todos are no work to go on with; a snooze on a watch ends with the watch's next line", () => {
	const held = [{ at: 10, until: NOW + MIN, todo: 4 }];
	assert.deepEqual(rest(unit("a"), { ...STOPPED, held }), { why: "stopped", end: NOW - 6 * MIN, n: 2, off: [4] });
	assert.deepEqual(rest(unit("a"), { ...STOPPED, todo: { open: 1, free: 1 }, held }), { why: "wait", at: NOW + MIN, off: [4] });
	assert.deepEqual(rest(unit("a"), { ...STOPPED, held: [{ at: 10, until: NOW + MIN }] }), { why: "wait", at: NOW + MIN }, "the whole main");
	assert.equal(rest(unit("a"), { ...STOPPED, held: [{ at: 10, until: NOW + MIN, watch: "x" }] }, { watches: book({ a: [{ key: "x", added: 1, toldAt: 20, ended: 21 }] }) })!.why, "stopped");
});

test("whom it waits for: a live agent with a link, a ticket by its name, a code by nothing", () => {
	const wait = (on: string) => rest(unit("a"), { ...STOPPED, todo: { open: 1, free: 0, wait: { on } } }, { others: [unit("0a1b2c3d-x", { name: "api" })] });
	assert.deepEqual(wait("todo:0a1b2c3d#4"), { why: "wait", who: "api", key: "0a1b2c3d-x" });
	assert.deepEqual(wait("ticket:MP-12"), { why: "wait", who: "MP-12" });
	assert.deepEqual(wait("car:abcdef1"), { why: "wait" });
	assert.deepEqual(rest(unit("a"), { ...STOPPED, todo: { open: 0, free: 0 } }), { why: "none" });
});

test("the record stays short: 60 units with the longest usual reasons", (t) => {
	const units = Array.from({ length: 60 }, (_, i) => unit(`0199f0e2-aaaa-7bbb-8ccc-${String(i).padStart(12, "0")}`)), bare = JSON.stringify(netOf(units)).length;
	settleRests(netOf(units), { said: (key) => ({ session: key, rest: [STOPPED, { ...STOPPED, loops: { n: 1, at: NOW + MIN } }, { ...STOPPED, todo: { open: 1, free: 0, wait: { on: units[0]!.name } } }][Number(key.slice(-2)) % 3]! }), watches: book(), now: NOW });
	const per = (JSON.stringify(netOf(units)).length - bare) / 60;
	t.diagnostic(`${per.toFixed(1)} bytes a unit, ${Math.round(per * 60)} for 60`);
	assert.ok(units.every((u) => u.rest) && per < 120, String(per));
});
