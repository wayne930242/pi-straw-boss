import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { AUTO_FILE, readAuto, seal } from "../src/autostate.ts";
import { updateMemory } from "../src/server/towermemory.ts";
import { bob, remoteMessage } from "./link/remote-world.ts";
import { until } from "./fakes.ts";
import * as ops from "../src/server/ruleops.ts";
import { changeRules, pressRule, ruleReply } from "../src/server/ruleops.ts";
import { RuleWorld, type Talker } from "./rules-world.ts";

// What ends a rule of the boss, and what cannot bring it back (docs/specs/2026-12-29-rules.md, His words): the review of slice 1, F001, F004, F005, F007 and F008. The sentences are the reviewer's.

let w: RuleWorld;
beforeEach(() => { w = new RuleWorld(); });
afterEach(() => w.stopAll());
const TICKETS = { action: "add", quote: "先不開新票", means: "先不開新票", acts: ["ticket.create"] }, WORK = { action: "add", quote: "先不派工", means: "先不派工", acts: ["work.start"] };
const main = async (id = "main-1", at = "A") => { const m = await w.main(id, { pane: `w${at}:p1`, tab: `w${at}:t1` }); await m.a.promote(); return m; };
const says = async (m: Talker, text: string) => { w.now += 60_000; await m.says(text); };
const answers = async (m: Talker, question: string, answer: string) => { w.now += 60_000; await m.answers(question, answer); };
const lift = (m: Talker, id = "R1") => m.rule({ action: "lift", id });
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

test("F001: an ended ban does not come back from words he said before its end, in this tab or another; his own undo of the lift brings it back", async () => {
	const m = await main(), other = await main("main-2", "B");
	await says(other, "這週都先不要開新票");
	await says(m, "先不開新票。做到一半的先收完。");
	await m.rule({ ...TICKETS, quote: "先不開新票。" });
	await says(m, "可以開票了");
	await lift(m);
	await assert.rejects(m.rule({ ...TICKETS, quote: "先不開新票。做到一半的先收完。" }), /R1 .*ended .*new words/s);
	await assert.rejects(other.rule({ ...TICKETS, quote: "這週都先不要開新票" }), /R1 .*ended .*new words/s);
	assert.equal(w.file()!.rules.length, 1);
	await m.a.command("rule undo R1");
	assert.deepEqual([w.rule("R1").ended, w.rule("R1").past?.[0]?.why, w.rule("R1").quote], [undefined, "lifted", "先不開新票。"], "back in force with its id, words and history");
	assert.ok(await m.block("team_work", { action: "create", title: "x" }));
	await assert.rejects(lift(m), /No line he typed ends R1/, "the words of the lift he took back do not lift again");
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
	await says(m, "可以開票了"); await lift(m);
	await says(m, "還是先不開新票好了");
	await m.rule({ ...TICKETS, quote: "還是先不開新票好了" });
	assert.match(await says2(m, "rule undo R1"), /R2/);
	assert.equal(w.rule("R1").ended?.why, "lifted");
});

