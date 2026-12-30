import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { heavyGuard } from "../src/heavyguard.ts";
import { heavyLines, type Holder, openTable, slotsInForce } from "../src/heavyslots.ts";
import { HEAVY_KEY, heavyIdOf, parseMarkRows, readMarks } from "../src/procs/marker.ts";
import { parsePs, PS_ARGS, type Proc } from "../src/procs/table.ts";
import { runHeavy } from "../src/server/heavycli.ts";
import { createProcs } from "../src/server/procs.ts";
import { createSlotUse, readSlotUse, type SlotUseDeps, usageFileOf } from "../src/server/slotuse.ts";

// Measured slots (docs/specs/2026-12-09-load-allocation.md §2, M1): from the procs tick's own table, each heavy-slot holder's tree, its process count, summed RSS and CPU, their peaks, and the awake
// time it held the slot; `_heavy-usage.json` once a minute and `heavy-measured` once per hold. A `heavy run` or train-gate holder's tree is its pid's descendants; a bash holder (`tree: "marked"`) is
// the processes that carry its SB_HEAVY_ID and their descendants, never its pi's other children. Generic names only: the apps are `api` and `web`.

const ROOT = process.env.SB_TEST_ROOT!;
const MIN = 60_000, T0 = Date.parse("2026-12-09T10:00:00Z");
const cleanup: (() => void)[] = [];
afterEach(() => { for (const fn of cleanup.splice(0).reverse()) try { fn(); } catch { /* best effort */ } });

const P = (pid: number, ppid: number, over: Partial<Proc> = {}): Proc => ({ pid, ppid, pgid: pid, uid: 501, started: `t${pid}`, cpu: 0, rssKb: 0, comm: "/usr/bin/node", zombie: false, ...over });
const holder = (over: Partial<Holder> = {}): Holder => ({ v: 1, id: "a1b2c3d4e5f60718", k: 1, pid: 200, session: "s-web", name: "web-test", label: "web vitest", class: "test", tier: "normal", head: "npx vitest run", since: new Date(T0).toISOString(), ...over });
const GB = 1024 * 1024; // in KB

/** A world: the table, the held slots and the clocks the test moves; the heavy ids by pid that the marker read would give, and the pids it was asked. */
function world(o: { holders?: Holder[] } = {}) {
	const base = mkdtempSync(join(ROOT, "su-"));
	cleanup.push(() => rmSync(base, { recursive: true, force: true }));
	const w = {
		base, wall: T0, mono: 1_000_000, table: [] as Proc[], holders: o.holders ?? [holder()], still: new Set<string>(), marks: new Map<number, string>(), asked: [] as number[][], logs: [] as { event: string; facts: Record<string, unknown> }[],
	};
	const deps: SlotUseDeps = {
		file: usageFileOf(base), now: () => w.wall, mono: () => w.mono, every: 30_000, holders: () => w.holders, still: (h) => w.still.has(h.id), log: (event, facts) => w.logs.push({ event, facts }),
	};
	const use = createSlotUse(deps);
	const ids = async (procs: readonly Proc[]) => (w.asked.push(procs.map((p) => p.pid).sort((a, b) => a - b)), new Map([...w.marks].filter(([pid]) => procs.some((p) => p.pid === pid))));
	/** One procs tick `ms` later on both clocks (`mono` alone when the wall jumps). */
	const tick = async (ms = 10_000, monoMs = ms) => ((w.wall += ms), (w.mono += monoMs), use.tick(w.table, ids));
	return { w, use, tick, measured: () => w.logs.filter((l) => l.event === "heavy-measured") };
}
/** Counts every child_process call while it is installed. */
function spawnSpy() {
	const cp = createRequire(import.meta.url)("node:child_process") as Record<string, (...a: unknown[]) => unknown>;
	const names = ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"], real = Object.fromEntries(names.map((n) => [n, cp[n]!]));
	let calls = 0;
	for (const n of names) cp[n] = (...a: unknown[]) => (calls++, real[n]!(...a));
	syncBuiltinESMExports();
	cleanup.push(() => (Object.assign(cp, real), syncBuiltinESMExports()));
	return { calls: () => calls };
}

