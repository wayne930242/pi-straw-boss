import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { World } from "./fakes.ts";
import { fakeCore } from "./fake-core.ts";
import { fixture } from "./core-contract.ts";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stripComments } from "./value-imports.ts";
import entry from "../src/index.ts";
import { serverEnv } from "../src/server/client.ts";
import { where } from "../src/where.ts";

const core = { SBCORE_ID: "session" };
const pane = { HERDR_PANE_ID: "p", HERDR_TAB_ID: "t", HERDR_WORKSPACE_ID: "w" };
const terminal = { TERM_PROGRAM: "Orca", ORCA_TERMINAL_HANDLE: "term_1", ORCA_WORKTREE_ID: "tree" };
const chat = { ORCA_STRUCTURED_SESSION: "1", ORCA_AGENT_SESSION_ID: "29582312-ccdb-4ac9-90ff-b7540b3d435b" };

test("Herdr wins over Orca, then core; a tab or workspace alone is not a pane", () => {
	for (const [env, kind] of [
		[{}, "none"], [{ HERDR_ENV: "0", HERDR_PANE_ID: "", SBCORE_ID: "" }, "none"],
		[{ HERDR_TAB_ID: "t", HERDR_WORKSPACE_ID: "w" }, "none"], [core, "core"],
		[pane, "herdr"], [{ ...core, ...terminal, ...pane }, "herdr"],
		[{ ...core, ...chat, HERDR_ENV: "1" }, "herdr"],
		[{ ...core, ...terminal, ORCA_TERMINAL_HANDLE: "--all" }, "core"],
	] as const) assert.equal(where(env).host.kind, kind, JSON.stringify(env));
	const at = where({ ...core, ...pane });
	assert.deepEqual([at.paneId, at.tabId, at.workspaceId, at.herdrEnv, at.coreId], ["p", "t", "w", false, "session"]);
	assert.equal(where({ HERDR_ENV: "1" }).herdrEnv, true);
});

test("all Orca contexts outrank core, including a chat that cannot launch", () => {
	for (const [signs, context] of [
		[terminal, { handle: "term_1", worktreeId: "tree" }],
		[chat, { sessionId: chat.ORCA_AGENT_SESSION_ID, cwd: process.cwd() }],
		[{ ORCA_STRUCTURED_SESSION: "1" }, { sessionId: undefined, cwd: process.cwd() }],
		[{ ...chat, TERM_PROGRAM: "other" }, { sessionId: undefined, cwd: process.cwd() }],
	] as const) {
		const host = where({ ...core, ...signs }).host;
		assert.deepEqual(host, process.platform === "win32" ? { kind: "core" } : { kind: "orca", context });
	}
});

test("a core id loads the pane factory without exporting a Herdr id", async () => {
	const saved = process.env, cwd = process.cwd(), commands: string[] = [];
	try {
		process.chdir(tmpdir());
		process.env = { ...core, HOME: saved.HOME, PI_CODING_AGENT_DIR: saved.PI_CODING_AGENT_DIR };
		await entry({ on() {}, registerTool() {}, registerFlag() {}, registerCommand: (name: string) => commands.push(name), registerMessageRenderer() {}, events: { on() {}, emit() {} } } as unknown as Parameters<typeof entry>[0]);
		assert.ok(commands.includes("boss")); assert.equal(process.env.HERDR_PANE_ID, undefined);
	} finally { process.env = saved; process.chdir(cwd); }
});
for (const working of [true, false]) test(`core restart waits for promotion without spending the notice, working=${working}`, async t => {
	const f = await fixture(t, fakeCore), world = new World(); t.after(() => world.stopAll());
	await f.core.request({ op: "open", id: "session", key: "s", cwd: f.cwd, argv: ["pi"], on_loss: "restore" });
	const row = f.server.rows.get("session")!; row.pid = process.pid; row.life.restored = working; row.life.losses = [1];
	const agent = world.agent({ id: "example", pane: "nowhere", outsideHerdr: true, env: { ...core, SBCORE_HOME: f.cwd }, deps: { server: null } });
	agent.terminalEditor(); agent.file = join(f.cwd, "first.jsonl");
	for (const reason of ["startup", "reload", "startup"]) await agent.fire("session_start", { reason });
	assert.equal(agent.sent.filter(m => m.customType === "sb_core_restored" && m.triggerTurn).length, 0);
	assert.equal(existsSync(join(world.stateDir, "core-notices")), false);
});

test("only the main labels its file on each core session change", async t => {
	const f = await fixture(t, fakeCore), world = new World();
	t.after(() => world.stopAll());
	await f.core.request({ op: "open", id: "session", key: "s", cwd: f.cwd, argv: ["pi"], labels: { group: "wA" } });
	const agent = world.agent({ id: "example", pane: "nowhere", outsideHerdr: true, env: { ...core, SBCORE_HOME: f.cwd }, deps: { server: null } });
	const row = f.server.rows.get("session")!;
	row.pid = process.pid; agent.terminalEditor();
	for (const reason of ["startup", "new", "switch"]) {
		agent.file = join(f.cwd, `${reason}.jsonl`); await agent.fire("session_start", { reason });
		assert.equal(row.labels.file, agent.file);
	}
});

