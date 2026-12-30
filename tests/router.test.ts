import assert from "node:assert/strict";
import { test } from "node:test";
import { sheet } from "../gui/backstack.ts";
import { createRouter, depthOf, formatRoute, netOf, parseRoute, type Route, SECTIONS, upOf, watchOf } from "../gui/router.ts";
import { fakeHistory, rest } from "./fake-history.ts";

test("routes parse below the base and format back, for the map, a workspace, and a session", () => {
	assert.deepEqual(parseRoute(""), { view: "map" });
	assert.deepEqual(parseRoute("w/wA"), { view: "workspace", ws: "wA" });
	assert.deepEqual(parseRoute("w/wA/s/abc"), { view: "session", ws: "wA", key: "abc" });
	assert.deepEqual(parseRoute("/w/wA/s/abc/"), { view: "session", ws: "wA", key: "abc" }, "slashes at either end do not matter");
	assert.deepEqual(parseRoute("w/wA/s/abc?x=1#top"), { view: "session", ws: "wA", key: "abc" });
	for (const route of [{ view: "map" }, { view: "workspace", ws: "wA" }, { view: "session", ws: "wA", key: "abc" }] as Route[]) assert.deepEqual(parseRoute(formatRoute(route)), route);
});

test("ids with slashes, spaces, percent signs, and non-ASCII letters survive a round trip", () => {
	for (const id of ["a/b", "a b", "100%", "w:1", "成型機 #3", "c-1/lint sweep", "..", ".", "../etc", "q?x=1#y"]) {
		const route: Route = { view: "session", ws: id, key: id };
		const path = formatRoute(route);
		assert.ok(!/[?#]/.test(path) && path.split("/").every((seg) => seg !== "" && seg !== "." && seg !== ".."), `${id} is encoded in ${path}`);
		assert.deepEqual(parseRoute(path), route, id);
	}
	assert.equal(formatRoute({ view: "session", ws: "a/b", key: "c d" }), "w/a%2Fb/s/c%20d");
});

test("a session route keeps the entry it opens at, and going up or watching ignores it", () => {
	const at: Route = { view: "session", ws: "wA", key: "k/1", at: "e 9/x" };
	assert.equal(formatRoute(at), "w/wA/s/k%2F1?at=e%209%2Fx");
	assert.deepEqual(parseRoute(formatRoute(at)), at);
	assert.deepEqual(parseRoute("w/wA/s/k?at="), { view: "session", ws: "wA", key: "k" }, "an empty anchor is no anchor");
	assert.deepEqual(parseRoute("w/wA?at=e1"), { view: "workspace", ws: "wA" }, "only a session has an anchor");
	assert.deepEqual([upOf(at), watchOf(at)], [{ view: "workspace", ws: "wA" }, "k/1"]);
});

test("anything that is not a route is the map, and a bad escape does not throw", () => {
	for (const rel of ["w", "w/", "x/y", "w//s/k", "assets/app.js", "events"]) assert.deepEqual(parseRoute(rel), { view: "map" }, rel);
	assert.deepEqual(parseRoute("w/%E0%A4%A"), { view: "workspace", ws: "%E0%A4%A" });
	assert.deepEqual(parseRoute("w/wA/s"), { view: "workspace", ws: "wA" }, "a session route needs its key");
});

test("one level up goes from a session to its workspace to the map, and each route says what the stream should watch", () => {
	const session: Route = { view: "session", ws: "wA", key: "k" };
	assert.deepEqual(upOf(session), { view: "workspace", ws: "wA" });
	assert.deepEqual(upOf(upOf(session)), { view: "map" });
	assert.deepEqual(upOf({ view: "map" }), { view: "map" });
	assert.deepEqual([watchOf({ view: "map" }), watchOf({ view: "workspace", ws: "wA" }), watchOf(session)], [null, "w:wA", "k"]);
});

test("a history entry counts the page's own entries behind it, and an entry the page did not push counts none", () => {
	assert.equal(depthOf({ depth: 2 }), 2);
	for (const state of [null, undefined, {}, { depth: 0 }, { depth: -1 }, "x"]) assert.equal(depthOf(state), 0, JSON.stringify(state));
});

test("the settings page is a route of its own, with a section to open at, and anything else under it is the page", () => {
	assert.deepEqual(parseRoute("settings"), { view: "settings" });
	assert.deepEqual(parseRoute("/settings/"), { view: "settings" }, "slashes at either end do not matter");
	assert.deepEqual(parseRoute("settings?x=1#top"), { view: "settings" });
	for (const section of SECTIONS) assert.deepEqual(parseRoute(`settings/${section}`), { view: "settings", section });
	assert.deepEqual(parseRoute("settings/nonsense"), { view: "settings" }, "a section the page lacks opens the page");
	assert.deepEqual(parseRoute("settings/wifi/more"), { view: "settings", section: "wifi" });
	for (const route of [{ view: "settings" }, { view: "settings", section: "teams" }, { view: "settings", section: "wifi" }] as Route[]) assert.deepEqual(parseRoute(formatRoute(route)), route);
	assert.equal(formatRoute({ view: "settings" }), "settings");
	assert.equal(formatRoute({ view: "settings", section: "phone" }), "settings/phone");
	assert.deepEqual(parseRoute("w/settings"), { view: "workspace", ws: "settings" }, "a workspace named settings is still a workspace");
});

test("the settings page watches the net only, goes up to the map, and shows the focus views the map", () => {
	const page: Route = { view: "settings", section: "phone" };
	assert.equal(watchOf(page), null);
	assert.deepEqual(upOf(page), { view: "map" });
	assert.deepEqual(netOf(page), { view: "map" });
	const session: Route = { view: "session", ws: "wA", key: "k" };
	assert.equal(netOf(session), session, "a route of the net is passed on as it is");
});

test("Head opens in a new tab under the token; Back and Forward restore Teams and the anchored session", (t) => {
	const base = "https://host.example/token/", initial = new URL("head/", base);
	const entries = [initial], seen: Route[] = [];
	let at = 0, pop!: () => void, click!: (e: object) => void;
	const move = (step: number) => { at += step; pop(); };
	const globals = {
		location: initial,
		history: { state: null, pushState(_: unknown, _title: string, path: string) { entries.push(new URL(path, base)); at++; }, replaceState(_: unknown, _title: string, path: string) { entries[at] = new URL(path, base); }, back: () => move(-1), forward: () => move(1) },
		document: { baseURI: base, addEventListener(_name: string, run: typeof click) { click = run; } },
		addEventListener(_name: string, run: typeof pop) { pop = run; },
	};
	for (const [key, value] of Object.entries(globals)) {
		const before = Object.getOwnPropertyDescriptor(globalThis, key);
		Object.defineProperty(globalThis, key, { configurable: true, get: () => key === "location" ? entries[at] : value });
		t.after(() => { if (before) Object.defineProperty(globalThis, key, before); else Reflect.deleteProperty(globalThis, key); });
	}
	const router = createRouter((route) => seen.push(route)), head = { view: "head" } as const;
	assert.deepEqual(router.route(), head);
	assert.equal(new URL(router.href(head), base).href, base + "head");
	click({ target: { closest: () => ({}) }, button: 0, metaKey: true, preventDefault: () => assert.fail("modified clicks are the browser's") });
	const teams = { view: "settings", section: "teams" } as const, session = { view: "session", ws: "base", key: "key", at: "e /1" } as const;
	router.go(teams);
	router.go(session);
	history.back(); history.back(); history.forward(); history.forward();
	assert.deepEqual(seen, [teams, session, teams, head, teams, session]);
	const n = entries.length, on = { view: "session", ws: "base", key: "after" } as const;
	router.go(on, true);
	assert.deepEqual([entries.length, router.route(), seen.at(-1)], [n, on, on], "a page that goes on by itself takes the place of the entry it was on");
});

test("the head page is the route `head`: it formats back, a session link to the head's stand-in workspace is the same address, going up leaves for the map, and the stream watches the key the net gives", () => {
	assert.deepEqual(parseRoute("head"), { view: "head" });
	assert.deepEqual(parseRoute("/head/"), { view: "head" });
	assert.deepEqual(parseRoute("head?x=1"), { view: "head" });
	assert.equal(formatRoute({ view: "head" }), "head");
	assert.equal(formatRoute({ view: "session", ws: "@head", key: "sb-head" }), "head", "any link to the head's key opens the head page");
	assert.deepEqual(parseRoute(formatRoute({ view: "head" })), { view: "head" });
	assert.deepEqual(upOf({ view: "head" }), { view: "map" });
	assert.deepEqual(upOf({ view: "session", ws: "@head", key: "sb-head" }), { view: "map" });
	assert.equal(watchOf({ view: "head" }), null, "the key is the net's: nothing to watch before the first snapshot");
	assert.equal(watchOf({ view: "head" }, "sb-head-ab12cd34"), "sb-head-ab12cd34");
	assert.deepEqual(netOf({ view: "head" }), { view: "head" }, "the focus views draw it");
	assert.deepEqual(parseRoute("headx"), { view: "map" });
	assert.deepEqual(parseRoute("head/extra"), { view: "map" }, "the head page has no sub route");
});

test("an agent's route is `a/<agent id>`: it formats back, watches the session the net gives, and goes up to the map while none is known", () => {
	const route: Route = { view: "agent", agent: "s/1" };
	assert.equal(formatRoute(route), "a/s%2F1");
	assert.deepEqual(parseRoute("a/s%2F1"), route);
	assert.deepEqual([parseRoute("a"), parseRoute("a/x/y")], [{ view: "map" }, { view: "map" }]);
	assert.deepEqual([watchOf(route), watchOf(route, "s2"), upOf(route), upOf({ view: "session", ws: "", key: "s1" })], [null, "s2", { view: "map" }, { view: "map" }]);
});

// Back over what lies on top (gui/backstack.ts): in ADE each sheet is one step of the history, so Back closes the top one and the page stays.
async function sheeted(mode = "ade", start?: ReturnType<typeof fakeHistory>) {
	const base = "https://host.example/t/", h = start ?? fakeHistory(), seen: string[] = [], listeners: Record<string, (e: object) => void> = {};
	const root = { dataset: { mode: "dashboard" } }; // the page loads with no sheet of an earlier test's
	for (const [key, value] of Object.entries({
		document: { baseURI: base, documentElement: root, addEventListener: (name: string, run: (e: object) => void) => void (listeners[name] = run) },
		addEventListener: (_: string, run: () => void) => h.listen(run),
	})) Object.defineProperty(globalThis, key, { configurable: true, value });
	Object.defineProperty(globalThis, "location", { configurable: true, get: () => new URL(h.path(), base) });
	const router = createRouter((r) => seen.push(formatRoute(r)));
	await rest();
	root.dataset.mode = mode;
	/** A sheet of the page: open while `on`, and what Back does to it. */
	const panel = () => {
		const p = { on: false, say: (on: boolean) => ((p.on = on), step(on)) }, step = sheet(() => p.say(false));
		return p;
	};
	const agent = async (id: string) => (router.go({ view: "agent", agent: id }), await rest());
	return { h, seen, router, panel, agent, root, listeners, back: async () => (h.history.back(), await rest()) };
}

test("Back closes the sheet on top and the agent stays; several open close one per Back, and only then does Back leave the agent", async () => {
	const w = await sheeted(), info = w.panel(), doc = w.panel();
	await w.agent("a");
	await w.agent("b");
	info.say(true);
	doc.say(true);
	await rest();
	assert.deepEqual([w.h.path(), w.h.sheets()], ["/t/a/b", 2]);
	const drawn = w.seen.length;
	await w.back();
	assert.deepEqual([info.on, doc.on, w.h.path(), w.seen.length], [true, false, "/t/a/b", drawn], "the top one, and nothing is drawn again");
	await w.back();
	assert.deepEqual([info.on, w.h.path(), w.h.sheets(), w.seen.length], [false, "/t/a/b", 0, drawn]);
	await w.back();
	assert.deepEqual([w.h.path(), w.seen.at(-1)], ["/t/a/a", "a/a"]);
});

test("a sheet closed by the page itself leaves no step behind, and one that takes another's place keeps it", async () => {
	const w = await sheeted(), list = w.panel(), tools = w.panel();
	await w.agent("a");
	await w.agent("b");
	list.say(true);
	await rest();
	list.say(false);
	await rest();
	assert.deepEqual(w.h.behind(), ["/t/", "/t/a/a", "/t/a/b"]);
	list.say(true);
	await rest();
	list.say(false);
	tools.say(true);
	await rest();
	assert.deepEqual(w.h.behind(), ["/t/", "/t/a/a", "/t/a/b", "+1"]);
	await w.back();
	assert.deepEqual([tools.on, w.h.path()], [false, "/t/a/b"]);
});

test("choosing an agent in a sheet puts that agent in the sheet's place: Back goes to the agent before; a sheet that stays open stands over the new one", async () => {
	const w = await sheeted(), list = w.panel(), tile = w.panel();
	await w.agent("a");
	list.say(true);
	await rest();
	list.say(false);
	w.router.go({ view: "agent", agent: "b" });
	assert.equal(w.seen.at(-1), "a/b", "drawn at once");
	await rest();
	assert.deepEqual(w.h.behind(), ["/t/", "/t/a/a", "/t/a/b"]);
	tile.say(true);
	await rest();
	await w.agent("c");
	assert.deepEqual(w.h.behind(), ["/t/", "/t/a/a", "/t/a/b", "/t/a/c", "+1"]);
	w.router.go({ view: "agent", agent: "d" }, true);
	await rest();
	assert.deepEqual(w.h.behind(), ["/t/", "/t/a/a", "/t/a/b", "/t/a/d", "+1"], "in place of the entry shown");
});

test("Forward onto a sheet that is gone goes back over it, and so does a page that loads again on one", async () => {
	const w = await sheeted(), info = w.panel();
	await w.agent("a");
	info.say(true);
	await rest();
	await w.back();
	const drawn = w.seen.length;
	w.h.history.forward();
	await rest();
	assert.deepEqual([info.on, w.h.sheets(), w.h.path(), w.seen.length], [false, 0, "/t/a/a", drawn]);
	info.say(true);
	await rest();
	const again = await sheeted("ade", w.h);
	assert.deepEqual([w.h.sheets(), w.h.path(), again.seen], [0, "/t/a/a", []]);
});

test("a route's own way back passes over the sheets, and they stay over the page before", async () => {
	const w = await sheeted(), tile = w.panel();
	await w.agent("a");
	w.router.go({ view: "settings" });
	tile.say(true);
	await rest();
	w.router.back();
	await rest();
	assert.deepEqual([w.seen.at(-1), tile.on, w.h.behind()], ["a/a", true, ["/t/", "/t/a/a", "+1"]]);
	const link = { closest: () => ({ hasAttribute: () => true, getAttribute: () => "" }) };
	w.listeners.click!({ target: link, button: 0, preventDefault() {} });
	await rest();
	assert.deepEqual([w.seen.at(-1), w.h.path()], ["", "/t/"], "a link marked data-back");
});

test("in the other modes a sheet takes no step, and leaving ADE forgets the steps that stood", async () => {
	const w = await sheeted("dashboard"), info = w.panel();
	await w.agent("a");
	info.say(true);
	await rest();
	assert.equal(w.h.sheets(), 0);
	info.say(false);
	w.root.dataset.mode = "ade";
	info.say(true);
	await rest();
	assert.equal(w.h.sheets(), 1);
	w.root.dataset.mode = "dashboard";
	w.router.go({ view: "map" }, true);
	await rest();
	assert.deepEqual(w.h.behind(), ["/t/", "/t/"]);
});
