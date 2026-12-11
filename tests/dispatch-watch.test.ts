import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { repos } from "./topic-fixture.ts";
import type { MainCap, MainFacts } from "../src/capacity.ts";
import { writeHeir } from "../src/carry.ts";
import { recordPath } from "../src/roles.ts";
import { type Dispatched, newDispatch, withOffer, withOpened } from "../src/pool/dispatch.ts";
import { claimItem, poolKey, postItemOnce, readItem, returnItem, updateItem } from "../src/pool/store.ts";
import { offerDispatch } from "../src/server/dispatch.ts";
import { createPoolWatch, type PoolWatchDeps } from "../src/server/poolwatch.ts";

// Tower dispatch D3 (docs/specs/2026-12-11-tower-dispatch.md §7): the minute look decides each offer's outcome from the item file and the holder facts, tells the requester and the placing tower, and keeps a
// restart from repeating anything. The clock is the test's own.

const MIN = 60_000;
function world() {
	const r = repos(), dir = mkdtempSync(join(tmpdir(), "sb-dwatch-")), key = poolKey(r.sb).key;
	let now = 1_764_633_600_000;
	const notes: { to: string; text: string }[] = [], towers: { workspace?: string; text: string; key: string }[] = [], expects: string[] = [];
	const live = new Set<string>(["req", "m1", "other"]);
	const deps: PoolWatchDeps = {
		stateDir: dir, now: () => now, log: () => {}, tell: async () => true, note: async (to, text) => (notes.push({ to, text }), true), tellTower: async (workspace, text, k) => (towers.push({ workspace, text, key: k }), true),
		tellHead: async () => true, cwdOf: () => r.sb, live: () => live, towerWorkspace: (id) => (id === "sb-tower-wa" ? "wA" : undefined), nameOf: (id) => `name-${id}`, expect: (t, m) => void expects.push(`${t}>${m}`),
	};
	const facts: MainFacts[] = [], caps: MainCap[] = [];
	const post = (o: { to?: string; event?: string; tower?: boolean } = {}): Dispatched => {
		const made = newDispatch({ event: o.event ?? "ev1", requester: o.tower ? { id: "sb-tower-wb", tower: true, workspace: "Beta" } : { id: "req", name: "api" }, tower: "sb-tower-wa", body: "Port the parser", cwd: join(r.sb, "apps", "fe2"), project: poolKey(r.sb).project, now, uid: "t_aaaaaaaaaa" });
		return postItemOnce(dir, o.to ? withOffer(made, { to: o.to, at: now, by: "run", dlv: "0123456789abcdef", tower: "sb-tower-wa" }) : made).item as Dispatched;
	};
	const item = (id: string) => readItem(dir, key, id) as Dispatched;
	const tick = (watch = createPoolWatch(deps)) => watch.tick(facts, caps).then(() => watch);
	return { r, dir, key, deps, notes, towers, expects, live, post, item, tick, now: () => now, step: (ms: number) => void (now += ms) };
}

