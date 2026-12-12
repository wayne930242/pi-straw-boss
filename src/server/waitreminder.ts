import { lapseAt } from "../waitlapse.ts";
import type { Slot } from "./record.ts";
import { type Entry, loadMemoryLater, updateMemory } from "./towermemory.ts";

export interface ReminderSource { slot: Slot; keys(): string[] }
function due(e: Entry, now: number): boolean {
	if (e.kind !== "wait" || e.for !== "boss" || e.state !== "open" || e.press || e.returned || e.parked || e.reminded) return false;
	const end = lapseAt(e);
	// In the final hour, but never before halfway through a short wait.
	return now < end && end - now <= Math.min(3_600_000, (end - Date.parse(e.at)) / 2);
}

/** The timer only probes asynchronously. For a due reminder, recheck the live card, queue and
 * mark it in the same turn. A queue refusal leaves it eligible for the next tick. */
export async function remindWaits(source: ReminderSource, now: () => number, send: (text: string, key: string) => boolean): Promise<void> {
	for (const workspace of source.keys()) {
		const { memory, problem } = await loadMemoryLater(source.slot, workspace);
		const at = now();
		if (problem || !memory.entries.some(e => due(e, at))) continue;
		updateMemory(source.slot, workspace, at, m => {
			for (const e of m.entries) {
				if (!due(e, at)) continue;
				const text = `Wait ${e.id} (${workspace}) lapses at ${new Date(lapseAt(e)).toISOString()}. If it is still open and auto mode is off, remind the boss once to check /boss wait. Do not renew it.`;
				if (send(text, `wait-lapse:${workspace}:${e.id}:${e.at}`)) e.reminded = true;
			}
		});
	}
}
