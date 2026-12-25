import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { everyOf, FOR_MS, type Item, type PoolTask } from "./rule.ts";
import { checkTask, withoutProof } from "./task.ts";
import { ingestMove } from './movejournal.ts';
export { dueMoves, PendingMoves } from './movejournal.ts';
import { isItemId, postItem, preparePost, storeBound } from "./store.ts";
import { backWhy } from "./backnote.ts";
import { movePhase, untilOf } from './timeblock.ts';
import { taskTargets } from "../topic.ts";
import { readRecords } from "../roles.ts";
import { idOfFile } from "../stragglerscan.ts";
import { sessionTasks, type TurnProof, urgentRefusal } from "../todoledger.ts";

// Posting to the pool (docs/specs/2026-12-02-todo-pool.md §3): fresh work (sb mints the uid; a `boundBranch` with `start` is refused, only a launch sets one), and work moved from a list with
// `todo {action: "move", to: "pool"}`, each task one item and the batch's `blockedBy` its `after`. A move is posted once: its `moveId` is marked in the pool, so the turn's end, the server's sweep and a `pool post`
// of the same file post nothing twice. No pi imports: the session, the server and the CLI post here.

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
/** `aim`: a folder the poster named (`--project`, the swept main's place) that becomes the task's `metadata.cwd` when the task names no target of its own, so it is offered to the main whose topic covers it (§4). */
export interface PostOpts { waitsOn?: string[]; until?:number; project: string; by: string; name?: string; now: number; every?: string; for?: string; forMs?: number; after?: string[]; device?: Item["device"]; aim?: string }
const aimed = (task: PoolTask, o: PostOpts): PoolTask => (o.aim && !taskTargets(task as Json, o.project).length ? { ...task, metadata: { ...(task.metadata ?? {}), cwd: o.aim } } : task);
const common = (o: PostOpts) => ({ project: o.project, waitsOn: o.waitsOn, until:o.until, by: o.by, ...(o.name ? { name: o.name } : {}), now: o.now, ...(o.device ? { device: o.device } : {}), ...(o.every ? { every: everyOf(o.every) } : {}), ...(o.for ? { for: { session: o.for, until: o.now + (o.forMs ?? FOR_MS) } } : {}) });
/** Fresh work: one item. */
export function postTask(stateDir: string, raw: unknown, o: PostOpts, prove?: TurnProof): Item {
	const task = withoutProof(checkTask(raw)), urgent = task.metadata?.priority === "urgent";
	const priorityProof = urgent ? prove?.(task.metadata?.ticket) : undefined;
	if (urgent && !priorityProof) throw new Error(urgentRefusal);
	if (o.after?.some((id) => !isItemId(id))) throw new Error("after lists pool item ids (p_…)");
	return postItem(stateDir, { ...common(o), priorityProof, task: aimed(task, o), ...(o.after?.length ? { after: o.after } : {}) });
}

/** A ledger move file whose destination is `pool`: its id, source and tasks; throws when it is none. */
export function readPoolMove(file: string): { moveId: string; from: string; tasks: Json[] } {
	let m: unknown;
	try { m = JSON.parse(readFileSync(file, "utf8")); } catch (error) { throw new Error(`the move file cannot be read (${(error as Error).message.slice(0, 120)})`); }
	if (!isObject(m) || m.kind !== "todo/move-v1" || typeof m.moveId !== "string" || typeof m.from !== "string" || !Array.isArray(m.tasks)) throw new Error("that is no todo/move-v1 file");
	if (m.to !== "pool") throw new Error(`that move went to ${JSON.stringify(m.to)}, not to "pool": move the todos with todo {"action":"move","ids":[…],"to":"pool"}`);
	if (!m.tasks.length || !m.tasks.every(isObject) || m.tasks.some(t => typeof t.subject !== 'string')) throw new Error('a move needs todos with subjects');
	return { moveId: m.moveId, from: m.from, tasks: m.tasks };
}
/** A stopped poster has no live branch to inspect: sb's own role record locates its session ledger. */
function ledgerOfPoster(state: string, from: string): Json[] {
	const record = readRecords(state).find(r => idOfFile(r.record.file) === from);
	return record ? sessionTasks(record.record.file, from) : [];
}
/** A ledger task as a pool task: without `id`, `status`, `blockedBy`, `origin` and `moved`; every other field kept, the branch binding with its start too (the ledger judged the move). */
export const poolTaskOf = (t: Json): PoolTask => (({ id: _i, status: _s, blockedBy: _b, origin: _o, moved: _m, ...rest }) => rest as PoolTask)(t);

