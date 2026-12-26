import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type Component } from "@earendil-works/pi-tui";
import { waitUi, type Question } from "../src/waitquestion.ts";
import { runWaitCommand } from "../src/waitcmd.ts";
import { settle } from "./fakes.ts";

const rpiv = "npm:@juicesharp/rpiv-ask-user-question@2.16.0";
function terminal(source = rpiv, mode = "tui", rows = 40) {
	let shown: Component | undefined, settle: (() => void) | undefined, answered = false;
	const ui = { select() {}, input() {}, confirm() {}, custom: (factory: Parameters<ExtensionContext["ui"]["custom"]>[0]) => new Promise((resolve) => {
		settle = () => { answered = false; shown = factory({ requestRender() {}, terminal: { rows } } as never, { fg: (_c: string, s: string) => s, bg: (_c: string, s: string) => s, bold: (s: string) => s } as never, {} as never, v => { answered = true; resolve(v); }) as Component; };
	}) };
	const statuses: [string, unknown][] = [];
	const w = waitUi({ events: { emit: (name: string, payload: unknown) => statuses.push([name, payload]), on: () => { throw new Error("wait cards have no inbound answer channel"); } }, getAllTools: () => source ? [{ name: "ask_user_question", sourceInfo: { source } }] as never : [] }, { mode, ui } as never);
	return { w, statuses, get answered() { return answered; }, mount(paint = true) { settle!(); if (paint) shown!.render(80); }, draw(width = 80) { return shown!.render(width); }, key(key: string) { shown!.handleInput!(key); } };
}
const q: Question = { lang: "en", header: "W1", tabs: { labels: ["W1 · Alpha", "W1 · Beta"], at: 0 }, question: "What you do: Verify the build.", options: [{ label: "Done", description: "Notify Alpha." }, { label: "Skip", description: "Confirm before skipping." }], text: "Write a reply." };

test("only a terminal with rpiv registered gets the local questionnaire; a same-named tool and an RPC host keep the old dialogs", () => {
	for (const [src, host] of [["", "tui"], ["npm:another-tool", "tui"], [rpiv, "rpc"]] as const) assert.equal(terminal(src, host).w.question, undefined);
	assert.ok(terminal().w.question);
});

test("wait cards grow past 70 percent only to show the first option when it fits", async () => {
	for (const width of [80, 120]) for (const length of [100, 160]) {
		const t = terminal(rpiv, "tui", 24), question = `［甲］ W1\n發生的事：${"發".repeat(length)}\n你要做的：${"做".repeat(length)}`;
		const done = t.w.question!({ ...q, question }, {}); t.mount(); const frame = t.draw(width);
		assert.ok(frame.length <= 24); assert.match(frame.join("\n"), /❯ 1\. Done/, `${width}x24, ${length}+${length}`);
		t.key("\r"); assert.deepEqual(await done, { kind: "option", answer: "Done" });
	}
});

test("two cards in twelve rows: a hidden wait option must be drawn before Enter or a digit can press it", async () => {
	for (const key of ["\r", "2"]) {
		const t = terminal(rpiv, "tui", 12), done = t.w.question!({ ...q, question: "長".repeat(500) }, {}); t.mount();
		assert.doesNotMatch(t.draw().join("\n"), /1\. Done|2\. Skip/); t.key(key); t.key(key);
		assert.equal(t.answered, false, "even two keys before paint only scroll");
		assert.match(t.draw().join("\n"), key === "2" ? /2\. Skip/ : /1\. Done/);
		t.key(key); assert.deepEqual(await done, { kind: "option", answer: key === "2" ? "Skip" : "Done" });
	}
});

test("no wait press before paint or on the enlarge frame, even for a reply or skip confirmation", async () => {
	for (const ask of [q, { ...q, editing: true, options: [] }, { ...q, confirm: true, text: undefined }]) {
		const t = terminal(), done = t.w.question!(ask, {}); t.mount(false); t.key("\r"); assert.equal(t.answered, false);
		assert.match(t.draw(16).join(""), /Enlarge/); t.key("2"); t.key("\r"); assert.equal(t.answered, false);
		t.key("\x1b"); assert.equal(await done, undefined);
	}
});

test("long wait cards fit the terminal and scroll to both ends", async () => {
	for (const rows of [24, 40]) {
		const t = terminal(rpiv, "tui", rows), done = t.w.question!({ ...q, question: "Start " + "長".repeat(900) + " end" }, {}); t.mount();
		assert.ok(t.draw().length <= rows); assert.match(t.draw().join("\n"), /Start/);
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
	t.key("\x1d"); assert.equal(t.draw().length, 1); t.key("1"); t.key("\x1d"); t.draw();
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
