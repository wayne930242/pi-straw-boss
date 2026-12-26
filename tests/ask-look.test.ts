import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { sample, theme } from "./fixtures/ask-look/sample.ts";
import { askEditor, AskPage, drawAsk, typeLabel } from "../src/asklook.ts";

// Record with scripts/record-ask-look.mjs, never import rpiv from the extension or the test run.
const frames: Record<string, string[]> = JSON.parse(readFileSync(new URL("./fixtures/ask-look/rpiv-2.16.0.json", import.meta.url), "utf8"));
for (const lang of ["en", "zh-TW"] as const) for (const width of [80, 160]) for (const scene of ["single", "tabs", "four", "submit", "typing"]) {
	const name = `${lang}/${width}/${scene}`;
	test(`rpiv 2.16.0 line structure, text and theme: ${name}`, () => {
		const { questions, draft } = sample(lang), zh = lang === "zh-TW", review = scene === "submit", typing = scene === "typing";
		const tabs = scene === "single" || typing ? undefined : questions.slice(0, scene === "four" ? 4 : 3).map((q, i) => ({ label: q.header, answered: review || !i }));
		const common = { lang, tabs, at: review ? 3 : 1, submit: !!tabs, index: typing ? 2 : 0, notes: true };
		const input = askEditor({ terminal: { rows: 40 }, requestRender() {} } as never, theme); input.setText(draft);
		const q = questions[tabs ? 1 : 0];
		const lines = drawAsk(theme, width, 40, new AskPage(), review ? {
			...common, review: tabs!.map(({ label }) => ({ label, answer: q.options[0].label })),
			prompt: zh ? "準備送出答案了嗎？" : "Ready to submit your answers?", actions: zh ? ["送出答案", "取消"] : ["Submit answers", "Cancel"],
		} : { ...common, ...q, options: [...q.options, { label: typeLabel(lang) }], input: typing ? input : undefined });
		assert.deepEqual(lines.map(s => s.trimEnd()), frames[name]);
	});
}

test("overflow follows focus, keeps a short heading and the active tab, and never clips a body row", () => {
	const tabs = Array.from({ length: 40 }, (_, i) => ({ label: `Q${i + 1}` })), options = tabs.map(({ label }) => ({ label, description: "漢字".repeat(15) }));
	const page = new AskPage(); page.scroll = undefined;
	for (const width of [1, 2, 12, 25, 50, 80]) {
		const lines = drawAsk(theme, width, 15, page, { tabs, at: 21, lang: "en", submit: true, question: "Heading", options, index: 32 });
		assert.ok(lines.length <= 15 && lines.every(s => visibleWidth(s) <= width));
		if (page.fits) for (const s of ["22/41", "Q22", "Heading", "❯ 33. Q33", "PgUp/PgDn"]) assert.ok(lines.join("\n").includes(s), s);
	}
});
