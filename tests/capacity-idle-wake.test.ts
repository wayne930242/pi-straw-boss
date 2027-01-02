import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { capOfTodos, capTasksOf, openOf, writeCap, type MainCap, type MainFacts, type Pressure } from "../src/capacity.ts";
import { tellCap } from "../src/server/capops.ts";
import { createCapWatch, loadOf, type CapEvent } from "../src/server/capwatch.ts";
import { createLoadSampler } from "../src/server/loadsampler.ts";
import { createQueue, queueDir } from "../src/capqueue.ts";
import { fakeClock } from "./fake-clock.ts";

const MIN = 60_000;
const tasks = [{ id: 1, status: "in_progress", subject: "wait for CI", metadata: { waitsOn: "CI" } }, { id: 2, status: "pending", subject: "review" }];
function world(t: TestContext, measured = false) {
	const dir = mkdtempSync(join(tmpdir(), "sb-level-drop-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const clock = fakeClock(Date.parse("2026-12-05T08:54:00Z")), mains: MainFacts[] = [], messages: [string, string][] = [], offline = new Set<string>();
	let pressure: Pressure | undefined, routes = 0, load1 = 12;
	// The computer never sleeps here: its CPU ticks run with the clock, so a restart is no sleep (review RV3-F001).
	const logs: string[] = [], newSampler = () => measured ? createLoadSampler({ dir: join(dir, "load"), now: clock.now, mono: clock.now, log: e => { logs.push(e); }, platform: "linux",
		os: { loadavg: () => [load1], cores: () => 14, cpus: () => [{ times: { user: clock.now(), nice: 0, sys: 0, idle: 0, irq: 0 } }] }, readText: async f => f.endsWith("meminfo") ? "MemTotal: 1000 kB\nMemAvailable: 500 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB" : "", self: { lag: () => undefined } }) : undefined;
	let sampler = newSampler();
	t.after(() => sampler?.stop());
	function cap(session: string, list: unknown[], snoozes: MainCap["snoozes"] = []) {
		const snapshot = { tasks: list }, parsed = capTasksOf(snapshot);
		writeCap(dir, { v: 1, session, updated: clock.now(), ...capOfTodos(parsed, snapshot), ...openOf(parsed, snapshot), snoozes });
	}
	function main(session: string, over: Partial<MainFacts> = {}, list: unknown[] = tasks) {
		mains.push({ session, name: session, workspace: "skald", role: "main", state: "idle", paneStatus: "idle", entryUpdated: clock.now(), workers: [], ...over });
		cap(session, list);
	}
	const make = () => createCapWatch({
		dir, now: clock.now, budget: () => undefined, load: () => sampler ? loadOf(sampler.latest(), clock.now(), () => ({ load1, cores: 14 })) : ({ load1, cores: 14, ...(pressure && { pressure }) }), unattended: () => false,
		mains: async () => mains, allies: () => [], log: () => {},
		tell: (e: CapEvent, onMain?: () => void) => tellCap(e, { run: async () => { routes++; return "{}"; }, towers: () => ({ status: () => [], head: { status: () => undefined }, runs: { notice: () => false } }) as never,
			tellSession: async (s, text) => offline.has(s) ? "failed" : (messages.push([s, text]), "delivered") }, clock.now(), onMain),
	}, sampler ? sampler.latest()?.sample.level ?? null : undefined);
	let watch = make();
	return { dir, clock, main, mains, cap, messages, offline, logs, routes: () => routes, restart: () => { pressure = undefined; sampler?.stop(); sampler = newSampler(); watch = make(); },
		look: () => watch.tick(), sample: async (cpu: number) => { load1 = cpu; clock.advance(MIN); await sampler!.sample(); return watch.tick(); }, tick: async (level?: Pressure) => { pressure = level; clock.advance(MIN); return watch.tick(); } };
}

test("a confirmed red drop wakes the idle owners of ready work, not their towers or the main's unrelated wait", async t => {
	const w = world(t);
	w.main("ML4", { background: true }); // its CI loop does not own the ready review
	w.main("DG", { watches: [{ key: "db", added: 100, toldAt: 100 }] });
	w.main("ToC"); w.main("running", { workers: ["build"] }); w.main("busy", { paneStatus: "working" }); w.main("starting", { state: "working" });
	w.main("dialog", { paneStatus: "blocked", state: "waiting" }); w.main("train", { role: "train" });
	w.main("blocked", {}, [tasks[0], { ...tasks[1], blockedBy: [1] }]); w.main("deferred", {}, [{ ...tasks[1], metadata: { until: "2027-01-01" } }]);
	await w.tick("green"); await w.tick("amber"); await w.tick("red"); await w.tick();
	assert.equal(w.messages.length, 0, "startup, steady load and a missing sample are not recoveries");
	await w.tick("amber");
	assert.deepEqual(w.messages.map(([s]) => s).sort(), ["DG", "ML4", "ToC"]);
	assert.match(w.messages[0]![1], /red.*amber.*dispatch your ready work/i);
	assert.equal(w.routes(), 0, "a main-only wake must not run Herdr to look for a tower");
	w.cap("ToC", [tasks[1]]); // answered and changed its list
	w.restart(); await w.tick("amber"); await w.tick("green");
	assert.equal(w.messages.length, 3, "no repeat after an answer, a restart or amber -> green");
	w.cap("ToC", [tasks[1], { id: 3, status: "pending", subject: "new" }]);
	await w.tick("red"); await w.tick("green");
	assert.deepEqual(w.messages.slice(3).map(([s]) => s), ["ToC"], "a second drop wakes the main whose ready work changed; the others were told of just this work");
	w.restart(); await w.tick("red"); await w.tick("green"); assert.equal(w.messages.length, 4, "nor after a restart");
});

test("the end of a red is told again of the same ready work after a day", async t => {
	const w = world(t); w.main("one"); const ends = () => w.messages.filter(([, text]) => text.startsWith("capacity recovered")).length;
	await w.tick("red"); await w.tick("green"); await w.tick("red"); await w.tick("green"); assert.equal(ends(), 1);
	await w.tick("red"); w.clock.advance(24 * 60 * MIN); w.mains[0]!.entryUpdated = w.clock.now(); w.cap("one", tasks); await w.tick("red"); await w.tick("green"); assert.equal(ends(), 2);
});

test("restarting while red keeps the gate closed before and after sampling; a real drop wakes once", async t => {
	const w = world(t, true);
	w.main("one");
	for (const level of ["green", "amber", "amber", "red"]) assert.equal((await w.sample(40))?.pressure, level);
	const q = createQueue(queueDir(w.dir), w.clock.now), { ticket } = q.add({ session: "one", name: "build", tier: "normal", points: 1 });
	w.clock.advance(6 * MIN); w.restart();
	assert.equal((await w.look())?.pressure, "red", "the restored level covers the look before the first new sample");
	assert.equal((await w.sample(40))?.pressure, "red", "the first new sample continues the red spell");
	assert.equal(q.find("one", "build")?.granted, undefined, "not even a transient green grant");
	assert.equal(w.messages.length, 0);
	q.remove(ticket.id);
	for (let i = 0; i < 5; i++) assert.equal((await w.sample(1))?.pressure, "red");
	w.restart(); // five cool samples already: keep clearFrom, not just the level
	for (let i = 0; i < 5; i++) assert.equal((await w.sample(1))?.pressure, "red");
	assert.equal((await w.sample(1))?.pressure, "amber");
	await w.sample(1);
	assert.deepEqual(w.messages.map(([s, text]) => [s, text.split(" ")[1]]), [["one", "stale"], ["one", "recovered"]], "it rested with ready work since the start: woken at red as at any level, and once by its end");
});

test("a restart during rising load retains the hot sample count and when the red readings began", async t => {
	const w = world(t, true);
	assert.equal((await w.sample(40))?.pressure, "green");
	w.restart(); assert.equal((await w.sample(40))?.pressure, "amber");
	w.restart(); assert.equal((await w.sample(40))?.pressure, "amber");
	assert.equal((await w.sample(40))?.pressure, "red");
});

for (const reset of ["expired", "corrupt", "missing"] as const) test(`sampler checkpoint ${reset}: start fresh without a red recovery`, async t => {
	const w = world(t, true); w.main("one");
	for (let i = 0; i < 4; i++) await w.sample(40);
	if (reset === "expired") w.clock.advance(10 * MIN); // only strictly younger checkpoints count
	else if (reset === "missing") rmSync(join(w.dir, "load", "pressure.json"));
	else writeFileSync(join(w.dir, "load", "pressure.json"), JSON.stringify({ v: 1, at: w.clock.now(), state: { level: "red", hot: 2, since: "wrong" } }));
	w.logs.length = 0; w.restart();
	assert.equal((await w.sample(40))?.pressure, "green");
	assert.equal((await w.sample(40))?.pressure, "amber");
	assert.deepEqual(w.messages.filter(([, text]) => text.startsWith("capacity recovered")), []);
	assert.equal(w.logs.filter(e => e === "load-state-reset").length, 1);
});

test("red to green: a pending wait is not dispatchable; one free todo beside the wait wakes its main once", async t => {
	const w = world(t), wait = { id: 1, status: "pending", subject: "wait for approval", metadata: { waitsOn: "boss" } };
	w.main("wait-only", {}, [wait]);
	w.main("scheduled", {}, [{ ...wait, metadata: { until: "2027-01-01" } }]);
	w.main("mixed", {}, [wait, tasks[1]]);
	await w.tick("red"); await w.tick("green"); await w.tick("green");
	assert.deepEqual(w.messages.map(([s]) => s), ["mixed"]);
});

test("a ready count, an unidentified job, or an unrelated free todo is not proof of dispatchable work", async t => {
	const w = world(t), now = w.clock.now();
	const saved = (session: string, ready: MainCap["ready"], todos?: MainCap["todos"]) => {
		w.main(session);
		writeCap(w.dir, { v: 1, session, updated: now, doing: [], ready, open: todos?.length ?? 1, todos });
	};
	saved("legacy", [{ points: 1 }]);
	saved("no-open-facts", [{ points: 1, todo: 1 }]);
	saved("unidentified-job", [{ points: 1 }], [{ id: 1, subject: "free" }]);
	// Only #1 is ready; #2 being open and not deferred proves nothing about #1. The open row knows about the wait even if the job lacks its own `until`.
	saved("different-todo", [{ points: 1, todo: 1 }], [{ id: 1, subject: "approval", until: 8.64e15 }, { id: 2, subject: "blocked on #1" }]);
	await w.tick("red"); await w.tick("green");
	assert.deepEqual(w.messages.map(([s]) => s), []);
});

test("a drop respects main and per-todo snoozes; a failed delivery retries only while still eligible", async t => {
	const w = world(t), at = w.clock.now(), snooze = { at, until: at + 60 * MIN, why: "CI" };
	for (const name of ["all", "ready", "wait", "retry", "cancel", "answered"]) w.main(name);
	w.cap("all", tasks, [snooze]); w.cap("ready", tasks, [{ ...snooze, todo: 2 }]); w.cap("wait", tasks, [{ ...snooze, todo: 1 }]);
	w.offline.add("retry"); w.offline.add("cancel"); w.offline.add("answered"); await w.tick("red"); await w.tick("green");
	assert.deepEqual(w.messages.map(([s]) => s), ["wait"], "snoozing the wait leaves the unrelated review dispatchable");
	w.cap("cancel", tasks, [snooze]); w.mains.find(m => m.session === "answered")!.worked = w.clock.now() + 1; w.offline.clear(); w.restart(); await w.tick("green");
	w.cap("cancel", tasks); w.cap("all", tasks); await w.tick("green");
	assert.deepEqual(w.messages.map(([s]) => s), ["wait", "retry"], "do not replay the drop after a snooze or a reply between looks");
});

test("a main that falls due during a red is woken then, and once more by its end", async t => {
	const w = world(t);
	w.main("one", { entryUpdated: w.clock.now() - 14 * MIN });
	for (let i = 0; i < 5; i++) await w.tick("red");
	assert.equal(w.messages.length, 1);
	await w.tick("green"); await w.tick("green");
	assert.deepEqual(w.messages.map(([s, text]) => [s, text.split(" ")[1]]), [["one", "stale"], ["one", "recovered"]]);
});

test("the end of a red wakes at most three mains a look, the longest idle first; the others keep their mark, across a restart too", async t => {
	const w = world(t), told = () => w.messages.splice(0).map(([s, text]) => [s, text.split(" ")[1]]), of = (...names: string[]) => names.map(n => [n, "recovered"]);
	for (const [i, ago] of [3, 7, 1, 2, 6, 4, 8].entries()) w.main(`m${i}`, { entryUpdated: w.clock.now() - ago * MIN });
	await w.tick("red"); await w.tick("green");
	assert.deepEqual(told(), of("m6", "m1", "m4"));
	w.restart(); await w.tick("green");
	assert.deepEqual(told(), of("m5", "m0", "m3"));
	await w.tick("green");
	assert.deepEqual(told(), of("m2"));
	for (let i = 0; i < 5; i++) await w.tick("green");
	assert.deepEqual(told(), [], "each once");
});

test("a reminder that falls due as a red ends is one of the three wakes of that look", async t => {
	const w = world(t), told = () => w.messages.splice(0).map(([s, text]) => [s, text.split(" ")[1]]);
	for (const name of ["a", "b"]) w.main(name, { entryUpdated: w.clock.now() - 14 * MIN });
	for (let i = 0; i < 30; i++) await w.tick("amber");
	assert.deepEqual(told(), [["a", "stale"], ["b", "stale"]]);
	for (const [i, name] of ["c", "d", "e"].entries()) w.main(name, { entryUpdated: w.clock.now() - (9 - i) * MIN });
	await w.tick("red"); await w.tick("green");
	assert.deepEqual(told().filter(([s]) => s!.length === 1), [["a", "stale"], ["b", "stale"], ["c", "recovered"]]);
	await w.tick("green");
	assert.deepEqual(told(), [["d", "recovered"], ["e", "recovered"]]);
});

test("a stale reminder delivered to the main on the drop already wakes it", async t => {
	const w = world(t);
	w.main("one", { entryUpdated: w.clock.now() - 14 * MIN });
	for (let i = 0; i < 30; i++) await w.tick("amber");
	assert.equal(w.messages.length, 1);
	await w.tick("red"); await w.tick("green"); await w.tick("green");
	const mine = w.messages.filter(([s]) => s === "one");
	assert.equal(mine.length, 2, "its second reminder fell due on the drop: no `recovered` beside it");
	for (const [, text] of mine) assert.match(text, /^capacity stale .*dispatch your ready work/);
});

test("the attended stale notice counts from the main's last turn, not from its board line", async t => {
	const w = world(t), at = w.clock.now();
	w.main("active-until-recently", { entryUpdated: at - 3564 * MIN, worked: at - MIN });
	for (let i = 0; i < 14; i++) await w.tick("amber");
	assert.deepEqual(w.messages, []);
	await w.tick("amber");
	assert.match(w.messages[0]![1], /no recorded session or board activity for 16 min/);
});
