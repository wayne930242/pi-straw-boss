import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { LoanPush } from "../src/contracts/loan.ts";
import { stop } from "../src/lineops.ts";
import type { Entry } from "../src/lines.ts";
import { lentText, loanFileOf, readLoan } from "../src/loan.ts";
import type { Words } from "../src/server/hiswords.ts";
import { nextOf } from "../src/server/loanfacts.ts";
import type { LiveSession } from "../src/server/linewatch.ts";
import { createLoans, freeWords, type LoanDeps, macBanner } from "../src/server/loans.ts";
import { consumeRefusals } from "../src/server/testguard.ts";
import { LINE, MIN, world } from "./line-world.ts";

// His computer on loan (src/server/loans.ts) on the clock and the line of line-world.ts: the line `box2` is the screen here.

/** How long a loan waits for the next turn of its borrower. */
const REST = 5 * MIN;
const SHOT = { what: "screenshots of three pages", span: 80 * MIN };
function lent(over: Partial<LoanDeps> = {}) {
	const w = world(), stateDir = mkdtempSync(join(process.env.SB_TEST_ROOT!, "loan-")), live = new Map<string, LiveSession>(), said: Words[] = [], asleep = new Map<string, { at: number; held?: true }>(), broker = { down: false }, banners: string[][] = [], pushes: (LoanPush & { to?: readonly string[] })[] = [], tells: string[][] = [];
	writeFileSync(join(stateDir, "config.json"), JSON.stringify({ lines: { screen: [LINE] } }));
	const make = () => createLoans({
		stateDir, now: w.wall.now, locale: () => "en", log: () => {}, cli: "node sb.mjs", sessions: async () => { if (broker.down) throw new Error("no broker"); return [...live.values()]; }, head: (s) => w.heirs.get(s) ?? s, asleep: (s) => asleep.get(s), said: () => said,
		alive: (p) => !w.gone.has(p), startedLater: async (p) => w.startOf(p), banner: (...a) => void banners.push(a), push: async (body, _ttl, to) => (pushes.push({ ...body, ...(to ? { to } : {}) }), []), tell: async (...a) => (tells.push(a), true), ...over,
	});
	let loans = make();
	const look = async () => { const { look } = w.line.see(); await loans.tick([{ look, past: w.line.past }]); await new Promise<void>((done) => setImmediate(done)); };
	return {
		...w, stateDir, live, said, asleep, broker, banners, pushes, tells, look, loans: () => loans, loan: () => loans.view(), restart: () => { loans = make(); },
		here: (name: string) => { const s = w.session(name); live.set(name, { id: name, pid: s.pid, name }); return s; },
		yes: (name: string, id = `ask:${name}`, ask = SHOT) => loans.open({ session: name }, ask, id),
		ask: async (session: string, r: Record<string, unknown>) => (await loans.reply({ cmd: "loan", session, ...r } as never))!,
		async run(ms: number) { for (let left = ms; left > 0; left -= 5000) { w.wall.advance(Math.min(left, 5000)); await look(); } },
	};
}
/** One turn of `who` on the screen, `ms` long. */
const turn = async (w: ReturnType<typeof lent>, who: ReturnType<ReturnType<typeof lent>["here"]>, what: string, ms = 4 * MIN, how: "done" | "failed" = "done") => { who.join(what); assert.equal(who.start(), true); await w.run(ms); who.end(how); };
const at = (w: { wall: { now(): number } }, min = 0) => w.wall.now() + min * MIN;

