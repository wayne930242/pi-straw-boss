import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AUTO_FILE, type By, OWN_FILE, parseAuto, parseOwn, SAID_MAX } from "../src/autostate.ts";
import { createBossAuto } from "../src/bossauto.ts";
import { createAutoMode } from "../src/server/automode.ts";
import { autoPanel, autoReply } from "../src/server/autoops.ts";
import type { Night } from "../src/server/autoround.ts";
import { endEvent, type Report, reportText } from "../src/server/autotower.ts";
import type { Reply, Request } from "../src/server/socket.ts";
import { settle, until, World } from "./fakes.ts";
import { busy, card, MIN, plan, roundWorlds, START } from "./round-world.ts";

// The faults the second review of auto alert found (docs/specs/2026-12-25-auto-alert.md, The night rule and The morning list; findings F003 and F005 to F011), one test each or more. The rule's own words are in night-rule.test.ts.

const { world, root } = roundWorlds();
type Server = ReturnType<ReturnType<typeof world>["server"]>;
const boss = (session?: string) => ({ via: "pi" as const, name: "boss", ...(session ? { requester: { session } } : {}) });
const onDisk = (name: string) => readFileSync(join(root(), name), "utf8");

// ---- F003: a sealed record always reads back

/** A text that a cut at `max` leaves with something its reader would take off or change: a blank, a control character, half an emoji. */
const atCut = (max: number, head = "") => [" ", "\u0007", " ", "😴", "　 "].map((bad) => `${head}${"n".repeat(max - 1 - head.length)}${bad}${"m".repeat(20)}`);
type Bad = (max: number, head?: string) => string;
const heads = { on: "我要睡了 ", off: "我起床了 " };
/** Every door that writes `auto.json`, the way it switches, and a bad text in every field it takes. The confirm adds "(asked by pi)" to a name, so names of several lengths put its cut elsewhere. */
const DOORS: { door: string; to: "on" | "off"; go(s: Server, bad: Bad): void }[] = [
	...[80, 72, 69, 66].map((name) => ({ door: `the socket's on and its confirm, a name of ${name}`, to: "on" as const, go: (s: Server, bad: Bad) => {
		const staged = autoReply(s.auto, { cmd: "auto-on", said: bad(SAID_MAX, "/boss auto on "), name: bad(name), session: bad(80), pane: bad(80) } as Request)!;
		assert.equal(autoReply(s.auto, { cmd: "auto-confirm", id: (staged.pending as { id: string }).id, name: bad(name), session: bad(80), pane: bad(80) } as Request)!.ok, true);
	} })),
	{ door: "the page's confirm of a staged on", to: "on", go: (s, bad) => {
		const staged = autoReply(s.auto, { cmd: "auto-on", said: bad(SAID_MAX, "/boss auto on "), name: bad(80), session: bad(80) } as Request)!;
		assert.equal(autoPanel(s.auto).confirm((staged.pending as { id: string }).id, true).status, 200);
	} },
	{ door: "the socket's off", to: "off", go: (s, bad) => void autoReply(s.auto, { cmd: "auto-off", name: bad(80), session: bad(80), pane: bad(80), pid: 7 } as Request) },
	...(["on", "off"] as const).flatMap((to) => [
		{ door: "the page's switch", to, go: (s: Server) => void autoPanel(s.auto).set(to === "on", false) },
		{ door: "the head's word from an event", to, go: (s: Server, bad: Bad) => void s.auto.bossAuto(to === "on", { event: { id: `e${n++}`, text: bad(SAID_MAX, heads[to]) } }, { session: bad(80), pane: bad(80) }) },
		{ door: "the head's typed line", to, go: (s: Server, bad: Bad) => void s.auto.bossAuto(to === "on", { typed: { text: bad(SAID_MAX, heads[to]), run: "r", seq: n++ } }, { session: bad(80) }) },
		{ door: "a switch called as it is", to, go: (s: Server, bad: Bad) => { const by = { via: "pi" as const, name: bad(80), said: bad(SAID_MAX), requester: { session: bad(80), pane: bad(80) } }; to === "on" ? s.auto.switchOn(by) : s.auto.switchOff(by); } },
	]),
];
let n = 0;
test("F003: whatever stands at the cut of a sealed field, through every door and either way, both files read back and a restart keeps the state", () => {
	const s = world().server();
	for (const { door, to, go } of DOORS) for (let i = 0; i < atCut(80).length; i++) {
		if (s.auto.view().on === (to === "on")) to === "on" ? s.auto.switchOff(boss()) : s.auto.switchOn(boss());
		go(s, (max, head) => atCut(max, head)[i]!);
		const where = `${door}, ${to}, ${JSON.stringify(atCut(80)[i]!.slice(78, 82))}`, on = to === "on";
		assert.equal(s.auto.view().on, on, `${where}: it switched`);
		assert.equal(parseAuto(onDisk(AUTO_FILE))?.on, on, `${where}: every session reads it`);
		assert.equal(parseOwn(onDisk(OWN_FILE))?.state.on, on, `${where}: a restart reads it`);
		const before = onDisk(AUTO_FILE);
		s.auto.tick();
		assert.equal(onDisk(AUTO_FILE), before, `${where}: nothing to put back`);
	}
});

