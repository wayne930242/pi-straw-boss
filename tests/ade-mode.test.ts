import assert from "node:assert/strict";
import { test } from "node:test";
import type { Net, Unit } from "../src/net.ts";
import type { Mark } from "../src/netdata.ts";
import type { Alert } from "../gui/alerts.ts";
import { mountMode } from "../gui/mode.ts";
import { createPage, type PageIo } from "../gui/pagecore.ts";
import { formatRoute, parseRoute, type Route } from "../gui/router.ts";
import { ownFace } from "../gui/viewface.ts";
import type { ModeName } from "../src/views.ts";

// What ADE changes in the page's wiring (gui/pagecore.ts): each mode keeps its route while the page is open, and an agent's question is its conversation's, not a dialog over it.

const unit = (key: string, mark: Mark = "idle"): Unit => ({ id: key, key, control: true, name: key, role: "main", mark, subs: [] });
const net = (...units: Unit[]): Net => ({ bases: [{ id: "w", label: "w", mark: "idle", outposts: [], outside: [], tower: null, tabs: [{ id: "t", label: "t", units }] }] });

function world(mode: ModeName, path = "") {
	const kept = new Map([["sb.zen", mode === "zen" ? "1" : mode === "ade" ? "ade" : "0"]]), modes = mountMode({ getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) });
	const w = { path, entries: 1, fresh: [] as string[], shown: [] as string[], escapes: 0, y: 0, taken: false };
	const go = (route: Route, instead?: boolean) => ((w.path = formatRoute(route)), instead || w.entries++, core.route(route));
	const io = {
		view: { view: () => "standard", refresh() {}, onChange() {} }, mode: modes, zenEl: { hidden: true }, zen: () => undefined, withZen() {}, hidden: () => false, faced() {}, leaveSettings: () => assert.fail("the switch goes to the mode's own route, not Back"), restart() {}, icon() {}, link() {}, signal() {},
		draw: (_n: Net, fresh: Alert[]) => void w.fresh.push(...fresh.map((a) => a.key)), map() {}, navigate() {}, layout() {}, panels: () => undefined, withPanels: (call: (p: never) => void) => call({ stack: { show: (a: Alert) => void w.shown.push(a.key) } } as never), withFocus() {},
		go, scrolled: () => w.y, scroll: (y: number) => void (w.y = y), modal: () => false, chime() {}, ade: () => ({ escape: () => (w.escapes++, w.taken) }),
	} as unknown as PageIo;
	const core = createPage(io);
	core.route(parseRoute(path));
	return Object.assign(w, { core, go, to: (name: ModeName) => (core.pickMode(name), w.path), mode: modes.now });
}

test("each mode comes back to its own route, from any mode to any other, and no switch adds a step for the browser's Back", () => {
	for (const under of ["dashboard", "zen"] as const) {
		const w = world(under, "w/w1");
		w.to("ade");
		w.go({ view: "agent", agent: "x" }, true);
		const steps = w.entries;
		for (const next of ["dashboard", "zen"] as const) {
			assert.equal(w.to(next), "w/w1", `${next} after ADE, ${under} first`);
			assert.equal(w.to("ade"), "a/x");
		}
		w.to("dashboard");
		w.to("zen");
		assert.equal(w.to("dashboard"), "w/w1", "Dashboard and Zen share theirs, as before");
		assert.equal(w.entries, steps);
	}
});

test("a page that opens in ADE has the map for Dashboard, and one that never saw ADE starts it from the map", () => {
	assert.equal(world("ade", "a/x").to("dashboard"), "");
	assert.equal(world("dashboard", "w/w1/s/k").to("ade"), "");
});

test("from the settings page the switch goes to the other mode's own route, and back to where he was before the settings", () => {
	const w = world("ade", "a/x");
	w.go({ view: "settings" });
	assert.equal(w.to("dashboard"), "");
	w.go({ view: "settings" });
	assert.equal(w.to("ade"), "a/x");
	assert.equal(ownFace({ mode: w.mode(), settings: false }), undefined);
});

test("Dashboard comes back scrolled as it was after ADE", () => {
	const w = world("dashboard");
	w.y = 700;
	w.to("ade");
	w.y = 0;
	w.to("dashboard");
	assert.equal(w.y, 700);
});

test("in ADE no dialog comes up for an agent that waits, only for a folder to trust; Dashboard gets them all when it comes back", () => {
	const w = world("ade"), trust = { folder: "/p", digest: "d", agents: [] } as never;
	w.core.snapshot(net(unit("a")));
	w.core.snapshot({ ...net(unit("a", "waiting")), trust: [trust] });
	assert.equal(w.fresh.length, 1);
	assert.match(w.fresh[0]!, /d/);
	w.fresh.length = 0;
	w.to("dashboard");
	assert.ok(w.fresh.includes("a"));
	assert.equal(w.fresh.length, 2);
});

test("a click on a notification in ADE opens the agent, one press from the answer", () => {
	const w = world("ade", "a/x");
	w.core.notified({ key: "wait", unit: "tw", ws: "w", name: "tower", role: "tower", mark: "waiting", at: 0, wait: { id: "1", text: "?" } });
	assert.deepEqual([w.path, w.shown], ["w/w/s/tw", []]);
});

test("Escape in ADE is ADE's: it never goes up a route", () => {
	const w = world("ade", "a/x"), key = { key: "Escape", defaultPrevented: false, isComposing: false, preventDefault() {}, stopPropagation() {} };
	w.core.escape(key, false);
	assert.deepEqual([w.escapes, w.path], [1, "a/x"]);
	const start = world("ade");
	start.core.escape(key, false);
	assert.equal(start.escapes, 1, "also where no conversation is open: a page, the toolbox or the paused pane can be");
});
