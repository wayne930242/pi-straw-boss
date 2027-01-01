import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { constants } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { birthOf } from "../src/procs/birth.ts";
import { heavyOf } from "../src/heavy.ts";
import { openTable, slotsInForce } from "../src/heavyslots.ts";
import { type Entry, type Line, lineOf } from "../src/lines.ts";
import { pause as pauseLine, stop as stopTurn } from "../src/lineops.ts";
import { ownTodo, SESSION_PID, SESSION_PROJECT, TURN_BOSS, TURN_TODO, turnMark } from "../src/turnmark.ts";
import { sendSignal } from "../src/procs/kill.ts";
import { run } from "../src/server/cli.ts";
import { parseTurn } from "../src/server/turnargs.ts";
import { farBack, runTurn, type TurnIo } from "../src/server/turncli.ts";
import { sleep, until } from "./server-world.ts";

// `cli.mjs turn run` with real programs (small `sh` scripts) on the real clock; the table's rules are in tests/lines.test.ts.

const SKIP = process.platform === "win32" ? "process groups" : false, fast = (ms: number) => sleep(Math.min(ms, 20));
/** The test guard asks for each group by its leader, which the SIGTERM before a SIGCONT may have ended: the SIGCONT goes where that SIGTERM was let through. */
const guardedSend: TurnIo["send"] = (target, signal) => void (signal === "SIGCONT" ? process.kill(target, signal) : sendSignal(target, signal as "SIGTERM"));
const CLEAN = ["SB_HEAVY_HELD", "SB_HEAVY_ID", "SB_HEAVY_SLOT_FILE", "SB_TIER", "SB_TODO", "SB_TURN_HELD", SESSION_PID, SESSION_PROJECT, TURN_BOSS, TURN_TODO, "PI_SUBAGENT_ID", "PI_SUBAGENT_NAME", "PI_INTERCOM_SESSION_ID", "PI_SESSION_ID"];
function world(t: TestContext) {
	const base = mkdtempSync(join(process.env.SB_TEST_ROOT!, "turn-")), state = join(base, "state");
	mkdirSync(state);
	const ends: (() => void)[] = []; // before the folder goes: it names what still runs
	t.after(() => { for (const end of ends) end(); rmSync(base, { recursive: true, force: true }); });
	const env: NodeJS.ProcessEnv = { ...process.env, ...Object.fromEntries(CLEAN.map((k) => [k, undefined])) };
	const table = openTable({ dir: join(base, "heavy"), slots: () => ({ total: 1, inForce: slotsInForce(1, "green"), level: "green", rowAt: Date.now() }) }); // the heavy slots of this test: one
	return {
		base, ends, table, env, line: (name = "box2"): Line => lineOf(state, name, env),
		text: (name: string) => readFileSync(join(base, name), "utf8"), has: (name: string) => existsSync(join(base, name)), at: (name: string) => statSync(join(base, name)).mtimeMs,
		/** `turn run` in this process: its exit code, what it said, and `stop`, a SIGTERM to it. */
		turn(what: string, script: string, o: { est?: string; args?: string[]; env?: NodeJS.ProcessEnv; io?: Partial<TurnIo>; program?: string[] } = {}) {
			const said: string[] = [];
			let stop = () => {};
			const io: TurnIo = { stateDir: state, env: { ...env, PI_SESSION_ID: `s-${what}`, ...o.env }, out: (x) => void said.push(`OUT ${x}`), err: (x) => void said.push(x), cwd: base, sleep: fast, table, threads: () => 0, signals: (leave) => (stop = () => leave("SIGTERM")), send: guardedSend, ...o.io };
			const code = runTurn(["run", "--line", "box2", "--what", what, "--est", o.est ?? "10-20m", ...(o.args ?? []), "--", ...(o.program ?? ["sh", "-c", script])], io);
			return { code, said, stop: () => stop(), progress: () => said.flatMap((l) => (l.startsWith("{") ? [(JSON.parse(l) as { progress: { message: string } }).progress.message] : [])) };
		},
		async list(...args: string[]) {
			const out: string[] = [];
			assert.equal(await runTurn(["list", ...args], { stateDir: state, env, out: (x) => void out.push(x), err: (x) => void out.push(x) }), 0);
			return out.join("");
		},
		state,
	};
}
const alive = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };
/** The pids a script wrote, one a line. */
const pids = (text: string) => text.trim().split("\n").map(Number);
/** A shell command that runs `script` in a process group of its own, as GNU `timeout` does what it runs. */
const apart = (script: string) => `perl -e 'setpgrp(0,0); exec @ARGV' sh -c '${script}'`;
/** Writes `name` to `log` every 0.1 s for 20 s, and its pid to `<name>.pid`; `trap` is its first command. */
const writes = (name: string, trap = ":") => `${trap}; echo $$ > ${name}.pid; i=0; while [ $i -lt 200 ]; do echo ${name} >> log; sleep 0.1; i=$((i+1)); done`;

test("turn run exits with the program's code, 127 for a program that is not found, and 2 on a usage error, and none of these leaves a turn behind", { skip: SKIP }, async (t) => {
	const w = world(t);
	assert.equal(await w.turn("ok", "exit 0").code, 0);
	assert.equal(await w.turn("own", "exit 3").code, 3);
	assert.equal(await w.turn("killed", "kill -9 $$").code, 137);
	assert.equal(await w.turn("none", "", { program: ["sb-no-such-program"] }).code, 127);
	assert.equal(await w.turn("no path", "", { program: [join(w.base, "absent")] }).code, 127);
	for (const args of [["--est", "20-10m"], ["--cap", "5m"], ["--after", "soon"], ["--urgent", " "], ["--colour", "red"], ["--line", "Box 2"]]) {
		const bad = w.turn("bad", "echo ran > ran", { args });
		assert.equal(await bad.code, 2, args.join(" "));
		assert.match(bad.said.join(""), /usage: cli\.mjs turn run/);
	}
	assert.deepEqual([w.has("ran"), w.line().look().holders, w.line().look().waiters], [false, [], []]);
	assert.deepEqual(w.line().past().map((r) => [r.what, r.end]), [["ok", "done"], ["own", "failed"], ["killed", "failed"], ["no path", "failed"]]);
	mkdirSync(join(w.base, "bin"));
	for (const file of ["gate.sh", "bin/gate"]) (writeFileSync(join(w.base, file), "#!/bin/sh\nexit 5\n"), chmodSync(join(w.base, file), 0o755));
	for (const path of ["./gate.sh", "bin/gate"]) assert.equal(await w.turn("relative", "", { program: [path] }).code, 5, `${path} is meant from the folder turn run is in (review F002)`);
	assert.equal(await runTurn(["leap"], { stateDir: w.state, env: w.env, out: () => {}, err: () => {} }), 2);
});

