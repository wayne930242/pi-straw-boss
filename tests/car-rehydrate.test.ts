import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, test } from "node:test";
import { carMoves } from "../src/server/cartodos.ts";
import { CarBook } from "../src/server/carbook.ts";
import { CarNotices } from "../src/server/carnotices.ts";
import { createReturnWatch } from "../src/carwait.ts";
import { successorOf } from "../src/peertargets.ts";
import { tellVia } from "../src/server/boardpanel.ts";
import { carLineages, savedHolders } from "../src/server/wrapprune.ts";
import { readYards } from "../src/server/trainyard.ts";
import { carRows } from "../src/carline.ts";
import type { SavedBook } from "../src/server/carstore.ts";
import { AWAY_MS, LOOK_MS, MISSING_MS, rehydrator } from "../src/server/carrehydrate.ts";
import { boardPath, carsDir, writeBoard, writeEnd } from "../src/train/board.ts";
import { carFileName, type CarView } from "../src/train/cars.ts";
import { type CarCtx, type CarParams, type CarToolDeps, trainCar } from "../src/traincar.ts";
import { carWorld, type CarWorld, COORD, INTEG, PUBLIC_URL, repo, TRAIN } from "./train-car-rig.ts";
import { CODE, SHA_A, SHA_B } from "./train-fixtures.ts";
import { cleanup, forwardEntry, rig, slipBlock } from "./train-guard-rig.ts";

// The integrator and slip checks decide which receipts survive a restart. Coordinator availability only affects notice routing.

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
async function restarted(queueAge = 0, legacy = true) {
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
	if (legacy) for (const car of saved.cars) car.slip = car.slip!.replace(/^risk:.*\n/m, "").replace(" | lane: normal", "").replace("deploy: none | ", "");
	store.save(saved);
	const book = new CarBook({ ...w.deps, secret: () => `secret-restart-${Math.random()}` } as never);
	await book.restored;
	w.cars.book = book;
	(w as { book: CarBook }).book = book;
	return { w, book };
}
/** The looks of a server that runs on for `ms`; what the last one answered. */
async function later(w: CarWorld, look: ReturnType<typeof rehydrator>, ms: number): Promise<boolean> {
	let done = false;
	for (let left = ms; left > 0; left -= LOOK_MS) { w.tick(Math.min(left, LOOK_MS)); done = await look.tick(); }
	return done;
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
	const reason = String(book.pending().find((p) => p.file.car.head === SHA_B && p.entry.state === "returned")!.entry.reason);
	assert.doesNotMatch(reason, /no new slip/, "its integrator cannot receive it again (CR-F006)");
	assert.match(reason, /send the slip to the tower again/);
});

test("an open train keeps its missing coordinator's receipt held until a fresh receipt allows landing", async () => {
	const { w, book } = await restarted(), at = new Date(w.now()).toISOString();
	await w.opened("develop", [SHA_A]);
	writeBoard(w.stateDir, { v: 1, project: "acme", app: "web", code: CODE, writer: { session: INTEG, pid: 1, started: at }, updated: at, round: 1, cars: [], steps: [] });
	const look = back(w, book, [COORD2, INTEG]);
	assert.equal(await look.tick(), false);
	assert.equal(await later(w, look, AWAY_MS), false, "the looks go on");
	assert.deepEqual((await w.integ.restart())?.entries.map(e => [e.head, e.held]), [[SHA_A, "car on open train; no slip is needed, sb takes it back itself"]], "R3-F004: this server knows the train, which lands it");
	assert.ok(!book.pending().some(p => p.file.car.head === SHA_A));
	assert.equal(w.logs.filter(l => l.includes('"outcome":"held"') && l.includes("open train")).length, 1);
	w.forwarded();
	await trainCar(integratorDeps(w), received("T-15"), ctx(forwardEntry(COORD)));
	w.merged(repo(w).pushed);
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
	assert.equal(await later(w, look, AWAY_MS), false);
	assert.deepEqual((await w.integ.restart())?.entries.map(e => e.head).sort(), [SHA_A, SHA_B]);
	assert.deepEqual(book.pending(), []);
	assert.equal(w.logs.filter(l => l.includes('"outcome":"held"') && l.includes("board")).length, 2);
});

