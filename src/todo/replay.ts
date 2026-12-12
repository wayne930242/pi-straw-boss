import { deltaFields, moveId } from "./fields.ts";

// The pi-todo-ledger journal. Callers supply one branch, newest first; a checkpoint ends the search.
// A delta names the preceding valid ledger entry, not necessarily its immediate pi parent.
export const TODO_V1 = "todo/v1", TODO_DELTA = "todo/delta-v1";
const MAX_DELTAS = 31; // Storage v2: count only accepted deltas, reset only on a valid checkpoint.
type Json = Record<string, unknown>;
interface Task extends Json { id: number; subject: string; status: string }
export interface Snapshot extends Json { v: 1; tasks: Task[]; nextId: number }
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const STATUSES = new Set(["pending", "in_progress", "completed", "deleted"]);
const id = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1;
const opt = (v: unknown, ok: (v: unknown) => boolean) => v === undefined || ok(v);
const str = (v: unknown) => typeof v === "string";
const name = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const evidence = (e: unknown) => isObject(e) && typeof e.command === "string" && e.command.length > 0 && opt(e.sha, str) && (e.result === "pass" || e.result === "fail") && typeof e.at === "string";
/** A task as `$defs/task` defines it; properties it does not name are allowed (later v1 releases may add optional ones). */
const task = (t: unknown): t is Task => isObject(t) && id(t.id) && typeof t.subject === "string" && STATUSES.has(t.status as string)
	&& opt(t.description, str) && opt(t.activeForm, str) && opt(t.owner, str) && opt(t.metadata, isObject)
	&& opt(t.blockedBy, (b) => Array.isArray(b) && b.every(id))
	&& opt(t.points, (p) => typeof p === "number" && Number.isFinite(p) && p >= 0 && p <= 10)
	&& opt(t.anchor, (a) => typeof a === "string" && a.length > 0)
	&& opt(t.evidence, (e) => Array.isArray(e) && e.every(evidence));
/** Whether `data` is a `todo/v1` snapshot (the schema's root): `v` 1, every task valid, and `nextId` an integer of at least 1. */
export const isSnapshotV1 = (data: unknown): data is Snapshot => isObject(data) && data.v === 1 && Array.isArray(data.tasks) && data.tasks.every(task) && id(data.nextId);
/** Only a checkpoint stands on its own. Use ledgerOfBranch or ledgerScan for a list. */
export const v1Of = (entry: unknown): Snapshot | undefined => isObject(entry) && entry.type === "custom" && entry.customType === TODO_V1 && isSnapshotV1(entry.data) ? entry.data : undefined;

export interface LedgerState { snapshot: Snapshot; id?: string; depth: number }
function apply(previous: LedgerState, entry: Json): LedgerState | undefined {
	if (!name(previous.id) || !name(entry.id) || entry.id === previous.id || !isObject(entry.data)) return;
	const { base, changes, v, nextId, sessionId, receivedMoves, parent } = entry.data;
	if (base !== previous.id || v !== 1 || !id(nextId) || !name(sessionId) || !Array.isArray(changes)) return;
	if (!opt(receivedMoves, x => Array.isArray(x) && x.every(moveId) && new Set(x).size === x.length)
		|| !opt(parent, x => isObject(x) && name(x.session) && name(x.item))) return;

	// A checkpoint may predate optional fields. Validate those once on its first delta, then only on changed rows.
	const changed = new Map<number, Task>();
	for (const row of changes) {
		if (!task(row) || changed.has(row.id) || (previous.depth > 0 && !deltaFields(row))) return;
		changed.set(row.id, row);
	}
	const before = previous.snapshot.tasks;
	if (!previous.depth && new Set(before.map(row => row.id)).size !== before.length) return; // ambiguous checkpoint
	const tasks = before.map(row => {
		const replacement = changed.get(row.id);
		if (!replacement) return row;
		changed.delete(row.id);
		return replacement;
	});
	for (const row of changed.values()) tasks.push(row);
	if (tasks.some(row => row.id >= nextId || (!previous.depth && !deltaFields(row)))) return;
	const snapshot: Snapshot = { v, nextId, sessionId, tasks, ...(parent !== undefined && { parent }), ...(receivedMoves !== undefined && { receivedMoves }) };
	return { id: entry.id, depth: previous.depth + 1, snapshot };
}

/** Read backwards to a valid checkpoint (or a cached prefix), then apply the intervening deltas forwards.
 * An invalid entry neither changes the list nor supplies a base. Only the pool needs earlier copies within a run. */
export class LedgerTail {
	private checkpoint?: LedgerState;
	private readonly pending: Json[] = [];
	collect(entry: unknown): boolean {
		if (!isObject(entry) || entry.type !== "custom") return false;
		if (entry.customType === TODO_DELTA) this.pending.push(entry);
		else {
			const snapshot = v1Of(entry);
			if (snapshot) this.checkpoint = { snapshot, depth: 0, id: name(entry.id) ? entry.id : undefined };
		}
		return !!this.checkpoint;
	}
	finish(prefix?: LedgerState, visit?: (snapshot: Snapshot) => void): LedgerState | undefined {
		let state = this.checkpoint ?? prefix;
		if (!state) return;
		visit?.(state.snapshot);
		for (let i = this.pending.length - 1; i >= 0 && state.depth < MAX_DELTAS; i--) {
			const next = apply(state, this.pending[i]!);
			if (next) { state = next; visit?.(next.snapshot); }
		}
		return state;
	}
}

function read(entries: readonly unknown[], from = 0, prefix?: LedgerState) {
	const tail = new LedgerTail();
	for (let i = entries.length - 1; i >= from; i--) if (tail.collect(entries[i])) break;
	return tail.finish(prefix);
}
export const ledgerOfBranch = (entries: readonly unknown[]) => read(entries)?.snapshot;
/** As in branchscan.ts, pi reuses entry objects: the previous leaf in place proves the whole prefix. */
export function ledgerScan() {
	let length = 0, leaf: unknown, state: LedgerState | undefined;
	return (entries: readonly unknown[]) => {
		const grew = length > 0 && entries.length >= length && entries[length - 1] === leaf;
		state = grew ? read(entries, length, state) : read(entries);
		[length, leaf] = [entries.length, entries.at(-1)];
		return state?.snapshot;
	};
}
