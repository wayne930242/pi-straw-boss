import assert from "node:assert/strict";
import fs, { statSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createKids } from "../src/server/runkids.ts";
import { createRuns, type Runs } from "../src/server/runs.ts";
import type { RunsOptions, ServiceRef } from "../src/server/runtypes.ts";
import { readNotes, readRun, readTimer, writeRun } from "../src/server/towerrunstore.ts";
import { appendEvent, readQueue, towerDir } from "../src/server/towerstore.ts";
import { fakeClock } from "./fake-clock.ts";
import { ServerWorld, until } from "./server-world.ts";

const ws = "wA", pane = "wA:p1", lost = 30_000;
const owner = { runId: "aaa", pid: 7001, pane, started: "T-7001" };
const next = { runId: "bbb", pid: 7002, pane, started: "T-7002" };
const claim = async (runs: Runs, req = owner) => {
	const reply = await runs.claim(req);
	assert.ok("token" in reply, JSON.stringify(reply));
	return reply.token;
};
const take = async (runs: Runs, token: string) => {
	const poll = await runs.poll({ token, idle: true });
	assert.ok("event" in poll && poll.event);
	assert.equal(runs.taken({ token, id: poll.event.id }).ok, true);
	return poll.event.id;
};

/** The records, attach, claim, poll and watch are real. Only the clock, process observations and the tower's ports are ours. */
function rig(t: TestContext, pidless = false) {
	const world = new ServerWorld(), { slot } = world, clock = fakeClock();
	const service = { workspace: ws, pane, tab: "wA:t1", label: "A", name: "tower", id: "sb-tower-wa", seq: 0, created: new Date(clock.now()).toISOString() };
	const ref: ServiceRef = {
		workspace: ws, record: () => service, live: () => true, proven: async () => true, cwd: async () => world.root, towerKey: async () => undefined,
		yieldPane: async () => {}, freed: () => {}, brief: async () => ({ text: "brief", digestKeys: [] }), clearDigest: async () => {}, allyBrief: async () => ({ text: "ally" }), allyLine: item => item.text,
	};
	const wait = Promise.withResolvers<void>(), starts: string[] = [], keys: string[] = [];
	const state = { pid: owner.pid, load: 0, enabled: false, readable: true, start: owner.started, birth: undefined as string | undefined };
	world.live.add(owner.pid);
	const options: RunsOptions = {
		slot, now: clock.now, log: { line: () => {}, hide: () => {} }, enabled: () => state.enabled, max: () => 1, model: () => undefined, loadPerCore: () => state.load,
		timers: { wake: 1, watch: 60_000, lost }, sleep: () => wait.promise, settings: async () => {}, newId: () => next.runId,
		startPi: async (_run, _sleep, _name, _pane, args) => { starts.push(args[args.indexOf("--sb-run") + 1]!); state.pid = next.pid; world.live.add(next.pid); },
		alive: pid => world.live.has(pid), startOf: pid => pid === owner.pid ? state.start : `T-${pid}`, birthOf: () => state.birth, kill: () => {}, procs: async () => undefined,
		run: async args => {
			if (args[1] !== "process-info") { keys.push(args.join(" ")); return "{}"; }
			if (!state.readable) throw new Error("Herdr is not answering");
			const processes = state.pid ? [{ pid: state.pid, name: "pi" }] : [{ pid: 55, name: "zsh" }];
			return JSON.stringify({ result: { process_info: { foreground_processes: processes } } });
		},
	};
	// A record of an older build, with no heartbeat. Its first attach gives it one reconnect window, not one per server.
	writeRun(slot, { workspace: ws, id: owner.runId, kind: "local", pane, agent: "tower", startedAt: new Date(clock.now() - 10 * lost).toISOString(), events: [], acted: [], ...(pidless ? {} : { pid: owner.pid, started: owner.started, claimed: true }) });
	const attach = () => { const runs = createRuns(options); runs.attach(ref); return runs; };
	let runs = attach();
	t.after(async () => { await runs.stop(); wait.resolve(); await world.close(); });
	const restart = async () => { await runs.stop(); runs = attach(); return runs; };
	const row = () => readRun(slot, ws, owner.runId)!;
	const send = (text: string) => appendEvent(slot, service, { kind: "intercom", text, at: service.created }).id;
	const successor = async () => {
		state.enabled = true;
		runs.poke(ws);
		await until(() => readRun(slot, ws, next.runId)?.pid, "the successor's pid");
		const token = await claim(runs, next);
		wait.resolve();
		assert.deepEqual(starts, [next.runId]);
		return token;
	};
	return { runs, clock, state, slot, ref, options, keys, row, send, restart, successor, exit: () => world.live.delete(owner.pid) };
}

