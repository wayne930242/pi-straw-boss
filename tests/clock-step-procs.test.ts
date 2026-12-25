import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test, type TestContext } from "node:test";
import { createProcs as createJobProcs } from "../src/jobs/proc.ts";
import { birthOf } from "../src/procs/birth.ts";
import { openFamily } from "../src/procs/family.ts";
import { killSequence, type Signal } from "../src/procs/kill.ts";
import { guardSignal, KILLS_DIR, leftoverOwned, noteOwned } from "../src/procs/killguard.ts";
import { killSet, type Protect } from "../src/procs/killset.ts";
import { type Proc, refOf } from "../src/procs/proc.ts";
import { createProcs, protectedSet } from "../src/server/procs.ts";
import { procsReply } from "../src/server/procsops.ts";
import { consumeRefusals, TEST_ROOT } from "../src/server/testguard.ts";
import { startOf } from "../src/startof.ts";
import { fakeClock } from "./fake-clock.ts";
import { until } from "./server-world.ts";

// Processes that sb started, watches, or signals, on a Linux computer whose wall clock is corrected meanwhile (tests/clock-step.test.ts says what that does): the start time text of a live process is another one at
// each reading, its birth is the same. None is taken for gone, and none of another birth is signalled.

const text = (s: number) => `Fri Dec 25 12:20:${String(s).padStart(2, "0")} 2026`;
const P = (pid: number, ppid: number, birth: string | undefined, over: Partial<Proc> = {}): Proc => ({ pid, ppid, pgid: pid, uid: 501, started: text(10), ...(birth ? { birth } : {}), cpu: 0, comm: "/usr/bin/node", zombie: false, ...over });
const linux = { skip: process.platform === "linux" ? false : "the birth is read on Linux only" };

test("the kill sequence signals a target whose text stepped between the table and the probe, and none that has another birth now", async () => {
	for (const [name, now, want] of [["stepped", { started: text(12), birth: "b:1" }, [[-7, "SIGTERM"]]], ["reused, with the text of the one before", { started: text(10), birth: "b:9" }, []], ["gone", undefined, []]] as const) {
		const sent: [number, Signal][] = [], table = [P(7, 1, "b:1")];
		await killSequence(table.map(refOf), { read: async () => (sent.length ? [] : table), probe: () => now?.started, birth: () => now?.birth, signal: (target, signal) => void sent.push([target, signal]), sleep: async () => {}, self: 9000 });
		assert.deepEqual(sent, want, name);
	}
});

test("a program's family stays its own over steps; a pid with the same text and another birth is not of it", async () => {
	const clock = fakeClock(0), sent: string[] = [];
	let s = 10, rows = [P(100, 50, "b:1"), P(110, 100, "b:2"), P(120, 100, "b:3")];
	const read = async () => rows.map((p) => ({ ...p, started: text(s++) }));
	const family = openFamily({ pid: 100, started: text(9), birth: "b:1", held: () => false, now: clock.now, sleep: clock.sleep, read, answers: (g) => rows.some((p) => p.pgid === g), send(target, signal) { sent.push(`${signal} ${-target}`); if (signal === "SIGCONT") rows = rows.filter((p) => p.pgid !== -target); } });
	await family.look();
	assert.deepEqual(family.known().map((r) => [r.pid, r.birth]), [[100, "b:1"], [110, "b:2"], [120, "b:3"]]);
	rows = [P(110, 1, "b:2"), P(120, 1, "b:7")]; // the program ended; 110 stands under init, and 120 is another's now
	await family.look();
	assert.deepEqual(family.groups().map((g) => [g.pid, g.birth]), [[110, "b:2"]]);
	assert.equal(await family.end(1000), true);
	assert.deepEqual([...new Set(sent.map((x) => x.split(" ")[1]))], ["110"]);
});

