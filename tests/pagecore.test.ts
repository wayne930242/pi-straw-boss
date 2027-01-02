import { activityOf, companionsOf } from "../gui/zenunits.ts";
import { hotkeyOf } from "../gui/hotkeys.ts";
import "../gui/zenrows.ts"; // the Zen chunk registers the Zen rows
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Net, Unit } from "../src/net.ts";
import type { Mark } from "../src/netdata.ts";
import type { Alert } from "../gui/alerts.ts";
import { m } from "../gui/paraglide/messages.js";
import { createPage, type Esc, type PageIo, type ZenFace } from "../gui/pagecore.ts";
import type { StepOpen } from "../gui/terminalthen.ts";
import type { Route } from "../gui/router.ts";
import type { Status } from "../gui/stream.ts";
import { type Choice, mountView, type ViewEnv } from "../gui/view.ts";
import { mountMode } from "../gui/mode.ts";
import { ownFace } from "../gui/viewface.ts";
import { MODES, type ModeName } from "../src/views.ts";

// The page's wiring (gui/pagecore.ts) run with plain fakes for its parts: which presenter a snapshot reaches in each face, the tab icon, the clips, a hidden page, the stream's watch, and the way the face moves (Z3R-F006).

const unit = (key: string, mark: Mark = "idle", o: Partial<Unit> = {}): Unit => ({ id: key, key, control: true, name: key, role: "main", mark, subs: [], ...o });
const net = (...units: Unit[]): Net => ({ bases: [{ id: "w", label: "w", mark: "idle" as Mark, outposts: [], outside: [], tower: null, tabs: [{ id: "t", label: "t", units }] }] });
const live: Status = { state: "live", attempt: 0 };

/** The page as main.ts builds it, with every part a recorder. `stored: "zen"` is a Standard device with the Zen mode on (`away`: it was left, so the mode is off). `zenLoaded: false` is a Zen chunk that is not fetched yet (`load()` fetches it). */
function world(o: { stored?: Choice | "zen"; away?: boolean; route?: Route; hidden?: boolean; zenLoaded?: boolean; modal?: boolean; dialogOpen?: boolean; zenTakesEscape?: boolean; tapTakes?: boolean; hotkeyTakes?: boolean; cycleTakes?: boolean; paletteTakes?: boolean } = {}) {
	const root = { dataset: {} as Record<string, string | undefined> }, kept = new Map([["sb.view", !o.stored || o.stored === "zen" ? "standard" : o.stored], ["sb.zen", o.stored === "zen" && !o.away ? "1" : "0"]]);
	const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
	const env: ViewEnv = { root, meta: null, server: null, media: { matches: false, addEventListener: () => {} }, storage }, mode = mountMode(storage);
	let own = () => ownFace({ mode: mode.now(), settings: false });
	const view = mountView(env, () => own());
	const w = {
		view, root, hidden: o.hidden ?? false, zenEl: { hidden: true }, held: undefined as (() => void) | undefined, /** The Zen layer keeps an answer begun. */ begun: false, zenLoaded: o.zenLoaded ?? true, waiting: [] as ((z: ZenFace) => void)[],
		nets: [] as [Map<string, Alert>, Net][], pairLists: [] as string[], shows: 0, hides: 0, refreshes: 0, icons: [] as number[], signals: [] as string[][], draws: [] as { net: Net; fresh: string[]; now: number }[], maps: [] as Net[],
		navigations: [] as [Route, Route][], layouts: 0, restarts: 0, faces: 0, links: 0, y: 0, leftSettings: 0, modal: o.modal ?? false, dialogOpen: o.dialogOpen ?? false, chimes: 0, escapes: 0,
		/** The calls the overlay layer, the focus views, and the router received, in order. */
		calls: [] as string[],
		load() {
			w.zenLoaded = true;
			w.waiting.splice(0).forEach((call) => call(zen));
		},
	};
	const zen: ZenFace = { key: (hotkey) => { w.calls.push(hotkey === "history" ? "history" : hotkey === "palette" ? "palette" : hotkey === "pause" ? "tap" : `cycle:${hotkey === "next-companion" ? 1 : -1}`); return (hotkey === "history" || hotkey === "pause" ? o.tapTakes : hotkey === "palette" ? o.paletteTakes : o.cycleTakes) ?? false; }, net: (a, n) => w.nets.push([a, n]), pairs: (list) => void w.pairLists.push(list.map((p) => p.id).join(",")), show: () => void w.shows++, hide: () => void w.hides++, refresh: () => void w.refreshes++, escape: () => (w.escapes++, o.zenTakesEscape ?? false), terminal: (t) => void w.calls.push(`zenterm:${JSON.stringify(t)}`), step: (s) => void w.calls.push(`zenstep:${JSON.stringify(s)}`), upgrade: (go) => (w.calls.push("zenupgrade"), core.zenOn() || w.begun ? void (w.held = go) : go()) };
	const panels = {
		hotkey: (key: string) => (w.calls.push(`hotkey:${key}`), o.hotkeyTakes ?? false),
		stack: { enter: () => void w.calls.push("dialog"), show: (a: Alert) => void w.calls.push(`show:${a.key}`), close: (how?: string) => (w.calls.push(`close:${how ?? ""}`), w.dialogOpen) },
		step: (s: StepOpen, n?: Net) => void w.calls.push(`step:${JSON.stringify(s)}:${n ? "net" : "-"}`),
	};
	const io: PageIo = {
		view, mode, zenEl: w.zenEl, zen: () => (w.zenLoaded ? zen : undefined), withZen: (call) => (w.zenLoaded ? call(zen) : void w.waiting.push(call)), hidden: () => w.hidden,
		faced: () => void w.faces++, leaveSettings: () => void w.leftSettings++, restart: () => void w.restarts++, icon: (n) => void w.icons.push(n), link: () => void w.links++,
		signal: (fresh) => void w.signals.push(fresh.map((a) => a.key)), draw: (n, fresh, now) => void w.draws.push({ net: n, fresh: fresh.map((a) => a.key), now: now.size }),
		map: (n) => void w.maps.push(n), navigate: (next, before) => void w.navigations.push([next, before]), layout: () => void w.layouts++,
		panels: () => panels, withPanels: (call) => call(panels), withFocus: (call) => call({ terminal: (key) => void w.calls.push(`terminal:${key}`) }),
		go: (route) => (w.calls.push(`go:${JSON.stringify(route)}`), core.route(route)), scrolled: () => (root.dataset.view === "zen" ? 0 : w.y), scroll: (y) => ((w.y = y), void w.calls.push(`scroll:${y}`)), modal: () => w.modal, chime: () => void w.chimes++,
	};
	const core = createPage(io);
	own = core.own;
	if (o.route) core.route(o.route);
	return Object.assign(w, { core, mode, kept });
}

