import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commandEnv, createRunner, logLines, runShipExec, wordOf } from "../src/ship/run.ts";
import { until } from "./fakes.ts";
import { ShipWorld } from "./ship-world.ts";

// The wrapper of a ship lane's commands (docs/specs/2027-01-01-ship-registry.md, "Crash of the server"), with real processes.

const CLI = fileURLToPath(new URL("../src/server/cli.ts", import.meta.url)), ID = "web-0123abcd", RUN = "r0123456789ab";
const place = () => { const dir = mkdtempSync(join(tmpdir(), "ship-run-")), registry = join(dir, "ship", ID); mkdirSync(join(registry, "runs", RUN), { recursive: true }); return { dir, registry, run: join(registry, "runs", RUN) }; };
const exec = async (command: string, o: { limitMs?: number; waits?: (dir: string) => Promise<boolean>; signals?: (leave: () => void) => void } = {}) => {
	const at = place();
	writeFileSync(join(at.run, "command.json"), JSON.stringify({ command, cwd: at.dir, limitMs: o.limitMs ?? 60_000 }));
	const code = await runShipExec(["exec", "--id", `${ID}/${RUN}`], { stateDir: at.dir, env: process.env, err: () => {}, lookMs: 20, signals: o.signals ?? (() => {}), waits: async () => (o.waits ? o.waits(at.dir) : false) });
	return { ...at, code, exit: JSON.parse(readFileSync(join(at.run, "exit.json"), "utf8")) as { code: number | null; late?: true; stopped?: true }, log: logLines(at.registry, RUN) };
};

test("the wrapper keeps the log and says how the command ended", async () => {
	const { exit, log, registry } = await exec("echo one; echo '✖ two is wrong' >&2; echo three; exit 7");
	assert.equal(exit.code, 7);
	assert.deepEqual([...log].sort(), ["one", "three", "✖ two is wrong"].sort());
	assert.equal(wordOf(registry, RUN, true), "✖ two is wrong");
});
test("a test that passed is not the reason, though it is named after an error", async () => {
	for (const [passed, failed] of [["test parse::returns_error ... ok", "test save::keeps ... FAILED"], ["t.py::test_raises_value_error PASSED", "t.py::test_save FAILED"], ["=== RUN   TestReturnsError", "--- FAIL: TestSave"], ["✔ throws ValidationError on an empty name", "✖ saves the file"]]) {
		const { registry } = await exec(`echo "${passed}"; echo "${failed}"; exit 1`);
		assert.equal(wordOf(registry, RUN, true), failed);
	}
});
test("a program that broke off gives its error as the reason, not its last line", async () => {
	for (const word of ["TypeError: x is not a function", "ModuleNotFoundError: No module named 'x'", "java.lang.NullPointerException"]) {
		const { registry } = await exec(`echo start; echo "${word}"; echo 'Node.js v24.22.1'; exit 1`);
		assert.equal(wordOf(registry, RUN, true), word);
	}
});
test("a command over its limit is ended with all it started, and time in a line does not count", async () => {
	const { exit, log } = await exec("sleep 60 & wait", { limitMs: 60 });
	assert.equal(exit.late, true);
	assert.match(log.at(-1)!, /^sb: stopped after \d+ minutes, the limit$/);
	let looks = 0;
	const waited = await exec("while [ ! -e go ]; do sleep 0.05; done", { limitMs: 60, waits: async (dir) => { if (++looks === 10) writeFileSync(join(dir, "go"), ""); return true; } });
	assert.deepEqual([waited.exit.code, waited.exit.late], [0, undefined]);
	assert.ok(looks >= 10);
});

test("a command that hears no signal is told of its limit once", async () => {
	const { exit, log } = await exec("trap '' TERM; i=0; while [ $i -lt 10 ]; do sleep 0.1; i=$((i + 1)); done", { limitMs: 60 });
	assert.deepEqual([exit.late, log.filter((l) => /^sb: stopped after/.test(l)).length], [true, 1]);
});

