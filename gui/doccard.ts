import type { Item, Tool } from "../src/items.ts";
import { h } from "./dom.ts";
import { m } from "./sentences.ts";

// The documents of a show_doc call in ADE's conversation (chat.ts), under its row and in sight while that is shut: one card each, with the file's name, why the agent shows it, and the button that opens it in the sheet (docsheet.ts). A document its
// session no longer lists says so in place of the button. The conversation tells the cards to look again at every snapshot (`Chat.docs`).

/** A document that was shown a moment ago is not in the list yet: until then nothing is said of it. */
const LISTED_MS = 10_000;
/** What pi-better-show leaves out of the list (its `IMAGE_FILE`): it opens on the computer alone. */
const PICTURE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

/** What a call shows, from its arguments; from what is there of them when they came cut. */
export function shownIn(t: Tool): { paths: string[]; reason: string } {
	const read = <T>(text: string | undefined): T | undefined => {
		try { return JSON.parse(text ?? "") as T; } catch { return undefined; }
	};
	const args = t.args ?? "", all = read<{ paths?: unknown; reason?: unknown }>(args);
	const paths = all ? all.paths : read(/"paths":\s*(\[[^\]]*\]|"(?:[^"\\]|\\.)*")/.exec(args)?.[1]) ?? t.summary.split(", "), reason = all ? all.reason : read(/"reason":\s*("(?:[^"\\]|\\.)*")/.exec(args)?.[1]);
	return { paths: [...new Set([paths].flat().filter((p): p is string => typeof p === "string" && p !== ""))], reason: typeof reason === "string" ? reason : "" };
}

export interface DocCardDeps {
	/** Opens a document while its session lists it (doc.ts `docFor`), `false` when it can be read on its own computer only, or is undefined. */
	find(path: string, reason: string): (() => void) | false | undefined;
	/** Whether the page has the lists at all. */
	known(): boolean;
	/** Looks again at every card, once the list has had its time. */
	again(): void;
}
/** The cards of a call and what draws them again, or nothing for a call that showed no document. */
export function docCards(t: Tool, r: Item | undefined, { find, known, again }: DocCardDeps): { el: HTMLElement; draw(): void } | undefined {
	const { paths, reason } = shownIn(t), now = Date.now(), since = now - Date.parse(r?.at ?? ""), fresh = Math.abs(since) < LISTED_MS; // the two clocks may differ
	if (!paths.length || r?.isError) return;
	const cards = paths.map((path) => {
		const name = path.split("/").pop() || path, go = h("button", { type: "button", class: "later", "aria-label": m.doc_open_named({ name }), hidden: "" }, m.doc_open()), said = h("em", { hidden: "" });
		go.onclick = () => (find(path, reason) || undefined)?.();
		const draw = () => {
			const found = find(path, reason), words = found === false ? m.doc_there() : PICTURE.test(path) ? m.doc_picture() : m.doc_closed();
			go.hidden = !found;
			said.hidden = Boolean(found) || (found === undefined && (!r || !known() || (fresh && Date.now() < now + LISTED_MS)));
			if (said.textContent !== words) said.textContent = words;
		};
		return { el: h("div", { class: "doc-card" }, h("div", null, h("b", { title: path }, name), reason ? h("span", null, reason) : null, said), go), draw };
	});
	const draw = () => cards.forEach((c) => c.draw());
	draw();
	if (fresh) setTimeout(again, LISTED_MS);
	return { el: h("div", { class: "doc-cards" }, ...cards.map((c) => c.el)), draw };
}
