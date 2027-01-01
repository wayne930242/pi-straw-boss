import type { Mark } from "../src/netdata.ts";
import type { Compact } from "../src/contracts/snapshot.ts";
import { bare, inAde, nearCompact } from "./adelimits.ts";
import { goesOn } from "./agent.ts";
import { type Cmd, compactAsk, endingAsk, mountCommands, offeredBy, stepOf } from "./cmdrow.ts";
import { h } from "./dom.ts";
import { m } from "./sentences.ts";
import { headLine } from "./headline.ts";
import { type Answer, sendFile } from "./post.ts";
import { mountSlash } from "./slash.ts";
import { operateWhy } from "./termwords.ts";
import { towerWhy } from "./towerturns.ts";

// The composer under a unit's comms log. What is typed goes to the unit's terminal through Herdr, as if typed there: Enter sends it (a
// prompt when idle, a steering message while it works), Alt+Enter queues it as a follow-up while it works, Shift+Enter adds a line, and a
// leading / or ! runs a pi or shell command; while a `/name` is typed, a menu lists the session's matching commands (slash.ts), and the starred ones are buttons under the box (cmdrow.ts). It lands after any unsent text in that terminal's editor and is submitted with it (D2). Commands
// that end or replace the session ask first, and so does Stop; the server refuses them unconfirmed as well. Only text the server confirmed
// Herdr took leaves the box (edits made meanwhile stay), and a send Herdr did not confirm is never retried. An IME's composing Enter is the
// IME's; on a touch screen Enter adds a line and the Send button sends. The draft is kept per session for this tab, and so is what the page could
// not say when the answer came (the route had left, or the page reloaded): a refusal's reason, an unconfirmed send, an edit of text that already went.

export const MAX_TEXT = 16_384;
type Note = [tone: string, text: string];
export const ENDING = /^\s*\/(quit|exit|new|resume|fork|clone|import|reload)(?=\s|$)/;
/**
 * The command in `text` that ends or replaces the session it is sent to, which asks first; none for a tower the sb server runs: its composer is the boss conversation's, where exactly `/quit` leaves it and `/new` starts over
 * (src/control.ts), so neither ends a pi session to confirm.
 */
export const endsSession = (text: string, unit: Pick<Unit, "wakes">): string | undefined => (unit.wakes ? undefined : text.match(ENDING)?.[0].trim());
export type Post = (action: "input" | "keys" | "focus" | "answer" | "mirror" | "commands" | "dequeue", body: Record<string, unknown>) => Promise<Answer>;
type Flight = { sent?: string; answer: Promise<Answer>; /** What the composers say once it went. */ said?: string };
// Sends on their way, by session key. They outlive a composer replaced meanwhile (the route left and came back), whose successor waits for
// them before it sends again and settles its own box, so text is neither shown as unsent after it went nor sent twice.
const flights = new Map<string, Flight>();
/**
 * The composers on the page. One session can have two: Dashboard's comms stay mounted under Zen, and Zen's session for company under Dashboard. They are one box to the boss, so they hold one text and wait for the same sends: what one is
 * given the others show at once (`editDraft`), whether or not the storage takes it.
 */