const lives = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
for (const heavy of [undefined, "ship web: gate"]) test(`a command ends with its shell: what it left running is ended, and holds nothing up${heavy ? ", in a heavy slot too" : ""}`, async () => {
	const { dir } = place(), env = { ...process.env, PI_CODING_AGENT_DIR: join(dir, "agent") }, home = join(dir, "agent", "straw-boss", "ship", ID), runner = createRunner({ dir: home, id: ID, cli: CLI, ended() {} });
	runner.start(RUN, { command: "(sleep 30 && touch slept) & echo $!; exit 0", cwd: dir, limitMs: 60_000, ...(heavy ? { heavy } : {}) }, env);
	await until(() => runner.exit(RUN) !== undefined, "its end", 50_000);
	const left = Number(logLines(home, RUN).find((l) => /^\d+$/.test(l)));
	assert.ok(left > 1);
	assert.deepEqual([runner.exit(RUN)!.code, runner.exit(RUN)!.late, existsSync(join(dir, "slept")), lives(left)], [0, undefined, false, false]);
	await until(async () => (await runner.look(RUN)) === "gone", "the wrapper's own end", 20_000);
});
test("a server that went into a group of its own is not ended, but the run does not wait for it", async () => {
	const server = `const c = require("node:child_process").spawn("sleep", ["30"], { detached: true, stdio: "inherit" }); console.log(c.pid); c.unref();`, { exit, log } = await exec(`'${process.execPath}' -e '${server}'`), pid = Number(log[0]);
	assert.deepEqual([exit.code, lives(pid)], [0, true]);
	process.kill(pid, "SIGKILL");
});

test("a command that is told to end says so", async () => {
	let leave = () => {};
	const run = exec("echo up; sleep 60 & wait", { signals: (f) => { leave = f; } });
	leave();
	assert.equal((await run).exit.stopped, true);
});