test("a waiter on a paused line, or far back in one, reads the whole line every 15 s; near the front every 2 s", { skip: SKIP }, async (t) => {
	const w = world(t);
	let there = 0; // the reads of box3, another line, in the minute of `looks`
	/** The whole looks that `what` makes in a minute of its own sleeps, while everybody else in the line stands still. */
	async function looks(what: string, args: string[] = []) {
		there = 0;
		let slept = 0, count = 0, over = false;
		const real = fs.readdirSync, wait = join("lines", "box2", "wait");
		const a = w.turn(what, "true", { args, io: { sleep: async (ms: number) => { if (slept < 60_000) slept += ms; else over = true; await sleep(over ? 20 : 1); } } });
		w.ends.push(() => a.stop());
		await until(() => a.progress().length > 0, `the place of ${what}`);
		slept = 0;
		fs.readdirSync = ((...args: Parameters<typeof real>) => { if (!over && String(args[0]).endsWith(wait)) count++; if (!over && String(args[0]).endsWith(join("lines", "box3", "wait"))) there++; return real(...args); }) as typeof real;
		syncBuiltinESMExports();
		try { await until(() => over, `a minute of ${what}`); } finally { fs.readdirSync = real; syncBuiltinESMExports(); }
		a.stop();
		await a.code;
		return count;
	}
	const still = { sleep: () => new Promise<void>(() => {}) }, others: ReturnType<typeof w.turn>[] = [];
	const hold = w.turn("hold", "while [ ! -e go ]; do sleep 0.05; done");
	w.ends.push(() => { for (const x of [hold, ...others]) x.stop(); }); // a failed count leaves nobody waiting
	await until(() => hold.progress().some((m) => m.includes("runs")), "the turn of hold");
	const near = await looks("near");
	assert.ok(near >= 20 && near <= 32, `next in line: ${near} looks`);
	for (let i = 0; i < 3; i++) { const o = w.turn(`other${i}`, "true", { io: still }); others.push(o); await until(() => o.progress().length > 0, `other${i}`); }
	const far = await looks("far");
	assert.ok(far >= 3 && far <= 6, `fourth in line: ${far} looks`);
	const leave = async () => { for (const o of others) o.stop(); await Promise.all(others.splice(0).map((o) => o.code)); };
	await leave();
	const after = ["--after", w.line().look().holders[0]!.entry!.id];
	for (let i = 0; i < 3; i++) { const o = w.turn(`held${i}`, "true", { args: after, io: still }); others.push(o); await until(() => o.progress().length > 0, `held${i}`); }
	const passed = await looks("passed", after);
	assert.ok(passed >= 3 && passed <= 6, `behind three that wait as it does for another entry, all 1st by their place: ${passed} looks`);
	await leave();
	w.line("box3").change((l) => l.place({ what: "elsewhere", key: "elsewhere", session: "duty", est: { low: 1, high: 60_000 }, cap: 60_000, tier: "normal", head: "" }, "join", { pid: process.pid }));
	const box3 = w.line("box3").look(), other = ["--after", [...box3.holders, ...box3.waiters][0]!.entry!.id]; // a free line offers it at once
	for (let i = 0; i < 3; i++) { const o = w.turn(`far${i}`, "true", { args: other, io: still }); others.push(o); await until(() => o.progress().length > 0, `far${i}`); }
	const across = await looks("across", other);
	assert.ok(across >= 3 && across <= 6, `however many wait for an entry of another line, a look reads this one once: ${across}`);
	assert.ok(there >= 1 && there <= across, `and that one once: ${there} reads in ${across} looks`);
	await leave();
	assert.ok(w.line().change((l) => pauseLine(l, "box2", { why: "a repair", at: Date.now() })));
	const paused = await looks("paused");
	assert.ok(paused >= 3 && paused <= 6, `on a paused line: ${paused} looks`);
	writeFileSync(join(w.base, "go"), "");
	assert.equal(await hold.code, 0);
});

test("far back counts who can take a turn before one that can, and everybody before one that others pass", () => {
	const row = (id: string, more: object = {}) => ({ entry: { id } as Entry, ...more }), far = (...waiters: ReturnType<typeof row>[]) => farBack({ waiters }, "me");
	const three = (more: object) => ["a", "b", "c"].map((id) => row(id, more));
	assert.equal(far(...three({}), row("me")), true);
	assert.equal(far(row("a"), row("b"), row("me"), row("c")), false);
	for (const more of [{ parked: true }, { held: "h" }, { unmet: true }, { kept: true }]) assert.equal(far(...three(more), row("me")), false, `next that can run, behind three that cannot: ${Object.keys(more)[0]}`);
	for (const more of [{ held: "h" }, { unmet: true }, { barred: "b" }]) assert.equal(far(...three(more), row("me", more)), true, Object.keys(more)[0]);
	assert.equal(far(...three({ kept: true }), row("me", { held: "h" })), false, "a kept place waits for nobody");
	assert.equal(far(...three({})), false, "not in the line");
});

test("a waiter that looks rarely still notices a sleep of the computer within seconds", { skip: SKIP }, async (t) => {
	const w = world(t), hold = w.turn("hold", "while [ ! -e go ]; do sleep 0.05; done");
	w.ends.push(() => hold.stop());
	await until(() => hold.progress().some((m) => m.includes("runs")), "the turn of hold");
	assert.ok(w.line().change((l) => pauseLine(l, "box2", { why: "a repair", at: Date.now() })));
	let shift = 0, slept = 0, noticed: number | undefined;
	const wake = join(w.state, "locks", "lines", "box2", "wake");
	const a = w.turn("far", "true", { io: { now: () => Date.now() + shift, sleep: async (ms: number) => {
		if (shift === 0) shift = 20 * 60_000; // it slept after its first look
		else if (noticed === undefined && existsSync(wake)) noticed = slept;
		slept += ms;
		await sleep(5);
	} } });
	w.ends.push(() => a.stop());
	await until(() => slept > 30_000, "two whole looks");
	assert.ok(noticed !== undefined && noticed <= 5000, `noticed after ${noticed} ms`);
	a.stop();
	await a.code;
	writeFileSync(join(w.base, "go"), "");
	await hold.code;
});

test("the next program starts within 5 s of the end of the one before, on the real 2 s looks, and says its place and forecast while it waits", { skip: SKIP }, async (t) => {
	const w = world(t), a = w.turn("first", "echo > a.began; sleep 1; echo > a.ended", { args: ["--cap", "30m"], io: { sleep } });
	await until(() => w.has("a.began"), "the first program");
	const b = w.turn("second", 'echo "$SB_TURN_HELD|$SB_TURN_BOSS$SB_TURN_TODO" > b.began', { io: { sleep }, env: { [TURN_BOSS]: "1", [TURN_TODO]: JSON.stringify({ title: "MP-2 import", uid: "t_aaaaaaaaaa" }) } });
	await until(() => b.progress().length > 0, "its progress line");
	assert.match(b.progress()[0]!, /^waiting for box2: 1st of 1 · now: «first», \d s of 10–20 min, cap 30 min · forecast: in 10–20 min$/);
	assert.match(await w.list(), /^box2: 1 in line\n {2}now: «first», \d s of 10–20 min, cap 30 min \(s-first, [0-9a-f]{8}\)\n {2}1\. «second» · 10–20 min, cap 30 min · front: a turn the boss started · forecast: in 10–20 min \(s-second, todo «MP-2 import», /);
	assert.deepEqual([await a.code, await b.code], [0, 0]);
	const gap = w.at("b.began") - w.at("a.ended");
	assert.ok(gap >= 0 && gap < 5000, `${gap} ms`);
	assert.equal(b.progress().at(-1), "box2: «second» runs, 10–20 min, cap 30 min", "a monitor shows that its turn came");
	assert.match(w.text("b.began"), /^box2:[0-9a-f]{8}\|\n$/, "the program knows its turn, and does not carry the marks of its call");
	assert.ok(!a.said.some((l) => l.startsWith("OUT")) && !b.said.some((l) => l.startsWith("OUT")), "stdout stays the program's");
	assert.match(await w.list(), /^box2: free\n {2}last: «second» done, \d s; said 10–20 min\n {2}last: «first» done/);
	const json = JSON.parse(await w.list("--line", "box2", "--json")) as { lines: { line: string; past: unknown[] }[] };
	assert.deepEqual([json.lines.map((l) => l.line), json.lines[0]!.past.length], [["box2"], 2]);
});

test("at its cap a program's whole group is ended, one that ignores SIGTERM too; the exit code is 124 and the next one's hint names it", { skip: SKIP }, async (t) => {
	const w = world(t), a = w.turn("slow", 'trap "" TERM; sleep 60 & echo $! >> pids; echo $$ >> pids; wait; sleep 60', { est: "1s", args: ["--cap", "1s"] });
	assert.equal(await a.code, 124);
	assert.match(a.said.join(""), /«slow» reached its cap of 1 s and is stopped/);
	assert.deepEqual(pids(w.text("pids")).filter(alive), []);
	assert.deepEqual([w.line().look().holders, w.line().past().map((r) => r.end)], [[], ["cap"]]);
	const next = w.turn("again", "exit 0", { est: "100-200s", args: ["--key", "slow"] });
	assert.equal(await next.code, 0);
	assert.match(next.said.join(""), /sb: you said 2–3 min; the last one took \d s \(1 stopped at its cap\)/);
});

/** Ends what a test left running on purpose. */
const reaps = (w: ReturnType<typeof world>) => w.ends.push(() => { for (const pid of w.has("pids") ? pids(w.text("pids")) : []) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } });

