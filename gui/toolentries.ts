import type { PackagePreview, Purpose, ToolboxError, ToolboxPackage, ToolboxRole, ToolboxRule, ToolboxSkill, ToolboxView } from "../src/contracts/toolbox.ts";
import { h, type Kid } from "./dom.ts";
import { getLocale } from "./paraglide/runtime.js";
import { m } from "./sentences.ts";
import { extraTitle, localWords, roleText, settingTitle } from "./toolcopy.ts";

import type { LoadedTarget } from "../src/contracts/loaded.ts";

/** Match a loaded file by its toolbox identity, not a label two entries might share. */
export function loadedEntry(v: ToolboxView, target: LoadedTarget) {
	const rows = entries(v, target.kind, "", []).filter(r => target.id ? key(r) === target.id : r.kind === "skills" && r.data.name === target.name && r.data.folder === target.folder);
	return rows.length === 1 ? rows[0] : undefined;
}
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
export const packageTitle = (name: string) => names.get(name)?.() || extraTitle(name) || name;
export const receiptTitle = (name: string) => {
	const setting = settingTitle(name);
	if (setting) return setting;
	const text = roleText(name)?.[0] || packageTitle(name);
	return text === name ? name : `${name} (${text})`;
};
export function title(row: Entry) {
	const { name } = row.data;
	if ("words" in row.data && row.data.words) return localWords(row.data.words)!.name;
	if (row.kind === "roles") return roleText(name)?.[0] || name;
	return "purpose" in row.data ? packageTitle(name) : name;
}
const credited = (text: string) => text.trim() ? m.tb_author_line({ text: text.trim() }) : m.tb_description();
export const description = (p: Purpose) => p.by === "sb" ? getLocale() === "zh-TW" ? p.zh : p.en : credited(p.text);
export function points(p: ToolboxPackage) {
	const words = localWords(p.notes?.words);
	if (words) return words.points ?? [words.line];
	return p.notes?.text.split(/\n+|(?<=[.!?。！？])\s+/).map(s => s.replace(/^\s*[-*#>\d.]+\s+/, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*`_]/g, "").trim()).filter(Boolean).slice(0, 4) ?? [];
}
export function line(row: Entry) {
	const d = row.data;
	if ("linked" in d && d.linked) return m.tb_linked();
	if (row.kind === "updates") {
		const p = row.data, first = points(p)[0];
		return localWords(p.notes?.words)?.line || (first ? credited(first) : m.tb_no_notes());
	}
	if ("words" in d && d.words) return localWords(d.words)!.line;
	if ("purpose" in d) return description(d.purpose);
	if ("original" in d) return credited(d.excerpt);
	if ("source" in d && d.source === "shipped") return roleText(d.name)?.[1] || credited(d.description);
	return credited(d.description || ("excerpt" in d ? d.excerpt : ""));
}
export const updates = (v: ToolboxView) => v.packages.filter(p => p.updatable && p.newer);
export const scopeName = (v: ToolboxView) => v.projects.find(p => p.id === v.project)?.name ?? m.tb_every();
const starterPackage = (p: ToolboxPackage) => p.protected || p.name === "pi-intercom";
export const canStart = (v: ToolboxView) => v.canInstall && !v.project && !v.rules.length && !Object.keys(v.tasks).length &&
	!v.warnings?.length && v.packages.every(starterPackage) && v.skills.every(s => v.packages.some(p => p.id === s.packageId && starterPackage(p))) &&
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
export const errors: Record<ToolboxError["error"], (() => string) | null> = {
	unreadable: null,
	filter: m.tb_filter, network: m.tb_network, not_found: m.tb_not_found, pi_version: m.tb_pi_version, space: m.tb_space, install: m.tb_problem,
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
export function picker(id: string, name: string, selected: string, items: [string, string, string?][], open: boolean, flip: () => void, choose: (value: string) => void) {
	const btn = button("tb-btn tb-pick", name, flip, id);
	btn.setAttribute("aria-expanded", String(open));
	const menu = open && h("div", { class: "tb-options" }, ...items.map(([value, text, hint]) => {
		const item = button("tb-option", text, () => choose(value), `${id}:${value}`);
		if (hint) item.append(label(hint));
		item.setAttribute("aria-pressed", String(value === selected)); return item;
	}));
	return h("div", { class: "tb-picker" }, btn, menu);
}