test("each entry says when and how it last changed, in his words where there are some", async () => {
	const m = await banned();
	assert.deepEqual(w.rule("R1").changed, { at: w.now, how: "said", words: "先不開新票", by: "main-1 main" });
	await says(m, "可以開票了"); await lift(m);
	assert.deepEqual(w.rule("R1").changed, { at: w.now, how: "said", words: "可以開票了", by: "main-1 main" });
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
	await says(m, "R2 解除"); await lift(m, "R2");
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
	await assert.rejects(lift(m), /teammate/);
	await assert.rejects(m.rule({ ...WORK, quote: "可以開票了" }), /teammate/);
	assert.equal(w.rule("R1").ended, undefined);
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


/** The card his main asks for, once its dialog is drawn. */
async function asking(m: Talker, more: object = {}) {
	const done = m.rule({ action: "ask", id: "R1", ...more }), n = m.a.dialogs.length;
	await until(() => m.a.dialogs.length > n && !m.a.dialogs.at(-1)!.settled, "the card is drawn");
	const d = m.a.dialogs.at(-1)!, options = d.second as string[];
	return { done, d, options, pick: async (start: string) => (d.settle(options.find((o) => o.startsWith(start))), await done) };
}
const CREATE = { action: "create", title: "x" };
const part = (ticket: string) => ({ scope: { tickets: [ticket] } });

test("G01: his later press opens only one ticket, despite an earlier whole lift", async () => {
	w.openTower();
	const m = await banned();
	await says(m, "可以開票");
	w.now++;
	await (await asking(m, part("MP-1"))).pick("3)");
	await assert.rejects(lift(m), /No line he typed/);
});

test("G04: each undo removes just the latest card exception or typed opening", async () => {
	w.openTower();
	const m = await main();
	await says(m, "先不開新票也不派工");
	await m.rule({ ...TICKETS, quote: "先不開新票也不派工", acts: [...TICKETS.acts, ...WORK.acts], exceptions: ["原本的例外"] });
	await (await asking(m, part("MP-1"))).pick("3)");
	await says(m, "可以開票"); await lift(m);
	await (await asking(m, part("MP-2"))).pick("3)");
	for (const [count, acts] of [[2, 1], [2, 2], [1, 2]]) {
		await m.a.command("rule undo R1");
		const r = w.rule("R1");
		assert.deepEqual([r.ended, r.except?.length, r.acts?.length], [undefined, count, acts]);
	}
});

test("G02: taking work back by ticket, order or start cancels permission", async () => {
	const m = await banned([WORK]);
	for (const line of ["先別接單", "票先不要接", "先不要接新票", "先別開始", "先不要動工", "先別接 Ticket", "Issue 先放著"]) {
		await says(m, "可以派工"); await says(m, line);
		await assert.rejects(lift(m, "R2"), /No line he typed/, line);
	}
});

test("G03: replaces repeats a plain ban but preserves a different end, exception or scope", async () => {
	const m = await banned();
	for (const [quote, more] of [["還是先不開新票", {}], ["這週先不開新票", {}], ["月底前先不開新票", { until: "2026-12-31" }], ["先不開新票，急件除外", { exceptions: ["急件"] }], ["這邊先不開新票", part("MP-1")]] as const) {
		await says(m, quote); await m.rule({ ...TICKETS, quote, replaces: "R1", ...more });
	}
	assert.deepEqual(w.file()!.rules.map(r => r.quote), [TICKETS.quote, "月底前先不開新票", "先不開新票，急件除外", "這邊先不開新票"]);
});

test("G06: ending a rule on a settled card closes its newer card too", async () => {
	w.openTower();
	const m = await banned(), c = await asking(m);
	c.d.settle(undefined); await c.done;
	updateMemory(w.slot, "wA", w.now, memory => {
		const at = new Date(w.now).toISOString();
		Object.assign(memory.entries[0]!, { state: "resolved", ended: at, settled: { by: "main-1", name: "main", quote: "先等等", where: "pane", at } });
	});
	const next = await asking(m);
	const result = await w.press("wA", { op: "press", id: "W1", act: "choose", option: 0 }, "phone");
	next.d.settle(undefined); await next.done;
	assert.equal(result.status, 200);
	assert.deepEqual(w.cards().map(e => e.state), ["resolved", "resolved"]);
});

test("G05: keep pauses repeat requests for ten minutes but not a new part", async () => {
	w.openTower();
	const m = await banned();
	await (await asking(m)).pick("2)");
	const ask = () => ruleReply({ slot: w.slot, now: () => w.now }, { cmd: "rule", op: "ask", session: "main-1", args: { id: "R1" } } as never);
	assert.equal(ask()?.ok, false);
	await (await asking(m, part("MP-1"))).pick("2)");
	assert.equal(ask()?.ok, false);
	w.now += 600_000;
	assert.equal(ask()?.ok, true);
});

test("a whole typed line lifts; anything beside it is refused in one line with the one call to make", async () => {
	const m = await banned();
	await says(m, "可以開票，標題先給我看");
	await assert.rejects(lift(m), (e: Error) => /No line he typed ends R1 .*Call boss_rule \{"action":"ask","id":"R1"\}: sb asks him\.$/.test(e.message) && !e.message.includes("\n"));
	await says(m, "好，可以開票了！");
	assert.match(await lift(m), /lifted everywhere/);
	assert.deepEqual([w.rule("R1").ended!.said!.via, w.rule("R1").changed!.words], ["typed", "好，可以開票了！"]);
});

test("F015: no answer to an agent's own question lifts, whatever it says", async () => {
	const m = await banned();
	for (const [q, a] of [["R1 要解除嗎？", "解除"], ["「先不開新票」要解除嗎？", "R1 解除"], ["「先不開新票」還在生效。測試站的維護模式要解除嗎？", "解除"], ["可以開票嗎？", "可以開票"]] as const) {
		await answers(m, q, a);
		await assert.rejects(lift(m), /"action":"ask"/, a);
	}
	assert.equal(w.rule("R1").ended, undefined);
});

test("sb's own card: its words are the rule's, his press ends the rule in every tab, and the card and the tower have nothing left to do", async () => {
	w.openTower();
	const other = await main("main-2", "B"), m = await banned();
	const c = await asking(m, { question: "部署可以嗎？", options: ["解除"] });
	assert.ok(c.d.title.includes("先不開新票") && c.d.title.includes("R1") && !c.d.title.includes("部署"), c.d.title);
	assert.deepEqual(c.options.map((o) => o.slice(0, 2)).slice(0, 2), ["1)", "2)"]);
	assert.equal(c.options.filter((o) => /^\d\)/.test(o)).length, 2);
	assert.match(await c.pick("1)"), /He ended R1, everywhere/);
	assert.equal(await other.block("team_work", CREATE), undefined);
	assert.deepEqual([w.cards()[0]!.state, w.events], ["resolved", []]);
	await m.a.command("rule undo R1");
	assert.ok(await other.block("team_work", CREATE), "and his undo brings it back");
});

test("keeping it on the card keeps the ban and outranks an older line; words typed there reach the agent and lift nothing (F016, F017)", async () => {
	w.openTower();
	const m = await banned();
	await says(m, "可以開票");
	w.now += 60_000;
	assert.match(await (await asking(m)).pick("2)"), /R1 stands/);
	await assert.rejects(lift(m), /No line he typed/, "he kept it after that line");
	w.now += 600_000;
	const c = await asking(m);
	c.d.settle(c.options.find((o) => /^Reply|^回覆/.test(o)));
	assert.match(await c.done, /replied to the tower: "typed"[\s\S]*R1 stands[\s\S]*not a lift/);
	assert.equal(w.rule("R1").ended, undefined);
});

test("a part the caller names is the third option: it passes by itself, the ban stands for the rest", async () => {
	w.openTower();
	const m = await banned();
	const c = await asking(m, { scope: { projects: [w.r.sb] } });
	assert.match(c.options[2]!, /^3\) .*pi-straw-boss/);
	assert.match(await c.pick("3)"), /R1 stands, and lets this through: pi-straw-boss/);
	assert.ok(await m.block("team_work", CREATE));
	m.a.cwd = w.r.sb;
	assert.equal(await m.block("team_work", CREATE), undefined);
});

