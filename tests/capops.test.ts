import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { DEFAULT_POINTS, joinCaps, readBudget } from "../src/capacity.ts";
import type { HerdrRun, Pane, Session } from "../src/herdr.ts";
import { MAIN_CAP_HINT } from "../src/moments.ts";
import { armedLoop, mainFacts, tellCap } from "../src/server/capops.ts";
import { writeLine } from "./lines.ts";

// The server's side of the capacity watch (src/server/capops.ts): `capacity.budget`, the facts of the live mains, and where an event goes.

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => (dirs.push(mkdtempSync(join(tmpdir(), "psb-capops-"))), dirs.at(-1)!);

test("only this main's active unexpired loop holds stale", () => {
	const dir = tmp();
	for (const [status, expiresAt, want] of [["active", 101, true], ["paused", 101, false], ["active", 100, false]] as const) {
		writeFileSync(join(dir, "loops-main.json"), JSON.stringify({ nextId: 2, loops: [{ id: "1", status, expiresAt }] }));
		assert.equal(armedLoop(dir, "main", 100), want);
		assert.equal(armedLoop(dir, "other", 100), false);
	}
});

test("capacity.budget: a number of points over 0 and at most 1000; anything else is unset", () => {
	const d = tmp();
	assert.equal(readBudget(d), undefined, "no config.json");
	for (const [budget, want] of [[20, 20], [0.5, 0.5], [0, undefined], [-1, undefined], [1001, undefined], ["20", undefined], [null, undefined]] as const) {
		writeFileSync(join(d, "config.json"), JSON.stringify({ capacity: { budget } }));
		assert.equal(readBudget(d), want, String(budget));
	}
	writeFileSync(join(d, "config.json"), "{ not json");
	assert.equal(readBudget(d), undefined);
});

test("mainFacts: the live mains and trains with their duty, session file time and board entry time; towers and members are none", () => {
	const d = tmp(), board = join(d, "board");
	writeLine(board, "m1", { now: "x", items: [] }, 1000);
	const s = (id: string, p: string): Session => ({ id, name: `${id}-name`, status: "idle", herdrLocation: { status: "current", paneId: p, workspace: { id: "wA", label: "Alpha" }, tab: { id: `t-${id}`, label: "t" } } } as Session);
	const pane = (id: string, role: string, more: Partial<Pane> = {}): Pane => ({ pane_id: id, tab_id: "t", workspace_id: "wA", agent: "pi", agent_status: "idle", tokens: { sb_role: role }, ...more });
	const facts = mainFacts([s("m1", "p1"), s("st", "p2"), s("tr", "p3"), s("tw", "p4"), s("mb", "p5")], [pane("p1", "main", { agent_session: { value: "/s/m1.jsonl" } as never, agent_status: "working" }), pane("p2", "main", { tokens: { sb_role: "main", sb_duty: "standing" } }), pane("p3", "train"), pane("p4", "tower"), pane("p5", "member")], board, 5000, (file) => (file === "/s/m1.jsonl" ? 4000 : undefined), (id, pane) => pane === "p1" || id === "st");
	assert.deepEqual(facts.filter((m) => m.background).map((m) => m.session), ["m1", "st"], "pane monitor and session watch belong to their own mains");
	assert.deepEqual(facts.map((f) => [f.session, f.role, f.duty, f.fileMtime, f.entryUpdated, f.workers]), [["m1", "main", undefined, 4000, 1000, []], ["st", "main", "standing", undefined, undefined, []], ["tr", "train", undefined, undefined, undefined, []]]);
	assert.deepEqual(facts.map((f) => [f.session, f.paneStatus]), [["m1", "working"], ["st", "idle"], ["tr", "idle"]], "each main's Herdr pane state, which stale reads");
	const own = mainFacts([s("m1", "p1")], [pane("p1", "main", { agent_session: { value: "/s/m1.jsonl" } as never })], board, 5000, () => 4000, undefined, undefined, undefined, (file, mtime) => (file === "/s/m1.jsonl" && mtime === 4000 ? 3000 : undefined));
	assert.equal(own[0]!.worked, 3000, "its own last move in the file, which the stale verdict counts (r2-F003)");
});

