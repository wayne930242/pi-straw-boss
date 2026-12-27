import assert from "node:assert/strict";
import { test } from "node:test";
import { El, page, sessionGlobals } from "./fake-dom.ts";

// What a conversation leaves on the page once it is gone: a listener on the document would keep its whole tree (each switch of agent opens a new one).

sessionGlobals();
Object.assign(page, { createTextNode: (text: string) => String(text), createDocumentFragment: () => new El("#fragment"), addEventListener: (type: string, on: () => void) => void ((page.on[type] ??= []).includes(on) || page.on[type]!.push(on)), removeEventListener: (type: string, on: () => void) => void (page.on[type] = (page.on[type] ?? []).filter((x) => x !== on)) });
const { mountAsk } = await import("../gui/ask.ts");
const { onSelectionEnd } = await import("../gui/selection.ts");

const count = () => Object.values(page.on).reduce((n, all) => n + all.length, 0);
function growth(mount: (root: HTMLElement) => void) {
	const once = () => { const root = new El("div"); page.body.replaceChildren(root); mount(root as never); return count(); };
	const first = once();
	for (let i = 0; i < 5; i++) once();
	return count() - first;
}

test("a question's panel and a watched selection that are gone leave nothing on the page", () => {
	assert.equal(growth((root) => void mountAsk(root, (async () => ({ ok: true, status: 200, body: {} })) as never, false)), 0, "the panel");
	assert.equal(growth((root) => onSelectionEnd(root, () => {})), 0, "the selection");
});

test("a selection watched in a root that is not on the page yet is still told once it is", () => {
	const early = new El("div"), late = new El("div");
	let ended = 0, selected: El | undefined;
	Object.assign(globalThis, { getSelection: () => ({ isCollapsed: !selected, anchorNode: selected, focusNode: selected }) });
	onSelectionEnd(early as never, () => ended++);
	onSelectionEnd(late as never, () => {});
	page.body.replaceChildren(early, late);
	const change = () => page.on.selectionchange?.forEach((on) => on({ target: page }));
	[selected] = [early]; change();
	selected = undefined; change();
	assert.equal(ended, 1);
});
