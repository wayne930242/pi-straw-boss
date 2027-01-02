import { noun } from "./nouns.ts";
import { m } from "./sentences.ts";

// ADE's few numbers and fixed words, in one place so that a change of mind is one line (docs/specs/2026-12-24-ade.md, section 4), and the one question the shared parts ask: whether the page is in ADE.

/** The tokens show beside the compact button from this part of the point where pi compacts by itself. */
export const COMPACT_NEAR = 0.9;
/** A longer answer folds to this many lines, except the newest. */
export const ANSWER_LINES = 12;
/** A subagent whose run is over leaves the list this long after its end. */
export const GONE_MS = 2 * 60_000;
/** An agent that finished says so for this long, unless he opens it before. */
export const DONE_MS = 10 * 60_000;
/** A longer diff folds to this many lines. */
export const DIFF_LINES = 20;
/** What "try again" sends after an error, as a message of his: the agent reads it, so it is not translated. */
export const RETRY_TEXT = "請接著做";

/** A name as ADE shows it: without a leading 「main · 」, and a tower's 「tower · 」 in the page's words, so it never reads as its project or as the main of the same name. The session keeps its name; one that would be left empty shows whole. */
export const bare = (name: string) => name.replace(/^main · /, "").replace(/^tower · /, () => `${noun("role_tower")} · `) || name;
/** A list line's name as it is drawn. One that says `called` is named by the list itself (a tower · its project) and stays whole. */
export const shownName = (l: { name: string }) => ("called" in l ? l.name : bare(l.name));

/** A time of day, with its day when that is not today's. */
export function whenOf(at: number, now: number): string {
	const date = new Date(at), time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), day = (t: number) => new Date(t).setHours(0, 0, 0, 0), days = Math.round((day(at) - day(now)) / 86_400_000);
	return days === 0 ? time : days === 1 ? m.ade_time_tomorrow({ time }) : days === -1 ? m.ade_time_yesterday({ time }) : `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}
/** `data-mode` on <html> says the page's mode (boot.js, then modeswitch.ts). */
export const inAde = () => globalThis.document?.documentElement?.dataset.mode === "ade";
const NARROW = "(max-width: 640px)";
/** The window is a phone's: ADE's one-column layout (ade.css). */
export const narrow = () => globalThis.matchMedia?.(NARROW).matches ?? false;
/** The pane of paused work stands over what is in the middle instead of beside it (paused.css): a page of two columns, and the toolbox, need more room than a conversation. */
export const covered = () => ((under: (px: number) => boolean) => under(1179) || (under(1499) && Boolean(document.querySelector(".mx-page, .ru-page, .sh-page, [data-tools]"))))((px) => globalThis.matchMedia?.(`(max-width: ${px}px)`).matches ?? false);
/** The settings page has no line to put a sheet aside on, so what cannot simply be shut takes no step of Back there: Back would be taken again and again. */
export const onSettings = () => globalThis.document?.body?.dataset?.route === "settings";
/** Runs `turned` each time the window becomes a phone's or stops being one, until the function it gives is called. */
export function onNarrow(turned: () => void): () => void {
	const query = globalThis.matchMedia?.(NARROW);
	query?.addEventListener?.("change", turned);
	return () => query?.removeEventListener?.("change", turned);
}
/** The tokens in use, only when pi is near compacting (`at`, from the bridge); an unknown point says nothing. */
export const nearCompact = (ctx?: number, at?: number) => (ctx && at && ctx >= COMPACT_NEAR * at ? ctx : undefined);
/** A number in the list's foot, which has room for two digits. */
export const few = (n: number) => (n > 99 ? "99+" : String(n));