test("a tab of the ship list counts a point in the device row, as a train does, and is nobody's main", () => {
	const session = (id: string): Session => ({ id, name: `ship · ${id}`, herdrLocation: { status: "current", paneId: id, workspace: { id: "wA", label: "Alpha" }, tab: { id: `t-${id}`, label: "t" } } } as Session), now = 5000;
	const facts = mainFacts([session("ship-read-r0123456789ab"), session("ship-deployer-r0123456789ac"), session("ship-read-else"), session("else")], [], join(tmp(), "board"), now, () => undefined);
	assert.deepEqual(facts.map((f) => [f.session, f.role, f.workspace]), [["ship-read-r0123456789ab", "train", "wA"], ["ship-deployer-r0123456789ac", "train", "wA"]]);
	const row = joinCaps({ mains: facts, caps: [], load1: 1, cores: 8, unattended: false, now });
	assert.deepEqual([row.points, row.mains], [2 * DEFAULT_POINTS, []]);
});

test("mainFacts: every running subagent of a main is a worker, not only the first 8 a dashboard shows", () => {
	const d = tmp(), sessions = join(d, "sessions"), parent = "2026-11-24T00-00-00-000Z_main-many", artifacts = join(sessions, "artifacts", "main-many");
	mkdirSync(join(artifacts, "subagent-activity"), { recursive: true });
	mkdirSync(join(artifacts, "subagent-scripts"), { recursive: true });
	for (let i = 0; i < 10; i++) {
		writeFileSync(join(artifacts, "subagent-activity", `kid-${i}.json`), JSON.stringify({ phase: "active" }));
		writeFileSync(join(artifacts, "subagent-scripts", `w${i}-kid-${i}.sh`), `#!/bin/bash\ncd '/x' && PI_SUBAGENT_NAME='w${i}' PI_SUBAGENT_AGENT='${i === 0 ? "writer" : "worker"}' pi\n`);
	}
	const s: Session = { id: "m1", name: "m1", status: "idle", herdrLocation: { status: "current", paneId: "p1", workspace: { id: "wA", label: "Alpha" }, tab: { id: "t1", label: "t" } } } as Session;
	const p: Pane = { pane_id: "p1", tab_id: "t1", workspace_id: "wA", agent: "pi", agent_status: "working", tokens: { sb_role: "main" }, agent_session: { value: join(sessions, `${parent}.jsonl`) } as never };
	const kids = Array.from({ length: 10 }, (_, i): Pane => ({ pane_id: `k${i}`, tab_id: "t2", workspace_id: "wA", agent: "pi", agent_status: "working", agent_session: { value: join(sessions, `2026-11-24T00-00-00-000Z_kid-${i}.jsonl`) } as never }));
	const [facts] = mainFacts([s], [p, ...kids], join(d, "board"), Date.now(), () => undefined);
	assert.equal(facts!.workers.length, 10);
	assert.deepEqual(facts!.writers, ["w0"]);
	const row = joinCaps({ mains: [facts!], caps: [], unattended: true, now: Date.now(), load1: 0, cores: 4 });
	assert.equal(row.points, 9.25);
	assert.equal(row.mains[0]!.units!.find(u => u.name === "w0")?.points, 0.25);
});

test("an event goes to the tower of the main's workspace and to the standing main; an ally device's to the head tower", async () => {
	const notices: [string, string, string][] = [], told: [string, string][] = [];
	const run: HerdrRun = async () => JSON.stringify({ result: { workspaces: [{ workspace_id: "w1", label: "one" }, { workspace_id: "w2", label: "two" }] } });
	const towers = { status: () => [{ workspace: "w1" }], head: { status: () => ({ workspace: "wH" }) }, runs: { notice: (ws: string, text: string, key: string) => (notices.push([ws, text, key]), true) } } as never;
	// `towerRuns.direct: false`: the tower gets its copy of a quota pause as before (the direct-on twin is below).
	const off = mkdtempSync(join(tmpdir(), "psb-capops-"));
	writeFileSync(join(off, "config.json"), JSON.stringify({ towerRuns: { direct: false } }));
	const o = { run, towers: () => towers, stateDir: off, tellSession: async (session: string, text: string) => (told.push([session, text]), "delivered") };
	assert.equal(await tellCap({ kind: "quota", key: "s-a", text: "capacity quota · main \"api\"", subject: "s-a", workspace: "w1", standing: "s-st" }, o, 7), true);
	assert.deepEqual(notices, [["w1", "capacity quota · main \"api\"", "capacity:quota:s-a:7"]]);
	assert.deepEqual(told, [["s-st", "capacity quota · main \"api\""]]);
	assert.equal(await tellCap({ kind: "silent", key: "t:d1", text: "silent" }, o, 8), true);
	assert.deepEqual(notices[1]!.slice(0, 1), ["wH"], "no workspace: the head tower");
	assert.equal(await tellCap({ kind: "stale", key: "s-b", text: "x", workspace: "w2" }, { ...o, towers: () => undefined }, 9), false, "no tower service and no standing main: nobody took it");
});

