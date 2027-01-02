import assert from "node:assert/strict";
import { basename } from "node:path";
import type { ShipEvent } from "../src/ship/events.ts";
import { broken, type Entry, foldAll, mayTry, type State, tested } from "../src/ship/fold.ts";
import { changedFiles, mergeTrees, onlyRelease } from "../src/ship/git.ts";
import { entryOf, unmet } from "../src/ship/needs.ts";
import { git, type ShipWorld } from "./ship-world.ts";

// The judge of the lane for the random runs (docs/specs/2027-01-01-ship-registry.md, "Invariants"): what is merged passed and was read as it stands, and nobody waits without a word. ship-random.test.ts and ship-both-random.test.ts ask it.

/** Mulberry32: the same seed gives the same run. */
export const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/** What the runs came by: a run that reaches nothing proves nothing (the last test here). */
export const reached = new Map<string, number>(), met = (what: string) => void reached.set(what, (reached.get(what) ?? 0) + 1);


/** The merges of a world that were looked at: what is written does not change, and git takes its time. */
const checked = new WeakMap<ShipWorld, Set<number>>();
export async function check(world: ShipWorld, tips: string[], hands: readonly string[], where: string): Promise<void> {
	const events = world.events;
	let open: string | undefined;
	for (const e of events) {
		if (e.ev === "join") { assert.equal(open, undefined, `1: two joins at once, ${where}`); assert.equal(new Set(e.entries).size, e.entries.length); open = e.join; }
		if ((e.ev === "left" || e.ev === "merged") && e.join === open) open = undefined;
		if (e.ev === "merged" && !checked.get(world)?.has(e.n)) { checked.set(world, (checked.get(world) ?? new Set()).add(e.n)); const before = events.findLast((x) => x.ev === "merged" && x.n < e.n) as Merged | undefined; if (e.unchecked) { met("merged by hand"); assert.ok(hands.some((h) => holds(world, e.commit, h) && !(before && holds(world, before.commit, h))), `4: nobody merged ${e.version} by hand, so sb moved the base to it untested, ${where}`); continue; } await read(world, e, events, before, where); await plain(world, e, events, where); order(world, e, events, where); passed(e, events, where); }
	}
	const s = world.state, ready = Object.values(s.entries).filter((e) => e.state === "ready" && !s.join?.entries.includes(e.id)).map((e) => e.branch);
	assert.equal(new Set(ready).size, ready.length, `3: a branch waits once, ${where}`);
	const tip = world.tip(), base = world.remote ? world.origin : world.root; // the main checkout has not fetched what others pushed since
	if (tip !== tips.at(-1)) { git(base, "merge-base", "--is-ancestor", tips.at(-1)!, tip); tips.push(tip); } // 5: it throws where the base went back
	for (const v of s.versions) {
		git(base, "merge-base", "--is-ancestor", v.commit, tip);
		assert.equal(git(base, "rev-parse", `${v.commit}^{tree}`), v.tree);
		if (v.unchecked) continue;
		const round = events.findLast((e) => e.ev === "round" && e.join === v.join) as Extract<ShipEvent, { ev: "round" }>;
		assert.ok(round.tree === v.tree || await onlyRelease(world.root, round.tree, v.tree), `4: what was merged is what passed, ${where}`);
	}
	for (const e of events) if (e.ev === "end" && e.result === "stopped") assert.notEqual(events.find((r) => r.ev === "run" && r.run === e.run && r.kind === "merge")?.ev, "run", `a merge that runs is watched, never ended, ${where}`);
	const cut = Math.floor(events.length / 2), kept = JSON.parse(JSON.stringify(foldAll(events.slice(0, cut)))) as State;
	assert.deepEqual(foldAll(events, kept), foldAll(events), `9: folded again from a cut, ${where}`);
	assert.deepEqual(world.log.filter((l) => /ship-part-failed|ship-unread|ship-request-failed/.test(l) && !/killed|is leaving/.test(l)), [], where);
}
/** 4 and 6: every gate step ended well on the very head of the last round, by a process of sb's, and no entry has a newest review that says no. */
function passed(m: Extract<ShipEvent, { ev: "merged" }>, events: readonly ShipEvent[], where: string): void {
	const before = events.filter((e) => e.n < m.n), join = before.findLast((e) => e.ev === "join" && e.join === m.join) as Extract<ShipEvent, { ev: "join" }>, round = before.findLast((e) => e.ev === "round" && e.join === m.join) as Extract<ShipEvent, { ev: "round" }>;
	for (const step of join.settings.gate) {
		const run = before.findLast((e) => e.ev === "run" && e.of === m.join && e.head === round.head && e.step === step && !e.on) as Extract<ShipEvent, { ev: "run" }> | undefined;
		assert.ok(run && before.some((e) => e.ev === "end" && e.run === run.run && e.result === "ok"), `4: ${step} did not pass on ${m.version}, ${where}`);
	}
	for (const id of m.entries.filter((x) => round.entries.includes(x))) { // another one that lies on the base was put there by hand, or came with a branch that holds it
		const entry = before.find((e) => e.ev === "ready" && e.entry === id) as Extract<ShipEvent, { ev: "ready" }>;
		const read = before.findLast((e) => e.ev === "verdict" && e.head === entry.head && e.n < round.n) as Extract<ShipEvent, { ev: "verdict" }> | undefined;
		assert.ok(!read || (read.ok && !read.findings.some((f) => f.level < "P2")), `4: the review of ${id} says no, ${where}`);
	}
}

