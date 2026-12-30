import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { autoSummary, parseAuto, reportSummary } from "../src/autostate.ts";
import { createBossAuto } from "../src/bossauto.ts";
import { onNotice } from "../src/autotext.ts";
import type { AskRecord } from "../src/server/askstore.ts";
import { autoReply } from "../src/server/autoops.ts";
import { type Before, type Night, ROUND_FILE } from "../src/server/autoround.ts";
import { endEvent, type Report, reportText } from "../src/server/autotower.ts";
import { callControl, type Reply, type Request } from "../src/server/socket.ts";
import { type Entry, updateMemory } from "../src/server/towermemory.ts";
import { settleWait } from "../src/server/waitsettle.ts";
import { StubClient } from "./intercom-fakes.ts";
import { answered, busy, card, MIN, plan, roundWorlds, START } from "./round-world.ts";
import { until as eventually } from "./server-world.ts";
import { settle, until, World } from "./fakes.ts";
import { TowerWorld } from "./tower-world.ts";

// Auto mode with a round before it (docs/specs/2026-12-25-auto-alert.md, Stage two and The morning list): what the sessions, the confirm and the collector get, and the list of the morning. A broken round costs its own part, never a
// switch, and a reader of the older build reads every file as before.

const { world, root } = roundWorlds();
type Server = ReturnType<ReturnType<typeof world>["server"]>;
const boss = (session?: string) => ({ via: "pi" as const, name: "boss", ...(session ? { requester: { session } } : {}) });
const check = (s: Server, over: Record<string, unknown> = {}) => { const v = s.auto.view(), r = { cmd: "auto-check", session: "m1", rev: v.rev, hash: v.hash, ...over }; return s.round.withNight(autoReply(s.auto, r as Request)!, r); };
const free = (over: Record<string, unknown> = {}) => card({ q: "索引要重建嗎？", why: "查詢變慢", because: "十分鐘就好", without: "整晚都慢", options: ["重建", "等早上"], touches: "none", where: "own", undo: "換回舊索引", ...over });
const report = () => JSON.parse(readFileSync(join(root(), "auto-report.json"), "utf8")) as Report;
const targets = (w: ReturnType<typeof world>, to: string) => w.to(to).filter((x) => x.text.startsWith("The target of this night"));

test("a session's check carries the night only with a round, for the server's own switch on; an older session reads the rest as before", async () => {
	const w = world([busy("m1"), busy("ally")], { links: ["ally"] }), s = w.server();
	s.auto.switchOn(boss());
	assert.deepEqual(await check(s), { ok: true, own: true, on: true }, "no round: as today");
	s.auto.switchOff(boss());
	w.at.now += MIN;
	await s.alert("睡到十一點");
	await s.ask("auto-until", { session: "boss", until: "11:00" });
	assert.equal("night" in (await check(s)), false, "not on yet");
	s.auto.switchOn(boss());
	assert.deepEqual(await check(s), { ok: true, own: true, on: true, night: { until: w.file().until, words: "睡到十一點", collector: "boss-main" } });
	for (const [session, night] of [["ally", { none: true }], ["nobody", {}], [undefined, undefined]] as const) assert.deepEqual(await check(s, { session }), { ok: true, own: true, on: true, ...(night ? { night } : {}) }, `${session}: his words go to no teammate, nor to one nobody knows`);
	assert.deepEqual(await check(s, { hash: "x" }), { ok: true, own: false, on: true });
	s.auto.switchOff(boss());
	assert.deepEqual(await check(s), { ok: true, own: true, on: false });
});

