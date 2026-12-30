import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { Net } from "../src/net.ts";
import type { LinesView } from "../src/lineview.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { formatRoute } from "../gui/router.ts";
import { overwriteGetLocale } from "../gui/paraglide/runtime.js";

// The roster of the resource lines on the page (gui/roster.ts), its button and each session's place on its card (gui/turnplace.ts), on the fake document. The states of the demo (gui/demo-lines.ts) are the fixtures.

sessionGlobals();
let locale: "zh-TW" | "en" = "zh-TW";
overwriteGetLocale(() => locale);
Object.assign(document, { createComment: () => new El("#comment") });
Object.assign(El.prototype, { showModal(this: El) { this.setAttribute("open", ""); }, close(this: El) { if (this.hasAttribute("open")) (this.removeAttribute("open"), this.dispatchEvent({ type: "close" })); } });
Object.defineProperty(El.prototype, "open", { configurable: true, get(this: El) { return this.hasAttribute("open"); } });
const { mountRoster, mountRosterSheet } = await import("../gui/roster.ts"), { demoLines } = await import("../gui/demo-lines.ts"), { mountRosterButton, sayPlace } = await import("../gui/turnplace.ts"), { baseEl, fillBase, useTurns } = await import("../gui/render.ts");
beforeEach(() => { locale = "zh-TW"; page.body.replaceChildren(); page.focused = undefined; });

const MIN = 60_000, NOW = new Date(2026, 11, 24, 10, 0).getTime(), later = () => new Promise<void>((done) => setImmediate(done));
const unit = (key: string, name: string) => ({ id: key, key, control: true, name, role: "main", mark: "working", subs: [] });
const net = (lines: LinesView | undefined) => ({ bases: [{ id: "w1", label: "Harbor", mark: "working", tower: null, tabs: [{ id: "t", label: "t", units: [unit("a1", "billing-main"), unit("b1", "checkout-main")] }], outposts: [], outside: [] }], ...(lines ? { lines } : {}) }) as unknown as Net;
function desk(lines: LinesView | undefined) {
	const posts: [string, unknown][] = [], asked: string[] = [], offered: string[][] = [];
	const w = { now: NOW, answers: [] as (string | undefined)[], reply: { ok: true, status: 200, body: {} } as { ok: boolean; status: number; body: Record<string, unknown> }, tick: () => {}, ticking: false };
	const io = {
		now: () => w.now, every: (fn: () => void) => ((w.tick = fn), (w.ticking = true)), stop: () => void (w.ticking = false),
		choose: async (text: string, choices: { label: string; value: string }[]) => (asked.push(text), offered.push(choices.map((c) => c.value)), w.answers.shift()) as never,
		post: async (path: string, body: Record<string, unknown>) => (posts.push([path, body]), w.reply),
	};
	const roster = mountRoster(io), el = roster.el as unknown as El;
	page.body.append(el);
	roster.net(net(lines));
	roster.show(true);
	const has = (name: string, at: El = el) => at.find((x) => x.classes.has(name)), button = (label: string) => el.find((x) => x.tag === "button" && (x.getAttribute("aria-label") ?? "").includes(label))[0]!;
	return Object.assign(w, { io, roster, el, posts, asked, offered, has, button, text: (name: string) => has(name).map((x) => x.textContent), section: (name: string) => el.find((x) => x.dataset.line === name)[0]! });
}
const lineOf = (d: ReturnType<typeof desk>, name: string) => d.section(name).textContent;

