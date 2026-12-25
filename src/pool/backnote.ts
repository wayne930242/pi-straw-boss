import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeJson } from "../capacity.ts";
import { poolsDir } from "./store.ts";
import { untilOf } from "./timeblock.ts";

// Why sb gives a todo back to the pool (docs/specs/2026-12-24-claims.md, "Giving back"): written before the ledger moves it, since the move file has no room for it and whoever posts the move, after a crash the server, must still say
// it on the item. One small file per todo uid, read for a move of the same hour by the same session. No pi imports: the server posts moves too.

const UID = /^t_[a-z2-7]{10}$/, NOTE_MS = 3600_000;
const dirOf = (state: string) => join(poolsDir(state), "back-notes");
export function noteBack(state: string, uids: readonly string[], note: { by: string; at: number; why: string }): void {
	for (const uid of uids) if (UID.test(uid)) writeJson(dirOf(state), `${uid}.json`, { v: 1, ...note });
}
export function dropBackNotes(state: string, uids: readonly string[]): void {
	for (const uid of uids) if (UID.test(uid)) rmSync(join(dirOf(state), `${uid}.json`), { force: true });
}
/** The reason written for this move of the todo, or none: a move by hand has none. */
export function backWhy(state: string, from: string, task: Record<string, unknown>): string | undefined {
	if (typeof task.uid !== "string" || !UID.test(task.uid)) return undefined;
	try {
		const n = JSON.parse(readFileSync(join(dirOf(state), `${task.uid}.json`), "utf8")), at = untilOf((task.moved as { at?: unknown } | undefined)?.at);
		return n.v === 1 && n.by === from && typeof n.why === "string" && typeof n.at === "number" && (at === undefined || Math.abs(at - n.at) < NOTE_MS) ? n.why : undefined;
	} catch { return undefined; }
}
