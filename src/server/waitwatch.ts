import {timeBlocked} from '../pool/timeblock.ts';
import { settleReleases } from '../pool/releases.ts';
import { createHash } from 'node:crypto';
import type { MainCap } from '../capacity.ts';
import { CLOSEOUT_MS } from '../closeoutrule.ts';
import { lineageFiles } from '../ownersources.ts';
import { lineageOf } from '../pool/lineage.ts';
import type { Item } from '../pool/rule.ts';
import { idOfFile } from '../stragglerscan.ts';
import type { CarFile } from '../train/cars.ts';
import type { poolSent } from './poolsent.ts';
import { waitResolver } from './waitresolve.ts';

export interface WaitDelivery {
	live: ReadonlySet<string>;
	tell(session: string, text: string, key: string): Promise<boolean>;
	tower(workspace: string | undefined, text: string, key: string): Promise<boolean>;
}
export interface WaitDeps {
	stateDir: string; now(): number; waitCars?(): readonly CarFile[];
	waitDelivery?(): Promise<WaitDelivery | undefined>;
}
const WEEK = 7 * 24 * 3_600_000;
const taskKey = (w: { id: number; uid?: string }) => w.uid ?? `#${w.id}`;
export function createWaitWatch(d: WaitDeps, sent: ReturnType<typeof poolSent>) {
	let caps: readonly MainCap[] = [], items: readonly Item[] = [], again = false, minute = false, running: Promise<void> | undefined;
	const look = async () => {
		const snapshot = caps, waiters = [...snapshot.flatMap(c => (c.waits ?? []).map(w => ({ session: c.session, item:'', ...w }))), ...items.flatMap(i=>i.until!==undefined && ['open','claimed'].includes(i.state) && (i.claim || i.posted.by.startsWith('session:')) ? [{session:i.claim?.by??i.posted.by.slice(8), item:i.id, id:0, uid:i.id, links:[] as string[], until:i.until,inferred:undefined}] : [])];
		const now = d.now(), cutoff = now - WEEK, expired = minute && snapshot.length ? Object.entries(sent.marks).flatMap(([k, at]) => k.startsWith('wake:') && at <= cutoff ? [k] : []) : [];
		if (minute) await settleReleases(d.stateDir, now);
		minute = false;
		const resolve = waitResolver(d.stateDir, snapshot, items, waiters.length ? d.waitCars?.() ?? [] : []), states = new Map(await Promise.all([...new Set(waiters.flatMap(w => w.links))].map(async l => [l, await resolve(l)] as const)));
		for (const w of waiters) if (w.inferred) w.links = w.links.filter(l => !states.get(l)?.unknown);
		for(const w of waiters) if(w.until!==undefined){const l=`time:${w.until}`;w.links=[...w.links,l];states.set(l,{state:timeBlocked(w.until,now)?'open':'landed'});}
		const due = [...states.values()].some(f => f.state !== 'open');
		if (!expired.length && (!due || !d.waitDelivery)) return;
		const routing = await lineageFiles(d.stateDir), chains = new Map<string, string[]>();
		const lineage = (id: string) => { let chain = chains.get(id); if (!chain) chains.set(id, chain = lineageOf(d.stateDir, id, routing)); return chain; };
		if (expired.length) {
			const active = new Set(waiters.map(w => `${lineage(w.session).at(-1)}:${taskKey(w)}`));
			const recoverable = new Set(routing.records.map(r => idOfFile(r.record.file)));
			for (const { record } of routing.closeouts) if (now - record.at <= CLOSEOUT_MS) recoverable.add(record.main.session);
			const stale = expired.filter(k => {
				const [, session, task] = k.split(':'); if (!session) return false;
				const head = lineage(session).at(-1)!;
				return !recoverable.has(session) && !recoverable.has(head) && !active.has(`${head}:${task}`);
			});
			for (const k of stale) delete sent.marks[k];
			if (stale.length) await sent.save(); // persists even when pool offers are disabled
		}
		if (!due || !d.waitDelivery) return;
		const prior = new Map<string, Set<string>>();
		for (const mark of Object.keys(sent.marks)) if (mark.startsWith('wake:')) { const [, session, task] = mark.split(':'); if (session && task) { if (!prior.has(task)) prior.set(task, new Set()); prior.get(task)!.add(session); } }
		let delivery: WaitDelivery | undefined;
		for (const w of waiters) {
			const chain = lineage(w.session), target = chain.at(-1)!, task = taskKey(w);
			const aliases = [...new Set([w.session, target, ...(prior.get(task) ?? [])])].filter(s => lineage(s).at(-1) === target);
			const key = (s: string, link: string, state: string) => `wake:${s}:${task}:${link}:${state}`;
			const last = (link: string, state: string) => aliases.reduce((at, s) => Math.max(at, sent.marks[key(s, link, state)] ?? -Infinity), -Infinity);
			// A delivered landing remains proof for this waiter when the book restarts or a closure ages out of its source index.
			const reached = w.links.filter(l => states.get(l)?.state === 'landed' || (states.get(l)?.state === 'open' && last(l, 'landed') > last(l, 'ambiguous'))).length;
			for (const l of w.links) {
				const f = states.get(l)!; if (f.state === 'open') continue;
				const k = key(target, l, f.state), previous = last(l, f.state);
				if (previous !== -Infinity) {
					// A known state can become current again without a second notice. Keep the order across a restart.
					const contrary = f.state === 'landed' ? last(l, 'ambiguous') : f.state === 'ambiguous' ? last(l, 'landed') : -Infinity;
					if (contrary >= previous && now > previous) { sent.marks[k] = now; await sent.save(); }
					continue;
				}
				delivery ??= await d.waitDelivery(); if (!delivery) return;
				const text = l.startsWith('time:') ? `sb: ${w.item || `todo #${w.id}`}: time reached (${new Date(w.until!).toISOString()}).${!w.item && w.links.length>1 && reached===w.links.length ? ` All links reached; clear the wait on #${w.id}.`:''}` : `sb: todo #${w.id} waits on ${l}${f.detail ?? `: ${f.state}`} (${reached} of ${w.links.length} links reached)${reached === w.links.length ? `: clear waitsOn and take #${w.id}.` : '.'}`;
				const msg = `wait-${createHash('sha256').update(k).digest('hex').slice(0, 32)}`;
				let ok: boolean;
				if (delivery.live.has(target)) ok = await delivery.tell(target, text, msg);
				else {
					const ws = [...chain].reverse().map(id => routing.records.find(r => idOfFile(r.record.file) === id)?.record.workspace ?? routing.closeouts.find(r => r.record.main.session === id)?.record.main.workspace).find(Boolean);
					ok = await delivery.tower(ws, `Waiter ${target} is not live. ${text}`, msg + '-tower');
				}
				if (ok) { sent.marks[k] = d.now(); await sent.save(); }
			}
		}
	};
	const kick = (): Promise<void> => {
		again = true;
		return running ??= (async () => { try { do { again = false; await look(); } while (again); } finally { running = undefined; } })();
	};
	return { kick, update(c: readonly MainCap[], i: readonly Item[]) { caps = c; items = i; minute = true; return kick(); } };
}
