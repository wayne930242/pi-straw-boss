import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { run } from "../src/server/cli.ts";
import { type Board, boardPath, factsOf, readBoard, readTrainboards, writeBoard } from "../src/train/board.ts";
import { departedApp, writeDeparture } from "../src/train/departure.ts";
import { stackOf, stackPath, writeStack } from "../src/train/stack.ts";
import type { StackFile } from "../src/train/stackfile.ts";
import { holders, holding, stepWaits, type TrainFacts, waitingTrains, waitMessage } from "../src/train/waits.ts";
import { waitWords } from "../src/carline.ts";
import { result, SHA_A, SHA_B, SHA_C, sb } from "./train-fixtures.ts";

// docs/specs/2026-12-11-stacked-trains.md §1, §2 and §4, slice S2: a stacked or broken round, and an unknown train that departed with `overlap: 1`, hold the app's lane whatever their steps declare; `train clear --lane`
// releases a stale one and records `cleared`; a re-cut waits on its base train merging B, and ends broken when the base moves.

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const N = "2026-12-11-a", N1 = "2026-12-11-b", N2 = "2026-12-11-c";
const stack = (over: Partial<StackFile> = {}): StackFile => ({ v: 1, app: "web", updated: "2026-12-11T09:00:00.000Z", round: 1, head: SHA_B, ready: true, merged: false, red: false, removedHeads: [], removedUnknown: false, ...over });
const facts = (code: string, over: Partial<TrainFacts> = {}): TrainFacts => ({ project: "acme", code, state: "live", steps: [], app: "web", ...over });
const stackedOn = (over: Partial<NonNullable<StackFile["stack"]>> = {}) => stack({ head: SHA_C, stack: { on: N, round: 1, head: SHA_B, recut: 3, state: "stacked", ...over } });

test("a stacked train and an unknown overlap-1 train hold the lane with no declaring step; an unknown train of an overlap-0 app, or with no overlap in its snapshot, does not", () => {
	assert.deepEqual(holding(facts(N1, { stack: stackedOn() })).lanes, ["web"]);
	assert.deepEqual(holding(facts(N1, { stack: stackedOn({ state: "broken", why: "x" }) })).lanes, ["web"]);
	assert.deepEqual(holding(facts(N1, { stack: stackedOn({ state: "recut" }) })).lanes, [], "re-cut: the lane frees");
	assert.deepEqual(holding(facts(N1, { stackUnknown: true, overlap: 1 })).lanes, ["web"]);
	assert.deepEqual(holding(facts(N1, { stackUnknown: true, overlap: 0 })).lanes, []);
	assert.deepEqual(holding(facts(N1, { stackUnknown: true })).lanes, []);
	assert.deepEqual(holding(facts(N1, { stack: stack() })).lanes, [], "a current unstacked file holds nothing");
	assert.deepEqual(holding(facts(N1, { state: "ended", stack: stackedOn() })).lanes, []);
	assert.deepEqual(holding(facts(N1, { state: "stale", stack: stackedOn({ cleared: true }) })).lanes, [], "a stale train's clear of this round releases it");
	assert.deepEqual(holding(facts(N1, { state: "stale", stack: stackedOn(), clears: [{ lane: "web", reason: "gone", by: "t", at: "2026-12-11T09:00:00Z" }] })).lanes, ["web"], "RV-F010: a board clear of an older round does not release a later stacked round");
	assert.deepEqual(holding(facts(N1, { state: "stale", stackUnknown: true, overlap: 1, clears: [{ lane: "web", reason: "gone", by: "t", at: "2026-12-11T09:00:00Z" }] })).lanes, [], "an unknown train is released by the board's clear");
	assert.deepEqual(holding(facts(N1, { state: "live", stack: stackedOn(), clears: [{ lane: "web", reason: "gone", by: "t", at: "2026-12-11T09:00:00Z" }] })).lanes, ["web"], "a live one holds again");
});

test("an unknown train whose departure snapshot has no overlap holds no lane; one that departed with overlap 1 does (departedApp)", () => {
	const root = mkdtempSync(join(process.env.SB_TEST_ROOT!, "stack-w-")); dirs.push(root);
	const state = join(root, "state"), checkout = join(root, "repo");
	mkdirSync(join(checkout, ".git"), { recursive: true }); mkdirSync(join(checkout, ".straw-boss"));
	const apps = (integration: Record<string, unknown>) => writeFileSync(join(checkout, ".straw-boss", "apps.json"), JSON.stringify({ apps: [{ name: "web", dir: ".", integration: { base: "develop", stages: ["merge"], ...integration } }] }));
	apps({});
	writeDeparture(state, { project: "acme", code: N }, checkout, "web");
	apps({ overlap: 1 });
	writeDeparture(state, { project: "acme", code: N1 }, checkout, "web");
	const writer = { session: "s", pid: 4242, started: "2026-12-11T08:00:00.000Z" };
	for (const code of [N, N1]) writeBoard(state, { v: 1, project: "acme", app: "web", code, writer, updated: "2026-12-11T09:00:00.000Z", round: 1, cars: [], steps: [] });
	assert.deepEqual([departedApp(state)("acme", N)?.overlap, departedApp(state)("acme", N1)?.overlap], [undefined, 1]);
	const read = readTrainboards(state, { project: "acme" }).trains.map((b) => factsOf(b, { now: Date.parse("2026-12-11T09:01:00Z"), alive: () => true, opened: departedApp(state) }));
	assert.deepEqual(read.map((t) => holding(t).lanes), [[], ["web"]]);
});

