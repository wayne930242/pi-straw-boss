import assert from "node:assert/strict";
import fs, { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { afterEach, mock, test } from "node:test";
import { CarBook } from "../src/server/carbook.ts";
import { ownerReply, type OwnerOps } from "../src/server/ownerops.ts";
import { ownerLines } from "../src/owner.ts";
import { heirsDir, writeHeir } from "../src/carry.ts";
import { recordPath } from "../src/roles.ts";
import { postItem, claimItem, poolKey } from "../src/pool/store.ts";
import { run as cli } from "../src/server/cli.ts";
import { runOwner } from "../src/server/ownercli.ts";
import { fakeClock } from "./fake-clock.ts";
import { carWorld, type CarWorld, COORD, INTEG, repo, startOf, TRAIN } from "./train-car-rig.ts";
import { forwardEntry, cleanup } from "./train-guard-rig.ts";
import { CODE, SHA_A } from "./train-fixtures.ts";
import { type CarCtx, type CarToolDeps, trainCar } from "../src/traincar.ts";

// The server op `owner` (docs/specs/2026-12-09-owner-lookup.md, slice 3): the car book in the server's memory joined with the files of this computer, under the 2 s cutoff, and `cli.mjs owner <id>` over the control socket.

const worlds: CarWorld[] = [];
afterEach(() => (worlds.splice(0).forEach((w) => w.done()), cleanup()));
const world = (o: { store?: boolean } = {}) => (worlds.push(carWorld(o)), worlds.at(-1)!);
const integratorDeps = (w: CarWorld): CarToolDeps => ({ role: () => "main", train: () => undefined, manifest: () => undefined, client: w.integ, home: w.root });
const ctx = (...entries: unknown[]): CarCtx => ({ cwd: "/", sessionManager: { getBranch: () => entries } });
const live = (...sessions: string[]) => ({ at: Date.parse("2026-11-07T08:00:00Z"), facts: sessions.map((session) => ({ session, name: `${session} name`, workspace: "wA", workspaceLabel: "Acme", tab: "main", role: "main" as const, state: "working", workers: [] })) });
const ops = (w: CarWorld, over: Partial<OwnerOps> = {}): OwnerOps => ({ stateDir: w.stateDir, now: w.now, book: () => w.book, look: () => live(COORD, INTEG, TRAIN), sleep: () => new Promise(() => {}), ...over });
type Answer = { ok: boolean; error?: string; owners: { kind: string; relation: string; session?: string; via?: string[]; state?: string; train?: string; item?: string; since?: string }[]; partial?: string[]; cars?: string; conflict: boolean };
const ask = async (o: OwnerOps, ticket: unknown) => (await ownerReply(o, { cmd: "owner", ticket })!) as unknown as Answer;
const cars = (a: Answer) => a.owners.filter((x) => x.kind === "car").map((x) => `${x.relation}:${x.session}:${x.state}${x.train ? `:${x.train}` : ""}`);

test("a slip forwarded, then received for train T, then landed shows forwarded, riding, landed in turn; a bad id is refused", async () => {
	const w = world();
	const { pushed } = repo(w);
	await w.opened();
	w.forwarded();
	assert.deepEqual(cars(await ask(ops(w), "t-15")), [`forwarded:${COORD}:forwarded`], "case folded");
	await trainCar(integratorDeps(w), { car: "T-15", state: "received", train: CODE, departs: "next train", project: "acme" }, ctx(forwardEntry(COORD)));
	assert.deepEqual(cars(await ask(ops(w), "T-15")), [`riding:${COORD}:received:${CODE}`]);
	const secret = (await w.call({ cmd: "cars-register", session: TRAIN, pid: 222, pane: "wA:p2", started: startOf(222) }))?.secret;
	w.merged(pushed);
	assert.equal((await w.call({ cmd: "cars-set", secret, state: "landed", car: { app: "web", head: SHA_A }, fields: { version: "1", commit: pushed } }))?.ok, true);
	const landed = await ask(ops(w), "T-15");
	assert.deepEqual(cars(landed), [`landed:${COORD}:landed:${CODE}`]);
	assert.equal(landed.ok, true);
	assert.match(ownerLines(landed as never, "UTC").join("\n"), new RegExp(`^T-15  landed +car "${COORD} name" .*train ${CODE}`));
	const bad = await ask(ops(w), "T 15");
	assert.equal(bad.ok, false);
	assert.match(bad.error!, /letters, digits/);
	assert.equal(ownerReply(ops(w), { cmd: "status" }), undefined, "another command is not the op's");
});

test("a dead main's capacity file shows dead; a claimed pool item maps through a handover to the head; the book's absence is said", async () => {
	const w = world();
	const cap = join(w.stateDir, "capacity");
	mkdirSync(cap, { recursive: true });
	writeFileSync(join(cap, "gone-1.json"), JSON.stringify({ v: 1, session: "gone-1", updated: w.now(), doing: [], ready: [], open: 1, tickets: [{ id: "MP-7", todo: 4, status: "in_progress", since: w.now() - 60_000 }], line: { at: w.now(), now: "x", items: [], who: "old main" } }));
	const project = join(w.root, "proj");
	mkdirSync(project, { recursive: true });
	const item = postItem(w.stateDir, { project: poolKey(project).project, task: { subject: "fix the page", metadata: { ticket: "MP-7" } }, by: "boss", now: w.now() });
	assert.ok(!("refusal" in claimItem(w.stateDir, poolKey(project).key, item.id, { by: "old-1", now: w.now() })));
	writeHeir(w.stateDir, "old-1", "new-1", w.now());
	const got = await ask(ops(w, { book: () => undefined, look: () => live("new-1") }), "mp-7");
	const main = got.owners.find((o) => o.kind === "main")!, claimed = got.owners.find((o) => o.kind === "pool")!;
	assert.deepEqual([main.session, main.state, main.relation], ["gone-1", "dead", "doing"]);
	assert.deepEqual([claimed.relation, claimed.session, claimed.via, claimed.item, claimed.state], ["claimed", "new-1", ["old-1"], item.id, undefined]);
	assert.match(got.cars ?? "", /^unknown/);
	assert.equal(got.conflict, false);
});

test("a source that stalls is cut off at 2 s on the clock and named in partial; the rest still answer", async () => {
	const w = world();
	const clock = fakeClock(w.now());
	// The other file sources answer at once here (real reads finish on libuv's pool, out of the test's clock); the car book is the server's memory.
	const instant = Object.fromEntries((["owed", "closeouts", "pool", "trainboard", "jobs"] as const).map((n) => [n, async () => []]));
	w.forwarded();
	const pending = ask(ops(w, { now: clock.now, sleep: (ms) => new Promise<void>((r) => clock.at(ms, r)), sources: { capacity: () => new Promise(() => {}), ...instant } }), "T-15");
	// The lineage's records are real reads on libuv's pool: wait until no file request is in flight (tests/ward.test.ts `settle`), then move the clock.
	for (let quiet = 0; quiet < 10; quiet = process.getActiveResourcesInfo().some((r) => r.startsWith("FSReq") || r === "CloseReq") ? 0 : quiet + 1) await new Promise((r) => setImmediate(r));
	clock.advance(2000);
	const got = await pending;
	assert.deepEqual(got.partial, ["capacity"]);
	assert.deepEqual(cars(got), [`forwarded:${COORD}:forwarded`]);
	assert.equal(clock.elapsed(), 2000);
});

test("after a restart a received car shows unconfirmed (restart)", async () => {
	const w = world({ store: true });
	repo(w);
	await w.opened();
	w.forwarded();
	await trainCar(integratorDeps(w), { car: "T-15", state: "received", train: CODE, departs: "next train", project: "acme" }, ctx(forwardEntry(COORD)));
	w.book.flush();
	const book = new CarBook({ ...w.deps, secret: () => "secret-restart" } as never);
	await book.restored;
	const got = await ask(ops(w, { book: () => book }), "T-15");
	assert.deepEqual(cars(got), [`unknown:${COORD}:unconfirmed (restart):${CODE}`]);
});

test("cli.mjs owner: the lines or --json from the server's answer; with no server it refuses and says how to start one; the id is required", async () => {
	const w = world();
	w.forwarded();
	const answer = await ask(ops(w), "T-15"), out: string[] = [], err: string[] = [];
	assert.equal(await runOwner(async (r) => (assert.deepEqual(r, { cmd: "owner", ticket: "T-15" }), { ok: true, reply: answer as never }), "T-15", false, { out: (t) => void out.push(t), err: (t) => void err.push(t) }), 0);
	assert.match(out.join(""), new RegExp(`^T-15  forwarded car "${COORD} name" \\(Acme/main, awaiting receipt\\) web@${SHA_A} since \\d\\d:\\d\\d\\n`));
	out.length = 0;
	assert.equal(await runOwner(async () => ({ ok: true, reply: answer as never }), "T-15", true, { out: (t) => void out.push(t), err: () => {} }), 0);
	assert.equal(await runOwner(async (r) => (assert.deepEqual(r, { cmd: "owner-here", ticket: "T-15" }), { ok: true, reply: answer as never }), "T-15", true, { out: () => {}, err: () => {} }, true), 0);
	assert.equal(JSON.parse(out.join("")).ticket, "T-15");
	assert.equal(await cli(["owner", "MP-1"], { stateDir: w.stateDir, out: (t) => void out.push(t), err: (t) => void err.push(t) }), 1);
	assert.match(err.join(""), /no sb server is running.*cli\.mjs up/s);
	assert.equal(await cli(["owner"], { stateDir: w.stateDir, out: () => {}, err: () => {} }), 2);
	assert.equal(await cli(["owner", "--json"], { stateDir: w.stateDir, out: () => {}, err: () => {} }), 2);
});

test("review R-F001: past 64 train boards the newest are read (departure order, train codes only) and trainboard is named in partial", async () => {
	const w = world(), dir = join(w.stateDir, "trainboard", "acme");
	// 70 trains from 2026-10-01-a on, ten a day; the ticket rides the newest only. `cars` and `departures` are no trains.
	const codes = Array.from({ length: 70 }, (_, i) => `2026-10-${String(1 + Math.floor(i / 10)).padStart(2, "0")}-${"abcdefghij"[i % 10]}`);
	for (const [i, code] of codes.entries()) {
		mkdirSync(join(dir, code), { recursive: true });
		writeFileSync(join(dir, code, "board.json"), JSON.stringify({ v: 1, project: "acme", app: "web", code, writer: { session: `train-${i}`, pid: 1, started: "2026-10-07T00:00:00Z" }, updated: new Date(w.now()).toISOString(), round: 1, cars: [{ tickets: [i === 69 ? "AB-9" : `OLD-${i}`], branch: "b", head: "f".repeat(40), coordinator: "c", departs: "next", accept: "/a" }], steps: [] }));
	}
	for (const other of ["cars", "departures"]) mkdirSync(join(dir, other), { recursive: true });
	const got = await ask(ops(w), "AB-9");
	assert.deepEqual(got.owners.filter((o) => o.kind === "train").map((o) => `${o.relation}:${o.session}:${o.train}`), [`riding:train-69:${codes[69]}`]);
	assert.deepEqual(got.partial, ["trainboard"]);
	assert.equal((await ask(ops(w), "OLD-1")).owners.filter((o) => o.kind === "train").length, 0, "the oldest are the ones cut");
	assert.equal((await ask(ops(w), "OLD-6")).owners.filter((o) => o.kind === "train").length, 1);
});

test("review R-F002: the server builds the owner op's sources before its socket takes requests (a request in the start window reads them)", () => {
	// A check of the source's order, not of behaviour (re-review RR-F002): the window is between listenControl and the record's write, where the new server's secret is in no file a client can read, and the
	// only waits there are a hello to a live rival (its pid and start time) and the attention's first read; staging either takes a second real server or a hung read, not a cheap seam.
	const main = readFileSync(join(import.meta.dirname, "..", "src", "server", "main.ts"), "utf8");
	const built = main.indexOf("const ownerOps: OwnerOps ="), listens = main.indexOf("await listenControl(");
	assert.ok(built > 0 && listens > 0, "both are found");
	assert.ok(built < listens, "ownerOps is built before listenControl, so the request chain never meets it uninitialized");
});

test("review R-F003: the lineage's role records are read once per request with fs/promises, never with readFileSync, and still map a handover", async () => {
	const w = world(), file = join(w.root, "2026-12-09T00-00-00-000Z_old-2.jsonl");
	mkdirSync(join(w.stateDir, "roles"), { recursive: true });
	writeFileSync(recordPath(w.stateDir, file), JSON.stringify({ role: "main", pane: "wA:p1", tab: "wA:t1", workspace: "wA", file, handedOver: { at: 1, to: "new-2" } }));
	w.forwarded("old-2");
	const reads = mock.method(fs, "readFileSync");
	syncBuiltinESMExports();
	let got: Answer;
	try { got = await ask(ops(w, { look: () => live("new-2") }), "T-15"); } finally { mock.restoreAll(); syncBuiltinESMExports(); }
	const car = got.owners.find((o) => o.kind === "car")!;
	assert.deepEqual([car.session, car.via], ["new-2", ["old-2"]]);
	assert.deepEqual(reads.mock.calls.map((c) => String(c.arguments[0])).filter((p) => p.includes(join(w.stateDir, "roles"))), []);
});

test("review R-F004: ledger and open files are no mains; past 64 mains' files the newest are read and capacity is named in partial", async () => {
	const w = world(), dir = join(w.stateDir, "capacity");
	mkdirSync(dir, { recursive: true });
	const file = (session: string, ticket: string, age: number) => {
		const path = join(dir, `${session}.json`);
		writeFileSync(path, JSON.stringify({ v: 1, session, updated: w.now(), doing: [], ready: [], open: 1, tickets: [{ id: ticket, todo: 1, status: "in_progress", since: w.now() }] }));
		utimesSync(path, (w.now() - age) / 1000, (w.now() - age) / 1000);
	};
	// 60 mains and 100 ledger files that sort before them: the mains are all read, and nothing is cut.
	for (let i = 0; i < 100; i++) writeFileSync(join(dir, `ledger-${String(i).padStart(3, "0")}.json`), "{}");
	for (let i = 0; i < 60; i++) file(`m${String(i).padStart(3, "0")}`, `AB-${i}`, (70 - i) * 60_000);
	const few = await ask(ops(w), "AB-59");
	assert.deepEqual([few.owners.map((o) => o.session), few.partial], [["m059"], undefined]);
	// 71 mains: the newest by its file's time is read though its name sorts last, and the cut is said.
	for (let i = 60; i < 70; i++) file(`m${String(i).padStart(3, "0")}`, `AB-${i}`, (70 - i) * 60_000);
	file("zz-newest", "AB-77", 0);
	const got = await ask(ops(w), "AB-77");
	assert.deepEqual(got.owners.map((o) => o.session), ["zz-newest"]);
	assert.deepEqual(got.partial, ["capacity"]);
});

test("re-review RR-F001: the heir marks of a handover under way are read once per request with fs/promises, never with readFileSync, and still map", async () => {
	const w = world();
	writeHeir(w.stateDir, "old-4", "new-4", w.now());
	w.forwarded("old-4");
	const reads = mock.method(fs, "readFileSync");
	syncBuiltinESMExports();
	let got: Answer;
	try { got = await ask(ops(w, { look: () => live("new-4") }), "T-15"); } finally { mock.restoreAll(); syncBuiltinESMExports(); }
	const car = got.owners.find((o) => o.kind === "car")!;
	assert.deepEqual([car.session, car.via], ["new-4", ["old-4"]]);
	assert.deepEqual(reads.mock.calls.map((c) => String(c.arguments[0])).filter((p) => p.includes(heirsDir(w.stateDir))), []);
});
