import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { capDir, writeDevice } from "../src/capacity.ts";
import { HEARTBEAT_MS, STALE_MS, WAKE_MS } from "../src/heavyslots.ts";
import { takeLock } from "../src/server/trainlock.ts";
import { checkout, child, head, own, parent, rig } from "./heavyinflight-rig.ts";

const key = createHash("sha256").update(`${checkout}\0${head}\0npm test`).digest("hex").slice(0, 32);
function world(t: TestContext) {
	const base = mkdtempSync(join(process.env.SB_TEST_ROOT!, "flight-")), dir = join(base, "locks", "heavy", "inflight");
	const clock = { wall: Date.UTC(2026, 11, 17) }, guards: ReturnType<typeof rig>[] = [];
	const guard = (who?: Parameters<typeof rig>[1]) => {
		const g = rig(base, who, () => clock.wall);
		guards.push(g);
		return g;
	};
	t.after(async () => { for (const g of guards) await g.shutdown(); rmSync(base, { recursive: true, force: true }); });
	const files = () => existsSync(dir) ? readdirSync(dir).sort() : [];
	return { base, guard, clock, files, file: join(dir, key + ".json"), wake: join(dir, "..", "wake") };
}

test("same batch: one execution, an immediate refusal (no result), then a real retry after a failure", async t => {
	const w = world(t), g = w.guard();
	const batch = await Promise.all([g.call("a"), g.call("b")]);
	assert.equal(batch.filter(x => !x.result?.block).length, 1, "only one call reaches the executor");
	const blocked = batch[1];
	assert.deepEqual(Object.keys(blocked.result!).sort(), ["block", "reason"]);
	assert.match(blocked.result!.reason, /^sb: not run: .*same session, session web.*aaaaaaa.*\/work\/web.*call a.*t_abcdefghij.*run it again/);
	assert.equal(blocked.command, "npm test", "no wrapper and no synthetic result");
	assert.deepEqual(w.files(), [key + ".json"]);
	assert.equal(g.logs.some(r => r.event === "heavy-joined" && r.key === key), true);
	await g.fire("tool_execution_end", { toolCallId: "b", isError: true });
	assert.equal((await g.call("c")).result?.block, true, "ending the refused call cannot end the owner");
	assert.equal(await g.end("a", true), undefined);
	assert.deepEqual(w.files(), []);
	assert.match((await g.call("retry")).command, /^export SB_HEAVY_HELD=/);
	await g.end("retry");
	assert.equal((await g.call("after-success")).result, undefined, "no cache even after success");
});

test("two processes racing the same key publish exactly one complete owner", async t => {
	const w = world(t);
	const peers = ["first", "second"].map(id => {
		const proc = fork(new URL("./heavyinflight-rig.ts", import.meta.url), [w.base, id], { execArgv: [] });
		const exit = new Promise<number | null>(resolve => proc.once("exit", resolve));
		const next = () => Promise.race([new Promise(resolve => proc.once("message", resolve)), exit.then(code => { throw new Error(`early exit ${code}`); })]);
		return { proc, exit, next, ready: next() };
	});
	try {
		assert.deepEqual(await Promise.all(peers.map(p => p.ready)), ["ready", "ready"]);
		const answers = peers.map(p => p.next());
		for (const p of peers) p.proc.send("go");
		assert.deepEqual((await Promise.all(answers)).map(a => (a as { blocked: boolean }).blocked).sort(), [false, true]);
		assert.deepEqual(w.files(), [key + ".json"]);
		assert.ok(peers.some(p => p.proc.pid === JSON.parse(readFileSync(w.file, "utf8")).pid));
	} finally {
		for (const p of peers) if (p.proc.connected) p.proc.disconnect();
		assert.deepEqual(await Promise.all(peers.map(p => p.exit)), [0, 0]);
	}
	assert.deepEqual(w.files(), []);
});

