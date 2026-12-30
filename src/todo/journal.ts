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
	const reader = journalReader(pick, session);
	for (let end = text.length; end > 0; ) {
		const start = text.lastIndexOf("\n", end - 1) + 1;
		if (reader.take(text.slice(start, end))) break;
		end = start - 1;
	}
	return reader.answer();
}
/** The same, given a journal's lines one by one, last first: a file too long for one string is read in blocks (todoseek.ts). `take` says when the rest is not needed. */
export function journalReader<T>(pick: (snapshot: Snapshot) => T | undefined, session?: string) {
	let parent: string | null | undefined, tail = new LedgerTail(), standalone: T | undefined, found: T | undefined;
	return {
		take(line: string): boolean {
			const entry = line ? parse(line) : undefined;
			if (!entry) return false;
			if (entry.type === "session") { standalone = undefined; parent ??= null; return true; }
			if (parent !== undefined && entry.id !== parent) return false;
			if (typeof entry.id !== "string") {
				const loose = v1Of(entry);
				if (loose) standalone ??= pick(loose);
				return false;
			}
			parent = typeof entry.parentId === "string" ? entry.parentId : null;
			if (tail.collect(entry)) {
				// The pool asks for the last list that still carried a claim, even after a clear.
				tail.finish(undefined, snapshot => { found = pick(snapshot) ?? found; });
				if (found !== undefined) return true;
				tail = new LedgerTail();
			}
			return parent === null;
		},
		answer: (): T | undefined => found ?? (parent === undefined && session === undefined ? standalone : undefined),
	};
}
