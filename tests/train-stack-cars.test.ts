import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { Unconfirmed } from "../src/server/carkeep.ts";
import { trainRestartRule } from "../src/server/carrestartrule.ts";
import { type BoardStep, type CarRow, writeBoard } from "../src/train/board.ts";
import type { CarFile } from "../src/train/cars.ts";
import { type CarCtx, type CarParams, type CarToolDeps, trainCar } from "../src/traincar.ts";
import { carWorld, type CarWorld, COORD, INTEG, repo, TRAIN } from "./train-car-rig.ts";
import { CODE, SHA_A, SHA_B, SHA_C } from "./train-fixtures.ts";
import { cleanup, forwardEntry, slipBlock } from "./train-guard-rig.ts";

// docs/specs/2026-12-11-stacked-trains.md §7, slice S6: each car rides one train at a time, and stacking adds no state and no notice. N+1 (CODE here, stacked on N) neither sets nor carries a car of N; a restart holds each
// received car on its own train; a train's landing lands only the cars of its own board; a car cannot join N+1 once its stacked assemble ran.

const worlds: CarWorld[] = [];
afterEach(() => (worlds.splice(0).forEach((w) => w.done()), cleanup()));
const N = "2026-11-06-a";
const refused = (promise: Promise<unknown>, pattern: RegExp) => assert.rejects(promise, pattern);
const ctx = (...entries: unknown[]): CarCtx => ({ cwd: "/", sessionManager: { getBranch: () => entries } });
const integratorDeps = (w: CarWorld): CarToolDeps => ({ role: () => "main", train: () => undefined, manifest: () => undefined, client: w.integ, home: w.root });
const trainDeps = (w: CarWorld): CarToolDeps => ({ role: () => "train", train: () => ({ project: "acme", code: CODE }), manifest: () => ({ app: "web", cars: [], leftOut: [] }), client: w.train, home: w.root });
const row = (head: string, ticket: string): CarRow => ({ tickets: [ticket], branch: `fix/${ticket}`, head, coordinator: COORD, departs: "next", accept: "none" });
const step = (id: number, kind: BoardStep["kind"], status: BoardStep["status"], over: Partial<BoardStep> = {}): BoardStep => ({ id, kind, name: kind, status, round: 1, ...over });
const board = (w: CarWorld, code: string, cars: CarRow[], steps: BoardStep[]) => writeBoard(w.stateDir, { v: 1, project: "acme", app: "web", code, writer: { session: `s-${code}`, pid: 4242, started: "2026-11-07T06:00:00.000Z" }, updated: "2026-11-07T07:00:00.000Z", round: 1, cars, steps });

/** N (car T-15, SHA_A) and N+1 = CODE (car T-16, SHA_B, stacked on N) both opened by the server, N's head holding T-15; a car T-17 (SHA_C) forwarded after N+1's open. */
async function pair() {
	const w = carWorld();
	worlds.push(w);
	const { pushed } = repo(w), url = await w.book.remoteOf(w.checkout);
	w.book.noteTrain({ project: "acme", code: N, session: "sess-train-n", pane: "wA:p3", integrator: INTEG, app: "web", base: "develop", heads: [SHA_A], ...(url ? { url } : {}) });
	w.book.noteTrain({ project: "acme", code: CODE, session: TRAIN, pane: "wA:p2", integrator: INTEG, app: "web", base: "develop", heads: [SHA_B], ...(url ? { url } : {}) });
	return { w, pushed };
}

