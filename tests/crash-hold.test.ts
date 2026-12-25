import assert from "node:assert/strict";
import fs, { readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { nextHold, saveRecovery } from "../src/server/crashretry.ts";
import { queueHold } from "../src/server/queuehold.ts";
import { ARCHIVE, archives, entryName, journal, pending } from "../src/server/queuejournal.ts";
import { towerId } from "../src/server/record.ts";
import { createRuns, type Runs } from "../src/server/runs.ts";
import type { ServiceRef } from "../src/server/runtypes.ts";
import { addNote, KEEP_RUNS, listRuns, pruneRuns, type RunRecord, writeRun } from "../src/server/towerrunstore.ts";
import { openSeen } from "../src/server/towerseen.ts";
import { appendEvent, bindDir, ensureDir, headDir, parkEvent, type QueuedEvent, readQueue, towerDir, unbindDir, updateEvent, writeDurable, writeService } from "../src/server/towerstore.ts";
import { ServerWorld } from "./server-world.ts";

const at = "2026-12-01T03:05:00.000Z", now = Date.parse(at) + 10_000;
function rig(t: TestContext, ws = "wA", head = false) {
	const world = new ServerWorld(), { slot } = world;
	if (head) bindDir(slot, ws, headDir(slot));
	const service = (workspace: string): ServiceRef => {
		const record = { workspace, id: towerId(slot, workspace), created: at, label: workspace, name: "tower", pane: `${workspace}:p1`, tab: `${workspace}:t1`, seq: 0, ...(head && workspace === ws ? { kind: "head" as const } : {}) };
		writeService(slot, record);
		return { workspace, record: () => record, live: () => true, proven: async () => true, cwd: async () => world.root, towerKey: async () => undefined,
			yieldPane: async () => {}, freed: () => {}, brief: async ({ events }) => ({ text: events.map(e => e.text).join(), digestKeys: [] }), clearDigest: async () => {}, allyBrief: async () => ({ text: "" }), allyLine: item => item.text };
	};
	const a = service(ws), b = service("wB"), base = towerDir(slot, ws);
	const births = new Map<number, string>();
	const create = () => createRuns({ slot, now: () => now, enabled: () => true, max: () => 2, model: () => undefined, log: world.ctx().log, loadPerCore: () => 0,
		timers: { wake: 60_000, watch: 60_000 }, alive: pid => world.live.has(pid), startOf: pid => `T-${pid}`, birthOf: pid => births.get(pid), sleep: async () => {}, run: async () => assert.fail("no Herdr") });
	let runs: Runs = create();
	t.after(async () => { await runs.stop(); if (head) unbindDir(slot, ws); await world.close(); });
	const attach = () => { runs.attach(a); runs.attach(b); return runs; };
	const restart = async () => { await runs.stop(); runs = create(); return attach(); };
	const send = (text: string, ref = a) => appendEvent(slot, ref.record(), { kind: "intercom", from: { id: "sender" }, messageId: text, text, at: new Date(now).toISOString() });
	const crash = (extra: Partial<RunRecord> = {}) => {
		const record: RunRecord = { workspace: ws, id: "lost", kind: "local", claimed: true, agent: "tower", pane: a.record().pane, pid: 901, started: "T-901", startedAt: at, endedAt: new Date(now - 1).toISOString(), outcome: "crashed", events: [], acted: [], ...extra };
		writeRun(slot, record);
		return record;
	};
	const file = (row: QueuedEvent) => join(base, "queue", entryName(row));
	const preview = () => queueHold(slot, ws, { kind: "preview" }, now);
	const archived = (row: QueuedEvent) => readFileSync(join(base, ARCHIVE, archives(base)[0]!, entryName(row)));
	return { births, world, slot, ws, a, b, base, send, crash, file, attach, restart, archived, preview };
}

test("upgrade before the first poke: keep a claimed crash and the exact unresolved queue, not another tower or later arrivals", async t => {
	const r = rig(t), { slot, ws } = r;
	const old = r.send("old"), taken = r.send("taken"), done = r.send("done"), noted = r.send("noted"), park = r.send("park");
	parkEvent(slot, ws, park);
	const dead = r.crash({ events: [taken.id, done.id, noted.id], acted: [done.id] });
	for (const e of [taken, done, noted]) updateEvent(slot, ws, { ...e, taken: { run: dead.id, at } });
	addNote(slot, ws, { run: dead.id, at, kind: "local", note: "handled", covers: [noted.id] });
	const after = r.send("after crash"), other = r.send("other", r.b);
	writeFileSync(r.file(old), `  ${JSON.stringify(old)}\r\n`);
	const original = [old, taken, after].map(e => readFileSync(r.file(e)));
	const record = join(r.base, "runs", "lost.json"), claim = readFileSync(record);
	const runs = r.attach();
	assert.deepEqual(runs.queue(ws), [], "no old event, even one newer than the crash");
	assert.equal(runs.startsWithin(ws, 60_000), false);
	assert.deepEqual(runs.queue("wB"), [other]);
	assert.equal(runs.startsWithin("wB", 60_000), true);
	assert.deepEqual(readQueue(slot, ws, true), [{ ...park, parked: true }]);
	assert.deepEqual([old, taken, after].map(r.archived), original);
	assert.deepEqual(readFileSync(record), claim);
	const evidence = journal(join(r.base, ARCHIVE, archives(r.base)[0]!, "quarantine.json"))!.fault;
	assert.deepEqual([evidence?.id, evidence?.pid, evidence?.started, evidence?.claimed, evidence?.events], [dead.id, dead.pid, dead.started, true, dead.events]);
	assert.equal(openSeen(slot, ws, () => now + 7 * 86_400_000).check("sender", "old~r1", old.text), "seen");
	const fresh = runs.boss(ws, "new"), next = await r.restart();
	assert.deepEqual(next.queue(ws), [fresh]);
	assert.equal(next.startsWithin(ws, 60_000), true);
	assert.equal(archives(r.base).length, 1);
	const listing = JSON.parse(JSON.stringify(r.preview()));
	assert.deepEqual(listing.unresolved[0].rows.map((e: { id: string }) => e.id), [old.id, taken.id, after.id]);
	assert.doesNotMatch(JSON.stringify(listing), /sender|after crash|T-901/);
	await next.stop();
	queueHold(slot, ws, { kind: "restore", snapshot: archives(r.base)[0]! }, now);
	assert.deepEqual(readQueue(slot, ws), [fresh]);
	assert.deepEqual(readQueue(slot, ws, true).map(e => e.id), [old.id, taken.id, park.id, after.id]);
	assert.deepEqual([old, taken, after].map(r.archived), original);
});

test("a second workspace continues polling through recovery; an ally does not own the local queue", async t => {
	const r = rig(t), lost = r.send("lost"), healthy = r.send("work", r.b);
	r.crash();
	r.crash({ id: "ally", kind: "ally", device: "d", pid: 902, started: "T-902", terminal: "t", outcome: undefined, endedAt: undefined });
	r.crash({ id: "active", workspace: "wB", pid: 903, started: "T-903", pane: r.b.record().pane, outcome: undefined, endedAt: undefined });
	r.world.live.add(902); r.world.live.add(903);
	const runs = r.attach();
	assert.deepEqual(runs.queue(r.ws), []);
	assert.ok(r.archived(lost));
	assert.equal(runs.running(), 2);
	const reply = await runs.claim({ runId: "active", pane: r.b.record().pane, pid: 903, started: "T-903" });
	assert.ok("token" in reply);
	const got = await runs.poll({ token: reply.token, idle: true });
	assert.ok("event" in got && got.event?.id === healthy.id);
	assert.equal(runs.taken({ token: reply.token, id: healthy.id }).ok, true);
});

test("a lost reconnect with a backlog waits for exit, then holds the old queue before any successor wakes", async t => {
	const r = rig(t), owner = r.crash({ outcome: undefined, endedAt: undefined, lease: { at: now - 65_000 } });
	const pending = r.send("before exit");
	r.world.live.add(owner.pid!);
	const runs = r.attach();
	await runs.tick();
	assert.equal(runs.running(), 1);
	assert.deepEqual(archives(r.base), []);
	r.world.live.delete(owner.pid!);
	await runs.tick();
	await runs.tick();
	assert.equal(runs.running(), 0);
	assert.deepEqual(runs.queue(r.ws), []);
	assert.ok(r.archived(pending));
	const fresh = runs.boss(r.ws, "new");
	assert.deepEqual((await r.restart()).queue(r.ws), [fresh]);
});

for (const own of ["settled before exit", "settled after exit", "nothing taken", "returned", "parked"]) test(`F004: no backlog, ${own}: a restart before the next run keeps new work`, async t => {
	const r = rig(t), { ws, slot } = r;
	const rec = r.crash({ outcome: undefined, endedAt: undefined });
	r.world.live.add(901);
	const runs = r.attach(), reply = await runs.claim({ runId: rec.id, pid: 901, pane: rec.pane, started: rec.started });
	assert.ok("token" in reply);
	const old = own === "nothing taken" ? undefined : r.send("original");
	if (old) {
		if (own === "parked") updateEvent(slot, ws, { ...old, crashes: 1 });
		await runs.poll({ token: reply.token, idle: true });
		assert.equal(runs.taken({ token: reply.token, id: old.id }).ok, true);
		if (own === "settled before exit") runs.acted(rec.id, [old.id]);
	}
	const call = own === "settled after exit" ? runs.callStarted(rec.id) : undefined;
	r.world.live.delete(901);
	await runs.tick(); await runs.tick();
	assert.equal(runs.status(ws)?.lastRun?.outcome, "crashed");
	if (call) { runs.acted(rec.id, [old!.id]); runs.callEnded(call); }
	const retry = own === "returned" ? [{ ...old, crashes: 1, flag: "crash" }] : [];
	const parked = own === "parked" ? [{ ...old, crashes: 2, flag: "crash", parked: true }] : [];
	assert.deepEqual(readQueue(slot, ws), retry);
	assert.deepEqual(readQueue(slot, ws, true), parked);
	const fresh = runs.boss(ws, "new"), more = r.send("also new"), expected = [fresh, ...retry, more];
	assert.deepEqual(runs.queue(ws), expected);
	for (let i = 0; i < 2; i++) {
		const next = await r.restart();
		assert.deepEqual(next.queue(ws), expected);
		assert.equal(next.startsWithin(ws, 60_000), true);
		assert.deepEqual(readQueue(slot, ws, true), parked);
		assert.deepEqual(archives(r.base), []);
	}
});

test("a failed probe with no backlog must still hold arrivals until the loop release", async t => {
	const r = rig(t), { ws, slot } = r;
	saveRecovery(slot, ws, { delay: 300_000 });
	r.crash({ outcome: undefined, endedAt: undefined });
	const runs = r.attach();
	await runs.tick(); await runs.tick();
	assert.equal(runs.status(ws)?.state, "held");
	const old = r.send("while held"), next = await r.restart();
	assert.equal(next.status(ws)?.state, "held");
	const fresh = next.boss(ws, "release");
	assert.deepEqual(next.queue(ws), [fresh]);
	assert.ok(r.archived(old));
});

test("an empty recovery still has a boundary; a fresh event survives the next attach", async t => {
	const r = rig(t); r.crash(); r.attach();
	const fresh = r.send("fresh");
	assert.deepEqual((await r.restart()).queue(r.ws), [fresh]);
});

for (const cut of [0, 1, 2]) test(`restart after ${cut} moves resumes only the interrupted crash snapshot`, async t => {
	const r = rig(t); r.crash();
	const rows = [r.send("first"), r.send("second")], originals = rows.map(e => readFileSync(r.file(e)));
	const rename = fs.renameSync;
	let moves = 0;
	fs.renameSync = (src, dst) => {
		if (String(dst).includes(`/${ARCHIVE}/`) && moves++ === cut) throw new Error("interrupted");
		rename(src, dst);
	};
	syncBuiltinESMExports();
	try { r.attach(); } finally { fs.renameSync = rename; syncBuiltinESMExports(); }
	assert.deepEqual(pending(r.base)?.rows.map(e => e.id), rows.map(e => e.id));
	assert.deepEqual(readQueue(r.slot, r.ws), []);
	assert.equal(openSeen(r.slot, r.ws, () => now).check("sender", "second~r2", "second"), "seen");
	const fresh = r.send("fresh");
	const next = await r.restart();
	assert.deepEqual(next.queue(r.ws), [fresh]);
	assert.equal(pending(r.base), undefined);
	assert.deepEqual(rows.map(r.archived), originals);
	assert.equal(archives(r.base).length, 1);
});

for (const by of ["boss", "retry", "auto"]) test(`a loop release by ${by} fences even arrivals during the hold, not the new wake`, async t => {
	const r = rig(t); r.crash(); r.send("incident");
	saveRecovery(r.slot, r.ws, nextHold(now - 300_000));
	const runs = r.attach();
	r.send("while held");
	if (by === "auto") await runs.tick();
	if (by === "retry") runs.retry(r.ws);
	const fresh = runs.boss(r.ws, "new");
	assert.deepEqual(runs.queue(r.ws), [fresh]);
	assert.deepEqual((await r.restart()).queue(r.ws), [fresh]);
	assert.equal(archives(r.base).length, 1);
});

for (const kind of ["head", "ally", "success", "reconnect"]) test(`${kind} does not start a workspace crash hold`, async t => {
	const r = rig(t, "wA", kind === "head"), old = r.send("pending");
	r.crash(kind === "ally" ? { kind: "ally", device: "device" } : {});
	if (kind === "success") r.crash({ id: "later", startedAt: new Date(now).toISOString(), outcome: "done" });
	if (kind === "reconnect") {
		r.crash({ id: "live", startedAt: new Date(now).toISOString(), outcome: undefined, endedAt: undefined });
		r.world.live.add(901);
	}
	const runs = r.attach();
	if (kind === "reconnect") assert.ok("token" in await runs.claim({ runId: "live", pid: 901, pane: r.a.record().pane, started: "T-901" }));
	assert.deepEqual(runs.queue(r.ws), [old]);
	assert.deepEqual(archives(r.base), []);
});

test("a crashed legacy process still alive at attach must exit before recovery, without a second restart", async t => {
	const r = rig(t); r.crash();
	r.world.live.add(901);
	const old = r.send("old"), runs = r.attach();
	await runs.tick();
	assert.deepEqual(readQueue(r.slot, r.ws), [old]);
	assert.equal(runs.status(r.ws)?.state, "held");
	r.world.live.delete(901);
	await runs.tick();
	assert.equal(runs.status(r.ws)?.state, "standing");
	assert.ok(r.archived(old));
	const fresh = runs.boss(r.ws, "ready");
	assert.deepEqual(runs.queue(r.ws), [fresh]);
});

test("a loop retry cannot take an in-flight call's events, and a late settlement still wins", async t => {
	const r = rig(t), { slot, ws } = r, held = r.send("held"), more = r.send("untaken");
	saveRecovery(slot, ws, { delay: 300_000 });
	const record = r.crash({ endedAt: undefined, outcome: undefined });
	r.world.live.add(901);
	const runs = r.attach(), reply = await runs.claim({ runId: record.id, pid: 901, pane: record.pane, started: record.started });
	assert.ok("token" in reply);
	await runs.poll({ token: reply.token, idle: true });
	assert.equal(runs.taken({ token: reply.token, id: held.id }).ok, true);
	const bytes = readFileSync(r.file(held)), call = runs.callStarted(record.id);
	r.world.live.delete(901);
	await runs.tick(); await runs.tick();
	assert.equal(runs.status(ws)?.state, "held");
	assert.throws(() => runs.retry(ws));
	assert.deepEqual(readFileSync(r.file(held)), bytes);
	runs.acted(record.id, [held.id]); runs.callEnded(call);
	runs.retry(ws);
	assert.deepEqual(readQueue(slot, ws), []);
	assert.ok(r.archived(more));
	assert.throws(() => r.archived(held));
});

test("an interrupted offline restore of an automatic batch stays parked and does not block new traffic", async t => {
	const r = rig(t), old = r.send("old"); r.crash();
	await r.attach().stop();
	const snapshot = archives(r.base)[0]!, rename = fs.renameSync;
	fs.renameSync = (src, dst) => {
		if (String(dst).endsWith("restore.json")) throw new Error("interrupted");
		rename(src, dst);
	};
	syncBuiltinESMExports();
	try { assert.throws(() => queueHold(r.slot, r.ws, { kind: "restore", snapshot }, now), /interrupted/); }
	finally { fs.renameSync = rename; syncBuiltinESMExports(); }
	const fresh = r.send("new"), next = await r.restart();
	assert.deepEqual(next.queue(r.ws), [fresh]);
	assert.equal(pending(r.base)?.operation, "restore");
	await next.stop();
	queueHold(r.slot, r.ws, { kind: "restore", snapshot }, now);
	assert.deepEqual(readQueue(r.slot, r.ws, true).map(e => e.id), [old.id]);
});

test("an exact loop boundary survives same-clock runs even if the previous run sorts last", async t => {
	const r = rig(t); r.crash({ id: "z" }); r.crash({ id: "a" });
	saveRecovery(r.slot, r.ws, { ...nextHold(now), run: "a" });
	r.send("old");
	const runs = r.attach();
	runs.retry(r.ws);
	const fresh = runs.boss(r.ws, "new");
	assert.deepEqual((await r.restart()).queue(r.ws), [fresh]);
});

for (const format of ["legacy", "current"]) for (const earlier of [false, true]) test(`F001 (${format}): a repeated notice is a distinct file despite ${earlier ? "an earlier settlement" : "an outstanding claim"}`, async t => {
	const r = rig(t), { slot, ws } = r;
	const notice = () => {
		const service = r.a.record(), event = { kind: "notice" as const, messageId: "send:timeout", text: "late failure", at };
		if (format === "current") return appendEvent(slot, service, event);
		// Before the upgrade both files carried the first 16 hex digits of SHA-256("\nsend:timeout\nlate failure").
		const row = { id: "cebdf503c499bf90", seq: service.seq++, ...event };
		ensureDir(join(r.base, "queue"));
		writeDurable(r.file(row), row);
		writeService(slot, service);
		return row;
	};
	const first = notice();
	if (earlier) {
		r.crash({ id: "prior", outcome: "done", events: [first.id], acted: [first.id] });
		addNote(slot, ws, { kind: "local", run: "prior", at, covers: [first.id], note: "settled" });
		rmSync(r.file(first));
	}
	const run = r.crash({ startedAt: new Date(now - 1_000).toISOString(), events: earlier ? [] : [first.id] });
	if (!earlier) updateEvent(slot, ws, { ...first, taken: { run: run.id, at } });
	const second = notice();
	if (format === "legacy") assert.equal(second.id, first.id);
	else assert.notEqual(second.id, first.id);
	assert.notEqual(second.seq, first.seq);
	const rows = earlier ? [second] : [first, second], bytes = rows.map(e => readFileSync(r.file(e)));
	const runs = r.attach();
	assert.equal(runs.status(ws)?.state, "standing");
	assert.deepEqual(rows.map(r.archived), bytes);
	const fresh = runs.boss(ws, "ready");
	const next = await r.restart();
	assert.deepEqual(next.queue(ws), [fresh]);
	await next.stop();
	const snapshot = archives(r.base)[0]!;
	queueHold(slot, ws, { kind: "restore", snapshot }, now);
	assert.deepEqual(readQueue(slot, ws, true).map(e => e.seq), rows.map(e => e.seq));
	assert.deepEqual(rows.map(r.archived), bytes);
});

test("F002: a bad local queue owner cannot abandon a live ally at attach", t => {
	const r = rig(t), e = r.send("uncertain");
	updateEvent(r.slot, r.ws, { ...e, taken: { run: "unknown", at } });
	r.crash({ id: "ally", kind: "ally", device: "d", pid: 902, started: "T-902", terminal: "t", outcome: undefined, endedAt: undefined });
	r.world.live.add(902);
	const runs = r.attach();
	assert.equal(runs.status(r.ws)?.state, "held");
	assert.equal(runs.running(), 1);
	assert.equal(runs.status(r.ws)?.allyRuns[0]?.id, "ally");
	assert.throws(() => runs.boss(r.ws, "still held"));
});

test("F003: a busy ally cannot prune the run that proves a pending loop release", async t => {
	const r = rig(t), { slot, ws } = r, run = r.crash(), old = r.send("waiting");
	saveRecovery(slot, ws, { ...nextHold(now), run: run.id });
	const runs = r.attach();
	for (let i = 0; i < KEEP_RUNS; i++) r.crash({ id: `ally${i}`, startedAt: new Date(now + i).toISOString(), kind: "ally", device: "d", outcome: "done" });
	pruneRuns(slot, ws);
	assert.equal(listRuns(slot, ws).length, KEEP_RUNS);
	assert.ok(listRuns(slot, ws).some(rec => rec.id === run.id));
	runs.retry(ws);
	assert.ok(r.archived(old));
	const fresh = runs.boss(ws, "ready");
	assert.deepEqual((await r.restart()).queue(ws), [fresh]);
});

test("an exit wait keeps the crash record through ally history rotation and another restart", async t => {
	const r = rig(t), { ws, slot } = r, old = r.send("pending"), rec = r.crash();
	const path = join(r.base, "runs", "lost.json"), original = readFileSync(path), bytes = readFileSync(r.file(old));
	r.world.live.add(901);
	const runs = r.attach();
	assert.equal(runs.status(ws)?.state, "held");
	for (let i = 0; i < KEEP_RUNS + 5; i++) {
		r.crash({ id: `ally${i}`, startedAt: new Date(now + i).toISOString(), kind: "ally", device: "d", outcome: "done" });
		pruneRuns(slot, ws);
	}
	await runs.tick();
	assert.equal(runs.status(ws)?.state, "held");
	assert.equal(listRuns(slot, ws).length, KEEP_RUNS);
	assert.deepEqual(readFileSync(path), original);
	const next = await r.restart();
	assert.equal(next.status(ws)?.state, "held");
	assert.equal(next.startsWithin(ws, 60_000), false);
	r.world.live.delete(901);
	await next.tick();
	assert.equal(next.status(ws)?.state, "standing");
	assert.deepEqual(next.queue(ws), []);
	assert.deepEqual(r.archived(old), bytes);
	const evidence = journal(join(r.base, ARCHIVE, archives(r.base)[0]!, "quarantine.json"))!.fault;
	assert.equal(evidence?.id, rec.id);
	const fresh = next.boss(ws, "new");
	assert.deepEqual((await r.restart()).queue(ws), [fresh]);
});

for (const loss of ["missing", "replaced"]) test(`an exit wait cannot fall back to a different run if the crash proof is ${loss}`, async t => {
	const r = rig(t), old = r.send("pending"), bytes = readFileSync(r.file(old));
	r.crash({ id: "earlier", outcome: "done", startedAt: new Date(now - 30_000).toISOString() });
	r.crash();
	r.world.live.add(901);
	const runs = r.attach();
	assert.equal(runs.status(r.ws)?.state, "held");
	if (loss === "missing") rmSync(join(r.base, "runs", "lost.json"));
	else r.crash({ pid: 902, started: "T-902" });
	r.world.live.delete(901);
	const check = async (current: Runs) => {
		await current.tick();
		assert.equal(current.status(r.ws)?.state, "held");
		assert.equal(current.startsWithin(r.ws, 60_000), false);
		assert.throws(() => current.retry(r.ws));
		assert.throws(() => current.boss(r.ws, "must not release"));
		assert.deepEqual(readFileSync(r.file(old)), bytes);
		assert.deepEqual(archives(r.base), []);
	};
	await check(runs);
	await check(await r.restart());
});

test("a sender retry stays suppressed in an already-open ledger after the loop and normal receipt expiry", async t => {
	const r = rig(t); r.crash();
	saveRecovery(r.slot, r.ws, nextHold(now));
	let clock = now;
	const seen = openSeen(r.slot, r.ws, () => clock);
	r.a.quarantined = () => seen.reloadHolds();
	const runs = r.attach(), held = r.send("delivered");
	seen.add("sender", "delivered", held.text);
	runs.retry(r.ws);
	clock += 7 * 86_400_000;
	seen.add("sender", "new", "new");
	assert.equal(seen.size(), 1);
	assert.equal(seen.check("sender", "delivered~r1", held.text), "seen");
});

test("an older run's settled claim is neither replayed nor a reason to block the next recovery", async t => {
	const r = rig(t), settled = r.send("settled"), unresolved = r.send("review");
	r.crash({ id: "earlier", outcome: "done", events: [settled.id], acted: [settled.id] });
	updateEvent(r.slot, r.ws, { ...settled, taken: { run: "earlier", at } });
	r.crash({ startedAt: new Date(now - 1_000).toISOString() });
	const runs = r.attach();
	assert.equal(runs.status(r.ws)?.state, "standing");
	assert.ok(r.archived(unresolved));
	assert.deepEqual(readQueue(r.slot, r.ws), []);
});

for (const reason of ["live pid", "bad run", "lost record", "missing owner", "owner pruned", "wrong kind", "invalid outcome", "same-clock success", "bad row"]) test(`ambiguous ${reason} keeps only the affected tower shut, even on retry`, async t => {
	const r = rig(t), e = r.send("pending"), other = r.send("other", r.b); r.crash();
	if (reason === "live pid") r.world.live.add(901);
	if (reason === "bad run") writeFileSync(join(r.base, "runs", "bad.json"), "{");
	if (reason === "lost record") writeFileSync(join(r.base, "runs", "lost.json"), "{");
	if (reason === "bad row") writeFileSync(join(r.base, "queue", "bad.json"), "{");
	if (reason === "missing owner" || reason === "owner pruned") updateEvent(r.slot, r.ws, { ...e, taken: { run: "unknown", at } });
	if (reason === "owner pruned") rmSync(join(r.base, "runs", "lost.json"));
	if (reason === "wrong kind") writeFileSync(join(r.base, "runs", "lost.json"), JSON.stringify({ ...r.crash(), kind: "unknown" }));
	if (reason === "invalid outcome") writeFileSync(join(r.base, "runs", "lost.json"), JSON.stringify({ ...r.crash(), outcome: "broken" }));
	if (reason === "same-clock success") r.crash({ id: "z", outcome: "done" });
	const before = readFileSync(r.file(e)), runs = r.attach();
	assert.equal(runs.status(r.ws)?.state, "held");
	assert.throws(() => runs.retry(r.ws));
	assert.throws(() => runs.boss(r.ws, "must not unlock"));
	assert.equal(runs.startsWithin(r.ws, 60_000), false);
	assert.deepEqual(readFileSync(r.file(e)), before);
	assert.deepEqual(runs.queue("wB"), [other]);
	assert.equal(runs.startsWithin("wB", 60_000), true);
});

for (const [what, record, now, state] of [["stepped", "before the step", "b:1", "held"], ["the same", "T-901", "b:9", "standing"]] as const) test(`an ended run's pid with ${what} start time text and birth ${now}: the queue is ${state}`, t => {
	const r = rig(t);
	r.crash({ birth: "b:1", started: record });
	r.world.live.add(901);
	r.births.set(901, now);
	assert.equal(r.attach().status(r.ws)?.state, state);
});
