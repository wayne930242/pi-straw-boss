import { successorOf } from "../peertargets.ts";
import { restoredOf } from "./carkeep.ts";
import { carStore } from "./carstore.ts";

/** An offline prune preview uses the same unconfirmed cars a server would restore. A bad copy proves no absence. */
export function savedHolders(dir: string, now: number): string[] {
	const { book, refused } = carStore(dir).load();
	if (refused) throw new Error(refused);
	if (!book) return [];
	const restored = restoredOf(book, now);
	if ("refused" in restored) throw new Error(restored.refused);
	return restored.lives.map(u => u.file.coordinator);
}

/** A held car protects its coordinator's chain in either direction, including the handover records linking the markers. */
export function carLineages(holders: Iterable<string>, handed: ReadonlyMap<string, string>): Set<string> {
	const keep = new Set(holders), heads = new Set([...keep].map(id => successorOf(id, handed, "")));
	for (const [from, to] of handed) if (heads.has(successorOf(from, handed, ""))) { keep.add(from); keep.add(to); }
	return keep;
}
