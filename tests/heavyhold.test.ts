import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { capDir, writeDevice } from "../src/capacity.ts";
import { heavyGuard } from "../src/heavyguard.ts";
import { changeHolds, type HeavyHold, holdReader, type HoldReadings, holdsFile, readHolds, readingsOf, releases } from "../src/heavyhold.ts";
import { heavyDirOf, type HeavyRequest, openTable, stateReadings } from "../src/heavyslots.ts";
import { lineOf } from "../src/lines.ts";
import { type HeavyIo, runHeavy } from "../src/server/heavycli.ts";
import { runHold } from "../src/server/holdcli.ts";
import { jobEnv } from "../src/server/jobrun.ts";
import { createLineWatch } from "../src/server/linewatch.ts";
import { lockDirOf } from "../src/server/trainlock.ts";
import { runTurn, type TurnIo } from "../src/server/turncli.ts";
import { TURN_BOSS, TURN_REMOTE, turnMark } from "../src/turnmark.ts";
import { sleep, until } from "./server-world.ts";

// A hold on heavy work (src/heavyhold.ts): a session, a tower or the boss stops the tests, builds and browser runs of the computer for a while. Every state folder here is the test's own.

const MIN = 60_000, HOUR = 60 * MIN, GB = 1e9, SKIP = process.platform === "win32" ? "process groups" : false;
const fast = (ms: number) => sleep(Math.min(ms, 20));
/** An environment of no session, and none of the run this test is in. */
const CLEAN: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(SB_(HEAVY|TURN|TIER|TODO|SESSION)|PI_|STRAW_BOSS_|STILL_GREEN)/.test(name)));

