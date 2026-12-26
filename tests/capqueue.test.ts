import assert from "node:assert/strict";
import fs, { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { capDir, capLine, type MainCap, type MainFacts, type Pressure, readDevice, rowCap, writeCap } from "../src/capacity.ts";
import { launchFacts } from "../src/queue/launch.ts";
import { createQueue, createQueueWatch, placeOf, QUEUE, queueDir, type Ticket } from "../src/capqueue.ts";
import type { Tier } from "../src/priority.ts";
import { type Item, pickOffer, type PoolMain } from "../src/pool/rule.ts";
import { createCapWatch } from "../src/server/capwatch.ts";
import { fakeClock } from "./fake-clock.ts";
/** No link reached: the store's links of an empty pool. */
const none = () => undefined;

// The launch queue of the attended device's red gate (docs/specs/2026-12-05-load-gate.md §2.3, §2.4): a ticket per queued worker launch, granted by the sb server at each capacity look in
// `orderKey` order (none at red, one a minute at amber, up to three at green), a blocked ticket skipped, an unused grant returned with its queue time and dropped after two, a ticket gone with its
// main or its todo, and at a red that does not clear one ticket that waited 60 minutes granted every 15 minutes for the whole device.

const MIN = 60_000;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world() {
	const root = mkdtempSync(join(tmpdir(), "psb-capq-")), dir = queueDir(capDir(join(root, "board")));
	dirs.push(root);
	const clock = fakeClock(Date.parse("2026-12-05T08:00:00Z")), logs: string[] = [];
	const queue = createQueue(dir, clock.now), watch = createQueueWatch(dir);
	const w = { dir, clock, logs, queue, watch, live: new Set(["s-api", "s-web"]), caps: [] as Pick<MainCap, "session" | "open" | "todos">[] };
	/** A launch queued now by `session`. */
	const add = (session: string, name: string, tier: Tier, o: { todo?: number; needs?: number[] } = {}) => queue.add({ session, name, tier, points: 1, ...o }).ticket;
	const tick = (level: Pressure | undefined) => watch.tick({ now: clock.now(), level, live: w.live, caps: w.caps, log: (event, facts) => void logs.push(`${event} ${Object.entries(facts).map(([k, v]) => `${k}=${v}`).join(" ")}`) });
	return { w, add, tick };
}

test("grants come in orderKey order: none at red, one a minute at amber, up to three per look at green", () => {
	const { w, add, tick } = world();
	add("s-web", "web-old", "normal");
	w.clock.advance(30 * MIN);
	add("s-api", "api-low", "low");
	w.clock.advance(MIN);
	add("s-web", "web-new", "normal");
	w.clock.advance(1000);
	add("s-web", "web-later", "normal");
	add("s-api", "api-high", "high"); // queued 31 minutes after web-old: one 60-minute step ahead of it
	assert.deepEqual(tick("red").notices, [], "red: nothing");
	assert.equal(w.queue.all().filter((t) => t.granted).length, 0);

	const amber = tick("amber");
	assert.deepEqual(amber.notices.map((n) => [n.session, n.kind]), [["s-api", "grant"]]);
	assert.equal(amber.notices[0]!.text, "sb: «api-high» may start now; call subagent with that name within 10 min.");
	assert.match(w.logs.at(-1)!, /^admit-granted id=q_[0-9a-f]{10} tier=high waitedMs=0 awakeMs=0 level=amber session=s-api$/);
	w.clock.advance(30_000);
	assert.deepEqual(tick("amber").notices, [], "amber: one a minute");
	w.clock.advance(30_000);
	assert.deepEqual(tick("amber").notices.map((n) => n.text), ["sb: «web-old» may start now; call subagent with that name within 10 min."], "then the next in order");

	w.clock.advance(MIN);
	assert.deepEqual(tick("green").notices.map((n) => n.text.match(/«(.+)»/)![1]), ["web-new", "web-later", "api-low"], "green: up to three a look, in order (the low one last: a step behind the normal ones queued a minute after it)");
	assert.deepEqual(tick(undefined).notices, [], "every ticket is granted; a look with no level is green");
});

test("the next amber look grants both its ordinary place and the withdrawn grant", () => {
	const { w, add, tick } = world();
	const a = add("s-api", "A", "high"), b = add("s-web", "B", "normal"), c = add("s-web", "C", "low");
	assert.deepEqual(tick("amber").notices.map(n => n.id), [a.id]);
	assert.equal(w.queue.withdraw("s-api", "A")?.id, a.id);
	w.clock.advance(MIN);
	assert.deepEqual(tick("amber").notices.map(n => n.id), [b.id, c.id]);
});

test("a grant surrendered just before expiry is handed on at the next look, but an expired grant returns no slot", () => {
	for (const active of [true, false]) {
		const { w, add, tick } = world();
		const first = add("s-api", "one", "high"), next = add("s-web", "two", "normal");
		assert.deepEqual(tick("amber").notices.map(n => n.id), [first.id]);
		w.clock.advance(QUEUE.grantMs - (active ? 1 : 0));
		assert.equal(w.queue.withdraw("s-api", "one")?.id, first.id);
		w.clock.advance(MIN);
		assert.deepEqual(tick("red").notices.map(n => n.id), active ? [next.id] : []);
	}
});

test("withdrawal between the grant check and its rename suppresses the notice and returns the recreated grant once", () => {
	const { w, add, tick } = world(), a = add("s-api", "A", "high"), b = add("s-web", "B", "normal");
	const path = join(w.dir, `${a.id}.json`), rename = fs.renameSync;
	let raced = false;
	try {
		fs.renameSync = (from, to) => {
			if (to === path) { assert.equal(w.queue.withdraw(a.session, a.name)?.id, a.id); raced = true; }
			rename(from, to);
		};
		syncBuiltinESMExports();
		const granting = tick("amber");
		assert.ok(raced && existsSync(path), "the grant write recreated the withdrawn ticket");
		const next = tick("red");
		assert.deepEqual({ notified: granting.notices.map(n => n.id), next: next.notices.map(n => n.id) }, { notified: [], next: [b.id] });
		assert.ok(!granting.tickets.some(t => t.id === a.id), "the board should not show the withdrawn grant");
		add("s-api", "C", "low");
		assert.deepEqual(tick("red").notices, [], "the returned grant was used once");
	} finally { fs.renameSync = rename; syncBuiltinESMExports(); }
});

test("a blocked ticket is skipped, and a prerequisite another ticket launches goes first with its dependent's place", () => {
	const { w, add, tick } = world();
	w.caps = [{ session: "s-api", open: 3, todos: [{ id: 1, subject: "schema" }, { id: 2, subject: "endpoint" }, { id: 3, subject: "docs" }] }];
	const dependent = add("s-api", "api-endpoint", "high", { todo: 2, needs: [1] });
	w.clock.advance(MIN);
	add("s-web", "web-page", "normal");
	w.clock.advance(MIN);
	const prereq = add("s-api", "api-schema", "low", { todo: 1 }); // queued last and low: it stands in its high dependent's place
	assert.deepEqual(tick("green").notices.map((n) => n.text.match(/«(.+)»/)![1]), ["api-schema", "web-page"], "the dependent waits on todo 1, which is open; its prerequisite goes first");
	assert.equal(w.queue.all().find((t) => t.id === dependent.id)!.granted, undefined);
	assert.ok(w.queue.all().find((t) => t.id === prereq.id)!.granted);

	w.queue.remove(prereq.id); // its launch started
	w.caps = [{ session: "s-api", open: 2, todos: [{ id: 2, subject: "endpoint" }, { id: 3, subject: "docs" }] }]; // todo 1 completed
	w.clock.advance(MIN);
	assert.deepEqual(tick("green").notices.map((n) => [n.kind, n.text.match(/«(.+)»/)![1]]), [["grant", "api-endpoint"]], "its prerequisite done, the dependent is granted");

	const { w: v, add: addV, tick: tickV } = world();
	v.caps = [{ session: "s-web", open: 2, todos: [{ id: 7, subject: "fixture" }, { id: 8, subject: "e2e" }] }];
	addV("s-web", "web-e2e", "high", { todo: 8, needs: [7] }); // its prerequisite is no ticket: it blocks all the same
	assert.deepEqual(tickV("green").notices, []);
	v.caps = [{ session: "s-web", open: 1 }]; // a file that lists no todos: nothing can be known, so the prerequisite counts open
	assert.deepEqual(tickV("green").notices, []);
});

test("a prerequisite the todo lost after its launch was queued holds nothing any more, and one it gained does (2026-12-27: 9 hours in the queue for a dependency that was gone)", () => {
	const { w, tick } = world(), U = ["t_aaaaaaaaaa", "t_bbbbbbbbbb"] as const;
	w.queue.add({ session: "s-api", name: "api-endpoint", tier: "normal", points: 1, todo: 2, uid: U[1], needs: [1] });
	const facts = (blockedBy: number[]) => {
		const tasks = [{ id: 1, uid: U[0], subject: "schema", status: "pending" as const }, { id: 2, uid: U[1], subject: "endpoint", status: "pending" as const, blockedBy }];
		w.caps = [{ session: "s-api", open: 2, updated: w.clock.now(), todos: tasks.map(({ id, subject }) => ({ id, subject })), ...launchFacts({ schema: "pi-todo-snapshot", v: 1, sessionId: "s-api", nextId: 3, tasks }, tasks, "s-api") }] as never;
	};
	facts([1]);
	assert.ok((w.caps[0] as { launchTiers?: unknown }).launchTiers, "a whole ledger is read");
	assert.deepEqual(tick("green").notices, []);
	facts([]);
	assert.deepEqual(tick("green").notices.map((n) => [n.kind, n.text.match(/«(.+)»/)![1]]), [["grant", "api-endpoint"]]);
	w.queue.add({ session: "s-api", name: "api-late", tier: "normal", points: 1, todo: 1, uid: U[0] });
	const tasks = [{ id: 1, uid: U[0], subject: "schema", status: "pending" as const, blockedBy: [2] }, { id: 2, uid: U[1], subject: "endpoint", status: "pending" as const }];
	assert.deepEqual(launchFacts({ schema: "pi-todo-snapshot", v: 1, sessionId: "s-api", nextId: 3, tasks }, tasks, "s-api").launchTiers?.[0]?.needs, [2]);
});

test("an unused grant returns to the queue with its queue time kept, and two unused grants drop the ticket", () => {
	const { w, add, tick } = world();
	const t = add("s-web", "web-test", "normal");
	tick("green");
	w.clock.advance(QUEUE.grantMs - 1);
	tick("red");
	assert.ok(w.queue.all()[0]!.granted, "a grant holds 10 minutes, at any level");
	w.clock.advance(1);
	assert.deepEqual(tick("red").notices, [], "returned at red: no new grant");
	const back = w.queue.all()[0]!;
	assert.deepEqual([back.granted, back.queuedAt, back.unused], [undefined, t.queuedAt, 1]);
	assert.equal(placeOf(w.queue.all(), back.id, w.clock.now()).place, 1);

	tick("green");
	w.clock.advance(QUEUE.grantMs);
	const dropped = tick("green");
	assert.deepEqual(w.queue.all(), [], "two unused grants drop it");
	assert.deepEqual(dropped.notices.map((n) => [n.session, n.kind, n.text]), [["s-web", "drop", "sb: the queued launch of «web-test» was dropped: its grant went unused 2 times; call subagent again with that name to queue it anew."]]);
	assert.match(w.logs.at(-1)!, /^admit-dropped id=q_[0-9a-f]{10} why=unused session=s-web$/);
});

test("a ticket goes when its main is no longer live, and when its todo completes or is deleted", () => {
	const { w, add, tick } = world();
	add("s-web", "web-test", "normal");
	add("s-api", "api-fix", "normal", { todo: 4 });
	w.caps = [{ session: "s-api", open: 2, todos: [{ id: 4, subject: "fix" }, { id: 5, subject: "next" }] }];
	w.live.delete("s-web");
	tick("red");
	w.clock.advance(QUEUE.goneMs - 1);
	tick("red");
	assert.equal(w.queue.all().length, 2, "a main missing from one reading keeps its ticket a while (a /reload, a slow broker)");
	w.clock.advance(1);
	assert.deepEqual(tick("red").notices, [], "nobody to tell");
	assert.deepEqual(w.queue.all().map((t) => t.name), ["api-fix"]);
	assert.match(w.logs.at(-1)!, /^admit-dropped id=\S+ why=main session=s-web$/);

	w.caps = [{ session: "s-api", open: 2, todos: [{ id: 5, subject: "next" }, { id: 6, subject: "more" }] }];
	const gone = tick("red");
	assert.deepEqual(w.queue.all(), []);
	assert.deepEqual(gone.notices.map((n) => n.text), ["sb: the queued launch of «api-fix» was dropped: its todo is done or was deleted."]);
	assert.match(w.logs.at(-1)!, /why=todo session=s-api$/);

	const { w: v, add: addV, tick: tickV } = world();
	addV("s-api", "api-big", "normal", { todo: 9000 });
	v.caps = [{ session: "s-api", open: 6000, todos: [{ id: 1, subject: "a" }] }]; // the file lists 1 of its 6000 open todos: todo 9000 may be open
	tickV("red");
	assert.equal(v.queue.all().length, 1, "a todo the file may not list is not taken for done");
});

// Boss 2026-12-05, Q1: 「也不能讓低優先度的工作完全沒進展」, so at a red that does not clear a ticket that waited 60 minutes starts, one every 15 minutes for the whole device.
test("the maximum wait: at red, one ticket that waited 60 minutes is granted every 15 minutes, first in order, across a server restart", () => {
	const { w, add, tick } = world();
	add("s-web", "web-a", "low");
	w.clock.advance(5 * MIN);
	add("s-api", "api-b", "normal");
	w.clock.advance(30 * MIN);
	add("s-web", "web-c", "high");
	w.clock.advance(25 * MIN - 1); // web-a 60 min less 1 ms, api-b 55, web-c 25
	assert.deepEqual(tick("red").notices, []);
	w.clock.advance(1);
	const first = tick("red");
	assert.deepEqual(first.notices.map((n) => n.text), ["sb: «web-a» may start now (it waited over 60 min at full load); call subagent with that name within 10 min."]);
	assert.match(w.logs.at(-1)!, /^admit-granted id=\S+ tier=low waitedMs=3600000 awakeMs=3600000 level=red why=maxwait session=s-web$/);
	w.queue.remove(w.queue.find("s-web", "web-a")!.id); // its launch started
	w.clock.advance(5 * MIN);
	assert.deepEqual(tick("red").notices, [], "api-b waited 60 minutes now, but the last went 5 minutes ago");

	const restarted = createQueueWatch(w.dir), look = () => restarted.tick({ now: w.clock.now(), level: "red", live: w.live, caps: [], log: () => {} }).notices.map((n) => n.text.match(/«(.+)»/)![1]); // a new server reads when the last went
	w.clock.advance(9 * MIN);
	assert.deepEqual(look(), [], "14 minutes since the last");
	w.clock.advance(MIN);
	assert.deepEqual(look(), ["api-b"], "15 minutes later the next that waited 60 minutes, though web-c ranks ahead of it");
	w.queue.remove(w.queue.find("s-api", "api-b")!.id);
	w.clock.advance(15 * MIN);
	assert.deepEqual(look(), [], "web-c has waited 55 minutes");
	w.clock.advance(5 * MIN);
	assert.deepEqual(look(), ["web-c"]);
});

test("a ticket names its place: one per main and name, its queue time kept on a second call and its tier raised, never lowered", () => {
	const { w, add } = world();
	const a = add("s-web", "web-a", "normal");
	w.clock.advance(MIN);
	add("s-api", "api-b", "normal");
	assert.deepEqual(placeOf(w.queue.all(), a.id, w.clock.now()), { place: 1, size: 2 });
	w.clock.advance(MIN);
	const again = w.queue.add({ session: "s-api", name: " API-B ", tier: "high", points: 2 });
	assert.equal(again.created, false);
	assert.equal(again.ticket.queuedAt, w.clock.now() - MIN, "the queue time stays");
	assert.deepEqual(placeOf(w.queue.all(), again.ticket.id, w.clock.now()), { place: 1, size: 2 }, "high now: first");
	assert.equal(w.queue.add({ session: "s-api", name: "api-b", tier: "low", points: 1 }).ticket.tier, "high", "never lowered");
	assert.equal(readdirSync(w.dir).filter((n) => !n.startsWith("_")).length, 2);
	assert.equal(w.queue.find("s-api", "Api-B")?.id, again.ticket.id);
	w.queue.remove(again.ticket.id);
	assert.equal(existsSync(join(w.dir, `${again.ticket.id}.json`)), false);
	assert.deepEqual(w.queue.all().map((t: Ticket) => t.name), ["web-a"]);
});

// §2.1: at red the server offers a Mac main no pool item except an urgent one.
test("no pool offer to an attended main at red but a verified urgent item", () => {
	const NOW = Date.parse("2026-12-05T08:00:00Z");
	const item = (id: string, o: Partial<Item> = {}): Item => ({ v: 1, id, project: "/r/web", kind: "once", task: { subject: id, points: 1 }, posted: { by: "s0", at: NOW - 20 * MIN }, state: "open", runs: 0, history: [], ...o });
	const main = (session: string): PoolMain => ({ session, name: session, kind: "coordinator", tabMain: true, paneStatus: "idle", brokerIdle: true, doing: 0, ready: 0, runs: 0, covers: () => true, fits: () => true, offers: () => true, idleSince: NOW - 30 * MIN });
	const plain = item("p_aaaaaaaaaa"), claimedUrgent = item("p_bbbbbbbbbb", { task: { subject: "hotfix", metadata: { priority: "urgent" } }, priorityProof: "ticket" }), unproven = item("p_cccccccccc", { task: { subject: "says urgent", metadata: { priority: "urgent" } } });
	const offered = (red: boolean) => pickOffer([plain, claimedUrgent, unproven], [main("m1"), main("m2"), main("m3")], NOW, {}, none, undefined, red).map((o) => o.item.id).sort();
	assert.deepEqual(offered(false), ["p_aaaaaaaaaa", "p_bbbbbbbbbb", "p_cccccccccc"]);
	assert.deepEqual(offered(true), ["p_bbbbbbbbbb"], "at red only the item whose urgent tier the pool verified at post");
});

// §2.3, §2.5: the capacity watch makes the grants each look and sends them as `capacity_grant`, and the device line and each main's row show the queue.
test("the capacity watch grants each look, tells the main, and puts the queue on the device line and the main's row", async () => {
	const root = mkdtempSync(join(tmpdir(), "psb-capq-w-")), dir = capDir(join(root, "board"));
	dirs.push(root);
	const clock = fakeClock(Date.parse("2026-12-05T08:00:00Z")), told: [string, string, string][] = [];
	let pressure: Pressure = "red";
	const mains: MainFacts[] = [{ session: "s-web", name: "web", workspace: "w1", role: "main", state: "idle", workers: [] }, { session: "s-api", name: "api", workspace: "w1", role: "main", state: "idle", workers: [] }];
	const watch = createCapWatch({ dir, now: clock.now, log: () => {}, budget: () => undefined, load: () => ({ load1: 31, cores: 14, pressure, memPct: 9, swapGrowPct: 6.5 }), unattended: () => false, mains: async () => mains, allies: () => [], tell: async () => true, grant: async (session, text, kind) => (told.push([session, kind, text]), true) });
	for (const s of ["s-web", "s-api"]) writeCap(dir, { v: 1, session: s, updated: clock.now(), doing: [], ready: [], open: 0 });
	const queue = createQueue(queueDir(dir), clock.now);
	queue.add({ session: "s-web", name: "web-test", tier: "normal", points: 1 });
	clock.advance(1000);
	queue.add({ session: "s-web", name: "web-lint", tier: "normal", points: 1 });
	queue.add({ session: "s-api", name: "api-fix", tier: "high", points: 1 });
	await watch.tick();
	clock.advance(12 * MIN);
	await watch.tick();
	assert.deepEqual(told, [], "red: no grant");
	const dev = readDevice(dir, clock.now())!;
	assert.equal(capLine(dev, clock.now()), "capacity 0 pts · load 31 / 14 cores · red 12 min (swap +6.5 % RAM/10 min, memory 9 % available, load 2.21/core) · 3 queued (1 high, 2 normal) · ready 0");
	assert.deepEqual([dev.memPct, dev.swapGrowPct], [9, 6.5], "the readings a refusal names");
	assert.deepEqual(rowCap(dev, "s-web", clock.now()).queued, ["web-test", "web-lint"]);
	pressure = "amber";
	clock.advance(MIN);
	await watch.tick();
	assert.deepEqual(told, [["s-api", "grant", "sb: «api-fix» may start now; call subagent with that name within 10 min."]]);
	assert.match(capLine(readDevice(dir, clock.now())!, clock.now()), / · amber · 3 queued \(1 high, 2 normal\) · /, "a granted ticket stays queued until its launch; amber entered this look");
});

test("a queued launch of a main the broker lists but this Herdr slot does not sample keeps its ticket; one the broker no longer lists goes after 5 minutes", async () => {
	const root = mkdtempSync(join(tmpdir(), "psb-capq-a-")), dir = capDir(join(root, "board"));
	dirs.push(root);
	const clock = fakeClock(Date.parse("2026-12-05T08:00:00Z")), alive = new Set(["s-web", "s-other"]);
	const watch = createCapWatch({ dir, now: clock.now, log: () => {}, budget: () => undefined, load: () => ({ load1: 31, cores: 14, pressure: "red" }), unattended: () => false, mains: async () => [{ session: "s-web", name: "web", workspace: "w1", role: "main", state: "idle", workers: [] }], allies: () => [], tell: async () => true, grant: async () => true, alive: () => alive });
	const queue = createQueue(queueDir(dir), clock.now);
	queue.add({ session: "s-other", name: "other-test", tier: "normal", points: 1 });
	for (let i = 0; i < 7; i++) (await watch.tick(), clock.advance(MIN));
	assert.deepEqual(queue.all().map((t) => t.name), ["other-test"], "its main is on the broker: kept");
	alive.delete("s-other");
	for (let i = 0; i < 6; i++) (await watch.tick(), clock.advance(MIN));
	assert.deepEqual(queue.all(), []);
});

// Review of 69399faf, RV-F003: a grant nobody was told of is no unused grant; it is sent again while it lives.
test("a grant whose notice nobody took is sent again while it lives, and is not counted unused", async () => {
	const root = mkdtempSync(join(tmpdir(), "psb-capq-u-")), dir = capDir(join(root, "board"));
	dirs.push(root);
	const clock = fakeClock(Date.parse("2026-12-05T08:00:00Z")), sends: boolean[] = [];
	let reach = false;
	const watch = createCapWatch({ dir, now: clock.now, log: () => {}, budget: () => undefined, load: () => ({ load1: 1, cores: 14, pressure: "green" }), unattended: () => false, mains: async () => [{ session: "s-web", name: "web", workspace: "w1", role: "main", state: "idle", workers: [] }], allies: () => [], tell: async () => true, grant: async (_s, _t, kind) => (kind === "grant" && sends.push(reach), reach) });
	const queue = createQueue(queueDir(dir), clock.now);
	queue.add({ session: "s-web", name: "web-test", tier: "normal", points: 1 });
	await watch.tick();
	clock.advance(MIN);
	await watch.tick();
	assert.deepEqual(sends, [false, false], "sent again the next look");
	clock.advance(QUEUE.grantMs - MIN);
	await watch.tick();
	assert.equal(queue.all()[0]!.unused, undefined, "an untold grant that lapses counts no unused");
	reach = true;
	clock.advance(MIN);
	await watch.tick();
	clock.advance(MIN);
	await watch.tick();
	assert.deepEqual(sends, [false, false, false, true], "granted again at green, told once it reached the main, then not again");
	clock.advance(QUEUE.grantMs);
	await watch.tick();
	assert.equal(queue.all()[0]!.unused, 1, "a told grant left unused counts");
});

test("a withdrawal while the first grant is being delivered suppresses the later notice", async () => {
	const { w, add } = world(), a = add("s-api", "A", "high"), b = add("s-web", "B", "low"), sent: string[] = [];
	const watch = createCapWatch({ dir: join(w.dir, ".."), now: w.clock.now, log() {}, budget: () => undefined, load: () => ({ load1: 1, cores: 8, pressure: "green" }), unattended: () => false, mains: async () => [], allies: () => [], tell: async () => true,
		grant: async (session) => { sent.push(session); if (session === a.session) assert.ok(w.queue.withdraw(b.session, b.name)); return true; } });
	await watch.tick();
	assert.deepEqual(sent, [a.session]);
});

test("the pace is written before the grant: a server that dies right after a maximum-wait grant does not grant again early", () => {
	const { w, add } = world();
	add("s-web", "web-a", "normal");
	add("s-api", "api-b", "normal");
	w.clock.advance(70 * MIN);
	const dying = createQueueWatch(w.dir);
	assert.throws(() => dying.tick({ now: w.clock.now(), level: "red", live: w.live, caps: [], log: (event) => { if (event === "admit-granted") throw new Error("killed"); } }));
	assert.equal(w.queue.all().filter((t) => t.granted).length, 1);
	w.clock.advance(MIN);
	assert.deepEqual(createQueueWatch(w.dir).tick({ now: w.clock.now(), level: "red", live: w.live, caps: [], log: () => {} }).notices, [], "the next server keeps the 15 minutes");
});
