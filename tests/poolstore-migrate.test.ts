import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore, storeDirFor, type WorkRecord } from "@weihung1017/work-store";
import { releaseOp } from "@weihung1017/work-store/rules";
import { repos } from "./topic-fixture.ts";
import { postItem as oldPostItem } from "./fixtures/pool-store-0.161.ts";
import { migratePools } from "../src/pool/migrate.ts";
import { readSide } from "../src/pool/side.ts";
import { claimable } from "../src/pool/rule.ts";
import { poolWait } from "../src/pool/waittool.ts";
import { claimItem, finishItem, poolDir, poolKey, postItem, purgeItems, readItem, readItems, returnItem } from "../src/pool/store.ts";
import { waitResolver } from "../src/server/waitresolve.ts";
/** No link reached: the store's links of an empty pool. */
const none = () => undefined;

// The move of sb's pool into the work store (docs/specs/2026-12-11-work-store.md §8, §9 row 2): the live item shapes become records and sidecars with their uids, `items/` gives way to a regular file an older sb
// trips on, a second run does nothing; and the pool on the store keeps what ttt writes (a person's claim, `ext.ttt`) as it found it.

const NOW = 1_796_900_000_000, MIN = 60_000;
const P1 = "p_aaaaaaaaaa", P2 = "p_bbbbbbbbbb", P3 = "p_cccccccccc", P4 = "p_dddddddddd", P5 = "p_eeeeeeeeee", P6 = "p_ffffffffff";
const base = (id: string, o: Record<string, unknown>) => ({ v: 1, id, kind: "once", task: { uid: `t_${id.slice(2)}`, subject: `item ${id}`, anchor: "npm test", metadata: { waitsOn: "prose stays prose" } }, posted: { by: "session:01a22c64-poster", name: "poster", at: NOW - 60 * MIN }, state: "open", runs: 0, history: [{ at: NOW - 60 * MIN, what: "posted", by: "session:01a22c64-poster" }], ...o });
const away = { team: "91347f343c0c58fcc29b39a5eb91cc9b", device: "n2knna6dkfud5sura2vst4gsee", label: "waydosoft", pushId: "d82c9fbe651b0c7302ab6a9774628891", at: NOW - 50 * MIN, acked: NOW - 49 * MIN, remote: { state: "open", at: NOW - 10 * MIN } };
/** A state folder with one pool in the live layout of sb 0.161.0: `project.json` and an item per file under `items/`. */
function livePool() {
	const r = repos(), state = mkdtempSync(join(tmpdir(), "sb-migrate-")), { key, project } = poolKey(r.sb), dir = poolDir(state, key);
	mkdirSync(join(dir, "items"), { recursive: true });
	writeFileSync(join(dir, "project.json"), JSON.stringify({ project, key }));
	const items = [
		base(P1, { state: "dropped", device: { to: "waydosoft" }, away, history: [{ at: NOW - 49 * MIN, what: "sent", by: "waydosoft" }, { at: NOW - 5 * MIN, what: "dropped", by: "01a23ebf", why: "box never acked" }], task: { uid: "t_aaaaaaaaaa", subject: "review", metadata: { ticket: "MP-6550", repo: "rest-api-v3" } } }),
		base(P2, { state: "sending", away: { ...away, acked: undefined }, history: [{ at: NOW - 2 * MIN, what: "pushed", by: "waydosoft" }] }),
		base(P3, { state: "done", runs: 1, claims: 4, last: { at: NOW - 3 * MIN, outcome: "done", by: "01a25fae", sha: "9a7f167d79" }, history: [{ at: NOW - 4 * MIN, what: "claimed", n: 4, by: "01a25fae" }, { at: NOW - 3 * MIN, what: "done", n: 4, by: "01a25fae" }] }),
		base(P4, { state: "done", runs: 1, history: [{ at: NOW - 7 * MIN, what: "done", by: "01a25fae" }] }),
		base(P5, { state: "claimed", claims: 1, claim: { n: 1, by: "01a245c4-holder", at: NOW - 8 * MIN, uid: "t_eeeeeeeeee" }, for: { session: "01a245c4-holder", until: NOW + 15 * MIN }, history: [{ at: NOW - 8 * MIN, what: "claimed", n: 1, by: "01a245c4-holder" }] }),
		base(P6, { state: "open", after: [P3], declines: [{ by: "01a23a1d", at: NOW - 9 * MIN, round: 0, why: "not mine" }], unplaceable: { at: NOW - 9 * MIN, by: "sb-tower-w15x", why: "owned elsewhere", round: 0, told: NOW - 9 * MIN } }),
	];
	for (const it of items) writeFileSync(join(dir, "items", `${it.id}.json`), JSON.stringify({ ...it, project }));
	const store = () => openStore(storeDirFor(project).dir);
	return { r, state, key, project, dir, store, record: (id: string) => store().get(id)! };
}

