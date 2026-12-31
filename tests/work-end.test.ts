import assert from "node:assert/strict";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { type RunRecord as JobRecord, writeRun as writeJob } from "../src/jobs/ledger.ts";
import { receivedItem } from "../src/link/pool.ts";
import { claimItem, finishItem, poolKey, postItem, putItem } from "../src/pool/store.ts";
import { markHandedOver } from "../src/roles.ts";
import { addRoute } from "../src/server/allyroute.ts";
import { jobOwner } from "../src/server/jobrun.ts";
import { type Outcome, writeRun } from "../src/server/towerrunstore.ts";
import { runOwner } from "../src/work/piece.ts";
import { adoptWork, changePiece, endPiece, endWorkOf, KEEP_MS, lastPiece, leaveWork, passWork, senderOf, takeWork } from "../src/work/store.ts";
import { waitsHere } from "../src/work/ways.ts";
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

test("closed on purpose, or left by /quit, /new, /resume or /fork: it ends as done", async () => {
	const left = ["quit", "new", "resume", "fork"] as const, ids = left.map((_, i) => sid(10 + i));
	for (const id of [A, ...ids]) { w.main(id); w.take(id); }
	await w.look();
	w.closed(A);
	for (const [i, id] of ids.entries()) { w.gone(id); w.record(id, { ended: { reason: left[i]!, at: w.now() } }); }
	w.pass(2 * MIN);
	await w.look();
	assert.deepEqual([A, ...ids].map(end), ["done", "done", "done", "done", "done"]);
});

