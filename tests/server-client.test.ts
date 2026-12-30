import { spawnRestart } from "../src/server/guihost.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createConnection, createServer, Socket } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { decide, describe, ensure, intercomOf, launch, lockFor, lockWaitFor, probe, restart, sameBroker, serverEnv, ServerError, SPAWN_OPTIONS, stateOf, stop, takeOver, timersFor } from "../src/server/client.ts";
import { fileOf, readLock, readRecord, readStartError, secretDir, type ServerRecord, takeLock, writeRecord, writeStartError } from "../src/server/record.ts";
import { callControl, listenControl } from "../src/server/socket.ts";
import { fakeClock } from "./fake-clock.ts";
import { FAST, freePort, ServerWorld, sleep, stallWatch, until } from "./server-world.ts";

// What reaches the server from outside (docs/specs/2026-10-26-sb-backend.md, Starting, Stopping, Restarts and upgrades): liveness, the session look's rules, the start, the
// restart path, the stop, and the version rules.

let world: ServerWorld;
beforeEach(() => void (world = new ServerWorld()));
afterEach(() => world.close());

const record = (over: Partial<ServerRecord> = {}): ServerRecord => ({
	pid: 7, started: "T-7", version: "0.44.0", herdr: world.slot.herdr, mode: "detached", desk: false, intercom: { transport: "default" }, log: "/l", socket: "/nowhere.sock", secret: "s".repeat(64), intercomId: "sb-server-00000000", ...over,
});
const plant = (over: Partial<ServerRecord> = {}) => (mkdirSync(world.slot.dir, { recursive: true }), writeRecord(world.slot, record(over)));
const logText = () => readFileSync(fileOf(world.slot, "log"), "utf8");

// --- liveness ---

test("a server is live when its pid runs, started when the record says, and answers hello: a dead pid, a reused pid, and a pid that does not answer are not", async () => {
	assert.equal((await probe(world.ctx())).live, false, "no record");
	const s = await world.start();
	await s.handle.ready;
	assert.equal((await probe(world.ctx())).live, true);
	// The hello with the secret and the pid is the proof (VM pass 5, F13): no start time is asked for while it answers.
	assert.equal((await probe(world.ctx({ startOf: () => "T-other" }))).live, true, "an answering server with the secret is that server");
	assert.equal((await probe(world.ctx({ startOf: () => `T-${s.pid}` }))).live, true);
	assert.equal((await probe(world.ctx({ startOf: () => undefined }))).live, true, "when ps cannot say the record stands");
	world.live.delete(s.pid);
	assert.equal((await probe(world.ctx())).live, false, "dead pid");
	// The record is planted under ANOTHER pid that runs, so the server's own record-restore timer leaves it alone (R9-F007); the socket is the live server's, which does not know this secret.
	const other = s.pid + 1000;
	world.live.add(s.pid);
	world.live.add(other);
	plant({ pid: other, socket: world.record()!.socket, secret: "0".repeat(64), started: `T-${other}` });
	assert.equal((await probe(world.ctx())).live, false, "alive pid whose socket refuses its secret");
});

test("stateOf gives each state a shell sees: live, restarting, stopped, gone", async () => {
	const ctx = world.ctx();
	assert.equal(stateOf(ctx, { record: undefined, live: false }), "gone");
	const s = await world.start();
	await s.handle.ready;
	assert.equal(stateOf(ctx, await probe(ctx)), "live");
	const fresh = { began: new Date().toISOString(), since: new Date().toISOString(), reason: "r", by: "b" };
	assert.equal(stateOf(ctx, { record: record({ restarting: fresh }), live: false }), "restarting");
	assert.equal(stateOf(ctx, { record: record({ restarting: { ...fresh, since: new Date(Date.now() - 11_000).toISOString() } }), live: false }), "gone", "no touch for 10 s: gone");
	assert.equal(stateOf(ctx, { record: record({ stopped: true }), live: false }), "stopped");
	assert.equal(stateOf(ctx, { record: record(), live: false }), "gone");
});

// --- the session look ---

const look = (over: Partial<Parameters<typeof decide>[0]> = {}, seen: Parameters<typeof decide>[1] = { record: undefined, live: false }) =>
	decide({ version: "0.44.0", env: {}, platform: "linux", now: () => Date.now(), slot: world.slot, ...over }, seen);

test("a session starts a server only when none is live, none is stopped on purpose, no fresh restarting is there, its package is not older, and its broker is the record's", () => {
	assert.deepEqual(look(), { do: "start" });
	assert.deepEqual(look({}, { record: record(), live: false }), { do: "start" });
	assert.deepEqual(look({}, { record: record(), live: true }), { do: "nothing", why: "live" });
	assert.deepEqual(look({}, { record: record({ stopped: true }), live: false }), { do: "nothing", why: "stopped" });
	const fresh = { began: new Date().toISOString(), since: new Date().toISOString(), reason: "r", by: "b" };
	assert.deepEqual(look({}, { record: record({ restarting: fresh }), live: false }), { do: "nothing", why: "restarting" });
	assert.deepEqual(look({}, { record: record({ restarting: { ...fresh, since: new Date(Date.now() - 11_000).toISOString() } }), live: false }), { do: "start" }, "a stale restarting counts as gone");
});

test("a session on an older package never starts a server, and never downgrades a live one; a newer one upgrades it", () => {
	const older = look({ version: "0.43.0" }, { record: record({ version: "0.44.0" }), live: false });
	assert.equal(older.do, "refuse");
	assert.equal(older.do === "refuse" && older.why, "older");
	assert.deepEqual(look({ version: "0.43.0" }, { record: record({ version: "0.44.0" }), live: true }), { do: "nothing", why: "live" });
	assert.deepEqual(look({ version: "0.45.0" }, { record: record({ version: "0.44.0" }), live: true }), { do: "upgrade" });
	assert.deepEqual(look({ version: "0.45.0" }, { record: record({ version: "0.44.0" }), live: false }), { do: "start" });
});

test("a session on another broker scope or transport uses no server; one on the record's, or with no record, does", () => {
	const scoped = record({ intercom: { scope: "team-a", transport: "default" } });
	const other = look({ env: { PI_INTERCOM_SCOPE_ID: "team-b" } }, { record: scoped, live: true });
	assert.equal(other.do === "refuse" && other.why, "scope");
	assert.deepEqual(look({ env: { PI_INTERCOM_SCOPE_ID: "team-a" } }, { record: scoped, live: true }), { do: "nothing", why: "live" });
	assert.equal(look({ env: {} }, { record: scoped, live: false }).do, "start", "a record of a server that is gone does not pin the scope (F6)");
	assert.deepEqual(look({ env: { PI_INTERCOM_SCOPE_ID: "anything" } }), { do: "start" }, "no record: the first session defines it");
	const tcp = look({ env: { PI_INTERCOM_TRANSPORT: "tcp" }, platform: "win32" }, { record: record(), live: true });
	assert.equal(tcp.do === "refuse" && tcp.why, "scope");
	assert.equal(intercomOf({ PI_INTERCOM_TCP: "1" }, "win32").transport, "tcp", "the legacy opt-in");
	assert.equal(intercomOf({ PI_INTERCOM_TCP: "1" }, "linux").transport, "default");
	assert.ok(sameBroker(intercomOf({ PI_INTERCOM_SCOPE_ID: " a " }), { scope: "a", transport: "default" }));
});

test("a record that names another Herdr socket than the slot's is refused by the look", () => {
	const other = look({}, { record: record({ herdr: "/elsewhere.sock" }), live: false });
	assert.equal(other.do === "refuse" && other.why, "herdr");
});

// --- the detached start ---

test("the detached spawn: detached, no stdio, windowsHide; the starter's own identity stripped, the broker scope and transport kept; cwd the slot's folder", async () => {
	const env = {
		...world.env, PI_INTERCOM_SESSION_ID: "me", PI_INTERCOM_STABLE_ID: "stable", PI_SUBAGENT_ID: "sub", PI_SUBAGENT_X: "y", STRAW_BOSS_ROLE: "tower", STRAW_BOSS_OWNER: "own-a", HERDR_PANE_ID: "p1", HERDR_TAB_ID: "t1", HERDR_WORKSPACE_ID: "w1",
		PI_INTERCOM_SCOPE_ID: "team-a", PI_INTERCOM_TRANSPORT: "tcp", PI_INTERCOM_TCP: "1", HERDR_SOCKET_PATH: "/my/herdr.sock", STRAW_BOSS_DESK: "1",
	};
	assert.deepEqual(SPAWN_OPTIONS, { detached: true, stdio: "ignore", windowsHide: true });
	const slot = world.ctx({ env }).slot;
	const ctx = world.ctx({ env, slot, by: 'session "main" (3f2a1b9c)' });
	const outcome = await ensure(ctx);
	assert.ok("record" in outcome);
	const spec = world.spawned[0]!;
	assert.deepEqual(spec.options, { detached: true, stdio: "ignore", windowsHide: true });
	assert.deepEqual(spec.args, ["/fake/cli.mjs", "run", "--detached", "--by", 'session "main" (3f2a1b9c)']);
	assert.equal(spec.cwd, slot.dir);
	for (const gone of ["PI_INTERCOM_SESSION_ID", "PI_INTERCOM_STABLE_ID", "PI_SUBAGENT_ID", "PI_SUBAGENT_X", "STRAW_BOSS_ROLE", "STRAW_BOSS_OWNER", "HERDR_PANE_ID", "HERDR_TAB_ID", "HERDR_WORKSPACE_ID"]) assert.ok(!(gone in spec.env), gone);
	for (const kept of ["PI_INTERCOM_SCOPE_ID", "PI_INTERCOM_TRANSPORT", "PI_INTERCOM_TCP", "PI_CODING_AGENT_DIR", "HERDR_SOCKET_PATH", "STRAW_BOSS_DESK"]) assert.ok(kept in spec.env, kept);
	assert.deepEqual(serverEnv({ A: "1", PI_INTERCOM_SESSION_ID: "x", SB_SESSION_PROJECT: "web", SB_SESSION_PID: "42" }), { A: "1" });
});

