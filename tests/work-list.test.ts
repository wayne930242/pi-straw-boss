import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { capDir, writeCap } from "../src/capacity.ts";
import type { MachinesView } from "../src/contracts/machines.ts";
import { startGui } from "../src/gui.ts";
import { dec } from "../src/link/canon.ts";
import type { Level, TeamPolicy } from "../src/link/config.ts";
import { LinkHolder } from "../src/link/holder.ts";
import type { RemoteSink } from "../src/link/holdertypes.ts";
import { decodePlaintext, encodePlaintext, WAIT_KEEP_MS } from "../src/link/kinds.ts";
import type { OperateGrant, Policy } from "../src/link/policy.ts";
import type { PoolWire } from "../src/link/pool.ts";
import { addEntry, createEntry, type RosterEntry } from "../src/link/roster.ts";
import { LinkStore } from "../src/link/store.ts";
import { UnitReporter } from "../src/link/unitstatus.ts";
import { fitThings, fitWork, readWork, THINGS_BYTES, type WireThing, WORK_BYTES, WORK_CAP, WORK_ROWS, WORK_THINGS, type WorkList, writeWork } from "../src/link/workwire.ts";
import { pushItem } from "../src/pool/away.ts";
import { claimItem, finishItem, poolDir, poolKey, postItem, readItem, readItems, returnItem, updateItem } from "../src/pool/store.ts";
import { sideFile } from "../src/pool/side.ts";
import { reserveTicket } from "../src/pool/tickets.ts";
import { createLinkWaits } from "../src/server/linkwaits.ts";
import { machinesOf } from "../src/server/machineswire.ts";
import { createRemote, type Machine, type RemoteDeps } from "../src/server/remote.ts";
import { readEvents } from "../src/server/remotefiles.ts";
import { createSentRecord } from "../src/server/sentrecord.ts";
import { callControl } from "../src/server/socket.ts";
import { readRun } from "../src/server/towerrunstore.ts";
import { createWorkList } from "../src/server/worklist.ts";
import { createWorkLook } from "../src/server/worklook.ts";
import { verdictOf } from "../src/operateroutes.ts";
import { markHandedOver } from "../src/roles.ts";
import { runOwner } from "../src/work/piece.ts";
import { adoptWork, changePiece, endWorkOf, openPieces, passWork, readPieces, recording, setRecording, takeWork } from "../src/work/store.ts";
import { takeForward, takeRun } from "../src/work/ways.ts";
import { bundle } from "./gui-fakes.ts";
import { FakeRelay } from "./link/fake-relay.ts";
import { until } from "./link/fakes.ts";
import { clientFor, netOf, TEAM_HEX, writeDevice, writeTeam } from "./link/holder-world.ts";
import { DEVICES, det, LABELS, TEAM, teamKey, view } from "./link/scenario.ts";
import { TowerWorld } from "./tower-world.ts";
import { HOUR, MIN, sid, workWorld, type WorkWorld } from "./work-world.ts";

// The list of its work a machine sends, who gets it, and what the Mac makes of it (docs/specs/2026-12-31-remote-machines.md, sections 0, 1, 4 and 8). The Mac trusts no machine: what does not fit the schema is left out.

const { alice, bob, dave } = DEVICES, DESK = alice.id, LIN = bob.id, BOX = dave.id, A = "a".repeat(32), B = "b".repeat(32);
let w: WorkWorld;
const cleanup: (() => Promise<void> | void)[] = [];
beforeEach(() => void (w = workWorld()));
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); w.done(); });

// ---- What a machine gives whom ---------------------------------------------------------------------------------------------------------------------------

type Unattended = Extract<Policy, { mode: "unattended" }>;
function machine(over: { grant?: OperateGrant | "none"; trust?: Level; admin?: string[]; attended?: boolean; member?: string[]; on?: { stateDir: string; now(): number }; teams?: string[] } = {}) {
	const team = (name: string): TeamPolicy => ({ project: "/srv/work", share: "status", name });
	const policy: Unattended = { mode: "unattended", teams: new Map((over.teams ?? [A, B]).map((t) => [t, team(t === B ? "beta" : "alpha")])), trust: new Map<string, Level>([[DESK, over.trust ?? "dispatch"]]), operate: new Map(over.grant === "none" ? [] : [[DESK, over.grant ?? "box"]]) } as Unattended;
	const list = createWorkList({ stateDir: w.stateDir, now: w.now, ...over.on, version: "0.210.0", policy: () => policy, seen: w.seen, member: (t, d) => (d === DESK && (over.member ?? over.teams ?? [A, B]).includes(t) ? { role: (over.admin ?? over.teams ?? [A, B]).includes(t) ? "admin" : "member", attended: over.attended ?? true } : undefined) });
	return { policy, list: (t = A, pass?: object) => list(t, DESK, pass) };
}
/** What it says of each thing, without the times. */
const fates = (l: WorkList) => Object.fromEntries(l.things.map((t) => [t.id, [t.is, t.piece]]));
const titles = (l: WorkList | undefined) => l?.rows.map((r) => r.parts[0]!.title).sort();

test("a given item's main and a ticket the machine picked up are listed, with their origin, state, helpers and what stays", async () => {
	const main = w.main(sid(1), { status: "working" }), own = w.main(sid(2), { status: "working" });
	await w.give({ id: "p_aaaaaaaaaa", subject: "Handed work arrives whole", device: DESK, team: A, to: "main 001" });
	assert.ok("key" in reserveTicket(w.stateDir, { cwd: w.checkout, ticket: "HBR-41", session: own, now: w.now(), title: "The list loses its place" }));
	w.s.monitors = [{ pane: "w1:p001", what: "npm test -- handoff", at: w.now() - 4 * MIN }];
	w.kid(main, "kid-1", "handoff-tests");
	await w.look();
	const l = machine().list()!;
	assert.deepEqual(titles(l), ["Handed work arrives whole", "The list loses its place"]);
	const row = l.rows.find((r) => r.parts[0]!.by.kind === "give")!;
	assert.deepEqual([row.parts[0]!.by, row.state, row.project, row.commands.map((c) => c.name), row.stays], [{ kind: "give", device: DESK, ref: "p_aaaaaaaaaa" }, "working", "harbor-api", ["npm test -- handoff"], { folder: "~/harbor-api" }]);
	assert.deepEqual(row.helpers, [{ name: "handoff-tests", state: "working" }]);
	assert.deepEqual(l.rows.find((r) => r !== row)!.parts[0]!.by, { kind: "ticket", ref: "HBR-41" });
	assert.deepEqual([l.can, l.more, l.hidden, l.sb], [[], 0, 0, "0.210.0"]);
});

test("nothing goes to a device without the machine's own `box` grant, below dispatch, off the roster or unattended", async () => {
	w.take(w.main(sid(1), { status: "working" }));
	await w.look();
	assert.equal(machine().list()!.rows.length, 1);
	for (const over of [{ grant: "none" }, { grant: "team" }, { trust: "forward" }, { member: [B] }, { attended: false }] as Parameters<typeof machine>[0][]) assert.equal(machine(over).list(), undefined, JSON.stringify(over));
	const m = machine();
	(m.policy as { operateRefused?: string }).operateRefused = "malformed";
	assert.equal(m.list(), undefined);
});

test("a team's piece is only a number for a `box` device that is no admin of that team, open or ended; so is one whose owner is not known yet", async () => {
	const [a, b, c, d] = [1, 2, 3, 4].map((n) => w.main(sid(n), { status: n === 3 ? "idle" : "working" })) as [string, string, string, string];
	w.take(a, { kind: "message", device: LIN, team: A, ref: "m1" }, "secret of alpha");
	w.take(b, { kind: "self" }, "the machine's own");
	w.take(d, { kind: "ticket", ref: "HBR-1" }, "mixed: first");
	w.pass(1);
	takeWork(w.stateDir, { owner: { kind: "session", id: d }, part: { origin: { kind: "item", device: LIN, team: A, ref: "p_x" }, title: "secret of alpha too" }, now: w.now() });
	await w.look();
	w.take(c, { kind: "self" }, "nobody looked yet");
	const member = machine({ admin: [B] }), l = member.list(A)!;
	assert.deepEqual(titles(l), ["the machine's own"]);
	assert.equal(l.hidden, 3);
	assert.doesNotMatch(writeWork(l), /secret|nobody looked/);
	assert.equal(titles(machine().list(A))!.length, 3, "an admin of both sees all whose owner is known");
	w.closed(a);
	w.pass(2 * MIN);
	await w.look();
	assert.equal(w.piece(a)!.end?.how, "done");
	assert.doesNotMatch(writeWork(member.list(A)!), /secret/, "an ended one is not told either");
});

test("each piece is in exactly one team's list: its owner's, else the first team of the policy that holds the device", async () => {
	const [a, b, c] = [1, 2, 3].map((n) => w.main(sid(n), { status: "working" })) as [string, string, string];
	w.take(a, { kind: "message", device: DESK, team: A, ref: "m1" }, "alpha");
	w.take(b, { kind: "message", device: DESK, team: B, ref: "m2" }, "beta");
	w.take(c, { kind: "self" }, "own");
	await w.look();
	const both = machine();
	assert.deepEqual([titles(both.list(A)), titles(both.list(B))], [["alpha", "own"], ["beta"]]);
	const one = machine({ member: [B], admin: [B] });
	assert.deepEqual([one.list(A), titles(one.list(B)), one.list(B)!.hidden], [undefined, ["beta", "own"], 1], "a team the device is not in: its piece is a number in the list there is");
});

test("a part that came by another team than the envelope's is a number in it, without its title and its sender; the reader's own ids are in it all the same", async () => {
	const a = w.main(sid(1), { status: "working" });
	w.take(a, { kind: "message", device: LIN, team: A, ref: "m1" }, "alpha's");
	w.pass(1);
	takeWork(w.stateDir, { owner: { kind: "session", id: a }, part: { origin: { kind: "item", device: DESK, team: B, ref: "p_9" }, title: "secret of beta" }, now: w.now() });
	w.pass(1);
	takeWork(w.stateDir, { owner: { kind: "session", id: a }, part: { origin: { kind: "hand" }, title: "by hand" }, now: w.now() });
	await w.look();
	const both = machine(), l = both.list(A)!;
	assert.deepEqual(l.rows.map((r) => [r.parts.map((p) => p.title), r.partsMore]), [[["alpha's", "by hand"], 1]]);
	assert.doesNotMatch(writeWork(l), /secret/);
	assert.deepEqual(fates(l), { p_9: ["open", w.piece(a)!.id] }, "what this reader sent");
	for (const t of [A, B]) assert.doesNotMatch(writeWork(both.list(t)!), /"m1"/, "the id of what another device sent is nowhere, though its part is told");
	assert.deepEqual([both.list(B)!.rows, both.list(B)!.hidden], [[], 0], "and the piece is in one list only");
});

test("a main with work of two teams that posts an item for itself, and the main it hands work to, are listed for an admin of both, and are a number for an admin of one", async () => {
	const [a, b] = [w.main(sid(1), { status: "working" }), w.main(sid(2))];
	w.take(a, { kind: "message", device: DESK, team: A, ref: "m1" }, "alpha's");
	takeWork(w.stateDir, { owner: { kind: "session", id: a }, part: { origin: { kind: "message", device: DESK, team: B, ref: "m2" }, title: "secret of beta" }, now: w.now() });
	const it = postItem(w.stateDir, { project: w.checkout, task: { subject: "secret of both" }, by: `session:${a}`, now: w.now() });
	assert.ok("item" in claimItem(w.stateDir, poolKey(w.checkout).key, it.id, { by: a, now: w.now() }));
	assert.deepEqual([titles(machine().list(A)), machine().list(A)!.hidden], [["alpha's"], 0], "its own item is work it has already");
	w.pass(1);
	passWork(w.stateDir, { from: a, to: b, now: w.now(), title: "secret of both too" });
	await w.look();
	const l = machine().list(A)!, its = w.piece(b)!.id;
	assert.deepEqual([titles(l), l.hidden, fates(l)], [["alpha's", "main 002"], 0, { m1: ["open", its], m2: ["open", its] }]);
	assert.doesNotMatch(writeWork(l), /secret/, "a title that may speak of beta's work is not for alpha's envelope");
	for (const admin of [[A], [B]]) assert.deepEqual([A, B].map((t) => machine({ admin }).list(t)!).map((x) => [x.rows.length, x.hidden]), [[0, 2], [0, 0]], "one team's admin");
});

test("ended pieces are listed for 24 hours with every id the device sent", async () => {
	const a = w.main(sid(1), { status: "working" });
	w.take(a, { kind: "item", device: DESK, team: A, ref: "p_1" }, "first");
	w.pass(1);
	takeWork(w.stateDir, { owner: { kind: "session", id: a }, part: { origin: { kind: "message", device: DESK, team: A, ref: "m2" } }, now: w.now() });
	w.pass(1);
	takeWork(w.stateDir, { owner: { kind: "session", id: a }, part: { origin: { kind: "message", device: LIN, team: A, ref: "m3" } }, now: w.now() });
	await w.look();
	w.closed(a);
	await w.look(2 * MIN);
	const l = machine().list()!, its = w.piece(a)!.id;
	assert.deepEqual([l.rows.length, l.ended.map((e) => [e.title, e.how]), fates(l)], [0, [["first", "done"]], { p_1: ["done", its], m2: ["done", its] }], "another device's ids are not this one's to know");
	w.pass(24 * HOUR + 1);
	assert.deepEqual([machine().list()!.ended.length, machine().list()!.things], [0, []]);
});

