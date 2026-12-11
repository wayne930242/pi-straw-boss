// The pool store of sb 0.161.0 (src/pool/store.ts at dfb469e8), the part its `postItem` runs, verbatim but for the import paths: what a session still running the old code does to a pool, for
// tests/poolstore-migrate.test.ts (docs/specs/2026-12-11-work-store.md §8, the `items` file).
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { physical } from "../../src/procs/worktree.ts";
import { startOf } from "../../src/startof.ts";
import { repoAt } from "../../src/topic.ts";
import type { Item, PoolTask } from "../../src/pool/rule.ts";
import {timeBlocked} from '../../src/pool/timeblock.ts';
const LOCK_WAIT_MS = 2000;
const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const mint = (prefix: string) => `${prefix}${[...randomBytes(10)].map((b) => B32[b % 32]).join("")}`;
export const newItemId = () => mint("p_"), newUid = () => mint("t_");
const ITEM_ID = /^p_[a-z2-7]{10}$/, KEY = /^[0-9a-f]{16}$/;
export const isItemId = (id: unknown): id is string => typeof id === "string" && ITEM_ID.test(id);

/** The project of a folder (its repository's main checkout, else its own real path) and its pool key, the first 16 hex of the path's sha256. */
export function poolKey(folder: string): { project: string; key: string } {
	const project = repoAt(folder)?.repo ?? physical(folder);
	return { project, key: createHash("sha256").update(project).digest("hex").slice(0, 16) };
}
export const poolsDir = (stateDir: string) => join(stateDir, "pool");
export const poolDir = (stateDir: string, key: string) => { if (!KEY.test(key)) throw new Error(`not a pool key: ${key.slice(0, 20)}`); return join(poolsDir(stateDir), key); };
const itemsDir = (stateDir: string, key: string) => join(poolDir(stateDir, key), "items");
export const movesDir = (stateDir: string, key: string) => join(poolDir(stateDir, key), "moves");
const itemFile = (stateDir: string, key: string, id: string) => { if (!isItemId(id)) throw new Error(`not a pool item id: ${String(id).slice(0, 20)}`); return join(itemsDir(stateDir, key), `${id}.json`); };
export const claimFile = (stateDir: string, key: string, id: string, n: number) => join(movesDir(stateDir, key), `${id}-${n}.json`);

function put(file: string, value: unknown): void {
	mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
	const temp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
	try { writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 }); renameSync(temp, file); } catch (error) { rmSync(temp, { force: true }); throw error; }
}
/** `fn` under the item's lock (review F012), as `withTopicLock` (topic.ts) takes one: a folder made whole with its owner in one rename, taken over only from an owner that exited, never for its age, and
 * released only while it is still this call's. A held lock is retried for LOCK_WAIT_MS with no sleep (the server's and pi's main thread is never parked); past it the call is refused: try again. */
export function withItemLock<T>(stateDir: string, key: string, id: string, fn: () => T): T {
	const lock = `${itemFile(stateDir, key, id).slice(0, -".json".length)}.lock`, token = randomUUID(), until = Date.now() + lockWait.ms, started = startOf(process.pid);
	mkdirSync(itemsDir(stateDir, key), { recursive: true, mode: 0o700 });
	for (;;) {
		const made = `${lock}.${token}.new`;
		mkdirSync(made, { mode: 0o700 });
		writeFileSync(join(made, "owner"), JSON.stringify({ pid: process.pid, token, ...(started ? { started } : {}) }), { mode: 0o600 });
		try { renameSync(made, lock); break; } catch (error) {
			rmSync(made, { recursive: true, force: true });
			if (!["EEXIST", "ENOTEMPTY", "EISDIR", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
		}
		const held = lockOwner(lock);
		if (held && (!alive(held.pid) || reused(held))) { const gone = `${lock}.${token}.gone`; try { renameSync(lock, gone); rmSync(gone, { recursive: true, force: true }); } catch { /* another taker moved it first */ } continue; }
		if (Date.now() >= until) throw new Error(`pool item ${id} stays locked by process ${held?.pid ?? "unknown"}; try again`);
	}
	try { return fn(); } finally { if (lockOwner(lock)?.token === token) rmSync(lock, { recursive: true, force: true }); }
}
/** An owner whose pid now runs another process (a reboot reused it): its start time differs from the recorded one (review R2-F004). */
const reused = (o: { pid: number; started?: string }) => o.started !== undefined && ((now) => now !== undefined && now !== o.started)(startOf(o.pid));
/** How long a held lock is retried, with no sleep; the server's look sets 0 and skips a busy item until the next minute (review R2-F004). */
export const lockWait = { ms: LOCK_WAIT_MS };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };
const lockOwner = (lock: string): { pid: number; token: string; started?: string } | undefined => {
	try { const o = JSON.parse(readFileSync(join(lock, "owner"), "utf8")) as { pid: number; token: string; started?: string }; return Number.isSafeInteger(o.pid) && o.pid > 0 && typeof o.token === "string" ? o : undefined; } catch { return undefined; }
};
export const writeItem = (stateDir: string, key: string, it: Item) => put(itemFile(stateDir, key, it.id), it);
export interface PostInput { until?:number; priorityProof?: Item["priorityProof"]; project: string; task: PoolTask; by: string; name?: string; now: number; kind?: Item["kind"]; every?: number; for?: { session: string; until: number }; after?: string[]; device?: Item["device"] }
/** A new item, open, with a uid minted when its task has none; a standing one is due at once. */
export function postItem(stateDir: string, o: PostInput): Item {
	const { project, key } = poolKey(o.project), id = newItemId();
	put(join(poolDir(stateDir, key), "project.json"), { project, key });
	const kind = o.every !== undefined ? "standing" : (o.kind ?? "once");
	const it: Item = { v: 1, id, project, kind, ...(timeBlocked(o.until,o.now) && {until:o.until}), ...(o.priorityProof ? { priorityProof: o.priorityProof } : {}), task: { ...o.task, uid: o.task.uid ?? newUid() }, posted: { by: o.by, ...(o.name ? { name: o.name } : {}), at: o.now }, ...(o.for ? { for: o.for } : {}), ...(o.after?.length ? { after: o.after } : {}), ...(kind === "standing" ? { every: o.every!, due: o.now } : {}), ...(o.device ? { device: o.device } : {}), state: "open", runs: 0, history: [{ at: o.now, what: "posted", by: o.by }] };
	withItemLock(stateDir, key, id, () => writeItem(stateDir, key, it));
	return it;
}
