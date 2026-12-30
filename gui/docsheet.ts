import type { DocCard } from "../src/documents.ts";
import { sheet } from "./backstack.ts";
import { docGone, docTile } from "./doc.ts";
import { h } from "./dom.ts";
import type { Tile } from "./layer.ts";
import { m } from "./sentences.ts";

// A document in ADE (docs/specs/2026-12-24-ade.md §4): it opens inside the sheet of the agent's facts, beside the conversation, and covers the conversation only when he enlarges it. The sheet itself grows then: the document
// never leaves its place, so what he typed in it stays; it also stays, out of sight, while he is in another document, on another agent or in the settings, until it is no longer listed. `data-doc` on the sheet says it ("beside", "wide"; ade.css).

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
	let plain: { el: HTMLElement; focus: HTMLElement | null } | undefined;
	const tiles = new Map<string, Tile>(); // by capability: each document he opened
	let tile: Tile | undefined, from: HTMLElement | undefined; // tile: the one shown last; from: what opened it in the conversation; none when he came from the facts
	const wide = (on: boolean) => {
		host.dataset.doc = on ? "wide" : "beside";
		size.textContent = on ? m.ade_doc_smaller() : m.ade_doc_larger();
	};
	const step = sheet(() => facts()); // Back goes from a document to what it was opened from; one opened from the conversation shuts with the sheet, whose step it is
	/** The focus goes along only from the sheet: he may be in the message box while a document is beside it. */
	const free = () => !document.activeElement || document.activeElement === document.body || host.contains(document.activeElement);
	const facts = () => {
		const go = free(), prior = plain;
		reset();
		if (prior) { if (go) (prior.focus?.isConnected ? prior.focus : host.querySelector<HTMLElement>(".load-back"))?.focus(); return; }
		if (go) ([...host.querySelectorAll<HTMLElement>(".d-doc")].find((b) => b.querySelector("b")?.textContent === tile?.path) ?? host.querySelector<HTMLElement>(".d-x"))?.focus();
	};
	const close = () => {
		const to = from, go = free();
		fullScreen(false);
		if (go && to?.isConnected) to.focus({ preventScroll: true });
	};
	/** What is no longer listed takes no answer: it goes, once he moves on. Not at once: an agent that loads again lists its documents again a moment later, and what he typed is still in them. */
	const prune = () => {
		for (const [cap, t] of tiles) if (t !== tile && docGone(cap)) (t.closed?.(), t.body().remove(), tiles.delete(cap));
	};
	function reset() {
		if (plain) { plain.el.remove(); plain = undefined; name.textContent = name.title = ""; }
		delete host.dataset.doc;
		view.hidden = true;
		step(false);
	}
	back.onclick = facts;
	size.onclick = () => wide(host.dataset.doc !== "wide");
	x.onclick = close;
	return {
		/** A private reading is never a cached document, Markdown, a URL, or a form. */
		text(title: string, text: string, note?: string) {
			reset(); from = undefined;
			for (const t of tiles.values()) t.body().hidden = true;
			const el = h("div", { class: "doc-tile" }, h("div", null, note), h("div", { class: "doc-text" }, h("pre", { class: "doc-pre" }, text)));
			plain = { el, focus: document.activeElement as HTMLElement | null };
			back.textContent = `‹ ${m.load_title()}`; name.textContent = name.title = title;
			x.setAttribute("aria-label", m.close()); view.append(el);
			if (!host.contains(view)) host.append(view);
			view.hidden = false; wide(false); back.focus({ preventScroll: true });
			step(true);
		},
		show(unit: string, card: DocCard) {
			if (plain) reset();
			from = host.classList.contains("full") ? (host.dataset.doc ? from : undefined) : (document.activeElement as HTMLElement | null) ?? undefined;
			tile = docTile(unit, card, true);
			tiles.set(card.cap, tile);
			prune();
			if (tile.body().parentElement !== view) view.append(tile.body());
			for (const t of tiles.values()) t.body().hidden = t !== tile;
			back.replaceChildren(h("span", { "aria-hidden": "true" }, "‹ "), m.ade_info());
			[name.textContent, name.title] = [card.display.split("/").pop() || card.display, card.display];
			x.setAttribute("aria-label", m.close());
			if (!host.contains(view)) host.append(view);
			view.hidden = false;
			wide(false);
			fullScreen(true);
			back.focus({ preventScroll: true });
			step(!from);
		},
		/** Escape: out of a field, then the size it had, then where he came from. False when no document shows. */
		step(): boolean {
			if (!host.dataset.doc) return false;
			if (typing(view)) back.focus({ preventScroll: true });
			else if (host.dataset.doc === "wide" && size.offsetWidth !== 0) wide(false); // a window made narrow since then has one size
			else from ? close() : facts();
			return true;
		},
		shows: () => host.dataset.doc !== undefined,
		/** The sheet shut. */
		reset,
		/** He is on another agent. */
		drop() {
			tile = undefined;
			reset();
			prune();
		},
	};
}
