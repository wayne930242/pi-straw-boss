import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join as path } from "node:path";
import { test } from "node:test";
import { sayWaiters } from "../gui/rosterwords.ts";
import { askYield, drop, order, pause, resume, width } from "../src/lineops.ts";
import { able, type Entry, KEEP_MS, type LineLook, type Pin, type Waiter } from "../src/lines.ts";
import { whyText } from "../src/linetext.ts";
import { HOUR, LINE, MIN, world } from "./line-world.ts";

// A place somebody gave stands when a neighbour leaves the line (docs/specs/2026-12-23-baton.md, "A given place stands"; the duty main, 2026-12-25: a holder that made way fell to 6th, and an ordered chain from 3rd to 14th).

type World = ReturnType<typeof world>;
/** The line's order before the short ones go ahead. */
const based = (l: LineLook): Waiter[] => l.waiters.map((w, i) => ({ w, at: w.base ?? i })).sort((a, b) => a.at - b.at).map((x) => x.w);
const names = (w: World) => w.line.look().waiters.map((x) => x.entry.what).join(" ");
const put = (w: World, id: string, before: string, may?: (e: Entry) => boolean) => w.change((t) => order(t, LINE, id, before, w.wall.now(), may));
const lead = (project: string) => (e: Entry) => e.project === project;
/** A line whose turn is taken, so that everybody waits. */
const busy = () => { const w = world(), gate = w.session("gate"), id = gate.join("gate"); gate.start(id); return { w, end: () => gate.end("done", id) }; };
/** The next one starts and ends its turn. */
const turn = (w: World, s: ReturnType<World["session"]>, id: string) => { w.wall.advance(MIN); assert.equal(s.start(id), true, `${id} has its turn`); w.wall.advance(MIN); s.end("done", id); };

test("a joined holder that makes way is next once the one it let pass runs, however many are before it by age and tier; the call and turn list say the same", () => {
	const { w, end } = busy(), a = w.session("A"), uat = a.join("uat", { tier: "low" });
	end();
	a.start(uat);
	const next = w.session("N"), first = next.join("first");
	for (const x of ["b", "c", "d", "e"]) w.session(x).join(x);
	assert.match(a.end("yielded"), /passed on to «first»; «uat» \([0-9a-f]+\) stands right behind it/);
	next.start(first);
	assert.equal(names(w), "uat b c d e");
	w.session("late").join("late", { tier: "high" });
	assert.equal(names(w), "uat late b c d e", "one of a higher tier that comes later does not go before it");
	next.end("done", first);
	assert.equal(a.start(uat), true);
});

test("who makes way for a short one that went ahead is next too, not behind those it had been before; a command that is asked to stop as well", () => {
	const { w, end } = busy(), s = w.session("S");
	const run = w.command("load", { tier: "low" });
	end();
	const turnOf = run.ticket.try().turn!;
	turnOf.starts({ pid: 900 });
	for (const x of ["b", "c"]) w.session(x).join(x);
	const quick = s.join("quick", { est: { low: MIN, high: 2 * MIN } });
	w.change((t) => askYield(t, LINE, run.id, "ws02 is down", w.wall.now()));
	turnOf.end("stopped", MIN);
	w.change(() => undefined);
	assert.equal(w.seen().filter((x) => !x.startsWith("kept")).join(" "), "offered quick b c");
	assert.equal(names(w), "load b c", "its place is kept, first");
	turn(w, s, quick);
	w.wall.advance(1);
});

test("before one that made way go an urgent entry that comes later, a booking whose time has come and a short one, and it is next after them", () => {
	const { w, end } = busy(), a = w.session("A"), uat = a.join("uat", { tier: "low" });
	end();
	a.start(uat);
	const n = w.session("N"), first = n.join("first");
	w.session("b").join("b");
	const at = w.wall.now() + 40 * MIN;
	w.session("K").join("release", { booked: at, after: { at }, est: { low: 4 * MIN, high: 5 * MIN }, cap: 5 * MIN });
	a.end("yielded");
	n.start(first);
	assert.deepEqual(w.seen(), ["held first", "uat", "b", "unmet release"]);
	w.session("Q").join("quick", { est: { low: MIN, high: 2 * MIN }, cap: 3 * MIN });
	w.session("U").join("urgent", { urgent: "a customer waits" });
	assert.equal(names(w), "urgent quick uat b release");
	w.pass(41 * MIN);
	assert.equal(names(w).split(" ")[0], "release");
	assert.ok(names(w).indexOf("uat") < names(w).indexOf(" b"));
});

