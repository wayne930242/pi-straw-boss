import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, test } from "node:test";
import { capDir, capOfTodos, capTasksOf, type MainCap, type MainFacts, openOf, readDevice, writeCap } from "../src/capacity.ts";
import type { Pane, Session } from "../src/herdr.ts";
import { startCap } from "../src/server/capops.ts";
import { type CapEvent, createCapWatch } from "../src/server/capwatch.ts";
import { workedOf } from "../src/server/worked.ts";
import { until } from "./fakes.ts";
import { fakeClock } from "./fake-clock.ts";

// An idle main with work it can do now is woken by the server itself 15 minutes after its last turn (boss 2027-01-01 「系統應該自己有閒置喚醒，不該讓你來做這件事，也不該去盯其實沒工作的 agent」), and one without such work never is.

const MIN = 60_000, HOUR = 60 * MIN;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => (dirs.push(mkdtempSync(join(tmpdir(), "psb-idle-work-"))), dirs.at(-1)!);
const READY = { id: 1, status: "pending", subject: "write the guide" };
const list = (tasks: unknown[]) => { const snapshot = { tasks }, parsed = capTasksOf(snapshot); return { ...capOfTodos(parsed, snapshot), ...openOf(parsed, snapshot) }; };

function world(unattended = false) {
	const dir = capDir(join(tmp(), "board")), clock = fakeClock(Date.parse("2027-01-01T02:00:00Z")), t0 = clock.now();
	const w = {
		dir, clock, told: [] as (CapEvent & { at: number })[], mains: [{ session: "s-st", name: "standing", workspace: "w0", role: "main", state: "idle", duty: "standing", workers: [], worked: t0, entryUpdated: t0 }] as MainFacts[],
		main(session: string, tasks: unknown[], over: Partial<MainFacts> = {}, cap: Partial<MainCap> = {}) {
			const m: MainFacts = { session, name: session, workspace: "w1", role: "main", state: "idle", paneStatus: "idle", workers: [], worked: t0, entryUpdated: t0, ...over };
			w.mains.push(m);
			writeCap(dir, { v: 1, session, updated: t0, ...list(tasks), ...cap });
			return m;
		},
		minutes: () => w.told.map((e) => [Math.floor((e.at - t0) / MIN), e.key, e.mainOnly ? "main" : "all"]),
	};
	const make = () => createCapWatch({
		dir, now: clock.now, log: () => {}, budget: () => undefined, load: () => ({ load1: 0.2, cores: 8 }), unattended: () => unattended, mains: async () => w.mains, allies: () => [],
		tell: async (e, onMain) => (e.main && onMain?.(), w.told.push({ ...e, at: clock.now() }), true),
	});
	return { w, make };
}
async function run(watch: ReturnType<typeof createCapWatch>, clk: ReturnType<typeof fakeClock>, minutes: number) {
	for (let i = 0; i < minutes; i++) (await watch.tick(), clk.advance(MIN));
}

