import type { Mark } from "../src/netdata.ts";
import { roleName } from "./nouns.ts";
import { m } from "./sentences.ts";
import { type ActivityNote, activityNote, liveLine } from "./unitstate.ts";

export const LABEL: Record<Mark, () => string> = { commanding: m.mark_commanding, working: m.mark_working, waiting: m.mark_waiting, idle: m.mark_idle, done: m.mark_done, error: m.mark_error, unknown: m.mark_unknown };
function describe(note?: ActivityNote): string {
	if (!note) return "";
	if ("mark" in note) return LABEL[note.mark]();
	if ("tool" in note) return m.using(note);
	if ("what" in note) return (note.stale ? m.monitor_stale : m.monitor_failed)({ what: note.what });
	return "text" in note ? note.text : note.kind === "monitoring" ? m.note_monitoring() : m.note_thinking();
}
export const doing = (note: string | undefined, mark: Mark) => describe(activityNote(note, mark));
export const liveNote = (...args: Parameters<typeof liveLine>) => describe(liveLine(...args));

const KIND: Record<string, () => string> = { coordinator: m.kind_coordinator, integrator: m.kind_integrator, releaser: m.kind_releaser, standing: m.kind_standing, worker: m.kind_worker, scout: m.kind_scout, planner: m.kind_planner, reviewer: m.kind_reviewer };
const GRAPH: Record<string, () => string> = { "single-loop": m.graph_single, "fan-out/fan-in": m.graph_fan, "orchestrator-worker": m.graph_orch };
/** Kinds stay the same across themes. The project lead's mark follows the standing kind, then a main's plan graph. */
export const roleWord = (role: string, duty?: string, graph?: string, lead?: boolean, command?: boolean): string => {
	const word = duty && Object.hasOwn(KIND, duty) ? KIND[duty]!() : roleName(role), kind = lead && duty === "standing" ? `${word} · ${m.lead_mark()}` : word;
	const mark = command ? `${kind} · ${m.command_mark()}` : kind;
	return role === "main" && graph && Object.hasOwn(GRAPH, graph) ? `${mark} · ${GRAPH[graph]!()}` : mark;
};
export const waitTitle = (role: string, place: string) => `${roleName(role)} · ${place}`;
