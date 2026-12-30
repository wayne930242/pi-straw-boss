import assert from "node:assert/strict";
import { test } from "node:test";
import { byHand, forecast, OLD_PASS_MS, PASS_MS, SHORT_MS, shortFirst } from "../src/lineforecast.ts";
import { leaveForGood, order } from "../src/lineops.ts";
import { type Entry, firmOf, passOf, KEEP_MS, type LineLook, type Past, overranBy, type TurnRequest, type Waiter } from "../src/lines.ts";
import { lineText } from "../src/linetext.ts";
import { type Edge, type OrderItem, orderKey, compareRank, type Tier } from "../src/priority.ts";
import { HOUR, LINE, MIN, taker, world } from "./line-world.ts";
import { noOldSb, oldSb } from "./old-sb.ts";

// Short entries go first (docs/specs/2026-12-23-baton.md, "Short first"), and a place nobody comes back for goes at once ("Passing on"), on the clock of line-world.ts.

const short: Partial<TurnRequest> = { est: { low: MIN, high: 3 * MIN }, cap: 5 * MIN };
/** A line whose turn is taken, so that everybody waits; `names` is the order of those who do. */
function busy() {
	const w = world(), hold = w.command("hold", { est: { low: HOUR, high: 2 * HOUR }, cap: 3 * HOUR }), turn = hold.ticket.try().turn!;
	turn.starts({ pid: 9000 });
	w.programs.add(9000);
	return { ...w, turn, names: () => w.seen().slice(1), put: (x: string, y: string, may?: (e: Entry) => boolean) => { w.wall.advance(1); return w.change((t) => order(t, LINE, x, y, w.wall.now(), may)); } };
}

test("an entry of 3 minutes at most goes before longer ones that wait, by its high estimate; short ones and long ones keep their order of arrival, a command and a joined entry alike", () => {
	const w = busy();
	w.command("long 1");
	w.command("just over", { est: { low: MIN, high: SHORT_MS + 1 } });
	const s = w.command("short 1", short);
	w.command("long 2");
	w.session("B").join("short 2", short);
	assert.deepEqual(w.names(), ["short 1", "short 2", "long 1", "just over", "long 2"]);
	assert.match(lineText(w.line.look(), [], w.wall.now(), () => 0), /1\. «short 1» · 60 s – 3 min, cap 5 min · short, so before longer ones · forecast/);
	w.turn.end("done");
	assert.ok(s.ticket.try().turn);
});

test("a long entry whose todo is high is passed by no short one, from the start; nor is what a high one waits for", () => {
	const w = busy(), a = w.command("normal long"), h = w.command("high long", { tier: "high" });
	w.command("short", short);
	assert.deepEqual(w.names(), ["high long", "short", "normal long"]);
	const v = busy(), p = v.command("build");
	v.command("other long");
	v.command("high test", { tier: "high", after: { entry: p.id } });
	v.command("short", short);
	assert.deepEqual(v.names().filter((x) => !x.startsWith("unmet")), ["build", "short", "other long"]);
	const f = forecast(w.line.look(), w.wall.now(), () => 0), at = (id: string) => f.get(id)!.low;
	assert.ok(at(h.id) < at(a.id));
});

test("while a command of an older sb waits, a high one and one of 15 minutes are passed as it reads the line, so no two wait for each other", () => {
	const w = busy();
	w.command("high long", { tier: "high" });
	const old = w.command("old long");
	w.command("short", short);
	w.change((t) => { const { rules: _r, ...e } = t.find(old.id)!.entry; t.put(e); });
	assert.deepEqual(w.names(), ["short", "high long", "old long"]);
	w.wall.advance(PASS_MS + MIN);
	assert.deepEqual(w.names(), ["short", "high long", "old long"]);
	w.wall.advance(OLD_PASS_MS - PASS_MS);
	assert.deepEqual(w.names(), ["high long", "old long", "short"]);
	w.change((t) => t.put({ ...t.find(old.id)!.entry, rules: t.find(old.id)!.entry.pid }));
	assert.deepEqual(w.names(), ["high long", "old long", "short"]);
});

test("one that has waited 15 minutes is passed no more: not by a short one that comes, nor by one that stood ahead of it", () => {
	const w = busy();
	w.command("long");
	const from = w.wall.now(), look = w.line.look();
	w.wall.advance(PASS_MS - 2);
	const s = w.command("short", short);
	assert.deepEqual(shortFirst([look.waiters[0]!, w.line.look().waiters.find((x) => x.entry.id === s.id)!], from + PASS_MS - 1).map((x) => x.entry.what), ["short", "long"]);
	assert.deepEqual(shortFirst([look.waiters[0]!, w.line.look().waiters.find((x) => x.entry.id === s.id)!], from + PASS_MS).map((x) => x.entry.what), ["long", "short"]);
});

