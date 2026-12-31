import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { NO_PAGES } from "./ade-pages.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { fakeHistory, rest } from "./fake-history.ts";
import type { NeedAnswer, NeedCardView, NeedResult } from "../src/contracts/need.ts";
import type { Net } from "../src/contracts/snapshot.ts";
import { MAX_BODY } from "../src/control.ts";
import { REPLY_BYTES } from "../src/owners.ts";
import { mountAde } from "../gui/ade.ts";
import { popped } from "../gui/backstack.ts";
import { demoCards, needFromUrl, needServer, type NeedState, type Reply } from "../gui/demo-need.ts";
import { needDoor } from "../gui/need.ts";
import { BYTES, change, draftOf, requestsOf, reread } from "../gui/needkept.ts";
import { m } from "../gui/paraglide/messages.js";
import type { Route } from "../gui/router.ts";

// 留到早上 (gui/need.ts, needcard.ts, needkept.ts): its line in ADE's list, the page it opens, and what leaves it, over the demo's server (gui/demo-need.ts). docs/specs/2026-12-25-auto-alert.md, On the page and the phone. The server's own part: tests/need-page-api.test.ts.
sessionGlobals();
const kept = new Map<string, string>(), START = new Date(2026, 11, 31, 7, 20).getTime(), at = { now: START };
Object.assign(globalThis, {
	sessionStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
	getSelection: () => null,
});
const root = new El("html");
Object.assign(page, { documentElement: root });
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise<void>((r) => setImmediate(r)); };
type Width = "wide" | "compact" | "phone";
interface Call { path: string; body?: { answers: NeedAnswer[] } }
const PROD = "need-41", BACKUP = "need-42", BUTTON = "need-43", TRIAL = "need-44", PICTURES = "need-45";
const hiddenIn = (el: El) => { for (let x: El | undefined = el; x; x = x.parent) if (x.hidden || x.hasAttribute("hidden")) return true; return false; };
test.beforeEach(() => { at.now = START; kept.clear(); reread(); });

/** ADE with the page's own loader. `reply` stands before the demo's server: what it answers goes out in its place, `null` never comes. */
async function world(t: TestContext, { state = "seven", width = "wide", open = true }: { state?: NeedState; width?: Width; open?: boolean } = {}) {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	root.dataset.mode = "ade";
	const turned = new Set<() => void>(), w = { width }, listeners = { addEventListener: (_: string, f: () => void) => turned.add(f), removeEventListener: (_: string, f: () => void) => turned.delete(f) };
	Object.assign(globalThis, { matchMedia: (q: string) => ({ get matches() { return w.width === "phone" ? /max-width/.test(q) : w.width === "compact" && /839px/.test(q); }, ...listeners }) });
	const shell = new El("div"), stage = Object.assign(new El("div"), { id: "stage" }), calls: Call[] = [], store = new Map<string, string>();
	page.body.replaceChildren(shell);
	page.focused = undefined;
	shell.append(stage);
	const unit = { id: "billing", key: "billing", control: true, name: "billing", role: "main", mark: "idle", subs: [] } as never;
	const net: Net = { bases: [{ id: "harbor", label: "Harbor API", mark: "idle", tower: null, tabs: [{ id: "t", label: "t", units: [unit] }], outposts: [], outside: [] }] };
	const count = () => { const c = server.count(); c ? (net.need = c) : delete net.need; };
	const server = needServer(state, () => at.now, () => count());
	count();
	const it = { reply: undefined as ((c: Call) => Reply | null | undefined) | undefined, /** As `reply`, once it comes. */ hold: undefined as ((c: Call) => Promise<Reply | null> | undefined) | undefined, route: { view: "agent", agent: "billing" } as Route, loads: 0, broken: false };
	const ask = async (path: string, body?: Record<string, unknown>) => {
		const call = { path, ...(body && { body: structuredClone(body) as unknown as Call["body"] }) } as Call;
		calls.push(call);
		const said = it.reply?.(call), own = said === undefined && it.hold ? await it.hold(call) : said, got = own === undefined ? server.answer(path, body) : (own ?? undefined);
		if (!got) throw new TypeError("no answer");
		return { ok: got.status < 400, ...got };
	};
	const ade = mountAde({
		...NO_PAGES, shell: shell as never, store: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) }, go: (r) => ((it.route = r), draw()),
		embed: async () => () => {}, info: { open: () => false, close() {} }, now: () => at.now, loadNeed: async () => (it.loads++, it.broken && assert.fail("no such chunk"), (deps) => needDoor({ ...deps, now: () => at.now, ask })),
	});
	const draw = (on = true) => ade.draw(on, net, it.route, { view: "session", ws: "harbor", key: "billing" });
	draw();
	await tick();
	t.after(() => draw(false));
	const all = (s: string) => page.body.querySelectorAll(s), part = (s: string) => { const el = page.body.querySelector(s); assert.ok(el, `Missing ${s}`); return el; };
	const texts = (s: string) => all(s).map((x) => x.textContent), text = (s: string) => part(s).textContent;
	const shown = () => all("button").filter((b) => b.closest(".nd-page") && !hiddenIn(b) && !(w.width === "wide" && b.closest(".ru-foot")));
	const buttons = () => shown().map((b) => b.textContent);
	const at_ = (words: string) => { const b = shown().find((x) => x.textContent === words || x.getAttribute("aria-label") === words); assert.ok(b, `no button «${words}» among ${buttons().join(" | ")}`); return b; };
	/** `now`: at once, as the second press of a double one. */
	const press = async (words: string, now = false) => {
		const b = at_(words);
		if (!now) at.now += 1100; // he reads what stands there before he presses it
		b.focus();
		b.click();
		await tick();
	};
	const row = (id: string) => part(`[data-need="${id}"]`), read = async (id: string) => { row(id).click(); await tick(); };
	const pick = (focus: string, now = false) => { if (!now) at.now += 600; const input = part(`[data-focus="${focus}"]`) as El & { checked?: boolean }; input.checked = true; input.bubble("change"); };
	const opened = async () => { part(".nd-line").click(); await tick(); };
	if (open) await opened();
	return {
		it, ade, net, shell, server, calls, draw, all, part, texts, text, buttons, button: at_, press, row, read, opened, pick,
		sent: () => calls.filter((c) => c.body), card: (id: string) => server.view.cards.find((c) => c.id === id)!,
		type: (box: "text" | "note", words: string) => part(`[data-focus="${box}"]`).type(words),
		/** He opens a card, chooses, and goes back to the list where that is another level. */
		mark: async (id: string, choice: string) => { await read(id); pick(choice); if (w.width === "phone") await press(m.ru_all()); },
		later: async (ms: number) => { at.now += ms; t.mock.timers.tick(ms); await tick(); },
		turn: (to: Width) => { w.width = to; for (const f of [...turned]) f(); },
	};
}
type World = Awaited<ReturnType<typeof world>>;
const checked = (w: World) => w.all('input[type="radio"]').filter((x) => (x as El & { checked?: boolean }).checked).map((x) => x.dataset.focus);
const see = (n: number) => m.nd_see({ n }), send = (n: number) => m.nd_send({ n });
/** From the marked cards to the server, by the two presses it takes. */
const sendAll = async (w: World, n: number) => { await w.press(see(n)); await w.press(send(n)); };

