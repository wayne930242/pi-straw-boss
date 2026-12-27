import { createHash } from 'node:crypto';
import { stamp } from '../header.ts';
import { dispatchId, dispatchTask, isDispatched, newDispatch, pendingOffer, withOffer, withOutcome, type Dispatched } from '../pool/dispatch.ts';
import { archivedHere, findItem, newUid, poolEnabled, poolKey, postItemOnce, readItem, updateItem } from '../pool/store.ts';
import { roleFiles, settleCarRole } from '../roles.ts';
import { idOfFile } from '../stragglerscan.ts';
import { type Acceptance, type CarFile, endOf, receiptId, type StateEntry } from '../train/cars.ts';
import { handoffText } from '../train/handoff.ts';
import { isCode } from '../train/spec.ts';
import type { NoticeDeps } from './carnotices.ts';
import type { TodoLife } from './cartodos.ts';
import { iso } from './phrase.ts';

const LATE = 2 * 3600000, SIBLING_WAIT = 10 * 60_000;
export type Fate = { id: string; state: 'open' | 'out' } | { id: string; state: 'landed'; at: number; steps?: false };
export interface DutyItem { id: string; ids: string[]; state: 'waiting' | 'claimed' | 'held' | 'done' | 'dropped' | 'archived'; since: number; reminded?: boolean }
type Action = { kind: 'wait' | 'settled' } | { kind: 'remind'; item: string } | ({ kind: 'post' } | { kind: 'extend'; item: string }) & { ids: string[]; missing: string[] };

/** Receipt ids, never just a train code, decide which cars a checker saw. */
export function acceptanceAction(cars: readonly Fate[], items: readonly DutyItem[], now: number): Action {
	const missing = cars.filter(c => c.state === 'open').map(c => c.id);
	const landed = cars.filter(c => c.state === 'landed'), covered = new Set(items.flatMap(i => i.ids));
	const ids = landed.filter(c => c.steps !== false && !covered.has(c.id)).map(c => c.id);
	if (ids.length && (!missing.length || now - Math.min(...landed.map(c => c.at)) >= SIBLING_WAIT)) {
		const pending = items.find(i => i.state === 'waiting');
		return pending ? { kind: 'extend', item: pending.id, ids, missing } : { kind: 'post', ids, missing };
	}
	const late = items.find(i => i.state === 'waiting' && !i.reminded && now - i.since >= LATE);
	if (late) return { kind: 'remind', item: late.id };
	return { kind: ids.length || missing.length || items.some(i => i.state === 'claimed' || i.state === 'waiting' || i.state === 'held') ? 'wait' : 'settled' };
}