test("Standard: a snapshot draws the page and the map, counts the waiting units in the tab icon, and the clips tell what arrived after the first snapshot only", () => {
	const w = world(), a = net(unit("a", "waiting"), unit("b"));
	w.core.snapshot(a);
	assert.deepEqual([w.icons, w.signals, w.draws.map((d) => d.fresh), w.maps, w.links], [[1], [], [["a"]], [a], 1], "the first snapshot is no news to the clips (what waited already), but its waiting unit is new to the queue");
	const b = net(unit("a", "waiting"), unit("b", "waiting"));
	w.core.snapshot(b);
	assert.deepEqual([w.icons, w.signals, w.draws.at(-1)!.fresh, w.maps.at(-1)], [[1, 2], [["b"]], ["b"], b]);
	assert.equal(w.core.latest, b);
});

test("the tab icon counts every waiting unit and every trust question, and is plain (0) while Zen is shown", () => {
	const trust = { folder: "/p", digest: "d", agents: [] } as never;
	const n: Net = { ...net(unit("a", "waiting"), unit("b", "idle", { pending: { callId: "c" } as never })), trust: [trust] };
	const std = world();
	std.core.snapshot(n);
	assert.deepEqual(std.icons, [3], "a waiting unit, a unit with a dialog, and the trust question");
	const zen = world({ stored: "zen" });
	zen.core.snapshot(n);
	assert.deepEqual(zen.icons, [0], "no count in Zen");
	zen.core.face.to("dashboard");
	zen.core.snapshot(n);
	assert.deepEqual(zen.icons, [0, 3, 3], "a page that left Zen counts again (the move draws the newest snapshot, then the next one)");
});

test("Zen: a snapshot goes to the Zen layer alone: no clip, no Standard draw, no map, a plain icon; what waited is not news when Standard comes back", () => {
	const w = world({ stored: "zen" });
	w.core.snapshot(net(unit("a", "waiting")));
	w.core.snapshot(net(unit("a", "waiting"), unit("b", "waiting")));
	assert.equal(w.nets.length, 2, "Zen takes each snapshot's alerts and the net");
	assert.deepEqual([...w.nets[1]![0].keys()].sort(), ["a", "b"]);
	assert.deepEqual([w.signals, w.draws, w.maps, w.icons], [[], [], [], [0, 0]]);
	assert.equal(w.links, 2, "the link bar follows every face");
	w.core.face.to("dashboard"); // Esc: Standard draws the newest snapshot again
	assert.equal(w.core.zenOn(), false);
	assert.equal(w.hides, 1);
	assert.deepEqual(w.icons.at(-1), 2, "and the count comes back with it");
	w.core.snapshot(net(unit("a", "waiting"), unit("b", "waiting"), unit("c", "waiting")));
	assert.deepEqual(w.signals, [["c"]], "only c is news: the clips measure against what Zen heard");
});

test("a hidden page tells the clips but draws nothing; it keeps the newest snapshot, and coming back draws it with what arrived meanwhile as news to the queue", () => {
	const w = world();
	w.core.snapshot(net(unit("a")));
	w.hidden = true;
	w.core.snapshot(net(unit("a", "waiting")));
	assert.deepEqual([w.signals, w.draws.length, w.maps.length], [[["a"]], 1, 1], "the clips hear it, the page does not draw");
	w.core.snapshot(net(unit("a", "waiting"), unit("b", "waiting")));
	assert.deepEqual(w.signals, [["a"], ["b"]]);
	w.hidden = false;
	w.core.wake();
	assert.deepEqual([w.draws.length, w.draws.at(-1)!.fresh, w.maps.length], [2, ["a", "b"], 2], "the queue still gets both: it measures against what it drew last");
	w.core.wake();
	assert.equal(w.draws.length, 2, "nothing is kept back after that");
});

