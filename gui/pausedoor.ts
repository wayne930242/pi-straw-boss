import { h, hc, put, tap } from "./dom.ts";
import { m } from "./sentences.ts";

/** 「掛起 n」 in a phone's bar; on a wide window the list's foot has the door (adefoot.ts). */
export const doorWord = (n: number) => (n ? `${m.pu_door()} ${n}` : m.pu_door());

/** ⋯ at the top right of a conversation, which has 資訊. One of it, which ade.css places there, and hides on a page that tells of no agent. */
export function moreDoor(info: () => void) {
	const more = tap("pz-more pz-info", "⋯"), facts = tap("ade-item"), pop = h("div", { class: "ade-pop", id: "pz-pop", popover: "" }, facts);
	more.setAttribute("popovertarget", pop.id);
	facts.onclick = () => (pop.hidePopover?.(), info());
	return {
		el: hc("div", "pz-doors", more, pop),
		draw(on: boolean) {
			this.el.hidden = !on;
			facts.textContent = m.ade_info();
			put(more, "aria-label", m.menu_more());
		},
	};
}
