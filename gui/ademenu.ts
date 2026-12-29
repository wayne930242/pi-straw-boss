import { narrow, onNarrow } from "./adelimits.ts";
import { phoneSheet } from "./backstack.ts";
import { h } from "./dom.ts";
import { step } from "./menu.ts";
import { psheet } from "./psheet.ts";
import { SLOP } from "./swipe.ts";

// The menu on a row of a list (docs/specs/2026-12-24-ade.md §4), by right click, long press or the keyboard's menu key: a small one at the pointer, on a phone the shared sheet (psheet.ts). The list says what a row offers; ADE's list alone uses it now.

export const HOLD = 500;
/** A long press, apart from the DOM. `fire` says whether it took the press. */
export function holding(fire: () => boolean) {
	let t: { x: number; y: number; timer: ReturnType<typeof setTimeout>; fired?: boolean } | undefined;
	const cancel = () => void (t && !t.fired && (clearTimeout(t.timer), (t = undefined)));
	return {
		/** A scroll, or anything else that calls it off before it fires. */
		cancel,
		down(x: number, y: number, fingers: number) {
			if (fingers !== 1) return cancel();
			clearTimeout(t?.timer);
			t = { x, y, timer: setTimeout(() => (t!.fired = fire()), HOLD) };
		},
		/** True once it has fired: the finger is the menu's, and nothing else is to move by it. */
		move(x: number, y: number, fingers: number): boolean {
			if (t && !t.fired && (fingers !== 1 || Math.max(Math.abs(x - t.x), Math.abs(y - t.y)) > SLOP)) cancel();
			return Boolean(t?.fired);
		},
		/** True when its lifting must press nothing. */
		up(): boolean {
			const fired = Boolean(t?.fired);
			clearTimeout(t?.timer);
			t = undefined;
			return fired;
		},
		pressing: () => Boolean(t),
	};
}

export interface Act { say: string; press(): void; /** What quit.ts reads off the button, which it acts on. */ data?: Record<string, string | undefined>; danger?: boolean }
export interface Offer { name: string; state?: string; acts: Act[] }

