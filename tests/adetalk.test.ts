import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Item } from "../src/items.ts";
import type { BossWait, Net } from "../src/net.ts";
import type { Went } from "../gui/composer.ts";
import { sheetRules, split } from "./css-rules.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";

// The conversation in ADE (gui/adetalk.ts, adetail.ts, adeerror.ts, adelimits.ts; docs/specs/2026-12-24-ade.md, section 4): a tool call is a line that opens, an edit opens on its own diff, long answers and diffs fold, the cards at the end, and what the other modes keep.

sessionGlobals();
const root = new El("html"), mode = (name: "ade" | "dashboard") => void (root.dataset.mode = name);
Object.assign(page, { documentElement: root, createTextNode: (text: string) => String(text), createDocumentFragment: () => new El("#fragment") });
const { mountChat } = await import("../gui/chat.ts");
const { asking, linesOf } = await import("../gui/adetalk.ts");
const { mountTail, raisedBy } = await import("../gui/adetail.ts");
const { mountRest } = await import("../gui/aderest.ts");
const { learn } = await import("../gui/agent.ts");
const { plainError } = await import("../gui/adeerror.ts");
const { ANSWER_LINES, DIFF_LINES, nearCompact } = await import("../gui/adelimits.ts");
const { m } = await import("../gui/sentences.ts");

const AT = "2026-12-24T08:00:00.000Z", later = (ms: number) => new Date(Date.parse(AT) + ms).toISOString();
const says = (id: string, text: string, more: Partial<Item> = {}): Item => ({ id, kind: "assistant", text, at: AT, ...more });
const call = (id: string, name: string, summary: string, args = "{}"): Item => ({ id, kind: "assistant", at: AT, tools: [{ id: `c-${id}`, name, summary, args }] });
const result = (id: string, more: Partial<Item> = {}): Item => ({ id: `r-${id}`, kind: "result", callId: `c-${id}`, text: "out", at: later(4200), ...more });
const settle = () => new Promise((done) => setImmediate(done));
const long = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");

function log(items: Item[], whole: Record<string, Item> = {}) {
	const at = new El("div"), asked: string[] = [];
	page.body.replaceChildren(at);
	const chat = mountChat(at as never, { older: async () => ({ items: [] }), latest: async () => ({ items: [] }), entry: async (id: string) => (asked.push(id), whole[id]) } as never, { who: () => ({ key: "a1", name: "main", role: "main", mark: "idle" as const }), link: () => undefined, page: true });
	chat.apply({ key: "a1", reset: true, items });
	const cls = (name: string) => at.find((el) => el.classes.has(name));
	return { chat, at, asked, cls, rows: () => cls("act"), open: (row: El) => (row.setAttribute("open", ""), row.dispatchEvent({ type: "toggle" })) };
}

test("a tool call is one line: what it did, on what, and how it ended; a failed one stays shut and says so in the error's colour", () => {
	mode("ade");
	const w = log([call("1", "bash", "npm test"), result("1"), call("2", "read", "src/a.ts"), call("3", "bash", "npm run x"), result("3", { isError: true }), call("4", "web_search", "pi"), result("4", { at: later(90_000) })]);
	const line = (row: El) => row.kids.filter((k): k is El => k instanceof El && k.tag === "summary")[0]!.children.map((k) => k.textContent);
	assert.deepEqual(w.rows().map(line), [
		[m.ade_run(), "npm test", `${m.ade_done()} · ${m.ade_seconds({ n: "4.2" })}`],
		[m.ade_read(), "a.ts src", m.ade_running()],
		[m.ade_run(), "npm run x", `${m.ade_failed()} · ${m.ade_seconds({ n: "4.2" })}`],
		["web_search", "pi", `${m.ade_done()} · ${m.ade_minutes({ n: "2" })}`],
	]);
	assert.deepEqual(w.rows().map((r) => r.hasAttribute("open")), [false, false, false, false]);
	assert.deepEqual(w.rows().map((r) => (r.kids[0] as El).dataset.mark), ["done", "working", "error", "done"]);
	assert.match(readFileSync(new URL("../gui/adetalk.css", import.meta.url), "utf8"), /summary\[data-mark="error"\] > small \{[^}]*color: var\(--err\)/);
});

test("the time is said only when it is one call's own", () => {
	mode("ade");
	const two = { ...call("1", "bash", "a"), tools: [{ id: "c-1", name: "bash", summary: "a" }, { id: "c-2", name: "bash", summary: "b" }] };
	assert.ok(log([two, result("1"), result("2")]).rows().every((r) => r.textContent.includes(m.ade_done()) && !r.textContent.includes("4.2")));
});

test("an edit shows its counts, and its diff once it is opened: pi's line numbers, a sign, the line", () => {
	mode("ade");
	const w = log([call("1", "edit", "src/a.ts"), result("1", { diff: " 9 same\n-10 old\n+10 new\n    ...", edits: [1, 1] })]), row = w.rows()[0]!;
	assert.ok(row.textContent.includes("+1 −1"));
	assert.equal(w.cls("dl").length, 0, "nothing is built before he opens it");
	w.open(row);
	assert.deepEqual(w.cls("dl").map((d) => [d.dataset.sign, ...d.children.map((k) => k.textContent)]), [[" ", "9", "", "same"], ["-", "10", "−", "old"], ["+", "10", "+", "new"], ["gap", "", "", "⋯"]]);
	assert.deepEqual(w.asked, []);
});

