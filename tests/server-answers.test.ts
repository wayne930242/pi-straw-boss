import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { inTurn, openQuestions, registerAskRows, rowsTurn } from "../src/askrows.ts";
import { ASK_ROWS_EVENT, type AskRowV1 } from "../src/asktypes.ts";
import { worldOf } from "../src/herdr.ts";
import { type Net, netSource, tookMs } from "../src/net.ts";
import { STOP_MS } from "../src/rest.ts";
import { type AskOpsDeps, startAsks } from "../src/server/askops.ts";
import { carsReply, startCars } from "../src/server/carops.ts";
import { fileOf, type ServerRecord, secretDir, slotOf, writeRecord } from "../src/server/record.ts";
import { callControl, endpointFor, PROTOCOL, proofOf, type Reply, type Request } from "../src/server/socket.ts";
import { callServer } from "../src/server-call.ts";
import type { Kit } from "../src/state.ts";
import { carLink } from "../src/traincar.ts";
import { World } from "./fakes.ts";
import { parkRig } from "./park-rig.ts";
import { TowerWorld } from "./tower-world.ts";

// The sb server on a busy Mac (docs/how-it-works.md, A slow sb server): on 2026-12-31 one reading of the net took 569 and 730 s, and what waited for it stood still. A slow reading holds up nothing that can be answered without it, and an old
// reading calls nobody stopped and closes nothing.

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)); };
/** What a promise gave by the time the event loop has nothing left to do for it, or "held". */
const now = async <T>(p: Promise<T>): Promise<T | "held"> => { let got: { v: T } | undefined; void p.then((v) => void (got = { v }), () => {}); await settle(); return got ? got.v : "held"; };
function gate() { let open!: () => void; const held = new Promise<void>((done) => (open = done)); return { held, open }; }
const net = (units: string[]): Net => ({ bases: [{ id: "wA", label: "Alpha", mark: "idle", tower: null, outposts: [], outside: [], tabs: [{ id: "wA:t1", label: "docs", units: units.map((key) => ({ id: key, key, control: true, name: `${key}-name`, role: "main" as const, mark: "idle" as const, subs: [] })) }] }] });

// --- the reading itself (src/net.ts) ----------------------------------------------------------------------------------------------------------------------------------------------------------------------

test("readings asked for while one runs share the one that comes after it: a pile of callers never puts a reading each before the page's own", async () => {
	const gates = [gate(), gate(), gate()];
	let begun = 0;
	const source = netSource({ run: async () => "{}", sessions: async () => [], world: async () => { await gates[begun++]?.held; return { panes: [], workspaces: [], tabs: [] }; } });
	const first = source.read();
	await settle();
	assert.equal(begun, 1);
	const later = Array.from({ length: 30 }, () => source.read());
	gates[0]!.open();
	const one = await first;
	await settle();
	assert.equal(begun, 2, "one more reading has begun");
	const last = source.read(); // asked for after the second began: that one may not show what changed since
	gates[1]!.open(); gates[2]!.open();
	const nets = await Promise.all(later);
	assert.equal(new Set(nets).size, 1, "the thirty share it");
	assert.notEqual(nets[0], one, "and it began after they asked");
	assert.notEqual(await last, nets[0]);
	assert.equal(begun, 3);
});

// --- the questions' rows (src/server/askops.ts) -------------------------------------------------------------------------------------------------------------------------------------------------------------

let root = "", stops: (() => void)[] = [];
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "psb-answers-"))));
afterEach(() => { for (const stop of stops) stop(); stops = []; rmSync(root, { recursive: true, force: true }); });

