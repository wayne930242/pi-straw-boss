import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { enc, str } from "../src/link/canon.ts";
import { type Envelope, openEnvelope } from "../src/link/envelope.ts";
import { HolderOwner } from "../src/link/holdowner.ts";
import { HolderSend } from "../src/link/holdsend.ts";
import type { HolderCore, TeamRun } from "../src/link/holdertypes.ts";
import { LinkHolder } from "../src/link/holder.ts";
import { decodePlaintext, encodePlaintext, type TowerMessage } from "../src/link/kinds.ts";
import { LinkStore } from "../src/link/store.ts";
import { ownerLines, type OwnerAnswer } from "../src/owner.ts";
import { claimItem, poolDir, poolKey, postItem } from "../src/pool/store.ts";
import { reserveTicket, ticketTaken } from "../src/pool/tickets.ts";
import * as ops from "../src/server/ownerops.ts";
import { fakeClock } from "./fake-clock.ts";
import { FakeRelay } from "./link/fake-relay.ts";
import { until } from "./link/fakes.ts";
import { alice, bob, carol, clientFor, config, netOf, rosterOf, stateOf, TEAM_HEX, writeDevice, writeTeam } from "./link/holder-world.ts";
import { LABELS, TEAM } from "./link/scenario.ts";

const id = "ab".repeat(16), blank = { fromWorkspace: "", toWorkspace: "", text: "", replyExpected: false };
test("one ticket in a dedicated, strict tower extension; no batch, mixed payload or extra field", () => {
	const owner = { op: "ask" as const, id, ticket: "team/web#34" };
	const m = { ...blank, owner };
	assert.deepEqual(decodePlaintext("tower", encodePlaintext("tower", m)), m);
	const listed = { ...blank, owner: { op: "listed" as const, id, name: "Main two" } };
	assert.deepEqual(decodePlaintext("tower", encodePlaintext("tower", listed)), listed);
	const tower = (...fields: string[]) => Buffer.concat([encodePlaintext("tower", blank), enc(str(""), enc(), enc(), enc(), enc(str("owner"), enc(...fields.map(str))))]);
	for (const ticket of ["", "A-1 B-2", "A-1,B-2", "A-1\nB-2", "*", "A".repeat(41), "\u200bA-1", "[\"A\"]"]) {
		assert.equal(decodePlaintext("tower", tower("ask", id, ticket)), null, ticket);
		assert.throws(() => encodePlaintext("tower", { ...blank, owner: { ...owner, ticket } }));
	}
	for (const fields of [["list", id], ["ask", id, "A", "B"], ["ask", "bad", "A"], ["no", id, "details"], ["yes", id, "next", "x"], ["listed", id], ["listed", id, "a", "b"]]) assert.equal(decodePlaintext("tower", tower(...fields)), null);
	assert.throws(() => encodePlaintext("tower", { ...m, text: "also deliver this" }));
	assert.throws(() => encodePlaintext("tower", { ...m, awaitsReply: id }));
});

