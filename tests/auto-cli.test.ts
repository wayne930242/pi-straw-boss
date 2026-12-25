import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { AUTO_USAGE, type AutoIo, cardText, readInput, runAuto } from "../src/server/autocli.ts";
import type { AskRecord } from "../src/server/askstore.ts";
import { run } from "../src/server/cli.ts";
import { USAGE } from "../src/server/cliusage.ts";
import { TURN_REMOTE, turnMark } from "../src/turnmark.ts";
import { ServerWorld } from "./server-world.ts";

// `cli.mjs auto` (docs/specs/2026-12-25-auto-alert.md, The message and the answer): what a main posts for the round before the boss rests, who may not, and that no word of it answers a card.

const MAIN = { PI_INTERCOM_SESSION_ID: "main-1" };
type Sent = { cmd: string } & Record<string, unknown>;
function io(over: Partial<AutoIo> = {}, reply: Record<string, unknown> | string = {}) {
	const sent: Sent[] = [], out: string[] = [], err: string[] = [];
	const it: AutoIo = { env: MAIN, input: async () => "{}", out: (t) => void out.push(t), err: (t) => void err.push(t), ask: async (r) => (sent.push(r as Sent), typeof reply === "string" ? { ok: false, error: reply } : { ok: true, reply }), ...over };
	return { it, sent, out: () => out.join(""), err: () => err.join("") };
}

test("a report goes to the server as the main of the shell, and each card comes back with its Q id", async () => {
	const report = { tonight: ["跑完 2 號機"], until: "05:30", needs: [{ q: "放嗎？" }] };
	const w = io({ input: async () => JSON.stringify(report) }, { say: "Plan kept: 1 for tonight, until 05:30.", cards: [{ q: "Q12", state: "open", question: "放嗎？", fresh: true }, { q: "Q9", state: "answered", question: "留嗎？" }, { q: "Q13", state: "open", question: "放嗎？", fresh: true, twin: "Q12" }] });
	assert.equal(await runAuto(["report"], w.it), 0);
	assert.deepEqual(w.sent, [{ cmd: "auto-report", session: "main-1", report }]);
	assert.match(w.out(), /^Plan kept: 1 for tonight, until 05:30\.\nQ12 posted: 放嗎？\nQ9 there already, answered by the boss: 留嗎？\nQ13 posted: 放嗎？\n {2}Q12 is open with the same question and other facts; take one back: auto withdraw Q12\n$/);
	const refused = io({ input: async () => "{}" }, "- tonight: missing");
	assert.equal(await runAuto(["report"], refused.it), 1);
	assert.equal(refused.err(), "- tonight: missing\n");
});

test("ask, withdraw, show and until each send their one request", async () => {
	const ask = io({ input: async () => '{"q":"x"}' }, { card: { q: "Q3", state: "open", question: "x", fresh: true }, say: "It waits." }), back = io(), until = io({}, { until: new Date(2026, 11, 25, 11, 0).toISOString() });
	assert.deepEqual([await runAuto(["ask"], ask.it), await runAuto(["withdraw", "Q3"], back.it), await runAuto(["until", "11:00"], until.it)], [0, 0, 0]);
	assert.deepEqual([ask.sent, back.sent, until.sent], [[{ cmd: "auto-ask", session: "main-1", need: { q: "x" } }], [{ cmd: "auto-withdraw", session: "main-1", q: "Q3" }], [{ cmd: "auto-until", session: "main-1", until: "11:00" }]]);
	assert.deepEqual([ask.out(), back.out(), until.out()], ["Q3 posted: x\nIt waits.\n", "Q3 is taken back.\n", "The target is 11:00.\n"]);
});

