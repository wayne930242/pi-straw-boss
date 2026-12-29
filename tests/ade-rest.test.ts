import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { type El, page, sessionGlobals } from "./fake-dom.ts";
import type { Todo } from "../src/items.ts";
import type { Net, Unit } from "../src/contracts/snapshot.ts";
import type { Rest } from "../src/rest.ts";
import { RETRY_TEXT } from "../gui/adelimits.ts";
import { mountRest, restTurns, restWords } from "../gui/aderest.ts";
import { readFileSync } from "node:fs";
import { m } from "../gui/sentences.ts";

// The sheet's part about why an agent rests (gui/aderest.ts; docs/specs/2026-12-24-ade.md §4, frames 07, 08, 10, 15, 25).
sessionGlobals();

const NOW = new Date(2026, 11, 25, 14, 20).getTime(), MIN = 60_000;
const timers: { fn(): void; ms: number }[] = [], was = [globalThis.setTimeout, globalThis.clearTimeout];
beforeEach(() => void (timers.splice(0), Object.assign(globalThis, { setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }), clearTimeout() {} })));
afterEach(() => void Object.assign(globalThis, { setTimeout: was[0], clearTimeout: was[1] }));
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

let n = 0;
const unit = (key: string, o: Partial<Unit> = {}): Unit => ({ id: key, key, control: true, name: `${key}-name`, role: "main", mark: "idle", subs: [], ...o });
const stopped = (ago = 14, more: Partial<Rest> = {}): Rest => ({ why: "stopped", end: NOW - ago * MIN - ++n, n: 3, ...more });
type Reply = { ok: boolean; status: number; body: Record<string, unknown> };
function sheet(u: Unit, { todos = [] as Todo[], others = [] as Unit[], live = true, away = false, reply = { ok: true, status: 200, body: {} } as Reply | Error } = {}) {
	const sent: [string, string, Record<string, unknown>][] = [], clock = { at: NOW };
	const rest = mountRest({ post: (key) => async (action, body) => { sent.push([key, action, body]); if (reply instanceof Error) throw reply; return reply as never; }, now: () => clock.at });
	page.body.replaceChildren(rest.el as never);
	const net = (x: Unit): Net => ({ bases: [{ id: "w", label: "W", mark: "idle", tower: null, outposts: [], outside: [], tabs: [{ id: "t", label: "t", units: [x, ...others] }] }] });
	const show = (x: Unit, lines?: Net["lines"]) => rest.update({ net: { ...net(x), ...(lines && { lines }) }, u: x, todos, live, away });
	show(u);
	const el = rest.el as unknown as El, texts = (tag: string) => el.all((x) => x.tag === tag).map((x) => x.textContent);
	return { el, sent, clock, show, texts, title: () => texts("h3")[0], buttons: () => el.all((x) => x.tag === "button"), links: () => el.all((x) => x.tag === "a").map((a) => [a.textContent, a.getAttribute("data-route")]) };
}
const todo = (id: number, o: Partial<Todo> = {}): Todo => ({ id, subject: `todo ${id}`, status: "pending", ...o });

for (const [why, text] of [["inherited", "It has just taken over from an earlier session, so it is not yet certain whether a reply is due."], ["memory", "The tower’s memory could not be read, so it is not clear whether this agent has a question for you."]] as const) test(`${why}: the blank line has its own explanation, not a reload suggestion`, () => {
	const rest = { why }, s = sheet(unit("a", { rest }), { todos: [todo(1)] });
	assert.equal(restWords(rest, undefined, NOW), undefined);
	assert.deepEqual([s.title(), s.texts("p"), s.buttons(), s.texts("li")], [m.ade_why_unknown(), [text], [], []]);
});

test("a lapsed question has only a sheet explanation, no list label or button", () => {
	const rest: Rest = { why: "lapsed" }, s = sheet(unit("a", { rest }));
	assert.equal(restWords(rest, undefined, NOW), undefined);
	assert.equal(s.texts("p")[0], m.ade_why_lapsed({ tower: m.role_tower() }));
	assert.equal(s.buttons().length, 0);
});