test("a main with work of a team that no part of it names hands that team on: what it hands on is a number too for who may not see it", () => {
	const [a, b] = [w.main(sid(1)), w.main(sid(2))], piece = w.take(a, { kind: "hand" });
	changePiece(w.stateDir, piece.id, (p) => ({ ...p, team: { team: B } })); // as the look finds it of a main that was opened for beta
	takeWork(w.stateDir, { owner: { kind: "session", id: a }, part: { origin: { kind: "item", device: LIN, team: A, ref: "p_1" }, title: "alpha's" }, now: w.now() });
	passWork(w.stateDir, { from: a, to: b, now: w.now(), title: "secret of beta" });
	const seen = (admin: string[]) => [A, B].map((t) => machine({ admin }).list(t)!).reduce(([r, h], l) => [r! + l.rows.length, h! + l.hidden], [0, 0]);
	assert.deepEqual([seen([A]), seen([B]), seen([A, B])], [[0, 2], [0, 2], [2, 0]]);
});

test("work given again after its giver took a team's is that team's, whatever the look found before", () => {
	const [a, b] = [w.main(sid(1)), w.main(sid(2))];
	w.take(a, { kind: "hand" });
	passWork(w.stateDir, { from: a, to: b, now: w.now(), title: "both" });
	for (const id of [a, b]) changePiece(w.stateDir, w.piece(id)!.id, (p) => ({ ...p, team: { box: true } }));
	takeWork(w.stateDir, { owner: { kind: "session", id: a }, part: { origin: { kind: "item", device: LIN, team: B, ref: "p_1" } }, now: w.now() });
	passWork(w.stateDir, { from: a, to: b, now: w.now(), join: true });
	assert.deepEqual(machine().list(B)!.rows.map((r) => r.id), [w.piece(b)!.id]);
	assert.deepEqual([machine({ admin: [A] }).list(A)!.rows, machine({ admin: [A] }).list(B)!.rows], [[], []]);
});

test("what became of a thing is told of a piece the reader may not see as well, without the piece, and the same in each team's list", () => {
	const [a, b] = [w.main(sid(1)), w.main(sid(2))];
	w.take(a, { kind: "message", device: LIN, team: B, ref: "l1" }, "secret of beta");
	takeWork(w.stateDir, { owner: { kind: "session", id: a }, part: { origin: { kind: "message", device: DESK, team: A, ref: "m1" } }, now: w.now() });
	w.take(b, { kind: "message", device: DESK, team: A, ref: "m2" }, "alpha's");
	const m = machine({ admin: [A] }), [inA, inB] = [m.list(A)!, m.list(B)!], its = w.piece(b)!.id;
	assert.deepEqual([fates(inA), inB.things, inA.hidden + inB.hidden], [{ m1: ["open", undefined], m2: ["open", its] }, inA.things, 1]);
	endWorkOf(w.stateDir, a, "lost", w.now());
	assert.deepEqual(fates(m.list(A)!), { m1: ["lost", undefined], m2: ["open", its] });
	for (const l of [inA, inB, m.list(A)!, m.list(B)!]) assert.doesNotMatch(writeWork(l), new RegExp(`l1|secret|${w.piece(a)!.id}`));
	const other = machine({ member: [B], admin: [B] }).list(B)!;
	assert.deepEqual(fates(other), { m1: ["lost", undefined], m2: ["open", undefined] }, "a team this device has left: what it sent by it is its own still");
});

test("a thing that several pieces served is open while one of them is, and then what the last to end was", () => {
	const ids = [1, 2, 3].map((n) => w.main(sid(n))), of = () => fates(machine().list(B)!).m1;
	for (const id of ids) { w.pass(1000); w.take(id, { kind: "message", device: DESK, team: A, ref: "m1" }); }
	const [, b, c] = ids.map((id) => w.piece(id)!.id);
	assert.deepEqual(of(), ["open", c]);
	const end = (i: number, how: "done" | "lost") => { w.pass(1000); endWorkOf(w.stateDir, ids[i]!, how, w.now()); };
	end(2, "done");
	assert.deepEqual(of(), ["open", b]);
	end(0, "done");
	assert.deepEqual(of(), ["open", b]);
	end(1, "lost");
	assert.deepEqual(of(), ["lost", b]);
});

// ---- The wire --------------------------------------------------------------------------------------------------------------------------------------------

const row = (n: number, over: Record<string, unknown> = {}) => ({ id: `w_${"abcdefghijklmnopqrstuvwxyz234567"[n % 32]}${"abcdefghijklmnopqrstuvwxyz234567"[Math.floor(n / 32)]}aaaaaaaa`, parts: [{ title: `piece ${n}`, by: { kind: "item", device: DESK, ref: `p_${n}` } }], since: 1000 + n, state: "working", helpers: [], commands: [], ...over }) as WorkList["rows"][number];
const listOf = (rows: WorkList["rows"], over: Partial<WorkList> = {}): WorkList => ({ at: 5000, sb: "0.210.0", can: [], rows, more: 0, hidden: 0, ended: [], things: [], ...over });

test("a list keeps within 48,000 bytes and 40 rows: titles go first, then rows, then what ended, and each is counted", () => {
	const long = "工".repeat(100), parts = Array.from({ length: 8 }, (_, i) => ({ title: long, by: { kind: "item" as const, device: i % 2 ? DESK : LIN, ref: `p_${i}` } }));
	const big = listOf(Array.from({ length: 60 }, (_, n) => row(n, { parts })), { ended: Array.from({ length: 80 }, (_, n) => ({ id: row(n + 100).id, title: long, by: { kind: "self" as const }, since: 1, at: 2, how: "done" as const })) });
	const fit = fitWork(big);
	assert.ok(Buffer.byteLength(writeWork(fit)) <= WORK_BYTES);
	assert.equal(fit.rows.length, WORK_ROWS);
	assert.equal(fit.rows.length + fit.more, 60);
	assert.deepEqual([fit.rows[0]!.parts.length, fit.rows[0]!.partsMore], [2, 6], "one title of each sender stays");
	assert.equal(fit.ended.length + (fit.endedMore ?? 0), 80);
	const huge = fitWork(listOf(Array.from({ length: 40 }, (_, n) => row(n, { commands: Array.from({ length: 12 }, () => ({ name: "x".repeat(200), since: 1 })) }))));
	assert.ok(Buffer.byteLength(writeWork(huge)) <= WORK_BYTES && huge.rows.length < 40);
	assert.equal(huge.rows.length + huge.more, 40);
	assert.deepEqual(readWork(writeWork(fit)), fit, "and the reader takes it as it is");
});

test("the things a list names are bounded, the open ones first and then the newest, alike in each team's list and whatever else is in it; what is cut is counted", () => {
	const take = (id: string, n: number) => takeRun(w.stateDir, "w1", id, Array.from({ length: n }, (_, i) => ({ id: `${id}-${String(i).padStart(3, "0")}`.padEnd(32, "0"), device: DESK, team: A, text: "工".repeat(300) })), w.now());
	take("old", 150);
	endWorkOf(w.stateDir, runOwner("w1", "old"), "done", w.now());
	w.pass(1000);
	take("new", 20);
	endWorkOf(w.stateDir, runOwner("w1", "new"), "lost", w.now());
	take("open", 100);
	const [a, b] = [machine().list(A)!, machine().list(B)!], is = a.things.map((t) => t.is);
	assert.ok(Buffer.byteLength(JSON.stringify(a.things)) <= THINGS_BYTES + 2 && Buffer.byteLength(writeWork(a)) <= WORK_BYTES);
	assert.deepEqual([is.slice(0, 100).every((x) => x === "open"), is.slice(100, 120).every((x) => x === "lost"), is[120], a.things.length + a.thingsMore!], [true, true, "done", 270]);
	assert.deepEqual([b.things, b.thingsMore, readWork(writeWork(a))], [a.things, a.thingsMore, a]);
	const many = Array.from({ length: WORK_THINGS + 5 }, (_, i) => ({ id: `m${i}`, is: "open" as const, at: i }));
	assert.deepEqual([fitThings(many).things.length, fitThings(many).thingsMore, readWork(writeWork(listOf([], { things: many })))!.thingsMore], [WORK_THINGS, 5, 5]);
	const full = fitWork(listOf(Array.from({ length: 40 }, (_, n) => row(n, { commands: Array.from({ length: 12 }, () => ({ name: "x".repeat(200), since: 1 })) })), { ...fitThings(many) }));
	assert.ok(Buffer.byteLength(writeWork(full)) <= WORK_BYTES);
	assert.deepEqual([full.things.length, full.rows.length + full.more], [WORK_THINGS, 40]);
});

test("a piece whose row did not fit is not named with a thing", () => {
	for (let n = 1; n <= WORK_ROWS + 1; n++) { w.pass(1000); w.take(w.main(sid(n)), { kind: "message", device: DESK, team: A, ref: `m${n}` }); }
	const l = machine().list(B)!;
	assert.deepEqual([machine().list(A)!.more, l.things.filter((t) => !t.piece).map((t) => [t.id, t.is])], [1, [["m1", "open"]]]);
});

