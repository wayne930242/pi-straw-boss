import assert from "node:assert/strict";
import { test } from "node:test";
import type { Item } from "../src/items.ts";
import { El, page, sessionGlobals } from "./fake-dom.ts";

// What an agent read, shown in the log (gui/readcard.ts): a text file's first lines under its line, a picture as itself, and what stays closed.

sessionGlobals();
const root = new El("html"), mode = (name: "ade" | "dashboard") => void (root.dataset.mode = name);
Object.assign(page, { documentElement: root, createTextNode: (text: string) => String(text), createDocumentFragment: () => new El("#fragment") });
const { mountChat } = await import("../gui/chat.ts");
const { readOf } = await import("../gui/readcard.ts");
const { m } = await import("../gui/sentences.ts");

const lines = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `line ${from + i}`).join("\n");
const read = (n: string, path: string, more: object = {}) => ({ id: `c${n}`, name: "read", summary: path, args: JSON.stringify({ path, ...more }, null, 1) });
const says = (...tools: ReturnType<typeof read>[]): Item => ({ id: "a", kind: "assistant", text: "I look.", tools });
const got = (n: string, more: Partial<Item> = {}): Item => ({ id: `r${n}`, kind: "result", callId: `c${n}`, name: "read", text: lines(20), ...more });
const settle = () => new Promise((done) => setImmediate(done));

function log(items: Item[], { live, whole = {} }: { live?: "quiet"; whole?: Record<string, Item> } = {}) {
	const at = new El("div"), asked: string[] = [];
	page.body.replaceChildren(at);
	const chat = mountChat(at as never, { older: async () => ({ items: [] }), latest: async () => ({ items: [] }), entry: async (id: string) => (asked.push(id), whole[id]), pic: (id: string, n: number) => `pic/${id}/${n}` } as never, { who: () => ({ key: "k", name: "main", role: "main", mark: "idle" as const }), link: () => undefined, page: !live, ...(live && { live }) });
	chat.apply({ key: "k", reset: true, items });
	const cls = (name: string) => at.find((el) => el.classes.has(name));
	return { at, chat, asked, cls, peeks: () => cls("peek").map((p) => p.children.map((s) => s.textContent)), whole: () => cls("lines").filter((x) => !x.classes.has("peek"))[0]! };
}

for (const name of ["dashboard", "ade"] as const) test(`${name}: a text file shows its first eight lines, and the rest once it is opened`, async () => {
	mode(name);
	const path = "/work/north/harbor/billing/ledger.ts";
	const w = log([says(read("1", path, { offset: 120, limit: 40 })), got("1", { text: `${lines(20, 120)}\n\n[58 more lines in file. Use offset=160 to continue.]`, more: true, bytes: 9000 })], { whole: { r1: got("1", { text: lines(40, 120) }) } }), row = w.cls("act")[0]!;
	assert.deepEqual(w.peeks(), [lines(8, 120).split("\n")]);
	assert.deepEqual(w.cls("sum").map((s) => [s.textContent, s.getAttribute("title")]), [[`ledger.ts …/harbor/billing ${m.read_lines({ from: "120", to: "159" })}`, path]]);
	assert.ok(!row.textContent.includes('"path"') && !row.textContent.includes("more lines in file"), "neither the arguments nor pi's words to the model");
	assert.equal(row.hasAttribute("open"), false);
	assert.equal(w.whole().children.length, 20);
	w.cls("more")[0]!.click();
	await settle();
	assert.deepEqual([w.asked, w.whole().children.length, w.cls("more").length], [["r1"], 40, 0]);
	w.cls("peek")[0]!.click();
	assert.equal(row.hasAttribute("open"), true, "a press on the lines opens the card");
});

