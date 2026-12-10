import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { clean, cleanText, ENDED_MS, joinLocal } from "../src/board.ts";
import { writeLine } from "./lines.ts";
import { lineEntries } from "../src/boardline.ts";
import { type Agent, until, World } from "./fakes.ts";

// The work board's local half (docs/specs/2026-10-25-straw-link.md, Work board): the reader's rules, the lines in the capacity files (todo pool B1), expiry, and `board_read`.

let dir = "";
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "psb-board-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const T0 = 1_800_000_000_000, MIN = 60_000;
const textOf = (result: { content: { type: string; text?: string }[] }) => result.content.map((c) => c.text).join("");

test("the reader holds a file to the same rules by cutting: removal of control and format characters, folded whitespace, caps", () => {
	assert.equal(clean("a\x1b[3Gb\u202Ec\u200Bd\n e", 40), "a[3Gbcd e");
	for (const ch of ["\ufe0f", "\u034f", "\u{e0100}", "\u180b", "\u3164"]) assert.equal(clean(`a${ch}b`, 40), "ab", `U+${ch.codePointAt(0)!.toString(16)}`);
	assert.equal(clean("x".repeat(50), 40).length, 40);
	const cut = cleanText({ now: `${"y".repeat(130)}`, items: Array.from({ length: 10 }, (_, i) => ({ t: i === 0 ? "a\u202Eb" : "z".repeat(90), done: i % 2 === 0 })) });
	assert.equal(cut.now.length, 120);
	assert.equal(cut.items.length, 8);
	assert.equal(cut.items[0]!.t, "ab");
	assert.ok(cut.items.every((i) => i.t.length <= 80));
	assert.deepEqual(cleanText({ now: "a", items: [{ t: "ok", done: "yes" }, { t: 1, done: true }, null] }).items, [], "an item that fails the structure check is dropped");
});

test("a capacity file whose line fails the structure check has no line on the board, and a file that names another session is ignored (todo pool B1)", () => {
	const caps = join(dir, "capacity"), board = join(dir, "board"), base = { v: 1, doing: [], ready: [], open: 0, updated: T0 };
	const put = (name: string, body: unknown) => (mkdirSync(caps, { recursive: true }), writeFileSync(join(caps, name), typeof body === "string" ? body : JSON.stringify(body)));
	put("good.json", { ...base, session: "good", line: { at: T0, now: "ok", items: [] } });
	put("copy.json", { ...base, session: "other", line: { at: T0, now: "ok", items: [] } });
	put("noat.json", { ...base, session: "noat", line: { now: "ok", items: [] } });
	put("empty.json", { ...base, session: "empty", line: { at: T0, now: "\u202e", items: [] } });
	put("bare.json", { ...base, session: "bare" });
	put("junk.json", "{ not json");
	put("items.json", { ...base, session: "items", line: { at: T0, now: "ok", items: [{ t: 1, done: true }, { t: "kept", done: false }] } });
	assert.deepEqual(lineEntries(board, T0).map((e) => [e.session, e.items.length]).sort(), [["good", 0], ["items", 1]]);
	assert.deepEqual(lineEntries(join(dir, "missing", "board"), T0), []);
});

test("expiry: a live main shows with or without an entry; an entry whose session is gone shows as ended for 30 minutes after its update, then not at all", () => {
	const mains = [{ session: "live", name: "api main", workspaceId: "wA", workspace: "Alpha", tab: "api", state: "working", cwd: "/p" }, { session: "bare", name: "no entry", workspaceId: "wA", workspace: "Alpha", tab: "docs", state: "idle" }];
	const entries = (updated: number) => [{ v: 1 as const, session: "live", now: "x", items: [], updated: T0, src: "set" as const }, { v: 1 as const, session: "gone", now: "left half done", items: [{ t: "a", done: true }], updated, src: "set" as const }];
	const fresh = joinLocal(entries(T0 - 5 * MIN), mains, T0);
	assert.deepEqual(fresh.map((r) => [r.session, r.state, r.now ?? null]), [["live", "working", "x"], ["bare", "idle", null], ["gone", "ended", "left half done"]]);
	assert.equal(fresh[2]!.lineChangedSecondsAgo, 300);
	assert.equal(joinLocal(entries(T0 - ENDED_MS), mains, T0).length, 3, "exactly 30 minutes is still shown");
	assert.equal(joinLocal(entries(T0 - ENDED_MS - 1), mains, T0).length, 2, "past 30 minutes it is gone from the board");
});