let root: string, relay: FakeRelay, clock: ReturnType<typeof fakeClock>;
const entries = rosterOf(["bob"], ["bob"]), holders: LinkHolder[] = [];
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "sb-owner-"));
	clock = fakeClock();
	relay = new FakeRelay();
	relay.addTeam(TEAM, [alice.id, bob.id], entries);
});
afterEach(async () => {
	await Promise.all(holders.splice(0).map(h => h.stop()));
	rmSync(root, { recursive: true, force: true });
});
function rig(who: "alice" | "bob", old = false) {
	const self = who === "alice" ? alice : bob, peer = who === "alice" ? bob : alice;
	const stateDir = join(root, who), project = join(stateDir, "project"), store = new LinkStore(join(stateDir, "link"), { alive: () => true });
	mkdirSync(project, { recursive: true });
	writeDevice(store, self, LABELS[who]);
	writeTeam(store, entries, self);
	const policy = config(project)(), calls: string[] = [], fact = { session: `private-${who}`, name: `Main /private/CANARY ${who}`, workspace: "CANARY", workers: [], state: "working" };
	policy.trust.set(peer.id, "dispatch");
	const scope = new Map([[fact.session, { cwd: project, name: fact.name }]]);
	const o: ops.OwnerOps = { stateDir, now: clock.now, look: () => ({ at: clock.now(), facts: [fact], scope }), book: () => ({ ownerRead: () => ({ lives: [], forwards: [], unconfirmed: [] }) }) };
	mkdirSync(join(stateDir, "capacity"));
	writeFileSync(join(stateDir, "capacity", `${fact.session}.json`), JSON.stringify({ session: fact.session, tickets: ["in_progress", "pending", "completed"].map((status, i) => ({ id: `WEB-${i}`, todo: i + 1, status, since: clock.now(), owner: "CANARY" })), todos: [{ id: 9, subject: "WEB-9" }] }));
	const sink = { answer: async (ticket: string, bound: string) => { calls.push(ticket); return ops.answerForPeer(o, ticket, bound); }, sleep: (ms: number) => new Promise<void>(resolve => clock.at(clock.elapsed() + ms, resolve)) };
	const holder = new LinkHolder({ store, isHolder: () => true, now: clock.now, config: () => policy, runsOn: () => true, net: async () => netOf([]), relay: clientFor(relay), offer: () => {}, notify: () => {}, drainMs: 20, capsMinMs: 1, ...(old ? {} : { owner: sink }) });
	holders.push(holder);
	const options: ops.OwnerOps = { ...o, point: (ticket, scope) => holder.ownerPoint(ticket, scope) };
	const pool = poolKey(project);
	function query(ticket: unknown, cmd = "owner-point") {
		if (typeof ticket === "string" && !ticketTaken(stateDir, pool.key, ticket)) {
			assert.ok(!("refusal" in reserveTicket(stateDir, { cwd: project, ticket, session: fact.session, now: clock.now() })));
		}
		return ops.ownerReply(options, { cmd, ticket, pool: pool.key });
	}
	return { holder, o, sink, scope, fact, calls, policy, project, query };
}
async function pair(old = false) {
	const a = rig("alice"), b = rig("bob", old);
	await Promise.all(holders.map(h => h.start()));
	await until(() => a.holder.capsFor(TEAM_HEX, bob.id).length > 0 && b.holder.capsFor(TEAM_HEX, alice.id).length > 0, 3000, "both caps");
	return { a, b };
}
function wire() {
	return relay.stored.filter(x => x.envelope.header.kind === "tower").map(({ envelope }) => {
		const self = envelope.header.from === alice.id ? bob : alice, roster = stateOf(entries, self);
		assert.deepEqual(envelope.header.to, [self.id]);
		const opened = openEnvelope(envelope, { self: self.id, team: TEAM, keys: roster.keys, roster, lastSeq: new Map(), lastEphemeral: new Map(), now: clock.now() });
		assert.ok(opened.ok);
		return opened.message;
	});
}
const unknown = [{ device: LABELS.bob, why: "no answer" }], skipped = [{ device: LABELS.bob, why: "not asked" }];
const hit = { device: LABELS.bob, hit: true, name: "Main … bob", relation: "doing" };
test("two holders: proof before disclosure; only yes, a scrubbed live name and relation return, no forwarding", async () => {
	const { a, b } = await pair();
	assert.deepEqual(await a.query("web-0"), { ok: true, peers: [hit] });
	assert.deepEqual([a.calls, b.calls], [[], ["web-0"]]);
	const messages = wire(), bytes = JSON.stringify(messages);
	assert.equal(messages.length, 4);
	assert.doesNotMatch(JSON.stringify(messages.slice(0, 2)), /web-0/i);
	assert.equal(bytes.match(/web-0/gi)?.length, 1);
	assert.doesNotMatch(bytes, /CANARY|private|WEB-[129]|session|todo|evidence|workspace|child|since/);
	assert.deepEqual(await a.query("WEB-1"), { ok: true, peers: [{ device: LABELS.bob, hit: false, listed: hit.name }] }, "a pending todo without a claim is a list, and a list blocks nobody");
	for (const t of ["WEB-2", "WEB-9"]) assert.deepEqual(await a.query(t), { ok: true, peers: [{ device: LABELS.bob, hit: false }] });
	assert.deepEqual(await a.query(["WEB-0", "WEB-1"]), { ok: false, error: `Not a ticket id: a ticket id is 1 to 40 letters, digits and _ # . / - (such as ABC-123 or acme/web#42).` });
	assert.equal(b.calls.length, 4);
});
test("a pending todo whose ticket its main claimed is a hit, not a list", async () => {
	const { a, b } = await pair(), dir = join(poolDir(b.o.stateDir, poolKey(b.project).key), "tickets");
	postItem(b.o.stateDir, { project: b.project, task: { subject: "another page" }, by: "boss", now: clock.now() });
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "web-1.json"), JSON.stringify({ v: 1, ticket: "WEB-1", session: b.fact.session, at: clock.now() }));
	assert.deepEqual(await a.query("WEB-1"), { ok: true, peers: [{ ...hit, relation: "waiting" }] });
});
test("an asker from before the list was told apart gets a plain no, in the words it knows", async () => {
	const { a, b } = await pair(), run = (b.holder as unknown as { runs: Map<string, TeamRun> }).runs.get(TEAM_HEX)!, caps = run.caps.get(alice.id)!;
	assert.ok(caps.features.includes("owner.listed"), "this build says that it reads a list");
	run.caps.set(alice.id, { ...caps, features: caps.features.filter(f => f !== "owner.listed") });
	assert.deepEqual(await a.query("WEB-1"), { ok: true, peers: [{ device: LABELS.bob, hit: false }] });
	assert.doesNotMatch(JSON.stringify(wire()), /listed|Main/);
});
test("the CLI's line says a list is no claim", () => {
	const lines = ownerLines({ ticket: "WEB-1", at: "", conflict: false, owners: [], peers: [{ device: "box", hit: false, listed: "Main two" }] });
	assert.equal(lines.at(-1), 'peer box: on the list of "Main two", not claimed');
});
test("an active team main's ticket claims and claimed items count only in the team's pools", async () => {
	const { a, b } = await pair(), { stateDir } = b.o, session = b.fact.session, now = clock.now();
	for (const [project, ticket, itemTicket] of [[join(stateDir, "other"), "EXT-4", "EXT-5"], [b.project, "WEB-4", "WEB-5"]] as const) {
		mkdirSync(project, { recursive: true });
		const { key } = poolKey(project), item = postItem(stateDir, { project, task: { subject: "fix the page", metadata: { ticket: itemTicket } }, by: "boss", now });
		assert.ok(!("refusal" in claimItem(stateDir, key, item.id, { by: session, now })));
		const dir = join(poolDir(stateDir, key), "tickets");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, `${ticket.toLowerCase()}.json`), JSON.stringify({ v: 1, ticket, session, at: now }));
		for (const id of [ticket, itemTicket]) {
			const local = await ops.ownerAnswer(b.o, id) as unknown as OwnerAnswer;
			assert.deepEqual(local.owners.map(o => [o.kind, o.relation, o.session]), [["pool", "claimed", session]], id);
			const expected = project === b.project ? { ...hit, relation: "waiting" } : { device: LABELS.bob, hit: false };
			assert.deepEqual(await a.query(id), { ok: true, peers: [expected] }, id);
		}
	}
	assert.doesNotMatch(JSON.stringify(wire()), /CANARY|private|session|evidence|workspace|ticket-claim/);
});
test("a local answer never waits; another read collects the late reply, and dropping trust hides it", async () => {
	const { a, b } = await pair();
	const gate = Promise.withResolvers<void>(), answer = b.sink.answer;
	b.sink.answer = async (...args) => { await gate.promise; return answer(...args); };
	const now = await a.query("WEB-0", "owner");
	assert.deepEqual((now?.owners as OwnerAnswer["owners"]).map(o => o.kind), ["main", "pool"]);
	assert.deepEqual(now?.unknown, [{ device: LABELS.bob, why: "pending" }]);
	gate.resolve();
	const found = await a.holder.ownerPoint("web-0", poolKey(a.project)).done;
	assert.deepEqual(found, { peers: [hit] });
	const later = await a.query("WEB-0", "owner");
	assert.deepEqual(later?.peers, [hit]);
	assert.match(ownerLines(later as unknown as OwnerAnswer).join("\n"), /bob-mac.*doing.*Main … bob/);
	assert.equal(b.calls.length, 1);
	a.policy.trust.delete(bob.id);
	assert.deepEqual((await a.query("WEB-0", "owner"))?.unknown, unknown);
});
test("old builds and local refusals are unknown without sending a ticket", async () => {
	const { a } = await pair(true);
	assert.deepEqual(await a.query("WEB-1"), { ok: true, unknown: skipped });
	assert.deepEqual(wire(), []);
});
test("both ends must grant dispatch and share status; a silent peer is unknown at 5 seconds, never a no", async () => {
	const { a, b } = await pair();
	const team = (r: typeof a) => r.policy.teams.get(TEAM_HEX)!;
	a.policy.trust.set(bob.id, "forward");
	assert.deepEqual(await a.query("WEB-0"), { ok: true, unknown: skipped });
	a.policy.trust.set(bob.id, "dispatch"); team(a).share = "presence";
	assert.deepEqual(await a.query("WEB-0"), { ok: true, unknown: skipped });
	assert.deepEqual(wire(), []);
	team(a).share = "status";
	for (const why of ["trust", "share"]) {
		b.policy.trust.set(alice.id, why === "trust" ? "forward" : "dispatch"); team(b).share = why === "share" ? "presence" : "status";
		let done = false;
		const pending = a.query("WEB-0")!.then(r => (done = true, r));
		await until(() => relay.acks.some(x => x.device === bob.id && x.ids.includes(relay.stored.filter(s => !s.ephemeral).at(-1)?.id ?? "")) && wire().length === (why === "trust" ? 1 : 2), 3000, "probe processed");
		clock.advance(4999); await Promise.resolve(); assert.equal(done, false);
		clock.advance(1); assert.deepEqual(await pending, { ok: true, unknown });
	}
	assert.doesNotMatch(JSON.stringify(wire()), /WEB-0/);
	assert.deepEqual(b.calls, []);
});
test("a responder rechecks its policy after reading; an out-of-project live main never counts, even via a symlink", async () => {
	const { a, b } = await pair();
	const outside = join(b.project, "outside"); symlinkSync(a.project, outside, "dir");
	b.scope.get(b.fact.session)!.cwd = outside;
	assert.deepEqual(await a.query("WEB-0"), { ok: true, peers: [{ device: LABELS.bob, hit: false }] });
	b.scope.get(b.fact.session)!.cwd = b.project;
	const ready = Promise.withResolvers<void>(), answer = b.sink.answer;
	b.sink.answer = async (...args) => { const r = await answer(...args); b.policy.trust.clear(); ready.resolve(); return r; };
	const pending = a.query("WEB-0");
	assert.ok(pending);
	await ready.promise; clock.advance(5000);
	assert.deepEqual(await pending, { ok: true, unknown });
	assert.doesNotMatch(JSON.stringify(wire()), /Main/);
});
// Feed the post-verification handler the same kinds of events the two-holder tests deliver through the relay.
// A second team has the same members. Neither its reply nor another member's can settle the first team's id.
test("F002/F003: one result per device; a different member, team or stale reply cannot settle a live question", async () => {
	const roster = stateOf(rosterOf(["bob", "carol"]), alice), sent: Envelope[] = [], policy = config(root)();
	const run = (team: string) => ({ team, teamId: TEAM, caps: new Map([bob, carol].map(d => [d.id, { at: clock.now(), features: ["owner.point"] }])),
		outbox: { submit: async (build: (n: number) => Envelope) => sent.push(build(sent.length + 1)) } }) as unknown as TeamRun;
	const first = run(TEAM_HEX), other = run("other"), runs = new Map([[first.team, first], [other.team, other]]);
	policy.teams.set(other.team, { name: "other", project: root, share: "presence" });
	policy.trust.set(bob.id, "dispatch");
	const c = { now: clock.now, runs: () => runs, running: () => true, device: () => ({ keys: alice }), loadTeam: () => ({ state: roster }),
		o: { isHolder: () => true, config: () => policy, owner: { sleep: (ms: number) => new Promise<void>(r => clock.at(ms, r)) } } } as unknown as HolderCore;
	const link = new HolderOwner(c, new HolderSend(c)), point = link.lookup("WEB-0", poolKey(root));
	assert.equal(sent.length, 1);
	const probe = openEnvelope(sent[0]!, { team: TEAM, self: bob.id, roster, keys: roster.keys, lastSeq: new Map(), lastEphemeral: new Map(), now: clock.now() });
	assert.ok(probe.ok);
	const { id } = (probe.message as TowerMessage).owner!, header = { ...probe.header, from: bob.id, to: [alice.id] };
	policy.trust.set(carol.id, "dispatch"); policy.teams.get(other.team)!.share = "status";
	await link.take(first, header, { op: "ready", id });
	assert.equal(sent.length, 2);
	const yes = { op: "yes", id, name: "wrong", relation: "doing" } as const;
	await link.take(first, { ...header, from: carol.id }, yes);
	await link.take(other, header, yes);
	await link.take(first, { ...header, ts: clock.now() - 5000 }, yes);
	await link.take(first, { ...header, ts: clock.now() + 5000 }, yes);
	clock.advance(5000);
	assert.deepEqual(await point.done, { unknown: [...unknown, { device: LABELS.carol, why: "not asked" }] });
	policy.trust.delete(carol.id); policy.teams.get(other.team)!.share = "presence";
	const fresh = link.lookup("WEB-1", poolKey(root)), next = openEnvelope(sent[2]!, { team: TEAM, self: bob.id, roster, keys: roster.keys, lastSeq: new Map(), lastEphemeral: new Map(), now: clock.now() });
	assert.ok(next.ok);
	const again = (next.message as TowerMessage).owner!.id, reply = { ...header, ts: clock.now() };
	await link.take(first, reply, { op: "ready", id: again });
	await link.take(first, reply, { ...yes, id: again, name: hit.name });
	assert.deepEqual(await fresh.done, { peers: [hit], unknown: [{ device: LABELS.carol, why: "not asked" }] });
});

