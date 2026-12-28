import { todosOf } from "./items.ts";
import { ENTRY } from "./state.ts";
import type { Kit } from "./state.ts";
import { snapshotOfBranch } from "./todo.ts";

// The sb-engaged mark (boss 2026-12-05): the idle nudge (wrapup.ts) goes only to a main that entered sb's workflow, never to a plain chat session the guard crowned its tab's main (guard.ts) and that did no sb work.
// A session is engaged when a tower or a main opened it (`openedBy`), when it carries an sb mark of its own (a kind the boss set, a rotation, a handover, a revive, a wrap), when its branch holds a todo list,
// or once it made one of the calls below, which writes `engaged` into its entry so a /reload or a resume keeps it.

/** Whether a call that succeeded enters sb's workflow: todo create or import, a subagent dispatch or resume, boss_pair, a pool claim, boss_promote, boss_fork, boss_duty, or call_tower. */
export function engagingCall(name: string, input: unknown): boolean {
	const action = (input as { action?: unknown } | undefined)?.action;
	if (name === "todo") return action === "create" || action === "import";
	if (name === "pool") return action === "claim";
	if (name === 'call_tower' && (input as { why?: unknown } | undefined)?.why === 'help') return false;
	return ["subagent", "subagent_resume", "boss_pair", "boss_promote", "boss_fork", "boss_duty", "call_tower"].includes(name);
}

/** Writes the mark once, into the session's entry. */
export function engage({ pi, s, cfg }: Pick<Kit, "pi" | "s" | "cfg">): void {
	if (s.saved.engaged) return;
	pi.appendEntry(ENTRY, { engaged: (s.saved.engaged = cfg.now()) });
}

/** Whether this session entered sb's workflow. */
export function engaged({ s }: Pick<Kit, "s">, hasTasks?: boolean): boolean {
	const saved = s.saved;
	if (saved.engaged || s.openedBy || s.duty || saved.revived || saved.wrapped || "rotation" in saved || "handoverFrom" in saved) return true;
	return hasTasks ?? (todosOf(snapshotOfBranch(s.branch())) ?? []).length > 0;
}

/** Marks the session at each engaging call that succeeded (pi's `tool_result`). */
export function watchEngaged(kit: Pick<Kit, "pi" | "s" | "cfg">): void {
	kit.pi.on("tool_result", (event) => {
		if (!event.isError && engagingCall(event.toolName, event.input)) engage(kit);
	});
}