/** Six of project p and two of q, ordered f e d c b a by the lead of p. `d` is a command, so its place can expire. */
function chain(how: "lead" | "tower") {
	const { w, end } = busy(), ids: Record<string, string> = {}, s: Record<string, ReturnType<World["session"]>> = {}, cmd: Record<string, ReturnType<World["command"]>> = {};
	for (const x of ["a", "b", "c", "u", "d", "e", "f", "v"]) {
		const project = x === "u" || x === "v" ? "q" : "p";
		if (x === "d") ids[x] = (cmd[x] = w.command(x, { project })).id;
		else ids[x] = (s[x] = w.session(x)).join(x, { project });
	}
	for (const [x, y] of (how === "lead" ? ["fe", "ed", "dc", "cb", "ba"] : ["ba", "cb", "dc", "ed", "fe"]).map((p) => [...p] as [string, string])) (w.wall.advance(1), how === "lead" ? put(w, ids[x]!, ids[y]!, lead("p")) : put(w, ids[x]!, ids[y]!));
	return { w, end, ids, s, cmd };
}
test("a chain that a lead ordered stands when its head takes its turn, is dropped, or its kept place expires; no other project's entry stands later", () => {
	const { w, end, ids, s, cmd } = chain("lead");
	assert.equal(names(w), "u f e d c b a v");
	end();
	turn(w, s.u!, ids.u!);
	turn(w, s.f!, ids.f!);
	cmd.d!.ticket.try();
	assert.deepEqual(w.seen(), ["offered e", "d", "c", "b", "a", "v"], "the head had its turn");
	s.e!.start(ids.e);
	w.gone.add(cmd.d!.pid);
	assert.deepEqual(w.seen(), ["held e", "kept d", "c", "b", "a", "v"]);
	w.wall.advance(KEEP_MS + MIN);
	assert.equal(names(w), "c b a v", "read before anybody cleared the expired place");
	w.pass(MIN);
	w.change(() => undefined);
	assert.equal(names(w), "c b a v");
	w.change((t) => drop(t, LINE, ids.c!, "done elsewhere", w.wall.now()));
	assert.equal(names(w), "b a v");
	w.session("late").join("late", { project: "q", tier: "high" });
	assert.equal(names(w), "b a late v", "whoever comes later splits no order that stands");
});
test("a chain that the tower ordered stands the same way, and one attached to another's run leaves its neighbours where they are", () => {
	const { w, ids, s } = chain("tower");
	const was = names(w).split(" ");
	assert.deepEqual(was.filter((x) => !"uv".includes(x)), ["f", "e", "d", "c", "b", "a"]);
	w.change((t) => drop(t, LINE, ids.f!, "x", w.wall.now()));
	assert.deepEqual(names(w).split(" "), was.filter((x) => x !== "f"));
	s.e!.attach(ids.e!, ids.v!);
	const left = names(w).split(" ").filter((x) => !["e", "v"].includes(x));
	assert.deepEqual(left, was.filter((x) => !["f", "e", "v"].includes(x)));
});

test("a new place replaces what contradicts it, and the last word counts", () => {
	const { w } = busy(), [a, b, c] = ["a", "b", "c"].map((x) => w.session(x).join(x));
	put(w, c!, a!); put(w, a!, c!); put(w, c!, a!);
	assert.equal(names(w), "c a b");
	put(w, b!, c!); put(w, a!, b!);
	assert.equal(names(w), "a b c");
});
test("an offer that is withdrawn leaves the entry first when somebody had placed it", () => {
	const { w, end } = busy(), [, , c] = ["a", "b", "c"].map((x) => w.session(x).join(x));
	put(w, c!, w.line.look().waiters[0]!.entry.id);
	end();
	assert.deepEqual(w.seen(), ["offered c", "a", "b"]);
	w.change((t) => t.configure({ pause: { why: "ws02 is down", at: w.wall.now() } }));
	assert.deepEqual(w.seen(), ["c", "a", "b"]);
});

