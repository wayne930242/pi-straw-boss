import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join as path } from "node:path";
import { test } from "node:test";
import { askYield, drop, order, pause, resume, width } from "../src/lineops.ts";
import { able, type Entry, KEEP_MS, type LineLook, type Pin, type Waiter } from "../src/lines.ts";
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
test("those that somebody put before an entry stay before it when it comes to carry the first", () => {
	const { w, ids, s } = joined("abcde");
	put(w, ids.c!, ids.e!); put(w, ids.d!, ids.c!);
	assert.equal(names(w), "a b d c e");
	s.a!.attach(ids.a!, ids.e!);
	assert.deepEqual(names(w).split(" ").filter((x) => x !== "a"), ["d", "c", "e", "b"]);
	put(w, ids.b!, ids.e!);
	assert.deepEqual(names(w).split(" ").filter((x) => x !== "a"), ["d", "c", "b", "e"]);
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