// ---------- the line ----------
test("no card, no line, and nothing of its page is loaded; it comes with the first card and goes with the last", async (t) => {
	const w = await world(t, { state: "none", open: false });
	assert.deepEqual([w.all(".nd-line").length, w.it.loads], [0, 0]);
	w.net.need = { open: 1, oldest: START };
	w.draw();
	await tick();
	assert.equal(w.text(".nd-line"), `${m.nd_title()}1`);
	delete w.net.need;
	w.draw();
	assert.equal(w.all(".nd-line").length, 0);
	w.net.need = { open: 2, oldest: START };
	w.draw();
	assert.deepEqual([w.text(".nd-line"), w.it.loads], [`${m.nd_title()}2`, 1]);
});
test("it stands last under 要你處理 and is in neither its number nor the phone's; while a round collects it stands first, by another name", async (t) => {
	const w = await world(t, { open: false }), box = () => w.part(".ade-needs").children;
	assert.equal(box().at(-1), w.part(".nd-line"));
	assert.equal(w.text(".ade-needs-count"), "0");
	assert.ok(w.part(".ade-need-count").hidden);
	assert.equal(w.part(".nd-line").getAttribute("aria-label"), `${m.nd_title()} · ${m.nd_n({ n: 7 })}`);
	w.net.need = { ...w.net.need!, round: "collecting" };
	w.draw();
	assert.deepEqual([box()[0]!.className, box()[1]], ["ade-needs-head", w.part(".nd-line")]);
	assert.equal(w.text(".nd-line"), `${m.nd_first()}7`);
	w.net.need = { ...w.net.need!, round: "night" };
	w.draw();
	assert.equal(w.text(".nd-line"), `${m.nd_title()}7`);
	assert.equal(box().at(-1), w.part(".nd-line"));
});
test("a chunk that did not load is asked for again with the next snapshot", async (t) => {
	const w = await world(t, { state: "none", open: false });
	w.it.broken = true;
	w.net.need = { open: 1, oldest: START };
	w.draw();
	w.draw();
	await tick();
	assert.deepEqual([w.it.loads, w.all(".nd-line").length], [1, 0], "once, however many snapshots come meanwhile");
	w.it.broken = false;
	w.draw();
	await tick();
	assert.deepEqual([w.it.loads, w.all(".nd-line").length], [2, 1]);
});

