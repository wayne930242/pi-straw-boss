import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { openStore, storeDirFor } from "@weihung1017/work-store";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { World } from "./fakes.ts";
import { attachLedger } from "./ledger-fake.ts";
import { repos } from "./topic-fixture.ts";
import { claimItem, poolKey, postItem, purgeItems, readItem, readItems, returnItem, updateItem } from "../src/pool/store.ts";

// The pool's store (docs/specs/2026-12-02-todo-pool.md §2, §4 "The call"): one key per repository, items written under their lock, the claim file a `todo/move-v1` the ledger imports with every field, and
// two claimants that race: exactly one wins.

let world = new World();
afterEach(async () => {
	await world.stopAll();
	world = new World();
});
const NOW = 1_764_633_600_000;
const state = () => mkdtempSync(join(tmpdir(), "sb-pool-"));

test("a linked worktree and its main checkout give one key; a folder in no checkout is its own", () => {
	const r = repos();
	assert.equal(poolKey(r.wt).key, poolKey(r.sb).key);
	assert.equal(poolKey(join(r.sb, "apps", "fe2")).key, poolKey(r.sb).key);
	assert.notEqual(poolKey(r.ttt).key, poolKey(r.sb).key);
	assert.equal(poolKey(r.plain).project, r.plain);
	assert.match(poolKey(r.sb).key, /^[0-9a-f]{16}$/);
});

test("two processes claim one item: exactly one wins, the other is refused naming the holder", async () => {
	const dir = state(), r = repos(), it = postItem(dir, { project: r.sb, task: { subject: "race" }, by: "session:p", now: NOW });
	const store = fileURLToPath(new URL("../src/pool/store.ts", import.meta.url)), key = poolKey(r.sb).key;
	const one = (by: string) => new Promise<string>((resolve) => {
		const code = `import { claimItem } from ${JSON.stringify(store)}; const r = claimItem(${JSON.stringify(dir)}, ${JSON.stringify(key)}, ${JSON.stringify(it.id)}, { by: ${JSON.stringify(by)}, now: Date.now() }); process.stdout.write("refusal" in r ? "refused: " + r.refusal : "won");`;
		const c = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
		let out = "";
		c.stdout.on("data", (b) => (out += b));
		c.on("close", () => resolve(out));
	});
	const outs = await Promise.all([one("s-a"), one("s-b")]);
	assert.equal(outs.filter((o) => o === "won").length, 1, outs.join(" | "));
	const lost = outs.find((o) => o !== "won")!, holder = readItem(dir, key, it.id)!.claim!.by;
	assert.ok(lost.includes(holder), `${lost} names ${holder}`);
});

test("the claim file imports through the ledger with every field; origin is pool:<key>; a uid the claimant holds gets a fresh one", async () => {
	const dir = state(), r = repos(), moves = mkdtempSync(join(tmpdir(), "sb-pool-moves-"));
	const task = { uid: "t_abcdefghij", subject: "Port the parser", description: "the long story", anchor: "npm test -- parser", points: 2, owner: "w1", evidence: [{ command: "npm test -- parser", sha: "c986d17a", result: "fail" as const, at: "2026-12-01T10:00:00.000Z" }], metadata: { boundBranch: { repo: `${r.sb}/.git`, ref: "feat/parser", start: "5f0c" }, herdr: { runs: [{ id: "r1" }] }, ticket: "MP-123" } };
	const it = postItem(dir, { project: r.sb, task, by: "session:p", now: NOW }), key = poolKey(r.sb).key;
	const m = world.agent({ id: "claimer-1", pane: "wA:p1", tab: "wA:t1" });
	const ledger = attachLedger(m, moves);
	await m.start();
	const got = claimItem(dir, key, it.id, { by: m.id, now: NOW });
	assert.ok(!("refusal" in got));
	const moved = JSON.parse(readFileSync(got.file, "utf8"));
	assert.deepEqual([moved.kind, moved.from, moved.to], ["todo/move-v1", `pool:${key}`, m.id]);
	const res = await m.call("todo", { action: "import", path: got.file, append: true });
	assert.equal(res.isError, false, JSON.stringify(res.result));
	const t = ledger.state.tasks[0]! as unknown as Record<string, unknown>;
	for (const f of ["uid", "subject", "description", "anchor", "points", "owner", "evidence"] as const) assert.deepEqual(t[f], (task as Record<string, unknown>)[f], f);
	assert.deepEqual((t.metadata as Record<string, unknown>).boundBranch, task.metadata.boundBranch);
	assert.deepEqual((t.metadata as Record<string, unknown>).herdr, task.metadata.herdr);
	assert.deepEqual((t.metadata as Record<string, unknown>).pool, { key, item: it.id, claim: 1 });
	assert.deepEqual(t.origin, { session: `pool:${key}`, id: 1 });
	// The item back, then claimed by a list that already holds that uid: a fresh one.
	returnItem(dir, key, it.id, { n: 1, now: NOW + 1, why: "test" });
	const again = claimItem(dir, key, it.id, { by: m.id, now: NOW + 2, uids: new Set(["t_abcdefghij"]) });
	assert.ok(!("refusal" in again));
	const t2 = JSON.parse(readFileSync(again.file, "utf8")).tasks[0];
	assert.notEqual(t2.uid, "t_abcdefghij");
	assert.match(t2.uid, /^t_[a-z2-7]{10}$/);
	assert.equal(t2.metadata.pool.claim, 2);
});

