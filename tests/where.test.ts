import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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
for (const child of [false, true]) test(`core session start labels its file, child=${child}`, async t => {
	const f = await fixture(t, fakeCore), world = new World();
	t.after(() => world.stopAll());
	await f.core.request({ op: "open", id: "session", key: "s", cwd: f.cwd, argv: ["pi"], labels: { group: "wA" } });
	const agent = world.agent({ id: "example", pane: "nowhere", outsideHerdr: true, env: { ...core, SBCORE_HOME: f.cwd, ...(child ? { PI_SUBAGENT_ID: "sub" } : {}) }, deps: { server: null } });
	agent.file = join(f.cwd, "a.jsonl"); await agent.fire("session_start", { reason: "startup" });
	assert.equal(f.server.rows.get("session")?.labels.file, agent.file);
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