for (const unattended of [false, true]) test(`an idle main with a todo it can do now is woken 15 minutes after its last turn, alone, and once (${unattended ? "unattended" : "attended"})`, async () => {
	const { w, make } = world(unattended);
	w.main("api", [READY, { id: 2, status: "pending", subject: "release", blockedBy: [1] }, { id: 3, status: "pending", subject: "ask", metadata: { waitsOn: "boss" } }]);
	const watch = make(), span = unattended ? 30 : 120;
	await run(watch, w.clock, 16);
	assert.deepEqual(w.minutes(), [], "not before");
	await run(watch, w.clock, 30);
	assert.deepEqual(w.minutes(), [[16, "api", "main"]], "itself, not its tower and not the standing main; one wake");
	assert.match(w.told[0]!.text, /^capacity stale · main "api" · 1 open todo unanswered: #1 "write the guide" · no recorded session or board activity for 16 min · /, "only what it can do now is named");
	await run(make(), w.clock, 2 * span);
	assert.deepEqual(w.minutes().slice(1), unattended ? [[46, "api", "all"], [76, "api", "main"]] : [[46, "api", "all"], [106, "api", "main"], [226, "api", "main"]], "nothing came of the wake: all hear once; the gap doubles up to the span, and a restart repeats nothing");
});

// AN-F001: a small act after each wake began a new stretch, 37 wakes in 10 hours for one todo that never changed.
for (const [unattended, times] of [[false, [16, 46, 106, 226, 346, 466, 586]], [true, Array.from({ length: 20 }, (_, i) => 16 + 30 * i)]] as const) for (const acts of [true, false])
	test(`ten hours with one ready todo that stays: ${times.length} wakes on an ${unattended ? "unattended" : "attended"} device, the second told to all, ${acts ? "though each is answered with an act" : "and none is answered"}`, async () => {
		const { w, make } = world(unattended), m = w.main("api", [READY]), watch = make();
		for (let i = 0; i < 600; i++) {
			const before = w.told.length;
			await watch.tick();
			if (acts && w.told.length > before) m.worked = m.entryUpdated = w.clock.now();
			w.clock.advance(MIN);
		}
		assert.deepEqual(w.minutes(), times.map((t, i) => [t, "api", i === 1 ? "all" : "main"]));
	});

test("a list of ready todos that changes starts the wakes anew; what waits, a snoozed todo and their order change nothing", async () => {
	const { w, make } = world(), t0 = w.clock.now(), two = { id: 2, status: "pending", subject: "the tests" }, asks = (on: string) => ({ id: 3, status: "pending", subject: "ask", metadata: { waitsOn: on } }), m = w.main("api", [READY, two, asks("boss")]), watch = make();
	const now = (tasks: unknown[], cap: Partial<MainCap> = {}) => { m.worked = w.clock.now(); writeCap(w.dir, { v: 1, session: "api", updated: w.clock.now(), ...list(tasks), ...cap }); };
	await run(watch, w.clock, 17);
	now([two, READY, asks("the owner")], { snoozes: [{ at: w.clock.now(), why: "later", until: w.clock.now() + 10 * HOUR, todo: 2 }] });
	await run(watch, w.clock, 28);
	assert.deepEqual(w.minutes().filter(([, , who]) => who === "all"), [], "not yet");
	await run(watch, w.clock, 2);
	assert.deepEqual(w.minutes().at(-1), [46, "api", "all"], "the same two todos: the second wake");
	now([two, asks("the owner")]);
	await run(watch, w.clock, 62);
	assert.deepEqual(w.minutes().slice(-2).map(([at, , who]) => [at, who]), [[(m.worked! - t0) / MIN + 16, "main"], [(m.worked! - t0) / MIN + 46, "all"]], "one is done: the wakes begin again");
});

// AN-F005: 30 idle mains at red gave 30 wakes in one minute.
test("at most three mains are woken in one look, the longest idle first, at red as at any level; the end of a red wakes each once more", async () => {
	const { w } = world(), level = { now: "green" as "red" | "green" }, t0 = w.clock.now();
	const watch = createCapWatch({ dir: w.dir, now: w.clock.now, log: () => {}, budget: () => undefined, load: () => ({ load1: 0.2, cores: 8, pressure: level.now }), unattended: () => false, mains: async () => w.mains, allies: () => [], tell: async (e, onMain) => (e.main && onMain?.(), w.told.push({ ...e, at: w.clock.now() }), true) });
	for (const [i, ago] of [30, 70, 50, 20, 60, 40, 80].entries()) w.main(`m${i}`, [READY], { worked: t0 - ago * MIN, entryUpdated: t0 - ago * MIN });
	await run(watch, w.clock, 4);
	assert.deepEqual(w.minutes(), [[0, "m6", "main"], [0, "m1", "main"], [0, "m4", "main"], [1, "m2", "main"], [1, "m5", "main"], [1, "m0", "main"], [2, "m3", "main"]]);
	level.now = "red";
	for (let i = 7; i < 12; i++) w.main(`m${i}`, [READY], { worked: w.clock.now(), entryUpdated: w.clock.now() });
	await run(watch, w.clock, 50);
	assert.deepEqual(w.minutes().slice(7).map(([at, s, who]) => [at, s, who]), [[30, "m6", "all"], [30, "m1", "all"], [30, "m4", "all"], [31, "m2", "all"], [31, "m5", "all"], [31, "m0", "all"], [32, "m3", "all"]].concat([[20, "m7", "main"], [20, "m8", "main"], [20, "m9", "main"], [21, "m10", "main"], [21, "m11", "main"], [50, "m7", "all"], [50, "m8", "all"], [50, "m9", "all"], [51, "m10", "all"], [51, "m11", "all"]]).sort((a, b) => Number(a[0]) - Number(b[0])), "a red holds none back");
	level.now = "green";
	const before = w.told.length;
	await run(watch, w.clock, 10);
	assert.deepEqual(w.told.slice(before).filter((e) => Number(e.key.slice(1)) >= 7).map((e) => e.key).sort(), ["m10", "m11", "m7", "m8", "m9"], "the end of red wakes those that waited, each once");
});

test("the 15 minutes run from the main's last turn, not from its board line", async () => {
	const { w, make } = world(), t0 = w.clock.now(), m = w.main("api", [READY], { entryUpdated: w.clock.now() - 5 * HOUR }), watch = make();
	await run(watch, w.clock, 10);
	assert.deepEqual(w.minutes(), [], "its line is 5 hours old, its turn has just ended");
	assert.equal(readDevice(w.dir, w.clock.now())!.mains.find((r) => r.session === "api")!.stale, true, "the board's mark is still its line's");
	await run(watch, w.clock, 10);
	assert.deepEqual(w.minutes(), [[16, "api", "main"]]);
	m.worked = t0 + 40 * MIN;
	await run(watch, w.clock, 60);
	assert.deepEqual(w.minutes(), [[16, "api", "main"], [56, "api", "all"]], "it worked until 40 and rests again, with the same todo still open: all hear of it once");
});

test("a main with nothing it can do now is never woken for idleness: all of it waits, or there is none", async () => {
	const { w, make } = world(), dated = { until: new Date(w.clock.now() + 48 * HOUR).toISOString() };
	w.main("waits", [
		{ id: 1, status: "pending", subject: "a person", metadata: { waitsOn: "the boss" } }, { id: 2, status: "pending", subject: "a link", metadata: { waitsOn: "ticket:MP-1" } },
		{ id: 3, status: "pending", subject: "a date", metadata: dated }, { id: 4, status: "pending", subject: "a prerequisite", blockedBy: [1] }, { id: 5, status: "in_progress", subject: "begun, and waits", metadata: { waitsOn: "the boss" } },
	]);
	w.main("empty", []);
	w.main("done", [{ ...READY, status: "completed" }]);
	await run(make(), w.clock, 6 * 60);
	assert.deepEqual(w.minutes(), []);
	assert.equal(readDevice(w.dir, w.clock.now())!.mains.find((r) => r.session === "waits")!.hold, "deferred");
});

test("a main that works, is asked something, has a child, a monitor, an armed wake or a snooze is not woken; a fresh one is, once that has gone", async () => {
	const { w, make } = world(), at = w.clock.now();
	const pane = w.main("pane", [READY], { paneStatus: "working" }), dialog = w.main("dialog", [READY], { paneStatus: "blocked" }), child = w.main("child", [READY], { commanding: true, state: "commanding", workers: ["w"] }), resting = w.main("resting-child", [READY], { workers: ["w"], entryUpdated: at - 5 * HOUR }), background = w.main("background", [READY], { background: true });
	w.main("snoozed", [READY], {}, { snoozes: [{ at, why: "CI", until: at + 40 * MIN }] });
	const watch = make();
	await run(watch, w.clock, 40);
	assert.deepEqual(w.minutes(), [], "nor one whose child rests on a monitor of its own: the main commands nothing then, and the todo is the child's (AN-F002)");
	assert.equal(readDevice(w.dir, w.clock.now())!.mains.find((r) => r.session === "resting-child")!.stale, undefined, "nor is it marked on the board");
	await run(watch, w.clock, 1);
	assert.deepEqual(w.minutes(), [[40, "snoozed", "main"]], "the snooze ended");
	pane.paneStatus = dialog.paneStatus = "idle"; child.commanding = false; child.state = "idle"; child.workers = []; resting.workers = []; background.background = false;
	await run(watch, w.clock, 2);
	assert.deepEqual(w.minutes().slice(1).map(([, s]) => s).sort(), ["background", "child", "dialog", "pane", "resting-child"]);
});

test("a wake the pressure drop gave counts for the stretch: no second one 15 minutes after the last turn", async () => {
	const { w } = world(), level = { now: "red" as "red" | "green" };
	w.main("api", [READY]);
	const T0 = w.clock.now(), watch = createCapWatch({ dir: w.dir, now: w.clock.now, log: () => {}, budget: () => undefined, load: () => ({ load1: 0.2, cores: 8, pressure: level.now }), unattended: () => false, mains: async () => w.mains, allies: () => [], tell: async (e, onMain) => (e.main && onMain?.(), w.told.push({ ...e, at: w.clock.now() }), true) });
	await run(watch, w.clock, 5);
	level.now = "green";
	await run(watch, w.clock, 60);
	assert.deepEqual(w.told.map((e) => [e.kind, Math.floor((e.at - T0) / MIN), e.mainOnly === true]), [["recovered", 5, true], ["stale", 35, false]], "the second comes 30 minutes after it, to all");
});

const SERVER = "sb-server-1", T = Date.parse("2027-01-01T02:00:00Z"), at = (s: number) => new Date(T + s * 1000).toISOString();
const notice = (s: number, kind = "stale") => ({ type: "custom_message", customType: "intercom_message", timestamp: at(s), content: "x", details: { from: { id: SERVER }, bodyText: `[straw net from="straw boss" id=${SERVER} role=session kind=capacity_notice scope=session to=api reply=none] capacity ${kind} · main "api"` } });
const call = (s: number, name: string, args: unknown = {}) => ({ type: "message", timestamp: at(s), message: { role: "assistant", content: [{ type: "toolCall", id: `c${s}`, name, arguments: args }] } });
const lines = (...e: unknown[]) => e.map((x) => JSON.stringify(x));

test("a wake answered with a look around is no new stretch; one that did something is", () => {
	for (const kind of ["stale", "recovered", "under"]) {
		assert.equal(workedOf(lines(call(0, "bash"), notice(60, kind), call(70, "todo", { action: "list" }), call(80, "bash")), SERVER), T, `${kind}: it only read`);
		assert.equal(workedOf(lines(call(0, "bash"), notice(60, kind), call(70, "bash"), call(80, "todo", { action: "update", id: 1 }), call(90, "bash")), SERVER), T + 90_000, `${kind}: it went to work`);
	}
});

// ---- a session whose monitors are dead

const row = (id: string, work: unknown) => ({ id, work: work === null ? null : JSON.stringify(work) }), job = (id: string, handled = false) => ({ id, waitId: `monitor:${id}`, startedAt: 1, timeout: 0, ...(handled ? { handled } : {}) });
/** The files of pi-todo-monitor under the test's own HOME: its custody record, and the loops of each session. */
function loopFiles(rows: { id: string; work: string | null }[], loops: Record<string, unknown[]>, now: number) {
	const dir = join(homedir(), ".pi", "loops"), kept = join(dir, "monitor-v1");
	mkdirSync(kept, { recursive: true }); dirs.push(dir);
	const db = new DatabaseSync(join(kept, "custody.sqlite"));
	db.exec("CREATE TABLE owners (id TEXT PRIMARY KEY, file TEXT, lease TEXT, work TEXT, installing TEXT)");
	for (const r of rows) db.prepare("INSERT INTO owners (id, lease, work) VALUES (?, 'x', ?)").run(r.id, r.work);
	db.close();
	for (const [id, triggers] of Object.entries(loops)) writeFileSync(join(dir, `loops-${id}.json`), JSON.stringify({ nextId: 9, loops: triggers.map((trigger, i) => ({ id: String(i + 1), status: "active", recurring: false, expiresAt: now + 24 * HOUR, trigger })) }));
}

test("a session whose monitors are dead counts as idle with its work, though it still says one runs; a live monitor and an armed loop hold as before", async () => {
	const root = tmp(), now = Date.now(), done = { type: "event", source: "monitor:done" }, cronIn = (ms: number) => ((d) => ({ type: "cron", schedule: `${d.getMinutes()} ${d.getHours()} * * *` }))(new Date(now + ms)), cron = cronIn(40 * MIN), far = cronIn(9 * HOUR), told: string[] = [], held = { jobs: [job("m1")] };
	const said = { background: { kind: "monitor" as const, label: "the tests", at: now - HOUR } };
	const mains: [string, Partial<MainCap>, boolean][] = [["lost", said, true], ["lost-with-cron", said, false], ["ended", {}, false], ["runs", said, false], ["cron", {}, false], ["cron-idle-monitors", {}, false], ["unknown", said, false], ["free", {}, false], ["cron-far", {}, false], ["cron-far-and-near", {}, false], ["event", {}, false], ["runs-with-far", said, false]];
	loopFiles([row("lost", null), row("lost-with-cron", null), row("ended", { jobs: [job("m0", true)] }), row("runs", held), row("cron", null), row("cron-idle-monitors", { jobs: [] }), row("runs-with-far", held)],
		{ lost: [done], "lost-with-cron": [done, cron], ended: [done], runs: [done], cron: [cron], "cron-idle-monitors": [cron], unknown: [done], "cron-far": [far], "cron-far-and-near": [far, cron], event: [{ type: "event", source: "session_start" }], "runs-with-far": [done, far] }, now);
	const facts: MainFacts[][] = [];
	const sessions: Session[] = [], panes: Pane[] = [];
	for (const [id, cap] of mains) {
		sessions.push({ id, name: id, status: "idle", herdrLocation: { status: "current", paneId: `p-${id}`, workspace: { id: "w1", label: "one" }, tab: { id, label: id } } } as Session);
		panes.push({ pane_id: `p-${id}`, tab_id: id, workspace_id: "w1", agent: "pi", agent_status: "idle", tokens: { sb_role: "main" } });
		writeCap(capDir(join(root, "board")), { v: 1, session: id, updated: now, ...list([READY]), line: { at: now - 20 * MIN, now: id, items: [] }, ...cap });
	}
	let looked = false;
	const stop = startCap({
		stateDir: root, every: 20, now: () => now, log: () => {}, run: async () => JSON.stringify({ result: { panes } }), sessions: async () => sessions, towers: () => undefined, unattended: () => false, watches: () => [], allies: () => [],
		monitorPanes: () => new Set(mains.filter(([, , pane]) => pane).map(([id]) => `p-${id}`)), tellSession: async (session, text) => (text.startsWith("capacity stale") && told.push(session), "delivered"),
		over: { load: () => ({ load1: 0, cores: 4 }), wrapLists: async (f) => void facts.push([...f]), poolItems: () => undefined, pool: async () => void (looked = true) },
	});
	try { await until(() => looked && told.length >= 5, "the look"); } finally { stop?.(); }
	assert.deepEqual(told.sort(), ["cron-far", "ended", "free", "lost", "lost-with-cron"], "a loop holds only when it comes within the span the reminder has (AN-F004)");
	assert.deepEqual(facts[0]!.filter((m) => m.background).map((m) => m.session).sort(), ["cron", "cron-far", "cron-far-and-near", "cron-idle-monitors", "event", "runs", "runs-with-far", "unknown"], "a main with a loop still has something running, so it is not listed to be closed");
});
