import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type MainCap, capDir, writeCap } from '../src/capacity.ts';
import { devicePool } from '../src/pool/store.ts';
import { waitIndexer } from '../src/pool/waitindex.ts';
import { recordPath, rolesDir } from '../src/roles.ts';
import { createPoolWatch } from '../src/server/poolwatch.ts';
import type { CarFile } from '../src/train/cars.ts';

export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, U = 't_abcdefghij', W = 't_zyxwvutsrq';
export const waiter = '01a2b1d5-0000-7000-8000-000000000001', owner = '01a21df7-0000-7000-8000-000000000002', heir = '01a29c65-0000-7000-8000-000000000003', other = '01a2ffff-0000-7000-8000-000000000004';
export type Row = { id: number; uid?: string; subject?: string; status: string; metadata?: Record<string, unknown>; blockedBy?: number[]; moved?: unknown; handedOver?: unknown };

/** A computer with mains, their session files, their capacity files and the server's look at what they wait on. */
export function computer() {
	const dir = mkdtempSync(join(tmpdir(), 'wait-fate-')), live = new Set([waiter]), told: { to: string; text: string; calm?: true }[] = [];
	const w = { now: Date.parse('2026-12-29T04:00:00Z') };
	const caps = new Map<string, MainCap>(), index = new Map<string, ReturnType<typeof waitIndexer>>();
	/** What a main's session does with a message that does not arrive: refuse it, or break the sender. */
	const broken = new Map<string, 'refuses' | 'throws'>(), logged: string[] = [];
	const tell = (to: string, text: string, _key?: unknown, calm?: true) => {
		if (broken.get(to) === 'throws') throw new Error(`no way to ${to}`);
		return Promise.resolve(!broken.has(to) && (told.push({ to, text, ...(calm === true && { calm }) }), true));
	};
	const lead: { of?: string; throws?: true } = {}, slips: CarFile[] = [];
	const deps = { stateDir: dir, cwdOf: () => dir, now: () => w.now, log: (event: string) => void logged.push(event), live: () => live, tell, tellTower: async () => false, tellHead: async () => false, waitCars: () => slips,
		waitDelivery: async () => ({ live, tell, lead: async () => { if (lead.throws) throw new Error('no lead'); return lead.of; }, tower: async (_ws: string | undefined, text: string) => tell('tower', text) }) };
	let watch = createPoolWatch(deps);
	return {
		dir, live, told, w, lead, broken, logged, cars: slips,
		/** A main's list as its session file and, while it runs, its capacity file have it. */
		main(session: string, tasks: Row[], o: { live?: boolean; ended?: string; to?: string; before?: Row[][] } = {}) {
			const all = tasks.map((t) => ({ subject: `todo ${t.id}`, ...t })), file = join(dir, `2026_${session}.jsonl`);
			// `before`: what the list said earlier, oldest first.
			const states = [...(o.before ?? []).map((list) => list.map((t) => ({ subject: `todo ${t.id}`, ...t }))), all];
			writeFileSync(file, states.map((tasks, i) => `${JSON.stringify({ type: 'custom', id: `s${i}`, parentId: i ? `s${i - 1}` : null, customType: 'todo/v1', data: { v: 1, sessionId: session, tasks, nextId: 999 } })}\n`).join(''));
			mkdirSync(rolesDir(dir), { recursive: true });
			writeFileSync(recordPath(dir, file), JSON.stringify({ role: 'main', pane: 'p', tab: 't', workspace: 'w', at: 1, file, ...(o.ended && { ended: { at: o.ended === 'parked' ? w.now : 2, reason: o.ended } }), ...(o.ended === 'parked' && { park: { session, name: session.slice(0, 8), why: 'waits', until: w.now + 7 * DAY, links: [], tickets: [] } }), ...(o.to && { handedOver: { at: 2, to: o.to } }) }));
			if (o.live === false) { live.delete(session); caps.delete(session); return; }
			live.add(session);
			if (!index.has(session)) index.set(session, waitIndexer());
			caps.set(session, { v: 1, session, updated: w.now, open: all.length, doing: [], ready: [], ...index.get(session)!({ tasks: all }, w.now) });
			writeCap(capDir(join(dir, 'board')), caps.get(session)!);
		},
		async look(after = 0) { w.now += after; await watch.tick([], [...caps.values()], undefined, devicePool(dir)); },
		/** The main's capacity file as sb 0.202.0 writes it: a deletion looks like any other closure. */
		older(session: string) { const c = caps.get(session)!; caps.set(session, { ...c, closed: c.closed?.map(({ gone: _, ...t }) => t) }); writeCap(capDir(join(dir, 'board')), caps.get(session)!); },
		restart() { watch = createPoolWatch(deps); },
		said: (to = waiter) => told.filter((m) => m.to === to).map((m) => m.text),
	};
}
/** The waiting todo, #698 (`W`). */
export const waits = (link: string, more: Record<string, unknown> = {}): Row => ({ id: 698, uid: W, status: 'pending', metadata: { waitsOn: link, ...more } });
