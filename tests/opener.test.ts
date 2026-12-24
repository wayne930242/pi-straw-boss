import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { PROMPT_DIR, World } from "./fakes.ts";
import { closeoutPath, readCloseout, writeCloseout } from "../src/closeout.ts";
import { readTopic, topicsDir, writeTopic } from "../src/topic.ts";

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
const textOf = (result: { content: { type: string; text?: string }[] }) => result.content.map((c) => c.text).join("");
const REQUEST = 'Fix the export button on the order page. The boss said: "ship it behind the flag, do not touch prod".';

async function net() {
	const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
	await tower.start();
	const sender = world.agent({ id: "sender-1", name: "docs-main", pane: "wA:p1", tab: "wA:t1" });
	await sender.start();
	await sender.promote();
	for (const [n, pane] of [["2", "wA:p2"], ["3", "wA:p3"]] as const) await world.agent({ id: `sender-${n}`, name: `other-${n}`, pane, tab: "wA:t1" }).start();
	return { tower, sender };
}
// A tower restart (/new, a reload): the old tower session ends without quitting, so its tab stays, and a fresh one in the same pane starts with none of the old one's memory.
async function restart(old: { stop(reason?: string): Promise<void> }) {
	await old.stop("new");
	const fresh = world.agent({ id: "tower-wA-2", name: "tower · wA-2", pane: "wA:p7", env: { STRAW_BOSS_ROLE: "tower" } });
	await fresh.start();
	return fresh;
}
// The first tab and pane the fake opens in a fresh world.
const NEW = { tab: "wA:t100", pane: "wA:p101", main: "opened-wA:p101" };

test("with no owner, the tower opens one unfocused tab in the workspace, starts pi there as its main, and hands it the request and the sender", async () => {
	world.autoMains();
	const { tower } = await net();
	const result = await tower.tool("boss_open_main", { request: REQUEST, sender: "docs-main", label: "export" });
	assert.deepEqual(world.herdr.commands("tab", "create"), [["tab", "create", "--workspace", "wA", "--label", "export", "--cwd", "/w/alpha", "--no-focus", "--env", "STRAW_BOSS_ROLE=main"]]);
	const [start] = world.herdr.commands("agent", "start");
	assert.deepEqual(start?.slice(0, 7), ["agent", "start", start![2]!, "--kind", "pi", "--pane", NEW.pane]);
	assert.match(start![2]!, /^main-[0-9a-f]{8}$/);
	assert.deepEqual(start?.slice(-2), ["--name", "main · export"]);
	const opened = world.agents.find((a) => a.id === NEW.main)!;
	assert.equal(opened.tokens.sb_role, "main", "the new pi promoted itself");
	const delivered = world.broker.delivered.filter((d) => d.to === NEW.main);
	assert.equal(delivered.length, 1);
	assert.equal(delivered[0]?.from, "tower-wA");
	assert.match(delivered[0]!.message, /Sender: docs-main \(session id sender-1\)/);
	assert.ok(delivered[0]!.message.endsWith(`Request, verbatim:\n${REQUEST}`), "the request is carried unchanged");
	assert.deepEqual(result.details, { tab: NEW.tab, pane: NEW.pane, main: NEW.main, sender: "sender-1" });
	assert.match(textOf(result), /Opened tab wA:t100 with a main agent/);
});

test("opening touches no existing pane and never moves the user's focus", async () => {
	world.autoMains();
	const { tower } = await net();
	const before = world.herdr.calls.length;
	await tower.tool("boss_open_main", { request: REQUEST, sender: "sender-1" });
	const mine = world.herdr.calls.slice(before);
	assert.deepEqual(world.herdr.commands("tab", "focus"), []);
	assert.deepEqual(mine.filter((args) => !["list", "current", "report-metadata"].includes(args[1]!) && args[1] !== "create" && args[1] !== "start"), [], "only reads, token writes, one tab create, and one agent start");
	assert.ok(mine.filter((args) => args[1] === "report-metadata").every((args) => args[2] === NEW.pane || ["wA:p7", "wA:p1", "wA"].includes(args[2]!)), "no other pane is written");
	assert.ok(mine.every((args) => args[1] !== "start" || args[args.indexOf("--pane") + 1] === NEW.pane), "pi starts only in the pane just created");
	assert.deepEqual(world.herdr.commands("tab", "create").map((args) => args.includes("--no-focus")), [true]);
});