test("only the launching parent can join its direct child on that uid; other consumers never displace the owner", async t => {
	const w = world(t), owner = w.guard(child);
	await owner.call("owner");
	for (const [i, who] of [
		{ ...child, session: "sibling", sessionFile: "/sibling" },
		{ ...parent, serves: [own] },
		{ ...parent, serves: [{ ...parent.serves[0], uid: "t_zzzzzzzzzz" }] },
		{ ...parent, session: "other", sessionFile: "/other" },
		{ ...parent, serves: [{ ...own, children: ["/other"] }] },
	].entries()) {
		const g = w.guard(who);
		assert.equal((await g.call(String(i))).result, undefined);
		await g.end(String(i));
	}
	const p = w.guard(parent);
	assert.match((await p.call("join")).result!.reason, /child launched on todo t_abcdefghij, session child/);
	await owner.end("owner");
	assert.equal((await p.call("p")).result, undefined);
	assert.equal((await owner.call("child")).result, undefined, "child never joins parent");
});

test("a join needs coverage and authority for every item, in either order", async t => {
	const w = world(t), a = parent.serves[0], b = { ...a, uid: "t_zzzzzzzzzz" };
	const owner = w.guard(child), p = w.guard(parent);
	await owner.call("only-a");
	for (const serves of [[a, b], [b, a]]) {
		assert.equal((await p.call("both", { serves })).result, undefined, "parent still needs B");
		await p.end("both");
	}
	assert.equal((await p.call("just-a")).result?.block, true);
	await owner.end("only-a");
	await owner.call("both", { serves: [child.serves[0], { ...child.serves[0], uid: b.uid }] });
	assert.equal((await p.call("no-receipt-b", { serves: [a, { ...b, children: [] }] })).result, undefined);
	await p.end("no-receipt-b");
	const covered = await p.call("covered", { serves: [b, a] });
	assert.equal(covered.result?.block, true);
	assert.match(covered.result!.reason, /child launched on todos t_zzzzzzzzzz, t_abcdefghij, session child/);
	assert.match(covered.result!.reason, /counts for todos t_zzzzzzzzzz, t_abcdefghij once it passes/);
	await owner.end("both");
	await p.call("same-session-a");
	assert.equal((await p.call("same-session-ab", { serves: [a, b] })).result, undefined);
});

test("checkout, HEAD, core and uid all matter; boss turns and towers neither join nor reserve", async t => {
	const w = world(t), g = w.guard();
	for (const bypass of ["boss", "tower", "train"] as const) {
		g.mode[bypass] = true;
		await g.call(bypass);
		assert.deepEqual(w.files(), []);
		await g.end(bypass);
		g.mode[bypass] = false;
	}
	await g.call("owner");
	for (const [i, over] of [{ checkout: "/other" }, { head: "b".repeat(40) }, { core: "npm test -- a" }, { serves: [{ ...own, uid: "t_zzzzzzzzzz" }] }].entries()) {
		assert.equal((await g.call(String(i), over, "bash", over.core)).result, undefined);
		await g.end(String(i));
	}
	for (const bypass of ["boss", "tower", "train"] as const) {
		g.mode[bypass] = true;
		assert.equal((await g.call(`again-${bypass}`)).result, undefined);
		g.mode[bypass] = false;
	}
	assert.equal((await g.call("pinned", { core: "npm test" }, "bash", `test "$(git rev-parse HEAD)" = ${head} && npm test`)).result?.block, true);
});

test("a queued check owns its reservation before taking a slot; Escape and an interrupted preflight release it", async t => {
	const w = world(t), g = w.guard(), stop = new AbortController();
	g.mode.slots = 1;
	const busy = g.table.ticket({ session: "s", name: "x", label: "x", class: "test", tier: "normal", head: "npm test" }).try().held!;
	try {
		const pending = g.call("a", {}, "bash", "npm test", stop.signal);
		assert.equal(g.table.waiters().length, 1);
		assert.equal((await g.call("b", {}, "MonitorCreate")).result?.block, true);
		stop.abort();
		await pending;
		assert.deepEqual(w.files(), []);
	} finally { stop.abort(); busy.release(); }
	for (const event of ["tool_execution_end", "agent_end", "session_shutdown"]) {
		const h = w.guard();
		assert.equal((await h.call(event)).result, undefined);
		await h.fire(event, { toolCallId: event, isError: true });
		assert.deepEqual(w.files(), []);
	}
});

for (const mode of ["off", "unreadable"]) test(`a bash check running without a slot stays reserved until its end: ${mode}`, async t => {
	const w = world(t), g = w.guard(), other = w.guard(), take = g.table.take;
	t.mock.method(g.table, "take", async (...args: Parameters<typeof take>) => {
		if (mode === "unreadable") throw new Error("slot table unavailable");
		g.mode.slots = 0; // between the config read and the table's next look
		return take(...args);
	});
	assert.deepEqual(await g.call("without-slot"), { result: undefined, command: "npm test" });
	assert.equal((await other.call("duplicate")).result?.block, true);
	await g.end("without-slot", true);
	assert.equal((await other.call("retry")).result, undefined);
});

