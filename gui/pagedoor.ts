import type { MachinesCount } from "../src/contracts/machines.ts";
import type { RulesCount } from "../src/contracts/rules.ts";
import { few, narrow } from "./adelimits.ts";
import { h, hc, put, tap } from "./dom.ts";
import type { mountMachines } from "./machines.ts";
import { shutSheets } from "./psheet.ts";
import type { mountRules, PageDeps } from "./rules.ts";
import { m } from "./sentences.ts";

// The way into a page of the list's foot, each a chunk of its own: 規定和偏好 (rules.ts) in its line, 遠端機器 (machines.ts) first under its 更多; on a phone both are in the sheet of 更多. A door is there while the snapshot counts what its page shows.
// 規定's carries the number of the new ones alone; 遠端機器's how many pieces run on all machines.

export type LoadRules = () => Promise<typeof mountRules>;
export type LoadMachines = () => Promise<typeof mountMachines>;
interface Page { el: Element; leave(focus?: boolean): void; away(): void; unfold(): void; escape(): boolean; changed?(rev: number): void }
interface Face<C> {
	cls: string;
	/** The name on the button and the one it is read by. */
	names(low: boolean): [string, string];
	/** `seen`: the rev he has been shown up to. `words` stand beside the name on a phone, `badge` on a wide window. */
	number(count: C, seen: number, low: boolean): { words: string; badge?: Node };
}

/** `stand` puts the page where it belongs, once what was open before is shut. */
function door<C extends { rev: number }>(face: Face<C>, load: () => Promise<(deps: PageDeps) => Page>, stand: PageDeps["stand"], focus: () => void) {
	const el = tap(`ade-set ade-tools ade-item ${face.cls}`);
	el.style.justifyContent = "start"; // on a phone the number is beside the words
	el.setAttribute("data-menu-keep", ""); // it says here that it is loading, or did not; `stand` shuts the menu
	/** `known`: the rev he was shown by the time he left; `opened`: the one he has the page open since. */
	let page: Page | undefined, note = "", count: C | undefined, known = -1, opened = -1, drawn = "";
	function draw() {
		const low = narrow(), [name, long] = face.names(low), { words, badge } = face.number(count!, Math.max(known, page ? opened : -1), low), say = note || words;
		put(el, "aria-current", page && "page");
		if (drawn === (drawn = name + say)) return; // a theme draws the number's ring anew each time it is put in
		el.replaceChildren(name, note || low ? h("small", null, say) : (badge ?? ""));
		put(el, "aria-label", `${long} ${say}`);
	}
	const gone = (rev?: number, back?: boolean) => ((page = undefined), (known = rev ?? known), count && draw(), back && focus());
	el.onclick = async () => {
		if (page || note === m.loading()) return page && narrow() && (shutSheets(), page.unfold()); // 更多 would stand over it
		note = m.loading();
		draw();
		try {
			const mount = await load();
			note = "";
			if (el.isConnected) (opened = count!.rev), (page = mount({ stand, gone })), page.changed?.(count!.rev);
		} catch {
			note = m.ade_retry();
		}
		draw();
	};
	return {
		el, page: () => page,
		/** Before `next`, the button that stands after it. */
		draw(to: C | undefined, next: Element) {
			if ((count = to)) return el.nextElementSibling !== next && next.before(el), draw(), void page?.changed?.(to.rev);
			page?.leave();
			el.remove();
		},
	};
}

export const ruleDoor = (load: LoadRules, stand: PageDeps["stand"], focus: () => void) => door<RulesCount>({
	cls: "ade-rule",
	names: (low) => [low ? m.ru_title() : m.ru_short(), m.ru_title()],
	number(count, seen) {
		const n = count.rev > seen ? count.unseen : 0;
		return { words: n ? m.ru_unseen({ n }) : "", badge: n ? hc("b", "ade-needs-count", few(n)) : undefined };
	},
}, load, stand, focus);

export const machineDoor = (load: LoadMachines, stand: PageDeps["stand"], focus: () => void) => door<MachinesCount>({
	cls: "ade-machines",
	names: (low) => [low ? m.mx_title() : m.mx_short(), m.mx_title()],
	// The number alone: a machine that has not been reached for days may no longer run any of it.
	number: ({ running }, _seen, low) => ({ words: running ? (low ? m.mx_count({ n: running }) : String(running)) : "", badge: running ? h("small", null, ` ${running}`) : undefined }),
}, load, stand, focus);
