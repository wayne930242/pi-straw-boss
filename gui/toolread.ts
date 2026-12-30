import { FULL_STARTER, type Purpose, type ToolboxError, type ToolboxRequest, type ToolboxView } from "../src/contracts/toolbox.ts";
import { h, type Kid } from "./dom.ts";
import { getLocale } from "./paraglide/runtime.js";
import { m } from "./sentences.ts";
import { button, description, errors, fact, group, key, label, line, note, packageTitle, picker, points, scopeName, title, toggle, type Entry } from "./toolentries.ts";
import { modelName, provider, roleText, taskNote } from "./toolcopy.ts";

export interface Actions {
	change(ask: ToolboxRequest): void;
	pending?: ToolboxRequest;
	local: boolean;
	menu?: string;
	flip(id: string): void;
}
export function failure(error: ToolboxError, retry: () => void, dismiss: (() => void) | undefined, install = false, write = false) {
	const message = errors[error.error]?.() ?? m.tb_unread({ files: error.reason });
	return h("section", { class: "tb-error", role: "alert" },
		group(h("h3", null, install ? m.tb_failed() : message), h("b", null, m.ade_tag_error())),
		install && note(message), write && !install && error.error !== "unavailable" && note(m.tb_unsaved()), error.error !== "unreadable" && error.reason && note(`${m.ade_raw()} · ${error.reason}`),
		group(error.error !== "filter" && button("tb-need tb-retry", m.ade_retry(), retry), dismiss && button("tb-quiet", install ? m.tb_skip() : m.close(), dismiss)));
}
export function switchFor(row: Entry, a: Actions, detail = false) {
	const id = key(row), which = `${detail ? "detail" : "row"}:${id}`;
	if (row.kind === "skills" && (row.data.linked || row.data.personalOnly)) return;
	if (row.kind === "skills") return toggle(title(row), row.data.on, () => a.change({ op: "skill", id, on: !row.data.on }), which);
	if (row.kind !== "packages") return;
	const p = row.data;
	if (p.protected) return label(m.tb_always());
	if (!p.installed || p.personalOnly) return;
	return toggle(title(row), p.state !== "off", () => a.change({ op: "switch", id, on: p.state === "off" }), which);
}
export function tag(row: Entry, v: ToolboxView) {
	if (row.kind === "roles") return row.data.from === "agents" || row.data.from === "role" ? modelName(v, row.data.model) : m.tb_default();
	if (row.kind === "rules") return row.data.when === "always" ? m.tb_always_read() : row.data.when === "needed" ? m.tb_as_needed() : undefined;
	if (row.kind === "updates") return row.data.newer;
	if (row.kind !== "packages") return;
	const p = row.data;
	if (p.override && p.state === "off") return m.tb_overridden();
	if (p.state === "partial") return m.tb_partial();
	if (p.name === "cc-safety-net") return m.tb_keep();
	if (p.name === "pi-anchorloop") return m.tb_optional();
}
export function readEntry(v: ToolboxView, row: Entry, a: Actions, problem?: HTMLElement) {
	const id = key(row), d = row.data, name = title(row), sw = switchFor(row, a, true);
	const state = row.kind === "skills" && !row.data.linked ? row.data.on ? m.tb_on() : m.tb_off() : row.kind === "packages" && !row.data.protected && row.data.installed ?
		row.data.state === "partial" ? m.tb_partial() : row.data.state === "off" ? m.tb_off() : m.tb_on() : "";
	const heading = h("div", null, group(h("h2", null, name), state && label(state), sw), name !== d.name && h("code", null, d.name));
	const col = h("div", { class: "tb-col" }, heading, problem);
	if ("linked" in d && d.linked) { col.append(note(m.tb_linked())); return col; }
	if (row.kind === "updates" ? row.data.notes?.words : "words" in d && d.words) col.append(label(m.tb_ai_text()));
	const scope = (project: boolean) => fact(m.tb_scope(), project ? scopeName(v) : m.tb_every());
	const edit = () => a.local && button("tb-btn tb-edit", row.kind === "skills" ? m.tb_open_skill() : m.tb_edit(), () => a.change({ op: "edit", id }));
	const update = () => button("tb-btn tb-update", row.kind === "updates" ? m.tb_update_one() : m.tb_update(), () => a.change({ op: "update", id }));
	const excerpt = (text: string) => h("code", { class: "tb-excerpt" }, text);
	const author = () => {
		const b = button("tb-quiet tb-author", m.tb_author_text(), () => a.flip("author"), "author");
		b.setAttribute("aria-expanded", String(a.menu === "author")); return b;
	};
	const detail = (p: Purpose) => p.by === "sb" && p.detail ? getLocale() === "zh-TW" ? p.detail.zh : p.detail.en : undefined;
	const original = (p: Purpose) => p.by === "sb" ? p.original : p.text;
	const lead = (text: string) => h("p", { class: "tb-lead" }, text);
	switch (row.kind) {
		case "preview": {
			const p = row.data, installing = a.pending?.op === "install";
			const install = button("tb-btn tb-install", installing ? m.tb_installing() : m.tb_install(), () => a.change({ op: "install", source: `${p.name}@${p.version}` }));
			install.setAttribute("aria-disabled", String(!!a.pending));
			col.append(lead(detail(p.purpose) || description(p.purpose)), h("dl", null, fact(m.tb_author(), p.author || m.tb_no_author()), fact(m.tb_version(), `${p.version} · ${m.tb_pinned()}`),
				fact(m.tb_downloads(), p.downloads === null ? m.tb_no_author() : m.tb_month({ n: p.downloads.toLocaleString(getLocale()) })), scope(!!v.project)));
			const text = p.purpose.by === "sb" && p.purpose.original;
			if (!problem && a.local) col.append(note(m.tb_install_warning()), group(install, text && author()));
			if (text && a.menu === "author") col.append(excerpt(text));
			break;
		}
		case "updates": {
			const p = row.data, version = p.newer!, changes = points(p);
			col.append(note(m.tb_versions({ current: p.version!, next: version })), h("section", null, h("h3", null, m.tb_changes()),
				!p.notes?.words && changes.length > 0 && label(m.tb_author_text()), !changes.length && note(m.tb_no_notes()),
				...changes.map(text => h("p", { class: "tb-lead tb-point" }, text))),
				group(update(), button("tb-quiet tb-skip-version", m.tb_skip_version(), () => a.change({ op: "skip", id, version })), p.notes && author()));
			if (p.notes && a.menu === "author") col.append(excerpt(p.notes.text));
			col.append(note(m.tb_backup())); break;
		}
		case "packages": {
			const p = row.data, inherited = v.project && (p.scope === "user" || p.override);
			col.append(lead(detail(p.purpose) || line(row)));
			const text = (p.words || p.purpose.by === "sb") && original(p.purpose);
			if (p.name === "cc-safety-net") col.append(note(m.tb_risk()));
			if (!p.installed) col.append(note(m.tb_missing()));
			const version = p.newer ? m.tb_new({ version: p.newer }) : p.current ? m.tb_latest() : "";
			const counts = { extensions: m.tb_extensions_count, skills: m.tb_skills_count, prompts: m.tb_prompts_count, themes: m.tb_themes_count };
			const contents = (Object.keys(counts) as (keyof typeof counts)[]).flatMap(k => p.contents?.[k] ? [counts[k]({ n: String(p.contents[k]) })] : []);
			col.append(h("dl", null, fact(m.tb_author(), p.author || m.tb_no_author()), fact(m.tb_version(), p.version && [p.version, version].filter(Boolean).join(" · ")), scope(p.scope === "project"), fact(m.tb_includes(), contents.join(getLocale() === "zh-TW" ? "、" : ", "))));
			if (p.off.length) col.append(h("section", null, h("h3", null, m.tb_disabled()), ...p.off.map(x => h("code", null, `${x.part} · ${x.path}`))));
			if (!p.protected && p.installed) col.append(h("section", null, h("h3", null, m.tb_off_heading()), note(p.name === "@pify/memory" ? m.tb_memory_off() : m.tb_off_note())));
			const actions: Kid[] = [p.updatable && p.newer && update()];
			if (!p.protected && (p.installed || a.local)) {
				if (p.override && v.project) actions.push(button("tb-btn", m.tb_inherit(), () => a.change({ op: "inherit", id })));
				if (!inherited) actions.push(button("tb-quiet tb-remove", m.tb_remove(), () => a.change({ op: "remove", id })));
			}
			if (text) actions.push(author());
			if (actions.some(Boolean)) col.append(group(...actions));
			if (text && a.menu === "author") col.append(excerpt(text));
			if (inherited && !p.protected) col.append(note(p.personalOnly ? m.tb_personal_only() : m.tb_global()));
			break;
		}
		case "skills": {
			const s = row.data, pkg = v.packages.find(p => p.id === s.packageId);
			col.append(lead(line(row)), h("dl", null, fact(m.tb_origin(), pkg?.name || s.folder), scope(s.scope === "project"), fact(m.tb_normally(), m.tb_skill_load())),
				h("section", null, h("h3", null, m.tb_off_heading()), note(m.tb_skill_off())), group(edit(), s.words && author()));
			if (s.personalOnly) col.append(note(m.tb_personal_only()));
			if (s.words && a.menu === "author") col.append(excerpt(s.description)); break;
		}
		case "rules":
			if (row.data.words) col.append(lead(line(row)));
			col.append(h("dl", null, fact(m.tb_origin(), row.data.original), scope(row.data.scope === "project")));
			if (row.data.generated) col.append(note(m.tb_original()));
			if (!row.data.words) col.append(label(m.tb_author_text()));
			col.append(excerpt(row.data.excerpt || m.tb_description()));
			col.append(group(edit(), note(row.data.generated ? m.tb_generated_save() : m.tb_after_save()))); break;
		case "roles": {
			const role = row.data, own = v.project ? role.source === "project" && role.from === "role" : role.from === "agents" || role.from === "role";
			const selected = own ? role.model ?? "" : "", fallback = modelName(v, own ? role.fallback : role.model);
			const items: [string, string, string][] = [["", m.tb_default(), m.tb_now_model({ model: fallback })]];
			for (const model of v.models) items.push([model, modelName(v, model), provider(model)]);
			const task = taskNote(v, role), detail = role.source === "shipped" && roleText(role.name)?.[2];
			col.append(lead(detail || line(row)), h("section", null, h("h3", null, m.tb_model()),
				role.modelReadOnly ? note(modelName(v, role.model)) : picker("model", selected ? modelName(v, selected) : `${m.tb_default()} · ${fallback}`, selected, items, a.menu === "model", () => a.flip("model"), model => {
					a.flip("model"); if (selected !== model) a.change(model ? { op: "model", id, model } : { op: "default", id });
				}), !role.modelReadOnly && note(m.tb_when())));
			if (task) col.append(h("section", null, note(task), a.local && group(button("tb-quiet tb-table", m.tb_table(), () => a.change({ op: "edit", id: "task-table" })))));
			col.append(h("section", null, h("h3", null, m.tb_role_text()), role.words && role.description && note(m.tb_author_line({ text: role.description })),
				excerpt(role.excerpt || role.description || m.tb_description()), a.local && group(edit()))); break;
		}
	}
	return col;
}