test("a subagent, a tower run and a shell of no session post nothing; a teammate's turn sets no target; anyone may read a card", async () => {
	const record = card(), shells: [string, NodeJS.ProcessEnv][] = [["a subagent", { ...MAIN, PI_SUBAGENT_ID: "w1" }], ["a tower run", { ...MAIN, STRAW_BOSS_RUN_NONCE: "ab" }], ["no session", {}]];
	for (const [who, env] of shells) {
		for (const argv of [["report"], ["ask"], ["withdraw", "Q3"], ["until", "11:00"]]) {
			const w = io({ env });
			assert.equal(await runAuto(argv, w.it), 1, `${who}: ${argv[0]}`);
			assert.deepEqual(w.sent, [], `${who}: ${argv[0]}`);
		}
		const read = io({ env }, { card: record });
		assert.equal(await runAuto(["show", "Q12"], read.it), 0);
		assert.deepEqual(read.sent, [{ cmd: "auto-show", q: "Q12" }]);
	}
	const remote = io({ env: { ...MAIN, [TURN_REMOTE]: "1" } });
	assert.equal(await runAuto(["until", "11:00"], remote.it), 1);
	assert.deepEqual(remote.sent, []);
});

test("no word answers a card or opens a round, and a wrong word asks the server nothing", async () => {
	const sent = new Set<string>();
	for (const word of ["answer", "alert", "approve", "accept", "decline", "rule", "on", "off", "confirm", "report", "ask", "withdraw", "show", "until"]) for (const rest of [[], ["Q12"], ["11:00"], ["Q12", "0"], ["--option", "0"]]) {
		const w = io({}, { cards: [], card: card(), say: "", until: "2026-12-25T03:00:00.000Z" });
		await runAuto([word, ...rest], w.it);
		w.sent.forEach((r) => sent.add(r.cmd));
	}
	assert.deepEqual([...sent].sort(), ["auto-ask", "auto-report", "auto-show", "auto-until", "auto-withdraw"]);
	for (const argv of [[], ["answer", "Q12", "0"], ["show"], ["show", "12"], ["withdraw", "Q0"], ["until"], ["report", "extra"], ["report", "--needs", "x"]]) {
		const w = io();
		assert.equal(await runAuto(argv, w.it), 2, argv.join(" "));
		assert.deepEqual([w.sent, w.err().includes("usage: cli.mjs auto report")], [[], true], argv.join(" "));
	}
	assert.doesNotMatch(AUTO_USAGE, /auto (?:answer|alert)/);
	assert.match(USAGE, /cli\.mjs auto report \| ask \| withdraw Q12 \| show Q12 \| until 11:00/);
});

test("input that is no JSON is refused without a word of it, and a terminal is no input", async () => {
	const w = io({ input: async () => '{"why": password: hunter2secret9}' });
	assert.equal(await runAuto(["report"], w.it), 2);
	assert.match(w.err(), /^the input is not JSON/);
	assert.doesNotMatch(w.err(), /hunter|password/);
	assert.deepEqual(w.sent, []);
	const tty = io({ input: async () => undefined });
	assert.equal(await runAuto(["ask"], tty.it), 2);
	assert.equal(await readInput(Object.assign(Readable.from(["x"]), { isTTY: true })), undefined);
	assert.equal(await readInput(Readable.from([Buffer.from("早").subarray(0, 1), Buffer.from("早").subarray(1), "安"])), "早安", "a character cut between two chunks");
	await assert.rejects(readInput(Readable.from(["x".repeat(300 * 1024)])), /over 256 KB/);
});

