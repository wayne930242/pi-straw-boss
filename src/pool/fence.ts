import type { Kit } from "../state.ts";
import { CHANGED_EVENT, GUARD_EVENT, type LedgerChange, READY_EVENT } from "../todoledger.ts";
import { holdsFor } from "./lineage.ts";
import { type Item, nextDue, staleText } from "./rule.ts";
import { finishItem, readItem, returnItem, updateItem } from "./store.ts";

// The fence and done (docs/specs/2026-12-02-todo-pool.md §4): the change guard `sb-pool` judges each task of a call that carries `metadata.pool`. An import or an update counts only in the session that holds the
// claim, or the head of its holder's lineage; a delete always passes and, when this session holds the claim, returns the item with this copy; a move (a fork) passes, and once committed hands the claim to the move's
// destination. Completing the task writes the item `done` (a standing one open at its next due). The guard reads one small item file per pool task in the call; a call with none costs nothing.

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export interface PoolMark { key: string; item: string; claim: number }
export const poolMark = (t: unknown): PoolMark | undefined => {
	const p = isObject(t) && isObject(t.metadata) ? t.metadata.pool : undefined;
	return isObject(p) && typeof p.key === "string" && typeof p.item === "string" && typeof p.claim === "number" ? { key: p.key, item: p.item, claim: p.claim } : undefined;
};
/** The newest passing evidence sha of a task. */
const shaOf = (t: Json) => (Array.isArray(t.evidence) ? t.evidence : []).filter((e: Json) => isObject(e) && e.result === "pass" && typeof e.sha === "string").map((e: Json) => e.sha as string).at(-1);

/** Whether the copy of claim `m` may change in `session`: the claim is current and held by it or its lineage, or the claim ended done by it. */
export function current(stateDir: string, it: Item | undefined, m: PoolMark, session: string): boolean {
	if (!it) return true; // purged: nothing to fence
	if (it.state === "claimed" && it.claim?.n === m.claim) return holdsFor(stateDir, it.claim.by, session);
	return (it.claims ?? 0) === m.claim && it.last?.outcome === "done" && it.last.by !== undefined && holdsFor(stateDir, it.last.by, session);
}
const holder = (it: Item) => it.claim?.by.slice(0, 8);

/** `poster`: why this session may not post pool work now (a teammate's turn, a train, a member: spec §3), or none. */
export function registerPoolFence(kit: Kit, poster: () => string | undefined = () => undefined): void {
	const { pi, cfg, guiDir, me } = kit;
	const check = (change: LedgerChange) => {
		// A move to `pool` is a post: refused before anything is tombstoned when this session may not post (review F003).
		if (change.op === "move" && isObject(change.params) && change.params.to === "pool") { const no = poster(); if (no) return `sb: nothing moved to the pool: ${no}`; }
		// A claimed copy goes back through `pool return`: a move would leave its item claimed by "pool" and post it again (review F008).
		if (change.op === "move" && isObject(change.params) && change.params.to === "pool" && Array.isArray(change.params.ids) && (Array.isArray(change.before) ? change.before : []).some((t) => isObject(t) && (change.params.ids as unknown[]).includes(t.id) && poolMark(t))) return "sb: a claimed pool task is not moved to the pool: give it back with `pool return` (or delete its copy).";
		// A clear would drop a claimed copy with no tombstone, leaving its item claimed (review F011).
		if (change.op === "clear" && (Array.isArray(change.before) ? change.before : []).some((t) => isObject(t) && t.status !== "deleted" && t.status !== "completed" && ((m) => m !== undefined && current(guiDir, readItem(guiDir, m.key, m.item), m, change.sessionId || me()))(poolMark(t)))) return "sb: the list holds a claimed pool task: give it back with `pool return` (or delete its copy) before a clear.";
		if (change.op === "move" || change.op === "delete" || change.op === "clear" || !Array.isArray(change.after)) return undefined;
		const was = (Array.isArray(change.before) ? change.before : []).filter(isObject), session = change.sessionId || me(), before = new Map(was.map((t) => [t.id, JSON.stringify(t)]));
		for (const t of change.after) {
			const m = poolMark(t) ?? poolMark(was.find((b) => isObject(t) && b.id === t.id)); // a mark set to null is judged by the one it had (review F013)
			if (!m || !isObject(t) || t.status === "deleted" || before.get(t.id) === JSON.stringify(t)) continue;
			const it = readItem(guiDir, m.key, m.item);
			if (!current(guiDir, it, m, session)) return staleText(it!, holder(it!));
		}
		return undefined;
	};
	const register = () => pi.events?.emit?.(GUARD_EVENT, { v: 1, id: "sb-pool", imports: true, moves: true, check });
	register();
	pi.events?.on(READY_EVENT, (data) => { if (isObject(data) && data.v === 1) register(); });
	// What the committed list says of each claim this session holds: imported, completed, deleted (returned), moved (handed on).
	pi.events?.on(CHANGED_EVENT, (data) => {
		if (!isObject(data) || !Array.isArray(data.tasks) || !me() || (data.sessionId !== undefined && data.sessionId !== me())) return;
		const now = cfg.now();
		for (const t of data.tasks) {
			const m = poolMark(t);
			if (!m || !isObject(t)) continue;
			const it = readItem(guiDir, m.key, m.item);
			if (!it || it.state !== "claimed" || it.claim?.n !== m.claim || !holdsFor(guiDir, it.claim.by, me())) continue;
			try {
				if (t.status === "deleted" && isObject(t.moved) && typeof t.moved.to === "string") {
					const to = t.moved.to;
					updateItem(guiDir, m.key, m.item, m.claim, (x) => ({ ...x, claim: { ...x.claim!, by: to }, history: [...x.history, { at: now, what: "moved", n: m.claim, by: to }].slice(-20) }));
				} else if (t.status === "deleted") returnItem(guiDir, m.key, m.item, { n: m.claim, now, why: "its holder deleted its copy", copy: t, ...(it.kind === "standing" ? { due: nextDue(it, now, "returned") } : {}) });
				else if (t.status === "completed") finishItem(guiDir, m.key, m.item, { n: m.claim, now, ...((sha) => (sha ? { sha } : {}))(shaOf(t)), evidence: t.evidence });
				else if (it.claim.imported === undefined) updateItem(guiDir, m.key, m.item, m.claim, (x) => ({ ...x, claim: { ...x.claim!, imported: now } }));
			} catch { /* the server's lease look reads the journal */ }
		}
	});
}
/** A subagent child posts no pool work (spec §3): its move to `pool` is refused before anything is tombstoned (review R2-F007). Imports and other moves pass. */
export function registerChildPoolGuard(pi: Kit["pi"]): void {
	const check = (change: LedgerChange) => (change.op === "move" && isObject(change.params) && change.params.to === "pool" ? "sb: use pool post with what for new work; a subagent cannot post a todo move" : undefined);
	const register = () => pi.events?.emit?.(GUARD_EVENT, { v: 1, id: "sb-pool", imports: true, moves: true, check });
	register();
	pi.events?.on(READY_EVENT, (data) => { if (isObject(data) && data.v === 1) register(); });
}
