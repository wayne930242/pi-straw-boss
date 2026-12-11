import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { openStore, storeDirFor } from "@weihung1017/work-store";
import { type Agent, World } from "./fakes.ts";
import { attachLedger, type Ledger } from "./ledger-fake.ts";
import { repos } from "./topic-fixture.ts";
import { writeHeir } from "../src/carry.ts";
import { lineageHead } from "../src/pool/lineage.ts";
import { claimItem, poolKey, postItem, readItem, returnItem } from "../src/pool/store.ts";
import { recordPath } from "../src/roles.ts";

// The fence (docs/specs/2026-12-02-todo-pool.md §4 "The fence", "Done"): a claim's copy counts only in the session that holds the claim, or the head of its holder's lineage. A returned claim's file and a stale
// copy's updates are refused; a delete returns the item; a fork's move hands the claim on; completing the task writes `done` once, and a standing item's next due.

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
const text = (r: { result: { content: { text?: string }[] } }) => r.result.content.map((c) => c.text).join("");
const NOW = () => Date.now();
async function mainAt(id: string, cwd: string): Promise<{ m: Agent; ledger: Ledger }> {
	const moves = mkdtempSync(join(tmpdir(), "sb-fence-moves-")), m = world.agent({ id, name: `main ${id}`, pane: `w${id}:p1`, tab: `w${id}:t1` });
	m.cwd = cwd;
	const ledger = attachLedger(m, moves);
	await m.start();
	await m.promote();
	await m.run();
	return { m, ledger };
}
/** A role record for the session `id` (its file named as pi names one), handed over to `to`. */
function handed(id: string, to: string, rotated = false) {
	const file = join(world.stateDir, "sessions", `2026-12-02T00-00-00-000Z_${id}.jsonl`);
	mkdirSync(join(world.stateDir, "roles"), { recursive: true });
	writeFileSync(recordPath(world.stateDir, file), JSON.stringify({ role: "main", pane: "w:p", tab: "w:t", workspace: "w", file, at: 1, handedOver: { at: 2, to, ...(rotated ? { rotated: true } : {}) } }));
}

test("the import of a returned claim's file is refused naming the stale copy; a current one imports", async () => {
	const r = repos(), { m } = await mainAt("m1", r.sb), key = poolKey(r.sb).key, it = postItem(world.stateDir, { project: r.sb, task: { subject: "w" }, by: "boss", now: NOW() });
	const got = claimItem(world.stateDir, key, it.id, { by: "m1", now: NOW() });
	assert.ok(!("refusal" in got));
	returnItem(world.stateDir, key, it.id, { n: 1, now: NOW(), why: "holder died" });
	const stale = await m.call("todo", { action: "import", path: got.file, append: true });
	assert.equal(stale.isError, true);
	assert.match(text(stale), /stale; delete it/);
	const again = claimItem(world.stateDir, key, it.id, { by: "m1", now: NOW() });
	assert.ok(!("refusal" in again));
	const ok = await m.call("todo", { action: "import", path: again.file, append: true });
	assert.equal(ok.isError, false, text(ok));
	assert.ok(readItem(world.stateDir, key, it.id)!.claim!.imported, "the import is recorded");
});

test("an update outside the holder's lineage is refused; a delete passes and returns the item with its copy", async () => {
	const r = repos(), { m, ledger } = await mainAt("m1", r.sb), key = poolKey(r.sb).key, it = postItem(world.stateDir, { project: r.sb, task: { subject: "w" }, by: "boss", now: NOW() });
	const got = claimItem(world.stateDir, key, it.id, { by: "m1", now: NOW() });
	assert.ok(!("refusal" in got));
	await m.call("todo", { action: "import", path: got.file, append: true });
	// The claim went to another session meanwhile (returned and taken): this copy is stale.
	returnItem(world.stateDir, key, it.id, { n: 1, now: NOW(), why: "lease" });
	claimItem(world.stateDir, key, it.id, { by: "other", now: NOW() });
	const upd = await m.call("todo", { action: "update", id: 1, status: "in_progress" });
	assert.equal(upd.isError, true);
	assert.match(text(upd), /stale/);
	// Its own current claim: the delete returns it.
	const it2 = postItem(world.stateDir, { project: r.sb, task: { subject: "w2" }, by: "boss", now: NOW() });
	const g2 = claimItem(world.stateDir, key, it2.id, { by: "m1", now: NOW() });
	assert.ok(!("refusal" in g2));
	await m.call("todo", { action: "import", path: g2.file, append: true });
	await m.call("todo", { action: "update", id: 2, metadata: { note: "progress" } });
	const del = await m.call("todo", { action: "update", id: 2, status: "deleted" });
	assert.equal(del.isError, false, text(del));
	const back = readItem(world.stateDir, key, it2.id)!;
	assert.equal(back.state, "open");
	assert.equal((back.task.metadata as Record<string, unknown>).note, "progress");
	assert.equal(ledger.state.tasks.length, 2);
});