test("a monitor stays reserved across turns until its own finish, including cancellation; failed or untied starts cannot strand it", async t => {
	const w = world(t), g = w.guard();
	for (const status of ["completed", "error", "stopped", "cancelled"]) {
		const id = `owner-${status}`, { command } = await g.call(id, {}, "MonitorCreate");
		assert.match(command, / heavy run /);
		assert.equal((await g.call(`also-${status}`, {}, "MonitorCreate")).result?.block, true);
		await g.fire("tool_execution_end", { toolCallId: `also-${status}`, isError: true });
		g.emit("monitor:started", { monitorId: status, command });
		await g.end(id, false, "MonitorCreate");
		await g.fire("tool_execution_end", { toolCallId: id, isError: false });
		await g.fire("agent_end", {});
		g.emit("monitor:finished", { monitorId: "other", status });
		g.emit("monitor:finished", { monitorId: status, status: "stopped", reason: "displaced" });
		assert.equal((await g.call(`during-${status}`)).result?.block, true);
		g.emit("monitor:finished", { monitorId: status, status });
		assert.deepEqual(w.files(), []);
	}
	for (const error of [false, true]) {
		const id = String(error), { command } = await g.call(id, {}, "MonitorCreate");
		g.emit("monitor:started", { monitorId: id, command: error ? command : "other" });
		await g.end(id, error, "MonitorCreate");
		assert.deepEqual(w.files(), []);
	}
	const replay = await g.call("replay", {}, "MonitorCreate");
	g.emit("monitor:started", { monitorId: "completed", command: replay.command });
	await g.end("replay", false, "MonitorCreate");
	assert.deepEqual(w.files(), [], "a replayed start cannot hold a later call forever");
	const running = await g.call("shutdown", {}, "MonitorCreate");
	g.emit("monitor:started", { monitorId: "live", command: running.command });
	await g.shutdown();
	assert.deepEqual(w.files(), []);
});

test("dead, stale, malformed and forged entries give no credit; a late release cannot evict their replacement", async t => {
	const w = world(t), a = w.guard(), b = w.guard();
	await a.call("original");
	assert.ok(existsSync(w.file));
	const raw = readFileSync(w.file, "utf8"), body = JSON.parse(raw);
	const forge = (data: string, at = w.clock.wall) => { writeFileSync(w.file, data); utimesSync(w.file, at / 1000, at / 1000); };
	forge(JSON.stringify({ ...body, toolCallId: "forged", name: "a\n\u001b[31mb", result: "pass" }));
	const blocked = (await b.call("blocked")).result!;
	assert.equal(blocked.block, true);
	assert.doesNotMatch(blocked.reason, /[\n\u001b]|result: pass/);
	const dead = spawnSync(process.execPath, ["-e", ""]).pid;
	for (const [i, [data, age]] of ([
		[JSON.stringify({ ...body, pid: dead }), 0], [raw, STALE_MS + 100], [raw, -86400_000], ["{", 0],
		[JSON.stringify({ ...body, core: "npm test -- different" }), 0], [JSON.stringify({ ...body, serves: [] }), 0],
	] as const).entries()) {
		forge(data, w.clock.wall - age);
		assert.equal((await b.call(`new-${i}`)).result, undefined);
		assert.equal(JSON.parse(readFileSync(w.file, "utf8")).toolCallId, `new-${i}`);
		await b.end(`new-${i}`);
	}
	forge(raw);
	w.clock.wall += STALE_MS + 100;
	writeFileSync(w.wake, ""); utimesSync(w.wake, w.clock.wall / 1000, w.clock.wall / 1000);
	assert.equal((await b.call("waking")).result?.block, true);
	w.clock.wall += WAKE_MS + 1;
	assert.equal((await b.call("replacement")).result, undefined);
	await a.end("original");
	assert.equal((await b.call("probe")).result?.block, true);
});

