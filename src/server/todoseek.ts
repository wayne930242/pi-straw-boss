import { statSync } from 'node:fs';
import { listCloseouts } from '../closeout.ts';
import { fileId, LIST_BYTES } from '../peertargets.ts';
import { lineageOf } from '../pool/lineage.ts';
import type { GraphCap } from '../pool/waitcircle.ts';
import { readWaitIndex, type WaitIndex, waitIndexer } from '../pool/waitindex.ts';
import { poolMark } from '../pool/waits.ts';
import { parkedRoles, readRecords } from '../roles.ts';
import { putAway } from '../waitparking.ts';
import { ridingLinks } from '../todo/handed.ts';
import { type Back, readBack, readBackApart } from '../todo/readback.ts';
import type { Snapshot } from '../todo/replay.ts';
import { diskFate } from './carfate.ts';
import { backWord } from './carplace.ts';

// What became of a todo that no live main's capacity file knows (docs/specs/2026-12-29-wait-links.md): the lists themselves say, in the session files of every main this computer has a record of. A main that completed a todo and quit,
// one that handed over (its finished todos stay behind), and one with more than 64 closures all leave it there. All lists read in under a second (140 of them, 2026-12-29); each is read again only once its file changed.

interface Row { status: 'completed' | 'deleted' | 'open' | 'moved'; uid?: string; subject?: string; rides?: string[]; /** The pool item it was the copy of. */ item?: string; /** Where a move sent it. */ to?: string }
interface List { session: string; file: string; rows?: Map<string, Row>; /** Emptied by `todo clear`. */ cleared?: boolean }
export interface Sought {
	state: 'completed' | 'deleted' | 'open' | 'back' | 'moved';
	/** Whose list says so. */ session: string; detail?: string;
	/** Open on the list of a main that is closed: nobody works on it. */ left?: true;
	/** With `left`, when that main closed, where a record says it: its list last said so then. */ closed?: number;
	/** Open on the list of a main sb put away, which last said so then: what it knew of the todo's cars is in it. */ paused?: number;
	/** Deleted while it was open, as an earlier state of its list says. */ undone?: true;
	/** The pool item that a deleted todo, or an open one of a paused main, was the copy of: deleting the copy gives the item back. */ item?: string;
	/** Moved there, and no list has it since. */ to?: string;
}
/** No answer: `none` when every list was read and none holds it, `unread` when one did not read, which proves nothing. */
export type Seek = (ref: string) => Promise<Sought | 'none' | 'unread'>;

type Task = { id: number; uid?: string; subject?: unknown; status: string; moved?: { to?: unknown } };
function rowOf(t: Task): Row {
	const rides = ridingLinks(t), item = poolMark(t)?.item;
	return { status: t.moved ? 'moved' : t.status === 'completed' || t.status === 'deleted' ? t.status : 'open', ...(t.uid && { uid: t.uid }), ...(typeof t.subject === 'string' && { subject: t.subject.slice(0, 200) }), ...(rides.length && { rides }), ...(item && { item }), ...(typeof t.moved?.to === 'string' && { to: t.moved.to }) };
}
interface Kept { key: string; size: number; rows?: Map<string, Row>; index?: WaitIndex; cleared?: boolean; /** The state before the deletion, by uid, for those asked for. */ before: Map<string, Promise<Row | undefined>> }
const lists = new Map<string, Kept>();
/** What is kept of a file while it stays as it is, and the way to keep what was read of it now. A session that never had a list has no rows; one whose list is broken or out of reach did not read, which is no "it is not there". */
function kept(file: string): Kept | 'gone' | ((read: Back<Snapshot>) => Kept) {
	const st = statSync(file, { throwIfNoEntry: false });
	if (!st) return 'gone';
	if (!st.isFile()) throw new Error('No session file');
	const key = `${st.size}:${st.mtimeMs}`, had = lists.get(file);
	if (had?.key === key) return had;
	return ({ found, whole }) => {
		const tasks = found?.tasks as Task[] | undefined, rows = new Map<string, Row>();
		for (const t of tasks ?? []) {
			const row = rowOf(t);
			rows.set(`#${t.id}`, row);
			if (t.uid) rows.set(t.uid, row);
		}
		// A deletion is final, so a file that only grew says the same of it as before.
		const before = new Map(had && st.size >= had.size ? [...had.before].filter(([uid]) => rows.get(uid)?.status === 'deleted') : []);
		const now: Kept = { key, size: st.size, before, ...((tasks || whole) && { rows }), ...(tasks && { index: waitIndexer()({ tasks }, 0), cleared: !tasks.length }) };
		lists.set(file, now);
		return now;
	};
}
const newest = (s: Snapshot) => s;
function load(file: string) { const k = kept(file); return typeof k === 'function' ? k(readBack(file, newest, LIST_BYTES)) : k; }
/** The same for the server, which answers others while it reads. */
async function loadApart(file: string) { const k = kept(file); return typeof k === 'function' ? k(await readBackApart(file, newest, LIST_BYTES)) : k; }
/** A deleted todo as its list had it last. A list is cleared once its work is done, and its last state says only `deleted`, or nothing after `todo clear`; one that was opened again before it was deleted is not done. Throws when the file does not read. */
function beforeDeletion(file: string, uid: string): Promise<Row | undefined> {
	const before = lists.get(file)?.before;
	let row = before?.get(uid);
	if (!row) {
		row = readBackApart(file, (s) => ((t) => (t && t.status !== 'deleted' ? rowOf(t) : undefined))((s.tasks as Task[]).find((t) => t.uid === uid))).then((r) => r.found);
		before?.set(uid, row);
		row.catch(() => before?.delete(uid)); // asked again at the next reading
	}
	return row;
}