/** Sessions that joined a taken line in this order; `p` is their project but for those named in `other`. */
function joined(xs: string, other = "") {
	const { w, end } = busy(), ids: Record<string, string> = {}, s: Record<string, ReturnType<World["session"]>> = {};
	for (const x of xs) ids[x] = (s[x] = w.session(x)).join(x, { project: other.includes(x) ? "q" : "p" });
	return { w, end, ids, s };
}
test("the one that carries another keeps its own place when that one stands aside", () => {
	const { w, ids, s } = joined("mncoe");
	put(w, ids.e!, ids.m!); put(w, ids.c!, ids.m!);
	put(w, ids.c!, ids.e!); put(w, ids.e!, ids.c!, lead("p"));
	assert.equal(names(w), "e c m n o");
	s.e!.attach(ids.e!, ids.c!);
	assert.deepEqual(names(w).split(" ").filter((x) => x !== "e"), ["c", "m", "n", "o"]);
});
test("an entry that comes to carry the first one goes there alone; a place given before it from then on stands", () => {
	const { w, ids, s } = joined("abcde");
	put(w, ids.c!, ids.e!); put(w, ids.d!, ids.c!);
	assert.equal(names(w), "a b d c e");
	s.a!.attach(ids.a!, ids.e!);
	assert.deepEqual(names(w).split(" ").filter((x) => x !== "a"), ["e", "b", "d", "c"], "nobody else passes b");
	put(w, ids.b!, ids.e!);
	assert.deepEqual(names(w).split(" ").filter((x) => x !== "a"), ["b", "e", "d", "c"]);
});
test("an entry whose taker crashed before it left the waiting list is not offered twice", () => {
	const { w, end, ids } = joined("ab"), file = path(w.root, LINE, "wait", `${ids.a!}.json`), waits = readFileSync(file);
	w.change((t) => width(t, LINE, 2));
	assert.deepEqual(w.seen(), ["held gate", "offered a", "b"]);
	writeFileSync(file, waits);
	end();
	w.change(() => undefined);
	assert.deepEqual(w.seen(), ["offered b", "offered a"]);
	assert.equal(existsSync(file), false);
});
test("the tower puts one of a chain that the duty main set further ahead: that one alone moves (box-2, 2026-12-25 23:26)", () => {
	const { w, ids } = joined("abcdefgh"), chain = [..."habcdefg"];
	for (const [n, x] of chain.entries()) if (n) w.change((t) => t.put({ ...t.find(ids[x]!)!.entry, pin: { at: w.wall.now() + n, behind: ids[chain[n - 1]!]! } }));
	w.wall.advance(MIN);
	assert.equal(names(w), "h a b c d e f g");
	put(w, ids.d!, ids.b!);
	assert.equal(names(w), "h a d b c e f g");
});
test("a place stands when a neighbour loses its own: what waited for it leaves, what it carried joins again, its booking is missed", () => {
	const a = joined("abx"), pre = a.w.session("p").join("p"), urgent = a.w.session("u").join("u", { urgent: "c", after: { entry: pre } });
	put(a.w, a.ids.x!, a.ids.a!); put(a.w, a.ids.b!, a.ids.a!);
	assert.equal(names(a.w), "p u x b a");
	a.w.change((t) => drop(t, LINE, urgent, "x", a.w.wall.now()));
	assert.equal(names(a.w), "x b a p");

	const b = joined("eabxyc");
	b.s.e!.attach(b.ids.e!, b.ids.c!);
	put(b.w, b.ids.y!, b.ids.a!); put(b.w, b.ids.x!, b.ids.y!);
	b.s.e!.join("e");
	assert.deepEqual(names(b.w).split(" ").filter((x) => x !== "e"), ["x", "y", "a", "b", "c"]);

	const c = joined("abxyz"), at = c.w.wall.now() + 10 * MIN, k = c.w.session("K"), booked = k.join("booked", { booked: at, after: { at }, cap: 5 * MIN });
	put(c.w, c.ids.x!, c.ids.a!); put(c.w, c.ids.y!, c.ids.a!);
	c.w.wall.advance(12 * MIN);
	put(c.w, c.ids.z!, c.ids.b!);
	assert.equal(names(c.w), "booked x y a z b");
	c.w.gone.add(k.pid);
	c.w.change(() => undefined); c.w.wall.advance(4 * MIN); c.w.change(() => undefined);
	assert.deepEqual(names(c.w).split(" ").filter((x) => x !== "booked"), ["x", "y", "a", "z", "b"]);
	void booked;
});
test("one that stood aside is back before those it stood before, when the run that was to carry it failed", () => {
	const { w, end, ids, s } = joined("ayxz", "a");
	put(w, ids.x!, ids.y!, lead("p"));
	assert.equal(names(w), "a x y z");
	s.a!.attach(ids.a!, ids.x!);
	end(); w.wall.advance(MIN);
	s.x!.start(ids.x!);
	s.x!.end("failed", ids.x!);
	assert.deepEqual(w.seen(), ["offered a", "y", "z"]);
});
test("a killed command's place that somebody gave goes after 15 minutes, though the line moves on", () => {
	const { w, end } = busy(), dead = w.command("dead"), rest = [..."abcd"].map((x) => { const s = w.session(x); return { s, id: s.join(x) }; });
	for (let i = 3; i > 0; i--) put(w, rest[i - 1]!.id, rest[i]!.id);
	put(w, dead.id, rest[0]!.id);
	w.gone.add(dead.pid);
	end();
	const seen = rest.map(({ s, id }) => { w.wall.advance(10 * MIN); s.start(id); s.end("done", id); return names(w); });
	assert.deepEqual(seen.slice(0, 2), ["dead c d", "d"]);
});
test("one that booked its time can be put first, before one that somebody placed", () => {
	const { w, ids } = joined("ab"), at = w.wall.now() + HOUR, k = w.session("K").join("booked", { booked: at, after: { at }, cap: 5 * MIN });
	put(w, ids.b!, ids.a!);
	assert.match(put(w, k, ids.b!)!, /«booked», «b», «a»/);
	assert.equal(names(w), "booked b a");
});
test("offers that are withdrawn come back in their order, behind an urgent entry that came since", () => {
	const { w, ids } = joined("abcd");
	put(w, ids.b!, ids.c!); put(w, ids.a!, ids.b!);
	w.change((t) => width(t, LINE, 3));
	assert.deepEqual(w.seen(), ["held gate", "offered a", "offered b", "c", "d"]);
	w.wall.advance(MIN);
	w.session("u").join("u", { urgent: "customer" });
	w.change((t) => pause(t, LINE, { why: "x", at: w.wall.now() }));
	assert.equal(names(w), "u a b c d");
	w.change((t) => width(t, LINE, 1)); w.change((t) => resume(t, LINE));
	assert.equal(names(w), "u a b c d");
});
test("a place that an older version gives, which keeps no order, counts beside the entry it names", () => {
	const { w, ids } = joined("abcd");
	put(w, ids.d!, ids.b!);
	assert.equal(names(w), "a d b c");
	w.wall.advance(1);
	w.change((t) => t.put({ ...t.find(ids.c!)!.entry, pin: { at: w.wall.now(), before: ids.a! } }));
	assert.equal(names(w), "c a d b");
});

