import assert from "node:assert/strict";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { receivedItem, type PoolWire } from "../src/link/pool.ts";
import { giveOf } from "../src/pool/give.ts";
import { claimItem, findItem, poolKey, postItem, putItem } from "../src/pool/store.ts";
import { reserveTicket } from "../src/pool/tickets.ts";
import { giveTick } from "../src/server/gives.ts";
import { createPoolBox } from "../src/server/poolbox.ts";
import { createPoolLink } from "../src/pool/away.ts";
import { callControl } from "../src/server/socket.ts";
import { readRun } from "../src/server/towerrunstore.ts";
import { joined, MAX_PARTS, type Origin, runOwner, senderKey } from "../src/work/piece.ts";
import { KEYS_MS, noteKeys, openPieces, readPieces, setRecording, takeKeys, takeWork } from "../src/work/store.ts";
import { World } from "./fakes.ts";
import { DEVICES } from "./link/scenario.ts";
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

test("a given item joins the main that takes it, from its device", async () => {
	const main = w.main(sid(1)), id = "p_cccccccccc";
	const it = receivedItem({ give: giveOf({ device: "lab", to: "main 001", brief: "run checks", what: "checks", points: 2, check: "test" }), repo: "harbor-api", task: { subject: "checks" }, posted: { at: 1 } } as never, { item: id, pushId: "3".repeat(32), team: TEAM, device: DESK, project: w.checkout, label: "desk", now: w.now() });
	putItem(w.stateDir, w.checkout, id, () => ({ ...it, from: { ...it.from!, confirmed: w.now() } }));
	const deps = { stateDir: w.stateDir, now: w.now, log() {}, checkReceived: () => undefined, reports: () => ({ box: "lab", facts: [{ session: main, name: "main 001", role: "main" as const }], cwd: () => w.checkout, allowed: () => true, tell: async () => "delivered" as const }), send: async () => {}, open: async () => { throw new Error("unexpected"); } };
	await giveTick(deps as never, findItem(w.stateDir, id)!.item, async (_x, why) => assert.fail(why));
	assert.deepEqual(w.piece(main)!.parts.map((p) => [p.origin, p.title]), [[{ kind: "give", device: DESK, team: TEAM, ref: id }, "checks"]]);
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

test("the item of a second sender joins the open piece as a part, and settled parts make room without losing a sender", () => {
	const a = w.main(sid(1)), key = poolKey(w.checkout).key;
	w.take(a, { kind: "message", device: DESK, team: TEAM, ref: "m1" });
	for (const [id, device] of [["p_eeeeeeeeee", OTHER], ["p_ffffffffff", DESK]] as const) {
		const it = receivedItem({ repo: "harbor-api", task: { subject: id }, posted: { at: 1 } } as never, { item: id, pushId: "4".repeat(32), team: TEAM, device, project: w.checkout, label: "x", now: w.now() });
		putItem(w.stateDir, w.checkout, id, () => ({ ...it, from: { ...it.from!, confirmed: w.now() } }));
		assert.ok("item" in claimItem(w.stateDir, key, id, { by: a, now: w.now(), checkReceived: () => undefined }));
	}
	assert.equal(w.open().length, 1);
	assert.deepEqual(w.piece(a)!.parts.map((p) => p.origin.device), [DESK, OTHER, DESK]);
	let p = w.piece(a)!;
	p = { ...p, parts: p.parts.map((x) => ({ ...x, done: 1 })) };
	for (let i = 0; i < 2 * MAX_PARTS; i++) p = joined(p, { origin: { kind: "ticket", ref: `T-${i}` }, ticket: `T-${i}`, at: i, done: 1 });
	assert.deepEqual([p.parts.length, p.dropped, p.parts[0]!.origin.ref], [MAX_PARTS, MAX_PARTS + 3, "m1"], "the first names the row");
	assert.deepEqual([...new Set(p.parts.map((x) => senderKey(x.origin)))].sort(), ["self", `device:${DESK}`, `device:${OTHER}`].sort());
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

// ---- The session gate: what a turn was begun by ----------------------------------------------------------------------------------------------------------

async function gate(fn: (g: { world: World; a: ReturnType<World["agent"]>; turn(source: string | undefined, mail?: unknown): Promise<void>; last(): Origin | undefined; settle(): Promise<void>; end(): void }) => Promise<void>, on = true) {
	const world = new World();
	try {
		if (on) setRecording(world.stateDir, true, Date.now());
		const a = world.agent({ id: "main-1", name: "docs-main", pane: "wA:p1", tab: "wA:t1" });
		await a.start();
		const turn = async (source: string | undefined, mail?: unknown) => {
			if (source) await a.fire("input", { text: "look at the disk", source });
			await a.fire("message_start", { message: mail ?? { role: "user", content: "look at the disk" } });
			await a.toolCall("bash");
		};
		await fn({ world, a, turn, last: () => readPieces(world.stateDir).at(-1)?.parts[0]!.origin, settle: () => a.fire("agent_settled"), end: () => { for (const p of openPieces(world.stateDir)) rmSync(join(world.stateDir, "work", `${p.id}.json`)); } });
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

test("recording that fails stops nothing: the claim stands, and the look records the work as `unknown`", async () => {
	const a = w.main(sid(1), { status: "working" }), dir = join(w.stateDir, "work");
	mkdirSync(join(dir, "locks"), { recursive: true });
	chmodSync(dir, 0o500);
	chmodSync(join(dir, "locks"), 0o500);
	try {
		assert.ok("key" in reserveTicket(w.stateDir, { cwd: w.checkout, ticket: "HBR-9", session: a, now: w.now() }));
	} finally { chmodSync(dir, 0o700); chmodSync(join(dir, "locks"), 0o700); }
	assert.equal(w.piece(a), undefined);
	await w.look();
	assert.deepEqual(w.piece(a)!.parts[0]!.origin, { kind: "unknown" });
});

test("a file of another shape or a later version is left alone and shown as nothing", async () => {
	const a = w.main(sid(1)), p = w.take(a), file = join(w.stateDir, "work", `${p.id}.json`);
	for (const text of ["{", JSON.stringify({ ...p, v: 2 }), JSON.stringify({ ...p, parts: [] }), JSON.stringify({ ...p, parts: [{ origin: { kind: "boss" }, at: 1 }] })]) {
		writeFileSync(file, `${text}\n`);
		assert.deepEqual(readPieces(w.stateDir), []);
	}
});
