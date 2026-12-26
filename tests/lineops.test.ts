import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join as path } from "node:path";
import { test } from "node:test";
import { adopted, askClosed, askYield, attach, cap, drop, join, order, pairsOf, pause, placeText, resume, start, suggest } from "../src/lineops.ts";
import { ANSWER_MS, able, type Entry, KEEP_MS, type Ticket, type Turn, WORD_MS } from "../src/lines.ts";
import { lineText } from "../src/linetext.ts";
import { resourcesOf } from "../src/server/logbook.ts";
import { HOUR, LINE, MIN, taker, world } from "./line-world.ts";

// Work that is not one command in a line, and what the tower does with a line (docs/specs/2026-12-23-baton.md, stage 2; src/lines.ts, src/lineops.ts): the clock and the pids are this test's own.

test("a joined entry is offered its turn by whoever looks, a waiting command with no server too; nobody runs beside the offer, and start takes it", () => {
	const w = world(), a = w.session("A"), run = w.command("gate").ticket.try().turn!, id = a.join("uat");
	assert.deepEqual(w.seen(), ["held gate", "uat"]);
	assert.equal(a.start(), false, "not its turn yet");
	const next = w.command("next");
	run.end("done", 5 * MIN);
	assert.equal(next.ticket.try().turn, undefined, "the command's look offers the turn to the entry before it");
	assert.deepEqual(w.seen(), ["offered uat", "next"]);
	assert.equal(next.ticket.try().turn, undefined);
	assert.equal(a.start(), true);
	assert.deepEqual([w.seen(), w.entry(id)!.startedAt], [["held uat", "next"], w.wall.now()]);
	w.pass(12 * MIN, () => next.ticket.try());
	assert.match(a.end(), /^box2 passed on after 12 min; you had said 10–20 min$/);
	assert.deepEqual(w.line.past().map((r) => [r.what, r.end, r.ms]), [["gate", "done", 5 * MIN], ["uat", "done", 12 * MIN]]);
	assert.ok(next.ticket.try().turn);
});

test("not started within 5 minutes: the next one goes and the entry stands right behind it; after a second miss it leaves the line and its session is told; misses while no server could tell it do not count", () => {
	const w = world(), a = w.session("A"), id = a.join("uat"), b = taker(w.command("b").ticket), c = taker(w.command("c").ticket), d = taker(w.command("d").ticket), looks = [b.look, c.look, d.look];
	assert.deepEqual(w.seen(), ["offered uat", "b", "c", "d"]);
	w.told(id);
	w.pass(ANSWER_MS - 30_000, ...looks);
	assert.equal(b.got.turn, undefined);
	w.pass(30_000, ...looks);
	assert.deepEqual(w.seen(), ["held b", "uat", "c", "d"], "right behind the one that went");
	b.got.turn!.end("done");
	w.pass(30_000, ...looks);
	assert.deepEqual(w.seen(), ["offered uat", "c", "d"]);
	w.pass(ANSWER_MS, ...looks);
	assert.deepEqual([w.seen(), w.entry(id)!.misses], [["held c", "uat", "d"], 1], "nobody told it this time");
	c.got.turn!.end("done");
	w.pass(30_000, ...looks);
	w.told(id);
	w.pass(ANSWER_MS, ...looks);
	assert.deepEqual(w.seen(), ["held d"]);
	assert.deepEqual(w.over().map(([what, end]) => [what, end]), [["uat", "dropped"]]);
	assert.match(String(w.over()[0]![2]), /«uat» left the line box2: its turn came twice and nobody started it/);
	w.pass(KEEP_MS + MIN, d.look);
	assert.equal(w.over().length, 1);
	w.pass(WORD_MS, d.look);
	assert.equal(w.line.see().due, true, "for whoever looks next");
	w.change(() => {});
	assert.deepEqual([w.over(), readdirSync(path(w.root, LINE, "wait"))], [[], []], "a word nobody could send goes after a day");
});

test("an offer nobody else could use stands as long as it takes; one missed by two entries in turn goes back and forth, not to the first for ever", () => {
	const w = world(), a = w.session("A"), b = w.session("B"), first = a.join("a");
	w.told(first);
	w.pass(HOUR);
	assert.deepEqual(w.seen(), ["offered a lapsed"]);
	const second = b.join("b");
	assert.deepEqual(w.seen(), ["offered b", "a"], "it was asked an hour ago, and somebody is ready now");
	w.told(second);
	w.pass(ANSWER_MS);
	w.change(() => {});
	assert.deepEqual(w.seen(), ["offered a", "b"]);
	assert.equal(a.start(), true);
});

test("a started turn never passes by itself while its session lives, however long it is over its cap; a session that is gone keeps it 15 minutes", () => {
	const w = world(), a = w.session("A"), id = a.join("uat"), next = taker(w.command("next").ticket);
	a.start();
	w.pass(10 * HOUR, next.look);
	assert.deepEqual([w.seen(), next.got.turn], [["held uat", "next"], undefined]);
	w.gone.add(a.pid);
	w.pass(KEEP_MS, next.look);
	assert.equal(next.got.turn, undefined, "counted from when it was found gone");
	w.pass(MIN, next.look);
	assert.ok(next.got.turn);
	assert.deepEqual(w.line.past().map((r) => [r.id, r.end]), [[id, "dead"]]);
});

