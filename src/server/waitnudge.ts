import type { MainCap } from '../capacity.ts';
import { parseLinks } from '../pool/links.ts';
import { timeBlocked } from '../pool/timeblock.ts';
import type { Waiter } from './waiters.ts';
import type { poolSent } from './poolsent.ts';

const FIRST = 15 * 60_000, DAY = 24 * 60 * 60_000;
const isBlocker = (link: string) => !link.startsWith('time:') && !link.startsWith('release:');

/** The item is the durable copy of a held wait. An imported cap may trail a change, return or drop. */
export function canNudge(w: Waiter) {
	return !w.held && !w.poolCopy && w.links.some(l => isBlocker(l) && w.facts.get(l)?.state === 'open');
}

/** One journal row per waiter and link. At count zero the value is the original start, thereafter the last successful delivery.
 * The source stamp detects a remove/re-add between looks. Re-indexing under a successor is not a new wait. */
export function nudgeBook(sent: ReturnType<typeof poolSent>, now: number, caps: readonly MainCap[], head: (s: string) => string, mayForget: (session: string) => boolean) {
	const prior = new Map<string, { key: string; session: string; stamp: number; count: number; at: number }>();
	const seen = new Set<string>(), present = new Set(caps.map(c => c.session));
	const groups = new Map<string, { owner: string; link: string; receipts: { mark: string; next: string }[] }>();
	let dirty = false;
	const rows = new Map<string, { key: string; mark: string; count: number; at: number; since: number }>();
	const identity = (session: string, task: string, link: string) => `${session === '@' ? session : head(session)}:${task}:${link}`;
	for (const [key, at] of Object.entries(sent.marks)) if (key.startsWith('nudge:')) {
		const [, session, task, kind, ref, stamp, count] = key.split(':');
		if (session && task && kind && ref) prior.set(identity(session, task, `${kind}:${ref}`), { key, session, stamp: Number(stamp), count: Number(count), at });
	}
	function due(w: Waiter, link: string) {
		if (!isBlocker(link) || w.held || w.poolCopy) return;
		const parsed = parseLinks(link);
		if (!parsed || parsed === 'invalid' || parsed.links[0] !== link) return;
		const item = w.item, session = item ? '@' : w.session, task = item?.id ?? w.uid ?? `#${w.id}`;
		const id = identity(session, task, link), old = prior.get(id);
		if (seen.has(id) || (!item && head(session) !== session && present.has(head(session)))) return;
		seen.add(id);
		const since = item ? item.waitSince?.[link] ?? item.history.findLast(h => h.what === 'ticket wait' && h.why?.split(' ').includes(link))?.at ?? item.claim?.at ?? item.posted.at : w.since?.[link];
		// An older capacity file has only its last write time. Never slide the deadline on refresh.
		const stamp = since ?? -1, keep = old && (session !== old.session || old.stamp === stamp || old.stamp === -1 || (w.parked && since === undefined));
		const count = keep ? old.count : 0, at = keep ? old.at : since ?? w.indexedAt ?? now;
		const key = `nudge:${session}:${task}:${link}:${stamp}:`, mark = key + count;
		if (old?.key !== mark) {
			if (old) delete sent.marks[old.key];
			sent.marks[mark] = at; dirty = true;
		}
		if (!timeBlocked(w.until, now) && !item?.claim?.inherited?.includes(link)) rows.set(`${w.session}\0${task}\0${link}`, { key, mark, count, at, since: since ?? at });
		if (count >= 3 || now - at < (count ? DAY : FIRST) || timeBlocked(w.until, now) || item?.claim?.inherited?.includes(link)) return;
		return (owner: string) => {
			const group = `${head(owner)}:${link}`;
			if (!groups.has(group)) groups.set(group, { owner, link, receipts: [] });
			groups.get(group)!.receipts.push({ mark, next: key + (count + 1) });
		};
	}
	/** The word after the last reminder, a day later: first to the waiter, then to its project's lead or the tower. A main sb put away is not woken for it, since it could only ask the owner once more: its word goes to the lead at once. A wait whose work nobody here has gets no reminder, so its word comes when the last would have been a day old. */
	function late(w: Waiter, link: string, owned: boolean) {
		const row = rows.get(`${w.session}\0${w.item?.id ?? w.uid ?? `#${w.id}`}\0${link}`);
		if (!row || !(row.count === 4 || (row.count === 3 && now - row.at >= DAY) || (!owned && row.count < 3 && now - row.at >= FIRST + (3 - row.count) * DAY))) return;
		const to = row.count === 4 || w.parked ? 'lead' as const : 'waiter' as const;
		return { to, since: row.since, done() {
			const count = to === 'lead' ? 5 : 4;
			delete sent.marks[row.mark];
			Object.assign(row, { mark: row.key + count, count, at: now });
			sent.marks[row.mark] = now;
		} };
	}
	/** The reminders due now, one for each owner and link: every wait it covers advances with it, or none does. */
	const lines = () => [...groups.values()].map(({ owner, link, receipts }) => ({ owner, link, /** The first word of one of these waits. */ first: receipts.some(r => r.mark.endsWith(':0')), key: receipts.map(r => r.next).sort()[0]!, done() {
		for (const { mark, next } of receipts) { delete sent.marks[mark]; sent.marks[next] = now; }
	} }));
	return { due, late, lines, async finish(periodic: boolean) {
		// A missing capacity file is not an end while its session or successor is recoverable.
		if (periodic) for (const [id, row] of prior) if (!seen.has(id) && now - row.at >= 7 * DAY && (row.session === '@' || mayForget(row.session))) {
			delete sent.marks[row.key]; dirty = true;
		}
		if (dirty) await sent.save();
	} };
}
