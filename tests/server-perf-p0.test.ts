import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createProcs, type ProcsDeps } from "../src/server/procs.ts";
import type { KillReport } from "../src/procs/kill.ts";
import type { Proc } from "../src/procs/table.ts";
import { fakeClock } from "./fake-clock.ts";

// Phase P0 of docs/specs/2026-12-03-priority-load.md: the sb server's own cost. Each case counts the work a fake world was asked for (ps reads, environment reads, file writes, Herdr requests),
// so a fix that is reverted turns its case red.

const NOW = Date.parse("2026-12-03T04:00:00Z");
/** `ps -o lstart` text (UTC) for a time `agoMs` before NOW. */
const lstart = (agoMs: number) => {
	const d = new Date(NOW - agoMs), day = d.toUTCString().slice(0, 3), mon = d.toUTCString().slice(8, 11), pad = (n: number) => String(n).padStart(2, "0");
	return `${day} ${mon} ${String(d.getUTCDate()).padStart(2, " ")} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} ${d.getUTCFullYear()}`;
};
const P = (pid: number, ppid: number, over: Partial<Proc> = {}): Proc => ({ pid, ppid, pgid: pid, uid: 501, started: lstart(3_600_000), cpu: 0, comm: "/usr/bin/node", zombie: false, ...over });
const dirs: string[] = [];
let dir: string;
beforeEach(() => void dirs.push((dir = mkdtempSync(join(tmpdir(), "psb-perf-")))));
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function procsWorld(over: Partial<ProcsDeps> = {}) {
	const clock = fakeClock(NOW);
	const w = { table: [P(100, 1), P(101, 100), ...Array.from({ length: 48 }, (_, i) => P(1000 + i, 1))] as Proc[], asked: [] as number[][], reads: 0, log: [] as { event: string; facts: Record<string, unknown> }[], clock };
	const procs = createProcs({
		dir, now: clock.now, log: (event, facts) => w.log.push({ event, facts }), self: [9000], platform: "darwin",
		read: async () => (w.reads++, w.table.map((p) => ({ ...p }))), startOf: (pid) => w.table.find((p) => p.pid === pid)?.started,
		cwds: async () => new Map(), markers: async (pids) => (w.asked.push([...pids]), new Map()), inode: () => "1",
		checkout: () => ({ kind: "none" }), real: (p) => p, exists: () => true, panes: async () => [], workspaces: async () => [],
		reap: async (refs): Promise<KillReport> => ({ termed: refs.length, killed: 0, skipped: 0, groups: 0, left: [] }),
		...over,
	});
	return { w, procs };
}

test("S1: a reap reads the environment of the processes it has not seen, a pid whose program changed again, and a young one again", async () => {
	const { w, procs } = procsWorld();
	await procs.hello({ pid: 100, id: "w1" });
	await procs.reapOwner("w1").catch(() => undefined); // alive: refused before any read
	w.table = w.table.filter((p) => p.pid !== 100);
	await procs.reapOwner("w1");
	assert.equal(w.asked.length, 1);
	assert.equal(w.asked[0]!.length, 49, "the first reap reads every live process once");
	// a second owner ends: nothing new, so no environment is read at all
	w.table.push(P(200, 1));
	await procs.hello({ pid: 200, id: "w2" });
	w.table = w.table.filter((p) => p.pid !== 200);
	const before = w.asked.length;
	await procs.reapOwner("w2");
	assert.deepEqual(w.asked.slice(before), [], "no read: every process was seen");
	// two new processes, one exec (same pid and start time, another program), and one that started a second ago
	w.table.push(P(300, 1), P(301, 300), P(302, 1, { started: lstart(500) }));
	w.table = w.table.map((p) => (p.pid === 1005 ? { ...p, comm: "/bin/zsh" } : p));
	w.table.push(P(400, 1));
	await procs.hello({ pid: 400, id: "w3" });
	w.table = w.table.filter((p) => p.pid !== 400);
	await procs.reapOwner("w3");
	assert.deepEqual(w.asked.at(-1)!.sort((a, b) => a - b), [300, 301, 302, 1005]);
	// the young one's "no marker" was not kept; the others were
	w.table.push(P(500, 1));
	await procs.hello({ pid: 500, id: "w4" });
	w.table = w.table.filter((p) => p.pid !== 500);
	await procs.reapOwner("w4");
	assert.deepEqual(w.asked.at(-1), [302]);
});