test("two starts at once start one server: the lock turns the second away, which finds the first's server on its next look", async () => {
	world.connectMs = 250;
	const [a, b] = await Promise.allSettled([ensure(world.ctx({ by: "a" }), { lockWaitMs: 0 }), (async () => (await sleep(20), ensure(world.ctx({ by: "b" }), { lockWaitMs: 0 })))()]);
	assert.equal(a.status, "fulfilled");
	assert.equal(b.status, "rejected");
	assert.ok(b.status === "rejected" && b.reason instanceof ServerError && b.reason.code === "busy");
	assert.equal(world.spawned.length, 1);
	assert.equal(existsSync(fileOf(world.slot, "lock")), false, "the lock is released once the server answers hello");
	const again = await ensure(world.ctx({ by: "b" }));
	assert.ok("server" in again && again.server === "found");
	assert.equal(world.spawned.length, 1);
});

test("the starter holds server.lock until the new server answers hello, however long that takes, and a slow server is not raced", async () => {
	world.connectMs = 600;
	const first = ensure(world.ctx({ by: "slow starter" }));
	await until(() => readLock(world.slot), "the lock");
	assert.equal(readLock(world.slot)?.by, "slow starter");
	await sleep(300);
	assert.equal(readLock(world.slot)?.by, "slow starter", "still held while the server starts");
	await assert.rejects(ensure(world.ctx({ by: "racer" })), (e: unknown) => e instanceof ServerError && e.code === "busy");
	const done = await first;
	assert.ok("server" in done && done.server === "started");
	assert.equal(readLock(world.slot), undefined);
});

test("start-error.json of an earlier attempt is deleted before the new attempt spawns; a start that fails reports the reason the server gave", async () => {
	mkdirSync(world.slot.dir, { recursive: true });
	writeStartError(world.slot, { code: "acl", text: "an earlier attempt" }, Date.now());
	let seenAtSpawn: unknown = "unset";
	const ctx = world.ctx({ spawn: (spec) => ((seenAtSpawn = readStartError(world.slot)), world.ctx().spawn(spec)) });
	world.intercomError = Object.assign(new Error("pi-intercom 0.17.1 is older than 0.18.1"), { code: "intercom" });
	await assert.rejects(launch(ctx), (e: unknown) => e instanceof ServerError && e.code === "start-failed" && e.startError?.code === "loader" && /0\.17\.1/.test(e.message));
	assert.equal(seenAtSpawn, undefined);
});

test("a spawned process that exits before it answers fails the start at once, naming its exit code and the log", async () => {
	world.crashWith = 9;
	await assert.rejects(launch(world.ctx()), (e: unknown) => e instanceof ServerError && e.code === "start-failed" && /exited with code 9/.test(e.message) && e.message.includes(fileOf(world.slot, "log")));
});

test("a server that never answers fails the start after the budget", async () => {
	const ctx = world.ctx({ timers: { start: 300, exit: 200, supervisor: 50, touch: 30 }, spawn: () => ({ pid: 5, exited: new Promise(() => {}) }) });
	await assert.rejects(launch(ctx), (e: unknown) => e instanceof ServerError && /did not answer hello within 0\.3 s/.test(e.message));
});

test("R-F002: a start that finds a live server (the look missed its hello) leaves no restarting on that server's record", async () => {
	const s = await world.start();
	await s.handle.ready;
	const done = await launch(world.ctx({ by: "late starter" }));
	assert.equal(done.pid, s.pid, "the live server is the one the start returns");
	assert.equal(world.spawned.length, 1, "a child was started, found the server, and left");
	assert.equal(world.record()?.pid, s.pid);
	assert.equal(world.record()?.restarting, undefined, "the mark the starter put on the live record is gone");
	assert.equal(stateOf(world.ctx(), await probe(world.ctx())), "live");
});

test("R-F004: the wait for the lock a start or restart holds is that start's wait plus the exit wait, from the same timers: 70 s on Windows, 30 s elsewhere", () => {
	assert.equal(lockWaitFor({ timers: timersFor("win32") }), 70_000);
	assert.equal(lockWaitFor({ timers: timersFor("linux") }), 30_000);
	assert.equal(lockWaitFor({ timers: { start: 600, exit: 200, supervisor: 100, touch: 40 } }), 800);
});

test("R-F004: stop and restart wait for a busy lock as long as lockWaitFor says, no more and no less (not a fixed 10 s or 20 s)", async () => {
	const timers = { start: 600, exit: 200, supervisor: 100, touch: 40 };
	for (const [name, run] of [["stop", (ctx: Parameters<typeof stop>[0]) => stop(ctx)], ["restart", (ctx: Parameters<typeof stop>[0]) => restart(ctx, { reason: "r" })]] as const) {
		// Released inside the wait: the request gets the lock and goes on. The release comes at the wait's first look at the lock, not after a time: a stall of the test process cannot make it late.
		let held = await takeLock(world.slot, "a start", world.ctx().lock, 0);
		const base = world.ctx({ timers }), released = { done: false };
		await run({ ...base, lock: { ...base.lock, sleep: async (ms) => { if (!released.done) (released.done = true, held.release()); await sleep(ms); } } });
		assert.ok(released.done, `${name} waited for the lock`);
		// Held past the wait: busy, at the wait and not at a fixed 10 s. The lock's wait runs on a clock of the test's, so what it waited is read off that clock.
		held = await takeLock(world.slot, "a start", world.ctx().lock, 0);
		const clock = fakeClock(), ctx = world.ctx({ timers });
		await assert.rejects(run({ ...ctx, lock: { ...ctx.lock, now: clock.now, sleep: clock.sleep } }), (e: unknown) => e instanceof ServerError && e.code === "busy", name);
		held.release();
		assert.equal(clock.elapsed(), 800, `${name} waited ${clock.elapsed()} ms for a wait of 800 ms`);
		rmSync(fileOf(world.slot, "record"), { force: true });
	}
});

// --- one deadline for the whole call (`up --timeout`) ---

test("a deadline cuts the lock wait: a lock that stays held is busy, naming the wait `lock`, at the deadline", async () => {
	const held = await takeLock(world.slot, "a start", world.ctx().lock, 0);
	const clock = fakeClock();
	await assert.rejects(ensure(world.ctx({ now: clock.now, sleep: clock.sleep }), { boss: true, deadline: clock.now() + 300 }), (e: unknown) => e instanceof ServerError && e.code === "busy" && e.wait === "lock");
	held.release();
	assert.ok(clock.elapsed() >= 250 && clock.elapsed() <= 350, `waited ${clock.elapsed()} ms`);
});

test("a deadline cuts the start wait too: a server that never answers fails at the deadline, naming the wait `start`, not after the 5 s the timers give", async () => {
	const clock = fakeClock(), ctx = world.ctx({ now: clock.now, sleep: clock.sleep, spawn: () => ({ pid: 5, exited: new Promise(() => {}) }) });
	await assert.rejects(launch(ctx, { deadline: clock.now() + 300 }), (e: unknown) => e instanceof ServerError && e.wait === "start" && /within 0\.3 s/.test(e.message));
	assert.ok(clock.elapsed() <= 300 + 100, `the start wait took ${clock.elapsed()} ms, not the 5 s the timers give`);
	// With no deadline the wait is the timers', and it names itself the same way.
	const short = world.ctx({ timers: { start: 200, exit: 100, supervisor: 50, touch: 30 }, spawn: () => ({ pid: 5, exited: new Promise(() => {}) }) });
	await assert.rejects(launch(short), (e: unknown) => e instanceof ServerError && e.wait === "start");
});

test("the lock wait and the start wait share the deadline: a lock held for 250 ms leaves the start the rest of 700 ms, so the whole call ends at the deadline", async () => {
	const held = await takeLock(world.slot, "a start", world.ctx().lock, 0), clock = fakeClock();
	clock.at(250, () => held.release());
	const ctx = world.ctx({ now: clock.now, sleep: clock.sleep, spawn: () => ({ pid: 5, exited: new Promise(() => {}) }) });
	await assert.rejects(ensure(ctx, { boss: true, deadline: clock.now() + 700 }), (e: unknown) => e instanceof ServerError && e.wait === "start");
	assert.ok(clock.elapsed() >= 700 && clock.elapsed() <= 700 + 100, `the whole call took ${clock.elapsed()} ms`);
});