test("C3-F002: lookups use at most half of a device's budget, so a claim still gets its answer; a claim may use all of it", async () => {
	const { a, b } = await pair();
	const why = async (ticket: string) => ((await a.query(ticket, "owner"))?.unknown as { why: string }[]).map(u => u.why);
	for (let n = 0; n < 6; n++) assert.deepEqual(await why(`ID-${n}`), ["pending"]);
	for (let n = 6; n < 9; n++) assert.deepEqual(await why(`ID-${n}`), ["rate limited"]);
	assert.deepEqual(await a.query("WEB-0"), { ok: true, peers: [hit] });
	for (let n = 10; n < 15; n++) assert.ok((await a.query(`ID-${n}`))?.peers);
	assert.deepEqual(await a.query("ID-15"), { ok: true, unknown: [{ device: LABELS.bob, why: "rate limited" }] }, "12 in all, as an older device expects");
	assert.equal(b.calls.length, 12);
	clock.advance(60000);
	assert.deepEqual(await why("ID-16"), ["pending"]);
});

test("C3-F002: owner-here answers from this computer alone and asks no device", async () => {
	const { a, b } = await pair(), found = await a.query("WEB-0", "owner-here");
	assert.deepEqual((found?.owners as OwnerAnswer["owners"]).map(o => o.kind), ["main", "pool"]);
	assert.ok(!("peers" in found!) && !("unknown" in found!));
	assert.deepEqual([wire(), b.calls], [[], []]);
	assert.equal((await a.query(["WEB-0", "WEB-1"], "owner-here"))?.ok, false);
});

test("per-device rolling budget: at most 12 distinct queries per minute; a fresh window admits again", async () => {
	const { a, b } = await pair();
	for (let n = 0; n < 12; n++) assert.ok((await a.query(`ID-${n}`))?.peers);
	assert.deepEqual(await a.query("WEB-0"), { ok: true, unknown: [{ device: LABELS.bob, why: "rate limited" }] });
	assert.equal(b.calls.length, 12);
	clock.advance(60000);
	assert.deepEqual(await a.query("WEB-0"), { ok: true, peers: [hit] });
});
