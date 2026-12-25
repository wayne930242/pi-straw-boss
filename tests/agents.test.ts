import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { nextOf, standsFor } from "../src/agentline.ts";
import { clearHeir, writeHeir } from "../src/carry.ts";
import { closeoutPath } from "../src/closeout.ts";
import type { Pane, Session, Workspace } from "../src/herdr.ts";
import { netSource } from "../src/net.ts";
import { recordPath, rolesDir } from "../src/roles.ts";
import { createAgents } from "../src/server/agents.ts";

// Which sessions are one agent (docs/specs/2026-12-24-ade.md §3): src/server/agents.ts over the role records and the heir marks, and what the net makes of it.

const DAY = 86_400_000;
function world(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "sb-agents-")), file = join(dir, "agents.json");
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(rolesDir(dir), { recursive: true });
	let now = Date.parse("2026-12-24T00:00:00Z");
	const session = (id: string) => `/s/2026_${id}.jsonl`;
	const w = {
		dir, file, lines: () => (JSON.parse(readFileSync(file, "utf8")) as { sessions: Record<string, { agent: string; step: number; from: string; seen: number }> }).sessions,
		pass: (ms: number) => void (now += ms),
		server: (primary = true, log?: (event: string, facts: Record<string, string>) => void) => createAgents({ stateDir: dir, primary, now: () => now, log }),
		/** The role record of a main, as roles.ts writes it; `to` is the session it handed over to. */
		role: (id: string, to?: string, more: object = {}) => writeFileSync(recordPath(dir, session(id)), JSON.stringify({ role: "main", pane: "p", tab: "t", workspace: "w", file: session(id), at: now, ...(to ? { handedOver: { at: now, to } } : {}), ...more })),
		forget: (id: string) => rmSync(recordPath(dir, session(id))),
	};
	return w;
}
const live = (...ids: string[]) => new Set(ids);

test("an agent keeps the id of its first session through a rotation, a handover after it, and a restart of the server", async (t) => {
	const w = world(t), a = w.server();
	w.role("s1");
	await a.look(live("s1"));
	assert.deepEqual([a.of("s1"), existsSync(w.file)], [{}, false], "a first session is its own agent, and there is nothing to write down");
	w.role("s1", "s2", { handedOver: { at: 1, to: "s2", rotated: true } });
	await a.look(live("s2"));
	assert.deepEqual([a.of("s2"), a.heir("s1")], [{ agent: "s1", step: 1, from: "s1" }, "s2"]);
	w.role("s2", "s3");
	await a.look(live("s3"));
	assert.deepEqual([a.of("s3"), a.heir("s1"), a.heir("s2")], [{ agent: "s1", step: 2, from: "s2" }, "s3", "s3"]);
	const again = w.server();
	await again.look(live("s3"));
	assert.deepEqual(again.of("s3"), { agent: "s1", step: 2, from: "s2" });
});

test("while a handover is under way both sessions are one agent by the heir mark alone, which is not written down: called off, the other session is an agent of its own again", async (t) => {
	const w = world(t), a = w.server();
	w.role("s1");
	writeHeir(w.dir, "s1", "s2", 1);
	await a.look(live("s1", "s2"));
	assert.deepEqual([a.of("s1"), a.of("s2"), existsSync(w.file)], [{}, { agent: "s1", step: 1, from: "s1" }, false]);
	clearHeir(w.dir, "s1");
	await a.look(live("s1", "s2"));
	assert.deepEqual([a.of("s2"), a.heir("s1")], [{}, undefined]);
});

test("a server that was down through two handovers finds the line", async (t) => {
	const w = world(t);
	await w.server().look(live("s1"));
	w.role("s1", "s2");
	w.role("s2", "s3");
	const a = w.server();
	await a.look(live("s1", "s3"));
	assert.deepEqual(a.of("s3"), { agent: "s1", step: 2, from: "s2" });
	assert.deepEqual(Object.keys(w.lines()).sort(), ["s2", "s3"]);
});