// Let the real hello, restart reply and shutdown finish before spending any of the deadline. The mute socket test below covers a late reply.
function restartClock(t: TestContext, done: Promise<number>, budget: number) {
	const began = Date.now();
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: began });
	// Socket.setTimeout uses a native timer outside mock.timers. Put the requester's idle timer on the same clock as its hello timer.
	const native = Socket.prototype.setTimeout;
	t.mock.method(Socket.prototype, "setTimeout", function (this: Socket, ms: number, listener?: () => void) {
		if (ms !== budget || listener) return native.call(this, ms, listener);
		const timer = setTimeout(() => this.emit("timeout"), ms);
		this.once("close", () => clearTimeout(timer));
		return this;
	});
	return { deadline: began + budget, elapsed: () => Date.now() - began, sleep: async (ms: number) => { await done; t.mock.timers.tick(ms); } };
}

test("a restart under a deadline stops waiting for the old server to leave at the deadline, naming the wait `exit`", { timeout: 15_000 }, async (t) => {
	const s = await world.start();
	await s.handle.ready;
	const clock = restartClock(t, s.handle.done, 1500);
	const ctx = world.ctx({ alive: (p) => p === s.pid || world.live.has(p), kill: () => {}, timers: { start: 5000, exit: 5000, supervisor: 400, touch: 40 }, sleep: clock.sleep });
	await assert.rejects(restart(ctx, { reason: "r", deadline: clock.deadline }), (e: unknown) => e instanceof ServerError && e.code === "exit-timeout" && e.wait === "exit");
	assert.equal(clock.elapsed(), 1500, "at the deadline, not at the 5 s exit wait");
});

test("F004: a restart of a serve server whose supervisor never returns ends at the deadline, without a spawn, naming the wait `start`", { timeout: 15_000 }, async (t) => {
	const s = await world.start({ mode: "serve" });
	await s.handle.ready;
	const clock = restartClock(t, s.handle.done, 1200);
	const ctx = world.ctx({ timers: { start: 6000, exit: 6000, supervisor: 6000, touch: 40 }, sleep: clock.sleep });
	await assert.rejects(restart(ctx, { reason: "r", deadline: clock.deadline }), (e: unknown) => e instanceof ServerError && e.code === "start-failed" && e.wait === "start");
	assert.equal(await s.handle.done, 75);
	assert.match(logText(), /restart-supervisor-wait/);
	const took = clock.elapsed();
	assert.ok(took >= 1200 && took < 1300, `ended after ${took} ms, within one supervisor poll of the deadline`);
	assert.equal(world.spawned.length, 0, "no server is started with nothing left of the time");
	assert.equal(readLock(world.slot), undefined, "the lock is let go");
});

test("F004: a launch with nothing left of the time starts nothing and marks nothing: no spawn, no placeholder, wait `start`", async () => {
	const began = Date.now();
	await assert.rejects(launch(world.ctx(), { deadline: began - 5 }), (e: unknown) => e instanceof ServerError && e.wait === "start" && /ran out before the server was started/.test(e.message));
	assert.equal(world.spawned.length, 0);
	assert.equal(world.record(), undefined);
});

test("F004: a hello probe is cut to the time left: a socket that accepts and never answers costs the deadline, not 2 s", async () => {
	const hang = createServer(() => {});
	const sock = join(world.root, "hang.sock");
	mkdirSync(world.root, { recursive: true });
	await new Promise<void>((resolve) => hang.listen(sock, resolve));
	try {
		world.live.add(7);
		plant({ pid: 7, socket: sock });
		let began = Date.now();
		const quick = await probe(world.ctx(), Date.now() + 200);
		assert.equal(quick.live, false);
		assert.ok(Date.now() - began < 900, `took ${Date.now() - began} ms with 200 ms left`);
		began = Date.now();
		await probe(world.ctx());
		assert.ok(Date.now() - began >= 1800, "without a deadline it waits the 2 s of hello");
	} finally {
		hang.close();
	}
});

test("F004: the old server's answer to a restart is waited for no longer than the time left", async () => {
	const secret = "r".repeat(64), endpoint = join(world.root, "mute.sock");
	mkdirSync(world.slot.dir, { recursive: true });
	world.live.add(8);
	const control = await listenControl({ endpoint, secret, hello: () => ({ pid: 8, version: "0.44.0", mode: "detached", desk: false, phase: "ready", ready: true }), handle: () => new Promise(() => {}), refused: () => {} });
	try {
		plant({ pid: 8, socket: endpoint, secret, started: undefined });
		const began = Date.now();
		await assert.rejects(restart(world.ctx(), { reason: "r", deadline: began + 400 }), (e: unknown) => e instanceof ServerError && e.code === "unreachable");
		assert.ok(Date.now() - began < 1500, `took ${Date.now() - began} ms, not the 5 s of the control call`);
	} finally {
		await control.close();
	}
});

test("VM 7 F3: status carries the GUI's remote and lan facts of the server's own answer, and neither when it gives none", async () => {
	const secret = "l".repeat(64), endpoint = join(world.root, "lan.sock");
	mkdirSync(world.slot.dir, { recursive: true });
	world.live.add(8);
	const remote = { wanted: false, on: false }, lan = { wanted: true, on: true, port: 8445, addresses: [{ address: "192.168.1.5", interface: "Wi-Fi" }], pending: 0 };
	let gui: Record<string, unknown> | undefined = { remote, lan };
	const control = await listenControl({ endpoint, secret, hello: () => ({ pid: 8, version: "0.44.0", mode: "detached", desk: false, phase: "ready", ready: true }), handle: () => ({ ok: true, uptimeMs: 5, ...(gui ? { gui } : {}) }), refused: () => {} });
	try {
		plant({ pid: 8, socket: endpoint, secret });
		const shown = await describe(world.ctx());
		assert.deepEqual([shown.remote, shown.lan], [remote, lan]);
		gui = undefined;
		const bare = await describe(world.ctx());
		assert.ok(!("remote" in bare) && !("lan" in bare));
	} finally {
		await control.close();
	}
});

test("F004: the native calls that protect the folder get what is left of the time (never more than 15 s), and none is run for a plain lock wait", async () => {
	const seen: (number | undefined)[] = [];
	const ctx = world.ctx({ prepare: (slot, ms) => (seen.push(ms), secretDir(slot.dir)) });
	await ensure(ctx, { boss: true, deadline: Date.now() + 3000 });
	assert.ok(seen[0] !== undefined && seen[0] > 0 && seen[0] <= 3000, String(seen[0]));
	await ensure(world.ctx({ prepare: (slot, ms) => (seen.push(ms), secretDir(slot.dir)) }), { lockWaitMs: 0 });
	assert.equal(seen.at(-1), undefined);
	await ensure(world.ctx({ prepare: (slot, ms) => (seen.push(ms), secretDir(slot.dir)) }), { deadline: Date.now() + 120_000 });
	assert.equal(seen.at(-1), 15_000);
});

test("SBIR-F001: each native call of the folder check gets what is left of the time when it starts, not what there was when the check began: the owner read, the preparation, the read inside it, and the read after it", async () => {
	const seen: { call: string; ms: number | undefined }[] = [];
	const ctx = world.ctx({
		gate: async (_slot, ms) => (seen.push({ call: "gate", ms }), await sleep(300), true),
		prepare: async (slot, ms, gate) => { seen.push({ call: "prepare", ms }); await sleep(300); await gate?.(); void secretDir(slot.dir); },
	});
	const lock = await lockFor(ctx, 0, Date.now() + 3000);
	lock.release();
	assert.deepEqual(seen.map((s) => s.call), ["gate", "prepare", "gate", "gate"]);
	for (let i = 1; i < seen.length; i++) assert.ok(seen[i]!.ms! <= seen[i - 1]!.ms! - 200, `${seen[i]!.call} was given ${seen[i]!.ms} ms after ${seen[i - 1]!.call} was given ${seen[i - 1]!.ms} ms and took 300`);
});

test("a stopped server is not started by an automatic start; the boss's own start clears the server's mark and starts it, and a GUI stopped on purpose stays stopped in server.json and gui.json", async () => {
	const port = await freePort();
	plant({ stopped: true, gui: { port, token: "t", stopped: true } });
	writeFileSync(`${world.stateDir}/gui.json`, JSON.stringify({ pid: 1, port, token: "t", owner: "o", stopped: true }));
	const auto = await ensure(world.ctx());
	assert.ok("skipped" in auto && auto.skipped.do === "nothing" && auto.skipped.why === "stopped");
	assert.equal(world.spawned.length, 0);
	const boss = await ensure(world.ctx(), { boss: true });
	assert.ok("server" in boss && boss.server === "started");
	assert.equal(world.record()?.stopped, undefined);
	assert.equal(JSON.parse(readFileSync(`${world.stateDir}/gui.json`, "utf8")).stopped, true, "only /boss gui and up's gui step start the GUI");
	assert.equal(world.record()?.gui?.stopped, true);
	assert.equal(world.record()?.gui?.port, port, "the page's port is kept");
});