// pi 100 (its MCP server 101 and an idle child 120 with 121 below), `heavy run` 200 under pi: sh 201, vitest 202, workers 203 and 204.
const piTree = () => [P(100, 1, { rssKb: 900_000, cpu: 50 }), P(101, 100, { rssKb: 300_000, cpu: 7 }), P(120, 100, { rssKb: 10_000 }), P(121, 120, { rssKb: 20_000 })];
const runTree = () => [P(200, 100, { rssKb: 40_000, cpu: 1 }), P(201, 200, { rssKb: 2_000, cpu: 0 }), P(202, 201, { rssKb: GB, cpu: 10 }), P(203, 202, { rssKb: 2 * GB, cpu: 30 }), P(204, 202, { rssKb: GB, cpu: 20 })];

test("a heavy run holder's tree is its pid's descendants: count, RSS and CPU summed over them, not the holder or its pi; no marker is read and no process spawned", async () => {
	const spy = spawnSpy(), { w, use, tick } = world();
	w.table = [...piTree(), ...runTree()];
	await tick();
	const [u] = use.list();
	assert.deepEqual([u!.id, u!.tree, u!.procs, u!.rssMb, u!.cpuS], ["a1b2c3d4e5f60718", "process", 4, Math.round((2_000 + 4 * GB) / 1024), 60]);
	assert.deepEqual(w.asked, [], "a process holder needs no marker read");
	assert.equal(spy.calls(), 0, "the tick's own table, no ps");
});

test("a bash holder's tree is the processes with its SB_HEAVY_ID and their descendants, never its pi's other children; the marker read asks only below its pi", async () => {
	const { w, use, tick } = world({ holders: [holder({ pid: 100, tree: "marked" })] });
	// The bash call's shell 110 and its node 111 carry the id; 112 is a worker of 111 that the read did not show (macOS hides some environments); 130 carries another holder's id.
	w.table = [...piTree(), P(110, 100, { rssKb: 3_000, cpu: 1 }), P(111, 110, { rssKb: 2 * GB, cpu: 40 }), P(112, 111, { rssKb: GB, cpu: 5 }), P(130, 100, { rssKb: 5 * GB, cpu: 99 }), P(900, 1, { rssKb: 8 * GB })];
	w.marks = new Map([[110, "a1b2c3d4e5f60718"], [111, "a1b2c3d4e5f60718"], [130, "ffffffffffffffff"], [900, "a1b2c3d4e5f60718"]]);
	await tick();
	const [u] = use.list();
	assert.deepEqual([u!.tree, u!.procs, u!.rssMb, u!.cpuS], ["marked", 3, Math.round((3_000 + 3 * GB) / 1024), 46], "110, 111 and 112; not 101, 120, 121 or 130");
	assert.deepEqual(w.asked, [[101, 110, 111, 112, 120, 121, 130]], "only the descendants of the holder's pi");
});

test("a bash holder with no marked process yet measures zero, though its pi has children", async () => {
	const { w, use, tick } = world({ holders: [holder({ pid: 100, tree: "marked" })] });
	w.table = piTree();
	await tick();
	assert.deepEqual(use.list().map((u) => [u.procs, u.rssMb, u.cpuS, u.peakProcs, u.peakRssMb]), [[0, 0, 0, 0, 0]]);
});

test("a failed marker read does not discard awake time or count CPU twice", async () => {
	const { w, use, tick } = world({ holders: [holder({ pid: 100, tree: "marked" })] });
	w.table = [P(100, 1), P(101, 100, { cpu: 5 })]; w.marks.set(101, w.holders[0]!.id);
	await tick(); w.wall += 1000; w.mono += 1000;
	await use.tick(w.table, async () => { throw Error("unavailable"); }).catch(() => {});
	await tick(1000);
	assert.deepEqual([use.list()[0]!.awakeMs, use.list()[0]!.cpuS], [2000, 5]);
});

test("a reused holder pid cannot prolong a stale lock", async () => {
	const { w, tick, measured } = world(); w.table = runTree(); await tick();
	w.still.add(w.holders[0]!.id); w.holders = []; w.table[0]!.started = "replacement";
	await tick(); assert.equal(measured().length, 1); assert.equal(measured()[0]!.facts.cap, undefined);
});

