import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { backgroundOf, trackBackground } from "../src/background.ts";
import { joinCaps, type MainCap, type MainFacts, readCaps } from "../src/capacity.ts";
import type { Pane, Session } from "../src/herdr.ts";
import { mainFacts, tellCap } from "../src/server/capops.ts";
import { createWorked } from "../src/server/worked.ts";
import { boxWorld, HOUR, MIN, NEVER } from "./box-world.ts";

// What an idle main of an unattended device is told, and who else hears (boss 2026-12-25, docs/specs/2026-11-28-stale-snooze.md "On an unattended device" and docs/specs/2026-11-24-capacity.md "A box main is heard on the
// controller's side"). Each case was silent on 46c571ab; an attended device keeps the old rule.

type World = ReturnType<typeof boxWorld>;
/** A world whose delegate device answers while `up`; `sent` is what it got. */
function box(o: Parameters<typeof boxWorld>[0] = {}) {
	const link = { up: true as boolean | string, sent: [] as { text: string; what: string; workspaces: readonly string[]; at: number }[] };
	const b: World = boxWorld({ unattended: true, over: () => ({ toDelegate: async (text: string, what: string, workspaces: readonly string[]) => (link.up === true ? (link.sent.push({ text, what, workspaces, at: b.w.clock.now() }), undefined) : String(link.up)) }), ...o });
	return { ...b, link, a: b.w.mains[0]! };
}
const day = 24 * HOUR, todo = [{ id: 7, subject: "Write the notes" }];

// ---- what holds the reminder