/** o1..o3 of project q, then w4 w3 w1 w2 as the lead of p ordered them, then x of q, whom nobody placed. */
const ledLine = () => {
	const { w, end, ids, s } = ((xs: string[]) => { const { w, end } = busy(), ids: Record<string, string> = {}, s: Record<string, ReturnType<World["session"]>> = {}; for (const x of xs) ids[x] = (s[x] = w.session(x)).join(x, { project: /^[ox]/.test(x) ? "q" : "p" }); return { w, end, ids, s }; })(["o1", "o2", "o3", "w4", "w3", "w2", "w1", "x"]);
	for (const [a, b] of [["w3", "w4"], ["w2", "w3"], ["w1", "w2"]] as const) (w.wall.advance(1), put(w, ids[a]!, ids[b]!, lead("p")));
	assert.equal(names(w), "o1 o2 o3 w4 w3 w1 w2 x");
	return { w, end, ids, s };
};
test("one that waited and turns urgent goes to the front alone, and a new urgent one stands right behind it", () => {
	const { w, s } = ledLine();
	s.x!.join("x", { urgent: "a customer waits", project: "q" });
	assert.equal(names(w), "x o1 o2 o3 w4 w3 w1 w2");
	w.wall.advance(1);
	w.session("u").join("u", { urgent: "another", project: "q" });
	assert.equal(names(w), "x u o1 o2 o3 w4 w3 w1 w2");
});
test("what a new urgent one waits for goes to the front alone, and falls back alone when that one leaves", () => {
	const { w, ids } = ledLine();
	const u = w.session("u").join("u", { urgent: "another", project: "q", after: { entry: ids.x! } });
	assert.equal(names(w), "x u o1 o2 o3 w4 w3 w1 w2");
	w.session("v").join("v", { urgent: "a third", project: "q" });
	assert.equal(names(w), "x u v o1 o2 o3 w4 w3 w1 w2");
	w.change((t) => drop(t, LINE, u, "x", w.wall.now()));
	assert.equal(names(w), "v o1 o2 o3 w4 w3 w1 w2 x");
});
test("one whose tier rises, or that comes to carry an older one, moves alone", () => {
	const a = ledLine();
	a.s.x!.join("x", { tier: "high", project: "q" });
	assert.equal(names(a.w), "x o1 o2 o3 w4 w3 w1 w2");
	const b = ledLine();
	b.s.o1!.attach(b.ids.o1!, b.ids.x!);
	assert.equal(names(b.w).split(" ").filter((x) => x !== "o1").join(" "), "x o2 o3 w4 w3 w1 w2");
});
test("one that somebody placed keeps its place when it turns urgent", () => {
	const { w, ids, s } = joined("abcx");
	put(w, ids.x!, ids.c!);
	s.x!.join("x", { urgent: "customer", project: "p" });
	assert.equal(names(w), "a b x c");
});

/** y made way and stands first, then b c d; `quick` is a short one that goes before them all. */
const madeWay = (over = {}) => {
	const w = world(), a = w.session("A"), y = a.join("y", { tier: "low", ...over }), ids: Record<string, string> = { y };
	a.start(y);
	const n = w.session("N"), first = n.join("first", over);
	for (const x of ["b", "c", "d"]) ids[x] = w.session(x).join(x, over);
	a.end("yielded"); n.start(first);
	ids.quick = w.session("quick").join("quick", { est: { low: MIN, high: 2 * MIN }, cap: 3 * MIN, ...over });
	assert.equal(names(w), "quick y b c d");
	return { w, ids };
};
test("one that made way is put elsewhere from where it stands, and moves nobody but itself", () => {
	const a = madeWay(); put(a.w, a.ids.y!, a.ids.quick!); assert.equal(names(a.w), "y quick b c d");
	const b = madeWay(); put(b.w, b.ids.y!, b.ids.c!); assert.equal(names(b.w), "quick b y c d");
	const c = madeWay({ project: "p" }); put(c.w, c.ids.b!, c.ids.y!, lead("p")); assert.equal(names(c.w), "quick b y c d");
});