test("a diff over the limit folds, and the rest shows on request: from the page when it has it, else from the entry", async () => {
	mode("ade");
	const diff = (n: number) => Array.from({ length: n }, (_, i) => `+${i + 1} x`).join("\n");
	const w = log([call("1", "edit", "a"), result("1", { diff: diff(DIFF_LINES + 5), edits: [DIFF_LINES + 5, 0] })]);
	w.open(w.rows()[0]!);
	assert.equal(w.cls("dl").length, DIFF_LINES);
	w.cls("ade-more")[0]!.click();
	assert.deepEqual([w.cls("dl").length, w.cls("ade-more").length, w.asked], [DIFF_LINES + 5, 0, []]);

	const cut = log([call("1", "edit", "a"), result("1", { diff: diff(3), edits: [40, 0], diffMore: true })], { "r-1": result("1", { diff: diff(40), edits: [40, 0] }) });
	cut.open(cut.rows()[0]!);
	assert.equal(cut.cls("dl").length, 3);
	cut.cls("ade-more")[0]!.click();
	await settle();
	assert.deepEqual([cut.cls("dl").length, cut.asked], [40, ["r-1"]]);

	const gone = log([call("1", "edit", "a"), result("1", { diffMore: true })]);
	gone.open(gone.rows()[0]!);
	await settle();
	assert.ok(gone.rows()[0]!.textContent.includes(m.unavailable()), "a whole entry that cannot be read says so");
	const exact = log([call("1", "edit", "a"), result("1", { diff: diff(DIFF_LINES), edits: [DIFF_LINES, 0] })]);
	exact.open(exact.rows()[0]!);
	assert.equal(exact.cls("ade-more").length, 0, "exactly the limit is whole");
});

test("an answer over the limit folds, the newest never; he opens it, and it stays open", () => {
	mode("ade");
	const w = log([says("a", long(ANSWER_LINES + 1)), says("b", long(ANSWER_LINES)), says("c", long(40))]), entry = (n: number) => w.cls("tx")[n]!;
	assert.deepEqual([0, 1, 2].map((n) => [entry(n).find((el) => el.classes.has("ade-fold")).length, entry(n).hasAttribute("data-newest")]), [[1, false], [0, false], [1, true]]);
	entry(0).find((el) => el.classes.has("ade-more"))[0]!.click();
	assert.ok(entry(0).hasAttribute("data-open"));
	w.chat.apply({ key: "a1", items: [says("d", "short")] });
	assert.deepEqual([entry(2).hasAttribute("data-newest"), entry(3).hasAttribute("data-newest"), entry(0).hasAttribute("data-open")], [false, true, true]);
});

test("nothing he is asked is folded: an answer with a block to answer, and the last one before a question, also when the question is on the next page", async () => {
	mode("ade");
	const body = long(ANSWER_LINES + 5), ask = (id: string): Item => call(id, "ask_user_question", "Which one?"), end = says("z", "done"), folded = (w: ReturnType<typeof log>, n: number) => w.cls("tx")[n]!.find((el) => el.classes.has("ade-fold")).length > 0 && !w.cls("tx")[n]!.hasAttribute("data-open");
	const block = (kind: string) => folded(log([says("a", `${body}\n\n\`\`\`${kind}\nx: 1\n\`\`\``), end]), 0);
	assert.deepEqual(["options", "form", "review", "suggest", "checklist", "diff", "table"].map(block), [false, false, false, false, false, true, true]);
	assert.deepEqual([0, 1].map((n) => folded(log([says("a", body), says("b", body), ask("q"), result("q"), end]), n)), [true, false]);
	assert.equal(folded(log([{ ...says("a", body), tools: [{ id: "c-q", name: "robot_hand", summary: "Run it" }] }, end]), 0), false, "words and question in one entry");
	const waiting = [.../const WAITING = new Set\((\[[^\]]+\])\)/.exec(readFileSync(new URL("../src/auto.ts", import.meta.url), "utf8"))![1]!.matchAll(/"(\w+)"/g)].map((x) => x[1]!);
	assert.ok(waiting.length > 4);
	assert.deepEqual(waiting.filter((name) => !asking(call("t", name, "x"))), [], "every tool that waits for him in auto.ts");
	assert.equal(folded(log([says("a", body), { id: "u", kind: "user", text: "ok", at: AT }, ask("q"), end]), 0), true, "his own message came between");
	const at = new El("div"), g = globalThis as Record<string, unknown>, was = g.IntersectionObserver;
	let top: (() => void) | undefined;
	g.IntersectionObserver = class { constructor(on: (seen: { isIntersecting: boolean }[]) => void) { top ??= () => on([{ isIntersecting: true }]); } observe() {} disconnect() {} };
	page.body.replaceChildren(at);
	const chat = mountChat(at as never, { older: async () => ({ items: [says("a", body)] }), latest: async () => ({ items: [] }), entry: async () => undefined } as never, { who: () => ({ key: "a1", name: "main", role: "main", mark: "idle" as const }), link: () => undefined, page: true });
	chat.apply({ key: "a1", reset: true, items: [ask("q"), end], before: "cur" } as never);
	g.IntersectionObserver = was;
	top!();
	await settle();
	await settle();
	const first = at.find((el) => el.classes.has("tx"))[0]!;
	assert.ok(first.textContent.includes("line 0") && first.hasAttribute("data-open"));
});

test("the lines of an answer are counted by the column's width, a wide character as two", () => {
	assert.deepEqual([linesOf("a"), linesOf("a\n\nb"), linesOf("x".repeat(97)), linesOf("字".repeat(48)), linesOf("字".repeat(49))], [1, 2, 2, 1, 2]);
});

test("how a turn ended is said in words", () => {
	mode("ade");
	const fault = (more: Partial<Item>) => log([says("a", "x", more)]).cls("fault").map((el) => el.textContent);
	assert.deepEqual([fault({ stop: "aborted", error: "Request was aborted" }), fault({ stop: "length" }), fault({ stop: "error", error: "529 overloaded" }), fault({})], [[m.ade_aborted()], [m.ade_length()], [m.ade_err_busy()], []]);
});