test("a round that cannot be read or written costs no session the switch, either way", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert();
	await s.ask("auto-ask", { session: "m1", need: card() });
	rmSync(join(root(), ROUND_FILE));
	mkdirSync(join(root(), ROUND_FILE)); // every write of the round fails from here on
	assert.deepEqual([s.auto.switchOn(boss("m1")).ok, s.auto.view().on], [true, true]);
	assert.deepEqual(await check(s), { ok: true, own: true, on: true });
	s.asks.store.list = () => { throw new Error("no cards"); };
	const off = s.auto.switchOff(boss());
	assert.deepEqual([off.ok, s.auto.view().on, (await check(s)).own, "night" in report()], [true, false, true, false]);
	assert.match(String((off as { report?: string }).report), /^Auto mode ended/);
	assert.ok(w.at.log.some(([e]) => e === "auto-night-report"));
});

test("his words with /boss auto on are the last of the round, and auto.json stays readable to every build whatever they hold", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert("晚安");
	const on = async (said: string, name = "boss") => {
		const staged = autoReply(s.auto, { cmd: "auto-on", said, name } as Request, undefined, s.round)!;
		assert.equal(autoReply(s.auto, { cmd: "auto-confirm", id: (staged.pending as { id: string }).id, name } as Request)!.ok, true);
	};
	await on("/boss auto on 睡到十點 ");
	assert.deepEqual([w.file().words.map((x) => x.text), ((await check(s)).night as Night).words], [["晚安", "睡到十點"], "睡到十點"]);
	for (const [said, name] of [[`/boss auto on ${"睡 ".repeat(120)}`, "boss"], ["/boss auto on \u0007a b 😴", "boss"], ["/boss auto on", "n".repeat(79)], ["/boss auto on", "n".repeat(72)], ["/boss auto on", "n".repeat(69)]] as const) {
		s.auto.switchOff(boss());
		await on(said, name);
		assert.equal(parseAuto(readFileSync(join(root(), "auto.json"), "utf8"))?.on, true, JSON.stringify([said.slice(0, 30), name.length]));
	}
});

test("auto mode started in another pane of his moves the collector there; the page, a tower, a subagent and a teammate's main move nothing", async () => {
	for (const [session, collector] of [["phone", "phone"], [undefined, "boss"], ["t0", "boss"], ["w1", "boss"], ["ally", "boss"], ["nobody", "boss"]] as const) {
		const w = world([busy("m1"), { key: "phone" }, { key: "t0", role: "tower" as never }, { key: "w1", role: "subagent" }, busy("ally")], { links: ["ally"] }), s = w.server();
		await s.alert();
		s.auto.switchOn(boss(session));
		await s.round.settled();
		assert.equal(w.file().collector.session, collector, String(session));
		assert.equal((await s.ask("auto-until", { session: collector, until: "11:00" })).ok, true);
		s.auto.switchOff(boss());
		s.round.stop();
		rmSync(join(root(), ROUND_FILE));
	}
});

test("at the target the collector is told once, also across a restart; not before it, not when he is back", async () => {
	const w = world([busy("m1"), busy("m2")]), s = w.server();
	await s.alert("睡到兩點");
	await s.ask("auto-report", { session: "m1", report: plan({ safeStop: "每批之間" }) });
	await s.ask("auto-until", { session: "boss", until: "02:00" });
	s.auto.switchOn(boss());
	const at = Date.parse(w.file().until!);
	await s.pass(at - w.at.now - 4000);
	assert.equal(targets(w, "boss").length, 0);
	w.at.took = () => "unknown";
	await s.pass(6000);
	assert.equal(targets(w, "boss").length, 1);
	s.round.stop();
	w.at.took = () => "delivered";
	const next = w.server();
	await next.pass(10 * MIN);
	const [a, b, more] = targets(w, "boss");
	assert.deepEqual([a!.id, a!.text, more], [b!.id, b!.text, undefined]);
	for (const part of ["02:00", "grants nothing", "「睡到兩點」", "is let finish", "m1-name 「每批之間」", "auto report"]) assert.ok(a!.text.includes(part), part);
	assert.equal((await next.ask("auto-until", { session: "boss", until: "03:00" })).ok, true);
	await next.pass(60 * MIN);
	assert.equal(targets(w, "boss").length, 3, "another target is another message");
	await next.ask("auto-until", { session: "boss", until: "04:00" });
	next.auto.switchOff(boss());
	await next.pass(90 * MIN);
	assert.equal(targets(w, "boss").length, 3);
});

