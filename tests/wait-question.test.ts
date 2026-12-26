import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type Component } from "@earendil-works/pi-tui";
import { waitUi, type Question } from "../src/waitquestion.ts";
import { runWaitCommand } from "../src/waitcmd.ts";
import { settle } from "./fakes.ts";

const rpiv = "npm:@juicesharp/rpiv-ask-user-question@2.16.0";
function terminal(source = rpiv, mode = "tui", rows = 40) {
	let shown: Component | undefined, settle: (() => void) | undefined;
	const ui = { select() {}, input() {}, confirm() {}, custom: (factory: Parameters<ExtensionContext["ui"]["custom"]>[0]) => new Promise((resolve) => {
		settle = () => { shown = factory({ requestRender() {}, terminal: { rows } } as never, { fg: (_c: string, s: string) => s, bg: (_c: string, s: string) => s, bold: (s: string) => s } as never, {} as never, resolve) as Component; };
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

test("long wait cards stay within 70 percent of the terminal and scroll to both ends", async () => {
	for (const rows of [24, 40]) {
		const t = terminal(rpiv, "tui", rows), done = t.w.question!({ ...q, question: "Start " + "長".repeat(900) + " end" }, {}); t.mount();
		assert.ok(t.draw().length <= Math.floor(rows * .7)); assert.match(t.draw().join("\n"), /Start/);
		for (let i = 0; i < 8; i++) t.key("\x1b[6~"); assert.match(t.draw().join("\n"), /Type something/);
		for (let i = 0; i < 8; i++) t.key("\x1b[5~"); assert.match(t.draw().join("\n"), /Start/); t.key("\x1b"); await done;
	}
});

test("wait drafts follow tower and card across tab changes and a neighbouring close; Esc prints unsent words locally", async () => {
	const t = terminal(), notices: string[] = [], requests: unknown[] = [];
	const towers = ["Alpha", "Beta", "Gamma"].map(label => ({ workspace: label, label, waits: [{ id: "W1", text: "Act", at: "2026-12-25", state: "open", card: { type: "action", do: "Act" } }] }));
	const done = runWaitCommand("", { lang: "en", interactive: true, own: undefined, ui: t.w, here: fn => fn(), now: Date.now,
		tell: msg => notices.push(msg), ask: async r => { requests.push(r); return { ok: true, towers: structuredClone(towers) }; },
		memory: async () => { throw Error("no press"); }, tabs: async () => [], workspaces: async () => [], focus: async () => {} });
	const mount = async () => { await settle(); t.mount(); return t.draw().join("\n"); };
	await mount(); t.key("\x1b[A"); t.key("Alpha draft"); t.key("\x1b[A"); t.key("\t"); assert.doesNotMatch(await mount(), /Alpha draft/);
	t.key("\x1b[A"); t.key("Beta draft"); t.key("\x1b[B"); towers.pop(); t.key("\x1b[Z");
	const frame = await mount(); assert.match(frame, /Alpha draft/); assert.doesNotMatch(frame, /Beta draft/); assert.deepEqual(notices, []);
	t.key("\x1b"); await done; assert.match(notices.join("\n"), /not sent[\s\S]*Alpha draft[\s\S]*Beta draft/i); assert.doesNotMatch(JSON.stringify(requests), /draft/);
});

test("leaving the editor by arrow keeps activity until the draft is cleared", async () => {
	const t = terminal(), activity: boolean[] = [], done = t.w.question!(q, { activity: editing => activity.push(editing) }); t.mount();
	t.key("3"); t.key("draft"); t.key("\x1b[A"); assert.equal(activity.at(-1), true);
	t.key("\x1b[B"); t.key("\x15"); t.key("\x1b[A"); assert.equal(activity.at(-1), false);
	t.key("\x1b"); await done;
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
