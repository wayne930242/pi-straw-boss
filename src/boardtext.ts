import type { BoardText, BoardItem } from "./board.ts";
import { ticketField } from "./boardticket.ts";

export const BOARD = { now: 120, item: 80, items: 8, label: 40 } as const;
const BAD_ALL = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
export const fold = (text: string) => text.replace(/\s+/gu, " ").trim();
/** What a reader keeps of a text it did not write: control and format characters removed, whitespace folded, cut to `max` characters. */
export function clean(text: unknown, max: number): string {
	if (typeof text !== "string") return "";
	const out = fold(text.replace(/\s+/gu, " ").replace(BAD_ALL, ""));
	return Array.from(out).length > max ? Array.from(out).slice(0, max).join("").trimEnd() : out;
}
/** pi-intercom's stand-in for a session that has no name yet (`subagent-chat-<id>`): it names nothing. */
export const standIn = (name: string) => /^subagent-chat-/i.test(name.trim());
/** The reader's second check of an entry or board row: the same caps, applied by cutting. */
export function cleanText(input: { now?: unknown; items?: unknown }): BoardText {
	const items = Array.isArray(input.items) ? input.items.slice(0, BOARD.items).flatMap((i): BoardItem[] => {
		const x = (typeof i === "object" && i !== null ? i : {}) as { t?: unknown; done?: unknown; ticket?: unknown };
		const t = clean(x.t, BOARD.item);
		return t && typeof x.done === "boolean" ? [{ t, done: x.done, ...ticketField(x.ticket) }] : [];
	}) : [];
	return { now: clean(input.now, BOARD.now), items };
}
