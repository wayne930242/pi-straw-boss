import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { type Board, factsOf, readTrainboards, validateBoard } from "../src/train/board.ts";
import type { CarView } from "../src/train/cars.ts";
import { stackOf, type StackRow } from "../src/train/stack.ts";
import type { StackFile } from "../src/train/stackfile.ts";
import { buildBoard } from "../src/trainboard.ts";
import { CODE, type Json, result, SHA_A, SHA_B, SHA_C, sb } from "./train-fixtures.ts";
import { cleanup, git, rig } from "./train-guard-rig.ts";

// docs/specs/2026-12-11-stacked-trains.md §2, slice S2: a train's `stack.json`, derived from its todo list at the same publish as its board (ready, merged, red, removedHeads, the stacked round), and read back only while
// current (`updated` and `round` equal to the board's).

afterEach(cleanup);
const SHA_D = "d".repeat(40), SHA_E = "e".repeat(40);
let next = 0;
/** A row of the list: a step of `kind` and `name` in `round` on head `on`, completed with `outcome` at minute `at` when given. */
function row(kind: string, name: string, o: { round?: number; on?: string; outcome?: string; at?: number; head?: string; status?: string; spec?: Json; result?: Json } = {}): StackRow {
	const status = o.status ?? (o.outcome ? "completed" : "pending");
	const step = sb({ kind, name, round: o.round ?? 1 }, { on: { head: o.on ?? SHA_A }, ...o.spec });
	const done = o.outcome ? { result: result({ outcome: o.outcome, ...(o.outcome === "void" ? { why: "superseded" } : {}), at: new Date(Date.UTC(2026, 11, 11, 8, o.at ?? next)).toISOString(), ...(o.head ? { head: o.head } : {}), ...o.result }) } : {};
	return { id: ++next, status, metadata: { sb: { ...step, ...done } } };
}
const assemble = (head = SHA_A, o: Parameters<typeof row>[2] = {}) => row("assemble", "round", { on: head, outcome: "passed", head, ...o });
const of = (rows: StackRow[], extra: Partial<Parameters<typeof stackOf>[0]> = {}) => stackOf({ app: "web", updated: "2026-12-11T09:00:00.000Z", rows, manifestHeads: new Map(), ...extra });

test("ready: a failed full-check followed by a passed rerun on the head is ready; a pass followed by a newer failure is not; a name with no completed step is not", () => {
	assert.equal(of([assemble(), row("full-check", "unit", { outcome: "failed", at: 10 }), row("full-check", "unit", { outcome: "passed", at: 20 }), row("review", "r", { outcome: "passed", at: 21 })]).ready, true);
	assert.equal(of([assemble(), row("full-check", "unit", { outcome: "passed", at: 10 }), row("full-check", "unit", { outcome: "failed", at: 20 })]).ready, false);
	assert.equal(of([assemble(), row("full-check", "unit", { outcome: "passed", at: 10 }), row("full-check", "lint")]).ready, false, "lint has no completed step");
	assert.equal(of([assemble(), row("full-check", "unit", { outcome: "void", at: 10 })]).ready, false, "a void step is no completion");
	assert.equal(of([assemble(), row("full-check", "unit", { outcome: "passed", on: SHA_B, at: 10 })]).ready, false, "passed on another head");
	assert.equal(of([row("full-check", "unit", { outcome: "passed", at: 10 })]).ready, false, "no assemble passed");
	const tie = of([assemble(), row("full-check", "unit", { outcome: "passed", at: 10 }), row("full-check", "unit", { outcome: "failed", at: 10 })]);
	assert.equal(tie.ready, false, "the higher id breaks a tie of result.at");
});

test("merged, and red: a newest failed ci is red, a failed ci a passed rerun follows is a flake, any rollback started is red", () => {
	const base = [assemble(), row("full-check", "unit", { outcome: "passed", at: 10 })];
	const merged = of([...base, row("merge", "merge", { outcome: "passed", at: 11 })]);
	assert.deepEqual([merged.head, merged.ready, merged.merged, merged.red], [SHA_A, true, true, false]);
	assert.equal(of([...base, row("merge", "merge", { outcome: "passed", on: SHA_B, at: 11 })]).merged, false, "a merge of another head");
	assert.equal(of([...base, row("ci", "pipeline", { outcome: "failed", at: 12 })]).red, true);
	assert.equal(of([...base, row("ci", "pipeline", { outcome: "failed", at: 12 }), row("ci", "pipeline", { outcome: "passed", at: 13 })]).red, false);
	assert.equal(of([...base, row("deploy-verify", "smoke", { outcome: "failed", at: 12 })]).red, true);
	assert.equal(of([...base, row("rollback", "back", { status: "in_progress" })]).red, true);
	assert.equal(of([...base, row("rollback", "back")]).red, false, "a pending rollback is not started");
});

