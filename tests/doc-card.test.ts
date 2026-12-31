import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import type { Item } from "../src/items.ts";
import { rulesOf } from "./css-rules.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";

// The documents of a show_doc call in ADE's conversation (gui/doccard.ts): a card for each under the shut row, with a button while its session lists it and plain words once it does not.

sessionGlobals();
const root = new El("html"), mode = (name: "ade" | "dashboard") => void (root.dataset.mode = name);
Object.assign(page, { documentElement: root, createTextNode: (text: string) => String(text), createDocumentFragment: () => new El("#fragment") });
const { mountChat } = await import("../gui/chat.ts");
const { shownIn } = await import("../gui/doccard.ts");
const { m } = await import("../gui/sentences.ts");

const AT = "2026-12-24T08:00:00.000Z";
const show = (args: object, more: Partial<Item> = {}): Item[] => {
	const paths = [(args as { paths: string | string[] }).paths].flat();
	return [{ id: "1", kind: "assistant", at: AT, tools: [{ id: "c-1", name: "show_doc", summary: paths.join(", "), args: JSON.stringify(args, null, 1) }] }, { id: "r-1", kind: "result", callId: "c-1", text: "shown", at: AT, ...more }];
};
function log(items: Item[], listed: Set<string>, net: () => unknown = () => ({ bases: [] }), kept = false) {
	const at = new El("div"), opened: [string, string | undefined][] = [];
	page.body.replaceChildren(at);
	const docFor = (path: string, reason?: string) => (listed.has(path) ? !kept && (() => void opened.push([path, reason])) : undefined);
	const chat = mountChat(at as never, { older: async () => ({ items: [] }), latest: async () => ({ items: [] }), entry: async () => undefined } as never, { who: () => ({ key: "a1", name: "main", role: "main", mark: "idle" as const }), link: () => undefined, page: true, docFor, net } as never);
	chat.apply({ key: "a1", reset: true, items });
	const cards = () => at.find((el) => el.classes.has("doc-card")).map((el) => {
		const [name, why] = [el.find((k) => k.tag === "b")[0]!, el.find((k) => k.tag === "span")[0]], go = el.find((k) => k.tag === "button")[0]!, said = el.find((k) => k.tag === "em")[0]!;
		return { name: name.textContent, why: why?.textContent, go, button: !go.hidden, said: said.hidden ? undefined : said.textContent };
	});
	return { chat, at, cards, opened };
}
const settle = () => new Promise((done) => setImmediate(done));

test("a show_doc call shows, while its row is shut, a card for each document: the file's name, the agent's reason, and a button that opens that one", async () => {
	mode("ade");
	const w = log(show({ paths: ["docs/plan.md", "/tmp/out/report.html"], reason: "請看這兩份" }), new Set(["docs/plan.md", "/tmp/out/report.html"]));
	await settle();
	assert.deepEqual(w.at.find((el) => el.classes.has("act")).map((row) => [row.hasAttribute("open"), row.find((el) => el.classes.has("doc-card")).length]), [[false, 0]], "outside the row, which is shut");
	assert.deepEqual(w.cards().map(({ go, ...c }) => c), [{ name: "plan.md", why: "請看這兩份", button: true, said: undefined }, { name: "report.html", why: "請看這兩份", button: true, said: undefined }]);
	assert.equal(w.cards()[0]!.go.textContent, m.doc_open());
	assert.equal(w.cards()[1]!.go.getAttribute("aria-label"), m.doc_open_named({ name: "report.html" }), "two buttons are told apart by what they open");
	w.cards()[1]!.go.onclick!(undefined as never);
	assert.deepEqual(w.opened, [["/tmp/out/report.html", "請看這兩份"]]);
	assert.equal(w.at.find((el) => el.textContent === m.open_beside()).length, 0, "one button, not two");
});

test("a document its session no longer lists says so in place of the button, and has the button again when it is listed again", async () => {
	mode("ade");
	const listed = new Set(["a.md", "b.md"]), w = log(show({ paths: ["a.md", "b.md"], reason: "r" }), listed);
	await settle();
	listed.delete("a.md");
	w.chat.docs();
	assert.deepEqual(w.cards().map((c) => [c.button, c.said]), [[false, m.doc_closed()], [true, undefined]]);
	listed.add("a.md");
	w.chat.docs();
	assert.deepEqual(w.cards().map((c) => [c.button, c.said]), [[true, undefined], [true, undefined]]);
	assert.equal(log(show({ paths: ["shot.png"], reason: "r" }), new Set()).cards()[0]!.said, m.doc_picture(), "a picture is never listed: it was not closed");
});

test("ade-docs-F003: a document of an operated computer has no button that would fail, and says where it can be read", async () => {
	for (const name of ["ade", "dashboard"] as const) {
		mode(name);
		const w = log(show({ paths: ["a.md"], reason: "r" }), new Set(["a.md"]), undefined, true);
		await settle();
		if (name === "ade") assert.deepEqual(w.cards().map((c) => [c.button, c.said]), [[false, m.doc_there()]]);
		else assert.deepEqual(w.at.find((el) => el.textContent === m.open_beside()).map((b) => b.hidden), [true]);
	}
	mode("ade");
});

