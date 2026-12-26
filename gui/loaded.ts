import { type LoadedGroup, type LoadedList, type LoadedReply, type LoadedRow, type LoadedTarget, TEXT_LIMIT } from "../src/contracts/loaded.ts";
import type { ToolboxView } from "../src/contracts/toolbox.ts";
import { h } from "./dom.ts";
import { post } from "./post.ts";
import { readLoaded, usageShare as share } from "./loadread.ts";
import { m } from "./sentences.ts";
import { loadedEntry, packageTitle, title } from "./toolentries.ts";

export interface Reading {
	read(key: string, id?: string): Promise<LoadedReply | undefined>;
	labels(project?: string): Promise<ToolboxView | undefined>;
	folds?: string[]; window?: number; at?: number; files?: [string, number, number][];
}
const live: Reading = {
	read: readLoaded,
	async labels(project) {
		const r = await post("toolbox/labels", { project });
		if (r.ok) return r.body as unknown as ToolboxView;
	},
};
interface Options {
	key: string; total?: number; initial?: ReturnType<Reading["read"]>; reading?: Reading;
	back(): void; close(): void; tools(target: LoadedTarget): void;
	text(title: string, text: string, note?: string): void;
}
const groups = { talk: m.load_talk, tools: m.load_tools, skills: m.tb_skills, rules: m.load_rules, extensions: m.load_extensions, rest: m.load_rest };
const number = (n: number) => n.toLocaleString("en-US");
const button = (cls: string, label: string, act: () => void) => Object.assign(h("button", { type: "button", class: cls }, label), { onclick: act });
const extensionNames = new Map<string, () => string>([
	["straw-tower", m.load_tower], ["straw-link", m.load_link], ["straw-auto", m.auto_chip_off], ["straw-boss", m.load_role],
	["straw-boss-ally", m.load_link], ["straw-boss-topic", m.load_topic], ["straw-boss-factory", m.load_role], ["straw-boss-rotation-user-input", m.load_rotation],
	["straw-boss-train-step", m.load_train], ["straw-boss-long-run", m.load_long],
]);
function gauge(total: number, window?: number, at?: number, estimate = false, opening = false) {
	const top = h("div", { class: "load-total" }, h("b", null, m.load_count({ n: number(total) })), !!window && m.load_usage({ share: share(total, window) }));
	if (!window) return top;
	const bar = h("div", { class: "load-bar" }, h("span", null));
	bar.style.setProperty("--used", `${Math.min(100, total * 100 / window)}%`);
	if (at && at <= window) { bar.style.setProperty("--at", `${at * 100 / window}%`); bar.append(h("i", null)); }
	const note = opening ? m.load_opening() : estimate ? m.load_estimate() : at && at <= window ? m.load_line({ n: number(at >= 10000 ? Math.round(at / 1000) * 1000 : at) }) : undefined;
	return h("div", { class: "load-gauge" }, top, bar, note && h("small", null, note));
}