test("a snapshot on a route that is not the map is drawn without the map and kept; the map draws it when the route comes back, laid out again", () => {
	const w = world({ route: { view: "workspace", ws: "w" } });
	const n = net(unit("a", "waiting"));
	w.core.snapshot(n);
	assert.deepEqual([w.draws.length, w.maps.length], [1, 0]);
	w.core.route({ view: "map" });
	assert.deepEqual([w.maps, w.layouts], [[n], 1]);
	w.core.route({ view: "workspace", ws: "w" });
	w.core.route({ view: "map" });
	assert.deepEqual([w.maps.length, w.layouts], [1, 1], "the map already shows the newest snapshot");
});

test("the stream is asked to watch the route's session, and the companion's while Zen shows one; leaving Zen goes back to the route's", () => {
	const w = world({ stored: "zen" });
	assert.equal(w.core.opened(), null, "nothing on the map");
	w.core.watchLog("c");
	assert.deepEqual([w.core.opened(), w.restarts], ["c", 1], "Zen's companion");
	w.core.watchLog("c");
	assert.equal(w.restarts, 1, "the same key asks for nothing (an already-watched key sends no new reset; Zen fetches the log itself)");
	w.core.watchLog("d");
	assert.equal(w.restarts, 2);
	w.core.route({ view: "session", ws: "w", key: "s" });
	assert.equal(w.core.opened(), "d", "Zen keeps the companion over a route");
	w.core.face.to("dashboard");
	assert.deepEqual([w.core.opened(), w.restarts], ["s", 3], "Standard watches the route's session");
	const std = world({ route: { view: "workspace", ws: "w" } });
	assert.equal(std.core.opened(), "w:w");
	std.core.watchLog("c");
	assert.equal(std.core.opened(), "w:w", "a companion means nothing outside Zen");
	assert.equal(std.restarts, 1, "only the route's change restarted it");
});

test("a card answers only while the stream is live; a new state is told to Zen", () => {
	const w = world({ stored: "zen" });
	assert.equal(w.core.online(), false, "before the first state: connecting");
	w.core.status(live);
	assert.deepEqual([w.core.online(), w.refreshes], [true, 1]);
	for (const state of ["reconnecting", "offline", "replaced", "connecting"] as const) {
		w.core.status({ state, attempt: 1 });
		assert.equal(w.core.online(), false, state);
	}
	assert.equal(w.refreshes, 5);
	const early = world({ stored: "zen", zenLoaded: false });
	early.core.status(live);
	assert.equal(early.refreshes, 0, "a Zen layer that is not loaded is not fetched for a state");
});

test("the face: Zen is shown for a Zen device only, hidden once the page leaves it or sits on the settings route, and each move draws it from the newest snapshot", () => {
	const w = world({ stored: "zen", zenLoaded: false });
	const n = net(unit("a", "waiting"));
	w.core.snapshot(n);
	assert.equal(w.waiting.length, 1, "the first snapshot asks for the Zen chunk");
	w.core.sync();
	assert.equal(w.zenEl.hidden, false);
	w.load();
	assert.deepEqual([w.nets.length, w.shows], [2, 1], "Zen is handed the newest snapshot, then shown");
	w.core.route({ view: "settings" });
	assert.deepEqual([w.core.zenOn(), w.zenEl.hidden, w.hides], [false, true, 1], "the settings page is never covered");
	assert.equal(w.core.rules().count, true, "and it follows Standard's rules");
	w.core.route({ view: "map" });
	assert.deepEqual([w.core.zenOn(), w.zenEl.hidden, w.shows], [true, false, 2], "leaving the settings page shows Zen again");
	const std = world();
	std.core.sync();
	assert.deepEqual([std.zenEl.hidden, std.hides, std.waiting.length], [true, 1, 0], "a Standard page never fetches the Zen chunk");
});

test("a chunk that arrives after the face moved away does not show Zen", () => {
	const w = world({ stored: "zen", zenLoaded: false });
	w.core.snapshot(net(unit("a", "waiting")));
	w.core.sync();
	w.core.face.to("dashboard");
	w.load();
	assert.equal(w.shows, 0, "the call checks again that Zen is on");
	assert.equal(w.nets.length, 1, "the snapshot's alerts still reach the layer (it only holds them while hidden)");
});

test("while away, snapshots go to Standard alone; coming back hands Zen the newest of them (a card answered meanwhile is gone)", () => {
	const w = world({ stored: "zen" });
	w.core.snapshot(net(unit("a", "waiting")));
	w.core.face.to("dashboard");
	const before = w.nets.length;
	w.core.snapshot(net(unit("a", "idle")));
	assert.equal(w.nets.length, before, "Zen is not told while the page shows Standard");
	assert.deepEqual(w.draws.at(-1)!.fresh, [], "and Standard drew the new state");
	w.core.face.to("zen");
	assert.deepEqual([w.core.zenOn(), w.faces > 0, w.nets.length, w.nets.at(-1)![0].get("a")?.mark], [true, true, before + 1, "idle"]);
});