test("a quota pause and its resume go to the standing main and the device's holding main, and to a tower only when nobody took them: it needs nothing of the tower until it resumes (docs/specs/2026-12-02-tower-direct.md, 3.4; RV-F001)", async () => {
	const notices: string[] = [], told: [string, string][] = [];
	const run: HerdrRun = async () => JSON.stringify({ result: { workspaces: [{ workspace_id: "w1", label: "one" }] } });
	const towers = { status: () => [{ workspace: "w1" }], head: { status: () => ({ workspace: "wH" }) }, runs: { notice: (_ws: string, text: string) => (notices.push(text), true) } } as never;
	const on = mkdtempSync(join(tmpdir(), "psb-capops-"));
	const o = { run, towers: () => towers, stateDir: on, tellSession: async (session: string, text: string) => (told.push([session, text]), "delivered") };
	assert.equal(await tellCap({ kind: "quota", key: "s-a", text: "capacity quota · main \"api\"", subject: "s-a", workspace: "w1", standing: "s-st" }, o, 7), true);
	assert.equal(await tellCap({ kind: "resumed", key: "s-a", text: "capacity quota resumed · main \"api\"", subject: "s-a", workspace: "w1", standing: "s-st" }, o, 8), true);
	assert.equal(await tellCap({ kind: "quota", key: "t:d1:e1", text: "capacity quota · main \"box\"", main: "s-hold", mainText: "q" }, o, 9), true);
	assert.deepEqual(notices, [], "no tower copy");
	assert.deepEqual(told.map(([s]) => s), ["s-st", "s-st", "s-hold"]);
	// RV-F001: the tower wakes only when nobody is found. A quota with no standing or holding main to tell, or none that took it, goes to the tower as before (box 2's mains ran out for 3 hours and nobody here heard).
	assert.equal(await tellCap({ kind: "quota", key: "s-b", text: "capacity quota · main \"web\"", subject: "s-b", workspace: "w1" }, o, 10), true, "nobody else reads it: the tower does");
	assert.deepEqual(notices, ["capacity quota · main \"web\""]);
	assert.equal(await tellCap({ kind: "quota", key: "t:d2:e2", text: "capacity quota · main \"box\"" }, o, 11), true, "an ally's quota with no standing or holding main: the head tower");
	const failing = { ...o, tellSession: async (session: string, text: string) => (told.push([session, text]), "failed") };
	assert.equal(await tellCap({ kind: "resumed", key: "s-c", text: "capacity quota resumed · main \"ops\"", subject: "s-c", workspace: "w1", standing: "s-st" }, failing, 12), true, "a standing main that did not take it: the tower does");
	assert.deepEqual(notices.slice(1), ["capacity quota · main \"box\"", "capacity quota resumed · main \"ops\""]);
});

test("an under or stale event also goes to its main's own session, once when that main is the standing main told", async () => {
	const told: [string, string][] = [];
	const run: HerdrRun = async () => JSON.stringify({ result: { workspaces: [] } });
	const o = { run, towers: () => undefined, tellSession: async (session: string, text: string) => (told.push([session, text]), session === "gone" ? "failed" : "queued") };
	assert.equal(await tellCap({ kind: "under", key: "s-a", text: "u", subject: "s-a", workspace: "w1", standing: "s-st", main: "s-a" }, o, 1), true);
	// The main's own copy carries the rule for the moment (docs/specs/2026-11-26-just-in-time-prompts.md), which main.md no longer holds.
	assert.deepEqual(told, [["s-st", "u"], ["s-a", `u${MAIN_CAP_HINT}`]]);
	assert.match(MAIN_CAP_HINT, /claim from the pool, dispatch your ready work, or say why not \(blocked, shared files, the boss\) in your todos/);
	assert.equal(await tellCap({ kind: "under", key: "s-st", text: "v", subject: "s-st", workspace: "w0", standing: "s-st", main: "s-st" }, o, 2), true);
	assert.deepEqual(told.slice(2), [["s-st", `v${MAIN_CAP_HINT}`]], "the standing main is told once, as the main whose work it is");
	assert.equal(await tellCap({ kind: "stale", key: "gone", text: "w", subject: "gone", workspace: "w2", main: "gone" }, o, 3), false, "the main alone did not take it");
});
