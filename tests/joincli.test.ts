import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { lineOf } from "../src/lines.ts";
import { birthOf } from "../src/procs/birth.ts";
import { callerPid, TURN_USAGE } from "../src/server/turnargs.ts";
import { takeLock } from "../src/server/trainlock.ts";
import { runTurn } from "../src/server/turncli.ts";
import { cliCommand } from "../src/server/version.ts";
import { SESSION_PID, SESSION_PROJECT, TURN_BOSS, TURN_TODO, turnMark } from "../src/turnmark.ts";

// `cli.mjs turn join | start | end | extend | attach | order`, as a session calls them; what they do to a line is in tests/lineops.test.ts.

function world(t: TestContext) {
	const base = mkdtempSync(join(process.env.SB_TEST_ROOT!, "join-")), state = join(base, "state");
	mkdirSync(state);
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const clean = Object.fromEntries(["SB_TIER", "SB_TODO", SESSION_PID, SESSION_PROJECT, TURN_BOSS, TURN_TODO, "PI_SUBAGENT_ID", "PI_SUBAGENT_NAME", "PI_INTERCOM_SESSION_ID", "PI_SESSION_ID"].map((k) => [k, undefined]));
	/** A checkout of a project, by its folder name. */
	const checkout = (name: string) => { const dir = join(base, name); mkdirSync(dir); execFileSync("git", ["init", "-q", dir]); return dir; };
	const as = (session: string, cwd = base, over: NodeJS.ProcessEnv = {}) => async (...argv: string[]) => {
		const said: string[] = [], code = await runTurn(argv, { stateDir: state, cwd, env: { ...process.env, ...clean, [SESSION_PID]: String(process.pid), PI_INTERCOM_SESSION_ID: session, ...over }, out: (x) => void said.push(x), err: (x) => void said.push(x) });
		return { code, said: said.join("") };
	};
	const line = (name = "box2") => lineOf(state, name, {}), id = (what: string) => [...line().look().holders.map((h) => h.entry!), ...line().look().waiters.map((x) => x.entry)].find((e) => e.what === what)!.id;
	return { state, as, line, id, checkout };
}
/** The command as an agent can run it. */
const CLI = cliCommand().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const JOIN = ["join", "--line", "box2", "--est", "10-20m", "--what"] as const;

test("join offers a free line at once, start takes it, end passes it to the next, whom start then answers; without a server", async (t) => {
	const w = world(t), a = w.as("A"), b = w.as("B");
	const first = await a(...JOIN, "UAT of MP-1");
	assert.equal(first.code, 0);
	assert.match(first.said, new RegExp(`«UAT of MP-1» joined on box2 as [0-9a-f]{8}: [^]*your turn is here: ${CLI} turn start [0-9a-f]{8} takes it within 5 minutes`));
	assert.ok(w.line().look().holders[0]!.entry!.told, "it was told here, so no message wakes it");
	const second = await b(...JOIN, "smoke");
	assert.match(second.said, /«smoke» joined on box2 as [0-9a-f]{8}: 1st in line, forecast: in 10–20 min\nsb wakes this session at its turn/);
	assert.deepEqual(await b("start"), { code: 1, said: `it is not your turn on box2 yet: «smoke» (${w.id("smoke")}) is 1st in line, forecast: in 10–20 min. sb wakes you when it comes\n` });
	assert.match((await a("start")).said, /«UAT of MP-1» has the turn on box2: 10–20 min, cap 30 min/);
	assert.match((await a("extend", "--by", "15m")).said, /45 min now/);
	assert.equal((await a("extend", "--by", "1m")).code, 1);
	assert.match((await a("end", "--failed")).said, /^box2 passed on after \d+ s; you had said 10–20 min\n$/);
	assert.equal((await b("start", w.id("smoke"))).code, 0);
	assert.deepEqual(w.line().past().map((r) => [r.what, r.end]), [["UAT of MP-1", "failed"]]);
	assert.match((await b("end", "--yield")).said, /back in the line/);
});

test("a wrong call says what is wrong: 2 for the words, 1 for a refusal, and nothing changes", async (t) => {
	const w = world(t), a = w.as("A");
	for (const [argv, why] of [[["join", "--line", "box2", "--what", "x"], /needs --est/], [[...JOIN, "x", "--", "npm", "test"], /turn join takes no program/], [[...JOIN, "x", "--session", "B"], /unknown option --session/], [[...JOIN, "x", "--name", "B"], /unknown option --name/], [[...JOIN, "x", "--carries", "box2"], /not the ids of entries/], [["extend"], /needs --by/], [["attach", "ab12ab12"], /needs --to/], [["order", "ab12ab12"], /--before/], [["end", "--failed", "--yield"], /not both/], [["start", "--by", "5m"], /turn start takes no --by/], [["end", "a", "b"], /unknown option b/]] as const) {
		const { code, said } = await a(...argv);
		assert.equal(code, 2, argv.join(" "));
		assert.match(said, why, argv.join(" "));
	}
	assert.deepEqual(await a("start"), { code: 1, said: `sb: you have no joined entry on any line: ${cliCommand()} turn join makes one\n` });
	assert.deepEqual(await a("end", "ab12ab12"), { code: 1, said: "sb: no entry ab12ab12 is on any line: it left the line, or its turn is over\n" });
	assert.deepEqual([w.line().look().holders, w.line().look().waiters], [[], []]);
	for (const sub of ["run", "list", "join", "start|end", "extend", "attach", "order"]) assert.ok(TURN_USAGE.includes(`cli.mjs turn ${sub}`), sub);
});

