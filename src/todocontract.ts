// pi-todo-ledger's reply-slot events of contract version 1 (its CONTRACT.md: "Event `todo:check`", "Event `todo:phase`", "Event `todo:branches`"; docs/specs 2026-12-10-todo-anchor.md
// in that repository): sb asks the ledger on `pi.events` and reads the answer the ledger's handler leaves in `out`, never importing the package. An `out` left undefined means no ledger answered.

export const CHECK_EVENT = "todo:check";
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