test("hostile input: what is no list is nothing, and of a list only what fits the schema stays", () => {
	for (const bad of ["", "null", "[]", "{", "{}", JSON.stringify({ at: "now", sb: "1" }), JSON.stringify({ at: 1, sb: "<b>" }), " ".repeat(WORK_BYTES + 1)]) assert.equal(readWork(bad), undefined, bad.slice(0, 20));
	const l = readWork(JSON.stringify({
		at: 1, sb: "0.210.0", can: ["stop", "<img>", 4], more: -3, hidden: 1e99,
		rows: [
			{ ...row(1), parts: [{ title: "a\u001b[31mred‮\nnext" + "工".repeat(400), by: { kind: "boss", device: "../../etc" } }, { title: { x: 1 }, by: { kind: "item", device: "../../etc", ref: "../../../x y" } }], place: 3, project: "\u0000\u0007", stays: { folder: "/etc/passwd\n", head: "HEAD; rm", unpushed: "7", dirty: -1, extra: "x" }, helpers: [{ name: "h", state: "evil" }, null, { state: "working" }], commands: [{ name: "c", since: "x" }, { name: "ok", since: 5 }], constructor: "x" },
			row(1), { ...row(2), id: "../../sent" }, { ...row(3), state: "stopped" }, { ...row(4), parts: [] }, { ...row(5), since: Number.MAX_VALUE }, null, 7,
		],
		ended: [{ id: row(9).id, title: "t", by: null, since: 1, at: 2, how: "done" }, { id: row(8).id, how: "won", since: 1, at: 2 }],
		things: [{ id: "m1", is: "open", at: 5, piece: row(1).id, title: "x" }, { id: "m1", is: "done", at: 6 }, { id: "../x", is: "done", at: 1 }, { id: "m2", is: "won", at: 1 }, { id: "m3", is: "done", at: "1" }, { id: "m4", is: "lost", at: 1, piece: "../../sent" }, { id: "x".repeat(200), is: "done", at: 1 }, null, 7],
		__proto__: { hidden: 5 }, extra: "y".repeat(100),
	}))!;
	assert.equal(l.rows.length, 1);
	const [r] = l.rows as [WorkList["rows"][number]];
	assert.match(r.parts[0]!.title, /^a \[31mred next工+…$/, "one line without controls, cut with a mark");
	assert.ok(Buffer.byteLength(r.parts[0]!.title) <= 300);
	assert.deepEqual(r.parts.map((p) => p.by), [{ kind: "unknown" }, { kind: "item" }], "a device or a reference of another shape is none");
	assert.equal(r.parts[1]!.title, "");
	assert.deepEqual([r.place, r.project, r.stays, r.helpers, r.commands], [undefined, undefined, { folder: "/etc/passwd" }, [{ name: "h", state: "idle" }], [{ name: "ok", since: 5 }]]);
	assert.deepEqual([l.more, l.hidden, l.can], [7, 0, ["stop"]], "rows that were left out are counted, numbers that are none are not");
	assert.deepEqual([l.ended.map((e) => e.by), l.endedMore], [[{ kind: "unknown" }], 1]);
	assert.deepEqual([l.things, l.thingsMore], [[{ id: "m1", is: "open", at: 5, piece: row(1).id }, { id: "m4", is: "lost", at: 1 }], 7]);
	for (const [things, thingsMore, want] of [[undefined, undefined, 1], ["m1", 0, 1], [{ length: 9 }, 5, 1], [[], 1e99, undefined], [[], -1, undefined], [[], 3, 3]]) assert.deepEqual([readWork(JSON.stringify({ ...listOf([]), things, thingsMore }))!.things, readWork(JSON.stringify({ ...listOf([]), things, thingsMore }))!.thingsMore], [[], want], "a list without the field leaves something out");
	assert.deepEqual(Object.keys(r).sort(), ["commands", "helpers", "id", "parts", "since", "state", "stays"]);
	const many = readWork(writeWork(listOf(Array.from({ length: 90 }, (_, n) => row(n)))))!;
	assert.deepEqual([many.rows.length, many.more], [40, 50]);
});

test("an old decoder gets no fourth field: the list goes only to a reader whose caps name it", async () => {
	const units = [{ unit: "build", state: "working", monitors: [], report: "" }], mains = [{ handle: "0".repeat(16), unit: "u", name: "n", state: "idle", by: DESK, stopping: false }], work = listOf([row(1)]);
	const reports = { v: 1, at: 1, sb: "0.210.0", points: 0, rows: [], more: 0 } as never;
	assert.equal(dec(encodePlaintext("unit-status", { units, mains })).length, 2);
	assert.equal(dec(encodePlaintext("unit-status", { units })).length, 1);
	const four = encodePlaintext("unit-status", { units, mains, work });
	assert.deepEqual([dec(four).length, dec(four)[2]!.length], [4, 0]);
	assert.deepEqual(decodePlaintext("unit-status", four), { units, mains, work });
	assert.equal(dec(encodePlaintext("unit-status", { units, mains, reports })).length, 3);
	for (const [caps, want] of [[["unit-status.mains"], undefined], [["unit-status.mains", WORK_CAP], work]] as const) {
		const sent: unknown[][] = [], asked: string[] = [];
		await new UnitReporter({ controllers: () => [{ team: A, device: DESK }], units: async () => units, report: () => "", mains: async () => mains, caps: () => caps, work: (t) => (asked.push(t), work), status: async (...x) => void sent.push(x), notice: async () => {}, now: w.now, log: () => {} }).tick();
		assert.deepEqual([sent[0]!.at(-1), asked.length], [want, want ? 1 : 0]);
	}
});

test("a machine whose list cannot be made still sends the status of before", async () => {
	const sent: unknown[][] = [], logs: unknown[] = [];
	await new UnitReporter({ controllers: () => [{ team: A, device: DESK }], units: async () => [], report: () => "", caps: () => [WORK_CAP], work: () => { throw new Error("disk"); }, status: async (...x) => void sent.push(x), notice: async () => {}, now: w.now, log: (e) => void logs.push(e.event) }).tick();
	assert.deepEqual([sent.length, sent[0]!.at(-1), logs], [1, undefined, ["work-list-failed"]]);
});

// ---- The Mac ---------------------------------------------------------------------------------------------------------------------------------------------

function mac(over: Partial<RemoteDeps> = {}) {
	const stateDir = mkdtempSync(join(process.env.SB_TEST_ROOT!, "mac-")), caps = [WORK_CAP, "pool.v1"], logs: string[] = [];
	const m = { machines: [{ device: BOX, label: "harbor-01", teams: [{ team: A, caps, up: w.now() - HOUR }, { team: B, caps, up: w.now() - HOUR }] }] as Machine[], mains: [] as ReturnType<RemoteDeps["mains"]>, gone: new Set<string>() };
	const deps: RemoteDeps = { stateDir, now: w.now, attended: () => true, self: () => DESK, machines: () => m.machines, label: (d) => (d === LIN ? "Lin’s laptop" : d.slice(0, 6)), member: (t) => !m.gone.has(t), mains: () => m.mains, log: (e) => void logs.push(e), ...over };
	const out = { ...m, m, stateDir, logs, remote: createRemote(deps), restart: () => void (out.remote = createRemote(deps)), view: () => (out.remote.read().body as MachinesView).machines[0]!,
		tell: (work: WorkList | undefined, team = A) => out.remote.sink.told({ team, device: BOX, at: w.now(), ...(work ? { work } : {}) }) };
	return out;
}
/** A list of the machine as it is now; it says of each thing of this Mac that a row's part names that it is open. */
const now = (rows: WorkList["rows"], over: Partial<WorkList> = {}) => listOf(rows.map((r) => ({ ...r, since: w.now() - MIN })), { at: w.now(), ...over, things: [...rows.flatMap((r) => r.parts.flatMap((p): WireThing[] => (p.by.ref && p.by.device === DESK ? [{ id: p.by.ref, is: "open", at: w.now(), piece: r.id }] : []))), ...(over.things ?? [])] });

test("two teams' lists join by adding, also after the Mac restarts; the older one's rows then say how old they are", () => {
	const x = mac();
	x.tell(now([row(1), row(2)], { more: 3, hidden: 1 }));
	x.tell(now([row(3)], { hidden: 2 }), B);
	const check = () => { const v = x.view(); assert.deepEqual([v.rows.map((r) => r.title).sort(), v.more, v.hidden, v.running, v.list, v.reach], [["piece 1", "piece 2", "piece 3"], 3, 3, 9, "full", "online"]); };
	check();
	x.restart();
	check();
	assert.equal(statSync(join(x.stateDir, "remote", BOX, `list-${A}.json`)).mode & 0o777, 0o600);
	w.pass(4 * MIN);
	x.tell(now([row(3)], { hidden: 2 }), B);
	assert.deepEqual([x.view().reach, x.view().rows.filter((r) => r.asOf !== undefined).map((r) => r.title).sort()], ["online", ["piece 1", "piece 2"]]);
	w.pass(4 * MIN);
	assert.equal(x.view().reach, "lost", "no list for 3 minutes on any team");
	assert.equal(x.view().rows.length, 3, "the last lists stand");
});

test("a team's list goes when the machine or this Mac leaves it", () => {
	const x = mac();
	x.tell(now([row(1)]));
	x.tell(now([row(2)]), B);
	x.m.gone.add(A);
	x.remote.tick();
	assert.deepEqual(x.view().rows.map((r) => r.title), ["piece 2"]);
	x.restart();
	assert.deepEqual(x.view().rows.map((r) => r.title), ["piece 2"], "the file is gone too");
});

test("the machine's clock is corrected, and a list that comes again after a night is not called new", () => {
	const x = mac();
	const slow = (rows: WorkList["rows"]) => listOf(rows.map((r) => ({ ...r, since: w.now() - 2 * HOUR - 5 * MIN })), { at: w.now() - 2 * HOUR });
	x.tell(slow([row(1)]));
	w.pass(MIN);
	x.tell(slow([row(1)]));
	const v = x.view();
	assert.deepEqual([v.reach, w.now() - v.at! < 1000, Math.round((w.now() - v.rows[0]!.since!) / MIN)], ["online", true, 5], "two hours slow, by two lists");
	const y = mac(), last = now([row(1)]);
	y.tell(last);
	w.pass(8 * HOUR);
	y.restart();
	y.tell(last); // the relay hands its last status again
	assert.deepEqual([y.view().reach, w.now() - y.view().at! >= 8 * HOUR], ["lost", true]);
	const z = mac();
	z.tell(listOf([{ ...row(1), since: w.now() + 9 * HOUR }], { at: w.now() + 9 * HOUR }));
	assert.ok(z.view().at! <= w.now() && z.view().rows[0]!.since! <= w.now(), "a clock that runs ahead makes nothing of the future");
});

test("groups: this Mac's, the machine's own, each other person, a hand, unknown; a mixed piece stands with the sender that is not ticked", () => {
	const x = mac(), by = (kind: string, device?: string, ref?: string) => [{ title: `${kind}`, by: { kind, ...(device ? { device } : {}), ...(ref ? { ref } : {}) } }];
	x.remote.note({ id: "p_1", kind: "item", title: "Handed", tab: "handoff-main", team: A, device: BOX, at: w.now() });
	const l = readWork(writeWork(now([
		row(1, { parts: by("item", DESK, "p_1") }), row(2, { parts: by("message", DESK, "nowhere") }), row(3, { parts: by("operate", DESK) }), row(4, { parts: by("ticket", undefined, "HBR-1") }), row(5, { parts: by("self") }),
		row(6, { parts: by("item", LIN, "p_9") }), row(7, { parts: by("hand") }), row(8, { parts: by("unknown") }), row(9, { parts: [...by("item", DESK, "p_1"), ...by("give", LIN, "p_8"), ...by("unknown")] }), row(10, { parts: by("operate", LIN) }), row(11, { parts: by("message", BOX) }),
	] as never)))!;
	x.tell(l);
	const v = x.view(), of = (n: number) => v.rows.find((r) => r.id === row(n).id)!;
	assert.deepEqual(v.groups.map((g) => [g.key, g.ticked]), [["mac", true], ["self", true], [`device:${LIN}`, false], ["hand", false], ["unknown", false]]);
	assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 10, 11].map((n) => of(n).by), [{ is: "tab", tab: "handoff-main" }, { is: "mac" }, { is: "view" }, { is: "ticket", ticket: "HBR-1" }, { is: "self" }, { is: "device", device: LIN, label: "Lin’s laptop" }, { is: "hand" }, { is: "unknown" }, { is: "view", device: LIN, label: "Lin’s laptop" }, { is: "self" }]);
	assert.deepEqual([of(9).group, of(9).also, of(9).mixed], [`device:${LIN}`, ["mac", "unknown"], true]);
	assert.deepEqual(v.can, []);
});

test("an older machine: rows from what it says of its mains; one that lets this Mac see nothing; one that said nothing", () => {
	const x = mac();
	assert.deepEqual([x.view().list, x.view().at], ["none", undefined]);
	x.m.machines[0]!.teams = [{ team: A, caps: ["unit-status.mains"], up: 0 }];
	x.m.mains = [{ at: w.now(), mains: [{ handle: "0123456789abcdef", unit: "u", name: "docs", state: "working", by: LIN, stopping: false }] }];
	x.tell(undefined);
	const old = x.view();
	assert.deepEqual([old.list, old.running, old.rows[0]!.title, old.rows[0]!.by, old.rows[0]!.since], ["old", 1, "docs", { is: "device", device: LIN, label: "Lin’s laptop" }, undefined]);
	const y = mac();
	y.tell(undefined);
	assert.equal(y.view().list, "none", "its first word may be from before its own list");
	w.pass(2 * MIN);
	y.tell(undefined);
	assert.deepEqual([y.view().list, y.view().rows.length], ["no-grant", 0]);
	const z = mac();
	z.tell(now([row(1)]));
	for (let i = 0; i < 5; i++) { w.pass(MIN); z.tell(undefined); }
	z.remote.tick();
	assert.deepEqual([z.view().list, z.view().rows.length], ["no-grant", 0], "a grant taken away takes the last list with it");
});

test("the count of the snapshot: none without a machine, and a `rev` that moves only when there is something new", () => {
	const x = mac();
	const list = now([row(1)], { hidden: 1 });
	x.tell(list);
	const first = x.remote.count()!;
	assert.deepEqual([first.running, first.stuck], [2, 0]);
	w.pass(5000);
	x.tell({ ...list, at: w.now() });
	assert.equal(x.remote.count()!.rev, first.rev, "the same list again");
	w.pass(5000);
	x.tell(now([row(1), row(2)]));
	const second = x.remote.count()!;
	assert.ok(second.rev > first.rev);
	assert.equal((x.remote.read().body as MachinesView).rev, second.rev);
	w.pass(4 * MIN);
	assert.ok(x.remote.count()!.rev > second.rev, "連不上");
	x.m.machines = [];
	assert.equal(x.remote.count(), undefined);
	const y = mac(), main = (handle: string, over = {}) => ({ handle, unit: "u", name: "docs", state: "idle", by: LIN, stopping: false, ...over }) as const, revs: number[] = [];
	y.m.machines[0]!.teams = [{ team: A, caps: ["unit-status.mains"], up: 0 }];
	const said = (...mains: ReturnType<typeof main>[]) => { w.pass(5000); y.m.mains.splice(0, 1, { at: w.now(), mains }); y.tell(undefined); revs.push(y.remote.count()!.rev); };
	for (const mains of [[main("0")], [main("0")], [main("0"), main("1")], [main("1"), main("0")], [main("1"), main("2")], [main("1"), main("2", { state: "working" })], [main("1"), main("2", { state: "working", name: "api" })]]) said(...mains);
	assert.deepEqual(revs.slice(1).map((r, i) => r > revs[i]!), [false, true, false, true, true, true], "an older machine's mains: what the page shows of them is new, and not that they were told again");
	assert.equal(mac({ attended: () => false }).remote.count(), undefined);
});

// ---- What was sent ---------------------------------------------------------------------------------------------------------------------------------------

