import assert from "node:assert/strict";
import { test } from "node:test";
import { createAuto } from "../src/auto.ts";
import { createAutoMode } from "../src/server/automode.ts";
import { autoReply } from "../src/server/autoops.ts";
import type { Night } from "../src/server/autoround.ts";
import type { Reply, Request } from "../src/server/socket.ts";
import { busy, card, MIN, roundWorlds, START } from "./round-world.ts";

// What the fourth review of auto alert found, through the server (docs/specs/2026-12-25-auto-alert.md, The night rule): a card that waits for the form of its undo alone may be posted again, and a session asks until it has the
// boss's words. The form itself and the words are in night-rule.test.ts.

const { world, root } = roundWorlds();
type Server = ReturnType<ReturnType<typeof world>["server"]>;
const boss = { via: "pi" as const, name: "boss" };
/** A card the rule lets go but for its undo, which says there is none. */
const free = (over: Record<string, unknown> = {}) => card({ q: "索引要重建嗎？", why: "查詢變慢", because: "十分鐘就好", without: "整晚都慢", options: ["重建", "等早上"], touches: "none", where: "own", undo: "沒有還原方法", ...over });
const ask = async (s: Server, over: Record<string, unknown> = {}, session = "m1") => { const r = await s.ask("auto-ask", { session, need: free(over) }); assert.equal(r.ok, true, String(r.error)); return { q: (r.card as { q: string }).q, twin: (r.card as { twin?: string }).twin, go: r.go === true, say: String(r.say) }; };
const night = (units = [busy("m1"), busy("m2")]) => { const w = world(units), s = w.server(); s.auto.switchOn(boss); return { w, s }; };
const states = (s: Server) => s.asks.store.list().map((r) => `Q${r.n} ${r.ruled ? "went" : r.closed?.why ?? r.state}`);
const ACT = { undo: "換回舊索引" };

// ---- F001

test("F001: a card that waits for the form of its undo alone is told so, with the acts, and goes once it is posted again with one", async () => {
	const { s } = night(), held = await ask(s);
	assert.equal(held.go, false);
	assert.match(held.say, /^It waits for the morning: only its `undo` keeps it\.[^]*The acts: revert, restore, [^]*還原, 改回, [^]*post the same card again with that act in `undo` and nothing else changed: it is judged anew\. When there is no way back, leave it\. Nobody has agreed to it, so do not do it/);
	assert.equal((await ask(s)).say, held.say, "the same card again hears the same");
	const again = await ask(s, ACT);
	assert.deepEqual([again.go, again.twin, states(s)], [true, undefined, ["Q1 withdrawn", "Q2 went"]], "one question, one row that counts");
	s.auto.switchOff(boss);
});

test("F001: a second undo without an act waits in the first one's place, and a third may still go", async () => {
	const { s } = night();
	await ask(s);
	const second = await ask(s, { undo: "還原：無" });
	assert.match(second.say, /only its `undo` keeps it/);
	assert.deepEqual(states(s), ["Q1 withdrawn", "Q2 open"]);
	assert.equal((await ask(s, ACT)).go, true);
});

test("F001: it is the same card also after its asker took it back, and after a restart", async () => {
	const { w, s } = night(), held = await ask(s);
	await s.ask("auto-withdraw", { session: "m1", q: held.q });
	s.round.stop();
	assert.equal((await ask(w.server(), ACT)).go, true);
});

for (const [name, first, then, who] of [
	["another question in its place", {}, { ...ACT, q: "索引要重建兩次嗎？" }, "m1"],
	["another reason", {}, { ...ACT, because: "早上再看" }, "m1"],
	["another place", {}, { ...ACT, where: "ticket" }, "m1"],
	["another main", {}, ACT, "m2"],
	["a card that waited for its place", { where: "elsewhere" }, { ...ACT, where: "elsewhere" }, "m1"],
	["a card that said it cannot be undone", { undo: false }, ACT, "m1"],
] as const) test(`F001: ${name} is a repeat as before, and closes nothing`, async () => {
	const { s } = night();
	await ask(s, first);
	const again = await ask(s, then, who);
	assert.equal(again.go, false);
	assert.deepEqual(states(s), ["Q1 open", "Q2 open"]);
	assert.doesNotMatch(again.say, /only its `undo`/);
});

