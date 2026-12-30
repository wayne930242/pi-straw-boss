import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { Pending } from "../src/ask.ts";
import { selectDigest } from "../src/owners.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import { popped } from "../gui/backstack.ts";
import { fakeHistory, rest } from "./fake-history.ts";

// How the overlay layer (gui/layer.ts) wires an alert's dialog to the answer core: the dock's dialog may answer only while the stream is live, an answer goes by the demo
// fixture's route when the page has one, and a project trust question goes by the fixture's trust route in Standard too. The panels' insides are ask.ts's and trust.ts's own tests.

sessionGlobals();
const fetched: string[] = [];
Object.assign(globalThis, {
	HTMLButtonElement: El, requestAnimationFrame: (run: () => void) => run(), innerWidth: 1000,
	fetch: async (url: string) => (fetched.push(url), { ok: true, status: 200, json: async () => ({ outcome: "accepted" }) }),
});
const { mountPanels } = await import("../gui/layer.ts");

const SELECT = { title: "MCP: scratch wants to run echo", choices: [{ label: "Allow once" }, { label: "Deny" }] };
const pending: Pending = { callId: "c1", tool: "dialog", answer: { dialog: "m1", digest: selectDigest(SELECT), select: SELECT } };
const settle = () => new Promise((done) => setImmediate(done));
const alert = { key: "u1", ws: "w", name: "Ada", role: "main", mark: "waiting" as const, at: 1, pending };
const trust = { key: "trust:/p", ws: "", name: "p", role: "none", mark: "waiting" as const, at: 1, trust: { id: "t1", digest: "d", folder: "/p", found: [], agents: [], opening: undefined } };

let dock: El;
const calls = { posts: [] as string[], trusts: [] as unknown[], shown: [] as string[] };
let netNow: unknown;
const mount = () => {
	netNow = undefined;
	page.body.replaceChildren();
	delete page.body.dataset.stale;
	for (const id of ["dock", "work", "tiles", "tile-tabs", "alerts", "done", "done-pop", "done-list", "done-clear"]) {
		const el = new El(id === "alerts" || id === "done" || id === "done-clear" ? "button" : "div");
		el.id = id;
		page.body.append(el);
		if (id === "dock") dock = el;
		if (id === "alerts") for (const [tag, cls, ident] of [["b", "", "alert-count"], ["span", "", "alert-text"], ["span", "faces", ""]] as const) Object.assign(el.appendChild(new El(tag)), { id: ident }).setAttribute("class", cls);
	}
	Object.assign(page.body.find((el) => el.id === "done-pop")[0]!, { matches: () => false, hidePopover() {}, getClientRects: () => [] });
	return mountPanels({
		label: (ws) => ws, net: () => netNow as never, recent: async () => [], stream: () => "s1", showTerminal: (_ws, key) => void calls.shown.push(key),
		post: (key) => (action, body) => (calls.posts.push(`${key} ${action} ${body.dialog}`), Promise.resolve({ ok: true, status: 200, body: { outcome: "accepted" } })),
		trust: (body) => (calls.trusts.push(body), Promise.resolve({ ok: true, status: 200, body: { outcome: "accepted" } })),
	});
};
beforeEach(() => {
	fetched.length = 0;
	[calls.posts, calls.trusts, calls.shown] = [[], [], []];
});
const send = () => dock.all((el) => el.tagName === "button" && el.textContent === "Send answer")[0];
const choice = (i: number) => dock.all((el) => el.getAttribute("role") === "radio")[i]!;

test("the dock's dialog answers only while the stream is live: a stale page disables its choices, and the stream's return enables them", () => {
	const layer = mount();
	layer.alerts([alert], new Map([[alert.key, alert]]));
	layer.stack.show(alert);
	assert.deepEqual([choice(0).disabled, choice(1).disabled], [false, false]);
	page.body.dataset.stale = "true";
	layer.stack.redraw();
	assert.deepEqual([choice(0).disabled, choice(1).disabled], [true, true], "a stream that is not live");
	page.body.dataset.stale = "false";
	layer.stack.redraw();
	assert.deepEqual([choice(0).disabled, choice(1).disabled], [false, false], "and the stream's return enables them");
});

