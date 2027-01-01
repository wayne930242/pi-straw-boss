import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { shortened } from "../scripts/ade-scope.ts";
import { El, page } from "./fake-dom.ts";
import * as sheets from "../gui/psheet.ts";
import { FLICK, HALF, SLOP } from "../gui/swipe.ts";
import { rulesOf } from "./css-rules.ts";

const { mayPull, pulls, stays } = sheets;
type PullProbe = sheets.PullProbe;

// ADE's one phone sheet (psheet.ts, docs/specs/2026-12-24-ade.md §4): when a touch is a pull downward, what it must not start on, when a pulled sheet stays open, and that one set of rules places every panel above the bar.

test("a touch is read after SLOP px, and pulls the sheet only when it goes down and is mostly vertical", () => {
	assert.equal(pulls(0, SLOP - 1), "wait", "too early to say");
	assert.equal(pulls(SLOP - 1, 0), "wait");
	assert.equal(pulls(4, 30), "drag", "downward, steep: the sheet follows");
	assert.equal(pulls(4, -30), "pass", "upward is the page's scroll");
	assert.equal(pulls(30, 4), "pass", "sideways belongs to what scrolls sideways");
	assert.equal(pulls(30, 30), "pass", "a diagonal belongs to the page");
	assert.equal(pulls(10, 17), "drag", "just inside the ratio");
	assert.equal(pulls(10, 16), "pass", "just outside it");
});

test("a pulled sheet stays open while HALF of it shows or a flick goes up, and shuts when flicked down or pulled further: the drawer's rule, upright", () => {
	const height = 500, gone = height * (1 - HALF);
	assert.equal(stays(gone, height, 0), true, "HALF still shows");
	assert.equal(stays(gone + 1, height, 0), false, "less than that");
	assert.equal(stays(20, height, 0), true, "a short pull springs back");
	assert.equal(stays(20, height, FLICK), false, "a flick downward shuts it however far it went");
	assert.equal(stays(480, height, -FLICK), true, "a flick upward keeps it however far it was");
	assert.equal(stays(100, height, FLICK - 0.01), true, "a slow release is judged by the distance");
});

test("a pull starts on the grabber or the header always, and in the content only when nothing under the finger is scrolled; never in a text box or the terminal", () => {
	const div: PullProbe = { tag: "div" }, page: PullProbe[] = [div, { tag: "section" }];
	assert.equal(mayPull(page, false), true, "content at its top");
	const scrolled: PullProbe[] = [div, { tag: "div", scrolled: true }, { tag: "section" }];
	assert.equal(mayPull(scrolled, false), false, "a scroll that has somewhere to go up is the page's, all of this touch");
	assert.equal(mayPull(scrolled, true), true, "the grabber and the header pull however far the content is scrolled");
	for (const bad of [{ tag: "textarea" }, { tag: "input" }, { tag: "select" }, { tag: "div", editable: true }, { tag: "div", sink: true }])
		for (const grip of [false, true]) assert.equal(mayPull([div, bad], grip), false, `${JSON.stringify(bad)}, grip ${grip}`);
});

