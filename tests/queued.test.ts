import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { withPending } from "../src/ask.ts";
import { readBoard } from "../src/boardread.ts";
import { boardRows, boardSeam, boardText, mainsOfNet } from "../src/boardview.ts";
import { createQueue, queueDir } from "../src/capqueue.ts";
import { collect } from "../src/dashboard.ts";
import type { Pane, Session, Workspace } from "../src/herdr.ts";
import { idleWake, idleWakes } from "../src/idlewake.ts";
import { readLines } from "../src/lineboard.ts";
import { linesView } from "../src/lineview.ts";
import type { Net, Unit } from "../src/net.ts";
import { createOwnCards } from "../src/owncards.ts";
import { factsOf } from "../src/server/autowatch.ts";
import { gatherMains } from "../src/server/towerbrief.ts";
import { createWardRead } from "../src/server/ward.ts";
import { createWatchRead } from "../src/server/watchread.ts";
import { openTable, heavyDirOf } from "../src/heavyslots.ts";
import { lockDirOf } from "../src/server/trainlock.ts";
import { boxWorld, HOUR, MIN, NO_PID } from "./box-world.ts";

// A session that waits in a queue is not idle (boss 2026-12-25, docs/specs/2026-11-28-stale-snooze.md "A session in a queue is not idle"): its own place, or a child's, in a resource line, at the heavy slots or among the held launches.

/** On an attended device a main is stale 2 hours after its board line, on an unattended one 30 minutes after its last move. */
const DEVICES = [{ unattended: false, stale: 121 }, { unattended: true, stale: 31 }];
const nameOf = (d: { unattended: boolean }) => (d.unattended ? "unattended" : "attended");
function idleMain(d: { unattended: boolean }) {
	const b = boxWorld({ unattended: d.unattended }), a = b.w.mains[0]!;
	a.entryUpdated = b.w.clock.now();
	b.w.cap("s-a", [{ id: 7, uid: "t_aaaaaaaaaa" }]);
	return { ...b, a };
}

for (const d of DEVICES) {
	test(`${nameOf(d)}: a joined entry with no monitor holds for 3 hours, and the clock starts when it left the line`, async () => {
		const { w, make, pass, rowOf } = idleMain(d), line = w.line(), other = line.join("s-other"), mine = line.join("s-a", "browser"), watch = make();
		await pass(watch, 180);
		assert.deepEqual(w.of("s-a"), [], "it waits for its turn, so it is not idle");
		assert.deepEqual([rowOf("s-a").hold, rowOf("s-a").line], ["line", "1st in line box2"]);
		mine.end(); other.end();
		await pass(watch, d.stale);
		assert.deepEqual(w.of("s-a"), [], "its idle time starts when it left the line");
		await pass(watch, 2);
		assert.equal(w.of("s-a").length, 1, "then it is told as before");
	});

	test(`${nameOf(d)}: turn run in a monitor waits 3 hours for its turn, past the monitor's 60 minutes`, async () => {
		const { w, make, pass, rowOf } = idleMain(d), line = w.line(), other = line.join("s-other"), run = line.run("s-a"), watch = make();
		w.cap("s-a", [{ id: 7, uid: "t_aaaaaaaaaa" }], { background: { kind: "monitor", label: "turn run", at: w.clock.now() } });
		assert.equal(other.start(), true);
		await pass(watch, 180, () => run.look());
		assert.deepEqual([w.of("s-a").length, rowOf("s-a").hold, rowOf("s-a").line], [0, "line", "1st in line box2"]);
		other.end();
	});

	test(`${nameOf(d)}: a child's place holds its main`, async () => {
		const { w, make, pass, rowOf, a } = idleMain(d), line = w.line(), other = line.join("s-other"), child = line.join("kid-1"), watch = make();
		a.kids = ["kid-1"];
		await pass(watch, 180);
		assert.deepEqual([w.of("s-a").length, rowOf("s-a").line], [0, "1st in line box2"]);
		other.end(); child.end();
	});

	test(`${nameOf(d)}: the entry of a session that is gone holds nothing`, async () => {
		const { w, make, pass, rowOf } = idleMain(d), line = w.line(), other = line.join("s-other");
		line.join("s-a", "browser", {}, NO_PID);
		await pass(make(), d.stale);
		assert.equal(w.of("s-a").length, 1, "nobody waits there any more");
		assert.equal(rowOf("s-a").line, undefined);
		other.end();
	});

	test(`${nameOf(d)}: an offered turn holds for its 5 minutes, one nobody took holds nothing, and one that stands in the line again does`, async () => {
		const { w, make, pass, rowOf } = idleMain(d), line = w.line(), mine = line.join("s-a", "browser"), watch = make();
		await pass(watch, 1);
		assert.equal(rowOf("s-a").line, "is offered the turn on line box2");
		line.said(mine.id);
		await pass(watch, 6);
		assert.equal(rowOf("s-a").line, undefined, "nobody took it");
		const other = line.join("s-other");
		line.tend();
		await pass(watch, 1);
		assert.equal(rowOf("s-a").line, "1st in line box2", "it missed its turn once and stands behind the one who takes it");
		await pass(watch, 180);
		void other;
	});
}

