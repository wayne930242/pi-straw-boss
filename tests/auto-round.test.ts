import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseAuto } from "../src/autostate.ts";
import type { AskRecord } from "../src/server/askstore.ts";
import { checkReport, HOLD_MS, ROUND_FILE, type Round, roundReply, targetAt, TRIES, WAKE_MS } from "../src/server/autoround.ts";
import { gateRun } from "../src/server/rungate.ts";
import { AFTER, callControl, type Reply, type Request } from "../src/server/socket.ts";
import { AT_ONCE, PACE_MS, RETRY_MS, type Took, tellOnce } from "../src/server/tellonce.ts";
import { StubClient } from "./intercom-fakes.ts";
import { answered, answerId, busy, card, many, MIN, plan, roundWorlds, START, unit } from "./round-world.ts";
import { sleep, until as eventually } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";

// The round of questions before the boss rests (docs/specs/2026-12-25-auto-alert.md, Stage one): who is asked, each told once also across a restart, the plans and cards kept through changed words, the collector's one wake,
// and who may speak. The round runs on real files, the real Ask store and the real auto mode; the net, the clock and the sends are the test's.

const { world, root: rootOf } = roundWorlds();

test("the alert answers before the first send, tells four at a time five seconds apart, and each main once", async () => {
	const w = world(many(9)), s = w.server(), r = await s.ask("auto-alert", { words: "我要睡了，十一點起床", session: "boss", name: "boss-main" });
	assert.equal(r.ok, true, String(r.error));
	assert.deepEqual([w.at.sent.length, (r.telling as string[]).length], [0, 9], "answered, and nothing sent yet");
	r[AFTER]!();
	await s.round.settled();
	assert.equal(w.at.sent.length, AT_ONCE);
	await s.pass(PACE_MS - 2000);
	assert.equal(w.at.sent.length, AT_ONCE);
	await s.pass(60_000);
	assert.deepEqual(w.at.sent.map((x) => x.to).sort(), many(9).map((u) => u.key));
	const { text } = w.at.sent[0]!;
	for (const part of ["「我要睡了，十一點起床」", "This is not auto mode yet and grants nothing", "node '/pkg/dist/server/cli.mjs' auto report <<'JSON'", "At night a question waits for the morning when", "boss-main"]) assert.ok(text.includes(part), part);
	assert.deepEqual(w.file().asked.map((a) => a.told), Array(9).fill("delivered"));
});

test("only mains with something open are asked, and the others are named with why", async () => {
	const sub = unit({ key: "s1", role: "subagent" }), w = world([
		busy("todo"), { key: "turn", mark: "working" }, { key: "kids", subs: [sub] }, { key: "bg", background: { count: 1 } as never }, { key: "loop" }, { key: "waits", mark: "waiting" },
		{ key: "free" }, { key: "doneall", todo: { done: 2, total: 2 } }, { key: "kidsdone", subs: [{ ...sub, ended: true }] }, busy("ally"), busy("train", { role: "train" }), busy("chat", { role: "member" }),
	], { links: ["ally"], loops: ["loop"] }), r = await w.server().alert();
	assert.deepEqual((r.round as Round).asked.map((a) => a.session), ["todo", "turn", "kids", "bg", "loop", "waits"]);
	assert.deepEqual(r.skipped, [{ name: "free-name", why: "nothing open" }, { name: "doneall-name", why: "nothing open" }, { name: "kidsdone-name", why: "nothing open" }, { name: "ally-name", why: "opened for a teammate's device" }]);
});

