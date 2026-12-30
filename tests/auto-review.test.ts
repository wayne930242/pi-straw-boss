import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { registerHeavy } from "../src/heavyguard.ts";
import { type AutoIo, runAuto } from "../src/server/autocli.ts";
import { type AskRecord, createAskStore } from "../src/server/askstore.ts";
import { HOLD_MS, ROUND_FILE } from "../src/server/autoround.ts";
import { checkNeed } from "../src/server/needcard.ts";
import { AFTER } from "../src/server/socket.ts";
import { PACE_MS, RETRY_MS, tellOnce } from "../src/server/tellonce.ts";
import { TURN_REMOTE } from "../src/turnmark.ts";
import { StubClient } from "./intercom-fakes.ts";
import { answered, answerId, busy, card, MIN, plan, roundWorlds, START } from "./round-world.ts";

// The faults the review of the round (docs/specs/2026-12-25-auto-alert.md, T1 to T4; findings F001 to F011) found, one test each, and the cases it found no test for.

const { world, root } = roundWorlds();
const DAY = 24 * 3600_000;
type Server = ReturnType<ReturnType<typeof world>["server"]>;
const posted = async (s: Server, session: string, over: Record<string, unknown> = {}) => {
	const r = await s.ask("auto-ask", { session, need: card(over) });
	assert.equal(r.ok, true, String(r.error));
	return s.asks.store.list().find((x) => `Q${x.n}` === (r.card as { q: string }).q)!;
};
const submit = async (s: Server, r: AskRecord, n: number, reply: Record<string, unknown> = { choices: [0] }) => {
	const out = await s.ask("auto-answer", { session: "boss", answers: [{ id: r.id, digest: r.digest, answerId: answerId(n), replies: [reply] }] });
	return { ...out, results: out.results as { status: number; reason?: string }[] };
};
const answers = (w: ReturnType<typeof world>, to: string) => w.to(to).filter((x) => x.text.startsWith("The boss answered"));

test("F001: a main that rotated just before he changed his words is one main, and is told them once", async () => {
	const w = world([busy("m1"), busy("m2")]), s = w.server();
	await s.alert("一");
	w.at.rotated = new Map([["m1", "m1b"]]);
	w.at.units = [{ key: "boss" }, busy("m1b"), busy("m2")];
	w.at.now += PACE_MS;
	await s.alert("二");
	await s.pass(3 * MIN);
	assert.deepEqual(w.file().asked.map((a) => [a.session, a.told, a.got]), [["m1b", "delivered", 2], ["m2", "delivered", 2]]);
	assert.equal(w.to("m1b").length, 1);
	assert.match(w.to("m1b")[0]!.text, /changed his words/);
	assert.equal((await s.ask("auto-round")).asked, 2);
});

test("F001: a main that rotates into one that was asked itself leaves one entry, and the later of the two plans", async () => {
	const w = world([busy("m1"), busy("m1b")]), s = w.server();
	await s.alert();
	await s.ask("auto-report", { session: "m1b", report: plan({ tonight: ["新的"] }) });
	w.at.now -= MIN;
	await s.ask("auto-report", { session: "m1", report: plan({ tonight: ["舊的"] }) });
	w.at.rotated = new Map([["m1", "m1b"]]);
	w.at.units = [{ key: "boss" }, busy("m1b")];
	await s.pass(2 * MIN);
	assert.deepEqual([w.file().asked.map((a) => a.session), Object.keys(w.file().plans), w.file().plans.m1b!.tonight], [["m1b"], ["m1b"], ["新的"]]);
});