test("one open card per rule on this computer: a second tab gets the same one, the page's press ends both, and a lift by command closes it", async () => {
	w.openTower();
	const other = await main("main-2", "B"), m = await banned();
	const a = await asking(m), b = await asking(other);
	assert.equal(w.cards().length, 1);
	const pressed = await w.press("wA", { op: "press", id: w.cards()[0]!.id, act: "choose", option: 0 }, "phone");
	assert.equal(pressed.status, 200);
	assert.deepEqual([w.rule("R1").ended!.why, w.rule("R1").changed!.how], ["lifted", "phone"]);
	assert.match(w.sent.join("\n"), /^main-1: /, "its raiser is told");
	assert.match(await b.pick("2)"), /He ended R1/, "a later press changes nothing");
	a.d.settle(undefined);
	assert.match(await a.done, /He ended R1/);
	await m.a.command("rule undo R1");
	void (await asking(m)).done.catch(() => {});
	await m.a.command("rule lift R1");
	assert.deepEqual(w.cards().map((e) => e.state), ["resolved", "resolved"]);
	m.a.dialogs.at(-1)!.settle(undefined);
});

test("nobody at the pane: the card stays for the page and the phone; with no tower at all he is asked to type the command", async () => {
	const m = await banned();
	await assert.rejects(m.rule({ action: "ask", id: "R1" }), /No tower runs here.*\/boss rule lift R1/);
	w.openTower();
	(m.a as unknown as { ctx: { hasUI: boolean } }).ctx.hasUI = false;
	assert.match(await m.rule({ action: "ask", id: "R1" }), /not shown here.*R1 stands/s);
	assert.equal(w.cards()[0]!.state, "open");
});

test("F017: a ban said again, here, in another tab, or recorded a second time, outranks the older line", async () => {
	const other = await main("main-2", "B"), m = await banned();
	await says(m, "可以開票");
	await says(other, "還是先不開新票");
	await assert.rejects(lift(m), /a later line of his speaks of it again/);
	await says(m, "可以開票");
	await says(m, "這週不要再開票");
	assert.match(await m.rule({ ...TICKETS, quote: "這週不要再開票" }), /R1 says this already.*noted/);
	await assert.rejects(lift(m), /No line he typed/);
	assert.equal(w.file()!.rules.length, 1);
	await says(m, "可以開票");
	assert.match(await lift(m), /lifted/);
});