test("starvation: one long entry against a stream of short ones that never lets the line rest gets its turn within 15 minutes and one short run", () => {
	const w = world(), first = taker(w.command("s0", short).ticket), looks = [first];
	first.look();
	const long = taker(w.command("long").ticket), from = w.wall.now(), began = new Map<unknown, number>([[first, w.wall.now()]]);
	let made = 1, passed = 0;
	for (let t = 0; t < 2 * HOUR && !long.got.turn; t += 10_000) {
		if (t % (2 * MIN) === 0) looks.push(taker(w.command(`s${made++}`, short).ticket));
		w.wall.advance(10_000);
		for (const x of [...looks, long]) {
			const had = x.got.turn;
			x.look();
			if (!x.got.turn) continue;
			if (!had) (began.set(x, w.wall.now()), x === long || passed++);
			else if (x !== long && w.wall.now() - began.get(x)! >= 3 * MIN) (x.got.turn.end("done", 3 * MIN), looks.splice(looks.indexOf(x), 1));
		}
	}
	assert.ok(long.got.turn, "it ran");
	assert.ok(w.wall.now() - from <= PASS_MS + 4 * MIN, `it waited ${(w.wall.now() - from) / MIN} min`);
	assert.ok(passed >= 4, `${passed} short ones went before it meanwhile`);
});

test("entries of one moment stand by their ids, the short ones before the long ones", () => {
	const at = Date.UTC(2026, 11, 25), w = (id: string, s?: true): Waiter => ({ entry: { id, queuedAt: at, tier: "normal", est: { low: 1, high: 1 } } as Entry, ...(s ? { short: s } : {}) });
	assert.deepEqual(shortFirst([w("a"), w("b", true), w("c"), w("d", true)], at).map((x) => x.entry.id), ["b", "d", "a", "c"]);
});

test("the front, a booking, a time and another entry keep their force: a short one passes no urgent one, no boss's turn and no booking that is due, and waits for its own condition", () => {
	const w = busy(), a = w.command("a");
	w.command("boss", { boss: true });
	w.command("why", { urgent: "ws02 is down" });
	w.command("short", short);
	w.command("later", { ...short, after: { at: w.wall.now() + HOUR } });
	w.command("behind a", { ...short, after: { entry: a.id } });
	assert.deepEqual(w.names(), ["boss", "why", "short", "a", "unmet later", "unmet behind a"].sort((x, y) => w.names().indexOf(x) - w.names().indexOf(y)));
	assert.deepEqual(w.names().slice(0, 3), ["boss", "why", "short"]);
	const v = busy(), at = v.wall.now() + 20 * MIN;
	v.command("release", { booked: at, after: { at }, cap: 10 * MIN });
	v.command("short", short);
	assert.deepEqual(v.names(), ["short", "unmet release"].sort((x, y) => v.names().indexOf(x) - v.names().indexOf(y)));
	v.wall.advance(20 * MIN);
	assert.equal(v.names()[0], "release");
});

test("a place given by hand is not passed: neither the entry nor what it was put before, also once that has had its turn", () => {
	const w = busy(), a = w.command("a"), b = w.command("b"), c = w.command("c");
	w.put(c.id, a.id);
	w.command("short", short);
	assert.deepEqual(w.names(), ["c", "short", "a", "b"], "behind the placed one, before those nobody placed");
	const v = busy(), x = v.command("x"), y = v.command("y"), z = v.command("z");
	v.put(z.id, y.id);
	v.put(z.id, x.id);
	v.turn.end("done");
	v.gone.add(z.pid); // the placed one's process is gone, so x has its turn first
	assert.ok(x.ticket.try().turn);
	v.gone.delete(z.pid);
	assert.ok(byHand(v.entry(z.id)!.pin!), "its place is still one by hand");
	v.command("short", short);
	assert.deepEqual(v.names(), ["short", "y", "z"].sort((p, q) => v.names().indexOf(p) - v.names().indexOf(q)));
	assert.ok(v.names().indexOf("short") > v.names().indexOf("z"));
	void b;
});

