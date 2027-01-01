import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { afterEach, test } from "node:test";
import { writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { createAutoCollect } from "../src/autocollect.ts";
import { digestOf } from "../src/owners.ts";
import { callControl } from "../src/server/socket.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Component, visibleWidth } from "@earendil-works/pi-tui";
import { underBoss } from "../src/autoscope.ts";
import type { AskRecord } from "../src/server/askstore.ts";
import { settle, World } from "./fakes.ts";
import { ServerWorld, until } from "./server-world.ts";

const tab = "\t", prev = "\x1b[Z", send = "SEND", enter = "\r", esc = "\x1b", down = "\x1b[B", up = "\x1b[A", pg = "\x1b[6~";
const card = (n: number, project = "甲專案"): AskRecord => ({
	v: 1, kind: "need", n, id: `id-${n}`, state: "open", blocking: false, since: 1, digest: `digest-${n}`, subject: "NOT THE QUESTION", asker: { session: `m${n}`, name: `main-${n}`, workspaceLabel: project },
	questions: [{ question: `要改第${n}頁嗎？`, options: ["原樣", "修改"] }], need: { why: "字太小", because: "會比較好讀", touches: [], where: ["own", "test"], recommend: 1, undo: "還原 page.ts", without: "維持原樣" },
});
const worlds: World[] = [];
afterEach(async () => { for (const world of worlds.splice(0)) await world.stopAll(); forget(); });
async function terminal(count = 14, locale = "zh_TW.UTF-8", world = new World(), id = "boss") {
	if (!worlds.includes(world)) worlds.push(world);
	const requests: Record<string, unknown>[] = [], ticks = new Map<() => void, number>(), due = new Map<() => void, number>(), cards = Array.from({ length: count }, (_, i) => card(i + 1, i < 6 ? "甲專案" : "乙專案"));
	const state = { /** The waits of a second workspace that is called Alpha too. */ namesake: undefined as unknown[] | undefined, rows: 24, now: Date.now(), auto: false, lost: false, face: false, typed: false, settle: undefined as { ok: boolean; [key: string]: unknown } | undefined, fail: "", late: 0, hold: undefined as Promise<void> | undefined, round: { id: "r", state: "collecting", words: [{ text: "睡到十一點" }], collector: { session: "boss" }, until: new Date(2026, 11, 26, 11).toISOString() }, waits: [] as Record<string, unknown>[], headWaits: [] as Record<string, unknown>[], reply: undefined as { ok: boolean; [key: string]: unknown } | undefined };
	const ask = async (r: Record<string, unknown>) => {
		requests.push(r);
		if (r.cmd === "gui-lan-face" && r.typed) return { ok: true, typed: state.typed };
		if (r.cmd === "auto-settle") return state.settle ?? { ok: true, q: r.q, name: "main-1", say: `${String(r.q)} said` };
		if (r.cmd === "gui-lan-face") { state.face = r.open === true; return { ok: true, face: "F" }; }
		if (r.cmd === "auto-alert") { state.round.words.push({ text: String(r.words) }); return { ok: true, amended: true, telling: ["Alice", "Bob"], round: state.round, cli: "node cli.mjs" }; }
		if (r.cmd === "auto-round") return state.lost ? { ok: false, error: "no server" } : { ok: true, round: structuredClone(state.round), cards: structuredClone(cards), asked: 36, reported: 23, open: cards.length };
		if (r.cmd === "boss-waits" && state.late) { state.now += state.late; state.late = 0; }
		if (r.cmd === "boss-waits") return { ok: true, auto: { on: state.auto }, towers: [...(state.headWaits.length ? [{ workspace: "head", label: "head tower", head: true, waits: state.headWaits }] : []), { workspace: "wA", label: "Alpha", waits: state.waits }, ...(state.namesake ? [{ workspace: "wB", label: "Alpha", waits: state.namesake }] : [])] };
		if (r.cmd === "auto-answer") await state.hold;
		if (r.cmd === "auto-answer") return { ok: true, results: (r.answers as AskRecord[]).map(({ id }) => id === state.fail ? { id, status: 409, reason: "answered elsewhere" } : { id, status: 200, outcome: "accepted" }) };
		if (r.cmd === "tower-memory") return { ok: true, status: 200, body: {} };
		if (r.cmd === "tower-event" || r.cmd === "head-event") return state.reply ?? { ok: true, queued: "e1", answered: r.answers };
		return { ok: true };
	};
	const a = world.agent({ id, pane: "wA:p1", tab: "wA:t1", env: { LC_ALL: locale }, ui: true, deps: { ask, now: () => state.now, face: { every: (fn, ms) => (ticks.set(fn, ms), due.set(fn, state.now + ms), () => void ticks.delete(fn)) } } });
	a.terminalEditor();
	let component: Component | undefined, protectedHere = false;
	a.ui.custom = (factory: Parameters<ExtensionContext["ui"]["custom"]>[0]) => new Promise(resolve => {
		protectedHere = state.face && underBoss();
		component = factory({ requestRender() {}, terminal: state } as never, { fg: (_: string, s: string) => s, bg: (_: string, s: string) => s, bold: (s: string) => s } as never, {} as never, v => { component = undefined; resolve(v); }) as Component;
	});
	await a.start(); await a.promote();
	const draw = (width = 80) => { const lines = component!.render(width); assert.ok(lines.length <= 24 && lines.every(l => visibleWidth(l) <= width), lines.join("\n")); return lines.join("\n"); };
	// As Node's intervals: one that is late, because a test moved the clock itself (the process stood still), runs once and does not catch up.
	const pause = (ms = 1000) => {
		const end = state.now + ms, soon = () => [...ticks].filter(([, delay]) => delay <= 1000).map(([fn, delay]) => ({ fn, delay, at: due.get(fn)! })).sort((a, b) => a.at - b.at)[0];
		for (let next = soon(); next && next.at <= end; next = soon()) {
			state.now = Math.max(state.now, next.at);
			due.set(next.fn, state.now + Math.max(1, next.delay)); next.fn();
			if (component) draw();
		}
		state.now = end;
		if (component) draw();
	};
	const blocked = () => a.emitted.filter(([name]) => name === "herdr:blocked").map(([, payload]) => payload as { active: boolean; label?: string });
	return { a, state, cards, requests, ticks, draw, pause, blocked, get component() { return component; },
		tick: async () => { for (const f of [...ticks.keys()]) f(); await settle(); },
		open: async (tool?: AbortSignal | true) => {
			const done = tool ? a.tool("boss_wait_ask", { answer: "NOT MY WORDS", replies: [{ choices: [0] }] }, { signal: tool === true ? undefined : tool }) : a.command("auto ask");
			await Promise.race([until(() => !!component, "decision sheet"), done]);
			assert.ok(component, `sheet not opened: ${a.notices.at(-1)?.text}`); assert.ok(protectedHere); draw(); return { done };
		},
		/** `send`: what the confirmation on screen names, once he has read it for over a second. */
		key: (...keys: string[]) => {
			const press = (key: string) => { component!.handleInput!(key); pause(50); };
			for (const key of keys) {
				if (key !== send) { press(key); continue; }
				pause(1100);
				if (/❯ 1\. (?:返回修改|Back to edit)/.test(draw())) press(down);
				press(enter);
			}
		},
		notes: () => a.notices.map(n => n.text).join("\n"),
		sends: () => requests.filter(r => ["auto-answer", "tower-memory", "tower-event", "head-event"].includes(String(r.cmd))),
		answers: () => requests.find(r => r.cmd === "auto-answer")?.answers as { id: string; digest: string; answerId: string; replies?: unknown[]; cancel?: boolean }[],
	};
}

test("card tabs show the question, advance to the next unanswered tab and review by project before a partial send", async () => {
	const t = await terminal(7), { done } = await t.open();
	assert.match(t.draw(), /□ Q1 .*□ Q2 .*✓ Submit/); assert.match(t.draw(), /❯ 1\. 修改（建議）/);
	t.key(tab, "2"); assert.match(t.draw(), /要改第3頁嗎？/); t.key(prev, prev, "1");
	assert.match(t.draw(), /要改第3頁嗎？/); t.key(prev, prev, prev);
	assert.match(t.draw(), /檢查你的答案[\s\S]*甲專案[\s\S]*Q1[\s\S]*修改[\s\S]*Q2[\s\S]*原樣/);
	assert.match(t.draw(), /5 張未答/); assert.equal(t.sends().length, 0); t.key(send); await done;
	assert.deepEqual(t.answers().map(a => a.id).sort(), ["id-1", "id-2"]);
});

test("alert returns to the keyboard, quotes his words once, names the mains, asks for a new target and follows the count until off", async () => {
	const t = await terminal(), words = "睡到  十一點\nとくに急がない";
	await t.a.command(`auto alert ${words}`); await t.tick();
	const request = t.requests.find(r => r.cmd === "auto-alert");
	assert.deepEqual([request?.words, request?.session, request?.remote, request?.subagent], [words, "boss", false, false]);
	assert.ok(!t.component); assert.match(t.a.notices.map(n => n.text).join("\n"), /Alice.*Bob/);
	const sent = t.a.sent.filter(m => m.content.includes(words)); assert.equal(sent.length, 1); assert.equal(sent[0]!.triggerTurn, true);
	for (const phrase of ["boss_wait_ask", "node cli.mjs auto until", "11:00", "again", "grants nothing"]) assert.ok(sent[0]!.content.includes(phrase));
	assert.match([...t.a.statuses.values()].join(), /23\/36 已回.*14 張待決.*\/boss auto ask/);
	t.cards.push(card(20)); await t.tick(); assert.match([...t.a.statuses.values()].join(), /15 張待決/);
	t.state.round.state = "ended"; await t.tick(); assert.doesNotMatch([...t.a.statuses.values()].join(), /待決/);
});

test("14 and 60 cards, 80 and 200 columns: bulk picks only visited versions, keeping the active card and naming a late refusal", async () => {
	for (const count of [14, 60]) {
		const t = await terminal(count), { done } = await t.open();
		for (const width of [80, 200]) {
			const frame = t.draw(width); assert.match(frame, new RegExp(`今晚 · 做到 11:00 · 23/36 已回 · ${count} 張待決`));
			assert.match(frame, /甲專案 · Q1/); assert.match(frame, /要改第1頁嗎？[\s\S]*修改.*建議/); assert.doesNotMatch(frame, /NOT THE QUESTION/);
			for (const hint of ["↑/↓", "Tab", "Enter", "Esc"]) assert.ok(frame.includes(hint), hint);
		}
		t.key(...Array(7).fill(tab), ...Array(8).fill(prev), up, enter, ...Array(8).fill(tab));
		const pos = () => t.draw().split("\n").findIndex(l => l.includes("乙專案 · Q8")), at = pos(); assert.ok(at > 0);
		t.cards.push(card(101)); await t.tick(); assert.equal(pos(), at);
		t.cards[0]!.digest = "replaced"; t.cards[2]!.state = "answered"; await t.tick(); assert.equal(pos(), at); assert.doesNotMatch(t.draw(), /■ Q1 |■ Q3 /);
		t.state.fail = "id-2"; t.key(...Array(8).fill(prev)); assert.equal(t.sends().length, 0); assert.match(t.draw(), /送出 6 張/);
		t.key(send); await done;
		assert.equal(t.sends().length, 1); assert.equal(t.answers().length, 6); assert.ok(t.answers().every(a => !["id-101", "id-1", "id-3"].includes(a.id)));
		assert.match(t.a.notices.at(-1)!.text, /Q2.*answered elsewhere/);
	}
});

test("a short terminal cannot confirm invisible counts; resizing restores them, and the 80-column footer keeps each key with its meaning", async () => {
	const t = await terminal(2), { done } = await t.open();
	assert.match(t.draw(80), /Tab 切換問題 · Esc 取消/);
	t.key(enter, enter); t.state.rows = 5; assert.match(t.draw(), /請放大終端機/);
	t.key(enter); assert.ok(t.component); assert.equal(t.sends().length, 0);
	t.state.rows = 24; assert.match(t.draw(), /送出 2 張/); t.key(send); await done; assert.equal(t.answers().length, 2);
});

test("risk labels and full details survive long Chinese; the recommended option is first, not necessarily index zero", async () => {
	const t = await terminal(2), c = t.cards[0]!;
	c.questions![0]!.question = "中文".repeat(235) + "不可以刪？"; c.questions![0]!.options[1] = "檔案".repeat(50) + "最後一個字";
	Object.assign(c.need!, { undo: false, touches: ["production", "delete", "access", "money", "outside"] });
	const { done } = await t.open();
	for (const width of [80, 200]) {
		t.key(tab, prev); let all = t.draw(width); for (let n = 0; n < 6; n++) { t.component!.handleInput!(pg); t.state.now += 50; all += t.draw(width); }
		for (const label of ["正式區", "刪除", "權限", "花錢", "對外", "不能復原", "不可以刪？", "最後一個字", "字太小", "會比較好讀", "維持原樣", "自己的檔案和分支", "沒有客戶使用的測試環境"]) assert.ok(all.replaceAll(/\s/g, "").includes(label), label);
	}
	t.key(tab, prev, pg, pg, pg, enter, tab); for (const kind of ["正式區", "刪除", "權限", "花錢", "對外", "不能復原"]) assert.ok(t.draw().includes(`${kind} 1`), kind);
	t.key(send); await done; assert.deepEqual(t.answers()[0]!.replies, [{ choices: [1] }]);
});

test("only keys, no tool words: Esc keeps the selection across both doors; option + condition, own words, decline and partial submission", async () => {
	const t = await terminal(), { done } = await t.open(true), note = "  只在 β 版  ", text = "翌日  مرحبا 👋";
	t.key(down, "n", note, enter, enter, "3", text, enter, "4", tab, "1", "1", ...Array(7).fill(prev));
	assert.match(t.draw(), /送出 5 張/); t.key(esc); await done; assert.equal(t.sends().length, 0); assert.equal(t.state.face, false);
	const again = await t.open(); t.key("y", prev); assert.match(t.draw(), /送出 5 張/); assert.equal(t.sends().length, 0);
	t.key(send); await again.done; assert.equal(t.answers().length, 5);
	assert.deepEqual(t.answers().map(a => [a.id, a.replies ?? a.cancel]), [["id-1", [{ choices: [0], note }]], ["id-2", [{ text }]], ["id-3", true], ["id-5", [{ choices: [1] }]], ["id-6", [{ choices: [1] }]]]);
	assert.equal(new Set(t.answers().map(a => a.answerId)).size, 5); assert.ok(t.answers().every(a => a.digest === `digest-${a.id.slice(3)}`));
});

test("a stale detail or confirmation never marks the replacement; a new arrival during confirmation cannot ride along", async () => {
	const t = await terminal(2), { done } = await t.open(); t.key(down); t.cards[0]!.digest = "new"; await t.tick();
	assert.doesNotMatch(t.draw(), /■ Q1 /); t.key("1", "1"); assert.match(t.draw(), /送出 2 張/); t.cards[0]!.digest = "newer"; await t.tick();
	assert.doesNotMatch(t.draw(), /送出 2 張/); t.key(up, tab); t.cards.push(card(3)); await t.tick(); t.key(send); await done; assert.deepEqual(t.answers().map(a => a.id), ["id-2"]);
});

test("auto, off during collection, lost server, aborted turn and 10 idle minutes close cleanly; marks survive reopening and a restart", async () => {
	for (const event of ["auto", "off", "server", "abort", "quiet"]) {
		const t = await terminal(2), ac = new AbortController(), { done } = await t.open(ac.signal); t.pause(); t.key(down, "1");
		if (event === "auto") t.state.auto = true;
		if (event === "off") t.state.round.state = "ended";
		if (event === "server") { t.state.lost = true; await t.tick(); t.state.now += 60_000; }
		if (event === "abort") ac.abort();
		if (event === "quiet") { t.state.now += 599_949; await t.tick(); assert.ok(t.component); t.state.now++; }
		await t.tick(); assert.ok(!t.component, event); await done; assert.ok(!t.state.face); assert.equal(t.sends().length, 0);
		assert.match(t.a.notices.at(-1)!.text, /保留/); t.state.auto = t.state.lost = false; t.state.round.state = "collecting";
		const next = await t.open(); t.state.round = structuredClone(t.state.round); await t.tick(); assert.match(t.draw(), /■ Q1 /); t.key(esc); await next.done;
	}
});

test("the no-id tool falls back outside the collector, named waits never open the sheet; a typed ask still works after off", async () => {
	const t = await terminal(2, "en_US.UTF-8");
	await t.a.tool("boss_wait_ask", { ids: ["W9"] }); assert.ok(!t.requests.some(r => r.cmd === "auto-round"));
	const settle = t.a.tool("boss_wait_ask", { quote: "可以", where: "this pane" }).then(() => "answered", () => "answered");
	assert.equal(await Promise.race([settle, until(() => !!t.component, "decision sheet").then(() => "sheet", () => "no sheet")]), "answered", "his words end a card, they open no sheet");
	assert.ok(!t.requests.some(r => r.cmd === "auto-round"));
	t.state.round.collector.session = "different";
	assert.match(JSON.stringify(await t.a.tool("boss_wait_ask")), /No open wait/);
	t.state.round.state = "ended";
	const { done } = await t.open(); assert.match(t.draw(), /Tonight · 2 open/); t.key("1", tab, "\x1b[D", esc); await done; assert.equal(t.sends().length, 0);
});

test("Esc after editing sends nothing; the current card closing drops its mark and a saved condition stays visible in full", async () => {
	const t = await terminal(3), { done } = await t.open(); t.key("n", "只限週五", enter, enter, prev); assert.match(t.draw(), /只限週五/);
	t.cards.shift(); await t.tick(); assert.match(t.draw(), /Q1.*已變更或關閉/); assert.doesNotMatch(t.draw(), /■ Q2 /); t.pause(); t.key(esc); await done;
	assert.equal(t.sends().length, 0);
});

test("a replacement received but not rendered is never bulk marked; a lost server between confirm and submit cannot take the marks", async () => {
	const t = await terminal(2), { done } = await t.open(); t.key(prev, up); t.cards.push(card(3)); await t.tick();
	t.component!.handleInput!(enter); t.pause(50); assert.doesNotMatch(t.draw(), /■ Q3 /); t.key(tab, prev); t.state.lost = true; t.key(send); await settle();
	assert.ok(t.component); assert.match(t.draw(), /伺服器/); t.key(esc); await done;
	assert.equal(t.sends().length, 0); assert.match(t.a.notices.at(-1)!.text, /保留 1/);
});

test("wait cards have no recommendation: explicit choice only, with the recorded tower and no synthetic answer or asker", async () => {
	const t = await terminal(1); t.state.waits.push({ id: "W1", state: "open", text: "等候", at: "2026-12-25", card: { type: "choice", do: "選哪個？", options: [{ label: "東", then: "往東" }, { label: "西", then: "往西" }] } });
	const { done } = await t.open(); t.key(tab); assert.match(t.draw(), /原有等待卡/); assert.match(t.draw(), /2\. 西\n +往西/);
	t.key(tab, up, enter); assert.doesNotMatch(t.draw(), /■ W1/); t.key(prev, down, enter); assert.equal(t.sends().length, 0); assert.match(t.draw(), /等待卡 1/); t.key(send); await done;
	const press = t.sends().find(r => r.cmd === "tower-memory")!, json = press.json as Record<string, unknown>;
	assert.deepEqual([press.workspace, press.via, json.op, json.act, json.option, json.asker], ["wA", "ask", "press", "choose", 1, undefined]); assert.equal(json.sheetDigest, digestOf([t.state.waits[0]]));
});

for (const [prefix, suffix, gap] of [
	["please", " run the tests\r", 150], ["please run", " the tests\r", 150], ["wait for", " all tests\r", 150],
	["go", "\r\r", 150], ["ok", "\rnow do it\rrun tests\r", 150], ["ㄐ", "ㄧㄣ\r", 150], ["今", "天先不要動\r", 150],
	...[150, 400, 1200].flatMap(ms => ["ask them to wait\r", "please run the tests\r", "go slow\r"].map(words => ["", words, ms] as const)),
] as const) test(`tool opening: ${prefix} | ${JSON.stringify(suffix)} at ${gap} ms cannot send`, async () => {
	const t = await terminal(); for (const c of t.cards) c.need!.touches = ["production", "delete"];
	const { done } = await t.open(true);
	for (const ch of prefix) { t.component!.handleInput!(ch); t.pause(150); }
	if (prefix) t.pause(1150);
	for (const ch of suffix) {
		if (!t.component) break;
		t.component.handleInput!(ch); t.pause(gap); await settle(); assert.equal(t.sends().length, 0);
	}
	if (t.component) t.key(esc); if (t.component) t.key(esc); await done;
});

test("stray prose with digits and several Enters reaches the tool review and attempts Enter there without sending", async () => {
	for (const count of [1, 2]) for (const arrow of [up, down]) {
		const t = await terminal(count), { done } = await t.open(true); t.key(arrow);
		let attempts = 0;
		for (const key of "改第1\r再改第2\r\r\r") {
			if (key === enter && /❯ 1\. 返回修改/.test(t.draw())) attempts++;
			t.component!.handleInput!(key); t.pause(1200); await settle();
			assert.equal(t.sends().length, 0);
		}
		t.key(esc); await done; assert.ok(attempts, `did not reach the send step with ${count} cards`);
	}
});

const nine = ["please run all the tests", "wait for all tests", "go slow", "run the tests", "", "\r", "今天先不要動", "commit and push", "use the staging database"];
for (const delay of [0, 50, 300]) for (const gap of [150, 400, 1200]) test(`a stray arrow ${delay} ms after the tool opened the sheet, then nine texts at ${gap} ms a key: nothing is sent`, async () => {
	for (const words of nine) for (const arrow of [up, down]) for (const rest of [0, 1100]) {
		const t = await terminal(8); for (const c of t.cards) c.need!.touches = ["production", "delete"];
		const { done } = await t.open(true); if (delay) t.pause(delay);
		t.component!.handleInput!(arrow); t.pause(gap);
		for (const ch of words) { t.component!.handleInput!(ch); t.pause(gap); await settle(); }
		if (rest) t.pause(rest);
		t.component!.handleInput!(enter); t.pause(gap); await settle();
		assert.equal(t.sends().length, 0, JSON.stringify([words, arrow, rest])); assert.ok(t.component);
		t.key(esc); if (t.component) t.key(esc); await done;
	}
});

test("after the tool opened the sheet only ↓ to the send row, then Enter, sends; the frame says so", async () => {
	for (const [lang, back, row] of [["zh_TW.UTF-8", /❯ 1\. 返回修改/, /❯ 2\. 送出答案/], ["en_US.UTF-8", /❯ 1\. Back to edit/, /❯ 2\. Submit answers/]] as const) {
		const t = await terminal(2, lang), { done } = await t.open(true); t.key(up, "1", "1"); t.pause(5000);
		assert.match(t.draw(), back); assert.match(t.draw(), /↓.*Enter/); t.key(enter); await settle(); assert.equal(t.sends().length, 0); assert.doesNotMatch(t.draw(), back); // the list again
		t.key(tab); t.pause(5000); t.key(down); assert.match(t.draw(), row); t.key(up); assert.match(t.draw(), back); t.key(enter); await settle(); assert.equal(t.sends().length, 0);
		t.key(tab); t.pause(5000); t.key("\x1b[1;1:2B"); assert.match(t.draw(), back); // a held ↓ is no choice
		t.component!.handleInput!(down); t.state.now += 50; t.component!.handleInput!(enter); t.pause(50); await settle(); assert.equal(t.sends().length, 0); // the row was not on screen yet
		t.pause(5000); if (!back.test(t.draw()) && !row.test(t.draw())) t.key(tab); t.pause(5000);
		if (back.test(t.draw())) t.key(down); t.key(enter); await done; assert.equal(t.answers().length, 2);
	}
});

test("↑ while the last check runs takes the Enter back; another ↓ does not", async () => {
	for (const arrow of [up, down]) {
		const t = await terminal(2), { done } = await t.open(true); t.key(up, "1", "1"); t.pause(); t.key(down);
		for (const f of [...t.ticks.keys()]) f(); t.key(enter); assert.match(t.draw(), /檢查中/); t.key(arrow); await settle();
		assert.equal(t.sends().length, arrow === up ? 0 : 1); if (t.component) { assert.match(t.draw(), /❯ 1\. 返回修改/); t.key(esc); } await done;
	}
});

test("an Enter within a second sends nothing, says so and starts the second again; one after it sends", async () => {
	for (const wait of [0, 800]) {
		const t = await terminal(2), { done } = await t.open(); t.key("1", "1"); t.pause(wait);
		for (let i = 0; i < 3; i++) { assert.match(t.draw(), /❯ 1\. 送出答案/); t.key(enter); await settle(); t.pause(800); }
		assert.equal(t.sends().length, 0); assert.ok(t.component); assert.match(t.draw(), /檢查你的答案/); assert.match(t.draw(), /太快，沒有送出/);
		t.pause(300); t.key(enter); await done; assert.equal(t.sends().length, 1);
		assert.deepEqual(t.answers().map(a => a.replies), [[{ choices: [1] }], [{ choices: [1] }]]);
	}
});

test("at every terminal height that shows the confirmation with \"too soon\", the next Enter still sends", async () => {
	let tight = 0;
	for (let rows = 8; rows <= 24; rows++) {
		const t = await terminal(2), { done } = await t.open(); t.key("1", "1"); t.state.rows = rows; t.draw();
		t.key(enter); await settle();
		if (!/太快，沒有送出/.test(t.draw())) { t.key(esc); await done; continue; } // too low for the counts and the words
		tight ||= rows; t.pause(1100); t.key(enter); await settle();
		assert.equal(t.sends().length, 1, `${rows} rows`); await done;
	}
	assert.ok(tight > 8 && tight < 24, `the lowest height is among those tried: ${tight}`);
});

test("after the tool opened the sheet a ↓ in the first second of the confirmation moves nothing: a completion typed elsewhere sends nothing", async () => {
	for (const words of [[down, "@", "a", "/", "1", prev, prev, down], [up, "1", prev, prev, down]]) {
		const t = await terminal(4), { done } = await t.open(true);
		for (const k of words) { t.component!.handleInput!(k); t.pause(200); await settle(); }
		assert.match(t.draw(), /❯ 1\. 返回修改/); t.pause(1500); t.component!.handleInput!(enter); t.pause(50); await settle();
		assert.equal(t.sends().length, 0); assert.ok(t.component); t.key(esc); await done;
	}
});

test("a sheet he asked for that comes up over a second later has the send row of a tool's: his fingers may be elsewhere by then", async () => {
	for (const late of [900, 1100]) {
		const t = await terminal(2); t.state.late = late; const { done } = await t.open(); t.key("1", "1");
		assert.match(t.draw(), late < 1000 ? /❯ 1\. 送出答案/ : /❯ 1\. 返回修改/);
		t.key(send); await done; assert.equal(t.answers().length, 2);
	}
});

test("a tab that appears during the bulk key's 30 ms is not eligible; changing an eligible version cancels the key", async () => {
	const t = await terminal(2), { done } = await t.open(); t.key(tab, tab, up);
	t.component!.handleInput!(enter); t.state.now += 5; t.cards.push(card(3)); t.cards[1].digest = "new";
	for (const [f, ms] of [...t.ticks]) if (ms === 2000) f();
	await settle(); assert.match(t.draw(), /Q3 /); t.pause(50); assert.doesNotMatch(t.draw(), /■/); assert.match(t.draw(), /清單剛更新，請再按一次/);
	t.key(enter); assert.match(t.draw(), /■ Q1 .*□ Q2 .*□ Q3 /); t.key(esc); await done;
});

test("his own answer replaced by a condition, or the other way round, is printed; a text he edits is not", async () => {
	const t = await terminal(1), { done } = await t.open(); t.key("3", "自己的答案", enter); assert.match(t.draw(), /自己的答案/);
	t.key(prev, "1", prev, "n", "只限週五", enter, enter); assert.match(t.notes(), /Q1[\s\S]*自己的答案/);
	t.key(prev, "n", "之前", enter); assert.doesNotMatch(t.notes(), /只限週五/); assert.match(t.draw(), /只限週五之前/);
	t.key("3", "改寫", enter); assert.match(t.notes(), /只限週五之前/); t.key(esc); await done;
});

test("the first key works, whoever opened the sheet: a number, Enter or an arrow", async () => {
	for (const tool of [true, undefined] as const) for (const [key, shown] of [["1", /■ Q1 /], [enter, /■ Q1 /], [down, /❯ 2\. 原樣/], [tab, /要改第2頁嗎/], ["n", /備註：/]] as const) {
		const t = await terminal(2), { done } = await t.open(tool); assert.doesNotMatch(t.draw(), /開始作答/);
		t.key(key); assert.match(t.draw(), shown); t.key(esc); if (t.component) t.key(esc); await done;
	}
});

test("cards that arrive in an empty list take keys once they are on screen", async () => {
	const t = await terminal(0), { done } = await t.open(); t.cards.push(card(1));
	for (const f of [...t.ticks.keys()]) f(); await settle(); // received, not painted
	t.component!.handleInput!("1"); assert.doesNotMatch(t.draw(), /■/); t.key("1"); assert.match(t.draw(), /■ Q1 /); t.key(esc); await done;
});

test("a look during the 30 ms of the bulk key cancels it only if its cards changed, and says so", async () => {
	for (const change of ["none", "other", "own"]) {
		const t = await terminal(8), { done } = await t.open(); t.key(tab, prev, prev, up);
		t.component!.handleInput!(enter); t.state.now += 10;
		if (change === "other") t.cards.push(card(9, "乙專案")); // never on screen, so the key does not act on it
		if (change === "own") t.cards[1]!.digest = "new";
		for (const [f, ms] of [...t.ticks]) if (ms === 2000) f();
		await settle(); t.pause(50);
		if (change !== "own") assert.equal(t.draw().match(/■/g)?.length, 2, change);
		else { assert.doesNotMatch(t.draw(), /■/); assert.match(t.draw(), /清單剛更新，請再按一次/); }
		t.key(esc); await done;
	}
});

test("a bracketed paste on the list marks nothing, whatever it holds", async () => {
	const t = await terminal(), { done } = await t.open(true);
	for (const words of ["1", "\r", "\x1b[B\r", "1111\r"]) { t.key(`\x1b[200~${words}\x1b[201~`); assert.match(t.draw(), /❯ 1\. 修改/); }
	assert.doesNotMatch(t.draw(), /■/); t.key(esc); await done; assert.equal(t.sends().length, 0);
});

test("a closed card keeps its editor and the rest of the sentence cannot answer another card", async () => {
	const t = await terminal(), { done } = await t.open(); t.key("n", ..."only");
	t.cards[0]!.state = "closed"; await t.tick();
	for (const ch of " as soon as it is green\r") if (t.component) t.key(ch);
	await settle(); assert.equal(t.sends().length, 0); assert.ok(t.component);
	assert.match(t.draw(), /only as soon as it is green/); assert.match(t.draw(), /已回答或撤回.*未送出/);
	t.key(esc, esc); await done;
});

for (const mode of ["detail", "confirm", "edit"]) test(`refresh closes ${mode}: even slow typing cannot reach another card`, async () => {
	for (const gap of [150, 400, 1200]) {
		const t = await terminal(), { done } = await t.open();
		if (mode === "edit") t.key("n", "only"); else if (mode === "detail") t.key(down); else t.key("1", prev, prev);
		t.cards.shift(); await t.tick(); const marked = t.draw().match(/■ Q\d+/g);
		for (const ch of " when the build passes\r") {
			t.component!.handleInput!(ch); t.pause(gap); await settle(); assert.equal(t.sends().length, 0); assert.deepEqual(t.draw().match(/■ Q\d+/g), marked);
		}
		if (mode === "edit") { assert.match(t.draw(), /only when the build passes/); t.key(esc); }
		t.key(esc); await done;
	}
});

test("four arrows before paint move four rows; only the painted target accepts a number or Enter", async () => {
	const t = await terminal(6); t.cards[0].questions![0].options.push("第三", "第四", "第五"); const { done } = await t.open();
	for (let i = 0; i < 4; i++) { t.component!.handleInput!(down); t.state.now += 2; }
	t.state.now += 50; t.component!.handleInput!(enter); t.state.now += 50; t.component!.handleInput!("1"); t.pause(50);
	assert.match(t.draw(), /❯ 5\. 第五/); assert.doesNotMatch(t.draw(), /■/); t.key(enter); assert.match(t.draw(), /■ Q1 /); t.key(esc); await done;
});

test("the first arrow steps immediately, including in a burst", async () => {
	const t = await terminal(6, "en_US.UTF-8"); t.cards[0].questions![0].options.push("Third", "Fourth", "Fifth"); const { done } = await t.open(true);
	for (let i = 0; i < 4; i++) t.component!.handleInput!(down);
	t.pause(50); assert.match(t.draw(), /❯ 5\. Fifth/); t.key(enter); assert.match(t.draw(), /■ Q1 /); t.key(esc); await done;
});

test("a refreshed list keeps the cursor on the same question, whatever was added or removed above it", async () => {
	const t = await terminal(4), { done } = await t.open(); t.key(tab, tab, down);
	t.cards.shift(); t.cards.unshift(card(8), card(9)); await t.tick();
	assert.match(t.draw(), /要改第3頁嗎/); assert.match(t.draw(), /❯ 2\. 原樣/); t.key(enter); assert.match(t.draw(), /■ Q3 /);
	assert.equal(t.draw().match(/■/g)?.length, 1); t.key(esc); await done;
});

test("a question closed under the cursor stays there with nothing to choose; no other card takes its place until he moves", async () => {
	for (const [key, next] of [[tab, /要改第2頁嗎/], ["\x1b[C", /要改第2頁嗎/], [prev, /檢查你的答案/]] as const) {
		const t = await terminal(3), { done } = await t.open(); t.cards.shift(); await t.tick(); await t.tick();
		assert.match(t.draw(), /要改第1頁嗎/); assert.match(t.draw(), /Q1: 已變更或關閉，未勾選/); assert.match(t.draw(), /Tab 看下一張/); assert.doesNotMatch(t.draw(), /❯/);
		t.key("1", down, enter, "n", up, "2", enter); assert.match(t.draw(), /要改第1頁嗎/); assert.doesNotMatch(t.draw(), /■/);
		t.key(key); assert.match(t.draw(), next); assert.doesNotMatch(t.draw(), /Q1 /); t.key(esc); await done;
	}
});

test("a question revised under the cursor stays selected, and a key pressed before it is repainted does nothing", async () => {
	const t = await terminal(3), { done } = await t.open(); t.key(tab); t.cards[1]!.digest = "new"; t.cards.shift();
	for (const f of [...t.ticks.keys()]) f(); await settle();
	t.component!.handleInput!(enter); t.pause(50); assert.match(t.draw(), /要改第2頁嗎/); assert.doesNotMatch(t.draw(), /■/);
	t.key(enter); assert.match(t.draw(), /■ Q2 /); t.key(esc); await done;
});

test("a revised question keeps the cursor on the option he was on, or on none when that option is gone", async () => {
	const t = await terminal(2), { done } = await t.open(); t.key(down); assert.match(t.draw(), /❯ 2\. 原樣/);
	t.cards[0]!.digest = "new"; t.cards[0]!.need!.recommend = 0; await t.tick(); assert.match(t.draw(), /❯ 1\. 原樣（建議）/);
	t.cards[0]!.digest = "newer"; t.cards[0]!.questions![0]!.options[0] = "照舊"; await t.tick(); assert.doesNotMatch(t.draw(), /❯/);
	t.key(enter); assert.doesNotMatch(t.draw(), /■|備註：/); t.key(down); assert.match(t.draw(), /❯ 1\. 照舊/); t.key(enter); assert.match(t.draw(), /■ Q1 /);
	t.key(esc); await done;
});

test("Esc from the editor of a card revised meanwhile keeps the cursor on the option with the same words, or on none", async () => {
	for (const [words, cursor] of [["原樣", /❯ 1\. 原樣（建議）/], ["照舊", undefined]] as const) {
		const t = await terminal(2), { done } = await t.open(); t.key(down, "n", ..."only"); assert.match(t.draw(), /❯ 2\. 原樣/);
		Object.assign(t.cards[0]!, { digest: "new" }); t.cards[0]!.need!.recommend = 0; t.cards[0]!.questions![0]!.options[0] = words; await t.tick();
		t.key(esc); assert.ok(t.component);
		if (cursor) assert.match(t.draw(), cursor); else assert.doesNotMatch(t.draw(), /❯/);
		t.key(esc); await done; assert.equal(t.sends().length, 0);
	}
});

for (const tool of [true, undefined] as const) for (const [when, stall] of [[0, 1000], [40, 1000], [300, 5000]] as const) test(`an Enter pressed while the process stood still for ${stall} ms, ${when} ms into the confirmation, sends nothing (${tool ? "tool" : "he"} opened it)`, async () => {
	const t = await terminal(2), { done } = await t.open(tool); t.key("1"); t.component!.handleInput!("1"); t.draw(); t.pause(when);
	t.state.now += stall; t.pause(0); // timers first, then the keys that waited
	if (tool) { t.component!.handleInput!(down); t.draw(); }
	t.component!.handleInput!(enter); t.pause(50); await settle();
	assert.equal(t.sends().length, 0); assert.ok(t.component); if (!/檢查你的答案/.test(t.draw())) t.key(tab);
	t.key(send); await done; assert.equal(t.answers().length, 2);
});

test("a second Enter right after the first marks no card he left open", async () => {
	const t = await terminal(3), { done } = await t.open(); t.key("1", tab, "1", tab, tab); assert.match(t.draw(), /檢查你的答案/);
	t.pause(100); t.key(enter); t.pause(100); t.key(enter); await settle();
	assert.equal(t.draw().match(/■/g)?.length, 2); assert.match(t.draw(), /檢查你的答案/); assert.equal(t.sends().length, 0); t.key(esc); await done;
});

test("lines pasted into an editor by a terminal that marks no paste all stay in it; Enter alone saves", async () => {
	for (const [open, end] of [["3", "\r"], ["n", "\r"], ["3", "\r\n"], ["3", "\r\r"]] as const) {
		const t = await terminal(3), { done } = await t.open(); t.key(open);
		for (const ch of `第一行${end}no, 2 lines${end}1`) t.component!.handleInput!(ch);
		t.pause(50); assert.doesNotMatch(t.draw(), /■/); assert.match(t.draw(), /要改第1頁嗎/);
		t.key(enter); if (open === "n") t.key(enter); t.key(...Array(2).fill(tab), send); await done;
		const words = `第一行${"\n".repeat(end === "\r\r" ? 2 : 1)}no, 2 lines${"\n".repeat(end === "\r\r" ? 2 : 1)}1`;
		assert.deepEqual(t.answers()[0]!.replies, [open === "n" ? { choices: [1], note: words } : { text: words }]);
	}
	const indented = await terminal(1), sheet = await indented.open(); indented.key("3"); for (const ch of "一：\r\t二") indented.component!.handleInput!(ch);
	indented.pause(50); indented.key(tab, enter, send); await sheet.done; assert.deepEqual(indented.answers()[0]!.replies, [{ text: "一：\n\t二" }], "a Tab that begins the next line stays; one he types does nothing");
	const t = await terminal(3), { done } = await t.open(); t.key("3"); for (const ch of "好\r") t.component!.handleInput!(ch);
	t.component!.handleInput!(down); t.pause(50); assert.match(t.draw(), /■ Q1 [\s\S]*❯ 2\. 原樣/); t.key(esc); await done; // another key lets the Enter through first
});

test("a question that closed while he reviewed is not replaced by another when the confirmation goes away", async () => {
	const t = await terminal(3), { done } = await t.open(); t.key(tab, "1"); t.key(prev, prev); assert.match(t.draw(), /要改第1頁嗎/);
	t.key(prev); assert.match(t.draw(), /檢查你的答案/); t.cards.shift(); await t.tick(); t.pause(); t.key(down, enter); // Back to edit
	assert.match(t.draw(), /要改第1頁嗎/); assert.match(t.draw(), /Tab 看下一張/); t.key(tab); assert.match(t.draw(), /要改第2頁嗎/); t.key(esc); await done;
});

for (const change of ["none", "digest", "back", "lost"]) test(`Enter during an in-flight look: ${change}`, async () => {
	const t = await terminal(2), { done } = await t.open(); t.key("1", "1"); t.pause();
	if (change === "digest") t.cards[1]!.digest = "changed";
	if (change === "lost") t.state.lost = true;
	for (const f of [...t.ticks.keys()]) f(); t.key(enter); assert.match(t.draw(), /檢查中/);
	if (change === "back") t.key("\x1b[D");
	await settle();
	if (change === "none") { assert.equal(t.sends().length, 1); assert.equal(t.answers().length, 2); }
	else { assert.equal(t.sends().length, 0); assert.doesNotMatch(t.draw(), /檢查中/); t.key(esc); }
	await done;
});

test("a changed card in the final look cancels the entire confirmation", async () => {
	const t = await terminal(2), { done } = await t.open(); t.key("1", "1"); t.cards.shift(); t.key(send); await settle();
	assert.equal(t.sends().length, 0); assert.doesNotMatch(t.draw(), /檢查你的答案/); t.key(esc); await done;
});

test("Kitty repeats move both ways and erase, never repeat Enter", async () => {
	const t = await terminal(1), { done } = await t.open();
	t.key("n", "abcdef", "\x1b[1;1:2D", "\x1b[1;1:2D", "X", "\x1b[1;1:2C", "Y", "\x1b[127;1:2u", "\x1b[127;1:2u", "\x1b[13;1:2u");
	assert.match(t.draw().replace(/\x1b_pi:[^\x07]*\x07/g, ""), /abcdXf/); t.key(enter, enter, send); await done; assert.deepEqual(t.answers()[0]!.replies, [{ choices: [1], note: "abcdXf" }]);
});

/** The next session of the same pi process: a new extension instance, on a screen of its own. */
const nextSession = (t: Awaited<ReturnType<typeof terminal>>, id = "after") => terminal(2, undefined, t.a.world, id);
/** Every trace of a waiting text is gone from the process, as at a real start. */
const forget = () => { for (const name of ["sheet-words", "auto-sheet"]) delete (globalThis as never as Record<symbol, unknown>)[Symbol.for(`pi-straw-boss.${name}`)]; };

for (const reason of ["new", "resume", "fork", "quit"]) test(`${reason}: the next session_start shows the draft and the words inside marks, once; the ending session and the tool never do`, async () => {
	const t = await terminal(4), { done } = await t.open(true);
	t.key(up, "1", "n", "條件原文\n第二行", enter, enter, "3", "自己的答案", enter, "n", "未送出的字句");
	await t.a.stop(reason); assert.doesNotMatch(JSON.stringify(await done), /條件原文|自己的答案|未送出的字句/);
	assert.doesNotMatch(t.notes(), /條件原文|自己的答案|未送出的字句|草稿已保留|可繼續/); // this screen is cleared, or stopped already
	const next = await nextSession(t), shown = next.notes();
	for (const [name, words] of [["Q2", "條件原文\n第二行"], ["Q3", "自己的答案"], ["Q4", "未送出的字句"]]) assert.ok(shown.includes(`${name}`) && shown.includes(words!), words);
	assert.match(shown, /3 張勾選未保留/); assert.ok(next.a.notices.some(n => n.text.includes("條件原文") && n.level === "warning"), "an info notice would be overwritten by the next one");
	const { done: again } = await next.open(); assert.doesNotMatch(next.draw(), /■/); next.key(esc); await again;
	await next.a.stop("new"); assert.doesNotMatch((await nextSession(next, "third")).notes(), /條件原文|自己的答案|未送出的字句/);
});

test("Esc first, then /new: words kept in memory only are still shown", async () => {
	const t = await terminal(2), { done } = await t.open(); t.key("n", "只在週二之後做", enter, enter, esc); await done;
	await t.a.stop("new"); assert.match((await nextSession(t)).notes(), /Q1[\s\S]*只在週二之後做/);
});

test("reload keeps marks and draft, says so where it stays on screen, and prints no words", async () => {
	const t = await terminal(2), { done } = await t.open(true); t.key(down, "n", "條件原文", enter, enter, "n", "未送出的字句");
	await t.a.stop("reload"); assert.doesNotMatch(JSON.stringify(await done), /未送出的字句/);
	const next = await nextSession(t, "boss"); assert.match(next.notes(), /草稿已保留[\s\S]*保留 1 張/); assert.doesNotMatch(next.notes(), /條件原文|未送出的字句/);
	const opened = await next.open(); assert.match(next.draw(), /未送出的字句/); next.key(up, esc); assert.match(next.draw(), /■ Q1 /); next.key(esc); await opened.done;
});

test("at the end of the process the words nobody showed go to stdout, after everything pi wrote", () => {
	const module = new URL("../src/sheetwords.ts", import.meta.url).href;
	const out = execFileSync(process.execPath, ["--input-type=module", "-e", `const { say, listen } = await import(${JSON.stringify(module)}); const off = listen(() => {}); say("shown"); off(); say("條件原文\\n第二行"); say("result"); console.log("pi's last line"); process.exit(0);`], { encoding: "utf8" });
	assert.equal(out, "pi's last line\n條件原文\n第二行\nresult\n");
});

test("a card that changed, and a mark his own key removes, print the words of that mark", async () => {
	const t = await terminal(3), { done } = await t.open(); t.key("n", "只在週二之後做", enter, enter, "n", "只給乙", enter, enter, "n", "丙條件", enter, enter);
	t.cards[0]!.digest = "new"; await t.tick(); assert.match(t.notes(), /Q1[\s\S]*只在週二之後做/); assert.doesNotMatch(t.notes(), /只給乙|丙條件/);
	t.draw(); t.key(up, enter); assert.match(t.notes(), /Q3[\s\S]*丙條件/); t.key(prev, "5"); assert.match(t.notes(), /Q2[\s\S]*只給乙/); // Clear, not Decline: a decline keeps the note as a draft.
	t.key(esc); await done;
	const again = await t.open(); t.key("n", "再一次", enter, enter, esc); await again.done; t.cards[0]!.digest = "newer";
	const last = await t.open(); assert.match(t.notes(), /再一次/); t.key(esc); await last.done;
});

for (const reason of ["new", "quit", "reload"]) for (const late of [false, true]) test(`answers in flight at ${reason}${late ? ", with no reply in time" : ""}: the result reaches the next session`, async () => {
	const t = await terminal(2), { done } = await t.open(), gate = Promise.withResolvers<void>(); t.state.hold = gate.promise; t.state.fail = "id-2";
	t.key("n", "第一張的條件", enter, enter, "n", "第二張的條件", enter, enter, send); await until(() => t.sends().length === 1, "the answers are out");
	let ended = false; const stop = t.a.stop(reason).then(() => { ended = true; }); await settle(); assert.ok(!ended, "the shutdown waits for the reply");
	if (late) await t.tick(); else gate.resolve();
	await stop; const next = await nextSession(t, reason === "reload" ? "boss" : "after");
	if (late) { assert.match(next.notes(), /2 張正在送出，還不知道結果/); if (reason !== "reload") assert.match(next.notes(), /第一張的條件/); gate.resolve(); }
	await done; await settle();
	assert.match(next.notes(), /已送出 1 張。\nQ2: answered elsewhere/);
	if (!late) assert.doesNotMatch(next.notes(), /第一張的條件/);
	if (reason !== "reload") assert.match(next.notes(), /第二張的條件/);
	else { const o = await next.open(); assert.match(next.draw(), /■ Q2 /); if (!late) assert.doesNotMatch(next.draw(), /■ Q1 /); next.key(esc); await o.done; }
});

test("a shutdown between two batches names what went and what did not", async () => {
	const t = await terminal(2); t.state.waits.push({ id: "W1", state: "open", text: "等候", at: "2026-12-25", card: { type: "choice", do: "選哪個？", options: [{ label: "東", then: "往東" }, { label: "西", then: "往西" }] } });
	const { done } = await t.open(), gate = Promise.withResolvers<void>(); t.key("1", "1", enter); t.state.hold = gate.promise; t.key(send);
	await until(() => t.sends().length === 1, "the first batch is out"); const stop = t.a.stop("new"); await settle(); gate.resolve(); await stop; await done;
	assert.equal(t.sends().length, 1); assert.match((await nextSession(t)).notes(), /已送出 2 張。\nW1 \[Alpha\]: /);
});

test("a closed draft is printed locally on exit, never promised for later or returned to the tool", async () => {
	const t = await terminal(2), { done } = await t.open(true); t.pause(); t.key(down, "n", "未送出的字句"); t.cards.shift(); await t.tick();
	t.state.auto = true; await t.tick(); const result = await done; assert.doesNotMatch(JSON.stringify(result), /未送出的字句/);
	assert.match(t.notes(), /未送出的字句/); assert.doesNotMatch(t.notes(), /草稿已保留/);
});

test("reload into another session in the same directory carries neither marks nor draft", async () => {
	const t = await terminal(2), { done } = await t.open(); t.key("1", "n", "私人草稿"); await t.a.stop("reload"); await done;
	const other = await terminal(2, undefined, t.a.world, "other"), next = await other.open();
	assert.match(other.draw(), /□ Q1 /); assert.doesNotMatch(other.draw(), /■|私人草稿/); other.key(esc); await next.done;
});

test("an unrelated key, IME event, paste or held key backs out of confirmation", async () => {
	for (const data of ["x", "中文一次送入", "\x1b[200~as\n\x1b[201~", "\x1b[13;1:2u", "a s\r"]) {
		const t = await terminal(1), { done } = await t.open(); t.key(data); assert.doesNotMatch(t.draw(), /■/);
		t.key("1", data); assert.match(t.draw(), /■ Q1 /); assert.doesNotMatch(t.draw(), /檢查你的答案/);
		t.key(esc); await done; assert.equal(t.sends().length, 0);
	}
});

test("on the confirmation, keys under 30 ms apart send nothing; on the list each one counts", async () => {
	const t = await terminal(2), { done } = await t.open(); t.key("1", "1"); t.pause();
	for (const keys of [[enter, enter], [enter, "x"], ["x", enter]]) {
		if (!/檢查你的答案/.test(t.draw())) t.key(tab);
		t.pause(); for (const k of keys) { t.component!.handleInput!(k); t.pause(29); } t.pause(31); await settle(); assert.equal(t.sends().length, 0, JSON.stringify(keys));
	}
	t.key(esc); if (t.component) t.key(esc); await done;
});

test("presses queued while the process stood still are each handled: the first key counts, and so does one after the repaint", async () => {
	const t = await terminal(3), { done } = await t.open(true);
	t.component!.handleInput!("1"); t.component!.handleInput!("1"); // Q2 was not on screen yet for the second
	assert.match(t.draw(), /■ Q1 .*□ Q2 /);
	t.component!.handleInput!(enter); assert.match(t.draw(), /■ Q1 .*■ Q2 .*□ Q3 /);
	t.component!.handleInput!(down); t.draw(); t.component!.handleInput!(enter); assert.match(t.draw(), /■ Q3 /); // ↓ and Enter, no time between
	assert.equal(t.sends().length, 0); t.pause(); t.key(esc); await done;
});

test("one failed look keeps a draft and marks; a successful look checks the digest before sending", async () => {
	const t = await terminal(2), { done } = await t.open(); t.key("1", "n", "今天先不要"); t.state.lost = true; await t.tick();
	assert.ok(t.component); assert.match(t.draw(), /伺服器/); assert.match(t.draw(), /今天先不要/);
	t.key(enter); assert.ok(t.component); assert.equal(t.sends().length, 0); assert.match(t.draw(), /今天先不要/);
	t.cards[0]!.digest = "different"; t.state.lost = false; await t.tick(); assert.doesNotMatch(t.draw(), /伺服器/);
	t.key(enter, enter, prev, send); await done; assert.deepEqual(t.answers().map(a => a.id), ["id-2"]); assert.deepEqual(t.answers()[0]!.replies, [{ choices: [1], note: "今天先不要" }]);
});

test("a failed look freezes a confirm until recovery, even when its card has changed", async () => {
	const t = await terminal(2), { done } = await t.open(); t.key("1", "1"); t.state.lost = true; await t.tick();
	assert.ok(t.component); t.key(send); assert.equal(t.sends().length, 0); assert.match(t.draw(), /伺服器/);
	t.cards.shift(); t.state.lost = false; await t.tick(); assert.doesNotMatch(t.draw(), /檢查你的答案/); t.pause(); t.key(up, tab, send); await done;
	assert.deepEqual(t.answers().map(a => a.id), ["id-2"]);
});

test("60 seconds of failures: announce and refill only the draft for this card and digest", async () => {
	for (const replaced of [true, false]) {
		const t = await terminal(2), { done } = await t.open(); t.key(tab, down, "n", "草稿字句"); t.state.lost = true; await t.tick();
		t.state.now += 59_999; await t.tick(); assert.ok(t.component); t.state.now++; await t.tick(); await done;
		assert.match(t.a.notices.at(-1)!.text, /草稿.*保留|保留.*草稿/); t.state.lost = false; if (replaced) t.cards[1]!.digest = "new";
		const next = await t.open();
		if (replaced) { assert.doesNotMatch(t.draw(), /草稿字句/); assert.match(t.a.notices.at(-1)!.text, /草稿字句/); t.key(esc); }
		else { assert.match(t.draw(), /草稿字句/); t.key("X", enter, enter, prev, send); }
		await next.done; if (!replaced) assert.deepEqual(t.answers()[0]!.replies, [{ choices: [0], note: "草稿字句X" }]);
	}
});

test("bulk picks only seen versions, even in a single large project; the window follows the active tab and the review scrolls", async () => {
	for (const count of [40, 60]) {
		const t = await terminal(count); for (const c of t.cards) c.asker.workspaceLabel = "甲";
		const { done } = await t.open(), seen = new Set<string>();
		const read = () => { const m = t.draw().match(/甲 · Q(\d+) /)!; seen.add(`id-${m[1]}`); };
		read(); assert.match(t.draw(), new RegExp(`1/${count + 1} ←`));
		for (let n = 0; n < 24; n++) { t.key(tab); read(); }
		assert.match(t.draw(), new RegExp(`25/${count + 1} ← .*□ Q25 `)); assert.ok(seen.size < count);
		t.key(...Array(25).fill(prev), up); assert.match(t.draw(), /看過且未答的建議（25 張）/); t.key(enter);
		assert.match(t.draw(), new RegExp(`送出 ${seen.size} 張`)); t.key(...Array(20).fill(pg)); assert.match(t.draw(), /Q25 · 要改第25頁嗎？/); t.key(send); await done;
		assert.deepEqual(t.answers().map(a => a.id), [...seen]);
	}
});

test("Enter scrolls to unseen options, never marks a hidden one", async () => {
	const t = await terminal(1), c = t.cards[0]!; c.questions![0]!.question = "中文".repeat(235);
	Object.assign(c.need!, { why: "因".repeat(150), because: "果".repeat(150), without: "停".repeat(150) });
	const { done } = await t.open(); assert.doesNotMatch(t.draw(), /❯/); assert.match(t.draw(), /↓ PgUp/);
	t.key(enter); assert.match(t.draw(), /↑ PgUp/); assert.match(t.draw(), /❯ 1\. 修改/); assert.doesNotMatch(t.draw(), /■/);
	t.key(enter); assert.match(t.draw(), /影響範圍/); assert.match(t.draw(), /❯ 1\. 修改/); assert.doesNotMatch(t.draw(), /■/);
	t.key(enter, send); await done; assert.equal(t.answers().length, 1);
});

test("custom Enter pages through unseen context without ever switching to the recommendation", async () => {
	for (const arrow of [up, down]) {
		const t = await terminal(1), c = t.cards[0]; c.questions![0].question = "問".repeat(500);
		Object.assign(c.need!, { why: "因".repeat(160), because: "果".repeat(160), without: "停".repeat(160) });
		const { done } = await t.open(); t.key(arrow, arrow, "先不要做"); let before = "";
		for (let i = 0; i < 10 && !/■/.test(t.draw()); i++) {
			before = t.draw(); assert.doesNotMatch(before, /❯ 1\./); t.key(enter);
		}
		assert.match(before, /❯ 3\. 先不要做/); t.key(pg, pg, pg); assert.match(t.draw(), /→ 先不要做/);
		t.key(send); await done; assert.deepEqual(t.answers()[0].replies, [{ text: "先不要做" }]);
	}
});

test("Esc closes a note at once also when its option has scrolled off, and keeps the words", async () => {
	const t = await terminal(1), q = t.cards[0].questions![0]; q.question = "問".repeat(150);
	q.options = Array.from({ length: 4 }, (_, i) => `${i}` + "選".repeat(60));
	const { done } = await t.open();
	for (let i = 0; i < 12 && !/備註：/.test(t.draw()); i++) t.key("n");
	t.key("只在週五"); assert.match(t.draw(), /備註：/); assert.doesNotMatch(t.draw(), /❯\s+1\./, "the option is off screen");
	t.key(esc); assert.doesNotMatch(t.draw(), /備註：/);
	t.key(esc); await done;
});

test("a digit first reveals its distant row, then pages through any missing context before marking", async () => {
	const t = await terminal(1), q = t.cards[0].questions![0]; q.question = "問".repeat(500);
	q.options = Array.from({ length: 8 }, (_, i) => `${i}` + "選".repeat(118));
	const { done } = await t.open(); t.key("8"); assert.match(t.draw(), /\s8\. /); assert.doesNotMatch(t.draw(), /■/);
	let before = "", seen = "";
	for (let i = 0; i < 12 && !/■/.test(t.draw()); i++) { before = t.draw(); seen += before; t.key("8"); }
	assert.match(seen, /影響範圍/); assert.match(before, /\s8\. /); assert.match(t.draw(), /■ Q1/);
	t.key(send); await done; assert.deepEqual(t.answers()[0].replies, [{ choices: [7] }]);
});

test("even after reading every option, a hidden sheet row needs a fresh press after it is drawn", async () => {
	for (const key of [enter, "1"]) {
		const t = await terminal(1); t.cards[0].questions![0].options = Array.from({ length: 8 }, (_, i) => `${i}` + "選".repeat(65));
		const { done } = await t.open(); t.key(pg, pg, pg, pg); assert.doesNotMatch(t.draw(), /❯\s+1\./);
		t.key(key); assert.doesNotMatch(t.draw(), /■|備註：/); assert.match(t.draw(), /❯\s+1\./);
		t.key(key); assert.match(t.draw(), /■ Q1/);
		t.key(esc); await done;
	}
});

test("arrows into custom text cannot bypass unseen options, and scrolling to them keeps the draft", async () => {
	const t = await terminal(1); t.cards[0].questions![0].question = "中文".repeat(235);
	Object.assign(t.cards[0].need!, { why: "因".repeat(150), because: "果".repeat(150) });
	const { done } = await t.open(); assert.doesNotMatch(t.draw(), /❯/);
	t.component!.handleInput!(down); t.component!.handleInput!(down); t.pause(50); // no intermediate paint of the options
	t.key("自訂", enter); assert.doesNotMatch(t.draw(), /■/); assert.match(t.draw(), /修改（建議）[\s\S]*自訂/);
	t.key(enter, send); await done; assert.deepEqual(t.answers()[0].replies, [{ text: "自訂" }]);
});

test("bulk skips both kinds of unfinished draft, counts cards, and leaves the words for later", async () => {
	const t = await terminal(3), { done } = await t.open();
	t.key("3", "先停", up, tab, down, "n", "只改標題", enter, tab, tab, up, enter);
	assert.match(t.draw(), /□ Q1 .*□ Q2 .*■ Q3 /); assert.match(t.draw(), /2 張有未完成的草稿/);
	t.key(send); await done; assert.deepEqual(t.answers().map(a => a.id), ["id-3"]);
	const again = await t.open(); assert.match(t.draw(), /先停/); t.key(tab, down, "n"); assert.match(t.draw(), /只改標題/); t.key(esc, esc); await again.done;
});

test("a note follows its exact option, not a later number or a different marked choice", async () => {
	const t = await terminal(2), { done } = await t.open();
	t.key(down, "n", "只給第二項", enter, "1", "2", prev, up, "n", "只給第一項", enter, tab);
	t.key(send); await done; assert.deepEqual(t.answers().map(a => a.replies), [[{ choices: [1] }], [{ choices: [0] }]]);
});

test("only accepted cards print and drop their unsent drafts; refused drafts stay resumable", async () => {
	const t = await terminal(2); t.state.fail = "id-2"; const { done } = await t.open();
	t.key("3", "原來的想法", up, "1", "n", "再問一次", enter, "4", send); await done;
	assert.match(t.notes(), /Q1[\s\S]*原來的想法/); assert.doesNotMatch(t.notes(), /再問一次/); assert.match(t.notes(), /草稿已保留/);
	t.cards.shift(); t.state.fail = ""; const again = await t.open(); t.key(tab); assert.match(t.draw(), /草稿不會送出.*再問一次/);
	t.key(send); await again.done; assert.equal(t.notes().split("原來的想法").length, 2); assert.match(t.notes(), /Q2[\s\S]*再問一次/);
	assert.doesNotMatch(t.a.notices.at(-1)!.text, /草稿已保留|重開同一張卡/); assert.doesNotMatch(JSON.stringify(t.sends()), /原來的想法|再問一次/);
});

test("declining instead of the marked option leaves its condition in the unsent draft list", async () => {
	const t = await terminal(1), { done } = await t.open(); t.key("n", "只改一頁", enter, enter, prev, "4");
	assert.match(t.draw(), /Q1.*草稿不會送出.*只改一頁/); assert.doesNotMatch(t.draw(), /此回答的備註/);
	t.key(send); await done; assert.equal(t.answers()[0].cancel, true); assert.doesNotMatch(JSON.stringify(t.answers()), /只改一頁/);
});

test("a note added after custom text is reviewed and sent with the text", async () => {
	const t = await terminal(1), { done } = await t.open();
	t.key("3", "自己寫", enter, prev, "n", "只在週五", enter, tab);
	assert.match(t.draw(), /自己寫[\s\S]*此回答的備註： 只在週五/); t.key(send); await done;
	assert.deepEqual(t.answers()[0].replies, [{ text: "自己寫", note: "只在週五" }]);
});

test("notes on custom answers appear in review and travel with the text; a note written before a decline remains an unsent draft", async () => {
	const t = await terminal(2), { done } = await t.open();
	t.key("3", "另印一份", enter, "n", "下週再問", enter, "4");
	assert.match(t.draw(), /檢查你的答案/); assert.doesNotMatch(t.draw(), /此回答的備註： 下週再問/);
	t.key(prev, prev, "n", "只在週五", enter, prev); const frame = t.draw();
	assert.match(frame, /另印一份[\s\S]*此回答的備註： 只在週五/); assert.match(frame, /Q2.*草稿.*不會送出.*下週再問/);
	t.key(send); await done; assert.deepEqual(t.answers()[0].replies, [{ text: "另印一份", note: "只在週五" }]);
	assert.equal(t.answers()[1].cancel, true); assert.doesNotMatch(JSON.stringify(t.answers()), /下週再問/);
});

test("bare Tab in either editor is neither a character nor a tab switch; paste keeps tabs", async () => {
	const t = await terminal(2), { done } = await t.open();
	for (const key of ["3", "n"]) {
		t.key(key, "甲", tab, "\x1b[200~乙\t丙\x1b[201~"); assert.doesNotMatch(t.draw(160), /Tab 切換/);
		t.key(enter);
	}
	t.key(enter, send); await done; assert.deepEqual(t.answers().map(a => a.replies), [[{ text: "甲乙\t丙" }], [{ choices: [1], note: "甲乙\t丙" }]]);
});

test("held and rapid page keys scroll the review both ways without leaving it", async () => {
	const t = await terminal(16), { done } = await t.open(); t.key(...Array(16).fill("1"));
	const first = t.draw(); t.key(pg); const second = t.draw(); assert.notEqual(first, second);
	t.key("\x1b[6;1:2~"); assert.match(t.draw(), /檢查你的答案/); assert.notEqual(t.draw(), second);
	t.component!.handleInput!("\x1b[5;1:2~"); t.pause(20); t.key("\x1b[5~"); assert.equal(t.draw(), first);
	t.key(esc); await done;
});

test("a folded sheet takes no choice, and works as soon as it is unfolded", async () => {
	const fold = "\x1d", t = await terminal(2), { done } = await t.open(true);
	t.key(fold); assert.match(t.draw(), /展開/); t.key(down, "1", enter, fold); assert.doesNotMatch(t.draw(), /■/);
	t.key("1"); assert.match(t.draw(), /■ Q1 /); t.key(esc); await done;
});

test("a whitespace-only note never enters an answer or a draft count", async () => {
	const t = await terminal(1), { done } = await t.open(); t.key("n", "  ", enter, enter, send); await done;
	assert.deepEqual(t.answers()[0].replies, [{ choices: [1] }]);
});

test("an editor reached before the first paint of a new tab still has unseen context", async () => {
	const t = await terminal(2), c = t.cards[1]; c.questions![0].question = "問".repeat(500);
	Object.assign(c.need!, { why: "因".repeat(160), because: "果".repeat(160), without: "停".repeat(160), undo: false });
	const { done } = await t.open();
	for (const key of [tab, down, down]) { t.component!.handleInput!(key); t.state.now += 80; }
	t.pause(); assert.doesNotMatch(t.draw(), /不能復原/); t.key("自訂", enter);
	assert.doesNotMatch(t.draw(), /■/); t.key(esc); await done;
});

test("jumping from a long heading to choices never skips context for Enter or bulk", async () => {
	const t = await terminal(2), c = t.cards[0]; c.questions![0].question = "問".repeat(500);
	Object.assign(c.need!, { why: "因".repeat(160), because: "果".repeat(160), without: "停".repeat(160), undo: false, touches: ["production", "delete"] });
	const { done } = await t.open(); t.key(down, up, prev); assert.match(t.draw(), /採用看過且未答的建議（0 張）/);
	t.key(tab); let screens = t.draw();
	for (let i = 0; i < 8 && !/■/.test(t.draw()); i++) { t.key(enter); if (!/■/.test(t.draw())) screens += t.draw(); }
	assert.match(t.draw(), /■ Q1/); assert.match(screens, /正式區 · 刪除 · 不能復原/); t.key(esc); await done;
});

test("the place line uses only plain language in the terminal locale", async () => {
	for (const [lang, expected] of [["zh_TW.UTF-8", /自己的檔案和分支、其他地方/], ["en_US.UTF-8", /Your files and branches, other places/]] as const) {
		const t = await terminal(1, lang); t.cards[0].need!.where = ["own", "elsewhere"]; const { done } = await t.open();
		assert.match(t.draw(), expected); assert.doesNotMatch(t.draw(), /\bown\b|elsewhere/); t.key(esc); await done;
	}
});

test("digits leave Submit unchanged and Up from bulk skips the barred send row", async () => {
	const t = await terminal(1), { done } = await t.open(true); t.key(down, "1"); t.pause(); const back = t.draw();
	t.key("1", "2", "3", "0"); assert.equal(t.draw(), back); t.key(up); assert.match(t.draw(), /❯ 3\./); t.key(up); assert.equal(t.draw(), back);
	t.key(esc); await done; assert.equal(t.sends().length, 0);
});

test("per-tab custom drafts and notes are not answers; both survive switching, closing and reload", async () => {
	const t = await terminal(2), { done } = await t.open();
	t.key("3", "開始", "\x1b[13;2u", "第二行", up, up, tab, "n", "條件", esc, tab);
	assert.match(t.draw(), /送出 0 張 · 2 張未答/); t.key(esc); await done; await t.a.stop("reload");
	const next = await nextSession(t, "boss"), open = await next.open(); assert.match(next.draw(), /開始[\s\S]*第二行/);
	next.key("3", enter); assert.match(next.draw(), /備註草稿，尚未附上: 條件/); next.key("1", send); await open.done;
	assert.deepEqual(next.answers().map(a => a.replies), [[{ text: "開始\n第二行" }], [{ choices: [1], note: "條件" }]]);
});

test("Esc can leave an over-limit or offline note without attaching it or losing the words", async () => {
	for (const lost of [true, false]) {
		const t = await terminal(1), { done } = await t.open(), words = lost ? "再看一次" : "超".repeat(700);
		t.key("n", words); t.state.lost = lost; await t.tick(); t.key(esc);
		assert.ok(!t.component, "an unsavable note exits with its draft"); await done;
		assert.match(t.notes(), /草稿已保留/); assert.equal(t.sends().length, 0); t.state.lost = false;
		const again = await t.open(); assert.match(t.draw(), lost ? /再看一次/ : /超過上限/); t.key(esc); if (t.component) t.key(esc); await again.done;
	}
});

test("a paste keeps tabs, newlines and literal arrows; only forbidden controls are dropped and counted", async () => {
	const t = await terminal(1), { done } = await t.open(); t.key("n", "\x1b[200~第一行\r\n第二\t行 ⇥\x07壞\u009f字\x1b[201~");
	assert.match(t.draw(), /移除 2 個控制字元/); t.key(enter, enter, send); await done;
	assert.deepEqual(t.answers()[0]!.replies, [{ choices: [1], note: "第一行\n第二\t行 ⇥壞字" }]);
});

for (const [field, limit] of [["note", 2048], ["text", 8192]] as const) test(`${field} counts UTF-8 bytes while typing, keeps excess and checks again on Enter`, async () => {
	const t = await terminal(1), { done } = await t.open(), text = "字".repeat(Math.floor(limit / 3)) + "a".repeat(limit % 3);
	t.key(field === "note" ? "n" : "3", text); assert.match(t.draw(), /剩 0 字/);
	t.key("多"); assert.match(t.draw(), /超過.*1 字/); t.key(enter); assert.match(t.draw(), /超過.*1 字/);
	t.key("\x7f", enter); assert.match(t.draw(), /❯/); assert.doesNotMatch(t.draw(), /■/);
	t.key(enter, ...(field === "note" ? [enter] : []), send); await done; assert.equal((t.answers()[0]!.replies![0] as Record<string, string>)[field], text);
});

test("the status follows a rotation recorded after session_start and comes back after a teammate's turn", async () => {
	const w = new World(); worlds.push(w);
	const save = (session: string) => writeFileSync(join(w.stateDir, "auto-round.json"), JSON.stringify({ v: 1, state: "collecting", id: "r", collector: { session }, words: [{ text: "x", at: "x" }], asked: [], skipped: [], plans: {} }));
	save("before"); const t = await terminal(1, undefined, w); t.state.round.collector.session = "before"; await t.tick();
	const status = () => t.a.statuses.get("sb-auto-round") ?? ""; assert.equal(status(), "");
	save("boss"); t.state.round.collector.session = "boss"; await t.tick(); assert.match(status(), /1 張待決/);
	t.a.env!.PI_SUBAGENT_ID = "not-local"; await t.tick(); assert.equal(status(), ""); delete t.a.env!.PI_SUBAGENT_ID;
	await t.tick(); assert.match(status(), /1 張待決/);
});

test("a teammate's turn hides the count only for that turn", async () => {
	let remote = false, status = "", tick = () => {};
	const collect = createAutoCollect({ pi: { on() {}, getSessionName: () => "boss", sendMessage() {} }, s: { autoOn: () => false, ui: { setStatus: (_: string, line?: string) => { status = line ?? ""; } } },
		cfg: { env: {}, face: { every(fn: () => void) { tick = fn; return () => { tick = () => {}; }; } } }, guiDir: newWorldDir(), tell() {}, me: () => "boss" } as never,
		{ remote: () => remote, attended: () => true, here: fn => fn(), ask: async () => ({ ok: true, round: { state: "collecting", collector: { session: "boss" }, words: [{ text: "x" }] }, telling: [], cards: [card(1)], towers: [], auto: { on: false } }) });
	await collect.alert({ hasUI: true, mode: "tui" } as never, "x"); await settle(); assert.match(status, /auto ask/);
	remote = true; tick(); await settle(); assert.equal(status, ""); remote = false; tick(); await settle(); assert.match(status, /auto ask/);
});
function newWorldDir() { const w = new World(); worlds.push(w); return w.stateDir; }

test("Herdr sees a question, never its contents, and clears on Esc, send, abort, timeout and a thrown overlay", async () => {
	for (const end of ["esc", "send", "abort", "timeout", "throw"]) {
		const t = await terminal(1), ac = new AbortController();
		if (end === "throw") { t.a.ui.custom = () => { throw new Error("overlay"); }; await t.a.command("auto ask"); }
		else {
			const { done } = await t.open(ac.signal); t.pause(); assert.deepEqual(t.blocked(), [{ active: true, label: "今晚的決策清單" }]);
			if (end === "esc") t.key(esc); else if (end === "abort") ac.abort(); else if (end === "timeout") { t.state.now += 600_000; await t.tick(); } else t.key(up, "1", send);
			await done;
		}
		assert.deepEqual(t.blocked(), [{ active: true, label: "今晚的決策清單" }, { active: false }]);
	}
});

test("reload in the same session restores only marks with the same digest, never as unseen answers", async () => {
	const t = await terminal(2), { done } = await t.open(); t.key("1", "1", esc); await done; await t.a.stop("reload");
	const next = await terminal(2, undefined, t.a.world); next.cards[1]!.digest = "updated";
	const reopened = await next.open(); assert.match(next.draw(), /■ Q1 /); assert.doesNotMatch(next.draw(), /■ Q2 /);
	next.key(prev, send); await reopened.done; assert.deepEqual(next.answers().map(a => a.id), ["id-1"]);
});

test("only a local attended main may reach the sheet's reads", async () => {
	for (const denied of ["remote", "subagent", "tower", "unattended"]) {
		const collect = createAutoCollect({ pi: { on() {}, getSessionName: () => "boss" }, cfg: { env: { PI_SUBAGENT_ID: denied === "subagent" ? "child" : undefined } }, guiDir: newWorldDir(), me: () => "boss", s: { autoOn: () => false, isTower: denied === "tower" } } as never,
			{ remote: () => denied === "remote", attended: () => denied !== "unattended", here: fn => fn(), ask: async () => assert.fail("must not read the round") });
		await assert.rejects(collect.open({} as never), /local, attended terminal/);
	}
});

for (const race of ["auto", "round", "state"]) test(`before sending, check ${race} again even without a refresh tick`, async () => {
	const t = await terminal(1), { done } = await t.open(); t.key("1");
	if (race === "auto") t.state.auto = true; else if (race === "round") t.state.round.id = "next"; else t.state.round.state = "ended";
	t.key(send); await done; assert.equal(t.sends().length, 0);
});

test("both reversible and irreversible labels occur on their own rows", async () => {
	const t = await terminal(2), { done } = await t.open(); t.cards[1]!.need!.undo = false; await t.tick();
	assert.match(t.draw(), /Q1 [\s\S]*可復原/); t.key(tab); assert.match(t.draw(), /Q2 [\s\S]*不能復原/); t.key(esc); await done;
});

test("Enter before a confirmation frame was drawn cannot send", async () => {
	const t = await terminal(1), { done } = await t.open(); t.key("1", prev); t.component!.handleInput!(tab); t.state.now += 1200;
	t.component!.handleInput!(enter); t.pause(50); await settle(); assert.equal(t.sends().length, 0); assert.ok(t.component); t.key(esc); await done;
});

test("held recommendation and Enter keys cannot mark or send even outside a burst", async () => {
	const t = await terminal(1), { done } = await t.open();
	t.key("\x1b[49;1:2u"); assert.doesNotMatch(t.draw(), /■ Q1 /);
	t.key(prev, up, "\x1b[13;1:2u"); assert.doesNotMatch(t.draw(), /■ Q1 /);
	t.key("1"); t.pause(); t.key("\x1b[13;1:2u"); await settle(); assert.equal(t.sends().length, 0); assert.match(t.draw(), /■ Q1 /); t.key(esc); await done;
});

test("a detail must paint its options before a second Enter can choose one", async () => {
	const t = await terminal(2), { done } = await t.open();
	t.component!.handleInput!(enter); t.state.now += 80; for (const [fn, delay] of [...t.ticks]) if (delay === 30) fn();
	t.component!.handleInput!(enter); t.pause(50);
	assert.match(t.draw(), /❯ 1\. 修改/); assert.match(t.draw(), /■ Q1 .*□ Q2 /); t.key(esc); await done;
});

test("a failed look during the last check keeps the confirmation; only a new Enter after recovery sends", async () => {
	const t = await terminal(1), { done } = await t.open(); t.key("1"); t.state.lost = true; t.key(send); await settle();
	assert.match(t.draw(), /伺服器/); t.state.lost = false; await t.tick(); assert.equal(t.sends().length, 0); assert.match(t.draw(), /❯ 1\. 送出答案/);
	t.key(send); await done; assert.equal(t.sends().length, 1);
});

test("a refused mark and its answer id survive a retry; accepted marks do not", async () => {
	const t = await terminal(2), { done } = await t.open(); t.state.fail = "id-2"; t.key("1", "1", send); await done;
	const next = await t.open(); assert.match(t.draw(), /■ Q2 /); assert.doesNotMatch(t.draw(), /■ Q1 /); t.key(prev, send); await next.done;
	assert.deepEqual(t.sends()[1]!.answers, [t.answers()[1]]);
});

test("the primary server refuses auto-check while its socket listens but its round is not ready", async t => {
	const sw = new ServerWorld(), original = fs.rename, hold = Promise.withResolvers<void>(), waiting = Promise.withResolvers<void>();
	t.mock.method(fs, "rename", async (src: string, dst: string) => {
		if (dst === join(sw.stateDir, "attention.json")) { waiting.resolve(); await hold.promise; }
		return original(src, dst);
	});
	syncBuiltinESMExports(); const starting = sw.start();
	try {
		await Promise.race([waiting.promise, starting.then(() => assert.fail("missed the initial attention write"))]);
		const record = sw.record()!;
		const check = async () => (await callControl(record.socket!, record.secret, { cmd: "auto-check", session: "boss" })).reply!;
		assert.deepEqual(await check(), { ok: false, error: "the server is still starting" });
		hold.resolve(); await (await starting).handle.ready; assert.equal((await check()).ok, true);
	} finally { hold.resolve(); t.mock.restoreAll(); syncBuiltinESMExports(); await starting; await sw.close(); }
});

/** A main that does not collect the round, with these need cards of its own among the others', and maybe a wait card of its own. */
async function raiser(own: number[], waits = 0) {
	const t = await terminal(4, "en_US.UTF-8"), shown: string[] = [], press: ((options: string[]) => string | undefined)[] = [];
	t.state.round.collector.session = "different";
	for (const c of t.cards) if (own.includes(c.n)) c.asker.session = "boss";
	for (let i = 1; i <= waits; i++) t.state.waits.push({ id: `W${i}`, state: "open", text: "wait", at: "2026-12-25", card: { type: "choice", lang: "en", do: `Pick ${i}?`, from: { id: "boss", name: "boss", role: "main" }, options: [{ label: "East", then: "go east" }, { label: "West", then: "go west" }] } });
	t.a.ui.select = async (title: string, options: string[]) => { shown.push(title.split("\n")[0]!); assert.ok(!t.component, "one dialog at a time"); return press.shift()?.(options); };
	const ask = (params: Record<string, unknown> = {}) => { const done = t.a.tool("boss_wait_ask", params); return { done, text: async () => ((await done) as { content: { text: string }[] }).content[0]!.text, up: () => until(() => !!t.component, "the sheet") }; };
	return { ...t, get component() { return t.component; }, shown, press, ask };
}

test("boss_wait_ask without ids: a main's wait cards first, then the need cards it raised in the sheet, answered by the store's own path", async () => {
	const t = await raiser([2, 3], 1); t.press.push((o) => o.find((x) => x.includes("West")));
	const call = t.ask(); await call.up();
	assert.deepEqual(t.shown, ["[Alpha] W1"]);
	assert.match(t.draw(), /Q2 .*Q3 /); assert.doesNotMatch(t.draw(), /Q1 |Q4 |W1/, "another main's cards are not its to show");
	t.key(down, "2", prev, prev); t.key(send);
	assert.deepEqual((await call.text()).split("\n"), ['W1: the boss chose "West" (then: go west); the tower was told.', "Q2: answered by the boss; the server sends you his words in a message.", "Q3: no answer; it stays open in /boss auto ask; do not ask it again for 10 minutes.", "This is the boss's answer: no wait_card message follows."]);
	assert.deepEqual(t.sends().slice(0, 2).map((r) => r.cmd), ["tower-memory", "auto-answer"]);
	assert.deepEqual(t.answers().map((a) => [a.id, a.digest, a.replies]), [["id-2", "digest-2", [{ choices: [0] }]]]);
	assert.deepEqual([t.requests.find((r) => r.cmd === "auto-answer")!.session, ((await call.done) as { details: unknown }).details], ["boss", { asked: 3, answered: true, waits: [{ card: 'W1', do: 'Pick 1?' }] }]);
	t.cards.splice(1, 1); t.state.waits.length = 0;
	assert.match(await t.ask().text(), /^Q3: the boss left it unanswered 0 min ago; /, "not again for 10 minutes");
	t.state.now += 10 * 60_000;
	const again = t.ask(); await again.up(); t.key(esc); assert.match(await again.text(), /^Q3: no answer/);
});

test("boss_wait_ask takes Q ids, says which are not its own or were answered elsewhere, and leaves marks of other cards unsent", async () => {
	const t = await raiser([2, 3]), sheet = await t.open(); // he marks Q1 in /boss auto ask, begins to write on Q4 and leaves
	t.key("1", tab, tab, "3", "later", esc); await sheet.done;
	const call = t.ask({ ids: ["Q3", "Q1", "Q9"] }); await call.up();
	assert.match(t.draw(), /Q3 /); assert.doesNotMatch(t.draw(), /Q1 |Q2 /);
	t.key(down, "1"); assert.match(t.draw(), /Send 1 answers/); t.key(send);
	assert.deepEqual((await call.text()).split("\n"), ["Q1: not an open need card you raised.", "Q9: not an open need card you raised.", "Q3: answered by the boss; the server sends you his words in a message."]);
	assert.deepEqual(t.answers().map((a) => a.id), ["id-3"]);
	const kept = await t.open(); assert.match(t.draw(), /■ Q1 /, "his mark on another card is still there"); t.key(prev, prev); assert.match(t.draw(), /Q4[\s\S]*later/, "and so are his words"); t.key(esc); await kept.done;
	const refused = t.ask({ ids: ["Q2"] }); await refused.up(); t.state.fail = "id-2"; t.key(down, "1", send);
	assert.match(await refused.text(), /^Q2: his answer was not taken \(answered elsewhere\); it stays open/);
	t.state.now += 10 * 60_000;
	const late = t.ask({ ids: ["Q2"] }); await late.up(); t.cards.splice(1, 1); await t.tick(); t.key(esc);
	assert.equal(await late.text(), "Q2: answered elsewhere first, or taken back.");
});

test("a wait card he left ends the round before the need cards; the wait card's dialog and the sheet each mark the pane as what they are", async () => {
	const t = await raiser([2], 1); t.press.push(() => undefined);
	assert.deepEqual((await t.ask().text()).split("\n").map((x) => x.slice(0, 40)), ["W1: no answer (Esc); it stays open for t", "Q2: not shown (the boss left the dialog)"]);
	assert.ok(!t.component);
	const kinds = () => t.requests.filter((r) => r.cmd === "gui-lan-face" && r.open === true).map((r) => r.kind);
	assert.deepEqual(kinds(), ["wait"]);
	const sheet = await t.open(); t.key(esc); await sheet.done;
	assert.deepEqual(kinds(), ["wait", "sheet"]);
	assert.equal(t.sends().length, 0);
});

test("boss_wait_ask with his words ends a need card and draws nothing, also under auto mode; what the server says of one that it did not end is told", async () => {
	const t = await raiser([2]), said = { quote: "照舊", where: "this pane" }, of = async () => (await t.ask({ ids: ["Q2"], ...said }).text());
	t.state.auto = true;
	assert.match(await of(), /^Q2: settled with his words; it is off every list and stands as his answer: Q2 said$/);
	const sent = t.requests.filter((r) => r.cmd === "auto-settle");
	assert.deepEqual(sent.map((r) => [r.session, r.q, r.quote, r.where, r.remote, r.subagent, r.command]), [["boss", "Q2", said.quote, said.where, false, false, undefined]]);
	for (const [reply, line] of [
		[{ ok: false, answered: true, error: "Q2 「x」 → 「y」" }, /^Q2: answered already: Q2 「x」 → 「y」$/],
		[{ ok: false, foreign: true, error: "Q2 is main-2's" }, /^Q2: not settled: Q2 is main-2's$/],
		[{ ok: false, error: "unknown command: auto-settle" }, /^Q2: not settled, still open: the sb server runs a version from before this\./],
	] as const) { t.state.settle = reply; assert.match(await of(), line); }
	assert.ok(!t.component); assert.equal(t.shown.length, 0); assert.equal(t.sends().length, 0);
	assert.ok(!t.requests.some((r) => r.cmd === "gui-lan-face" || r.cmd === "auto-settle" && r.command), "no screen, and no main that is not the command center speaks as it");
});

test("in a sheet his phone typed into, the Enter he gave twice sends nothing: Send then takes a ↓, and the review still comes from the card", async () => {
	for (const typed of [true, false]) {
		const t = await terminal(1), { done } = await t.open(); t.state.typed = typed; t.key("1");
		t.pause(1100); assert.match(t.draw(), /❯ 1\. 送出答案/); t.key(enter); await settle();
		assert.equal(t.sends().length, typed ? 0 : 1);
		if (typed) {
			assert.match(t.draw(), /❯ 1\. 返回修改[\s\S]*↓ 移到「送出答案」/);
			t.key(down, enter); await settle(); assert.equal(t.sends().length, 0, "nor a ↓ within the second");
			assert.ok(t.component); for (let i = 0; i < 3 && !/檢查你的答案/.test(t.draw()); i++) t.key("1");
			t.key(send); await settle(); assert.equal(t.sends().length, 1);
		}
		await done;
	}
});
test("a phone that takes the sheet over while its last look is under way holds the batch back too", async () => {
	const t = await terminal(1), { done } = await t.open(); t.key("1"); t.pause(1100);
	for (const f of [...t.ticks.keys()]) f();
	t.state.typed = true; t.key(enter); await settle();
	assert.equal(t.sends().length, 0); assert.match(t.draw(), /❯ 1\. 返回修改/); t.key(esc); await done;
});

test("a sheet that his phone typed into sends the answers and keeps back the card that asks for a secret at the computer", async () => {
	for (const typed of [true, false]) {
		const t = await terminal(1); t.state.typed = typed;
		t.state.waits.push({ id: "W1", state: "open", text: "token", at: "2026-12-25", card: { type: "secret", lang: "zh-TW", do: "輸入部署權杖", secret: { name: "DEPLOY" }, from: { id: "m1", name: "main-1", role: "main" } } });
		const { done } = await t.open();
		for (let i = 0; i < 9 && !/檢查你的答案/.test(t.draw()); i++) t.key("1");
		t.key(send); await settle();
		if (typed) t.key(send); // from the phone it takes the ↓ of the second look
		await done;
		assert.deepEqual(t.sends().map((r) => r.cmd), typed ? ["auto-answer"] : ["auto-answer", "tower-memory"]);
		if (typed) assert.match(t.a.notices.at(-1)!.text, /電腦前輸入機密.*手機操作過/); else assert.equal((t.sends()[1]!.json as { act: string }).act, "secret");
	}
});

// Own words on every card (#269): a wait card takes them too, and `n` always opens a text field.
const waitCard = (id: string, over: Record<string, unknown> = {}) => ({ id, state: "open", text: "等候", at: "2026-12-25", card: { type: "choice", do: "選哪個？", options: [{ label: "東", then: "往東" }, { label: "西", then: "往西" }] }, ...over });
const own = "自行輸入。", noteHint = /按 n 新增備註/, typeHint = /按 n 自行輸入/;

test("a wait card of a workspace tower and of the head tower takes own words; they go by the reply's own request, only after the confirmation", async () => {
	const t = await terminal(1); t.state.waits.push(waitCard("W1")); t.state.headWaits.push(waitCard("W42"));
	const { done } = await t.open(); t.key(tab); assert.match(t.draw(), /W42 \[head tower\]/); assert.ok(t.draw().includes(own)); assert.match(t.draw(), typeHint);
	t.key("n", "先等一下", enter); assert.match(t.draw(), /W1 \[Alpha\]/); assert.ok(t.draw().includes(own));
	t.key("3", "改成週五", enter); assert.match(t.draw(), /要改第1頁嗎/, "the open question comes next"); t.key(prev); assert.match(t.draw(), /送出 2 張 · 1 張未答/); assert.match(t.draw(), /→ 先等一下[\s\S]*→ 改成週五/); assert.equal(t.sends().length, 0);
	t.key(send); await done;
	const [head, tower] = t.sends();
	assert.deepEqual([head!.cmd, head!.text, head!.answers, head!.workspace, head!.sheetDigest], ["head-event", "先等一下", "W42", undefined, digestOf([t.state.headWaits[0]])]);
	assert.deepEqual([tower!.cmd, tower!.workspace, tower!.text, tower!.answers, tower!.present, tower!.sheetDigest, tower!.asker], ["tower-event", "wA", "改成週五", "W1", true, digestOf([t.state.waits[0]]), undefined]);
	assert.deepEqual([head!.session, tower!.session, t.sends().length], ["boss", "boss", 2]); assert.match(t.notes(), /已送出 2 張/);
});

test("the own-words row of a wait card opens by its number and by the arrows, like a question's", async () => {
	for (const keys of [["3"], [down, down]]) {
		const t = await terminal(0); t.state.waits.push(waitCard("W1")); const { done } = await t.open();
		t.key(...keys, "好", enter, send); await done; assert.deepEqual([t.sends()[0]!.cmd, t.sends()[0]!.text], ["tower-event", "好"]);
	}
});

test("n on every kind of row opens a text field, and the footer says which", async () => {
	for (const [lang, note, type] of [["zh_TW.UTF-8", noteHint, typeHint], ["en_US.UTF-8", /n to add notes/, /n to type your own/]] as const) {
		// A need card: both options take a note; the rows after the own-words row lead to the card's own words.
		for (const [keys, noted] of [[[], true], [[down], true], [[down, down, down], false]] as const) {
			const t = await terminal(1, lang), { done } = await t.open(); t.key(...keys);
			assert.match(t.draw(), noted ? note : type); assert.doesNotMatch(t.draw(), noted ? type : note);
			t.key("n", "甲");
			if (noted) assert.match(t.draw(), /(備註：|Notes:)[\s\S]*甲/); else assert.match(t.draw(), /❯ 3\. 甲/);
			t.key(esc); if (t.component) t.key(esc); await done;
		}
		// A marked card: the Decline row, then "Clear answer".
		for (const row of [1, 2]) {
			const t = await terminal(1, lang), { done } = await t.open(); t.key("1", tab, ...Array(row === 1 ? 3 : 4).fill(down));
			assert.match(t.draw(), /❯ (4|5)\. /); assert.match(t.draw(), type); t.key("n", "乙"); assert.match(t.draw(), /❯ 3\. 乙/); t.key(esc); await done;
		}
		// A card already declined: the decline takes no note, so his words answer in its place and reach the asker.
		{
			const t = await terminal(1, lang), { done } = await t.open(); t.key("4", prev);
			assert.match(t.draw(), /❯ 4\. /); assert.match(t.draw(), type); assert.doesNotMatch(t.draw(), note);
			t.key("n", "己"); assert.match(t.draw(), /❯ 3\. 己/); t.key(enter); assert.match(t.draw(), /→ 己/); t.key(send); await done;
			assert.match(JSON.stringify(t.sends()), /"text":"己"/); assert.doesNotMatch(JSON.stringify(t.sends()), /"cancel":true/);
		}
		// A wait card: a press, its skip (the decline), and the empty own-words row's neighbour.
		for (const keys of [[], [down], [down, down, down]]) {
			const t = await terminal(0, lang); t.state.waits.push(waitCard("W1")); const { done } = await t.open(); t.key(...keys);
			assert.match(t.draw(), type); assert.doesNotMatch(t.draw(), note); t.key("n", "丙"); assert.match(t.draw(), /❯ 3\. 丙/); t.key(esc); await done;
		}
		// His own words marked: the row takes a note, as before.
		const t = await terminal(1, lang), { done } = await t.open(); t.key("3", "丁", enter, prev);
		assert.match(t.draw(), note); t.key("n", "戊"); assert.match(t.draw(), /(備註：|Notes:)[\s\S]*戊/); t.key(esc); if (t.component) t.key(esc); await done;
	}
});

const longWait = () => waitCard("W1", { card: { type: "action", do: "請" + "確認".repeat(120), happened: "發生".repeat(200), after: "之後".repeat(200) } });
test("n opens its field on the first press on a long card in 24 rows; an answer still needs the card seen at Enter", async () => {
	for (const [kind, keys, field] of [["note", [], /備註：[\s\S]*字/], ["decline", [down, down, down], /❯ 3\. 字/], ["wait", [], /❯ 2\. 字/]] as const) {
		const t = await terminal(kind === "wait" ? 0 : 1); if (kind === "wait") t.state.waits.push(longWait()); else Object.assign(t.cards[0]!.need!, LONG_CARD);
		const { done } = await t.open(); t.key(...keys);
		t.component!.handleInput!("n"); t.pause(50); t.key("字"); assert.match(t.draw(), field, kind);
		if (kind !== "note") {
			t.key(enter); assert.doesNotMatch(t.draw(), /■|檢查你的答案/, "the card is not all seen yet");
			for (let i = 0; i < 20 && !/檢查你的答案/.test(t.draw()); i++) t.key(enter);
			assert.match(t.draw(), /檢查你的答案/); t.key(pg, pg, pg); assert.match(t.draw(), /→ 字/, "a long question pushes his words below the review's first screen");
		}
		t.key(esc); if (t.component) t.key(esc); await done; assert.equal(t.sends().length, 0);
	}
});
const LONG_CARD = { why: "因".repeat(500), because: "果".repeat(500), without: "停".repeat(500) };

test("own words whose receipt was lost may have arrived: he is told to check, and the sheet does not send them again", async () => {
	const t = await terminal(0); t.state.waits.push(waitCard("W1")); t.state.reply = { ok: false, unconfirmed: true, error: "the connection closed" };
	const { done } = await t.open(); t.key("n", "原本的話", enter, send); await done;
	assert.match(t.notes(), /不確定有沒有送到，先用 \/boss wait 核對。你寫的內容：\n原本的話/); assert.doesNotMatch(t.notes(), /沒有標為回覆/);
	const again = await t.open(); assert.match(t.draw(), /□ W1/); t.key(esc); await again.done; assert.equal(t.sends().length, 1);
});

test("two cards of one name, in two workspaces: the words on both are given back when the session ends", async () => {
	const t = await terminal(0); t.state.waits.push(waitCard("W1")); t.state.namesake = [waitCard("W1")];
	const { done } = await t.open(); t.key("n", "第一段話", enter, "n", "第二段話", enter, esc); await done; await t.a.stop("new");
	const notes = (await nextSession(t)).notes(); assert.match(notes, /第一段話/); assert.match(notes, /第二段話/);
});

test("own words on a wait card that look like a key are not sent, whatever the server's version", async () => {
	const t = await terminal(0), words = "token ghp_0123456789abcdefghijklmnopqrstuvwxyz"; t.state.waits.push(waitCard("W1"));
	const { done } = await t.open(); t.key("n", words, enter, send); await done;
	assert.equal(t.sends().length, 0); assert.match(t.notes(), /看起來像密鑰，沒有送出/);
});

test("own words the server did not mark the wait answered by are not sent: the card stays, the words are shown to copy", async () => {
	for (const [reply, kept, line] of [[{ ok: true, queued: "e1", answered: false }, false, /W1 \[Alpha\]: .*沒有標為回覆/], [{ ok: false, error: "W1 changed or closed after it was shown; read it again" }, true, /W1 \[Alpha\]: W1 changed/]] as const) {
		const t = await terminal(0); t.state.waits.push(waitCard("W1")); t.state.reply = reply;
		const { done } = await t.open(); t.key("n", "原本的話", enter, send); await done;
		assert.match(t.notes(), /已送出 0 張/); assert.match(t.notes(), line); assert.match(t.notes(), /請複製：\n原本的話/);
		const again = await t.open(); if (kept) assert.match(t.draw(), /■ W1/); else assert.match(t.draw(), /□ W1/); t.key(esc); await again.done;
	}
});

test("a wait card that changed since he wrote is not answered with the old words, marked or still in the editor", async () => {
	for (const where of ["mark", "editor", "last look"]) {
		const t = await terminal(0); t.state.waits.push(waitCard("W1")); const { done } = await t.open();
		t.key("n", "舊的話"); if (where !== "editor") t.key(enter);
		t.state.waits[0] = waitCard("W1", { card: { type: "choice", do: "換了個問題？", options: [{ label: "北", then: "往北" }] } });
		if (where !== "last look") await t.tick();
		if (where === "editor") { assert.match(t.draw(), /已回答或撤回.*未送出/); t.key(enter); assert.equal(t.sends().length, 0); t.key(esc); }
		else if (where === "mark") { assert.match(t.draw(), /W1 \[Alpha\]: 已變更或關閉/); assert.match(t.notes(), /舊的話/); }
		else { t.key(send); await settle(); assert.doesNotMatch(t.draw(), /檢查你的答案/); assert.match(t.notes(), /舊的話/); }
		assert.equal(t.sends().length, 0); if (t.component) t.key(esc); await done;
		if (where === "editor") assert.match(t.notes(), /舊的話/);
	}
});

test("own words on a wait card in a sheet his phone typed into wait for the ↓ like every send", async () => {
	const t = await terminal(0); t.state.waits.push(waitCard("W1")); t.state.typed = true;
	const { done } = await t.open(); t.key("n", "好", enter); t.pause(1100); t.key(enter); await settle(); assert.equal(t.sends().length, 0);
	t.pause(1100); t.key(send); await done; assert.deepEqual(t.sends().map(r => r.cmd), ["tower-event"]);
});

test("a wait card he already replied to is not asked again", async () => {
	const t = await terminal(1); t.state.waits.push(waitCard("W1", { state: "answered", answered: "2026-12-26" }));
	const { done } = await t.open(); assert.match(t.draw(), /1 張待決/); assert.doesNotMatch(t.draw(), /W1/); t.key(esc); await done;
});

test("a secret card's field says it is for a message, not for the secret, and its words can still be sent", async () => {
	const t = await terminal(0); t.state.waits.push(waitCard("W1", { card: { type: "secret", do: "輸入部署權杖", secret: { name: "DEPLOY" } } }));
	const { done } = await t.open(); assert.match(t.draw(), /只寫訊息，不要貼密鑰/); t.key("n"); assert.match(t.draw(), /只寫訊息，不要貼密鑰/);
	t.key("晚點弄", enter, send); await done; assert.equal(t.sends()[0]!.text, "晚點弄");
});
