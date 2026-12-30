import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, test } from "node:test";
import { boardHeavy, full, type Held, heavyDirOf, heavyLook, type HeavyRequest, openTable, stateReadings } from "../src/heavyslots.ts";
import { linesView } from "../src/lineview.ts";
import { parsePs, type Proc } from "../src/procs/table.ts";
import { asleepTell, programNames } from "../src/server/heavyasleep.ts";
import { runHeavy } from "../src/server/heavycli.ts";
import { createSlotUse, readSlotUse, usageFileOf } from "../src/server/slotuse.ts";
import { lockDirOf } from "../src/server/trainlock.ts";

// A holder of a heavy slot that sleeps does not block the line (docs/specs/2026-12-09-load-allocation.md §2, "A holder that sleeps"): 10 awake minutes under 0.05 cores and its slot is lent, its session and its
// main are told once, and nothing is ended. The real table and the real measuring on files of the test's own, on a clock it moves; the process table is made up.

const MIN = 60_000, T0 = Date.parse("2026-12-30T01:00:00Z"), ROOT = process.env.SB_TEST_ROOT!;
const cleanup: (() => void)[] = [];
afterEach(() => { for (const fn of cleanup.splice(0).reverse()) try { fn(); } catch { /* best effort */ } });
const P = (pid: number, ppid: number, over: Partial<Proc> = {}): Proc => ({ pid, ppid, pgid: pid, uid: 501, started: `t${pid}`, cpu: 0, rssKb: 1024, comm: "/usr/bin/node", zombie: false, ...over });
const ME = process.pid, OTHER = process.ppid; // the holders' processes: the table asks whether they live

function world(o: { slots?: number } = {}) {
	const base = mkdtempSync(join(ROOT, "ha-"));
	writeFileSync(join(base, "config.json"), JSON.stringify({ capacity: { heavySlots: o.slots ?? 1 } }));
	const w = { base, t: T0, mono: 5_000_000, rows: [] as Proc[], marks: new Map<number, string>(), unread: false, told: [] as { to: string; text: string }[], asked: 0, deaf: new Set<string>(), held: [] as Held[] }, now = () => w.t;
	cleanup.push(() => { for (const h of w.held) h.release(); rmSync(base, { recursive: true, force: true }); });
	const dir = heavyDirOf(lockDirOf(base)), table = () => openTable({ dir, ...stateReadings(base, now), now, mono: () => w.mono });
	const req = (name: string, over: Partial<HeavyRequest> = {}): HeavyRequest => ({ session: `s-${name}`, name, label: `web ${name}`, class: "test", tier: "normal", head: "npm test", pid: ME, ...over });
	/** One look of a request that comes now: its slot, or nothing, and it leaves. */
	const ask = (name: string, over: Partial<HeavyRequest> = {}) => { const t = table().ticket(req(name, over)); try { const h = t.try().held; if (h) w.held.push(h); return h; } finally { t.leave(); } };
	const tell = asleepTell({
		tell: async (to, text) => (w.deaf.has(to) ? false : (w.told.push({ to, text }), true)),
		names: async (tree) => (w.asked++, new Map(tree.map((p) => [p.pid, basename(p.comm.split(" ")[0]!)]))),
	});
	const server = () => createSlotUse({ file: usageFileOf(base), now, mono: () => w.mono, every: 30_000, holders: () => table().look().holders, still: () => false, log: () => {}, look: () => heavyLook(base, w.t), tell });
	let use = server();
	const step = async (ms: number, monoMs = ms) => {
		(w.t += ms), (w.mono += monoMs);
		for (const h of w.held) h.beat();
		await use.tick(w.rows, async (procs) => { if (w.unread) throw new Error("not read"); return new Map([...w.marks].filter(([pid]) => procs.some((p) => p.pid === pid))); }).catch(() => {});
		await new Promise<void>((done) => setImmediate(done)); // a notice goes out behind the tick
	};
	/** `min` minutes of procs ticks, `each` before every one. */
	const pass = async (min: number, each: (i: number) => void = () => {}) => { for (let i = 0; i < min * 6; i++) (each(i), await step(10_000)); };
	return {
		w, table, ask, step, pass, dir, now, restart: () => void (use = server()),
		asleep: () => [...(readSlotUse(base, w.t)?.values() ?? [])].flatMap((u) => (u.asleep ? [{ id: u.id, min: Math.floor((w.t - u.asleep.at) / MIN), lent: u.asleep.lent }] : [])),
		free: (h: Held) => { h.release(); w.held.splice(w.held.indexOf(h), 1); },
	};
}
/** `heavy run`'s child sh, its runner and a worker, with the CPU seconds they have used. */
const tree = (cpu = 3, over: Partial<Proc> = {}) => [P(ME, 1), P(201, ME, { comm: "/bin/sh" }), P(202, 201, { cpu, ...over }), P(203, 202)];