test("a program that ended by itself: what it left running holds the turn for a while and is not stopped, the heavy slot goes back at once, and its own code and time count (review 2, F001, F003)", { skip: SKIP }, async (t) => {
	for (const [code, end] of [[0, "done"], [3, "failed"]] as const) {
		const w = world(t);
		reaps(w);
		const job = heavyJob(w, "a", `sleep 60 & echo $! > pids; exit ${code}\n`), a = w.turn("server", "", { ...job, io: { leftMs: 3000 } });
		await until(() => a.said.some((l) => l.startsWith("sb: the program ended")), "its word");
		const [pid] = pids(w.text("pids"));
		assert.match(a.said.join(""), new RegExp(`sb: the program ended with ${code} and left running: ${pid} sleep; box2 passes on when that ends, in [23] s at the latest\\n`));
		assert.deepEqual([w.table.look().holders, w.line().look().holders.length], [[], 1]);
		assert.match(await w.list(), new RegExp(`it ended \\(${end}\\) and left running: ${pid} sleep `));
		assert.equal(await a.code, code);
		const told = a.progress().filter((m) => m.startsWith(`box2: the program ended with ${code} · still running: ${pid} sleep · passes on in `));
		assert.ok(told.length >= 4, `a monitor hears of it all along: ${a.progress().join("\n")}`);
		assert.match(a.said.at(-1)!, new RegExp(`box2 passed on; still running, and not stopped: ${pid} sleep`));
		assert.ok(alive(pid!));
		const [past] = w.line().past();
		assert.deepEqual([w.line().look().holders, past!.end, past!.behind], [[], end, [{ pid, program: "sleep" }]]);
		assert.ok(past!.ms < 2000, `its own time, ${past!.ms} ms`);
	}
	const w = world(t), late = w.turn("late", "(sleep 1; echo > late) & exit 0");
	assert.equal(await late.code, 0);
	assert.ok(w.has("late"), "the turn passes on as soon as it has ended");
	assert.equal(w.line().past()[0]!.behind, undefined);
});

test("a server the program left in a session of its own does not hold the turn and is not stopped (review 2, F003)", { skip: SKIP }, async (t) => {
	const w = world(t);
	reaps(w);
	const a = w.turn("daemon", "perl -MPOSIX -e 'setsid(); exec @ARGV' sleep 60 & echo $! > pids; sleep 1; exit 0");
	assert.equal(await a.code, 0);
	const [pid] = pids(w.text("pids"));
	assert.match(a.said.join(""), new RegExp(`left running, in a session of its own: ${pid} sleep; box2 does not wait for that`));
	assert.ok(alive(pid!) && !a.said.join("").includes("still running"));
	assert.deepEqual([w.line().look().holders, w.line().past()[0]!.behind], [[], [{ pid, program: "sleep", apart: true }]]);
	assert.match(await w.list(), new RegExp(`last: «daemon» done, .*; left running then: ${pid} sleep`));
});

test("a cap reached while the turn waits for what was left passes the turn on: nothing is stopped, and the result is the program's own (review 2, F003)", { skip: SKIP }, async (t) => {
	const w = world(t);
	reaps(w);
	const a = w.turn("build", "sleep 60 & echo $! > pids; exit 0", { est: "1s", args: ["--cap", "2s"] });
	assert.equal(await a.code, 0);
	assert.ok(alive(pids(w.text("pids"))[0]!) && !a.said.join("").includes("reached its cap"));
	assert.deepEqual([w.line().look().holders, w.line().past().map((r) => r.end)], [[], ["done"]]);
});

test("a program somebody killed, and a turn stopped while it waits for what was left: all of it ends before the turn passes on", { skip: SKIP }, async (t) => {
	const send = (target: number, signal: NodeJS.Signals) => void process.kill(target, signal); // the group's leader is gone by then, which the test guard refuses
	const w = world(t), a = w.turn("killed", "sleep 60 & echo $! > pids; kill -9 $$", { io: { send } });
	assert.equal(await a.code, 137);
	assert.match(a.said.join(""), /the program was ended by SIGKILL, so what it left running is stopped: \d+ sleep\n/);
	assert.deepEqual([pids(w.text("pids")).filter(alive), w.line().look().holders, w.line().past().at(-1)!.end], [[], [], "failed"]);
	const b = w.turn("stopped", "sleep 60 & echo $! > pids; exit 0", { io: { send } });
	await until(() => b.said.some((l) => l.startsWith("sb: the program ended")), "its word");
	b.stop();
	assert.equal(await b.code, 0);
	assert.deepEqual([pids(w.text("pids")).filter(alive), w.line().look().holders, w.line().past().at(-1)!.end], [[], [], "done"]);
});