test("the live shapes become records and sidecars with their uids, and the pool reads as it did", () => {
	const w = livePool(), out = migratePools(w.state, "0.162.0-test", { now: NOW });
	assert.deepEqual(out.map((m) => [m.moved, m.skipped, m.failed.length]), [[6, 0, 0]]);
	assert.deepEqual(out[0]!.before, { dropped: 1, sending: 1, done: 2, claimed: 1, open: 1 });
	assert.deepEqual(out[0]!.after, { dropped: 1, claimed: 2, done: 2, open: 1 });
	// A dropped item with `away` stays dropped, its push in the sidecar; a `sending` one is held by the device.
	assert.equal(w.record(P1).local.state, "dropped");
	assert.deepEqual(readSide(w.dir, P1)?.awayEnded, away);
	assert.deepEqual(readSide(w.dir, P1)?.device, { to: "waydosoft" });
	assert.deepEqual(w.record(P2).local.holder, { kind: "device", device: away.device, label: "waydosoft" });
	assert.equal(readItem(w.state, w.key, P2)?.state, "sending");
	// Done: `ended` is the last outcome's time, kept in `ext.sb.last`; with no `last`, the last history line's time.
	assert.equal(w.record(P3).local.ended, new Date(NOW - 3 * MIN).toISOString());
	assert.deepEqual(w.record(P3).ext?.sb?.last, { at: NOW - 3 * MIN, outcome: "done", by: "01a25fae", sha: "9a7f167d79" });
	assert.equal(w.record(P4).local.ended, new Date(NOW - 7 * MIN).toISOString());
	// An unimported claim is held by its session with no `todo`; its claim facts are the sidecar's.
	assert.deepEqual(w.record(P5).local.holder, { kind: "session", session: "01a245c4-holder" });
	assert.deepEqual(readSide(w.dir, P5)?.claim, { n: 1, by: "01a245c4-holder", at: NOW - 8 * MIN, uid: "t_eeeeeeeeee" });
	assert.deepEqual(w.record(P5).local.for, { session: "01a245c4-holder", until: new Date(NOW + 15 * MIN).toISOString() });
	// A ticket without a source is kept for ttt to bind; the task's other fields go to `ext.sb.task`, never twice.
	assert.equal(w.record(P1).remote, undefined);
	assert.equal(w.record(P1).ext?.sb?.ticket, "MP-6550");
	assert.deepEqual(w.record(P1).ext?.sb?.task, { uid: "t_aaaaaaaaaa", metadata: { repo: "rest-api-v3" } });
	assert.deepEqual([w.record(P6).local.title, w.record(P6).local.check], [`item ${P6}`, "npm test"]);
	// `after` is an `item:` wait; the offer facts are the sidecar's.
	assert.deepEqual(w.record(P6).local.waits, [`item:${P3}`, 'approval']);
	assert.equal(readSide(w.dir, P6)?.declines?.length, 1);
	// Every uid kept, each with a fresh alias; the Item view is what the old file said.
	assert.deepEqual(readItems(w.state, w.key).map((it) => it.id).sort(), [P1, P2, P3, P4, P5, P6]);
	assert.equal(new Set([P1, P2, P3, P4, P5, P6].map((id) => w.record(id).alias)).size, 6);
	const it = readItem(w.state, w.key, P1)!;
	assert.deepEqual(it.task, { uid: "t_aaaaaaaaaa", subject: "review", metadata: { repo: "rest-api-v3", ticket: "MP-6550" } });
	assert.deepEqual([it.posted, it.away, it.history.length], [{ by: "session:01a22c64-poster", name: "poster", at: NOW - 60 * MIN }, undefined, 2]);
	const held = readItem(w.state, w.key, P5)!;
	assert.deepEqual([held.state, held.claim?.by, held.claim?.imported, held.for?.until], ["claimed", "01a245c4-holder", undefined, NOW + 15 * MIN]);
	const waiting = readItem(w.state, w.key, P6)!, pool = readItems(w.state, w.key);
	assert.equal(claimable(waiting, pool, NOW, undefined, none), false, "the migrated task still has a written wait");
	poolWait(w.state, w.key, '01a22c64-poster', [], { item: P6, waitsOn: [] }, NOW);
	assert.equal(claimable(readItem(w.state, w.key, P6)!, pool, NOW, undefined, none), true, "the poster cleared the written wait and links");
});