test("R6-F001: a plain repeat of a ban with an exception is noted before it is refused, so the older line ends nothing", async () => {
	const m = await main();
	await says(m, "先不開新票，急件除外");
	await m.rule({ ...TICKETS, quote: "先不開新票，急件除外", exceptions: ["急件"] });
	await says(m, "可以開票");
	await answers(m, "還要維持先不開新票嗎？", "繼續維持");
	await assert.rejects(m.rule({ ...TICKETS, quote: "繼續維持" }), /R1 already stops this there.*replaces.*noted/s);
	assert.equal(w.rule("R1").again, w.now);
	await assert.rejects(lift(m), /No line he typed/);
	await says(m, "先不開新票，也不派工");
	const before = w.rule("R1").again;
	await assert.rejects(m.rule({ ...TICKETS, quote: "先不開新票，也不派工", acts: ["ticket.create", "work.start"] }), (e: Error) => /already stops this/.test(e.message) && !/noted/.test(e.message));
	assert.equal(w.rule("R1").again, before, "a wider ban is no repeat of this one");
});

test("R6-F002: after keep, his own typed words about the rule bring the card back at once; other words do not", async () => {
	w.openTower();
	const m = await banned();
	await (await asking(m)).pick("2)");
	const ask = () => ruleReply({ slot: w.slot, now: () => w.now }, { cmd: "rule", op: "ask", session: "main-1", args: { id: "R1" } } as never);
	await says(m, "午餐吃什麼");
	assert.match(JSON.stringify(ask()), /He just kept R1.*\/boss rule lift R1/);
	await says(m, "剛剛按錯了，可以開票沒關係");
	assert.equal(ask()?.ok, true);
});

test("F018: a form for one act ends a ban on two for that act alone; his undo puts it back", async () => {
	const m = await main();
	await says(m, "先停一下，不開新票也不派工");
	await m.rule({ action: "add", quote: "先停一下，不開新票也不派工", means: "不開新票也不派工", acts: ["ticket.create", "work.start"] });
	await says(m, "可以派工了");
	assert.match(await lift(m), /R1 goes on, for new tickets alone/);
	assert.ok(await m.block("team_work", CREATE));
	assert.equal(await m.block("team_work", { action: "start", ticket: "KEY-1" }), undefined);
	await assert.rejects(m.rule({ action: "add", quote: "先停一下，不開新票也不派工", means: "先不派工", acts: ["work.start"] }), /new words/);
	await m.a.command("rule undo R1");
	assert.deepEqual([w.rule("R1").acts, w.rule("R1").ended], [["ticket.create", "work.start"], undefined]);
	assert.ok(await m.block("team_work", { action: "start", ticket: "KEY-1" }));
	await assert.rejects(lift(m), /No line he typed/);
});

test("an undo that another ban stands in the way of changes nothing", async () => {
	const m = await main();
	await says(m, "先停一下，不開新票也不派工");
	await m.rule({ action: "add", quote: "先停一下，不開新票也不派工", means: "不開新票也不派工", acts: ["ticket.create", "work.start"] });
	await says(m, "可以派工了"); await lift(m);
	await says(m, WORK.quote); await m.rule(WORK);
	const before = JSON.stringify(w.file());
	assert.match(await says2(m, "rule undo R1"), /R2/);
	assert.equal(JSON.stringify(w.file()), before);
});

test("two bans a form fits: refused with both ids; the line with the id says which", async () => {
	const m = await main();
	await says(m, "先不開新票"); await m.rule({ ...TICKETS, scope: { projects: [w.r.ttt] } });
	await says(m, "sb 也先不開新票"); await m.rule({ ...TICKETS, quote: "sb 也先不開新票", scope: { projects: [w.r.sb] } });
	await says(m, "可以開票了");
	await assert.rejects(lift(m), /fit R1 and R2/);
	await says(m, "解除 R1、R2");
	await lift(m); assert.match(await lift(m, "R2"), /lifted/);
});

test("a card open when its session ends is taken down, and stays for the page", async () => {
	w.openTower();
	const m = await banned(), c = await asking(m);
	await m.a.fire("session_shutdown", { reason: "reload" });
	assert.match(await c.done, /R1 stands/);
	assert.deepEqual([c.d.settled, w.cards()[0]!.state], [true, "open"]);
});