interface Mounted { key: string; form: HTMLElement; box: HTMLTextAreaElement; note: HTMLElement; show(text: string): void; say(text: string, tone?: string): void; land(f: Flight): unknown; landTake(f: Promise<Answer | undefined>): unknown }
let mounted: Mounted[] = [];
const here = (key: string) => (mounted = mounted.filter((c) => c.form.isConnected)).filter((c) => c.key === key);
/** The tab's storage, which a browser may refuse: then it holds nothing, and `store` is false. */
const stored = (slot: string) => {
	try {
		return sessionStorage.getItem(slot);
	} catch {
		return null;
	}
};
const store = (slot: string, text?: string) => {
	try {
		return text ? sessionStorage.setItem(slot, text) : sessionStorage.removeItem(slot), true;
	} catch {
		return false;
	}
};
/** The sessions that `sb-draft:<session><of>` keeps something for. */
const slots = (of = "") => {
	try {
		return Object.keys(sessionStorage).flatMap((slot) => ((key) => (key && !key.includes(":") ? [key] : []))(slot.startsWith("sb-draft:") && slot.endsWith(of) ? slot.slice(9, slot.length - of.length) : ""));
	} catch {
		return [];
	}
};
/** Drafts the storage refused, for the next composer of the session. */
const unstored = new Map<string, string>();
/** A session's draft as it is now: what its composers on the page hold, or with none there the stored one. */
export const draftOf = (key: string): string => here(key)[0]?.box.value ?? unstored.get(key) ?? stored(`sb-draft:${key}`) ?? "";
/** The one writer of a draft, and only this file's: words from elsewhere come in through `joinDraft` and go out through `liftDraft`, which both leave the ones on their way in front. Whatever ends later than it began (a send, a take-back, an upload, words that move to another tower's box) edits the draft as it is now through here, and never writes back a text it held: the composer it began in may have left, and he may have typed on or sent. */
function editDraft(key: string, edit: (now: string) => string) {
	const next = edit(draftOf(key));
	store(`sb-draft:${key}`, next) ? unstored.delete(key) : unstored.set(key, next);
	for (const c of here(key)) c.show(next);
}
/** What of the draft is on its way: it stays in front until its answer, which takes it from there (`settle`). */
const ahead = (key: string, now: string) => ((sent) => (now.startsWith(sent) ? sent : ""))(flights.get(key)?.sent ?? "");
/** Puts words into a session's draft, in front of his other ones and behind those on their way. */
export function joinDraft(key: string, words: string) {
	editDraft(key, (now) => {
		const sent = ahead(key, now), joined = withPulled(words, settle(now, sent));
		return sent ? `${sent}\n${joined}` : joined;
	});
}
/** Takes the words out of a session's draft, to move them to another box. Those on their way stay until their answer. */
export function liftDraft(key: string): string {
	const now = draftOf(key), sent = ahead(key, now), words = settle(now, sent);
	if (words) editDraft(key, () => sent);
	return words;
}
/** Another box for the draft of a session that has no composer: what he types there is the draft. Gives how the box takes what was written elsewhere or went, also while he is in it. */
export function draftBox(key: string, box: HTMLTextAreaElement) {
	let own: string | undefined;
	box.oninput = () => { liftDraft(key); if (box.value) joinDraft(key, box.value); own = draftOf(key); };
	return () => { const now = draftOf(key); if (now !== own && box.value !== now) box.value = now; own = now; };
}
/** Takes from the draft the words that went from such a box; what he wrote since stays. */
export const wentOff = (key: string, sent: string) => editDraft(key, (now) => ((words) => (words.trim() ? words : ""))(settle(now.trimStart(), sent)));
/** The note the session's next composer says; none forgets it. */
const leaveNote = (key: string, n?: Note) => store(`sb-draft:${key}:note`, n && JSON.stringify(n));
/** The sessions whose box he types on in while the agent goes on in a new one (`hold`): their words stay in it until it is let go. */
const held = new Set<string>();
/** Says it in every composer of the session that stays; false when none does. */
const tell = (key: string, text: string, tone = "") => !held.has(key) && here(key).map((c) => c.say(text, tone)).length > 0;
/** The sessions whose words went on, and it was said. */
const told = new Set<string>();
/**
 * Moves the unsent words of a session to the one its agent goes on in, and says so there (`says`: also when there were none). They are only in the box: nothing is sent. Words on their way stay until their answer, and move then if they were
 * refused (`land`), with the reason.
 */
export function carryDraft(from: string, to: string, says = false) {
	if (held.has(from)) return;
	const kept = flights.has(from) || takes.has(from) ? undefined : recall(stored(`sb-draft:${from}:note`)), words = liftDraft(from);
	if (words) joinDraft(to, words);
	if (kept) leaveNote(from);
	if (!words && !kept && (!says || told.has(from))) return; // what came along with the words, a send that was not confirmed too, was said already
	told.add(from);
	const [tone, text]: Note = kept ?? ["ok", m.agent_went_on()];
	if (!here(to).map((c) => c.say(text, tone)).length) leaveNote(to, [tone, text]);
}
/** Every draft of a session that is over goes to the one its agent goes on in, and every note nobody has read there; those of sessions nobody has open too. */
export function carryDrafts() {
	for (const key of new Set([...slots(), ...slots(":note"), ...unstored.keys(), ...mounted.map((c) => c.key)])) {
		const on = draftOf(key) || stored(`sb-draft:${key}:note`) ? goesOn(key) : undefined;
		if (on) carryDraft(key, on.key);
	}
}
/** The sessions of the uploads on their way, one entry each. */
const uploads: string[] = [];
/** A file is on its way whose path a reload of the page would lose. */
export const uploading = () => uploads.length > 0;
/**
 * What the unit is doing while the box is open (sessionfacts.ts `activityOf`; none at rest, ended, or gone): `text` is the words, said to assistive tech and never drawn in the log; `mark` and `kind` tell the ring round the box which
 * state to show (style.css): working in its three kinds (the thought, a tool, a monitor watched), commanding, and the two that ask for the boss or failed, which stand still.
 */
export interface Activity { text: string; mark: Mark; kind: "thinking" | "tool" | "monitoring" }
/** `live`: its channel is open (scene.ts `closed`). `answerable`: its question panel on the page answers it. */
/** `wakes`: the tower of the sb server's service, which has no pi to type into while it stands by: Send posts a boss event that wakes it (the server's tower route). `held`: the service stopped waking after repeated crashes; a boss event still wakes it. `allyLive`: an ally run is working and no local run is (a message wakes a run of the boss's own). `ally`: the unit is an ally run's comms, which are read and never written to. */
export interface Unit { /** sb put it away until its wait ends: it has not ended. */ parked?: boolean; /** What stands in the box's place then (ADE, adeaway.ts). */ foot?: HTMLElement; commandHolder?: string; /** It has a pi of its own that takes commands: no tower. */ commands?: boolean; /** The tokens in use. */ ctx?: number; /** When pi compacts, and whether it does now. */ compact?: Compact; /** The head tower: its composer wakes it, and says so (it exists only from the first message). */ head?: boolean; /** Tower runs are headless: the head's composer reads `@<workspace>` (headline.ts). */ headless?: boolean; wakes?: boolean; /** The boss conversation is live (and not ending): a message continues it. */ conversation?: boolean; held?: boolean; allyLive?: boolean; /** The boss is in the live event run: a message goes to it. */ eventRun?: boolean; ally?: boolean; /** The unit is an event run's comms (read only; the boss writes to the tower). */ run?: boolean; name: string; control: boolean; live: boolean; mark: Mark; online: boolean; /** It has just left the net and may go on in a new session (agent.ts `soon`): the box stays open, and sending waits. */ soon?: boolean; /** The unit is a remote base's and its box cannot take typing now (greyed: not live): the notice says so, not that the stream is down. */ away?: boolean; answerable?: boolean; /** Zen's words-only item: it waits with no dialog open, so a reply in words is the answer and the waiting rule does not apply. */ unlocked?: boolean; activity?: Activity }

