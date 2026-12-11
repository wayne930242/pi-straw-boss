import assert from "node:assert/strict";
import { test } from "node:test";
import { CLAIM_IMPORT_MS, CLAIM_REMIND_MS, claimable, DEAD_HOLD_MS, idleFor, type Item, leaseVerdict, mayClaim, nextDue, offerKey, offerText, pickOffer, type PoolMain, unplaceableText, waitsText, waitsWhy } from "../src/pool/rule.ts";
/** No link reached: the store's links of an empty pool. */
const none = () => undefined;

// The pool's rules (docs/specs/2026-12-02-todo-pool.md §4, §6): which item may be claimed, by whom, which main is idle and offered, and what a claim's holder's state makes of the claim.

const NOW = 1_764_633_600_000, MIN = 60_000;
const item = (o: Partial<Item> = {}): Item => ({ v: 1, id: "p_aaaaaaaaaa", project: "/r/app", kind: "once", task: { subject: "Port the parser", points: 2 }, posted: { by: "session:s0", name: "api work", at: NOW - 12 * MIN }, state: "open", runs: 0, history: [], ...o });
const main = (o: Partial<PoolMain> = {}): PoolMain => ({ session: "m1", name: "db work", kind: "coordinator", tabMain: true, paneStatus: "idle", brokerIdle: true, doing: 0, ready: 0, runs: 0, covers: () => true, fits: () => true, offers: () => true, idleSince: NOW - 20 * MIN, ...o });

test("after and for gate claimability; a standing item waits for its due", () => {
	const dep = item({ id: "p_dep0000000", state: "open" }), it = item({ after: ["p_dep0000000"] });
	assert.equal(claimable(it, [dep, it], NOW, undefined, none), false, "its after is not done");
	assert.equal(claimable(it, [{ ...dep, state: "done" }, it], NOW, undefined, none), true);
	const directed = item({ for: { session: "m2", until: NOW + 5 * MIN } });
	assert.equal(claimable(directed, [directed], NOW, "m1", none), false, "directed at another main until its until");
	assert.equal(claimable(directed, [directed], NOW, "m2", none), true);
	assert.equal(claimable(directed, [directed], NOW + 6 * MIN, "m1", none), true, "anyone after until");
	const standing = item({ kind: "standing", every: 86_400_000, due: NOW + MIN });
	assert.equal(claimable(standing, [standing], NOW, undefined, none), false, "not before its due");
	assert.equal(claimable(standing, [standing], NOW + MIN, undefined, none), true);
	assert.equal(claimable(item({ state: "claimed" }), [], NOW, undefined, none), false);
	assert.equal(claimable(item({ state: "dropped" }), [], NOW, undefined, none), false);
});

test("a standing item's next due: done plus every; a return now; the third return in a row holds it two hours", () => {
	const s = item({ kind: "standing", every: 3_600_000 });
	assert.equal(nextDue(s, NOW, "done").due, NOW + 3_600_000);
	assert.deepEqual(nextDue(s, NOW, "returned"), { due: NOW, returns: 1 });
	assert.deepEqual(nextDue({ ...s, returns: 2 }, NOW, "returned"), { due: NOW + 2 * 3_600_000, returns: 3, held: true });
	assert.equal(nextDue(s, NOW, "done").returns, 0, "a done ends the streak");
});

test("idle: pane not working, broker idle, nothing doing or ready, nothing running, not paused or held; a busy main may still claim", () => {
	assert.equal(idleFor(main()), true);
	for (const busy of [{ paneStatus: "working" }, { brokerIdle: false }, { doing: 1 }, { ready: 1 }, { runs: 1 }, { paused: true }, { held: true }] as Partial<PoolMain>[]) assert.equal(idleFor(main(busy)), false, JSON.stringify(busy));
	assert.equal(mayClaim(main({ doing: 3, paneStatus: "working" }), item()), undefined, "a busy main may claim when it chooses");
});

