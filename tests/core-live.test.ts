import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { afterExit } from "../src/closing.ts";
import { balanceAfterClose, balanceTab, herdr } from "../src/balance.mjs";
import { HerdrError, panes, worldOf, type HerdrRun, type Session } from "../src/herdr.ts";
import { herdrExec, herdrExecAsync } from "../src/host/herdr/herdr-cli.ts";
import { createRescue } from "../src/host/rescue.ts";
import { opener } from "../src/opener.ts";
import { postItem, findItem } from "../src/pool/store.ts";
import { gatherDead } from "../src/revive.ts";
import { reviveMain } from "../src/reviver.ts";
import { recordPath } from "../src/roles.ts";
import { coreClient } from "../src/sbcore/client.ts";
import { routeCore } from "../src/sbcore/router.ts";
import { createLog } from "../src/server/log.ts";
import { createPoolWatch } from "../src/server/poolwatch.ts";
import { protectedSet } from "../src/server/procs.ts";
import { slotOf } from "../src/server/record.ts";
import { createDeadWatch } from "../src/server/deadwatch.ts";
import { createStanding } from "../src/server/standing.ts";
import { pruneState } from "../src/server/stateprune.ts";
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
	const base: HerdrRun = async args => {
		calls.push(args);
		if (args[1] !== "list") throw new Error(`unexpected Herdr ${args[1]}`);
		return JSON.stringify({ result: { workspaces: [{ workspace_id: "wA", label: "A" }], tabs: [], panes: [{ pane_id: "p1", tab_id: "t1" }] } });
	};
	const router = routeCore({ run: base, call: fail, api: fail, events: () => () => {} }, client);
	const env = { run: router.run as HerdrRun, stateDir: dir, sessionsRoot: root, sessions: async () => sessions, sleep: async () => {},
		workspaceId: "wA", cwd: dir, tower: () => ({ id: "tower", name: "tower" }), send: async () => ({ status: "sent" }) };
	const look = async () => (await gatherDead({ ...env, root, now: Date.now() }))[0]!.verdict.state;
	const revive = () => reviveMain(env, { session, reason: "resume" });
	const rescue = () => createRescue({ ...env, file: () => undefined, now: Date.now, active: () => true, tracked: () => new Set(), tell: () => {} }).call({ sessionPath: file });
	const protect = () => protectedSet([], { ...env, self: 10, agentDir: dir });
	return { dir, env, row, file, calls, sessions, server, look, revive, rescue, protect };
}