test("R4-F001: a rule recorded with replaces stands beside a ban and never ends or narrows it; both hold, and undo of a lift is not in the way of the other", async () => {
	const other = await main("main-2", "B"), m = await banned(), blocked = async () => assert.ok(await other.block("team_work", { action: "create", title: "x" }));
	const lines = [["開票的規定寫在哪份文件？", {}], ["這張票的標題太長了", { kind: "preference" }], ["先把測試修好，就可以開票", {}], ["先不開新票，只到等一下", { acts: ["ticket.create"], until: new Date(w.now + 20 * 60_000).toISOString() }], ["先不開新票，只限 MP-1", { acts: ["ticket.create"], scope: { tickets: ["MP-1"] } }]] as const;
	for (const [quote, more] of lines) {
		await says(m, quote);
		assert.match(await m.rule({ action: "add", quote, means: quote, replaces: "R1", ...more }), /^Recorded R\d.*R1 stays in force.*boss_rule \{"action":"ask","id":"R1"\}/, quote);
		assert.equal(w.rule("R1").ended, undefined, quote);
		await blocked();
	}
	await answers(m, "「先不開新票」要改成只限 ttt 嗎？", "先不開新票，只限 ttt");
	await m.rule({ ...TICKETS, quote: "先不開新票，只限 ttt", scope: { projects: [w.r.ttt] }, replaces: "R1" });
	assert.deepEqual([w.rule("R1").ended, w.rule("R1").replacedBy, w.file()!.rules.filter((r) => r.replaces).length], [undefined, undefined, 0]);
	w.now += 30 * 60_000;
	await blocked();
	await m.a.command("rule lift R1");
	assert.equal(w.rule("R1").ended?.why, "lifted");
	await m.a.command("rule undo R1");
	assert.equal(w.rule("R1").ended, undefined, "the narrower ban beside it did not take its place");
});

const pref = { action: "add", kind: "preference", scope: {}, quote: "測試只跑單一檔案", means: "測試只跑單一檔案" };
test("later answers lift preferences without a card; undo invalidates that answer", async () => {
	const m = await main();
	await says(m, pref.quote); await m.rule(pref);
	const request = { action: "lift", id: "R1", quote: "不要了" };
	await assert.rejects(m.rule(request), /No message/);
	await answers(m, "還要嗎？", request.quote);
	assert.match(await m.rule(request), /lifted everywhere/);
	assert.equal(w.rule("R1").ended?.said?.via, "answer");
	assert.equal(w.cards().length, 0);
	await m.a.command("rule undo R1");
	await assert.rejects(m.rule(request));
});
test("unrelated words replace a preference; only its recorder can withdraw it and erase its words", async () => {
	const m = await main(), n = await main("main-2", "B");
	await says(m, pref.quote); await m.rule(pref);
	const quote = "換一個完全不同的方式來處理吧";
	await says(m, quote); await m.rule({ ...pref, quote, means: quote, replaces: "R1" });
	const objection = { action: "withdraw", id: "R2", quote: "這不是偏好" };
	await says(n, objection.quote); await assert.rejects(n.rule(objection));
	await says(m, objection.quote); await m.rule(objection);
	assert.equal(w.rule("R2"), undefined);
	assert.ok(!JSON.stringify(w.file()).includes(quote));
	await assert.rejects(m.rule({ ...pref, quote, means: quote }), /deleted/);
});
test("a rule without acts still needs strict lift", async () => {
	const m = await main(); await says(m, pref.quote); await m.rule({ ...pref, kind: "rule" });
	await says(m, "不要了"); await assert.rejects(m.rule({ action: "lift", id: "R1", quote: "不要了" }), /No line he typed/);
});

test("replaces still ends a rule or preference that stops nothing", async () => {
	const m = await main();
	await says(m, "測試只跑單一檔案就好");
	await m.rule({ action: "add", kind: "preference", quote: "測試只跑單一檔案就好", means: "測試只跑單一檔案" });
	await says(m, "測試改成整套都跑");
	assert.match(await m.rule({ action: "add", kind: "preference", quote: "測試改成整套都跑", means: "測試整套都跑", replaces: "R1" }), /Recorded R2/);
	assert.deepEqual([w.rule("R1").ended?.why, w.rule("R1").replacedBy, w.rule("R2").replaces], ["replaced", "R2", "R1"]);
});

