import { FULL_STARTER, type ToolboxError, type ToolboxRequest, type ToolboxView } from "../src/contracts/toolbox.ts";
import { h, type Kid } from "./dom.ts";
import { getLocale } from "./paraglide/runtime.js";
import { m } from "./sentences.ts";
import { button, description, errors, fact, group, key, label, line, note, packageTitle, picker, scopeName, title, toggle, type Entry } from "./toolentries.ts";

export interface Actions {
	change(ask: ToolboxRequest): void;
	pending?: ToolboxRequest;
	local: boolean;
	menu?: string;
	flip(id: string): void;
}
export function failure(error: ToolboxError, retry: () => void, dismiss: (() => void) | undefined, install = false, write = false) {
	return h("section", { class: "tb-error", role: "alert" },
		group(h("h3", null, install ? m.tb_failed() : errors[error.error]()), h("b", null, m.ade_tag_error())),
		install && note(errors[error.error]()), write && !install && error.error !== "unavailable" && note(m.tb_unsaved()), error.reason && note(`${m.ade_raw()} · ${error.reason}`),
		group(button("tb-need tb-retry", m.ade_retry(), retry), dismiss && button("tb-quiet", install ? m.tb_skip() : m.close(), dismiss)));
}
export function switchFor(row: Entry, a: Actions, detail = false) {
	const id = key(row), which = `${detail ? "detail" : "row"}:${id}`;
	if (row.kind === "skills") return toggle(title(row), row.data.on, () => a.change({ op: "skill", id, on: !row.data.on }), which);
	if (row.kind !== "packages") return;
	const p = row.data;
	if (p.protected) return label(m.tb_always());
	if (!p.installed) return;
	return toggle(title(row), p.state !== "off", () => a.change({ op: "switch", id, on: p.state === "off" }), which);
}
export function tag(row: Entry) {
	if (row.kind === "roles") return row.data.model ?? m.tb_parent();
	if (row.kind === "rules") return row.data.scope === "project" ? m.tb_here() : m.tb_every();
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
	const state = row.kind === "skills" ? row.data.on ? m.tb_on() : m.tb_off() : row.kind === "packages" && !row.data.protected && row.data.installed ?
		row.data.state === "partial" ? m.tb_partial() : row.data.state === "off" ? m.tb_off() : m.tb_on() : "";
	const heading = h("div", null, group(h("h2", null, name), state && label(state), sw), name !== d.name && h("code", null, d.name));
	const col = h("div", { class: "tb-col" }, heading, problem);
	const scope = (project: boolean) => fact(m.tb_scope(), project ? scopeName(v) : m.tb_every());
	const edit = () => a.local && button("tb-btn tb-edit", m.tb_edit(), () => a.change({ op: "edit", id }));
	const update = () => button("tb-btn tb-update", m.tb_update(), () => a.change({ op: "update", id }));
	const lead = (text: string) => h("p", { class: "tb-lead" }, text);
	switch (row.kind) {
		case "preview": {
			const p = row.data, installing = a.pending?.op === "install";
			const install = button("tb-btn tb-install", installing ? m.tb_installing() : m.tb_install(), () => a.change({ op: "install", source: `${p.name}@${p.version}` }));
			install.setAttribute("aria-disabled", String(!!a.pending));
			col.append(lead(description(p.purpose)), h("dl", null, fact(m.tb_author(), p.author || m.tb_no_author()), fact(m.tb_version(), `${p.version} · ${m.tb_pinned()}`),
				fact(m.tb_downloads(), p.downloads === null ? m.tb_no_author() : m.tb_month({ n: p.downloads.toLocaleString(getLocale()) })), scope(!!v.project)));
			if (!problem && a.local) col.append(note(m.tb_install_warning()), group(install));
			break;
		}
		case "updates":
			col.append(note(line(row)), lead(description(row.data.purpose)), group(update()), note(m.tb_backup())); break;
		case "packages": {
			const p = row.data, inherited = v.project && (p.scope === "user" || p.override);
			col.append(lead(description(p.purpose)));
			if (p.name === "cc-safety-net") col.append(note(m.tb_risk()));
			if (!p.installed) col.append(note(m.tb_missing()));
			col.append(h("dl", null, fact(m.tb_author(), p.author || m.tb_no_author()), fact(m.tb_version(), p.version && (p.newer ? `${p.version} · ${m.tb_new({ version: p.newer })}` : p.version)), scope(p.scope === "project")));
			if (p.off.length) col.append(h("section", null, h("h3", null, m.tb_disabled()), ...p.off.map(x => h("code", null, `${x.part} · ${x.path}`))));
			if (p.name === "@pify/memory") col.append(note(m.tb_off_note()));
			const actions: Kid[] = [p.updatable && p.newer && update()];
			if (!p.protected && (p.installed || a.local)) {
				if (p.override && v.project) actions.push(button("tb-btn", m.tb_inherit(), () => a.change({ op: "inherit", id })));
				if (!inherited) actions.push(button("tb-quiet tb-remove", m.tb_remove(), () => a.change({ op: "remove", id })));
			}
			if (actions.some(Boolean)) col.append(group(...actions));
			if (inherited && !p.protected) col.append(note(m.tb_global()));
			break;
		}
		case "skills": {
			const s = row.data, pkg = v.packages.find(p => p.id === s.packageId);
			col.append(lead(line(row)), h("dl", null, fact(m.tb_origin(), pkg?.name), fact(m.tb_folder(), s.folder), scope(s.scope === "project")), note(m.tb_skill_off())); break;
		}
		case "rules":
			col.append(h("dl", null, fact(m.tb_origin(), row.data.original), scope(row.data.scope === "project")));
			if (row.data.generated) col.append(note(m.tb_original()));
			if (a.local) col.append(group(edit())); break;
		case "roles": {
			const role = row.data, selected = role.model ?? "";
			col.append(lead(line(row)), h("section", null, h("h3", null, m.tb_model()), v.models.length ?
				picker("model", selected || m.tb_parent(), selected, v.models.map(x => [x, x]), a.menu === "model", () => a.flip("model"), model => {
					a.flip("model"); if (selected !== model) a.change({ op: "model", id, model });
				}) : note(selected || m.tb_parent()), note(m.tb_when())));
			if (Object.keys(v.tasks).length) col.append(h("section", null, note(m.tb_tasks()), ...Object.entries(v.tasks).map(([task, choices]) => h("code", null, `${task} · ${choices.join(", ")}`))));
			if (a.local) col.append(group(edit())); break;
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