test("S2: a hello of a pid in the last table reads no table; a repeated hello of a live owner skips the protected set; a newer pid gets a fresh table", async () => {
	let protects = 0;
	const { w, procs } = procsWorld({ protect: async () => (protects++, []) });
	await procs.tick();
	const reads = w.reads;
	await procs.hello({ pid: 100, id: "w1", started: lstart(3_600_000) });
	assert.equal(w.reads, reads, "the start time came from the tick's table");
	assert.equal(protects, 1, "the first hello is checked against the protected set");
	for (let i = 0; i < 5; i++) await procs.hello({ pid: 100, id: "w1", started: lstart(3_600_000) });
	assert.equal(w.reads, reads, "a beat's hello again reads nothing");
	assert.equal(protects, 1);
	w.table.push(P(600, 1, { started: lstart(1000) }));
	await procs.hello({ pid: 600, id: "w6", started: lstart(1000) });
	assert.equal(w.reads, reads + 1, "a pid newer than the last table gets a fresh one");
	await assert.rejects(procs.hello({ pid: 100, id: "w1", started: lstart(10) }), /start time/);
});

test("S2: the tick goes to 30 s after one slow tick, at any tick, and back to 10 s after 10 fast ones in a row", async () => {
	let slow = false;
	const clock = fakeClock(NOW);
	const { w, procs: p2 } = procsWorld({ read: async () => (slow && clock.advance(1500), [P(100, 1)]), now: clock.now });
	await p2.start();
	assert.equal(p2.tickMs(), 10_000);
	for (let i = 0; i < 3; i++) await p2.tick();
	slow = true;
	await p2.tick();
	slow = false;
	assert.equal(p2.tickMs(), 30_000, "a tick that turned slow after the start moves the rate");
	for (let i = 0; i < 9; i++) await p2.tick();
	assert.equal(p2.tickMs(), 30_000, "nine fast ticks are not enough");
	await p2.tick();
	assert.equal(p2.tickMs(), 10_000);
	assert.deepEqual(w.log.filter((l) => l.event === "procs-tick-rate").map((l) => l.facts.everyMs), [30_000, 10_000]);
});

test("S2: owners.json is written once over 6 ticks whose only change is a snapshot, and the last change is written at the exit", async () => {
	const { w, procs } = procsWorld();
	const file = join(dir, "procs", "owners.json");
	const snap = () => (JSON.parse(readFileSync(file, "utf8")) as { owners: { snapshot: unknown[] }[] }).owners[0]!.snapshot.length;
	await procs.hello({ pid: 100, id: "w1" });
	const seen = [snap()];
	for (let i = 0; i < 6; i++) {
		w.table.push(P(700 + i, 100));
		w.clock.advance(10_000);
		await procs.tick();
		if (snap() !== seen.at(-1)) seen.push(snap());
	}
	assert.deepEqual(seen, [0, 7], "one write in the minute: the hello's, then the sixth tick's");
	w.table.push(P(800, 100));
	w.clock.advance(10_000);
	await procs.tick();
	assert.equal(snap(), 7, "not yet: the last write was 10 s ago");
	procs.flush();
	assert.equal(snap(), 8, "the exit writes what waited");
	await procs.hello({ pid: 1000, id: "w2" });
	assert.equal((JSON.parse(readFileSync(file, "utf8")) as { owners: unknown[] }).owners.length, 2, "a new owner is written at once");
});

test("S3: the auto backstop reads the net only once a relayed dialog has been open for 30 s", async () => {
	const { createAutoMode } = await import("../src/server/automode.ts");
	const { BACKSTOP_MS, createBackstop } = await import("../src/server/autoback.ts");
	const clock = fakeClock(NOW);
	const auto = createAutoMode({ dir, now: clock.now, log: () => {} });
	auto.start();
	auto.switchOn({ via: "pi", name: "test" });
	let ids: string[] = [], reads = 0;
	const back = createBackstop({ auto, now: clock.now, read: async () => void reads++, open: () => ids, answerable: () => [], send: async () => ({}), tell: async () => ({}) });
	for (let i = 0; i < 12; i++) (await back.tick(), clock.advance(5000));
	assert.equal(reads, 0, "no dialog: a minute of ticks reads nothing");
	ids = ["d1"];
	await back.tick();
	clock.advance(BACKSTOP_MS - 1);
	await back.tick();
	assert.equal(reads, 0, "not before the dialog has waited 30 s");
	clock.advance(1);
	await back.tick();
	assert.equal(reads, 1);
	ids = [];
	await back.tick();
	assert.equal(reads, 1, "it closed: no read");
});

