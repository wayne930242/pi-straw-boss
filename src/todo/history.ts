import { type Json, type Todo, todosOf } from "../items.ts";
import { legacyDetails } from "../todo.ts";
import { type LedgerState, LedgerTail, TODO_DELTA, TODO_V1 } from "./replay.ts";

export type TodoHint = "ledger" | "entry" | "result";
/** Index hints only. Never infer a ledger update from a tool result, or its validity from the line prefix. */
export function todoHint(type: string | undefined, role: string | undefined, head: string): TodoHint | undefined {
	if (type === "custom") {
		const kind = head.match(/"customType"\s*:\s*"([^"]+)"/)?.[1];
		if (kind === TODO_V1 || kind === TODO_DELTA) return "ledger";
		if (kind === "rpiv-todo-state") return "entry";
	}
	if (role === "toolResult" && head.includes('"toolName":"todo"')) return "result";
	return undefined;
}

/** One cached ledger per open file, never per entry. The history index gives us only the active path;
 * on an append, read new ledger lines only. Index entries are new objects on reindex, even for reused ids. */
export function historyScan<E extends { todo?: TodoHint; len: number }>() {
	let leaf: E | undefined, length = 0, state: LedgerState | undefined;
	let legacy: { kind: "entry" | "result"; tasks: Todo[] } | undefined;
	return async (path: readonly number[], entries: readonly E[], read: (e: E) => Promise<Json | undefined>): Promise<Todo[] | null> => {
		const grew = length > 0 && path.length >= length && entries[path[length - 1]!] === leaf;
		const tail = new LedgerTail(), fallback: E[] = [], had = new Map<E, Json | undefined>(), first = grew ? length : 0;
		/** Reads this ledger entry with older ones that may be wanted too: one after the other each would wait for a turn of a busy server. Stops adding at 4 MB, for one entry can be tens of MB. */
		const ahead = async (i: number) => {
			const some: E[] = [];
			for (let k = i, n = had.size ? 16 : 4, bytes = 0; k >= first && some.length < n && bytes < 4 << 20; k--) {
				const e = entries[path[k]!]!;
				if (e.todo === "ledger") (some.push(e), (bytes += e.len));
			}
			(await Promise.all(some.map(read))).forEach((d, k) => had.set(some[k]!, d));
		};
		for (let i = path.length - 1; i >= first; i--) {
			const e = entries[path[i]!]!;
			if (e.todo === "ledger") {
				if (!had.has(e)) await ahead(i);
				if (tail.collect(had.get(e))) break;
			} else if (e.todo) fallback.push(e);
		}
		const next = tail.finish(grew ? state : undefined);
		let prior = grew && !next ? legacy : undefined;
		if (!next) for (const kind of ["entry", "result"] as const) {
			for (const e of fallback) {
				if (e.todo !== kind) continue;
				const d = await read(e), tasks = todosOf(kind === "entry" ? d?.data : legacyDetails(d?.message?.details), "history");
				if (tasks) { prior = { kind, tasks }; break; }
			}
			if (prior?.kind === kind) break;
		}
		[state, legacy, length, leaf] = [next, prior, path.length, entries[path[path.length - 1]!]];
		return next ? todosOf(next.snapshot, "history") ?? null : prior?.tasks ?? null;
	};
}
