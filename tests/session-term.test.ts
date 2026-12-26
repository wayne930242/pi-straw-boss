import assert from "node:assert/strict";
import { test } from "node:test";
import { El, sessionGlobals } from "./fake-dom.ts";
import { popped } from "../gui/backstack.ts";
import { fakeHistory, rest } from "./fake-history.ts";

sessionGlobals();
Object.assign(globalThis, { setTimeout: () => 0 }); // the session view runs no timer here

// Switching the session view to its terminal (gui/session.ts): the composer's box lets go of the keyboard, and only a desktop gives the terminal's text box the focus by itself.

const fine = { on: false };
Object.assign(globalThis, { matchMedia: () => ({ matches: fine.on }) });
/** An element that notes its blur. */
class Box extends El {
	blurred: string[];
	constructor(tag: string, blurred: string[]) {
		super(tag);
		this.blurred = blurred;
	}
	blur() {
		this.blurred.push("blur");
		focus(undefined);
	}
}
const focus = (el: El | undefined) => Object.assign(document, { activeElement: el });
const scene: any = { route: { view: "session", ws: "w1", key: "k" }, net: { bases: [{ id: "w1", label: "w1", tabs: [], outside: [{ key: "k", name: "billing", role: "session", mark: "idle", subs: [], control: true }] }] }, cards: {}, info: { name: "billing", role: "session", state: "live" } } as never;

async function mounted(ade = false, info: object | null = scene.info) {
	scene.info = info ?? undefined;
	const { mountSession } = await import("../gui/session.ts");
	const view = new El("div"), sink = new El("textarea"), sinkFocus: string[] = [];
	sink.setAttribute("class", "term-sink");
	sink.focus = () => void sinkFocus.push("focus");
	const data = { older: async () => ({ items: [] }), latest: async () => ({ items: [] }), entry: async () => undefined, post: async () => ({ ok: true }) };
	const session = mountSession(scene, { view: view as never, data: () => data as never, openTile() {}, embedTerminal: async (_k, _n, host) => (host.append(sink as never), () => host.replaceChildren()), online: () => true, fullScreen() {}, opened() {}, ade: () => ade });
	session.open("k");
	await new Promise((r) => setImmediate(r));
	await new Promise((r) => setImmediate(r));
	const part = (cls: string) => view.find((el) => el.classes.has(cls))[0]!;
	const blurred: string[] = [], box = new Box("textarea", blurred);
	part("composer-root").append(box);
	return { session, part, box, blurred, sinkFocus, term: () => new Promise((r) => setImmediate(r)) };
}

test("switching to the terminal makes the composer's box let go of the focus, so keys typed there go to the terminal and not to the hidden chat box", async () => {
	fine.on = false;
	const { session, part, box, blurred, term } = await mounted();
	focus(box);
	session.terminal("k");
	await term();
	assert.deepEqual(blurred, ["blur"]);
	assert.equal(part("composer-root").hidden, true);
	assert.equal(part("term-root").hidden, false);
});

test("a focus outside the parts that hide (the mode buttons) is left alone", async () => {
	fine.on = false;
	const { session, part, blurred, term } = await mounted();
	const tab = new Box("button", blurred);
	part("comms-in").append(tab);
	focus(tab);
	session.terminal("k");
	await term();
	assert.deepEqual(blurred, []);
});

test("a phone's terminal text box does not take the focus by itself (its Keyboard button does); a desktop's does", async () => {
	fine.on = false;
	let w = await mounted();
	w.session.terminal("k");
	await w.term();
	assert.deepEqual(w.sinkFocus, []);
	fine.on = true;
	w = await mounted();
	w.session.terminal("k");
	await w.term();
	assert.deepEqual(w.sinkFocus, ["focus"]);
	fine.on = false;
});

test("in ADE the terminal opens under the conversation, which stays with its box; the button that opened it closes it (frame 04)", async () => {
	const { part, box, blurred, sinkFocus, term } = await mounted(true), press = () => part("modes").all((el) => el.dataset.mode === "term")[0]!.click();
	focus(box);
	press();
	await term();
	assert.deepEqual([part("chat-root").hidden, part("composer-root").hidden, part("term-root").hidden, blurred], [false, false, false, []]);
	assert.equal(part("comms-in").classes.has("in-term"), false, "nothing of the conversation steps aside");
	assert.deepEqual(sinkFocus, []);
	assert.equal(part("modes").all((el) => el.dataset.mode === "term")[0]!.getAttribute("aria-pressed"), "true");
	press();
	assert.deepEqual([part("term-root").hidden, part("term-root").children.length], [true, 0]);
});

test("in ADE a conversation that is not here yet says so and takes nothing, and one without a word yet offers a first one (frames 16, 17)", async () => {
	const { m } = await import("../gui/paraglide/messages.js"), { subject } = await import("../gui/scene.ts"), was = scene.info;
	const w = await mounted(true, null), state = () => w.part("ade-state");
	const draw = () => w.session.draw(subject(scene)!);
	draw();
	assert.deepEqual([state().hidden, state().textContent, w.part("composer-root").hasAttribute("inert")], [false, m.ade_loading(), true]);
	Object.assign(scene, { info: was });
	w.session.chat!.apply({ key: "k", reset: true, items: [] });
	draw();
	assert.deepEqual([state().querySelector("h3")!.textContent, w.part("composer-root").hasAttribute("inert")], [m.ade_first(), false]);
	w.session.chat!.apply({ key: "k", items: [{ id: "u1", kind: "user", text: "go" }] } as never);
	draw();
	assert.equal(state().hidden, true);
	const other = await mounted(false, was);
	other.session.draw(subject(scene)!);
	assert.equal(other.part("ade-state").hidden, true, "the other modes keep their own words");
});

test("in ADE the open terminal is one step of the history: Back closes it; its own button, and leaving the session, leave no step", async (t) => {
	const h = fakeHistory(popped), root = new El("html");
	root.dataset.mode = "ade";
	const was = (document as any).documentElement;
	Object.assign(document, { documentElement: root });
	t.after(() => void Object.assign(document, { documentElement: was }));
	const { session, part, term } = await mounted(true), press = () => part("modes").all((el) => el.dataset.mode === "term")[0]!.click(), open = () => !part("term-root").hidden;
	press();
	await term();
	await rest();
	assert.equal(h.sheets(), 1);
	h.history.back();
	await rest();
	assert.deepEqual([open(), h.sheets()], [false, 0]);
	press();
	await rest();
	press();
	await rest();
	assert.deepEqual([open(), h.sheets()], [false, 0]);
	press();
	await rest();
	session.leaveMode();
	await rest();
	assert.equal(h.sheets(), 0);
});
