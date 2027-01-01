import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createAuto } from "../src/auto.ts";
import { onNotice, refusedText } from "../src/autotext.ts";
import { beforeLines, createBossAuto } from "../src/bossauto.ts";
import { AUTO_USAGE } from "../src/server/autocli.ts";
import { createAutoMode } from "../src/server/automode.ts";
import { autoPanel, autoReply } from "../src/server/autoops.ts";
import type { Before, Night } from "../src/server/autoround.ts";
import type { Report } from "../src/server/autotower.ts";
import { CARD_TEXT, PLACES, UNDO_TEXT, WHERE_TEXT } from "../src/server/needcard.ts";
import { cardLines } from "../src/server/nightlist.ts";
import type { Request } from "../src/server/socket.ts";
import { busy, card, MIN, plan, roundWorlds, START } from "./round-world.ts";

// The place of a card (`where`) through the server and its texts, and the faults the third review of auto alert found (docs/specs/2026-12-25-auto-alert.md; findings F003 to F007). The rule's own words are in night-rule.test.ts.

const { world, root } = roundWorlds();
type Server = ReturnType<ReturnType<typeof world>["server"]>;
const boss = { via: "pi" as const, name: "boss" };
/** A card the rule lets go. */
const free = (q: string, over: Record<string, unknown> = {}) => card({ q, why: Array.from(q).reverse().join(""), because: q, without: q, options: [q, Array.from(q).reverse().join("")], touches: "none", where: "own", undo: "換回舊的設定值", ...over });
const ask = async (s: Server, need: Record<string, unknown>, session = "m1") => { const r = await s.ask("auto-ask", { session, need }); assert.equal(r.ok, true, String(r.error)); return { q: (r.card as { q: string }).q, go: r.go === true, say: String(r.say) }; };
const report = () => JSON.parse(readFileSync(join(root(), "auto-report.json"), "utf8")) as Report;

// ---- the place

test("a card without a place, or with one nobody knows, is refused by report and ask alike, with the four explained once and nothing kept", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert();
	const { where: _where, ...bare } = card();
	for (const need of [bare, card({ where: "prod" }), card({ where: [] })]) for (const [cmd, body, line] of [["auto-ask", { need }, /\n- where: /], ["auto-report", { report: plan({ needs: [need, need] }) }, /\n- needs\[0\]\.where: [^]*\n- needs\[1\]\.where: /]] as const) {
		const r = await s.ask(cmd, { session: "m1", ...body });
		assert.equal(r.ok, false);
		assert.match(r.error!, line);
		assert.equal(r.error!.split(WHERE_TEXT).length, 2, cmd);
	}
	assert.deepEqual([s.asks.store.list(), w.file().plans], [[], {}]);
});

test("at night any act elsewhere waits, though its card claims no exception and every word of it is harmless", async () => {
	const w = world([busy("m1")]), s = w.server();
	s.auto.switchOn(boss);
	const held = await ask(s, free("版面要換兩欄嗎？", { where: ["own", "elsewhere"] })), went = await ask(s, free("索引先重建嗎？"));
	assert.deepEqual([held.go, went.go], [false, true]);
	assert.match(held.say, /^It waits for the morning: it changes something elsewhere/);
	assert.deepEqual(w.at.log.filter(([e]) => e === "auto-card").map(([, f]) => f.where), ["own,elsewhere", "own"]);
});

test("every text that asks an agent for a card explains the four places and the form of an undo, one line each; the notice of auto mode leaves that to `auto ask`", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert("晚安");
	const night = { words: "晚安", collector: "boss-main" };
	for (const [name, text] of Object.entries({ alert: w.to("m1")[0]!.text, usage: AUTO_USAGE, refusal: refusedText("2026-12-25T00:00:00Z", "ask_user_question", "main") })) assert.ok(text.includes(`${WHERE_TEXT}\n${UNDO_TEXT}`), name);
	assert.equal(CARD_TEXT, `${WHERE_TEXT}\n${UNDO_TEXT}`);
	assert.equal(UNDO_TEXT, "`undo`: begin with what one does, such as `git revert <commit>` or 還原 <file>; false when there is no way back.");
	for (const line of ["- own: files only your own work uses, and your own unmerged branches, here or remote.", "- ticket: a ticket only your own team reads, its text or its state.", "such as any shared branch,"]) assert.ok(WHERE_TEXT.includes(line), line);
	assert.ok((await s.ask("auto-ask", { session: "m1", need: card({ undo: "" }) })).error!.includes(UNDO_TEXT), "one without an undo is refused with its form");
	assert.equal(WHERE_TEXT.split("\n").length, PLACES.length + 2);
	assert.match(w.to("m1")[0]!.text, /"where": \["elsewhere"\][^]*waits for the morning when it changes something elsewhere/);
	for (const text of [onNotice("2026-12-25T00:00:00Z", "main", night), onNotice("2026-12-25T00:00:00Z", "train", night), refusedText("2026-12-25T00:00:00Z", "ask_user_question", "train")]) assert.doesNotMatch(text, /`where`/, "nor who posts no card");
});

