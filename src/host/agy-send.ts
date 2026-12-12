import type { RunningSubagent, SubagentRuntime } from "@weihung1017/maestro/pi/subagents/state";

// An agy child (Maestro's `harness: "agy"`) runs the unmodified Antigravity CLI in a Herdr pane: it has no pi-intercom, so a parent message is typed into its pane
// by Maestro's run session (`send`, which leads it with `Parent: ` and folds it to one line). Maestro refuses while agy waits on its own permission prompt or when the
// pane's state cannot be read; that refusal is the answer, and the message must be sent again later. Callers prove the row is this session's own child first.
export type AgySent = { ok: true } | { ok: false; error: string };
export const isPaneChild = (row: Pick<RunningSubagent, "harness"> | undefined): boolean => row?.harness === "agy" || row?.harness === "codex";
export const codexRefusal = "a codex child takes no messages; cancel and resume it with the message";
export async function sendToAgy(runtime: Pick<SubagentRuntime, "session"> | undefined, row: Pick<RunningSubagent, "id" | "name">, message: string): Promise<AgySent> {
	const control = runtime?.session?.getControlTaskId(row.id);
	if (!control) return { ok: false, error: `agy child ${JSON.stringify(row.name)} (${row.id}) has no live run in this session's Maestro; nothing was sent.` };
	try { await runtime!.session!.send(control, message); return { ok: true }; }
	catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
}
