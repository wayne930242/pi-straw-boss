import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import type { Away, AwayLook, AwayRow } from "../src/contracts/pause.ts";
import type { Base, Net, Unit } from "../src/contracts/snapshot.ts";
import { mountAde } from "../gui/ade.ts";
import { wakeFoot } from "../gui/adeaway.ts";
import { whenOf } from "../gui/aderest.ts";
import { putFacts, STATES, stateOf } from "../gui/adestate.ts";
import { popped } from "../gui/backstack.ts";
import { m } from "../gui/paraglide/messages.js";
import { metWords, waitWords } from "../gui/paused.ts";
import { conditionWords } from "../gui/pausewords.ts";
import { shutSheets } from "../gui/psheet.ts";
import { formatRoute, type Route } from "../gui/router.ts";
import { NO_PAGES } from "./ade-pages.ts";
import { scopedRulesOf } from "./css-rules.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { fakeHistory, rest } from "./fake-history.ts";
import { pauseAway, pauseLook, pauseSamples } from "./pause-samples.ts";

// 掛起 on ADE's page (docs/specs/2027-01-01-one-pause.md, sections 1, 2, 8): the door 「掛起 n」 in the list's foot (gui/adefoot.ts) and ⋯ (gui/pausedoor.ts), the pane (gui/paused.ts), the words they share with the foot of a paused conversation (gui/pausewords.ts),
// and the list at the left without paused work, over the made-up rows of tests/pause-samples.ts.
sessionGlobals();
const kept = new Map<string, string>(), START = new Date(2027, 0, 14, 14, 20).getTime(), at = { now: START };
Object.assign(globalThis, {
	sessionStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
	getSelection: () => null,
});
const root = new El("html");
Object.assign(page, { documentElement: root, createComment: () => new El("#comment") });
const tick = async () => { for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r)); };

const HOUR = 3_600_000, DAY = 24 * HOUR;
type Width = "full" | "near" | "wide" | "middle" | "phone";
const WIDE = { full: 1500, near: 1499, wide: 1440, middle: 900, phone: 390 };
type Call = { path: string; body?: Record<string, unknown> };
type Reply = { status: number; body: Record<string, unknown> };

const unit = (key: string, o: Partial<Unit> = {}): Unit => ({ id: key, key, control: true, name: key, role: "main", mark: "working", subs: [], ...o });
const bases = (): Base[] => [{ id: "wA", label: "acme-web", mark: "idle", tower: null, tabs: [{ id: "wA:t", label: "t", units: [unit("home")] }], outposts: [], outside: [] }];
const lookOf = (away: Away, session: string): AwayLook => {
	if (session === "sample-long") return pauseLook(at.now);
	const row = [...away.needs, ...away.rows].find((r) => r.session === session)!;
	return { ...row, file: "/home/acme/sessions/sample.jsonl", folder: "/home/acme/web", waits: [], todos: [] };
};
const hiddenIn = (el: El) => { for (let x: El | undefined = el; x; x = x.parent) if (x.hidden || x.hasAttribute("hidden")) return true; return false; };

/** A page of the list's with nothing in it. */
const standIn = (cls: string) => ({ stand, gone }: { stand(page: HTMLElement): void; gone(): void }) => {
	const el = Object.assign(new El("section"), { className: `${cls} ade-sheet` }), leave = (): undefined => { el.remove(); gone(); };
	stand(el as never);
	return { el: el as never, leave, away: leave, unfold: () => undefined, changed: () => undefined, escape: () => (leave(), true) };
};

interface Setup { away?: Away | null; width?: Width; stored?: Record<string, string> }
/** ADE as main.ts drives it, with the pane's own loader and a server of the test's: `reply` stands before it, and `null` never comes. */
async function world(t: TestContext, { away = pauseAway(at.now), width = "wide", stored = {} }: Setup = {}) {
	t.mock.timers.reset(); // a test may open several, one after another
	t.mock.timers.enable({ apis: ["setTimeout"] });
	kept.clear();
	root.dataset.mode = "ade";
	delete page.body.dataset.stale;
	const turned = new Set<() => void>(), w = { width }, listeners = { addEventListener: (_: string, f: () => void) => turned.add(f), removeEventListener: (_: string, f: () => void) => turned.delete(f) };
	Object.assign(globalThis, { matchMedia: (q: string) => ({ get matches() { return WIDE[w.width] <= Number(/max-width: (\d+)px/.exec(q)?.[1] ?? 0); }, ...listeners }) });
	const shell = new El("div"), stage = Object.assign(new El("div"), { id: "stage" }), head = Object.assign(new El("header"), { className: "comms-head" }), info = Object.assign(new El("button"), { className: "head-info" });
	let informed = 0, loads = 0;
	info.onclick = () => void informed++;
	head.append(info);
	stage.append(head);
	page.body.replaceChildren(shell);
	page.focused = undefined;
	shell.append(stage);
	const net: Net = { bases: bases(), ...(away ? { away: structuredClone(away) } : {}) }, store = new Map(Object.entries(stored)), calls: Call[] = [];
	const it = { reply: undefined as ((c: Call) => Reply | null | undefined | Promise<Reply>) | undefined, route: { view: "agent", agent: "home" } as Route };
	const ask = async (path: string, body?: Record<string, unknown>) => {
		const call = { path, ...(body && { body: structuredClone(body) }) };
		calls.push(call);
		const own = await it.reply?.(call), session = String(body?.session);
		const usual = (): Reply => path === "board/look" ? { status: 200, body: { look: lookOf(net.away!, session) } } : path === "board/pause" ? { status: 200, body: { accepted: true, hold: { at: at.now, ...(body?.until === undefined ? {} : { until: body.until }), due: at.now + DAY } } } : { status: 200, body: { accepted: true, status: "asked" } };
		const got = own === null ? undefined : (own ?? usual());
		if (!got) throw new TypeError("no answer");
		return { ok: got.status < 400, ...got };
	};
	const ade = mountAde({
		...NO_PAGES, shell: shell as never, store: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) }, go: (r) => ((it.route = r), draw()),
		embed: async () => () => {}, info: { open: () => false, close() {} }, now: () => at.now,
		loadRules: async () => standIn("ru-page"), loadMachines: async () => standIn("mx-page"), loadTools: async () => () => ({ close() {}, back: () => false }) as never,
		loadPaused: async () => { loads++; const { mountPaused } = await import("../gui/paused.ts"); return (deps) => mountPaused({ ...deps, post: ask, now: () => at.now }); },
	});
	const draw = (on = true) => ade.draw(on, net, it.route, it.route.view === "session" ? it.route : { view: "session", ws: "wA", key: "home" });
	draw();
	await tick();
	t.after(() => draw(false));
	const all = (s: string) => page.body.querySelectorAll(s), part = (s: string) => { const el = page.body.querySelector(s); assert.ok(el, `Missing ${s}`); return el; };
	const texts = (s: string) => all(s).map((x) => x.textContent);
	const door = () => part(".pz-door");
	const open = async () => { door().click(); await tick(); };
	const row = (session: string) => { const el = all(".pz-row").find((x) => x.dataset.session === session); assert.ok(el, `no row ${session} among ${all(".pz-row").map((x) => x.dataset.session).join(" ")}`); return el; };
	const group = (name: string) => part(`[data-group="${name}"]`).querySelectorAll(".pz-row").map((x) => x.dataset.session);
	const buttons = (within = ".pz") => part(within).querySelectorAll("button").filter((b) => !hiddenIn(b)).map((b) => b.textContent);
	/** Presses what has these words in the pane, or in a part of it. */
	const press = async (words: string, within: El | string = ".pz") => {
		const box = typeof within === "string" ? part(within) : within, b = box.querySelectorAll("button").find((x) => !hiddenIn(x) && x.textContent === words);
		assert.ok(b, `no button «${words}» among ${box.querySelectorAll("button").map((x) => x.textContent).join(" | ")}`);
		b.focus();
		b.click();
		await tick();
		return b;
	};
	const opened = async (session: string) => { if (!page.body.querySelector(".pz") || hiddenIn(part(".pz"))) await open(); row(session).querySelector(".pz-name")!.click(); await tick(); };
	return {
		it, ade, net, shell, calls, store, all, part, texts, door, open, row, group, buttons, press, opened, draw,
		informed: () => informed, loads: () => loads,
		acts: () => calls.filter((c) => c.path !== "board/look"),
		/** The next snapshot, as the test has set it. */
		snap: async () => { draw(); await tick(); },
		/** sb is gone or back, as the page is told. */
		stale: async (on: boolean) => { page.body.dataset.stale = String(on); draw(); await tick(); },
		rowOf: (session: string) => [...net.away!.needs, ...net.away!.rows].find((r) => r.session === session)!,
		shown: () => Boolean(page.body.querySelector(".pz")) && !hiddenIn(page.body.querySelector(".pz")!),
	};
}