for (const days of [1, 8]) test(`a ${days}-day-old queued car survives save and restart with a checked slip; a refused slip returns`, async () => {
	const { w, book } = await restarted(days * 24 * 3600_000);
	const other = book.heldCars().find(u => u.file.car.head === SHA_B);
	assert.ok(other, "the waiting receipt reached the restart check");
	other.slip = other.slip!.replace("fix/t-16", "fix/other");
	assert.equal(await back(w, book, [INTEG]).tick(), true);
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

const back = (w: CarWorld, book: CarBook, live: string[]) => rehydrator({ book, now: w.now, integrator: async () => INTEG, sessions: async () => live, successor: (id) => (id === COORD2 ? "sess-coord-2b" : id), checkout: async () => w.checkout });

const NEXT = "sess-integ-3";
function takeover(w: CarWorld, owner = NEXT, online = true) {
	const chain = new Map([[INTEG, "middle"], ["middle", NEXT]]);
	w.gone(INTEG);
	w.looks.set(NEXT, { id: NEXT, name: "integ acme", role: "main", pane: "wB:p1", workspace: "wB", foreground: [333], cwd: w.checkout });
	const client = w.client(NEXT, 333, "wB:p1");
	const look = rehydrator({ book: w.book, now: w.now, sessions: async () => [COORD, COORD2, ...(online ? [NEXT] : [])],
		successor: (id, path?: string[]) => successorOf(id, chain, "", path), integrator: async (project: string) => project === "acme" ? owner : undefined,
		checkout: async id => id === NEXT ? w.checkout : undefined });
	return { look, client, deps: { ...integratorDeps(w), client } };
}

test("a live receiver that handed over delays the decision past the reconnect window", async () => {
	const { w, book } = await restarted();
	const live = [COORD, COORD2, NEXT, INTEG];
	const look = rehydrator({ book, now: w.now, sessions: async () => live, successor: id => id === INTEG ? NEXT : id,
		integrator: async () => live.includes(INTEG) ? undefined : NEXT, checkout: async () => w.checkout });
	assert.equal(await look.tick(), false);
	w.tick(2 * AWAY_MS);
	assert.equal(await look.tick(), false);
	assert.equal(book.heldCars().length, 2);
	assert.deepEqual(book.pending(), []);
	live.pop();
	w.gone(INTEG);
	assert.equal(await look.tick(), true);
	assert.equal(book.deploymentReceipts("acme", CODE, NEXT, []).length, 2);
});

test("a resumed receiver that is the project's live integrator takes back its cars immediately", async () => {
	const { w, book } = await restarted();
	const look = rehydrator({ book, now: w.now, sessions: async () => [COORD, COORD2, INTEG, NEXT], successor: id => id === INTEG ? NEXT : id,
		integrator: async project => project === "acme" ? INTEG : undefined, checkout: async id => id === INTEG ? w.checkout : undefined, log: w.deps.log });
	assert.equal(await look.tick(), true);
	assert.equal(book.deploymentReceipts("acme", CODE, INTEG, []).length, 2);
	assert.deepEqual(book.pending().map(p => p.file.car.head), [SHA_B]);
	assert.ok(!w.logs.some(l => l.includes('"outcome":"held"')));
});

test("a live receiver takes back its cars after a full reconnect window without its successor", async () => {
	const { w, book } = await restarted();
	const live = [COORD, COORD2, INTEG];
	const look = rehydrator({ book, now: w.now, sessions: async () => live, successor: id => id === INTEG ? NEXT : id,
		integrator: async () => undefined, checkout: async id => id === INTEG ? w.checkout : undefined });
	assert.equal(await look.tick(), false);
	assert.equal(await later(w, look, AWAY_MS - LOOK_MS), false);
	w.tick(LOOK_MS - 1);
	live.push(NEXT);
	assert.equal(await look.tick(), false);
	live.pop();
	w.tick(1);
	assert.equal(await look.tick(), false, "seeing the successor reset the timeout");
	assert.equal(await later(w, look, AWAY_MS - 1), false);
	w.tick(1);
	assert.equal(await look.tick(), true);
	assert.equal(book.deploymentReceipts("acme", CODE, INTEG, []).length, 2);
	assert.deepEqual(book.deploymentReceipts("acme", CODE, NEXT, []), []);
});

test("a handover wait logs the predecessor once per car, even when the successor reconnects", async () => {
	const { w, book } = await restarted();
	const live = [COORD, COORD2, INTEG, NEXT];
	const look = rehydrator({ book, now: w.now, sessions: async () => live, successor: id => id === INTEG ? NEXT : id,
		integrator: async () => undefined, checkout: async () => w.checkout, log: w.deps.log });
	await look.tick();
	w.tick(2 * AWAY_MS);
	await look.tick();
	live.pop();
	await look.tick();
	live.push(NEXT);
	await look.tick();
	const held = w.logs.filter(l => l.startsWith("cars-rehydrated ") && l.includes('"outcome":"held"'));
	assert.equal(held.length, 2);
	for (const ticket of ["T-15", "T-16"]) assert.equal(held.filter(l => l.includes(ticket) && l.includes(INTEG)).length, 1);
});

test("a resend to the new holder leaves the restart list even after the receipt's forward expired", async () => {
	const { w, book } = await restarted(2 * 24 * 3600_000);
	book.noteForward({ fwd: "c".repeat(16), from: COORD, to: [NEXT], text: slipBlock({}) });
	book.flush();
	w.book = w.cars.book = new CarBook(w.deps);
	await w.book.restored;
	const { look, client } = takeover(w);
	assert.equal((await client.restart())?.entries[0]?.head, SHA_A);
	assert.equal(await look.tick(), true);
	w.book.flush();
	assert.equal(await client.restart(), undefined);
	assert.deepEqual(w.book.restartHint(), []);
});

test("live, unconfirmed and offline books all protect the receiving integrator's whole chain until the cars end", async () => {
	const { w, book } = await restarted();
	const chain = new Map([[INTEG, "middle"], ["middle", NEXT]]);
	const protectedChain = (holders: Iterable<string>) => [...carLineages(holders, chain)].filter(id => !id.startsWith("sess-coord")).sort();
	const ids = [INTEG, "middle", NEXT].sort();
	const before = protectedChain(book.carHolders()), offline = protectedChain(savedHolders(w.dir, w.now()));
	const { look, client } = takeover(w);
	await look.tick();
	assert.deepEqual([before, offline, protectedChain(book.carHolders())], [ids, ids, ids]);
	for (const head of [SHA_A, SHA_B]) await client.set({ car: { project: "acme", head }, state: "returned", fields: { reason: "done" } });
	book.flush();
	assert.deepEqual(protectedChain(book.carHolders()), []);
	assert.deepEqual(protectedChain(savedHolders(w.dir, w.now())), []);
});

test("a successor lands from an intermediate integrator's open, never a different lineage's open", async () => {
	const { w, book } = await restarted(), at = new Date(w.now()).toISOString();
	const open = { main: TRAIN, sender: "outsider", kept: { base: "develop", heads: [SHA_A], url: PUBLIC_URL } };
	w.opens.set(`acme/${CODE}`, open);
	writeBoard(w.stateDir, { v: 1, project: "acme", app: "web", code: CODE, writer: { session: TRAIN, pid: 1, started: at }, updated: at, round: 1, cars: [], steps: [] });
	writeEnd(w.stateDir, "acme", CODE, { v: 1, outcome: "none", reason: "stopped", evidence: "/r/end.log", by: "middle", at });
	w.merged(repo(w).pushed);
	w.gone(TRAIN);
	const { look, client } = takeover(w);
	assert.equal(await look.tick(), true);
	const land = () => client.set({ car: { head: SHA_A, project: "acme" }, state: "landed", fields: { version: "1", commit: repo(w).pushed } });
	await assert.rejects(land(), /was for integrator outsider/);
	open.sender = "middle";
	await land();
	assert.deepEqual(book.viewOf("acme", "web", SHA_A)?.file.states.map(s => s.by.session), [INTEG, NEXT]);
});

test("an empty successor branch needs a project to look up inherited slips", async () => {
	const { w } = await restarted();
	const { look, deps } = takeover(w);
	await look.tick();
	await assert.rejects(trainCar(deps, { car: "T-15", state: "returned", reason: "retry" }, ctx()), /give project/);
});

test("/boss cars groups inherited cars under their holder, with or without a trainboard", async () => {
	const { w, book } = await restarted(), at = new Date(w.now()).toISOString();
	await takeover(w).look.tick();
	const rows = () => {
		const facts = readYards({ stateDir: w.stateDir, now: w.now, book }, { trains: [], mains: new Set(), integrators: new Set() })?.projects[0]?.cars ?? [];
		return carRows({ facts, sent: [], todos: [], me: NEXT, lang: "en", now: w.now() }).flatMap(r => r.tickets).sort();
	};
	const queued = rows();
	writeBoard(w.stateDir, { v: 1, project: "acme", app: "web", code: CODE, writer: { session: TRAIN, pid: 1, started: at }, updated: at, round: 1, cars: [], steps: [] });
	assert.deepEqual([queued, rows()], [["T-15", "T-16"], ["T-15", "T-16"]]);
	assert.equal(book.viewOf("acme", "web", SHA_A)?.file.states[0]?.by.session, INTEG);
});

test("an integrator's successor inherits the checked forward, not the receipt or a second notice, even after another restart", async () => {
	const { w, book } = await restarted();
	const { look, client, deps } = takeover(w);
	assert.equal(await look.tick(), true);
	assert.deepEqual(book.forwardOf(SHA_A, NEXT)?.to, [NEXT]);
	assert.equal(book.forwardOf(SHA_A, INTEG), undefined);
	assert.deepEqual(book.pending().map(p => p.file.car.head), [SHA_B]);
	assert.deepEqual(states(await client.read("acme")), ["T-15:received", "T-16:received"]);
	await assert.rejects(client.set({ car: { head: SHA_A, project: "other" }, state: "returned", fields: { reason: "wrong project" } }), /no forward/);
	await trainCar(deps, { car: "T-15", state: "returned", project: "acme", reason: "rework" }, ctx());
	assert.deepEqual(book.viewOf("acme", "web", SHA_A)?.file.states.map(s => s.by.session), [INTEG, NEXT]);
	book.flush();
	w.book = w.cars.book = new CarBook(w.deps);
	await w.book.restored;
	assert.equal(await takeover(w).look.tick(), true);
	assert.equal(await client.restart(), undefined);
	assert.deepEqual(w.book.pending().map(p => `${p.file.car.head}:${p.entry.state}`).sort(), [`${SHA_A}:returned`, `${SHA_B}:received`]);
});

test("a successor opens a train from the receipt alone and that train can land it", async () => {
	const { w, book } = await restarted(2 * 24 * 3600_000, false);
	const { look, client } = takeover(w);
	await look.tick();
	assert.deepEqual(book.deploymentReceipts("acme", CODE, NEXT, []).map(c => c.head).sort(), [SHA_A, SHA_B]);
	assert.deepEqual(book.deploymentReceipts("acme", CODE, INTEG, []), []);
	const r = rig({ main: true, train: false, cars: { views: await client.read("acme") } });
	const car = { head: SHA_A, tickets: ["T-15"], branch: "fix/t-15", coordinator: COORD, departs: "next", accept: "none" };
	assert.equal((await r.create({ v: 1, project: "acme", app: "web", train: CODE, kind: "train", spec: { cars: [car] } })).ok, true);
	const update = await r.update(1, "in_progress");
	assert.equal(update.ok, true, String(update.reason));
	const input = { why: "shared", message: `train:\n  project: acme\n  app: web\n  code: ${CODE}\n  base: develop\n  integrator: ${NEXT}\n` };
	const out = await r.fire("tool_call", { toolName: "call_tower", toolCallId: "ct1", input });
	assert.ok(!out?.block, String(out?.reason));
	assert.ok(input.message.includes(SHA_A));
	await w.opened();
	book.trainOf("acme", CODE)!.integrator = NEXT;
	w.merged(repo(w).pushed);
	await w.train.set({ state: "landed", car: { head: SHA_A }, fields: { version: "1", commit: repo(w).pushed } });
	assert.deepEqual(book.viewOf("acme", "web", SHA_A)?.file.states.map(s => s.by.session), [INTEG, TRAIN]);
});

for (const state of ["returned", "dropped", "landed"] as const) test(`successor wait after restart: ${state} ${state === "landed" ? "wakes nobody" : "reaches the tower once"}`, async () => {
	const { w, book } = await restarted(0, false);
	const { look, deps, client } = takeover(w);
	await look.tick();
	const calls: string[] = [];
	const watch = createReturnWatch({ waits: [], session: () => NEXT, now: w.now, read: project => client.read(project),
		callTower: async text => { calls.push(text); } });
	const evidence = join(w.root, "failed");
	w.freeze(evidence);
	if (state === "landed") {
		await w.opened();
		book.trainOf("acme", CODE)!.integrator = NEXT;
		w.gone(TRAIN);
		w.merged(repo(w).pushed);
	}
	const fields = state === "landed" ? { version: "1", commit: repo(w).pushed } : state === "dropped" ? { reason: "red", round: 1, evidence } : { reason: "red" };
	await trainCar({ ...deps, returns: watch }, { project: "acme", car: "T-15", state, ...fields }, ctx());
	assert.equal(watch.size(), 1);
	book.flush();
	w.tick(10_000);
	const next = w.cars.book = new CarBook(w.deps);
	await next.restored;
	const sender = new CarNotices({ book: next, now: w.now, tower: () => "tower", intercom: () => ({
		listSessions: async () => [], send: async (to, message) => { assert.equal(to, "tower"); calls.push(message.text); return { id: "sent", delivered: true, delivery: "socket_delivered" } as never; },
	}) });
	await sender.tick(); await watch.tick();
	assert.equal(calls.length, 0, "the successor must not report a lost car while the server is sending");
	w.tick(AWAY_MS);
	await sender.tick(); await watch.tick(); await watch.end();
	assert.equal(watch.size(), 0);
	assert.equal(calls.length, state === "landed" ? 0 : 1);
	if (calls.length) assert.ok(calls[0]!.includes(state) && !calls[0]!.includes("cannot confirm"), calls[0]);
	const views = await client.read("acme");
	assert.deepEqual(views.map(v => [v.unconfirmed, v.terminalNotice?.state, v.terminalNotice?.settled]), [["restart", state, true]]);
});

test("after the forward expires the successor can drop or land a car once the train is gone", async () => {
	const { w, book } = await restarted();
	const { look, deps } = takeover(w);
	await look.tick();
	w.tick(2 * 24 * 3600_000);
	const evidence = join(w.root, "failed");
	w.freeze(evidence);
	await trainCar(deps, { project: "acme", car: "T-16", state: "dropped", reason: "failed", round: 1, evidence }, ctx());
	await w.opened();
	book.trainOf("acme", CODE)!.integrator = NEXT;
	w.gone(TRAIN);
	w.merged(repo(w).pushed);
	await trainCar(deps, { project: "acme", car: "T-15", state: "landed", version: "1", commit: repo(w).pushed }, ctx());
	assert.deepEqual(states(await deps.client.read("acme")), ["T-15:received,landed", "T-16:received,dropped"]);
});

test("a successor's checkout can refuse a previously valid slip", async () => {
	const { w, book } = await restarted();
	apps(w, { budget: 8 });
	assert.equal(await takeover(w).look.tick(), true);
	assert.match(String(book.viewOf("acme", "web", SHA_A)?.file.states[1]?.reason), /train check: .*risk/);
});

for (const online of [true, false]) test(`a ${online ? "wrong-project" : "missing"} successor cannot take a receipt, and the car waits for him, never returned`, async () => {
	const { w, book } = await restarted();
	const { look } = takeover(w, "someone-else", online);
	assert.equal(await look.tick(), false);
	w.tick(MISSING_MS - 1);
	assert.equal(await look.tick(), false);
	w.tick(1);
	assert.equal(await look.tick(), false);
	assert.equal(book.forwardOf(SHA_A, NEXT), undefined);
	assert.equal(book.viewOf("acme", "web", SHA_A), undefined, "the car is no life of the book, so nobody is told it came back");
	assert.deepEqual(book.pending().map((p) => p.entry.state), []);
});

test("a live integrator whose checkout no look can read for minutes after a restart keeps his cars, and takes them back when it can (2026-12-30)", async () => {
	const { w, book } = await restarted();
	let jammed = true;
	const look = rehydrator({ book, now: w.now, integrator: async () => INTEG, sessions: async () => [COORD, COORD2, INTEG], successor: (id) => id,
		checkout: async () => { if (jammed) throw new Error("List sessions timeout"); return w.checkout; } });
	for (let i = 0; i < 6; i++) { assert.equal(await look.tick(), false); w.tick(AWAY_MS); }
	assert.deepEqual(states(await w.integ.read("acme")).filter((s) => s.includes("returned")), []);
	w.tick(3 * MISSING_MS); assert.equal(await look.tick(), false); // he may come back late
	jammed = false;
	assert.equal(await look.tick(), true);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received", "T-16:received"]);
});

/** The server's looks with what they tell, and a checkout that can be unreadable. */
function telling(w: CarWorld, book: CarBook, live: string[], o: { heir?: string; owner?: () => string | undefined } = {}) {
	const at = { jammed: true, told: [] as { to: string; text: string }[], sent: [] as { to: string; text: string; id: string }[], refuse: false };
	const look = rehydrator({ book, now: w.now, sessions: async () => live, successor: (id) => (id === INTEG && o.heir ? o.heir : id), integrator: async () => (o.owner ? o.owner() : INTEG), log: w.deps.log,
		checkout: async () => (at.jammed ? undefined : w.checkout), tell: async (to, text, id) => (at.sent.push({ to, text, id }), at.refuse ? false : (at.told.push({ to, text }), "delivered")) });
	return { at, look };
}

test("#199: a held car is told once to its sender and once to its integrator, who gets it back after minute 10 with no restart", async () => {
	const { w, book } = await restarted();
	const { at, look } = telling(w, book, [COORD, COORD2, INTEG]);
	await look.tick();
	await later(w, look, MISSING_MS - LOOK_MS);
	assert.equal(at.told.length, 0, "not before ten minutes of looks");
	at.refuse = true;
	await later(w, look, LOOK_MS);
	at.refuse = false;
	await later(w, look, 5 * LOOK_MS);
	assert.deepEqual(at.told.map((t) => t.to), [COORD, COORD2, INTEG, INTEG], "a send that was not taken is tried again, one that was is not");
	assert.match(at.told[0]!.text, /holds a car you sent.*\n- acme\/web T-15 at a{12}: .*No new slip is needed/s);
	assert.match(at.told[2]!.text, /holds a car received by you.*T-15/s);
	assert.match(at.told[3]!.text, /holds a car received by you.*T-16/s);
	assert.match(String((await w.integ.restart())?.entries[0]?.held), /apps\.json cannot be read.*sb takes it back itself/);
	book.flush();
	const next = w.book = w.cars.book = new CarBook(w.deps);
	await next.restored;
	const again = telling(w, next, [COORD, COORD2, INTEG]);
	await again.look.tick();
	await later(w, again.look, MISSING_MS + LOOK_MS);
	assert.deepEqual(again.at.told, [], "another start tells nobody twice");
	again.at.jammed = false;
	assert.equal(await again.look.tick(), true);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received", "T-16:received"]);
});

test("#199: a successor hears of the held cars and reads them in state=restart; another session does not", async () => {
	const { w } = await restarted(), chain = new Map([[INTEG, NEXT]]);
	let owner = "somebody-else";
	Object.assign(w.deps, { successor: async (id: string) => successorOf(id, chain, ""), integrator: async () => owner });
	const book = w.book = w.cars.book = new CarBook(w.deps);
	await book.restored;
	w.gone(INTEG);
	w.looks.set(NEXT, { id: NEXT, name: "integ acme", role: "main", pane: "wB:p1", workspace: "wB", foreground: [333], cwd: w.checkout });
	const client = w.client(NEXT, 333, "wB:p1");
	const { at, look } = telling(w, book, [COORD, COORD2, NEXT], { heir: NEXT, owner: () => owner });
	await look.tick();
	await later(w, look, MISSING_MS);
	assert.deepEqual(at.told.map((t) => t.to), [COORD, COORD2, NEXT, NEXT]);
	assert.equal(await client.restart(), undefined, "not the project's live integrator");
	owner = NEXT;
	assert.deepEqual((await client.restart())?.entries.map((e) => [e.head, e.integrator]), [[SHA_A, INTEG], [SHA_B, INTEG]]);
});

test("#199: a night asleep between two looks counts as one look, not as ten minutes without the integrator (RV-F005)", async () => {
	const { w, book } = await restarted();
	const { at, look } = telling(w, book, [COORD, COORD2, INTEG]);
	await look.tick();
	w.tick(8 * 3600_000);
	assert.equal(await look.tick(), false);
	assert.deepEqual([at.told, w.logs.filter((l) => l.includes('"outcome":"held"'))], [[], []]);
	await w.opened("develop", [SHA_A]);
	writeBoard(w.stateDir, { v: 1, project: "acme", app: "web", code: CODE, writer: { session: INTEG, pid: 1, started: new Date(w.now()).toISOString() }, updated: new Date(w.now()).toISOString(), round: 1, cars: [], steps: [] });
	await look.tick();
	w.tick(8 * 3600_000);
	await look.tick();
	assert.deepEqual(at.told, [], "nor as the 30 s of a car on an open train");
});

test("#199: a train that lands while the server holds its car leaves the car on the list for the day's word to a tower, never silently gone", async () => {
	const { w, book } = await restarted(), at = new Date(w.now()).toISOString();
	const rider = { head: SHA_A, tickets: ["T-15"], branch: "fix/t-15", coordinator: COORD, departs: "next", accept: "none" };
	const board = (steps: unknown[]) => writeBoard(w.stateDir, { v: 1, project: "acme", app: "web", code: CODE, writer: { session: INTEG, pid: 1, started: at }, updated: at, round: 1, cars: [rider], steps } as never);
	board([]);
	const look = back(w, book, [COORD]);
	await look.tick();
	await later(w, look, MISSING_MS);
	board([{ id: 1, kind: "land", name: "land", status: "completed", round: 1, outcome: "passed" }]);
	await look.tick();
	assert.match(String((await w.integ.restart())?.entries.find((e) => e.head === SHA_A)?.held), /landed with this head while/);
	w.tick(24 * 3600_000);
	assert.ok(book.lapsed().some((u) => u.file.car.head === SHA_A));
});

test("CR-F004: a train that lands while a car nobody could be told of is held, and a second start within the day: the car stays on the list, and a tower hears of it", async () => {
	const { w, book } = await restarted(), at = new Date(w.now()).toISOString();
	const rider = { head: SHA_A, tickets: ["T-15"], branch: "fix/t-15", coordinator: COORD, departs: "next", accept: "none" };
	const board = (steps: unknown[]) => writeBoard(w.stateDir, { v: 1, project: "acme", app: "web", code: CODE, writer: { session: INTEG, pid: 1, started: at }, updated: at, round: 1, cars: [rider], steps } as never);
	await w.opened("develop", [SHA_A]);
	board([]);
	const look = back(w, book, []);
	await look.tick();
	await later(w, look, AWAY_MS);
	board([{ id: 1, kind: "land", name: "land", status: "completed", round: 1, outcome: "passed" }]);
	w.tick(3600_000);
	book.flush();
	const next = w.book = w.cars.book = new CarBook(w.deps);
	await next.restored;
	await back(w, next, [COORD, COORD2, INTEG]).tick();
	assert.match(String((await w.integ.restart())?.entries.find((e) => e.head === SHA_A)?.held), /landed with this head while/);
	w.tick(24 * 3600_000);
	assert.deepEqual(next.lapsed().map((u) => u.file.car.head), [SHA_A]);
	// Once a tower has it, a later start lets it go.
	next.noteLapsed(next.lapsed()[0]!, "sb-tower-wa");
	next.flush();
	const last = w.book = w.cars.book = new CarBook(w.deps);
	await last.restored;
	await back(w, last, [COORD, COORD2, INTEG]).tick();
	assert.equal(last.heldCars().some((u) => u.file.car.head === SHA_A), false);
	assert.deepEqual(last.lapsed(), []);
});

test("CR-F005: a notice whose answer was lost goes again under the same id with the same words, and not at every look", async () => {
	const { w, book } = await restarted();
	const { at, look } = telling(w, book, [COORD, COORD2, INTEG]);
	at.refuse = true;
	await look.tick();
	await later(w, look, MISSING_MS + 9 * LOOK_MS);
	const of = (to: string) => at.sent.filter((s) => s.to === to);
	assert.ok(of(COORD).length >= 2 && of(COORD).length <= 4, `${of(COORD).length} sends in 90 s`);
	assert.equal(new Set(of(COORD).map((s) => `${s.id} ${s.text}`)).size, 1);
	assert.equal(new Set(of(INTEG).map((s) => s.id)).size, 2, "one id for each car");
	assert.equal(new Set(at.sent.map((s) => s.id)).size, 4, "and for each recipient");
	const sent: { messageId?: string }[] = [];
	await tellVia(() => ({ isConnected: () => true, send: async (_to: string, m: { messageId?: string }) => (sent.push(m), { id: "x", delivered: true, delivery: "queued" }) }) as never, "sb", mkdtempSync(join(tmpdir(), "sb-tell-")), "car_notice")(COORD, "x", undefined, { messageId: "car-1-held" });
	assert.equal(sent[0]!.messageId, "car-1-held");
});

const SHA_NEW = "d".repeat(40);
/** The sender sends a later head of T-15's work while the server holds the car, and the integrator receives it. */
async function replacedBy(w: CarWorld, book: CarBook, branch: string, to = INTEG) {
	w.tick(1000);
	book.noteForward({ fwd: "d".repeat(16), from: COORD, to: [to], text: slipBlock({ head: SHA_NEW, branch }) });
	await w.integ.set({ state: "received", car: { project: "acme", app: "web", head: SHA_NEW }, fields: { train: "2026-11-06-z", departs: "next" } });
}
const A_AND_B = new RegExp(`${SHA_A}.*first sent at 20.*${SHA_NEW}.*first sent at 20`, "s");
for (const [branch, answer] of [["fix/t-15", "returned"], ["fix/t-15-b", "received"]] as const) test(`R2-F001, R2-F007: another live head on ${branch} keeps the car held over a restart too; both sides hear of both heads once, and the integrator sets ${answer} with no new slip`, async () => {
	const { w, book } = await restarted();
	const { at, look } = telling(w, book, [COORD, COORD2, INTEG]);
	await look.tick();
	await later(w, look, MISSING_MS);
	assert.ok(at.told.some((t) => t.to === COORD && /No new slip is needed/.test(t.text)));
	await replacedBy(w, book, branch);
	at.jammed = false;
	at.told.length = 0;
	assert.equal(await look.tick(), false);
	const held = ["T-15:received", "T-15:received (restart)", "T-16:received"];
	assert.deepEqual(states(await w.integ.read("acme")), held, "nothing goes back for another head");
	assert.deepEqual(at.told.map((t) => t.to), [COORD, INTEG]);
	for (const t of at.told) assert.match(t.text, A_AND_B);
	assert.match(String((await w.integ.restart())?.entries.find((e) => e.head === SHA_A)?.held), A_AND_B);
	assert.match(String((await w.integ.restart())?.entries.find((e) => e.head === SHA_A)?.held), /no slip is needed/);
	await later(w, look, 2 * AWAY_MS);
	assert.equal(at.told.length, 2, "once");
	book.flush();
	const next = w.book = w.cars.book = new CarBook(w.deps);
	await next.restored;
	const again = telling(w, next, [COORD, COORD2, INTEG]);
	again.at.jammed = false;
	await again.look.tick();
	assert.deepEqual(states(await w.integ.read("acme")), held);
	assert.deepEqual(again.at.told, []);
	w.tick(1000);
	await trainCar(integratorDeps(w), { ...(answer === "received" ? received("T-15") : { car: "T-15", state: "returned", reason: "the later head replaces it", project: "acme" }), head: SHA_A } as never, ctx(...(answer === "received" ? [] : [forwardEntry(COORD)])));
	assert.deepEqual(next.viewOf("acme", "web", SHA_A)!.file.states.map((x) => x.state), answer === "received" ? ["received"] : ["received", "returned"]);
	assert.equal(await again.look.tick(), true);
	assert.deepEqual(next.viewOf("acme", "web", SHA_NEW)!.file.states.map((x) => x.state), ["received"]);
});

test("R2-F001: heads A then B of one branch rode, and A is sent again while B is held: B comes back and is not replaced by A", async () => {
	const w = world();
	repo(w);
	w.forwarded();
	await trainCar(integratorDeps(w), received("T-15"), ctx(forwardEntry(COORD)));
	await replacedBy(w, w.book, "fix/t-15");
	const sent = w.book.viewOf("acme", "web", SHA_A)!.file.sent;
	w.tick(1000);
	w.book.flush();
	const book = w.book = w.cars.book = new CarBook(w.deps);
	await book.restored;
	const { at, look } = telling(w, book, [COORD, INTEG]);
	await look.tick();
	w.tick(1000);
	w.forwarded();
	await trainCar(integratorDeps(w), { ...received("T-15"), head: SHA_A } as never, ctx(forwardEntry(COORD)));
	at.jammed = false;
	assert.equal(await look.tick(), true);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received", "T-15:received"]);
	assert.equal(book.viewOf("acme", "web", SHA_A)!.file.sent, sent, "it is the ride that was, so B is still the later head");
	assert.deepEqual(at.told, []);
});

test("R2-F005: a later head does not send back a car whose train still runs after a failed land step: the integrator receives it, and its train lands it", async () => {
	const { w, book } = await restarted(0, false), at = new Date(w.now()).toISOString();
	const { at: seen, look } = telling(w, book, [COORD, COORD2, INTEG]);
	await w.opened("develop", [SHA_A]);
	writeBoard(w.stateDir, { v: 1, project: "acme", app: "web", code: CODE, writer: { session: INTEG, pid: 1, started: at }, updated: at, round: 1, cars: [{ head: SHA_A, tickets: ["T-15"], branch: "fix/t-15", coordinator: COORD, departs: "next", accept: "none" }], steps: [{ id: 1, kind: "land", name: "land", status: "completed", round: 1, outcome: "failed" }] } as never);
	await look.tick();
	await replacedBy(w, book, "fix/t-15");
	seen.jammed = false;
	assert.equal(await look.tick(), false);
	assert.equal(book.viewOf("acme", "web", SHA_A), undefined);
	await w.integ.set({ state: "received", car: { project: "acme", app: "web", head: SHA_A }, fields: { train: CODE, departs: "next" } });
	w.merged(repo(w).pushed);
	await w.train.set({ state: "landed", car: { head: SHA_A }, fields: { version: "1", commit: repo(w).pushed } });
	assert.deepEqual(book.viewOf("acme", "web", SHA_A)!.file.states.map((x) => x.state), ["received", "landed"]);
});

test('a landed train keeps the receipt handover without inventing a forward for an unusable slip', async () => {
	for (const slip of [undefined, 'not a slip']) {
		const { w, book } = await restarted(0, false), at = new Date(w.now()).toISOString();
		const { look, client } = takeover(w);
		await w.opened();
		book.trainOf('acme', CODE)!.integrator = NEXT;
		book.heldCars().find(u => u.file.car.head === SHA_A)!.slip = slip;
		writeBoard(w.stateDir, { v: 1, project: 'acme', app: 'web', code: CODE, writer: { session: NEXT, pid: 1, started: at }, updated: at, round: 1,
			cars: [{ head: SHA_A, tickets: ['T-15'], branch: 'fix/t-15', coordinator: COORD, departs: 'next', accept: 'none' }],
			steps: [{ id: 1, kind: 'land', name: 'land', status: 'completed', round: 1, outcome: 'passed' }] } as never);
		await look.tick();
		assert.ok(book.deploymentReceipts('acme', CODE, NEXT, []).some(c => c.head === SHA_A));
		assert.equal(book.forwardOf(SHA_A, NEXT), undefined);
		const receipt = (await client.read('acme')).find(v => v.file.car.head === SHA_A);
		assert.ok(receipt && !receipt.inherited);
		w.merged(repo(w).pushed);
		await w.train.set({ state: 'landed', car: { head: SHA_A }, fields: { version: '1', commit: repo(w).pushed } });
		assert.deepEqual(book.viewOf('acme', 'web', SHA_A)?.file.states.map(s => s.by.session), [INTEG, TRAIN]);
	}
});

test("R3-F002, R3-F004: a car held on an open train that lands is taken back although its slip no longer passes the check, or is not there, and the train sets it landed", async () => {
	for (const slip of ["refused", "gone"]) {
		const { w, book } = await restarted(0, false), at = new Date(w.now()).toISOString();
		const { at: seen, look } = telling(w, book, [COORD, COORD2, INTEG]);
		seen.jammed = false;
		const board = (steps: unknown[]) => writeBoard(w.stateDir, { v: 1, project: "acme", app: "web", code: CODE, writer: { session: INTEG, pid: 1, started: at }, updated: at, round: 1, cars: [{ head: SHA_A, tickets: ["T-15"], branch: "fix/t-15", coordinator: COORD, departs: "next", accept: "none" }], steps } as never);
		await w.opened("develop", [SHA_A]);
		board([]);
		await look.tick();
		await later(w, look, AWAY_MS);
		assert.match(seen.told.find((t) => t.to === COORD)!.text, /car on open train\. No new slip is needed/);
		const held = book.heldCars().find((u) => u.file.car.head === SHA_A)!;
		if (slip === "refused") held.slip = held.slip!.replace("fix/t-15", "fix/other"); else delete held.slip;
		board([{ id: 1, kind: "land", name: "land", status: "completed", round: 1, outcome: "passed" }]);
		await look.tick();
		w.merged(repo(w).pushed);
		await w.train.set({ state: "landed", car: { head: SHA_A }, fields: { version: "1", commit: repo(w).pushed } });
		assert.deepEqual(book.viewOf("acme", "web", SHA_A)!.file.states.map((x) => x.state), ["received", "landed"], slip);
	}
});

test("R3-F003: once the other head landed, the older one stays held for the integrator's word, also over a restart and after the landing left the book", async () => {
	const { w, book } = await restarted();
	const { at, look } = telling(w, book, [COORD, COORD2, INTEG]);
	await look.tick();
	await replacedBy(w, book, "fix/t-15");
	at.jammed = false;
	await look.tick();
	const code = "2026-11-06-z", url = await book.remoteOf(w.checkout);
	book.noteTrain({ project: "acme", code, session: TRAIN, pane: "wA:p2", integrator: INTEG, base: "develop", heads: [SHA_NEW], ...(url ? { url } : {}) });
	w.gone(TRAIN);
	w.merged(repo(w).pushed, SHA_NEW, code);
	w.tick(1000);
	await w.integ.set({ state: "landed", car: { project: "acme", app: "web", head: SHA_NEW }, fields: { version: "1", commit: repo(w).pushed } });
	assert.equal(await look.tick(), false);
	assert.equal(book.viewOf("acme", "web", SHA_A), undefined, "sb does not take the replaced head back");
	assert.match(String((await w.integ.restart())?.entries.find((e) => e.head === SHA_A)?.held), /and has landed; no slip is needed/);
	book.flush();
	const next = w.book = w.cars.book = new CarBook(w.deps);
	await next.restored;
	const again = telling(w, next, [COORD, COORD2, INTEG]);
	again.at.jammed = false;
	assert.equal(await again.look.tick(), false);
	w.tick(4 * 24 * 3600_000);
	next.noteForward({ fwd: "9".repeat(16), from: COORD2, to: [INTEG], text: slipBlock({ tickets: "T-40", head: "9".repeat(40), branch: "fix/t-40", coordinator: COORD2 }) }); // a change, so that the book is saved
	next.flush();
	assert.ok(!next.slips().some((s) => s.head === SHA_NEW), "its landing aged out");
	assert.equal(await again.look.tick(), false);
	assert.equal(next.viewOf("acme", "web", SHA_A), undefined);
	await w.integ.set({ state: "returned", car: { project: "acme", app: "web", head: SHA_A }, fields: { reason: "the later head replaced it" } });
	assert.equal(await again.look.tick(), true);
});

test("R2-F007, R2-F008: each change of the advice goes out once under an id of its own, also when the words before never arrived", async () => {
	const { w, book } = await restarted();
	const { at, look } = telling(w, book, [COORD, COORD2, INTEG]), of = (to: string) => at.sent.filter((x) => x.to === to && x.text.includes(SHA_A.slice(0, 12)));
	at.refuse = true;
	await look.tick();
	await later(w, look, MISSING_MS + AWAY_MS);
	assert.deepEqual([of(COORD).length, new Set(of(COORD).map((x) => x.id)).size], [2, 1], "the same words keep their id");
	await replacedBy(w, book, "fix/t-15-b");
	at.refuse = false;
	await look.tick();
	for (const to of [COORD, INTEG]) {
		assert.match(of(to).at(-1)!.text, A_AND_B);
		assert.doesNotMatch(of(to).at(-1)!.text, /No new slip is needed/);
	}
	// The other head goes back, and the checkout still cannot be read: sb takes the car back itself again.
	w.tick(1000);
	await w.integ.set({ state: "returned", car: { project: "acme", app: "web", head: SHA_NEW }, fields: { reason: "rework" } });
	await later(w, look, 3 * AWAY_MS);
	for (const to of [COORD, INTEG]) assert.match(of(to).at(-1)!.text, /No new slip is needed/);
	assert.deepEqual([of(COORD).length, new Set(of(COORD).map((x) => x.id)).size], [4, 3]);
});

test("CR-F002: two cars of one ticket that both rode before the start both come back", async () => {
	const w = world();
	repo(w);
	w.forwarded();
	await trainCar(integratorDeps(w), received("T-15"), ctx(forwardEntry(COORD)));
	await replacedBy(w, w.book, "fix/t-15-b");
	w.tick(1000);
	w.book.flush();
	const book = w.book = w.cars.book = new CarBook(w.deps);
	await book.restored;
	assert.equal(await back(w, book, [COORD, INTEG]).tick(), true);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received", "T-15:received"]);
});

/** A start whose check of the slips fails for a fault that is gone afterwards. */
const turnedDown = (w: CarWorld, book: CarBook) => rehydrator({ book, now: w.now, sessions: async () => [COORD, COORD2, INTEG], successor: (id) => id, integrator: async () => INTEG, checkout: async () => w.checkout, check: () => ["sb: a fault of the settings"] });
test("#199: a car sb returned at a restart is received again on the same train with no new slip, at the tier it had; an integrator's own return is not", async () => {
	const { w, book } = await restarted(0, false);
	assert.equal(await turnedDown(w, book).tick(), true);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received,returned", "T-16:received,returned"]);
	apps(w, { budget: 8 });
	const out = await trainCar(integratorDeps(w), received("T-15"), ctx()); // his branch need not hold the forward any more
	assert.match(out.text, /T-15 is received/);
	assert.doesNotMatch(out.text, /Retake/);
	assert.equal(book.viewOf("acme", "web", SHA_A)?.file.effectiveTier, "light");
	assert.deepEqual(book.viewOf("acme", "web", SHA_A)?.file.states.map((s) => s.train), [CODE]);
	// He returns it himself: that is an answer, and only a new slip changes it.
	w.tick(1000);
	await trainCar(integratorDeps(w), { car: "T-15", state: "returned", reason: "rework", project: "acme" }, ctx(forwardEntry(COORD)));
	await assert.rejects(trainCar(integratorDeps(w), received("T-15"), ctx(forwardEntry(COORD))), /already returned/);
	// The other one after one more start.
	book.flush();
	const next = w.book = w.cars.book = new CarBook(w.deps);
	await next.restored;
	assert.equal(await back(w, next, [COORD, COORD2, INTEG]).tick(), true);
	await trainCar(integratorDeps(w), received("T-16"), ctx());
	assert.deepEqual(next.viewOf("acme", "web", SHA_B)?.file.states.map((s) => s.state), ["received"]);
	await assert.rejects(trainCar(integratorDeps(w), received("T-15"), ctx(forwardEntry(COORD))), /no forward|already returned/);
});

test("#199: a car sb returned is not received again by a stranger, by a train, or once its sender sent a later slip; its successor may", async () => {
	const { w } = await restarted(), chain = new Map([[INTEG, NEXT]]);
	Object.assign(w.deps, { successor: async (id: string) => successorOf(id, chain, ""), integrator: async () => NEXT });
	const book = w.book = w.cars.book = new CarBook(w.deps);
	await book.restored;
	apps(w, { budget: 8 });
	assert.equal(await back(w, book, [COORD, COORD2, INTEG]).tick(), true);
	await assert.rejects(w.integ.set({ state: "received", car: { project: "acme", app: "web", head: SHA_B }, fields: { train: CODE, departs: "next" } }), /risk/, "the fault is still there");
	apps(w, {});
	const joined = (id: string, pid: number) => { w.looks.set(id, { id, name: id, role: "main", pane: `wB:p${pid}`, workspace: "wB", foreground: [pid], cwd: w.checkout }); return w.client(id, pid, `wB:p${pid}`); };
	const stranger = joined("sess-other", 444), successor = joined(NEXT, 333), again = (head: string) => ({ state: "received" as const, car: { project: "acme", app: "web", head }, fields: { train: CODE, departs: "next" } });
	await assert.rejects(stranger.set(again(SHA_A)), /no forward/);
	await assert.rejects(w.train.set(again(SHA_A)));
	w.tick(1000);
	book.noteForward({ fwd: "d".repeat(16), from: COORD, to: [NEXT], text: slipBlock({ head: "d".repeat(40) }) });
	await assert.rejects(successor.set(again(SHA_A)), /later slip took its place/);
	await trainCar({ ...integratorDeps(w), client: successor }, received("T-16"), ctx());
	assert.deepEqual(book.viewOf("acme", "web", SHA_B)?.file.states.map((s) => s.by.session), [NEXT]);
});

test("CR-F002: a car sb returned is not received again once a later slip of its ticket came, on another branch too", async () => {
	const { w, book } = await restarted(0, false);
	await turnedDown(w, book).tick();
	await replacedBy(w, book, "fix/t-15-b");
	await assert.rejects(w.integ.set({ state: "received", car: { project: "acme", app: "web", head: SHA_A }, fields: { train: CODE, departs: "next" } }), /cannot tell whether.*fix\/t-15-b/);
});

test("CR-F001: a real retake that sb returned at a start keeps its tier and the train it came back from, received again or sent again", async () => {
	for (const how of ["received again", "received again after one more start", "sent again"]) {
		const w = world();
		repo(w);
		apps(w, { budget: 8 });
		w.forwarded();
		await trainCar(integratorDeps(w), received("T-15"), ctx(forwardEntry(COORD)));
		await trainCar(integratorDeps(w), { car: "T-15", state: "returned", reason: "rework", project: "acme" }, ctx(forwardEntry(COORD)));
		w.tick(1000);
		w.forwarded(COORD, SHA_B);
		const receive = () => w.integ.set({ state: "received", car: { project: "acme", app: "web", head: SHA_B }, fields: { train: CODE, departs: "next" } });
		await receive();
		const weight = () => (({ effectiveTier, bumped }) => [effectiveTier, bumped])(w.book.viewOf("acme", "web", SHA_B)!.file);
		assert.deepEqual(weight(), ["medium", CODE], "the fixture is a retake");
		const start = async () => { w.book.flush(); const book = w.book = w.cars.book = new CarBook(w.deps); await book.restored; return book; };
		assert.equal(await turnedDown(w, await start()).tick(), true);
		assert.equal(w.book.viewOf("acme", "web", SHA_B)!.file.states.at(-1)!.state, "returned");
		if (how.endsWith("start")) await start();
		w.tick(1000);
		if (how === "sent again") w.forwarded(COORD, SHA_B);
		await receive();
		assert.deepEqual(weight(), ["medium", CODE], how);
	}
});

test("#199: a new slip after sb's own return is no retake, and its train that never opened takes it", async () => {
	const { w, book } = await restarted(0, false);
	await turnedDown(w, book).tick();
	apps(w, { budget: 8 });
	w.tick(1000);
	w.forwarded();
	const out = await trainCar(integratorDeps(w), received("T-15"), ctx(forwardEntry(COORD)));
	assert.doesNotMatch(out.text, /Retake/);
	assert.equal(book.viewOf("acme", "web", SHA_A)?.file.bumped, undefined);
});

test("an apps.json a look cannot read returns no car, and one pass runs at a time with one checkout look per session", async () => {
	const { w, book } = await restarted();
	let asked = 0, unread = true;
	const look = rehydrator({ book, now: w.now, integrator: async () => INTEG, sessions: async () => [COORD, COORD2, INTEG], successor: (id) => id,
		checkout: async () => (asked++, w.checkout), check: () => unread ? { unread: "apps.json is cut short" } : [] });
	assert.deepEqual(await Promise.all([look.tick(), look.tick()]), [false, false]);
	assert.equal(asked, 1);
	assert.deepEqual(states(await w.integ.read("acme")).filter((s) => s.includes("returned")), []);
	unread = false;
	assert.equal(await look.tick(), true);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received", "T-16:received"]);
});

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
	assert.deepEqual(again.pending().map((p) => `${p.file.car.tickets[0]}:${p.entry.state}`).sort(), ["T-15:returned", "T-16:received"], "T-15's return still needs delivery, not another receipt");
});