test("a main that never takes its message blocks nobody, is given up after a few tries, and is listed as untold", async () => {
	const w = world([busy("deaf"), busy("ok")]), s = w.server();
	let free = (_t: Took) => {};
	w.at.took = (x) => (x.to === "deaf" ? new Promise<Took>((r) => (free = r)) : "delivered");
	const r = await s.ask("auto-alert", { words: "", session: "boss" });
	r[AFTER]!();
	await new Promise((done) => setImmediate(done));
	assert.equal(w.file().asked.find((a) => a.session === "ok")!.told, "delivered", "the hanging send holds up no other");
	w.at.took = (x) => (x.to === "deaf" ? "failed" : "delivered");
	free("failed");
	await s.round.settled();
	await s.pass(TRIES * RETRY_MS + 20_000);
	assert.equal(w.to("deaf").length, TRIES);
	assert.equal(new Set(w.to("deaf").map((x) => x.id)).size, TRIES, "the broker repeats a failure to an id it has, so each try after a sure failure has its own");
	const seen = await s.ask("auto-round");
	assert.deepEqual([seen.untold, seen.silent, seen.asked, seen.reported], [["deaf-name"], ["ok-name"], 2, 0]);
	assert.equal((await s.ask("auto-report", { session: "deaf", report: plan() })).ok, true, "it may report all the same");
	assert.deepEqual((await s.ask("auto-round")).untold, []);
});

test("a restart in the middle of the sends reaches each remaining main once, and a send whose end is unknown goes again under its id", async () => {
	const w = world(many(8)), first = w.server();
	w.at.took = (x) => (x.to === "m02" ? new Promise<Took>(() => {}) : "delivered"); // the server is gone before it hears of m02
	const r = await first.ask("auto-alert", { words: "晚安", session: "boss" });
	r[AFTER]!();
	await new Promise((done) => setImmediate(done));
	first.round.stop();
	assert.deepEqual(w.at.sent.map((x) => x.to), ["m01", "m02", "m03", "m04"]);
	w.at.took = () => "delivered";
	const second = w.server();
	await second.pass(60_000);
	assert.deepEqual(w.at.sent.map((x) => x.to), ["m01", "m02", "m03", "m04", "m02", "m05", "m06", "m07", "m08"].slice(0, 9));
	const [a, b] = w.to("m02");
	assert.deepEqual([a!.id, a!.text], [b!.id, b!.text], "one message, which its receiver takes once");
	assert.deepEqual(w.file().asked.map((x) => x.told), Array(8).fill("delivered"));
});

test("with no intercom connection nothing is counted against a main", async () => {
	const w = world([busy("m1")], { took: () => "offline" }), s = w.server();
	await s.alert();
	await s.pass(5 * MIN);
	assert.equal(w.file().asked[0]!.told, "waiting");
	w.at.took = () => "delivered";
	await s.pass(RETRY_MS + 2000);
	assert.equal(w.file().asked[0]!.told, "delivered");
});

test("changed words keep the plans, the cards and his answers, go to everybody asked once more, and move the collector to where he typed them", async () => {
	const w = world([busy("m1"), busy("m2"), { key: "late" }]), s = w.server();
	await s.alert("睡到十點");
	const posted = (await s.ask("auto-report", { session: "m1", report: plan({ needs: [card(), card({ q: "留著草稿？", touches: "none" })] }) })).cards as { q: string }[];
	answered(s, s.asks.store.list()[0]!, { choices: [0], note: "只放測試公司" });
	const before = w.file();
	w.at.units.find((u) => u.key === "late")!.mark = "working";
	w.at.units.push({ key: "phone" });
	w.at.now += MIN;
	const r = await s.alert("睡到十一點", { session: "phone", name: "phone-main" }), after = w.file();
	assert.deepEqual([r.ok, r.amended, after.id], [true, true, before.id]);
	assert.deepEqual([after.plans, after.words.map((x) => x.text), after.collector], [before.plans, ["睡到十點", "睡到十一點"], { session: "phone", name: "phone-main" }]);
	assert.deepEqual(s.asks.store.list().map((c) => [`Q${c.n}`, c.state]), [[posted[0]!.q, "answered"], [posted[1]!.q, "open"]]);
	assert.deepEqual([w.to("m1").length, w.to("m2").length, w.to("late").length], [2, 2, 1]);
	assert.match(w.to("m1")[1]!.text, /changed his words[^]*「睡到十一點」[^]*Report again only if this changes your plan or your needs/);
	assert.doesNotMatch(w.to("m1")[1]!.text, /<<'JSON'/);
	assert.match(w.to("late")[0]!.text, /「睡到十一點」[^]*<<'JSON'/, "one that joins now gets the whole message");
	w.at.now += PACE_MS;
	await s.alert("睡到十點");
	w.at.now += PACE_MS;
	await s.alert("睡到十一點");
	assert.equal(w.to("m1")[3]!.text, w.to("m1")[1]!.text);
	assert.equal(new Set(w.to("m1").map((x) => x.id)).size, 4, "the same words as before are news again");
	const sent = w.at.sent.length;
	w.at.now += PACE_MS;
	await s.alert("", { session: "phone", name: "phone-main" });
	assert.equal(w.at.sent.length, sent, "an alert with no new words tells nobody twice");
});

