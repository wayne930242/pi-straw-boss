import assert from "node:assert/strict";
import { test } from "node:test";
import type { Item } from "../src/items.ts";
import type { BossWait, Net } from "../src/net.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";

// The conversation in ADE (gui/adetalk.ts, adetail.ts, adeerror.ts, adelimits.ts; docs/specs/2026-12-24-ade.md, section 4): a tool call is a line that opens, an edit opens on its own diff, long answers and diffs fold, the cards at the end, and what the other modes keep.

sessionGlobals();
const root = new El("html"), mode = (name: "ade" | "dashboard") => void (root.dataset.mode = name);
Object.assign(page, { documentElement: root, createTextNode: (text: string) => String(text), createDocumentFragment: () => new El("#fragment") });
const { mountChat } = await import("../gui/chat.ts");
const { linesOf } = await import("../gui/adetalk.ts");
const { mountTail, raisedBy } = await import("../gui/adetail.ts");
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

test("a tool call is one line: what it did, on what, and how it ended; a failed one is open", () => {
	mode("ade");
	const w = log([call("1", "bash", "npm test"), result("1"), call("2", "read", "src/a.ts"), call("3", "bash", "npm run x"), result("3", { isError: true }), call("4", "web_search", "pi"), result("4", { at: later(90_000) })]);
	const line = (row: El) => row.kids.filter((k): k is El => k instanceof El && k.tag === "summary")[0]!.children.map((k) => k.textContent);
	assert.deepEqual(w.rows().map(line), [
		[m.ade_run(), "npm test", `${m.ade_done()} · ${m.ade_seconds({ n: "4.2" })}`],
		[m.ade_read(), "src/a.ts", m.ade_running()],
		[m.ade_run(), "npm run x", `${m.ade_failed()} · ${m.ade_seconds({ n: "4.2" })}`],
		["web_search", "pi", `${m.ade_done()} · ${m.ade_minutes({ n: "2" })}`],
	]);
	assert.deepEqual(w.rows().map((r) => r.hasAttribute("open")), [false, false, true, false]);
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
	let went = true;
	column.append(ask, home);
	const tail = mountTail({ chat: w.chat, ask: ask as never, home: home as never, post: () => async () => ({ ok: true, status: 200, body: {} }), retry: async () => (sent.push("retry"), went), terminal: () => void sent.push("terminal") });
	const update = (more = {}) => tail.update({ net: undefined, key: "a1", live: true, ready: true, control: true, ...more }), buttons = () => w.cls("ade-error").flatMap((e) => e.find((el) => el.tag === "button"));
	return { ...w, ask, column, sent, update, buttons, refuse: () => (went = false) };
}

test("in ADE the question panel stands at the end of the log, elsewhere above the composer", () => {
	mode("dashboard");
	const w = ended();
	w.update();
	assert.equal(w.ask.parent, w.column);
	mode("ade");
	w.update();
	assert.ok(w.ask.parent!.classes.has("ade-tail") && (w.chat.log as unknown as El).contains(w.ask));
	mode("dashboard");
	w.update({ net: net(wait("W1", "a1")) });
	assert.deepEqual([w.column.children[0], w.cls("ade-tail").length], [w.ask, 0]);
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
	w.refuse();
	w.update({ fault });
	w.buttons()[0]!.click();
	await settle();
	assert.equal(w.buttons()[0]!.disabled, false);
	w.update();
	assert.equal(w.cls("ade-error").length, 0);
});

test("what the end of the log tells the view: the newest answer, and that a compaction came after it", () => {
	const w = log([says("a", "x")]);
	assert.deepEqual([w.chat.last().answer?.id, w.chat.last().compacted], ["a", false]);
	w.chat.apply({ key: "a1", items: [{ id: "z", kind: "divider", type: "compaction", text: "s" }] });
	assert.deepEqual([w.chat.last().answer?.id, w.chat.last().compacted], ["a", true]);
});
