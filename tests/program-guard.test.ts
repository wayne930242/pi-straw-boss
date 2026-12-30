import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { beganOf, startOf } from "../src/startof.ts";
import { until } from "./server-world.ts";

// The guard of a turn's program (src/procs/program.ts) when `ps` fails or is cut off: real processes of this test, and a `ps` of its own first in the PATH.

const SKIP = process.platform === "win32" ? "process groups" : false, URL_OF = new URL("../src/procs/program.ts", import.meta.url).href;
const alive = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };
/** A `ps` that works for the first `good` calls, then does `bad`, and works again after call `until`; how often it was called. */
function brokenPs(good: number, bad: string, until = 9999) {
	const dir = mkdtempSync(join(process.env.SB_TEST_ROOT!, "guard-")), count = join(dir, "count"), file = join(dir, "ps");
	writeFileSync(file, `#!/bin/sh\necho x >> '${count}'\nn=$(wc -l < '${count}')\n{ [ $n -le ${good} ] || [ $n -gt ${until} ]; } && exec /bin/ps "$@"\n${bad}\n`);
	chmodSync(file, 0o755);
	return { dir, calls: () => (existsSync(count) ? readFileSync(count, "utf8").split("\n").length - 1 : 0) };
}
/** Leads a session of its own, and ends with the test. */
function leader(t: TestContext, script: string): ChildProcess & { pid: number } {
	const child = spawn("/bin/sh", ["-c", script], { detached: true, stdio: "ignore" });
	t.after(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ } });
	return child as ChildProcess & { pid: number };
}
/** A `turn run` that told its guard `known` and was killed; the guard's pid. */
async function killedWrapper(path: string, program: { pid: number; started?: string; birth?: string }, known: { pid: number; started?: string; birth?: string }[]): Promise<number> {
	const code = `const { guardProgram } = await import(${JSON.stringify(URL_OF)}); process.env.PATH = ${JSON.stringify(`${path}:${process.env.PATH}`)}; const g = guardProgram(${JSON.stringify(program)}); g.tell(${JSON.stringify(known)}); console.log(g.pid); setTimeout(() => process.kill(process.pid, "SIGKILL"), 300);`;
	const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
	let out = "";
	child.stdout.on("data", (x) => (out += x));
	await new Promise((done) => child.once("close", done));
	return Number(out);
}

test("a guard without ps leaves the program's old number alone once the wrapper knew the program to be gone, and ends the program while it did not (review 2, F002)", { skip: SKIP }, async (t) => {
	const ps = brokenPs(0, "exit 1"), stranger = leader(t, "sleep 30; :"), started = startOf(stranger.pid)!;
	const guard = await killedWrapper(ps.dir, { pid: stranger.pid, started: "Mon Jan  1 00:00:00 2024" }, [{ pid: 999_999, started }]);
	await until(() => !alive(guard), "the guard's end", 15_000);
	assert.ok(ps.calls() > 0 && stranger.exitCode === null && stranger.signalCode === null, "it got no signal");
	const own = await killedWrapper(ps.dir, { pid: stranger.pid, started }, [{ pid: stranger.pid, started }]);
	await until(() => stranger.signalCode === "SIGTERM", "the program's end", 15_000);
	await until(() => !alive(own), "the guard's end", 15_000);
});

for (const [what, bad] of [["fails", "exit 1"], ["is cut off", '/bin/ps "$@" | head -5; kill -9 $$'], ["is cut off and says nothing of it", '/bin/ps "$@" | head -5']] as const) {
	test(`a guard whose ps ${what} after its first look still ends all it had stopped (review 2, F002, F004)`, { skip: SKIP }, async (t) => {
		const ps = brokenPs(1, bad), inner = join(ps.dir, "inner"), termed = join(ps.dir, "termed");
		const program = leader(t, `perl -e 'setpgrp(0,0); exec @ARGV' sh -c 'trap "echo > ${termed}; exit" TERM; echo $$ > ${inner}; while :; do sleep 0.1; done'; :`);
		await until(() => existsSync(inner) && readFileSync(inner, "utf8").trim(), "the inner group");
		const pid = Number(readFileSync(inner, "utf8"));
		t.after(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } });
		const known = { pid: program.pid, ...beganOf(program.pid) }, guard = await killedWrapper(ps.dir, known, [known]);
		await until(() => !alive(pid) && !alive(guard), "the end of the inner group and of the guard", 15_000);
		assert.ok(ps.calls() > 1 && existsSync(termed), "it could clean up");
	});
}

test("a guard whose first looks all fail does not give up when the program itself has ended: it ends the inner group once a look succeeds (review 3, F002)", { skip: SKIP }, async (t) => {
	const ps = brokenPs(0, "exit 1", 3), inner = join(ps.dir, "inner");
	const program = leader(t, `perl -e 'setpgrp(0,0); exec @ARGV' sh -c 'echo $$ > ${inner}; while :; do sleep 0.1; done'; :`);
	await until(() => existsSync(inner) && readFileSync(inner, "utf8").trim(), "the inner group");
	const pid = Number(readFileSync(inner, "utf8")), known = [program.pid, pid].map((p) => ({ pid: p, ...beganOf(p) }));
	t.after(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } });
	const guard = await killedWrapper(ps.dir, known[0]!, known);
	await until(() => !alive(guard), "the guard's end", 15_000);
	assert.deepEqual([program.signalCode, alive(pid), ps.calls() > 3], ["SIGTERM", false, true]);
});
