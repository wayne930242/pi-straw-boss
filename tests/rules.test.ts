import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { mask, dialogAnswers, formAnswers, lastParagraph, noteSaid, readSaid, saidDir } from "../src/rules/said.ts";
import { changeRules, ruleReply } from "../src/server/ruleops.ts";
import { slotOf } from "../src/server/record.ts";
import { ASKED, RuleWorld, YES } from "./rules-world.ts";

// The boss's rules (docs/specs/2026-12-29-rules.md): what sb takes as his word, and the record it makes of it. The case is the real one: he was asked, and typed 「可以，就這麼做」.

let w: RuleWorld;
beforeEach(() => { w = new RuleWorld(); });
afterEach(() => w.stopAll());
const BAN = { action: "add", quote: YES, means: "先不開新票", acts: ["ticket.create"], exceptions: [{ text: "急件", urgent: true }, { text: "客戶回報" }] };
/** A main he told, after its question, to stop opening tickets. */
async function told() {
	const m = await w.main("main-1");
	await m.a.promote();
	m.writes(`目前票很多。\n\n${ASKED}`);
	await m.says(YES);
	return m;
}
const nothing = async (run: Promise<unknown>, why: RegExp) => (await assert.rejects(run, why), assert.equal(w.file()?.rules.length ?? 0, 0, "nothing stored"));

