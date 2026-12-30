import assert from "node:assert/strict";
import { test } from "node:test";
import { clock } from "../src/capacity.ts";
import { askYield, attach, drop, pause, resume, suggest } from "../src/lineops.ts";
import { ANSWER_MS, KEEP_MS } from "../src/lines.ts";
import { createLineWatch, type LiveSession } from "../src/server/linewatch.ts";
import { HOUR, LINE, MIN, taker, world } from "./line-world.ts";

// What the sb server says about the lines, to whom, and when it says nothing (src/server/linewatch.ts), on the clock of line-world.ts.

function server(over: { unreachable?: Set<string>; noTower?: { on: boolean }; telling?(to: string): void } = {}) {
	const w = world(), said: string[] = [], tower: string[] = [], heads: string[] = [], live = new Map<string, LiveSession>();
	const make = () => createLineWatch({
		names: () => [LINE], open: () => w.line, now: w.wall.now, log: () => {}, cli: "node sb.mjs", sessions: async () => [...live.values()], head: (s) => (heads.push(s), w.heirs.get(s) ?? s), startOf: async (p) => w.startOf(p), birthOf: w.birthOf, alive: (p) => !w.gone.has(p),
		tell: async (to, text) => (over.telling?.(to), over.unreachable?.has(to) ? false : (said.push(`${to}: ${text}`), true)),
		tellTower: async (ws, text) => (over.noTower?.on ? false : (tower.push(`${ws}: ${text}`), true)),
	});
	let watch = make();
	const take = (list: string[]) => list.splice(0);
	return {
		...w, live, heads, take: () => take(said), tower: () => take(tower), reading: () => watch.reading(), restart: () => { watch = make(); },
		here: (name: string) => { const s = w.session(name); live.set(name, { id: name, pid: s.pid, name, workspace: `w-${name}` }); return s; },
		/** Time as the server and the waiting commands see it: a look every 5 s, or as often as given. */
		async run(ms: number, looks: (() => unknown)[] = [], every = 5000) { for (let left = ms; left > 0; left -= every) { w.wall.advance(Math.min(left, every)); for (const look of looks) look(); await watch.tick(); } },
	};
}

test("the server wakes the session whose turn it is within 5 s, once, and nobody for progress; a restarted server says nothing twice", async () => {
	const w = server(), a = w.here("A"), b = w.here("B"), run = w.command("gate").ticket.try().turn!, id = a.join("uat");
	b.join("smoke");
	await w.run(10 * MIN, [() => run.beat()]);
	assert.deepEqual([w.take(), w.tower()], [[], []], "waiting is no news");
	run.end("done", 10 * MIN);
	await w.run(5000);
	const [said, ...more] = w.take();
	assert.deepEqual(more, []);
	assert.match(said!, new RegExp(`^A: sb: your turn on box2 is here: «uat», 10–20 min, cap 30 min\\. Take it within 5 minutes with \`node sb\\.mjs turn start ${id}\`, and pass it on with \`node sb\\.mjs turn end ${id}\``));
	w.restart();
	await w.run(MIN);
	a.start();
	await w.run(25 * MIN);
	assert.deepEqual([w.take(), w.tower()], [[], []]);
	a.end();
	await w.run(5000);
	assert.match(w.take().join("\n"), /^B: sb: your turn on box2 is here: «smoke»/);
	assert.deepEqual(w.reading()!.map((r) => r.look.holders[0]!.entry!.what), ["smoke"], "one reading for all who show the lines");
});

test("a missed offer goes on; the second one says so, and the session is told once when the entry left the line", async () => {
	const w = server(), a = w.here("A");
	a.join("uat");
	const looks = ["b", "c", "d"].map((x) => taker(w.command(x).ticket)), see = looks.map((x) => x.look);
	await w.run(ANSWER_MS + 10_000, see);
	assert.equal(w.take().length, 1);
	assert.ok(looks[0]!.got.turn);
	looks[0]!.got.turn!.end("done");
	await w.run(5000, see);
	assert.match(w.take().join("\n"), /this is the second offer, and after another miss the entry leaves the line/);
	await w.run(ANSWER_MS + 10_000, see);
	assert.match(w.take().join("\n"), /^A: sb: «uat» left the line box2: its turn came twice and nobody started it\. Join again when the work is ready: `node sb\.mjs turn join --line box2 …`\.$/);
	await w.run(KEEP_MS, see);
	assert.deepEqual([w.take(), w.tower()], [[], []]);
});