test("at a cap, a stop, or a kill of turn run, what the program started in process groups of its own ends too before the next program starts (review F001)", { skip: SKIP }, async (t) => {
	const send = (target: number, signal: NodeJS.Signals) => void process.kill(target, signal); // a group's leader may be gone between two signals, which the test guard refuses
	/** What the second turn found: whether the first one's inner process still ran when it started, and whether it wrote after that. */
	const next = async (w: ReturnType<typeof world>, inner: string) => {
		const b = w.turn("next", `kill -s 0 $(cat ${inner}.pid) 2>/dev/null && echo alive >> log; echo next >> log; sleep 0.5`);
		await until(() => b.progress().length > 0, "the waiter");
		return { b, clean: async (last = "") => { assert.equal(await b.code, 0); assert.match(w.text("log"), new RegExp(`^(${inner}\\n)+${last}next\\n$`)); } };
	};
	await t.test("a cap: a command that waits for one in another group (sh -c 'timeout 600 npm test; …')", async (t) => {
		const w = world(t), a = w.turn("a", `${apart(writes("a", 'trap "echo cleaned >> log; exit" TERM'))}; echo done`, { est: "1s", args: ["--cap", "1s"], io: { send } });
		await until(() => w.has("a.pid"), "the inner program");
		const n = await next(w, "a");
		assert.equal(await a.code, 124);
		await n.clean("cleaned\\n"); // it got its SIGTERM
	});
	await t.test("a cap: `heavy run` inside, whose program ignores SIGTERM", async (t) => {
		const w = world(t), url = new URL("../src/server/heavycli.ts", import.meta.url).href;
		const code = `const { runHeavy } = await import(${JSON.stringify(url)}); process.exit(await runHeavy(["run", "--class", "test", "--tier", "normal", "--session", "s", "--", "sh", "-c", ${JSON.stringify(writes("a", 'trap "" TERM'))}], { stateDir: ${JSON.stringify(w.state)}, env: process.env, out() {}, err() {} }));`;
		const a = w.turn("a", "", { est: "1s", args: ["--cap", "4s"], program: [process.execPath, "--input-type=module", "-e", code], io: { send } });
		await until(() => w.has("a.pid"), "the inner program", 20_000);
		const n = await next(w, "a");
		assert.equal(await a.code, 124);
		await n.clean();
	});
	await t.test("a stop: the inner one ignores SIGTERM", async (t) => {
		const w = world(t), a = w.turn("a", `${apart(writes("a", 'trap "" TERM'))}; echo done`, { io: { send } });
		await until(() => w.has("a.pid"), "the inner program");
		const n = await next(w, "a");
		a.stop();
		assert.equal(await a.code, 143);
		await n.clean();
	});
	await t.test("turn run killed with SIGKILL: its guard ends the inner one, and the turn stands until then", async (t) => {
		const w = world(t), child = wrapper(w, "a", `${apart(writes("a", 'trap "" TERM'))}; echo done`), left = new Promise((done) => child.once("exit", done));
		await until(() => w.has("a.pid"), "the inner program", 20_000);
		const n = await next(w, "a");
		child.kill("SIGKILL");
		await left;
		await n.clean();
		assert.deepEqual(w.line().past().map((r) => [r.what, r.end]), [["a", "dead"], ["next", "done"]]);
	});
	await t.test("turn run and its guard killed: the groups written into the turn hold it", async (t) => {
		const w = world(t), child = wrapper(w, "a", `${apart("echo $$ > a.pid; i=0; while [ $i -lt 30 ]; do echo a >> log; sleep 0.1; i=$((i+1)); done")}; echo done`), left = new Promise((done) => child.once("exit", done));
		const turn = () => w.line().look().holders[0]?.entry;
		await until(() => turn()?.groups?.length === 1 && w.has("a.pid"), "the group in the turn", 20_000);
		assert.equal(turn()!.groups![0]!.pid, pids(w.text("a.pid"))[0]);
		const n = await next(w, "a"), { guard, program } = turn()!;
		for (const pid of [child.pid!, guard!.pid, program!.pid]) process.kill(pid, "SIGKILL");
		await left;
		await n.clean();
	});
});

test("stopped (a monitor's stop, a /reload): a running program ends with its group and the line is free; a waiting one keeps its place and takes it back", { skip: SKIP }, async (t) => {
	const w = world(t), a = w.turn("run", "sleep 60 & echo $! >> pids; echo $$ >> pids; wait");
	await until(() => w.has("pids") && pids(w.text("pids")).length === 2, "the program");
	const b = w.turn("wait", "echo ran > b.ran"), c = w.turn("other", "echo ran > c.ran", { args: ["--after", "2099-01-01T00:00"] });
	await until(() => w.line().look().waiters.length === 2, "the waiters");
	const id = w.line().look().waiters.find((x) => x.entry.what === "wait")!.entry.id;
	b.stop();
	assert.equal(await b.code, 143);
	assert.deepEqual(w.line().look().waiters.map((x) => [x.entry.what, x.kept ?? false]).sort(), [["other", false], ["wait", true]]);
	a.stop();
	assert.equal(await a.code, 143);
	assert.deepEqual(pids(w.text("pids")).filter(alive), []);
	assert.deepEqual([w.line().look().holders, w.has("b.ran")], [[], false]);
	const again = w.turn("wait", "echo ran > b.ran");
	assert.equal(await again.code, 0);
	assert.match(again.said.join(""), /back in its earlier place/);
	assert.ok(w.has("b.ran"));
	assert.ok(!w.line().look().waiters.some((x) => x.entry.id === id));
	c.stop();
	assert.equal(await c.code, 143);
});

/** `turn run` in a process of its own, for a kill it cannot answer. */
function wrapper(w: ReturnType<typeof world>, what: string, script: string): ChildProcess {
	const url = new URL("../src/server/turncli.ts", import.meta.url).href;
	const code = `const { runTurn } = await import(${JSON.stringify(url)}); process.exit(await runTurn(${JSON.stringify(["run", "--line", "box2", "--what", what, "--est", "10-20m", "--", "sh", "-c", script])}, { stateDir: ${JSON.stringify(w.state)}, env: process.env, out() {}, err() {}, cwd: ${JSON.stringify(w.base)} }));`;
	return spawn(process.execPath, ["--input-type=module", "-e", code], { cwd: w.base, env: { ...w.env, PI_SESSION_ID: `s-${what}` }, stdio: "ignore", detached: true });
}

test("a wrapper killed with SIGKILL (pi's bash tool at Escape): its program ends too, and only then does the turn pass on", { skip: SKIP }, async (t) => {
	const w = world(t), child = wrapper(w, "killed", 'trap "echo > got.term; sleep 1; echo > a.ended; exit" TERM; echo $$ > pids; while :; do sleep 0.1; done');
	const left = new Promise((done) => child.once("exit", done));
	await until(() => w.has("pids") && w.line().look().holders[0]?.entry?.program, "the program", 20_000);
	const b = w.turn("next", "echo > b.began");
	await until(() => b.progress().length > 0, "the waiter");
	child.kill("SIGKILL");
	await left;
	assert.equal(await b.code, 0);
	assert.deepEqual(pids(w.text("pids")).filter(alive), []);
	assert.ok(w.at("b.began") >= w.at("a.ended"), "the program was gone first");
	assert.ok(w.at("b.began") - w.at("a.ended") < 5000);
	assert.deepEqual(w.line().past().map((r) => [r.what, r.end]), [["killed", "dead"], ["next", "done"]]);
});

test("three processes that fight for one line never hold it at once, and all their turns come", { skip: SKIP }, async (t) => {
	const w = world(t), url = new URL("../src/lines.ts", import.meta.url).href, TURNS = 12;
	const code = `const { mkdirSync, rmdirSync, writeFileSync } = await import("node:fs"), { openLine } = await import(${JSON.stringify(url)});
		const me = process.argv[1], nap = () => new Promise((done) => setTimeout(done, 1 + Math.random() * 4)), line = openLine({ root: "lines", line: "box2" });
		let overlaps = 0, turns = 0;
		for (let i = 0; i < ${TURNS}; i++) {
			let ticket, turn;
			while (!(ticket = line.enter({ what: me, key: me, session: me, est: { low: 1, high: 2 }, cap: 3, tier: "normal", head: "" }))) await nap();
			while (!(turn = ticket.try().turn)) await nap();
			try { mkdirSync("busy"); } catch { overlaps++; }
			await nap();
			try { rmdirSync("busy"); } catch { overlaps++; }
			while (!turn.end("done", 1)) await nap();
			turns++;
		}
		writeFileSync("result." + me, JSON.stringify([overlaps, turns]));`;
	const children = ["a", "b", "c"].map((me) => spawn(process.execPath, ["--input-type=module", "-e", code, me], { cwd: w.base, env: w.env, stdio: ["ignore", "ignore", "inherit"] }));
	await Promise.all(children.map((child) => new Promise((done) => child.once("exit", done))));
	assert.deepEqual(["a", "b", "c"].map((me) => JSON.parse(w.text(`result.${me}`))), [[0, TURNS], [0, TURNS], [0, TURNS]]);
});