test("a line says who has the turn, for how long against what was said, who waits in which order, and why each stands there", () => {
	const d = desk(demoLines("busy", NOW)), box2 = d.section("box2"), turn = d.has("ln-turn", box2)[0]!.textContent;
	for (const part of ["帳務結算完整驗收", "billing-main", "已經用了 12 分鐘", "預計 20 到 35 分鐘", "最多 53 分鐘", "同時做「帳務報表快照」"]) assert.ok(turn.includes(part), `${part} in ${turn}`);
	const waits = d.has("ln-wait", box2);
	assert.deepEqual(waits.map((x) => [d.has("ln-place", x)[0]!.textContent, x.find((y) => y.tag === "h4")[0]!.textContent]), [["1", "結帳頁冒煙測試"], ["2", "升級前備份檢查"], ["3", "匯入十一月訂單"], ["–", "帳務報表快照"], ["–", "採石場資料盤點"]]);
	assert.match(waits[0]!.textContent, /大約 8 到 23 分鐘後輪到.*插隊：客戶付不了款/);
	assert.match(waits[1]!.textContent, /你把它排到「匯入十一月訂單」前面/);
	assert.match(waits[3]!.textContent, /和「帳務結算完整驗收」一起做/);
	assert.doesNotMatch(waits[3]!.textContent, /輪到/, "it has no turn of its own to wait for");
	assert.match(waits[4]!.textContent, /15:00 以後才開始/);
	assert.match(d.has("ln-related", box2)[0]!.textContent, /都提到 orders-2026-11/);
	assert.match(d.has("ln-past", box2)[0]!.textContent, /退款流程測試失敗用了 26 分鐘，預計 10 到 20 分鐘/);
	assert.match(lineOf(d, "test-db"), /可以同時用 2 件/);
	assert.match(lineOf(d, "test-db"), /比預計久/);
	assert.match(lineOf(d, "ci-runner"), /空著/);
	assert.match(d.has("ln-heavy")[0]!.textContent, /3 個名額用了 2 個.*web vitest/);
	const link = box2.find((x) => x.tag === "a")[0]!;
	assert.deepEqual([link.dataset.route, link.getAttribute("aria-label")], [formatRoute({ view: "session", ws: "w1", key: "a1" }), "開啟 billing-main"]);
});

test("a hold on heavy work is one line above the heavy jobs: whose, what, why and until when; an entry it stops has no place and no forecast", () => {
	const hold = { id: "ab12cd34", name: "sb-lead", why: "磁碟快滿了", scope: "all" as const, until: NOW + 90 * MIN }, quiet = demoLines("empty", NOW), busy = demoLines("busy", NOW);
	assert.match(desk({ ...quiet, heavy: { ...quiet.heavy!, holds: [hold] } }).has("ln-heavy")[0]!.textContent, /sb-lead 暫停了所有吃重工作，最晚到 11:30：磁碟快滿了/);
	assert.match(desk({ ...quiet, heavy: { ...quiet.heavy!, holds: [{ ...hold, boss: true, scope: "test" }] } }).has("ln-heavy")[0]!.textContent, /你暫停了測試，最晚到 11:30/);
	assert.match(desk({ ...quiet, heavy: { ...quiet.heavy!, holds: [{ ...hold, boss: true, extended: { name: "sb-lead", was: 0 } }] } }).has("ln-heavy")[0]!.textContent, /你暫停了所有吃重工作，最晚到 11:30：磁碟快滿了（由 sb-lead 延長）/);
	const [box2, ...rest] = busy.lines, d = desk({ lines: [{ ...box2!, waiters: box2!.waiters.map((w, i) => (i ? w : { ...w, held: hold.id })) }, ...rest], heavy: { ...busy.heavy!, holds: [hold] } }), first = d.has("ln-wait", d.section("box2"))[0]!;
	assert.equal(d.has("ln-place", first)[0]!.textContent, "–");
	assert.match(first.textContent, /等吃重工作恢復才開始/);
	assert.doesNotMatch(first.textContent, /輪到/);
});

test("a heavy job that sleeps says for how long, and that its place is lent: it takes none then", () => {
	const busy = demoLines("busy", NOW), [first, ...rest] = busy.heavy!.holders, seen = (lent: boolean) => desk({ ...busy, heavy: { ...busy.heavy!, holders: [{ ...first!, asleep: { since: NOW - 14 * MIN, lent } }, ...rest] } }).has("ln-heavy")[0]!.textContent;
	assert.match(seen(true), /3 個名額用了 1 個.*已經 14 分鐘沒有動靜，名額先讓給下一個/);
	assert.match(seen(false), /3 個名額用了 2 個.*已經 14 分鐘沒有動靜(?!，)/);
	locale = "en";
	assert.match(seen(true), /asleep for 14 min, its place is lent/);
});

test("one line when nothing is held and nobody waits; a server with no lines says the same", () => {
	assert.deepEqual(desk(demoLines("empty", NOW)).el.find((x) => x.classes.has("ln-body"))[0]!.textContent, "目前沒有人在用共用資源，也沒有人在等。");
	assert.deepEqual(desk(undefined).text("ln-empty").length, 1);
	assert.equal(desk({ lines: [] }).text("ln-empty").length, 1);
});