test("the confirm counts the open cards by place, in both languages; an older server's says nothing of it", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert();
	assert.doesNotMatch(beforeLines(s.round.before()!).join("\n"), /Where/);
	for (const [q, where] of [["一？", "own"], ["二？", ["own", "elsewhere"]], ["三？", "elsewhere"]] as const) await s.ask("auto-ask", { session: "m1", need: card({ q, where }) });
	const before = s.round.before()!, { where: _where, ...old } = before;
	assert.ok(beforeLines(before).includes("Where they change something: own (自己的檔案和分支) 2, elsewhere (其他地方) 2."));
	assert.doesNotMatch(beforeLines(old as Before).join("\n"), /Where/);
});

test("a morning list written before cards said where prints elsewhere", () => {
	const row = { q: "Q1", at: new Date(START).toISOString(), by: "m1", question: "版面？" };
	const lines = cardLines({ ruled: [{ ...row, option: "兩欄", undo: "改回一欄" }], open: [{ ...row, recommend: "兩欄", touches: [], undo: true }], plans: [], taken: [{ ...row, touches: [] }], gone: [row] });
	assert.equal(lines.filter((l) => l.startsWith("- Q1") && l.includes("Where: elsewhere (其他地方).")).length, 4);
});

// ---- F003

test("F003: a card of an earlier evening that is taken back tonight stops its like tonight", async () => {
	const w = world([busy("m1")]), s = w.server();
	s.auto.switchOn(boss);
	const held = await ask(s, free("報表的版面用兩欄？", { where: "elsewhere" }));
	s.auto.switchOff(boss);
	w.at.now += 20 * 60 * MIN;
	s.auto.switchOn(boss);
	w.at.now += MIN;
	await s.ask("auto-withdraw", { session: "m1", q: held.q });
	const again = await ask(s, free("報表版面用兩欄吧？"));
	assert.equal(again.go, false);
	assert.match(again.say, /reads like Q1, which was taken back/);
});

// ---- F004

for (const late of [false, true]) {
	test(`F004: a card that closes between two periods is on the next list while no terminal has printed the last${late ? ", also when a server that had not read the round made that list" : ""}`, async () => {
		const w = world([busy("m1"), busy("m2")]), s = w.server();
		s.auto.switchOn(boss);
		await ask(s, free("換嗎？", { where: "elsewhere" }));
		const back = await ask(s, free("放嗎？", { where: "elsewhere" }), "m2");
		w.at.now += 60 * MIN;
		assert.equal(autoPanel(s.auto).set(false, true).status, 200, "off by phone, which shows no card");
		w.at.now += MIN;
		await s.ask("auto-withdraw", { session: "m2", q: back.q });
		w.at.units = [{ key: "boss" }, busy("m2")];
		await s.pass(3 * MIN);
		s.auto.switchOn(boss);
		w.at.now += 60 * MIN;
		if (late) {
			s.round.stop();
			const bare = createAutoMode({ dir: root(), now: () => w.at.now, log: () => {}, night: () => undefined });
			bare.start();
			bare.switchOff(boss);
			assert.equal(report().night, undefined);
			w.server();
		} else autoPanel(s.auto).set(false, true);
		assert.deepEqual([report().night!.gone!.map((r) => r.q), report().night!.taken!.map((r) => r.q)], [["Q1"], ["Q2"]]);
	});
}

test("F004: once a terminal has printed the last list, what closed before the next period is no news of it", async () => {
	const w = world([busy("m1")]), s = w.server();
	s.auto.switchOn(boss);
	const held = await ask(s, free("換嗎？", { where: "elsewhere" }));
	w.at.now += MIN;
	s.auto.switchOff(boss);
	s.auto.printed(report().until);
	w.at.now += MIN;
	await s.ask("auto-withdraw", { session: "m1", q: held.q });
	w.at.now += MIN;
	s.auto.switchOn(boss);
	w.at.now += MIN;
	s.auto.switchOff(boss);
	assert.deepEqual([report().night, report().unread], [undefined, undefined]);
});

// ---- F005