const digest = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const train = (f: CarFile) => endOf(f)?.carrier ?? f.states[0]?.train;
const title = (f: CarFile) => `${f.app} ${f.car.tickets.join(', ')} (${f.car.head})`;
interface Landed { life: TodoLife; end: StateEntry; id: string }
const targetsOf = ({ end }: Landed): string[] => Array.isArray(end.verified) ? end.verified.filter(t => typeof t === 'string') : [];
const instructions = 'Give the whole landing to one main or subagent who wrote none of these cars. Name each verified target in passing evidence on the claimed todo. On failure return the item with observations for the lead. Ask the boss here or in the lead tab. No new deploy or customer-ticket permission; only the work order writer closes its tickets.';
function copyOf(file: CarFile) {
	try { if (handoffText(file.handoff, file.then)) return file.handoff; } catch { /* the file may have gone since receipt */ }
	return `MISSING or unreadable: ${file.handoff}. Ask the lead for a replacement before accepting.`;
}
function bodyOf(key: string, cars: Landed[], missing: string[]) {
	return [`Accept ${key.replace('/', ' train ')}`, instructions, 'check: independent acceptance with evidence for each target',
		...(missing.length ? [`No fate yet (not included): ${missing.join(', ')}`] : []), ...cars.flatMap(c => {
			const { life: { file }, end } = c;
			return [`${title(file)} as ${String(end.commit)}; ${end.version ?? end.reason}; targets: ${targetsOf(c).join(', ') || 'base only'}`,
				`Author: ${file.coordinator}; handoff: ${copyOf(file)}`, ...file.then!.map(step => `- ${step}`)];
		})].join('\n');
}
const closed = (s?: Acceptance) => s?.closed || s?.state === 'accepted';
interface Batch extends DutyItem { pool: string; item?: Dispatched }
function batch(pool: string, item: Dispatched, cars: Landed[]): Batch {
	const ids = item.dispatch.receipts ?? cars.filter(c => c.life.notice?.todo?.acceptance?.item === item.id || item.dispatch.body.includes(c.life.file.handoff!)).map(c => c.id);
	return { pool, item, id: item.id, ids, state: item.state === 'open' ? item.dispatch.held || item.dispatch.withdrawn ? 'held' : 'waiting' : item.state === 'done' || item.state === 'dropped' ? item.state : 'claimed',
		since: item.claim?.at ?? item.last?.at ?? (item.dispatch.returned?.giveBack ? item.dispatch.returned.at : item.posted.at),
		reminded: cars.some(c => ids.includes(c.id) && !!c.life.notice?.todo?.done.late) };
}

const supplement = (event: string, id: string) => `${event}:${id}`;
/** The book can lag a post by one write. Recover that item by the id of the first receipt it covered. */
function batchesOf(dir: string, pool: ReturnType<typeof poolKey>, event: string, cars: Landed[]) {
	const batches: Batch[] = [], base = dispatchId(event);
	const known = new Set([base, ...cars.map(c => c.life.notice?.todo?.acceptance?.item ?? dispatchId(supplement(event, c.id)))]);
	for (const id of known) {
		const saved = cars.filter(c => c.life.notice?.todo?.acceptance?.item === id);
		const local = readItem(dir, pool.key, id), found = local ? { key: pool.key, item: local } : findItem(dir, id);
		if (found) {
			const { item } = found;
			if (!isDispatched(item) || !(item.dispatch.event === event || item.dispatch.event.startsWith(`${event}:`))) throw new Error(`Another pool item occupies ${id}`);
			batches.push(batch(found.key, item, cars));
		} else if (saved.length || id === base) {
			const archived = archivedHere(pool.project, id);
			if (!saved.length && !archived) continue;
			if (!archived && !saved.every(c => closed(c.life.notice?.todo?.acceptance))) throw new Error(`Cannot locate ${id}`);
			batches.push({ id, ids: saved.map(c => c.id), pool: pool.key, state: 'archived', since: saved[0]?.life.notice?.todo?.acceptance?.since ?? 0 });
		}
	}
	return batches;
}

