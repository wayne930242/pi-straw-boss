import { ticketField } from '../boardticket.ts';
import { parseLinks } from './links.ts';
import type { Item } from './rule.ts';
import { timeBlocked } from './timeblock.ts';
import { itemWaits, manualWait, waitStates } from './waits.ts';
import { projectLinks } from './waitstore.ts';

export interface PoolStatus {
	state: Item['state'];
	ticket?: string;
	until?: number;
	/** Legacy item count, including landed items. Never add it to waitsOn. */
	after?: number;
	waitsOn?: Array<{ link: string; state: string; blocking: boolean }>;
}

// The store accepts arbitrary strings. Never echo prose, even if part of it looks like a link.
function displayLink(raw: string) {
	const parsed = parseLinks(raw);
	return parsed && parsed !== 'invalid' && !/\s/u.test(raw) ? parsed.links[0]! : 'unknown';
}

/** One resolver per local view; only item and ticket references need a live store snapshot. */
export function poolStatus(links = projectLinks()) {
	return (it: Item): PoolStatus => {
		const status: PoolStatus = { state: it.state, ...ticketField(it.source?.id) };
		if (it.state !== 'open' && it.state !== 'claimed') return status;
		if (it.until !== undefined) status.until = it.until;
		if (it.after?.length) status.after = it.after.length;
		if (itemWaits(it).length || manualWait(it)) {
			const resolve = (link: string) => /^(item|ticket):/.test(link) ? links(it.project)(link) : undefined;
			status.waitsOn = waitStates(it, resolve).map(({ link, state }) => ({ link: link === 'approval' ? link : displayLink(link), state, blocking: state !== 'landed' }));
		}
		return status;
	};
}

/** `/boss pool` and `/boss board` keep their own claim details and share the wait summary. */
export function statusText(r: PoolStatus, now: number, claim: string) {
	const count = r.waitsOn?.length ?? 0, blocked = r.waitsOn?.filter(w => w.blocking).length ?? 0;
	const until = r.until !== undefined && timeBlocked(r.until, now) ? new Date(r.until).toISOString() : undefined;
	const state = r.state === 'open' && (blocked || until) ? 'blocked' : r.state;
	const parts = [state + claim];
	if (count) parts.push(`${blocked}/${count} link${count === 1 ? '' : 's'} blocking`);
	if (until) parts.push(`until ${until}`);
	if (r.ticket) parts.push(r.ticket);
	return parts.join(' · ');
}