test("S3: the server's world is one session.snapshot request per reading", async () => {
	const { serverWorld } = await import("../src/server/headless.ts");
	const calls: string[] = [];
	const call = (async (method: string) => (calls.push(method), { snapshot: { panes: [], workspaces: [], tabs: [] } })) as never;
	const world = serverWorld({}, call);
	await world();
	await world("w1");
	assert.deepEqual(calls, ["session.snapshot", "session.snapshot"]);
});

test("S3: the timers' readings share one in flight or one younger than 2 s; a page's reading is always its own, and a timer takes it", async () => {
	const { netSource } = await import("../src/net.ts");
	let worlds = 0, sessions = 0;
	const net = netSource({ run: async () => "{}", world: async () => (worlds++, { panes: [], workspaces: [], tabs: [] }), sessions: async () => (sessions++, []) });
	const real = Date.now;
	let t = NOW;
	Date.now = () => t;
	try {
		await Promise.all([net.recent(2000), net.recent(2000)]);
		assert.equal(worlds, 1, "two at once share one");
		t += 1999;
		await net.recent(2000);
		assert.equal(worlds, 1, "a reading 1.999 s old is shared");
		t += 1;
		await net.recent(2000);
		assert.equal(worlds, 2, "2 s old: a new one");
		await net.read();
		await net.read();
		assert.equal(worlds, 4, "a page reads afresh each time");
		await net.recent(2000);
		assert.equal(worlds, 4, "and the timer takes the page's");
	} finally {
		Date.now = real;
	}
});

test("S4: the server's clients get 20 s to answer a heartbeat unless the user set it, and each drop says why", async () => {
	const { dropReason, heartbeatWindow, LIVENESS_TIMEOUT_MS } = await import("../src/server/intercom.ts");
	const vars: NodeJS.ProcessEnv = {};
	heartbeatWindow(vars);
	assert.equal(vars.PI_INTERCOM_LIVENESS_TIMEOUT_MS, String(LIVENESS_TIMEOUT_MS));
	assert.equal(LIVENESS_TIMEOUT_MS, 20_000);
	const mine: NodeJS.ProcessEnv = { PI_INTERCOM_LIVENESS_TIMEOUT_MS: "9000" };
	heartbeatWindow(mine);
	assert.equal(mine.PI_INTERCOM_LIVENESS_TIMEOUT_MS, "9000");
	assert.deepEqual(dropReason(new Error("List sessions timeout")), { why: "heartbeat-timeout", text: "List sessions timeout" });
	assert.deepEqual(dropReason(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })), { why: "socket-EPIPE", text: "write EPIPE" });
	assert.deepEqual(dropReason(new Error("Client disconnected")), { why: "closed", text: "Client disconnected" });
});

test("S4: loadIntercom sets the heartbeat window before it makes a client", async () => {
	const { loadIntercom } = await import("../src/server/intercom.ts");
	const { mkdirSync, writeFileSync } = await import("node:fs");
	const root = join(dir, "agent", "npm", "node_modules", "pi-straw-boss"), intercom = join(dir, "agent", "npm", "node_modules", "pi-intercom");
	for (const [file, text] of [[join(root, "package.json"), "{}"], [join(intercom, "package.json"), JSON.stringify({ version: "0.19.0" })], [join(intercom, "broker", "client.ts"), ""]] as const) (mkdirSync(join(file, ".."), { recursive: true }), writeFileSync(file, text));
	const clientVars: NodeJS.ProcessEnv = {};
	let seen: string | undefined;
	const tsImport = async (specifier: string) => (specifier.endsWith("client.ts") ? { IntercomClient: class { constructor() { seen = clientVars.PI_INTERCOM_LIVENESS_TIMEOUT_MS; } } } : specifier.endsWith("spawn.ts") ? { spawnBrokerIfNeeded: async () => undefined } : { loadConfig: () => ({ brokerCommand: "b", brokerArgs: [] }) });
	const mod = await loadIntercom({ env: { PI_CODING_AGENT_DIR: join(dir, "agent") }, root, tsImport, clientEnv: clientVars });
	await mod.connect();
	assert.equal(seen, "20000");
});