test("when somebody places an entry, the short ones ahead of that place keep theirs, whatever the clock does; one put before a short one goes there and no further back", () => {
	const w = busy(), a = w.command("long 1");
	w.command("short 1", short);
	const b = w.command("long 2");
	w.command("short 2", short);
	assert.deepEqual(w.names(), ["short 1", "short 2", "long 1", "long 2"]);
	w.put(b.id, a.id);
	assert.deepEqual(w.names(), ["short 1", "short 2", "long 2", "long 1"]);
	w.wall.advance(PASS_MS);
	assert.deepEqual(w.names(), ["short 1", "short 2", "long 2", "long 1"]);
	const v = busy();
	v.command("long 1");
	const s = v.command("short", short), last = v.command("long 2");
	v.put(last.id, s.id);
	assert.deepEqual(v.names(), ["long 2", "short", "long 1"]);
});

test("a lead's order gives up its own place with short ones about: nobody of another project stands later than before", () => {
	const w = busy(), lead = (e: Entry) => e.project === "web", one = w.command("web 1", { project: "web" });
	w.command("api short", { ...short, project: "api" });
	w.command("api long", { project: "api" });
	const two = w.command("web 2", { project: "web" });
	assert.deepEqual(w.names(), ["api short", "web 1", "api long", "web 2"]);
	w.put(two.id, one.id, lead);
	assert.deepEqual(w.names(), ["api short", "api long", "web 2", "web 1"]);
});

test("a short one that missed its turn or made way stands behind the next one, and does not go before it again at once", () => {
	const w = world(), a = w.session("A"), id = a.join("short", short);
	w.change(() => {});
	const long = w.command("long");
	assert.equal(a.start(id), true);
	a.end("yielded", id);
	assert.deepEqual(w.seen().filter((x) => /long|short/.test(x)), ["long", "short"]);
	assert.ok(long.ticket.try().turn);
	w.command("long 2");
	assert.equal(w.seen()[1], "short", "with that one's turn its place is its own again");
});

test("an estimate is short only while the last runs of its key were: more than half of five over 3 minutes make it long, and the list says so; a run that failed early says nothing", () => {
	const w = busy(), like = w.command("long"), row = w.entry(like.id)!;
	const ran = (key: string, end: "done" | "failed" | "cap", ...mins: number[]) => { for (const n of mins) w.change((t) => t.keep({ ...row, id: `${key}${n}${Math.random()}`, key }, end, n * MIN)); };
	ran("gate", "done", 4, 2, 6, 5, 2.5);
	ran("lint", "done", 4, 4, 2, 2, 1);
	ran("early", "done", 2); ran("early", "failed", 0.1, 0.1, 5);
	ran("slow fail", "failed", 5, 6);
	for (const key of ["gate", "lint", "early", "slow fail"]) w.command(key, { ...short, key });
	assert.deepEqual(w.names(), ["lint", "early", "long", "gate", "slow fail"]);
	assert.match(lineText(w.line.look(), [], w.wall.now(), () => 0), /«gate» · 60 s – 3 min, cap 5 min · counts as long: its last runs took 2–6 min/);
	const rows = (...ms: number[]) => ms.map((n, i) => ({ id: String(i), key: "k", end: "done", ms: n * MIN }) as Past);
	assert.equal(overranBy(rows(9, 9, 9, 1, 1, 1), "k"), undefined, "only the last five count");
	assert.deepEqual(overranBy(rows(1, 1, 9, 9, 9), "k"), { low: MIN, high: 9 * MIN });
	assert.equal(overranBy(rows(3, 3), "k"), undefined, "3 minutes is short");
});

test("beside an older sb: a waiting command of its own is not short here, since it waits for its place by age; an order it wrote is one by hand", () => {
	const w = busy(), a = w.command("long"), old = w.command("old short", short), hand = w.command("moved");
	w.change((t) => { const { sorts: _s, ...e } = t.find(old.id)!.entry; t.put(e); });
	assert.deepEqual(w.names(), ["long", "old short", "moved"]);
	w.change((t) => t.put({ ...t.find(hand.id)!.entry, pin: { at: w.wall.now(), before: a.id } }));
	w.command("short", short);
	assert.deepEqual(w.names(), ["moved", "short", "long", "old short"]);
	w.change((t) => { const { sorts: _s, ...e } = t.find(old.id)!.entry; t.put({ ...e, sorts: 1 }); });
	assert.deepEqual(w.names(), ["moved", "short", "long", "old short"], "the word of a process that is gone counts for no other");
});

