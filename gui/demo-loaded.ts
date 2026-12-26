import type { LoadedGroup, LoadedList, LoadedRow } from "../src/contracts/loaded.ts";
import type { Net, Unit } from "../src/contracts/snapshot.ts";
import type { Item } from "../src/items.ts";
import { demoToolbox } from "./demo-toolbox.ts";
import type { Reading } from "./loaded.ts";

/** ?loaded=info|list|rule|skill|compacted|old|phone (or 11a–11g). */
export const sampleOf = (s: string) => new Map(["info", "list", "rule", "skill", "compacted", "old", "phone"].map((v, i) => ["11" + "abcdefg"[i], v])).get(s) ?? s;
export const billing = "ade/loaded";
export function loadedNet(): Net {
	const unit = (key: string, name: string, mark: Unit["mark"] = "idle"): Unit => ({ id: key, key, name, mark, control: true, role: "main", subs: [] });
	const main = unit(billing, "帳單捨入修正", "working");
	main.subs = [unit("ade/test", "帳單測試", "working"), unit("ade/review", "差異審查")].map(u => ({ ...u, role: "subagent" }));
	const project = (id: string, label: string, units: Unit[]): Net["bases"][number] => ({ id, label, mark: "working", tower: null, outposts: [], outside: [], tabs: [{ id: id + ":1", label: "", units }] });
	return { link: { allies: [], alerts: [], units: [], confirms: [] }, bases: [project("harbor", "Harbor API", [main, unit("ade/queue", "重送佇列", "working"), unit("ade/index", "搜尋索引")]),
		project("light", "Lighthouse Web", [{ ...unit("ade/check", "結帳流程驗收"), rest: { why: "you" } }, unit("ade/cache", "快取層改寫", "working"), unit("ade/login", "登入頁調整", "done")]),
		project("data", "Orchard Data", [unit("ade/tasks", "夜間匯入", "working"), unit("ade/fields", "報表欄位"), unit("ade/title", "標題清理")]),
		project("app", "Courier App", [unit("ade/push", "推播設定", "working"), unit("ade/draft", "離線草稿")])],
		plain: [{ id: "dev", ws: "harbor", name: "開發伺服器" }] };
}
export function loadedHistory(sample: string): Item[] {
	const compacted = sample === "compacted";
	return [compacted ? { id: "c", kind: "divider", type: "compaction", tokens: 124000 } : { id: "u", kind: "user", text: "同一張帳單，明細加總和總額差一元。先找原因，再修。" },
		{ id: "a", kind: "assistant", model: "Claude Opus 5.6", ctx: compacted ? 63000 : 124000, text: "差額來自捨入的順序。已改成先逐列捨入，再加總。", tools: [{ name: "bash", id: "test", summary: "npm test -- rounding", args: '{"command":"npm test -- rounding"}' }] }];
}
export function demoReading(sample: string): Reading {
	const after = sample === "compacted", at = 183616, window = 200000;
	const labels = async (project?: string) => demoToolbox(project);
	const row = (kind: LoadedRow["kind"], name: string, tokens: number, preview?: string, more: Partial<LoadedRow> = {}): LoadedRow => ({ kind, id: name, name, tokens, preview, ...more });
	const group = (kind: LoadedGroup["kind"], rows: LoadedRow[]): LoadedGroup => ({ kind, rows, tokens: rows.reduce((n, r) => n + r.tokens, 0) });
	const talk = group("talk", after ? [row("assistant", "recent", 19700), row("summary", "summary", 4200, "目標：同一張帳單，明細加總和總額差一元。已完成：明細先逐列捨入，再加總，12 個測試都通過。還沒決定：稅額要不要也逐列捨入。", { time: new Date().setHours(14, 32, 0, 0) })] :
		[row("result", "result", 67800), row("assistant", "assistant", 15200), row("user", "user", 1900)]);
	const packages = demoToolbox().packages, top = ["pi-team-work", "pi-todo-ledger", "pi-web-access", "pi-todo-monitor"];
	const tools = group("tools", [...top, ...packages.map(p => p.name).filter(n => !top.includes(n))].map((name, i) => {
		const p = packages.find(p => p.name === name)!;
		return row("package", name, [5200, 4100, 3600, 3100][i] ?? (i < 8 ? 615 : 614), p.purpose.by === "sb" ? p.purpose.en : name, { source: `npm:${name}`, target: { kind: "packages", name, id: p.id } });
	}));
	const skill = (name: string, n: number, text: string) => row("skill", name, n, text, { target: { kind: "skills", name, folder: `skills/${name}` } });
	const skills = group("skills", [skill("ego-browser", 240, "When you need a browser, read this Skill by default. Use it to open and operate websites, fill forms, click buttons, take screenshots, extract page data, sign in…"), skill("prose-style", 190, "Write in your style."),
		...Array.from({ length: 50 }, (_, i) => row("skill", `sample-${i + 1}`, i < 20 ? 108 : 107, `Skill ${i + 1}`))]);
	const rules = group("rules", [row("rule", "AGENTS.md", 2400, "Use the user's language; write prompts and agent instructions in English. Explain non-obvious decisions, report material problems promptly, and state expected behavior directly.", { source: "~/.pi/agent/AGENTS.md", target: { kind: "rules", name: "AGENTS.md", id: "rule-0" } }),
		row("rule", "Harbor API 的約定", 1000, "Run the rounding tests.", { source: "~/work/harbor/AGENTS.md", target: { kind: "rules", name: "AGENTS.md", id: "harbor-rule", project: "harbor" } })]);
	const extras = group("extensions", [row("extension", "memory-context", 2000, "Read the project notes.", { source: "memory-context" }), row("extension", "straw-tower", 1100, "Review the rounding tests.", { source: "straw-tower" })]);
	const groups: LoadedGroup[] = [talk, tools, skills, rules, extras, { kind: "rest", tokens: 2200, rows: [] }].sort((a, b) => b.tokens - a.tokens) as LoadedGroup[];
	const result: LoadedList = { groups, total: groups.reduce((n, g) => n + g.tokens, 0), window, at, estimated: after };
	const folds = new Map([["rule", ["rules", "AGENTS.md"]], ["phone", ["rules"]], ["skill", ["skills", "ego-browser"]], ["compacted", ["talk", "summary"]]]).get(sample);
	return { labels, at, window, folds, files: [["src/billing/rounding.ts", 4, 3], ["tests/rounding.test.ts", 8, 0]], async read(_, id) {
		if (sample === "old" || sample === "bridge") return { old: sample === "old" ? "pi" : "bridge" };
		if (!id) return result;
		const text = groups.flatMap(g => g.rows).find(r => r.id === id)?.preview;
		return text ? { text, cut: false } : undefined;
	} };
}
