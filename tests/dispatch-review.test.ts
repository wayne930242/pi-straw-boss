import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Dispatched, mayOffer, newDispatch, returnedNotice, withGiveBack, withOffer, withOutcome } from "../src/pool/dispatch.ts";
import { poolKey, postItemOnce } from "../src/pool/store.ts";
import { runTool, type ToolHost } from "../src/server/runtools.ts";
import { repos } from "./topic-fixture.ts";

// Tower dispatch, the whole-branch review's findings (TD-F001…F013), each with the case only its fix turns green.

const T = "sb-tower-wa", NOW = Date.parse("2026-12-11T10:00:00Z");
const made = (cwd: string, project = cwd) => newDispatch({ event: `e-${Math.random()}`, requester: { id: "req" }, tower: T, body: "Port it", cwd, project, now: NOW, uid: "t_dddddddddd" });

test("TD-F001: a server tower run's board_read lists the dispatched items (A1: towers see them)", async () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-td-f001-")), r = repos();
	const it = postItemOnce(dir, made(r.sb, poolKey(r.sb).project)).item;
	const host = { boardDir: join(dir, "board"), now: () => NOW, identity: T, who: { workspace: "wA" }, reach: { read: async () => ({ sessions: [], ps: [] }) }, link: async () => ({ ok: false, code: "no-holder" }), server: {} } as unknown as ToolHost;
	const got = JSON.parse((await runTool(host, "local", "board_read", { scope: "local" })).text) as { pool?: { id: string }[] };
	assert.deepEqual(got.pool?.map((x) => x.id), [it.id]);
});

test("TD-F002: a round-2 decline is told as a decline, never as a holder's give-back", () => {
	let it: Dispatched = withOffer(made("/r"), { to: "m1", at: NOW, by: "run", dlv: "d1", tower: T });
	it = withOutcome(it, "accepted", NOW + 1);
	it = withGiveBack(it, NOW + 2, "not my scope: x");
	assert.match(returnedNotice(it), /its holder gave it back \(not my scope: x\), so round 2 starts/);
	it = withOffer(it, { to: "m2", at: NOW + 3, by: "run", dlv: "d2", tower: T });
	it = withOutcome(it, "declined", NOW + 4, "too big");
	const text = returnedNotice(it);
	assert.doesNotMatch(text, /gave it back/);
	assert.match(text, /declined it \(too big\)\. It is never offered again this round/);
	assert.ok(mayOffer(it, "m3", T, () => [], NOW + 5), "the code refuses a second offer this round, as the notice says");
});

// The minute look's cases: a pool of one dispatched item and a host that records what it sends.
import { claimItem, readItem, returnItem, updateItem } from "../src/pool/store.ts";
import { dispatchLook, type LookHost } from "../src/server/dispatch.ts";
const pool = (offer?: { to: string; at: number; queued?: true }) => {
	const dir = mkdtempSync(join(tmpdir(), "sb-td-look-")), r = repos(), key = poolKey(r.sb).key;
	let it: Dispatched = made(r.sb, poolKey(r.sb).project);
	if (offer) it = withOffer(it, { to: offer.to, at: offer.at, by: "run", dlv: "d1", tower: T });
	if (offer?.queued) it = { ...it, dispatch: { ...it.dispatch, offers: it.dispatch.offers.map((o) => ({ ...o, queued: true as const })) } };
	postItemOnce(dir, it);
	const sent: { how: string; to: string; text: string; item?: string }[] = [], books: { text: string }[] = [];
	const host = (now: number, o: Partial<LookHost> = {}): LookHost => ({ stateDir: dir, now: () => now, live: () => new Set(["m1", "req", T]), note: async (to, text) => (sent.push({ how: "note", to, text }), true), tell: async (to, text) => (sent.push({ how: "tell", to, text }), true), offer: async (to, text, item) => (sent.push({ how: "offer", to, text, item }), true), tellTower: async () => false, log: () => {}, book: (e) => void books.push(e), ...o });
	return { dir, key, id: it.id, sent, books, host, read: () => readItem(dir, key, it.id) as Dispatched };
};

test("TD-F007: a no-room return and an opener that never joined start no new round and leave no pending offer", () => {
	const a = pool({ to: "m1", at: NOW });
	const got = claimItem(a.dir, a.key, a.id, { by: "m1", now: NOW + 1 });
	assert.ok(!("refusal" in got));
	returnItem(a.dir, a.key, a.id, { n: got.n, now: NOW + 2, why: "no room on the device", release: true });
	assert.deepEqual([a.read().state, a.read().dispatch.round, a.read().dispatch.offers.some((o) => o.outcome === undefined)], ["open", 1, false]);
	assert.doesNotMatch(returnedNotice(a.read()), /gave it back/);
	const b = pool();
	const opened = claimItem(b.dir, b.key, b.id, { by: "o1", now: NOW + 1, opening: NOW + 60_000 });
	assert.ok(!("refusal" in opened));
	returnItem(b.dir, b.key, b.id, { n: opened.n, now: NOW + 120_000, why: "its holder closed", release: true });
	assert.deepEqual([b.read().state, b.read().dispatch.round, b.read().dispatch.returned?.why], ["open", 1, "the open failed"]);
});

test("TD-F006: a late accept after a decline is taken: the requester's second line and the logbook's accepted", async () => {
	const a = pool({ to: "m1", at: NOW });
	updateItem(a.dir, a.key, a.id, undefined, (x) => withOutcome(x as Dispatched, "declined", NOW + 1, "busy"));
	assert.ok(!("refusal" in claimItem(a.dir, a.key, a.id, { by: "m1", now: NOW + 2 })));
	await dispatchLook(a.host(NOW + 3)); await dispatchLook(a.host(NOW + 4));
	assert.equal(a.sent.filter((s) => s.to === "req" && /took pool item/.test(s.text)).length, 1);
	assert.equal(a.books.filter((b) => /^accepted /.test(b.text)).length, 1);
});