test("what a restart keeps of the senders' todos: the moves that are done, and those still due (docs/specs/2026-12-23-car-settle.md)", async () => {
	const { w, book } = await restarted(), uid = "t_k7wrx2jzfq", due = (b: CarBook) => carMoves(b.todoRead().lives, []).map((x) => [x.lives[0]!.file.car.tickets[0], x.move.event, x.move.item]);
	await back(w, book, [COORD, COORD2, INTEG]).tick();
	assert.deepEqual(due(book).map((x) => x.slice(0, 2)), [["T-15", "todo:hand-over"], ["T-16", "todo:hand-over"]]);
	for (const l of book.todoRead().lives) book.updateTodo(l.project, l.key, l.file.states[0]!, (r) => { r.uid = uid; r.done.received = { at: new Date(w.now()).toISOString(), how: "moved", id: 3 }; });
	assert.deepEqual(due(book), []);
	await trainCar(integratorDeps(w), { car: "T-15", state: "returned", reason: "rework", project: "acme" } as CarParams, ctx(forwardEntry(COORD)));
	book.flush();
	const again = new CarBook({ ...w.deps, secret: () => "secret-third" } as never);
	await again.restored;
	assert.equal(await back(w, again, [COORD, COORD2, INTEG]).tick(), true);
	assert.deepEqual(due(again), [["T-15", "todo:reopen", uid]], "T-16 is not handed over twice, and T-15's return is still to be written");
	const left = join(carsDir(w.stateDir, "acme"), carFileName("web", SHA_B)), late = again.todoRead().lives.find((l) => l.file.car.head === SHA_B)!;
	rmSync(left);
	again.updateTodo(late.project, late.key, late.file.states[0]!, (r) => { r.holder = NEXT; });
	assert.equal(existsSync(left), false, "a word about the todo brings no car file back that left with its train");
});