test("stopped: since when, for how long, what it can go on with and what not yet; only a live agent's name is a link", () => {
	const todos = [todo(1, { status: "completed" }), todo(2), todo(3), todo(4), todo(5, { waitsOn: "the vendor" }), todo(6, { waitsOn: "api-name" }), todo(7, { until: new Date(NOW + 100 * MIN).toISOString() }), todo(8)];
	const s = sheet(unit("a", { rest: stopped(14, { off: [8] }) }), { todos, others: [unit("api")] });
	assert.equal(s.title(), m.ade_why_stopped());
	assert.equal(s.texts("p")[0], m.ade_why_stopped_more({ time: "14:05", span: m.ade_minutes({ n: "14" }), n: "3" }));
	assert.deepEqual(s.texts("h4"), [m.ade_why_can({ n: "3" }), m.ade_why_cannot({ n: "4" })]);
	assert.deepEqual(s.texts("li"), ["todo 2", "todo 3", "todo 4", `todo 5${m.ade_why_wait({ who: "the vendor" })}`, `todo 6${m.ade_why_wait({ who: "api-name" })}`, `todo 7${m.ade_why_until({ time: "16:00" })}`, "todo 8"]);
	assert.deepEqual(s.links().map(([name]) => name), ["api-name"]);
	assert.match(String(s.links()[0]![1]), /api/);
});

test("the button sends what Try again sends, by the same request, once for each rest; then it says when, and is off until a turn begins or 5 minutes pass", async () => {
	const u = unit("a", { rest: stopped() }), s = sheet(u), go = () => s.buttons()[0]!;
	assert.deepEqual([go().textContent, go().disabled, s.texts("small")], [m.ade_why_go(), false, [m.ade_why_hint({ text: RETRY_TEXT })]]);
	go().click(), go().click();
	await settle();
	assert.deepEqual(s.sent, [["a", "input", { text: RETRY_TEXT, as: "send", clean: true, confirmed: false }]]);
	assert.deepEqual([go().disabled, s.texts("p")[0]], [true, m.ade_why_sent({ time: "14:20" })]);
	s.clock.at += 5 * MIN;
	timers.at(-1)!.fn();
	assert.equal(go().disabled, false, "nothing came of it: by time alone");
	s.show(unit("a", { mark: "working" }));
	assert.equal(s.el.hidden, true);
	s.show(unit("a", { rest: { why: "stopped", end: s.clock.at - 6 * MIN, n: 1 } }));
	assert.deepEqual([go().disabled, s.texts("p")[0]!.startsWith(m.ade_why_sent({ time: "14:20" }))], [false, false], "another rest");
});

test("a refusal says why and gives the button back; an answer that never came is not sent again by itself", async () => {
	const no = sheet(unit("a", { rest: stopped() }), { reply: { ok: false, status: 409, body: { error: "draft", reason: "x" } } });
	no.buttons()[0]!.click();
	await settle();
	assert.deepEqual([no.buttons()[0]!.disabled, no.texts("p").at(-1)], [false, m.cmd_draft()]);
	const lost = sheet(unit("a", { rest: stopped() }), { reply: new Error("network") });
	lost.buttons()[0]!.click();
	await settle();
	assert.deepEqual([lost.buttons()[0]!.disabled, lost.texts("p")[0]], [true, m.unsure()]);
	assert.equal(sheet(unit("a", { rest: stopped() }), { live: false }).buttons()[0]!.disabled, true, "nothing may be sent now");
});