test("an sb 0.187.0 process and this one on one line: each reads the other's files, no two run at once, nobody waits for ever, and the fields of this one stay", { skip: noOldSb("0.187.0") }, async () => {
	const { openLine } = await oldSb<typeof import("../src/lines.ts")>("src/lines.ts", "0.187.0"), w = world(), turn = w.command("hold").ticket.try().turn!;
	const old = (what: string, over: Partial<TurnRequest>, pid: number) => { w.wall.advance(1); return openLine({ root: w.root, line: LINE, now: w.wall.now, mono: w.wall.now, pid, alive: (p) => !w.gone.has(p), startOf: () => "start", runs: (p) => w.programs.has(p.pid), heartbeatMs: 2 ** 30 }).enter({ what, key: what, session: what, est: { low: 10 * MIN, high: 20 * MIN }, cap: 30 * MIN, tier: "normal", head: "", ...over } as TurnRequest)!; };
	const all = [["old long", taker(old("old long", {}, 7001))], ["new short", taker(w.command("new short", short).ticket)], ["old short", taker(old("old short", short, 7002))], ["new long", taker(w.command("new long").ticket)]] as const;
	const placed = w.entry(w.line.look().waiters.find((x) => x.entry.what === "new short")!.entry.id)!;
	w.change((t) => t.put({ ...placed, placed: true, pin: { at: w.wall.now(), behind: w.line.look().waiters.find((x) => x.entry.what === "old long")!.entry.id } }));
	turn.end("done");
	const went: string[] = [], one = all[0][1];
	one.look(); // its take writes the entry that stands beside it anew, without the place
	assert.ok(one.got.turn);
	assert.deepEqual([w.entry(placed.id)?.pin, w.entry(placed.id)?.placed, w.entry(placed.id)?.sorts], [undefined, true, placed.sorts]);
	one.got.turn.end("done", MIN);
	went.push("old long");
	for (let i = 0; i < 100 && went.length < 4; i++) {
		w.wall.advance(5000);
		for (const [name, x] of [...all].reverse()) if (!went.includes(name)) {
			x.look();
			if (!x.got.turn) continue;
			assert.equal(w.line.look().holders.length, 1);
			went.push(name);
			x.got.turn.end("done", MIN);
		}
	}
	assert.equal(went.length, 4, `all had their turn: ${went}`);
});

test("a kept place is listed below those who wait and is back in its old place with its session", () => {
	const w = busy(), a = w.command("a"), b = w.command("b");
	a.ticket.leave();
	w.gone.add(a.pid);
	const text = lineText(w.line.look(), [], w.wall.now(), () => 0);
	assert.ok(text.indexOf("1. «b»") > 0 && text.indexOf("kept «a»") > text.indexOf("1. «b»"), text);
	assert.equal(w.command("a").id, a.id);
	assert.deepEqual(w.names(), ["a", "b"]);
	void b;
});

test("a session that ended for good leaves no kept place: what waited goes at once, what is still being stopped goes with its process, and a running turn and other sessions stay", async () => {
	const w = busy(), mine = (what: string) => w.command(what, { session: "S" }), kept = mine("kept"), stopping = mine("stopping"), other = w.command("other"), s = w.session("S"), id = s.join("joined");
	other.ticket.leave();
	w.gone.add(other.pid);
	kept.ticket.leave();
	w.gone.add(kept.pid);
	await leaveForGood([w.line], (h) => h === "S");
	assert.deepEqual(w.names(), ["stopping", "kept other", "joined"].sort((x, y) => w.names().indexOf(x) - w.names().indexOf(y)));
	stopping.ticket.leave();
	w.gone.add(stopping.pid);
	w.gone.add(s.pid);
	assert.deepEqual(w.names(), ["kept other"]);
	w.change(() => {});
	assert.equal(w.entry(id), undefined);
	await leaveForGood([w.line], (h) => h === "s-hold");
	assert.deepEqual(w.seen(), ["held hold", "kept other"]);
	w.wall.advance(KEEP_MS);
	const v = busy(), x = v.command("x", { session: "S" });
	await leaveForGood([v.line], (h) => h === "S");
	v.gone.add(x.pid);
	v.command("x", { session: "S" });
	assert.equal(v.entry(v.line.look().waiters[0]!.entry.id)!.final, undefined, "a session that is here again after all has an ordinary place");
});