/** The Asks over a net whose readings the test ends, on a clock and timers it moves. */
function asks(over: Partial<AskOpsDeps> = {}) {
	let at = 1_000_000;
	const reads: ((n: Net) => void)[] = [], listeners = new Set<(n: Net) => void>(), timers = new Set<{ due: number; fn: () => void }>();
	const told = (n: Net) => (listeners.forEach((cb) => cb(n)), n);
	const watch = { onRead: (cb: (n: Net) => void) => (listeners.add(cb), () => void listeners.delete(cb)), read: () => new Promise<Net>((done) => void reads.push((n) => done(told(n)))), lookup: () => undefined };
	const ops = startAsks({ slot: { dir: root }, now: () => at, watch: () => watch, log: () => {}, timer: (ms, fn) => { const t = { due: at + ms, fn }; timers.add(t); return () => void timers.delete(t); }, ...over });
	stops.push(ops.stop);
	const ask = (r: Record<string, unknown>) => ops.reply(r as unknown as Request)!;
	return {
		ops, told, reads, ask, rows: (session = "main-1", more: object = {}) => ask({ cmd: "asks-rows", session, ...more }),
		pass: (ms: number) => { at += ms; for (const t of [...timers]) if (t.due <= at && timers.delete(t)) t.fn(); },
	};
}
const question = { subject: "Deploy MP-1 now?", questions: [{ question: "Deploy MP-1 now?", options: ["Deploy", "Wait"] }] };
const ids = (r: Awaited<ReturnType<ReturnType<typeof asks>["ask"]>> | "held") => (r === "held" ? r : (r.rows as AskRowV1[] | undefined)?.map((x) => x.id));

test("a reading that does not return: after two seconds the rows come from the last one, with its age, and every later question is answered at once; one reading serves them all, and what it brings serves the next question", async () => {
	const w = asks();
	w.told(net(["main-1", "main-2"]));
	await w.ask({ cmd: "ask-open", session: "main-1", name: "docs", ask: question });
	w.pass(60_000);
	const waiting = Array.from({ length: 30 }, (_, i) => w.rows(`main-${i}`));
	assert.equal(await now(waiting[0]!), "held", "a new reading is given its two seconds");
	w.pass(2_000);
	const got = await now(Promise.all(waiting));
	assert.notEqual(got, "held");
	const mine = (got as Awaited<(typeof waiting)[0]>[])[1]!;
	assert.deepEqual([mine.ok, ids(mine), mine.ageMs, (mine.rows as AskRowV1[])[0]!.mine], [true, ["Q1"], 62_000, true]);
	w.pass(30_000);
	const later = await now(w.rows());
	assert.deepEqual([ids(later), (later as { ageMs?: number }).ageMs], [["Q1"], 92_000]);
	await w.ask({ cmd: "ask-open", session: "main-2", name: "api", ask: question });
	assert.deepEqual(ids(await now(w.rows())), ["Q1", "Q2"], "the store's own questions are always the newest");
	assert.equal(w.reads.length, 1, "nobody asked for a second reading");
	w.reads[0]!(net(["main-1", "main-2"]));
	await settle();
	const fresh = await now(w.rows());
	assert.equal((fresh as { ageMs?: number }).ageMs, 0);
	assert.equal(w.reads.length, 1);
});

test("before the first reading ever the answer says so, and never passes for a list with nothing in it", async () => {
	const w = asks(), waiting = w.rows();
	assert.equal(await now(waiting), "held");
	w.pass(2_000);
	const got = await waiting;
	assert.deepEqual([got.ok, got.unread, got.rows], [false, true, undefined]);
	assert.match(String(got.error), /has not read the net yet/);
	w.reads[0]!(net(["main-1"]));
	await settle();
	assert.equal((await w.rows()).ok, true);
});