const alert = (key: string, o: Partial<Alert> = {}): Alert => ({ key, ws: "w", name: key, role: "main", mark: "waiting", at: 1, ...o });
const key = (k: string, o: Partial<Esc> = {}) => {
	const e = { key: k, defaultPrevented: false, isComposing: false, prevented: 0, stopped: 0, preventDefault() { this.prevented++; }, stopPropagation() { this.stopped++; }, ...o };
	return e;
};

test("openSession opens a session's comms by its route; in terminal mode nothing queued opens over it, the route goes first, and the focus views are asked for the terminal", () => {
	const w = world();
	w.core.openSession("w", "k");
	assert.deepEqual(w.calls, ['go:{"view":"session","ws":"w","key":"k"}'], "comms: the route alone");
	w.calls.length = 0;
	w.core.openSession("w", "k2", { mode: "term", at: "e9" });
	assert.deepEqual(w.calls, ["close:go", 'go:{"view":"session","ws":"w","key":"k2","at":"e9"}', "terminal:k2"]);
	assert.deepEqual(w.core.current, { view: "session", ws: "w", key: "k2", at: "e9" });
});

const STEP: StepOpen = { kind: "pane", key: "grant:g1", asker: "k", command: "sudo ls" };
test("in Zen a session's terminal is the Zen layer's and a step's card is its card mode: no route change, no Standard; a page that left Zen, or a Zen that went away before its chunk came, keeps Standard's way", () => {
	const w = world({ stored: "zen", zenLoaded: false });
	w.core.sync();
	w.core.openSession("w", "k", { mode: "term", at: "e9" });
	w.core.openStep(STEP);
	assert.deepEqual(w.calls, [], "the Zen chunk is not here: both wait for it");
	w.load();
	assert.deepEqual([w.calls, w.core.zenOn(), w.core.current, w.zenEl.hidden, w.navigations.length], [['zenterm:{"key":"k"}', `zenstep:${JSON.stringify(STEP)}`], true, { view: "map" }, false, 0], "no close of the dialogs, no route, no card in the dock, no leaving Zen");
	const chat = world({ stored: "zen" });
	chat.core.sync();
	chat.core.openSession("w", "k");
	assert.deepEqual(chat.calls, ['go:{"view":"session","ws":"w","key":"k"}'], "comms are Standard's even in Zen (the route alone)");
	const left = world({ stored: "zen", away: true });
	left.core.openSession("w", "k", { mode: "term" });
	left.core.openStep(STEP);
	assert.deepEqual(left.calls, ["close:go", 'go:{"view":"session","ws":"w","key":"k"}', "terminal:k", `step:${JSON.stringify(STEP)}:-`], "away: Standard's session terminal and the card in the dock");
	const gone = world({ stored: "zen", zenLoaded: false });
	gone.core.sync();
	gone.core.openStep(STEP);
	gone.core.face.to("dashboard");
	gone.load();
	assert.deepEqual(gone.calls, [`step:${JSON.stringify(STEP)}:-`], "Zen left before the chunk arrived: the card opens in the dock");
});

test("openAlert shows the alert's dialog through the overlay layer; openStep shows a step's card in the dock with the newest net, and the route does not change", () => {
	const std = world({ route: { view: "session", ws: "w", key: "k" } }), n = net(unit("k", "waiting"));
	std.core.snapshot(n);
	std.calls.length = 0;
	std.core.openAlert(alert("a"));
	std.core.openStep({ kind: "prompt", key: "k", asker: "k", command: "! ls" });
	assert.deepEqual(std.calls, ["show:a", `step:${JSON.stringify({ kind: "prompt", key: "k", asker: "k", command: "! ls" })}:net`], "Standard stays where it is");
	assert.deepEqual(std.core.current, { view: "session", ws: "w", key: "k" }, "the route does not change: the chat keeps showing the command's output");
});

test("to Dashboard: the switch shows the page as it was, a session opened from Zen its comms, and the newest snapshot is drawn (a terminal is Zen's own and never leaves)", () => {
	const w = world({ stored: "zen" });
	w.core.snapshot(net(unit("a", "waiting")));
	assert.equal(w.draws.length, 0, "Standard draws nothing while Zen is shown");
	w.core.pickMode("dashboard");
	assert.deepEqual([w.core.zenOn(), w.calls, w.draws.length, w.icons.at(-1)], [false, ["dialog"], 1, 1], "a plain switch: the page he was on, its open dialog (the stack knows of one) with the focus, with the snapshot it kept back, whose new alerts queue as ever");
	const comms = world({ stored: "zen" });
	comms.core.leaveZen({ route: { view: "session", ws: "w", key: "s" } });
	assert.deepEqual([comms.core.zenOn(), comms.calls], [false, ['go:{"view":"session","ws":"w","key":"s"}']]);
	const none = world({ stored: "zen" });
	none.core.leaveZen({});
	assert.deepEqual([none.core.zenOn(), none.calls], [false, ["dialog"]], "a pause just returns to the page");
});

