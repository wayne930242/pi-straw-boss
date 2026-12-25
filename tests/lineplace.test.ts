import assert from "node:assert/strict";
import { test } from "node:test";
import { askYield, drop, order } from "../src/lineops.ts";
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

test("a new place replaces what contradicts it: no two entries name each other, and the last word counts", () => {
	const { w } = busy(), [a, b, c] = ["a", "b", "c"].map((x) => w.session(x).join(x));
	put(w, c!, a!); put(w, a!, c!); put(w, c!, a!);
	assert.equal(names(w), "c a b");
	assertNoCircle(w);
	put(w, b!, c!); put(w, a!, b!);
	assert.equal(names(w), "a b c");
	assertNoCircle(w);
});
test("places on disk that name each other round a circle, from an older version, count for nothing: each stands by age and tier", () => {
	const { w } = busy(), ids = ["a", "b", "c", "d"].map((x) => w.session(x).join(x)), pin = (i: number, p: Omit<Pin, "at">) => w.change((t) => t.put({ ...t.find(ids[i]!)!.entry, pin: { at: w.wall.now() + i, ...p } }));
	pin(0, { behind: ids[1]! }); pin(1, { behind: ids[2]! }); pin(2, { behind: ids[0]! });
	assert.equal(names(w), "a b c d");
	pin(3, { before: ids[0]! });
	assert.equal(names(w), "d a b c", "a place outside the circle stands");
	w.change((t) => drop(t, LINE, ids[0]!, "x", w.wall.now()));
	assert.equal(names(w), "d b c");
	assertNoCircle(w);
});

test("an offer that is withdrawn leaves the entry first when somebody had placed it", () => {
	const { w, end } = busy(), [, , c] = ["a", "b", "c"].map((x) => w.session(x).join(x));
	put(w, c!, w.line.look().waiters[0]!.entry.id);
	end();
	assert.deepEqual(w.seen(), ["offered c", "a", "b"]);
	w.change((t) => t.configure({ pause: { why: "ws02 is down", at: w.wall.now() } }));
	assert.deepEqual(w.seen(), ["c", "a", "b"]);
});

/** Whether the places that stand lead round. */
function assertNoCircle(w: World) {
	const list = w.line.look().waiters.map((x) => x.entry), to = new Map(list.flatMap((e) => ((t) => (t !== undefined && list.some((x) => x.id === t) ? [[e.id, t] as const] : []))(e.pin?.before ?? e.pin?.behind)));
	for (const id of to.keys()) { let at = to.get(id); for (let n = 0; at !== undefined && n <= to.size; n++) { assert.notEqual(at, id, `a circle through ${id}`); at = to.get(at); } }
}
const RUNS = Number(process.env.SB_LINE_RUNS ?? 6);
test(`${RUNS} random lines of 200 steps: who stays keeps the order, a lead puts no other project back, no places lead round, and who makes way is next`, () => {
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
			assertNoCircle(w);
			const run = holder();
			if (run && by.get(run.id)?.c) { w.gone.add(by.get(run.id)!.c!.pid); w.wall.advance(KEEP_MS); }
		}
	}
	for (const k of ["join", "take", "end", "yield", "drop", "order", "lead", "attach", "expire"]) assert.ok((sum[k] ?? 0) >= RUNS / 4, `too few of ${k}: ${JSON.stringify(sum)}`);
});
