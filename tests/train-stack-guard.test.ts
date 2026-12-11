import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { type Board, writeBoard } from "../src/train/board.ts";
import { writeStack } from "../src/train/stack.ts";
import { writeDeparture } from "../src/train/departure.ts";
import type { StackFile } from "../src/train/stackfile.ts";
import { validateStep } from "../src/train/spec.ts";
import { CODE, type Json, result, SHA_A, SHA_B, sb, slip } from "./train-fixtures.ts";
import { cleanup, git, handoffOf, MANIFEST_HEADER, type Rig, rig } from "./train-guard-rig.ts";

// docs/specs/2026-12-11-stacked-trains.md §1 and §2, slice S3: a stacked assemble (`spec.stack`) starts and passes only while §1's rule holds on the boards as read now, and passes only when no car of the train is
// already in the base train's head.

afterEach(cleanup);
const N = "2026-11-06-a";
/** A rig whose train departed with these apps.json settings (`overlap` is read from the departure snapshot only, RV-F005). */
const departed = (apps: string) => { const r = rig({ apps }); writeDeparture(r.stateDir, { project: "acme", code: CODE }, r.cwd, "web"); return r; };
const APPS = (overlap?: number) => JSON.stringify({ apps: [{ name: "web", dir: ".", integration: { base: "develop", stages: ["merge"], ...(overlap === undefined ? {} : { overlap }) } }, { name: "api", dir: ".", integration: { base: "develop", stages: ["merge"] } }] });

/** A train `code` of app `app` with a board written now and, unless `stack` is false, a current stack.json. */
function train(r: Rig, code: string, o: { app?: string; stack?: Partial<StackFile> | false; updated?: string } = {}) {
	const updated = o.updated ?? r.iso();
	const board: Board = { v: 1, project: "acme", app: o.app ?? "web", code, writer: { session: `s-${code}`, pid: 4242, started: "2026-11-07T07:00:00.000Z" }, updated, round: 1, cars: [], steps: [{ id: 1, kind: "assemble", name: "round", status: "completed", round: 1, outcome: "passed" }] };
	writeBoard(r.stateDir, board);
	if (o.stack !== false) writeStack(r.stateDir, "acme", code, { v: 1, app: o.app ?? "web", updated, round: 1, head: SHA_B, ready: true, merged: false, red: false, removedHeads: [], removedUnknown: false, ...o.stack });
}
const stacked = (head = SHA_A, on: Json = {}, spec: Json = {}) => sb({ kind: "assemble", name: "round 1" }, { check: { type: "git", cwd: "/work/train", contains: [SHA_B] }, on: { head }, stack: { on: N, round: 1, head: SHA_B, ...on }, ...spec });
const start = async (r: Rig, step: Json) => {
	assert.equal((await r.create(step)).ok, true);
	return r.update(r.list.nextId - 1, "in_progress");
};
const refusedWith = async (got: Promise<{ ok: boolean; reason?: string }>, pattern: RegExp) => {
	const reply = await got;
	assert.equal(reply.ok, false, "refused");
	assert.match(reply.reason ?? "", pattern);
};

