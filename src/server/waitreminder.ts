import { lapseAt } from "../waitlapse.ts";
import type { Slot } from "./record.ts";
import { type Entry, loadMemoryLater, updateMemory } from "./towermemory.ts";

export interface ReminderSource { slot: Slot; keys(): string[]; next?: Map<string, number> }
function reminderAt(e: Entry, now: number): number {
	if (e.kind !== "wait" || e.for !== "boss" || e.state !== "open" || (e.press && e.press.act !== "secret") || e.returned || e.parked || e.reminded) return Infinity;
	const end = lapseAt(e);
	// In the final hour, but never before halfway through a short wait.
	return now < end ? end - Math.min(3_600_000, (end - Date.parse(e.at)) / 2) : Infinity;
}

/** The timer only probes asynchronously. For a due reminder, recheck the live card, queue and
 * mark it in the same turn. A queue refusal leaves it eligible for the next tick. */
export async function remindWaits(source: ReminderSource, now: () => number, send: (text: string, key: string) => boolean): Promise<void> {
	const { next } = source;
	for (const workspace of source.keys()) {
		if ((next?.get(workspace) ?? 0) > now()) continue;
		const { memory, problem } = await loadMemoryLater(source.slot, workspace);
		if (problem) continue;
		const at = now(), first = memory.entries.reduce((min, e) => Math.min(min, reminderAt(e, at)), Infinity);
		if (first > at) { next?.set(workspace, first); continue; }
		updateMemory(source.slot, workspace, at, m => {
			for (const e of m.entries) {
				if (reminderAt(e, at) > at) continue;
				const text = `Wait ${e.id} (${workspace}) lapses at ${new Date(lapseAt(e)).toISOString()}. If it is still open and auto mode is off, remind the boss once to check /boss wait. Do not renew it.`;
				if (send(text, `wait-lapse:${workspace}:${e.id}:${e.at}`)) e.reminded = true;
			}
		});
	}
}
