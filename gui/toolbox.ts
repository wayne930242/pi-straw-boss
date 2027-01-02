import { covered } from "./adelimits.ts";
import type { LoadedTarget } from "../src/contracts/loaded.ts";
import type { PackagePreview, ToolboxError, ToolboxRequest, ToolboxSearch, ToolboxView } from "../src/contracts/toolbox.ts";
import { h, nodes } from "./dom.ts";
import { post } from "./post.ts";
import type { createPrefs } from "./prefs.ts";
import { aim } from "./render.ts";
import { m } from "./sentences.ts";
import { button, canStart, entries, errors, group, key, kinds, label, line, loadedEntry, note, picker, scopeName, title, updates, type Entry, type Kind } from "./toolentries.ts";
import { changeBar, elsewhere, receipt, type Receipt } from "./toolbar.ts";
import { failure, readEntry, starter, switchFor, tag, type Actions } from "./toolread.ts";

export type Send = (ask: ToolboxRequest) => Promise<ToolboxView | PackagePreview | ToolboxSearch | ToolboxError>;
export interface ToolDeps { target?: LoadedTarget; el: HTMLElement; prefs: ReturnType<typeof createPrefs>; leave(): void }
const sendLive: Send = async ({ op, ...body }) => {
	const answer = await post(`toolbox/${op}`, body);
	if (!answer.ok && !Object.hasOwn(errors, String(answer.body.error))) return { error: "unavailable", reason: answer.body.reason || "" };
	return answer.body as unknown as Awaited<ReturnType<Send>>;
};
const unavailable = (): ToolboxError => ({ error: "unavailable", reason: m.tb_unknown() });
const delay = 300;
type Menu = "scope" | "kinds" | "model" | "author";

/** Reads and changes share one generation; a newer intent invalidates an older read, never an in-flight write.
 * Registry results have their own lifetime: typing or narrowing to a phone invalidates them without losing a save. */
