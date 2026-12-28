import { StoreBusy, type WorkRecord } from '@weihung1017/work-store';
import type { LinkState } from '@weihung1017/work-store/rules';
import type { Item, Links, PoolTask } from './rule.ts';
import { readSide, writeSide } from './side.ts';
import { homeOf, PoolBusy, poolDir, poolKey, storeOf, updateItem } from './store.ts';
import { APPROVAL, copyWaits, itemWaits, manualWait, sharedWaits, waitFields, waitStarts, waitStates } from './waits.ts';
import { queueStamp, timeBlocked } from './timeblock.ts';

/** One store snapshot per project per look. A ticket id may name different work in another checkout. */
export function projectLinks(snapshot?: (project: string) => Links | undefined) {
	const snapshots = new Map<string, Links>();
	return (project: string) => {
		let links = snapshots.get(project);
		if (!links) snapshots.set(project, links = snapshot?.(project) ?? storeOf(project, 0).linkStates());
		return links;
	};
}

/** Dispatch checks the latest wait proofs before a holder releases its claim or the tower offers the item. */
export const dispatchWaiting = (it: Item, now: number) => timeBlocked(it.until, now) || manualWait(it) || (itemWaits(it).length > 0 && waitStates(it, projectLinks()(it.project)).some(w => w.state !== 'landed'));

function withoutText(it: Item): Item {
	const { waitsOn: _on, ...metadata } = it.task.metadata!;
	return { ...it, task: { ...it.task, metadata } };
}

/** Older records keep the text but lack the shared blocker. Recheck the item under its lock before adding it. */
export function shareApproval(dir: string, it: Item) {
	if (it.state !== 'open' || !manualWait(it) || itemWaits(it).includes(APPROVAL)) return it;
	try {
		return updateItem(dir, poolKey(it.project).key, it.id, undefined, current =>
			current.state !== 'open' || !manualWait(current) ? undefined
				// Shared before and gone now: a session on an older sb cleared the waits and could not clear the text.
				: current.reached?.[APPROVAL] && !itemWaits(current).length ? withoutText(current)
				: { ...current, ...waitFields(sharedWaits(current), current.reached) });
	} catch (e) { if (!(e instanceof PoolBusy)) throw e; }
}

/** Only the watch writer records proofs. Skip a busy or changed waiter rather than publishing a stale notice. */
export function observeWaits(it: Item, states: ReadonlyMap<string, LinkState>, now: number): Item['reached'] {
	const store = storeOf(it.project, 0), links = itemWaits(it);
	const current = ({ local }: WorkRecord) => local.state === it.state && (local.state !== 'claimed' ||
		(local.holder?.kind === 'session' && local.holder.session === it.claim?.by)) &&
		JSON.stringify(local.waits ?? []) === JSON.stringify(links) && (local.until === undefined ? undefined : Date.parse(local.until)) === it.until;
	// The car kick can use an older snapshot. Read back proofs, and take no lock at all on an unchanged look.
	const was = store.get(it.id, { reach: true });
	if (!was || !current(was)) return;
	if (links.every(link => {
		const prior = was.local.reached?.[link];
		return prior && (!states.has(link) || prior.state === states.get(link));
	})) return was.local.reached ?? {};
	try {
		return store.transact(it.id, 'watch', r => {
			if (!current(r)) return;
			const reached = r.local.reached ??= {};
			for (const link of links) {
				const previous = reached[link], state = states.get(link) ?? previous?.state ?? 'open';
				if (previous?.state !== state) reached[link] = { ...previous, state, at: new Date(now).toISOString() };
			}
			return r;
		})?.local.reached;
	} catch (e) { if (!(e instanceof StoreBusy)) throw e; }
}

/** The pool marks import; the ledger owns a held item's waits. Mirror only a committed copy of this claim. */
export function mirrorCopy(stateDir: string, key: string, it: Item, task: PoolTask, now: number): void {
	if (!it.claim) return;
	if (it.claim.imported === undefined) updateItem(stateDir, key, it.id, it.claim.n, x => ({ ...x, claim: { ...x.claim!, imported: now } }));
	const copy = copyWaits(it, task), ticketed = task.metadata?.ticket !== undefined;
	const sameWaits = copy.until === it.until && JSON.stringify(copy.waitsOn) === JSON.stringify(itemWaits(it));
	if (sameWaits && ticketed === !!it.claim.ticketed) return;
	const folder = poolDir(stateDir, key);
	storeOf(it.project).transact(it.id, 'mirror', r => {
		const holder = r.local.holder, side = readSide(folder, it.id), claim = side?.claim;
		if (holder?.kind !== 'session' || !holder.todo || !side || !claim || claim.n !== it.claim?.n || claim.by !== it.claim.by || holder.session !== claim.by || r.ext?.sb?.home !== homeOf(stateDir)) return;
		// A later add of a removed link is a new wait, even if no watch ran while it was absent.
		const inherited = claim.inherited?.filter(link => copy.waitsOn.includes(link));
		// The watch needs the existence of a ticket, not its id. A private ledger edit must not appear as a public binding.
		if (ticketed !== !!claim.ticketed || inherited?.length !== claim.inherited?.length) {
			writeSide(folder, it.id, { ...side, claim: { ...claim, inherited, ticketed: ticketed ? true : undefined } });
		}
		if (sameWaits) return;
		const since = waitStarts(copy.waitsOn, r.ext.sb.waitSince, { before: r.local.waits ?? [], now });
		if (since) r.ext.sb.waitSince = since; else delete r.ext.sb.waitSince;
		if (copy.waitsOn.length) r.local.waits = copy.waitsOn; else delete r.local.waits;
		if (r.local.until !== undefined) {
			const until = Date.parse(r.local.until);
			// A new park on the copy has its own clock. The claim already stamped any inherited deadline.
			if (until > claim.at && until !== copy.until) Object.assign(r.ext.sb, queueStamp({ ...it, until }, now));
		}
		if (copy.until !== undefined) r.local.until = new Date(copy.until).toISOString();
		else delete r.local.until;
		return r;
	});
}
