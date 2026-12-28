import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type Entry, HISTORY_RUNS, KEEP_MS, LINE_STEP_MIN, type Line, openLine, type Ticket, trimPast, type Turn, type TurnRequest } from "../src/lines.ts";
import { forecast, lineText, missText, parseAfter, parseRange, parseSpan, rangeText } from "../src/linetext.ts";
import { takeLock } from "../src/server/trainlock.ts";
import { STALE_MS } from "../src/slotfiles.ts";
import { fakeClock } from "./fake-clock.ts";

// The table of the resource lines (docs/specs/2026-12-23-baton.md): the clock, the pids and the programs are this test's own, so nothing sleeps and no process starts.

const MIN = 60_000;
function world() {
	const root = mkdtempSync(join(process.env.SB_TEST_ROOT!, "lines-")), wall = fakeClock(Date.UTC(2026, 11, 23, 12)), gone = new Set<number>(), programs = new Set<number>();
	let pid = 100;
	const w = {
		root, wall, gone, programs, dir: join(root, "box2"),
		/** The line as one process sees it. */
		process(line = "box2", runs = (p: { pid: number }) => programs.has(p.pid)) {
			const me = ++pid;
			return { pid: me, line: openLine({ root, line, now: wall.now, mono: wall.now, pid: me, alive: (p) => !gone.has(p), startOf: () => "start", runs, heartbeatMs: 2 ** 30 }) };
		},
		join(what: string, over: Partial<TurnRequest> = {}, line = "box2") {
			wall.advance(1); // two entries of one millisecond stand by their random ids
			const p = w.process(line);
			return { ...p, ticket: p.line.enter(req(what, over))! };
		},
		waits: () => readdirSync(join(root, "box2", "wait")).sort(),
		locks: () => readdirSync(join(root, "box2")).filter((n) => /^\d+\.lock$/.test(n)).sort(),
		body: (k = 1) => JSON.parse(readFileSync(join(root, "box2", `${k}.lock`), "utf8")) as Entry & Record<string, unknown>,
		config: (c: object) => { mkdirSync(join(root, "box2"), { recursive: true }); writeFileSync(join(root, "box2", "line.json"), JSON.stringify(c)); },
		/** Moves the clock to this minute since the start. */
		minute: (n: number) => wall.advance(Date.UTC(2026, 11, 23, 12) + n * MIN - wall.now()),
		/** Lets time pass as it does for processes that look: in steps of 30 s, each look after every one. A longer gap between two looks is a sleep of the computer. */
		pass: (ms: number, ...looks: (() => unknown)[]) => { for (let left = ms; left > 0; left -= 30_000) { wall.advance(Math.min(left, 30_000)); for (const look of looks) look(); } },
		order: (line: Line) => line.look().waiters.map((x) => x.entry.what),
	};
	return w;
}
const req = (what: string, over: Partial<TurnRequest> = {}): TurnRequest => ({ what, key: what, session: `s-${what}`, est: { low: 10 * MIN, high: 20 * MIN }, cap: 30 * MIN, tier: "normal", head: "npm test", ...over });

test("a live borrower outlasts a twenty-minute sleep, but a reused pid is not the borrower", () => {
	const w = world(), a = w.join("borrow");
	a.ticket.pulse();
	a.line.change(t => t.put({ ...a.ticket.entry, away: "box", started: "start" }));
	w.wall.advance(20 * MIN);
	assert.equal(a.line.look().waiters[0]?.entry.away, "box");
	a.line.change(t => { assert.equal(t.find(a.ticket.entry.id)?.entry.away, "box"); });
	const reused = openLine({ root: w.root, line: "box2", now: w.wall.now, alive: () => true, startOf: () => "another" });
	assert.equal(reused.look().waiters.length, 0);
	a.ticket.pulse(); assert.ok(existsSync(join(w.dir, "wake")));
});

test("a borrowed entry whose file is fresh asks no process for its start time", () => {
	const w = world(), a = w.join("borrow");
	a.line.change(t => t.put({ ...a.ticket.entry, away: "box", started: "start" })); a.ticket.pulse();
	let asked = 0;
	const other = openLine({ root: w.root, line: "box2", now: w.wall.now, alive: () => true, startOf: () => { asked++; return "start"; } });
	assert.equal(other.look().waiters[0]?.entry.away, "box"); assert.equal(asked, 0);
	w.wall.advance(4 * MIN); assert.equal(other.look().waiters[0]?.entry.away, "box"); assert.ok(asked > 0);
});

