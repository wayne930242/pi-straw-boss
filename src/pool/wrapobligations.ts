import { CARRY_MS, readCarry } from "../carry.ts";
import { importedFrom, listCloseouts } from "../closeout.ts";
import { forksDir, readForks, runningChildren } from "../fork.ts";
import { owedOf } from "../owed.ts";
import type { Kit } from "../state.ts";
import { snapshotOfBranch } from "../todo.ts";
import { ridingLinks } from "../todo/handed.ts";
import { pendingOffer } from "./dispatch.ts";
import { lineageOf } from "./lineage.ts";
import { readItems, readPools } from "./store.ts";
import { heldTickets } from "./tickets.ts";
import { poolMark } from "./waits.ts";

const ledgerRows = (snapshot: unknown): unknown[] => { const tasks = (snapshot as { tasks?: unknown } | undefined)?.tasks; return Array.isArray(tasks) ? tasks : []; };
/** These duties can exist before a todo is imported or after it disappears. Never infer ownership
 * from a board projection, an owner label, or the wording of a wait. */
export function checkObligations({ s, guiDir, me, cfg }: Kit, session: string, parking = false) {
	const branch = s.branch(), now = cfg.now(), main = me();
	if (s.saved.successor || s.saved.handoverFrom || s.rotating) throw new Error("Resolve the existing main handoff first");
	if (runningChildren()?.length) throw new Error("A subagent still runs");
	if (owedOf(branch, main, now).length) throw new Error("You owe a reply on this branch; answer it first");
	const carry = readCarry(guiDir, main);
	if (carry && now - carry.at <= CARRY_MS && !importedFrom(branch, { session: carry.from, file: carry.fromFile ?? carry.from })) throw new Error("Import the handoff todos first");
	for (const f of readForks(forksDir(guiDir))) {
		if (f.step !== "imported" && (f.id === main || f.source.id === main)) throw new Error(`Finish the fork handoff to ${f.id} before wrapping`);
	}
	for (const { record } of listCloseouts(guiDir)) {
		if (record.taken?.how === "adopt" && record.taken.by === main && !importedFrom(branch, record.main)) throw new Error("Import the adopted main's handoff first");
	}
	const heads = new Map<string, string>(), memo = {};
	// A claim whose work rides in a train is the train's now: the server ends the item with the car (server/poolwatch.ts).
	const rides = new Set(ledgerRows(snapshotOfBranch(branch)).filter((t) => ridingLinks(t).length).flatMap((t) => poolMark(t)?.item ?? []));
	const mine = (id: string) => {
		if (!heads.has(id)) heads.set(id, lineageOf(guiDir, id, memo).at(-1)!);
		return heads.get(id) === main || heads.get(id) === session;
	};
	for (const { key } of readPools(guiDir)) {
		for (const it of readItems(guiDir, key)) {
			if (!parking && it.state === "claimed" && it.claim && mine(it.claim.by) && !rides.has(it.id)) throw new Error(`Resolve pool claim ${it.id} before wrapping`);
			const offer = it.state === "open" && it.dispatch && pendingOffer(it.dispatch);
			if (offer && mine(offer.to)) throw new Error(`Resolve dispatch ${it.id} before wrapping`);
		}
		if (!parking && heldTickets(guiDir, key, mine)) throw new Error("Resolve the outstanding ticket claim before wrapping");
	}
}
