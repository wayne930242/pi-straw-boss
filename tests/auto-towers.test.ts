import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fieldsOf, header } from "../src/header.ts";
import { reportSummary } from "../src/autostate.ts";
import { basisOf, briefLine, buildReport, endEvent, parkedText, reportText, showParked } from "../src/server/autotower.ts";
import { buildHeadBrief } from "../src/server/headbrief.ts";
import { createAutoMode } from "../src/server/automode.ts";
import { createAutoWatch } from "../src/server/autowatch.ts";
import { fakeClock } from "./fake-clock.ts";
import type { Slot } from "../src/server/record.ts";
import { buildBrief } from "../src/server/towerbrief.ts";
import { addCardWait, addText, addWait, answerBossWait, loadMemory, updateMemory } from "../src/server/towermemory.ts";
import { HEAD_KEY, readQueue } from "../src/server/towerstore.ts";
import { pressRequest } from "../src/server/waitpress.ts";
import { checkCard } from "../src/server/waitcard.ts";
import { type Running, until } from "./server-world.ts";
import { TowerWorld } from "./tower-world.ts";
import { callControl } from "../src/server/socket.ts";

// Towers under auto mode (docs/specs/2026-11-09-auto-mode.md, §6 and §8; task 4): the brief line only while on, a card recorded or open when it turns on is parked and its raiser told once under `wait_parked`, the replies that settle a
// blocked call are listed with a checked `basis`, a secret card's start is refused, and the return list covers the towers and the head.

let world: TowerWorld;
beforeEach(() => {
	world = new TowerWorld();
	world.setFlag(true);
	world.env.LANG = "en_US.UTF-8";
});
afterEach(() => world.close());

type Reply = Record<string, unknown> & { ok: boolean; error?: string };
const ask = (r: Running, cmd: Record<string, unknown>) => callControl(r.handle.endpoint, world.record()!.secret, cmd as { cmd: string }).then((x) => x.reply as Reply);
const tool = (s: Running, token: string, name: string, args: Record<string, unknown>) => ask(s, { cmd: "run-tool", token, tool: name, args });
const WHO = { name: "a pi", session: "sess-1", pane: "p1", pid: 42 };
const autoOn = async (s: Running) => {
	const staged = await ask(s, { cmd: "auto-on", ...WHO });
	assert.equal((await ask(s, { cmd: "auto-confirm", id: (staged.pending as { id: string }).id, ...WHO })).ok, true);
};
const coordinator = { id: "main-1", name: "docs-main" };
const blockedCall = `[straw net from=docs-main id=main-1 role=main workspace=Alpha kind=call_tower scope=tower to=x reply=expected why=blocked] I need the deploy go`;
const setup = async () => {
	const s = await world.start();
	await s.handle.ready;
	await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	return s;
};
/** A run of wA that took these events from `main-1`; `ids` are the ids the server queued them under. */
async function run(s: Running, texts: string[]) {
	world.sessions = [{ id: "main-1", name: "docs-main" }, { id: "integ-1", name: "integ acme" }] as never;
	texts.forEach((text, i) => world.client("sb-tower-wa")!.incoming(coordinator, { id: `m${i}`, content: { text } } as never));
	await until(() => world.pis.size === 1, "the run");
	const [id, pi] = [...world.pis.entries()][0]!;
	let got: Reply | undefined;
	await until(async () => ((got = await ask(s, { cmd: "claim", runId: id, pane: pi.pane, pid: pi.pid, started: `T-${pi.pid}` })), got.ok && !got.wait), "the claim");
	const token = String(got!.token), ids: string[] = [];
	for (;;) {
		const ev = (await ask(s, { cmd: "run-poll", token, idle: true })).event as { id: string } | undefined;
		if (!ev) break;
		await ask(s, { cmd: "run-taken", token, id: ev.id });
		ids.push(ev.id);
	}
	return { token, ids, brief: String(got!.brief) };
}
const card = (extra: Record<string, unknown> = {}) => ({ op: "add", kind: "wait", for: "boss", type: "action", happened: "The deploy needs the boss's go.", do: "Say go in the terminal.", after: "The main deploys.", command: "echo go", from: "main-1", ...extra });
const memory = () => loadMemory(world.slot, "wA").memory;
const sentTo = (to: string) => world.client("sb-tower-wa")!.sent.filter((m) => m.to === to).map((m) => ({ ...m, fields: fieldsOf(m.text)! }));
const reportFile = () => JSON.parse(readFileSync(join(world.slot.stateDir, "auto-report.json"), "utf8")) as ReturnType<typeof buildReport>;

