import { askBranches, askPhases, type PhaseReport } from "./todocontract.ts";

// What boss_wrap says from pi-todo-ledger (its CONTRACT.md, "Event `todo:phase`" and "Branch state and cleanup"; Boss decision 5 of its 2026-12-10 todo-anchor spec): per open todo, whether it
// would complete now and what it lacks, read afresh; and for the session's bound todos, the exact cleanup lines of merged worktrees and branches. sb lists them and runs none.

interface Events { emit(event: string, data: unknown): void }
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const spans = (xs: readonly string[]) => xs.map((x) => `\`${clip(x, 120)}\``).join(", ");

/** One todo's report in a line: `completable now`, or what its completion lacks. */
function lacks(r: PhaseReport): string {
	if (r.completable) return "completable now";
	const m = r.missing, parts = [
		m.commands.length && `a green run of ${spans(m.commands)} on the head`,
		m.red.length && `a failing run first of ${spans(m.red)}`,
		m.verdicts.length && m.verdicts.map((v) => `a ${v.kind} verdict (${clip(v.text, 80)})`).join(", "),
		m.runner && `${m.runner}'s passed outcome`,
	].filter(Boolean);
	return parts.length ? `lacks ${parts.join("; ")}` : `not completable: ${clip(r.reason ?? "the ledger gave no reason", 240)}`;
}

/** The ledger's word on the open todos `open` of `session`, one `#id …` per todo it reports; undefined when no ledger answered or it reports none. */
export async function openTodoReport(events: Events | undefined, session: string, open: readonly { id: number; uid?: string }[]): Promise<string | undefined> {
	const items = await askPhases(events, session, open.flatMap((t) => (t.uid ? [t.uid] : [])), true);
	const lines = items ? open.flatMap((t) => (t.uid && items[t.uid] ? [`#${t.id} ${lacks(items[t.uid]!)}`] : [])) : [];
	return lines.length ? `the ledger now: ${lines.join(" | ")}` : undefined;
}

/** The cleanup the ledger gives for the session's merged branches, as lines to run, and the branches it keeps; undefined when there is nothing to say. */
export async function cleanupReport(events: Events | undefined, session: string): Promise<string | undefined> {
	const branches = await askBranches(events, session, true);
	if (!branches?.length) return undefined;
	const lines = branches.flatMap((b) => b.cleanup), kept = branches.filter((b) => !b.cleanup.length && b.state !== "deleted").map((b) => `${b.ref} (#${b.id}, ${b.state ?? `unread: ${clip(b.error ?? "no answer", 80)}`})`);
	const out = [...(lines.length ? [`Merged branches of your todos, to clean up yourself (sb runs none of these; git refuses what is not merged):`, ...lines] : []), ...(kept.length ? [`Kept (not merged, a todo still open, or unread): ${kept.join(", ")}.`] : [])];
	return out.length ? out.join("\n") : undefined;
}