// --- restarts ---

test("a restart holds the lock until hello, and the new server is a new process with a new secret", async () => {
	const s = await world.start();
	await s.handle.ready;
	const before = world.record()!;
	writeRecord(world.slot, { ...before, gui: { port: 52662, token: "tok-xyz" } });
	await sleep(100); // the old server's record heals only when it is not its own; here it is, so it keeps the gui block it did not write
	const done = await restart(world.ctx({ by: "cli restart" }), { reason: "for testing" });
	assert.equal(done.server, "restarted");
	assert.notEqual(done.record.pid, before.pid);
	assert.notEqual(done.record.secret, before.secret, "the secret is made anew at each start");
	assert.equal(await s.handle.done, 0);
	assert.equal(readLock(world.slot), undefined);
	assert.equal(world.record()?.pid, done.record.pid);
	assert.equal(world.record()?.restarting, undefined, "cleared by the new server's hello");
	assert.match(logText(), /restart reason="for testing" by="cli restart"/);
});

test("no restart gives up the live server for a package that is not whole on disk", async () => {
	const s = await world.start({ version: "0.43.0" });
	await s.handle.ready;
	const root = join(mkdtempSync(join(tmpdir(), "sb-gap-")), "node_modules", "pi-straw-boss"), ctx = { ...world.ctx({ version: "0.44.0" }), cli: join(root, "dist/server/cli.mjs") };
	for (const how of [{ reason: "upgrade", upgrade: true }, { reason: "restart", boss: true }]) await assert.rejects(restart(ctx, how), (e: ServerError) => e.code === "package" && /not whole on disk \(missing: package\.json\)/.test(e.message));
	assert.equal(world.record()?.pid, s.pid, "it goes on");
	assert.equal(world.record()?.restarting, undefined);
});

test("serve refuses to take over while its package is not whole, and the live server is not retired", async () => {
	const s = await world.start();
	await s.handle.ready;
	const root = join(mkdtempSync(join(tmpdir(), "sb-gap-")), "node_modules", "pi-straw-boss"), ctx = { ...world.ctx({ by: "cli serve" }), cli: join(root, "dist/server/cli.mjs") };
	await assert.rejects(takeOver(ctx, world.record()!), (e: ServerError) => e.code === "package");
	assert.equal(world.record()?.pid, s.pid, "it goes on");
	assert.equal(world.record()?.restarting, undefined);
	assert.equal((await probe(world.ctx())).live, true);
});

test("the page's restart answers 409 and starts nothing while the package is not whole", () => {
	const root = join(mkdtempSync(join(tmpdir(), "sb-gap-")), "node_modules", "pi-straw-boss");
	const reply = spawnRestart(join(root, "dist/server/cli.mjs"), "why", "the GUI", {}, tmpdir(), (() => assert.fail("nothing is spawned")) as never);
	assert.equal(reply.status, 409);
	assert.equal((reply.body as { error: string }).error, "package");
	assert.match((reply.body as { reason: string }).reason, /not whole on disk/);
});

test("every kind of restart keeps the gui port the old server ran and its token (D27): restart, upgrade, and the desk switch", async () => {
	for (const how of [{ reason: "restart" }, { reason: "upgrade", upgrade: true }, { reason: "desk switch", boss: true }] as const) {
		const s = await world.start({ version: "0.43.0" });
		await s.handle.ready;
		const { port, token } = world.record()!.gui!, csrf = JSON.parse(readFileSync(join(world.slot.dir, "gui.json"), "utf8")).csrf as string;
		assert.ok(port > 0 && token, "the server serves the page from its start");
		const done = await restart(world.ctx({ version: "0.44.0" }), how);
		assert.equal(done.record.gui?.port, port, how.reason);
		assert.deepEqual(done.record.gui, world.record()?.gui, `${how.reason}: the record restart returns is the ready server's own, read again after its hello (R-F002)`);
		assert.match(String(done.record.gui?.token), /^[0-9a-f]{32}$/, how.reason);
		assert.equal(done.record.gui?.token, token, `${how.reason}: the new listener keeps the stored token`);
		assert.equal(JSON.parse(readFileSync(join(world.slot.dir, "gui.json"), "utf8")).csrf, csrf, `${how.reason}: and the CSRF secret`);
		assert.equal(JSON.parse(readFileSync(join(world.slot.dir, "gui-secrets.json"), "utf8")).token, token, `${how.reason}: from the store`);
		assert.equal(done.server, "upgrade" in how ? "upgraded" : "restarted");
		await world.running.find((r) => r.pid === done.record.pid)!.handle.shutdown(0);
		rmSync(fileOf(world.slot, "record"), { force: true });
	}
});

test("the requester touches restarting.since from its ask until hello, so a slow new server leaves the record fresh", async (t) => {
	const s = await world.start();
	await s.handle.ready;
	world.connectMs = 700;
	const seen: { since: string; began: string; reason: string; by: string }[] = [], stalls = stallWatch();
	// A mark can move more than once between samples. Keep the first observation of each of the first three distinct marks.
	const first: { beganMs: number; sinceMs: number; sampledMs: number; old: boolean; stallMs: number }[] = [];
	const sampler = setInterval(() => {
		const r = world.record();
		if (!r?.restarting) return;
		const { began, since } = r.restarting;
		if (first.length < 3 && !seen.some((m) => m.since === since)) {
			first.push({ beganMs: Date.parse(began), sinceMs: Date.parse(since), sampledMs: Date.now(), old: r.pid === s.pid, stallMs: stalls.worst() });
		}
		seen.push({ ...r.restarting });
	}, 20);
	const done = await restart(world.ctx({ by: "session main (aaaa1111)", sleep: stalls.sleep }), { reason: "slow one" })
		.finally(() => { clearInterval(sampler); stalls.stop(); });
	const sinces = [...new Set(seen.map((r) => r.since))];
	const gaps = sinces.slice(1).map((t, i) => Date.parse(t) - Date.parse(sinces[i]!));
	try {
		assert.equal(done.server, "restarted");
		assert.ok(sinces.length >= 4, `since moved ${sinces.length} times`);
		assert.ok(seen.every((r) => r.began === seen[0]!.began), "began never changes");
		assert.ok(seen.every((r) => r.reason === "slow one" && r.by === "session main (aaaa1111)" || r.reason === "starting" || r.reason === "slow one"), "a touch keeps reason and by");
		assert.equal(seen[0]!.reason, "slow one");
		assert.ok(gaps.every((g) => g < 200 + stalls.worst()), "the record never went stale while the server started");
	} catch (error) {
		t.diagnostic(`restart evidence: ${JSON.stringify({
			marks: sinces.length, first, firstGapMs: gaps[0] ?? null, maxGapMs: gaps.length ? Math.max(...gaps) : null,
			worstStallMs: stalls.worst(), sleepLateMs: stalls.late(),
		})}`);
		throw error;
	}
});

test("in the gap before the new server runs, only the requester keeps restarting.since fresh, and it stops once the new server is ready", async () => {
	const s = await world.start();
	await s.handle.ready;
	// The new process runs the server once the requester has touched the record five times in the gap. A gap of 600 ms held three touches when each wait woke 150 ms late, as a loaded machine's do (load 25).
	const open = world.holdSpawn();
	const seen: string[] = [], stalls = stallWatch();
	let inGap = 0;
	const sampler = setInterval(() => {
		const since = world.record()?.restarting?.since;
		if (!since || seen.includes(since)) return;
		seen.push(since);
		if (world.spawned.length > 0 && ++inGap >= 5) open();
	}, 10);
	await restart(world.ctx({ sleep: stalls.sleep }), { reason: "cold start" });
	clearInterval(sampler);
	stalls.stop();
	const gaps = seen.slice(1).map((t, i) => Date.parse(t) - Date.parse(seen[i]!));
	assert.ok(inGap >= 5, `touched ${inGap} times while no new server ran`);
	assert.ok(gaps.every((g) => g < 250 + stalls.worst()), `the record was never stale: ${gaps.join(", ")} (this process stood still for ${stalls.worst()} ms)`);
	const last = seen.at(-1)!;
	await sleep(150);
	assert.equal(world.record()?.restarting, undefined);
	assert.equal(world.record()?.pid === s.pid, false);
	assert.ok(Date.now() - Date.parse(last) < 2000);
});