test("the outer turn run is not the heavy command, so a monitor or a bash call holds no heavy slot while it waits in line", () => {
	const cli = "'/opt/node' '/sb/dist/server/cli.mjs' turn run --line box2 --what 'npm test' --est 1m --";
	for (const inner of ["node --test tests/a.test.ts", "npm test", "sh -c 'npm test && make'", "vitest run"]) {
		assert.equal(heavyOf(`${cli} ${inner}`), undefined, inner);
		assert.equal(heavyOf(`cd /work/web && node src/server/cli.ts turn run --line a --what b --est 1m -- ${inner}`), undefined, inner);
		assert.ok(heavyOf(inner), "and by itself it is heavy");
	}
	assert.equal(heavyOf(`${cli} npm test`, { add: ["npm"] }), undefined, "a rule of config.json is for the program, not for its place in line");
	assert.equal(heavyOf(`npm run build && ${cli} npm test`)?.program, "npm run build", "what runs beside it still counts");
});

const heavyJob = (w: ReturnType<typeof world>, name: string, body: string) => {
	mkdirSync(join(w.state), { recursive: true });
	writeFileSync(join(w.state, "config.json"), JSON.stringify({ capacity: { heavySlots: 1, heavy: { add: ["sb-heavy-job"] } } }));
	writeFileSync(join(w.base, `sb-heavy-job-${name}.sh`), body);
	return { program: ["sh", join(w.base, `sb-heavy-job-${name}.sh`)] };
};
const slotReq = (session: string) => ({ session, name: session, label: session, class: "test" as const, tier: "normal" as const, head: "x" });

test("a program that is heavy takes its slot inside its turn and gives it back; the cap counts from the program's start", { skip: SKIP }, async (t) => {
	const w = world(t), x = w.table.ticket(slotReq("x")).try().held!;
	const a = w.turn("heavy", "", { ...heavyJob(w, "a", 'echo "$SB_HEAVY_HELD" > held\n'), est: "1s", args: ["--cap", "1s"] });
	await until(() => a.progress().some((m) => m.startsWith("waiting for a heavy slot: 1st of 1")), "the wait for a slot");
	const h = w.line().look().holders[0]!;
	assert.deepEqual([h.entry?.what, h.entry?.startedAt, w.has("held")], ["heavy", undefined, false], "it waits inside its turn");
	await sleep(1200); // past its cap, had the cap counted from the turn
	x.release();
	assert.equal(await a.code, 0);
	assert.equal(w.text("held"), "1\n");
	assert.deepEqual([w.table.look().holders, w.line().look().holders], [[], []]);
});

test("a program inside its turn stands first for a heavy slot: the whole line waits for it", { skip: SKIP }, async (t) => {
	const w = world(t), x = w.table.ticket(slotReq("x")).try().held!, early = w.table.ticket(slotReq("early"));
	early.try();
	const a = w.turn("a", "", heavyJob(w, "a", "echo > ran\n"));
	await until(() => a.progress().some((m) => m.startsWith("waiting for a heavy slot: 1st of 2")), "first of the two");
	early.leave();
	x.release();
	assert.equal(await a.code, 0);
});

test("no deadlock: a turn's program that needs a slot runs on the one a heavy job holds idle while it waits for the same line", { skip: SKIP }, async (t) => {
	const w = world(t), x = w.table.ticket(slotReq("monitor")).try().held!;
	const a = w.turn("a", "", heavyJob(w, "a", 'echo "$SB_HEAVY_HELD $SB_HEAVY_ID" > a.held; ls heavy/lent > lent\n'));
	await until(() => a.progress().some((m) => m.startsWith("waiting for a heavy slot")), "a waits for a slot");
	const b = w.turn("b", "", { ...heavyJob(w, "b", 'echo "$SB_HEAVY_HELD $SB_HEAVY_ID" > b.held\n'), env: { SB_HEAVY_HELD: String(x.k), SB_HEAVY_ID: x.id } }); // inside `heavy run`, as `npm run build && … turn run` is
	assert.deepEqual([await a.code, await b.code], [0, 0]);
	assert.deepEqual([w.text("a.held"), w.text("b.held")], [`1 ${x.id}\n`, `1 ${x.id}\n`]);
	assert.ok(w.at("b.held") >= w.at("a.held"));
	assert.equal(w.text("lent"), `${x.id}.json\n`, "noted while it runs, so the slot is lent to nobody else");
	assert.deepEqual(readdirSync(join(w.base, "heavy", "lent")), []);
	assert.equal(w.table.look().holders[0]?.id, x.id, "the slot is still its holder's");
	x.release();
});

test("stopped while it waits for a heavy slot inside its turn (a /reload): the turn passes on, and the place is kept and taken back (review F006)", { skip: SKIP }, async (t) => {
	const w = world(t), x = w.table.ticket(slotReq("x")).try().held!, job = heavyJob(w, "a", "echo > ran\n");
	const a = w.turn("heavy", "", job);
	await until(() => a.progress().some((m) => m.startsWith("waiting for a heavy slot")), "the wait for a slot");
	const { id, queuedAt } = w.line().look().holders[0]!.entry!;
	a.stop();
	assert.equal(await a.code, 143);
	assert.match(a.said.join(""), /the place on box2 stands 15 minutes/);
	assert.deepEqual([w.line().look().holders, w.line().look().waiters.map((y) => [y.entry.id, y.entry.queuedAt, y.kept]), w.line().past()], [[], [[id, queuedAt, true]], []]);
	x.release();
	const again = w.turn("heavy", "", job);
	assert.equal(await again.code, 0);
	assert.match(again.said.join(""), /back in its earlier place/);
	assert.deepEqual([w.has("ran"), w.line().past().map((r) => r.id)], [true, [id]]);
});

test("a turn run inside a turn on the same line runs at once, and only while that turn stands: a session started in it does not skip the line later", { skip: SKIP }, async (t) => {
	const w = world(t), waits = (go: string) => `echo "$SB_TURN_HELD" > held.${go}; while [ ! -e ${go} ]; do sleep 0.1; done`, outer = w.turn("outer", waits("go1"), { env: { SB_TURN_HELD: "db1:00000001 box2:00000002" } });
	await until(() => w.has("held.go1") && w.text("held.go1"), "the outer program");
	const held = w.text("held.go1").trim();
	assert.match(held, /^db1:00000001 box2:[0-9a-f]{8}$/);
	assert.equal(await w.turn("inner", 'echo "$SB_TURN_HELD" > inner; exit 4', { env: { SB_TURN_HELD: held } }).code, 4);
	assert.deepEqual([w.text("inner").trim(), w.line().past().length], [held, 0]);
	reaps(w);
	const leaves = w.turn("leaves", "sleep 60 & echo $! > pids; exit 0", { env: { SB_TURN_HELD: held } });
	assert.equal(await leaves.code, 0);
	assert.deepEqual([alive(pids(w.text("pids"))[0]!), leaves.said.filter((l) => /left running|passe[sd] on/.test(l)), w.line().look().holders[0]?.entry?.what], [true, [], "outer"], "it has no turn to pass, so it waits for nothing and claims no passing (review 3, F005)");
	writeFileSync(join(w.base, "go1"), "");
	assert.equal(await outer.code, 0);
	const other = w.turn("other", waits("go2"));
	await until(() => w.has("held.go2"), "another's turn");
	const late = w.turn("late", "echo > late", { env: { SB_TURN_HELD: held } });
	await until(() => late.progress().length > 0, "it waits");
	assert.equal(w.has("late"), false);
	writeFileSync(join(w.base, "go2"), "");
	assert.deepEqual([await other.code, await late.code, w.has("late")], [0, 0, true]);
});