/** Reconcile the pool with the book even when the terminal notices were already delivered before a restart. */
export async function carDuty(d: NoticeDeps) {
	const dir = d.stateDir, route = d.duty;
	if (!dir || !route) return;
	const { lives } = d.book.todoRead(), ended = lives.flatMap(life => {
		const end = endOf(life.file);
		return life.file.handoff && end ? [{ life, end, id: receiptId(life.file) }] : [];
	});
	if (!ended.length) return;
	const now = d.now(), groups = new Map<string, Landed[]>(), open = new Map<string, string[]>();
	for (const f of [...lives.map(l => l.file), ...d.book.heldCars().map(l => l.file)]) if (!endOf(f)) {
		const key = `${f.project}/${train(f)}`;
		open.set(key, [...(open.get(key) ?? []), receiptId(f)]);
	}
	const roles = ended.every(c => c.life.notice?.todo?.done.released) ? [] : (await roleFiles(dir)).filter(r => r.record.ended?.reason === 'handed-over-car');
	const mark = ({ life, end }: Landed, step: 'placed' | 'late' | 'rework' | 'released', how: string) => d.book.updateTodo(life.project, life.key, end, t => { t.done[step] = { at: iso(now), how }; });
	const tell = async (end: StateEntry, tower: string, to: string, text: string, key: string, offer?: { item: string; dlv: string }) => {
		const { by } = end, target = to === tower;
		const message = stamp({ from: { name: by.name, id: by.session, role: by.role }, kind: target ? 'call_tower' : offer ? 'dispatch' : 'car_notice', ...(!target && offer), scope: target ? 'tower' : 'session', to: [{ name: target ? 'tower' : to, id: to, role: target ? 'tower' : 'session' }], reply: false, ...(target && { why: 'blocked' }) }, text);
		const sent = await d.intercom()?.send(to, { messageId: `car-duty-${digest(key)}`, text: message }).catch(() => undefined);
		return sent?.delivered === true && (target || sent.delivery === 'socket_delivered');
	};
	// A broker look can miss the lead during a reload. Keep the first miss across ticks and server restarts.
	const waitForLead = ({ life, end }: Landed, lead?: string) => {
		const first = life.notice?.todo?.done.noLead;
		if (lead) {
			if (first) d.book.updateTodo(life.project, life.key, end, t => { delete t.done.noLead; });
			return false;
		}
		if (!first) d.book.updateTodo(life.project, life.key, end, t => { t.done.noLead = { at: iso(now), how: 'missing' }; });
		return !first || now - Date.parse(first.at) < 3 * 60_000;
	};
	const fail = (train: string, error: unknown) => d.log?.('cars-duty', { train, error: String(error).slice(0, 200) });
	const successors = new Map<string, string>();
	const successor = async (id: string) => {
		if (!successors.has(id)) successors.set(id, await d.successor?.(id) ?? id);
		return successors.get(id)!;
	};
	for (const car of ended) {
		const { life, end, id } = car, { file, project } = life, key = `${project}/${train(file)}`;
		if (end.state === 'landed' && file.then?.length && isCode(train(file)) && !life.notice?.todo?.done.placed?.how?.startsWith('direct:')) groups.set(key, [...(groups.get(key) ?? []), car]);
		if (life.notice?.todo?.done.released && (end.state === 'landed' || life.notice.todo.done.rework)) continue;
		try {
			const who = await successor(file.coordinator);
			const role = roles.find(({ record }) => idOfFile(record.file) === who && record.ended?.cars?.includes(id));
			const back = end.state !== 'landed' && !d.todos?.replaced(end);
			const existing = back && !life.notice?.todo?.done.rework ? d.item?.(file) : undefined;
			const reason = `${title(file)} ${end.state}: ${end.reason}${end.evidence ? `; evidence: ${end.evidence}` : ''}.`;
			const repair = existing ? `Check the current claim on pool item ${existing.id} with the lead before repairing. Do not start a second copy.` : 'Repair it and send a new slip unless the lead reassigns it.';
			if (role && settleCarRole(dir, role.record.file, who, id, now, back ? `${reason} ${repair}` : undefined)) mark(car, 'released', back ? 'wake' : 'ended');
			else if (!role && !life.notice?.todo?.done.released && now - Date.parse(end.at) > 300000) mark(car, 'released', 'no role');
			if (end.state === 'landed' || life.notice?.todo?.done.rework) continue;
			if (!back) { mark(car, 'rework', 'replaced'); continue; }
			const workspace = end.by.workspace ?? file.states[0]?.by.workspace ?? d.head?.(); if (!workspace) continue;
			const tower = d.tower(workspace), lead = (await route(project, workspace))?.lead, to = lead ?? tower;
			if (waitForLead(car, lead)) continue;
			if (await tell(end, tower, to, `Rework belongs to you. ${reason} ${existing ? `Place existing pool item ${existing.id}; do not duplicate it. ` : ''}Author ${who}${role ? ' is being reopened' : ' may already be working on it'}; check before assigning another repair.`, `back:${id}:${end.at}`)) mark(car, 'rework', to);
		} catch (error) { fail(key, error); }
	}
	for (const [key, cars] of groups) {
		if (cars.every(c => closed(c.life.notice?.todo?.acceptance))) continue;
		try {
			const { life, end } = cars[0]!, { project, file } = life, workspace = end.by.workspace ?? file.states[0]?.by.workspace ?? d.head?.();
			if (!workspace) throw new Error('No workspace or head tower for acceptance');
			const place = await route(project, workspace), tower = d.tower(workspace);
			const waitingForLead = waitForLead(cars[0]!, place?.lead);
			const landed = lives.filter(l => `${l.project}/${train(l.file)}` === key && endOf(l.file)?.state === 'landed');
			const writers = [...new Set(landed.map(l => l.file.coordinator))];
			const authors = [...new Set([...writers, ...await Promise.all(writers.map(successor))])];
			const to = place?.lead && !authors.includes(place.lead) ? place.lead : tower;
			const event = `landing:${key}`, missing = open.get(key) ?? [];
			const dueIds = new Set(cars.map(c => c.id));
			const facts: Fate[] = landed.map(({ file }) => ({ id: receiptId(file), state: 'landed', at: Date.parse(endOf(file)!.at), ...(!dueIds.has(receiptId(file)) && { steps: false as const }) }));
			for (const id of missing) facts.push({ id, state: 'open' });
			const subset = (ids: string[]) => cars.filter(c => ids.includes(c.id));
			if (!place || !poolEnabled(dir)) {
				const due = cars.filter(c => !c.life.notice?.todo?.done.placed && !c.life.notice?.todo?.acceptance);
				if (waitingForLead || !due.length || acceptanceAction(facts, [], now).kind !== 'post') continue;
				const body = `No project pool available. Place this acceptance directly.\n${bodyOf(key, due, missing)}`;
				const head = d.head?.(), fallback = head && head !== workspace ? d.tower(head) : undefined;
				// A vanished workspace's mailbox can still queue a message. Prefer a live head to that queue.
				const live = fallback && await d.intercom()?.listSessions().catch(() => undefined);
				const gone = live && !live.some(s => s.id === tower) && live.some(s => s.id === fallback);
				const destinations = new Set([...(to !== tower ? [to] : []), ...(!gone ? [tower] : []), ...(fallback ? [fallback] : [])]);
				for (const target of destinations) if (await tell(end, target === place?.lead ? tower : target, target, body, `${event}:${due[0]!.id}:${target}`)) {
					for (const c of due) mark(c, 'placed', `direct:${target}`);
					break;
				}
				continue;
			}
			const pool = poolKey(place.checkout), batches = batchesOf(dir, pool, event, cars);
			const action = acceptanceAction(facts, batches, now);
			if (action.kind === 'post' || action.kind === 'extend') {
				const prior = action.kind === 'extend' ? batches.find(b => b.id === action.item) : undefined;
				const covered = subset([...(prior?.ids ?? []), ...action.ids]), body = bodyOf(key, covered, action.missing);
				const data = { authors, receipts: covered.map(c => c.id), targets: [...new Set(covered.flatMap(targetsOf))] };
				if (prior) {
					const changed = updateItem(dir, prior.pool, prior.id, undefined, it => {
						if (it.state !== 'open' || it.claim || !isDispatched(it) || it.dispatch.held || it.dispatch.withdrawn || it.dispatch.body !== prior.item!.dispatch.body) return;
						const dispatch = { ...it.dispatch, ...data, body };
						return { ...it, dispatch, task: dispatchTask(dispatch, place.checkout, it.task) };
					});
					if (!changed || !isDispatched(changed)) continue;
					Object.assign(prior, batch(prior.pool, changed, cars));
				} else {
					const made = newDispatch({ event: batches.length ? supplement(event, action.ids[0]!) : event, tower, requester: { id: tower, tower: true, workspace }, body, project: pool.project, cwd: place.checkout, now: Math.min(...covered.map(c => Date.parse(c.end.at))), uid: newUid() });
					Object.assign(made.dispatch, data);
					const { item } = postItemOnce(dir, made);
					if (!isDispatched(item) || item.dispatch.event !== made.dispatch.event) throw new Error(`Another pool item occupies ${made.id}`);
					batches.push(batch(pool.key, item, cars));
				}
			}
			for (const b of batches) {
				const covered = subset(b.ids), { item, id, since } = b;
				if (!covered.length || covered.every(c => closed(c.life.notice?.todo?.acceptance))) continue;
				const dropped = b.state === 'archived' || b.state === 'dropped';
				if (dropped && waitingForLead) continue;
				if (dropped && !await tell(end, tower, to, `Acceptance ${id} for ${key} was ${b.state}. No replacement was posted.`, `${id}:closed`)) continue;
				const failed = dropped || b.state === 'held' || item?.dispatch.returned?.giveBack;
				const late = b.state === 'waiting' && (b.reminded || now - since >= LATE);
				const status: Acceptance = { item: id, state: dropped ? 'failed' : b.state === 'done' ? 'accepted' : b.state === 'claimed' ? 'checking' : failed ? 'failed' : 'waiting', since, by: item?.claim?.by ?? item?.last?.by, ...(late && { late: true }), ...(dropped && { closed: true }) };
				for (const c of covered) {
					const previous = c.life.notice?.todo?.acceptance;
					if (!previous || previous.item !== id || previous.state !== status.state || previous.by !== status.by || previous.since !== since || previous.late !== status.late || previous.closed !== status.closed) d.book.updateTodo(project, c.life.key, c.end, t => { t.acceptance = status; t.done.then = { at: iso(now), how: id }; });
				}
				if (!item || b.state !== 'waiting' || waitingForLead) continue;
				if (action.kind === 'remind' && action.item === id && await tell(end, tower, to, `Unclaimed for two hours: acceptance of ${key} (${id}). Assign one independent acceptor.`, `${id}:late`)) for (const c of covered) mark(c, 'late', to);
				const round = item.dispatch.round, placed = `${round}:${to}:${digest(b.ids.join())}`;
				if (covered.every(c => c.life.notice?.todo?.done.placed?.how === placed)) continue;
				const offer = pendingOffer(item.dispatch), dlv = (target: string) => digest(`${id}:${round}:${target}`);
				if (offer && offer.to !== to && offer.dlv !== dlv(offer.to)) continue;
				const changed = updateItem(dir, b.pool, id, undefined, it => {
					if (!isDispatched(it) || it.state !== 'open' || it.dispatch.held || it.dispatch.withdrawn || it.dispatch.round !== round || pendingOffer(it.dispatch)?.dlv !== offer?.dlv) return;
					const next = offer && offer.to !== to ? withOutcome(it, 'failed', now, 'lead changed') : it;
					return to === tower || offer?.to === to ? next : withOffer(next, { to, at: now, by: 'sb', tower, dlv: dlv(to) });
				});
				if (!changed) continue;
				const text = `${failed ? `Acceptance returned: ${item.dispatch.returned?.why}. Decide the next step.` : 'Acceptance due.'} ${to === tower ? `Place existing dispatch ${id} with one independent main; do not post a second item.` : `Claim pool item ${id} and delegate, or pass it to one independent main.`}\n${item.dispatch.body}`;
				if (await tell(end, tower, to, text, `${id}:${placed}`, { item: id, dlv: pendingOffer(changed.dispatch!)?.dlv ?? dlv(to) })) for (const c of covered) mark(c, 'placed', placed);
			}
		} catch (error) { fail(key, error); }
	}
}
