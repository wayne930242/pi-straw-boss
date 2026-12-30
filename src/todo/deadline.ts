/** Ledger date (UTC midnight) or ISO timestamp. Reject rolled-over calendar days. Shared by the ledger, pool and browser. */
export function untilOf(s: unknown): number | undefined {
	if (typeof s !== "string" || !/^\d{4}-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/.test(s)) return;
	const at = Date.parse(s), day = s.slice(0, 10), midnight = Date.parse(day);
	return Number.isFinite(at) && Number.isFinite(midnight) && new Date(midnight).toISOString().startsWith(day) ? at : undefined;
}

/** An explicit deadline releases even a named wait. Otherwise a named wait has no scheduled return. */
export const NO_RETURN = 8.64e15;
export const deadline = (until: number | undefined, who: unknown) => until ?? (typeof who === "string" && who.trim() ? NO_RETURN : undefined);