test("before the first slot look or beat after sleep, a stale device row protects a live reservation once, never a dead one", async t => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const w = world(t), g = w.guard(), peer = w.guard();
	await g.call("asleep", {}, "MonitorCreate");
	writeDevice(capDir(join(w.base, "board")), { v: 1, at: w.clock.wall, points: 0, load1: 0, cores: 4, ready: 0, open: 0, unattended: false, mains: [] });
	w.clock.wall += 50 * 60_000;
	assert.equal(existsSync(w.wake), false);
	assert.equal((await peer.call("first", {}, "MonitorCreate")).result?.block, true);
	assert.equal(existsSync(w.wake), true, "the next slot look sees this wake too");
	w.clock.wall += WAKE_MS - 1;
	assert.equal((await peer.call("during", {}, "MonitorCreate")).result?.block, true);
	const raw = readFileSync(w.file, "utf8"), dead = spawnSync(process.execPath, ["-e", ""]).pid;
	writeFileSync(w.file, JSON.stringify({ ...JSON.parse(raw), pid: dead }));
	utimesSync(w.file, w.clock.wall / 1000, w.clock.wall / 1000);
	assert.equal((await peer.call("recover", {}, "MonitorCreate")).result, undefined, "dead even during wake");
	await peer.end("recover", true, "MonitorCreate");
	writeFileSync(w.file, raw);
	const old = (w.clock.wall - STALE_MS - 1) / 1000;
	utimesSync(w.file, old, old);
	w.clock.wall++;
	assert.equal((await peer.call("after", {}, "MonitorCreate")).result, undefined, "the same row cannot renew the grace period");
});

test("F001: takeover between a stale owner's read and removal never hides the new owner from a third contender", async t => {
	const w = world(t), stale = w.guard(), a = w.guard(), b = w.guard();
	await stale.call("S", {}, "MonitorCreate");
	w.clock.wall += STALE_MS + 100;
	const fs = createRequire(import.meta.url)("node:fs") as typeof import("node:fs");
	const read = fs.readFileSync, rename = fs.renameSync, unlink = fs.unlinkSync;
	let first: ReturnType<typeof a.call> | undefined, second: ReturnType<typeof b.call> | undefined, paused = false;
	// Pause S after its first read. A completes its takeover. If S now removes A's public name, B enters in that gap.
	const gap = (file: unknown) => { if (file === w.file && first && !second) second = b.call("B", {}, "MonitorCreate"); };
	t.mock.method(fs, "readFileSync", (file: number, enc: "utf8") => {
		const raw = read(file, enc);
		if (!paused && raw.includes('"toolCallId":"S"')) {
			paused = true;
			first = a.call("A", {}, "MonitorCreate");
		}
		return raw;
	});
	t.mock.method(fs, "renameSync", (src: string, dst: string) => { rename(src, dst); gap(src); });
	t.mock.method(fs, "unlinkSync", (path: string) => { unlink(path); gap(path); });
	syncBuiltinESMExports();
	try { await stale.end("S", true, "MonitorCreate"); }
	finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
	assert.ok(first, "the stale release must actually overlap takeover");
	second ??= b.call("B", {}, "MonitorCreate");
	const batch = await Promise.all([first, second]);
	assert.equal(batch.filter(x => !x.result?.block).length, 1, "the overlapping release must not admit both A and B");
	assert.equal(JSON.parse(readFileSync(w.file, "utf8")).toolCallId, batch[0].result?.block ? "B" : "A");
});

test("F001: contenders reaching a remover's critical section retry, and a crashed remover cannot strand a stale claim", async t => {
	const w = world(t), s = w.guard(), a = w.guard(), b = w.guard();
	await s.call("S", {}, "MonitorCreate");
	w.clock.wall += STALE_MS + 100;
	const fs = createRequire(import.meta.url)("node:fs") as typeof import("node:fs"), unlink = fs.unlinkSync;
	const batch: ReturnType<typeof a.call>[] = [];
	t.mock.method(fs, "unlinkSync", (path: string) => {
		if (path === w.file && !batch.length) batch.push(a.call("A", {}, "MonitorCreate"), b.call("B", {}, "MonitorCreate"));
		unlink(path);
	});
	syncBuiltinESMExports();
	try { await s.end("S", true, "MonitorCreate"); }
	finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
	assert.equal(batch.length, 2);
	assert.equal((await Promise.all(batch)).filter(x => !x.result?.block).length, 1);
	const lock = createHash("sha256").update(readFileSync(w.file)).digest("hex").slice(0, 32);
	const marker = join(w.file, "..", lock + ".db");
	const crashed = spawnSync(process.execPath, ["-e", `const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]); db.exec('BEGIN IMMEDIATE'); process.exit(7);`, marker]);
	assert.equal(crashed.status, 7);
	assert.ok(existsSync(marker));
	w.clock.wall += STALE_MS + 100;
	assert.equal((await s.call("after-crash", {}, "MonitorCreate")).result, undefined);
	assert.equal(JSON.parse(readFileSync(w.file, "utf8")).toolCallId, "after-crash");
	assert.deepEqual(w.files(), [key + ".json"]);
});