test("a holder that uses no CPU for 10 minutes lends its slot to the next one: one, not two; once it works again nobody more gets in until the count is back in bounds", async () => {
	const { w, ask, pass, step, asleep, free } = world(), hung = ask("hung")!;
	w.rows = tree();
	await step(10_000);
	await pass(9.5);
	assert.equal(ask("early"), undefined, "9 min 30 s are not 10");
	await pass(1);
	assert.deepEqual(asleep(), [{ id: hung.id, min: 10, lent: true }]);
	const second = ask("second");
	assert.ok(second, "the next one runs beside the sleeper");
	assert.equal(ask("third"), undefined, "one lend for one sleeper");
	w.rows = [...tree(9)]; // it works again
	await step(10_000);
	assert.deepEqual(asleep(), [], "said at the tick that sees it, not a minute later");
	assert.equal(readdirSync(heavyDirOf(lockDirOf(w.base))).filter((n) => n.endsWith(".lock")).length, 2, "both run on: one over, the lent slot");
	assert.equal(ask("third"), undefined);
	free(second!);
	assert.equal(ask("third"), undefined, "the first one works, and has the slot");
	free(hung);
	assert.ok(ask("third"));
});

test("each sleeper lends one slot, and the same one lends again only when its first borrower is gone", async () => {
	const { w, ask, pass, step, free } = world({ slots: 2 });
	ask("a"); ask("b");
	w.rows = tree();
	await step(10_000);
	await pass(10);
	const c = ask("c"), d = ask("d");
	assert.ok(c && d);
	assert.equal(ask("e"), undefined, "two sleepers, two lent slots");
	free(c);
	assert.ok(ask("e"));
	assert.equal(ask("f"), undefined);
});

test("whoever asks whether a command would wait counts the lent slot as free", async () => {
	const { w, table, ask, pass, step } = world();
	ask("hung");
	w.rows = tree();
	await step(10_000);
	assert.equal(full(table), true);
	await pass(10);
	assert.equal(full(table), false);
	ask("next");
	assert.equal(full(table), true);
});

test("only a holder that is known to do nothing sleeps: not one with a little work, short-lived programs, a wait for the CPU, no process seen, or a tree that cannot be read", async () => {
	const cases: Record<string, (w: ReturnType<typeof world>["w"], i: number) => void> = {
		"0.06 cores": (w, i) => { w.rows = tree(i * 0.6); },
		"one burst every 5 minutes": (w, i) => { w.rows = tree(Math.floor(i / 30) * 6); },
		"programs that live for less than a tick, seen running now and then": (w, i) => { w.rows = [...tree().slice(0, 2), P(1000 + i, 201, { cpu: 0.01, ...(i % 7 === 0 ? { running: true as const } : {}) })]; },
		"runnable at every look, but the machine gives it no CPU": (w) => { w.rows = tree(3, { running: true }); },
		"no process below it": (w) => { w.rows = [P(ME, 1)]; },
		"only a dead one": (w) => { w.rows = [P(ME, 1), P(201, ME, { zombie: true })]; },
	};
	for (const [what, each] of Object.entries(cases)) {
		const x = world();
		x.ask("busy");
		await x.pass(25, (i) => each(x.w, i));
		assert.deepEqual([x.asleep(), x.ask("next"), x.w.told], [[], undefined, []], what);
	}
	const poll = world(); // a wait that asks again every few seconds: a new program each time, none at work
	poll.ask("poll");
	await poll.pass(11, (i) => { poll.w.rows = [...tree().slice(0, 2), P(1000 + i, 201, { cpu: 0.01 })]; });
	assert.ok(poll.ask("next"), "a wait for the network or another computer needs no slot");
	poll.w.rows = [P(ME, 1)];
	await poll.step(10_000);
	assert.deepEqual(poll.asleep(), [], "its processes are gone: no longer known, said at that look");
	const seldom = world(); // caught running once: a hung program with a timer
	seldom.ask("timer");
	await seldom.pass(11, (i) => { seldom.w.rows = tree(3, i === 30 ? { running: true } : {}); });
	assert.ok(seldom.ask("next"));
});

