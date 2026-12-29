import { RULES } from "./faces.ts";
// Infinite motion (spinning rings, pings, the link's blink) keeps the page producing frames for as long as one runs, which is what drains a
// phone left open. The page calms after CALM_MS without input: `data-calm` on <html> (style.css) swaps each such animation for a still sign of
// the same state, and any input restores the motion. Under prefers-reduced-motion there is no such motion to calm, and the page is left as it is. The Geek
// view (view.ts) has none either: its stylesheet keeps the still signs always, so while `data-view` is "geek" (the `calm` rule of faces.ts) no timer runs and `data-calm` is never set, but in ADE, where a mark turns in Quiet too;
// the first input after a return to Standard starts the clock again.
// An IntersectionObserver would let an element off the screen rest too, but while one watches anything a running animation makes the main thread
// produce a frame every vsync (measured), so the page uses none for that: off the screen the compositor's animation costs next to nothing.

const CALM_MS = 30_000, INPUT = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart", "click"]; // not `scroll`: the log scrolls itself as entries arrive

export function mountCalm(root = document.documentElement) {
	if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
	let last = Date.now(), timer: ReturnType<typeof setTimeout> | undefined;
	const still = () => RULES[root.dataset.view as keyof typeof RULES]?.calm === false && root.dataset.mode !== "ade";
	const doze = () => {
		const left = last + CALM_MS - Date.now();
		if (left > 0) timer = setTimeout(doze, left);
		else ((timer = undefined), still() || root.toggleAttribute("data-calm", true));
	};
	const wake = () => {
		last = Date.now();
		if (timer !== undefined) return;
		root.toggleAttribute("data-calm", false);
		if (!still()) timer = setTimeout(doze, CALM_MS);
	};
	for (const type of INPUT) addEventListener(type, wake, { capture: type !== "click", passive: true }); // a click is heard last, after a press on the switch has changed the mode
	document.addEventListener("visibilitychange", () => document.hidden || wake());
	wake();
}