test("the same request is opened once: a repeat, even while the first is running, opens nothing and says so", async () => {
	world.autoMains();
	const { tower } = await net();
	const [first, second] = await Promise.all([tower.tool("boss_open_main", { request: REQUEST, sender: "sender-1" }), tower.tool("boss_open_main", { request: REQUEST, sender: "sender-1" })]);
	const third = await tower.tool("boss_open_main", { request: REQUEST, sender: "sender-1" });
	assert.equal(world.herdr.commands("tab", "create").length, 1);
	assert.equal(world.broker.delivered.filter((d) => d.to === NEW.main).length, 1);
	assert.equal((first.details as { repeated?: boolean }).repeated, undefined);
	assert.deepEqual([(second.details as { repeated?: boolean }).repeated, (third.details as { repeated?: boolean }).repeated], [true, true]);
	assert.match(textOf(third), /already opened for this request/);
});

test("a different request opens its own main", async () => {
	world.autoMains();
	const { tower } = await net();
	await tower.tool("boss_open_main", { request: REQUEST, sender: "sender-1" });
	await tower.tool("boss_open_main", { request: "Rebuild the index.", sender: "sender-2" });
	assert.equal(world.herdr.commands("tab", "create").length, 2);
});

test("a sender gets one opened main at a time, also after the tower restarted; the refusal names the reason and the same request may be tried again", async () => {
	world.autoMains();
	const { tower } = await net();
	await tower.tool("boss_open_main", { request: REQUEST, sender: "sender-1" });
	await assert.rejects(tower.tool("boss_open_main", { request: "Rebuild the index.", sender: "docs-main" }), /already has an opened main running in workspace .*one at a time/);
	const fresh = await restart(tower);
	await assert.rejects(fresh.tool("boss_open_main", { request: "Rebuild the index again.", sender: "sender-1" }), /already has an opened main running/);
	assert.equal(world.herdr.commands("tab", "create").length, 1);
	world.herdr.panes = world.herdr.panes.filter((p) => p.pane_id !== NEW.pane); // the opened main finished
	await fresh.tool("boss_open_main", { request: "Rebuild the index again.", sender: "sender-1" });
	assert.equal(world.herdr.commands("tab", "create").length, 2);
});

// The workspace's limit of two opened mains is gone (the boss, 2026-12-04: 「用意是防止協調台不停地自動開新主代理 不需要這個防護，這件事情完全沒發生過」): only a sender's one at a time stays.
test("a workspace has no limit of mains opened by towers: each sender gets its own, however many are live", async () => {
	world.autoMains();
	const { tower } = await net();
	for (const n of [40, 41, 42]) (world.herdr.addTab(`wA:t${n}`, `other ${n}`), (world.herdr.addPane(`wA:p${n}`, `wA:t${n}`).tokens = { sb_role: "main", sb_opened_by: `other-${n}` }));
	await tower.tool("boss_open_main", { request: "one", sender: "sender-1" });
	await tower.tool("boss_open_main", { request: "two", sender: "sender-2" });
	await tower.tool("boss_open_main", { request: "three", sender: "sender-3" });
	assert.equal(world.herdr.commands("tab", "create").length, 3, "six opened mains live in the workspace now");
});

