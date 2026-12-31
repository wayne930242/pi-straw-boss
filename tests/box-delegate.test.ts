import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { joinCaps, readCaps } from "../src/capacity.ts";
import type { Pane, Session } from "../src/herdr.ts";
import { type BoxNotice, message, openBox } from "../src/server/boxnotice.ts";
import { mainFacts, startCap } from "../src/server/capops.ts";
import { TEXT_SHOWN } from "../src/server/linkwaits.ts";
import { createWorked } from "../src/server/worked.ts";
import { boxWorld, HOUR, MIN, NEVER, standingReader } from "./box-world.ts";
import { until } from "./fakes.ts";

// What the controller's standing main can read of a box's mains, and when a notice is still true (docs/specs/2026-11-24-capacity.md "A box main is heard on the controller's side", review of 0.188.3). Red on 880008a8.

type World = ReturnType<typeof boxWorld>;
type Sent = { text: string; what: string; at: number };
/** A box whose delegate device answers while `up`; `room` limits how many messages it takes. */
function box(o: { budget?: number; hears?: (session: string, openedFor?: string) => boolean | undefined } = {}) {
	const link = { up: true, room: Infinity, sent: [] as Sent[] };
	const b: World = boxWorld({ unattended: true, ...(o.budget ? { budget: o.budget } : {}), over: () => ({
		...(o.hears ? { delegateHears: o.hears } : {}),
		toDelegate: async (text: string, what: string) => {
			if (!link.up || link.sent.length >= link.room) return "mac is offline";
			return void link.sent.push({ text, what, at: b.w.clock.now() });
		},
	}) });
	return { ...b, link };
}
const long = "把訂單明細的單價改成先四捨五入再加總並補上測試與說明文件還要更新畫面上的提示文字與翻譯內容以及匯出的表格欄位名稱";
const names = (text: string) => [...text.matchAll(/pilot-(?:build|done)-\d+/g)].map((m) => m[0]);
const pending = (w: World["w"]) => (JSON.parse(readFileSync(join(w.dir, "_box.json"), "utf8")) as { pending: BoxNotice[] }).pending;

// ---- a message is no longer than what the receiver keeps

test("five mains at rest and eight finished ones, in Chinese: the standing main reads each of them whole, and once", async () => {
	const { w, make, pass, link } = box(), old = w.clock.now() - 22 * HOUR, read = standingReader();
	w.mains = [w.main("s-st", { name: "standing", duty: "standing" })];
	for (let i = 1; i <= 5; i++) (w.mains.push(w.main(`b${i}`, { name: `pilot-build-${i}`, worked: old, fileMtime: old })), w.cap(`b${i}`, [1, 2, 3, 4].map((n) => ({ id: n, subject: `${n} ${long}` }))));
	for (let i = 1; i <= 8; i++) (w.mains.push(w.main(`01a2a7b1-3ce1-4eee-8fff-00000000000${i}`, { name: `pilot-done-${i}`, worked: old, fileMtime: old })), w.cap(`01a2a7b1-3ce1-4eee-8fff-00000000000${i}`, []));
	await pass(make(), 35); // the finished ones at once, the others when they slept through their own wake
	const shown: string[] = [];
	for (const m of link.sent) shown.push(await read(m.text, m.what));
	assert.deepEqual(shown, link.sent.map((m) => m.text), "nothing of a message is cut at the receiver");
	assert.ok(link.sent.length > 1);
	assert.deepEqual(shown.flatMap(names).sort(), [...Array.from({ length: 5 }, (_, i) => `pilot-build-${i + 1}`), ...Array.from({ length: 8 }, (_, i) => `pilot-done-${i + 1}`)]);
	assert.deepEqual(pending(w), []);
});