test("history keeps 20 lines; done and dropped items are purged after 7 days", () => {
	const dir = state(), r = repos(), key = poolKey(r.sb).key, it = postItem(dir, { project: r.sb, task: { subject: "h" }, by: "boss", now: NOW });
	for (let i = 0; i < 15; i++) {
		const c = claimItem(dir, key, it.id, { by: `s${i}`, now: NOW + i });
		assert.ok(!("refusal" in c));
		returnItem(dir, key, it.id, { n: i + 1, now: NOW + i, why: "again" });
	}
	assert.equal(readItem(dir, key, it.id)!.history.length, 20);
	const gone = postItem(dir, { project: r.sb, task: { subject: "x" }, by: "boss", now: NOW });
	const c = claimItem(dir, key, gone.id, { by: "s", now: NOW });
	assert.ok(!("refusal" in c));
	returnItem(dir, key, gone.id, { n: 1, now: NOW, why: "x", drop: true });
	purgeItems(dir, NOW + 8 * 86_400_000);
	assert.equal(readItem(dir, key, gone.id), undefined);
	assert.ok(!existsSync(c.file), "its claim files go with it");
	assert.equal(readItems(dir, key).length, 1);
});

test("F014: a standing item returned on any path (a script, a failed open) counts its returns and is held at the third", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-f14-")), r = repos(), key = poolKey(r.sb).key, now = Date.now();
	const it = postItem(dir, { project: r.sb, task: { subject: "nightly" }, by: "boss", now, every: 86_400_000 });
	for (let i = 1; i <= 3; i++) {
		const got = claimItem(dir, key, it.id, { by: "script:cron", now: now + i, pid: process.pid });
		assert.ok(!("refusal" in got), JSON.stringify(got));
		returnItem(dir, key, it.id, { n: got.n, now: now + i, why: "returned by script" });
	}
	const back = readItem(dir, key, it.id)!;
	assert.equal(back.returns, 3);
	assert.ok(back.held, "held after three returns");
});

test("F012: an item lock is taken over only from an exited owner, never for its age, and a live owner's lock is never removed", async () => {
	const { mkdirSync, writeFileSync, utimesSync } = await import("node:fs");
	const touch = (dir: string, key: string, id: string, v: number) => updateItem(dir, key, id, undefined, (x) => ({ ...x, runs: v }))?.runs; // the record lock comes with the store's transact (work-store 0.2.0 has no public lock)
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-f12-")), r = repos(), key = poolKey(r.sb).key, it = postItem(dir, { project: r.sb, task: { subject: "w" }, by: "boss", now: Date.now() });
	const lock = join(storeDirFor(r.sb).dir, "locks", `${it.id}.lock`), old = new Date(Date.now() - 3600_000); // the work store's record lock (docs/specs/2026-12-11-work-store.md §5)
	// A live owner (this process, another call's token), an hour old: not broken.
	mkdirSync(lock, { recursive: true });
	writeFileSync(join(lock, "owner"), JSON.stringify({ pid: process.pid, token: "other", host: hostname() }));
	utimesSync(lock, old, old);
	assert.throws(() => touch(dir, key, it.id, 1), /locked/);
	assert.ok(existsSync(join(lock, "owner")), "the live owner's lock stays");
	// An exited owner: taken over at once.
	writeFileSync(join(lock, "owner"), JSON.stringify({ pid: 2 ** 22 + 12345, token: "dead", host: hostname() }));
	assert.equal(touch(dir, key, it.id, 7), 7);
	assert.equal(existsSync(lock), false);
});