test("a session that cannot be reached is tried again, and its miss counts, since the server did try; a server that was down costs nobody a miss", async () => {
	const unreachable = new Set(["A"]), w = server({ unreachable }), a = w.here("A"), id = a.join("uat");
	await w.run(20_000);
	unreachable.clear();
	await w.run(30_000);
	assert.equal(w.take().length, 1, "at the next try");
	unreachable.add("B");
	a.start(); a.end();
	const second = w.here("B").join("smoke"), next = taker(w.command("next").ticket);
	await w.run(ANSWER_MS + 10_000, [next.look]);
	assert.equal(w.entry(second)!.misses, 1);
	next.got.turn!.end("done");
	assert.equal(w.entry(id), undefined);
	const down = server(), c = down.here("C").join("uat"), other = taker(down.command("other").ticket);
	down.pass(ANSWER_MS + MIN, other.look);
	assert.ok(other.got.turn, "the baton passes without a server");
	assert.equal(down.entry(c)!.misses, undefined);
});

test("a joined holder is asked at its cap; without end or extend in 5 minutes the tower of its workspace is woken once, with the holder, the time over and who waits; the turn stays", async () => {
	const w = server(), a = w.here("A"), id = a.join("uat"), next = taker(w.command("next").ticket);
	a.start();
	await w.run(30 * MIN + 5000, [next.look]);
	assert.match(w.take().at(-1)!, new RegExp(`^A: sb: «uat» has had the turn on box2 for 30 min, and its cap is 30 min\\. Pass it on with \`node sb\\.mjs turn end ${id}\`, or take up to 15 min more, once, with \`node sb\\.mjs turn extend ${id} --by <time>\``));
	assert.deepEqual(w.tower(), []);
	a.extend(15 * MIN);
	await w.run(15 * MIN, [next.look]);
	assert.match(w.take().at(-1)!, /for 45 min, and its cap is 45 min\. Pass it on with `[^`]+`\. Without either/, "asked again at the new cap, with no second extension offered");
	await w.run(ANSWER_MS + 5000, [next.look]);
	const told = w.tower().filter((x) => /over its cap/.test(x));
	assert.equal(told.length, 1);
	assert.match(told[0]!, new RegExp(`^w-A: Resource line box2: «uat» \\(${id}\\) of A \\(session A\\) has had its turn for 50 min, 5 min over its cap, and did not answer sb's question 5 min ago\\. Waiting: «next»`));
	await w.run(5 * HOUR, [next.look]);
	assert.deepEqual([w.take(), w.tower().filter((x) => /over its cap/.test(x)), next.got.turn], [[], [], undefined]);
});

test("the tower is asked about a pause without an end every 30 minutes, about one with an end never, and stays asleep while no tower takes the word", async () => {
	const noTower = { on: false }, w = server({ noTower }), a = w.here("A");
	a.join("uat");
	w.change((t) => pause(t, LINE, { why: "the disk is full", at: w.wall.now(), by: "w-main" }));
	await w.run(29 * MIN);
	assert.deepEqual([w.take(), w.tower()], [[], []]);
	await w.run(2 * MIN);
	assert.match(w.tower().join("\n"), /^w-main: Resource line box2 is paused without an end for 30 min: the disk is full\. Waiting: «uat»[^\n]*$/);
	noTower.on = true;
	await w.run(31 * MIN);
	noTower.on = false;
	await w.run(MIN);
	assert.equal(w.tower().length, 1, "told once somebody takes it");
	w.change((t) => pause(t, LINE, { why: "x", at: w.wall.now(), until: w.wall.now() + 3 * HOUR }));
	await w.run(2 * HOUR);
	assert.deepEqual([w.take(), w.tower()], [[], []]);
	w.change((t) => resume(t, LINE));
	await w.run(5000);
	assert.equal(w.take().length, 1);
});

