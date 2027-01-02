import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { LoanEnd, LoanPush } from "../src/contracts/loan.ts";
import { workerFile } from "../scripts/vite-worker.ts";
import { freeWords } from "../src/server/loans.ts";
import { getLocale, overwriteGetLocale } from "../gui/paraglide/runtime.js";
import { El, page } from "./fake-dom.ts";

// The notices of the lent Mac on his paired phone (src/contracts/loan.ts `LoanPush`): the worker that shows them and opens sb (gui/sw.ts, run here as the build writes it), and the row 手機通知 that turns them on (gui/pushdoor.ts, its chunk gui/push.ts).
const BASE = "https://acme-mac.tail1234.ts.net:8443/t0ken/", WIFI = "https://192.168.1.20:8444/t0ken/", MIN = 60_000;
const at = (h: number, m: number) => new Date(2027, 0, 2, h, m).getTime(), START = at(15, 3);
const tick = async () => { for (let i = 0; i < 8; i++) await new Promise<void>((r) => setImmediate(r)); };

/** The cache store, whose keys are addresses under `base`. */
function stores(base: string) {
	const kept = new Map<string, string>(), url = (key: string) => new URL(key, base).href;
	return {
		kept, get: (name: string) => kept.get(url(`push/${name}`)),
		api: {
			open: async () => ({ put: async (key: string, r: Response) => void kept.set(url(key), await r.text()), match: async (key: string) => (kept.has(url(key)) ? new Response(kept.get(url(key))) : undefined) }),
			delete: async () => (kept.clear(), true),
		},
	};
}

// ---------- the worker ----------
const code = await workerFile(fileURLToPath(new URL("../gui", import.meta.url)));
interface Shown { title: string; body: string; tag: string; data: string; silent?: boolean; renotify?: boolean; badge?: string }
type Net = "answers" | "refuses" | "hangs" | "fails";

function worker({ base = BASE, language = "en-GB", locale = undefined as string | undefined, route = undefined as string | undefined, pages = [] as string[], net = "answers" as Net, full = false, broken = false, gone = false } = {}) {
	const on = new Map<string, (e: unknown) => void>(), store = stores(base), shown: Shown[] = [], order: string[] = [], fetched: string[] = [];
	const clock = { now: 0, timers: [] as { at: number; fn: () => void }[] }, w = { net };
	let windows = 0; // Chrome lets a press bring up one window, and a focus that fails has used it
	const bring = () => { if (!windows) throw new DOMException("Not allowed to open a window.", "InvalidAccessError"); windows = 0; };
	const storage = { ...store.api, open: async () => {
		if (broken) throw new DOMException("no store", "UnknownError");
		return { ...(await store.api.open()), ...(full ? { put: async () => { throw new DOMException("full", "QuotaExceededError"); } } : {}) };
	} };
	if (locale) store.kept.set(`${base}push/locale`, locale);
	if (route !== undefined) store.kept.set(`${base}push/at`, route);
	const clients = pages.map((url) => ({ url, focus: async function () { bring(); if (gone) throw new TypeError("The client was not found."); order.push(`focus ${url.replace(base, "/")}`); return this; }, postMessage: (said: unknown) => void order.push(`say ${JSON.stringify(said)}`) }));
	const self = {
		location: new URL("sw.js", base), navigator: { language }, caches: storage,
		registration: { scope: base, showNotification: async (title: string, o: Omit<Shown, "title">) => void shown.push({ title, ...o }) },
		clients: { matchAll: async (o: unknown) => (assert.deepEqual(o, { type: "window", includeUncontrolled: true }), clients), openWindow: async (url: string) => (bring(), order.push(`open ${url.replace(base, "/")}`), {}) },
		fetch: (url: string | URL) => {
			fetched.push(String(url).replace(base, "/"));
			return w.net === "answers" ? Promise.resolve(new Response("{}")) : w.net === "refuses" ? Promise.resolve(new Response("", { status: 401 })) : w.net === "hangs" ? new Promise(() => {}) : Promise.reject(new TypeError("Failed to fetch"));
		},
		setTimeout: (fn: () => void, ms: number) => void clock.timers.push({ at: clock.now + ms, fn }),
		skipWaiting: async () => void order.push("skip"),
		addEventListener: (type: string, fn: (e: unknown) => void) => void on.set(type, fn),
	};
	new Function("self", code)(self);
	const fire = (type: string, e: object) => {
		const waits: Promise<unknown>[] = [];
		on.get(type)!({ waitUntil: (p: Promise<unknown>) => void waits.push(p), ...e });
		assert.ok(waits.length, `${type} keeps the worker awake`);
		return Promise.all(waits);
	};
	return {
		on, store, shown, order, fetched, set net(to: Net) { w.net = to; },
		async push(body: LoanPush | string | undefined) { await fire("push", { data: body === undefined ? null : { text: () => (typeof body === "string" ? body : JSON.stringify(body)) } }); return shown.at(-1)!; },
		/** He presses the notice that is shown. */
		async press(ms = 0) {
			windows = 1;
			const notice = shown.at(-1)!, done = fire("notificationclick", { notification: { ...notice, close: () => void order.push("close") } });
			done.catch(() => {}); // the caller has it after the clock
			await tick();
			for (const end = clock.now + ms; ; ) {
				const due = clock.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
				if (!due) break;
				clock.timers = clock.timers.filter((t) => t !== due);
				clock.now = due.at;
				due.fn();
				await tick();
			}
			return done;
		},
		install: () => fire("install", {}),
	};
}
const free = (o: Partial<Extract<LoanPush, { kind: "free" }>> = {}): LoanPush => ({ loan: "loan-a", at: at(15, 1), kind: "free", ended: at(15, 1), how: "turns-done", ...o });
const longer = (o: Partial<Extract<LoanPush, { kind: "longer" }>> = {}): LoanPush => ({ loan: "loan-a", at: at(14, 50), kind: "longer", planned: at(15, 10), until: at(15, 40), ...o });
const said = ({ title, body }: Shown) => [title, body];

