import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { type Dispatched, newDispatch, withOffer } from "../src/pool/dispatch.ts";
import { runPool } from "../src/pool/cli.ts";
import { claimItem, poolKey, postItemOnce, readItem, readItems } from "../src/pool/store.ts";
import { commandActs } from "../src/rules/acts.ts";
import { type Rule, rulesText, TEXT_BYTES } from "../src/rules/record.ts";
import { ruleStop } from "../src/rules/gate.ts";
import { changeRules } from "../src/server/ruleops.ts";
import { dispatchLook, type LookHost } from "../src/server/dispatch.ts";
import { ASKED, RuleWorld, YES } from "./rules-world.ts";
import { repos } from "./topic-fixture.ts";

// The gates and the text of the boss's rules (docs/specs/2026-12-29-rules.md): one rule stated in one tab stops the act in every tab in scope, and one lift ends it everywhere.

let w: RuleWorld;
beforeEach(() => { w = new RuleWorld(); });
afterEach(() => w.stopAll());
const BAN = { action: "add", quote: YES, means: "先不開新票", acts: ["ticket.create", "work.start"], exceptions: [{ text: "急件", urgent: true }, { text: "客戶回報" }] };
const CREATE = { action: "create", title: "x" };
async function banned(more: object = {}) {
	const a = await w.main("main-1"), b = await w.main("main-2", { pane: "wB:p1", tab: "wB:t1" });
	await a.a.promote();
	await b.a.promote();
	a.writes(ASKED);
	await a.says(YES);
	await a.rule({ ...BAN, ...more });
	return { a, b };
}

test("the real case: a second tab is refused with his words, an urgent ticket passes, and one lift by a dialog answer opens both and wakes nobody", async () => {
	const { a, b } = await banned();
	for (const [tool, input] of [["team_work", CREATE], ["bash", { command: "cd /tmp && ttt create -t 'x' -a me" }], ["team_work", { action: "start", ticket: "MP-1" }], ["bash", { command: "ttt claim MP-1" }]] as const) {
		const why = await b.block(tool, input);
		assert.ok(why?.includes(YES) && why.includes(ASKED) && why.includes("R1"), `${JSON.stringify(input)}: ${why}`);
	}
	assert.equal(await b.block("team_work", { ...CREATE, priority: 1 }), undefined);
	assert.equal(await b.block("bash", { command: "ttt create -t x -p 1" }), undefined);
	assert.equal(await b.block("bash", { command: "echo 'ttt create'; ttt list" }), undefined);
	const sent = b.a.sent.length;
	w.now += 60_000;
	await a.answers("「先不開新票」要解除嗎？", "解除");
	await a.rule({ action: "lift", id: "R1", quote: "解除" });
	for (const m of [a, b]) assert.equal(await m.block("team_work", CREATE), undefined);
	assert.equal(b.a.sent.length, sent, "the idle session was sent nothing");
});

test("a declared exception opens one act of that session, within ten minutes", async () => {
	const { a, b } = await banned();
	await b.rule({ action: "except", id: "R1", exception: 2, for: "登入壞了", why: "客戶來信" });
	assert.ok(b.a.notices.some((n) => n.text.includes("客戶來信")), "he sees the use");
	assert.ok(await a.block("team_work", CREATE), "another session's use is not its own");
	assert.equal(await b.block("team_work", CREATE), undefined);
	assert.match((await b.block("team_work", CREATE))!, /"exception"/, "one act, then stopped again");
	await b.rule({ action: "except", id: "R1", exception: 2, for: "again", why: "x" });
	w.now += 11 * 60_000;
	assert.ok(await b.block("team_work", CREATE));
});

test("with the server down the gate holds and a date still ends the rule; an unlinked session and a child are stopped too, another project is not", async () => {
	const { b } = await banned({ scope: { projects: [w.r.ttt] }, until: "2026-12-25T12:00" });
	w.down = true;
	w.broker.connected = false;
	const child = await w.main("kid-1", { pane: "wA:p3", env: { PI_SUBAGENT_ID: "run1", PI_SUBAGENT_PARENT_SESSION: "main-1" } });
	assert.ok(await b.block("team_work", CREATE));
	assert.match((await child.block("bash", { command: "ttt create -t x" }))!, /Report it to your main/);
	const elsewhere = await w.main("main-3", { pane: "wC:p1", tab: "wC:t1" });
	elsewhere.a.cwd = w.r.sb;
	assert.equal(await elsewhere.block("team_work", CREATE), undefined);
	w.now = Date.parse("2026-12-26T00:00:00Z") + 86_400_000;
	assert.equal(await b.block("team_work", CREATE), undefined);
});

test("the text comes once, again after a compaction, and once more to say the rule is gone; the system prompt is not touched", async () => {
	const { a, b } = await banned();
	const first = await b.begins();
	assert.match(first!.content, /R1 .*先不開新票/);
	assert.equal(first!.display, false);
	assert.equal(await b.begins(), undefined, "it holds the list already");
	b.a.transcript.push({ type: "message", id: "keep", message: { role: "user", content: "x" } } as never, { type: "compaction", id: "c1", firstKeptEntryId: "keep" } as never);
	await b.a.fire("session_compact", {});
	assert.match((await b.begins())!.content, /R1 /);
	assert.equal(await b.begins(), undefined);
	w.now += 60_000;
	await a.answers("R1 要解除嗎？", "解除");
	await a.rule({ action: "lift", id: "R1", quote: "解除" });
	assert.match((await b.begins())!.content, /No rule or preference/);
	assert.equal(await b.begins(), undefined);
});

