import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createControl } from "../src/control.ts";
import { postServer, type GuiRecord } from "../src/handover.ts";
import { lineOf } from "../src/lines.ts";
import { verdictOf } from "../src/operateroutes.ts";
import { runTurn } from "../src/server/turncli.ts";
import { SESSION_PID } from "../src/turnmark.ts";
import { StubClient } from "./intercom-fakes.ts";
import { firstSnapshot } from "./gui-snapshot.ts";
import { ServerWorld, sleep, until } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";

// The sb server's look at the resource lines, in a running server: on the tick it has for Herdr, over its own intercom connection. What it says, and when, is in tests/linewatch.test.ts.

test("a running server wakes the session whose turn came, under kind=line_notice, once, also across a restart of the server; the baton passed while it was down", async (t) => {
	const sw = new ServerWorld();
	t.after(() => sw.close());
	const client = () => Object.assign(new StubClient(), { deliver: { delivered: true, delivery: "socket_delivered" as const }, sessions: [{ id: "A", name: "a-main", pid: process.pid }, { id: "B", name: "b-main", pid: process.pid }] }), first = client();
	const cli = (session: string) => async (...argv: string[]) => { const out: string[] = []; await runTurn(argv, { stateDir: sw.stateDir, cwd: sw.stateDir, env: { ...sw.env, PI_INTERCOM_SESSION_ID: session, [SESSION_PID]: String(process.pid) }, out: (x) => void out.push(x), err: (x) => void out.push(x) }); return out.join(""); }, a = cli("A"), b = cli("B");
	const turns = (c: StubClient) => c.sent.filter((m) => m.text.includes("kind=line_notice")), JOIN = ["join", "--line", "box2", "--est", "10-20m", "--what"];
	const run = await sw.start({ client: first });
	await until(() => run.handle, "the server");
	await a(...JOIN, "uat");
	await a("start");
	await b(...JOIN, "smoke");
	await sleep(200);
	assert.deepEqual(turns(first), [], "waiting is no news, and the one that joined a free line was told by its own call");
	await a("end");
	await until(() => turns(first).length, "the wake");
	assert.equal(turns(first)[0]!.to, "B");
	assert.match(turns(first)[0]!.text, /^\[straw net from="straw boss" [^\]]*kind=line_notice [^\]]*\] sb: your turn on box2 is here: «smoke»[^]*cli\.\w+'? turn start [0-9a-f]{8}`/);
	assert.equal(turns(first)[0]!.noWake, undefined);
	await until(() => lineOf(sw.stateDir, "box2", {}).look().holders[0]?.entry?.told, "the mark");
	await run.handle.shutdown(0);
	await b("start");
	await a(...JOIN, "uat again");
	await b("end");
	assert.match(await a("start"), /«uat again» has the turn on box2/, "with no server at all");
	await b(...JOIN, "last");
	const second = client();
	await sw.start({ client: second });
	await sleep(200);
	assert.deepEqual([turns(first).length, turns(second).length], [1, 0]);
	await a("end");
	await until(() => turns(second).length, "the wake of the new server");
	assert.equal(turns(second)[0]!.to, "B");
});

test("the page's snapshot carries the lines from the server's reading, an act from the page shows in it at once, and the place stands on the session's pane", async (t) => {
	const w = new TowerWorld();
	t.after(() => w.close());
	const client = Object.assign(new StubClient(), { deliver: { delivered: true, delivery: "socket_delivered" as const }, sessions: [{ id: "A", name: "a-main", pid: process.pid, herdrLocation: { paneId: "wA:p1", tabId: "wA:t1", workspace: { id: "wA" } } }, { id: "B", name: "b-main", pid: process.pid }] });
	w.herdr.panes.push({ pane_id: "wA:p1", tab_id: "wA:t1", workspace_id: "wA", tokens: {} } as never, { pane_id: "wA:p2", tab_id: "wA:t1", workspace_id: "wA", tokens: { sb_line: "box9 第 3 位" } } as never);
	w.env.LC_ALL = "zh_TW.UTF-8";
	const turn = (session: string, ...argv: string[]) => runTurn(argv, { stateDir: w.stateDir, cwd: w.stateDir, env: { ...w.env, PI_INTERCOM_SESSION_ID: session, [SESSION_PID]: String(process.pid) }, out: () => {}, err: () => {} }), JOIN = ["join", "--line", "box2", "--est", "10-20m", "--what"];
	await turn("A", ...JOIN, "uat");
	await turn("A", "start");
	await turn("B", ...JOIN, "smoke");
	await w.start({ intercom: async () => w.intercom(client) });
	await until(() => w.record()?.gui?.port, "the GUI");
	const token = (pane: string) => w.herdr.panes.find((p) => p.pane_id === pane)!.tokens?.sb_line;
	await until(() => token("wA:p1"), "the token");
	assert.deepEqual([token("wA:p1"), token("wA:p2")], ["使用 box2 中", undefined], "an earlier server's is gone");
	const shown = async () => (await firstSnapshot(w)).lines!, at = await shown();
	assert.deepEqual(at.lines.map((l) => [l.line, l.holders.map((h) => h.entry!.what), l.waiters.map((x) => x.entry.what)]), [["box2", ["uat"], ["smoke"]]]);
	assert.equal(typeof at.heavy!.inForce, "number");
	const gui = JSON.parse(readFileSync(join(w.slot.dir, "gui.json"), "utf8")) as GuiRecord, act = (op: string, body: object) => postServer(gui, `line/${op}`, { line: "box2", ...body }, 5000);
	assert.equal((await act("pause", { why: "maintenance" })).status, 200);
	assert.equal((await shown()).lines[0]!.pause!.why, "maintenance");
	assert.equal((await act("stop", { entry: at.lines[0]!.holders[0]!.entry!.id })).status, 200);
	assert.deepEqual((await shown()).lines[0]!.holders, []);
	assert.deepEqual([(await act("drop", { entry: "deadbeef" })).body.error, (await act("nothing", {})).status], ["changed", 404]);
	await until(() => client.sent.some((m) => m.text.includes("the boss took «uat»")), "the word to the session");
	await until(() => token("wA:p1") === undefined, "the token's end");
});

test("the acts on a line take the way of his other page actions: a paired phone of his may, a box's operate session may not, and a server with no lines says so", async () => {
	const got: unknown[] = [], base = { lookup: () => undefined, csrf: "x", canonical: () => undefined }, from = { remote: true, secure: true };
	const control = createControl({ ...base, line: async (op, json) => (got.push([op, json]), { status: 200, body: {} }) });
	assert.equal((await control.run(["line", "pause"], { line: "box2" }, from)).status, 200);
	assert.deepEqual(got, [["pause", { line: "box2" }]]);
	assert.equal((await control.run(["line", "pause", "x"], {}, from)).status, 404);
	assert.equal((await createControl(base).run(["line", "pause"], {}, from)).status, 503);
	assert.equal(verdictOf("POST", ["line", "pause"]), "refused");
});
