import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { Net } from "../src/net.ts";
import { rowsFor, viewsOf } from "../src/server/askmirror.ts";
import { startAsks } from "../src/server/askops.ts";
import { createAskStore, GONE_MS } from "../src/server/askstore.ts";
import { checkNeed, NEED, type NeedCard, needDigest, PLACES, placesText, refusalLines, WHERE_TEXT } from "../src/server/needcard.ts";
import type { Request } from "../src/server/socket.ts";

// Need cards (docs/specs/2026-12-25-auto-alert.md, Where a need lives): a main's question to the boss for the round before he rests, kept as an Ask of kind `need`. What a main may post, what the store does with it, and
// that nothing of today's page, phone, rows or answer routes shows or answers one.

let root = "", stops: (() => void)[] = [];
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "psb-need-"))));
afterEach(() => (stops.forEach((s) => s()), (stops = []), rmSync(root, { recursive: true, force: true })));
const asker = { session: "main-1", name: "docs-main", workspace: "wA", workspaceLabel: "Alpha" };
const raw = { q: "把修正版放上正式區？", why: "客戶回報單價錯誤", options: ["測試通過就放", "等早上"], recommend: 0, because: "已在測試區驗過", touches: ["production"], where: ["elsewhere"], undo: "退回上一版映像", without: "客戶明早仍看到錯的單價" };
const card = (over: Record<string, unknown> = {}): NeedCard => { const c = checkNeed({ ...raw, ...over }); assert.ok(c.card, c.lines.join("\n")); return c.card; };
const ID = (n: number) => `answer-${String(n).padStart(12, "0")}`;
const store = (now: () => number = () => 1000) => createAskStore(join(root, "asks"), now);

test("a need card is an Ask of its own kind, not blocking, with one question; it is the same after a restart", () => {
	const s = store(), a = s.openNeed({ asker, card: card(), round: "r1" });
	assert.deepEqual([a.kind, a.blocking, a.state, a.n], ["need", false, "open", 1]);
	assert.deepEqual(a.questions, [{ question: raw.q, options: raw.options }]);
	assert.deepEqual(a.need, { round: "r1", why: raw.why, recommend: 0, because: raw.because, touches: ["production"], where: ["elsewhere"], undo: raw.undo, without: raw.without });
	assert.deepEqual(store().get(a.id), a);
	const none = s.openNeed({ asker, card: card({ touches: "none", undo: false }) });
	assert.deepEqual([none.need!.touches, none.need!.undo, none.need!.round], [[], false, undefined]);
});

test("every field that fails is in one refusal; touches, where and undo have to be said", () => {
	const { card: none, lines } = checkNeed({ q: "", why: "x".repeat(NEED.text + 1), options: ["one"], recommend: 3, because: 5, touches: [], without: "", hint: "y" });
	assert.equal(none, undefined);
	assert.deepEqual(lines.map((l) => /^- (\w+):/.exec(l)?.[1]).sort(), ["because", "hint", "options", "q", "recommend", "touches", "undo", "where", "why", "without"].sort());
	for (const [over, field] of [
		[{ touches: undefined }, "touches"], [{ touches: ["none", "money"] }, "touches"], [{ touches: ["prod"] }, "touches"], [{ where: undefined }, "where"], [{ where: [] }, "where"], [{ where: ["own", "prod"] }, "where"], [{ where: "here" }, "where"], [{ where: 3 }, "where"], [{ undo: true }, "undo"], [{ undo: "" }, "undo"], [{ recommend: 2 }, "recommend"], [{ recommend: 0.5 }, "recommend"],
		[{ options: ["同一個", "同一個"] }, "options"], [{ options: ["a", "b".repeat(NEED.option + 1)] }, "options"], [{ options: Array.from({ length: NEED.optionsMax + 1 }, (_, i) => `o${i}`) }, "options"], [{ q: "q".repeat(NEED.question + 1) }, "q"],
	] as const) assert.deepEqual(checkNeed({ ...raw, ...over }).lines.map((l) => /^- (\w+):/.exec(l)?.[1]), [field], JSON.stringify(over).slice(0, 80));
	assert.deepEqual(checkNeed("a question").lines.length, 1);
	const longest = card({ q: "問".repeat(NEED.question), options: ["甲".repeat(NEED.option), "乙"], undo: "退".repeat(NEED.text) });
	const kept = store().openNeed({ asker, card: longest });
	assert.deepEqual([kept.questions![0]!.question, kept.questions![0]!.options[0], kept.need!.undo], [longest.question, longest.options[0], longest.need.undo], "the longest that passes is stored whole");
});