test("an offer unanswered at 14:59 stays, and at 15:00 returns once; with no act a second notice comes 2 hours later, and a restart repeats nothing", async () => {
	const w = world(), it = w.post({ to: "m1" });
	let watch = await w.tick();
	w.step(14 * MIN + 59_000);
	await w.tick(watch);
	assert.equal(w.towers.length, 0, "still pending at 14:59");
	assert.ok(w.item(it.id).for, "still the main's alone");
	w.step(1000);
	await w.tick(watch);
	assert.equal(w.towers.length, 1);
	assert.match(w.towers[0]!.text, /^dispatch_returned: p_[a-z2-7]{10} «Port the parser» for «api» \(session req\): m1 did not answer in 15 min\. It is never offered again this round\. Open a main for it: boss_open_main \{"pool":"p_/);
	assert.equal(w.towers[0]!.workspace, "wA");
	assert.equal(w.item(it.id).dispatch.offers[0]!.outcome, "timeout");
	assert.equal(w.item(it.id).for, undefined);
	watch = createPoolWatch(w.deps); // a restart
	await w.tick(watch);
	w.step(MIN);
	await w.tick(watch);
	assert.equal(w.towers.length, 1, "told once, across a restart");
	w.step(2 * 60 * MIN);
	await w.tick(watch);
	assert.equal(w.towers.length, 2, "told again 2 hours later");
	await w.tick(watch);
	assert.equal(w.towers.length, 2);
});

test("a decline returns within one look; a closed lineage at once; a dead one and a broker gap only at 15 minutes; a rotated one keeps its offer", async () => {
	const w = world(), a = w.post({ to: "m1", event: "a" });
	updateItem(w.dir, w.key, a.id, undefined, (x) => ({ ...x, declines: [{ by: "m1", at: w.now(), round: 0, why: "not my scope: parser" }] }));
	await w.tick();
	assert.match(w.towers.at(-1)!.text, /m1 declined it \(not my scope: parser\)/);
	assert.equal(w.notes.length, 0, "the requester hears nothing yet");
	const b = w.post({ to: "gone", event: "b" });
	await w.tick();
	assert.equal(w.item(b.id).dispatch.offers[0]!.outcome, "closed", "a session not live, with no role record or close-out, is closed");
	// A dead one: its role record is there.
	const file = join(w.dir, "sessions", "2026-12-02T00-00-00-000Z_dead1.jsonl");
	mkdirSync(join(w.dir, "sessions"), { recursive: true });
	mkdirSync(join(w.dir, "roles"), { recursive: true });
	writeFileSync(file, "");
	writeFileSync(recordPath(w.dir, file), JSON.stringify({ role: "main", pane: "w1:p9", tab: "w1:t9", workspace: "w1", file, at: 1 }));
	const c = w.post({ to: "dead1", event: "c" });
	// A rotated one: its successor is live.
	writeHeir(w.dir, "old1", "m1", w.now());
	const d = w.post({ to: "old1", event: "d" });
	await w.tick();
	assert.equal(w.item(c.id).dispatch.offers[0]!.outcome, undefined, "dead: left to the timeout");
	assert.equal(w.item(d.id).dispatch.offers[0]!.outcome, undefined, "rotated: kept");
	// A broker gap: nobody live.
	w.live.clear();
	const e = w.post({ to: "zz", event: "e" });
	await w.tick();
	assert.equal(w.item(e.id).dispatch.offers[0]!.outcome, undefined, "a broker gap returns nothing");
	w.step(15 * MIN);
	await w.tick();
	assert.equal(w.item(c.id).dispatch.offers[0]!.outcome, "timeout");
	assert.equal(w.item(e.id).dispatch.offers[0]!.outcome, "timeout");
});

test("an accept sends the requester one line and wakes no run; an opened main's claim sends the combined line; a tower requester gets none and expects the main", async () => {
	const w = world(), it = w.post({ to: "m1" });
	const got = claimItem(w.dir, w.key, it.id, { by: "m1", now: w.now() });
	assert.ok(!("refusal" in got), JSON.stringify(got));
	await w.tick();
	await w.tick();
	assert.deepEqual(w.notes.map((n) => n.to), ["req"]);
	assert.match(w.notes[0]!.text, /^sb: name-m1 took pool item p_[a-z2-7]{10} «Port the parser» as a todo; it sends you the result\.$/);
	assert.equal(w.towers.length, 0, "no run");
	// An opened main after a timeout.
	const b = w.post({ to: "m1", event: "b" });
	w.step(15 * MIN);
	await w.tick();
	updateItem(w.dir, w.key, b.id, undefined, (x) => withOpened(x as Dispatched, "o1", w.now()));
	const opened = claimItem(w.dir, w.key, b.id, { by: "o1", now: w.now(), opening: w.now() + 5 * MIN });
	assert.ok(!("refusal" in opened), JSON.stringify(opened));
	await w.tick();
	assert.equal(w.notes.length, 1, "not before the opened main runs");
	w.live.add("o1");
	await w.tick();
	await w.tick();
	assert.equal(w.notes.length, 2);
	assert.match(w.notes[1]!.text, /^sb: m1 did not answer in 15 min; the tower opened main name-o1 \(session o1\), which took it as a todo and sends you the result\.$/);
	// A tower requester: no line, the expect.
	const t = w.post({ to: "m1", event: "t", tower: true });
	claimItem(w.dir, w.key, t.id, { by: "m1", now: w.now() });
	await w.tick();
	assert.equal(w.notes.length, 2);
	assert.deepEqual(w.expects, ["sb-tower-wb>m1"]);
});

test("items start in round 1; the second give-back starts round 3, and the third (it would make round 4) holds the item and asks for a boss wait", async () => {
	const w = world(), it = w.post();
	assert.equal(it.dispatch.round, 1);
	const give = async (by: string) => {
		updateItem(w.dir, w.key, it.id, undefined, (x) => withOpened(x as Dispatched, by, w.now()));
		const got = claimItem(w.dir, w.key, it.id, { by, now: w.now(), opening: w.now() });
		assert.ok(!("refusal" in got), JSON.stringify(got));
		returnItem(w.dir, w.key, it.id, { n: got.n, now: w.now(), why: `${by} gave up` });
		await w.tick();
	};
	await give("o1");
	assert.equal(w.item(it.id).dispatch.round, 2);
	assert.match(w.towers.at(-1)!.text, /its holder gave it back \(o1 gave up\), so round 2 starts/);
	await give("o2");
	assert.equal(w.item(it.id).dispatch.round, 3);
	assert.equal(w.item(it.id).dispatch.held, undefined, "the second give-back does not hold it");
	await give("o3");
	assert.equal(w.item(it.id).dispatch.round, 3, "never round 4");
	assert.ok(w.item(it.id).dispatch.held);
	assert.match(w.towers.at(-1)!.text, /held for the boss: record a wait for the boss/);
	assert.equal(w.towers.length, 3);
	w.step(3 * 60 * MIN);
	await w.tick();
	assert.equal(w.towers.length, 3, "a held item is not told again");
});

test("offerDispatch posts once per event, refuses a second offer in the round, and marks a failed delivery as not counted", async () => {
	const w = world(), made = newDispatch({ event: "ev9", requester: { id: "req", name: "api" }, tower: "sb-tower-wa", body: "Port the parser", cwd: w.r.sb, project: poolKey(w.r.sb).project, now: w.now(), uid: "t_bbbbbbbbbb" });
	const posts: { to: string; dlv: string }[] = [];
	let status = "failed";
	const host = { stateDir: w.dir, now: w.now, identity: "sb-tower-wa", post: async (to: string, _t: string, x: { item: string; dlv: string }) => (posts.push({ to, dlv: x.dlv }), { status }), note: async () => true, log: () => {} };
	const failed = await offerDispatch(host, made, { id: "m1", name: "web" }, { by: "run", place: w.r.sb });
	assert.equal(failed.status, "failed");
	status = "sent";
	const ok = await offerDispatch(host, made, { id: "m1", name: "web" }, { by: "run", place: w.r.sb });
	assert.equal(ok.status, "sent", "the same main again after a failed delivery");
	const again = await offerDispatch(host, made, { id: "m1", name: "web" }, { by: "sb", place: w.r.sb });
	assert.equal(again.status, "sent", "a retry to the same main is the same offer");
	assert.equal(posts[1]!.dlv, posts[2]!.dlv);
	assert.equal(w.item(made.id).dispatch.offers.filter((o) => o.outcome !== "failed").length, 1);
	await assert.rejects(offerDispatch(host, made, { id: "m2", name: "x" }, { by: "run", place: w.r.sb }), /offered to m1 until/);
});