test("a missing coordinator needs neither a wrap nor a live successor to keep its receipt", async () => {
	const { w, book } = await restarted();
	const look = back(w, book, [COORD2, INTEG]);
	assert.equal(await look.tick(), true, "no reconnect wait for the coordinator");
	w.tick(AWAY_MS);
	assert.equal(await look.tick(), true);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received", "T-16:received"]);
	assert.ok(book.forwardOf(SHA_A, INTEG));
	assert.ok(!book.pending().some(p => p.file.car.head === SHA_A), "no replay of received or spurious return");
	const succeeded = await restartedWith(["sess-coord-2b", COORD, INTEG]);
	assert.deepEqual(states(await succeeded.w.integ.read("acme")), ["T-15:received", "T-16:received"], "COORD2's work went on to a live session");
});
test("both receipts survive when the coordinators and the handover successor are gone", async () => {
	const { w, book } = await restarted();
	const look = back(w, book, [INTEG]);
	await look.tick();
	w.tick(AWAY_MS);
	assert.equal(await look.tick(), true);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received", "T-16:received"]);
});

test("restart resolves handovers only for receivers, never for coordinators", async () => {
	const { w, book } = await restarted();
	const look = rehydrator({ book, now: w.now, sessions: async () => [COORD, INTEG], integrator: async () => INTEG,
		successor: id => { assert.equal(id, INTEG); return id; }, checkout: async () => w.checkout });
	assert.equal(await look.tick(), true);
	assert.deepEqual(states(await w.integ.read("acme")), ["T-15:received", "T-16:received"]);
});

