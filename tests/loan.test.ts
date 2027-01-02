import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { LoanPush } from "../src/contracts/loan.ts";
import { lentText, readLoan } from "../src/loan.ts";
import type { SaidRow } from "../src/rules/said.ts";
import type { LiveSession } from "../src/server/linewatch.ts";
import { createLoans, freeWords, type LoanDeps, macBanner } from "../src/server/loans.ts";
import { consumeRefusals } from "../src/server/testguard.ts";
import { LINE, MIN, world } from "./line-world.ts";

// His computer on loan (src/server/loans.ts) on the clock and the line of line-world.ts: the line `box2` is the screen here.

const SHOT = { what: "screenshots of three pages", span: 80 * MIN };
function lent(over: Partial<LoanDeps> = {}) {
	const w = world(), stateDir = mkdtempSync(join(process.env.SB_TEST_ROOT!, "loan-")), live = new Map<string, LiveSession>(), said: SaidRow[] = [], asleep = new Set<string>(), broker = { down: false }, banners: string[][] = [], pushes: (LoanPush & { to?: readonly string[] })[] = [];
	writeFileSync(join(stateDir, "config.json"), JSON.stringify({ lines: { screen: [LINE] } }));
	const make = () => createLoans({
		stateDir, now: w.wall.now, locale: () => "en", log: () => {}, cli: "node sb.mjs", sessions: async () => { if (broker.down) throw new Error("no broker"); return [...live.values()]; }, head: (s) => w.heirs.get(s) ?? s, asleep: (s) => asleep.has(s), said: () => said,
		alive: (p) => !w.gone.has(p), startedLater: async (p) => w.startOf(p), banner: (...a) => void banners.push(a), push: async (body, _ttl, to) => (pushes.push({ ...body, ...(to ? { to } : {}) }), []), ...over,
	});
	let loans = make();
	const look = async () => { const { look } = w.line.see(); await loans.tick([{ look, past: w.line.past }]); await new Promise<void>((done) => setImmediate(done)); };
	return {
		...w, stateDir, live, said, asleep, broker, banners, pushes, look, loans: () => loans, loan: () => loans.view(), restart: () => { loans = make(); },
		here: (name: string) => { const s = w.session(name); live.set(name, { id: name, pid: s.pid, name }); return s; },
		yes: (name: string, id = `ask:${name}`, ask = SHOT) => loans.open({ session: name }, ask, id),
		ask: async (session: string, r: Record<string, unknown>) => (await loans.reply({ cmd: "loan", session, ...r } as never))!,
		async run(ms: number) { for (let left = ms; left > 0; left -= 5000) { w.wall.advance(Math.min(left, 5000)); await look(); } },
	};
}
const at = (w: { wall: { now(): number } }, min = 0) => w.wall.now() + min * MIN;

test("two turns in one loan: it stands between them, and ends with the last, told once on the Mac and the phone", async () => {
	const w = lent(), a = w.here("A"), from = at(w);
	assert.match((await w.yes("A"))!, /^The boss's Mac is lent to you for «screenshots of three pages» until about .* sb tells him when his Mac is free.* `node sb\.mjs turn lend --by 30m`/);
	assert.deepEqual(w.loan(), { id: w.loan()!.id, who: { session: "A", name: "A" }, what: SHOT.what, since: from, planned: from + 80 * MIN, until: from + 80 * MIN });
	await w.run(MIN); // no turn yet
	const one = a.join("one"); a.start(); a.join("two");
	await w.run(10 * MIN);
	a.end("done", one);
	await w.run(MIN);
	assert.equal(w.loan()!.ended, undefined, "its second turn is next");
	a.start();
	await w.run(5 * MIN);
	const over = w.wall.now();
	a.end();
	await w.look();
	assert.deepEqual([w.loan()!.ended, w.banners], [undefined, []], "one look alone decides nothing");
	await w.run(5000);
	assert.deepEqual(w.loan()!.ended, { at: over, how: "turns-done" });
	assert.deepEqual(w.banners, [freeWords({ ended: over, how: "turns-done" }, "en", over)]);
	assert.deepEqual(w.pushes, [{ loan: w.loan()!.id, at: over + 5000, kind: "free", ended: over, how: "turns-done" }]);
	await w.run(5 * MIN); w.restart(); await w.run(MIN);
	assert.deepEqual([w.banners.length, w.pushes.length], [1, 1], "once, also after a restart");
});

test("a server that restarts as the turn ends says it then; what it had written down and not sent goes out after the start", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); a.join("one"); a.start(); await w.run(MIN);
	a.end(); await w.look();
	w.restart(); await w.run(10_000);
	assert.deepEqual([w.loan()!.ended?.how, w.banners.length, w.pushes.length], ["turns-done", 1, 1]);
	// A push in flight as the server went: the same one goes again, and its `at` is the one the phone knows.
	const hung: LoanPush[] = [], x = lent({ push: (body) => (hung.push(body), new Promise(() => {})) }), b = x.here("B");
	await x.yes("B"); b.join("one"); b.start(); await x.run(MIN); b.end(); await x.run(10_000);
	x.restart(); await x.run(5000);
	assert.equal(hung.length, 2);
	assert.deepEqual([hung[1], x.banners.length], [hung[0], 1]);
});

