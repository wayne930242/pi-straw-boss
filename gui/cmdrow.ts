import { ENDING } from "../src/ending.ts";
import { PI_COMMANDS } from "../src/picommands.ts";
import { inAde } from "./adelimits.ts";
import { sheet } from "./backstack.ts";
import { h } from "./dom.ts";
import type { Answer } from "./post.ts";
import { prefs } from "./prefs.ts";
import { psheet } from "./psheet.ts";
import { m } from "./sentences.ts";

// The command buttons (docs/specs/2026-12-24-ade.md, "2. Command buttons"): the starred commands in one row under the message box, and the list of everything the session offers, from which a star puts one into the row or takes it out.
// What a press does is `stepOf`'s to say, and the composer does it (composer.ts): a button never goes through the draft, and what sb does not know to be safe in one press goes into the box first. A phone has one `/` button for the list.

export interface Cmd { name: string; source: string; description?: string }
const SAID: Record<string, () => string> = {
	compact: m.cmd_compact, reload: m.cmd_reload, model: m.cmd_model, new: m.cmd_new, tree: m.cmd_tree, thinking: m.cmd_thinking, copy: m.cmd_copy, resume: m.cmd_resume, fork: m.cmd_fork, clone: m.cmd_clone, name: m.cmd_name, session: m.cmd_session,
	settings: m.cmd_settings, "scoped-models": m.cmd_scoped_models, login: m.cmd_login, logout: m.cmd_logout, trust: m.cmd_trust, hotkeys: m.cmd_hotkeys, changelog: m.cmd_changelog, quit: m.cmd_quit,
};
/** What a command does, in the page's words for pi's own and in its owner's for the rest. */
export const saidOf = (c: Cmd): string => (c.source === "builtin" ? SAID[c.name]?.() : c.description) ?? "";

/** What the page asks before a command that ends or replaces the session; /reload keeps it. */
export const endingAsk = (command: string) => (command === "/reload" ? m.cmd_reload_ask() : m.ends_session({ command }));

/** What one press does: `insert` puts it into the box, `off` says why not, `send` sends it, after `ask` when there is one; `show`: the terminal shows once it is sent. */
export type Step = { do: "insert" } | { do: "off"; why: string } | { do: "send"; show: boolean; ask?: string; /** The words of the button that goes on; none: the command. */ yes?: string };
/** What /compact asks before it stops what runs: the turn, or a compaction (pi would begin it again). ADE says it in words. */
export function compactAsk(working: boolean, running = false): { ask: string; yes?: string } | undefined {
	if (!inAde()) return working ? { ask: m.cmd_compact_ask() } : undefined;
	return running ? { ask: m.ade_compact_running(), yes: m.ade_compact_again() } : working ? { ask: m.ade_compact_ask(), yes: m.ade_compact_yes() } : undefined;
}
export function stepOf(c: Pick<Cmd, "name" | "source">, working: boolean, running?: boolean): Step {
	const press = c.source === "builtin" ? PI_COMMANDS[c.name] : undefined, command = `/${c.name}`;
	if (!press || press === "words") return { do: "insert" };
	if (c.name === "reload" && working) return { do: "off", why: m.cmd_reload_off() };
	const first = ENDING.test(command) ? { ask: endingAsk(command) + (working ? ` ${m.cmd_working()}` : "") } : c.name === "compact" ? compactAsk(working, running) : undefined;
	return { do: "send", show: press === "show", ...first };
}

export const MAX_ROW = 8;
/** The starred commands of this device, in the order they were starred. */
export const starred = () => prefs.get("commands").split(" ").filter(Boolean).slice(0, MAX_ROW);
/** Stars a command or takes its star; false when the row is full. */
export function star(name: string): boolean {
	const now = starred(), next = now.includes(name) ? now.filter((n) => n !== name) : [...now, name];
	return next.length <= MAX_ROW && (prefs.set("commands", next.join(" ")), true);
}

export interface RowDeps { ask(body: Record<string, unknown>): Promise<Answer>; press(c: Cmd): void }
/** `why`: nothing can be sent now, and why. `off`: the whole list is off too (ADE, while a question waits). `ctx`: the tokens in use. */
export interface RowState { shown: boolean; why?: string; off?: boolean; working: boolean; ctx?: number }
const RETRY_MS = 5000, RETRY_MAX_MS = 300_000;

/** Which of the starred commands the session offers: asked once for a row, and again when it did not say, each time after twice the wait. All that Zen needs, which draws no row. */
export function offeredBy(ask: RowDeps["ask"], changed = () => {}) {
	let shown = false, offered: Cmd[] = [], got = "", asked = 0, wait = RETRY_MS;
	async function load() {
		const names = starred(), want = names.join(" ");
		if (got === want || Date.now() - asked < wait) return;
		if (asked) wait = Math.min(wait * 2, RETRY_MAX_MS);
		asked = Date.now();
		const r = await ask({ prefix: "", builtins: true, names }).catch(() => undefined);
		if (!r?.ok || !Array.isArray(r.body?.commands)) return;
		const has = r.body.commands as Cmd[];
		[got, wait, offered] = [want, RETRY_MS, names.flatMap((n) => has.find((c) => c.name === n) ?? [])];
		changed();
	}
	return { offered: () => (shown ? offered : []), /** Asks at once: the stars changed. */ again: () => (([asked, wait] = [0, RETRY_MS]), void load()), update(next: RowState) { shown = next.shown; if (shown && (!next.why || next.off)) void load(); } }; // a page opened on a question asks too: its row is dimmed, not empty
}