test("a session that is gone while its helper runs: the piece stands with the helper alone, and ends as done with it, a session without a role record too", async () => {
	w.main(A);
	w.take(A);
	w.main(B, { role: "member" });
	takeWork(w.stateDir, { owner: { kind: "session", id: B }, part: { origin: { kind: "hand" } }, now: w.now() });
	const stop = [w.kid(A, "kid-1", "handoff-tests"), w.kid(B, "kid-2", "docs-check")];
	await w.look();
	w.closed(A);
	leaveWork(w.stateDir, B); // what its own sb writes as it ends (workgate.ts)
	w.gone(B);
	await w.minutes(15);
	assert.deepEqual([A, B].map((id) => [end(id), w.seen(w.piece(id)!.id)?.state, w.seen(w.piece(id)!.id)?.helpers]), [[undefined, "working", [{ name: "handoff-tests", state: "working" }]], [undefined, "working", [{ name: "docs-check", state: "working" }]]]);
	w.back(A);
	w.take(A, { kind: "self" }, "something new");
	assert.equal(w.open().length, 3, "a session that comes back has left that piece");
	for (const kid of stop) kid();
	await w.minutes(1);
	assert.deepEqual(w.open().map((p) => p.parts[0]!.title), ["something new"]);
	assert.equal(end(B), "done");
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

test("a successor whose first tool call came before the hand-over was written has one piece: what it held goes into the one it was handed", async () => {
	const [C, D] = [sid(3), sid(4)], item = { kind: "item", device: DESK, team: TEAM, ref: "p_1" } as const, other = { kind: "message", device: DESK, team: TEAM, ref: "m9" } as const;
	for (const id of [A, B, C, D]) w.main(id, { status: "working" });
	const pieces = [w.take(A, item, "Port the parser").id, w.take(C, item, "Port the lexer").id];
	w.take(B); // the turn that read the hand-over
	w.take(D, other, "Something else");
	w.pass(1000);
	markHandedOver(w.stateDir, w.fileOf(A), { at: w.now(), to: B });
	markHandedOver(w.stateDir, w.fileOf(C), { at: w.now(), to: D });
	assert.deepEqual(w.open().map((p) => p.id).sort(), [...pieces].sort());
	assert.deepEqual([B, D].map((id) => [w.piece(id)!.id, w.piece(id)!.parts.map((p) => p.origin)]), [[pieces[0], [item]], [pieces[1], [item, other]]]);
	await w.minutes(12);
	assert.deepEqual([end(B), end(D), w.open().length], [undefined, undefined, 2]);
	const [E, F] = [sid(5), sid(6)], several = { kind: "unknown", teams: [TEAM, "e".repeat(32)], sent: [{ device: DESK, ref: "m1" }, { device: DEVICES.bob.id, ref: "m2" }], parent: "w_aaaaaaaaaa" } as const;
	for (const id of [E, F]) w.main(id, { status: "working" });
	const its = w.take(E, item).id;
	w.take(F, { ...several, teams: [...several.teams], sent: [...several.sent] }); // a turn that a main with several senders began
	markHandedOver(w.stateDir, w.fileOf(E), { at: w.now(), to: F });
	assert.deepEqual([w.piece(F)!.id, w.piece(F)!.parts.map((p) => p.origin)], [its, [item, several]], "nobody's by its sender, and still those things' work");
});

test("an item of its predecessor that a successor claims before the hand-over is written stays in the piece, and says when that is finished", async () => {
	for (const id of [A, B]) w.main(id);
	const piece = w.take(A, { kind: "message", device: DESK, team: TEAM, ref: "m1" }, "Port the parser").id, key = poolKey(w.checkout).key;
	const it = postItem(w.stateDir, { project: w.checkout, task: { subject: "The other half" }, by: `session:${A}`, now: w.now() }), got = claimItem(w.stateDir, key, it.id, { by: B, now: w.now() });
	assert.ok("item" in got);
	assert.equal(w.piece(B)!.parts[0]!.origin.parent, piece);
	markHandedOver(w.stateDir, w.fileOf(A), { at: w.now(), to: B });
	assert.deepEqual(w.open().map((p) => [p.id, p.parts.map((x) => x.item)]), [[piece, [undefined, it.id]]]);
	await w.minutes(12);
	assert.equal(end(B), undefined, "the open item keeps it");
	finishItem(w.stateDir, key, it.id, { n: got.n, now: w.now(), report: { result: "ok" } } as never);
	await w.minutes(1);
	assert.equal(end(B), "done");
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

test("an ally run and a job end with their own records, as the look reads them", async () => {
	const job = (n: string): JobRecord => ({ v: 1, id: n.repeat(32), kind: "job", team: TEAM, from: DESK, fromLabel: "desk", request: { kind: "job", name: "unit", ref: "main", why: "gate", tier: "normal", by: "docs-main" }, sentAt: w.now(), at: w.now(), state: "running", startedAt: w.now() });
	const run = (id: string, outcome?: Outcome) => writeRun(w.slot, { id, workspace: "w1", kind: "ally", device: DESK, team: TEAM, pane: "w1:p9", agent: `run-${id}`, startedAt: new Date(w.now()).toISOString(), events: [], ...(outcome ? { endedAt: new Date(w.now()).toISOString(), outcome } : {}) });
	const runs = { "0000000000000001": "done", "0000000000000002": "timeout", "0000000000000003": undefined } as const, jobs = [job("1"), job("2")], owner = (j: JobRecord) => `script:${jobOwner(j)}`;
	const from = (kind: "message" | "job", ref: string) => ({ origin: { kind, device: DESK, team: TEAM, ref } });
	for (const id of Object.keys(runs)) { run(id); takeWork(w.stateDir, { owner: { kind: "run", id: runOwner("w1", id) }, part: from("message", id), now: w.now() }); }
	for (const j of jobs) { writeJob(w.stateDir, j); takeWork(w.stateDir, { owner: { kind: "job", id: owner(j) }, part: from("job", j.id), now: w.now() }); }
	takeWork(w.stateDir, { owner: { kind: "job", id: "script:job-99999999" }, part: from("job", "9".repeat(32)), now: w.now() });
	const ends = () => [...Object.keys(runs).map((id) => runOwner("w1", id)), ...jobs.map(owner), "script:job-99999999"].map(end);
	await w.minutes(15);
	assert.deepEqual(ends(), [undefined, undefined, undefined, undefined, undefined, "lost"], "they run; of the last job no record is there");
	assert.deepEqual(w.seen(w.piece(owner(jobs[0]!))!.id)?.commands.map((c) => c.name), ["job unit"]);
	for (const [id, outcome] of Object.entries(runs)) if (outcome) run(id, outcome);
	writeJob(w.stateDir, { ...jobs[0]!, state: "done", endedAt: w.now() });
	await w.minutes(1);
	assert.deepEqual(ends(), ["done", "lost", undefined, "done", undefined, "lost"]);
});

test("the part of a wait ends with the wait and leaves its main's piece as it is: answered is done, declined or gone is not, and a ledger that cannot be read says nothing", async () => {
	const dir = join(w.stateDir, "tower", "wA"), file = join(dir, "linkwaits.json"), own = "c".repeat(32), closed = w.now() - 5000;
	mkdirSync(dir, { recursive: true });
	const ledger = (states: Record<number, string>) => writeFileSync(file, JSON.stringify({ v: 1, next: 9, entries: Object.entries(states).map(([n, state]) => ({ n: Number(n), dir: "in", kind: "wait", device: DESK, team: TEAM, since: w.now() - MIN, at: closed, state, ...(n === "4" ? { wait: own } : {}) })) }));
	const id = w.main(A), part = (ref: string, wait?: string) => takeWork(w.stateDir, { owner: { kind: "session", id }, part: { origin: { kind: "message", device: DESK, team: TEAM, ref }, ...(wait ? { wait } : {}) }, now: w.now() });
	for (const n of [1, 2, 3]) part(`m${n}`, `tower/wA#${n}`);
	part(own); // a teammate's own wait, taken up from its words
	part("m5");
	w.todos(id, 1);
	const parts = () => w.piece(id)!.parts.map((p) => [p.done, p.lost]), none = [undefined, undefined];
	writeFileSync(file, "{");
	await w.minutes(1);
	assert.deepEqual(parts(), [none, none, none, none, none]);
	ledger({ 1: "told", 2: "taken", 3: "open", 4: "told" });
	await w.minutes(1);
	assert.deepEqual(parts(), [none, none, none, none, none]);
	ledger({ 1: "done", 2: "declined", 4: "done" });
	await w.minutes(1);
	assert.deepEqual(parts(), [[closed, undefined], [closed, true], [w.now(), true], [closed, undefined], none]);
	await w.minutes(15);
	assert.equal(end(id), undefined, "its todo is open");
	w.todos(id, 0);
	await w.minutes(11);
	assert.equal(end(id), "done");
});

test("a wait that a main handed on is settled where the main has it; the helper main's part ends with its own work", async () => {
	const dir = join(w.stateDir, "tower", "wA"), [id, helper] = [w.main(A), w.main(B)];
	mkdirSync(dir, { recursive: true });
	const ledger = (state: string) => writeFileSync(join(dir, "linkwaits.json"), JSON.stringify({ v: 1, next: 2, entries: [{ n: 1, dir: "in", kind: "wait", device: DESK, team: TEAM, wait: "m1", since: w.now(), at: w.now(), state }] }));
	ledger("taken");
	w.take(id, { kind: "message", device: DESK, team: TEAM, ref: "m1" });
	passWork(w.stateDir, { from: id, to: helper, now: w.now(), title: "a part of it" });
	for (const x of [id, helper]) w.todos(x, 1);
	ledger("declined");
	await w.minutes(1);
	assert.deepEqual([id, helper].map((x) => w.piece(x)!.parts[0]!.lost), [true, undefined]);
	assert.equal(w.piece(helper)!.parts[0]!.done, undefined);
});

test("a wait that the one who has it answers is settled there, whoever it had it from: handed on after the wait closed, taken up again after its own piece ended, or from a main that had ended", async () => {
	const dir = join(w.stateDir, "tower", "wA"), [id, helper, heir] = [w.main(A), w.main(B), w.main("33333333-3333-4333-8333-333333333333")];
	mkdirSync(dir, { recursive: true });
	const ledger = (state: string) => writeFileSync(join(dir, "linkwaits.json"), JSON.stringify({ v: 1, next: 2, entries: [{ n: 1, dir: "in", kind: "wait", device: DESK, team: TEAM, wait: "m1", since: w.now(), at: w.now(), state }] }));
	ledger("taken");
	w.take(id, { kind: "message", device: DESK, team: TEAM, ref: "m1" });
	const first = w.piece(id)!.id;
	endWorkOf(w.stateDir, id, "done", w.now()); // quiet while it waited for an answer of its own
	w.pass(1000);
	w.take(id, senderOf(w.stateDir, id)!);
	assert.notEqual(w.piece(id)!.id, first);
	assert.equal(w.piece(id)!.parts[0]!.origin.parent, first);
	passWork(w.stateDir, { from: id, to: heir, now: w.now() });
	for (const x of [id, helper, heir]) w.todos(x, 1);
	w.pass(1000);
	ledger("done");
	w.pass(1000);
	passWork(w.stateDir, { from: id, to: helper, now: w.now() }); // before any look
	await w.minutes(1);
	const done = (x: string) => w.piece(x)!.parts[0]!.done !== undefined;
	assert.deepEqual([id, helper, heir].map(done), [true, true, false], "the one it was handed to while its giver still had it goes on");
});

test("an answered wait is settled in what a main took up again though it had other work too: its own ended piece, an adopted one, and one a helper still holds up; several waits end one by one", async () => {
	const dir = join(w.stateDir, "tower", "wA"), [again, closed, heir, helped, next] = [A, B, ...["3", "4", "5"].map((n) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`)].map((id) => w.main(id)) as [string, string, string, string, string];
	mkdirSync(dir, { recursive: true });
	const at = w.now(), ledger = (...states: string[]) => writeFileSync(join(dir, "linkwaits.json"), JSON.stringify({ v: 1, next: 9, entries: states.map((state, i) => ({ n: i + 1, dir: "in", kind: "wait", device: DESK, team: TEAM, wait: `m${i + 1}`, since: at, at: w.now(), state })) }));
	ledger("taken", "taken");
	const wait = (id: string, n: number) => takeWork(w.stateDir, { owner: { kind: "session", id }, part: { origin: { kind: "message", device: DESK, team: TEAM, ref: `m${n}` }, wait: `tower/wA#${n}` }, now: w.now() });
	for (const id of [again, closed, helped]) (w.take(id, { kind: "ticket", ref: "HBR-1" }, "what it was opened for"), wait(id, 1), wait(id, 2));
	w.pass(1000);
	for (const id of [again, closed]) endWorkOf(w.stateDir, id, "done", w.now());
	changePiece(w.stateDir, w.piece(helped)!.id, (p) => ({ ...p, left: "done" }));
	w.pass(1000);
	adoptWork(w.stateDir, again, again, w.now());
	adoptWork(w.stateDir, closed, heir, w.now());
	adoptWork(w.stateDir, helped, next, w.now());
	const open = (id: string) => lastPiece(w.stateDir, id)!.parts.filter((x) => x.done === undefined).flatMap((x) => [x.origin.kind, ...(x.origin.sent ?? []).map((s) => s.ref)]);
	for (const id of [again, heir, next]) (w.todos(id, 1), assert.deepEqual(open(id), ["unknown", "m1", "m2"]));
	w.pass(1000);
	ledger("done", "taken");
	await w.minutes(1);
	for (const id of [again, heir, next]) assert.deepEqual(open(id), ["unknown", "m2"], "the other wait and the ticket go on");
	ledger("done", "declined");
	await w.minutes(1);
	for (const id of [again, heir, next]) {
		assert.deepEqual(open(id), ["unknown"], "the ticket goes on");
		assert.deepEqual(lastPiece(w.stateDir, id)!.parts.filter((x) => x.done !== undefined).map((x) => [x.origin.ref, x.origin.team, x.lost]).sort(), [["m1", TEAM, undefined], ["m2", TEAM, true]]);
	}
});

test("what a helper main was handed goes on when its giver's record is gone", async () => {
	const dir = join(w.stateDir, "tower", "wA"), [id, helper] = [w.main(A), w.main(B)];
	mkdirSync(dir, { recursive: true });
	const ledger = (state: string) => writeFileSync(join(dir, "linkwaits.json"), JSON.stringify({ v: 1, next: 2, entries: [{ n: 1, dir: "in", kind: "wait", device: DESK, team: TEAM, wait: "m1", since: w.now(), at: w.now(), state }] }));
	ledger("taken");
	w.take(id, { kind: "message", device: DESK, team: TEAM, ref: "m1" });
	passWork(w.stateDir, { from: id, to: helper, now: w.now() });
	w.todos(helper, 1);
	w.pass(1000);
	ledger("done");
	rmSync(join(w.stateDir, "work", `${w.piece(id)!.id}.json`));
	await w.minutes(1);
	assert.equal(w.piece(helper)!.parts[0]!.done, undefined);
});

test("what a helper main was handed of a given item goes on when the sender accepts the report of its giver, which had ended with it", async () => {
	const [id, helper] = [w.main(A), w.main(B)], item = "p_kkkkkkkkkk", file = (over: object, from: object = {}) => putItem(w.stateDir, w.checkout, item, (was) => ({ ...(was ?? it), ...over, from: { ...(was ?? it).from!, confirmed: w.now(), ...from } }));
	const it = receivedItem({ repo: "harbor-api", task: { subject: "checks" }, posted: { at: 1 } } as never, { item, pushId: "6".repeat(32), team: TEAM, device: DESK, project: w.checkout, label: "x", now: w.now() });
	file({});
	assert.ok("item" in claimItem(w.stateDir, poolKey(w.checkout).key, item, { by: id, now: w.now(), checkReceived: () => undefined }));
	passWork(w.stateDir, { from: id, to: helper, now: w.now() });
	w.todos(helper, 1);
	w.pass(1000);
	const claim = { by: id, at: w.now() };
	file({ state: "claimed", claim }, { finished: { at: w.now() } });
	await w.look();
	endWorkOf(w.stateDir, id, "done", w.now());
	w.pass(1000);
	file({ state: "done", claim: undefined, last: { at: w.now(), outcome: "done" } });
	await w.minutes(1);
	assert.equal(lastPiece(w.stateDir, id)!.parts[0]!.done !== undefined, true, "the giver's own part ended with its report");
	assert.equal(w.piece(helper)!.parts[0]!.done, undefined);
});

test("no ledger folder that can be read: nothing of a wait is settled by that", async () => {
	const tower = join(w.stateDir, "tower"), dir = join(tower, "wA"), id = w.main(A);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "linkwaits.json"), JSON.stringify({ v: 1, next: 2, entries: [{ n: 1, dir: "in", kind: "wait", device: DESK, team: TEAM, since: w.now(), at: w.now(), state: "taken" }] }));
	takeWork(w.stateDir, { owner: { kind: "session", id }, part: { origin: { kind: "message", device: DESK, team: TEAM, ref: "m1" }, wait: "tower/wA#1" }, now: w.now() });
	takeWork(w.stateDir, { owner: { kind: "session", id }, part: { origin: { kind: "message", device: DESK, team: TEAM, ref: "m2" }, wait: "tower/wB#1" }, now: w.now() });
	w.todos(id, 1);
	assert.equal(waitsHere(w.stateDir).waits.length, 1);
	for (const locked of [tower, dir]) {
		chmodSync(locked, 0);
		try { if (locked === tower) await w.minutes(2); else assert.equal(waitsHere(w.stateDir).waits.length, 1, "the last good reading"); } finally { chmodSync(locked, 0o700); }
	}
	assert.deepEqual(w.piece(id)!.parts.map((p) => p.done), [undefined, undefined]);
	await w.minutes(1);
	assert.deepEqual(w.piece(id)!.parts.map((p) => p.lost), [undefined, true], "wB is gone");
});

test("a run that ended while a call of it is under way keeps its piece until the call has answered", async () => {
	const id = "0000000000000001", owner = runOwner("w1", id), run = (over: object) => writeRun(w.slot, { id, workspace: "w1", kind: "ally", device: DESK, team: TEAM, pane: "w1:p9", agent: `run-${id}`, startedAt: new Date(w.now()).toISOString(), events: ["m1"], endedAt: new Date(w.now()).toISOString(), outcome: "quit", ...over });
	takeWork(w.stateDir, { owner: { kind: "run", id: owner }, part: { origin: { kind: "message", device: DESK, team: TEAM, ref: "m1" } }, now: w.now() });
	run({});
	w.s.calling.add(id);
	await w.minutes(3);
	assert.equal(end(owner), undefined);
	run({ acted: ["m1"] });
	w.s.calling.clear();
	await w.minutes(1);
	assert.equal(end(owner), "done");
});

test("a worker that went quiet without its final report has not done its work; one that sent it has", async () => {
	for (const [id, final] of [[A, undefined], [B, 1]] as const) {
		w.main(id);
		addRoute(w.slot, "w1", { kind: "opened", to: id, name: "", device: DESK, team: TEAM, label: "", short: DESK.slice(0, 6), at: w.now(), pane: `w1:p${id.slice(-3)}`, worker: { label: "MP-1", path: w.checkout, branch: "b", baseSha: "0" }, ...(final ? { final } : {}) } as never, w.now());
		w.take(id, { kind: "message", device: DESK, team: TEAM, ref: "m1" });
	}
	await w.minutes(12);
	assert.deepEqual([end(A), end(B)], ["lost", "done"]);
});

test("a session that sb revives after its piece has ended takes its own work up again; one whose piece is open goes on with it", () => {
	const first = w.take(w.main(A), { kind: "message", device: DESK, team: TEAM, ref: "m1" });
	adoptWork(w.stateDir, A, A, w.now());
	assert.deepEqual(w.open().map((p) => [p.id, p.parts.length]), [[first.id, 1]]);
	endPiece(w.stateDir, first.id, "lost", w.now());
	adoptWork(w.stateDir, A, A, w.now());
	assert.deepEqual(w.open().map((p) => p.parts.map((x) => x.origin)), [[{ kind: "message", device: DESK, team: TEAM, ref: "m1", parent: first.id }]]);
});

test("what a team's main hands on before any look saw its own piece is that team's; what the machine's own main hands on says nothing of who takes it", async () => {
	const opened = { tokens: { sb_opened_by: `link:${DESK}` } }, [team, own, x, y] = [w.main(A, opened), w.main(B), w.main(sid(3)), w.main(sid(4), opened)];
	w.openedFor(team, DESK, TEAM);
	w.openedFor(y, DESK, TEAM);
	w.take(team, { kind: "hand" });
	w.take(own, { kind: "hand" });
	passWork(w.stateDir, { from: team, to: x, now: w.now() });
	passWork(w.stateDir, { from: own, to: y, now: w.now() });
	await w.look();
	assert.deepEqual([x, y, own].map((id) => w.piece(id)!.team), [{ team: TEAM }, { team: TEAM }, { box: true }]);
});

test("a run did only the messages it settled: one that went quiet with one untouched is lost, and says which it did", async () => {
	const run = (id: string, over: object) => writeRun(w.slot, { id, workspace: "w1", kind: "ally", device: DESK, team: TEAM, pane: "w1:p9", agent: `run-${id}`, startedAt: new Date(w.now()).toISOString(), events: ["m1", "m2"], endedAt: new Date(w.now()).toISOString(), outcome: "quit", ...over });
	const ids = { "0000000000000001": {}, "0000000000000002": { acted: ["m1"] }, "0000000000000003": { acted: ["m1", "m2"] }, "0000000000000004": { outcome: "done", acted: ["m1"], covered: ["m2"] }, "0000000000000005": { outcome: "crashed", acted: ["m1"] }, "0000000000000006": { outcome: "timeout", acted: ["m1", "m2"] } } as Record<string, object>;
	for (const [id, over] of Object.entries(ids)) {
		for (const ref of ["m1", "m2"]) takeWork(w.stateDir, { owner: { kind: "run", id: runOwner("w1", id) }, part: { origin: { kind: "message", device: DESK, team: TEAM, ref } }, now: w.now() });
		run(id, over);
	}
	await w.minutes(1);
	assert.deepEqual(Object.keys(ids).map((id) => [end(runOwner("w1", id)), w.piece(runOwner("w1", id))!.parts.map((p) => p.done !== undefined)]), [["lost", [false, false]], ["lost", [true, false]], ["done", [true, true]], ["done", [true, true]], ["lost", [true, false]], ["done", [true, true]]]);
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
