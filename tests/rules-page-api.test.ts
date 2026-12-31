import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { createControl } from "../src/control.ts";
import type { RulesView, RuleView } from "../src/contracts/rules.ts";
import { projectOf } from "../src/rules/record.ts";
import { openPool } from "../src/pool/store.ts";
import { createRulesPage, type RulesPage } from "../src/server/rulespage.ts";
import { entryOf } from "../gui/ruleread.ts";
import { ASKED, RuleWorld, type Talker, YES } from "./rules-world.ts";

// The server's side of the boss's page of his rules (src/contracts/rules.ts): the list, his acts, and what they do to the agents' gate.

let w: RuleWorld, page: RulesPage;
beforeEach(() => { w = new RuleWorld(); page = createRulesPage({ slot: w.slot, now: () => w.now, locale: () => "zh-TW" }); });
afterEach(() => w.stopAll());
const read = async () => (await page.read()).body as RulesView;
const one = async (id = "R1") => (await read()).rules.find((r) => r.id === id)!;
const post = async (path: string, json: Record<string, unknown> = {}, far = false) => { const [key = "", action = ""] = path.split("/"), a = await page.write(key, action, json, far); return { status: a.status, body: a.body as { rule: RuleView; clash?: string; reason?: string; changed?: { how: string } } }; };
const later = () => (w.now += 60_000);
const BAN = { action: "add", quote: YES, means: "先不開新票", acts: ["ticket.create"], exceptions: [{ text: "急件", urgent: true }, { text: "客戶回報" }] };
const NEW = { kind: "rule", means: "先不開始新工作", scope: [], acts: ["work.start"], except: [], end: { word: true } };
async function told(): Promise<Talker> {
	const m = await w.main("main-1");
	await m.a.promote();
	m.writes(ASKED);
	await m.says(YES);
	await m.rule(BAN);
	later();
	return m;
}
const stopped = (m: Talker) => m.block("team_work", { action: "create", title: "x" });

test("page undo restores the replaced preference just like the command", async () => {
	const m = await told();
	for (const quote of ["回覆用英文", "改用中文"]) {
		later(); await m.says(quote); await m.rule({ action: "add", kind: "preference", quote, means: quote, ...(quote === "改用中文" ? { replaces: "R2" } : {}) });
	}
	await post("R3/undo", { rev: 1 }); assert.equal(w.rule("R2").ended, undefined);
	assert.equal((await post("R3/restore", { rev: w.rule("R3").rev })).status, 200);
	assert.deepEqual([w.rule("R3").ended, w.rule("R2").ended?.why, w.rule("R2").replacedBy], [undefined, "replaced", "R3"], "RK-F005: one of the two holds, not both");
});
test("removing a date starts seven open-ended days", async () => {
	await told(); await post("R1/edit", { rev: 1, end: { at: w.now + 20 * 86_400_000 } });
	w.now += 10 * 86_400_000; await post("R1/edit", { rev: 2, end: { word: true } });
	assert.equal(w.rule("R1").review?.kept, w.now);
});
test("the page shows an event and preserves it on a round-trip edit", async () => {
	const m = await told(), quote = "keep this rule through release";
	await m.says(quote); await m.rule({ action: "add", quote, means: quote, until: "event:release" });
	const r = await one("R2");
	assert.deepEqual(r.end, { link: "event", label: "release" });
	assert.equal((await post("R2/edit", { rev: r.rev, end: r.end, means: "wait for release" })).status, 200);
	assert.equal(w.rule("R2").end.event, "release");
});