test("a turn passes in the order of arrival, and one ends before the next begins", () => {
	const w = world(), a = w.join("a");
	w.wall.advance(1000);
	const b = w.join("b");
	const turn = a.ticket.try().turn!;
	assert.equal(turn.k, 1);
	const wait = b.ticket.try();
	assert.deepEqual([wait.turn, wait.place, wait.waiting], [undefined, 1, 1]);
	assert.equal(wait.look.holders[0]?.entry?.what, "a");
	assert.equal(turn.starts({ pid: 1 }), "ok");
	assert.equal(b.ticket.try().turn, undefined);
	assert.equal(turn.end("done", 5 * MIN), true);
	assert.ok(b.ticket.try().turn, "the next look takes it");
	assert.deepEqual([w.locks(), w.waits()], [["1.lock"], []]);
});

test("the order: high stands 30 minutes before normal, urgent and the boss's turns stand first by arrival, and those passed over keep their age", () => {
	assert.equal(LINE_STEP_MIN, 30);
	const w = world(), at = (what: string, minute: number, over: Partial<TurnRequest> = {}) => { w.minute(minute); return w.join(what, over); };
	const holder = at("holder", 0).ticket.try().turn!;
	const n0 = at("n0", 0);
	at("n25", 0.5); at("low", 1, { tier: "low" }); at("high29", 1.9, { tier: "high" }); at("urgent-todo", 2, { tier: "urgent" }); at("why", 2.2, { urgent: "ws02 is down" }); at("boss", 2.4, { boss: true });
	assert.deepEqual(w.order(n0.line), ["urgent-todo", "why", "boss", "high29", "n0", "n25", "low"]);
	assert.deepEqual([at("last", 2.5, { tier: "urgent" }).ticket.try().turn, w.locks()], [undefined, ["1.lock"]], "nobody runs beside the holder");
	holder.end("done");
	const w2 = world(), first = w2.join("held").ticket.try().turn!, n = w2.join("normal");
	for (const minute of [29, 31]) {
		w2.minute(minute);
		first.beat(); n.ticket.try();
		w2.join(`high at ${minute}`, { tier: "high" });
	}
	assert.deepEqual(w2.order(n.line), ["high at 29", "normal", "high at 31"]);
});

test("an urgent entry and a turn the boss started wait for the running turn, however long the line is", () => {
	const w = world(), turn = w.join("a").ticket.try().turn!, b = w.join("b"), boss = w.join("boss", { boss: true }), urgent = w.join("urgent", { urgent: "the boss waits at the screen" });
	for (const p of [b, boss, urgent]) assert.equal(p.ticket.try().turn, undefined);
	assert.deepEqual(w.locks(), ["1.lock"]);
	turn.end("done");
	assert.equal(b.ticket.try().turn, undefined, "passed over");
	const next = boss.ticket.try().turn;
	assert.ok(next, "the first of the urgent ones by arrival");
	assert.equal(w.body().boss, true);
	assert.equal(urgent.ticket.try().turn, undefined);
	next.end("done");
	assert.ok(urgent.ticket.try().turn);
	assert.equal(w.body().urgent, "the boss waits at the screen", "the reason is kept");
});

test("after: a time or another entry not met yet lets others pass; an entry elsewhere on this computer counts too", () => {
	const w = world(), hold = w.join("gate"), a = w.join("at 13", { after: { at: Date.UTC(2026, 11, 23, 13) } }), b = w.join("after gate", { after: { entry: hold.ticket.entry.id } }), c = w.join("c");
	const gate = hold.ticket.try().turn!;
	assert.deepEqual(a.line.look().waiters.map((x) => [x.entry.what, x.unmet ?? false]), [["at 13", true], ["after gate", true], ["c", false]]);
	assert.equal(c.ticket.try().place, 1, "the unmet are not counted");
	const other = w.join("other line", { after: { entry: hold.ticket.entry.id } }, "db1");
	assert.equal(other.ticket.try().turn, undefined, "it waits for an entry of box2");
	gate.end("done");
	assert.ok(other.ticket.try().turn);
	assert.equal(a.ticket.try().turn, undefined);
	const next = b.ticket.try().turn!;
	assert.ok(next, "its entry ended");
	next.end("done");
	c.ticket.try().turn!.end("done");
	assert.equal(a.ticket.try().turn, undefined, "an empty line passes no turn before the time");
	let last: Turn | undefined;
	w.pass(60 * MIN, () => (last ??= a.ticket.try().turn));
	assert.ok(last);
});

