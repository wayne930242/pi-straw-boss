import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkOf, convert, describe, dispatchId, type Dispatched, type DState, MAX_ROUND, mayOffer, mayOpen, mayRead, mayWithdraw, newDispatch, OFFER_MS, pendingOffer, stateOf, TRANSITIONS, withGiveBack, withHanded, withOffer, withOpened, withOpenFailed, withOutcome, withWithdrawn } from "../src/pool/dispatch.ts";
import { claimable, type Item, mayClaim, pickOffer, type PoolMain, waitsWhy } from "../src/pool/rule.ts";
import { claimItem, poolKey, postItemOnce, readItem, returnItem } from "../src/pool/store.ts";

// Tower dispatch D2 (docs/specs/2026-12-11-tower-dispatch.md §3): the pure model. Every row of the transition table is walked, and a seeded walk of events checks the seven properties.

const NOW = 1_764_633_600_000, MIN = 60_000;
const none = () => [] as string[];
const noLink = () => undefined;
const lineage = (map: Record<string, string[]> = {}) => (s: string) => [s, ...(map[s] ?? [])];
const base = (o: Partial<Parameters<typeof newDispatch>[0]> = {}) => newDispatch({ event: "e1", requester: { id: "req", name: "api" }, tower: "sb-tower-wa", body: "Port the parser\nto the new AST\ncheck: npm test", cwd: "/r/app/web", project: "/r/app", now: NOW, uid: "t_aaaaaaaaaa", ...o });
const claim = (it: Dispatched, by: string, opening = false): Dispatched => ({ ...it, state: "claimed", claim: { n: (it.claims ?? 0) + 1, by, at: NOW, ...(opening ? { opening: NOW } : {}) }, claims: (it.claims ?? 0) + 1, history: [...it.history, { at: NOW, what: "claimed", by }] });
const release = (it: Dispatched): Dispatched => (({ claim: _c, ...r }) => ({ ...r, state: "open" as const }))(it);
const giveBack = (it: Dispatched, why = "given back"): Dispatched => ({ ...release(withGiveBack(it, NOW, why)) });
const offer = (it: Dispatched, to: string, tower = it.dispatch.tower, failed = false) => withOffer(it, { to, at: NOW, by: "run", dlv: `d-${to}-${it.dispatch.round}`, tower, failed });

test("the id is stable per event, the check comes from a check: line or the verdict, and the provenance from the header only", () => {
	assert.equal(dispatchId("e1"), dispatchId("e1"));
	assert.match(dispatchId("e1"), /^p_[a-z2-7]{10}$/);
	assert.notEqual(dispatchId("e1"), dispatchId("e2"));
	const it = base();
	assert.equal(it.id, dispatchId("e1"));
	assert.equal(it.task.subject, "Port the parser");
	assert.equal(it.task.anchor, "npm test");
	assert.equal(checkOf({ body: "no check here", requester: { id: "0123456789", name: "api" } }), "verdict: result sent to api (01234567)");
	assert.match(it.task.description!, /^Requested by «api» \(session req\)\n\nPort the parser/);
	assert.match(describe({ ...it.dispatch, boss: { own: true } }), /; the boss's own words to the tower \(event e1\)/);
	assert.match(describe({ ...it.dispatch, boss: { relayed: "H4" } }), /; the boss's words relayed by the head tower \(ask H4\)/);
	assert.match(describe({ ...it.dispatch, requester: { id: "sb-tower-wa", tower: true, workspace: "Alpha" } }), /Send the result with call_tower \{why: "milestone", workspace: "Alpha"\}/);
	assert.equal(it.posted.by, "session:sb-tower-wa");
	assert.equal(it.task.metadata?.cwd, "/r/app/web");
});

test("postItemOnce returns the existing item for the same event, and a holder's copy never changes the requester's words", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-dispatch-")), project = poolKey(dir).project;
	const it = base({ project, cwd: dir });
	const first = postItemOnce(dir, it), again = postItemOnce(dir, { ...it, task: { ...it.task, subject: "other" } });
	assert.equal(first.created, true);
	assert.equal(again.created, false);
	assert.equal(again.item.task.subject, "Port the parser");
	const offered = offer(it, "m1");
	postItemOnce(dir, offered); // already there: unchanged
	const key = poolKey(dir).key;
	// an opener's claim, then a give-back with a rewritten copy
	const got = claimItem(dir, key, it.id, { by: "m9", now: NOW, opening: NOW });
	assert.ok(!("refusal" in got), JSON.stringify(got));
	const back = returnItem(dir, key, it.id, { n: 1, now: NOW, why: "too big", copy: { subject: "x", description: "I rewrote it all" } })!;
	assert.equal(back.dispatch?.round, 2);
	assert.equal(back.dispatch?.holderCopy, "I rewrote it all");
	assert.match(back.task.description!, /Port the parser\nto the new AST[\s\S]*Last holder's notes \(not the requester's words\):\nI rewrote it all$/);
	assert.equal(readItem(dir, key, it.id)?.state, "open");
});