for (const unattended of [true, false]) {
	test(`${unattended ? "unattended: an armed loop holds nothing" : "attended: an armed loop holds the reminder"}`, async () => {
		const { w, make, pass, a, rowOf } = box({ unattended }), watch = make();
		Object.assign(a, { background: true, entryUpdated: w.clock.now() }); // the server sees the loop of the session in ~/.pi/loops
		w.cap("s-a", todo);
		await pass(watch, 180);
		assert.equal(w.of("s-a").length > 0, unattended);
		assert.equal(rowOf("s-a").hold, unattended ? undefined : "background");
		if (unattended) assert.match(w.of("s-a")[0]!.text, /capacity stale · main "api" · 1 open todo unanswered: #7 "Write the notes"/);
	});
	test(`${unattended ? "unattended: a running monitor holds for 60 minutes from its start" : "attended: a running monitor holds for as long as it runs"}`, async () => {
		const { w, make, pass, a } = box({ unattended }), watch = make(), at = w.clock.now();
		Object.assign(a, { background: true, entryUpdated: at });
		w.cap("s-a", todo, { background: { kind: "monitor", label: "gate", at } });
		await pass(watch, 59);
		assert.deepEqual(w.of("s-a"), []);
		await pass(watch, 120);
		assert.deepEqual(w.of("s-a").map((e) => (e.at - at) / MIN).slice(0, 1), unattended ? [60] : []);
	});
}

test("unattended: the newest of several monitors holds, and a wake that fired and is not handled holds beside an old one", async () => {
	const { w, make, pass, rowOf } = box(), watch = make(), at = w.clock.now();
	w.cap("s-a", todo, { background: { kind: "monitor", label: "server", at, last: at + 50 * MIN } });
	await pass(watch, 109);
	assert.deepEqual([w.of("s-a").length, rowOf("s-a").hold], [0, "background"]);
	await pass(watch, 1);
	assert.equal(w.of("s-a").length, 1);
	const other = box(), t0 = other.w.clock.now();
	other.w.cap("s-a", todo, { background: { kind: "monitor", label: "server", at: t0, woken: true } });
	await other.pass(other.make(), 180);
	assert.deepEqual([other.w.of("s-a").length, other.rowOf("s-a").hold], [0, "background"]);
	const wake = box();
	wake.w.cap("s-a", todo, { background: { kind: "wake", label: "#1", at: wake.w.clock.now(), target: "loop" } });
	await wake.pass(wake.make(), 180);
	assert.equal(wake.w.of("s-a").length, 0);
});

test("a session says of its monitors when the newest began, and that a wake waits beside them", async () => {
	const on = new Map<string, (d: unknown) => void>(), said: unknown[] = [];
	let now = 1000;
	const track = trackBackground({ on: (k: string, f: (d: unknown) => void) => (on.set(k, f), () => {}), emit: () => {} } as never, (b) => void said.push(b), () => false, () => now);
	const next = () => new Promise((r) => setImmediate(() => setImmediate(r)));
	on.get("monitor:started")!({ monitorId: "1", description: "server" }); await next();
	now = 2000; on.get("monitor:started")!({ monitorId: "2", description: "tests" }); await next();
	assert.deepEqual(track.current(), { kind: "monitor", label: "server", at: 1000, last: 2000 });
	on.get("loop:fire")!({ loopId: "9" }); await next();
	assert.deepEqual(backgroundOf(JSON.parse(JSON.stringify(track.current()))), { kind: "monitor", label: "server", at: 1000, last: 2000, woken: true }, "and the capacity file keeps it");
	track.off();
	assert.equal(said.length, 3);
});

test("unattended: a watch that never sent its first change holds for 60 minutes; attended, for as long as it runs", async () => {
	for (const unattended of [true, false]) {
		const { w, make, pass, a } = box({ unattended }), at = w.clock.now();
		Object.assign(a, { entryUpdated: at, watches: [{ key: "x", added: at, toldAt: at }] });
		w.cap("s-a", todo);
		await pass(make(), 180);
		assert.deepEqual(w.of("s-a").map((e) => (e.at - at) / MIN).slice(0, 1), unattended ? [60] : []);
	}
});

test("unattended: a pane that has said working for 2 hours with no new entry is told to everybody but that main", async () => {
	const { w, make, pass, a, link } = box(), at = w.clock.now();
	a.paneStatus = "working";
	w.cap("s-a", todo);
	const watch = make();
	await pass(watch, 119);
	assert.deepEqual(w.told, []);
	await pass(watch, 1);
	const [e] = w.of("s-a");
	assert.equal((e!.at - at) / MIN, 120);
	assert.equal(e!.main, undefined, "a working pane is asked nothing");
	assert.match(e!.text, /its pane has said working for 2 h with no new entry: ask it nothing, look at it/);
	assert.equal(link.sent.length, 1);
});

// ---- what is a move

const T = Date.parse("2026-12-24T02:00:00Z"), stamp = (min: number) => new Date(T + min * MIN).toISOString();
const entry = {
	user: (min: number, text = "go on") => ({ type: "message", timestamp: stamp(min), message: { role: "user", content: text } }),
	fire: (min: number) => ({ type: "custom_message", customType: "pi-loop-monitor", timestamp: stamp(min), content: "check the pool", details: { loopId: "3", trigger: { type: "cron" } } }),
	call: (min: number, name: string, args: Record<string, unknown> = {}, id = `c${min}`) => ({ type: "message", timestamp: stamp(min), message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] } }),
	result: (min: number, id: string, isError = false) => ({ type: "message", timestamp: stamp(min), message: { role: "toolResult", toolCallId: id, isError, content: [] } }),
	say: (min: number, text = "Nothing new.") => ({ type: "message", timestamp: stamp(min), message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } }),
	state: (min: number) => ({ type: "custom", customType: "pi-loop-monitor-state", timestamp: stamp(min), data: {} }),
	mail: (min: number) => ({ type: "custom_message", customType: "intercom_message", timestamp: stamp(min), content: "x", details: { from: { id: "peer" }, bodyText: "please look" } }),
};
/** What the reader makes of a file with `entries`, on an unattended device or not: minutes after T. */
function moved(entries: unknown[], loops = true): number | null | undefined {
	const file = join(mkdtempSync(join(process.env.SB_TEST_ROOT!, "worked-")), "s.jsonl");
	writeFileSync(file, `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`);
	const at = createWorked("sb-server-1", undefined, undefined, () => loops)(file, 0);
	return typeof at === "number" ? (at - T) / MIN : at;
}
const check = (min: number) => [entry.fire(min), entry.call(min, "bash", { command: "git status" }, `b${min}`), entry.result(min, `b${min}`), entry.call(min, "MonitorList", {}, `m${min}`), entry.result(min, `m${min}`), entry.say(min), entry.state(min)];