test("two turns in one loan, the second not in line when the first failed: the loan stands between them, and ends 5 minutes after the last, told once on the Mac and the phone", async () => {
	const w = lent(), a = w.here("A"), from = at(w);
	assert.match((await w.yes("A"))!, /^The boss's Mac is lent to you for «screenshots of three pages» until about .* sb tells him when his Mac is free.* `node sb\.mjs turn lend --by 30m`/);
	assert.deepEqual(w.loan(), { id: w.loan()!.id, who: { session: "A", name: "A" }, what: SHOT.what, since: from, planned: from + 80 * MIN, until: from + 80 * MIN });
	await w.run(MIN); // no turn yet
	const one = a.join("one"); a.start();
	await w.run(10 * MIN);
	a.end("failed", one);
	await w.run(226_000);
	assert.deepEqual([w.loan()!.ended, w.banners, w.pushes], [undefined, [], []], "it mends its work and runs it again");
	a.join("two"); a.start();
	await w.run(6 * MIN);
	const over = w.wall.now();
	a.end();
	await w.run(REST - 5000);
	w.restart(); // the wait goes on in the next server
	assert.match(lentText(readLoan(w.stateDir), w.wall.now())!, /lent to A/);
	await w.run(5000);
	assert.deepEqual([w.loan()!.ended, w.banners], [undefined, []], "one look alone decides nothing");
	await w.run(5000);
	assert.deepEqual(w.loan()!.ended, { at: over, how: "turns-done" });
	assert.deepEqual(w.banners, [freeWords({ ended: over, how: "turns-done" }, "en", over)]);
	assert.deepEqual(w.pushes, [{ loan: w.loan()!.id, at: over + REST + 5000, kind: "free", ended: over, how: "turns-done" }]);
	await w.run(5 * MIN); w.restart(); await w.run(MIN);
	assert.deepEqual([w.banners.length, w.pushes.length], [1, 1], "once, also after a restart");
});

test("a server that restarts as the turn ends says it then; what it had written down and not sent goes out after the start", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); a.join("one"); a.start(); await w.run(MIN);
	a.end(); await w.look();
	w.restart(); await w.run(REST + 10_000);
	assert.deepEqual([w.loan()!.ended?.how, w.banners.length, w.pushes.length], ["turns-done", 1, 1]);
	// A push in flight as the server went: the same one goes again, and its `at` is the one the phone knows.
	const hung: LoanPush[] = [], x = lent({ push: (body) => (hung.push(body), new Promise(() => {})) }), b = x.here("B");
	await x.yes("B"); b.join("one"); b.start(); await x.run(MIN); b.end(); await x.run(REST + 10_000);
	x.restart(); await x.run(5000);
	assert.equal(hung.length, 2);
	assert.deepEqual([hung[1], x.banners.length], [hung[0], 1]);
});

test("the session dies: with nothing of its own running the loan ends as session-gone", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); w.live.delete("A"); await w.run(5 * MIN);
	assert.equal(w.loan()!.ended, undefined, "its pi lives: the broker lost it for a while");
	w.gone.add(a.pid); await w.run(10_000);
	assert.equal(w.loan()!.ended?.how, "session-gone");
	assert.match(w.banners[0]![1]!, /^Stopped at \d\d:\d\d, maybe not tidy\.$/);
});

test("a main that sb puts to sleep: with a turn in line the loan goes on, without one it ends then", async () => {
	const w = lent(), a = w.here("A"), b = w.here("B");
	await w.yes("A"); b.join("else"); b.start(); const mine = a.join("one"); await w.run(MIN);
	w.live.delete("A"); w.asleep.set("A", { at: w.wall.now() }); await w.run(REST);
	assert.equal(w.loan()!.ended, undefined, "its turn is to come");
	a.end("done", mine); b.end(); await w.run(REST + 10_000);
	assert.deepEqual([w.loan()!.ended?.how, w.banners.length], ["turns-done", 1], "the other's turn was the last");
	const x = lent(), c = x.here("C");
	await x.yes("C"); c.join("one"); c.start(); await x.run(MIN); c.end("failed"); const over = x.wall.now(); await x.run(MIN);
	x.live.delete("C"); x.asleep.set("C", { at: x.wall.now() }); await x.run(4 * MIN + 10_000);
	assert.deepEqual(x.loan()!.ended, { at: over, how: "failed" }, "it ends as its last turn did");
	const y = lent(); y.asleep.set("E", { at: at(y) }); y.wall.advance(MIN);
	assert.match((await y.yes("E"))!, /is lent to you/, "it slept while he thought about it, and his yes wakes it");
	await y.run(MIN);
	assert.equal(y.loan()!.ended, undefined);
});

test("a session that is gone with a successor announced has 5 minutes to appear; the loan goes on with the new one, or ends as of then", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); w.heirs.set("A", "B"); w.live.delete("A"); w.gone.add(a.pid); await w.run(4 * MIN);
	assert.equal(w.loan()!.ended, undefined);
	w.here("B"); await w.run(10 * MIN);
	assert.deepEqual([w.loan()!.who.name, w.loan()!.ended], ["B", undefined]);
	const x = lent(), c = x.here("C");
	await x.yes("C"); x.heirs.set("C", "E"); x.live.delete("C"); x.gone.add(c.pid); const left = x.wall.now() + 5000; await x.run(2 * MIN); x.restart(); await x.run(3 * MIN + 10_000);
	assert.deepEqual([x.loan()!.ended, x.banners.length], [{ at: left, how: "session-gone" }, 1]);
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
	assert.deepEqual(w.loan()!.ended, { at: first, how: "turns-done", next: { name: "B", session: "B" } });
	assert.equal(w.loans().seen({ id: w.loan()!.id, at: first }), false, "his look ends nothing while it is not free");
	b.start(); await w.run(4 * MIN);
	assert.deepEqual([w.banners, w.pushes], [[], []]);
	b.end();
	const last = w.wall.now();
	await w.run(REST + 10_000);
	assert.deepEqual(w.loan()!.ended, { at: last, how: "turns-done" });
	assert.deepEqual([w.banners.length, w.pushes.map((p) => p.kind === "free" && p.ended)], [1, [last]]);
});