test("S4: a tower identity whose broker went away registers again only on the server's new connection, never on the closing broker", async () => {
	const { TowerWorld } = await import("./tower-world.ts");
	const { StubClient } = await import("./intercom-fakes.ts");
	const { sleep, until } = await import("./server-world.ts");
	const { callControl } = await import("../src/server/socket.ts");
	const world = new TowerWorld();
	world.setFlag(true);
	try {
		let down = false;
		const attempts: string[] = [];
		const s = await world.start({
			sleep: async (ms) => sleep(Math.min(ms, 20)),
			intercom: async () => ({ dir: "/fake/pi-intercom", version: "0.19.0", connect: async () => {
				const c = new StubClient(), connect = c.connect.bind(c);
				c.connected = false; // as pi-intercom's client: not connected until its register is answered
				c.listSessions = async () => world.sessions;
				c.connect = async (session, id) => {
					attempts.push(`${id}${down ? " (down)" : ""}`);
					if (down) throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
					return connect(session, id);
				};
				world.clients.push(c);
				return c;
			} }),
		});
		await s.handle.ready;
		const reply = (await callControl(s.handle.endpoint, world.record()!.secret, { cmd: "ensure-tower", workspace: "wA" })).reply!;
		assert.equal(reply.ok, true, JSON.stringify(reply));
		const tower = world.client("sb-tower-wa")!, own = world.client(world.record()!.intercomId!)!;
		// the broker goes away: every connection drops at once, and a register sent now would fail
		down = true;
		tower.drop(new Error("Client disconnected"));
		own.drop(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }));
		await until(() => attempts.filter((a) => a.endsWith("(down)")).length >= 3, "the server's own retries");
		assert.deepEqual(attempts.filter((a) => a.startsWith("sb-tower-wa") && a.endsWith("(down)")), [], "the tower wrote nothing while the server's own connection was down");
		down = false;
		await until(() => world.clients.some((c) => c !== tower && c.sessionId === "sb-tower-wa" && c.connected), "the identity registered again");
		const order = attempts.filter((a) => !a.endsWith("(down)"));
		assert.ok(order.lastIndexOf("sb-tower-wa") > order.lastIndexOf(world.record()!.intercomId!), `the server's connection first: ${order.join(", ")}`);
		const log = readFileSync(join(world.slot.dir, "server.log"), "utf8");
		assert.match(log, /intercom-lost .*why=socket-ECONNRESET/);
		assert.match(log, /tower-lost-intercom .*why=closed/);
	} finally {
		await world.close();
	}
});

test("S5: on macOS a start time is read without blocking: a slow ps leaves a 10 ms timer on time, and two reads of one pid share one ps", async () => {
	const { createStartOf } = await import("../src/startof.ts");
	let asked = 0;
	const times = createStartOf({ platform: "darwin", ps: () => assert.fail("no ps on the main thread"), psAsync: (pid) => (asked++, new Promise((done) => setTimeout(() => done(`T-${pid}`), 60))) });
	// Order, not wall time: a loaded machine delays both timers, but a read that does not block lets the 10 ms timer fire before the 60 ms read is in.
	const order: string[] = [];
	const timer = new Promise<void>((done) => setTimeout(() => (order.push("timer"), done()), 10));
	const [first, second] = await Promise.all([times.startedLater(42).then((v) => (order.push("read"), v)), times.startedLater(42), timer]);
	assert.deepEqual([first, second], ["T-42", "T-42"]);
	assert.equal(asked, 1, "one ps for both");
	assert.deepEqual(order, ["timer", "read"], "the 10 ms timer fired before the read was in");
	assert.equal(await times.startedOrWait(42, 1000), "T-42");
	assert.equal(asked, 2, "not kept: a pid is reused");
});

