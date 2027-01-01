import assert from "node:assert/strict";
import { test } from "node:test";
import type { BoardViewRow } from "../src/boardview.ts";
import type { Net } from "../src/net.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { until } from "./fakes.ts";

// The work board on the head page (docs/specs/2026-11-09-board-view.md, Head page): the fold's counts, the rows grouped by workspace in tab order, the name link of a live main only, Ask progress (the exact prompt to the main's input, "Asked" for
// 60 s; Clear went with the hand-written line in todo pool B3), and every field of a row as text.

sessionGlobals();
class Dialog extends El {
	open = false;
	showModal() { this.open = true; }
	close() {
		this.open = false;
		setTimeout(() => this.dispatchEvent({ type: "close" }), 0);
	}
}
const make = page.createElement;
page.createElement = (tag: string) => (tag === "dialog" ? new Dialog("dialog") : make(tag));

const { ASK_PROMPT, ASKED_MS, ageText, boardCounts, boardGroups, fillBoard, io } = await import("../gui/board.ts");
const { m } = await import("../gui/paraglide/messages.js");
const zh = { locale: "zh-TW" } as const;

const NOW = Date.parse("2026-11-09T10:00:00Z"), MIN = 60_000, HOUR = 60 * MIN;
const row = (over: Partial<BoardViewRow> & Pick<BoardViewRow, "session">): BoardViewRow => ({ workspace: "Alpha", tab: "api", main: "billing", state: "idle", items: [], ...over });
const ROWS: BoardViewRow[] = [
	row({ session: "s-1", main: "billing", state: "working", now: "MP-1 export", items: [{ t: "schema", done: true }, { t: "writer", done: false }], src: "set", updated: NOW - 12 * MIN }),
	row({ session: "s-2", tab: "ui", main: "reports", now: "was busy", items: [], updated: NOW - 3 * HOUR, stale: true }),
	row({ session: "s-3", tab: "ops", main: "quiet" }),
	row({ session: "s-4", workspace: "Beta", tab: "mobile", main: "mobile", role: "train", state: "waiting", now: "waiting on review", updated: NOW - 5 * MIN }),
	row({ session: "gone-1", workspace: "", tab: "", main: "", state: "ended", now: "left behind", items: [{ t: "a", done: true }], updated: NOW - 9 * HOUR }),
];
const unit = (key: string) => ({ id: key, key, control: true, name: key, role: "main" as const, mark: "idle" as const, subs: [] });
const net = (board: BoardViewRow[] | null = ROWS): Net => ({ bases: [{ id: "wA", label: "Alpha", mark: "idle", tower: null, tabs: [{ id: "t1", label: "api", units: [unit("s-1"), unit("s-2"), unit("s-3")] }], outposts: [], outside: [] }, { id: "wB", label: "Beta", mark: "idle", tower: null, tabs: [{ id: "t2", label: "mobile", units: [unit("s-4")] }], outposts: [], outside: [] }], ...(board ? { board } : {}) });
const box = () => {
	const b = new El("details"), summary = new El("summary"), t = new El("b"), s = new El("span"), body = new El("div");
	body.className = "board-rows";
	summary.append(t, s);
	b.append(summary, body);
	return b;
};
const rowEl = (b: El, session: string) => b.querySelector(`.board-row[data-session="${session}"]`) as El;
const reset = () => { io.now = () => NOW; io.later = () => {}; io.post = async () => ({ ok: true, status: 200, body: {} }); page.body.replaceChildren(); };

test("a local topic pick shows its model and thinking beside the main, with category and source on hover", () => {
	const b = box();
	fillBoard(b as never, net([row({ session: "s-1", pick: { model: "p/m", thinking: "medium", key: "<billing>", by: "jev" } }), row({ session: "s-2", pick: { model: "p/n", by: "given" } }), row({ session: "s-3" })]));
	const chips = b.querySelectorAll(".board-line .board-model");
	assert.deepEqual(chips.map(c => c.textContent), ["p/m · medium", "p/n"]);
	assert.equal(chips[0]!.getAttribute("title"), "<billing> · Jev");
	assert.equal(chips[1]!.getAttribute("title"), "Given");
	fillBoard(b as never, net([row({ session: "s-1", pick: { by: "fallback" } })]));
	assert.equal(b.querySelector(".board-model")?.textContent, "pi default");
	assert.equal(b.querySelector(".board-model")?.getAttribute("title"), "Recorded fallback");
});