test("a missing coordinator never excuses a slip that no longer passes", async () => {
	const { w, book } = await restarted();
	apps(w, { budget: 8 });
	assert.equal(await back(w, book, [INTEG]).tick(), true);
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

/** T-15 received by INTEG, which then handed over to NEXT through a middle session; the server runs on. */
async function handedOver(owner = NEXT) {
	const w = world(), pushed = repo(w).pushed;
	w.forwarded();
	await trainCar(integratorDeps(w), received("T-15"), ctx(forwardEntry(COORD)));
	const { client, deps } = takeover(w), chain = new Map([[INTEG, "middle"], ["middle", NEXT]]);
	Object.assign(w.deps, { successor: async (id: string, path?: string[]) => successorOf(id, chain, "", path), integrator: async () => owner });
	const evidence = join(w.root, "why.md");
	w.freeze(evidence);
	return { w, client, deps, pushed, dropped: { car: { head: SHA_A, project: "acme" }, state: "dropped" as const, fields: { round: 1, reason: "conflict", evidence } } };
}

test("a handover while the server runs: the successor reads and ends the receipt without a restart", async () => {
	const { w, client, dropped } = await handedOver();
	const [car] = await client.read("acme");
	assert.equal(car?.file.car.head, SHA_A);
	assert.ok(car?.inherited, "the successor may name the car by the slip its predecessor received");
	await client.set(dropped);
	assert.deepEqual(w.book.viewOf("acme", "web", SHA_A)?.file.states.map((s) => [s.state, s.by.session]), [["received", INTEG], ["dropped", NEXT]]);
});

test("a handover while the server runs: a train opened for the successor lands the car its predecessor received", async () => {
	const { w, pushed } = await handedOver();
	w.book.noteTrain({ project: "acme", code: CODE, session: TRAIN, pane: "wA:p2", integrator: NEXT, base: "develop", heads: [SHA_A], url: PUBLIC_URL });
	w.merged(pushed);
	await w.train.set({ car: { head: SHA_A }, state: "landed", fields: { version: "1", commit: pushed } });
	assert.deepEqual(w.book.viewOf("acme", "web", SHA_A)?.file.states.map((s) => s.state), ["received", "landed"]);
});

test("a receipt stays with its receiver while the session that asks is not the project's live integrator", async () => {
	const { w, client, dropped } = await handedOver("somebody-else");
	await assert.rejects(client.set(dropped));
	assert.deepEqual(w.book.viewOf("acme", "web", SHA_A)?.file.states.map((s) => s.state), ["received"]);
});
