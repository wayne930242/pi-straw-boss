import { slotOf } from './record.ts';
import { waitFolders } from './boxwaits.ts';
import { readWaits, isOpen, type LinkWait } from './linkwaits.ts';
import { releaseReached, tracksRelease } from '../pool/releases.ts';
import { constants, existsSync } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { capDir, type MainCap, readCaps } from '../capacity.ts';
import type { Item } from '../pool/rule.ts';
import { devicePool, poolLinks } from '../pool/store.ts';
import type { PoolRound } from '../pool/round.ts';
import { projectLinks } from '../pool/waitstore.ts';
import { parseLinks } from '../pool/links.ts';
import type { LinkState } from '@weihung1017/work-store/rules';
import { endOf as trainEnd, MAX_BOARD_BYTES, MAX_END_BYTES, trainboardDir, validateBoard, validateEnd, validateYard, type Board, type BoardEnd, type Yard } from '../train/board.ts';
import { archiveIndex } from '../train/archive.ts';
import { endOf, type CarFile, type StateEntry } from '../train/cars.ts';
import { isName } from '../train/spec.ts';
import type { CarBook } from './carbook.ts';
import { shipFate } from "../ship/fate.ts";
import { carNowhere, diskFate } from './carfate.ts';
import { backWord, endingOf } from './carplace.ts';
import { type Seek, type Sought, todoSeeker } from './todoseek.ts';

type State = 'open' | 'landed' | 'dropped' | 'returned' | 'ambiguous';
export interface Fact { state: State; detail?: string; /** Why nothing here can end it, for a target that is open or that nothing here knows; `sure` when every place that could know was read. */ unmet?: { why: string; sure?: true }; unknown?: true; knownOpen?: true; owners?: string[] }
export type TodoFate = CarBook['todoFate'];
const OPEN: Fact = { state: 'open' }, LANDED: Fact = { state: 'landed' }, DELETED: Fact = { state: 'dropped', detail: ': deleted, not done' };
/** How a link ended, in the one wording every notice of it uses: the end stands in it once. */
export const endText = (link: string, f: Pick<Fact, 'state' | 'detail'>) => `${link}${f.detail ?? `: ${f.state}`}`;
/** Read only regular bounded files, without holding the car setter or the server event loop on a filesystem read. */
async function json(file: string, limit: number) {
	const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => undefined);
	if (!fd) return;
	try {
		const st = await fd.stat(); if (!st.isFile() || st.size > limit) return;
		const b = Buffer.alloc(st.size + 1); let pos = 0;
		while (pos < b.length) { const { bytesRead } = await fd.read(b, pos, b.length - pos, pos); if (!bytesRead) break; pos += bytesRead; }
		if (pos === st.size) return JSON.parse(b.toString('utf8', 0, pos)) as unknown;
	} catch { /* missing, partial or invalid: no proof */ } finally { await fd.close(); }
}
const ambiguous = (fix: string): Fact => ({ state: 'ambiguous', detail: `: ambiguous; ${fix}` });
const dropped = (link: string): Fact => ({ state: 'dropped', detail: link.startsWith('ticket:') ? ': canceled or closed as a duplicate, not done' : ': dropped, not done' });
const clean = (v: unknown) => String(v ?? '').replace(/[\p{C}\p{Z}]+/gu, ' ').trim().slice(0, 120);
const landing = (end: StateEntry) => end.version ? `landed in ${clean(end.version)}` : `landed without a new release (${clean(end.reason)})`;

/** Car progress is deliberately separate from ticket resolution. Only the store can close a ticket. */
export function ticketProgress(cars: readonly CarFile[]) {
	const byTicket = new Map<string, Map<string, { at: number; project: string; detail: string }>>();
	for (const c of cars) {
		const end = endOf(c);
		if (end?.state !== 'landed') continue;
		const detail = `car:${c.car.head.slice(0, 12)} (${clean(c.app)}) ${landing(end)}; the ticket is still open.`;
		const event = { project: c.project, at: Date.parse(end.at), detail };
		for (const ticket of c.car.tickets) {
			const link = `ticket:${ticket}`;
			if (!byTicket.has(link)) byTicket.set(link, new Map());
			byTicket.get(link)!.set(`${c.project}/${c.app}/${c.car.head}`, event);
		}
	}
	return byTicket;
}

export function parkResolver(dir: string, now: number, cars: readonly CarFile[], todoFate?: TodoFate) {
	const caps = readCaps(capDir(join(dir, 'board')), now, true);
	return waitResolver(dir, caps, devicePool(dir) ?? [], cars, undefined, todoFate, todoSeeker(dir, s => caps.some(c => c.session === s)));
}