test("peaks of RSS and of the process count stay when the tree shrinks; the CPU of a process that left stays in the sum", async () => {
	const { w, use, tick } = world();
	w.table = [...piTree(), ...runTree()];
	await tick();
	w.table = [...piTree(), P(200, 100), P(201, 200), P(202, 201, { rssKb: GB, cpu: 12 })];
	await tick();
	const [u] = use.list();
	assert.deepEqual([u!.procs, u!.rssMb, u!.peakProcs, u!.peakRssMb], [2, 1024, 4, Math.round((2_000 + 4 * GB) / 1024)]);
	assert.equal(u!.cpuS, 62, "12 of vitest now, and the 30 and 20 its workers had used when last seen");
	w.table = [...piTree(), P(200, 100), P(201, 200), P(202, 201, { rssKb: GB, cpu: 15 })];
	await tick();
	assert.equal(use.list()[0]!.cpuS, 65);
});

test("awake time grows by the smaller of the wall and the monotonic step: it stops across a sleep (a clock jump) and never runs back", async () => {
	const { w, use, tick } = world();
	w.table = runTree();
	await tick(); // first seen: its time since `since` is not known to be awake, and no step came before
	await tick(10_000);
	assert.equal(use.list()[0]!.awakeMs, 10_000);
	await tick(50 * MIN, 10_000); // the Mac slept: the wall jumped 50 minutes, the monotonic clock 10 s
	assert.equal(use.list()[0]!.awakeMs, 20_000);
	await tick(-5 * MIN, 10_000); // the wall clock set back
	assert.equal(use.list()[0]!.awakeMs, 20_000);
	assert.equal(use.list()[0]!.wallMs, w.wall - T0);
});

test("a clock rollback cannot make measured usage, heavy list, or the final measurement shorter than the awake minute", async () => {
	const { w, tick, measured } = world(), now = () => w.wall;
	const table = openTable({ dir: join(w.base, "locks"), slots: () => ({ total: 1, inForce: 1, level: "green" }), now, mono: () => w.mono });
	const h = table.ticket(holder({ pid: process.pid })).try().held!;
	try {
		w.holders = table.look().holders;
		await tick(0); await tick(MIN); await tick(-1000, 0);
		const u = readSlotUse(w.base, now())?.get(h.id);
		assert.deepEqual([u?.wallMs, u?.awakeMs], [MIN, MIN]);
		const out: string[] = [];
		await runHeavy(["list"], { stateDir: w.base, env: {}, table, now, out: text => out.push(text), err: assert.fail });
		assert.match(out.join(""), /pid \d+, 1 min, 1 min awake/);
		h.release(); w.holders = []; await tick(0);
		const end = measured()[0]?.facts;
		assert.deepEqual([end?.wallMs, end?.awakeMs], [MIN, MIN]);
	} finally { h.release(); }
});

test("on the Mac, whose monotonic clock runs through a sleep, a tick over the procs interval + 60 s late adds no awake time (review RV-W2-F001)", async () => {
	const { w, use, tick } = world();
	w.table = runTree();
	await tick();
	await tick(10_000);
	assert.equal(use.list()[0]!.awakeMs, 10_000);
	await tick(30_000);
	assert.equal(use.list()[0]!.awakeMs, 40_000, "a slow tick (30 s) is on time");
	await tick(50 * MIN, 50 * MIN); // both clocks moved 50 minutes: the Mac slept, or the server stood still
	assert.equal(use.list()[0]!.awakeMs, 40_000);
	await tick(10_000);
	assert.equal(use.list()[0]!.awakeMs, 50_000);
});