test("a turn that starts once the loan is over, the borrower's own too: the page says who, until 5 minutes after it, and he hears nothing more", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); a.join("one"); a.start(); await w.run(MIN); a.end(); await w.run(REST + 10_000);
	const was = w.loan()!.ended!;
	assert.equal(was.next, undefined);
	a.join("late"); await w.run(10_000);
	assert.equal(w.loan()!.ended!.next, undefined, "offered is not running");
	a.start(); await w.run(MIN);
	assert.deepEqual(w.loan()!.ended, { ...was, next: { name: "A", session: "A", since: at(w, -1) } });
	assert.equal(w.loans().seen({ id: w.loan()!.id, at: was.at }), false);
	a.end(); const last = w.wall.now(); await w.run(REST);
	assert.equal(w.loan()!.ended!.next?.name, "A");
	await w.run(10_000);
	assert.deepEqual([w.loan()!.ended, w.banners.length, w.pushes.length], [{ at: last, how: "turns-done" }, 1, 1]);
	// A notice that is still to go out when the turn starts is no longer true.
	const sent: LoanPush[] = [], x = lent({ ready: () => false, push: async (b) => (sent.push(b), []) }), c = x.here("C");
	await x.yes("C"); await x.ask("C", { op: "back" }); await x.run(10_000); c.join("one"); c.start(); await x.run(10_000);
	assert.deepEqual([readLoan(x.stateDir).phone, sent], [undefined, []]);
});

test("its own offer keeps the loan for 10 minutes at most, and giving back does not wait for it", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); await turn(w, a, "one"); const over = w.wall.now(); a.join("two"); await w.run(9 * MIN);
	assert.deepEqual([w.seen(), w.loan()!.ended], [["offered two lapsed"], undefined]);
	await w.run(MIN + 10_000);
	assert.deepEqual([w.loan()!.ended, w.banners.length], [{ at: over, how: "turns-done" }, 1]);
	const x = lent(), c = x.here("C");
	await x.yes("C"); c.join("one"); await x.ask("C", { op: "back" }); await x.run(10_000);
	assert.deepEqual([x.seen(), x.loan()!.ended?.how, x.banners.length], [["offered one"], "given-back", 1]);
});

test("who is next: a sleeping main that sb wakes for its turn, not one under his pause, and none that a hold or a booking keeps back", () => {
	const entry = { id: "e1", session: "B" } as Entry, rows = (over: object) => [{ look: { line: LINE, width: 1, holders: [], waiters: [{ entry, ...over }] }, past: () => [] }];
	const next = (over: object, wakes = true) => nextOf(rows(over), () => false, () => wakes);
	assert.deepEqual([next({}), next({ parked: true }), next({ parked: true }, false), next({ held: "h1" }), next({ barred: "e2" })], [entry, entry, undefined, undefined, undefined]);
});

test("given back while its turn still runs: it ends with that turn, as given back, once nobody used the screen for 5 minutes", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); a.join("one"); a.start(); await w.run(MIN);
	assert.match(String((await w.ask("A", { op: "back" })).text), /^You gave his Mac back\./);
	await w.run(3 * MIN);
	assert.equal(w.loan()!.ended, undefined);
	a.end();
	const over = w.wall.now();
	await w.run(REST + 10_000);
	assert.deepEqual(w.loan()!.ended, { at: over, how: "given-back" });
	assert.equal(w.loans().seen({ id: w.loan()!.id, at: over - 1 }), false, "another end");
	assert.equal(w.loans().seen({ id: "other", at: over }), false, "another loan");
	assert.equal(w.loans().seen({ id: w.loan()!.id, at: over }), true);
	assert.equal(w.loan(), undefined);
	assert.equal((await w.ask("A", { op: "back" })).ok, false);
});

test("a turn that failed, and one stopped at its cap with a program left behind, each end it as such", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); a.join("one"); a.start(); await w.run(MIN); a.end("failed"); await w.run(REST + 10_000);
	assert.equal(w.loan()!.ended?.how, "failed");
	const x = lent(); x.live.set("s-gate", { id: "s-gate", name: "gate" });
	await x.yes("s-gate"); const turn = x.command("gate").ticket.try().turn!;
	await x.run(MIN); turn.end("cap", MIN, [{ pid: 4711, program: "chrome" }, { pid: 4712, program: "chrome" }]); await x.run(REST + 10_000);
	assert.deepEqual([x.loan()!.ended?.how, x.loan()!.ended?.left], ["stopped", "chrome"]);
	assert.match(x.banners[0]![1]!, /maybe not tidy/);
});