test("the target goes to the session the collector rotated to, and to the head tower when it is gone, once one is open", async () => {
	for (const rotates of [true, false]) {
		const w = world([busy("m1")]), s = w.server();
		await s.alert();
		await s.ask("auto-until", { session: "boss", until: "02:00" });
		s.auto.switchOn(boss());
		w.at.units = [busy("m1"), ...(rotates ? [{ key: "boss2" }] : [])];
		if (rotates) w.at.rotated = new Map([["boss", "boss2"]]);
		w.at.headOpen = false;
		await s.pass(Date.parse(w.file().until!) - w.at.now + 2 * MIN);
		assert.equal(targets(w, "boss2").length, rotates ? 1 : 0);
		w.at.headOpen = true;
		await s.pass(5 * MIN);
		assert.deepEqual([w.at.head.length, targets(w, "boss").length], [rotates ? 0 : 1, 0]);
		if (!rotates) assert.match(w.at.head[0]!.text, /^The target of this night has come: 02:00/);
		s.auto.switchOff(boss());
		s.round.stop();
		rmSync(join(root(), ROUND_FILE));
	}
});

test("the confirm shows the target, the open cards and who did not report; without a round it is as it was", async () => {
	const w = world([busy("m1"), busy("m2"), busy("deaf")]), s = w.server();
	w.at.took = (x) => (x.to === "deaf" ? "failed" : "delivered");
	const stage = () => autoReply(s.auto, { cmd: "auto-on" } as Request, undefined, s.round)!;
	assert.equal("before" in stage(), false);
	await s.alert();
	await s.pass(2 * MIN);
	await s.ask("auto-report", { session: "m1", report: plan({ needs: [card()] }) });
	const drawn: string[] = [], told: string[] = [];
	const run = createBossAuto({ pi: { getSessionName: () => "boss" }, cfg: { env: {} }, s: {}, guiDir: root(), me: () => "boss", tell: (t: string) => void told.push(t) } as never, { ask: async (r: Record<string, unknown>) => autoReply(s.auto, r as Request, undefined, s.round)! } as never);
	const ctx = { hasUI: true, ui: { confirm: async (_t: string, body: string) => (drawn.push(body), false) } } as never;
	await run("on", ctx);
	assert.match(drawn[0]!, /^\/boss auto on\n\nNo target is set \(the latest plan runs until 05:30\): nobody is told to stop\.\n1 card still open: it waits until you are back\.\nWhere they change something: elsewhere \(其他地方\) 1\.\n1 of 3 mains reported\.\nNo report from: m2-name\.\nNot reached: deaf-name\.\n\nWhile auto mode is on/);
	await s.ask("auto-until", { session: "boss", until: "11:00" });
	await run("confirm", ctx);
	assert.match(drawn[1]!, /\nTarget: 11:00\.\n/);
	await run("on 睡到十一點", ctx);
	assert.match(drawn[2]!, /^\/boss auto on 睡到十一點\n/);
	await run(`on ${"睡".repeat(181)}`, ctx);
	assert.deepEqual([drawn.length, told.at(-1)!.includes("181 characters")], [3, true], "words are never cut");
	s.auto.switchOff(boss());
	await run("on", ctx);
	assert.match(drawn[3]!, /^\/boss auto on\n\nWhile auto mode is on/);
	assert.equal(s.auto.view().on, false);
});