export type Round = Extract<ShipEvent, { ev: "round" }>;
type Merged = Extract<ShipEvent, { ev: "merged" }>;
/** Whether one commit holds another, by the base as it is where others push. */
const holds = (world: ShipWorld, tip: string, commit: string): boolean => { try { git(world.remote ? world.origin : world.root, "merge-base", "--is-ancestor", commit, tip); return true; } catch { return false; } };
const roundOf = (m: Extract<ShipEvent, { ev: "merged" }>, events: readonly ShipEvent[]) => events.findLast((e) => e.ev === "round" && e.join === m.join && e.n < m.n) as Round, readyOf = (id: string, events: readonly ShipEvent[]) => events.find((e) => e.ev === "ready" && e.entry === id) as Extract<ShipEvent, { ev: "ready" }>;
/** 4, its other half: a reader of sb's passed that very head and nothing it found in this join is on board; or it is a lone entry, reviewed as it is, whose head holds the base, release files aside. */
async function read(world: ShipWorld, m: Merged, events: readonly ShipEvent[], last: Merged | undefined, where: string): Promise<void> {
	const before = events.filter((e) => e.n < m.n), round = roundOf(m, events), mine = new Set(before.flatMap((e) => (e.ev === "run" && e.kind === "read" && e.of === m.join ? [e.run] : []))), said = before.flatMap((e) => (e.ev === "verdict" && e.run && mine.has(e.run) ? [e] : []));
	for (const f of said.flatMap((v) => v.findings)) assert.ok(f.level > "P1" || !m.entries.includes(f.entry!), `4: ${f.entry} was merged with a fault its reader found, ${where}`);
	if (said.some((v) => v.ok && v.head === round.head)) return met("read by a reader");
	if (last?.unchecked && !m.entries.length && before.some((e) => e.ev === "verdict" && e.run && e.ok && e.head === round.head)) return met("the base was read in an earlier join");
	assert.ok(!last?.unchecked, `4: ${m.version} holds what somebody merged by hand, and nobody read that, ${where}`);
	assert.equal(m.entries.length, 1, `4: ${m.version} holds several and nobody read them together, ${where}`);
	const { head } = readyOf(m.entries[0]!, events), from = git(world.root, "merge-base", head, round.base);
	assert.ok(before.some((e) => e.ev === "verdict" && !e.run && e.head === head && e.ok), `4: nobody read ${m.version}, ${where}`);
	assert.ok(from === round.base || await onlyRelease(world.root, from, round.base), `4: ${m.version} joined a head with a base nobody read it on, ${where}`);
}
/** The joined head is the plain merge of its entries, in their order, but for the files that conflicted: no joiner changed anything else. */
async function plain(world: ShipWorld, m: Extract<ShipEvent, { ev: "merged" }>, events: readonly ShipEvent[], where: string): Promise<void> {
	const round = roundOf(m, events);
	let at = round.head;
	for (const id of round.entries.toReversed()) {
		const [ours, theirs, more] = git(world.root, "log", "-1", "--format=%P", at).split(" ");
		assert.deepEqual([theirs, more], [readyOf(id, events).head, undefined], `the head of ${id} was moved, ${where}`);
		const both = await mergeTrees(world.root, ours!, theirs!);
		assert.equal(both.conflicts !== undefined, round.resolved.includes(id));
		assert.deepEqual((await changedFiles(world.root, both.tree, at)).filter((f) => !both.conflicts?.includes(f)), [], where);
		at = ours!;
	}
	assert.equal(at, round.base, where);
}
/** Nobody is merged before what he needs, and what nothing undoes is merged by itself. */
function order(world: ShipWorld, m: Extract<ShipEvent, { ev: "merged" }>, events: readonly ShipEvent[], where: string): void {
	const join = events.find((e) => e.ev === "join" && e.join === m.join) as Extract<ShipEvent, { ev: "join" }>, s = foldAll(events.filter((e) => e.n < join.n)), own = basename(world.home), /** One that it needs and that lies on the base unread: only who repairs a base that stands may join beside it. */ untested = (id: string) => (broken(s.holds.lane) && mayTry(s, s.entries[id]!) ? [] : s.entries[id]!.needs ?? []).flatMap((n) => entryOf(n, () => s)?.e ?? []).filter((x) => x.state === "merged" && !tested(s, x)).map((x) => x.id);
	for (const id of join.entries) {
		assert.deepEqual([...unmet(s.entries[id]!.needs, own, () => s, new Set()), ...untested(id)], [], `${id} got on before what it needs, ${where}`);
		assert.ok(!s.entries[id]!.alone || join.entries.length === 1, `${id} goes by itself, ${where}`);
	}
}
/** At the end, once commands pass and time went on. Nobody waits without a word: each waits under a stop that was told, and one that may repair the base was tried there; or for one that got off, of which its owner was told. */
export function idle(world: ShipWorld, where: string): void {
	const s = world.state, own = basename(world.home), stopped = s.holds.lane, waits = Object.values(s.entries).filter((e) => e.state === "ready"), lacks = (e: Entry) => unmet(e.needs, own, () => s, new Set()).map((n) => entryOf(n, () => s)!.e).filter((x) => x.state === "back" || x.state === "gone");
	if (stopped) assert.ok(s.told[stopped.n], `somebody was told why it stands, ${where}`);
	for (const e of waits) {
		for (const x of lacks(e)) assert.ok(e.lacks?.some((l) => l.need.endsWith(x.id) && s.told[l.n]), `the owner of ${e.id} was told that ${x.id} got off, ${where}`);
		if (!stopped) assert.ok(lacks(e).length || unmet(e.needs, own, () => s, new Set()).length, `${e.id} waits for nothing, ${where}`);
		else if (broken(stopped) && mayTry(s, e)) assert.ok(stopped.why.tried?.some((t) => t.place === e.place) || s.tried?.sets.some((x) => x.entries.includes(e.id) && !x.since), `${e.id} was not tried, or nobody heard of it, ${where}`);
	}
	if (!stopped) assert.ok(!s.versions.at(-1)?.unchecked, `the base is left unread, ${where}`);
}
