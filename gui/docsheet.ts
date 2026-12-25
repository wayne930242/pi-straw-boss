import type { DocCard } from "../src/documents.ts";
import { docTile } from "./doc.ts";
import { h } from "./dom.ts";
import type { Tile } from "./layer.ts";
import { m } from "./sentences.ts";

// A document in ADE (docs/specs/2026-12-24-ade.md §4): it opens inside the sheet of the agent's facts, beside the conversation, and covers the conversation only when he enlarges it. The sheet itself grows then: the document
// never leaves its place, so what he typed in it stays. `data-doc` on the sheet says it ("beside", "wide"; ade.css).

const PRESSED = new Set(["radio", "checkbox", "button", "submit"]);
/** He is in a field of the document. The blocks' elements hold theirs in a shadow root. */
const typing = (view: HTMLElement) => {
	let at = document.activeElement;
	if (!at || !view.contains(at)) return false;
	while (at.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
	return at.matches("textarea, select") || (at.matches("input") && !PRESSED.has((at as HTMLInputElement).type));
};

export function mountDocSheet(host: HTMLElement, fullScreen: (on: boolean) => void) {
	const back = h("button", { type: "button", class: "ds-back" }), name = h("b", { class: "ds-name" }), size = h("button", { type: "button", class: "ds-size" }), x = h("button", { type: "button", class: "ds-x" }, "×");
	const bar = h("header", { class: "ds-bar" }, back, name, size, x), view = h("section", { class: "d-view", hidden: "" }, bar);
	let tile: Tile | undefined, from: HTMLElement | undefined; // from: what opened it in the conversation; none when he came from the facts
	const wide = (on: boolean) => {
		host.dataset.doc = on ? "wide" : "beside";
		size.textContent = on ? m.ade_doc_smaller() : m.ade_doc_larger();
	};
	/** Back to the facts. The document stays as it is behind them, with what he typed, until he opens another or goes to another agent. */
	const facts = () => {
		reset();
		([...host.querySelectorAll<HTMLElement>(".d-doc")].find((b) => b.querySelector("b")?.textContent === tile?.path) ?? host.querySelector<HTMLElement>(".d-x"))?.focus();
	};
	const close = () => {
		const to = from;
		fullScreen(false);
		if (to?.isConnected) to.focus({ preventScroll: true });
	};
	function reset() {
		delete host.dataset.doc;
		view.hidden = true;
	}
	back.onclick = facts;
	size.onclick = () => wide(host.dataset.doc !== "wide");
	x.onclick = close;
	return {
		show(unit: string, card: DocCard) {
			from = host.classList.contains("full") ? (host.dataset.doc ? from : undefined) : (document.activeElement as HTMLElement | null) ?? undefined;
			const next = docTile(unit, card, true);
			if (next !== tile) (tile?.closed?.(), (tile = next), view.replaceChildren(bar, next.body()));
			back.replaceChildren(h("span", { "aria-hidden": "true" }, "‹ "), m.ade_info());
			[name.textContent, name.title] = [card.display.split("/").pop() || card.display, card.display];
			x.setAttribute("aria-label", m.close());
			if (!host.contains(view)) host.append(view);
			view.hidden = false;
			wide(false);
			fullScreen(true);
			back.focus({ preventScroll: true });
		},
		/** Escape: out of a field, then the size it had, then where he came from. False when no document shows. */
		step(): boolean {
			if (!host.dataset.doc) return false;
			if (typing(view)) back.focus({ preventScroll: true });
			else if (host.dataset.doc === "wide") wide(false);
			else from ? close() : facts();
			return true;
		},
		shows: () => host.dataset.doc !== undefined,
		/** The sheet shut. */
		reset,
		/** He is on another agent. */
		drop() {
			tile?.closed?.();
			tile = undefined;
			reset();
			view.replaceChildren(bar);
		},
	};
}