test("the checklist and the plan show a ticket chip only beside the bound item", () => {
	const b = box(), items = [{ t: "fix", done: false, ticket: "MP-123" }, { t: "check", done: false }];
	for (const plan of [undefined, { graph: "single-loop" as const, nodes: items.map((i, id) => ({ id, ...i, status: "pending" as const })) }]) {
		fillBoard(b as never, net([row({ session: "s-1", items, ...(plan && { plan }) })]));
		const cells = b.querySelectorAll(plan ? ".plan-text" : ".board-items li");
		assert.deepEqual(cells.map((c) => c.querySelector(".board-ticket")?.textContent), ["MP-123", undefined]);
		assert.equal(cells[1]!.textContent, "check");
	}
});

test("the fold's line counts the lines and says how many are idle over 2 hours, ended, and not written, in both languages; it is hidden with no board", () => {
	reset();
	assert.equal(boardCounts(ROWS).text, "4 lines (1 idle, 1 ended, 1 not written)");
	assert.equal(boardCounts(ROWS, zh).text, "4 條（閒置 1、已結束 1、未寫 1）");
	assert.equal(boardCounts([ROWS[0]!]).text, "1 line");
	assert.equal(boardCounts([ROWS[0]!], zh).text, "1 條");
	const b = box();
	fillBoard(b as never, net());
	assert.equal(b.hidden, false);
	assert.deepEqual([b.querySelector("summary b")!.textContent, b.querySelector("summary span")!.textContent], [m.board_title(), "4 lines (1 idle, 1 ended, 1 not written)"]);
	fillBoard(b as never, net(null));
	assert.equal(b.hidden, true, "a net with no board shows nothing");
	fillBoard(b as never, undefined);
	assert.equal(b.hidden, true);
});

test("rows group by workspace in the net's order, tab order inside, and the ended rows are the last group", () => {
	reset();
	assert.deepEqual(boardGroups(ROWS).map((g) => [g.label, g.rows.map((r) => r.session)]), [["Alpha", ["s-1", "s-2", "s-3"]], ["Beta", ["s-4"]], [m.board_ended_group(), ["gone-1"]]]);
	const b = box();
	fillBoard(b as never, net());
	assert.deepEqual(b.querySelectorAll(".board-group h4").map((h) => h.textContent), ["Alpha", "Beta", m.board_ended_group()]);
	assert.deepEqual(b.querySelectorAll(".board-row").map((r) => r.dataset.session), ["s-1", "s-2", "s-3", "s-4", "gone-1"]);
});

test("a row says its state in words: the net's mark, 'idle over 2 hours', 'ended', and 'not written'; a train is tagged; the done count and the age are there", () => {
	reset();
	const b = box();
	fillBoard(b as never, net());
	const text = (session: string, sel: string) => rowEl(b, session).querySelector(sel)?.textContent;
	assert.equal(text("s-1", ".board-state"), m.mark_working());
	assert.equal(text("s-2", ".board-state"), m.board_idle_word());
	assert.equal(text("gone-1", ".board-state"), m.board_ended_word());
	assert.equal(text("s-3", ".board-none"), m.board_no_line());
	assert.equal(rowEl(b, "s-3").querySelector(".board-age"), null, "a main with no line has no age");
	assert.equal(text("s-4", ".board-tag"), "train");
	assert.equal(text("s-1", ".board-age"), "12m ago");
	assert.equal(text("s-2", ".board-age"), "3h ago");
	assert.equal(text("s-1", ".board-items summary"), "1/2 done");
	assert.deepEqual(rowEl(b, "s-1").querySelectorAll(".board-items li").map((li) => [li.textContent, li.dataset.done]), [["schema", "true"], ["writer", "false"]]);
	assert.equal(ageText(12 * MIN, zh), "12 分鐘前");
	assert.equal(ageText(30_000), "30s ago");
	assert.equal(ageText(3 * 86_400_000), "3d ago");
});