test("a line that cannot be written runs nothing: a turn is the promise that nobody else runs", { skip: SKIP }, async (t) => {
	const w = world(t);
	mkdirSync(join(w.state, "locks"));
	writeFileSync(join(w.state, "locks", "lines"), "");
	const a = w.turn("a", "echo > ran");
	assert.equal(await a.code, 1);
	assert.match(a.said.join(""), /the line box2 cannot be read or written .* so the program does not run/);
	assert.equal(w.has("ran"), false);
});

test("what an entry says comes from its options and the names in the environment; its todo is only named", () => {
	const asked = parseTurn("run", ["--line", "box2", "--what", " MP-1\n gate ", "--est", "10-20m", "--urgent", "ws02 is down", "--", "npm", "test"], { PI_SUBAGENT_ID: "sub", PI_INTERCOM_SESSION_ID: "main", PI_SUBAGENT_NAME: "gate-worker", SB_TIER: "high", SB_TODO: "0194-uid", SB_HEAVY_HELD: "2", SB_HEAVY_ID: "ab12", [TURN_BOSS]: "1" }, 0);
	assert.ok(typeof asked === "object");
	assert.deepEqual(asked.req, { what: "MP-1 gate", key: "MP-1 gate", session: "sub", to: "main", est: { low: 600_000, high: 1_200_000 }, cap: 1_800_000, tier: "high", head: "npm test", name: "gate-worker", urgent: "ws02 is down", boss: true, todo: "0194-uid", slot: { k: 2, id: "ab12" } });
	const plain = parseTurn("run", ["--line", "box2", "--what", "x", "--est", "1m", "--", "sh", "-c", "make it"], { PI_INTERCOM_SESSION_ID: "main" }, 0);
	assert.deepEqual(typeof plain === "object" && plain.req, { what: "x", key: "x", session: "main", est: { low: 60_000, high: 60_000 }, cap: 90_000, tier: "normal", head: "make it" });
});

test("a main's entry takes tier, title and uid from its own todo in progress, passed in the environment while the call runs; a subagent's names the todo of its launch (review F007)", () => {
	const todo = (id: number, over: object = {}) => ({ id, subject: `todo ${id}`, status: "in_progress", uid: `t_aaaaaaaaa${"abcdefgh"[id]}`, ...over }), snapshot = { nextId: 9, tasks: [todo(1, { status: "completed" }), todo(2, { owner: "worker" }), todo(3, { status: "pending" }), todo(4, { subject: "MP-1 gate", metadata: { priority: "high" } }), todo(5)] };
	assert.deepEqual([ownTodo(snapshot), ownTodo({ nextId: 9, tasks: snapshot.tasks.slice(0, 3) }), ownTodo(undefined)], [{ uid: "t_aaaaaaaaae", title: "MP-1 gate", tier: "high" }, undefined, undefined]);
	const handlers = new Map<string, ((event: Record<string, unknown>) => unknown)[]>(), env: NodeJS.ProcessEnv = { PI_INTERCOM_SESSION_ID: "main", [TURN_TODO]: "inherited" };
	turnMark({ on: (e: string, h: (event: Record<string, unknown>) => unknown) => void handlers.set(e, [...(handlers.get(e) ?? []), h]) } as never, { env, bossTurn: () => false, todo: () => ownTodo(snapshot) });
	const fire = (e: string, event: Record<string, unknown> = {}) => { for (const h of handlers.get(e) ?? []) h(event); }, argv = ["--line", "box2", "--what", "gate", "--est", "1m", "--", "make"];
	const asked = (over: NodeJS.ProcessEnv = {}) => { const a = parseTurn("run", argv, { ...env, ...over }, 0); assert.ok(typeof a === "object"); return [a.req.tier, a.req.todo, a.req.title]; };
	assert.deepEqual([env[TURN_TODO], asked()], [undefined, ["normal", undefined, undefined]]);
	fire("tool_call", { toolName: "MonitorCreate", toolCallId: "1", input: { command: "node cli.mjs turn run --line box2 -- make" } });
	assert.deepEqual([env.SB_TIER, asked()], [undefined, ["high", "t_aaaaaaaaae", "MP-1 gate"]], "a heavy command beside it sees no other tier");
	fire("tool_execution_end", { toolCallId: "1" });
	assert.deepEqual([env[TURN_TODO], asked({ SB_TIER: "low", SB_TODO: "t_bbbbbbbbbb" })], [undefined, ["low", "t_bbbbbbbbbb", undefined]]);
});

test("the boss's mark stands in the environment only while a call of his turn that names turn run is open, and the command stays as written", () => {
	const handlers = new Map<string, ((event: Record<string, unknown>) => unknown)[]>(), env: NodeJS.ProcessEnv = { [TURN_BOSS]: "1" };
	let boss = true;
	turnMark({ on: (e: string, h: (event: Record<string, unknown>) => unknown) => void handlers.set(e, [...(handlers.get(e) ?? []), h]) } as never, { env, bossTurn: () => boss });
	const fire = (e: string, event: Record<string, unknown> = {}) => { for (const h of handlers.get(e) ?? []) h(event); }, input = { command: "node cli.mjs turn run --line a --what b --est 1m -- make" }, before = input.command;
	assert.equal(env[TURN_BOSS], undefined, "one inherited is not this session's");
	fire("tool_call", { toolName: "bash", toolCallId: "1", input: { command: "make" } });
	assert.equal(env[TURN_BOSS], undefined);
	fire("tool_call", { toolName: "bash", toolCallId: "2", input });
	fire("tool_call", { toolName: "MonitorCreate", toolCallId: "3", input });
	fire("tool_execution_end", { toolCallId: "2" });
	assert.deepEqual([env[TURN_BOSS], input.command], ["1", before]);
	fire("tool_execution_end", { toolCallId: "3" });
	assert.equal(env[TURN_BOSS], undefined);
	boss = false;
	fire("tool_call", { toolName: "bash", toolCallId: "4", input });
	assert.equal(env[TURN_BOSS], undefined);
	boss = true;
	fire("tool_call", { toolName: "bash", toolCallId: "5", input });
	fire("agent_end");
	assert.equal(env[TURN_BOSS], undefined);
});

test("cli.mjs turn reaches both commands and is in its usage", async (t) => {
	const w = world(t), out: string[] = [];
	const deps = { env: w.env, stateDir: w.state, out: (x: string) => void out.push(x), err: (x: string) => void out.push(x) };
	assert.equal(await run(["turn", "list"], deps), 0);
	assert.equal(out.join(""), "no lines yet: cli.mjs turn run makes one\n");
	assert.equal(await run(["turn", "run"], deps), 2);
	assert.match(out.join(""), /a stop ends a local ssh, not what it runs on the other machine: use ssh -tt, or a timeout there equal to the cap/, "review F005");
	assert.match((await import("../src/server/cliusage.ts")).USAGE, /cli\.mjs turn run --line NAME[^\n]*\n +cli\.mjs turn list/);
});