test("who may claim: a coordinator; a standing main only standing items or items for it; never an integrator, worker, closing, rotating or uncovering main", () => {
	assert.equal(mayClaim(main(), item()), undefined);
	assert.match(mayClaim(main({ kind: "integrator" }), item())!, /integrator/);
	assert.match(mayClaim(main({ kind: "worker" }), item())!, /worker/);
	assert.match(mayClaim(main({ kind: "standing" }), item())!, /standing/);
	assert.equal(mayClaim(main({ kind: "standing" }), item({ kind: "standing", every: 3_600_000, due: NOW })), undefined);
	assert.equal(mayClaim(main({ kind: "standing" }), item({ for: { session: "m1", until: NOW + MIN } })), undefined);
	assert.match(mayClaim(main({ closing: true }), item())!, /closing|handed/);
	assert.match(mayClaim(main({ tabMain: false }), item())!, /main/);
	assert.match(mayClaim(main({ covers: () => false }), item())!, /topic/);
	assert.match(mayClaim(main({ fits: () => false }), item())!, /room|fit/);
	assert.match(mayClaim(main({ paused: true }), item())!, /quota/);
});

test("the offer: one idle main per item, longest idle first, among those whose topic covers its own targets; directed items to their main; one offer per main per look", () => {
	const a = item({ id: "p_aaaaaaaaaa", posted: { by: "x", at: NOW - 30 * MIN } }), b = item({ id: "p_bbbbbbbbbb", posted: { by: "x", at: NOW - 10 * MIN } });
	const m1 = main({ session: "m1", idleSince: NOW - 5 * MIN }), m2 = main({ session: "m2", idleSince: NOW - 50 * MIN }), m3 = main({ session: "m3", offers: () => false, idleSince: NOW - 90 * MIN }), busy = main({ session: "m4", paneStatus: "working", idleSince: NOW - 99 * MIN });
	const offers = pickOffer([a, b], [m1, m2, m3, busy], NOW, {}, none);
	assert.deepEqual(offers.map((o) => [o.item.id, o.main.session]), [["p_aaaaaaaaaa", "m2"], ["p_bbbbbbbbbb", "m1"]], "oldest item first, longest idle covering main; one per main");
	const directed = item({ id: "p_cccccccccc", for: { session: "m1", until: NOW + MIN } });
	assert.deepEqual(pickOffer([directed], [m1, m2], NOW, {}, none).map((o) => o.main.session), ["m1"]);
	assert.deepEqual(pickOffer([a], [main({ kind: "integrator" })], NOW, {}, none), [], "an integrator is never offered");
});

test("offers skip the poster, including after expiry and after return; explicit claims stay possible", () => {
	const poster = main({ session: "s0", idleSince: 0 }), other = main();
	for (const it of [item(), item({ for: { session: "m2", until: NOW - MIN } }), item({ claims: 1, last: { at: NOW, outcome: "returned" } })]) {
		assert.deepEqual(pickOffer([it], [poster, other], NOW, {}, none).map(o => o.main.session), [other.session]);
		assert.ok(claimable(it, [it], NOW, poster.session, none) && !mayClaim(poster, it));
	}
});

test("an item with no target of its own is offered to no main, and goes to the tower at once", () => {
	const it = item(), mains = [main({ session: "m1", offers: () => false }), main({ session: "m2", offers: undefined })];
	assert.deepEqual(pickOffer([it], mains, NOW, {}, none), [], "a main whose topic covers the project is not offered an untargeted item");
	assert.equal(waitsWhy({ ...it, posted: { ...it.posted, at: NOW } }, NOW, {}, { offered: false, targeted: false }), "untargeted", "at once, not after 15 min");
	assert.match(waitsText(it, "app", NOW, "untargeted"), /no target/);
	assert.equal(waitsWhy({ ...it, posted: { ...it.posted, at: NOW - 15 * MIN } }, NOW, {}, { offered: false, targeted: true }), "waited", "a targeted item nobody idle covers waits its 15 min");
	assert.equal(waitsWhy({ ...it, posted: { ...it.posted, at: NOW } }, NOW, {}, { offered: false, targeted: true }), undefined);
});