test("the id outlives the role records; without the file only the line they still tell is known", async (t) => {
	const w = world(t);
	w.role("s1", "s2");
	await w.server().look(live("s2"));
	w.forget("s1");
	w.role("s2", "s3");
	const a = w.server();
	await a.look(live("s3"));
	assert.equal(a.of("s3").agent, "s1");
	for (const lost of ["", '{"v":1,"sess', '{"v":2,"sessions":{}}', '{"v":1,"sessions":{"s3":{"agent":7}}}', '{"v":1,"sessions":{"s3":{"agent":"s1","from":"s2","seen":1}}}']) {
		writeFileSync(w.file, lost);
		const b = w.server();
		await b.look(live("s3"));
		assert.deepEqual(b.of("s3"), { agent: "s2", step: 1, from: "s2" }, lost);
	}
});

test("/new, a fork and an adoption leave no handover: another agent, never a wrong link; and records that name each other end", async (t) => {
	const w = world(t), a = w.server();
	w.role("s1", undefined, { ended: { at: 1, reason: "new" } });
	w.role("s2");
	const dead = "/s/2026_s1.jsonl", closeout = closeoutPath(w.dir, dead);
	mkdirSync(dirname(closeout), { recursive: true });
	writeFileSync(closeout, JSON.stringify({ v: 1, at: 1, main: { session: "s1", file: dead }, runs: [], taken: { how: "adopt", by: "s2" } }));
	await a.look(live("s2"));
	assert.deepEqual([a.of("s2"), a.heir("s1"), existsSync(w.file)], [{}, undefined, false]);
	w.role("x", "y");
	w.role("y", "x");
	await a.look(live("x", "y"));
	assert.equal(typeof a.of("x").agent, "string");
});

test("the file is written only on a change; a line goes 14 days after its session was last seen, a live one stays, and a clock turned back drops none", async (t) => {
	const w = world(t), a = w.server();
	w.role("s1", "s2");
	w.role("o1", "o2");
	await a.look(live("s2", "o2"));
	const ino = statSync(w.file).ino;
	w.pass(3_600_000);
	await a.look(live("s2"));
	assert.equal(statSync(w.file).ino, ino, "an hour later nothing changed");
	w.forget("o1");
	w.pass(-400 * DAY);
	await a.look(live("s2"));
	assert.deepEqual(Object.keys(w.lines()).sort(), ["o2", "s2"]);
	for (let day = 0; day < 16; day++) (w.pass(DAY), await a.look(live("s2")));
	assert.deepEqual(Object.keys(w.lines()), ["s2"]);
	assert.equal(a.of("s2").agent, "s1");
});

test("F9: a fork's record copies its parent's handover: a line that is written down stays, and with none there is no link rather than a wrong one", async (t) => {
	const w = world(t), a = w.server();
	w.role("s1", "s2");
	await a.look(live("s2"));
	w.role("fork", "s2");
	await a.look(live("s2", "fork"));
	assert.deepEqual([a.of("s2").agent, a.of("fork"), a.heir("fork")], ["s1", {}, undefined]);
	for (let i = 0; i < 8; i++) {
		const o = world(t), b = o.server();
		o.role(`s1${i}`, `s2${i}`);
		o.role(`fork${i}`, `s2${i}`);
		await b.look(live(`s2${i}`, `fork${i}`));
		assert.deepEqual(b.of(`s2${i}`), {});
	}
});

test("a predecessor learnt late takes the agent's whole line with it", async (t) => {
	const w = world(t), a = w.server();
	w.role("s2", "s3");
	await a.look(live("s3"));
	assert.deepEqual(a.of("s3"), { agent: "s2", step: 1, from: "s2" });
	w.role("s1", "s2");
	await a.look(live("s2", "s3"));
	assert.deepEqual([a.of("s2"), a.of("s3")], [{ agent: "s1", step: 1, from: "s1" }, { agent: "s1", step: 2, from: "s2" }]);
});