test("a waiting turn run that is attached to another run ends with a code of its own and says who carries it; its program did not run, and nothing of it exits 0", { skip: SKIP }, async (t) => {
	const w = world(t), hold = w.turn("hold", "while [ ! -e go ]; do sleep 0.05; done");
	await until(() => hold.progress().some((x) => x.includes("runs")), "the holder");
	const a = w.turn("gate a", "echo > a.txt"), id = (what: string) => w.line().look().waiters.find((x) => x.entry.what === what)?.entry.id;
	await until(() => id("gate a"), "the first gate");
	const b = w.turn("gate b", "echo > b.txt");
	await until(() => id("gate b"), "the second gate");
	const one = id("gate a")!, two = id("gate b")!, out: string[] = [];
	assert.equal(await runTurn(["attach", one, "--to", two], { stateDir: w.state, env: { ...w.env, PI_SESSION_ID: "s-gate a" }, cwd: w.base, out: (x) => void out.push(x), err: (x) => void out.push(x) }), 0);
	assert.equal(await a.code, 125);
	assert.match(a.said.at(-1)!, new RegExp(`^sb: the program did not run: «gate a» \\(${one}\\) now counts on «gate b» of s-gate b \\(${two}\\), and sb tells this session how that ended\\n$`));
	writeFileSync(join(w.base, "go"), "");
	assert.deepEqual([await hold.code, await b.code, w.has("a.txt"), w.has("b.txt")], [0, 0, false, true]);
	w.line().change(() => {});
	assert.equal(id("gate a"), one, "back in line: the carrier's session never agreed");
	const again = w.turn("gate a", "echo > a.txt");
	assert.deepEqual([await again.code, w.has("a.txt")], [0, true]);
});

test("turn run names the ids in --carries that are not attached to it, and refuses a circle in plain words", { skip: SKIP }, async (t) => {
	const w = world(t), hold = w.turn("hold", "while [ ! -e go ]; do sleep 0.05; done", { args: ["--carries", "deadbeef"] }), id = (what: string) => w.line().look().waiters.find((x) => x.entry.what === what)?.entry.id;
	await until(() => hold.progress().some((x) => x.includes("runs")), "the holder");
	w.ends.push(() => hold.stop());
	assert.match(hold.said.join(""), /^sb: deadbeef is not attached to this entry, and counts only after `[^`]+ turn attach deadbeef --to [0-9a-f]{8}`$/m);
	const a = w.turn("a", "echo > a.txt");
	await until(() => id("a"), "a");
	const first = id("a")!, b = w.turn("b", "exit 0", { args: ["--after", first] });
	await until(() => id("b"), "b");
	const second = id("b")!;
	a.stop();
	assert.equal(await a.code, 143);
	const circle = w.turn("a", "echo > a.txt", { args: ["--after", second] });
	assert.equal(await circle.code, 1);
	assert.equal(circle.said.at(-1), `sb: --after ${second} waits for «a» itself, so neither would ever run; the program did not run\n`);
	b.stop();
	writeFileSync(join(w.base, "go"), "");
	assert.deepEqual([await b.code, await hold.code, w.has("a.txt")], [143, 0, false]);
});

test("a turn run of a session that holds a joined turn on the line runs at once, inside it; another session's waits", { skip: SKIP }, async (t) => {
	const w = world(t), as = (session: string) => ({ ...w.env, PI_SESSION_ID: session, [SESSION_PID]: String(process.pid) }), call = (...argv: string[]) => runTurn(argv, { stateDir: w.state, env: as("holder"), cwd: w.base, out: () => {}, err: () => {} });
	await call("join", "--line", "box2", "--what", "UAT", "--est", "10-20m");
	assert.equal(await call("start"), 0);
	const other = w.turn("other", "echo > other.txt"), mine = w.turn("smoke", "echo > smoke.txt; exit 4", { env: as("holder") });
	assert.equal(await mine.code, 4);
	assert.match(mine.said[0]!, /already runs inside a turn on box2, so it starts at once/);
	assert.deepEqual([w.has("smoke.txt"), w.has("other.txt"), w.line().look().holders.map((h) => h.entry!.what), w.line().past()], [true, false, ["UAT"], []], "it passes nothing on");
	await call("end");
	assert.equal(await other.code, 0);
});

test("turn run --at inside a turn of its own does not start at once: it is refused with the turn that is held and how to end it, a joined one's and an outer turn run's (review F001)", { skip: SKIP }, async (t) => {
	const w = world(t), c = beforeMinute(40_000), io = { now: c.now }, env = { PI_SESSION_ID: "holder", [SESSION_PID]: String(process.pid) }, call = (...argv: string[]) => runTurn(argv, { stateDir: w.state, env: { ...w.env, ...env }, cwd: w.base, now: c.now, out: () => {}, err: () => {} });
	await call("join", "--line", "box2", "--what", "UAT", "--est", "10-20m");
	assert.equal(await call("start"), 0);
	const { id } = w.line().look().holders[0]!.entry!, release = w.turn("release", "echo > release.ran", { args: ["--at", c.hm], env, io });
	assert.equal(await release.code, 1);
	assert.match(release.said.join(""), new RegExp(`^sb: this runs inside the turn of «UAT» \\(${id}\\) on box2, so it cannot wait for ${c.said} there\\. End that turn first with \`[^\`]+ turn end ${id}\`, or leave --at out to start now, inside it; the program did not run\n$`));
	assert.equal(await call("end"), 0);
	const outer = w.turn("outer", 'echo "$SB_TURN_HELD" > held; while [ ! -e go ]; do sleep 0.05; done', { io });
	await until(() => w.has("held") && w.text("held"), "the outer program");
	const inner = w.turn("release", "echo > release.ran", { args: ["--at", c.hm], env: { SB_TURN_HELD: w.text("held").trim() }, io });
	assert.equal(await inner.code, 1);
	assert.match(inner.said.join(""), /inside the turn of «outer» \([0-9a-f]{8}\) on box2[^\n]* That turn ends with its program: book the start outside it, or leave --at out/);
	writeFileSync(join(w.base, "go"), "");
	assert.deepEqual([await outer.code, w.has("release.ran"), w.line().look().waiters], [0, false, []]);
});

test("turn run --at says when it books that the running turn may still hold the line then (review F008), and, started again after a missed booking, that it is an ordinary entry now (review F002)", { skip: SKIP }, async (t) => {
	const w = world(t), c = beforeMinute(20_000);
	let ahead = 0;
	const all: ReturnType<typeof w.turn>[] = [], turn = (...a: Parameters<typeof w.turn>) => { const r = w.turn(...a); all.push(r); return r; };
	const io = { now: () => c.now() + ahead }, run = turn("run", "while [ ! -e go ]; do sleep 0.05; done", { io });
	try {
		await until(() => run.progress().some((m) => m.includes("runs")), "the holder");
		const release = turn("release", "echo > release.ran", { args: ["--at", c.hm], io });
		await until(() => release.progress().length > 0, "its place");
		assert.match(release.said.join(""), new RegExp(`^sb: «run» \\(cap 30 min, so until (?:\\d\\d?/\\d\\d? )?\\d\\d:\\d\\d at the latest\\) may still hold box2 at ${c.said};`, "m"));
		release.stop();
		assert.equal(await release.code, 143);
		ahead = 6 * 60_000;
		const again = turn("release", "echo > release.ran", { args: ["--at", c.hm], io });
		await until(() => again.progress().length > 0, "its place again");
		assert.match(again.said.join(""), new RegExp(`back in its earlier place on box2\nsb: its start booked for ${c.said} is over, so it is an ordinary entry now, and no other day is booked`));
		writeFileSync(join(w.base, "go"), "");
		assert.deepEqual([await run.code, await again.code, w.has("release.ran")], [0, 0, true]);
	} finally {
		for (const r of all) r.stop(); // a failure above leaves nothing that holds the file open
		await Promise.all(all.map((r) => r.code));
	}
});