const TEXTS: [string, LoanPush, zh: [string, string], en: [string, string]][] = [
	["its turns are done", free(), ["電腦可以用了", "15:01 用完的。"], ["Your Mac is free", "Done at 15:01."]],
	["it gave the Mac back", free({ how: "given-back" }), ["電腦可以用了", "15:01 用完的。"], ["Your Mac is free", "Done at 15:01."]],
	["a turn before the last one failed", free({ untidy: true }), ["電腦空出來了", "15:01 用完的，可能沒收好。"], ["Your Mac is free", "Done at 15:01, maybe not tidy."]],
	["it failed", free({ how: "failed", ended: at(14, 32) }), ["電腦空出來了", "14:32 停下來的，可能沒收好。"], ["Your Mac is free", "Stopped at 14:32, maybe not tidy."]],
	["it was stopped", free({ how: "stopped", ended: at(14, 32) }), ["電腦空出來了", "14:32 停下來的，可能沒收好。"], ["Your Mac is free", "Stopped at 14:32, maybe not tidy."]],
	["its session is gone", free({ how: "session-gone", ended: at(9, 5) }), ["電腦空出來了", "09:05 停下來的，可能沒收好。"], ["Your Mac is free", "Stopped at 09:05, maybe not tidy."]],
	["it needs longer", longer(), ["電腦會晚一點還", "原本約 15:10，改到約 15:40。"], ["Your Mac will be back later", "Was about 15:10, now about 15:40."]],
	["it needs longer, and no end was said before", longer({ planned: undefined }), ["電腦會晚一點還", "改到約 15:40。"], ["Your Mac will be back later", "Now about 15:40."]],
];
for (const [name, push, zh, en] of TEXTS)
	test(`worded in both languages: ${name}`, async () => {
		assert.deepEqual(said(await worker({ locale: "zh-TW" }).push(push)), zh);
		assert.deepEqual(said(await worker({ locale: "en", language: "zh-TW" }).push(push)), en, "the page's language, not the browser's");
	});

test("a phone and the Mac's own banner say the same of a loan that ended", async () => {
	for (const locale of ["zh-TW", "en"] as const)
		for (const how of ["given-back", "turns-done", "failed", "stopped", "session-gone"] satisfies LoanEnd[])
			for (const untidy of [undefined, true] as const)
				assert.deepEqual(said(await worker({ locale }).push(free({ how, ...(untidy ? { untidy } : {}) }))), freeWords({ ended: at(15, 1), how, ...(untidy ? { untidy } : {}) }, locale, START));
});

test("with no language left by the page: Chinese in a Chinese browser, else English", async () => {
	for (const [language, title] of [["zh-TW", "電腦可以用了"], ["zh-CN", "電腦可以用了"], ["en-US", "Your Mac is free"], ["fr", "Your Mac is free"]] as const) assert.equal((await worker({ language }).push(free())).title, title, language);
});

test("the newest `at` wins under one tag: an older push, or the same one again, shows the newest without a sound", async () => {
	const w = worker({ locale: "zh-TW" });
	let n = await w.push(longer());
	assert.deepEqual([n.tag, n.renotify, n.silent], ["loan", true, undefined]);
	n = await w.push(free());
	assert.deepEqual([n.title, n.tag, n.renotify, n.silent], ["電腦可以用了", "loan", true, undefined], "a newer one takes its place and rings");
	n = await w.push(longer());
	assert.deepEqual([...said(n), n.tag, n.renotify, n.silent], ["電腦可以用了", "15:01 用完的。", "loan", undefined, true]);
	n = await w.push(free());
	assert.deepEqual([n.title, n.silent], ["電腦可以用了", true]);
	assert.equal(w.shown.length, 4, "every push shows something");
	const both = worker({ locale: "zh-TW" });
	await Promise.all([both.push(free()), both.push(longer())]);
	assert.equal(both.shown.at(-1)!.title, "電腦可以用了", "two at once");
});

