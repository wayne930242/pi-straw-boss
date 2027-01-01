import { inAde, narrow, onSettings } from "./adelimits.ts";
import { h } from "./dom.ts";
import { m } from "./sentences.ts";
import { type Intent, type Probe, RATIO, SLOP, settles } from "./swipe.ts";

// ADE's one phone sheet (docs/specs/2026-12-24-ade.md §4): every panel comes up from the bar and never covers it, wears one grabber over one veil, and goes with a swipe down. ade.css places it (`.psheet`), for a phone in ADE alone; a panel keeps
// its content and header. A panel says how it shuts, which is what its × does, and one that holds a question, a step or words he typed is put aside instead, by the swipe, the veil, the bar and Back alike: folded to one line, neither answered nor dismissed. The full-screen picture (lightbox.ts) takes the swipe alone.

/** What a touch's movement so far decides: a pull once it goes down, mostly vertically. */
export function pulls(dx: number, dy: number): Intent {
	if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP) return "wait";
	return dy >= RATIO * Math.abs(dx) ? "drag" : "pass";
}
/** Whether a sheet of `height` pulled `y` down, moving `v` px/ms downward, stays open: the drawer's rule (swipe.ts), upright. */
export const stays = (y: number, height: number, v: number) => settles(height - y, height, -v);
export type PullProbe = Probe & { scrolled?: boolean };
/** Whether a touch beginning in `chain` (the target first) may pull: never from a text box or the terminal; from the grabber or header (`grip`) always, else only while nothing under the finger is scrolled. */
export const mayPull = (chain: PullProbe[], grip: boolean) => !chain.some((p) => p.editable || p.sink || ["input", "textarea", "select"].includes(p.tag) || (!grip && p.scrolled));
const probe = (el: Element): PullProbe => ({ tag: el.localName, editable: (el as HTMLElement).isContentEditable, sink: el.matches(".term-tile, .term-sink"), scrolled: el.scrollTop > 0.5 });
const GRIP = ".psheet-grab, .psheet > header, .psheet > * > header, .psheet > :is(h2, .roster-bar, .yard-bar), .dossier-in > .tag";
/** The settings page has no bar, and no sheet over it. */
const phoneAde = () => inAde() && narrow() && !onSettings();

export interface Pull {
	shut(): void;
	/** Whether a touch is taken now. */
	on?(): boolean;
	/** What follows the finger, when it is not the sheet itself. */
	moves?: HTMLElement;
	/** How far it is pulled, 0 to 1. */
	part?(part: number): void;
}

/** A swipe down on `el` shuts it. */
export function pullable(el: HTMLElement, { shut, on = phoneAde, moves = el, part }: Pull) {
	let t: { x: number; y: number; last: number; at: number; v: number; down: number; drag?: boolean } | undefined;
	const rest = () => {
		moves.style.translate = moves.style.transition = "";
		part?.(0);
	};
	/** Settles to `to`; reduced motion stills it (style.css). */
	const glide = (to: string, then: () => void) => {
		moves.style.transition = "translate 0.2s ease-out";
		moves.style.translate = to;
		setTimeout(() => ((moves.style.transition = ""), then()), 200);
	};
	const end = (e: TouchEvent) => {
		const d = t;
		t = undefined;
		if (!d?.drag) return;
		if (e.cancelable) e.preventDefault(); // no click comes of a swipe
		if (e.type !== "touchend" || stays(d.down, el.offsetHeight, d.v)) return (part?.(0), glide("", () => {}));
		if (moves !== el) return (shut(), rest()); // the picture goes at once, with its ground
		glide("0 100%", () => (shut(), setTimeout(rest, 250))); // the list slides out on its own measure (drawer.ts), and must not come back into sight meanwhile
	};
	el.addEventListener("touchstart", (e) => {
		if (t?.drag) rest(); // a second finger
		t = undefined;
		// Pinched in, one finger pans the page, which is the browser's.
		if (e.touches.length !== 1 || !on() || (globalThis.visualViewport?.scale ?? 1) > 1.01 || getSelection()?.toString()) return;
		const path = e.composedPath(), chain = path.slice(0, path.indexOf(el) + 1).filter((x): x is Element => (x as Node).nodeType === 1);
		if (!mayPull(chain.map(probe), chain.some((x) => x.matches(GRIP)))) return;
		const p = e.touches[0]!;
		t = { x: p.clientX, y: p.clientY, last: p.clientY, at: e.timeStamp, v: 0, down: 0 };
	}, { passive: true });
	el.addEventListener("touchmove", (e) => {
		if (!t) return;
		const p = e.touches[0]!, dx = p.clientX - t.x, dy = p.clientY - t.y;
		if (e.touches.length > 1 || (!t.drag && (!e.cancelable || getSelection()?.toString()))) return void (rest(), (t = undefined)); // the page scrolls already, or he selects
		if (!t.drag) {
			const read = pulls(dx, dy);
			if (read === "pass") return void (t = undefined);
			if (dy > 2 && dy >= Math.abs(dx)) e.preventDefault(); // downward with nothing above: no scroll to cancel, and the browser's pull to refresh must not begin
			if (read === "wait") return;
			t.drag = true;
			moves.style.transition = "none";
		}
		e.preventDefault();
		t.v = (p.clientY - t.last) / Math.max(1, e.timeStamp - t.at);
		[t.last, t.at, t.down] = [p.clientY, e.timeStamp, Math.max(0, dy)];
		moves.style.translate = `0 ${t.down}px`;
		part?.(Math.min(1, t.down / el.offsetHeight));
	}, { passive: false });
	el.addEventListener("touchend", end);
	el.addEventListener("touchcancel", end);
}

