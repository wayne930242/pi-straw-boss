import { settleReleases } from '../pool/releases.ts';
import { createHash } from 'node:crypto';
import type { MainCap } from '../capacity.ts';
import { CLOSEOUT_MS } from '../closeoutrule.ts';
import { lineageFiles } from '../ownersources.ts';
import { lineageOf } from '../pool/lineage.ts';
import type { Item } from '../pool/rule.ts';
import { poolKey } from '../pool/store.ts';
import { parseLinks } from '../pool/links.ts';
import { circles, circleText, waitGraph } from '../pool/waitcircle.ts';
import { mayRead } from '../pool/dispatch.ts';
import type { PoolRound } from '../pool/round.ts';
import { idOfFile } from '../stragglerscan.ts';
import type { CarFile } from '../train/cars.ts';
import { checkoutProject } from '../train/appsconfig.ts';
import type { poolSent } from './poolsent.ts';
import type { CarBook } from './carbook.ts';
import type { Slip } from './carplace.ts';
import { ticketProgress } from './waitresolve.ts';
import { backTodo } from './carfate.ts';
import { resolveWaiters, type Waiter } from './waiters.ts';
import { endText, type Fact } from './waitresolve.ts';
import { canNudge, nudgeBook } from './waitnudge.ts';
import { parkedListsApart, type Seek, todoSeeker } from './todoseek.ts';
import { changePark, parkedRoles } from '../roles.ts';
import { readLedger } from '../revive.ts';
import { waitBox } from './waitbox.ts';
import { sameTicket } from '../owner.ts';
import { NO_RETURN } from '../todo/deadline.ts';
import { blockerOwners } from './waitowner.ts';
import { standing as paused } from '../waitparking.ts';

