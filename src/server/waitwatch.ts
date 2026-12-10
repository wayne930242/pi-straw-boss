import { createHash } from 'node:crypto';
import type { MainCap } from '../capacity.ts';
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
export function createWaitWatch(d: WaitDeps, sent: ReturnType<typeof poolSent>) {
	let caps: readonly MainCap[] = [], items: readonly Item[] = [], again = false, running: Promise<void> | undefined;
	const look = async () => {
		const snapshot = caps, waiters = snapshot.flatMap(c => (c.waits ?? []).map(w => ({ session: c.session, ...w })));
		if (!waiters.length || !d.waitDelivery) return;
		const resolve = waitResolver(d.stateDir, snapshot, items, d.waitCars?.() ?? []), states = new Map(await Promise.all([...new Set(waiters.flatMap(w => w.links))].map(async l => [l, await resolve(l)] as const)));
		if (![...states.values()].some(f => f.state !== 'open')) return;
		const routing = await lineageFiles(d.stateDir), chains = new Map<string, string[]>();
		const lineage = (id: string) => { let chain = chains.get(id); if (!chain) chains.set(id, chain = lineageOf(d.stateDir, id, routing)); return chain; };
		const prior = new Map<string, Set<string>>();
		for (const mark of Object.keys(sent.marks)) if (mark.startsWith('wake:')) { const [, session, task] = mark.split(':'); if (session && task) { if (!prior.has(task)) prior.set(task, new Set()); prior.get(task)!.add(session); } }
		let delivery: WaitDelivery | undefined;
		for (const w of waiters) {
			const chain = lineage(w.session), target = chain.at(-1)!, task = w.uid ?? `#${w.id}`;
			const aliases = [...new Set([w.session, target, ...(prior.get(task) ?? [])])].filter(s => lineage(s).at(-1) === target);
			const key = (s: string, link: string, state: string) => `wake:${s}:${task}:${link}:${state}`;
			const told = (link: string, state: string) => aliases.some(s => sent.marks[key(s, link, state)] !== undefined);
			// A delivered landing remains proof for this waiter when the book restarts or a closure ages out of its source index.
			const reached = w.links.filter(l => states.get(l)?.state === 'landed' || told(l, 'landed')).length;
			for (const l of w.links) {
				const f = states.get(l)!; if (f.state === 'open') continue;
				const k = key(target, l, f.state); if (told(l, f.state)) continue;
				delivery ??= await d.waitDelivery(); if (!delivery) return;
				const text = `sb: todo #${w.id} waits on ${l}${f.detail ?? `: ${f.state}`} (${reached} of ${w.links.length} links reached)${reached === w.links.length ? `: clear waitsOn and take #${w.id}.` : '.'}`;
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
	return { kick, update(c: readonly MainCap[], i: readonly Item[]) { caps = c; items = i; return kick(); } };
}