test("the brief line is in a tower's and the head's brief only while auto mode is on, and a run claimed after it turns on carries it", async () => {
	assert.match(briefLine("2026-11-09T15:10:00Z"), /^Auto mode: on since \d\d:\d\d \(the boss is away\)\. A wait for the boss you record is parked and raises no alert\. Answer a blocked call yourself only from your memory's standing instructions and decisions or a boss event you took; a sender's quote alone is not enough: record the wait and tell the sender with tower_reply to go on without it\.$/);
	const base = { label: "Alpha", workspace: "wA", head: "standing by", woken: "10:00", counts: { boss: 1 }, identity: "sb-tower-wa", mains: [], obligations: [], digest: [], flags: [], tools: ["- x"] };
	assert.ok(!buildBrief(base).includes("Auto mode:"));
	assert.ok(buildBrief({ ...base, auto: briefLine("2026-11-09T15:10:00Z") }).includes("Auto mode: on since"));
	const head = { identity: "sb-head", woken: "10:00", boss: true, chapter: { n: 1, since: "2026-11-09T00:00:00Z", turns: 0, resumed: false }, workspaces: [], asks: [], tools: ["- y"], flags: [] };
	assert.ok(!buildHeadBrief(head).includes("Auto mode:"));
	assert.ok(buildHeadBrief({ ...head, auto: briefLine("2026-11-09T15:10:00Z") }).includes("Auto mode: on since"));
	// end to end: the claim of a run after the switch
	const s = await setup();
	await autoOn(s);
	const { brief } = await run(s, ["hello"]);
	assert.match(brief, /Auto mode: on since \d\d:\d\d \(the boss is away\)/);
});

test("a card recorded while on is parked and its raiser is told once under wait_parked; one open when it turns on is parked and told once; a card of the tower itself is parked and tells no one", async () => {
	const s = await setup();
	const { token } = await run(s, ["hello"]);
	assert.equal((await tool(s, token, "tower_memory", card())).ok, true);
	assert.equal(memory().entries[0]!.parked, undefined, "off: an ordinary card");
	assert.equal(sentTo("main-1").filter((m) => m.fields.kind === "wait_parked").length, 0);
	await autoOn(s);
	await until(() => sentTo("main-1").some((m) => m.fields.kind === "wait_parked"), "the notice for the card open at the switch");
	assert.equal(memory().entries[0]!.parked, true);
	let told = sentTo("main-1").filter((m) => m.fields.kind === "wait_parked");
	assert.equal(told.length, 1);
	assert.equal(told[0]!.fields.wait, "W1");
	assert.ok(told[0]!.text.endsWith(parkedText("W1")), told[0]!.text);
	assert.equal(parkedText("W1"), "Wait W1 is parked: the boss is away (auto mode). Do not wait on it, and do not ask it again: if it has not lapsed when they are back it is shown to them with the other parked cards, and their answer comes to you as a wait_card message.", "A1: the card stays for the boss");
	assert.equal(told[0]!.fields.role, "tower");
	// recorded while on
	assert.equal((await tool(s, token, "tower_memory", card({ happened: "Another go is needed." }))).ok, true);
	assert.equal((await tool(s, token, "tower_memory", card({ from: "self", happened: "The tower itself waits.", do: "Look at the page." }))).ok, true);
	assert.deepEqual(memory().entries.map((e) => [e.id, e.parked]), [["W1", true], ["W2", true], ["W3", true]]);
	told = sentTo("main-1").filter((m) => m.fields.kind === "wait_parked");
	assert.deepEqual(told.map((m) => m.fields.wait), ["W1", "W2"], "one message per card, none for the tower's own");
	// the switch again and a restart-like re-read tell nobody twice
	await autoOn(s).catch(() => {});
	await new Promise((r) => setTimeout(r, 50));
	assert.equal(sentTo("main-1").filter((m) => m.fields.kind === "wait_parked").length, 2);
	// the kind is its own: wait_card means the boss's answer
	assert.ok(sentTo("main-1").every((m) => m.fields.kind !== "wait_card"));
});

