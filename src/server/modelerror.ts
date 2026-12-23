// What failed when a run's model call failed (docs/how-it-works.md, The model breaker). The class is read off the provider's error text where the run sees it (runmode.ts for a
// run in a pane, runkids.ts for a headless one), so the text itself never reaches the server's records: only the class and, for a usage limit, when the provider says it resets.
// pi-free: the server's bundle and the pi side import it.

/** `usage`: a usage limit, quota or billing stop; `auth`: the login or key is expired, invalid or refused; `other`: anything else (an overload pi gave up retrying, a model that is gone). */
export type ModelErrorClass = "usage" | "auth" | "other";
export interface ModelError { kind: ModelErrorClass; /** When the provider said the limit resets (epoch ms), only for `usage` and only within a day. */ resetAt?: number }

const USAGE = /usage.?limit|limit (?:was |has been )?reached|hit your .{0,40}limit|quota|insufficient_quota|out of budget|billing|credit balance|available balance|subscription_sharing/i;
const AUTH = /\b40[13]\b|unauthori[sz]ed|forbidden|authenticat|invalid.{0,20}(?:api.?key|token|credential)|(?:token|credential|login|oauth).{0,30}(?:expired|invalid|revoked)|expired.{0,20}(?:token|credential|login)|refresh.{0,20}(?:failed|token)|log.?in again|re-?login|not logged in|no api key|\/login\b/i;
const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** A reset further away than this is not believed: the hold's own wait applies. */
export const RESET_MAX_MS = 24 * HOUR;

const within = (at: number, now: number) => Number.isFinite(at) && at > now && at <= now + RESET_MAX_MS;
/** When a usage limit's text says it resets: "Try again in ~158 min", "resets in 2 hours", an epoch in seconds after "reset" or "|", or an ISO time after "reset". */
export function resetHint(text: string, now: number): number | undefined {
	const rel = /(?:try again|retry|resets?|available again)\s+in\s+~?\s*(\d+(?:\.\d+)?)\s*(h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?)\b/i.exec(text);
	if (rel) return ((at) => (within(at, now) ? at : undefined))(now + Number(rel[1]) * (rel[2]!.toLowerCase().startsWith("h") ? HOUR : MINUTE));
	const epoch = /(?:reset\w*\D{0,12}|\|)(\d{10})(?!\d)/i.exec(text);
	if (epoch) return ((at) => (within(at, now) ? at : undefined))(Number(epoch[1]) * 1000);
	const iso = /reset\w*\D{0,12}(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d))/i.exec(text);
	return iso ? ((at) => (within(at, now) ? at : undefined))(Date.parse(iso[1]!)) : undefined;
}

/** The class of a failed model call from its error text (a usage limit is looked for before a login, so "429 usage limit" is `usage`). */
export function classifyModelError(text: unknown, now: number): ModelError {
	const t = typeof text === "string" ? text.slice(0, 2000) : "";
	if (USAGE.test(t)) {
		const resetAt = resetHint(t, now);
		return resetAt === undefined ? { kind: "usage" } : { kind: "usage", resetAt };
	}
	return { kind: AUTH.test(t) ? "auth" : "other" };
}

/** A model error as a run's poll carries it (`modelError`); anything else is none. A reset is kept only for a usage limit and only within a day of `now`. */
export function modelErrorOf(v: unknown, now: number): ModelError | undefined {
	if (typeof v !== "object" || v === null) return undefined;
	const { kind, resetAt } = v as Record<string, unknown>;
	if (kind !== "usage" && kind !== "auth" && kind !== "other") return undefined;
	return kind === "usage" && typeof resetAt === "number" && within(resetAt, now) ? { kind, resetAt } : { kind };
}

/** The provider a run says Pi used (its poll, or a headless run's stream): lower-cased as Pi compares them, spaces inside kept as Pi keeps them; a word that is no provider id is none, for the run's word is untrusted. */
export const providerId = (v: unknown): string | undefined => (typeof v === "string" && /^[a-z0-9](?:[a-z0-9_. -]{0,62}[a-z0-9_.-])?$/i.test(v) ? v.toLowerCase() : undefined);
