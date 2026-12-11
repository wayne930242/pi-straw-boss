import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { type Board, writeBoard } from "../src/train/board.ts";
import { phaseRefusals } from "../src/train/recut.ts";
import { writeDeparture } from "../src/train/departure.ts";
import { stackOf, type StackRow, writeStack } from "../src/train/stack.ts";
import type { StackFile } from "../src/train/stackfile.ts";
import { CODE, type Json, result, sb } from "./train-fixtures.ts";
import { cleanup, git, type Rig, rig } from "./train-guard-rig.ts";

// docs/specs/2026-12-11-stacked-trains.md §3, §4 and §5, slice S5: in a round that began stacked no merge, ci, deploy, deploy-verify or land starts or passes before the re-cut passed; a merge starts on R with every gate
// standing (on R, or on S with a `same` tree); a broken or once-red base refuses with the new-round word; a new round on the base merges as any train.

afterEach(cleanup);
const B = "b".repeat(40), S = "c".repeat(40), R = "d".repeat(40), D = "e".repeat(40), N = "2026-11-06-a";
let next = 0;
function row(kind: string, name: string, o: { round?: number; on?: string; outcome?: string; at?: number; spec?: Json; result?: Json; status?: string } = {}): StackRow {
	const step = sb({ kind, name, round: o.round ?? 1 }, { on: { head: o.on ?? S }, ...o.spec });
	const done = o.outcome ? { result: result({ outcome: o.outcome, at: new Date(Date.UTC(2026, 11, 11, 8, o.at ?? next)).toISOString(), ...o.result }) } : {};
	return { id: ++next, status: o.status ?? (o.outcome ? "completed" : "pending"), metadata: { sb: { ...step, ...done } } };
}
const stacked = (round = 1) => row("assemble", "round", { round, outcome: "passed", result: { head: S }, spec: { stack: { on: N, round: 1, head: B } } });
const recut = (tree: "same" | "differs" | undefined, round = 1) => row("assemble", "re-cut", { round, ...(tree ? { outcome: "passed", result: { head: R, onto: D, tree } } : { status: "in_progress" }), spec: { recut: { from: S } } });
const words = (kind: string, rows: StackRow[], o: Parameters<typeof phaseRefusals>[3] = { starting: true }) => phaseRefusals(99, kind, rows, o).join("; ");

