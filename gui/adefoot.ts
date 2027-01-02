import { few } from "./adelimits.ts";
import { h, hc, put, tap } from "./dom.ts";
import { m } from "./sentences.ts";

// The foot of ADE's list on a wide window is one line of words (the boss, 1/2: 「常用的留字，其他收進「更多」」): 掛起 (paused.ts), the lines' roster, 規定 (pagedoor.ts) and 更多, a menu with the rest. ade.ts puts each piece in its place.
// The menu is one of menu.ts: it stands over its button, the arrow keys go through it, and a press or Escape shuts it. On a phone the bar and its sheet have all of it (adephone.ts).

export function mountFoot(pause: () => void) {
	const door = tap("pz-door"), more = tap("ade-more"), menu = h("div", { class: "ade-pop menu-pop", id: "ade-more", popover: "", role: "group" });
	put(more, "popovertarget", menu.id);
	door.onclick = pause;
	let notices: Element | null = null;
	/** Something under 更多 needs him: a phone that asks to pair, a team's alert that is not only news. */
	const mark = () => {
		const asks = ["#lan-wait", "#link-alerts"].some((id) => ((el) => el && !el.hidden && el.dataset.state !== "done")(notices?.querySelector<HTMLElement>(id)));
		more.toggleAttribute("data-need", asks);
		put(more, "aria-label", asks ? `${m.menu_more()} · ${m.ade_needs()}` : undefined);
	};
	return {
		el: hc("div", "ade-foot", door, more, menu), door, more, menu,
		/** The notices that stand in the menu while ADE is on show: they change between two snapshots too. */
		watch(from: Element) {
			notices = from;
			new MutationObserver(mark).observe(from, { subtree: true, attributes: true, attributeFilter: ["hidden", "data-state"] });
		},
		/** `n`: how much is paused; `open`: its pane stands; `note`: said in the door's place when the pane did not load. */
		draw(n: number, open: boolean, note?: string) {
			door.textContent = note ?? [m.pu_door(), n && few(n)].filter(Boolean).join(" ");
			put(door, "aria-label", note && `${m.pu_door()} · ${note}`);
			put(door, "aria-pressed", String(open));
			more.textContent = m.menu_more();
			put(menu, "aria-label", m.menu_more());
			mark();
		},
	};
}