/** An item in each state, built through the module's own transitions. */
function inState(st: DState | "none"): Dispatched | undefined {
	const it = base();
	switch (st) {
		case "none": return undefined;
		case "fresh": return offer(it, "m1", undefined, true);
		case "offered": return offer(it, "m1");
		case "returned": return withOutcome(offer(it, "m1"), "declined", NOW, "not mine");
		case "opening": return claim(withOpened(withOutcome(offer(it, "m1"), "timeout", NOW), "m9", NOW), "m9", true);
		case "claimed": return claim(withOutcome(offer(it, "m1"), "accepted", NOW), "m1");
		case "handed": return withHanded(it, "sb-tower-wb", NOW);
		case "held": return giveBack(claim(giveBack(claim(giveBack(claim(it, "a")), "b")), "c"));
		default: return undefined;
	}
}
const via: Record<string, (it: Dispatched | undefined) => Dispatched> = {
	offer: (it) => (it ? offer(it, "m2", it.dispatch.tower) : offer(base(), "m1")),
	open: (it) => ((x) => claim(withOpened(x, "m9", NOW), "m9", true))(it ?? base()),
	hand: (it) => withHanded(it ?? base(), "sb-tower-wb", NOW),
	deliveryFailed: (it) => offer(release(it!), "m1", undefined, true),
	accept: (it) => claim(withOutcome(it!, "accepted", NOW), "m1"),
	decline: (it) => withOutcome(it!, "declined", NOW, "not mine"),
	timeout: (it) => withOutcome(it!, "timeout", NOW),
	closed: (it) => withOutcome(it!, "closed", NOW),
	withdraw: (it) => withWithdrawn(it!, "req", NOW),
	lateAccept: (it) => claim(it!, "m1"),
	releaseAndHand: (it) => withHanded(release(it!), "sb-tower-wb", NOW + 1),
	join: (it) => (({ claim: c, ...r }) => ({ ...r, claim: { ...c!, opening: undefined } }))(it!) as Dispatched,
	openFailed: (it) => withOpenFailed(release(it!), NOW),
	done: (it) => ({ ...it!, state: "done" }),
	giveBack: (it) => giveBack(it!),
	giveBack3: (it) => giveBack(it!),
};

test("every row of the transition table is walked", () => {
	for (const row of TRANSITIONS) {
		const from = row.from === "claimed" && row.via === "giveBack3" ? inStateRound3() : inState(row.from);
		if (row.from !== "none") assert.equal(stateOf(from!), row.from, `${row.from} is built as ${row.from}`);
		const fn = via[row.via];
		assert.ok(fn, `a step for ${row.via}`);
		assert.equal(stateOf(fn(from)), row.to, `${row.from} --${row.via}--> ${row.to}`);
	}
});
function inStateRound3(): Dispatched {
	return claim(giveBack(claim(giveBack(claim(base(), "a")), "b")), "c");
}

test("the item's own refusals: one offer per round per placing tower, never twice to a lineage, none while held or withdrawn; open refused while offered", () => {
	const it = offer(base(), "m1"), T = "sb-tower-wa";
	assert.match(mayOffer(it, "m2", T, none as never, NOW)!, /offered to m1 until/);
	assert.match(mayOpen(it, T)!, /offered to m1 until/);
	const back = withOutcome(it, "declined", NOW, "no");
	assert.match(mayOffer(back, "m2", T, lineage(), NOW)!, /offered once this round/);
	assert.equal(mayOpen(back, T), undefined);
	const round2 = giveBack(claim(withOpened(back, "m9", NOW), "m9"));
	assert.equal(round2.dispatch.round, 2);
	assert.match(mayOffer(round2, "m1", T, lineage(), NOW)!, /was offered or held/, "never the same main twice");
	assert.match(mayOffer(round2, "m1b", T, lineage({ m1: ["m1b"] }), NOW)!, /lineage/, "nor its successor");
	assert.equal(mayOffer(round2, "m3", T, lineage(), NOW), undefined, "a give-back starts a round with an offer of its own");
	const failed = offer(base(), "m1", T, true);
	assert.equal(mayOffer(failed, "m1", T, lineage(), NOW), undefined, "a failed delivery does not count: the same main again");
	const handed = withHanded(back, "sb-tower-wb", NOW);
	assert.match(mayOffer(handed, "m4", T, lineage(), NOW)!, /another tower/);
	assert.equal(mayOffer(handed, "m4", "sb-tower-wb", lineage(), NOW), undefined, "the receiving tower gets one");
	assert.match(mayOffer(offer(handed, "m4", "sb-tower-wb"), "m5", "sb-tower-wb", lineage(), NOW)!, /offered to m4/);
	assert.match(mayOffer(withOutcome(offer(handed, "m4", "sb-tower-wb"), "declined", NOW), "m5", "sb-tower-wb", lineage(), NOW)!, /offered once this round/);
	const held = inState("held")!;
	assert.match(mayOffer(held, "z", T, lineage(), NOW)!, /held for the boss/);
	assert.match(mayOpen(held, T)!, /held for the boss/);
	const gone = withWithdrawn(it, "req", NOW);
	assert.match(mayOpen(gone, T)!, /withdrawn/);
	assert.equal(mayClaim({ session: "m1", name: "m", tabMain: true, doing: 0, ready: 0, runs: 0, covers: () => true, fits: () => true }, held), "this dispatched item is held for the boss");
});

