import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Socket } from "node:net";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { herdrRun, type HerdrCall } from "../src/herdr.ts";
import { hostSurfaceBinding } from "../src/host/host-surface.ts";
import { coreSettings } from "../src/sbcore/config.ts";
import { hostFor } from "../src/hostpick.ts";
import { stripComments } from "./value-imports.ts";

const empty = { panes: [], workspaces: [], tabs: [] };

test("without core settings even a core home does not wrap Herdr or open a socket", async t => {
	const connect = t.mock.method(Socket.prototype, "connect", () => assert.fail("unexpected socket"));
	const base = { run: async () => JSON.stringify({ result: empty }), call: async () => empty,
		api: async () => {}, events: () => () => {}, watch: () => () => {}, world: async () => empty };
	const options = { ...base, env: { SBCORE_HOME: "/unused" } };
	const host = hostFor(options);
	await host.run(["pane", "list"]); await host.world(); host.events(["pane.created"], () => {})();
	assert.equal(connect.mock.callCount(), 0);
	assert.deepEqual(host, base);
	// Positive control: a session in core must not inherit the Herdr-only transport.
	assert.equal(coreSettings(options), undefined);
	assert.deepEqual(coreSettings({ env: { ...options.env, SBCORE_ID: "abc" } }), { self: "abc", home: "/unused" });
});

test("the real run uses the process pane and the socket; the world is one snapshot", async () => {
	const saved = process.env, calls: unknown[] = [];
	const call: HerdrCall = async (method, params, ms) => {
		calls.push([method, params, ms]);
		return method === "session.snapshot" ? { snapshot: empty } : { pane: { pane_id: "p" } };
	};
	try {
		process.env = { ...saved, HERDR_PANE_ID: "p", SBCORE_ID: "session" };
		const host = hostFor({ call });
		assert.equal(hostFor("cli"), herdrRun);
		assert.deepEqual(JSON.parse(await host.run(["pane", "current"], 123)), { result: { pane: { pane_id: "p" } } });
		assert.deepEqual(await host.world(), empty);
		assert.deepEqual(calls, [["pane.current", { caller_pane_id: "p" }, 123], ["session.snapshot", {}, undefined]]);
	} finally { process.env = saved; }
});

test("an injected run answers even the listings, unless given a world", async () => {
	const commands: string[][] = [];
	const run = async (args: string[]) => (commands.push(args), JSON.stringify({ result: empty }));
	const call = async () => assert.fail("an injected run must not use the socket");
	const host = hostFor({ run, call });
	assert.equal(host.run, run);
	assert.deepEqual(await host.world("w"), empty);
	assert.deepEqual(commands, [["pane", "list"], ["workspace", "list"], ["tab", "list", "--workspace", "w"]]);
	const world = async () => empty;
	assert.equal(hostFor({ run, call, world }).world, world);
});

test("the worker binding still selects Orca over core, including for an invalid chat", () => {
	const saved = process.env;
	const provider = () => hostSurfaceBinding.createProvider({ backend: "legacy" }, { mode: "grouped", maxPerTab: 2, direction: "right" }, () => "/bin/bash");
	try {
		for (const signs of [
			{ TERM_PROGRAM: "Orca", ORCA_TERMINAL_HANDLE: "term_1", ORCA_WORKTREE_ID: "tree" },
			{ ORCA_STRUCTURED_SESSION: "1", ORCA_AGENT_SESSION_ID: "29582312-ccdb-4ac9-90ff-b7540b3d435b" },
			{ ORCA_STRUCTURED_SESSION: "1", TERM_PROGRAM: "other" },
		]) {
			process.env = { ...saved, SBCORE_ID: "session", ...signs };
			assert.equal(provider().name, process.platform === "win32" ? "herdr" : "orca");
			if (process.platform !== "win32") assert.equal(hostSurfaceBinding.markers?.(), undefined);
			process.env.HERDR_ENV = "1";
			assert.equal(provider().name, "herdr");
		}
	} finally { process.env = saved; provider(); }
});

test("hostpick alone assembles terminal access and worker providers", () => {
	const src = fileURLToPath(new URL("../src/", import.meta.url)), hits: string[] = [];
	for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
		if (["hostpick.ts", "herdr.ts", "server-watch.ts"].includes(file) || !/\.[cm]?[jt]s$/.test(file)) continue;
		const code = stripComments(readFileSync(join(src, file), "utf8"));
		const transport = /(?:\b(?:herdrRun|herdrCall|herdrApi|herdrWatch|herdrEvents|herdrWorld|socketRun)\b[^;]*?\bfrom|\*\s+as\s+\w+\s+from|\bimport\s*\()\s*["'][^"']*\/(?:herdr|server-watch)\.ts["']/;
		if (transport.test(code) || /\bnew\s+(?:HerdrSurfaceProvider|OrcaProvider)\b/.test(code)) hits.push(file);
	}
	assert.deepEqual(hits, []);
});
