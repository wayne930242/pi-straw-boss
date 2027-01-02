import assert from "node:assert/strict";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { type MainCap, writeCap } from "../src/capacity.ts";
import { type ClaimRow, DAY, HOUR } from "../src/claims.ts";
import { holdWrap } from "../src/factory.ts";
import { markHandedOver } from "../src/roles.ts";
import { startCap } from "../src/server/capops.ts";
import { until } from "./fakes.ts";
import { duty, Factory, MIN } from "./factory-world.ts";

// Who else hears of claimed work that stands still (docs/specs/2026-12-24-claims.md, R4 and R6): the project's lead in its list, a fourth group; and where no lead is, the workspace's tower, for a second named wait that ran out.

let w: Factory, lead: string[], notes: boolean[], tower: string[], seen: string[], mark: string;
beforeEach(() => { w = new Factory(); lead = []; notes = []; tower = []; seen = []; mark = ""; });
afterEach(() => w.stopAll());
const uid = (n: number) => `t_aaaaaaaaa${String.fromCharCode(97 + n)}`;
const row = (id: number, state: ClaimRow["state"], age: number, more: Partial<ClaimRow> = {}): ClaimRow => ({ id, uid: uid(id), name: `MP-${id}`, since: w.now - age, state, claimed: true, ...more });
/** A main's file while it works: none of the idle groups. */
const cap = (session: string, claims: ClaimRow[] | undefined, more: Partial<MainCap> = {}) => writeCap(join(w.stateDir, "capacity"), { session, v: 1, updated: w.now, doing: [], ready: [], open: 9, todos: [{ id: 1, subject: "one" }], ...(claims && { claims }), ...more });
async function tick(took = true) {
	let done = false;
	const stop = startCap({ stateDir: w.stateDir, now: () => w.now, log: () => {}, run: w.herdr.runFor("wA:p1"), sessions: async () => await w.broker.sessionList() as never, unattended: () => false, monitorPanes: () => new Set(), watches: () => [], allies: () => [],
		towers: () => ({ status: () => [{ workspace: "wA", id: "tower-wA" }], head: { status: () => undefined }, runs: { notice: (to: string, text: string, key: string) => { if (text.includes("asked twice")) seen.push(`${to}|${text}`); if (text.includes("ran out")) (tower.push(`${to}|${text}`), mark = key); return took; } } }) as never,
		tellSession: async (id, line, _kind, o) => { if (id === "lead" && line.startsWith("Project")) { lead.push(line); notes.push(o?.noWake === true); } return took ? "delivered" : false; }, over: { pool: async () => { done = true; } } });
	try { await until(() => done, "capacity tick"); } finally { stop?.(); }
}
const CLAIMED = (rows: string) => [`Project acme (+ new):`, `claimed, not worked: ${rows}`, "sb asks each of these mains itself which it keeps, and gives back to the pool what gets no answer for a day. Step in where a second wait ran out, a link cannot be read, or a main keeps work twice without a change: give it to another main, or bring it to the boss."].join("\n");

test("R4: the lead's list has a fourth group, with each main's claimed todos and their age, also of a standing main and of one that works; not the worked, the waiting, the unknown and the unclaimed", async () => {
	const { main } = await w.pair();
	const box = await w.tab("box", 3, "standing"), old = await w.tab("old", 4), quiet = await w.tab("quiet", 5);
	main.status = "busy";
	cap(main.id, [row(1, "unworked", 6 * DAY + HOUR), row(2, "worked", HOUR), row(3, "waiting", 9 * DAY), row(4, "unknown", 9 * DAY), { id: 5, since: w.now - 5 * DAY, state: "unworked" }]);
	cap(box.id, [row(6, "lead", 3 * DAY)]); cap(old.id, undefined); cap(quiet.id, []);
	await tick();
	assert.deepEqual(lead, [CLAIMED(`+"main" (main): #1 MP-1 (6 d); +"box" (box): #6 MP-6 (3 d, a second wait ran out)`)]);
	w.now += 31 * MIN; await tick();
	assert.equal(lead.length, 1, "nothing new");
	cap(main.id, [row(1, "unworked", 6 * DAY + HOUR), row(8, "unworked", DAY)]); await tick();
	assert.deepEqual(lead[1], CLAIMED(`+"main" (main): #1 MP-1 (6 d), #8 MP-8 (1 d); "box" (box): #6 MP-6 (3 d, a second wait ran out)`), "one more: the main is new on the list again");
	cap(main.id, []); cap(box.id, []); w.now += 31 * MIN; await tick();
	assert.equal(lead.length, 2, "what moved again is no news");
	assert.deepEqual(tower, [], "a project with a lead: the tower hears nothing");
});