// ---------- the list and the card ----------
test("the list has the cards by project, each with its number and what it touches in words", async (t) => {
	const w = await world(t);
	assert.deepEqual(w.texts(".ru-list h3 span"), ["Harbor API", "Web Shop", "Canal Site"]);
	assert.deepEqual(w.texts(".ru-list h3 small"), ["2", "3", "2"]);
	assert.equal(w.all(".ru-list [data-need]").length, 7);
	const touches = w.row(TRIAL).querySelectorAll(".nd-touch");
	assert.deepEqual(touches.map((x) => x.textContent), [m.nd_access(), m.nd_outside(), m.nd_undo_no()]);
	assert.ok(touches.every((x) => x.querySelector(".ade-ico")), "each with an icon");
	assert.equal(w.part(".nd-page").getAttribute("aria-label"), m.nd_title());
});
test("a card shows its question, the options with the recommended one first and marked, his own words, then why, what it touches, where, how to undo it, what stops, and who asks", async (t) => {
	const w = await world(t), c = w.card(PROD);
	await w.read(PROD);
	assert.equal(w.text(".ru-read h2"), c.question);
	assert.deepEqual(w.texts(".ru-pick span"), [c.options[1], c.options[0], c.options[2], m.nd_own()]);
	assert.deepEqual(w.all(".ru-pick").map((x) => x.querySelector("small")?.textContent ?? ""), [m.nd_best({ because: c.because }), "", "", ""]);
	assert.deepEqual(w.all('.ru-pick input[type="radio"]').map((x) => x.dataset.focus), ["pick:1", "pick:0", "pick:2", "pick:own"], "a press answers with the asker's own number of the option");
	assert.deepEqual(w.texts(".ru-read dt"), [m.nd_why(), m.nd_touch(), m.nd_where(), m.nd_undo(), m.nd_without(), m.nd_who()]);
	const dd = w.texts(".ru-read dd");
	assert.deepEqual(dd.slice(0, 5), [c.why, m.nd_production() + m.nd_money(), m.nd_elsewhere(), c.undo as string, c.without]);
	assert.match(dd[5]!, /^Harbor API · payments-main/);
	await w.read(BACKUP);
	assert.equal(w.texts(".ru-read dd")[3], m.nd_undo_no());
});
test("what the server sends goes in as text", async (t) => {
	const w = await world(t, { open: false }), evil = "<img src=x onerror=alert(1)>";
	Object.assign(w.card(PROD), { question: evil, options: [evil, "b"], recommend: 0, because: evil, why: evil, undo: evil, without: evil, asker: evil });
	await w.opened();
	assert.equal(w.text(".ru-read h2"), evil);
	assert.equal(w.all("img").length, 0);
});

// ---------- the first guard: opened, then marked ----------
test("nothing is marked for him, and a card can be marked only on its own page: the list has no choice in it and nothing to answer them all with", async (t) => {
	const w = await world(t, { width: "phone" });
	assert.equal(w.all(".nd-page input").length, 0);
	assert.deepEqual(w.buttons().filter((b) => !w.texts("[data-need]").includes(b)), ["×"]);
	await w.read(PROD);
	assert.deepEqual(checked(w), [], "the recommended one is marked as such, and not chosen");
	assert.equal(w.all('.nd-page input[type="radio"]').length, 4, "the choices of this card alone");
	await w.press(m.ru_all());
	assert.equal(w.all(".nd-page input").length, 0);
	assert.equal(w.sent().length, 0);
});
test("the second press of a double one on a row chooses nothing on the card that comes up under it", async (t) => {
	const w = await world(t, { width: "phone" });
	await w.read(PROD);
	w.pick("pick:1", true);
	assert.deepEqual(checked(w), []);
	assert.equal(draftOf(w.card(PROD)).pick, undefined);
	w.pick("pick:1");
	assert.deepEqual(checked(w), ["pick:1"]);
});
test("a scroll or a swipe over the list and over a card marks and sends nothing", async (t) => {
	const w = await world(t, { width: "phone" });
	for (const s of [".ru-list", ".ru-read"]) for (const e of ["scroll", "pointerdown", "pointermove", "pointerup", "touchstart", "touchmove", "touchend"]) w.part(s).bubble(e, { clientX: 10, clientY: 10, pointerId: 1, touches: [], changedTouches: [] });
	at.now += 1000;
	await w.read(PROD);
	for (const e of ["scroll", "touchstart", "touchmove", "touchend"]) w.part(".ru-pick").bubble(e, { touches: [], changedTouches: [] });
	assert.deepEqual([checked(w), w.sent().length, kept.size], [[], 0, 0]);
});
test("a card he put no answer on is left out: it is counted as kept, and never sent", async (t) => {
	const w = await world(t);
	await w.mark(PROD, "pick:0");
	await w.read(BACKUP);
	await w.press(see(1));
	assert.ok(w.texts(".ru-read > .ru-dim").includes(m.nd_rest({ n: 6 })));
	await w.press(send(1));
	assert.deepEqual(w.sent().flatMap((c) => c.body!.answers.map((a) => a.id)), [PROD]);
});