test("a tower_reply to a session whose blocked call the run took is noted with basis: a decision or standing id is checked, a boss event that is no press counts, anything else is none", async () => {
	const s = await setup();
	updateMemory(world.slot, "wA", Date.now(), (m) => (addText(m, Date.now(), "gui", "decision", "Deploys to ws01 are authorized"), addText(m, Date.now(), "gui", "standing", "Never touch production"), undefined));
	const { token, ids } = await run(s, [blockedCall]);
	await autoOn(s);
	world.expose!.runs.boss("wA", "ok, deploy to ws01 is fine");
	world.expose!.runs.boss("wA", "W1 done", "the boss (wait card)", { press: true });
	const bossIds: string[] = [];
	await until(async () => {
		const ev = (await ask(s, { cmd: "run-poll", token, idle: true })).event as { id: string; kind: string } | undefined;
		if (ev) { await ask(s, { cmd: "run-taken", token, id: ev.id }); if (ev.kind === "boss") bossIds.push(ev.id); }
		return bossIds.length === 2;
	}, "both boss events");
	assert.equal(bossIds.length, 2);
	const reply = (args: Record<string, unknown>) => tool(s, token, "tower_reply", { to: "main-1", message: `go ahead ${String(args.basis)}`, ...args });
	for (const basis of ["D1", "S1", "S9", bossIds[0], bossIds[1], "made-up"]) assert.equal((await reply({ basis })).ok, true, String(basis));
	assert.equal((await tool(s, token, "tower_reply", { to: "main-1", message: "go ahead, no basis" })).ok, true);
	// a session that sent no blocked call is not listed
	assert.equal((await tool(s, token, "tower_reply", { to: "integ-1", message: "something else", basis: "D1" })).ok, true);
	const off = await ask(s, { cmd: "auto-off", ...WHO });
	assert.equal(off.ok, true);
	const decided = reportFile().decided;
	assert.deepEqual(decided.map((d) => [d.to, d.basis]), [["main-1", "D1"], ["main-1", "S1"], ["main-1", "none"], ["main-1", bossIds[0]], ["main-1", "none"], ["main-1", "none"], ["main-1", "none"]]);
	assert.equal(decided[0]!.gist, "go ahead D1");
	assert.ok(ids.length === 1);
	assert.match(String(off.report), /answered a blocked call itself \(7\)/);
});

test("nothing is noted while auto mode is off, and basisOf checks ids against the memory and the run's non-press boss events", () => {
	const m = { entries: [{ id: "D1", kind: "decision" }, { id: "S2", kind: "standing" }, { id: "W3", kind: "wait" }] } as never;
	const events = [{ id: "e1" }, { id: "e2", press: true as const }];
	assert.equal(basisOf("D1", m, events), "D1");
	assert.equal(basisOf("S2", m, events), "S2");
	assert.equal(basisOf("W3", m, events), "none", "a wait is no basis");
	assert.equal(basisOf("e1", m, events), "e1");
	assert.equal(basisOf("e2", m, events), "none", "a press is no basis");
	assert.equal(basisOf(undefined, m, events), "none");
	assert.equal(basisOf(5, m, events), "none");
});

