import type { Ask, Pending } from "../src/ask.ts";
import type { Answerable, Choice, Reply } from "../src/owners.ts";
import { access, answered, controlsOf, type DialogState, keyOf, panelChange, resultOf } from "./ask/flow.ts";
import { actions, choices, type Group, mark, option, question, say, sendButton, statusLine, wire } from "./askview.ts";
import { untilElsewhere } from "./focusback.ts";
import { h } from "./dom.ts";
import { m } from "./sentences.ts";
import type { Answer } from "./post.ts";
import { openThen } from "./terminalthen.ts";
export { cancellable } from "./ask/flow.ts";

// In alerts and above the composer, answer a relayed selector or questionnaire with choices or words, never keys. The owner checks its own copy.
// Unmatched or multiple dialogs stay read-only; Show terminal opens the session except for secret_drop, entered in the terminal only (SB-F001).
// Picks, words and notes belong to the dialog and digest, even across read-only or missing snapshots. Check again resends the same answer by id.

export type AnswerPost = (action: "answer", body: Record<string, unknown>) => Promise<Answer>;
interface Pick { choice?: number; answers?: Reply[] }
const how = (a: Ask) => (a.multiple ? m.ask_several() : a.freeform && a.options.length ? m.ask_own_words() : "");
const block = (a: Ask, list: boolean) => h("div", { class: "ask-one" }, a.header && h("b", { class: "ask-head" }, a.header), question(a.question), a.context && h("div", { class: "ask-ctx" }, a.context),
	a.options.length > 0 && h("ol", { class: "ask-opts", "aria-label": m.options() }, ...a.options.map((o) => h("li", { class: "ask-opt" }, h("b", null, o.title), o.description && h("small", null, o.description)))), list && how(a) && h("small", { class: "ask-how" }, how(a)));
/** C0 and C1 controls but tab and newline, and Unicode format characters (bidi overrides, zero-width marks), drawn as U+FFFD: the text is shown as text, and the digest covers the raw one. */
export const visible = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Cf}]/gu, "\ufffd");
/** The choices a page offers, with their indexes: all of them on every page, one that acts on the GUI's computer (robot_hand's clipboard) too; its note says where it acts. */
export const offered = (a: Answerable) => (a.select?.choices ?? []).map((c, i) => ({ ...c, i }));
export const replyOf = (picks: Set<number>, text: string, note: string): Reply => ({ ...(picks.size ? { choices: [...picks].sort((a, b) => a - b) } : {}), ...(text.trim() ? { text } : {}), ...(note.trim() ? { note } : {}) });
export const bodyOf = (a: Answerable, pick: Pick, answerId: string) => ({ dialog: a.dialog, digest: a.digest, answerId, ...pick });
export const cancelOf = (a: Answerable, answerId: string) => ({ dialog: a.dialog, digest: a.digest, answerId, cancel: true }); // its own id, never a pick
/** The server's reasons (src/ask.ts, src/dialogs.ts) in the page's language; another one is shown as it came. */
const BESIDE = "It has another call open in the same step, so its terminal may show something else."; // src/ask.ts, which reads files and stays out of the bundle
const BUSY = "An answer is on its way; check the terminal.", THERE = "Answer it in the terminal.", SECRET = "It waits for a secret.", NAMES = new Set([BUSY, THERE, SECRET]); // these name the terminal themselves
const WHY: Record<string, () => string> = { [BESIDE]: m.ask_why_beside, [THERE]: m.answer_it, "It asks several questions at once.": m.ask_why_questions, [SECRET]: m.secret_terminal, "It waits on more than one dialog.": m.ask_why_several, "It waits on a dialog.": m.waits_dialog, "Its question could not be read.": m.ask_why_unread, "It is too long to show here; answer it in the terminal.": m.ask_why_long, "Its call is too long to read here.": m.ask_why_long, [BUSY]: m.ask_why_busy, "The question here differs from the one in the terminal; answer it there.": m.ask_why_differs };
const REFUSED: Record<string, () => string> = { digest: m.refused_digest, "not-allowed": m.refused_not_allowed, malformed: m.refused_malformed };
function words({ kind, reason, by, status, retry }: ReturnType<typeof resultOf>, cancelled: boolean): [tone: string, text: string, again?: true] {
	if (kind === "accepted") return ["ok", cancelled ? m.cancelled() : m.answered()];
	if (kind === "stale") return ["error", by === "local" ? m.stale_local() : by === "cancel" ? m.stale_cancel() : m.stale_closed()];
	if (kind === "rejected") return ["error", (Object.hasOwn(REFUSED, String(reason)) ? REFUSED[String(reason)]! : m.rejected)()];
	if (kind === "busy") return ["error", m.answer_busy()];
	return retry ? ["error", m.not_confirmed(), true] : ["error", reason ?? m.refused({ status: status! })];
}
export const said = (r: Answer, cancelled = false) => words(resultOf(r), cancelled);
/** `focus` returns when the panel comes back; `lost` when a disabled control is enabled again. */
interface Panel extends DialogState { copy?: string; first?: () => boolean; el: HTMLElement; note: HTMLElement; send?: HTMLButtonElement; cancel?: HTMLButtonElement; controls: (HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement)[]; pick: () => Pick | undefined; focus?: HTMLElement; lost?: HTMLButtonElement | HTMLInputElement; away?: boolean }

