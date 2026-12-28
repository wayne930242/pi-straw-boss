import assert from "node:assert/strict";
import { test } from "node:test";
import { drop, order, pairsOf, pause, resume, stop } from "../src/lineops.ts";
import { ANSWER_MS, forecast, placesOf, ranOf, unanswered } from "../src/lineforecast.ts";
import type { LineReading } from "../src/lineboard.ts";
import { pauseText } from "../src/linetext.ts";
import { linesView } from "../src/lineview.ts";
import { createLinePanel } from "../src/server/linepanel.ts";
import { createLineSign, placeWords } from "../src/server/linesign.ts";
import { createLineWatch } from "../src/server/linewatch.ts";
import { HOUR, LINE, MIN, world } from "./line-world.ts";

// The roster of the resource lines (docs/specs/2026-12-23-baton.md, "The roster in the GUI"): what the page gets of a line, what the boss does from it, and each session's place in the Herdr sidebar.

/** A line with the server's watch and the boss's acts on it. */
function desk() {
	const w = world(), log: string[] = [], tower: string[] = [], said: string[] = [];
	let names = [LINE];
	const watch = createLineWatch({
		names: () => names, open: () => w.line, now: w.wall.now, log: () => {}, cli: "node sb.mjs", sessions: async () => [], head: (s) => s, startOf: async (p) => w.startOf(p), alive: (p) => !w.gone.has(p),
		tell: async (to, text) => (said.push(`${to}: ${text}`), true), tellTower: async (_ws, text) => (tower.push(text), true),
	});
	const panel = createLinePanel({ watch: () => watch, now: w.wall.now, log: (event, facts) => void log.push(`${event} ${JSON.stringify(facts)}`) });
	const reading = (): LineReading[] => [{ look: w.line.look(), past: w.line.past }];
	return { ...w, watch, panel, log, said, tower, reading, none: () => { names = []; }, view: () => linesView(reading()).lines[0]!, act: async (op: string, body: Record<string, unknown> = {}) => { const r = await panel(op, { line: LINE, ...body }); return [r.status, (r.body as { error?: string }).error]; } };
}

test("the page gets who has the turn and who waits in order, why, what is related, and the last runs, and nothing of the process or its command", () => {
	const w = desk(), run = w.command("gate", { name: "alice", title: "MP-1", head: "secret --token x" }).ticket.try().turn!;
	run.starts({ pid: 900 });
	const a = w.session("A").join("db-main check", { urgent: "a customer waits" }), b = w.command("db-main load").id, c = w.command("late", { after: { at: w.wall.now() + HOUR } }).id;
	w.change((t) => order(t, LINE, b, a, w.wall.now(), undefined, "boss"));
	const v = w.view();
	assert.deepEqual(v.holders.map((h) => [h.entry!.what, h.entry!.name, h.entry!.title, h.entry!.state]), [["gate", "alice", "MP-1", "held"]]);
	assert.deepEqual(v.waiters.map((x) => [x.entry.id, x.entry.urgent, Boolean(x.unmet)]), [[b, undefined, false], [a, "a customer waits", false], [c, undefined, true]]);
	assert.deepEqual(v.waiters[0]!.entry.pin, { at: w.wall.now(), before: a, by: "boss" });
	assert.deepEqual(v.related, [{ a: b, b: a, names: ["db-main"] }]);
	assert.doesNotMatch(JSON.stringify(v), /secret|"pid"|"head"|"program"|"to"/);
	run.end("done", 12 * MIN);
	const like = w.entry(b)!;
	for (const what of ["one", "two", "three"]) w.change((t) => t.keep({ ...like, id: what, what }, "failed", MIN));
	assert.deepEqual(w.view().past.map((p) => [p.what, p.end, p.ms]), [["three", "failed", MIN], ["two", "failed", MIN], ["one", "failed", MIN]], "the last three, newest first");
});

