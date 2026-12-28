import type { Net } from "../src/contracts/snapshot.ts";
import { restTurns, spanOf } from "./aderest.ts";
import { drawIcon, type Facts, nextMinute, STATES, stateOf, type State, waitsOf } from "./adestate.ts";
import { h } from "./dom.ts";
import { m } from "./sentences.ts";

// ADE's conversation header (docs/specs/2026-12-24-ade.md §4, frames 02 and 08): beside the name, the agent's state as the list says it (adestate.ts) and how long it has been so. A question and an error are a solid pill, a stop a tinted one, the rest an icon and a grey word.
// The pill of a stop and of an error is a button, since what he can do about it stands elsewhere: the facts with their 請它接著做, and the error's card at the end of the log.

export interface HeadActs { /** Opens the facts (the dossier). */ info(): void; /** Goes to the error's card. */ error(): void; now?(): number }

/** The words before or after the span: when it asked, stopped, or since when. */
const HOW_LONG: Partial<Record<State, (a: { span: string }) => string>> = { need: m.ade_asked_for, stopped: m.ade_stopped_for, error: m.ade_ago, done: m.ade_ago, busy: m.ade_since_for, watch: m.ade_since_for, wake: m.ade_since_for, line: m.ade_since_for, wait: m.ade_since_for, closing: m.ade_since_for, idle: m.ade_since_for };

/** `waitsOf` reads every alert: once for a snapshot and a minute, however often the log draws the header. */
let last: { net: Net; minute: number; waits: ReturnType<typeof waitsOf> } | undefined;
const waiting = (net: Net, at: number) => {
	const minute = Math.floor(at / 60_000);
	if (last?.net !== net || last.minute !== minute) last = { net, minute, waits: waitsOf(net, at) };
	return last.waits;
};
const clocks = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/** Draws into the header's name block (`.head-id`); with no unit the net knows, nothing stands there. */
export function drawHead(head: HTMLElement, net: Net | undefined, unit: Facts | undefined, acts: HeadActs) {
	const now = acts.now ?? Date.now;
	let is = head.querySelector<HTMLElement>(".ade-is"), span = head.querySelector<HTMLElement>(".ade-for");
	clearTimeout(clocks.get(head));
	if (!net || !unit) return void (is?.remove(), span?.remove());
	const at = now(), told = stateOf(unit, waiting(net, at), at), { state } = told, look = STATES[state];
	const act = unit.put ? undefined : state === "stopped" ? { say: m.ade_open_info(), go: acts.info } : state === "error" ? { say: m.ade_see_error(), go: acts.error } : undefined, tag = act ? "BUTTON" : "SPAN";
	if (is?.tagName.toUpperCase() !== tag) {
		const made = act ? h("button", { type: "button", class: "ade-is" }) : h("span", { class: "ade-is" });
		made.append(h("span", { class: "ade-ico", "aria-hidden": "true" }), h("b", null));
		is ? is.replaceWith(made) : head.querySelector("p")!.before(made);
		is = made;
	}
	if (!span) is.after((span = h("span", { class: "ade-for" })));
	const [ico, word] = is.children as unknown as [HTMLElement, HTMLElement];
	drawIcon(ico, state);
	const put = (on: HTMLElement, name: string, value: string | undefined) => on.getAttribute(name) !== (value ?? null) && (value === undefined ? on.removeAttribute(name) : on.setAttribute(name, value));
	is.style.setProperty("--ade-state", `var(${look.token})`);
	put(is, "data-state", state);
	put(is, "data-look", look.loud);
	put(is, "title", act?.say ?? told.full);
	put(is, "aria-label", act ? `${told.say}, ${act.say}` : undefined);
	if (act) is.onclick = () => act.go();
	if (word.textContent !== told.say) word.textContent = told.say;
	const say = HOW_LONG[state], since = told.since;
	const text = say && since !== undefined ? (at - since < 60_000 ? m.ade_just_now() : say({ span: spanOf(at - since) })) : "";
	if (span.textContent !== text) span.textContent = text;
	span.hidden = !text;
	// The whole of it is drawn again when the minutes or the state itself change by time alone, as the list turns (adelist.ts `turnsAt`).
	const next = Math.min(text ? nextMinute(since!, at) : Infinity, unit.ended ? Infinity : restTurns(unit.rest, at));
	if (next === Infinity) return;
	// A minute at most, however far off: what the clock holds is the whole conversation the header stands in, and a turn can be hours away.
	const clock = setTimeout(() => head.isConnected && drawHead(head, net, unit, acts), Math.min(next - at, 60_000));
	(clock as unknown as { unref?(): void } | undefined)?.unref?.(); // as in the list: a test's process is not held by it
	clocks.set(head, clock);
}