const rule = (o: Partial<Rule>): Rule => ({ id: "R1", rev: 1, kind: "rule", effect: "stop", quote: "先停", means: "先停", acts: ["work.start"], scope: {}, since: 1, end: {}, said: { via: "typed", at: 1, session: "s" }, by: { session: "s", name: "s" }, ...o });
const fresh = (o: Partial<Rule> = {}) => { const dir = mkdtempSync(join(tmpdir(), "sb-rules-")); changeRules(dir, (f) => void f.rules.push(rule(o))); return dir; };
const lifted = (dir: string) => changeRules(dir, (f) => void (f.rules[0]!.ended = { at: 2, why: "lifted" }));

test("the pool: a claim and a script's run are refused and leave no item, and open again at the lift", () => {
	const dir = fresh(), r = repos(), now = Date.now(), key = poolKey(r.sb).key;
	const it = postItemOnce(dir, withOffer(newDispatch({ event: "e1", requester: { id: "req" }, tower: "T", body: "Port it", cwd: r.sb, project: poolKey(r.sb).project, now, uid: "t_dddddddddd" }), { to: "m1", at: now, by: "run", dlv: "d1", tower: "T" })).item;
	const run = () => { let err = ""; return [runPool(["run", "--project", r.sb, "--subject", "nightly", "--points", "1", "--pid", String(process.pid), "--label", "cron"], { stateDir: dir, out: () => {}, err: (t) => void (err += t), now: () => now }), err] as const; };
	const got = claimItem(dir, key, it.id, { by: "m1", now });
	assert.match("refusal" in got ? got.refusal : "", /R1 「先停」/);
	assert.deepEqual([run()[0], readItems(dir, key).length], [1, 1]);
	lifted(dir);
	assert.ok(!("refusal" in claimItem(dir, key, it.id, { by: "m1", now })));
	assert.equal(run()[0], 0);
});

test("dispatch: an offer waits under the rule without timing out, and goes out by itself after the lift", async () => {
	const dir = fresh(), r = repos(), at = Date.parse("2026-12-29T10:00:00Z"), key = poolKey(r.sb).key, T = "sb-tower-wa";
	let it: Dispatched = newDispatch({ event: "e1", requester: { id: "req" }, tower: T, body: "Port it", cwd: r.sb, project: poolKey(r.sb).project, now: at, uid: "t_dddddddddd" });
	it = withOffer(it, { to: "m1", at, by: "run", dlv: "d1", tower: T });
	it = { ...it, dispatch: { ...it.dispatch, offers: it.dispatch.offers.map((o) => ({ ...o, queued: true as const })) } };
	postItemOnce(dir, it);
	const offers: string[] = [], host = (now: number) => ({ stateDir: dir, now: () => now, live: () => new Set(["m1", "req", T]), note: async () => true, tell: async () => true, offer: async (to: string) => (offers.push(to), true), tellTower: async () => true, log: () => {} }) as unknown as LookHost;
	const offer = () => (readItem(dir, key, it.id) as Dispatched).dispatch.offers[0]!;
	await dispatchLook(host(at + 60_000));
	await dispatchLook(host(at + 3 * 3_600_000));
	assert.deepEqual([offers, offer().outcome, offer().ruled], [[], undefined, true]);
	lifted(dir);
	const later = at + 4 * 3_600_000;
	await dispatchLook(host(later));
	assert.deepEqual([offers, offer().ruled, offer().queued, offer().at], [["m1"], undefined, undefined, later]);
	await dispatchLook(host(later + 5 * 60_000));
	assert.equal(offer().outcome, undefined, "its 15 minutes start when it went out");
});

test("what a command line makes or starts", () => {
	const acts = (c: string) => commandActs(c, "/w").map((d) => `${d.act}${d.ticket ? ` ${d.ticket}` : ""} ${d.cwd}${d.urgent ? " urgent" : ""}`);
	assert.deepEqual(acts("cd a && ttt create -t 'x; y'"), ["ticket.create /w/a"]);
	assert.deepEqual(acts("(cd a; ls); npx ttt create -t x -p 1"), ["ticket.create /w urgent"]);
	assert.deepEqual(acts("bash -lc 'ttt claim MP-1 mp-2'"), ["work.start MP-1 /w", "work.start MP-2 /w"]);
	assert.deepEqual(acts("gh issue create -t x; glab issue create -t y; gh issue list; ttt create --help"), ["ticket.create /w", "ticket.create /w"]);
	assert.deepEqual(acts("grep 'ttt create' x; echo ttt create; git commit -m 'ttt create'"), []);
});

test("the text stays under its limit, stops first, and says how many it left out; a scope names who it reaches", () => {
	const dir = fresh();
	changeRules(dir, (f) => { for (let i = 2; i < 60; i++) f.rules.push(rule({ id: `R${i}`, kind: "preference", effect: "note", acts: undefined, means: "偏好".repeat(30) })); f.rules.push(rule({ id: "R99" })); });
	const text = rulesText(dir, { role: "main" }, 5);
	assert.ok(Buffer.byteLength(text) <= TEXT_BYTES, String(Buffer.byteLength(text)));
	assert.match(text, /\n- R1 .*\n- R99 /);
	assert.match(text, /- \d+ more: boss_rule/);
	assert.doesNotMatch(rulesText(dir, { role: "child" }, 5), /preference: /);
	const scoped = fresh({ scope: { tickets: ["MP-7"], roles: ["main"] } });
	const stop = (o: object) => Boolean(ruleStop(scoped, "work.start", { now: 5, ...o }));
	assert.deepEqual([stop({ role: "main", ticket: "mp-7" }), stop({ role: "main", ticket: "MP-8" }), stop({ role: "main" }), stop({ role: "child", ticket: "MP-7" })], [true, false, false, false]);
	assert.match(ruleStop(dir, "work.start", { now: 5 })!, /only an urgent priority passes here/, "nobody to declare an exception: no such way out");
});
