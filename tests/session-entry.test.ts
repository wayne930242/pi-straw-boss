import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import entry from "../src/index.ts";
import { createStrawBoss } from "../src/panefull.ts";
import { PACKAGE, packageRoot } from "../src/server/version.ts";
import { World } from "./fakes.ts";

process.chdir(tmpdir()); // the entry and the opener take the folder pi started in: not this checkout, whose main checkout may have an apps.json

// Only record factory registration here. The real lifecycles in fakes.ts use the synchronous entry with injected Herdr and intercom.
function record() {
	const order: string[] = [];
	const add = (what: string) => (key: string) => { order.push(`${what}:${key}`); return () => {}; };
	const api = {
		on: add("handler"), registerTool: ({ name }: { name: string }) => add("tool")(name), registerFlag: add("flag"),
		registerCommand: add("command"), registerMessageRenderer: add("renderer"), events: { on: add("subscribe"), emit: add("emit") },
	} as unknown as ExtensionAPI;
	return { api, order };
}

test("the shipped entry registers the same handlers, tools, commands and bus hooks in order before pi dispatches events", async () => {
	const keys = ["HERDR_PANE_ID", "PI_SUBAGENT_ID", "STRAW_BOSS_RUN_NONCE", "STRAW_BOSS_ROLE"];
	const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
	const set = (values: NodeJS.ProcessEnv) => {
		for (const key of keys) if (values[key] === undefined) delete process.env[key]; else process.env[key] = values[key];
	};
	try {
		const pane = { HERDR_PANE_ID: "p" }, child = { PI_SUBAGENT_ID: "c" }, run = { STRAW_BOSS_RUN_NONCE: "r" };
		for (const env of [{}, pane, child, { ...pane, ...child }, { ...pane, STRAW_BOSS_ROLE: "main" }, { ...pane, STRAW_BOSS_ROLE: "tower" }, { ...pane, STRAW_BOSS_ROLE: "train" }, run, { ...run, ...child }]) {
			set(env);
			const expected = record(), actual = record();
			createStrawBoss()(expected.api);
			await entry(actual.api);
			assert.deepEqual(actual.order, expected.order, JSON.stringify(env));
		}
	} finally { set(saved); }
});

test("promotion after an install uses the already loaded session, with no new code from the replacement package", async t => {
	const world = new World();
	const a = world.agent({ id: "chatter", pane: "wA:p1", tab: "wA:t1" });
	await a.start();
	await a.run();
	const dir = new URL("../src/", import.meta.url).href, imports: string[] = [];
	// Replace the on-disk version and make even an attempted import of the new package observable.
	const original = fs.readFileSync, manifest = join(packageRoot(), "package.json");
	t.mock.method(fs, "readFileSync", (path: string, encoding: "utf8") => path === manifest ? JSON.stringify({ name: PACKAGE, version: "99.0.0" }) : original(path, encoding));
	syncBuiltinESMExports();
	const hook = registerHooks({ resolve(specifier, context, next) {
		const resolved = next(specifier, context);
		if (resolved.url.startsWith(dir) && resolved.url.endsWith(".ts")) imports.push(resolved.url);
		return resolved;
	} });
	try {
		await a.promote();
		await a.run();
		assert.equal(a.tokens.sb_role, "main");
		for (const name of ["boss_topic", "boss_fork", "call_peer", "sb_ward"]) assert.ok(a.active?.includes(name), name);
		assert.deepEqual(imports, []);
	} finally { hook.deregister(); t.mock.restoreAll(); syncBuiltinESMExports(); await world.stopAll(); }
});
