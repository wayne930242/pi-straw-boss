import { ENDED_MS, type Entry, finished } from "./board.ts";
import { capDir, readCaps } from "./capacity.ts";

// The work board's rows from the capacity files (docs/specs/2026-12-02-todo-pool.md §8, B1): each main's own session derives its line from its todo list and name and keeps it in `<state dir>/capacity/<session>.json`
// (capfill.ts), so the board folder is neither read nor written. Every reader of the board (board_read, the head page, `/boss board`, the tower brief, the link holder) takes its entries here.

/** The lines of the capacity files beside `boardDir` (`<state dir>/board`, the name the readers keep), as board entries: a derived line each, `updated` its own time. A file without a line is no entry, and a finished list's line (all done) is said for 30 minutes, then not at all, as the auto-fill withdrew it. */
export function lineEntries(boardDir: string, at: number = Date.now(), caps = readCaps(capDir(boardDir), at)): Entry[] {
	return caps.flatMap((c): Entry[] => {
		const l = c.line;
		return l && !(finished({ src: "todo", count: l.count }) && at - l.at > ENDED_MS) ? [{ v: 1, session: c.session, updated: l.at, src: "todo", now: l.now, items: l.items, ...(l.count ? { count: l.count } : {}), ...(l.who ? { who: l.who } : {}), ...(l.plan ? { plan: l.plan } : {}) }] : [];
	});
}
