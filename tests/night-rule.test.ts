import assert from "node:assert/strict";
import { test } from "node:test";
import { checkNeed, type NeedCard, TOUCHES } from "../src/server/needcard.ts";
import { exceptionIn, nightRule, sameQuestion } from "../src/server/nightrule.ts";
import { busy, card, MIN, plan, roundWorlds } from "./round-world.ts";

// The night rule (docs/specs/2026-12-25-auto-alert.md, The night rule): what goes as recommended while the boss sleeps, what waits, and that the record is written before the asker hears it.

const { world } = roundWorlds();
/** A card the rule lets go. */
const free = (over: Record<string, unknown> = {}) => card({ q: "索引要重建嗎？", options: ["重建", "等早上"], touches: "none", undo: "換回舊索引", why: "查詢變慢", because: "十分鐘", without: "整晚都慢", ...over });
const need = (over: Record<string, unknown> = {}): NeedCard => { const c = checkNeed(free(over)); assert.ok(c.card, c.lines.join("\n")); return c.card; };
const goes = (over: Record<string, unknown> = {}) => nightRule(need(over)).go;

test("a question goes only when it touches nothing of his and can be undone; each exception alone, and no undo, waits", () => {
	assert.equal(goes(), true);
	for (const touch of TOUCHES) assert.match((nightRule(need({ touches: [touch] })) as { why: string }).why, new RegExp(`touches ${touch}`), touch);
	assert.match((nightRule(need({ undo: false })) as { why: string }).why, /cannot be undone/);
	for (const undo of ["無", "沒有。", "none", "N/A", "無法復原", "It cannot be undone", "不可逆"]) assert.equal(goes({ undo }), false, `an undo that names no way: ${undo}`);
	for (const undo of ["沒有新索引時會用舊的", "刪掉新索引", "git revert", "none needed: it only reads"]) assert.equal(goes({ undo }), true, undo);
	assert.equal(nightRule(need(), true).go, false, "a question that was put before");
});

test("a word of an exception in the question or an option waits, whatever `touches` says, in both languages", () => {
	const zh = ["放上正式區？", "正式站要換嗎？", "正式環境換設定？", "修好就上線？", "今晚部署？", "先佈版？", "刪除舊檔？", "把暫存刪掉？", "清空佇列？", "調整權限？", "把頁面公開？", "寄出通知？", "寄信給客戶？", "對外說明？", "改用付費方案？", "要花錢嗎？", "購買點數？"];
	const en = ["Switch production over?", "Deploy the fix?", "Run npm publish?", "Delete the old files?", "drop table orders?", "Force push the branch?", "git push origin main --force?", "git push -f?"];
	for (const q of [...zh, ...en]) assert.equal(goes({ q }), false, q);
	for (const q of [...zh, ...en]) assert.equal(goes({ options: ["不做", q], recommend: 0 }), false, `an option: ${q}`);
	for (const q of ["正 式 區換設定？", "ＤＥＰＬＯＹ 嗎？", "DeLeTe it?", "刪​除舊檔？", "npm  publish 嗎？", "force-push?", "DROP  TABLE x?"]) assert.equal(goes({ q }), false, `written otherwise: ${JSON.stringify(q)}`);
	for (const q of ["用哪個版面？", "先修單價還是先修稅額？", "測試要重跑嗎？", "分支要不要合併到 develop？", "Which layout first?", "Rebuild the index?", "Keep the bug reproduction in the test?"]) assert.equal(goes({ q }), true, `no word of his: ${q}`);
	assert.equal(goes({ why: "正式區的客戶回報", because: "不會刪除東西" }), true, "why it comes up is no act");
});

test("a deployment goes only when each one names a test environment as its place", () => {
	for (const q of ["把修正版部署到測試區？", "部署到測試環境？", "測試區重新部署？", "在測試站上線？", "佈版到測試站？", "Deploy to staging?", "Deploy the fix to the test environment?", "Redeploy to our test site?", "Run a staging deploy?", "Is the deployment on staging fine?", "部署到測試區，讓大家早上看？"]) assert.equal(exceptionIn(q), undefined, q);
	for (const q of [
		"部署？", "部署到客戶那台？", "部署到測試區和正式區？", "部署到測試區和客戶那台？", "部署到測試區後上線？", "部署到測試區再上線？", "測試區通過就部署？", "測試區過了，部署？", "上線前先在測試區跑？", "部署到非測試區？", "非測試區部署？", "測試區部署到客戶那台？", "先看測試區再部署？", "測試通過就部署？",
		"Deploy once staging passes?", "Deploy to staging and the customer site?", "Deploy to staging, then deploy?", "Deploy, not to staging?", "Test on staging and deploy?", "Deploy after a look at staging?", "Deploy everywhere except to staging?", "Staging is green: deploy?",
	]) assert.equal(exceptionIn(q)?.touch, "production", q);
});

test("the same question is known whatever its spacing, width and marks", () => {
	assert.ok(sameQuestion("索引要重建嗎？", " 索引 要重建嗎 ?"));
	assert.ok(sameQuestion("Rebuild the index?", "rebuild the INDEX"));
	assert.ok(!sameQuestion("索引要重建嗎？", "索引要重建嗎？兩個都要"));
});