test("concurrent opens by one sender or past the cap cannot both pass the check", async () => {
	world.autoMains();
	const { tower } = await net();
	const results = await Promise.allSettled([1, 2, 3].map((n) => tower.tool("boss_open_main", { request: `r${n}`, sender: "sender-1" })));
	assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected", "rejected"]);
	assert.equal(world.herdr.commands("tab", "create").length, 1);
});

test("the main role in a tab's shell does not make a later pi there promote itself: the one-time pane token authorises only the pi the tower started", async () => {
	world.autoMains();
	const { tower } = await net();
	await tower.tool("boss_open_main", { request: REQUEST, sender: "sender-1" });
	const pane = world.herdr.panes.find((p) => p.pane_id === NEW.pane)!;
	assert.equal(pane.tokens.sb_open_main, undefined, "the token was consumed");
	assert.equal(pane.tokens.sb_opened_by, "sender-1", "the limit marker stays while the main lives");
	await world.agents.find((a) => a.id === NEW.main)!.stop();
	// couple: false, or the live tower would promote it as the tab's earliest member (coupling.test.ts); this test is about the one-time token.
	const later = world.agent({ id: "later", pane: NEW.pane, env: { STRAW_BOSS_ROLE: "main" }, deps: { couple: false } });
	await later.start();
	assert.notEqual(later.tokens.sb_role, "main");
});

test("a sender that is not a live session fails before anything opens", async () => {
	world.autoMains();
	const { tower } = await net();
	await assert.rejects(tower.tool("boss_open_main", { request: REQUEST, sender: "ghost" }), /No live session is named or has the id "ghost"/);
	assert.deepEqual(world.herdr.commands("tab", "create"), []);
});

test("a failed agent start closes the pane it created (Herdr takes the emptied tab) and is reported; the same request is not tried again", async () => {
	world.herdr.onAgentStart = () => {
		throw new Error("herdr agent start failed: readiness timeout");
	};
	const { tower } = await net();
	await assert.rejects(tower.tool("boss_open_main", { request: REQUEST, sender: "sender-1" }), /readiness timeout/);
	assert.deepEqual(world.herdr.closed, [NEW.pane]);
	assert.ok(!world.herdr.tabs.some((t) => t.tab_id === NEW.tab), "Herdr closed the emptied tab");
	await assert.rejects(tower.tool("boss_open_main", { request: REQUEST, sender: "sender-1" }), /already tried for this request and is not opened again: .*readiness timeout/);
	assert.equal(world.herdr.commands("tab", "create").length, 1);
	assert.equal(world.herdr.commands("agent", "start").length, 1);
});

test("a pi that never becomes the tab's main fails with the pane, closes that pane (never the tab), and hands over nothing", async () => {
	world.herdr.onAgentStart = (pane) => void (pane.agent = "pi"); // pi runs but joins nothing
	const { tower } = await net();
	await assert.rejects(tower.tool("boss_open_main", { request: REQUEST, sender: "sender-1" }), new RegExp(`pane ${NEW.pane} did not become the main agent of its tab within 60 s`));
	assert.deepEqual(world.herdr.closed, [NEW.pane]);
	assert.ok(!world.herdr.tabs.some((t) => t.tab_id === NEW.tab), "Herdr closed the emptied tab");
	assert.deepEqual(world.broker.delivered, []);
});

test("a main that refuses the request closes its pane (never the tab) and reports the refusal", async () => {
	world.autoMains();
	world.broker.failing.add(NEW.main);
	const { tower } = await net();
	await assert.rejects(tower.tool("boss_open_main", { request: REQUEST, sender: "sender-1" }), /did not take the request: failed delivery_failed/);
	assert.deepEqual(world.herdr.closed, [NEW.pane]);
	assert.ok(!world.herdr.tabs.some((t) => t.tab_id === NEW.tab), "Herdr closed the emptied tab");
});