test("a turn its own agent stopped is done; one he stopped, or that left something running, may not be tidy", async () => {
	const how = async (how: (w: ReturnType<typeof lent>, turn: NonNullable<ReturnType<ReturnType<ReturnType<typeof lent>["command"]>["ticket"]["try"]>["turn"]>) => void) => {
		const w = lent(); w.live.set("s-gate", { id: "s-gate", name: "gate" });
		await w.yes("s-gate"); const turn = w.command("gate").ticket.try().turn!; turn.starts({ pid: 4700 });
		await w.run(MIN); how(w, turn); await w.run(REST + 10_000);
		return [w.loan()!.ended?.how, /tidy/.test(w.banners[0]![1]!)];
	};
	assert.deepEqual(await how((_w, t) => void t.end("stopped", MIN)), ["turns-done", false]);
	assert.deepEqual(await how((_w, t) => void t.end("stopped", MIN, [{ pid: 4711, program: "chrome" }])), ["stopped", true]);
	assert.deepEqual(await how((w, t) => { w.change((table) => stop(table, LINE, t.id, w.wall.now())); t.end("stopped", MIN); }), ["stopped", true]);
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
	await w.run(REST + 10_000);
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
	a.end(); await w.run(4 * MIN);
	assert.equal((await w.ask("A", { op: "later", by: MIN })).ok, true);
	await w.run(4 * MIN);
	assert.equal(w.loan()!.ended, undefined, "it said that it goes on, so the wait begins anew");
	await w.yes("A", "ask:third"); await w.run(10 * MIN);
	assert.equal(w.loan()!.ended, undefined, "lent anew: the turn before that is not the last one of this loan");
	a.join("four"); a.start(); a.end(); await w.run(REST + 10_000);
	assert.equal(w.loan()!.ended?.how, "turns-done");
	const x = lent(), c = x.here("C"), e = x.here("E");
	await x.yes("C"); c.join("one"); c.start(); e.join("else"); c.end(); await x.run(10_000);
	e.start(); c.join("more"); e.end(); await x.run(10_000);
	assert.deepEqual([x.loan()!.ended?.next, x.banners], [{ name: "C", session: "C" }, []]);
	c.start(); c.end(); await x.run(REST + 10_000);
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

test("his yes in his own words: the whole of what he said in the last hour, or his own answer to a card that asked for his Mac, and once", async () => {
	const w = lent(); w.here("A");
	const say = (row: string, text: string, more: Partial<Words> = {}) => w.said.unshift({ row, session: "A", at: w.wall.now(), via: "typed", text, ...more }), lend = (words: string) => w.ask("A", { op: "lend", what: "shots", span: 30 * MIN, words });
	say("r1", "晚上十點以後，你可以用我的電腦"); say("r2", "不可以");
	assert.match(String((await lend("你可以用我的電腦")).error), /only a part of what he said/);
	assert.match(String((await lend("可以")).error), /only a part of what he said/);
	assert.match(String((await lend("隨便你用")).error), /not what he said/);
	assert.equal((await lend("晚上十點以後，你可以用我的電腦")).ok, true);
	assert.equal(readLoan(w.stateDir).loan!.words, "晚上十點以後，你可以用我的電腦");
	assert.equal("words" in w.loan()!, false, "his words stay on this computer");
	await w.ask("A", { op: "back" }); await w.run(10_000);
	assert.match(String((await lend("晚上十點以後，你可以用我的電腦")).error), /that loan is over: ask him again/);
	say("r3", "Yes", { via: "answer", about: "Shall I push the release branch?" });
	assert.match(String((await lend("Yes")).error), /did not ask for his Mac/);
	say("r4", "可以，你用到三點", { via: "answer", about: "可以借用電腦嗎？", mac: true });
	assert.equal((await lend("可以，你用到三點。")).ok, true);
	await w.ask("A", { op: "back" }); await w.run(10_000);
	say("r5", "可以"); w.wall.advance(61 * MIN);
	assert.match(String((await lend("可以")).error), /not what he said to you in the last hour/);
	say("r6", "可以");
	for (const ticket of ["shots for APP-12", "shots for app-12", "shots #302"]) assert.match(String((await w.ask("A", { op: "lend", what: ticket, span: MIN, words: "可以" })).error), /without a ticket/, ticket);
});

test("a subagent's turn is its main's: the loan waits for it", async () => {
	const w = lent(), sub = w.session("sub"); w.here("A");
	await w.yes("A"); sub.join("shots", { top: "A" }); sub.start(); await w.ask("A", { op: "back" }); await w.run(5 * MIN);
	assert.equal(w.loan()!.ended, undefined);
	sub.end(); await w.run(REST + 10_000);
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

test("a push whose end cannot be written down is logged, and the server goes on", async () => {
	const logs: string[] = [], file = { path: "" }, w = lent({ log: (event, facts) => void logs.push(`${event} ${facts.code}`), push: async () => { rmSync(file.path); mkdirSync(join(file.path, "x"), { recursive: true }); return []; } });
	file.path = loanFileOf(w.stateDir); w.here("A");
	await w.yes("A"); await w.ask("A", { op: "later", by: MIN }); await w.look(); await w.look();
	assert.ok(logs.includes("error loan-push"), logs.join());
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
	assert.deepEqual(freeWords({ ended: t, how: "turns-done", untidy: true }, "zh-TW", t), ["電腦空出來了", "15:01 用完的，可能沒收好。"]);
	assert.deepEqual(freeWords({ ended: t, how: "given-back" }, "en", t), ["Your Mac is free", "Done at 15:01."]);
});

test("another agent runs, fixes and runs again after the loan: one notice, 5 minutes after the last turn of anybody, and the page names it all the while", async () => {
	const w = lent(), a = w.here("A"), b = w.here("B");
	await w.yes("A"); a.join("one"); a.start(); await w.run(MIN); b.join("b0"); a.end(); await w.run(10_000);
	b.start(); await w.run(4 * MIN); b.end("failed");
	for (const gap of [23, 11, 10, 79]) {
		await w.run(gap * 1000);
		assert.equal(w.loan()!.ended?.next?.name, "B", "between two turns it is not free");
		assert.equal(w.loans().seen({ id: w.loan()!.id, at: w.loan()!.ended!.at }), false);
		await turn(w, b, `b${gap}`);
	}
	const over = w.wall.now();
	await w.run(REST - 5000); w.restart(); await w.run(5000);
	assert.deepEqual([w.banners, w.pushes], [[], []]);
	await w.run(5000);
	assert.deepEqual([w.banners.length, w.pushes.map((p) => p.kind === "free" && p.ended)], [1, [over]]);
	assert.deepEqual([w.loan()!.ended!.at, w.loan()!.ended!.next], [over, undefined]);
	await w.run(60 * MIN);
	assert.deepEqual([w.banners.length, w.pushes.length], [1, 1]);
});

test("the borrower goes on after it was told: no second notice on any channel, the page shows the use; a new loan starts anew", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); await turn(w, a, "one", MIN, "failed"); await w.run(6 * MIN);
	assert.deepEqual([w.banners.length, w.pushes.length], [1, 1]);
	for (const gap of [23, 11, 79]) { await turn(w, a, `x${gap}`); await w.run(gap * 1000); assert.equal(w.loan()!.ended?.next?.name, "A"); }
	w.restart(); await w.run(10 * MIN);
	assert.deepEqual([w.banners.length, w.pushes.length, w.loan()!.ended!.next], [1, 1, undefined]);
	await w.yes("A", "ask:again"); await turn(w, a, "two"); await w.run(REST + 10_000);
	assert.deepEqual([w.banners.length, w.pushes.length], [2, 2]);
});

test("turns nobody lent, hours after the loan, are told by no notice while its line still stands", async () => {
	const w = lent(), a = w.here("A"), b = w.here("B");
	await w.yes("A"); await turn(w, a, "one", MIN, "failed"); await w.run(6 * MIN);
	for (let i = 0; i < 4; i++) { await w.run(60 * MIN); b.join(`b${i}`); b.start(); await w.run(2 * MIN); assert.equal(w.loan()!.ended?.next?.name, "B"); b.end(); }
	await w.run(10 * MIN);
	assert.deepEqual([w.banners.length, w.pushes.length, w.loan()!.ended!.next], [1, 1, undefined]);
});

test("given back right after a turn, or while another ran a short one unseen: the Mac stays lent until nobody used the screen for 5 minutes", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); await turn(w, a, "one"); await w.ask("A", { op: "back" }); const back = w.wall.now(); await w.run(REST);
	assert.deepEqual([w.loan()!.ended, w.banners], [undefined, []]);
	await w.run(5000);
	assert.deepEqual([w.loan()!.ended, w.banners.length], [{ at: back, how: "given-back" }, 1]);
	const x = lent(), c = x.here("C"), d = x.here("D");
	await x.yes("C"); await turn(x, c, "one"); await x.run(3 * MIN); d.join("short"); d.start(); d.end("failed"); const over = x.wall.now(); await x.run(4 * MIN);
	assert.deepEqual([x.loan()!.ended, x.banners], [undefined, []]);
	await x.run(MIN + 5000);
	assert.deepEqual([x.loan()!.ended, x.banners.length], [{ at: over, how: "failed" }, 1]);
	// One that made way leaves no time behind, and the wait counts from it too.
	const y = lent(), e = y.here("E"), f = y.here("F");
	await y.yes("E"); await turn(y, e, "one", MIN); f.join("way"); f.start(); await y.run(10 * MIN); f.end("yielded"); f.end(); await y.run(4 * MIN);
	assert.deepEqual([y.loan()!.ended?.next?.name, y.banners], ["F", []]);
	await y.run(MIN + 10_000);
	assert.deepEqual([y.loan()!.ended?.next, y.banners.length], [undefined, 1]);
});

