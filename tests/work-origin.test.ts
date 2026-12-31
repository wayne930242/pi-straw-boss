import assert from "node:assert/strict";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { closeoutPath, writeCloseout } from "../src/closeout.ts";
import { stamp, type Stamp } from "../src/header.ts";
import { type RunRecord, writeRun } from "../src/jobs/ledger.ts";
import { receivedItem, type PoolWire } from "../src/link/pool.ts";
import { claimItem, findItem, poolKey, postItem, putItem } from "../src/pool/store.ts";
import { reserveTicket } from "../src/pool/tickets.ts";
import { createJobRunner } from "../src/server/jobrun.ts";
import { createPoolBox } from "../src/server/poolbox.ts";
import { createPoolLink } from "../src/pool/away.ts";
import { callControl } from "../src/server/socket.ts";
import { readRun } from "../src/server/towerrunstore.ts";
import { type Origin, runOwner } from "../src/work/piece.ts";
import { changePiece, endPiece, KEYS_MS, noteGate, noteKeys, openPieces, passWork, readPieces, senderOf, setRecording, takeKeys, takeWork } from "../src/work/store.ts";
import { mailOrigin } from "../src/work/ways.ts";
import { World } from "./fakes.ts";
import { DEVICES } from "./link/scenario.ts";
import { A as TEAM_A, alice, world as operateWorld } from "./operate-box-world.ts";
import { until } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";
import { MIN, sid, workWorld, type WorkWorld } from "./work-world.ts";

// Who sent each piece of work (docs/specs/2026-12-31-remote-machines.md, section 1, "Where the sender comes from"): every way in records it before the work starts, and what nobody recorded is `unknown`.

const DESK = DEVICES.alice.id, OTHER = DEVICES.bob.id, TEAM = "f".repeat(32);
let w: WorkWorld;
beforeEach(() => void (w = workWorld()));
afterEach(() => w.done());
const origins = (dir: string) => openPieces(dir).map((p) => p.parts.map((x) => x.origin));

test("a posted item names its device before its worker opens, with its title; a failed open leaves no piece", async () => {
	const seen: Origin[][][] = [], sent: PoolWire[] = [];
	let fail = false;
	const box = createPoolBox({ stateDir: w.stateDir, now: w.now, log: () => {}, checkReceived: () => undefined, send: async (_t, _d, m) => void sent.push(m), open: async (o) => { seen.push(origins(w.stateDir)); if (fail) throw new Error("no room"); return { main: o.claim.id }; } });
	const link = createPoolLink({ stateDir: w.stateDir, now: w.now, log: () => {}, project: () => w.checkout, confirmed: (it) => void box.confirmed(it) });
	const from = { team: TEAM, from: DESK, fromLabel: "desk", fromAttended: true, level: "dispatch" };
	const push = (item: string, subject: string) => {
		const pushId = item.slice(2).replace(/[^a-f0-9]/g, "0").padEnd(32, "1");
		link.take({ ...from, message: { op: "push", item, pushId, push: { task: { subject }, repo: "harbor-api", worker: { branch: `feat/${subject}`, base: "main" }, posted: { at: w.now() } } } as never });
		link.take({ ...from, message: { op: "confirm", item, pushId } as never });
	};
	push("p_aaaaaaaaaa", "parser");
	await until(() => seen.length === 1, "the worker's open");
	assert.deepEqual(seen[0], [[{ kind: "item", device: DESK, team: TEAM, ref: "p_aaaaaaaaaa" }]], "written before the main opens");
	assert.equal(openPieces(w.stateDir)[0]!.parts[0]!.title, "parser");
	fail = true;
	push("p_bbbbbbbbbb", "lexer");
	await until(() => findItem(w.stateDir, "p_bbbbbbbbbb")?.item.state === "dropped", "the item sent home");
	assert.deepEqual(openPieces(w.stateDir).map((p) => p.parts[0]!.origin.ref), ["p_aaaaaaaaaa"], "work that never began is no piece");
});

test("a given item joins the main that takes it, from its device; one for a new main is on record before that main opens", async () => {
	const main = w.main(sid(1));
	await w.give({ id: "p_cccccccccc", subject: "checks", device: DESK, team: TEAM, to: "main 001" });
	assert.deepEqual(w.piece(main)!.parts.map((p) => [p.origin, p.title]), [[{ kind: "give", device: DESK, team: TEAM, ref: "p_cccccccccc" }, "checks"]]);
	let before: Origin[] | undefined;
	await w.give({ id: "p_gggggggggg", subject: "more checks", device: OTHER, team: TEAM, to: "new", open: async (claim) => void (before = w.piece(claim)?.parts.map((p) => p.origin)) });
	assert.deepEqual(before, [{ kind: "give", device: OTHER, team: TEAM, ref: "p_gggggggggg" }]);
});

