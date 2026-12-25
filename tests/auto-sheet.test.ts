import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Component, visibleWidth } from "@earendil-works/pi-tui";
import { underBoss } from "../src/autoscope.ts";
import type { AskRecord } from "../src/server/askstore.ts";
import { settle, World } from "./fakes.ts";
import { until } from "./server-world.ts";

const enter = "\r", esc = "\x1b", down = "\x1b[B", up = "\x1b[A", pg = "\x1b[6~";
const card = (n: number, project = "甲專案"): AskRecord => ({
	v: 1, kind: "need", n, id: `id-${n}`, state: "open", blocking: false, since: 1, digest: `digest-${n}`, subject: "NOT THE QUESTION", asker: { session: `m${n}`, name: `main-${n}`, workspaceLabel: project },
	questions: [{ question: `要改第${n}頁嗎？`, options: ["原樣", "修改"] }], need: { why: "字太小", because: "會比較好讀", touches: [], where: ["own", "test"], recommend: 1, undo: "還原 page.ts", without: "維持原樣" },
});
const worlds: World[] = [];
afterEach(async () => { for (const world of worlds.splice(0)) await world.stopAll(); });
async function terminal(count = 14, locale = "zh_TW.UTF-8") {
	const world = new World(); worlds.push(world);
	const requests: Record<string, unknown>[] = [], ticks = new Map<() => void, number>(), cards = Array.from({ length: count }, (_, i) => card(i + 1, i < 6 ? "甲專案" : "乙專案"));
	const state = { rows: 24, now: Date.now(), auto: false, lost: false, face: false, fail: "", round: { id: "r", state: "collecting", words: [{ text: "睡到十一點" }], collector: { session: "boss" }, until: new Date(2026, 11, 26, 11).toISOString() }, waits: [] as Record<string, unknown>[] };
	const ask = async (r: Record<string, unknown>) => {
		requests.push(r);
		if (r.cmd === "gui-lan-face") { state.face = r.open === true; return { ok: true, face: "F" }; }
		if (r.cmd === "auto-alert") { state.round.words.push({ text: String(r.words) }); return { ok: true, amended: true, telling: ["Alice", "Bob"], round: state.round, cli: "node cli.mjs" }; }
		if (r.cmd === "auto-round") return state.lost ? { ok: false, error: "no server" } : { ok: true, round: structuredClone(state.round), cards: structuredClone(cards), asked: 36, reported: 23, open: cards.length };
		if (r.cmd === "boss-waits") return { ok: true, auto: { on: state.auto }, towers: [{ workspace: "wA", label: "Alpha", waits: state.waits }] };
		if (r.cmd === "auto-answer") return { ok: true, results: (r.answers as AskRecord[]).map(({ id }) => id === state.fail ? { id, status: 409, reason: "answered elsewhere" } : { id, status: 200, outcome: "accepted" }) };
		if (r.cmd === "tower-memory") return { ok: true, status: 200, body: {} };
		return { ok: true };
	};
	const a = world.agent({ id: "boss", pane: "wA:p1", tab: "wA:t1", env: { LC_ALL: locale }, ui: true, deps: { ask, now: () => state.now, face: { every: (fn, ms) => (ticks.set(fn, ms), () => void ticks.delete(fn)) } } });
	a.terminalEditor();
	let component: Component | undefined, protectedHere = false;
	a.ui.custom = (factory: Parameters<ExtensionContext["ui"]["custom"]>[0]) => new Promise(resolve => {
		protectedHere = state.face && underBoss();
		component = factory({ requestRender() {}, terminal: state } as never, { fg: (_: string, s: string) => s } as never, {} as never, v => { component = undefined; resolve(v); }) as Component;
	});
	await a.start(); await a.promote();
	const draw = (width = 80) => { const lines = component!.render(width); assert.ok(lines.length <= 24 && lines.every(l => visibleWidth(l) <= width), lines.join("\n")); return lines.join("\n"); };
	return { a, state, cards, requests, ticks, draw, get component() { return component; },
		tick: async () => { for (const f of [...ticks.keys()]) f(); await settle(); },
		open: async (tool?: AbortSignal | true) => {
			const done = tool ? a.tool("boss_wait_ask", { answer: "NOT MY WORDS", replies: [{ choices: [0] }] }, { signal: tool === true ? undefined : tool }) : a.command("auto ask");
			await Promise.race([until(() => !!component, "decision sheet"), done]);
			assert.ok(component, `sheet not opened: ${a.notices.at(-1)?.text}`); assert.ok(protectedHere); draw(); return { done };
		},
		key: (...keys: string[]) => { for (const key of keys) { component!.handleInput!(key); if (component) draw(); } },
		sends: () => requests.filter(r => r.cmd === "auto-answer" || r.cmd === "tower-memory"),
		answers: () => requests.find(r => r.cmd === "auto-answer")?.answers as { id: string; digest: string; answerId: string; replies?: unknown[]; cancel?: boolean }[],
	};
}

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

