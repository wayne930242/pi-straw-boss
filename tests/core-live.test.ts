import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { afterExit } from "../src/closing.ts";
import { adoptPlan, closeoutPath, readCloseout, reopenClosed, writeCloseout } from "../src/closeout.ts";
import { heirStatus } from "../src/transfer/receipt.ts";
import { createWardRead } from "../src/server/ward.ts";
import { forkPresence } from "../src/forkproof.ts";
import { childLine } from "../src/fork.ts";
import { balanceAfterClose, balanceTab, herdr } from "../src/balance.mjs";
import { HerdrError, panes, worldOf, type HerdrRun, type Session } from "../src/herdr.ts";
import { herdrExec, herdrExecAsync } from "../src/host/herdr/herdr-cli.ts";
import { createRescue } from "../src/host/rescue.ts";
import { opener } from "../src/opener.ts";
import { runPool } from "../src/pool/cli.ts";
import { postItem, findItem, updateItem } from "../src/pool/store.ts";
import { gatherDead, readLedger, ReviveBusy } from "../src/revive.ts";
import { openSuccessor, reviveMain } from "../src/reviver.ts";
import { createSpawn } from "../src/spawn.ts";
import { fakeClock } from "./fake-clock.ts";
import { loadRecord, parkRole, recordPath } from "../src/roles.ts";
import { wakeAway } from "../src/away.ts";
import { noteClosed } from "../src/selfwrap.ts";
import type { Parked } from "../src/waitparking.ts";
import { coreClient, listGate } from "../src/sbcore/client.ts";
import { run as cli } from "../src/server/cli.ts";
import { hostFor } from "../src/hostpick.ts";
import { FakeHerdr, World } from "./fakes.ts";
import { routeCore } from "../src/sbcore/router.ts";
import { tellOnce } from "../src/sbcore/recovery.ts";
import { createLog } from "../src/server/log.ts";
import { createPoolWatch } from "../src/server/poolwatch.ts";
import { createProcs, protectedSet } from "../src/server/procs.ts";
import { slotOf } from "../src/server/record.ts";
import { createDeadWatch } from "../src/server/deadwatch.ts";
import { createStanding } from "../src/server/standing.ts";
import { pruneState } from "../src/server/stateprune.ts";
import { updateRecord } from "../src/stragglerrecord.ts";
import { fakeCore } from "./fake-core.ts";

const id = "abc123", pane = `core:${id}`, session = "a1b2c3d4-0000-4000-8000-00000000d1ad";
const fail = async () => assert.fail("unexpected transport");
async function fixture(t: TestContext) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "cl-"))), root = join(dir, "sessions");
	mkdirSync(root); mkdirSync(join(dir, "roles"));
	const file = join(root, `2026-11-23T00-14-00-000Z_${session}.jsonl`), at = Date.now() - 300_000;
	writeFileSync(file, JSON.stringify({ type: "session", id: session, cwd: dir }) + "\n");
	utimesSync(file, at / 1000, at / 1000);
	writeFileSync(recordPath(dir, file), JSON.stringify({ role: "main", pane, tab: pane, workspace: "wA", file, at }));
	const server = await fakeCore(dir), client = coreClient(dir);
	t.after(async () => { await server.close(); rmSync(dir, { recursive: true, force: true }); });
	await client.request({ op: "open", id, key: id, argv: ["pi"], cwd: dir, labels: { group: "wA", file }, on_loss: "restore",
		resume: { argv: ["pi", "--agent-dir", dir, "--session", session], cwd: dir } });
	const row = server.rows.get(id)!, sessions: Session[] = [], calls: string[][] = [];
	const herdrPanes: { pane_id: string; tab_id: string; tokens?: { sb_role: string }; agent_session?: { value: string } }[] = [{ pane_id: "p1", tab_id: "t1" }];
	const base: HerdrRun = async args => {
		calls.push(args);
		if (args[1] !== "list") throw new Error(`unexpected Herdr ${args[1]}`);
		return JSON.stringify({ result: { workspaces: [{ workspace_id: "wA", label: "A" }], tabs: [], panes: herdrPanes } });
	};
	const router = routeCore({ run: base, call: fail, api: fail, events: () => () => {} }, client);
	const env = { run: router.run as HerdrRun, stateDir: dir, sessionsRoot: root, sessions: async () => sessions, sleep: async () => {},
		workspaceId: "wA", cwd: dir, tower: () => ({ id: "tower", name: "tower" }), send: async () => ({ status: "sent" }) };
	const look = async () => (await gatherDead({ ...env, root, now: Date.now() })).find(r => r.session === session)!.verdict.state;
	const revive = () => reviveMain(env, { session, reason: "resume" });
	const rescue = (path = file) => createRescue({ ...env, file: () => file, now: Date.now, active: () => true, tracked: () => new Set(), tell: () => {} }).call({ sessionPath: path });
	const herdr = file.replace(session, session.replace(/d1ad$/, "beef"));
	const record = (path: string, pane: string) => writeFileSync(recordPath(dir, path), JSON.stringify({ role: "main", pane, tab: pane, workspace: "wA", file: path, at }));
	return { dir, env, row, file, calls, sessions, server, look, revive, rescue, herdr, record, herdrPanes, base, at };
}

