import type { ModeName } from "../src/views.ts";
import { m } from "./sentences.ts";

// The page's modes (`MODES`, src/views.ts) as one control (`#mode-switch`, first in the header): ADE, the agents beside one conversation, Dashboard, the whole page, and Zen (boss, 2026-12-24: 「就當成一般的模式切換」). A mode is one button of the group with its `data-mode`, so another mode is another
// button and its glyph. It is the same element in every mode: Zen hides the rest of the header around it (style.css), so it stays on the same pixels.
// What is lit is `data-mode` on <html>, which boot.js sets for the first frame; `aria-pressed` says the same to a reader. On the settings page a device in Zen still has Zen lit: the page only sets it aside (viewface.ts).

const DWELL_MS = 400; // the second of two quick presses (Zen's cards hold off as long: zen.ts)

export interface ModeDeps {
	root: Pick<HTMLElement, "dataset" | "classList">;
	/** The page's mode (mode.ts). */
	now(): ModeName;
	pick(name: ModeName): void;
	/** The live region that tells a reader the new mode (`#mode-said`, outside what Zen hides). */
	said: Pick<HTMLElement, "textContent">;
}

export function mountModes(group: HTMLElement, d: ModeDeps) {
	const buttons = [...group.querySelectorAll<HTMLButtonElement>("button")];
	let told: ModeName | undefined;
	const sync = () => {
		const now = d.now(), on = buttons.find((b) => b.dataset.mode === now);
		d.root.dataset.mode = now;
		d.root.classList.toggle("ade", now === "ade"); // what the built sheets of ADE ask for (scripts/ade-scope.ts)
		for (const b of buttons) b.setAttribute("aria-pressed", String(b === on));
		if (told && told !== now) d.said.textContent = m.mode_now({ mode: on?.textContent.trim() || now }); // the mode a page opens in is no news
		told = now;
	};
	// An Enter held on a button goes on repeating where the focus lands, a card's or a dialog's button, and so does the second of two quick presses: only a fresh press acts there.
	let held = false, until = -Infinity;
	document.addEventListener("keydown", (e) => {
		const again = !e.repeat && e.timeStamp < until && (e.key === "Enter" || e.key === " ");
		if (again || (e.repeat && held)) (e.preventDefault(), e.stopPropagation());
		else if (!e.repeat) held = e.key === "Enter" && group.contains(e.target as Node | null);
	}, true);
	// The text box he was typing in when he pressed the switch has the focus again when its mode is back: a composer beside an open dialog, say. A card and a dialog keep the place in them themselves (kept.ts).
	const boxes = new Map<ModeName, HTMLElement | undefined>();
	let from: Element | null = null;
	const came = (at: EventTarget | null) => void (group.contains(at as Node | null) || (from = at as Element | null));
	group.addEventListener("pointerdown", () => came(document.activeElement), true); // Safari does not focus the button, so no focusin tells
	group.addEventListener("focusin", (e) => came(e.relatedTarget));
	// The button lets go of the focus: Enter and Space are keys of the mode it opened (Zen's next card, the next alert), and would press the button again.
	for (const b of buttons) b.addEventListener("click", (e) => {
		if (e.detail === 0) until = e.timeStamp + DWELL_MS; // pressed by a key
		boxes.set(d.now(), from?.matches("textarea, input") ? (from as HTMLElement) : undefined);
		b.blur();
		d.pick(b.dataset.mode as ModeName);
		const box = boxes.get(d.now());
		if (box?.isConnected) box.focus({ preventScroll: true });
	});
	sync();
	return { /** The mode may have moved (the palette, a session opened from Zen): light the one that is on. */ sync };
}
