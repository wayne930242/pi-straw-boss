import assert from "node:assert/strict";
import { test } from "node:test";
import { onNotice, wordsNotice } from "../src/autotext.ts";
import { type AutoIo, runAuto } from "../src/server/autocli.ts";
import { otherTime } from "../src/server/autoround.ts";
import { CARD_SHAPE, CARD_TEXT, WHERE_TEXT } from "../src/server/needcard.ts";
import { alertText, targetText } from "../src/server/roundtext.ts";
import { cliCommand } from "../src/server/version.ts";
import { busy, card, roundWorlds } from "./round-world.ts";

// What each session is told as auto mode begins (boss 2027-01-01 「這邊也要一併修和精簡」): each fact once, in the message that needs it. The form of a card is the answer of `auto ask` itself.

const { world } = roundWorlds();
const SINCE = "2026-12-31T18:17:06.267Z", at = (h: number, m = 0) => new Date(2027, 0, 1, h, m).toISOString();
const night = { until: at(12), words: "/boss auto on 讓大家繼續工作，我要先休息了，大概睡到中午起床", collector: "boss-main" };
/** The bytes of a notice without the path of this checkout, which is another on each computer. */
const bytes = (text: string) => Buffer.byteLength(text.replaceAll(cliCommand(), "sb"));

test("a main's notice says since when, until when, his words and what to do, in at most half the bytes of 0.206; the form of a card is not in it", () => {
	const text = onNotice(SINCE, "main", night);
	assert.match(text, /^sb: auto mode is on since \d\d:\d\d; the boss is away until about 12:00\. His words: 「[^」]*中午起床」 Decide only where his words cover it/);
	assert.ok(text.includes(`\`${cliCommand()} auto ask\``));
	assert.match(text, /Before 12:00 [^.]*`auto report` with \{"reached": \["…"\]\}\.$/);
	for (const none of [CARD_SHAPE, WHERE_TEXT, "`where`", "`undo`", "collect", "auto until", "target"]) assert.ok(!text.includes(none), none);
	assert.ok(bytes(text) <= 590, `${bytes(text)} bytes; 1181 in 0.206`);
	assert.match(onNotice(SINCE, "main"), /the boss is away\. [^]*auto ask[^]* it waits for the morning\.$/, "with no round before it there is no plan to report on");
	assert.match(onNotice(SINCE, "main", { none: true }), /the boss is away\. Decide only where his words cover it, else park it; never wait for him\.$/, "a main of a teammate's device posts no card");
	for (const kind of ["train", "run"] as const) assert.match(onNotice(SINCE, kind, night), /the boss is away until about 12:00\. His words: 「[^」]*」 Decide only where his words cover it, else park it; never wait for him\.$/, kind);
});

test("the session that collects hears what that means, and of the target only when his words name another time", () => {
	const main = onNotice(SINCE, "main", night), text = onNotice(SINCE, "main", { ...night, collects: true });
	assert.equal(text.slice(0, main.length), main);
	assert.match(text.slice(main.length), /^ You collect this night, which means waiting: sb gathers the reports and wakes an idle main that has work\. Start no loop, patrol or nudge\.$/);
	const other = onNotice(SINCE, "main", { ...night, collects: true, retarget: true });
	assert.equal(other.slice(0, text.length), text);
	assert.match(other.slice(text.length), /^ The target is 12:00; if his words mean another time: `auto until 10:00`\.$/);
	assert.match(onNotice(SINCE, "main", { words: "睡到十點", collector: "boss-main", collects: true, retarget: true }), / No target is set; if his words mean a time: `auto until 10:00`\.$/);
	assert.equal(wordsNotice(night), `sb: the boss is away until about 12:00. His words: 「${night.words}」`, "what was not known with the notice, and nothing twice");
	assert.match(wordsNotice({ ...night, collects: true }), /」 You collect this night, which means waiting: [^]* nudge\.$/);
});