// ---------- the second guard: one list, then he sends ----------
test("before anything goes he sees one list: how many of each kind, each question whole, and what he answers", async (t) => {
	const w = await world(t);
	await w.mark(PROD, "pick:0");
	await w.mark(BACKUP, "pick:0");
	await w.mark(BUTTON, "pick:1");
	await w.read(TRIAL);
	w.pick("pick:own");
	w.type("text", "Send them on Friday");
	await w.read(PICTURES);
	w.pick("pick:1");
	w.type("note", "Too dear");
	assert.equal(w.sent().length, 0);
	await w.press(see(5));
	assert.equal(w.sent().length, 0, "looking sends nothing");
	assert.equal(w.text(".ru-read h2"), m.nd_review({ n: 5 }));
	const n = (k: number) => m.nd_n({ n: k });
	assert.equal(w.all(".nd-kinds .ade-ico").length, 6, "each of the five kinds and what cannot be undone has its mark");
	assert.deepEqual(w.all(".nd-kinds > div").map((x) => x.children.map((y) => y.textContent)), [
		[m.nd_production(), n(1)], [m.nd_delete(), n(1)], [m.nd_access(), n(1)], [m.nd_money(), n(2)], [m.nd_outside(), n(1)], [m.nd_undo_no(), n(2)], [m.nd_plain(), n(1)],
	]);
	assert.deepEqual(w.texts(".ru-read .ru-means"), [PROD, BACKUP, BUTTON, TRIAL, PICTURES].map((id) => w.card(id).question));
	assert.deepEqual(w.texts(".nd-answer"), [w.card(PROD).options[0], w.card(BACKUP).options[0], w.card(BUTTON).options[1], "Send them on Friday", w.card(PICTURES).options[1], m.nd_with({ note: "Too dear" })]);
});
test("it goes once, by the press on that list, with the digest he was shown; that press takes no second of a double one", async (t) => {
	const w = await world(t), c = structuredClone(w.card(PROD));
	await w.mark(PROD, "pick:0");
	await w.press(see(1));
	await w.press(send(1), true);
	assert.equal(w.sent().length, 0, "at once it is the second press of the one before");
	await w.press(send(1));
	const { path, body } = w.sent()[0]!;
	assert.equal(path, "need/answer");
	assert.match(body!.answers[0]!.answerId, /^[A-Za-z0-9_-]{16,64}$/);
	assert.deepEqual(body, { answers: [{ id: PROD, digest: c.digest, answerId: body!.answers[0]!.answerId, replies: [{ choices: [0] }] }] });
	assert.equal(w.sent().length, 1);
});
test("from the list he can go back and change an answer, and what he sees again is what goes", async (t) => {
	const w = await world(t, { width: "phone" });
	await w.mark(PROD, "pick:0");
	await w.press(see(1));
	await w.press(m.nd_back(), false);
	assert.equal(w.part(".nd-page").dataset.level, "list");
	await w.mark(PROD, "pick:2");
	await w.press(see(1));
	assert.deepEqual(w.texts(".nd-answer"), [w.card(PROD).options[2]]);
	await w.press(send(1));
	assert.deepEqual(w.sent()[0]!.body!.answers[0]!.replies, [{ choices: [2] }]);
});
test("a card that ends or changes while he looks at the list takes him back: he looks again before it goes", async (t) => {
	const w = await world(t);
	await w.mark(PROD, "pick:0");
	await w.mark(BACKUP, "pick:0");
	await w.press(see(2));
	w.server.end(PROD, "terminal");
	await w.later(10_000);
	assert.equal(w.text('[role="alert"]'), m.nd_moved());
	assert.equal(w.sent().length, 0);
	await w.press(see(1));
	Object.assign(w.card(BACKUP), { digest: "another", question: "Another question?" });
	await w.later(10_000);
	assert.ok(!w.buttons().includes(send(1)), "the question he answered is not this one");
	await w.read(BACKUP);
	assert.deepEqual([w.text(".ru-read h2"), checked(w), w.text(".ru-said [role]")], ["Another question?", [], m.nd_changed()]);
	assert.equal(w.sent().length, 0);
});
test("the page has no way to take a card back: 先不回答 only takes his mark off, and no request says cancel", async (t) => {
	const w = await world(t);
	await w.mark(PROD, "pick:0");
	await w.press(m.nd_clear());
	assert.deepEqual([checked(w), w.sent().length, w.buttons().includes(see(1))], [[], 0, false]);
	await w.mark(BACKUP, "pick:1");
	await sendAll(w, 1);
	assert.doesNotMatch(JSON.stringify(w.sent()), /cancel|withdraw/);
	assert.ok(w.calls.every((c) => c.path === "need" || c.path === "need/answer"));
});