test("a targeted item goes only to a main whose topic covers its targets", () => {
	const it = item({ task: { subject: "fe2", metadata: { cwd: "/r/app/apps/fe2" } } });
	const near = main({ session: "near", idleSince: NOW - MIN, offers: (x) => (x.task.metadata as { cwd?: string } | undefined)?.cwd?.startsWith("/r/app/apps/fe2") === true }), far = main({ session: "far", idleSince: NOW - 99 * MIN, offers: () => false });
	assert.deepEqual(pickOffer([it], [far, near], NOW, {}, none).map((o) => o.main.session), ["near"]);
	assert.deepEqual(pickOffer([it], [far], NOW, {}, none), []);
});

test("no repeat offer to the same main: the item waits 30 min for it, then goes to the next covering main, then the tower", () => {
	const it = item(), m1 = main({ session: "m1", idleSince: NOW - 90 * MIN }), m2 = main({ session: "m2", idleSince: NOW - 5 * MIN });
	const sent = { [offerKey(it, "m1")]: NOW - 10 * MIN };
	assert.deepEqual(pickOffer([it], [m1, m2], NOW, sent, none), [], "m1's offer still waits");
	assert.equal(waitsWhy(it, NOW, sent, { offered: false, targeted: true }), undefined, "no tower while an offer waits");
	const later = { [offerKey(it, "m1")]: NOW - 31 * MIN };
	assert.deepEqual(pickOffer([it], [m1, m2], NOW, later, none).map((o) => o.main.session), ["m2"], "m1 is not offered it again");
	const both = { ...later, [offerKey(it, "m2")]: NOW - 31 * MIN };
	assert.deepEqual(pickOffer([it], [m1, m2], NOW, both, none), [], "none is left");
	assert.equal(waitsWhy(it, NOW, both, { offered: false, targeted: true }), "unclaimed");
	const next = { ...it, claims: 1 };
	assert.deepEqual(pickOffer([next], [m1], NOW, both, none).map((o) => o.main.session), ["m1"], "a claim starts a new round: a returned item is offered afresh");
});

test("a decline moves the item on at once: to the next covering main, or the tower", () => {
	const it = item({ declines: [{ by: "m1", at: NOW - MIN, round: 0, why: "not my scope" }] }), m1 = main({ session: "m1", idleSince: NOW - 90 * MIN }), m2 = main({ session: "m2", idleSince: NOW - 5 * MIN });
	const sent = { [offerKey(it, "m1")]: NOW - 2 * MIN };
	assert.deepEqual(pickOffer([it], [m1, m2], NOW, sent, none).map((o) => o.main.session), ["m2"], "not after 30 min: now");
	assert.equal(waitsWhy(it, NOW, sent, { offered: false, targeted: true }), "unclaimed", "nobody else: the tower");
	assert.match(waitsText(it, "app", NOW, "unclaimed"), /not my scope/);
});

test("an item for a main is offered to that main only, target or none", () => {
	const it = item({ for: { session: "m1", until: NOW + 10 * MIN } }), m1 = main({ session: "m1", offers: () => false }), m2 = main({ session: "m2", idleSince: NOW - 99 * MIN });
	assert.deepEqual(pickOffer([it], [m2, m1], NOW, {}, none).map((o) => o.main.session), ["m1"]);
	assert.deepEqual(pickOffer([it], [m2], NOW, {}, none), []);
	assert.equal(waitsWhy({ ...it, posted: { ...it.posted, at: NOW } }, NOW, {}, { offered: false, targeted: false }), undefined, "no tower at once while it is its main's");
	assert.deepEqual(pickOffer([it], [m1], NOW, { [offerKey(it, "m1")]: NOW - 40 * MIN }, none), [], "and once");
});