test("the other modes keep their cards and texts, and a switch draws the log again", () => {
	mode("dashboard");
	const w = log([call("1", "edit", "a"), result("1", { diff: "+1 x", edits: [1, 0] }), says("b", long(40), { stop: "error", error: "529 overloaded" }), says("c", "end")]);
	assert.deepEqual([w.rows()[0]!.textContent, w.cls("ade-fold").length, w.cls("stop").map((e) => e.textContent), w.cls("fault")[0]!.textContent, w.cls("tx").some((t) => t.hasAttribute("data-newest"))], ["edita{}out", 0, ["error"], "529 overloaded", false]);
	const before = w.cls("tx");
	w.chat.look();
	assert.equal(w.cls("tx")[0], before[0], "the same mode draws nothing again");
	mode("ade");
	w.chat.look();
	assert.deepEqual([w.cls("tx").length, w.cls("verb").length, w.cls("ade-fold").length], [3, 1, 1]);
	mode("dashboard");
	w.chat.look();
	assert.deepEqual([w.cls("tx").length, w.cls("verb").length, w.cls("ade-fold").length], [3, 0, 0]);
});

test("known errors have their own words; the rest says that it ran into a problem", () => {
	const title = (raw?: string) => plainError(raw).title;
	for (const [raw, want] of [
		["Provider returned 529: overloaded", m.ade_err_busy], ["503 Service Unavailable", m.ade_err_busy],
		["429 Too Many Requests", m.ade_err_limit], ["You have hit your usage limit", m.ade_err_limit],
		["401 Unauthorized", m.ade_err_login], ["Invalid API key", m.ade_err_login],
		["fetch failed", m.ade_err_net], ["connect ECONNREFUSED 1.2.3.4:443", m.ade_err_net],
		["prompt is too long: 210000 tokens > 200000 maximum", m.ade_err_long], ["maximum context length exceeded", m.ade_err_long],
		["Cannot read properties of undefined", m.ade_err_other], ["", m.ade_err_other], [undefined, m.ade_err_other],
	] as const) assert.equal(title(raw), want(), String(raw));
});

test("the tokens show from nine tenths of the point where pi compacts; an unknown point shows nothing", () => {
	assert.deepEqual([nearCompact(89_999, 100_000), nearCompact(90_000, 100_000), nearCompact(120_000, 100_000), nearCompact(90_000), nearCompact(undefined, 100_000)], [undefined, 90_000, 120_000, undefined, undefined]);
});

const wait = (id: string, key: string, more: Partial<BossWait> = {}): BossWait => ({ id, text: `Which one? ${id}`, at: new Date().toISOString(), card: { type: "choice", lang: "en", happened: "Two ways.", do: `Which one? ${id}`, options: [{ label: "A" }, { label: "B" }], from: { name: "main", role: "main", key } }, ...more }) as BossWait;
const net = (...waits: BossWait[]) => ({ bases: [{ id: "w1", label: "w1", tabs: [], outside: [], tower: { key: "t1", name: "t", mark: "idle", control: true, subs: [], service: { state: "standing", allyRuns: [], memory: { bossWaits: waits } } } }] }) as unknown as Net;

test("the waits at the end are the open ones this agent raised, on any tower", () => {
	assert.deepEqual(raisedBy(net(wait("W1", "a1"), wait("W2", "other"), wait("W3", "a1", { state: "done" } as never)), "a1").map((r) => [r.wait.id, r.ws, r.tower]), [["W1", "w1", "t1"]]);
	assert.deepEqual([raisedBy(undefined, "a1"), raisedBy(net(wait("W1", "a1")), undefined)], [[], []]);
	const head = { bases: [], head: { key: "sb-head", service: { memory: { bossWaits: [wait("W9", "a1")] } } } } as unknown as Net;
	assert.deepEqual(raisedBy(head, "a1").map((r) => r.tower), ["sb-head"]);
});

test("a wait follows its agent into the session that goes on after a handover", () => {
	const unit = { id: "s2", key: "s2", agent: "s1", step: 1, from: "s1", name: "main", role: "main", mark: "idle", subs: [] };
	const after = { bases: [{ ...net(wait("W1", "s1"), wait("W2", "x")).bases[0]!, mark: "idle", outposts: [], tabs: [{ id: "t", label: "t", units: [unit] }] }] } as unknown as Net;
	learn(after);
	assert.deepEqual(raisedBy(after, "s2").map((r) => r.wait.id), ["W1"]);
});

function ended() {
	const w = log([says("a", "x")]), ask = new El("div"), home = new El("div"), column = new El("div"), sent: string[] = [];
	let went: Went = "went";
	column.append(ask, home);
	const tail = mountTail({ chat: w.chat, ask: ask as never, home: home as never, post: () => async () => ({ ok: true, status: 200, body: {} }), retry: async () => (sent.push("retry"), went), terminal: () => void sent.push("terminal") });
	const update = (more = {}) => tail.update({ net: undefined, key: "a1", live: true, ready: true, control: true, ...more }), buttons = () => w.cls("ade-error").flatMap((e) => e.find((el) => el.tag === "button"));
	return { ...w, ask, column, sent, update, buttons, tail, answers: (next: Went) => (went = next) };
}

test("in ADE the question panel stands at the end of the log, elsewhere above the composer", () => {
	mode("dashboard");
	const w = ended();
	w.update();
	assert.equal(w.ask.parent, w.column);
	mode("ade");
	w.update();
	assert.ok(w.ask.parent!.classes.has("ade-ask") && w.ask.parent!.parent!.classes.has("ade-tail") && (w.chat.log as unknown as El).contains(w.ask));
	mode("dashboard");
	w.update({ net: net(wait("W1", "a1")) });
	assert.deepEqual([w.column.children[0], w.cls("ade-tail").length], [w.ask, 0]);
});