test("a paused line says who paused it, why, and what ends that; no forecast stands while nobody knows", () => {
	const d = desk(demoLines("paused", NOW));
	assert.equal(d.has("ln-paused", d.section("box2"))[0]!.textContent, "你暫停了：磁碟更換中10:42 自動繼續");
	assert.equal(d.has("ln-paused", d.section("test-db"))[0]!.textContent, "已暫停：等備份還原確認要有人按「繼續」才會往下");
	assert.match(d.has("ln-wait", d.section("test-db"))[0]!.textContent, /暫停中，還不知道何時輪到/);
});

test("a turn over its limit says so, and what to do once nobody answered; a command over its range is only late", () => {
	const d = desk(demoLines("over", NOW));
	assert.match(d.has("ln-turn", d.section("test-db"))[0]!.textContent, /超過上限 11 分鐘問過它了，一直沒有回答/);
	assert.deepEqual([d.section("test-db").hasAttribute("data-needs"), d.section("box2").hasAttribute("data-needs")], [true, false]);
	assert.match(lineOf(d, "box2"), /比預計久.*最多再 12 分鐘就輪到/);
});

test("every control has its own name, which says what it acts on; English has the same facts", () => {
	const d = desk(demoLines("long", NOW)), names = d.el.find((x) => x.tag === "button").map((x) => x.getAttribute("aria-label")!);
	assert.equal(new Set(names).size, names.length);
	assert.equal(d.has("ln-wait", d.section("staging-windows-build-server-02")).length, 12);
	locale = "en";
	const e = desk(demoLines("busy", NOW));
	assert.match(lineOf(e, "box2"), /for 12 min.*expected 20–35 min.*jumped the line: customers cannot pay/);
	assert.ok(e.button("Stop “Billing close, full acceptance” on box2"));
});

test("moving: to the front, one earlier, one later; each names the entries he saw, and none offers a way that is not there", async () => {
	const d = desk(demoLines("busy", NOW)), id = Object.fromEntries((demoLines("busy", NOW).lines[0]!.waiters).map((w) => [w.entry.what, w.entry.id]));
	const go = async (what: string, ...answers: string[]) => { d.answers.push(...answers); d.button(`調整「${what}」`).click(); await later(); return d.posts.at(-1); };
	assert.deepEqual(await go("匯入十一月訂單", "first"), ["line/move", { line: "box2", entry: id["匯入十一月訂單"], first: true }]);
	assert.deepEqual(await go("匯入十一月訂單", "earlier"), ["line/move", { line: "box2", entry: id["匯入十一月訂單"], before: id["升級前備份檢查"] }]);
	assert.deepEqual(await go("結帳頁冒煙測試", "later"), ["line/move", { line: "box2", entry: id["升級前備份檢查"], before: id["結帳頁冒煙測試"] }]);
	assert.deepEqual(d.offered, [["first", "earlier", "later", "drop"], ["first", "earlier", "later", "drop"], ["later", "drop"]]);
	assert.deepEqual(d.text("ln-status"), ["順序改好了。"]);
	await go("結帳頁冒煙測試", "drop");
	assert.equal(d.posts.length, 3, "a take-off is asked a second time");
	assert.deepEqual(await go("結帳頁冒煙測試", "drop", "drop"), ["line/drop", { line: "box2", entry: id["結帳頁冒煙測試"] }]);
});

test("a stop asks first, in the words of what it does to a program and to a joined session, and nothing is sent when he cancels", async () => {
	const d = desk(demoLines("busy", NOW));
	d.button("停止 box2").click();
	await later();
	assert.deepEqual([d.posts, d.asked.length], [[], 1]);
	assert.match(d.asked[0]!, /程式會中途結束/);
	d.answers.push("stop");
	d.button("停止 test-db").click();
	await later();
	assert.match(d.asked[1]!, /已經在上面跑的東西 sb 不會幫忙停掉/);
	assert.equal(d.posts[0]![0], "line/stop");
	d.reply = { ok: false, status: 409, body: { error: "changed", reason: "The line changed" } };
	d.answers.push("stop");
	d.button("停止 box2").click();
	await later();
	assert.match(d.text("ln-status")[0]!, /剛剛有變動/);
	assert.ok(d.has("ln-status")[0]!.hasAttribute("data-bad"));
});