function world(t: TestContext) {
	const base = mkdtempSync(join(process.env.SB_TEST_ROOT!, "hold-")), state = join(base, "state");
	mkdirSync(state);
	const running: { stop(): void; code: Promise<number> }[] = []; // a failed test leaves no run waiting
	t.after(async () => { for (const r of running) r.stop(); await Promise.all(running.map((r) => r.code.catch(() => 1))); rmSync(base, { recursive: true, force: true }); });
	writeFileSync(join(state, "config.json"), JSON.stringify({ capacity: { heavySlots: 1, heavy: { add: ["suite\\.sh"] } } })); // `sh suite.sh` is a build
	writeFileSync(join(base, "suite.sh"), "echo $1 >> ran\n");
	const clock = { at: Date.now() }, now = () => clock.at, free = { bytes: 10 * GB, step: 3 as 1 | 2 | 3 }, readings: HoldReadings = { disk: () => free.bytes, memory: () => free.step }, logs: string[] = [];
	const log = (event: string, facts: object) => void logs.push(`${event} ${JSON.stringify(facts)}`), env = (session?: string, over: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ ...CLEAN, ...(session ? { PI_INTERCOM_SESSION_ID: session } : {}), ...over });
	const w = {
		base, state, clock, now, free, logs, env,
		/** `cli.mjs hold …` as a session, or from a plain terminal. */
		async hold(who: string | NodeJS.ProcessEnv | undefined, ...argv: string[]) {
			const said: string[] = [], code = await runHold(argv, { stateDir: state, env: typeof who === "object" ? who : env(who), now, readings, log, out: (x) => void said.push(x), err: (x) => void said.push(x) });
			return { code, said: said.join("") };
		},
		/** Starts one and gives its id. */
		async start(who: string | NodeJS.ProcessEnv | undefined, ...over: string[]) {
			const r = await w.hold(who, "start", "--scope", "all", "--why", "disk nearly full", "--until", "2h", ...over);
			assert.equal(r.code, 0, r.said);
			return readHolds(state).at(-1)!.id;
		},
		reader: () => holdReader(state, now, log, readings),
		table: (total = 1) => openTable({ dir: heavyDirOf(lockDirOf(state)), now, slots: () => ({ total, inForce: total, level: "green", rowAt: now() }), holds: w.reader(), log }),
		/** The bash guard of a session: what became of a command, as `run`, `held` or the refusal. */
		guard(session: string, o: { boss?: boolean; tower?: boolean; env?: NodeJS.ProcessEnv; tools?: string[] } = {}) {
			const on = new Map<string, ((event: never, ctx: never) => unknown)[]>(), table = w.table();
			heavyGuard({ on: (e: string, h: never) => void on.set(e, [...(on.get(e) ?? []), h]), ...(o.tools ? { getActiveTools: () => o.tools } : {}) } as never, { env: env(session, o.env), stateDir: state, table, bossTurn: () => o.boss ?? false, tower: () => o.tower ?? false, now, sleep: fast, node: "/node", cli: "/cli.mjs", threads: () => 0, log });
			let n = 0;
			const fire = async (name: string, event: object) => { let out: unknown; for (const h of on.get(name) ?? []) out = (await h(event as never, { cwd: base } as never)) ?? out; return out as { block?: boolean; reason?: string } | undefined; };
			return {
				table,
				async call(command: string, toolName = "bash") { const input = { command }, id = `c${++n}`, out = await fire("tool_call", { toolName, toolCallId: id, input }); return { id, input, reason: out?.block ? out.reason! : undefined }; },
				end: (id: string) => fire("tool_execution_end", { toolCallId: id }),
			};
		},
		ran: () => (existsSync(join(base, "ran")) ? readFileSync(join(base, "ran"), "utf8").trim().split("\n") : []),
		/** `heavy run` or `turn run` of `sh suite.sh <what>`, or of another program, as a session. */
		run(kind: "heavy" | "turn", what: string, o: { env?: NodeJS.ProcessEnv; program?: string[]; args?: string[] } = {}) {
			const said: string[] = [], program = o.program ?? ["sh", "suite.sh", what];
			let stop = () => {};
			const io: TurnIo & HeavyIo = { stateDir: state, env: env(`s-${what}`, o.env), out: (x) => void said.push(x), err: (x) => void said.push(x), cwd: base, now, sleep: fast, table: w.table(), threads: () => 0, signals: (leave) => (stop = () => leave("SIGTERM")) };
			const code = kind === "heavy" ? runHeavy(["run", "--class", "build", "--tier", "normal", "--session", `s-${what}`, "--name", what, ...(o.args ?? []), "--", ...program], io) : runTurn(["run", "--line", "mac", "--what", what, "--est", "10-20m", ...(o.args ?? []), "--", ...program], io);
			const r = { code, said, text: () => said.join(""), stop: () => stop() };
			running.push(r);
			return r;
		},
		line: () => lineOf(state, "mac", env(), now),
	};
	return w;
}
const req = (name: string, over: Partial<HeavyRequest> = {}): HeavyRequest => ({ session: `s-${name}`, name, label: name, class: "test", tier: "normal", head: "npm test", ...over });

test("a held suite is refused at once, with the owner, the reason, the end and the way out, and takes no slot; light work, deployments and the boss's own turn run", async (t) => {
	const w = world(t), id = await w.start("lead-session-1"), g = w.guard("worker-session"), { reason = "" } = await g.call("npm test");
	assert.match(reason, /^sb: not run, since this test run \(npm test\) is heavy work, and that is held now\./);
	assert.match(reason, new RegExp(`by lead-ses, ${id}, since \\d\\d:\\d\\d until [\\d/ :]+: disk nearly full\\. It is lead-ses's hold, not the boss's\\.`));
	assert.match(reason, new RegExp(`ask lead-ses by intercom \\(session lead-session-1\\) for an exception, which is \`.* hold except ${id} --session worker-session\``));
	assert.match(reason, /turn run --line NAME .* stands in line and starts by itself after the hold/);
	const without = (await w.guard("worker-session", { tools: ["bash"] }).call("npm test")).reason!;
	assert.match(without, /Start the same command again once the hold is over/); assert.doesNotMatch(without, /MonitorCreate/);
	assert.deepEqual([g.table.look().holders, g.table.look().waiters], [[], []]);
	for (const light of ["git status", "ls && cat notes.md", "npm install", "./scripts/deploy.sh staging", "make deploy", "npm run build && npm run deploy", "npm run build && vercel rollback"]) {
		const call = await g.call(light);
		assert.equal(call.reason, undefined, light);
		await g.end(call.id);
	}
	assert.equal((await w.guard("main", { boss: true }).call("npm test")).reason, undefined, "the boss's bypass");
	assert.match((await w.guard("main", { tower: true }).call("npm test")).reason ?? "", /held now/, "a tower may let itself through");
});