test("a bash call's tree has the programs whose environment macOS hides: one at work keeps the call awake, and a tree of which nothing is known is not asleep", async () => {
	const a = world(), h = a.ask("bash", { tree: "marked" })!;
	const rows = (cpu: number) => [P(ME, 1, { cpu: 99 }), P(110, ME, { comm: "/bin/bash" }), P(111, 110), P(112, 110, { comm: "/usr/bin/make" }), P(113, 112, { comm: "/usr/bin/clang", cpu }), P(120, ME, { cpu })];
	a.w.marks.set(111, h.id); // node alone shows its mark
	await a.pass(12, (i) => { a.w.rows = rows(i * 8); });
	assert.deepEqual(a.asleep(), [], "clang works beside the idle node");
	assert.equal([...readSlotUse(a.w.base, a.w.t)!.values()][0]!.procs, 4, "the call's own shell and all below it, not the pi's other child");
	await a.pass(12, () => { a.w.rows = rows(600).map((p) => (p.pid === 120 ? { ...p, cpu: a.w.t / 1000 } : p)); });
	assert.equal(a.asleep().length, 1, "the pi's other child does not keep it awake");
	const b = world();
	b.ask("bash", { tree: "marked" });
	await b.pass(12, () => { b.w.rows = rows(1); });
	assert.deepEqual(b.asleep(), [], "no process carries its id");
	const c = world(), hc = c.ask("bash", { tree: "marked" })!;
	c.w.marks.set(111, hc.id);
	c.w.unread = true;
	await c.pass(12, () => { c.w.rows = rows(1); });
	assert.deepEqual([c.asleep(), c.ask("next")], [[], undefined], "the marks could not be read");
});

test("time the Mac slept does not count, neither with a clock that stops nor with one that runs on", async () => {
	for (const monoMs of [10_000, 50 * MIN]) {
		const { w, ask, pass, step, asleep } = world();
		ask("a");
		w.rows = tree();
		await step(10_000);
		await pass(5);
		await step(50 * MIN, monoMs);
		assert.deepEqual(asleep(), []);
		await pass(4.5);
		assert.deepEqual(asleep(), []);
		await pass(1);
		assert.deepEqual(asleep().map((x) => x.min), [10], "the minutes shown leave the sleep out too");
	}
});

test("a missing, stale or unreadable measurement lends nothing", async () => {
	const { w, ask, pass, step, table } = world();
	ask("hung");
	w.rows = tree();
	await step(10_000);
	await pass(10.5);
	const file = usageFileOf(w.base), good = readFileSync(file, "utf8"), lent = () => table().look().lent ?? 0;
	assert.equal(lent(), 1);
	const with_ = (over: (u: Record<string, unknown>) => unknown) => { const f = JSON.parse(good); f.holders = f.holders.map(over); return JSON.stringify(f); };
	for (const bad of ["{", "{}", JSON.stringify({ ...JSON.parse(good), at: w.t - 3 * MIN }), with_((u) => ({ ...u, asleep: true })), with_((u) => ({ ...u, asleep: { at: "x", lent: true } })), with_((u) => ({ ...u, asleep: { at: w.t, lent: "yes" } }))]) {
		writeFileSync(file, bad);
		assert.deepEqual([lent(), ask("next")], [0, undefined], bad.slice(0, 60));
	}
	rmSync(file);
	assert.deepEqual([lent(), ask("next")], [0, undefined], "no file");
});

