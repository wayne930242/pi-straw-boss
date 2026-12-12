import { LedgerTail, type Snapshot, v1Of } from "./replay.ts";

interface Entry { type?: string; id?: string; parentId?: string | null }
function parse(line: string): Entry | undefined {
	try { return JSON.parse(line); } catch { return undefined; } // a torn line
}

/** A session file (or complete lines in its tail), not pi's getBranch(). The last entry is the leaf;
 * following parentId backwards skips sibling checkpoints as well as sibling deltas. No index of old lists.
 * The session import also requires its own header and identified entries. Older headerless exports used
 * for peer and pool lookup can have just a standalone checkpoint without an entry id. */
export function fromJournal<T>(text: string, pick: (snapshot: Snapshot) => T | undefined, session?: string): T | undefined {
	if (session !== undefined) {
		const header = parse(text.slice(0, text.indexOf("\n")));
		if (header?.type !== "session" || header.id !== session) return;
	}
	let parent: string | null | undefined, tail = new LedgerTail(), standalone: T | undefined;
	for (let end = text.length; end > 0 && parent !== null; ) {
		const start = text.lastIndexOf("\n", end - 1) + 1;
		const line = text.slice(start, end);
		end = start - 1;
		if (!line) continue;
		const entry = parse(line);
		if (!entry) continue;
		if (entry.type === "session") return;
		if (parent !== undefined && entry.id !== parent) continue;
		if (typeof entry.id !== "string") {
			const loose = v1Of(entry);
			if (loose) standalone ??= pick(loose);
			continue;
		}
		parent = typeof entry.parentId === "string" ? entry.parentId : null;
		if (!tail.collect(entry)) continue;
		// The pool asks for the last list that still carried a claim, even after a clear.
		let found: T | undefined;
		tail.finish(undefined, snapshot => { found = pick(snapshot) ?? found; });
		if (found !== undefined) return found;
		tail = new LedgerTail();
	}
	return parent === undefined && session === undefined ? standalone : undefined;
}