test("LSR-F001: what an urgent entry, or one that has waited its time, waits for stands as firmly as that one: a short one goes before neither, in the line and in the forecast", () => {
	const w = busy(), p = w.command("build");
	w.command("release", { urgent: "a customer waits", after: { entry: p.id } });
	w.command("short", short);
	assert.deepEqual(w.names(), ["build", "unmet release", "short"]);
	const f = forecast(w.line.look(), w.wall.now(), () => 0), at = (what: string) => f.get(w.line.look().waiters.find((x) => x.entry.what === what)!.entry.id)!.low;
	assert.ok(at("build") < at("short"));
	const v = busy(), a = v.session("A"), free = a.join("free"), late = a.join("late", { after: { at: v.wall.now() + 25 * MIN } });
	v.wall.advance(PASS_MS + MIN);
	const q = v.command("young");
	v.change((t) => t.put({ ...t.find(late)!.entry, after: { entry: q.id } }));
	v.change((t) => t.put({ ...t.find(free)!.entry, queuedAt: v.wall.now() }));
	v.command("short", short);
	assert.deepEqual(v.names(), ["young", "unmet late", "short", "free"], "a short one still goes before the one nobody old waits for");
});

test("LSR-F001: a run that is to carry an urgent entry's work is not passed by a short one", () => {
	const w = busy(), a = w.session("A"), b = w.session("B"), run = a.join("gate"), urgent = b.join("gate of B", { urgent: "a customer waits" });
	b.attach(urgent, run);
	w.command("short", short);
	assert.deepEqual(w.names(), ["gate", "carried gate of B", "short"].sort((x, y) => w.names().indexOf(x) - w.names().indexOf(y)));
	assert.ok(w.names().indexOf("gate") < w.names().indexOf("short"), String(w.names()));
});

test("LSR-F002: after an order by hand 0.188.0 reads the line in the same order, so no two wait for each other", { skip: noOldSb("0.188.0") }, async () => {
	const { openLine } = await oldSb<typeof import("../src/lines.ts")>("src/lines.ts", "0.188.0"), w = busy(), l1 = w.command("long 1"), l3 = w.command("long 3"); // older than the short ones, so only the time of their places tells 0.188.0 that they go first
	w.command("short 1", short);
	w.command("short 2", short);
	w.put(l3.id, l1.id);
	const old = openLine({ root: w.root, line: LINE, now: w.wall.now, mono: w.wall.now, pid: 7001, alive: (p) => !w.gone.has(p), startOf: () => "start", runs: (p) => w.programs.has(p.pid), heartbeatMs: 2 ** 30 });
	assert.deepEqual(w.names(), ["short 1", "short 2", "long 3", "long 1"]);
	assert.deepEqual(old.look().waiters.map((x) => x.entry.what), w.names());
});

test("LSR-F006: a short one whose turn is forecast after a longer one listed behind it says which goes first", () => {
	const w = busy();
	w.session("A").join("long");
	w.wall.advance(PASS_MS - 5 * MIN);
	w.command("short", short);
	const text = lineText(w.line.look(), [], w.wall.now(), () => 0);
	assert.match(text, /1\. «short» .*short, so before longer ones · forecast: [^·]*; «long» is forecast to go first/);
	assert.doesNotMatch(lineText({ ...w.line.look(), holders: [] }, [], w.wall.now(), () => 0), /goes first/);
});

// ---- random lines