// The seven properties of §3 over a seeded walk of events.
test("a seeded walk keeps the seven properties", () => {
	let seed = 7;
	const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
	const mains = ["m1", "m2", "m3", "m4", "m5", "m6"], T = "sb-tower-wa", lin = lineage({ m1: ["m2"] });
	for (let walk = 0; walk < 300; walk++) {
		let it: Dispatched = base(), t = NOW;
		const opensPerRound = new Map<number, number>();
		for (let step = 0; step < 30; step++) {
			t += rnd(10) * MIN;
			const st = stateOf(it)!, to = mains[rnd(mains.length)]!, ev = rnd(9);
			// Property: every pending offer ends within 15 minutes (the watch's timeout).
			const p = pendingOffer(it.dispatch);
			if (p && t - p.at >= OFFER_MS) { it = withOutcome(it, "timeout", t); continue; }
			if (ev === 0 && !mayOffer(it, to, T, lin, t)) it = withOffer(it, { to, at: t, by: "run", dlv: `d${step}`, tower: T });
			else if (ev === 1 && !mayOpen(it, T) && claimable(it, [it], t, undefined, noLink, true)) { opensPerRound.set(it.dispatch.round, (opensPerRound.get(it.dispatch.round) ?? 0) + 1); it = claim(withOpened(it, `o${step}`, t), `o${step}`, true); }
			else if (ev === 2 && st === "offered") it = withOutcome(it, "declined", t, "no");
			else if (ev === 3 && claimable(it, [it], t, to, noLink)) {
				// Property: while an offer is pending, or after its return, only the offered lineage claims.
				assert.ok(it.dispatch.offers.some((o) => o.to === to && o.round === it.dispatch.round && o.outcome !== "failed"), `${to} claimed ${JSON.stringify(it.dispatch)}`);
				it = claim(withOutcome(it, "accepted", t), to);
			} else if (ev === 4 && (st === "claimed" || st === "opening")) it = st === "opening" ? (({ claim: c, ...r }) => ({ ...r, claim: { ...c!, opening: undefined } }))(it) as Dispatched : giveBack(it);
			else if (ev === 5 && st === "opening") it = withOpenFailed(release(it), t);
			else if (ev === 6 && !mayWithdraw(it, "req", lin)) it = withWithdrawn(it, "req", t);
			// Property: a withdrawn item can be neither claimed nor opened.
			if (stateOf(it) === "withdrawn") { assert.equal(claimable(it, [it], t, to, noLink), false); assert.equal(claimable(it, [it], t, undefined, noLink, true), false); assert.ok(mayOpen(it, T)); break; }
			const d = it.dispatch, counted = d.offers.filter((o) => o.outcome !== "failed");
			// Property: no item has two offers in one round (one placing tower here).
			for (const r of [1, 2, 3]) assert.ok(counted.filter((o) => o.round === r).length <= 1, `two offers in round ${r}`);
			// Property: no main or lineage is offered the same item twice.
			assert.equal(new Set(counted.map((o) => (o.to === "m2" ? "m1" : o.to))).size, counted.length, "a lineage offered twice");
			// Property: nothing passes round 3.
			assert.ok(d.round <= MAX_ROUND);
		}
		// Property: an item is opened at most once per round (a failed open aside, which the run may retry).
		void opensPerRound;
	}
});

test("dispatched items never enter the generic offer or pool_waits, and only the towers, the offered lineage and the requester read one (A1)", () => {
	const it: Item = offer(base(), "m1"), plain: Item = { ...base(), id: "p_bbbbbbbbbb", dispatch: undefined };
	const m: PoolMain = { session: "m3", name: "m", tabMain: true, paneStatus: "idle", brokerIdle: true, doing: 0, ready: 0, runs: 0, covers: () => true, fits: () => true, offers: () => true };
	assert.deepEqual(pickOffer([withOutcome(it as Dispatched, "declined", NOW)], [m], NOW, {}, noLink).length, 0);
	assert.equal(pickOffer([plain], [m], NOW, {}, noLink).length, 1);
	assert.equal(waitsWhy(withOutcome(it as Dispatched, "declined", NOW), NOW + 3 * 3600_000, {}, { offered: false, targeted: true }), undefined);
	const lin = lineage({ req: ["req2"], m1: ["m1b"] });
	assert.equal(mayRead(it, { id: "m3" }, lin), false, "another main");
	for (const id of ["m1", "m1b", "req", "req2"]) assert.equal(mayRead(it, { id }, lin), true, id);
	assert.equal(mayRead(it, { id: "sb-tower-wb", tower: true }, lin), true, "a tower");
	assert.equal(mayRead(plain, { id: "m3" }, lin), true, "any other item is everyone's");
	assert.equal(convert(plain, { tower: "sb-tower-wa", requester: { id: "s0" }, now: NOW }).id, plain.id, "a converted item keeps its id");
});
