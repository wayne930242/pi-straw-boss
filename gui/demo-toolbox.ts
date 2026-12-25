import type { PackagePreview, ToolboxError, ToolboxPackage, ToolboxView } from "../src/contracts/toolbox.ts";

// Demo-only fixtures for the toolbox sheets. Every call returns fresh rows for the switches.
export function demoToolbox(project?: string, paired = false): ToolboxView {
	const pack = (name: string, version: string, en: string, zh: string, extra: Partial<ToolboxPackage> = {}): ToolboxPackage => ({
		id: name, name, version, author: "River", scope: "user", installed: true, protected: false, state: "on", off: [], updatable: !project, override: false, purpose: { by: "sb", en, zh }, ...extra,
	});
	return {
		project, projects: [{ id: "canal", name: "Canal Site" }, { id: "orchard", name: "Orchard" }], canInstall: !paired,
		packages: [
			pack("pi-web-access", "0.48.0", "The agent can search the web and read documents.", "智慧體可以上網搜尋、讀取文件。", project ? { scope: "project", state: "off", override: true } : { newer: "0.49.0" }),
			pack("pi-code", "1.10.5", "The agent can follow project rules.", "智慧體可以遵守專案規則。", { state: "partial", off: [{ part: "extensions", path: "extensions/todo.ts" }] }),
			pack("pi-straw-boss", "0.190.0", "The agent can share work with other agents.", "智慧體可以和其他智慧體分工。", { protected: true }),
			pack("pi-anchorloop", "3.22.0", "The agent can run checks after each change.", "智慧體可以在每次修改後執行檢查。", { state: "off" }),
			{ ...demoPreview, id: "charts", installed: true, scope: "user", protected: false, state: "on", off: [], override: false, updatable: !project },
		],
		skills: [
			{ id: "coordinate", name: "coordinate", description: "Split work among agents.", packageId: "pi-straw-boss", folder: "skills/coordinate", on: true, scope: "user" },
			{ id: "review", name: "review", description: "Check a draft.", folder: "skills/review", on: false, scope: "user" },
		],
		rules: [{ id: "rules", name: "AGENTS.md", scope: "user", original: "pi/AGENTS.md.in", generated: true }],
		roles: [
			{ id: "worker", name: "worker", description: "Make a change and check it.", source: "shipped", model: "sample/fast", from: "agents" },
			{ id: "writer", name: "writer", description: "Write a draft.", source: "user", model: "sample/prose", from: "role" },
		],
		tasks: { coding: ["sample/precise", "sample/fast"] }, models: ["sample/fast", "sample/precise", "sample/prose"],
		revision: "demo-1", changed: [], elsewhere: [], question: { idle: 2, busy: 1, agents: [{ name: "main", busy: false }, { name: "review", busy: false }, { name: "images", busy: true }] },
	};
}
export const demoPreview: PackagePreview = { name: "sample-charts", version: "1.2.3", author: "Lee", purpose: { by: "author", text: "Draw a chart from a table." }, downloads: 17520 };
export const demoInstallFailure: ToolboxError = { error: "network", reason: "ECONNRESET downloading sample-charts" };