test("a turn a loop began that only read is no move; attended it is, as before", () => {
	const file = [entry.user(0), entry.say(1), ...check(60), ...check(120)];
	assert.equal(moved(file), 1);
	assert.equal(moved(file, false), 120);
});
test("a turn a loop began is a move once it does something, and a refused call is nothing", () => {
	const acts: [string, Record<string, unknown>][] = [["todo", { action: "update" }], ["subagent", {}], ["edit", {}], ["write", {}], ["pool", { action: "claim" }], ["train_car", {}], ["call_tower", {}], ["intercom", { action: "send" }], ["boss_open_main", {}]];
	for (const [name, args] of acts) assert.equal(moved([entry.user(0), entry.say(1), entry.fire(60), entry.call(60, name, args), entry.result(61, "c60"), entry.say(62)]), 62, name);
	for (const [name, args] of [["todo", { action: "list" }], ["pool", { action: "list" }], ["intercom", { action: "list" }], ["read", {}], ["bash", {}], ["LoopUpdate", {}]] as const) assert.equal(moved([entry.user(0), entry.say(1), entry.fire(60), entry.call(60, name, args), entry.result(61, "c60"), entry.say(62)]), 1, name);
	assert.equal(moved([entry.user(0), entry.say(1), entry.fire(60), entry.call(60, "edit"), entry.result(61, "c60", true), entry.say(62)]), 1, "refused");
});
test("the next real input ends a loop's turn, and a wake that comes while a turn is under way began none", () => {
	assert.equal(moved([entry.user(0), entry.say(1), ...check(60), entry.user(70), entry.say(71)]), 71);
	assert.equal(moved([entry.user(0), entry.say(1), ...check(60), entry.mail(70), entry.call(71, "bash"), entry.result(72, "c71")]), 72);
	assert.equal(moved([entry.user(0), entry.call(1, "bash"), entry.fire(2), entry.result(30, "c1"), entry.say(31)]), 31, "the boss's turn ran on");
});
test("an append is read as part of the turn it belongs to, and a readable end with only loops' turns has no known move", () => {
	const dir = mkdtempSync(join(process.env.SB_TEST_ROOT!, "worked-")), file = join(dir, "s.jsonl"), put = (e: unknown[]) => writeFileSync(file, `${e.map((x) => JSON.stringify(x)).join("\n")}\n`);
	const read = createWorked("sb-server-1", undefined, undefined, () => true), base = [entry.user(0), entry.say(1), entry.fire(60)];
	put(base);
	assert.equal(read(file, 0), T + MIN);
	put([...base, entry.call(61, "bash"), entry.result(62, "c61"), entry.say(63)]);
	assert.equal(read(file, 0), T + MIN, "what a loop's turn wrote after the last look");
	put([entry.user(0), ...Array.from({ length: 900 }, (_, i) => ({ ...entry.say(2), pad: "x".repeat(400), i })), ...check(60)].map((e, i) => (i > 0 && i < 900 ? { ...e, type: "custom" } : e)));
	assert.equal(createWorked("sb-server-1", undefined, undefined, () => true)(file, 0), null);
});

test("an hourly loop that reads does not renew the reminder's clock; a main whose last move nobody can tell counts from the first look, also over a restart", async () => {
	const { w, make, pass, a } = box(), at = w.clock.now();
	delete a.worked;
	Object.assign(a, { movedUnknown: true, background: true });
	w.cap("s-a", todo);
	await pass(make(), 10, () => { a.fileMtime = w.clock.now(); });
	assert.deepEqual(w.told, []);
	await pass(make(), 12, () => { a.fileMtime = w.clock.now(); }); // the server started again
	assert.deepEqual(w.of("s-a").map((e) => (e.at - at) / MIN), [17]);
	const none = box();
	for (const k of ["worked", "fileMtime"] as const) delete none.a[k]; // its pane names no session file, and it has no board entry
	none.w.cap("s-a", todo);
	await none.pass(none.make(), 32);
	assert.equal(none.w.of("s-a").length, 1);
});

