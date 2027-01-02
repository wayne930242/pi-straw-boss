import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import type { Loan } from "../src/contracts/loan.ts";
import type { Base, Net, Unit } from "../src/contracts/snapshot.ts";
import { mountAde } from "../gui/ade.ts";
import { getLocale, overwriteGetLocale } from "../gui/paraglide/runtime.js";
import { formatRoute, type Route } from "../gui/router.ts";
import { NO_PAGES } from "./ade-pages.ts";
import { scopedRulesOf } from "./css-rules.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { loanSamples } from "./loan-samples.ts";
import { pauseAway } from "./pause-samples.ts";

// The line «his Mac is lent to X» (`net.loan`, src/contracts/loan.ts) in ADE, Dashboard and Zen: its words, the clock, when it counts as seen, and where it leads. gui/loandoor.ts is the hook, gui/loan.ts the chunk.
sessionGlobals();
const kept = new Map<string, string>(), MIN = 60_000, HOUR = 60 * MIN;
const START = new Date(2027, 0, 2, 14, 50).getTime();
Object.assign(globalThis, {
	sessionStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
	getSelection: () => null,
});
const root = new El("html");
Object.assign(page, { documentElement: root, createComment: () => new El("#comment") });
const tick = async () => { for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r)); };
const english = getLocale;
const say = (t: TestContext, locale: "en" | "zh-TW") => (overwriteGetLocale(() => locale), t.after(() => overwriteGetLocale(english)));

const unit = (key: string, o: Partial<Unit> = {}): Unit => ({ id: key, key, control: true, name: key, role: "main", mark: "working", subs: [], ...o });
const bases = (): Base[] => [{ id: "wA", label: "acme-web", mark: "idle", tower: null, tabs: [{ id: "wA:t", label: "t", units: [unit("home"), unit("sample-shots", { name: "首頁截圖比對" })] }], outposts: [], outside: [] }];

type Width = "wide" | "phone";
type Where = "ade" | "phone" | "dashboard" | "zen";
interface Setup { where?: Where; at?: number; loan?: Loan | undefined; reply?: () => { status: number; body: Record<string, unknown> } | undefined; ade?: boolean; paused?: boolean }