test("the question card has frame 13's head: the pill with the state table's icon, and how long ago it asked at the right", () => {
	mode("ade");
	const w = ended(), asking = { id: "a1", key: "a1", name: "main", role: "main", mark: "waiting", since: Date.now() - 6 * 60_000 - 1000, subs: [], pending: { callId: "c", tool: "ask_user_question" } };
	const waiting = { bases: [{ id: "w1", label: "w1", tower: null, outposts: [], outside: [], tabs: [{ id: "t", label: "t", units: [asking] }] }] } as unknown as Net;
	learn(waiting);
	w.update({ net: waiting });
	const head = w.cls("ade-asked")[0]!, pill = head.querySelector(".ade-is")!;
	assert.deepEqual([pill.dataset.look, pill.querySelector(".ade-ico")!.dataset.icon, pill.querySelector("b")!.textContent, head.querySelector(".ade-when")!.textContent], ["solid", "need", m.ade_tag_answer(), m.ade_ago({ span: m.ade_minutes({ n: "6" }) })]);
	assert.equal(w.ask.parent, head.parent, "head and panel are one card");
	const fresh = { bases: [{ ...waiting.bases[0]!, tabs: [{ id: "t", label: "t", units: [{ ...asking, since: Date.now() - 1000 }] }] }] } as unknown as Net;
	w.update({ net: fresh });
	assert.equal(w.cls("ade-asked")[0]!.querySelector(".ade-when")!.textContent, m.ade_just_now(), "under a minute, no count of none");
	mode("dashboard");
	w.update({ net: waiting });
	assert.deepEqual([w.column.children[0], w.cls("ade-asked").length], [w.ask, 0]);
});

test("a wait's card starts open and can be set aside; it goes when the tower is done with it", () => {
	mode("ade");
	const w = ended();
	w.update({ net: net(wait("W1", "a1")) });
	const card = w.cls("wait-card")[0]!, button = (label: string) => card.find((el) => el.tag === "button" && el.textContent === label)[0];
	assert.ok(["Which one? W1", m.ade_tag_decide()].every((t) => card.textContent.includes(t)) && button(m.ade_later()));
	assert.notEqual(card.dataset.folded, "true");
	button(m.ade_later())!.click();
	assert.equal(card.dataset.folded, "true");
	w.update({ net: net(wait("W1", "a1")) });
	assert.equal(card.dataset.folded, "true", "a new snapshot leaves it aside");
	w.update({ net: net() });
	assert.equal(w.cls("wait-card").length, 0);
});

test("a wait's card at the end shows every part whole, with no More", () => {
	mode("ade");
	const w = ended(), text = "a reason that is longer than the three lines a phone holds, told in full because he decides on it here and now, not after a press";
	w.update({ net: net({ ...wait("W1", "a1"), card: { ...wait("W1", "a1").card!, happened: text } }) });
	const card = w.cls("wait-card")[0]!;
	assert.deepEqual([card.find((el) => el.classes.has("wc-more")).length, card.find((el) => el.classes.has("wc-clamp")).length], [0, 0]);
	assert.ok(card.find((el) => el.classes.has("wc-text")).some((el) => el.textContent === text));
});

test("the error card says what happened and goes on once; one that did not go can be pressed again", async () => {
	mode("ade");
	const w = ended(), fault = says("e", "", { stop: "error", error: "529 overloaded" }), models: string[] = [];
	w.update({ fault, model: () => void models.push("model") });
	assert.deepEqual(w.buttons().map((b) => b.textContent), [m.ade_retry(), m.cmd_model(), m.cmd_show_terminal()]);
	assert.ok([m.ade_err_busy(), "529 overloaded"].every((t) => w.cls("ade-error")[0]!.textContent.includes(t)));
	const [again, model, terminal] = w.buttons();
	again!.click(), again!.click(), model!.click(), terminal!.click();
	await settle();
	assert.deepEqual([w.sent, models, again!.disabled], [["retry", "terminal"], ["model"], true]);
	w.update({ fault, ready: false });
	assert.deepEqual(w.buttons().map((b) => b.textContent), [m.cmd_show_terminal()], "nothing can be sent: only the terminal");
	w.answers("refused");
	w.update({ fault: { ...fault, id: "e2" } });
	w.buttons()[0]!.click();
	await settle();
	assert.equal(w.buttons()[0]!.disabled, false);
	w.update();
	assert.equal(w.cls("ade-error").length, 0);
});

// An agent that stopped (the boss, 12/29: 「這個「停住了」，好像我也不知道怎麼處理，反而一直佔用那個位置」).
const MINUTE = 60_000, halt = (key: string, ago: number, more: object = {}) => ({ id: key, key, name: `${key}-name`, role: "main", mark: "idle", control: true, subs: [], rest: { why: "stopped", end: Date.now() - ago * MINUTE - 1000, n: 5 }, ...more });
const standing = (u: object) => ({ bases: [{ id: "w1", label: "w1", tower: null, outposts: [], outside: [], tabs: [{ id: "t", label: "t", units: [u] }] }] }) as unknown as Net;
const five = Array.from({ length: 5 }, (_, i) => ({ id: i + 1, subject: `task ${i + 1}`, status: "pending" }));
function halted(reply: { ok: boolean; status: number; body: Record<string, unknown> } | Error = { ok: true, status: 200, body: {} }) {
	mode("ade");
	localStorage.removeItem("sb.ade.stops");
	const w = log([says("a", "Which of the two do you want?")]), ask = new El("div"), home = new El("div"), posts: [string, string, Record<string, unknown>][] = [];
	new El("div").append(ask, home);
	const tail = mountTail({ chat: w.chat, ask: ask as never, home: home as never, post: (key: string) => async (action: string, body: Record<string, unknown>) => { posts.push([key, action, body]); if (reply instanceof Error) throw reply; return reply; }, retry: async () => "went", terminal() {} } as never);
	const update = (u: { key: string; rest?: object; [more: string]: unknown }, more: object = {}) => tail.update({ net: standing(u), key: u.key, u, live: true, ready: true, control: true, todos: five, ...more } as never);
	const cards = () => w.cls("ade-halt"), button = (say: string) => cards().flatMap((c) => c.find((el) => el.tag === "button" && el.textContent === say))[0];
	return { ...w, posts, update, cards, button };
}