test("a returned legacy claim keeps a written wait it had before the claim", () => {
	const w = livePool(); migratePools(w.state, "0.162.0-test", { now: NOW });
	const copy = readItem(w.state, w.key, P5)!.task;
	returnItem(w.state, w.key, P5, { n: 1, now: NOW, why: "holder gone", copy: { ...copy, status: "pending" } });
	assert.equal(readItem(w.state, w.key, P5)?.task.metadata?.waitsOn, "prose stays prose");
	assert.deepEqual(w.record(P5).local.waits, ["approval"]);
});

test("the migration keeps each item's last change time as its record's updated (NewRecord.updated)", () => {
	const w = livePool();
	migratePools(w.state, "0.162.0-test", { now: NOW });
	assert.equal(w.record(P3).updated, new Date(NOW - 3 * MIN).toISOString());
	assert.equal(w.record(P6).updated, new Date(NOW - 60 * MIN).toISOString());
	assert.equal(w.record(P1).updated, new Date(NOW - 5 * MIN).toISOString());
});

test("RV-F010: a ticket: wait is reached only by a record bound to that ticket, never by items that only carry it", async () => {
	const w = livePool();
	migratePools(w.state, "0.162.0-test", { now: NOW });
	const project = w.project, s = openStore(storeDirFor(project).dir);
	s.create("sync", { local: { state: "done", title: "bound", ended: new Date(NOW).toISOString() }, remote: { source: "linear", target: "MP", id: "MP-9" } });
	const d = postItem(w.state, { project, task: { subject: "tagged done", metadata: { ticket: "MP-77" } }, by: "boss", now: NOW });
	const got = claimItem(w.state, w.key, d.id, { by: "m", now: NOW });
	assert.ok(!("refusal" in got));
	finishItem(w.state, w.key, d.id, { n: got.n, now: NOW });
	const resolve = waitResolver(w.state, [], readItems(w.state, w.key), []);
	const unbound = { state: "open", unmet: { why: "this computer has no record of the ticket, so its end cannot be seen here" } };
	assert.deepEqual(await resolve("ticket:MP-6550"), unbound, "a dropped item tagged with it");
	assert.deepEqual(await resolve("ticket:MP-77"), unbound, "a done item tagged with it");
	assert.deepEqual(await resolve("ticket:MP-9"), { state: "landed" }, "a record bound to it");
});