/** The page's parts the line stands among, as gui/index.html and ade.ts make them. */
async function world(t: TestContext, { where = "dashboard", at = START, loan, reply, ade: withAde = where === "ade" || where === "phone", paused = false }: Setup = {}) {
	const { loanDoor } = await import("../gui/loandoor.ts");
	const clock = { now: at, timers: [] as { at: number; fn: () => void }[] };
	const later = (fn: () => void, ms: number) => {
		const timer = { at: clock.now + ms, fn };
		clock.timers.push(timer);
		return () => void (clock.timers = clock.timers.filter((x) => x !== timer));
	};
	/** Moves the clock, running what falls due in its order. */
	const pass = async (ms: number) => {
		const end = clock.now + ms;
		for (let due; (due = clock.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0]); ) {
			clock.timers = clock.timers.filter((x) => x !== due);
			clock.now = Math.max(clock.now, due.at);
			due.fn();
			await tick();
		}
		clock.now = end;
		await tick();
	};
	for (const key of Object.keys(page.on)) delete page.on[key];
	kept.clear();
	delete page.body.dataset.stale;
	delete page.body.dataset.route;
	page.focused = undefined;
	page.hidden = false;
	const w = { width: (where === "phone" ? "phone" : "wide") as Width }, turned = new Set<() => void>();
	Object.assign(globalThis, { matchMedia: (q: string) => ({ get matches() { return (w.width === "phone" ? 390 : 1440) <= Number(/max-width: (\d+)px/.exec(q)?.[1] ?? 0); }, addEventListener: (_: string, f: () => void) => turned.add(f), removeEventListener: (_: string, f: () => void) => turned.delete(f) }) });
	const mode = (name: Where) => {
		root.dataset.mode = name === "zen" ? "zen" : name === "dashboard" ? "dashboard" : "ade";
		root.dataset.view = name === "zen" ? "zen" : "quiet";
	};
	mode(where);
	const hud = Object.assign(new El("header"), { id: "hud" }), nav = Object.assign(new El("nav"), { id: "map-nav" }), alerts = Object.assign(new El("div"), { id: "alert-row" });
	hud.append(nav, alerts);
	const zen = Object.assign(new El("section"), { id: "zen" });
	zen.append(Object.assign(new El("div"), { className: "zen-stage" }));
	const shell = new El("div"), stage = Object.assign(new El("div"), { id: "stage" });
	shell.append(stage);
	page.body.replaceChildren(hud, shell, zen);

	const net: Net = { bases: bases(), ...(paused ? { away: pauseAway(at) } : {}), ...(loan ? { loan: structuredClone(loan) } : {}) };
	const calls: { path: string; body: unknown }[] = [], opened: string[] = [], order: string[] = [];
	let ade: ReturnType<typeof mountAde> | undefined, route: Route = { view: "agent", agent: "home" }, loads = 0;
	const store = new Map<string, string>(paused ? [["sb.adePaused", "1"]] : []);
	const drawAde = () => ade?.draw(root.dataset.mode === "ade", net, route, route.view === "session" ? route : { view: "session", ws: "wA", key: "home" });
	if (withAde) {
		ade = mountAde({
			...NO_PAGES, shell: shell as never, store: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) }, go: (r) => ((route = r), void drawAde()),
			embed: async () => () => {}, info: { open: () => false, close() {} }, now: () => clock.now,
			loadTools: async () => () => ({ close() {}, back: () => false }) as never,
			loadPaused: async () => { const { mountPaused } = await import("../gui/paused.ts"); return (deps) => mountPaused({ ...deps, post: async () => ({ ok: true, status: 200, body: {} }), now: () => clock.now }); },
		});
		drawAde();
		await tick();
		t.after(() => { root.dataset.mode = "dashboard"; drawAde(); });
	}
	const draw = loanDoor(async () => { loads++; return (await import("../gui/loan.ts")).mountLoan; }, {
		net: () => net, now: () => clock.now, later,
		talk: () => (order.push("talk"), ade?.talk()),
		open: (r) => (order.push("open"), opened.push(formatRoute(r))),
		post: async (path, body) => {
			calls.push({ path, body: structuredClone(body) });
			const got = reply ? reply() : { status: 200, body: { done: true } };
			if (!got) throw new TypeError("no answer");
			return { ok: got.status < 400, ...got };
		},
	});
	draw();
	await tick();

	const all = (s: string) => page.body.querySelectorAll(s), find = (s: string) => page.body.querySelector(s);
	const part = (s: string) => { const el = find(s); assert.ok(el, `Missing ${s}`); return el; };
	const text = (s: string) => find(s)?.textContent;
	const fire = async (type: string, e: Record<string, unknown> = {}) => {
		for (const on of page.on[type] ?? []) on({ target: page.body, ...e } as never);
		await tick();
	};
	const press = async () => fire("pointerdown", { pointerType: "mouse" });
	const click = async (el: El, more: Record<string, unknown> = {}) => {
		let prevented = false;
		const event = { button: 0, target: el, preventDefault: () => void (prevented = true), get defaultPrevented() { return prevented; }, ...more };
		el.onclick?.(event);
		await tick();
		return prevented;
	};
	return {
		net, calls, opened, order, clock, pass, draw, all, find, part, text, fire, press, click, drawAde, ade: () => ade, loads: () => loads,
		line: () => find(".loan"),
		/** What the line says, as read: title, time, and the rest. */
		said: () => ({ title: text(".loan-title"), time: text(".loan-time") || undefined, left: text(".loan-left") || undefined, done: text(".loan-done") || undefined }),
		live: () => text(".loan-said"),
		/** The next snapshot. */
		snap: async (next?: Loan | null) => {
			if (next === null) delete net.loan;
			else if (next) net.loan = structuredClone(next);
			drawAde();
			draw();
			await tick();
		},
		mode: async (to: Where) => { mode(to); drawAde(); draw(); await tick(); },
		turn: async (to: Width) => { w.width = to; for (const f of turned) f(); await tick(); },
	};
}