test("the tower is woken once for an entry that waited twice its first forecast; not for a sleep, a pause, or one that is passed over", async () => {
	const w = server(), hold = taker(w.command("hold").ticket), late = w.command("late"), look = taker(late.ticket), after = taker(w.command("after", { after: { at: w.wall.now() + 20 * HOUR } }).ticket), looks = [hold.look, look.look, after.look];
	hold.look();
	hold.got.turn!.starts({ pid: 7 });
	const c = w.here("C"), carried = c.join("carried");
	await w.run(MIN, looks);
	c.attach(carried, late.id);
	await w.run(37 * MIN, looks);
	w.take();
	assert.deepEqual(w.tower(), []);
	w.wall.advance(9 * HOUR);
	await w.run(MIN, looks);
	assert.deepEqual(w.tower(), [], "the computer slept");
	await w.run(5 * MIN, looks);
	const told = w.tower();
	assert.equal(told.length, 1);
	assert.match(told[0]!, /: Resource line box2: «late» \([0-9a-f]+\) of s-late \(session s-late\) has waited 9 h 4\d min, over twice the forecast\. Now: «hold»/);
	await w.run(HOUR, looks);
	assert.deepEqual([w.tower(), w.take()], [[], []]);
});

test("the tower's asks and the end of a carried run reach the sessions they are about, each once", async () => {
	const w = server(), a = w.here("A"), b = w.here("B"), hold = w.here("H"), held = hold.join("hold");
	hold.start();
	const one = a.join("gate a"), two = b.join("gate b");
	w.change((t) => suggest(t, LINE, [two, one], "both gate MP-1"));
	w.change((t) => askYield(t, LINE, undefined, "ws02 is down", w.wall.now()));
	await w.run(10_000);
	assert.deepEqual(w.take().map((x) => /^(\w: sb: the tower (?:suggests one run|asks «hold» \([0-9a-f]+\)))/.exec(x)?.[1]).sort(), ["A: sb: the tower suggests one run", "B: sb: the tower suggests one run", `H: sb: the tower asks «hold» (${held})`]);
	w.change((t) => attach(t, LINE, a.by, one, two, w.wall.now()));
	await w.run(5000);
	assert.match(w.take().join("\n"), /^B: sb: «gate a» of A \([0-9a-f]+\) now counts on your «gate b»[^\n]*$/);
	hold.end();
	await w.run(5000);
	b.start();
	b.end("failed");
	await w.run(5000);
	assert.match(w.take().filter((x) => x.startsWith("A")).join("\n"), /^A: sb: The run of «gate b», which was to carry your «gate a» on box2, did not end done \(failed\): «gate a» is back in its old place for a run of its own\. `node sb\.mjs turn end [0-9a-f]+` drops it\.\nyour turn on box2 is here: «gate a»/, "one message for both");
	w.change((t) => drop(t, LINE, one, "not needed", w.wall.now()));
	await w.run(5000);
	assert.match(w.take().join("\n"), /^A: sb: the tower took «gate a» \([0-9a-f]+\) off the line box2: not needed\.$/);
});

test("the session of an attached turn run hears how the carrying run ended, though that process is gone; a joined entry whose pi is gone tells nobody", async () => {
	const w = server(), b = w.here("B"), hold = taker(w.command("hold").ticket), carrier = b.join("gate b"), one = w.command("one"), two = w.command("two"), c = w.here("C"), lost = c.join("lost");
	hold.look();
	for (const x of [one, two]) { w.change((t) => attach(t, LINE, { session: `s-${x === one ? "one" : "two"}`, pid: x.pid, owns: () => true }, x.id, carrier, w.wall.now())); assert.ok(x.ticket.try().over); w.gone.add(x.pid); }
	b.agree("gate b", one.id);
	hold.got.turn!.end("done");
	b.start();
	await w.run(HOUR);
	w.take();
	w.gone.add(c.pid);
	w.change((t) => { const at = t.find(lost)!; t.put({ ...at.entry, news: "x" }); });
	b.end("done");
	await w.run(MIN);
	const said = w.take();
	assert.deepEqual(said.map((x) => x.slice(0, 5)).sort(), ["s-one", "s-two"]);
	assert.match(said.join("\n"), /s-one: sb: «gate b» ended done on box2, and its run carried your «one» too/);
	assert.match(said.join("\n"), /s-two: sb: The run of «gate b», [^]* never said that it did your work too: «two» is back in its old place[^]*same --key within 15 minutes/);
});