test("the size is the receiver's own, counted as it counts: characters, not bytes or halves of one", async () => {
	assert.ok(TEXT_SHOWN <= 2048, "devices on 0.187 and 0.188 keep 2048 characters: a longer message needs a word of theirs that they keep more");
	const now = Date.now(), read = standingReader(), row = (i: number, text: string): BoxNotice => ({ kind: "stale", session: `s${i}`, name: `m${i}`, workspace: "w1", at: now, text });
	let rows = Array.from({ length: 40 }, (_, i) => row(i, `${"🚚".repeat(100 + (i % 7))} end ${i}`)), told = 0;
	while (rows.length) {
		const m = message(rows, now), shown = await read(m.text, m.what), size = Array.from(m.text).length;
		assert.equal(shown, m.text);
		if (m.sent.length < rows.length) assert.ok(size > TEXT_SHOWN - 120, `it is filled to ${size}`);
		told += m.sent.length;
		rows = rows.filter((r) => !m.sent.includes(r));
	}
	assert.equal(told, 40);
	const [huge, next] = [row(1, "x".repeat(9000)), row(2, "the next one")], first = message([huge, next], now), second = message([next], now);
	assert.equal(await read(first.text, first.what), first.text, "one notice longer than a message is shortened by its sender, and says so");
	assert.match(first.text, /x…\n/);
	assert.match(second.text, /the next one/);
});

test("a main counts as told only once its part went: what did not go stays, and goes later", async () => {
	const { w, make, pass, link } = box(), old = w.clock.now() - 22 * HOUR;
	w.mains = [];
	for (let i = 1; i <= 8; i++) (w.mains.push(w.main(`b${i}`, { name: `pilot-build-${i}`, worked: old, fileMtime: old })), w.cap(`b${i}`, [1, 2, 3].map((n) => ({ id: n, subject: `${n} ${long}` }))));
	link.room = 1;
	const watch = make();
	await pass(watch, 34); // three mains a look
	const first = names(link.sent[0]!.text);
	assert.ok(first.length > 1 && first.length < 8);
	assert.deepEqual(pending(w).map((p) => p.name).sort(), Array.from({ length: 8 }, (_, i) => `pilot-build-${i + 1}`).filter((n) => !first.includes(n)));
	link.room = Infinity;
	await pass(make(), 1); // the server started again in between
	assert.deepEqual(link.sent.flatMap((m) => names(m.text)).sort(), Array.from({ length: 8 }, (_, i) => `pilot-build-${i + 1}`));
});

// ---- a reminder's own turn

/** A main with one free todo whose session file gets every notice sent to it, and `answer` after each. */
async function reminded(answer: [name: string, args: Record<string, unknown>] | undefined, budget?: number) {
	const out: Sent[] = [], mt = new Map<string, number>();
	const world: World = boxWorld({ unattended: true, ...(budget ? { budget } : {}), over: () => ({
		toDelegate: async (text, what) => void out.push({ text, what, at: world.w.clock.now() }),
		mains: async () => mainFacts(sessions, panes, join(world.w.root, "board"), world.w.clock.now(), (f) => mt.get(f), undefined, undefined, undefined, worked, () => []),
	}) });
	const { w, make, pass } = world, dir = join(w.root, "sessions"), file = join(dir, "t_m1.jsonl"), worked = createWorked("sb-server-1", w.clock.now, undefined, () => true);
	mkdirSync(dir, { recursive: true });
	writeFileSync(file, "");
	const sessions = [{ id: "m1", name: "api", status: "idle", herdrLocation: { status: "current", paneId: "p1", workspace: { id: "w1", label: "A" }, tab: { id: "t1", label: "t" } } }] as unknown as Session[];
	const panes = [{ pane_id: "p1", tab_id: "t1", workspace_id: "w1", agent: "pi", agent_status: "idle", tokens: { sb_role: "main" }, agent_session: { value: file } }] as unknown as Pane[];
	const write = (...e: object[]) => { appendFileSync(file, e.map((x) => `${JSON.stringify({ timestamp: new Date(w.clock.now()).toISOString(), ...x })}\n`).join("")); mt.set(file, w.clock.now()); };
	const msg = (role: string, content: unknown, more = {}) => ({ type: "message", message: { role, content, ...more } }), end = (text: string) => msg("assistant", [{ type: "text", text }], { stopReason: "stop" });
	write(msg("user", "go on"), end("Yes"));
	w.cap("m1", [{ id: 1, subject: "Write the notes" }]);
	let seen = 0, n = 0;
	await pass(make(), 24 * 60, () => {
		const mine = w.told.filter((e) => e.main === "m1");
		for (; seen < mine.length; seen++) {
			write({ type: "custom_message", customType: "intercom_message", content: "x", details: { from: { id: "sb-server-1" }, bodyText: `[straw net from=sb id=sb-server-1 role=server kind=capacity_notice scope=session to=m1 reply=none] ${mine[seen]!.text}` } }, msg("user", "New intercom message above."));
			const id = `c${n++}`;
			if (answer) write(msg("assistant", [{ type: "toolCall", id, name: answer[0], arguments: answer[1] }]), msg("toolResult", [], { toolCallId: id }));
			write(end("Still waiting."));
		}
	});
	return { w, out };
}
for (const [how, answer] of [["words alone", undefined], ["todo list", ["todo", { action: "list" }]], ["git status", ["bash", { command: "git status" }]], ["an act that leaves the list as it was", ["todo", { action: "update", id: 1 }]]] as const)
	for (const budget of [undefined, 4]) test(`a reminder answered with ${how} begins nothing new${budget ? ", with a worker cap set" : ""}: a day brings one notice to the delegate, the tower and the standing mains`, async () => {
		const { w, out } = await reminded(answer as Parameters<typeof reminded>[0], budget);
		assert.equal(out.filter((o) => /capacity stale/.test(o.text)).length, 1);
		assert.equal(w.of("m1").filter((e) => !e.mainOnly).length, 1);
		assert.ok(w.of("m1").length >= 40, "the main itself is told each interval, as before");
	});