/** A `ps` that tells every start time anew at each call, as after a step. */
function steppingPs() {
	const dir = mkdtempSync(join(process.env.SB_TEST_ROOT!, "step-")), count = join(dir, "count"), file = join(dir, "ps");
	writeFileSync(file, `#!/bin/sh\necho x >> '${count}'\nn=$(wc -l < '${count}')\n/bin/ps "$@" | sed "s/ 20[0-9][0-9]\\$/ $((3000 + n))/"\n`);
	chmodSync(file, 0o755);
	return { dir, calls: () => (existsSync(count) ? readFileSync(count, "utf8").split("\n").length - 1 : 0) };
}
function leader(t: TestContext, script: string): ChildProcess & { pid: number } {
	const child = spawn("/bin/sh", ["-c", script], { detached: true, stdio: "ignore" });
	t.after(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ } });
	return child as ChildProcess & { pid: number };
}
const alive = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };

test("the guard of a turn's program ends all of it when its wrapper is killed, though ps tells another start time at each look; a pid of another birth gets no signal", linux, async (t) => {
	const ps = steppingPs(), inner = join(ps.dir, "inner"), program = leader(t, `perl -e 'setpgrp(0,0); exec @ARGV' sh -c 'echo $$ > ${inner}; trap "" TERM; while :; do sleep 0.1; done'; :`), stranger = leader(t, "sleep 60; :");
	await until(() => existsSync(inner) && readFileSync(inner, "utf8").trim(), "the inner group");
	const pid = Number(readFileSync(inner, "utf8"));
	t.after(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } });
	const known = [program.pid, pid].map((p) => ({ pid: p, started: text(1), birth: birthOf(p)! })), other = { pid: stranger.pid, started: startOf(stranger.pid)!, birth: `${birthOf(stranger.pid)}0` };
	const url = new URL("../src/procs/program.ts", import.meta.url).href;
	const code = `const { guardProgram } = await import(${JSON.stringify(url)}); process.env.PATH = ${JSON.stringify(`${ps.dir}:${process.env.PATH}`)}; const g = guardProgram(${JSON.stringify(known[0])}); g.tell(${JSON.stringify([...known, other])}); console.log(g.pid); setTimeout(() => process.kill(process.pid, "SIGKILL"), 300);`;
	const wrapper = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
	let out = "";
	wrapper.stdout.on("data", (x) => (out += x));
	await new Promise((done) => wrapper.once("close", done));
	await until(() => !alive(Number(out)), "the guard's end", 20_000);
	assert.deepEqual([alive(pid), program.signalCode, ps.calls() > 3, stranger.exitCode, stranger.signalCode], [false, "SIGTERM", true, null, null]);
});

test("the kill guard of a test run knows a process it noted after a step, and refuses one of another birth", () => {
	const root = mkdtempSync(join(process.env.SB_TEST_ROOT!, "kills-")), proc = { NODE_TEST_CONTEXT: "child-v8", [TEST_ROOT]: root }, d = (s: number, birth: string) => ({ proc, argv: ["node", "--test"], startOf: () => text(s), birthOf: () => birth, cwdOf: () => root });
	assert.equal(noteOwned(4242, d(10, "b:1")), text(10));
	guardSignal(4242, "SIGTERM", d(12, "b:1"));
	assert.throws(() => guardSignal(4242, "SIGTERM", d(10, "b:9")), /another process now/);
	assert.equal(consumeRefusals(root).length, 1);
	assert.deepEqual([leftoverOwned(root, undefined, () => text(12), () => "b:1"), leftoverOwned(root, undefined, () => text(10), () => "b:9")], [[4242], []]);
	writeFileSync(join(root, KILLS_DIR, "4242"), `1\n${text(10)}\n`);
	assert.deepEqual(leftoverOwned(root, undefined, () => text(10), () => "b:9"), [4242], "a note without a birth goes by its text");
});

test("a job's process is live after a step and is stopped; one of another birth is gone, and gets no signal", async () => {
	let table = [P(7, 1, "b:1", { started: text(12) })];
	const reaped: number[][] = [], probes: unknown[] = [];
	const procs = createJobProcs({ table: async () => table, owners: async () => new Map(), reap: async (refs, over) => (reaped.push(refs.map((r) => r.pid)), probes.push([over!.probe!(7), over!.birth!(7)]), { termed: 1, killed: 0, skipped: 0, groups: 0, left: [] }) });
	const rec = { pid: 7, started: text(10), birth: "b:1", owner: "job-1" };
	assert.deepEqual(await procs.look([rec, { ...rec, birth: undefined }]), [{ state: "live", ref: { pid: 7, started: text(12), birth: "b:1" } }, { state: "gone" }]);
	await procs.stop(rec, 1);
	assert.deepEqual([reaped, probes], [[[7]], [[text(12), "b:1"]]]);
	table = [P(7, 1, "b:9", { started: text(10) })];
	assert.deepEqual(await procs.look([rec]), [{ state: "gone" }]);
	await procs.stop(rec, 1);
	assert.equal(reaped.length, 1);
});