test("a push it cannot read: plainly free only if it says so, else a line that says only to look at sb", async () => {
	for (const [body, zh] of [['{"kind":"free"}', "電腦可以用了"], ['{"kind":"free","ended":"soon","how":"turns-done"}', "電腦可以用了"], ['{"kind":"longer"}', "看一下 sb"], ['{"kind":"lent","at":1}', "看一下 sb"], ["{", "看一下 sb"], ["null", "看一下 sb"], [undefined, "看一下 sb"]] as const)
		assert.deepEqual(said(await worker({ locale: "zh-TW" }).push(body)), [zh, ""], String(body));
	assert.equal((await worker().push("{")).title, "Take a look at sb");
});

test("the notice brings its own picture: nothing is fetched to show it, so one shows at once while the Mac cannot be reached", async () => {
	const w = worker({ net: "hangs" }), n = await w.push(free());
	assert.match(n.badge!, /^data:image\/png;base64,/);
	assert.deepEqual(w.fetched, []);
});

test("pressed with sb open: that page comes to the front and is told, without asking the server", async () => {
	const w = worker({ pages: ["https://acme-mac.tail1234.ts.net:8443/other/", `${BASE}settings`], net: "hangs" });
	await w.push(free());
	await w.press();
	assert.deepEqual(w.order, ["focus /settings", 'say {"notice":"loan-a"}', "close"]);
	assert.deepEqual(w.fetched, []);
});

test("pressed with sb shut: it opens where he was, and any answer of the server counts as reached", async () => {
	for (const net of ["answers", "refuses"] as const) {
		const w = worker({ route: "w/wA/s/home?at=e1", net });
		await w.push(free());
		await w.press();
		assert.deepEqual([w.fetched, w.order], [["/api/push"], ["open /w/wA/s/home?at=e1&notice=loan-a", "close"]], net);
	}
	const w = worker();
	await w.push(free());
	await w.press();
	assert.deepEqual(w.order, ["open /?notice=loan-a", "close"]);
	const out = worker({ route: "//evil.example/x" });
	await out.push(free());
	await out.press();
	assert.deepEqual(out.order, ["open /?notice=loan-a", "close"], "never out of the page's own folder");
});

for (const [name, base, zh, en] of [
	["Tailscale", BASE, "15:01 用完的。現在連不到你的電腦。看一下 Tailscale 有沒有開，再按這則通知。", "Done at 15:01. Cannot reach your Mac right now. Check that Tailscale is on, then press this again."],
	["the same Wi-Fi", WIFI, "15:01 用完的。現在連不到你的電腦。連上和電腦同一個 Wi-Fi，再按這則通知。", "Done at 15:01. Cannot reach your Mac right now. Join the same Wi-Fi as your Mac, then press this again."],
] as const)
	test(`pressed without reaching the Mac over ${name}: after 3 seconds the same notice stands again, without a sound, and says what to do`, async () => {
		for (const [locale, body] of [["zh-TW", zh], ["en", en]] as const)
			for (const net of ["hangs", "fails"] as const) {
				const w = worker({ base, locale, net });
				await w.push(free());
				await w.press(3000);
				assert.deepEqual([w.order, w.shown.length, w.shown[1]!.title, w.shown[1]!.body, w.shown[1]!.tag, w.shown[1]!.silent], [[], 2, w.shown[0]!.title, body, "loan", true]);
				w.net = "answers";
				await w.press();
				assert.deepEqual(w.order, ["open /?notice=loan-a", "close"], "the next press opens it");
			}
	});

test("a phone that has just woken may fail at first: it asks again within the 3 seconds", async () => {
	const w = worker({ net: "fails" });
	await w.push(free());
	const pressed = w.press(1000);
	await tick();
	w.net = "answers";
	await pressed;
	assert.deepEqual(w.order, ["open /?notice=loan-a", "close"]);
	assert.equal(w.shown.length, 1);
});

test("a store that fails, as on a full phone, stops no notice and no press", async () => {
	for (const o of [{ full: true }, { broken: true }]) {
		const w = worker({ language: "zh-TW", ...o });
		assert.deepEqual(said(await w.push(free())), ["電腦可以用了", "15:01 用完的。"], JSON.stringify(o));
		await w.press();
		assert.deepEqual(w.order, ["open /?notice=loan-a", "close"], JSON.stringify(o));
	}
});