test("only the tower has the tool; a pi started with the main role promotes itself, and one whose tab has a main stays a member and says so", async () => {
	const { tower, sender } = await net();
	assert.ok(tower.tools.has("boss_open_main"));
	assert.ok(!sender.tools.has("boss_open_main"));
	const second = world.agent({ id: "late", pane: "wA:p20", tab: "wA:t1", env: { STRAW_BOSS_ROLE: "main" } });
	world.herdr.panes.find((p) => p.pane_id === "wA:p20")!.tokens.sb_open_main = "1"; // as the tower marks a pane it opens
	await second.start();
	assert.equal(second.tokens.sb_role, "member", "a live main is never taken over");
	assert.ok(second.notices.some((n) => n.level === "warning" && /already has a main agent, docs-main/.test(n.text)));
	const fresh = world.agent({ id: "fresh", pane: "wA:p30", tab: "wA:t2", env: { STRAW_BOSS_ROLE: "main" } });
	world.herdr.panes.find((p) => p.pane_id === "wA:p30")!.tokens.sb_open_main = "1";
	await fresh.start();
	assert.equal(fresh.tokens.sb_role, "main");
});

test("the tower prompt lets it open a main without asking the boss, and keeps its other limits", () => {
	const text = readFileSync(`${PROMPT_DIR}/tower.md`, "utf8");
	assert.match(text, /open a main with boss_open_main without asking the boss/);
	assert.match(text, /verbatim/);
	assert.match(text, /Do no work yourself: no commands, process signals, edits, or subagents/);
	assert.match(text, /Never ask the boss \(no questions, robot_hand, focus changes\)/);
});

test("a workspace folder whose .pi/settings.json pi must not read opens no tab, says why, and the same request may be tried again once it is fixed", async () => {
	world.autoMains();
	const { tower } = await net();
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "psb-opener-")));
	try {
		mkdirSync(join(dir, ".pi"));
		symlinkSync("/dev/zero", join(dir, ".pi", "settings.json"));
		world.herdr.workspace("wA").worktree = { checkout_path: dir };
		await assert.rejects(tower.tool("boss_open_main", { request: REQUEST, sender: "sender-1" }), (error: Error) => error.message.includes("pi was not started:") && error.message.includes(join(dir, ".pi", "settings.json")));
		assert.deepEqual(world.herdr.commands("tab", "create"), [], "no tab was made");
		assert.deepEqual(world.herdr.commands("agent", "start"), [], "no pi was started");
		rmSync(join(dir, ".pi", "settings.json"));
		writeFileSync(join(dir, ".pi", "settings.json"), "{}");
		await tower.tool("boss_open_main", { request: REQUEST, sender: "sender-1" });
		assert.equal(world.herdr.commands("tab", "create").length, 1);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// Adopt (docs/specs/2026-12-01-straggler-rescue.md §5): a main that takes over the work of a main closed for good with unfinished subagent runs.
const CLOSED = "c1053d00-0000-4000-8000-000000000001";
function closedMain(folder: string) {
	const file = join(folder, `2026-12-01T00-00-00-000Z_${CLOSED}.jsonl`), path = closeoutPath(world.stateDir, file);
	writeCloseout(path, { v: 1, at: Date.now() - 3 * 60_000, step: "closed", main: { session: CLOSED, file, name: "api work", workspace: "wA", cwd: folder }, role: { role: "main", pane: "wA:p40", tab: "wA:t40", workspace: "wA", file, at: 1 }, lineage: [file], runs: [{ id: "r1", name: "api-worker", session: "/s/x_r1.jsonl", state: "tracked", outcome: "cancelled" }], told: Date.now() });
	writeTopic(topicsDir(world.stateDir), { v: 1, session: CLOSED, name: "parser", scope: "port the parser", repos: [folder], by: "tower", at: Date.now() });
	return { file, path };
}

test("an adopt writes taken with the reserved id before pi starts, opens in the closed main's folder with its topic, and sends the import first; a second adopt and a reopen after it are refused", async () => {
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "psb-adopt-"))), { file, path } = closedMain(folder);
	let takenAtStart: string | undefined;
	world.herdr.onAgentStart = (pane, args) => {
		takenAtStart = readCloseout(path)?.taken?.by;
		const at = args.indexOf("--session-id"), id = args[at + 1]!;
		void world.agent({ id, name: "main · api work", pane: pane.pane_id, env: { STRAW_BOSS_ROLE: "main" } }).start();
	};
	const { tower } = await net();
	const NOTICE = "main_closed: main «api work» ... verbatim";
	const result = await tower.tool("boss_open_main", { adopt: CLOSED, sender: CLOSED, request: NOTICE });
	const id = (result.details as { main: string }).main;
	assert.equal(takenAtStart, id, "taken names the reserved id before the pi starts");
	assert.deepEqual(readCloseout(path)?.taken?.how, "adopt");
	const create = world.herdr.commands("tab", "create")[0]!;
	assert.equal(create[create.indexOf("--cwd") + 1], folder, "in the closed main's folder");
	assert.equal(create[create.indexOf("--label") + 1], "api work");
	const start = world.herdr.commands("agent", "start").at(-1)!;
	assert.deepEqual(start.slice(start.indexOf("--session-id"), start.indexOf("--session-id") + 2), ["--session-id", id]);
	const topic = readTopic(topicsDir(world.stateDir), id)!;
	assert.deepEqual([topic.name, topic.scope], ["parser", "port the parser"], "a copy of the closed main's topic");
	const handoff = world.broker.delivered.find((d) => d.to === id)!.message;
	assert.match(handoff, new RegExp(`\] You adopt the work of main «api work»[^\\n]*First, before any other todo call, copy its todos: todo \\{"action":"import","session":${JSON.stringify(file).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\}`));
	assert.ok(handoff.endsWith(`Request, verbatim:\n${NOTICE}`));
	await assert.rejects(tower.tool("boss_open_main", { adopt: CLOSED, sender: CLOSED, request: `${NOTICE} again` }), /taken already/);
	await assert.rejects(tower.tool("boss_revive_main", { action: "revive", session: CLOSED, reason: "reopen it" }), /taken already/);
	rmSync(folder, { recursive: true, force: true });
});

