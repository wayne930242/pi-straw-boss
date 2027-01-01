import type { Net } from "../src/contracts/snapshot.ts";

// The way to 上線清單 (docs/specs/2027-01-01-ship-registry.md, "What he sees") for the parts that show a little of it: ADE's list (adelist.ts) and the Dashboard's chips (render.ts). What they show of it is a chunk of its own (shiplines.ts), fetched with the
// first snapshot that has a ship list; until it is here they show what they show without one.

export type ShipModel = typeof import("./shiplines.ts");
let model: ShipModel | undefined, coming = false;
/** What the snapshot's ship lists show outside their page; undefined with none, or before the chunk is here. */
export const shipModel = (net: Net): ShipModel | undefined => (net.ship ? model : undefined);
export const useShip = (chunk: ShipModel | undefined) => void (model = chunk);
/** `drawn`: all that shows a little of it is drawn again. A load that failed is tried again with the next snapshot. */
export function wantShip(net: Net, load: () => Promise<ShipModel>, drawn: () => void) {
	if (!net.ship || model || coming) return;
	coming = true;
	void load().then((chunk) => (useShip(chunk), drawn()), () => {}).finally(() => (coming = false));
}