test("a subagent that stopped: the sheet names it, the button is its own, and the agent's reason stands under it", async () => {
	const kid = unit("kid", { role: "subagent", rest: stopped(22, { n: 2 }) }), s = sheet(unit("a", { mark: "commanding", rest: { why: "wait", who: "kid-name", key: "kid" }, subs: [kid] }));
	assert.deepEqual([s.title(), s.texts("p")[0]], [m.ade_why_stopped(), m.ade_why_kid_more({ name: "kid-name", time: "13:57", n: "2" })]);
	assert.deepEqual([s.texts("dt"), s.texts("dd")], [[m.ade_why_dt_self()], [m.ade_why_kid_full({ who: "kid-name" })]]);
	assert.deepEqual(s.buttons().map((b) => b.textContent), [m.ade_why_go_kid({ name: "kid-name" })]);
	s.buttons()[0]!.click();
	await settle();
	assert.equal(s.sent[0]![0], "kid");
});

test("watching: what, since when, the next look; a watched agent is a link; another reason says what it is", () => {
	const s = sheet(unit("a", { mark: "commanding", monitors: [{ id: "1", what: "CI", status: "running", lines: 0, at: NOW - 28 * MIN }], rest: { why: "watch", at: NOW + 40 * MIN } }));
	assert.equal(s.title(), m.ade_why_watch());
	assert.deepEqual([s.texts("dt"), s.texts("dd")], [[m.ade_why_dt_watch(), m.ade_why_dt_again()], [`CI${m.ade_why_since({ time: "13:52", span: m.ade_minutes({ n: "28" }) })}`, "15:00"]]);
	assert.equal(s.buttons().length, 0);
	assert.deepEqual(sheet(unit("a", { rest: { why: "watch", who: "api-name", key: "api", since: NOW } }), { others: [unit("api")] }).links().map(([x]) => x), ["api-name"]);
	assert.equal(sheet(unit("a", { rest: { why: "watch" } })).texts("p")[0], m.ade_why_event());
	assert.deepEqual(sheet(unit("a", { rest: { why: "line", who: "box", n: 3 } })).texts("dd"), [`box${m.ade_why_place({ n: "3" })}`]);
	assert.deepEqual(sheet(unit("a", { rest: { why: "wait", who: "gone", key: "gone" } })).links(), [], "one that left is no link");
});

test("a turn run sheet shows the line and place, the roster's forecast and the live monitor", () => {
	const agent = unit("a", { rest: { why: "line", n: 2, who: "box", entry: "next" } as Rest, monitors: [{ id: "1", what: "check build", status: "running", at: NOW, lines: 1 }] });
	const s = sheet(agent), job = (id: string, session: string) => ({ entry: { id, session, est: { low: 2 * MIN, high: 4 * MIN }, cap: 5 * MIN } });
	s.show(agent, { lines: [{ line: "box", width: 1, holders: [], waiters: [job("first", "b"), job("next", "pi-id")] } as never] });
	assert.equal(s.title(), m.ade_why_line({ n: "2" }));
	assert.ok(s.el.textContent.includes(`box${m.ade_why_place({ n: "2" })}`));
	assert.ok(s.el.textContent.includes(m.roster_forecast({ range: m.roster_min_range({ a: 2, b: 4 }) })));
	assert.ok(s.el.textContent.includes("check build"));
});

test("the three the list leaves blank are told apart, and another computer's is said to be there", () => {
	const title = (rest?: Rest, away = false) => ((s) => [s.title(), s.texts("p")[0]])(sheet(unit("a", rest ? { rest } : {}), { away }));
	assert.deepEqual(title({ why: "stopped", end: NOW - 2 * MIN, n: 1 }), [m.ade_why_just(), m.ade_why_just_more({ time: "14:18", n: "5" })]);
	const late: Rest = { why: "stopped", end: NOW - 7 * MIN, n: 1, nudgeUntil: NOW + MIN };
	assert.deepEqual(title(late), [m.ade_why_just(), m.ade_why_just_more({ time: "14:13", n: "8" })]);
	assert.equal(restTurns(late, NOW), NOW + MIN);
	assert.equal(restWords(late, undefined, NOW + MIN)?.say, m.ade_why_stopped());
	assert.deepEqual(title({ why: "none" }), [m.ade_why_none(), m.ade_why_none_more()]);
	assert.deepEqual(title(), [m.ade_why_unknown(), m.ade_why_unknown_more()]);
	assert.deepEqual(title(undefined, true), [m.ade_why_unknown(), m.ade_why_away()]);
	assert.deepEqual(title({ why: "using", who: "box" }), [m.ade_why_using(), m.ade_why_using_more({ line: "box" })]);
});