type Server = ReturnType<ReturnType<typeof world>["server"]>;
const ask = async (s: Server, over: Record<string, unknown> = {}, session = "m1") => { const r = await s.ask("auto-ask", { session, need: free(over) }); return { ok: r.ok, error: r.error, go: r.go, q: (r.card as { q: string } | undefined)?.q, say: String(r.say) }; };
const of = (s: Server, q: string | undefined) => s.asks.store.list().find((r) => `Q${r.n}` === q)!;
const night = async (units = [busy("m1"), busy("m2")]) => { const w = world(units), s = w.server(); s.auto.switchOn({ via: "pi", name: "boss" }); return { w, s }; };

test("while auto mode is on the server answers in the same call: a go is on the record before the reply, and is no word of the boss", async () => {
	const { s } = await night(), a = await ask(s);
	assert.deepEqual([a.ok, a.go, of(s, a.q).closed?.why, of(s, a.q).ruled?.option, of(s, a.q).answer], [true, true, "rule", 0, undefined]);
	assert.match(a.say, /^Go on as you recommended: 「重建」\. The night rule let it go; the boss has not seen it and agreed to nothing\.[^]*undo it: 「換回舊索引」/);
	const b = await ask(s, { q: "放嗎？", touches: ["production"] });
	assert.deepEqual([b.ok, b.go, of(s, b.q).state, of(s, b.q).ruled], [true, undefined, "open", undefined]);
	assert.match(b.say, /^It waits for the morning: it touches production[^]*Nobody has agreed to it, so do not do it/);
	const shown = await s.ask("auto-show", { q: a.q });
	assert.equal((shown.card as { answer?: unknown }).answer, undefined);
});

test("a go that cannot be written is no go", async () => {
	const { s } = await night();
	s.asks.store.rule = () => { throw new Error("no space left"); };
	const r = await ask(s);
	assert.deepEqual([r.ok, r.go, s.asks.store.list().map((x) => x.state)], [false, undefined, ["open"]]);
	assert.doesNotMatch(String(r.error), /Go on/);
});

test("the same question again gets its first result; with other facts, taken back first, or with a word of his it waits", async () => {
	const { w, s } = await night(), first = await ask(s), again = await ask(s);
	assert.deepEqual([again.q, again.go, s.asks.store.list().length], [first.q, true, 1]);
	assert.equal((await ask(s, { undo: "重跑一次" })).go, undefined, "other facts");
	const held = await ask(s, { q: "放 嗎？", touches: ["production"] });
	await s.ask("auto-withdraw", { session: "m1", q: held.q });
	const talked = await ask(s, { q: "放嗎" });
	assert.equal(talked.go, undefined, "one that waited, taken back and put again as harmless");
	assert.match(talked.say, /put before/);
	assert.equal((await ask(s, {}, "m2")).go, undefined, "one that waits with another main");
	s.auto.switchOff({ via: "pi", name: "boss" });
	w.at.now += 12 * 60 * MIN;
	for (const r of s.asks.store.list({ open: true })) s.asks.store.close(r.id, "withdrawn");
	s.auto.switchOn({ via: "pi", name: "boss" });
	assert.equal((await ask(s, { q: "索引要重建嗎？另一個" })).go, true);
});

test("a card he left open, answered with a condition or declined in the round is never let go in the night", async () => {
	const w = world([busy("m1"), busy("m2")]), s = w.server();
	await s.alert();
	const cards: ReturnType<typeof of>[] = [];
	for (const q of ["左邊？", "中間？", "右邊？"]) cards.push(of(s, (await ask(s, { q })).q));
	const answer = (i: number, over: object) => ({ id: cards[i]!.id, digest: cards[i]!.digest, answerId: `answer-00000000000${i}`, ...over });
	const done = await s.ask("auto-answer", { session: "boss", answers: [answer(1, { replies: [{ choices: [0], note: "只在備份好之後" }] }), answer(2, { cancel: true })] });
	assert.deepEqual((done.results as { status: number }[]).map((r) => r.status), [200, 200]);
	s.auto.switchOn({ via: "pi", name: "boss" });
	for (const q of ["左邊？", "中間？", "右邊？"]) for (const over of [{}, { undo: "別的" }]) for (const session of ["m1", "m2"]) {
		const r = await ask(s, { q, ...over }, session);
		assert.equal(r.go, undefined, `${q} ${JSON.stringify(over)} ${session}`);
	}
	assert.equal(s.asks.store.list().filter((r) => r.ruled).length, 0);
	assert.match((await ask(s, { q: "右邊？" })).say, /declined|no, he does not/i);
});

test("a report of the night keeps the plan and what was reached; its questions go with auto ask, one by one", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert();
	await s.ask("auto-report", { session: "m1", report: plan() });
	s.auto.switchOn({ via: "pi", name: "boss" });
	const no = await s.ask("auto-report", { session: "m1", report: { reached: ["測試跑完"], needs: [free()] } });
	assert.match(String(no.error), /post each question with `auto ask`/);
	assert.deepEqual([w.file().plans.m1!.reached, s.asks.store.list()], [undefined, []]);
	assert.equal((await s.ask("auto-report", { session: "m1", report: { reached: ["測試跑完"] } })).ok, true);
	assert.deepEqual([w.file().plans.m1!.tonight, w.file().plans.m1!.reached], [["跑完測試"], ["測試跑完"]]);
});