test("14 and 60 cards, 80 and 200 columns: a and A mark only the listed versions, keeping the cursor's row and naming a late refusal", async () => {
	for (const count of [14, 60]) {
		const t = await terminal(count), { done } = await t.open();
		for (const width of [80, 200]) {
			const frame = t.draw(width); assert.match(frame, new RegExp(`今晚 · 做到 11:00 · 23/36 已回 · ${count} 張待決`));
			assert.match(frame, /甲專案（6）/); assert.match(frame, /要改第1頁嗎？.*修改.*建議/); assert.doesNotMatch(frame, /NOT THE QUESTION/);
			for (const hint of ["↑↓", "空白", "a ", "A ", "Enter", "s ", "Esc"]) assert.ok(frame.includes(hint), hint);
		}
		t.key("a"); assert.equal(t.draw().match(/✓/g)?.length, 6); t.key(...Array(7).fill(down), "A");
		const pos = () => t.draw().split("\n").findIndex(l => l.includes("❯") && l.includes("Q8 ")), at = pos(); assert.ok(at > 0);
		t.cards.push(card(101)); await t.tick(); assert.equal(pos(), at); assert.match(t.draw(), /· Q101 /);
		t.cards[0]!.digest = "replaced"; t.cards[2]!.state = "answered"; await t.tick(); assert.equal(pos(), at); assert.doesNotMatch(t.draw(), /✓ Q1 |✓ Q3 /);
		t.state.fail = "id-2"; t.key("s"); assert.equal(t.sends().length, 0); assert.match(t.draw(), new RegExp(`送出 ${count - 2} 張`));
		t.key(enter); await done;
		assert.equal(t.sends().length, 1); assert.equal(t.answers().length, count - 2); assert.ok(t.answers().every(a => !["id-101", "id-1", "id-3"].includes(a.id)));
		assert.match(t.a.notices.at(-1)!.text, /Q2.*answered elsewhere/);
	}
});

test("a short terminal cannot confirm invisible counts; resizing restores them, and the 80-column footer keeps each key with its meaning", async () => {
	const t = await terminal(2), { done } = await t.open();
	assert.match(t.draw(80), /s 送出 · Esc 離開/);
	t.key("A", "s"); t.state.rows = 5; assert.doesNotMatch(t.draw(), /Enter 確認送出/);
	t.key(enter); assert.ok(t.component); assert.equal(t.sends().length, 0);
	t.state.rows = 24; assert.match(t.draw(), /送出 2 張/); t.key(enter); await done; assert.equal(t.answers().length, 2);
});

test("risk labels and full details survive long Chinese; the recommended option is first, not necessarily index zero", async () => {
	const t = await terminal(2), c = t.cards[0]!;
	c.questions![0]!.question = "中文".repeat(235) + "不可以刪？"; c.questions![0]!.options[1] = "檔案".repeat(50) + "最後一個字";
	Object.assign(c.need!, { undo: false, touches: ["production", "delete", "access", "money", "outside"] });
	const { done } = await t.open();
	for (const width of [80, 200]) for (const label of ["正式區", "刪除", "權限", "花錢", "對外", "不能復原"]) assert.ok(t.draw(width).split("\n").find(l => l.includes("Q1 "))?.includes(label), label);
	t.key(enter); let all = t.draw(); for (let n = 0; n < 6; n++) { t.key(pg); all += t.draw(); }
	for (const label of ["不可以刪？", "最後一個字", "字太小", "會比較好讀", "維持原樣", "自己的檔案和分支", "沒有客戶使用的測試環境"]) assert.ok(all.replaceAll("\n", "").includes(label), label);
	t.key(enter, "s"); for (const kind of ["正式區", "刪除", "權限", "花錢", "對外", "不能復原"]) assert.ok(t.draw().includes(`${kind} 1`), kind);
	t.key(enter); await done; assert.deepEqual(t.answers()[0]!.replies, [{ choices: [1] }]);
});

test("only keys, no tool words: Esc keeps the selection across both doors; option + condition, own words, decline, space and group", async () => {
	const t = await terminal(), { done } = await t.open(true), note = "  只在 β 版  ", text = "翌日  مرحبا 👋";
	t.key("a", enter, down, "n", note, enter, down, enter, down, down, enter, text, enter, down, enter, down, down, down, enter, down, " ", "s");
	assert.match(t.draw(), /送出 5 張/); t.key(esc); await done; assert.equal(t.sends().length, 0); assert.equal(t.state.face, false);
	const again = await t.open(); assert.equal(t.draw().match(/✓/g)?.length, 5); t.key("1", "y", "s"); assert.equal(t.sends().length, 0);
	t.key(enter); await again.done; assert.equal(t.answers().length, 5);
	assert.deepEqual(t.answers().map(a => [a.id, a.replies ?? a.cancel]), [["id-1", [{ choices: [0], note }]], ["id-2", [{ text }]], ["id-3", true], ["id-5", [{ choices: [1] }]], ["id-6", [{ choices: [1] }]]]);
	assert.equal(new Set(t.answers().map(a => a.answerId)).size, 5); assert.ok(t.answers().every(a => a.digest === `digest-${a.id.slice(3)}`));
});

