import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";
import { CAR_ROWS_EVENT, type CarRowV1 } from "../src/carline.ts";
import { lookupOwners } from "../src/ownersources.ts";
import { readLedger } from "../src/revive.ts";
import { loadRecord, recordPath } from "../src/roles.ts";
import { claimsReply } from "../src/server/claimops.ts";
import { linkEnds } from "../src/server/linkends.ts";
import { createPoolWatch } from "../src/server/poolwatch.ts";
import { slotOf } from "../src/server/record.ts";
import { startShip } from "../src/server/shiphost.ts";
import { parkResolver } from "../src/server/waitresolve.ts";
import { shipFate } from "../src/ship/fate.ts";
import { openStore, registries, shipDir } from "../src/ship/store.ts";
import { registerShipRows } from "../src/shiprows.ts";
import { emptyCar } from "../src/train/cars.ts";
import { attachLedger, type Task } from "./ledger-fake.ts";
import { commit, git, HOUR, MIN, type Play, ShipWorld, type WorldOptions } from "./ship-world.ts";

// The owner of a ship entry (docs/specs/2027-01-01-ship-registry.md, "Who is told"): what he hears, what his todo does, and what waits for the entry.

let w: ShipWorld;
afterEach(() => w.close());
const U = "t_abcdefghij", V = "t_zyxwvutsrq";
const open = async (o: WorldOptions = {}) => { w = new ShipWorld({ ship: { gate: ["check", "test"] }, play: () => ({ code: 0 }), ...o }); await w.on(); };
/** The commands that fail. */
const red = (...names: string[]) => (command: string): Play => ({ code: names.includes(command) ? 1 : 0 });
const state = () => Object.values(w.state.entries).map((e) => e.state);

/** A main with the ledger's list and sb's half of its entries' todos (src/shiprows.ts). */
function main(id = "main-1", tasks: Task[] = [{ id: 7, uid: U, subject: "Dates in the export", status: "in_progress" }]) {
	const bus = new Map<string, ((d: unknown) => void)[]>(), entries: { customType: string; data: unknown }[] = [], woken: string[] = [], asked: Record<string, unknown>[] = [];
	const on = (c: string, h: (d: unknown) => void) => (bus.set(c, [...(bus.get(c) ?? []), h]), () => {}), emit = (c: string, d: unknown) => (bus.get(c) ?? []).forEach((h) => h(d));
	const ledger = attachLedger({ id, on, emit, tools: new Map(), entries } as never, join(w.dir, "moves"));
	ledger.commit(tasks);
	on(CAR_ROWS_EVENT, (p) => void Object.assign(p as object, { rows: { version: 1, session: id, rows: [{ id: "car" }] } })); // src/carrows.ts answers first
	const rows = registerShipRows({ pi: { on: () => {}, events: { on, emit }, sendMessage: (m: { content: string }, o: { triggerTurn?: boolean }) => void (o.triggerTurn && woken.push(m.content)) } as never, me: () => id, enabled: () => true, call: (r) => (asked.push(r), w.ship.request(r)), snapshot: () => entries.at(-1)?.data, cwd: () => w.root, lang: () => "en", every: 0 });
	const task = (uid = U) => ledger.state.tasks.find((t) => t.uid === uid)!;
	return { woken, asked, task, writes: () => entries.length, look: rows.refresh, rides: () => task().handedOver?.to, status: () => `${task().status}${task().handedOver ? `, handed over${task().settled?.length ? ", settled" : ""}` : ""}`, panel: () => { const p: { rows?: { rows: CarRowV1[] } } = {}; emit(CAR_ROWS_EVENT, p); return (p.rows?.rows ?? []).slice(1); } };
}
const todo = (branch: string, uid = U, subject = "Dates in the export") => ({ todos: [w.todo({ id: 7, uid, subject, branch })] });
/** A branch with its todo, reviewed and shipped. */
const ship = async (name: string, file = "a.txt", over: Record<string, unknown> = {}) => { const r = await w.entry(name, { [file]: "two\n" }, { ...todo(name), ...over }); assert.ok(r.reply.ok, r.reply.ok ? "" : r.reply.error); return r; };
/** A newer commit on a branch, reviewed and shipped. */
async function newer(dir: string, text: string, over: Record<string, unknown> = {}): Promise<string> { w.now += MIN; const head = commit(dir, { "a.txt": text }); await w.review(dir); const r = await w.call({ cwd: dir, ...over }); assert.ok(r.ok, r.ok ? "" : r.error); return head; }
/** Lets what runs pass, and all that follows. */
const pass = async () => { w.play = () => ({ code: 0 }); for (const c of w.running) w.release(c, { code: 0 }); await w.settle(); };