test("each restart spends the same reconnect window, even for an old record; only a confirmed exit frees the slot", async t => {
	const r = rig(t);
	r.clock.advance(lost / 2);
	await r.restart();
	r.clock.advance(lost / 2 + 1);
	const runs = await r.restart();
	assert.equal((await runs.claim(owner)).ok, false, "attach is not a heartbeat, even before the first tick");
	await runs.tick();
	assert.equal(runs.running(), 1);
	assert.equal(r.row().outcome, undefined);
	r.exit();
	await runs.tick();
	await runs.tick();
	assert.equal(runs.running(), 0);
	assert.equal(r.row().outcome, "crashed");
});

test("live polls checkpoint bounded writes, not bearer tokens; a real reconnect renews the claim", async t => {
	const r = rig(t), token = await claim(r.runs);
	const inode = () => statSync(join(towerDir(r.slot, ws), "runs", `${owner.runId}.json`)).ino;
	const initial = r.row(), first = inode();
	for (let i = 0; i < 20; i++) {
		r.clock.advance(20);
		assert.equal((await r.runs.poll({ token })).ok, true);
		assert.equal(inode(), first, "not one durable rename per poll");
	}
	for (let i = 0; i < 5; i++) { r.clock.advance(lost / 2); await r.runs.poll({ token }); }
	assert.notDeepEqual(r.row(), initial, "a busy owner renewed on disk, even without taking an event");
	assert.ok(!JSON.stringify(r.row()).includes(token));
	r.clock.advance(lost - 1);
	const again = await r.restart();
	assert.equal((await again.poll({ token })).ok, false);
	const renewed = await claim(again);
	assert.notEqual(renewed, token);
	r.clock.advance(lost - 1);
	assert.ok(await claim(await r.restart()));
});

test("a reclaim held in the brief past expiry cannot renew, even without a watcher tick", async t => {
	const r = rig(t);
	await claim(r.runs);
	const gate = Promise.withResolvers<void>();
	r.ref.brief = async () => { await gate.promise; return { text: "late", digestKeys: [] }; };
	const runs = await r.restart(), late = runs.claim(owner);
	r.clock.advance(lost + 1);
	gate.resolve();
	assert.equal((await late).ok, false);
});

test("expiry survives another restart and a load change; recovery returns only unsettled work, once, to one successor", async t => {
	const r = rig(t), old = r.runs, token = await claim(old);
	const settled = r.send("already handled"), uncertain = r.send("check before acting");
	assert.equal(await take(old, token), settled);
	old.acted(owner.runId, [settled]);
	assert.equal(await take(old, token), uncertain);
	const delivery = old.deliveryOf(owner.runId, [uncertain], "same send");
	assert.ok(delivery);
	const call = old.callStarted(owner.runId);
	const first = await r.restart();
	r.clock.advance(lost + 1);
	await first.tick();
	r.state.load = 4;
	const second = await r.restart();
	assert.equal((await second.claim(owner)).ok, false, "a longer window cannot undo an observed expiry");
	assert.equal(second.running(), 1);
	assert.deepEqual(second.queue(ws), []);
	r.exit();
	await second.tick();
	await second.tick();
	const ended = r.row();
	assert.equal(ended.outcome, "crashed");
	const back = second.queue(ws);
	assert.deepEqual(back.map(e => [e.id, e.flag, e.crashes]), [[uncertain, "crash", 1]]);
	const third = await r.restart();
	assert.deepEqual(third.queue(ws), back);
	const fresh = await r.successor();
	assert.equal(await take(third, fresh), uncertain);
	assert.equal(third.deliveryOf(next.runId, [uncertain], "same send"), delivery);
	old.acted(owner.runId, [uncertain]);
	old.callEnded(call);
	assert.deepEqual(r.row(), ended);
	assert.equal((await third.release({ token })).ok, false);
	assert.equal((await third.claim(owner)).ok, false);
	assert.deepEqual(readQueue(r.slot, ws).map(e => [e.id, e.taken?.run]), [[uncertain, next.runId]]);
});

