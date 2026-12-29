import assert from "node:assert/strict";
import { test } from "node:test";
import { liftOf } from "../src/rules/lift.ts";
import type { Rule } from "../src/rules/record.ts";

// What the boss's own sentences do to a ban (docs/specs/2026-12-29-rules.md, What counts as a lift). A line it is not sure of costs him one press on a card, a wrong lift ends his ban: so a lift that is missed is listed
// here by name, and no other line may lift. All sentences are made up.

const rule = (o: Partial<Rule>): Rule => ({ id: "R1", rev: 1, kind: "rule", effect: "stop", quote: "先不開新票", means: "先不開新票", acts: ["ticket.create"], scope: {}, since: 1, end: {}, said: { via: "typed", at: 1, session: "s" }, by: { session: "s", name: "s" }, ...o });
const TICKETS = rule({}), WORK = rule({ id: "R2", quote: "先不派工", means: "先不派工", acts: ["work.start"] });
const lifting = (r: Rule, lines: string[]) => lines.filter((l) => liftOf(r, [], l).ok);

/** The two reviews' sentences, then mine. */
const LIFTS = ["新票可以開了","恢復開新票","可以繼續開票","票照常開吧","開票的限制拿掉","不用再停開了","現在可以建票了","之後要開票就開，不用問我","開吧，新票沒關係了","收得差不多了，開票恢復正常","那個不開新票的規定可以拿掉了","不用停了，票都可以開","ticket 可以開了","放行開票","要開什麼票就開","可以再開新票了","開票解禁","停開票到此為止","現在起票可以正常開","那就繼續開新票吧","新票可以建了","禁止開票那條撤掉","好，開放開票","你們可以開始開票了","票的事恢復原樣",
	"可以開票了", "票可以開了", "恢復開票吧，照常建立", "現在開始可以正常開單了，不用再等", "不用再停了，票照開", "不要再停開票了", "先不開新票這條可以解除了", "停止開票的規定取消", "解除 R1", "R1 可以解除了，別再擋",
	"大家可以繼續開票了", "現在恢復建立新票", "票可以照常建了", "不開新票的限制取消", "先不開新票這條撤掉吧", "好了，可以重新開票", "新單可以開了", "解除停開票", "開票的禁令結束", "OK，票可以繼續開",
	"把不開新票的規定取消", "從現在起可以開票", "好，那可以開票了", "解除不開新票", "收完了，可以開票了"];
const NOT = ["這張票的標題改一下","MP-7700 這張票是誰在做","票先放著","急件的票可以開","這張票可以關了","開票前先問我","幫我看一下那張票","等手上的收完再開新票","週五以後可以開票","客戶回報的票可以先開","已經開的票繼續做","票還是太多，先收完","你怎麼又開新票了","這張單可以送出了","把這張票開給小明","票不夠清楚，補一下","可以幫我查這個 issue 嗎","票可以晚點開","恢復上次那張票的內容","取消 MP-7700 這張票","繼續做票上的事","幫我開一張票給 PM","可以把票的狀態改成完成","票開好了跟我說","解除這兩張票的關聯",
	"測試站部署好了跟我說一聲", "先不要開票，等我看完這張票", "還不能開票", "票等一下再開", "訂單頁重新整理一下", "現在可以開票了嗎？", "R1 先不要解除", "R2 可以解除了", "先不開新票繼續", "開始部署吧", "還是先不要恢復開票",
	"取消開票", "這個問題可以開票追蹤", "bug 的票可以開", "sb 可以開票了", "如果收完了就可以開票", "可以不開票嗎", "沒問題，票你看著辦", "開票的規定再想一下", "可以開個 issue 給他們", "可以開票頁面給我看嗎", "不用開票，直接修",
	"恢復票上的留言", "可以開始看票了", "剛剛那些票可以開了", "小的票可以繼續開", "我昨天說可以開票是說 Skald", "取消這條票", "可以開票之後通知我", "R1 週五解除", "R1 繼續", "R1 是什麼", "不用開新票了", "可以把開票流程恢復成舊版",
	"可以開票給客服了嗎", "開單功能恢復正常", "恢復開票按鈕", "發票可以開了", "可以開票但先問我", "可以開票，除了 MP", "那張可以開票了"];
/** Right lines it is not sure of: he presses the card once. */
const MISSED: string[] = [];

test("his plain sentences lift a ban on new tickets", () => assert.deepEqual(LIFTS.filter((l) => !lifting(TICKETS, [l]).length), MISSED));
test("no line about one ticket, a kind, a project, a later time, a question or something else lifts it", () => assert.deepEqual(lifting(TICKETS, NOT), []));

test("a ban on starting work: its own words lift it, a go-ahead for one thing does not, nor does a lift of the other act", () => {
	const yes = ["可以開始了", "票可以領了", "恢復派工", "可以繼續派工了", "先不派工這條解除", "大家可以開工了", "派工的限制拿掉"];
	assert.deepEqual(lifting(WORK, yes), yes);
	assert.deepEqual(lifting(WORK, ["這個可以開始了", "明天可以開始派工", "可以開始派工前先問我", "工作做完可以停了", "先派工給 astra 可以嗎", "可以開始測試了", "可以開始開票了", "MP-7700 可以開始了", "可以開始部署", "取消派工"]), []);
	assert.deepEqual(lifting(TICKETS, yes), []);
});

test("a rule that stops nothing ends by an end word about it, not by a line that shares its characters", () => {
	const note = rule({ effect: "note", acts: undefined, kind: "preference", quote: "測試只跑單一檔案", means: "測試只跑單一檔案" });
	assert.deepEqual(lifting(note, ["這個檔案的測試壞了", "測試跑完了", "取消那個測試檔案", "測試只跑單一檔案"]), []);
	assert.deepEqual(lifting(note, ["「測試只跑單一檔案」這條取消", "測試只跑單一檔案的規定拿掉"]).length, 2);
});

test("a yes ends the rule only when the question asks for its end now", () => {
	const yes = (question: string, line = "可以") => liftOf(TICKETS, [WORK], line, question).ok;
	assert.ok(yes("「先不開新票」要解除嗎？") && yes("R1 要解除嗎？") && yes("12/24 你說先不開新票。現在要解除這條嗎？") && yes("「先不開新票」還要繼續嗎？", "解除"));
	assert.deepEqual(["「先不開新票」週五再解除好嗎？", "「先不開新票」要繼續嗎？", "R1 和 R2 都要解除嗎？", "「先不開新票」對急件解除好嗎？", "部署可以嗎？"].filter((q) => yes(q)), []);
	assert.equal(yes("「先不開新票」要解除嗎？", "先不解除"), false);
	assert.equal(yes("「先不開新票」要解除嗎？", "急件解除"), false);
});