test("the switch to Zen: the mode goes on and Zen shows; from the settings page the page leaves it first, and to Dashboard the settings page stays", () => {
	const w = world({ stored: "zen" });
	w.core.face.to("dashboard");
	assert.equal(w.core.zenOn(), false);
	w.core.pickMode("zen");
	assert.deepEqual([w.core.zenOn(), w.mode.now(), w.zenEl.hidden, w.root.dataset.view], [true, "zen", false, "zen"]);
	const settings = world({ stored: "zen", route: { view: "settings" } });
	assert.equal(settings.core.zenOn(), false);
	settings.core.pickMode("zen");
	assert.deepEqual([settings.leftSettings, settings.mode.now()], [1, "zen"], "Zen on the settings page leaves the page, as Back would, and is the mode");
	const stay = world({ stored: "zen", route: { view: "settings" } });
	stay.core.pickMode("dashboard");
	assert.deepEqual([stay.leftSettings, stay.mode.now()], [0, "dashboard"]);
});

test("Dashboard comes back where it was scrolled (zen-review-F002): only on the same route, after the page is drawn, and never for a session opened from Zen", () => {
	const map = world(), scrolls = (w: ReturnType<typeof world>) => w.calls.filter((c) => c.startsWith("scroll:"));
	map.y = 900;
	map.core.pickMode("zen");
	map.y = 0; // Zen hides the page: it has no height left to be scrolled in
	map.core.pickMode("zen"); // the lit button again is not a move
	map.core.pickMode("dashboard");
	assert.deepEqual([map.root.dataset.view, scrolls(map)], ["standard", ["scroll:900"]]);
	map.core.pickMode("dashboard");
	assert.equal(scrolls(map).length, 1, "a place is used once");
	assert.deepEqual(map.calls.slice(0, 2), ["dialog", "scroll:900"], "a dialog that was open has the focus again (zen-review-F004), which must not move the page");
	const opened = world();
	opened.y = 900;
	opened.core.pickMode("zen");
	opened.core.leaveZen({ route: { view: "session", ws: "w", key: "s" } });
	assert.ok(!opened.calls.includes("dialog"), "nor does an open dialog take the focus from it");
	opened.core.route({ view: "map" });
	opened.core.pickMode("dashboard");
	assert.deepEqual(scrolls(opened), [], "a session opened from Zen starts as it does from the page, and the old place is gone");
	const moved = world();
	moved.y = 900;
	moved.core.pickMode("zen");
	moved.core.route({ view: "workspace", ws: "w" }); // the browser's Back or Forward under Zen
	moved.core.pickMode("dashboard");
	assert.deepEqual(scrolls(moved), [], "another page than the one he left");
	const settings = world();
	settings.y = 900;
	settings.core.pickMode("zen");
	settings.core.route({ view: "settings" });
	settings.y = 300;
	settings.core.pickMode("zen"); // leaves the settings page
	settings.core.route({ view: "map" });
	settings.core.pickMode("dashboard");
	assert.deepEqual(scrolls(settings), ["scroll:900"], "the settings page Zen opened over it does not take its place");
});

test("from the phone's notice to the line: out of the settings to the page he had, and Dashboard at its head; Zen and ADE stay as they are", () => {
	const w = world({ route: { view: "workspace", ws: "w1" } });
	w.y = 700;
	w.core.toLine();
	assert.deepEqual([w.core.current, w.calls], [{ view: "workspace", ws: "w1" }, ["scroll:0"]]);
	w.core.route({ view: "settings", section: "phone" });
	w.calls.length = 0;
	w.core.toLine();
	assert.deepEqual([w.core.current, w.calls], [{ view: "workspace", ws: "w1" }, ['go:{"view":"workspace","ws":"w1"}', "scroll:0"]]);
	const zen = world({ stored: "zen", route: { view: "settings" } });
	zen.core.toLine();
	assert.deepEqual([zen.core.zenOn(), zen.calls], [true, ['go:{"view":"map"}']]);
	const ade = world();
	ade.core.pickMode("ade");
	ade.calls.length = 0;
	ade.core.toLine();
	assert.deepEqual(ade.calls, []);
});

test("from the phone's notice to the line in Dashboard on a phone: a conversation would cover it, so the map comes, and Back has the conversation", (t) => {
	const was = globalThis.matchMedia;
	t.after(() => void Object.assign(globalThis, { matchMedia: was }));
	const talk: Route = { view: "session", ws: "w1", key: "a" }, toMap = 'go:{"view":"map"}';
	for (const [matches, calls] of [[true, [toMap, "scroll:0"]], [false, ["scroll:0"]]] as const) {
		Object.assign(globalThis, { matchMedia: () => ({ matches }) });
		const w = world({ route: talk });
		w.core.toLine();
		assert.deepEqual(w.calls, calls, `narrow: ${matches}`);
	}
	Object.assign(globalThis, { matchMedia: () => ({ matches: true }) });
	const set = world({ route: talk });
	set.core.route({ view: "settings" });
	set.calls.length = 0;
	set.core.toLine();
	assert.deepEqual(set.calls, [`go:${JSON.stringify(talk)}`, toMap, "scroll:0"]);
	const project = world({ route: { view: "workspace", ws: "w1" } });
	project.core.toLine();
	assert.deepEqual(project.calls, ["scroll:0"], "a project's page has the line at its head");
});