test("a stopped server's late tool result, poll, taken and handoff cannot overwrite a reconnected owner", async t => {
	const r = rig(t), old = r.runs, token = await claim(old);
	const id = r.send("possibly handled");
	await take(old, token);
	const held = Promise.withResolvers<undefined>();
	r.options.unforwarded = () => held.promise;
	const late = old.done({ token, note: "old handoff", wakeAfter: 5 });
	const call = old.callStarted(owner.runId);
	const more = r.send("next event");
	assert.ok("event" in await old.poll({ token, idle: true }));
	const runs = await r.restart(), fresh = await claim(runs);
	assert.equal(await take(runs, fresh), more);
	runs.acted(owner.runId, [more]);
	const current = r.row();
	held.resolve(undefined);
	const result = await late;
	old.acted(owner.runId, [id]);
	old.callEnded(call);
	assert.deepEqual(r.row(), current);
	assert.equal(result.ok, false);
	assert.equal(readTimer(r.slot, ws), undefined);
	assert.deepEqual(readNotes(r.slot, ws), []);
	assert.equal((await old.poll({ token })).ok, false);
	assert.equal(old.taken({ token, id: more }).ok, false);
	assert.equal((await old.release({ token })).ok, false);
});

test("a silent owner cannot acknowledge an old offer or revive its claim with a poll after the watch orders it out", async t => {
	const r = rig(t), token = await claim(r.runs), id = r.send("not taken");
	assert.ok("event" in await r.runs.poll({ token, idle: true }));
	r.clock.advance(lost + 1);
	await r.runs.tick();
	assert.equal(r.runs.taken({ token, id }).ok, false);
	assert.deepEqual(await r.runs.poll({ token }), { ok: true, command: { type: "quit" } });
	assert.equal((await r.runs.release({ token })).ok, false, "release is not proof that the process exited");
	assert.equal((await (await r.restart()).claim(owner)).ok, false);
});

test("no PID and an unreadable foreground is not an empty pane, even after the original window expires", async t => {
	const r = rig(t, true);
	r.state.readable = false;
	r.clock.advance(lost - 1);
	const runs = await r.restart();
	r.clock.advance(lost + 1);
	await runs.tick();
	assert.equal(runs.running(), 1);
	assert.equal(r.row().outcome, undefined);
	r.state.readable = true;
	r.state.pid = 0;
	await runs.tick();
	assert.equal(r.row().outcome, "crashed");
});

test("a reused PID cannot reclaim or get the old run's quit keys, and two observations release the slot", async t => {
	const r = rig(t);
	r.state.start = "a later process";
	assert.equal((await r.runs.claim(owner)).ok, false);
	r.clock.advance(lost + 1);
	await r.runs.tick();
	await r.runs.tick();
	assert.equal(r.row().outcome, "crashed");
	assert.deepEqual(r.keys, []);
});

test("a PID lookup still in flight cannot race a shell sighting, nor write over a later server's recovered PID", async t => {
	const r = rig(t, true), lookup = Promise.withResolvers<undefined>();
	r.options.procs = () => lookup.promise;
	const first = await r.restart();
	await first.tick();
	const resolving = first.attach(r.ref).run?.resolving;
	assert.ok(resolving);
	r.clock.advance(lost + 1);
	r.state.pid = 0;
	await first.tick();
	assert.equal(first.running(), 1);
	r.state.pid = next.pid;
	r.options.procs = async () => undefined;
	const second = await r.restart();
	await second.tick();
	await until(() => r.row().pid === next.pid, "PID recovered on the next server");
	lookup.resolve(undefined);
	await resolving;
	assert.equal(r.row().pid, next.pid);
});