export interface Sheet {
	/** What its × does. */
	shut(): void;
	/** The bar's button it belongs to. */
	tab?: "list" | "paused" | "more";
	/** It lies over another sheet: a press on its veil shuts it alone. */
	over?: boolean;
	/** Whether it is on the screen, when its box does not say so. */
	open?(): boolean;
	/** It holds a question or a step: swiped away it is folded to a line instead of shut; told when that changes. */
	aside?(folded: boolean): void;
	/** Whether it holds something now, for one that does not always: else it shuts. */
	holds?(): boolean;
}
const sheets = new WeakMap<Element, Sheet & { grab: HTMLElement; veil: HTMLElement }>();
/** The name a sheet has where it can be put aside. */
const nameOf = (el: Element) => el.querySelector("h2, h3, .active b")?.textContent ?? "";
/** Folds a sheet to its line, or brings it back; false when it holds nothing, stands so already, or there is no line to fold to (another mode, a wide window, the settings page). */
export function fold(el: HTMLElement, folded = true): boolean {
	const s = sheets.get(el), name = nameOf(el);
	if (!s?.aside || folded === el.hasAttribute("data-aside") || (folded && (!phoneAde() || s.holds?.() === false))) return false;
	el.toggleAttribute("data-aside", folded);
	s.grab.textContent = folded ? name : "";
	s.grab.setAttribute("aria-label", folded ? m.ade_unfold({ name }) : m.ade_fold({ name }));
	if (raised.get(el)?.sheet) holdFocus(el as HTMLDialogElement, !folded);
	s.aside(folded);
	return true;
}
const shown = (el: HTMLElement) => !el.hasAttribute("data-aside") && (sheets.get(el)!.open?.() ?? (!el.hidden && (el.checkVisibility?.({ checkVisibilityCSS: true }) ?? Boolean(el.getClientRects?.().length))));
const openSheets = () => [...document.querySelectorAll<HTMLElement>(".psheet")].filter((el) => sheets.has(el) && shown(el));
/** Shuts what is open, and says which of the bar's buttons it was under. */
export function shutSheets(list = openSheets()) {
	const tabs = new Set(list.map((el) => sheets.get(el)!.tab));
	for (const el of list) sheets.get(el)!.shut();
	return tabs;
}

/**
 * A sheet's veil, clear of the bar (ade.css shows it while the sheet before it is open). It stands beside its sheet, so that the two are in one stacking context: the commands lie inside the conversation's.
 * A press shuts what was on top when it began: a notice over 更多 goes first.
 */