test("localized monitor and wake activity sits apart from the board line and follows the display clock", async t => {
	reset(); const b = box(), n = net(), { mainsOfNet, boardRows } = await import("../src/boardview.ts");
	const u = n.bases[0]!.tabs[0]!.units[0]!;
	const { getLocale, overwriteGetLocale } = await import("../gui/paraglide/runtime.js");
	const saved = getLocale(); t.after(() => overwriteGetLocale(() => saved));
	u.mark = "commanding"; u.background = { kind: "monitor", label: "merge", at: NOW - MIN };
	const snapshot = () => { n.board = boardRows([], mainsOfNet(n), NOW); n.board[0]!.now = "release"; }; snapshot();
	const text = () => rowEl(b, "s-1").querySelector(".board-activity")?.textContent;
	overwriteGetLocale(() => "en"); fillBoard(b as never, n); assert.equal(text(), "Waiting on monitor merge, 1 min");
	overwriteGetLocale(() => "zh-TW"); fillBoard(b as never, n); assert.equal(text(), "等待監看 merge，已等 1 分鐘");
	fillBoard(b as never, n, false, NOW + MIN); assert.equal(text(), "等待監看 merge，已等 2 分鐘");
	assert.equal(rowEl(b, "s-1").querySelector(".board-now")?.textContent, "release");
	for (const [target, label, noun] of [["loop", "#5", "迴圈"], ["monitor", "merge", "監看"]] as const) {
		u.background = { kind: "wake", target, label, at: NOW - MIN }; snapshot(); fillBoard(b as never, n);
		assert.equal(text(), `等待處理${noun} ${label} 的喚醒通知，已等 1 分鐘`);
	}
});

test("only a live main's name opens its session page, by the route the net's own unit makes; an ended row has no link", () => {
	reset();
	const b = box();
	fillBoard(b as never, net());
	const link = (session: string) => rowEl(b, session).querySelector("a.board-name");
	assert.equal(link("s-1")!.getAttribute("href"), link("s-1")!.dataset.route);
	assert.match(link("s-1")!.dataset.route!, /wA/);
	assert.match(link("s-4")!.dataset.route!, /wB/);
	assert.equal(link("gone-1"), null);
	assert.equal(rowEl(b, "gone-1").querySelector("b.board-name")!.textContent, "gone-1", "an unnamed ended row shows its session id");
	// A live row the net does not list (it moved between the reading and the draw) is a name without a link.
	const lonely = box();
	fillBoard(lonely as never, { bases: [], board: [ROWS[0]!] });
	assert.equal(rowEl(lonely, "s-1").querySelector("a.board-name"), null);
});