function holdRemoval(file: string) {
	const name = createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 32);
	const db = new DatabaseSync(join(file, "..", name + ".db"));
	db.exec("BEGIN IMMEDIATE");
	return { release: () => db.close() };
}

for (const status of ["live", "dead and locked"] as const) test(`F001: a ${status} unrelated owner leaves room for one independent execution per batch`, async t => {
	const w = world(t), old = w.guard(), g = w.guard(child);
	await old.call("old", {}, "MonitorCreate");
	if (status !== "live") {
		const dead = spawnSync(process.execPath, ["-e", ""]).pid;
		writeFileSync(w.file, JSON.stringify({ ...JSON.parse(readFileSync(w.file, "utf8")), pid: dead }));
		utimesSync(w.file, w.clock.wall / 1000, w.clock.wall / 1000);
	}
	const before = readFileSync(w.file, "utf8"), lock = status === "live" ? undefined : holdRemoval(w.file);
	try {
		const [owner, sibling] = await Promise.all(["A", "B"].map(id => g.call(id, {}, "MonitorCreate")));
		assert.equal(owner.result, undefined, "the unrelated reservation cannot deny an independent check");
		assert.equal(sibling.result?.block, true, "only one independent call reaches the executor");
		assert.match(sibling.result!.reason, /same session, session child.*call A\)/);
		assert.deepEqual(Object.keys(sibling.result!).sort(), ["block", "reason"]);
		assert.equal(readFileSync(w.file, "utf8"), before, "do not take over the unrelated generation");
		await g.fire("tool_execution_end", { toolCallId: "B", isError: true });
		g.emit("monitor:started", { monitorId: "m", command: owner.command });
		await g.end("A", false, "MonitorCreate");
		await g.fire("agent_end", {});
		assert.equal((await g.call("another-item", { serves: [{ ...own, uid: "t_zzzzzzzzzz" }] })).result, undefined);
		await g.end("another-item");
	} finally { lock?.release(); }
	await old.end("old", true, "MonitorCreate");
	assert.equal((await g.call("late")).result?.block, true, "removing the obstacle does not end A");
	g.emit("monitor:finished", { monitorId: "m", status: "cancelled" });
	assert.equal((await g.call("retry")).result, undefined);
});

test("a busy retirement refusal identifies every covered item", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const w = world(t), owner = w.guard(), joiner = w.guard(), serves = [own, { ...own, uid: "t_zzzzzzzzzz" }];
	await owner.call("owner", { serves }, "MonitorCreate");
	w.clock.wall += STALE_MS + 100;
	const lock = holdRemoval(w.file);
	try {
		const request = joiner.call("retry", { serves }, "MonitorCreate");
		for (let i = 0; i < 8; i++) { t.mock.timers.tick(1000); await Promise.resolve(); }
		assert.match((await request).result!.reason, /for todos t_abcdefghij, t_zzzzzzzzzz .*No result; retry/);
	} finally { lock.release(); }
});