const RUNS = Number(process.env.LINES_SIM_RUNS ?? 200), T0 = Date.UTC(2026, 11, 25, 5);
function random(seed: number) {
	let state = seed >>> 0;
	const rnd = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32;
	return { rnd, int: (low: number, high: number) => low + Math.floor(rnd() * (high - low + 1)), chance: (p: number) => rnd() < p };
}
/** Waiters in the order of age and tier, as lines.ts hands them over. */
function crowd(seed: number, odd: boolean): Waiter[] {
	const { int, chance } = random(seed), list = Array.from({ length: int(2, 14) }, (_, i) => {
		const mins = chance(0.5) ? int(1, 3) : int(4, 40), e = { id: `e${String(i).padStart(2, "0")}`, what: `e${i}`, est: { low: mins * MIN, high: mins * MIN }, cap: mins * 2 * MIN, queuedAt: T0 - int(0, 45) * MIN, tier: (["low", "normal", "normal", "high", "urgent"] as const)[odd ? int(0, 4) : int(1, 3)]!, ...(odd && chance(0.1) ? { placed: true } : {}) } as Entry;
		return { entry: e, ...(mins <= 3 ? { short: true as const } : {}), ...(odd && chance(0.15) ? { kept: true as const } : odd && chance(0.15) ? { unmet: true as const } : {}) } satisfies Waiter;
	});
	// Some wait for an earlier one: they take no turn yet, and what they wait for is as firm as they are.
	const edges = odd ? list.flatMap((x, i): Edge[] => (i && chance(0.2) ? [[x.entry.id, list[int(0, i - 1)]!.entry.id]] : [])) : [], items = list.map(({ entry: e }): OrderItem => ({ id: e.id, queuedAt: e.queuedAt, tier: e.tier as Tier }));
	const { ranks } = orderKey(items, edges, 30), firm = firmOf(items, edges);
	return [...ranks.values()].sort(compareRank).map(({ id }, base) => ({ ...list.find((x) => x.entry.id === id)!, ...(edges.some(([from]) => from === id) ? { unmet: true as const } : {}), ...passOf(list.find((x) => x.entry.id === id)!.entry), ...firm(id), base, edges }));
}
/** An entry and all that wait for it, found by walking. */
const behind = (x: Waiter & { edges?: Edge[] }, all: readonly Waiter[], seen = new Set<string>()): Entry[] => {
	if (seen.has(x.entry.id)) return [];
	seen.add(x.entry.id);
	return [x.entry, ...(x.edges ?? []).filter(([, to]) => to === x.entry.id).flatMap(([from]) => behind(all.find((y) => y.entry.id === from)!, all, seen))];
};

test(`${RUNS} random lines: only a short entry moves, only past longer ones that may be passed, and as far as it may; asked again, the order stays`, () => {
	for (let seed = 1; seed <= RUNS; seed++) {
		const base = crowd(seed, true), got = shortFirst(base, T0), at = new Map(got.map((x, i) => [x.entry.id, i])), able = (x: Waiter) => !x.kept && !x.unmet, urgent = (x: Waiter) => behind(x, base).some((e) => e.tier === "urgent"), stands = (x: Waiter) => able(x) && (urgent(x) || (!x.short && (x.entry.placed === true || behind(x, base).some((e) => e.tier === "high" || T0 - e.queuedAt >= PASS_MS))));
		assert.deepEqual([...at.keys()].sort(), base.map((x) => x.entry.id).sort(), `seed ${seed}`);
		for (const [i, x] of base.entries()) for (const y of base.slice(i + 1)) {
			const passed = at.get(y.entry.id)! < at.get(x.entry.id)!;
			if (passed) assert.ok(y.short && able(y) && !urgent(y) && !(x.short && able(x)) && !stands(x), `seed ${seed}: ${y.entry.id} passed ${x.entry.id}`);
		}
		for (const [i, y] of got.entries()) if (y.short && able(y) && !urgent(y)) {
			const before = got.slice(0, i).filter(able).at(-1);
			assert.ok(!before || before.short || stands(before), `seed ${seed}: ${y.entry.id} stands behind ${before?.entry.id}, which it may pass`);
		}
		assert.deepEqual(shortFirst([...got].sort((a, b) => a.base! - b.base!), T0).map((x) => x.entry.id), got.map((x) => x.entry.id));
	}
});

test(`${RUNS} random lines run to their end as estimated: each entry starts when the forecast said, and no long one waits for a short one that stood behind it once it has waited 15 minutes, nor any that is high`, () => {
	for (let seed = 1; seed <= RUNS; seed++) {
		const width = random(seed + 9999).chance(0.3) ? 2 : 1, base = crowd(seed, false), look = { line: LINE, width, holders: [], waiters: shortFirst(base, T0) } as LineLook, said = forecast(look, T0, () => undefined);
		const free = Array<number>(width).fill(T0), began = new Map<string, number>();
		while (began.size < base.length) {
			free.sort((a, b) => a - b);
			const now = free[0]!, left = base.filter((x) => !began.has(x.entry.id)), next = shortFirst(left, now)[0]!;
			if (next.short) for (const x of left.slice(0, left.indexOf(left.find((y) => y.entry.id === next.entry.id)!))) assert.ok(x.short || (x.entry.tier !== "high" && now - x.entry.queuedAt < PASS_MS), `seed ${seed}: ${next.entry.id} went before ${x.entry.id}, which had waited its time`);
			began.set(next.entry.id, now);
			free[0] = now + next.entry.est.high;
		}
		assert.deepEqual([...said].map(([id, f]) => [id, f.low, f.high]).sort(), [...began].map(([id, at]) => [id, at - T0, at - T0]).sort(), `seed ${seed}`);
	}
});
