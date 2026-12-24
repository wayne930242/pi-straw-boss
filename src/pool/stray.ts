import { readFileSync } from "node:fs";
import { holdsFor } from "./lineage.ts";
import type { Item } from "./rule.ts";
import { claimFile, readItems, readPools } from "./store.ts";

/** The uids an item's work went under, the newest claim's first: a list that had the item before got its copy under a new one. */
export function uidsOf(stateDir: string, key: string, it: Item): string[] {
	const uids: unknown[] = [it.claim?.uid];
	for (let n = it.claims ?? 0; n > 0; n--) try { uids.push(JSON.parse(readFileSync(claimFile(stateDir, key, it.id, n), "utf8")).tasks[0].uid); } catch { /* swept, or a claim without a file */ }
	return [...new Set([...uids, it.task.uid])].filter((u): u is string => typeof u === "string");
}
/** What a main whose todo is open again has to know of its pool item when the item is not that main's any more: it was opened again, or taken, while the main was away. */
export function strayWord(stateDir: string, uid: string, session: string): string | undefined {
	for (const { key } of readPools(stateDir)) for (const it of readItems(stateDir, key)) {
		if (!uidsOf(stateDir, key, it).includes(uid)) continue;
		const by = it.state === "claimed" ? it.claim?.by : it.state === "done" ? it.last?.by : undefined;
		if (it.state === "open" ? it.last?.outcome !== "returned" : !by || holdsFor(stateDir, by, session)) continue;
		if (it.state === "open") return `its pool item ${it.id} is on offer again: rework it only once pool ${JSON.stringify({ action: "claim", item: it.id })} gives it to you, in the copy you get then, and delete this one`;
		return `its pool item ${it.id} ${it.state === "done" ? "was finished by" : "is with"} ${by}${it.state === "done" ? "" : " now"}: do not rework it, and delete this copy`;
	}
	return undefined;
}
