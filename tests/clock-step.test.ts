import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { KillReport } from "../src/procs/kill.ts";
import { readTable, type Ref } from "../src/procs/table.ts";
import { runs } from "../src/remote.ts";
import { CarRegistration } from "../src/server/carregistration.ts";
import { readProcs } from "../src/server/lineage.ts";
import { createProcs } from "../src/server/procs.ts";
import { createCarClient } from "../src/traincar.ts";
import { readRecord as readRecordFile, writeRecordFile } from "../src/handover.ts";
import { readRun as readJob, runFile, writeRun as writeJob } from "../src/jobs/ledger.ts";
import { fileOf, holderAlive, slotOf, takeLock as takeServerLock, writeRecord } from "../src/server/record.ts";
import { readRun, writeRun } from "../src/server/towerrunstore.ts";
import { takeLock } from "../src/server/trainlock.ts";
import { writerAlive } from "../src/server/traingate.ts";
import { startedLater, startOf } from "../src/startof.ts";
import { until } from "./server-world.ts";

// The system clock of a Linux machine is set while sb runs. `ps -o lstart` counts from the boot time by the wall clock, so its text changes for every running process; the ticks and the boot id do not.
// The clock itself is not touched here: the `ps` first in the PATH is the real one, and once `step()` was called it prints every start in another year, as after a (large) step.

const SKIP = process.platform === "linux" ? false : "the start of a process moves with the clock on Linux only";
const PS = SKIP ? "" : execFileSync("/bin/sh", ["-c", "command -v ps"], { encoding: "utf8" }).trim();
/** What an sb from before this wrote as the start of `pid`. */
const lstart = (pid: number) => execFileSync(PS, ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }).trim();

function steppedPs(t: TestContext) {
	const dir = mkdtempSync(join(process.env.SB_TEST_ROOT!, "clock-")), mark = join(dir, "stepped"), before = process.env.PATH;
	writeFileSync(join(dir, "ps"), `#!/bin/sh\n[ -e '${mark}' ] || exec '${PS}' "$@"\n'${PS}' "$@" | sed -E 's/([0-9]{2}:[0-9]{2}:[0-9]{2}) 2[0-9]{3}/\\1 2099/'\n`);
	chmodSync(join(dir, "ps"), 0o755);
	process.env.PATH = `${dir}:${before}`;
	t.after(() => { process.env.PATH = before; });
	return { dir, step: () => writeFileSync(mark, "") };
}
function child(t: TestContext, script = "sleep 60; :"): ChildProcess & { pid: number } {
	const c = spawn("/bin/sh", ["-c", script], { detached: true, stdio: "ignore" });
	t.after(() => { try { process.kill(-c.pid!, "SIGKILL"); } catch { /* gone */ } });
	return c as ChildProcess & { pid: number };
}

test("a process keeps its start when the clock is set, and both process tables say the text startOf says", { skip: SKIP }, async (t) => {
	const clock = steppedPs(t), pid = child(t).pid, started = startOf(pid);
	assert.ok(started);
	clock.step();
	assert.match(execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }), /2099/, "the stand-in is the ps that runs");
	assert.equal(startOf(pid), started);
	assert.equal(await startedLater(pid), started);
	assert.equal((await readTable())!.find((p) => p.pid === pid)?.started, started, "the owner registry's table");
	assert.equal((await readProcs()("abc"))!.find((p) => p.pid === pid)?.started, started, "the table of the tower runs");
});

/** The owner registry on the real table, with a reap that only writes down what it was asked to end. */
function registry(dir: string) {
	const reaped: Ref[][] = [], ended: unknown[] = [];
	const procs = createProcs({
		dir, now: Date.now, log: (event, facts) => void (event === "procs-owner-ended" && ended.push(facts)), cwds: async () => new Map(), markers: async () => new Map(),
		reap: async (refs): Promise<KillReport> => (reaped.push([...refs]), { termed: refs.length, killed: 0, skipped: 0, groups: 0, left: [] }),
	});
	return { procs, reaped, ended };
}

test("the owner registry keeps a live owner when the clock is set, and what it started is not ended", { skip: SKIP }, async (t) => {
	const clock = steppedPs(t), { procs, reaped, ended } = registry(clock.dir), pi = spawnNode(t);
	await procs.hello({ pid: pi, started: startOf(pi)!, id: "w1" });
	await procs.tick();
	clock.step();
	await procs.tick();
	await procs.settled();
	assert.deepEqual([ended, reaped, procs.list().map((o) => [o.id, o.live])], [[], [], [["w1", true]]]);
});
/** A process that is no shell (a shell's hello is refused). */
function spawnNode(t: TestContext): number {
	const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e6)"], { detached: true, stdio: "ignore" });
	t.after(() => { try { process.kill(-c.pid!, "SIGKILL"); } catch { /* gone */ } });
	return c.pid!;
}

