import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { run } from "../src/server/cli.ts";
import { stackWords, trainStatus } from "../src/server/traincmds.ts";
import { readYards } from "../src/server/trainyard.ts";
import { type Board, type BoardStep, writeBoard } from "../src/train/board.ts";
import { writeStack } from "../src/train/stack.ts";
import type { StackFile } from "../src/train/stackfile.ts";

// docs/specs/2026-12-11-stacked-trains.md §6, slice S7: `train status` gives one line per stacked train and carries its `stack.json` in `--json`; the yard row carries the stacked round for the page's chip.

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const N = "2026-12-11-a", N1 = "2026-12-11-b", B = "3f2c1d0a9b8e".padEnd(40, "0"), D = "d".repeat(40), UPDATED = "2026-12-11T09:00:00.000Z", NOW = Date.parse("2026-12-11T09:01:00Z");
const step = (id: number, kind: BoardStep["kind"], status: BoardStep["status"], over: Partial<BoardStep> = {}): BoardStep => ({ id, kind, name: kind, status, round: 1, ...over });
function world() {
	const root = mkdtempSync(join(process.env.SB_TEST_ROOT!, "stack-v-")), state = join(root, "state");
	dirs.push(root);
	const board = (code: string, steps: BoardStep[]): Board => ({ v: 1, project: "acme", app: "web", code, writer: { session: `s-${code}`, pid: 4242, started: "2026-12-11T08:00:00.000Z" }, updated: UPDATED, round: 1, cars: [], steps });
	writeBoard(state, board(N, [step(1, "assemble", "completed", { outcome: "passed" }), step(2, "merge", "in_progress")]));
	writeStack(state, "acme", N, { v: 1, app: "web", updated: UPDATED, round: 1, head: B, ready: true, merged: false, red: false, removedHeads: [], removedUnknown: false });
	writeBoard(state, board(N1, [step(1, "assemble", "completed", { outcome: "passed" }), step(2, "full-check", "completed", { outcome: "passed" }), step(3, "assemble", "in_progress", { name: "re-cut" })]));
	const mine = (part: StackFile["stack"]) => writeStack(state, "acme", N1, { v: 1, app: "web", updated: UPDATED, round: 1, head: "c".repeat(40), ready: true, merged: false, red: false, removedHeads: [], removedUnknown: false, stack: part });
	mine({ on: N, round: 1, head: B, recut: 3, state: "stacked" });
	return { state, mine };
}

test("stackWords: on the base at its head, re-cut with the gates kept or rerun, broken with why", () => {
	assert.equal(stackWords({ on: N, round: 1, head: B, state: "stacked" }), "on 1211a @ 3f2c1d0a9b8e, stacked");
	assert.equal(stackWords({ on: N, round: 1, head: B, state: "recut", tree: "same", onto: D }), "re-cut onto dddddddddddd, gates kept");
	assert.equal(stackWords({ on: N, round: 1, head: B, state: "recut", tree: "differs", onto: D }), "re-cut, gates rerun");
	assert.equal(stackWords({ on: N, round: 1, head: B, state: "broken", why: "base train 2026-12-11-a is red" }), "broken: base train 2026-12-11-a is red");
});

test("train status: a stack line under the stacked train, its re-cut waiting on the base, and --json carrying stack.json", async () => {
	const { state } = world();
	const status = trainStatus({ stateDir: state, now: () => NOW, alive: () => true, load: () => ({ now: 1, cores: 8 }) }, "acme");
	const mine = status.trains.find((t) => t.code === N1)!;
	assert.equal(mine.stack?.stack?.state, "stacked");
	assert.deepEqual(mine.steps.find((s) => s.id === 3)?.waits, [{ base: { train: N, round: 1, head: B } }]);
	const out: string[] = [];
	assert.equal(await run(["train", "status", "--project", "acme"], { out: (t: string) => out.push(t), err: () => {}, stateDir: state, train: { now: () => NOW, alive: () => true, load: () => ({ now: 1, cores: 8 }) } } as never), 0);
	assert.match(out.join(""), /acme web 2026-12-11-b live[^\n]*\n {2}stack: on 1211a @ 3f2c1d0a9b8e, stacked\n/);
	assert.match(out.join(""), /#3 assemble re-cut: in_progress waits base 1211a merging \(3f2c1d0a9b8e\)/);
	const json: string[] = [];
	await run(["train", "status", "--project", "acme", "--json"], { out: (t: string) => json.push(t), err: () => {}, stateDir: state, train: { now: () => NOW, alive: () => true, load: () => ({ now: 1, cores: 8 }) } } as never);
	const parsed = JSON.parse(json.join("")) as { trains: { code: string; stack?: StackFile }[] };
	assert.deepEqual(parsed.trains.find((t) => t.code === N1)?.stack?.stack, { on: N, round: 1, head: B, recut: 3, state: "stacked" });
	assert.equal(parsed.trains.find((t) => t.code === N)?.stack?.stack, undefined, "an unstacked train's file carries no stack part");
});

test("the yard row carries the stacked round for the chip, and the re-cut's base wait", () => {
	const { state, mine } = world();
	const yard = () => readYards({ stateDir: state, now: () => NOW, alive: () => true }, { trains: [], mains: new Set(), integrators: new Set() })!.projects[0]!;
	const row = () => yard().trains.find((t) => t.code === N1)!;
	assert.deepEqual(row().stack, { on: N, state: "stacked" });
	assert.deepEqual(row().steps.find((s) => s.id === 3)?.waits, [{ base: { train: N, round: 1, head: B } }]);
	assert.ok(yard().waiting.includes(N1), "the page's mutual-wait count includes a stacked train");
	mine({ on: N, round: 1, head: B, recut: 3, state: "recut", tree: "same", onto: D });
	assert.deepEqual(row().stack, { on: N, state: "recut", tree: "same", onto: D });
	mine({ on: N, round: 1, head: B, state: "broken", why: "base train 2026-12-11-a ended without landing" });
	assert.deepEqual(row().stack, { on: N, state: "broken", why: "base train 2026-12-11-a ended without landing" });
	assert.equal(yard().trains.find((t) => t.code === N)!.stack, undefined);
});
