import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { CarBook } from "../src/server/carbook.ts";
import type { SavedBook } from "../src/server/carstore.ts";
import { AWAY_MS, rehydrator } from "../src/server/carrehydrate.ts";
import { boardPath, writeBoard, writeEnd } from "../src/train/board.ts";
import type { CarView } from "../src/train/cars.ts";
import { type CarCtx, type CarParams, type CarToolDeps, trainCar } from "../src/traincar.ts";
import { carWorld, type CarWorld, COORD, INTEG, repo } from "./train-car-rig.ts";
import { CODE, SHA_A, SHA_B } from "./train-fixtures.ts";
import { cleanup, forwardEntry, slipBlock } from "./train-guard-rig.ts";

// Received cars taken back after an sb server restart (todo #256): a car the integrator received and that had not ended comes back as the book's own when its slip still passes the door's check and its coordinator (or its
// successor) is live; any other is returned with the reason, which the notice sender tells. Twice is never more than once: no second car, no second received notice.

const worlds: CarWorld[] = [];
const world = () => { const w = carWorld({ store: true }); worlds.push(w); return w; };
afterEach(() => (worlds.splice(0).forEach((w) => w.done()), cleanup()));

const COORD2 = "sess-coord-2";
const integratorDeps = (w: CarWorld): CarToolDeps => ({ role: () => "main", train: () => undefined, manifest: () => undefined, client: w.integ, home: w.root });
const ctx = (...entries: unknown[]): CarCtx => ({ cwd: "/", sessionManager: { getBranch: () => entries } });
const received = (car: string) => ({ car, state: "received", train: CODE, departs: "next train", project: "acme" }) satisfies CarParams;
const states = (views: readonly CarView[]) => views.map((v) => `${v.file.car.tickets[0]}:${v.file.states.map((s) => s.state).join(",")}${v.unconfirmed ? ` (${v.unconfirmed})` : ""}`).sort();
const apps = (w: CarWorld, integration: Record<string, unknown>) => writeFileSync(join(w.checkout, ".straw-boss", "apps.json"), JSON.stringify({ apps: [{ name: "web", dir: ".", integration: { base: "develop", ...integration } }] }));

/** T-15 (head A, coordinator COORD) and T-16 (head B, coordinator COORD2) received for train CODE, T-15's received notice told; then the server starts again on the same folder. */
async function restarted(queueAge = 0) {
	const w = world();
	repo(w);
	w.forwarded();
	await trainCar(integratorDeps(w), received("T-15"), ctx(forwardEntry(COORD)));
	const b = slipBlock({ tickets: "T-16", head: SHA_B, branch: "fix/t-16", coordinator: COORD2 });
	w.book.noteForward({ fwd: "b".repeat(16), from: COORD2, to: [INTEG], text: b });
	await trainCar(integratorDeps(w), received("T-16"), ctx(forwardEntry(COORD2, b)));
	const told = w.book.pending().find((p) => p.file.car.head === SHA_A)!;
	w.tick(queueAge); // save, then restart after the queue has waited this long
	w.book.updateNotice("acme", told.name, told.entry, (r) => { r.deliveredAt = new Date(w.now()).toISOString(); });
	w.book.flush();
	// Use the format saved before risk, lane and deploy were required at intake.
	const store = w.deps.store!, saved = store.load().book as SavedBook;
	for (const car of saved.cars) car.slip = car.slip!.replace(/^risk:.*\n/m, "").replace(" | lane: normal", "").replace("deploy: none | ", "");
	store.save(saved);
	const book = new CarBook({ ...w.deps, secret: () => `secret-restart-${Math.random()}` } as never);
	await book.restored;
	w.cars.book = book;
	(w as { book: CarBook }).book = book;
	return { w, book };
}
for (const end of ["none", "landed", "passed", "failed"] as const) test(`restart after ${end}: only the car on the final board of a landed train is skipped`, async () => {
	const { w, book } = await restarted(), at = new Date(w.now()).toISOString();
	const rider = { head: SHA_B, tickets: ["T-16"], branch: "fix/t-16", coordinator: COORD2, departs: "next", accept: "/r/accept.json" };
	writeBoard(w.stateDir, { v: 1, project: "acme", app: "web", code: CODE, writer: { session: INTEG, pid: 1, started: at }, updated: at, round: 1, cars: [rider], steps: [{ id: 1, kind: "land", name: "land", status: "completed", round: 1, outcome: end === "failed" ? "failed" : "passed" }] });
	if (end === "none" || end === "landed") writeEnd(w.stateDir, "acme", CODE, { v: 1, outcome: end, ...(end === "landed" ? { commit: SHA_B } : {}), reason: end === "none" ? "stopped before merge" : "merged", evidence: "/r/end.log", by: INTEG, at });
	assert.equal(await back(w, book, [COORD, COORD2, INTEG]).tick(), true);
	const landed = end === "landed" || end === "passed";
	assert.deepEqual(states(await w.integ.read("acme")), landed ? ["T-15:received"] : ["T-15:received", "T-16:received"]);
	assert.deepEqual(book.pending().map(p => p.entry.state), landed ? [] : ["received"]);
	assert.equal(w.logs.filter(line => line.includes("head on landed train's final board") && line.includes("T-16")).length, landed ? 1 : 0);
	assert.equal(await w.integ.restart(), undefined);
});