test("a busy holder past twenty minutes warns its session and main once only under contention, without lending", async () => {
	const { w, table, ask, pass, step, restart } = world();
	ask("busy", { hears: ["s-busy", "s-main"] });
	let cpu = 0;
	const work = () => { w.rows = tree(++cpu); };
	work(); await step(10_000);
	const next = table().ticket({ session: "s-next", name: "next", label: "web next", class: "test", tier: "normal", head: "x", pid: ME });
	const contend = () => { work(); assert.equal(next.try().held, undefined); };
	await pass(19, contend);
	assert.equal(w.told.length, 0);
	next.leave();
	await pass(2, work);
	assert.equal(w.told.length, 0, "not without a waiter");
	const later = table().ticket({ session: "s-later", name: "later", label: "web later", class: "test", tier: "normal", head: "x", pid: ME });
	const wait = () => { work(); assert.equal(later.try().held, undefined); };
	await pass(1, wait);
	assert.deepEqual(w.told.map(x => x.to), ["s-busy", "s-main"]);
	assert.match(w.told[0]!.text, new RegExp(`pid ${ME}.*21 min.*1 waiting.*output`));
	restart();
	await pass(21, wait);
	assert.equal(w.told.length, 2);
	later.leave();
});

test("its session and its main hear of it once in a hold, while others wait, with its program and its processes; sb ends nothing", async () => {
	const { w, table, ask, pass, step, restart } = world();
	ask("hung", { hears: ["s-hung", "s-main"], matched: "vitest" });
	w.rows = tree();
	await step(10_000);
	await pass(12);
	assert.equal(w.told.length, 0, "nobody waits: nobody is told");
	const waits = table().ticket({ session: "s-next", name: "next", label: "web next", class: "test", tier: "normal", head: "x", pid: ME }), look = () => waits.try().held;
	ask("boss", { bypass: "boss", pid: OTHER }); // so the one who comes next waits
	assert.equal(look(), undefined);
	await step(10_000);
	assert.deepEqual(w.told.map((x) => x.to), ["s-hung", "s-main"]);
	const text = w.told[0]!.text;
	assert.match(text, /^capacity heavy-asleep · web hung \(hung\) has used no CPU for 12 min while it holds heavy slot 1 and others need one\. Its slot is lent/);
	assert.match(text, /\nProgram: vitest\n/);
	assert.match(text, new RegExp(`- pid 201 · sh · 0 s CPU\\n  - pid 202 · node · 3 s CPU\\n    - pid 203 · node`));
	assert.match(text, new RegExp(`held by pid ${ME}`));
	assert.match(text, /sb ends nothing/);
	await pass(3, () => look());
	restart();
	await pass(12, () => look());
	w.rows = tree(50);
	await step(10_000);
	await pass(12, () => look());
	assert.equal(w.told.length, 2, "not at the next tick, not after a restart of the server, not when it slept again");
	waits.leave();
});

test("who was not reached is tried again, who was is not told twice; a holder of an older sb names its session alone", async () => {
	const { w, table, ask, pass, step } = world();
	ask("hung", { hears: ["s-hung", "s-main"] });
	ask("tower", { bypass: "tower" }); // two on one slot, both asleep
	ask("boss", { bypass: "boss", pid: OTHER });
	ask("boss2", { bypass: "boss", pid: OTHER });
	const waits = table().ticket({ session: "s-next", name: "next", label: "web next", class: "test", tier: "normal", head: "x", pid: ME });
	waits.try();
	w.deaf.add("s-main");
	w.rows = tree();
	await step(10_000);
	await pass(12, () => void waits.try());
	const of = (name: string) => w.told.filter((x) => x.text.includes(`web ${name} `)).map((x) => x.to);
	assert.deepEqual(of("hung"), ["s-hung"]);
	w.deaf.clear();
	await pass(3, () => void waits.try());
	assert.deepEqual([of("hung"), of("tower")], [["s-hung", "s-main"], ["s-tower"]]);
	waits.leave();
});

test("the notice carries no command line, whatever form a secret has in it", async () => {
	const { w, table, ask, pass, step } = world();
	const heads = ["bash -c 'DB_PASSWORD=hunter2 npm test'", 'env "PGPASSWORD=hunter2" npm test', 'docker build --build-arg "NPM_TOKEN=hunter2" .', "npm test --user me:hunter2", "mysql -phunter2 x && npm test", "sshpass -p hunter2 npm test", "echo hunter2 | docker login && npm test"];
	for (const [i, head] of heads.entries()) ask(`h${i}`, { gate: true, matched: "npm test", head, bypass: "tower" }); // gates: none is lent, so the one below waits on
	w.rows = [P(ME, 1), P(201, ME, { comm: "npm test --token hunter2" })];
	const waits = table().ticket({ session: "s-next", name: "next", label: "web next", class: "test", tier: "normal", head: "x", pid: ME });
	await step(10_000);
	await pass(11, () => void waits.try());
	assert.equal(w.told.length, heads.length);
	for (const { text } of w.told) assert.deepEqual([/hunter2|Command/.test(text), /\nProgram: npm test\n/.test(text)], [false, true], text);
	waits.leave();
});

