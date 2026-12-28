import { storeKey } from '@weihung1017/work-store';
import { safeSession } from '../board.ts';
import type { MainCap } from '../capacity.ts';
import { ownersOf, sameTicket, type Hit, type Live } from '../owner.ts';
import { capacityHits } from '../ownersources.ts';
import type { Item } from '../pool/rule.ts';
import { ticketOwner } from '../pool/tickets.ts';
import { timeBlocked } from '../pool/timeblock.ts';
import type { Waiter } from './waiters.ts';

/** Only the local look. A route contains no task text and never goes through the peer owner query. */
export function blockerOwners(dir: string, caps: readonly MainCap[], items: readonly Item[], now: number, lineage: (s: string) => string[]) {
	const head = (s: string) => lineage(s).at(-1)!;
	const unique = (sessions: string[]) => sessions.length && sessions.every(s => safeSession(s) && head(s) === head(sessions[0]!)) ? sessions[0] : undefined;
	const timed = (c: MainCap, id: number) => timeBlocked(c.waits?.find(w => w.id === id)?.until, now);
	function todo(ref: string) {
		const [prefix, number] = ref.split('#');
		const sessions = caps.flatMap(c => {
			const keys = [...(c.waitTodos ?? []), ...(c.waits ?? [])];
			if (number) {
				const id = Number(number);
				if (!c.session.startsWith(prefix!) || timed(c, id)) return [];
				return keys.some(t => t.id === id) || c.todos?.some(t => t.id === id) || c.ready.some(t => t.todo === id) ? [c.session] : [];
			}
			const key = keys.find(t => t.uid === ref);
			return (key ? !timed(c, key.id) : c.doing.some(j => j.uid === ref)) ? [c.session] : [];
		});
		return unique(sessions);
	}
	const tickets = new Map<string, Promise<string | undefined>>();
	async function ticket(ref: string, project: string | undefined, live: ReadonlySet<string>) {
		const records = items.filter(it => it.source && sameTicket(it.source.id, ref));
		const local = records.filter(it => !project || it.project === project);
		// A tracker id can be reused in another project. A user claim needs the machine's session sidecar too.
		if (local.length > 1 || (records.length && !local.length)) return;
		const record = local[0];
		if (record && (record.state === 'done' || record.state === 'dropped' || timeBlocked(record.until, now))) return;
		const held: Hit[] = [];
		if (record?.state === 'claimed' && record.holder?.kind === 'user') {
			const claim = await ticketOwner(dir, storeKey(record.project).slice(0, 16), ref);
			if (claim && (!claim.uid || claim.uid === record.id)) held.push({ kind: 'pool', relation: 'claimed', match: 'ticket', session: claim.session, evidence: [{ source: 'ticket-claim' }] });
		}
		for (const it of items) {
			if (it.dispatch || it.state !== 'claimed' || !it.claim || !safeSession(it.claim.by) || timeBlocked(it.until, now) || (project && it.project !== project)) continue;
			if (sameTicket(it.task.metadata?.ticket, ref)) held.push({ kind: 'pool', relation: 'claimed', match: 'ticket', session: it.claim.by, evidence: [{ source: 'pool' }] });
		}
		const mains = new Map<string, Live>();
		// Capacity has no project binding: when two projects use this id, only a scoped claim can disambiguate.
		const hits = records.length > 1 ? [] : [...caps].sort((a, b) => a.session < b.session ? -1 : a.session === b.session ? 0 : 1).flatMap(c => {
			if (live.has(head(c.session))) mains.set(head(c.session), { name: '', state: 'live' });
			return capacityHits(c.session, c, ref).filter(h => h.relation === 'doing' && !timed(c, Number(h.evidence[0]?.todo)));
		});
		const { owners } = ownersOf({ ticket: ref, at: now, hits: [...hits, ...held], lineage, live: mains });
		const doing = owners.find(o => o.relation === 'doing');
		return doing ? doing.via?.[0] ?? doing.session : unique(held.map(h => h.session!));
	}
	return async (w: Waiter, link: string, live: ReadonlySet<string>) => {
		const project = (w.item ?? w.held)?.project, ref = link.slice(link.indexOf(':') + 1);
		if (link.startsWith('item:')) {
			const matches = items.filter(it => it.id === ref && (!project || it.project === project));
			const it = matches.length === 1 ? matches[0] : undefined;
			return it?.state === 'claimed' && it.claim && safeSession(it.claim.by) && !timeBlocked(it.until, now) ? it.claim.by : undefined;
		}
		if (link.startsWith('todo:')) return todo(ref) ?? unique(w.facts.get(link)?.owners ?? []);
		if (link.startsWith('ticket:')) {
			const key = `${project ?? ''}\0${ref.toLowerCase()}`;
			if (!tickets.has(key)) tickets.set(key, ticket(ref, project, live));
			return tickets.get(key);
		}
		return unique(w.facts.get(link)?.owners ?? []);
	};
}