test("the session dies: with nothing of its own running the loan ends as session-gone, and a main sb put to sleep is not gone", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); w.live.delete("A"); await w.run(5 * MIN);
	assert.equal(w.loan()!.ended, undefined, "its pi lives: the broker lost it for a while");
	w.gone.add(a.pid); w.asleep.add("A"); await w.run(5 * MIN);
	assert.equal(w.loan()!.ended, undefined, "asleep");
	w.asleep.clear(); await w.run(10_000);
	assert.equal(w.loan()!.ended?.how, "session-gone");
	assert.match(w.banners[0]![1]!, /^Stopped at \d\d:\d\d, maybe not tidy\.$/);
});

test("the sessions cannot be read, or its pid is another process's now: the first says nothing, the second that it is gone", async () => {
	const w = lent(), x = lent();
	x.here("A"); await x.yes("A"); x.broker.down = true; await x.run(10 * MIN);
	assert.equal(x.loan()!.ended, undefined, "its process lives");
	const b = w.here("B"); await w.yes("B"); w.live.delete("B"); w.live.set("new", { id: "new", pid: b.pid }); await w.run(10_000);
	assert.equal(w.loan()!.ended?.how, "session-gone", "its pi went on to another session");
});

test("a handover takes the loan along", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); w.here("B"); w.heirs.set("A", "B"); w.live.delete("A"); w.gone.add(a.pid);
	await w.run(10 * MIN);
	assert.deepEqual([w.loan()!.who, w.loan()!.ended], [{ session: "B", name: "B" }, undefined]);
	assert.equal((await w.ask("B", { op: "back" })).ok, true);
	await w.run(10_000);
	assert.equal(w.loan()!.ended?.how, "given-back");
});

test("another uses the screen next: no notice, the page says who, and when that turn is done too the end moves and he is told once", async () => {
	const w = lent(), a = w.here("A"), b = w.here("B");
	await w.yes("A"); a.join("one"); a.start(); await w.run(MIN); b.join("else"); a.end();
	const first = w.wall.now();
	await w.run(10_000);
	assert.deepEqual(w.loan()!.ended, { at: first, how: "turns-done", next: { name: "B" } });
	assert.equal(w.loans().seen({ id: w.loan()!.id, at: first }), false, "his look ends nothing while it is not free");
	b.start(); await w.run(4 * MIN);
	assert.deepEqual([w.banners, w.pushes], [[], []]);
	b.end();
	const last = w.wall.now();
	await w.run(10_000);
	assert.deepEqual(w.loan()!.ended, { at: last, how: "turns-done" });
	assert.deepEqual([w.banners.length, w.pushes.map((p) => p.kind === "free" && p.ended)], [1, [last]]);
});

test("given back while its turn still runs: it ends with that turn, as given back; without a turn it ends at once", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); a.join("one"); a.start(); await w.run(MIN);
	assert.match(String((await w.ask("A", { op: "back" })).text), /^You gave his Mac back\./);
	await w.run(3 * MIN);
	assert.equal(w.loan()!.ended, undefined);
	a.end();
	const over = w.wall.now();
	await w.run(10_000);
	assert.deepEqual(w.loan()!.ended, { at: over, how: "given-back" });
	assert.equal(w.loans().seen({ id: w.loan()!.id, at: over - 1 }), false, "another end");
	assert.equal(w.loans().seen({ id: "other", at: over }), false, "another loan");
	assert.equal(w.loans().seen({ id: w.loan()!.id, at: over }), true);
	assert.equal(w.loan(), undefined);
	assert.equal((await w.ask("A", { op: "back" })).ok, false);
});

