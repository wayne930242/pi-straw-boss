// What a card or a dialog holds while the page shows another mode, and while a new build waits to be loaded: the control he was in, and whether something he began would be lost.

/** Remembers the control he was last in within `el`; the call gives it the focus again, and is false when it is gone, off, or not drawn. */
export function placeIn(el: HTMLElement): () => boolean {
	let last: HTMLElement | undefined;
	const at = (e: Event) => void (last = (e.target as HTMLElement).closest<HTMLElement>("button, a, input, textarea") ?? last);
	el.addEventListener("focusin", at);
	el.addEventListener("click", at, true); // Safari does not focus a button it was clicked on; in the capture phase, so a focus the click itself moves comes after it
	return () => Boolean(last && el.contains(last) && take(last));
}
/** Gives a control the focus; false when it is off or a browser does not focus it (not drawn). */
export const take = (el: HTMLElement | undefined): boolean => Boolean(el && !(el as HTMLButtonElement).disabled && (el.focus(), document.activeElement === el));

/** What holds no answer begun: the composer keeps its draft in the tab's storage, a terminal takes its keys as they come, this device's settings and a member's trust act at once, and a wait card that ended takes no answer. */
const NONE = '.composer, .term-sink, #set-device, .link-trust, .wait-card[data-phase="ended"]';
const changed: Set<HTMLInputElement>[] = [];
/** What was typed in `el` has been used (sent, or he answered another way), though it stays in its fields: it holds nothing until he types again. */
export const used = (el: HTMLElement) => changed.forEach((fields) => fields.forEach((f) => el.contains(f) && fields.delete(f)));
/** Whether `el`, or a part of it, holds an answer begun that a reload would lose: a picked option, or a field he changed (a form's in a log too, inside its shadow root). What is off was answered or is over. */
export function begunIn(el: HTMLElement): (part?: HTMLElement) => boolean {
	const fields = new Set<HTMLInputElement>();
	changed.push(fields);
	el.addEventListener("input", (e) => void fields.add((e.composedPath?.()[0] ?? e.target) as HTMLInputElement));
	return (part = el) => {
		for (const f of fields) if (!f.isConnected) fields.delete(f);
		return [...fields].some((f) => (part === el || part.contains(f)) && !f.disabled && !f.closest(NONE) && (/^(checkbox|radio)$/.test(f.type) ? f.checked !== f.defaultChecked : f.value.trim() !== "")) || [...part.querySelectorAll<HTMLButtonElement>('.ask-opt[aria-checked="true"]')].some((b) => !b.disabled && !b.closest(NONE));
	};
}
/** The same for all of Dashboard: the dialogs, the views and tiles of the stage, the Link notices, and the return panel, which is over once closed. */
export function begunOn(el: (id: string) => HTMLElement): () => boolean {
	const held = ["dock", "stage", "link-alerts-pop", "auto-back"].map((id) => [el(id), begunIn(el(id))] as const);
	return () => held.some(([box, begun]) => !box.matches("dialog:not([open])") && begun());
}