test("before the re-cut passed: a merge, a ci step (a hand-off under another kind), a deploy, a deploy-verify and a land are refused, start or pass", () => {
	for (const kind of ["merge", "ci", "deploy", "deploy-verify", "land"]) {
		assert.match(words(kind, [stacked(), recut(undefined)], { starting: true, on: R }), /waits for this stacked round's re-cut #\d+ to pass/, kind);
		assert.match(words(kind, [stacked()], { starting: false }), /waits for this stacked round's re-cut to pass/, `${kind}: a pass from pending`);
	}
	assert.equal(words("full-check", [stacked()]), "", "the gates run before the re-cut");
	assert.equal(words("merge", [row("assemble", "round", { outcome: "passed", result: { head: S } }), row("full-check", "unit", { outcome: "passed" })], { starting: true, on: R }), "", "an unstacked round: sb checks no gate heads");
});

test("the gate table: a full-check on S stands with same and is required again on R with differs; a pass on S followed by a failed rerun on R refuses; review the same; the merge's on.head is R", () => {
	const gates = [stacked(), row("full-check", "unit", { on: S, outcome: "passed", at: 10 }), row("review", "review", { on: S, outcome: "passed", at: 11 })];
	assert.equal(words("merge", [...gates, recut("same")], { starting: true, on: R }), "");
	assert.match(words("merge", [...gates, recut("same")], { starting: true, on: S }), /its on\.head must be the re-cut head dddddddddddd/);
	const differs = words("merge", [...gates, recut("differs")], { starting: true, on: R });
	assert.match(differs, /full-check unit does not stand .*run it again on the re-cut head/);
	assert.match(differs, /review review does not stand .*run a delta review on the re-cut head/);
	assert.equal(words("merge", [...gates, recut("differs"), row("full-check", "unit", { on: R, outcome: "passed", at: 30 }), row("review", "review", { on: R, outcome: "passed", at: 31 })], { starting: true, on: R }), "");
	assert.match(words("merge", [...gates, recut("same"), row("full-check", "unit", { on: R, outcome: "failed", at: 30 })], { starting: true, on: R }), /full-check unit does not stand \(#\d+ failed\)/, "a newer failed rerun on R is not overridden by the older pass on S");
	assert.equal(words("ci", [...gates, recut("differs")], { starting: true }), "", "only the merge's start reads the gate table");
});

test("a broken base refuses with the new-round word, and a round whose base was red once stays broken after the base ended", () => {
	const word = "sb: base train 2026-11-06-a moved; start round 2: complete this round's open steps void (superseded), then assemble on the base";
	assert.equal(words("merge", [stacked(), recut("same")], { starting: true, on: R, broken: word }), word);
	const rows = [stacked(), recut("same")];
	const red = stackOf({ app: "web", updated: "2026-12-11T09:00:00.000Z", rows, manifestHeads: new Map(), base: () => ({ stack: { v: 1, app: "web", updated: "x", round: 1, head: B, ready: true, merged: true, red: true, removedHeads: [], removedUnknown: false } }) });
	assert.match(red.stack?.why ?? "", /^base train 2026-11-06-a is red/);
	assert.equal(red.stack?.state, "broken");
	const after = stackOf({ app: "web", updated: "2026-12-11T09:05:00.000Z", rows, manifestHeads: new Map(), existing: red, base: () => ({ ended: "landed" }) });
	assert.deepEqual([after.stack?.state, after.stack?.why], ["broken", red.stack?.why], "N's end cannot erase the red");
});

test("a new round on the base merges as any train", () => {
	const rows = [stacked(), row("assemble", "round 2", { round: 2, outcome: "passed", on: R, result: { head: R } }), row("full-check", "unit", { round: 2, on: R, outcome: "passed" })];
	assert.equal(words("merge", rows, { starting: true, on: R }), "");
});

// ---- the same rules in the guard, on a real stacked assemble

const APPS = JSON.stringify({ apps: [{ name: "web", dir: ".", integration: { base: "develop", stages: ["merge"], overlap: 1 } }] });
async function stackedRig(): Promise<{ r: Rig; head: string }> {
	const r = rig({ apps: APPS }), dir = join(r.cwd, "repo");
	writeDeparture(r.stateDir, { project: "acme", code: CODE }, r.cwd, "web");
	mkdirSync(dir);
	git(dir, "init", "-q", "-b", "develop");
	writeFileSync(join(dir, "a"), "a"); git(dir, "add", "a"); git(dir, "commit", "-q", "-m", "b");
	const b = git(dir, "rev-parse", "HEAD");
	writeFileSync(join(dir, "c"), "c"); git(dir, "add", "c"); git(dir, "commit", "-q", "-m", "s");
	const head = git(dir, "rev-parse", "HEAD");
	const board: Board = { v: 1, project: "acme", app: "web", code: N, writer: { session: "s-n", pid: 4242, started: "2026-11-07T07:00:00.000Z" }, updated: r.iso(), round: 1, cars: [], steps: [] };
	writeBoard(r.stateDir, board);
	writeStack(r.stateDir, "acme", N, { v: 1, app: "web", updated: r.iso(), round: 1, head: b, ready: true, merged: false, red: false, removedHeads: [], removedUnknown: false } satisfies StackFile);
	const id = await r.begin(sb({ kind: "assemble", name: "round 1" }, { check: { type: "git", cwd: dir, contains: [b] }, on: { head }, stack: { on: N, round: 1, head: b } }));
	const done = await r.complete(id, result({ head }));
	assert.equal(done.ok, true, done.reason ?? "");
	return { r, head };
}

test("in the guard: a merge before the re-cut is refused (the out-of-order case), and so is a ci step's start and a git-check land completed passed straight from pending", async () => {
	const { r, head } = await stackedRig();
	assert.equal((await r.create(sb({ kind: "merge", name: "merge" }, { on: { head } }))).ok, true);
	const merge = await r.update(r.list.nextId - 1, "in_progress");
	assert.match(merge.reason ?? "", /waits for this stacked round's re-cut to pass/);
	assert.equal((await r.create(sb({ kind: "ci", name: "merge-gate" }, { on: { head } }))).ok, true);
	assert.match((await r.update(r.list.nextId - 1, "in_progress")).reason ?? "", /\(ci\) waits for this stacked round's re-cut/);
	const land = sb({ kind: "land", name: "land" }, { check: { type: "git", cwd: join(r.cwd, "repo"), contains: [head] }, on: { head } });
	assert.equal((await r.create(land)).ok, true);
	const jumped = await r.update(r.list.nextId - 1, "completed", { sb: { ...land, result: result({ head }) } });
	assert.match(jumped.reason ?? "", /\(land\) waits for this stacked round's re-cut/);
});

test("RV-F001: once the round's merge passed, a base turning red no longer refuses ci, deploy, deploy-verify or land, and the round stays re-cut", () => {
	const rows = [stacked(), row("full-check", "unit", { on: S, outcome: "passed", at: 10 }), recut("same"), row("merge", "merge", { on: R, outcome: "passed", at: 40 })];
	const word = "sb: base train 2026-11-06-a is red; start round 2";
	for (const kind of ["ci", "deploy", "deploy-verify", "land"]) assert.equal(words(kind, rows, { starting: true, broken: word }), "", kind);
	assert.equal(words("merge", rows.slice(0, 3), { starting: true, on: R, broken: word }), word, "before the merge the red still refuses");
	const red = () => ({ stack: { v: 1 as const, app: "web", updated: "x", round: 1, head: B, ready: true, merged: true, red: true, removedHeads: [], removedUnknown: false } });
	const file = stackOf({ app: "web", updated: "2026-12-11T09:00:00.000Z", rows, manifestHeads: new Map(), base: red });
	assert.equal(file.stack?.state, "recut");
});

test("RV-F004: with the train's own stack.json unreadable, the round's spec.stack names the base, and a red base still refuses", async () => {
	const { r, head } = await stackedRig();
	writeStack(r.stateDir, "acme", N, { v: 1, app: "web", updated: r.iso(), round: 1, head: (JSON.parse(readFileSync(join(r.stateDir, "trainboard", "acme", N, "stack.json"), "utf8")) as StackFile).head, ready: true, merged: true, red: true, removedHeads: [], removedUnknown: false });
	assert.equal((await r.create(sb({ kind: "ci", name: "merge-gate" }, { on: { head } }))).ok, true);
	writeFileSync(join(r.stateDir, "trainboard", "acme", CODE, "stack.json"), "garbage");
	assert.match((await r.update(r.list.nextId - 1, "in_progress")).reason ?? "", /base train 2026-11-06-a is red/);
});

test("RV2-F001: a base turning red while the merge runs does not refuse that merge's pass, and the round stays re-cut; a pass straight from pending still is refused", () => {
	const gated = [stacked(), row("full-check", "unit", { on: S, outcome: "passed", at: 10 }), recut("same")];
	const word = "sb: base train 2026-11-06-a is red; start round 2";
	assert.equal(words("merge", gated, { starting: false, started: true, on: R, broken: word }), "", "a running merge passes");
	assert.equal(words("merge", gated, { starting: false, started: false, on: R, broken: word }), word, "a jump from pending is refused");
	assert.equal(words("merge", gated, { starting: true, on: R, broken: word }), word, "a start is refused");
	const red = () => ({ stack: { v: 1 as const, app: "web", updated: "x", round: 1, head: B, ready: true, merged: false, red: true, removedHeads: [], removedUnknown: false } });
	const running = [...gated, row("merge", "merge", { on: R, status: "in_progress" })];
	assert.equal(stackOf({ app: "web", updated: "2026-12-11T09:00:00.000Z", rows: running, manifestHeads: new Map(), base: red }).stack?.state, "recut");
});