test("the collector is woken once when all 36 have reported, and not again for a later card", async () => {
	const all = many(36), w = world(all), s = w.server();
	await s.alert();
	await s.pass(50_000);
	for (const u of all.slice(0, 35)) assert.equal((await s.ask("auto-report", { session: u.key, report: plan() })).ok, true);
	await s.pass(20_000);
	assert.equal(w.to("boss").length, 0, "one has not reported, and no card waits");
	await s.ask("auto-report", { session: "m36", report: plan({ until: "06:15" }) });
	await s.round.settled();
	assert.equal(w.to("boss").length, 1);
	assert.match(w.to("boss")[0]!.text, /36 of 36 mains have reported, and 0 cards wait[^]*propose 06:15/);
	await s.ask("auto-ask", { session: "m01", need: card() });
	await s.pass(10 * MIN);
	assert.equal(w.to("boss").length, 1);
});

test("with one main missing the collector is woken three minutes after the last was told, if a card waits; its wake outlives a restart and is one message", async () => {
	const w = world(many(5)), s = w.server();
	await s.alert();
	await s.pass(20_000);
	for (const key of ["m01", "m02", "m03", "m04"]) await s.ask("auto-report", { session: key, report: plan({ needs: key === "m01" ? [card()] : [] }) });
	const last = Date.parse(w.file().sent!);
	await s.pass(last + WAKE_MS - 2000 - w.at.now);
	assert.equal(w.to("boss").length, 0);
	w.at.took = () => "unknown";
	await s.pass(4000);
	assert.equal(w.to("boss").length, 1);
	s.round.stop();
	await s.ask("auto-ask", { session: "m02", need: card({ q: "另一題？" }) });
	w.at.took = () => "delivered";
	const next = w.server();
	await next.pass(10 * MIN);
	const [a, b, more] = w.to("boss");
	assert.deepEqual([a!.id, a!.text, more], [b!.id, b!.text, undefined]);
	assert.match(a!.text, /4 of 5 mains have reported, and 1 card waits for him\. Call boss_wait_ask with no ids[^]*No report yet: m05-name/);
});

test("a report keeps the plan and adds only the cards that are new; a wrong one names every field, keeps nothing, and echoes no secret", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert();
	const first = await s.ask("auto-report", { session: "m1", report: plan({ safeStop: "每批之間", needs: [card()] }) });
	assert.deepEqual([first.ok, (first.cards as { q: string; fresh?: true }[]).map((c) => [c.q, c.fresh])], [true, [["Q1", true]]]);
	const second = await s.ask("auto-report", { session: "m1", report: plan({ tonight: ["改做別的"], needs: [card(), card({ undo: false })] }) });
	assert.deepEqual((second.cards as { q: string; state: string; fresh?: true; twin?: string }[]).map((c) => [c.q, c.state, c.fresh, c.twin]), [["Q1", "open", undefined, undefined], ["Q2", "open", true, "Q1"]]);
	assert.deepEqual([w.file().plans.m1!.tonight, w.file().plans.m1!.safeStop], [["改做別的"], undefined], "the second plan replaces the first");
	await s.ask("auto-report", { session: "m1", report: { reached: ["2 號機跑完"] } });
	assert.deepEqual([w.file().plans.m1!.tonight, w.file().plans.m1!.reached], [["改做別的"], ["2 號機跑完"]], "what was reached leaves the plan as it was");
	const kept = [w.file(), s.asks.store.list().length], bad = await s.ask("auto-report", { session: "m1", report: { tonight: ["ok", "password: hunter2secret9"], until: "soon", needs: [card(), card({ why: "password: hunter2secret9", recommend: 7 })], extra: 1 } });
	assert.equal(bad.ok, false);
	for (const field of ["tonight[1]", "until", "needs[1].why", "needs[1].recommend", "extra"]) assert.ok(bad.error!.includes(`- ${field}: `), field);
	assert.doesNotMatch(bad.error!, /hunter2/);
	assert.deepEqual([w.file(), s.asks.store.list().length], kept);
	assert.deepEqual(checkReport({}, START).lines.length, 1);
	assert.equal(checkReport({ tonight: [] }, START).report?.tonight?.length, 0);
});