test("the open page goes away as he presses: the notice stays for the next press", async () => {
	const w = worker({ pages: [`${BASE}settings`], gone: true });
	await w.push(free());
	await assert.rejects(w.press());
	assert.deepEqual(w.order, []);
});

test("a newer notice that came while it asked is not put away by the older one", async () => {
	const w = worker({ locale: "zh-TW", net: "hangs" });
	await w.push(longer());
	const pressed = w.press(3000);
	await w.push(free());
	await pressed;
	assert.match(said(w.shown.at(-1)!).join(" "), /^電腦可以用了 15:01 用完的。現在連不到/);
});

test("one that came while it asked stays, also when the server then answers", async () => {
	const w = worker({ locale: "zh-TW", net: "fails" });
	await w.push(longer());
	const pressed = w.press(1000);
	await w.push(free());
	w.net = "answers";
	await pressed;
	assert.deepEqual(w.order, ["open /?notice=loan-a"], "nothing is put away");
});

test("the worker answers no page and keeps none, and a newer one takes its place at once", async () => {
	const w = worker();
	assert.deepEqual([...w.on.keys()].sort(), ["install", "notificationclick", "push"]);
	await w.install();
	assert.deepEqual(w.order, ["skip"]);
	await w.push(free());
	assert.deepEqual([...w.store.kept.keys()], [`${BASE}push/last`]);
});

// ---------- the row ----------
const english = getLocale;
const KEY = Buffer.alloc(65, 4).toString("base64url"), OLD = Buffer.alloc(65, 5).toString("base64url");
interface Sub { endpoint: string; key: string }
interface Phone {
	permission?: NotificationPermission;
	/** What the browser's question comes to. */ answer?: NotificationPermission;
	/** The subscription the browser has, with its key. */ sub?: string;
	on?: boolean; status?: number; post?: number;
	/** No workers, as in an iPhone's own browser. */ bare?: boolean;
	subscribe?: () => void;
	/** The page can show a notice itself: a laptop. */ own?: boolean;
	registered?: boolean;
}
const ROW = { "zh-TW": "提醒", en: "Remind" };