test("a pause takes a time and a reason he may leave out; going on needs neither", async () => {
	const d = desk(demoLines("busy", NOW)), dialog = () => page.body.find((x) => x.tag === "dialog")[0];
	d.button("暫停 box2").click();
	const form = dialog()!.find((x) => x.tag === "form")[0]!;
	form.find((x) => x.tag === "select")[0]!.value = "60";
	form.find((x) => x.tag === "input")[0]!.value = "  換磁碟 ";
	for (const on of form.handlers.submit!) on({ preventDefault() {} });
	await later();
	assert.deepEqual([d.posts, dialog()], [[["line/pause", { line: "box2", why: "換磁碟", minutes: 60 }]], undefined]);
	d.button("暫停 box2").click();
	dialog()!.find((x) => x.classes.has("later"))[0]!.click();
	await later();
	assert.equal(d.posts.length, 1, "cancelled");
	const p = desk(demoLines("paused", NOW));
	p.button("讓 box2 繼續").click();
	await later();
	assert.deepEqual([p.posts, p.asked], [[["line/resume", { line: "box2" }]], []]);
});

test("while a question is open the roster stays as he saw it; then it is drawn, with the focus on the control he used", async () => {
	const d = desk(demoLines("busy", NOW));
	let answer!: (v: undefined) => void;
	d.io.choose = () => new Promise<never>((done) => (answer = done as never));
	const stop = d.button("停止 box2"), asked = lineOf(d, "test-db");
	stop.focus();
	stop.click();
	d.roster.net(net(demoLines("over", NOW)));
	assert.equal(lineOf(d, "test-db"), asked);
	answer(undefined);
	await later();
	assert.match(lineOf(d, "test-db"), /超過上限/);
	assert.equal(page.activeElement, d.button("停止 box2"));
});

test("the times move by themselves while it is seen, with no request; an unchanged snapshot redraws nothing, and a hidden roster rests", () => {
	const lines = demoLines("one", NOW), d = desk(lines), turn = () => d.has("ln-turn")[0]!, first = turn();
	d.button("停止 box2").focus();
	d.roster.net(net(structuredClone(lines)));
	assert.equal(turn(), first);
	d.now += 3 * MIN;
	d.tick();
	assert.match(turn().textContent, /已經用了 15 分鐘/);
	assert.equal(page.activeElement, d.button("停止 box2"), "the keyboard stays where it was");
	d.roster.show(false);
	assert.equal(d.ticking, false);
	assert.deepEqual(d.posts, []);
});

test("a redraw leaves alone what stays: the focus on every kind of control and a press in progress keep their element, and nothing is focused anew", () => {
	const d = desk(demoLines("busy", NOW)), marks = d.el.find((x) => x.dataset.mark !== undefined);
	assert.deepEqual(d.el.find((x) => ["a", "button", "summary"].includes(x.tag)).filter((x) => x.dataset.mark === undefined), [], "every control can be found again");
	assert.equal(new Set(marks.map((x) => x.dataset.mark!)).size, marks.length);
	let focused = 0;
	for (const at of [marks.find((x) => x.tag === "a")!, d.has("ln-heavy")[0]!.find((x) => x.tag === "a")[0]!, d.button("停止 box2"), d.button("調整「匯入十一月訂單」")]) {
		at.focus();
		d.el.handlers.focusin = [() => void focused++];
		for (let i = 0; i < 5; i++) (d.now += 15_000, d.tick());
		assert.deepEqual([page.activeElement === at, at.isConnected, focused], [true, true, 0], at.dataset.mark!);
		d.el.handlers.focusin = [];
	}
	assert.match(d.has("ln-turn")[0]!.textContent, /已經用了 17 分鐘/);
});

test("a control that stays acts on the line as it is now, and one that goes leaves the focus on its own line", async () => {
	const lines = demoLines("busy", NOW), d = desk(lines), next = structuredClone(lines), box2 = next.lines[0]!, [smoke, check, load] = box2.waiters, button = d.button("調整「匯入十一月訂單」");
	box2.waiters.splice(0, 3, check!, smoke!, load!);
	d.roster.net(net(next));
	assert.equal(d.button("調整「匯入十一月訂單」"), button);
	d.answers.push("earlier");
	button.click();
	await later();
	assert.deepEqual(d.posts.at(-1)![1], { line: "box2", entry: load!.entry.id, before: smoke!.entry.id });
	next.lines.reverse();
	d.roster.net(net(structuredClone(next)));
	const last = d.button("調整「匯入十一月訂單」");
	last.focus();
	d.answers.push("drop", "drop");
	last.click();
	await later();
	box2.waiters.splice(2, 1);
	d.roster.net(net(structuredClone(next)));
	assert.equal(page.activeElement, d.button("暫停 box2"), "not the first line of the page");
});