const running: ChildProcess[] = [];
afterEach(async () => { for (const child of running.splice(0)) (process.kill(-child.pid!, "SIGKILL"), await new Promise((done) => child.once("exit", done))); });
test("the start of a job tells its record the birth beside the start time", linux, async () => {
	const rec: { started?: string; birth?: string | undefined } = {};
	const child = createJobProcs().start({ file: process.execPath, args: ["-e", "setTimeout(() => {}, 60000)"], cwd: process.env.SB_TEST_ROOT!, env: { PATH: process.env.PATH }, pipes: false, owner: "job-2" }, { mark() {}, pid() {}, started: (started, birth) => void Object.assign(rec, { started, birth }) });
	child.ref();
	running.push(child);
	await until(() => rec.started, "the start time");
	assert.equal(rec.birth, birthOf(child.pid!));
});

/** The owner registry on a table of its own, whose text steps when the test says so. */
function registry(table: Proc[], protect: Protect[] = []) {
	const dir = mkdtempSync(join(process.env.SB_TEST_ROOT!, "reg-")), w = { table, reaped: [] as number[][], marked: [] as number[], dir, /** The process table cannot be read. */ blind: false };
	const procs = createProcs({
		dir, now: fakeClock(Date.parse("2026-12-25T12:30:00Z")).now, log: () => {}, self: [9000], platform: "linux", read: async () => (w.blind ? undefined : w.table.map((p) => ({ ...p }))), startOf: (pid) => w.table.find((p) => p.pid === pid)?.started, birthOf: (pid) => w.table.find((p) => p.pid === pid)?.birth,
		cwds: async () => new Map([[300, { path: "/wt", removed: false }]]), markers: async (pids) => (w.marked.push(...pids), new Map()), protect: async () => protect, inode: () => "1", checkout: (path) => (path === "/wt" ? { kind: "linked", root: "/wt", gitdir: "/repo/.git/worktrees/wt" } : { kind: "none" }), real: (p) => p, exists: () => true, panes: async () => [], workspaces: async () => [],
		reap: async (refs) => (w.reaped.push(refs.map((r) => r.pid)), { termed: refs.length, killed: 0, skipped: 0, groups: 0, left: [] }),
	});
	return { w, procs, ask: (request: Record<string, unknown>) => procsReply(procs, request as never)! };
}

test("a worker's hello is taken though a step fell between its reading and the server's; another birth is refused for good, and an older worker, which says none, may ask again", async () => {
	const { procs, ask } = registry([P(100, 1, "b:1", { started: text(12) })]), hello = { cmd: "procs-hello", pid: 100, id: "w1", started: text(10) };
	assert.deepEqual([await ask({ ...hello, birth: "b:9" }).then((r) => [r.ok, r.refused])], [[false, true]]);
	assert.deepEqual(await ask({ ...hello, started: text(12), birth: "b:9" }).then((r) => [r.ok, r.refused]), [false, true], "the same text, another process");
	assert.deepEqual(await ask(hello).then((r) => [r.ok, r.refused]), [false, undefined], "its next hello reads the start time again");
	assert.equal((await ask({ ...hello, birth: "b:1" })).ok, true);
	assert.equal((await ask({ ...hello, birth: "b:1" })).ok, true, "a second one");
	assert.equal((await ask({ ...hello, id: "w2", started: text(12) })).ok, true, "an older worker whose text is still the same");
	assert.deepEqual(procs.list().filter((o) => o.live).map((o) => o.id), ["w1", "w2"]);
});

test("the bounded reap of a pane close takes its caller after a step, and refuses one of another birth or, without a birth, of another text", async () => {
	const { w, ask } = registry([P(100, 1, "b:1", { started: text(12) }), P(300, 1, "b:3")]), request = (caller: object) => ask({ cmd: "procs-reap-bounded", checkout: "/wt", caller });
	for (const caller of [{ pid: 100, started: text(12), birth: "b:9" }, { pid: 100, started: text(10) }]) assert.match(String((await request(caller)).error), /not in the process table with the start time it gave/);
	assert.deepEqual(w.reaped, []);
	assert.equal((await request({ pid: 100, started: text(10), birth: "b:1" })).ok, true);
	assert.deepEqual(w.reaped, [[300]]);
});