test("a program that a signal of its own ended (an abort, a crash) ended by itself: what it left running is not stopped", { skip: SKIP }, async (t) => {
	const w = world(t), run = w.turn("crash", `sh -c '${writes("left")}' & while [ ! -e left.pid ]; do sleep 0.05; done; kill -USR1 $$; sleep 5`, { io: { leftMs: 300 } });
	assert.equal(await run.code, 128 + constants.signals.SIGUSR1);
	const [pid] = pids(w.text("left.pid"));
	w.ends.push(() => { try { process.kill(pid!, "SIGKILL"); } catch { /* it ended */ } });
	assert.ok(alive(pid!));
	assert.match(run.said.join(""), /still running, and not stopped/);
	assert.deepEqual(w.line().past().map((r) => r.end), ["failed"]);
});

test("the boss stops a running program from the roster: all of it ends, the turn passes on, and the exit code is that of a stop, not of a cap; so does one that waits for its heavy slot", { skip: SKIP }, async (t) => {
	const w = world(t), first = w.turn("first", writes("main"));
	await until(() => w.has("main.pid"), "the program");
	const holder = () => w.line().look().holders[0]!.entry!;
	w.line().change((x) => stopTurn(x, "box2", holder().id, Date.now()));
	assert.equal(await first.code, 143);
	assert.match(first.said.join(""), /sb: the boss stopped «first» on box2/);
	assert.equal(alive(Number(w.text("main.pid"))), false);
	assert.deepEqual([w.line().look().holders, w.line().look().waiters, w.line().past().map((r) => r.end)], [[], [], ["stopped"]]);
	const slot = w.table.ticket(slotReq("x")).try().held!, heavy = w.turn("heavy", "", heavyJob(w, "a", "echo > ran\n"));
	await until(() => heavy.progress().some((m) => m.startsWith("waiting for a heavy slot")), "the wait for a slot");
	w.line().change((x) => stopTurn(x, "box2", holder().id, Date.now()));
	assert.equal(await heavy.code, 143);
	assert.deepEqual([w.has("ran"), w.line().look().holders, w.line().look().waiters], [false, [], []], "it never ran, and keeps no place");
	slot.release();
});

/** A clock `ahead` ms before the next minute, and the time of day of that minute: what `--at` takes. */
const beforeMinute = (ahead: number) => {
	const real = Date.now(), at = Math.ceil((real + ahead) / 60_000) * 60_000, by = at - ahead - real, d = new Date(at);
	return { now: () => Date.now() + by, at, hm: `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`,
		/** That time as the texts say it, for a pattern: with its date while the clock is still on the day before. */
		get said() { return `(?:\\d\\d?/\\d\\d? )?${this.hm}`; } };
};

test("turn run --at starts at its time and not before; a long run that would reach into it says once why it waits and until when, goes after it, and an overlapping booking runs nothing", { skip: SKIP }, async (t) => {
	const w = world(t), c = beforeMinute(3000), io = { now: c.now };
	const release = w.turn("release", "echo > release.began; sleep 0.3", { args: ["--at", c.hm], io });
	await until(() => release.progress().length > 0, "its place");
	assert.match(release.progress()[0]!, new RegExp(`^waiting for box2: 1st of 1 · booked for ${c.said} · `));
	const long = w.turn("long", "echo > long.began", { args: ["--cap", "20m"], io });
	const second = w.turn("drill", "echo > drill.ran", { args: ["--at", c.hm], io });
	assert.equal(await second.code, 1);
	assert.match(second.said.join(""), new RegExp(`^sb: «release» of s-release \\([0-9a-f]{8}\\) has booked box2 for ${c.said}, until .* at the latest: book another time, or join without --at; the program did not run\n$`));
	assert.deepEqual([await release.code, await long.code, w.has("drill.ran")], [0, 0, false]);
	const shift = c.now() - Date.now();
	assert.ok(w.at("release.began") + shift >= c.at - 20, `${w.at("release.began") + shift - c.at} ms after its time`);
	assert.ok(w.at("long.began") >= w.at("release.began"));
	const why = long.said.filter((l) => l.startsWith("sb: «long»"));
	assert.equal(why.length, 1, "of a hundred looks");
	assert.match(why[0]!, new RegExp(`waits until «release» of s-release \\([0-9a-f]{8}\\) is done, which has booked box2 for ${c.said} and has a cap of 30 min, so until about (?:\\d\\d?/\\d\\d? )?\\d\\d:\\d\\d: with its own cap of 20 min it could run into that`));
	assert.ok(long.progress().some((m) => new RegExp(`could run into «release», booked for ${c.said}`).test(m)));
});

test("a turn that waits for its heavy slot when a booking comes too near gives the line back and waits on, and its program does not start before the booking", { skip: SKIP }, async (t) => {
	const w = world(t), x = w.table.ticket(slotReq("x")).try().held!, at = Date.now() + 6500;
	w.line().change((l) => l.place({ what: "release", key: "release", session: "duty", est: { low: 1, high: 60_000 }, cap: 60_000, tier: "normal", head: "", booked: at, after: { at } }, "join", { pid: process.pid }));
	const a = w.turn("heavy", "", { ...heavyJob(w, "a", "echo > ran\n"), est: "1-5s", args: ["--cap", "5s"] });
	await until(() => a.progress().some((m) => m.startsWith("waiting for a heavy slot")), "the wait for a slot, inside its turn");
	await until(() => w.line().look().holders.length === 0, "the line is free again");
	x.release();
	await sleep(300);
	assert.deepEqual([w.has("ran"), w.line().look().waiters.map((y) => [y.entry.what, y.barred !== undefined, y.kept])], [false, [["release", false, undefined], ["heavy", true, undefined]]]);
	assert.match(a.said.join(""), /sb: «heavy» \([0-9a-f]{8}\) waits until «release» of duty/);
	a.stop();
	assert.equal(await a.code, 143);
});

test("a program is told of before its cap: once for each cap, in its output and as a word for its session, early enough to ask for more", { skip: SKIP }, async (t) => {
	const w = world(t), a = w.turn("slow", "sleep 60", { est: "1s", args: ["--cap", "3s"] }), told = () => a.said.filter((l) => l.startsWith("sb: «slow» reaches its cap")), holder = () => w.line().look().holders[0]!.entry!;
	await until(() => told().length > 0 && holder().news !== undefined, "the notice");
	assert.match(told()[0]!, /^sb: «slow» reaches its cap of 3 s in \d s, and is stopped then with all it started\n$/);
	assert.match(holder().news!, /^«slow» reaches its cap of 3 s in \d s, .* \([0-9a-f]{8} on box2\)\. Will it not be done by then\? Ask the tower for a higher cap now \(call_tower why shared, first line "line: box2"\), or end it yourself at a safe point\.$/);
	assert.equal(a.said.some((l) => l.includes("and is stopped\n")), false, "it still runs");
	w.line().change((x) => x.put({ ...holder(), cap: 5000, news: undefined }, 1));
	assert.equal(await a.code, 124);
	assert.deepEqual(told().map((l) => /cap of (\d s)/.exec(l)![1]), ["3 s", "5 s"]);
});

test("on Linux the entry of a running program names its birth and its guard's", { skip: process.platform === "linux" ? false : "the birth is read on Linux only" }, async (t) => {
	const w = world(t), a = w.turn("a", "echo $$ > began; while [ ! -e go ]; do sleep 0.05; done");
	await until(() => w.line().look().holders[0]?.entry?.program, "the program");
	const { program, guard } = w.line().look().holders[0]!.entry!;
	assert.deepEqual([program!.birth, guard!.birth], [birthOf(program!.pid), birthOf(guard!.pid)]);
	assert.ok(program!.birth && guard!.birth);
	writeFileSync(join(w.base, "go"), "");
	assert.equal(await a.code, 0);
});