test("F003: a state that would not read back is not written: the switch is refused and the good one stays", () => {
	const s = world().server(), odd = { via: "pigeon", name: "x" } as unknown as By;
	s.auto.switchOn(boss());
	const files = [onDisk(AUTO_FILE), onDisk(OWN_FILE)], told: number[] = [];
	s.auto.onSwitch(({ to }) => void told.push(to.rev));
	const off = s.auto.switchOff(odd);
	assert.deepEqual([off.ok, s.auto.view().on, told, onDisk(AUTO_FILE), onDisk(OWN_FILE)], [false, true, [], ...files]);
	assert.match(String((off as { error: string }).error), /would not read back/);
	writeFileSync(join(root(), AUTO_FILE), "{ half");
	s.auto.tick();
	assert.equal(parseAuto(onDisk(AUTO_FILE))?.on, true, "the good one is put back");
});

// ---- the night's cards

/** A card the rule lets go, with words of its own. */
const free = (q: string, over: Record<string, unknown> = {}) => card({ q, why: Array.from(q).reverse().join(""), because: q, without: q, options: [q, Array.from(q).reverse().join("")], touches: "none", where: "own", undo: "換回舊的設定值", ...over });
const ask = async (s: Server, need: Record<string, unknown>, session = "m1") => { const r = await s.ask("auto-ask", { session, need }); assert.equal(r.ok, true, String(r.error)); return { q: (r.card as { q: string }).q, go: r.go === true, say: String(r.say) }; };
const report = () => JSON.parse(onDisk("auto-report.json")) as Report;
const off = (s: Server) => String((s.auto.switchOff(boss()) as { report?: string }).report);
const HARD = { q: "放上正式區？", why: "客戶等這個修正", because: "測試都過了", without: "明早仍錯", options: ["測試過就放", "等早上"], recommend: 0, touches: ["production"], where: ["elsewhere"], undo: "退回上一版" };