test("an offer that is withdrawn is back behind one that it had only passed", () => {
	const { w, end, ids } = joined("bcd"), k = w.command("k", { urgent: "customer" });
	put(w, ids.b!, ids.c!);
	assert.equal(names(w), "k b c d");
	k.ticket.leave(); w.gone.add(k.pid); end(); w.change(() => undefined);
	assert.deepEqual(w.seen(), ["offered b", "kept k", "c", "d"]);
	w.change((t) => pause(t, LINE, { why: "x", at: w.wall.now() }));
	w.command("k", { urgent: "customer" });
	assert.equal(names(w), "k b c d");
});
test("an offer that is withdrawn stands before a later urgent one that its lead put last, and before who came since", () => {
	const { w, end, ids } = joined("abcd");
	put(w, ids.a!, ids.b!); end(); w.change(() => undefined);
	assert.deepEqual(w.seen(), ["offered a", "b", "c", "d"]);
	w.wall.advance(MIN);
	const u = w.session("u").join("u", { urgent: "x", project: "p" });
	put(w, ids.d!, u, lead("p"));
	w.session("n").join("n");
	w.change((t) => pause(t, LINE, { why: "x", at: w.wall.now() }));
	assert.equal(names(w), "a b c d u n");
});

for (const how of ["missed", "attached", "attached and back"] as const) test(`a booking that is given up (${how}) gives the first place up with it`, () => {
	const { w, end, ids, s } = joined("abc"), at = w.wall.now() + 10 * MIN, k = w.session("K");
	ids.D = k.join("D", { booked: at, after: { at }, cap: 5 * MIN, project: "p" });
	put(w, ids.D, ids.a!); put(w, ids.c!, ids.D, lead("p"));
	assert.equal(names(w), "a b c D");
	w.wall.advance(11 * MIN); w.change(() => undefined);
	assert.equal(names(w), "D a b c");
	if (how === "missed") {
		w.gone.add(k.pid); w.change(() => undefined); w.wall.advance(6 * MIN); w.change(() => undefined);
		w.session("K").join("D", { project: "p" });
		assert.equal(names(w), "a b c D");
	} else {
		k.attach(ids.D, ids.a!);
		if (how === "attached") return assert.equal(names(w).split(" ").filter((x) => x !== "D").join(" "), "a b c");
		end(); s.a!.start(ids.a!); s.a!.end("failed", ids.a!);
		assert.deepEqual(w.seen().map((x) => x.replace("offered ", "")), ["b", "c", "D"]);
	}
});

test("beside a waiting command of an older sb the line is read as that one reads it, so somebody's turn comes; the order is back once it left", () => {
	const { w, end, ids } = joined("t"), a = w.command("a"), x = w.command("x");
	/** What 0.187.0 wrote: no `sorts`. */
	const older = (on: boolean) => { const file = path(w.root, LINE, "wait", `${x.id}.json`), { sorts, ...e } = JSON.parse(readFileSync(file, "utf8")); writeFileSync(file, JSON.stringify(on ? e : { ...e, sorts: sorts ?? x.pid })); };
	put(w, ids.t!, a.id); put(w, x.id, ids.t!);
	older(true);
	w.change((t) => drop(t, LINE, ids.t!, "x", w.wall.now()));
	assert.equal(names(w), "a x", "by age, as 0.187.0 reads it");
	end();
	assert.ok(a.ticket.try().turn);
	const b = joined("ta"), y = b.w.command("y");
	put(b.w, b.ids.t!, b.ids.a!); put(b.w, y.id, b.ids.t!);
	b.w.change((t) => drop(t, LINE, b.ids.t!, "x", b.w.wall.now()));
	assert.equal(names(b.w), "y a", "none of an older sb waits: the order stands");
});
test("a line.json that cannot be read is left as it is, and an order nobody's place hangs on goes", () => {
	const { w, ids, s } = joined("abc"), file = path(w.root, LINE, "line.json");
	w.change((t) => width(t, LINE, 3)); w.change((t) => pause(t, LINE, { why: "down", at: w.wall.now() }));
	put(w, ids.b!, ids.a!);
	const was = readFileSync(file, "utf8");
	assert.ok(JSON.parse(was).order);
	writeFileSync(file, was.slice(0, 20));
	s.c!.join("c", { tier: "high" });
	assert.equal(readFileSync(file, "utf8"), was.slice(0, 20));
	writeFileSync(file, was);
	w.change((t) => drop(t, LINE, ids.b!, "x", w.wall.now()));
	const now = JSON.parse(readFileSync(file, "utf8"));
	assert.deepEqual([now.order, now.width, now.pause.why], [undefined, 3, "down"]);
});
/** a b c d as given, behind whoever stands before them. */
const given = (w: World, ids: Record<string, string>, xs = "abcd") => { for (let i = 0; i < xs.length - 1; i++) put(w, ids[xs[i]!]!, ids[xs[i + 1]!]!); };
const paused = (w: World) => (w.change((t) => pause(t, LINE, { why: "x", at: w.wall.now() })), names(w));