test("TD-F012: a tower's drop of an item with a pending offer tells the offered main once", async () => {
	const a = pool({ to: "m1", at: NOW });
	updateItem(a.dir, a.key, a.id, undefined, (x) => ({ ...x, state: "dropped", history: [...x.history, { at: NOW + 1, what: "dropped", by: T }] }));
	await dispatchLook(a.host(NOW + 2)); await dispatchLook(a.host(NOW + 3));
	assert.deepEqual(a.sent.filter((s) => /is void/.test(s.text)).map((s) => s.to), ["m1"]);
});

test("TD-F004: the resident pi tower's queued offer goes as kind=dispatch with its item, times out 15 min after its post, and the return reaches the tower's session", async () => {
	const a = pool({ to: "m1", at: NOW, queued: true });
	await dispatchLook(a.host(NOW + 60_000));
	assert.deepEqual(a.sent.map((s) => [s.how, s.to, s.item]), [["offer", "m1", a.id]]);
	const b = pool({ to: "m1", at: NOW, queued: true });
	await dispatchLook(b.host(NOW + 16 * 60_000));
	assert.equal(b.sent.some((s) => s.how === "offer"), false, "an offer 15 min past its post is not sent");
	assert.equal(b.read().dispatch.offers[0]!.outcome, "timeout");
	await dispatchLook(b.host(NOW + 17 * 60_000));
	assert.ok(b.sent.some((s) => s.to === T && /^dispatch_returned: /.test(s.text)), JSON.stringify(b.sent));
});

import { lookupOwners } from "../src/ownersources.ts";
import { pushItem } from "../src/pool/away.ts";
test("TD-F008, TD-F009: the owner lookup leaves a dispatched item out, and no device push takes one", async () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-td-f008-")), r = repos(), key = poolKey(r.sb).key;
	const it = postItemOnce(dir, newDispatch({ event: "e-mp9", requester: { id: "req" }, tower: T, body: "MP-9 fix the parser", cwd: r.sb, project: poolKey(r.sb).project, now: NOW, uid: "t_dddddddddd" })).item;
	const got = await lookupOwners({ ticket: "MP-9", key: "MP-9" }, { stateDir: dir, now: NOW, sleep: () => new Promise(() => {}) });
	assert.equal(JSON.stringify(got).includes(it.id), false, JSON.stringify(got));
	updateItem(dir, key, it.id, undefined, (x) => ({ ...withOffer(x as Dispatched, { to: "m1", at: NOW, by: "run", dlv: "d1", tower: T }), for: { session: "m1", until: NOW + 15 * 60_000 } })); // its offer pending
	const sent: unknown[] = [];
	await pushItem({ stateDir: dir, key, id: it.id, target: { team: "t1", device: "d1", label: "box" }, now: NOW, send: async (...a) => void sent.push(a) }).catch(() => undefined);
	assert.deepEqual(sent, [], "a dispatched item never goes to a device (work store §8)");
	assert.equal(readItem(dir, key, it.id)?.state, "open");
});

import { writeFileSync } from "node:fs";
import { routeNotice } from "../src/server/topicroute.ts";
test("TD-F011: with pool.enabled false the route notice keeps 0.162's sentences, so its call works", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-td-f011-")), r = repos(), input = { stateDir: dir, net: { sessions: [], ps: [] }, workspace: "wA", from: { id: "01api", name: "api" }, route: r.sb };
	assert.match(routeNotice(input), /boss_open_main \{forward: "<event id>"/);
	writeFileSync(join(dir, "config.json"), JSON.stringify({ pool: { enabled: false } }));
	const off = routeNotice(input);
	assert.doesNotMatch(off, /forward: "<event id>"/);
	assert.match(off, /open one with boss_open_main \(the request verbatim, sender 01api, topic/);
});

import { releasesOnClose } from "../src/pool/dispatch.ts";
test("TD-F014: a resident pi tower's dispatch_returned names calls a pi tower has: boss_open_main with a request, pool unplaceable, and on a give-back only the open", async () => {
	const a = pool({ to: "m1", at: NOW });
	const got = claimItem(a.dir, a.key, a.id, { by: "m1", now: NOW + 1 });
	assert.ok(!("refusal" in got));
	await dispatchLook(a.host(NOW + 2)); // the accept
	returnItem(a.dir, a.key, a.id, { n: got.n, now: NOW + 3, why: "too big" });
	await dispatchLook(a.host(NOW + 4));
	const text = a.sent.find((s) => s.to === T && /^dispatch_returned: /.test(s.text))?.text ?? "";
	assert.match(text, new RegExp(`boss_open_main \\{"request":"Take pool item ${a.id}","pool":"${a.id}"`));
	assert.match(text, new RegExp(`pool \\{"action":"unplaceable","item":"${a.id}"`));
	assert.doesNotMatch(text, /pool_unplaceable|tower_reply|forward/);
});

test("TD-F015: an opener that never imported is a failed open; one that joined and imported, then closed, is a holder's give-back", () => {
	const a = pool();
	const opened = claimItem(a.dir, a.key, a.id, { by: "o1", now: NOW + 1, opening: NOW + 60_000 });
	assert.ok(!("refusal" in opened));
	assert.equal(releasesOnClose(a.read()), true, "never imported");
	updateItem(a.dir, a.key, a.id, opened.n, (x) => ({ ...x, claim: { ...x.claim!, imported: NOW + 2 } }));
	assert.equal(releasesOnClose(a.read()), false, "joined and imported");
});
