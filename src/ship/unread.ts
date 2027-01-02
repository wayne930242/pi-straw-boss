import type { Entry, State } from "./fold.ts";

// What the base holds that nobody tested (docs/specs/2027-01-01-ship-registry.md, "Another tree"): asked by the lane, by who reads it, and by what is over once it is live (targets.ts). Pure.

/** What the base holds that nobody tested or read as it is there: the entries merged since the last checked version, and the commit from which they are read. */
export function unread(s: State): { from?: string; entries: Entry[] } | undefined {
	const last = s.versions.findLastIndex((v) => !v.unchecked), entries = s.versions.slice(last + 1).flatMap((v) => v.entries).flatMap((id) => s.entries[id] ?? []), from = s.versions[last]?.commit ?? Object.values(s.entries).find((e) => entries.includes(e))?.base; // the first registered has the oldest base, whatever its place
	return last === s.versions.length - 1 ? undefined : { ...(from ? { from } : {}), entries };
}
/** Merged, and what is on the base with it was tested and read as it stands there. */
export const tested = (s: State, e: Entry): boolean => e.state === "merged" && !unread(s)?.entries.some((x) => x.id === e.id);
