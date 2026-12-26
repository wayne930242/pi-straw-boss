import { createHash } from 'node:crypto';
import { stamp } from '../header.ts';
import { dispatchId, isDispatched, newDispatch, pendingOffer, withOffer, withOutcome } from '../pool/dispatch.ts';
import { findItem, newUid, poolEnabled, poolKey, postItemOnce, readItem, updateItem } from '../pool/store.ts';
import { roleFiles, settleCarRole } from '../roles.ts';
import { idOfFile } from '../stragglerscan.ts';
import { type Acceptance, type CarFile, endOf, receiptId, type StateEntry } from '../train/cars.ts';
import { isCode } from '../train/spec.ts';
import type { NoticeDeps } from './carnotices.ts';
import type { TodoLife } from './cartodos.ts';
import { iso } from './phrase.ts';

const LATE = 2 * 3600000;
const digest = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const train = (f: CarFile) => endOf(f)?.carrier ?? f.states[0]?.train;
const title = (f: CarFile) => `${f.app} ${f.car.tickets.join(', ')} (${f.car.head})`;
interface Landed { life: TodoLife; end: StateEntry }
const instructions = 'Give the whole landing to one main or subagent who wrote none of these cars. Record passing evidence for every step and target on the claimed todo. On failure return the item with observations for the lead. Ask the boss here or in the lead tab. No new deploy or customer-ticket permission; only the work order writer closes its tickets.';
function bodyOf(project: string, code: string, cars: Landed[]) {
	return [`Accept ${project} train ${code}`, instructions, 'check: independent acceptance with evidence for each target', ...cars.flatMap(({ life: { file }, end }) => [
		`${title(file)} as ${String(end.commit)}; ${end.version ?? end.reason}; targets: ${Array.isArray(end.verified) && end.verified.length ? end.verified.join(', ') : 'base only'}`,
		`Author: ${file.coordinator}; handoff: ${file.handoff}`, ...file.then!.map(step => `- ${step}`),
	])].join('\n');
}