test("behind a turn over its limit that nobody answers for, no time is promised; another turn at once still brings one", () => {
	const d = desk(demoLines("over", NOW)), waits = d.has("ln-wait", d.section("test-db")).map((x) => x.textContent);
	for (const text of waits) assert.match(text, /超過上限的那件結束後才會輪到/);
	assert.doesNotMatch(lineOf(d, "test-db"), /隨時|分鐘後輪到/);
	const lines = demoLines("over", NOW), db = lines.lines[0]!, own = structuredClone(db.waiters[1]!);
	db.width = 2;
	db.holders.push({ ...structuredClone(lines.lines[1]!.holders[0]!), k: 2 });
	Object.assign(own.entry, { id: "d33000bb", what: "接在後面", after: { entry: db.holders[0]!.entry!.id } });
	db.waiters.push({ ...own, unmet: true });
	const two = desk(lines), said = two.has("ln-wait", two.section("test-db")).map((x) => x.textContent);
	assert.match(said[0]!, /最多再 12 分鐘就輪到/);
	assert.match(said[2]!, /超過上限的那件結束後才會輪到/);
	locale = "en";
	assert.match(lineOf(desk(demoLines("over", NOW)), "test-db"), /its turn comes once the turn over its limit ends/);
});

test("an end this page does not know is only said to have ended", () => {
	const lines = demoLines("one", NOW);
	Object.assign(lines.lines[0]!.past[0]!, { end: "paused-by-a-newer-sb" });
	assert.match(desk(lines).has("ln-past")[0]!.textContent, /發票匯出比對已結束用了 13 分鐘/);
});

test("the sheet gives the focus back to what opened it, and the way to a session closes it", () => {
	const d = desk(undefined), from = new El("button");
	page.body.append(from);
	const sheet = mountRosterSheet(d.io), dialog = page.body.find((x) => x.tag === "dialog")[0]!;
	sheet.net(net(demoLines("one", NOW)));
	sheet.open(from as unknown as HTMLElement);
	assert.ok(dialog.hasAttribute("open"));
	dialog.find((x) => x.tag === "a")[0]!.click();
	assert.deepEqual([dialog.hasAttribute("open"), page.activeElement], [false, from]);
});

test("the button is there while the server keeps lines, and counts only the turns nobody answers for, also when the time alone brings one", () => {
	const button = new El("button"), timers: [() => void, number][] = [];
	button.append(new El("span"), new El("b"));
	let now = NOW, changed = 0;
	const b = mountRosterButton(button as unknown as HTMLElement, { now: () => now, later: (fn, ms) => timers.push([fn, ms]), cancel: () => {}, changed: () => void changed++ }), badge = () => button.find((x) => x.tag === "b")[0]!;
	b.net({});
	assert.equal(button.hidden, true);
	b.net({ lines: demoLines("busy", NOW) });
	assert.deepEqual([button.hidden, badge().hidden, button.getAttribute("aria-label"), b.needs()], [false, true, "排隊清冊", false]);
	const over = demoLines("over", NOW);
	b.net({ lines: over });
	assert.deepEqual([badge().hidden, badge().textContent, button.getAttribute("aria-label")], [false, "1", "排隊清冊：1 件超過上限又沒回答"]);
	over.lines[0]!.holders[0]!.entry!.asked = NOW - 2 * MIN;
	b.net({ lines: over });
	assert.deepEqual([b.needs(), timers.at(-1)![1]], [false, 3 * MIN]);
	now += 3 * MIN;
	timers.at(-1)![0]();
	assert.deepEqual([b.needs(), changed], [true, 1]);
});

test("a session's card says its place in one line, the nearest first; a session in no line has none", () => {
	useTurns({ lines: demoLines("busy", NOW) });
	const el = baseEl() as unknown as El;
	fillBase(el as unknown as HTMLElement, net(undefined).bases[0]!, {});
	assert.deepEqual(el.find((x) => x.classes.has("turn")).map((x) => [x.hidden, x.textContent]), [[false, "使用 box2 中"], [false, "box2 第 1 位"]]);
	useTurns({});
	fillBase(el as unknown as HTMLElement, net(undefined).bases[0]!, {});
	assert.ok(el.find((x) => x.classes.has("turn")).every((x) => x.hidden));
	assert.equal(sayPlace([{ line: "db", at: "offered" }, { line: "box2", at: "waiting" }]), "輪到用 db +1");
});