test("a run outlives the server that started it, and the next one reads how it ended", async () => {
	const { dir } = place(), env = { ...process.env, PI_CODING_AGENT_DIR: join(dir, "agent") }, home = join(dir, "agent", "straw-boss", "ship", ID);
	mkdirSync(home, { recursive: true });
	const script = `import { createRunner } from ${JSON.stringify(new URL("../src/ship/run.ts", import.meta.url).href)}; createRunner({ dir: ${JSON.stringify(home)}, id: ${JSON.stringify(ID)}, cli: ${JSON.stringify(CLI)}, ended() {} }).start(${JSON.stringify(RUN)}, { command: "while [ ! -e go ]; do sleep 0.1; done; echo done; exit 3", cwd: ${JSON.stringify(dir)}, limitMs: 60000 }, process.env); setTimeout(() => process.exit(0), 1500);`;
	assert.equal(spawnSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" }).status, 0);
	const next = createRunner({ dir: home, id: ID, cli: CLI, ended() {} });
	assert.equal(next.exit(RUN), undefined);
	assert.equal(await next.look(RUN), "live");
	writeFileSync(join(dir, "go"), "");
	await until(() => next.exit(RUN) !== undefined, "the exit", 20_000);
	assert.equal(next.exit(RUN)!.code, 3);
	assert.deepEqual(logLines(home, RUN), ["done"]);
});

test("a run that is stopped says so", async () => {
	const { dir } = place(), env = { ...process.env, PI_CODING_AGENT_DIR: join(dir, "agent") }, home = join(dir, "agent", "straw-boss", "ship", ID), runner = createRunner({ dir: home, id: ID, cli: CLI, ended() {} });
	runner.start(RUN, { command: "echo up; sleep 60", cwd: dir, limitMs: 60_000 }, env);
	await until(() => logLines(home, RUN).includes("up"), "the run", 20_000);
	assert.equal(await runner.look(RUN), "live");
	await runner.stop(RUN);
	await until(() => runner.exit(RUN) !== undefined, "its end", 20_000);
	assert.equal(runner.exit(RUN)!.stopped, true);
});

for (const heavy of [undefined, "ship web: gate"]) test(`a command whose wrapper was killed is ended before its run counts as gone${heavy ? ", in a heavy slot too" : ""}`, async () => {
	const { dir } = place(), env = { ...process.env, PI_CODING_AGENT_DIR: join(dir, "agent") }, home = join(dir, "agent", "straw-boss", "ship", ID), runner = createRunner({ dir: home, id: ID, cli: CLI, ended() {} });
	runner.start(RUN, { command: "echo $$; sleep 60; true", cwd: dir, limitMs: 60_000, ...(heavy ? { heavy } : {}) }, env);
	await until(() => logLines(home, RUN).some((l) => /^\d+$/.test(l)), "the run", 30_000);
	const command = Number(logLines(home, RUN).find((l) => /^\d+$/.test(l))), runs = () => { try { process.kill(command, 0); return true; } catch { return false; } };
	process.kill(-(JSON.parse(readFileSync(join(home, "runs", RUN, "proc.json"), "utf8")) as { pid: number }).pid, "SIGKILL");
	assert.ok(runs());
	await until(async () => (await runner.look(RUN)) === "gone", "it is gone", 30_000);
	assert.deepEqual([runs(), runner.exit(RUN)], [false, undefined]);
});

test("a gate whose heavy run was killed is ended before its run is over, and no exit code is made up for it", async () => {
	const { dir } = place(), env = { ...process.env, PI_CODING_AGENT_DIR: join(dir, "agent") }, home = join(dir, "agent", "straw-boss", "ship", ID), runner = createRunner({ dir: home, id: ID, cli: CLI, ended() {} });
	runner.start(RUN, { command: "echo $$; sleep 60; true", cwd: dir, limitMs: 60_000, heavy: "ship web: gate" }, env);
	const file = (name: string) => { try { return JSON.parse(readFileSync(join(home, "runs", RUN, name), "utf8")) as { pid?: number }; } catch { return {}; } };
	await until(() => logLines(home, RUN).some((l) => /^\d+$/.test(l)) && file("slot.json").pid !== undefined, "the gate", 30_000);
	const gate = Number(logLines(home, RUN).find((l) => /^\d+$/.test(l)));
	process.kill(file("child.json").pid!, "SIGKILL");
	await until(() => runner.exit(RUN) !== undefined, "its end", 30_000);
	assert.deepEqual([runner.exit(RUN)!.code, lives(gate)], [null, false]);
	await until(async () => (await runner.look(RUN)) === "gone", "the wrapper's own end", 20_000);
});

test("a gate whose wrapper and heavy run were both killed is ended before its run counts as gone", async () => {
	const { dir } = place(), env = { ...process.env, PI_CODING_AGENT_DIR: join(dir, "agent") }, home = join(dir, "agent", "straw-boss", "ship", ID), runner = createRunner({ dir: home, id: ID, cli: CLI, ended() {} });
	runner.start(RUN, { command: "echo $$; sleep 60; true", cwd: dir, limitMs: 60_000, heavy: "ship web: gate" }, env);
	const pid = (name: string) => { try { return (JSON.parse(readFileSync(join(home, "runs", RUN, name), "utf8")) as { pid?: number }).pid; } catch { return undefined; } };
	await until(() => logLines(home, RUN).some((l) => /^\d+$/.test(l)) && pid("slot.json") !== undefined, "the gate", 30_000);
	const gate = pid("slot.json")!;
	for (const name of ["proc.json", "child.json"]) process.kill(pid(name)!, "SIGKILL");
	assert.ok(lives(gate));
	await until(async () => (await runner.look(RUN)) === "gone", "it is gone", 30_000);
	assert.deepEqual([lives(gate), runner.exit(RUN)], [false, undefined]);
});

test("a command leaves no MSBuild nodes for others to build on, unless the environment says otherwise", () => {
	assert.deepEqual([commandEnv({}).MSBUILDDISABLENODEREUSE, commandEnv({ MSBUILDDISABLENODEREUSE: "0" }).MSBUILDDISABLENODEREUSE], ["1", "0"]);
});

test("a reviewed branch is merged through the real wrapper and a heavy slot, while the server is killed in the middle of the gate", async () => {
	const w = new ShipWorld({ real: true, ship: { gate: ["test -e a.txt", 'echo tests; while [ ! -e "$HOME/go" ]; do sleep 0.1; done; test "$(cat a.txt)" = two'] } });
	try {
		await w.on();
		const { reply } = await w.entry("fix/a", { "a.txt": "two\n" }), looks = async (check: () => boolean) => { await w.ship.look(); return check(); };
		assert.ok(reply.ok);
		const gate = () => Object.values(w.state.runs).find((r) => r.kind === "gate" && r.step.startsWith("echo tests"));
		await until(() => looks(() => gate() !== undefined), "the gate", 40_000);
		await until(() => logLines(w.home, gate()!.run).includes("tests"), "its first line", 40_000);
		w.restart();
		await w.ship.look();
		assert.equal(gate()!.end, undefined);
		writeFileSync(join(w.dir, "go"), "");
		await until(() => looks(() => w.state.versions.length === 1), "the merge", 40_000);
		assert.equal(w.kinds(), "on verdict ready run:guard end:ok join round run:gate end:ok run:gate end:ok merged");
		assert.equal(w.tip(), w.state.versions[0]!.commit);
	} finally { w.close(); }
});
