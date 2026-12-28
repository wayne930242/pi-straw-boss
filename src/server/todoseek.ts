import { readFileSync, statSync } from 'node:fs';
import { listCloseouts } from '../closeout.ts';
import { fileId, todoSnapshot } from '../peertargets.ts';
import { lineageOf } from '../pool/lineage.ts';
import { readRecords } from '../roles.ts';
import { ridingLinks } from '../todo/handed.ts';
import { diskFate } from './carfate.ts';
import { backWord } from './carplace.ts';

// What became of a todo that no live main's capacity file knows (docs/specs/2026-12-29-wait-links.md): the lists themselves say, in the session files of every main this computer has a record of. A main that completed a todo and quit,
// one that handed over (its finished todos stay behind), and one with more than 64 closures all leave it there. All lists read in under a second (140 of them, 2026-12-29); each is read again only once its file changed.

interface Row { status: 'completed' | 'deleted' | 'open' | 'moved'; uid?: string; rides?: string[] }
interface List { session: string; rows?: Map<string, Row> }
export interface Sought {
	state: 'completed' | 'deleted' | 'open' | 'back';
	/** Whose list says so. */ session: string; detail?: string;
	/** Open on the list of a main that is closed: nobody works on it. */ left?: true;
}
/** No answer: `none` when every list was read and none holds it, `unread` when one did not read, which proves nothing. */
export type Seek = (ref: string) => Promise<Sought | 'none' | 'unread'>;

/** A session that never had a todo list. One whose list is out of reach or broken did not read, which is no "it is not there". */
function bare(file: string, st: { size: number; isFile(): boolean }): boolean {
	try { return st.isFile() && st.size < 64 << 20 && !readFileSync(file).includes('"customType":"todo/'); } catch { return false; }
}
const lists = new Map<string, { key: string; rows?: Map<string, Row> }>();
function read(file: string): Map<string, Row> | 'gone' | undefined {
	const st = statSync(file, { throwIfNoEntry: false });
	if (!st) return 'gone';
	const key = `${st.size}:${st.mtimeMs}`, had = lists.get(file);
	if (had?.key === key) return had.rows;
	const tasks = todoSnapshot(file)?.tasks as { id: number; uid?: string; status: string; moved?: unknown }[] | undefined, rows = new Map<string, Row>();
	for (const t of tasks ?? []) {
		const rides = ridingLinks(t), row: Row = { status: t.moved ? 'moved' : t.status === 'completed' || t.status === 'deleted' ? t.status : 'open', ...(t.uid && { uid: t.uid }), ...(rides.length && { rides }) };
		rows.set(`#${t.id}`, row);
		if (t.uid) rows.set(t.uid, row);
	}
	const kept = { key, ...((tasks || bare(file, st)) && { rows }) };
	lists.set(file, kept);
	return kept.rows;
}

/** `alive`: the sessions whose own files answer, or will. One look's answers are kept by its caller. */
export function todoSeeker(stateDir: string, alive: (session: string) => boolean): Seek {
	let all: Promise<{ lists: List[]; unread: boolean; parked: Set<string>; chain(id: string): string[] }> | undefined;
	const load = async () => {
		const records = readRecords(stateDir), closeouts = listCloseouts(stateDir), found: List[] = [], parked = new Set<string>();
		const files = new Set([...records.flatMap(({ record: r }) => (r.role === 'main' ? [r.file] : [])), ...closeouts.flatMap((c) => c.record.main.file ?? [])]);
		for (const { record: r } of records) if (r.ended?.reason === 'parked') parked.add(fileId(r.file));
		let unread = false;
		for (const file of files) {
			await new Promise<void>((go) => setImmediate(go)); // the server answers others between two files
			let rows: ReturnType<typeof read>;
			try { rows = read(file); } catch { rows = undefined; }
			if (rows === 'gone') continue;
			if (!rows) unread = true;
			found.push({ session: fileId(file), ...(rows && { rows }) });
		}
		for (const file of lists.keys()) if (!files.has(file)) lists.delete(file);
		return { lists: found, unread, parked, chain: (id: string) => lineageOf(stateDir, id, { records, closeouts }) };
	};
	return async (ref) => {
		const { lists: every, unread, parked, chain } = await (all ??= load()), [prefix, number] = ref.split('#');
		let hits: { session: string; row: Row }[];
		if (number) {
			const own = every.filter((l) => l.session.startsWith(prefix!)).flatMap((l) => ((row) => (row ? [{ session: l.session, row }] : []))(l.rows?.get(`#${number}`)));
			if (own.length !== 1) return unread ? 'unread' : 'none';
			const uid = own[0]!.row.uid;
			hits = uid ? every.flatMap((l) => ((row) => (row ? [{ session: l.session, row }] : []))(l.rows?.get(uid))) : own;
		} else hits = every.flatMap((l) => ((row) => (row ? [{ session: l.session, row }] : []))(l.rows?.get(ref)));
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
		if (held) return { state: 'open', session: held.session };
		const gone = hits.find((h) => h.row.status === 'deleted');
		if (gone) return { state: 'deleted', session: gone.session };
		if (open.length) return ((last) => ({ state: 'open' as const, session: last.session, left: true as const }))(open.find((h) => chain(h.session).length === 1) ?? open.at(-1)!);
		return unread ? 'unread' : 'none';
	};
}
