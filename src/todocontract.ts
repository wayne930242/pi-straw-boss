// pi-todo-ledger's reply-slot events of contract version 1 (its CONTRACT.md: "Event `todo:check`", "Event `todo:phase`", "Event `todo:branches`"; docs/specs 2026-12-10-todo-anchor.md
// in that repository): sb asks the ledger on `pi.events` and reads the answer the ledger's handler leaves in `out`, never importing the package. An `out` left undefined means no ledger answered.

export const CHECK_EVENT = "todo:check", PHASE_EVENT = "todo:phase", BRANCHES_EVENT = "todo:branches";
export type Phase = "none" | "draft" | "locked" | "armed" | "shown";
const PHASES: readonly string[] = ["none", "draft", "locked", "armed", "shown"];

/** The ledger's verdict on the check of a todo a launch binds. */
export type CheckReply =
	| { ok: true; phase: Exclude<Phase, "none">; rendered: string }
	| { ok: true; phase: "none" }
	| { ok: false; refusals: string[]; closest?: Record<string, string> };

interface Events { emit(event: string, data: unknown): void }
type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");

/** A reply as the contract shapes it, else undefined (a ledger of another shape counts as none). */
function checkReplyOf(out: unknown): CheckReply | undefined {
	if (!isObject(out)) return undefined;
	if (out.ok === false) return strings(out.refusals) && out.refusals.length ? { ok: false, refusals: out.refusals, ...(isObject(out.closest) ? { closest: Object.fromEntries(Object.entries(out.closest).filter(([, v]) => typeof v === "string")) as Record<string, string> } : {}) } : undefined;
	if (out.ok !== true || !PHASES.includes(out.phase as string)) return undefined;
	if (out.phase === "none") return { ok: true, phase: "none" };
	return typeof out.rendered === "string" ? { ok: true, phase: out.phase as Exclude<Phase, "none">, rendered: out.rendered } : undefined;
}

/** Asks the ledger, synchronously, about the check of the todo `item` a launch (or, with `resume`, a resume) binds in the child's checkout `cwd`. Undefined: no ledger answered. */
export function askCheck(events: Events | undefined, item: string, cwd: string, resume = false): CheckReply | undefined {
	if (!events) return undefined;
	const req: { v: 1; item: string; cwd: string; resume?: true; out?: unknown } = { v: 1, item, cwd, ...(resume ? { resume: true as const } : {}) };
	try { events.emit(CHECK_EVENT, req); } catch { return undefined; }
	return checkReplyOf(req.out);
}

/** What the ledger says of one todo's completion (`todo:phase`). */
export interface PhaseReport {
	phase: Phase; bound: boolean; head?: string; completable: boolean;
	missing: { commands: string[]; red: string[]; verdicts: { index: number; kind: string; text: string }[]; runner?: string };
	reason?: string;
}
/** One bound todo's branch as `todo:branches` reports it: `cleanup` holds the exact lines the main may run, empty unless its branch may go. */
export interface BranchEntry { session: string; id: number; uid?: string; subject: string; status: string; repo: string; ref: string; worktree?: string; state?: string; head: string | null; error?: string; cleanup: string[] }

/** The answer of a reply slot whose `out` is a promise, bounded by `ms` (undefined when none answered, it rejected, or it took longer). */
async function settle<T>(out: unknown, ms: number): Promise<T | undefined> {
	if (!out || typeof (out as Promise<unknown>).then !== "function") return undefined;
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([(out as Promise<T>).catch(() => undefined), new Promise<undefined>((done) => { const t = setTimeout(() => done(undefined), ms); t.unref(); timer = t; })]);
	} finally { if (timer) clearTimeout(timer); }
}

/** The ledger's completion report of the todos `items` (uids) of `session`, read afresh with `fresh`; undefined when no ledger answered within `ms`. */
export async function askPhases(events: Events | undefined, session: string, items: string[], fresh = false, ms = 20_000): Promise<Record<string, PhaseReport> | undefined> {
	if (!events || !items.length) return undefined;
	const req: { v: 1; session: string; items: string[]; fresh?: true; out?: unknown } = { v: 1, session, items, ...(fresh ? { fresh: true as const } : {}) };
	try { events.emit(PHASE_EVENT, req); } catch { return undefined; }
	const got = await settle<{ items?: unknown }>(req.out, ms);
	if (!isObject(got) || !isObject(got.items)) return undefined;
	return Object.fromEntries(Object.entries(got.items).filter(([, r]) => isObject(r) && PHASES.includes(r.phase as string) && typeof r.completable === "boolean" && isObject(r.missing))) as Record<string, PhaseReport>;
}

/** The ledger's bound todos of `session` with their branch state and cleanup lines, read afresh with `fresh`; undefined when no ledger answered within `ms`. */
export async function askBranches(events: Events | undefined, session: string, fresh = false, ms = 20_000): Promise<BranchEntry[] | undefined> {
	if (!events) return undefined;
	const req: { v: 1; session: string; fresh?: true; out?: unknown } = { v: 1, session, ...(fresh ? { fresh: true as const } : {}) };
	try { events.emit(BRANCHES_EVENT, req); } catch { return undefined; }
	const got = await settle<{ branches?: unknown }>(req.out, ms);
	if (!isObject(got) || !Array.isArray(got.branches)) return undefined;
	return got.branches.filter((b): b is BranchEntry => isObject(b) && typeof b.ref === "string" && Number.isSafeInteger(b.id) && strings(b.cleanup));
}