test("an item is on record before it leaves: a record that cannot be written stops the push, a push that fails takes it back", async () => {
	const x = mac(), project = join(w.root, "mac-app"), target = { device: BOX, team: A, label: "harbor-01" };
	mkdirSync(project, { recursive: true });
	const key = poolKey(project).key, post = (subject: string) => postItem(x.stateDir, { project, task: { subject }, by: "session:s1", name: "handoff-main", now: w.now(), device: { to: BOX } } as never);
	const note = (it: { id: string; task: { subject: string } }) => x.remote.note({ id: it.id, kind: "item", title: it.task.subject, tab: "handoff-main", team: A, device: BOX, at: w.now() });
	const push = (id: string, send: (m: PoolWire) => void) => pushItem({ stateDir: x.stateDir, key, id, target, now: w.now(), send: async (_t: string, _d: string, m: PoolWire) => send(m), sent: note } as never);
	const good = post("Months in the report");
	await push(good.id, () => assert.equal(JSON.parse(readFileSync(join(x.stateDir, "remote", BOX, "sent", `${good.id}.json`), "utf8")).tab, "handoff-main", "written before it goes"));
	assert.deepEqual(x.view().sent.map((s) => [s.id, s.title, s.tab, s.state, s.before]), [[good.id, "Months in the report", "handoff-main", "waiting", undefined]]);
	const lost = post("Never sent");
	await assert.rejects(push(lost.id, () => { throw new Error("relay"); }));
	assert.equal(x.view().sent.length, 1);
	assert.deepEqual(readEvents(x.stateDir, BOX).map((e) => e.title), ["Months in the report"], "nor is it an event");
	const dir = join(x.stateDir, "remote", BOX, "sent"), blocked = post("Not recorded");
	let went = 0;
	chmodSync(dir, 0o500);
	try { await assert.rejects(push(blocked.id, () => void went++)); } finally { chmodSync(dir, 0o700); }
	assert.equal(went, 0);
	assert.equal(readItem(x.stateDir, key, blocked.id)!.state, "open", "and the item is here again");
});

/** What the machine says of one thing, done by the piece `n`. */
const thing = (id: string, is: WireThing["is"], n?: number, at = w.now()): WireThing => ({ id, is, at, ...(n !== undefined ? { piece: row(n).id } : {}) });
const doing = (n: number, ...refs: string[]) => row(n, { parts: refs.map((ref) => ({ title: "w", by: { kind: "message", device: DESK, ref } })) });
const over = (n: number, how: "done" | "lost", ...ids: string[]) => ({ ended: [{ id: row(n).id, title: "w", by: { kind: "message" as const, device: DESK }, since: w.now() - MIN, at: w.now(), how }], things: ids.map((id) => thing(id, how, n)) });
const DAY = 24 * HOUR;

test("a sent thing follows the lists: received, running with its piece, done, or broken off; and what happened is kept", () => {
	const x = mac(), send = (id: string, title: string) => x.remote.note({ id, kind: "message", title, tab: "tabs-main", team: A, device: BOX, at: w.now() }), state = () => Object.fromEntries(x.view().sent.map((s) => [s.id, s.state]));
	send("m1", "one");
	send("m2", "two");
	x.tell(now([]));
	assert.deepEqual(state(), { m1: "waiting", m2: "waiting" });
	w.pass(MIN);
	x.tell(now([doing(1, "m1"), doing(2, "m2")]));
	assert.deepEqual([state(), x.view().sent.find((s) => s.id === "m1")!.piece], [{ m1: "running", m2: "running" }, row(1).id]);
	w.pass(MIN);
	const [one, two] = [over(1, "done", "m1"), over(2, "lost", "m2")];
	x.tell(now([], { ended: [...one.ended, ...two.ended], things: [...one.things, ...two.things] }));
	assert.deepEqual(state(), { m1: "done", m2: "lost" });
	assert.deepEqual(readEvents(x.stateDir, BOX).map((e) => e.what).sort(), ["broke", "ended", "sent", "sent", "started", "started"]);
	const reply = x.remote.sent(BOX, "m1");
	assert.equal(reply.status, 200);
	assert.deepEqual((reply.body as { states: { state: string }[] }).states.map((s) => s.state), ["waiting", "running", "done"]);
	for (const [d, id] of [[BOX, "../list"], [BOX, "nothing"], ["../..", "m1"], [LIN, "m1"]] as const) assert.equal(x.remote.sent(d, id).status, 404, id);
});

/** The Mac gets what the machine says now, each team's list on its way of its own; nothing else happens on the machine for it. */
const relay = (x: ReturnType<typeof mac>, m = machine(), teams = [A, B]) => { w.pass(5000); for (const t of teams) x.tell(readWork(writeWork(m.list(t)!)), t); };
const sendAs = (x: ReturnType<typeof mac>, ...ids: string[]) => { for (const id of ids) x.remote.note({ id, kind: "message", title: id, tab: "tabs-main", team: A, device: BOX, at: w.now() }); };
const states = (x: ReturnType<typeof mac>) => Object.fromEntries(x.view().sent.map((s) => [s.id, [s.state, s.piece]]));

for (const when of ["batch", "follow-up"] as const) test(`two messages that one run took as a ${when} go on with the main it opened, though no look has seen that main: neither is done when the run ends, and the main names their tab`, async () => {
	const x = mac(), main = w.main(sid(1), { status: "working" }), by = runOwner("w1", "1"), took = (...ids: string[]) => takeRun(w.stateDir, "w1", "1", ids.map((id) => ({ id, device: DESK, team: A, text: id })), w.now());
	sendAs(x, "m1", "m2");
	if (when === "batch") took("m1", "m2"); else { took("m1"); took("m2"); }
	relay(x);
	const run = w.piece(by)!.id;
	assert.deepEqual(states(x), { m1: ["running", run], m2: ["running", run] });
	passWork(w.stateDir, { from: by, to: main, now: w.now(), title: "Both of them" });
	endWorkOf(w.stateDir, by, "done", w.now());
	relay(x);
	const its = w.piece(main)!.id, going = { m1: ["running", its], m2: ["running", its] };
	assert.deepEqual(states(x), going);
	assert.deepEqual(x.view().rows.map((r) => [r.id, r.by]), [[its, { is: "tab", tab: "tabs-main" }]]);
	await w.look();
	relay(x);
	assert.deepEqual(states(x), going);
	w.closed(main);
	await w.look(2 * MIN);
	relay(x);
	assert.deepEqual(states(x), { m1: ["done", its], m2: ["done", its] });
});

