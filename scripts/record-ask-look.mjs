// From the repo root: node scripts/record-ask-look.mjs /path/to/@juicesharp/rpiv-ask-user-question
// Offline recorder only. Bundle the installed TypeScript (including rpiv-config), using this checkout's pi peers.
import { build } from "esbuild";
import { getKeybindings } from "@earendil-works/pi-tui";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { theme, sample } from "../tests/fixtures/ask-look/sample.ts";

const root = resolve(process.argv[2]), out = "tests/fixtures/ask-look";
if (JSON.parse(readFileSync(join(root, "package.json"))).version !== "2.16.0") throw Error("Expected rpiv-ask-user-question 2.16.0");
// 2.16.0 ships zh but not zh-TW. Supply Traditional strings through its optional i18n SDK, not by editing frames.
const tw = { "hint.enter": "Enter 選擇", "hint.navigate": "↑/↓ 移動", "hint.notes": "按 {key} 新增備註", "hint.tab": "Tab 切換問題", "hint.cancel": "Esc 取消", "hint.collapse": "{key} 收合", "hint.newline": "Shift+Enter 換行", "hint.clear": "Ctrl+U 清空", "review.heading": "檢查你的答案", "review.ready": "準備送出答案了嗎？", "review.global_hint": "按 {key} 新增備註", "submit.label": "送出答案", "submit.cancel": "取消" };
mkdirSync(out, { recursive: true });
copyFileSync(join(root, "LICENSE"), join(out, "LICENSE"));
const frames = {};
for (const lang of ["en", "zh-TW"]) {
	const { outputFiles } = await build({ entryPoints: [join(root, "state/questionnaire-session.ts")], format: "esm", platform: "node", bundle: true, write: false,
		plugins: [{ name: "peers", setup(b) {
			b.onResolve({ filter: /^(@earendil-works\/|typebox)/ }, ({ path }) => ({ path: import.meta.resolve(path), external: true }));
			b.onResolve({ filter: /^@juicesharp\/rpiv-i18n$/ }, () => ({ path: "locale", namespace: "record" }));
			b.onLoad({ filter: /.*/, namespace: "record" }, () => ({ contents: `export const scope = () => (key, fallback) => (${JSON.stringify(lang === "en" ? {} : tw)})[key] ?? fallback` }));
		} }],
	});
	const { QuestionnaireSession } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
	const { questions, type, draft } = sample(lang);
	for (const width of [80, 160]) for (const scene of ["single", "tabs", "four", "submit", "typing"]) {
		const qs = questions.slice(0, scene === "single" || scene === "typing" ? 1 : scene === "four" ? 4 : 3);
		const session = new QuestionnaireSession({ tui: { terminal: { columns: width, rows: 40 }, requestRender() {} }, theme, params: { questions: qs },
			itemsByTab: qs.map(q => [...q.options.map(o => ({ kind: "option", ...o })), { kind: "other", label: type }]), keybindings: getKeybindings(),
			collapseKey: "ctrl+]", notesKey: "n", rowBudget: n => n, done() {}, canReopenWhileHidden: false });
		const view = session.component;
		if (scene === "typing") { view.handleInput("3"); for (const ch of draft) view.handleInput(ch); }
		else if (scene === "submit") for (const _ of qs) view.handleInput("1");
		else if (qs.length > 1) view.handleInput("1");
		frames[`${lang}/${width}/${scene}`] = view.render(width).map(s => s.trimEnd());
	}
}
writeFileSync(join(out, "rpiv-2.16.0.json"), JSON.stringify(frames, null, 2) + "\n");