// ---------- what became of each ----------
test("each card says its own end: sent, answered in the terminal, reworded, refused for a secret, or unknown; and who was told", async (t) => {
	const w = await world(t), ids = [PROD, BACKUP, BUTTON, TRIAL, PICTURES];
	for (const id of ids) await w.mark(id, "pick:0");
	w.it.reply = (c) => c.body && { status: 200, body: { telling: ["payments-main"], results: [
		{ id: PROD, status: 200, outcome: "accepted", by: "gui" }, { id: BACKUP, status: 409, outcome: "closed", by: "terminal" }, { id: BUTTON, status: 409, outcome: "changed" },
		{ id: TRIAL, status: 400, outcome: "refused", code: "secret" }, { id: PICTURES, status: 404, outcome: "refused" },
	] satisfies NeedResult[] } };
	await sendAll(w, 5);
	assert.match(w.text(".ru-list > .ru-note"), new RegExp(`^${[m.nd_done({ n: 1 }), m.nd_told({ names: "payments-main" }), m.nd_left({ n: 4 })].join(" ").replace(/[.()]/g, "\\$&")}`));
	assert.equal(page.focused!.dataset.focus, "note", "he hears of it at once");
	const line = (id: string) => w.row(id).querySelector(".ru-line")!.textContent;
	assert.equal(line(PROD), `${m.nd_sent()} · ${w.card(PROD).options[0]}`);
	assert.deepEqual([BACKUP, BUTTON, TRIAL, PICTURES].map(line), [m.nd_by_terminal(), m.nd_changed(), m.nd_secret(), m.nd_gone()]);
	await w.read(BACKUP);
	assert.equal(w.all('.nd-page input[type="radio"]').length, 0, "nothing more can be said to it");
	assert.equal(w.text(".ru-said [role]"), m.nd_by_terminal());
});
for (const [by, words] of [["terminal", m.nd_by_terminal], ["gui", m.nd_by_page], ["phone", m.nd_by_phone], ["owner", m.nd_by_elsewhere]] as const) test(`one answered elsewhere (${by}) says where, and what he typed stays, also after he shut the page`, async (t) => {
	const w = await world(t);
	await w.read(PROD);
	w.pick("pick:own");
	w.type("text", "Only after the backup");
	w.server.end(PROD, by);
	await sendAll(w, 1);
	assert.equal(w.row(PROD).querySelector(".ru-line")!.textContent, words());
	await w.read(PROD);
	assert.deepEqual([w.texts(".ru-when"), w.texts(".ru-quote")], [[m.nd_kept()], ["Only after the backup"]]);
	await w.press(m.tb_back());
	await w.opened();
	assert.deepEqual(w.texts(".ru-list h3 span").at(-1), m.nd_past());
	await w.read(PROD);
	assert.deepEqual(w.texts(".ru-quote"), ["Only after the backup"]);
	await w.press(m.nd_drop());
	assert.equal(w.all(`[data-need="${PROD}"]`).length, 0);
	assert.equal(kept.size, 0);
});
test("an answer that never came claims nothing, stops what would go after it, and is sent again by the same id: never a second one", async (t) => {
	const w = await world(t, { state: "lost" });
	await w.mark(PROD, "pick:0");
	await sendAll(w, 1);
	assert.equal(w.text(".ru-list > .ru-note"), m.nd_unknown({ n: 1 }), "it says neither sent nor not sent");
	assert.equal(w.row(PROD).querySelector(".ru-line")!.textContent, m.nd_ended(), "the next read has the card no more: it did arrive, or someone else ended it");
	assert.ok(!w.buttons().includes(see(1)), "so there is nothing to send again");
	const id = w.sent()[0]!.body!.answers[0]!.answerId;
	assert.equal(draftOf(demoCards(START)[0]!).sent, id, "the page keeps the id, over a reload too");
	reread();
	assert.equal(draftOf(demoCards(START)[0]!).sent, id);
});
for (const status of [500, 503]) test(`a ${status} is no refusal: it may have arrived, and going again uses the same id`, async (t) => {
	const w = await world(t);
	await w.mark(PROD, "pick:0");
	w.it.reply = (c) => (c.body ? { status, body: {} } : undefined);
	await sendAll(w, 1);
	assert.match(w.row(PROD).textContent, new RegExp(m.nd_unsure()));
	assert.equal(w.text(".ru-list > .ru-note"), m.nd_unknown({ n: 1 }));
	w.it.reply = undefined;
	await sendAll(w, 1);
	const [a, b] = w.sent().map((c) => c.body!.answers[0]!.answerId);
	assert.equal(a, b);
	assert.match(w.row(PROD).textContent, new RegExp(m.nd_sent()));
	await w.mark(BACKUP, "pick:0");
	w.it.reply = (c) => (c.body ? { status, body: {} } : undefined);
	await sendAll(w, 1);
	await w.mark(BACKUP, "pick:1");
	w.it.reply = undefined;
	await sendAll(w, 1);
	assert.notEqual(w.sent()[2]!.body!.answers[0]!.answerId, w.sent()[3]!.body!.answers[0]!.answerId, "another answer has an id of its own");
});
test("ade-need-F003: when a request gets no reply those after it never go, and say so", async (t) => {
	const w = await world(t), long = "x".repeat(8000), wanted = [PROD, BACKUP, BUTTON, TRIAL, PICTURES, "need-46", "need-47"];
	for (const id of wanted) { await w.read(id); w.pick("pick:own"); w.type("text", long); }
	w.it.reply = (c) => (c.body ? null : undefined);
	await sendAll(w, wanted.length);
	assert.equal(w.sent().length, 1, "the rest is not tried");
	const went = w.sent()[0]!.body!.answers.map((a) => a.id), stayed = wanted.filter((id) => !went.includes(id));
	assert.ok(went.length && stayed.length);
	assert.equal(w.text(".ru-list > .ru-note"), `${m.nd_unknown({ n: went.length })} ${m.nd_left({ n: stayed.length })}`);
	for (const id of went) assert.match(w.row(id).textContent, new RegExp(m.nd_unsure()));
	for (const id of stayed) assert.match(w.row(id).textContent, new RegExp(m.nd_refused()));
	for (const id of [went[0]!, stayed[0]!]) w.server.end(id, "terminal");
	await w.later(10_000);
	const line = (id: string) => w.row(id).querySelector(".ru-line")!.textContent;
	assert.deepEqual([line(went[0]!), line(stayed[0]!)], [m.nd_ended(), m.nd_gone()], "one that never left the page did not end it");
});
test("ade-need-F004: he left while it was on its way: the next page tells what became of it, once", async (t) => {
	const w = await world(t, { state: "refused", width: "phone" });
	await w.mark(PROD, "pick:0");
	await w.press(see(1));
	at.now += 1100;
	w.button(send(1)).click();
	w.button(m.close()).click();
	await tick();
	assert.equal(w.all(".nd-page").length, 0);
	await w.opened();
	assert.match(w.row(PROD).textContent, new RegExp(m.nd_refused()));
	await w.press(m.close());
	await w.opened();
	assert.doesNotMatch(w.row(PROD).textContent, new RegExp(m.nd_refused()));
});
test("ade-need-F005: opened again before the reply, the page waits for it, takes no press meanwhile, and tells it; a reply that never comes ends in 45 seconds", async (t) => {
	const w = await world(t, { width: "phone" });
	const go = async () => { await w.press(see(1)); at.now += 1100; w.button(send(1)).click(); w.button(m.close()).click(); };
	await w.mark(PROD, "pick:0");
	let come: (r: Reply | null) => void = () => {};
	w.it.hold = (c) => (c.body ? new Promise((r) => (come = r)) : undefined);
	await go();
	await w.opened();
	assert.equal(w.button(m.nd_sending()).getAttribute("aria-disabled"), "true");
	await w.read(PROD);
	assert.equal(w.all(".ru-form").length, 0, "no card opens, so no choice changes under an answer that is on its way");
	come({ status: 200, body: { results: [{ id: PROD, status: 400, outcome: "refused", code: "secret", at: at.now }] } });
	await tick();
	assert.match(w.row(PROD).textContent, new RegExp(m.nd_secret()));
	await w.read(PROD);
	w.pick("pick:1");
	assert.equal(w.text(".ru-said"), "", "his correction takes the word of it away");
	await w.press(m.ru_all());
	await go();
	await w.opened();
	await w.later(45_000);
	assert.match(w.row(PROD).textContent, new RegExp(m.nd_unsure()));
	w.it.hold = undefined;
	await sendAll(w, 1);
	assert.match(w.row(PROD).textContent, new RegExp(m.nd_sent()));
	await w.mark(BACKUP, "pick:1");
	let sent: (r: Reply | null) => void = () => {};
	w.it.hold = (c) => (c.body ? new Promise((r) => (sent = r)) : undefined);
	await go();
	await w.opened();
	sent({ status: 200, body: { results: [{ id: BACKUP, status: 200, outcome: "accepted", at: at.now }] } });
	await tick();
	assert.doesNotMatch(w.row(BACKUP).textContent, /undefined/);
	assert.match(w.row(BACKUP).textContent, new RegExp(m.nd_sent()));
});
test("ade-need-F006: on a wide window, too, a card has no choices and no box while an answer to it is on its way from the page before", async (t) => {
	const w = await world(t);
	let come: (r: Reply | null) => void = () => {};
	w.it.hold = (c) => (c.body ? new Promise((r) => (come = r)) : undefined);
	await w.read(PROD);
	w.pick("pick:own");
	w.type("text", "Tomorrow at nine");
	await w.press(see(1));
	at.now += 1100;
	w.button(send(1)).click();
	w.part("a[data-route]").bubble("click"); // an agent in the list beside it
	assert.equal(w.all(".nd-page").length, 0);
	await w.opened();
	assert.deepEqual([w.texts(".ru-read h2"), w.all(".nd-page textarea").length], [[w.card(PROD).question], 0]);
	come({ status: 503, body: {} });
	await tick();
	assert.ok(w.all(".nd-page textarea").length > 0);
	assert.equal(draftOf(demoCards(START)[0]!).text, "Tomorrow at nine");
});
test("ade-need-F007: a reply this page cannot read leaves the answer unknown and nothing locked, also on a page that waited for it", async (t) => {
	const w = await world(t, { width: "phone" });
	let come: (r: Reply | null) => void = () => {};
	w.it.hold = (c) => (c.body ? new Promise((r) => (come = r)) : undefined);
	await w.mark(PROD, "pick:0");
	await w.press(see(1));
	at.now += 1100;
	w.button(send(1)).click();
	w.button(m.close()).click();
	await w.opened();
	come({ status: 200, body: { results: [null] } });
	await tick();
	assert.match(w.row(PROD).textContent, new RegExp(m.nd_unsure()));
	assert.equal(w.button(see(1)).getAttribute("aria-disabled"), null);
});
test("a refusal of it all is told in words, with sb's reason small beneath, and the marks stay", async (t) => {
	const w = await world(t, { state: "refused" });
	await w.mark(PROD, "pick:0");
	await sendAll(w, 1);
	await w.read(PROD);
	assert.equal(w.text(".ru-said [role] p"), m.nd_refused());
	assert.equal(w.text(".ru-said [role] small"), `${m.ade_raw()} · asks.json: EACCES`);
	assert.deepEqual(checked(w), ["pick:0"]);
	w.server.end(PROD, "terminal");
	await w.later(10_000);
	assert.equal(w.row(PROD).querySelector(".ru-line")!.textContent, m.nd_gone(), "a refused answer did not arrive");
});
test("words that look like a secret go again only after he changed them", async (t) => {
	const w = await world(t);
	await w.read(PROD);
	w.pick("pick:own");
	w.type("text", "the key is hunter2");
	w.it.reply = (c) => c.body && { status: 200, body: { telling: [], results: [{ id: PROD, status: 400, outcome: "refused", code: "secret" }] } };
	await sendAll(w, 1);
	assert.ok(!w.buttons().includes(see(1)));
	await w.read(PROD);
	assert.equal(w.part('[data-focus="text"]').value, "the key is hunter2");
	w.type("text", "use the key we have");
	assert.ok(w.buttons().includes(see(1)));
});
test("while it is on its way nothing else can be pressed, and Back waits for the end", async (t) => {
	const w = await world(t);
	await w.mark(PROD, "pick:0");
	await w.press(see(1));
	at.now += 1100;
	w.button(send(1)).click();
	assert.equal(w.button(m.nd_sending()).getAttribute("aria-disabled"), "true");
	w.button(m.nd_sending()).click();
	assert.equal(w.ade.escape(), true);
	assert.equal(w.all(".nd-page").length, 1);
	await tick();
	assert.equal(w.sent().length, 1);
});

