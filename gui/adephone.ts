import { narrow, shownName } from "./adelimits.ts";
import type { Line } from "./adelist.ts";
import { doorWord } from "./pausedoor.ts";
import { drawState, iconSlot } from "./adestate.ts";
import { phoneSheet } from "./backstack.ts";
import { h, hc, tap } from "./dom.ts";
import { psheet, shutSheets } from "./psheet.ts";
import { aim, html } from "./render.ts";
import { m } from "./sentences.ts";

// ADE on a phone (docs/specs/2026-12-24-ade.md §4, frames 05, 13 and 15 to 18): what he presses most stands within the thumb's reach. A bar at the bottom (清單, 終端機, 掛起, 更多), the sheet that 更多 brings up (a phone sheet, as every panel is: psheet.ts), and
// 看下一位 over the message box. Each button presses what the page has already (the drawer, the header's two buttons, the composer's commands), so there is one behaviour and two places to press it. ade.css lays all of it out,
// and hides it on a wider screen.

/** The bar's glyphs, drawn around (0, 0) as the frames draw them. */
const GLYPHS = {
	list: "M-8-5.5h1M-4-5.5h12M-8 0h1M-4 0h12M-8 5.5h1M-4 5.5h12",
	term: "M-8.5-7h17v14h-17zM-5-2.8l2.8 2.8-2.8 2.8M0 3.2h4.5",
	talk: "M-8-6.5h16v11h-8.5l-3.5 3v-3h-4z",
	paused: "M-5-7.5h10q2.5 0 2.5 2.5v10q0 2.5-2.5 2.5h-10q-2.5 0-2.5-2.5v-10q0-2.5 2.5-2.5zM-2-3.5v7M2-3.5v7",
	more: "M-6.5 0h.1M0 0h.1M6.5 0h.1",
};
const glyph = (name: keyof typeof GLYPHS) => html(`<span class="ade-glyph" data-glyph="${name}"><svg viewBox="-12 -12 24 24" aria-hidden="true" focusable="false"><path d="${GLYPHS[name]}"></path></svg></span>`);
/** What a command does, where its name does not say it (frame 18). */
const DOES: Record<string, () => string> = { compact: m.ade_compact_does, reload: m.ade_reload_does };