const stopped = (n: Net, end: number) => { Object.assign(n.bases[0]!.tabs[0]!.units[0]!, { rest: { why: "stopped", end, n: 1 } }); return n; };
test("from an old reading nobody is called stopped: not while the new one is late, and not from one that was late itself", async (t) => {
	const w = asks(), end = 1_000_000 - 2 * STOP_MS, idle = { idle: true };
	w.told(stopped(net(["main-1"]), end));
	assert.equal((await w.rows("main-1", idle)).stopped, end, "a reading of this moment does");
	w.pass(60_000);
	const waiting = w.rows("main-1", idle);
	w.pass(2_000);
	assert.equal(await now(waiting), "held", "the idle question waits for the reading it needs");
	w.pass(8_000);
	const late = await now(waiting);
	assert.notEqual(late, "held");
	assert.deepEqual([(late as { ok: boolean }).ok, (late as { stopped?: number }).stopped], [true, undefined]);
	// A reading that took 12 s ends now: it shows its main as it was 12 s ago.
	t.mock.timers.enable({ apis: ["Date"], now: 5_000 });
	const slow = await netSource({ run: async () => "{}", sessions: async () => [], world: async () => (t.mock.timers.tick(12_000), { panes: [], workspaces: [], tabs: [] }) }).read();
	assert.equal(tookMs(slow), 12_000);
	slow.bases.push(...stopped(net(["main-1"]), end).bases);
	w.reads[0]!(slow);
	await settle();
	const after = await now(w.rows("main-1", idle));
	assert.deepEqual([(after as { ageMs?: number }).ageMs, (after as { stopped?: number }).stopped], [12_000, undefined]);
	w.told(stopped(net(["main-1"]), end));
	assert.equal((await w.rows("main-1", idle)).stopped, end);
});

test("an answer is judged by its digest, whatever reading the list came from", async () => {
	const w = asks();
	w.told(net(["main-1"]));
	const rec = (await w.ask({ cmd: "ask-open", session: "main-1", name: "docs", ask: question })).ask as { id: string; digest: string };
	w.pass(60_000);
	void w.rows();
	w.pass(2_000);
	const say = (digest: string, answerId: string) => w.ask({ cmd: "ask-answer", id: rec.id, answerId: answerId.repeat(16), digest, replies: [{ choices: [0] }], by: "terminal" });
	assert.notEqual((await say("0".repeat(rec.digest.length), "a")).status, 200, "the digest of another question");
	assert.equal(w.ops.store.get(rec.id)!.state, "open");
	assert.equal((await say(rec.digest, "b")).status, 200, "and no reading is waited for");
});

test("a burst of questions reads each card once, not once a session", async () => {
	const card = { type: "action", lang: "en", happened: "h", do: "Look at it", from: { key: "main-1", name: "m", role: "main" } };
	const waits = net(["main-1"]);
	(waits.bases[0] as { tower: unknown }).tower = { id: "tw", key: "tw", name: "tower", mark: "idle", subs: [], service: { memory: { bossWaits: [{ id: "W7", text: "t", at: new Date(500).toISOString(), card }] } } };
	let looks = 0;
	const w = asks({ cardOpen: () => (looks++, true) });
	w.told(waits);
	w.pass(60_000);
	const burst = Array.from({ length: 40 }, () => w.rows());
	w.pass(2_000);
	for (const r of await Promise.all(burst)) assert.equal((r.rows as AskRowV1[]).length, 1);
	assert.equal(looks, 1);
	await w.rows();
	assert.equal(looks, 2, "the next question reads it again");
});

// --- the cars' rows (src/server/carops.ts) ----------------------------------------------------------------------------------------------------------------------------------------------------------------

test("cars-rows: when the todos' moves are late the rows go out without them, and the session asks for the moves again with its next question", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const held = gate(), cars = { book: {} as never, notices: {} as never, rows: () => [{ id: "c1" }] as never, todos: { ask: async () => { await held.held; return { moves: [{ id: "m1" }], landed: [] }; } } as never };
	const asked = () => carsReply(cars, { cmd: "cars-rows", session: "main-1", todos: true, links: [] })!, first = asked();
	assert.equal(await now(first), "held");
	t.mock.timers.tick(2_000);
	const got = await now(first);
	assert.notEqual(got, "held");
	const { ok, cars: rows, moves } = got as Reply;
	assert.deepEqual([ok, rows, moves], [true, [{ id: "c1" }], undefined]);
	held.open();
	assert.deepEqual((await asked()).moves, [{ id: "m1" }]);
});

