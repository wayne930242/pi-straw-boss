import type { Item, Tool } from "../src/items.ts";
import { plainError } from "./adeerror.ts";
import { ANSWER_LINES, DIFF_LINES } from "./adelimits.ts";
import { h, type Kid } from "./dom.ts";
import { m } from "./sentences.ts";

// How ADE draws the entries of a conversation (chat.ts asks for them while the page is in ADE; the other modes keep their own): a tool call as one line, what it did and how it ended, that opens on its output or on the edit's own diff; a long answer or diff folded.
// The look is adetalk.css. A diff is built when its row is first opened, so a long conversation opens as fast as before.

const VERB: Record<string, () => string> = { bash: m.ade_run, edit: m.ade_edit, write: m.ade_write, read: m.ade_read };
const took = (s: number) => (s < 10 ? m.ade_seconds({ n: s.toFixed(1) }) : s < 60 ? m.ade_seconds({ n: String(Math.round(s)) }) : m.ade_minutes({ n: String(Math.round(s / 60)) }));
const unfold = (label: string) => h("button", { type: "button", class: "ade-more" }, label);

const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-｠]/g, COLUMN = 96; // the column holds 48 wide characters, or about 96 narrow ones
/** About how many lines an answer takes in the reading column. Counted, not measured: measuring would lay out every entry when a conversation opens. */
export const linesOf = (text: string) => text.split("\n").reduce((n, line) => n + Math.ceil((line.trim().length + (line.match(WIDE)?.length ?? 0)) / COLUMN), 0);
/** A block he answers (pi-better-show's kinds): what he is asked is never folded. */
const ASKING = /^ {0,3}(?:`{3,}|~{3,})[ \t]*(?:options|form|review|suggest|checklist)(?=\s|$)/im;
/** Whether an entry of the agent asks him something: a tool that waits for his answer. */
export const asking = (it: Item) => Boolean(it.tools?.some((t) => ASKERS.has(t.name)));
const ASKERS = new Set(["ask_user_question", "ask_user", "question", "robot_hand", "secret_drop", "boss_wait_ask", "link_request"]); // auto.ts WAITING, and the older ask_user
/** An answer, folded when it is long and asks him nothing. The entry says when it is not: `data-newest`, or `data-open` once he unfolded it or since a question came right after it (chat.ts). */
export function answer(words: HTMLElement, text: string): HTMLElement {
	if (linesOf(text) <= ANSWER_LINES || ASKING.test(text)) return words;
	const more = unfold(m.ade_whole()), box = h("div", { class: "ade-fold" }, words, more);
	box.style.setProperty("--lines", String(ANSWER_LINES));
	more.onclick = () => void (box.closest<HTMLElement>(".tx")!.dataset.open = "");
	return box;
}
/** How a turn that did not end well ended. */
export const stopped = (it: Item) => (it.stop === "aborted" ? m.ade_aborted() : it.stop === "length" ? m.ade_length() : it.error || it.stop ? plainError(it.error).title : undefined);

/** One line of pi's diff: a sign, the line's number, the line; a line without a number stands for the ones left out between two changes. */
function diffLine(line: string) {
	const [, sign = " ", n = "", code = line] = /^([ +-])\s*(\d*) ?(.*)$/s.exec(line) ?? [];
	return h("div", { class: "dl", "data-sign": n ? sign : "gap" }, h("i", null, n), h("b", null, sign === "-" ? "−" : sign.trim()), h("span", null, n ? code : "⋯"));
}
function drawDiff(box: HTMLElement, it: Item, whole: () => Promise<Item | undefined>, all = false) {
	if (it.diff === undefined) return void box.replaceChildren(h("pre", { class: "out" }, it.text ?? ""));
	const lines = it.diff.split("\n"), cut = !all && lines.length > DIFF_LINES, more = cut || (!all && it.diffMore) ? unfold(m.ade_rest()) : undefined;
	box.replaceChildren(...(cut ? lines.slice(0, DIFF_LINES) : lines).map(diffLine), ...(more ? [more] : []));
	if (more) more.onclick = () => (it.diffMore ? fetchDiff(box, more, whole) : drawDiff(box, it, whole, true));
}
function fetchDiff(box: HTMLElement, more: HTMLButtonElement, whole: () => Promise<Item | undefined>) {
	more.disabled = true;
	void whole().then((it) => (it ? drawDiff(box, it, whole, true) : (more.textContent = m.unavailable())), () => (more.textContent = m.unavailable()));
}

export interface Row { /** How long it ran, when the entries' times tell. */ seconds?: number; aside?: Kid; /** What stands for the call's summary. */ line?: Kid; args: Kid[]; result?: Kid; /** The result's entry whole, for the rest of a diff. */ whole(): Promise<Item | undefined> }
/** A tool call as a row. One that failed says so in the error's colour, and stays shut: the boss, 12/29. The arguments show unless the line already says them: a file read or edited, a command of one line. */
export function toolRow(t: Tool, r: Item | undefined, { seconds, aside, line, args, result, whole }: Row): HTMLDetailsElement {
	const failed = Boolean(r?.isError), diff = r && (r.diff !== undefined || r.diffMore), told = t.name === "edit" || (t.name === "bash" && !/\\n/.test(t.args ?? ""));
	const end = !r ? m.ade_running() : r.edits ? `+${r.edits[0]} −${r.edits[1]}` : [failed ? m.ade_failed() : m.ade_done(), seconds !== undefined && took(seconds)].filter(Boolean).join(" · ");
	const box = diff ? h("div", { class: "ade-diff" }) : undefined;
	const row = h("details", { class: "act" }, h("summary", { "data-mark": !r ? "working" : failed ? "error" : "done" }, h("span", { class: "verb" }, VERB[t.name]?.() ?? t.name), line ?? h("span", { class: "sum", title: t.summary }, t.summary), aside, h("small", null, end)), ...(told ? [] : args), box ?? result);
	if (box) row.addEventListener("toggle", () => {
		if (r!.diff !== undefined) return drawDiff(box, r!, whole);
		const more = unfold(m.ade_rest());
		box.replaceChildren(more);
		fetchDiff(box, more, whole);
	}, { once: true });
	return row;
}
