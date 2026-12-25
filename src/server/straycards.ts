import { HEAD_KEY } from "../headkey.ts";
import type { Slot } from "./record.ts";
import { type Entry, lapsed, loadMemoryLater, readMemory, updateMemory } from "./towermemory.ts";

// An open wait card whose raiser is gone (docs/specs/2026-11-07-wait-cards.md, AC5): no session is left that could settle it or show it to the boss, so the tower that keeps it is told, once per card, while he is here.

/** A raiser off the net this long is gone: a reload or a rotation takes seconds. */
export const STRAY_MS = 10 * 60_000;
export interface StraySource {
	slot: Slot;
	keys(): string[];
	/** The ids of the live sessions; rejects while they are not known. */
	live(): Promise<Set<string>>;
	/** The session a raiser's work is in now (rotationmarks.ts). */
	head(id: string): string;
	/** One notice for a tower; false when nobody took it. */
	tell(workspace: string, text: string, key: string): boolean;
}
/** The raiser of a card that still waits for him: a lapsed one is off his list, and the tower's own brief says to resolve it. */
const raiser = (e: Entry, now: number) => (e.kind === "wait" && e.for === "boss" && e.state === "open" && !lapsed(e, now) && !e.strayTold && !e.returned && (!e.press || e.press.act === "secret") && e.card?.from && e.card.from.role !== "device" && !e.card.from.id.startsWith("link:") ? e.card.from : undefined);

export function createStrays(d: StraySource, now: () => number) {
	/** The towers with no such card since their last write, and since when each raiser is off the net. */
	let none = new Set<string>();
	const gone = new Map<string, number>();
	return {
		/** A memory changed: every tower is read again. */
		changed: () => void (none = new Set()),
		async look(): Promise<void> {
			const at = now(), skip = none, found: { workspace: string; ids: string[] }[] = [];
			for (const workspace of d.keys()) {
				if (skip.has(workspace)) continue;
				const { memory, problem } = await loadMemoryLater(d.slot, workspace);
				const ids = problem ? [] : memory.entries.flatMap((e) => raiser(e, at)?.id ?? []);
				if (ids.length) found.push({ workspace, ids });
				else if (!problem) skip.add(workspace);
			}
			if (!found.length) return void gone.clear();
			const live = await d.live(), raisers = new Set(found.flatMap((f) => f.ids));
			for (const id of gone.keys()) if (!raisers.has(id)) gone.delete(id);
			for (const id of raisers) if (live.has(id) || live.has(d.head(id))) gone.delete(id); else if (!gone.has(id)) gone.set(id, at);
			const lost = (id: string) => at - (gone.get(id) ?? at) >= STRAY_MS;
			for (const { workspace, ids } of found) if (ids.some(lost)) {
				// The card is read again and marked in this same step; a notice nobody took writes nothing and is tried at the next look.
				const told = readMemory(d.slot, workspace, at).memory.entries.filter((e) => {
					const from = raiser(e, at);
					if (!from || !lost(from.id)) return false;
					const text = `Wait ${e.id} (${e.card!.do}) is still open for the boss, and ${from.name}, which raised it, is gone. If he has answered it already, resolve it with his words as outcome. If not, show it to him with boss_wait_ask when he is at your pane, and hand his answer to whoever has the work now. Do not record it again; nothing else waits for this card.`;
					return d.tell(workspace, text, `wait-stray:${workspace}:${e.id}:${e.at}`);
				}).map((e) => e.id);
				if (told.length) updateMemory(d.slot, workspace, at, (m) => { for (const e of m.entries) if (told.includes(e.id)) e.strayTold = true; });
			}
		},
	};
}
/** The Herdr workspace a memory's tower is told in: the head's memory has a key of its own. */
export const towerOf = (workspace: string, head: string | undefined) => (workspace === HEAD_KEY ? head : workspace);