test("cars-rows: who took over from whom is read once for all the holders a question asks about", async (t) => {
	let at = 1_000_000, reads = 0;
	const { readdir } = fsp;
	t.mock.method(fsp, "readdir", (...args: Parameters<typeof readdir>) => { if (String(args[0]).endsWith("roles")) reads++; return Reflect.apply(readdir, fsp, args); });
	syncBuiltinESMExports();
	t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
	const { todos } = startCars({ slot: slotOf(root), stops, client: () => undefined, now: () => at, startOf: () => undefined, log: () => {}, run: async () => "{}" });
	const heir = (id: string) => (todos as unknown as { heir(id: string): Promise<string> }).heir(id), before = reads;
	for (let i = 0; i < 30; i++) assert.equal(await heir(`main-${i}`), `main-${i}`);
	assert.equal(reads - before, 1);
	at += 1_000;
	await heir("main-30");
	assert.equal(reads - before, 2, "and again a second later");
});

// --- the server: hello, train_car's registration, the guard's check --------------------------------------------------------------------------------------------------------------------------------------------

test("a reading that never returns, at the server: hello, the registration of train_car and the guard's read answer, and the questions' rows say the net was not read yet, then come with the age of the last reading", async () => {
	const tw = new TowerWorld();
	const pid = 4242, session = "main-1", pane = "wA:p1";
	let hold = gate(), skew = 0, worlds = 0;
	try {
		tw.herdr.panes.push({ pane_id: pane, tab_id: "wA:t1", workspace_id: "wA", tokens: { sb_role: "main" }, processes: [{ name: "node", pid, argv0: "pi" }] } as never);
		tw.sessions = [{ id: session, name: "docs", status: "idle", herdrLocation: { status: "current", workspace: { id: "wA", label: "Alpha" }, tab: { id: "wA:t1", label: "work" }, paneId: pane } }] as never;
		const run = tw.herdr.runFor("none"), world = worldOf(run), base = tw.options().options;
		const s = await tw.start({ now: () => Date.now() + skew, startOf: (p) => `T-${p}`, herdr: { ...base.herdr, run, world: async (tabsOf?: string) => { worlds++; await hold.held; return world(tabsOf); } } });
		await s.handle.ready;
		const secret = tw.record()!.secret, call = (cmd: Record<string, unknown>) => callControl(s.handle.endpoint, secret, cmd as { cmd: string });
		const unread = (await call({ cmd: "asks-rows", session })).reply!;
		assert.ok(worlds > 0, "a reading is under way");
		assert.deepEqual([unread.ok, unread.unread], [false, true], String(unread.error));
		assert.equal((await callControl(s.handle.endpoint, secret, undefined)).hello.pid, s.pid, "hello");
		const registered = (await call({ cmd: "cars-register", session, pid, started: `T-${pid}`, pane, request: "a".repeat(64) })).reply!;
		assert.equal(registered.ok, true, String(registered.error));
		assert.equal((await call({ cmd: "cars-check", secret: registered.secret })).reply!.ok, true);
		const read = (await call({ cmd: "cars-read", project: "acme", secret: registered.secret })).reply!;
		assert.deepEqual([read.ok, read.cars], [true, []], String(read.error));
		hold.open();
		let seen = unread;
		while (!seen.ok) seen = (await call({ cmd: "asks-rows", session })).reply!; // the reading ends in its own time
		assert.deepEqual(seen.rows, []);
		hold = gate();
		skew = 60_000;
		const old = (await call({ cmd: "asks-rows", session })).reply!;
		assert.deepEqual([old.ok, old.rows, old.stopped], [true, [], undefined], String(old.error));
		assert.ok((old.ageMs as number) >= 60_000, `aged ${String(old.ageMs)} ms`);
	} finally {
		hold.open();
		await tw.close();
	}
});

