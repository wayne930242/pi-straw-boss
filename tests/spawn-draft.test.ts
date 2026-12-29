import assert from "node:assert/strict";
import { test } from "node:test";
import { El, sessionGlobals } from "./fake-dom.ts";

// The form of a new agent or base (gui/spawn.ts) keeps what he types in the tab's storage, as the message box does, until it is sent: closing the form or leaving the page loses nothing.

sessionGlobals();
const kept = new Map<string, string>();
let refuse = false;
/** The open requests under way, each answered by the test. */
const answers: ((ok: boolean) => void)[] = [];
const guard = <T>(run: () => T) => { if (refuse) throw new Error("no storage"); return run(); };
Object.assign(globalThis, {
	HTMLButtonElement: El, requestAnimationFrame: (run: () => void) => run(),
	sessionStorage: { getItem: (k: string) => guard(() => kept.get(k) ?? null), setItem: (k: string, v: string) => guard(() => void kept.set(k, v)), removeItem: (k: string) => guard(() => void kept.delete(k)) },
	fetch: async (url: string) => (url === "api/open/main" ? new Promise((done) => answers.push((ok) => done({ ok, status: ok ? 200 : 409, json: async () => ({}) }))) : { ok: true, status: 200, json: async () => ({ path: "/h/alpha", home: "/h", sep: "/", parent: "/h", dirs: [], places: [], recent: [], roots: [], truncated: false }) }),
});
Object.assign(globalThis.document, { querySelector: () => ({ content: "CSRF" }) });
const { spawnTile } = await import("../gui/spawn.ts");
const form = (o: Parameters<typeof spawnTile>[0]) => {
	const tile = spawnTile(o), root = tile.body() as unknown as El, words = root.all((el) => el.tagName === "textarea")[0]!, name = root.all((el) => el.tagName === "input" && el.getAttribute("maxlength") === "64")[0];
	return { words, name, send: () => { root.all((el) => el.classes.has("go"))[0]!.click(); tile.closed?.(); }, type: (el: El, text: string) => { el.value = text; el.bubble("input"); } };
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

test("a form closed while its agent opens: once that went well its words are gone, from storage and from the form he opened since, so none are sent twice; what he wrote on since stays, and a failure keeps all", async () => {
	const rest = () => new Promise((r) => setTimeout(r, 5));
	const sent = async (words: string) => {
		kept.clear();
		const a = form(main);
		await rest();
		a.type(a.words, words);
		a.send();
	};
	await sent("look at the export");
	assert.equal(answers.length, 1, "the request is on its way, the form closed");
	const next = form(main);
	assert.equal(next.words.value, "look at the export", "until it is known to be sent, nothing is dropped");
	answers.pop()!(true);
	await rest();
	assert.deepEqual([kept.size, next.words.value, form(main).words.value], [0, "", ""]);
	await sent("look at the export");
	const on = form(main);
	on.type(on.words, "look at the export, then the import");
	answers.pop()!(true);
	await rest();
	assert.deepEqual([on.words.value, form(main).words.value], ["look at the export, then the import", "look at the export, then the import"], "words of his since are not the ones that were sent");
	await sent("look at the export");
	answers.pop()!(false);
	await rest();
	assert.equal(form(main).words.value, "look at the export", "not sent, so kept");
});

test("a browser that refuses storage still has a form to type in", () => {
	refuse = true;
	try {
		const a = form(main);
		a.type(a.words, "words");
		assert.equal(a.words.value, "words");
	} finally { refuse = false; }
});