for (const state of ["lost", "starting", "running", "unknown"] as const) test(`${state}: old file never opens another pi`, async t => {
	const f = await fixture(t); f.row.state = state; delete f.row.labels.file;
	assert.equal(await f.look(), state === "running" ? "live" : "restoring");
	await assert.rejects(f.revive(), /live|restoring/);
	assert.ok(f.calls.every(c => c[1] === "list"));
});
for (const reading of ["partial", "stale", "never"]) test(`${reading}: no death, prune, reap, prompt or rescue`, async t => {
	const f = await fixture(t), { env, dir } = f;
	f.row.state = "stuck";
	if (reading === "partial") await f.server.silence(f.row);
	else { if (reading === "stale") await f.look(); await f.server.away(); }
	const report = await pruneState({ slot: slotOf(dir, {}), env: {}, now: Date.now, panes: () => panes(env.run), workspaces: async () => [], sessions: env.sessions });
	let looks = 0;
	const standing = createStanding({ ...env, world: worldOf(env.run), api: fail, now: Date.now, command: () => "cmd", log: createLog(join(dir, "log")) });
	standing.attach({ workspace: "wA", pane: () => "p1", label: () => "A", live: () => { looks++; return true; }, status: () => undefined });
	await standing.tick(); await standing.stop();
	assert.deepEqual([await f.look(), !!report.skipped.roles, await f.protect().then(() => false, () => true), looks, !!(await f.rescue())], ["restoring", true, true, 0, true]);
	await assert.rejects(f.revive(), /restoring/);
});
test("standing discards its second read when core turns partial", async t => {
	const { env, dir, row, server } = await fixture(t);
	let count = 0, writes = 0;
	const standing = createStanding({ ...env, world: async () => {
		if (++count === 2) await server.silence(row);
		return worldOf(env.run)();
	}, run: async () => { writes++; return ""; }, readProcesses: async () => ({ shell_pid: 22, foreground_processes: [{ name: "sh", pid: 22 }] }),
		api: fail, now: Date.now, command: () => "cmd", log: createLog(join(dir, "log")) });
	standing.attach({ workspace: "wA", pane: () => "p1", label: () => "A", live: () => true, status: () => undefined }, true);
	await standing.tick(); await standing.stop();
	assert.deepEqual([count, writes], [2, 0]);
});
test("standing never adopts core, even with a fresh list", async t => {
	const { env, dir } = await fixture(t);
	const standing = createStanding({ ...env, world: worldOf(env.run), api: fail, now: Date.now, command: () => "cmd", log: createLog(join(dir, "log")) });
	standing.attach({ workspace: "wA", pane: () => pane, label: () => "A", live: () => true, status: () => undefined });
	assert.equal(standing.here("wA"), undefined); await standing.stop();
});
test("core, holder and shell trees survive reap", async t => {
	const f = await fixture(t); f.row.argv = ["/bin/sh"];
	f.sessions.push({ id: session });
	const protectedTrees = (await f.protect()).filter(p => p.tree).map(p => p.pid);
	assert.deepEqual([1, f.row.pid, f.row.holder].map(p => protectedTrees.includes(p)), [true, true, true]);
});
test("broker protects a live worker without a fresh marker", async t => {
	const f = await fixture(t); f.row.argv = ["/bin/sh"];
	f.sessions.push({ id: session });
	assert.equal((await f.rescue())?.block, true);
});
test("lost and partial looks never confirm a stuck death; Herdr recovery does not delay core", async t => {
	const f = await fixture(t), notices: string[] = [];
	let now = Date.now();
	const watch = createDeadWatch({ ...f.env, root: f.env.sessionsRoot, recovering: () => true, now: () => now,
		workspaces: async () => [{ workspace: "wA", label: "A" }], notice: (_, text) => !!notices.push(text), log: () => {} });
	f.row.state = "lost"; await watch.sweep(); now += 61_000;
	f.row.state = "stuck"; const back = await f.server.silence(f.row);
	await watch.sweep(); now += 61_000; await back(); await watch.sweep();
	assert.equal(notices.length, 0); now += 61_000; await watch.sweep(); await watch.sweep();
	assert.equal(notices.length, 1); assert.match(notices[0]!, /in place/); assert.doesNotMatch(notices[0]!, /new tab/);
});
test("stuck restores once on the same pane, never creating a tab", async t => {
	const f = await fixture(t); f.row.state = "stuck";
	f.env.sleep = async () => {
		const row = f.server.rows.get(id)!;
		if (row.state === "running") {
			row.labels["token:sb_role"] = `${id}:${row.pid}:${row.started}\nmain`;
			f.sessions.push({ id: session, herdrLocation: { status: "current", paneId: pane } });
		}
	};
	assert.equal((await f.revive()).pane, pane);
	assert.equal(f.server.opened.length, 1); assert.ok(f.calls.every(c => c[1] === "list"));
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
test("restore not_sent never falls back to Herdr or ends the original", async t => {
	const f = await fixture(t); f.row.state = "stuck";
	const run = f.env.run;
	f.env.run = async args => { if (args[1] === "restore") throw new HerdrError("not_sent", "not_sent"); return run(args); };
	await assert.rejects(f.revive(), /not_sent/); assert.ok(f.calls.every(c => c[1] === "list"));
	assert.equal(f.server.rows.get(id)?.state, "stuck");
});
test("resume id on a different core pane also wins, even with --agent-dir", async t => {
	const f = await fixture(t); f.row.state = "stuck";
	f.server.rows.set("other", { ...f.row, id: "other", labels: {}, state: "starting" });
	assert.equal(await f.look(), "live");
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
	await assert.rejects(open({ sender: "tower", request: "do", pool: item.id }), outcome === "timeout" ? /close timed out/ : /unknown/);
	if (outcome !== "absent") assert.equal(findItem(dir, item.id)?.item.claim?.corePane, pane, "the lease remembers which core pane to check");
	assert.deepEqual([tried, checked, closed, findItem(dir, item.id)?.item.state], [true, outcome !== "timeout", outcome === "timeout" ? 1 : 0, outcome === "absent" ? "open" : "claimed"]);
	if (outcome !== "partial") return;
	writeFileSync(join(dir, "config.json"), JSON.stringify({ core: { home: dir } }));
	const yes = async () => true, watch = createPoolWatch({ stateDir: dir, now: () => Date.now() + 3_600_000,
		log() {}, tell: yes, tellHead: yes, tellTower: yes, live: () => new Set(), cwdOf: () => dir });
	const back = await f.server.silence(f.row);
	await watch.tick([], []); assert.equal(findItem(dir, item.id)?.item.state, "claimed");
	await back(); await watch.tick([], []); assert.equal(findItem(dir, item.id)?.item.state, "claimed");
	f.server.rows.clear(); await watch.tick([], []); assert.equal(findItem(dir, item.id)?.item.state, "open");
});