/** The open todos and waits of the mains sb put away, as their capacity file would have them (docs/specs/2026-12-26-wait-parking.md). They are closed and their waits stand. When each wait was set comes from the park record; one written before sb 0.203 does not say. */
export function parkedLists(stateDir: string): GraphCap[] {
	return parkedRoles(stateDir).flatMap((r) => {
		let k: ReturnType<typeof load>;
		try { k = load(r.file); } catch { return []; }
		if (k === 'gone' || !k.index) return [];
		const set = new Map(readWaitIndex({ waits: r.park.waits }).waits?.map((w) => [`${w.id}:${w.uid ?? ''}`, w.since]));
		const waits = k.index.waits?.map(({ since: _, ...w }) => ((since) => ({ ...w, ...(since && { since }) }))(set.get(`${w.id}:${w.uid ?? ''}`)));
		return [{ v: 1 as const, session: fileId(r.file), updated: r.ended.at, open: 0, doing: [], ready: [], parked: true as const, ...k.index, ...(waits && { waits }) }];
	});
}
/** The subject of a todo on the list of a main sb put away, and whose it is: its capacity file, which names those of a live main, is gone. `ref`: a uid, or `<session>#<number>`. */
export function parkedTodo(stateDir: string, ref: string): { subject: string; main: string } | undefined {
	const [s, n] = ref.split('#');
	for (const r of parkedRoles(stateDir)) if (!n || r.park.session.startsWith(s!)) {
		const subject = rowsOf(r.file)?.rows?.get(n ? `#${n}` : ref)?.subject;
		if (subject) return { subject, main: r.park.name };
	}
}
/** The todo of a list that waits on this link, by its subject. */
export function waitsOnLink(file: string, link: string): string | undefined {
	const k = rowsOf(file), w = k?.index?.waits?.find((x) => x.links.includes(link));
	return w && k!.rows?.get(`#${w.id}`)?.subject;
}
/** What a list says now; nothing of one that does not read. */
function rowsOf(file: string) { try { const k = load(file); return k === 'gone' ? undefined : k; } catch { return undefined; } }
/** The same for the server: each file is read apart first, and then only looked up. */
export async function parkedListsApart(stateDir: string): Promise<GraphCap[]> {
	for (const r of parkedRoles(stateDir)) await loadApart(r.file).catch(() => undefined);
	return parkedLists(stateDir);
}