test("the lease: every row of §4's table", () => {
	const claim = { n: 1, by: "h", at: NOW - 40 * MIN };
	assert.equal(leaseVerdict({ kind: "live", claim: { ...claim, imported: NOW - 39 * MIN } }, NOW), "held");
	assert.equal(leaseVerdict({ kind: "live", claim: { ...claim, at: NOW - CLAIM_REMIND_MS - 1 } }, NOW), "remind");
	assert.equal(leaseVerdict({ kind: "live", claim: { ...claim, at: NOW - CLAIM_IMPORT_MS } }, NOW), "return");
	assert.equal(leaseVerdict({ kind: "live", claim: { ...claim, at: NOW - MIN } }, NOW), "held");
	assert.equal(leaseVerdict({ kind: "handed", claim }, NOW), "held", "the successor holds it");
	assert.equal(leaseVerdict({ kind: "dead", claim, deadSince: NOW - 10 * MIN }, NOW), "held", "inside the revive window");
	assert.equal(leaseVerdict({ kind: "dead", claim, deadSince: NOW - DEAD_HOLD_MS }, NOW), "return");
	assert.equal(leaseVerdict({ kind: "closedout", claim, closeout: { at: NOW - 3_600_000 } }, NOW), "held");
	assert.equal(leaseVerdict({ kind: "closedout", claim, closeout: { at: NOW - 3_600_000, taken: true } }, NOW), "held");
	assert.equal(leaseVerdict({ kind: "closedout", claim, closeout: { at: NOW - 25 * 3_600_000 } }, NOW), "return", "24 h");
	assert.equal(leaseVerdict({ kind: "closedout", claim, closeout: { at: NOW - 3_600_000, expired: true } }, NOW), "return");
	assert.equal(leaseVerdict({ kind: "closed", claim }, NOW), "return");
	assert.equal(leaseVerdict({ kind: "script", claim: { ...claim, pid: 4, lease: NOW + MIN }, pidAlive: true }, NOW), "held");
	assert.equal(leaseVerdict({ kind: "script", claim: { ...claim, pid: 4, lease: NOW + MIN }, pidAlive: false }, NOW), "return");
	assert.equal(leaseVerdict({ kind: "script", claim: { ...claim, pid: 4, lease: NOW - 1 }, pidAlive: true }, NOW), "return");
	assert.equal(leaseVerdict({ kind: "dead", claim, deadSince: NOW - 99 * MIN, completed: true }, NOW), "done", "a journal that shows it completed");
});

test("the texts hold the item id and the exact call as valid JSON", () => {
	const it = item(), offer = offerText(it, "app", NOW);
	assert.ok(offer.includes("p_aaaaaaaaaa") && offer.includes("«Port the parser»") && offer.includes("2 pts") && offer.includes("«api work»") && offer.includes("12 min ago"));
	const calls = [...offer.matchAll(/pool (\{[^}]*\})/g)].map((m) => JSON.parse(m[1]!));
	assert.deepEqual(calls, [{ action: "claim", item: "p_aaaaaaaaaa" }, { action: "return", item: "p_aaaaaaaaaa", why: "…" }], "the claim call and the decline call");
	for (const why of ["untargeted", "unclaimed", "waited"] as const) {
		const waits = waitsText(it, "app", NOW, why);
		assert.ok(waits.startsWith("pool_waits: p_aaaaaaaaaa"), why);
		assert.deepEqual(JSON.parse(/boss_open_main (\{[^}]*\})/.exec(waits)![1]!), { pool: "p_aaaaaaaaaa", request: "Take pool item p_aaaaaaaaaa." });
		assert.deepEqual([...waits.matchAll(/pool (\{[^}]*\})/g)].map((m) => JSON.parse(m[1]!).action), ["unplaceable"]);
		assert.match(waits, /Offer it to the main whose scope fits \(tower_reply \{to, forward: <this notice's event id>\}\)/); // tower dispatch D6: a pool_waits item is offered as a dispatched item
	}
	const marked = unplaceableText({ ...it, unplaceable: { at: NOW, by: "tower-w1", why: "no main covers billing", round: 0 } }, "app");
	assert.ok(marked.startsWith("pool_unplaceable: p_aaaaaaaaaa") && marked.includes("no main covers billing"));
});

test("a dispatched item is never in pickOffer or waitsWhy (tower dispatch M9)", () => {
	const d = item({ dispatch: { v: 1, requester: { id: "r" }, event: "e", tower: "sb-tower-wa", body: "x", round: 1, offers: [] } });
	assert.equal(pickOffer([d], [main()], NOW, {}, none).length, 0);
	assert.equal(waitsWhy(d, NOW + 3 * 3600_000, {}, { offered: false, targeted: true }), undefined);
	assert.equal(pickOffer([item()], [main()], NOW, {}, none).length, 1);
});