test("a hold the boss started says so, in his turn of a session or from his terminal", async (t) => {
	const w = world(t);
	const own = await w.start(w.env("lead-session-1", { [TURN_BOSS]: "1" }));
	assert.match((await w.guard("x").call("npm test")).reason!, /by the boss, through lead-ses.*The boss started it\..*ask lead-ses by intercom/s);
	await w.hold(undefined, "end", own);
	await w.start(undefined);
	const { reason } = await w.guard("x").call("npm test");
	assert.match(reason!, /by the boss, \w{8}, .*The boss started it\..*tell the boss, who started it in a terminal/s);
	assert.doesNotMatch(reason!, /not the boss's/);
	// The mark of his turn stands while a command that starts, changes or ends a hold runs, as for `turn run`.
	const on = new Map<string, (event: object) => unknown>(), env: NodeJS.ProcessEnv = {};
	turnMark({ on: (e: string, h: (event: object) => unknown) => void on.set(e, h) } as never, { env, bossTurn: () => true });
	on.get("tool_call")!({ toolName: "bash", toolCallId: "1", input: { command: "node cli.mjs hold list" } });
	assert.equal(env[TURN_BOSS], undefined);
	on.get("tool_call")!({ toolName: "bash", toolCallId: "2", input: { command: "node cli.mjs hold start --scope all" } });
	assert.equal(env[TURN_BOSS], "1");
});

test("a scope stops its class alone, and a MonitorCreate is left to its wrapper, which waits", async (t) => {
	const w = world(t);
	await w.start("lead-session-1", "--scope", "browser");
	const g = w.guard("x"), suite = await g.call("npm test");
	assert.equal(suite.reason, undefined);
	await g.end(suite.id);
	assert.match((await g.call("npx playwright screenshot a b")).reason!, /this browser run/);
	const monitor = await g.call("npx playwright screenshot a b", "MonitorCreate");
	assert.deepEqual([monitor.reason, / heavy run --class browser /.test(monitor.input.command)], [undefined, true]);
});

test("a second call of a batch does not go in on the slot of the first once a hold stands, and the first goes on", async (t) => {
	const w = world(t), g = w.guard("x"), first = await g.call("npm test");
	assert.equal(first.reason, undefined);
	await w.start("lead-session-1");
	assert.match((await g.call("npm run build")).reason!, /this build run/);
	assert.equal(g.table.look().holders.length, 1, "work that runs goes on");
	await g.end(first.id);
	assert.equal(g.table.look().holders.length, 0);
});

test("a call that waits for a slot when a hold begins is refused then", async (t) => {
	const w = world(t), first = w.table().ticket(req("first")).try().held!, g = w.guard("x"), call = g.call("npm test");
	await until(() => g.table.look().waiters.length === 1, "it waits");
	await w.start("lead-session-1");
	assert.match((await call).reason!, /held now/);
	assert.equal(g.table.look().waiters.length, 0);
	first.release();
});

test("an exception lets its session through, or only its commands with a text; another session stays held", async (t) => {
	const w = world(t), id = await w.start("lead-session-1");
	assert.equal((await w.hold("lead-session-1", "except", "--session", "worker-a-1234")).code, 0);
	assert.equal((await w.hold("lead-session-1", "except", id, "--session", "worker-b-1234", "--with", "tests/one.test.ts")).code, 0);
	const a = w.guard("worker-a-1234"), b = w.guard("worker-b-1234");
	const suite = await a.call("npm test");
	assert.equal(suite.reason, undefined);
	await a.end(suite.id);
	assert.match((await b.call("npm test")).reason!, /held now/);
	const one = await b.call("npm test -- tests/one.test.ts");
	assert.equal(one.reason, undefined);
	await b.end(one.id);
	assert.match((await w.guard("worker-c-1234").call("npm test -- tests/one.test.ts")).reason!, /held now/);
	assert.equal((await w.guard("pi-session", { env: { PI_SUBAGENT_ID: "worker-a-1234" } }).call("npm test")).reason, undefined, "a subagent by its run's id");
	assert.match((await w.hold(undefined, "list")).said, /let through: worker-a-1234, worker-b-1234 for «tests\/one\.test\.ts»/);
});

test("a hold ends at its time by the clock alone, whoever looks: a restart or a sleep neither loses nor prolongs it", async (t) => {
	const w = world(t);
	await w.start("lead-session-1", "--until", "2h");
	w.clock.at += 2 * HOUR - 1;
	assert.equal(w.reader().standing().length, 1, "read anew, as after a restart");
	assert.match((await w.guard("x").call("npm test")).reason!, /held now/);
	w.clock.at += 1;
	assert.deepEqual(w.reader().standing(), []);
	assert.equal((await w.guard("x").call("npm test")).reason, undefined);
	assert.match((await w.hold(undefined, "list")).said, /no hold on heavy work stands/);
});

test("--disk ends a hold once so much is free, and a disk that fills again does not bring it back", async (t) => {
	const w = world(t), id = await w.start("lead-session-1", "--disk", "40G");
	w.free.bytes = 39.9 * GB;
	assert.match((await w.guard("x").call("npm test")).reason!, /at the latest, or once 40 GB are free/);
	w.free.bytes = 40 * GB;
	assert.deepEqual(w.reader().standing(), []);
	w.free.bytes = 5 * GB;
	assert.deepEqual(w.reader().standing(), []);
	assert.equal((await w.guard("x").call("npm test")).reason, undefined);
	assert.deepEqual([readHolds(w.state)[0]!.ended?.why, w.logs.filter((l) => l === `hold-ended ${JSON.stringify({ id, why: "disk" })}`).length], ["disk", 1]);
	w.free.bytes = 50 * GB;
	const at = await w.hold("lead-session-1", "start", "--scope", "all", "--why", "x", "--until", "1h", "--disk", "40G");
	assert.deepEqual([at.code, /50 GB are free already/.test(at.said)], [1, true]);
});

test("--pressure ends a hold once the memory is at that step or below, as the server's device row has it; no fresh row ends nothing", async (t) => {
	const w = world(t);
	await w.start("lead-session-1", "--pressure", "1");
	w.free.step = 2;
	assert.equal(w.reader().standing().length, 1);
	w.free.step = 1;
	assert.deepEqual(w.reader().standing(), []);
	const real = readingsOf(w.state, w.now), row = (over: object) => writeDevice(capDir(join(w.state, "board")), { v: 1, at: w.now(), points: 0, load1: 1, cores: 8, mains: [], ...over } as never);
	assert.equal(real.memory(), undefined);
	for (const [facts, step] of [[{ memPct: 35 }, 1], [{ memPct: 35, swapGrowPct: 2 }, 2], [{ memPct: 20 }, 2], [{ memPct: 9 }, 3], [{ memPct: 35, psiFull60: 3 }, 3], [{}, undefined]] as const) (row(facts), assert.equal(real.memory(), step, JSON.stringify(facts)));
	row({ memPct: 35 });
	w.clock.at += 6 * MIN;
	assert.equal(real.memory(), undefined);
	assert.ok(real.disk()! > 0, "the free space where the state folder lies");
});

test("a record that does not read holds nobody and logs one line; one bad hold in it leaves the others", async (t) => {
	const w = world(t);
	await w.start("lead-session-1");
	const file = holdsFile(w.state), text = readFileSync(file, "utf8");
	w.logs.length = 0;
	writeFileSync(file, text.slice(0, 40));
	const g = w.guard("x");
	for (let i = 0; i < 3; i++) { const call = await g.call("npm test"); assert.equal(call.reason, undefined); await g.end(call.id); }
	assert.equal(w.logs.filter((l) => l.startsWith("hold-unreadable ")).length, 1);
	const read = JSON.parse(text) as { holds: HeavyHold[] };
	writeFileSync(file, JSON.stringify({ v: 1, holds: [{ id: "x" }, ...read.holds, { ...read.holds[0], id: "far", until: w.now() + 7 * HOUR }] }));
	assert.deepEqual(w.reader().standing().map((h) => h.id), [read.holds[0]!.id], "nor does one that ends later than any may");
});

test("a main, a tower or the boss may start one; a subagent or a teammate's turn may not; each needs an end within 6 hours", async (t) => {
	const w = world(t), args = ["start", "--scope", "all", "--why", "disk"], none = () => assert.deepEqual(readHolds(w.state), []);
	const child = await w.hold(w.env("main", { PI_SUBAGENT_ID: "run-1" }), ...args, "--until", "1h");
	assert.deepEqual([child.code, /a subagent neither starts nor changes a hold/.test(child.said)], [1, true]);
	assert.equal((await w.hold(w.env("main", { [TURN_REMOTE]: "1" }), ...args, "--until", "1h")).code, 1);
	none();
	for (const [until, why] of [[[], /needs --until/], [["--until", "7h"], /ends within 6 h/], [["--until", "soon"], /neither a time/], [["--until", "1h", "--disk", "lots"], /not a size/], [["--until", "1h", "--pressure", "3"], /neither 1/]] as const) {
		const r = await w.hold("main", ...args, ...until);
		assert.deepEqual([r.code, why.test(r.said)], [2, true], r.said);
	}
	assert.equal((await w.hold("main", "start", "--scope", "install", "--why", "x", "--until", "1h")).code, 2);
	none();
	await w.start("main");
	await w.start(w.env("tower", { STRAW_BOSS_ROLE: "tower" }));
	await w.start(undefined);
	assert.deepEqual(readHolds(w.state).map((h) => [h.session, Boolean(h.tower), Boolean(h.boss)]), [["main", false, false], ["tower", true, false], ["terminal", false, true]]);
	writeFileSync(join(w.state, "config.json"), JSON.stringify({ capacity: { heavySlots: 0 } }));
	assert.match((await w.hold("main", ...args, "--until", "1h")).said, /heavy slots of this computer are off/);
});

test("the owner, a tower or the boss ends a hold or lets somebody through, and only the owner extends it, by the same limit", async (t) => {
	const w = world(t), id = await w.start("lead-session-1", "--until", "5h"), tower = w.env("tower", { STRAW_BOSS_ROLE: "tower" });
	for (const argv of [["end", id], ["except", id, "--session", "other-session"], ["extend", id, "--until", "6h"]]) {
		const r = await w.hold("other-session", ...argv);
		assert.deepEqual([r.code, /lead-ses's hold/.test(r.said)], [1, true], argv.join(" "));
		assert.equal((await w.hold(w.env("lead-session-1", { PI_SUBAGENT_ID: "run-1" }), ...argv)).code, 1);
	}
	assert.equal((await w.hold(tower, "extend", id, "--until", "6h")).code, 1);
	assert.equal((await w.hold(tower, "except", id, "--session", "other-session")).code, 0);
	assert.equal((await w.hold("lead-session-1", "extend", id, "--until", "7h")).code, 2);
	w.clock.at += 4 * HOUR;
	assert.equal((await w.hold("lead-session-1", "extend", "--until", "6h")).code, 0, "6 hours from now");
	assert.equal(w.reader().standing()[0]!.until, w.now() + 6 * HOUR);
	assert.equal((await w.hold(undefined, "end")).code, 0);
	assert.deepEqual([w.reader().standing(), readHolds(w.state)[0]!.ended], [[], { at: w.now(), why: "by", by: "the boss" }]);
	assert.match((await w.hold("lead-session-1", "end", id)).said, /no hold on heavy work stands/);
});

test("heavy run waits for the end, says why once, lets others pass, and then runs", { skip: SKIP }, async (t) => {
	const w = world(t), id = await w.start("lead-session-1", "--scope", "build"), run = w.run("heavy", "nightly");
	await until(() => w.table().look().waiters.length === 1 && run.said.length > 1, "it waits");
	const other = w.table().ticket(req("other")).try();
	assert.ok(other.held, "a test passes a build that is held, and takes the free slot");
	other.held.release();
	await sleep(150);
	assert.deepEqual([w.ran(), run.said.filter((x) => /disk nearly full\. It is lead-ses's hold, not the boss's\. This keeps its place/.test(x)).length], [[], 1]);
	assert.match(run.text(), /"message":"waiting: held by lead-ses until/);
	await w.hold("lead-session-1", "end", id);
	assert.deepEqual([await run.code, w.ran()], [0, ["nightly"]]);
});

test("a queued turn keeps its place while a hold stands and starts after its end; a light one passes, and the list shows the hold", { skip: SKIP }, async (t) => {
	const w = world(t), id = await w.start("lead-session-1"), a = w.run("turn", "first");
	await until(() => w.line().look().waiters.some((x) => x.held === id), "the first is held");
	w.clock.at++; // it came later
	const b = w.run("turn", "second");
	await until(() => w.line().look().waiters.filter((x) => x.held === id).length === 2, "both are held");
	assert.equal(await w.run("turn", "light", { program: ["sh", "-c", "echo light >> ran"] }).code, 0);
	assert.deepEqual([w.ran(), w.line().look().waiters.map((x) => x.entry.what), w.line().look().holders], [["light"], ["first", "second"], []]);
	assert.equal(a.said.filter((x) => /This keeps its place and starts after that/.test(x)).length, 1);
	const list: string[] = [];
	await runTurn(["list"], { stateDir: w.state, env: w.env(), now: w.now, out: (x) => void list.push(x), err: () => {} });
	assert.match(list.join(""), /^heavy work held \(all\) by lead-ses, \w{8}, since .*: disk nearly full\n.*– «first» .* held by lead-ses until /s);
	await w.hold("lead-session-1", "end");
	assert.deepEqual([await a.code, await b.code, w.ran()], [0, 0, ["light", "first", "second"]]);
});

test("a turn that waits for its heavy slot when a hold begins gives the line back, and starts after the hold", { skip: SKIP }, async (t) => {
	const w = world(t), slot = w.table().ticket(req("elsewhere")).try().held!, a = w.run("turn", "suite");
	await until(() => w.table().look().waiters.length === 1, "it has its turn and waits for a slot");
	await w.start("lead-session-1");
	await until(() => w.line().look().holders.length === 0 && w.line().look().waiters.length === 1, "it stands in line again");
	assert.equal(await w.run("turn", "light", { program: ["sh", "-c", "echo light >> ran"] }).code, 0);
	slot.release();
	await w.hold("lead-session-1", "end");
	assert.deepEqual([await a.code, w.ran()], [0, ["light", "suite"]]);
});

test("a session that waits in lines is told once when a hold starts and once when it is over, however many entries it has; one that came later hears only of the end", { skip: SKIP }, async (t) => {
	const w = world(t), said: string[] = [], make = () => createLineWatch({ names: () => ["mac"], open: () => w.line(), now: w.now, log: () => {}, cli: "node sb.mjs", sessions: async () => [], head: (s) => s, startOf: async () => undefined, holds: () => readHolds(w.state), tell: async (to, text) => (said.push(`${to}: ${text}`), true), tellTower: async () => true });
	const own = { PI_INTERCOM_SESSION_ID: "worker-session" }, front = w.table().ticket(req("elsewhere")).try().held!, busy = w.run("turn", "busy", { env: { PI_INTERCOM_SESSION_ID: "other-session" } });
	await until(() => w.table().look().waiters.length === 1, "the line is in use"); // its own slot is taken
	const runs: ReturnType<typeof w.run>[] = [];
	for (const what of ["one", "two"]) {
		w.clock.at++;
		runs.push(w.run("turn", what, { env: own }));
		await until(() => w.line().look().waiters.length === runs.length, `${what} waits`);
	}
	let watch = make();
	await watch.tick();
	assert.equal(said.length, 0);
	w.clock.at += 1000;
	await w.start("lead-session-1");
	await until(() => w.line().look().waiters.filter((x) => x.held).length === 3, "all are held");
	const late = w.run("turn", "late", { env: { PI_INTERCOM_SESSION_ID: "later-session" } });
	await until(() => w.line().look().waiters.filter((x) => x.held).length === 4, "one more");
	for (let i = 0; i < 3; i++) await watch.tick();
	watch = make(); // a restarted server
	await watch.tick();
	assert.deepEqual(said.map((x) => x.split(":")[0]).sort(), ["other-session", "worker-session"]);
	assert.match(said.find((x) => x.startsWith("worker"))!, /^worker-session: sb: heavy work held \(all\) by lead-ses, .*: disk nearly full\. «one» on mac, «two» on mac keep their places and start after that\. Nothing to do\. If it cannot wait, ask lead-ses by intercom/);
	said.length = 0;
	await w.hold("lead-session-1", "end");
	await until(() => w.line().look().waiters.every((x) => x.entry.hold === undefined), "each has looked");
	for (let i = 0; i < 3; i++) await watch.tick();
	const heard = said.map((x) => x.split(":")[0]);
	assert.deepEqual([...new Set(heard)].length, heard.length, said.join("\n"));
	assert.ok(heard.includes("worker-session") && heard.includes("later-session"));
	assert.match(said.find((x) => x.startsWith("later"))!, /lead-ses's hold on heavy work is over \(ended by lead-ses\), so «late» on mac waits only for its turn now/);
	front.release();
	await Promise.all([busy, ...runs, late].map((r) => r.code));
	await watch.tick();
	assert.equal(said.length, heard.length);
});

test("the holds of a state folder are what its own tables read, and a change of the file is one step", async (t) => {
	const w = world(t), id = await w.start("lead-session-1");
	const real = openTable({ dir: heavyDirOf(lockDirOf(w.state)), ...stateReadings(w.state, w.now), now: w.now });
	assert.deepEqual(real.look().holds?.map((h) => h.id), [id]);
	assert.throws(() => changeHolds(w.state, w.now(), (all) => { all.length = 0; throw new Error("no"); }), /no/);
	assert.deepEqual([readHolds(w.state).map((h) => h.id), existsSync(join(dirname(holdsFile(w.state)), "holds.lock"))], [[id], false]);
	w.clock.at += 27 * HOUR;
	changeHolds(w.state, w.now(), () => {});
	assert.deepEqual(readHolds(w.state), [], "an ended one stays a day");
});

test("a deployment or a rollback is told by the name of its program or script, or by a release tool that does it, and never by a word beside them", () => {
	const yes = ["./scripts/deploy.sh prod", "bash deploy.sh", "node scripts/deploy.mjs", "sudo ./rollback", "npm run rollback", "yarn deploy", "bun run scripts/deploy.ts",
		"make deploy", "make rollback", "npm run build && make -C ops deploy", "make -C ops ENV=prod rollback", "npm run build && npm run deploy", "npm run build && npm run -w web deploy", "npm run build && npm -w web run deploy", "npm run build && pnpm --filter web run deploy", "npm run build && yarn run deploy",
		"npm run build && vercel --prod", "vercel --cwd web --prod", "npm run build && vercel redeploy", "npm run build && vercel rollback", "npx vercel@latest deploy", "pnpm dlx wrangler deploy", "wrangler pages deploy dist", "wrangler rollback", "netlify deploy", "fly -a web deploy", "npm test && firebase deploy", "kubectl -n web rollout undo deployment/api", "npm test && kubectl rollout restart deployment/api"];
	const no = ["npm test; true deploy", "npm test && chmod +x deploy", "npm test && ssh deploy uptime", "npm test && docker logs deploy", "npm test && node scripts/deploy-check.js", "npm test && kubectl rollout status web", "npm test && ./deploy.sh --help", "npm test && npm run deploy:docs", "npm test && make deploy --help",
		"npm test && mpi release deploy", "npm test && vercel build --prod", "npm test && vercel logs deploy", "npm test && vercel --cwd deploy ls", "make -C deploy test", "npm run check-deploy", "node --test scripts/deploy.ts",
		"npm test -- deploy", "npm run test:deploy", "vitest deploy", "cd deploy && npm test", "git push origin deploy && npm test", "rm -rf deploy; npm run build", "npm run build", "npm test && git push"];
	assert.deepEqual([yes.filter((c) => !releases(c)), no.filter(releases)], [[], []]);
});

test("the boss's own turn in a tower's pane passes a hold, in a bash call and in a monitor", async (t) => {
	const w = world(t);
	await w.start("lead-session-1");
	const g = w.guard("tower", { boss: true, tower: true }), monitor = await g.call("npm test", "MonitorCreate");
	assert.deepEqual([(await g.call("npm test")).reason, / --bypass boss /.test(monitor.input.command)], [undefined, true]);
});

test("a teammate's link job neither starts nor ends a hold, though its shell is of no session", async (t) => {
	const w = world(t), job = jobEnv(w.env("server"), { id: "0".repeat(32), request: { tier: "normal" } } as never), start = await w.hold(job, "start", "--scope", "all", "--why", "x", "--until", "1h");
	assert.deepEqual([start.code, /teammate/.test(start.said), readHolds(w.state)], [1, true, []]);
	const id = await w.start("lead-session-1");
	assert.deepEqual([(await w.hold(job, "end", id)).code, w.reader().standing().length], [1, 1]);
});

test("an end that somebody else set is not shown as the boss's word, and his own is", async (t) => {
	const w = world(t), boss = w.env("lead-session-1", { [TURN_BOSS]: "1" }), refusal = async () => (await w.guard("x").call("npm test")).reason!;
	await w.start(boss);
	w.clock.at += HOUR;
	assert.equal((await w.hold("lead-session-1", "extend", "--until", "4h")).code, 0);
	assert.match(await refusal(), /by the boss, through lead-ses, .* until [\d/ :]+, extended by lead-ses: disk nearly full\. The boss started it, until [\d/ :]+; the later end is lead-ses's, not his\./);
	const first = /The boss started it, until ([\d/ :]+);/.exec(await refusal())![1];
	assert.equal((await w.hold("lead-session-1", "extend", "--until", "5h")).code, 0);
	assert.equal(/The boss started it, until ([\d/ :]+);/.exec(await refusal())![1], first, "his end, not that of the first extension");
	assert.equal((await w.hold(boss, "extend", "--until", "6h")).code, 0);
	assert.match(await refusal(), /The boss started it\./);
	assert.doesNotMatch(await refusal(), /extended by/);
});

test("an exception by the start of an id is refused when more than one known session begins so", async (t) => {
	const w = world(t), agent = join(w.base, "agent"), me = w.env("lead-session-1", { PI_CODING_AGENT_DIR: agent }), id = await w.start("lead-session-1");
	for (const [folder, session] of [["--a--", "0198aaaa-1111"], ["--b--", "0198aaaa-2222"], ["--b--", "0198bbbb-3333"]] as const) (mkdirSync(join(agent, "sessions", folder), { recursive: true }), writeFileSync(join(agent, "sessions", folder, `2026-12-28T08-23-18-212Z_${session}.jsonl`), ""));
	const two = await w.hold(me, "except", id, "--session", "0198aaaa");
	assert.deepEqual([two.code, /fits 2 sessions: 0198aaaa-1111, 0198aaaa-2222/.test(two.said), readHolds(w.state)[0]!.except], [1, true, []], two.said);
	for (const one of ["0198aaaa-1111", "0198bbbb"]) assert.equal((await w.hold(me, "except", id, "--session", one)).code, 0, one);
});

test("--with needs 4 characters", async (t) => {
	const w = world(t), id = await w.start("lead-session-1");
	for (const text of ["a", "abc", "  a   "]) assert.equal((await w.hold("lead-session-1", "except", id, "--session", "worker-a-1234", "--with", text)).code, 2, text);
	assert.equal((await w.hold("lead-session-1", "except", id, "--session", "worker-a-1234", "--with", "unit")).code, 0);
});

test("--with is compared with the command as it was typed too, before sb makes its path absolute or quotes it", { skip: SKIP }, async (t) => {
	const w = world(t);
	await w.start("lead-session-1");
	writeFileSync(join(w.base, "my-suite.sh"), "#!/bin/sh\necho mine >> ran\n", { mode: 0o755 });
	for (const [session, text] of [["s-mine", "./my-suite.sh"], ["s-words", "suite.sh two words"]] as const) assert.equal((await w.hold("lead-session-1", "except", "--session", `${session}`.padEnd(8, "x"), "--with", text)).code, 0);
	const mine = w.run("turn", "mine", { env: { PI_SESSION_ID: "s-minexx" }, program: ["./my-suite.sh"] });
	await until(() => w.ran().includes("mine"), "the turn runs through the hold");
	assert.equal(await mine.code, 0);
	const words = w.run("heavy", "words", { env: { PI_SESSION_ID: "s-wordsx" }, program: ["sh", "suite.sh", "two words"] });
	await until(() => w.ran().length === 2, "the heavy run does too");
	assert.equal(await words.code, 0);
});