test("an agent that stopped says so at the end of its conversation: since when, what it can go on with, that he can answer below, and two buttons", () => {
	const w = halted(), u = halt("h1", 14);
	w.update(u);
	const [card, ...more] = w.cards(), texts = (tag: string) => card!.find((el) => el.tag === tag).map((el) => el.textContent);
	assert.equal(more.length, 0);
	assert.deepEqual([card!.querySelector(".ade-is")!.textContent, card!.querySelector(".ade-is")!.dataset.look, card!.querySelector(".ade-ico")!.dataset.icon], [m.ade_why_stopped(), "soft", "stopped"]);
	assert.ok(texts("p")[0]!.includes(m.ade_minutes({ n: "14" })), texts("p")[0]);
	assert.deepEqual(texts("li"), ["task 1", "task 2", "task 3", m.ade_why_more({ n: "2" })]);
	assert.equal(texts("p").includes(m.ade_stop_reply()), true);
	assert.deepEqual(texts("button"), [m.ade_why_go(), m.tb_ok()]);
	const go = w.button(m.ade_why_go());
	w.update(u);
	assert.equal(w.button(m.ade_why_go()), go, "a snapshot leaves the button he is on");
	mode("dashboard");
	w.update(u);
	assert.equal(w.cards().length, 0);
});

test("the card of a stop waits its five minutes, and stands behind a question, a card for him, an error, and work", () => {
	const w = halted(), u = halt("h2", 14);
	w.update(halt("h2", 4));
	assert.equal(w.cards().length, 0, "it has just stopped");
	for (const [more, state] of [[{ mark: "working" }, {}], [{ mark: "waiting", pending: { callId: "c", tool: "ask_user_question" } }, {}], [{}, { fault: says("e", "", { stop: "error", error: "529" }) }]] as const) {
		w.update({ ...u, ...more }, state);
		assert.equal(w.cards().length, 0, JSON.stringify(more));
	}
	const asked = standing(u);
	w.update(u, { net: { bases: [...asked.bases, ...net(wait("W1", "h2")).bases.map((b) => ({ ...b, id: "w2", outposts: [] }))] } });
	assert.deepEqual([w.cards().length, w.cls("wait-card").length], [0, 1]);
	w.update(u);
	assert.equal(w.cards().length, 1);
});

test("請它接著做 on the card sends what the facts send, to the one that stopped, once; a refusal is said in words and can be tried again", async () => {
	const w = halted(), kid = halt("k1", 22, { role: "subagent" }), top = halt("h3", 0, { rest: { why: "wait", who: "k1-name", key: "k1" }, subs: [kid] });
	w.update(top);
	assert.ok(w.cards()[0]!.textContent.includes("k1-name"));
	assert.equal(w.cards()[0]!.textContent.includes(m.ade_stop_reply()), false, "his message box is not that one's");
	assert.equal(w.cards()[0]!.find((el) => el.tag === "li").length, 0, "the todos here are not that one's");
	const go = m.ade_why_go_kid({ name: "k1-name" });
	w.button(go)!.click(), w.button(go)!.click();
	await settle();
	assert.deepEqual(w.posts, [["k1", "input", { text: "請接著做", as: "send", clean: true, confirmed: false }]]);
	assert.equal(w.button(go)!.disabled, true);
	const no = halted({ ok: false, status: 409, body: { error: "draft" } }), u = halt("h4", 9);
	no.update(u);
	no.button(m.ade_why_go())!.click();
	await settle();
	assert.deepEqual([no.cards()[0]!.textContent.includes(m.cmd_draft()), no.button(m.ade_why_go())!.disabled], [true, false]);
	const lost = halted(new Error("gone")), v = halt("h5", 9);
	lost.update(v);
	lost.button(m.ade_why_go())!.click();
	await settle();
	assert.deepEqual([lost.cards()[0]!.textContent.includes(m.unsure()), lost.button(m.ade_why_go())!.disabled], [true, true]);
	lost.update(halt("h6", 9), { live: false });
	assert.equal(lost.button(m.ade_why_go())!.disabled, true);
});

test("知道了 takes the card away for this stop alone, tells the page, sends nothing, and leaves what another tab noted", () => {
	const w = halted(), u = halt("h7", 14), told: string[] = [], was = document.dispatchEvent;
	document.dispatchEvent = ((e: Event) => (told.push(e.type), true)) as never;
	try {
		w.update(u);
		localStorage.setItem("sb.ade.stops", "other/1 h7/5"); // another tab, and an earlier stop of this one
		w.button(m.tb_ok())!.click();
	} finally {
		document.dispatchEvent = was;
	}
	assert.deepEqual([w.cards().length, w.posts, told], [0, [], ["sb-seen"]]);
	assert.equal(localStorage.getItem("sb.ade.stops"), `other/1 h7/${u.rest.end}`);
	w.update(u);
	assert.equal(w.cards().length, 0);
	w.update({ ...u, rest: { ...u.rest, end: u.rest.end + 6 * MINUTE } });
	assert.equal(w.cards().length, 1, "the next stop is a new one");
});

test("F002: one request for each stop, whichever of the card and the facts he presses", async () => {
	const w = halted(new Error("gone")), u = halt("h9", 9), facts: string[] = [];
	const rest = mountRest({ post: () => async (action: string) => { facts.push(action); throw new Error("gone"); } }), el = rest.el as unknown as El, state = { net: standing(u), u, todos: null, live: true } as never;
	rest.update(state), w.update(u);
	el.find((x) => x.tag === "button")[0]!.click();
	w.button(m.ade_why_go())!.click();
	await settle();
	rest.update({ ...(state as object), u: undefined } as never); // its timer goes with it
	assert.deepEqual([facts, w.posts, w.button(m.ade_why_go())!.disabled], [["input"], [], true]);
});

test("F003: 知道了 on one of two leaves the focus on the other's card, and on the last in the log", () => {
	const w = halted(), one = halt("k2", 22, { role: "subagent" }), two = halt("k3", 23, { role: "subagent" });
	w.update(halt("h10", 0, { rest: { why: "wait", who: "k2-name", key: "k2" }, subs: [one, two] }));
	for (const left of [1, 0]) {
		const ok = w.button(m.tb_ok())!;
		(ok as unknown as HTMLElement).focus();
		ok.click();
		assert.equal(w.cards().length, left);
		assert.equal(document.activeElement as unknown, left ? w.button(m.tb_ok()) : w.chat.log, "never on a button that sends: Enter may still be down");
	}
});

