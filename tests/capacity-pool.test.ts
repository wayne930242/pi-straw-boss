import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { capOfTodos, capTasksOf, joinCaps, type MainCap, type MainFacts, roomFor } from "../src/capacity.ts";
import { createReservations } from "../src/capres.ts";
import { MAIN_CAP_HINT } from "../src/moments.ts";
import type { Item } from "../src/pool/rule.ts";
import { claimReservation, createWorkerCap } from "../src/workercap.ts";
/** No link reached: the store's links of an empty pool. */
const none = () => undefined;

// Capacity with the pool (docs/specs/2026-12-02-todo-pool.md §7): claimable pool items are ready work of the device, so `under` fires for the smallest that fits; a claimed item's points are in use until its
// holder's capacity file shows a worker on that task; a claim's reservation is what its launch takes over; a script's claim is a unit; a main that handed over lists no open work; the `under` hint names the pool.

const NOW = 1_764_633_600_000;
const item = (o: Partial<Item>): Item => ({ v: 1, id: "p_aaaaaaaaaa", project: "/r", kind: "once", task: { subject: "w", points: 2, uid: "t_aaaaaaaaaa" }, posted: { by: "boss", at: NOW }, state: "open", runs: 0, history: [], ...o });
const main = (session: string): MainFacts => ({ session, name: session, workspace: "w1", role: "main", state: "idle", workers: [] });
const cap = (session: string, doing: MainCap["doing"] = []): MainCap => ({ v: 1, session, updated: NOW, doing, ready: [], open: 0 });

test("a claimable pool item is ready work: under fires when it fits", () => {
	const dev = joinCaps({ mains: [main("m1")], caps: [cap("m1")], budget: 4, load1: 0, cores: 8, unattended: true, now: NOW, pool: { items: [item({})], link: none } });
	assert.equal(dev.ready, 1);
	assert.equal(dev.minReady, 2);
	assert.ok(roomFor(dev));
	assert.deepEqual(dev.pool, { open: 1, claimable: 1, claimed: 0, claimedPoints: 0, standingDue: 0 });
	assert.match(MAIN_CAP_HINT, /claim from the pool, dispatch your ready work, or say why not/);
});

test("a claimed item's points count until its holder's file shows a worker on its task; a script's claim is a unit", () => {
	const claimed = item({ state: "claimed", claim: { n: 1, by: "m1", at: NOW, uid: "t_bbbbbbbbbb" } });
	const before = joinCaps({ mains: [main("m1")], caps: [cap("m1")], budget: 4, load1: 0, cores: 8, unattended: true, now: NOW, pool: { items: [claimed], link: none } });
	assert.equal(before.points, 2, "claimed, not yet running");
	assert.equal(before.pool!.claimedPoints, 2);
	const running = joinCaps({ mains: [{ ...main("m1"), workers: ["w1"] }], caps: [cap("m1", [{ owner: "w1", points: 2, uid: "t_bbbbbbbbbb" }])], budget: 4, load1: 0, cores: 8, unattended: true, now: NOW, pool: { items: [claimed], link: none } });
	assert.equal(running.points, 2, "the worker's points, not twice");
	assert.equal(running.pool!.claimedPoints, 0);
	const script = item({ id: "p_cccccccccc", state: "claimed", task: { subject: "nightly", points: 1 }, claim: { n: 1, by: "script:cron", at: NOW, pid: 1 } });
	const withScript = joinCaps({ mains: [main("m1")], caps: [cap("m1")], budget: 4, load1: 0, cores: 8, unattended: true, now: NOW, pool: { items: [script], link: none } });
	assert.deepEqual(withScript.pool!.units, [{ name: "script:cron", points: 1 }]);
	assert.equal(withScript.points, 1);
	assert.deepEqual(capOfTodos(capTasksOf({ tasks: [{ id: 1, subject: "w", status: "in_progress", owner: "w1", uid: "t_bbbbbbbbbb" }] })).doing, [{ owner: "w1", points: 1, uid: "t_bbbbbbbbbb" }], "a job carries its todo's uid");
});

test("a claim's reservation is taken over by the launch of its task: no second reservation", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-cap-pool-")), store = createReservations(dir, () => Date.now());
	const device = { room: () => ({ points: 0, at: Date.now() - 1000, mains: [{ session: "m1", workers: [] }] }), store, session: () => "m1", budget: () => 4, attended: () => false };
	assert.equal(claimReservation(device, 2, "t_bbbbbbbbbb"), undefined, "the claim fits and holds its points");
	assert.equal(store.live(-Infinity, () => false).length, 1);
	const cap = createWorkerCap(device);
	assert.equal(cap.admit("call-1", { agent: "worker", name: "w1", item: "t_bbbbbbbbbb" }), undefined);
	assert.equal(store.live(-Infinity, () => false).length, 1, "the launch took the claim's reservation over");
	assert.match(claimReservation({ ...device, room: () => ({ points: 4, at: Date.now() - 1000, mains: [] }) }, 1, "t_cccccccccc")!, /capacity points/);
});
// A main that handed over writes a capacity file with no open work (G4): tests/carry.test.ts, "a main that handed over counts no work".