test("N never waits on N+1 for a lane: the waits look only at earlier codes", () => {
	const trains = [facts(N, { steps: [{ id: 5, kind: "merge", status: "in_progress", round: 1, holds: { lane: "web" } }] }), facts(N1, { stack: stackedOn() })];
	assert.deepEqual(stepWaits(trains[0]!, trains[0]!.steps[0]!, { trains }), []);
	assert.deepEqual(holders(trains, { project: "acme", lane: "web", before: N2 }).map((h) => h.code), [N, N1]);
});

test("the base wait holds until N shows a passed merge of B or a landed end, and ends broken when N names another head or round, ends without landing, or is red", () => {
	const recut = { id: 3, kind: "assemble", status: "in_progress" as const, round: 1, recut: true as const };
	const me = facts(N1, { stack: stackedOn(), steps: [recut] });
	const wait = (base: TrainFacts | undefined) => stepWaits(me, recut, { trains: [me, ...(base ? [base] : [])] });
	assert.deepEqual(wait(facts(N, { stack: stack() })), [{ base: { train: N, round: 1, head: SHA_B } }]);
	assert.equal(waitMessage(wait(facts(N, { stack: stack() }))), "waiting: base 1211a merging (bbbbbbbbbbbb)");
	assert.deepEqual(wait(facts(N, { stackUnknown: true })), [{ base: { train: N, round: 1, head: SHA_B } }], "an unknown base keeps waiting");
	assert.deepEqual(wait(undefined), [{ base: { train: N, round: 1, head: SHA_B } }]);
	assert.deepEqual(wait(facts(N, { stack: stack({ merged: true }) })), []);
	assert.deepEqual(wait(facts(N, { state: "ended", ended: "landed", stack: stack() })), []);
	for (const base of [facts(N, { stack: stack({ head: SHA_A }) }), facts(N, { stack: stack({ round: 2 }) }), facts(N, { state: "ended", ended: "none", stack: stack() }), facts(N, { stack: stack({ merged: true, red: true }) })]) {
		const got = wait(base);
		assert.equal(got.length, 1);
		assert.ok("base" in got[0]! && got[0].base.broken, JSON.stringify(got));
	}
	assert.match(waitMessage(wait(facts(N, { stack: stack({ head: SHA_A }) }))), /^waiting: base 1211a broken: moved to aaaaaaaaaaaa in round 1/);
	assert.deepEqual(waitingTrains([me, facts(N, { stack: stack() })]), [N1], "the page's mutual-wait count includes a stacked train");
	assert.deepEqual(waitingTrains([me, facts(N, { stack: stack({ merged: true }) })]), []);
	assert.deepEqual(stepWaits(me, { ...recut, recut: undefined }, { trains: [me] }), [], "only the re-cut waits on the base");
});