test("a carrier whose program runs by now is not told to stop it: the word is dropped, also when the turn came while others were told; a word to a running program still goes out", async () => {
	const w = server(), a = w.here("A"), hold = taker(w.command("hold").ticket), carrier = w.command("gate b"), run = taker(carrier.ticket), one = a.join("gate a");
	hold.look();
	a.attach(one, carrier.id);
	assert.match(w.entry(carrier.id)!.news!, /If you do its work too, and only while it still waits \(`cli\.mjs turn list`\), stop its monitor and start turn run again, [^\n]* --carries [0-9a-f]+\. Once it runs, leave it alone\. No answer/);
	hold.got.turn!.end("done");
	await w.run(5000, [run.look]);
	assert.ok(run.got.turn);
	assert.deepEqual([w.take(), w.entry(carrier.id)!.news], [[], undefined]);
	w.change((t) => askYield(t, LINE, undefined, "ws02 is down", w.wall.now()));
	await w.run(5000, [run.look]);
	assert.match(w.take().join("\n"), /^s-gate b: sb: the tower asks «gate b»/);
	let telling = (_to: string) => {};
	const m = server({ telling: (to) => telling(to) }), x = m.here("X").join("x", { after: { at: m.wall.now() + HOUR } }), first = m.command("first").ticket.try().turn!, late = m.command("late");
	m.change((t) => suggest(t, LINE, [late.id, x], "both gate MP-1"));
	telling = (to) => { if (to === "X") { first.end("done"); assert.ok(late.ticket.try().turn); } };
	await m.run(5000);
	assert.deepEqual(m.take().map((s) => s.slice(0, 2)), ["X:"]);
});

test("an entry whose session could not be told that its work was not done stays for the word, and its 15 minutes count from then, awake; a day without an answer ends it", async () => {
	for (const how of ["back", "never"] as const) {
		const unreachable = new Set(["s-one"]), w = server({ unreachable }), b = w.here("B"), carrier = b.join("gate b"), one = w.command("one");
		w.change((t) => attach(t, LINE, { session: "s-one", pid: one.pid, owns: () => true }, one.id, carrier, w.wall.now()));
		assert.ok(one.ticket.try().over);
		w.gone.add(one.pid);
		b.start();
		b.end("done");
		await w.run(how === "back" ? HOUR : 23 * HOUR, [], MIN);
		assert.deepEqual(w.seen(), ["kept one"]);
		if (how === "never") { await w.run(2 * HOUR, [], MIN); w.change(() => {}); assert.deepEqual([w.seen(), w.entry(one.id)], [[], undefined]); continue; }
		w.wall.advance(30 * HOUR);
		await w.run(10_000);
		assert.deepEqual([w.seen(), w.take().length], [["kept one"], 0], "asleep");
		unreachable.clear();
		await w.run(MIN);
		assert.match(w.take().join("\n"), /^s-one: sb: The run of «gate b»[^]*same --key within 15 minutes/);
		await w.run(5 * MIN);
		w.wall.advance(HOUR);
		await w.run(8 * MIN);
		assert.deepEqual(w.seen(), ["kept one"], "13 minutes awake");
		await w.run(3 * MIN);
		assert.deepEqual(w.seen(), []);
	}
});

test("the word that an entry left the line is kept a day for a session that cannot be reached, and the hours the computer slept do not count", async () => {
	const unreachable = new Set(["A"]), w = server({ unreachable }), id = w.here("A").join("uat");
	w.change((t) => drop(t, LINE, id, "not needed", w.wall.now()));
	await w.run(20 * HOUR, [], MIN);
	w.wall.advance(60 * HOUR);
	await w.run(2 * HOUR, [], MIN);
	unreachable.clear();
	await w.run(2 * MIN);
	assert.match(w.take().join("\n"), /^A: sb: the tower took «uat»/);
	assert.deepEqual(w.over(), []);
});