test("_heavy-usage.json is written at the first tick with a holder and then once a minute, with what the board reads; nothing is written while nothing is held", async () => {
	const { w, tick } = world({ holders: [] }), file = usageFileOf(w.base);
	await tick();
	assert.equal(existsSync(file), false, "an idle machine writes no file");
	w.holders = [holder()];
	w.table = runTree();
	await tick();
	const first = JSON.parse(readFileSync(file, "utf8"));
	assert.equal(first.at, w.wall);
	for (let i = 0; i < 5; i++) await tick();
	assert.equal(JSON.parse(readFileSync(file, "utf8")).at, first.at, "50 s later: not yet");
	await tick();
	const again = JSON.parse(readFileSync(file, "utf8"));
	assert.equal(again.at, first.at + MIN);
	assert.equal(again.holders[0].peakProcs, 4);
	const read = readSlotUse(w.base, w.wall);
	await tick(-3 * MIN, 1);
	assert.equal(JSON.parse(readFileSync(file, "utf8")).at, w.wall);
	assert.ok(file.endsWith("/_heavy-usage.json"));
	assert.equal(read?.get("a1b2c3d4e5f60718")?.procs, 4);
	assert.equal(readSlotUse(w.base, again.at + 3 * MIN), undefined, "a file over 2 minutes old shows nothing");
});

test("heavy-measured is logged once per hold, when it is gone from the table; a holder whose file went stale but is still there (a sleep) is not gone", async () => {
	const { w, tick, measured } = world({ holders: [holder({ cap: 4 })] });
	w.table = runTree();
	await tick();
	await tick();
	w.holders = [];
	w.still.add("a1b2c3d4e5f60718"); // its file is over 3 minutes old after a sleep, but there, and its pid lives
	await tick();
	assert.deepEqual(measured(), []);
	w.still.clear();
	await tick();
	await tick();
	assert.equal(measured().length, 1);
	const facts = measured()[0]!.facts;
	assert.deepEqual(facts, { id: "a1b2c3d4e5f60718", label: "web vitest", class: "test", session: "s-web", tree: "process", cap: 4, awakeMs: 20_000, wallMs: 40_000, cpuS: 60, peakRssMb: Math.round((2_000 + 4 * GB) / 1024), peakProcs: 4 });
	w.holders = [holder()]; // the same hold taken back after its file was swept: never a second line
	await tick();
	w.holders = [];
	await tick();
	assert.equal(measured().length, 1);
});

test("ps is asked for rss as well, and parsePs reads it in KB", () => {
	assert.match(PS_ARGS.join(" "), /(^|,)rss=(,|$)/);
	const [p] = parsePs("  202   201   200   501 S+   123456 Tue Dec  9 10:00:00 2026    0:12.50 /usr/local/bin/node");
	assert.deepEqual([p!.pid, p!.rssKb, p!.cpu, p!.comm], [202, 123456, 12.5, "/usr/local/bin/node"]);
});

test("the marker read keeps the SB_HEAVY_ID of each process beside its owner id, and nothing else of the row", async () => {
	assert.equal(HEAVY_KEY, "SB_HEAVY_ID");
	assert.equal(heavyIdOf("node x.js PATH=/bin SB_HEAVY_ID=a1b2c3d4e5f60718 HOME=/h"), "a1b2c3d4e5f60718");
	assert.equal(heavyIdOf("X_SB_HEAVY_ID=a1b2 node"), undefined);
	const rows = parseMarkRows("  7 node STRAW_BOSS_OWNER=w1 SB_HEAVY_ID=a1b2c3d4e5f60718\n  8 node SB_HEAVY_ID=a1b2c3d4e5f60718\n  9 node HOME=/h\n", new Set([7, 8, 9]));
	assert.deepEqual([...rows], [[7, { owner: "w1", heavy: "a1b2c3d4e5f60718" }], [8, { heavy: "a1b2c3d4e5f60718" }]]);
	const linux = await readMarks([7], { platform: "linux", environ: () => Buffer.from("A=1\0SB_HEAVY_ID=a1b2c3d4e5f60718\0STRAW_BOSS_OWNER=w1\0") });
	assert.deepEqual([...linux], [[7, { owner: "w1", heavy: "a1b2c3d4e5f60718" }]]);
});