const week = 7 * 86_400_000;
const review = () => ops.reviewOpenRules(w.slot, w.now, "en");
test("stale review presses fail and the current revision gets a usable card", async () => {
	w.openTower(); await banned(); w.now += week; review();
	w.now += 1000;
	changeRules(w.stateDir, (f) => Object.assign(f.rules[0]!, { rev: 2, means: "先不開新票，急件除外", changed: { at: w.now, how: "page" } }));
	const press = (id: string) => w.press("wA", { op: "press", id, act: "choose", option: 0 }, "phone");
	assert.equal((await press("W1")).status, 409);
	w.now += week; review();
	assert.equal((await press("W2")).status, 200); assert.equal(w.rule("R1").ended?.why, "lifted");
});
test("RK-F002: a used exception neither voids the weekly card nor raises another; his own edit starts seven new days", async () => {
	w.openTower(); const m = await main();
	await says(m, "先不開新票，客戶問題除外"); await m.rule({ ...TICKETS, quote: "先不開新票，客戶問題除外", exceptions: ["客戶問題"] });
	w.now += week; review();
	await m.rule({ action: "except", id: "R1", exception: 1, for: "x", why: "y" });
	for (let i = 0; i < 3; i++) w.now += 60_000, review();
	assert.deepEqual(w.cards().map((e) => [e.id, e.state]), [["W1", "open"]]);
	changeRules(w.stateDir, (f) => Object.assign(f.rules[0]!, { rev: 9, changed: { at: w.now, how: "page" } }));
	w.now += week - 1; review(); assert.equal(w.cards().length, 1);
	w.now++; review(); assert.equal(w.cards().filter((e) => e.state === "open").length, 1); assert.equal(w.cards().length, 2);
});
test("RK-F002: a press on the weekly card still counts after an exception was used", async () => {
	w.openTower(); const m = await main();
	await says(m, "先不開新票，客戶問題除外"); await m.rule({ ...TICKETS, quote: "先不開新票，客戶問題除外", exceptions: ["客戶問題"] });
	w.now += week; review();
	await m.rule({ action: "except", id: "R1", exception: 1, for: "x", why: "y" });
	assert.equal((await w.press("wA", { op: "press", id: "W1", act: "choose", option: 0 }, "phone")).status, 200);
	assert.equal(w.rule("R1").ended?.why, "lifted");
});
test("RK-F003: while he is away in auto mode the weekly question waits for him", async () => {
	w.openTower(); await banned(); w.now += week;
	const file = join(w.stateDir, AUTO_FILE);
	writeFileSync(file, JSON.stringify(seal({ v: 1, rev: 1, on: true, since: new Date(w.now).toISOString(), by: { via: "pi", name: "boss" } })));
	assert.equal(readAuto(w.stateDir).kind, "ok", "the fixture reads as auto mode on");
	review(); assert.deepEqual([w.cards().length, w.rule("R1").review], [0, undefined]);
	rmSync(file); review(); assert.equal(w.cards().length, 1);
});
test("RK-F001: a preference never ends a rule, and taking back what replaced an entry brings that entry back", async () => {
	const m = await main();
	await says(m, pref.quote); await m.rule({ ...pref, kind: "rule" });
	await says(m, "測試報告用中文寫");
	await assert.rejects(m.rule({ ...pref, quote: "測試報告用中文寫", means: "測試報告用中文寫", replaces: "R1" }), /R1 is a rule.*"action":"ask","id":"R1"/);
	assert.equal(w.rule("R1").ended, undefined);
	await says(m, "測試改成整套都跑"); await m.rule({ ...pref, kind: "rule", quote: "測試改成整套都跑", means: "測試整套都跑", replaces: "R1" });
	assert.equal(w.rule("R1").ended?.why, "replaced");
	assert.match(await says2(m, "rule undo R2"), /R1/);
	assert.equal(w.rule("R1").ended, undefined);
});
test("RK-F001: withdrawing a preference brings back the one it replaced", async () => {
	const m = await main();
	await says(m, pref.quote); await m.rule(pref);
	await says(m, "測試都用英文寫"); await m.rule({ ...pref, quote: "測試都用英文寫", means: "測試都用英文寫", replaces: "R1" });
	await says(m, "我沒有這樣說"); assert.match(await m.rule({ action: "withdraw", id: "R2", quote: "我沒有這樣說" }), /R1 is in force again/);
	assert.deepEqual([w.rule("R2"), w.rule("R1").ended, w.rule("R1").replacedBy], [undefined, undefined, undefined]);
	assert.ok(!JSON.stringify(w.file()).includes("測試都用英文寫"));
});
test("RK-F006: an empty end on a preference is none, and a wrong one names all three forms", async () => {
	const m = await main();
	await says(m, pref.quote); await m.rule({ ...pref, until: "" }); assert.deepEqual(w.rule("R1").end, {});
	await says(m, WORK.quote); await assert.rejects(m.rule({ ...WORK, until: "soon" }), /2026-12-31.*event:.*lift/);
});
test("legacy servers see no actionable weekly choice; restart after lapse recovers delivery", async () => {
	w.openTower(); await banned(); w.now += week; review();
	const raw = JSON.parse(readFileSync(join(w.slot.dir, "tower", "wA", "memory.json"), "utf8"));
	assert.equal(raw.entries[0].card, undefined); assert.equal(w.cards()[0]!.card?.type, "choice");
	changeRules(w.stateDir, (f) => delete f.rules[0]!.review);
	w.now += 2 * 86_400_000; review(); assert.equal(w.cards().length, 1);
});
test("no tower defers review without a health error", async () => {
	await banned(); w.now += week; review(); assert.equal(w.rule("R1").review, undefined);
	w.openTower(); review(); assert.equal(w.cards().length, 1);
});
test("one seven-day review per open rule, never preferences or dated or event rules; keep restarts the clock", async () => {
	w.openTower(); const m = await banned();
	await says(m, pref.quote); await m.rule(pref);
	for (const until of ["event:release", new Date(w.now + 4 * week).toISOString()]) {
		const quote = `wait until ${until}`; await says(m, quote); await m.rule({ action: "add", quote, means: quote, until });
	}
	w.now = w.rule("R1").since + week - 1; review(); assert.equal(w.cards().length, 0);
	w.now++; review(); review(); assert.deepEqual(w.cards().map((e) => e.rule?.id), ["R1"]);
	assert.equal(w.rule("R1").ended, undefined);
	w.now += 1000;
	assert.equal((await w.press("wA", { op: "press", id: "W1", act: "choose", option: 1 }, "phone")).status, 200);
	w.now += week - 1; review(); assert.ok(!w.cards().some((e) => e.state === "open"));
	w.now++; review(); const next = w.cards().find((e) => e.state === "open")!;
	await w.press("wA", { op: "press", id: next.id, act: "choose", option: 0 }, "gui");
	assert.equal(w.rule("R1").ended?.why, "lifted");
});
test("review can set a date; an unanswered reminder never repeats or ends a rule", async () => {
	w.openTower(); await banned([WORK]); w.now += week; review();
	assert.equal(w.cards()[0]!.card?.options?.length, 3);
	await w.press("wA", { op: "press", id: "W1", act: "choose", option: 2 }, "phone");
	assert.equal(w.rule("R1").end.at, w.now + week);
	w.now += 2 * week; review(); assert.equal(w.rule("R2").ended, undefined);
	assert.equal(w.cards().filter((e) => e.rule?.id === "R2").length, 1);
});

