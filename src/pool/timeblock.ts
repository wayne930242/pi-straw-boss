import { step } from '@weihung1017/work-store/rules';
import type { Item } from './rule.ts';
import { untilOf } from '../todo/deadline.ts';
export { untilOf };

/** The ledger guard, move journal and pool's long-park notice use the same threshold (rows 2, 2b, 3). */
export function movePhase(until: number | undefined, now: number, binding: boolean) {
	return step(timeBlocked(until, now) ? 'todo-blocked' : 'todo-ready', 'move', { now, until, binding, byHand: true });
}

/** Measure the park at entry, not when the server happens to look. A later short park on an old item is still short. */
export function longPark(it: Item, now: number) {
	if (it.state !== 'open' || !timeBlocked(it.until, now) || it.promotion?.unverifiedUntil === it.until) return false;
	const change = it.history.findLast(h => h.what.startsWith('until ') || h.what === 'returned' || h.what === 'reopened' || h.what === 'unshelved');
	const start = change?.at ?? Math.max(it.promotion?.parkedAt ?? it.posted.at, it.last?.at ?? -Infinity);
	return movePhase(it.until, start, true) === 'ttt-blocked';
}

/** A deadline must have blocked this open round. A return can carry an expired todo wait;
 * the store's untilOp also records a past edit (an unpark) without clearing the field. */
export function parkedUntil(it: Item): number | undefined {
	const { until } = it;
	if (until === undefined || until <= it.posted.at || (it.last && until <= it.last.at)) return;
	if (it.history.some(h => h.at >= until && (h.what === 'returned' || h.what === 'reopened' || h.what === 'unshelved' || h.what.startsWith('until ')))) return;
	return until;
}

/** Capture the entry under the record lock at claim, before a holder can change the waits,
 * or on an explicit lift. Repeating a clear leaves the saved clock alone. */
export function queueStamp(it: Item, now: number) {
	const until = parkedUntil(it);
	return until === undefined ? {} : { queueSince: Math.min(until, now) };
}

/** A new park supersedes the saved entry. A ttt-only edit (clear, unshelve or reopen) may
 * leave neither fact; in that case only ticket creation or posting is known. */
export const queueAt = (it: Item) => parkedUntil(it) ?? it.queueSince ?? it.source?.created ?? it.posted.at;

/** All eligibility checks use the caller's clock. At the deadline the block is already over. */
export const timeBlocked = (until: number | undefined, now: number): boolean => until !== undefined && until > now;
export function untilInput(s:unknown, now:number):number|undefined {
 if(s===undefined)return; const duration=typeof s==='string' && /^(\d+)([smhdw])$/.exec(s);
 const units:Record<string,number>={s:1000,m:60000,h:3600000,d:86400000,w:604800000};
 const at=duration?now+Number(duration[1])*units[duration[2]!]!:untilOf(s);
 if(at===undefined || !Number.isSafeInteger(at) || Math.abs(at)>8.64e15)throw new Error('until needs an ISO date or duration such as 2h');return at;
}