export function mountCommands({ ask, press }: RowDeps) {
	const from = offeredBy(ask, () => draw());
	let state: RowState = { shown: false, working: false }, drawn = "", listed: string | undefined, turn = 0, opener: HTMLElement | undefined;
	const button = (cls: string, ...kids: (Node | string)[]) => h("button", { type: "button", class: cls, "aria-haspopup": "dialog" }, ...kids);
	const buttons = h("div", { class: "cmd-buttons" }), more = button("cmd cmd-more", m.menu_more()), row = h("div", { class: "cmd-row", role: "group", "aria-label": m.commands() }, buttons, more);
	const slash = button("cmp-alt cmd-slash", "/"), find = h("input", { type: "search", class: "cmd-find", placeholder: m.cmd_find(), "aria-label": m.cmd_find(), autocomplete: "off", spellcheck: "false" });
	slash.setAttribute("aria-label", m.commands());
	const items = h("ul", null), said = h("p", { class: "cmd-said", role: "status" }), list = h("div", { class: "cmd-list", role: "dialog", "aria-label": m.commands() }, find, items, said);
	list.hidden = true;
	psheet(list, { shut: () => close() });
	const label = (c: Cmd) => [h("b", null, `/${c.name}`), h("span", null, saidOf(c))];
	const offOf = (c: Cmd) => state.why ?? ((s) => (s.do === "off" ? s.why : undefined))(stepOf(c, state.working));

	function draw() {
		row.hidden = slash.hidden = !state.shown;
		more.disabled = slash.disabled = Boolean(state.off);
		if (!state.shown) return close(false);
		const offered = from.offered(), ade = inAde(), next = JSON.stringify([offered, offered.map(offOf), state.ctx, ade]);
		if (next === drawn) return; // a snapshot that changes nothing keeps the buttons, and the focus on one
		drawn = next;
		const at = [...buttons.children].indexOf(document.activeElement as Element);
		buttons.replaceChildren(...offered.map((c) => {
			// ADE's row says in words what each does, and names the command in the title (frame 02); one with no words of the page's keeps its name.
			const off = offOf(c), words = ade && c.source === "builtin" ? saidOf(c) : "", title = ade ? `/${c.name} ${off ?? (words ? "" : saidOf(c))}`.trim() : (off ?? saidOf(c));
			const b = h("button", { type: "button", class: "cmd", title, ...(off && { "aria-disabled": "true" }) }, ...(words ? [h("span", null, words)] : ade ? [h("b", null, `/${c.name}`)] : label(c)), c.name === "compact" && state.ctx ? h("i", null, `${Math.round(state.ctx / 1000)}k`) : null);
			b.onclick = () => press(c);
			return b;
		}));
		if (at >= 0) (buttons.children[at] as HTMLElement | undefined)?.focus();
	}
	async function search() {
		const mine = ++turn, typed = find.value, prefix = typed.trim().replace(/^\//, "").slice(0, 64), spaced = /\s/.test(prefix), r = spaced ? undefined : await ask({ prefix, builtins: true }).catch(() => undefined);
		if (mine !== turn || list.hidden) return; // typed on, or closed, meanwhile
		const told = r?.ok && Array.isArray(r.body.commands) ? (r.body.commands as Cmd[]) : undefined, found = told ?? [], stars = starred();
		listed = typed;
		said.textContent = !told && !spaced ? m.cmd_silent() : !found.length ? m.pal_none() : found.filter((c) => c.source !== "builtin").length >= 30 ? m.cmd_type_more() : "";
		items.replaceChildren(...found.map((c) => {
			const go = h("button", { type: "button", class: "cmd-item", title: saidOf(c) }, ...label(c)), on = stars.includes(c.name), s = h("button", { type: "button", class: "cmd-star", "aria-pressed": String(on), "aria-label": m.cmd_star({ command: `/${c.name}` }), title: m.cmd_star({ command: `/${c.name}` }) }, on ? "★" : "☆");
			go.onclick = () => (close(), press(c));
			s.onclick = () => {
				if (!star(c.name)) return void (said.textContent = m.cmd_full({ count: MAX_ROW }));
				const now = starred().includes(c.name);
				(s.textContent = now ? "★" : "☆"), s.setAttribute("aria-pressed", String(now)), (said.textContent = "");
				from.again();
			};
			return h("li", null, go, s);
		}));
	}
	const step = sheet(() => close()); // in ADE Back shuts the list
	function close(back = true) {
		if (list.hidden) return;
		list.hidden = true;
		step(false);
		document.removeEventListener("pointerdown", away, true);
		if (back) opener?.focus();
	}
	const away = (e: Event) => !list.contains(e.target as Node) && !opener?.contains(e.target as Node) && close(false);
	const open = (by: HTMLElement) => () => {
		if (!list.hidden) return close();
		[opener, list.hidden, find.value, listed] = [by, false, "", undefined];
		items.replaceChildren();
		step(true);
		document.addEventListener("pointerdown", away, true);
		(by === more ? find : by).focus(); // off the message box on a phone, whose keyboard would cover the list before he saw it
		void search();
	};
	[more.onclick, slash.onclick, find.oninput] = [open(more), open(slash), () => void search()];
	list.addEventListener("keydown", (e) => {
		if (e.isComposing || e.keyCode === 229) return;
		if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), close());
		else if (e.key === "Enter" && e.target === find) (e.preventDefault(), listed === find.value && items.querySelector<HTMLElement>(".cmd-item")?.click()); // the list of an earlier word, still drawn, has another first command
	});
	return { row, slash, list, offered: from.offered, dismiss: () => close(false), update(next: RowState) { state = next; from.update(next); draw(); } };
}