test("the view of one reading is made once, whoever asks, and carries the heavy jobs' slots", () => {
	const w = desk(), rows = w.reading();
	let reads = 0;
	const past = rows[0]!.past, heavy = () => { reads++; return { holders: [{ id: "h1", session: "S", name: "web", label: "web vitest", since: "2026-12-24T01:00:00.000Z" }], waiters: [{ id: "h2", session: "T", name: "", label: "api tsc", queuedAt: 5 }], count: { total: 3, inForce: 2 } } as never; };
	rows[0]!.past = () => { reads++; return past(); };
	const view = linesView(rows, heavy);
	assert.equal(linesView(rows, heavy), view);
	assert.equal(reads, 2);
	assert.deepEqual(view.heavy, { inForce: 2, holders: [{ id: "h1", session: "S", name: "web", label: "web vitest", since: Date.UTC(2026, 11, 24, 1) }], waiters: [{ id: "h2", session: "T", label: "api tsc", since: 5 }] });
	assert.equal(linesView(w.reading(), () => { throw new Error("unreadable"); }).heavy, undefined);
	const hold = { id: "ab12cd34", session: "lead", name: "lead", why: "disk", scope: "all", from: 1, until: 9, except: [{ session: "S", at: 2 }] };
	assert.deepEqual(linesView(w.reading(), () => ({ holders: [], waiters: [], count: { total: 3, inForce: 2 }, holds: [hold] }) as never).heavy?.holds, [{ id: "ab12cd34", name: "lead", why: "disk", scope: "all", until: 9 }], "a hold's own line, without who is let through");
});

test("a joined turn over its cap needs the boss only once nobody answered for 5 minutes; a command never does", () => {
	const e = { kind: "join" as const, state: "held", cap: 30 * MIN, startedAt: 0 }, at = (ms: number, over = {}) => unanswered({ entry: { ...e, ...over } }, ms);
	assert.deepEqual([at(30 * MIN - 1), at(30 * MIN + ANSWER_MS - 1), at(30 * MIN + ANSWER_MS)], [false, false, true]);
	assert.equal(at(36 * MIN, { asked: 32 * MIN }), false, "asked 4 minutes ago");
	assert.equal(at(38 * MIN, { asked: 32 * MIN }), true);
	assert.equal(at(2 * HOUR, { kind: "command" }), false);
	assert.equal(at(38 * MIN, { asked: 32 * MIN, cap: HOUR }), false, "the cap was raised");
	assert.equal(unanswered({}, 0), false);
});

test("the boss moves an entry, and the page's next reading has it at once; an entry that left meanwhile is refused as a change", async () => {
	const w = desk();
	w.command("gate").ticket.try();
	const [a, b, c] = ["a", "b", "c"].map((x) => w.command(x).id);
	await w.watch.tick();
	const list = () => w.watch.reading()![0]!.look.waiters.map((x) => x.entry.what);
	assert.deepEqual(await w.act("move", { entry: c, before: b }), [200, undefined]);
	assert.deepEqual(list(), ["a", "c", "b"]);
	w.wall.advance(1);
	assert.deepEqual(await w.act("move", { entry: b, first: true }), [200, undefined]);
	assert.deepEqual(list(), ["b", "a", "c"]);
	assert.deepEqual(await w.act("move", { entry: b, first: true }), [200, undefined], "it is the first already");
	assert.deepEqual(await w.act("move", { entry: "deadbeef", before: a }), [409, "changed"]);
	assert.deepEqual(await w.act("move", { entry: a, before: "deadbeef" }), [409, "changed"]);
	for (const bad of [{}, { entry: 7, before: a }, { entry: a }, { entry: a, before: a }]) assert.deepEqual((await w.act("move", bad))[0], 400, JSON.stringify(bad));
	assert.deepEqual(await w.act("move", { line: "none", entry: a, before: b }), [404, "not_found"]);
	assert.deepEqual(await w.act("remove"), [404, "not_found"]);
	assert.equal(w.log.length, 3, "each act of his is in the server's log");
	w.none();
	assert.deepEqual(await w.act("pause"), [404, "not_found"], "it makes no line");
});