test("a pause stops the next turn and not the running one, and ends at its time; the width lets that many in, and a narrowed line waits until enough turns ended", () => {
	const w = world(), a = w.join("a"), b = w.join("b"), c = w.join("c");
	const turn = a.ticket.try().turn!;
	w.config({ v: 9, width: 2, pause: { why: "release", until: new Date(w.wall.now() + 5 * MIN).toISOString() }, later: true });
	const paused = b.ticket.try();
	assert.deepEqual([paused.turn, paused.look.pause?.why, paused.look.width], [undefined, "release", 2]);
	assert.equal(turn.starts({ pid: 1 }), "ok");
	let second: Turn | undefined, third: Turn | undefined;
	const looks = [() => turn.beat(), () => (second ??= b.ticket.try().turn), () => (third ??= c.ticket.try().turn)];
	w.pass(4.5 * MIN, ...looks);
	assert.deepEqual([second, third], [undefined, undefined], "still paused");
	w.pass(0.5 * MIN, ...looks);
	assert.deepEqual([second?.k, third], [2, undefined]);
	w.config({ width: 1 });
	turn.end("done");
	assert.equal(c.ticket.try().turn, undefined, "turn 2 still runs and the width is 1");
	second!.end("done");
	assert.equal(c.ticket.try().turn?.k, 1);
	assert.ok(existsSync(join(w.dir, "line.json")));
});

test("a dead wrapper's turn passes on only once its program is gone; one that never started a program is freed at once, and its time is kept as dead", () => {
	const w = world(), a = w.join("a"), b = w.join("b"), c = w.join("c");
	const turn = a.ticket.try().turn!;
	w.programs.add(7);
	turn.starts({ pid: 7 });
	w.wall.advance(MIN);
	turn.beat();
	w.gone.add(a.pid);
	const waits = b.ticket.try();
	assert.deepEqual([waits.turn, waits.look.holders[0]?.gone], [undefined, true]);
	w.programs.delete(7);
	const next = b.ticket.try().turn!;
	assert.ok(next);
	assert.deepEqual(b.line.past().map((r) => [r.what, r.end, r.ms]), [["a", "dead", MIN]]);
	w.gone.add(b.pid); // before its program started
	assert.ok(c.ticket.try().turn);
	assert.equal(c.line.past().length, 1, "no time of a run that did not run");
	assert.deepEqual(c.line.look().waiters.map((x) => [x.entry.id, x.kept]), [[b.ticket.entry.id, true]], "and its place is kept, as a waiter's is (review F006)");
	const again = w.join("b");
	assert.deepEqual([again.ticket.back, again.ticket.entry.id, again.ticket.entry.takenAt, again.ticket.entry.state], [true, b.ticket.entry.id, undefined, "waiting"]);
});

test("a dead wrapper's turn stands while a group its program started runs, or the guard that ends them; one that merely stood still is not held by its guard (review F001)", () => {
	const w = world(), a = w.join("a"), b = w.join("b"), turn = a.ticket.try().turn!;
	assert.equal(turn.starts({ pid: 7 }, { pid: 9 }), "ok");
	assert.equal(turn.note({ groups: [{ pid: 8, started: "s" }] }), "ok");
	w.gone.add(a.pid);
	for (const last of [7, 8, 9]) {
		w.programs.clear();
		w.programs.add(last);
		assert.deepEqual([b.ticket.try().turn, w.locks()], [undefined, ["1.lock"]], `${last} alone still runs`);
	}
	w.programs.clear();
	const next = b.ticket.try().turn!;
	assert.ok(next);
	w.programs.add(9);
	assert.equal(next.starts({ pid: 17 }, { pid: 9 }), "ok");
	const c = w.join("c");
	let third: Turn | undefined;
	for (let t = 0; t <= STALE_MS + 4000 && !third; t += 2000) (w.wall.advance(2000), third = c.ticket.try().turn);
	assert.ok(third, "b stands still, its program ended, and its guard waits for b");
});

test("a turn is given up before its program: the place is kept with its age, and the next one passes (review F006)", () => {
	const w = world(), a = w.join("a", { session: "s1", key: "gate" }), turn = a.ticket.try().turn!, b = w.join("b");
	assert.equal(turn.back(), true);
	assert.deepEqual(b.line.look().waiters.map((x) => [x.entry.id, x.kept ?? false]), [[a.ticket.entry.id, true], [b.ticket.entry.id, false]]);
	assert.ok(b.ticket.try().turn);
	const again = w.join("a", { session: "s1", key: "gate" });
	assert.deepEqual([again.ticket.back, again.ticket.entry.queuedAt, again.line.past()], [true, a.ticket.entry.queuedAt, []]);
	// Killed before it could say so, with nobody looking since: joining again takes the place back too.
	const w2 = world(), dead = w2.join("a");
	assert.ok(dead.ticket.try().turn);
	w2.gone.add(dead.pid);
	const back = w2.join("a");
	assert.deepEqual([back.ticket.back, back.ticket.entry.id, w2.locks()], [true, dead.ticket.entry.id, []]);
});