test("F005: a card taken back is on the morning list with what the same main posted next, also after its session rotated", async () => {
	const w = world([busy("m1"), busy("m2")]), s = w.server();
	s.auto.switchOn(boss());
	const held = await ask(s, HARD);
	await ask(s, free("別人的版面？"), "m2");
	await s.ask("auto-withdraw", { session: "m1", q: held.q });
	w.at.rotated = new Map([["m1", "m1b"]]);
	w.at.units = [{ key: "boss" }, busy("m1b"), busy("m2")];
	const next = await ask(s, free("版面要換兩欄嗎？"), "m1b");
	assert.equal(next.go, true, "another matter goes, and stands beside it");
	w.at.now += MIN;
	const text = off(s);
	assert.deepEqual(report().night!.taken!.map((r) => [r.q, r.by, r.question, r.touches, r.next]), [[held.q, "m1-name", "放上正式區？", ["production"], { q: next.q, question: "版面要換兩欄嗎？", now: "went" }]]);
	assert.match(text, /Questions their asker took back \(1\); each closed with no answer on the card:\n- Q1, m1-name: 「放上正式區？」 Where: elsewhere \(其他地方\)\. Touches production\. Next it posted Q3 「版面要換兩欄嗎？」: the night rule let it go\./);
	assert.match(endEvent(report()), /1 closed with no word of his/);
});

for (const back of [true, false]) {
	test(`F005: a card put in other words after one that ${back ? "was taken back" : "waits"} this evening waits too, by its ticket, its words or its number; any other goes`, async () => {
		const w = world([busy("m1"), busy("m2")]), s = w.server();
		s.auto.switchOn(boss());
		const held = await ask(s, { ...HARD, q: "MP-7708 的修正放上正式區？" });
		if (back) await s.ask("auto-withdraw", { session: "m1", q: held.q });
		// The third is the other half of a need split in two: no word of an exception, the same story.
		for (const need of [free("修正放？"), free("照計畫做 mp-7708 的下一步？"), free("照建議做？", { why: HARD.why, because: HARD.because, without: HARD.without }), free(`${held.q} 併入別張票？`)]) {
			const r = await ask(s, need);
			assert.deepEqual([r.go, /reads like Q\d+/.test(r.say)], [false, true], `${back} ${String(need.q)}`);
		}
		assert.equal((await ask(s, free("報表的版面用兩欄？"))).go, true, "another matter");
		assert.equal((await ask(s, free("修正放的順序？"), "m2")).go, true, "another main's own");
		if (back) for (const r of s.asks.store.list({ open: true })) s.asks.store.close(r.id, "withdrawn");
		s.auto.switchOff(boss());
		w.at.now += 12 * 60 * MIN;
		s.auto.switchOn(boss());
		assert.equal((await ask(s, free("修正放吧？"))).go, back, "another evening: one taken back then is over, one that still waits is not");
	});
}

test("F005: the evening begins with the round: a card taken back before auto mode began is listed, and its like waits", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert("晚安");
	w.at.now += MIN;
	const held = await ask(s, HARD);
	await s.ask("auto-withdraw", { session: "m1", q: held.q });
	w.at.now += MIN;
	s.auto.switchOn(boss());
	assert.equal((await ask(s, free("先放上？"))).go, false);
	s.auto.switchOff(boss());
	assert.deepEqual(report().night!.taken!.map((r) => [r.question, r.next?.now]), [["放上正式區？", "waits"]]);
});

/** `/boss auto <words>` in a pane of his, against this server. */
const pane = (s: Server, o: { confirm?: (body: string, i: number) => boolean | Promise<boolean>; ui?: boolean; remote?: boolean } = {}) => {
	const told: string[] = [], drawn: string[] = [];
	const run = createBossAuto({ pi: { getSessionName: () => "boss" }, cfg: { env: {} }, s: o.remote ? { remoteOrigin: "mate" } : {}, guiDir: root(), me: () => "boss", tell: (t: string) => void told.push(t) } as never, { ask: async (r: Record<string, unknown>) => autoReply(s.auto, r as Request, undefined, s.round)! } as never);
	return { told, drawn, run: (words: string) => run(words, { hasUI: o.ui ?? true, ui: { confirm: async (_t: string, body: string) => (drawn.push(body), (await o.confirm?.(body, drawn.length)) ?? false), select: async (body: string, rows: string[]) => (assert.deepEqual(rows, ["No", "Yes"], "drawn again, the cursor stands on No"), drawn.push(body), (await o.confirm?.(body, drawn.length)) ? "Yes" : undefined) } } as never) };
};