test("F002: need cards have a bound of their own: other questions push out no proof, a decision is kept 90 days, and an answer its asker has not heard is never swept", () => {
	let now = START;
	const s = createAskStore(join(root(), "asks"), () => now), asker = { session: "m1", name: "m1" };
	const need = (q: string, batch?: string) => { const r = s.openNeed({ asker, card: checkNeed(card({ q, touches: "none" })).card! }); assert.equal(s.answer(r.id, { answerId: answerId(r.n), digest: r.digest, replies: [{ choices: [0] }], by: "terminal", ...(batch ? { batch } : {}) }).status, 200); return r.id; };
	const told = need("一？"), waits = need("二？", "b1");
	for (let i = 0; i < 520; i++) { now += 1000; s.close(s.open({ kind: "boss", asker, subject: "x", questions: [{ question: "x", options: ["a"] }] }).id, "esc"); }
	s.sweep();
	assert.deepEqual([Boolean(s.get(told)), s.list().filter((r) => r.kind === "boss").length], [true, 500]);
	now = START + 89 * DAY;
	s.sweep();
	assert.ok(s.get(told));
	now = START + 91 * DAY;
	s.sweep();
	assert.deepEqual([s.get(told), s.get(waits)?.told?.status], [undefined, "waiting"]);
});

test("F002: an answer that covers an act is kept 14 days after it ended, and its end is on the card also when the return list is gone", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert();
	const one = await posted(s, "m1");
	answered(s, one, { choices: [0] });
	s.auto.switchOn({ via: "pi", name: "boss" });
	w.at.now += 10 * 60 * MIN;
	s.auto.switchOff({ via: "pi", name: "boss" });
	const over = w.at.now;
	s.round.tick();
	rmSync(join(root(), "auto-report.json"));
	const next = w.server();
	assert.deepEqual((await next.ask("auto-show", { q: "Q1" })).standing, { over: true }, "a lost return list brings no permission back");
	w.at.now = over + 13 * DAY;
	next.asks.store.sweep();
	assert.ok(next.asks.store.get(one.id));
	w.at.now = over + 15 * DAY;
	next.asks.store.sweep();
	assert.equal(next.asks.store.get(one.id), undefined);
});

test("F003: a round he never came back to is over 12 hours after his last words, and the next alert starts a new one that counts no old plan", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert("一");
	await s.ask("auto-report", { session: "m1", report: plan() });
	const first = w.file().id;
	w.at.now += 11 * 60 * MIN;
	s.round.tick();
	assert.equal(w.file().state, "collecting");
	w.at.now += 2 * 60 * MIN;
	const r = await s.alert("二"), now = await s.ask("auto-round");
	assert.deepEqual([r.amended, w.file().id === first, w.file().words.map((x) => x.text), w.file().plans, now.reported], [false, false, ["二"], {}, 0]);
	assert.match(w.to("m1").at(-1)!.text, /auto report <<'JSON'/, "the whole message, not a change of words");
});

test("F003: a round whose target has passed is over", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert("五點起床");
	assert.equal((await s.ask("auto-until", { session: "boss", until: "05:00" })).ok, true);
	const first = w.file().id;
	w.at.now += 5 * 60 * MIN;
	await s.alert("再睡一下");
	assert.deepEqual([w.file().id === first, w.file().until], [false, undefined]);
	s.auto.switchOn({ via: "pi", name: "boss" });
	assert.equal(w.file().state, "night");
});

test("F004: every shell call of a teammate's turn is marked, however its command is written, by the session's own guard", async () => {
	const handlers = new Map<string, ((event: Record<string, unknown>, ctx: unknown) => unknown)[]>(), env: NodeJS.ProcessEnv = {}, s: { remoteOrigin?: string } = { remoteOrigin: "mate" };
	registerHeavy({ pi: { on: (e: string, h: never) => void handlers.set(e, [...(handlers.get(e) ?? []), h]) }, cfg: { env, cwd: root }, guiDir: root(), s } as never);
	const fire = async (e: string, event: Record<string, unknown>) => { for (const h of handlers.get(e) ?? []) await h(event, { sessionManager: { getSessionId: () => "s", getBranch: () => [] } }); };
	const marked = async (toolName: string, command: string) => { await fire("tool_call", { toolName, toolCallId: "c", input: { command } }); const at = env[TURN_REMOTE]; await fire("tool_execution_end", { toolName, toolCallId: "c" }); assert.equal(env[TURN_REMOTE], undefined, "the mark ends with the call"); return at; };
	for (const command of ["node cli.mjs auto --json until 11:00", "node cli.mjs auto 'until' 11:00", "node cli.mjs auto \\\n until 11:00", "sh ./x.sh"]) for (const tool of ["bash", "MonitorCreate"]) assert.equal(await marked(tool, command), "1", `${tool}: ${command}`);
	delete s.remoteOrigin;
	assert.equal(await marked("bash", "node cli.mjs auto until 11:00"), undefined, "his own turn has none");
});