test("only a main of this computer reports or asks; without a round and with him here a card is refused", async () => {
	const w = world([busy("m1"), { key: "w1", role: "subagent" }, { key: "t1", role: "train" }, { key: "c1", role: "member" }, busy("ally")], { links: ["ally"] }), s = w.server();
	for (const cmd of ["auto-report", "auto-ask"]) assert.match((await s.ask(cmd, { session: "m1", report: plan(), need: card() })).error!, /no round is open and auto mode is off[^]*ask him yourself/);
	await s.alert();
	for (const session of ["w1", "t1", "c1", "ally", "nobody", undefined]) for (const cmd of ["auto-report", "auto-ask"]) assert.equal((await s.ask(cmd, { session, report: plan(), need: card() })).ok, false, `${session} ${cmd}`);
	assert.deepEqual([w.file().plans, s.asks.store.list()], [{}, []]);
	const asked = await s.ask("auto-ask", { session: "m1", need: card() });
	assert.deepEqual([asked.ok, (asked.card as { q: string }).q], [true, "Q1"]);
	assert.equal((await s.ask("auto-withdraw", { session: "c1", q: "Q1" })).ok, false, "another session's card");
	assert.equal((await s.ask("auto-withdraw", { session: "m1", q: "Q1" })).ok, true);
	assert.deepEqual([s.asks.store.list()[0]!.closed!.why, (await s.ask("auto-withdraw", { session: "m1", q: "Q1" })).error], ["withdrawn", "Q1 is closed already"]);
	assert.equal(((await s.ask("auto-show", { q: "Q1" })).card as AskRecord).state, "closed");
	assert.equal((await s.ask("auto-show", { q: "Q9" })).ok, false);
});

test("a card he answered with a condition may be asked anew; one he simply answered is named again", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert();
	for (const q of ["一？", "二？"]) await s.ask("auto-ask", { session: "m1", need: card({ q }) });
	const [one, two] = s.asks.store.list();
	answered(s, one!, { choices: [0] }, 1);
	answered(s, two!, { choices: [0], note: "只在備份好之後" }, 2);
	const again = async (q: string, cmd = "auto-ask") => (cmd === "auto-ask" ? [(await s.ask(cmd, { session: "m1", need: card({ q }) })).card] : ((await s.ask(cmd, { session: "m1", report: plan({ needs: [card({ q })] }) })).cards as unknown[]))[0] as { q: string; state: string };
	assert.deepEqual([(await again("一？")).q, (await again("二？", "auto-report")).q, (await again("二？")).q], ["Q1", "Q2", "Q3"]);
});