test("a secret-shaped field is refused by its name and never echoed", () => {
	const secret = "password: hunter2secret9";
	for (const field of ["q", "why", "because", "undo", "without"]) {
		const { card: none, lines } = checkNeed({ ...raw, [field]: `use ${secret}` });
		assert.equal(none, undefined);
		assert.match(lines.join("\n"), new RegExp(`^- ${field}: `));
		assert.doesNotMatch(lines.join("\n"), /hunter2/);
	}
	const inOption = checkNeed({ ...raw, options: ["ok", secret] }).lines.join("\n"), asName = checkNeed({ ...raw, [secret]: 1 }).lines.join("\n");
	assert.match(inOption, /^- options: option 2 /);
	assert.doesNotMatch(inOption + asName, /hunter2/);
});

test("the digest covers every fact the boss is shown, so an answer holds for that card alone", () => {
	const base = needDigest(card());
	for (const over of [{ q: "另一題" }, { options: ["測試通過就放", "明天"] }, { why: "別的" }, { recommend: 1 }, { because: "別的" }, { touches: "none" }, { where: "own" }, { undo: false }, { without: "別的" }]) assert.notEqual(needDigest(card(over)), base, JSON.stringify(over));
	const s = store(), a = s.openNeed({ asker, card: card() });
	assert.equal(a.digest, base);
	assert.equal(s.answer(a.id, { answerId: ID(1), digest: needDigest(card({ undo: false })), replies: [{ choices: [0] }], by: "terminal" }).status, 409);
	assert.equal(s.answer(a.id, { answerId: ID(1), digest: base, replies: [{ choices: [0], note: "只放測試公司那一台" }], by: "terminal" }).status, 200);
	assert.deepEqual(s.get(a.id)!.questions, a.questions, "the card stays as it was stored");
	assert.deepEqual(s.get(a.id)!.need, a.need);
});

test("its asker takes an open card back; one that ended stays as it ended", () => {
	const s = store(), a = s.openNeed({ asker, card: card() }), b = s.openNeed({ asker, card: card({ q: "另一題" }) });
	assert.deepEqual(s.close(a.id, "withdrawn")?.closed, { at: 1000, why: "withdrawn" });
	assert.equal(s.answer(b.id, { answerId: ID(2), digest: b.digest, cancel: true, by: "terminal" }).status, 200);
	assert.equal(s.close(b.id, "withdrawn")?.state, "cancelled");
});

test("a card the rule let go is closed, and reads nowhere as an answer of the boss", () => {
	const s = store(), a = s.openNeed({ asker, card: card({ touches: "none", recommend: 1 }) });
	const r = s.rule(a.id)!;
	assert.deepEqual([r.state, r.closed, r.ruled, r.answer], ["closed", { at: 1000, why: "rule" }, { option: 1, at: 1000 }, undefined]);
	const late = s.answer(a.id, { answerId: ID(3), digest: a.digest, replies: [{ choices: [0] }], by: "terminal" });
	assert.deepEqual([late.status, late.body.outcome, late.body.by], [409, "closed", undefined]);
	assert.match(String(late.body.reason), /closed with no answer \(rule\)/);
	const other = s.openNeed({ asker, card: card({ q: "另一題" }) });
	s.answer(other.id, { answerId: ID(4), digest: other.digest, replies: [{ choices: [0] }], by: "terminal" });
	assert.equal(s.rule(other.id)?.ruled, undefined, "an answered card is never ruled");
	assert.equal(s.rule(s.open({ kind: "boss", asker, subject: "x", questions: [{ question: "x", options: ["a"] }] }).id), undefined, "only a need card");
});

test("a card follows its asker's rotation; an asker gone for a minute with none ends it", () => {
	let now = 0;
	const s = store(() => now), a = s.openNeed({ asker, card: card() }), b = s.openNeed({ asker: { ...asker, session: "main-2", name: "api" }, card: card() });
	const rotated = (id: string) => (id === "main-1" ? "main-9" : id), place = (id: string) => (id === "main-9" ? { name: "docs-main (2)", workspace: "wA" } : undefined);
	s.sync([], new Set(["main-9"]), place, rotated);
	assert.deepEqual([s.get(a.id)!.asker.session, s.get(a.id)!.asker.name], ["main-9", "docs-main (2)"]);
	now = GONE_MS - 1;
	s.sync([], new Set(["main-9"]), place, rotated);
	assert.equal(s.get(b.id)!.state, "open");
	now = GONE_MS;
	s.sync([], new Set(["main-9"]), place, rotated);
	assert.deepEqual([s.get(a.id)!.state, s.get(b.id)!.closed], ["open", { at: GONE_MS, why: "asker-ended" }]);
	assert.deepEqual(s.get(a.id)!.questions, a.questions);
});