test("a turn that failed, and one stopped at its cap with a program left behind, each end it as such", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); a.join("one"); a.start(); await w.run(MIN); a.end("failed"); await w.run(10_000);
	assert.equal(w.loan()!.ended?.how, "failed");
	const x = lent(); x.live.set("s-gate", { id: "s-gate", name: "gate" });
	await x.yes("s-gate"); const turn = x.command("gate").ticket.try().turn!;
	await x.run(MIN); turn.end("cap", MIN, [{ pid: 4711, program: "chrome" }, { pid: 4712, program: "chrome" }]); await x.run(10_000);
	assert.deepEqual([x.loan()!.ended?.how, x.loan()!.ended?.left], ["stopped", "chrome"]);
	assert.match(x.banners[0]![1]!, /maybe not tidy/);
});

test("a yes whose asker is gone opens nothing", async () => {
	const w = lent();
	assert.equal(await w.yes("A"), undefined);
	assert.equal(w.loan(), undefined);
});

test("a second asker never overwrites the first: its loan begins when that one ends, and nobody is told that the Mac is free between them", async () => {
	const w = lent(), a = w.here("A"); w.here("B"); w.here("C");
	await w.yes("A");
	assert.match((await w.yes("B"))!, /lent to A now: your 80 min for «screenshots of three pages» begin when that ends/);
	await w.yes("C");
	assert.equal(w.loan()!.who.name, "A");
	assert.match(lentText(readLoan(w.stateDir), w.wall.now())!, /lent to A for «screenshots of three pages» until about .*; next B, C$/);
	assert.equal((await w.ask("C", { op: "back" })).ok, true, "one that waits may leave");
	a.join("one"); a.start(); await w.run(MIN); a.end();
	const over = w.wall.now();
	await w.run(10_000);
	assert.deepEqual([w.loan()!.who.name, w.loan()!.since, w.loan()!.until, w.banners, w.pushes], ["B", over, over + 80 * MIN, [], []]);
	await w.ask("B", { op: "back" }); await w.run(10_000);
	assert.deepEqual([w.loan()!.ended?.how, w.banners.length], ["given-back", 1]);
});

test("more time, or another yes, after it was given back takes that back; the borrower that uses the screen again once its loan is over keeps the Mac from being free", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); const one = a.join("one"); a.start(); await w.ask("A", { op: "back" });
	assert.equal((await w.ask("A", { op: "later", by: MIN })).ok, true);
	a.join("two"); a.end("done", one); await w.run(MIN);
	assert.equal(w.loan()!.ended, undefined);
	a.start(); await w.ask("A", { op: "back" }); await w.yes("A", "ask:again");
	a.end(); await w.run(10_000);
	assert.equal(w.loan()!.ended?.how, "turns-done");
	const x = lent(), c = x.here("C"), e = x.here("E");
	await x.yes("C"); c.join("one"); c.start(); e.join("else"); c.end(); await x.run(10_000);
	e.start(); c.join("more"); e.end(); await x.run(10_000);
	assert.deepEqual([x.loan()!.ended?.next, x.banners], [{ name: "C" }, []]);
	c.start(); c.end(); await x.run(10_000);
	assert.deepEqual([x.loan()!.ended?.next, x.banners.length], [undefined, 1]);
});

test("longer: the first end stays as planned, only the phone is told, and a free one that follows is newer", async () => {
	const w = lent(); w.here("A"); const from = at(w);
	await w.yes("A"); await w.run(70 * MIN);
	assert.match(String((await w.ask("A", { op: "later", by: 30 * MIN })).text), /and sb tells him\.$/);
	const moved = w.wall.now();
	await w.look();
	assert.deepEqual([w.loan()!.planned, w.loan()!.until, w.loan()!.later], [from + 80 * MIN, from + 110 * MIN, moved]);
	assert.deepEqual([w.pushes, w.banners], [[{ loan: w.loan()!.id, at: moved, kind: "longer", planned: from + 80 * MIN, until: from + 110 * MIN }], []]);
	await w.ask("A", { op: "back" }); await w.look(); await w.look();
	assert.ok(w.pushes[1]!.at > moved && w.pushes[1]!.kind === "free");
	assert.equal((await w.ask("B", { op: "later", by: MIN })).ok, false, "not its loan");
});