test("an answer about one of his exceptions holds until auto mode ends, or a day without it; any other is a decision that stays", async () => {
	const w = world([busy("m1")]), s = w.server(), stand = async (q: string) => (await s.ask("auto-show", { q })).standing;
	await s.alert();
	await s.ask("auto-report", { session: "m1", report: plan({ needs: [card(), card({ q: "用哪個版面？", touches: "none" })] }) });
	s.asks.store.list().forEach((r, i) => answered(s, r, { choices: [0] }, i));
	assert.deepEqual([await stand("Q1"), await stand("Q2")], [{ until: START + HOLD_MS }, {}]);
	s.auto.switchOn({ via: "pi", name: "boss" });
	assert.deepEqual([await stand("Q1"), await stand("Q2")], [{ auto: true }, {}]);
	w.at.now += 10 * 60 * MIN;
	s.auto.switchOff({ via: "pi", name: "boss" });
	assert.deepEqual([await stand("Q1"), await stand("Q2")], [{ over: true }, {}]);
	const again = await s.ask("auto-ask", { session: "m1", need: card() });
	assert.match(again.error!, /no round is open/);
	w.at.now += MIN;
	await s.alert();
	assert.equal(((await s.ask("auto-ask", { session: "m1", need: card() })).card as { q: string }).q, "Q3", "an answer that is over covers nothing");
	answered(s, s.asks.store.list()[2]!, { choices: [0] }, 9);
	w.at.now += HOLD_MS + MIN;
	assert.deepEqual(await stand("Q3"), { over: true });
});

test("a round is the boss's own: no subagent, tower, teammate's turn or teammate's main opens one, none starts while auto mode is on, and an unattended device has none", async () => {
	const w = world([busy("m1"), { key: "w1", role: "subagent" }, busy("ally")], { links: ["ally"] }), s = w.server();
	for (const over of [{ remote: true }, { subagent: true }, { session: "w1" }, { session: "ally" }, { session: "nobody" }, { session: undefined }]) assert.equal((await s.alert("晚安", over)).ok, false, JSON.stringify(over));
	assert.match((await s.alert("x".repeat(1001))).error!, /at most 1000/);
	s.auto.switchOn({ via: "pi", name: "boss" });
	assert.match((await s.alert("晚安")).error!, /Auto mode is on/);
	assert.equal(w.at.sent.length, 0);
	const box = world([busy("m1")], { unattended: true });
	assert.equal((await box.server().alert("晚安")).ok, false);
});

test("no run token asks for any of it, and a secondary server holds no round", () => {
	const all = ["auto-alert", "auto-round", "auto-report", "auto-ask", "auto-withdraw", "auto-show", "auto-until", "auto-settle", "auto-answer"];
	for (const kind of ["local", "ally", "head"] as const) for (const cmd of all) assert.equal(gateRun({ cmd }, { id: "r", workspace: "wA", kind }).ok, false, `${kind} ${cmd}`);
	for (const cmd of all.slice(0, -1)) assert.match(((x) => (x as Reply).error!)(roundReply(undefined, { cmd } as Request, false)), /primary server/);
	assert.match(((x) => (x as Reply).error!)(roundReply(undefined, { cmd: "auto-round" } as Request, true)), /still starting/);
	assert.equal(roundReply(undefined, { cmd: "auto-state" } as Request, false), undefined);
});

test("the target is set by the collector alone, and is a time to come", async () => {
	const w = world([busy("m1")]), s = w.server();
	assert.match((await s.ask("auto-until", { session: "boss", until: "11:00" })).error!, /no round/);
	await s.alert();
	for (const over of [{ session: "m1" }, { session: undefined }, { remote: true }, { subagent: true }]) assert.equal((await s.ask("auto-until", { session: "boss", until: "11:00", ...over })).ok, false, JSON.stringify(over));
	assert.equal((await s.ask("auto-until", { session: "boss", until: "25:00" })).ok, false);
	assert.deepEqual([(await s.ask("auto-until", { session: "boss", until: "11:00" })).until, w.file().until], Array(2).fill(new Date(2026, 11, 25, 11, 0).toISOString()));
	assert.equal(targetAt("00:30", START), new Date(2026, 11, 26, 0, 30).getTime(), "a clock time that has passed is tomorrow's");
	assert.equal(targetAt("2026-12-25T06:00", START), new Date(2026, 11, 25, 6, 0).getTime());
	for (const no of ["2026-12-24T06:00", "2027-01-24T06:00", "eleven", "11"]) assert.equal(targetAt(no, START), undefined, no);
});