test("R4-F002: a card he left for a day, for 8 days, or in a tower that closed is closed, and a new one is put to him", async () => {
	w.openTower();
	const m = await banned();
	let c = await asking(m);
	for (const hours of [25, 8 * 24]) {
		c.d.settle(undefined);
		await c.done;
		const before = w.cards().at(-1)!.id;
		w.now += hours * 3_600_000;
		c = await asking(m);
		const open = w.cards().filter((e) => e.state === "open");
		assert.equal(open.length, 1, `${hours} h`);
		assert.notEqual(open[0]!.id, before, `${hours} h`);
	}
	c.d.settle(undefined);
	await c.done;
	w.moveTower();
	c = await asking(m);
	assert.deepEqual([w.cards("wA").filter((e) => e.state === "open").length, w.cards("wB").filter((e) => e.state === "open").length], [0, 1]);
	assert.match(await c.pick("1)"), /He ended R1, everywhere/);
});

test("R4-F003: the part he let through on the card is checked by code alone: no agent declares it, and the refusal does not offer it", async () => {
	w.openTower();
	const m = await banned();
	await (await asking(m, { scope: { projects: [w.r.sb] } })).pick("3)");
	await assert.rejects(m.rule({ action: "except", id: "R1", exception: 1, for: "x", why: "y" }), /Exception 1 .*by itself.*"action":"ask"/);
	const why = (await m.block("team_work", CREATE))!;
	assert.doesNotMatch(why, /"action":"except"/);
	assert.match(why, /Keep it on your todo list/);
	changeRules(w.stateDir, (f) => void (f.rules[0]!.uses = [{ id: "u1", at: w.now, session: "main-1", exception: 1, for: "x", why: "y" }]));
	assert.ok(await m.block("team_work", CREATE), "a use an older sb recorded opens nothing");
});