test("Dashboard shown again gives the dialog's focus back to the control he was in, not to the first option (zen-review-2-F001)", () => {
	const layer = mount(), asks: Pending = { callId: "c2", tool: "ask_user_question", answer: { dialog: "q1", digest: "1".repeat(64), questions: [{ question: "When?", multiple: false, options: [{ title: "Tonight" }, { title: "Tomorrow" }] }] } }, mine = { ...alert, pending: asks };
	layer.alerts([mine], new Map([[mine.key, mine]]));
	layer.stack.show(mine);
	assert.equal(page.focused, choice(0), "a dialog just opened starts at its first option");
	const own = dock.all((el) => el.tagName === "textarea")[0]!;
	own.focus();
	own.type("not tonight, wait");
	page.focused = undefined;
	layer.stack.enter();
	assert.equal(page.focused, own);
	own.bubble("keydown", { key: "Enter" });
	assert.deepEqual([own.value, page.focused], ["not tonight, wait", send()], "Enter goes on to Send with the words");
});

test("an answer from the dock's dialog goes by the page's fixture route when it has one, never to the server", async () => {
	const layer = mount();
	layer.alerts([alert], new Map([[alert.key, alert]]));
	layer.stack.show(alert);
	choice(0).click();
	send()!.click();
	await settle();
	assert.deepEqual([calls.posts, fetched], [["u1 answer m1"], []]);
});

test("a project trust question's dialog is disabled on a stale page before anything is answered, and the stream's return enables it", () => {
	const layer = mount();
	layer.alerts([trust as never], new Map([[trust.key, trust as never]]));
	page.body.dataset.stale = "true";
	layer.stack.show(trust as never);
	const choices = () => dock.all((el) => el.getAttribute("data-choice") !== null);
	assert.equal(choices().length, 3);
	assert.ok(choices().every((b) => b.disabled), "no trust answer while the stream is not live");
	page.body.dataset.stale = "false";
	layer.stack.redraw();
	assert.ok(choices().every((b) => !b.disabled), "and the stream's return enables them");
	page.body.dataset.stale = "true";
	layer.stack.redraw();
	assert.ok(choices().every((b) => b.disabled), "a stream that drops again disables them again");
});

test("a project trust question's dialog answers through the fixture's trust route too, never to the server", async () => {
	const layer = mount();
	layer.alerts([trust as never], new Map([[trust.key, trust as never]]));
	layer.stack.show(trust as never);
	const choices = () => dock.all((el) => el.getAttribute("data-choice") !== null);
	assert.equal(choices().length, 3);
	choices()[0]!.click();
	await settle();
	assert.deepEqual([calls.trusts.length, fetched], [1, []]);
});

test("a dock dialog the page cannot answer sends the user to the unit's terminal: Show terminal asks the page to show that unit's terminal", () => {
	const layer = mount();
	const readonly = { ...alert, pending: { callId: "c4", tool: "ask_user_question", why: "Two dialogs are open." } as Pending };
	layer.alerts([readonly], new Map([[readonly.key, readonly]]));
	layer.stack.show(readonly);
	assert.equal(send(), undefined, "nothing to answer here");
	const show = dock.all((el) => el.tagName === "button" && el.textContent === "Show terminal")[0];
	assert.ok(show, "the dialog offers the terminal");
	show.click();
	assert.deepEqual(calls.shown, ["u1"], "the unit's terminal");
});

const boxNet = (state: "live" | "unreachable" | "ended" | undefined) => ({ bases: [{ id: "w", label: "Work", mark: "idle", tower: null, tabs: [{ id: "t1", label: "t", units: [{ id: "u1", key: "u1", control: true, name: "Ada", role: "main", mark: "waiting", subs: [] }] }], outposts: [], outside: [], ...(state ? { box: { device: "dev1", short: "a1b2c3", label: "agent-tower-01", team: "moldplan", scope: "team", can: ["input"], state, ...(state === "unreachable" ? { seen: 1 } : {}) } } : {}) }] });

