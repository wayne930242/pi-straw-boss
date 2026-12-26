import type { MainCap } from "../capacity.ts";
import type { Ticket } from "../capqueue.ts";
import { isTier, type Tier } from "../priority.ts";
import { UID } from "../todo/fields.ts";

const rank = { low: 1, normal: 2, high: 3, urgent: 4 } as const;
export const raise = (tier: Tier, to: Tier | undefined): Tier => to && rank[to] > rank[tier] ? to : tier;
/** `needs`: its open prerequisites now, transitive; a row an older sb wrote has none, and the ticket keeps its own. */
export interface LaunchTier { id: number; uid: string; tier: Tier; needs?: number[] }
export type QueueCap = Pick<MainCap, "session" | "open" | "todos" | "launchTiers"> & Partial<Pick<MainCap, "updated">>;

/** Private capacity facts only. No guesses from the truncated ready list, owner names or a reused number. */
export function readLaunchTiers(raw: Record<string, unknown>) {
	const rows = raw.launchTiers;
	if (!Array.isArray(rows) || !Array.isArray(raw.todos) || !Array.isArray(raw.waitTodos) || rows.length !== raw.open || rows.length !== raw.todos.length || rows.length !== raw.waitTodos.length) return {};
	const ids = new Set<number>(), uids = new Set<string>(), launchTiers: LaunchTier[] = [];
	for (const row of rows) {
		if (!Number.isSafeInteger(row?.id) || row.id < 1 || typeof row.uid !== "string" || !UID.test(row.uid) || !isTier(row.tier) || ids.has(row.id) || uids.has(row.uid)) return {};
		const identity = raw.waitTodos[launchTiers.length];
		if (identity?.id !== row.id || identity.uid !== row.uid) return {};
		ids.add(row.id); uids.add(row.uid);
		const needs = Array.isArray(row.needs) && row.needs.length <= 50 && row.needs.every((n: unknown) => Number.isSafeInteger(n)) ? { needs: row.needs as number[] } : {};
		launchTiers.push({ id: row.id, uid: row.uid, tier: row.tier, ...needs });
	}
	return { launchTiers };
}

/** Read-time overlay only. A grant/expiry write must not freeze a temporary inherited tier, nor may a refresh rewrite a withdrawn or starting ticket. */
export function projectTickets(tickets: readonly Ticket[], caps: readonly QueueCap[], now: number): Ticket[] {
	const wanted = new Set(tickets.flatMap(t => t.uid ? [t.session] : []));
	const index = new Map<string, { updated: number; rows: Map<number, LaunchTier> }>();
	for (const { session, updated, launchTiers, open, todos } of caps) {
		if (!wanted.has(session) || updated === undefined || updated > now || !launchTiers || launchTiers.length !== open || !todos || todos.length !== open) continue;
		const rows = new Map(launchTiers.map(r => [r.id, r]));
		if (rows.size === open && new Set(todos.map(t => t.id)).size === open && todos.every(t => rows.has(t.id))) index.set(session, { updated, rows });
	}
	return tickets.map(t => {
		const facts = index.get(t.session), row = t.todo && facts && facts.updated >= t.queuedAt && facts.rows.get(t.todo);
		if (!row || row.uid !== t.uid) return t;
		const tier = raise(t.tier, row.tier), needs = row.needs ?? t.needs ?? [];
		if (tier === t.tier && String(needs) === String(t.needs ?? [])) return t;
		// A prerequisite the todo lost, or gained, since the launch was queued counts as it is now (2026-12-27: a launch waited 9 hours for a dependency that was gone).
		const { needs: _was, ...rest } = t;
		return { ...rest, tier, ...(needs.length ? { needs } : {}) };
	});
}