test("a stale detail or confirmation never marks the replacement; a new arrival during confirmation cannot ride along", async () => {
	const t = await terminal(2), { done } = await t.open(); t.key(enter, down); t.cards[0]!.digest = "new"; await t.tick();
	assert.doesNotMatch(t.draw(), /✓ Q1 /); t.key("A", "s"); assert.match(t.draw(), /送出 2 張/); t.cards[0]!.digest = "newer"; await t.tick();
	assert.doesNotMatch(t.draw(), /送出 2 張/); t.key("s"); t.cards.push(card(3)); await t.tick(); t.key(enter); await done; assert.deepEqual(t.answers().map(a => a.id), ["id-2"]);
});

test("auto, off during collection, lost server, aborted turn and 10 idle minutes close cleanly; marks survive reopening and a restart", async () => {
	for (const event of ["auto", "off", "server", "abort", "quiet"]) {
		const t = await terminal(2), ac = new AbortController(), { done } = await t.open(ac.signal); t.key(" ");
		if (event === "auto") t.state.auto = true;
		if (event === "off") t.state.round.state = "ended";
		if (event === "server") t.state.lost = true;
		if (event === "abort") ac.abort();
		if (event === "quiet") { t.state.now += 599_999; await t.tick(); assert.ok(t.component); t.state.now++; }
		await t.tick(); assert.ok(!t.component, event); await done; assert.ok(!t.state.face); assert.equal(t.sends().length, 0);
		assert.match(t.a.notices.at(-1)!.text, /保留/); t.state.auto = t.state.lost = false; t.state.round.state = "collecting";
		const next = await t.open(); t.state.round = structuredClone(t.state.round); await t.tick(); assert.match(t.draw(), /✓ Q1 /); t.key(esc); await next.done;
	}
});

test("the no-id tool falls back outside the collector, named waits never open the sheet; a typed ask still works after off", async () => {
	const t = await terminal(2, "en_US.UTF-8");
	await t.a.tool("boss_wait_ask", { ids: ["W9"] }); assert.ok(!t.requests.some(r => r.cmd === "auto-round"));
	t.state.round.collector.session = "different";
	assert.match(JSON.stringify(await t.a.tool("boss_wait_ask")), /No open wait/);
	t.state.round.state = "ended";
	const { done } = await t.open(); assert.match(t.draw(), /Tonight · 2 open/); t.key(" ", "s", "\x1b[D", esc); await done; assert.equal(t.sends().length, 0);
});

test("Esc after editing sends nothing; the current card closing drops its mark and a saved condition stays visible in full", async () => {
	const t = await terminal(3), { done } = await t.open(); t.key(enter, "n", "只限週五", enter, enter); assert.match(t.draw(), /只限週五/);
	t.cards.shift(); await t.tick(); assert.match(t.draw(), /Q1.*已變更或關閉/); assert.doesNotMatch(t.draw(), /✓ Q2 /); t.key(esc); await done;
	assert.equal(t.sends().length, 0);
});

test("a replacement received but not rendered is never bulk marked; a lost server between confirm and submit cannot take the marks", async () => {
	const t = await terminal(2), { done } = await t.open(); t.key(" "); t.cards.push(card(3)); await t.tick();
	t.component!.handleInput!("A"); assert.doesNotMatch(t.draw(), /✓ Q3 /); t.key("s"); t.state.lost = true; t.key(enter); await done;
	assert.equal(t.sends().length, 0); assert.match(t.a.notices.at(-1)!.text, /保留 1/);
});

test("wait cards have no recommendation: explicit choice only, with the recorded tower and no synthetic answer or asker", async () => {
	const t = await terminal(1); t.state.waits.push({ id: "W1", state: "open", text: "等候", at: "2026-12-25", card: { type: "choice", do: "選哪個？", options: [{ label: "東", then: "往東" }, { label: "西", then: "往西" }] } });
	const { done } = await t.open(); t.key("A"); assert.match(t.draw(), /原有等待卡（1）/); assert.doesNotMatch(t.draw(), /✓ .*W1/);
	t.key(down, enter, down, enter, up, "s"); assert.equal(t.sends().length, 0); assert.match(t.draw(), /等待卡 1/); t.key(enter); await done;
	const press = t.sends().find(r => r.cmd === "tower-memory")!, json = press.json as Record<string, unknown>;
	assert.deepEqual([press.workspace, press.via, json.op, json.act, json.option, json.asker], ["wA", "ask", "press", "choose", 1, undefined]); assert.ok(json.sheetDigest);
});