/** One instance per open sheet. Folds follow a source through a resort, not a position. */
export function mountLoaded({ key, total, initial, reading = live, back, close, tools, text }: Options) {
	const up = button("load-back", m.ade_info(), back), bar = h("header", null, up, h("b", null, m.load_title()), button("load-close", m.close(), close));
	const body = h("div", { class: "load-body" }, m.loading()), el = h("section", { class: "loaded", "aria-label": m.load_title() }, bar, body);
	const stale = h("div", { class: "load-stale", role: "status" }, m.load_stale(), button("ade-act", m.connect_retry(), refresh));
	const open = new Set(reading.folds ?? ["talk", "tools", "extensions"]), labels = new Map<string, ToolboxView | undefined>();
	let busy = false, pending = false, gone = false, current: LoadedList | undefined, full = 0;
	function name(r: LoadedRow) {
		const v = r.target && labels.get(r.target.project ?? ""), match = v && loadedEntry(v, r.target!);
		if (match) return title(match);
		switch (r.kind) {
			case "result": return m.load_results();
			case "assistant": return m.load_assistant();
			case "user": return m.load_user();
			case "summary": return r.name === "branchSummary" ? m.load_branch() : m.load_summary();
			case "package": return r.name === "builtin" ? "pi" : packageTitle(r.name);
			case "extension": return extensionNames.get(r.name)?.() ?? r.name;
			default: return r.name;
		}
	}
	function detail(r: LoadedRow, count: number) {
		const summary = r.kind === "summary" && r.name !== "branchSummary";
		const source = summary && r.time ? m.load_origin({ time: new Date(r.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) }) : r.kind === "skill" ? r.name : r.source;
		const note = r.kind === "extension" && !extensionNames.has(r.name) ? m.load_unknown() : summary ? m.load_saved() : r.kind === "rule" ? m.load_rule() : r.kind === "skill" ? m.load_skills({ n: number(count) }) : undefined;
		const target = r.target, entry = target && labels.get(target.project ?? "");
		const link = target && (!entry || loadedEntry(entry, target)) && button("ade-act", r.kind === "rule" ? m.load_edit() : m.load_off(), () => tools(target));
		const read = button(`load-full${link ? "" : " ade-act"}`, m.load_full(), async () => {
			const mine = ++full; read.disabled = true;
			const got = await reading.read(key, r.id).catch(() => undefined);
			read.disabled = false;
			if (gone || full !== mine) return;
			if (got && "text" in got) text(name(r), got.text, got.cut ? m.load_cut({ n: number(TEXT_LIMIT) }) : undefined);
			else read.textContent = m.load_failed();
		});
		return h("div", { class: "load-detail", "data-detail": r.id }, source && h("code", null, source), h("pre", { class: "load-preview" }, r.preview), note && h("small", null, note), h("div", { class: "load-acts" }, link, read));
	}
	function line(id: string, label: string, tokens: number, child: boolean, expand: boolean) {
		const row = h(expand ? "button" : "div", { class: `load-row${child ? " load-child" : ""}`, "data-fold": id }, h("span", null, label), h("small", null, m.load_about({ n: number(tokens) })), h("small", null, share(tokens, current!.window)));
		if (expand) {
			row.setAttribute("type", "button"); row.setAttribute("aria-expanded", String(open.has(id)));
			row.onclick = () => { if (!open.delete(id)) open.add(id); ++full; draw(id); };
		}
		return row;
	}
	function group({ kind, tokens, rows }: LoadedGroup) {
		const out = [line(kind, groups[kind](), tokens, false, !!rows.length)];
		if (!open.has(kind)) return out;
		const limit = kind === "tools" ? 4 : kind === "skills" ? 2 : rows.length, more = `${kind}-more`;
		for (const [i, r] of rows.entries()) {
			if (i === limit && rows.length > limit + 1) {
				out.push(line(more, m.load_other({ n: String(rows.length - i) }), rows.slice(i).reduce((n, x) => n + x.tokens, 0), true, true));
				if (!open.has(more)) break;
			}
			const label = kind === "talk" && current!.estimated && rows.length === 2 && r.kind !== "summary" && rows.some(x => x.kind === "summary") ? m.load_recent() : name(r);
			out.push(line(r.id, label, r.tokens, true, r.preview !== undefined));
			if (open.has(r.id) && r.preview !== undefined) out.push(detail(r, rows.length));
		}
		return out;
	}
	function draw(focus?: string) {
		if (!current || gone) return;
		const { total, window, at, estimated, opening, groups } = current;
		const active = document.activeElement as HTMLElement | null;
		const keep = focus ?? (active && el.contains(active) && active.dataset.fold);
		// Reuse open details, including their text nodes: a resort must not throw away a selection or scroll.
		const old = new Map([...body.querySelectorAll<HTMLElement>("[data-detail]")].map(d => [d.dataset.detail, d]));
		const selected = globalThis.getSelection?.();
		const range = selected && !selected.isCollapsed && body.contains(selected.anchorNode) && body.contains(selected.focusNode)
			? [selected.anchorNode!, selected.anchorOffset, selected.focusNode!, selected.focusOffset] as const : undefined;
		const rows = groups.flatMap(group).map(row => {
			const prior = old.get(row.dataset.detail);
			if (!prior) return row;
			if (prior.textContent === row.textContent) return prior;
			row.querySelector<HTMLElement>(".load-preview")!.scrollTop = prior.querySelector<HTMLElement>(".load-preview")!.scrollTop;
			return row;
		});
		body.replaceChildren(gauge(total, window, at, estimated, opening), h("div", null, ...rows), h("small", { class: "load-foot" }, m.load_hidden()));
		if (keep) [...body.querySelectorAll<HTMLElement>("[data-fold]")].find(b => b.dataset.fold === keep)?.focus({ preventScroll: true });
		else if (active && body.contains(active)) active.focus({ preventScroll: true });
		if (range && range[0].isConnected && range[2].isConnected) selected?.setBaseAndExtent(...range);
	}
	// A waking tab can replay a whole history synchronously. Keep one dirty bit, not a queue of reads.
	function refresh() { pending = true; wake(); }
	function wake() {
		if (gone || busy || !pending || document.hidden) return;
		busy = true;
		queueMicrotask(() => {
			if (gone || document.hidden) { busy = false; return; }
			pending = false;
			void update().finally(() => { busy = false; wake(); });
		});
	}
	async function update() {
		const got = await (initial ?? reading.read(key)).catch(() => undefined);
		initial = undefined;
		if (gone) return;
		if (document.hidden) { pending = true; return; }
		if (!got || "text" in got) {
			if (current) body.before(stale);
			else body.replaceChildren(button("ade-act", m.load_failed(), refresh));
			return;
		}
		stale.remove();
		if ("old" in got) {
			current = undefined;
			const card = h("div", { class: "load-old" }, h("strong", null, m.load_old()), got.old === "pi" && h("span", null, m.load_old_pi()), h("span", null, got.old === "pi" ? m.load_update() : m.load_reload()));
			const used = got.total ?? total;
			body.replaceChildren(...(used !== undefined ? [gauge(used, got.window ?? reading.window, got.at ?? reading.at)] : []), card); return;
		}
		if (current && JSON.stringify(current) === JSON.stringify(got)) return;
		current = got; draw();
		// Only the scope travels to Toolbox. Never send it a prompt, a file name or a preview.
		for (const g of got.groups) for (const { target } of g.rows) if (target && !labels.has(target.project ?? "")) {
			const scope = target.project ?? ""; labels.set(scope, undefined);
			void reading.labels(target.project).then(v => { if (!gone && v) { labels.set(scope, v); draw(); } }).catch(() => {});
		}
	}
	void refresh();
	return { el, refresh, wake, focus: () => up.focus(), dispose() { gone = true; current = undefined; el.remove(); } };
}
