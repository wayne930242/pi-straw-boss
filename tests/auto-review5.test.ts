import assert from "node:assert/strict";
import { test } from "node:test";
import { wordsNotice } from "../src/autotext.ts";
import { checkNeed } from "../src/server/needcard.ts";
import { nightRule } from "../src/server/nightrule.ts";
import { ACTS_TEXT, undoes } from "../src/server/undoform.ts";
import { busy, card, MIN, roundWorlds } from "./round-world.ts";

// The fifth review of auto alert (docs/specs/2026-12-25-auto-alert.md): one test for each finding.

const { world } = roundWorlds(), boss = { via: "pi" as const, name: "boss" };
const free = (over: Record<string, unknown> = {}) => card({ q: "索引要重建嗎？", options: ["重建", "等早上"], touches: "none", where: "own", undo: "還原 list.ts", why: "查詢變慢", because: "十分鐘", without: "整晚都慢", ...over });

test("F001: 「系統」 is read as it is written, and 「聯繫」 in both ways", () => {
	for (const q of ["重啟正式系統？", "改線上系統的設定？", "動客戶的系統？", "改生產系統？", "聯繫客戶？", "聯系客戶？", "联系客户？"]) assert.equal(nightRule(checkNeed(free({ q })).card!).go, false, q);
	assert.equal(nightRule(checkNeed(free({ q: "改系統圖示？" })).card!).go, true);
});

test("F002: the morning list names the same card posted again, not another question that came between", async () => {
	const w = world([busy("m1")]), s = w.server();
	s.auto.switchOn(boss);
	const ask = async (need: unknown) => (await s.ask("auto-ask", { session: "m1", need })) as { go?: boolean };
	const held = await ask(free({ undo: "不知道" })), other = await ask(free({ q: "版面要換兩欄嗎？", options: ["兩欄", "一欄"], why: "太長", because: "好讀", without: "照舊", undo: "還原 page.ts" })), again = await ask(free());
	assert.deepEqual([held.go === true, other.go, again.go], [false, true, true]);
	w.at.now += MIN;
	const text = String((s.auto.switchOff(boss) as { report?: string }).report);
	assert.match(text, new RegExp(`- Q1, m1-name: 「索引要重建嗎？」[^\n]*Next it posted Q3 「索引要重建嗎？」: the night rule let it go`));
});

test("F003: the words that come later bring the target with them", () => {
	assert.match(wordsNotice({ until: new Date(2026, 11, 25, 11, 0).toISOString(), words: "晚安", collector: "boss-main" }), /^sb: of this night: boss-main collects it, and he rests until about 11:00\. His words: 「晚安」/);
	assert.match(wordsNotice({ words: "晚安", collector: "boss-main" }), /^sb: of this night: boss-main collects it\. His words/);
});

test("F004: a failed pane lookup never ends the session's requests for the night", async () => {
	const w = world([busy("m1")]), s = w.server(); await s.alert("十一點"); s.auto.switchOn(boss);
	w.at.foreign = async () => () => { throw new Error("no pane reading"); };
	const reply = await s.round.withNight({ ok: true, on: true, own: true }, { session: "m1" });
	assert.deepEqual(reply.night, {}, "without an empty night the receiver would stop asking");
});

test("F005: the acts promise no git command that waits", () => {
	assert.match(ACTS_TEXT, /git revert, reset, checkout, switch or restore; or another command than git's in backticks$/);
	assert.deepEqual([undoes("`git stash pop`"), undoes("`rm src/list-new.ts`"), undoes("`git revert abc1234`")], [false, true, true]);
});