test("a notice that reached the Mac and not the phone as the next turn starts: the phone alone hears once that one is done", async () => {
	const sent: LoanPush[] = [], up = { ready: false }, w = lent({ ready: () => up.ready, push: async (b) => (sent.push(b), []) }), a = w.here("A");
	await w.yes("A"); await turn(w, a, "one"); await w.run(6 * MIN);
	await turn(w, a, "two"); up.ready = true; await w.run(4 * MIN);
	assert.deepEqual([w.banners.length, sent], [1, []]);
	await w.run(2 * MIN);
	assert.deepEqual([w.banners.length, sent.length], [1, 1]);
	// One under way as the turn starts, which the phone then took: it was told.
	let took: (left: string[]) => void = () => {};
	const calls: LoanPush[] = [], x = lent({ push: (b) => (calls.push(b), new Promise((done) => { took = done; })) }), c = x.here("C");
	await x.yes("C"); await turn(x, c, "one"); await x.run(REST + 10_000); c.join("two"); c.start(); await x.run(10_000); took([]); await x.run(MIN); c.end(); await x.run(10 * MIN);
	assert.deepEqual([calls.length, x.banners.length], [1, 1]);
});

test("the time, the ending and what was left are one turn's; a bad end of the loan or of a later turn stays said", async () => {
	const w = lent(), a = w.here("A"), b = w.here("B");
	await w.yes("A"); a.join("one"); a.start(); await w.run(MIN); b.join("b"); a.end("failed"); await w.run(10_000); b.start(); await w.run(60 * MIN); b.end(); const over = w.wall.now(); await w.run(REST + 10_000);
	assert.deepEqual(w.loan()!.ended, { at: over, how: "turns-done", untidy: true });
	assert.match(w.banners[0]![1]!, /^Done at \d\d:\d\d, maybe not tidy\.$/);
	assert.equal(w.pushes[0]!.kind === "free" && w.pushes[0]!.untidy, true);
	const x = lent(), c = x.here("C"); x.live.set("s-gate", { id: "s-gate", name: "gate" });
	await x.yes("C"); c.join("one"); c.start(); await x.run(MIN); const gate = x.command("gate"); c.end(); await x.run(10_000);
	const t = gate.ticket.try().turn!; await x.run(5 * MIN); t.end("failed", MIN, [{ pid: 4711, program: "chrome" }]); const bad = x.wall.now(); await x.run(REST + 10_000);
	assert.deepEqual(x.loan()!.ended, { at: bad, how: "failed", left: "chrome" });
	assert.match(x.banners[0]![1]!, /^Stopped at .*, maybe not tidy\.$/);
});