export function waitResolver(stateDir: string, caps: readonly MainCap[], items: readonly Item[], cars: readonly CarFile[], round?: PoolRound, todoFate?: TodoFate, seek?: Seek) {
	let threads: LinkWait[] | undefined;
	/** One landing makes a train landed, whatever else is said of it. */
	const better = (had: 'open' | 'landed' | 'none' | undefined, now: 'open' | 'landed' | 'none') => (had === 'landed' || now === 'landed' ? 'landed' : had === 'none' || now === 'none' ? 'none' : 'open');
	const root = trainboardDir(stateDir); let projects: Promise<string[]> | undefined;
	const yards = new Map<string, Promise<Yard | undefined>>();
	const train = async (code: string): Promise<Fact> => {
		const found = new Map<string, 'open' | 'landed' | 'none'>(), owners = new Set<string>();
		for (const c of cars) {
			const e = endOf(c), receipt = c.states.find(s => s.state === 'received');
			if ((e?.carrier ?? receipt?.train) !== code) continue;
			found.set(c.project, better(found.get(c.project), e?.state === 'landed' ? 'landed' : 'open'));
			if (receipt?.train === code && receipt.by.role === 'main') owners.add(receipt.by.session);
		}
		const dirs = await (projects ??= readdir(root, { withFileTypes: true }).then(all => all.filter(d => d.isDirectory() && isName(d.name)).map(d => d.name), () => []));
		let unread = false; // a file that is there and does not read says nothing of the train
		for (const project of dirs) {
			// board.writer is the train, not its integrator. A forming train may only have a yard.
			if (!yards.has(project)) yards.set(project, json(join(root, project, 'yard.json'), MAX_BOARD_BYTES).then(v => v && !validateYard(v).length ? v as Yard : undefined));
			const yard = await yards.get(project);
			if (!yard && existsSync(join(root, project, 'yard.json'))) unread = true;
			if (yard?.project === project && yard.trains.some(t => t.code === code && t.status !== 'refused')) {
				owners.add(yard.writer.session);
				if (!found.has(project)) found.set(project, 'open');
			}
			const dir = join(root, project, code), raw = await json(join(dir, 'board.json'), MAX_BOARD_BYTES), end = await json(join(dir, 'end.json'), MAX_END_BYTES);
			const b = raw && !validateBoard(raw).length ? raw as Board : undefined, e = end && !validateEnd(end).length ? end as BoardEnd : undefined;
			if (!b && !e && existsSync(dir)) unread = true;
			if (raw && (!b || b.project !== project || b.code !== code)) continue;
			const done = b ? trainEnd(b, e) : e;
			if (b || e) found.set(project, better(found.get(project), done ? done.outcome : 'open'));
			// A finished train has left the live folder; one line of the archive's index says how it ended.
			const index = b || e ? undefined : archiveIndex(stateDir, project), left = index?.lines.get(code);
			if (index?.problem) unread = true;
			if (left) found.set(project, better(found.get(project), left.outcome === 'landed' ? 'landed' : 'none'));
		}
		if (found.size > 1) return ambiguous('more than one project uses this train code; use car:<sha> for the car you need');
		const how = [...found.values()][0];
		return !how ? { state: 'open', unknown: true, ...(!unread && { unmet: { why: 'no train with this code is on this computer' } }) } : how === 'landed' ? LANDED : how === 'none' ? { state: 'dropped', detail: ': ended and landed nothing' } : { state: 'open', owners: [...owners] };
	};
	let store: ((token: string) => LinkState | undefined) | undefined;
	const fromStore = (link: string): Fact => { const s = (store ??= round?.links() ?? poolLinks(stateDir))(link); return s === 'landed' ? LANDED : s === 'dropped' ? dropped(link) : unheard(link); };
	const recorded = new Set(items.flatMap(it => it.source?.id ? [`ticket:${it.source.id}`] : []));
	/** The store says nothing of an open ticket: its record does. */
	const unheard = (link: string): Fact => link.startsWith('ticket:') && !recorded.has(link) ? { state: 'open', unmet: { why: 'this computer has no record of the ticket, so its end cannot be seen here' } } : link.startsWith('item:') ? { state: 'open', unmet: { why: 'no pool on this computer has it' } } : OPEN;
	const scoped = projectLinks(round?.links);
	// Only a move verified against the source ledger owns its UID. A returned copy can still be in a cap's closed list.
	const moved = new Map<string, Item>();
	// A todo handed over with its cars ends at the landing, when the session that had it may be long gone and its list with it. While that list lives, it says what came back (it opens the todo again).
	const handed = (at: ReturnType<TodoFate>): Fact => {
		const where = at?.where;
		if (where?.is === 'landed') return LANDED;
		if (where?.is === 'rides' || where?.is === 'waits') return {state:'open',knownOpen:true};
		return where?.is === 'back' && !caps.some(c => c.session === at!.holder) ? { state: 'returned', detail: `: ${clean(backWord(where))}` } : OPEN;
	};
	/** A car that has left the car book: its file or the archive says how it ended. */
	const offBook = (ref: string): Fact => {
		const w = (seek ? diskFate : shipFate)(stateDir, `car:${ref}`);
		return w?.is === 'landed' ? { state: 'landed', detail: `: ${landing(endingOf(w))}` } : w?.is === 'back' ? { state: 'returned', detail: `: ${clean(backWord(w))}` } : w ? { state: 'open', owners: [w.slip.from] } : { state: 'open', unknown: true, ...(seek && carNowhere(stateDir, `car:${ref}`) && { unmet: { why: 'no car with this head was ever sent here' } }) };
	};
	const ofItem = (it: Item): Fact => it.state === 'done' ? LANDED : it.state === 'dropped' ? dropped(`item:${it.id}`) : { state: 'open', knownOpen: true };
	const left = (s: Sought): Fact => ({ state: 'open', owners: [s.session], unmet: { why: `it is open on the list of main ${s.session.slice(0, 8)}, which has closed`, sure: true } });
	/** What became of a todo that no live main has open: the cars that carry it, then the pool item it went to or was the copy of, and the lists themselves. A live main's file gives only hints (`gone`: it saw the deletion). Its list
	 * was cleared after the work, or the copy went back to the pool, and only the list and the pool say so. A main sb put away has no such file either, but its list stands: open there, a todo that came back or landed once before is open.
	 * Only a landing since the pause is news to it, and so is the end of the pool item it is the copy of. A main that closed for good with the todo open had it open after an earlier landing, too. Every reader of a `todo:` link asks here. */
	const became = async (ref: string, gone: boolean): Promise<Fact> => {
		const fate = todoFate?.(ref), known = handed(fate), item = moved.get(ref);
		if (known.knownOpen) return known;
		const s = await seek?.(ref);
		const copied = typeof s === 'object' && s.paused !== undefined && s.item ? items.find(it => it.id === s.item) : undefined;
		// A drop writes only its line of history, no `last`.
		if (copied && (copied.state === 'done' || copied.state === 'dropped') && Math.max(copied.last?.at ?? 0, copied.history.findLast(h => h.what === copied.state)?.at ?? 0) > (s as Sought).paused!) return ofItem(copied);
		if (known.state !== 'open') {
			if (typeof s !== 'object') return known;
			if (s.paused !== undefined && (known.state === 'returned' || fate!.where!.at <= s.paused)) return { state: 'open', knownOpen: true, owners: [s.session] };
			return known.state === 'landed' && s.closed !== undefined && fate!.where!.at <= s.closed ? left(s) : known;
		}
		if (s && typeof s === 'object') {
			if (s.state === 'completed') return LANDED;
			if (s.state === 'deleted' && !item) {
				const copyOf = items.find(it => it.id === s.item || it.claim?.uid === ref);
				if (copyOf) return ofItem(copyOf);
				// An ended item leaves the pool after a week, and its tomb says how it ended.
				const swept = s.item && fromStore(`item:${s.item}`);
				return !swept ? DELETED : swept.state === 'open' ? { state: 'open', unknown: true } : swept;
			}
		}
		if (item) return ofItem(item);
		if (gone && !(s && typeof s === 'object')) return s === 'unread' ? { state: 'open', unknown: true } : DELETED;
		if (!s) return known;
		if (s === 'none') return { state: 'open', unknown: true, unmet: { why: 'no todo list on this computer has it', sure: true } };
		if (s === 'unread') return { state: 'open', unknown: true };
		if (s.state === 'moved') return { state: 'open', unknown: true, unmet: { why: `it was moved to ${s.to === 'pool' ? 'the pool' : `main ${clean(s.to).slice(0, 8)}`}, and no list or pool here has it since` } };
		if (s.state === 'back') return { state: 'returned', detail: `: ${clean(s.detail)}` };
		return s.left ? left(s) : { state: 'open', knownOpen: true, owners: [s.session] };
	};
	for (const item of items) if (item.movedUid) moved.set(item.movedUid, item);
	/** A main on an older sb writes a deletion without `gone`, and a pool copy given back closes only its number: the list tells either from a completion. A move reaches the old number whatever the next main does with the todo, so there only that
	 * session's own list counts. */
	const erased = async (ref: string) => { const s = await seek?.(ref); return typeof s === 'object' && s.state === 'deleted' && (s.undone || s.item !== undefined) && (!ref.includes('#') || s.session.startsWith(ref.split('#')[0]!)); };
	return async (link: string, project?: string): Promise<Fact> => {
		// A store record can predate the tool's validator. Never interpret an invalid token as a path.
		const parsed = parseLinks(link);
		if (!parsed || parsed === 'invalid' || /\s/.test(link)) return OPEN;
		const i = link.indexOf(':'), ref = parsed.links[0]!.slice(i + 1);
		if (project && (link.startsWith('item:') || link.startsWith('ticket:'))) {
			const state = scoped(project)(link);
			if (state) return state === 'dropped' ? dropped(link) : { state };
			if (link.startsWith('ticket:') && items.some(it => it.project === project && it.source?.id === ref)) return OPEN;
			return { state: 'open', unknown: true, unmet: { why: `this project has no record of that ${link.slice(0, i)}` } };
		}
		switch (link.slice(0, i)) {
			case 'wait': {
				if (!threads) {
					// Only the primary Herdr slot holds Straw Link, even for a reader on a secondary socket.
					const slot = slotOf(stateDir, {});
					threads = waitFolders(slot).flatMap(ws => readWaits(slot,ws).entries.filter(w => w.dir === 'out' && w.report));
				}
				const matches = threads.filter(w => w.wait?.startsWith(ref));
				if (matches.length > 1) return ambiguous('more than one question has that prefix');
				const w = matches[0];
				if (!w) return {state:'open',unknown:true,unmet:{why:'no question with that link is open or on record here'}};
				if (isOpen(w)) return {state:'open',knownOpen:true};
				return w.state === 'done' || w.state === 'declined' ? {state:'landed',detail:w.state === 'done' ? ': answered' : ': declined'} : {state:'dropped',detail:': withdrawn'};
			}
			case 'car': {
				const matches = cars.filter(c => c.car.head.startsWith(ref));
				if (matches.length > 1) return ambiguous(new Set(matches.map(c => c.car.head)).size === matches.length ? 'use a longer unique car SHA' : 'the same head names more than one car; use a unique train:<code> or todo:<uid>');
				const c = matches[0], e = c && endOf(c);
				if (!c) return offBook(ref);
				if (!e || e.state === 'received') return { state: 'open', owners: [c.coordinator] };
				const outcome = e.state === 'landed' ? `${landing(e)} at ${clean(e.commit).slice(0, 12)}` : `${e.state}: ${clean(e.reason)}`;
				return { state: e.state, detail: ` (${clean(c.app)}, ${clean(c.car.tickets.join(', '))}): ${outcome}` };
			}
			case 'train': return train(ref);
			case 'item': { const it = items.find(t => t.id === ref); return it?.state === 'done' ? LANDED : it?.state === 'dropped' ? dropped(link) : it ? OPEN : fromStore(link); } // a swept item by its tomb (RV-F002)
			case 'todo': {
				if (ref.startsWith('t_')) {
					const item = moved.get(ref);
					if (item && item.state !== 'dropped') return ofItem(item);
					if (caps.some(c => c.waitTodos?.some(t => t.uid === ref))) return {state:'open',knownOpen:true};
					const ends = caps.flatMap(c => c.closed?.filter(t => t.uid === ref) ?? []);
					return ends.some(t => !t.gone) && !(await erased(ref)) ? LANDED : became(ref, ends.length > 0);
				}
				const [s, id] = ref.split('#'), matches = caps.filter(c => c.session.slice(0, 8) === s);
				if (matches.length > 1) return ambiguous('more than one session has this prefix; use todo:<uid>');
				if (matches[0]?.waitTodos?.some(t => t.id === Number(id))) return {state:'open',knownOpen:true};
				const end = matches[0]?.closed?.find(t => t.id === Number(id));
				return end && !end.gone && !(await erased(ref)) ? LANDED : became(ref, !!end);
			}
			case 'release': return await releaseReached(stateDir,link) ? LANDED : await tracksRelease(stateDir,link) ? OPEN : { state: 'open', unmet: { why: 'no release of this app and environment was ever recorded here, and only a recorded one ends the wait' } };
			// Only a record bound to the ticket (its `remote`, phase 4) or its tomb reaches it; an item that merely carries the ticket does not (RV-F010). Otherwise the tracker seam's.
			case 'ticket': return fromStore(link);
			default: return OPEN;
		}
	};
}