test("records of an sb that wrote lstart stand after the update: the registry keeps the owner and what it had adopted, by the new text from its first tick", { skip: SKIP }, async (t) => {
	const clock = steppedPs(t), pi = spawnNode(t), adopted = child(t).pid, file = join(clock.dir, "procs", "owners.json");
	mkdirSync(join(clock.dir, "procs"));
	writeFileSync(file, JSON.stringify({ v: 1, owners: [{ id: "w1", pid: pi, started: lstart(pi), roots: [], snapshot: [{ pid: adopted, started: lstart(adopted) }], helloAt: 1, seenAt: 1 }] }));
	const { procs, reaped, ended } = registry(clock.dir);
	await procs.start();
	assert.deepEqual([ended, procs.list().map((o) => [o.id, o.live, o.started, o.snapshot])], [[], [["w1", true, startOf(pi), 1]]]);
	procs.flush();
	const kept = JSON.parse(readFileSync(file, "utf8")).owners[0];
	assert.deepEqual([kept.started, kept.start, kept.snapshot], [lstart(pi), { ticks: startOf(pi), lstart: lstart(pi) }, [{ pid: adopted, started: lstart(adopted), start: { ticks: startOf(adopted), lstart: lstart(adopted) } }]], "an older sb finds the text it knows, the ticks stand beside it");
	clock.step();
	await procs.tick();
	assert.deepEqual([ended, reaped], [[], []], "and the clock may be set now");
	const again = registry(clock.dir);
	await again.procs.start();
	assert.deepEqual([again.ended, again.reaped, again.procs.list().map((o) => o.started)], [[], [], [startOf(pi)]], "also for a server that starts after the step: it goes by the ticks of the file");
	// A session that still runs the older code says hello with its older text.
	const older = spawnNode(t);
	await procs.hello({ pid: older, started: lstart(older), id: "w2" });
	assert.equal(procs.list().find((o) => o.id === "w2")?.started, startOf(older));
	await assert.rejects(procs.hello({ pid: older, started: "Mon Nov  3 08:00:00 2025", id: "w3" }), /not a process of this account with that start time/);
});

test("the records that hold an lstart text stand after the update: a server lock and a GUI entry of a live process; one of another start does not", { skip: SKIP }, () => {
	const info = { pid: process.pid, by: "x", since: new Date().toISOString() }, other = "Mon Nov  3 08:00:00 2025";
	assert.deepEqual([lstart(process.pid), other].map((started) => holderAlive({ ...info, started } as never)), [true, false]);
	assert.deepEqual([lstart(process.pid), other].map((started) => runs({ pid: process.pid, started }, Date.now())), [true, false]);
	assert.equal(runs({ pid: process.pid }, Date.now()), true, "an entry without a start: the process did not start after the file was written");
	assert.equal(runs({ pid: process.pid }, Date.now() - 86_400_000 * 3650), false, "and here it did");
});

test("train_car: a session that registered before the clock was set, by the new or the older text, is still the process that registered", { skip: SKIP }, async (t) => {
	const clock = steppedPs(t), look = { name: "main", pane: "p1", foreground: [process.pid], role: "main" };
	for (const started of [startOf(process.pid)!, lstart(process.pid)]) {
		const cars = new CarRegistration({ now: Date.now, look: async () => look, startOf } as never, 0, (() => undefined) as never);
		const { secret } = await cars.register({ session: "s1", pid: process.pid, started, pane: "p1" });
		clock.step();
		assert.equal((await cars.who(secret)).setter.session, "s1");
	}
});

test("a train's writer still runs after the clock was set forward: its board keeps the time by the clock of before", { skip: SKIP }, () => {
	const ticks = startOf(process.pid)!, now = Date.parse(`${lstart(process.pid)} UTC`), wrote = (ago: number) => ({ session: "s", pid: process.pid, started: new Date(now - ago).toISOString() });
	assert.equal(writerAlive(wrote(5000), () => ticks), true, "a step of 5 s");
	assert.equal(writerAlive(wrote(600_000), () => ticks), false, "a process that started ten minutes later has the pid now");
});