test("whichever mode takes over from Zen's look, the page comes back as it was: the snapshot held back, the dialog's focus, the scroll (zen-review-2-F006)", () => {
	const modes = MODES as Record<string, { own: boolean }>;
	modes.fourth = { own: false };
	try {
		const w = world(), fourth = "fourth" as ModeName;
		w.core.snapshot(net(unit("a")));
		w.y = 900;
		w.core.pickMode("zen");
		w.core.snapshot(net(unit("a", "waiting")));
		w.calls.length = 0;
		w.core.pickMode(fourth);
		assert.deepEqual([w.core.zenOn(), w.draws.at(-1)!.fresh, w.calls], [false, ["a"], ["dialog", "scroll:900"]]);
		w.y = 300;
		w.core.pickMode("dashboard");
		assert.deepEqual(w.calls, ["dialog", "scroll:900"], "between two modes without a look of their own nothing was hidden");
		w.core.pickMode("zen");
		w.core.pickMode("dashboard");
		assert.equal(w.calls.at(-1), "scroll:300", "where he was last, not where he was then");
	} finally {
		delete modes.fourth;
	}
});

test("a press on the mode that shows does nothing; on the settings page, which sets Zen aside, Zen's button leaves the page (zen-review-2-F007)", () => {
	const dash = world({ dialogOpen: true });
	dash.core.snapshot(net(unit("a")));
	const faces = dash.faces;
	dash.core.pickMode("dashboard");
	dash.core.route({ view: "settings" });
	dash.core.pickMode("dashboard");
	assert.deepEqual([dash.calls, dash.leftSettings], [[], 0], "no open dialog takes the focus");
	const zen = world({ stored: "zen" });
	zen.core.pickMode("zen");
	assert.deepEqual([zen.shows, zen.faces, faces], [0, 0, 0]);
	zen.core.route({ view: "settings" });
	zen.core.pickMode("zen");
	assert.equal(zen.leftSettings, 1);
});

test("a click on a system notification: Zen changes nothing (it tells its item itself), a trust question opens its dialog, any other alert opens its session", () => {
	const std = world();
	std.core.notified(alert("a"));
	std.core.notified(alert("trust\u001f/p", { ws: "", trust: {} as never }));
	std.core.notified(alert("w\u001fmonitor:1:2", { unit: "m", mark: "error" }));
	std.core.notified(alert("link-confirm\u001fdc1", { ws: "", card: { kind: "pair", request: { id: "x", label: "", peer: "", age: "" } } })); // a Zen card, a notification clicked after leaving Zen: no dialog and no session of its own
	assert.deepEqual(std.calls, ['go:{"view":"session","ws":"w","key":"a"}', "show:trust\u001f/p", 'go:{"view":"session","ws":"w","key":"m"}'], "a monitor's alert opens its unit; a card opens nothing");
	const zen = world({ stored: "zen" });
	zen.core.notified(alert("a"));
	zen.core.notified(alert("t", { trust: {} as never }));
	assert.deepEqual(zen.calls, []);
});

test("the link bar chimes for new notices in Standard and Geek, never in Zen, and not for none (M9)", () => {
	for (const [stored, away, rings] of [["standard", false, 1], ["geek", false, 1], ["zen", false, 0], ["zen", true, 1]] as const) {
		const w = world({ stored, away });
		w.core.news(0);
		w.core.news(2);
		assert.equal(w.chimes, rings, `${stored}${away ? " (left)" : ""}`);
	}
});

test("the keys and the drawer follow the face: Zen reads its own keymap and shows no drawer; a modal holds the keys in every face", () => {
	const std = world(), zen = world({ stored: "zen" }), modal = world({ modal: true }), left = world({ stored: "zen", away: true });
	assert.deepEqual([std.core.keys(), std.core.modal(), std.core.noDrawer()], ["dialogs", false, false]);
	assert.deepEqual([zen.core.keys(), zen.core.modal(), zen.core.noDrawer()], ["zen", false, true], "Zen's layer does not make the page modal: its keys are rows of the keymap");
	assert.deepEqual([modal.core.keys(), modal.core.modal(), modal.core.noDrawer()], ["dialogs", true, false]);
	assert.deepEqual([left.core.keys(), left.core.modal(), left.core.noDrawer()], ["dialogs", false, false], "a page that left Zen has Standard's");
});

test("a hotkey reaches the part that does it: pause the Zen layer's tap, next and zoom the dialogs, the companion keys and the palette the Zen layer; the answer is what the part said (VC8-F002)", () => {
	for (const taken of [true, false]) {
		const w = world({ stored: "zen", tapTakes: taken, hotkeyTakes: !taken, cycleTakes: taken, paletteTakes: taken });
		assert.equal(w.core.hotkey("pause"), taken, "the layer's answer");
		assert.deepEqual(w.calls, ["tap"], "the pause never reaches the dialogs");
		for (const key of ["next", "zoom"] as const) assert.equal(w.core.hotkey(key), !taken, `${key}: the dialogs' answer`);
		assert.deepEqual(w.calls, ["tap", "hotkey:next", "hotkey:zoom"]);
		assert.equal(w.core.hotkey("prev-companion"), taken, "the layer's answer");
		assert.equal(w.core.hotkey("next-companion"), taken);
		assert.equal(w.core.hotkey("palette"), taken);
		assert.deepEqual(w.calls, ["tap", "hotkey:next", "hotkey:zoom", "cycle:-1", "cycle:1", "palette"], "and the dialogs were not asked");
	}
	const early = world({ stored: "zen", zenLoaded: false });
	for (const key of ["pause", "prev-companion", "next-companion", "palette"] as const) assert.equal(early.core.hotkey(key), false, `${key}: the layer is not loaded yet: the key stays the browser's`);
});