test("N+1 cannot set a car of N, and the integrator cannot name N+1 as the carrier of an N car", async () => {
	const { w, pushed } = await pair();
	w.book.noteForward({ fwd: "a".repeat(16), from: COORD, to: [INTEG], text: slipBlock({ tickets: "T-15", head: SHA_A }) });
	const received = await trainCar(integratorDeps(w), { car: "T-15", state: "received", train: N, departs: "next train", project: "acme" } satisfies CarParams, ctx(forwardEntry(COORD, slipBlock({ tickets: "T-15", head: SHA_A }))));
	assert.match(received.text, /is received/);
	await refused(trainCar(trainDeps(w), { car: "T-15", head: SHA_A, state: "dropped", round: 1, reason: "x", evidence: "/r/x.log" } as CarParams, ctx()), /T-15|not|manifest/i);
	w.gone(TRAIN);
	await refused(trainCar(integratorDeps(w), { car: "T-15", head: SHA_A, state: "landed", carrier: CODE, version: "1.0.0", commit: pushed, project: "acme" } as CarParams, ctx(forwardEntry(COORD, slipBlock({ tickets: "T-15", head: SHA_A })))), /received head .* is not an ancestor of landed\.commit/);
	assert.deepEqual(w.book.read("acme").find((v) => v.file.car.head === SHA_A)?.file.states.map((s) => s.state), ["received"], "the N car keeps its state");
});

const life = (head: string, ticket: string, code: string): Unconfirmed => {
	const file: CarFile = { v: 1, project: "acme", app: "web", car: { tickets: [ticket], branch: `fix/${ticket}`, head }, coordinator: COORD, states: [{ state: "received", at: "2026-11-07T07:00:00.000Z", by: { role: "main", name: "integ acme", session: INTEG }, train: code } as never] };
	return { project: "acme", key: `web-${head.slice(0, 12)}`, file, slip: slipBlock({ tickets: ticket, head }) };
};

test("after a restart with both open each received car is held on its own train; N's landing leaves N+1's cars received, and N+1's landing lands no car of N", async () => {
	const { w } = await pair();
	board(w, N, [row(SHA_A, "T-15")], [step(1, "assemble", "completed", { outcome: "passed" }), step(2, "merge", "in_progress")]);
	board(w, CODE, [row(SHA_B, "T-16")], [step(1, "assemble", "completed", { outcome: "passed" }), step(2, "full-check", "in_progress")]);
	const rule = (u: Unconfirmed, code: string) => trainRestartRule(w.deps as never, u, code, w.book.trainOf("acme", code));
	assert.deepEqual(rule(life(SHA_A, "T-15", N), N), { wait: "car on open train", known: true });
	assert.deepEqual(rule(life(SHA_B, "T-16", CODE), CODE), { wait: "car on open train", known: true });
	// N lands: its own car lands, N+1's car stays on its open train.
	board(w, N, [row(SHA_A, "T-15")], [step(1, "assemble", "completed", { outcome: "passed" }), step(2, "merge", "completed", { outcome: "passed" }), step(3, "land", "completed", { outcome: "passed" })]);
	assert.equal(rule(life(SHA_A, "T-15", N), N), "landed");
	assert.deepEqual(rule(life(SHA_B, "T-16", CODE), CODE), { wait: "car on open train", known: true });
	// N+1 lands while N has not: N's car is not landed by it, though N+1's head holds its commits.
	board(w, N, [row(SHA_A, "T-15")], [step(1, "assemble", "completed", { outcome: "passed" }), step(2, "merge", "in_progress")]);
	board(w, CODE, [row(SHA_B, "T-16")], [step(1, "assemble", "completed", { outcome: "passed" }), step(2, "land", "completed", { outcome: "passed" })]);
	assert.equal(rule(life(SHA_B, "T-16", CODE), CODE), "landed");
	assert.deepEqual(rule(life(SHA_A, "T-15", N), N), { wait: "car on open train", known: true });
});

test("a car cannot join N+1 after its stacked assemble ran: the refusal is today's `already assembled`", async () => {
	const { w } = await pair();
	board(w, CODE, [row(SHA_B, "T-16")], [step(1, "assemble", "completed", { outcome: "passed" })]);
	w.book.noteForward({ fwd: "c".repeat(16), from: COORD, to: [INTEG], text: slipBlock({ tickets: "T-17", head: SHA_C }) });
	await refused(trainCar(integratorDeps(w), { car: "T-17", state: "received", train: CODE, departs: "next train", project: "acme" } satisfies CarParams, ctx(forwardEntry(COORD, slipBlock({ tickets: "T-17", head: SHA_C })))), new RegExp(`train ${CODE} already assembled; receive this car for the next train`));
	assert.deepEqual(w.book.trainOf("acme", CODE)?.heads, [SHA_B]);
});