test("spec.stack only on an assemble, with a base code, its round and a 40-hex head", () => {
	assert.deepEqual(validateStep(stacked()), []);
	assert.match(validateStep(sb({ kind: "full-check" }, { stack: { on: N, round: 1, head: SHA_B } })).join("; "), /only an assemble step takes stack/);
	assert.match(validateStep(stacked(SHA_A, { on: "1106a", head: "b" })).join("; "), /stack\.on must be the base train's code.*stack\.head must be 40 hex/);
	assert.match(validateStep(stacked(SHA_A, { extra: 1 })).join("; "), /stack\.extra is not a field/);
});

test("a stacked assemble is refused with overlap 0, a base of another app, a later code, a base not ready or merged, a base with no or a stale stack.json", async () => {
	const off = departed(APPS());
	train(off, N);
	await refusedWith(start(off, stacked()), /departed with integration\.overlap 0, not 1/);
	const cases: [string, (r: Rig) => void, Json, RegExp][] = [
		["another app", (r) => train(r, N, { app: "api" }), {}, /is of app api, not web/],
		["a later code", (r) => train(r, "2026-11-06-z"), { on: "2026-11-06-z" }, /departed after 2026-11-06-m/],
		["not ready", (r) => train(r, N, { stack: { ready: false } }), {}, /is not ready to merge/],
		["merged", (r) => train(r, N, { stack: { merged: true } }), {}, /has merged already/],
		["no stack.json", (r) => train(r, N, { stack: false }), {}, /has no current stack\.json/],
		["a stale stack.json", (r) => { train(r, N); writeStack(r.stateDir, "acme", N, { v: 1, app: "web", updated: "2026-11-07T07:00:00.000Z", round: 1, head: SHA_B, ready: true, merged: false, red: false, removedHeads: [], removedUnknown: false }); }, {}, /has no current stack\.json/],
		["another head", (r) => train(r, N, { stack: { head: SHA_A } }), {}, /names head aaaaaaaaaaaa in round 1/],
		["no board", () => {}, {}, /has no board in project acme/],
	];
	for (const [what, setup, on, pattern] of cases) {
		const r = departed(APPS(1));
		setup(r);
		await refusedWith(start(r, stacked(SHA_A, on)), pattern).catch((error: Error) => assert.fail(`${what}: ${error.message}`));
	}
});

test("RV-F005: overlap comes from the departure snapshot only: a train with none is overlap 0 whatever apps.json says now", async () => {
	const r = rig({ apps: APPS(1) });
	train(r, N);
	await refusedWith(start(r, stacked()), /departed with integration\.overlap 0, not 1/);
});

test("a second stacked train, or an unknown train of the app, refuses a stacked assemble; a train of another app does not", async () => {
	const second = departed(APPS(1));
	train(second, N);
	train(second, "2026-11-06-b", { stack: { head: "c".repeat(40), stack: { on: N, round: 1, head: SHA_B, state: "stacked" } } });
	await refusedWith(start(second, stacked()), /train 2026-11-06-b of app web is stacked already/);
	const unknown = departed(APPS(1));
	train(unknown, N);
	train(unknown, "2026-11-06-c", { stack: false });
	await refusedWith(start(unknown, stacked()), /train 2026-11-06-c of app web has no current stack\.json/);
	const other = departed(APPS(1));
	train(other, N);
	train(other, "2026-11-06-c", { app: "api", stack: false });
	const reply = await start(other, stacked());
	assert.equal(reply.ok, true, reply.reason ?? "");
});

/** A repository whose main holds base commit B, a car branch from below B, and the train's head merging both. */
function repo(r: Rig) {
	const dir = join(r.cwd, "repo");
	mkdirSync(dir);
	const commit = (name: string) => (writeFileSync(join(dir, name), name), git(dir, "add", name), git(dir, "commit", "-q", "-m", name), git(dir, "rev-parse", "HEAD"));
	git(dir, "init", "-q", "-b", "develop");
	const root = commit("root"), inBase = commit("in-base"), base = commit("b");
	git(dir, "checkout", "-q", "-b", "car", root);
	const car = commit("car");
	git(dir, "checkout", "-q", "-b", "train", base);
	git(dir, "merge", "-q", "--no-ff", "-m", "car", car);
	return { dir, base, car, inBase, head: git(dir, "rev-parse", "HEAD") };
}

test("a stacked assemble passes with contains holding B, and is refused when a kept car head is an ancestor of B", async () => {
	for (const which of ["car", "inBase"] as const) {
		const r = departed(APPS(1)), g = repo(r), car = which === "car" ? g.car : g.inBase;
		r.entries.push({ type: "custom_message", customType: "straw-tower", content: handoffOf(`${MANIFEST_HEADER}\n${slip({ head: car, accept: "none" })}\n`), timestamp: r.iso() });
		train(r, N, { stack: { head: g.base } });
		const step = sb({ kind: "assemble", name: "round 1" }, { check: { type: "git", cwd: g.dir, contains: [g.base, car] }, on: { head: g.head }, stack: { on: N, round: 1, head: g.base } });
		const begun = await start(r, step);
		assert.equal(begun.ok, true, begun.reason ?? "");
		const done = await r.complete(r.list.nextId - 1, result({ head: g.head }));
		if (which === "car") assert.equal(done.ok, true, done.reason ?? "");
		else assert.match(done.reason ?? "", new RegExp(`car T-15 \\(${car.slice(0, 12)}\\) is already in ${N}'s head`));
	}
	const r = departed(APPS(1)), g = repo(r);
	train(r, N, { stack: { head: g.base } });
	assert.equal((await start(r, sb({ kind: "assemble", name: "round 1" }, { check: { type: "git", cwd: g.dir, contains: [g.car] }, on: { head: g.head }, stack: { on: N, round: 1, head: g.base } }))).ok, true);
	await refusedWith(r.complete(r.list.nextId - 1, result({ head: g.head })), /contains holds 2026-11-06-a's head/);
	assert.equal(CODE, "2026-11-06-m");
});