/** `/boss auto on` against this server, with `yes` typed at every dialog; `step` runs while each is open. */
async function confirms(s: Server, step: (i: number) => Promise<unknown>, answer: (i: number) => boolean = () => true) {
	const drawn: { kind: string; text: string; rows?: string[] }[] = [], told: string[] = [];
	const run = createBossAuto({ pi: { getSessionName: () => "boss" }, cfg: { env: {} }, s: {}, guiDir: root(), me: () => "boss", tell: (t: string) => void told.push(t) } as never, { ask: async (r: Record<string, unknown>) => autoReply(s.auto, r as Request, undefined, s.round)! } as never);
	const asked = async (d: (typeof drawn)[number]) => { drawn.push(d); await step(drawn.length); return answer(drawn.length); };
	await run("on", { hasUI: true, ui: { confirm: (title: string, text: string) => asked({ kind: "confirm", text: `${title}\n${text}` }), select: async (text: string, rows: string[]) => ((await asked({ kind: "select", text, rows })) ? "Yes" : rows[0]) } } as never);
	return { drawn, told };
}
test("F005: a report or a send while the confirm is open leaves his yes standing", async () => {
	const w = world([busy("m1"), busy("m2")]), s = w.server();
	await s.alert();
	await s.ask("auto-until", { session: "boss", until: "11:00" });
	const { drawn } = await confirms(s, () => s.ask("auto-report", { session: "m1", report: plan({ until: "07:00" }) }));
	assert.deepEqual([drawn.length, s.auto.view().on], [1, true]);
});
test("F005: drawn again it is a choice with No first, so an Enter typed for the old text starts nothing", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert();
	const { drawn, told } = await confirms(s, (i) => (i === 1 ? s.ask("auto-ask", { session: "m1", need: card() }) : Promise.resolve()), (i) => i === 1);
	assert.deepEqual([drawn.map((d) => d.kind), drawn[1]!.rows, s.auto.view().on], [["confirm", "select"], ["No", "Yes"], false]);
	assert.match(drawn[1]!.text, /^Start auto mode\?\n[^]*Something changed while this was open[^]*1 card still open/);
	assert.match(told.at(-1)!, /Auto mode was not started/);
});

// ---- F006

/** A session's own part of auto mode against a server that cannot say whose pane it is until `ready`; its timer never fires here. */
async function slow(ready: (asked: number) => boolean, o: { env?: Record<string, string>; silent?: boolean } = {}) {
	const auto = createAutoMode({ dir: root(), now: () => START, log: () => {} }), texts: string[] = [], handlers = new Map<string, (e: unknown, c?: unknown) => unknown>();
	auto.start();
	let asked = 0;
	const night = (): Night => (ready(++asked) ? { words: "睡到十一點", collector: "boss-main" } : {});
	const kit = { pi: { on: (e: string, h: (e: unknown, c?: unknown) => unknown) => void handlers.set(e, h), sendMessage: (m: { content: string }) => void texts.push(m.content) }, cfg: { env: o.env ?? {}, now: () => START, adoptMs: 3_600_000 }, s: { isTrain: false, ui: undefined }, guiDir: root(), me: () => "m1" };
	const guard = createAuto(kit as never, { ask: async (r) => (r.cmd === "auto-check" ? { ok: true, own: auto.check(r.rev, r.hash), on: true, ...(auto.view().on ? { night: night() } : {}) } : { ok: true }) as never, silent: () => o.silent === true });
	return { auto, texts, asked: () => asked, /** As its timer looks, every two seconds. */ looks: async (n: number) => { for (let i = 0; i < n; i++) await guard.poll(); } };
}

test("F006: after 30 late replies a session asks on, once a minute, until it has his words", async () => {
	const x = await slow((n) => n > 33);
	x.auto.switchOn(boss);
	await x.looks(31);
	assert.equal(x.asked(), 31, "every two seconds for a minute");
	await x.looks(60);
	assert.deepEqual([x.asked(), x.texts.length], [33, 1], "then once in 30 looks");
	await x.looks(60);
	assert.deepEqual([x.asked(), x.texts.length], [34, 2], "and no more once it has them");
	assert.match(x.texts[1]!, /睡到十一點/);
});
test("F006: it stops asking when auto mode ends, and a subagent or an ally run, which is told nothing of the night, never asks on", async () => {
	const x = await slow(() => false);
	x.auto.switchOn(boss);
	await x.looks(3);
	x.auto.switchOff(boss);
	await x.looks(100);
	assert.equal(x.asked(), 3);
	for (const o of [{ env: { PI_SUBAGENT_ID: "k1" } }, { silent: true }]) {
		const y = await slow(() => false, o);
		y.auto.switchOn(boss);
		await y.looks(3);
		assert.equal(y.asked(), 1, JSON.stringify(o));
		y.auto.switchOff(boss);
	}
});

// ---- F007

test("F007: a card he answered in its pane and its main then took back is not called undecided", async () => {
	const w = world([busy("m1")]), s = w.server();
	s.auto.switchOn(boss);
	const held = await ask(s, free("換嗎？", { where: "elsewhere" }));
	w.at.now += MIN;
	await s.ask("auto-withdraw", { session: "m1", q: held.q });
	const text = String((s.auto.switchOff(boss) as { report?: string }).report);
	assert.match(text, /Questions their asker took back \(1\); each closed with no answer on the card:/);
	assert.doesNotMatch(text, /nobody has decided/);
});