test("an interrupted headless start is marked before its launch cwd read, even with a viewer pane", async t => {
	const r = rig(t), gate = Promise.withResolvers<string>();
	await r.runs.detach(ws);
	const port = { on: () => true, env: {}, dir: () => towerDir(r.slot, ws), pi: () => assert.fail("no child should start") };
	r.options.kids = createKids({ port, log: r.options.log, now: r.clock.now });
	let reads = 0;
	r.ref.cwd = () => ++reads === 1 ? Promise.resolve(r.slot.dir) : gate.promise;
	r.send("after the restart");
	r.state.enabled = true;
	await r.restart();
	await until(() => reads === 2, "the child start waiting on cwd");
	r.state.enabled = false;
	const before = readRun(r.slot, ws, next.runId);
	const after = await r.restart();
	gate.resolve(r.slot.dir);
	assert.equal(before?.headless, true);
	assert.equal(after.running(), 0);
	assert.equal(readRun(r.slot, ws, next.runId)?.outcome, "quit");
	assert.equal(after.queue(ws).length, 1);
});

test("old tabless starts with neither child marker nor PID occupy no workspace, device or pane after restart", async t => {
	const r = rig(t, true), legacy = { ...r.row(), pane: "", lease: undefined };
	writeRun(r.slot, legacy);
	writeRun(r.slot, { ...legacy, id: next.runId, kind: "ally", device: "device" });
	r.options.run = async args => { r.keys.push(args.join(" ")); throw new Error("no pane"); };
	const runs = await r.restart();
	r.clock.advance(lost + 1);
	await runs.tick();
	assert.deepEqual(r.keys, []);
	assert.equal(runs.running(), 0);
	assert.equal(r.row().outcome, "quit");
	assert.equal(readRun(r.slot, ws, next.runId)?.outcome, "quit");
});

test("a transient legacy heartbeat write failure leaves all runs watched; retry persists the original deadline once", async t => {
	const r = rig(t), legacy = { ...r.row(), lease: undefined }, at = r.clock.now();
	writeRun(r.slot, { ...legacy, startedAt: new Date(Date.parse(legacy.startedAt) - 1).toISOString(), id: next.runId, kind: "ally", device: "device", pid: undefined });
	writeRun(r.slot, legacy);
	const rename = fs.renameSync, path = join(towerDir(r.slot, ws), "runs", `${owner.runId}.json`);
	let failures = 0, runs: Runs;
	fs.renameSync = (src, dst) => {
		if (String(dst) === path) { failures++; throw new Error("disk unavailable"); }
		rename(src, dst);
	};
	syncBuiltinESMExports();
	try {
		runs = await r.restart();
		assert.equal(runs.running(), 2);
		assert.equal(runs.attach(r.ref).allies.size, 1);
		assert.equal(runs.running(), 2, "re-attaching did not double the slots");
		assert.equal(failures, 1);
		assert.equal(r.row().lease, undefined);
	} finally { fs.renameSync = rename; syncBuiltinESMExports(); }
	r.clock.advance(lost / 2);
	await runs.tick();
	assert.equal(r.row().lease?.at, at, "the tick retries without granting more time");
	r.clock.advance(lost / 2 + 1);
	const again = await r.restart();
	assert.equal((await again.claim(owner)).ok, false);
	assert.equal(again.running(), 2);
});