test("the guard of a turn's program knows the program and what it started after the clock was set, and ends them when the wrapper dies", { skip: SKIP }, async (t) => {
	const clock = steppedPs(t), inner = join(clock.dir, "inner");
	// The inner process leads a group of its own, so only the walk of the table finds it.
	const program = child(t, `'${process.execPath}' -e 'require("node:child_process").spawn("/bin/sh", ["-c", "echo $$ > ${inner}; while :; do sleep 0.1; done"], { detached: true, stdio: "ignore" }); setInterval(() => {}, 1e6)'; :`);
	await until(() => existsSync(inner) && readFileSync(inner, "utf8").trim(), "the inner group");
	const pid = Number(readFileSync(inner, "utf8")), known = [{ pid: program.pid, started: startOf(program.pid)! }], runsNow = () => { try { return process.kill(pid, 0); } catch { return false; } };
	t.after(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } });
	clock.step();
	const code = `const { guardProgram } = await import(${JSON.stringify(new URL("../src/procs/program.ts", import.meta.url).href)}); const g = guardProgram(${JSON.stringify(known[0])}); g.tell(${JSON.stringify(known)}); setTimeout(() => process.kill(process.pid, "SIGKILL"), 300);`;
	await new Promise((done) => spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "inherit"] }).once("close", done));
	await until(() => !runsNow() && program.signalCode !== null, "the end of the program and of what it started", 15_000);
});

test("an older sb beside this one: the lock file and the words to the server say the lstart it compares, and the lock still stands after a step", { skip: SKIP }, async (t) => {
	const clock = steppedPs(t), dir = join(clock.dir, "locks"), who = { train: "t1", step: 1 }, own = lstart(process.pid);
	const taken = takeLock(dir, "box", who);
	assert.ok(taken.ok);
	const body = JSON.parse(readFileSync(join(dir, "box.lock"), "utf8"));
	assert.deepEqual([body.started, body.start], [own, { ticks: startOf(process.pid), lstart: own }]);
	const asked: Record<string, unknown>[] = [], cars = createCarClient({ session: () => "s1", pane: () => "p1", held: new Map(), call: async (request: Record<string, unknown>) => (asked.push(request), { ok: true, secret: "x", cars: [] }) } as never);
	await cars.ensure();
	assert.equal(asked[0]?.started, own, "cars-register");
	clock.step();
	const stale = "Mon Nov  3 08:00:00 2025";
	writeFileSync(join(dir, "box.lock"), JSON.stringify({ ...body, started: stale, start: { ...body.start, lstart: stale } })); // the lstart of before the step, which this process no longer has
	const other = takeLock(dir, "box", { ...who, train: "t2" });
	assert.deepEqual([other.ok, !other.ok && other.why], [false, "held"]);
	taken.release();
});

test("every record an older sb reads names the process by the lstart it compares: jobs, tower runs, the server and its lock, the GUI, link, trust and fork files", { skip: SKIP }, async (t) => {
	const root = mkdtempSync(join(process.env.SB_TEST_ROOT!, "older-")), now = startOf(process.pid)!, own = lstart(process.pid);
	const raw = (file: string) => JSON.parse(readFileSync(file, "utf8")) as { started?: string; start?: unknown }, both = { started: own, start: { ticks: now, lstart: own } };
	const said = (file: string) => ((r) => ({ started: r.started, start: r.start }))(raw(file));
	const id = "0123456789abcdef0123456789abcdef";
	writeJob(root, { v: 1, id, state: "running", pid: process.pid, started: now } as never);
	assert.deepEqual([said(runFile(root, id)), readJob(root, id)?.started], [both, now], "a job");
	const slot = slotOf(root, { HERDR_SOCKET_PATH: join(root, "herdr.sock") });
	mkdirSync(slot.dir, { recursive: true });
	writeRun(slot, { id: "r1", workspace: "wA", kind: "local", startedAt: new Date().toISOString(), events: [], pid: process.pid, started: now } as never);
	assert.equal(readRun(slot, "wA", "r1")?.started, now, "a tower run");
	writeRecord(slot, { pid: process.pid, started: now } as never);
	assert.deepEqual(said(fileOf(slot, "record")), both, "server.json");
	const lock = await takeServerLock(slot, "test");
	assert.deepEqual(said(fileOf(slot, "lock")), both, "server.lock");
	lock.release();
	assert.equal(existsSync(fileOf(slot, "lock")), false);
	writeRecordFile(root, { pid: process.pid, started: now } as never);
	assert.deepEqual([said(join(root, "gui.json")), readRecordFile(root)?.started], [both, now], "gui.json");
});