export function starter(full: boolean, workflow: boolean, choose: (full: boolean) => void, flip: () => void, begin: () => void, busy: boolean, problem?: HTMLElement) {
	function radio(value: boolean, title: string, text: string) {
		const input = h("input", { type: "radio", name: "starter", "data-focus": `start:${value}`, value: String(value) });
		if (full === value) input.setAttribute("checked", "");
		input.addEventListener("change", () => choose(value));
		input.disabled = busy;
		return h("label", { class: "tb-radio" }, input, h("span", null, h("strong", null, title), note(text)));
	}
	const list = FULL_STARTER.filter(p => workflow || p !== "pi-anchorloop");
	return h("div", { class: "tb-first" }, h("h2", null, m.tb_first()), note(m.tb_choose()),
		h("div", { role: "radiogroup", "aria-label": m.tb_first() }, radio(false, m.tb_min(), m.tb_min_note()), radio(true, m.tb_full(), m.tb_full_note({ n: String(list.length) }))),
		full && h("div", { class: "tb-extra" }, h("div", null, list.map(packageTitle).join(" · ")), group(h("div", null, m.tb_workflow(), note(m.tb_workflow_note())), toggle(m.tb_workflow(), workflow, flip, "workflow"))),
		problem, group(button("tb-btn tb-begin", busy ? m.tb_installing() : full ? m.tb_full_start() : m.tb_start(), begin), full && note(m.tb_online())));
}
