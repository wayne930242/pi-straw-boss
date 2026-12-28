import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { open } from "node:fs/promises";
import { journalReader } from "./journal.ts";
import type { Snapshot } from "./replay.ts";

// A session file read from its end, a block at a time (docs/specs/2026-12-29-wait-links.md, section 3). A main's file grows past what one string holds (512 MB), and reading one whole holds everything else for a second.
// The one reader has two drivers: at once, for a session that answers a tool call, and apart, for the server, which serves others between two blocks.

const BLOCK = 1 << 20, LIST = '"customType":"todo/';
/** `whole`: nothing was found, and nothing is there: the reading came to the top of the branch and met no todo list, not even one that is broken. */
export interface Back<T> { found?: T; whole: boolean }

function* back<T>(size: number, pick: (snapshot: Snapshot) => T | undefined, max: number): Generator<{ at: number; size: number }, Back<T>, Buffer> {
	const reader = journalReader(pick);
	let rest: Buffer[] = [], lists = false, over = false;
	const line = (parts: Buffer[]) => { const text = Buffer.concat(parts).toString("utf8"); lists ||= text.includes(LIST); return reader.take(text); };
	for (let end = size; end > 0 && !over; ) {
		if (size - end >= max) { const found = reader.answer(); return { ...(found !== undefined && { found }), whole: false }; }
		const span = Math.min(BLOCK, end), buf = yield { at: end - span, size: span };
		end -= span;
		let to = span;
		for (let at = buf.lastIndexOf(10); at >= 0 && !over; at = at ? buf.lastIndexOf(10, at - 1) : -1) {
			over = line([buf.subarray(at + 1, to), ...rest]);
			rest = []; to = at;
		}
		rest.unshift(buf.subarray(0, to));
	}
	if (!over) line(rest);
	const found = reader.answer();
	return { ...(found !== undefined && { found }), whole: !lists };
}

/** What `pick` finds in the newest list of the active branch that has it. Throws when the file does not read. `max`: how far back, in bytes. */
export function readBack<T>(path: string, pick: (snapshot: Snapshot) => T | undefined, max = Infinity): Back<T> {
	const fd = openSync(path, "r");
	try {
		const run = back(fstatSync(fd).size, pick, max);
		let step = run.next();
		while (!step.done) {
			const { at, size } = step.value, buf = Buffer.alloc(size);
			if (readSync(fd, buf, 0, size, at) !== size) throw new Error("The file changed while it was read");
			step = run.next(buf);
		}
		return step.value;
	} finally { closeSync(fd); }
}
/** The same, and others are served between two blocks. */
export async function readBackApart<T>(path: string, pick: (snapshot: Snapshot) => T | undefined, max = Infinity): Promise<Back<T>> {
	const file = await open(path, "r");
	try {
		const run = back((await file.stat()).size, pick, max);
		let step = run.next();
		while (!step.done) {
			const { at, size } = step.value, buf = Buffer.alloc(size);
			if ((await file.read(buf, 0, size, at)).bytesRead !== size) throw new Error("The file changed while it was read");
			step = run.next(buf);
		}
		return step.value;
	} finally { await file.close(); }
}