// ---------- the door ----------
test("on a phone the first press holds when a snapshot lands while the pane still loads; one left open before a reload stays shut", async (t) => {
	const w = await world(t, { width: "phone" });
	w.door().click();
	w.draw();
	await tick();
	assert.equal(w.shown(), true);
	const again = await world(t, { width: "phone", stored: Object.fromEntries(w.store) });
	assert.equal(again.shown(), false);
});

test("the door says how much is paused, waiting and with a condition alike; none: 掛起 alone", async (t) => {
	const w = await world(t);
	assert.equal(w.door().textContent, `${m.pu_door()} 10`);
	assert.equal(w.door().getAttribute("aria-pressed"), "false");
	const none = await world(t, { away: null });
	assert.equal(none.door().textContent, m.pu_door());
	const closedOnly = await world(t, { away: { needs: [], rows: [], closed: pauseAway(at.now).closed, room: 0 } });
	assert.equal(closedOnly.door().textContent, m.pu_door(), "a tab that closed by itself is not paused");
});

test("the door has room for two digits in the foot; a phone's bar says them all", async (t) => {
	const many = (n: number): Away => ({ needs: [], rows: Array.from({ length: n }, (_, i) => ({ ...pauseSamples(at.now).link, session: `s${i}` })), closed: [], room: 0 });
	for (const [n, said] of [[99, "99"], [120, "99+"]] as const) assert.equal((await world(t, { away: many(n) })).door().textContent, `${m.pu_door()} ${said}`);
	const phone = await world(t, { away: many(120), width: "phone" });
	assert.ok(phone.part('.ade-bar [data-act="paused"]').textContent.endsWith(`${m.pu_door()} 120`));
});

test("資訊 stands under the ⋯ at the top right, alone there, and presses what the conversation's button did", async (t) => {
	const w = await world(t), more = w.part(".pz-more"), pop = w.part(".pz-doors").querySelector("[popover]")!;
	assert.equal(more.getAttribute("popovertarget"), pop.id);
	assert.equal(w.part(".pz-doors").querySelector(".pz-door"), null, "the door is in the list's foot");
	assert.deepEqual(pop.querySelectorAll("button").map((b) => b.textContent), [m.ade_info()], "資訊 alone: a running main cannot be paused yet");
	pop.querySelector("button")!.click();
	assert.equal(w.informed(), 1);
});

test("the door stands in the foot of the list, wherever the list stands: also with no agent, not under the toolbox nor on the settings page", async (t) => {
	const w = await world(t);
	w.ade.draw(true, { ...w.net, bases: [] }, { view: "map" }, { view: "map" });
	assert.equal(hiddenIn(w.door()), false, "no agent open");
	assert.equal(w.part(".ade-start").hidden, false);
	await w.snap();
	await w.ade.openTools();
	assert.equal(hiddenIn(w.door()), true, "the toolbox takes the list's place");
	w.draw(false);
	assert.equal(hiddenIn(w.door()), true);
});

test("nothing of the pane loads before the door is pressed; a second press shuts it, and it opens again after a reload", async (t) => {
	const w = await world(t);
	assert.equal(w.loads(), 0);
	await w.open();
	assert.equal(w.loads(), 1);
	assert.equal(w.shown(), true);
	assert.equal(w.door().getAttribute("aria-pressed"), "true");
	assert.equal(w.shell.getAttribute("data-pane"), "");
	await w.open();
	assert.equal(w.shown(), false);
	assert.equal(w.door().getAttribute("aria-pressed"), "false");
	assert.equal(w.shell.getAttribute("data-pane"), null);
	await w.open();
	const again = await world(t, { stored: Object.fromEntries(w.store) });
	assert.equal(again.shown(), true);
	assert.equal(again.loads(), 1);
});

// ---------- the pane ----------
test("two groups with counts, needs and rows in one list in the contract's order; an empty group is not drawn", async (t) => {
	const w = await world(t);
	await w.open();
	assert.equal(w.part(".pz h2").textContent, m.pu_door());
	assert.deepEqual(w.texts(".pz-list h3"), [m.pu_wait(), m.pu_cond()]);
	// ade.css hides `.pz-info` (資訊's places) on the toolbox and such pages, where the pane's rows have to stay whole.
	assert.equal(w.part(".pz").querySelectorAll(".pz-info, .pz-more").length, 0);
	assert.deepEqual(w.texts(".pz-list .pz-count"), ["5", "5"]);
	assert.deepEqual(w.group("wait"), ["sample-long", "sample-failed", "sample-his", "sample-waking", "sample-stopping"]);
	assert.deepEqual(w.group("cond"), ["sample-room", "sample-clock", "sample-timed", "sample-answer", "sample-link"]);
	const one = await world(t, { away: { needs: [], rows: [pauseSamples(at.now).link], closed: [], room: 0 } });
	await one.open();
	assert.deepEqual(one.texts(".pz-list h3"), [m.pu_cond()]);
});

