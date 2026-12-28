import type { CarFile, StateEntry } from "../train/cars.ts";
import { shortCode } from "../train/spec.ts";
import { diskFate } from "./carfate.ts";
import { endingOf } from "./carplace.ts";
import { iso } from "./phrase.ts";
import { waitResolver } from "./waitresolve.ts";

/** What a landing says in one line. */
export const landedLine = (entry: StateEntry) => `landed ${typeof entry.version === "string" ? entry.version : "without a new release"} @ ${String(entry.commit).slice(0, 9)}`;
/** `none`: a train that landed nothing. It ends the todo that went with it, never a wait for what it carried. */
export interface LinkEnd { line: string; at: string; none?: true }

/** The car of a `car:` link that landed and left the car book since. One that came back, or two that share the link, end nothing. */
function landedCar(stateDir: string, link: string): LinkEnd | undefined {
	const w = diskFate(stateDir, link);
	return w?.is === "landed" ? { line: landedLine(endingOf(w)), at: iso(w.at) } : undefined;
}

/** How the car or train of a link ended, once it has, for the sessions that wait on it (cartodos.ts); a car still in the book is not asked about here. Each link is looked up at most once a minute. */
export function linkEnds(stateDir: string, cars: () => readonly CarFile[], now: () => number): (link: string) => Promise<LinkEnd | undefined> {
	const known = new Map<string, { at: number; end?: LinkEnd }>();
	const train = async (link: string): Promise<LinkEnd | undefined> => {
		const code = link.slice(6), { state } = await waitResolver(stateDir, [], [], cars())(link), none = state === "dropped";
		// A train does not come back, so when exactly it ended orders nothing.
		return state === "landed" || none ? { line: `train ${shortCode(code)} ended${none ? " and landed nothing" : ""}`, at: iso(now()), ...(none && { none: true as const }) } : undefined;
	};
	return async (link) => {
		const had = known.get(link);
		if (had && (had.end || now() - had.at < 60_000)) return had.end;
		const end = link.startsWith("car:") ? landedCar(stateDir, link) : await train(link);
		if (known.size >= 1000) known.clear();
		known.set(link, { at: now(), ...(end && { end }) });
		return end;
	};
}