test("a turn's file is rewritten only inside the line's step: leaving it waits for another process's change, and never touches a turn that went to another (review F010)", () => {
	const w = world(), a = w.join("a"), b = w.join("b"), turn = a.ticket.try().turn!;
	turn.starts({ pid: 7 });
	const other = takeLock(w.dir, "step", { train: "box2", step: 0, pid: process.pid, started: "start" }, { startOf: () => "start" });
	assert.ok(other.ok);
	assert.deepEqual([turn.leave("cap", 5 * MIN), turn.note({ end: "done" }), w.body().end], [undefined, undefined, undefined]);
	other.release();
	assert.deepEqual([turn.leave("cap", 5 * MIN), w.body().end], [true, "cap"]);
	w.gone.add(a.pid);
	const next = b.ticket.try().turn!;
	assert.deepEqual(b.line.past().map((r) => [r.what, r.end, r.ms]), [["a", "cap", 5 * MIN]]);
	const before = readFileSync(join(w.dir, "1.lock"), "utf8");
	turn.leave("stopped");
	assert.equal(turn.note({ end: "done" }), "lost");
	assert.equal(readFileSync(join(w.dir, "1.lock"), "utf8"), before);
	assert.equal(next.end("done"), true);
});

test("two processes that find the same dead turn: while one frees it no other changes the line, so it does not remove the turn the other has just taken (review F009)", () => {
	const w = world(), dead = w.join("dead"), turn = dead.ticket.try().turn!;
	turn.starts({ pid: 7 });
	w.gone.add(dead.pid);
	// b looks twice: in line, then inside the step, where it has read the waiters when it asks whether the dead turn's program runs. Right then an urgent entry comes and takes the turn, if it can.
	let asked = 0, urgent: ReturnType<Line["enter"]>, taken: Turn | undefined;
	const a = w.process();
	w.wall.advance(1);
	const b = w.process("box2", () => { if (++asked === 2) (urgent = a.line.enter(req("a", { urgent: "now" })), taken = urgent?.try().turn); return false; }), ticket = b.line.enter(req("b"))!;
	asked = 0;
	const mine = ticket.try().turn;
	assert.deepEqual([Boolean(mine), Boolean(taken), w.locks(), w.body().what], [true, false, ["1.lock"], "b"], "one turn, and its file is its holder's");
	assert.equal(asked, 2);
	assert.equal(urgent, undefined, "the other was told to look again");
	assert.equal(a.line.enter(req("a", { urgent: "now" }))!.try().turn, undefined);
});

test("a holder that stood still for over 3 minutes: with its program running it keeps the turn; before its program it loses it, and `starts` says so", () => {
	for (const running of [true, false]) {
		const w = world(), a = w.join("a"), b = w.join("b"), first = a.ticket.try().turn!;
		if (running) (w.programs.add(5), assert.equal(first.starts({ pid: 5 }), "ok"));
		let second: Turn | undefined;
		for (let t = 0; t <= STALE_MS + 4000 && !second; t += 2000) (w.wall.advance(2000), second = b.ticket.try().turn);
		assert.equal(Boolean(second), !running);
		if (running) { assert.equal(first.end("done", 1), true); continue; }
		assert.equal(first.starts({ pid: 5 }), "lost");
		assert.equal(first.end("done", 1), true);
		assert.deepEqual([w.body().what, a.ticket.try().turn, w.order(a.line)], ["b", undefined, ["a"]], "it stands in line again, and the other's turn is untouched");
	}
});

test("a sleep of the computer frees nobody: the first look after it marks the wake, and the turn is still its holder's", () => {
	const w = world(), a = w.join("a"), b = w.join("b"), turn = a.ticket.try().turn!;
	b.ticket.try();
	w.wall.advance(8 * 3600_000);
	assert.ok(8 * 3600_000 > STALE_MS && 8 * 3600_000 > KEEP_MS);
	assert.deepEqual([b.ticket.try().wake, w.locks()], [true, ["1.lock"]]);
	assert.equal(turn.starts({ pid: 3 }), "ok", "the turn is still its own");
	assert.equal(b.ticket.try().look.waiters.length, 1);
});

