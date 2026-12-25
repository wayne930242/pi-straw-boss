import { FULL_STARTER, type PackagePreview, type ToolboxError, type ToolboxPackage, type ToolboxView } from "../src/contracts/toolbox.ts";
import { purpose } from "../src/toolbox/purposes.ts";
import type { mountToolbox, Send, ToolDeps } from "./toolbox.ts";

export const demoPreview: PackagePreview = { name: "sample-charts", version: "1.2.3", author: "Lee", purpose: { by: "author", text: "Draw a chart from a table." }, downloads: 17520 };
export const demoInstallFailure: ToolboxError = { error: "network", reason: "ECONNRESET downloading sample-charts" };
const web: PackagePreview = { name: "pi-web-access", version: "0.49.0", author: "Nico Bailon", downloads: 760000, purpose: purpose("pi-web-access", "") };
const catalog = [web, demoPreview, { ...demoPreview, name: "sample-web-docs", purpose: { by: "author" as const, text: "Find documentation on the web." } }, { ...demoPreview, name: "sample-web-reader", purpose: { by: "author" as const, text: "Read articles from a web page." } }];
const pack = (name: string, version = "1.0.0", extra: Partial<ToolboxPackage> = {}): ToolboxPackage => ({
	id: name, name, version, author: "River", scope: "user", installed: true, protected: false, state: "on", off: [], updatable: true, override: false, purpose: purpose(name, ""), ...extra,
});
export function demoToolbox(project?: string, paired = false): ToolboxView {
	const packages = [
		pack("@pify/memory", "0.14.1", { author: "Pify maintainers" }),
		pack(web.name, "0.48.0", { author: web.author, ...(project ? { scope: "project", state: "off", override: true } : { newer: web.version }) }),
		pack("cc-safety-net", "2.11.0", { newer: "2.11.1", author: "J Liew" }), pack("@juicesharp/rpiv-ask-user-question"), pack("pi-todo-ledger"),
		pack("pi-straw-boss", "0.190.0", { protected: true }), pack("pi-better-show"), pack("pi-robot-hand"), pack("pi-todo-monitor"),
		pack("pi-codex-image-gen", "0.3.4"), pack("pi-mcp-adapter", "7.0.0", { newer: "7.0.1" }), pack("pi-team-work"), pack("pi-anchorloop", "3.22.0"),
		pack("pi-claude-bridge"), pack("pi-intercom"), pack("pi-code", "1.10.5", { state: "partial", off: [{ part: "extensions", path: "extensions/todo.ts" }] }),
		pack("local-notes", undefined, { version: undefined, updatable: false, author: undefined }), pack(demoPreview.name, demoPreview.version, { ...demoPreview, id: "charts" }),
	];
	if (project) for (const p of packages) {
		if (["pi-team-work", "pi-mcp-adapter"].includes(p.name)) p.scope = "project";
		else p.updatable = false;
	}
	const models = ["sample/fast", "sample/precise", "sample/prose", "sample/research", "sample/vision"];
	const descriptions: Record<string, string> = { scout: "Trace the code before making changes.", planner: "Make a plan.", designer: "Draw the screen.", worker: "Make a change and check it.", reviewer: "Check a change for mistakes.", writer: "Write a draft.", reader: "Read a draft with fresh eyes.", "visual-tester": "Check the result in a browser.", "media-tester": "Check the timing of audio and video." };
	return {
		project, projects: [{ id: "canal", name: "Canal Site" }, { id: "orchard", name: "Orchard" }], canInstall: !paired, packages,
		skills: [
			{ id: "coordinate", name: "coordinate", description: "Split work among agents.", packageId: "pi-straw-boss", folder: "skills/coordinate", on: true, scope: "user" },
			{ id: "review", name: "review", description: "Check a draft.", folder: "skills/review", on: false, scope: "user" },
			{ id: "web", name: "web", description: "Find a source.", packageId: web.name, folder: "skills/web", on: true, scope: "user" },
		],
		rules: ["AGENTS.md", "browser.md", "ui-design.md", "dependencies.md", "typescript.md"].map((name, i) => ({ id: `rule-${i}`, name, scope: "user", original: i ? `rules/${name}` : "pi/AGENTS.md.in", generated: !i })),
		roles: Object.entries(descriptions).map(([name, description], i) => ({ id: name, name, description, source: "shipped", model: models[i % 3], from: "agents" })),
		tasks: { coding: ["sample/precise", "sample/fast"] }, models,
		revision: "demo-1", changed: [], elsewhere: [], question: { idle: 2, busy: 1, agents: [{ name: "main", busy: false }, { name: "review", busy: false }, { name: "images", busy: true }] },
	};
}