/** A long question scrolls inside its card on a phone (style.css, the card's `max-height`): `data-more` is set while more of it lies below, with the words the cue says, so a list that ends under the Send row is never taken for the whole list. */
function cue(el: HTMLElement) {
	if (el.dataset.cued) return;
	el.dataset.cued = "1";
	const check = () => {
		el.toggleAttribute("data-more", el.scrollHeight - el.scrollTop - el.clientHeight > 4);
		for (const acts of el.querySelectorAll<HTMLElement>(".ask-acts")) acts.dataset.cue = m.ask_more(); // attr() reads the element the pseudo-element belongs to
	};
	for (const type of ["scroll", "input"]) el.addEventListener(type, check, { passive: true }); // typing grows a textarea
	if (typeof ResizeObserver !== "undefined") new ResizeObserver(check).observe(el);
	if (typeof MutationObserver !== "undefined") new MutationObserver(check).observe(el, { childList: true, subtree: true, characterData: true }); // at max-height the scroller's own box does not resize when its content grows
	if (typeof requestAnimationFrame !== "undefined") requestAnimationFrame(check);
}

let whys = 0;
export function mountAsk(root: HTMLElement, post: AnswerPost, remote = location.hostname !== "127.0.0.1", terminal?: { key: string; show(): void }, accepted?: (opened: boolean) => void, terminalLabel: () => string = m.show_terminal, box: boolean | (() => boolean) = false) {
	// `cur` is the panel on show, drawn for `shown`; `kept` is the newest one that answers, which comes back as it was when its dialog does.
	let shown: Pending | undefined, cur: Panel | undefined, kept: Panel | undefined, ready = false, why: string | undefined, busy = false, leave: ReturnType<typeof setTimeout> | undefined;
	const draw = () => {
		if (!cur) return;
		const had = document.activeElement as HTMLButtonElement | null, idle = !had || had === document.body;
		if (!idle && had !== cur.lost) cur.lost = undefined; // the user took the focus elsewhere
		const { disabled, away } = controlsOf(cur, ready, busy);
		cur.controls.forEach((c) => (c.disabled = disabled));
		if (cur.send) cur.send.disabled = disabled || !cur.pick();
		if (why && away) (say(cur.note, "", why), (cur.away = true)); // a remote base that takes no answer says so beside the greyed choices
		else if (cur.away) (say(cur.note, "", ""), (cur.away = false));
		if (had && cur.el.contains(had) && had.disabled) (cur.lost = had, untilElsewhere(cur)); // a browser moves the focus off a disabled control, to the body
		const back = cur.lost;
		if (back && !back.disabled && cur.el.contains(back) && (!document.activeElement || document.activeElement === document.body)) (back.focus(), (cur.lost = undefined));
	};
	async function answer(x: Panel, body: Record<string, unknown>) {
		[x.sending, busy, x.spell] = [true, true, false];
		draw();
		say(x.note, "", m.sending());
		const result = resultOf(await post("answer", body).catch(() => undefined)), again = h("button", { type: "button", class: "cmp-link" }, m.check_again());
		again.onclick = () => void answer(x, body); // the same answer, by the same id: never a second one
		const [tone, text] = words(result, body.cancel === true);
		[x.done, x.sending, busy, x.busy] = [result.done, false, false, result.busy], x.el.toggleAttribute("data-over", result.kind === "accepted" || result.kind === "stale"); // ADE's card no longer says that it waits
		say(x.note, tone, text, ...(result.retry ? [again] : []));
		// An accepted answer that leaves a step in a terminal opens it, whichever view this is (terminalthen.ts): `terminal` is how this view shows the session's.
		const { then } = result, instead = then && openThen(then, { key: terminal?.key ?? "", command: x.copy, answerId: String(body.answerId ?? "") });
		if (instead) say(x.note, tone, `${text} ${instead}`);
		draw();
		x.note.scrollIntoView?.({ block: "nearest" }); // a long panel scrolls: its outcome must be read
		if (accepted && result.kind === "accepted") setTimeout(() => accepted(Boolean(then) && !instead), then && !instead ? 0 : 1200); // an alert's dialog closes once its answer landed, after its outcome shows; at once when it sent the user to a terminal
	}
	function select(x: Panel, a: Answerable, mayPick: (c: Choice) => boolean) {
		let chosen: number | undefined;
		const all = offered(a), opts = all.map((c) => option("radio", visible(c.label), [c.note && visible(c.note)], () => ((chosen = c.i), opts.forEach((o, k) => mark(o, k === c.i)), draw()), c.i + 1)); // the terminal's numbers
		const copy = a.select?.copy !== undefined && h("button", { type: "button", class: "cmp-link" }, m.copy_command()); // the browser's clipboard; it answers nothing
		if (copy) (copy.disabled = !navigator.clipboard), (copy.onclick = () => void navigator.clipboard.writeText(a.select!.copy!).then(() => say(x.note, "ok", m.copied()), () => say(x.note, "error", m.clipboard_refused())));
		const usable = opts.filter((_, k) => mayPick(all[k]!)), off = opts.filter(o => !usable.includes(o)); // disabled choices keep their numbers but stay out of controls, which draw() enables
		off.forEach((o) => (o.disabled = true));
		const why = off.length > 0 ? h("p", { class: "ask-why ask-reason", id: `ask-why-${++whys}` }, m.ask_here_only()) : undefined; // one reason for every choice this page may not make (WC: the disabled choice says why)
		if (why) off.forEach((o) => o.setAttribute("aria-describedby", why.id));
		x.pick = () => (chosen === undefined ? undefined : { choice: chosen });
		x.first = wire(x.el, [{ opts, multiple: false, answered: () => chosen !== undefined }], () => x.send);
		x.controls = usable;
		return [h("pre", { class: "ask-title" }, visible(a.select!.title)), choices("radiogroup", m.choices(), ...opts), ...(why ? [why] : []), actions(x.send, x.cancel, copy)];
	}
	function questions(x: Panel, a: Answerable) {
		const state = a.questions!.map(() => ({ picks: new Set<number>(), text: h("textarea", { rows: "1", maxlength: "8192", class: "ask-own", placeholder: m.own_answer_placeholder(), "aria-label": m.own_answer() }), note: h("input", { type: "text", maxlength: "2048", class: "ask-own ask-memo", placeholder: m.note_placeholder(), "aria-label": m.note() }) }));
		const groups: Group[] = [], blocks = a.questions!.map((q, i) => {
			const s = state[i]!, role = q.multiple ? "checkbox" : "radio";
			const opts = q.options.map((o, k) => option(role, o.title, [o.description, o.preview && m.has_preview()], () => {
				if (!q.multiple) (s.picks.clear(), (s.text.value = ""));
				s.picks.has(k) ? s.picks.delete(k) : s.picks.add(k);
				opts.forEach((b, n) => mark(b, s.picks.has(n)));
				draw();
			}));
			s.text.oninput = () => (q.multiple || (s.picks.clear(), opts.forEach((b) => mark(b, false))), draw());
			x.controls.push(...opts, s.text, s.note);
			groups.push({ opts, multiple: Boolean(q.multiple), own: s.text, note: s.note, answered: () => answered(s.picks, s.text.value) });
			return h("div", { class: "ask-one" }, q.header && h("b", { class: "ask-head" }, q.header), question(q.question), choices(q.multiple ? "group" : "radiogroup", m.options(), ...opts), s.text, s.note);
		});
		x.pick = () => (groups.every(g => g.answered()) ? { answers: state.map((s) => replyOf(s.picks, s.text.value, s.note.value)) } : undefined);
		x.first = wire(x.el, groups, () => x.send);
		return [...blocks, actions(x.send, x.cancel)];
	}
	function build(p: Pending): Panel {
		const asks = p.asks ?? (p.ask ? [p.ask] : []), list = asks.length > 1;
		const { answer: a, secret, remote: elsewhere, cancel, usable, retain } = access(p, remote, typeof box === "function" ? box() : box); // the net may not have been read when the view opened
		const x: Panel = { retain, copy: a?.select?.copy, key: keyOf(p), el: h("section", { class: "ask" }), note: statusLine(), controls: [], pick: () => undefined, done: false, sending: false };
		if (a) (x.send = sendButton()).onclick = () => void (x.pick() && answer(x, bodyOf(a, x.pick()!, crypto.randomUUID())));
		if (a && cancel) (x.cancel = h("button", { type: "button", class: "ask-cancel", tabindex: "0" }, m.cancel())).onclick = () => void answer(x, cancelOf(a, crypto.randomUUID())); // no pick needed: it ends the dialog the way Escape does in the terminal, the owner's own cancelled result
		const why = p.why && (WHY[p.why]?.() ?? p.why), term = h("p", { class: "ask-term" }, p.unlinked ? [asks.length > 0 && why, m.ask_unlinked()].filter(Boolean).join(" ") : why && asks.length ? (NAMES.has(p.why!) ? why : `${why} ${m.answer_it()}`) : `${list ? m.answer_them() : m.answer_it()} ${list || !asks[0] ? "" : how(asks[0])}`.trim());
		const show = terminal && !secret && h("button", { type: "button", class: "cmp-link" }, terminalLabel());
		if (show) show.onclick = terminal.show;
		const during = p.answer?.twin && p.tool && p.tool !== "dialog" ? [h("p", { class: "ask-why" }, m.opened_during({ tool: p.tool }))] : []; // a dialog bound to the one call in flight may be unrelated to it
		x.el.append(...during, ...(a ? (a.select ? select(x, a, usable) : questions(x, a)) : [...(asks.length ? asks.map((y) => block(y, list)) : [h("p", { class: "ask-why" }, secret ? (elsewhere ? m.secret_remote() : m.secret_terminal()) : (why ?? m.waits_dialog()))]), actions(secret ? h("p", { class: "ask-term" }, m.answer_it()) : !p.unlinked && !asks.length && NAMES.has(p.why ?? "") ? undefined : term, show)]), x.note);
		if (x.cancel) x.controls.push(x.cancel); // draw() enables it with the rest
		return x;
	}
	/** Puts a panel on the page, or none. The one leaving notes what had the focus in it, and on coming back takes it again (scrolled into view) if nothing else has it. */
	const show = (p?: Pending, x?: Panel) => {
		const had = document.activeElement as HTMLElement | null;
		if (cur && cur !== x) cur.focus = cur.el.contains(had) ? had! : undefined;
		[shown, cur, kept] = [p, x, x?.retain ? x : kept];
		root.replaceChildren(...(x ? [x.el] : []));
		if (x) cue(x.el);
		draw();
		if (x?.focus && (!document.activeElement || document.activeElement === document.body)) x.focus.focus();
	};
	return {
		/** The focus goes into the form (askkeys.ts `wire`). */
		enter: () => Boolean(cur && !cur.done && cur.first?.()),
		/** Press the panel's Cancel; when it cannot be pressed, Zen's Esc skips the card instead. */
		cancel() { const b = cur && !cur.done ? cur.cancel : undefined; return Boolean(b && !b.disabled && (b.click(), true)); },
		sending: () => busy, // any answer from this panel set is on its way (the panel on show may be another by then)
		/** The unit's pending dialog now, and whether it can be answered or its pane brought forward (it waits and the stream is up). */
		update(next: Pending | undefined, can: boolean, reason?: string) {
			[ready, why] = [can, reason];
			if (next) leave = void clearTimeout(leave);
			const change = panelChange(next, shown?.callId, cur, kept);
			if (change === "linger") leave ??= setTimeout(() => ((leave = undefined), show()), 6000); // from the first update without the unit, so the outcome can be read
			else if (change === "clear") show();
			else if (change === "build" || change === "restore") show(next, change === "build" ? build(next!) : kept);
			else if (cur) {
				if (change === "spell") cur.spell = true;
				if (change === "reopen") [cur.done, cur.busy] = [false, false], say(cur.note, "", m.other_answer());
				shown = next;
			}
			draw();
		},
	};
}
