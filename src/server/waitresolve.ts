import { releaseReached } from '../pool/releases.ts';
import { constants } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { MainCap } from '../capacity.ts';
import type { Item } from '../pool/rule.ts';
import { poolLinks } from '../pool/store.ts';
import type { LinkState } from '@weihung1017/work-store/rules';
import { endOf as trainEnd, MAX_BOARD_BYTES, MAX_END_BYTES, trainboardDir, validateBoard, validateEnd, type Board, type BoardEnd } from '../train/board.ts';
import { endOf, type CarFile } from '../train/cars.ts';
import { isName } from '../train/spec.ts';

type State = 'open' | 'landed' | 'dropped' | 'returned' | 'ambiguous';
interface Fact { state: State; detail?: string; unknown?: true }
const OPEN: Fact = { state: 'open' }, LANDED: Fact = { state: 'landed' };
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
const clean = (v: unknown) => String(v ?? '').replace(/[\p{C}\p{Z}]+/gu, ' ').trim().slice(0, 120);
export function waitResolver(stateDir: string, caps: readonly MainCap[], items: readonly Item[], cars: readonly CarFile[]) {
	const root = trainboardDir(stateDir); let projects: Promise<string[]> | undefined;
	const train = async (code: string): Promise<Fact> => {
		const found = new Map<string, boolean>();
		for (const c of cars) { const e = endOf(c); if ((e?.carrier ?? c.states.find(s => s.state === 'received')?.train) === code) found.set(c.project, !!found.get(c.project) || e?.state === 'landed'); }
		const dirs = await (projects ??= readdir(root, { withFileTypes: true }).then(all => all.filter(d => d.isDirectory() && isName(d.name)).map(d => d.name), () => []));
		for (const project of dirs) {
			const dir = join(root, project, code), raw = await json(join(dir, 'board.json'), MAX_BOARD_BYTES), end = await json(join(dir, 'end.json'), MAX_END_BYTES);
			const b = raw && !validateBoard(raw).length ? raw as Board : undefined, e = end && !validateEnd(end).length ? end as BoardEnd : undefined;
			if (raw && (!b || b.project !== project || b.code !== code)) continue;
			if (b || e) found.set(project, !!found.get(project) || !!(b ? trainEnd(b, e) : e));
		}
		if (found.size > 1) return ambiguous('more than one project uses this train code; use car:<sha> for the car you need');
		return !found.size ? { state: 'open', unknown: true } : [...found.values()][0] ? LANDED : OPEN;
	};
	let store: ((token: string) => LinkState | undefined) | undefined;
	const fromStore = (link: string): Fact => { const s = (store ??= poolLinks(stateDir))(link); return s === 'landed' ? LANDED : s === 'dropped' ? { state: 'dropped' } : OPEN; };
	return async (link: string): Promise<Fact> => {
		const i = link.indexOf(':'), ref = link.slice(i + 1);
		switch (link.slice(0, i)) {
			case 'car': {
				const matches = cars.filter(c => c.car.head.startsWith(ref));
				if (matches.length > 1) return ambiguous(new Set(matches.map(c => c.car.head)).size === matches.length ? 'use a longer unique car SHA' : 'the same head names more than one car; use a unique train:<code> or todo:<uid>');
				const c = matches[0], e = c && endOf(c);
				if (!c) return { state: 'open', unknown: true };
				if (!e || e.state === 'received') return OPEN;
				return { state: e.state, detail: ` (${clean(c.app)}, ${clean(c.car.tickets.join(', '))}): ${e.state}${e.state === 'landed' ? ` in ${clean(e.version)} at ${clean(e.commit).slice(0, 12)}` : `: ${clean(e.reason)}`}` };
			}
			case 'train': return train(ref);
			case 'item': { const it = items.find(t => t.id === ref); return it?.state === 'done' ? LANDED : it?.state === 'dropped' ? { state: 'dropped' } : it ? OPEN : fromStore(link); } // a swept item by its tomb (RV-F002)
			case 'todo': {
				if (ref.startsWith('t_')) return caps.some(c => c.closed?.some(t => t.uid === ref)) ? LANDED : OPEN;
				const [s, id] = ref.split('#'), matches = caps.filter(c => c.session.slice(0, 8) === s);
				if (matches.length > 1) return ambiguous('more than one session has this prefix; use todo:<uid>');
				return matches[0]?.closed?.some(t => t.id === Number(id)) ? LANDED : OPEN;
			}
			case 'release': return await releaseReached(stateDir,link) ? LANDED : OPEN;
			// Only a record bound to the ticket (its `remote`, phase 4) or its tomb reaches it; an item that merely carries the ticket does not (RV-F010). Otherwise the tracker seam's.
			case 'ticket': return fromStore(link);
			default: return OPEN; // ticket closure is supplied by the tracker seam
		}
	};
}
