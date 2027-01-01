import { h, hc, put, tap } from "./dom.ts";
import { m } from "./sentences.ts";

// The door 「掛起 n」 of the pane of paused work (paused.ts), at the top right of every ADE page, with ⋯ beside it, which has 資訊. One of it, which ade.css places over whatever page is on show; a phone has it in the bar (adephone.ts).

/** 「掛起 n」, on the door and in a phone's bar. */
export const doorWord = (n: number) => (n ? `${m.pu_door()} ${n}` : m.pu_door());

export function pauseDoor(press: () => void, info: () => void) {
	const door = tap("pz-door"), more = tap("pz-more pz-info", "⋯"), facts = tap("ade-item"), pop = h("div", { class: "ade-pop", id: "pz-pop", popover: "" }, facts);
	more.setAttribute("popovertarget", pop.id);
	door.onclick = press;
	facts.onclick = () => (pop.hidePopover?.(), info());
	return {
		el: hc("div", "pz-doors", door, more, pop), door,
		/** `n`: how much is paused; `open`: the pane stands; `note`: said in the door's place when the pane did not load. */
		draw(n: number, open: boolean, note?: string) {
			door.textContent = note ?? doorWord(n);
			put(door, "aria-pressed", String(open));
			facts.textContent = m.ade_info();
			more.setAttribute("aria-label", m.menu_more());
		},
	};
}