for (const state of ["lost", "starting", "running", "unknown"] as const) test(`${state}: old file never opens another pi`, async t => {
	const f = await fixture(t); f.row.state = state; delete f.row.labels.file;
	assert.equal(await f.look(), state === "running" ? "live" : "restoring");
	await assert.rejects(f.revive(), /live|restoring/);
	assert.ok(f.calls.every(c => c[1] === "list"));
});
for (const state of ["lost", "starting", "unknown", "ending", "running"] as const) test(`resume holds even without a visible file: ${state}`, async t => {
	const f = await fixture(t);
	if (state === "ending") f.row.ending = true;
	else f.row.state = state;
	delete f.row.labels.file;
	assert.equal((await f.rescue())?.block, true);
	f.row.ending = false; f.row.state = "stuck";
	assert.equal(await f.rescue(), undefined);
	await f.server.away(); assert.equal((await f.rescue())?.block, true);
});
for (const by of ["label", "reserved id", "pane"]) test(`a fork cannot reopen while core holds its ${by}`, async t => {
	const f = await fixture(t); f.row.ending = true; f.row.resume = null;
	if (by === "reserved id") { delete f.row.labels.file; f.row.argv = ["pi", "--session-id", session]; }
	if (by === "pane") await f.server.away();
	const fork = { id: session, step: "opened", opened: { pane: by === "pane" ? pane : "old" } } as Parameters<typeof forkPresence>[1];
	assert.match(forkPresence(f.dir, fork, [], await panes(f.env.run)).conflict ?? "", /core:abc123/);
});
test("a listed fork is not its own rival when another holder is silent", async t => {
	const f = await fixture(t), fork = { id: session, step: "opened", opened: { pane } } as Parameters<typeof forkPresence>[1];
	const live: Session = { id: session, herdrLocation: { status: "current", paneId: pane } };
	const other: typeof f.row = { ...f.row, id: "other", labels: {}, resume: null };
	f.server.rows.set(other.id, other); await f.server.silence(other);
	assert.equal(forkPresence(f.dir, fork, [live], await panes(f.env.run)).live, live);
	other.resume = f.row.resume;
	assert.match(forkPresence(f.dir, fork, [live], await panes(f.env.run)).conflict ?? "", /core:other/);
});
test("a recovering child still holds its bound task", async t => {
	const f = await fixture(t); f.row.ending = true;
	assert.match(childLine({ metadata: { herdr: { pane, session: f.file } } }, { panes: await panes(f.env.run) }) ?? "", /core:abc123/);
});
test("a ward does not announce death during recovery", async t => {
	const f = await fixture(t); f.row.state = "lost";
	const watch = createWardRead({ run: f.env.run, now: Date.now, loopsDir: f.dir, monitorPanes: () => new Set() });
	assert.equal((await watch.read({ ward: { pane, file: f.file, worker: session, offset: 0, main: { id: "m" } } })).state, "unchanged");
});
for (const mode of ["adopt", "reopen"]) test(`${mode} cannot take a recovering main`, async t => {
	const f = await fixture(t); f.row.state = "starting";
	writeCloseout(closeoutPath(f.dir, f.file), { v: 1, at: Date.now(), step: "closed", main: { session, file: f.file, name: "x", workspace: "wA" }, role: { role: "main", pane }, lineage: [f.file], runs: [] });
	const ps = await panes(f.env.run);
	assert.throws(() => mode === "adopt" ? adoptPlan(f.dir, session, session, "wA", ps, []) : reopenClosed(f.dir, session, "wA", ps, [], "tower"), /runs in a pane/);
});
for (const missing of [true, false]) test(`a successor hidden from panes is not gone, core away=${missing}`, async t => {
	const f = await fixture(t); f.row.ending = true;
	if (missing) await f.server.away();
	const at = { workspaceId: "wA", paneId: "p1" }; Object.assign(f.herdrPanes[0]!, { workspace_id: "wA" });
	const c = { listSessions: async () => [{ id: "mine", herdrLocation: at }], snapshot: () => ({ connected: true, supported: true }) };
	const k = { s: { c, at, joined: true }, cfg: f.env, me: () => "mine" } as unknown as Parameters<typeof heirStatus>[0];
	assert.equal(await heirStatus(k, { main: session, pane: missing ? pane : "old", tab: pane }), "unknown");
});
for (const reading of ["partial", "stale", "never"]) test(`${reading}: only core waits; Herdr still sees deaths, prunes, prompts and resumes`, async t => {
	const f = await fixture(t), { env, dir } = f;
	f.row.state = "stuck";
	if (reading === "partial") await f.server.silence(f.row);
	else { if (reading === "stale") await f.look(); await f.server.away(); }
	const other = session.replace(/d1ad$/, "beef"), now = Date.now();
	writeFileSync(f.herdr, JSON.stringify({ type: "session", id: other, cwd: dir }) + "\n");
	utimesSync(f.herdr, 1, (now - 300_000) / 1000);
	f.record(f.herdr, "wA:p2");
	const state = async () => (await gatherDead({ ...env, root: env.sessionsRoot, now })).find(r => r.session === other)!.verdict.state;
	assert.equal(await state(), "dead");
	f.sessions.push({ id: other }); assert.equal(await state(), "live"); f.sessions.pop();
	assert.equal(!!(await f.rescue(f.herdr)), reading === "never");
	updateRecord(f.file, r => { r.runs.worker = { file: f.herdr, pane: "wA:p2", name: "worker", state: "offered", at: "t" }; });
	assert.equal(await f.rescue(f.herdr), undefined);
	updateRecord(f.file, r => { r.runs.worker!.pane = pane; });
	assert.equal((await f.rescue(f.herdr))?.block, true);
	const prune = (days: number) => pruneState({ slot: slotOf(dir, {}), env: {}, now: () => now + days * 86_400_000, panes: () => panes(env.run), workspaces: async () => [], sessions: env.sessions });
	assert.equal((await prune(20)).roles.sighted, 1);
	assert.equal((await prune(21)).roles.remove, 1);
	assert.equal(existsSync(recordPath(dir, f.file)), true);
	let looks = 0;
	const standing = createStanding({ ...env, world: worldOf(env.run), api: fail, now: Date.now, command: () => "cmd", log: createLog(join(dir, "log")) });
	standing.attach({ workspace: "wA", pane: () => "p1", label: () => "A", live: () => { looks++; return true; }, status: () => undefined });
	await standing.tick(); await standing.stop();
	assert.deepEqual([await f.look(), looks > 0, !!(await f.rescue())], ["restoring", true, true]);
	await assert.rejects(f.revive(), /restoring/);
});
test("standing still types in Herdr when core turns partial on the second read", async t => {
	const { env, dir, row, server } = await fixture(t);
	let count = 0, writes = 0;
	const standing = createStanding({ ...env, world: async () => {
		if (++count === 2) await server.silence(row);
		return worldOf(env.run)();
	}, run: async () => { writes++; return ""; }, readProcesses: async () => ({ shell_pid: 22, foreground_processes: [{ name: "sh", pid: 22 }] }),
		api: fail, now: Date.now, command: () => "cmd", log: createLog(join(dir, "log")) });
	standing.attach({ workspace: "wA", pane: () => "p1", label: () => "A", live: () => true, status: () => undefined }, true);
	await standing.tick(); await standing.stop();
	assert.deepEqual([count, writes], [2, 1]);
});
test("standing never adopts core, even with a fresh list", async t => {
	const { env, dir } = await fixture(t);
	const standing = createStanding({ ...env, world: worldOf(env.run), api: fail, now: Date.now, command: () => "cmd", log: createLog(join(dir, "log")) });
	standing.attach({ workspace: "wA", pane: () => pane, label: () => "A", live: () => true, status: () => undefined });
	assert.equal(standing.here("wA"), undefined); await standing.stop();
});
test("hello and reap need no core list; only the worker's own processes go", async t => {
	const { env, dir, server } = await fixture(t); await server.away();
	const uid = 123, proc = (pid: number, ppid: number, comm = "node") => ({ pid, ppid, pgid: pid, uid, started: `t${pid}`, cpu: 0, comm, zombie: false });
	const table = [proc(100, 1), proc(101, 100), proc(110, 100, "/opt/test/sbcore"), proc(111, 110), proc(120, 100, "sbcore-holder"), proc(121, 120), proc(130, 100, "/opt/test/sbcore-holder"), proc(140, 100, "sbcore")];
	const reaped: number[] = [];
	const reg = createProcs({ dir, now: Date.now, log() {}, self: [10], ownUid: uid, read: async () => table, startOf: pid => table.find(p => p.pid === pid)?.started,
		cwds: async () => new Map(), markers: async () => new Map(), protect: tb => protectedSet(tb, { ...env, agentDir: dir, self: 10 }),
		reap: async refs => { reaped.push(...refs.map(r => r.pid)); return { termed: refs.length, killed: 0, skipped: 0, groups: 0, left: [] }; } });
	await reg.hello({ pid: 100, id: "w1", started: "t100" }); await reg.tick(); reg.bye("w1"); await reg.settled();
	assert.deepEqual(reaped, [101]);
});
test("a broker listing still blocks resume after the program ends", async t => {
	const f = await fixture(t); f.row.state = "ended";
	f.sessions.push({ id: session });
	assert.equal((await f.rescue())?.block, true);
});
for (const first of [true, false]) test(`a core loss reaches the tower once across server restarts, before first message=${first}`, async t => {
	const f = await fixture(t), notes: string[] = [];
	if (first) { f.row.state = "stuck"; f.row.resume = null; delete f.row.labels.file; rmSync(f.file); }
	else { f.row.life.restored = true; f.row.life.losses = [1]; }
	const sweep = () => createDeadWatch({ ...f.env, root: f.env.sessionsRoot, recovering: () => false, now: Date.now,
		workspaces: async () => [{ workspace: "wA" }], notice: (_, text) => !!notes.push(text), log: () => {} }).sweep();
	const back = await f.server.silence(f.row); await sweep(); assert.deepEqual(notes, []); await back();
	await sweep(); await sweep(); assert.equal(notes.length, 1); assert.match(notes[0]!, first ? /first message|第一則/ : /restored|復原/);
});

