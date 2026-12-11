import {timeBlocked} from './timeblock.ts';
import { basename } from "node:path";
import type { PoolFacts } from "./cap.ts";
import type { Item } from "./rule.ts";
import { readItems, readPools } from "./store.ts";

// The pool as the views show it (docs/specs/2026-12-02-todo-pool.md §7, A9): `board_read`'s section `pool`, `/boss board`'s lines, and the head page's Pool fold. This computer's only: never on the wire, in a
// remote turn, or in the operate slice.

const SHOWN = 50;
/** One item as a view shows it: no task text past its subject, the holder by its first 8 characters. */
export interface PoolRow { until?:number; id: string; project: string; state: Item["state"]; kind: Item["kind"]; subject: string; points: number; holder?: string; due?: number; after?: number }
const rowOf = (it: Item): PoolRow => ({ ...(it.until!==undefined && {until:it.until}), id: it.id, project: basename(it.project), state: it.state, kind: it.kind, subject: it.task.subject.slice(0, 120), points: it.task.points ?? 1, ...(it.claim ? { holder: it.claim.by.startsWith("script:") ? it.claim.by.slice(0, 40) : it.claim.by.slice(0, 8) } : {}), ...(it.kind === "standing" && it.due !== undefined ? { due: it.due } : {}), ...(it.after?.length ? { after: it.after.length } : {}) });
/** The open and claimed items of every pool on this device, open first, oldest first; at most 50. */
export function poolRows(stateDir: string): PoolRow[] {
	const items = readPools(stateDir).flatMap((p) => readItems(stateDir, p.key)).filter((it) => it.state === "open" || it.state === "claimed");
	return items.sort((a, b) => Number(a.state === "claimed") - Number(b.state === "claimed") || a.posted.at - b.posted.at).slice(0, SHOWN).map(rowOf);
}
/** `pool 3 open · 1 claimed (2 pts)`. */
export const poolLine = (f: Pick<PoolFacts, "open" | "claimed" | "claimedPoints">) => `pool ${f.open} open · ${f.claimed} claimed${f.claimedPoints ? ` (${f.claimedPoints} pts)` : ""}`;
/** `/boss board`'s lines of the pool. */
export const poolText = (rows: PoolRow[], now: number) => rows.map((r) => `  ${r.id} ${timeBlocked(r.until,now)?`blocked until ${new Date(r.until!).toISOString()}`:r.state}${r.holder ? ` by ${r.holder}` : ""} · ${r.project} · «${r.subject}» ${r.points} pt${r.kind === "standing" ? ` · standing${r.due !== undefined ? `, due in ${Math.max(0, Math.round((r.due - now) / 60_000))} min` : ""}` : ""}${r.after ? ` · after ${r.after}` : ""}`);
