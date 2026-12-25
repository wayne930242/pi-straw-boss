import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join as path } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { clock } from "../src/capacity.ts";
import { barrier, forecast, ranOf } from "../src/lineforecast.ts";
import { briefLines } from "../src/lineboard.ts";
import { cap as moveCap, join, order, pause } from "../src/lineops.ts";
import { ANSWER_MS, type Entry, KEEP_MS, type LineLook, type Turn } from "../src/lines.ts";
import { lineText, missedText, parseAt } from "../src/linetext.ts";
import { linesView } from "../src/lineview.ts";
import { parseTurn } from "../src/server/turnargs.ts";
import { HOUR, LINE, MIN, taker, world } from "./line-world.ts";

// Booked starts on the resource lines (docs/specs/2026-12-23-baton.md, "Booked starts"): `turn run|join --at 08:00`, on the clock of line-world.ts.

type World = ReturnType<typeof world>;
/** The booking of a time `ms` from now, as the command line gives it. */
const booked = (w: World, ms: number, cap = 65 * MIN) => ((at) => ({ booked: at, after: { at }, cap }))(w.wall.now() + ms);
const cap = (min: number) => ({ cap: min * MIN, est: { low: MIN, high: min * MIN } });
const text = (w: World) => lineText(w.line.look(), [], w.wall.now(), ranOf(w.wall.now()));

test("--at is the next time the machine's clock shows it, within a day; what is unclear, past or further off is refused with the reason", () => {
	const now = new Date(2026, 11, 24, 7, 30).getTime(), at = (h: number, m = 0, day = 24) => ({ at: new Date(2026, 11, day, h, m).getTime() });
	assert.deepEqual([parseAt("08:00", now), parseAt("7:30", now), parseAt("07:29", now), parseAt("2026-12-25T07:30", now), parseAt(new Date(2026, 11, 24, 9).toISOString().replace(".000", ""), now)], [at(8), at(7, 30), at(7, 29, 25), at(7, 30, 25), at(9)]);
	for (const [said, why] of [["2026-12-25T07:31", /more than a day away/], ["2026-12-24T07:29", /is past: leave --at out to start now$/], ["soon", /is not a time such as/], ["8", /is not a time/], ["24:00", /is not a time/], ["2026-12-25", /is not a time/], ["2026-02-30T08:00", /is not a time/], ["ab12cd34", /is not a time/]] as const) assert.match(String(parseAt(said, now)), why, said);
	const ask = (...more: string[]) => parseTurn("join", ["--line", LINE, "--what", "release", "--est", "30-40m", ...more], {}, now);
	const asked = ask("--at", "08:00");
	assert.ok(typeof asked !== "string");
	const dated = ask("--at", "2026-12-24T08:00");
	assert.deepEqual([asked.req.dated, typeof dated === "string" ? dated : [dated.req.dated, dated.req.booked]], [undefined, [true, at(8).at]]);
	assert.deepEqual([asked.req.booked, asked.req.after], [at(8).at, at(8)], "a version that knows no bookings reads the after, and starts it no earlier");
	assert.match(String(ask("--at", "8am")), /--at 8am is not a time/);
	assert.match(String(ask("--at", "08:00", "--after", "09:00")), /--at or --after, not both/);
});