test("the list holds every part the page draws, and an older record is filled in", async () => {
	await told();
	const v = await read(), r = v.rules[0]!;
	assert.equal(entryOf(r), r, "the page understands it");
	assert.deepEqual([r.effect, r.scope, r.except, r.stops, r.state, r.may, r.unseen, r.about], ["stop", { keys: [], words: "" }, ["急件", "客戶回報"], ["ticket.create"], "in-force", ["lift", "undo", "edit"], true, ASKED]);
	assert.deepEqual([v.mayAdd, v.stoppable.map((s) => s.label)], [true, ["開新票", "開始新工作"]]);
	assert.deepEqual(page.count(), { rev: v.rev, inForce: 1, unseen: 1 });
	w.file(); // an entry without the later fields
	const bare = createRulesPage({ slot: w.slot, now: () => w.now, locale: () => "en" });
	assert.equal(((await bare.read()).body as RulesView).stoppable[0]!.label, "opening tickets");
});

test("his lift opens the gate, restore shuts it again, and undo and delete follow what may be done", async () => {
	const m = await told();
	assert.ok(await stopped(m));
	const lifted = await post("R1/lift", { rev: (await one()).rev });
	assert.deepEqual([lifted.status, lifted.body.rule.state, lifted.body.rule.may, lifted.body.rule.changed?.how], [200, "lifted", ["delete", "restore"], "page"]);
	assert.equal(await stopped(m), undefined);
	later();
	const back = await post("R1/restore", { rev: lifted.body.rule.rev }, true);
	assert.deepEqual([back.body.rule.state, back.body.rule.changed?.how, back.body.rule.unseen], ["in-force", "phone", undefined]);
	assert.ok(await stopped(m));
	assert.equal((await post("R1/delete", { rev: back.body.rule.rev })).status, 403, "one in force is not deleted");
	const undone = await post("R1/undo", { rev: back.body.rule.rev });
	assert.equal(undone.body.rule.state, "undone");
	assert.equal((await post("R1/delete", { rev: undone.body.rule.rev })).status, 200);
	assert.equal((await read()).rules.length, 0);
	assert.equal(JSON.stringify(w.file()).includes(YES), false, "no word of it stays");
	await assert.rejects(m.rule(BAN), /deleted R1/, "the same old words make no new rule");
	assert.equal((await post("", NEW)).body.rule.id, "R2", "the id stays used");
});

test("a stale rev is judged first and brings the entry as it stands, also when it ended meanwhile", async () => {
	await told();
	const rev = (await one()).rev;
	await post("R1/lift", { rev });
	for (const act of ["edit", "lift"]) {
		const a = await post(`R1/${act}`, { rev, means: "別的" });
		assert.deepEqual([a.status, a.body.rule.state, a.body.changed?.how], [409, "lifted", "page"]);
	}
	assert.equal((await post("R9/lift", { rev: 1 })).status, 404);
	assert.equal((await post("R1/bogus", { rev: 1 })).status, 404);
});

test("restore names the ban that already stops the same thing", async () => {
	await told();
	const a = await post("R1/lift", { rev: (await one()).rev });
	const other = await post("", { ...NEW, acts: ["ticket.create"] });
	const back = await post("R1/restore", { rev: a.body.rule.rev });
	assert.deepEqual([back.status, back.body.clash], [409, other.body.rule.id]);
	assert.equal((await one()).state, "lifted");
});

test("he adds one: it is his, stops at once, is no news to him, and the same press again writes no second", async () => {
	const m = await w.main("main-1"), a = await post("", NEW), r = a.body.rule;
	assert.deepEqual([a.status, r.id, r.quote, r.by, r.may, r.unseen, r.effect], [200, "R1", NEW.means, { name: "", him: true }, ["lift", "edit"], undefined, "stop"]);
	assert.equal(entryOf(r), r);
	assert.equal((await post("", NEW)).body.rule.id, "R1");
	assert.equal(w.file()!.rules.length, 1);
	assert.ok(m);
	assert.equal((await post("R1/undo", { rev: r.rev })).status, 403, "he said it himself");
	for (const [bad, why] of [[{ means: "" }, /80/], [{ acts: ["deploy"] }, /要擋的事/], [{ kind: "preference" }, /要擋的事/], [{ scope: ["/nowhere"] }, /專案/], [{ end: { at: w.now - 1 } }, /還沒到/], [{ except: Array(7).fill("x") }, /6 條/], [{ except: ["x".repeat(121)] }, /120/], [{ means: "用 ghp_abcdefghijklmnopqrstuvwxyz0123456789 登入" }, /金鑰/]] as const) {
		const no = await post("", { ...NEW, ...bad });
		assert.equal(no.status, 400, JSON.stringify(bad));
		assert.match(no.body.reason!, why);
	}
	assert.equal(w.file()!.rules.length, 1);
});