/** The settings page's two rows on a phone, and the browser under them. */
async function phone(t: TestContext, o: Phone = {}, locale: "en" | "zh-TW" = "zh-TW") {
	const { pushDoor, ownNotices, takeNotice } = await import("../gui/pushdoor.ts");
	const w = { permission: o.permission ?? "default", sub: o.sub ? ({ endpoint: "https://fcm.googleapis.com/x", key: o.sub } as Sub) : undefined, on: o.on ?? false, registered: o.registered ?? Boolean(o.sub), status: o.status ?? 200, post: o.post ?? 200, asked: 0, subs: 0, drawn: [] as string[] };
	const store = stores(BASE), calls: string[] = [], arrived: string[] = [], heard: ((e: unknown) => void)[] = [], told: (() => void)[] = [];
	let answer: ((p: NotificationPermission) => void) | undefined;
	const sub = (s: Sub) => ({ options: { applicationServerKey: new Uint8Array(Buffer.from(s.key, "base64url")).buffer }, toJSON: () => ({ endpoint: s.endpoint, keys: { p256dh: "p", auth: "a" } }), unsubscribe: async () => (calls.push("unsubscribe"), (w.sub = undefined), true) });
	const reg = {
		active: {}, unregister: async () => (calls.push("unregister"), (w.registered = false), true),
		pushManager: {
			getSubscription: async () => (w.sub ? sub(w.sub) : null),
			subscribe: async ({ userVisibleOnly, applicationServerKey }: { userVisibleOnly: boolean; applicationServerKey: string }) => {
				assert.ok(userVisibleOnly && !w.sub, "one subscription, for notices that show");
				o.subscribe?.();
				calls.push("subscribe");
				return sub((w.sub = { endpoint: "https://fcm.googleapis.com/new", key: applicationServerKey }));
			},
		},
	};
	class Notice {
		static get permission() { return w.permission; }
		static requestPermission = () => (w.asked++, new Promise<NotificationPermission>((done) => (answer = (p) => done((w.permission = p)))));
		constructor(_title: string, options?: { data?: unknown }) {
			if (!o.own) throw new TypeError("Illegal constructor. Use ServiceWorkerRegistration.showNotification() instead.");
			structuredClone(options?.data); // as the constructor does, before anything shows
			assert.fail("it showed a notice");
		}
		close() {}
	}
	const serviceWorker = { register: async (url: string) => (calls.push(`register ${url}`), (w.registered = true), reg), getRegistration: async () => (w.registered ? reg : undefined), addEventListener: (_: string, fn: (e: unknown) => void) => void heard.push(fn) };
	const was = Object.getOwnPropertyDescriptor(globalThis, "navigator"), keep = { Notification: globalThis.Notification, PushManager: globalThis.PushManager, caches: globalThis.caches, fetch: globalThis.fetch };
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { ...(o.bare ? {} : { serviceWorker }), permissions: { query: async () => ({ addEventListener: (_: string, fn: () => void) => void told.push(fn) }) } } });
	Object.assign(globalThis, { Notification: o.bare ? undefined : Notice, PushManager: o.bare ? undefined : class {}, caches: store.api, fetch: async (path: string, init?: { method?: string; body?: string }) => {
		const post = init?.method === "POST";
		calls.push(`${post ? "POST" : "GET"} ${path}${post && init.body !== "{}" ? ` ${init.body}` : ""}`);
		const status = post ? w.post : w.status;
		if (!status) throw new TypeError("Failed to fetch");
		if (status >= 400) return new Response(JSON.stringify(status === 403 ? { error: "local_only" } : {}), { status });
		if (post) w.on = path.endsWith("/on");
		return new Response(JSON.stringify(post ? { on: w.on } : { key: KEY, on: w.on }));
	} });
	overwriteGetLocale(() => locale);
	for (const key of Object.keys(page.on)) delete page.on[key];
	t.after(() => { Object.assign(globalThis, keep); Object.defineProperty(globalThis, "navigator", was!); overwriteGetLocale(english); });
	const remind = Object.assign(new El("button"), { id: "remind" }), row = Object.assign(new El("div"), { className: "set-row" }), name = new El("span"), note = Object.assign(new El("p"), { id: "remind-note" }), group = new El("section"), next = new El("div");
	name.textContent = ROW[locale];
	row.append(name, remind);
	group.append(row, note, next);
	page.body.replaceChildren(group);
	let loads = 0;
	const door = pushDoor({ phone: !ownNotices(), load: async () => (loads++, (await import("../gui/push.ts")).mountPush), locale: () => locale, arrived: (loan) => void arrived.push(loan) });
	await tick();
	const button = () => group.querySelector("#push") as El | null, text = (s: string) => group.querySelectorAll(s).map((el) => el.textContent);
	const press = async () => { button()!.click(); await tick(); };
	return {
		w, store, calls, arrived, door, group, press, takeNotice, remind: () => group.querySelector("#remind"), loads: () => loads,
		open: async () => { door.visit(); await tick(); },
		/** Name, the word at the right (in brackets where it can be pressed), and the notes. */
		row: () => { const b = button(), word = b && !b.hidden ? `[${b.textContent}]` : text(".push-none:not([hidden])").join(""); return [text(".push-name").join(""), word, ...text(".set-note")]; },
		state: () => button()?.dataset.state, pressed: () => button()?.getAttribute("aria-pressed"),
		answer: async (p: NotificationPermission) => { answer!(p); await tick(); },
		/** He changed the browser's permission, or came back to the page. */
		permit: async (p: NotificationPermission) => { w.permission = p; for (const fn of told) fn(); await tick(); },
		back: async () => { for (const fn of page.on.visibilitychange ?? []) fn({ target: page }); await tick(); },
		hear: async (data: unknown) => { for (const fn of heard) fn({ data }); await tick(); },
	};
}
const WHAT = "你借出的電腦可以用了、會晚一點還、提早結束時，會通知這支手機，網頁關著也會。手機放著時，可能拿起來才看到。";
const GOOGLE = "通知會經過 Google：內容有加密，它看不到寫什麼，但知道什麼時候傳了、大約多長。";
const WHAT_EN = "Tells this phone when your lent Mac is free, will be back later, or ended early, even with this page closed. A phone left lying may show it only once you pick it up.";
const GOOGLE_EN = "Notices go through Google: the text is encrypted and Google cannot read it, but it sees when one was sent and about how long it is.";
const changes = (calls: string[]) => calls.filter((c) => !c.startsWith("GET"));

test("on a phone the row 手機通知 stands where 提醒 was, off; nothing is asked, shown or registered before a press", async (t) => {
	const p = await phone(t);
	assert.deepEqual([p.remind(), p.loads(), p.calls], [null, 0, []], "its chunk waits for the settings");
	await p.open();
	assert.deepEqual(p.row(), ["手機通知", "[關]", WHAT, GOOGLE]);
	assert.deepEqual([p.loads(), p.w.asked, changes(p.calls), p.store.kept.size], [1, 0, [], 0]);
});