// ---------- what he typed ----------
test("what he chose and typed outlives a shut page, a new snapshot and a page loaded again", async (t) => {
	const w = await world(t);
	await w.read(PROD);
	w.pick("pick:0");
	w.type("note", "After ten");
	await w.read(TRIAL);
	w.pick("pick:own");
	w.type("text", "Ask me on Friday");
	w.net.need = { ...w.net.need!, open: 8 };
	w.draw();
	await tick();
	assert.equal(w.part('[data-focus="text"]').value, "Ask me on Friday");
	await w.press(m.tb_back());
	reread();
	await w.opened();
	await w.read(PROD);
	assert.deepEqual([checked(w), w.part('[data-focus="note"]').value], [["pick:0"], "After ten"]);
	await w.read(TRIAL);
	assert.deepEqual([checked(w), w.part('[data-focus="text"]').value], [["pick:own"], "Ask me on Friday"]);
});
test("the box he types in is not drawn again by a read, so a composition goes on", async (t) => {
	const w = await world(t);
	await w.read(PROD);
	w.pick("pick:own");
	const box = w.part('[data-focus="text"]');
	box.focus();
	box.type("半");
	w.server.end(BUTTON, "terminal");
	await w.later(10_000);
	assert.equal(w.part('[data-focus="text"]'), box);
	assert.equal(page.focused, box);
	assert.equal(box.value, "半");
});
test("his own words alone are an answer only when there are some, and only as long as one may be", async (t) => {
	const w = await world(t);
	await w.read(PROD);
	w.pick("pick:own");
	w.type("text", "   ");
	assert.ok(!w.buttons().includes(see(1)));
	w.type("text", "字".repeat(3000));
	assert.ok(!w.buttons().includes(see(1)));
	assert.ok(w.texts(".ru-box small").includes(m.nd_long()));
	w.type("text", "Yes\r\nbut later\u0007");
	await sendAll(w, 1);
	assert.deepEqual(w.sent()[0]!.body!.answers[0]!.replies, [{ text: "Yes\nbut later" }]);
});
test("the page's limits are the server's, and every request fits the server's, five hundred cards or the longest answers", () => {
	assert.deepEqual(BYTES, REPLY_BYTES);
	const cards = (n: number): NeedCardView[] => Array.from({ length: n }, (_, i) => ({ ...demoCards(START)[0]!, id: i.toString(16).padStart(32, "0"), digest: i.toString(16).padStart(64, "0"), asker: `main-${i % 9}` }));
	const check = (list: NeedCardView[]) => {
		const out = requestsOf(list);
		assert.deepEqual(out.flat().map((a) => a.id).sort(), list.map((c) => c.id).sort(), "every card once");
		for (const answers of out) assert.ok(Buffer.byteLength(JSON.stringify({ answers })) <= MAX_BODY && answers.length <= 500);
		return out;
	};
	const many = cards(500);
	for (const c of many) change(c, { pick: 0 });
	assert.ok(check(many).length <= 4);
	reread(); kept.clear();
	const long = cards(12);
	for (const c of long) change(c, { pick: "own", text: '"'.repeat(5000) });
	check(long);
	reread(); kept.clear();
	const few = cards(18);
	for (const c of few) change(c, { pick: 0 });
	assert.equal(check(few).length, 1, "an ordinary morning is one request, so each asker hears once");
});