// ---------- the words ----------
const WORDS = {
	"zh-TW": {
		lent: { title: "電腦借給 首頁截圖比對", time: "約到 15:10" },
		later: { title: "電腦借給 首頁截圖比對", time: "延到 15:40" },
		free: { title: "電腦 14:49 起可以用了", done: "· 首頁截圖比對用完" },
		next: { title: "電腦換 圖紙辨識測試 在用", time: "14:49 起" },
		early: { title: "電腦空出來了，可能沒收好", time: "14:32", left: "preview-server 還開著" },
		late: { title: "電腦還沒還 · 首頁截圖比對", time: "原定 14:45" },
	},
	en: {
		lent: { title: "Mac lent to 首頁截圖比對", time: "until ~15:10" },
		later: { title: "Mac lent to 首頁截圖比對", time: "now ~15:40" },
		free: { title: "Mac free since 14:49", done: "· 首頁截圖比對 is done" },
		next: { title: "Mac now used by 圖紙辨識測試", time: "since 14:49" },
		early: { title: "Mac free, maybe not tidy", time: "14:32", left: "preview-server still running" },
		late: { title: "Mac still lent to 首頁截圖比對", time: "due 14:45" },
	},
} as const;
for (const locale of ["zh-TW", "en"] as const)
	for (const [state, words] of Object.entries(WORDS[locale]))
		test(`${locale}: ${state} reads «${words.title}»`, async (t) => {
			say(t, locale);
			const w = await world(t, { loan: loanSamples(START)[state as keyof typeof WORDS.en] });
			assert.deepEqual(w.said(), { time: undefined, left: undefined, done: undefined, ...words });
			assert.equal(w.line()!.dataset.state, state);
		});

test("no end was said: since when; an end moved earlier is no «takes longer»", async (t) => {
	say(t, "zh-TW");
	const { until: _, planned: __, ...open } = loanSamples(START).lent;
	const w = await world(t, { loan: open });
	assert.equal(w.said().time, "13:48 起");
	await w.snap({ ...loanSamples(START).lent, until: START + 10 * MIN, later: START - MIN });
	assert.equal(w.said().time, "約到 15:00");
});

test("a name and what still runs are text, never markup", async (t) => {
	const early = loanSamples(START).early, w = await world(t, { loan: { ...early, ended: { ...early.ended, left: "<img src=x>" } } });
	assert.match(w.said().left!, /^<img src=x>/);
	assert.equal(w.line()!.querySelector("img"), null);
});

test("past the expected end it says it is still lent, by the clock alone", async (t) => {
	say(t, "zh-TW");
	const w = await world(t, { loan: loanSamples(START).lent });
	await w.pass(19 * MIN);
	assert.equal(w.line()!.dataset.state, "lent");
	await w.pass(2 * MIN);
	assert.deepEqual([w.line()!.dataset.state, w.said().title, w.said().time], ["late", "電腦還沒還 · 首頁截圖比對", "原定 15:10"]);
});

// ---------- where it stands ----------
test("Dashboard: in the header, behind the map's tab", async (t) => {
	const w = await world(t, { loan: loanSamples(START).lent });
	const line = w.line()!;
	assert.equal(line.parent!.id, "hud");
	assert.equal(w.part("#map-nav").nextElementSibling, line);
	assert.equal(line.dataset.where, "dash");
});

test("ADE: on a computer at the top of the list, under the search; on a phone one line in the bar, and it follows a turned phone", async (t) => {
	const w = await world(t, { where: "ade", loan: loanSamples(START).lent });
	assert.ok(w.part(".ade-find").contains(w.line()));
	assert.equal(w.all(".loan").length, 1);
	await w.turn("phone");
	assert.equal(w.part(".ade-bar").firstElementChild, w.line());
	assert.equal(w.line()!.dataset.where, "bar");
	await w.turn("wide");
	assert.ok(w.part(".ade-find").contains(w.line()));
});

test("Zen: in its own layer; the one line follows the mode he picks", async (t) => {
	const w = await world(t, { where: "zen", ade: true, loan: loanSamples(START).lent });
	assert.equal(w.line()!.parent!.id, "zen");
	await w.mode("dashboard");
	assert.equal(w.line()!.parent!.id, "hud");
	await w.mode("ade");
	assert.ok(w.part(".ade-find").contains(w.line()));
	await w.mode("zen");
	assert.equal(w.line()!.parent!.id, "zen");
	assert.equal(w.all(".loan").length, 1);
});

test("the settings page in ADE has the header, so the line stands there", async (t) => {
	const w = await world(t, { where: "ade", loan: loanSamples(START).lent });
	page.body.dataset.route = "settings";
	await w.snap();
	assert.equal(w.line()!.parent!.id, "hud");
});