/** A night with one of each. */
async function oneNight() {
	const w = world([busy("m1"), busy("m2")]), s = w.server();
	await s.alert("晚安");
	await s.ask("auto-report", { session: "m1", report: plan({ tonight: ["跑測試", "寫文件"], needs: [card(), card({ q: "他答了？" })] }) });
	await s.ask("auto-report", { session: "m2", report: plan({ tonight: ["整理"] }) });
	answered(s, s.asks.store.list()[1]!, { choices: [0] });
	s.auto.switchOn(boss());
	w.at.now += 10 * MIN;
	assert.equal((await s.ask("auto-ask", { session: "m2", need: free() })).go, true);
	assert.equal((await s.ask("auto-ask", { session: "m2", need: free({ q: "這批要刪除嗎？", undo: false }) })).go, undefined);
	await s.ask("auto-report", { session: "m1", report: { reached: ["跑測試"] } });
	w.at.now += 60 * MIN;
	return { w, s };
}

test("the morning list says first what was decided without him and how to undo it, then what waits, then plan against reached", async () => {
	const { w, s } = await oneNight(), off = s.auto.switchOff(boss()), text = String((off as { report?: string }).report), r = report();
	assert.deepEqual(r.night!.ruled.map((x) => [x.q, x.by, x.question, x.option, x.undo, x.where]), [["Q3", "m2-name", "索引要重建嗎？", "重建", "換回舊索引", ["own"]]]);
	assert.deepEqual(r.night!.open.map((x) => [x.q, x.touches, x.undo, x.where]), [["Q1", ["production"], true, ["elsewhere"]], ["Q4", [], false, ["own"]]]);
	assert.deepEqual(r.night!.plans, [{ by: "m1-name", tonight: ["跑測試", "寫文件"], reached: ["跑測試"] }, { by: "m2-name", tonight: ["整理"] }]);
	const order = ["Decided by the night rule, not by you (1)", "- Q3 at 00:50, m2-name: 「索引要重建嗎？」 → 「重建」. Undo: 「換回舊索引」 Where: own (自己的檔案和分支).", "Questions that wait for you (2)", "- Q1, m1-name: 「放上正式區？」 It recommends 「測試通過就放」. Where: elsewhere (其他地方). Touches production.", "- Q4, m2-name: 「這批要刪除嗎？」 It recommends 「重建」. Where: own (自己的檔案和分支). Cannot be undone.", "No parked wait still needs your answer.", "What each main planned and reached:", "- m1-name: planned 「跑測試」; 「寫文件」. Reached 「跑測試」.", "- m2-name: planned 「整理」. No word of what it reached."].map((part) => { const i = text.indexOf(part); assert.ok(i > 0, part); return i; });
	assert.deepEqual(order, [...order].sort((a, b) => a - b));
	assert.doesNotMatch(text, /他答了/, "one he answered himself is no news");
	assert.match(endEvent(r), /The night rule decided 1 question without him, and 2 wait for him: tell him once that \/boss auto in any pi lists them\./);
	assert.equal(w.file().state, "ended");
	// A pane that did not end the period prints the same part.
	const told: string[] = [];
	await createBossAuto({ pi: {}, cfg: { env: {} }, s: {}, guiDir: root(), me: () => "", tell: (t: string) => void told.push(t) } as never, { ask: async (r: Record<string, unknown>) => autoReply(s.auto, r as Request, undefined, s.round)! } as never)("", { hasUI: true } as never);
	assert.match(told[0]!, /^Auto mode is off\. Last time it ended[^]*\nDecided by the night rule[^]*\n- Q4, m2-name/);
	// It stood in a terminal of his, so the next night's list holds its own only.
	w.at.now += 10 * 60 * MIN;
	for (const c of s.asks.store.list({ open: true })) s.asks.store.close(c.id, "withdrawn");
	s.auto.switchOn(boss());
	w.at.now += MIN;
	s.auto.switchOff(boss());
	assert.deepEqual([report().night?.ruled, report().night?.plans], [[], []], "nothing of the first night");
});

test("every field of today's return list stands beside the new one, so an older reader reads it", async () => {
	const { s } = await oneNight();
	s.auto.switchOff(boss());
	const { night: _night, ...old } = report();
	assert.deepEqual(Object.keys(old).sort(), ["boxes", "decided", "foreign", "lines", "off", "on", "parked", "since", "stillWaiting", "until", "v"]);
	assert.equal(reportSummary(root())?.parked, 0);
	assert.equal(autoSummary(root()).report?.until, old.until);
	writeFileSync(join(root(), "auto-report.json"), JSON.stringify(old));
	assert.doesNotMatch(reportText(old), /night rule/);
	assert.equal(endEvent(old).includes("night rule"), false);
});