test("a notice the delegate never got, because the main moved first, comes again while the main rests on the same todos (AN-F001)", async () => {
	const { w, make, pass, link } = box(), watch = make();
	w.cap("s-a", [{ id: 7, subject: "Write the notes" }]);
	link.up = false;
	await pass(watch, 47);
	assert.deepEqual(pending(w).map((p) => p.kind), ["stale"]);
	w.mains[0]!.worked = w.clock.now();
	await pass(watch, 5);
	assert.deepEqual(pending(w), [], "it moved");
	link.up = true;
	await pass(watch, 60);
	assert.equal(link.sent.length, 1);
	w.mains[0]!.worked = w.clock.now();
	await pass(watch, 120);
	assert.equal(link.sent.length, 1, "heard once of these todos");
});

const T = Date.parse("2026-12-24T02:00:00Z"), stamp = (min: number) => new Date(T + min * MIN).toISOString();
const say = (min: number, text = "Yes.") => ({ type: "message", timestamp: stamp(min), message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } });
const call = (min: number, name: string, args: object = {}) => [{ type: "message", timestamp: stamp(min), message: { role: "assistant", content: [{ type: "toolCall", id: `c${min}`, name, arguments: args }] } }, { type: "message", timestamp: stamp(min), message: { role: "toolResult", toolCallId: `c${min}`, content: [] } }];
const user = (min: number, text = "go on") => ({ type: "message", timestamp: stamp(min), message: { role: "user", content: text } });
const notice = (min: number, body = 'capacity stale · main "api"') => ({ type: "custom_message", customType: "intercom_message", timestamp: stamp(min), content: "x", details: { from: { id: "sb-server-1" }, bodyText: `[straw net from=sb id=sb-server-1 role=server kind=capacity_notice scope=session to=m1 reply=none] ${body}` } });
const loop = (min: number) => ({ type: "custom_message", customType: "pi-loop-monitor", timestamp: stamp(min), content: "check", details: { loopId: "3" } });
function moved(...entries: unknown[]) {
	const file = join(boxWorld().w.root, "s.jsonl");
	writeFileSync(file, `${entries.flat().map((e) => JSON.stringify(e)).join("\n")}\n`);
	const at = createWorked("sb-server-1", undefined, undefined, () => true)(file, 0);
	return typeof at === "number" ? (at - T) / MIN : at;
}
test("whose turn a reminder came in decides: its own and a loop's count by what they did, a running turn of the boss goes on being one", () => {
	assert.equal(moved(user(0), say(1), notice(30), user(30, "New intercom message above."), call(31, "bash"), say(32)), 1);
	assert.equal(moved(user(0), say(1), notice(30), user(30, "New intercom message above."), call(31, "bash"), call(33, "edit"), say(34)), 34);
	assert.equal(moved(user(0), say(1), notice(30), say(31), user(40), call(41, "bash"), say(42)), 42, "real input after it");
	assert.equal(moved(user(0), say(1), loop(20), call(21, "bash")[0], notice(22), call(23, "bash"), say(24)), 1, "in a loop's turn that only reads");
	assert.equal(moved(user(0), call(1, "bash")[0], notice(2), call(30, "bash"), say(31)), 31, "in the boss's turn");
	assert.equal(moved(user(0), say(1), notice(30, 'capacity under · main "api"'), call(31, "bash"), say(32)), 1, "every capacity notice");
	assert.equal(moved(user(0), say(1), notice(30, "sb: your ticket closed"), call(31, "bash"), say(32)), 32, "news of the server is input");
});