// ?toolbox=first|install|failure|loading|changed|paired. All edits live only in this demo page.
export function toolboxDemo(mount: typeof mountToolbox, deps: ToolDeps, sample: string | null) {
	const scopes = new Map<string, ToolboxView>();
	let backup: ToolboxView | undefined, revision = 1, fail = sample === "failure", elsewhere = sample === "changed";
	const send: Send = async a => {
		const scope = a.project ?? "";
		if (!scopes.has(scope)) {
			const data = demoToolbox(a.project, sample === "paired");
			if (sample === "first") Object.assign(data, { packages: data.packages.filter(p => p.protected), skills: [], rules: [], tasks: {}, models: [], roles: [] });
			if (sample === "install" || sample === "failure") data.packages = data.packages.filter(p => p.name !== web.name);
			scopes.set(scope, data);
		}
		let data = scopes.get(scope)!;
		const before = structuredClone(data), changed: string[] = [];
		const add = (name: string, preview?: PackagePreview) => {
			if (data.packages.some(p => p.name === name)) return;
			data.packages.push(pack(name, preview?.version, { ...preview, scope: scope ? "project" : "user" })); changed.push(name);
		};
		let editorPath: string | undefined, external: string[] = [];
		switch (a.op) {
			case "read":
				if (sample === "loading" && !a.revision) await new Promise(r => setTimeout(r, 5000));
				if (elsewhere && a.revision) {
					elsewhere = false; const p = data.packages.find(p => p.name === "pi-codex-image-gen")!;
					p.state = "off"; external = [p.name]; data.revision = `demo-${++revision}`;
				}
				break;
			case "check": break;
			case "lookup": return catalog.find(p => a.source.replace(/^npm:/, "").split("@")[0] === p.name) ?? { error: "not_found", reason: "404 Not Found" };
			case "search": return { results: catalog.filter(p => p.name.includes(a.query.toLowerCase())) };
			case "install": {
				if (fail) { fail = false; return { ...demoInstallFailure, reason: "npm error code ECONNRESET" }; }
				const preview = catalog.find(p => `${p.name}@${p.version}` === a.source)!;
				add(preview.name, preview); break;
			}
			case "full": for (const name of FULL_STARTER) if (a.workflow || name !== "pi-anchorloop") add(name); break;
			case "undo":
				if (!backup || backup.project !== data.project || a.undo !== data.revision) return { error: "conflict", reason: "The entry has changed." };
				changed.push(...data.changed); data = backup; scopes.set(scope, data); backup = undefined; break;
			case "reload": data.question.pass = "demo"; break;
			case "edit": editorPath = data.rules.find(r => r.id === a.id)?.original ?? `roles/${a.id}.md`; break;
			case "model": { const r = data.roles.find(r => r.id === a.id)!; r.model = a.model; changed.push(r.name); break; }
			case "skill": { const s = data.skills.find(s => s.id === a.id)!; s.on = a.on; changed.push(s.name); break; }
			case "update": case "updateAll":
				for (const p of data.packages) if (p.updatable && p.newer && (!("id" in a) || a.id === p.id)) { p.version = p.newer; delete p.newer; changed.push(p.name); }
				break;
			case "switch": case "remove": case "inherit": {
				const p = data.packages.find(p => p.id === a.id)!;
				if (a.op === "remove") data.packages.splice(data.packages.indexOf(p), 1);
				else if (a.op === "inherit") Object.assign(p, { state: "on", override: false, scope: "user" });
				else if (a.op === "switch") {
					if (scope && p.scope === "user") Object.assign(p, { override: true, scope: "project" });
					p.state = a.on ? p.off.length ? "partial" : "on" : "off";
				}
				changed.push(p.name); break;
			}
		}
		if (changed.length) {
			if (a.op !== "undo") backup = before;
			data.changed = changed; data.revision = `demo-${++revision}`; delete data.question.pass;
		}
		const skills = data.skills.filter(s => !s.packageId || data.packages.some(p => p.id === s.packageId && p.state !== "off"));
		return structuredClone({ ...data, skills, editorPath, elsewhere: external, changed, undo: changed.length && backup ? data.revision : undefined });
	};
	return mount(deps, send);
}