test("a place is kept 15 minutes for the same session and key: others pass, joining again takes it back with its age, and another session does not get it", () => {
	const w = world(), turn = w.join("holder").ticket.try().turn!, a = w.join("a", { session: "s1", key: "gate", tier: "normal", urgent: "old reason" });
	w.wall.advance(1000);
	const b = w.join("b");
	a.ticket.leave();
	w.gone.add(a.pid);
	assert.deepEqual(b.line.look().waiters.map((x) => [x.entry.what, x.kept ?? false]), [["a", true], ["b", false]]);
	assert.equal(b.ticket.try().place, 1);
	const other = w.join("x", { session: "s2", key: "gate" });
	assert.equal(other.ticket.back, false);
	w.wall.advance(14 * MIN);
	turn.beat(); b.ticket.try(); other.ticket.try();
	const again = w.join("a, again", { session: "s1", key: "gate" });
	assert.deepEqual([again.ticket.back, again.ticket.entry.id, again.ticket.entry.queuedAt, again.ticket.entry.urgent], [true, a.ticket.entry.id, a.ticket.entry.queuedAt, undefined]);
	assert.deepEqual(w.order(b.line), ["a, again", "b", "x"]);
	// A killed process (no goodbye) keeps its place too; after 15 minutes it is gone.
	w.gone.add(b.pid);
	assert.equal(again.line.look().waiters.find((x) => x.entry.what === "b")?.kept, true);
	for (let i = 0; i < 31; i++) (w.wall.advance(30_000), turn.beat(), again.ticket.try(), other.ticket.try());
	assert.deepEqual(w.order(again.line), ["a, again", "x"]);
	assert.equal(w.join("b2", { session: "s-b", key: "b" }).ticket.back, false);
});

test("two waiting entries of one session and key are two entries: only a place whose process is gone is taken back", () => {
	const w = world();
	w.join("a", { session: "s1", key: "gate" });
	const second = w.join("a", { session: "s1", key: "gate" });
	assert.equal(second.ticket.back, false);
	assert.equal(second.line.look().waiters.length, 2);
});

test("the format stays open: fields of a newer sb move on with an entry, and a lock this one cannot read holds its turn", () => {
	const w = world(), a = w.join("a"), file = join(w.dir, "wait", `${a.ticket.entry.id}.json`);
	writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), joined: ["b"], carrier: { of: 1 } }));
	const turn = a.ticket.try().turn!;
	turn.starts({ pid: 4 });
	assert.deepEqual([w.body().joined, w.body().carrier], [["b"], { of: 1 }]);
	turn.end("done");
	writeFileSync(join(w.dir, "1.lock"), JSON.stringify({ v: 2, kind: "session", id: "abcdef01" }));
	writeFileSync(join(w.dir, "wait", "abcdef0123.json"), JSON.stringify({ v: 2, kind: "session", id: "abcdef0123" }));
	const b = w.join("b");
	for (let i = 0; i < 40; i++) (w.wall.advance(30_000), b.ticket.try());
	assert.equal(b.ticket.try().turn, undefined);
	assert.deepEqual([w.locks(), existsSync(join(w.dir, "wait", "abcdef0123.json"))], [["1.lock"], true], "and neither is removed");
});

test("the last 20 times are kept per key, and an estimate they miss is named", () => {
	const w = world(), run = (key: string, ms: number, end: "done" | "failed" | "cap" = "done") => { const p = w.join(key, { key }); p.ticket.try().turn!.end(end, ms); return p.line; };
	for (let i = 0; i < 25; i++) run("gate", (i + 1) * MIN);
	const line = run("other", MIN), past = line.past();
	assert.deepEqual([past.filter((r) => r.key === "gate").length, past.find((r) => r.key === "gate")?.ms, past.at(-1)?.key], [HISTORY_RUNS, 6 * MIN, "other"]);
	assert.equal(missText(past, "gate", { low: 10 * MIN, high: 20 * MIN }), "you said 10–20 min; the last five took 21–25 min");
	assert.equal(missText(past, "gate", { low: 20 * MIN, high: 25 * MIN }), undefined);
	assert.equal(missText(past, "none", { low: 1, high: 2 }), undefined);
	run("other", 9 * MIN, "failed");
	assert.equal(missText(line.past(), "other", { low: 1000, high: 2 * MIN }), undefined, "a failed run says nothing of how long the job takes");
	const many = Array.from({ length: 60 }, (_, i) => ({ ...past[0]!, id: String(i), key: `k${i}` }));
	assert.deepEqual([trimPast(many).length, trimPast(many)[0]?.key], [50, "k10"]);
});

test("what waits for an entry that a hold stops has no forecast, however far behind it is, and the others keep theirs", () => {
	const w = world(), [held, next, last, free] = ["held", "next", "last", "free"].map((what) => w.join(what).ticket.entry) as [Entry, Entry, Entry, Entry];
	const look = { line: "box2", width: 1, holders: [], waiters: [{ entry: held, held: "ab12cd34" }, { entry: { ...next, after: { entry: held.id } }, unmet: true as const }, { entry: { ...last, after: { entry: next.id } }, unmet: true as const }, { entry: free }] };
	assert.deepEqual([...forecast(look, w.wall.now(), () => 0).keys()], [free.id]);
	const carried = { ...look, waiters: [look.waiters[0]!, { entry: { ...next, with: held.id }, carried: true as const }, look.waiters[2]!, look.waiters[3]!] };
	assert.deepEqual([...forecast(carried, w.wall.now(), () => 0).keys()], [free.id], "nor what waits for one that it carries");
});