test("a peer's message starts a real turn before its first answer, even if a reminder arrives in between", () => {
	const peer = { type: "custom_message", customType: "intercom_message", timestamp: stamp(3), details: { from: { id: "peer" }, bodyText: "please check the build" } };
	assert.equal(moved(peer, notice(4), call(5, "bash"), say(55)), 55);
	assert.equal(moved(loop(1), peer, loop(4), call(5, "bash"), say(55)), 55);
	assert.equal(moved(peer, say(5), notice(6), call(7, "bash"), say(8)), 5, "a notice after that turn still starts its own");
});

test("a note that wakes nobody is no move and begins no turn: the loop or reminder after it still counts by what it did", () => {
	const quiet = (min: number) => ({ type: "custom_message", customType: "intercom_message", timestamp: stamp(min), details: { from: { id: "peer" }, message: { noWake: true, content: { text: "for your next turn" } } } });
	const shell = (min: number) => ({ type: "message", timestamp: stamp(min), message: { role: "bashExecution", command: "ls", output: "" } });
	assert.equal(moved(user(0), say(1), quiet(5), loop(20), call(21, "bash"), say(22)), 1);
	assert.equal(moved(user(0), say(1), quiet(5), notice(30), call(31, "todo", { action: "list" }), say(32)), 1);
	assert.equal(moved(user(0), say(1), loop(20), quiet(21), call(22, "bash"), say(23)), 1, "nor does it make a loop's turn a real one");
	assert.equal(moved(user(0), say(1), shell(5), loop(20), call(21, "bash"), say(22)), 5, "a command typed at the prompt is a move, and begins no turn");
});

// ---- a notice is checked again before it goes

test("unused room survives a move: a kept under-30m goes once while there is still room", async () => {
	const { w, make, pass, link } = box({ budget: 4 }), watch = make();
	w.cap("s-a", [{ id: 1 }, { id: 2 }]);
	link.up = false;
	const move = () => { w.mains[0]!.worked = w.clock.now(); };
	await pass(watch, 45, move);
	assert.deepEqual(pending(w).map((p) => p.kind), ["under-30m"]);
	link.up = true;
	await pass(watch, 3, move);
	assert.deepEqual(link.sent.map((m) => m.what), ["1 main of this unattended device: 1 under-30m"]);
});

test("a kept under-30m ends when there is no room for the main's work", async () => {
	const { w, make, pass, link } = box({ budget: 4 }), watch = make();
	w.cap("s-a", [{ id: 1 }]);
	link.up = false;
	await pass(watch, 45);
	assert.ok(pending(w).some((p) => p.kind === "under-30m"));
	w.budget = 0.5;
	link.up = true;
	await pass(watch, 1);
	assert.ok(w.logs.some((l) => l.event === "box-notice-over" && l.kind === "under-30m" && l.why === "there is no room for it now"));
	assert.ok(!link.sent.some((m) => m.text.includes("under-30m")));
});