/** A tower world on an unattended machine, and the Mac that hears of it: a message comes in, a run takes it as pi would, and each list goes the whole way. `opened-1` is the main that a run opens. */
async function box(fn: (b: Awaited<ReturnType<typeof boxOf>>) => Promise<void>) {
	const world = new TowerWorld();
	try { await fn(await boxOf(world)); } finally { await world.close(); }
}
async function boxOf(world: TowerWorld) {
	world.setFlag(true);
	world.unattended = () => true;
	world.linkAnswers.set("send", () => ({ ok: true, text: "Sent." }));
	const s = await world.start({});
	await s.handle.ready;
	const ask = (cmd: Record<string, unknown>) => callControl(s.handle.endpoint, world.record()!.secret, cmd as { cmd: string }).then((r) => r.reply as Record<string, unknown> & { ok: boolean });
	await ask({ cmd: "ensure-tower", workspace: "wA" });
	setRecording(world.stateDir, true, Date.now());
	world.ally.level.set(DESK, "dispatch");
	world.sessions = [];
	let ahead = 0;
	const clock = () => Date.now() + ahead, x = mac({ now: clock }), m = machine({ on: { stateDir: world.stateDir, now: clock }, teams: ["team-1"] });
	x.m.machines[0]!.teams = [{ team: "team-1", caps: [WORK_CAP], up: Date.now() - HOUR }];
	const tell = () => { ahead += 5000; x.remote.sink.told({ team: "team-1", device: BOX, at: clock(), work: readWork(writeWork(m.list("team-1")!))! }); return states(x); };
	const start = world.herdr.onAgentStart!, isRun = (k: string) => /^[0-9a-f]{16}$/.test(k);
	world.herdr.onAgentStart = (p, args) => { start(p, args); if (args.includes("--sb-run")) return; world.pis.delete(args[0]!); p.tokens.sb_role = "main"; world.sessions.push({ id: "opened-1", name: "main", herdrLocation: { status: "current", paneId: p.pane_id } as never }); };
	const id = (n: number) => String(n).repeat(32), pieceOf = (owner: string) => readPieces(world.stateDir).findLast((p) => p.owners.some((o) => o.id === owner));
	const runs = () => [...world.pis.keys()].filter(isRun);
	/** A message as the Mac sends it, and as the machine has it: `over` says whether it asks. */
	const message = (n: number, over: Parameters<typeof world.ally.add>[3] = {}, text = `message ${n}`) => { x.remote.note({ id: id(n), kind: "message", title: "more", tab: "tabs-main", team: "team-1", device: BOX, at: clock() }); world.ally.add(id(n), DESK, text, over); world.expose?.allyWaiting("sb-tower-wa"); };
	/** The `n`th run, which reads what waits for it. */
	const taken = async (n: number) => {
		await until(() => runs().length === n, 5000, `run ${n}`);
		const rid = runs()[n - 1]!, pi = world.pis.get(rid)!, piece = () => pieceOf(runOwner("wA", rid));
		await until(() => readRun(world.slot, "wA", rid)?.pid !== undefined, 5000, "its pid");
		const { token } = await ask({ cmd: "claim", runId: rid, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` });
		for (let e; (e = (await ask({ cmd: "run-poll", token, idle: true })).event as { id: string } | undefined);) await ask({ cmd: "run-taken", token, id: e.id });
		const tool = async (name: string, args?: Record<string, unknown>) => { const got = await ask({ cmd: "run-tool", token, tool: name, args }); assert.equal(got.ok, true, JSON.stringify(got)); };
		/** Its pi is gone; with `note`, after it said that it had finished. */
		const end = async (note?: string) => {
			if (note !== undefined) { const done = await ask({ cmd: "run-done", token, note }); assert.equal(done.ok, true, JSON.stringify(done)); }
			world.live.delete(pi.pid);
			await until(() => readRun(world.slot, "wA", rid)?.outcome !== undefined && piece()?.end !== undefined, 5000, "the run to end");
		};
		return { rid, piece, tool, end };
	};
	/** One message, and the run that takes it: it calls `tool`, if any, and ends. */
	const run = async (n: number, tool?: string, args?: Record<string, unknown>) => { message(n); const r = await taken(n); if (tool) await r.tool(tool, args); await r.end("passed on"); };
	/** What the machine sent back as an answer to the ask `a`. */
	const receipts = (a: string) => world.linkCalls.filter((c) => c.body.op === "send" && c.body.inReplyTo === a).map((c) => String(c.body.text));
	return { world, x, id, tell, pieceOf, message, taken, run, receipts, tower: () => world.client("sb-tower-wa")! };
}
/** The server's look at that world's pieces, a minute later each time. */
function lookOf(world: TowerWorld) {
	let at = Date.now();
	const look = createWorkLook({ slot: world.slot, now: () => at, run: async () => "", root: join(world.root, "sessions"), unattended: () => true, recovering: () => false, monitors: () => [], allyPanes: () => [], callsOf: (run: string) => world.expose!.runs.calling(run), log: () => {}, git: async () => { throw new Error("no repository"); }, home: world.root } as never);
	return () => { at += MIN; return look.look({ sessions: world.sessions, panes: world.herdr.panes } as never); };
}
/** What `call_tower` `linkWait` does with a main's answer, on the ledger the escalation wrote. */
async function answerWait(world: TowerWorld, wait: string, state: "done" | "declined") {
	const router = createLinkWaits({ slot: world.slot, now: Date.now, log() {}, locale: () => "en", net: async () => ({ sessions: world.sessions, ps: world.herdr.panes }) as never, post: async () => true, send: async () => ({ ok: true }), caps: () => [], deviceId: () => undefined, selfLabel: () => "here", workspaces: () => ["wA"] });
	await router.act("opened-1", wait, state, "merged as 4d2a1f");
}
const open = { request: "Fix the export button", sender: `link:${DESK}` }, more = { to: "opened-1", message: "and the import one" };

test("through the tools of real runs: a main is opened, gets more from a second run at work, idle and by the same request again, and each message is the main's until that has ended", () => box(async ({ world, x, id, tell, pieceOf, run }) => {
	await run(1, "boss_open_main", open);
	const first = pieceOf("opened-1")!.id;
	assert.deepEqual(tell(), { [id(1)]: ["running", first] }, "opened and the run ended, and no look between");
	await run(2, "tower_reply", more);
	assert.deepEqual(tell(), { [id(1)]: ["running", first], [id(2)]: ["running", first] }, "a main at work");
	assert.deepEqual([openPieces(world.stateDir).length, x.view().rows.map((r) => r.by)], [1, [{ is: "tab", tab: "tabs-main" }]]);
	endWorkOf(world.stateDir, "opened-1", "done", Date.now());
	assert.deepEqual(tell(), { [id(1)]: ["done", first], [id(2)]: ["done", first] });
	await run(3, "tower_reply", more);
	const second = pieceOf("opened-1")!.id;
	assert.notEqual(second, first);
	assert.deepEqual(tell()[id(3)], ["running", second], "an idle main takes it up as new work");
	await run(4, "boss_open_main", open);
	assert.deepEqual(tell()[id(4)], ["running", second], "the same request again opens nothing: its main has it");
	await run(5);
	assert.equal(tell()[id(5)]![0], "done", "a run that came and went by itself");
	assert.deepEqual(Object.values(tell()).map(([is]) => is).sort(), ["done", "done", "done", "running", "running"]);
}));

test("a run that crashes with a message has not done it, and the machine's receipt for its ask is no answer; the next run that has it does it", () => box(async ({ x, id, tell, message, taken, receipts }) => {
	const ask = "c".repeat(32);
	message(1, { awaitsReply: ask, replyExpected: true });
	await (await taken(1)).end();
	await until(() => receipts(ask).length === 1, 5000, "the receipt");
	assert.match(receipts(ask)[0]!, /ended crashed without an answer/);
	x.remote.sink.answered(id(1), receipts(ask)[0]!);
	assert.equal(states(x)[id(1)]![0], "waiting");
	assert.equal(tell()[id(1)]![0], "lost");
	const again = await taken(2);
	assert.deepEqual(tell()[id(1)], ["running", again.piece()!.id]);
	await again.end("nothing to do");
	assert.equal(tell()[id(1)]![0], "done");
}));

test("a run passes a message on and ends without an answer: its receipt does not end what the main does, and a real answer counts until the machine says more", () => box(async ({ x, id, tell, pieceOf, run, message, taken, receipts }) => {
	await run(1, "boss_open_main", open);
	const ask = "c".repeat(32);
	message(2, { awaitsReply: ask, replyExpected: true });
	const r = await taken(2);
	await r.tool("tower_reply", more);
	await r.end("the main has it");
	for (const text of receipts(ask)) x.remote.sink.answered(id(2), text);
	const its = pieceOf("opened-1")!.id;
	assert.deepEqual(tell()[id(2)], ["running", its]);
	x.remote.sink.answered(id(2), "I opened a main, it will report");
	assert.equal(states(x)[id(2)]![0], "done");
	assert.equal(tell()[id(2)]![0], "running", "the machine's word came later");
}));

for (const at of ["work", "rest"] as const) test(`what a run escalates to a main at ${at} goes on with that main; until the main reads it, the open wait says so`, () => box(async ({ world, id, tell, pieceOf, run, message, taken, tower }) => {
	await run(1, "boss_open_main", open);
	if (at === "rest") endWorkOf(world.stateDir, "opened-1", "done", Date.now());
	message(2, { awaitsReply: "c".repeat(32), replyExpected: true }, "[waits on you: merge approval-api !13]\nIt is green.");
	const r = await taken(2);
	await r.tool("ally_escalate", { owner: "main" });
	await r.end("escalated");
	assert.equal(r.piece()!.end!.how, "done", "the run did its part");
	assert.equal(tell()[id(2)]![0], "running", "nobody has it yet, and it is not done");
	const wake = () => tower().sent.find((m) => m.to === "opened-1" && /kind=link_wait /.test(m.text));
	await until(() => wake() !== undefined, 5000, "the main told");
	takeForward(world.stateDir, "opened-1", { from: "sb-tower-wa", text: wake()!.text }, Date.now());
	const its = pieceOf("opened-1")!;
	assert.equal(its.end, undefined);
	assert.deepEqual(its.parts.at(-1)!.origin.ref, id(2));
	assert.deepEqual(tell()[id(2)], ["running", its.id]);
	// The main has a todo of its own, so its piece goes on; it answers the wait as a session does.
	const look = lookOf(world);
	writeCap(capDir(join(world.stateDir, "board")), { v: 1, session: "opened-1", updated: Date.now(), doing: [], ready: [], open: 1 } as never);
	await look();
	assert.deepEqual(tell()[id(2)], ["running", its.id], "a look settles no open wait");
	await answerWait(world, "L1", "done");
	await look();
	assert.equal(pieceOf("opened-1")!.end, undefined, "the main goes on");
	assert.deepEqual(tell()[id(2)], ["done", its.id]);
	assert.equal(tell()[id(1)]![0], at === "work" ? "running" : "done", "what else it has is as it was");
}));

test("a run that ended while an answer of it is under way: looks in between do not end its work, and the answer still counts", () => box(async ({ world, message, taken }) => {
	const ask = "c".repeat(32);
	message(1, { awaitsReply: ask, replyExpected: true });
	const r = await taken(1), look = lookOf(world);
	let sent: (() => void) | undefined;
	world.linkAnswers.set("send", () => (sent ? { ok: true, text: "Sent." } : new Promise((ok) => (sent = () => ok({ ok: true, text: "Sent." })))));
	const answer = r.tool("tower_send", { device: DESK, message: "It is fixed.", inReplyTo: ask }).catch(() => {}); // nobody is left to hear how it went
	await until(() => sent !== undefined, 5000, "the answer on its way");
	const ended = r.end();
	await until(() => readRun(world.slot, "wA", r.rid)?.endedAt !== undefined, 5000, "the run to end");
	await look();
	await look();
	assert.equal(r.piece()!.end, undefined);
	sent!();
	await Promise.all([answer, ended]);
	assert.deepEqual([r.piece()!.end!.how, r.piece()!.parts[0]!.done !== undefined], ["done", true]);
}));

test("a wait that nobody took, declined or expired: the run that passed the message on did not do it", () => box(async ({ world, id, tell, message, taken }) => {
	message(1, { awaitsReply: "c".repeat(32), replyExpected: true }, "[waits on you: merge approval-api !13]\nIt is green.");
	const r = await taken(1);
	await r.tool("ally_escalate", {});
	await r.end("escalated");
	assert.equal(tell()[id(1)]![0], "running");
	const file = join(world.stateDir, "tower", "wA", "linkwaits.json"), was = JSON.parse(readFileSync(file, "utf8"));
	const as = (over: object) => writeFileSync(file, JSON.stringify({ ...was, entries: was.entries.map((e: object) => ({ ...e, ...over })) }));
	as({ since: Date.now() - WAIT_KEEP_MS - MIN });
	assert.equal(tell()[id(1)]![0], "lost", "older than a wait is kept, though its tower is gone and nobody closed it");
	for (const [state, is] of [["done", "done"], ["declined", "lost"], ["expired", "lost"], ["cancelled", "lost"]] as const) {
		as({ state, at: Date.now() });
		assert.equal(tell()[id(1)]![0], is, state);
	}
}));

test("an item that a main at work took for a thing and finished: the thing is done, though the main goes on; one it gave back waits, and one dropped is lost", async () => {
	const x = mac(), [poster, taker] = [w.main(sid(1), { status: "working" }), w.main(sid(2), { status: "working" })], key = poolKey(w.checkout).key;
	sendAs(x, "m1", "m2");
	w.take(taker, { kind: "hand" }, "its own");
	const post = (ref: string) => { w.pass(1000); w.take(poster, { kind: "message", device: DESK, team: A, ref }); const it = postItem(w.stateDir, { project: w.checkout, task: { subject: `for ${ref}` }, by: `session:${poster}`, now: w.now() }); endWorkOf(w.stateDir, poster, "done", w.now()); const got = claimItem(w.stateDir, key, it.id, { by: taker, now: w.now() }); assert.ok("item" in got); return { id: it.id, n: got.n }; };
	const one = post("m1"), two = post("m2"), its = w.piece(taker)!.id;
	w.todos(taker, 1);
	await w.look(1000); // whose the main is
	relay(x);
	assert.deepEqual(states(x), { m1: ["running", its], m2: ["running", its] });
	finishItem(w.stateDir, key, one.id, { n: one.n, now: w.now(), report: { result: "ok" } } as never);
	updateItem(w.stateDir, key, two.id, undefined, ({ claim: _c, ...it }) => ({ ...it, state: "open" }) as never);
	await w.look(MIN);
	relay(x);
	assert.notEqual(w.piece(poster)!.end?.how, "done", "its poster does something else by now, and the item is still for m2");
	assert.deepEqual([states(x).m1, states(x).m2![0], w.piece(taker)!.end], [["done", its], "running", undefined]);
	updateItem(w.stateDir, key, two.id, undefined, (it) => ({ ...it, state: "dropped" }));
	relay(x);
	assert.equal(states(x).m2![0], "lost");
	w.pass(25 * HOUR);
	w.moved(taker);
	assert.deepEqual(machine().list()!.things, [], "what was settled is told for 24 hours, also of a piece that goes on");
});

test("an item left over from a thing that is done takes nothing back when it is dropped, whichever ends last; one of a thing nobody did is lost", async () => {
	const poster = w.main(sid(1), { status: "working" });
	w.todos(poster, 1);
	waitsAre("taken", "taken");
	takeWait(poster, 1);
	const one = posted(poster);
	w.pass(1000);
	waitsAre("done", "taken");
	await w.look(1000);
	assert.deepEqual(is(), { m1: "open" });
	w.pass(1000);
	updateItem(w.stateDir, itemKey(), one, undefined, (it) => ({ ...it, state: "dropped", last: { at: w.now(), outcome: "dropped" } }));
	assert.deepEqual(is(), { m1: "done" });
	takeWait(poster, 2);
	const two = posted(poster);
	waitsAre("done", "declined");
	await w.look(1000);
	w.pass(1000);
	updateItem(w.stateDir, itemKey(), two, undefined, (it) => ({ ...it, state: "dropped", last: { at: w.now(), outcome: "dropped" } }));
	assert.deepEqual(is(), { m1: "done", m2: "lost" });
});

test("an item that carried the whole request is lost when it is dropped, though its poster's piece ended quietly", () => {
	const poster = w.main(sid(1), { status: "working" });
	w.take(poster, { kind: "message", device: DESK, team: A, ref: "m1" });
	const it = posted(poster);
	endWorkOf(w.stateDir, poster, "done", w.now());
	w.pass(1000);
	updateItem(w.stateDir, itemKey(), it, undefined, (x) => ({ ...x, state: "dropped", last: { at: w.now(), outcome: "dropped" } }));
	assert.deepEqual(is(), { m1: "lost" });
});

test("a thing that ended, of work of two teams taken up again, is a number in the other team's envelope, without its sender and its title", async () => {
	const a = w.main(sid(1), { status: "working" }), dir = join(w.stateDir, "tower", "wA"), at = w.now();
	mkdirSync(dir, { recursive: true });
	const ledger = (state: string) => writeFileSync(join(dir, "linkwaits.json"), JSON.stringify({ v: 1, next: 3, entries: [[DESK, A, "taken"], [LIN, B, state]].map(([device, team, state], i) => ({ n: i + 1, dir: "in", kind: "wait", device, team, wait: `m${i + 1}`, since: at, at: w.now(), state })) }));
	ledger("taken");
	const take = (n: number, device: string, team: string, title: string) => takeWork(w.stateDir, { owner: { kind: "session", id: a }, part: { origin: { kind: "message", device, team, ref: `m${n}` }, wait: `tower/wA#${n}`, title }, now: w.now() });
	take(1, DESK, A, "alpha's");
	take(2, LIN, B, "secret of beta");
	endWorkOf(w.stateDir, a, "done", w.now());
	w.pass(1000);
	adoptWork(w.stateDir, a, a, w.now());
	w.todos(a, 1);
	w.pass(1000);
	ledger("done");
	await w.minutes(1);
	const p = w.piece(a)!, l = machine().list(A)!;
	assert.deepEqual(p.parts.map((x) => [x.origin.ref, x.origin.team, x.title, x.done !== undefined]), [[undefined, undefined, "secret of beta", false], ["m2", B, undefined, true]]);
	const now = l.rows.find((r) => r.id === p.id)!;
	assert.deepEqual([now.parts.length, now.partsMore], [1, 1]);
	assert.doesNotMatch(JSON.stringify(now), new RegExp(`secret|${LIN}|"m2"`));
});

test("a job that ended well did the thing, also when an item it had posted is dropped later", () => {
	takeWork(w.stateDir, { owner: { kind: "job", id: "wr-1" }, part: { origin: { kind: "job", device: DESK, team: A, ref: "m1" } }, now: w.now() });
	const it = postItem(w.stateDir, { project: w.checkout, task: { subject: "What it left" }, by: "session:wr-1", now: w.now() }).id;
	endWorkOf(w.stateDir, "wr-1", "done", w.now());
	w.pass(1000);
	updateItem(w.stateDir, itemKey(), it, undefined, (x) => ({ ...x, state: "dropped", last: { at: w.now(), outcome: "dropped" } }));
	assert.deepEqual(is(), { m1: "done" });
});

test("a standing item serves what its poster served in its first round only; the later ones keep the team", async () => {
	const [poster, taker] = [w.main(sid(1), { status: "working" }), w.main(sid(2), { status: "working" })];
	w.todos(poster, 1);
	waitsAre("taken");
	takeWait(poster, 1);
	const it = posted(poster, { every: HOUR });
	const round = () => { const n = claimed(it, taker), origin = w.piece(taker)!.parts.at(-1)!.origin; finishItem(w.stateDir, itemKey(), it, { n, now: w.now() }); return origin; };
	assert.equal(round().ref, "m1");
	w.pass(HOUR + 1000);
	await w.look(1000); // the look settles the round
	const later = round();
	assert.deepEqual([later.kind, later.ref, later.team], ["unknown", undefined, A]);
});

/** The waits of the workspace `wA` here, as its ledger has them: `m1` is wait 1, and so on. */
function waitsAre(...states: string[]) {
	mkdirSync(join(w.stateDir, "tower", "wA"), { recursive: true });
	writeFileSync(join(w.stateDir, "tower", "wA", "linkwaits.json"), JSON.stringify({ v: 1, next: 50, entries: states.map((state, i) => ({ n: i + 1, dir: "in", kind: "wait", device: DESK, team: A, wait: `m${i + 1}`, what: "a wait", since: w.now(), at: w.now(), state })) }));
}
const takeWait = (id: string, n: number) => takeWork(w.stateDir, { owner: { kind: "session", id }, part: { origin: { kind: "message", device: DESK, team: A, ref: `m${n}` }, title: `wait ${n}`, wait: `tower/wA#${n}` }, now: w.now() })!;
const posted = (by: string, over: object = {}) => postItem(w.stateDir, { project: w.checkout, task: { subject: "The other half" }, by: `session:${by}`, now: w.now(), ...over }).id;
const itemKey = () => poolKey(w.checkout).key;
const claimed = (id: string, by: string) => { const got = claimItem(w.stateDir, itemKey(), id, { by, now: w.now() }); assert.ok("item" in got, JSON.stringify(got)); return got.n; };
const is = (l = machine().list()!) => Object.fromEntries(l.things.map((t) => [t.id, t.is]));

test("an item is for what its poster served when it posted it, and for nothing it finished before or took since, also when the poster takes it itself", async () => {
	const [poster, taker] = [w.main(sid(1), { status: "working" }), w.main(sid(2), { status: "working" })];
	w.todos(poster, 1);
	waitsAre("taken");
	takeWait(poster, 1);
	const one = posted(poster);
	w.pass(1000);
	waitsAre("done", "taken");
	takeWait(poster, 2);
	w.pass(1000);
	const two = posted(poster), own = posted(poster); // m1 was answered, and no look has seen it
	await w.look(1000);
	assert.deepEqual(is(), { m1: "open", m2: "open" });
	waitsAre("done", "done", "taken");
	takeWait(poster, 3);
	claimed(own, poster);
	assert.equal(w.piece(poster)!.parts.at(-1)!.origin.ref, "m2", "what it posted for m2 it takes for m2");
	finishItem(w.stateDir, itemKey(), two, { n: claimed(two, taker), now: w.now() });
	assert.equal(w.piece(taker)!.parts.at(-1)!.origin.ref, "m2");
	finishItem(w.stateDir, itemKey(), own, { n: 1, now: w.now() });
	waitsAre("done", "done", "done");
	await w.look(MIN);
	assert.deepEqual(is(), { m1: "open", m2: "done", m3: "done" }, "its first item still waits");
	claimed(one, taker);
	assert.deepEqual(w.piece(taker)!.parts.at(-1)!.origin, { kind: "message", device: DESK, team: A, ref: "m1", parent: w.piece(poster)!.id });
});

test("what a main posts of its own, or once all it had is finished, holds nothing open that it takes later; its team stays with it", async () => {
	const poster = w.main(sid(1), { status: "working" });
	w.todos(poster, 1);
	w.take(poster, { kind: "self" }, "its own round");
	posted(poster);
	waitsAre("taken");
	takeWait(poster, 1);
	await w.look(1000);
	assert.deepEqual(is(), { m1: "open" });
	waitsAre("done");
	await w.look(MIN);
	assert.deepEqual(is(), { m1: "done" });
	const other = w.main(sid(2), { status: "working" }), taker = w.main(sid(3), { status: "working" });
	takeWait(other, 1);
	claimed(posted(other), taker);
	assert.deepEqual(w.piece(taker)!.parts[0]!.origin, { kind: "unknown", team: A, parent: w.piece(other)!.id });
});

test("a wait that a main raised is for what the main served then", async () => {
	const main = w.main(sid(1), { status: "working" });
	w.todos(main, 1);
	waitsAre("taken");
	takeWait(main, 1);
	const router = createLinkWaits({ slot: w.slot, now: w.now, log() {}, locale: () => "en", net: async () => ({ sessions: w.sessions, ps: w.panes }) as never, post: async () => true, send: async () => ({ ok: true }), caps: () => [], deviceId: () => undefined, selfLabel: () => "here", workspaces: () => ["wA"] });
	router.sent("wA", { wait: "e".repeat(32), device: LIN, team: A, label: "lin", short: LIN.slice(0, 6), raiser: { id: main, name: "main" }, owner: "", what: "a review", plain: false });
	const file = join(w.stateDir, "tower", "wA", "linkwaits.json"), set = (n: number, state: string) => { const l = JSON.parse(readFileSync(file, "utf8")); writeFileSync(file, JSON.stringify({ ...l, entries: [...l.entries.filter((e: { n: number }) => e.n !== n), { n, dir: "in", kind: "wait", device: DESK, team: A, wait: `m${n}`, what: "a wait", since: w.now(), at: w.now(), state }] })); };
	w.pass(1000);
	set(1, "done");
	set(2, "taken");
	takeWait(main, 2);
	set(2, "done");
	await w.look(MIN);
	assert.deepEqual(is(), { m1: "open", m2: "done" });
	const l = JSON.parse(readFileSync(file, "utf8"));
	writeFileSync(file, JSON.stringify({ ...l, entries: l.entries.map((e: { dir: string }) => (e.dir === "out" ? { ...e, state: "done" } : e)) }));
	assert.deepEqual(is(), { m1: "done", m2: "done" });
	assert.ok(!JSON.stringify(router.view({ workspaces: ["wA"] })).includes(DESK), "who it is for is in no list of waits");
});

test("an item outlives its poster's piece on the disk; one that names nobody shows nothing, and is no part of what its poster does today", async () => {
	const poster = w.main(sid(1), { status: "working" }), taker = w.main(sid(2), { status: "working" });
	const first = w.take(poster, { kind: "message", device: DESK, team: A, ref: "m1" }), one = posted(poster), old = posted(poster);
	endWorkOf(w.stateDir, poster, "done", w.now());
	unlinkSync(join(w.stateDir, "work", `${first.id}.json`)); // as after its 7 days
	const file = sideFile(poolDir(w.stateDir, itemKey()), old), { work: _w, ...side } = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
	writeFileSync(file, JSON.stringify(side)); // as an sb of before this wrote it
	w.pass(HOUR);
	w.take(poster, { kind: "message", device: DESK, team: A, ref: "m9" });
	w.pass(1000);
	endWorkOf(w.stateDir, poster, "done", w.now());
	assert.deepEqual(is(), { m1: "open", m9: "done" });
	updateItem(w.stateDir, itemKey(), one, undefined, (it) => ({ ...it, state: "dropped" }));
	assert.deepEqual(is(), { m1: "lost", m9: "done" }, "nobody claimed it, and it was not done");
	claimed(old, taker);
	assert.deepEqual(w.piece(taker)!.parts[0]!.origin, { kind: "unknown" });
});

test("a round of a standing item that ended well is done, another main's or its poster's own; one given back is not", async () => {
	const [poster, taker] = [w.main(sid(1), { status: "working" }), w.main(sid(2), { status: "working" })];
	const round = async (ref: string, by: string, end: (it: string, n: number) => void) => {
		w.take(poster, { kind: "message", device: DESK, team: A, ref });
		const it = posted(poster, { every: HOUR }), n = claimed(it, by);
		if (by !== poster) endWorkOf(w.stateDir, poster, "done", w.now());
		w.pass(1000);
		assert.equal(is()[ref], "open");
		end(it, n);
		await w.look(MIN);
		endWorkOf(w.stateDir, by, "done", w.now());
		return is()[ref];
	};
	const done = (it: string, n: number) => void finishItem(w.stateDir, itemKey(), it, { n, now: w.now() });
	assert.equal(await round("m1", taker, done), "done");
	assert.equal(await round("m2", poster, done), "done");
	assert.equal(await round("m3", taker, (it, n) => void returnItem(w.stateDir, itemKey(), it, { n, now: w.now(), why: "cannot" })), "lost");
});

test("a ledger that cannot be read for a while changes nothing that was known of its waits", async () => {
	const run = runOwner("wA", "0000000000000001"), file = join(w.stateDir, "tower", "wA", "linkwaits.json"), m = machine();
	takeWork(w.stateDir, { owner: { kind: "run", id: run }, part: { origin: { kind: "message", device: DESK, team: A, ref: "m1" } }, now: w.now() });
	waitsAre("told");
	const l = JSON.parse(readFileSync(file, "utf8"));
	writeFileSync(file, JSON.stringify({ ...l, entries: [{ ...l.entries[0], work: { kind: "message", device: DESK, team: A, ref: "m1" } }] }));
	endWorkOf(w.stateDir, run, "done", w.now());
	assert.deepEqual(is(m.list()), { m1: "open" });
	writeFileSync(file, "{");
	assert.deepEqual(is(m.list()), { m1: "open" }, "not whole");
	chmodSync(join(w.stateDir, "tower"), 0);
	try { assert.deepEqual(is(m.list()), { m1: "open" }, "its folder cannot be read"); } finally { chmodSync(join(w.stateDir, "tower"), 0o700); }
});

test("a list costs what changed: the second reads no file again, and its looks at files do not grow with items times pieces", async () => {
	const key = poolKey(w.checkout).key, N = 50;
	for (let i = 0; i < N; i++) {
		w.take(sid(i), { kind: "message", device: DESK, team: A, ref: `m${i}` });
		postItem(w.stateDir, { project: w.checkout, task: { subject: `item ${i}` }, by: `session:${sid(i)}`, now: w.now() });
		endWorkOf(w.stateDir, sid(i), "done", w.now());
	}
	mkdirSync(join(w.stateDir, "tower", "wA"), { recursive: true });
	writeFileSync(join(w.stateDir, "tower", "wA", "linkwaits.json"), JSON.stringify({ v: 1, next: 1, entries: [] }));
	const m = machine(), calls = { read: 0, stat: 0 }, was = { readFileSync: fs.readFileSync, statSync: fs.statSync };
	const count = async (teams = [A, B]) => {
		calls.read = calls.stat = 0;
		Object.assign(fs, { readFileSync: (...a: unknown[]) => (calls.read++, (was.readFileSync as (...x: unknown[]) => unknown)(...a)), statSync: (...a: unknown[]) => (calls.stat++, (was.statSync as (...x: unknown[]) => unknown)(...a)) });
		syncBuiltinESMExports();
		const got: (WorkList | undefined)[] = [];
		try { await new UnitReporter({ controllers: () => teams.map((team) => ({ team, device: DESK })), units: async () => [], report: () => "", caps: () => [WORK_CAP], work: (t, _d, pass) => { const l = m.list(t, pass); got.push(l); return l; }, status: async () => {}, notice: async () => {}, now: w.now, log: () => {} }).tick(); } finally { Object.assign(fs, was); syncBuiltinESMExports(); }
		return { ...calls, open: got.map((l) => l!.things.filter((t) => t.is === "open").length) };
	};
	const first = await count(), second = await count(), single = await count([A]);

	assert.deepEqual([first.open, second.open], [[N, N], [N, N]]);
	assert.equal(second.read, 0);
	assert.ok(second.stat <= 4 * N + 20, `${second.stat} stats`);
	assert.equal(second.stat, single.stat, "one reading for every team of a pass");
	endWorkOf(w.stateDir, sid(0), "done", w.now());
	const it = readItems(w.stateDir, key)[0]!;
	updateItem(w.stateDir, key, it.id, undefined, (y) => ({ ...y, state: "dropped" }));
	const third = await count();
	assert.deepEqual(third.open, [N - 1, N - 1], "a change is seen");
	assert.ok(third.read <= 3, `${third.read} reads for one changed item`);
});

test("an answer to a main's own question changes nothing in its piece, and what the run that heard it opens is known to serve the same thing", () => box(async ({ world, x, id, tell, pieceOf, run, taken, tower }) => {
	await run(1, "boss_open_main", open);
	const was = pieceOf("opened-1")!, row = tell() && x.view().rows.map((r) => [r.by, r.group]);
	tower().incoming({ id: "opened-1", name: "main" }, { id: "q1", content: { text: "which branch?" } } as never);
	const r = await taken(2);
	await r.tool("tower_reply", { to: "opened-1", message: "main" });
	assert.deepEqual(pieceOf("opened-1")!.parts, was.parts);
	assert.deepEqual([tell()[id(1)], x.view().rows.filter((v) => v.id === was.id).map((v) => [v.by, v.group])], [["running", was.id], row]);
	assert.deepEqual(r.piece()!.parts.map((p) => [p.origin.ref, p.origin.parent]), [[id(1), was.id]]);
	await r.end("answered");
	assert.deepEqual(tell()[id(1)], ["running", was.id]);
	endWorkOf(world.stateDir, "opened-1", "lost", Date.now());
	assert.equal(tell()[id(1)]![0], "lost", "the run that answered it did not do its work");
}));

test("an item outlives the piece of the main that posted it: it is open while nobody has it, and its taker's work names the thing and the team", async () => {
	const x = mac(), [poster, taker] = [w.main(sid(1), { status: "working" }), w.main(sid(2), { status: "working" })];
	sendAs(x, "m1");
	w.take(poster, { kind: "message", device: DESK, team: A, ref: "m1" });
	const it = postItem(w.stateDir, { project: w.checkout, task: { subject: "The second half" }, by: `session:${poster}`, now: w.now() });
	endWorkOf(w.stateDir, poster, "done", w.now());
	relay(x);
	assert.equal(states(x).m1![0], "running", "the other half waits in the pool");
	assert.ok("item" in claimItem(w.stateDir, poolKey(w.checkout).key, it.id, { by: taker, now: w.now() }));
	const its = w.piece(taker)!;
	assert.deepEqual([its.parts[0]!.origin.ref, its.parts[0]!.origin.team], ["m1", A]);
	relay(x);
	assert.deepEqual(states(x).m1, ["running", its.id]);
});

test("work of several of this Mac's tabs, or some that no id names, has no tab", () => {
	const x = mac(), by = (things: WireThing[], origin: Record<string, unknown> = { several: true }) => { w.pass(5000); x.tell(readWork(writeWork(now([row(1, { parts: [{ title: "w", by: { kind: "message", device: DESK, ...origin } }] })], { things })))); return x.view().rows[0]!.by; };
	sendAs(x, "m1", "m2");
	x.remote.note({ id: "m3", kind: "message", title: "m3", tab: "docs-main", team: A, device: BOX, at: w.now() });
	const [m1, m2] = [thing("m1", "open", 1), thing("m2", "open", 1)];
	assert.deepEqual(by([m1, m2]), { is: "tab", tab: "tabs-main" });
	for (const [things, origin] of [[[m1, m2, thing("m3", "open", 1)]], [[m1, thing("unheard", "open", 1)]], [[]], [[thing("m1", "open")]], [[m1], {}], [[m1], { kind: "operate" }]] as [WireThing[], Record<string, unknown>?][]) assert.notEqual(by(things, origin).is, "tab", JSON.stringify([things, origin]));
	const [a, b] = [w.main(sid(1)), w.main(sid(2))], give = (ref: string) => takeWork(w.stateDir, { owner: { kind: "session", id: a }, part: { origin: { kind: "message", device: DESK, team: A, ref } }, now: w.now() });
	give("m1");
	give("m3");
	passWork(w.stateDir, { from: a, to: b, now: w.now() + 1 });
	w.take(w.main(sid(3)), { kind: "message", device: DESK, team: A, ref: "m3" });
	changePiece(w.stateDir, w.piece(sid(3))!.id, (p) => ({ ...p, at: p.at + 5 }));
	assert.deepEqual(machine().list()!.rows.flatMap((r) => r.parts.map((p) => p.by.several)).filter(Boolean), [], "nor does the machine say so when another piece is named for one of them");
});

test("a thing in a piece the Mac may not see is running, and then what that piece became; one in another team's piece as well, though only that team is heard", () => {
	for (const admin of [[A], [A, B]]) for (const teams of [[A, B], [B], [A]]) {
		const x = mac(), [a, c, d] = [1, 2, 3].map((n) => w.main(sid(n))) as [string, string, string], m = machine({ admin }), its = (id: string) => (admin.length > 1 ? w.piece(id)!.id : undefined);
		sendAs(x, "m1", "m2");
		w.take(a, { kind: "message", device: LIN, team: B, ref: "l1" }, "beta's");
		takeWork(w.stateDir, { owner: { kind: "session", id: a }, part: { origin: { kind: "message", device: DESK, team: A, ref: "m1" }, title: "alpha's" }, now: w.now() });
		w.take(c, { kind: "message", device: LIN, team: B, ref: "l2" }, "beta's second");
		w.take(d, { kind: "message", device: DESK, team: A, ref: "m2" }, "alpha's second");
		relay(x, m, teams);
		assert.deepEqual(states(x), { m1: ["running", its(a)], m2: ["running", w.piece(d)!.id] });
		markHandedOver(w.stateDir, w.fileOf(c), { at: w.now(), to: d });
		for (let i = 0; i < 4; i++) relay(x, m, teams);
		assert.deepEqual(states(x), { m1: ["running", its(a)], m2: ["running", its(c)] }, "one that goes into a piece its main was handed is not over");
		endWorkOf(w.stateDir, a, "done", w.now());
		endWorkOf(w.stateDir, d, "lost", w.now());
		relay(x, m, teams);
		assert.deepEqual(states(x), { m1: ["done", its(a)], m2: ["lost", its(c)] });
		assert.doesNotMatch(JSON.stringify(x.view()), /"l1"|"l2"/);
	}
});

test("one team that went silent, with a list or without one, holds nothing up: the newest list says it", () => {
	for (const silent of [false, true]) {
		const x = mac();
		sendAs(x, "m1", "m2");
		if (silent) x.tell(now([doing(1, "m1")]), B);
		w.pass(5000);
		x.tell(now([doing(1, "m1"), doing(2, "m2")]));
		assert.deepEqual(Object.values(states(x)).map(([s]) => s), ["running", "running"]);
		w.pass(5000);
		x.tell(now([], over(2, "done", "m2")));
		assert.deepEqual(Object.fromEntries(Object.entries(states(x)).map(([id, [s]]) => [id, s])), { m1: "ended", m2: "done" });
	}
});

test("a thing is what the machine says of it alone: no row or ended row changes it, and no word on it leaves it as it was", () => {
	const x = mac(), state = () => x.view().sent[0]!.state, tell = (over: Partial<WorkList>) => { w.pass(5000); x.tell(listOf([doing(1, "m1")], { at: w.now(), ...over })); return state(); };
	sendAs(x, "m1");
	assert.equal(tell({}), "waiting");
	assert.equal(tell({ things: [thing("m1", "open", 1)] }), "running");
	assert.equal(tell({ rows: [], ended: over(1, "done").ended, thingsMore: 1 }), "running", "it may be the one that was left out");
	assert.equal(tell({ rows: [], more: 3, hidden: 2 }), "ended", "nothing was: what rows there are says nothing");
	assert.equal(tell({ things: [thing("m1", "done")] }), "done");
	assert.equal(tell({ rows: [] }), "done");
	assert.equal(tell({ things: [thing("m1", "open", 1)] }), "running", "taken up again, as a closed main's work that another adopts");
	assert.equal(tell({ things: [thing("m1", "done", 1)] }), "done");
	assert.equal(tell({ things: [thing("m1", "open", 1)] }), "done", "but not by the piece that ended");
	x.remote.note({ id: "m2", kind: "message", title: "m2", team: A, device: BOX, at: w.now() });
	x.remote.sink.answered("m2", "it is done");
	assert.equal(state(), "done");
	assert.equal(tell({}), "done", "an answer counts until the machine says otherwise");
	assert.equal(tell({ things: [thing("m2", "open", 2)] }), "running");
	x.remote.sink.answered("m2", "really done");
	assert.equal(tell({ things: [thing("m2", "lost", 2)] }), "lost");
});

test("a machine whose clock is set back is heard still, and an older word of another team does not come before the newer", () => {
	const x = mac(), back = 2 * HOUR;
	sendAs(x, "m1");
	const open = now([doing(1, "m1")]);
	x.tell(open);
	x.tell(open, B);
	assert.equal(states(x).m1![0], "running");
	for (let i = 0; i < 2; i++) { w.pass(15_000); const at = w.now() - back; x.tell({ ...now([], over(1, "done", "m1")), at, things: [thing("m1", "done", 1, at)] }); }
	assert.equal(states(x).m1![0], "done", "beta's list has the later time by the machine's old clock");
});

test("an older list alone does not end what began after it", () => {
	const x = mac();
	x.tell(now([]), B);
	w.pass(MIN);
	sendAs(x, "m1");
	x.tell(now([doing(1, "m1")]));
	x.m.gone.add(A);
	x.remote.tick(); // alpha's list goes with the team
	assert.equal(states(x).m1![0], "running");
});

test("what this Mac did with a thing stays in its record, however often a machine changes its word", () => {
	const x = mac(), sent = createSentRecord({ stateDir: x.stateDir, now: w.now, changed: () => {} }), note = () => sent.note({ id: "p_1", kind: "item", title: "one", team: A, device: BOX, at: w.now() }), states = () => sent.view(BOX, "p_1")!.states.map((s) => s.state);
	note();
	sent.mark(BOX, "p_1", "back", w.now(), { refused: true });
	note();
	for (let i = 0; i < 20; i++) for (const state of ["running", "lost"] as const) { w.pass(5000); sent.mark(BOX, "p_1", state, w.now(), { told: true, piece: row(i).id }); }
	assert.deepEqual([states().slice(0, 3), states().length, states().at(-1)], [["waiting", "back", "waiting"], 20, "lost"]);
	for (let i = 0; i < 15; i++) { sent.mark(BOX, "p_1", "back", w.now()); note(); }
	assert.deepEqual([states().length, states()[0], states().at(-1), states().includes("lost")], [20, "waiting", "waiting", false], "its own steps are cut only when there is nothing else");
});

test("unfinished things fill the page's rows, but the newest finished ones keep a few places", () => {
	const x = mac(), send = (id: string) => { w.pass(1000); x.remote.note({ id, kind: "message", title: id, team: A, device: BOX, at: w.now() }); };
	for (let i = 0; i < 12; i++) { send(`d${i}`); x.remote.sink.answered(`d${i}`, "done"); }
	for (let i = 0; i < 60; i++) send(`m${i}`);
	const v = x.view(), done = v.sent.filter((s) => s.state === "done").map((s) => s.id);
	assert.deepEqual([v.sent.length, v.sentMore, done], [70, 2, Array.from({ length: 10 }, (_, i) => `d${11 - i}`)]);
});

test("a machine that says another thing in each list: work that broke off goes on only as another piece, a record keeps 20 states, and few records change in a while", () => {
	const x = mac(), send = (id: string) => x.remote.note({ id, kind: "message", title: id, team: A, device: BOX, at: w.now() });
	const states = (id: string) => (x.remote.sent(BOX, id).body as { states: { state: string }[] }).states.map((s) => s.state);
	send("m1");
	for (let i = 0; i < 20; i++) { w.pass(5000); x.tell(i % 2 ? now([], over(1, "lost", "m1")) : now([doing(1, "m1")])); }
	assert.deepEqual(states("m1"), ["waiting", "running", "lost"], "the same piece does not come back to life");
	for (let i = 2; i < 202; i++) { w.pass(5000); x.tell(i % 2 ? now([], over(i - 1, "lost", "m1")) : now([doing(i, "m1")])); }
	assert.deepEqual([states("m1").length, states("m1")[0]], [20, "waiting"]);
	assert.ok(statSync(join(x.stateDir, "remote", BOX, "sent", "m1.json")).size < 4096);
	const y = mac(), ids = Array.from({ length: 150 }, (_, i) => `s${i}`), running = () => y.view().sent.filter((s) => s.state === "running").length;
	for (const id of ids) y.remote.note({ id, kind: "message", title: id, team: A, device: BOX, at: w.now() });
	y.tell(now([doing(1, ...ids)]));
	assert.equal(running(), 100, "a hundred at once");
	w.pass(5000);
	assert.equal(running(), 110, "and two a second after that");
	w.pass(MIN);
	assert.equal(running(), 150);
});

test("a list written before the answer came, or as it came, does not take it back; a list that is some milliseconds later than the last is not new; a `done` of an earlier build may still change", () => {
	const x = mac(), old = { ...now([doing(1, "m1")]), at: w.now() + 1000 };
	sendAs(x, "m1");
	x.tell(now([]));
	w.pass(5000);
	x.remote.sink.answered("m1", "done");
	x.tell(old);
	assert.equal(states(x).m1![0], "done");
	const tie = mac();
	sendAs(tie, "m1");
	tie.tell(now([]));
	w.pass(5000);
	tie.remote.sink.answered("m1", "done");
	tie.tell(now([doing(1, "m1")]));
	assert.equal(states(tie).m1![0], "done", "one written in the same millisecond may not have seen it");
	const y = mac(), rev = () => y.remote.count()?.rev, one = (late: number) => { w.pass(MIN); y.tell(listOf([row(1)], { at: w.now() - late })); return rev(); };
	one(300);
	const seen = one(300);
	assert.deepEqual([one(20), one(900), one(150)], [seen, seen, seen]);
	const z = mac(), file = join(z.stateDir, "remote", BOX, "sent", "m1.json");
	sendAs(z, "m1");
	const rec = JSON.parse(readFileSync(file, "utf8"));
	writeFileSync(file, JSON.stringify({ ...rec, states: [...rec.states, { state: "done", at: w.now(), piece: row(1).id }] }));
	z.restart();
	w.pass(5000);
	z.tell(now([doing(2, "m1")]));
	assert.equal(states(z).m1![0], "running");
});

test("lists that come faster than every 2 seconds are not each taken: the newest of them is, when the time has come", () => {
	const x = mac(), shown = () => x.view().rows.length;
	x.tell(now([row(1)]));
	x.tell(now([row(1), row(2)]));
	x.tell(now([row(1), row(2), row(3)]));
	assert.equal(shown(), 1);
	w.pass(2000);
	assert.equal(shown(), 3);
});

test("a thing whose piece ended while this Mac was away for days is ended, and not called done; only a list that leaves out nothing it sent says so", () => {
	const x = mac(), state = () => x.view().sent[0]!.state;
	sendAs(x, "m1");
	x.tell(now([doing(1, "m1")]));
	assert.equal(state(), "running");
	w.pass(3 * DAY);
	x.restart();
	assert.equal(state(), "running");
	x.tell(now([], { thingsMore: 1 }));
	assert.equal(state(), "running", "it may be the one that is only counted");
	w.pass(MIN);
	x.tell(now([], { more: 1, hidden: 1 }));
	assert.equal(state(), "ended");
	assert.equal(x.view().sent[0]!.piece, undefined);
	w.pass(MIN);
	x.tell(now([doing(2, "m1")]));
	assert.equal(state(), "running", "a list that names it knows better");
});

test("what asks for no work there is listed once a piece names it, a wait by the wait's own id; what nobody will say more of goes after 90 days", () => {
	const x = mac(), send = (id: string, over: { wait?: string; quiet?: true } = {}) => x.remote.sink.sending({ id, team: A, device: BOX, text: `[straw net] ${id}`, tab: "docs-main", at: w.now(), ...over }), sent = () => x.view().sent.map((s) => [s.id, s.state]);
	send("answer", { quiet: true });
	send("wait", { wait: "w".repeat(32), quiet: true });
	send("message");
	assert.deepEqual(sent(), [["message", "waiting"]]);
	x.tell(now([doing(1, "w".repeat(32))]));
	assert.deepEqual(sent().sort(), [["message", "waiting"], ["wait", "running"]]);
	assert.deepEqual(x.view().rows[0]!.by, { is: "tab", tab: "docs-main" });
	w.pass(91 * DAY);
	x.remote.tick();
	assert.deepEqual(readdirSync(join(x.stateDir, "remote", BOX, "sent")), ["wait.json"], "work that a list named may run on");
});

test("ended pieces that a machine makes up push out nothing this computer noted, in the log and on the page", () => {
	const x = mac(), title = "工".repeat(100), file = join(x.stateDir, "remote", BOX, "events.jsonl");
	x.remote.note({ id: "m1", kind: "message", title: "mine", team: A, device: BOX, at: w.now() });
	x.remote.visited(BOX);
	x.tell(now([]));
	for (let i = 0; i < 40; i++) {
		w.pass(5000);
		x.tell(now([], { ended: Array.from({ length: 100 }, (_, n) => ({ ...over((i % 2) * 100 + n, "done").ended[0]!, title })) }));
	}
	const mine = (es: { what: string }[]) => es.map((e) => e.what).filter((e) => e === "sent" || e === "visit").sort();
	assert.ok(statSync(file).size <= 1024 * 1024);
	assert.ok(readEvents(x.stateDir, BOX).length > 500, "what it says is kept too, as far as there is room");
	assert.deepEqual([mine(readEvents(x.stateDir, BOX)), mine(x.view().events), x.view().events.length], [["sent", "visit"], ["sent", "visit"], 30]);
});

test("a clock that is steadily two minutes slow does not make the machine come and go; a list that comes again soon is not new either", () => {
	for (const first of [0, 115_000]) {
		const x = mac(), reach = new Set<string>(), tell = (slow: number) => x.tell(listOf([], { at: w.now() - slow }));
		tell(first);
		for (let i = 0; i < 30; i++) {
			for (let s = 0; s < 70; s += 14) { w.pass(14_000); x.remote.tick(); reach.add(x.view().reach); }
			tell(115_000 + (i % 3) * 1000);
		}
		assert.deepEqual([[...reach], readEvents(x.stateDir, BOX)], [["online"], []], `the first list ${first / 1000} s late`);
	}
	const y = mac(), last = now([row(1)]);
	y.tell(last);
	w.pass(100_000);
	y.tell(last);
	w.pass(100_000);
	assert.equal(y.view().reach, "lost");
});

test("a machine lost and back is one event each, and a visit through a terminal view one line without the keys", () => {
	const x = mac(), what = () => readEvents(x.stateDir, BOX).map((e) => e.what);
	x.tell(now([]));
	x.remote.tick();
	w.pass(5 * MIN);
	x.m.machines[0]!.teams.forEach((t) => (t.up = w.now() - MIN));
	x.remote.tick();
	assert.deepEqual(what(), [], "a Mac that has just woken up lost nothing");
	x.m.machines[0]!.teams.forEach((t) => (t.up = w.now() - 10 * MIN));
	x.remote.tick();
	x.remote.tick();
	x.tell(now([]));
	x.remote.tick();
	assert.deepEqual(what(), ["gone", "reached"]);
	x.remote.visited(BOX);
	x.remote.visited(BOX);
	assert.deepEqual(readEvents(x.stateDir, BOX).at(-1), { at: w.now(), what: "visit", by: { is: "view" } });
	assert.equal(what().length, 3);
});

// ---- Both ends, over a relay -----------------------------------------------------------------------------------------------------------------------------

const entries: RosterEntry[] = (() => {
	const log: RosterEntry[] = [createEntry({ team: TEAM, founder: alice, label: LABELS.alice, teamKey: teamKey(1), ...det("create") })];
	log.push(addEntry({ state: view(log), signer: alice, record: dave, label: LABELS.dave, attended: false, ...det("add-dave") }));
	return log;
})();
function peer(relay: FakeRelay, who: "alice" | "dave", remote?: RemoteSink) {
	const dir = join(w.root, who, "link"), project = join(w.root, `${who}-project`), store = new LinkStore(dir, { alive: () => true });
	mkdirSync(project, { recursive: true });
	store.ensure();
	writeDevice(store, DEVICES[who], LABELS[who]);
	writeTeam(store, entries, DEVICES[who]);
	const holder = new LinkHolder({
		runsOn: () => true, store, isHolder: () => true, attended: () => who === "alice", net: async () => netOf([[`tower-${who}`, `w-${who}`, `label-${who}`, project]]), relay: clientFor(relay),
		config: () => ({ teams: new Map([[TEAM_HEX, { project, share: "status" as const, name: "harbor" }]]), trust: new Map([[alice.id, "dispatch" as const]]), problems: [] }),
		offer: () => {}, notify: () => {}, backoff: () => 5, drainMs: 20, presenceMs: 60_000, postWaitMs: 2000, capsMs: 3600_000, capsMinMs: 5, now: () => Date.now(), ...(remote ? { remote } : {}),
	});
	cleanup.push(() => holder.stop());
	return { holder, store };
}

test("a message is on record under its envelope's id before it goes, the machine names that id, and the page names the tab", async () => {
	const relay = new FakeRelay(), stateDir = join(w.root, "alice");
	relay.addTeam(TEAM, [alice.id, dave.id], entries);
	let a: ReturnType<typeof peer>;
	const link = () => ({ holder: a?.holder }) as never;
	const remote = createRemote({ stateDir, now: Date.now, attended: () => true, self: () => alice.id, machines: () => machinesOf(link()), label: (d) => d.slice(0, 6), member: () => true, mains: () => [], log: () => {} });
	let refuse = false;
	a = peer(relay, "alice", { ...remote.sink, sending: (m) => { if (refuse) throw new Error("disk full"); remote.sink.sending(m); } });
	const d = peer(relay, "dave");
	await Promise.all([a.holder.start(), d.holder.start()]);
	await until(() => a.holder.capsFor(TEAM_HEX, dave.id).length > 0 && d.holder.capsFor(TEAM_HEX, alice.id).includes(WORK_CAP), 3000, "caps on both sides");
	const send = (text: string) => a.holder.send({ fromSession: "tower-alice", device: "ci-box", text, reply: false, tab: "settings-main" });
	assert.ok((await send("Shorter help on the settings page")).ok);
	const id = relay.stored.find((s) => !s.ephemeral)!.id;
	const rec = remote.view().machines[0]!.sent[0]!;
	assert.deepEqual([rec.id, rec.title, rec.tab, rec.state, rec.kind], [id, "Shorter help on the settings page", "settings-main", "waiting", "message"]);
	const at = Date.now(), work = listOf([{ ...row(1), since: at, parts: [{ title: "Shorter help", by: { kind: "message", device: alice.id, ref: id } }] }], { at, things: [{ id, is: "open", at, piece: row(1).id }] });
	await d.holder.sendUnitStatus(TEAM_HEX, alice.id, [], undefined, undefined, work);
	await until(() => remote.view().machines[0]!.list === "full", 3000, "the list on the Mac");
	const m = remote.view().machines[0]!;
	assert.deepEqual([m.rows[0]!.by, m.sent[0]!.state, m.sent[0]!.piece], [{ is: "tab", tab: "settings-main" }, "running", row(1).id]);
	refuse = true;
	const before = relay.stored.filter((s) => !s.ephemeral).length, no = await send("second");
	assert.deepEqual([no.ok, no.ok ? "" : no.error], [false, "The message was not sent: disk full"]);
	assert.equal(relay.stored.filter((s) => !s.ephemeral).length, before, "nothing left this Mac");
	refuse = false;
	const keep = a.store.putOutbox.bind(a.store);
	a.store.putOutbox = () => { throw new Error("no space left"); };
	const unkept = await send("not kept");
	a.store.putOutbox = keep;
	assert.deepEqual([unkept.ok, unkept.ok ? "" : unkept.error, relay.stored.filter((s) => !s.ephemeral).length], [false, "The message was not sent: no space left", before]);
	assert.deepEqual([remote.view().machines[0]!.sent.length, readEvents(stateDir, BOX).filter((e) => e.what === "sent").length], [1, 1], "nor is it shown as sent");
	assert.ok((await send("third")).ok, "and the next one goes");
});

test("the reads of the page: this computer's and its paired phones', never an operate session's; a file with a made-up list is read as untrusted", async () => {
	assert.deepEqual([verdictOf("GET", ["machines"]), verdictOf("GET", ["machines", BOX, "sent", "m1"]), verdictOf("POST", ["machines", BOX, "stop"])], ["refused", "refused", "refused"]);
	const x = mac();
	mkdirSync(join(x.stateDir, "remote", BOX), { recursive: true });
	writeFileSync(join(x.stateDir, "remote", BOX, `list-${A}.json`), JSON.stringify({ v: 1, at: w.now(), skew: 0, last: 0, own: w.now(), list: { ...listOf([row(1), { ...row(2), id: "x" }]) } }));
	writeFileSync(join(x.stateDir, "remote", BOX, `list-${B}.json`), "{");
	assert.deepEqual([x.view().rows.length, x.view().more], [1, 1]);
});

test("the page's reads over HTTP: the list, one sent thing, and nothing to do there", async () => {
	const x = mac();
	x.remote.note({ id: "m1", kind: "message", title: "one", tab: "tabs-main", team: A, device: BOX, at: w.now() });
	x.tell(now([row(1)]));
	const gui = await startGui({ read: async () => ({ bases: [] }), machines: x.remote, dir: bundle, pollMs: 50 });
	try {
		const get = (path: string, method = "GET") => fetch(`http://127.0.0.1:${gui.port}/${gui.token}/api/${path}`, { method });
		const list = await get("machines");
		assert.deepEqual([list.status, ((await list.json()) as MachinesView).machines[0]!.rows.map((r) => r.title)], [200, ["piece 1"]]);
		const one = await get(`machines/${BOX}/sent/m1`);
		assert.deepEqual([one.status, ((await one.json()) as { title: string }).title], [200, "one"]);
		for (const path of ["machines/x", `machines/${BOX}/sent/..%2F..%2Flist`, `machines/${BOX}/sent/none`, `machines/${BOX}/list/m1`]) assert.equal((await get(path)).status, 404, path);
		assert.notEqual((await get("machines", "POST")).status, 200);
		assert.equal((await fetch(`http://127.0.0.1:${gui.port}/api/machines`)).status, 403, "the token is required");
	} finally { await gui.stop(); }
});

test("the sb server of an unattended machine records, and its list reaches the Mac; the one of an attended computer records nothing", async () => {
	const relay = new FakeRelay(), world = new TowerWorld(), stateDir = join(w.root, "alice");
	relay.addTeam(TEAM, [alice.id, dave.id], entries);
	try {
		world.setFlag(true);
		const home = join(world.root, "home"), project = join(home, "project"), store = new LinkStore(join(world.stateDir, "link"));
		mkdirSync(project, { recursive: true });
		writeDevice(store, dave, LABELS.dave);
		writeTeam(store, entries, dave);
		const text = JSON.stringify({ unattended: true, trust: { [alice.id]: "dispatch" }, operate: { [alice.id]: "box" }, teams: { [TEAM_HEX]: { project: realpathSync(project), share: "status" } } });
		let a: ReturnType<typeof peer>;
		const remote = createRemote({ stateDir, now: Date.now, attended: () => true, self: () => alice.id, machines: () => machinesOf({ holder: a?.holder } as never), label: (d) => d.slice(0, 6), member: () => true, mains: () => [], log: () => {} });
		a = peer(relay, "alice", remote.sink);
		await a.holder.start();
		const s = await world.start({ unitsMs: 20, link: { tickMs: 15, drainMs: 20, presenceMs: 40, relay: clientFor(relay), home, policy: { read: () => text, stat: () => ({ uid: 0, symlink: false }), writable: () => false, uid: 1000 } } } as never);
		await s.handle.ready;
		assert.ok(recording(world.stateDir));
		takeWork(world.stateDir, { owner: { kind: "session", id: "main-1" }, part: { origin: { kind: "self" }, title: "Nightly checks" }, now: Date.now() });
		await until(() => remote.view().machines[0]?.running === 1, 10_000, "the machine's list on the Mac");
		assert.equal(remote.view().machines[0]!.list, "full");
	} finally { await world.close(); }
	const own = new TowerWorld();
	try {
		const s = await own.start({ link: { policy: { read: () => { throw Object.assign(new Error("none"), { code: "ENOENT" }); } } } } as never);
		await s.handle.ready;
		assert.deepEqual([recording(own.stateDir), existsSync(join(own.stateDir, "work"))], [false, false]);
	} finally { await own.close(); }
});