test("without a loan nothing is loaded and nothing is added; one that is gone takes its line with it", async (t) => {
	const w = await world(t);
	assert.equal(w.loads(), 0);
	assert.equal(page.body.querySelectorAll(".loan, .loan-said").length, 0);
	await w.snap(loanSamples(START).lent);
	assert.ok(w.line());
	await w.snap(null);
	assert.equal(w.line(), null);
	assert.equal(w.live(), "");
	assert.equal(w.loads(), 1);
});

test("a screen reader hears a change of state once, politely", async (t) => {
	say(t, "zh-TW");
	const w = await world(t, { loan: loanSamples(START).lent });
	await w.pass(1000);
	const said = w.part(".loan-said");
	assert.equal(said.getAttribute("aria-live"), "polite");
	assert.equal(said.textContent, "電腦借給 首頁截圖比對，約到 15:10");
	let writes = 0;
	const replace = said.replaceChildren.bind(said);
	said.replaceChildren = (...kids) => (writes++, replace(...kids));
	await w.snap();
	await w.mode("zen");
	await w.pass(MIN);
	assert.equal(writes, 0, "the same state is not said again");
	await w.snap(loanSamples(START).free);
	await w.pass(1000);
	assert.equal(writes, 1);
	assert.equal(said.textContent, "電腦 14:49 起可以用了");
});

// ---------- seen ----------
const seen = (loan: Loan) => ({ path: "loan/seen", body: { id: loan.id, at: loan.ended!.at } });

test("free again: a press with the line in sight, ten seconds, and the server is told which end he saw; the line stays until the net drops it", async (t) => {
	const free = loanSamples(START).free, w = await world(t, { loan: free });
	await w.press();
	await w.pass(9_000);
	assert.deepEqual(w.calls, []);
	await w.pass(2_000);
	assert.deepEqual(w.calls, [seen(free)]);
	assert.ok(w.line(), "the net still has it");
	await w.press();
	await w.pass(MIN);
	assert.equal(w.calls.length, 1, "it is not told twice");
	await w.snap(null);
	assert.equal(w.line(), null);
});

for (const [name, type, e] of [["a key", "keydown", { key: "j" }], ["a touch", "touchstart", {}]] as const)
	test(`${name} counts as a sign that he is there`, async (t) => {
		const w = await world(t, { loan: loanSamples(START).free });
		await w.fire(type, e);
		await w.pass(11_000);
		assert.equal(w.calls.length, 1);
	});

test("mouse movement alone does not count, nor does a page that merely stands open", async (t) => {
	const w = await world(t, { loan: loanSamples(START).free });
	await w.fire("pointermove", { pointerType: "mouse" });
	await w.fire("wheel");
	await w.pass(HOUR);
	assert.deepEqual(w.calls, []);
});

test("a press before it was free, or with the line out of sight, does not count", async (t) => {
	const w = await world(t, { loan: loanSamples(START).lent });
	await w.press();
	await w.snap(loanSamples(START).free);
	await w.pass(MIN);
	assert.deepEqual(w.calls, [], "the press was before the end");
	page.hidden = true;
	await w.press();
	page.hidden = false;
	Object.assign(w.line()!, { checkVisibility: () => false });
	await w.press();
	Object.assign(w.line()!, { checkVisibility: () => true });
	Object.assign(page, { elementFromPoint: () => new El("dialog") });
	t.after(() => delete (page as { elementFromPoint?: unknown }).elementFromPoint);
	await w.press();
	await w.pass(MIN);
	assert.deepEqual(w.calls, []);
	Object.assign(page, { elementFromPoint: () => w.part(".loan-title") });
	await w.press();
	await w.pass(11_000);
	assert.equal(w.calls.length, 1);
});

for (const how of ["failed", "stopped", "session-gone"] as const)
	test(`ended by ${how}: only × says he saw it`, async (t) => {
		const early = loanSamples(START).early, loan = { ...early, ended: { ...early.ended, how } }, w = await world(t, { loan });
		await w.press();
		await w.pass(HOUR);
		assert.deepEqual(w.calls, []);
		await w.click(w.part(".loan-x"));
		assert.deepEqual(w.calls, [seen(loan)]);
	});