test("to the front goes past a booking whose time is still to come, and the answer names it: the booking has its time all the same; one that is due is stepped before", async () => {
	const w = desk(), run = w.command("gate").ticket.try().turn!, at = w.wall.now() + 20 * MIN, release = w.session("duty").join("release", { booked: at, after: { at }, urgent: "x" }), [a, b] = ["a", "b"].map((x) => w.command(x));
	const move = async (body: object) => (await w.panel("move", { line: LINE, ...body })).body;
	assert.deepEqual(w.view().waiters.map((x) => x.entry.what), ["release", "a", "b"]);
	assert.deepEqual(await move({ entry: b!.id, first: true }), { done: true, booked: { what: "release", at } });
	assert.deepEqual([w.view().waiters.map((x) => x.entry.what), w.entry(b!.id)!.pin!.before], [["release", "b", "a"], a!.id]);
	assert.deepEqual(await move({ entry: release, first: true }), { done: true, booked: { what: "release", at } });
	assert.equal(w.entry(release)!.pin, undefined);
	assert.deepEqual(await move({ entry: a!.id, before: release }), { done: true, booked: { what: "release", at } }, "nor does a move right before it take its time");
	w.pass(21 * MIN, () => run.beat(), a!.ticket.try, b!.ticket.try);
	assert.deepEqual(w.view().waiters.map((x) => x.entry.what)[0], "release");
	assert.deepEqual(await move({ entry: a!.id, first: true }), { done: true });
	assert.deepEqual(w.view().waiters.map((x) => x.entry.what).slice(0, 2), ["a", "release"]);
});

test("a move he asked for from an older look is refused when the entry stands ahead already, so it never goes back", async () => {
	const w = desk();
	w.command("gate").ticket.try();
	const [a, b, e] = ["a", "b", "e"].map((x) => w.command(x).id);
	w.change((t) => order(t, LINE, e!, a!, w.wall.now()));
	assert.deepEqual(await w.act("move", { entry: e, before: b }), [409, "changed"]);
	assert.deepEqual(w.view().waiters.map((x) => x.entry.what), ["e", "a", "b"]);
});

test("a stop is for the turn it was pressed on: an entry that is back in line before its program started does not carry it into the next turn", async () => {
	for (const back of ["itself", "found dead"]) {
		const w = desk(), gate = w.command("gate", { session: "S" }), run = gate.ticket.try().turn!;
		assert.deepEqual(await w.act("stop", { entry: gate.id }), [200, undefined]);
		if (back === "itself") run.back(); else (w.gone.add(gate.pid), w.change(() => {}));
		assert.deepEqual([w.entry(gate.id)!.state, w.entry(gate.id)!.stop], ["waiting", undefined], back);
		w.gone.add(gate.pid);
		const again = w.command("gate", { session: "S" });
		assert.equal(again.id, gate.id);
		assert.equal(again.ticket.try().turn!.stopped(), false, back);
	}
});

test("related entries are found with each entry's names read once, however many wait", () => {
	const w = world();
	for (let i = 0; i < 12; i++) w.command(`load ${i} of db-main`);
	let read = 0;
	const pairs = pairsOf(w.line.look(), (text) => (read++, [text.slice(-7)]));
	assert.deepEqual([pairs.length, read], [66, 12]);
});

test("the boss's pause says it is his, ends by itself when he gave a time, and no tower is asked about one without an end", async () => {
	const w = desk();
	assert.deepEqual(await w.act("pause", { why: "  the disk\nis swapped ", minutes: 30 }), [200, undefined]);
	assert.match(pauseText(w.line.look(), w.wall.now())!, /^paused by the boss until .*: the disk is swapped$/);
	assert.deepEqual(w.view().pause, { why: "the disk is swapped", until: w.wall.now() + 30 * MIN, at: w.wall.now(), boss: true });
	w.wall.advance(30 * MIN);
	assert.equal(w.line.look().pause, undefined);
	assert.deepEqual(await w.act("pause"), [200, undefined], "a reason is his to leave out");
	for (let i = 0; i < 90; i++) (w.wall.advance(MIN / 2), await w.watch.tick());
	assert.deepEqual(w.tower, []);
	assert.deepEqual(await w.act("resume"), [200, undefined]);
	assert.equal(w.line.look().pause, undefined);
	for (const minutes of [0, -5, "30", 8 * 24 * 60, NaN]) assert.equal((await w.act("pause", { minutes }))[0], 400, String(minutes));
	w.change((t) => pause(t, LINE, { why: "x", at: w.wall.now(), by: "w1" }));
	for (let i = 0; i < 61; i++) (w.wall.advance(MIN / 2), await w.watch.tick());
	assert.equal(w.tower.length, 1, "a tower's own pause still is");
	w.change((t) => resume(t, LINE));
});