test("a period that ended before the server had read the round gets its cards into the list once it has", async () => {
	const { w, s } = await oneNight();
	s.auto.switchOff(boss());
	s.round.stop();
	const file = report();
	writeFileSync(join(root(), "auto-report.json"), JSON.stringify({ ...file, night: undefined })); // the off of a server whose round was not there yet
	w.server();
	assert.deepEqual(report().night!.ruled.map((x) => x.q), ["Q3"]);
	assert.deepEqual({ ...report(), night: 0 }, { ...file, night: 0 });
});

test("a session's notice says he rests, until when, his words and how to post; a subagent hears none of it", async (t) => {
	const w = new World();
	t.after(() => w.stopAll());
	const { createAutoMode } = await import("../src/server/automode.ts");
	const auto = createAutoMode({ dir: w.stateDir, now: () => START, log: () => {} }), night = { until: new Date(2026, 11, 25, 11, 0).toISOString(), words: "睡到十一點", collector: "boss-main" };
	auto.start();
	const agent = async (id: string, pane: string, over: { env?: Record<string, string> } = {}) => { const a = w.agent({ id, pane, tab: "wA:t1", ui: true, ...over, deps: { adoptMs: 15, ask: async (r) => (r.cmd === "auto-check" ? { ok: true, own: auto.check(r.rev, r.hash), night } : { ok: false, error: "x" }) } }); await a.start(); return a; };
	const main = await agent("m1", "wA:p1"), kid = await agent("k1", "wA:p2", { env: { PI_SUBAGENT_ID: "k1" } });
	auto.switchOn(boss());
	const texts = (a: typeof main) => a.sent.filter((m) => m.customType === "straw-auto").map((m) => m.content);
	await until(() => texts(main).length === 1, "the notice");
	assert.match(texts(main)[0]!, /auto mode is on since[^]*He rests now, until about 11:00; boss-main collects the night\. His words: 「睡到十一點」[^]*auto ask[^]*Before 11:00, post what you reached[^]*"reached"/);
	await settle();
	assert.doesNotMatch(JSON.stringify(kid.sent), /睡到十一點/);
	assert.doesNotMatch(onNotice("2026-12-25T00:00:00Z", "train", night), /auto ask/);
	assert.doesNotMatch(onNotice("2026-12-25T00:00:00Z", "main"), /He rests now/);
});