test("a job is its asker's from before it starts, and its own pool claim is no second piece", async () => {
	const id = "7".repeat(32), seen: Origin[][][] = [];
	const rec: RunRecord = { v: 1, id, kind: "job", team: TEAM, from: OTHER, fromLabel: "lin", request: { kind: "job", name: "unit", ref: "feat/x", why: "gate", tier: "normal", by: "docs-main" }, sentAt: w.now(), at: w.now(), state: "queued" };
	writeFileSync(join(w.stateDir, "config.json"), JSON.stringify({ jobs: { unit: { repo: "harbor-api", argv: ["scripts/unit.sh"], class: "test", points: 1, timeoutMin: 1 } } }));
	const live = { pid: 4001, started: "s-1" };
	const runner = createJobRunner({
		stateDir: w.stateDir, now: w.now, log: () => {}, send: () => {}, project: () => w.checkout, allowed: () => undefined, cli: "cli.mjs", env: {}, worktreeOf: () => join(w.root, "wt"), git: async (args) => (args[0] === "rev-parse" ? "a".repeat(40) : ""),
		procs: { start: (_spec, on) => { seen.push(origins(w.stateDir)); on.mark(); on.pid(live.pid); on.started(live.started); return { pid: live.pid, on: () => undefined } as never; }, look: async (all) => all.map(() => ({ state: "live" as const, ref: live })), stop: async () => {}, stopChild: () => {} },
	});
	writeRun(w.stateDir, rec);
	runner.admit(rec);
	await runner.tick();
	const from = { kind: "job", device: OTHER, team: TEAM, ref: id };
	assert.deepEqual(seen, [[[from]]], "written before it starts");
	const [piece, ...others] = w.open();
	assert.deepEqual([piece!.parts[0]!.title, piece!.parts.map((x) => x.origin), others], ["job unit", [from, from], []], "the claim's item is a part of the same piece, and says when the job is finished");
});

test("a ticket it picks up is its own; a second start of the same ticket adds no part, and a refused one leaves none", () => {
	const main = w.main(sid(1)), got = reserveTicket(w.stateDir, { cwd: w.checkout, ticket: "HBR-41", session: main, now: w.now(), title: "The list loses its place" });
	assert.ok("key" in got);
	assert.deepEqual(w.piece(main)!.parts.map((p) => [p.origin, p.title, p.ticket]), [[{ kind: "ticket", ref: "HBR-41" }, "The list loses its place", "HBR-41"]]);
	assert.ok("refusal" in reserveTicket(w.stateDir, { cwd: w.checkout, ticket: "HBR-41", session: w.main(sid(2)), now: w.now() }));
	assert.equal(w.piece(sid(2)), undefined);
	got.release();
	assert.equal(w.piece(main), undefined, "a pickup that came to nothing is no piece");
});

test("an item one session here posts for another carries the poster's sender, and its piece", () => {
	const [a, b] = [w.main(sid(1)), w.main(sid(2))], from = w.take(a, { kind: "item", device: DESK, team: TEAM, ref: "p_dddddddddd" });
	const it = postItem(w.stateDir, { project: w.checkout, task: { subject: "The other half" }, by: `session:${a}`, now: w.now() });
	claimItem(w.stateDir, poolKey(w.checkout).key, it.id, { by: b, now: w.now() });
	assert.deepEqual(w.piece(b)!.parts[0]!.origin, { kind: "item", device: DESK, team: TEAM, ref: "p_dddddddddd", parent: from.id });
});

test("the item of a second sender joins the open piece as a part", () => {
	const a = w.main(sid(1)), key = poolKey(w.checkout).key;
	w.take(a, { kind: "message", device: DESK, team: TEAM, ref: "m1" });
	for (const [id, device] of [["p_eeeeeeeeee", OTHER], ["p_ffffffffff", DESK]] as const) {
		const it = receivedItem({ repo: "harbor-api", task: { subject: id }, posted: { at: 1 } } as never, { item: id, pushId: "4".repeat(32), team: TEAM, device, project: w.checkout, label: "x", now: w.now() });
		putItem(w.stateDir, w.checkout, id, () => ({ ...it, from: { ...it.from!, confirmed: w.now() } }));
		assert.ok("item" in claimItem(w.stateDir, key, id, { by: a, now: w.now(), checkReceived: () => undefined }));
	}
	assert.equal(w.open().length, 1);
	assert.deepEqual(w.piece(a)!.parts.map((p) => p.origin.device), [DESK, OTHER, DESK]);
});

test("an item in the place of an untitled part of its own brings its team: whose the piece is, is asked again", async () => {
	const a = w.main(sid(1), { status: "working" }), id = "p_hhhhhhhhhh";
	w.take(a);
	await w.look();
	assert.deepEqual(w.piece(a)!.team, { box: true });
	const it = receivedItem({ repo: "harbor-api", task: { subject: "beta's" }, posted: { at: 1 } } as never, { item: id, pushId: "5".repeat(32), team: TEAM, device: OTHER, project: w.checkout, label: "x", now: w.now() });
	putItem(w.stateDir, w.checkout, id, () => ({ ...it, from: { ...it.from!, confirmed: w.now() } }));
	assert.ok("item" in claimItem(w.stateDir, poolKey(w.checkout).key, id, { by: a, now: w.now(), checkReceived: () => undefined }));
	assert.deepEqual([w.piece(a)!.parts.length, w.piece(a)!.team], [1, undefined]);
	await w.look();
	assert.deepEqual(w.piece(a)!.team, { team: TEAM });
});

