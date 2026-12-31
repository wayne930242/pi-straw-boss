import type { Pending } from "../../src/ask.ts";
import type { Answerable, Choice, Then } from "../../src/owners.ts";
import type { Answer } from "../post.ts";

/** Only a waiting unit with every fact its view requires (live stream, control, etc.) takes answers. */
export const canAnswer = (mark: string, ...facts: boolean[]) => mark === "waiting" && facts.every(Boolean);
/** The owner must take a cancel. A paired device may refuse unless all choices are `hereOnly` (control.ts). */
export const cancellable = (a: Answerable, remote: boolean) => a.cancel === true && !(remote && a.select?.choices.every(c => c.hereOnly));
/** A box is remote even on the local page, and refuses opening a pane too (decisions 7 and 8). Secrets never offer input, Cancel or a mirror (SB-F001). */
export function access(p: Pending, paired: boolean, box: boolean) {
	const remote = paired || box, secret = p.tool === "secret_drop", answer = secret ? undefined : p.answer;
	const usable = (c: Choice) => !(remote && c.hereOnly === true || box && c.next === "pane");
	return { remote, secret, answer, usable, retain: Boolean(p.answer), cancel: answer && cancellable(answer, remote) };
}
export const answered = (picks: Set<number>, text: string) => picks.size > 0 || text.trim() !== "";

/** An explicit verdict wins over 504 for the message and retry. Any 504 still ends new answers, even a rejection. */
export function resultOf(r?: Answer) {
	const { outcome, by, reason, then } = r ? r.body : {}, timeout = !r || r.status === 504;
	const kind = outcome === "accepted" || outcome === "stale" || outcome === "busy" || outcome === "rejected" ? outcome : outcome === "unknown" || timeout ? "unconfirmed" : "denied";
	const done = timeout || ["accepted", "stale", "busy", "unknown"].includes(String(outcome));
	return { kind, done, busy: kind === "busy", retry: kind === "unconfirmed", by, reason, status: r?.status, then: kind === "accepted" ? then as Then | undefined : undefined };
}

/** One panel per dialog and digest, under whichever call the server reads it; anything else by call and reason. */
export const keyOf = (p: Pending) => p.answer ? `d\n${p.answer.dialog}\n${p.answer.digest}` : `c\n${p.callId}\n${p.why ?? ""}\n${p.unlinked ?? ""}`;
export interface DialogState { key: string; retain: boolean; done: boolean; sending: boolean; busy?: boolean; spell?: boolean }
export const controlsOf = (p: DialogState, ready: boolean, busy: boolean) => ({ disabled: !ready || busy || p.done, away: !ready && !busy && !p.done && !p.sending });
/** Keep our answer on show through the same call's read-only echo. Only a still-open draft can come back after another panel. */
export function panelChange(next: Pending | undefined, call: string | undefined, current?: DialogState, kept?: DialogState) {
	const sent = current?.done || current?.sending;
	if (!next) return sent ? "linger" : "clear";
	const key = keyOf(next), echo = !next.answer && sent && next.callId === call;
	if (!current || (key !== current.key && !echo)) return kept?.key === key && !kept.done ? "restore" : "build";
	// An echo may precede our busy reply. Only after that read-only spell does the returning dialog mean the other answer was refused.
	if (!next.answer && (current.busy || current.sending)) return "spell";
	return current.busy && current.spell && next.answer ? "reopen" : "keep";
}
