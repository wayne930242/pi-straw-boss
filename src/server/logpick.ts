import { parseSpan } from "../linetext.ts";
import { untilOf } from "../todo/deadline.ts";
import type { LogPick } from "./log.ts";

/** What an agent narrows the log to; throws on words that are neither. */
export function logPick({ session, since }: { session?: unknown; since?: unknown }, now: number): LogPick | undefined {
	const id = typeof session === "string" ? session.trim().toLowerCase() : "", text = typeof since === "string" ? since.trim() : "";
	if (id && !/^[\w-]{8,}$/.test(id)) throw new Error("session: 8 or more first characters of a session id");
	const span = parseSpan(text), at = span === undefined ? untilOf(text) : now - span;
	if (text && at === undefined) throw new Error("since: an ISO time, or a span such as 15m or 2h");
	return id || at !== undefined ? { ...(id && { session: id }), ...(at !== undefined && { since: at }) } : undefined;
}