test("auto mode takes the round into the night and ends it; an off while it collects ends it too; a write put back changes nothing", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert();
	writeFileSync(join(rootOf(), "auto.json"), "{}");
	s.auto.tick();
	assert.equal(w.file().state, "collecting", "a foreign write put back is no switch");
	s.auto.switchOn({ via: "pi", name: "boss" });
	assert.equal(w.file().state, "night");
	const sent = w.at.sent.length;
	await s.pass(10 * MIN);
	assert.equal(w.at.sent.length, sent, "nobody is told or woken of the round at night");
	const night = await s.ask("auto-ask", { session: "m1", need: card() });
	assert.match(String(night.say), /waits for the morning/);
	s.auto.switchOff({ via: "pi", name: "boss" });
	assert.deepEqual([w.file().state, s.asks.store.list()[0]!.state], ["ended", "open"], "a card he left open stays open");
	await s.alert();
	assert.equal(w.file().state, "collecting");
	s.auto.switchOff({ via: "pi", name: "boss" });
	assert.equal(w.file().state, "ended");
	await s.alert();
	w.at.now += HOLD_MS + MIN;
	s.round.tick();
	assert.equal(w.file().state, "ended", "a round he never came back to");
});

test("auto.json keeps the fields and the hash the older build checks, with a round beside it", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert("晚安");
	s.auto.switchOn({ via: "pi", name: "boss" });
	const text = readFileSync(join(rootOf(), "auto.json"), "utf8"), a = JSON.parse(text) as Record<string, unknown>;
	assert.deepEqual(Object.keys(a).sort(), ["by", "hash", "on", "rev", "since", "v"]);
	assert.equal(a.hash, createHash("sha256").update(JSON.stringify([a.v, a.rev, a.on, a.since, a.by])).digest("hex"), "the hash as 0.187 makes it");
	assert.equal(parseAuto(text)?.on, true);
});

test("a main and the collector that rotate go on under the new session; one that is gone is waited for no longer", async () => {
	const w = world([busy("m1"), busy("m2"), busy("m3")]), s = w.server();
	await s.alert();
	await s.ask("auto-report", { session: "m1", report: plan({ needs: [card()] }) });
	w.at.rotated = new Map([["m1", "m1b"], ["boss", "bossb"]]);
	w.at.units = [{ key: "bossb" }, busy("m1b"), busy("m2")];
	await s.pass(2 * MIN);
	const r = w.file();
	assert.deepEqual([r.collector.session, Object.keys(r.plans), r.asked.map((a) => [a.session, a.told])], ["bossb", ["m1b"], [["m1b", "delivered"], ["m2", "delivered"], ["m3", "gone"]]]);
	assert.equal((await s.ask("auto-until", { session: "bossb", until: "11:00" })).ok, true);
	assert.equal((await s.ask("auto-withdraw", { session: "m1b", q: "Q1" })).ok, true);
	await s.ask("auto-report", { session: "m2", report: plan() });
	await s.round.settled();
	assert.deepEqual([w.to("bossb").length, w.to("boss").length], [1, 0], "all that are left have reported");
});

test("one message, taken once: the same id for an unknown end, and only the session it is for counts", async () => {
	const c = Object.assign(new StubClient(), { sessions: [{ id: "m1", name: "a", endpointEpoch: "e1" }] as never[] }), tell = tellOnce(() => c, "sb-server-x", (ms) => sleep(ms / 10));
	assert.equal(await tell("m1", "hello", "id-1"), "delivered");
	assert.match(c.sent[0]!.text, /^\[straw net from="straw boss" [^\]]*kind=auto_notice [^\]]*\] hello$/);
	assert.equal(c.sent[0]!.messageId, "id-1");
	assert.equal(await tell("m2", "hello", "id-2"), "failed", "no such session");
	c.receiptFrom = "m9";
	assert.equal(await tell("m1", "hello", "id-3"), "failed", "the broker handed it to another");
	c.receiptFrom = undefined;
	c.deliver = { delivered: false, delivery: "unknown" };
	assert.equal(await tell("m1", "hello", "id-4"), "unknown");
	c.deliver = { delivered: true, delivery: "queued" };
	assert.deepEqual([await tell("m1", "hello", "id-5"), c.cancelled], ["failed", ["id-5"]], "a copy the broker kept is taken back");
	c.send = async () => { throw new Error("Send timeout"); };
	assert.equal(await tell("m1", "hello", "id-6"), "unknown");
	c.connected = false;
	assert.equal(await tell("m1", "hello", "id-7"), "offline");
});