test("its last turn ended well but one before did not: maybe not tidy, when, and only × says he saw it", async (t) => {
	say(t, "zh-TW");
	const { free } = loanSamples(START), loan = { ...free, ended: { ...free.ended, untidy: true as const } }, w = await world(t, { loan });
	assert.deepEqual([w.said().title, w.said().time, w.line()!.dataset.state], ["電腦空出來了，可能沒收好", "14:49", "early"]);
	await w.press();
	await w.pass(HOUR);
	assert.deepEqual(w.calls, []);
	await w.click(w.part(".loan-x"));
	assert.deepEqual(w.calls, [seen(loan)]);
});

test("the next agent's time is its own start, never the end before it", async (t) => {
	say(t, "zh-TW");
	const { next } = loanSamples(START), { since: _, ...unknown } = next.ended.next, w = await world(t, { loan: { ...next, ended: { ...next.ended, next: unknown } } });
	assert.equal(w.said().time, undefined);
	await w.snap({ ...next, ended: { ...next.ended, at: START - HOUR, next: { ...unknown, since: START - 5 * MIN } } });
	assert.equal(w.said().time, "14:45 起");
});

test("lent, late, or with another agent going on: no × and nothing is ever sent", async (t) => {
	for (const state of ["lent", "later", "next", "late"] as const) {
		const w = await world(t, { loan: loanSamples(START)[state] });
		assert.ok(w.part(".loan-x").hidden, state);
		await w.press();
		await w.pass(HOUR);
		assert.deepEqual(w.calls, [], state);
	}
});

test("another agent takes over within the ten seconds: nothing is sent; once it is done too, the new end is his to see", async (t) => {
	const s = loanSamples(START), w = await world(t, { loan: s.free });
	await w.press();
	await w.snap(s.next);
	await w.pass(MIN);
	assert.deepEqual(w.calls, []);
	const done = { ...s.free, ended: { at: w.clock.now, how: "turns-done" as const } };
	await w.snap(done);
	await w.pass(1000);
	await w.press();
	await w.pass(11_000);
	assert.deepEqual(w.calls, [seen(done)]);
});

test("× takes the line away at once and tells the server", async (t) => {
	say(t, "zh-TW");
	const free = loanSamples(START).free, w = await world(t, { loan: free });
	assert.equal(w.part(".loan-x").getAttribute("aria-label"), "知道了");
	await w.press();
	await w.click(w.part(".loan-x"));
	assert.deepEqual(w.calls, [seen(free)]);
	assert.equal(w.line(), null);
	await w.snap();
	await w.pass(HOUR);
	assert.equal(w.line(), null, "the next snapshot with it does not bring it back");
	assert.equal(w.calls.length, 1);
});

for (const [name, reply] of [["no answer", () => undefined], ["an error", () => ({ status: 500, body: {} })]] as const)
	test(`× with ${name}: the line comes back`, async (t) => {
		const w = await world(t, { loan: loanSamples(START).free, reply });
		await w.click(w.part(".loan-x"));
		assert.ok(w.line());
	});

test("× answered done: false (another loan or end stands): it stays away until the net shows that one", async (t) => {
	const s = loanSamples(START), w = await world(t, { loan: s.free, reply: () => ({ status: 200, body: { done: false } }) });
	await w.click(w.part(".loan-x"));
	assert.equal(w.line(), null);
	await w.snap({ ...s.free, id: "loan-second" });
	assert.ok(w.line());
});

test("a send that failed is tried again at his next press, not by itself", async (t) => {
	let fail = true;
	const free = loanSamples(START).free, w = await world(t, { loan: free, reply: () => (fail ? undefined : { status: 200, body: { done: true } }) });
	await w.press();
	await w.pass(11_000);
	assert.equal(w.calls.length, 1);
	await w.pass(HOUR);
	assert.equal(w.calls.length, 1);
	fail = false;
	await w.press();
	await w.pass(100);
	assert.deepEqual(w.calls, [seen(free), seen(free)]);
});

test("while he types it waits, so that nothing moves under him", async (t) => {
	const w = await world(t, { loan: loanSamples(START).free }), box = new El("textarea");
	page.body.append(box);
	box.focus();
	await w.fire("keydown", { key: "a", target: box });
	for (let i = 0; i < 10; i++) {
		await w.pass(2_000);
		await w.fire("input", { target: box });
	}
	assert.deepEqual(w.calls, []);
	await w.pass(10_000);
	assert.equal(w.calls.length, 1);
});