test("a running server takes a round through the night: the confirm, a session's check, a go, a wait, and the list at auto off", async (t) => {
	const w = new TowerWorld();
	t.after(() => w.close());
	const at = (n: number) => ({ herdrLocation: { paneId: `wA:p${n}`, tab: { id: "wA:t1", label: "work" }, workspace: { id: "wA", label: "Alpha" } }, pid: process.pid });
	const client = Object.assign(new StubClient(), { sessions: [{ id: "boss", name: "boss-main", ...at(1) }, { id: "m1", name: "docs-main", status: "working", ...at(2) }] });
	for (const n of [1, 2]) w.herdr.panes.push({ pane_id: `wA:p${n}`, tab_id: "wA:t1", workspace_id: "wA", agent: "pi", agent_status: n === 2 ? "working" : "idle", tokens: { sb_role: "main" } } as never);
	const run = await w.start({ intercom: async () => w.intercom(client) });
	await run.handle.ready;
	const ask = async (r: Record<string, unknown>) => (await callControl(run.handle.endpoint, w.record()!.secret, r as { cmd: string })).reply as Reply;
	assert.equal((await ask({ cmd: "auto-alert", words: "晚安", session: "boss", name: "boss-main" })).ok, true);
	await eventually(() => client.sent.some((m) => m.to === "m1"), "the message");
	assert.equal((await ask({ cmd: "auto-report", session: "m1", report: plan({ needs: [card()] }) })).ok, true);
	const staged = await ask({ cmd: "auto-on", session: "boss", name: "boss-main" });
	assert.deepEqual([(staged.before as Before).open, (staged.before as Before).reported], [1, 1]);
	assert.equal((await ask({ cmd: "auto-confirm", id: (staged.pending as { id: string }).id, session: "boss" })).ok, true);
	const state = (await ask({ cmd: "auto-state" })).state as { rev: number; hash: string };
	assert.deepEqual((await ask({ cmd: "auto-check", session: "m1", rev: state.rev, hash: state.hash })).night, { words: "晚安", collector: "boss-main" });
	assert.equal((await ask({ cmd: "auto-ask", session: "m1", need: free() })).go, true);
	const cards = (await ask({ cmd: "auto-round" })).cards as AskRecord[];
	assert.deepEqual(cards.map((c) => [c.n, c.state, c.closed?.why]), [[1, "open", undefined], [2, "closed", "rule"]]);
	const off = await ask({ cmd: "auto-off" });
	assert.match(String(off.report), /Decided by the night rule, not by you \(1\)[^]*Q2[^]*Questions that wait for you \(1\)[^]*Q1, docs-main/);
});

test("a wait card its raiser ends at night with his words stands on the morning list, the head's too, and on the next one until a terminal has printed it", async (t) => {
	const w = new TowerWorld();
	t.after(() => w.close());
	w.setFlag(true);
	const run = await w.start();
	await run.handle.ready;
	const ask = async (r: Record<string, unknown>) => (await callControl(run.handle.endpoint, w.record()!.secret, r as { cmd: string })).reply as Reply & { report?: string };
	await ask({ cmd: "ensure-tower", workspace: "wA" });
	const plant = (workspace: string, id: string) => updateMemory(w.slot, workspace, Date.now(), (m) => void m.entries.push({ id, kind: "wait", text: "t", by: "run", via: "run", at: new Date().toISOString(), run: "r1", for: "boss", state: "open", card: { type: "action", lang: "en", happened: "Built.", do: `Look at ${id}.`, after: "It ships.", from: { id: "main-1", name: "mp-print", role: "main" } } } as Entry));
	const on = async () => assert.equal((await ask({ cmd: "auto-confirm", id: ((await ask({ cmd: "auto-on", session: "boss", name: "boss" })).pending as { id: string }).id, session: "boss" })).ok, true);
	for (const [workspace, id] of [["wA", "W1"], ["wA", "W2"], ["@head", "W3"]] as const) plant(workspace, id);
	await new Promise((go) => setTimeout(go, 20)); // raised before he left
	await on();
	const said = { id: "W1", asker: "main-1", quote: "可以，照這樣出", where: "a form" };
	const done = await ask({ cmd: "tower-memory", workspace: "wA", json: { op: "settle", ...said }, via: "ask" });
	assert.equal(done.status, 200, JSON.stringify(done));
	updateMemory(w.slot, "@head", Date.now(), (m) => settleWait(m, Date.now(), { ...said, id: "W3" }, (id) => id)); // no head tower stands here
	const first = String((await ask({ cmd: "auto-off" })).report);
	assert.match(first, /Wait cards ended with words their raiser says are yours \(2\)[^]*- W1 at \d\d:\d\d, mp-print: Look at W1\. 「可以，照這樣出」 \(a form\)\n- W3 /);
	assert.doesNotMatch(first, /- W2 at/);
	await on();
	assert.match(String((await ask({ cmd: "auto-off" })).report), /yours \(2\)[^]*- W1 at/);
	await ask({ cmd: "auto-printed", until: JSON.parse(readFileSync(join(w.slot.stateDir, "auto-report.json"), "utf8")).until });
	await on();
	assert.doesNotMatch(String((await ask({ cmd: "auto-off" })).report), /- W1 at/);
});