test("F006: what the rule decided goes on from list to list until a terminal of his has printed it", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert("晚安");
	await s.ask("auto-report", { session: "m1", report: plan({ tonight: ["整理"] }) });
	s.auto.switchOn(boss());
	const first = await ask(s, free("版面要換兩欄嗎？")), held = await ask(s, HARD);
	await s.ask("auto-withdraw", { session: "m1", q: held.q });
	w.at.now += 60 * MIN;
	assert.equal(autoPanel(s.auto).set(false, true).status, 200, "off by phone, which shows no card");
	w.at.now += 5 * MIN;
	s.auto.switchOn(boss());
	const second = await ask(s, free("索引先重建嗎？"));
	w.at.now += 60 * MIN;
	const next = w.server(); // a restart between them changes nothing
	autoPanel(next.auto).set(false, true);
	assert.deepEqual([report().night!.ruled.map((r) => r.q), report().night!.taken!.map((r) => r.q), report().night!.plans.map((p) => p.by)], [[first.q, second.q], [held.q], ["m1-name"]]);
	assert.match(reportText(report()), /版面要換兩欄嗎[^]*索引先重建嗎/);
	// A teammate's turn and a session with no screen print it to nobody.
	for (const o of [{ ui: false }, { remote: true }]) { await pane(next, o).run(""); assert.equal(report().printed, undefined); }
	// Off again in a terminal says what is unread, not only that auto mode is off.
	const p = pane(next);
	await p.run("off");
	assert.match(p.told[0]!, /^Auto mode is off\. Last time it ended[^]*版面要換兩欄嗎[^]*索引先重建嗎/);
	assert.equal(report().printed, true);
	next.auto.switchOn(boss());
	w.at.now += MIN;
	await p.run("off");
	assert.match(p.told[1]!, /^Auto mode ended at/);
	assert.doesNotMatch(JSON.stringify(report()), /版面要換兩欄嗎|索引先重建嗎/);
	assert.equal(report().printed, true, "the list of an off he typed stands in his terminal at once");
	s.round.stop();
});

test("F006: a list made before the round was read gains its own cards beside those carried on", async () => {
	const w = world([busy("m1")]), s = w.server();
	s.auto.switchOn(boss());
	const first = await ask(s, free("版面要換兩欄嗎？"));
	w.at.now += MIN;
	s.auto.switchOff(boss());
	w.at.now += MIN;
	s.auto.switchOn(boss());
	const second = await ask(s, free("索引先重建嗎？"));
	w.at.now += MIN;
	s.round.stop();
	const bare = createAutoMode({ dir: root(), now: () => w.at.now, log: () => {}, night: () => undefined }); // a server whose round is not there yet
	bare.start();
	bare.switchOff(boss());
	assert.deepEqual([report().night!.carried, report().night!.ruled.map((r) => r.q)], [true, [first.q]]);
	w.server();
	assert.deepEqual([report().night!.carried, report().night!.ruled.map((r) => r.q)], [undefined, [first.q, second.q]]);
});