for (const stop of ["confirm", "shutdown", "switch", "worker"]) test(`core file label retries stop on ${stop}`, async t => {
	const f = await fixture(t, fakeCore), world = new World(), writes: (string | null)[] = [];
	t.after(() => world.stopAll());
	await f.core.request({ op: "open", id: "session", key: "s", cwd: f.cwd, argv: ["pi"] });
	const row = f.server.rows.get("session")!; row.pid = process.pid;
	let lists = 0;
	const run = Object.assign(world.herdr.runFor("nowhere"), { core: { ...f.core,
		async list() {
			if (++lists === 1) throw new Error("core restarting");
			return { sessions: [row], pid: 1, adopting: 0 };
		},
		async request(q: Parameters<typeof f.core.request>[0]) {
			if (q.op !== "label") throw new Error("not a label");
			writes.push(q.set.file!);
			if (writes.length === 1) throw new Error("lost reply");
			return { ok: true };
		},
	} });
	const env = { ...core, SBCORE_HOME: f.cwd, ...(stop === "worker" && { PI_SUBAGENT_ID: "sub" }) };
	const agent = world.agent({ id: "example", pane: "nowhere", outsideHerdr: true, env, deps: { run, server: null } });
	agent.terminalEditor(); agent.file = "first.jsonl";
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const tick = async (ms: number) => { t.mock.timers.tick(ms); await new Promise<void>(resolve => setImmediate(resolve)); };
	await agent.fire("session_start", { reason: "startup" });
	if (stop === "worker") { t.mock.timers.reset(); assert.equal(lists, 0); return; }
	await tick(999); assert.equal(lists, 1); await tick(1); assert.deepEqual(writes, ["first.jsonl"]);
	if (stop === "shutdown") await agent.stop();
	if (stop === "switch") { agent.file = "second.jsonl"; await agent.fire("session_start", { reason: "switch" }); }
	await tick(1999); assert.equal(lists, stop === "switch" ? 3 : 2);
	await tick(1); await tick(60_000);
	assert.deepEqual(writes, stop === "shutdown" ? ["first.jsonl"] : ["first.jsonl", stop === "switch" ? "second.jsonl" : "first.jsonl"]);
	t.mock.timers.reset();
});

for (const next of ["shutdown", "switch"]) test(`a label in flight during ${next} only blocks a new write`, async t => {
	const f = await fixture(t, fakeCore), world = new World(), writes: unknown[] = [];
	t.after(() => world.stopAll());
	await f.core.request({ op: "open", id: "session", key: "s", cwd: f.cwd, argv: ["pi"] });
	const row = f.server.rows.get("session")!; row.pid = process.pid;
	const sent = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
	const run = Object.assign(world.herdr.runFor("nowhere"), { core: { ...f.core,
		async list() { return { sessions: [row], pid: 1, adopting: 0 }; },
		async request(q: Parameters<typeof f.core.request>[0]) {
			if (q.op !== "label") throw new Error("not a label");
			if (q.set.file === "first") { sent.resolve(); await release.promise; }
			writes.push(q.set.file); return { ok: true };
		},
	} });
	const agent = world.agent({ id: "example", pane: "nowhere", outsideHerdr: true, env: core, deps: { run, server: null } });
	agent.terminalEditor(); agent.file = "first";
	const first = agent.fire("session_start", { reason: "startup" }); await sent.promise;
	agent.file = "second";
	let done = false;
	const second = (next === "shutdown" ? agent.stop() : agent.fire("session_start", { reason: "switch" })).then(() => { done = true; });
	await new Promise<void>(resolve => setImmediate(resolve));
	const early = done; release.resolve(); await Promise.all([first, second]);
	assert.equal(early, next === "shutdown");
	assert.deepEqual(writes, next === "shutdown" ? ["first"] : ["first", "second"]);
});

for (const mode of ["print", "tui"]) test(`a nested ${mode} pi cannot replace or clear the core owner's file`, async t => {
	const f = await fixture(t, fakeCore), world = new World();
	t.after(() => world.stopAll());
	await f.core.request({ op: "open", id: "session", key: "s", cwd: f.cwd, argv: ["pi"], labels: { group: "wA", file: "owner.jsonl" } });
	const row = f.server.rows.get("session")!;
	row.pid = mode === "print" ? process.pid : process.pid + 1;
	const nested = world.agent({ id: "nested", pane: "nowhere", outsideHerdr: true, env: { ...core, SBCORE_HOME: f.cwd }, deps: { server: null } });
	Object.assign((nested as unknown as { ctx: object }).ctx, { mode });
	for (const file of [join(f.cwd, "nested.jsonl"), undefined]) {
		nested.file = file; await nested.fire("session_start", { reason: "startup" });
		assert.equal(row.labels.file, "owner.jsonl");
	}
});

test("the detached server keeps routing, not the starter's pane or core identity", () => {
	const routing = { HERDR_ENV: "1", HERDR_SOCKET_PATH: "/socket", SBCORE_HOME: "/home" };
	assert.deepEqual(serverEnv({ ...core, ...pane, ...routing }), routing);
});

test("only where reads process location in src", () => {
	const src = fileURLToPath(new URL("../src/", import.meta.url)), hits: string[] = [];
	for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
		if (file === "where.ts" || !/\.[cm]?[jt]s$/.test(file)) continue;
		const code = stripComments(readFileSync(join(src, file), "utf8")).replace('"HERDR_PANE_ID not set"', '""');
		if (/\b(?:HERDR_(?:PANE_ID|ENV|TAB_ID|WORKSPACE_ID)|SBCORE_ID)\b/.test(code)) hits.push(file);
	}
	assert.deepEqual(hits, []);
});
