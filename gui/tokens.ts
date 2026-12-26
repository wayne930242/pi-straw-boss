import type { Mark } from "../src/netdata.ts";
import type { Route } from "./router.ts";
import { aim, fillPlate, html, mark, PLATE, say, text } from "./render.ts";
import { urgent } from "./unitstate.ts";
import { roleWord } from "./unitwords.ts";

/** Unit token shared by workspace squads and camps and the dossier's dispatched subagents. */
export const tokenEl = () => html(`<a class="token">${PLATE}<span class="name"></span><span class="line"><em class="role"></em><span class="note"></span></span></a>`);
export function fillToken(el: HTMLElement, u: { key?: string; name: string; role: string; mark: Mark; note?: string; duty?: string; lead?: true; command?: true; todo?: { graph?: string }; docs?: { onScreen: boolean }[]; asks?: number }, ws: string) {
	aim(el, u.key ? { view: "session", ws, key: u.key } : undefined);
	el.toggleAttribute("hidden", false);
	el.toggleAttribute("data-alert", Boolean(u.key) && urgent(u.mark));
	mark(el, u.mark);
	fillPlate(el.querySelector(".plate")!, u.role, u.mark, u.docs, u.duty, u.asks);
	text(el, ".name", u.name);
	text(el, ".role", roleWord(u.role, u.duty, u.todo?.graph, u.lead, u.command));
	say(el, ".note", u.note, u.mark);
}
export const linkTo = (r: Route, label: string) => {
	const a = document.createElement("a");
	aim(a, r);
	a.textContent = label;
	return a;
};