test("a restart of a down server starts it; of a stopped one it refuses unless it is the boss's", async () => {
	const down = await restart(world.ctx(), { reason: "r" });
	assert.equal(down.server, "started");
	const s = world.running.at(-1)!;
	await callStop(s);
	assert.equal(world.record()?.stopped, true);
	await assert.rejects(restart(world.ctx(), { reason: "from an agent" }), (e: unknown) => e instanceof ServerError && e.code === "stopped");
	const boss = await restart(world.ctx(), { reason: "the boss", boss: true });
	assert.equal(boss.server, "started");
	assert.equal(world.record()?.stopped, undefined);
});
test("the boss's restart keeps a GUI stopped on purpose stopped, in both records, and clears only the server's own stop", async () => {
	const s = await world.start();
	await s.handle.ready;
	const first = world.record()!;
	assert.equal((await callControl(first.socket, first.secret, { cmd: "gui-stop" })).reply?.ok, true);
	const live = await restart(world.ctx(), { reason: "the boss", boss: true });
	assert.equal(live.server, "restarted");
	assert.notEqual(world.record()?.pid, first.pid, "a new server");
	assert.equal(world.record()?.gui?.stopped, true, "server.json keeps the GUI stopped");
	assert.equal(JSON.parse(readFileSync(join(world.slot.dir, "gui.json"), "utf8")).stopped, true, "and so does gui.json");
	await callStop(world.running.at(-1)!);
	assert.equal(world.record()?.stopped, true);
	const down = await restart(world.ctx(), { reason: "the boss", boss: true });
	assert.equal(down.server, "started");
	assert.equal(world.record()?.stopped, undefined, "the server's own stop is cleared");
	assert.equal(world.record()?.gui?.stopped, true, "the GUI's is not");
	const again = world.record()!;
	await assert.rejects(fetch(`http://127.0.0.1:${again.gui!.port}/${again.gui!.token}/`));
});
test("/boss server (ensure, the boss's own start) clears the server's stop on purpose and leaves a GUI stopped on purpose stopped, in both records", async () => {
	const s = await world.start();
	await s.handle.ready;
	const first = world.record()!;
	assert.equal((await callControl(first.socket, first.secret, { cmd: "gui-stop" })).reply?.ok, true);
	await callStop(s);
	assert.deepEqual([world.record()?.stopped, world.record()?.gui?.stopped], [true, true]);
	const done = await ensure(world.ctx(), { boss: true });
	assert.ok("server" in done && done.server === "started");
	assert.equal(world.record()?.stopped, undefined, "the server's own stop is cleared");
	assert.equal(world.record()?.gui?.stopped, true, "the GUI's is not");
	assert.equal(JSON.parse(readFileSync(join(world.slot.dir, "gui.json"), "utf8")).stopped, true);
});
async function callStop(s: { handle: { endpoint: string; done: Promise<number> } }) {
	await callControl(s.handle.endpoint, world.record()!.secret, { cmd: "stop", by: "t" });
	await s.handle.done;
}

test("version rules: a restart from an older package is refused unless --downgrade; an upgrade from a newer one is reported as upgraded", async () => {
	const s = await world.start({ version: "0.44.0" });
	await s.handle.ready;
	await assert.rejects(restart(world.ctx({ version: "0.43.0" }), { reason: "r" }), (e: unknown) => e instanceof ServerError && e.code === "older");
	assert.equal((await probe(world.ctx())).live, true, "the server was left alone");
	const down = await restart(world.ctx({ version: "0.43.0" }), { reason: "downgrade", downgrade: true });
	assert.equal(down.record.version, "0.43.0");
	const up = await restart(world.ctx({ version: "0.45.0" }), { reason: "upgrade", upgrade: true });
	assert.equal(up.server, "upgraded");
	assert.equal(up.record.version, "0.45.0");
});

test("a down server whose record is from a newer package is not started by an older package", async () => {
	plant({ version: "0.45.0" });
	await assert.rejects(restart(world.ctx({ version: "0.44.0" }), { reason: "r" }), (e: unknown) => e instanceof ServerError && e.code === "older");
	assert.equal(world.spawned.length, 0);
});

test("a restart against a record that names another Herdr socket fails and starts nothing", async () => {
	plant({ herdr: "/elsewhere.sock" });
	await assert.rejects(restart(world.ctx(), { reason: "r" }), (e: unknown) => e instanceof ServerError && e.code === "herdr");
	assert.equal(world.spawned.length, 0);
});

test("restarting a serve server: its supervisor starts it again; when none does the requester starts a detached one", async () => {
	const s = await world.start({ mode: "serve" });
	await s.handle.ready;
	// A supervisor that starts it again within the budget.
	const supervised = restart(world.ctx(), { reason: "r" });
	await until(() => world.exitCodes.get(s.pid) === 75, "the old serve server to leave with 75");
	const back = await world.start({ mode: "serve" });
	const done = await supervised;
	assert.equal(done.record.pid, back.pid);
	assert.equal(world.spawned.length, 0, "the requester started nothing");
	// No supervisor: the requester starts one itself.
	const alone = await restart(world.ctx(), { reason: "again" });
	assert.equal(alone.record.mode, "detached");
	assert.equal(world.spawned.length, 1);
});

test("sbr-F005: a restart from another broker scope or transport is refused, and the record keeps its scope; so is a serve takeover", async () => {
	const s = await world.start();
	await s.handle.ready;
	const scope = { env: { ...world.env, PI_INTERCOM_SCOPE_ID: "other" } };
	await assert.rejects(restart(world.ctx(scope), { reason: "r" }), (e: unknown) => e instanceof ServerError && e.code === "scope");
	assert.equal(world.live.has(s.pid), true, "the server was not asked to restart");
	assert.deepEqual(world.record()?.intercom, { transport: "default" });
	await assert.rejects(takeOver(world.ctx({ ...scope, by: "cli serve" }), world.record()!), (e: unknown) => e instanceof ServerError && e.code === "scope");
	assert.equal(world.live.has(s.pid), true);
	// Another transport is another broker as well.
	await assert.rejects(restart(world.ctx({ platform: "win32", env: { ...world.env, PI_INTERCOM_TRANSPORT: "tcp" } }), { reason: "r" }), (e: unknown) => e instanceof ServerError && e.code === "scope");
});

test("sbr-F012: serve never replaces a server of a newer package", async () => {
	const s = await world.start({ version: "0.45.0" });
	await s.handle.ready;
	await assert.rejects(takeOver(world.ctx({ version: "0.44.0", by: "cli serve" }), world.record()!), (e: unknown) => e instanceof ServerError && e.code === "older");
	assert.equal(world.live.has(s.pid), true);
});

test("sbr-F011: only restarts someone asked for count for the once-a-minute limit, not an upgrade or a serve takeover; the limit is judged under the lock", async () => {
	const s = await world.start({ version: "0.43.0" });
	await s.handle.ready;
	await restart(world.ctx({ version: "0.44.0" }), { reason: "upgrade", upgrade: true });
	assert.equal(world.record()?.lastRestart, undefined, "an upgrade does not count");
	await restart(world.ctx(), { reason: "first", limit: true });
	assert.equal(world.record()?.lastRestart?.reason, "first");
	await assert.rejects(restart(world.ctx(), { reason: "second", limit: true }), (e: unknown) => e instanceof ServerError && e.code === ("rate") && /once a minute at most/.test(e.message));
	await restart(world.ctx(), { reason: "the boss", boss: true, limit: true });
	await takeOver(world.ctx({ by: "cli serve" }), world.record()!);
	assert.equal(world.record()?.lastRestart?.reason, "the boss", "a takeover does not count either");
});

test("an old server that does not exit after it took the restart is sent SIGTERM, and a stuck one fails the restart", async () => {
	const s = await world.start();
	await s.handle.ready;
	const killed: number[] = [];
	// The server answers but, as far as the requester can tell, never exits: the fake kill records the signal.
	const ctx = world.ctx({ timers: { start: 1000, exit: 200, supervisor: 50, touch: 30 }, alive: () => true, kill: (pid) => void killed.push(pid) });
	await assert.rejects(restart(ctx, { reason: "r" }), (e: unknown) => e instanceof ServerError && e.code === "exit-timeout");
	assert.deepEqual(killed, [s.pid]);
});

// --- stop ---

test("stop: the server leaves marked stopped; a session's look then leaves it down, and an automatic start is refused", async () => {
	const s = await world.start();
	await s.handle.ready;
	assert.deepEqual(await stop(world.ctx({ by: "cli stop" })), { outcome: "stopped" });
	assert.equal(world.record()?.stopped, true);
	assert.equal(world.live.has(s.pid), false);
	const seen = await probe(world.ctx());
	assert.deepEqual(look({}, seen), { do: "nothing", why: "stopped" });
	const auto = await ensure(world.ctx());
	assert.ok("skipped" in auto);
});

test("stop waits for the exit 8 s longer on Windows (the server gives its runs' pi that long to leave) than elsewhere", async () => {
	for (const [platform, waited] of [["win32", 8200], ["linux", 200]] as const) {
		const s = await world.start();
		await s.handle.ready;
		let clock = 0;
		const ctx = world.ctx({ platform, timers: { start: 1000, exit: 200, supervisor: 50, touch: 30 }, alive: () => true, now: () => clock, sleep: async (ms: number) => void (clock += ms) });
		await assert.rejects(stop(ctx), (e: unknown) => e instanceof ServerError && e.code === "exit-timeout");
		assert.ok(clock >= waited && clock < waited + 100, `${platform}: waited ${clock} ms`);
	}
});