test("a press: the browser asks, he allows, and it says on only once the server has the subscription", async (t) => {
	const p = await phone(t);
	p.door.route("w/wA/s/home");
	await p.open();
	await p.press();
	assert.deepEqual([...p.row(), p.state()], ["手機通知", "[待允許]", "瀏覽器正在問你，請按「允許」。", "ask"]);
	await p.press();
	assert.equal(p.w.asked, 1, "a second press while it asks does nothing");
	await p.answer("granted");
	assert.deepEqual([...p.row(), p.state(), p.pressed()], ["手機通知", "[開]", WHAT, "on", "true"]);
	assert.deepEqual(changes(p.calls), ["register sw.js", "subscribe", 'POST api/push/on {"endpoint":"https://fcm.googleapis.com/new","keys":{"p256dh":"p","auth":"a"}}']);
	assert.equal(p.w.sub!.key, KEY);
	assert.deepEqual([p.store.get("locale"), p.store.get("at")], ["zh-TW", "w/wA/s/home"], "what the worker needs with the page shut");
});

test("while it is being turned on it says so, and not that it is on", async (t) => {
	const p = await phone(t, { permission: "granted" }), real = globalThis.fetch;
	await p.open();
	let go!: () => void;
	globalThis.fetch = async (...a) => (await new Promise<void>((r) => (go = r)), real(...a));
	await p.press();
	assert.deepEqual([...p.row(), p.state(), p.pressed()], ["手機通知", "[正在開…]", WHAT, "ask", "false"]);
	globalThis.fetch = real;
	go();
	await tick();
	assert.equal(p.row()[1], "[開]");
});

test("the browser's question shut without an answer: it says so, and the next press asks again", async (t) => {
	const p = await phone(t);
	await p.open();
	await p.press();
	await p.answer("default");
	assert.deepEqual(p.row(), ["手機通知", "[待允許]", "還沒有允許。再按一次，瀏覽器會再問。", GOOGLE]);
	await p.back();
	assert.equal(p.row()[1], "[待允許]", "coming back to the page leaves what it said");
	await p.press();
	assert.equal(p.w.asked, 2);
	assert.deepEqual(changes(p.calls), []);
});

const BLOCKED = ["手機通知", "[被擋]", "瀏覽器擋住了通知。按網址左邊的圖示，選「權限」，再把「通知」改成允許。", "那裡已經允許的話，到手機設定裡允許瀏覽器傳通知。"];
test("refused, now or before: blocked, with the way out; once he lifts it the row is off and waits for his press", async (t) => {
	const p = await phone(t);
	await p.open();
	await p.press();
	await p.answer("denied");
	assert.deepEqual([...p.row(), p.state()], [...BLOCKED, "blocked"]);
	await p.permit("granted");
	assert.deepEqual([...p.row(), changes(p.calls)], ["手機通知", "[關]", WHAT, GOOGLE, []]);
	const before = await phone(t, { permission: "denied", sub: KEY, on: true });
	await before.open();
	assert.deepEqual(before.row(), BLOCKED);
	assert.deepEqual([before.w.sub, before.w.on, before.w.registered], [undefined, false, false], "what was on ends, so that lifting the block turns nothing on");
	await before.permit("granted");
	assert.equal(before.row()[1], "[關]");
});

const FAILED = ["手機通知", "[關]", "沒有開成，現在還是關的。確認手機能上網，再按一次。"];
for (const [name, o] of [["the browser gets no subscription", { subscribe: () => { throw new DOMException("no network", "AbortError"); } }], ["the server errs", { post: 500 }], ["the server does not answer", { post: 0 }]] as [string, Phone][])
	test(`it did not work (${name}): off, and it is off: nothing is left behind`, async (t) => {
		const p = await phone(t, { permission: "granted", ...o });
		await p.open();
		await p.press();
		assert.deepEqual([...p.row(), p.state()], [...FAILED, "off"]);
		assert.equal(p.group.querySelector(".push-notes")!.dataset.tone, "said", "the reason stands in the text's colour");
		assert.deepEqual([p.w.sub, p.w.registered, p.store.kept.size], [undefined, false, 0]);
	});

/** Each POST waits until it is let go, as on a phone that lost the network as he pressed. */
function hold() {
	const real = globalThis.fetch, held: (() => void)[] = [], w = { on: true, held };
	globalThis.fetch = async (...a) => (w.on && a[1]?.method === "POST" && (await new Promise<void>((go) => held.push(go))), real(...a));
	return w;
}
test("turning on hangs: after 20 seconds it has failed, the next press begins anew, and what the first still waits for takes nothing away", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const p = await phone(t, { permission: "granted" }), net = hold();
	await p.open();
	await p.press();
	t.mock.timers.tick(19_999);
	await tick();
	assert.equal(p.row()[1], "[正在開…]");
	t.mock.timers.tick(1);
	await tick();
	assert.deepEqual(p.row(), FAILED);
	net.on = false;
	await p.press();
	assert.equal(p.row()[1], "[開]");
	p.w.post = 500;
	net.held[0]!(); // the first is answered at last, with an error
	await tick();
	assert.deepEqual([p.row()[1], p.w.registered, Boolean(p.w.sub), changes(p.calls).filter((c) => /unsub|unreg|off/.test(c))], ["[開]", true, true, []]);
});