test("the core hands out the newest snapshot, which the companion candidates and the strip's counts read; none before one", () => {
	const w = world({ stored: "zen" });
	assert.deepEqual([companionsOf(w.core.newest()), activityOf(w.core.newest())], [[], { working: 0, idle: 0 }]);
	const waiting = Array.from({ length: 4 }, (_, i) => unit(`w${i}`, "waiting"));
	w.core.snapshot(net(unit("a", "working"), unit("b", "idle"), ...waiting));
	assert.deepEqual(companionsOf(w.core.newest()).map((c) => [c.key, c.ws]), [["b", "w"], ["a", "w"]], "a waiting unit is not a candidate");
	assert.deepEqual(activityOf(w.core.newest()), { working: 1, idle: 1 }, "what waits is in neither number");
	w.core.snapshot(net(unit("a", "working"), unit("b", "idle")));
	assert.deepEqual(activityOf(w.core.newest()), { working: 1, idle: 1 }, "so the numbers do not tell how many waited");
});

test("the settings page opens by its route from anywhere, Zen included, and Zen goes away behind it", () => {
	const w = world({ stored: "zen" });
	w.core.sync();
	w.core.openSettings();
	assert.deepEqual(w.calls, ['go:{"view":"settings"}']);
	assert.equal(w.core.zenOn(), false, "the settings page is never covered by Zen");
});

test("H reaches the Zen layer's toggleHistory through hotkeyOf(zen) and core.hotkey, and Standard and Geek never see it (Z4D-F001)", () => {
	const w = world({ stored: "zen", tapTakes: true });
	const pressed = { key: "h", ctrlKey: false, altKey: false, metaKey: false, isComposing: false, defaultPrevented: false, target: null };
	const asked = hotkeyOf(pressed, w.core.modal(), false, w.core.keys());
	assert.equal(asked, "history");
	assert.equal(w.core.hotkey(asked!), true);
	assert.deepEqual(w.calls, ["history"], "not the dialogs");
	assert.equal(hotkeyOf(pressed, false, false, "dialogs"), undefined);
});

test("an input method's own Escape, that takes back what he composes, goes up no route and shuts nothing", () => {
	for (const composing of [{ isComposing: true }, { keyCode: 229 }]) { // Safari says it with the code alone
		const e = key("Escape", composing);
		world({}).core.escape(e, false);
		assert.equal(e.prevented, 0);
	}
	const plain = key("Escape");
	world({}).core.escape(plain, false);
	assert.equal(plain.prevented, 1);
});

test("Escape, capture phase: in Zen the layer takes it and stops it only when it did; anything else (a modal, a composing key, another face) leaves it alone", () => {
	const took = world({ stored: "zen", zenTakesEscape: true }), e = key("Escape");
	took.core.escape(e, true);
	assert.deepEqual([took.escapes, e.stopped, e.prevented], [1, 1, 0]);
	const passed = world({ stored: "zen" }), p = key("Escape");
	passed.core.escape(p, true);
	assert.deepEqual([passed.escapes, p.stopped], [1, 0], "the layer had nothing to do with it");
	for (const [name, w, k] of [
		["Standard", world({ zenTakesEscape: true }), key("Escape")], ["a left page", world({ stored: "zen", away: true, zenTakesEscape: true }), key("Escape")],
		["a modal", world({ stored: "zen", modal: true, zenTakesEscape: true }), key("Escape")], ["composing", world({ stored: "zen", zenTakesEscape: true }), key("Escape", { isComposing: true })],
		["taken", world({ stored: "zen", zenTakesEscape: true }), key("Escape", { defaultPrevented: true })], ["another key", world({ stored: "zen", zenTakesEscape: true }), key("Enter")],
	] as const) {
		w.core.escape(k, true);
		assert.deepEqual([w.escapes, k.stopped], [0, 0], name);
	}
});