/** What became of a message sent past the box: it went, it did not, or nobody can say. */
export type Went = "went" | "refused" | "unsure";
/** What pi reads as its /compact, with or without instructions. */
const COMPACT = /^\/compact( |$)/;
/** The server's input API for one session. */
/** A file pasted, dropped, or picked: stored by the server, its path goes into the message (upload.ts). */
export const MAX_FILE = 20 * 1024 * 1024;
/** The note an answer leaves for a composer that is not there to say it: a refusal's reason, an unconfirmed send, or an edit of text that already went. */
export function aftermath(r: Answer, stored: string | undefined, sent: string, locale?: "en" | "zh-TW"): Note | undefined {
	if (!r.ok) return ["error", r.status === 504 ? m.unsure({}, locale ? { locale } : undefined) : (operateWhy(r, locale) ?? r.body.reason ?? m.refused({ status: r.status }, locale ? { locale } : undefined))];
	if (stored && !stored.startsWith(sent)) return ["ok", m.went()];
}
/** A stored note: ours is JSON [tone, text]; 0.5.0 stored the plain text of its note, shown as it is. */
export const recall = (raw: string | null): Note | undefined => {
	try {
		return raw?.startsWith("[") ? (JSON.parse(raw) as Note) : raw ? ["error", raw] : undefined;
	} catch {
		return ["error", raw!];
	}
};
/** What a mounted composer says once Herdr took `sent`; an empty box (the draft could not be stored) holds no edits. */
export const confirmed = (box: string, sent: string) => (box !== "" && !box.startsWith(sent) ? m.sent_edited() : "");
/** What stays in the box once `sent` was accepted: what was typed after it, or everything when the sent part was edited meanwhile. */
export const settle = (now: string, sent: string) => (now.startsWith(sent) ? now.slice(sent.length).replace(/^\n/, "") : now);
/** The box after the queue is taken back: the pulled messages in front of what was already typed, a blank line between, as pi puts them in its own editor. */
export const withPulled = (pulled: string, draft: string) => (draft.trim() ? `${pulled}\n\n${draft}` : pulled);
// A take-back (the queue's Edit) outlives its composer like a send does: the server clears pi's queue and editor before it answers, so the answer is the only copy
// of the messages. Each take-back carries an id the page made; the session keeps what it handed over for the same id asked again (src/bridge.ts, ten minutes), so an
// answer that got lost (the route left, the network dropped, the page reloaded) is fetched by pressing Edit again.
const takes = new Map<string, Promise<Answer | undefined>>();
const TAKE_KEEP_MS = 540_000, ids = new Map<string, { id: string; at: number }>();
const takeSlot = (key: string) => `sb-draft:${key}:take`;
/** The id of this session's take-back that has no settled answer yet, while the session still keeps its messages. */
export function recallTake(key: string, now = Date.now()): string | undefined {
	let t = ids.get(key);
	if (!t) {
		const [at, id] = (stored(takeSlot(key)) ?? "").split(":"); // storage refused: the id lives in this page only
		if (id && Number(at) > 0) ids.set(key, (t = { id, at: Number(at) }));
	}
	if (t && now - t.at >= TAKE_KEEP_MS) (endTake(key), (t = undefined));
	return t?.id;
}
export function startTake(key: string, now = Date.now()): string {
	const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""); // randomUUID needs a secure context, and a phone may reach this page over plain http
	ids.set(key, { id, at: now });
	store(takeSlot(key), `${now}:${id}`);
	return id;
}
export function endTake(key: string) {
	ids.delete(key);
	store(takeSlot(key));
}
const SETTLED = ["no_editor", "stale", "not_taken", "changed", "too_large", "not_cleared", "no_key"]; // the bridge's own answers to a take-back (src/pull.ts WHYS)
/** A take-back's refusal in the page's language, by the server's error code (src/control.ts PULL_WHY and the guards a key meets); undefined for any other, which keeps the server's own reason. */
export function takeWhy(r: Answer, locale?: "en" | "zh-TW"): string | undefined {
	const o = locale ? { locale } : undefined, key = typeof r.body.label === "string" ? r.body.label : "?"; // the key that went, as the server writes it: Alt+Q
	const why: Record<string, () => string> = { no_key: () => m.take_no_key({}, o), no_editor: () => m.take_no_editor({}, o), stale: () => m.take_stale({}, o), not_taken: () => m.take_not_taken({ key }, o), changed: () => m.take_changed({}, o), too_large: () => m.take_too_large({}, o), not_cleared: () => m.take_not_cleared({}, o), blocked: () => m.take_blocked({}, o), local_only: () => m.take_local_only({}, o), rate: () => m.take_rate({}, o), busy: () => m.take_busy({}, o) };
	return r.status >= 400 && r.status !== 504 ? why[r.body.error ?? ""]?.() : undefined;
}
/** What a take-back's answer does, whoever asked: its text goes in front of the session's draft; and the id is dropped only once the answer settles it. Any other refusal (a dialog open, the pane moved, Herdr or the page's token failing, busy, unsure) keeps it: the session may still hold messages it pulled and a reply that never arrived. */
export function settleTake(key: string, r: Answer) {
	const { text } = r.body;
	if (r.ok && typeof text === "string") {
		joinDraft(key, text);
		if (!here(key).length || held.has(key)) leaveNote(key, ["ok", m.edit_taken()]); // the composer that comes back says where the messages went
	}
	if (r.ok || r.status === 400 || (r.status === 409 && SETTLED.includes(r.body.error ?? ""))) endTake(key);
}
/** Whether the box takes typing: not on a closed channel, and not in an ally run's comms, which are read and never written to. */
export const typable = (u: Pick<Unit, "live" | "ally">) => u.live && !u.ally;
/** Why nothing can be sent right now, or undefined. */
export function blocked(u: Unit): string | undefined {
	if (!u.online) return u.away ? m.box_blocked() : m.blocked_offline();
	if (u.soon) return m.blocked_soon();
	if (!u.live) return u.parked ? m.bar_parked() : m.blocked_ended();
	if (!u.control) return u.run ? m.blocked_run() : u.ally ? m.blocked_ally() : m.blocked_no_pane();
	if (u.mark === "waiting") return u.answerable ? (inAde() ? m.ade_answer_first() : m.blocked_answer_above()) : m.blocked_answer_terminal();
}