test("an error whose agent the list calls stopped can be taken note of on its own card, which stays", () => {
	const w = halted(), u = halt("h11", 9), fault = says("e", "", { stop: "error", error: "529" }), says2 = () => w.cls("ade-error").flatMap((c) => c.find((el) => el.tag === "button").map((b) => b.textContent));
	w.update({ ...u, mark: "error" }, { fault });
	assert.equal(says2().includes(m.tb_ok()), false, "出錯 stays until it goes on");
	w.update(u, { fault });
	w.cls("ade-error")[0]!.find((el) => el.tag === "button" && el.textContent === m.tb_ok())[0]!.click();
	assert.equal(localStorage.getItem("sb.ade.stops"), `h11/${u.rest.end}`);
	assert.deepEqual([w.cls("ade-error").length, says2().includes(m.tb_ok()), says2().includes(m.ade_retry())], [1, false, true]);
});

test("知道了 comes to an error's card by time alone, and the button he is on keeps the focus", () => {
	const timers = new Map<number, { fn(): void; ms: number }>(), was = [globalThis.setTimeout, globalThis.clearTimeout, Date.now] as const;
	let at = Date.now(), n = 0;
	const u = halt("h12", 4), fault = says("e", "", { stop: "error", error: "529" });
	try {
		const w = halted(), on = (say: string) => w.cls("ade-error")[0]!.find((el) => el.tag === "button" && el.textContent === say)[0];
		Object.assign(globalThis, { setTimeout: (fn: () => void, ms: number) => (timers.set(++n, { fn, ms }), n), clearTimeout: (id: number) => void timers.delete(id) });
		Date.now = () => at;
		w.update(u, { fault });
		(on(m.ade_retry()) as unknown as HTMLElement).focus();
		assert.deepEqual([on(m.tb_ok()), timers.size], [undefined, 1]);
		for (const [id, t] of [...timers]) (timers.delete(id), (at += t.ms), t.fn());
		assert.ok(on(m.tb_ok()));
		assert.equal(document.activeElement as unknown, on(m.ade_retry()));
	} finally {
		Object.assign(globalThis, { setTimeout: was[0], clearTimeout: was[1] });
		Date.now = was[2];
	}
});

test("a refusal on the card goes once the facts have sent it", async () => {
	const w = halted({ ok: false, status: 409, body: { error: "draft" } }), u = halt("h13", 9);
	w.update(u);
	w.button(m.ade_why_go())!.click();
	await settle();
	assert.ok(w.cards()[0]!.textContent.includes(m.cmd_draft()));
	const rest = mountRest({ post: () => async () => ({ ok: true, status: 200, body: {} }) as never });
	rest.update({ net: standing(u), u, todos: null, live: true } as never);
	(rest.el as unknown as El).find((x) => x.tag === "button")[0]!.click();
	await settle();
	rest.update({ live: true } as never);
	w.update(u);
	assert.equal(w.cards()[0]!.textContent.includes(m.cmd_draft()), false);
});

test("the card of a stop comes, and counts its minutes, by the page's own timer", () => {
	const timers = new Map<number, { fn(): void; ms: number }>(), was = [globalThis.setTimeout, globalThis.clearTimeout, Date.now] as const;
	let at = Date.now(), n = 0;
	const u = halt("h8", 4), fire = () => { for (const [id, t] of [...timers]) (timers.delete(id), (at += t.ms), t.fn()); };
	try {
		const w = halted();
		Object.assign(globalThis, { setTimeout: (fn: () => void, ms: number) => (timers.set(++n, { fn, ms }), n), clearTimeout: (id: number) => void timers.delete(id) });
		Date.now = () => at;
		w.update(u), w.update(u);
		assert.deepEqual([w.cards().length, timers.size], [0, 1]);
		fire();
		assert.deepEqual([w.cards().length, timers.size], [1, 1]);
		const go = w.button(m.ade_why_go());
		fire();
		assert.ok(w.cards()[0]!.textContent.includes(m.ade_minutes({ n: "6" })));
		assert.equal(w.button(m.ade_why_go()), go, "a minute that passes changes the words alone");
	} finally {
		Object.assign(globalThis, { setTimeout: was[0], clearTimeout: was[1] });
		Date.now = was[2];
	}
});

test("the card waits for sb's own reminder as the list does, and comes the moment that is over", () => {
	const timers = new Map<number, { fn(): void; ms: number }>(), was = [globalThis.setTimeout, globalThis.clearTimeout, Date.now] as const;
	let at = Date.now(), n = 0;
	const u = halt("h14", 7), over = at + 80_000;
	Object.assign(u.rest!, { end: at - 7 * 60_000 - 5000, nudgeUntil: over });
	try {
		const w = halted();
		Object.assign(globalThis, { setTimeout: (fn: () => void, ms: number) => (timers.set(++n, { fn, ms }), n), clearTimeout: (id: number) => void timers.delete(id) });
		Date.now = () => at;
		w.update(u);
		assert.equal(w.cards().length, 0);
		for (let i = 0; i < 3 && !w.cards().length; i++) for (const [id, t] of [...timers]) (timers.delete(id), (at += t.ms), t.fn());
		assert.deepEqual([w.cards().length, at], [1, over]);
	} finally {
		Object.assign(globalThis, { setTimeout: was[0], clearTimeout: was[1] });
		Date.now = was[2];
	}
});

test("what the end of the log tells the view: the newest answer, and that a compaction came after it", () => {
	const w = log([says("a", "x")]);
	assert.deepEqual([w.chat.last().answer?.id, w.chat.last().compacted], ["a", false]);
	w.chat.apply({ key: "a1", items: [{ id: "z", kind: "divider", type: "compaction", text: "s" }] });
	assert.deepEqual([w.chat.last().answer?.id, w.chat.last().compacted], ["a", true]);
});