test("stop against a serve server is refused, and the server runs on", async () => {
	const s = await world.start({ mode: "serve" });
	await s.handle.ready;
	await assert.rejects(stop(world.ctx()), (e: unknown) => e instanceof ServerError && e.code === "serve");
	assert.equal((await probe(world.ctx())).live, true);
});

test("stop with no server marks a record that is not yet marked, so no session starts the server unasked; with no record it does nothing", async () => {
	assert.deepEqual(await stop(world.ctx()), { outcome: "already-down" });
	assert.equal(world.record(), undefined);
	plant({ pid: 99 });
	assert.deepEqual(await stop(world.ctx()), { outcome: "already-down" });
	assert.equal(world.record()?.stopped, true);
});

test("serve takes over a live detached server by the restart path and waits for it to leave", async () => {
	const s = await world.start();
	await s.handle.ready;
	writeRecord(world.slot, { ...world.record()!, gui: { port: 4242, token: "t" } });
	await takeOver(world.ctx({ by: "cli serve" }), world.record()!);
	assert.equal(world.live.has(s.pid), false);
	assert.equal(world.record()?.restarting?.reason, "serve takes over");
	assert.equal(world.record()?.restarting?.by, "cli serve");
	assert.deepEqual(world.record()?.gui, { port: 4242, token: "t" }, "the record the serve server starts from still holds the port and token");
});

test("sbr-NEW-2: a stop from another broker scope or transport is refused with the restart's refusal, and the server runs on; a stop on the record's scope goes through", async () => {
	const s = await world.start();
	await s.handle.ready;
	await assert.rejects(stop(world.ctx({ env: { ...world.env, PI_INTERCOM_SCOPE_ID: "other" } })), (e: unknown) => e instanceof ServerError && e.code === "scope");
	await assert.rejects(stop(world.ctx({ platform: "win32", env: { ...world.env, PI_INTERCOM_TRANSPORT: "tcp" } })), (e: unknown) => e instanceof ServerError && e.code === "scope");
	assert.equal(world.live.has(s.pid), true, "the server was not asked to stop");
	assert.notEqual(world.record()?.stopped, true);
	assert.deepEqual(await stop(world.ctx({ by: "boss" })), { outcome: "stopped" });
});

test("sbr-NEW-3: a restart that finds the serve server down with a fresh restarting waits for the supervisor's serve and starts no detached one", async () => {
	const s = await world.start({ mode: "serve" });
	await s.handle.ready;
	// The supervisor here starts the serve again once the second requester has found the old one down and waits for it, and both wait as long as that takes (a real supervisor's 10 s).
	// A start after a fixed 120 ms came before the second's look when every requester wait woke 150 ms late: it found the new serve live, and restarted that.
	const timers = { ...FAST, supervisor: FAST.start };
	const first = restart(world.ctx({ timers }), { reason: "first" });
	await until(() => world.exitCodes.get(s.pid) === 75, "the old serve server to leave with 75");
	const second = restart(world.ctx({ by: "second requester", timers }), { reason: "second" });
	await until(() => /restart-supervisor-wait[^\n]*by="second requester"/.test(logText()), "the second requester to find the serve down and wait for its supervisor");
	const back = await world.start({ mode: "serve" });
	const [a, b] = await Promise.all([first, second]);
	assert.equal(a.record.pid, back.pid);
	assert.equal(b.record.pid, back.pid);
	assert.equal(world.spawned.length, 0, "neither requester launched a detached server");
});

test("sbr-NEW-3: a retake that waits out the budget while a serve starts reports the restart, not busy", async () => {
	const s = await world.start({ mode: "serve" });
	await s.handle.ready;
	const ctx = world.ctx({ timers: { start: 300, exit: 2000, supervisor: 200, touch: 40 } });
	const requested = restart(ctx, { reason: "r" });
	await until(() => world.exitCodes.get(s.pid) === 75, "the old serve server to leave with 75");
	// A serve that took the lock holds it while it starts, longer than the retake's budget.
	const held = await takeLock(world.slot, "serve", world.ctx().lock, 2000);
	await sleep(250);
	const back = await world.start({ mode: "serve" });
	const done = await requested;
	held.release();
	assert.equal(done.record.pid, back.pid);
	assert.equal(world.spawned.length, 0);
});

test("sbr-NEW-4: a down server always starts, whatever the once-a-minute limit says; a live one is still held to it", async () => {
	plant({ pid: 99, lastRestart: { at: new Date().toISOString(), reason: "a moment ago", by: "someone" } });
	const down = await restart(world.ctx(), { reason: "it is down", limit: true });
	assert.equal(down.server, "started");
	const s = await world.start({ mode: "detached" });
	await s.handle.ready;
	writeRecord(world.slot, { ...world.record()!, lastRestart: { at: new Date().toISOString(), reason: "a moment ago", by: "someone" } });
	await assert.rejects(restart(world.ctx(), { reason: "again", limit: true }), (e: unknown) => e instanceof ServerError && e.code === "rate");
});

test("on Windows the starter gives the server's spawn a state folder and a fresh token for the ACL check; elsewhere it gives none", async () => {
	const w = new ServerWorld();
	try {
		const tokens = new Set<string>();
		for (let i = 0; i < 3; i++) {
			const ctx = w.ctx({ platform: "win32", spawn: (spec) => (w.spawned.push(spec), { pid: 1, exited: new Promise(() => {}) }) });
			await ensure(ctx, { boss: true, deadline: ctx.now() + 300 }).catch(() => {});
		}
		for (const spec of w.spawned) {
			assert.equal(spec.acl?.dir, w.stateDir);
			assert.match(spec.acl?.token ?? "", /^[0-9a-f]{32}$/);
			tokens.add(spec.acl!.token);
		}
		assert.equal(tokens.size, w.spawned.length, "a token is not used twice");
		assert.ok(w.spawned.length >= 1);
		const before = w.spawned.length;
		await ensure(w.ctx({ platform: "linux" }), { boss: true });
		assert.equal(w.spawned[before]?.acl, undefined);
	} finally {
		await w.close();
	}
});

// --- VM pass 4, F6: a record of a server that is gone does not pin the broker scope ---

test("F6: after a stop, the next start in another pi-intercom scope runs (the stopped record keeps the old scope but does not pin it); stop and restart of a server that is gone are not refused for it; a live server in another scope still is", async () => {
	const a = { ...world.env, PI_INTERCOM_SCOPE_ID: "scope-a" }, b = { ...world.env, PI_INTERCOM_SCOPE_ID: "scope-b" };
	const first = await ensure(world.ctx({ env: a }), { boss: true });
	assert.ok("server" in first && first.server === "started");
	assert.equal(readRecord(world.slot)?.intercom.scope, "scope-a");
	// Live and in scope A: scope B is refused, as before.
	await assert.rejects(stop(world.ctx({ env: b })), (e: unknown) => e instanceof ServerError && e.code === "scope");
	await assert.rejects(restart(world.ctx({ env: b }), { reason: "r" }), (e: unknown) => e instanceof ServerError && e.code === "scope");
	assert.equal((await stop(world.ctx({ env: a }))).outcome, "stopped");
	// Gone: the old scope is on the record, and scope B is no longer refused.
	assert.equal(readRecord(world.slot)?.intercom.scope, "scope-a");
	assert.equal((await stop(world.ctx({ env: b }))).outcome, "already-down");
	const second = await ensure(world.ctx({ env: b }), { boss: true });
	assert.ok("server" in second && second.server === "started", JSON.stringify(second));
	assert.equal(readRecord(world.slot)?.intercom.scope, "scope-b");
});

test("F6: decide refuses another scope only while the server is live", () => {
	const rec = { ...({} as ServerRecord), pid: 1, version: "0.44.0", herdr: world.slot.herdr, intercom: { scope: "a", transport: "default" as const }, stopped: true };
	const env = { PI_INTERCOM_SCOPE_ID: "b" };
	assert.deepEqual(look({ env }, { record: rec, live: false }), { do: "nothing", why: "stopped" });
	assert.equal(look({ env }, { record: { ...rec, stopped: false }, live: false }).do, "start");
	assert.deepEqual(look({ env }, { record: rec, live: true }), { do: "refuse", why: "scope", text: "the sb server runs in another pi-intercom scope or transport than this session, so this session uses none" });
});

// --- R6-F003: the scope is pinned while the record's process runs, even when it is slow to answer hello ---