const need = { round: "r1", why: "客戶回報", recommend: 0, because: "測過", touches: ["production" as const], where: ["elsewhere" as const], undo: "退回上一版", without: "明早仍錯" };
const card = (over: Partial<AskRecord> = {}): AskRecord => ({ v: 1, id: "a".repeat(32), n: 12, kind: "need", blocking: false, asker: { session: "main-1", name: "docs-main" }, subject: "放嗎？", questions: [{ question: "放嗎？", options: ["測試通過就放", "等早上"] }], digest: "d", need, since: 0, state: "open", ...over });
test("a printed card says first who decided: the boss, the night rule, or nobody", () => {
	const first = (r: AskRecord) => cardText(r).split("\n")[0]!;
	assert.match(first(card()), /^Q12 OPEN: nobody has decided it\.$/);
	assert.match(first(card({ state: "answered", answer: { by: "terminal", at: 0, answerId: "x", replies: [{ choices: [0], note: "只放測試公司那一台" }] } })), /^Q12 ANSWERED BY THE BOSS at \d\d:\d\d: 「測試通過就放」 His words: 「只放測試公司那一台」$/);
	assert.match(first(card({ state: "answered", answer: { by: "terminal", at: 0, answerId: "x", replies: [{ text: "先別動" }] } })), /ANSWERED BY THE BOSS at \d\d:\d\d: in his own words 「先別動」$/);
	assert.match(first(card({ state: "cancelled", answer: { by: "terminal", at: 0, answerId: "x", cancel: true } })), /^Q12 DECLINED BY THE BOSS/);
	const ruled = first(card({ state: "closed", closed: { at: 0, why: "rule" }, ruled: { option: 0, at: 0 } }));
	assert.match(ruled, /^Q12 NOT ANSWERED BY THE BOSS\. The night rule let it go as recommended/);
	assert.match(first(card({ state: "closed", closed: { at: 0, why: "withdrawn" } })), /^Q12 CLOSED with no answer at \d\d:\d\d \(withdrawn\)\.$/);
	assert.match(cardText(card()), /\nTouches: production\nWhere: elsewhere \(其他地方\)\nUndo: /, "the place, in both languages");
	assert.match(cardText(card({ need: { ...need, where: ["own", "test", "ticket"] } })), /\nWhere: own \(自己的檔案和分支\), test \(沒有客戶使用的測試環境\), ticket \(只有自己團隊看的票\)\n/);
	const answered = card({ state: "answered", answer: { by: "terminal", at: 0, answerId: "x", replies: [{ choices: [0] }] } });
	assert.match(cardText(answered, { auto: true }), /\nIt holds until auto mode ends\.\n/);
	assert.match(cardText(answered, { over: true }), /\nThis answer is over: ask again before the act\.\n/);
	assert.match(cardText(answered, {}), /\nIt is a decision and stays\.\n/);
});

test("the mark of a teammate's turn stands only while a shell call of it runs", () => {
	const handlers = new Map<string, ((event: Record<string, unknown>) => unknown)[]>(), env: NodeJS.ProcessEnv = { [TURN_REMOTE]: "1" };
	let remote = true;
	turnMark({ on: (e: string, h: (event: Record<string, unknown>) => unknown) => void handlers.set(e, [...(handlers.get(e) ?? []), h]) } as never, { env, bossTurn: () => false, remote: () => remote });
	const fire = (e: string, event: Record<string, unknown> = {}) => { for (const h of handlers.get(e) ?? []) h(event); }, call = (id: string, command: string) => fire("tool_call", { toolName: "bash", toolCallId: id, input: { command } });
	assert.equal(env[TURN_REMOTE], undefined, "one inherited is not this session's");
	call("1", "ls");
	assert.equal(env[TURN_REMOTE], "1", "what a command runs in the end is not in its words");
	fire("tool_execution_end", { toolCallId: "1" });
	assert.equal(env[TURN_REMOTE], undefined);
	call("2", "node cli.mjs auto until 11:00");
	assert.equal(env[TURN_REMOTE], "1");
	fire("tool_execution_end", { toolCallId: "2" });
	assert.equal(env[TURN_REMOTE], undefined);
	remote = false;
	call("3", "node cli.mjs auto until 11:00");
	assert.equal(env[TURN_REMOTE], undefined);
});

test("cli.mjs auto reaches the commands, and starts no server when none runs", async (t) => {
	const sw = new ServerWorld();
	t.after(() => sw.close());
	const err: string[] = [], deps = { env: { ...sw.env, ...MAIN }, stateDir: sw.stateDir, ctx: sw.ctx(), stdin: Readable.from(['{"tonight":[]}']), out: () => {}, err: (x: string) => void err.push(x) };
	assert.equal(await run(["auto", "report"], deps), 1);
	assert.match(err.join(""), /no sb server is running/);
	assert.deepEqual(sw.spawned, []);
	assert.equal(await run(["auto"], deps), 2);
});
