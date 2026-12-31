import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { claimItem, finishItem, poolKey, postItem } from "../src/pool/store.ts";
import { markHandedOver } from "../src/roles.ts";
import { runOwner } from "../src/work/piece.ts";
import { endWorkOf, KEEP_MS, takeWork } from "../src/work/store.ts";
import { DEVICES } from "./link/scenario.ts";
import { HOUR, MIN, sid, workWorld, type WorkWorld } from "./work-world.ts";

// When a piece of work ends (docs/specs/2026-12-31-remote-machines.md, section 1, "When it ends"): one case for each row of its table, by the server's look a minute at a time.

let w: WorkWorld;
const A = sid(1), B = sid(2), DESK = DEVICES.alice.id, TEAM = "f".repeat(32);
beforeEach(() => void (w = workWorld()));
afterEach(() => w.done());
const end = (id: string) => w.piece(id)?.end?.how;

test("a session that is there: 10 quiet minutes end its piece; a turn of 12 minutes, an open todo, a question or a monitor keeps it", async () => {
	w.main(A, { status: "working" });
	w.take(A);
	await w.minutes(12);
	assert.equal(end(A), undefined, "a 12-minute turn without a todo stays open");
	assert.equal(w.seen(w.piece(A)!.id)?.state, "working");
	w.status(A, "idle");
	w.todos(A, 1);
	await w.minutes(11, () => w.todos(A, 1));
	assert.equal(end(A), undefined, "an open todo keeps it");
	w.todos(A, 0);
	w.s.monitors = [{ pane: "w1:p001", what: "npm run watch", at: w.now() }];
	await w.minutes(11);
	assert.equal(w.seen(w.piece(A)!.id)?.state, "monitoring");
	assert.deepEqual(w.seen(w.piece(A)!.id)?.commands.map((c) => c.name), ["npm run watch"]);
	w.s.monitors = [];
	w.status(A, "blocked");
	await w.minutes(11);
	assert.equal(w.seen(w.piece(A)!.id)?.state, "asking");
	w.status(A, "idle");
	await w.minutes(9);
	assert.equal(end(A), undefined);
	await w.minutes(2);
	assert.equal(end(A), "done");
	const first = w.piece(A)!.id;
	w.take(A);
	assert.notEqual(w.piece(A)!.id, first, "what it takes up later is a new piece");
});

test("the piece ends when its last item is finished, though its session stays", async () => {
	w.main(A);
	const it = postItem(w.stateDir, { project: w.checkout, task: { subject: "Port the parser" }, by: "session:poster", now: w.now() }), key = poolKey(w.checkout).key;
	const got = claimItem(w.stateDir, key, it.id, { by: A, now: w.now() });
	assert.ok("item" in got);
	await w.minutes(12);
	assert.equal(end(A), undefined, "an open item keeps a quiet session's piece");
	finishItem(w.stateDir, key, it.id, { n: got.n, now: w.now(), report: { result: "ok" } } as never);
	await w.minutes(1);
	assert.equal(end(A), "done");
});

test("closed on purpose, and left by /quit: it ends as done", async () => {
	for (const id of [A, B]) { w.main(id); w.take(id); }
	await w.look();
	w.closed(A);
	w.gone(B);
	w.record(B, { ended: { reason: "quit", at: w.now() } });
	w.pass(2 * MIN);
	await w.look();
	assert.deepEqual([end(A), end(B)], ["done", "done"]);
});

test("a /quit that left only waiting todos keeps its piece, and ends it when the mark is dropped", async () => {
	w.main(A);
	w.take(A);
	w.gone(A);
	w.record(A, { ended: { reason: "quit", at: w.now(), waits: true } });
	await w.minutes(15);
	assert.equal(end(A), undefined);
	assert.equal(w.seen(w.piece(A)!.id)?.state, "parked");
	w.record(A, { ended: { reason: "quit", at: w.now() } });
	await w.minutes(1);
	assert.equal(end(A), "done");
});

test("put away: open without the 10 minutes; handed over: the successor goes on with the same piece", async () => {
	w.main(A);
	const piece = w.take(A).id;
	w.gone(A);
	w.record(A, { ended: { reason: "parked", at: w.now() }, park: { session: A, name: "main 001", why: "a build", until: w.now() + 9 * HOUR, links: [], tickets: [] } as never });
	await w.minutes(15);
	assert.equal(end(A), undefined);
	assert.equal(w.seen(piece)?.state, "parked");
	w.record(A);
	w.main(B, { status: "working" });
	markHandedOver(w.stateDir, w.fileOf(A), { at: w.now(), to: B });
	await w.minutes(15);
	assert.equal(w.piece(B)!.id, piece);
	assert.deepEqual(w.piece(B)!.owners.map((o) => o.id), [A, B], "every session it ever had");
	assert.equal(end(B), undefined);
});