test("R6-F003: a server that runs but did not answer hello in time still pins its scope (look, stop, restart); a stopped or dead record does not", async () => {
	const rec = { ...({} as ServerRecord), pid: 1, version: "0.44.0", herdr: world.slot.herdr, intercom: { scope: "a", transport: "default" as const } };
	const env = { PI_INTERCOM_SCOPE_ID: "b" };
	const slow = look({ env }, { record: rec, live: false, runs: true } as Parameters<typeof decide>[1]);
	assert.equal(slow.do === "refuse" && slow.why, "scope");
	assert.deepEqual(look({ env }, { record: { ...rec, stopped: true }, live: false, runs: false } as Parameters<typeof decide>[1]), { do: "nothing", why: "stopped" });
	assert.equal(look({ env }, { record: rec, live: false, runs: false } as Parameters<typeof decide>[1]).do, "start");
	// A scope-A server whose hello never answers: its pid runs, so scope B can neither stop nor restart it.
	secretDir(world.slot.dir); // the socket is not there: the hello fails, and the pid (this process) runs
	writeRecord(world.slot, { ...rec, pid: process.pid, started: "T-RUN", socket: join(world.slot.dir, "mute.sock"), secret: "s".repeat(64), log: "/l", mode: "detached", desk: false, intercomId: "x" } as ServerRecord);
	const b = world.ctx({ env: { ...world.env, ...env }, alive: () => true, startOf: () => "T-RUN" });
	assert.equal((await probe(b)).runs, true);
	await assert.rejects(stop(b), (e: unknown) => e instanceof ServerError && e.code === "scope");
	await assert.rejects(restart(b, { reason: "r" }), (e: unknown) => e instanceof ServerError && e.code === "scope");
	assert.equal(readRecord(world.slot)?.stopped, undefined, "the record was not marked stopped");
});

test("R7-F004: the scope is pinned by a process that runs only when the record's start time is there and the pid has it now; a reused pid or a record without a start time pins nothing", async () => {
	secretDir(world.slot.dir);
	const base = { pid: process.pid, version: "0.44.0", herdr: world.slot.herdr, mode: "detached", desk: false, intercom: { scope: "a", transport: "default" }, log: "/l", socket: join(world.slot.dir, "mute.sock"), secret: "s".repeat(64), intercomId: "x" } as unknown as ServerRecord;
	for (const [started, now, runs] of [["T1", "T1", true], ["T1", "T2", false], ["T1", undefined, false], [undefined, "T1", false]] as const) {
		writeRecord(world.slot, { ...base, ...(started ? { started } : {}) });
		const found = await probe(world.ctx({ alive: () => true, startOf: () => now }));
		assert.equal(found.runs, runs, `${started} vs ${now}`);
	}
});

// --- VM pass 5, F11: a server that runs and refused this process for lack of permission is alive, never gone ---

import { chmodSync } from "node:fs";
import { alive as realAlive } from "../src/remote.ts";

/** A control socket of this process's "server" that this process may not open (mode 000): connect gives EACCES, as an elevated server's pipe does for a filtered token. */
async function deniedServer() {
	secretDir(world.slot.dir);
	const socket = join(world.slot.dir, "d.sock");
	const server = createServer((c) => c.destroy());
	await new Promise<void>((resolve) => server.listen(socket, resolve));
	chmodSync(socket, 0o000);
	writeRecord(world.slot, { pid: process.pid, started: "T-RUN", version: "0.44.0", herdr: world.slot.herdr, mode: "detached", desk: false, intercom: { transport: "default" }, log: "/l", socket, secret: "s".repeat(64), intercomId: "x" } as ServerRecord);
	return { close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test("F11: callControl tells an endpoint that refuses this process (EACCES or EPERM) as `denied`, not as no server", async () => {
	const s = await deniedServer();
	try {
		await assert.rejects(callControl(readRecord(world.slot)!.socket, "x", undefined, 1000), (e: unknown) => (e as { failure?: string }).failure === "denied");
		await assert.rejects(callControl(join(world.slot.dir, "none.sock"), "x", undefined, 1000), (e: unknown) => (e as { failure?: string }).failure === "no-server");
	} finally {
		await s.close();
	}
});

test("F11: probe says denied (alive, unreachable) and not gone; status shows live with reachable false and a warning; the look starts nothing; up finds it with a warning and starts no second server", async () => {
	const s = await deniedServer();
	try {
		const ctx = world.ctx({ alive: () => true, startOf: () => "T-RUN" });
		const seen = await probe(ctx);
		assert.deepEqual([seen.live, seen.denied, seen.runs], [false, true, true]);
		assert.equal(stateOf(ctx, seen), "live");
		assert.deepEqual(look({}, seen), { do: "nothing", why: "live" });
		const shown = await describe(ctx);
		assert.equal(shown.state, "live");
		assert.equal(shown.reachable, false);
		assert.match(String(shown.warning), /runs but this process may not reach it.*elevated shell/);
		const done = await ensure(ctx, { boss: true });
		assert.ok("server" in done && done.server === "found");
		assert.equal(world.spawned.length, 0, "no second server");
	} finally {
		await s.close();
	}
});

test("F11: stop and restart of a server that refused this process say so (`unreachable`, from an elevated shell) and do not mark it stopped or start another; a gone server is still already-down", async () => {
	const s = await deniedServer();
	try {
		const ctx = world.ctx({ alive: () => true, startOf: () => "T-RUN" });
		await assert.rejects(stop(ctx), (e: unknown) => e instanceof ServerError && e.code === "unreachable" && /elevated shell/.test(e.message));
		await assert.rejects(restart(ctx, { reason: "r", boss: true }), (e: unknown) => e instanceof ServerError && e.code === "unreachable");
		assert.equal(readRecord(world.slot)?.stopped, undefined, "not marked stopped");
		assert.equal(world.spawned.length, 0);
		assert.equal((await stop(world.ctx({ alive: () => false }))).outcome, "already-down", "a dead pid is gone");
	} finally {
		await s.close();
	}
});

test("R9-F001: a fresh CLI whose start-time read takes longer than the wait (3.5 s on Windows) still sees the denied server as live and unreachable: stop refuses, the record is not stopped, ensure starts no second server", async () => {
	const s = await deniedServer();
	try {
		// The read resolves (to the right time) after 3500 ms of fake time; the wait gives up at the bound first.
		const slow = (_ms: number) => new Promise<void>((resolve) => setTimeout(resolve, 5));
		const ctx = world.ctx({ alive: () => true, startOf: () => undefined, startedLater: () => new Promise<string>((resolve) => setTimeout(() => resolve("T-RUN"), 200)), sleep: (ms) => slow(Math.min(ms, 3000)) });
		const seen = await probe(ctx);
		assert.deepEqual([seen.live, seen.denied, seen.runs], [false, true, true]);
		assert.equal(stateOf(ctx, seen), "live");
		await assert.rejects(stop(ctx), (e: unknown) => e instanceof ServerError && e.code === "unreachable");
		assert.equal(readRecord(world.slot)?.stopped, undefined, "not marked stopped");
		const done = await ensure(ctx, { boss: true });
		assert.ok("server" in done && done.server === "found");
		assert.equal(world.spawned.length, 0, "no second server");
	} finally {
		await s.close();
	}
});

test("the wait for a start time on the denied path is ended when the read answers first: its timer is cleared, not left to run out its 3 s", async () => {
	const s = await deniedServer();
	try {
		const signals: (AbortSignal | undefined)[] = [];
		const ctx = world.ctx({ alive: () => true, startOf: () => undefined, startedLater: async () => "T-RUN", sleep: (_ms: number, signal?: AbortSignal) => (signals.push(signal), new Promise<void>(() => {})) });
		const seen = await probe(ctx);
		assert.deepEqual([seen.live, seen.denied, seen.runs], [false, true, true]);
		assert.equal(signals.length, 1, "one wait was started");
		assert.equal(signals[0]?.aborted, true, "and ended when the race was over");
	} finally {
		await s.close();
	}
});

test("a process that probes a denied server and leaves by itself is not held by the 3 s wait for a start time (the real timer is cleared)", async () => {
	const s = await deniedServer();
	try {
		// What this asks is what holds the child's loop once the probe has answered: the child reports its active timers before and after.
		const code = `import { makeCtx, probe } from ${JSON.stringify(new URL("../src/server/client.ts", import.meta.url).href)};
import { slotOf, secretDir } from ${JSON.stringify(new URL("../src/server/record.ts", import.meta.url).href)};
const slot = slotOf(process.argv[1], process.env);
const ctx = makeCtx({ slot, version: "0.44.0", cli: "/fake/cli.mjs", by: "child", env: process.env, platform: "linux", alive: () => true, startOf: () => undefined, startedLater: async () => "T-RUN", prepare: (s) => secretDir(s.dir), spawn: () => { throw new Error("no spawn"); } });
setTimeout(() => process.exit(3), 10000).unref();
const before = process.getActiveResourcesInfo().filter((r) => r === "Timeout");
const seen = await probe(ctx);
process.stdout.write(JSON.stringify({ denied: seen.denied, before, after: process.getActiveResourcesInfo().filter((r) => r === "Timeout") }));`;
		const run = spawnSync(process.execPath, ["--input-type=module", "-e", code, world.stateDir], { encoding: "utf8", timeout: 60_000, env: world.env });
		assert.equal(run.status, 0, `exit ${run.status}: ${run.stderr}`);
		const out = JSON.parse(run.stdout) as { denied: boolean; before: string[]; after: string[] };
		assert.equal(out.denied, true);
		assert.deepEqual(out.after, out.before, "no timer holds the loop once the probe has answered");
	} finally {
		await s.close();
	}
});

test("F11: a process query that is refused (EPERM) counts as alive, one that finds no process as gone", () => {
	const kill = process.kill;
	try {
		process.kill = ((_pid: number) => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); }) as typeof process.kill;
		assert.equal(realAlive(4242), true);
		process.kill = ((_pid: number) => { throw Object.assign(new Error("ESRCH"), { code: "ESRCH" }); }) as typeof process.kill;
		assert.equal(realAlive(4242), false);
	} finally {
		process.kill = kill;
	}
});

