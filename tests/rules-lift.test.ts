import assert from "node:assert/strict";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { bob, remoteMessage } from "./link/remote-world.ts";
import { RuleWorld, type Talker } from "./rules-world.ts";

// What ends a rule of the boss, and what cannot bring it back (docs/specs/2026-12-29-rules.md, His words): the review of slice 1, F001, F004, F005, F007 and F008. The sentences are the reviewer's.

let w: RuleWorld;
beforeEach(() => { w = new RuleWorld(); });
afterEach(() => w.stopAll());
const TICKETS = { action: "add", quote: "先不開新票", means: "先不開新票", acts: ["ticket.create"] }, WORK = { action: "add", quote: "先不派工", means: "先不派工", acts: ["work.start"] };
const main = async (id = "main-1", at = "A") => { const m = await w.main(id, { pane: `w${at}:p1`, tab: `w${at}:t1` }); await m.a.promote(); return m; };
const says = async (m: Talker, text: string) => { w.now += 60_000; await m.says(text); };
const answers = async (m: Talker, question: string, answer: string) => { w.now += 60_000; await m.answers(question, answer); };
const lift = (m: Talker, quote: string, id = "R1") => m.rule({ action: "lift", id, quote });
/** A main that holds R1 against new tickets. */
const banned = async (more: object[] = []) => { const m = await main(); for (const r of [TICKETS, ...more] as { quote: string }[]) { await says(m, r.quote); await m.rule(r as never); } return m; };

test("F004: a ban stated as a tab's first words stands by itself; a bare yes still does not", async () => {
	const m = await main();
	await says(m, "先不開新票");
	assert.match(await m.rule(TICKETS), /Recorded R1/);
	const other = await main("main-2", "B");
	await says(other, "好，就這樣");
	await assert.rejects(other.rule({ ...WORK, quote: "好，就這樣" }), /says nothing without the question/);
});

test("F004, F010: a plain sentence of his lifts the ban; one that is no lift does not, and the refusal names the card to ask with", async () => {
	const m = await banned();
	await says(m, "這張票的標題改一下");
	await assert.rejects(lift(m, "這張票的標題改一下"), /do not say that R1 .*ask_user_question.*「先不開新票」.*two options/s);
	assert.equal(w.rule("R1").ended, undefined);
	await says(m, "可以開票了");
	assert.match(await lift(m, "可以開票了"), /lifted everywhere/);
});

test("F010: the card's press is the lift, and its other option is not", async () => {
	const m = await banned();
	await answers(m, "你說過「先不開新票」，要在所有分頁解除嗎？", "先維持");
	await assert.rejects(lift(m, "先維持"), /do not say/);
	await answers(m, "你說過「先不開新票」，要在所有分頁解除嗎？", "全部解除");
	assert.match(await lift(m, "全部解除"), /lifted/);
});

test("F010: a partial permission is no lift: the refusal names the exception he gave, or says there is none and the ban stands", async () => {
	const m = await main();
	await says(m, "先不開新票");
	await m.rule({ ...TICKETS, exceptions: [{ text: "急件", urgent: true }, { text: "客戶回報" }] });
	await says(m, "客戶回報的票可以先開");
	await assert.rejects(lift(m, "客戶回報的票可以先開"), /exception 2 「客戶回報」.*"action":"except","id":"R1","exception":2/s);
	await says(m, "Skald 的票可以開");
	await assert.rejects(lift(m, "Skald 的票可以開"), /names no such exception.*stands/s);
	assert.equal(w.rule("R1").ended, undefined);
});

test("F005: an answer lifts the one rule its question names, by id or by his words, and only when it asks for the end", async () => {
	const m = await banned([WORK]);
	await answers(m, "R1 要解除嗎？", "解除");
	await assert.rejects(lift(m, "解除", "R2"), /do not say that R2/);
	await answers(m, "R1 和 R2 都要解除嗎？", "可以");
	await assert.rejects(lift(m, "可以"), /do not say that R1/, "one yes for two rules");
	await answers(m, "「先不開新票」還要繼續嗎？", "要");
	await assert.rejects(lift(m, "要"), /do not say that R1/, "a yes to go on");
	await answers(m, "「先不開新票」可以解除了嗎？", "可以");
	assert.match(await lift(m, "可以"), /lifted/);
});

