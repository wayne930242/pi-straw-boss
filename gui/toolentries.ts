import type { PackagePreview, Purpose, ToolboxError, ToolboxPackage, ToolboxRole, ToolboxRule, ToolboxSkill, ToolboxView } from "../src/contracts/toolbox.ts";
import { h, type Kid } from "./dom.ts";
import { getLocale } from "./paraglide/runtime.js";
import { m } from "./sentences.ts";

export const kinds = { packages: m.tb_packages, skills: m.tb_skills, rules: m.tb_rules, roles: m.tb_roles, updates: m.tb_updates };
export type Kind = keyof typeof kinds;
export type Entry = { kind: "packages" | "updates"; data: ToolboxPackage } | { kind: "preview"; data: PackagePreview } |
	{ kind: "roles"; data: ToolboxRole } | { kind: "skills"; data: ToolboxSkill } | { kind: "rules"; data: ToolboxRule };
export const key = (row: Entry) => "id" in row.data ? row.data.id : `npm:${row.data.name}`;
const names = new Map<string, () => string>([
	["@pify/memory", m.tb_memory], ["pi-web-access", m.tb_web], ["cc-safety-net", m.tb_protect], ["@juicesharp/rpiv-ask-user-question", m.tb_ask],
	["pi-todo-ledger", m.tb_todo], ["pi-straw-boss", m.tb_boss], ["pi-better-show", m.tb_show], ["pi-robot-hand", m.tb_hand],
	["pi-todo-monitor", m.tb_watch], ["pi-codex-image-gen", m.tb_draw], ["pi-mcp-adapter", m.tb_services], ["pi-anchorloop", m.tb_workflow],
]);
const roles = new Map<string, () => string>([["worker", m.tb_worker], ["reviewer", m.tb_review], ["writer", m.tb_writer]]);
export const packageTitle = (name: string) => names.get(name)?.() || name;
export function title(row: Entry) {
	const { name } = row.data;
	if (row.kind === "roles") return roles.get(name)?.() || name;
	return "purpose" in row.data ? packageTitle(name) : name;
}
export const description = (p: Purpose) => p.by === "sb" ? getLocale() === "zh-TW" ? p.zh : p.en : p.text.trim() || m.tb_description();
export function line(row: Entry) {
	const d = row.data;
	if (row.kind === "updates") return `${row.data.version} → ${row.data.newer}`;
	if ("purpose" in d) return description(d.purpose);
	if ("original" in d) return d.original;
	return d.description.trim() || m.tb_description();
}
export const updates = (v: ToolboxView) => v.packages.filter(p => p.updatable && p.newer);
export const scopeName = (v: ToolboxView) => v.projects.find(p => p.id === v.project)?.name ?? m.tb_every();
export const canStart = (v: ToolboxView) => v.canInstall && !v.project && !v.rules.length && !Object.keys(v.tasks).length &&
	v.packages.every(p => p.protected) && v.skills.every(s => v.packages.some(p => p.id === s.packageId && p.protected)) &&
	v.roles.every(r => r.source === "shipped" && r.from !== "agents");
export function entries(v: ToolboxView, kind: Kind, query: string, found: PackagePreview[]): Entry[] {
	const rows: Entry[] = kind === "updates" ? updates(v).map(data => ({ kind, data })) : kind === "packages" ? v.packages.map(data => ({ kind, data })) :
		kind === "roles" ? v.roles.map(data => ({ kind, data })) : kind === "skills" ? v.skills.map(data => ({ kind, data })) : v.rules.map(data => ({ kind, data }));
	if (!query) {
		if (kind === "packages" && v.project) {
			const here = (r: Entry) => r.kind === "packages" && r.data.scope === "project" && !r.data.override;
			return [...rows.filter(here), ...rows.filter(r => !here(r))];
		}
		return rows;
	}
	const words = query.toLowerCase().replace(/^npm:/, "").split(/\s+/);
	const shown = rows.filter(row => {
		const d = row.data;
		if (kind === "packages" && found.some(p => p.name === d.name)) return true;
		const haystack = [title(row), d.name, line(row), "model" in d && d.model, "version" in d && `${d.name}@${d.version}`].filter(Boolean).join(" ").toLowerCase();
		return words.every(w => haystack.includes(w));
	});
	if (kind === "packages") for (const data of found) if (!v.packages.some(p => p.name === data.name)) shown.push({ kind: "preview", data });
	return shown;
}
export const errors: Record<ToolboxError["error"], () => string> = {
	network: m.tb_network, not_found: m.tb_not_found, pi_version: m.tb_pi_version, space: m.tb_space, install: m.tb_problem,
	refused: m.tb_refused, invalid: m.tb_invalid, conflict: m.tb_conflict, unavailable: m.tb_unavailable,
};
export function button(cls: string, text: string, click: () => void, id = cls) {
	const b = h("button", { type: "button", class: cls, "data-focus": id }, text);
	b.onclick = click;
	return b;
}
export function toggle(label: string, on: boolean, click: () => void, id: string) {
	const b = button("tb-switch", "", click, id);
	b.setAttribute("role", "switch"); b.setAttribute("aria-label", label); b.setAttribute("aria-checked", String(on));
	b.append(h("span", null));
	return b;
}
export const group = (...kids: Kid[]) => h("div", { class: "tb-line" }, ...kids);
export const note = (text: string) => h("p", null, text);
export const label = (text: string) => h("small", null, text);
export const fact = (name: string, text?: string) => text && h("div", null, h("dt", null, name), h("dd", null, text));
export function picker(id: string, name: string, selected: string, items: [string, string][], open: boolean, flip: () => void, choose: (value: string) => void) {
	const btn = button("tb-btn tb-pick", name, flip, id);
	btn.setAttribute("aria-expanded", String(open));
	const menu = open && h("div", { class: "tb-options" }, ...items.map(([value, text]) => {
		const item = button("tb-option", text, () => choose(value), `${id}:${value}`);
		item.setAttribute("aria-pressed", String(value === selected)); return item;
	}));
	return h("div", { class: "tb-picker" }, btn, menu);
}