test("a removed head with no recorded fate gets a return notice", async () => {
	const { w, book } = await restarted(), at = new Date(w.now()).toISOString();
	writeBoard(w.stateDir, { v: 1, project: "acme", app: "web", code: CODE, writer: { session: INTEG, pid: 1, started: at }, updated: at, round: 1, cars: [], steps: [], removed: [{ ticket: "T-16", head: SHA_B, why: "failed assemble" }] });
	assert.equal(await back(w, book, [INTEG, COORD, COORD2]).tick(), true);
	assert.ok(book.pending().some(p => p.file.car.head === SHA_B && p.entry.state === "returned" && String(p.entry.reason).includes("car dropped from train")));
});

test("an open train keeps its missing coordinator's receipt held until a fresh receipt allows landing", async () => {
	const { w, book } = await restarted(), at = new Date(w.now()).toISOString();
	await w.opened("develop", [SHA_A]);
	writeBoard(w.stateDir, { v: 1, project: "acme", app: "web", code: CODE, writer: { session: INTEG, pid: 1, started: at }, updated: at, round: 1, cars: [], steps: [] });
	const look = back(w, book, [COORD2, INTEG]);
	assert.equal(await look.tick(), false);
	w.tick(AWAY_MS);
	assert.equal(await look.tick(), true);
	assert.equal(await look.tick(), true);
	assert.deepEqual((await w.integ.restart())?.entries.map(e => e.head), [SHA_A]);
	assert.ok(!book.pending().some(p => p.file.car.head === SHA_A));
	assert.equal(w.logs.filter(l => l.includes('"outcome":"held"') && l.includes("open train")).length, 1);
	w.forwarded();
	await trainCar(integratorDeps(w), received("T-15"), ctx(forwardEntry(COORD)));
	await w.train.set({ state: "landed", car: { head: SHA_A }, fields: { version: "1", commit: repo(w).pushed } });
	assert.ok(book.pending().some(p => p.file.car.head === SHA_A && p.entry.state === "landed"));
});

for (const board of ["missing", "corrupt", "mismatched"] as const) test(`${board} board with a landed end leaves receipts on the resend list`, async () => {
	const { w, book } = await restarted(), at = new Date(w.now()).toISOString();
	writeEnd(w.stateDir, "acme", CODE, { v: 1, outcome: "landed", commit: SHA_B, reason: "merged", evidence: "/r/log", by: INTEG, at });
	if (board === "corrupt") writeFileSync(boardPath(w.stateDir, "acme", CODE), "{");
	if (board === "mismatched") writeBoard(w.stateDir, { v: 1, project: "acme", app: "other", code: CODE, writer: { session: INTEG, pid: 1, started: at }, updated: at, round: 1, cars: [], steps: [] });
	const look = back(w, book, [INTEG, COORD, COORD2]);
	assert.equal(await look.tick(), false);
	w.tick(AWAY_MS);
	assert.equal(await look.tick(), true);
	assert.equal(await look.tick(), true);
	assert.deepEqual((await w.integ.restart())?.entries.map(e => e.head).sort(), [SHA_A, SHA_B]);
	assert.deepEqual(book.pending(), []);
	assert.equal(w.logs.filter(l => l.includes('"outcome":"held"') && l.includes("board")).length, 2);
});

for (const days of [1, 8]) test(`a ${days}-day-old queued car survives save and restart with a checked slip; a refused slip returns`, async () => {
	const { w, book } = await restarted(days * 24 * 3600_000);
	const other = book.heldCars().find(u => u.file.car.head === SHA_B);
	assert.ok(other, "the waiting receipt reached the restart check");
	other.slip = other.slip!.replace("fix/t-16", "fix/other");
	assert.equal(await back(w, book, [INTEG], async () => true).tick(), true);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received", "T-16:received,returned"]);
	await w.integ.set({ car: { head: SHA_A, project: "acme" }, state: "returned", fields: { reason: "rework" } }); // still actionable without a resend
});

test("a day-old legacy receipt expires with a return notice", async () => {
	const { w, book } = await restarted();
	for (const u of book.heldCars()) delete u.slip;
	w.tick(24 * 3600_000);
	assert.equal(await back(w, book, []).tick(), true);
	assert.equal(book.pending().filter(p => p.entry.state === "returned" && String(p.entry.reason).includes("receipt expired")).length, 2);
});