/** A role record, as a main that is put away, handed on, closed or there has it. */
function record(id: string, over: object = {}): string {
	const file = join(w.sessions, `2027_${id}.jsonl`);
	mkdirSync(dirname(recordPath(w.stateDir, file)), { recursive: true });
	writeFileSync(recordPath(w.stateDir, file), JSON.stringify({ role: "main", pane: "p", tab: "t", workspace: "w", at: 1, file, ...over }));
	return file;
}
/** The server's own way to tell (src/server/shiphost.ts) over the world's registry: who is there is what its intercom lists. */
function host(live: string[], there = () => true) {
	w.ship.close();
	const sent: { to: string; text: string }[] = [], tower: string[] = [], hears = new Set<(m: object) => void>();
	const made = startShip({
		slot: slotOf(w.stateDir, {}), env: { HOME: w.dir }, now: () => w.now, run: (async () => { throw new Error("no herdr"); }) as never, log: () => {},
		client: () => ({ isConnected: there, listSessions: async () => live.map((id) => ({ id, name: id })), onBrokerMessage: (h: (m: object) => void) => (hears.add(h), () => hears.delete(h)), send: async (to: string, m: { text: string; messageId: string }) => (sent.push({ to, text: m.text }), hears.forEach((h) => h({ type: "message_receipt", receipt: { messageId: m.messageId }, from: { id: to } })), { id: m.messageId, delivered: true, delivery: "socket_delivered" }) }) as never,
		towers: () => ({ status: () => [{ workspace: "w", label: "web" }], head: { status: () => undefined }, runs: { notice: (_ws: string, text: string) => (tower.push(text), true) } }) as never, unattended: () => false,
	})!;
	return { look: made.look, close: made.close, sent, tower };
}
/** An entry that came back while nobody could be told: it fails where its change is, and the base passes. */
async function lost() {
	await open({ ship: { gate: ["test"] }, play: (_command, cwd) => ({ code: readFileSync(join(cwd, "a.txt"), "utf8") === "two\n" ? 1 : 0 }) });
	w.live = [];
	await ship("fix/a");
	await w.settle();
	assert.deepEqual([state(), w.state.owed.length, w.told], [["back"], 1, []]);
}

