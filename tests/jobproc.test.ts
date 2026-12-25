import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createProcs, type Procs, type Tracked } from "../src/jobs/proc.ts";
import { until } from "./link/fakes.ts";

// One process lifecycle for both runners (jobs/proc.ts), on real processes: the record is marked before the spawn and gets the pid and then the start time; a look tells the process by pid and start
// time, or by its owner marker when the record lost its pid; a stop reaps the group (SIGTERM, then SIGKILL after the grace) and signals nothing when the pid is another process's now.

let root = "";
/** A look without the birth a Linux table adds to a ref (procs/proc.ts): these cases are about the pid and the start time. */
const looked = async (procs: Pick<Procs, "look">, recs: readonly Tracked[]) => (await procs.look(recs)).map((l) => (l.state === "live" ? { state: l.state, ref: { pid: l.ref.pid, started: l.ref.started } } : l));
const started: number[] = [];
beforeEach(() => void (root = mkdtempSync(join(process.env.SB_TEST_ROOT ?? tmpdir(), "psb-jobproc-")))); // inside the run's root: the kill guard lets its children be signalled
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
afterEach(async () => {
	const pids = started.splice(0);
	for (const pid of pids) try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ }
	await until(() => pids.every((pid) => !alive(pid)), 5000, "the test's processes gone");
	rmSync(root, { recursive: true, force: true });
});

function stubborn(owner: string, pipes = false) {
	const script = join(root, "stubborn.mjs"), ready = join(root, `${owner}.ready`);
	// It says it is ready once it ignores SIGTERM: a stop sent before that (a fast Linux runner) would end it by SIGTERM.
	writeFileSync(script, `import { writeFileSync } from "node:fs"; process.on("SIGTERM", () => {}); writeFileSync(process.argv[2], ""); setInterval(() => {}, 1000);\n`);
	const procs = createProcs(), marks: string[] = [], rec: Tracked = { owner };
	const child = procs.start({ file: process.execPath, args: [script, ready], cwd: root, env: { PATH: process.env.PATH }, pipes, owner }, {
		mark: () => void marks.push(`mark pid=${String(rec.pid)}`), pid: (pid) => void (rec.pid = pid), started: (t) => void (rec.started = t),
	});
	started.push(child.pid!);
	return { procs, child, rec, marks, ready: () => until(() => existsSync(ready), 5000, "the process ignoring SIGTERM") };
}

test("start marks the record before the spawn, then gives the pid and its start time; a look tells it by both, and a different start time reads as gone (review RV-F001)", async () => {
	const { procs, rec, marks } = stubborn("job-aaaaaaaa");
	assert.deepEqual(marks, ["mark pid=undefined"]);
	await until(() => rec.started !== undefined, 5000, "the start time");
	assert.deepEqual(await looked(procs, [rec]), [{ state: "live", ref: { pid: rec.pid, started: rec.started } }]);
	assert.deepEqual(await looked(procs, [{ ...rec, started: "Thu Jan  1 00:00:00 1970" }]), [{ state: "gone" }], "the pid now holds another process");
	await procs.stop({ pid: rec.pid!, started: "Thu Jan  1 00:00:00 1970" }, 100);
	assert.ok(alive(rec.pid!), "nothing is signalled when the start time differs");
});

test("a record that lost its pid finds its process by the owner marker; one no process carries is gone (review RV-F006)", async () => {
	const { procs, rec } = stubborn("job-bbbbbbbb");
	await until(() => rec.started !== undefined, 5000, "the start time");
	assert.deepEqual(await looked(procs, [{ owner: "job-bbbbbbbb" }, { owner: "job-cccccccc" }]), [{ state: "live", ref: { pid: rec.pid, started: rec.started } }, { state: "gone" }]);
	assert.deepEqual(await looked(procs, [{ pid: rec.pid, owner: "job-bbbbbbbb" }]), [{ state: "live", ref: { pid: rec.pid, started: rec.started } }], "a pid whose start time was never read is checked by its marker");
});

test("stop reaps the group: a process that ignores SIGTERM gets SIGKILL after the grace; stopChild does the same by the handle (review RV-F005)", async () => {
	const one = stubborn("job-dddddddd");
	await until(() => one.rec.started !== undefined, 5000, "the start time");
	await one.ready();
	await one.procs.stop({ pid: one.rec.pid!, started: one.rec.started! }, 200);
	await until(() => !alive(one.rec.pid!), 5000, "the SIGKILL after the grace");
	const two = stubborn("evidence-eeeeeeee", true);
	const exited = new Promise<string | null>((done) => two.child.once("exit", (_code, signal) => done(signal)));
	await two.ready();
	two.procs.stopChild(two.child, 200);
	assert.equal(await exited, "SIGKILL");
});

test("adoption by the owner marker picks job exec, the root carrier, not a program heavy run put in a group of its own (review RV2-F007)", async () => {
	const child = join(root, "child.mjs"), parent = join(root, "parent.mjs"), pidFile = join(root, "child.pid");
	writeFileSync(child, `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);\n`);
	writeFileSync(parent, `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs"; const c = spawn(process.execPath, [${JSON.stringify(child)}], { detached: true, stdio: "ignore" }); writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);\n`);
	const procs = createProcs(), rec: Tracked = { owner: "job-ffffffff" };
	const top = procs.start({ file: process.execPath, args: [parent], cwd: root, env: { PATH: process.env.PATH }, pipes: false, owner: "job-ffffffff" }, { mark: () => {}, pid: (p) => void (rec.pid = p), started: (t) => void (rec.started = t) });
	started.push(top.pid!);
	await until(() => { try { return readFileSync(pidFile, "utf8").length > 0; } catch { return false; } }, 5000, "the program's own group");
	const program = Number(readFileSync(pidFile, "utf8"));
	started.push(program);
	const [look] = await procs.look([{ owner: "job-ffffffff" }]);
	assert.equal(look!.state === "live" ? look!.ref.pid : undefined, top.pid);
});