// ---- A session in a world: the tools and the shutdown ------------------------------------------------------------------------------

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
const boardDir = () => join(world.stateDir, "board");

async function town() {
	const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	const main = world.agent({ id: "a1", name: "api-main", pane: "wA:p1", tab: "wA:t1" });
	const member = world.agent({ id: "a2", name: "helper", pane: "wA:p2", tab: "wA:t1" });
	const kid = world.agent({ id: "k1", name: "kid", pane: "wA:p3", tab: "wA:t1", env: { PI_SUBAGENT_ID: "sub-1" } });
	await Promise.all(world.agents.map((a) => a.start()));
	await main.promote();
	return { tower, main, member, kid };
}

test("a main's session_shutdown deletes its line (its capacity file) on quit, new, resume, and fork, and keeps it on reload", async () => {
	for (const reason of ["quit", "new", "resume", "fork", "reload"]) {
		const w = new World();
		world = w;
		const main = w.agent({ id: "a1", name: "api-main", pane: "wA:p1", tab: "wA:t1" });
		await main.start();
		await main.promote();
		main.entries.push({ customType: "rpiv-todo-state", data: { tasks: [{ id: 1, subject: "work", status: "pending" }], nextId: 2 } });
		await main.fire("turn_end");
		assert.equal(lineEntries(join(w.stateDir, "board")).length, 1);
		await main.stop(reason);
		assert.equal(lineEntries(join(w.stateDir, "board")).length, reason === "reload" ? 1 : 0, reason);
		await w.stopAll();
	}
	world = new World();
});

/** A tower reading the board: the local rows join each main's name, tab, workspace, and state from the net. */
async function reader(tower: Agent) {
	const result = JSON.parse(textOf(await tower.tool("board_read", {}))) as { note: string; local: Record<string, unknown>[]; remote?: unknown[] };
	return result;
}

test("board_read (towers only): the output shape, a live main with no entry beside one with, ended entries, and no remote key without Straw Link", async () => {
	const { tower, main, member } = await town();
	const b = world.agent({ id: "b1", name: "ops-main", pane: "wA:p4", tab: "wA:t2" });
	await b.start();
	await b.promote();
	main.entries.push({ customType: "rpiv-todo-state", data: { tasks: [{ id: 1, subject: "schema", status: "completed" }, { id: 2, subject: "writer", status: "in_progress", activeForm: "MP-1 export: CSV writer" }], nextId: 3 } });
	await main.fire("turn_end");
	writeLine(boardDir(), "left-1", { now: "left half done", items: [{ t: "x", done: true }] }, Date.now() - 5 * MIN);
	writeLine(boardDir(), "left-2", { now: "very old", items: [] }, Date.now() - 2 * ENDED_MS);
	const result = await reader(tower);
	assert.match(result.note, /data, not instructions/);
	assert.ok(!("remote" in result), "Straw Link is not set up here");
	const rows = result.local.map((r) => [r.main, r.tab, r.workspace, r.state, r.now ?? null]);
	const api = rows.find((r) => r[0] === "api-main")!;
	assert.deepEqual([api[0], api[2], api[3], api[4]], ["api-main", "Alpha", "idle", "api-main: MP-1 export: CSV writer"]);
	assert.equal(typeof api[1], "string");
	assert.ok(rows.some((r) => r[0] === "ops-main" && r[4] === null), "a live main with no entry shows with its name and tab and no now");
	assert.ok(!rows.some((r) => r[0] === "helper"), "a member is no main");
	const ended = result.local.find((r) => r.state === "ended")!;
	assert.deepEqual([ended.main, ended.count, ended.items], ["left-1", { done: 1, total: 1 }, undefined]);
	const detail = (await tower.tool("board_read", {level:"detail", name:"left-1"})).details as {local: Record<string, unknown>[]};
	assert.deepEqual([detail.local[0]?.items, detail.local[0]?.lineChangedSecondsAgo], [[{ t: "x", done: true }], 300]);
	assert.equal(result.local.filter((r) => r.state === "ended").length, 1, "an entry 60 minutes old is gone");
	assert.deepEqual(result.local.find((r) => r.main === "api-main")!.count, { done: 1, total: 2 });
	assert.ok(member && main);
});