test("prune old core notices only after a complete list no longer shows the launch", async t => {
	const f = await fixture(t), folder = join(f.dir, "core-notices"); f.row.life.restored = true;
	const note = () => tellOnce(f.dir, f.row, "pi", () => true);
	const prune = (dry = false) => pruneState({ slot: slotOf(f.dir, {}), env: {}, now: () => Date.now() + 30 * 86_400_000, panes: () => panes(f.env.run), workspaces: async () => [], sessions: f.env.sessions }, dry);
	note(); await prune(); assert.equal(readdirSync(folder).length, 1);
	f.row.started++; note(); const back = await f.server.silence(f.row);
	await prune(); await back(); await prune(true); assert.equal(readdirSync(folder).length, 2);
	await prune(); assert.equal(readdirSync(folder).length, 1); note(); assert.equal(readdirSync(folder).length, 1);
});

for (const recovering of [true, false]) test(`lost and partial looks never confirm a stuck death; Herdr recovering=${recovering}`, async t => {
	const f = await fixture(t), notices: string[] = [];
	let now = Date.now();
	const watch = createDeadWatch({ ...f.env, root: f.env.sessionsRoot, recovering: () => recovering, now: () => now,
		workspaces: async () => [{ workspace: "wA", label: "A" }], notice: (_, text) => !!notices.push(text), log: () => {} });
	f.row.state = "lost"; await watch.sweep(); now += 61_000;
	f.row.state = "stuck"; const back = await f.server.silence(f.row);
	await watch.sweep(); now += 61_000; await back(); await watch.sweep();
	assert.equal(notices.length, 0); now += 61_000; await watch.sweep(); await watch.sweep();
	assert.equal(notices.length, 1); assert.match(notices[0]!, /in place/); assert.doesNotMatch(notices[0]!, /new tab/);
});
for (const hold of ["lost", "starting", "ending", "missing list", "never", "partial", "stale", "running twin"] as const) test(`barred core main: ${hold} never counts towards a death`, async t => {
	const f = await fixture(t), ran = session.replace(/d1ad$/, "beef"), notices: string[] = [], asked: string[] = [];
	writeFileSync(f.file, JSON.stringify({ type: "session", id: ran, cwd: f.dir }) + "\n");
	utimesSync(f.file, 1, f.at / 1000);
	delete f.row.labels.file;
	f.row.resume!.argv = ["pi", "--session", ran];
	const run = f.env.run;
	let back = async () => {}, now = Date.now(), waiting = true;
	f.row.state = "stuck";
	if (hold === "running twin") {
		f.server.rows.set("another", { ...f.row, id: "another", state: "running" });
	} else if (hold === "missing list") f.env.run = f.base;
	else if (hold === "partial") back = await f.server.silence(f.row);
	else if (hold === "never" || hold === "stale") {
		if (hold === "stale") await f.look();
		await f.server.away(); back = f.server.back;
	} else if (hold === "ending") { f.row.state = "running"; f.row.ending = true; }
	else f.row.state = hold;
	const watch = createDeadWatch({ ...f.env, run: async args => f.env.run(args), root: f.env.sessionsRoot, now: () => now, recovering: () => false,
		workspaces: async () => [{ workspace: "wA" }], notice: (_, text) => !!notices.push(text), log: event => assert.notEqual(event, "dead-sweep-failed"),
		results: async id => { asked.push(id); return waiting ? [{ waitId: "monitor:one", monitorId: "3", ended: "completed", at: f.at }] : []; }, reopen: fail });
	const look = async () => { await watch.sweep(); now += 61_000; };
	await look(); await look();
	assert.deepEqual([asked, notices], [[], []]);
	await back(); f.env.run = run; f.server.rows.clear();
	if (["lost", "ending", "partial", "running twin"].includes(hold)) f.server.rows.set(id, { ...f.row, ending: false, state: "stuck" });
	await look();
	assert.deepEqual([asked, notices], [[], []], "first certain look");
	waiting = hold !== "lost" && hold !== "never";
	await look();
	assert.deepEqual(asked, [ran]);
	assert.equal(notices.length, waiting ? 1 : 0);
	waiting = true;
	await look(); await look();
	assert.equal(notices.length, 1);
	assert.match(notices[0]!, /^main_died: .*A result waits for it: monitor #3 .*header id/);
});
for (const how of ["crash", "park", "missing"]) test(`${how}: a complete list with no surviving row permits an ordinary open`, async t => {
	const f = await fixture(t), { env, file, at } = f, run = env.run;
	if (how === "missing") f.server.rows.clear(); else f.row.state = "ended";
	if (how === "park") parkRole(f.dir, file, pane, at, { session, name: "parked", why: "later", until: at + 1000, tickets: [], links: [], wake: "due" });
	let starts = 0;
	env.run = async args => {
		if (args[1] === "create") return JSON.stringify({ result: { tab: { tab_id: "t2" }, root_pane: { pane_id: "p2" } } });
		if (args[1] === "report-metadata") return "{}";
		if (args[1] === "start") {
			assert.deepEqual(args.slice(-2), ["--session", file]); starts++;
			f.herdrPanes.push({ pane_id: "p2", tab_id: "t2", tokens: { sb_role: "main" } });
			f.sessions.push({ id: session, herdrLocation: { status: "current", paneId: "p2" } });
			return "{}";
		}
		return run(args);
	};
	Object.assign(env.run, { core: run.core });
	const result = await reviveMain(env, { session, reason: "back", ...(how === "park" && { parkAt: at }) });
	assert.deepEqual([result.pane, result.main, starts], ["p2", session, 1]);
});
/** The server's look at a main that put itself away in core, with a launcher and a messenger that only note what they were asked. */
function parkedInCore(f: Awaited<ReturnType<typeof fixture>>, more: Partial<Parked> = {}) {
	const since = f.at, opened: number[] = [], told: string[] = [], failed: string[] = [];
	parkRole(f.dir, f.file, pane, since, { session, name: "parked", cwd: f.dir, why: "later", until: Date.now() + 3_600_000 * 5, tickets: [], links: [], ...more });
	const sweep = () => createDeadWatch({ ...f.env, root: f.env.sessionsRoot, recovering: () => false, now: Date.now, workspaces: async () => [{ workspace: "wA" }], notice: () => true,
		log: (event, x) => { if (/fail/.test(event)) failed.push(`${event} ${(x as { why?: string }).why}`); },
		parking: { red: () => false, answered: () => false, revive: async (_, r) => void opened.push(r.parkAt!), deliver: async (_, _to, text) => (told.push(text), { status: "sent" }) } }).sweep();
	return { since, opened, told, failed, sweep, park: () => loadRecord(recordPath(f.dir, f.file))?.park };
}
test("a parked main that core brings back early is not opened again, and is welcomed once it has joined", async t => {
	const f = await fixture(t), w = parkedInCore(f, { wake: "due" });
	await w.sweep(); // pi runs, but has not joined: it may still be quitting
	assert.deepEqual([w.opened, w.told], [[], []]); await assert.rejects(reviveMain(f.env, { session, reason: "due", parkAt: w.since }), /it is live/);
	f.sessions.push({ id: session }); // the broker gives a core session no place
	await w.sweep(); assert.deepEqual([w.opened, w.told], [[], []]);
	const path = recordPath(f.dir, f.file), record = loadRecord(path)!;
	writeFileSync(path, JSON.stringify({ ...record, at: Date.now(), park: { ...record.park, joined: true, joinedAt: Date.now() } }));
	await w.sweep(); await w.sweep();
	assert.equal(w.told.length, 1); assert.match(w.told[0]!, /you parked this conversation/); assert.deepEqual([w.opened, w.failed, w.park()], [[], [], undefined]);
});
test("a parked main waits without a failed attempt while core cannot answer for it, then opens once", async t => {
	const f = await fixture(t), w = parkedInCore(f, { wake: "due" });
	for (const state of ["lost", "starting"] as const) { f.row.state = state; await w.sweep(); }
	f.row.state = "ended"; // but a list that is not complete says so: it may as well run
	const back = await f.server.silence(f.row); await w.sweep(); await w.sweep(); await back();
	assert.deepEqual([w.opened, w.park()?.failures, w.park()?.failed], [[], undefined, undefined]);
	f.row.state = "ended"; await w.sweep();
	assert.deepEqual([w.opened, w.failed], [[w.since], []]);
});
for (const look of [1, 2]) test(`core going away at look ${look} of a reopening is no failed attempt`, async t => {
	const f = await fixture(t), w = parkedInCore(f, { wake: "due" }), run = f.env.run; f.row.state = "ended";
	let n = 0, back: (() => Promise<void>) | undefined;
	f.env.run = Object.assign(async (args: string[], ms?: number) => { if (args[0] === "pane" && args[1] === "list" && ++n === look) back = await f.server.silence(f.row); return run(args, ms); }, { core: run.core, herdr: run.herdr }) as HerdrRun;
	await assert.rejects(reviveMain(f.env, { session, reason: "due", parkAt: w.since }), ReviveBusy);
	await back!(); assert.equal([...f.server.rows.values()].filter(r => r.state === "running").length, 0);
});
test("a main that wrapped itself in core opens again in core from its record", async t => {
	const f = await fixture(t), path = recordPath(f.dir, f.file), now = Date.now();
	f.row.state = "ended"; noteClosed(f.dir, f.file, { at: now, session, name: "done", cwd: f.dir, why: "its waits ended", done: ["Write it"] }); rmSync(path);
	assert.equal(await gatherDead({ ...f.env, root: f.env.sessionsRoot, now }).then(rows => rows.length), 0);
	assert.equal(wakeAway(f.dir, session, { by: "tower" }, now)?.status, "asked");
	const since = loadRecord(path)!.ended!.at;
	f.env.sleep = async () => {
		const row = [...f.server.rows.values()].find(r => r.id !== id && r.state === "running");
		if (!row) return;
		row.labels["token:sb_role"] = `${row.id}:${row.pid}:${row.started}\nmain`; f.sessions.splice(0, 1, { id: session, herdrLocation: { status: "current", paneId: `core:${row.id}` } });
	};
	const back = await reviveMain(f.env, { session, reason: "Resume parked conversation", parkAt: since });
	assert.match(back.pane, /^core:/); assert.notEqual(back.pane, pane);
	assert.equal([...f.server.rows.values()].filter(r => r.state === "running").length, 1);
	await assert.rejects(reviveMain(f.env, { session, reason: "again", parkAt: since }), /live/);
});
for (const how of ["ending", "no list"]) test(`${how}: core's own main waits even when there is no visible pane`, async t => {
	const f = await fixture(t);
	if (how === "ending") f.row.ending = true; else f.env.run = f.base;
	assert.equal(await f.look(), "restoring");
	await assert.rejects(f.revive(), /restoring/);
	assert.ok(f.calls.every(c => c[1] === "list"));
});
function restoring(f: Awaited<ReturnType<typeof fixture>>) {
	f.row.state = "stuck";
	f.env.sleep = async () => {
		const row = f.server.rows.get(id)!;
		if (row.state === "running") {
			row.labels["token:sb_role"] = `${id}:${row.pid}:${row.started}\nmain`;
			f.sessions.push({ id: session, herdrLocation: { status: "current", paneId: pane } });
		}
	};
}
test("a tower revive sends its handoff, not a second restore notice on either side", async t => {
	const f = await fixture(t), messages: string[] = []; restoring(f);
	const check = () => {
		for (const to of ["tower", "pi"] as const) tellOnce(f.dir, f.server.rows.get(id)!, to, () => !!messages.push(to));
	};
	const join = f.env.sleep;
	f.env.sleep = async () => { check(); await join(); };
	f.env.send = async () => { messages.push("handoff"); return { status: "sent" }; };
	await f.revive(); check(); assert.deepEqual(messages, ["handoff"]);
	const row = f.server.rows.get(id)!; row.started++; row.life.losses = [1]; check(); check();
	assert.deepEqual(messages, ["handoff", "tower", "pi"]);
});

for (const rotated of [false, true]) test(`stuck restores once by resume id, even after a missed label, rotated=${rotated}`, async t => {
	const f = await fixture(t); restoring(f);
	if (rotated) f.row.labels.file = f.herdr;
	assert.equal((await f.revive()).pane, pane);
	assert.equal(f.server.opened.length, 1); assert.ok(f.calls.every(c => c[1] === "list"));
});
test("a second pane starting the same file during restore counts as a twin", async t => {
	const f = await fixture(t); restoring(f);
	const join = f.env.sleep;
	f.env.sleep = async () => { await join(); f.server.rows.set("other", { ...f.row, id: "other", state: "starting" }); };
	await assert.rejects(f.revive(), /core:other.*was closed/);
	assert.equal(f.server.rows.get(id)?.state, "ended");
});
for (const outcome of ["closed", "unconfirmed", "handoff"]) test(`after an in-place restore: ${outcome}`, async t => {
	const f = await fixture(t); restoring(f);
	const join = f.env.sleep, run = f.env.run;
	if (outcome === "handoff") f.env.send = async () => ({ status: "failed" });
	else f.env.sleep = async () => {
		await join();
		f.herdrPanes.push({ pane_id: "wA:p9", tab_id: "t9", agent_session: { value: f.file } });
	};
	let closes = 0;
	f.env.run = async args => {
		if (args[1] === "close") {
			assert.equal(args[2], pane); closes++;
			if (outcome === "unconfirmed") throw new HerdrError("timeout", "no answer");
		}
		return run(args);
	};
	await assert.rejects(f.revive(), (error: Error) => {
		if (outcome === "handoff") assert.match(error.message, /did not take the handoff/);
		else {
			assert.match(error.message, /wA:p9/);
			if (outcome === "closed") assert.match(error.message, /was closed/);
			else { assert.match(error.message, /both may/); assert.ok(error.message.includes(pane)); assert.doesNotMatch(error.message, /was closed/); }
		}
		return true;
	});
	if (outcome === "handoff") {
		let sent = 0;
		for (let i = 0; i < 2; i++) tellOnce(f.dir, f.server.rows.get(id)!, "pi", () => !!++sent);
		assert.equal(sent, 1);
	}
	assert.equal(closes, outcome === "handoff" ? 0 : 1);
	assert.equal(f.server.rows.get(id)?.state, outcome === "closed" ? "ended" : "running");
});
test("a core becoming unavailable between direct looks wins over restore", async t => {
	const f = await fixture(t); f.row.state = "stuck";
	const run = f.env.run; let lists = 0;
	f.env.run = async args => {
		if (args[0] === "pane" && args[1] === "list" && ++lists === 2) await f.server.away();
		return run(args);
	};
	await assert.rejects(f.revive(), /restoring/); assert.equal(lists, 2);
	assert.ok(f.calls.every(c => c[1] === "list"));
});
for (const how of ["not_sent", "already running", "timeout"]) test(`restore ${how}: count only an actual attempt, never fall back or end the original`, async t => {
	const f = await fixture(t); restoring(f);
	const run = f.env.run;
	f.env.run = async args => {
		if (args[1] === "restore") {
			if (how === "already running") await run.core!.request({ op: "restore", id });
			else throw new HerdrError(how, how);
		}
		return run(args);
	};
	await assert.rejects(f.revive(), /not_sent|already running|timeout|not available/);
	assert.ok(f.calls.every(c => c[1] === "list"));
	assert.equal(f.server.rows.get(id)?.state, how === "already running" ? "running" : "stuck");
	assert.equal(readLedger(f.dir, f.file).attempts.length, how === "timeout" ? 1 : 0);
	if (how === "not_sent") { f.env.run = run; assert.equal((await f.revive()).pane, pane); }
});
test("a failed connection cannot have sent restore", async t => {
	const f = await fixture(t); await f.server.away();
	await assert.rejects(f.env.run.core!.request({ op: "restore", id }), { code: "not_sent" });
});
for (const changed of ["partial", "running", "no resume", "id", "duplicate", "starting", "ending", "missing", "away"]) test(`restore rechecks the actual row before sending: ${changed}`, async t => {
	const f = await fixture(t); f.row.state = "stuck";
	if (changed === "partial") await f.server.silence(f.row);
	if (changed === "running") f.row.state = "running";
	if (changed === "no resume") f.row.resume = null;
	if (changed === "id") f.row.resume!.argv = ["pi", "--session", "elsewhere"];
	if (changed === "duplicate") f.server.rows.set("other", { ...f.row, id: "other", state: "starting" });
	if (changed === "starting") f.row.state = "starting";
	if (changed === "ending") f.row.ending = true;
	if (changed === "missing") f.server.rows.clear();
	if (changed === "away") await f.server.away();
	await assert.rejects(f.env.run(["pane", "restore", pane, session, f.file]), { code: "not_sent" });
	assert.equal(f.server.rows.get(id)?.state, changed === "missing" ? undefined : f.row.state);
});
test("a restore refused at its last list leaves the tower its attempt", async t => {
	const f = await fixture(t); restoring(f);
	const run = f.env.run;
	f.env.run = async args => { if (args[1] === "restore") f.row.state = "starting"; return run(args); };
	await assert.rejects(f.revive(), /stuck/);
	assert.deepEqual(readLedger(f.dir, f.file).attempts, []);
	f.env.run = run; f.row.state = "stuck"; assert.equal((await f.revive()).pane, pane);
});
test("resume id on a different core pane also wins, even with --agent-dir", async t => {
	const f = await fixture(t); f.row.state = "stuck";
	f.server.rows.set("other", { ...f.row, id: "other", labels: {}, state: "starting" });
	assert.equal(await f.look(), "live");
});

test("a stuck worker holds a recently written file until quiet", async t => {
	const f = await fixture(t); f.row.state = "stuck"; f.row.on_loss = "tell";
	utimesSync(f.file, new Date(), new Date());
	assert.equal((await f.rescue())?.block, true);
	utimesSync(f.file, new Date(f.at), new Date(f.at));
	assert.equal(await f.rescue(), undefined);
});

test("an old stuck row does not hide a Herdr crash, but it still holds while core is away", async t => {
	const f = await fixture(t); f.record(f.file, "wA:p7"); f.row.state = "stuck";
	assert.equal(await f.look(), "dead");
	await f.server.away(); assert.equal(await f.look(), "restoring");
	await assert.rejects(f.revive(), /restoring/);
});

for (const kind of ["exit", "balance", "cli", "async", "resize"]) test(`core id cannot reach Herdr: ${kind}`, async () => {
	const saved = process.env;
	try {
		process.env = { ...saved, HERDR_BIN_PATH: "absent-herdr-test", PATH: tmpdir() };
		const args = ["pane", "close", pane];
		if (kind === "exit") afterExit(123, args);
		if (kind === "balance") { await balanceTab(pane, { run: fail }); await balanceAfterClose("p", pane, { run: fail }); }
		if (kind === "cli") assert.throws(() => herdrExec(args), /core:/);
		if (kind === "async") await assert.rejects(herdrExecAsync(args), /core:/);
		if (kind === "resize") await assert.rejects(herdr(args), /core:/);
	} finally { process.env = saved; }
});

for (const how of ["core", "not_sent", "refusal", "off"]) test(`new main by setting: ${how}`, async t => {
	const f = await fixture(t), h = new FakeHerdr(); h.addPane("wA:p1", "wA:t1");
	h.workspace("wA").worktree = { checkout_path: f.dir }; f.env.sessions = async () => [{ id: "tower" }, ...f.sessions];
	writeFileSync(join(f.dir, "config.json"), JSON.stringify({ core: { home: f.dir, newAgents: how === "off" ? "herdr" : "core" } }));
	const { run } = hostFor({ run: h.runFor("wA:p1"), stateDir: f.dir });
	if (how === "not_sent") await f.server.away();
	if (how === "refusal") f.server.breakExec();
	const joinMain = (paneId: string) => f.sessions.push({ id: "joined", herdrLocation: { status: "current", paneId } });
	h.onAgentStart = p => { p.tokens.sb_role = "main"; joinMain(p.pane_id); };
	const open = opener({ ...f.env, run, sleep: async () => {
		const r = [...f.server.rows.values()].find(r => r.id !== id);
		if (r && !f.sessions.length) { r.labels["token:sb_role"] = "first\nmain"; joinMain(`core:${r.id}`); }
	} });
	const result = open({ sender: "tower", request: "do" });
	if (how === "refusal") { await assert.rejects(result, /exec:/); assert.equal(f.sessions.length, 0); return; }
	const made = await result;
	assert.equal(made.pane.startsWith("core:"), how === "core"); assert.equal(f.sessions.length, 1);
	if (how === "not_sent") assert.match(made.modelLine ?? "", /Herdr/);
	if (how === "core") {
		const q = f.server.opened.at(-1)!; assert.equal(q.on_loss, "restore"); assert.equal(q.labels?.group, "wA");
		assert.equal(q.vars?.STRAW_BOSS_ROLE, "main"); assert.equal(q.labels?.["token:sb_open_main"], "first\n1");
	}
});

test("a quit core main reopens on its original host even when new mains go to Herdr", async t => {
	const f = await fixture(t); await f.env.run.core!.request({ op: "end", id });
	writeFileSync(join(f.dir, "config.json"), JSON.stringify({ core: { home: f.dir, newAgents: "herdr" } }));
	const h = new FakeHerdr(); h.addPane("wA:p1", "wA:t1"); h.workspace("wA").worktree = { checkout_path: f.dir };
	const { run } = hostFor({ stateDir: f.dir, run: h.runFor("wA:p1") });
	const result = await reviveMain({ ...f.env, run, sleep: async () => {
		const r = [...f.server.rows.values()].find(r => r.id !== id);
		if (r && !f.sessions.length) { r.labels["token:sb_role"] = "first\nmain"; f.sessions.push({ id: session, herdrLocation: { status: "current", paneId: `core:${r.id}` } }); }
	} }, { session, reason: "resume" });
	assert.match(result.pane, /^core:/); assert.deepEqual(f.server.opened.at(-1)?.resume?.argv, ["pi", "--session", session]);
});

for (const route of ["handover", "open"]) for (const missing of [false, true]) test(`${route} collects a late main or names the pane to check, missing=${missing}`, async t => {
	const f = await fixture(t), h = new FakeHerdr(), clock = fakeClock(), core = coreClient(f.dir);
	h.workspace("wA").tokens.tower = "tower";
	writeFileSync(join(f.dir, "config.json"), JSON.stringify({ locale: route === "open" ? "zh-TW" : "en" }));
	let late: Parameters<typeof core.request>[0] | undefined, target = "";
	const { run } = routeCore({ run: h.runFor(""), api: fail, call: fail, events: () => () => {} }, { ...core,
		async request(q, ms) {
			if (q.op !== "open") return core.request(q, ms);
			late = q; assert.ok(q.id); target = q.id; clock.advance(ms!); throw new HerdrError("timeout", "lost");
		},
		async list() {
			if (missing) throw new HerdrError("not_sent", "away");
			if (late && clock.elapsed() >= 30_000) { await core.request(late); late = undefined; }
			return core.list();
		},
	}, { clock, newMains: true });
	const env = { ...f.env, run, sleep: clock.sleep };
	const text = route === "handover" ? await openSuccessor(env, { from: { id: "old", name: "Build" }, handoff: "/x", reason: "next" }).then(() => "opened", e => String(e.message))
		: JSON.stringify((await createSpawn({ ...env, live: async () => true, home: f.dir })(["open", "main"], { workspace: "wA", dir: f.dir })).body);
	assert.ok(target);
	if (missing) { assert.match(text, /outcome unknown/); assert.ok(text.includes(`core:${target}`)); assert.match(text, route === "open" ? /請.*\/boss core/ : /Check .*\/boss core/); }
	else {
		assert.equal(f.server.rows.get(target)?.state, "ended");
		assert.doesNotMatch(text, /outcome unknown/);
		assert.match(text, route === "open" ? /可以重試/ : /try again/);
	}
});

for (const failure of ["unknown", "close timeout", "imported"]) test(`adopt after ${failure} releases only an absent adopter without an import`, async t => {
	const f = await fixture(t), { env, dir } = f, path = closeoutPath(dir, f.herdr), closed = "closed-session";
	writeCloseout(path, { v: 1, at: Date.now(), step: "closed", main: { session: closed, file: f.herdr, name: "closed", workspace: "wA", cwd: dir }, role: { role: "main", pane: "old" }, lineage: [f.herdr], runs: [], told: Date.now() });
	const run: HerdrRun = async args => {
		if (args[1] === "create") return JSON.stringify({ result: { tab: { tab_id: pane }, root_pane: { pane_id: pane } } });
		if (args[1] === "report-metadata") return "{}";
		if (args[1] === "start") throw failure !== "close timeout" ? new HerdrError("open_unknown", "unknown") : new Error("failed launch");
		return env.run(args);
	};
	const open = opener({ ...env, run, terminal: { closePane: async () => { throw new HerdrError("timeout", "close timeout"); } } });
	await assert.rejects(open({ sender: closed, adopt: closed, request: "take over" }), new RegExp(failure === "imported" ? "unknown" : failure));
	const held = () => readCloseout(path)!.taken, by = held()?.by; assert.ok(by);
	const sweep = () => createDeadWatch({ ...env, root: env.sessionsRoot, recovering: () => false, now: () => Date.now() + 60_000,
		workspaces: async () => [{ workspace: "wA" }], notice: () => true, log() {} }).sweep();
	await sweep(); assert.equal(held()?.by, by);
	const back = await f.server.silence(f.row); await sweep(); assert.equal(held()?.by, by); await back();
	await env.run.core!.request({ op: "end", id }); f.sessions.push({ id: by });
	await sweep(); assert.equal(held()?.by, by); f.sessions.pop();
	if (failure === "imported") {
		const entries = [{ type: "custom", customType: "rpiv-todo-state", data: { nextId: 2, tasks: [{ id: 1, subject: "done", status: "completed", origin: { session: closed } }] } }];
		const w = new World(); t.after(() => w.stopAll());
		const adopter = w.agent({ id: by, pane: "wA:p1", tab: "wA:t1", entries, deps: { stateDir: dir, server: null } });
		adopter.file = f.file.replace(session, by);
		await adopter.start();
		const result = { toolName: "todo", toolCallId: "adopt", input: { action: "import" }, content: [] };
		await adopter.fireChained("tool_result", { ...result, isError: true });
		assert.ok(held()?.failedOpen);
		await adopter.fireChained("tool_result", { ...result, isError: false });
		assert.equal(held()?.failedOpen, undefined);
		await sweep(); await sweep(); assert.equal(held()?.by, by); return;
	}
	await sweep(); assert.equal(held(), undefined);
	assert.ok(adoptPlan(dir, closed, closed, "wA", await panes(env.run), []).id);
});

for (const outcome of ["partial", "present", "absent", "timeout"]) test(`opening claim: ${outcome}`, async t => {
	const f = await fixture(t), { env, dir } = f;
	const item = postItem(dir, { project: dir, task: { subject: "do" }, by: "boss", now: Date.now() });
	let tried = false, elapsed = 0, closed = 0, checked = false;
	const run: HerdrRun = async args => {
		if (args[1] === "create") return JSON.stringify({ result: { tab: { tab_id: pane }, root_pane: { pane_id: pane } } });
		if (args[1] === "report-metadata") return "{}";
		if (args[1] === "start") {
			tried = true;
			if (outcome === "timeout") throw new Error("failed launch");
			throw new HerdrError("open_unknown", "unknown");
		}
		if (tried && args[1] === "list") {
			checked = elapsed >= 15_000;
			return JSON.stringify({ result: { coreRead: outcome === "partial" ? "partial" : "ok", panes: outcome === "present" ? [{ pane_id: pane }] : [] } });
		}
		return env.run(args);
	};
	const open = opener({ ...env, run, sleep: async ms => { elapsed += ms; }, terminal: { closePane: async () => { closed++; throw new HerdrError("timeout", "close timed out"); } } });
	await assert.rejects(open({ sender: "tower", request: "do", pool: item.id }), outcome === "timeout" ? /failed launch.*close timed out/ : /unknown/);
	if (outcome !== "absent") assert.equal(findItem(dir, item.id)?.item.claim?.corePane, pane, "the lease remembers which core pane to check");
	assert.deepEqual([tried, checked, closed, findItem(dir, item.id)?.item.state], [true, outcome !== "timeout", outcome === "timeout" ? 1 : 0, outcome === "absent" ? "open" : "claimed"]);
	if (outcome === "absent") return;
	const { key, item: held } = findItem(dir, item.id)!, { n, opening } = held.claim!;
	if (outcome !== "timeout") writeFileSync(join(dir, "config.json"), JSON.stringify({ core: { home: dir } }));
	const back = await f.server.silence(f.row);
	if (outcome === "present") await f.server.away();
	let now = opening! - 1;
	const notices: string[] = [], yes = async () => true;
	const restart = () => createPoolWatch({ stateDir: dir, now: () => now, log() {}, tell: yes, tellHead: yes,
		tellTower: async (workspace, text) => !!notices.push(`${workspace}: ${text}`), live: () => new Set(), cwdOf: () => dir });
	const tick = async () => { await restart().tick([], []); assert.equal(findItem(dir, item.id)?.item.state, "claimed"); };
	await tick(); assert.equal(notices.length, 0); now++;
	await tick(); await back(); now += 72 * 3_600_000; await tick();
	assert.equal(notices.length, 1);
	assert.ok(notices[0]!.startsWith("wA: "));
	await t.test("the tower can pass the command on without a shell", () => assert.match(notices[0]!, /ask the boss or a main/i));
	const args = ["return", "--item", item.id, "--claim", String(n)], confirm = "--nothing-running-in";
	assert.ok(notices[0]!.includes(`pool ${args.join(" ")} ${confirm} ${pane}`));
	if (outcome === "partial") {
		f.server.rows.clear();
		const gate = listGate(dir);
		await gate.optional(async () => { throw new HerdrError("timeout", "hung"); }, () => Number.MAX_SAFE_INTEGER);
		await tick(); gate.responsive();
		await restart().tick([], []); assert.equal(findItem(dir, item.id)?.item.state, "open"); return;
	}
	const giveBack = (...flags: string[]) => runPool([...args, ...flags], { stateDir: dir, now: () => now, live: [], out() {}, err() {} });
	assert.notEqual(giveBack(), 0); assert.notEqual(giveBack(confirm, "core:other"), 0);
	assert.notEqual(giveBack(confirm, pane, "--claim", String(n + 1)), 0);
	if (outcome === "timeout") updateItem(dir, key, item.id, n, x => ({ ...x, claim: { ...x.claim!, imported: now } }));
	const release = (sessions = env.sessions) => cli(["pool", ...args, confirm, pane], { stateDir: dir, env: {}, out() {}, err() {}, pruneSessions: sessions });
	updateItem(dir, key, item.id, n, x => ({ ...x, claim: { ...x.claim!, opening: Date.now() - 1 } }));
	assert.equal(await release(async () => { throw new Error("broker unavailable"); }), 1);
	f.sessions.push({ id: held.claim!.by });
	assert.equal(await release(), 1); assert.equal(findItem(dir, item.id)?.item.state, "claimed");
	f.sessions.length = 0;
	assert.equal(await release(), outcome === "timeout" ? 1 : 0);
	assert.equal(findItem(dir, item.id)?.item.state, outcome === "timeout" ? "claimed" : "open");
});