test("one rule for the server and the page: the furthest along the line, of two as far the later id in either order, and never one that stands no further", async (t) => {
	const s = (key: string, step: number, agent = "s1") => ({ key, step, agent }), at = { agent: "s1", step: 0 };
	assert.deepEqual([nextOf(at, [s("s2", 1), s("s3", 2), s("x9", 3, "x1")])?.key, nextOf(at, [s("s3", 1), s("s2", 1)])?.key, nextOf(at, [s("s2", 1), s("s3", 1)])?.key], ["s3", "s3", "s3"]);
	assert.deepEqual([nextOf({ agent: "s1", step: 2 }, [s("s1", 0), s("s2", 1), s("s4", 2)]), standsFor("s1", [s("s1", 0)])?.key], [undefined, "s1"]);
	const w = world(t), a = w.server();
	w.role("s1", "s2");
	await a.look(live("s1", "s2"));
	w.role("s2", "s3");
	await a.look(live("s1", "s2", "s3"));
	assert.equal(a.heir("s1"), "s3");
	await a.look(live("s1"));
	assert.equal(a.heir("s3"), undefined, "an agent does not go back");
});

test("another Herdr's server writes nothing, and a folder that takes no write is told once and tried again", async (t) => {
	const w = world(t), second = w.server(false), told: string[] = [];
	w.role("s1", "s2");
	await second.look(live("s2"));
	assert.deepEqual([second.of("s2").agent, existsSync(w.file)], ["s1", false]);
	mkdirSync(join(w.file, "in the way"), { recursive: true });
	const a = w.server(true, (_event, facts) => void told.push(facts.code!));
	await a.look(live("s2"));
	await a.look(live("s2"));
	assert.deepEqual([a.of("s2").agent, told], ["s1", ["agents"]]);
	rmSync(w.file, { recursive: true });
	await a.look(live("s2"));
	assert.deepEqual(Object.keys(w.lines()), ["s2"]);
});

test("the net: a unit carries its agent and the session before it, a moved pane changes neither, and one that handed over to another pane names its successor", async (t) => {
	const w = world(t);
	const at = (id: string, pane: string, ws = "wA") => ({ id, name: id, status: "idle", herdrLocation: { status: "current", paneId: pane, workspace: { id: ws, label: ws }, tab: { id: `${ws}:t`, label: "t" } } }) as Session;
	const pane = (id: string, ws = "wA") => ({ pane_id: id, tab_id: `${ws}:t`, workspace_id: ws, agent: "pi", tokens: { sb_role: "main" } }) as Pane;
	let sessions = [at("s1", "p1")], panes = [pane("p1")];
	const agents = w.server(), asked: string[] = [];
	const source = netSource({ run: async () => { throw new Error("the world supplies the panes"); }, sessions: async () => sessions, world: async () => ({ panes, tabs: [], workspaces: ["wA", "wB"].map((id) => ({ workspace_id: id, label: id })) }), agents: { ...agents, heir: (id) => (asked.push(id), agents.heir(id)) } });
	const units = async () => (await source.read()).bases.flatMap((b) => [...b.tabs.flatMap((x) => x.units), ...b.outside].map((u) => [b.id, u.key, u.agent, u.step, u.from]));
	assert.deepEqual(await units(), [["wA", "s1", undefined, undefined, undefined]]);
	w.role("s1", "s2");
	[sessions, panes] = [[at("s2", "p2")], [pane("p2")]];
	assert.deepEqual(await units(), [["wA", "s2", "s1", 1, "s1"]]);
	assert.deepEqual([source.lookup("s1")?.live, source.lookup("s1")?.successor], [false, "s2"], "in another pane");
	assert.equal(source.lookup("s2")?.live, true);
	assert.deepEqual([...new Set(asked)], ["s1"], "F14: only of a session that left");
	[sessions, panes] = [[at("s2", "p9", "wB")], [pane("p9", "wB")]];
	assert.deepEqual(await units(), [["wB", "s2", "s1", 1, "s1"]]);
	[sessions, panes] = [[at("s2", "p9", "wB"), at("m9", "p8", "wB")], [{ ...pane("p9", "wB"), tokens: {} }, pane("p8", "wB")]];
	const base = (await source.read()).bases.find((b) => b.id === "wB")!;
	assert.deepEqual(base.outside.map((u) => [u.key, u.agent]), [["s2", "s1"]], "a unit outside the net too");
});