test("where: a list or one word, each once; a refusal names the four places and explains them once, however many cards fail", () => {
	assert.deepEqual([card({ where: "ticket" }).need.where, card({ where: ["own", "test", "own"] }).need.where], [["ticket"], ["own", "test"]]);
	const { lines } = checkNeed({ ...raw, where: "here" }), text = refusalLines(lines.flatMap((l) => [l, l.replace("- ", "- needs[1].")]));
	assert.match(lines[0]!, /^- where: .*own, test, ticket, elsewhere$/);
	assert.equal(text.split(WHERE_TEXT).length, 2);
	assert.equal(refusalLines(["- why: missing"]), "- why: missing");
	assert.deepEqual(PLACES.filter((p) => !new RegExp(`^- ${p}: \\S`, "m").test(WHERE_TEXT)), []);
	assert.match(WHERE_TEXT, /\nUnsure: elsewhere\.$/);
	assert.equal(placesText(undefined), "elsewhere (其他地方)");
});

test("a card stored before cards said where reads as elsewhere; one with a place nobody knows is broken", () => {
	const s = store(), a = s.openNeed({ asker, card: card({ where: "own" }) }), file = join(root, "asks", `${a.id}.json`), { where: _where, ...need } = a.need;
	const kept = (n: object) => (writeFileSync(file, JSON.stringify({ ...a, need: n })), store().get(a.id)?.need?.where);
	assert.deepEqual([kept(need), kept({ ...need, where: ["own"] }), kept({ ...need, where: ["here"] }), kept({ ...need, where: [] })], [["elsewhere"], ["own"], undefined, undefined]);
});

test("a broken need record is skipped at the start", () => {
	const s = store(), a = s.openNeed({ asker, card: card() }), file = join(root, "asks", `${a.id}.json`);
	writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), need: { why: 3 } }));
	assert.deepEqual(store().list(), []);
});

const net: Net = { bases: [{ id: "wA", label: "Alpha", mark: "idle", tower: null, outposts: [], outside: [], tabs: [{ id: "wA:t1", label: "docs", units: [{ id: "main-1", key: "main-1", control: true, name: "docs-main", role: "main", mark: "idle", subs: [] }] }] }] };
test("no list of today shows a need card, and no answer route of today takes one", async () => {
	const ops = startAsks({ slot: { dir: root }, now: () => 1000, watch: () => ({ onRead: () => () => {}, read: async () => net, lookup: () => undefined }), log: () => {} });
	stops.push(ops.stop);
	const a = ops.store.openNeed({ asker, card: card() }), read = structuredClone(net);
	const boss = ops.store.open({ kind: "boss", asker, subject: "Ship?", questions: [{ question: "Ship?", options: ["Yes"] }] });
	assert.deepEqual(viewsOf(ops.store.list({ open: true }), net).map((v) => v.id), [boss.id]);
	assert.deepEqual(rowsFor(ops.store.list({ open: true }), net, "main-1").map((r) => r.id), ["Q2"]);
	assert.deepEqual(ops.view(read).map((v) => v.id), [boss.id]);
	assert.equal(read.bases[0]!.tabs[0]!.units[0]!.asks, 1, "the plate counts the other question alone");
	assert.deepEqual(((await ops.reply({ cmd: "asks-rows", session: "main-1" } as Request))!.rows as { id: string }[]).map((r) => r.id), ["Q2"]);
	const body = { answerId: ID(5), digest: a.digest, replies: [{ choices: [0] }] };
	assert.equal(ops.answer(a.id, body, false).status, 403, "the page");
	assert.equal(ops.answer(a.id, body, true).status, 403, "the phone");
	assert.equal((await ops.reply({ cmd: "ask-answer", id: a.id, ...body, by: "terminal" } as Request))!.status, 403, "the control socket's ask-answer");
	assert.equal((await ops.reply({ cmd: "ask-close", id: a.id, session: "main-1", why: "esc" } as Request))!.ok, false);
	assert.equal(ops.store.get(a.id)!.state, "open");
});
