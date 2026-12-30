import { successorOf } from "../peertargets.ts";
import { receiptSessions, restoredOf } from "./carkeep.ts";
import { carStore } from "./carstore.ts";

/** An offline prune preview uses the same unconfirmed cars a server would restore. A bad copy proves no absence. */
function savedLives(dir: string, now: number) {
	const { book, refused, unread } = carStore(dir).load(), why = refused ?? unread;
	if (why) throw new Error(why);
	if (!book) return [];
	const restored = restoredOf(book, now);
	if ("refused" in restored) throw new Error(restored.refused);
	return restored.lives;
}
export function savedHolders(dir: string, now: number): string[] {
	return savedLives(dir, now).flatMap(receiptSessions);
}

/** A clean, merged or upstream-gone checkout can still be needed to repair a car. */
export function carBranches(dir: string, now: number) {
	return new Set(savedLives(dir, now).filter(l => !l.endedAt && l.file.handoff && l.file.states.at(-1)?.state === 'received').map(l => l.file.car.branch.replace(/^refs\/heads\//, '')));
}

/** A held car protects its coordinator's and receiver's chains in either direction, including the handover records linking the markers. */
export function carLineages(holders: Iterable<string>, handed: ReadonlyMap<string, string>): Set<string> {
	const keep = new Set(holders), heads = new Set([...keep].map(id => successorOf(id, handed, "")));
	for (const [from, to] of handed) if (heads.has(successorOf(from, handed, ""))) { keep.add(from); keep.add(to); }
	return keep;
}