for (const wide of [1, 2]) test(`an offer that is withdrawn is first again when the line got its first places meanwhile (width ${wide})`, () => {
	const { w, end, ids } = joined("abcdef");
	end(); w.change((t) => width(t, LINE, wide));
	for (const x of "fed") put(w, ids[x]!, wide === 1 ? ids.b! : ids.c!);
	assert.equal(paused(w), wide === 1 ? "a f e d b c" : "a b f e d c");
});
test("one that falls back stays before those it ranks before, whoever placed them", () => {
	const wait = joined("oabcd"); given(wait.w, wait.ids);
	const u = wait.w.session("u").join("u", { urgent: "x", after: { entry: wait.ids.o! } });
	wait.w.change((t) => drop(t, LINE, u, "x", wait.w.wall.now()));
	assert.equal(names(wait.w), "o a b c d");
	const own = joined("oabcd"); given(own.w, own.ids);
	own.s.o!.join("o", { urgent: "x", project: "p" }); own.s.o!.join("o", { project: "p" });
	assert.equal(names(own.w), "o a b c d");
	const two = joined("abcdx"), U = two.w.session("u"), V = two.w.session("v"); given(two.w, two.ids);
	const uu = U.join("u", { urgent: "1" }), v = V.join("v", { urgent: "2" });
	U.attach(uu, two.ids.x!); V.attach(v, two.ids.x!);
	two.w.change((t) => drop(t, LINE, uu, "x", two.w.wall.now()));
	assert.equal(names(two.w).split(" ").filter((x) => x !== "v").join(" "), "x a b c d", "v still makes it urgent");
});
for (const on of ["y", "a"]) test(`a new urgent one passes the places given although another urgent one stands aside for ${on}`, () => {
	const { w, ids } = joined("abcdy"), C = w.session("c0"), c0 = C.join("c0", { urgent: "1" });
	given(w, ids);
	C.attach(c0, ids[on]!);
	w.session("u").join("u", { urgent: "2" });
	assert.equal(names(w).split(" ").filter((x) => x !== "c0").join(" "), on === "y" ? "y u a b c d" : "u a b c d y");
});
test("an older sb's command that waits for a while leaves the order as it was, for when it has left", () => {
	const { w, ids } = joined("abcny");
	put(w, ids.y!, ids.a!); put(w, ids.n!, ids.y!); put(w, ids.y!, ids.n!);
	w.change((t) => drop(t, LINE, ids.n!, "x", w.wall.now()));
	assert.equal(names(w), "y a b c");
	const x = w.command("x"), file = path(w.root, LINE, "wait", `${x.id}.json`), { sorts: _s, ...e } = JSON.parse(readFileSync(file, "utf8"));
	writeFileSync(file, JSON.stringify(e));
	w.change(() => undefined);
	assert.equal(names(w), "a b c y x", "as the older one reads it");
	w.change((t) => drop(t, LINE, x.id, "x", w.wall.now()));
	assert.equal(names(w), "y a b c");
});
test("two that stand aside for one run come back in their order, and a step with nothing to do writes nothing", () => {
	const { w, ids, s } = joined("abcdx"), file = path(w.root, LINE, "line.json");
	given(w, ids, "abc");
	s.a!.attach(ids.a!, ids.x!); s.b!.attach(ids.b!, ids.x!);
	for (let i = 0; i < 3; i++) { const was = statSync(file).ino; w.wall.advance(1); w.change(() => undefined); assert.equal(statSync(file).ino, was); }
	s.x!.end("done", ids.x!);
	assert.equal(names(w), "a b c d");
});
test("a booking changed or given up before its time leaves the place that age gives", () => {
	const { w, end, ids } = joined(""), K = w.session("K"), at = w.wall.now() + HOUR, D = (over = {}) => K.join("D", { cap: 5 * MIN, project: "p", ...over });
	D({ booked: at, after: { at } });
	for (const x of "abcd") ids[x] = w.session(x).join(x);
	given(w, ids);
	D({ booked: at + 10 * MIN, after: { at: at + 10 * MIN } });
	assert.equal(names(w), "D a b c d");
	void end;
});
test("one that turns urgent passes one that has the offer, for when that is withdrawn", () => {
	const { w, end, ids, s } = joined("abc");
	put(w, ids.a!, ids.b!); end();
	s.c!.join("c", { urgent: "1", project: "p" });
	assert.equal(paused(w), "c a b");
});
test("the roster says where somebody put an entry only while it stands there", () => {
	const { w, ids } = joined("abc");
	put(w, ids.c!, ids.a!); put(w, ids.a!, ids.c!);
	const l = w.line.look();
	assert.deepEqual(l.waiters.map((x) => x.entry.what), ["a", "c", "b"]);
	assert.deepEqual([...sayWaiters(l as never, w.wall.now()).values()].map((x) => x.notes.length), [1, 0, 0]);
});
test("the list says where somebody put an entry only while it stands there", () => {
	const { w, ids } = joined("abc"), why = (x: string) => { const l = w.line.look(); return whyText(l.waiters.find((q) => q.entry.what === x)!, l, w.wall.now()).join("; "); };
	put(w, ids.c!, ids.a!);
	assert.equal(why("c"), "put before «a»");
	put(w, ids.a!, ids.c!);
	assert.deepEqual([why("c"), why("a")], ["", "put before «c»"]);
});

