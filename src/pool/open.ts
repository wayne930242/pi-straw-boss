import { randomUUID } from "node:crypto";
import { type Dispatched, isDispatched, withOpenFailed } from "./dispatch.ts";
import { claimedText, type Item, withHistory } from "./rule.ts";
import { dropWork } from "../work/store.ts";
import { type ClaimInput, claimItem, findItem, returnItem, updateItem } from "./store.ts";

// Opening a main for a pool item (docs/specs/2026-12-02-todo-pool.md §4, "When nobody claims"): the opener reserves the new main's session id, claims the item for that id under the item's lock, and the main's
// first message names the claim file to import. A failed open returns the item (`open failed`).

/** How long a claim waits for the main opened for it to join: past the opener's wait, with a trust prompt's time. */
export const OPENING_MS = 15 * 60_000;
export interface PoolOpen { key: string; item: Item; id: string; n: number; file: string }
/** The claim for a main not started yet, under its reserved session id; a refusal when the item is no one's to take. */
export function poolOpenPlan(stateDir: string | undefined, itemId: string, now: number, checkReceived?: ClaimInput["checkReceived"], launch?: ClaimInput["launch"]): PoolOpen | { refusal: string } {
	if (!stateDir) return { refusal: "this opener keeps no state folder, so it holds no pool" };
	const found = findItem(stateDir, itemId);
	if (!found) return { refusal: `no pool item ${itemId}` };
	const id = randomUUID(), got = claimItem(stateDir, found.key, itemId, { ...(checkReceived ? { checkReceived } : {}), by: id, now, opening: now + OPENING_MS, launch }); // no `who`: a directed item is its main's to claim, not a new one's (review F009)
	if ("refusal" in got) return { refusal: got.refusal };
	// The claim and this round's open (including its model) are one write under the item lock.
	return { key: found.key, item: got.item, id, n: got.n, file: got.file };
}
/** The opener's claim given up without a give-back (a dispatched item's failed open or its hand-over, §3): open again in the same round, its claim gone. `then` changes the dispatch after. */
export function releaseOpening(stateDir: string, p: PoolOpen, now: number, why: string, then: (it: Dispatched) => Dispatched): Item | undefined {
	dropWork(stateDir, p.id);
	return updateItem(stateDir, p.key, p.item.id, p.n, (x) => {
		if (!isDispatched(x)) return undefined;
		const { claim: _c, ...rest } = x;
		return then({ ...rest, state: "open", history: withHistory(x, { at: now, what: "released", n: p.n, by: p.id, why }) } as Dispatched);
	});
}
/** The request with the claim's import as its first step, and what the work left on its branch (`claimNote`). */
export const poolRequest = (request: string, p: PoolOpen, note?: string) => `${request}\n\nsb opened you for pool item ${p.item.id}. ${claimedText(p.item, p.n, p.file)}${note ? `\n${note}` : ""}`;
/** The open failed: the item goes back to the pool. */
export const poolOpenFailed = (stateDir: string, p: PoolOpen, now: number) => void (dropWork(stateDir, p.id), isDispatched(p.item) ? releaseOpening(stateDir, p, now, "open failed", (x) => withOpenFailed(x, now)) : returnItem(stateDir, p.key, p.item.id, { n: p.n, now, why: "open failed" })); // a dispatched item's failed open is no new round (§3)