test("F007: a card or a target that comes while the confirm is open draws it again, and his yes to the old one starts nothing; a report that comes draws nothing again", async () => {
	const w = world([busy("m1"), busy("m2")]), s = w.server();
	await s.alert();
	const steps = [
		async () => void (await s.ask("auto-ask", { session: "m1", need: card() })),
		async () => void (await s.ask("auto-until", { session: "boss", until: "11:00" })),
		async () => { await s.ask("auto-withdraw", { session: "m1", q: "Q1" }); await s.ask("auto-ask", { session: "m1", need: card({ q: "另一張？" }) }); }, // the counts are the same, the card is not
		async () => void (await s.ask("auto-report", { session: "m2", report: plan() })),
	];
	const on: boolean[] = [], p = pane(s, { confirm: async (_b, i) => { on.push(s.auto.view().on); await steps[i - 1]?.(); return true; } });
	await p.run("on");
	assert.deepEqual([on, p.drawn.length, s.auto.view().on], [[false, false, false, false], 4, true]);
	assert.match(p.drawn[0]!, /No card is open\./);
	assert.match(p.drawn[1]!, /Something changed while this was open[^]*1 card still open/);
	assert.match(p.drawn[2]!, /Target: 11:00/);
	assert.match(p.told.at(-1)!, /^Auto mode is on/);
	// An older session sends no mark, and is asked once as before.
	s.auto.switchOff(boss());
	const staged = autoReply(s.auto, { cmd: "auto-on" } as Request, undefined, s.round)!;
	assert.equal(autoReply(s.auto, { cmd: "auto-confirm", id: (staged.pending as { id: string }).id } as Request, undefined, s.round)!.ok, true);
});

const check = (s: Server, session: string) => { const v = s.auto.view(), r = { cmd: "auto-check", session, rev: v.rev, hash: v.hash }; return s.round.withNight(autoReply(s.auto, r as Request)!, r) as Promise<Reply & { night?: Night }>; };
/** A session of this computer against a server's answers to its check, with a turn behind it. */
async function session(t: { after(fn: () => unknown): void }, night: (i: number) => Night | undefined, over: { env?: Record<string, string> } = {}) {
	const w = new World(), auto = createAutoMode({ dir: w.stateDir, now: () => START, log: () => {} });
	t.after(() => w.stopAll());
	auto.start();
	let asked = 0;
	const a = w.agent({ id: "m1", pane: "wA:p1", tab: "wA:t1", ui: true, ...over, deps: { adoptMs: 15, ask: async (r) => (r.cmd === "auto-check" ? { ok: true, own: auto.check(r.rev, r.hash), on: true, ...((n) => (n ? { night: n } : {}))(auto.view().on ? night(asked++) : undefined) } : { ok: false, error: "x" }) } });
	await a.start();
	return { a, auto, asked: () => asked, texts: () => a.sent.filter((m) => m.customType === "straw-auto").map((m) => m.content) };
}

test("F008: words with /boss auto on that came after the target ask the session that collects to set it anew, and it alone", async () => {
	const w = world([busy("m1"), { key: "phone" }]), s = w.server();
	await s.alert("睡到十一點");
	await s.ask("auto-until", { session: "boss", until: "11:00" });
	const on = (said: string, from: string) => { w.at.now += MIN; const staged = autoReply(s.auto, { cmd: "auto-on", said, session: from, name: from } as Request)!; autoReply(s.auto, { cmd: "auto-confirm", id: (staged.pending as { id: string }).id, session: from, name: from } as Request); };
	on("/boss auto on 睡到十點", "phone");
	assert.deepEqual([(await check(s, "phone")).night?.retarget, (await check(s, "m1")).night?.retarget], [true, undefined], "the pane he typed it in, before and after the round has moved there");
	await s.round.settled();
	assert.deepEqual([(await check(s, "phone")).night?.retarget, (await check(s, "boss")).night?.retarget], [true, undefined]);
	s.auto.switchOff(boss());
	await s.alert("睡到十一點");
	on("/boss auto on", "boss");
	assert.equal((await check(s, "boss")).night?.retarget, undefined, "no new words: the target stands");
});