test("a worker alone suspends kept stale and finished notices until the main is stale or closable again", async () => {
	const { w, make, pass, link } = box(), watch = make();
	w.mains = [w.main("s-a"), w.main("s-b")];
	w.cap("s-a", [{ id: 1 }]); w.cap("s-b");
	link.up = false;
	await pass(watch, 121);
	assert.deepEqual(pending(w).map((p) => p.kind), ["stale", "finished"]);
	for (const m of w.mains) m.workers = ["builder"];
	link.up = true;
	await pass(watch, 1);
	assert.equal(link.sent.length, 0);
	for (const m of w.mains) m.workers = [];
	await pass(watch, 1);
	assert.deepEqual(link.sent.map((m) => m.what), ["2 mains of this unattended device: 1 stale, 1 finished"]);
});

test("a change to the words of a wait alone ends the kept notice even when every todo still waits", async () => {
	const { w, make, pass, link } = box(), watch = make();
	w.cap("s-a", [{ id: 1, until: NEVER, on: "a review" }]);
	link.up = false;
	await pass(watch, 1);
	w.clock.advance(24 * HOUR);
	await pass(watch, 1);
	assert.deepEqual(pending(w).map((p) => p.kind).sort(), ["idle", "waits"]);
	w.cap("s-a", [{ id: 1, until: NEVER, on: "a merge" }]);
	link.up = true;
	await pass(watch, 1);
	assert.deepEqual([link.sent, pending(w)], [[], []]);
	assert.ok(w.logs.some((l) => l.event === "box-notice-over" && l.why === "its todos changed"));
});

test("a different model miss no longer justifies the old notice, even before its replacement is raised", async () => {
	const { w, make, pass, link } = box();
	const miss = (runs: string) => w.cap("s-a", [], { model: { runs, wanted: "x/big", why: "unavailable", at: w.clock.now() } });
	miss("x/first");
	link.up = false;
	await pass(make(), 1);
	assert.deepEqual(pending(w).map((p) => p.kind), ["model"]);
	miss("x/second");
	const out: string[] = [], next = openBox({ dir: w.dir, now: w.clock.now, log: () => {}, toDelegate: async (text) => void out.push(text) });
	const caps = readCaps(w.dir, w.clock.now(), true), mains = next.moves(w.mains);
	const dev = joinCaps({ mains, caps, now: w.clock.now(), load1: 0, cores: 4, unattended: true });
	const flags = next.look(dev.mains, new Map(mains.map((m) => [m.session, m])), caps, new Set());
	assert.match(flags[0]!.text, /x\/second/);
	await next.flush();
	assert.deepEqual([out, pending(w)], [[], []]);
});