test("order is the project lead's, between entries of its own project; anybody else, and across projects, is sent to the tower", async (t) => {
	const w = world(t), web = w.checkout("web"), api = w.checkout("api"), lead = w.as("lead", web);
	await w.as("A")(...JOIN, "hold");
	await w.as("A")("start");
	await w.as("B", web)(...JOIN, "one");
	await w.as("C", web)(...JOIN, "two");
	await w.as("D", api)(...JOIN, "three");
	const order = (by: typeof lead, x: string, y: string) => by("order", w.id(x), "--before", w.id(y)), names = () => w.line().look().waiters.map((x) => x.entry.what);
	assert.match((await order(lead, "two", "one")).said, /«two» is of project web: a lead orders its own project's entries, and across projects only the tower decides \(call_tower why shared, first line "line: box2"\)/, "no lead yet");
	const seat = takeLock(join(w.state, "leads", "web"), "main", { train: "lead", step: 0, pid: process.pid });
	assert.ok(seat.ok);
	assert.equal((await order(lead, "two", "one")).code, 0);
	assert.deepEqual(names(), ["two", "one", "three"]);
	assert.equal((await order(lead, "three", "two")).code, 1);
	assert.equal((await order(w.as("B", web), "one", "two")).code, 1);
	assert.deepEqual(names(), ["two", "one", "three"]);
	// Its own project's entries in a clone and a worktree are its to order; an entry of another project's session in this repository is not.
	const own = { [SESSION_PROJECT]: "web" }, at = w.checkout("ai-eval-wt");
	await w.as("E", at, own)(...JOIN, "four");
	await w.as("F", web, { [SESSION_PROJECT]: "api" })(...JOIN, "five");
	assert.equal((await order(lead, "four", "two")).code, 0);
	assert.deepEqual(names(), ["one", "three", "four", "two", "five"].sort((x, y) => names().indexOf(x) - names().indexOf(y)));
	assert.ok(names().indexOf("four") < names().indexOf("two"));
	assert.match((await order(lead, "five", "one")).said, /«five» is of project api/);
	seat.release();
});

test("an entry lives as long as the pi of its session: the pid the session names, or the first process above the call that is no shell; a subagent is reached under its own intercom id", async (t) => {
	const env: Record<string, string> = {};
	turnMark({ on: () => {} } as never, { env, bossTurn: () => false });
	assert.equal(env[SESSION_PID], String(process.pid));
	assert.equal(callerPid(env, 1), process.pid);
	if (process.platform !== "win32") {
		const script = `import(${JSON.stringify(new URL("../src/server/turnargs.ts", import.meta.url).href)}).then((m) => console.log(m.callerPid({}, process.ppid)))`;
		assert.equal(Number(execFileSync("sh", ["-c", `sh -c '"$0" -e "$1"; :' "$0" "$1"; :`, process.execPath, script], { encoding: "utf8" })), process.pid, "through two shells");
	}
	const w = world(t);
	await w.as("child", undefined, { PI_SUBAGENT_ID: "run-1", PI_SUBAGENT_NAME: "gate-worker" })(...JOIN, "x");
	const e = w.line().look().holders[0]!.entry!;
	assert.deepEqual([e.session, e.to, e.name, e.pid], ["run-1", "child", "gate-worker", process.pid]);
});

test("join --at books a time and says so; a second booking of that time is refused with the first one's name, and a time that is unclear is a usage error", async (t) => {
	const w = world(t), at = new Date(Date.now() + 60 * 60_000), hm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
	const said = await w.as("duty")(...JOIN, "release", "--cap", "65m", "--at", hm);
	assert.equal(said.code, 0);
	assert.match(said.said, new RegExp(`^«release» joined on box2 as [0-9a-f]{8}: booked for (\\d+/\\d+ )?${hm}: it stands first from then on, and nothing starts before that could run into it, forecast: in .*\nsb wakes this session at its turn`));
	const other = await w.as("B")(...JOIN, "drill", "--at", hm);
	assert.equal(other.code, 1);
	assert.match(other.said, new RegExp(`^sb: «release» of duty \\(${w.id("release")}\\) has booked box2 for (\\d+/\\d+ )?${hm}, until .* at the latest: book another time, or join without --at\n$`));
	const long = await w.as("C")(...JOIN, "long", "--cap", "3h");
	assert.match(long.said, /^«long» joined on box2 as [0-9a-f]{8}: waiting for a booking: «long» \([0-9a-f]{8}\) waits until «release» of duty/);
	assert.match((await w.as("C")("start")).said, /it is not your turn on box2 yet: «long» .* waiting for a booking/);
	for (const bad of ["8", "soon", "2026-01-01T08:00"]) assert.equal((await w.as("C")(...JOIN, "x", "--at", bad)).code, 2, bad);
	assert.deepEqual(w.line().look().waiters.map((x) => x.entry.what), ["release", "long"]);
});

test("on Linux a joined entry names the birth of the caller's pi, with its pid", { skip: process.platform === "linux" ? false : "the birth is read on Linux only" }, async (t) => {
	const w = world(t);
	assert.equal((await w.as("A")(...JOIN, "UAT")).code, 0);
	assert.equal(w.line().look().holders[0]!.entry!.born, `${process.pid}/${birthOf(process.pid)}`);
});
