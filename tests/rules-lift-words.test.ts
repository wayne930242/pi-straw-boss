import assert from "node:assert/strict";
import { test } from "node:test";
import { cancels, liftOf } from "../src/rules/lift.ts";
import type { Rule } from "../src/rules/record.ts";

// Which typed lines end a ban by themselves (docs/specs/2026-12-29-rules.md, Lifting): a closed list of whole lines. Every other sentence, right or wrong, costs him one press on sb's card. OTHERS holds the made-up
// sentences of three reviews, lifts and no lifts alike: none of them is judged.

const ban = (id: string, ...acts: string[]): Rule => ({ id, effect: "stop", acts, means: "先不開新票", quote: "先不開新票" }) as Rule;
const R1 = ban("R1", "ticket.create"), WORK = ban("R2", "work.start"), BOTH = ban("R1", "ticket.create", "work.start");
const WHOLE = ["可以開票","可以開新票","可以開單","開放開票","恢復開票","恢復開新票","可以繼續開票","解除開票限制","可以開票了","可以開票了！","好，可以開票了","OK 可以開新票吧","那可以開單了喔","可以恢復開票了","都可以開","R1 解除","r1 取消了","R1結束","解除 R1","可以解除 R1 了","解除 R2、R1","取消R1和R2","lift R1","好，開放開票","好，那可以開票了"];
const OTHERS = ["新票可以開了","票照常開吧","開票的限制拿掉","不用再停開了","現在可以建票了","之後要開票就開，不用問我","開吧，新票沒關係了","收得差不多了，開票恢復正常","那個不開新票的規定可以拿掉了","不用停了，票都可以開","ticket 可以開了","放行開票","要開什麼票就開","可以再開新票了","開票解禁","停開票到此為止","現在起票可以正常開","那就繼續開新票吧","新票可以建了","禁止開票那條撤掉","你們可以開始開票了","票的事恢復原樣","票可以開了","恢復開票吧，照常建立","現在開始可以正常開單了，不用再等","不用再停了，票照開","不要再停開票了","先不開新票這條可以解除了","停止開票的規定取消","R1 可以解除了，別再擋","大家可以繼續開票了","現在恢復建立新票","票可以照常建了","不開新票的限制取消","先不開新票這條撤掉吧","好了，可以重新開票","新單可以開了","解除停開票","開票的禁令結束","OK，票可以繼續開","把不開新票的規定取消","從現在起可以開票","解除不開新票","收完了，可以開票了","這張票的標題改一下","MP-7700 這張票是誰在做","票先放著","急件的票可以開","這張票可以關了","開票前先問我","幫我看一下那張票","等手上的收完再開新票","週五以後可以開票","客戶回報的票可以先開","已經開的票繼續做","票還是太多，先收完","你怎麼又開新票了","這張單可以送出了","把這張票開給小明","票不夠清楚，補一下","可以幫我查這個 issue 嗎","票可以晚點開","恢復上次那張票的內容","取消 MP-7700 這張票","繼續做票上的事","幫我開一張票給 PM","可以把票的狀態改成完成","票開好了跟我說","解除這兩張票的關聯","測試站部署好了跟我說一聲","先不要開票，等我看完這張票","還不能開票","票等一下再開","訂單頁重新整理一下","現在可以開票了嗎？","R1 先不要解除","R2 可以解除了","先不開新票繼續","開始部署吧","還是先不要恢復開票","取消開票","這個問題可以開票追蹤","bug 的票可以開","sb 可以開票了","如果收完了就可以開票","可以不開票嗎","沒問題，票你看著辦","開票的規定再想一下","可以開個 issue 給他們","可以開票頁面給我看嗎","不用開票，直接修","恢復票上的留言","可以開始看票了","剛剛那些票可以開了","小的票可以繼續開","我昨天說可以開票是說 Skald","取消這條票","可以開票之後通知我","R1 週五解除","R1 繼續","R1 是什麼","不用開新票了","可以把開票流程恢復成舊版","可以開票給客服了嗎","開單功能恢復正常","恢復開票按鈕","發票可以開了","可以開票但先問我","可以開票，除了 MP","那張可以開票了","R1 不用解除","我沒說 R1 解除","R1 解除了沒","先把測試修好，就可以開票","可以開票，標題先給我看","把票恢復","恢復不開新票的規定","不用解除","解除 Skald","解除","單可以接了","開始工作的狀態恢復","開票","開票。","可以開票？","可以","好","R12 解除","解除 R2"];

test("the closed list of whole lines ends the ban", () => assert.deepEqual(WHOLE.filter((l) => !liftOf(R1, [], l)?.all), []));
test("no other line does", () => assert.deepEqual(OTHERS.filter((l) => liftOf(R1, [], l)), []));
test("a form ends its own act alone, and 都可以開 only a rule that stands alone", () => {
	assert.deepEqual([liftOf(BOTH, [], "可以派工了"), liftOf(BOTH, [], "可以開票"), liftOf(R1, [], "可以派工"), liftOf(WORK, [], "可以開票")], [{ acts: ["work.start"] }, { acts: ["ticket.create"] }, undefined, undefined]);
	assert.deepEqual([liftOf(BOTH, [], "都可以開"), liftOf(BOTH, [WORK], "都可以開"), liftOf(R1, [WORK], "可以開票")], [{ all: true }, { fits: [WORK] }, { all: true }]);
	assert.equal(liftOf({ ...R1, effect: "note", acts: undefined }, [], "可以開票"), undefined);
});
test("a later line cancels an open form when it names the act's thing, the ban or its id, and is no open form", () => {
	const ticket = ["ticket.create"], work = ["work.start"];
	assert.deepEqual(["還是先不開新票", "先停開新票", "禁止開票", "先不要建票", "票先不要開", "先停止開新票", "這張票先放著", "別再開單", "R1 先不要解除"].filter((l) => !cancels(R1, ticket, l)), []);
	assert.deepEqual(["暫停派工", "先不要派", "先停派工", "先停工", "先別接工作", "先不要開始新工作"].filter((l) => !cancels(WORK, work, l)), []);
	assert.deepEqual(["可以開票", "好，恢復開票吧", "R1 解除", "部署好了", "先不派工"].filter((l) => cancels(R1, ticket, l)), []);
	assert.equal(cancels(BOTH, ticket, "先不派工"), false, "the line about the other act");
});