test('a parked row uses the page language and local time for the wait, recovery and broker limit', async t => {
	reset(); const b = box(), { getLocale, overwriteGetLocale } = await import('../gui/paraglide/runtime.js');
	const saved = getLocale(); t.after(() => overwriteGetLocale(() => saved));
	const parked = { why: 'CI', until: NOW, status: 'wake' as const, condition: { by: 'time' as const, until: NOW } };
	const { whenOf } = await import('../gui/aderest.ts');
	const render = (locale: 'zh-TW' | 'en', info: NonNullable<BoardViewRow['parked']>) => {
		overwriteGetLocale(() => locale);
		fillBoard(b as never, { bases: [], board: [row({ session: 'sleeping', state: 'parked', now: 'Wake requested. UTC', parked: info })] } as never);
		const text = rowEl(b, 'sleeping').querySelector('.board-now')!.textContent;
		return text;
	};
	assert.match(render('en', { ...parked, status: 'waiting', need: 'File path' }), /waits for you.*File path/i);
	assert.match(render('zh-TW', { ...parked, status: 'waiting', need: '檔案路徑' }), /等你.*檔案路徑/);
	assert.match(render('en', parked), /Continuing.*24/i);
	assert.match(render('en', { ...parked, status: 'failed', unserved: true, command: 'pi --session demo' }), /workspace\. Check/);
	assert.match(render('zh-TW', parked), /正在繼續.*24 小時.*重啟/);
	assert.match(render('zh-TW', { ...parked, status: 'red' }), /到了，等電腦有空位/);
	// Its condition in the pane's words, never `until`; with none it waits for him.
	const said = render('en', { ...parked, status: 'waiting' });
	assert.ok(said.includes(whenOf(NOW, Date.now())), said);
	const { condition: _, ...bare } = parked;
	assert.match(render('en', { ...bare, status: 'waiting' }), /CI · Waiting for you/);
	assert.match(render('en', { ...parked, status: 'waiting', overdue: NOW }), /CI · Overdue: it should have reopened at/); assert.doesNotMatch(render('en', { ...parked, status: 'waiting', overdue: NOW }), /until/);
	assert.match(render('zh-TW', { ...parked, status: 'red', overdue: NOW, critical: true }), /已逾時.*記憶體嚴重不足/);
	assert.match(render('zh-TW', { ...parked, status: 'failed', command: 'pi --session demo', error: 'problem' }), /重開失敗.*problem.*pi --session demo/);
});

test('a parked row wakes its own session, never sending a progress question', async () => {
	reset();
	const posts: [string, Record<string, unknown>][] = [];
	io.post = async (path, body) => (posts.push([path, body]), { ok: true, status: 200, body: {} });
	io.later = () => {};
	const b = box();
	fillBoard(b as never, { bases: [], board: [row({ session: 'sleeping', state: 'parked', now: 'Build' })] } as never);
	const btn = rowEl(b, 'sleeping').querySelector('.board-wake') as El;
	assert.equal(btn.textContent, 'Continue');
	btn.click(); await until(() => posts.length, 'wake requested');
	assert.deepEqual(posts, [['board/wake', { session: 'sleeping' }]]);
});