test("train clear --lane releases a stale stacked train, keeps updated, records cleared; revived in the same round it reads broken; a new round drops cleared and may stack again", async () => {
	const root = mkdtempSync(join(process.env.SB_TEST_ROOT!, "stack-c-")); dirs.push(root);
	const state = join(root, "state"), updated = "2026-12-11T07:00:00.000Z", now = () => Date.parse("2026-12-11T08:00:00Z");
	const board: Board = { v: 1, project: "acme", app: "web", code: N1, writer: { session: "s", pid: 4242, started: "2026-12-11T06:00:00.000Z" }, updated, round: 1, cars: [], steps: [{ id: 1, kind: "assemble", name: "round", status: "completed", round: 1, outcome: "passed" }] };
	writeBoard(state, board);
	writeStack(state, "acme", N1, { ...stackedOn(), updated });
	const err: string[] = [], out: string[] = [];
	const code = await run(["train", "clear", "--project", "acme", "--train", N1, "--lane", "web", "--reason", "session crashed"], { out: (t) => out.push(t), err: (t) => err.push(t), stateDir: state, train: { now, alive: () => false, user: "tester" } });
	assert.equal(code, 0, err.join(""));
	const after = readBoard(boardPath(state, "acme", N1));
	assert.ok(after.ok);
	assert.equal(after.board.updated, updated);
	const written = JSON.parse(readFileSync(stackPath(state, "acme", N1), "utf8")) as StackFile;
	assert.deepEqual([written.updated, written.stack?.cleared, written.stack?.state], [updated, true, "stacked"]);
	const stale = factsOf({ project: "acme", code: N1, file: "", ...after, stack: written }, { now: now(), alive: () => false });
	assert.deepEqual(holding(stale).lanes, [], "released while stale");
	// Revived: the train publishes again in the same round, and its round is broken.
	const step = (over: Record<string, unknown>, spec: Record<string, unknown>, done?: Record<string, unknown>) => ({ id: 1, status: done ? "completed" : "pending", metadata: { sb: { ...sb({ kind: "assemble", name: "round", train: N1, ...over }, spec), ...(done ? { result: result(done) } : {}) } } });
	const rows = [step({}, { on: { head: SHA_C }, stack: { on: N, round: 1, head: SHA_B } }, { head: SHA_C })];
	const revived = stackOf({ app: "web", updated: "2026-12-11T08:01:00.000Z", rows, manifestHeads: new Map(), existing: written });
	assert.deepEqual([revived.stack?.state, revived.stack?.cleared, revived.stack?.why], ["broken", true, "its lane was cleared while it was stale"]);
	assert.deepEqual(holding(facts(N1, { stack: revived })).lanes, ["web"], "a broken round still holds the lane");
	const round2 = [...rows, { ...step({ round: 2 }, { on: { head: SHA_A }, stack: { on: N, round: 2, head: SHA_A } }, { head: SHA_A }), id: 2 }];
	const fresh = stackOf({ app: "web", updated: "2026-12-11T08:02:00.000Z", rows: round2, manifestHeads: new Map(), existing: revived });
	assert.deepEqual([fresh.round, fresh.stack?.state, fresh.stack?.cleared], [2, "stacked", undefined]);
});

test("RV-F008: a re-cut whose own stack.json is unknown waits on an unknown base", () => {
	const recut = { id: 3, kind: "assemble", status: "in_progress" as const, round: 1, recut: true as const };
	const me = facts(N1, { stackUnknown: true, steps: [recut] });
	const got = stepWaits(me, recut, { trains: [me] });
	assert.deepEqual(got, [{ base: { train: "unknown", round: 0, head: "", unknown: true } }]);
	assert.equal(waitMessage(got), "waiting: base unknown (this train's stack.json is not current)");
});

test("RV-F002: a round stacked again on the same base head after a cleared round starts clean", () => {
	const step = (id: number, round: number) => ({ id, status: "completed", metadata: { sb: { ...sb({ kind: "assemble", name: "round", train: N1, round }, { on: { head: SHA_C }, stack: { on: N, round: 1, head: SHA_B } }), result: result({ head: SHA_C }) } } });
	const broken = stackOf({ app: "web", updated: "2026-12-11T08:01:00.000Z", rows: [step(1, 1)], manifestHeads: new Map(), existing: { ...stackedOn({ cleared: true }), updated: "x" } });
	assert.equal(broken.stack?.state, "broken");
	const again = stackOf({ app: "web", updated: "2026-12-11T08:02:00.000Z", rows: [step(1, 1), step(2, 2)], manifestHeads: new Map(), existing: broken });
	assert.deepEqual([again.round, again.stack?.state, again.stack?.cleared], [2, "stacked", undefined]);
});

test("RV-F006: N's newest land counts: a failed land followed by a passed rerun ends landed", () => {
	const writer = { session: "s", pid: 4242, started: "2026-12-11T08:00:00.000Z" };
	const read = { project: "acme", code: N, file: "", ok: true as const, board: { v: 1 as const, project: "acme", app: "web", code: N, writer, updated: "2026-12-11T09:00:00.000Z", round: 1, cars: [], steps: [
		{ id: 1, kind: "land" as const, name: "land", status: "completed" as const, round: 1, outcome: "failed" as const }, { id: 2, kind: "land" as const, name: "land", status: "completed" as const, round: 1, outcome: "passed" as const }] } };
	assert.equal(factsOf(read, { now: Date.parse("2026-12-11T09:01:00Z"), alive: () => true }).ended, "landed");
});

test("RV2-F002: an unknown base wait keeps its unknown mark through the yard and reads as such in car rows, with no holder", () => {
	const w = { base: { train: "unknown", round: 0, head: "", unknown: true as const } };
	assert.equal(waitWords(w, "en"), "waits base (this train's stack.json is not current)");
	assert.equal(waitWords(w, "zh-TW"), "等底車（這列車的 stack.json 不是最新）");
});
