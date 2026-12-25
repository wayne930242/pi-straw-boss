import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Pane, Session } from "../src/herdr.ts";
import { type BoxNotice, message } from "../src/server/boxnotice.ts";
import { mainFacts } from "../src/server/capops.ts";
import { TEXT_SHOWN } from "../src/server/linkwaits.ts";
import { createWorked } from "../src/server/worked.ts";
import { boxWorld, HOUR, MIN, NEVER, standingReader } from "./box-world.ts";

// What the controller's standing main can read of a box's mains, and when a notice is still true (docs/specs/2026-11-24-capacity.md "A box main is heard on the controller's side", review of 0.188.2). Red on 880008a8.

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
	await pass(make(), 5);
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
	await pass(watch, 2);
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
for (const [how, answer] of [["words alone", undefined], ["todo list", ["todo", { action: "list" }]], ["git status", ["bash", { command: "git status" }]]] as const)
	for (const budget of [undefined, 4]) test(`a reminder answered with ${how} starts no new episode${budget ? ", with a worker cap set" : ""}: a day brings one notice to the delegate, the tower and the standing mains`, async () => {
		const { w, out } = await reminded(answer as Parameters<typeof reminded>[0], budget);
		assert.equal(out.filter((o) => /capacity stale/.test(o.text)).length, 1);
		assert.equal(w.of("m1").filter((e) => !e.mainOnly).length, 1);
		assert.ok(w.of("m1").length >= 40, "the main itself is told each interval, as before");
	});
test("a reminder answered with an act starts a new episode", async () => {
	const { out } = await reminded(["todo", { action: "update", id: 1 }]);
	assert.ok(out.length > 10);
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

// ---- a notice is checked again before it goes

test("after nine hours offline only what is still true goes: a main that moved, finished its todo or closed is left out", async () => {
	const { w, make, pass, link } = box(), t0 = w.clock.now(), watch = make(), free = [{ id: 7, subject: "Write the notes" }], waits = [{ id: 1, subject: "Ship it", until: NEVER, on: "acme's answer" }];
	const old = t0 - 25 * HOUR;
	w.mains = ["still", "moved", "finished", "closed", "waits", "linked", "rests", "busy"].map((n) => w.main(`s-${n}`, { name: n }));
	for (const n of ["still", "moved", "finished", "closed"]) w.cap(`s-${n}`, free);
	for (const n of ["waits", "linked"]) w.cap(`s-${n}`, waits);
	for (const n of ["rests", "busy"]) w.cap(`s-${n}`, []);
	link.up = false;
	await pass(watch, 24 * 60 + 5);
	assert.deepEqual(pending(w).map((p) => `${p.kind} ${p.name}`).sort(), ["finished busy", "finished rests", "stale closed", "stale finished", "stale moved", "stale still", "waits linked", "waits waits"]);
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
	assert.equal(link.sent[0]!.what, "3 mains of this unattended device: 1 stale, 1 waits, 1 finished");
	assert.deepEqual(["still", "moved", "finished", "closed", "waits", "linked", "rests", "busy"].filter((n) => link.sent[0]!.text.includes(`"${n}"`)), ["still", "waits", "rests"]);
	await pass(watch, 31);
	assert.equal(link.sent.length, 2, "the one that moved rests again: a new notice");
	assert.match(link.sent[1]!.text, /main "moved"/);
	assert.ok(old);
});

test("a main the server does not see for a while is not reported, and is again when it is back; one that is gone for a day is dropped, with a line in the log", async () => {
	const { w, make, pass, link } = box(), watch = make();
	w.cap("s-a", [{ id: 7, subject: "Write the notes" }]);
	link.up = false;
	await pass(watch, 40);
	const all = w.mains;
	w.mains = [];
	link.up = true;
	await pass(watch, 5);
	assert.deepEqual(link.sent, [], "a restart of the broker lists nobody");
	w.mains = all;
	await pass(watch, 1);
	assert.equal(link.sent.length, 1);
	link.up = false;
	all[0]!.worked = w.clock.now();
	await pass(watch, 40);
	w.mains = [];
	link.up = true;
	await pass(watch, 25 * 60);
	assert.equal(link.sent.length, 1);
	assert.deepEqual(pending(w), []);
	assert.equal(w.logs.filter((l) => l.event === "box-notice-over").length, 1);
});

// ---- whose main it is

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
});

test("a main that turns out to be another device's, or a delegate that changes, is left out of what was kept", async () => {
	let hears: boolean | undefined;
	const { w, make, pass, link } = box({ hears: () => hears }), watch = make();
	w.cap("s-a", [{ id: 7, subject: "Write the notes" }]);
	link.up = false;
	await pass(watch, 40);
	assert.equal(pending(w).length, 1, "no delegate can be told now: kept");
	[hears, link.up] = [false, true];
	await pass(watch, 5);
	assert.deepEqual([link.sent, pending(w)], [[], []]);
});