test("several rules that fit his words: refused with their names, so he is asked once", async () => {
	const m = await main(), scope = (p: string) => ({ projects: [p] });
	await says(m, "先不開新票");
	await m.rule({ ...TICKETS, scope: scope(w.r.ttt) });
	await says(m, "sb 也先不開新票");
	await m.rule({ ...TICKETS, quote: "sb 也先不開新票", scope: scope(w.r.sb) });
	await says(m, "可以開票了");
	await assert.rejects(lift(m, "可以開票了"), /R1 .*R2 /s);
	await says(m, "R1 可以解除了");
	assert.match(await lift(m, "R1 可以解除了"), /lifted/);
});

test("F001: an ended ban does not come back from words he said before its end, in this tab or another; his own undo of the lift brings it back", async () => {
	const m = await main(), other = await main("main-2", "B");
	await says(other, "這週都先不要開新票");
	await says(m, "先不開新票。做到一半的先收完。");
	await m.rule({ ...TICKETS, quote: "先不開新票。" });
	await says(m, "可以開票了");
	await lift(m, "可以開票了");
	await assert.rejects(m.rule({ ...TICKETS, quote: "先不開新票。做到一半的先收完。" }), /R1 .*ended .*new words/s);
	await assert.rejects(other.rule({ ...TICKETS, quote: "這週都先不要開新票" }), /R1 .*ended .*new words/s);
	assert.equal(w.file()!.rules.length, 1);
	await m.a.command("rule undo R1");
	assert.deepEqual([w.rule("R1").ended, w.rule("R1").past?.[0]?.why, w.rule("R1").quote], [undefined, "lifted", "先不開新票。"], "back in force with its id, words and history");
	assert.ok(await m.block("team_work", { action: "create", title: "x" }));
	await assert.rejects(lift(m, "可以開票了"), /last 24 hours, after/, "the words of the lift he took back do not lift again");
	await m.a.command("rule undo R1");
	assert.equal(w.rule("R1").ended?.why, "undone");
	await assert.rejects(other.rule({ ...TICKETS, quote: "這週都先不要開新票" }), /R1 .*ended/s);
	await says(other, "還是先不開新票好了");
	assert.match(await other.rule({ ...TICKETS, quote: "還是先不開新票好了" }), /Recorded R2/);
	assert.match(await says2(m, "rule undo R1"), /R1/);
	assert.equal(w.rule("R1").ended?.why, "undone", "a rule he never stated stays gone");
});
const says2 = async (m: Talker, line: string) => (await m.a.command(line), m.a.notices.at(-1)!.text);

test("undo of a lift is refused while another stop covers the same act there", async () => {
	const m = await banned();
	await says(m, "可以開票了"); await lift(m, "可以開票了");
	await says(m, "還是先不開新票好了");
	await m.rule({ ...TICKETS, quote: "還是先不開新票好了" });
	assert.match(await says2(m, "rule undo R1"), /R2/);
	assert.equal(w.rule("R1").ended?.why, "lifted");
});

test("each entry says when and how it last changed, in his words where there are some", async () => {
	const m = await banned();
	assert.deepEqual(w.rule("R1").changed, { at: w.now, how: "said", words: "先不開新票" });
	await says(m, "可以開票了"); await lift(m, "可以開票了");
	assert.deepEqual(w.rule("R1").changed, { at: w.now, how: "said", words: "可以開票了" });
	w.now += 1000;
	await m.a.command("rule undo R1");
	assert.deepEqual(w.rule("R1").changed, { at: w.now, how: "command" });
});

test("F007: his line names the scope and, for a short answer, the question; the line of a lift names the way back", async () => {
	const m = await main(), last = () => m.a.notices.at(-1)!.text;
	await answers(m, "部署到測試站可以嗎？", "可以");
	await m.rule({ action: "add", quote: "可以", means: "全部專案都不開新票", acts: ["ticket.create"] });
	assert.ok(/部署到測試站可以嗎？/.test(last()) && /every session|所有分頁/.test(last()), last());
	await m.a.command("rule undo R1");
	await says(m, "這個專案先不派工，等我回來");
	await m.rule({ ...WORK, quote: "這個專案先不派工，等我回來", scope: { projects: [w.r.ttt], mains: ["main-1"] } });
	assert.ok(last().includes("ttt") && last().includes("main-1 main"), last());
	await says(m, "R2 解除"); await lift(m, "R2 解除", "R2");
	assert.match(last(), /\/boss rule undo R2/);
});