test("the stacked round: stacked from its first assemble's spec.stack, recut once the re-cut passed with its tree and onto, and the head is R then", () => {
	const stack = { on: "2026-12-11-a", round: 1, head: SHA_B };
	const stacked = of([assemble(SHA_C, { spec: { stack } }), row("full-check", "unit", { on: SHA_C, outcome: "passed", at: 10 })]);
	assert.deepEqual(stacked.stack, { ...stack, state: "stacked" });
	assert.equal(stacked.ready, true, "gated on the stacked head");
	const first = assemble(SHA_C, { spec: { stack } }), recut = row("assemble", "re-cut", { on: SHA_C, spec: { recut: { from: SHA_C } } });
	const written = of([first, recut]);
	assert.deepEqual(written.stack, { ...stack, recut: recut.id, state: "stacked" });
	const done = { ...recut, status: "completed", metadata: { sb: { ...(recut.metadata!.sb as Json), result: result({ head: SHA_D, onto: SHA_E, tree: "same", at: "2026-12-11T08:30:00Z" }) } } };
	const same = of([first, row("full-check", "unit", { on: SHA_C, outcome: "passed", at: 10 }), done]);
	assert.deepEqual([same.head, same.stack?.state, same.stack?.tree, same.stack?.onto, same.ready], [SHA_D, "recut", "same", SHA_E, true]);
	const differs = { ...done, metadata: { sb: { ...(done.metadata.sb as Json), result: result({ head: SHA_D, onto: SHA_E, tree: "differs", at: "2026-12-11T08:30:00Z" }) } } };
	assert.equal(of([first, row("full-check", "unit", { on: SHA_C, outcome: "passed", at: 10 }), differs]).ready, false, "differs: the gates on S do not stand on R");
	assert.equal(of([assemble()]).stack, undefined, "an unstacked round has no stack part");
});

test("removedHeads across two rounds: from the manifest, from the car book, from the existing current file; removedUnknown only when none has a head", () => {
	const r1 = assemble(SHA_A, { spec: { removed: [{ ticket: "T-1", why: "red" }] } });
	const r2 = assemble(SHA_B, { round: 2, spec: { removed: [{ ticket: "T-2", why: "red" }, { ticket: "T-3", why: "red" }] } });
	const all = of([r1, r2], { manifestHeads: new Map([["T-1", SHA_C]]), bookHeads: new Map([["T-2", SHA_D]]), existing: { removedCars: [{ ticket: "T-3", head: SHA_E }] } as StackFile });
	assert.deepEqual([all.round, all.removedHeads, all.removedUnknown], [2, [SHA_C, SHA_D, SHA_E], false]);
	const missing = of([r1, r2], { manifestHeads: new Map([["T-1", SHA_C]]), bookHeads: new Map([["T-2", SHA_D]]) });
	assert.deepEqual([missing.removedHeads, missing.removedUnknown], [[SHA_C, SHA_D], true], "T-3's head is nowhere");
	assert.equal(of([r1], { existing: { removedCars: [], removedUnknown: true } as unknown as StackFile, manifestHeads: new Map([["T-1", SHA_C]]) }).removedUnknown, true, "unknown stays unknown");
});

/** The car book's view of a removed joined car (in no manifest): dropped, its coordinator told. */
const dropped = (ticket: string, head: string): CarView => ({
	file: { v: 1, project: "acme", app: "web", car: { tickets: [ticket], branch: `fix/${ticket}`, head }, coordinator: "sess-coord-2", states: [{ state: "dropped", at: "2026-11-07T08:30:00Z", by: { role: "train", name: "train 1106m", session: "sess-train-1" }, round: 1, reason: "unit red", evidence: "/r/unit.log" }] },
	notice: { v: 1, states: { dropped: { attempts: [{ at: "2026-11-07T08:31:00Z", outcome: "delivered" }], deliveredAt: "2026-11-07T08:31:00Z" } as never } },
});
function repo(cwd: string) {
	const dir = join(cwd, "repo");
	mkdirSync(dir);
	git(dir, "init", "-q", "-b", "main");
	writeFileSync(join(dir, "a.txt"), "a");
	git(dir, "add", "a.txt");
	git(dir, "commit", "-q", "-m", "a");
	return { dir, head: git(dir, "rev-parse", "HEAD") };
}

test("the guard writes stack.json at the board's publish, with its updated and round; a removed joined car's head comes from the car book's dropped life", async () => {
	const r = rig({ cars: { views: [dropped("T-99", SHA_C)] } });
	const { dir, head } = repo(r.cwd);
	const id = await r.begin(sb({ kind: "assemble", name: "round 1" }, { check: { type: "git", cwd: dir, contains: [head] }, on: { head }, removed: [{ ticket: "T-99", why: "unit red" }] }));
	assert.equal((await r.complete(id, result({ head }))).ok, true);
	const board = JSON.parse(readFileSync(r.boardFile, "utf8")) as Board, stack = JSON.parse(readFileSync(join(r.stateDir, "trainboard", "acme", CODE, "stack.json"), "utf8")) as StackFile;
	assert.deepEqual([stack.updated, stack.round, stack.head, stack.ready, stack.removedHeads, stack.removedUnknown], [board.updated, board.round, head, true, [SHA_C], false]);
	assert.deepEqual(validateBoard(board), [], "the board keeps the schema every version reads");
	assert.equal("stack" in board, false);
});