test("turning on comes about after it was said to have failed: the row says on", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const p = await phone(t, { permission: "granted" }), net = hold();
	await p.open();
	await p.press();
	t.mock.timers.tick(20_000);
	await tick();
	assert.deepEqual(p.row(), FAILED);
	net.held[0]!();
	await tick();
	assert.equal(p.row()[1], "[開]");
});

test("turned off while the server does not answer: off after 5 seconds, and the browser keeps nothing", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const p = await phone(t, { permission: "granted", sub: KEY, on: true });
	hold();
	await p.open();
	assert.equal(p.row()[1], "[開]");
	await p.press();
	t.mock.timers.tick(5000);
	await tick();
	assert.deepEqual([p.row()[1], p.w.sub, p.w.registered], ["[關]", undefined, false]);
});

const UNABLE = ["手機通知", "不能用", "這個瀏覽器收不到。請在 Android 手機上用 Chrome 打開 sb。"];
test("a browser that cannot: no button and the reason; also one whose service the server does not send to", async (t) => {
	const bare = await phone(t, { bare: true });
	await bare.open();
	assert.deepEqual(bare.row(), UNABLE);
	const other = await phone(t, { permission: "granted", post: 400 });
	await other.open();
	await other.press();
	assert.deepEqual(other.row(), UNABLE);
	assert.deepEqual([other.w.sub, other.w.registered], [undefined, false]);
	await other.back();
	assert.deepEqual(other.row(), UNABLE);
});

test("a page that is not paired: no button, the way to pair, and nothing registered", async (t) => {
	for (const status of [401, 403]) {
		const p = await phone(t, { status, permission: "granted" });
		await p.open();
		assert.deepEqual(p.row(), ["手機通知", "不能用", "這個網頁沒有和你的電腦配對。到電腦的「設定 → 手機與裝置」配對，就可以開。"], String(status));
		assert.deepEqual([changes(p.calls), p.w.registered], [[], false]);
	}
	const late = await phone(t, { permission: "granted" });
	await late.open();
	late.w.status = 401;
	await late.press();
	assert.equal(late.row()[1], "不能用", "unpaired since the row was drawn");
	assert.deepEqual(changes(late.calls), []);
});

test("on only when the browser has a subscription with the server's present key and the server says on", async (t) => {
	for (const [name, o, word] of [
		["both", { sub: KEY, on: true }, "[開]"], ["the server does not know it", { sub: KEY, on: false }, "[關]"], ["the browser has none", { on: true, registered: true }, "[關]"], ["another key", { sub: OLD, on: true }, "[關]"],
	] as [string, Phone, string][]) {
		const p = await phone(t, { permission: "granted", ...o });
		await p.open();
		assert.equal(p.row()[1], word, name);
		assert.deepEqual(changes(p.calls), [], "looking changes nothing");
	}
});

test("a subscription with another key is made anew at his next press", async (t) => {
	const p = await phone(t, { permission: "granted", sub: OLD, on: true });
	await p.open();
	await p.press();
	assert.deepEqual([p.row()[1], p.w.sub!.key], ["[開]", KEY]);
	assert.deepEqual(changes(p.calls).slice(0, 3), ["register sw.js", "unsubscribe", "subscribe"]);
});

test("off: the browser's subscription and the server's both end, and the worker goes", async (t) => {
	const p = await phone(t, { permission: "granted", sub: KEY, on: true });
	await p.open();
	await p.press();
	assert.deepEqual(p.row(), ["手機通知", "[關]", WHAT, GOOGLE]);
	assert.deepEqual([p.w.sub, p.w.on, p.w.registered, p.store.kept.size], [undefined, false, false, 0]);
	assert.ok(p.calls.includes("POST api/push/off"));
});

test("while the server has not answered the row says neither on nor off; it looks again when the page is live", async (t) => {
	const p = await phone(t, { permission: "granted", sub: KEY, on: true, status: 0 });
	await p.open();
	assert.deepEqual(p.row(), ["手機通知", ""]);
	p.w.status = 200;
	p.door.live();
	await tick();
	assert.equal(p.row()[1], "[開]");
});