test("RV-F002: an after target swept at 7 days + 1 ms keeps its waiter claimable and its item: wait landed", async () => {
	const r = repos(), state = mkdtempSync(join(tmpdir(), "sb-tomb-")), { key, project } = poolKey(r.sb), t0 = Date.now() - 8 * 86_400_000;
	const a = postItem(state, { project, task: { subject: "first" }, by: "boss", now: t0 });
	const got = claimItem(state, key, a.id, { by: "m", now: t0 });
	assert.ok(!("refusal" in got));
	finishItem(state, key, a.id, { n: got.n, now: t0 });
	const b = postItem(state, { project, task: { subject: "second" }, by: "boss", now: t0, after: [a.id] });
	purgeItems(state, t0 + 7 * 86_400_000 + 1);
	assert.equal(readItem(state, key, a.id), undefined, "swept");
	assert.ok(!("refusal" in claimItem(state, key, b.id, { by: "m2", now: Date.now() })), "the waiter is claimable");
	assert.deepEqual(await waitResolver(state, [], readItems(state, key), [])(`item:${a.id}`), { state: "landed" });
});

test("RV2-F002: the capacity count reaches a waiter whose after target was swept, through the store's links", async () => {
	const { poolCap } = await import("../src/pool/cap.ts");
	const { poolLinks } = await import("../src/pool/store.ts");
	const r = repos(), state = mkdtempSync(join(tmpdir(), "sb-tomb2-")), { key, project } = poolKey(r.sb), t0 = Date.now() - 8 * 86_400_000;
	const a = postItem(state, { project, task: { subject: "first" }, by: "boss", now: t0 });
	const got = claimItem(state, key, a.id, { by: "m", now: t0 });
	assert.ok(!("refusal" in got));
	finishItem(state, key, a.id, { n: got.n, now: t0 });
	postItem(state, { project, task: { subject: "second" }, by: "boss", now: t0, after: [a.id] });
	purgeItems(state, t0 + 7 * 86_400_000 + 1);
	assert.equal(poolCap(readItems(state, key), new Set(), Date.now(), poolLinks(state, key)).facts.claimable, 1);
});

test("RV-F008: an item that cannot move goes to items.failed/, and the marker stands anyway", () => {
	const w = livePool(), bad = "p_zzzzzzzzzz";
	writeFileSync(join(w.dir, "items", `${bad}.json`), "not JSON");
	const [m] = migratePools(w.state, "0.162.0-test", { now: NOW });
	assert.deepEqual([m!.moved, m!.failed.map((f) => f.id)], [6, [bad]]);
	assert.ok(statSync(join(w.dir, "items")).isFile());
	assert.ok(existsSync(join(w.dir, "items.failed", `${bad}.json`)));
});

test("RV-F001: a dropped item with away moves with its push ended: nothing for the look to take back", () => {
	const w = livePool();
	migratePools(w.state, "0.162.0-test", { now: NOW });
	const side = readSide(w.dir, P1)!;
	assert.deepEqual([side.away, side.awayEnded, typeof side.dropTold], [undefined, away, "number"]);
});

test("items/ becomes items.migrated/ beside a regular file items; a second run does nothing; the old postItem against it throws", () => {
	const w = livePool();
	migratePools(w.state, "0.162.0-test", { now: NOW });
	assert.ok(statSync(join(w.dir, "items")).isFile(), "a regular file where the folder was");
	assert.match(readFileSync(join(w.dir, "items"), "utf8"), /0\.162\.0-test/);
	assert.equal(readdirSync(join(w.dir, "items.migrated")).filter((n) => n.endsWith(".json")).length, 6);
	assert.equal(JSON.parse(readFileSync(join(w.dir, "migrated.json"), "utf8")).moved, 6);
	const records = () => w.store().list().records.map((r) => `${r.uid}:${r.alias}:${r.updated}`).sort();
	const before = records();
	assert.deepEqual(migratePools(w.state, "0.162.0-test", { now: NOW + MIN }), [], "nothing to move");
	assert.deepEqual(records(), before);
	assert.throws(() => oldPostItem(w.state, { project: w.project, task: { subject: "from an old session" }, by: "session:old", now: NOW }), /EEXIST|ENOTDIR|not a directory|file already exists/);
	assert.equal(readItems(w.state, w.key).length, 6, "and nothing landed where nobody reads");
});