test("pictures read in one message stand side by side under their names, with none of the tool's words; one that comes later joins them and the others stay", () => {
	mode("dashboard");
	const up = "/var/folders/hs/x/T/pi-straw-boss-uploads/1798394856345-a3952fff-Screenshot.png", words = `Read image file ${up} [image/jpeg]\n[Image: original 1080x2404, displayed at 899x2000. Multiply coordinates by 1.20 to map to original image.]`;
	const w = log([says(read("1", up), read("2", "/tmp/b.png")), got("1", { text: words, images: 1 })]), names = () => w.cls("reads").map((g) => g.children.map((f) => f.textContent));
	assert.deepEqual(names(), [["Screenshot.png"]]);
	assert.ok(!w.at.textContent.includes("Multiply"));
	assert.equal(w.cls("sum")[0]!.textContent, "Screenshot.png");
	const first = w.cls("pic")[0];
	w.chat.apply({ key: "k", items: [got("2", { text: "Read image file", images: 1 })] } as never);
	assert.deepEqual(names(), [["Screenshot.png", "b.png"]]);
	assert.equal(w.cls("pic")[0], first, "what is loaded is not loaded again");
	assert.deepEqual(w.at.find((el) => el.tag === "img").map((i) => i.getAttribute("src")), ["pic/r1/0", "pic/r2/0"]);
});

test("what stays closed: files that hold secrets, long logs, more than two files in one message, and every text in Zen", () => {
	mode("dashboard");
	const shown = (path: string) => log([says(read("1", path)), got("1")]).peeks().length;
	const shut = ["/w/.env", ".env.production", "/h/.ssh/id_ed25519", "/w/server.pem", "/h/.pi/agent/auth.json", "/w/credentials.json", "/h/.aws/credentials", "/h/.netrc", "/w/client_secret.json", "/w/run.log", "/w/s.jsonl", "/w/package-lock.json"];
	assert.deepEqual(shut.filter(shown), []);
	assert.deepEqual(["/w/secretary.md", "/w/environment.ts", "/w/keys.md", "/w/tokens.md"].filter((p) => !shown(p)), []);
	assert.equal(log([says(read("1", "a.ts"), read("2", "b.ts")), got("1"), got("2")]).peeks().length, 2);
	assert.equal(log([says(read("1", "a.ts"), read("2", "b.ts"), read("3", "c.ts")), got("1"), got("2"), got("3")]).peeks().length, 0);
	const zen = log([says(read("1", "a.ts"), read("2", "b.png")), got("1"), got("2", { images: 1 })], { live: "quiet" });
	assert.deepEqual([zen.peeks().length, zen.cls("reads").length], [0, 1]);
});

test("a read that failed is open on its reason and shows no lines; one still running shows its name, and its lines once they come", () => {
	mode("dashboard");
	const w = log([says(read("1", "/w/gone.ts"), read("2", "/w/soon.ts")), got("1", { isError: true, text: "ENOENT: no such file" })]);
	assert.deepEqual([w.cls("act").map((r) => r.hasAttribute("open")), w.peeks().length], [[true, false], 0]);
	assert.ok(w.cls("act")[0]!.textContent.includes("ENOENT"));
	w.chat.apply({ key: "k", items: [got("2")] } as never);
	assert.deepEqual([w.cls("act").length, w.peeks().length], [2, 1]);
});

test("the name and the place are read from the path, whichever way the tool names it; arguments that were cut fall back to the line", () => {
	const of = (path: string, more: object = {}) => (({ name, dir, from, to }) => [name, dir, from, to])(readOf(read("1", path, more)));
	assert.deepEqual(of("src/a.ts"), ["a.ts", "src", undefined, undefined]);
	assert.deepEqual(of("/a.ts"), ["a.ts", "", undefined, undefined]);
	assert.deepEqual(of("/x/y/z/a.ts", { offset: 5 }), ["a.ts", "…/y/z", 5, undefined]);
	assert.deepEqual(of("a.ts", { limit: 9 }), ["a.ts", "", 1, 9]);
	assert.equal(readOf({ id: "1", name: "read", summary: "/w/b.ts", args: '{"file_path": "/w/lo', cut: true }).name, "b.ts");
	assert.equal(readOf({ id: "1", name: "read", summary: "", args: '{"file_path":"/w/c.ts"}' }).name, "c.ts");
});
