import { type CapTask, DEFAULT_POINTS, nameKey } from "../capacity.ts";
import { isTier, orderKey, type Tier } from "../priority.ts";
import { isSnapshotV1 } from "../todo/replay.ts";
import { UID } from "../todo/fields.ts";
import type { LaunchTier } from "./tiers.ts";

/** Only committed, complete ledger facts identify a ticket across edits. Tool-result rows and legacy lists are not proofs. */
export function ownLedger(snapshot: unknown, session: string) {
	if (!isSnapshotV1(snapshot) || snapshot.sessionId !== session || snapshot.partial === true) return;
	const ids = new Set<number>(), uids = new Set<string>();
	for (const task of snapshot.tasks) {
		if (ids.has(task.id) || task.id >= snapshot.nextId) return;
		ids.add(task.id);
		if (task.status === "completed" || task.status === "deleted") continue;
		const priority = (task.metadata as { priority?: unknown } | undefined)?.priority;
		if ((priority !== undefined && !isTier(priority)) || typeof task.uid !== "string" || !UID.test(task.uid) || uids.has(task.uid)) return;
		uids.add(task.uid);
	}
	return snapshot;
}

export function launchFacts(snapshot: unknown, tasks: readonly CapTask[], session: string): { launchTiers?: LaunchTier[] } {
	if (!ownLedger(snapshot, session)) return {};
	const { open, tierOf, chain } = launchGraph(tasks);
	return open.length ? { launchTiers: open.map(t => ({ id: t.id, uid: t.uid!, tier: tierOf(t.id), needs: chain(t.id) })) } : {};
}

/** A dependent lends its tier to each unfinished prerequisite, including through todos with no launch. */
export function launchGraph(tasks: readonly CapTask[]) {
	const open = tasks.filter(t => t.status !== "completed"), byId = new Map(open.map(t => [t.id, t])), riding = new Set(tasks.filter(t => t.riding).map(t => t.id));
	const needsOf = (id: number) => (byId.get(id)?.blockedBy ?? []).filter(p => byId.has(p));
	const { ranks } = orderKey(open.map(t => ({ id: String(t.id), queuedAt: 0, ...(t.tier && { tier: t.tier }) })), open.flatMap(t => needsOf(t.id).map(p => [String(t.id), String(p)] as const)));
	const tierOf = (id: number) => ranks.get(String(id))?.tier ?? "normal";
	// A todo handed over has no launch to lend a tier to, but still holds its dependents until it lands.
	const blockers = (id: number) => (byId.get(id)?.blockedBy ?? []).filter(n => n !== id && (byId.has(n) || riding.has(n))).sort((a, b) => a - b);
	/** Up to 50 open prerequisites, transitive. */
	const chain = (id: number) => {
		const needs = new Set<number>(), stack = needsOf(id);
		while (stack.length && needs.size < 50) {
			const n = stack.pop()!;
			if (n !== id && !needs.has(n)) { needs.add(n); stack.push(...needsOf(n)); }
		}
		return [...needs];
	};
	return { open, byId, needsOf, tierOf, blockers, chain };
}

export interface Launch { tier: Tier; points: number; todo?: number; uid?: string; needs: number[]; blockers: number[] }
/** Resolve item before owner. Store up to 50 transitive prerequisites on the ticket; the refusal lists direct blockers. */
export function launchOf(tasks: readonly CapTask[], name: unknown, uid: string | undefined): Launch {
	const { open, tierOf, blockers, chain } = launchGraph(tasks);
	const mine = open.filter(t => typeof name === "string" && t.owner !== undefined && nameKey(t.owner) === nameKey(name));
	const todo = (uid ? open.find(t => t.uid === uid) : undefined) ?? mine.find(t => t.status === "in_progress") ?? mine[0];
	if (!todo) return { tier: "normal", points: DEFAULT_POINTS, needs: [], blockers: [] };
	return { tier: tierOf(todo.id), points: todo.points ?? DEFAULT_POINTS, todo: todo.id, ...(todo.uid && { uid: todo.uid }), needs: chain(todo.id), blockers: blockers(todo.id) };
}
