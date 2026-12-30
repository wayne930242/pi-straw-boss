import type { RulesCount } from "../src/contracts/rules.ts";
import { narrow } from "./adelimits.ts";
import { h, hc, put, tap } from "./dom.ts";
import { shutSheets } from "./psheet.ts";
import type { mountRules, PageDeps, RulesPage } from "./rules.ts";
import { m } from "./sentences.ts";

// The way into 規定和偏好 (rules.ts, a chunk of its own): the first of the list's foot, and on a phone in the sheet of 更多. It is there while the snapshot counts rules, which an older server's does not, and carries the number of the new ones alone.

export type LoadRules = () => Promise<typeof mountRules>;
/** `stand` puts the page where it belongs, once what was open before is shut. */
export function ruleDoor(load: LoadRules, stand: PageDeps["stand"], focus: () => void) {
	const el = tap("ade-set ade-tools ade-item ade-rule");
	el.style.justifyContent = "start"; // on a phone the number is beside the words
	/** `known`: the rev he was shown by the time he left; `opened`: the one he has the page open since. The number is of what came after. */
	let page: RulesPage | undefined, note = "", count: RulesCount | undefined, known = -1, opened = -1, drawn = "";
	function draw() {
		const low = narrow(), n = count!.rev > Math.max(known, page ? opened : -1) ? count!.unseen : 0, say = note || (n ? m.ru_unseen({ n }) : ""), name = low ? m.ru_title() : m.ru_short();
		put(el, "aria-current", page && "page");
		if (drawn === (drawn = name + say)) return; // a theme draws the number's ring anew each time it is put in
		el.replaceChildren(name, note || low ? h("small", null, say) : n ? hc("b", "ade-needs-count", String(n)) : "");
		put(el, "aria-label", `${m.ru_title()} ${say}`);
	}
	const gone = (rev?: number, back?: boolean) => ((page = undefined), (known = rev ?? known), count && draw(), back && focus());
	el.onclick = async () => {
		if (page || note === m.loading()) return page && narrow() && (shutSheets(), page.unfold()); // 更多 would stand over it
		note = m.loading();
		draw();
		try {
			const mount = await load();
			note = "";
			if (el.isConnected) (opened = count!.rev), (page = mount({ stand, gone }));
		} catch {
			note = m.ade_retry();
		}
		draw();
	};
	return {
		el, page: () => page,
		/** Before the toolbox's button. */
		draw(next: RulesCount | undefined, tools: HTMLElement) {
			if ((count = next)) return el.nextSibling !== tools && tools.before(el), draw();
			page?.leave();
			el.remove();
		},
	};
}