test("T6: one error takes one press, however often its card is drawn again or comes back; one that nobody can say went says so and offers no second", async () => {
	mode("ade");
	const w = ended(), fault = says("t6", "", { stop: "error", error: "529 overloaded" }), retry = (x = w) => x.buttons().find((b) => b.textContent === m.ade_retry());
	w.update({ fault });
	retry()!.click();
	await settle();
	for (const ready of [false, true]) w.update({ fault, ready });
	assert.equal(retry()!.disabled, true, "a redraw makes no second send possible");
	const back = ended();
	back.update({ fault });
	assert.equal(retry(back)!.disabled, true, "nor does another agent's page in between");
	w.answers("unsure");
	const lost = { ...fault, id: "t6b" };
	w.update({ fault: lost });
	retry()!.click();
	await settle();
	assert.deepEqual([w.sent, retry(), w.cls("ade-error")[0]!.textContent.includes(m.unsure())], [["retry", "retry"], undefined, true]);
	w.update({ fault: lost, ready: false }), w.update({ fault: lost });
	assert.equal(retry(), undefined);
});

test("T2: a half-typed reply stays with its wait when the agent goes on in another session and when he comes back from another agent; it goes with the wait", () => {
	mode("ade");
	const unit = (key: string, more = {}) => ({ id: key, key, name: "main", role: "main", mark: "idle", subs: [], ...more }), at = (...units: object[]) => ({ bases: [{ ...net(wait("W7", "r1")).bases[0]!, mark: "idle", outposts: [], tabs: [{ id: "t", label: "t", units }] }] }) as unknown as Net;
	const reply = (x: ReturnType<typeof ended>) => x.cls("wait-box")[0]!, first = ended(), before = at(unit("r1"));
	learn(before);
	first.update({ net: before, key: "r1" });
	first.cls("wait-card")[0]!.find((el) => el.dataset.act === "reply")[0]!.click();
	reply(first).type("the second one, bec");
	first.update({ net: before, key: "other" });
	assert.equal(first.cls("wait-card").length, 0, "another agent's page does not show it");
	first.update({ net: before, key: "r1" });
	assert.equal(reply(first).value, "the second one, bec");
	const after = at(unit("r2", { agent: "r1", step: 1, from: "r1" })), next = ended();
	learn(after);
	next.update({ net: after, key: "r2" });
	assert.deepEqual([reply(next).value, reply(next).hidden, next.cls("wait-card").length], ["the second one, bec", false, 1]);
	next.update({ net: net(), key: "r2" });
	next.update({ net: after, key: "r2" });
	assert.equal(reply(next).value, "", "the tower was done with it");
	next.update({ net: net() });
});

test("RR-F003: a half-typed reply outlives a snapshot without its tower", () => {
	mode("ade");
	const w = ended(), held = net(wait("W8", "g1")), gone = { bases: [{ ...held.bases[0]!, tower: null }] } as unknown as Net, reply = () => w.cls("wait-box")[0]!;
	w.update({ net: held, key: "g1" });
	w.cls("wait-card")[0]!.find((el) => el.dataset.act === "reply")[0]!.click();
	reply().type("the first, bec");
	for (const away of [gone, { bases: [] } as unknown as Net]) {
		w.update({ net: away, key: "g1" });
		assert.equal(w.cls("wait-card").length, 0);
		w.update({ net: held, key: "g1" });
		assert.equal(reply().value, "the first, bec");
	}
	w.update({ net: net(), key: "g1" });
	w.update({ net: held, key: "g1" });
	assert.equal(reply().value, "", "its tower was there and no longer had the wait");
	w.update({ net: net() });
});

test("T4: when one call of several gets its result, the rows he opened stay open with their diff unfolded, and the ones he closed stay closed, in every mode", () => {
	for (const name of ["ade", "dashboard"] as const) {
		mode(name);
		const diff = Array.from({ length: DIFF_LINES + 5 }, (_, i) => `+${i + 1} x`).join("\n");
		const many = { ...call("1", "edit", "a"), tools: ["1", "2", "3", "4"].map((n) => ({ id: `c-${n}`, name: n === "1" ? "edit" : "bash", summary: n })) };
		const w = log([many, result("1", { diff, edits: [DIFF_LINES + 5, 0] }), result("2", { isError: true })]), row = (n: string) => w.rows()[Number(n) - 1]!, open = () => ["1", "2", "3", "4"].map((n) => row(n).hasAttribute("open"));
		w.open(row("1"));
		w.cls("ade-more")[0]?.click();
		row("2").removeAttribute("open");
		w.open(row("3"));
		w.chat.apply({ key: "a1", items: [result("4")] });
		assert.deepEqual([open(), w.cls("dl").length], [[true, false, true, false], name === "ade" ? DIFF_LINES + 5 : 0], name);
		w.chat.apply({ key: "a1", items: [result("3", { text: "came late" })] });
		assert.deepEqual([open(), row("3").textContent.includes("came late"), w.rows().length], [[true, false, true, false], true, 4], `${name}: the row that got its result too`);
	}
	for (const name of ["ade", "dashboard"] as const) {
		mode(name);
		const fails = log([call("9", "bash", "x")]);
		fails.chat.apply({ key: "a1", items: [result("9", { isError: true })] });
		assert.equal(fails.rows()[0]!.hasAttribute("open"), false, `${name}: one he did not touch stays shut when it fails`);
	}
});