test("while the pointer is over the list it waits", async (t) => {
	const w = await world(t, { where: "ade", loan: loanSamples(START).free }), list = w.part(".ade-list");
	await w.fire("pointerover", { target: w.part(".ade-rows"), pointerType: "mouse" });
	await w.press();
	await w.pass(HOUR);
	assert.deepEqual(w.calls, []);
	assert.ok(list.contains(w.line()));
	await w.fire("pointerover", { target: w.part("#stage"), pointerType: "mouse" });
	await w.pass(2_000);
	assert.equal(w.calls.length, 1);
});

test("a finger that pressed the list leaves no pointer over it", async (t) => {
	const w = await world(t, { where: "ade", loan: loanSamples(START).free });
	await w.fire("pointerover", { target: w.part(".ade-rows"), pointerType: "touch" });
	await w.press();
	await w.pass(11_000);
	assert.equal(w.calls.length, 1);
});

// ---------- where it leads ----------
test("a press leads to the agent's conversation, after what stands over it has gone", async (t) => {
	const w = await world(t, { loan: loanSamples(START).lent }), go = w.part(".loan-go");
	assert.equal(go.getAttribute("href"), "w/wA/s/sample-shots");
	assert.equal(await w.click(go), true, "the router's own handler leaves it alone");
	assert.deepEqual([w.order, w.opened], [["talk", "open"], ["w/wA/s/sample-shots"]]);
	w.order.length = 0;
	assert.equal(await w.click(go, { metaKey: true }), false, "a new tab is the browser's");
	assert.deepEqual(w.order, []);
});

test("with another agent going on the line names that one, and leads to it or nowhere", async (t) => {
	const { next } = loanSamples(START), w = await world(t, { loan: next });
	assert.equal(w.part(".loan-go").getAttribute("href"), null, "never to the one that is done");
	for (const how of ["turns-done", "session-gone"] as const) {
		await w.snap({ ...next, ended: { ...next.ended, how, next: { ...next.ended.next, session: "home" } } });
		assert.equal(w.part(".loan-go").getAttribute("href"), "w/wA/s/home", how);
	}
	await w.click(w.part(".loan-go"));
	assert.deepEqual(w.opened, ["w/wA/s/home"]);
});

test("a session that is gone is no link", async (t) => {
	const lent = loanSamples(START).lent, w = await world(t, { loan: { ...lent, who: { session: "nobody", name: "首頁截圖比對" } } }), go = w.part(".loan-go");
	assert.equal(go.getAttribute("href"), null);
	await w.click(go);
	assert.deepEqual(w.opened, []);
	const early = loanSamples(START).early;
	await w.snap({ ...early, ended: { ...early.ended, how: "session-gone" } });
	assert.equal(w.part(".loan-go").getAttribute("href"), null);
});

test("in ADE the press shuts the paused pane and the toolbox that cover the conversation, also when its address is open already", async (t) => {
	const w = await world(t, { where: "phone", paused: true, loan: loanSamples(START).lent });
	w.part(".pz-door").click();
	await tick();
	assert.equal(w.part(".pz").hidden, false);
	await w.click(w.part(".loan-go"));
	assert.equal(w.part(".pz").hidden, true);
	await w.ade()!.openTools();
	assert.ok(w.find(".toolbox"));
	await w.turn("wide");
	await w.click(w.part(".loan-go"));
	assert.equal(w.find(".toolbox"), null);
});

test("pressed on ADE's settings page, a pane left open there does not stand over the conversation he goes to", async (t) => {
	const w = await world(t, { where: "phone", paused: true, loan: loanSamples(START).lent });
	w.part(".pz-door").click();
	await tick();
	page.body.dataset.route = "settings";
	w.ade()!.draw(false, w.net, { view: "settings" }, { view: "session", ws: "wA", key: "home" });
	await w.click(w.part(".loan-go"));
	delete page.body.dataset.route;
	w.drawAde();
	await tick();
	assert.equal(w.part(".pz").hidden, true);
});

