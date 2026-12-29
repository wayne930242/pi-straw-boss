import { inAde, narrow, onNarrow } from "./adelimits.ts";

// Back closes what lies on top. In ADE each sheet over the page (the agent's facts, a document, the terminal, the list on a phone, a form) is one step of the browser's history: a sheet says when it shows and when it is gone, and this
// brings the history to match once the page's own turn is over, so a sheet that takes another's place keeps its step, and one closed by the page itself leaves none behind. A route's entry (router.ts pushes them) has no `sheets`; the
// k-th sheet's entry over it says `sheets: k`, with the route's address and depth. The other modes take no step.

interface Sheet { close(): void }
/** Every sheet that is open, in the other modes too, which take no step. */
const up = new Set<Sheet>();
let shown: Sheet[] = [], writes: (() => void)[] = [], flying: "own" | "route" | undefined, due = false;

const level = () => (history.state as { sheets?: number } | null)?.sheets ?? 0;
function travel(by: number, kind: "own" | "route" = "own") {
	flying = kind;
	if (by === -1) history.back();
	else history.go(by);
}
function settle() {
	due = false;
	if (flying || !globalThis.history) return;
	if (!inAde()) shown = [];
	const at = level();
	if (writes.length) {
		if (at) return travel(-at); // a route's entry stands under the sheets
		writes.shift()!();
		return settle();
	}
	if (at > shown.length) return travel(shown.length - at);
	for (let k = at + 1; k <= shown.length; k++) history.pushState({ ...history.state, sheets: k }, "");
}
const soon = () => void (due || ((due = true), queueMicrotask(settle)));

/** A sheet over the page. The function it gives says whether it shows; `close` shuts it when Back is pressed. */
export function sheet(close: () => void) {
	const me: Sheet = { close };
	return (on: boolean) => {
		on ? up.add(me) : up.delete(me);
		const was = shown.includes(me), is = on && inAde();
		if (was === is) return;
		shown = is ? [...shown, me] : shown.filter((s) => s !== me);
		soon();
	};
}
/** The phone's sheets that are open, in the order they opened, each with what tells its step again; one listener for them all while there are any. */
const open = new Set<() => void>();
let deaf: (() => void) | undefined;
/** A sheet on a phone alone: on a wider screen it is a box beside the page, which Back leaves be. One that is open while the phone is turned gets its step, or loses it, then. */
export function phoneSheet(close: () => void) {
	const step = sheet(close), tell = () => step(narrow());
	return (on: boolean) => {
		if (on) (open.add(tell), tell());
		else (open.delete(tell), step(false));
		if (open.size) deaf ??= onNarrow(() => open.forEach((again) => again()));
		else (deaf?.(), (deaf = undefined));
	};
}
/** A modal dialog that has just opened: on a phone in ADE, Back shuts it as Escape does, and stays on the page. */
export function backShuts(d: HTMLDialogElement) {
	const tell = phoneSheet(() => d.close());
	tell(true);
	d.addEventListener("close", () => tell(false), { once: true });
}
/** A write of the router's: at once when no sheet's step is in the way, else once those are gone back over (the sheets that stay are stepped over it again). */
export function write(run: () => void) {
	if (!flying && !writes.length && !level()) {
		run();
		if (shown.length) soon();
	} else {
		writes.push(run);
		soon();
	}
}
/** One route back, past the sheets' steps. */
export const back = () => write(() => travel(-1, "route"));
/** ADE is shown again: what stayed open in another mode has its step again. */
export function again() {
	shown = [...shown, ...[...up].filter((s) => !shown.includes(s))];
	if (shown.length) soon();
}
/** Comes back to a page that was loaded on a sheet's step: nothing is open on it. */
export const start = () => settle();
/** The history moved: `own` for this module's step back, `sheet` for one that concerns the sheets alone, `route` for a move between pages. */
export function popped(): "own" | "sheet" | "route" {
	const flew = flying;
	flying = undefined;
	if (flew === "own") return (settle(), "own");
	if (flew === "route") return (soon(), "route");
	const at = level(), gone = shown.slice(at);
	shown = shown.slice(0, at);
	for (const s of gone) up.delete(s);
	for (const s of gone.reverse()) s.close();
	soon(); // Forward onto a sheet that is gone goes back over it
	return gone.length || at ? "sheet" : "route";
}