test("a secret card's start button is refused while auto mode is on, and a plain press still works", async () => {
	const slot = { dir: world.slot.stateDir } as Slot, now = Date.now();
	const checked = checkCard({ type: "secret", happened: "A token is needed.", do: "Enter the deploy token.", after: "The main deploys.", secret: { name: "deploy token" }, from: "main-1" }, { senders: new Set(["main-1"]), lang: "en", restates: () => undefined });
	assert.equal(checked.ok, true);
	updateMemory(slot, "wS", now, (m) => addCardWait(m, now, "r1", checked as never, { id: "main-1", name: "docs-main", role: "main" }));
	const deps = (on: boolean) => ({ slot, now: () => now, log: { line() {}, hide() {} }, locale: "en" as const, live: async () => true, send: async () => ({ status: "sent" }), boss: () => {}, autoOn: () => on });
	const refused = await pressRequest(deps(true), "wS", { op: "press", id: "W1", act: "secret" });
	assert.equal(refused.status, 409);
	assert.match(String(refused.body.reason), /end auto mode first \(\/boss auto off\)/);
	assert.equal(loadMemory(slot, "wS").memory.entries[0]!.press, undefined, "nothing was recorded");
	assert.equal((await pressRequest(deps(false), "wS", { op: "press", id: "W1", act: "secret" })).status, 200);
	const late = () => now + 23 * 3_600_000, sent: string[] = [];
	const watcher = createAutoWatch({ auto: createAutoMode({ dir: slot.dir, now: late, log() {} }), now: late, log() {}, head: () => ({ workspace: "wHead" }), asks: () => [],
		facts: async () => assert.fail("not on"), waits: { slot, keys: () => ["wS"] }, wake: (_, text) => (sent.push(text), true) });
	await watcher.tick(); await watcher.tick();
	assert.equal(sent.length, 1, "starting secret entry still leaves the card waiting for an answer");
	assert.doesNotMatch(sent[0]!, /deploy token/);
});