test("work handed on is from the sender of what is not settled yet: one is named, several are nobody, and with none left it is the newest; every id and team of it goes along", () => {
	const [a, b] = [w.main(sid(1)), w.main(sid(2))], other = "e".repeat(32);
	const add = (device: string, ref: string, team = TEAM) => takeWork(w.stateDir, { owner: { kind: "session", id: a }, part: { origin: { kind: "item", device, team, ref }, item: ref, title: ref }, now: w.now() })!;
	const settle = (...refs: string[]) => changePiece(w.stateDir, id, (p) => ({ ...p, parts: p.parts.map((x) => (refs.includes(x.item!) ? { ...x, done: w.now() } : x)) }));
	const id = add(DESK, "p_1").id;
	add(OTHER, "p_2");
	assert.deepEqual(senderOf(w.stateDir, a), { kind: "unknown", team: TEAM, sent: [{ device: DESK, ref: "p_1" }, { device: OTHER, ref: "p_2" }], parent: id }, "the team stays: it says who may read of the work");
	settle("p_1");
	assert.deepEqual(senderOf(w.stateDir, a), { kind: "item", device: OTHER, team: TEAM, ref: "p_2", parent: id });
	passWork(w.stateDir, { from: a, to: b, now: w.now(), title: "The other half" });
	assert.deepEqual(w.piece(b)!.parts[0]!.origin, { kind: "item", device: OTHER, team: TEAM, ref: "p_2", parent: id });
	settle("p_2");
	assert.equal(senderOf(w.stateDir, a)!.device, OTHER);
	add(DESK, "p_3");
	add(DESK, "p_4");
	assert.deepEqual(senderOf(w.stateDir, a), { kind: "item", device: DESK, team: TEAM, sent: [{ device: DESK, ref: "p_3" }, { device: DESK, ref: "p_4" }], parent: id }, "one sender of two items: both are named");
	add(DESK, "p_5", other);
	assert.deepEqual(senderOf(w.stateDir, a), { kind: "item", device: DESK, teams: [TEAM, other], sent: ["p_3", "p_4", "p_5"].map((ref) => ({ device: DESK, ref })), parent: id }, "and a reader has to pass for each team");
	const c = w.main(sid(3));
	passWork(w.stateDir, { from: a, to: c, now: w.now() });
	assert.deepEqual(senderOf(w.stateDir, c), { ...w.piece(c)!.parts[0]!.origin, parent: w.piece(c)!.id }, "handed on once more, nothing of it is lost");
	takeWork(w.stateDir, { owner: { kind: "session", id: a }, part: { origin: { kind: "operate", device: DESK } }, now: w.now() });
	assert.deepEqual(senderOf(w.stateDir, a)!.sent!.at(-1), { device: DESK }, "work that no id names is known to be in it");
});

test("what one session hands to another more than once is one part, that names its giver still when the senders are several", () => {
	const [a, b] = [w.main(sid(1)), w.main(sid(2))], from = w.take(a, { kind: "message", device: DESK, team: TEAM, ref: "m1" }), give = () => { passWork(w.stateDir, { from: a, to: b, now: w.now(), join: true }); return w.piece(b)!.parts.map((p) => p.origin); };
	assert.deepEqual(give(), [{ kind: "message", device: DESK, team: TEAM, ref: "m1", parent: from.id }]);
	takeWork(w.stateDir, { owner: { kind: "session", id: a }, part: { origin: { kind: "message", device: OTHER, team: TEAM, ref: "m2" } }, now: w.now() });
	for (let i = 0; i < 2; i++) assert.deepEqual(give(), [{ kind: "unknown", team: TEAM, sent: [{ device: DESK, ref: "m1" }, { device: OTHER, ref: "m2" }], parent: from.id }]);
	assert.equal(w.piece(b)!.main, undefined, "a session that is no main stays none");
});

