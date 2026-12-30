import { queueAt, timeBlocked } from './timeblock.ts';
import { tierOf } from '../priority.ts';
import { devicePool } from './store.ts';
import { projectLinks } from './waitstore.ts';
import { itemWaits, manualWait, waitStates } from './waits.ts';
import { urgentProven } from './rule.ts';
import { mayRead } from './dispatch.ts';
import { lineageOf } from './lineage.ts';
import { sourceFree } from './bound.ts';

/** The open (and with `all`, claimed) items a reader may see: a dispatched item only by the towers, its offered or holding lineage and its requester's (A1, 「維持現在的範圍」); left out, every item (the boss's own views).
 * A ticket record taken at its source (not `sourceFree`) is listed only with `all` (docs/specs/2026-12-11-work-store.md §13.2). */
export function poolList(dir: string, now: number, all = false, limit = Infinity, reader?: { id?: string; tower?: boolean }) {
	const memo = {}, lineage = (s: string) => lineageOf(dir, s, memo);
	const items = (devicePool(dir) ?? []).filter((i) => !reader || mayRead(i, reader, lineage)), links = projectLinks();
	const open = items.filter(i=>i.state==='open' && (all || sourceFree(i))), claimed = items.filter(i=>i.state==='claimed');
	const rows = [...open, ...(all ? claimed : [])].map(i => ({ i, at: queueAt(i) }))
		.sort((a, b) => Number(urgentProven(b.i)) - Number(urgentProven(a.i)) || a.at - b.at)
		.slice(0, limit).map(({ i, at }) => ({
			id: i.id, ...(timeBlocked(i.until, now) && { blocked: true, until: new Date(i.until!).toISOString() }),
			what: i.task.subject.slice(0, 120), by: i.posted.name ?? i.posted.by, points: i.task.points ?? 1,
			priority: tierOf(i.task.metadata?.priority ?? ['normal','urgent','high','normal','low'][i.source?.priority ?? 0]), age: `${Math.max(0, Math.floor((now - at) / 60_000))}m`,
			...(i.claim && { holder: i.claim.by }), ...(typeof i.task.metadata?.ticket === 'string' && { ticket: i.task.metadata.ticket }),
			...((itemWaits(i).length || manualWait(i)) && { waitsOn: waitStates(i, links(i.project)).map(({ link, state }) => `${link} ${state}`) }),
		}));
	return {items:rows,counts:{pool:open.length,claimed:claimed.length}};
}