test("a process is named by its program's file, not by what it calls itself", { skip: process.platform === "win32" }, async () => {
	const kid = spawn(process.execPath, ["-e", "process.title = 'hunter2 --x'; console.log('set'); setInterval(() => {}, 1000)", "hunter2"], { stdio: ["ignore", "pipe", "ignore"] });
	cleanup.push(() => void kid.kill("SIGKILL"));
	await once(kid.stdout, "data");
	assert.deepEqual([...(await programNames([P(kid.pid!, ME, { uid: process.getuid!() })]))], [[kid.pid, basename(process.execPath)]]);
});

test("nobody waits any more: the next one runs on the lent slot, and no word goes out", async () => {
	const { w, ask, pass, step } = world();
	ask("hung");
	w.rows = tree();
	await step(10_000);
	await pass(12);
	assert.ok(ask("next", { pid: OTHER }));
	await pass(3);
	assert.deepEqual(w.told, []);
});

test("a session that cannot be reached is tried less and less often, and still hears", async () => {
	const { w, table, ask, pass, step } = world();
	ask("gate", { gate: true });
	const waits = table().ticket({ session: "s-next", name: "next", label: "web next", class: "test", tier: "normal", head: "x", pid: ME });
	w.deaf.add("s-gate");
	w.rows = tree();
	await step(10_000);
	await pass(130, () => void waits.try());
	assert.ok(w.asked >= 6 && w.asked <= 9, `${w.asked} tries in two hours`);
	w.deaf.clear();
	await pass(31, () => void waits.try());
	assert.deepEqual(w.told.map((x) => x.to), ["s-gate"]);
	waits.leave();
});

test("a program that works through a process outside the tree is never called asleep", async () => {
	for (const comm of ["docker", "/Applications/OrbStack.app/Contents/MacOS/xbin/docker", "/opt/jdk/bin/java", "/usr/local/share/dotnet/dotnet"]) {
		const { w, ask, pass, step, asleep } = world();
		ask("build");
		w.rows = [P(ME, 1), P(201, ME, { comm: "/bin/sh" }), P(202, 201, { comm, cpu: 1 })];
		await step(10_000);
		await pass(25);
		assert.deepEqual([asleep(), ask("next")], [[], undefined], comm);
		w.rows = tree(); // it ended, and what came after it hangs
		await pass(11);
		assert.ok(ask("next"), "counted from its end");
	}
});

test("a train gate's slot is not lent, and its sleep is told all the same", async () => {
	const { w, table, ask, pass, step, asleep } = world(), gate = ask("gate", { gate: true, label: "train web #4", tier: "high" })!;
	w.rows = tree();
	const waits = table().ticket({ session: "s-next", name: "next", label: "web next", class: "test", tier: "normal", head: "x", pid: ME });
	await step(10_000);
	await pass(12, () => assert.equal(waits.try().held, undefined));
	assert.deepEqual(asleep(), [{ id: gate.id, min: 12, lent: false }]);
	assert.deepEqual(w.told.map((x) => x.to), ["s-gate"]);
	assert.match(w.told[0]!.text, /train gate, so its slot is not lent/);
	assert.match(boardHeavy(w.base, w.t)[0]!, /asleep 12 min, slot not lent/);
	waits.leave();
});