test("a crash or a kill: away, for as long as it can be revived, and the same piece when it comes back", async () => {
	w.main(A);
	const piece = w.take(A).id;
	await w.look();
	w.gone(A);
	await w.minutes(30);
	assert.equal(end(A), undefined);
	assert.equal(w.seen(piece)?.state, "away");
	assert.ok(w.piece(A)!.away);
	w.back(A, { status: "working" });
	w.moved(A);
	await w.minutes(1);
	assert.equal(w.piece(A)!.id, piece);
	assert.equal(w.piece(A)!.away, undefined);
	assert.equal(w.seen(piece)?.state, "working");
});

test("nothing for 24 hours, an unusable file, or a main sb would not revive: lost, after two looks a minute apart", async () => {
	const C = sid(3);
	for (const id of [A, B]) { w.main(id); w.take(id); }
	w.main(C, { record: { openedBy: `link:${DESK}` } });
	w.take(C, { kind: "message", device: DESK });
	for (const id of [A, B, C]) w.gone(id);
	w.pass(2 * MIN);
	w.moved(A, w.now() - 25 * HOUR);
	writeFileSync(w.fileOf(B), "not a session\n");
	await w.look();
	assert.deepEqual([end(A), end(B), end(C)], [undefined, undefined, undefined], "one look proves nothing");
	assert.equal(w.seen(w.piece(A)!.id)?.state, "away");
	await w.look(30_000);
	assert.deepEqual([end(A), end(B), end(C)], [undefined, undefined, undefined], "nor a second one half a minute later");
	await w.look(31_000);
	assert.deepEqual([end(A), end(B), end(C)], ["lost", "lost", "lost"]);
});

test("a reboot: a main idle for 24 hours and one opened for a device are away until Herdr's recovery is over, and keep their pieces when it brings them back", async () => {
	w.main(A);
	w.main(B, { record: { openedBy: `link:${DESK}` } });
	const pieces = [w.take(A).id, w.take(B, { kind: "message", device: DESK }).id];
	w.gone(A);
	w.gone(B);
	w.pass(25 * HOUR);
	w.restart();
	w.s.recovering = true;
	await w.minutes(5);
	assert.deepEqual(pieces.map((p) => w.seen(p)?.state), ["away", "away"]);
	w.back(A, { status: "working" });
	w.back(B, { status: "working" });
	await w.minutes(1);
	w.s.recovering = false;
	await w.minutes(3);
	assert.deepEqual([w.piece(A)!.id, w.piece(B)!.id], pieces);
	assert.deepEqual([end(A), end(B)], [undefined, undefined]);
});

test("a reboot that brings nothing back: both are lost once the recovery is over", async () => {
	w.main(A);
	w.take(A);
	w.gone(A);
	w.pass(25 * HOUR);
	w.restart();
	w.s.recovering = true;
	await w.minutes(10);
	assert.equal(end(A), undefined);
	w.s.recovering = false;
	await w.minutes(1);
	assert.equal(end(A), undefined, "the looks count from there");
	await w.minutes(1);
	assert.equal(end(A), "lost");
});

test("an ally run and a job end with their own records", async () => {
	const run = runOwner("w1", "0123456789abcdef"), pane = { pane: "w1:p9", device: DESK, team: TEAM };
	takeWork(w.stateDir, { owner: { kind: "run", id: run }, part: { origin: { kind: "message", device: DESK, team: TEAM, ref: "m1" } }, now: w.now() });
	takeWork(w.stateDir, { owner: { kind: "job", id: "script:job-01234567" }, part: { origin: { kind: "job", device: DESK, team: TEAM, ref: "j1" } }, now: w.now() });
	w.s.allies = [pane];
	await w.look();
	assert.equal(end(run), undefined);
	assert.equal(end("script:job-01234567"), "lost", "no record of the job is there");
	endWorkOf(w.stateDir, run, "lost", w.now(), "its run ended: timeout");
	assert.equal(end(run), "lost");
});

test("the server's restart does not end a quiet piece at once, and an ended one is kept 7 days", async () => {
	w.main(A);
	w.take(A);
	w.pass(20 * MIN);
	w.moved(A, w.now() - 20 * MIN);
	w.restart();
	await w.look();
	assert.equal(end(A), undefined, "nobody looked while the server was down");
	await w.minutes(11);
	assert.equal(end(A), "done");
	await w.look(KEEP_MS - MIN);
	assert.ok(w.piece(A));
	await w.look(2 * MIN);
	assert.equal(w.piece(A), undefined);
});

test("nothing is recorded or ended while the policy does not say unattended", async () => {
	w.main(A, { status: "working" });
	w.s.unattended = false;
	await w.look();
	assert.equal(w.take(A), undefined);
	assert.deepEqual(w.open(), []);
});