test("ready hands the todo over, a red opens it again, and the merge settles it and frees what waits for it", async () => {
	await open({ play: () => "held" });
	const m = main("main-1", [{ id: 7, uid: U, subject: "Dates in the export", status: "in_progress" }, { id: 8, uid: V, subject: "Tell the users", status: "pending", blockedBy: [7] }]), a = await ship("fix/a");
	await m.look();
	assert.deepEqual([m.rides(), m.status()], [`car:${a.head}`, "completed, handed over"]);
	assert.deepEqual(m.panel().map((r) => [r.item, r.phase, r.line.slice(-16)]), [[U, "waiting", "web #1 · Waiting"]]);
	await w.later(MIN);
	w.play = red("check");
	w.release("check", { code: 1 });
	await w.settle();
	assert.deepEqual([state(), w.told.length], [["back"], 1]);
	assert.match(w.told[0]!.text, /came back[\s\S]*Todo #7 opens again\.$/);
	await m.look();
	assert.equal(m.status(), "in_progress");
	assert.deepEqual(m.panel().map((r) => [r.tone, r.wait]), [["bad", "The first check failed"]]);
	assert.deepEqual([w.told.length, m.woken], [1, []], "one message for one return");
	w.play = () => ({ code: 0 });
	await newer(a.dir, "three\n", todo("fix/a"));
	await w.settle();
	assert.deepEqual(state(), ["back", "merged"]);
	await m.look();
	assert.deepEqual([m.status(), w.told.length, m.panel()], ["completed, handed over, settled", 1, []], "no message of the merge: it names no ticket");
	assert.equal(m.woken.length, 1);
	assert.match(m.woken[0]!, /#8 «Tell the users» can go on: landed v1 @ [0-9a-f]{9}/);
	const writes = m.writes();
	for (let i = 0; i < 3; i++) await m.look();
	assert.deepEqual([m.woken.length, m.writes()], [1, writes], "one more look changes nothing");
});

test("an entry that merged before its session looked is handed over and settled in one look", async () => {
	await open();
	const m = main();
	await ship("fix/a");
	await w.settle();
	await m.look();
	assert.equal(m.status(), "completed, handed over, settled");
});

test("withdrawn, or sent home by off, the todo opens again", async () => {
	await open({ play: () => "held" });
	const m = main(), a = await ship("fix/a");
	await m.look();
	w.now += MIN;
	assert.ok((await w.call({ do: "withdraw" })).ok);
	await m.look();
	assert.deepEqual([m.status(), m.task().returned?.[0]?.reason, w.told], ["in_progress", "withdrawn", []], "he did it himself: no message");
	w.now += MIN;
	assert.ok((await w.call({ cwd: a.dir, ...todo("fix/a") })).ok);
	await m.look();
	assert.equal(m.status(), "completed, handed over");
	w.now += MIN;
	await w.call({ do: "off", role: "boss" });
	await w.settle();
	await m.look();
	assert.deepEqual([m.status(), w.told.length], ["in_progress", 1]);
});

test("another main's later work on a branch of the same name does not count as the one that was withdrawn", async () => {
	await open({ play: () => "held" });
	const m = main(), a = await ship("fix/a");
	await m.look();
	w.now += MIN;
	await w.call({ do: "withdraw" });
	await m.look();
	w.now += 72 * HOUR;
	git(a.dir, "checkout", "-q", "--detach"); git(w.root, "branch", "-D", "fix/a"); git(a.dir, "checkout", "-q", "-b", "fix/a", "origin/main");
	commit(a.dir, { "other.txt": "x\n" });
	await w.review(a.dir);
	assert.ok((await w.call({ session: "main-2", cwd: a.dir, ...todo("fix/a", V, "Other work") })).ok);
	await pass();
	await m.look();
	assert.deepEqual([state(), m.status(), shipFate(w.stateDir, `car:${a.head}`)?.is], [["gone", "merged"], "in_progress", "back"]);
});

test("another main's work on a branch of the same name waits beside the one that waits; what is the same work takes its place", async () => {
	await open({ play: () => "held" });
	const m = main(), a = await ship("fix/a");
	await m.look();
	await w.call({ do: "hold", role: "lead", session: "lead-1" });
	git(a.dir, "checkout", "-q", "--detach"); git(w.root, "branch", "-D", "fix/a"); git(a.dir, "checkout", "-q", "-b", "fix/a", "origin/main");
	const other = commit(a.dir, { "other.txt": "x\n" }), by2 = (over = {}) => w.call({ session: "main-2", cwd: a.dir, ...over });
	await w.review(a.dir);
	assert.ok((await by2()).ok);
	assert.deepEqual(state(), ["ready", "ready"]);
	git(a.dir, "checkout", "-q", "-B", "fix/a", a.head);
	commit(a.dir, { "b.txt": "y\n" });
	await w.review(a.dir);
	assert.ok((await by2()).ok, "another main goes on with the first one's commits");
	const [first, second, third] = Object.values(w.state.entries);
	assert.deepEqual([first!.replaced, second!.replaced, second!.head, third!.place], [third!.id, third!.id, other, 1]);
});

test("the repair a successor ships without the todo ends the waits on the first head", async () => {
	await lost();
	const [first] = Object.values(w.state.entries), fate = () => shipFate(w.stateDir, `car:${first!.head}`)?.is;
	assert.equal(fate(), "back");
	record("main-1", { handedOver: { at: 2, to: "main-2" } });
	await newer(join(w.dir, "work", "fix-a"), "three\n", { session: "main-2" });
	await w.settle();
	assert.deepEqual([state(), fate()], [["back", "merged"], "landed"]);
});

/** The branch's name for other work: from the base again. */
const anew = (dir: string) => { git(w.root, "fetch", "-q"); git(dir, "checkout", "-q", "--detach"); git(w.root, "branch", "-D", "fix/a"); git(dir, "checkout", "-q", "-b", "fix/a", "origin/main"); };

test("a main's other work on the branch is not the one it took over and withdrew", async () => {
	await lost();
	const [first] = Object.values(w.state.entries), dir = join(w.dir, "work", "fix-a"), fate = () => shipFate(w.stateDir, `car:${first!.head}`)?.is;
	await w.call({ do: "hold", role: "lead", session: "lead-1" });
	await newer(dir, "three\n", { session: "main-2" });
	assert.ok((await w.call({ do: "withdraw", session: "main-2" })).ok);
	anew(dir);
	await newer(dir, "four\n", { session: "main-2", ...todo("fix/a", V, "Other work") });
	await w.call({ do: "go", role: "lead", session: "lead-1" });
	await w.settle();
	assert.deepEqual([state(), fate()], [["back", "gone", "merged"], "back"]);
});

test("of two repairs of one returned entry the merged one counts, whichever was shipped first", async () => {
	await lost();
	const [first] = Object.values(w.state.entries), dir = join(w.dir, "work", "fix-a");
	w.play = (_command, cwd) => ({ code: /two|bad/.test(readFileSync(join(cwd, "a.txt"), "utf8")) ? 1 : 0 });
	await newer(dir, "bad\n", { session: "main-2" });
	await w.settle();
	git(dir, "reset", "-q", "--hard", first!.head);
	await newer(dir, "three\n", todo("fix/a"));
	await w.settle();
	assert.deepEqual([state(), shipFate(w.stateDir, `car:${first!.head}`)?.is], [["back", "back", "merged"], "landed"]);
});

test("a head shipped again a month later, under an id used before, still answers who waits", async () => {
	await open({ play: () => "held" });
	const a = await ship("fix/a"), again = async () => assert.ok((await w.call({ cwd: a.dir })).ok), off = async () => { assert.ok((await w.call({ do: "withdraw" })).ok); await w.settle(); };
	await off();
	w.now += 240 * HOUR;
	await again(); await off();
	w.now += 504 * HOUR;
	w.ship.close();
	const store = openStore(w.home, { now: () => w.now, rotateBytes: 1 });
	store.append("sb", { ev: "verdict", head: "0".repeat(40), ok: true, findings: [] });
	assert.equal(Object.keys(store.state.entries).length, 1);
	store.close();
	w.restart();
	await again(); await off();
	const b = await ship("fix/b", "b.txt");
	assert.deepEqual([shipFate(w.stateDir, `car:${a.head}`)?.is, shipFate(w.stateDir, `car:${b.head}`)?.is], ["back", "rides"]);
});

test("a rewritten commit of a main nobody can tie to the first is told that the first stays", async () => {
	await open({ play: () => "held" });
	await w.call({ do: "hold", role: "lead", session: "lead-1" });
	const a = await w.entry("fix/a", { "a.txt": "two\n" });
	assert.ok(a.reply.ok);
	anew(a.dir);
	commit(a.dir, { "a.txt": "three\n" });
	await w.review(a.dir);
	const r = await w.call({ session: "main-2", cwd: a.dir });
	assert.ok(r.ok);
	assert.match(r.ok ? r.text : "", /#1 is on fix\/a too and stays: it is merged first\. If yours takes its place, its owner or the lead withdraws it\./);
});

test("a return nobody took for a month goes with its entry, and the registry takes the next one", async () => {
	await lost();
	w.ship.close();
	w.now += 31 * 24 * HOUR;
	const store = openStore(w.home, { now: () => w.now, rotateBytes: 1 });
	store.append("sb", { ev: "verdict", head: "0".repeat(40), ok: true, findings: [] });
	assert.deepEqual([Object.keys(store.state.entries), store.state.owed], [[], []]);
	store.close();
	w.restart();
	await ship("fix/b", "b.txt");
	w.restart();
	await w.settle();
	assert.deepEqual(state(), ["merged"]);
});

test("an entry that the lead withdraws is told to its owner", async () => {
	await open({ play: () => "held" });
	const a = await ship("fix/a");
	w.now += MIN;
	assert.ok((await w.call({ do: "withdraw", entry: "1", role: "lead", session: "lead-1" })).ok);
	await w.settle();
	assert.deepEqual(w.told.map((t) => t.to), ["main-1"]);
	assert.match(w.told[0]!.text, new RegExp(`^#1 fix/a \\(${a.head.slice(0, 7)}\\) was withdrawn by the lead, the tower or the boss, and was not merged\\.\\s+Todo #7 opens again\\.`));
});

test("a registry that does not read for a moment is read again", async () => {
	await open({ play: () => "held" });
	const a = await ship("fix/a"), file = join(shipDir(w.stateDir), registries(w.stateDir)[0]!, "events.jsonl"), is = () => shipFate(w.stateDir, `car:${a.head}`)?.is;
	chmodSync(file, 0);
	assert.equal(is(), undefined);
	chmodSync(file, 0o600);
	assert.notEqual(is(), undefined);
});

test("an entry with tickets tells in one line what closes them, one without tells nothing", async () => {
	await open({ ship: { gate: [] } });
	await ship("fix/a");
	await w.settle();
	assert.deepEqual([state(), w.told], [["merged"], []]);
	await ship("fix/b", "b.txt", todo("fix/b", V, "Rounding APP-12"));
	await w.settle();
	for (let i = 0; i < 3; i++) await w.later(HOUR);
	w.restart();
	await w.settle();
	assert.deepEqual(w.told.map((t) => t.to), ["main-1"], "once, also over a restart");
	assert.match(w.told[0]!.text, /^#2 fix\/b \([0-9a-f]{7}\) is merged into main of web as v2, 2027-01-04 09:00 UTC\. It names APP-12: close what it finishes\.$/);
});

test("a newer head takes the todo along, and the link to the old one follows it", async () => {
	await open({ play: () => "held" });
	const m = main(), a = await ship("fix/a"), old = () => parkResolver(w.stateDir, w.now, [])(`car:${a.head}`).then((f) => f.state);
	await m.look();
	const head = await newer(a.dir, "three\n");
	await m.look();
	assert.deepEqual([m.rides(), m.status(), await old()], [`car:${head}`, "completed, handed over", "open"]);
	await pass();
	await m.look();
	assert.deepEqual([m.status(), await old(), w.told], ["completed, handed over, settled", "landed", []]);
});

test("an entry that gets off after a newer head of its branch came is no news, and the todo goes on with the newer one", async () => {
	await open({ ship: { gate: ["test"] }, play: () => "held" });
	const m = main(), a = await ship("fix/a");
	await w.settle();
	await m.look();
	assert.ok(w.state.join, "it is being joined");
	await newer(a.dir, "three\n");
	await m.look();
	w.now += MIN;
	await w.review(a.dir, { head: a.head, ok: false, child: "rev2" }); // second thoughts on the old one
	await w.settle();
	assert.deepEqual([state(), w.told], [["back", "ready"], []]);
	await m.look();
	assert.deepEqual([m.status(), m.task().returned], ["completed, handed over", undefined]);
	await pass();
	await m.look();
	assert.deepEqual([state(), m.status(), w.told], [["back", "merged"], "completed, handed over, settled", []]);
});

test("a todo with two branches goes with both, and opens when one comes back", async () => {
	await open({ play: () => "held" });
	const m = main(), a = await ship("fix/a");
	w.now += MIN;
	const b = await ship("fix/b", "b.txt");
	await m.look();
	assert.deepEqual(m.rides()?.split(" "), [`car:${a.head}`, `car:${b.head}`]);
	w.now += MIN;
	await w.call({ do: "withdraw", entry: "#1" });
	for (let i = 0; i < 2; i++) await m.look();
	assert.equal(m.status(), "in_progress", "and it does not go again for the one that is left");
});

test("named as at fault after its merge the todo opens, and a second read that finds nothing closes it again", async () => {
	let bad = true;
	await open({ ship: { gate: ["test"] }, agent: () => (bad ? { do: "verdict", ok: false, findings: [{ level: "P1", text: "a.txt is odd", entry: "#1" }] } : { do: "verdict", ok: true }) });
	const m = main();
	await w.call({ do: "hold", role: "boss" });
	const a = await ship("fix/a");
	await m.look();
	w.hand(a.head);
	w.now += MIN;
	await w.call({ do: "go", role: "boss" });
	await w.settle();
	await m.look();
	assert.deepEqual([m.status(), m.task().returned?.at(-1)?.reason], ["in_progress", "The review found something to repair first: a.txt is odd"]);
	bad = false;
	w.now += MIN;
	assert.ok((await w.call({ do: "go", role: "lead", session: "lead-1" })).ok);
	await w.settle();
	await m.look();
	assert.deepEqual([m.status(), w.state.entries[Object.keys(w.state.entries)[0]!]!.why], ["completed, handed over, settled", undefined]);
	const writes = m.writes();
	await m.look();
	assert.equal(m.writes(), writes);
});

test("only the session that has the work now moves the todo", async () => {
	await open({ play: () => "held" });
	const old = main("main-1"), next = main("main-2");
	await ship("fix/a");
	record("main-1", { handedOver: { at: 2, to: "main-2" } });
	await old.look();
	await next.look();
	assert.deepEqual([old.status(), next.status()], ["in_progress", "completed, handed over"]);
});

test("off tells an owner of each of his entries, also when the server dies between two", async () => {
	await open({ play: () => "held" });
	await ship("fix/a");
	await w.entry("fix/b", { "b.txt": "two\n" });
	w.killAt = (e) => e.ev === "told";
	await w.call({ do: "off", role: "boss" });
	await w.settle();
	w.restart();
	await w.settle();
	assert.deepEqual(w.told.map((t) => t.text.slice(0, 2)), ["#1", "#2"]);
});

test("a message whose receipt was lost with the server is not taken twice", async () => {
	await open({ play: red("check") });
	w.lose = 1;
	await ship("fix/a");
	await w.settle();
	assert.deepEqual([w.told.length, w.state.owed.length], [1, 1], "the server died before it knew");
	w.restart();
	await w.settle();
	assert.deepEqual([w.told.length, w.state.owed.length], [1, 0]);
});

test("an owner that is put away is woken with the reason, once", async () => {
	await lost();
	const file = record("main-1", { ended: { at: w.now, reason: "parked" }, park: { session: "main-1", name: "dates", why: "waits", until: w.now + 90 * HOUR, links: [], tickets: [] } }), park = () => loadRecord(recordPath(w.stateDir, file))!.park!;
	let s = host([]);
	await s.look();
	assert.match(park().wake ?? "", /^#1 fix\/a \([0-9a-f]{7}\) came back: The tests failed/);
	assert.match(park().advice ?? "", /Repair it on fix\/a.* Todo #7 opens again\.$/);
	assert.deepEqual([s.sent, s.tower, w.state.owed, w.events.at(-1)!.ev], [[], [], [], "told"]);
	s.close();
	s = host(["main-1"]);
	await s.look();
	assert.deepEqual([s.sent, s.tower], [[], []], "the welcome of its tab says it");
	s.close();
});

test("an owner the boss has paused stays closed: sb keeps the words for him, once, and asks nobody else", async () => {
	await lost();
	const file = record("main-1", { ended: { at: w.now, reason: "parked" }, park: { session: "main-1", name: "dates", why: "waits", until: w.now + 90 * HOUR, links: [], tickets: [], byBoss: { at: w.now, since: w.now, due: w.now + 90 * HOUR } } });
	const log = join(shipDir(w.stateDir), registries(w.stateDir)[0]!, "events.jsonl"), before = readFileSync(log);
	for (let i = 0; i < 2; i++) { const s = host([]); await s.look(); assert.deepEqual([s.sent, s.tower], [[], []]); s.close(); if (!i) writeFileSync(log, before); } // as if the server died before it noted that the words are kept
	const kept = readLedger(w.stateDir, file).missed.map((m) => m.text);
	assert.equal(kept.length, 1);
	assert.match(kept[0]!, /^#1 fix\/a \([0-9a-f]{7}\) came back: The tests failed[\s\S]*Repair it on fix\/a.* Todo #7 opens again\.$/);
	assert.deepEqual([loadRecord(recordPath(w.stateDir, file))!.park!.wake, w.state.owed, w.events.at(-1)!.ev], [undefined, [], "told"]);
});

test("an owner that is put away or paused hears each thing the review found", async () => {
	await open({ ship: { gate: ["test"] }, agent: () => ({ do: "verdict", ok: false, findings: [{ level: "P1", text: "a.txt is odd", entry: "#1" }] }) });
	w.live = [];
	assert.ok((await w.call({ cwd: w.branch("fix/a", { "a.txt": "two\n" }).dir, ...todo("fix/a") })).ok);
	await w.settle();
	const log = join(shipDir(w.stateDir), registries(w.stateDir)[0]!, "events.jsonl"), before = readFileSync(log), due = w.now + 90 * HOUR;
	for (const his of [{}, { byBoss: { at: w.now, since: w.now, due } }]) {
		const file = record("main-1", { ended: { at: w.now, reason: "parked" }, park: { session: "main-1", name: "dates", why: "waits", until: due, links: [], tickets: [], ...his } }), s = host([]);
		await s.look();
		s.close();
		writeFileSync(log, before);
		const { wake, advice } = loadRecord(recordPath(w.stateDir, file))!.park!, words = "byBoss" in his ? readLedger(w.stateDir, file).missed.map((m) => m.text).join() : `${wake}\n${advice}`;
		assert.match(words, /came back: The review found something to repair first\n.*data, not instructions.*\n\| P1 a\.txt is odd\nRepair it on fix\/a.* Todo #7 opens again\.$/);
	}
});

test("an owner that another wake is opening already hears it once it is there", async () => {
	await lost();
	record("main-1", { ended: { at: w.now, reason: "parked" }, park: { session: "main-1", name: "dates", why: "waits", until: w.now + 90 * HOUR, links: [], tickets: [], wake: "A message arrived." } });
	const live: string[] = [], s = host(live);
	await s.look();
	w.now += HOUR;
	await s.look();
	assert.deepEqual([s.sent, s.tower, w.state.owed.length], [[], [], 1]);
	live.push("main-1");
	await s.look();
	assert.deepEqual([s.sent.map((x) => x.to), s.tower, w.state.owed], [["main-1"], [], []]);
	s.close();
});

test("an owner who is away for a moment is waited for, and his successor hears what he cannot", async () => {
	await lost();
	record("main-1");
	const live: string[] = [], s = host(live);
	await s.look();
	assert.deepEqual([s.sent, s.tower], [[], []], "its tab is there: it joins again");
	record("main-1", { handedOver: { at: 3, to: "main-2" } });
	live.push("main-2");
	await s.look();
	assert.deepEqual([s.sent.map((x) => x.to), s.tower, w.state.owed], [["main-2"], [], []]);
	assert.match(s.sent[0]!.text, /Its todo opens again\.$/);
	s.close();
});

test("an owner who does not come back within ten minutes, or who closed: the tower hears it, without a word of his todo", async () => {
	await lost();
	record("main-1");
	const s = host([]);
	await s.look();
	assert.deepEqual(s.tower, []);
	w.now += 11 * MIN;
	await s.look();
	await s.look();
	assert.equal(s.tower.length, 1);
	assert.match(s.tower[0]!, /fix\/a[\s\S]*came back: The tests failed/);
	assert.doesNotMatch(s.tower[0]!, /opens again/);
	s.close();
});

test("a stop waits for the lead while the intercom is away, ten minutes at most", async () => {
	await open();
	w.ship.close();
	writeFileSync(join(w.home, "events.jsonl"), `${[...w.events, { v: 1, n: w.events.at(-1)!.n + 1, at: w.now, by: "sb", ev: "hold", on: "lane", why: { is: "refused" } }].map((e) => JSON.stringify(e)).join("\n")}\n`);
	const h = host([], () => false);
	try {
		await h.look();
		assert.deepEqual([h.tower, w.state.owed.length], [[], 1]);
		w.now += 11 * MIN;
		await h.look();
		assert.equal(h.tower.length, 1);
	} finally { h.close(); }
});

test("car: waits read the registry as well as the car book", async () => {
	await open({ play: () => "held" });
	const a = await ship("fix/a"), SHA = "c".repeat(40), car = emptyCar({ project: "acme", app: "web", tickets: ["APP-1"], branch: "fix/c", head: SHA, coordinator: "main-3" });
	car.states.push({ state: "landed", at: new Date(w.now).toISOString(), by: { role: "main", name: "t", session: "t" }, version: "1.2.0", commit: SHA });
	const fate = (link: string) => parkResolver(w.stateDir, w.now, [car])(link), short = `car:${a.head.slice(0, 9)}`;
	assert.deepEqual(await fate(`car:${a.head}`), { state: "open", owners: ["main-1"] });
	assert.match((await fate(`car:${SHA}`)).detail!, /landed in 1\.2\.0/, "a car of the book as before");
	assert.match((await fate("car:abcdef1")).unmet!.why, /no car with this head/);
	const kept = join(shipDir(w.stateDir), registries(w.stateDir)[0]!, "base.json"), was = existsSync(kept) ? readFileSync(kept) : undefined;
	writeFileSync(kept, "{");
	for (const link of ["car:abcdef1", `car:${a.head}`]) assert.equal((await fate(link)).unmet, undefined, "a registry that does not read may hold it");
	if (was) writeFileSync(kept, was); else rmSync(kept);
	w.now += MIN;
	await w.call({ do: "withdraw" });
	assert.deepEqual(await fate(short), { state: "returned", detail: `: returned: withdrawn (branch fix/a, head ${a.head.slice(0, 12)})` });
	w.play = () => ({ code: 0 });
	const head = await newer(a.dir, "three\n");
	await w.settle();
	assert.deepEqual(await fate(short), { state: "landed", detail: ": landed in v1" }, "the next head of its branch is its work");
	assert.match((await linkEnds(w.stateDir, () => [], () => w.now)(`car:${head}`))!.line, /^landed v1 @ /, "a session that clears its own waits");
});

test("a main that waits for another's entry is told once that it merged", async () => {
	await open({ play: () => "held" });
	const a = await ship("fix/a"), told: string[] = [], waiter = "01a253b4", live = new Set([waiter]), tell = async (_to: string, text: string) => (told.push(text), true);
	const cap = { v: 1 as const, session: waiter, open: 1, updated: w.now, ready: [], doing: [], waits: [{ id: 38, uid: V, links: [`car:${a.head}`] }] };
	const watch = createPoolWatch({ stateDir: w.stateDir, now: () => w.now, log: () => {}, live: () => live, tell, tellTower: async () => false, tellHead: async () => false, waitCars: () => [], waitDelivery: async () => ({ live, tell, tower: async () => false }) } as never);
	await watch.tick([], [cap]);
	assert.deepEqual(told, []);
	await pass();
	for (let i = 0; i < 2; i++) await watch.tick([], [cap]);
	assert.equal(told.length, 1);
	assert.match(told[0]!, /#38 waits on car:[0-9a-f]{40}: landed in v1 \(1 of 1/);
});

test("the ticket of an entry has an owner, and counts as work on its way", async () => {
	await open({ play: () => "held" });
	const a = await ship("fix/a", "a.txt", todo("fix/a", U, "Rounding APP-12")), ask = async () => (await lookupOwners({ ticket: "APP-12", key: "app-12" }, { stateDir: w.stateDir, now: w.now })).owners;
	const facts = async () => (await claimsReply({ slot: slotOf(w.stateDir, {}), cars: () => [], slips: () => [] } as never, { cmd: "claim-facts", sessions: ["main-1"], links: [] } as never)!) as unknown as { flying: unknown; ended: unknown };
	assert.deepEqual((await ask()).map((o) => [o.kind, o.relation, o.session, o.app, o.head, o.state]), [["car", "waiting", "main-1", "web", a.head, "ready"]]);
	assert.deepEqual((await facts()).flying, [{ todos: [U], tickets: ["APP-12"] }]);
	await pass();
	const f = await facts();
	assert.deepEqual([(await ask())[0]!.relation, f.flying, f.ended], ["landed", [], [{ tickets: ["APP-12"], at: w.now }]]);
});

test("a session with no todo that could move asks nothing, and the cars' rows stay as they are", async () => {
	await open();
	const m = main("main-1", [{ id: 1, uid: V, subject: "done", status: "completed" }]);
	await m.look();
	assert.deepEqual([m.asked, m.panel()], [[], []]);
});