test("an entry that stays only for its word holds nobody: after its 15 minutes nothing counts on its run, and what waited for it goes", async () => {
	const unreachable = new Set(["s-gate b"]), w = server({ unreachable }), a = w.here("A"), hold = taker(w.command("hold").ticket), one = a.join("gate a"), carrier = w.command("gate b"), after = w.command("after", { after: { entry: carrier.id } });
	hold.look();
	a.attach(one, carrier.id);
	carrier.ticket.leave();
	w.gone.add(carrier.pid);
	const look = () => void after.ticket.try();
	await w.run(14 * MIN, [hold.look, look]);
	assert.deepEqual(w.seen(), ["held hold", "kept gate b", "carried gate a", "unmet after"]);
	assert.equal(w.line.stands(carrier.id), true, "for an entry on another line");
	await w.run(2 * MIN, [hold.look, look]);
	assert.deepEqual(w.seen(), ["held hold", "gate a", "kept gate b", "after"]);
	assert.equal(w.line.stands(carrier.id), false);
});

test("the hours a computer slept count for no joined turn: not against its cap, not as its actual time, not as a missed offer", async () => {
	const w = server(), a = w.here("A"), b = w.here("B");
	a.join("uat");
	a.start();
	await w.run(5 * MIN);
	w.take();
	w.wall.advance(8 * HOUR);
	await w.run(24 * MIN);
	assert.deepEqual([w.take(), w.tower()], [[], []]);
	await w.run(MIN + 5000);
	assert.match(w.take().join("\n"), /^A: sb: «uat» has had the turn on box2 for 30 min/);
	await w.run(MIN);
	w.wall.advance(8 * HOUR);
	await w.run(3 * MIN);
	assert.deepEqual(w.tower(), [], "asked 4 minutes ago, awake");
	const next = b.join("smoke"), other = taker(w.command("other").ticket);
	assert.match(a.end(), /^box2 passed on after 34 min/);
	await w.run(MIN, [other.look]);
	assert.equal(w.take().length, 1);
	w.wall.advance(8 * HOUR);
	await w.run(2 * MIN, [other.look]);
	assert.deepEqual([w.seen(), w.entry(next)!.misses], [["offered smoke", "other"], undefined]);
	assert.equal(b.start(), true);
	const unreachable = new Set(["C"]), u = server({ unreachable }), c = u.here("C").join("uat"), then = taker(u.command("then").ticket);
	await u.run(3 * MIN, [then.look]);
	unreachable.clear();
	await u.run(MIN, [then.look]);
	assert.equal(u.take().length, 1);
	u.wall.advance(8 * HOUR);
	await u.run(3 * MIN, [then.look]);
	assert.equal(u.entry(c)!.state, "offered", "5 minutes from when it was told, awake");
});

test("a cap question that could not be delivered is asked again; after 5 minutes of that the tower hears that the session cannot be reached, not that it did not answer", async () => {
	const unreachable = new Set<string>(), w = server({ unreachable }), a = w.here("A");
	a.join("uat");
	a.start();
	await w.run(29 * MIN);
	unreachable.add("A");
	await w.run(2 * MIN);
	unreachable.clear();
	await w.run(MIN);
	assert.match(w.take().join("\n"), /^A: sb: «uat» has had the turn on box2 for 3[12] min[^\n]*$/);
	await w.run(4 * MIN - 30_000);
	assert.deepEqual(w.tower(), []);
	a.extend(15 * MIN);
	unreachable.add("A");
	await w.run(14 * MIN);
	assert.deepEqual([w.take(), w.tower()], [[], []]);
	await w.run(HOUR);
	assert.match(w.tower().join("\n"), /^w-A: Resource line box2: «uat» [^\n]* over its cap, and sb cannot reach its session\. [^\n]*$/);
	unreachable.clear();
	await w.run(HOUR);
	assert.deepEqual([w.take().length, w.tower()], [1, []], "asked when it can be, and the tower knows already");
});

test("a joined entry whose pi is gone is looked up once a look, however many sessions live; so is one the tower hears of", async () => {
	const w = server(), a = w.here("A");
	for (let i = 0; i < 40; i++) w.here(`x${i}`);
	a.join("uat");
	a.start();
	w.gone.add(a.pid);
	await w.run(5000);
	w.heads.length = 0;
	await w.run(5000);
	assert.deepEqual(w.heads, ["A"]);
});