test("F005: a round that cannot be written after an alert or an answer was replied to throws at nobody, and is logged", async () => {
	const w = world([busy("m1")]), s = w.server(), r = await s.ask("auto-alert", { words: "晚安", session: "boss" });
	rmSync(join(root(), ROUND_FILE));
	mkdirSync(join(root(), ROUND_FILE));
	assert.doesNotThrow(() => r[AFTER]!());
	assert.ok(w.at.log.some(([e, f]) => e === "error" && f.code === "auto-round"));
});

test("F006: a queued copy the broker could not take back may still arrive, so its retry keeps the id", async () => {
	const c = Object.assign(new StubClient(), { sessions: [{ id: "m1", name: "a", endpointEpoch: "e1" }] as never[] }), tell = tellOnce(() => c, "sb-server-x", async () => {});
	c.deliver = { delivered: true, delivery: "queued" };
	assert.equal(await tell("m1", "hello", "id-1"), "failed", "one taken back never arrives");
	c.cancelMessage = async (id: string) => ({ id, delivered: false });
	assert.equal(await tell("m1", "hello", "id-2"), "unknown");
});

test("F007: an alert with no new words from another pane sends a main whose end is unknown the same message again", async () => {
	const w = world([busy("m1"), { key: "phone" }], { took: () => "unknown" }), s = w.server();
	await s.alert("晚安");
	w.at.took = () => "delivered";
	w.at.now += RETRY_MS;
	await s.alert("", { session: "phone", name: "phone-main" });
	const [a, b, more] = w.to("m1");
	assert.deepEqual([b!.id, b!.text, more], [a!.id, a!.text, undefined]);
	assert.equal(w.file().collector.session, "phone");
});

test("F008: a main that reported and closed costs one reading of the role records a reading of the net", async () => {
	const w = world([busy("m1"), busy("m2")]), s = w.server();
	await s.alert();
	await s.ask("auto-report", { session: "m1", report: plan() });
	w.at.units = w.at.units.filter((u) => u.key !== "m1");
	await s.read();
	s.round.tick();
	const before = w.at.records;
	for (let i = 0; i < 20; i++) (w.at.now += 2000, s.round.tick());
	assert.equal(w.at.records, before);
});

test("F009: a round's file that does not read is no round, and is logged; auto mode switches all the same", async () => {
	const w = world([busy("m1")]);
	for (const text of ["{ half", JSON.stringify({ v: 1, id: "x", state: "collecting", collector: { session: "boss", name: "b" }, words: [null], asked: [null], skipped: [], plans: { m1: 3 } })]) {
		writeFileSync(join(root(), ROUND_FILE), text);
		w.at.log.length = 0;
		const s = w.server();
		assert.ok(w.at.log.some(([e]) => e === "auto-round-unreadable"), text.slice(0, 20));
		assert.doesNotMatch(JSON.stringify(w.at.log), /half/);
		assert.equal((await s.ask("auto-round")).round, undefined);
		assert.deepEqual([s.auto.switchOn({ via: "pi", name: "boss" }).ok, s.auto.view().on, s.auto.switchOff({ via: "pi", name: "boss" }).ok, s.auto.view().on], [true, true, true, false]);
		s.round.stop();
	}
});