test("an own entry that cannot run now keeps no loan: a booking, a paused line; and after `turn back` no own waiter does", async () => {
	const w = lent(), a = w.here("A");
	await w.yes("A"); const one = a.join("one"); a.start(); await w.run(MIN); const when = at(w, 600); a.join("tomorrow", { booked: when, after: { at: when } } as never); a.end("done", one); const over = w.wall.now(); await w.run(REST + 10_000);
	assert.deepEqual([w.loan()!.ended, w.banners.length], [{ at: over, how: "turns-done" }, 1]);
	const x = lent(), c = x.here("C");
	await x.yes("C"); await turn(x, c, "one"); x.change((t) => t.configure({ pause: { why: "x", at: x.wall.now(), boss: true } } as never)); c.join("two"); await x.ask("C", { op: "back" }); await x.run(REST + 10_000);
	assert.deepEqual([x.loan()!.ended?.how, x.banners.length], ["given-back", 1]);
	const y = lent(), e = y.here("E");
	await y.yes("E"); await turn(y, e, "one"); y.change((t) => t.configure({ pause: { why: "x", at: y.wall.now(), boss: true } } as never)); e.join("two"); await y.run(REST + 10_000);
	assert.deepEqual([y.loan()!.ended?.how, y.banners.length], ["turns-done", 1]);
});