test("F019: a return for 'not imported' re-checks the import under the lock, so an import that landed meanwhile keeps the claim", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-f19-")), r = repos(), key = poolKey(r.sb).key, now = Date.now();
	const it = postItem(dir, { project: r.sb, task: { subject: "w" }, by: "boss", now });
	const got = claimItem(dir, key, it.id, { by: "m19", now });
	assert.ok(!("refusal" in got));
	updateItem(dir, key, it.id, got.n, (x) => ({ ...x, claim: { ...x.claim!, imported: now + 1 } }));
	assert.equal(returnItem(dir, key, it.id, { n: got.n, now: now + 2, why: "not imported in 30 min", unlessImported: true }), undefined);
	assert.equal(readItem(dir, key, it.id)!.state, "claimed");
});

test("R2-F004: a lock whose owner pid was reused (its start differs) is taken over", async () => {
	const { startedLater } = await import("../src/startof.ts");
	const { mkdirSync, writeFileSync } = await import("node:fs");
	await startedLater(process.pid);
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-r2f4-")), r = repos(), key = poolKey(r.sb).key, it = postItem(dir, { project: r.sb, task: { subject: "w" }, by: "boss", now: Date.now() });
	const lock = join(storeDirFor(r.sb).dir, "locks", `${it.id}.lock`);
	mkdirSync(lock, { recursive: true });
	writeFileSync(join(lock, "owner"), JSON.stringify({ pid: process.pid, token: "before-reboot", host: hostname(), start: process.platform === "linux" ? { kind: "linux-boot-tick", value: "another-boot:1" } : { kind: "ps-lstart-utc", value: "Fri Jan  1 00:00:00 1999" } }));
	assert.equal(updateItem(dir, key, it.id, undefined, (x) => ({ ...x, runs: 5 }))?.runs, 5);
});

test("RV-F003: a hand-on moves the record's session holder through handOp in one locked chain, and the sidecar claim follows", async () => {
	const { handOnClaims } = await import("../src/pool/lineage.ts");
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-hand-")), r = repos(), key = poolKey(r.sb).key, now = Date.now();
	const it = postItem(dir, { project: r.sb, task: { subject: "w" }, by: "boss", now });
	const got = claimItem(dir, key, it.id, { by: "m-closing", now });
	assert.ok(!("refusal" in got));
	handOnClaims(dir, "m-closing", "m-heir", now + 1);
	const record = openStore(storeDirFor(r.sb).dir).get(it.id)!;
	assert.deepEqual(record.local.holder, { kind: "session", session: "m-heir" });
	assert.equal(record.local.log?.at(-1)?.what, "handed", "the line handOp writes");
	const back = readItem(dir, key, it.id)!;
	assert.deepEqual([back.state, back.claim?.by, back.claim?.n], ["claimed", "m-heir", got.n]);
});

test("RV-F004: the pool takes no store-internal lock: the record lock comes with create's before, transact and transactSteps, the store lock with exclusive", () => {
	const dir = fileURLToPath(new URL("../src/pool/", import.meta.url));
	for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts"))) assert.doesNotMatch(readFileSync(join(dir, f), "utf8"), /\bwithLock\b/, `src/pool/${f}`);
});