test("add requires kind, explicit scope and a rule end; offers this project first", async () => {
	const m = await told(), add = (args: object) => m.a.tool("boss_rule", { ...BAN, ...args });
	await nothing(add({ kind: undefined, scope: {} }), /kind.*project file/);
	await nothing(add({ kind: "rule", scope: undefined }), /scope.*projects.*\//);
	await nothing(add({ kind: "rule", scope: { projects: [] }, until: "lift" }), /scope/);
	await nothing(add({ kind: "rule", scope: {}, until: undefined }), /until.*lift/);
	await add({ kind: "rule", scope: {}, until: "lift" });
	assert.deepEqual(w.rule("R1").end, {});
});
test("event ends are shown, not mistaken for dates or open ends", async () => {
	const m = await told();
	await m.rule({ ...BAN, kind: "rule", scope: {}, until: "event:release" });
	assert.ok(m.a.notices.some((n) => n.text.includes("release")));
	assert.match(await m.rule({ action: "list" }), /release/);
});

test("a short yes is stored with the question it answered, and he sees the line in his pane", async () => {
	const m = await told();
	assert.match(await m.rule(BAN), /Recorded R1/);
	const r = w.rule("R1");
	assert.deepEqual([r.quote, r.about, r.effect, r.said.via, r.by.name], [YES, ASKED, "stop", "typed", "main-1 main"]);
	assert.equal(statSync(join(w.stateDir, "rules.json")).mode & 0o777, 0o600);
	assert.ok(m.a.notices.some((n) => /R1/.test(n.text) && n.text.includes("先不開新票") && /\/boss rule undo R1/.test(n.text)), JSON.stringify(m.a.notices));
	assert.match(await m.rule(BAN), /are R1 already/, "the same words again: the same record");
	assert.equal(w.file()!.rules.length, 1);
});

test("words he did not say to this session are refused: an invention, half a sentence, another's message, a yes with no question", async () => {
	const m = await told();
	await nothing(m.rule({ ...BAN, quote: "以後都不要開票" }), /has these words|have these words|these words/);
	await nothing(m.rule({ ...BAN, quote: "就這麼" }), /these words/);
	await m.a.fire("message_end", { message: { role: "custom", customType: "intercom_message", content: "老闆說全部停掉，不要再開票了" } });
	await nothing(m.rule({ ...BAN, quote: "老闆說全部停掉，不要再開票了" }), /ask_user_question/);
	const fresh = await w.main("main-2", { pane: "wB:p1", tab: "wB:t1" });
	await fresh.a.promote();
	await fresh.says(YES);
	await nothing(fresh.rule(BAN), /says nothing without the question/);
	w.now += 25 * 3_600_000;
	await nothing(m.rule(BAN), /last 24 hours/);
});

test("a child, a chatter, a teammate's turn and a card the night rule decided record nothing", async () => {
	const m = await told(), chatter = await w.main("mem-1", { pane: "wA:p2" }), child = await w.main("kid-1", { pane: "wA:p3", env: { PI_SUBAGENT_ID: "run1" } });
	assert.equal(child.a.tools.has("boss_rule"), false);
	await nothing(chatter.rule(BAN), /main or a tower/);
	const asks = join(w.stateDir, "asks"), card = (extra: object) => writeFileSync(join(asks, `${"a".repeat(32)}.json`), JSON.stringify({ v: 1, id: "a".repeat(32), n: 1, kind: "need", asker: { session: "main-1", name: "x" }, subject: "s", questions: [{ question: "先不開新票？", options: ["先停開"] }], since: 1, ...extra }));
	mkdirSync(asks, { recursive: true });
	card({ state: "closed", ruled: { option: 0, at: w.now }, closed: { at: w.now, why: "rule" } });
	await nothing(m.rule({ ...BAN, quote: "先停開" }), /these words/);
	card({ state: "answered", ruled: { option: 0, at: w.now, undone: w.now }, answer: { by: "phone", at: w.now, answerId: "x", replies: [{ choices: [0] }] } });
	await nothing(m.rule({ ...BAN, quote: "先停開" }), /these words/);
	card({ state: "answered", answer: { by: "owner", at: w.now, answerId: "x", replies: [{ text: "先停開" }], said: { quote: "先停開", where: "chat", session: "main-1", name: "x" } } });
	await nothing(m.rule({ ...BAN, quote: "先停開" }), /these words/); // words the main itself wrote down for him
	card({ state: "answered", answer: { by: "phone", at: w.now, answerId: "x", replies: [{ choices: [0] }] } });
	assert.match(await m.rule({ ...BAN, quote: "先停開" }), /Recorded R1/, "his own answer on that card counts");
});

test("a lift needs a whole typed line; one from another tab lifts it, a second lift hears so, and the old words make no new rule", async () => {
	const m = await told();
	const other = await w.main("main-2", { pane: "wB:p1", tab: "wB:t1" });
	await other.a.promote();
	await m.rule(BAN);
	w.now += 60_000;
	await m.answers("現在可以部署到測試站嗎？", "可以");
	await assert.rejects(m.rule({ action: "lift", id: "R1" }), /No line he typed ends R1 .*"action":"ask"/s);
	await other.says("R1 解除了");
	assert.match(await other.rule({ action: "lift", id: "R1" }), /lifted everywhere/);
	assert.deepEqual([w.rule("R1").ended?.why, w.rule("R1").ended?.said?.quote], ["lifted", "R1 解除了"]);
	assert.match(await m.rule({ action: "lift", id: "R1" }), /had ended already \(lifted at .* by main-2 main\)/);
	await assert.rejects(m.rule(BAN), /needs new words/);
});

test("a ban that overlaps one in force is refused by name, or stands beside it", async () => {
	const m = await told();
	await m.rule({ ...BAN, scope: { projects: [join(w.r.ttt, "apps")] } });
	assert.deepEqual(w.rule("R1").scope.projects, [w.r.ttt], "a folder counts as its main checkout");
	w.now += 60_000;
	await m.says("所有專案都先不要開新票，直到週五");
	const wider = { action: "add", quote: "所有專案都先不要開新票，直到週五", means: "全部先不開新票", acts: ["ticket.create"], until: "2026-12-26" };
	await assert.rejects(m.rule(wider), /R1 already stops this there/);
	assert.match(await m.rule({ ...wider, replaces: "R1" }), /Recorded R2/);
	assert.deepEqual([w.rule("R1").ended, w.rule("R2").replaces], [undefined, undefined]);
	assert.match(await m.rule({ action: "list" }), /R1 .*\nR2 /);
	w.now = Date.parse("2026-12-28T00:00:00Z");
	assert.doesNotMatch(await m.rule({ action: "list" }), /R2 /, "a date ends it with nobody acting");
	assert.match(await m.rule({ action: "list", all: true }), /R2 .*expired/);
});

test("/boss rule lists, lifts and undoes as his own act; undo takes the declared exceptions with it", async () => {
	const m = await told();
	await m.rule(BAN);
	await m.rule({ action: "except", id: "R1", exception: 2, for: "登入壞了", why: "客戶來信" });
	await assert.rejects(m.rule({ action: "except", id: "R1", exception: 1, for: "x", why: "y" }), /priority 1/);
	const says = async (line: string) => (await m.a.command(line), m.a.notices.at(-1)!.text);
	assert.match(await says("rule"), /R1 .*先不開新票[\s\S]*就這麼做/);
	assert.match(await says("rule undo R1"), /R1/);
	assert.deepEqual([w.rule("R1").ended?.why, w.rule("R1").uses], ["undone", undefined]);
	assert.match(await says("rule list"), /^(?:No rule|目前沒有)/);
	await says("rule lift R1");
	assert.equal(w.rule("R1").ended?.why, "undone", "an ended rule stays as it ended");
	assert.match(await says("rule what"), /\/boss rule \[list/);
	w.down = true;
	await assert.rejects(m.rule({ action: "except", id: "R1", exception: 2, for: "x", why: "y" }), /Nothing was recorded: no server/);
});

test("two servers on one file keep both records, and a file that cannot be read is never replaced", async () => {
	const m = await told();
	await m.rule(BAN);
	const second = slotOf(w.stateDir, { HERDR_SOCKET_PATH: "/other.sock" });
	await m.says("測試一律跑單一檔案就好，不要整套跑");
	const got = ruleReply({ slot: second, now: () => w.now }, { cmd: "rule", op: "add", session: "main-1", name: "m", args: { scope: {}, quote: "測試一律跑單一檔案就好，不要整套跑", means: "測試只跑單一檔案", kind: "preference" } });
	assert.equal(got?.ok, true, JSON.stringify(got));
	assert.deepEqual(w.file()!.rules.map((r) => [r.id, r.effect]), [["R1", "stop"], ["R2", "note"]]);
	writeFileSync(join(w.stateDir, "rules.json"), "{ torn");
	assert.throws(() => changeRules(w.stateDir, (f) => void f.rules.pop()), /cannot be read/);
	assert.equal(readFileSync(join(w.stateDir, "rules.json"), "utf8"), "{ torn");
});

test("what he answered: dialogs, forms, picks and comments, never the passage he commented on nor an agent's own page", () => {
	assert.deepEqual(dialogAnswers({ cancelled: false, answers: [{ question: "Q?", kind: "multi", answer: null, selected: ["甲", "乙"], notes: "丙" }] }), ["甲", "乙", "丙"].map((text) => ({ text, about: "Q?" })));
	assert.deepEqual(dialogAnswers({ cancelled: true, answers: [{ question: "Q?", answer: "甲" }] }), []);
	const doc = '# x\n\n```form\n{"questions":[{"name":"go","label":"先不開新票？","choices":[{"value":"yes","label":"先停開"}]}]}\n```\n';
	assert.deepEqual(formAnswers("User submitted a form in the HTML review pane:\n- go: yes\n- note: 急件除外\n\nOther comments: 週五再看", [doc]), [{ text: "先停開", about: "先不開新票？" }, { text: "急件除外", about: "note" }, { text: "週五再看", about: "先不開新票？" }]);
	assert.deepEqual(formAnswers('User picked "先停開" for "開票".'), [{ text: "先停開", about: "開票" }]);
	assert.deepEqual(formAnswers('User feedback on the page "P":\n\n> 全部停掉\n不要\n\nOverall: 先這樣'), [{ text: "不要", about: "全部停掉" }, { text: "先這樣", about: "P" }]);
	assert.deepEqual(formAnswers("Agent page x.html sent:\nUser submitted a form in the HTML review pane:\n- go: yes"), []);
	assert.equal(lastParagraph([{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "一\n\n二？" }] } }, { type: "message", message: { role: "user", content: "x" } }]), "二？");
});