test("an edit changes what it names alone, and an exception that was there keeps its check", async () => {
	const m = await told(), project = projectOf(w.r.ttt);
	openPool(w.stateDir, project);
	const a = await post("R1/edit", { rev: (await one()).rev, scope: [project], except: ["急件", "資安問題"], quote: "改掉" });
	assert.deepEqual([a.status, a.body.rule.scope.keys, a.body.rule.except, a.body.rule.quote, a.body.rule.means], [200, [project], ["急件", "資安問題"], YES, BAN.means]);
	assert.deepEqual(w.rule("R1").except, [{ text: "急件", urgent: true }, { text: "資安問題" }]);
	assert.equal(await m.block("team_work", { action: "create", title: "x", priority: 1 }), undefined, "the urgent one still passes by itself");
	const all = await post("R1/edit", { rev: a.body.rule.rev, scope: [], except: [], end: { at: w.now + 1000 } });
	assert.deepEqual([all.body.rule.scope, all.body.rule.except, w.rule("R1").except], [{ keys: [], words: "" }, [], undefined]);
	w.now += 1000;
	const over = await one();
	assert.deepEqual([over.state, over.may], ["expired", ["delete"]]);
	const late = await post("R1/edit", { rev: over.rev, means: "x" });
	assert.deepEqual([late.status, late.body.rule.state, late.body.changed?.how], [409, "expired", "sb"]);
	assert.equal(page.count().inForce, 0);
});

test("seen marks what he was shown, and no more", async () => {
	const m = await told(), shown = (await read()).rev;
	await m.says("回覆說白話一點");
	await m.rule({ action: "add", quote: "回覆說白話一點", means: "回覆說白話", kind: "preference" });
	await post("seen", { rev: shown });
	assert.deepEqual((await read()).rules.map((r) => Boolean(r.unseen)), [false, true]);
	assert.equal(page.count().unseen, 1);
	const now = await read();
	assert.equal((await post("seen", { rev: 1e9 })).status, 200);
	assert.equal(page.count().unseen, 0);
	await post("seen", { rev: 0 });
	assert.equal(page.count().unseen, 0, "an older page takes nothing back");
	assert.ok(w.file()!.seen! <= now.rev, "nothing to come is seen beforehand");
	assert.equal((await post("seen", { rev: "x" })).status, 400);
});

test("a session that was told a rule hears that the last one is gone", async () => {
	const m = await told();
	await m.begins();
	const a = await post("R1/lift", { rev: (await one()).rev });
	await post("R1/delete", { rev: a.body.rule.rev });
	assert.ok(await m.begins(), "told that none is in force");
});

