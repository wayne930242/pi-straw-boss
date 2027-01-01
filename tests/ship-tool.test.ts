import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { HERE, startedAs } from "../src/ship/events.ts";
import { registerShipTab } from "../src/shiptool.ts";
import { World } from "./fakes.ts";

// The `ship` tool of a session and `/boss ship` (docs/specs/2027-01-01-ship-registry.md, "The tool"): what a session sends to the server, and who may. What the server does with it: tests/ship-ready.test.ts.

let world = new World();
afterEach(async () => { await world.stopAll(); world = new World(); });
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text).join("");
/** A world whose server answers `ship` as told, and what it was asked. */
function listens(reply: Record<string, unknown> = { ok: true, text: "#1 waits to be joined", entry: "e1" }) {
	const asked: Record<string, unknown>[] = [];
	world.ask = async (request) => { if (request.cmd !== "ship") return { ok: false, error: "no server" }; asked.push(request); return reply as never; };
	return asked;
}
async function main(over: object = {}) {
	const m = world.agent({ id: "main-1", pane: "wA:p1", tab: "wA:t1", ...over });
	await m.start();
	await m.promote();
	await m.run();
	return m;
}

test("a main ships without arguments: it sends its folder and its todos in progress, and its role from its own record", async () => {
	const asked = listens(), m = await main({ entries: [{ customType: "pi-todo-ledger", data: {} }] }), tool = m.tools.get("ship")!;
	assert.ok(tool.description.length + JSON.stringify(tool.parameters).length <= 900, "what a main receives of it");
	assert.equal((tool as { exposure?: string }).exposure, "deferred", "found by search");
	assert.equal(textOf(await m.tool("ship", {})), "#1 waits to be joined");
	assert.deepEqual([asked[0]!.do, asked[0]!.role, asked[0]!.session, asked[0]!.workspace, Array.isArray(asked[0]!.todos)], ["ready", "main", "main-1", "wA", true]);
	await m.tool("ship", { do: "list", role: "boss", session: "main-9" });
	assert.deepEqual([asked[1]!.role, asked[1]!.session, asked[1]!.todos], ["main", "main-1", undefined], "no argument names who it is");
});

test("a refusal comes as the tool's error, and a server that is silent is no proof of anything", async () => {
	listens({ ok: false, error: "Not committed: a.txt. Commit or stash them, then call ship again." });
	const m = await main();
	await assert.rejects(m.tool("ship", {}), /Not committed: a\.txt/);
	world.ask = async () => undefined as never;
	await assert.rejects(m.tool("ship", {}), /does not answer\. Call ship again in a minute/);
});

test("a chatter does not ship, and a tower only lists and starts a stopped lane again", async () => {
	const asked = listens(), tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	await main(); // a tab's only member would be made its main
	const chat = world.agent({ id: "chat-1", pane: "wA:p2", tab: "wA:t1" });
	await tower.start();
	await chat.start();
	await assert.rejects(chat.tool("ship", {}), /Only a tab's main or a tower ships/);
	await assert.rejects(tower.tool("ship", {}), /list and go/);
	await assert.rejects(tower.tool("ship", { do: "withdraw" }), /list and go/);
	assert.equal(asked.length, 0);
	await tower.tool("ship", { do: "go" });
	assert.deepEqual([asked[0]!.do, asked[0]!.role], ["go", "tower"]);
});

test("a reviewer child has one verb, and a worker child has no ship", async () => {
	const child = async (id: string, agent: string) => { const c = world.agent({ id, pane: `wA:p${id}`, tab: "wA:t1", env: { PI_SUBAGENT_ID: `run-${id}`, PI_SUBAGENT_AGENT: agent, PI_SUBAGENT_SESSION: "/s/x.jsonl", PI_SUBAGENT_ACTIVITY_FILE: "/s/artifacts/a/subagent-activity/x.json" } }); await c.start(); return c; };
	const reviewer = await child("3", "reviewer"), worker = await child("4", "worker");
	assert.equal(worker.tools.has("ship"), false);
	const schema = reviewer.tools.get("ship")!.parameters as { properties: { do: { enum: string[] } }; required: string[] };
	assert.deepEqual([schema.properties.do.enum, schema.required], [["verdict"], ["do", "head", "ok"]]);
});

test("/boss ship is his own act: on, off, hold and go carry it, and a time that does not read is said", async () => {
	const asked = listens({ ok: true, text: "web is on" }), m = await main({ ui: true }), last = () => m.notices.at(-1)!.text;
	await m.command("ship");
	await m.command("ship on");
	await m.command("ship hold lane until 14:00");
	await m.command("ship go lane");
	await m.command("ship off");
	assert.deepEqual(asked.map((r) => [r.do, r.role, r.on, r.until]), [["list", "boss", undefined, undefined], ["on", "boss", undefined, undefined], ["hold", "boss", "lane", "14:00"], ["go", "boss", "lane", undefined], ["off", "boss", undefined, undefined]]);
	assert.equal(last(), "web is on");
	for (const line of ["ship hold", "ship dance", "ship hold until 14:00"]) { await m.command(line); assert.match(last(), /\/boss ship/, line); }
	assert.equal(asked.length, 5);
});

test("a tab of the list has its own verbs, says by file that it lives, and calls with the session it is in", async () => {
	const run = mkdtempSync(join(tmpdir(), "ship-run-")), here = join(run, HERE), asked: Record<string, unknown>[] = [], verbs: string[][] = [];
	for (const kind of ["read", "joiner", "deployer"] as const) {
		const on = new Map<string, () => void>(), tools: { parameters: unknown; execute(id: string, params: object, signal?: undefined, update?: undefined, ctx?: unknown): Promise<unknown> }[] = [];
		registerShipTab({ on: (event: string, f: () => void) => on.set(event, f), registerTool: (t: never) => tools.push(t) } as never, { PI_CODING_AGENT_DIR: run, SB_SHIP_TAB: run }, kind, async (request) => { asked.push(request as never); return { ok: true, text: "done" } as never; });
		verbs.push((tools[0]!.parameters as { properties: { do: { enum: string[] } } }).properties.do.enum);
		if (kind !== "read") continue;
		assert.equal(existsSync(here), false);
		on.get("session_start")!();
		assert.equal((JSON.parse(readFileSync(here, "utf8")) as { pid: number }).pid, process.pid);
		utimesSync(here, 1, 1);
		on.get("tool_call")!();
		assert.ok(statSync(here).mtimeMs > 1000, "each tool call touches it");
		await tools[0]!.execute("1", { do: "verdict", ok: true, role: "boss", session: "main-1" }, undefined, undefined, { cwd: "/w", sessionManager: { getSessionId: () => "ship-read-r0123456789ab" } });
	}
	assert.deepEqual(verbs, [["verdict"], ["gate", "back", "stop"], ["again", "blame", "hold"]]);
	assert.deepEqual([asked[0]!.role, asked[0]!.session, asked[0]!.cmd], ["tab", "ship-read-r0123456789ab", "ship"], "no argument names who it is");
});

test("only a pi that was started for a run of the list is one of its tabs", () => {
	assert.deepEqual(startedAs(["node", "pi", "--session-id", "ship-joiner-r0123456789ab", "x"]), { kind: "joiner", run: "r0123456789ab" });
	for (const argv of [["pi"], ["pi", "--session-id"], ["pi", "--session-id", "ship-guard-r0123456789ab"], ["pi", "ship-read-r0123456789ab"]]) assert.equal(startedAs(argv), undefined, argv.join(" "));
});