test("R4-F004: any later line that names the act's thing and is no open form cancels the older form", async () => {
	const m = await banned([WORK]);
	for (const [id, open, later] of [["R2", "可以派工", ["暫停派工", "先不要派", "先停派工", "先別接工作"]], ["R1", "可以開票", ["禁止開票", "先不要建票", "票先不要開", "新票先別開", "先停止開新票", "R1 先留著"]]] as const) for (const line of later) {
		await says(m, open);
		await says(m, line);
		await assert.rejects(lift(m, id), new RegExp(`No line he typed ends ${id}`), line);
	}
	await says(m, "可以開票");
	await says(m, "先不派工");
	await says(m, "好，可以派工了");
	assert.match(await lift(m), /R1 is lifted/, "a line about the other act is no matter");
	assert.match(await lift(m, "R2"), /R2 is lifted/);
});

test("R4-F006: a press on a part with a long name goes through, and a second one adds nothing twice", async () => {
	w.openTower();
	const m = await banned(), tickets = Array.from({ length: 14 }, (_, i) => `PROJECT-${1000 + i}`), c = await asking(m, { scope: { tickets } });
	assert.ok(c.options[2]!.includes("…"), c.options[2]);
	assert.match(await c.pick("3)"), /lets this through/);
	assert.deepEqual([w.cards()[0]!.state, w.rule("R1").except?.map((e) => e.scope)], ["resolved", [{ tickets }]]);
	pressRule(w.slot, w.now, w.cards()[0]!.rule!, 2, "gui", undefined, "x");
	assert.equal(w.rule("R1").except!.length, 1);
});

test("what he let through by a press is not banned again by older words of his that another main brings", async () => {
	w.openTower();
	const m = await banned(), n = await w.main("main-9", { pane: "wA:p9", tab: "wA:t9" }), old = "真的先不要開新票";
	for (const x of [m, n]) await x.a.promote();
	await says(n, old);
	const c = await asking(m, { scope: { tickets: ["PROJECT-1"] } });
	await c.pick("3)");
	await assert.rejects(n.rule({ action: "add", quote: old, means: "不開新票", acts: ["ticket.create"], replaces: "R1" }), /He changed what R1 covers/);
	assert.equal(w.rule("R1").ended, undefined);
});
test("RC-F001: words from before his undo do not end the rule it brought back", async () => {
	const m = await main();
	await says(m, pref.quote); await m.rule({ ...pref, kind: "rule" });
	await says(m, "測試改成整套都跑。測試報告也要附。"); await m.rule({ ...pref, kind: "rule", quote: "測試改成整套都跑。", means: "測試整套都跑", replaces: "R1" });
	assert.equal(w.rule("R1").ended?.why, "replaced");
	w.now += 1000; await says2(m, "rule undo R2");
	await m.rule({ ...pref, kind: "rule", quote: "測試報告也要附。", means: "測試報告要附", replaces: "R1" }).then(() => assert.fail("older words ended it"), (e: Error) => assert.match(e.message, /R1/));
	assert.equal(w.rule("R1").ended, undefined);
});
test("RC-F002: a partial lift leaves an agent's own card about the rest of the ban", async () => {
	w.openTower(); const m = await main(), quote = "先不開新票也不開工";
	await says(m, quote); await m.rule({ ...TICKETS, quote, means: quote, acts: ["ticket.create", "work.start"] });
	changeRules(w.stateDir, (f) => { f.rules[0]!.review = { kept: w.now }; });
	(m.a as unknown as { ctx: { hasUI: boolean } }).ctx.hasUI = false; // the card stays open for the page
	await m.rule({ action: "ask", id: "R1", ...part("MP-1") });
	const open = () => w.cards().filter((e) => e.state === "open").length;
	assert.equal(open(), 1);
	await says(m, "可以開票了"); await m.rule({ action: "lift", id: "R1", quote: "可以開票了", acts: ["ticket.create"] });
	assert.deepEqual([w.rule("R1").acts, open()], [["work.start"], 1]);
});
