import { settleReleases } from '../pool/releases.ts';
import { createHash } from 'node:crypto';
import type { MainCap } from '../capacity.ts';
import { CLOSEOUT_MS } from '../closeoutrule.ts';
import { lineageFiles } from '../ownersources.ts';
import { lineageOf } from '../pool/lineage.ts';
import type { Item } from '../pool/rule.ts';
import { poolKey } from '../pool/store.ts';
import { parseLinks } from '../pool/links.ts';
import { mayRead } from '../pool/dispatch.ts';
import type { PoolRound } from '../pool/round.ts';
import { idOfFile } from '../stragglerscan.ts';
import type { CarFile } from '../train/cars.ts';
import { checkoutProject } from '../train/appsconfig.ts';
import type { poolSent } from './poolsent.ts';
import type { CarBook } from './carbook.ts';
import type { Slip } from './carplace.ts';
import { ticketProgress } from './waitresolve.ts';
import { resolveWaiters, type Waiter } from './waiters.ts';
import { canNudge, nudgeBook } from './waitnudge.ts';
import { type Seek, todoSeeker } from './todoseek.ts';
import { blockerOwners } from './waitowner.ts';

export interface WaitDelivery {
	live: ReadonlySet<string>;
	lead?(project: string): Promise<string | undefined>;
	tell(session: string, text: string, key: string): Promise<boolean>;
	tower(workspace: string | undefined, text: string, key: string): Promise<boolean>;
}
export interface WaitDeps {
	stateDir: string; now(): number; waitCars?(): readonly CarFile[];
	waitDelivery?(): Promise<WaitDelivery | undefined>;
	/** With the project key, only a workspace tower serving that project can take this reminder. */
	tellTower?(workspace: string | undefined, text: string, key: string, projectKey?: string): Promise<boolean>;
	/** Whether a session clears its waits on landed cars and ended trains itself, and wakes when that lets a todo go on (cartodos.ts). */
	settles?(session: string): boolean;
	/** Every slip that counts, with its sender. */
	slips?(): readonly Slip[];
	/** Where the car of a `car:` link is (carbook.ts). */
	fate?(link: string): ReturnType<CarBook['fate']>;
	/** Where the work of a todo handed over with its cars is, and whose list has it. */
	todoFate?(ref: string): ReturnType<CarBook['todoFate']>;
}
const WEEK = 7 * 24 * 3_600_000, SOUGHT_MS = 10 * 60_000;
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
		for (const [ref, x] of sought) if (now - x.at >= SOUGHT_MS || now < x.at) sought.delete(ref);
		return async ref => { const had = sought.get(ref); if (had) return had.answer; const answer = await ask(ref); sought.set(ref, { at: now, answer }); return answer; };
	};
	const look = async () => {
		const snapshot = caps, pool = items, periodic = minute, round = reading;
		minute = false;
		reading = undefined; // a subsequent car kick takes its own fresh reading
		const now = d.now(), cutoff = now - WEEK, expired = periodic && snapshot.length ? Object.entries(sent.marks).flatMap(([k, at]) => k.startsWith('wake:') && at <= cutoff ? [k] : []) : [];
		if (periodic) await settleReleases(d.stateDir, now);
		else await Promise.resolve(); // leave the car setter before resolving the snapshot
		const cars = snapshot.some(c => c.waits?.length) || pool.some(i => i.waitsOn?.length || i.after?.length) ? d.waitCars?.() ?? [] : [];
		let files: ReturnType<typeof lineageFiles> | undefined;
		const routes = () => files ??= lineageFiles(d.stateDir);
		const waiters = await resolveWaiters(d.stateDir, snapshot, pool, cars, now, async (a, b) => {
			const memo = await routes();
			return lineageOf(d.stateDir, a, memo).at(-1) === lineageOf(d.stateDir, b, memo).at(-1);
		}, round, d.todoFate, seeker(snapshot, now));
		const progress = ticketProgress(cars);
		// Train books use the checkout's configured project name, not its path. Never read apps.json on a car kick.
		if (periodic) {
			projects.clear();
			for (const w of waiters) if (w.item && !projects.has(w.item.project) && w.links.some(l => l.startsWith('ticket:'))) {
				const name = checkoutProject(w.item.project);
				projects.set(w.item.project, name.ok ? name.project : undefined);
			}
		}
		const due = waiters.some(w => canNudge(w) || w.links.some(l => w.facts.get(l)?.state !== 'open' || progress.has(l))) || (periodic && Object.entries(sent.marks).some(([k, at]) => k.startsWith('nudge:') && at <= cutoff));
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
		const nudges = nudgeBook(sent, now, snapshot, headOf, mayForget);
		const owner = blockerOwners(d.stateDir, snapshot, pool, now, lineage);
		let delivery: WaitDelivery | undefined;
		async function deliver(chain: string[], text: string, k: string, posterOnly = false, role = 'Waiter') {
			const target = chain.at(-1)!, msg = `wait-${createHash('sha256').update(k).digest('hex').slice(0, 32)}`;
			if (delivery!.live.has(target)) return delivery!.tell(target, text, msg);
			if (posterOnly) return false;
			const ws = [...chain].reverse().map(id => routing.records.find(r => idOfFile(r.record.file) === id)?.record.workspace ?? routing.closeouts.find(r => r.record.main.session === id)?.record.main.workspace).find(Boolean);
			return delivery!.tower(ws, `${role} ${target} is not live. ${text}`, msg + '-tower');
		}
		for (const w of waiters) {
			const chain = lineage(w.session), target = chain.at(-1)!, task = taskKey(w);
			// A stale predecessor cap may still have guesses from prose. Only explicit conditions cross the handoff.
			if (w.inferred && target !== w.session) w.links = w.links.filter(l => l.startsWith('time:'));
			const aliases = [...new Set([w.session, target, ...(prior.get(task) ?? [])])].filter(s => lineage(s).at(-1) === target);
			const key = (s: string, link: string, state: string) => `wake:${s}:${task}:${link}:${state}`;
			const held = w.item ?? w.held, claim = held?.claim;
			const last = (link: string, state: string) => {
				const at = aliases.reduce((at, s) => Math.max(at, sent.marks[key(s, link, state)] ?? -Infinity), -Infinity);
				// Only a new wait on the current copy can supersede a claim-time receipt.
				if (state === 'landed' && claim?.inherited && at === claim.at && held?.waitsOn?.includes(link) && !claim.inherited.includes(link)) return -Infinity;
				return at;
			};
			// An item has its own proofs. A todo can outlive the car book or the closure index too.
			const landed = (l: string) => {
				const fact = w.facts.get(l)!;
				if (w.item || fact.state !== 'open' || fact.knownOpen) return fact.state === 'landed';
				return last(l, 'landed') > Math.max(last(l, 'ambiguous'), last(l, 'returned'), last(l, 'dropped'));
			};
			const reached = w.links.filter(landed).length;
			const label = w.item?.id ?? `todo #${w.id}`, all = reached === w.links.length;
			// A todo's date beside its links is the latest time to look, not a second condition. A pool item, and the copy a claim made of one, keeps both: its date may be an approval's.
			const early = !all && !w.item && !w.held && !w.poolCopy && w.links.some(l => !l.startsWith('time:')) && w.links.every(l => l.startsWith('time:') || landed(l));
			// A store writer can also put prose directly in local.waits rather than in the moved todo.
			const needsAnswer = (link: string) => !link.startsWith('time:') && !landed(link) && (link.startsWith('wait:') || !parseLinks(link));
			const approval = w.item?.state === 'open' && w.links.some(needsAnswer);
			if (approval && w.item && (w.until === undefined || w.until <= now)) {
				// A date is a reminder, not an answer. Without a date the first look is the reminder.
				// Its own receipt: an older sb may have told the poster "time reached". An undated wait: link asks its own question.
				const l = `time:${w.until ?? ['undated', ...w.links.filter(x => x.startsWith('wait:') && needsAnswer(x))].join('+')}`, k = (role: string) => key(target, l, role);
				const text = `sb: ${label}:${w.until === undefined ? '' : ` time reached (${new Date(w.until).toISOString()}).`} Still waiting for approval; the item stays blocked.`;
				if (w.session && last(l, 'approval') === -Infinity) {
					if (!(await send(k('approval'), text, true))) return;
					if (last(l, 'approval') !== -Infinity) { sent.marks[k('landed')] = d.now(); await sent.save(); }
				}
				if (last(l, 'lead') === -Infinity) {
					delivery ??= await d.waitDelivery();
					if (!delivery) return nudges.finish(false);
					const lead = await delivery.lead?.(w.item.project);
					if (lead && delivery.live.has(lead) && mayRead(w.item, { id: lead }, lineage)) {
						if (lead === target ? last(l, 'approval') !== -Infinity : await deliver([lead], text, k('lead'), true)) {
							sent.marks[k('lead')] = d.now(); await sent.save();
						}
					} else if (!delivery.live.has(target) && last(l, 'approval') === -Infinity && last(l, 'tower') === -Infinity &&
						(await d.tellTower?.(undefined, text, k('tower'), poolKey(w.item.project).key) || await delivery.tower(undefined, text, k('tower')))) {
						sent.marks[k('tower')] = d.now(); await sent.save();
					}
				}
			}
			for (const l of w.links) {
				const f = w.facts.get(l)!;
				if (f.state === 'open') {
					const nudge = !landed(l) && nudges.due(w, l);
					if (nudge) {
						delivery ??= await d.waitDelivery();
						if (!delivery) return nudges.finish(false);
						const to = await owner(w, l, delivery.live);
						if (to && (!l.startsWith('todo:') || headOf(to) !== target)) nudge(to);
					}
					if (!w.session) continue;
					for (const [car, event] of progress.get(l) ?? []) {
						const item = w.item ?? w.held;
						if (item && event.project !== projects.get(item.project)) continue;
						if (!(event.at >= ticketStart(w, l))) continue;
						const part = `progress:${l}:${car}`;
						if (last(part, 'landed') === -Infinity && !(await send(key(target, part, 'landed'), `sb: ${label} waits on ${l}: progress: ${event.detail}`, w.item?.state === 'open'))) return;
					}
					continue;
				}
				if (approval && l.startsWith('time:')) continue;
				if (!w.session) continue;
				if (!w.item && !w.inferred && f.state === 'landed' && /^(?:car|train):/.test(l) && d.settles?.(target)) continue; // that session clears it itself (cartodo.ts)
				const k = key(target, l, f.state), previous = last(l, f.state);
				// The cap may outlive the claim. Remember the landing at claim time, not at the first look.
				if (claim && f.state === 'landed' && beforeClaim(w, l)) {
					if (previous < claim.at) { sent.marks[k] = claim.at; await sent.save(); }
					continue;
				}
				if (previous !== -Infinity) {
					// A known state can become current again without a second notice. Keep the order across a restart.
					const contrary = f.state === 'landed' ? last(l, 'ambiguous') : f.state === 'ambiguous' ? last(l, 'landed') : -Infinity;
					if (contrary >= previous && now > previous) { sent.marks[k] = now; await sent.save(); }
					continue;
				}
				const text = l.startsWith('time:')
					? `sb: ${label}: time reached (${new Date(w.until!).toISOString()}).${!w.item && w.links.length > 1 && all ? ` All links reached; clear the wait on #${w.id}.` : ''}`
					: `sb: ${label} waits on ${l}${f.detail ?? `: ${f.state}`} (${reached} of ${w.links.length} links reached)${!w.item && all ? `: clear waitsOn and take #${w.id}.` : early ? `: before its date; clear waitsOn and until, and take #${w.id}.` : '.'}`;
				const posterOnly = w.item?.state === 'open' && f.state === 'landed' && !l.startsWith('time:');
				if (!(await send(k, text, posterOnly))) return;
			}
			async function send(k: string, text: string, posterOnly: boolean) {
				delivery ??= await d.waitDelivery?.(); if (!delivery) return false;
				const ok = await deliver(chain, text, k, posterOnly);
				// A real delivery follows the claim even when both share a clock tick.
				if (ok) { sent.marks[k] = claim ? Math.max(d.now(), claim.at + 1) : d.now(); await sent.save(); }
				return true;
			}
		}
		await nudges.finish(periodic, async (to, link, key) => {
			const ok = await deliver(lineage(to), `sb: work is waiting on ${link}. Please check its progress.`, key, false, 'Owner').catch(() => false);
			return ok ? d.now() : undefined;
		});
	};
	const kick = (): Promise<void> => {
		again = true;
		return running ??= (async () => { try { do { again = false; await look(); } while (again); } finally { running = undefined; } })();
	};
	return { kick, update(c: readonly MainCap[], i: readonly Item[], round?: PoolRound) { caps = c; items = i; reading = round; minute = true; return kick(); } };
}