test("the boss takes an entry off the line and its session hears that it was him; one whose turn came meanwhile is not stopped by that", async () => {
	const w = desk(), run = w.command("gate").ticket.try().turn!, a = w.session("A"), uat = a.join("uat"), next = w.command("next");
	assert.deepEqual(await w.act("drop", { entry: uat }), [200, undefined]);
	assert.deepEqual(w.over(), [["uat", "dropped", `the boss took «uat» (${uat}) off the line ${LINE}.`]]);
	run.end("done");
	const got = next.ticket.try().turn!;
	assert.deepEqual(await w.act("drop", { entry: next.id }), [409, "started"]);
	assert.equal(got.stopped(), false);
});

test("the boss stops a turn: a joined one is off the line at once, and a running command is told to end, keeps no place, and counts as stopped", async () => {
	const w = desk(), a = w.session("A"), uat = a.join("uat");
	a.start();
	assert.deepEqual(await w.act("stop", { entry: uat }), [200, undefined]);
	assert.deepEqual(w.over(), [["uat", "dropped", `the boss took «uat» (${uat}) off the line ${LINE}. Its turn is over: do not use the resource any more.`]]);
	const gate = w.command("gate"), run = gate.ticket.try().turn!;
	run.starts({ pid: 900 });
	assert.equal(run.stopped(), false);
	w.change((t) => t.put({ ...t.find(gate.id)!.entry, yield: { at: 0, why: "x" } }, 1));
	assert.deepEqual(await w.act("stop", { entry: gate.id }), [200, undefined]);
	assert.equal(run.stopped(), true);
	assert.equal(typeof w.view().holders[0]!.entry!.stop, "number", "the page shows that it is on its way");
	run.end("stopped", 5 * MIN);
	assert.deepEqual(w.seen(), [], "no place of its own again, though a tower had asked it to make way");
	assert.equal(w.line.past().at(-1)!.end, "stopped");
	const b = w.command("b").id;
	assert.deepEqual(await w.act("stop", { entry: b }), [409, "changed"], "it has no turn");
	assert.throws(() => w.change((t) => stop(t, LINE, "deadbeef", 0)), /no entry deadbeef/);
	w.change((t) => drop(t, LINE, b, "gone", 0));
	assert.match(String(w.over().find((x) => x[0] === "b")![2]), /^the tower took/, "a tower's drop still says so");
});

test("each session's place: the turn it has first, then its nearest place among those who can take one", () => {
	const w = desk(), gate = w.command("gate", { session: "S" }).ticket.try().turn!;
	w.command("one", { session: "A" });
	w.command("later", { session: "B", after: { at: w.wall.now() + HOUR } });
	w.command("two", { session: "C" });
	w.command("three", { session: "A" });
	const other = { line: "db", holders: [{ entry: { session: "A", state: "offered" } }], waiters: [{ entry: { session: "S" } }] }, at = placesOf([w.line.look(), other]);
	assert.deepEqual([...at], [["S", [{ line: LINE, at: "using" }, { line: "db", at: "waiting", place: 1 }]], ["A", [{ line: "db", at: "offered" }, { line: LINE, at: "waiting", place: 1 }]], ["C", [{ line: LINE, at: "waiting", place: 2 }]], ["B", [{ line: LINE, at: "waiting" }]]]);
	assert.deepEqual([...at.values()].map((p) => placeWords(p, "zh-TW")), ["使用 box2 中 +1", "輪到用 db +1", "box2 第 2 位", "box2 排隊中"]);
	assert.deepEqual([...at.values()].map((p) => placeWords(p, "en")), ["using box2 +1", "your turn: db +1", "box2: no. 2", "box2: in line"]);
	gate.end("done");
});

