import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { openStore, storeDirFor } from "@weihung1017/work-store";
import type { Remote } from "@weihung1017/work-store/rules";
import { type Agent, World } from "./fakes.ts";
import { attachLedger } from "./ledger-fake.ts";
import { repos } from "./topic-fixture.ts";
import { sourceFree, sourceOf } from "../src/pool/bound.ts";
import { claimItem, poolKey, poolLinks, postItem, readItem, readItems } from "../src/pool/store.ts";
import { poolCap } from "../src/pool/cap.ts";
import { poolHeadlines } from "../src/link/poolheadlines.ts";
import { createPoolLink } from "../src/pool/away.ts";

// Ticket records on the pool (docs/specs/2026-12-11-work-store.md §13.2, slice P1): a record bound to a remote ticket is free at the source only while the ticket is unstarted and is the user's or nobody's;
// none is offered by the minute look, raised to a tower, or taken by a plain `pool claim`, and `pool list` leaves out one that is not free unless `all`.

const remote = (cache: Remote["cache"], id = "MP-1"): Remote => ({ source: "linear", target: "MP", id, created: "2026-12-01T00:00:00Z", ...(cache ? { cache } : {}) });
const free = (cache: Remote["cache"]) => sourceFree({ source: sourceOf(remote(cache)) });

test("sourceFree: unstarted and the user's or nobody's is free; anything else is not", () => {
	assert.equal(free({ type: "unstarted" }), true, "unstarted and unassigned");
	assert.equal(free({ type: "unstarted", assignee: "weihung", mine: true }), true, "unstarted and mine");
	assert.equal(free({ type: "unstarted", assignee: "alice", mine: false }), false, "assigned to someone else");
	assert.equal(free({ type: "unstarted", assignee: "weihung" }), false, "assigned, mine unknown (a cache ttt 4.1 wrote)");
	assert.equal(free({ type: "started" }), false, "started, whoever is assigned (Q1)");
	assert.equal(free({ type: "started", assignee: "weihung", mine: true }), false, "started by the user");
	assert.equal(free({}), false, "no cache.type");
	assert.equal(free(undefined), false, "no cache at all");
	assert.equal(free({ type: "triage" }), false, "an unknown type");
	assert.equal(free({ type: "completed" }), false, "completed, not yet ended by a sync");
	assert.equal(free({ type: "canceled" }), false, "canceled, not yet ended by a sync");
	assert.equal(sourceFree({}), true, "a record bound to nothing is no ticket");
	assert.deepEqual(sourceOf(remote({ type: "unstarted", priority: 2, assignee: "alice", mine: false })), { id: "MP-1", type: "unstarted", priority: 2, assignee: "alice", mine: false, created: Date.parse("2026-12-01T00:00:00Z") });
});

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
const text = (r: { result: { content: { text?: string }[] } }) => r.result.content.map((c) => c.text).join("");
async function mainAt(id: string, cwd: string): Promise<Agent> {
	const m = world.agent({ id, name: `main ${id}`, pane: `w${id}:p1`, tab: `w${id}:t1` });
	m.cwd = cwd;
	attachLedger(m, mkdtempSync(join(tmpdir(), "sb-pool-moves-")));
	await m.start();
	await m.promote();
	await m.run();
	return m;
}
/** A record `ttt sync` made for a ticket, in a store ttt bound to Linear. */
function ticket(project: string, id: string, cache: Remote["cache"]) {
	const store = openStore(storeDirFor(project).dir);
	if (!store.info()?.binding) store.setBinding({ source: "linear", targets: ["MP"] });
	return store.create("sync", { local: { state: "open", title: `ticket ${id}`, cwd: project }, remote: remote(cache, id) });
}