test("the row in English", async (t) => {
	const p = await phone(t, {}, "en"), rows: string[][] = [];
	await p.open();
	rows.push(p.row());
	await p.press(); rows.push(p.row());
	await p.answer("default"); rows.push(p.row());
	await p.press(); await p.answer("denied"); rows.push(p.row());
	await p.permit("granted");
	p.w.post = 500;
	await p.press(); rows.push(p.row());
	p.w.post = 200;
	await p.press(); rows.push(p.row());
	assert.deepEqual(rows, [
		["Phone notices", "[Off]", WHAT_EN, GOOGLE_EN],
		["Phone notices", "[Allow?]", "Your browser is asking. Press Allow."],
		["Phone notices", "[Allow?]", "Not allowed yet. Press again and the browser asks again.", GOOGLE_EN],
		["Phone notices", "[Blocked]", "The browser blocks notifications. Press the icon left of the address, choose Permissions, and allow Notifications.", "Already allowed there? Then allow the browser's notifications in the phone's settings."],
		["Phone notices", "[Off]", "That did not work, and it is still off. Check that the phone is online, then press again."],
		["Phone notices", "[On]", WHAT_EN],
	]);
	const unable = await phone(t, { bare: true }, "en");
	await unable.open();
	assert.deepEqual(unable.row(), ["Phone notices", "Not here", "This browser cannot get them. Open sb in Chrome on an Android phone."]);
	const unpaired = await phone(t, { status: 401 }, "en");
	await unpaired.open();
	assert.deepEqual(unpaired.row(), ["Phone notices", "Not here", "This page is not paired with your computer. Pair it there, under Settings → Phone & devices."]);
});

test("a laptop, whose page can show a notice itself, keeps 提醒; finding that out shows none, even where he has allowed them", async (t) => {
	const p = await phone(t, { own: true, permission: "granted" });
	await p.open();
	p.door.route("w/wA");
	await p.hear({ notice: "loan-a" });
	assert.ok(p.remind());
	assert.deepEqual([p.loads(), p.calls, p.store.kept.size, p.arrived], [0, [], 0, []]);
});

test("a page with the switch on leaves its language and its place for the worker; one without leaves nothing", async (t) => {
	const on = await phone(t, { permission: "granted", sub: KEY, on: true });
	assert.equal(on.store.get("locale"), "zh-TW", "at once, before any settings");
	on.door.route("a/home");
	await tick();
	assert.equal(on.store.get("at"), "a/home");
	const off = await phone(t);
	off.door.route("a/home");
	await tick();
	assert.equal(off.store.kept.size, 0);
});

test("the page hears which notice he pressed: told by the worker where it was open, by its address where it was opened", async (t) => {
	const p = await phone(t, { permission: "granted", sub: KEY, on: true });
	await p.hear({ notice: "loan-a" });
	await p.hear({ other: 1 });
	assert.deepEqual(p.arrived, ["loan-a"]);
	const wrote: string[] = [], kept = { location: globalThis.location, history: globalThis.history };
	t.after(() => void Object.assign(globalThis, kept));
	Object.assign(globalThis, { history: { state: { depth: 1 }, replaceState: (_: unknown, __: string, url: string) => void wrote.push(url) }, location: { pathname: "/t0ken/w/wA/s/home", search: "?at=e1&notice=loan-a" } });
	assert.equal(p.takeNotice(), "loan-a");
	Object.assign(globalThis, { location: { pathname: "/t0ken/", search: "?notice=" } });
	assert.equal(p.takeNotice(), "");
	Object.assign(globalThis, { location: { pathname: "/t0ken/", search: "" } });
	assert.equal(p.takeNotice(), undefined);
	assert.deepEqual(wrote, ["/t0ken/w/wA/s/home?at=e1", "/t0ken/"], "the address is his own again");
});

test("main.ts: this computer's own page never has the row, and a notice leads to where the line stands", () => {
	const main = readFileSync(new URL("../gui/main.ts", import.meta.url), "utf8");
	assert.match(main, /phone: __LIVE__ \? !allowed\.server && !ownNotices\(\) :/);
	assert.match(main, /arrived = \(loan: string\) => \(core\.toLine\(\), inAde\(\) && ade\?\.talk\(\), showLoan\.came\(loan\)\)/);
});

// ---------- the demo ----------
test("the demo draws each state of the row by the real row", async (t) => {
	const { pushFromUrl, PUSH_STATES } = await import("../gui/demo-push.ts");
	const words: Record<string, string> = { off: "[關]", asking: "[待允許]", again: "[待允許]", turning: "[正在開…]", on: "[開]", failed: "[關]", blocked: "[被擋]", unable: "不能用", unpaired: "不能用" };
	assert.deepEqual([...PUSH_STATES], Object.keys(words));
	for (const state of PUSH_STATES) {
		const p = await phone(t);
		assert.equal(pushFromUrl(`?push=${state}`, () => (p.group.querySelector("#push")!.click(), true)), true);
		await p.open();
		await new Promise((r) => setTimeout(r, 20));
		await tick();
		assert.equal(p.row()[1], words[state], state);
	}
	assert.equal(pushFromUrl("?ade", () => true), false);
});