// ---------- the reads ----------
test("no row moves under his finger: new cards wait for his press, one that ended stays in its place and says so", async (t) => {
	const w = await world(t), ids = () => w.all(".ru-list [data-need]").map((x) => x.dataset.need), before = ids();
	w.server.view.cards.unshift({ ...demoCards(START)[0]!, id: "need-99", question: "One more?" });
	w.server.end(BUTTON, "terminal");
	await w.later(10_000);
	assert.deepEqual(ids(), before);
	assert.equal(w.row(BUTTON).querySelector(".ru-line")!.textContent, m.nd_gone());
	await w.press(m.nd_held({ n: 1 }));
	assert.deepEqual(ids(), [...before.slice(0, 2), "need-99", ...before.slice(2)]);
});
test("with no answer from sb what was read stays with its time, nothing can be sent, and it comes back by itself", async (t) => {
	const w = await world(t);
	await w.mark(PROD, "pick:0");
	w.it.reply = () => null;
	await w.later(10_000);
	assert.ok(w.text(".ru-list").includes(m.nd_off({ time: "07:20" })));
	assert.equal(w.button(see(1)).getAttribute("aria-disabled"), "true");
	w.it.reply = undefined;
	await w.later(10_000);
	assert.equal(w.button(see(1)).getAttribute("aria-disabled"), null);
	assert.equal(w.sent().length, 0);
});
test("a first read that fails says the questions are safe and offers another try; none left says how one comes in", async (t) => {
	const w = await world(t, { state: "unread" });
	assert.ok(w.text(".ru-list").includes(m.nd_unread_more()));
	w.it.reply = () => ({ status: 200, body: { cards: [] } });
	await w.press(m.ade_retry());
	assert.ok(w.text(".ru-list").includes(m.nd_none()));
});
test("a computer that turned unattended meanwhile takes no answer: it is told as a refusal, and the words stay", async (t) => {
	const w = await world(t);
	await w.mark(PROD, "pick:0");
	w.it.reply = (c) => (c.body ? { status: 409, body: { error: "unattended", reason: "No one is here." } } : undefined);
	await sendAll(w, 1);
	assert.match(w.row(PROD).textContent, new RegExp(m.nd_refused()));
	assert.equal(draftOf(w.card(PROD)).pick, 0);
});