// sb lighter, part 3 (2027-01-02): one main that waited for a Sunday was told as new six times in a night, and its lead had nothing to do each time.
test("a main that only waits is a note for the lead, which starts no turn, once a day; one that is done wakes the lead", async () => {
	const { main } = await w.pair(), other = await w.tab("other", 3);
	const waits = (open = 1) => cap(main.id, [], { open, updated: w.now - 2 * HOUR, todos: [{ id: 1, subject: "one", ...(open === 1 ? { until: w.now + 9 * DAY } : {}) }] });
	cap(other.id, []); waits(); await tick();
	assert.match(lead[0]!, /waiting: \+"main"/); assert.deepEqual(notes, [true]);
	waits(9); w.now += 31 * MIN; await tick(); waits(); w.now += 31 * MIN; await tick();
	assert.equal(lead.length, 1, "a turn of it in between is no news");
	cap(other.id, [], { open: 0, updated: w.now - 2 * HOUR, todos: [] }); await tick();
	assert.match(lead[1]!, /done: \+"other" \(other\)\nwaiting: "main"/); assert.deepEqual(notes, [true, false]);
	waits(9); w.now += DAY; await tick(); waits(); await tick();
	assert.match(lead[2]!, /waiting: \+"main"/); assert.equal(notes[2], true, "a day later it is said again");
});