const book = (w: World, what: string, inMs: number, project: string) => { const at = w.wall.now() + inMs; return w.session(what).join(what, { booked: at, after: { at }, cap: 5 * MIN, project }); };

test("an urgent one that comes while others stand aside stands before them when they come back, and one that falls stands behind an older one that stood aside", () => {
	const { w, end, s, ids } = joined("xabcd");
	put(w, ids.d!, ids.c!);
	s.a!.attach(ids.a!, ids.x!);
	s.b!.attach(ids.b!, ids.x!);
	end();
	s.x!.start(ids.x!);
	w.session("u").join("u", { urgent: "1", project: "q" });
	s.x!.end("failed", ids.x!);
	assert.deepEqual([w.line.look().holders[0]!.entry!.what, names(w)], ["u", "a b d c"]);
	const o = joined("aoxcd");
	put(o.w, o.ids.d!, o.ids.c!);
	o.s.a!.attach(o.ids.a!, o.ids.x!);
	o.s.o!.join("o", { urgent: "1", project: "p" });
	o.s.o!.join("o", { project: "p" });
	o.s.a!.join("a", { project: "p" });
	assert.equal(names(o.w), "a o x d c");
});

test("a due booking that a lead put back holds up nobody else: an urgent one and the next due booking still go to the front", () => {
	for (const [what, come] of [["u", (w: World) => void w.session("u").join("u", { urgent: "1", project: "q" })], ["E", (w: World) => { w.wall.advance(30 * MIN); w.change(() => undefined); }]] as const) {
		const { w, ids } = joined("abcd"), D = book(w, "D", 10 * MIN, "p");
		if (what === "E") book(w, "E", 40 * MIN, "q");
		w.wall.advance(11 * MIN);
		put(w, ids.c!, D, lead("p"));
		come(w);
		assert.equal(names(w), `${what} a b c D d`);
	}
});

test("one that rises in the step that first sees a booking due stays behind the booking", () => {
	const { w, s, ids } = joined("oabc");
	put(w, ids.c!, ids.b!);
	book(w, "D", 10 * MIN, "p");
	w.wall.advance(11 * MIN);
	s.o!.join("o", { tier: "high", project: "p" });
	assert.equal(names(w), "D o a c b");
});

test("with two turns, a command of an older sb placed behind one that has its turn and did not start holds up nobody", () => {
	const w = world(), g1 = w.command("g1"), g2 = (w.change((t) => width(t, LINE, 2)), w.command("g2")), t1 = g1.ticket.try().turn!, t2 = g2.ticket.try().turn!;
	t1.starts({ pid: 9 }); t2.starts({ pid: 10 });
	const x = w.command("x"), n = w.command("n"), o = w.command("o"), file = path(w.root, LINE, "wait", `${o.id}.json`);
	const { sorts: _s, ...e } = JSON.parse(readFileSync(file, "utf8"));
	writeFileSync(file, JSON.stringify({ ...e, pin: { at: w.wall.now(), behind: x.id, by: "sb" } }));
	t1.end("done", MIN);
	assert.ok(x.ticket.try().turn, "x has its turn and does not start yet");
	t2.end("done", MIN);
	assert.ok(n.ticket.try().turn, "the turn that is free goes to n, as the older one reads it too");
});

