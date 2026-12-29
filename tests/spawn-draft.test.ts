import assert from "node:assert/strict";
import { test } from "node:test";
import { El, sessionGlobals } from "./fake-dom.ts";

// The form of a new agent or base (gui/spawn.ts) keeps what he types in the tab's storage, as the message box does, until it is sent: closing the form or leaving the page loses nothing.

sessionGlobals();
const kept = new Map<string, string>();
let refuse = false;
const guard = <T>(run: () => T) => { if (refuse) throw new Error("no storage"); return run(); };
Object.assign(globalThis, {
	HTMLButtonElement: El, requestAnimationFrame: (run: () => void) => run(),
	sessionStorage: { getItem: (k: string) => guard(() => kept.get(k) ?? null), setItem: (k: string, v: string) => guard(() => void kept.set(k, v)), removeItem: (k: string) => guard(() => void kept.delete(k)) },
	fetch: async () => ({ ok: true, status: 200, json: async () => ({ path: "/h/alpha", home: "/h", sep: "/", parent: "/h", dirs: [], places: [], recent: [], roots: [], truncated: false }) }),
});
Object.assign(globalThis.document, { querySelector: () => ({ content: "CSRF" }) });
const { spawnTile } = await import("../gui/spawn.ts");
const form = (o: Parameters<typeof spawnTile>[0]) => {
	const root = spawnTile(o).body() as unknown as El, words = root.all((el) => el.tagName === "textarea")[0]!, name = root.all((el) => el.tagName === "input" && el.getAttribute("maxlength") === "64")[0];
	return { words, name, type: (el: El, text: string) => { el.value = text; el.bubble("input"); } };
};
const main = { kind: "main", base: { id: "w1", label: "Harbor" } } as const;

test("a form opened again has the words he left in it, each form its own; emptied, it keeps nothing", async () => {
	const a = form(main);
	a.type(a.words, "look at the export");
	assert.equal(form(main).words.value, "look at the export");
	assert.equal(form({ kind: "main", base: { id: "w2", label: "Other" } }).words.value, "", "another project's form is another");
	const b = form({ kind: "base" });
	b.type(b.name!, "my place");
	await new Promise((r) => setTimeout(r, 5));
	assert.equal(b.name!.value, "my place", "the folder does not write over a name he gave");
	const again = form({ kind: "base" });
	await new Promise((r) => setTimeout(r, 5));
	assert.equal(again.name!.value, "my place", "nor over one he gave before");
	a.type(a.words, "");
	assert.equal([...kept.keys()].length, 1, "only the base's name is left");
});

test("a browser that refuses storage still has a form to type in", () => {
	refuse = true;
	try {
		const a = form(main);
		a.type(a.words, "words");
		assert.equal(a.words.value, "words");
	} finally { refuse = false; }
});