test("the next borrower hears once that its loan began, until when and how to give it back; what did not reach it goes again, also after a restart", async () => {
	const w = lent(), a = w.here("A"); w.here("B");
	await w.yes("A"); await w.yes("B"); await turn(w, a, "one");
	assert.equal(w.tells.length, 0);
	await w.run(REST + 10_000); w.restart(); await w.run(10 * MIN);
	assert.deepEqual(w.tells.map(([to]) => to), ["B"]);
	assert.match(w.tells[0]![1]!, /^sb: .*begins now.* lent to you for «screenshots of three pages» until about \d\d:\d\d.*`node sb\.mjs turn back`/);
	const tries: string[] = [], x = lent({ tell: async (to, _text, id) => (tries.push(`${to} ${id}`), tries.length > 2) }); x.here("C"); x.here("D");
	await x.yes("C"); await x.yes("D"); await x.ask("C", { op: "back" }); await x.run(MIN); x.restart(); await x.run(10 * MIN);
	assert.equal(tries.length, 3);
	assert.deepEqual([new Set(tries).size, x.loan()!.who.name], [1, "D"], "every try is the same message");
});

test("the next borrower keeps the Mac from the start of its own loan, whatever it ran on the line before", async () => {
	const w = lent(), a = w.here("A"), b = w.here("B");
	await w.yes("A"); await w.yes("B"); await turn(w, b, "early"); await w.run(REST + 10_000);
	await w.ask("A", { op: "back" }); await w.run(30_000);
	assert.deepEqual([w.loan()!.who.name, w.loan()!.ended, w.banners], ["B", undefined, []]);
	void a; await turn(w, b, "its own"); await w.run(REST + 10_000);
	assert.deepEqual([w.loan()!.ended?.how, w.banners.length], ["turns-done", 1]);
});

test("the next borrower asleep as its loan begins is woken with the word of it; one that stays asleep keeps the Mac for half an hour, one whose successor is on its way is waited for", async () => {
	const woken: string[][] = [], w: ReturnType<typeof lent> = lent({ wake: (...x) => (woken.push(x), woken.length > 1) }), a = w.here("A"); w.here("B");
	await w.yes("A"); await w.yes("B"); w.live.delete("B"); w.asleep.set("B", { at: w.wall.now() }); await turn(w, a, "one"); await w.run(REST + 2 * MIN);
	assert.deepEqual([w.loan()!.who.name, w.loan()!.ended, w.tells, woken.map(([to]) => to)], ["B", undefined, [], ["B", "B"]], "tried until it opens");
	assert.match(woken[1]![1]!, /begins now\. Open only after \d\d:\d\d, you no longer have it: ask again/);
	await w.run(25 * MIN); assert.deepEqual(w.banners, []);
	await w.run(5 * MIN); assert.deepEqual([w.loan()!.ended?.how, w.banners.length], ["given-back", 1]);
	const x = lent(), c = x.here("C"), e = x.here("D");
	await x.yes("C"); await x.yes("D"); await turn(x, c, "one"); x.live.delete("D"); x.gone.add(e.pid); x.heirs.set("D", "D2"); await x.run(REST + 30_000); x.here("D2"); await x.run(MIN);
	assert.deepEqual([x.loan()!.who.name, x.loan()!.ended, x.banners, x.tells.at(-1)![0]], ["D2", undefined, [], "D2"]);
});

test("without a look at the lines no notice goes out; a bad turn of another while the loan stood is said, also when the borrower ran none", async () => {
	const net = { down: true }, sent: string[] = [], w: ReturnType<typeof lent> = lent({ push: async (p) => (net.down ? ["p1"] : (sent.push(p.kind), [])) }), a = w.here("A");
	await w.yes("A"); await turn(w, a, "one"); await w.run(REST + 10_000); net.down = false; w.restart();
	await w.loans().tick(undefined); await new Promise<void>((done) => setImmediate(done)); assert.deepEqual(sent, []);
	await w.run(MIN); assert.deepEqual(sent, ["free"]);
	const x = lent(), b = x.here("B"); x.here("C");
	await x.yes("C"); await turn(x, b, "not lent", 2 * MIN, "failed"); await x.run(MIN); await x.ask("C", { op: "back" }); await x.run(REST + 10_000);
	assert.deepEqual([x.loan()!.ended?.how, x.loan()!.ended?.untidy, x.banners.length], ["given-back", true, 1]);
});

