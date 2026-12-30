import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { writeJson } from '../capacity.ts';
import { planBatch } from './movewaits.ts';
import type { PostOpts } from './post.ts';
import { everyOf, type Item } from './rule.ts';
import { sideLock } from './side.ts';
import { isItemId, lockWait, newItemId, poolDir, poolKey, poolsDir, postItemOnce, readItem, returnItem, storeBound } from './store.ts';
import { poolMark } from './waits.ts';
import { movePhase, untilOf } from './timeblock.ts';
import { edgeRefusal, moveWaitRefusal } from './waitguard.ts';

type Task = Record<string, unknown>;
interface Move { from: string; moveId: string; tasks: Task[] }
interface Attempt extends PostOpts { file: string; verified: boolean; automatic?: boolean; retry?: string }
type Conditions = Pick<PostOpts, 'until' | 'waitsOn' | 'after' | 'for' | 'forMs' | 'device' | 'every'>;
interface Pending { key: string; project: string; file: string; batch: string; post: Conditions; carried: (number | null)[]; ids?: string[] }
const digest = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const deadline = (x: unknown) => typeof x === 'number' && Number.isSafeInteger(x) && Math.abs(x) <= 8.64e15;
const journal = (state: string) => join(poolsDir(state), 'move-posts');
const latest = (p: Pending) => p.carried.reduce<number>((a, t) => Math.max(a, t ?? -Infinity), p.post.until ?? -Infinity);
function read(file: string) {
	try { return readFileSync(file, 'utf8'); }
	catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

/** The original session keeps retrying until its move posts, possibly by the server in between turns. */
class HeldMove extends Error {
	readonly posted: () => boolean;
	readonly summary: string;
	constructor(hold: Pending, tasks: Task[], posted: () => boolean) {
		const time = new Date(latest(hold)).toISOString();
		super(`sb: earlier move held until ${time}. Retry pool post with the original move or wait until less than 24 hours remain.`);
		this.posted = posted;
		this.summary = `Held pool move ${tasks.map(t => `#${t.id}`).join(', ')} until ${time} (no ticket).`;
	}
}

/** A durable hold belongs in the wrap summary, not the unclaimed-work guard. Other wrap errors still surface. */
export class PendingMoves {
	private readonly files = new Map<string, (() => boolean) | undefined>();
	add(file: string) { if (!this.files.has(file)) this.files.set(file, undefined); }
	delete(file: string) { this.files.delete(file); }
	clear() { this.files.clear(); }
	flush(wrapping: boolean, post: (file: string) => void) {
		const held: string[] = [];
		for (const [file, posted] of this.files) {
			try { if (!posted?.()) post(file); }
			catch (error) {
				if (error instanceof HeldMove) {
					this.files.set(file, error.posted);
					held.push(error.summary);
					continue;
				}
				if (wrapping) throw error;
				if (posted) continue;
			}
			this.files.delete(file);
		}
		return held.join('\n');
	}
}

/** After startup, inspect only outstanding receipts. Never scan fresh moves in the middle of a turn.
 * Return basenames in the ledger's own directory, paired with the expected source and move hash. */
export async function dueMoves(state: string, now: number) {
	const dir = join(journal(state), 'pending'), files = new Map<string, string>();
	for (const name of await readdir(dir).catch(() => [])) {
		if (!/^[0-9a-f]{64}$/.test(name)) continue;
		try {
			const p: Pending = JSON.parse(await readFile(join(dir, name), 'utf8')), until = latest(p);
			if (!p.ids && movePhase(until, now, true) === 'ttt-blocked') continue;
			if (p.file.endsWith('.json') && basename(p.file) === p.file) files.set(p.file, name);
		} catch { /* posted meanwhile, or unreadable: no automatic post */ }
	}
	return files;
}

/** A pending move is local to its original project, even if the sweep later finds a different cwd.
 * Only the source ledger proves a move or an urgent task. This file holds conditions, never proof. */
function pending(file: string, batch: string, size: number): Pending | undefined {
	const text = read(file);
	if (text === undefined) return;
	const p: Pending = JSON.parse(text);
	if (p?.batch !== batch || !isAbsolute(p.project) || poolKey(p.project).key !== p.key) throw new Error('retry the original pool move in its project with the whole batch');
	if (((p.post.until !== undefined || !p.ids) && !deadline(p.post.until)) || !Array.isArray(p.carried) || p.carried.length !== size || !p.carried.every(at => at === null || deadline(at))
		|| (p.ids !== undefined && (!Array.isArray(p.ids) || p.ids.length !== size || !p.ids.every(isItemId) || new Set(p.ids).size !== size))) throw new Error('cannot read the pending pool move');
	return p;
}

/** A retry can correct one condition without dropping the others. A standing post and a device post
 * are mutually exclusive. Once writing has started the entire batch keeps its original conditions. */
function conditions(o: Attempt, previous?: Pending): Conditions {
	if (previous?.ids || (previous && o.automatic)) return previous.post;
	const saved = previous?.post;
	if (o.every) everyOf(o.every);
	return {
		until: o.until ?? saved?.until, waitsOn: o.waitsOn ?? saved?.waitsOn, after: o.after ?? saved?.after,
		for: o.for ?? saved?.for, forMs: o.forMs ?? saved?.forMs,
		device: o.device ?? (o.every ? undefined : saved?.device), every: o.every ?? (o.device ? undefined : saved?.every),
	};
}

/** Serialize the session and the server. Keep the absolute time separately from each todo's own wait,
 * so a correction can replace the former without shortening the latter. Reserve ids before writing
 * the first item: a retry after an interrupted write reuses the same records. */
export function ingestMove(state: string, m: Move, o: Attempt, prepare: (task: Task, after: string[], id: string, post: PostOpts) => Item): Item[] {
	const dir = journal(state), name = digest([m.from, m.moveId]), holds = join(dir, 'pending'), file = join(holds, name);
	const done = join(dir, 'posted'), posted = () => read(join(done, name)) !== undefined;
	return sideLock(holds, name, () => {
		if (o.retry && o.retry !== name) return [];
		if (posted()) { rmSync(file, { force: true }); return []; } // crashed before removing the pending receipt
		const { batch: tasks, after, order } = planBatch(m.tasks);
		const batch = digest(tasks.map((t, i) => [t.id, t.uid, after[i]])), previous = pending(file, batch, tasks.length);
		if (o.retry && !previous) return [];
		const { key, project } = poolKey(o.automatic && previous ? previous.project : o.project);
		if (previous && key !== previous.key) throw new Error('retry this pool move in its original project');
		if (previous && !o.automatic && !o.verified) throw new Error('only the original poster can correct a pending deadline');
		// Older releases marked a move in the pool by moveId alone.
		if (read(join(poolDir(state, key), 'ingested', encodeURIComponent(m.moveId))) !== undefined) return [];
		const post = conditions(o, previous);
		const carried = tasks.map((t, i) => {
			const metadata = t.metadata as Task | undefined, at = untilOf(metadata?.until), saved = previous?.carried[i];
			if (saved == null || (at !== undefined && at >= saved)) return at ?? null;
			tasks[i] = { ...t, metadata: { ...metadata, until: new Date(saved).toISOString() } };
			return saved;
		});
		const attempt = { key, project, file: previous?.file ?? basename(o.file), batch, post, carried };
		const no = moveWaitRefusal(state, project, tasks, o.now, post.until) ?? edgeRefusal(state, key, post.waitsOn ?? []);
		if (no) throw new Error(no);
		const long = movePhase(latest(attempt), o.now, storeBound(project)) === 'ttt-blocked';
		// A legacy hold has no reserved ids. Preserve its automatic recovery window and corrections.
		if (long && previous && !previous.ids) {
			if (o.automatic) throw new HeldMove(previous, tasks, posted);
			post.until = Math.max(previous.post.until!, post.until!);
		}
		if (long && !o.verified) throw new Error('A long move needs the original batch in the posting session ledger. No ticket was created.');
		// A copy of a pool item goes back into its item, never into a second one.
		const marks = tasks.map(poolMark);
		if (marks.some(m => m && m.key !== key)) throw new Error('a claimed pool task goes back to the pool it came from');
		const ids = previous?.ids ?? tasks.map((_, i) => marks[i]?.item ?? newItemId());
		const options = { ...o, ...post, project, aim: o.aim && previous ? project : o.aim };
		const items = tasks.map((task, i) => {
			const it = prepare(task, after[i].map(j => ids[j]), ids[i], options);
			// A named push is one-shot. Even after a crash a blocked move stays on this computer.
			if (it.device && it.device.to !== 'auto' && it.until !== undefined) delete it.device;
			const moved = task.moved as Task | undefined, at = untilOf(moved?.at);
			if (!o.verified && it.until !== undefined) it.promotion = { unverifiedUntil: it.until };
			else if (at !== undefined && at < o.now && it.until === carried[i]) it.promotion = { parkedAt: at };
			return it;
		});
		writeJson(holds, name, { ...attempt, ids });
		for (const i of order) {
			const mark = marks[i], t = tasks[i];
			if (!mark) { items[i] = postItemOnce(state, items[i]).item; continue; }
			const was = (t.moved as Task | undefined)?.status ?? t.status;
			items[i] = returnItem(state, key, mark.item, { n: mark.claim, now: o.now, returner: m.from, why: items[i].history[0]?.why ?? 'given back', copy: { ...t, status: was }, after: after[i].map(j => ids[j]) }) ?? readItem(state, key, mark.item) ?? items[i];
		}
		writeJson(done, name, { at: o.now, key, items: ids });
		rmSync(file, { force: true });
		return items;
	}, o.automatic ? 0 : lockWait.ms);
}