test("a holder whose pi went on to another session, or whose pid is another process's now, has its turn for 15 minutes more, as after a session that is gone; coming back in time keeps it", async () => {
	for (const how of ["/new", "reused"] as const) {
		const w = server(), a = w.here("A"), next = taker(w.command("next").ticket);
		next.got.turn = undefined;
		next.look();
		next.got.turn!.end("done");
		const id = a.join("uat"), after = taker(w.command("after").ticket);
		a.start();
		await w.run(HOUR, [after.look]);
		assert.deepEqual(w.seen(), ["held uat", "after"], how);
		if (how === "/new") { w.live.delete("A"); w.live.set("A9", { id: "A9", pid: a.pid }); }
		else { w.live.delete("A"); w.starts.set(a.pid, "later"); }
		await w.run(10 * MIN, [after.look]);
		if (how === "/new") {
			w.live.clear();
			w.live.set("A", { id: "A", pid: a.pid }); // resumed in the same pi
			await w.run(HOUR, [after.look]);
			assert.deepEqual(w.seen(), ["held uat", "after"]);
			w.live.delete("A");
			w.live.set("A9", { id: "A9", pid: a.pid });
			await w.run(10 * MIN, [after.look]);
		}
		assert.equal(after.got.turn, undefined);
		await w.run(6 * MIN, [after.look]);
		assert.ok(after.got.turn, how);
		assert.equal(w.entry(id), undefined);
	}
});

test("an offer to a session that went on goes to the next at once, and its place stands 15 minutes", async () => {
	const w = server(), a = w.here("A"), id = a.join("uat"), next = taker(w.command("next").ticket);
	await w.run(5000, [next.look]);
	assert.equal(w.take().length, 1);
	w.live.set("A", { id: "A9", pid: a.pid });
	await w.run(15_000, [next.look]);
	assert.ok(next.got.turn);
	assert.deepEqual([w.seen(), w.entry(id)!.misses], [["held next", "kept uat"], undefined]);
});

test("a pause does not count as waiting: the tower is not woken for an entry when its own long pause ends, nor for one that missed its turn", async () => {
	const w = server(), a = w.here("A"), hold = taker(w.command("hold").ticket), late = taker(w.command("late").ticket), looks = [hold.look, late.look];
	hold.look();
	hold.got.turn!.starts({ pid: 7 });
	await w.run(5 * MIN, looks);
	w.change((t) => pause(t, LINE, { why: "x", at: w.wall.now(), until: w.wall.now() + 2 * HOUR }));
	await w.run(2 * HOUR + 10 * MIN, looks);
	assert.deepEqual(w.tower(), []);
	await w.run(2 * HOUR, looks);
	assert.equal(w.tower().length, 1, "but for one that waits on after it");
	const m = server(), id = m.here("A").join("uat"), other = taker(m.command("other").ticket);
	await m.run(ANSWER_MS + MIN, [other.look]);
	assert.equal(m.entry(id)!.misses, 1);
	await m.run(HOUR, [other.look]);
	assert.deepEqual(m.tower(), [], "it was offered its turn");
	void a;
});

test("a waiting turn run hears of its end itself; its session is told only when that process is gone", async () => {
	const w = server(), hold = taker(w.command("hold").ticket), run = w.command("gate");
	hold.look();
	w.change((t) => drop(t, LINE, run.id, "the branch is gone", w.wall.now()));
	await w.run(10_000, [hold.look]);
	assert.deepEqual(w.take(), []);
	assert.match(run.ticket.try().over!.news!, /the branch is gone/);
	const lost = w.command("smoke");
	w.change((t) => drop(t, LINE, lost.id, "the branch is gone", w.wall.now()));
	w.gone.add(lost.pid);
	await w.run(10_000, [hold.look]);
	assert.equal(w.take().length, 1);
});