test("after a rotation the successor's import of the list passes the fence; a heir mark counts before handedOver is written", async () => {
	const r = repos(), key = poolKey(r.sb).key, it = postItem(world.stateDir, { project: r.sb, task: { subject: "w" }, by: "boss", now: NOW() });
	const got = claimItem(world.stateDir, key, it.id, { by: "old-1", now: NOW() });
	assert.ok(!("refusal" in got));
	handed("old-1", "new-1", true);
	assert.equal(lineageHead(world.stateDir, "old-1"), "new-1");
	const { m } = await mainAt("new-1", r.sb);
	const ok = await m.call("todo", { action: "import", path: got.file.replace(/.*/, got.file), append: true });
	// The claim file names old-1 as its destination: the successor imports the predecessor's list instead, which carries the task with its pool mark.
	assert.equal(ok.isError, true, "a move file is the claimant's own");
	const snap = join(mkdtempSync(join(tmpdir(), "sb-fence-snap-")), "list.json");
	writeFileSync(snap, JSON.stringify({ v: 1, sessionId: "old-1", nextId: 2, tasks: [{ id: 1, uid: "t_aaaaaaaaaa", subject: "w", status: "pending", metadata: { pool: { key, item: it.id, claim: 1 } } }] }));
	const imp = await m.call("todo", { action: "import", path: snap });
	assert.equal(imp.isError, false, text(imp));
	// A handover under way: only the heir mark says who the head is.
	const it2 = postItem(world.stateDir, { project: r.sb, task: { subject: "w2" }, by: "boss", now: NOW() });
	claimItem(world.stateDir, key, it2.id, { by: "old-2", now: NOW() });
	writeHeir(world.stateDir, "old-2", "new-2", NOW());
	const { m: n2 } = await mainAt("new-2", r.sb);
	writeFileSync(snap, JSON.stringify({ v: 1, sessionId: "old-2", nextId: 2, tasks: [{ id: 1, uid: "t_bbbbbbbbbb", subject: "w2", status: "pending", metadata: { pool: { key, item: it2.id, claim: 1 } } }] }));
	const imp2 = await n2.call("todo", { action: "import", path: snap });
	assert.equal(imp2.isError, false, text(imp2));
});

test("a fork move of a claimed todo makes the fork's main the holder; completing it writes done once; a standing item's next due is done plus every", async () => {
	const r = repos(), { m } = await mainAt("m1", r.sb), key = poolKey(r.sb).key, it = postItem(world.stateDir, { project: r.sb, task: { subject: "w" }, by: "boss", now: NOW() });
	const got = claimItem(world.stateDir, key, it.id, { by: "m1", now: NOW() });
	assert.ok(!("refusal" in got));
	await m.call("todo", { action: "import", path: got.file, append: true });
	const moved = await m.call("todo", { action: "move", ids: [1], to: "fork-1" });
	assert.equal(moved.isError, false, text(moved));
	assert.equal(readItem(world.stateDir, key, it.id)!.claim!.by, "fork-1");
	assert.deepEqual(openStore(storeDirFor(r.sb).dir).get(it.id)!.local.holder, { kind: "session", session: "fork-1", todo: true }, "RV2-F001: the record's holder moves with the claim (handOp)");
	const { m: f } = await mainAt("fork-1", r.sb);
	const imp = await f.call("todo", { action: "import", path: (moved.result.details as { movePath: string }).movePath, append: true });
	assert.equal(imp.isError, false, text(imp));
	await f.call("todo", { action: "update", id: 1, status: "completed" });
	const done = readItem(world.stateDir, key, it.id)!;
	assert.equal(done.state, "done");
	assert.equal(done.history.filter((h) => h.what === "done").length, 1);
	await f.call("todo", { action: "update", id: 1, metadata: { again: true } });
	assert.equal(readItem(world.stateDir, key, it.id)!.history.filter((h) => h.what === "done").length, 1, "once");
	const s = postItem(world.stateDir, { project: r.sb, task: { subject: "nightly" }, by: "boss", now: NOW(), every: 3_600_000 });
	const sc = claimItem(world.stateDir, key, s.id, { by: "fork-1", now: NOW() });
	assert.ok(!("refusal" in sc));
	await f.call("todo", { action: "import", path: sc.file, append: true });
	const before = Date.now();
	await f.call("todo", { action: "update", id: 2, status: "completed" });
	const st = readItem(world.stateDir, key, s.id)!;
	assert.equal(st.state, "open");
	assert.ok(st.due! >= before + 3_600_000 && st.due! <= Date.now() + 3_600_000);
	assert.equal(st.runs, 1);
});

test("F001: a handover's claim survives the old main's close: the claim moves to the successor before the role record goes", async () => {
	const r = repos(), key = poolKey(r.sb).key, it = postItem(world.stateDir, { project: r.sb, task: { subject: "w" }, by: "boss", now: NOW() });
	const a = world.agent({ id: "old-a", name: "main a", pane: "wa:p1", tab: "wa:t1" });
	a.cwd = r.sb;
	a.entries.push({ customType: "straw-boss", data: { successor: { pane: "wa:p9", tab: "wa:t9", at: 1, main: "new-b", took: 2 } } });
	await a.start();
	await a.promote();
	claimItem(world.stateDir, key, it.id, { by: "old-a", now: NOW() });
	await a.command("close");
	await a.stop("quit");
	assert.equal(readItem(world.stateDir, key, it.id)!.claim!.by, "new-b");
});

