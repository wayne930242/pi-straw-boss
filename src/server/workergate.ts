import { join } from "node:path";
import { capDir, readBudget, readDevice } from "../capacity.ts";
import { createReservations } from "../capres.ts";
import { readHold } from "../hold.ts";
import { OpenLimitError } from "../openlimits.ts";
import type { PeerSender } from "../opener.ts";
import { admitPoints } from "../workercap.ts";
import type { WorkerSpec } from "../workerslip.ts";
import { modelRefusal, readWorkers } from "./workeropen.ts";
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
/**
 * What a new worker is refused for whatever tower takes it: the box's own checks, its model, and its points now (the trial reservation is dropped at once). An item so refused goes home before a tower is opened for it.
 */
export function openGate(d: Pick<WorkerDoor, "stateDir" | "now">, peer: Pick<PeerSender, "id">, spec: Pick<WorkerSpec, "model" | "points">): void {
	const { config, budget } = boxGate(d, peer), model = modelRefusal(config.models, spec.model);
	if (model) throw new OpenLimitError(model);
	const dir = capDir(join(d.stateDir, "board")), store = createReservations(dir, d.now), got = admitPoints({ room: () => readDevice(dir, d.now()), store }, budget, spec.points, { session: "", worker: "", self: true });
	if ("refusal" in got) throw new OpenLimitError(`${got.refusal}: this worker needs ${spec.points}`);
	store.drop(got.id);
}
export const turnOfDoor = turnOf;