test("S6: a worker's launch script lowers itself to nice 10 before pi starts; a scout's, workerNice 0, and Windows do not; a bad setting is 10", async () => {
	const { niceLine, readWorkerNice, WORKER_NICE } = await import("../src/host/workernice.ts");
	const { HerdrSurfaceProvider } = await import("../src/host/herdr/herdr-surface-provider.ts");
	const { scriptText } = await import("../src/host/herdr/terminal.ts");
	const { writeFileSync } = await import("node:fs");
	const launch = (agent: string) => `cd '/w/x' && PI_SUBAGENT_SELF_SPAWN=0 PI_SUBAGENT_NAME='impl' PI_SUBAGENT_AGENT='${agent}' PI_SUBAGENT_AUTO_EXIT=1 pi --session '/s' 'task'; echo '__SUBAGENT_DONE_'$?'__'`;
	assert.equal(WORKER_NICE, 10);
	assert.equal(niceLine(launch("worker"), 10, "darwin"), "renice -n 10 -p $$ >/dev/null 2>&1 || true");
	assert.equal(niceLine(launch("worker"), 10, "linux"), "renice -n 10 -p $$ >/dev/null 2>&1 || true");
	for (const agent of ["scout", "planner", "reviewer", "visual-tester"]) assert.equal(niceLine(launch(agent), 10, "darwin"), undefined, agent);
	assert.equal(niceLine(launch("worker"), 0, "darwin"), undefined, "workerNice 0 turns it off");
	assert.equal(niceLine(launch("worker"), 10, "win32"), undefined, "a no-op on Windows");
	assert.equal(niceLine("cd /w && pi --resume", 10, "darwin"), undefined, "a line that names no agent");
	assert.equal(readWorkerNice(join(dir, "none")), 10);
	for (const [value, want] of [[0, 0], [5, 5], [19, 19], [20, 10], [-1, 10], [2.5, 10], ["10", 10]] as const) {
		writeFileSync(join(dir, "config.json"), JSON.stringify({ capacity: { workerNice: value } }));
		assert.equal(readWorkerNice(dir), want, String(value));
	}
	const provider = (nice: () => number, platform: NodeJS.Platform = "darwin") => new HerdrSurfaceProvider({ paneConfig: {} as never, platform, workerNice: nice });
	const before = provider(() => 10).workerLine(launch("worker"));
	const text = scriptText(launch("worker"), { scriptPreamble: "# launch", before });
	assert.ok(text.indexOf("renice -n 10 -p $$") > text.indexOf("# launch") && text.indexOf("renice") < text.indexOf("pi --session"), text);
	assert.equal(provider(() => 0).workerLine(launch("worker")), undefined);
	assert.equal(provider(() => { throw new Error("unreadable"); }).workerLine(launch("worker")), undefined, "never fails a launch");
	assert.equal(scriptText("pi", {}), "#!/bin/bash\npi\n");
	// the provider writes the line into the script it launches (the pane itself is not reached here: no Herdr in a test)
	for (const [agent, want] of [["worker", true], ["scout", false]] as const) {
		const scriptPath = join(dir, `${agent}.sh`);
		await provider(() => 10, "linux").runScript("pane-1", launch(agent), { scriptPath, scriptPreamble: "# launch" }).catch(() => undefined);
		assert.equal(readFileSync(scriptPath, "utf8").includes("renice -n 10 -p $$"), want, agent);
	}
});

test("S7: the cost meter writes one server-cost line per 10 minutes with the five dearest jobs, the server's CPU share, memory and longest stall", async () => {
	const { COST_EVERY_MS, createCostMeter } = await import("../src/server/costmeter.ts");
	const clock = fakeClock(NOW), lines: Record<string, unknown>[] = [];
	let cpu = 0;
	const meter = createCostMeter({ now: clock.now, log: (event, facts) => void (event === "server-cost" && lines.push(facts)), cpu: () => ({ user: cpu, system: 0 }), rss: () => 300 * 1048576, lag: () => 42 });
	assert.equal(COST_EVERY_MS, 600_000);
	for (let i = 0; i < 6; i++) meter.run("procs-tick", () => clock.advance(700));
	await meter.run("req:procs-hello", async () => clock.advance(30));
	assert.throws(() => meter.run("record-touch", () => (clock.advance(5), assert.fail("boom"))), /boom/);
	meter.run("Not A Name!", () => clock.advance(1));
	for (const job of ["a-1", "a-2", "a-3"]) meter.run(job, () => clock.advance(2));
	cpu = 60_000_000; // 60 s of CPU in the window
	clock.advance(COST_EVERY_MS - clock.elapsed() - 1);
	meter.tick();
	assert.equal(lines.length, 0, "not before 10 minutes");
	clock.advance(1);
	meter.tick();
	meter.tick();
	assert.equal(lines.length, 1, "one line per window");
	assert.deepEqual(lines[0], { windowMs: 600_000, jobs: 7, calls: 12, cpuPct: 10, rssMb: 300, lagMaxMs: 42, top: "procs-tick 6x 4200ms, req:procs-hello 1x 30ms, record-touch 1x 5ms, a-1 1x 2ms, a-2 1x 2ms" });
	clock.advance(COST_EVERY_MS);
	meter.tick();
	assert.equal(lines.length, 2);
	assert.equal(lines[1]!.top, "none", "the jobs start again each window");
});