export function mountPhone(shell: HTMLElement) {
	const count = hc("b", "ade-need-count"), words = () => h("span", null);
	const [listWord, termWord, talkWord, pausedWord, moreWord] = [words(), words(), words(), words(), words()];
	const tab = (act: string, ...kids: Node[]) => h("button", { type: "button", "data-act": act }, ...kids);
	const list = tab("list", glyph("list"), count, listWord), term = tab("term", hc("span", "ade-to-term", glyph("term"), termWord), hc("span", "ade-to-talk", glyph("talk"), talkWord));
	const paused = tab("paused", glyph("paused"), pausedWord), more = tab("more", glyph("more"), moreWord), bar = hc("nav", "ade-bar", list, term, paused, more);
	count.hidden = bar.hidden = true; // until `draw` gives its buttons their words

	const title = h("h2", null), shutter = tap("x", "×"), own = h("h3", null), commands = hc("div", "ade-cmds"), whole = h("h3", null);
	const fresh = tap("ade-item ade-new"), acts = hc("div", "ade-acts", fresh), facts = tap("ade-item pz-info");
	const box = h("section", { class: "ade-sheet", role: "dialog" }, h("header", null, title, shutter), facts, own, commands, whole, acts);
	box.hidden = true;
	const step = phoneSheet(() => close()); // Back shuts it
	/** Shuts the sheet; false when it was shut. */
	function close(): boolean {
		if (box.hidden) return false;
		box.hidden = true;
		step(false);
		return true;
	}
	/** The header's Terminal switch, where the agent on the page has a terminal. */
	const terminal = () => shell.querySelector<HTMLElement>('.comms-head [data-mode="term"]');
	const toTerminal = () => {
		const b = terminal();
		if (b && !b.closest("[hidden]")) b.click();
	};
	/** A command is the composer's to press: its confirm and its refusal show under the box, so the conversation is on show first. */
	function run(press: () => void) {
		close();
		if (shell.querySelector(".comms-in > .term-root:not([hidden])")) toTerminal();
		press();
	}
	/** The commands as the composer's row has them now (cmdrow.ts): the same words, the same press, dimmed for the same reason. */
	function offered(): HTMLElement[] {
		const row = shell.querySelector(".composer .cmd-buttons"), slash = shell.querySelector<HTMLButtonElement>(".composer .cmd-slash");
		if (!slash || slash.hidden) return [];
		const item = (said: string, note: string | undefined, press: () => void, off: boolean) => {
			const b = tap("ade-item", h("span", null, said), note ? h("small", null, note) : null);
			if (off) b.setAttribute("aria-disabled", "true");
			b.onclick = () => run(press);
			return b;
		};
		return [...[...(row?.children ?? [])].map((c) => {
			const b = c as HTMLElement, told = b.getAttribute("title") ?? "", name = told.split(" ")[0]!.slice(1), off = b.getAttribute("aria-disabled") === "true";
			return item(b.querySelector("span")?.textContent ?? `/${name}`, off ? told.slice(name.length + 2) : (b.querySelector("i")?.textContent ?? DOES[name]?.()), () => b.click(), off);
		}), item(m.ade_other_cmds(), undefined, () => slash.click(), Boolean(slash.disabled))];
	}
	function open() {
		const items = offered();
		commands.replaceChildren(...items);
		own.hidden = commands.hidden = !items.length;
		// 新增 agent opens what the list's ＋ opens (adelist.ts `opener`).
		const add = shell.querySelector<HTMLElement>(".ade-add") ?? document.querySelector<HTMLElement>(".ade-add");
		for (const name of ["open", "ws"] as const) add?.dataset[name] === undefined ? delete fresh.dataset[name] : (fresh.dataset[name] = add.dataset[name]);
		box.hidden = false;
		step(true);
	}
	// A press on the bar shuts what is open and does its own thing; the button of what was open only shuts it.
	list.onclick = () => void (shutSheets().has("list") || document.dispatchEvent(new Event("sb-drawer")));
	term.onclick = () => (shutSheets(), toTerminal());
	// The door (adefoot.ts), in the list, and the header's 資訊 are pressed for him.
	paused.onclick = () => void (shutSheets().has("paused") || document.querySelector<HTMLElement>(".pz-door")?.click());
	facts.onclick = () => (close(), shell.querySelector<HTMLElement>(".head-info")?.click());
	more.onclick = () => void (shutSheets().has("more") || open());
	shutter.onclick = () => void close();
	// What leads elsewhere shuts the sheet behind it; the header's notices open over it.
	box.addEventListener("click", (e) => (e.target as Element).closest("a[data-route], button[data-open], #roster-open, #lan-wait, #yard-loose") && close());
	document.addEventListener("click", (e) => (e.target as Element | null)?.closest?.("#link-alerts-pop a[data-route]") && close());

	const icon = iconSlot(), who = h("b", null), go = hc("span", "ade-next-go"), next = hc("a", "ade-next", icon, who, go);
	let line: Line | undefined;
	/** 看下一位 stands over the message box of the conversation on the page, which is mounted anew for every agent. */
	function place() {
		const box = line && narrow() ? shell.querySelector<HTMLElement>(".comms-in .composer-root") : null;
		if (!box) return void next.remove();
		if (next.nextElementSibling !== box) box.before(next);
	}
	// The header's notices open over the sheet, and Back shuts them first.
	for (const pop of shell.querySelectorAll<HTMLElement>("#done-pop, #link-alerts-pop")) {
		const shown = phoneSheet(() => pop.hidePopover());
		pop.addEventListener("toggle", (e) => shown((e as ToggleEvent).newState === "open"));
		psheet(pop, { shut: () => pop.hidePopover(), tab: "more" });
	}
	// The facts of an agent with what it shows shut by their own ×; a form or a terminal is layer.ts's.
	const dossier = shell.querySelector<HTMLElement>("#dossier");
	if (dossier) psheet(dossier, { shut: () => dossier.querySelector<HTMLElement>(".d-x")?.click(), tab: "more", open: () => dossier.classList.contains("full") });
	const view = shell.querySelector("#session-view");
	if (view) new MutationObserver(place).observe(view, { childList: true });

	psheet(box, { shut: close, tab: "more", open: () => !box.hidden });

	return {
		bar, sheet: box, acts, more, close,
		/** The words, which the language and the theme can change while the page stands, and what has nothing to show: a plain terminal, or no agent. */
		draw(on: boolean, over: boolean) {
			bar.hidden = !on;
			if (!on) return void (close(), (line = undefined), place());
			[listWord.textContent, termWord.textContent, talkWord.textContent, moreWord.textContent, facts.textContent] = [m.ade_bar_list(), m.terminal(), m.ade_to_chat(), m.menu_more(), m.ade_info()];
			[title.textContent, own.textContent, whole.textContent, fresh.textContent] = [m.menu_more(), m.ade_this_agent(), m.ade_all(), m.ade_new()];
			box.setAttribute("aria-label", m.menu_more());
			shutter.setAttribute("aria-label", m.close());
			term.disabled = over;
			place();
		},
		/** How much is paused, on the bar's button; `note`: that the pane did not load. */
		paused(n: number, note?: string) {
			pausedWord.textContent = note ?? doorWord(n);
		},
		/** How many need him, and the first of them that is not on the page (adelist.ts); a search changes neither. */
		needs(n: number, first: Line | undefined) {
			count.textContent = String(n);
			count.hidden = !n;
			list.setAttribute("aria-label", n ? m.ade_bar_list_need({ n }) : m.ade_bar_list());
			line = first;
			if (first?.state && first.route) {
				drawState(next, icon, first.state);
				who.textContent = shownName(first);
				go.textContent = m.ade_next();
				next.setAttribute("aria-label", `${m.ade_next()}：${shownName(first)}`);
				aim(next, first.route);
			}
			place();
		},
	};
}