test("a uid the store holds already is skipped, and the rest move", () => {
	const w = livePool(), project = w.project;
	const pre = openStore(storeDirFor(project).dir);
	pre.init({ root: project });
	pre.create("ttt", { uid: P4, local: { state: "open", title: "made by ttt first" } });
	const [m] = migratePools(w.state, "0.162.0-test", { now: NOW });
	assert.deepEqual([m!.moved, m!.skipped], [5, 1]);
	assert.equal(w.record(P4).local.title, "made by ttt first");
	assert.ok(existsSync(join(w.dir, "items.migrated")));
});

/** A record made and taken by a person through ttt, in the pool's store. */
function tttRecord(project: string, local: WorkRecord["local"]) {
	const s = openStore(storeDirFor(project).dir);
	s.init({ root: project });
	return s.create("ttt", { local, by: { user: "weihung" }, ext: { ttt: { status: "In Progress", labels: ["x"], "odd key": { nested: [1, "two"] } } } });
}

test("a record a person holds or is assigned is never claimable by sb (B1, Q4)", () => {
	const r = repos(), state = mkdtempSync(join(tmpdir(), "sb-user-")), { key, project } = poolKey(r.sb);
	postItem(state, { project, task: { subject: "make the pool" }, by: "boss", now: NOW });
	const held = tttRecord(project, { state: "claimed", title: "mine", holder: { kind: "user", user: "weihung" } });
	const assigned = tttRecord(project, { state: "open", title: "for weihung", for: { user: "weihung" } });
	const items = readItems(state, key), h = items.find((i) => i.id === held.uid)!, a = items.find((i) => i.id === assigned.uid)!;
	assert.deepEqual([h.state, h.claim, h.holder], ["claimed", undefined, { kind: "user", user: "weihung" }]);
	assert.equal(claimable(h, items, NOW, undefined, none), false);
	assert.equal(claimable(a, items, NOW, "any-session", none), false);
	assert.match(String((claimItem(state, key, held.uid, { by: "main-1", now: NOW }) as { refusal: string }).refusal), /claimed by user weihung/);
	assert.match(String((claimItem(state, key, assigned.uid, { by: "main-1", now: NOW }) as { refusal: string }).refusal), /assigned to weihung/);
});

test("an sb claim and return of a ttt record keep ext.ttt and the fields sb does not own byte-equal", () => {
	const r = repos(), state = mkdtempSync(join(tmpdir(), "sb-ext-")), { key, project } = poolKey(r.sb);
	postItem(state, { project, task: { subject: "make the pool" }, by: "boss", now: NOW });
	const made = tttRecord(project, { state: "open", title: "from ttt", notes: [{ at: "2026-12-11T04:10:00Z", text: "a note" }], reached: { "car:817d7ebf1": { state: "landed" } }, extra: { a: 1 } });
	const text = (rec: WorkRecord) => JSON.stringify([rec.ext?.ttt, rec.local.notes, rec.local.reached, rec.local.extra, rec.by, rec.created, rec.alias]);
	const before = text(made), store = openStore(storeDirFor(project).dir);
	const got = claimItem(state, key, made.uid, { by: "main-1", now: NOW });
	assert.ok(!("refusal" in got), JSON.stringify(got));
	assert.equal(text(store.get(made.uid)!), before);
	returnItem(state, key, made.uid, { n: got.n, now: NOW + MIN, why: "not mine" });
	const back = store.get(made.uid)!;
	assert.equal(text(back), before);
	assert.deepEqual([back.local.state, back.local.holder], ["open", undefined]);
	// The log only grew: ttt's own `created` line is still its first.
	assert.equal(back.local.log?.[0]?.what, "created");
	// And ttt may still drop what sb returned: sb's write left the record whole.
	assert.equal(store.transact(made.uid, "ttt", (rec) => releaseOp(rec, { now: NOW + 2 * MIN, why: "not needed", outcome: "dropped" }) as WorkRecord)?.local.state, "dropped");
});