test("T1: a wait card follows the agent that raised it: once its session left the net, the card names the live session of the agent, on the same tower and the head alike; with none it names nobody", async (t) => {
	const w = world(t), agents = w.server();
	const at = (id: string, pane: string, ws = "wA") => ({ id, name: id, status: "idle", herdrLocation: { status: "current", paneId: pane, workspace: { id: ws, label: ws }, tab: { id: `${ws}:t`, label: "t" } } }) as Session;
	const pane = (id: string, role: string, ws = "wA") => ({ pane_id: id, tab_id: `${ws}:t`, workspace_id: ws, agent: "pi", tokens: { sb_role: role } }) as Pane;
	const wait = (id: string, raiser: string) => ({ id, text: "Deploy?", at: "2026-12-24T00:00:00Z", card: { type: "action", lang: "en", happened: "It is built.", do: "Deploy it.", from: { id: raiser, name: "main", role: "main" } } });
	const service = (...bossWaits: object[]) => ({ state: "standing", queued: 0, allyRuns: [], notices: [], parked: [], queue: [], memory: { rev: 1, standing: 0, decisions: 0, waits: bossWaits.length, proposals: [], bossWaits } }) as never;
	const services = new Map([["wA", service(wait("W1", "s1"), wait("W2", "stranger"))], ["wH", service(wait("W3", "s1"))]]);
	const standing = [at("tw", "pt"), at("other", "po"), at("sb-head", "ph", "wH")], panes = [pane("pt", "tower"), pane("po", "main"), pane("ph", "head", "wH")];
	let sessions = [...standing, at("s1", "p1")], all = [...panes, pane("p1", "main")];
	const source = netSource({
		run: async () => { throw new Error("the world supplies the panes"); }, sessions: async () => sessions, agents, services: (ws) => services.get(ws),
		world: async () => ({ panes: all, tabs: [], workspaces: [{ workspace_id: "wA", label: "wA", tokens: { tower: "tw" } }, { workspace_id: "wH", label: "head", tokens: { sb_head: "sb-head" } }] as Workspace[] }),
		head: { key: "sb-head", asks: () => [], chapters: () => [], said: () => undefined, line: () => undefined },
	});
	const cards = async () => ((net) => [...net.bases.map((b) => b.tower), net.head].flatMap((x) => (x?.service?.memory?.bossWaits ?? []).map((b) => [x!.key, b.id, b.card?.from?.key, b.card?.from?.heir])))(await source.read());
	assert.deepEqual(await cards(), [["tw", "W1", "s1", undefined], ["tw", "W2", undefined, undefined], ["sb-head", "W3", "s1", undefined]]);
	w.role("s1", "s2");
	[sessions, all] = [[...standing, at("s2", "p2")], [...panes, pane("p2", "main")]];
	assert.deepEqual(await cards(), [["tw", "W1", "s2", true], ["tw", "W2", undefined, undefined], ["sb-head", "W3", "s2", true]]);
	assert.ok(!JSON.stringify((await source.read()).bases.map((b) => b.tower?.service)).includes("stranger"), "the id of a session that left stays in the server");
	[sessions, all] = [standing, panes];
	assert.deepEqual(await cards(), [["tw", "W1", undefined, undefined], ["tw", "W2", undefined, undefined], ["sb-head", "W3", undefined, undefined]]);
});
