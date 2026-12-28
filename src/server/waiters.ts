import type { LinkState } from '@weihung1017/work-store/rules';
import type { MainCap } from '../capacity.ts';
import type { GraphCap } from '../pool/waitcircle.ts';
import type { Item } from '../pool/rule.ts';
import type { PoolRound } from '../pool/round.ts';
import { observeWaits, shareApproval } from '../pool/waitstore.ts';
import { timeBlocked } from '../pool/timeblock.ts';
import { itemWaits } from '../pool/waits.ts';
import type { CarFile } from '../train/cars.ts';
import { type Fact, type TodoFate, waitResolver } from './waitresolve.ts';
import type { Seek } from './todoseek.ts';

export interface Waiter {
	session: string; id: number; uid?: string; item?: Item; until?: number; inferred?: true;
	links: string[]; facts: Map<string, Fact>;
	/** The same claim can show up as an item, an imported todo or both during one look. */
	held?: Item; since?: Record<string, number>; indexedAt?: number; poolCopy?: true;
	/** Of a main sb put away: its waits stand, and what ends them wakes it (parkwatch.ts). */ parked?: true;
}

/** A missing entry or aged-out closure is no contrary evidence. A collision or a reopened pool move is. */
function observation(link: string, fact: Fact): LinkState | undefined {
	if (fact.state === 'ambiguous') return 'open';
	if (fact.state === 'open' && !fact.knownOpen && (fact.unknown || link.startsWith('todo:') || link.startsWith('release:'))) return;
	return fact.state;
}

/** Resolve once per source and token. An item uses its own store's ticket binding and its own last observations. `lists`: whose waits are looked at, the mains sb put away among them; `caps` are the files of live mains, which prove what is open. */
export async function resolveWaiters(dir: string, caps: readonly MainCap[], items: readonly Item[], cars: readonly CarFile[], now: number, sameLineage: (a: string, b: string) => Promise<boolean>, round?: PoolRound, todoFate?: TodoFate, seek?: Seek, lists: readonly GraphCap[] = caps) {
	const resolve = waitResolver(dir, caps, items, cars, round, todoFate, seek), lookups = new Map<string, Promise<Fact>>();
	const waiters: Waiter[] = lists.flatMap(c => (c.waits ?? []).filter(w => !c.parked || !w.inferred).map(w => ({ ...w, session: c.session, indexedAt: c.updated, facts: new Map(), ...(c.parked && { parked: true as const }) })));
	const copies = Map.groupBy(waiters, w => w.uid);
	for (const row of items) {
		const item = shareApproval(dir, row);
		if (!item || (item.state !== 'open' && !(item.state === 'claimed' && item.claim))) continue;
		const links = itemWaits(item);
		if (!links.length && item.until === undefined) continue;
		const session = item.claim?.by ?? (item.posted.by.startsWith('session:') ? item.posted.by.slice(8) : '');
		// The holder's mirrored item and its imported todo are one waiter, even if the cap arrives a look later.
		const uid = item.claim?.uid ?? item.id;
		let since: Waiter['since'];
		// Rotation can put the copy on the successor before the sidecar changes hands.
		if (item.claim?.uid) for (const copy of copies.get(uid) ?? []) {
			if (session !== copy.session && !(await sameLineage(session, copy.session))) continue;
			copy.held = item;
			since ??= copy.since;
		}
		waiters.push({ session, uid, item, id: 0, links, until: item.until, since, facts: new Map() });
	}
	await Promise.all(waiters.map(async w => {
		const entries = await Promise.all(w.links.map(async link => {
			const scope = /^(item|ticket):/.test(link) ? (w.item ?? w.held)?.project : undefined;
			const key = `${scope ?? ''}\0${link}`;
			if (!lookups.has(key)) lookups.set(key, resolve(link, scope));
			let fact = await lookups.get(key)!;
			// The first look after import may find only the item's proof, not a book entry or receipt.
			if (w.held?.claim?.inherited?.includes(link) && observation(link, fact) === undefined && w.held.reached?.[link]?.state === 'landed') fact = { state: 'landed' };
			return [link, fact] as const;
		}));
		w.facts = new Map(entries.filter(([, fact]) => !w.inferred || !fact.unknown));
	}));
	const rows: Waiter[] = [];
	for (const w of waiters) {
		if (w.item) {
			const observations = new Map<string, LinkState>();
			for (const [link, fact] of w.facts) {
				const observed = observation(link, fact);
				if (observed !== undefined) observations.set(link, observed);
			}
			const reached = observeWaits(w.item, observations, now);
			if (!reached) continue;
			for (const link of w.links) {
				const state = reached[link]?.state;
				if (!observations.has(link) && state) w.facts.set(link, { state });
			}
		}
		// A post without a session has nobody to wake, but its blocker can still have an owner.
		if (w.session.startsWith('script:')) continue;
		if (w.until !== undefined) w.facts.set(`time:${w.until}`, { state: timeBlocked(w.until, now) ? 'open' : 'landed' });
		w.links = [...w.facts.keys()];
		rows.push(w);
	}
	return rows;
}