/** `alive`: the sessions whose own files answer, or will. One look's answers are kept by its caller. */
export function todoSeeker(stateDir: string, alive: (session: string) => boolean): Seek {
	let all: Promise<{ lists: List[]; unread: boolean; parked: Map<string, number>; closed: Map<string, number>; chain(id: string): string[] }> | undefined;
	const readAll = async () => {
		const records = readRecords(stateDir), closeouts = listCloseouts(stateDir), found: List[] = [], parked = new Map<string, number>(), closed = new Map(closeouts.flatMap(({ record: c }) => (c.main.file ? [[fileId(c.main.file), c.at] as const] : [])));
		const files = new Set([...records.flatMap(({ record: r }) => (r.role === 'main' ? [r.file] : [])), ...closeouts.flatMap((c) => c.record.main.file ?? [])]);
		for (const { record: r } of records) { const p = putAway(r); if (p) parked.set(fileId(r.file), p.park.byBoss?.since ?? p.ended.at); else if (r.ended) closed.set(fileId(r.file), r.ended.at); }
		let unread = false;
		for (const file of files) {
			await new Promise<void>((go) => setImmediate(go)); // the server answers others between two files
			const k = await loadApart(file).catch(() => undefined); // did not read
			if (k === 'gone') continue;
			if (!k?.rows) unread = true;
			found.push({ session: fileId(file), file, ...(k?.rows && { rows: k.rows, cleared: k.cleared }) });
		}
		for (const file of lists.keys()) if (!files.has(file)) lists.delete(file);
		return { lists: found, unread, parked, closed, chain: (id: string) => lineageOf(stateDir, id, { records, closeouts }) };
	};
	const seek: Seek = async (ref) => {
		const { lists: every, unread, parked, closed, chain } = await (all ??= readAll()), [prefix, number] = ref.split('#');
		type Hit = { session: string; row: Row; undone?: true };
		const find = async (from: List[], id: string) => {
			const out: Hit[] = [];
			for (const l of from) {
				const row = l.rows?.get(id), was = row?.status === 'deleted' && row.uid ? await beforeDeletion(l.file, row.uid) : undefined;
				if (row) out.push({ session: l.session, row: was?.status === 'completed' ? was : row, ...(was?.status === 'open' && { undone: true as const }) });
			}
			// `todo clear` leaves no row at all.
			if (!out.length && !id.startsWith('#')) for (const l of from) if (l.cleared) {
				const was = await beforeDeletion(l.file, id);
				if (was) out.push({ session: l.session, row: was.status === 'open' ? { ...was, status: 'deleted' } : was, ...(was.status === 'open' && { undone: true as const }) });
			}
			return out;
		};
		let hits: Hit[];
		if (number) {
			const own = await find(every.filter((l) => l.session.startsWith(prefix!)), `#${number}`);
			if (own.length !== 1) return unread ? 'unread' : 'none';
			const uid = own[0]!.row.uid;
			hits = uid ? await find(every, uid) : own;
		} else hits = await find(every, ref);
		// A finished copy settles it: an older list keeps the todo as it was when the work moved on.
		const open = hits.filter((h) => h.row.status === 'open'), held = open.find((h) => alive(h.session) || parked.has(h.session));
		const reopened = (from: string) => held !== undefined && held.session !== from && chain(from).includes(held.session);
		const done = hits.filter((h) => h.row.status === 'completed' && !reopened(h.session)).sort((a, b) => Number(!!a.row.rides) - Number(!!b.row.rides));
		for (const { session, row } of done) {
			if (!row.rides) return { state: 'completed', session };
			const fates = row.rides.map((l) => diskFate(stateDir, l)), back = fates.find((f) => f?.is === 'back');
			if (fates.every((f) => f?.is === 'landed')) return { state: 'completed', session };
			return back ? { state: 'back', session, detail: backWord(back) } : { state: 'open', session };
		}
		if (held) return { state: 'open', session: held.session, ...(!alive(held.session) && { paused: parked.get(held.session), ...(held.row.item && { item: held.row.item }) }) };
		const erased = hits.filter((h) => h.row.status === 'deleted'), gone = erased.find((h) => number && h.session.startsWith(prefix!)) ?? erased[0];
		if (gone) return { state: 'deleted', session: gone.session, ...(gone.undone && { undone: true as const }), ...(gone.row.item && { item: gone.row.item }) };
		if (open.length) return ((last) => ({ state: 'open' as const, session: last.session, left: true as const, closed: closed.get(last.session) }))(open.find((h) => chain(h.session).length === 1) ?? open.at(-1)!);
		const away = hits.find((h) => h.row.status === 'moved');
		if (away) return { state: 'moved', session: away.session, ...(away.row.to && { to: away.row.to }) };
		return unread ? 'unread' : 'none';
	};
	return (ref) => seek(ref).catch(() => 'unread' as const); // a file that stopped reading proves nothing
}