test("the sb server that a server.json with a birth names is spared after a step; a reused pid is not", async () => {
	const { w } = registry([]);
	mkdirSync(join(w.dir, "servers", "aa"), { recursive: true });
	writeFileSync(join(w.dir, "servers", "aa", "server.json"), JSON.stringify({ pid: 300, started: text(10), birth: "b:3" }));
	const targets = async (birth: string) => {
		const table = [P(300, 1, birth, { started: text(birth === "b:3" ? 12 : 10) })], protect = await protectedSet(table, { stateDir: w.dir, agentDir: w.dir, self: 9000 });
		return killSet({ owner: { id: "w1", pid: 100, started: text(10), roots: [], snapshot: table.map(refOf) }, live: [], table, places: new Map(), markers: new Map(), protect, reapers: [], self: [] }).targets.map((t) => t.proc.pid);
	};
	assert.deepEqual([await targets("b:3"), await targets("b:9")], [[], [300]]);
});

test("a hello from a process that the protected set names by its birth is refused after a step, and one that only has its pid is not", async () => {
	const at = (birth: string) => registry([P(100, 1, birth, { started: text(birth === "b:1" ? 12 : 10) })], [{ pid: 100, started: text(10), birth: "b:1", why: "server" }]).ask({ cmd: "procs-hello", pid: 100, id: "w1" });
	assert.match(String((await at("b:1")).error), /protected \(server\)/);
	assert.equal((await at("b:9")).ok, true);
});

test("the environment of a process is read once though its start time text steps, and again for another process with that text", async () => {
	const { w, procs, ask } = registry([P(100, 1, "b:1"), P(300, 1, "b:3")]);
	await ask({ cmd: "procs-hello", pid: 100, id: "w1" });
	const reap = async (birth: string, s: number) => {
		w.table = [P(100, 1, "b:1", { started: text(s) }), P(300, 1, birth, { started: text(s) })];
		w.marked.length = 0;
		await ask({ cmd: "procs-reap-bounded", checkout: "/wt", caller: { pid: 100, started: text(s), birth: "b:1" } });
		return w.marked.includes(300);
	};
	assert.deepEqual([await reap("b:3", 10), await reap("b:3", 12), await reap("b:9", 12)], [true, false, true]);
	assert.ok(procs.list().length > 0);
});

test("while the process table cannot be read, a hello after a step is still its worker's, and the live owner of an id keeps it; another birth is another process", async () => {
	const { w, procs, ask } = registry([P(100, 1, "b:1"), P(200, 1, "b:2")]), hello = { cmd: "procs-hello", pid: 100, id: "w1", started: text(10), birth: "b:1" };
	const said = (request: object) => ask({ ...hello, ...request }).then((r) => [r.ok, r.refused]), live = () => procs.list().filter((o) => o.live !== false).map((o) => [o.id, o.pid]);
	w.blind = true;
	assert.deepEqual(await said({}), [true, undefined]);
	w.table = [P(100, 1, "b:1", { started: text(12) }), P(200, 1, "b:2", { started: text(12) })];
	assert.deepEqual(await said({ pid: 200, started: text(12), birth: "b:2" }), [false, true], "the id is in use by a live process");
	assert.deepEqual(await said({}), [true, undefined], "its next one");
	assert.deepEqual(await said({ id: "w9" }), [true, undefined], "a first one, read before the step");
	assert.deepEqual(await said({ id: "w8", started: text(12), birth: "b:9" }), [false, true], "the same text, another process");
	assert.deepEqual(live(), [["w1", 100], ["w9", 100]]);
	w.table = [P(100, 1, "b:7"), P(200, 1, "b:2", { started: text(12) })];
	assert.deepEqual(await said({ pid: 200, birth: "b:2" }), [true, undefined], "the owner's pid is another process's now");
	assert.deepEqual(live().find(([id]) => id === "w1"), ["w1", 200]);
});