test("F001: a repeated hello without a start time gets a fresh table: a pid reused since the last table is not taken for the live owner", async () => {
	const { w, procs } = procsWorld();
	await procs.tick();
	await procs.hello({ pid: 100, id: "w1", started: lstart(3_600_000) });
	// pid 100 ends and is reused before the next tick: the last table still shows the old process
	w.table = w.table.map((p) => (p.pid === 100 ? { ...p, started: lstart(1000) } : p));
	const reads = w.reads;
	await procs.hello({ pid: 100, id: "w1" });
	await procs.settled();
	assert.ok(w.reads > reads, "no start time given: the table is read afresh");
	const row = procs.list().find((o) => o.id === "w1")!;
	assert.equal(row.started, lstart(1000), "the owner is the process that runs now");
});

test("F002: a tower run keeps pi-intercom's own heartbeat window when the server set 20 s for itself; a window the user set goes with the run", async () => {
	const { heartbeatWindow, LIVENESS_SET } = await import("../src/server/intercom.ts");
	const { runEnv } = await import("../src/server/runchild.ts");
	const server: NodeJS.ProcessEnv = { PATH: "/bin" };
	heartbeatWindow(server);
	assert.equal(server[LIVENESS_SET], "1");
	assert.equal(runEnv(server, "n1").PI_INTERCOM_LIVENESS_TIMEOUT_MS, undefined, "the server's own window stays the server's");
	const user: NodeJS.ProcessEnv = { PATH: "/bin", PI_INTERCOM_LIVENESS_TIMEOUT_MS: "9000" };
	heartbeatWindow(user);
	assert.equal(user[LIVENESS_SET], undefined);
	assert.equal(runEnv(user, "n1").PI_INTERCOM_LIVENESS_TIMEOUT_MS, "9000");
});

test("F003: a snapshot that adopts a new orphan is written at once, not after its minute", async () => {
	const { w, procs } = procsWorld();
	const file = join(dir, "procs", "owners.json");
	const saved = () => (JSON.parse(readFileSync(file, "utf8")) as { owners: { snapshot: { pid: number }[] }[] }).owners[0]!.snapshot.map((s) => s.pid);
	await procs.hello({ pid: 100, id: "w1" });
	w.clock.advance(10_000);
	await procs.tick();
	assert.deepEqual(saved(), [], "101 below the owner: a snapshot change that waits for its minute");
	// 101 leaves its parent's tree (adopted by init) while the owner lives: only the snapshot knows it now
	w.table = w.table.map((p) => (p.pid === 101 ? { ...p, ppid: 1 } : p));
	w.clock.advance(10_000);
	await procs.tick();
	assert.deepEqual(saved(), [101]);
	// the same orphan at the next tick is nothing new
	w.table.push(P(150, 100));
	w.clock.advance(10_000);
	await procs.tick();
	assert.deepEqual(saved(), [101], "a new child below the owner waits for its minute");
});

test("F005: two registrations of one session at once: the one that lands first holds, the other is refused, and no second secret stays valid", async () => {
	const { CarBook } = await import("../src/server/carbook.ts");
	const { carWorld, INTEG, startOf } = await import("./train-car-rig.ts");
	const w = carWorld();
	try {
		let gate: Promise<void> = Promise.resolve(), open!: () => void, restarted = false;
		// The server reads start times without blocking (S5): a promise. Once pi 111 has restarted under the same pid, its old registration no longer runs.
		const book = new CarBook({ ...w.deps, startOf: async (pid: number) => (await gate, pid === 111 && restarted ? "start-111-again" : startOf(pid)) } as never);
		const first = await book.register({ session: INTEG, pid: 111, started: startOf(111), pane: "wA:p1" });
		w.looks.set(INTEG, { ...w.looks.get(INTEG)!, foreground: [111, 333] });
		restarted = true;
		gate = new Promise<void>((resolve) => (open = resolve));
		const both = [book.register({ session: INTEG, pid: 333, started: startOf(333), pane: "wA:p1" }), book.register({ session: INTEG, pid: 333, started: startOf(333), pane: "wA:p1" })].map((p) => p.then((r) => r.secret, (e: Error) => e));
		await new Promise((resolve) => setImmediate(resolve));
		open();
		const [a, b] = await Promise.all(both);
		const won = [a, b].filter((x): x is string => typeof x === "string"), lost = [a, b].filter((x): x is Error => x instanceof Error);
		assert.equal(won.length, 1, "one registration holds");
		assert.match(lost[0]!.message, /registered meanwhile; try again/);
		assert.equal(book.check(first.secret), false, "the old registration is gone");
		assert.equal(book.check(won[0]), true);
	} finally {
		w.done();
	}
});