/** `rows`: the selector of a row in `root`. `offer`: what it can do, nothing for the browser's own menu. `closed` runs after it shuts. */
export function rowMenu(root: HTMLElement, rows: string, offer: (row: HTMLElement) => Offer | undefined, closed: () => void) {
	const title = h("h2", null), state = h("small", null), list = h("div", { class: "ade-acts", role: "menu" }), box = h("section", { class: "ade-pop" }, h("header", null, title, state), list);
	box.hidden = true;
	let on: HTMLElement | undefined, back: HTMLElement | null = null, wide = 0, high = 0;
	const sheeted = phoneSheet(() => close()), sheet = () => box.classList.contains("ade-sheet");
	function close() {
		const row = on;
		if (!row) return;
		on = undefined;
		const inside = box.contains(document.activeElement);
		box.hidden = true;
		sheeted(false);
		row.removeAttribute("data-menu");
		if (inside) back?.focus({ preventScroll: true });
		closed();
	}
	/** `x`, `y`: the pointer; without them it opens at the row. */
	function open(row: HTMLElement, x?: number, y?: number): boolean {
		const o = offer(row);
		if (!o?.acts.length) return false;
		close();
		const phone = narrow();
		[wide, high] = [globalThis.innerWidth, globalThis.innerHeight];
		back = document.activeElement as HTMLElement | null;
		title.textContent = o.name;
		state.textContent = o.state ?? "";
		list.setAttribute("aria-label", o.name);
		list.replaceChildren(...o.acts.flatMap((a) => {
			const b = h("button", { type: "button", class: a.danger ? "ade-item ade-danger" : "ade-item", role: "menuitem", tabindex: "-1" }, a.say);
			Object.assign(b.dataset, a.data);
			b.onclick = () => (close(), a.press());
			return a.danger ? [h("hr", null), b] : [b];
		}));
		if (!box.isConnected) document.body.append(box);
		box.classList.toggle("ade-sheet", phone);
		phone ? box.setAttribute("role", "dialog") : box.removeAttribute("role");
		box.setAttribute("aria-label", o.name);
		psheet(box, { shut: close, tab: "list", over: true, open: () => !box.hidden });
		(on = row).setAttribute("data-menu", "");
		box.hidden = false;
		sheeted(true);
		const at = x === undefined ? row.getBoundingClientRect() : undefined, px = x ?? at!.left + 24, py = y ?? at!.bottom;
		box.style.left = phone ? "" : `${Math.max(8, Math.min(px, globalThis.innerWidth - box.offsetWidth - 8))}px`;
		box.style.top = phone ? "" : `${py + box.offsetHeight > globalThis.innerHeight - 8 ? Math.max(8, py - box.offsetHeight) : py}px`;
		list.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
		return true;
	}

	let at: { row: HTMLElement; x: number; y: number } | undefined;
	const hold = holding(() => {
		const took = open(at!.row, at!.x, at!.y);
		if (took) navigator.vibrate?.(10);
		return took;
	});
	// On the whole page: a second finger may come down outside the list. The rest is heard on what the finger went down on, which gets it even if a redraw takes it off the page.
	document.addEventListener("touchstart", (e) => {
		const touch = (e as TouchEvent).touches, target = e.target as HTMLElement, row = root.contains(target) ? target.closest<HTMLElement>(rows) : null;
		if (touch.length !== 1) return void hold.cancel();
		if (!row) return;
		at = { row, x: touch[0]!.clientX, y: touch[0]!.clientY };
		hold.down(at.x, at.y, 1);
		const move = (m: TouchEvent) => {
			const p = m.touches[0]!;
			if (hold.move(p.clientX, p.clientY, m.touches.length)) (m.preventDefault(), m.stopPropagation()); // neither a scroll nor the sheet's pull
		};
		const end = (u: TouchEvent) => {
			target.removeEventListener("touchmove", move);
			target.removeEventListener("touchend", end);
			target.removeEventListener("touchcancel", end);
			if (hold.up() && u.cancelable) u.preventDefault(); // no click comes of it, on the row or on what came up under the finger
		};
		target.addEventListener("touchmove", move, { passive: false });
		target.addEventListener("touchend", end);
		target.addEventListener("touchcancel", end);
	}, { capture: true, passive: true });
	root.addEventListener("scroll", () => hold.cancel(), true);
	root.addEventListener("contextmenu", (e) => {
		if (hold.pressing()) return void e.preventDefault(); // the browser's own long press, where it has one: ours does it
		const row = (e.target as HTMLElement).closest<HTMLElement>(rows);
		if (row && !(e.shiftKey && e.button === 2) && open(row, e.clientX, e.clientY)) e.preventDefault();
	});
	root.addEventListener("keydown", (e) => {
		const row = (e.target as HTMLElement).closest<HTMLElement>(rows);
		if (row && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) && open(row)) e.preventDefault();
	});
	box.addEventListener("contextmenu", (e) => e.preventDefault());
	box.addEventListener("keydown", (e) => {
		if (e.key === "Tab") return close(); // the focus goes back to the row, and Tab goes on from there
		const items = [...list.querySelectorAll<HTMLElement>("button")], next = step(items, items.indexOf(document.activeElement as HTMLElement), e.key);
		if (next) (e.preventDefault(), next.focus());
	});
	// Before the list's drawer, which Escape would shut too (drawer.ts). A phone's sheet is shut by its veil; a small menu by a press or a wheel elsewhere.
	globalThis.addEventListener?.("keydown", (event) => {
		const e = event as KeyboardEvent;
		if (on && e.key === "Escape" && !e.isComposing && e.keyCode !== 229) (e.preventDefault(), e.stopPropagation(), close()); // an input method's own Escape is its own
	}, true);
	const away = (e: Event) => void (on && !sheet() && !box.contains(e.target as Node) && close());
	document.addEventListener("pointerdown", away, true);
	document.addEventListener("wheel", away, true);
	globalThis.addEventListener?.("resize", () => sheet() || (globalThis.innerWidth === wide && globalThis.innerHeight >= high) || close()); // a touch keyboard that goes, as the menu takes the focus, leaves it be
	onNarrow(close);
	return { row: () => on, close };
}