test("the sidebar's token is written when a place changes and before it lapses, cleared when the session left, and one an earlier server left is cleared at the start", async () => {
	const w = desk(), sent: string[] = [], pane: Record<string, string | undefined> = { S: "p1", A: "p2" };
	let fail = false;
	const sign = createLineSign({ now: w.wall.now, locale: () => "zh-TW", paneOf: async (s) => pane[s], stale: async () => ["p2", "p9"], report: async (p, text) => { if (fail) throw new Error("Herdr is busy"); sent.push(`${p}=${text ?? "-"}`); } }), look = async () => { await sign(w.reading()); return sent.splice(0); };
	const gate = w.command("gate", { session: "S" }).ticket.try().turn!, one = w.command("one", { session: "A" });
	assert.deepEqual(await look(), ["p9=-", "p1=使用 box2 中", "p2=box2 第 1 位"]);
	assert.deepEqual(await look(), []);
	for (let i = 0; i < 4; i++) (w.wall.advance(MIN), gate.beat(), one.ticket.try());
	assert.deepEqual(await look(), ["p1=使用 box2 中", "p2=box2 第 1 位"], "Herdr drops a token after 10 minutes");
	gate.end("done");
	fail = true;
	assert.deepEqual(await look(), []);
	fail = false;
	assert.deepEqual(await look(), ["p1=-"], "what could not be written is written at the next look");
	one.ticket.try();
	pane.A = "p3";
	assert.deepEqual(await look(), ["p2=-", "p3=使用 box2 中"], "a session that moved leaves nothing behind");
	pane.A = undefined;
	assert.deepEqual(await look(), ["p3=-"]);
});

test("an entry past its 15 minutes that stays only for a word to its session has left: it has no place, delays nobody, and cannot be moved", async () => {
	const w = desk(), run = w.command("gate", { session: "S", est: { low: 10 * MIN, high: 20 * MIN } }).ticket.try().turn!, old = w.command("old", { session: "A" }), next = w.command("next", { session: "B" });
	run.starts({ pid: 900 });
	old.ticket.leave();
	w.change((t) => t.put({ ...t.find(old.id)!.entry, news: "a word" }));
	assert.deepEqual(w.view().waiters.map((x) => [x.entry.id, x.kept, x.parted]), [[old.id, true, undefined], [next.id, undefined, undefined]], "its place stands");
	const rest = () => Math.max(0, 20 * MIN - ranOf(w.wall.now())(w.line.look().holders[0]!.entry!)!), wait = () => forecast(w.line.look(), w.wall.now(), ranOf(w.wall.now())).get(next.id)!.high;
	assert.ok(wait() > rest(), "that run may come back and go first");
	for (let i = 0; i < 16; i++) (w.wall.advance(MIN), run.beat(), next.ticket.try());
	const look = w.line.look(), times = forecast(look, w.wall.now(), ranOf(w.wall.now()));
	assert.deepEqual(w.view().waiters.map((x) => [x.entry.id, x.parted]), [[old.id, true], [next.id, undefined]]);
	assert.equal(times.has(old.id), false);
	assert.equal(wait(), rest(), "only the turn that runs is ahead of the next one");
	assert.deepEqual([...placesOf([look]).keys()], ["S", "B"]);
	const last = w.command("last");
	assert.deepEqual(await w.act("move", { entry: old.id, first: true }), [409, "changed"]);
	assert.deepEqual(await w.act("move", { entry: last.id, first: true }), [200, undefined]);
	assert.equal(w.entry(last.id)!.pin!.before, next.id, "the first is the first that still waits");
	run.end("done");
});
