import { join } from "node:path";
import { capDir, readBudget } from "../capacity.ts";
import { readHold } from "../hold.ts";
import { OpenLimitError } from "../openlimits.ts";
import type { PeerSender } from "../opener.ts";
import { readWorkers } from "./workeropen.ts";
import type { WorkerDoor } from "./workerally.ts";

/** A repeat of a slip already opened: its ask has a worker. Thrown before any reply, so the ask stays the worker's. */
export class WorkerRepeat extends Error {}

const turns = new Map<string, Promise<unknown>>();
const turnOf = <T>(key: string, f: () => Promise<T>): Promise<T> => {
	const run = (turns.get(key) ?? Promise.resolve()).then(f, f);
	turns.set(key, run.catch(() => undefined));
	return run;
};

/** What the box itself decides, before any tower or workspace is looked for: its workers section, the hold, and the budget. */
export function boxGate(d: Pick<WorkerDoor, "stateDir" | "now">, peer: Pick<PeerSender, "id">): { config: { models: string[] }; budget: number } {
	const config = readWorkers(d.stateDir), budget = readBudget(d.stateDir);
	if (!config) throw new OpenLimitError("this box opens no workers: config.json has no workers section");
	// A held box opens workers for its holder alone (docs/specs/2026-11-26-device-hold.md, D3): its room is that device's. The opener names a peer `link:<device id>`.
	const hold = readHold(capDir(join(d.stateDir, "board")), d.now());
	if (hold && peer.id.replace(/^link:/, "") !== hold.device) throw new OpenLimitError(`held by ${hold.label} (${hold.short}): its capacity is that device's`);
	if (budget === undefined) throw new OpenLimitError("this box opens no workers: config.json sets no capacity.budget");
	return { config, budget };
}

/** The checks every worker open passes first: the box's own, then the device's room. */
export function gate(d: WorkerDoor, peer: PeerSender): { config: { models: string[] }; budget: number } {
	const passed = boxGate(d, peer), full = d.room();
	if (full) throw new OpenLimitError(full);
	return passed;
}
export const turnOfDoor = turnOf;