test("past the agreed end nothing is decided", async () => {
	const w = lent(); w.here("A"); await w.yes("A"); await w.run(3 * 60 * MIN);
	assert.deepEqual([w.loan()!.ended, w.banners, w.pushes], [undefined, [], []]);
});

test("his yes in the conversation: only words he said there, a short one whole, and once", async () => {
	const w = lent(); w.here("A");
	const say = (id: string, text: string) => w.said.push({ id, at: w.wall.now(), via: "typed", text }), lend = (words: string) => w.ask("A", { op: "lend", what: "shots", span: 30 * MIN, words });
	say("r1", "好，你可以用我的電腦半小時"); say("r2", "不可以"); say("r0", "現在不可以用我的電腦");
	assert.match(String((await lend("可以用我的電腦")).error), /not among what he said/, "a part of a no is no yes");
	assert.match(String((await lend("隨便你用")).error), /not among what he said/);
	assert.match(String((await lend("可以")).error), /not among what he said/, "`可以` stands in both, and is the whole of neither");
	assert.equal((await lend("你可以用我的電腦半小時")).ok, true);
	assert.equal(readLoan(w.stateDir).loan!.words, "好，你可以用我的電腦半小時");
	assert.equal("words" in w.loan()!, false, "his words stay on this computer");
	await w.ask("A", { op: "back" }); await w.run(10_000);
	assert.match(String((await lend("你可以用我的電腦半小時")).error), /that loan is over: ask him again/);
	say("r3", "可以。");
	assert.equal((await lend("可以")).ok, true);
	assert.match(String((await w.ask("A", { op: "lend", what: "shots for APP-12", span: MIN, words: "可以" })).error), /without a ticket/);
});

test("a subagent's turn is its main's: the loan waits for it", async () => {
	const w = lent(), sub = w.session("sub"); w.here("A");
	await w.yes("A"); sub.join("shots", { top: "A" }); sub.start(); await w.ask("A", { op: "back" }); await w.run(5 * MIN);
	assert.equal(w.loan()!.ended, undefined);
	sub.end(); await w.run(10_000);
	assert.equal(w.loan()!.ended?.how, "given-back");
});

test("a slow push holds up nothing; one that reached some phones goes again to the others alone, later and later", async () => {
	const sent: (readonly string[] | undefined)[] = [];
	let answer: (left: string[]) => void = () => {};
	const w = lent({ push: (_b, _t, to) => (sent.push(to), new Promise((done) => { answer = done; })) }); w.here("A");
	await w.yes("A"); await w.ask("A", { op: "back" }); await w.run(5 * MIN);
	assert.deepEqual([w.loan()!.ended?.how, w.banners.length, sent], ["given-back", 1, [undefined]], "the look went on, and one is under way");
	answer(["p1"]); await w.look(); await w.run(MIN + 5000);
	assert.deepEqual(sent, [undefined, ["p1"]]);
	answer(["p1"]); await w.look(); await w.run(MIN);
	assert.equal(sent.length, 2, "the next wait is twice as long");
	await w.run(MIN + 5000); answer([]); await w.look(); await w.run(60 * MIN);
	assert.equal(sent.length, 3);
});

test("without a loan a tick reads nothing and writes nothing; a banner of a test is refused", async () => {
	const w = lent({ sessions: async () => { throw new Error("asked"); } });
	await w.run(MIN);
	assert.deepEqual(readLoan(w.stateDir).loan, undefined);
	assert.throws(() => macBanner("a", "b"), /may not show a notice/);
	assert.equal(consumeRefusals().length, 1);
});

test("the words of the banner, in both languages", () => {
	const t = new Date(2027, 0, 2, 15, 1).getTime();
	assert.deepEqual(freeWords({ ended: t, how: "turns-done" }, "zh-TW", t), ["電腦可以用了", "15:01 用完的。"]);
	assert.deepEqual(freeWords({ ended: t, how: "stopped" }, "zh-TW", t), ["電腦空出來了", "15:01 停下來的，可能沒收好。"]);
	assert.deepEqual(freeWords({ ended: t, how: "given-back" }, "en", t), ["Your Mac is free", "Done at 15:01."]);
});