export interface WaitDelivery {
	live: ReadonlySet<string>;
	lead?(project: string): Promise<string | undefined>;
	/** `calm`: a note for its next turn. */ tell(session: string, text: string, key: string, calm?: true): Promise<boolean>;
	tower(workspace: string | undefined, text: string, key: string): Promise<boolean>;
}
export interface WaitDeps {
	stateDir: string; now(): number; log?(event: string, facts: Record<string, string>): void; waitCars?(): readonly CarFile[];
	waitDelivery?(): Promise<WaitDelivery | undefined>;
	/** With the project key, only a workspace tower serving that project can take this reminder. */
	tellTower?(workspace: string | undefined, text: string, key: string, projectKey?: string): Promise<boolean>;
	/** A session's folder, by which its project's lead is found. */
	cwdOf?(session: string): string | undefined;
	/** Whether a session clears its waits on landed cars and ended trains itself, and wakes when that lets a todo go on (cartodos.ts). */
	settles?(session: string): boolean;
	/** Every slip that counts, with its sender. */
	slips?(): readonly Slip[];
	/** Where the car of a `car:` link is (carbook.ts). */
	fate?(link: string): ReturnType<CarBook['fate']>;
	/** Where the work of a todo handed over with its cars is, and whose list has it. */
	todoFate?(ref: string): ReturnType<CarBook['todoFate']>;
}
const HOUR = 3_600_000, DAY = 24 * HOUR, WEEK = 7 * DAY, SOUGHT_MS = 10 * 60_000;
const taskKey = (w: { id: number; uid?: string }) => w.uid ?? `#${w.id}`;
/** Claim files deliberately carry satisfied prerequisites. They are not new wakes for the holder or its tower. */
function beforeClaim(w: Waiter, link: string) {
	const item = w.item ?? w.held;
	if (!item?.claim) return false;
	if (link.startsWith('time:')) return w.until !== undefined && w.until <= item.claim.at;
	// A live item or ticket can satisfy the claim before the first watch records its proof.
	if (item.claim.inherited) return item.claim.inherited.includes(link);
	const proof = item.reached?.[link]; // Older claims have no snapshot.
	return proof?.state === 'landed' && proof.at !== undefined && Date.parse(proof.at) <= item.claim.at;
}
function ticketStart(w: Waiter, link: string) {
	const item = w.item ?? w.held;
	if (w.since?.[link] !== undefined) return w.since[link];
	if (!item) return w.indexedAt ?? 0;
	return item.claim?.at ?? item.history.findLast(h => h.what === 'ticket wait' && h.why?.split(' ').includes(link))?.at ?? item.posted.at;
}
export function createWaitWatch(d: WaitDeps, sent: ReturnType<typeof poolSent>) {
	const projects = new Map<string, string | undefined>();
	let caps: readonly MainCap[] = [], items: readonly Item[] = [], again = false, minute = false, running: Promise<void> | undefined;
	let reading: PoolRound | undefined;
	/** What the lists said of a todo no live main knows; asked of them again after ten minutes. */
	const sought = new Map<string, { at: number; answer: Awaited<ReturnType<Seek>> }>();
	const seeker = (snapshot: readonly MainCap[], now: number): Seek => {
		const ask = todoSeeker(d.stateDir, s => snapshot.some(c => c.session === s));
		// One that a live main has open will end anew: what its list said before is then no answer.
		const open = new Set(snapshot.flatMap(c => c.waitTodos?.flatMap(t => [`${c.session.slice(0, 8)}#${t.id}`, ...(t.uid ? [t.uid] : [])]) ?? []));
		for (const [ref, x] of sought) if (now - x.at >= SOUGHT_MS || now < x.at || open.has(ref)) sought.delete(ref);
		return async ref => { const had = sought.get(ref); if (had) return had.answer; const answer = await ask(ref); sought.set(ref, { at: now, answer }); return answer; };
	};
	const look = async () => {
		const snapshot = caps, pool = items, periodic = minute, round = reading;
		minute = false;
		reading = undefined; // a subsequent car kick takes its own fresh reading
		const now = d.now(), cutoff = now - WEEK, expired = periodic && snapshot.length ? Object.entries(sent.marks).flatMap(([k, at]) => k.startsWith('wake:') && at <= cutoff ? [k] : []) : [];
		if (periodic) await settleReleases(d.stateDir, now);
		else await Promise.resolve(); // leave the car setter before resolving the snapshot
		// The mains sb put away (waitparking.ts `putAway`): closed, with waits that stand. One that is open again counts until its welcome has arrived. parkwatch.ts wakes them when a wait of theirs ends or falls due, so nothing of that is said here.
		const away = new Map(parkedRoles(d.stateDir, now).map(r => [r.park.session, r])), asleep = away.size ? (await parkedListsApart(d.stateDir)).filter(c => away.has(c.session)) : [];
		const lists = [...snapshot.filter(c => !away.has(c.session)), ...asleep];
		const cars = lists.some(c => c.waits?.length) || pool.some(i => i.waitsOn?.length || i.after?.length) ? d.waitCars?.() ?? [] : [];
		let files: ReturnType<typeof lineageFiles> | undefined;
		const routes = () => files ??= lineageFiles(d.stateDir);
		const waiters = await resolveWaiters(d.stateDir, snapshot, pool, cars, now, async (a, b) => {
			const memo = await routes();
			return lineageOf(d.stateDir, a, memo).at(-1) === lineageOf(d.stateDir, b, memo).at(-1);
		}, round, d.todoFate, seeker(snapshot, now), lists);
		const progress = ticketProgress(cars);
		// Train books use the checkout's configured project name, not its path. Never read apps.json on a car kick.
		if (periodic) {
			projects.clear();
			for (const w of waiters) if (w.item && !projects.has(w.item.project) && w.links.some(l => l.startsWith('ticket:'))) {
				const name = checkoutProject(w.item.project);
				projects.set(w.item.project, name.ok ? name.project : undefined);
			}
		}
		// Two writes at once, and waits from before the rule, can still close a circle.
		const heirs = periodic && asleep.length ? await routes() : undefined;
		const rings = periodic ? circles(waitGraph(lists, pool, head => backTodo(d.stateDir, head), s => heirs ? lineageOf(d.stateDir, s, heirs).at(-1)! : s)) : [];
		const due = rings.length > 0 || waiters.some(w => canNudge(w) || w.links.some(l => w.facts.get(l)?.state !== 'open' || w.facts.get(l)?.unmet || progress.has(l))) || (periodic && Object.entries(sent.marks).some(([k, at]) => k.startsWith('nudge:') && at <= cutoff));
		if (!expired.length && (!due || !d.waitDelivery)) return;
		const routing = await routes(), chains = new Map<string, string[]>();
		const lineage = (id: string) => { let chain = chains.get(id); if (!chain) chains.set(id, chain = lineageOf(d.stateDir, id, routing)); return chain; };
		const headOf = (session: string) => lineage(session).at(-1)!;
		const recoverable = new Set(routing.records.map(r => idOfFile(r.record.file)));
		for (const { record } of routing.closeouts) if (now - record.at <= CLOSEOUT_MS) recoverable.add(record.main.session);
		const mayForget = (session: string) => snapshot.length > 0 && !recoverable.has(session) && !recoverable.has(headOf(session));
		if (expired.length) {
			const active = new Set(waiters.map(w => `${headOf(w.session)}:${taskKey(w)}`));
			const stale = expired.filter(k => {
				const [, session, task] = k.split(':'); if (!session) return false;
				return mayForget(session) && !active.has(`${headOf(session)}:${task}`);
			});
			for (const k of stale) delete sent.marks[k];
			if (stale.length) await sent.save(); // persists even when pool offers are disabled
		}
		if (!due || !d.waitDelivery) return;
		const prior = new Map<string, Set<string>>();
		for (const mark of Object.keys(sent.marks)) if (mark.startsWith('wake:')) { const [, session, task] = mark.split(':'); if (session && task) { if (!prior.has(task)) prior.set(task, new Set()); prior.get(task)!.add(session); } }
		const nudges = nudgeBook(sent, now, lists, headOf, mayForget);
		const owner = blockerOwners(d.stateDir, snapshot, pool, now, lineage);
		/** Who has the work though its own date is still ahead: nobody is reminded of it then, but somebody has it. */
		const holder = blockerOwners(d.stateDir, snapshot, pool, NO_RETURN, lineage);
		/** A parked owner is not reminded, and its waiter not told that nobody answers: its todos all wait, so it could do nothing for being woken, and the end of its own wait or its date opens it. One that could not be reopened will not come by itself, and one the boss paused comes when he continues it. */
		const resting = (session: string) => { const r = away.get(headOf(session)); return !!r && (!r.park.failed || !!r.park.byBoss); };
		/** A ticket on the list of a parked main: its capacity file, which would say so, went with the tab. */
		const carried = (l: string) => l.startsWith('ticket:') && [...away.values()].some(r => r.park.tickets.some(t => sameTicket(t, l.slice(7))));
		let delivery: WaitDelivery | undefined, dirty = false;
		const workspaceOf = (session: string) => [...lineage(session)].reverse().map(id => routing.records.find(r => idOfFile(r.record.file) === id)?.record.workspace ?? routing.closeouts.find(r => r.record.main.session === id)?.record.main.workspace).find(Boolean);
		const box = waitBox(workspaceOf, s => away.has(s) ? 'is parked and could not be reopened' : 'is not live'), queued = new Set<string>(), mark = (k: string) => sent.marks[k] ?? box.at(k) ?? (queued.has(k) ? now : undefined), stamp = (k: string, at = d.now()) => () => { sent.marks[k] = at; };
		/** One main's trouble is logged, and the others hear what is theirs. */
		const trouble = (event: string, of: string, error: unknown) => d.log?.(event, { of: of.slice(0, 8), error: String(error).slice(0, 200) });
		/** The lead of a project. Without an answer there is none for this look. */
		const leadOf = async (project: string, of: string) => { try { return await delivery!.lead?.(project); } catch (error) { trouble('wait-lead-unread', of, error); return undefined; } };
		/** What a main sb put away has to act on though none of its links ended: it goes on the park record, whose sweep opens the tab, as the one reason of that wake. */
		const wakes = new Map<string, { why: string[]; advice: Set<string>; ends: string[] }>();
		function wakeAll() {
			for (const [session, { why, advice, ends }] of wakes) {
				const r = away.get(session)!;
				// One that is being woken already is told once it is open, as any main.
				try { changePark(d.stateDir, r.file, r.ended.at, p => (p.wake || p.failed ? p : { ...p, wake: why.join('; '), advice: [...advice].join(' '), ends, wakeAt: now, unmet: true })); } catch (error) { trouble('wait-told-not', session, error); }
			}
		}
		const endKey = (w: Waiter, l: string, state: string) => `${w.item?.state === 'open' ? `${w.item.id} ` : ''}${l} ${state}`;
		/** The ends a main that came back was told in the welcome of its last pause: they are not said again. */
		const welcomes = new Map<string, { at: number; ends: string[] } | undefined>();
		function welcomed(session: string, w: Waiter, l: string, state: string) {
			if (!welcomes.has(session)) {
				const file = routing.records.find(r => idOfFile(r.record.file) === session)?.record.file, last = file && readLedger(d.stateDir, file).parkedDelivery;
				welcomes.set(session, last && last.at !== undefined && last.ends ? { at: last.at, ends: last.ends } : undefined);
			}
			const told = welcomes.get(session);
			return !!told && (l.startsWith('time:') ? told.ends.includes('time') && w.until! <= told.at : told.ends.includes(endKey(w, l, state)) && (w.since?.[l] ?? 0) <= told.at);
		}
		const seenUnmet = new Set<string>(), settled = new Set<string>(), lates = new Map<string, { target: string; link: string; owner?: string; rows: { w: Waiter; label: string }[] }>();
		/** Each main in a circle hears of it once, and all of them who cuts it, so that neither both wait for the other nor both cut. */
		function sayCircles() {
			const standing = new Set<string>();
			for (const c of rings) {
				// The todos keep their uid over a handover, so the circle stays the same one.
				const id = createHash('sha256').update(c.nodes.map(n => n.uid ?? n.item ?? `${headOf(n.session!)}#${n.id}`).sort().join(' ')).digest('hex').slice(0, 16), told = Object.keys(sent.marks).filter(k => k.startsWith(`circle:${id}:`));
				for (const k of told) standing.add(k);
				const poster = c.cut.item && pool.find(i => i.id === c.cut.item)?.posted.by, cutter = c.cut.session ? headOf(c.cut.session) : poster?.startsWith('session:') ? headOf(poster.slice(8)) : undefined;
				const dated = c.nodes.filter(n => n.until !== undefined && n.until > now), cut = c.cut.item ? `pool item ${c.cut.item}` : `#${c.cut.id}`;
				const until = dated.length ? ` ${dated.map(n => n.item ? `Pool item ${n.item}` : `#${n.id} of main ${n.session!.slice(0, 8)}`).join(', ')} also has a date, so the circle loosens by itself on ${new Date(Math.min(...dated.map(n => n.until!))).toISOString().slice(0, 16)}Z at the earliest.` : '';
				const heard = (main: string) => mark(`circle:${id}:${main}`) !== undefined || told.some(k => headOf(k.split(':')[2]!) === main && now - sent.marks[k]! < DAY);
				if (c.cut.parked) { // so is everyone else who could cut it
					const k = `circle:${id}:${cutter}`;
					if (!heard(cutter!)) box.tower(workspaceOf(cutter!), { key: k, text: `waits in a circle among parked mains: ${circleText(c)}. Each waits for the next, so none is ever woken. ${((r) => !!r && paused(r.park))(away.get(cutter!)) ? `The boss paused main ${cutter!.slice(0, 8)}: ask him to continue it, then have it change` : `Wake main ${cutter!.slice(0, 8)} and have it change`} the wait of its ${cut}.${until}`, done: stamp(k, now) }, now);
					continue;
				}
				// A main put away hears nothing before it is woken, and has nothing to do about this circle.
				for (const main of new Set([...c.nodes.flatMap(n => n.session && !n.parked ? [headOf(n.session)] : []), ...(cutter ? [cutter] : [])])) {
					if (heard(main)) continue;
					const order = main === cutter ? `You cut it: the wait of your ${cut} was set last${c.link ? ` (${c.link})` : ''}. Change that wait, or clear it only if the work can go on without the other.` : cutter ? `Main ${cutter.slice(0, 8)} cuts it at its ${cut}. Leave your wait as it is.` : `Its last wait is that of ${cut}: change it with pool wait.`, k = `circle:${id}:${main}`;
					box.main(main, 'Main', '', { key: k, text: `waits in a circle: ${circleText(c, main)}. Each waits for the next, so none can end. ${order}${until}`, done: stamp(k, now) }, now);
				}
			}
			// Told anew only when the same circle is closed again, not when a main's file was away for a look.
			for (const [k, at] of Object.entries(sent.marks)) if (k.startsWith('circle:') && !standing.has(k) && now - at >= DAY) { delete sent.marks[k]; dirty = true; }
		}
		/** First the waiter, at the next look its project's lead, else the tower: one line each, and no reminder after it. */
		async function sayLate({ target, link, owner, rows }: { target: string; link: string; owner?: string; rows: { w: Waiter; label: string }[] }) {
			const item = rows[0]!.w.item;
			for (const to of ['waiter', 'lead'] as const) {
				const words = rows.flatMap(({ w, label }) => { const word = nudges.late(w, link, !!owner); return word?.to === to ? [{ ...word, label }] : []; });
				if (!words.length) continue;
				const labels = words.map(x => x.label).join(', '), has = words.length > 1 ? 'have' : 'has', since = Math.min(...words.map(x => x.since)), day = new Date(since).toISOString().slice(0, 16).replace('T', ' ');
				const who = owner ? `its owner ${owner.slice(0, 8)} was reminded three times` : 'sb found no holder for it in the todo lists, claims and pool of this computer; a person or another computer may have it';
				const note = { key: `late:${target}:${labels}:${link}:${since}:${to}`, done: () => { for (const word of words) word.done(); }, text: to === 'waiter'
					? `${labels} ${has} waited on ${link} since ${day} UTC; ${who}. sb reminds no more. Ask where that work stands, then keep this wait, or set one that will end.`
					: `${labels} of main ${target.slice(0, 8)}${away.has(target) ? ' (parked)' : ''} ${has} waited on ${link} since ${day} UTC; ${who}. Find out who has it, or have the wait changed.` };
				if (to === 'waiter') { box.main(target, 'Waiter', '', note, now); continue; }
				const folder = item?.project ?? away.get(target)?.park.cwd ?? d.cwdOf?.(target), lead = folder ? await leadOf(item ? folder : poolKey(folder).project, target) : undefined;
				if (lead && lead !== target && delivery!.live.has(lead) && (!item || mayRead(item, { id: lead }, lineage))) box.main(lead, 'Lead', '', note, now);
				else box.tower(workspaceOf(target), note, now);
			}
		}
		for (const w of waiters) {
			const chain = lineage(w.session), target = chain.at(-1)!, task = taskKey(w);
			// A stale predecessor cap may still have guesses from prose. Only explicit conditions cross the handoff.
			if (w.inferred && target !== w.session) w.links = w.links.filter(l => l.startsWith('time:'));
			const aliases = [...new Set([w.session, target, ...(prior.get(task) ?? [])])].filter(s => lineage(s).at(-1) === target);
			const key = (s: string, link: string, state: string) => `wake:${s}:${task}:${link}:${state}`;
			const held = w.item ?? w.held, claim = held?.claim;
			const last = (link: string, state: string) => {
				const at = aliases.reduce((at, s) => Math.max(at, mark(key(s, link, state)) ?? -Infinity), -Infinity);
				// Only a new wait on the current copy can supersede a claim-time receipt.
				if (state === 'landed' && claim?.inherited && at === claim.at && held?.waitsOn?.includes(link) && !claim.inherited.includes(link)) return -Infinity;
				return at;
			};
			/** The word that ends a wait, told to a predecessor alone: the main that has it now hears it too, once, if the wait still stands a day later. */
			const unheard = (link: string, state: string, at: number) => at !== -Infinity && !w.item && !w.held && !w.inferred && mark(key(target, link, state)) === undefined && now - at >= DAY;
			// An item has its own proofs. A todo can outlive the car book or the closure index too.
			const landed = (l: string) => {
				const fact = w.facts.get(l)!;
				if (w.item || fact.state !== 'open' || fact.knownOpen) return fact.state === 'landed';
				return last(l, 'landed') > Math.max(last(l, 'ambiguous'), last(l, 'returned'), last(l, 'dropped'));
			};
			const reached = w.links.filter(landed).length, pause = away.get(target)?.park;
			const label = w.item?.id ?? `todo #${w.id}`, all = reached === w.links.length;
			// A todo's date beside its links is the latest time to look, not a second condition. A pool item, and the copy a claim made of one, keeps both: its date may be an approval's.
			const early = !all && !w.inferred && !w.item && !w.held && !w.poolCopy && w.links.some(l => !l.startsWith('time:')) && w.links.every(l => l.startsWith('time:') || landed(l));
			// A store writer can also put prose directly in local.waits rather than in the moved todo.
			const needsAnswer = (link: string) => !link.startsWith('time:') && !landed(link) && (link.startsWith('wait:') || !parseLinks(link));
			const approval = w.item?.state === 'open' && w.links.some(needsAnswer);
			if (approval && w.item && (w.until === undefined || w.until <= now)) {
				// A date is a reminder, not an answer. Without a date the first look is the reminder.
				// Its own receipt: an older sb may have told the poster "time reached". An undated wait: link asks its own question.
				const l = `time:${w.until ?? ['undated', ...w.links.filter(x => x.startsWith('wait:') && needsAnswer(x))].join('+')}`, k = (role: string) => key(target, l, role);
				const text = `${label}:${w.until === undefined ? '' : ` time reached (${new Date(w.until).toISOString()}).`} Still waiting for approval; the item stays blocked.`;
				delivery ??= await d.waitDelivery();
				if (!delivery) return nudges.finish(false);
				const lead = last(l, 'lead') === -Infinity ? await leadOf(w.item.project, target) : undefined, asked = last(l, 'approval') !== -Infinity, note = (role: string, done = stamp(k(role))) => ({ key: k(role), text, done });
				const reads = lead !== undefined && delivery.live.has(lead) && mayRead(w.item, { id: lead }, lineage);
				if (w.session && !asked) box.main(target, 'Waiter', '', { ...note('approval', () => { stamp(k('approval'))(); stamp(k('landed'))(); if (reads && lead === target) stamp(k('lead'))(); }), quiet: true }, now);
				if (last(l, 'lead') === -Infinity) {
					if (reads && lead === target) { if (asked) { stamp(k('lead'))(); dirty = true; } }
					else if (reads) box.main(lead, 'Lead', '', { ...note('lead'), quiet: true }, now);
					else if (!delivery.live.has(target) && !asked && last(l, 'tower') === -Infinity) {
						const project = poolKey(w.item.project).key;
						box.tower(undefined, note('tower'), now, { id: project, tell: (words, id) => d.tellTower?.(undefined, words, id, project) });
					}
				}
			}
			const ends: { l: string; k: string; detail: string; state: Fact['state'] }[] = [];
			for (const l of w.links) {
				const f = w.facts.get(l)!;
				if (!l.startsWith('time:') && !w.inferred && !f.unknown && !f.unmet) {
					// The target is there: a dead end told before is over. The end of one that is open again still counts as told for a wait that stood all along; a wait set after that word has its own end to come.
					settled.add(`${task}:${l}`);
					const over = ['unmet', ...(f.knownOpen && !held ? ['landed', 'dropped', 'returned'] : [])], set = w.since?.[l] ?? -Infinity;
					for (const s of aliases) for (const state of over) { const k = key(s, l, state), at = sent.marks[k]; if (at !== undefined && (state === 'unmet' || set > at)) { delete sent.marks[k]; dirty = true; } }
				}
				if (f.state === 'open') {
					const open = !landed(l), nudge = open && nudges.due(w, l);
					if (nudge) {
						delivery ??= await d.waitDelivery();
						if (!delivery) return nudges.finish(false);
						const to = await owner(w, l, delivery.live);
						if (to && !resting(to) && (!l.startsWith('todo:') || headOf(to) !== target)) nudge(to);
					}
					if (!w.session) continue;
					if (open && f.unmet && !w.inferred) cannotEnd(l, f.unmet);
					else if (open && !(await afterReminders(l))) return nudges.finish(false);
					for (const [car, event] of progress.get(l) ?? []) {
						const item = w.item ?? w.held;
						if (item && event.project !== projects.get(item.project)) continue;
						if (!(event.at >= ticketStart(w, l))) continue;
						const part = `progress:${l}:${car}`;
						if (last(part, 'landed') === -Infinity) say(key(target, part, 'landed'), ` waits on ${l}: progress: ${event.detail}`, w.item?.state === 'open');
					}
					continue;
				}
				if (approval && l.startsWith('time:')) continue;
				if (!w.session) continue;
				if (!w.item && !w.inferred && f.state === 'landed' && /^(?:car|train):/.test(l) && d.settles?.(target)) continue; // that session clears it itself (cartodo.ts)
				const k = key(target, l, f.state), previous = last(l, f.state);
				// The cap may outlive the claim. Remember the landing at claim time, not at the first look.
				if (claim && f.state === 'landed' && beforeClaim(w, l)) {
					if (previous < claim.at) { sent.marks[k] = claim.at; dirty = true; }
					continue;
				}
				if (previous !== -Infinity && !(!l.startsWith('time:') && (f.state !== 'landed' || all) && unheard(l, f.state, previous))) {
					// A known state can become current again without a second notice. Keep the order across a restart.
					const contrary = f.state === 'landed' ? last(l, 'ambiguous') : f.state === 'ambiguous' ? last(l, 'landed') : -Infinity;
					if (contrary >= previous && now > previous) { sent.marks[k] = now; dirty = true; }
					continue;
				}
				// parkwatch.ts wakes it for its own links and dates. That an item it posted can go on is told once it is open.
				if (pause && (pause.failed || (w.item?.state === 'open' ? f.state === 'landed' : l.startsWith('time:') || pause.links.includes(l)))) continue;
				if (previous === -Infinity && welcomed(target, w, l, f.state)) { sent.marks[k] = now; dirty = true; continue; }
				if (l.startsWith('time:')) {
					const reachedAt = `ime reached (${new Date(w.until!).toISOString()}).${w.item ? '' : w.links.length === 1 ? ' If it waits for anything besides this date, look where that stands first; then go on or set a new wait.' : !all ? ' Its links have not all ended: look where that stands, then go on or set a new wait.'
						: w.inferred ? ` Its words name ${w.links.filter(x => !x.startsWith('time:')).join(', ')}, which landed: if that is all it waits for, clear the wait on #${w.id}.` : ` All links reached; clear the wait on #${w.id}.`}`;
					say(k, `: t${reachedAt}`, false, ` T${reachedAt}`);
				} else ends.push({ l, k, state: f.state, detail: endText('', f) });
			}
			// One line for the wait, whatever number of its links ended. An open item's landings are its poster's to hear, no tower's.
			for (const quiet of [true, false]) {
				const some = ends.filter(e => (w.item?.state === 'open' && e.state === 'landed') === quiet), failed = some.filter(e => e.state === 'dropped' || e.state === 'returned');
				if (!some.length) continue;
				const next = !w.item && all ? w.inferred ? `. Its words name ${some.length > 1 ? 'them' : 'it'}: if that is all it waits for, clear waitsOn and take #${w.id}.` : `: clear waitsOn and take #${w.id}.` : early ? `: before its date; clear waitsOn and until, and take #${w.id}.`
					: failed.length ? `. It stays blocked: ${w.item ? 'change its wait with pool wait' : 'wait on what replaces it or, if nobody does that work, take it and clear waitsOn'}.` : '.';
				const ended = some.map(e => e.l + e.detail).join('; ');
				say(some.map(e => e.k), ` waits on ${ended} (${reached} of ${w.links.length} links reached)${next}`, quiet, undefined, { why: `${label} waits on ${ended}`, advice: next.replace(/^[.:] /, ''), ends: some.map(e => endKey(w, e.l, e.state)) });
			}
			/** Nothing here can end the link. A file that did not read is no such answer (waitresolve.ts), and a thing nobody knows yet has a day to turn up. */
			function cannotEnd(l: string, { why, sure }: NonNullable<Fact['unmet']>) {
				const k = `unmet:${target}:${task}:${l}`, since = Math.min(...Object.entries(sent.marks).flatMap(([x, at]) => x.startsWith('unmet:') && x.endsWith(`:${task}:${l}`) && headOf(x.split(':')[1]!) === target ? [at] : []), Infinity);
				seenUnmet.add(k); settled.add(`${task}:${l}`);
				if (sent.marks[k] === undefined) { sent.marks[k] = Math.min(since, now); dirty = true; }
				const told = last(l, 'unmet');
				if (since === Infinity || now - since < (sure ? HOUR : DAY) || (told !== -Infinity && !unheard(l, 'unmet', told))) return;
				if (told === -Infinity && welcomed(target, w, l, 'unmet')) { sent.marks[key(target, l, 'unmet')] = now; dirty = true; return; }
				const own = w.item ? 'change its wait with pool wait' : 'wait on another link or, if nobody does that work, take it and clear waitsOn';
				const look = `It may still come, and once it is on record here the wait ends by itself. Look now where that work is done, then keep this wait and set a date to look again, or wait on a link that sb can follow here.`;
				say(key(target, l, 'unmet'), sure ? ` waits on ${l}, and nothing here can end that wait: ${why}. It stays blocked: ${own}.`
					: ` waits on ${l}, and nothing here would tell you of its end so far: ${why}. ${look}`, false, undefined, { why: `${l}: ${why}`, advice: sure ? `Nothing here can end that wait. It stays blocked: ${own}.` : `Nothing here would tell you of its end so far. ${look}`, ends: [endKey(w, l, 'unmet')] });
			}
			/** The owner had its three reminders, or nobody here has the work: said once below, for every wait of this main on the same link. */
			async function afterReminders(l: string) {
				// A question to another device has its own reminders and its own end (linkwaits.ts).
				if (l.startsWith('wait:') || !nudges.late(w, l, false)) return true;
				delivery ??= await d.waitDelivery?.(); if (!delivery) return false;
				const to = await owner(w, l, delivery.live);
				if ((to && (resting(to) || (l.startsWith('todo:') && headOf(to) === target))) || !nudges.late(w, l, !!to) || (!to && (carried(l) || await holder(w, l, delivery.live)))) return true;
				const id = `${target}:${w.item?.id ?? ''}:${l}`;
				if (!lates.has(id)) lates.set(id, { target, link: l, owner: to && headOf(to), rows: [] });
				lates.get(id)!.rows.push({ w, label });
				return true;
			}
			function say(keys: string | string[], text: string, quiet: boolean, next?: string, asleep?: { why: string; advice: string; ends: string[] }) {
				const all = [keys].flat();
				if (pause) {
					if (quiet || !asleep || pause.failed || pause.wake) return;
					if (!wakes.has(target)) wakes.set(target, { why: [], advice: new Set(), ends: [] });
					const { why, advice, ends } = wakes.get(target)!;
					why.push(asleep.why); advice.add(asleep.advice); ends.push(...asleep.ends);
					for (const k of all) queued.add(k);
					return;
				}
				// A real delivery follows the claim even when both share a clock tick.
				box.main(target, 'Waiter', label, { key: all.join(' '), text, ...(next && { next }), ...(quiet && { quiet: true as const }), done: () => { for (const k of all) sent.marks[k] = claim ? Math.max(d.now(), claim.at + 1) : d.now(); } }, now, all);
			}
		}
		for (const group of lates.values()) await sayLate(group);
		if (periodic) sayCircles();
		// The first wakes: an idle standing main has nothing else that would. The two a day apart are notes.
		for (const r of nudges.lines()) box.main(headOf(r.owner), 'Owner', '', { key: r.key, text: `work is waiting on ${r.link}. Please check its progress; nothing to answer, its waiter is told when it ends.`, ...(!r.first && { calm: true as const }), done: r.done }, now);
		// A target that turned up starts anew when it is missed again. A wait that no main has now may be on its way to the next one.
		if (periodic) for (const [k, at] of Object.entries(sent.marks)) if (k.startsWith('unmet:') && !seenUnmet.has(k) && (settled.has(k.split(':').slice(2).join(':')) || now - at >= 2 * DAY)) { delete sent.marks[k]; dirty = true; }
		wakeAll();
		if (dirty) await sent.save();
		if (!box.empty) {
			delivery ??= await d.waitDelivery();
			if (!delivery) return nudges.finish(false);
			await box.flush(delivery, () => sent.save(), (to, error) => trouble('wait-told-not', to, error));
		}
		await nudges.finish(periodic);
	};
	const kick = (): Promise<void> => {
		again = true;
		return running ??= (async () => { try { do { again = false; await look(); } while (again); } finally { running = undefined; } })();
	};
	return { kick, update(c: readonly MainCap[], i: readonly Item[], round?: PoolRound) { caps = c; items = i; reading = round; minute = true; return kick(); } };
}