test("an adopt with another sender, or of a session with no close-out, opens nothing", async () => {
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "psb-adopt-")));
	closedMain(folder);
	const { tower } = await net();
	await assert.rejects(tower.tool("boss_open_main", { adopt: CLOSED, sender: "docs-main", request: "x" }), /sender is not the closed main/);
	await assert.rejects(tower.tool("boss_open_main", { adopt: "d0000000-0000-4000-8000-000000000009", sender: "d0000000-0000-4000-8000-000000000009", request: "x" }), /no close-out record/);
	assert.deepEqual(world.herdr.commands("tab", "create"), []);
	rmSync(folder, { recursive: true, force: true });
});

/** A pane of the tower's workspace in `folder`: the tower is then a tower of that project (review F009). */
const inWorkspace = (folder: string) => { for (const p of world.herdr.panes) if (p.pane_id === "wA:p2") p.cwd = folder; };
// A pool item (docs/specs/2026-12-02-todo-pool.md §4, "When nobody claims"): the opener claims it for the reserved id and the first message names the claim file; a failed open returns it.
test("boss_open_main pool reserves the session id, claims the item for it, and the first message names the claim file", async () => {
	const { postItem, readItem, poolKey } = await import("../src/pool/store.ts");
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "psb-pool-"))), it = postItem(world.stateDir, { project: folder, task: { subject: "Port the parser" }, by: "boss", now: Date.now() });
	let claimedAtStart: string | undefined;
	world.herdr.onAgentStart = (pane, args) => {
		claimedAtStart = readItem(world.stateDir, poolKey(folder).key, it.id)?.claim?.by;
		const id = args[args.indexOf("--session-id") + 1]!;
		void world.agent({ id, name: "main · pool", pane: pane.pane_id, env: { STRAW_BOSS_ROLE: "main" } }).start();
	};
	const { tower } = await net();
	inWorkspace(folder);
	const result = await tower.tool("boss_open_main", { pool: it.id, sender: "sender-1", request: `Take pool item ${it.id}.` });
	const id = (result.details as { main: string }).main;
	assert.equal(claimedAtStart, id, "claimed for the reserved id before the pi starts");
	const create = world.herdr.commands("tab", "create")[0]!;
	assert.equal(create[create.indexOf("--cwd") + 1], folder, "in the item's project");
	const handoff = world.broker.delivered.find((d) => d.to === id)!.message;
	assert.ok(handoff.includes(JSON.stringify({ action: "import", path: join(world.stateDir, "pool", poolKey(folder).key, "moves", `${it.id}-1.json`), append: true })), handoff);
	rmSync(folder, { recursive: true, force: true });
});