test("a resumed subagent has the entry of its earlier run: another run id, the same conversation, and the pi the server put it in; a sibling that shares the conversation's id has not", () => {
	const w = world(), first = w.session("run-1"), id = first.join("pictures", { to: "chat" });
	w.gone.add(first.pid);
	const again = w.session("run-2"), sibling = w.session("run-3");
	again.by.to = sibling.by.to = "chat";
	assert.throws(() => again.start(id), /another session's/, "before the server moved the entry nothing says that it is this pi's");
	w.change((t) => t.put(adopted(t.find(id)!.entry, { session: "run-1", pid: again.pid, started: "start", to: "chat" }), t.find(id)!.k)); // linewatch.ts, when the resumed pi connects
	assert.throws(() => sibling.start(id), /another session's/);
	assert.equal(again.start(id), true);
	assert.equal(w.entry(id)!.session, "run-2");
	assert.match(again.end(), /passed on/);
});

test("/reload changes nothing; a revived session and a successor have the entry again, in the line and with the turn", () => {
	const w = world(), a = w.session("A"), b = w.session("B"), held = a.join("uat"), waiting = b.join("smoke");
	a.start();
	w.pass(KEEP_MS + 5 * MIN); // /reload keeps the pi process
	assert.deepEqual(w.seen(), ["held uat", "smoke"]);
	const next = taker(w.command("next").ticket);
	for (const pid of [a.pid, b.pid]) w.gone.add(pid);
	w.pass(10 * MIN, next.look);
	assert.deepEqual(w.seen(), ["held uat", "kept smoke", "next"]);
	const revived = w.session("A"), successor = w.session("B2");
	w.heirs.set("B", "B2");
	assert.deepEqual([revived.adopt(), successor.adopt()], [1, 1]);
	w.pass(HOUR, next.look);
	assert.deepEqual(w.seen(), ["held uat", "smoke", "next"]);
	assert.deepEqual([w.entry(held)!.pid, w.entry(waiting)!.session], [revived.pid, "B2"]);
	assert.match(revived.end(), /passed on/);
	assert.equal(successor.start(), true, "without naming it");
	assert.throws(() => b.end("done", waiting), /smoke|another session's/, "the one that handed over holds it no more");
});

test("a command's kept place is the successor's too", () => {
	const w = world(), hold = w.command("hold").ticket.try().turn!, a = w.command("gate", { session: "A", key: "gate" });
	w.command("later");
	a.ticket.leave();
	w.gone.add(a.pid);
	w.heirs.set("A", "A2");
	const again = w.command("gate again", { session: "A2", key: "gate" });
	assert.deepEqual([again.ticket.back, again.id, w.seen()], [true, a.id, ["held hold", "gate again", "later"]]);
	hold.end("done");
});

test("extend works once, up to half the cap; end before the start leaves the line; a call names its entry when there are two, and only its own", () => {
	const w = world(), a = w.session("A"), b = w.session("B"), id = a.join("uat");
	assert.throws(() => a.extend(5 * MIN), /has not started/);
	a.start();
	assert.throws(() => a.extend(16 * MIN), /up to half the cap, 15 min/);
	assert.match(a.extend(15 * MIN), /45 min now/);
	assert.throws(() => a.extend(MIN), /was extended by 15 min already/);
	assert.throws(() => b.end("done", id), /another session's \(A\)/);
	const second = a.join("smoke");
	assert.throws(() => a.end(), /you have 2 entries on box2, so name one/);
	assert.match(a.end("done", second), /left the line/);
	assert.throws(() => a.join("uat"), /has the turn on box2 already/);
	assert.match(a.end(), /passed on/);
	assert.throws(() => a.end(), /you have no joined entry on box2/);
	assert.deepEqual([w.seen(), w.line.past().length], [[], 1]);
});

test("joining again with the same key keeps the place and states a new range and cap", () => {
	const w = world(), a = w.session("A"), hold = w.command("hold").ticket.try().turn!, id = a.join("uat", { key: "uat" });
	w.command("later");
	assert.equal(a.join("uat of two", { key: "uat", est: { low: 20 * MIN, high: 40 * MIN }, cap: HOUR }), id);
	assert.deepEqual([w.seen(), w.entry(id)!.cap], [["held hold", "uat of two", "later"], HOUR]);
	hold.end("done");
});

test("a carried entry stands aside, its carrier has the best place of both, and a run that ends done takes both off the line", () => {
	const w = world(), a = w.session("A"), b = w.session("B"), hold = w.command("hold").ticket.try().turn!, early = a.join("gate a"), other = taker(w.command("other").ticket), carrier = b.join("gate b"), waiting = w.command("gate c");
	assert.deepEqual(w.seen(), ["held hold", "gate a", "other", "gate b", "gate c"]);
	a.attach(early, carrier);
	const c = taker(waiting.ticket);
	w.change((t) => attach(t, LINE, { session: "s-gate c", pid: 1, owns: (h) => h === "s-gate c" }, waiting.id, carrier, w.wall.now()));
	assert.deepEqual(w.seen(), ["held hold", "gate b", "carried gate a", "other", "carried gate c"]);
	assert.match(w.entry(carrier)!.news!, new RegExp(`«gate a» of A .* now counts on your «gate b»[^]*«gate c»[^]*If you do its work too, join again with the same --key, a range and cap for all, and --carries ${early},${waiting.id}\\. No answer`));
	b.agree("gate b", early, waiting.id);
	assert.deepEqual(w.seen(), ["held hold", "gate b", "carried gate a", "other", "carried gate c"], "agreeing changes no place");
	c.look();
	assert.equal(c.got.over?.with, carrier, "the turn run ends at its next look, and the entry stays");
	w.gone.add(waiting.pid);
	assert.throws(() => b.attach(carrier, early), /stands aside for/);
	hold.end("done");
	w.pass(30_000, other.look);
	b.start();
	w.pass(20 * MIN, other.look);
	assert.deepEqual(w.seen(), ["held gate b", "carried gate a", "other", "carried gate c"]);
	b.end("done");
	w.pass(30_000, other.look);
	assert.deepEqual(w.seen(), ["held other"]);
	assert.deepEqual(w.over().map(([what, end]) => [what, end]).sort(), [["gate a", "done"], ["gate c", "done"]], "for the server to tell");
});

test("attached work counts as done only when the carrier's session said that its run does it too: a carrier that was never asked, or joined again for reasons of its own, finishes nothing but its own", () => {
	const w = world(), a = w.session("A"), b = w.session("B"), hold = w.command("hold").ticket.try().turn!, one = a.join("gate a"), waits = w.command("gate c"), carrier = b.join("gate b");
	a.attach(one, carrier);
	w.change((t) => attach(t, LINE, { session: "s-gate c", pid: 1, owns: (h) => h === "s-gate c" }, waits.id, carrier, w.wall.now()));
	assert.ok(waits.ticket.try().over);
	w.gone.add(waits.pid);
	assert.equal(b.join("gate b"), carrier, "the same join as before, after a /reload say");
	hold.end("done");
	w.pass(HOUR); // longer than a place is kept
	b.start();
	b.end("done");
	assert.deepEqual([w.seen(), w.over()], [["offered gate a", "kept gate c"], []]);
	assert.match(w.entry(one)!.news!, /The run of «gate b», which was to carry your «gate a» on box2, ended done, but its session never said that it did your work too: «gate a» is back in its old place/);
	assert.match(w.entry(waits.id)!.news!, /Start its turn run again with the same --key within 15 minutes, or it leaves the line/);
	const again = w.command("gate c");
	assert.deepEqual([again.id, again.ticket.back], [waits.id, true]);
});

test("a carrier may agree after its start, before the others attach, and only for those it names", () => {
	const w = world(), a = w.session("A"), b = w.session("B"), carrier = b.join("gate b"), one = a.join("one"), two = a.join("two");
	assert.match(b.agree("gate b", two), /turn start/);
	a.attach(two, carrier);
	assert.equal(w.entry(carrier)!.news, undefined, "it said so already");
	a.attach(one, carrier);
	assert.match(w.entry(carrier)!.news!, new RegExp(`--carries ${two},${one}\\.`));
	b.start();
	assert.throws(() => b.join("gate b"), /has the turn on box2 already/);
	b.agree("gate b", two);
	b.end("done");
	assert.deepEqual([w.seen(), w.over().map(([what, end]) => [what, end])], [["offered one"], [["two", "done"]]]);
});

test("a join says which of the ids it names count, which are not attached to it, and which attached entry it leaves out", () => {
	const w = world(), a = w.session("A"), b = w.session("B"), hold = w.command("hold").ticket.try().turn!, one = a.join("one"), two = a.join("two"), carrier = b.join("gate b");
	a.attach(one, carrier);
	assert.match(b.agree("gate b", one, "deadbeef"), new RegExp(`; when it ends done, that counts for ${one} too; deadbeef is not attached to this entry, and counts only after \`cli\\.mjs turn attach deadbeef --to ${carrier}\`$`));
	const text = b.agree("gate b", two);
	assert.doesNotMatch(text, /that counts for/);
	assert.match(text, new RegExp(`${two} is not attached to this entry[^;]*; ${one} counts on it and is not in its --carries, so it gets a run of its own$`), "it withdrew, and is told");
	hold.end("done");
});

test("a holder that joins again to say whose work it does keeps its cap, its extension, and what was asked and told about it", () => {
	const w = world(), a = w.session("A"), id = a.join("uat");
	a.start();
	w.change((t) => { const at = t.find(id)!; t.put({ ...at.entry, asked: 5, raised: 6 }, at.k); });
	const text = w.change((t) => join(t, LINE, { what: "uat", key: "uat", session: "A", est: { low: 2 * HOUR, high: 4 * HOUR }, cap: 5 * HOUR, tier: "normal", head: "", carries: ["deadbeef"] }, a.by, w.wall.now())).text;
	const e = w.entry(id)!;
	assert.deepEqual([e.cap, e.asked, e.raised, e.carries], [30 * MIN, 5, 6, ["deadbeef"]]);
	assert.match(text, /has the turn on box2: 2–4 h, cap 30 min as before; deadbeef is not attached to this entry, so nothing counts for it$/);
});

test("the line says whether a carrier agreed or was only asked, and one that agreed is not asked again", () => {
	const w = world(), a = w.session("A"), b = w.session("B"), hold = w.command("hold").ticket.try().turn!, one = a.join("one"), two = a.join("two"), carrier = b.join("gate b"), list = () => lineText(w.line.look(), [], w.wall.now(), () => 0), where = (id: string) => w.change((t) => placeText(t.look(), id, w.wall.now()));
	a.attach(one, carrier);
	assert.match(list(), /«one» [^\n]* carried by «gate b», asked/);
	assert.equal(where(one), `it stands aside for ${carrier}, whose session was asked to carry it`);
	b.agree("gate b", one);
	assert.match(list(), /«one» [^\n]* carried by «gate b», agreed/);
	assert.equal(where(one), `it stands aside for ${carrier}, whose session agreed to carry it`);
	assert.equal(w.entry(carrier)!.news, undefined, "said by now");
	a.attach(two, carrier);
	b.agree("gate b", one);
	assert.match(w.entry(carrier)!.news!, new RegExp(`^«two»[^\n]*--carries ${one},${two}\\.[^\n]*$`), "the other one is still a question");
	b.agree("gate b", one, two);
	hold.end("done");
	w.change(() => {});
	assert.doesNotMatch(w.change((t) => start(t, LINE, b.by, carrier, w.wall.now())).text, /counts on/);
	const c = w.command("c"), d = a.join("d");
	a.attach(d, c.id);
	c.ticket.leave();
	assert.equal(w.entry(w.command("c", { carries: [d] }).id)!.news, undefined, "nor a turn run that says it");
});

test("a turn run that has no process any more is dropped with turn end, and the question about its closed todo says so; one that waits is stopped by its monitor", async () => {
	const w = world(), a = w.session("A"), hold = w.command("hold").ticket.try().turn!, carrier = a.join("gate b"), one = w.command("one", { session: "A", todo: "t_1" }), two = w.command("two", { session: "A", todo: "t_1" });
	a.attach(one.id, carrier);
	await askClosed([w.line], new Set(["t_1"]));
	assert.match(w.entry(one.id)!.news!, new RegExp(`Not needed any more\\? \`cli\\.mjs turn end ${one.id}\` drops it\\.`));
	assert.match(w.entry(two.id)!.news!, /Stop its monitor, and it leaves the line/);
	assert.throws(() => a.end("done", two.id), /stop its monitor/);
	assert.match(a.end("done", one.id), /«one» \([0-9a-f]+\) left the line box2/);
	assert.deepEqual(w.seen(), ["held hold", "gate b", "two"]);
	assert.equal(one.ticket.try().over!.end, "dropped", "its process had not looked yet");
	assert.deepEqual([w.seen(), w.over()], [["held hold", "gate b", "two"], []]);
	a.attach(two.id, carrier);
	w.gone.add(two.pid);
	a.end("done", two.id);
	assert.deepEqual([w.seen(), w.over()], [["held hold", "gate b"], []], "nobody is left to tell");
	hold.end("done");
});

test("an attached turn run started again before its old process looked runs once: the old one sees that the entry is another's", () => {
	const w = world(), hold = w.command("hold").ticket.try().turn!, old = w.command("gate a"), carrier = w.command("gate b");
	w.change((t) => attach(t, LINE, { session: "s-gate a", pid: old.pid, owns: () => true }, old.id, carrier.id, w.wall.now()));
	const again = w.command("gate a");
	assert.equal(again.id, old.id);
	hold.end("done");
	const a = old.ticket.try();
	assert.deepEqual([a.turn, a.over?.pid], [undefined, again.pid]);
	const turn = again.ticket.try().turn!;
	assert.ok(turn);
	assert.ok(old.ticket.try().over);
	assert.deepEqual(w.seen(), ["held gate a", "gate b"], "and leaves no entry behind");
	turn.end("done");
});

test("a carrying run that failed, hit its cap or left the line: each carried entry is back in its old place for its own run, and its session is told", () => {
	for (const how of ["failed", "cap", "gone"] as const) {
		const w = world(), a = w.session("A"), hold = w.command("hold").ticket.try().turn!, id = a.join("gate a");
		w.command("other");
		const carrier = w.command("gate b", { carries: [id] });
		a.attach(id, carrier.id);
		hold.end("done");
		if (how === "gone") { carrier.ticket.leave(); w.gone.add(carrier.pid); w.pass(KEEP_MS + MIN); }
		else { const turn = carrier.ticket.try().turn!; assert.ok(turn, "it has the place of the one it carries"); turn.end(how, MIN); }
		w.change(() => {});
		assert.deepEqual(w.seen().slice(0, 1), ["offered gate a"], how);
		assert.equal(w.entry(id)!.with, undefined);
		if (how !== "gone") assert.match(w.line.past().at(-1)!.end, new RegExp(how));
	}
	const w = world(), a = w.session("A"), hold = w.command("hold").ticket.try().turn!;
	const id = a.join("gate a"), carrier = w.session("B").join("gate b");
	a.attach(id, carrier);
	w.change((t) => drop(t, LINE, carrier, "not needed", w.wall.now()));
	assert.match(w.entry(id)!.news!, /did not end done: «gate a» is back in its old place[^]*cli\.mjs turn end/);
	a.attach(id, w.session("C").join("gate c"));
	a.join("gate a");
	assert.deepEqual(w.seen(), ["held hold", "gate a", "gate c"], "joining again takes it out");
	hold.end("done");
});

test("a carrier whose monitor stopped holds nobody back on a free line; while somebody has the turn, its place and what counts on it stand for its return", () => {
	const w = world(), a = w.session("A"), hold = w.command("hold").ticket.try().turn!, id = a.join("gate a"), carrier = w.command("gate b");
	a.attach(id, carrier.id);
	carrier.ticket.leave();
	w.gone.add(carrier.pid);
	w.pass(MIN);
	assert.deepEqual(w.seen(), ["held hold", "kept gate b", "carried gate a"]);
	hold.end("done");
	w.change(() => {});
	assert.deepEqual(w.seen(), ["offered gate a", "kept gate b"], "at once, not after the 15 minutes its place is kept");
	assert.match(w.entry(id)!.news!, /The run of «gate b», which was to carry your «gate a» on box2, did not end done: /);
});

test("a word not sent yet is never lost: it stays with an entry that is offered its turn, and turn start says it", () => {
	const w = world(), hold = w.command("hold").ticket.try().turn!, b = w.session("B"), id = w.session("A").join("gate a"), carrier = b.join("gate b");
	w.change((t) => attach(t, LINE, { session: "A", pid: 1, owns: (h) => h === "A" }, id, carrier, w.wall.now()));
	hold.end("done");
	w.change(() => {});
	assert.deepEqual(w.seen().slice(0, 1), ["offered gate b"]);
	w.change((t) => pause(t, LINE, { why: "x", at: 0 })); // the offer is withdrawn
	assert.match(w.entry(carrier)!.news!, /counts on/);
	w.change((t) => resume(t, LINE));
	const said = w.change((t) => start(t, LINE, b.by, carrier, w.wall.now())).text;
	assert.match(said, /has the turn on box2[^]*«gate a» of A \([0-9a-f]+\) now counts on your «gate b»/);
	assert.equal(w.entry(carrier)!.news, undefined, "said once");
});

test("the tower's order: an entry stands directly before another for as long as that one waits, and jumps nobody who runs; a lead only orders its own project's entries", () => {
	const w = world(), hold = w.command("hold").ticket.try().turn!, a = w.command("a", { project: "web" }), b = w.command("b", { project: "web" }), c = w.command("c", { project: "api" }), u = w.command("u", { tier: "urgent" });
	const put = (x: string, y: string, may?: (e: Entry) => boolean) => { w.wall.advance(1); return w.change((t) => order(t, LINE, x, y, w.wall.now(), may)); };
	assert.deepEqual(w.seen(), ["held hold", "u", "a", "b", "c"]);
	put(c.id, a.id);
	assert.deepEqual(w.seen(), ["held hold", "u", "c", "a", "b"]);
	put(a.id, u.id);
	assert.deepEqual(w.seen(), ["held hold", "a", "u", "c", "b"], "a jump moved back; c stays before a only in its own time");
	const lead = (e: Entry) => e.project === "web";
	put(b.id, a.id, lead);
	assert.deepEqual(w.seen(), ["held hold", "u", "c", "b", "a"], "a goes back, and c of the other project does not");
	assert.throws(() => put(c.id, a.id, lead), /«c» is of project api: a lead orders its own project's entries/);
	assert.throws(() => put(hold.id, a.id), /has its turn already/);
	assert.match(lineText(w.line.look(), [], w.wall.now(), () => 0), /4\. «a» .* put behind «b»/);
	hold.end("done");
	assert.equal(b.ticket.try().turn, undefined);
	assert.ok(u.ticket.try().turn);
});

test("a lead gives up its own place, never another project's: the entry it puts back goes right behind, and nobody of another project stands later than before", () => {
	const w = world(), hold = w.command("hold").ticket.try().turn!, lead = (e: Entry) => e.project === "web", put = (x: string, y: string, may?: (e: Entry) => boolean) => { w.wall.advance(1); return w.change((t) => order(t, LINE, x, y, w.wall.now(), may)); };
	const one = w.command("web one", { project: "web" }), a = w.session("A"), api = a.join("api one", { project: "api" });
	w.command("api two", { project: "api" });
	const two = w.command("web two", { project: "web" });
	assert.match(put(two.id, one.id, lead), /: «api one», «api two», «web two», «web one»$/);
	assert.match(put(two.id, one.id, lead), /stands before «web one» on box2 already/);
	put(one.id, two.id);
	assert.deepEqual(w.seen(), ["held hold", "api one", "api two", "web one", "web two"], "the tower's word is any place");
	a.attach(api, one.id);
	assert.throws(() => put(two.id, one.id, lead), /«api one» is of project api/, "whose work counts on it stands with it");
	hold.end("done");
});

test("attach and --after make no circle in which everybody waits for the others: that is refused", () => {
	const w = world(), hold = w.command("hold").ticket.try().turn!, a = w.session("A"), b = w.session("B"), one = a.join("one"), two = b.join("two", { after: { entry: one } }), three = b.join("three", { after: { entry: two } });
	assert.throws(() => a.attach(one, two), /«two» waits for «one» itself/);
	assert.throws(() => a.attach(one, three), /«three» waits for «one» itself/);
	const four = b.join("four");
	a.attach(one, four);
	assert.throws(() => b.join("four", { after: { entry: two } }), /--after [0-9a-f]+ waits for «four» itself/);
	assert.equal(w.entry(four)!.after, undefined);
	hold.end("done");
	w.change(() => {});
	assert.deepEqual(w.seen()[0], "offered four");
});

test("attach refuses a run that is under way without this work in it, and an entry that carries others itself", () => {
	const w = world(), a = w.session("A"), b = w.session("B"), c = w.session("C"), runs = b.join("runs");
	b.start();
	const one = a.join("one"), two = b.join("two"), three = c.join("three");
	assert.throws(() => a.attach(one, runs), /«runs» runs already, without your work in it/);
	a.attach(one, two);
	assert.throws(() => b.attach(two, three), new RegExp(`${two} carries others itself`));
	assert.deepEqual(w.seen(), ["held runs", "two", "carried one", "three"]);
});

test("a pause withdraws an offer without a miss and stops the next turn, not the running one; resume offers again", () => {
	const w = world(), a = w.session("A"), id = a.join("uat");
	w.told(id);
	w.change((t) => pause(t, LINE, { why: "release", at: w.wall.now() }));
	assert.deepEqual(w.seen(), ["uat"]);
	assert.equal(a.start(), false);
	w.pass(HOUR);
	w.change((t) => resume(t, LINE));
	assert.deepEqual([w.seen(), w.entry(id)!.misses, w.entry(id)!.told], [["offered uat"], undefined, undefined], "and the session is told again");
	a.start();
	w.change((t) => pause(t, LINE, { why: "release", at: w.wall.now() }));
	assert.deepEqual(w.seen(), ["held uat"]);
});

test("a holder asked to make way decides; the joined one that yields and the command that is stopped both go back in right behind the next one", () => {
	const w = world(), a = w.session("A"), id = a.join("uat");
	a.start();
	const urgent = w.command("urgent", { urgent: "ws02 is down" }), older = w.command("older", { tier: "low" });
	w.change((t) => askYield(t, LINE, undefined, "ws02 is down", w.wall.now()));
	assert.match(w.entry(id)!.news!, /asks «uat» \([0-9a-f]+\) to make way on box2: ws02 is down[^]*turn end [0-9a-f]+ --yield[^]*right behind «urgent», and a short one may still pass it/);
	w.pass(HOUR, () => urgent.ticket.try(), () => older.ticket.try());
	assert.deepEqual(w.seen().slice(0, 1), ["held uat"], "no answer changes nothing");
	assert.match(a.end("yielded"), /passed on to «urgent»; «uat» \([0-9a-f]+\) stands right behind it, and a short one may still pass it/);
	const turn = urgent.ticket.try().turn!;
	assert.ok(turn);
	assert.deepEqual([w.seen(), w.line.past()], [["held urgent", "uat", "older"], []]);
	turn.starts({ pid: 7 });
	const boss = w.command("boss", { boss: true });
	w.change((t) => askYield(t, LINE, urgent.id, "the boss waits", w.wall.now()));
	turn.end("stopped", 5 * MIN);
	w.gone.add(urgent.pid);
	assert.ok(boss.ticket.try().turn);
	assert.deepEqual(w.seen().slice(0, 2), ["held boss", "kept urgent"]);
	const again = w.command("urgent", { urgent: "ws02 is down" });
	assert.deepEqual([again.ticket.back, again.id], [true, urgent.id], "the same turn run takes its place back");
});

test("suggest tells the sessions and changes no place; drop takes an entry off and tells its session, but never a running command", () => {
	const w = world(), a = w.session("A"), hold = w.command("hold").ticket.try().turn!, one = a.join("a"), two = w.session("B").join("b"), run = w.command("c"), before = w.seen();
	assert.throws(() => w.change((t) => suggest(t, LINE, [one], "x")), /two or more/);
	w.change((t) => suggest(t, LINE, [one, two], "both gate the same branch"));
	assert.deepEqual(w.seen(), before);
	assert.match(w.entry(one)!.news!, new RegExp(`one run on box2 for «a» .*, «b» .*: both gate the same branch\\. If you agree to do the others' work in your run, join again .* --carries ${two}\\.`));
	assert.match(w.entry(two)!.news!, new RegExp(`turn attach ${two} --to ${one}`));
	assert.throws(() => w.change((t) => drop(t, LINE, hold.id, "x", 0)), /is a running command: ask with yield, or lower its cap/);
	w.change((t) => drop(t, LINE, run.id, "the branch is gone", w.wall.now()));
	assert.match(run.ticket.try().over!.news!, /took «c» \([0-9a-f]+\) off the line box2: the branch is gone/);
	assert.deepEqual(w.over(), [], "the process heard it itself");
	hold.end("done");
	w.change(() => {});
	a.start();
	w.change((t) => drop(t, LINE, one, "its session does not answer", w.wall.now()));
	assert.match(String(w.over()[0]![2]), /Its turn is over: do not use the resource any more/);
	assert.deepEqual(w.line.past().at(-1)!.end, "dropped");
});

test("a cap the tower moves holds for a running command too", () => {
	const w = world(), run = w.command("gate"), turn = run.ticket.try().turn!;
	turn.starts({ pid: 7 });
	w.change((t) => cap(t, LINE, run.id, HOUR));
	assert.equal(turn.cap(), HOUR);
	turn.note({ groups: [] });
	assert.equal(turn.cap(), HOUR, "a note of the running program keeps it");
});

test("related entries are named as pairs: the same key in one repository, or a branch both name", () => {
	const w = world();
	w.command("hold").ticket.try();
	w.command("gate 1", { project: "web", key: "gate" });
	w.command("gate 2", { project: "web", key: "gate" });
	w.command("gate 3", { project: "api", key: "gate" });
	w.command("lint 1", { project: "web", folder: "tools", key: "lint" });
	w.command("lint 2", { project: "api", folder: "tools", key: "lint" });
	w.command("lint 3", { project: "web", folder: "web", key: "lint" });
	w.command("lint 4", { project: "web", folder: "", key: "lint" });
	w.command("smoke feat/APP-12-recalc");
	w.command("uat of feat/APP-12-recalc");
	assert.deepEqual(pairsOf(w.line.look(), resourcesOf).map((p) => [p.a.what, p.b.what, p.why]), [["gate 1", "gate 2", "both run gate of web"], ["lint 1", "lint 2", "both run lint of tools"], ["smoke feat/APP-12-recalc", "uat of feat/APP-12-recalc", "both name feat/app-12-recalc"]]);
});

test("nothing here writes a field of a todo: an entry only names it", () => {
	const w = world(), a = w.session("A"), id = a.join("uat", { todo: "t_aaaaaaaaaa", title: "MP-1" });
	a.start();
	a.end();
	assert.deepEqual([w.entry(id), JSON.parse(readFileSync(path(w.root, LINE, "history.json"), "utf8")).ran[0].todo], [undefined, "t_aaaaaaaaaa"], "the ended run names it as the entry did");
	assert.deepEqual(readdirSync(w.root), [LINE]);
});

// ---- random runs of commands and joined entries together

const FIRST = Number(process.env.JOIN_SIM_FIRST ?? 1), RUNS = Number(process.env.JOIN_SIM_RUNS ?? 60);
/** Commands and joined entries on one line, with sessions that miss turns, die, and come back, an sb server that is down for a while, a computer that sleeps, and a tower that orders, pauses, asks, suggests and drops. */
function simulate(seed: number) {
	let state = seed >>> 0;
	const rnd = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32, int = (low: number, high: number) => low + Math.floor(rnd() * (high - low + 1)), chance = (p: number) => rnd() < p;
	interface Actor { name: string; join: boolean; id: string; s?: ReturnType<ReturnType<typeof world>["session"]>; ticket?: Ticket; turn?: Turn; pid: number; phase: "wait" | "run" | "dead" | "over"; ends: number; back: number; beatAt: number }
	const w = world(), using = new Set<string>(), actors: Actor[] = [], count = { joined: 0, commands: 0, started: 0, dropped: 0, revived: 0, lost: 0, carried: 0, attached: 0, yields: 0, sleeps: 0, down: 0, booked: 0, clash: 0, barred: 0 }, width = chance(0.2) ? 2 : 1, total = int(3, 6);
	if (width > 1) w.change((t) => void t.configure({ width }));
	const now = () => w.wall.now(), seen = (id: string) => { const look = w.line.look(); return look.holders.find((h) => h.entry?.id === id)?.entry ?? look.waiters.find((x) => x.entry.id === id)?.entry; };
	let up = true, live = true, made = 0, idle = now(), stuck = now();
	const check = (when: string) => assert.ok(using.size <= width, `seed ${seed}: ${[...using]} at once on a line of ${width} ${when}`);
	const make = () => {
		const name = `a${made++}`, join = chance(0.6), est = { low: 10_000, high: made % 2 ? 60_000 : 600_000 }, over = { est, cap: int(60, 300) * 1000, tier: (["low", "normal", "high", "urgent"] as const)[int(0, 3)]!, ...(chance(0.25) ? ((at) => ({ booked: at, after: { at } }))(now() + int(1, 20) * MIN) : {}) };
		try {
			if (join) { const s = w.session(name); count.joined++; actors.push({ name, join, id: s.join(name, over), s, pid: s.pid, phase: "wait", ends: 0, back: 0, beatAt: now() }); }
			else { const c = w.command(name, { session: name, ...over }); count.commands++; actors.push({ name, join, id: c.id, ticket: c.ticket, pid: c.pid, phase: "wait", ends: 0, back: 0, beatAt: now() }); }
		} catch (error) { assert.match((error as Error).message, /has booked box2 for/); count.clash++; }
	};
	/** On a line for one nobody begins with a cap that reaches into the booking of another that waits. */
	const books = (a: Actor) => {
		const me = seen(a.id)!;
		if (width > 1 || me.booked !== undefined) return void (me.booked !== undefined && count.booked++);
		for (const b of actors) { const e = b.phase === "wait" ? seen(b.id) : undefined; if (e?.booked !== undefined && e.booked > now()) assert.ok(now() + me.cap <= e.booked, `seed ${seed}: ${a.name} began with a cap of ${me.cap}, ${e.booked - now()} before the booking of ${b.name}`); }
	};
	const begin = (a: Actor) => { books(a); using.add(a.name); count.started++; a.phase = "run"; a.ends = now() + int(5, 600) * 1000; check(`after ${a.name} started`); };
	const act = (a: Actor) => {
		if (a.phase === "dead") {
			if (now() < a.back) return;
			a.s = w.session(a.name); a.pid = a.s.pid; a.s.adopt(); count.revived++;
			const e = seen(a.id);
			if (!e) return void (count.lost++, a.phase = "over");
			if (e.state === "held") return void (using.add(a.name), a.phase = "run", check(`after ${a.name} came back`));
			a.phase = "wait";
		} else if (a.phase === "wait" && a.s) {
			const e = seen(a.id);
			if (!e) return void (count.dropped++, a.phase = "over");
			if (e.state === "offered" && chance(0.08) && a.s.start(a.id)) return begin(a);
			const other = actors[int(0, actors.length - 1)]!;
			if (e.state === "waiting" && !e.with && chance(0.01) && other !== a && other.phase === "wait") try { a.s.attach(a.id, other.id); if (other.s && chance(0.5)) other.s.agree(other.name, a.id); count.carried++; } catch { /* refused: it carries others, or stands aside itself */ }
		} else if (a.phase === "wait") {
			const other = actors[int(0, actors.length - 1)]!;
			if (chance(0.01) && other !== a && other.phase === "wait") try { w.change((t) => attach(t, LINE, { session: a.name, pid: a.pid, owns: (h) => h === a.name }, a.id, other.id, now())); count.attached++; } catch { /* refused */ }
			const got = a.ticket!.try();
			if (got.over) return void (got.over.end && count.dropped++, w.gone.add(a.pid), a.phase = "over");
			if (!got.turn) return;
			a.turn = got.turn;
			w.programs.add(a.pid);
			const r = got.turn.starts({ pid: a.pid });
			if (r === "ok") begin(a); else if (r === "barred") got.turn.aside();
		} else if (a.phase === "run") {
			if (a.turn && now() - a.beatAt >= 30_000) (a.turn.beat(), a.beatAt = now());
			const asked = seen(a.id)?.yield && chance(0.3);
			if (now() < a.ends && !asked) return;
			using.delete(a.name);
			w.programs.delete(a.pid);
			if (asked) count.yields++;
			if (a.s) { a.s.end(asked ? "yielded" : chance(0.2) ? "failed" : "done", a.id); a.phase = asked ? "wait" : "over"; }
			else { a.turn!.end(asked ? "stopped" : "done", now() - a.beatAt); w.gone.add(a.pid); a.phase = "over"; }
		}
	};
	const tower = () => {
		const look = w.line.look(), id = () => look.waiters.length ? look.waiters[int(0, look.waiters.length - 1)]!.entry.id : "none", kind = int(0, 5);
		try {
			w.change((t) => kind === 0 ? order(t, LINE, id(), id(), now()) : kind === 1 ? pause(t, LINE, { why: "x", at: now(), until: now() + int(1, 10) * MIN }) : kind === 2 ? resume(t, LINE) : kind === 3 ? askYield(t, LINE, undefined, "x", now()) : kind === 4 ? suggest(t, LINE, [id(), id()], "x") : drop(t, LINE, id(), "x", now()));
		} catch { /* refused */ }
	};
	for (let steps = 0; live; steps++) {
		assert.ok(steps < 8000, `seed ${seed}: the line stands still: ${JSON.stringify([w.seen(), actors.filter((a) => a.phase !== "over").map((a) => [a.name, a.phase])])}`);
		w.wall.advance(int(1, 20) * 1000);
		if (chance(0.004)) { const slept = int(1, 300) * MIN; count.sleeps++; idle += slept; stuck += slept; w.wall.advance(slept); for (const a of actors) (a.ends += slept, a.back += slept); }
		if (chance(0.01)) (up = !up, count.down += up ? 0 : 1);
		if (made < total && chance(0.3)) make();
		if (up) {
			const { look, over, due } = w.line.see();
			if (due) w.change(() => {});
			for (const h of look.holders) if (h.entry?.state === "offered" && h.entry.told === undefined && seen(h.entry.id)) w.told(h.entry.id);
			for (const e of over) if (e.kind === "join") w.change((t) => t.out({ ...e, news: undefined } as Entry));
		}
		if (chance(0.02)) tower();
		for (const a of [...actors].sort(() => rnd() - 0.5)) {
			if (a.phase === "over") continue;
			if (a.s && a.phase !== "dead" && chance(0.004)) (w.gone.add(a.pid), using.delete(a.name), a.phase = "dead", a.back = now() + int(1, 25) * MIN); // its work goes with it
			else act(a);
			check(`after ${a.name} acted`);
		}
		// Nobody uses the line, and somebody whose process lives waits for it: that ends within the 15 minutes a place is kept, and an offer's 5.
		const look = w.line.look(), waits = actors.some((a) => a.phase === "wait") && (up || actors.some((a) => a.phase === "wait" && !a.join));
		if (look.waiters.some((x) => x.barred !== undefined)) count.barred++;
		if (look.pause || look.holders.length || !waits || look.waiters.some((x) => (x.entry.booked ?? 0) > now())) idle = now(); // a gap before a booking may stand empty
		// Whoever may go now goes within a few looks, or a wake's minute, however many bookings are ahead: one that never did would be kept back by the clock itself soon, and nobody would see it.
		if (look.pause || look.holders.length >= width || !look.waiters.some((x) => able(x) && (up || x.entry.kind === "command"))) stuck = now();
		assert.ok(now() - stuck < 3 * MIN, `seed ${seed}: the line is free, one may go, and does not: ${w.seen()}`);
		assert.ok(now() - idle < 25 * MIN, `seed ${seed}: the line is free and nobody goes: ${w.seen()}`);
		live = made < total || actors.some((a) => a.phase !== "over");
	}
	rmSync(w.root, { recursive: true, force: true });
	return count;
}

test(`${RUNS} random runs of commands and joined entries: never more at once than the width, nobody begins that could run into a booking, and nobody stands in line for ever`, () => {
	const sum: Record<string, number> = {};
	for (let seed = FIRST; seed < FIRST + RUNS; seed++) for (const [k, n] of Object.entries(simulate(seed))) sum[k] = (sum[k] ?? 0) + n;
	if (RUNS >= 60) for (const k of ["joined", "commands", "started", "dropped", "revived", "lost", "carried", "attached", "yields", "sleeps", "down", "booked", "clash", "barred"]) assert.ok(sum[k]! >= 5, `the runs met too few of ${k}: ${JSON.stringify(sum)}`);
	console.log(JSON.stringify(sum));
});