test("F004: after a handover only the lineage head holds the claim, not the old holder", async () => {
	const { holdsFor } = await import("../src/pool/lineage.ts");
	handed("old-4", "new-4");
	assert.equal(holdsFor(world.stateDir, "old-4", "new-4"), true);
	assert.equal(holdsFor(world.stateDir, "old-4", "old-4"), false);
	assert.equal(holdsFor(world.stateDir, "solo-4", "solo-4"), true, "a holder that never handed over is its own head");
});

test("F008: moving a claimed todo to pool is refused with a hint to pool return; the item stays one", async () => {
	const r = repos(), { m, ledger } = await mainAt("m8", r.sb), key = poolKey(r.sb).key, it = postItem(world.stateDir, { project: r.sb, task: { subject: "w" }, by: "boss", now: NOW() });
	const got = claimItem(world.stateDir, key, it.id, { by: "m8", now: NOW() });
	assert.ok(!("refusal" in got));
	await m.call("todo", { action: "import", path: got.file, append: true });
	const mv = await m.call("todo", { action: "move", ids: [1], to: "pool" });
	assert.equal(mv.isError, true, text(mv));
	assert.match(text(mv), /pool return/);
	assert.equal(ledger.state.tasks[0]!.status, "pending");
	assert.equal(readItem(world.stateDir, key, it.id)!.claim!.by, "m8");
});

test("F011: todo clear is refused while the list holds a current claim", async () => {
	const r = repos(), { m, ledger } = await mainAt("m11", r.sb), key = poolKey(r.sb).key, it = postItem(world.stateDir, { project: r.sb, task: { subject: "w" }, by: "boss", now: NOW() });
	const got = claimItem(world.stateDir, key, it.id, { by: "m11", now: NOW() });
	assert.ok(!("refusal" in got));
	await m.call("todo", { action: "import", path: got.file, append: true });
	const cl = await m.call("todo", { action: "clear" });
	assert.equal(cl.isError, true, text(cl));
	assert.match(text(cl), /pool return/);
	assert.equal(ledger.state.tasks.length, 1);
});

test("F013: a stale copy cannot shed the fence by setting its pool mark to null", async () => {
	const r = repos(), { m } = await mainAt("m13", r.sb), key = poolKey(r.sb).key, it = postItem(world.stateDir, { project: r.sb, task: { subject: "w" }, by: "boss", now: NOW() });
	const got = claimItem(world.stateDir, key, it.id, { by: "m13", now: NOW() });
	assert.ok(!("refusal" in got));
	await m.call("todo", { action: "import", path: got.file, append: true });
	returnItem(world.stateDir, key, it.id, { n: 1, now: NOW(), why: "lease" });
	claimItem(world.stateDir, key, it.id, { by: "other", now: NOW() });
	const upd = await m.call("todo", { action: "update", id: 1, metadata: { pool: null } });
	assert.equal(upd.isError, true, text(upd));
	assert.match(text(upd), /stale/);
});

test("R2-F001: a claim taken before a rotation follows a later handover: X rotates into A, A hands over to B, A closes, B keeps it", async () => {
	const r = repos(), key = poolKey(r.sb).key, it = postItem(world.stateDir, { project: r.sb, task: { subject: "w" }, by: "boss", now: NOW() });
	handed("x-r2", "old-a2", true);
	const a = world.agent({ id: "old-a2", name: "main a2", pane: "wa2:p1", tab: "wa2:t1" });
	a.cwd = r.sb;
	a.entries.push({ customType: "straw-boss", data: { successor: { pane: "wa2:p9", tab: "wa2:t9", at: 1, main: "new-b2", took: 2 } } });
	await a.start();
	await a.promote();
	claimItem(world.stateDir, key, it.id, { by: "x-r2", now: NOW() });
	await a.command("close");
	await a.stop("quit");
	assert.equal(readItem(world.stateDir, key, it.id)!.claim!.by, "new-b2");
});

test("R2-F006: todo clear passes when the list holds only stale copies whose claim went back", async () => {
	const r = repos(), { m, ledger } = await mainAt("m26", r.sb), key = poolKey(r.sb).key, it = postItem(world.stateDir, { project: r.sb, task: { subject: "w" }, by: "boss", now: NOW() });
	const got = claimItem(world.stateDir, key, it.id, { by: "m26", now: NOW() });
	assert.ok(!("refusal" in got));
	await m.call("todo", { action: "import", path: got.file, append: true });
	returnItem(world.stateDir, key, it.id, { n: 1, now: NOW(), why: "lease" });
	const cl = await m.call("todo", { action: "clear" });
	assert.equal(cl.isError, false, text(cl));
	assert.equal(ledger.state.tasks.length, 0);
});