test("R4: a rotation does not put a main on the lead's list again, a list nobody took comes again, and a long one is cut", async () => {
	const { main } = await w.pair(), next = await w.tab("next", 3);
	cap(main.id, [row(1, "unworked", 2 * DAY)]);
	await tick(false); await tick();
	assert.equal(lead.length, 2); assert.equal(lead[0], lead[1]);
	markHandedOver(w.stateDir, main.file!, { at: w.now, to: next.id });
	cap(next.id, [row(1, "unworked", 2 * DAY)]); // the old main's file still says it too, for a while
	w.now += 31 * MIN; await tick();
	assert.match(lead[2]!, /^Project acme wrap-up \(\+ new\):\ndone: none\nwaiting: none\nleft open: \+"main" \(main\)\nclaimed, not worked: "next" \(next\): #1 MP-1 \(2 d\)\nUse your judgment/, "the old main is news as left open; its work is not");
	w.now += 31 * MIN; await tick();
	assert.equal(lead.length, 3);
	holdWrap(w.stateDir, next.id, true);
	cap(next.id, [row(1, "lead", 2 * DAY)]); await tick();
	assert.match(lead[3]!, /claimed, not worked: \+"next" \(next\): #1 MP-1 \(2 d, a second wait ran out\)\n/, "a second wait that ran out is news; the boss's refusal of a wrap hides no work");
	cap(next.id, Array.from({ length: 9 }, (_, i) => row(i + 1, "unworked", (9 - i) * DAY)));
	w.now += 31 * MIN; await tick();
	assert.match(lead[4]!, /: #1 MP-1 \(9 d\), #2 MP-2 \(8 d\), #3 MP-3 \(7 d\), #4 MP-4 \(6 d\), #5 MP-5 \(5 d\), \+4 more\n/);
});

test("R6: without a lead, the workspace's tower hears once of a second wait that ran out; the lead's own go to the tower too", async () => {
	const { main, lead: seat } = await w.pair();
	cap(seat.id, [row(9, "lead", 4 * DAY)]);
	await tick();
	assert.deepEqual([lead, tower], [[], [`wA|sb: claimed work of main "lead" (session lead) waited twice on a name and both waits ran out, with no change between: #9 MP-9 (4 d). sb asks it no more. Decide who goes on with it: that main, another, or the boss.`]]);
	assert.match(mark, /^claims:lead:/);
	await duty(seat); cap(seat.id, []);
	cap(main.id, [row(1, "unworked", 2 * DAY), row(2, "lead", 3 * DAY)]);
	await tick(false); await tick(); w.now += DAY; await tick();
	assert.deepEqual(tower.slice(1).map((t) => t.match(/#.*\)/)![0]), ["#2 MP-2 (3 d)", "#2 MP-2 (3 d)"], "tried again until it is taken, then never");
	cap(main.id, [row(2, "worked", 0)]); await tick();
	cap(main.id, [row(2, "lead", 3 * DAY)]); await tick();
	assert.equal(tower.length, 4, "a new stretch is told anew");
	cap(main.id, undefined); await tick(); cap(main.id, [row(2, "lead", 3 * DAY)]); await tick();
	assert.equal(tower.length, 4, "a file that says nothing for a while forgets nothing");
});

test("what is not known for a while, or not written, is no news when it is known again, for the lead and for the tower; what was worked on between is", async () => {
	const { main, lead: seat } = await w.pair(), box = await w.tab("box", 3), rows = (state: ClaimRow["state"]) => [row(1, state, 3 * DAY), row(3, "unworked", 3 * DAY)];
	cap(main.id, rows("unworked")); cap(box.id, [row(6, "lead", 3 * DAY)]); cap(seat.id, [row(9, "lead", 4 * DAY)]);
	await tick();
	for (let i = 0; i < 6; i++) {
		w.now += 31 * MIN;
		if (i % 2) (cap(main.id, rows("unworked")), cap(box.id, [row(6, "lead", 3 * DAY)]), cap(seat.id, [row(9, "lead", 4 * DAY)]));
		else (cap(main.id, i === 2 ? undefined : rows("unknown")), cap(box.id, [row(6, "unknown", 3 * DAY)]), cap(seat.id, [row(9, "unknown", 4 * DAY)]));
		await tick(i !== 2); if (i === 2) await tick(false);
	}
	assert.deepEqual([lead.length, tower.length], [1, 1]);
	cap(main.id, rows("worked")); w.now += 31 * MIN; await tick();
	cap(main.id, rows("unworked")); w.now += 31 * MIN; await tick();
	assert.equal(lead.length, 2, "it was worked on between");
});

test("F108: a main that one look does not show, as in a reload, is no news when it is back; after a day away it is", async () => {
	const { main } = await w.pair(), pane = w.herdr.pane(main.pane), role = pane.tokens.sb_role!;
	cap(main.id, [row(1, "unworked", 3 * DAY)]); await tick();
	for (let i = 0; i < 3; i++) {
		delete pane.tokens.sb_role; w.now += 31 * MIN; await tick(); await tick();
		pane.tokens.sb_role = role; w.now += 31 * MIN; cap(main.id, i === 1 ? undefined : [row(1, "unworked", 3 * DAY)]); await tick();
	}
	assert.equal(lead.length, 1);
	delete pane.tokens.sb_role; w.now += 31 * MIN; await tick();
	pane.tokens.sb_role = role; cap(main.id, [row(1, "unworked", 3 * DAY), row(2, "unworked", 2 * DAY)]); await tick();
	assert.equal(lead.length, 2, "another todo is news");
	delete pane.tokens.sb_role; w.now += 31 * MIN; await tick(); w.now += 25 * HOUR; await tick();
	pane.tokens.sb_role = role; cap(main.id, [row(1, "unworked", 5 * DAY)]); await tick();
	assert.equal(lead.length, 3);
});

test("work its main answers for twice in a row without a change: the lead hears of it once, through every further answer, and the tower where no lead is", async () => {
	const { main, lead: seat } = await w.pair(), twice = { twice: true as const, after: "the release" };
	const steps: [ClaimRow, number][] = [[row(1, "unworked", 2 * DAY), 1], [row(1, "queued", 3 * DAY, { after: "the release" }), 1], [row(1, "unworked", 4 * DAY), 1], [row(1, "queued", 5 * DAY, twice), 2], [row(1, "unworked", 6 * DAY, { twice: true }), 2], [row(1, "queued", 7 * DAY, twice), 2]];
	for (const [claim, told] of steps) { cap(main.id, [claim]); w.now += 31 * MIN; await tick(); assert.equal(lead.length, told, JSON.stringify(claim)); }
	assert.match(lead[1]!, /\+"main" \(main\): #1 MP-1 \(5 d, kept twice without a change, after the release\)/);
	assert.deepEqual(tower, []);
	cap(seat.id, [row(9, "queued", 4 * DAY, twice)]); await tick(false); await tick(); w.now += DAY; await tick();
	assert.equal(seen.length, 2); assert.equal(seen[1], `wA|sb: claimed work of main "lead" (session lead) was asked twice, and answered both times that it will do it, with no change between: #9 MP-9 (4 d). sb keeps asking it, and gives nothing back that it answers for. Decide whether the work waits there or goes to another main.`);
});