// ---- waits nobody asks about

test("a todo blocked behind one that waits in words is no work it can do, so the question about that wait still comes (AN-F003)", async () => {
	const { w, make, pass } = box();
	w.cap("s-a", [{ id: 1, subject: "Ship the export", until: NEVER, on: "the duty main on the Mac" }, { id: 2, subject: "Tell the team", blocked: true }]);
	await pass(make(), 50 * 60);
	assert.deepEqual([w.of("s-a", "stale").length, w.of("s-a", "waits").length], [0, 2], "asked once a day, and never woken as if it had work");
	assert.match(w.of("s-a", "waits")[0]!.text, /#1 "Ship the export" waits for "the duty main on the Mac" · is it still so\?/);
});

const waiting = [{ id: 1, subject: "Ship the export", until: NEVER, on: "the duty main on the Mac" }, { id: 2, subject: "Fix APP-12", until: NEVER, on: "acme's answer" }, { id: 3, subject: "Rebase", until: NEVER }, { id: 4, subject: "Tidy up", until: NEVER, on: "Friday" }, { id: 5, subject: "Close the list", until: NEVER, on: "the vote" }];
const linked = { waits: [{ id: 3, links: ["ticket:APP-12"], since: [0], rev: 0 }] } as unknown as Partial<MainCap>;

test("every todo waits, in words: after a day without a change of the list the main and the standing main are asked once a day, by name, up to three", async () => {
	const { w, make, pass, link } = box(), at = w.clock.now(), watch = make();
	w.cap("s-a", waiting, linked);
	await pass(watch, 24 * 60);
	assert.deepEqual(w.told, []);
	await pass(watch, 1);
	const [e] = w.of("s-a", "waits");
	assert.ok(e);
	assert.equal((e.at - at) / MIN, 24 * 60 + 1);
	assert.equal(e.text, 'capacity waits · main "api" · every open todo waits, and its list has not changed for 24 h · #1 "Ship the export" waits for "the duty main on the Mac", #2 "Fix APP-12" waits for "acme\'s answer", #4 "Tidy up" waits for "Friday", +1 more · is it still so? Finish it, date it (until), link it (waitsOn todo:, ticket:, car:), or ask the one it names');
	assert.deepEqual([e.main, e.mainText, e.standing], ["s-a", e.text, "s-st"], "the main and this device's standing main");
	const asked = link.sent.filter((m) => /waits/.test(m.what)); // `idle` goes on its own clock (box-delegate.test.ts)
	assert.equal(asked.length, 1);
	assert.ok(asked[0]!.text.includes(e.text));
	await pass(watch, 23 * 60);
	assert.equal(w.of("s-a", "waits").length, 1);
	await pass(make(), 62); // another server start in between repeats nothing
	assert.equal(w.of("s-a", "waits").length, 2, "once a day");
	w.cap("s-a", [...waiting, { id: 6, subject: "New", until: NEVER, on: "acme" }], linked);
	await pass(watch, 23 * 60);
	assert.equal(w.of("s-a", "waits").length, 2, "the list changed: a new day begins");
	assert.deepEqual(w.of("s-a"), [], "never stale: every todo waits");
});

test("nothing is asked while one todo is free, or when each waits on a link, a date or a snooze; one its main keeps behind something waits too, and is not named", async () => {
	const quiet = async (todos: Parameters<World["w"]["cap"]>[1], over: Partial<MainCap> = {}) => {
		const { w, make, pass } = box();
		w.cap("s-a", todos, over);
		for (let i = 0; i < 26; i++) (w.clock.advance(HOUR - MIN), await pass(make(), 1));
		return w.of("s-a", "waits");
	};
	assert.equal((await quiet([...waiting, { id: 9 }], linked)).length, 0, "it has free work: the stale reminder is for that");
	assert.equal((await quiet([waiting[2]!], linked)).length, 0, "a link sb follows");
	assert.equal((await quiet([{ id: 1, until: Date.parse("2027-01-10T00:00:00Z") }])).length, 0, "a date");
	const [kept] = await quiet([{ id: 6, subject: "Merge it" }, waiting[1]!], { claims: [{ id: 6, since: 0, state: "queued", claimed: true, after: "the new disk" }] });
	assert.match(kept!.text, /24 h · #2 "Fix APP-12" waits for "acme's answer" · is it/);
	assert.equal((await quiet([{ id: 6, subject: "Merge it" }], { claims: [{ id: 6, since: 0, state: "queued", claimed: true, after: "the new disk" }] })).length, 0, "sb asks about it itself");
	const [old] = await quiet([{ id: 1, subject: "Old session", until: NEVER }], { runs: undefined } as never);
	assert.match(old!.text, /#1 "Old session" waits for something in words/, "a session of an older sb names no words");
});

test("an attended device asks nothing of the kind, and its tower hears of the waits only when nobody took them", async () => {
	const { w, make, pass, link } = box({ unattended: false });
	w.cap("s-a", waiting, linked);
	await pass(make(), 26 * 60);
	assert.deepEqual([w.told, link.sent], [[], []]);
	const said: string[] = [];
	const o = { run: (async () => "[]") as never, towers: () => ({ status: () => [{ workspace: "w1" }], head: { status: () => undefined }, runs: { notice: (ws: string) => (said.push(`tower ${ws}`), true) } }) as never, tellSession: async (s: string) => (said.push(s), "delivered") as never };
	const e = { kind: "waits" as const, key: "s-a", text: "capacity waits", workspace: "w1", standing: "s-st", main: "s-a", mainText: "capacity waits" };
	assert.equal(await tellCap(e, o, 0), true);
	assert.deepEqual(said, ["s-st", "s-a"]);
});

// ---- points

/** A main in p1 with one child, whose pane Herdr opened again as a plain pi on its session file. */
function restored() {
	const root = mkdtempSync(join(process.env.SB_TEST_ROOT!, "kids-")), sessions = join(root, "sessions"), artifacts = join(sessions, "artifacts", "m1"), file = join(sessions, "t_kid-1.jsonl");
	for (const f of ["subagent-activity", "subagent-scripts"]) mkdirSync(join(artifacts, f), { recursive: true });
	writeFileSync(join(artifacts, "subagent-activity", "kid-1.json"), JSON.stringify({ phase: "active" }));
	writeFileSync(join(artifacts, "subagent-scripts", "old-build-kid-1.sh"), `PI_SUBAGENT_NAME='old-build' PI_SUBAGENT_ID='kid-1' PI_SUBAGENT_SESSION='${file}' pi`);
	const main = { id: "m1", name: "m1", status: "idle", herdrLocation: { status: "current", paneId: "p1", workspace: { id: "w1", label: "Alpha" }, tab: { id: "t1", label: "t" } } } as unknown as Session;
	const parent: Pane = { pane_id: "p1", tab_id: "t1", workspace_id: "w1", agent: "pi", agent_status: "idle", tokens: { sb_role: "main" }, agent_session: { value: join(sessions, "t_m1.jsonl") } as never };
	const kid = (over: Partial<Pane> = {}): Pane => ({ pane_id: "k1", tab_id: "t2", workspace_id: "w1", agent: "pi", agent_status: "idle", agent_session: { value: file } as never, ...over });
	const now = Date.now(), facts = (k: Pane, age: number | undefined, runs?: string[] | null) => mainFacts([main], [parent, k], join(root, "board"), now, (f) => (f === file && age !== undefined ? now - age : undefined), undefined, undefined, undefined, undefined, runs === null ? undefined : () => runs)[0]!;
	return { kid, facts, points: (f: MainFacts) => joinCaps({ mains: [f], caps: [], unattended: true, now, load1: 0, cores: 4 }).points };
}

test("a worker that ended with a Herdr restart counts for a day after its last sign, then no more; one that lives counts", () => {
	const { kid, facts, points } = restored(), old = 25 * HOUR;
	assert.deepEqual(facts(kid(), old, null).workers, ["old-build"], "the join matches its pane to the old launch: attended, it counts for as long as the pane stands");
	assert.equal(points(facts(kid(), old, [])), 0);
	assert.deepEqual(facts(kid(), old, []).dead, [{ id: "kid-1", name: "old-build" }]);
	assert.equal(points(facts(kid(), old)), 0, "a main whose file says nothing of its runs");
	assert.equal(points(facts(kid(), 23 * HOUR, [])), 1, "its life cannot be told for a day");
	assert.equal(points(facts(kid(), undefined, [])), 1, "a file that cannot be read changes no points");
	assert.equal(points(facts(kid(), old, ["kid-1"])), 1, "its run is still open");
	assert.equal(points(facts(kid({ tokens: { piha_delegated_v1: "live" } }), old, [])), 1, "its host marks it live");
	assert.equal(points(facts(kid({ agent_status: "working" }), old, [])), 1, "its pi works");
});

test("the log says once that a worker no longer counts", async () => {
	const { w, make, pass, a } = box();
	a.dead = [{ id: "kid-1", name: "old-build" }];
	await pass(make(), 5);
	await pass(make(), 5);
	assert.deepEqual(w.logs.filter((l) => l.event === "worker-not-counted").map((l) => [l.main, l.worker, l.run]), [["api", "old-build", "kid-1"]]);
});

// ---- who else hears

test("what one look finds goes to the delegate's standing main as one message, once per main and list of todos; the main is told as before", async () => {
	const { w, make, pass, link } = box(), watch = make(), at = w.clock.now();
	w.mains.push(w.main("s-b", { name: "web", workspace: "w2" }));
	w.cap("s-a", todo); w.cap("s-b", [{ id: 1, subject: "Fix the filter" }]);
	await pass(watch, 45);
	assert.deepEqual([w.of("s-a").length, link.sent.length], [1, 0], "its own wake first, and nobody else's");
	await pass(watch, 1);
	assert.equal(link.sent.length, 1);
	const [m] = link.sent;
	assert.deepEqual([(m!.at - at) / MIN, m!.what, m!.workspaces], [46, "2 mains of this unattended device: 2 stale", ["w1", "w2"]]);
	assert.match(m!.text, /- capacity stale · main "api" · 1 open todo unanswered: #7 "Write the notes"/);
	assert.match(m!.text, /- capacity stale · main "web" · 1 open todo unanswered: #1 "Fix the filter"/);
	await pass(watch, 60);
	assert.equal(link.sent.length, 1, "the repeats are the main's own");
	assert.equal(w.of("s-a").length, 4, "one each interval, as today");
	w.mains[0]!.worked = w.clock.now();
	await pass(watch, 60);
	assert.equal(link.sent.length, 1, "it moved, and rests on the same todo");
	w.mains[0]!.worked = w.clock.now(); w.cap("s-a", [{ id: 8, subject: "Send the notes" }]);
	await pass(watch, 47);
	assert.equal(link.sent.length, 2, "another todo: news");
});

test("an attended device tells no delegate", async () => {
	const { w, make, pass, link, a } = box({ unattended: false });
	a.entryUpdated = w.clock.now();
	w.cap("s-a", todo);
	await pass(make(), 180);
	assert.ok(w.of("s-a").length > 0);
	assert.deepEqual(link.sent, []);
});

test("no delegate or an offline one: kept over a restart and sent when it answers, each with when it was found; a newer one of the same main takes its place, and after 7 days it goes with a line in the log", async () => {
	const { w, make, pass, link, a } = box();
	link.up = "mac is offline";
	w.cap("s-a", todo);
	const watch = make();
	await pass(watch, 60);
	assert.deepEqual(link.sent, []);
	assert.deepEqual(w.logs.filter((l) => l.event === "box-untold").map((l) => [l.notices, l.why]), [[1, "mac is offline"]], "said once, not each minute");
	const kept = () => (JSON.parse(readFileSync(join(w.dir, "_box.json"), "utf8")) as { pending: { kind: string; text: string }[] }).pending;
	assert.equal(kept().length, 1);
	a.worked = w.clock.now();
	w.cap("s-a", [{ id: 8, subject: "The next one" }]);
	await pass(watch, 46);
	assert.deepEqual(kept().map((p) => p.text.includes("#8")), [true]);
	link.up = true;
	await pass(make(), 60);
	assert.equal(link.sent.length, 1);
	link.up = false;
	a.worked = w.clock.now();
	w.cap("s-a", []);
	const off = make();
	w.cap("s-a", [{ id: 9, subject: "Never read" }]);
	await pass(off, 46);
	assert.equal(kept().length, 1);
	a.workers = ["builder"]; // it works again: nothing new is found
	w.clock.advance(7 * day);
	await pass(off, 1);
	assert.deepEqual(kept(), []);
	assert.equal(w.logs.filter((l) => l.event === "box-notice-dropped").length, 1);
});

test("the message says how long ago each was found, and a main under for 30 minutes after its notice is in it", async () => {
	const { w, make, pass, link } = box({ budget: 4 });
	w.cap("s-a", todo);
	link.up = "offline";
	const watch = make();
	await pass(watch, 58);
	link.up = true;
	await pass(watch, 1);
	assert.match(link.sent[0]!.text, /#7 "Write the notes".*\(found 1[0-9] min ago\)/);
	await pass(watch, 5);
	const under = link.sent.filter((m) => /capacity under-30m · main "api"/.test(m.text));
	assert.equal(under.length, 1);
	assert.equal(w.of("s-a", "under-30m").length, 1, "its tower and the standing main as today");
});

test("a main at rest for 2 hours with no open todo, child or car is named once as finished", async () => {
	const { w, make, pass, link, a } = box(), watch = make(), at = w.clock.now();
	Object.assign(a, { background: true }); // an armed loop alone is no work
	w.mains.push(w.main("s-chat", { name: "chat" }), w.main("s-int", { name: "integ", duty: "integrator" }), w.main("s-kid", { name: "dispatcher", workers: ["w1"] }));
	w.cap("s-a", []); w.cap("s-chat", [], { chat: true }); w.cap("s-int", []); w.cap("s-kid", []); w.cap("s-st", []);
	await pass(watch, 119);
	assert.equal(link.sent.length, 0);
	await pass(watch, 1);
	assert.deepEqual([link.sent.length, link.sent[0]!.what, (link.sent[0]!.at - at) / MIN], [1, "1 main of this unattended device: 1 finished", 120]);
	assert.match(link.sent[0]!.text, /- finished, can be closed: at rest for 2 h with no open todo, child or car: "api" \(session s-a\)/);
	assert.deepEqual(w.told, [], "it closes nothing and asks nobody here");
	await pass(watch, 300);
	await pass(make(), 60);
	assert.equal(link.sent.length, 1, "once per rest");
	a.worked = w.clock.now();
	await pass(watch, 121);
	assert.equal(link.sent.length, 2);
});

test("a main whose car is under way, that the boss left open, or whose cars nobody can tell is not finished", async () => {
	for (const over of [{ cars: () => new Set(["s-a"]) }, { cars: () => undefined }, { leftOpen: () => true }]) {
		const sent: string[] = [], b = boxWorld({ unattended: true, over: () => ({ toDelegate: async (t: string) => void sent.push(t), ...over }) });
		b.w.cap("s-a", []);
		await b.pass(b.make(), 180);
		assert.deepEqual(sent, []);
	}
});

test("a file that cannot be read gives no notice, and the readers that ask for no waits see none of the new fields", async () => {
	const { w, make, pass, link } = box();
	w.cap("s-a", todo);
	writeFileSync(join(w.dir, "s-a.json"), "{ broken");
	await pass(make(), 180);
	assert.deepEqual([w.told, link.sent], [[], []]);
	w.cap("s-a", waiting, { ...linked, runs: ["kid-1"], model: { wanted: "x/big", runs: "x/small", why: "", at: 1 } });
	const [full] = readCaps(w.dir, w.clock.now(), true), [plain] = readCaps(w.dir, w.clock.now());
	assert.deepEqual([full!.todos![0]!.on, full!.runs, full!.model?.runs], ["the duty main on the Mac", ["kid-1"], "x/small"]);
	assert.deepEqual([plain!.todos![0], plain!.runs, plain!.model], [{ id: 1, subject: "Ship the export", until: NEVER }, undefined, undefined]);
});