/** The one line that replaces the whole composer when nothing can ever be typed here: the session has ended, or the unit is an event or ally run, read and never written to. Undefined keeps the composer. */
export function barOf(u: Unit): string | undefined {
	if (u.foot) return ""; // whatever the stream last said of the session: one put away while he reads it still reads as live
	if (!u.online) return undefined; // a stream that is down comes back: the box keeps the draft
	if (!u.live) return u.parked ? m.bar_parked() : m.bar_ended();
	if (!u.control && (u.run || u.ally)) return u.run ? m.blocked_run() : m.blocked_ally();
}

/** What the empty box says: a tower is woken (or continued, while the boss conversation is live), any other unit is written to. */
export const placeholderOf = (unit: Unit) => unit.commandHolder ? m.command_who({ name: unit.commandHolder }) : (unit.wakes ? (unit.held ? m.placeholder_held() : unit.allyLive ? m.placeholder_ally() : unit.eventRun ? m.placeholder_event_run() : unit.head ? (unit.conversation ? m.head_continues() : m.head_wakes()) : unit.conversation ? m.placeholder_conversation() : m.placeholder_wake()) : m.placeholder({ name: inAde() ? bare(unit.name) : unit.name }));
export { wakeOf } from "./sessionfacts.ts";

/** The tallest the visible part has been at this width. */
let tall = { width: 0, height: 0 };
/** A touch screen's keyboard is open: much of that height is gone. The visible part is read unpinched; `inner` counts a browser that shrinks the page along with it. */
export function keyboardUp(vv: { width: number; height: number; scale?: number }, inner = 0): boolean {
	const scale = vv.scale ?? 1, width = vv.width * scale, height = vv.height * scale;
	if (Math.abs(width - tall.width) > 2) tall = { width, height: 0 };
	tall.height = Math.max(tall.height, height, inner);
	return tall.height - height > 150;
}

/**
 * On a phone the on-screen keyboard shrinks and shifts the visual viewport: the full-screen comms follow it, so the composer stays above the keyboard. `data-kbd` says it is open, for the look to make room by (adetalk.css).
 * One function for every composer: the browser keeps it once, and it holds on to none of them.
 */
function fit() {
	const vv = window.visualViewport;
	if (!vv) return;
	for (const [k, v] of [["--vvh", vv.height], ["--vvt", vv.offsetTop]] as const) document.documentElement.style.setProperty(k, `${v}px`);
	if (matchMedia("(pointer: coarse)").matches) document.documentElement.toggleAttribute("data-kbd", keyboardUp(vv, window.innerHeight));
}

/** Follows the on-screen keyboard from now on; said again it changes nothing. */
export function followKeyboard() {
	const vv = globalThis.window?.visualViewport;
	if (vv) (vv.addEventListener("resize", fit), vv.addEventListener("scroll", fit), fit());
}

/**
 * The target button of the head's composer (docs/specs/2026-11-24-zen-f.md §6, targetpicker.ts), at the row's start: `to` names the workspace a line goes to when it is not the head (the server's `to`, headless runs only), and `placeholder` says so in the box.
 * A typed `@<workspace> text` still works and does not move the button.
 */