test("after nine hours offline only what is still true goes: a main that moved, finished its todo or closed is left out", async () => {
	const { w, make, pass, link } = box(), t0 = w.clock.now(), watch = make(), free = [{ id: 7, subject: "Write the notes" }], waits = [{ id: 1, subject: "Ship it", until: NEVER, on: "acme's answer" }];
	const old = t0 - 25 * HOUR;
	w.mains = ["still", "moved", "finished", "closed", "waits", "linked", "rests", "busy"].map((n) => w.main(`s-${n}`, { name: n }));
	for (const n of ["still", "moved", "finished", "closed"]) w.cap(`s-${n}`, free);
	for (const n of ["waits", "linked"]) w.cap(`s-${n}`, waits);
	for (const n of ["rests", "busy"]) w.cap(`s-${n}`, []);
	link.up = false;
	await pass(watch, 24 * 60 + 5);
	assert.deepEqual(pending(w).map((p) => `${p.kind} ${p.name}`).sort(), ["finished busy", "finished rests", "idle linked", "idle waits", "stale closed", "stale finished", "stale moved", "stale still", "waits linked", "waits waits"]);
	const at = (n: string) => w.mains.find((m) => m.session === `s-${n}`)!;
	at("moved").worked = w.clock.now(); // and rests again since
	w.cap("s-finished", []); at("finished").worked = w.clock.now();
	w.mains = w.mains.filter((m) => m.session !== "s-closed");
	w.cap("s-linked", waits, { waits: [{ id: 1, links: ["ticket:APP-12"], since: [0], rev: 0 }] } as never); at("linked").worked = w.clock.now();
	w.cap("s-linked", [...waits, { id: 2, subject: "One more", until: NEVER, on: "acme" }]);
	at("busy").worked = w.clock.now(); at("busy").workers = ["builder"];
	link.up = true;
	await pass(watch, 1);
	assert.equal(link.sent.length, 1);
	assert.equal(link.sent[0]!.what, "3 mains of this unattended device: 1 stale, 1 waits, 1 finished, 1 idle");
	assert.deepEqual(["still", "moved", "finished", "closed", "waits", "linked", "rests", "busy"].filter((n) => link.sent[0]!.text.includes(`"${n}"`)), ["still", "waits", "rests"]);
	await pass(watch, 46);
	assert.equal(link.sent.length, 2, "the one that moved rests again: a new notice");
	assert.match(link.sent[1]!.text, /main "moved"/);
	assert.ok(old);
});

test("a main the server does not see for a while is not reported, and is again when it is back; one that is gone for a day is dropped, with a line in the log", async () => {
	const { w, make, pass, link } = box(), watch = make();
	w.cap("s-a", [{ id: 7, subject: "Write the notes" }]);
	link.up = false;
	await pass(watch, 47);
	const all = w.mains;
	w.mains = [];
	link.up = true;
	await pass(watch, 5);
	assert.deepEqual(link.sent, [], "a restart of the broker lists nobody");
	w.mains = all;
	await pass(watch, 1);
	assert.equal(link.sent.length, 1);
	link.up = false;
	all[0]!.worked = w.clock.now(); w.cap("s-a", [{ id: 8, subject: "Send the notes" }]);
	await pass(watch, 47);
	w.mains = [];
	link.up = true;
	await pass(watch, 25 * 60);
	assert.equal(link.sent.length, 1);
	assert.deepEqual(pending(w), []);
	assert.equal(w.logs.filter((l) => l.event === "box-notice-over").length, 1);
});

// ---- whose main it is

test("startCap reads the opener from the pane and applies the delegate's rule before sending any names", async () => {
	const { w } = box(), out: string[] = [], sessions: Session[] = [], panes: Pane[] = [];
	for (const [id, opener] of [["ours", "link:delegate"], ["theirs", "link:link:other"]] as const) {
		sessions.push({ id, name: id, status: "idle", herdrLocation: { status: "current", paneId: id, workspace: { id: "w1", label: "one" }, tab: { id, label: id } } } as Session);
		panes.push({ pane_id: id, tab_id: id, workspace_id: "w1", agent: "pi", agent_status: "idle", tokens: { sb_role: "main", sb_opened_by: opener } });
		w.cap(id, [], { model: { wanted: "x/big", runs: `x/${id}`, why: "unavailable", at: w.clock.now() } });
	}
	const stop = startCap({
		stateDir: w.root, now: w.clock.now, log: (event, facts) => void w.logs.push({ event, ...facts }), run: async () => JSON.stringify({ result: { panes } }), sessions: async () => sessions,
		towers: () => undefined, unattended: () => true, monitorPanes: () => new Set(), watches: () => [], allies: () => [], tellSession: async () => "delivered",
		delegateHears: (_session, openedFor) => openedFor !== "other", toDelegate: async (text) => void out.push(text),
		over: { load: () => ({ load1: 0, cores: 4 }), wrapLists: async () => {}, pool: async () => {}, poolItems: () => undefined },
	});
	try { await until(() => w.logs.some((e) => e.event === "box-told"), "the delegate's first notice"); } finally { stop?.(); }
	assert.equal(out.length, 1);
	assert.match(out[0]!, /x\/ours/);
	assert.doesNotMatch(out[0]!, /theirs|2 mains/);
});