test("a session that came back in another process, and the successor of one that handed over, have the entries again without a call of theirs; the wake goes to the successor", async () => {
	const w = server(), hold = taker(w.command("hold").ticket), a = w.here("A"), b = w.here("B"), one = a.join("uat"), two = b.join("smoke");
	hold.look();
	w.gone.add(a.pid);
	w.gone.add(b.pid);
	await w.run(5 * MIN, [hold.look]);
	assert.deepEqual(w.seen(), ["held hold", "kept uat", "kept smoke"], "still in the broker's list with the old process");
	const again = w.session("A"), heir = w.session("B2");
	w.live.set("A", { id: "A", pid: again.pid, name: "A" });
	w.live.delete("B");
	w.live.set("B2", { id: "B2", pid: heir.pid, name: "B two" });
	w.heirs.set("B", "B2");
	await w.run(HOUR, [hold.look]);
	assert.deepEqual(w.seen(), ["held hold", "uat", "smoke"]);
	assert.deepEqual([w.entry(one)!.pid, w.entry(two)!.session, w.entry(two)!.name], [again.pid, "B2", "B two"]);
	const early = w.here("C"), third = early.join("third");
	w.heirs.set("C", "C2"); // handed over, and its pane is still open
	hold.got.turn!.end("done");
	for (const s of [again, heir]) { await w.run(5000); s.start(); s.end(); }
	await w.run(5000);
	assert.match(w.take().at(-1)!, new RegExp(`^C2: sb: your turn on box2 is here: «third».*turn start ${third}`));
});

test("a booking: the session that waits for it hears why once, also across a restart; the booked one is woken at its time, and nobody is told of a wait over twice the forecast for the gap", async () => {
	const w = server(), a = w.here("A"), duty = w.here("duty"), at = w.wall.now() + 40 * MIN, run = w.command("gate", { cap: 90 * MIN }).ticket.try().turn!;
	const id = a.join("uat"), release = duty.join("release", { booked: at, after: { at }, cap: 65 * MIN });
	await w.run(9 * MIN, [() => run.beat()]);
	assert.deepEqual(w.take(), []);
	await w.run(2 * MIN, [() => run.beat()]);
	const [why, ...more] = w.take();
	assert.deepEqual(more, []);
	assert.match(why!, new RegExp(`^A: sb: «uat» \\(${id}\\) waits until «release» of duty \\(${release}\\) is done, which has booked box2 for `));
	run.end("done", 11 * MIN);
	w.restart();
	await w.run(28 * MIN);
	assert.deepEqual([w.take(), w.seen()], [[], ["uat", "unmet release"]], "the line stands free, and nobody is woken for it");
	await w.run(2 * MIN);
	assert.match(w.take().join("\n"), new RegExp(`^duty: sb: your turn on box2 is here: «release».*turn start ${release}`));
	duty.start(release);
	await w.run(30 * MIN);
	duty.end("done", release);
	await w.run(5000);
	assert.match(w.take().join("\n"), /^A: sb: your turn on box2 is here: «uat»/);
	assert.deepEqual(w.tower(), []);
});