test("RV2-F003: a dead sideLock is broken by one taker at a time: a live taker's break folder holds the others off", async () => {
	const { sideLock } = await import("../src/pool/side.ts");
	const { mkdirSync, writeFileSync } = await import("node:fs");
	const dir = mkdtempSync(join(tmpdir(), "sb-sidelock-")), id = "p_aaaaaaaaaa", lock = join(dir, `${id}.lock`), dead = 2 ** 22 + 12345;
	mkdirSync(lock, { recursive: true });
	writeFileSync(join(lock, "owner"), JSON.stringify({ pid: dead, token: "dead" }));
	mkdirSync(`${lock}.break`);
	writeFileSync(join(`${lock}.break`, "owner"), JSON.stringify({ pid: process.pid, token: "live-taker" }));
	assert.throws(() => sideLock(dir, id, () => 1), /held/);
	assert.equal(JSON.parse(readFileSync(join(lock, "owner"), "utf8")).token, "dead", "the dead lock is the live taker's to break");
	writeFileSync(join(`${lock}.break`, "owner"), JSON.stringify({ pid: dead, token: "dead-taker" }));
	assert.equal(sideLock(dir, id, () => 7), 7, "a dead taker's break is taken over too");
	assert.deepEqual([existsSync(lock), existsSync(`${lock}.break`)], [false, false]);
});

test("RV2-F005: handItem writes nothing for a claim that changed: returned and claimed again, or already the heir's", async () => {
	const { handItem } = await import("../src/pool/store.ts");
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-hand2-")), r = repos(), key = poolKey(r.sb).key, now = Date.now();
	const it = postItem(dir, { project: r.sb, task: { subject: "w" }, by: "boss", now });
	const one = claimItem(dir, key, it.id, { by: "m-a", now });
	assert.ok(!("refusal" in one));
	returnItem(dir, key, it.id, { n: one.n, now: now + 1, why: "back" });
	const two = claimItem(dir, key, it.id, { by: "m-b", now: now + 2 });
	assert.ok(!("refusal" in two));
	const store = () => openStore(storeDirFor(r.sb).dir), before = store().get(it.id)!.updated;
	assert.equal(handItem(dir, key, it.id, one.n, "m-heir", now + 3), undefined, "claim 1 is gone");
	assert.equal(handItem(dir, key, it.id, two.n, "m-b", now + 3), undefined, "m-b holds it already");
	assert.deepEqual([store().get(it.id)!.updated, store().get(it.id)!.local.holder], [before, { kind: "session", session: "m-b" }]);
	assert.equal(readItem(dir, key, it.id)!.claim?.by, "m-b");
});

test("RV2-F006: a busy item's text names the item only; the lock's path, host and pid stay out of it", async () => {
	const { mkdirSync, writeFileSync } = await import("node:fs");
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-busy-")), r = repos(), key = poolKey(r.sb).key, it = postItem(dir, { project: r.sb, task: { subject: "w" }, by: "boss", now: Date.now() });
	const lock = join(storeDirFor(r.sb).dir, "locks", `${it.id}.lock`);
	mkdirSync(lock, { recursive: true });
	writeFileSync(join(lock, "owner"), JSON.stringify({ pid: process.pid, token: "other", host: hostname() }));
	const { lockWait } = await import("../src/pool/store.ts"), was = lockWait.ms;
	lockWait.ms = 0;
	try { assert.throws(() => updateItem(dir, key, it.id, undefined, (x) => ({ ...x, runs: 1 })), (e: Error) => e.message === `pool item ${it.id} stays locked by another sb or ttt process; try again`); } finally { lockWait.ms = was; }
});

test("work-store 0.2.1: a record pool offered to named sessions (local.reach) stays in sb's reads, writes and links", async () => {
	const { poolLinks } = await import("../src/pool/store.ts");
	const dir = mkdtempSync(join(tmpdir(), "sb-pool-reach-")), r = repos(), key = poolKey(r.sb).key, now = Date.now();
	const it = postItem(dir, { project: r.sb, task: { subject: "offered" }, by: "boss", now });
	const store = openStore(storeDirFor(r.sb).dir);
	store.transact(it.id, "pool", (x) => ({ ...x, local: { ...x.local, reach: "offered" } }));
	assert.equal(store.get(it.id), undefined, "the store hides it from a reader that does not ask");
	assert.equal(readItem(dir, key, it.id)?.id, it.id);
	assert.deepEqual(readItems(dir, key).map((x) => x.id), [it.id]);
	assert.equal(updateItem(dir, key, it.id, undefined, (x) => ({ ...x, runs: 3 }))?.runs, 3);
	assert.equal(store.get(it.id, { reach: true })?.local.reach, "offered", "sb's write keeps the reach");
	assert.equal(poolLinks(dir, key)(`item:${it.id}`), "open");
});
