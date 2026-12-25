import assert from "node:assert/strict";
import { test } from "node:test";
import type { AskRecord } from "../src/server/askstore.ts";
import { ANSWERS_MAX } from "../src/server/autoanswer.ts";
import { AFTER } from "../src/server/socket.ts";
import { AT_ONCE, PACE_MS, RETRY_MS, type Took } from "../src/server/tellonce.ts";
import { answerId, busy, card, many, MIN, plan, roundWorlds } from "./round-world.ts";

// His answers to the need cards (docs/specs/2026-12-25-auto-alert.md, The answer): one submit, each card judged alone, one message per asker with the record's own words, once also across a restart, and only from his own pane.

const { world } = roundWorlds();
type Server = ReturnType<ReturnType<typeof world>["server"]>;
/** Cards of these mains, by question, in an open round. */
async function posted(s: Server, cards: Record<string, Record<string, unknown>[]>): Promise<Map<string, AskRecord>> {
	await s.alert();
	for (const [session, needs] of Object.entries(cards)) assert.equal((await s.ask("auto-report", { session, report: plan({ needs: needs.map(card) }) })).ok, true);
	return new Map(s.asks.store.list().map((r) => [r.questions![0]!.question, r]));
}
const of = (r: AskRecord, n: number, over: Record<string, unknown> = { replies: [{ choices: [0] }] }) => ({ id: r.id, digest: r.digest, answerId: answerId(n), ...over });
const submit = async (s: Server, answers: unknown[], over: Record<string, unknown> = {}) => { const r = await s.ask("auto-answer", { session: "boss", answers, ...over }); return r as unknown as { ok: boolean; error?: string; results: { id: string; q?: string; status: number; outcome: string; reason?: string }[]; telling: string[]; [AFTER]?: () => void }; };
const answers = (w: ReturnType<typeof world>, to: string) => w.to(to).filter((x) => x.text.startsWith("The boss answered"));

test("each asker hears all its answers of one submit in one message, quoting the record character for character", async () => {
	const w = world([busy("m1"), busy("m2")]), s = w.server(), odd = { q: "把 `v1.2`「修正版」 放上 → 正式區？", options: ["測試 100% 通過就放（含 A&B）", "等「早上」"] }, note = "只放測試公司那一台，\n其他的等我起床；$HOME 不要動";
	const cards = await posted(s, { m1: [odd, { q: "二？", touches: "none", recommend: 1 }, { q: "三？" }], m2: [{ q: "四？" }] }), one = cards.get(odd.q)!, two = cards.get("二？")!, three = cards.get("三？")!, four = cards.get("四？")!;
	const r = await submit(s, [of(three, 3, { replies: [{ text: "先別動，我自己來" }] }), of(one, 1, { replies: [{ choices: [0], note }] }), of(two, 2), of(four, 4, { cancel: true })]);
	assert.deepEqual([r.ok, r.results.map((x) => [x.q, x.status]), r.telling, answers(w, "m1").length], [true, [["Q3", 200], ["Q1", 200], ["Q2", 200], ["Q4", 200]], ["m1-name", "m2-name"], 0], "answered before the askers are told");
	r[AFTER]!();
	await s.round.settled();
	assert.deepEqual([answers(w, "m1").length, answers(w, "m2").length], [1, 1]);
	const text = answers(w, "m1")[0]!.text, lines = text.split("\n");
	assert.match(lines[0]!, /^The boss answered at 00:40 \(his own answer, sent by sb from the card, word for word\):$/);
	for (const part of [`Q1 「${odd.q}」 → 「${odd.options[0]}」 (as you recommended) His words: 「${note}」 Holds until auto mode ends`, "Q2 「二？」 → 「測試通過就放」 (not the one you recommended) A decision: it stays.", "Q3 「三？」 → his own words 「先別動，我自己來」", "post the question anew with `auto ask`", "auto show Q1"]) assert.ok(text.includes(part), part);
	assert.ok(text.indexOf("Q1 「") < text.indexOf("Q2 「") && text.indexOf("Q2 「") < text.indexOf("Q3 「"));
	assert.ok(!text.includes("四？"));
	assert.match(answers(w, "m2")[0]!.text, /Q4 「四？」 → DECLINED: he does not want it done\./);
	assert.deepEqual([...cards.values()].map((c) => s.asks.store.get(c.id)!.told!.status), Array(4).fill("delivered"));
	const kept = s.asks.store.get(one.id)!;
	assert.deepEqual([kept.questions, kept.need, kept.digest, kept.asker], [one.questions, one.need, one.digest, one.asker], "the card is as it was stored");
	await s.pass(MIN);
	assert.equal(answers(w, "m1").length, 1);
});