test("the forecast sums what is ahead, low and high, and names no time while a pause has no end", () => {
	const w = world(), a = w.join("a", { est: { low: 10 * MIN, high: 20 * MIN } }), b = w.join("b", { est: { low: 5 * MIN, high: 10 * MIN } }), c = w.join("c");
	a.ticket.try().turn!.starts({ pid: 1 });
	w.wall.advance(4 * MIN);
	const ran = (e: Entry) => (e.startedAt === undefined ? undefined : w.wall.now() - e.startedAt), look = () => ({ ...c.line.look(), waiters: [b, c].map((p) => ({ entry: p.ticket.entry })), holders: [{ k: 1, entry: w.body() as Entry }] });
	let f = forecast(look(), w.wall.now(), ran);
	assert.deepEqual([f.get(b.ticket.entry.id), f.get(c.ticket.entry.id)], [{ low: 6 * MIN, high: 16 * MIN }, { low: 11 * MIN, high: 26 * MIN }]);
	w.wall.advance(18 * MIN); // past its range: it may run to its cap
	f = forecast(look(), w.wall.now(), ran);
	assert.deepEqual(f.get(b.ticket.entry.id), { low: 0, high: 8 * MIN });
	assert.match(lineText(look(), [], w.wall.now(), ran), /^box2: 2 in line\n {2}now: «a», 22 min of 10–20 min, past its range, cap 30 min \(s-a, [0-9a-f]{8}\)\n {2}1\. «b» · 5–10 min, cap 30 min · forecast: in 0 s – 8 min \(/);
	assert.equal(forecast({ ...look(), pause: { why: "x", at: 0 } }, w.wall.now(), ran).size, 0);
	assert.equal(forecast({ ...look(), pause: { why: "x", at: 0, until: w.wall.now() + 60 * MIN } }, w.wall.now(), ran).get(b.ticket.entry.id)?.low, 60 * MIN);
});

test("times as a person writes them", () => {
	assert.deepEqual([parseRange("10-20m"), parseRange("90s-5m"), parseRange("30m"), parseRange("1–2h"), parseRange("20-10m"), parseRange("10"), parseRange("a-b")], [{ low: 10 * MIN, high: 20 * MIN }, { low: 90_000, high: 5 * MIN }, { low: 30 * MIN, high: 30 * MIN }, { low: 60 * MIN, high: 120 * MIN }, undefined, undefined, undefined]);
	assert.deepEqual([parseSpan("1h30m"), parseSpan("1.5h"), parseSpan("0m"), parseSpan("30m x")], [90 * MIN, 90 * MIN, undefined, undefined]);
	const at = (h: number, m = 0, day = 23) => new Date(2026, 11, day, h, m).getTime();
	assert.deepEqual([parseAfter("08:00", at(23)), parseAfter("08:00", at(9)), parseAfter("23:30", at(1, 0, 24)), parseAfter("00f1e2d3", 0), parseAfter("soon", 0)], [{ at: at(8, 0, 24) }, { at: at(8) }, { at: at(23, 30) }, { entry: "00f1e2d3" }, undefined]);
	assert.deepEqual([rangeText({ low: 45_000, high: 5 * MIN }), rangeText({ low: 60 * MIN, high: 100 * MIN })], ["45 s – 5 min", "60 min – 1 h 40 min"]);
});

// ---- 200 random runs

const FIRST = Number(process.env.LINES_SIM_FIRST ?? 1), RUNS = Number(process.env.LINES_SIM_RUNS ?? 200);
/** One random run: wrappers that wait, start a program, end it, stop it at its cap, are killed, stand still for minutes, or join again; and a computer that sleeps. The programs live on their own, as real ones do. */
function simulate(seed: number) {
	let state = seed >>> 0;
	const rnd = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32, int = (low: number, high: number) => low + Math.floor(rnd() * (high - low + 1)), chance = (p: number) => rnd() < p;
	interface Proc { pid: number; key: string; line: Line; ticket: Ticket; turn?: Turn; phase: "wait" | "start" | "run" | "end" | "over"; still: number; program?: number; begun: number; cap: number; beatAt: number; /** The time it booked, once it may be on the line with it. */ booked?: number; /** Its turn went to another, or the computer slept: it is off the line until it looks. */ off?: true }
	const w = world(), ends = new Map<number, number>(), procs: Proc[] = [], count = { runs: 0, kills: 0, caps: 0, lost: 0, back: 0, stale: 0, sleeps: 0, unguarded: 0, booked: 0, barred: 0, clash: 0 }, width = chance(0.2) ? 2 : 1, total = int(3, 6);
	if (width > 1) w.config({ width });
	const t = () => w.wall.now(), tiers = ["low", "normal", "normal", "high", "urgent"] as const;
	let nextProgram = 10_000, joined = 0, live = true;
	const check = (when: string) => assert.ok(w.programs.size <= width, `seed ${seed}: ${w.programs.size} programs on a line of ${width} ${when}`);
	/** Nobody runs into a booking, nor goes before it once its time has come (on a line for one). */
	const books = (p: Proc, when: "took" | "started") => {
		if (width > 1 || p.booked !== undefined) return;
		for (const b of procs) if (b.phase === "wait" && b.booked !== undefined && !b.off) assert.ok(b.booked <= t() ? when === "started" : t() + p.cap <= b.booked, `seed ${seed}: ${p.key} ${when} at ${t()} with a cap of ${p.cap}, and ${b.key} has booked ${b.booked}`);
	};
	const enter = (key: string, was?: number) => {
		const others = procs.filter((p) => p.phase === "wait"), cap = int(20, 90) * 1000;
		const at = was === undefined && chance(0.25) ? t() + int(30, 500) * 1000 : undefined, ask = { key, session: key, est: { low: 10_000, high: Number(/\d+/.exec(key)![0]) % 2 ? 400_000 : 40_000 }, cap, tier: tiers[int(0, 4)]!, ...(chance(0.15) ? { boss: true as const } : {}), ...(at !== undefined ? {} : chance(0.15) && was === undefined ? { after: { at: t() + int(0, 60) * 1000 } } : chance(0.15) && others.length && was === undefined ? { after: { entry: others[int(0, others.length - 1)]!.ticket.entry.id } } : {}) };
		const p = (() => { try { return w.join(key, at === undefined ? ask : { ...ask, booked: at, after: { at } }); } catch (error) { assert.match((error as Error).message, /has booked box2 for/); count.clash++; return w.join(key, { ...ask, cap: 20_000, key: `${key}'` }); } })(), booked = p.ticket.entry.booked;
		if (p.ticket.back) count.back++;
		procs.push({ ...p, key, phase: "wait", still: 0, begun: 0, cap: p.ticket.entry.cap, beatAt: t(), ...(booked === undefined ? {} : { booked }) });
	};
	const kill = (p: Proc) => {
		w.gone.add(p.pid);
		count.kills++;
		if (p.program !== undefined && ends.has(p.program) && chance(0.5)) count.unguarded++; // its guard is killed with it: the program runs on to its own end
		else if (p.program !== undefined && ends.has(p.program)) ends.set(p.program, Math.min(ends.get(p.program)!, t() + int(0, 5) * 1000)); // its guard ends the program within 5 s
		if (p.phase === "wait" && chance(0.7)) enter(p.ticket.entry.key, p.booked ?? -1);
		p.phase = "over";
	};
	const act = (p: Proc) => {
		if (p.phase === "wait") {
			const { turn, look } = p.ticket.try();
			delete p.off;
			if (look.waiters.some((x) => x.barred !== undefined)) count.barred++;
			if (turn) books(p, "took");
			if (turn) (p.turn = turn, p.phase = "start", p.beatAt = t());
			if (turn && chance(0.2)) (p.still = t() + int(4, 8) * MIN, count.stale++); // before its program: another may take the turn
		} else if (p.phase === "start") {
			const program = nextProgram++, r = p.turn!.starts({ pid: program });
			if (r === "lost") (p.phase = "wait", p.off = true, count.lost++);
			if (r === "barred" && p.turn!.aside()) p.phase = "wait";
			if (r !== "ok") return;
			w.programs.add(program);
			count.runs++;
			books(p, "started");
			if (p.booked !== undefined) count.booked++;
			check(`after ${p.key} started`);
			Object.assign(p, { program, phase: "run", begun: t(), beatAt: t() });
			ends.set(program, t() + (chance(0.2) ? int(100, 900) : int(1, 100)) * 1000); // a long one outlasts its cap where nobody stops it: a wrapper that stands still, or was killed with its guard (review F008)
			if (chance(0.15)) (p.still = t() + int(4, 8) * MIN, count.stale++);
		} else if (p.phase === "run" || p.phase === "end") {
			if (t() - p.beatAt >= 30_000) (p.turn!.beat(), p.beatAt = t());
			if (!w.programs.has(p.program!)) return void (p.turn!.end(p.phase === "end" ? "cap" : "done", t() - p.begun) && (p.phase = "over"));
			if (p.phase === "run" && t() - p.begun >= p.cap) (count.caps++, p.phase = "end", ends.set(p.program!, Math.min(ends.get(p.program!)!, t() + int(0, 4) * 1000)));
		}
	};
	let steps = 0;
	for (; live; steps++) {
		assert.ok(steps < 4000, `seed ${seed}: the line stands still: ${JSON.stringify(procs.filter((p) => p.phase !== "over").map((p) => [p.key, p.phase]))}`);
		const step = int(1, 20) * 1000;
		w.wall.advance(step);
		if (chance(0.01)) {
			const slept = int(1, 600) * MIN; // the whole computer: no program goes on meanwhile
			count.sleeps++;
			w.wall.advance(slept);
			for (const [p, at] of ends) ends.set(p, at + slept);
			for (const p of procs) (p.still &&= p.still + slept, p.begun += slept, p.off = true); // one that comes right after the sleep, with no server to tell of it, finds the files of the others old until they look
		}
		for (const [p, at] of ends) if (at <= t()) (ends.delete(p), w.programs.delete(p));
		if (joined < total && chance(0.3)) enter(`k${joined++}`);
		for (const p of [...procs].sort(() => rnd() - 0.5)) {
			if (p.phase === "over" || p.still > t()) continue;
			if (chance(p.phase === "run" ? 0.03 : 0.006)) kill(p); else act(p);
			check(`after ${p.key} acted`);
		}
		live = joined < total || procs.some((p) => p.phase !== "over");
	}
	rmSync(w.root, { recursive: true, force: true });
	return { ...count, steps };
}

test(`${RUNS} random runs with kills, caps, stale holders and sleeps: programs of one line never overlap, none runs into a booking or goes before it at its time, and every entry gets its turn`, () => {
	const sum: Record<string, number> = {};
	for (let seed = FIRST; seed < FIRST + RUNS; seed++) for (const [k, n] of Object.entries(simulate(seed))) sum[k] = (sum[k] ?? 0) + n;
	if (RUNS >= 200) for (const k of ["runs", "kills", "caps", "lost", "back", "stale", "sleeps", "unguarded", "booked", "barred", "clash"]) assert.ok(sum[k]! >= 20, `the runs met too few of ${k}: ${JSON.stringify(sum)}`);
	console.log(JSON.stringify(sum));
});

test("a turn whose program ended is held by what that left running until its last moment, and no longer, also when turn run is gone; the list names pid and program", () => {
	const w = world(), a = w.join("a"), turn = a.ticket.try().turn!, b = w.join("b", { est: { low: MIN, high: MIN } });
	const behind = [{ pid: 4711, program: "node" }, { pid: 4712, program: "dotnet" }];
	assert.equal(turn.starts({ pid: 4700 }), "ok");
	w.programs.add(4700);
	w.wall.advance(5000);
	assert.equal(turn.note({ end: "done", ran: 5000, behind, passBy: w.wall.now() + MIN }), "ok");
	const text = () => lineText(b.line.look(), b.line.past(), w.wall.now(), () => 5000);
	assert.match(text(), /now: «a», 5 s of 10–20 min, cap 30 min; it ended \(done\) and left running: 4711 node, 4712 dotnet /);
	assert.match(text(), /1\. «b» .* forecast: in 0–60 s/);
	w.gone.add(a.pid);
	w.pass(30_000, () => assert.equal(b.ticket.try().turn, undefined, "it still holds"));
	w.wall.advance(30_000);
	const next = b.ticket.try().turn;
	assert.ok(next, "the minute is over, and 4700 still runs");
	assert.deepEqual(b.line.past().map((r) => [r.what, r.end, r.ms]), [["a", "done", 5000]]);
	assert.equal(next.end("done", 1000, behind.slice(0, 1)), true);
	assert.match(text(), /last: «b» done, 1 s; said 60 s; left running then: 4711 node\n/);
});

test("a dead wrapper's turn stands while its program runs, though the program's start time text stepped; a pid of another birth holds nothing", { skip: process.platform === "win32" ? "process groups" : false }, async () => {
	const program = spawn("/bin/sh", ["-c", "sleep 60; :"], { detached: true, stdio: "ignore" });
	try {
		for (const [birth, holds] of [["b:1", true], ["b:9", false]] as const) {
			const root = mkdtempSync(join(process.env.SB_TEST_ROOT!, "lines-step-")), gone = new Set<number>();
			const open = (pid: number) => openLine({ root, line: "box2", pid, alive: (p) => !gone.has(p), startOf: () => (birth === "b:1" ? "stepped" : "start"), birthOf: () => birth });
			const req = { what: "a", key: "a", session: "s", est: { low: 60_000, high: 60_000 }, cap: 3_600_000, tier: "normal" as const, head: "x" };
			assert.equal(open(1001).enter(req)!.try().turn!.starts({ pid: program.pid!, started: "start", birth: "b:1" }), "ok");
			gone.add(1001);
			assert.equal(open(1002).enter({ ...req, what: "b", key: "b" })!.try().turn === undefined, holds, birth);
		}
	} finally { process.kill(-program.pid!, "SIGKILL"); }
});