test("F010: words of his that look like a secret are refused for that card alone, and neither kept nor sent", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert();
	const one = await posted(s, "m1", { q: "一？" }), two = await posted(s, "m1", { q: "二？" }), secret = "password: hunter2secret9";
	const r = await s.ask("auto-answer", { session: "boss", answers: [{ id: one.id, digest: one.digest, answerId: answerId(1), replies: [{ choices: [0], note: secret }] }, { id: two.id, digest: two.digest, answerId: answerId(2), replies: [{ choices: [0] }] }] });
	assert.deepEqual((r.results as { status: number }[]).map((x) => x.status), [400, 200]);
	assert.equal((await submit(s, one, 3, { text: secret })).results[0]!.status, 400);
	r[AFTER]!();
	await s.round.settled();
	assert.equal(s.asks.store.get(one.id)!.state, "open");
	assert.doesNotMatch(JSON.stringify([r, w.at.sent, w.at.log, s.asks.store.list()]), /hunter2/);
});

test("F011: a teammate's turn posts no plan and no card in the main's name, takes none back, and is told why", async () => {
	for (const argv of [["report"], ["ask"], ["withdraw", "Q3"], ["until", "11:00"]]) {
		const sent: unknown[] = [], err: string[] = [];
		const io: AutoIo = { env: { PI_INTERCOM_SESSION_ID: "main-1", [TURN_REMOTE]: "1" }, input: async () => JSON.stringify(card()), out: () => {}, err: (t) => void err.push(t), ask: async (r) => (sent.push(r), { ok: false, error: "x" }) };
		assert.deepEqual([await runAuto(argv, io), sent], [1, []], argv[0]);
		assert.match(err.join(""), /teammate's turn/, argv[0]);
	}
});

test("two alerts in flight at once are one round with both words, and each main is told once", async () => {
	const w = world([busy("m1"), { key: "phone" }]), s = w.server();
	const [a, b] = await Promise.all([s.ask("auto-alert", { words: "一", session: "boss" }), s.ask("auto-alert", { words: "二", session: "phone" })]);
	(a[AFTER]!(), b[AFTER]!());
	await s.round.settled();
	await s.pass(MIN);
	assert.deepEqual([[a.amended, b.amended].sort(), w.file().words.map((x) => x.text).sort(), w.to("m1").length], [[false, true], ["一", "二"].sort(), 1]);
	assert.ok(w.to("m1")[0]!.text.includes(`「${w.file().words.at(-1)!.text}」`));
});

test("an asker marked gone that returns hears his answer, unless it is over by then", async () => {
	const w = world([busy("m1")]), s = w.server();
	await s.alert();
	const act = await posted(s, "m1"), layout = await posted(s, "m1", { q: "用哪個版面？", touches: "none" });
	w.at.took = () => "failed";
	const r = await s.ask("auto-answer", { session: "boss", answers: [act, layout].map((c, i) => ({ id: c.id, digest: c.digest, answerId: answerId(i), replies: [{ choices: [0] }] })) });
	r[AFTER]!();
	await s.round.settled();
	const units = w.at.units;
	w.at.units = [{ key: "boss" }];
	w.at.took = () => "delivered";
	await s.pass(3 * MIN);
	const state = () => [act, layout].map((c) => s.asks.store.get(c.id)!.told!.status);
	assert.deepEqual([state(), answers(w, "m1").length], [["gone", "gone"], 1]);
	w.at.now += HOLD_MS;
	w.at.units = units;
	await s.pass(MIN);
	assert.deepEqual([state(), answers(w, "m1").length], [["gone", "delivered"], 2]);
	assert.doesNotMatch(answers(w, "m1")[1]!.text, /正式區/);
});

test("a tower is not the boss: it opens no round and answers no card", async () => {
	const w = world([busy("m1"), { key: "t0", role: "tower" as never }]), s = w.server();
	assert.match((await s.alert("晚安", { session: "t0" })).error!, /the boss's own/);
	await s.alert();
	const one = await posted(s, "m1"), r = await s.ask("auto-answer", { session: "t0", answers: [{ id: one.id, digest: one.digest, answerId: answerId(1), replies: [{ choices: [0] }] }] });
	assert.deepEqual([r.ok, s.asks.store.get(one.id)!.state], [false, "open"]);
});