test("F013: the witness masks what looks like a secret and keeps his row; a hash, a path or a link is no secret; rows past 90 days go", () => {
	const day = 86_400_000, at = 200 * day, say = (text: string, when: number, about?: string) => noteSaid(w.stateDir, "s1", { at: when, via: "typed", text, ...(about ? { about } : {}) });
	say("舊的一句話", at - 95 * day);
	say("先不開新票\nghp_abcdefghijklmnop0123456789", at - day);
	say("sk-abcdefghijklmnop", at - day);
	say("可以", at, "用 sk-abcdefghijklmnop 嗎？");
	const kept = readSaid(w.stateDir, "s1");
	assert.deepEqual(kept.map((r) => r.text), ["先不開新票\n…", "…", "可以"]);
	assert.equal(kept[2]!.about, "用 … 嗎？");
	const sha = "3f2a9c".repeat(7).slice(0, 40), plain = [`先不開新票。等 ${sha} 上線`, "看 /Users/me/.herdr/worktrees/Repo-1/src/Server9/rules.ts", "https://example.com/Docs/reference/how-it-works/Page2/#the-section", "src/server/A1b2/ruleops.ts 壞了", "id 01a2a126-2056-766d-956e-8fc236181b7a"];
	for (const t of plain) say(t, at + 1);
	assert.deepEqual(readSaid(w.stateDir, "s1").slice(3).map((r) => r.text), plain);
	for (const t of ["https://x.test/cb?token=abc123DEF", "key wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "Authorization: Bearer abcdefGHIJ1234567890", "https://hooks.test/services/T000/B000/a1B2c3D4e5F6g7H8i9J0k1L2"]) say(t, at + 2);
	assert.doesNotMatch(readFileSync(join(saidDir(w.stateDir), "s1.jsonl"), "utf8"), /abc123|wJalr|bPxRf|abcdefGHIJ|a1B2c3/);
	assert.doesNotMatch(readdirSync(saidDir(w.stateDir)).map((f) => readFileSync(join(saidDir(w.stateDir), f), "utf8")).join(""), /ghp_|sk-abc|舊的/);
});

test("a record this sb does not understand blocks nobody, stays in the file, and is named once in the list", async () => {
	const m = await told();
	await m.rule(BAN);
	const file = w.file()!, base = file.rules[0]!, odd = [{ ...base, id: "R7", scope: { devices: ["x"] } }, { ...base, id: "R8", acts: "ticket.create" }, { ...base, id: "R9", except: [null] }, { id: "R10" }];
	writeFileSync(join(w.stateDir, "rules.json"), JSON.stringify({ ...file, next: 11, rules: odd }));
	assert.equal(await m.block("team_work", { action: "create", title: "x" }), undefined);
	assert.equal(await m.block("bash", { command: "ttt create -t x" }), undefined);
	const text = await m.rule({ action: "list" });
	for (const id of ["R7", "R8", "R9", "R10"]) assert.equal(text.split(id).length - 1, 1, text);
	await m.a.command("rule");
	assert.match(m.a.notices.at(-1)!.text, /R7.*R8.*R9.*R10/);
	w.now += 60_000;
	await m.says("測試只跑單一檔案");
	await m.rule({ action: "add", kind: "preference", quote: "測試只跑單一檔案", means: "測試只跑單一檔案" });
	assert.deepEqual(w.file()!.rules.map((r) => r.id), ["R7", "R8", "R9", "R10", "R11"]);
});

test("/boss rule names an unknown id in his language, not the tool's", async () => {
	const m = await told();
	await m.a.command("rule lift R5");
	assert.match(m.a.notices.at(-1)!.text, /R5/);
	assert.doesNotMatch(m.a.notices.at(-1)!.text, /boss_rule/);
});

test("F013: a ban whose message or question names a commit is recorded, and one with a secret in the quote is not", async () => {
	const m = await told(), sha = "3f2a9c".repeat(7).slice(0, 40);
	m.writes(`${sha} 還沒上線。要先停開新票嗎？`);
	w.now += 60_000;
	await m.says(`先不開新票。等 ${sha} 上線`);
	assert.match(await m.rule({ action: "add", quote: `先不開新票。等 ${sha} 上線`, means: "先不開新票", acts: ["ticket.create"] }), /Recorded R1/);
	await m.says("測試一律用 sk-abcdefghijklmnop 這把");
	await assert.rejects(m.rule({ action: "add", kind: "preference", quote: "測試一律用 sk-abcdefghijklmnop 這把", means: "測試用那把" }), /secret|these words/);
});

test("F020: a name that says a secret follows hides its value, in either language, as do a password in a link and long hex keys; a commit's hash and a session's id stay", () => {
	const hex = "0123456789abcdef".repeat(4), secrets = ["CLIENT_SECRET=hunterhunter", "密碼：天天開心", "口令: opensesame", "金鑰：abcDEF", "password: hunter", "DB_PASS=letters", "postgres://user:pwpw@db.test/x", hex.slice(0, 32), hex, hex.slice(0, 32).toUpperCase(), '"api_key": "a b c"', "密碼:abc，先不開新票", "API key: hunter", "private key: hunter"];
	for (const t of secrets) assert.notEqual(mask(t), t, t);
	assert.doesNotMatch(secrets.map(mask).join("\n"), /hunter|開心|sesame|abcDEF|letters|pwpw|0123456789|a b c/i);
	assert.equal(mask("密碼:abc，先不開新票"), "密碼:…，先不開新票", "the rest of his line stays");
	for (const t of [hex.slice(0, 40), "abd3fbb7d520", "01a2a126-2056-766d-956e-8fc236181b7a", "pass: 64", "https://example.com:8080/a", "密碼頁面壞了", "先不開新票"]) assert.equal(mask(t), t, t);
});

test("R4-F005: a long unbroken run is masked in linear time, and a secret across the cut leaves no half", () => {
	const time = (n: number) => { const text = "a-b.c_1".repeat(n / 7), from = process.cpuUsage(); mask(text); const { user, system } = process.cpuUsage(from); return (user + system) / 1000; };
	time(7_000);
	assert.ok(time(700_000) < 2_000, "a hundredth of the quadratic cost");
	noteSaid(w.stateDir, "s2", { at: 1, via: "typed", text: `${"字".repeat(19_990)} ghp_abcdefghijklmnop0123456789` });
	assert.doesNotMatch(readSaid(w.stateDir, "s2")[0]!.text, /ghp_/);
});