test("failed tries of the longer push hold back no free one", async () => {
	const sent: [string, number][] = [], net = { down: true }, w: ReturnType<typeof lent> = lent({ push: async (b) => (sent.push([b.kind, w.wall.now()]), net.down ? ["p1"] : []) }); w.here("A");
	await w.yes("A"); await w.ask("A", { op: "later", by: 60 * MIN }); await w.run(20 * MIN); net.down = false;
	await w.ask("A", { op: "back" }); const from = w.wall.now(); await w.run(30 * MIN);
	const free = sent.filter(([kind]) => kind === "free");
	assert.equal(free.length, 1);
	assert.ok(free[0]![1] - from <= 15_000, `${(free[0]![1] - from) / 1000} s`);
});

test("his words lend only as an answer about his Mac that is no refusal, and the agent reads which words were meant", async () => {
	const w = lent(); w.here("A"); let n = 0;
	const lend = (text: string, more: Partial<Words>) => { w.said.unshift({ row: `w${++n}`, session: "A", at: w.wall.now(), via: "typed", text, ...more }); return w.ask("A", { op: "lend", what: "shots", span: 30 * MIN, words: text }); };
	const no = async (text: string, more: Partial<Words>, why: RegExp) => { const r = await lend(text, more); assert.equal(r.ok, false, text); assert.match(String(r.error), why); assert.ok(String(r.error).includes(`«${text}»`), String(r.error)); };
	await no("好", { about: "Shall I push the release branch?" }, /another question.*push the release branch/);
	await no("好", { about: "I push the release branch now." }, /names his Mac/);
	for (const text of ["不行，我在用", "別用", "先不要", "等一下", "晚點再說", "No, I need it", "not now", "Don't", "don’t", "wait a bit", "現在不行", "今天可能不行", "Sorry, not now", "好，等我一下", "可以，但不要超過十點", "please don't", "Nope", "還沒好", "我還沒弄好", "可以，但先讓我存檔", "晚一點可以", "如果很快就可以", "yes, but after 5", "sure, once I'm done", "yes if it is quick", "ok after lunch", "yes, when I am done", "yes as soon as I leave", "可以，我存檔後"]) await no(text, { via: "answer", about: "May I use your Mac?", mac: true }, /refus/);
	for (const text of ["現在很忙", "我還在用", "I need it", "maybe", "剛好在用", "正好要開會", "我在執行測試", "進行中"]) await no(text, { via: "answer", about: "May I use your Mac?", mac: true }, /no clear yes/);
	await no("不可以", { about: "可以借用電腦嗎？" }, /refus/);
	for (const about of ["Shall I attach the screenshots to the merge request?", "要把螢幕截圖放進 MR 嗎？", "The MacBook build is green. Shall I push it?", "Mac 版要用 arm64 打包嗎？", "這個螢幕要用新的配色嗎？", "Should CI use the Mac runner?", "All green on the Mac. Do you need a changelog?"]) await no("好", { about }, /another question/);
	await no("好", {}, /names his Mac/);
	assert.equal(w.loan(), undefined);
	for (const [text, more] of [["好", { about: "可以借用你的電腦 80 分鐘嗎？" }], ["好的", { about: "我要用電腦拍三張圖，可以嗎？" }], ["沒問題，用吧", { about: "可以用一下你的 Mac 嗎？" }], ["ok", { about: "May I use your Mac for 20 minutes?" }], ["我出門了，電腦給你用", { about: "All tests are green." }], ["Now is fine", { via: "answer", about: "May I?", mac: true }], ["sure, tell me when you are done", { about: "May I use your Mac for 20 minutes?" }], ["go ahead, ping me when finished", { about: "May I use your Mac for 20 minutes?" }]] as [string, Partial<Words>][]) assert.equal((await lend(text, more)).ok, true, text);
});

test("who uses the screen after the end, with the start of its turn where that is known, and no time without one", async () => {
	const w = lent(), a = w.here("A"), b = w.here("B");
	await w.yes("A"); await turn(w, a, "one"); await w.run(60 * MIN); b.join("b"); b.start(); const began = w.wall.now(); await w.run(MIN);
	assert.deepEqual(w.loan()!.ended!.next, { name: "B", session: "B", since: began });
	const x = lent(), c = x.here("C"), d = x.here("D");
	await x.yes("C"); c.join("one"); c.start(); d.join("d"); c.end(); await x.run(10_000);
	assert.deepEqual(x.loan()!.ended!.next, { name: "D", session: "D" }, "its turn has yet to start");
});