test("--at over a change of the clock: the wall time holds, also when that night is 25 hours long; a time that does not come, or comes twice, is refused", () => {
	const script = `import { parseAt } from ${JSON.stringify(new URL("../src/linetext.ts", import.meta.url).href)};
		const at = (text, now) => { const r = parseAt(text, Date.parse(now)); return typeof r === "string" ? r.slice(0, 32).trim() : new Date(r.at).toISOString().slice(0, 16); };
		console.log(JSON.stringify([at("08:00", "2026-11-01T00:30-04:00"), at("08:00", "2026-10-31T08:01-04:00"), at("08:00", "2026-03-07T20:00-05:00"), at("02:30", "2026-03-07T20:00-05:00"), at("02:30", "2026-03-08T10:00-04:00"),
			at("01:30", "2026-10-31T20:00-04:00"), at("01:30", "2026-11-01T01:45-04:00"), at("01:30", "2026-11-01T10:00-05:00"), at("2026-11-01T01:30-05:00", "2026-10-31T20:00-04:00")]));`;
	const said = JSON.parse(execFileSync(process.execPath, ["--input-type=module-typescript", "-e", script], { env: { ...process.env, TZ: "America/New_York" }, cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8" })) as string[];
	assert.deepEqual(said, ["2026-11-01T13:00", "2026-11-01T13:00", "2026-03-08T12:00", "--at 02:30 does not come on 3/8,", "2026-03-09T06:30", "--at 01:30 comes twice on 11/1,", "2026-11-01T06:30", "2026-11-02T06:30", "2026-11-01T06:30"]);
});

test("before a booking no turn starts whose cap reaches into it, however short its estimate; shorter ones pass in their order, and one whose cap ends as it begins still fits", () => {
	const w = world(), hold = w.command("hold", cap(10)).ticket.try().turn!;
	w.session("duty").join("release", booked(w, HOUR));
	const long = w.command("long", { est: { low: MIN, high: 2 * MIN }, cap: 61 * MIN }), s1 = w.command("s1", cap(20)), s2 = w.command("s2", cap(20));
	hold.end("done");
	assert.equal(long.ticket.try().turn, undefined);
	assert.equal(s2.ticket.try().turn, undefined, "s1 came first");
	s1.ticket.try().turn!.end("done");
	s2.ticket.try().turn!.end("done");
	assert.equal(long.ticket.try().turn, undefined, "the line is free, and it waits");
	assert.deepEqual(w.line.look().waiters.map((x) => [x.entry.what, x.barred !== undefined]), [["release", false], ["long", true]]);
	const at = w.entry(w.line.look().waiters[0]!.entry.id)!.booked!, left = at - w.wall.now();
	const over = w.command("over", { cap: left, est: { low: 1, high: 2 } }), fits = w.command("fits", { cap: left - 2, est: { low: 1, high: 2 } }); // each comes 1 ms later than the one before
	assert.equal(over.ticket.try().turn, undefined);
	assert.ok(fits.ticket.try().turn);
});

test("without a cap of its own an entry has the one its command line gives it, 1.5 times its high estimate, and that counts: it is where the program is stopped", () => {
	const w = world(), at = w.wall.now() + 25 * MIN, asked = parseTurn("run", ["--line", LINE, "--what", "gate", "--est", "10-20m", "--", "true"], {}, w.wall.now());
	assert.ok(typeof asked !== "string" && asked.req.cap === 30 * MIN);
	w.session("duty").join("release", { booked: at, after: { at }, cap: 65 * MIN });
	assert.equal(w.command("gate", { est: asked.req.est, cap: asked.req.cap }).ticket.try().turn, undefined);
});

test("a booking stands first from its time on, before urgent ones and the boss's; it waits for a turn that still runs, which nobody stops", () => {
	const w = world(), run = w.command("run", cap(50)).ticket.try().turn!, duty = w.session("duty"), id = duty.join("release", booked(w, 30 * MIN));
	run.starts({ pid: 1 });
	const urgent = w.command("urgent", { urgent: "ws02 is down", ...cap(5) }), boss = w.command("boss", { boss: true, ...cap(5) });
	assert.deepEqual(w.seen(), ["held run", "urgent", "boss", "unmet release"], "until then the others keep their order");
	w.pass(30 * MIN, () => run.beat(), urgent.ticket.try, boss.ticket.try);
	assert.deepEqual(w.seen(), ["held run", "release", "urgent", "boss"]);
	w.pass(10 * MIN, () => run.beat(), urgent.ticket.try, boss.ticket.try);
	assert.deepEqual(w.seen(), ["held run", "release", "urgent", "boss"], "10 minutes late, and still first");
	run.end("done", 40 * MIN);
	assert.equal(urgent.ticket.try().turn, undefined);
	assert.deepEqual([w.entry(id)!.state, duty.start(id)], ["offered", true]);
});

test("a place given by the tower goes before a booking: that is said outright", () => {
	const w = world(), run = w.command("run").ticket.try().turn!, a = w.command("a"), id = w.session("duty").join("release", booked(w, 10 * MIN));
	w.pass(11 * MIN, () => run.beat(), a.ticket.try);
	assert.deepEqual(w.seen(), ["held run", "release", "a"]);
	w.change((t) => order(t, LINE, a.id, id, w.wall.now()));
	assert.deepEqual(w.seen(), ["held run", "a", "release"]);
	run.end("done");
	assert.ok(a.ticket.try().turn);
});

test("a booked entry that is not started within 5 minutes gives the slot up as any missed turn does, and then stands behind the next one with no booking left", () => {
	const w = world(), duty = w.session("duty"), id = duty.join("release", booked(w, 10 * MIN)), next = taker(w.command("next", cap(60)).ticket);
	w.pass(10 * MIN, next.look);
	assert.deepEqual([w.seen(), next.got.turn], [["offered release", "next"], undefined]);
	w.told(id);
	w.pass(ANSWER_MS - 30_000, next.look);
	assert.equal(next.got.turn, undefined);
	w.pass(30_000, next.look);
	assert.ok(next.got.turn);
	const e = w.entry(id)!;
	assert.deepEqual([e.state, e.misses, e.booked, e.after], ["waiting", 1, undefined, undefined]);
	(next.got as { turn?: Turn }).turn!.end("done");
	w.line.see(); w.change(() => {});
	assert.equal(w.entry(id)!.state, "offered", "it has its second turn as an ordinary entry");
});

test("a booking whose session or process is gone stands as its place does: the gap before it is kept, 5 minutes after its time the slot is given up, and what left 15 minutes ago holds back nobody", () => {
	for (const kind of ["join", "command"] as const) {
		const w = world(), gone = kind === "join" ? ((s) => ({ pid: s.pid, id: s.join("release", booked(w, 10 * MIN)), ticket: undefined }))(w.session("duty")) : w.command("release", booked(w, 10 * MIN)), long = taker(w.command("long", cap(60)).ticket);
		w.pass(8 * MIN, long.look, ...(gone.ticket ? [gone.ticket.try] : []));
		w.gone.add(gone.pid);
		w.pass(2 * MIN + ANSWER_MS - 30_000, long.look);
		assert.equal(long.got.turn, undefined, `${kind}: it may come back in time`);
		w.pass(30_000, long.look);
		assert.ok(long.got.turn, `${kind}: 5 minutes past its time`);
		w.pass(MIN, long.look);
		w.change(() => {});
		assert.equal(w.entry(gone.id)!.booked, undefined, `${kind}: and it is no booking any more`);

		const far = world(), left = kind === "join" ? ((s) => ({ pid: s.pid, s: s.join("release", booked(far, 40 * MIN)) }))(far.session("duty")) : far.command("release", booked(far, 40 * MIN)), wide = taker(far.command("long", cap(60)).ticket);
		far.gone.add(left.pid);
		far.pass(KEEP_MS - MIN, wide.look);
		assert.equal(wide.got.turn, undefined, `${kind}: its place stands`);
		far.pass(3 * MIN, wide.look);
		assert.ok(wide.got.turn, `${kind}: its place is gone, and the booking with it`);
	}
	const w = world(), still = w.command("release", booked(w, 10 * MIN)), long = taker(w.command("long", cap(60)).ticket);
	w.pass(6 * MIN, long.look, still.ticket.try);
	w.pass(4 * MIN + ANSWER_MS - 30_000, long.look);
	assert.equal(long.got.turn, undefined);
	w.pass(30_000, long.look);
	assert.ok(long.got.turn, "a process that stands still is not there either");
	still.ticket.try();
	assert.equal(w.entry(still.id)!.booked !== undefined, true, "and has its booking when it looks again");
});

test("started again after a /reload, a booking is taken back: past its time too the same 08:00 is today's, and joining again keeps, moves or gives up the booking", () => {
	const w = world(), at = w.wall.now() + 10 * MIN, of = (booked: number) => ({ booked, after: { at: booked }, cap: 65 * MIN }), run = w.command("run", cap(60)).ticket.try().turn!, first = w.command("release", of(at));
	w.pass(11 * MIN, () => run.beat(), first.ticket.try);
	w.gone.add(first.pid);
	const again = w.command("release", of(at + 24 * HOUR));
	assert.deepEqual([again.ticket.back, w.entry(again.id)!.booked], [true, at]);
	run.end("done");
	assert.ok(again.ticket.try().turn);

	const v = world(), duty = v.session("duty"), id = duty.join("release", booked(v, HOUR)), was = v.entry(id)!.booked!;
	duty.join("release", cap(70));
	assert.deepEqual([v.entry(id)!.booked, v.entry(id)!.cap], [was, 70 * MIN], "another cap leaves the booking");
	const later = booked(v, 2 * HOUR);
	duty.join("release", later);
	assert.equal(v.entry(id)!.booked, later.booked, "its own booking is no clash");
	duty.join("release", { after: { at: v.wall.now() + HOUR } });
	assert.equal(v.entry(id)!.booked, undefined);
});

test("a booking missed while a turn ran over: the same command, started again after a /reload or once sb gave the booking up, is an ordinary entry at its earlier place, and tomorrow is not booked (review F002)", () => {
	for (const how of ["at once", "after a look", "twice"] as const) {
		const w = world(), at = w.wall.now() + 10 * MIN, of = (booked: number) => ({ booked, after: { at: booked }, cap: 65 * MIN }), run = w.command("run", cap(60)).ticket.try().turn!, first = w.command("release", of(at)), later = w.command("later");
		w.pass(16 * MIN, () => run.beat(), first.ticket.try, later.ticket.try);
		const reload = (c: typeof first) => { c.ticket.leave(); w.gone.add(c.pid); if (how === "after a look") w.change(() => {}); return w.command("release", of(at + 24 * HOUR)); };
		let again = reload(first);
		if (how === "twice") again = reload(again);
		const e = w.entry(again.id)!;
		assert.deepEqual([again.ticket.back, again.id, e.booked, e.after, e.unbooked], [true, first.id, undefined, undefined, at], how);
		assert.match(missedText(e)!, new RegExp(`^its start booked for ${clock(at, at)} is over, so it is an ordinary entry now, and no other day is booked`));
		assert.deepEqual(w.seen(), ["held run", "release", "later"], how);
		run.end("done");
		again.ticket.try().turn!.end("done");
		assert.ok(later.ticket.try().turn, "nothing is kept free for tomorrow");
	}
});

test("a joined booking missed or given up: joining again with the same time is an ordinary entry and says so; another time books that, and so does the same one while it is ahead", () => {
	const w = world(), duty = w.session("duty"), at = w.wall.now() + 10 * MIN, of = (booked: number) => ({ booked, after: { at: booked }, cap: 65 * MIN }), id = duty.join("release", of(at)), next = taker(w.command("next", cap(60)).ticket);
	w.pass(10 * MIN, next.look);
	w.told(id);
	w.pass(ANSWER_MS, next.look);
	assert.ok(next.got.turn);
	const said = w.change((t) => join(t, LINE, { what: "release", key: "release", session: "duty", est: { low: MIN, high: MIN }, tier: "normal", head: "", ...of(at + 24 * HOUR) }, duty.by, w.wall.now()));
	assert.deepEqual([said.id, w.entry(id)!.booked, w.entry(id)!.after], [id, undefined, undefined]);
	assert.match(said.text, /its start booked for \d\d:\d\d is over, so it is an ordinary entry now, and no other day is booked/);
	const later = of(at + 2 * HOUR);
	duty.join("release", later);
	assert.deepEqual([w.entry(id)!.booked, w.entry(id)!.unbooked], [later.booked, undefined]);
	const carrier = w.session("C").join("all");
	duty.attach(id, carrier);
	duty.join("release", later);
	assert.equal(w.entry(id)!.booked, later.booked, "taken back before its time");
});

test("the same booked command run by hand while its first process still waits, or has its turn, is refused with the entry it has: it is not booked for tomorrow beside it (review F002)", () => {
	const w = world(), at = w.wall.now() + 10 * MIN, of = (booked: number) => ({ booked, after: { at: booked }, cap: 65 * MIN }), run = w.command("run", cap(60)).ticket.try().turn!, first = w.command("release", of(at));
	w.pass(16 * MIN, () => run.beat(), first.ticket.try);
	assert.throws(() => w.command("release", of(at + 24 * HOUR)), new RegExp(`«release» of s-release \\(${first.id}\\) has that start of ${clock(at, at)} on box2 already, and still waits: it is not booked a second time, nor for the next day\\. If its process hangs, stop its monitor and run this again`));
	run.end("done");
	assert.ok(first.ticket.try().turn);
	assert.throws(() => w.command("release", of(at + 24 * HOUR)), /and has its turn/);
	assert.deepEqual(w.seen(), ["held release"]);
	w.command("release", of(at + 3 * HOUR));
	w.command("release", { ...of(at + 24 * HOUR), dated: true, session: "other" });
	assert.deepEqual(w.seen(), ["held release", "unmet release", "unmet release"], "another time, and another session's, are bookings of their own");
});

test("a time of day that went by within 4 hours and that nothing here had booked is refused, not booked for tomorrow: a release that a /reload ended after its start does not come a day later (review F012)", () => {
	const w = world(), at = w.wall.now() + 10 * MIN, of = (booked: number, more: object = {}) => ({ booked, after: { at: booked }, cap: 65 * MIN, ...more }), next = of(at + 24 * HOUR), first = taker(w.command("release", of(at)).ticket);
	w.pass(10 * MIN, first.look);
	first.got.turn!.end("failed");
	w.pass(20 * MIN);
	const why = new RegExp(`${clock(at, at)} went by 20 min ago: leave --at out to start now, or name the date for the next day, --at \\d{4}-\\d\\d-\\d\\dT${clock(at, at)}$`);
	assert.throws(() => w.command("release", next), why);
	assert.throws(() => w.session("duty").join("release", next), why);
	assert.deepEqual(w.seen(), []);
	const e = w.entry(w.command("release", { ...next, dated: true }).id)!;
	assert.deepEqual([e.booked, "dated" in e], [next.booked, false], "with its date it is booked");
	const v = world(), t = v.wall.now() + 20 * HOUR - MIN;
	assert.equal(v.entry(v.command("release", of(t)).id)!.booked, t, "longer ago it is the next day's");
});

test("a date is what it says: a missed release, a waiting or an offered one is booked for the day after with its date and the same key (review F011)", () => {
	const of = (booked: number, more: object = {}) => ({ booked, after: { at: booked }, cap: 65 * MIN, ...more });
	const w = world(), at = w.wall.now() + 10 * MIN, run = w.command("run", cap(60)).ticket.try().turn!, first = w.command("release", of(at)), day = of(at + 24 * HOUR, { dated: true });
	w.pass(16 * MIN, () => run.beat(), first.ticket.try);
	first.ticket.leave(); w.gone.add(first.pid);
	const again = w.command("release", day);
	assert.deepEqual([again.id, w.entry(first.id)!.booked, w.entry(first.id)!.unbooked, "dated" in w.entry(first.id)!], [first.id, day.booked, undefined, false]);
	run.end("done");
	assert.equal(again.ticket.try().turn, undefined, "it does not run today");
	again.ticket.leave(); w.gone.add(again.pid);
	assert.equal(w.entry(w.command("release", of(at + 24 * HOUR)).id)!.booked, day.booked, "the time it has booked is no news, so without its date too it is taken back");
	const v = world(), duty = v.session("duty"), then = v.wall.now() + 10 * MIN, id = duty.join("release", of(then));
	v.pass(11 * MIN);
	assert.equal(v.entry(id)!.state, "offered");
	duty.join("release", of(then + 24 * HOUR, { dated: true }));
	assert.deepEqual([v.entry(id)!.state, v.entry(id)!.booked], ["waiting", then + 24 * HOUR]);
});

test("an offer that stands since yesterday does not swallow today's booking of the same time (review F014)", () => {
	const w = world(), duty = w.session("duty"), at = w.wall.now() + 10 * MIN, of = (booked: number) => ({ booked, after: { at: booked }, cap: 65 * MIN }), id = duty.join("release", of(at));
	w.pass(11 * MIN);
	assert.equal(w.entry(id)!.state, "offered");
	w.pass(23 * HOUR);
	assert.ok(w.entry(id), "a quiet line keeps it");
	duty.join("release", of(at + 24 * HOUR));
	assert.deepEqual([w.entry(id)!.state, w.entry(id)!.booked], ["waiting", at + 24 * HOUR]);
});

test("an order set before a booking's time ends when that comes: what was put before it does not take its slot; one that fits the gap starts at once, and an order given from its time on counts, a lead's too (review F003)", () => {
	const w = world(), id = w.session("duty").join("release", booked(w, 15 * MIN)), long = w.command("long", cap(30)), short = w.command("short", cap(10)), put = (e: string) => w.change((t) => order(t, LINE, e, id, w.wall.now())), at = clock(w.entry(id)!.booked!, w.wall.now());
	assert.match(put(long.id), new RegExp(`^«long» goes before «release» on box2: «long», «release», «short»\\. Until ${at} only: from then on «release», which booked it, stands first`));
	put(short.id);
	assert.equal(long.ticket.try().turn, undefined);
	short.ticket.try().turn!.end("done");
	w.pass(15 * MIN, long.ticket.try);
	assert.deepEqual([w.seen(), long.ticket.try().turn], [["offered release", "long"], undefined]);
	for (const lead of [false, true]) {
		const v = world(), run = v.command("run", cap(60)).ticket.try().turn!, one = v.session("duty").join("release", booked(v, MIN)), e = v.command("e");
		v.pass(2 * MIN, () => run.beat(), e.ticket.try);
		assert.deepEqual(v.seen(), ["held run", "release", "e"]);
		assert.doesNotMatch(v.change((t) => order(t, LINE, e.id, one, v.wall.now(), lead ? () => true : undefined)), /Until/);
		assert.deepEqual(v.seen(), ["held run", "e", "release"], lead ? "a lead's" : "the tower's");
	}
});

test("joining again with --at an entry whose turn was offered books that time: the offer goes back and the gap is kept; the time it was offered for, said again, leaves the offer (review F005)", () => {
	const w = world(), duty = w.session("duty"), id = duty.join("release");
	assert.equal(w.entry(id)!.state, "offered");
	const at = booked(w, HOUR);
	assert.equal(duty.join("release", at), id);
	assert.deepEqual([w.entry(id)!.state, w.entry(id)!.booked, w.entry(id)!.cap], ["waiting", at.booked, 65 * MIN]);
	assert.equal(w.command("long", { cap: 2 * HOUR }).ticket.try().turn, undefined, "the gap is kept");
	w.pass(HOUR + MIN);
	const { state, offeredAt } = w.entry(id)!;
	assert.equal(state, "offered");
	duty.join("release", { ...at, booked: at.booked + 24 * HOUR, after: { at: at.booked + 24 * HOUR } });
	assert.deepEqual([w.entry(id)!.offeredAt, w.entry(id)!.booked, duty.start(id)], [offeredAt, at.booked, true], "the same offer, with the minutes it has left");
	const v = world(), s = v.session("S"), mine = s.join("mine");
	v.session("other").join("other", booked(v, HOUR));
	assert.throws(() => s.join("mine", booked(v, HOUR + MIN)), /«other» of other/);
	v.change(() => {});
	assert.equal(v.entry(mine)!.state, "offered", "a refused time costs it no turn");
});

test("a turn run that comes back into the line from its wait for a heavy slot is no wake: it did not look meanwhile (review F006)", () => {
	const w = world(), c = w.command("gate", cap(20)), turn = c.ticket.try().turn!;
	w.session("duty").join("release", booked(w, 22 * MIN));
	w.pass(5 * MIN, () => turn.beat());
	assert.equal(turn.barred(), true);
	turn.aside();
	assert.equal(c.ticket.try().wake, undefined);
	assert.ok(w.command("short", cap(10)).ticket.try().turn, "and nobody else waits a minute for it");
});

test("a booking made while a turn runs whose cap passes its time is taken, and says that this turn may still hold the line then (review F008)", () => {
	const w = world(), run = w.command("run", cap(90)).ticket.try().turn!, duty = w.session("duty"), from = w.wall.now();
	run.starts({ pid: 1 });
	const id = duty.join("release", booked(w, HOUR)), at = w.entry(id)!.booked!, said = duty.agree("release");
	assert.match(said, new RegExp(`booked for ${clock(at, from)}: it stands first from then on, and nothing starts before that could run into it; but «run» \\(cap 90 min, so until ${clock(from + 90 * MIN, from)} at the latest\\) may still hold box2 at ${clock(at, from)}; nobody stops a running turn`));
	duty.join("release", booked(w, 91 * MIN));
	assert.doesNotMatch(duty.agree("release"), /may still hold/);
	w.change((t) => t.configure({ width: 2 }));
	duty.join("release", booked(w, HOUR));
	assert.doesNotMatch(duty.agree("release"), /may still hold/, "a second turn is free");
});

test("an extension or a higher cap that reaches into a booking is taken: the booking waits, first in line, and nobody goes between; a waiting entry with a higher cap waits for it", () => {
	for (const how of ["extend", "cap"] as const) {
		const w = world(), a = w.session("A"), id = a.join("uat", cap(30)), short = taker(w.command("short", cap(1)).ticket);
		a.start(id);
		const release = w.session("duty").join("release", booked(w, 35 * MIN));
		if (how === "extend") a.extend(15 * MIN, id); else w.change((t) => moveCap(t, LINE, id, HOUR));
		w.pass(40 * MIN, short.look);
		assert.deepEqual([w.seen(), short.got.turn], [["held uat", "release", "short"], undefined], how);
		a.end("done", id);
		assert.deepEqual(w.seen(), ["offered release", "short"], how);
		assert.equal(w.entry(release)!.state, "offered");
	}
	const w = world(), c = w.command("gate", cap(20));
	w.session("duty").join("release", booked(w, 30 * MIN));
	w.change((t) => moveCap(t, LINE, c.id, 40 * MIN));
	assert.equal(c.ticket.try().turn, undefined);
});

test("a clock set back after a booking's time: the booking is ahead again, its gap is kept again, and it goes when the time comes the second time", () => {
	const w = world(), run = w.command("run", cap(60)).ticket.try().turn!, id = w.session("duty").join("release", booked(w, 10 * MIN)), long = taker(w.command("long", cap(30)).ticket);
	w.pass(11 * MIN, () => run.beat(), long.look);
	assert.deepEqual(w.seen(), ["held run", "release", "long"]);
	w.wall.advance(-10 * MIN);
	run.end("done");
	w.pass(8 * MIN, long.look);
	assert.deepEqual([w.seen(), long.got.turn, w.entry(id)!.booked !== undefined], [["unmet release", "long"], undefined, true]);
	w.pass(2 * MIN, long.look);
	assert.deepEqual([w.entry(id)!.state, long.got.turn], ["offered", undefined]);
});

test("a booking the computer slept over goes first after the wake, a joined one and a command: no long one goes before it, and it is not missed", () => {
	for (const kind of ["join", "command"] as const) {
		const w = world(), long = taker(w.command("long", cap(60)).ticket), run = kind === "join" ? undefined : taker(w.command("release", booked(w, 30 * MIN)).ticket), id = kind === "join" ? w.session("duty").join("release", booked(w, 30 * MIN)) : w.line.look().waiters.find((x) => x.entry.what === "release")!.entry.id;
		w.pass(5 * MIN, long.look, ...(run ? [run.look] : []));
		w.wall.advance(3 * HOUR);
		w.pass(3 * MIN, long.look, ...(run ? [run.look] : []));
		assert.deepEqual([long.got.turn, w.entry(id)!.state, w.entry(id)!.booked !== undefined], [undefined, kind === "join" ? "offered" : "held", true], kind);
	}
});

test("two bookings that overlap on one line: the second is refused with the first one's time and name, and nothing of it stays; beside or after it, on a wider line, or on another line it is taken", () => {
	const w = world(), a = w.session("duty"), b = w.session("other"), from = w.wall.now() + HOUR + 1, id = a.join("release", { booked: from, after: { at: from }, cap: 65 * MIN }), at = (ms: number, c = 30) => ({ booked: from + ms, after: { at: from + ms }, cap: c * MIN });
	const refusal = new RegExp(`«release» of duty \\(${id}\\) has booked box2 for ${clock(from, w.wall.now())}, until ${clock(from + 65 * MIN, w.wall.now())} at the latest`);
	for (const ms of [0, 64 * MIN, -29 * MIN]) assert.throws(() => b.join("drill", at(ms)), refusal);
	assert.throws(() => w.command("drill", at(MIN)), refusal, "a command too");
	assert.deepEqual(w.line.look().waiters.map((x) => x.entry.what), ["release"]);
	b.join("before", at(-30 * MIN));
	b.join("after", at(65 * MIN));
	w.change((t) => t.configure({ width: 2 }));
	b.join("beside", at(0));
	assert.throws(() => b.join("third", at(MIN)), refusal);
});

test("a booking that starts late takes no other one away: the next one, started again after a /reload with the same time and cap, has its own back; a longer cap is asked anew", () => {
	const w = world(), one = w.session("one"), first = one.join("first", booked(w, 10 * MIN, 30 * MIN)), run = w.command("run", { cap: 9 * MIN, est: { low: MIN, high: MIN } }).ticket.try().turn!, second = booked(w, 45 * MIN, 30 * MIN), two = w.command("second", second);
	run.starts({ pid: 1 });
	w.pass(20 * MIN, () => run.beat(), two.ticket.try);
	run.end("done");
	w.change(() => {});
	assert.ok(one.start(first), "10 minutes late: its cap ends 5 minutes into the second one");
	w.gone.add(two.pid);
	assert.throws(() => w.command("second", { ...second, cap: 40 * MIN }), /«first» of one/);
	const again = w.command("second", second);
	assert.deepEqual([again.ticket.back, w.entry(two.id)!.booked], [true, second.booked]);
});

test("a booked turn that runs is a booking still: the next one is refused where its cap reaches", () => {
	const w = world(), a = w.session("duty"), id = a.join("release", booked(w, MIN));
	w.pass(MIN);
	w.change(() => {});
	assert.ok(a.start(id));
	assert.throws(() => w.session("other").join("drill", booked(w, HOUR, 10 * MIN)), /has booked box2 for .* at the latest/);
	w.session("other").join("drill", booked(w, 66 * MIN, 10 * MIN));
});

test("an offer or a turn whose program has not started when a booking comes too near goes back into the line without a miss, and its program does not start", () => {
	const w = world(), a = w.session("A");
	w.session("duty").join("release", booked(w, 32 * MIN));
	const id = a.join("uat", cap(30));
	assert.equal(w.entry(id)!.state, "offered");
	w.pass(3 * MIN);
	assert.equal(a.start(id), false, "it would run into it by now");
	assert.deepEqual([w.entry(id)!.state, w.entry(id)!.misses], ["waiting", undefined]);
	const c = w.command("gate", { ...cap(20) }), turn = c.ticket.try().turn!;
	assert.equal(turn.barred(), false);
	w.pass(10 * MIN, () => turn.beat());
	assert.deepEqual([turn.barred(), turn.starts({ pid: 7 })], [true, "barred"], "it waited for a heavy slot meanwhile");
	assert.equal(turn.aside(), true);
	const now = c.ticket.try();
	assert.deepEqual([now.turn, now.over, now.look.holders.length, w.entry(c.id)!.left], [undefined, undefined, 0, undefined], "the same process waits on");
});

test("in the minute after a sleep, when no offer is taken back by a look, turn start itself refuses the one that a booking has come too near for (random run 1334)", () => {
	const w = world(), a = w.session("A"), id = a.join("uat", cap(30)), release = w.session("duty").join("release", booked(w, 45 * MIN));
	w.pass(MIN);
	w.wall.advance(20 * MIN);
	w.line.see();
	assert.equal(w.entry(id)!.state, "offered");
	assert.equal(a.start(id), false);
	assert.deepEqual([w.entry(id)!.state, w.entry(id)!.misses, w.line.look().waiters.find((x) => x.entry.id === id)!.barred], ["waiting", undefined, release]);
});

test("a line for two keeps one turn free for the booking, not both; the first in line gets the other", () => {
	const w = world();
	w.change((t) => t.configure({ width: 2 }));
	const duty = w.session("duty"), id = duty.join("release", booked(w, 30 * MIN)), a = w.command("a", cap(60)), b = w.command("b", cap(60)), c = w.command("c", cap(20));
	assert.equal(b.ticket.try().turn, undefined, "a came first");
	const run = a.ticket.try().turn!;
	assert.ok(run);
	assert.equal(b.ticket.try().turn, undefined, "the other turn is the booking's");
	c.ticket.try().turn!.end("done");
	run.starts({ pid: 1 });
	w.pass(30 * MIN, () => run.beat(), b.ticket.try);
	assert.deepEqual([w.entry(id)!.state, b.ticket.try().turn], ["offered", undefined]);
});

test("a booking is not held back for the next one: late after a turn that ran over, it still goes first, and the next waits for it", () => {
	const w = world(), run = w.command("run", cap(60)).ticket.try().turn!, one = w.session("one"), two = w.session("two");
	const first = one.join("first", booked(w, 20 * MIN, 30 * MIN)), second = two.join("second", booked(w, 55 * MIN, 30 * MIN));
	w.pass(40 * MIN, () => run.beat());
	run.end("done");
	w.change(() => {});
	assert.deepEqual([w.entry(first)!.state, one.start(first)], ["offered", true]);
	w.pass(25 * MIN);
	assert.deepEqual(w.seen(), ["held first", "second"]);
	one.end("done", first);
	assert.equal(w.entry(second)!.state, "offered");
});

test("a yield, and joining another's run, end the booking: the entry goes behind the next one, or stands aside, and is not first again", () => {
	const w = world(), a = w.session("A"), id = a.join("release", booked(w, 0)), b = w.session("B");
	assert.ok(a.start(id));
	b.join("next");
	a.end("yielded", id);
	assert.deepEqual(w.seen(), ["offered next", "release"]);
	const v = world(), run = v.command("run").ticket.try().turn!, carrier = v.session("C").join("all"), s = v.session("D"), booking = s.join("release", booked(v, HOUR));
	s.attach(booking, carrier);
	assert.deepEqual([v.entry(booking)!.booked, v.entry(booking)!.after, v.entry(booking)!.with], [undefined, undefined, carrier]);
	run.end("done");
});

test("a pause over its time leaves the booking first, and it is offered when the pause ends", () => {
	const w = world(), id = w.session("duty").join("release", booked(w, 10 * MIN)), next = taker(w.command("next", cap(5)).ticket);
	w.change((t) => pause(t, LINE, { why: "disk", at: w.wall.now(), until: w.wall.now() + 30 * MIN }));
	w.pass(30 * MIN + 30_000, next.look);
	assert.deepEqual([w.entry(id)!.state, next.got.turn], ["offered", undefined]);
});

test("a joined entry that waits for a booking is told why and until when, once; one that joins then hears it in the reply", () => {
	const w = world(), a = w.session("A"), run = w.command("run", cap(60)).ticket.try().turn!, id = a.join("uat", cap(30)), from = w.wall.now() + 45 * MIN;
	w.session("duty").join("release", { booked: from, after: { at: from }, cap: 65 * MIN });
	w.pass(14 * MIN, () => run.beat());
	assert.equal(w.entry(id)!.news, undefined, "it still fits");
	w.pass(2 * MIN, () => run.beat());
	w.change(() => {});
	const news = w.entry(id)!.news!;
	assert.match(news, new RegExp(`^«uat» \\(${id}\\) waits until «release» of duty \\([0-9a-f]{8}\\) is done, which has booked box2 for ${clock(from, from)} and has a cap of 65 min, so until about ${clock(from + 65 * MIN, from)}: with its own cap of 30 min it could run into that\\. Shorter ones pass meanwhile\\.$`), "no cap would fit now: the line is held");
	w.change((t) => t.put({ ...t.find(id)!.entry, news: undefined } as Entry)); // sent
	w.pass(5 * MIN, () => run.beat());
	w.change(() => {});
	assert.equal(w.entry(id)!.news, undefined);
	const b = w.session("B"), late = b.join("late", cap(30));
	w.change(() => {});
	assert.equal(w.entry(late)!.news, undefined);
	run.end("done");
	assert.match(b.agree("late"), /a cap of 2\d min would still fit now/);
	assert.match(b.agree("late"), /is back in its place on box2 as [0-9a-f]{8}: waiting for a booking: «late» \([0-9a-f]{8}\) waits until «release» of duty/);
});

test("turn list, the tower's brief and the page's facts show a booking with its time, and what waits for it", () => {
	const w = world(), from = w.wall.now() + 20 * MIN, id = w.session("duty").join("release", { booked: from, after: { at: from }, cap: 65 * MIN }), at = clock(from, w.wall.now());
	w.command("long", cap(30));
	assert.match(text(w), new RegExp(`\\n {2}– «release» · 10–20 min, cap 65 min · booked for ${at} · forecast: in 20 min \\(duty, ${id}\\)\\n {2}– «long» · 60 s – 30 min, cap 30 min · could run into «release», booked for ${at} · forecast: in 30–40 min `));
	assert.deepEqual(briefLines([{ look: w.line.look(), past: () => [] }], w.wall.now()), [`box2: waiting: «release» (booked for ${at}), «long» (could run into «release», booked for ${at})`]);
	const view = linesView([{ look: w.line.look(), past: () => [] }]).lines[0]!;
	assert.deepEqual(view.waiters.map((x) => [x.entry.what, x.entry.booked, x.barred]), [["release", from, undefined], ["long", undefined, id]]);
});

test("the forecast keeps the gap: a short one goes before the booking, a long one after it, the booking at its time or when the turn before it ends", () => {
	const w = world();
	w.session("duty").join("release", booked(w, HOUR));
	const long = w.command("long", { cap: 2 * HOUR }), short = w.command("short", cap(20)), f = forecast(w.line.look(), w.wall.now(), ranOf(w.wall.now())), of = (id: string) => ({ low: Math.round(f.get(id)!.low / MIN), high: Math.round(f.get(id)!.high / MIN) });
	assert.deepEqual([of(short.id), of(w.line.look().waiters.find((x) => x.entry.what === "release")!.entry.id), of(long.id)], [{ low: 0, high: 0 }, { low: 60, high: 60 }, { low: 70, high: 80 }]);
});

test("the files keep a booking: a line opened anew has it, a value it cannot read is no booking, and the entry says `after` for a version that knows none", () => {
	const w = world(), id = w.session("duty").join("release", booked(w, HOUR)), file = path(w.root, LINE, "wait", `${id}.json`), body = JSON.parse(readFileSync(file, "utf8")) as Entry;
	assert.deepEqual(body.after, { at: body.booked });
	const again = w.command("long", { cap: 2 * HOUR }); // another process, with the file alone
	assert.equal(again.ticket.try().turn, undefined);
	writeFileSync(file, JSON.stringify({ ...body, booked: { at: body.booked, every: "day" } }));
	assert.deepEqual([w.line.look().waiters[0]!.unmet, Boolean(again.ticket.try().turn)], [true, true]);
	const odd: LineLook = { line: LINE, width: 1, holders: [], waiters: [{ entry: { ...body, booked: "08:00" as never } }] };
	assert.equal(barrier(odd, { ...body, id: "x", booked: undefined } as Entry, w.wall.now()), undefined);
});