test("Escape, bubble phase: it closes the top dialog; with none open it goes up one level (session to workspace to map), the settings page steps back, the map keeps it; a modal takes it for itself", () => {
	const open = world({ dialogOpen: true, route: { view: "session", ws: "w", key: "k" } }), a = key("Escape");
	open.core.escape(a, false);
	assert.deepEqual([a.prevented, open.core.current.view, open.calls.filter((c) => c.startsWith("go"))], [1, "session", []], "a dialog was open: that was all");
	const up = world({ route: { view: "session", ws: "w", key: "k" } });
	up.core.escape(key("Escape"), false);
	assert.deepEqual(up.core.current, { view: "workspace", ws: "w" });
	up.core.escape(key("Escape"), false);
	assert.deepEqual(up.core.current, { view: "map" });
	const before = up.calls.length, top = key("Escape");
	up.core.escape(top, false);
	assert.deepEqual([up.calls.length, top.prevented], [before + 1, 1], "on the map it only asks the stack (nothing open) and goes nowhere");
	assert.equal(up.calls.at(-1), "close:");
	const settings = world({ route: { view: "settings" } });
	settings.core.escape(key("Escape"), false);
	assert.deepEqual([settings.leftSettings, settings.calls.filter((c) => c.startsWith("go"))], [1, []]);
	const modal = world({ modal: true, route: { view: "session", ws: "w", key: "k" } }), m = key("Escape");
	modal.core.escape(m, false);
	assert.deepEqual([m.prevented, modal.core.current.view, modal.calls], [0, "session", []], "an open popover closes itself");
	const inZen = world({ stored: "zen", route: { view: "session", ws: "w", key: "k" } }), z = key("Escape");
	inZen.core.escape(z, false);
	assert.deepEqual([z.prevented, inZen.core.current.view, inZen.calls], [0, "session", []], "in Zen the key is the layer's (capture phase): the bubble phase goes up no route, as when the terminal had the key and left it alone");
	const other = key("a"), taken = key("Escape", { defaultPrevented: true });
	up.core.escape(other, false);
	up.core.escape(taken, false);
	assert.deepEqual([other.prevented, taken.prevented], [0, 0]);
});

test("the tab icon counts a fresh wait the tower recorded on the boss, like a trust question", () => {
	const w = world(), n = net(unit("a", "idle"));
	(n.bases[0] as { tower: unknown }).tower = { ...unit("sb-tower-w", "idle"), service: { state: "standing", queued: 0, allyRuns: [], notices: [], parked: [], memory: { rev: 1, standing: 0, decisions: 0, waits: 1, bossWaits: [{ id: "W1", text: "go?", at: new Date().toISOString() }], proposals: [] } } };
	w.core.snapshot(n);
	assert.deepEqual(w.icons, [1]);
});

test("the pair requests the page reads go to Zen as they come, and a Zen chunk that loads later is given the last list before the snapshot", () => {
	const w = world({ stored: "zen", zenLoaded: false });
	w.core.pairing([{ id: "ab12", label: "Mei's iPhone", peer: "192.168.1.23", age: "" }]);
	assert.deepEqual(w.pairLists, [], "the chunk is not here: nothing to tell yet");
	w.core.snapshot(net(unit("a")));
	w.load();
	assert.deepEqual(w.pairLists, ["ab12"], "the list is given before the net is");
	w.core.pairing([]);
	assert.deepEqual(w.pairLists, ["ab12", ""]);
});

test("ZNR upgrade: a new build reloads Standard and Geek at once; a page showing Zen hands the reload to the Zen layer, which holds it for the breath; under Dashboard a loaded layer holds it only for an answer begun (zen-review-2-F008), and one not loaded has nothing to hold", () => {
	for (const stored of ["standard", "geek"] as const) {
		const w = world({ stored, zenLoaded: false });
		let reloads = 0;
		w.core.upgrade(() => void reloads++);
		assert.equal(reloads, 1, `${stored}: at once`);
	}
	const zen = world({ stored: "zen" });
	let reloads = 0;
	zen.core.snapshot(net(unit("a", "waiting")));
	zen.core.upgrade(() => void reloads++);
	assert.deepEqual([reloads, zen.calls.includes("zenupgrade")], [0, true], "Zen shown: the layer decides when");
	zen.held!();
	assert.equal(reloads, 1, "and the go it was given is the page's reload");
	const left = world({ stored: "zen", away: true });
	let leftReloads = 0;
	left.core.upgrade(() => void leftReloads++);
	assert.equal(leftReloads, 1, "a page that left Zen shows Standard: at once");
	left.begun = true;
	left.core.upgrade(() => void leftReloads++);
	assert.equal(leftReloads, 1, "but not over the card Zen keeps");
	const settings = world({ stored: "zen", route: { view: "settings" } });
	let settingsReloads = 0;
	settings.core.upgrade(() => void settingsReloads++);
	assert.equal(settingsReloads, 1, "the settings page is Standard's");
	const loading = world({ stored: "zen", zenLoaded: false });
	let loadingReloads = 0;
	loading.core.upgrade(() => void loadingReloads++);
	assert.equal(loadingReloads, 1, "Zen's chunk not even fetched: nothing to interrupt");
});

test("on an agent's route the stream watches the session that stands for the agent, the successor from its first snapshot on, and Escape goes up to its workspace", () => {
	const w = world({ route: { view: "agent", agent: "p1" } });
	w.core.snapshot(net(unit("p1")));
	assert.deepEqual(w.core.drawn(), { view: "session", ws: "w", key: "p1" });
	const before = w.restarts;
	w.core.snapshot(net(unit("p1"), unit("p2", "idle", { agent: "p1", step: 1, from: "p1" })));
	assert.deepEqual([w.core.drawn(), w.restarts - before], [{ view: "session", ws: "w", key: "p2" }, 1]);
	w.core.escape({ key: "Escape", defaultPrevented: false, isComposing: false, preventDefault() {}, stopPropagation() {} } as Esc, false);
	assert.equal(w.calls.at(-1), `go:${JSON.stringify({ view: "workspace", ws: "w" })}`);
});