test("A1: the return list covers the towers and the head: the parked waits per tower stay open for the boss as one list, the cancels and refusals by session, the head's one event, and boss_status shows the summary", async () => {
	const s = await setup();
	const head = await world.expose!.head.ensure();
	const now = Date.now();
	updateMemory(world.slot, "wA", now, (m) => void addWait(m, now, "r1", { text: "Approve the production deploy", for: "boss" }));
	updateMemory(world.slot, head.workspace, now, (m) => void addWait(m, now, "r2", { text: "Which customer first?", for: "boss" }));
	await autoOn(s);
	assert.equal(memory().entries[0]!.parked, true);
	assert.equal(loadMemory(world.slot, head.workspace).memory.entries[0]!.parked, true);
	for (const [session, tool, kind] of [["main-1", "ask_user_question", "cancelled"], ["main-1", "robot_hand", "refused"], ["main-1", "robot_hand", "refused"], ["child-2", "question", "refused"]]) assert.equal((await ask(s, { cmd: "auto-note", session, tool, kind, gist: "Which database?" })).ok, true);
	assert.equal((await ask(s, { cmd: "auto-note", session: "main-3", tool: "robot_hand", kind: "still-waiting", gist: "List it" })).ok, true);
	const off = await ask(s, { cmd: "auto-off", ...WHO });
	assert.equal(off.ok, true);
	const report = reportFile();
	assert.deepEqual(report.parked.map((p) => [p.id, p.tower]).sort(), [["W1", "Alpha"], ["W1", head.label]].sort());
	assert.deepEqual(report.parked.map((p) => [p.tower, p.head]).sort(), [["Alpha", undefined], [head.label, true]].sort(), "only the head's row is marked, so the page never mixes the two W1");
	assert.deepEqual(report.lines.map((l) => [l.session, l.tool, l.kind, l.count]), [["main-1", "ask_user_question", "cancelled", 1], ["main-1", "robot_hand", "refused", 2], ["child-2", "question", "refused", 1]]);
	assert.deepEqual(report.stillWaiting.map((l) => l.session), ["main-3"]);
	const text = String(off.report);
	assert.ok(text.indexOf("Parked waits (2)") >= 0 && text.indexOf("Parked waits") < text.indexOf("Cancelled or refused"), "the parked waits come first");
	// A1 (boss 2026-12-06): the parked cards are the boss's to answer now, as one list; none is closed or sent back
	assert.match(text, /^Parked waits \(2\) wait for your answer, open as they were: answer them together on the page's return panel or with \/boss wait; each answer resolves its card everywhere:$/m);
	assert.match(text, /^- W1 \(Alpha, legacy\): Approve the production deploy$/m);
	assert.match(text, /- main-1: ask_user_question cancelled "Which database\?" \(from \d\d:\d\d\); robot_hand refused ×2/);
	assert.deepEqual(report.parked.map((p) => p.returned), [undefined, undefined]);
	// the parked flag lived for the period; the card is open again, listed (the list is its notice, so it raises no alert of its own)
	for (const e of [memory().entries[0]!, loadMemory(world.slot, head.workspace).memory.entries[0]!]) assert.deepEqual([e.state, e.parked, e.listed, e.returned], ["open", undefined, true, undefined]);
	// no tower is told to ask again
	const back = (ws: string) => readQueue(world.slot, ws).filter((e) => e.kind === "notice" && /W1/.test(e.text) && !e.text.startsWith("Auto mode ended at"));
	assert.deepEqual([back("wA").length, back(head.workspace).length], [0, 0]);
	// the head gets one event
	const events = readQueue(world.slot, head.workspace).filter((e) => e.kind === "notice" && e.text.startsWith("Auto mode ended at"));
	assert.equal(events.length, 1);
	assert.match(events[0]!.text, /^Auto mode ended at \d\d:\d\d \(pi: a pi\): 2 parked waits on 2 towers wait for the boss, open, as one list \(the page's return panel, \/boss wait\); 4 cancels or refusals\. Tell him once that they wait there, not card by card; boss_wait_ask with no id shows them to him one after another at your pane\.$/);
	// boss_status (the files a waking session reads)
	assert.deepEqual(reportSummary(world.slot.stateDir), { since: report.since, until: report.until, off: "pi: a pi", parked: 2, towers: 2, cancels: 4, decided: 0, stillWaiting: 1 });
	// a second off changes nothing and builds no second report
	const again = await ask(s, { cmd: "auto-off", ...WHO });
	assert.equal(again.changed, false);
	assert.equal(readQueue(world.slot, head.workspace).filter((e) => e.kind === "notice" && e.text.startsWith("Auto mode ended at")).length, 1);
});

test("lapsed cards are not returned as open on either tier; unpark without erasing the record", () => {
	const now = Date.now(), targets = [{ workspace: HEAD_KEY, label: "Head", head: true as const }, { workspace: "wA", label: "A" }];
	for (const t of targets) updateMemory(world.slot, t.workspace, now, m => {
		for (const dueMin of [5, undefined, 2880]) Object.assign(addWait(m, now, "r", { for: "boss", text: "do it", dueMin }), { parked: true });
	});
	const rows = showParked(world.slot, now + 86_400_000, targets);
	assert.deepEqual(rows, []);
	const by = { via: "gui" as const, name: "the page" };
	const report = buildReport({ since: new Date(now).toISOString(), notes: [], foreign: [], decided: [] }, by, by, new Date(now + 86_400_000).toISOString(), rows);
	for (const text of [reportText(report), endEvent(report)]) assert.match(text, /no parked wait still needs/i);
	for (const t of targets) assert.deepEqual(loadMemory(world.slot, t.workspace).memory.entries.map(e => [e.state, e.parked, e.listed]), Array(3).fill(["open", undefined, undefined]));
});

test("one reminder per open decision in its final hour, including listed waits; none while away, after lapse or after restating a reminded id", async () => {
	const clock = fakeClock(), now = clock.now, at = now(), hour = 3_600_000;
	const keys = [HEAD_KEY, "wA"], sent: { text: string; key: string }[] = [];
	const watch = (on: boolean, accept = true) => {
		const auto = createAutoMode({ dir: world.slot.stateDir, now, log() {} });
		auto.start();
		if (on) auto.switchOn({ via: "gui", name: "page" }); else auto.switchOff({ via: "gui", name: "page" });
		return createAutoWatch({ auto, now, log() {}, head: () => ({ workspace: "wHead" }), asks: () => [],
			facts: async () => assert.fail("no auto reading is due"), waits: { slot: world.slot, keys: () => keys },
			wake: (_, text, key) => accept && (sent.push({ text, key }), true) });
	};
	for (const key of keys) updateMemory(world.slot, key, at, m => {
		const add = (dueMin?: number) => addWait(m, at, "r", { text: "PRIVATE", for: "boss", dueMin });
		add().listed = true;
		add().parked = true;
		add().state = "answered";
		add(60);
		add().state = "resolved";
		addWait(m, at, "r", { text: "CI", for: "agent", on: { id: "s", name: "s" } });
	});
	clock.advance(23 * hour - 1); await watch(false).tick(); assert.equal(sent.length, 0);
	clock.advance(1); await watch(true).tick(); assert.equal(sent.length, 0);
	await watch(false, false).tick(); assert.equal(sent.length, 0, "failed queueing can retry");
	const first = watch(false);
	await Promise.all([first.tick(), first.tick()]);
	assert.equal(sent.length, 2, "head W1 and workspace W1 each get one reminder");
	assert.equal(new Set(sent.map(n => n.key)).size, 2);
	for (const n of sent) {
		assert.match(n.text, /W1.*\/boss wait/); assert.doesNotMatch(n.text, /PRIVATE|W[2-9]/);
	}
	const checked = checkCard(card({ restates: "W1", from: "self", due: 1440 }), { senders: new Set(), lang: "en", restates: () => ({}) });
	assert.ok(checked.ok);
	updateMemory(world.slot, "wA", now(), m => addCardWait(m, now(), "r2", checked, undefined));
	assert.equal(memory().entries.at(-1)!.listed, true, "a restatement does not also raise a fresh alert");
	clock.advance(30_000); await watch(false).tick();
	assert.equal(sent.length, 2, "neither restart nor a new id resets the reminder");
	const id = memory().entries.at(-1)!.id;
	updateMemory(world.slot, "wA", now(), m => answerBossWait(m, id, now()));
	clock.advance(hour); await watch(false).tick(); assert.equal(sent.length, 2);
	const followUp = checkCard(card({ restates: id, from: "self", due: 10 }), { senders: new Set(), lang: "en", restates: () => ({}) });
	assert.ok(followUp.ok);
	const { value } = updateMemory(world.slot, "wA", now(), m => addCardWait(m, now(), "r3", followUp, undefined));
	await watch(false).tick(); assert.equal(sent.length, 2);
	clock.advance(5 * 60_000); await watch(false).tick(); await watch(false).tick();
	assert.equal(sent.length, 3, "the answered card's follow-up has its own single reminder");
	assert.ok(sent[2]!.text.includes(value.id));
});

test("the server queues a single lapse reminder with the head, not with the raiser or an ally", async () => {
	const clock = world.towerClock = fakeClock();
	const s = await world.start({ now: clock.now, autoWatch: { tickMs: 20 } });
	await s.handle.ready;
	await ask(s, { cmd: "ensure-tower", workspace: "wA" });
	const head = await world.expose!.head.ensure();
	updateMemory(world.slot, "wA", clock.now(), m => addWait(m, clock.now() - 23 * 3_600_000, "r", { text: "PRIVATE", for: "boss" }));
	const reminders = () => readQueue(world.slot, head.workspace).filter(e => e.kind === "notice" && /W1.*\/boss wait/.test(e.text));
	await until(() => reminders().length, "a reminder in the head's queue");
	assert.equal(reminders().length, 1);
	assert.doesNotMatch(reminders()[0]!.text, /PRIVATE/);
});

test("a short due gets one reminder before lapse, not an immediate duplicate alert", async () => {
	const clock = fakeClock(), now = clock.now, auto = createAutoMode({ dir: world.slot.stateDir, now, log() {} });
	let sent = 0;
	const next = new Map<string, number>();
	const watcher = createAutoWatch({ auto, now, log() {}, head: () => ({ workspace: "wHead" }), asks: () => [],
		facts: async () => assert.fail("not on"), waits: { slot: world.slot, keys: () => ["wA"], next }, wake: () => (++sent, true) });
	updateMemory(world.slot, "wA", now(), m => addWait(m, now(), "r", { text: "private", for: "boss", dueMin: 5 }));
	await watcher.tick(); assert.equal(sent, 0);
	assert.equal(next.get("wA"), now() + 150_000, "no more probes until this wait is halfway through");
	clock.advance(4 * 60_000); await watcher.tick(); assert.equal(sent, 1);
	clock.advance(60_000); await watcher.tick(); assert.equal(sent, 1);
});

test("the report text and the head event are built from one period: pure", () => {
	const by = { via: "gui" as const, name: "the page" };
	const period = { since: "2026-11-09T15:10:00Z", notes: [{ session: "s1", tool: "robot_hand", kind: "refused" as const, gist: "x", at: "2026-11-09T16:00:00Z" }], foreign: [{ at: "2026-11-09T17:00:00Z", why: "foreign" }], decided: [] };
	const r = buildReport(period, by, { via: "head", name: "head tower" }, "2026-11-09T23:40:00Z", [{ workspace: "wA", tower: "Alpha", id: "W4", text: "Go?", type: "action", at: "2026-11-09T16:00:00Z" }], [{ box: "box-1", gist: "Allow edit?" }]);
	const text = reportText(r);
	assert.match(text, /^- W4 \(Alpha, action\): Go\?$/m);
	assert.match(text, /Asks of the boxes you control, left waiting:\n- box-1: Allow edit\?/);
	assert.match(text, /1 foreign or unreadable write to the state file were put back/);
	assert.match(endEvent(r), /^Auto mode ended at \d\d:\d\d \(head: head tower\): 1 parked waits on 1 towers wait for the boss, open, as one list \(the page's return panel, \/boss wait\); 1 cancels or refusals\./);
	assert.match(endEvent({ ...r, parked: [] }), /^Auto mode ended at \d\d:\d\d \(head: head tower\): no parked wait still needs the boss; 1 cancels or refusals\.$/);
	assert.ok(header({ from: { name: "t", id: "sb-tower-wa", role: "tower" }, kind: "wait_parked", scope: "session", to: [{ name: "m", id: "m", role: "main" }], reply: false, wait: "W4" }).includes("kind=wait_parked"));
});

test("AMC-F006: the return list says the boxes' asks are not collected, and lists them when a source gives some", () => {
	const p = { since: "2026-11-10T00:00:00Z", notes: [], foreign: [], decided: [] }, by = { via: "pi" as const, name: "t" };
	assert.match(reportText(buildReport(p, by, by, "2026-11-10T07:00:00Z", [])), /boxes you control: not collected/);
	const listed = reportText(buildReport(p, by, by, "2026-11-10T07:00:00Z", [], [{ box: "north", gist: "Deploy?" }]));
	assert.match(listed, /- north: Deploy\?/);
	assert.ok(!listed.includes("not collected"));
});

// --- A1 (boss 2026-12-06): a parked card is shown to the boss again when auto mode ends -------------------------------------------------------------------------------------------
// The night of 12/05 six questions went park, close, re-ask (AR-D3), and a box waited 9.5 hours. Now a parked card stays open for the boss: it loses the flag, the return list is its one notice (`listed`), his answer reaches its
// raiser as any wait_card does, and nobody is told to ask again.

/** A card raised by main-1, parked at the switch on; the run that recorded it, and the raiser told it was parked. */
async function parkedCard(s: Running) {
	const { token } = await run(s, ["hello"]);
	assert.equal((await tool(s, token, "tower_memory", card())).ok, true);
	await autoOn(s);
	await until(() => sentTo("main-1").some((m) => m.fields.kind === "wait_parked"), "the parked notice");
	return token;
}
const press = (id: string, act = "done") => pressRequest({ slot: world.slot, now: Date.now, log: { line() {}, hide() {} }, locale: "en", live: async () => true, send: async () => ({ status: "sent" }), boss: () => {} }, "wA", { op: "press", id, act });

test("A1: at the end of auto mode a parked card stays open for the boss, listed on the return list as a card to press; its raiser gets no message, and the boss's press resolves it as any card's", async () => {
	const s = await setup();
	const token = await parkedCard(s);
	const off = await ask(s, { cmd: "auto-off", ...WHO });
	assert.equal(off.ok, true);
	const e = memory().entries[0]!;
	assert.deepEqual([e.state, e.parked, e.listed, e.returned, e.outcome], ["open", undefined, true, undefined, undefined]);
	assert.deepEqual(reportFile().parked.map((p) => [p.id, p.from, p.returned]), [["W1", "docs-main", undefined]]);
	assert.match(String(off.report), /^- W1 \(Alpha, action, from docs-main\): Say go in the terminal\.$/m);
	await new Promise((r) => setTimeout(r, 50));
	assert.deepEqual(sentTo("main-1").map((m) => m.fields.kind).filter((k) => k !== "wait_parked"), [], "no wait_returned and no other message: its raiser's next word is the boss's answer");
	assert.equal(readQueue(world.slot, "wA").filter((ev) => ev.kind === "notice" && /W1/.test(ev.text)).length, 0, "the tower is told nothing to ask again");
	assert.equal((await press("W1")).status, 200, "the boss presses it after the end");
	assert.equal(memory().entries[0]!.state, "answered");
	// a card recorded while auto mode is off is not parked, and the next end lists nothing of it
	assert.equal((await tool(s, token, "tower_memory", card({ happened: "One more go." }))).ok, true);
	const later = memory().entries.find((x) => x.id === "W2")!;
	assert.deepEqual([later.state, later.parked, later.listed], ["open", undefined, undefined]);
	assert.equal((await ask(s, { cmd: "auto-off", ...WHO })).changed, false);
	assert.deepEqual([memory().entries.find((x) => x.id === "W2")!.state, memory().entries.find((x) => x.id === "W2")!.listed], ["open", undefined]);
});

test("A1: a parked card the boss answered while away only loses the flag, and the tower resolves it; it is not on the list", async () => {
	const s = await setup();
	await parkedCard(s);
	assert.equal((await press("W1")).status, 200);
	assert.equal((await ask(s, { cmd: "auto-off", ...WHO })).ok, true);
	const e = memory().entries[0]!;
	assert.deepEqual([e.state, e.parked, e.returned, e.listed], ["answered", undefined, undefined, true]);
	assert.deepEqual(reportFile().parked, []);
});

test("A1: a parked card whose raiser left stays open for the boss as well: nothing closes it", async () => {
	const s = await setup();
	await parkedCard(s);
	world.sessions = [] as never; // main-1 closed
	assert.equal((await ask(s, { cmd: "auto-off", ...WHO })).ok, true);
	assert.deepEqual([memory().entries[0]!.state, memory().entries[0]!.listed], ["open", true]);
	assert.deepEqual(reportFile().parked.map((p) => [p.id, p.returned]), [["W1", undefined]]);
});

test("A1: the head's parked card is shown again when auto mode ends after the head was closed: open in its memory, and on the list", async () => {
	const s = await setup();
	const head = await world.expose!.head.ensure();
	const now = Date.now();
	updateMemory(world.slot, head.workspace, now, (m) => void addWait(m, now, "r2", { text: "Which customer first?", for: "boss" }));
	await autoOn(s);
	await world.expose!.head.close();
	assert.equal(world.expose!.head.status(), undefined, "no head service stands");
	assert.equal((await ask(s, { cmd: "auto-off", ...WHO })).ok, true);
	const e = loadMemory(world.slot, HEAD_KEY).memory.entries[0]!;
	assert.deepEqual([e.state, e.parked, e.listed, e.returned], ["open", undefined, true, undefined]);
	assert.deepEqual(reportFile().parked.map((p) => [p.id, p.head, p.returned]), [["W1", true, undefined]]);
});

// Review R-F003: a secondary Herdr slot's server shows its parked cards again when it sees the primary's switch off, but the return list is the primary's alone, so its cards are on no list: they stay plain open cards
// (no `listed`), which alert the boss as any card does, instead of going quiet.
test("A1: a secondary slot's parked cards are shown again without `listed`, since no return list carries them; the primary's keep it", () => {
	const now = Date.now(), target = [{ workspace: "wA", label: "Alpha" }];
	const park = () => updateMemory(world.slot, "wA", now, (m) => void Object.assign(addWait(m, now, "r1", { text: "Approve the deploy", for: "boss" }), { parked: true }));
	park();
	assert.deepEqual(showParked({ ...world.slot, primary: false }, now, target).map((r) => r.id), ["W1"]);
	assert.deepEqual([memory().entries[0]!.state, memory().entries[0]!.parked, memory().entries[0]!.listed], ["open", undefined, undefined]);
	park();
	showParked({ ...world.slot, primary: true }, now, target);
	assert.deepEqual(memory().entries.map((e) => [e.id, e.parked, e.listed]), [["W1", undefined, true], ["W2", undefined, true]], "the primary's list names each card that waits, W1 (not parked by then) included");
});