test("F002: a claimed item's own launch is not counted twice: budget 2, a 2-point claim, the row from joinCaps", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-cap-pool-f2-")), store = createReservations(dir, () => Date.now());
	const claimed = item({ state: "claimed", claim: { n: 1, by: "m1", at: NOW, uid: "t_bbbbbbbbbb" } });
	let row = joinCaps({ mains: [main("m1")], caps: [cap("m1")], budget: 2, load1: 0, cores: 8, unattended: true, now: Date.now() - 2000, pool: { items: [], link: none } });
	const device = { room: () => row, store, session: () => "m1", budget: () => 2, attended: () => false };
	assert.equal(claimReservation(device, 2, "t_bbbbbbbbbb"), undefined, "the claim fits");
	row = joinCaps({ mains: [main("m1")], caps: [cap("m1")], budget: 2, load1: 0, cores: 8, unattended: true, now: Date.now() - 1000, pool: { items: [claimed], link: none } });
	assert.equal(row.points, 2, "the row counts the claim");
	assert.equal(createWorkerCap(device).admit("c1", { agent: "worker", name: "w1", item: "t_bbbbbbbbbb" }), undefined, "its own launch fits: the claim's points are the launch's");
	assert.ok(createWorkerCap(device).admit("c2", { agent: "worker", name: "w2", item: "t_cccccccccc" }), "another launch does not: the claim still holds its points");
});

test("F002: a launch that names its todo as <session8>#<id> takes over the claim's reservation too", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-cap-pool-f2b-")), store = createReservations(dir, () => Date.now());
	const device = { room: () => ({ points: 0, at: Date.now() - 1000, mains: [{ session: "m1", workers: [] }] }), store, session: () => "m1", budget: () => 4, attended: () => false };
	assert.equal(claimReservation(device, 2, "t_dddddddddd"), undefined);
	const branch = () => [{ type: "custom", customType: "todo/v1", data: { v: 1, nextId: 8, tasks: [{ id: 7, uid: "t_dddddddddd", subject: "w", status: "pending" }] } }];
	assert.equal(createWorkerCap(device).admit("c1", { agent: "worker", name: "w1", item: "m1aaaaaa#7" }, branch), undefined);
	assert.equal(store.live(-Infinity, () => false).filter((r) => r.worker.startsWith("pool:")).length, 0, "the claim's reservation went to the launch");
});

test("R2-F002: after a rotation the successor's launch of its predecessor's claim takes over the claim's points and reservation", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-cap-pool-r2f2-")), store = createReservations(dir, () => Date.now());
	const claimed = item({ state: "claimed", claim: { n: 1, by: "m0", at: NOW, uid: "t_eeeeeeeeee" } });
	let row = joinCaps({ mains: [main("m1")], caps: [cap("m1")], budget: 2, load1: 0, cores: 8, unattended: true, now: Date.now() - 2000, pool: { items: [], link: none } });
	const before = { room: () => row, store, session: () => "m0", budget: () => 2, attended: () => false };
	assert.equal(claimReservation(before, 2, "t_eeeeeeeeee"), undefined);
	row = joinCaps({ mains: [main("m1")], caps: [cap("m1")], budget: 2, load1: 0, cores: 8, unattended: true, now: Date.now() - 1000, pool: { items: [claimed], link: none } });
	const device = { room: () => row, store, session: () => "m1", budget: () => 2, attended: () => false, head: (by: string) => (by === "m0" ? "m1" : by) };
	assert.equal(createWorkerCap(device).admit("c1", { agent: "worker", name: "w1", item: "t_eeeeeeeeee" }), undefined);
});

test("R2-F003: once the row lists a claim, its reservation counts no more, so another main's launch that fits is admitted", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-cap-pool-r2f3-")), store = createReservations(dir, () => Date.now());
	const claimed = item({ state: "claimed", claim: { n: 1, by: "m1", at: NOW, uid: "t_ffffffffff" } });
	let row = joinCaps({ mains: [main("m1"), main("m2")], caps: [cap("m1"), cap("m2")], budget: 4, load1: 0, cores: 8, unattended: true, now: Date.now() - 2000, pool: { items: [], link: none } });
	assert.equal(claimReservation({ room: () => row, store, session: () => "m1", budget: () => 4, attended: () => false }, 2, "t_ffffffffff"), undefined);
	row = joinCaps({ mains: [main("m1"), main("m2")], caps: [cap("m1"), cap("m2")], budget: 4, load1: 0, cores: 8, unattended: true, now: Date.now() + 1000, pool: { items: [claimed], link: none } });
	const m2 = { room: () => row, store, session: () => "m2", budget: () => 4, attended: () => false };
	assert.equal(createWorkerCap(m2).admit("c1", { agent: "worker", name: "w2" }), undefined, "2 in use by the claim + 2 = 4 fits");
});