const RUNS = Number(process.env.SB_LINE_RUNS ?? 6);
test(`${RUNS} random lines of 200 steps: who stays keeps the order, a lead puts no other project back, and who makes way is next`, () => {
	const sum: Record<string, number> = {};
	for (let seed = 1; seed <= RUNS; seed++) {
		let x = seed * 2654435761;
		const rnd = () => { x = (x + 0x6d2b79f5) | 0; let t = Math.imul(x ^ (x >>> 15), 1 | x); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; }, int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1)), pick = <T>(xs: readonly T[]) => xs[int(0, xs.length - 1)]!;
		const w = world(), by = new Map<string, { s?: ReturnType<World["session"]>; c?: ReturnType<World["command"]> }>();
		let n = 0;
		const look = () => w.line.look(), ids = () => based(look()).map((q) => q.entry.id), holder = () => look().holders[0]?.entry;
		for (let i = 0; i < 200; i++) {
			w.wall.advance(int(1, 3 * MIN));
			w.change(() => undefined); // what is due is done before the step
			for (const { c } of by.values()) if (c && !w.gone.has(c.pid)) c.ticket.try();
			const held = holder(), before = ids(), l = look(), free = l.waiters.filter((q) => q.entry.with === undefined).map((q) => q.entry), carried = () => look().waiters.some((q) => q.entry.with !== undefined), had = carried();
			const op = l.waiters.length < 3 ? "join" : pick(["join", "take", "end", "end", "yield", "drop", "order", "order", "lead", "lead", "attach", "expire"]);
			let stays = true, done = true, passed: string | undefined; // a short one that is let pass takes its place before those it had gone ahead of
			if (op === "join") {
				const over = { project: pick(["p", "q"]), tier: pick(["low", "normal", "normal", "high"] as const), est: pick([{ low: MIN, high: 2 * MIN }, { low: 5 * MIN, high: 20 * MIN }]), ...(rnd() < 0.05 ? { urgent: "x" } : {}) }, what = `e${n++}`;
				if (rnd() < 0.3) { const c = w.command(what, over); by.set(c.id, { c }); } else { const s = w.session(what); by.set(s.join(what, over), { s }); }
			} else if (op === "take" || op === "end" || op === "yield") {
				const who = held && by.get(held.id);
				if (!held || !who?.s) done = false;
				else if (held.state === "offered") who.s.start(held.id);
				else if (op === "end") who.s.end("done", held.id);
				else if (op === "yield") {
					const next = (passed = l.waiters.find(able)?.entry.id);
					who.s.end("yielded", held.id);
					const l2 = look(), at = l2.waiters.filter(able).findIndex((q) => q.entry.id === held.id), ahead = l2.waiters.filter(able).slice(0, at);
					if (at >= 0) assert.ok(ahead.every((q) => q.entry.id === next || l.waiters.some((o) => o.entry.id === q.entry.id && o.entry.with !== undefined) || q.short || q.front || q.entry.urgent), `seed ${seed} step ${i}: ${held.what} made way and is not next`);
				} else done = false;
			} else if (!free.length) done = false;
			else if (op === "drop") w.change((t) => drop(t, LINE, pick(free).id, "x", w.wall.now()));
			else if (op === "order" || op === "lead") {
				const [a, b] = [pick(free), pick(free)], project = a.project!;
				if (a.id === b.id || (op === "lead" && (b.project !== project || l.waiters.some((q) => q.entry.with === b.id && q.entry.project !== project)))) done = false;
				else {
					const all = l.waiters.map((q) => q.entry.id);
					const text = put(w, a.id, b.id, op === "lead" ? lead(project) : undefined), now = look().waiters.map((q) => q.entry.id);
					assert.ok(now.indexOf(a.id) < now.indexOf(b.id), `seed ${seed} step ${i}: ${text}`);
					if (op === "lead") for (const q of l.waiters) if (q.entry.project !== project && q.entry.with === undefined) assert.ok(now.filter((id) => all.includes(id)).indexOf(q.entry.id) <= all.filter((id) => now.includes(id)).indexOf(q.entry.id), `seed ${seed} step ${i}: a lead of ${project} put ${q.entry.what} back`);
					stays = false;
				}
			} else if (op === "attach") {
				const [a, b] = [pick(free), pick(free)], who = by.get(a.id);
				if (a.id === b.id || !who?.s) done = false; else try { who.s.attach(a.id, b.id); } catch { done = false; }
			} else {
				const c = [...by.values()].find((q) => q.c && !w.gone.has(q.c.pid) && before.includes(q.c.id))?.c;
				if (!c) done = false; else { w.gone.add(c.pid); w.wall.advance(rnd() < 0.5 ? 1 : KEEP_MS + HOUR / 60); }
			}
			if (done) sum[op] = (sum[op] ?? 0) + 1;
			for (const read of [ids(), (w.change(() => undefined), ids())]) if (stays && !had && !carried()) assert.deepEqual(read.filter((id) => id !== passed && before.includes(id)), before.filter((id) => id !== passed && read.includes(id)), `seed ${seed} step ${i}: ${op} moved somebody who stays`);
					const run = holder();
			if (run && by.get(run.id)?.c) { w.gone.add(by.get(run.id)!.c!.pid); w.wall.advance(KEEP_MS); }
		}
	}
	for (const k of ["join", "take", "end", "yield", "drop", "order", "lead", "attach", "expire"]) assert.ok((sum[k] ?? 0) >= RUNS / 4, `too few of ${k}: ${JSON.stringify(sum)}`);
});