export interface ComposerTarget { button: HTMLElement; to(): string | undefined; placeholder(): string | undefined }
export function mountComposer(root: HTMLElement, key: string, post: Post, upload = (file: File) => sendFile(`sessions/${encodeURIComponent(key)}/upload`, file), o: { target?: ComposerTarget; /** The command buttons (cmdrow.ts): `row` draws them, and `terminal` shows the session's terminal. */ commands?: { row: boolean; terminal(): void } } = {}) {
	const touch = matchMedia("(pointer: coarse)").matches;
	const box = h("textarea", { rows: "1", maxlength: String(MAX_TEXT), "aria-label": m.message(), enterkeyhint: touch ? "enter" : "send" });
	const send = h("button", { type: "submit", class: "cmp-send" }, m.send()), follow = h("button", { type: "button", class: "cmp-alt" }, m.follow_up()), stop = h("button", { type: "button", class: "cmp-alt cmp-stop" }, m.stop());
	const picker = h("input", { type: "file", multiple: "", hidden: "" }) as HTMLInputElement, attach = h("button", { type: "button", class: "cmp-alt cmp-attach", "aria-label": m.attach() }, "+");
	const shut = h("button", { type: "button", class: "cmp-alt cmp-hide" }, m.ade_hide_keyboard()); // ADE on a phone, while the keyboard is up (ade.css); the box keeps the focus until the press lands
	[shut.onpointerdown, shut.onclick] = [(e) => e.preventDefault(), () => box.blur()];
	const note = h("p", { class: "cmp-note", role: "status", "aria-live": "polite" });
	const menu = mountSlash(box, (prefix) => post("commands", { prefix, builtins: true }), touch); // before the composer's own keys, so Enter on the menu picks
	const bar = h("p", { class: "cmp-bar", role: "status" }), activity = h("p", { class: "cmp-activity", role: "status", "aria-live": "polite" }); // the unit's state in words, for assistive tech: the ring round the box is its picture
	bar.hidden = true;
	const which = (body: Record<string, unknown>) => post("commands", body), row = o.commands?.row ? mountCommands({ ask: which, press: (c) => pressed(c) }) : undefined, cmds = row ?? (o.commands && offeredBy(which));
	const form = h("form", { class: "composer" }, h("i", { class: "deco", "data-slot": "composer-edge", "aria-hidden": "true" }), menu, h("div", { class: "cmp-row" }, attach, row?.slash, picker, box, h("div", { class: "cmp-acts" }, shut, send, follow, stop)), row?.row, h("div", { class: "cmp-foot" }, note), bar, activity, row?.list);
	if (o.target) form.querySelector(".cmp-row")!.prepend(o.target.button);
	// ADE on a phone hides / over an empty box without the focus (adetalk.css) and moves ＋: a press that took the focus first would find neither there.
	for (const b of [attach, row?.slash]) if (b) b.onpointerdown = (e) => e.preventDefault();
	root.replaceChildren(form);
	let unit: Unit = { name: "", control: false, live: false, mark: "unknown", online: false }, busy = false, asking = false;
	const gone = () => !form.isConnected || held.has(key); // what an answer says belongs to the composer after this one
	box.value = draftOf(key);
	const show = (text: string) => (box.value !== text && ((box.value = text), (menu.hidden = true), grow()), draw()); // the menu was for the text it replaces
	const grow = CSS.supports("field-sizing", "content") ? () => {} : () => ((box.style.height = "auto"), box.scrollHeight && (box.style.height = `${Math.min(box.scrollHeight, 220)}px`)); // none of a box that is not drawn; a browser that sizes the box to its text (style.css) needs no measuring per keystroke
	/** Writes the note line. It replaces an open confirm, which is off then. */
	const say = (text: string, tone = "", ...kids: HTMLElement[]) => ((asking = false), form.toggleAttribute("data-ask", false), (note.dataset.tone = tone), note.replaceChildren(text, ...kids));
	/** An inline confirm in the note line: the action runs only on its button. `focus`: the button that takes it, if any. */
	const ask = (question: string, label: string, run: () => void, focus: "yes" | "no" | "" = "yes") => {
		const yes = h("button", { type: "button", class: "cmp-yes" }, label), no = h("button", { type: "button", class: "cmp-link" }, m.cancel());
		yes.onclick = () => ((asking = false), run());
		no.onclick = () => (say(""), box.focus());
		say(question, "ask", yes, no);
		asking = true, form.toggleAttribute("data-ask", true);
		if (focus) (focus === "yes" ? yes : no).focus();
	};
	function call(action: "input" | "keys", body: Record<string, unknown>, sent?: string) {
		const flight: Flight = { sent, answer: post(action, body) };
		// The send settles the draft once, whoever is there. Its note is written before the answer (a page reloaded before Herdr
		// answered must warn) and after it (a refusal's reason, or an edit of the sent text, for a composer that is not there to say it).
		if (sent !== undefined) {
			leaveNote(key, ["error", m.unsure()]), flights.set(key, flight);
			void flight.answer.then((r) => {
				const now = draftOf(key);
				if (r.ok) (flight.said = confirmed(now, sent)), editDraft(key, () => settle(now, sent));
				leaveNote(key, aftermath(r, now, sent));
			}, () => leaveNote(key, ["error", m.unsure()]));
			for (const c of here(key)) if (c.box !== box) void c.land(flight);
		}
		return land(flight);
	}
	/** A command's confirm in ADE has the focus on Cancel: an Enter too many stops nothing. */
	const first = () => (inAde() ? "no" : "yes");
	/** A command button: the draft in the box stays as it is, but for a command that needs words, which goes in front of it. */
	function pressed(c: Cmd) {
		const why = blocked(unit), step = stepOf(c, unit.mark === "working", unit.compact?.running), command = `/${c.name}`;
		if (busy) return;
		if (why || step.do === "off") return say(why ?? (step as { why: string }).why, "error");
		if (step.do === "send") return step.ask ? ask(step.ask, step.yes ?? m.send_command({ command }), () => void sendCommand(command, step.show, true), first()) : void sendCommand(command, step.show);
		let caret = 0;
		editDraft(key, (now) => {
			const sent = ahead(key, now), rest = settle(now, sent), front = sent ? `${sent}\n` : "";
			caret = front.length + command.length + 1;
			return front + (rest.startsWith(`${command} `) ? rest : `${command} ${rest}`);
		});
		say(""), box.focus(), (box.selectionStart = box.selectionEnd = caret);
	}
	const sendCommand = (command: string, show: boolean, confirmed = false) => sendPast(command, m.cmd_sent({ command }), show, confirmed);
	/** Sends a command, or a message of the page's own, past the box, only into an empty editor of the terminal (`clean`, src/control.ts); `said` is the note once it went. */
	async function sendPast(command: string, said: string, show: boolean, confirmed: boolean): Promise<Went> {
		(busy = true), draw(), say(m.sending());
		const r = await post("input", { text: command, as: "send", clean: true, confirmed }).catch(() => undefined);
		(busy = flights.has(key) || takes.has(key)), draw();
		const went: Went = r?.ok ? "went" : !r || r.status === 504 ? "unsure" : "refused", why = ({ draft: m.cmd_draft, covered: m.cmd_covered, unread: m.cmd_unread } as Record<string, () => string>)[r?.body.error ?? ""];
		const text = r?.ok ? said : (why?.() ?? (went === "unsure" ? m.unsure() : r!.body.error === "working" ? m.ade_retry_working() : (operateWhy(r!) ?? r!.body.reason ?? m.refused({ status: r!.status })))), tone = r?.ok ? "ok" : "error";
		if (gone()) return tell(key, text, tone) || leaveNote(key, text ? [tone, text] : undefined), carryDrafts(), went; // he left the session meanwhile
		if (r?.ok) return say(text, tone), show && o.commands!.terminal(), went;
		if (r?.body.error === "confirm") return ((again) => ask(again.ask, again.yes ?? m.send_command({ command }), () => void sendCommand(command, show, true), document.activeElement !== box ? first() : ""))(compactAsk(true, unit.compact?.running)!), went; // it began to work after the page's last look; he may be typing by now
		if (!why) return say(text, tone), went;
		const look = h("button", { type: "button", class: "cmp-yes" }, m.cmd_show_terminal());
		look.onclick = () => (say(""), o.commands!.terminal());
		return say(text, tone, look), went;
	}
	/** Sends a message of the page's own to a session at rest, past the box, whose draft stays. */
	async function sendText(text: string): Promise<Went> {
		const why = blocked(unit);
		if (why) say(why, "error");
		return why || busy ? "refused" : sendPast(text, "", false, false);
	}
	/** Waits for a send, this composer's or another's of the session, and says how it went; a detached composer touches nothing. */
	async function land(flight: Flight, { sent } = flight) {
		(busy = true), draw(), say(sent === undefined ? "" : m.sending()); // a request replaces an open confirm
		try {
			const r = await flight.answer;
			if (gone()) return;
			if (!r.ok) return (r.status === 504 || leaveNote(key), say(towerWhy(r) ?? operateWhy(r) ?? (r.status === 403 && r.body.error === "local_only" ? m.composer_local_only() : undefined) ?? r.body.reason ?? m.refused({ status: r.status }), "error")); // shown here, so only an unconfirmed send keeps its note
			if (sent === undefined) return say("");
			leaveNote(key);
			say(flight.said ?? "", "ok");
		} catch {
			say(m.unsure(), "error");
		} finally {
			if (flights.get(key) === flight) flights.delete(key);
			carryDrafts(); // its session may have ended meanwhile
			(busy = flights.has(key) || takes.has(key)), draw(); // a Stop's answer does not free the box from a send begun after it
		}
	}
	/** `sure` is the text the user confirmed; a confirm holds only for that exact text. */
	function submit(as: "send" | "followUp", sure?: string) {
		const text = box.value, why = blocked(unit), confirmed = sure === text;
		if (busy || asking || !text.trim()) return;
		if (why) return say(why, "error");
		if (new TextEncoder().encode(text).length > MAX_TEXT) return say(m.too_long(), "error");
		const command = !confirmed && endsSession(text, unit);
		const stops = !confirmed && !unit.wakes && COMPACT.test(text.trim()) && compactAsk(unit.mark === "working" || Boolean(unit.compact?.running), unit.compact?.running);
		if (stops) return ask(stops.ask, stops.yes ?? m.send_command({ command: "/compact" }), () => submit("send", text), first()); // as its button does; a queued one would reach the model as words
		if (command) return ask(endingAsk(command), m.send_command({ command }), () => submit(as, text));
		// The head's composer reads `@<workspace>` (headline.ts): the rest goes straight to that tower. Headless runs only; the server refuses `to` with them off.
		const line = unit.head && unit.headless ? headLine(text) : { text }, to = !line.to && unit.headless ? o.target?.to() : undefined;
		void call("input", { ...line, ...(to ? { to } : {}), as, confirmed }, text);
	}
	function draw() {
		const line = barOf(unit), parts = [form.querySelector(".cmp-row"), form.querySelector(".cmp-foot")] as HTMLElement[];
		bar.hidden = line === undefined, unit.foot && line !== undefined ? bar.contains(unit.foot) || bar.replaceChildren(unit.foot) : (bar.textContent = line ?? ""), form.classList.toggle("ended", line !== undefined);
		for (const part of parts) part.hidden = line !== undefined; menu.hidden ||= line !== undefined; // slash.ts alone shows the menu
		const doing = unit.activity;
		for (const [name, value] of [["activity", doing?.mark], ["kind", doing?.kind]] as const) value === undefined ? delete form.dataset[name] : (form.dataset[name] = value);
		if (activity.textContent !== (doing?.text ?? "")) activity.textContent = doing?.text ?? "";
		const why = blocked(unit), working = unit.mark === "working";
		const ade = inAde(), shut = ade && unit.mark === "waiting" && Boolean(why); // ADE: the question comes first, and the box says so; over a draft the line under it does
		box.placeholder = shut && matchMedia("(max-width: 640px)").matches ? m.ade_answer_first_short() : why ?? o.target?.placeholder() ?? placeholderOf(unit);
		shut && box.value ? (form.dataset.why = why) : delete form.dataset.why;
		box.disabled = attach.disabled = !typable(unit) || shut; // a closed channel (the session left the net, or a finished subagent's pi exited) takes no typing at all, as it takes no sending
		send.disabled = busy || Boolean(why) || !box.value.trim(); // nothing typed, nothing to send
		stop.hidden = !working || Boolean(why) || Boolean(unit.wakes); // a tower's run is woken, not steered or stopped from here
		send.hidden = ade && !stop.hidden && !box.value.trim(); // ADE: Stop alone until there is something to send
		follow.hidden = stop.hidden || send.hidden;
		[follow.disabled, stop.disabled] = [send.disabled, busy]; // a follow-up needs a message too
		cmds?.update({ shown: Boolean(unit.commands) && line === undefined, why, off: shut, working, ctx: ade ? nearCompact(unit.ctx, unit.compact?.at) : unit.ctx });
	}
	/** The note of a take-back that may have taken the messages: it carries the button that asks for them again, since the queue (and its Edit line) is gone once the session took it back. */
	const unsure = () => {
		const fetchIt = h("button", { type: "button", class: "cmp-yes" }, m.edit_fetch());
		fetchIt.onclick = () => void takeQueue();
		say(m.edit_unsure(), "error", fetchIt);
	};
	/** One take-back on its way: the reply is stored whether a composer is still there or not (the successor reads it). */
	function askTake(): Promise<Answer | undefined> {
		const id = recallTake(key) ?? startTake(key);
		return post("dequeue", { take: id }).then((r) => (settleTake(key, r), r), () => undefined);
	}
	/** The queue's Edit: asks the server to take the session's queued messages back (pi's Alt+Up, src/pull.ts); what comes back is one text, put in front of what is already in the box. Nothing is cleared on any refusal. */
	async function takeQueue() {
		if (busy || asking || takes.has(key)) return;
		const why = blocked(unit);
		if (why) return say(why, "error");
		const flight = askTake();
		takes.set(key, flight);
		for (const c of here(key)) if (c.box !== box) void c.landTake(flight);
		await landTake(flight, true);
	}
	/** Waits for a take-back, this composer's or another's of the session, and says what it brought; `enter` puts the caret after it. */
	async function landTake(flight: Promise<Answer | undefined>, enter = false) {
		(busy = true), draw(), say(m.edit_taking());
		try {
			const r = await flight;
			if (gone()) return;
			if (!r || r.status === 504) return unsure();
			if (!r.ok) return say(takeWhy(r) ?? r.body.reason ?? m.refused({ status: r.status }), "error");
			if (typeof r.body.text !== "string") return say(m.edit_none());
			leaveNote(key);
			if (enter) box.focus(), (box.selectionStart = box.selectionEnd = box.value.length);
			say(m.edit_taken(), "ok");
		} finally {
			if (takes.get(key) === flight) takes.delete(key);
			carryDrafts();
			(busy = flights.has(key) || takes.has(key)), draw();
		}
	}
	/** Puts a stored file's path into the draft as a word of its own: where the cursor is in the box he is in now (after a selection, which it never replaces), and after words that are on their way. */
	function place(path: string) {
		const all = here(key), at = (all.find((c) => c.box === document.activeElement) ?? all.find((c) => c.box === box) ?? all[0])?.box;
		let caret = 0;
		editDraft(key, (now) => {
			const start = Math.max(ahead(key, now).length, at?.selectionEnd ?? now.length), before = now.slice(0, start), after = now.slice(start);
			const word = `${before && !/\s$/.test(before) ? " " : ""}${path}${/^\s/.test(after) ? "" : " "}`;
			caret = start + word.length;
			return before + word + after;
		});
		if (at) at.selectionStart = at.selectionEnd = caret;
	}
	/** Uploads the files one by one; each path is in the draft as soon as its file is stored. */
	async function attachAll(files: File[]) {
		if (!files.length || busy) return;
		const why = blocked(unit);
		if (why) return say(why, "error");
		const refuse = (text: string) => void (tell(key, text, "error") || leaveNote(key, ["error", text]), carryDrafts()); // in every box of the session: he may be in another by now
		tell(key, m.uploading());
		uploads.push(key);
		try {
			for (const file of files) {
				if (file.size > MAX_FILE) return refuse(m.file_too_large({ name: file.name }));
				const r = await upload(file).catch(() => undefined);
				if (!r?.ok || typeof r.body.path !== "string") return refuse(r?.body.reason ?? m.no_answer());
				place(r.body.path);
				carryDrafts();
			}
		} finally {
			uploads.splice(uploads.indexOf(key), 1);
		}
		if (!uploads.includes(key)) for (const c of here(key)) if (c.note.textContent === m.uploading()) c.say(""); // any other line stays: an open confirm, a send's refusal
		if (asking) return; // an open confirm keeps the focus too
		const on = document.activeElement;
		if (!on || on === document.body || form.contains(on)) box.focus(); // not out of another box he went to
	}
	attach.onclick = () => picker.click();
	picker.onchange = () => void attachAll([...(picker.files ?? [])]).finally(() => (picker.value = ""));
	box.addEventListener("paste", (event) => {
		const files = [...(event.clipboardData?.files ?? [])];
		if (files.length) (event.preventDefault(), void attachAll(files)); // text pastes as text
	});
	form.addEventListener("dragover", (event) => event.dataTransfer?.types.includes("Files") && event.preventDefault());
	form.addEventListener("drop", (event) => {
		const files = [...(event.dataTransfer?.files ?? [])];
		if (files.length) (event.preventDefault(), void attachAll(files));
	});
	form.addEventListener("submit", (event) => (event.preventDefault(), submit("send")));
	follow.onclick = () => submit("followUp");
	stop.onclick = () => ask(m.stop_ask(), m.stop(), () => void (busy || call("keys", { keys: ["esc"] })));
	box.addEventListener("input", () => (editDraft(key, () => box.value), grow()));
	// Escape anywhere in the composer cancels an open question, and in a box with text stays here instead of leaving the route.
	form.addEventListener("keydown", (event) => {
		if (event.key !== "Escape" || event.isComposing || !(asking || (event.target === box && box.value))) return;
		event.preventDefault();
		if (asking) say(""), box.focus();
	});
	box.addEventListener("keydown", (event) => {
		if (event.isComposing || event.keyCode === 229 || event.key !== "Enter" || event.shiftKey || (touch && !event.altKey)) return;
		event.preventDefault();
		submit(event.altKey ? "followUp" : "send");
	});
	followKeyboard();
	grow();
	mounted.push({ key, form, box, note, show, say, land, landTake });
	if (flights.has(key)) void land(flights.get(key)!);
	else if (takes.has(key)) void landTake(takes.get(key)!, true);
	else {
		const kept = recall(stored(`sb-draft:${key}:note`));
		leaveNote(key);
		if (kept) say(kept[1], kept[0]);
		else if (recallTake(key)) unsure(); // a take-back whose answer never came: its button asks for the messages again
		else if (uploads.includes(key)) say(m.uploading());
	}
	/** The unit as it is now. While it changes sessions the note says that sending waits; a refusal that stands there says more. */
	function update(next: Unit) {
		const was = unit.soon, text = m.blocked_soon();
		unit = next;
		if (next.soon && !was && note.dataset.tone !== "error") say(text);
		else if (was && !next.soon && note.textContent === text) say("");
		draw();
	}
	/** The agent goes on in a new session that takes no words yet: he types on in this box, which sends nothing. What it gives moves his words to the box of `to`, with the caret where it was in them. */
	function hold() {
		held.add(key), update({ ...unit, soon: true });
		return (to: string) => {
			const now = box.value, words = settle(now, ahead(key, now)), at = [box.selectionStart, box.selectionEnd].map((n) => Math.max(0, n - now.length + words.length));
			held.delete(key), carryDraft(key, to, true);
			for (const c of here(to)) if (words && c.box.value.startsWith(words)) [c.box.selectionStart, c.box.selectionEnd] = at as [number, number];
		};
	}
	return { box, update, hold, ready: () => !blocked(unit), /** A send, a take-back or an upload is on its way. */ sending: () => busy || uploads.includes(key), takeQueue, sendText, /** The starred commands the session offers (Zen's palette). */ commands: () => (cmds?.offered() ?? []).map((c) => ({ ...c, run: () => pressed(c) })), /** Draws again (the target changed). */ redraw: draw, /** Shuts the list of commands: the composer is leaving. */ dismiss: () => row?.dismiss() };
}