test("F001: a card of an earlier night is no such card", async () => {
	const { w, s } = night();
	await ask(s);
	s.auto.switchOff(boss);
	w.at.now += 12 * 60 * MIN;
	s.auto.switchOn(boss);
	assert.match((await ask(s)).say, /it is open already/, "nor is its asker told to post it again");
	assert.match((await ask(s, ACT)).say, /put before/);
});
test("F001: nor is one he has declined", async () => {
	const { s } = night();
	await ask(s);
	const r = s.asks.store.list()[0]!;
	assert.equal(s.asks.store.answer(r.id, { answerId: "answer-000000000001", digest: r.digest, cancel: true, by: "terminal" }).status, 200);
	assert.match((await ask(s, ACT)).say, /put before/);
});

test("F001: once such a card has gone, the one it replaced stops nothing more, of its asker's or another main's", async () => {
	const { s } = night();
	await ask(s);
	await ask(s, ACT);
	assert.equal((await ask(s, { ...ACT, q: "索引要重建嗎？兩個都要" })).go, true, "one that reads like it");
	assert.equal((await ask(s, ACT, "m2")).go, true, "the same question of another main");
});
test("F001: a repeat that waits beside one that went still stops another main's", async () => {
	const { s } = night();
	assert.equal((await ask(s, ACT)).go, true);
	assert.equal((await ask(s, { undo: "刪掉新索引" })).go, false);
	assert.equal((await ask(s, ACT, "m2")).go, false);
});

// ---- F004

const check = (s: Server, session: string) => { const v = s.auto.view(), r = { cmd: "auto-check", session, rev: v.rev, hash: v.hash }; return s.round.withNight(autoReply(s.auto, r as Request)!, r) as Promise<Reply & { night?: Night }>; };
test("F004: a session the server has not seen on the net yet is told to ask again; a main of a teammate's device, that there is nothing for it", async () => {
	const w = world([busy("m1"), busy("ally")], { links: ["ally"] }), s = w.server();
	await s.alert("睡到十一點");
	s.auto.switchOn(boss);
	const all = w.at.units;
	w.at.units = [];
	assert.deepEqual([(await check(s, "m1")).night, (await check(s, "ally")).night], [{}, {}]);
	w.at.units = all;
	assert.deepEqual([(await check(s, "m1")).night?.words, (await check(s, "ally")).night], ["睡到十一點", { none: true }]);
});

/** A main's own part of auto mode against these answers to its check, the last one for ever. */
async function looks(n: number, answers: (Night | undefined)[]) {
	const auto = createAutoMode({ dir: root(), now: () => START, log: () => {} }), texts: string[] = [];
	auto.start();
	let asked = 0;
	const kit = { pi: { on: () => {}, sendMessage: (m: { content: string }) => void texts.push(m.content) }, cfg: { env: {}, now: () => START, adoptMs: 3_600_000 }, s: { isTrain: false, ui: undefined }, guiDir: root(), me: () => "m1" };
	const guard = createAuto(kit as never, { ask: async (r) => { if (r.cmd !== "auto-check") return { ok: true } as never; const night = answers[Math.min(asked++, answers.length - 1)]; return { ok: true, own: auto.check(r.rev, r.hash), on: true, ...(night ? { night } : {}) } as never; } });
	auto.switchOn(boss);
	for (let i = 0; i < n; i++) await guard.poll();
	return { asked, texts };
}
const WORDS: Night = { words: "睡到十一點", collector: "boss-main" };
test("F004: a reply with no word of the night, as after a restart, does not stop a session that waits for his words", async () => {
	const { asked, texts } = await looks(20, [{}, {}, undefined, undefined, WORDS]);
	assert.deepEqual([asked, texts.length], [5, 2]);
	assert.match(texts[1]!, /睡到十一點/);
});
test("F004: a main of a teammate's device stops asking and hears the plain notice, and without a round nobody asks on", async () => {
	for (const answers of [[{ none: true }], [undefined]] as (Night | undefined)[][]) {
		const { asked, texts } = await looks(20, answers);
		assert.deepEqual([asked, texts.length], [1, 1]);
		assert.doesNotMatch(texts[0]!, /He rests now/);
	}
	assert.equal((await looks(20, [{}, { none: true }])).asked, 2);
});