test("the tower is woken once for an entry that one booking after the other keeps back, with the booking named, and once for a booking 5 minutes past its time; the hours asleep do not make one late (review F004)", async () => {
	const w = server(), duty = w.here("duty"), start = w.wall.now(), long = taker(w.command("long", { cap: 2 * HOUR }).ticket), ids: string[] = [];
	for (let i = 0; i < 4; i++) { const at = start + HOUR + i * 100 * MIN; ids.push(duty.join(`release ${i}`, { booked: at, after: { at }, cap: 90 * MIN })); }
	await w.run(2 * HOUR, [long.look]);
	const first = w.tower();
	assert.deepEqual([first.length, w.entry(ids[0]!)!.misses], [0, undefined], "its forecast counted the bookings it knew");
	duty.start(ids[0]);
	for (let i = 4; i < 12; i++) { const at = start + HOUR + i * 100 * MIN; ids.push(duty.join(`release ${i}`, { booked: at, after: { at }, cap: 90 * MIN })); }
	for (let i = 0; i < 12; i++) { const at = start + HOUR + (i + 1) * 100 * MIN; duty.end("done", ids[i]); while (w.wall.now() < at + MIN && i < 11) await w.run(30_000, [long.look], 30_000); if (i < 11) assert.ok(duty.start(ids[i + 1]), `${i + 1}`); }
	const told = w.tower().filter((x) => x.includes("«long»"));
	assert.equal(told.length, 1);
	assert.match(told[0]!, /: Resource line box2: «long» \([0-9a-f]+\) of s-long \(session s-long\) has waited \d+ h[^,]*, over twice the forecast\. Now: [^.]*\. Kept back for a booking: «release \d+» \([0-9a-f]+\) of duty \(session duty\) at /);

	const v = server(), at = v.wall.now() + HOUR, run = taker(v.command("run", { cap: 3 * HOUR }).ticket);
	run.look();
	run.got.turn!.starts({ pid: 7 });
	const release = v.here("duty").join("release", { booked: at, after: { at } });
	await v.run(20 * MIN, [run.look]);
	v.wall.advance(20 * MIN);
	await v.run(24 * MIN, [run.look]);
	assert.deepEqual(v.tower(), []);
	await v.run(2 * MIN, [run.look]);
	assert.match(v.tower().join("\n"), new RegExp(`^w-duty: Resource line box2: «release» \\(${release}\\) of duty \\(session duty\\) has booked ${clock(at, v.wall.now())} and still waits\\. Now: «run»[^\n]*$`));
	await v.run(HOUR, [run.look]);
	assert.deepEqual(v.tower(), []);

	const s = server(), then = s.wall.now() + HOUR, held = taker(s.command("run", { cap: 3 * HOUR }).ticket);
	held.look();
	held.got.turn!.starts({ pid: 7 });
	s.here("duty").join("release", { booked: then, after: { at: then } });
	await s.run(MIN, [held.look]);
	s.wall.advance(5 * HOUR);
	await s.run(4 * MIN, [held.look]);
	assert.deepEqual(s.tower(), [], "slept over: 5 minutes from the wake");
	await s.run(2 * MIN, [held.look]);
	assert.equal(s.tower().length, 1);
});

test("a word that a running turn has for its session, that its cap comes near, goes out once", async () => {
	const w = server(), run = w.command("gate").ticket.try().turn!;
	run.starts({ pid: 1 });
	assert.equal(run.say("«gate» reaches its cap in 5 min"), "ok");
	await w.run(MIN, [() => run.beat()]);
	assert.deepEqual(w.take(), ["s-gate: sb: «gate» reaches its cap in 5 min"]);
	assert.equal(run.end("done", MIN), true);
});

test("a holder whose pi's start time text stepped with the clock keeps its turn while pi-intercom does not list it; a pid of another birth does not, and a birth that an older version copied to another pid says nothing", async () => {
	for (const how of ["stepped", "reused", "copied"] as const) {
		const w = server();
		w.births.set(4000, "b:1");
		const a = w.session("A", 4000), id = a.join("uat");
		a.start();
		if (how === "copied") w.change((t) => { const at = t.find(id)!; t.put({ ...at.entry, pid: 4001, started: "start" }, at.k); }); // `adopted` of 0.188.x keeps the fields that it does not know
		else w.starts.set(4000, "stepped");
		if (how === "reused") w.births.set(4000, "b:9");
		w.births.set(4001, "b:2");
		await w.run(MIN);
		assert.equal(w.entry(id)!.left === undefined, how !== "reused", how);
		assert.equal(w.entry(id)!.started, "start");
	}
});
test("an entry that another pi has now carries that one's birth", async () => {
	const w = server();
	w.births.set(4000, "b:1");
	const id = w.session("A", 4000).join("uat");
	w.gone.add(4000);
	w.live.set("A", { id: "A", pid: 4100 });
	w.births.set(4100, "b:2");
	await w.run(MIN);
	assert.deepEqual([w.entry(id)!.pid, w.entry(id)!.born], [4100, "4100/b:2"]);
	const other = w.session("A", 4200); // an older pi, which knows no birth
	other.adopt();
	assert.deepEqual([w.entry(id)!.pid, w.entry(id)!.born], [4200, undefined]);
	w.births.set(4300, "b:3");
	assert.equal(w.session("A", 4300).join("uat"), id);
	assert.equal(w.entry(id)!.born, "4300/b:3");
});
