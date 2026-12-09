import assert from "node:assert/strict";
import { test } from "node:test";
import { type Hit, ownerQuery, ownersOf, sameTicket, tokenIn } from "../src/owner.ts";

// Who owns ticket X now (docs/specs/2026-12-09-owner-lookup.md §3, slice 1): the pure core. The query is normalized as a recorded id is (ticketField, then case folded), a subject matches the id only as a whole token,
// every hit is listed in the order doing, waiting, ended, two live mains doing one ticket are a conflict, and a session a source names is mapped to the head of its lineage.

const at = Date.parse("2026-12-09T09:30:00Z");
const main = (session: string, relation: Hit["relation"], over: Partial<Hit> = {}): Hit => ({ kind: "main", relation, match: "ticket", session, evidence: [{ source: "todo" }], ...over });
const answer = (hits: Hit[], o: { lineage?: (s: string) => string[]; live?: Map<string, { name: string; state: string; workspace?: string; tab?: string; workers?: string[] }> } = {}) =>
	ownersOf({ ticket: "MP-6804", at, hits, lineage: o.lineage ?? ((s) => [s]), ...(o.live ? { live: o.live } : {}) });

test("the query: ticketField's form, case folded; nothing else rewritten; an id ticketField empties is refused with the allowed form", () => {
	assert.deepEqual(ownerQuery(" mp-6804 "), { ticket: "mp-6804", key: "mp-6804" });
	assert.equal(sameTicket("MP-6804", "mp-6804"), true);
	assert.equal(sameTicket("skald#92", "#92"), false, "a bare number names nothing across trackers");
	assert.equal(sameTicket("#92", "#92"), true);
	for (const bad of ["", "MP 6804", "MP-6804;rm", 42, "\u0007"]) {
		const q = ownerQuery(bad);
		assert.ok("refusal" in q, JSON.stringify(bad));
		assert.match(q.refusal, /letters, digits/);
	}
});

test("a subject names the id only as a whole token: MP-123 is in 'fix MP-123:' and not in 'MP-1234'; #92 is not in skald#92", () => {
	assert.equal(tokenIn("fix MP-123: the page", "mp-123"), true);
	assert.equal(tokenIn("done with mp-123.", "mp-123"), true);
	assert.equal(tokenIn("(MP-123)", "mp-123"), true);
	assert.equal(tokenIn("fix MP-1234", "mp-123"), false);
	assert.equal(tokenIn("fix XMP-123", "mp-123"), false);
	assert.equal(tokenIn("see MP-123.5", "mp-123"), false);
	assert.equal(tokenIn("skald#92 merged", "#92"), false);
	assert.equal(tokenIn("issue #92 merged", "#92"), true);
});

test("every hit is listed: doing before waiting before ended, a ticket match before a subject match", () => {
	const hits: Hit[] = [
		main("s-done", "done"),
		{ kind: "car", relation: "riding", match: "ticket", session: "s-car", train: "1209b", evidence: [{ source: "carbook", state: "received" }] },
		{ kind: "pool", relation: "claimed", match: "ticket", session: "s-pool", evidence: [{ source: "pool" }] },
		main("s-subject", "doing", { match: "subject" }),
		main("s-doing", "doing"),
		{ kind: "closeout", relation: "next", match: "ticket", session: "s-closed", evidence: [{ source: "closeout" }] },
	];
	const got = answer(hits);
	assert.deepEqual(got.owners.map((o) => `${o.kind}:${o.relation}:${o.session}`), ["main:doing:s-doing", "main:doing:s-subject", "car:riding:s-car", "pool:claimed:s-pool", "closeout:next:s-closed", "main:done:s-done"]);
	assert.equal(got.ticket, "MP-6804");
	assert.equal(got.at, "2026-12-09T09:30:00.000Z");
	assert.equal(got.conflict, false);
});

test("two live mains with an in-progress todo of one ticket are a conflict, said in a line; a dead one or a subject match is not", () => {
	const live = new Map([["s1", { name: "box2 MP", state: "working", workspace: "MP", tab: "main" }], ["s2", { name: "other", state: "idle" }]]);
	const two = answer([main("s1", "doing"), main("s2", "doing")], { live });
	assert.equal(two.conflict, true);
	assert.match(two.line ?? "", /2 live mains have MP-6804 in progress/);
	assert.deepEqual(two.owners.map((o) => [o.name, o.state, o.workspace, o.tab]), [["box2 MP", "working", "MP", "main"], ["other", "idle", undefined, undefined]]);
	const dead = answer([main("s1", "doing"), main("s3", "doing")], { live });
	assert.equal(dead.conflict, false);
	assert.deepEqual(dead.owners.map((o) => `${o.session}:${o.state}`), ["s1:working", "s3:dead"], "a main the net does not show is dead, and waits below the doing one");
	assert.equal(answer([main("s1", "doing"), main("s2", "doing", { match: "subject" })], { live }).conflict, false);
	assert.equal(answer([main("s1", "doing"), main("s1", "doing")], { live }).conflict, false, "one main twice is no conflict");
});

test("a session a source names maps to the head of its lineage, the old ids as via; a child running under a live main says so", () => {
	const lineage = (s: string) => (s === "c0" ? ["c0", "c1", "c2"] : [s]);
	const live = new Map([["c2", { name: "coord", state: "idle" }], ["m1", { name: "main", state: "working", workers: ["mp6804-build"] }]]);
	const got = answer([
		{ kind: "car", relation: "riding", match: "ticket", session: "c0", train: "1209b", evidence: [{ source: "carbook" }] },
		main("m1", "doing", { child: { name: "MP6804-Build" } }),
		main("m1", "next", { child: { name: "other-child" } }),
	], { lineage, live });
	const car = got.owners.find((o) => o.kind === "car")!;
	assert.deepEqual([car.session, car.via], ["c2", ["c0", "c1"]]);
	assert.deepEqual(got.owners.filter((o) => o.kind === "main").map((o) => o.child), [{ name: "MP6804-Build", state: "running" }, { name: "other-child" }]);
	// No look of the net: nothing is said live or dead.
	const blind = answer([main("m9", "doing")]);
	assert.equal(blind.owners[0]!.state, undefined);
});
