import { claimable, isScript, type Item, type Links } from "./rule.ts";

// The pool in the device's capacity (docs/specs/2026-12-02-todo-pool.md §7): claimable items are ready work, and a claimed item's points are in use from the claim until its holder's capacity file shows a worker on
// that task (`doing` lists the claim's uid) or the item ends, so idle mains do not claim more than the room. A script's claim is a unit of its own. Pure.

export interface PoolFacts { open: number; claimable: number; claimed: number; claimedPoints: number; standingDue: number }
export interface PoolCap { /** The claims counted in use, by uid, holder and points (the launch of one takes its points over, review F002). */ claims: { uid: string; by: string; points: number }[]; facts: PoolFacts; minReady?: number; /** Claimed points by holder session (a script's under its `script:<label>`). */ held: Map<string, number>; units: { name: string; points: number }[] }
const pts = (it: Item) => it.task.points ?? 1;
/** `items`: every pool's items on this device; `running`: the uids each main's capacity file lists as doing. */
/** `link`: every pool's links (store.ts `poolLinks` with no key). */
export function poolCap(items: readonly Item[], running: ReadonlySet<string>, now: number, link: Links): PoolCap {
	// A ticket record is no ready work until P6 claims a free one through pi-team-work's T4 (docs/specs/2026-12-11-work-store.md §13.6).
	const free = items.filter((it) => claimable(it, items, now, it.for?.session, link) && !it.source), claimed = items.filter((it) => (!it.from?.give || (it.from.begun && !it.from.finished)) && it.state === "claimed" && it.claim);
	const held = new Map<string, number>(), units: PoolCap["units"] = [], counted: PoolCap["claims"] = [];
	let claimedPoints = 0;
	for (const it of claimed) {
		if (it.claim!.uid !== undefined && running.has(it.claim!.uid)) continue;
		claimedPoints += pts(it);
		if (it.claim!.uid) counted.push({ uid: it.claim!.uid, by: it.claim!.by, points: pts(it) });
		held.set(it.claim!.by, (held.get(it.claim!.by) ?? 0) + pts(it));
		if (isScript(it.claim!.by)) units.push({ name: it.claim!.by.slice(0, 40), points: pts(it) });
	}
	return {
		facts: { open: items.filter((it) => it.state === "open").length, claimable: free.length, claimed: claimed.length, claimedPoints, standingDue: free.filter((it) => it.kind === "standing").length },
		...(free.length ? { minReady: Math.min(...free.map(pts)) } : {}), held, units, claims: counted,
	};
}