test("F001: a stalled live remover is not permission for two unreserved executions; only eligible requests back off", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const w = world(t), s = w.guard(), a = w.guard(), b = w.guard();
	await s.call("S", {}, "MonitorCreate");
	const lock = holdRemoval(w.file);
	w.clock.wall += STALE_MS + 100;
	try {
		const peer = spawnSync(process.execPath, ["--input-type=module", "-e", `
			import { rig } from "./tests/heavyinflight-rig.ts";
			const g = rig(process.argv[1], undefined, () => Number(process.argv[2]));
			const { result } = await g.call("peer", {}, "MonitorCreate");
			await g.shutdown();
			console.log(result?.reason);
		`, w.base, String(w.clock.wall)], { encoding: "utf8" });
		assert.equal(peer.status, 0, peer.stderr);
		assert.match(peer.stdout, /^sb: not run: .*retry/i, "a separate process also sees the live OS lock");
		const contenders = [a.call("A", {}, "MonitorCreate"), b.call("B", {}, "MonitorCreate"), w.guard(child).call("other", {}, "MonitorCreate")];
		for (let i = 0; i < 8; i++) { t.mock.timers.tick(1000); await Promise.resolve(); }
		const [first, second, other] = await Promise.all(contenders);
		assert.equal(other.result, undefined, "no authority across unrelated sessions");
		for (const response of [first, second]) {
			assert.equal(response.result?.block, true, "a stalled remover cannot authorize unreserved execution");
			assert.match(response.result!.reason, /^sb: not run: .*retry/i);
			assert.equal(response.command, "npm test");
		}
	} finally { lock.release(); }
	const retry = await Promise.all([a.call("retry-a", {}, "MonitorCreate"), b.call("retry-b", {}, "MonitorCreate")]);
	assert.equal(retry.filter(x => !x.result?.block).length, 1);
});

test("F003: a removal marker with a recycled live pid cannot wedge a stale reservation", async t => {
	t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
	const w = world(t), s = w.guard(), a = w.guard(), b = w.guard();
	await s.call("S", {}, "MonitorCreate");
	const name = createHash("sha256").update(readFileSync(w.file)).digest("hex").slice(0, 32);
	const lock = takeLock(join(w.file, ".."), name, { train: "inflight", step: 0, pid: process.ppid, started: "former incarnation" }, { now: () => w.clock.wall });
	assert.ok(lock.ok);
	try {
		const busy = holdRemoval(w.file);
		try { await s.end("S", true, "MonitorCreate"); }
		finally { busy.release(); }
		assert.ok(existsSync(w.file), "a genuine competing remover delayed S's release");
		w.clock.wall += 30 * STALE_MS;
		const requests = [a.call("A", {}, "MonitorCreate"), b.call("B", {}, "MonitorCreate")];
		for (let i = 0; i < 8; i++) { t.mock.timers.tick(1000); await Promise.resolve(); }
		const results = await Promise.all(requests);
		assert.equal(results.filter(x => !x.result?.block).length, 1, "PID liveness cannot stand in for ownership of the removal lock");
		assert.deepEqual(Object.keys(results.find(x => x.result?.block)!.result!).sort(), ["block", "reason"]);
		assert.equal(JSON.parse(readFileSync(w.file, "utf8")).toolCallId, results[0].result?.block ? "B" : "A");
	} finally { lock.release(); }
});

test("F001: abort and shutdown during retirement never publish a delayed request", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const w = world(t), s = w.guard(), a = w.guard(), b = w.guard(), stop = new AbortController();
	await s.call("S", {}, "MonitorCreate");
	const lock = holdRemoval(w.file);
	w.clock.wall += STALE_MS + 100;
	const aborting = a.call("abort", {}, "MonitorCreate", "npm test", stop.signal), closing = b.call("shutdown", {}, "MonitorCreate");
	stop.abort();
	await b.shutdown();
	lock.release();
	t.mock.timers.tick(1000);
	for (const response of await Promise.all([aborting, closing])) assert.equal(response.result?.block, true);
	assert.equal(JSON.parse(readFileSync(w.file, "utf8")).toolCallId, "S");
});

test("a live heartbeat keeps the owner; after stale takeover only the new owner's lifetime matters (seed 117)", async t => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const w = world(t), g = w.guard();
	let seed = 117, owner = "first";
	await g.call(owner);
	for (let i = 0; i < 48; i++) {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		const stale = seed % 5 === 0;
		w.clock.wall += stale ? STALE_MS + 100 : HEARTBEAT_MS;
		if (!stale) t.mock.timers.tick(HEARTBEAT_MS);
		const next = `probe-${i}`, result = (await g.call(next)).result;
		assert.equal(!!result?.block, !stale, `seed 117 step ${i}`);
		if (stale) { await g.end(owner); owner = next; }
		assert.equal(JSON.parse(readFileSync(w.file, "utf8")).toolCallId, owner);
	}
	await g.end(owner);
	assert.deepEqual(w.files(), []);
});