test("a message to the tower: the ally run has a piece from its device, and so has the main it opens", async () => {
	const world = new TowerWorld();
	try {
		world.setFlag(true);
		const s = await world.start({});
		await s.handle.ready;
		const ask = (cmd: Record<string, unknown>) => callControl(s.handle.endpoint, world.record()!.secret, cmd as { cmd: string }).then((x) => x.reply as Record<string, unknown> & { ok: boolean });
		await ask({ cmd: "ensure-tower", workspace: "wA" });
		setRecording(world.stateDir, true, Date.now());
		const DEV = "a".repeat(26);
		world.ally.level.set(DEV, "dispatch");
		world.ally.add("0f".repeat(16), DEV, "Fix the export button, please");
		world.sessions = [{ id: "main-1", name: "docs-main", herdrLocation: { status: "ok", workspace: { id: "wA", label: "Alpha" }, tab: { id: "wA:t1", label: "work" }, paneId: "wA:p1" } } as never];
		world.expose?.allyWaiting("sb-tower-wa");
		await until(() => world.pis.size === 1, "the run");
		const id = [...world.pis.keys()][0]!, pi = world.pis.get(id)!;
		await until(() => readRun(world.slot, "wA", id)?.pid, "the run's pid");
		const message = { kind: "message", device: DEV, team: "team-1", ref: "0f".repeat(16) };
		const run = openPieces(world.stateDir).find((p) => p.owners[0]!.id === runOwner("wA", id))!;
		assert.deepEqual(run.parts.map((p) => [p.origin, p.title]), [[message, "Fix the export button, please"]]);
		const token = (await ask({ cmd: "claim", runId: id, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` })).token;
		const start = world.herdr.onAgentStart!;
		world.herdr.onAgentStart = (p, args) => { start(p, args); if (args.includes("--sb-run")) return; p.tokens.sb_role = "main"; world.sessions.push({ id: "opened-1", name: "main", herdrLocation: { status: "current", paneId: p.pane_id } as never }); };
		assert.equal((await ask({ cmd: "run-tool", token, tool: "boss_open_main", args: { request: "Fix the export button", sender: `link:${DEV}` } })).ok, true);
		const opened = openPieces(world.stateDir).find((p) => p.owners[0]!.id === "opened-1")!;
		assert.deepEqual(opened.parts[0]!.origin, { ...message, parent: run.id });
		assert.equal(readRun(world.slot, "wA", id)!.endedAt, undefined);
	} finally { await world.close(); }
});

test("a main that opens another through its tower passes its sender on", async () => {
	const world = new World();
	try {
		setRecording(world.stateDir, true, Date.now());
		world.autoMains();
		const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
		await tower.start();
		const a = world.agent({ id: "sender-1", name: "docs-main", pane: "wA:p1", tab: "wA:t1" });
		await a.start();
		await a.promote();
		const piece = takeWork(world.stateDir, { owner: { kind: "session", id: "sender-1" }, part: { origin: { kind: "job", device: DESK, ref: "j1" } }, now: Date.now() })!;
		await tower.tool("boss_open_main", { request: "Fix the export button", sender: "docs-main", label: "export" });
		const opened = openPieces(world.stateDir).find((p) => p.owners[0]!.id === "opened-wA:p101")!;
		assert.deepEqual([opened.parts[0]!.origin, opened.parts[0]!.title], [{ kind: "job", device: DESK, ref: "j1", parent: piece.id }, "export"]);
	} finally { await world.stopAll(); }
});

test("a main that adopts a closed one's work has its sender, and the piece it came from", async () => {
	const world = new World(), closed = "c1053d00-0000-4000-8000-000000000001", folder = join(world.stateDir, "closed"), file = join(folder, `2026-12-01T00-00-00-000Z_${closed}.jsonl`);
	try {
		mkdirSync(folder);
		writeCloseout(closeoutPath(world.stateDir, file), { v: 1, at: Date.now() - 3 * MIN, step: "closed", main: { session: closed, file, name: "api work", workspace: "wA", cwd: folder }, role: { role: "main", pane: "wA:p40", tab: "wA:t40", workspace: "wA", file, at: 1 }, lineage: [file], runs: [], told: Date.now() });
		setRecording(world.stateDir, true, Date.now());
		const piece = takeWork(world.stateDir, { owner: { kind: "session", id: closed }, part: { origin: { kind: "give", device: DESK, team: TEAM, ref: "p_1" }, title: "Port the parser" }, now: Date.now() - 5 * MIN, main: true })!;
		endPiece(world.stateDir, piece.id, "done", Date.now() - 2 * MIN);
		world.herdr.onAgentStart = (pane, args) => void world.agent({ id: args[args.indexOf("--session-id") + 1]!, name: "main · api work", pane: pane.pane_id, env: { STRAW_BOSS_ROLE: "main" } }).start();
		const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
		await tower.start();
		const { main } = (await tower.tool("boss_open_main", { adopt: closed, sender: closed, request: "main_closed: main «api work»" })).details as { main: string };
		const mine = openPieces(world.stateDir).filter((p) => p.owners.some((o) => o.id === main));
		assert.deepEqual(mine.map((p) => p.parts.map((x) => [x.origin, x.title])), [[[{ kind: "give", device: DESK, team: TEAM, ref: "p_1", parent: piece.id }, "Port the parser"]]]);
	} finally { await world.stopAll(); }
});

// ---- The session gate: what a turn was begun by ----------------------------------------------------------------------------------------------------------

async function gate(fn: (g: { world: World; a: ReturnType<World["agent"]>; turn(source: string | undefined, mail?: unknown): Promise<void>; last(): Origin | undefined; settle(): Promise<void>; end(): void; now(): number; pass(ms: number): void }) => Promise<void>, on = true) {
	const world = new World();
	let off = 0;
	const now = () => Date.now() + off;
	try {
		if (on) setRecording(world.stateDir, true, Date.now());
		const a = world.agent({ id: "main-1", name: "docs-main", pane: "wA:p1", tab: "wA:t1", deps: { now } });
		await a.start();
		const turn = async (source: string | undefined, mail?: unknown) => {
			if (source) await a.fire("input", { text: "look at the disk", source });
			await a.fire("message_start", { message: mail ?? { role: "user", content: "look at the disk" } });
			await a.toolCall("bash");
		};
		await fn({ world, a, turn, now, pass: (ms) => void (off += ms), last: () => readPieces(world.stateDir).at(-1)?.parts[0]!.origin, settle: () => a.fire("agent_settled"), end: () => { for (const p of openPieces(world.stateDir)) rmSync(join(world.stateDir, "work", `${p.id}.json`)); } });
	} finally { await world.stopAll(); }
}

test("typed at the machine is `hand`, typed in a terminal view is that device's, and a turn that begins by itself is the machine's", () => gate(async (g) => {
	await g.turn("interactive");
	assert.deepEqual(g.last(), { kind: "hand" });
	await g.settle();
	g.end();
	noteKeys(g.world.stateDir, "wA:p1", DESK, Date.now());
	await g.turn("interactive");
	assert.deepEqual(g.last(), { kind: "operate", device: DESK });
	await g.settle();
	g.end();
	await g.a.toolCall("bash");
	assert.deepEqual(g.last(), { kind: "self" }, "a timer or a watch");
	await g.settle();
	g.end();
	await g.turn("extension");
	assert.deepEqual(g.last(), { kind: "self" }, "sb's own prompt");
}));

test("one piece for a session, however many turns; a turn that only talks takes up none", () => gate(async (g) => {
	await g.a.fire("input", { text: "hello", source: "interactive" });
	await g.a.fire("message_start", { message: { role: "user", content: "hello" } });
	await g.settle();
	assert.equal(g.last(), undefined, "no tool call: talk");
	await g.turn("interactive");
	await g.settle();
	await g.turn("extension");
	assert.equal(openPieces(g.world.stateDir).length, 1);
	assert.equal(openPieces(g.world.stateDir)[0]!.parts.length, 1);
}));

test("a `!` command takes up a piece as a tool call does", () => gate(async (g) => {
	await g.a.fire("user_bash", { command: "df -h", cwd: "/w" });
	assert.deepEqual(g.last(), { kind: "hand" });
}));

test("a message from another session here carries that session's sender; one from nobody known is `unknown`", () => gate(async (g) => {
	const giver = takeWork(g.world.stateDir, { owner: { kind: "session", id: "giver-1" }, part: { origin: { kind: "give", device: OTHER, ref: "p_x" } }, now: Date.now() })!;
	const mail = (from: string) => ({ role: "custom", customType: "intercom_message", details: { from: { id: from }, message: { content: { text: "please check" } } } });
	await g.turn(undefined, mail("giver-1"));
	assert.deepEqual(openPieces(g.world.stateDir).find((p) => p.owners[0]!.id === "main-1")!.parts[0]!.origin, { kind: "give", device: OTHER, ref: "p_x", parent: giver.id });
	await g.settle();
	g.end();
	await g.turn(undefined, mail("nobody-1"));
	assert.deepEqual(g.last(), { kind: "unknown" });
}));

/** A main with two waits of a teammate, the first of which it has just answered: no look has seen that. */
function answeredOne(stateDir: string, id: string, now: number) {
	mkdirSync(join(stateDir, "tower", "wZ"), { recursive: true });
	writeFileSync(join(stateDir, "tower", "wZ", "linkwaits.json"), JSON.stringify({ v: 1, next: 3, entries: ["done", "taken"].map((state, i) => ({ n: i + 1, dir: "in", kind: "wait", device: DESK, team: TEAM, wait: `m${i + 1}`, since: now, at: now, state })) }));
	for (const n of [1, 2]) takeWork(stateDir, { owner: { kind: "session", id }, part: { origin: { kind: "message", device: DESK, team: TEAM, ref: `m${n}` }, wait: `tower/wZ#${n}` }, now });
}

test("what a main has finished a moment ago does not go along with what it hands on, by an open or a message", async () => {
	const world = new World();
	try {
		setRecording(world.stateDir, true, Date.now());
		world.autoMains();
		const tower = world.tower("tower-wA", "wA:t7", "wA:p7");
		await tower.start();
		const a = world.agent({ id: "sender-1", name: "docs-main", pane: "wA:p1", tab: "wA:t1" });
		await a.start();
		await a.promote();
		answeredOne(world.stateDir, "sender-1", Date.now());
		await tower.tool("boss_open_main", { request: "Fix the export button", sender: "docs-main", label: "export" });
		assert.equal(openPieces(world.stateDir).find((p) => p.owners[0]!.id === "opened-wA:p101")!.parts[0]!.origin.ref, "m2");
	} finally { await world.stopAll(); }
	await gate(async (g) => {
		answeredOne(g.world.stateDir, "giver-1", g.now());
		await g.turn(undefined, { role: "custom", customType: "intercom_message", details: { from: { id: "giver-1" }, message: { content: { text: "please check" } } } });
		assert.equal(openPieces(g.world.stateDir).find((p) => p.owners[0]!.id === "main-1")!.parts[0]!.origin.ref, "m2");
	});
});

const head = (over: Partial<Stamp> & Pick<Stamp, "from" | "kind">, text: string) => stamp({ scope: "session", to: [{ name: "docs-main", id: "main-1", role: "session" }], reply: false, ...over }, text);
const towerA = { name: "tower", id: "sb-tower-wa", role: "tower" as const, workspace: "Alpha" }, server = { name: "straw boss", id: "sb-server-01234567", role: "session" as const };

test("work the tower forwards joins the main's open piece as a part of the one it is forwarded for", () => gate(async (g) => {
	const giver = takeWork(g.world.stateDir, { owner: { kind: "session", id: "giver-1" }, part: { origin: { kind: "give", device: OTHER, team: TEAM, ref: "p_x" } }, now: g.now() })!;
	await g.turn("interactive");
	await g.settle();
	await g.turn(undefined, { role: "custom", customType: "intercom_message", details: { from: { id: towerA.id }, message: { content: { text: head({ from: towerA, kind: "tower_reply", fwd: "0123456789abcdef", fwdFrom: "giver-1" }, "please take this too") } } } });
	assert.deepEqual(openPieces(g.world.stateDir).find((p) => p.owners[0]!.id === "main-1")!.parts.map((p) => p.origin), [{ kind: "hand" }, { kind: "give", device: OTHER, team: TEAM, ref: "p_x", parent: giver.id }]);
}));

test("what a teammate caused is the teammate's: its evidence request through the server, its wait through the tower; the server's own notices are the machine's", () => {
	const id = "ab12cd34".padEnd(32, "0"), wait = "c".repeat(32), of = (from: string, text: string) => mailOrigin(w.stateDir, { from, text });
	writeRun(w.stateDir, { v: 1, id, kind: "evidence", team: TEAM, from: OTHER, fromLabel: "lin", request: { kind: "evidence", name: "orders-db", query: "select 1", why: "check", tier: "normal", by: "docs-main" }, sentAt: 1, at: 1, state: "approval" });
	const evidence = (n: string) => head({ from: server, kind: "evidence_request" }, `evidence_request ${n} from lin · docs-main · target orders-db\nselect 1`);
	assert.deepEqual(of(server.id, evidence("ab12cd34")), { kind: "job", device: OTHER, team: TEAM, ref: id });
	assert.deepEqual(of(server.id, evidence("99999999")), { kind: "unknown" }, "a request no record holds");
	assert.deepEqual(of(server.id, head({ from: server, kind: "capacity_notice" }, "Given p_1: checks.")), { kind: "self" });
	for (const [ws, device, ref] of [["wA", DESK, wait], ["wB", OTHER, "d".repeat(32)]] as const) {
		mkdirSync(join(w.stateDir, "tower", ws), { recursive: true });
		writeFileSync(join(w.stateDir, "tower", ws, "linkwaits.json"), JSON.stringify({ v: 1, next: 4, entries: [{ n: 3, dir: "in", wait: ref, kind: "wait", device, team: TEAM, label: "desk", short: device.slice(0, 6), owner: "", what: "the report", text: "", since: 1, at: 1, state: "told" }] }));
	}
	const told = (n: string, short: string) => head({ from: towerA, kind: "link_wait", wait: n, peer: { label: "desk", short } }, "desk waits on you");
	assert.deepEqual(of(towerA.id, told("L3", DESK.slice(0, 6))), { kind: "message", device: DESK, team: TEAM, ref: wait });
	assert.deepEqual(of(towerA.id, told("L3", OTHER.slice(0, 6))), { kind: "unknown" }, "another workspace's wait of the same number");
	assert.deepEqual(of(towerA.id, told("L9", DESK.slice(0, 6))), { kind: "unknown" });
	mkdirSync(join(w.stateDir, "head"), { recursive: true });
	writeFileSync(join(w.stateDir, "head", "linkwaits.json"), JSON.stringify({ v: 1, next: 4, entries: [{ n: 3, dir: "in", wait, kind: "wait", device: DESK, team: TEAM, label: "desk", short: DESK.slice(0, 6), owner: "", what: "the report", text: "", since: 1, at: 1, state: "told" }] }));
	assert.deepEqual([of("sb-head", told("L3", DESK.slice(0, 6))).ref, of("sb-head-01234567", told("L3", DESK.slice(0, 6)))], [wait, { kind: "unknown" }], "the head's own ledger, and not that of another server's head");
});

test("a wait that an ally run escalated joins the main it is told to, with the run's sender; an answer to the main's own question starts a turn of the work it asked for", () => gate(async (g) => {
	const work = { kind: "message" as const, device: DESK, team: TEAM, ref: "m1", parent: "0123456789abcdef" }, dir = join(g.world.stateDir, "tower", "wA");
	mkdirSync(dir, { recursive: true });
	const entry = { dir: "in", device: DESK, team: TEAM, label: "desk", short: DESK.slice(0, 6), owner: "", what: "merge !13", text: "", since: 1, at: 1, state: "told", work };
	writeFileSync(join(dir, "linkwaits.json"), JSON.stringify({ v: 1, next: 3, entries: [{ n: 1, kind: "wait", ...entry }, { n: 2, kind: "notice", ...entry }] }));
	const mail = (kind: "link_wait" | "link_wait_state", wait: string) => ({ role: "custom", customType: "intercom_message", details: { from: { id: towerA.id }, message: { content: { text: head({ from: towerA, kind, wait, peer: { label: "desk", short: DESK.slice(0, 6) } }, "look") } } } });
	const mine = () => readPieces(g.world.stateDir).filter((p) => p.owners[0]!.id === "main-1"), origins = () => mine().at(-1)!.parts.map((p) => p.origin);
	await g.turn("interactive");
	await g.settle();
	await g.turn(undefined, mail("link_wait", "L2"));
	await g.settle();
	assert.deepEqual(origins(), [{ kind: "hand" }], "a notice asks for no work");
	await g.turn(undefined, mail("link_wait", "L1"));
	await g.settle();
	assert.deepEqual([origins(), mine().at(-1)!.parts[1]!.title], [[{ kind: "hand" }, work], "merge !13"]);
	endPiece(g.world.stateDir, mine().at(-1)!.id, "done", g.now());
	await g.turn(undefined, mail("link_wait_state", "L9"));
	assert.deepEqual([mine().length, origins()[0]!.kind, origins()[0]!.parent], [2, "unknown", mine()[0]!.id], "of several senders nobody is named, and every id goes along");
}));

test("a piece that could not be written is taken up at a later tool call of the turn; when only a turn of another cause can, nobody knows whose it is", () => gate(async (g) => {
	const dir = join(g.world.stateDir, "work"), failing = async (fn: () => Promise<void>) => { chmodSync(dir, 0o500); try { await fn(); } finally { chmodSync(dir, 0o700); } };
	await failing(() => g.turn("interactive"));
	assert.equal(g.last(), undefined);
	await g.a.toolCall("bash");
	assert.equal(g.last(), undefined, "not at each call: a stuck lock would hold every one up");
	g.pass(5000);
	await g.a.toolCall("bash");
	assert.deepEqual(g.last(), { kind: "hand" });
	await g.settle();
	g.end();
	await failing(() => g.turn("interactive"));
	await g.settle();
	await g.a.toolCall("bash");
	assert.deepEqual(g.last(), { kind: "unknown" }, "a timer's turn does not make his work the machine's own");
}));

test("what the look recorded of a turn that had called no tool yet gets the turn's cause at its first one; an earlier turn's stays as it is", () => gate(async (g) => {
	const looked = () => takeWork(g.world.stateDir, { owner: { kind: "session", id: "main-1" }, part: { origin: { kind: "unknown" } }, now: g.now(), fresh: true })!;
	await g.a.fire("input", { text: "think about it", source: "interactive" });
	await g.a.fire("message_start", { message: { role: "user", content: "think about it" } });
	g.pass(2 * MIN);
	const { id } = looked();
	await g.a.toolCall("bash");
	assert.deepEqual([openPieces(g.world.stateDir).map((p) => p.id), g.last()], [[id], { kind: "hand" }]);
	await g.settle();
	g.end();
	looked();
	g.pass(1000);
	await g.turn("interactive");
	assert.deepEqual(g.last(), { kind: "unknown" });
}));

for (const reason of ["quit", "new", "resume", "fork", "reload"]) test(`a session without a role record that ends by ${reason} ${reason === "reload" ? "keeps its piece" : "has left its piece as done"}; a main's record says it instead`, () => gate(async (g) => {
	await g.turn("interactive");
	await g.a.stop(reason);
	assert.equal(readPieces(g.world.stateDir).at(-1)!.left, reason === "reload" ? undefined : "done");
	const b = g.world.agent({ id: "main-2", name: "api-main", pane: "wA:p2", tab: "wA:t2", deps: { now: g.now } });
	await b.start();
	await b.promote();
	await b.toolCall("bash");
	await b.stop(reason);
	const piece = readPieces(g.world.stateDir).find((p) => p.owners[0]!.id === "main-2")!;
	assert.deepEqual([piece.main, piece.left], [true, undefined]);
}));

test("on a computer that is not unattended the gate writes nothing", () => gate(async (g) => {
	noteKeys(g.world.stateDir, "wA:p1", DESK, Date.now());
	await g.turn("interactive");
	assert.deepEqual(readPieces(g.world.stateDir), []);
}, false));

test("keys in a terminal view: taken once, within 20 seconds; a colleague's turn an hour after the boss's keys is `hand`", () => {
	const t = w.now(), keys = (at: number) => takeKeys(w.stateDir, "w1:p1", at);
	noteKeys(w.stateDir, "w1:p1", DESK, t);
	assert.deepEqual(keys(t + KEYS_MS), { kind: "operate", device: DESK });
	assert.deepEqual(keys(t + 60 * MIN), { kind: "hand" }, "his turn took them");
	noteKeys(w.stateDir, "w1:p1", DESK, t);
	assert.deepEqual(keys(t + KEYS_MS + 1), { kind: "unknown" }, "keys no turn took in time: nobody can tell");
	assert.deepEqual(keys(t + KEYS_MS + 2), { kind: "hand" }, "only the first after them");
	noteKeys(w.stateDir, "w1:p1", DESK, t);
	noteKeys(w.stateDir, "w1:p1", OTHER, t + 1);
	assert.deepEqual(keys(t + 2), { kind: "unknown" }, "two devices' keys together are neither's");
	const back = noteKeys(w.stateDir, "w1:p1", DESK, t);
	back();
	assert.deepEqual(keys(t + 1), { kind: "hand" }, "a refused write leaves no note");
	noteKeys(w.stateDir, "w1:p2", DESK, t);
	assert.deepEqual(keys(t + 1), { kind: "hand" }, "another pane's keys are not this one's");
});

test("in a terminal view each key that submits is noted before it goes, Alt+Enter as Enter; a refused one leaves nothing, and one whose text stayed in the editor does", async () => {
	let status = 200, error: string | undefined;
	const box = operateWorld({ typing: (pane, device) => noteKeys(w.stateDir, pane, device, w.now()), request: () => ({ status, body: error ? { error } : { ok: true } }) }), c = await box.open(alice, TEAM_A);
	let n = 0;
	const after = async (route: "keys" | "input", body: Record<string, unknown>) => { box.req(c, `r${++n}`, "POST", ["sessions", "a-main", route], body); await box.pump(); assert.ok(box.rep(c, `r${n}`)); return takeKeys(w.stateDir, "pane-a-main", w.now()); };
	const his = { kind: "operate", device: alice.id }, hand = { kind: "hand" };
	assert.deepEqual([await after("input", { text: "go on" }), await after("keys", { key: "enter", stream: "x" }), await after("keys", { key: "alt+enter", stream: "x" })], [his, his, his]);
	assert.deepEqual([await after("keys", { key: "left", stream: "x" }), await after("keys", { text: "go", stream: "x" })], [hand, hand], "keys that submit nothing");
	for (const no of [403, 409, 429]) { status = no; error = "no"; assert.deepEqual(await after("keys", { key: "alt+enter", stream: "x" }), hand, String(no)); }
	status = 409;
	error = "partial_input";
	assert.deepEqual(await after("input", { text: "go on" }), his);
});

// ---- Sessions of an older sb, and a disk that fails -------------------------------------------------------------------------------------------------------

test("a session that ran before the update is `unknown`; one opened for a device names it only when the route and its pane agree", async () => {
	const [plain, both, token] = [sid(1), sid(2), sid(3)];
	w.main(plain, { status: "working" });
	w.main(both, { status: "working", tokens: { sb_opened_by: `link:${DESK}` } });
	w.openedFor(both, DESK, TEAM);
	w.main(token, { status: "working", tokens: { sb_opened_by: `link:${DESK}` } });
	await w.look();
	assert.deepEqual([plain, both, token].map((id) => w.piece(id)!.parts[0]!.origin), [{ kind: "unknown" }, { kind: "message", device: DESK, team: TEAM }, { kind: "unknown" }]);
	assert.deepEqual([plain, both].map((id) => w.piece(id)!.team), [{ box: true }, { team: TEAM }]);
});

test("recording that fails stops nothing: the claim stands, and the look records the work as `unknown` when it finds the session at work without a piece twice", async () => {
	const a = w.main(sid(1), { status: "working" }), plain = w.main(sid(2), { role: "member", tokens: { sb_role: undefined as never } }), dir = join(w.stateDir, "work");
	w.todos(plain, 1);
	for (const id of [a, plain]) noteGate(w.stateDir, id);
	mkdirSync(join(dir, "locks"), { recursive: true });
	chmodSync(dir, 0o500);
	chmodSync(join(dir, "locks"), 0o500);
	try {
		assert.ok("key" in reserveTicket(w.stateDir, { cwd: w.checkout, ticket: "HBR-9", session: a, now: w.now() }));
	} finally { chmodSync(dir, 0o700); chmodSync(join(dir, "locks"), 0o700); }
	await w.look();
	assert.deepEqual(w.open(), [], "it may be about to open its own");
	w.todos(plain, 1);
	await w.look(MIN);
	assert.deepEqual([a, plain].map((id) => w.piece(id)!.parts[0]!.origin), [{ kind: "unknown" }, { kind: "unknown" }], "a main at work, and a session with an open todo");
});

test("a file of another shape or a later version is left alone and shown as nothing", async () => {
	const a = w.main(sid(1)), p = w.take(a), file = join(w.stateDir, "work", `${p.id}.json`);
	for (const text of ["{", JSON.stringify({ ...p, v: 2 }), JSON.stringify({ ...p, parts: [] }), JSON.stringify({ ...p, parts: [{ origin: { kind: "boss" }, at: 1 }] }), JSON.stringify({ ...p, parts: [{ origin: { kind: "self", sent: [{ ref: "m1" }] }, at: 1 }] }), JSON.stringify({ ...p, parts: [{ origin: { kind: "self", teams: "ab" }, at: 1 }] })]) {
		writeFileSync(file, `${text}\n`);
		assert.deepEqual(readPieces(w.stateDir), []);
	}
});