// ---------- from the phone's notice ----------
const LOAN: Loan = loanSamples(START).later;
test("he comes from a notice: the line is marked, so that no card of Zen's hides it, until he has seen it once; a press on the notice is not that", async (t) => {
	const w = await world(t, { where: "zen", loan: LOAN }), came = () => w.line()!.hasAttribute("data-came");
	assert.equal(came(), false);
	w.draw.came(LOAN.id);
	assert.equal(came(), true);
	await w.pass(60_000);
	assert.equal(came(), true, "the page that came to the front says nothing of him");
	await w.press();
	await w.pass(9_999);
	assert.equal(came(), true);
	await w.pass(1);
	assert.equal(came(), false);
	assert.deepEqual(w.calls, [], "the computer is not his yet: nothing is told");
});
test("the sheet: a card of Zen's hides the line, but for the one he came for, which has a band of its own", () => {
	const sheet = readFileSync(new URL("../gui/loan.css", import.meta.url), "utf8");
	assert.match(sheet, /:is\(\.zen-card, \.zen-company\):not\(\[data-gone\]\)\) > \.loan:not\(\[data-came\]\) \{ display: none; \}/);
	assert.match(sheet, /#zen:has\(> \.loan\[data-came\]\) \{ --zen-band: \d+px !important; \}/);
});
test("from a notice of a loan that is over: marked until the line goes, and never for another loan", async (t) => {
	const w = await world(t, { where: "zen", loan: { ...LOAN, ended: { at: START - MIN, how: "failed" } } }), came = () => w.line()!.hasAttribute("data-came");
	w.draw.came(LOAN.id);
	await w.press();
	await w.pass(60_000);
	assert.equal(came(), true, "maybe not tidy: it stands until ×");
	await w.snap(null);
	assert.equal(w.line(), null);
	await w.snap({ ...LOAN, id: "another" });
	assert.equal(came(), false);
});
test("the notice was pressed before the first snapshot, and did not say which loan: the line comes marked, and the next loan's does not", async (t) => {
	const w = await world(t, { where: "zen" });
	w.draw.came("");
	assert.equal(w.line(), null);
	await w.snap(LOAN);
	assert.equal(w.line()!.hasAttribute("data-came"), true);
	await w.snap(null);
	await w.snap({ ...LOAN, id: "another" });
	assert.equal(w.line()!.hasAttribute("data-came"), false);
});

test("main.ts decides by the mode, which the settings page sets aside: from Zen he comes to the conversation, not back to Zen", () => {
	const main = readFileSync(new URL("../gui/main.ts", import.meta.url), "utf8");
	assert.match(main, /loanDoor\([^\n]*open: \(route\) => \(mode\.now\(\) === "zen" \? core\.leaveZen\(\{ route \}\) : router\.go\(route\)\)/);
});

test("in ADE's list an untidy end has its words to itself and its time under them; in Dashboard the settings stay in the header's row", () => {
	const rules = scopedRulesOf(readFileSync(new URL("../gui/loan.css", import.meta.url), "utf8")), has = (selector: string, body: RegExp) => assert.ok(rules.some((r) => r.selector === selector && body.test(r.body)), selector);
	has('.ade-find .loan[data-state="early"] .loan-words', /grid-column: 2 \/ -1/);
	has('.ade-find .loan[data-state="early"] :is(.loan-time, .loan-left)', /grid-area: 2 \/ 2/);
	has('.ade-find .loan[data-state="early"] .loan-time:has(+ .loan-left:not(:empty))', /grid-column: 3/);
	has("#hud:has(> .loan) > .link", /margin-right: 0/);
});

// ---------- the demo ----------
test("the demo puts a made-up loan of each state on the net and answers its × itself", async (t) => {
	const { loanFromUrl, LOAN_STATES } = await import("../gui/demo-loan.ts"), real = globalThis.fetch;
	t.after(() => (globalThis.fetch = real));
	t.mock.timers.enable({ apis: ["setTimeout"] });
	assert.deepEqual([...LOAN_STATES], ["lent", "later", "free", "next", "early", "late"]);
	for (const state of LOAN_STATES) {
		let net: Net = { bases: bases() };
		loanFromUrl(net, (edit) => edit(net), `?ade&loan=${state}`);
		assert.ok(net.loan, state);
		assert.ok(["home", "sample-shots"].includes(net.loan.who.session), "it leads to an agent of the demo");
		if (state !== "free") continue;
		const answer = globalThis.fetch("api/loan/seen", { method: "POST", body: "{}" });
		t.mock.timers.tick(500);
		assert.deepEqual(await (await answer).json(), { done: true });
		t.mock.timers.tick(700);
		assert.equal(net.loan, undefined);
	}
	const plain: Net = { bases: bases() };
	loanFromUrl(plain, () => assert.fail("nothing changes"), "?ade");
	assert.equal(plain.loan, undefined);
});