// ---------- in and out ----------
test("on a wide window the first card stands beside the list; Escape, 回到對話 and an agent pressed in the list leave, and the focus goes back to the line", async (t) => {
	const w = await world(t);
	assert.equal(w.row(PROD).getAttribute("aria-current"), "true");
	assert.equal(w.part(".nd-line").getAttribute("aria-current"), "page");
	assert.equal(w.ade.escape(), true);
	assert.deepEqual([w.all(".nd-page").length, page.focused], [0, w.part(".nd-line")]);
	assert.equal(w.part(".nd-line").getAttribute("aria-current"), null);
	await w.opened();
	await w.press(m.tb_back());
	assert.equal(w.all(".nd-page").length, 0);
	await w.opened();
	w.part("a[data-route]").bubble("click");
	assert.equal(w.all(".nd-page").length, 0);
	assert.equal(w.ade.escape(), false);
});
test("on a phone it is the sheet of the others: Back and Escape go up one level a time, × leaves, and the focus goes in and back", async (t) => {
	const h = fakeHistory(popped);
	t.after(() => void delete (globalThis as { history?: unknown }).history);
	const w = await world(t, { width: "phone" }), back = async () => { h.history.back(); await rest(); };
	await rest();
	assert.ok(w.part(".nd-page").classes.has("psheet"));
	assert.equal(h.sheets(), 1);
	assert.equal(page.focused!.dataset.focus, "head");
	await w.read(PROD);
	assert.equal(page.focused!.dataset.focus, "title");
	w.pick("pick:0");
	await w.press(see(1));
	await back();
	assert.deepEqual([w.part(".nd-page").dataset.level, w.text(".ru-read h2")], ["read", w.card(PROD).question], "from the last list to the card he came from");
	await back();
	assert.deepEqual([w.part(".nd-page").dataset.level, page.focused!.dataset.focus, h.sheets()], ["list", `row:${PROD}`, 1]);
	await w.press(m.close());
	await rest();
	assert.deepEqual([w.all(".nd-page").length, h.sheets(), page.focused!.getAttribute("data-act")], [0, 0, "list"]);
	assert.equal(w.sent().length, 0);
});
test("下一題 goes to the next one without an answer, and is gone after the last", async (t) => {
	const w = await world(t, { width: "phone" });
	await w.read(PROD);
	w.pick("pick:0");
	await w.press(m.nd_next());
	assert.equal(w.text(".ru-read h2"), w.card(BACKUP).question);
	for (let i = 0; i < 5; i++) (w.pick("pick:0"), await w.press(m.nd_next()));
	w.pick("pick:0");
	assert.ok(!w.buttons().includes(m.nd_next()));
	assert.ok(w.buttons().includes(see(7)));
});
test("a turned phone keeps the card and what he typed", async (t) => {
	const w = await world(t, { width: "phone" });
	await w.read(TRIAL);
	w.pick("pick:own");
	w.type("text", "Friday");
	w.turn("wide");
	assert.deepEqual([w.text(".ru-read h2"), w.part('[data-focus="text"]').value], [w.card(TRIAL).question, "Friday"]);
});

// ---------- the look, the demo ----------
test("its sheet wears the rules page's look: no colour and no side border of its own, and 44 px to press on a phone", () => {
	const css = readFileSync(new URL("../gui/need.css", import.meta.url), "utf8"), phone = css.slice(css.indexOf("@media (max-width: 640px)"));
	assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
	assert.doesNotMatch(css, /border-(left|right|top|bottom)|url\(/);
	assert.match(phone, /\.nd-line \{ height: 44px/);
	assert.match(phone, /\.nd-page > \.ru-foot \{ flex-wrap: wrap; \}\s*\.nd-page > \.ru-foot > \.ru-btn\.ru-go \{ flex: 1 0 auto; \}/, "ade-need-F002: three buttons in English at 360 leave the last its whole words");
	const rules = readFileSync(new URL("../gui/rules.css", import.meta.url), "utf8");
	assert.match(rules, /\.ru-pick, \.ru-ex \{ min-height: 44px/);
	assert.match(rules, /\.ru-page \.ru-btn \{ min-height: 44px/);
});
test("the demo puts the count on the net and answers the page's own requests, in each state main looks at", async (t) => {
	const real = globalThis.fetch;
	t.after(() => void (globalThis.fetch = real));
	const start = (search: string) => { globalThis.fetch = real; const it = { net: { bases: [] } as Net }; needFromUrl(it.net, (edit) => ((it.net = structuredClone(it.net)), edit(it.net)), search); return it; };
	assert.equal(start("?ade").net.need, undefined);
	assert.equal(start("?ade&need=none").net.need, undefined);
	assert.equal(start("?ade&need=one").net.need!.open, 1);
	assert.equal(start("?ade&need=round").net.need!.round, "collecting");
	const it = start("?ade&need=elsewhere"), cards = ((await (await fetch("api/need")).json()) as { cards: NeedCardView[] }).cards;
	assert.deepEqual([it.net.need!.open, cards.length], [7, 7]);
	const answers = cards.slice(0, 2).map((c, i) => ({ id: c.id, digest: c.digest, answerId: `answer-id-number-${i}`, replies: [{ choices: [0] }] }));
	const done = (await (await fetch("api/need/answer", { method: "POST", body: JSON.stringify({ answers }) })).json()) as { results: NeedResult[] };
	assert.deepEqual(done.results.map((r) => [r.outcome, r.by]), [["closed", "terminal"], ["accepted", "gui"]]);
	assert.equal(it.net.need!.open, 5);
});