/** A move to `pool` posts once. `from` must be the poster's session when given. */
export function postMove(stateDir: string, file: string, o: PostOpts & { from?: string; ledger?: () => Json[]; automatic?: boolean; retry?: string }): Item[] {
	const m = readPoolMove(file);
	if (o.from !== undefined && m.from !== o.from) throw new Error("that move is another session's: post your own moves");
	// The move file is an input, not evidence. Check the entire batch before writing its first item. An offline sweep finds the same tombstones through sb's role record.
	const urgent = m.tasks.filter(t => isObject(t.metadata) && t.metadata.priority === "urgent");
	const source = o.ledger?.() ?? (m.tasks.some(t => typeof t.uid === 'string') ? ledgerOfPoster(stateDir, m.from) : []);
	const tombs = new Map(source.filter(t => t.status === "deleted" && isObject(t.moved) && t.moved.to === "pool" && t.moved.from === m.from && t.moved.moveId === m.moveId).map(t => [t.uid, t]));
	const movedUid = (t: Json) => o.by === `session:${m.from}` && typeof t.uid === 'string' && typeof t.id === 'number'
		&& tombs.get(t.uid)?.id === t.id ? t.uid : undefined;
	for (const t of urgent) {
		const was = tombs.get(t.uid);
		if (typeof t.uid !== "string" || !t.uid || was?.id !== t.id || !isObject(was?.metadata) || was.metadata.priority !== "urgent" || was.metadata.ticket !== (t.metadata as Json).ticket) throw new Error("sb: an urgent move to the pool needs the matching urgent todo in the source ledger");
	}
	const verified = o.from === m.from && m.tasks.length === tombs.size && m.tasks.every(movedUid)
		&& new Set(m.tasks.map(t => t.uid)).size === tombs.size;
	// Rebuild the transferable batch as the ledger does. A file cannot change the title, waits or ticket sent to the tracker.
	if (verified) m.tasks = m.tasks.map(t => tombs.get(t.uid)!);
	else if (tombs.size && (m.tasks.some(movedUid) || (storeBound(o.project) && [...tombs.values()].some(t =>
		movePhase(untilOf((t.metadata as Json | undefined)?.until), o.now, true) === 'ttt-blocked')))) {
		throw new Error('Retry the original pool move with the whole batch.');
	}
	// Completed work that came along only so that no edge was cut is no work for the pool: what it blocked may start.
	const was = (t: Json) => (isObject(t.moved) ? t.moved.status : t.status), done = new Set(m.tasks.filter((t) => was(t) === "completed").map((t) => t.id));
	if (done.size && done.size < m.tasks.length) m.tasks = m.tasks.filter((t) => !done.has(t.id)).map((t) => (Array.isArray(t.blockedBy) ? { ...t, blockedBy: t.blockedBy.filter((id) => !done.has(id)) } : t));
	const items = ingestMove(stateDir, m, { ...o, file, verified }, (t, after, id, post) => preparePost({
		...common(post), movedUid: movedUid(t), why: backWhy(stateDir, m.from, t), ...(isObject(t.metadata) && t.metadata.priority === 'urgent' ? { priorityProof: 'ledger' } : {}),
		task: aimed(withoutProof(poolTaskOf(t)), post), after: [...after, ...(post.after ?? [])],
	}, id));
	if (items.length) rmSync(file, { force: true });
	return items;
}

/** The server sweeps all moves on startup, then only due receipts. Both paths require the source's project lookup. */
export function sweepMoves(stateDir: string, ledgerMoves: string, now: number, projectOf: (from: string) => string | undefined, retry?: ReadonlyMap<string, string>): number {
	let names: string[] = [], n = 0;
	try { names = retry ? [...retry.keys()] : readdirSync(ledgerMoves).filter((f) => f.endsWith(".json")); } catch { return 0; }
	for (const name of names) {
		const file = join(ledgerMoves, name);
		let m: ReturnType<typeof readPoolMove>;
		try { m = readPoolMove(file); } catch { continue; }
		const project = projectOf(m.from);
		if (!project) continue;
		try { n += postMove(stateDir, file, { project, by: `session:${m.from}`, now, aim: project, from: m.from, automatic: true, retry: retry?.get(name) }).length; } catch { /* the next sweep tries again */ }
	}
	return n;
}
