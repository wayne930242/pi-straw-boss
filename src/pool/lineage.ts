import { heirOf } from "../carry.ts";
import { closeoutOf, listCloseouts } from "../closeout.ts";
import { readRecords } from "../roles.ts";
import { idOfFile, LINEAGE_STEPS } from "../stragglerscan.ts";
import { handItem, readItems, readPools } from "./store.ts";
import { handOnTickets } from "./tickets.ts";

// Follow a temporary heir mark, handedOver.to or an adoption for up to eight steps (§5 G5). The head holds the claim.

export function lineageHead(stateDir: string, session: string): string {
	return lineageOf(stateDir, session).at(-1)!;
}
/** A main may still be present to finish watches after a manual or duty handover. */
export const handedOver = (dir: string, id: string) => lineageHead(dir, id) !== id;
/** The holder, then each session its lineage reached, head last. */
export function lineageOf(stateDir: string, session: string, memo: { records?: ReturnType<typeof readRecords>; closeouts?: ReturnType<typeof listCloseouts>; heirs?: ReadonlyMap<string, string> } = {}): string[] { // `memo`: the records read once for a caller that follows many sessions (the owner lookup reads them async)
	const handedTo = (id: string) => (memo.records ??= readRecords(stateDir)).find((r) => idOfFile(r.record.file) === id)?.record.handedOver?.to;
	const adopter = (id: string) => ((c) => (c?.record.taken?.how === "adopt" ? c.record.taken.by : undefined))((memo.closeouts ??= listCloseouts(stateDir)).find((c) => c.record.main.session === id));
	const chain = [session];
	for (let step = 0; step < LINEAGE_STEPS; step++) {
		const at = chain.at(-1)!, next = (memo.heirs ? memo.heirs.get(at) : heirOf(stateDir, at)) ?? handedTo(at) ?? adopter(at);
		if (!next || chain.includes(next)) break;
		chain.push(next);
	}
	return chain;
}
/** The session file of a main, by its role record or its close-out. */
export const sessionFile = (stateDir: string, session: string) => readRecords(stateDir).find((r) => idOfFile(r.record.file) === session)?.record.file ?? closeoutOf(stateDir, session)?.record.main.file;
/** The posting sessions and their successors, computed once per distinct poster in a pool look. */
export function posterLineages(state: string, items: readonly { posted: { by: string } }[]): Map<string, string[]> {
	const memo = {}, result = new Map<string, string[]>();
	for (const { posted: { by } } of items) if (by.startsWith("session:") && !result.has(by)) result.set(by, lineageOf(state, by.slice(8), memo));
	return result;
}
/** Whether `session` holds what `holder` claimed: it is the head of the holder's lineage (the holder itself when it never handed over). */
export const holdsFor = (stateDir: string, holder: string, session: string) => lineageHead(stateDir, holder) === session; // only the head: a holder that handed over holds nothing (review F004)
/** A main that handed over and now closes on purpose (its role record, and with it `handedOver.to`, goes): its claims move to its successor's lineage head under each item's lock, so the successor keeps them (review F001). */
export function handOnClaims(stateDir: string, from: string, to: string, now: number): void {
	const head = lineageHead(stateDir, to);
	handOnTickets(stateDir, holder => lineageOf(stateDir, holder).includes(from), head);
	// Every claim whose lineage passes through the closing main, an earlier rotation's or adopt's included (review R2-F001); one item that fails is left to the server's look, and the rest still move (R2-F004).
	for (const { key } of readPools(stateDir)) for (const it of readItems(stateDir, key)) if (it.state === "claimed" && it.claim && lineageOf(stateDir, it.claim.by).includes(from)) {
		try { handItem(stateDir, key, it.id, it.claim.n, head, now); } catch { /* busy: the server's look reads the lineage while the record lasts */ }
	}
}