test("F13: probe asks for no start time when the server answers hello (no PowerShell start for stop or status); it asks when the hello fails", async () => {
	const asked: number[] = [];
	const first = await ensure(world.ctx(), { boss: true });
	assert.ok("server" in first);
	const ctx = world.ctx({ startOf: (pid) => (asked.push(pid), "T") });
	const seen = await probe(ctx);
	assert.equal(seen.live, true);
	assert.deepEqual(asked, [], "the hello is the proof");
	assert.equal((await stop(ctx)).outcome, "stopped");
	assert.deepEqual(asked, [], "and stop asks for none either");
});

test("R8-F004, R9-F001: a refusal for lack of permission is a running server that cannot be reached, unless the process under the pid is known to have started at another time than the record says; an unknown or slow start time stays denied", async () => {
	const s = await deniedServer();
	try {
		for (const [name, startedLater, runs] of [
			["matches", async () => "T-RUN", true],
			["differs", async () => "T-OTHER", false],
			["unknown", async () => undefined, true],
			["failed read", async () => { throw new Error("no"); }, true],
			["never arrives", () => new Promise<string | undefined>(() => {}), true],
		] as const) {
			const seen = await probe(world.ctx({ alive: () => true, startOf: () => undefined, startedLater, sleep: (ms) => sleep(Math.min(ms, 30)) }));
			assert.deepEqual([seen.runs, seen.denied === true, seen.live], [runs, runs, false], name);
			assert.equal(stateOf(world.ctx(), seen), runs ? "live" : "gone", name);
		}
		// A record with no start time cannot be told from another process: it stays denied, as it did before the start time was asked for.
		const rec = readRecord(world.slot)!;
		writeRecord(world.slot, { ...rec, started: undefined });
		const bare = await probe(world.ctx({ alive: () => true, startOf: () => undefined, startedLater: async () => "T-RUN" }));
		assert.deepEqual([bare.runs, bare.denied === true], [true, true]);
	} finally {
		await s.close();
	}
});

// --- R13-F001: a server of an older package does not take the new handshake ---

/** A running server of an older package: its pid runs and has the record's start time, and its socket closes the hello it does not know (the older handshake's refusal of a hello with no secret). */
async function olderServer(over: Partial<ServerRecord> = {}) {
	secretDir(world.slot.dir);
	const socket = join(world.slot.dir, "older.sock"), seen: string[] = [];
	const older = createServer((conn) => conn.setEncoding("utf8").on("data", (chunk: string) => (seen.push(chunk), conn.destroy())).on("error", () => {}));
	await new Promise<void>((resolve) => older.listen(socket, resolve));
	world.live.add(7);
	plant({ pid: 7, version: "0.43.0", started: "T-7", socket, ...over });
	const killed: [number, string][] = [];
	const ctx = (over: Partial<Parameters<typeof world.ctx>[0]> = {}) => world.ctx({ startOf: (pid) => (pid === 7 ? "T-7" : undefined), kill: (pid, signal) => { killed.push([pid, signal]); world.live.delete(pid); older.close(); }, ...over });
	return { ctx, killed, seen, close: () => older.close() };
}

test("R13-F001: a running server of an older package that closes the new hello is legacy, not gone and not live; an equal or newer record is not", async () => {
	const o = await olderServer();
	try {
		const seen = await probe(o.ctx());
		assert.equal(seen.live, false);
		assert.equal(seen.legacy, true);
		assert.equal(seen.runs, true);
		assert.ok(o.seen.length >= 1 && o.seen.every((chunk) => !chunk.includes("s".repeat(64))), "the secret was not sent to it");
		assert.equal((await probe(o.ctx({ startOf: () => "T-reused" }))).legacy, undefined, "a pid with another start time is not the record's server");
		plant({ pid: 7, version: "0.44.0", started: "T-7", socket: join(world.slot.dir, "older.sock") });
		assert.equal((await probe(o.ctx())).legacy, undefined, "the same package's server that refuses is not legacy");
		plant({ pid: 7, version: "0.45.0", started: "T-7", socket: join(world.slot.dir, "older.sock") });
		assert.equal((await probe(o.ctx())).legacy, undefined, "a server of a newer package is never signalled by an older one");
		plant({ pid: 7, version: "0.43.0", started: "T-7", socket: join(world.slot.dir, "older.sock"), intercom: { scope: "a", transport: "default" } });
		const other = o.ctx({ env: { ...world.env, PI_INTERCOM_SCOPE_ID: "b" } });
		assert.equal((await probe(other)).legacy, undefined, "a server of another broker scope is not ended from here");
		await assert.rejects(stop(other), (e: unknown) => e instanceof ServerError && e.code === "scope");
		assert.deepEqual(o.killed, []);
	} finally {
		o.close();
	}
});

test("R13-F001: status tells a legacy server as not reachable, with the words; ensure signals it once and starts the new one; the signal is not a stop", async () => {
	const o = await olderServer();
	try {
		const said = await describe(o.ctx());
		assert.equal(said.reachable, false);
		assert.match(String(said.warning), /pi-straw-boss 0\.43\.0.*control protocol.*0\.44\.0/);
		const got = await ensure(o.ctx());
		assert.ok("server" in got && got.server === "started", JSON.stringify(got));
		assert.deepEqual(o.killed, [[7, "SIGTERM"]]);
		assert.notEqual(world.record()?.pid, 7);
		assert.equal(world.record()?.stopped, undefined);
		assert.equal((await probe(world.ctx())).live, true);
	} finally {
		o.close();
	}
});

test("R13-F001: restart and stop end a legacy server by signal too; a legacy server that does not exit fails with exit-timeout and the words", async () => {
	const r = await olderServer();
	try {
		const done = await restart(r.ctx(), { reason: "r" });
		assert.equal(done.server, "started");
		assert.deepEqual(r.killed, [[7, "SIGTERM"]]);
	} finally {
		r.close();
	}
	await world.close();
	world = new ServerWorld();
	const s = await olderServer();
	try {
		const out = await stop(s.ctx());
		assert.equal(out.outcome, "already-down");
		assert.deepEqual(s.killed, [[7, "SIGTERM"]]);
		assert.equal(readRecord(world.slot)?.stopped, true);
	} finally {
		s.close();
	}
	await world.close();
	world = new ServerWorld();
	const stuck = await olderServer();
	try {
		const timers = { start: 1000, exit: 200, supervisor: 50, touch: 30 };
		await assert.rejects(ensure(stuck.ctx({ timers, alive: () => true, kill: () => {} })), (e: unknown) => e instanceof ServerError && e.code === "exit-timeout" && /pi-straw-boss 0\.43\.0.*older control protocol/.test((e as Error).message));
	} finally {
		stuck.close();
	}
});

test("R13-F001: a session of an older package (the old hello, the secret in it) is told the mismatch by a new server, whose words reach it, and the secret is not looked at", async () => {
	const s = await world.start();
	await s.handle.ready;
	const rec = world.record()!;
	// An older package's session sends the old hello (the secret in it): the server answers a protocol mismatch, whose words reach the session, and does not look at the secret.
	const text = await new Promise<string>((resolve) => {
		const conn = createConnection(rec.socket).setEncoding("utf8");
		conn.on("connect", () => conn.write(`${JSON.stringify({ cmd: "hello", secret: rec.secret, nonce: "n" })}\n`));
		conn.on("data", (c: string) => resolve(JSON.parse(c.split("\n")[0]!).error));
		conn.on("error", () => {});
	});
	assert.match(text, /protocol mismatch.*standing main for a reload pass/);
	assert.equal((await probe(world.ctx())).live, true, "the new client still reaches it");
});

test("a server whose start time text stepped with the clock and whose hello is slow, or refused, still runs: nothing is started beside it; a pid of another birth is not it", async () => {
	const s = await deniedServer(), mute = createServer(() => {}), socket = join(world.slot.dir, "mute.sock");
	await new Promise<void>((resolve) => mute.listen(socket, resolve));
	try {
		const denied = { ...readRecord(world.slot)!, birth: "b:1" } as ServerRecord, slow = { ...denied, socket };
		const at = async (record: ServerRecord, started: string, birth: string) => {
			writeRecord(world.slot, record);
			const seen = await probe(world.ctx({ alive: () => true, startOf: () => started, birthOf: () => birth }), undefined, false, 50);
			return [seen.runs, Boolean(seen.denied), Boolean(seen.slow)];
		};
		assert.deepEqual([await at(slow, "T-stepped", "b:1"), await at(denied, "T-stepped", "b:1")], [[true, false, true], [true, true, false]]);
		assert.deepEqual([await at(slow, "T-RUN", "b:9"), await at(denied, "T-RUN", "b:9")], [[false, false, false], [false, false, false]]);
	} finally {
		mute.close();
		await s.close();
	}
});