test("each row says its own: its condition or none, its age and project, and 繼續 where it can be pressed", async (t) => {
	const w = await world(t), s = pauseSamples(at.now);
	await w.open();
	const line = (session: string) => w.row(session).querySelector(".pz-line")?.textContent ?? "", sub = (session: string) => w.row(session).querySelector(".pz-sub")!.textContent, go = (session: string) => w.row(session).querySelector(".pz-go")?.textContent;
	const tomorrow = new Date(s.timed.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
	assert.equal(line("sample-his"), "");
	assert.equal(sub("sample-his"), `${m.ade_short_days({ n: 2 })} · acme-web`);
	assert.equal(sub("sample-long"), `${m.pu_long({ n: 7 })} · acme-game`);
	assert.equal(line("sample-long"), "");
	assert.equal(line("sample-stopping"), m.pu_pausing());
	assert.equal(go("sample-stopping"), undefined);
	assert.equal(line("sample-waking"), m.board_waking());
	assert.equal(go("sample-waking"), undefined);
	assert.equal(line("sample-timed"), m.pu_at({ time: m.ade_time_tomorrow({ time: tomorrow }) }));
	assert.equal(line("sample-clock"), m.pu_at({ time: m.pu_today({ time: new Date(s.clock.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) }) }));
	assert.equal(line("sample-room"), m.pu_due({ time: "14:16" }));
	assert.equal(line("sample-link"), `${m.pu_waits({ what: "Save format 2" })} · ${m.pu_latest({ time: whenOf(s.link.condition!.until, at.now) })}`, "what it waits for, and by when at the latest");
	assert.equal(line("sample-answer"), s.answer.need);
	assert.equal(w.row("sample-answer").querySelector("a.pz-line")!.getAttribute("href"), "w/wA/s/sample-answer", "what he must answer leads to it");
	assert.match(w.row("sample-failed").textContent, /Workspace wA is not open any more/);
	assert.match(w.row("sample-failed").textContent, /pi --session/);
	for (const session of ["sample-his", "sample-long", "sample-timed", "sample-link", "sample-failed", "sample-room"]) assert.equal(go(session), m.pu_go(), session);
});

test("a train and a wait that nothing names have their own words, in the row and in the opened one", () => {
	const until = Date.now() + DAY, now = until - DAY, row = pauseSamples(now).link, latest = m.pu_latest({ time: whenOf(until, now) }), train = "2027-01-01-a", zh = { locale: "zh-TW" } as const;
	const said = (more: object) => conditionWords({ ...row, condition: { by: "work", until, ...more } }, now);
	assert.equal(said({ on: ["Save format 2"], trains: [train], unnamed: ["Publish the tool"] }), [m.pu_waits({ what: "Save format 2" }), m.pu_waits_train({ what: train }), m.pu_waits_unnamed({ what: "Publish the tool" }), latest].join(" · "));
	assert.equal(said({ unnamed: ["Publish the tool"] }), `${m.pu_waits_unnamed({ what: "Publish the tool" })} · ${latest}`);
	assert.deepEqual([waitWords({ link: `train:${train}`, name: train }), waitWords({ link: "car:1234567", name: "Publish the tool", unnamed: true }), waitWords({ link: "car:abcdef0", name: "APP-12" })], [m.pu_item_train({ what: train }), m.pu_item_unnamed({ what: "Publish the tool" }), m.pu_item({ what: "APP-12" })]);
	assert.equal(metWords({ what: `train:${train} landed`, at: now, name: train }), m.pu_met_landed({ name: `${m.role_train()} ${train}` }));
	assert.deepEqual([m.pu_waits_train({ what: train }, zh), m.pu_item_train({ what: train }, zh), m.pu_waits_unnamed({ what: "X" }, zh)], ["等火車 2027-01-01-a 完成", "火車 2027-01-01-a 完成", "等「X」要的結果"]);
});

test("a row that waits for many things says how many and the first, not every name", () => {
	const until = Date.now() + DAY, now = until - DAY, row = pauseSamples(now).link, latest = m.pu_latest({ time: whenOf(until, now) });
	const said = (...on: string[]) => conditionWords({ ...row, condition: { by: "work", until, on } }, now);
	assert.equal(said("A", "B"), `Waits for “A” and “B” · ${latest}`);
	assert.equal(said("A", "B", "C"), `Waits for 3 things, the first “A” · ${latest}`);
	assert.equal(m.pu_waits_many({ n: 8, what: "A" }, { locale: "zh-TW" }), "等 8 件做完，第一件是「A」");
});

test("the mark: a solid seal for 等你繼續, hollow while it is on its way; the clock for a time, the hourglass for the rest", async (t) => {
	const w = await world(t);
	await w.open();
	const mark = (session: string) => [w.row(session).querySelector(".ade-ico")!.dataset.icon, w.row(session).hasAttribute("data-hollow")];
	assert.deepEqual(mark("sample-his"), ["held", false]);
	assert.deepEqual(mark("sample-long"), ["held", false]);
	assert.deepEqual(mark("sample-stopping"), ["held", true]);
	for (const session of ["sample-timed", "sample-clock", "sample-room"]) assert.deepEqual(mark(session), ["wake", false], session);
	for (const session of ["sample-link", "sample-answer"]) assert.deepEqual(mark(session), ["wait", false], session);
});

test("the theme that draws its own icons has one for every state, and a hollow seal", () => {
	const css = readFileSync(new URL("../gui/themes/quiet/ade.css", import.meta.url), "utf8"), tiles = Number(/--strip: url\("[^"]*?viewBox='-80 -80 (\d+) 160'/.exec(css)![1]) / 160;
	for (const state of Object.keys(STATES)) {
		const tile = new RegExp(`\\[data-icon=${state}\\][^{}]*\\{ --i: (\\d+);`).exec(css)?.[1];
		assert.ok(tile && Number(tile) < tiles, `${state}: tile ${tile} of ${tiles}`);
	}
	assert.match(css, /\[data-hollow\] [^{}]*\{ --i: 15; \}/);
});

test("with nothing paused the pane says so in one sentence", async (t) => {
	const w = await world(t, { away: null });
	await w.open();
	assert.equal(w.part(".pz-none").textContent, m.pu_none());
	assert.equal(w.all(".pz-list h3").length, 0);
});

test("the list at the left keeps of paused work what 要你處理 needs, and the tabs that closed by themselves", async (t) => {
	const w = await world(t), s = pauseSamples(at.now);
	const top = w.part(".ade-top").querySelectorAll(".ade-go").map((x) => x.textContent), below = w.part(".ade-rows").textContent;
	for (const name of [s.long.name, s.failed.name, s.answer.name]) assert.ok(top.includes(name), name);
	for (const name of [s.his.name, s.timed.name, s.link.name]) assert.ok(!top.includes(name) && !below.includes(name), name);
	assert.ok(below.includes(m.board_away_closed({ count: 1 })));
	const long = w.part(".ade-top").querySelectorAll(".ade-row").find((r) => r.textContent.includes(s.long.name))!;
	assert.equal(long.getAttribute("data-word"), "long");
	assert.equal(long.querySelector(".ade-word")!.textContent, m.pu_long({ n: 7 }));
});

// ---------- a row, opened ----------
test("a row opened in the pane leaves the conversation as it is; 看對話 switches to it", async (t) => {
	const w = await world(t);
	await w.opened("sample-long");
	assert.equal(formatRoute(w.it.route), "a/home");
	assert.deepEqual(w.calls.at(-1), { path: "board/look", body: { session: "sample-long" } });
	const read = w.part(".pz-read").textContent;
	for (const words of ["Slow save files", m.pu_long({ n: 7 }), m.pu_wait(), m.pu_was(), m.pu_item({ what: "Save format 2" }), m.pu_met(), m.pu_met_landed({ name: "Update the packer" }), m.pu_met_message(), m.pu_by(), m.pu_mail_one(), "acme-game", "The old files load. The new format is next.", "Measure the load", "Convert to format 2"]) assert.ok(read.includes(words), words);
	assert.ok(!read.includes("/home/acme/game"), "the folder is not shown");
	const talk = w.part(".pz-talk");
	assert.equal(talk.textContent, m.pu_talk());
	assert.equal(talk.getAttribute("data-route"), "w/wA/s/sample-long");
});

test("one on its way has no foot until there is something to say, and a fresh one is not 「掛起 剛剛」", async (t) => {
	const w = await world(t);
	await w.opened("sample-stopping");
	assert.equal(hiddenIn(w.part(".pz-foot")), true, "no empty strip under it");
	assert.equal(w.part(".pz-state").querySelector("b")!.textContent, m.pu_fresh());
	await w.press(`‹ ${m.pu_door()}`);
	await w.opened("sample-his");
	assert.equal(hiddenIn(w.part(".pz-foot")), false);
	assert.equal(w.part(".pz-state").querySelector("b")!.textContent, m.pu_for({ span: m.ade_short_days({ n: 2 }) }));
});

test("what he must answer is said once in the opened one, as the way to it", async (t) => {
	const w = await world(t), need = pauseSamples(at.now).answer.need!;
	await w.opened("sample-answer");
	assert.equal(w.part(".pz-read").textContent.split(need).length - 1, 1);
	assert.equal(w.part(".pz-state").querySelector("a")!.getAttribute("href"), "w/wA/s/sample-answer");
});

test("back to the list, with the focus on the row he opened", async (t) => {
	const w = await world(t);
	await w.opened("sample-link");
	assert.equal(hiddenIn(w.part(".pz-list")), true);
	await w.press(`‹ ${m.pu_door()}`);
	assert.equal(hiddenIn(w.part(".pz-list")), false);
	assert.ok(w.row("sample-link").contains(page.focused));
});

test("the foot by kind: after 7 days 繼續 and 先放著; with a condition 掛起 and 到什麼時候; without a time that one alone; 結束 nowhere", async (t) => {
	const w = await world(t);
	const foot = async (session: string) => { await w.opened(session); const list = w.buttons(".pz-foot"); await w.press(`‹ ${m.pu_door()}`); return list; };
	assert.deepEqual(await foot("sample-long"), [m.pu_go(), m.pu_keep()]);
	assert.deepEqual(await foot("sample-link"), [m.pu_go(), m.pu_hold(), m.pu_until()]);
	assert.deepEqual(await foot("sample-timed"), [m.pu_go(), m.pu_hold(), m.pu_until()]);
	assert.deepEqual(await foot("sample-his"), [m.pu_go(), m.pu_until()]);
	assert.deepEqual(await foot("sample-stopping"), []);
	assert.deepEqual(await foot("sample-waking"), []);
	assert.deepEqual(await foot("sample-failed"), [m.pu_go()]);
});

test("到什麼時候: 今天 18:00 only before it, 明天 08:00, next Monday, and another time in the future and at most 30 days", async (t) => {
	const w = await world(t);
	await w.opened("sample-link");
	await w.press(m.pu_until());
	const menu = () => w.buttons(".pz-menu");
	assert.deepEqual(menu(), [m.pu_until_today(), m.pu_until_tomorrow(), m.pu_until_monday(), m.pu_until_other()]);
	assert.equal(w.part(".pz-menu").querySelector("p")!.textContent, m.pu_until_head(), "frames 01 and 06b: the menu says what a time does");
	await w.press(m.pu_until_monday());
	assert.deepEqual(w.acts().at(-1), { path: "board/pause", body: { session: "sample-link", until: new Date(2027, 0, 18, 8).getTime() } });
	await w.press(m.pu_until());
	await w.press(m.pu_until_other());
	const input = w.part(".pz-menu").querySelector("input")!;
	input.type("2027-03-01T08:00");
	await w.press(m.pu_until_set());
	assert.ok(w.part(".pz-foot").textContent.includes(m.pu_until_bad()));
	input.type("2027-01-20T09:30");
	await w.press(m.pu_until_set());
	assert.deepEqual(w.acts().at(-1), { path: "board/pause", body: { session: "sample-link", until: new Date(2027, 0, 20, 9, 30).getTime() } });
	assert.equal(w.acts().length, 2, "a time too far off is not sent");
	at.now = new Date(2027, 0, 14, 18, 5).getTime();
	t.after(() => void (at.now = START));
	const late = await world(t);
	await late.opened("sample-link");
	await late.press(m.pu_until());
	assert.ok(!late.buttons(".pz-menu").includes(m.pu_until_today()));
});

// ---------- presses ----------
test("繼續 takes the words of the box, which is the session's draft; the button is off on its way, and the page says what sb and the net say", async (t) => {
	const w = await world(t);
	await w.opened("sample-link");
	const box = w.part(".pz-foot").querySelector("textarea")!;
	box.type("start with the old files");
	assert.equal(kept.get("sb-draft:sample-link"), "start with the old files");
	let answer!: (r: Reply) => void;
	w.it.reply = (c) => (c.path === "board/wake" ? new Promise<Reply>((done) => (answer = done)) : undefined);
	const go = await w.press(m.pu_go(), ".pz-foot");
	assert.equal(go.disabled, true);
	go.click();
	assert.deepEqual(w.acts(), [{ path: "board/wake", body: { session: "sample-link", text: "start with the old files" } }], "one press at a time");
	const said = () => w.part(".pz-read").textContent + w.part(".pz-foot").textContent;
	assert.ok(!said().includes(m.pu_asked()) && !said().includes(m.board_waking()), "nothing is said before sb answers");
	answer({ status: 200, body: { accepted: true, status: "asked" } });
	await tick();
	assert.ok(w.part(".pz-foot").textContent.includes(m.pu_asked()));
	assert.equal(box.value, "");
	assert.equal(kept.get("sb-draft:sample-link") ?? "", "");
	w.rowOf("sample-link").status = "wake";
	await w.snap();
	assert.ok(w.part(".pz-read").textContent.includes(m.board_waking()));
	assert.deepEqual(w.buttons(".pz-foot"), []);
});

test("a refusal stands where he pressed, by why, and an answer that never came says it is unsure", async (t) => {
	const w = await world(t);
	await w.open();
	const note = (session: string) => w.row(session).querySelector(".pz-note")?.textContent ?? "";
	for (const [why, words] of [["busy", m.pu_no_busy()], ["gone", m.pu_no_gone()], ["running", m.pu_no_awake()], ["closed", m.pu_no_closed()], ["open", m.pu_no_open()]] as const) {
		w.it.reply = () => ({ status: 409, body: { error: "refused", reason: "english", why } });
		await w.press(m.pu_go(), w.row("sample-his"));
		assert.equal(note("sample-his"), words, why);
	}
	w.it.reply = () => ({ status: 409, body: { error: "refused", reason: "sb says no" } });
	await w.press(m.pu_go(), w.row("sample-his"));
	assert.equal(note("sample-his"), "sb says no");
	w.it.reply = () => null;
	const go = await w.press(m.pu_go(), w.row("sample-link"));
	assert.equal(note("sample-link"), m.pu_unsure());
	assert.equal(go.disabled, false, "he may press again");
	assert.equal(note("sample-timed"), "");
});

test("the session with hold.at names a pause: a note about an older one goes", async (t) => {
	const w = await world(t);
	await w.open();
	w.it.reply = () => ({ status: 409, body: { error: "refused", why: "busy" } });
	await w.press(m.pu_go(), w.row("sample-his"));
	await w.snap();
	assert.ok(w.row("sample-his").textContent.includes(m.pu_no_busy()));
	const his = w.rowOf("sample-his");
	his.hold = { ...his.hold!, at: at.now + 1 };
	await w.snap();
	assert.ok(!w.row("sample-his").textContent.includes(m.pu_no_busy()));
});

test("先放著 posts board/keep, and 掛起 posts a pause of his without a time", async (t) => {
	const w = await world(t);
	await w.opened("sample-long");
	await w.press(m.pu_keep(), ".pz-foot");
	assert.deepEqual(w.acts().at(-1), { path: "board/keep", body: { session: "sample-long" } });
	assert.ok(w.part(".pz-foot").textContent.includes(m.pu_kept_ok()));
	await w.press(`‹ ${m.pu_door()}`);
	await w.opened("sample-link");
	await w.press(m.pu_hold(), ".pz-foot");
	assert.deepEqual(w.acts().at(-1), { path: "board/pause", body: { session: "sample-link" } });
});

test("while sb does not answer the page no button goes", async (t) => {
	const w = await world(t);
	await w.open();
	await w.stale(true);
	assert.equal(w.row("sample-his").querySelector(".pz-go")!.disabled, true);
	await w.stale(false);
	assert.equal(w.row("sample-his").querySelector(".pz-go")!.disabled, false);
});

test("no row moves under his pointer: one that goes keeps its place until he leaves", async (t) => {
	const w = await world(t);
	await w.open();
	const list = w.part(".pz-list");
	list.bubble("pointerenter");
	w.net.away!.rows = w.net.away!.rows.filter((r) => r.session !== "sample-his");
	w.net.away!.rows.unshift({ ...pauseSamples(at.now).his, session: "sample-new", since: at.now - 9 * DAY });
	await w.snap();
	assert.deepEqual(w.group("wait"), ["sample-long", "sample-failed", "sample-his", "sample-waking", "sample-stopping"]);
	assert.equal(w.row("sample-his").querySelector(".pz-go")!.disabled, true);
	list.bubble("pointerleave");
	await tick();
	assert.deepEqual(w.group("wait"), ["sample-new", "sample-long", "sample-failed", "sample-waking", "sample-stopping"]);
});

test("Escape and Back go one level up, then shut the pane; × shuts it at once", async (t) => {
	const history = fakeHistory(() => void popped());
	const w = await world(t);
	await w.opened("sample-link");
	await rest();
	assert.equal(w.ade.escape(), true);
	assert.equal(hiddenIn(w.part(".pz-list")), false, "up to the list");
	assert.equal(w.ade.escape(), true);
	assert.equal(w.shown(), false);
	assert.equal(w.door().getAttribute("aria-pressed"), "false");
	await rest();
	await w.opened("sample-link");
	await rest();
	history.history.back();
	await rest();
	assert.equal(w.shown(), true);
	assert.equal(hiddenIn(w.part(".pz-list")), false, "Back: up to the list");
	history.history.back();
	await rest();
	assert.equal(w.shown(), false);
	await w.open();
	await w.press("×");
	assert.equal(w.shown(), false);
	assert.equal(page.focused, w.door(), "the focus returns to the door");
});

// ---------- what the review found ----------
test("繼續 on a row neither sends nor deletes the words he typed for it, and a row opened again has the newest", async (t) => {
	const w = await world(t), draft = () => kept.get("sb-draft:sample-link"), box = () => w.part(".pz-foot").querySelector("textarea")!;
	await w.opened("sample-link");
	box().type("start with the old files");
	await w.press(`‹ ${m.pu_door()}`);
	const foot = (wakeFoot(w.rowOf("sample-link"), { live: true, at: at.now, post: async () => ({ ok: true, status: 200, body: {} }) }) as unknown as El).querySelector("textarea")!;
	foot.type("start with the old files, then the index");
	await w.opened("sample-link");
	assert.equal(box().value, "start with the old files, then the index");
	await w.press(`‹ ${m.pu_door()}`);
	await w.press(m.pu_go(), w.row("sample-link"));
	assert.deepEqual(w.acts(), [{ path: "board/wake", body: { session: "sample-link" } }]);
	assert.equal(draft(), "start with the old files, then the index");
});

test("of the words he types while 繼續 is on its way the new ones stay, in the pane and in the conversation's foot", async (t) => {
	const w = await world(t);
	let answer!: (r: Reply) => void;
	w.it.reply = (c) => (c.path === "board/wake" ? new Promise<Reply>((done) => (answer = done)) : undefined);
	await w.opened("sample-link");
	const box = w.part(".pz-foot").querySelector("textarea")!;
	box.type("the old files");
	await w.press(m.pu_go(), ".pz-foot");
	box.type("the old files and the index");
	answer({ status: 200, body: { accepted: true, status: "asked" } });
	await tick();
	assert.deepEqual([kept.get("sb-draft:sample-link"), box.value], [" and the index", " and the index"], "what went is not sent again");
	const row = pauseSamples(at.now).his;
	let done!: () => void;
	const el = wakeFoot(row, { live: true, at: at.now, post: () => new Promise((ok) => (done = () => ok({ ok: true, status: 200, body: {} }))) }) as unknown as El, words = el.querySelector("textarea")!;
	words.type("one");
	el.querySelector("button")!.click();
	words.type("one and two");
	done();
	await tick();
	assert.deepEqual([kept.get("sb-draft:sample-his"), words.value], [" and two", " and two"]);
});

test("the pane and the conversation's foot on one session: a press in the foot takes what went, and nothing he writes in the pane meanwhile", async (t) => {
	const s = pauseSamples(at.now), w = await world(t, { away: { needs: [], rows: [{ ...s.link, session: "both" }, { ...s.link, session: "alone" }], closed: [], room: 0 } });
	await w.opened("both");
	const pane = w.part(".pz-foot").querySelector("textarea")!;
	let done!: () => void;
	const draw = (session: string) => wakeFoot(w.rowOf(session), { live: true, at: at.now, post: () => new Promise((ok) => (done = () => ok({ ok: true, status: 200, body: {} }))) }) as unknown as El;
	const foot = draw("both"), box = foot.querySelector("textarea")!;
	box.type("one");
	foot.querySelector("button")!.click();
	pane.focus();
	pane.type("one and two");
	done();
	await tick();
	await w.snap();
	assert.deepEqual([kept.get("sb-draft:both"), pane.value, box.value], [" and two", " and two", " and two"]);
	const other = draw("alone"), words = other.querySelector("textarea")!;
	words.type("three");
	other.querySelector("button")!.click();
	words.focus();
	done();
	await tick();
	assert.deepEqual([kept.get("sb-draft:alone") || "", words.value], ["", ""], "also while the focus is in the box");
});

test("an answer that comes after he looked at another one and came back is in the foot he sees", async () => {
	const s = pauseSamples(at.now);
	for (const ok of [false, true]) {
		const row = { ...s.link, session: `back-${ok}` }, other = { ...s.link, session: `other-${ok}` };
		let done!: () => void;
		const draw = (r: AwayRow) => wakeFoot(r, { live: true, at: at.now, post: () => new Promise((put) => (done = () => put(ok ? { ok, status: 200, body: {} } : { ok, status: 409, body: { reason: "is open again" } }))) }) as unknown as El;
		const first = draw(row);
		first.querySelector("textarea")!.type("one");
		first.querySelector("button")!.click();
		draw(other);
		const foot = draw(row), go = foot.querySelector("button")!, box = foot.querySelector("textarea")!;
		done();
		await tick();
		assert.deepEqual([go.disabled, box.value, kept.get(`sb-draft:${row.session}`) || ""], ok ? [true, "", ""] : [false, "one", "one"]);
		if (!ok) assert.equal(foot.querySelector("span")!.textContent, "is open again");
	}
});

test("the foot's note goes once its row shows what became of the press, and its buttons follow the row and the link as they are now", async () => {
	const s = pauseSamples(at.now), long = { ...s.long, session: "eight" }, went = { ...long, state: "waits" } as AwayRow;
	let row: AwayRow = { ...long, session: "nine", hold: { at: long.since, due: at.now + DAY, stopping: true } } as AwayRow, live = true;
	const foot = (r: AwayRow, post: () => Promise<never> = async () => { throw new TypeError("no answer"); }) => { const el = wakeFoot(r, { live, at: at.now, post }) as unknown as El, [go, keep] = el.querySelectorAll("button"); return { say: () => el.querySelector("span")!.textContent, go: go!, keep: keep! }; };
	for (const which of ["keep", "go"] as const) {
		const f = foot(long);
		f[which].click();
		await tick();
		assert.equal(foot(long).say(), m.pu_unsure());
		assert.equal(foot(went).say(), m.pu_wait(), `${which}: it arrived`);
	}
	foot(row);
	row = { ...row, hold: undefined };
	const f = foot(row);
	f.go.click();
	await tick();
	assert.deepEqual([f.say(), f.go.hidden], [m.pu_unsure(), false], "the press redraws the row as it is now");
	live = false;
	assert.deepEqual([foot(row).go.disabled, foot(row).keep.disabled], [true, true], "sb is gone");
	live = true;
	assert.equal(foot(row).keep.disabled, false);
});

test("one that waits for room says so, and that its time came only when it has", async (t) => {
	const s = pauseSamples(at.now), pressed: AwayRow = { ...s.his, state: "overdue", status: "red", critical: true, overdue: at.now - 1000 }, mailed: AwayRow = { ...s.clock, status: "red" }, work: AwayRow = { ...s.link, status: "red" };
	const w = await world(t, { away: { needs: [pressed], rows: [mailed, work, s.room], closed: [], room: 3 } });
	await w.open();
	const line = (session: string) => w.row(session).querySelector(".pz-line")?.textContent;
	assert.equal(line("sample-his"), `${m.pu_ready()} ${m.board_park_critical()}`);
	assert.equal(line("sample-clock"), m.pu_ready());
	assert.equal(line("sample-link"), m.pu_ready());
	assert.equal(line("sample-room"), m.pu_due({ time: "14:16" }));
	await w.opened("sample-his");
	assert.ok(!w.part(".pz-state").textContent.includes(m.pu_wait()), "it does not wait for him any more");
});

test("when the opened one leaves, the focus stays in the message box he writes in; from inside the pane it goes to the list", async (t) => {
	for (const inside of [false, true]) {
		const w = await world(t), composer = new El("textarea");
		w.part("#stage").append(composer);
		await w.opened("sample-link");
		if (!inside) composer.focus();
		w.net.away!.rows = w.net.away!.rows.filter((r) => r.session !== "sample-link");
		await w.snap();
		assert.equal(page.focused === composer, !inside);
		if (inside) assert.ok(w.part(".pz-list").contains(page.focused) || w.part(".pz > header").contains(page.focused));
	}
});

test("the header of a paused conversation says a word or its time; the sentence is its title", () => {
	const s = pauseSamples(at.now), long = { ...s.link, condition: { ...s.link.condition!, on: ["Move the old export tool to the new pipeline, and sort out what it needs"] } };
	const of = (row: AwayRow) => stateOf(putFacts(row), new Map(), at.now);
	assert.equal(of(long).say, m.pu_door());
	assert.match(of(long).full!, /Move the old export tool/);
	assert.equal(of({ ...s.clock, status: "red" }).say, m.pu_door());
	assert.equal(of(s.clock).say, of(s.clock).full);
	assert.deepEqual([of(s.his).say, of(s.stopping).say, of(s.waking).say], [m.pu_wait(), m.pu_pausing(), m.board_waking()]);
});

test("a note goes once the snapshot shows what it speaks of", async (t) => {
	const w = await world(t), foot = () => w.part(".pz-foot").textContent;
	w.it.reply = (c) => (c.path === "board/look" ? undefined : null);
	await w.opened("sample-link");
	await w.press(m.pu_go(), ".pz-foot");
	assert.ok(foot().includes(m.pu_unsure()));
	await w.snap();
	assert.ok(foot().includes(m.pu_unsure()), "nothing has changed yet");
	w.rowOf("sample-link").status = "wake";
	await w.snap();
	assert.ok(!foot().includes(m.pu_unsure()));
	await w.press(`‹ ${m.pu_door()}`);
	await w.opened("sample-long");
	await w.press(m.pu_keep(), ".pz-foot");
	w.rowOf("sample-long").state = "waits";
	await w.snap();
	assert.ok(!foot().includes(m.pu_unsure()));
});

test("a reading that failed says so, and is asked for again when sb is back; one opened again is read again", async (t) => {
	const w = await world(t), looks = () => w.calls.filter((c) => c.path === "board/look").length;
	w.it.reply = (c) => (c.path === "board/look" ? null : undefined);
	await w.opened("sample-link");
	assert.equal(w.part(".pz-answer").textContent, m.pu_unread());
	w.it.reply = undefined;
	await w.stale(true);
	await w.stale(false);
	assert.equal(looks(), 2);
	assert.notEqual(w.part(".pz-answer").textContent, m.pu_unread());
	await w.press(`‹ ${m.pu_door()}`);
	await w.opened("sample-link");
	assert.equal(looks(), 3);
});

test("one that waited 7 days says that it goes on, once sb says so", async (t) => {
	const w = await world(t);
	await w.opened("sample-long");
	w.rowOf("sample-long").status = "wake";
	await w.snap();
	assert.ok(w.part(".pz-state").textContent.includes(m.board_waking()));
	const left = w.part(".ade-top").querySelectorAll(".ade-row").find((r) => r.getAttribute("data-word") === "long")!;
	assert.equal(left.querySelector(".ade-word")!.textContent, m.board_waking());
});

test("a time that passed while the menu stood is not sent; Escape in the date field shuts the menu alone", async (t) => {
	t.after(() => void (at.now = START));
	at.now = new Date(2027, 0, 14, 17, 59, 50).getTime();
	const w = await world(t);
	await w.opened("sample-link");
	await w.press(m.pu_until());
	const today = w.part(".pz-menu").querySelectorAll("button").find((b) => b.textContent === m.pu_until_today())!;
	at.now += 20_000;
	today.click();
	await tick();
	assert.deepEqual(w.acts(), []);
	assert.ok(w.part(".pz-foot").textContent.includes(m.pu_until_bad()));
	await w.press(m.pu_until_other());
	const menu = w.part(".pz-menu"), real = menu.querySelector.bind(menu), asked: string[] = [];
	(menu as { querySelector: unknown }).querySelector = (q: string) => (asked.push(q), real(q));
	real("input")!.focus();
	w.ade.escape();
	assert.ok(!asked.includes("."), "a selector a browser throws on");
	assert.equal(hiddenIn(w.part(".pz-menu")), true);
	assert.equal(w.shown(), true);
});

test("where the pane covers the conversation, 看對話 and a press in the list at the left shut it; a fold does not", async (t) => {
	const w = await world(t, { width: "middle" });
	await w.opened("sample-link");
	w.part(".pz-talk").click();
	await tick();
	assert.equal(w.shown(), false);
	await w.open();
	w.part('.ade-rows [data-kind="project"] .ade-go').bubble("click");
	assert.equal(w.shown(), true);
	w.part('.ade-rows [data-kind="agent"] .ade-go').bubble("click");
	assert.equal(w.shown(), false);
	const wide = await world(t);
	await wide.opened("sample-link");
	wide.part(".pz-talk").click();
	wide.part('.ade-rows [data-kind="agent"] .ade-go').bubble("click");
	assert.equal(wide.shown(), true);
});

/** What stands in the middle and needs 1500 px beside the pane, each with the way in. */
const TWO_COLUMNS = { ".ru-page": ".ade-rule", ".mx-page": ".ade-machines", ".toolbox": undefined };
async function withPage(t: TestContext, width: Width, name: keyof typeof TWO_COLUMNS) {
	const w = await world(t, { width }), door = TWO_COLUMNS[name];
	Object.assign(w.net, { rules: { rev: 1, inForce: 1, unseen: 0 }, machines: { rev: 1, running: 1, stuck: 0 } });
	await w.snap();
	return { ...w, enter: async () => { door ? w.part(door).click() : await w.ade.openTools(); await tick(); assert.equal(w.all(name).length, 1, name); }, there: () => w.all(name).length === 1 };
}

test("a page of two columns, and the toolbox, have no room beside the pane under 1500 px: the one he opens last is on top, and a press on what is under it brings that back", async (t) => {
	for (const width of ["near", "full"] as const) for (const name of Object.keys(TWO_COLUMNS) as (keyof typeof TWO_COLUMNS)[]) {
		const w = await withPage(t, width, name), beside = width === "full";
		await w.open();
		await w.enter();
		assert.equal(w.shown(), beside, `${width} ${name}: over the pane`);
		if (!w.shown()) await w.open();
		assert.equal(w.shown(), true, "the door opens it over the page");
		w.part(name).bubble("click");
		assert.equal(w.shown(), beside, `${width} ${name}: a press on what is seen of it`);
		assert.equal(w.there(), true);
	}
});

test("Escape shuts the pane that stands over a page or the toolbox first, wherever the focus is; beside it, the page", async (t) => {
	for (const width of ["near", "full"] as const) for (const name of Object.keys(TWO_COLUMNS) as (keyof typeof TWO_COLUMNS)[]) {
		const w = await withPage(t, width, name), over = width === "near";
		await w.enter();
		await w.open();
		page.focused = undefined;
		assert.equal(w.ade.escape(), true);
		assert.deepEqual([w.shown(), w.there()], [!over, over], `${width} ${name}`);
	}
});

test("on a phone Escape goes to the page before the pane that was left open under it", async (t) => {
	const w = await withPage(t, "phone", ".ru-page");
	await w.open();
	await w.enter();
	page.focused = undefined;
	assert.equal(w.ade.escape(), true);
	assert.equal(w.there(), false);
});

test("the question in a row leads to its conversation as 看對話 does; a press that opens either in a new tab changes nothing here", async (t) => {
	for (const link of ["a.pz-line", ".pz-talk"]) for (const width of ["near", "full"] as const) {
		const w = await withPage(t, width, ".ru-page");
		await w.enter();
		link === ".pz-talk" ? await w.opened("sample-answer") : await w.open();
		const el = w.part(link) as unknown as { onclick(e: object): void };
		for (const key of ["metaKey", "ctrlKey", "shiftKey"]) el.onclick({ [key]: true });
		assert.deepEqual([w.shown(), w.there()], [true, true], `${width} ${link}: a new tab`);
		w.part(link).click();
		assert.deepEqual([w.shown(), w.there()], [width === "full", false], `${width} ${link}`);
	}
});

test("看對話 shows the conversation though its address is there already and a page or the toolbox is over it", async (t) => {
	for (const width of ["middle", "near", "full"] as const) for (const name of Object.keys(TWO_COLUMNS) as (keyof typeof TWO_COLUMNS)[]) {
		const w = await withPage(t, width, name), row = w.rowOf("sample-his");
		w.it.route = { view: "session", ws: row.workspace, key: row.session };
		await w.snap();
		await w.enter();
		await w.opened("sample-his");
		w.part(".pz-talk").click();
		await w.snap();
		assert.deepEqual([w.shown(), w.there()], [width === "full", false], `${width} ${name}`);
	}
});

test("the foot of one that waited 7 days has 先放著 beside 繼續, and says why it did not go", async () => {
	const s = pauseSamples(at.now), posted: unknown[] = [];
	let ok = false;
	const foot = (row: AwayRow) => wakeFoot(row, { live: true, at: at.now, post: async (path, body) => (posted.push([path, body]), { ok, status: ok ? 200 : 409, body: ok ? {} : { why: "busy" } }) }) as unknown as El;
	const long = { ...s.long, session: "seven" }, keep = () => foot(long).querySelectorAll("button")[1]!;
	assert.equal(keep().textContent, m.pu_keep());
	assert.equal(keep().hidden, false);
	keep().click();
	await tick();
	assert.deepEqual(posted, [["board/keep", { session: "seven" }]]);
	assert.equal(foot(long).querySelector("span")!.textContent, m.pu_no_busy());
	ok = true;
	keep().click();
	await tick();
	assert.equal(foot({ ...long, state: "waits" }).querySelector("span")!.textContent, m.pu_wait());
	assert.equal(keep().hidden, false);
	assert.equal(foot({ ...long, state: "waits" }).querySelectorAll("button")[1]!.hidden, true);
});

// ---------- the phone, the foot, the words ----------
test("on a phone the bar's third button is 掛起 with the count, 資訊 is the first line of 更多, and 清單 leads to the list", async (t) => {
	const w = await world(t, { width: "phone" });
	const bar = w.part(".ade-bar").querySelectorAll("button"), third = bar[2]!;
	assert.equal(third.dataset.act, "paused");
	assert.ok(third.textContent.includes(`${m.pu_door()} 10`));
	third.click();
	await tick();
	assert.equal(w.shown(), true);
	assert.ok(w.part(".pz").classList.contains("psheet"), "a sheet on a phone");
	let drawer = 0;
	page.on["sb-drawer"] = [() => void drawer++];
	Object.assign(page, { dispatchEvent: (e: { type: string }) => (page.on[e.type]?.forEach((f) => f({ target: page.body })), true) });
	assert.deepEqual([...shutSheets([w.part(".pz") as never])], ["paused"]);
	assert.equal(w.shown(), false);
	w.part(".ade-bar").querySelectorAll("button")[3]!.click();
	const lines = w.shell.querySelectorAll(".ade-sheet").find((s) => !s.classList.contains("pz"))!.querySelectorAll("button").filter((b) => !hiddenIn(b) && !b.classList.contains("x") && !b.classList.contains("psheet-grab"));
	assert.equal(lines[0]!.textContent, m.ade_info());
	lines[0]!.click();
	assert.equal(w.informed(), 1);
});

test("the foot of a paused conversation says the pane's words, and 繼續", async () => {
	const s = pauseSamples(at.now), posted: string[] = [];
	const foot = (row: AwayRow) => { const el = wakeFoot(row, { live: true, at: at.now, post: async (path) => (posted.push(path), { ok: false, status: 409, body: { why: "busy", reason: "english" } }) }) as unknown as El; return { el, say: el.querySelector("span")!.textContent, go: el.querySelector("button")! }; };
	assert.equal(foot(s.his).say, m.pu_wait());
	assert.equal(foot(s.link).say, `${m.pu_waits({ what: "Save format 2" })} · ${m.pu_latest({ time: whenOf(s.link.condition!.until, at.now) })}`);
	assert.equal(foot(s.long).say, m.pu_long({ n: 7 }));
	assert.equal(foot(s.stopping).say, m.pu_pausing());
	assert.equal(foot(s.stopping).go.hidden, true);
	assert.equal(foot(s.waking).go.textContent, m.board_waking());
	const link = foot(s.link);
	assert.equal(link.go.textContent, m.pu_go());
	link.go.click();
	await tick();
	assert.equal(foot(s.link).say, m.pu_no_busy());
	assert.deepEqual(posted, ["board/wake"]);
});

test("names and reasons are text only, and no project's word is fixed", async (t) => {
	const s = pauseSamples(at.now), odd = { ...s.link, session: "odd", name: "<img src=x>", project: "zeta <b>", why: "<i>later</i>", condition: { by: "work" as const, until: at.now + DAY, on: ["<script>", "x".repeat(900)] } };
	const w = await world(t, { away: { needs: [], rows: [odd], closed: [], room: 0 } });
	await w.open();
	const row = w.row("odd");
	assert.equal(row.querySelector(".pz-name")!.textContent, "<img src=x>");
	assert.ok(row.querySelector(".pz-sub")!.textContent.endsWith("zeta <b>"));
	assert.ok(row.textContent.includes("<script>"));
	assert.ok(row.textContent.length < 700, `a long text is cut: ${row.textContent.length}`);
	assert.equal(w.part(".pz").querySelectorAll("img").length, 0);
	for (const file of ["paused.ts", "pausedoor.ts", "pausewords.ts"]) assert.doesNotMatch(readFileSync(new URL(`../gui/${file}`, import.meta.url), "utf8"), /acme|innerHTML/, file);
});

test("the demo has each state of the brief, and answers its presses", async () => {
	const { demoAway, pauseServer, PAUSE_STATES } = await import("../gui/demo-paused.ts");
	assert.deepEqual([...PAUSE_STATES], ["all", "none", "one", "long", "failed", "stopping", "waking", "room", "refused", "lost", "offline", "many"]);
	const count = (state: (typeof PAUSE_STATES)[number]) => ((a) => a.needs.length + a.rows.length)(demoAway(state, at.now));
	assert.deepEqual([count("all"), count("none"), count("one"), count("long"), count("many")], [10, 0, 1, 1, 30]);
	const server = pauseServer("all", () => at.now);
	assert.equal(server.answer("board/wake", { session: "sample-his" })!.status, 200);
	assert.equal(server.away.rows.find((r) => r.session === "sample-his")!.status, "wake");
	assert.equal(pauseServer("refused", () => at.now).answer("board/wake", { session: "sample-his" })!.status, 409);
	assert.equal(pauseServer("lost", () => at.now).answer("board/wake", { session: "sample-his" }), undefined);
	assert.equal(server.answer("board/keep", { session: "sample-long" })!.status, 200);
	assert.equal(server.answer("board/pause", { session: "sample-link" })!.status, 200);
	assert.ok((server.answer("board/look", { session: "sample-long" })!.body as { look: AwayLook }).look.todos.length);
});

test("the door is placed by ade.css, and the pane, which brings its own sheet, takes its room only where the conversation keeps 480 px", () => {
	const of = (name: string) => {
		const rules = scopedRulesOf(readFileSync(new URL(`../gui/${name}`, import.meta.url), "utf8"));
		return (selector: RegExp, body: RegExp, within?: RegExp) => assert.ok(rules.some((r) => selector.test(r.selector) && body.test(r.body) && (!within || within.test(r.conditions.join(" ")))), `${name}: ${selector} { ${body} } ${within ?? ""}`);
	};
	of("ade.css")(/\.pz-doors$/, /position: fixed/);
	of("ade.css")(/\.head-info/, /display: none/);
	of("ade.css")(/\.shell \.comms-head$/, /padding-right: 56px/, /min-width: 641px/); // 終端機 is not under ⋯: `.shell` outranks the header's own padding
	of("ade.css")(/\.ade-row > \[data-icon="long"\]/, /color: var\(--text\)/); // its words alone are orange
	of("paused.css")(/\.pz-set$/, /white-space: nowrap/);
	of("paused.css")(/\.pz-state > b$/, /white-space: nowrap/); // beside a long sentence 「掛起 2 天」 stays one line
	of("ade.css")(/\.ade-wake > textarea$/, /padding: 11px 10px !important/, /max-width/); // the composer keeps 48 px at its left for a + this box has not
	of("ade.css")(/\.ade-wake > \.ade-act$/, /margin: 0/); // level with 繼續
	of("ade.css")(/\.ade-wake:has\(> \.ade-act:not\(\[hidden\]\)\) > textarea/, /flex-basis: 100% !important/, /max-width/); // with two buttons a phone's box has its own line
	of("paused.css")(/\.pz-talk ~ h4/, /margin-top: 18px/);
	of("paused.css")(/data-pane.*\.comms-in/, /padding-right: 400px/, /min-width: 1180px/);
	for (const page of [/data-pane.*\.ru-page/, /data-pane.*\.mx-page/, /data-pane.*\.toolbox/]) of("paused.css")(page, /padding-right: 400px/, /min-width: 1500px/); // two columns beside it
	for (const page of [/\.ru-page.* > \.pz/, /\.mx-page.* > \.pz/]) of("paused.css")(page, /left: var\(--ade-w\)/, /max-width: 1499px/);
	of("paused.css")(/data-tools\] > \.pz/, /top: 84px; left: 240px/, /max-width: 1499px/); // under the toolbox's head, beside its list of groups
});
