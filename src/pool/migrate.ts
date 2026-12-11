import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openStore, StoreBusy, storeDirFor, type Store } from "@weihung1017/work-store";
import type { Remote } from "@weihung1017/work-store/rules";
import { ITEMS_MARKER, markerText, poolDir, poolKey, readPools } from "./store.ts";
import { splitItem, writeSide } from "./side.ts";
import type { Item } from "./rule.ts";

// The move of sb's pool into the work store (docs/specs/2026-12-11-work-store.md §8): once per pool, by the server, under the store lock and each old item's lock. Each item becomes a record (its uid kept, a new
// alias minted) and a sidecar; then `items/` becomes `items.migrated/` and a regular file `items` stands in its place, so an sb still running the old code fails loudly at its next write; `migrated.json` keeps the
// count. A pool with no `items/` folder (migrated, or made by this sb) is left alone, and a uid the store holds already is skipped.

type Json = Record<string, unknown>;
const SOURCES = ["linear", "github", "gitlab", "trello"];
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export interface Migrated { key: string; project: string; moved: number; skipped: number; failed: { id: string; why: string }[]; before: Record<string, number>; after: Record<string, number> }
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const count = (into: Record<string, number>, k: string) => void (into[k] = (into[k] ?? 0) + 1);

/** An old item's lock (`items/<id>.lock`, as an older sb takes it): made whole in one rename, taken over only from an owner whose pid is gone; a live one is busy, and the pool waits for the next look. */
function oldLock<T>(items: string, id: string, fn: () => T): T {
	const lock = join(items, `${id}.lock`), token = randomUUID(), made = `${lock}.${token}.new`;
	for (let tries = 0; ; tries++) {
		mkdirSync(made, { mode: 0o700 });
		writeFileSync(join(made, "owner"), JSON.stringify({ pid: process.pid, token }), { mode: 0o600 });
		try { renameSync(made, lock); break; } catch { rmSync(made, { recursive: true, force: true }); }
		let pid = 0;
		try { pid = Number(JSON.parse(readFileSync(join(lock, "owner"), "utf8")).pid); } catch { /* unreadable: busy */ }
		const gone = pid > 0 && (() => { try { process.kill(pid, 0); return false; } catch (e) { return (e as NodeJS.ErrnoException).code !== "EPERM"; } })();
		if (!gone || tries > 2) throw new StoreBusy(lock, `by an older sb's process ${pid || "unknown"}`);
		try { renameSync(lock, `${lock}.${token}.gone`); rmSync(`${lock}.${token}.gone`, { recursive: true, force: true }); } catch { /* another taker moved it */ }
	}
	try { return fn(); } finally { try { if (JSON.parse(readFileSync(join(lock, "owner"), "utf8")).token === token) rmSync(lock, { recursive: true, force: true }); } catch { /* gone */ } }
}

/** An old item as a record and its sidecar: the item's own split, and a ticket whose source it names bound as `remote` (§8, the table). */
export function migrateItem(it: Item) {
	const out = splitItem(it), task = out.record.ext!.sb!.task as Json, meta = isObject(task.metadata) ? task.metadata : undefined, ticket = out.record.ext!.sb!.ticket, source = meta?.ticketSource;
	if (typeof ticket === "string" && typeof source === "string" && SOURCES.includes(source)) {
		const { ticketSource: _s, ...m } = meta!, { ticket: _t, ...sb } = out.record.ext!.sb!;
		out.record.remote = { source, target: ticket.replace(/[-#]\d+$/, "") || ticket, id: ticket } as Remote;
		out.record.ext!.sb = { ...sb, task: { ...task, metadata: m } };
	}
	return out;
}
/** One old item file read as it was written, or none. */
const readOld = (file: string): Item | undefined => { try { const v = JSON.parse(readFileSync(file, "utf8")); return v?.v === 1 && typeof v.id === "string" && isObject(v.task) ? (v as Item) : undefined; } catch { return undefined; } };

/** Moves the items of `items` into the store, each under its old lock; the store lock is the caller's. `again`: a second pass, whose uids already held are not counted as skipped. */
function moveAll(items: string, store: Store, side: string, project: string, m: Migrated, again = false): void {
	let names: string[] = [];
	try { names = readdirSync(items).filter((n) => /^p_[a-z2-7]{10}\.json$/.test(n)); } catch { return; }
	for (const name of names) {
		const id = name.slice(0, -5);
		try {
			oldLock(items, id, () => {
				const it = readOld(join(items, name));
				if (!it || it.id !== id) return void m.failed.push({ id, why: "unreadable" });
				if (store.get(id, { archived: true })) return void (again || m.skipped++);
				const { record, side: s } = migrateItem({ ...it, project });
				count(m.before, it.state);
				writeSide(side, id, s);
				store.create("pool", record);
				count(m.after, record.local.state);
				m.moved++;
			});
		} catch (error) { if (error instanceof StoreBusy) throw error; m.failed.push({ id, why: (error as Error).message.slice(0, 200) }); }
	}
}
/** Every pool of the state folder that still has `items/`, moved; a pool busy now (its store or an old item locked) is left for the next call. */
export function migratePools(stateDir: string, version: string, o: { waitMs?: number; now?: number } = {}): Migrated[] {
	const out: Migrated[] = [];
	for (const { key, project } of readPools(stateDir)) {
		const folder = poolDir(stateDir, key), items = join(folder, ITEMS_MARKER);
		if (!isDir(items)) continue;
		const at = poolKey(project), side = poolDir(stateDir, at.key), store = openStore(storeDirFor(at.project).dir, { waitMs: o.waitMs ?? 0 });
		const lock = (store as unknown as { withLock<T>(name: string, fn: () => T): T }).withLock.bind(store);
		const m: Migrated = { key, project: at.project, moved: 0, skipped: 0, failed: [], before: {}, after: {} };
		try {
			if (!store.info()) store.init({ root: at.project });
			lock("_store", () => {
				if (side !== folder) (mkdirSync(side, { recursive: true, mode: 0o700 }), writeFileSync(join(side, "project.json"), `${JSON.stringify({ project: at.project, key: at.key })}\n`, { mode: 0o600 }));
				moveAll(items, store, side, at.project, m);
				if (m.failed.length) return;
				// The folder goes aside and the marker takes its place at once; an older sb that made `items/` again meanwhile has its items moved from there too.
				const aside = join(folder, `items.migrated${isDir(join(folder, "items.migrated")) ? `.${o.now ?? Date.now()}` : ""}`);
				renameSync(items, aside);
				for (let tries = 0; ; tries++) {
					try { writeFileSync(items, markerText(`moved by sb ${version}`), { mode: 0o600, flag: "wx" }); break; } catch (error) {
						if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !isDir(items) || tries > 2) throw error;
						moveAll(items, store, side, at.project, m, true);
						renameSync(items, `${aside}.${tries}`);
					}
				}
				moveAll(aside, store, side, at.project, m, true); // what an older sb wrote between the first pass and the rename
				writeFileSync(join(folder, "migrated.json"), `${JSON.stringify({ v: 1, at: new Date(o.now ?? Date.now()).toISOString(), sb: version, moved: m.moved, skipped: m.skipped, before: m.before, after: m.after })}\n`, { mode: 0o600 });
			});
		} catch (error) { if (!(error instanceof StoreBusy)) throw error; continue; }
		out.push(m);
	}
	return out;
}