/** A server that keeps its hello back on the first `late` connections, as one under load does. */
async function lateServer(t: TestContext, late: number) {
	const env = { HOME: root, PI_CODING_AGENT_DIR: join(root, "agent") }, stateDir = join(root, "agent", "straw-boss"), slot = slotOf(stateDir, env), path = endpointFor(slot), secret = "s".repeat(64), nonce = "ab".repeat(16), sockets = new Set<Socket>(), asked: string[] = [];
	let connections = 0;
	const server = createServer((conn) => {
		const n = ++connections;
		sockets.add(conn);
		conn.on("close", () => sockets.delete(conn)).on("error", () => {});
		let buffer = "";
		conn.setEncoding("utf8").on("data", (chunk: string) => {
			buffer += chunk;
			for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
				const frame = JSON.parse(buffer.slice(0, at)) as Record<string, string>;
				buffer = buffer.slice(at + 1);
				if (frame.cmd === "hello") n > late && conn.write(`${JSON.stringify({ ok: true, v: PROTOCOL, nonce, proof: proofOf(secret, "server", frame.nonce!, nonce) })}\n`);
				else if (frame.cmd === "auth") conn.write(`${JSON.stringify({ ok: true, pid: process.pid })}\n`);
				else (asked.push(frame.cmd!), conn.write(`${JSON.stringify({ ok: false, error: "refused by the server" })}\n`));
			}
		});
	});
	secretDir(slot.dir);
	await new Promise<void>((done) => server.listen(path, done));
	t.after(() => new Promise<void>((done) => { for (const s of sockets) s.destroy(); server.close(() => done()); }));
	writeRecord(slot, { pid: process.pid, started: "T", version: "0.44.0", herdr: slot.herdr, mode: "detached", desk: false, intercom: { transport: "default" }, log: fileOf(slot, "log"), socket: path, secret, intercomId: "sb-server-00000000" } as ServerRecord);
	return { env, stateDir, asked, connections: () => connections };
}
test("train_car and the guard ask a server whose hello comes late again, and send the request once; a poll that comes again by itself does not", async (t) => {
	const s = await lateServer(t, 3);
	assert.equal(await callServer(s.env, s.stateDir)({ cmd: "asks-rows", session: "main-1" }, 100), undefined);
	assert.equal(s.connections(), 1, "the poll asks once");
	assert.deepEqual(await callServer(s.env, s.stateDir, { load: () => 0, helloMs: 100 })({ cmd: "cars-check", secret: "x" }), { ok: false, error: "refused by the server" }, "the server's own refusal comes back as it is");
	assert.deepEqual([s.asked, s.connections()], [["cars-check"], 4]);
});
test("the link of a session's train_car and guard is the patient one", async (t) => {
	const s = await lateServer(t, 1), kit = { cfg: { env: s.env, server: {} }, guiDir: s.stateDir, pi: { on() {} }, me: () => "main-1", s: { at: { paneId: "wA:p1" } } } as unknown as Kit;
	await assert.rejects(carLink(kit, [], { load: () => 0, helloMs: 100 }).client.ensure(), /refused by the server/, "the server's word, not that it did not answer");
	assert.equal(s.connections(), 2);
});
test("nobody answered: a patient caller gets nothing, never an answer it could take for the server's", async (t) => {
	const s = await lateServer(t, Infinity);
	assert.equal(await callServer(s.env, s.stateDir, { load: () => 0, helloMs: 50, patienceMs: 400 })({ cmd: "cars-check", secret: "x" }), undefined);
	assert.deepEqual(s.asked, []);
	assert.ok(s.connections() > 1);
});

// --- the session's side (src/askrows.ts) ------------------------------------------------------------------------------------------------------------------------------------------------------------------------

test("one asks-rows of a session at a time, whoever asks: the next waits for the answer, then asks for itself; other requests are not held", async () => {
	const turn = rowsTurn(), gates = [gate(), gate(), gate()], sent: string[] = [];
	let n = 0;
	const send = async (r: Record<string, unknown>) => { sent.push(`${String(r.cmd)}${r.idle ? " idle" : ""}`); if (r.cmd === "asks-rows") await gates[n++]!.held; return { ok: true }; };
	const ask = inTurn(send, turn)!, poll = turn(() => send({ cmd: "asks-rows" }));
	await settle();
	const idle = ask({ cmd: "asks-rows", idle: true }, { start: "never" }), close = ask({ cmd: "asks-rows" }, { start: "never" });
	assert.deepEqual(await now(ask({ cmd: "watch-list" }, { start: "never" })), { ok: true });
	assert.deepEqual(sent, ["asks-rows", "watch-list"]);
	gates[0]!.open(); await poll; await settle();
	assert.deepEqual(sent, ["asks-rows", "watch-list", "asks-rows idle"]);
	gates[1]!.open(); await idle; await settle();
	assert.equal(sent.length, 4);
	gates[2]!.open(); await close;
	const failing = turn(async () => { throw new Error("no answer"); });
	await assert.rejects(failing);
	assert.equal(await turn(async () => "next"), "next", "a question that failed holds up nobody");
});