const sheet = (name: string) => readFileSync(new URL(`../gui/${name}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const talk = sheet("adetalk.css"), [wide, phone] = [talk.slice(0, talk.indexOf("@media (max-width: 640px)")), talk.slice(talk.indexOf("@media (max-width: 640px)"))];

test("no sheet of ADE's page names a pseudo-element inside :is(), :where(), :not() or :has(), where a browser drops it: the mark of a question was lost so", () => {
	for (const name of ["style.css", "ade.css", "adetalk.css"]) assert.doesNotMatch(sheet(name), /:(is|where|not|has)\((?:[^(){}]|\([^(){}]*\))*::/, name);
	assert.match(wide, /\.ade-tag, \.wait-card \.wc-tag \{ color: var\(--amber\); font: 600 12px/);
});

test("one focus ring in the message box: the row has it, and on a phone the box, which alone has the border there", () => {
	const plain = /\.composer textarea, \.composer textarea:is\(:focus, :focus-visible\) \{[^}]*outline: 0/;
	assert.match(wide, plain);
	assert.match(wide, /\.cmp-row:has\(textarea:focus-visible\) \{ outline: 2px solid/);
	assert.match(phone, /\.cmp-row:has\(textarea:focus-visible\) \{ outline: 0; \}/);
	assert.match(phone, /\.composer textarea:focus-visible \{ outline: 2px solid/);
});

test("the cards at the end are as wide as the column, and nothing cuts the focus ring of an answer", () => {
	assert.match(wide, /:is\(\.ade-tail > \.ade-ask, \.ade-tail \.wait-card, \.ade-error\) \{[^}]*margin: 0;/);
	assert.match(wide, /\.ade-ask > \.ask-root > \.ask \{[^}]*overflow: visible;/);
});

test("on a phone the conversation starts 16 px in, as the bars and the box do; a card's mark stays on one line", () => {
	assert.match(phone, /\.chat-scroll \{ padding-inline: 16px; \}/);
	assert.match(wide, /\.wait-card \.wc-tag \{ flex: none; white-space: nowrap; \}/);
});

test("P3-7: a card he has answered is quiet: neither its mark nor its border says that it waits for him", () => {
	assert.match(wide, /\.ade-tail > \.ade-ask:has\(\.ask\[data-over\]\) \{ border-color: var\(--line\); \} \.ade-ask:has\(\.ask\[data-over\]\) > \.ade-asked \{ display: none; \}/);
	assert.match(wide, /\.ade-tail \.wait-card\[data-pressed="true"\] \.wc-tag \{ display: none; \}/);
});

test("on a phone the message box stops at six lines, or at 40 % of what the keyboard leaves, on both ways the box grows", () => {
	assert.match(phone, /\.composer textarea, \.composer textarea:is\(:focus, :focus-visible\) \{[^}]*max-height: min\(calc\(6lh \+ 24px\), calc\(var\(--vvh, 100dvh\) \* 0\.4\)\)/);
	assert.doesNotMatch(phone, /@supports/, "one rule for a box that sizes itself and one that composer.ts grows");
});

test("on a phone with the keyboard open the log gives way to the box, and while he types the todo list and the monitors fold, but for one he is on; what he has queued stays, a line each", () => {
	const at = phone.indexOf('[data-mode="ade"][data-kbd] .comms-in {');
	assert.ok(at >= 0, "the phone block has the keyboard's rules");
	const kbd = phone.slice(at, phone.indexOf("\n\t}", at));
	assert.match(kbd, /> \.chat-root \{ min-height: 0; \}/, "no six lines kept for the log: +, / and Send stay in view");
	assert.match(kbd, /> \.tower-notes \{ flex: 0 1 auto; min-height: 0; overflow-y: auto; \}/);
	assert.match(kbd, /&:has\(\.composer:focus-within\) > :is\(\.todos, \.monitors\):not\(:focus-within, :active\) \{ display: none; \}/);
	assert.match(kbd, /> \.queue-list \{ max-height: 92px; \} \.queue-list p > span \{ -webkit-line-clamp: 1; \}/);
});

/** A selector's weight as (ids, classes + attributes + pseudo-classes), an `:is()` or `:not()` as its heaviest member. */
function weigh(selector: string): number {
	let rest = selector, inner = 0;
	for (let hit: RegExpExecArray | null; (hit = /:(?:is|not|has)\(((?:[^()]|\([^()]*\))*)\)/.exec(rest)); ) {
		inner += Math.max(...split(hit[1]!, ",").map((s) => weigh(s.trim())));
		rest = rest.slice(0, hit.index) + rest.slice(hit.index + hit[0].length);
	}
	return inner + (rest.match(/#[\w-]+/g)?.length ?? 0) * 100 + (rest.replace(/::[\w-]+/g, "").match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g)?.length ?? 0);
}
/** The min-height a phone gives the question card's control of class `cls`: adetalk.css's rules in source order, a nested selector under its parent, the heaviest first and the later among equals. */
function phoneHeight(cls: string): string | undefined {
	let best: { w: number; value: string } | undefined;
	const walk = (text: string, parent: string) => {
		for (const { prelude, body } of sheetRules(text)) {
			if (body === undefined) continue;
			if (prelude.startsWith("@")) {
				if (/^@(layer|media all$|media \(max-width: 640px\))/.test(prelude)) walk(body, parent);
				continue;
			}
			const own = split(prelude, ",").map((s) => (parent ? `${parent} ${s.trim()}` : s.trim()));
			// A nested block's own declarations stand before its first nested rule.
			const flat = body.replace(/[^;{}]*\{(?:[^{}]|\{[^{}]*\})*\}/g, ""), value = /(?:^|[;\s])min-height:\s*([^;]+)/.exec(flat)?.[1]?.trim();
			for (const sel of own) {
				const last = sel.split(/[\s>]+(?![^(]*\))/).pop()!;
				if (value && new RegExp(`\\.${cls}(?![\\w-])`).test(last) && (!best || weigh(sel) >= best.w)) best = { w: weigh(sel), value };
			}
			walk(body, own.length === 1 ? own[0]! : `:is(${own.join(", ")})`);
		}
	};
	walk(talk, "");
	return best?.value;
}

test("on a phone Send answer, Copy command and Cancel in the question card are 48 px high after the cascade, not only in the phone block, and Send is the wide one", () => {
	assert.match(phone, /\.ade-tail \.ask-acts \{ display: flex; flex-wrap: wrap; gap: 8px; \}/);
	assert.match(phone, /\.ade-tail \.ask-acts \.ask-send \{ order: 2; flex: 1 1 200px;/);
	for (const cls of ["ask-send", "ask-cancel"]) assert.equal(phoneHeight(cls), "48px", cls);
	assert.equal(phoneHeight("cmp-link"), "48px", "Copy command, in the row of Send");
});
