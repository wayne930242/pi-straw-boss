import type { Why } from "../contracts/ship.ts";
import type { ShipEvent } from "./events.ts";
import { type Entry, goodVerdict, type Join, type Round, type State } from "./fold.ts";
import { contains, git, onlyRelease } from "./git.ts";
import { createDeploys } from "./deploy.ts";
import type { Runner } from "./run.ts";
import type { Store } from "./store.ts";
import { createTabs, type TabHost } from "./tabs.ts";
import { createTell, type TellDeps } from "./tell.ts";

// What is joined to a lane beside its own steps (docs/specs/2027-01-01-ship-registry.md, "Slices", the hooks). A slice adds its file and one line in PARTS; the lane and the server ask the parts and know none of them.

/** Whether a joined head is read. `off`: the entries that get off for it; `stop`: nobody can read it. */
export type Read = "read" | "reading" | { off: { entry: string; why: Why; run?: string }[] } | { stop: Why };
/** What a joiner is for: entries that conflict (`round` is then the one before, if any), or a red step whose base is green. */
export type Trouble = { is: "conflict"; join: Join; entry: Entry; files: string[] } | { is: "red"; join: Join; round: Round; step: string; run: string };
export interface Part {
	/** After each event, once it is on the disk. */
	event?(e: ShipEvent, state: State): void | Promise<void>;
	/** At each look of the lane: every minute, and whenever something ended. */
	tick?(state: State, now: number): void | Promise<void>;
	/** It only tells, so its `tick` runs also while an event this sb does not know stops everything else. */
	tells?: true;
	/** Why this entry does not get on beside those already aboard. Urgent ones are asked for first, then by place. */
	mayBoard?(entry: Entry, aboard: readonly Entry[], state: State): string | undefined;
	/** Why no join may start. */
	mayStart?(state: State): string | undefined;
	/** The first part that has it answers for all. */
	read?(join: Join, round: Round, state: State): Read | Promise<Read>;
	/** True while somebody works on it: the lane waits. Without one a conflict sends the later entry back and a red gate with several entries stops the lane. */
	repair?(trouble: Trouble, state: State): boolean | Promise<boolean>;
}
export interface PartDeps extends TellDeps { tabs: TabHost; id: string; name: string; store: Store; runner: Runner; /** sb's own cli.mjs. */ cli: string; env: NodeJS.ProcessEnv; log(event: string, facts: Record<string, string | number | boolean>): void; now(): number; /** Has the lane look again. */ look(): void }

/** One entry at a time, until the bus. */
const bus = (): Part => ({ mayBoard: (_entry, aboard) => (aboard.length ? "one entry at a time" : undefined) });
/** The one case without a read: one entry, reviewed as it is, on a base that it holds but for release files; or the base's own tip, reviewed after another tree. */
const reviewed = (): Part => ({
	async read(join, round, state) {
		const root = state.root!, entry = join.entries.length === 1 ? state.entries[join.entries[0]!] : undefined;
		if (!join.entries.length) return goodVerdict(state, round.head) ? "read" : { stop: { is: "another-tree" } };
		if (!entry || !goodVerdict(state, entry.head)) return { off: join.entries.map((id) => ({ entry: id, why: { is: "read" as const } })) };
		if (await contains(root, entry.head, round.base) || await onlyRelease(root, await git(root, ["merge-base", entry.head, round.base]), round.base)) return "read";
		return { off: [{ entry: entry.id, why: { is: "behind" } }] };
	},
});
/** `red`, `plan` and `link` come with the later slices. */
export type PartName = "bus" | "reviewed" | "tabs" | "red" | "targets" | "tell" | "plan" | "link";
const PARTS: Partial<Record<PartName, (d: PartDeps) => Part>> = { bus, reviewed, tabs: createTabs, targets: createDeploys, tell: createTell };
export const createParts = (d: PartDeps): Part[] => Object.values(PARTS).map((make) => make(d));