const row = (over: Partial<AskRowV1> = {}): AskRowV1 => ({ id: "Q1", subject: "Deploy?", asker: "docs", where: "Alpha", kind: "boss", since: 0, mine: true, ...over });
test("a close check takes an old reading for no proof that nothing waits, and names what it knows", () => {
	assert.deepEqual(openQuestions([], { ok: true, rows: [], ageMs: 9_999 }), []);
	assert.deepEqual(openQuestions([], { ok: true, rows: [row({ mine: false })] }), [], "a server that names no age read the net for the answer");
	assert.throws(() => openQuestions([], { ok: true, rows: [], ageMs: 10_000 }), /Cannot read open questions/);
	assert.throws(() => openQuestions([], undefined), /Cannot read open questions/);
	assert.throws(() => openQuestions([], { ok: false, unread: true }), /Cannot read open questions/);
	assert.deepEqual(openQuestions(["W1"], { ok: true, rows: [row({ wait: "W1", subject: "W1 (/boss wait): Look" }), row()] }), ["W1", "Deploy?"]);
	assert.deepEqual(openQuestions(["W1"], { ok: true, rows: [row()], ageMs: 60_000 }), ["W1", "Deploy?", "other questions (unreadable)"]);
	assert.deepEqual(openQuestions(["W1"], undefined), ["W1", "other questions (unreadable)"]);
});

test("two close checks of a session at once: the second asks the server only after the answer to the first", async () => {
	const world = new World(), held = gate();
	let asked = 0;
	try {
		const w = await parkRig(world);
		w.links.rows = async () => { asked++; await held.held; };
		const both = Promise.allSettled([w.ask(), w.ask()]);
		while (!asked) await settle();
		await settle();
		assert.equal(asked, 1);
		held.open();
		await both;
		assert.ok(asked > 1, "the second asked for itself");
	} finally { held.open(); await world.stopAll(); }
});

test("a main with a proper wait is not parked by itself on an old reading of its questions", async () => {
	const world = new World();
	try {
		assert.equal(await (await parkRig(world, "timer", 4, false, false, "old")).parks(31), false);
	} finally { await world.stopAll(); }
	const again = new World();
	try {
		assert.equal(await (await parkRig(again, "timer", 4)).parks(31), true, "on a new one it is");
	} finally { await again.stopAll(); }
});

test("rows of an old reading are shown with their age, and count as old for whoever acts on them", async () => {
	const probes: ((d: unknown) => void)[] = [], pi = { on: () => {}, events: { emit: () => {}, on: (_c: string, h: (d: unknown) => void) => (probes.push(h), () => {}) } };
	let reply: Record<string, unknown> = { ok: true, rows: [row({ since: 0 })], ageMs: 300_000 };
	const at = 1_000_000, make = (lang: "en" | "zh-TW") => registerAskRows({ pi: pi as never, me: () => "main-1", enabled: () => true, call: async () => reply as never, branch: () => [], lang: () => lang, now: () => at, every: 0 });
	const rows = make("en");
	assert.match(await rows.text(), /^As the net stood 5m ago[^\n]*\nQuestions waiting on you \(1\):/);
	assert.match(await make("zh-TW").text(), /^這是 5m 前/);
	assert.equal(rows.answered(), at - 300_000);
	const probe: { rows?: { rows: unknown[] } } = {};
	assert.equal(ASK_ROWS_EVENT, "straw-boss:ask-rows:v1");
	probes[0]!(probe);
	assert.equal(probe.rows!.rows.length, 1, "the boss still sees them");
	reply = { ok: false, unread: true, error: "x" };
	assert.match(await rows.text(), /has not read the net yet/);
	reply = { ok: true, rows: [], ageMs: 300 };
	assert.equal(await rows.text(), "No question waits on you.");
});