test("a turn he stopped says it is ending, and offers no second stop; one that is only offered can be taken back", () => {
	const lines = demoLines("busy", NOW), turn = lines.lines[0]!.holders[0]!.entry!;
	turn.stop = NOW;
	const d = desk(lines);
	assert.match(d.has("ln-turn", d.section("box2"))[0]!.textContent, /你已停止它，程式正在結束/);
	assert.equal(d.button("停止 box2"), undefined);
	const offered = demoLines("one", NOW), e = offered.lines[0]!.holders[0]!.entry!;
	Object.assign(e, { kind: "join", state: "offered", startedAt: undefined });
	const o = desk(offered);
	assert.match(o.has("ln-turn")[0]!.textContent, /輪到它了，還沒開始/);
	assert.ok(o.button("停止 box2"));
});

test("an entry that left and stays only until its session is told is no waiter: no place, no count, nothing to move", () => {
	const lines = demoLines("busy", NOW), box2 = lines.lines.find((l) => l.line === "box2")!, first = box2.waiters[0]!, count = box2.waiters.length;
	Object.assign(first, { kept: true, parted: true });
	const d = desk(lines), at = d.section("box2");
	assert.deepEqual([d.has("ln-wait", at).length, d.has("ln-count", at)[0]!.textContent], [count - 1, `${count - 1} 件在等`]);
	assert.equal(d.has("ln-place", at)[0]!.textContent, "1");
	assert.equal(d.button("調整「結帳頁冒煙測試」"), undefined);
	assert.match(at.textContent, /「結帳頁冒煙測試」已經離開，只等 sb 通知它/);
});

test("a move beside a booking that is still ahead says that the booking has its time all the same (review F003)", async () => {
	const lines = demoLines("busy", NOW), d = desk(lines), what = lines.lines[0]!.waiters[1]!.entry.what;
	d.reply = { ok: true, status: 200, body: { done: true, booked: { what: "發版", at: new Date(2026, 11, 24, 15, 30).getTime() } } };
	d.answers.push("first");
	d.button(`調整「${what}」`).click();
	await later();
	assert.match(d.text("ln-status")[0]!, /^順序改好了。「發版」預約了 .*15:30，到時仍然排第一。$/);
});

test("a booking says its time, in one line, and what would run into it says after what it goes", () => {
	const lines = demoLines("busy", NOW), box2 = lines.lines.find((l) => l.line === "box2")!, release = box2.waiters.at(-1)!, long = box2.waiters[2]!, at = new Date(2026, 11, 24, 15, 30).getTime();
	Object.assign(release.entry, { booked: at, after: { at } });
	long.barred = release.entry.id;
	const waits = (d: ReturnType<typeof desk>) => d.has("ln-wait", d.section("box2")).map((x) => [d.has("ln-place", x)[0]!.textContent, d.has("ln-notes", x).map((y) => y.textContent).join()]);
	const zh = waits(desk(lines));
	assert.deepEqual([zh[4], zh[2]], [["–", "預約 15:30 開始"], ["–", "等「採石場資料盤點」結束"]]);
	locale = "en";
	assert.deepEqual(waits(desk(lines))[4], ["–", "booked for 15:30"]);
});

test("the roster says why a short entry goes first and why one counts as long, and lists a kept place last with no one earlier or later to choose", async () => {
	const lines = demoLines("busy", NOW), l = lines.lines.find((x) => x.line === "box2")!, [first] = l.waiters, like = (id: string, what: string) => ({ ...first!.entry, id, what, urgent: undefined, pin: undefined, est: { low: MIN, high: 3 * MIN } });
	l.waiters = [{ entry: like("k", "停下的檢查"), kept: true, base: 0 }, { entry: like("s", "短檢查"), short: true, jumped: true, base: 2 }, { entry: like("o", "說短其實長"), overran: { low: 4 * MIN, high: 6 * MIN }, base: 1 }];
	const d = desk(lines), waits = d.has("ln-wait", d.section("box2")), names = waits.map((x) => x.find((y) => y.tag === "h4")[0]!.textContent);
	assert.deepEqual(names, ["短檢查", "說短其實長", "停下的檢查"]);
	assert.match(waits[0]!.textContent, /時間短，排在較長的前面/);
	assert.match(waits[1]!.textContent, /算作較長的：最近幾次用了 4 到 6 分鐘/);
	assert.match(waits[2]!.textContent, /位置先保留一陣子/);
	d.button("調整「停下的檢查」").click();
	await later();
	assert.ok(!d.offered[0]!.some((x) => x === "earlier" || x === "later"), String(d.offered[0]));
});