test("a main another device opened is left out of the delegate's notices, its name, its todos and the count; here it is told as before", async () => {
	const asked: [string, string | undefined][] = [], { w, make, pass, link } = box({ budget: 8, hears: (session, openedFor) => (asked.push([session, openedFor]), session !== "s-other" && openedFor !== "other") });
	w.mains = [w.main("s-own", { name: "own" }), w.main("s-other", { name: "theirs" }), w.main("s-token", { name: "token", openedFor: "other" } as never), w.main("s-rest", { name: "rested", openedFor: "other" } as never)];
	for (const s of ["s-own", "s-other", "s-token"]) w.cap(s, [{ id: 7, subject: `Work of ${s}` }]);
	w.cap("s-rest", []);
	await pass(make(), 3 * 60);
	assert.ok(link.sent.length);
	for (const m of link.sent) assert.doesNotMatch(`${m.text}${m.what}`, /theirs|token|rested|s-other|s-rest|[2-9] mains/);
	for (const s of ["s-other", "s-token"]) assert.ok(w.of(s).some((e) => !e.mainOnly), "its tower and the box's standing main hear, as before");
	assert.ok(asked.some(([, d]) => d === "other"));
	await pass(make(), 3);
	assert.deepEqual(w.logs.filter((l) => l.event === "box-notice-left-out").map((l) => l.session).sort(), ["s-other", "s-rest", "s-token"], "one line per main, across kinds, looks and a restart");
});

test("a main that turns out to be another device's, or a delegate that changes, is left out of what was kept", async () => {
	let hears: boolean | undefined;
	const { w, make, pass, link } = box({ hears: () => hears }), watch = make();
	w.cap("s-a", [{ id: 7, subject: "Write the notes" }]);
	link.up = false;
	await pass(watch, 47);
	assert.equal(pending(w).length, 1, "no delegate can be told now: kept");
	[hears, link.up] = [false, true];
	await pass(watch, 5);
	assert.deepEqual([link.sent, pending(w)], [[], []]);
});

// ---- a box that stands still although every todo waits (boss 2026-12-27)

test("a box main at rest whose todos all wait is named after 30 minutes and every 4 hours, whatever they wait for", async () => {
	const { w, make, pass, link } = box({ budget: 16 }), watch = make();
	w.cap("s-a", [{ id: 3, subject: "Send the change", until: NEVER, on: "car:0a1b2c3" }], { waits: [{ id: 3, links: ["car:0a1b2c3"], since: [0], rev: 0 }] } as never);
	await pass(watch, 29);
	assert.equal(link.sent.length, 0);
	await pass(watch, 3);
	assert.equal(link.sent.length, 1);
	assert.match(link.sent[0]!.what, /1 idle/);
	assert.match(link.sent[0]!.text, /capacity idle .* no work for 30 min.*#3 .*car:0a1b2c3/);
	await pass(watch, 230);
	assert.equal(link.sent.length, 1);
	await pass(watch, 12);
	assert.equal(link.sent.length, 2);
	w.mains[0]!.worked = w.clock.now();
	await pass(watch, 20);
	assert.equal(link.sent.length, 2, "work ends the episode");
});
test("no idle notice while the box is half busy, or the main has a child or a running turn", async () => {
	for (const busy of ["child", "turn", "points"] as const) {
		const { w, make, pass, link } = box({ budget: 4 }), watch = make();
		w.mains = [w.main("s-a"), w.main("s-b")];
		for (const s of ["s-a", "s-b"]) w.cap(s, [{ id: 1, until: NEVER, on: "car:0a1b2c3" }]);
		if (busy === "child") for (const m of w.mains) m.workers = ["builder"];
		if (busy === "turn") for (const m of w.mains) m.paneStatus = "working";
		if (busy === "points") w.mains[1]!.workers = ["b1", "b2"];
		await pass(watch, 90);
		assert.deepEqual(link.sent.filter((m) => /idle/.test(m.what)), [], busy);
	}
});
