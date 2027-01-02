import type { LoanPush } from "../src/contracts/loan.ts";

// The service worker of the phone's notices: it shows what the server pushes about the lent Mac while the page is shut (src/contracts/loan.ts `LoanPush`), and a press on the notice opens sb. It answers no request and keeps no page:
// the server answers every page from its own build. Only a page that turns the switch on registers it (push.ts). scripts/vite-worker.ts makes `sw.js` of it, with its sentences and its picture in it.
// The page leaves two things for it in the cache store (pushdoor.ts): `push/locale`, its language, and `push/at`, the page he had. `push/last` is the worker's own: the newest push.

interface Notice { title: string; body: string; data: string; close(): void }
type Extended<T = object> = T & { waitUntil(done: Promise<unknown>): void };
interface Events { install: Extended; push: Extended<{ data: { text(): string } | null }>; notificationclick: Extended<{ notification: Notice }> }
interface Client { url: string; focus(): Promise<unknown>; postMessage(said: { notice: string }): void }
declare const self: {
	navigator: Pick<Navigator, "language">; caches: CacheStorage; skipWaiting(): Promise<void>; setTimeout(fn: () => void, ms: number): unknown; fetch(url: string, init: RequestInit): Promise<Response>;
	registration: { scope: string; showNotification(title: string, o: { body: string; tag: string; badge: string; data: string; silent?: boolean; renotify?: boolean }): Promise<void> };
	clients: { matchAll(o: { type: "window"; includeUncontrolled: boolean }): Promise<Client[]>; openWindow(url: string): Promise<unknown> };
	addEventListener<K extends keyof Events>(type: K, on: (e: Events[K]) => void): void;
};
type Locale = "zh-TW" | "en";
/** The `sw_*` messages and the picture, written in by the build. */
declare const __WORDS__: Record<Locale, Record<string, string>>;
declare const __BADGE__: string;

/** So long it tries to reach the server after a press, and so soon again after a failure. Chrome lets it open a page for some 10 seconds after the press. */
const REACH_MS = 3000, AGAIN_MS = 500;
const scope = self.registration.scope;

const store = () => self.caches.open("sb-push");
/** What was left under the name; undefined also where the store fails, as on a full phone: the notice shows all the same. */
const kept = async (name: "locale" | "at" | "last") => {
	try { return await (await (await store()).match(`push/${name}`))?.text(); } catch { return undefined; }
};

/** What a push says; undefined when it cannot be read. */
function read(text: string): LoanPush | undefined {
	const p = parsed(text) as Partial<Record<string, unknown>> | undefined, time = (...ts: unknown[]) => ts.every(Number.isFinite);
	if (typeof p?.loan !== "string") return;
	return (p.kind === "free" && time(p.at, p.ended) && typeof p.how === "string") || (p.kind === "longer" && time(p.at, p.until)) ? (p as unknown as LoanPush) : undefined;
}
function parsed(text: string): { kind?: unknown } | undefined {
	try { return (JSON.parse(text) as { kind?: unknown } | null) ?? undefined; } catch { return undefined; }
}

// ---------- the words ----------
async function locale(): Promise<Locale> {
	const last = await kept("locale");
	return last === "zh-TW" || last === "en" ? last : /^zh/i.test(self.navigator.language) ? "zh-TW" : "en";
}
/** The time on this phone's clock. */
const clock = (at: number) => { const d = new Date(at); return [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":"); };
/** The notice of a push, without an agent's name: a locked screen shows it. */
function words(text: string, lang: Locale): [title: string, body: string] {
	const say = (id: string, of: Record<string, number> = {}) => __WORDS__[lang][`sw_${id}`]!.replace(/\{(\w+)\}/g, (_, name: string) => clock(of[name]!)), p = read(text);
	if (!p) return [say(parsed(text)?.kind === "free" ? "free" : "look"), ""];
	if (p.kind === "longer") return [say("later"), Number.isFinite(p.planned) ? say("moved", { planned: p.planned!, until: p.until }) : say("until", { until: p.until })];
	const time = p.ended;
	if (p.how !== "given-back" && p.how !== "turns-done") return [say("untidy"), say("stopped", { time })];
	return p.untidy ? [say("untidy"), say("done_untidy", { time })] : [say("free"), say("done", { time })];
}
/** Puts the notice up, in the place of the one before. `far`: the press on it did not reach the computer. */
async function show(text: string, { quiet = false, far = false } = {}) {
	const lang = await locale(), [title, body] = words(text, lang);
	const help = far && __WORDS__[lang][new URL(scope).hostname.endsWith(".ts.net") ? "sw_far_tailscale" : "sw_far_wifi"];
	await self.registration.showNotification(title, { body: [body, help].filter(Boolean).join(lang === "en" ? " " : ""), tag: "loan", badge: __BADGE__, data: text, ...(quiet ? { silent: true } : { renotify: true }) });
}

// ---------- a push ----------
/** Every push shows something, as the browser asks. One that is no newer than the last shows the last again, without a sound. */
async function take(text: string) {
	const p = read(text), last = await kept("last"), newest = last === undefined ? undefined : read(last);
	if (p && newest && p.at <= newest.at) return show(last!, { quiet: true });
	if (p) await store().then((s) => s.put("push/last", new Response(text))).catch(() => {});
	return show(text);
}
/** One after the other: two that come together read the same `last`. */
let taken: Promise<unknown> = Promise.resolve();

// ---------- a press ----------
/** Whether the server answers, whatever it says. A phone that has just woken fails at first. */
const reached = () => new Promise<boolean>((done) => {
	let over = false;
	const end = (yes: boolean) => ((over = true), done(yes));
	const ask = () => void (over || self.fetch(new URL("api/push", scope).href, { cache: "no-store" }).then(() => end(true), () => self.setTimeout(ask, AGAIN_MS)));
	self.setTimeout(() => end(false), REACH_MS);
	ask();
});
/** The open page of sb, if he has one, in front; it goes to the line itself (main.ts). A press may bring up one window only, so where this page goes away in that instant nothing opens: the notice stays for the next press. */
async function front(loan: string) {
	const page = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).find((c) => c.url.startsWith(scope));
	await page?.focus();
	page?.postMessage({ notice: loan });
	return Boolean(page);
}
async function press(notice: Notice) {
	const text = notice.data, loan = read(text)?.loan ?? "", last = await kept("last");
	if (!(await front(loan))) {
		if (!(await reached())) {
			const now = await kept("last");
			return show(now === undefined || now === last ? text : now, { quiet: true, far: true });
		}
		const at = new URL((await kept("at")) ?? "", scope), url = at.href.startsWith(scope) ? at : new URL(scope);
		url.searchParams.set("notice", loan);
		await self.clients.openWindow(url.href);
	}
	if ((await kept("last")) === last) notice.close(); // one that came meanwhile has its place, and closing this would take that one
}

self.addEventListener("install", (e) => e.waitUntil(self.skipWaiting())); // a newer build's takes over at once: no page hangs on it
self.addEventListener("push", (e) => {
	const text = e.data?.text() ?? "";
	e.waitUntil((taken = taken.catch(() => {}).then(() => take(text))));
});
self.addEventListener("notificationclick", (e) => e.waitUntil(press(e.notification)));