test("a card answered elsewhere, changed or unknown is refused alone, and the others count", async () => {
	const w = world([busy("m1")]), s = w.server(), cards = [...(await posted(s, { m1: [{ q: "一？" }, { q: "二？" }, { q: "三？" }, { q: "四？" }] })).values()];
	await submit(s, [of(cards[0]!, 1)]);
	const boss = s.asks.store.open({ kind: "boss", asker: { session: "m1", name: "m" }, subject: "x", questions: [{ question: "x", options: ["a", "b"] }] });
	const r = await submit(s, [of(cards[0]!, 11, { replies: [{ choices: [1] }] }), { ...of(cards[1]!, 12), digest: "0".repeat(64) }, of(cards[2]!, 13), of(cards[3]!, 14, { replies: [] }), { id: "f".repeat(32), answerId: answerId(15) }, of(boss, 16), null, "x"]);
	assert.deepEqual(r.results.map((x) => [x.q, x.status]), [["Q1", 409], ["Q2", 409], ["Q3", 200], ["Q4", 400], [undefined, 404], ["Q5", 403], [undefined, 404], [undefined, 404]]);
	assert.deepEqual(cards.map((c) => s.asks.store.get(c.id)!.state), ["answered", "open", "answered", "open"]);
	assert.deepEqual(s.asks.store.get(cards[0]!.id)!.answer!.replies, [{ choices: [0] }], "the first answer stands");
	assert.deepEqual(r.telling, ["m1-name"]);
	const again = await submit(s, [of(cards[2]!, 13)]);
	assert.deepEqual([again.results[0]!.status, again.telling], [200, []], "the same submit sent again is the same answer, and tells nobody twice");
});

test("a message that did not arrive is tried again until it does, one whose end is unknown under its own id, also after a restart", async () => {
	const w = world([busy("m1")]), s = w.server(), [one] = [...(await posted(s, { m1: [{}] })).values()];
	const go = async (server: Server, took: Took, ms = 0) => { w.at.took = () => took; await server.pass(ms || RETRY_MS + 2000); return answers(w, "m1"); };
	w.at.took = () => "failed";
	(await submit(s, [of(one!, 1)]))[AFTER]!();
	await s.round.settled();
	assert.equal(answers(w, "m1").length, 1);
	assert.equal((await go(s, "failed", RETRY_MS - 4000)).length, 1, "not at once");
	assert.equal((await go(s, "unknown", 6000)).length, 2);
	s.round.stop();
	const next = w.server(), sent = await go(next, "delivered", 4000);
	assert.equal(sent.length, 3);
	assert.deepEqual([sent[0]!.id === sent[1]!.id, sent[1]!.id === sent[2]!.id, new Set(sent.map((x) => x.text)).size], [false, true, 1]);
	assert.equal((await go(next, "delivered", 5 * MIN)).length, 3);
	assert.equal(next.asks.store.get(one!.id)!.told!.status, "delivered");
});

test("many askers are told four at a time", async () => {
	const all = many(10), w = world(all), s = w.server(), cards = [...(await posted(s, Object.fromEntries(all.map((u) => [u.key, [{ q: `${u.key}？` }]])))).values()];
	const told = () => w.at.sent.filter((x) => x.text.startsWith("The boss answered")).length;
	(await submit(s, cards.map((c, i) => of(c, i))))[AFTER]!();
	await s.round.settled();
	assert.equal(told(), AT_ONCE);
	await s.pass(3 * PACE_MS);
	assert.equal(told(), 10);
});

test("an asker that rotated hears its answer in its new session; one that is gone is marked so and not waited for", async () => {
	const w = world([busy("m1"), busy("m2")]), s = w.server(), cards = [...(await posted(s, { m1: [{ q: "一？" }], m2: [{ q: "二？" }] })).values()];
	w.at.took = () => "failed";
	(await submit(s, cards.map((c, i) => of(c, i))))[AFTER]!();
	await s.round.settled();
	w.at.took = () => "delivered";
	w.at.rotated = new Map([["m1", "m1b"]]);
	w.at.units = [{ key: "boss" }, busy("m1b")];
	await s.pass(3 * MIN);
	assert.deepEqual([answers(w, "m1b").length, answers(w, "m2").length], [1, 1]);
	assert.deepEqual(cards.map((c) => s.asks.store.get(c.id)!.told!.status), ["delivered", "gone"]);
});

test("only his own pane answers: no subagent, tower, teammate's turn or teammate's main, and no more than one submit may carry", async () => {
	const w = world([busy("m1"), { key: "w1", role: "subagent" }, busy("ally")], { links: ["ally"] }), s = w.server(), [one] = [...(await posted(s, { m1: [{}] })).values()];
	for (const over of [{ remote: true }, { subagent: true }, { session: "w1" }, { session: "ally" }, { session: "nobody" }, { session: undefined }]) assert.equal((await submit(s, [of(one!, 1)], over)).ok, false, JSON.stringify(over));
	for (const list of [[], undefined, Array(ANSWERS_MAX + 1).fill(of(one!, 1))]) assert.equal((await submit(s, list as unknown[])).ok, false);
	assert.equal(s.asks.store.get(one!.id)!.state, "open");
	const facts = () => w.at.log.filter(([e]) => e === "auto-answer").map(([, f]) => [f.n, f.status, f.via]);
	assert.deepEqual(facts(), []);
	await submit(s, [of(one!, 1)]);
	assert.deepEqual(facts(), [[1, 200, "terminal"]]);
});

test("he may answer when the round is over, and the asker still hears it", async () => {
	const w = world([busy("m1")]), s = w.server(), [one] = [...(await posted(s, { m1: [{}] })).values()];
	s.auto.switchOn({ via: "pi", name: "boss" });
	s.auto.switchOff({ via: "pi", name: "boss" });
	assert.equal(w.file().state, "ended");
	w.at.took = () => "offline";
	(await submit(s, [of(one!, 1)]))[AFTER]!();
	await s.round.settled();
	w.at.took = () => "delivered";
	await s.pass(RETRY_MS + 2000);
	assert.equal(answers(w, "m1").length, 2);
	assert.equal(s.asks.store.get(one!.id)!.told!.status, "delivered");
});