test("the dock's dialog of a remote base's unit is off while its box is unreachable or ended, with the reason shown; a live box and a local base answer, and the next snapshot follows the box", async () => {
	const { m } = await import("../gui/paraglide/messages.js");
	for (const [state, off] of [["unreachable", true], ["ended", true], ["live", false], [undefined, false]] as const) {
		const layer = mount();
		netNow = boxNet(state);
		layer.alerts([alert], new Map([[alert.key, alert]]), netNow as never);
		layer.stack.show(alert);
		assert.deepEqual([choice(0).disabled, choice(1).disabled], [off, off], String(state));
		assert.equal(dock.textContent.includes(m.box_answer_blocked()), off, `${state}: the reason`);
	}
	const layer = mount();
	netNow = boxNet("live");
	layer.alerts([alert], new Map([[alert.key, alert]]), netNow as never);
	layer.stack.show(alert);
	netNow = boxNet("unreachable");
	layer.alerts([], new Map([[alert.key, alert]]), netNow as never);
	assert.deepEqual([choice(0).disabled, choice(1).disabled], [true, true], "the box went away: the open dialog follows the next snapshot");
	netNow = boxNet("live");
	layer.alerts([], new Map([[alert.key, alert]]), netNow as never);
	assert.deepEqual([choice(0).disabled, choice(1).disabled], [false, false], "and back");
	assert.ok(!dock.textContent.includes(m.box_answer_blocked()));
});

test("RR-F002: the dock's wait dialog of a remote base's unit on an unreachable or ended box says box_answer_blocked in its status, not the connection words; a live box and a local base do not", async () => {
	const { m } = await import("../gui/paraglide/messages.js");
	const waiting = { key: "u1", ws: "w", name: "Ada", role: "main", mark: "waiting" as const, at: 1, wait: { id: "W2", text: "Boss token needed" } };
	for (const [state, off] of [["unreachable", true], ["ended", true], ["live", false], [undefined, false]] as const) {
		const layer = mount();
		netNow = boxNet(state);
		layer.alerts([waiting as never], new Map([[waiting.key, waiting as never]]), netNow as never);
		layer.stack.show(waiting as never);
		assert.ok(dock.textContent.includes("Boss token needed"), `${state}: the wait is drawn`);
		assert.equal(dock.textContent.includes(m.box_answer_blocked()), off, `${state}: the box's reason`);
		assert.ok(!dock.textContent.includes(m.wc_stale()), `${state}: not the connection words`);
	}
});

test("BR-F006: the dock's dialog of a box's unit disables the choices only this computer may give and the ones that open a pane, on the Mac's own page as well; a local base's pane choice stays open", async () => {
	const SEL = { title: "Allow?", choices: [{ label: "Allow", hereOnly: true as const }, { label: "Open a pane", next: "pane" as const }, { label: "Put it in my prompt", next: "terminal" as const }, { label: "Deny" }] };
	const dialog: Pending = { callId: "c9", tool: "dialog", answer: { dialog: "m9", digest: selectDigest(SEL), select: SEL } };
	const mine = { ...alert, pending: dialog };
	const was = (globalThis as { location?: unknown }).location;
	Object.assign(globalThis, { location: { hostname: "127.0.0.1" } }); // the Mac's own page: nothing is a paired device's here but a box's unit
	try {
		for (const [net, want] of [[boxNet("live"), [true, true, false, false]], [boxNet(undefined), [false, false, false, false]]] as const) {
			const layer = mount();
			netNow = net;
			layer.alerts([mine], new Map([[mine.key, mine]]), netNow as never);
			layer.stack.show(mine);
			assert.deepEqual([0, 1, 2, 3].map((i) => choice(i).disabled), want, net.bases[0]!.box ? "a box's unit" : "a local unit");
		}
	} finally {
		Object.assign(globalThis, { location: was });
	}
});

test("F002: ADE closes every dialog but a folder to trust, and answers none; back in Dashboard what still waits opens again", (t) => {
	const html = new El("html"), wait = { key: "wait:w:W1", unit: "u2", ws: "w", name: "Bea", role: "main", mark: "waiting" as const, at: 2, wait: { id: "W1", text: "Deploy?" } }, late = { ...alert, key: "u3", name: "Cal", at: 3 };
	Object.assign(document, { documentElement: html });
	t.after(() => void Object.assign(document, { documentElement: undefined }));
	const layer = mount(), all = [alert, wait, late, trust] as never[], now = (list: never[]) => new Map(list.map((a: { key: string }) => [a.key, a])) as never, keys = () => [layer.stack.open.map((a) => a.key), layer.stack.queue.map((a) => a.key)], work = page.body.find((el) => el.id === "work")[0]!;
	html.dataset.mode = "dashboard";
	layer.alerts(all, now(all));
	for (const a of [trust, alert, wait]) layer.stack.show(a as never);
	assert.deepEqual([keys(), work.hasAttribute("inert")], [[[trust.key, "u1", wait.key], ["u3"]], true]);
	html.dataset.mode = "ade";
	layer.alerts([trust as never], now([trust as never])); // the queue starts over with the folders alone (pagecore.ts)
	assert.deepEqual([keys(), work.hasAttribute("inert"), layer.stack.open.some((a) => a.gone)], [[[trust.key], []], false, false]);
	assert.deepEqual([calls.posts, calls.trusts, fetched], [[], [], []]);
	html.dataset.mode = "dashboard";
	const still = [alert, late, trust] as never[]; // the wait was answered meanwhile
	layer.alerts(still, now(still));
	assert.deepEqual([keys(), layer.stack.open.some((a) => a.gone)], [[["u1", trust.key], ["u3"]], false]);
	layer.alerts([], now(still));
	assert.deepEqual(keys(), [["u1", trust.key], ["u3"]], "once");
});