test("the procs tick hands its table and a heavy-id read to the watch; the read goes through the registry's marker cache, so a process is read once", async () => {
	const dir = mkdtempSync(join(ROOT, "su-procs-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	const table = [P(100, 1, { started: "Tue Dec  9 09:00:00 2026" }), P(110, 100, { started: "Tue Dec  9 09:00:00 2026" })], asked: number[][] = [];
	let got: { table: readonly Proc[]; ids: (procs: readonly Proc[]) => Promise<Map<number, string>> } | undefined;
	const procs = createProcs({
		dir, now: () => T0, log: () => {}, self: [9000], platform: "darwin", read: async () => table, startOf: () => undefined, cwds: async () => new Map(), inode: () => "1",
		marks: async (pids) => (asked.push([...pids]), new Map([[110, { owner: "w1", heavy: "a1b2c3d4e5f60718" }]])),
		watch: async (t, ids) => void (got = { table: t, ids }),
	});
	await procs.tick();
	assert.equal(got?.table, table);
	assert.deepEqual([...(await got!.ids([table[1]!]))], [[110, "a1b2c3d4e5f60718"]]);
	assert.deepEqual([...(await got!.ids([table[1]!]))], [[110, "a1b2c3d4e5f60718"]]);
	assert.deepEqual(asked, [[110]], "the second read is the cache's");
});

test("a bash call's slot is a marked holder and its command exports SB_HEAVY_ID; the board's heavy line shows the measured use", async () => {
	const base = mkdtempSync(join(ROOT, "su-guard-"));
	cleanup.push(() => rmSync(base, { recursive: true, force: true }));
	const dir = join(base, "locks", "heavy"), t = openTable({ dir, now: () => T0, slots: () => ({ total: 3, inForce: slotsInForce(3, "green"), level: "green", rowAt: T0 }) });
	const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
	heavyGuard({ on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => void handlers.set(name, fn) } as never, { env: { SB_TOP_SESSION: "main-1" }, stateDir: base, table: t, config: () => ({ slots: 3, rules: {} }), bossTurn: () => false, tower: () => false, now: () => T0, sleep: async () => {}, threads: () => 4 });
	const input = { command: "npm test" };
	await handlers.get("tool_call")!({ toolName: "bash", toolCallId: "b1", input }, { cwd: "/work/web", sessionManager: { getSessionId: () => "sess-1" } });
	const [h] = t.look().holders;
	assert.equal(h?.tree, "marked");
	assert.equal(h?.cap, 4);
	assert.deepEqual(h?.hears, ["sess-1", "main-1"], "who hears when it sleeps");
	assert.ok(input.command.startsWith(`export SB_HEAVY_HELD=1 SB_HEAVY_ID=${h!.id}\n`));
	const look = t.look(), use = new Map([[h!.id, { id: h!.id, k: 1, label: h!.label, session: h!.session, class: h!.class, tree: "marked" as const, awakeMs: 42 * MIN, wallMs: 50 * MIN, cpuS: 900, cores: 6.3, rssMb: 7270, peakRssMb: 8000, procs: 31, peakProcs: 40 }]]);
	assert.deepEqual(heavyLines(look, T0 + 50 * MIN, use), ["heavy 1/3: web npm test (sess-1, 42 min awake, 6.3 cores, 7.1 GB, 31 procs)"]);
	assert.deepEqual(heavyLines(look, T0 + 50 * MIN), ["heavy 1/3: web npm test (sess-1, 50 min)"], "without a measurement, as before");
});

test("a clock step gives a live process another start time text: its cpu is counted once, and its holder stays the same one", async () => {
	const born = (pid: number, ppid: number, s: number, cpu: number) => P(pid, ppid, { started: `t${pid}+${s}`, birth: `b:${pid}`, cpu }), { w, use, tick, measured } = world();
	for (let s = 0; s < 4; s++) {
		w.table = [born(200, 1, s, 1), born(201, 200, s, 10 + s)];
		await tick();
	}
	assert.equal(use.list()[0]!.cpuS, 13);
	w.holders = [];
	w.still.add(holder().id); // its slot file is stale, as after a sleep, and it still holds the slot
	w.table = [born(200, 1, 5, 1), born(201, 200, 5, 14)];
	await tick();
	assert.deepEqual([measured().length, use.list().length], [0, 1]);
	w.table = [{ ...born(200, 1, 5, 1), birth: "b:other" }];
	await tick();
	assert.equal(measured().length, 1, "another process has the pid");
});