test("a running server tells a main of the net, keeps its report, and after a restart tells it nothing again but the answer it did not take", async (t) => {
	const w = new TowerWorld();
	t.after(() => w.close());
	const at = (n: number) => ({ herdrLocation: { paneId: `wA:p${n}`, tab: { id: "wA:t1", label: "work" }, workspace: { id: "wA", label: "Alpha" } }, pid: process.pid });
	const client = () => Object.assign(new StubClient(), { sessions: [{ id: "boss", name: "boss-main", ...at(1) }, { id: "m1", name: "docs-main", status: "working", ...at(2) }] });
	for (const n of [1, 2]) w.herdr.panes.push({ pane_id: `wA:p${n}`, tab_id: "wA:t1", workspace_id: "wA", agent: "pi", agent_status: n === 2 ? "working" : "idle", tokens: { sb_role: "main" } } as never);
	const first = client(), run = await w.start({ intercom: async () => w.intercom(first) });
	let here = run;
	await run.handle.ready;
	const ask = async (r: Record<string, unknown>) => (await callControl(here.handle.endpoint, w.record()!.secret, r as { cmd: string })).reply as Reply;
	const opened = await ask({ cmd: "auto-alert", words: "晚安", session: "boss", name: "boss-main" });
	assert.equal(opened.ok, true, String(opened.error));
	const notes = (c: StubClient) => c.sent.filter((m) => m.text.includes("kind=auto_notice"));
	await eventually(() => notes(first).length, "the message");
	assert.deepEqual([notes(first)[0]!.to, notes(first).length], ["m1", 1]);
	const said = await ask({ cmd: "auto-report", session: "m1", report: plan({ needs: [card()] }) });
	assert.equal(said.ok, true, String(said.error));
	await eventually(() => (JSON.parse(readFileSync(join(w.stateDir, ROUND_FILE), "utf8")) as Round).wake?.done, "the collector's wake");
	assert.equal(notes(first).filter((m) => m.to === "boss").length, 1);
	await run.handle.shutdown(0);
	const second = client();
	here = await w.start({ intercom: async () => w.intercom(second) });
	await here.handle.ready;
	const seen = await ask({ cmd: "auto-round" });
	assert.deepEqual([(seen.round as Round).words[0]!.text, seen.reported, seen.open, (seen.cards as AskRecord[])[0]!.questions![0]!.question], ["晚安", 1, 1, "放上正式區？"]);
	assert.deepEqual(notes(second), []);
	assert.equal((await ask({ cmd: "asks-rows", session: "m1" })).ok, true);
	// An answer its asker did not take before the server went: the next server's own look sends it, and nobody asks for that.
	const [waits] = seen.cards as AskRecord[];
	second.deliver = { delivered: false, delivery: "failed" };
	const sent = await ask({ cmd: "auto-answer", session: "boss", answers: [{ id: waits!.id, digest: waits!.digest, answerId: answerId(1), replies: [{ choices: [0] }] }] });
	assert.deepEqual(sent.telling, ["docs-main"], String(sent.error));
	await eventually(() => notes(second).length, "the answer's first send");
	await here.handle.shutdown(0);
	const third = client();
	here = await w.start({ intercom: async () => w.intercom(third) });
	await eventually(() => notes(third).length, "the answer from the next server", 10_000);
	assert.match(notes(third)[0]!.text, /The boss answered at [^]*Q1 「放上正式區？」 → 「測試通過就放」/);
	assert.deepEqual(notes(third).map((m) => m.to), ["m1"]);
});
