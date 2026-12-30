import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { El, page } from "./fake-dom.ts";
import { popped } from "../gui/backstack.ts";
import { fakeHistory, rest } from "./fake-history.ts";

// The phone drawer and text selection (gui/drawer.ts). A long press selects a word at once and the finger that goes on moving drags the selection's end (iOS sends that
// drag as touchmoves of the same touch). The drawer decided at touchstart, before any text was selected, so a mostly horizontal move of such a drag pulled the drawer out
// and cancelled the selection with preventDefault. A text selected after the touch began is the page's, as one selected before it is.

const { read } = await import("../gui/swipe.ts");
const { mountDrawer } = await import("../gui/drawer.ts");

test("a move that would pull the drawer is the page's once text is selected", () => {
	assert.equal(read(40, 3, false, false), "drag", "no selection: a flat rightwards move pulls the drawer out");
	assert.equal(read(40, 3, false, true), "pass", "text selected: it is the selection's handle");
	assert.equal(read(-40, 3, true, true), "pass");
	assert.equal(read(3, 4, false, true), "pass", "selected text is not waited on either");
});

let selected = "";
Object.assign(globalThis, { matchMedia: () => ({ matches: true }), getComputedStyle: () => ({ overflowX: "visible" }), getSelection: () => ({ toString: () => selected }), performance: { now: () => 0 } });
afterEach(() => void (selected = ""));

/** One touch on the page: `start` at the finger's first contact, `move` the moves; returns what the drawer did with preventDefault and whether it came out. */
function touch(moves: [number, number][], between?: () => void) {
	const target = new El("p"), panel = page.body.find((el) => el.classes.has("drawer"))[0]!;
	let prevented = 0;
	const fire = (type: string, x: number, y: number) => page.on[type]?.forEach((on) => on({ target, touches: [{ clientX: x, clientY: y }], preventDefault: () => void prevented++ } as never));
	page.body.append(target);
	fire("touchstart", 100, 300);
	between?.();
	for (const [x, y] of moves) fire("touchmove", 100 + x, 300 + y);
	fire("touchend", 100, 300);
	target.remove();
	return { prevented, out: panel.classes.has("on") };
}

let popover: El | null = null, dialog: El | null = null;
Object.assign(page, { querySelector: (selector: string) => (selector.includes("dialog.sheet[open]") && dialog) || (selector.includes(":popover-open") ? popover : null), documentElement: new El("html") }); // the fake document cannot read the modal selector (:popover-open)
mountDrawer();

test("text selected by a long press after the touch began keeps the finger's moves from pulling the drawer", () => {
	const r = touch([[30, 2], [60, 4]], () => (selected = "a word"));
	assert.deepEqual([r.prevented, r.out], [0, false], "no preventDefault, nothing dragged out");
});

test("a flat swipe on the page pulls the drawer out", () => {
	assert.equal(touch([[30, 2]]).prevented > 0, true);
});

test("a selection left over from before the touch does not block the swipe that closes an open drawer", () => {
	const panel = page.body.find((el) => el.classes.has("drawer"))[0]!;
	panel.classes.add("on");
	// the open drawer: a touch inside the panel, moving left
	const target = new El("p");
	panel.append(target);
	Object.assign(target, { closest: () => null }); // the fake cannot read the card selector
	selected = "left over";
	let prevented = 0;
	const fire = (type: string, x: number) => page.on[type]?.forEach((on) => on({ target, touches: [{ clientX: x, clientY: 300 }], preventDefault: () => void prevented++ } as never));
	fire("touchstart", 200);
	fire("touchmove", 160);
	fire("touchmove", 120);
	fire("touchend", 120);
	assert.equal(prevented > 0, true, "the drawer follows the finger");
});

/** The drawer, opened as ADE's button does it. */
function opened() {
	const panel = page.body.find((el) => el.classes.has("drawer"))[0]!, shut = () => (panel as unknown as { inert: boolean }).inert;
	if (shut()) page.on["sb-drawer"]!.forEach((on) => on({} as never));
	assert.equal(shut(), false);
	return { panel, shut };
}

test("P3-5: Escape closes the popover that is open over the drawer first, then the drawer", () => {
	const { shut } = opened();
	let taken = 0;
	const escape = () => page.on.keydown!.forEach((on) => on({ key: "Escape", preventDefault: () => void taken++ } as never));
	popover = new El("div");
	escape();
	assert.deepEqual([taken, shut()], [0, false], "the key is the popover's: a browser closes it unless the page takes the key");
	popover = null;
	dialog = new El("dialog");
	escape();
	assert.deepEqual([taken, shut()], [0, false], "a dialog over it closes first too");
	dialog = null;
	escape();
	assert.deepEqual([taken, shut()], [1, true]);
});

test("F003: a notice's link and the pair request's button shut the drawer they are read in: the settings page is behind it", () => {
	const pop = new El("div"), link = new El("a"), pair = new El("button"), clear = new El("button"), press = (target: El) => page.on.click?.forEach((on) => on({ target }));
	pop.setAttribute("id", "link-alerts-pop");
	link.setAttribute("data-route", "settings/teams");
	pair.setAttribute("id", "lan-wait");
	pop.append(link, clear);
	page.body.append(pop);
	const { panel, shut } = opened();
	panel.append(pair);
	press(clear);
	assert.equal(shut(), false, "a button that goes nowhere leaves it");
	for (const at of [link, pair]) {
		opened();
		press(at);
		assert.equal(shut(), true, at.tagName);
	}
	pop.remove();
});

test("in ADE the open drawer is one step of the history: Back shuts it, and one shut by the page leaves no step", async (t) => {
	const h = fakeHistory(popped), root = new El("html");
	root.dataset.mode = "ade";
	Object.assign(page, { documentElement: root });
	const escape = () => page.on.keydown!.forEach((on) => on({ key: "Escape", preventDefault() {} } as never));
	t.after(() => delete root.dataset.mode);
	escape();
	const { shut } = opened();
	await rest();
	assert.equal(h.sheets(), 1);
	h.history.back();
	await rest();
	assert.deepEqual([shut(), h.sheets()], [true, 0]);
	opened();
	await rest();
	escape();
	await rest();
	assert.deepEqual([shut(), h.sheets(), h.behind().length], [true, 0, 1]);
});