test("nothing is said of a document before it can be known: while the call runs, before the first snapshot, and in its first ten seconds", () => {
	mode("ade");
	assert.deepEqual(log(show({ paths: "a.md", reason: "r" }).slice(0, 1), new Set()).cards().map((c) => [c.button, c.said]), [[false, undefined]], "running");
	assert.deepEqual(log(show({ paths: "a.md", reason: "r" }), new Set(), () => undefined).cards().map((c) => [c.button, c.said]), [[false, undefined]], "no snapshot");
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse(AT) + 1000 });
	try {
		const w = log(show({ paths: "a.md", reason: "r" }), new Set());
		assert.equal(w.cards()[0]!.said, undefined);
		mock.timers.tick(10_000);
		assert.equal(w.cards()[0]!.said, m.doc_closed(), "said by the page's own timer, with no snapshot");
	} finally {
		mock.timers.reset();
	}
	assert.deepEqual(log(show({ paths: "a.md", reason: "r" }, { isError: true }), new Set()).cards(), [], "a call that failed showed nothing");
});

test("arguments that came cut still name the documents and the reason; the other modes keep Open beside on the row", async () => {
	const tool = (args: string) => ({ id: "c", name: "show_doc", summary: "a.md, b.md", args });
	assert.deepEqual(shownIn(tool('{\n "paths": [\n  "a.md",\n  "b.md"\n ],\n "reason": "Read \\"both\\"",\n "view": "pa')), { paths: ["a.md", "b.md"], reason: 'Read "both"' });
	assert.deepEqual(shownIn(tool('{\n "reason": "cut he')), { paths: ["a.md", "b.md"], reason: "" }, "else what the row names");
	mode("dashboard");
	const w = log(show({ paths: ["a.md"], reason: "r" }), new Set(["a.md"]));
	await settle();
	assert.deepEqual([w.cards().length, w.at.find((el) => el.tag === "button" && el.textContent === m.open_beside()).map((b) => b.hidden)], [0, [false]]);
	mode("ade");
});

test("on a phone the card's button is a full tap target, and a document's table and picture scroll inside themselves", () => {
	const css = (name: string) => readFileSync(new URL(`../gui/${name}`, import.meta.url), "utf8"), style = css("style.css");
	assert.match(style.slice(style.indexOf("/* A phone's tap targets")), /@media \(max-width: 640px\) \{[^@]*:is\([^)]*\.later[^)]*\) \{ min-height: 44px; \}/);
	assert.doesNotMatch(css("adetalk.css"), /\.doc-card[^{]*button[^{]*\{[^}]*height/, "and nothing in ADE makes it lower");
	const body = (sel: string) => rulesOf(style).filter((r) => r.selector === sel).map((r) => r.body).join(";");
	assert.match(body(".md table"), /overflow-x: auto/);
	assert.match(body(".md-pic"), /overflow: auto/);
	assert.match(css("ade.css"), /\.d-view \{ flex: 1; min-width: 0; min-height: 0;/, "the document scrolls in the sheet and does not grow under the bar");
});

test("a picture in a document opens large by a tap or the keyboard, among the document's others; one that cannot be read says so", async () => {
	Object.assign(El.prototype, { showModal() {} });
	const { docHooks, docTile } = await import("../gui/doc.ts");
	docHooks.load = async () => ({ text: "![Bright](compare-bright.png)\n\n![Dark](compare-dark.png)\n\n![Web](https://example.com/x.png)" });
	const tile = docTile("u", { cap: "pics", display: "compare.md", kind: "blocks", reason: "r", revision: 1, onScreen: false }).body() as unknown as El;
	docHooks.load = undefined;
	page.body.replaceChildren(tile);
	await settle();
	const pics = () => tile.querySelectorAll(".md-pic > img") as El[], box = () => page.body.querySelector("dialog.lightbox") as El | null;
	const wait = async () => { for (let i = 0; i < 50 && !box(); i++) await settle(); };
	assert.deepEqual(pics().map((p) => [p.getAttribute("role"), p.getAttribute("tabindex"), p.getAttribute("aria-label")]), ["Bright", "Dark"].map((alt) => ["button", "0", `${m.image_viewer()}: ${alt}`]));
	pics()[1]!.bubble("click");
	pics()[1]!.bubble("click");
	await wait();
	await settle();
	assert.equal(page.body.querySelectorAll("dialog.lightbox").length, 1, "two quick taps, one picture");
	assert.deepEqual([(box()!.querySelector("img") as El & { src?: string }).src, box()!.querySelector(".lb-count")!.textContent], ["doc/pics/compare-dark.png", "2 / 2"]);
	const large = box()!.querySelector("img")!, gone = box()!.querySelector(".pic-gone")!;
	assert.deepEqual([large.hidden, gone.hidden], [false, true]);
	large.bubble("error");
	assert.deepEqual([large.hidden, gone.hidden, gone.textContent], [true, false, m.image_unavailable()]);
	box()!.querySelector(".lb-next")!.handlers.click![0]!({ stopPropagation() {} });
	assert.deepEqual([large.hidden, gone.hidden], [false, true], "the next one is tried afresh");
	box()!.remove();
	pics()[0]!.bubble("keydown", { key: "Enter", repeat: true });
	pics()[0]!.bubble("keydown", { key: "x" });
	await settle();
	assert.equal(box(), null);
	pics()[0]!.bubble("keydown", { key: "Enter" });
	await wait();
	assert.equal(box()!.querySelector(".lb-count")!.textContent, "1 / 2");
	box()!.remove();
	pics()[0]!.bubble("error");
	assert.equal(pics().length, 1);
	assert.equal(tile.querySelector(".pic-gone")!.textContent, `Bright · ${m.image_unavailable()}`);
});