test("another time than the target is read from his words, on a clock of 12 hours; in doubt it is one, and with no time there is none", () => {
	const noon = at(12), eleven = at(11), half = at(7, 30);
	for (const [words, until] of [["大概睡到中午起床", noon], ["睡到12:00", noon], ["until noon", noon], ["睡到十一點", eleven], ["晚安，十一點起來", at(23)], ["睡到 11 點", eleven], ["七點半叫我", half], ["7:30", half], ["七點三十分", half], ["back at 11am", eleven], ["晚安", eleven], ["早上八點15", at(8, 15)], ["八點一刻", at(8, 15)], ["睡到早上十一點", eleven], ["下午一點半", at(13, 30)], ["中午十二點", noon], ["半夜兩點", at(2)], ["晚上十二點", at(0)], ["9:15 pm", at(21, 15)], ["13:30", at(13, 30)], ["晚安", undefined]] as const) assert.equal(otherTime(words, until), false, words);
	for (const [words, until] of [["睡到十點", eleven], ["睡到 10 點", eleven], ["until 10:30", eleven], ["十一點半", eleven], ["睡到中午", eleven], ["back at 9 am", eleven], ["十二點睡，十點起來", noon], ["睡八小時", eleven], ["8 hours of sleep", eleven], ["八點15", at(8)], ["八點一刻", at(8)], ["0830", at(8)], ["back at 9", at(8)], ["晚上十點", at(10)], ["22:00", at(10)], ["10 pm", at(10)], ["早上十點", at(22)], ["早點叫我", eleven], ["修好 3 張票，跑 12 個測試", eleven], ["睡到十點", undefined]] as const) assert.equal(otherTime(words, until), true, words);
});

test("the server names the one that collects, and asks for the target anew only for another time", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert("睡到十一點");
	await s.ask("auto-until", { session: "boss", until: "11:00" });
	const night = async (session: string) => (await s.round.withNight({ ok: true, own: true, on: true }, { session })).night as Record<string, unknown>;
	const on = (words: string) => s.auto.switchOn({ via: "pi", name: "boss", requester: { session: "boss", name: "boss-main" }, said: words } as never);
	on("晚安，十一點起來");
	await s.round.settled();
	const [collector, other] = [await night("boss"), await night("m1")];
	assert.deepEqual([collector.collects, collector.retarget, other.collects, other.retarget], [true, undefined, undefined, undefined]);
});

test("`auto ask` with no card or no JSON prints the form, and a refused card comes back with it: the notice leaves nothing out", async () => {
	const said = async (input: string | undefined, error = "") => { const err: string[] = []; await runAuto(["ask"], { env: { PI_INTERCOM_SESSION_ID: "m1" }, input: async () => input, out: () => {}, err: (t) => void err.push(t), ask: async () => ({ ok: false, error }) } as AutoIo); return err.join(""); };
	const times = (text: string, part: string) => text.split(part).length - 1;
	for (const input of [undefined, "", " \n", "{nope"]) for (const part of [CARD_SHAPE, CARD_TEXT]) assert.equal(times(await said(input), part), 1, JSON.stringify(input));
	const w = world([busy("m1")]), s = w.server();
	await s.alert();
	for (const need of [{}, { q: "x" }, card({ undo: "" }), card({ where: "prod" })]) {
		const text = await said(JSON.stringify(need), String((await s.ask("auto-ask", { session: "m1", need })).error));
		assert.match(text, /^Nothing was kept\. Fix these and post it again:\n- /);
		for (const part of [CARD_SHAPE, WHERE_TEXT]) assert.equal(times(text, part), 1, JSON.stringify(need));
		assert.match(text, /`undo`: begin with what one does/);
	}
	assert.equal(await said("{}", "you have 20 open cards"), "you have 20 open cards\n", "another refusal is not about the form");
});

test("the round's own messages leave out what the notice of auto mode says", () => {
	const alert = alertText({ words: "晚安", collector: "boss-main", cli: "sb" });
	assert.ok(alert.includes(CARD_TEXT), "the round asks for cards, so it explains them");
	assert.doesNotMatch(alert, /Once he starts auto mode/);
	assert.match(alert, /waits for the morning[^]*elsewhere[^]*cannot be undone/, "what to ask now");
	assert.equal(alert.split("production, delete, access, money, outside").length, 2, "the list once");
	assert.doesNotMatch(targetText({ until: at(11), words: "晚安", stops: [], cli: "sb" } as never), /reached/);
});