test("words from before his edit or restore end nothing and ban nothing he had opened", async () => {
	const m = await w.main("main-1"), project = projectOf(w.r.ttt), old = "回覆改成用英文說白話", ban = "先不要開新票，等我說。";
	await m.a.promote();
	openPool(w.stateDir, project);
	await m.says("回覆說白話一點");
	await m.rule({ action: "add", quote: "回覆說白話一點", means: "回覆說白話", kind: "preference" });
	later();
	await m.says(old);
	later();
	await post("R1/edit", { rev: (await one()).rev, means: "說白話" });
	await assert.rejects(m.rule({ action: "add", quote: old, means: "回覆用英文說白話", kind: "preference", replaces: "R1" }), /do not say/);
	await m.says(`${ban}這段時間都不要開新票。`);
	await m.rule({ action: "add", quote: ban, means: "先不開新票", acts: ["ticket.create"] });
	later();
	await post("R2/edit", { rev: (await one("R2")).rev, scope: [project], end: { at: w.now + 60_000 } });
	const again = { action: "add", quote: "這段時間都不要開新票。", means: "不開新票", acts: ["ticket.create"] };
	await assert.rejects(m.rule(again), /changed what R2 covers/);
	w.now += 120_000;
	await assert.rejects(m.rule(again), /changed what R2 covers/, "nor once its new end came");
	await post("R2/delete", { rev: (await one("R2")).rev });
	await assert.rejects(m.rule(again), /deleted R2/);
});

test("older words of another main ban again neither an act he had opened nor what an exception of his lets through", async () => {
	const m = await w.main("main-1"), n = await w.main("main-2", { pane: "wA:p2", tab: "wA:t2" }), project = projectOf(w.r.ttt), old = "先不要開新票也不要開始新工作。";
	for (const x of [m, n]) await x.a.promote();
	openPool(w.stateDir, project);
	await m.says(old);
	await n.says("這陣子都不要開新票。");
	await m.rule({ action: "add", quote: old, means: "先不開新票、不開始新工作", acts: ["ticket.create", "work.start"] });
	later();
	await m.says("可以開票");
	await m.rule({ action: "lift", id: "R1" });
	later();
	await post("R1/edit", { rev: (await one()).rev, scope: [project] });
	const again = { action: "add", quote: "這陣子都不要開新票。", means: "不開新票", acts: ["ticket.create"] };
	await assert.rejects(n.rule(again), /R1/);
	await post("", { ...NEW, means: "先不開新票", acts: ["ticket.create"] });
	later();
	await n.says("真的先不要開新票。");
	later();
	await post("R2/edit", { rev: (await one("R2")).rev, except: ["客戶回報"] });
	await assert.rejects(n.rule({ ...again, quote: "真的先不要開新票。", replaces: "R2" }), /changed what R2 covers/);
});

test("deleting an old entry leaves newer words of his alone, and takes its own words out of the entry it replaced", async () => {
	const m = await told();
	const a = await post("R1/lift", { rev: (await one()).rev });
	later();
	const fresh = "從現在起又不要開新票了";
	await m.says(fresh);
	later();
	await post("R1/delete", { rev: a.body.rule.rev });
	assert.match(await m.rule({ action: "add", quote: fresh, means: "不開新票", acts: ["ticket.create"] }), /Recorded R2/);
	await m.says("回覆說白話一點");
	await m.rule({ action: "add", quote: "回覆說白話一點", means: "回覆說白話", kind: "preference" });
	later();
	const next = "回覆說白話，也要短";
	await m.says(next);
	await m.rule({ action: "add", quote: next, means: "回覆說白話又短", kind: "preference", replaces: "R3" });
	const b = await post("R4/lift", { rev: (await one("R4")).rev });
	await post("seen", { rev: (await read()).rev });
	await post("R4/delete", { rev: b.body.rule.rev });
	assert.equal(page.count().unseen, 0, "his own delete is no news");
	assert.equal(JSON.stringify(w.file()).includes(next), false);
	assert.equal((await one("R3")).state, "replaced");
	await post("seen", { rev: (await read()).rev });
	assert.equal(page.count().unseen, 0);
});

test("a declared exception he takes out opens nothing more, and the use keeps its words", async () => {
	const m = await told(), use = () => m.rule({ action: "except", id: "R1", exception: 2, for: "x", why: "客戶在等" });
	await use();
	await post("R1/edit", { rev: (await one()).rev, except: ["客戶回報"] });
	assert.equal((await one()).uses.declared[0]!.except, "客戶回報");
	assert.equal(await stopped(m), undefined, "it moved up, and still holds");
	await m.rule({ action: "except", id: "R1", exception: 1, for: "y", why: "客戶在等" });
	await post("R1/edit", { rev: (await one()).rev, except: [] });
	assert.ok(await stopped(m));
	assert.deepEqual((await one()).uses.declared.map((u) => u.except), ["客戶回報", "客戶回報"]);
});

