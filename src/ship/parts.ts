import type { Why } from "../contracts/ship.ts";
import type { ShipEvent } from "./events.ts";
import { createBus } from "./bus.ts";
import { createDeploys } from "./deploy.ts";
import type { Entry, Join, Round, State } from "./fold.ts";
import type { StateOf } from "./needs.ts";
import { createRead } from "./read.ts";
import { createRed } from "./red.ts";
import type { Runner } from "./run.ts";
import type { Store } from "./store.ts";
import { createTabs, type TabHost } from "./tabs.ts";
import { createTell, type TellDeps } from "./tell.ts";

// What is joined to a lane beside its own steps (docs/specs/2027-01-01-ship-registry.md, "Slices", the hooks). A slice adds its file and one line in PARTS; the lane and the server ask the parts and know none of them.

/** How a join cannot go on as it is. `off`: the entries that get off. `blame`: those at fault that are on the base already. `stop`: why the lane stops, and the run that shows it. */
export interface Out { off?: { entry: string; why: Why; run?: string }[]; blame?: { entry: string; why: Why; run?: string }[]; stop?: Why; run?: string }
/** Whether a joined head is read. */
export type Read = "read" | "reading" | Out;
/** What came of a trouble. `nobody`: the lane goes the way without a model. `head`: what a joiner left to be tested, the conflict resolved in it, or the same head once more. */
export type Repair = "working" | "nobody" | { head: string } | Out;
/** What a joiner is for: an entry that conflicts with `head`, which holds those before it, or a red step whose base is green. */
export type Trouble = { is: "conflict"; join: Join; entry: Entry; head: string } | { is: "red"; join: Join; round: Round; step: string; run: string };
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
	/** Without one, or with `nobody`, a conflict sends the later entry back and a red gate with several entries stops the lane. */
	repair?(trouble: Trouble, state: State): Repair | Promise<Repair>;
}
export interface PartDeps extends TellDeps { tabs: TabHost; id: string; name: string; store: Store; runner: Runner; /** sb's own cli.mjs. */ cli: string; env: NodeJS.ProcessEnv; log(event: string, facts: Record<string, string | number | boolean>): void; now(): number; /** Has the lane look again. */ look(): void; /** Whether there is a remote. */ remote(): Promise<boolean>; /** The other registries of this home. */ other: StateOf; /** The versions somebody waits for that a base holds (needs.ts). */ found: Set<string> }

/** `plan` and `link` come with the later slices. */
export type PartName = "bus" | "reviewed" | "tabs" | "red" | "targets" | "tell" | "plan" | "link";
const PARTS: Partial<Record<PartName, (d: PartDeps) => Part>> = { bus: createBus, reviewed: createRead, red: createRed, tabs: createTabs, targets: createDeploys, tell: createTell };
export const createParts = (d: PartDeps): Part[] => Object.values(PARTS).map((make) => make(d));