test('put-away mains are one folded line at the end of the board; opened by project, a name reads its file and wakes with his words', async () => {
	reset();
	const posts: [string, Record<string, unknown>][] = [], look = { kind: 'parked', session: 'p1', name: 'main 1', waits: ['ticket:MP-1'], todos: [{ id: 2, subject: 'Release <b>it</b>', status: 'pending' }], answer: 'The draft is ready.', file: '/s/p1.jsonl' };
	io.post = async (path, body) => (posts.push([path, body]), { ok: true, status: 200, body: path === 'board/look' ? { look } as never : {} });
	const at = (n: number, project = 'api') => ({ kind: 'parked' as const, state: 'waits' as const, session: `p${n}`, agent: `p${n}`, name: `main ${n}`, project, workspace: 'wA', since: NOW - HOUR, why: `wait ${n}`, until: NOW + n * HOUR, status: 'waiting' as const });
	const away = { rows: [...Array.from({ length: 29 }, (_, i) => at(i + 1)), at(30, 'web')], needs: [], closed: [{ kind: 'closed' as const, session: 'c1', name: 'done one', project: 'api', workspace: 'wA', at: NOW - HOUR, why: 'done' }], room: 2, next: NOW + HOUR };
	const plain = box(), b = box(), kids = (x: El) => x.querySelector('.board-rows')!.querySelectorAll('.board-items').length;
	fillBoard(plain as never, net()); fillBoard(b as never, { ...net(), away } as never);
	assert.equal(kids(b), kids(plain) + 1); const fold = () => b.querySelector('[data-away="away"]') as El;
	assert.match(fold().textContent, /^Paused: 30 · next .* · 2 waiting for room \(device red\)$/);
	const open = (el: El) => { el.setAttribute('open', ''); el.dispatchEvent({ type: 'toggle' }); };
	open(fold()); assert.deepEqual(fold().querySelectorAll('h4').map(x => x.textContent), ['api (29)', 'web (1)']); assert.match(fold().textContent, /Closed by themselves: 1$/); assert.doesNotMatch(fold().textContent, /done one/);
	assert.deepEqual(posts, []); open(b.querySelector('[data-away="p1"]') as El);
	await until(() => /The draft is ready/.test(fold().textContent), 'the look'); assert.deepEqual(posts, [['board/look', { session: 'p1' }]]);
	assert.match(fold().textContent, /ticket:MP-1.*#2 Release <b>it<\/b>.*p1 · \/s\/p1\.jsonl/);
	const words = b.querySelector('.away-words') as El & { value: string; oninput(): void }; words.value = 'Answer the review'; words.oninput();
	page.activeElement = words; fillBoard(b as never, { ...net(), away: { ...away, room: 3 } } as never); assert.equal(b.querySelector('.away-words'), words, 'a reading does not take the box he types in');
	page.activeElement = undefined; fillBoard(b as never, { ...net(), away: { ...away, room: 3 } } as never); assert.match(fold().textContent, /3 waiting for room/); assert.equal((b.querySelector('.away-words') as typeof words).value, 'Answer the review');
	(b.querySelector('[data-away="p1"] .board-wake') as El).click(); (b.querySelector('[data-away="p1"] .board-wake') as El).click();
	await until(() => posts.length > 1, 'the wake'); assert.deepEqual(posts.slice(1), [['board/wake', { session: 'p1', text: 'Answer the review' }]]);
	const { prefs } = await import('../gui/prefs.ts'); prefs.set('away', false);
});

test("Ask progress is on live mains only; it posts the exact prompt to the main's input, then reads Asked and cannot be pressed for 60 seconds", async () => {
	reset();
	const posts: [string, Record<string, unknown>][] = [];
	let later: (() => void) | undefined, at = NOW;
	io.post = async (path, body) => (posts.push([path, body]), { ok: true, status: 200, body: { accepted: true } });
	io.later = (fn, ms) => { assert.equal(ms, ASKED_MS + 50); later = fn; };
	io.now = () => at;
	const b = box();
	fillBoard(b as never, net());
	assert.equal(rowEl(b, "gone-1").querySelector(".board-ask"), null, "an ended main cannot be asked");
	const button = () => rowEl(b, "s-1").querySelector(".board-ask") as El;
	assert.equal(button().textContent, "Ask for a sitrep");
	assert.equal(ASK_PROMPT, "The boss asks from the work board: how far has this work got? Reply in two or three lines (Traditional Chinese), and update your todos if they are out of date.");
	button().click();
	await until(() => button().textContent === "Asked", "the button reads Asked");
	assert.deepEqual(posts, [["sessions/s-1/input", { text: ASK_PROMPT, as: "send" }]]);
	assert.equal(button().hasAttribute("disabled"), true);
	button().click();
	await new Promise((done) => setImmediate(done));
	assert.equal(posts.length, 1, "no second send inside the minute");
	at += ASKED_MS - 1;
	fillBoard(b as never, net());
	assert.equal(button().textContent, "Asked");
	at += 2;
	later!();
	assert.deepEqual([button().textContent, button().hasAttribute("disabled")], ["Ask for a sitrep", false], "after the minute it can be asked again");
});

test("a send in flight disables the button (no double tap) and a refusal says why and leaves the button free", async () => {
	reset();
	const posts: string[] = [];
	let release!: (a: { ok: boolean; status: number; body: Record<string, unknown> }) => void;
	io.post = (path) => (posts.push(path), new Promise((done) => (release = done)));
	const b = box();
	fillBoard(b as never, net());
	const button = () => rowEl(b, "s-4").querySelector(".board-ask") as El;
	button().click();
	await until(() => button().hasAttribute("disabled"), "disabled while the request is on its way");
	button().click();
	assert.equal(posts.length, 1);
	release({ ok: false, status: 409, body: { error: "blocked", reason: "It is waiting on a dialog; answer it in the terminal." } });
	await until(() => b.querySelector(".board-note")!.textContent === "It is waiting on a dialog; answer it in the terminal.", "the reason is shown");
	assert.deepEqual([button().textContent, button().hasAttribute("disabled")], ["Ask for a sitrep", false]);
});

test("a line whose session is open but no longer a main reads 'not a main' (not 'ended'), and has no act (BV-F004; Clear went in todo pool B3)", async () => {
	reset();
	const b = box();
	fillBoard(b as never, { bases: [], board: [row({ session: "member-1", workspace: "", tab: "", main: "", state: "ended", open: true, now: "was a main", updated: NOW - 40 * MIN })] });
	assert.equal(rowEl(b, "member-1").querySelector(".board-state")!.textContent, m.board_open_word());
	assert.equal(m.board_open_word(), "not a main");
	assert.equal(m.board_open_word({}, zh), "已不是 main");
	assert.equal(rowEl(b, "member-1").querySelector(".board-acts"), null, "no Ask and no Clear");
});

test("every field is text: markup in a name, a line, an item, or a workspace never becomes an element, a link, or a route", () => {
	reset();
	const evil = '<img src=x onerror=alert(1)><a href="javascript:alert(1)">go</a>';
	const b = box();
	fillBoard(b as never, { bases: [], board: [row({ session: "s-1", workspace: evil, main: evil, now: evil, items: [{ t: evil, done: false }], updated: NOW - MIN })] });
	assert.equal(b.querySelectorAll("img").length + b.querySelectorAll("script").length, 0);
	assert.deepEqual(b.querySelectorAll("a").length, 0, "no link: the unit is not in the net, and no text makes one");
	assert.equal(b.querySelector(".board-now")!.textContent, evil);
	assert.equal(b.querySelector(".board-name")!.textContent, evil);
	assert.equal(b.querySelector(".board-group h4")!.textContent, evil);
	assert.equal(b.querySelector(".board-items li")!.textContent, evil);
	// The text is in text nodes; the only attribute values made from row fields are the buttons' titles.
	const attrs = b.dump().split(evil).length - 1;
	assert.ok(attrs >= 4);
	for (const el of b.find((x) => x.tagName !== "details")) for (const [name, value] of el.attrs) if (value.includes("<") && name !== "title") assert.fail(`${name} holds markup on ${el.tagName}`);
});

test("a redraw with the same board keeps the elements (a tap never lands on a replaced button) and only rewrites the ages; an open items fold stays open across a change", () => {
	reset();
	const b = box();
	fillBoard(b as never, net(), false, NOW + 10 * MIN); // later than the minute the first Ask test left running
	const before = rowEl(b, "s-4").querySelector(".board-ask");
	const items = rowEl(b, "s-1").querySelector(".board-items") as El;
	items.setAttribute("open", "");
	items.dispatchEvent({ type: "toggle" });
	fillBoard(b as never, net(), false, NOW + 12 * MIN);
	assert.equal(rowEl(b, "s-4").querySelector(".board-ask"), before, "the same button");
	assert.equal(rowEl(b, "s-1").querySelector(".board-age")!.textContent, "24m ago");
	fillBoard(b as never, net([...ROWS, row({ session: "s-9", main: "late", now: "new line" })]), false, NOW + 12 * MIN);
	assert.equal(rowEl(b, "s-9").querySelector(".board-now")!.textContent, "new line");
	assert.equal(rowEl(b, "s-1").querySelector(".board-items")!.hasAttribute("open"), true, "the fold the boss opened stays open");
});

test("the result of an Ask is brought into view: the row list scrolls back to its top, where the note is (VR-F001)", async () => {
	reset();
	io.post = async () => ({ ok: false, status: 409, body: { reason: "The session is busy." } });
	const b = box();
	fillBoard(b as never, net());
	const rows = b.querySelector(".board-rows") as El & { scrollTop: number };
	rows.scrollTop = 400; // the boss scrolled down to a row below the first two
	(rowEl(b, "s-4").querySelector(".board-ask") as El).click();
	await until(() => b.querySelector(".board-note")!.textContent === "The session is busy.", "the note");
	assert.equal(rows.scrollTop, 0, "the note at the list's top is in view");
});