test("heavy list, the board and the roster on the page say how long it sleeps and that its slot is lent", async () => {
	const { w, ask, pass, step } = world();
	ask("hung");
	w.rows = tree();
	await step(10_000);
	await pass(14);
	ask("next");
	assert.match(boardHeavy(w.base, w.t)[0]!, /^heavy 2\/1: web hung \(hung, 14 min awake, 0\.0 cores, 3 MB, 3 procs, asleep 14 min, slot lent\) · web next \(next, 0 min\)$/);
	const out: string[] = [];
	await runHeavy(["list"], { stateDir: w.base, env: {}, now: () => w.t, out: (t) => out.push(t), err: assert.fail });
	assert.match(out.join(""), /held 1: web hung .*asleep 14 min, slot lent/);
	const view = () => linesView([], () => ({ ...heavyLook(w.base, w.t), use: readSlotUse(w.base, w.t) })).heavy!.holders.map((h) => h.asleep), seen = view();
	assert.deepEqual([seen[0]?.lent, Math.floor((w.t - seen[0]!.since) / MIN), seen[1]], [true, 14, undefined]);
	await pass(2);
	assert.deepEqual(view(), seen, "a fact that stands still while time passes");
});

test("a monitor's wrapper names its session and its main too", { skip: process.platform === "win32" }, async () => {
	const { w } = world(), said: string[] = [], env = { ...process.env, SB_HEAVY_HELD: undefined, SB_TOP_SESSION: "s-main" };
	assert.equal(await runHeavy(["run", "--class", "test", "--tier", "normal", "--session", "s-worker", "--", "sh", "-c", `cat '${join(heavyDirOf(lockDirOf(w.base)), "1.lock")}' > '${join(w.base, "lock")}'`], { stateDir: w.base, env, signals: () => {}, threads: () => 0, out: (t) => said.push(t), err: (t) => said.push(t) }), 0, said.join(""));
	assert.deepEqual(JSON.parse(readFileSync(join(w.base, "lock"), "utf8")).hears, ["s-worker", "s-main"]);
});

test("a turn's program that runs on the slot of a sleeper is its one borrower", async () => {
	const { w, table, ask, pass, step, dir } = world(), idle = ask("idle")!;
	w.rows = tree();
	await step(10_000);
	const holder = () => table().look().holders[0]!, loan = table().borrow(holder())!;
	assert.deepEqual([loan.k, loan.id], [1, idle.id]);
	assert.equal(table().borrow(holder()), undefined, "one at a time");
	await pass(12);
	assert.equal(ask("next"), undefined, "its slot is in use by the turn's program");
	loan.release();
	assert.deepEqual(readdirSync(join(dir, "lent")), []);
	assert.ok(ask("next"), "free to lend again");
	assert.equal(table().borrow(holder()), undefined, "and then no turn's program runs on it either");
	// A borrower that was killed leaves its record: it counts for nothing once its process is gone.
	const x = world(), slept = x.ask("idle")!;
	x.w.rows = tree();
	mkdirSync(join(x.dir, "lent"));
	writeFileSync(join(x.dir, "lent", `${slept.id}.json`), JSON.stringify({ pid: 2 ** 22 + 12345 }));
	assert.ok(x.table().borrow(x.table().look().holders[0]!), "taken over");
});

test("the process table says which processes run or wait for the machine", () => {
	const row = (stat: string) => parsePs(`  202   201   200   501 ${stat}   123456 Wed Dec 30 10:00:00 2026    0:12.50 /usr/local/bin/node`)[0]!.running;
	assert.deepEqual(["R+", "Rs", "U", "Us+", "D", "Ds", "S+", "I", "T", "Z"].map(row), [true, true, true, true, true, true, undefined, undefined, undefined, undefined], "U on macOS and D on Linux: it waits for the disk or for memory");
});

test("a long holder that is a bash call is named as its session, whose pid nobody should end", async () => {
	const said: string[] = [], tell = asleepTell({ tell: async (_, text) => (said.push(text), true) });
	const holder = { v: 1 as const, id: "a", pid: 77, session: "s", name: "n", label: "web vitest", class: "test" as const, tier: "normal" as const, head: "x", since: "2026-12-31T00:00:00.000Z", k: 1 };
	for (const tree of ["marked", undefined] as const) await tell({ holder: { ...holder, ...(tree ? { tree } : {}) }, tree: [], asleepMs: 0, lent: false, long: { awakeMs: 21 * 60_000, waiting: 1 }, to: ["s"] });
	assert.match(said[0]!, /pi session, pid 77: ending that pid ends the session/); assert.match(said[1]!, /\(holder pid 77\)/);
});