test("an unreadable existing stack.json plus a removed joined car whose head is not in this call reads as unknown", async () => {
	const r = rig({ cars: { views: [dropped("T-99", SHA_C)] } });
	const { dir, head } = repo(r.cwd);
	const id = await r.begin(sb({ kind: "assemble", name: "round 1" }, { check: { type: "git", cwd: dir, contains: [head] }, on: { head }, removed: [{ ticket: "T-99", why: "unit red" }] }));
	assert.equal((await r.complete(id, result({ head }))).ok, true);
	const file = join(r.stateDir, "trainboard", "acme", CODE, "stack.json");
	assert.equal((JSON.parse(readFileSync(file, "utf8")) as StackFile).removedUnknown, false);
	// A /reload forgets the heads the book showed; with the file still current, its removedCars carry the head on.
	const again = rig({ reuse: { root: r.root, stateDir: r.stateDir, cwd: r.cwd, entries: r.entries, list: r.list, now: r.now } });
	assert.equal((await again.create(sb({ kind: "full-check", name: "unit" }, { on: { head } }))).ok, true);
	assert.deepEqual((JSON.parse(readFileSync(file, "utf8")) as StackFile).removedHeads, [SHA_C]);
	writeFileSync(file, "garbage");
	const third = rig({ reuse: { root: r.root, stateDir: r.stateDir, cwd: r.cwd, entries: r.entries, list: r.list, now: r.now } });
	assert.equal((await third.create(sb({ kind: "full-check", name: "lint" }, { on: { head } }))).ok, true);
	const stack = JSON.parse(readFileSync(file, "utf8")) as StackFile;
	assert.deepEqual([stack.removedHeads, stack.removedUnknown], [[], true]);
});

test("a board with stacking still passes the old validator byte for byte, and a base wait is never written into it", () => {
	const writer = { session: "s", pid: 1, started: "2026-12-11T08:00:00.000Z" };
	const rows = [row("assemble", "round", { status: "in_progress", spec: { stack: { on: "2026-12-11-a", round: 1, head: SHA_B } } })];
	const board = buildBoard({ project: "acme", code: CODE, app: "web", rows, cars: [], writer, now: Date.parse("2026-12-11T09:00:00Z"), waits: () => [{ base: { train: "2026-12-11-a", round: 1, head: SHA_B } }, { lane: { app: "web", holder: "2026-12-11-a" } }] });
	assert.deepEqual(validateBoard(board), []);
	assert.deepEqual(board.steps[0]!.waits, [{ lane: { app: "web", holder: "2026-12-11-a" } }]);
	const plain = buildBoard({ project: "acme", code: CODE, app: "web", rows: [row("assemble", "round", { status: "in_progress" })], cars: [], writer, now: Date.parse("2026-12-11T09:00:00Z") });
	assert.deepEqual(Object.keys(board), Object.keys(plain), "no new board field");
});

test("a train with no stack.json, one of another round, or one whose updated differs from the board's is unknown and no base; a current one counts", async () => {
	const r = rig();
	const writer = { session: "s", pid: 4242, started: "2026-12-11T08:00:00.000Z" }, updated = "2026-12-11T09:00:00.000Z";
	const board = buildBoard({ project: "acme", code: CODE, app: "web", rows: [assemble()], cars: [], writer, now: Date.parse(updated) });
	const dir = join(r.stateDir, "trainboard", "acme", CODE);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "board.json"), JSON.stringify(board));
	const facts = () => factsOf(readTrainboards(r.stateDir, { project: "acme" }).trains[0]!, { now: Date.parse(updated), alive: () => true });
	assert.equal(facts().stackUnknown, true, "no file");
	const stack = of([assemble()], { updated });
	writeFileSync(join(dir, "stack.json"), JSON.stringify({ ...stack, round: 2 }));
	assert.deepEqual([facts().stackUnknown, facts().stack], [true, undefined], "another round");
	writeFileSync(join(dir, "stack.json"), JSON.stringify({ ...stack, updated: "2026-12-11T08:59:00.000Z" }));
	assert.equal(facts().stackUnknown, true, "behind its board");
	writeFileSync(join(dir, "stack.json"), JSON.stringify(stack));
	assert.deepEqual([facts().stackUnknown, facts().stack?.head, facts().app], [undefined, SHA_A, "web"]);
});
