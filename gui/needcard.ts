import type { NeedCardView } from "../src/contracts/need.ts";
import { whenOf } from "./aderest.ts";
import { drawState, iconSlot } from "./adestate.ts";
import { h, hc, type Kid } from "./dom.ts";
import { change, type Draft, draftOf, tooLong } from "./needkept.ts";
import { html } from "./render.ts";
import { m } from "./sentences.ts";

// One need card as its page (need.ts) shows it: the question, the options with the recommended one first, his own words, then the facts in the order he asks for them. Everything a card holds comes from the server and goes in as text.

type Touch = NeedCardView["touches"][number];
type Place = NeedCardView["where"][number];
/** Each of his five exceptions in words, with an icon drawn as ADE's others are (adestate.ts). */
export const TOUCHES: Record<Touch, [word: () => string, path: string]> = {
	production: [m.nd_production, "M6 0a6 6 0 1 1-12 0a6 6 0 1 1 12 0M-6 0h12M0-6c-3.2 3.4-3.2 8.6 0 12c3.2-3.4 3.2-8.6 0-12"],
	delete: [m.nd_delete, "M-5.4-3.6h10.8M-1.9-3.6v-2h3.8v2M-4-3.6l.7 9.2h6.6l.7-9.2M-1.2-.9v3.8M1.2-.9v3.8"],
	access: [m.nd_access, "M-.4 0a2.7 2.7 0 1 1-5.4 0a2.7 2.7 0 1 1 5.4 0M-.4 0h6.4v2.8M3.2 0v2.2"],
	money: [m.nd_money, "M6 0a6 6 0 1 1-12 0a6 6 0 1 1 12 0M2-1.6c-.8-1.3-3.9-1.2-3.9.4c0 1.8 4 .7 4 2.6c0 1.6-3.2 1.7-4.1.3M0-3.8v7.6"],
	outside: [m.nd_outside, "M-6-.8L6-5.6L1.4 5.6L-.9.9ZM-.9.9L6-5.6"],
};
const PLACES: Record<Place, () => string> = { own: m.nd_own_files, test: m.nd_test, ticket: m.nd_ticket, elsewhere: m.nd_elsewhere };
/** A name this page does not know yet stands as it came. */
export const touchWord = (t: Touch) => TOUCHES[t]?.[0]() ?? t;
const touchIcon = (t: Touch): Kid => TOUCHES[t] && html(`<span class="ade-ico" aria-hidden="true"><svg viewBox="-8 -8 16 16" focusable="false"><path d="${TOUCHES[t][1]}"></path></svg></span>`);
export const touchPart = (t: Touch) => hc("span", "nd-touch", touchIcon(t), touchWord(t));
export const noWay = () => ((ico) => (drawState(ico, ico, "error"), hc("span", "nd-touch", ico, m.nd_undo_no())))(iconSlot());
/** What a row of the list says of a card nobody has touched. */
export const riskParts = (c: NeedCardView): Kid[] => [...c.touches.map(touchPart), c.undo === false && noWay(), hc("span", "ru-where", c.asker)];

/** The options as he reads them, the recommended one first. */
const orderOf = (c: NeedCardView) => [c.recommend, ...c.options.keys()].filter((i, at, all) => all.indexOf(i) === at && c.options[i] !== undefined);
/** His choice in words. */
export const saidOf = (c: NeedCardView, d: Draft = draftOf(c)) => (d.pick === "own" ? d.text.trim() : d.pick === undefined ? "" : (c.options[d.pick] ?? ""));

const fact = (name: string, ...kids: Kid[]) => h("div", null, h("dt", null, name), h("dd", null, ...kids));
export const facts = (c: NeedCardView, now: number) => h("dl", null,
	fact(m.nd_why(), c.why),
	fact(m.nd_touch(), ...(c.touches.length ? c.touches.map(touchPart) : [m.nd_touch_none()])),
	fact(m.nd_where(), c.where.map((p) => PLACES[p]?.() ?? p).join(m.nd_comma())),
	fact(m.nd_undo(), c.undo === false ? noWay() : c.undo),
	fact(m.nd_without(), c.without),
	fact(m.nd_who(), [c.project, c.asker].filter(Boolean).join(" · "), h("time", null, whenOf(c.since, now))));

/** The choices of a card that is open. `may`: whether a press counts now; `changed`: he chose or typed. */
export function choices(c: NeedCardView, { may, changed }: { may(): boolean; changed(): void }) {
	const picks = new Map<Draft["pick"], HTMLInputElement>(), boxes: (() => void)[] = [];
	/** A box that shows only under the choice it belongs to, and keeps its words meanwhile. */
	function box(field: "text" | "note", focus: string, label: string, on: (d: Draft) => boolean) {
		const input = h("textarea", { rows: field === "text" ? "3" : "1", autocomplete: "off", "data-focus": focus, "aria-label": label }), said = h("small", { role: "status" }), el = hc("div", "ru-box", input, said);
		input.value = draftOf(c)[field];
		input.oninput = () => (change(c, { [field]: input.value }), show(), changed());
		boxes.push(() => {
			const d = draftOf(c), long = on(d) && tooLong(d);
			el.hidden = !on(d);
			said.textContent = long ? m.nd_long() : "";
			said.toggleAttribute("data-over", long);
		});
		return { el, input };
	}
	const show = () => {
		const { pick } = draftOf(c);
		for (const [mine, input] of picks) input.checked = mine === pick;
		for (const draw of boxes) draw();
	};
	const own = box("text", "text", m.nd_own_words(), (d) => d.pick === "own"), note = box("note", "note", m.nd_note(), (d) => typeof d.pick === "number");
	const pick = (mine: number | "own", words: string, more?: string) => {
		const input = h("input", { type: "radio", name: `nd-${c.id}`, "data-focus": `pick:${mine}` });
		picks.set(mine, input);
		input.addEventListener("change", () => {
			if (!may()) return show(); // the second press of a double one, which meant the row that stood here
			change(c, { pick: mine });
			show();
			changed();
		});
		if (mine === "own") input.onclick = (e) => void (e?.detail && may() && setTimeout(() => own.input.focus())); // a press, and not the arrow keys that go through the choices
		return hc("label", "ru-pick", input, h("span", null, words), more ? h("small", null, more) : null);
	};
	const el = h("div", { class: "nd-picks", role: "radiogroup", "aria-label": c.question }, ...orderOf(c).map((i) => pick(i, c.options[i]!, i === c.recommend ? m.nd_best({ because: c.because }) : undefined)), pick("own", m.nd_own()), own.el);
	const more = h("div", null, hc("div", "ru-label", h("span", null, m.nd_note()), h("small", null, m.nd_optional())), note.el);
	boxes.push(() => (more.hidden = note.el.hidden));
	show();
	return hc("div", "ru-form", el, more);
}
