import { lineageOf } from "../pool/lineage.ts";
import { promotionDue, promotionKey, promotionRecipient } from "../pool/promotion-facts.ts";
import type { Item } from "../pool/rule.ts";
import { storeOf, ticketsOff } from "../pool/store.ts";
import type { poolSent } from "./poolsent.ts";
import type { PoolWatchDeps } from "./poolwatch.ts";

/** The minute look asks a session to act. It never creates tickets. The offer sweep must not discard these receipts. */
export function promotionWatch(d: PoolWatchDeps, journal: ReturnType<typeof poolSent>) {
	const sending = new Set<string>();
	return async (key: string, project: string, items: readonly Item[], now: number, workspace: () => string | undefined) => {
		const bound = !!storeOf(project, 0).info()?.binding, memo = {}, off = ticketsOff(d.stateDir, project);
		for (const it of items) {
			const mark = promotionKey(key, it.id, bound);
			if (it.source || it.state === "done" || it.state === "dropped") {
				delete journal.marks[promotionKey(key, it.id, true)];
				delete journal.marks[promotionKey(key, it.id, false)];
				continue;
			}
			const reason = promotionDue(it, now, bound);
			if (!reason || (off && !it.promotion?.boss) || journal.marks[mark] !== undefined || sending.has(mark)) continue;
			const to = promotionRecipient(it, bound, s => lineageOf(d.stateDir, s, memo).at(-1)!, d.live());
			if (!to && !bound) continue;
			const call = { action: "promote", item: it.id, ...(!to && { project }) };
			const text = bound ? `pool_promote: ${it.id} in ${project} (${reason}). Create its ticket: pool ${JSON.stringify(call)}.`
				: `sb: ${it.id} is 24 hours old. No tracker binding for ${project}: finish, drop, or keep it. It stays in the pool.`;
			sending.add(mark);
			try {
				const sent = await (to ? d.tell(to, text) : d.tellTower(workspace(), text, mark)).catch(() => false);
				if (sent) { journal.marks[mark] = now; await journal.save(); }
			} finally { sending.delete(mark); }
		}
	};
}