test("a use of a removed exception opens nothing for a session on 0.206.0 either, and the page keeps its time", async () => {
	const m = await told(), at = w.now;
	await m.rule({ action: "except", id: "R1", exception: 2, for: "x", why: "客戶在等" });
	later();
	await post("R1/edit", { rev: (await one()).rev, except: [] });
	await post("R1/edit", { rev: (await one()).rev, except: ["急件"] });
	const r = w.file()!.rules[0]!;
	// 0.206.0 gate.ts `usable`: it takes a use whose exception is gone while the use is under 10 minutes old.
	const old = (r.uses ?? []).filter((u) => w.now - u.at < 10 * 60_000 && ((e) => !e?.scope && !e?.urgent)(r.except?.[u.exception - 1]));
	assert.deepEqual(old, []);
	assert.equal((await one()).uses.declared[0]!.at, at);
});

test("an entry lifted before its end date answers restore after that date as other ended entries do", async () => {
	await told();
	const end = w.now + 3_600_000;
	await post("R1/edit", { rev: (await one()).rev, end: { at: end } });
	const lifted = await post("R1/lift", { rev: (await one()).rev });
	w.now = end + 1;
	const back = await post("R1/restore", { rev: lifted.body.rule.rev });
	assert.deepEqual([back.status, back.body.rule.state, back.body.changed?.how], [409, "lifted", "sb"]);
});

test("an entry this sb does not understand is shown as one, and blocks no act of his", async () => {
	const { writeFileSync } = await import("node:fs"), { join } = await import("node:path");
	await told();
	const f = w.file()!;
	f.rules.push({ id: "R2", means: "x", quote: "y", new: 1 } as never);
	f.rev++;
	writeFileSync(join(w.stateDir, "rules.json"), JSON.stringify(f));
	assert.equal(entryOf((await read()).rules[1]).odd, true);
	assert.equal((await post("", NEW)).status, 200);
	assert.equal((await post("R1/edit", { rev: (await one()).rev, scope: [] })).status, 200);
});

test("his own command on an entry leaves nothing new to him", async () => {
	const m = await told();
	assert.equal(page.count().unseen, 1);
	await m.a.command("rule lift R1");
	assert.equal(page.count().unseen, 0);
});

test("an unreadable file is said, never replaced", async () => {
	const { writeFileSync, readFileSync, mkdirSync } = await import("node:fs"), { join } = await import("node:path"), at = join(w.stateDir, "rules.json");
	mkdirSync(w.stateDir, { recursive: true });
	writeFileSync(at, "{broken");
	assert.equal((await page.read()).status, 503);
	assert.equal((await post("", NEW)).status, 400);
	assert.equal(readFileSync(at, "utf8"), "{broken");
});

test("the route: this computer's page and a paired phone, never an operated box", async () => {
	const seen: unknown[] = [], c = createControl({ rules: async (...a: unknown[]) => (seen.push(a), { status: 200, body: {} }) } as never);
	const run = (o: object) => c.run(["rules", "R1", "lift"], { rev: 1 }, { remote: false, secure: true, ...o } as never);
	assert.equal((await run({})).status, 200);
	assert.equal((await run({ remote: true })).status, 200);
	assert.equal((await run({ remote: true, operate: true })).status, 403);
	assert.deepEqual(seen, [["R1", "lift", { rev: 1 }, false], ["R1", "lift", { rev: 1 }, true]]);
	assert.equal((await createControl({} as never).run(["rules"], {}, { remote: false, secure: true } as never)).status, 404);
});