test("pool claim with no item takes the plain item, never an older ticket record; one named is refused naming team_work start", async () => {
	const r = repos(), key = poolKey(r.sb).key;
	postItem(world.stateDir, { project: r.sb, task: { subject: "opens the pool" }, by: "boss", now: Date.now() - 60_000 });
	const old = ticket(r.sb, "MP-1", { type: "unstarted" });
	const m = await mainAt("taker", r.sb), first = await m.call("pool", { action: "claim" });
	assert.equal(first.isError, false, text(first));
	assert.doesNotMatch(text(first), new RegExp(old.uid));
	assert.equal(readItem(world.stateDir, key, old.uid)!.state, "open");
	const named = await m.call("pool", { action: "claim", item: old.uid });
	assert.equal(named.isError, true);
	assert.match(text(named), /team_work start MP-1/);
	const none = await m.call("pool", { action: "claim" });
	assert.equal(none.isError, true, "the ticket record is no candidate");
	assert.match(text(none), /Nothing in the pool/);
	assert.ok("refusal" in claimItem(world.stateDir, key, old.uid, { by: "script:x", now: Date.now() }), "the store's claim refuses it too");
	assert.equal(openStore(storeDirFor(r.sb).dir).get(old.uid)!.local.state, "open");
});

test("pool list leaves out a ticket record that is not free at the source, and shows it with all", async () => {
	const r = repos();
	postItem(world.stateDir, { project: r.sb, task: { subject: "plain" }, by: "boss", now: Date.now() });
	const started = ticket(r.sb, "MP-2", { type: "started" }), open = ticket(r.sb, "MP-3", { type: "unstarted" });
	const m = await mainAt("lister", r.sb), ids = async (all?: boolean) => ((await m.call("pool", { action: "list", ...(all ? { all } : {}) })).result.details as { items: { id: string }[] }).items.map((i) => i.id);
	const shown = await ids();
	assert.ok(!shown.includes(started.uid), "a started ticket is taken at the source");
	assert.ok(shown.includes(open.uid), "a free ticket is listed");
	assert.ok((await ids(true)).includes(started.uid), "all shows it");
});

test("a teammate's pull of a free ticket record is refused: a device never takes a ticket past its source", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-pull-ticket-"));
	postItem(dir, { project: dir, by: "boss", now: 1, task: { subject: "opens the pool" } });
	const rec = ticket(dir, "MP-9", { type: "unstarted" });
	const sink = createPoolLink({ stateDir: dir, project: () => dir, now: () => 2, log: () => {}, pullRefusal: () => undefined, tell: () => {} });
	const out = sink.take({ team: "t", from: "dev", fromLabel: "box", fromAttended: false, level: "dispatch", message: { op: "pull", item: rec.uid, pushId: "3".repeat(32) } } as const);
	assert.notEqual(out[0]?.op, "push");
	assert.equal(readItem(dir, poolKey(dir).key, rec.uid)?.state, "open");
});

// Review P4S-F001 (the boss, 12/12: 「拿掉，隊友只看得到能拉的項目」): a teammate sees only items it could pull, so a ticket record is in neither its headlines nor its count.
test("a teammate's pool listing leaves a ticket record out of both the headlines and the count", async () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-peer-ticket-"));
	const plain = postItem(dir, { project: dir, by: "boss", now: 1, task: { subject: "plain" } });
	ticket(dir, "MP-7", { type: "unstarted" });
	const sink = createPoolLink({ stateDir: dir, project: () => dir, now: () => 2, log: () => {}, tell: () => {} });
	const report = poolHeadlines(await sink.listing!("t"), "dispatch");
	assert.deepEqual([report.count, report.items!.map((i) => i.id)], [1, [plain.id]]);
	assert.equal(poolHeadlines(readItems(dir, poolKey(dir).key), "status").count, 1, "the headlines leave it out of a count given every item too");
});

// Review P4S-F002: a ticket record is no ready work of the device until P6 makes a free one claimable through T4 (docs/specs/2026-12-11-work-store.md §13.6).
test("the device's capacity counts no ticket record as claimable ready work", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-cap-ticket-")), key = poolKey(dir).key;
	postItem(dir, { project: dir, by: "boss", now: 1, task: { subject: "plain", points: 3 } });
	ticket(dir, "MP-8", { type: "unstarted" });
	const cap = poolCap(readItems(dir, key), new Set(), Date.now(), poolLinks(dir, key));
	assert.deepEqual([cap.facts.claimable, cap.minReady], [1, 3]);
});