test("missing slips return the receipt with a notice", async () => {
	const { w, book } = await restarted();
	for (const u of book.heldCars()) delete u.slip;
	assert.equal(await back(w, book, [INTEG, COORD, COORD2]).tick(), true);
	assert.equal(book.pending().filter(p => p.entry.state === "returned").length, 2);
	assert.equal(await w.integ.restart(), undefined);
});

const back = (w: CarWorld, book: CarBook, live: string[], wrapped?: (id: string) => Promise<boolean>) => rehydrator({ book, wrapped, now: w.now, sessions: async () => live, successor: (id) => (id === COORD2 ? "sess-coord-2b" : id), checkout: async () => w.checkout });

test("todo #256: a received car whose slip passes and whose coordinator is live comes back as the book's own, with no second received notice; a second look and a second start take nothing twice", async () => {
	const { w, book } = await restarted();
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received (restart)", "T-16:received (restart)"], "history until the look");
	assert.equal(await back(w, book, [COORD, COORD2, INTEG]).tick(), true);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received", "T-16:received"]);
	assert.deepEqual(book.pending().map((p) => `${p.file.car.tickets[0]}:${p.entry.state}`), ["T-16:received"], "T-15's received notice was told before the restart");
	assert.ok(book.forwardOf(SHA_A, INTEG), "its forward came back, so the integrator can set it");
	assert.equal(await w.integ.restart(), undefined, "nothing left to resend");
	await back(w, book, [COORD, COORD2, INTEG]).tick();
	assert.equal((await w.integ.read("acme")).length, 2, "no second car");
	// The integrator sets the car from the forward that came back: no resend was needed.
	const out = await trainCar(integratorDeps(w), { car: "T-15", state: "returned", reason: "rework", project: "acme" } as CarParams, ctx(forwardEntry(COORD)));
	assert.match(out.text, /returned/);
	book.flush();
	const again = new CarBook({ ...w.deps, secret: () => "secret-third" } as never);
	await again.restored;
	assert.equal(await back(w, again, [COORD, COORD2, INTEG]).tick(), true);
	assert.deepEqual(again.pending().map((p) => `${p.file.car.tickets[0]}:${p.entry.state}`), ["T-16:received"], "still one received notice to send, and T-15 ended before the start stays history");
});

test("todo #256: a coordinator missing at two looks, its successor gone too, gets its car returned with the reason; a live successor keeps it", async () => {
	const { w, book } = await restarted();
	const look = back(w, book, [COORD2, INTEG]);
	assert.equal(await look.tick(), false, "a first look that misses COORD decides nothing for its car");
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received (restart)", "T-16:received"], "T-16's coordinator is live");
	w.tick(AWAY_MS);
	assert.equal(await look.tick(), true);
	const views = await w.integ.read("acme"), t15 = views.find((v) => v.file.car.tickets[0] === "T-15")!;
	assert.deepEqual(states(views), ["T-15:received,returned", "T-16:received"]);
	assert.match(String(t15.file.states[1]!.reason), /^the sb server restarted and did not take this car back: its coordinator sess-coord-1 is not live; send the slip to the tower again/);
	assert.ok(book.pending().some((p) => p.file.car.head === SHA_A && p.entry.state === "returned"), "the returned notice goes out");
	const succeeded = await restartedWith(["sess-coord-2b", COORD, INTEG]);
	assert.deepEqual(states(await succeeded.w.integ.read("acme")), ["T-15:received", "T-16:received"], "COORD2's work went on to a live session");
});
test("a wrapped coordinator's passing slip survives; an unmarked disappearance still returns the car", async () => {
	const { w, book } = await restarted();
	const look = back(w, book, [INTEG], async id => id === COORD);
	await look.tick();
	w.tick(AWAY_MS);
	assert.equal(await look.tick(), true);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received", "T-16:received,returned"]);
});

test("a successor's wrap retains its predecessor's car on restart", async () => {
	const { w, book } = await restarted();
	assert.equal(await back(w, book, [COORD, INTEG], async id => id === "sess-coord-2b").tick(), true);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received", "T-16:received"]);
});

test("wrap never excuses a slip that no longer passes", async () => {
	const { w, book } = await restarted();
	apps(w, { budget: 8 });
	assert.equal(await back(w, book, [INTEG], async () => true).tick(), true);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received,returned", "T-16:received,returned"]);
});

async function restartedWith(live: string[]) {
	const r = await restarted();
	await back(r.w, r.book, live).tick();
	return r;
}

test("todo #256: a slip that no longer passes the check (the app took a budget, so it needs risk:) is returned with the check's word", async () => {
	const { w, book } = await restarted();
	apps(w, { budget: 8 });
	assert.equal(await back(w, book, [COORD, COORD2, INTEG]).tick(), true);
	const views = await w.integ.read("acme");
	assert.deepEqual(states(views), ["T-15:received,returned", "T-16:received,returned"]);
	assert.match(String(views[0]!.file.states[1]!.reason), /its slip no longer passes train check: .*risk/);
});