test("F008: a main nobody knows and a folder that is not there are refused with the ones that fit; a unique board name counts", async () => {
	const m = await main();
	await says(m, "先不開新票");
	await assert.rejects(m.rule({ ...TICKETS, scope: { mains: ["sb lead"] } }), /sb lead.*main-1 main/s);
	w.board("m-5", "sb lead"); w.board("m-6", "Twin"); w.board("m-7", "twin");
	await assert.rejects(m.rule({ ...TICKETS, scope: { mains: ["twin"] } }), /2 mains are named twin.*m-6.*m-7|2 mains are named twin.*m-7.*m-6/s);
	await assert.rejects(m.rule({ ...TICKETS, scope: { projects: ["/nope/at/all"] } }), /\/nope\/at\/all/);
	await assert.rejects(m.rule({ ...TICKETS, scope: { paths: [join(w.r.ttt, "nope")] } }), /nope/);
	assert.equal(w.file()?.rules.length ?? 0, 0);
	await m.rule({ ...TICKETS, scope: { mains: ["main-1 main", "SB lead"] } });
	assert.deepEqual([w.rule("R1").scope.mains, w.rule("R1").mainNames], [["main-1", "m-5"], ["main-1 main", "sb lead"]]);
});

test("F009: a teammate's turn records and lifts nothing", async () => {
	const m = await banned();
	await says(m, "可以開票了");
	await m.a.fire("message_start", { message: remoteMessage(bob) });
	await assert.rejects(lift(m, "可以開票了"), /teammate/);
	await assert.rejects(m.rule({ ...WORK, quote: "可以開票了" }), /teammate/);
	assert.equal(w.rule("R1").ended, undefined);
});

test("F011: his newest ban counts though the lift was recorded after he said it, and one line may end a rule and set another", async () => {
	const m = await banned();
	await says(m, "可以開票了");
	await says(m, "等等，還是先不開新票");
	w.now += 60_000;
	await lift(m, "可以開票了");
	assert.match(await m.rule({ ...TICKETS, quote: "等等，還是先不開新票" }), /Recorded R2/);
	const both = "R2 解除，改成 ttt 這個專案先不開新票";
	await says(m, both);
	w.now += 60_000;
	await lift(m, both, "R2");
	assert.match(await m.rule({ ...TICKETS, quote: both, scope: { projects: [w.r.ttt] } }), /Recorded R3/);
});

test("F011: a ban he states again before the old one expires holds after it", async () => {
	const m = await main();
	await says(m, "先不開新票");
	await m.rule({ ...TICKETS, until: new Date(w.now + 10 * 60_000).toISOString() });
	await says(m, "新票還是先不要開，等我回來");
	w.now += 20 * 60_000;
	assert.match(await m.rule({ ...TICKETS, quote: "新票還是先不要開，等我回來" }), /Recorded R2/);
	const other = await main("main-2", "B");
	assert.equal(typeof (await other.block("team_work", { action: "create", title: "x" })), "string");
});

test("a ban he took back in the same tab before anyone recorded it is not recorded from the older words", async () => {
	const m = await main();
	await says(m, "先不開新票");
	await says(m, "可以開票了");
	await assert.rejects(m.rule(TICKETS), /took it back.*可以開票了/s);
	await says(m, "先不開新票");
	assert.match(await m.rule(TICKETS), /Recorded R1/, "the same words, said again");
});

test("F011: one card may end a rule and state another in its next question", async () => {
	const m = await banned();
	w.now += 60_000;
	await answers(m, "「先不開新票」要解除嗎？", "全部解除");
	await m.answers("ttt 要不要先不開新票？", "ttt 先不開新票");
	await lift(m, "全部解除");
	assert.match(await m.rule({ ...TICKETS, quote: "ttt 先不開新票", scope: { projects: [w.r.ttt] } }), /Recorded R2/);
});