test("one rule places every ADE panel above the bar, under the header at the highest, with its own scroll and no pull to refresh", () => {
	const css = readFileSync(new URL("../gui/ade.css", import.meta.url), "utf8"), rules = rulesOf(css);
	const sheet = rules.filter((r) => r.parts.some((p) => p.endsWith(".psheet.psheet"))).map((r) => r.body).join(";");
	assert.match(sheet, /inset: auto 0 var\(--ade-bar\)/);
	assert.match(sheet, /max-height: calc\(var\(--vvh, 100dvh\) - var\(--ade-top\) - var\(--ade-bar\)\)/);
	assert.match(sheet, /overscroll-behavior: contain/);
	assert.match(rules.filter((r) => r.parts.includes('html[data-mode="ade"] .psheet-veil')).map((r) => r.body).join(";"), /inset: 0 0 var\(--ade-bar\)/, "the veil leaves the bar free");
	assert.doesNotMatch(css, /\.ade-veil|\.dock \{ bottom|\.cmd-list \{ bottom/, "the copies each panel had are gone");
});

/** A page on a phone in ADE, its window and mode set by the test, and a dialog that queues its `close` event as a browser does and throws where a browser throws. */
const root = { dataset: { mode: "ade" } as Record<string, string> };
let phone = true;
Object.assign(globalThis, { matchMedia: () => ({ matches: phone, addEventListener() {}, removeEventListener() {} }), getSelection: () => null });
Object.assign(page, { documentElement: root, removeEventListener: (type: string, off: never) => void (page.on[type] = (page.on[type] ?? []).filter((on) => on !== off)) });
Object.defineProperty(El.prototype, "removeEventListener", { value(this: El, type: string, off: never) { this.handlers[type] = (this.handlers[type] ?? []).filter((on) => on !== off); } });
const queued: (() => void)[] = [];
const closes = () => { for (const run of queued.splice(0)) run(); };
class Dialog extends El {
	open = false;
	modal = false;
	constructor() { super("dialog"); }
	show() { if (this.modal) throw new Error("show on a modal dialog"); this.open = true; }
	showModal() { if (this.open) throw new Error("showModal on an open dialog"); this.open = this.modal = true; }
	close() {
		if (!this.open) return;
		this.open = this.modal = false;
		queued.push(() => {
			let stopped = false;
			const e = { type: "close", stopImmediatePropagation: () => (stopped = true) }, all = this.handlers.close ?? [];
			for (const on of [...all.filter((x) => this.first.has(x)), ...all.filter((x) => !this.first.has(x))]) if (!stopped) (this.first.has(on) && this.once(on), on(e));
		});
	}
	/** Listeners of the capture phase come first at the target. */
	first = new Set<unknown>();
	private once(on: unknown) { this.first.delete(on); this.handlers.close = this.handlers.close!.filter((x) => x !== on); }
	override addEventListener(type: string, on: (e: any) => void, how?: { capture?: boolean }) { super.addEventListener(type, on); if (how?.capture) this.first.add(on); }
}
const put = <T extends El>(el: T, ...kids: (El | string)[]): T => (el.append(...kids), page.body.append(el), el);
const heading = (words: string) => { const el = new El("h2"); el.append(words); return el; };
const real = (el: El) => el as unknown as HTMLElement;
const grabber = (el: El) => el.children.find((kid) => kid.classes.has("psheet-grab"))!;
const reset = () => { [phone, root.dataset.mode] = [true, "ade"]; delete page.body.dataset.route; for (const type of ["keydown"]) delete page.on[type]; queued.length = 0; page.body.replaceChildren(); };

test("a sheet that holds what he typed is put aside to one line by a swipe, the veil or the bar, and shut when it holds nothing", () => {
	reset();
	const el = put(new El("div"), heading("新的主 agent")), said: (string | boolean)[] = [];
	let begun = true;
	Object.assign(el, { checkVisibility: () => true });
	sheets.psheet(real(el), { shut: () => void said.push("shut"), tab: "more", holds: () => begun, aside: (folded) => void said.push(folded) });
	assert.deepEqual([...sheets.shutSheets()], ["more"]);
	assert.deepEqual(said, [true], "put aside");
	assert.equal(el.hasAttribute("data-aside"), true);
	assert.equal(grabber(el).textContent, "新的主 agent", "the line says what it is");
	assert.deepEqual([...sheets.shutSheets()], [], "a line is no open sheet");
	grabber(el).click();
	assert.deepEqual(said, [true, false], "a press on the line brings it back");
	assert.equal(el.hasAttribute("data-aside"), false);
	begun = false;
	sheets.shutSheets();
	assert.deepEqual(said, [true, false, "shut"]);
});

test("Back puts a sheet with a question or a step aside, as a swipe does; one that has gone, or is aside already, is left alone", () => {
	reset();
	const el = put(new El("section"), heading("你不在的時候")), said: boolean[] = [];
	sheets.psheet(real(el), { shut: () => assert.fail("shut"), aside: (folded) => void said.push(folded) });
	assert.equal(sheets.fold(real(el)), true);
	assert.equal(sheets.fold(real(el)), false);
	assert.deepEqual(said, [true]);
	assert.equal(sheets.fold(real(el), false), true);
	assert.equal(sheets.fold(real(new El("p"))), false);
});

test("a dialog open as a sheet becomes a modal one when the phone is turned or the mode changes, and a sheet again afterwards; nobody is told that it closed", () => {
	reset();
	const d = put(new Dialog(), heading("你不在的時候")), seen: string[] = [], said: boolean[] = [];
	d.addEventListener("close", () => void seen.push("closed"));
	const field = new El("textarea");
	d.append(field);
	sheets.psheet(real(d), { shut: () => assert.fail("shut"), aside: (folded) => void said.push(folded) });
	const beside = put(new El("main"));
	const holding = () => (beside as unknown as { inert?: boolean }).inert === true;
	sheets.raise(d as unknown as HTMLDialogElement);
	assert.deepEqual([d.open, d.modal, holding()], [true, false, true]);
	field.focus();
	phone = false;
	sheets.refit();
	closes();
	assert.deepEqual([d.open, d.modal, holding()], [true, true, false], "turned: modal, in sight");
	assert.equal(page.focused, field, "he goes on typing");
	phone = true;
	sheets.refit();
	closes();
	assert.deepEqual([d.open, d.modal, holding(), said.at(-1)], [true, false, true, false], "turned back: a sheet, which takes its step of Back");
	sheets.fold(real(d));
	assert.equal(holding(), false, "aside, the page is free");
	page.body.dataset.route = "settings";
	sheets.refit();
	closes();
	assert.deepEqual([d.modal, d.hasAttribute("data-aside")], [false, true], "the settings page of a phone leaves the line for when he is back");
	delete page.body.dataset.route;
	root.dataset.mode = "dashboard";
	sheets.refit();
	closes();
	assert.deepEqual([d.modal, d.hasAttribute("data-aside"), holding()], [true, false, false], "in another mode it is whole, and modal");
	sheets.raise(d as unknown as HTMLDialogElement); // a new report while it is open: no throw
	assert.deepEqual(seen, [], "never recorded as seen");
	d.close();
	closes();
	assert.deepEqual(seen, ["closed"], "his own close is told");
});

test("a panel put aside is a line again when the phone is turned back, and another dialog that is open keeps the page behind it still", () => {
	reset();
	const panel = put(new Dialog(), heading("你不在的時候")), roster = put(new Dialog(), heading("排隊清冊")), beside = put(new El("main")) as El & { inert?: boolean };
	sheets.psheet(real(panel), { shut: () => assert.fail("shut"), aside: () => {} });
	sheets.psheet(real(roster), { shut: () => assert.fail("shut") });
	sheets.raise(panel as unknown as HTMLDialogElement);
	sheets.fold(real(panel));
	sheets.raise(roster as unknown as HTMLDialogElement);
	for (const wide of [true, false]) {
		phone = !wide;
		sheets.refit();
		closes();
	}
	assert.deepEqual([panel.hasAttribute("data-aside"), panel.open, roster.open, roster.modal], [true, true, true, false]);
	assert.equal(beside.inert, true, "the roster holds the page");
	roster.close();
	assert.equal(beside.inert, false);
});

test("nothing folds where there is no line: the settings page, a wide window, another mode", () => {
	reset();
	const el = put(new El("section"), heading("你不在的時候"));
	sheets.psheet(real(el), { shut: () => {}, aside: () => assert.fail("folded") });
	page.body.dataset.route = "settings";
	assert.equal(sheets.fold(real(el)), false);
	delete page.body.dataset.route;
	phone = false;
	assert.equal(sheets.fold(real(el)), false);
	[phone, root.dataset.mode] = [true, "dashboard"];
	assert.equal(sheets.fold(real(el)), false);
	assert.equal(el.hasAttribute("data-aside"), false);
});

test("a dialog waits with its change until an input method has ended its composition", async () => {
	reset();
	const d = put(new Dialog()), field = new El("textarea");
	d.append(field);
	sheets.raise(d as unknown as HTMLDialogElement);
	const tell = (type: string) => { for (const on of page.on[type] ?? []) (on as (e: unknown) => void)({ type, target: field }); };
	assert.ok(page.on.compositionstart, "it listens");
	tell("compositionstart");
	phone = false;
	sheets.refit();
	assert.equal(d.modal, false, "not under the composition");
	tell("compositionend");
	await Promise.resolve();
	assert.equal(d.modal, true);
	phone = true;
	sheets.refit();
	closes();
	tell("compositionstart");
	d.replaceChildren();
	phone = false;
	sheets.refit();
	assert.equal(d.modal, true, "a box that left the page mid-word never says its composition ended");
});

test("Escape shuts a raised dialog, but not the one that ends an input method's composition", () => {
	reset();
	const d = put(new Dialog());
	sheets.raise(d as unknown as HTMLDialogElement);
	Object.assign(page, { querySelector: () => null });
	const press = (extra: object) => { for (const on of page.on.keydown ?? []) (on as (e: unknown) => void)({ key: "Escape", preventDefault() {}, ...extra }); };
	press({ isComposing: true });
	press({ keyCode: 229 });
	assert.equal(d.open, true);
	press({});
	assert.equal(d.open, false);
	Object.assign(page, { querySelector: (selector: string) => page.body.querySelector(selector) });
});

test("a sheet swiped away shuts once: what closed it while it slid out is not answered by a second press", async () => {
	reset();
	const el = put(new El("aside"));
	let open = true, presses = 0;
	el.offsetHeight = 400;
	sheets.psheet(real(el), { shut: () => void (presses++, (open = !open)), open: () => open });
	const at = (y: number, stamp: number) => ({ touches: [{ clientX: 100, clientY: y }], timeStamp: stamp, cancelable: true, type: "", preventDefault() {}, composedPath: () => [Object.assign(grabber(el), { nodeType: 1, localName: "button" }), Object.assign(el, { nodeType: 1, localName: "aside" })] });
	const send = (type: string, e: object) => { for (const on of el.handlers[type] ?? []) on({ ...e, type }); };
	const matches = El.prototype.matches;
	El.prototype.matches = function (selector: string) { return selector.includes(".psheet-grab,") ? this.classes.has("psheet-grab") : matches.call(this, selector); };
	try {
		for (const early of [true, false]) {
			[open, presses] = [true, 0];
			send("touchstart", at(0, 0));
			send("touchmove", at(200, 20));
			send("touchmove", at(390, 40));
			send("touchend", at(390, 41));
			if (early) open = false; // Back, before it has slid out
			await new Promise((r) => setTimeout(r, 260));
			assert.deepEqual([open, presses], [false, early ? 0 : 1]);
			await new Promise((r) => setTimeout(r, 260));
		}
	} finally { El.prototype.matches = matches; }
});

test("lines put aside stand one under the other, and every sheet begins below them", () => {
	const rules = rulesOf(readFileSync(new URL("../gui/ade.css", import.meta.url), "utf8"));
	const top = rules.map((r) => r.body).filter((b) => b.includes("--ade-top:")).join(";");
	const kinds = [".auto-back", ".tcard", ".tiles", ".dialog"];
	const rows = kinds.map((kind) => rules.find((r) => r.selector.includes(`${kind}[data-aside]`) && /--aside-\d: 44px/.test(r.body)));
	assert.ok(rows.every(Boolean), "each kind that can be put aside gives a line's room while it is");
	assert.equal(new Set(rows.map((r) => /--aside-\d/.exec(r!.body)![0])).size, kinds.length, "a room of its own");
	for (const r of rows) assert.ok(top.includes(/--aside-\d/.exec(r!.body)![0]), "all of it is above the sheets");
	for (const under of [".banner", '.ade-state[data-say="late"]', "#session-view > .lost"]) assert.ok(rules.some((r) => r.parts.some((p) => p.endsWith(under)) && /top: [^;]*--ade-top/.test(r.body)), `${under} stands below them`);
	const over = rules.find((r) => r.parts.some((p) => /\.shell:not\(\[data-tools\]\) > \.banner$/.test(p)))?.body ?? "";
	assert.ok(Number(/z-index: (\d+)/.exec(over)?.[1]) > 15, "a phone's conversation, at 15 in style.css, does not cover the banner");
	assert.match(over, /background: color-mix\(in srgb, var\(--idle\) 16%, var\(--bg\)\)/, "and nothing shows through it");
	const low = rules.find((r) => /\.term-root:not\(\[hidden\]\)[^]*\.ade-plain:not\(\[hidden\]\)[^]*\) \.banner$/.test(r.selector))?.body ?? "";
	assert.match(low, /margin-top: 44px/, "over a terminal it leaves the row that tells the terminal's state in sight");
	assert.match(rows[2]!.selector, /:not\(:has\(\.shell\[data-tools\]\)\)/, "the toolbox hides the tiles' line, so it keeps no room for it");
	const moved = rules.find((r) => /margin-top: calc\(var\(--ade-top\) - var\(--ade-from\)\)/.test(r.body))!.selector;
	for (const under of [".chat-root", ".term-root", ".ade-shell", ".tb-mid", ".tb-read"]) assert.ok(moved.includes(under), `${under} begins below them`);
	const sheet = rules.filter((r) => r.parts.some((p) => /\.psheet\.psheet(:is\(.*\))?$/.test(p))).map((r) => r.body).join(";");
	assert.match(sheet, /max-height: calc\([^;]*--ade-top/);
	assert.match(sheet, /;\s*height: calc\([^;]*--ade-top|^ ?height: calc\([^;]*--ade-top/);
});

test("the build's scope leaves a mode button inside a list alone", () => {
	assert.equal(shortened(':is(.x, [data-mode="ade"]) .y, [data-mode="ade"] .z'), ':is(.x, [data-mode="ade"]) .y, .A .z');
});

test("the pane of paused work is one of them: as high as the room between the header and the bar, its list scrolling inside", () => {
	const rules = rulesOf(readFileSync(new URL("../gui/paused.css", import.meta.url), "utf8"));
	const sheet = rules.find((r) => r.selector.endsWith(".pz.psheet.psheet"))!.body;
	assert.match(sheet, /height: calc\(var\(--vvh, 100dvh\) - var\(--ade-top\) - var\(--ade-bar\)\)/);
	assert.match(sheet, /overflow: hidden/);
	// ADE's sheet keeps its children at their height (`.ade-sheet > *`): the scrolling parts have to be named as exactly.
	const scroll = rules.filter((r) => /^html\[data-mode="ade"\] \.pz > :is\(\.pz-list, \.pz-read\)$/.test(r.selector));
	assert.equal(scroll.length, 2, "wide and phone");
	for (const r of scroll) assert.match(r.body, /flex: 1 1 0;.*overflow-y: auto/);
});
