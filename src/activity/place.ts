import { type Background, backgroundText, type LineActivity, queueFact } from "./facts.ts";

/** One place in a queue of this computer (queued.ts finds them). `running`: it has the turn or the slot. `todo`: the todo it was taken for, as the entry names it; none when it names none. */
export interface QueuePlace { queue: "line" | "heavy" | "launch"; line: string; at: LineActivity["state"]; place?: number; waiting?: number; since: number; /** What the heavy slots matched. */ matched?: string; todo?: { uid?: string; title?: string; id?: number } }

/** A place as the board, a watch and the page show it. A heavy wait keeps its own words. */
export const queueActivity = (p: QueuePlace): Background => (p.queue === "heavy" && p.at === "waiting" ? queueFact(p.matched, p.since, p.place, p.waiting) : undefined) ?? { kind: "line", label: p.queue === "line" ? p.line : p.queue, at: p.since, state: p.at, ...(p.place ? { place: p.place } : {}), ...(p.queue !== "line" ? { queue: p.queue } : {}) };
/** `2nd in line mac`. */
export const placeWords = (p: QueuePlace): string => backgroundText({ kind: "line", label: p.line, at: p.since, state: p.at, ...(p.place ? { place: p.place } : {}), ...(p.queue !== "line" ? { queue: p.queue } : {}) });