/** Reconcile from the book, not just the pending notices. The train may already have passed its notice gate when the server stops. */
export async function carDuty(d: NoticeDeps) {
	const dir = d.stateDir, route = d.duty;
	if (!dir || !route) return;
	const { lives } = d.book.todoRead(), ended = lives.flatMap(life => {
		const end = endOf(life.file);
		return life.file.handoff && end ? [{ life, end }] : [];
	});
	if (!ended.length) return;
	const now = d.now(), groups = new Map<string, Landed[]>(), open = new Set<string>();
	for (const f of [...lives.map(l => l.file), ...d.book.heldCars().map(l => l.file)]) if (!endOf(f)) open.add(`${f.project}/${train(f)}`);
	const roles = ended.every(c => c.life.notice?.todo?.done.released) ? [] : (await roleFiles(dir)).filter(r => r.record.ended?.reason === 'handed-over-car');
	const mark = ({ life, end }: Landed, step: 'placed' | 'late' | 'rework' | 'released', how: string) => d.book.updateTodo(life.project, life.key, end, t => { t.done[step] = { at: iso(now), how }; });
	const tell = async (end: StateEntry, tower: string, to: string, text: string, key: string, item?: string) => {
		const { by } = end, target = to === tower;
		const message = stamp({ from: { name: by.name, id: by.session, role: by.role }, kind: target ? 'call_tower' : item ? 'dispatch' : 'car_notice', ...(item && !target && { item, dlv: digest(key) }), scope: target ? 'tower' : 'session', to: [{ name: target ? 'tower' : to, id: to, role: target ? 'tower' : 'session' }], reply: false, ...(target && { why: 'blocked' }) }, text);
		const sent = await d.intercom()?.send(to, { messageId: `car-duty-${digest(key)}`, text: message }).catch(() => undefined);
		return sent?.delivered === true && (target || sent.delivery === 'socket_delivered');
	};
	for (const car of ended) {
		const { life, end } = car, { file, project } = life, who = file.coordinator, key = `${project}/${train(file)}`;
		const role = roles.find(({ record }) => idOfFile(record.file) === who && record.ended?.cars?.includes(receiptId(file)));
		const back = end.state !== 'landed' && !d.todos?.replaced(end);
		const existing = back && !life.notice?.todo?.done.rework ? d.item?.(file) : undefined;
		const reason = `${title(file)} ${end.state}: ${end.reason}${end.evidence ? `; evidence: ${end.evidence}` : ''}.`;
		const repair = existing ? `Check the current claim on pool item ${existing.id} with the lead before repairing. Do not start a second copy.` : 'Repair it and send a new slip unless the lead reassigns it.';
		// A wrap in progress can write its retained role just after this look. Retry until the quit has had time to drain.
		if (role && settleCarRole(dir, role.record.file, who, receiptId(file), now, back ? `${reason} ${repair}` : undefined)) mark(car, 'released', back ? 'wake' : 'ended');
		else if (!role && !life.notice?.todo?.done.released && now - Date.parse(end.at) > 300000) mark(car, 'released', 'no role');
		if (end.state === 'landed') {
			if (file.then?.length && isCode(train(file))) groups.set(key, [...(groups.get(key) ?? []), car]);
			continue;
		}
		if (life.notice?.todo?.done.rework) continue;
		if (!back) { mark(car, 'rework', 'replaced'); continue; }
		if (!end.by.workspace) continue;
		const tower = d.tower(end.by.workspace), lead = (await route(project, end.by.workspace))?.lead, to = lead ?? tower;
		if (await tell(end, tower, to, `Rework belongs to you. ${reason} ${existing ? `Place existing pool item ${existing.id}; do not duplicate it. ` : ''}Author ${who}${role ? ' is being reopened' : ' may already be working on it'}; check before assigning another repair.`, `back:${receiptId(file)}:${end.at}`)) mark(car, 'rework', to);
	}
	for (const [key, cars] of groups) {
		if (open.has(key)) continue;
		const { life, end } = cars[0]!, { project, file } = life, code = String(train(file)), workspace = end.by.workspace ?? file.states[0]?.by.workspace;
		if (!workspace || cars.every(c => c.life.notice?.todo?.acceptance?.state === 'accepted')) continue;
		const place = await route(project, workspace);
		if (!place) continue;
		const authors = [...new Set(lives.filter(l => l.project === project && train(l.file) === code && endOf(l.file)?.state === 'landed').map(l => l.file.coordinator))];
		const tower = d.tower(workspace), to = place.lead && !authors.includes(place.lead) ? place.lead : tower;
		const event = `landing:${key}`, id = dispatchId(event), body = bodyOf(project, code, cars);
		const at = Math.max(...cars.map(c => Date.parse(c.end.at))), saved = life.notice?.todo;
		if (!poolEnabled(dir)) {
			if (saved?.done.placed?.how !== to && await tell(end, tower, to, `Pool disabled. Place this acceptance directly.\n${body}`, `${event}:${to}`)) for (const car of cars) mark(car, 'placed', to);
			continue;
		}
		const pool = poolKey(place.checkout);
		let poolId = pool.key, item = readItem(dir, poolId, id);
		if (!item) {
			// A new duty can sit in another checkout. Never post the train twice.
			const prior = findItem(dir, id);
			if (prior) { poolId = prior.key; item = prior.item; }
		}
		if (!item) {
			const made = newDispatch({ event, tower, requester: { id: tower, tower: true, workspace }, body, project: pool.project, cwd: place.checkout, now: at, uid: newUid() });
			made.dispatch.authors = authors;
			item = postItemOnce(dir, made).item;
		}
		if (!isDispatched(item) || item.dispatch.event !== event) throw new Error(`Another pool item occupies ${id}`);
		const waiting = item.state === 'open', failed = item.dispatch.returned?.giveBack || item.state === 'dropped';
		const since = item.claim?.at ?? item.last?.at ?? (failed ? item.dispatch.returned?.at : undefined) ?? at;
		const late = waiting && now - since >= LATE;
		const status: Acceptance = { item: id, state: item.state === 'done' ? 'accepted' : item.claim ? 'checking' : failed ? 'failed' : 'waiting', since, by: item.claim?.by ?? item.last?.by, ...(late && { late: true }) };
		for (const c of cars) {
			const previous = c.life.notice?.todo?.acceptance;
			if (!previous || previous.state !== status.state || previous.by !== status.by || previous.since !== since || previous.late !== status.late) d.book.updateTodo(project, c.life.key, c.end, t => { t.acceptance = status; t.done.then = { at: iso(now), how: id }; });
		}
		if (!waiting || item.dispatch.held || item.dispatch.withdrawn) continue;
		const round = item.dispatch.round, placed = `${round}:${to}`, prior = saved?.done.placed?.how;
		if (late && !saved?.done.late && await tell(end, tower, to, `Unclaimed for two hours: acceptance of ${key} (${id}). Assign one independent acceptor.`, `${event}:late`)) for (const c of cars) mark(c, 'late', to);
		if (prior !== placed) {
			const offer = pendingOffer(item.dispatch);
			// Do not displace somebody the lead has already chosen and offered the item to.
			if (offer && offer.to !== to && offer.dlv !== digest(`${event}:${round}:${offer.to}`)) continue;
			const changed = updateItem(dir, poolId, id, undefined, it => {
				if (!isDispatched(it) || it.state !== 'open' || it.dispatch.round !== round || pendingOffer(it.dispatch)?.dlv !== offer?.dlv) return;
				const next = offer && offer.to !== to ? withOutcome(it, 'failed', now, 'lead changed') : it;
				return to === tower || offer?.to === to ? next : withOffer(next, { to, at: now, by: 'sb', tower, dlv: digest(`${event}:${placed}`) });
			});
			if (!changed) continue;
			const text = `${failed ? `Acceptance returned: ${item.dispatch.returned?.why}. Decide the next step.` : 'Acceptance due.'} ${to === tower ? `Place existing dispatch ${id} with one independent main; do not post a second item.` : `Claim pool item ${id} and delegate, or pass it to one independent main.`}\n${body}`;
			if (await tell(end, tower, to, text, `${event}:${placed}`, id)) for (const c of cars) mark(c, 'placed', placed);
		}
	}
}