export function mountToolbox({ el, prefs, leave, target }: ToolDeps, send: Send = sendLive) {
	const phone = matchMedia("(max-width: 640px)"), compact = matchMedia("(max-width: 839px)");
	let view: ToolboxView | undefined, project = target?.project, kind: Kind = target?.kind ?? "packages", selected = "", detail = false, menu: Menu | undefined;
	let first = false, started = prefs.get("toolboxStarted"), full = false, workflow = true, closed = false;
	let generation = 0, looking = 0, pending: ToolboxRequest | undefined, slow = false, checking = false;
	let found: PackagePreview[] = [], searching = false, pasted = false, saved: Receipt | undefined, notice = "";
	let problem: { error: ToolboxError; ask: ToolboxRequest; entry?: string } | undefined;
	let watch: ReturnType<typeof setTimeout>, debounce: ReturnType<typeof setTimeout>, wait: ReturnType<typeof setTimeout>;
	const head = h("header", { class: "tb-head" }), nav = h("nav", { class: "tb-nav" }), mid = h("div", { class: "tb-mid" }), read = h("div", { class: "tb-read" });
	const rows = h("div", { class: "tb-rows" }), foot = h("div", { class: "tb-foot" }), top = h("div", { class: "tb-top" });
	const box = h("input", { class: "tb-search ade-search", type: "search", autocomplete: "off", spellcheck: "false", maxlength: "260", "data-focus": "search" });
	const clear = button("tb-clear", "×", clearSearch); clear.setAttribute("aria-label", m.tb_clear());
	const find = h("div", { class: "tb-find" }, box, clear), settings = h("a", { class: "ade-set" }, m.settings());
	aim(settings, { view: "settings" });
	el.replaceChildren(head, nav, mid, read, foot, settings);
	mid.append(top, rows);
	const local = () => !!view?.canInstall && !phone.matches;
	function list() {
		if (!view) return [];
		const result = entries(view, kind, box.value.trim(), local() ? found : []);
		// Project the switch while it saves. A refusal drops the projection, never a second write.
		const intent = pending;
		if (intent?.op === "switch" || intent?.op === "skill") for (const row of result) {
			if (key(row) !== intent.id) continue;
			if (row.kind === "packages") row.data = { ...row.data, state: intent.on ? "on" : "off" };
			if (row.kind === "skills") row.data = { ...row.data, on: intent.on };
		}
		return result;
	}
	function focus(id: string) {
		const next = [...el.querySelectorAll<HTMLElement>("[data-focus]")].find(x => x.dataset.focus === id);
		next?.focus({ preventScroll: true }); next?.scrollIntoView({ block: "nearest" });
	}
	function flip(which: string) {
		menu = menu === which ? undefined : which as Menu;
		draw(which);
	}
	function resetSearch() {
		++looking; clearTimeout(debounce); box.value = ""; found = []; searching = pasted = false;
		if (problem?.ask.op === "lookup" || problem?.ask.op === "search" || problem?.ask.op === "install") problem = undefined;
	}
	function clearSearch() { resetSearch(); detail = false; draw("search"); }
	function choose(next: Kind) {
		resetSearch(); kind = next; selected = ""; detail = false; menu = undefined; rows.scrollTop = read.scrollTop = 0;
		draw(compact.matches ? "kinds" : `kind:${kind}`);
		if (kind === "updates" && !pending) void refresh(true);
	}
	function useProject(id: string) {
		if (pending) return;
		menu = undefined;
		if (id === (project ?? "")) return draw("scope");
		project = id || undefined; view = saved = problem = undefined; notice = selected = ""; detail = first = false;
		resetSearch(); draw("scope"); void refresh(kind === "updates");
	}
	function watchAgain() {
		clearTimeout(watch);
		if (!closed) watch = setTimeout(() => document.hidden || pending || !view ? watchAgain() : void refresh(), 10000);
	}
	const scoped = (ask: ToolboxRequest): ToolboxRequest => ({ ...ask, ...(project && { project }), ...(view && { revision: view.revision }) });
	async function refresh(check = false) {
		if (pending || closed) return;
		clearTimeout(watch);
		const mine = ++generation, ask = scoped({ op: check ? "check" : "read" });
		checking = check;
		if (check) draw();
		const answer = await send(ask).catch(unavailable);
		if (mine !== generation) return;
		checking = false;
		if ("revision" in answer) {
			const initial = !view;
			const visible = (v: ToolboxView) => JSON.stringify([v.revision, v.projects, v.question, v.canInstall, v.checked, v.warnings, v.packages], (k, value) => k === "words" ? undefined : value);
			const updated = !view || check || problem?.ask.op === "read" || problem?.ask.op === "check" || visible(answer) !== visible(view);
			// Keep search membership and a focused reading control stable until the next idle read.
			const freshWords = !updated && !first && !box.value && !read.contains(document.activeElement) && JSON.stringify(answer) !== JSON.stringify(view);
			if (updated || freshWords) view = answer;
			if (problem?.ask.op === "read" || problem?.ask.op === "check") problem = undefined;
			if (initial && !project && local()) {
				first = !started && canStart(answer);
				if (!first) markStarted();
			}
			if (!canStart(answer) || !local()) first = false;
			if (answer.elsewhere.length) notice = elsewhere(answer);
			if (initial && target) {
				const match = loadedEntry(answer, target);
				target = undefined; first = false;
				if (match) { selected = key(match); detail = true; }
				else notice = m.load_missing();
				draw(match && !compact.matches ? `hit:${selected}` : match ? "tb-up" : "search");
			} else if (updated) draw();
			else if (freshWords) patchWords(answer);
		} else {
			problem = { error: "error" in answer ? answer : unavailable(), ask }; draw();
		}
		watchAgain();
	}
	function markStarted() { started = true; prefs.set("toolboxStarted", true); }
	function search() {
		const query = box.value.trim(), mine = ++looking;
		clearTimeout(debounce); found = []; selected = ""; detail = false; rows.scrollTop = 0;
		if (problem?.ask.op === "lookup" || problem?.ask.op === "search" || problem?.ask.op === "install") problem = undefined;
		searching = !!query && local() && kind === "packages";
		draw();
		if (!searching) return;
		const exact = pasted || /^(npm:|@)|@\d+\./.test(query); pasted = false;
		debounce = setTimeout(async () => {
			if (!local() || mine !== looking) return;
			const ask: ToolboxRequest = exact ? { op: "lookup", source: query } : { op: "search", query };
			const answer = await send(ask).catch(unavailable);
			if (mine !== looking || !local()) return;
			searching = false;
			if ("error" in answer) problem = { ask, error: answer };
			else found = "results" in answer ? answer.results : "downloads" in answer ? [answer] : [];
			draw();
		}, delay);
	}
	box.oninput = search;
	box.addEventListener("paste", () => { pasted = true; });
	async function change(ask: ToolboxRequest) {
		if (closed || pending || !view || (!local() && ["install", "edit", "full"].includes(ask.op))) return;
		const before = list(), index = before.findIndex(r => key(r) === selected), target = selected;
		const mine = ++generation;
		clearTimeout(watch); pending = ask; checking = false; problem = undefined;
		wait = setTimeout(() => { slow = true; draw(); }, delay);
		draw();
		const answer = await send(scoped(ask)).catch(unavailable);
		clearTimeout(wait);
		if (mine !== generation) return;
		pending = undefined; slow = false;
		if (!("revision" in answer)) {
			problem = { ask, error: "error" in answer ? answer : unavailable(), entry: ask.op === "install" ? target : undefined };
			draw(); watchAgain(); return;
		}
		view = answer; notice = elsewhere(answer); saved = receipt(ask, answer, saved);
		if (ask.op === "full") { markStarted(); first = false; }
		if (ask.op === "edit" && answer.editorPath && local()) {
			const path = answer.editorPath;
			notice = `${m.tb_path()} ${path}`;
			if (send === sendLive && /^(\/|[A-Za-z]:[\\/])/.test(path)) {
				const file = path.replaceAll("\\", "/").split("/").map(encodeURIComponent).join("/");
				location.href = `vscode://file${file.startsWith("/") ? "" : "/"}${file}`;
			}
		}
		let next: string | undefined;
		if (selected === target && !list().some(r => key(r) === target)) {
			const old = before[index], after = list();
			const installed = ask.op === "install" && after.find(r => r.data.name === old?.data.name);
			const row = installed || after[Math.min(index, after.length - 1)];
			selected = row ? key(row) : ""; detail = false;
			next = row ? `hit:${selected}` : kind === "updates" ? "tb-check" : "search";
		}
		draw(next); watchAgain();
	}
	function dismiss() { problem = undefined; draw(); }
	function errorCard(install: boolean) {
		if (!problem) return;
		const { ask, error } = problem;
		return failure(error, () => {
			dismiss();
			if (ask.op === "read" || ask.op === "check" || error.error === "conflict") void refresh(ask.op === "check");
			else if (ask.op === "lookup" || ask.op === "search") { pasted = ask.op === "lookup"; search(); }
			else void change(ask);
		}, !view ? undefined : () => { if (install) { first = false; clearSearch(); } dismiss(); }, install && error.error !== "unavailable", !["read", "check", "search", "lookup", "reload"].includes(ask.op));
	}
	function open(row: Entry) {
		selected = key(row); detail = true; menu = undefined; read.scrollTop = 0;
		draw(compact.matches ? "tb-up" : `hit:${selected}`);
	}
	function fillHit(hit: HTMLElement, row: Entry) {
		const name = title(row);
		hit.replaceChildren(h("span", null, name, name !== row.data.name && h("code", null, row.data.name)), label(line(row)));
		hit.title = `${row.data.name} · ${line(row)}`;
	}
	function patchWords(v: ToolboxView) {
		const all = new Map(list().map(r => [key(r), r]));
		for (const el of rows.querySelectorAll<HTMLElement>(".tb-entry")) {
			const row = all.get(el.dataset.entry!);
			if (!row) continue;
			fillHit(el.querySelector<HTMLElement>(".tb-hit")!, row);
			el.querySelector(".tb-switch")?.setAttribute("aria-label", title(row));
		}
		const row = all.get(selected);
		if (row && !problem) read.querySelector(".tb-col")?.replaceWith(readEntry(v, row, { change, pending, local: local(), menu, flip }));
	}
	function item(row: Entry, a: Actions) {
		const id = key(row), hit = button("tb-hit", "", () => open(row), `hit:${id}`);
		fillHit(hit, row);
		if (!compact.matches && id === selected) hit.setAttribute("aria-current", "true");
		const hint = slow && pending && "id" in pending && pending.id === id ? m.tb_saving() : tag(row, view!);
		return h("div", { class: "tb-entry", "data-entry": id }, hit, hint && label(hint), switchFor(row, a));
	}
	function drawRows(all: Entry[], a: Actions) {
		const query = box.value.trim(), out: HTMLElement[] = [];
		if (view?.warnings?.length) out.push(note(m.tb_unread({ files: view.warnings.join(", ") })));
		if (searching) out.push(note(m.loading()));
		if (problem?.ask.op === "search" || problem?.ask.op === "lookup") out.push(errorCard(false)!);
		if (!view && !problem) out.push(note(m.tb_loading()));
		if (view && !all.length && !out.length && !checking) {
			out.push(query ? h("section", null, h("h3", null, m.tb_none({ query })), local() && kind === "packages" && note(m.tb_try()), button("tb-btn", m.tb_clear(), clearSearch)) : note(kind === "updates" ? view.checked ? m.tb_current() : m.tb_unchecked() : m.tb_empty()));
		}
		const section = (entries: Entry[], text?: string) => {
			if (text && entries.length) out.push(group(label(text), label(String(entries.length))));
			for (const row of entries) out.push(item(row, a));
		};
		if (kind === "packages" && query) {
			section(all.filter(r => r.kind !== "preview"), m.tb_installed()); section(all.filter(r => r.kind === "preview"), m.tb_available());
		} else if (kind === "packages" && project) {
			const here = (r: Entry) => r.kind === "packages" && r.data.scope === "project" && !r.data.override;
			section(all.filter(here), m.tb_here()); section(all.filter(r => !here(r)), m.tb_shared_packages());
		} else section(all);
		rows.replaceChildren(...out);
	}
	function draw(want?: string) {
		if (closed) return;
		const active = document.activeElement as HTMLElement | null, keep = want ?? (active && el.contains(active) ? active.dataset.focus : undefined);
		const scroll = [rows.scrollTop, read.scrollTop, mid.scrollTop, nav.scrollTop];
		const v = view, all = list(), row = all.find(r => key(r) === selected) ?? all[0];
		selected = row ? key(row) : "";
		const single = compact.matches && detail && !!row;
		el.toggleAttribute("data-detail", single); el.toggleAttribute("data-first", first);
		if (first && v) {
			head.replaceChildren(); nav.replaceChildren(); mid.hidden = true; foot.replaceChildren();
			read.replaceChildren(starter(full, workflow, x => { if (!pending) { full = x; draw(`start:${x}`); } }, () => { if (!pending) { workflow = !workflow; draw(); } }, () => {
				if (pending) return;
				if (full) void change({ op: "full", workflow }); else { markStarted(); first = false; draw("search"); }
			}, !!pending, errorCard(true)));
		} else {
			mid.hidden = false;
			const count = (k: Kind) => v && (k !== "updates" || v.checked) ? String(k === "updates" ? updates(v).length : v[k].length) : "";
			const opts = Object.keys(kinds) as Kind[], scope = picker("scope", v ? scopeName(v) : m.tb_every(), project ?? "", [["", m.tb_every()], ...(v?.projects ?? []).map(p => [p.id, p.name] as [string, string])], menu === "scope", () => flip("scope"), useProject);
			head.replaceChildren(...nodes(h("h2", null, m.tb_title()), compact.matches && !phone.matches ? button("tb-back", m.tb_back(), leave) : !compact.matches && group(note(m.tb_scope()), scope)));
			const back = button("tb-back", m.tb_back(), leave);
			nav.replaceChildren(back, label(m.tb_title()), ...opts.map(k => {
				const b = button("tb-kind", kinds[k](), () => choose(k), `kind:${k}`); b.dataset.kind = k; b.append(label(count(k)));
				if (k === kind) b.setAttribute("aria-current", "true"); return b;
			}));
			const placeholder = kind === "skills" ? m.tb_find_skill() : kind === "roles" ? m.tb_find_role() : kind === "rules" ? m.tb_find_rule() : local() ? m.tb_find() : m.tb_search();
			box.disabled = !v; box.placeholder = placeholder; box.setAttribute("aria-label", placeholder); clear.hidden = !box.value;
			const controls = compact.matches && group(picker("kinds", `${kinds[kind]()}  ${count(kind)}`, kind, opts.map(k => [k, `${kinds[k]()}  ${count(k)}`]), menu === "kinds", () => flip("kinds"), k => choose(k as Kind)), scope);
			const checkingRow = kind === "updates" && group(checking ? note(m.tb_checking()) : button("tb-quiet tb-check", m.tb_check(), () => void refresh(true), "tb-check"),
				!!all.length && label(m.tb_count({ n: String(all.length) })), !!all.length && button("tb-btn tb-all", m.tb_all(), () => change({ op: "updateAll" })));
			// Keep the search input attached while typing (including an IME composition).
			if (!top.contains(find) || kind === "updates" || compact.matches !== !!top.querySelector(".tb-picker") || menu === "scope" || menu === "kinds" || top.querySelector(".tb-options") || top.dataset.kind !== kind || top.dataset.rev !== v?.revision || top.dataset.local !== String(local())) {
				top.replaceChildren(...nodes(controls, checkingRow || find, v && !local() && kind === "packages" && note(m.tb_paired()), v && project && h("p", { class: "tb-shared" }, m.tb_shared({ name: scopeName(v) }))));
				top.dataset.kind = kind; top.dataset.rev = v?.revision ?? ""; top.dataset.local = String(local());
			}
			const actions = { change, pending, local: local(), menu, flip };
			drawRows(all, actions);
			const failed = problem?.entry === selected && local();
			read.replaceChildren(...nodes(single && button("tb-up", kinds[kind](), up), v && row ? readEntry(v, row, actions, failed ? errorCard(true) : undefined) : v && note(m.tb_pick())));
			foot.replaceChildren(...nodes(problem && !failed && !["lookup", "search"].includes(problem.ask.op) && errorCard(false),
				v && (saved || notice) && changeBar(v, saved, notice, change, () => { if (saved) saved.ask = false; draw(); }, () => { notice = ""; draw(); })));
		}
		[rows.scrollTop, read.scrollTop, mid.scrollTop, nav.scrollTop] = scroll;
		if (pending) for (const control of el.querySelectorAll<HTMLElement>(".tb-switch,.tb-install,.tb-begin,.tb-update,.tb-skip-version,.tb-all,.tb-edit,.tb-remove,.tb-undo,.tb-reload")) control.setAttribute("aria-disabled", "true");
		if (keep && (want || active !== box || document.activeElement !== active)) focus(keep);
	}
	function up() { detail = false; menu = undefined; draw(`hit:${selected}`); }
	function back() {
		if (menu) flip(menu);
		else if (compact.matches && detail) up();
		else if (box.value) clearSearch();
		else return false;
		return true;
	}
	function keys(e: KeyboardEvent) {
		if (e.isComposing || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || closed) return;
		if (e.key === "Escape") { if (covered() && el.closest("[data-pane]")) return; /* the pane over it is first (ade.ts) */ e.preventDefault(); if (!back()) leave(); return; }
		if (first) return;
		if (e.key === "/" && e.target !== box) {
			e.preventDefault(); if (kind === "updates") choose("packages"); detail = false; menu = undefined; draw("search"); return;
		}
		if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && !(e.key === "Enter" && e.target === box)) return;
		const target = e.target as HTMLElement, current = target.closest<HTMLElement>(".tb-entry");
		if (!current && target !== box) return;
		const hits = [...rows.querySelectorAll<HTMLButtonElement>(".tb-hit")];
		if (!hits.length) return;
		e.preventDefault();
		if (e.key === "Enter") return hits[0].click();
		const i = current ? hits.findIndex(h => current.contains(h)) + (e.key === "ArrowDown" ? 1 : -1) : e.key === "ArrowDown" ? 0 : hits.length - 1;
		hits[Math.max(0, Math.min(i, hits.length - 1))].focus();
	}
	function resize() {
		if (!local()) { first = false; ++looking; clearTimeout(debounce); found = []; searching = false; }
		menu = undefined; detail = false; draw();
	}
	el.addEventListener("keydown", keys);
	phone.addEventListener?.("change", resize); compact.addEventListener?.("change", resize);
	draw("scope"); void refresh();
	return { back, close() {
		closed = true; ++generation; ++looking; clearTimeout(watch); clearTimeout(debounce); clearTimeout(wait);
		phone.removeEventListener?.("change", resize); compact.removeEventListener?.("change", resize);
	} };
}