test("the first message of a main opened for a pool item says what branch the work has already", async () => {
	const { postItem } = await import("../src/pool/store.ts");
	const root = realpathSync(mkdtempSync(join(tmpdir(), "psb-pool-"))), folder = join(root, "code"), tree = join(root, "tree");
	const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
	mkdirSync(folder); git("init", "-q", "-b", "main"); git("commit", "-q", "--allow-empty", "-m", "x"); git("worktree", "add", "-q", "-b", "feat/x", tree);
	const it = postItem(world.stateDir, { project: folder, task: { subject: "Port the parser", metadata: { boundBranch: { repo: join(folder, ".git"), ref: "feat/x", worktree: tree } } }, by: "boss", now: Date.now() });
	world.herdr.onAgentStart = (pane, args) => void world.agent({ id: args[args.indexOf("--session-id") + 1]!, name: "main · pool", pane: pane.pane_id, env: { STRAW_BOSS_ROLE: "main" } }).start();
	const { tower } = await net();
	inWorkspace(folder);
	const result = await tower.tool("boss_open_main", { pool: it.id, sender: "sender-1", request: `Take pool item ${it.id}.` });
	const handoff = world.broker.delivered.find((d) => d.to === (result.details as { main: string }).main)!.message;
	assert.match(handoff, new RegExp(`sb: This work was begun before, on branch feat/x \\(last commit ${git("rev-parse", "--short", "feat/x")}, [^)]+\\), in ${tree}\\. Nobody works there now\\. Look there first instead of starting anew\\.$`));
	rmSync(root, { recursive: true, force: true });
});

test("a failed pool open returns the item with open failed", async () => {
	const { postItem, readItem, poolKey } = await import("../src/pool/store.ts");
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "psb-pool-"))), it = postItem(world.stateDir, { project: folder, task: { subject: "w" }, by: "boss", now: Date.now() });
	world.herdr.onAgentStart = () => {}; // the pi never joins
	const { tower } = await net();
	inWorkspace(folder);
	await assert.rejects(tower.tool("boss_open_main", { pool: it.id, sender: "sender-1", request: "x" }));
	const back = readItem(world.stateDir, poolKey(folder).key, it.id)!;
	assert.equal(back.state, "open");
	assert.equal(back.history.at(-1)!.why, "open failed");
	rmSync(folder, { recursive: true, force: true });
});

test("F009: boss_open_main pool refuses an item of a project outside the workspace, and a directed item is not opened for another main", async () => {
	const { postItem, readItem, poolKey } = await import("../src/pool/store.ts");
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "psb-pool-"))), it = postItem(world.stateDir, { project: folder, task: { subject: "w" }, by: "boss", now: Date.now() });
	const { tower } = await net();
	await assert.rejects(tower.tool("boss_open_main", { pool: it.id, sender: "sender-1", request: "x" }), /workspace/);
	inWorkspace(folder);
	const directed = postItem(world.stateDir, { project: folder, task: { subject: "d" }, by: "boss", now: Date.now(), for: { session: "sender-2", until: Date.now() + 900_000 } });
	await assert.rejects(tower.tool("boss_open_main", { pool: directed.id, sender: "sender-2", request: "x" }), /sender-2|directed|for/);
	assert.equal(readItem(world.stateDir, poolKey(folder).key, it.id)!.state, "open");
	assert.deepEqual(world.herdr.commands("tab", "create"), []);
	rmSync(folder, { recursive: true, force: true });
});