test("a free todo that needs none of its queued machines brings the reminder once, and says so; an entry that names no todo brings none", async () => {
	for (const todo of ["t_aaaaaaaaaa", undefined]) {
		const { w, make, pass, rowOf } = idleMain({ unattended: true }), line = w.line(), watch = make();
		w.cap("s-a", [{ id: 7, uid: "t_aaaaaaaaaa", subject: "Run the tests" }, { id: 8, uid: "t_bbbbbbbbbb", subject: "Merge the branch", blocked: true }, { id: 9, uid: "t_cccccccccc", subject: "Write the notes" }]);
		line.join("s-other");
		line.join("s-a", "tests", todo ? { todo, title: "Run the tests" } : {});
		await pass(watch, 180);
		if (todo) {
			assert.equal(w.of("s-a").length, 1, "once per episode, not each interval");
			assert.match(w.of("s-a")[0]!.text, /^capacity stale · main "api" · it waits 1st in line box2; #9 "Write the notes" does not need it · /);
		} else assert.equal(w.of("s-a").length, 0, "what the place is for cannot be told");
		assert.equal(rowOf("s-a").line, "1st in line box2");
	}
});

test("a queued main is never under capacity, never woken by a drop from red, and never offered work as an idle one", async () => {
	for (const queued of [true, false]) {
		const { w, make, pass, rowOf } = boxWorld({ budget: 4, unattended: false }), line = w.line(), watch = make();
		w.cap("s-a", [{ id: 7 }]);
		line.join("s-other");
		if (queued) line.join("s-a");
		w.pressure = "red";
		await pass(watch, 1);
		w.pressure = "green";
		await pass(watch, 1);
		assert.equal(w.of("s-a", "recovered").length, queued ? 0 : 1);
		assert.equal(rowOf("s-a").idleReady, queued ? undefined : true);
		await pass(watch, 15);
		assert.equal(w.of("s-a", "under").length, queued ? 0 : 1);
	}
});

test("a place at the heavy slots, waiting or running, and a held launch hold like a line", async () => {
	const { w, make, pass, rowOf } = idleMain({ unattended: true }), watch = make();
	const table = openTable({ dir: heavyDirOf(lockDirOf(w.root)), now: w.clock.now, slots: () => ({ total: 1, inForce: 1, level: "green" }) });
	const held = table.ticket({ session: "s-a", unit: "s-a", matched: "npm test", name: "api", label: "tests", class: "test", tier: "normal", head: "npm test" }).try().held!;
	await pass(watch, 60, () => held.beat());
	assert.deepEqual([w.of("s-a").length, rowOf("s-a").line], [0, "holds a heavy slot"]);
	held.release();
	const queue = createQueue(queueDir(w.dir), w.clock.now);
	w.pressure = "red";
	queue.add({ session: "s-a", name: "fix", tier: "normal", points: 2, todo: 7 });
	await pass(watch, 1);
	assert.equal(rowOf("s-a").line, "1st in line to launch a subagent");
});

/** One idle main of a workspace, with a child that is idle too. */
const netOf = (): Net => ({ bases: [{ id: "w1", label: "work", mark: "idle", tower: null, outposts: [], outside: [], tabs: [{ id: "t", label: "api", units: [{ id: "s-a", key: "s-a", name: "api", role: "main", control: true, mark: "idle", subs: [{ id: "kid-1", key: "kid-1", name: "tests", role: "subagent", control: true, mark: "idle", subs: [] }] }] as Unit[] }] }] }) as unknown as Net;

for (const who of ["s-a", "kid-1"]) test(`the net, the board, auto mode's idle list and boss_watch show a main as commanding while ${who === "s-a" ? "it" : "its child"} waits`, async () => {
	const { w } = idleMain({ unattended: false }), line = w.line(), read = async () => { const net = netOf(); await withPending(net, () => undefined, undefined, boardSeam({ dir: join(dirname(w.dir), "board"), now: w.clock.now }).waits()); return net; };
	const idle = await read(), other = line.join("s-other");
	const listed = (net: Net) => { const rows = boardRows([{ session: "s-a", updated: w.clock.now() - 3 * HOUR, now: "tests", items: [{ text: "run", done: false }], src: "set" }] as never, mainsOfNet(net), w.clock.now()); return { rows, idle: factsOf({ ...net, board: rows }, { now: w.clock.now(), since: 0, notes: [], stalls: [], idleBefore: new Set() } as never).workspaces[0]!.idle.length }; };
	assert.deepEqual([listed(idle).idle, listed(idle).rows[0]!.stale], [1, true], "with no place it is idle, as before");
	line.join(who);
	w.clock.advance(6_000); // the board's reading of the queues is kept for 5 seconds
	const net = await read(), unit = net.bases[0]!.tabs[0]!.units[0]!, { rows, idle: count } = listed(net);
	assert.equal(unit.mark, "commanding");
	assert.deepEqual([count, rows[0]!.stale], [0, undefined]);
	if (who === "s-a") assert.match(boardText(rows, w.clock.now()), /1st in line box2/);
	// boss_watch tells `idle` for a mark, so it tells none now.
	const idleAfter = async (shown: Net) => { const at = { now: w.clock.now() }, r = createWatchRead({ net: { onRead: () => () => {}, last: () => shown, lookup: () => undefined, read: async () => shown }, now: () => at.now, timer: (_ms, fn) => { const t = setImmediate(fn); return () => clearImmediate(t); } }); try { const first = await r.read({ key: "s-a", idleMs: MIN }); at.now += 5 * MIN; return (await r.read({ key: "s-a", idleMs: MIN, since: String(first.since) })).state; } finally { r.stop(); } };
	assert.deepEqual([await idleAfter(idle), await idleAfter(net)], ["idle", "unchanged"]);
	other.end();
});

test("the tower's screen, its brief and board_read show a queued main, or the main of a queued child, as commanding", async () => {
	for (const who of ["s-a", "kid-1"]) {
		const { w } = idleMain({ unattended: false }), line = w.line(), folder = join(w.root, "sessions"), file = join(folder, "2026-12-24T00-00-00-000Z_s-a.jsonl"), kidFile = join(folder, "2026-12-24T00-00-01-000Z_kid-1.jsonl"), runs = join(folder, "artifacts", "s-a");
		for (const d of ["subagent-activity", "subagent-scripts"]) mkdirSync(join(runs, d), { recursive: true });
		writeFileSync(join(runs, "subagent-activity", "kid-1.json"), JSON.stringify({ version: 1, runningChildId: "kid-1", createdAt: 1, phase: "waiting" }));
		writeFileSync(join(runs, "subagent-scripts", "tests-kid-1.sh"), `#!/bin/bash\n# Session: ${kidFile}\ncd '/x' && PI_SUBAGENT_ID='kid-1' PI_SUBAGENT_SESSION='${kidFile}' pi\n`);
		const ps = [{ pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", agent: "pi", agent_status: "idle", tokens: { tower: "tower-1", sb_role: "main" }, agent_session: { value: file } }, { pane_id: "w1:p2", tab_id: "w1:t1", workspace_id: "w1", label: "tests", agent: "pi", agent_status: "idle", agent_session: { value: kidFile } }] as Pane[];
		const sessions = [{ id: "s-a", name: "api", status: "idle", herdrLocation: { status: "current", paneId: "w1:p1", tab: { id: "w1:t1", label: "api" }, workspace: { id: "w1", label: "work" } } }] as unknown as Session[], workspaces = [{ workspace_id: "w1", label: "work", tokens: { tower: "tower-1" } }] as Workspace[], tabs = [{ tab_id: "w1:t1", workspace_id: "w1", label: "api" }];
		const run = async (args: string[]) => JSON.stringify({ result: args[0] === "pane" ? { panes: ps } : args[0] === "tab" ? { tabs } : { workspaces } }), boardDir = join(w.root, "board"), now = w.clock.now;
		const read = async () => [
			(await collect({ run, world: async () => ({ workspaces, panes: ps, tabs }) as never, sessions: async () => sessions, workspaceId: "w1", stateDir: w.root, now: now() })).rows.find((r) => r.text === "api")?.mark,
			(await gatherMains({ run, now, sessions: async () => sessions, boardDir, workspace: workspaces[0]!, ledger: [] })).rows[0]?.main?.state,
			((await readBoard({ dir: boardDir, now: now(), scope: "local", net: { sessions, ps, workspaces }, link: { remoteScope: () => undefined } } as never)) as unknown as { local: { state: string }[] }).local[0]?.state,
		];
		assert.deepEqual(await read(), ["idle", "idle", "idle"]);
		line.join("s-other"); line.join(who);
		assert.deepEqual(await read(), ["commanding", "commanding", "commanding"], who);
	}
});

for (const stopped of [false, true]) test(stopped ? "a late stop when the queue clears gets the next look before ADE shows it" : "a session in a queue is not woken as idle, and its idle time starts when it left", async () => {
	const { w } = idleMain({ unattended: false }), line = w.line(), sent: unknown[] = [], handlers: Record<string, (e: unknown, c: unknown) => void> = {}, ctx = { isIdle: () => true, hasPendingMessages: () => false };
	const kit = { pi: { on: (name: string, fn: never) => void (handlers[name] = fn), sendMessage: (m: unknown) => void sent.push(m) }, cfg: { now: w.clock.now, idleLook: () => () => {} }, s: { autoOn: () => false }, me: () => "s-a", role: () => "main", guiDir: w.root };
	const early = stopped ? { after: 3 * MIN, check: async () => ({ content: "continue", details: {} }) } : undefined;
	const look = idleWakes(kit as never, [idleWake(w.clock.now, { idleMs: 30 * MIN, eligible: () => true, ready: async () => true, customType: "wrap", text: "wrap up?", underAuto: true, early })]);
	handlers.session_start!({}, ctx); handlers.agent_settled!({}, ctx);
	line.join("s-other");
	const mine = line.join("s-a");
	const minutes = async (n: number) => { for (let i = 0; i < n; i++) (w.clock.advance(MIN), await look()); };
	await minutes(180);
	assert.equal(sent.length, 0);
	mine.end();
	if (stopped) {
		await minutes(1);
		assert.deepEqual(sent, [{ customType: "wrap", content: "continue", details: {}, display: true }]);
		return;
	}
	await minutes(28);
	assert.equal(sent.length, 0, "it left the line less than 30 minutes ago");
	await minutes(33);
	assert.equal(sent.length, 1);
});

test("a ward does not call a worker that waits in a queue finished", async () => {
	const file = join(process.env.SB_TEST_ROOT!, "ward-queued.jsonl"), at = { now: 0 }, waits = { on: true as boolean };
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify({ type: "session", id: "worker-1", cwd: "/x", timestamp: "2026-12-25T00:00:00Z" })}\n${JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "queued" }], stopReason: "stop" } })}\n`);
	const pane = { pane_id: "w1:p1", agent: "pi", agent_status: "idle", agent_session: { value: file } };
	const ward = createWardRead({ run: async () => JSON.stringify({ result: { panes: [pane] } }), now: () => at.now, monitorPanes: () => new Set(), loopsDir: dirname(file), queued: () => (waits.on ? "2nd in line box2" : undefined) });
	const rec = { pane: "w1:p1", file, worker: "worker-1", offset: 0, main: { id: "s-a" } }, live = { ended: false };
	let since: string | undefined;
	const look = async () => { const r = await ward.read({ ward: rec, live, ...(since ? { since } : {}) } as never); since = String(r.since); at.now += MIN; return String(r.state); };
	assert.deepEqual([await look(), await look(), await look()], ["unchanged", "unchanged", "unchanged"]);
	waits.on = false;
	assert.deepEqual([await look(), await look()], ["unchanged", "finished"]);
});

test("the page's view of a line says which offer nobody took", () => {
	const { w } = idleMain({ unattended: false }), line = w.line(), mine = line.join("s-a");
	line.tend(); line.said(mine.id);
	const seen = () => linesView(readLines(w.root, process.env, w.clock.now)).lines[0]!.holders.map((h) => h.lapsed ?? false);
	assert.deepEqual(seen(), [false]);
	w.clock.advance(6 * MIN);
	assert.deepEqual(seen(), [true]);
});

test("a main that waits in a queue is not idle, so its open cards wait until it does", async () => {
	const { w } = idleMain({ unattended: false }), line = w.line(), sent: unknown[] = [];
	const card = { id: "W7", text: "t", at: new Date(w.clock.now()).toISOString(), state: "open", card: { type: "action", lang: "en", happened: "h", do: "Look", from: { id: "s-a", name: "m", role: "main" } } };
	const kit = { pi: { on() {}, sendMessage: (m: unknown) => void sent.push(m) }, cfg: { now: w.clock.now }, s: { hasUI: true, autoOn: () => false }, me: () => "s-a", role: () => "main", guiDir: w.root };
	const cards = createOwnCards(kit as never, { ask: async () => ({ ok: true, auto: { on: false }, towers: [{ workspace: "wA", label: "A", waits: [card] }] }), attended: () => true, remote: () => false, rows: () => undefined, dialogs: { open: () => false }, refresh: async () => {}, ownWake() {} } as never);
	const idle = () => cards.idle({ isIdle: () => true, hasPendingMessages: () => false } as never);
	const other = line.join("s-other"), mine = line.join("s-a");
	other.start();
	w.clock.advance(4 * MIN);
	assert.deepEqual([await idle(), sent.length], [false, 0]);
	other.end(); mine.start(); mine.end();
	assert.deepEqual([await idle(), sent.length], [true, 1]);
});