test("nothing while it works, waits for him, has ended, or an older session says only that something of it runs", () => {
	for (const o of [{ mark: "working" }, { mark: "waiting" }, { mark: "error" }, { mark: "commanding" }, { ended: true, mark: "done" }] as Partial<Unit>[]) assert.equal(sheet(unit("a", o)).el.hidden, true, JSON.stringify(o));
});

test("needs you: where to answer, and no go-on button even for a stopped child", () => {
	for (const answer of ["terminal", "conversation", "card"] as const) {
		const s = sheet(unit("a", { rest: { why: "you", answer } as unknown as Rest, subs: [unit("kid", { rest: stopped() })] }));
		assert.equal(s.title(), m.ade_word_need());
		assert.equal(s.buttons().length, 0);
		assert.match(s.texts("p")[0]!, new RegExp(answer, "i"));
	}
});

test("minutes advance without removing the selected todo, focused link or button", () => {
	const s = sheet(unit("a", { rest: stopped() }), { todos: [todo(1), todo(2, { waitsOn: "b-name" })], others: [unit("b")] });
	const link = s.el.querySelector("a")!, selected = s.el.querySelector("li")!, before = s.texts("p")[0];
	link.focus();
	s.clock.at += MIN; timers.at(-1)!.fn();
	assert.notEqual(s.texts("p")[0], before);
	assert.ok(s.el.querySelector("a") === link && page.focused === link && s.el.querySelector("li") === selected);
});

test("Dashboard's session view has no static import of ADE's reasons", () => {
	for (const file of ["dossier", "views", "session"]) assert.doesNotMatch(readFileSync(new URL(`../gui/${file}.ts`, import.meta.url), "utf8"), /import (?!type )[^;\n]*from ["']\.\/aderest\.ts["']/);
});

test("a snapshot that changes nothing leaves the button he is on; the minute tick keeps it too", () => {
	const u = unit("a", { rest: stopped() }), s = sheet(u), go = s.buttons()[0]!;
	go.focus();
	s.show(structuredClone(u));
	assert.equal(s.buttons()[0], go);
	s.clock.at += MIN;
	timers.at(-1)!.fn();
	assert.ok(s.buttons()[0] === go);
	assert.equal(page.focused, s.buttons()[0]);
});

test("the sheet holds it above the facts, in ADE alone; there a dispatched one that rests says why", async () => {
	const { mountDossier } = await import("../gui/dossier.ts"), { subject } = await import("../gui/scene.ts"), { El } = await import("./fake-dom.ts");
	const kid = unit("kid", { role: "subagent", rest: { why: "wait", who: "the vendor" } }), u = unit("a", { rest: { why: "none" }, subs: [kid] });
	const scene = { route: { view: "session", ws: "w", key: "a" }, net: { bases: [{ id: "w", label: "W", tabs: [], outside: [u] }] }, cards: {}, info: { name: "a", role: "main", state: "live" } } as never;
	let ade = true;
	const deps = { openTile() {}, fullScreen() {}, ade: () => ade, rest: () => mountRest, post: () => async () => ({ ok: true, status: 200, body: {} }) };
	const host = new El("div"), draw = mountDossier(host as never, scene, deps);
	draw(subject(scene)!);
	const inner = host.children[0]!, classes = inner.children.map((x) => x.className), note = () => inner.querySelector(".formation .note")!.textContent;
	assert.equal(classes.indexOf("d-rest") + 1, classes.indexOf("specs"));
	assert.equal(note(), m.ade_why_wait({ who: "the vendor" }));
	ade = false;
	draw(subject(scene)!);
	assert.equal(inner.querySelector(".d-rest"), null);
	assert.notEqual(note(), m.ade_why_wait({ who: "the vendor" }));
});