test("in ADE a tile over the page (the form that opens a new agent) is a step of the history: Back closes it, and one closed by the page leaves none", async (t) => {
	const h = fakeHistory(popped), html = new El("html"), was = (document as any).documentElement;
	html.dataset.mode = "ade";
	Object.assign(document, { documentElement: html });
	t.after(() => void Object.assign(document, { documentElement: was }));
	const layer = mount(), closed: string[] = [], tile = (id: string) => ({ id, title: id, body: () => new El("div") as never, closed: () => void closed.push(id) });
	layer.tiles.open(tile("open-main"));
	await rest();
	assert.equal(h.sheets(), 1);
	h.history.back();
	await rest();
	assert.deepEqual([closed, layer.tiles.tiles.length, h.sheets()], [["open-main"], 0, 0]);
	layer.tiles.open(tile("open-base"));
	await rest();
	layer.tiles.close("open-base");
	await rest();
	assert.equal(h.sheets(), 0);
});

test("in ADE a form he typed in outlives Back: put aside on a phone, still there on a wide window; an empty one closes; its step is back after another mode", async () => {
	const { again } = await import("../gui/backstack.ts");
	const h = fakeHistory(popped), root = { dataset: { mode: "ade" } as Record<string, string> };
	let phone = true;
	const turned: (() => void)[] = [];
	Object.assign(document, { documentElement: root });
	Object.assign(globalThis, { matchMedia: () => ({ get matches() { return phone; }, addEventListener: (_: string, on: () => void) => void turned.push(on), removeEventListener() {} }) });
	try {
		const layer = mount(), row = page.body.find((el) => el.id === "tiles")[0]!, box = new El("textarea");
		const open = () => layer.tiles.open({ id: "open-base", title: "New", body: () => box as never });
		const type = (words: string) => { box.value = words; box.bubble("input"); };
		const now = () => [layer.tiles.tiles.length, row.hasAttribute("data-aside"), h.sheets()];
		const back = async () => { h.history.back(); await rest(); };
		open();
		await rest();
		assert.deepEqual(now(), [1, false, 1]);
		await back();
		assert.deepEqual(now(), [0, false, 0], "an empty form closes");
		open();
		type("first words");
		await rest();
		root.dataset.mode = "dashboard";
		h.history.pushState(null, "", "/map");
		await rest();
		root.dataset.mode = "ade";
		again();
		await rest();
		assert.deepEqual(now(), [1, false, 1], "a step of its own again after Dashboard");
		await back();
		assert.deepEqual(now(), [1, true, 0], "put aside on a phone");
		phone = false;
		for (const on of turned) on();
		await rest();
		assert.deepEqual(now(), [1, true, 1], "whole on a wide window, so Back is its own there");
		await back();
		assert.deepEqual([now(), box.value], [[1, true, 1], "first words"], "and never drops it");
		phone = true;
		for (const on of turned) on();
		await rest();
		assert.deepEqual(now(), [1, true, 0], "a line again, which takes no step");
		phone = false;
		for (const on of turned) on();
		await rest();
		page.body.dataset.route = "settings";
		layer.turn();
		await rest();
		assert.deepEqual(now(), [1, true, 0], "the settings page has no line for it, so Back leaves that page instead of being taken again and again");
		delete page.body.dataset.route;
		layer.turn();
		await rest();
		assert.deepEqual(now(), [1, true, 1], "and it has its step again behind it");
		phone = true;
		for (const on of turned) on();
		await rest();
		type("");
		layer.tiles.close("open-base");
		await rest();
		assert.deepEqual(now(), [0, false, 0]);
	} finally {
		delete page.body.dataset.route;
		delete (document as { documentElement?: unknown }).documentElement;
		sessionGlobals();
	}
});