test("F018: with the pool off, boss_open_main pool opens nothing", async () => {
	const { postItem } = await import("../src/pool/store.ts");
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "psb-pool-"))), it = postItem(world.stateDir, { project: folder, task: { subject: "w" }, by: "boss", now: Date.now() });
	const { tower } = await net();
	inWorkspace(folder);
	writeFileSync(join(world.stateDir, "config.json"), JSON.stringify({ pool: { enabled: false } }));
	await assert.rejects(tower.tool("boss_open_main", { pool: it.id, sender: "sender-1", request: "x" }), /pool\.enabled/);
	assert.deepEqual(world.herdr.commands("tab", "create"), []);
	rmSync(folder, { recursive: true, force: true });
});

test("R2-F004: a failed pool open whose return cannot be written keeps its own error and still closes the pane", async () => {
	const { postItem, poolKey } = await import("../src/pool/store.ts");
	const { lockWait } = await import("../src/pool/store.ts");
	const { storeDirFor } = await import("@weihung1017/work-store");
	const { hostname } = await import("node:os");
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "psb-pool-"))), it = postItem(world.stateDir, { project: folder, task: { subject: "w" }, by: "boss", now: Date.now() });
	world.herdr.onAgentStart = () => {
		const lock = join(storeDirFor(poolKey(folder).project).dir, "locks", `${it.id}.lock`); // the work store's record lock (docs/specs/2026-12-11-work-store.md §5)
		mkdirSync(lock, { recursive: true });
		writeFileSync(join(lock, "owner"), JSON.stringify({ pid: process.pid, token: "busy", host: hostname() }));
	};
	const { tower } = await net();
	inWorkspace(folder);
	lockWait.ms = 0;
	await assert.rejects(tower.tool("boss_open_main", { pool: it.id, sender: "sender-1", request: "x" }), (e: Error) => !/locked/.test(e.message));
	lockWait.ms = 2000;
	assert.ok(world.herdr.commands("pane", "close").length > 0, "the pane closed");
	rmSync(folder, { recursive: true, force: true });
});

test("R2-F008: a teammate's remote turn in a pi tower is refused boss_open_main pool", async () => {
	const { computer, bob, remoteMessage } = await import("./link/remote-world.ts");
	const { FakeRelay } = await import("./link/fake-relay.ts");
	const { postItem, readItem, poolKey } = await import("../src/pool/store.ts");
	const root = mkdtempSync(join(tmpdir(), "psb-pool-remote-"));
	const c = computer(root, new FakeRelay(), "a", { ui: true });
	try {
		await c.tower.start();
		const folder = realpathSync(mkdtempSync(join(tmpdir(), "psb-pool-"))), it = postItem(c.world.stateDir, { project: folder, task: { subject: "w" }, by: "boss", now: Date.now() });
		for (const p of c.world.herdr.panes) p.cwd = folder;
		await c.tower.fire("message_start", { message: remoteMessage(bob, "bob-mac") });
		await assert.rejects(c.tower.tool("boss_open_main", { pool: it.id, sender: "sender-1", request: "x" }), /teammate/);
		assert.equal(readItem(c.world.stateDir, poolKey(folder).key, it.id)!.state, "open");
		rmSync(folder, { recursive: true, force: true });
	} finally {
		await c.world.stopAll();
		rmSync(root, { recursive: true, force: true });
	}
});