test("a predecessor's late success cannot drop the same event parked later by its successor", async t => {
	const r = rig(t), { runs } = r, token = await claim(runs), id = r.send("check before acting");
	assert.equal(await take(runs, token), id);
	const first = runs.callStarted(owner.runId);
	await runs.release({ token });
	r.clock.advance(120_001);
	await runs.tick();
	runs.deliverAgain(ws, id);
	const fresh = await r.successor();
	assert.equal(await take(runs, fresh), id);
	const second = runs.callStarted(next.runId);
	await runs.release({ token: fresh });
	r.clock.advance(120_001);
	await runs.tick();
	const before = readQueue(r.slot, ws, true);
	assert.equal(before[0]?.id, id);
	runs.acted(owner.runId, [id]);
	runs.callEnded(first);
	assert.deepEqual(readQueue(r.slot, ws, true), before);
	runs.acted(next.runId, [id]);
	runs.callEnded(second);
	assert.deepEqual(readQueue(r.slot, ws, true), []);
});

test("restart after a late success was recorded but before its own grace park was removed cannot replay it", async t => {
	const r = rig(t), token = await claim(r.runs), id = r.send("done");
	await take(r.runs, token);
	r.runs.callStarted(owner.runId);
	await r.runs.release({ token });
	r.clock.advance(120_001);
	await r.runs.tick();
	assert.equal(readQueue(r.slot, ws, true)[0]?.id, id);
	writeRun(r.slot, { ...r.row(), acted: [id] }); // crash between the two writes of acted()
	const runs = await r.restart();
	assert.deepEqual(runs.status(ws)?.parked, []);
	assert.throws(() => runs.deliverAgain(ws, id));
});

test("the load allowance and a measured sleep survive a restart; attaching itself grants no sleep credit", async t => {
	const r = rig(t);
	await claim(r.runs);
	r.state.load = 3;
	r.clock.advance(2 * lost);
	const runs = await r.restart();
	await runs.tick();
	const token = await claim(runs);
	r.state.load = 0;
	r.clock.advance(3_600_000);
	await runs.tick();
	assert.equal((await runs.poll({ token })).ok, true);
	const again = await r.restart();
	const reconnected = await claim(again);
	await again.tick();
	assert.deepEqual(await again.poll({ token: reconnected }), { ok: true }, "sleep did not consume the run cap");
});

test("a run whose pi's start time text stepped with the clock is not lost: it keeps its slot, its claim again is taken, from an older pi too, and its quit keys go out", async t => {
	const r = rig(t);
	writeRun(r.slot, { ...r.row(), birth: "b:1" });
	r.state.birth = "b:1";
	const step = async () => (r.state.start = `stepped ${r.state.start}`, r.restart());
	let runs = await step();
	r.clock.advance(1);
	await runs.tick();
	await runs.tick();
	assert.equal(runs.running(), 1);
	await claim(runs, { ...owner, started: r.state.start, birth: "b:1" } as never);
	runs = await step();
	await claim(runs, { ...owner, started: r.state.start }); // a pi of 0.188.1 or older says its text alone; the pid in the record has its birth
	runs = await step();
	assert.equal((await runs.claim({ ...owner, birth: "b:9" } as never)).ok, false, "a claim that says another birth is another process's");
	r.clock.advance(lost + 1);
	await runs.tick();
	await until(() => r.keys.some((k) => k.endsWith("/quit")), "the quit keys: it did not come back, so it is asked to leave");
	assert.equal(r.row().outcome, undefined);
});

test("a PID of another birth is not the run's, though its start time text is the same", async t => {
	const r = rig(t);
	writeRun(r.slot, { ...r.row(), birth: "b:1" });
	r.state.birth = "b:9";
	const runs = await r.restart();
	assert.equal((await runs.claim(owner)).ok, false);
	r.clock.advance(lost + 1);
	await runs.tick();
	await runs.tick();
	assert.equal(r.row().outcome, "crashed");
	assert.deepEqual(r.keys, []);
});

test("the record of a new run names its pi's birth beside the PID and the start time", async t => {
	const r = rig(t);
	r.state.birth = "b:2";
	r.exit();
	await r.runs.tick();
	await r.runs.tick();
	r.send("next");
	await r.successor();
	assert.deepEqual((({ pid, started, birth }) => ({ pid, started, birth }))(readRun(r.slot, ws, next.runId)!), { pid: next.pid, started: next.started, birth: "b:2" });
});