function veilFor(el: HTMLElement) {
	let under: HTMLElement[] = [];
	const veil = h("div", { class: "psheet-veil", hidden: "" });
	veil.addEventListener("pointerdown", () => (under = openSheets()));
	veil.addEventListener("click", () => {
		const over = under.filter((x) => x.hasAttribute("popover") || sheets.get(x)!.over);
		shutSheets(over.length ? over : under);
	});
	// A panel is made a sheet as it is built, before or after it is on the page.
	queueMicrotask(() => el.after?.(veil));
	return veil;
}
/** Makes `el` a phone sheet of ADE's: the grabber, the swipe down and its place under its veil. A second call only puts back what a redraw took from its place. */
export function psheet(el: HTMLElement, o: Sheet) {
	const known = sheets.get(el);
	if (known) {
		if (known.grab.parentElement !== el) el.prepend(known.grab);
		if (known.veil.previousSibling !== el) el.after?.(known.veil);
		return;
	}
	const grab = h("button", { type: "button", class: "psheet-grab", hidden: "", "aria-label": m.close() });
	const shut = () => void (fold(el) || (o.aside && !o.holds) || o.shut());
	grab.onclick = () => {
		if (!el.hasAttribute("data-aside")) return shut();
		shutSheets(); // one sheet at a time
		fold(el, false);
	};
	if (o.aside && !o.holds) grab.setAttribute("aria-label", m.ade_fold({ name: nameOf(el) }));
	el.classList.toggle("psheet", true);
	el.prepend(grab);
	sheets.set(el, { ...o, shut, grab, veil: veilFor(el) });
	pullable(el, { shut: () => shown(el) && shut(), on: () => phoneAde() && !el.hasAttribute("data-aside") }); // it slid out for a moment, in which Back or the page may have shut it
}

// A modal dialog lies in the top layer, where the bar cannot be pressed. On a phone in ADE it is opened as a plain one, and the focus is kept inside it and the bar: all else on the page is inert.
const holds = new Map<HTMLDialogElement, () => void>();
function holdFocus(d: HTMLDialogElement, on: boolean) {
	holds.get(d)?.();
	holds.delete(d);
	if (!on) return [...holds.keys()].forEach((under) => holdFocus(under, true)); // what this one held is the one's under it again
	const held: HTMLElement[] = [], bar = document.querySelector(".ade-bar");
	const hold = (parent: Element) => {
		for (const kid of parent.children as unknown as HTMLElement[]) {
			if (kid === (d as HTMLElement) || kid.matches(".ade-bar, .psheet-veil, dialog")) continue;
			if (bar && kid.contains(bar)) hold(kid);
			else if (!kid.inert) ((kid.inert = true), held.push(kid));
		}
	};
	const escape = (e: KeyboardEvent) => e.key === "Escape" && !e.isComposing && e.keyCode !== 229 && !document.querySelector("dialog:modal, [popover]:popover-open") && (e.preventDefault(), d.close()); // an input method's Escape is its own, and a question over it closes first
	hold(document.body);
	document.addEventListener("keydown", escape, true);
	holds.set(d, () => {
		for (const kid of held) kid.inert = false;
		document.removeEventListener("keydown", escape, true);
	});
}
/** The dialogs opened here, each with whether it stands as a sheet, and whether it was put aside when it last did. */
const raised = new Map<Element, { sheet: boolean; aside?: boolean }>();
/** Where an input method is at work: a dialog closed under it would end the composition. A box taken off the page mid-word never says that it ended. */
let composing: Node | undefined, late = false;
const compose = (e: Event) => {
	composing = e.type === "compositionstart" ? (e.target as Node) : undefined;
	if (!composing && late) queueMicrotask(refit);
};
/** `showModal`, or its stand-in above. */
export function raise(d: HTMLDialogElement) {
	if (d.open) return;
	const sheet = phoneAde();
	if (!raised.size) for (const type of ["compositionstart", "compositionend"]) document.addEventListener(type, compose); // the same listener again is none
	raised.set(d, { sheet });
	if (!sheet) return void d.showModal?.();
	const close = d.close;
	d.close = () => {
		d.close = close;
		holdFocus(d, false); // before the close event, whose listeners give the focus back
		close.call(d);
	};
	d.show();
	holdFocus(d, true);
}
/** The phone was turned, or the mode changed: an open dialog becomes a modal one, or a sheet again, with what he typed, and nobody hears that it closed. A line put aside is one again when he is back, and waits for him while he is on the phone's settings page. */
export function refit() {
	if ((late = Boolean(composing?.isConnected))) return;
	for (const [el, was] of [...raised]) {
		const d = el as HTMLDialogElement;
		if (!d.open) raised.delete(d);
		else if (was.sheet ? !(inAde() && narrow()) : phoneAde()) {
			const at = document.activeElement as HTMLElement | null, mine = d.contains(at), aside = was.sheet ? fold(d, false) : was.aside;
			d.addEventListener("close", (e) => e.stopImmediatePropagation(), { once: true, capture: true });
			d.close();
			raise(d);
			raised.get(d)!.aside = aside;
			if (mine) at!.focus();
			if (!was.sheet && !(aside && !mine && fold(d))) sheets.get(d)?.aside?.(false); // a sheet takes its step of Back
		}
	}
}
