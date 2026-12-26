import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type Component } from "@earendil-works/pi-tui";
import { waitUi, type Question } from "../src/waitquestion.ts";

const rpiv = "npm:@juicesharp/rpiv-ask-user-question@2.16.0";
function terminal(source = rpiv, mode = "tui") {
	let shown: Component | undefined, settle: (() => void) | undefined;
	const ui = { select() {}, input() {}, confirm() {}, custom: (factory: Parameters<ExtensionContext["ui"]["custom"]>[0]) => new Promise((resolve) => {
		settle = () => { shown = factory({ requestRender() {}, terminal: { rows: 40 } } as never, { fg: (_c: string, s: string) => s, bg: (_c: string, s: string) => s, bold: (s: string) => s } as never, {} as never, resolve) as Component; };
	}) };
	const statuses: [string, unknown][] = [];
	const w = waitUi({ events: { emit: (name: string, payload: unknown) => statuses.push([name, payload]), on: () => { throw new Error("wait cards have no inbound answer channel"); } }, getAllTools: () => source ? [{ name: "ask_user_question", sourceInfo: { source } }] as never : [] }, { mode, ui } as never);
	return { w, statuses, mount() { settle!(); }, draw(width = 80) { return shown!.render(width); }, key(key: string) { shown!.handleInput!(key); } };
}
const q: Question = { lang: "en", header: "W1", tabs: { labels: ["W1 · Alpha", "W1 · Beta"], at: 0 }, question: "What you do: Verify the build.", options: [{ label: "Done", description: "Notify Alpha." }, { label: "Skip", description: "Confirm before skipping." }], text: "Write a reply." };

test("only a terminal with rpiv registered gets the local questionnaire; a same-named tool and an RPC host keep the old dialogs", () => {
	for (const [src, host] of [["", "tui"], ["npm:another-tool", "tui"], [rpiv, "rpc"]] as const) assert.equal(terminal(src, host).w.question, undefined);
	assert.ok(terminal().w.question);
});

test("wrap into the inline editor, type digits, leave and return, collapse and restore without acting", async () => {
	const t = terminal(), ask = t.w.question!, done = ask(q, {}); t.mount();
	t.key("\x1b[A"); assert.match(t.draw().join("\n"), /❯ 3\. .*\x1b_pi:c/);
	t.key("\r"); t.key("1"); t.key("\x1b[A"); assert.match(t.draw().join("\n"), /❯ 2\. Skip[\s\S]*3\. 1/);
	t.key("\x1d"); assert.equal(t.draw().length, 1); t.key("1"); t.key("\x1d");
	t.key("\x1b[B"); t.key("\x15"); t.key("Hold"); t.key("\r"); assert.deepEqual(await done, { kind: "text", answer: "Hold" });
	const blank = ask({ ...q, tabs: undefined, options: [], editing: true }, {}); t.mount(); t.key("\r");
	assert.deepEqual(await blank, { kind: "text", answer: "" }, "a skip reason is optional");
});

test("real component: tabs, described options, keyboard selection and the typed row; no key after abort can settle a card", async () => {
	const t = terminal(), ask = t.w.question!;
	const first = ask(q, {}); t.mount();
	assert.deepEqual(t.statuses, [["herdr:blocked", { active: true, label: "Waiting for your answer" }]]);
	const screen = t.draw().join("\n");
	for (const s of ["─".repeat(80), "□ W1 · Alpha", "□ W1 · Beta", "What you do:", "❯ 1. Done", "Notify Alpha.", "Type something.", "Tab to switch questions"]) assert.ok(screen.includes(s), s);
	assert.match(screen, /Type something\.\n\n─/, "the inline sentinel has no extra description row");
	t.key("\t"); assert.deepEqual(await first, { kind: "tab", at: 1 }); assert.deepEqual(t.statuses.at(-1), ["herdr:blocked", { active: false }]);
	const second = ask(q, {}); t.mount(); t.key("\x1b[B"); t.key("\r");
	assert.deepEqual(await second, { kind: "option", answer: "Skip" });
	const text = ask({ ...q, lang: "zh-TW" }, {}); t.mount(); assert.match(t.draw().join("\n"), /自行輸入/);
	t.key("3"); t.key("等明天");
	for (const width of [1, 2, 6, 30]) assert.ok(t.draw(width).every((s) => visibleWidth(s) <= width), `render fits ${width} cols`);
	t.key("\r"); assert.deepEqual(await text, { kind: "text", answer: "等明天" });
	for (const beforeMount of [false, true]) {
		const ac = new AbortController(), leaving = ask(q, { signal: ac.signal });
		if (beforeMount) ac.abort(); t.mount(); ac.abort(); t.key("\r"); assert.equal(await leaving, undefined);
	}
});