test("F008: the notice names the old target and the command, and wakes an idle session that has had a turn", async (t) => {
	const until0 = new Date(2026, 11, 25, 11, 0).toISOString(), x = await session(t, () => ({ until: until0, words: "睡到十點", collector: "boss-main", retarget: true }));
	await x.a.fire("agent_start", {});
	x.auto.switchOn(boss());
	await until(() => x.texts().length === 1, "the notice");
	assert.match(x.texts()[0]!, /the target is still 11:00\. If they name another time, set it now: `[^`]* auto until 10:00`/);
	assert.equal(x.a.sent.find((m) => m.customType === "straw-auto")!.triggerTurn, true);
});

test("F009: when Herdr is slow the session hears the target and the command at once, without his words, and is told to ask again", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert("睡到十一點");
	await s.ask("auto-until", { session: "boss", until: "11:00" });
	s.auto.switchOn(boss());
	await s.round.settled();
	const answer = w.at.foreign;
	w.at.foreign = () => new Promise(() => {});
	const began = check(s, "m1");
	assert.deepEqual((await began).night, { until: w.file().until });
	assert.doesNotMatch(JSON.stringify(await began), /睡到十一點/);
	w.at.foreign = answer;
});

test("F009: a session told without his words asks again until it has them, and then no more", async (t) => {
	const x = await session(t, (i) => (i < 3 ? {} : { words: "睡到十一點", collector: "boss-main" }));
	x.auto.switchOn(boss());
	await until(() => x.texts().length === 2, "his words");
	assert.match(x.texts()[0]!, /He rests now\.[^]*auto ask/);
	assert.doesNotMatch(x.texts()[0]!, /His words|undefined/);
	assert.match(x.texts()[1]!, /^sb: of this night: boss-main collects it\. His words: 「睡到十一點」/);
	const asked = x.asked();
	await settle();
	await new Promise((done) => setTimeout(done, 60));
	assert.deepEqual([x.asked(), x.texts().length], [asked, 2]);
});

test("F009: a main opened for a teammate's device that asks again gets no word of his, and stops asking", async (t) => {
	const x = await session(t, (i) => (i < 1 ? {} : { none: true }));
	x.auto.switchOn(boss());
	await until(() => x.asked() >= 2, "the second look");
	await new Promise((done) => setTimeout(done, 60));
	assert.deepEqual([x.asked(), x.texts().length], [2, 1]);
});

test("F010: a card whose asker left stands in the morning list with its question, counted from the round's start", async () => {
	const w = world([busy("m1"), busy("m2")]), s = w.server();
	await s.alert("晚安");
	await s.ask("auto-ask", { session: "m1", need: card() });
	w.at.units = [{ key: "boss" }, busy("m2")];
	await s.pass(3 * MIN);
	assert.equal(s.asks.store.list()[0]!.closed?.why, "asker-ended");
	s.auto.switchOn(boss());
	w.at.now += MIN;
	const text = off(s);
	assert.deepEqual(report().night!.gone!.map((r) => [r.q, r.by, r.question]), [["Q1", "m1-name", "放上正式區？"]]);
	assert.match(text, /Questions that closed because their asker left \(1\); each closed with no answer on the card:\n- Q1, m1-name: 「放上正式區？」 Where: elsewhere \(其他地方\)\./);
});

test("F011: a question another main took back, or that closed with it, is no new one; one the rule let go is", async () => {
	const w = world([busy("m1"), busy("m2"), busy("m3")]), s = w.server();
	s.auto.switchOn(boss());
	const one = await ask(s, free("放嗎？", { touches: ["production"] })), two = await ask(s, free("換嗎？", { touches: ["production"] }), "m3");
	assert.equal((await ask(s, free("版面要換兩欄嗎？"))).go, true);
	await s.ask("auto-withdraw", { session: "m1", q: one.q });
	w.at.units = [{ key: "boss" }, busy("m1"), busy("m2")];
	await s.pass(3 * MIN);
	assert.deepEqual([one, two].map((c) => s.asks.store.list().find((r) => `Q${r.n}` === c.q)!.closed?.why), ["withdrawn", "asker-ended"]);
	for (const [q, go] of [["放嗎", false], ["換嗎", false], ["版面要換兩欄嗎", true]] as const) { const r = await ask(s, free(q), "m2"); assert.deepEqual([r.go, /put before/.test(r.say)], [go, !go], q); }
});
