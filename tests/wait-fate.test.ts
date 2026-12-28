import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type MainCap, capDir, writeCap } from '../src/capacity.ts';
import { waitIndexer } from '../src/pool/waitindex.ts';
import { recordPath, rolesDir } from '../src/roles.ts';
import { parkResolver } from '../src/server/waitresolve.ts';
import { createPoolWatch } from '../src/server/poolwatch.ts';

// What becomes of a wait when its target ends without a live main to say so, or can end no more (docs/specs/2026-12-29-wait-links.md).

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, U = 't_abcdefghij', W = 't_zyxwvutsrq';
const waiter = '01a2b1d5-0000-7000-8000-000000000001', owner = '01a21df7-0000-7000-8000-000000000002', heir = '01a29c65-0000-7000-8000-000000000003', other = '01a2ffff-0000-7000-8000-000000000004';
type Row = { id: number; uid?: string; subject?: string; status: string; metadata?: Record<string, unknown>; blockedBy?: number[]; moved?: unknown; handedOver?: unknown };

export function computer() {
	const dir = mkdtempSync(join(tmpdir(), 'wait-fate-')), live = new Set([waiter]), told: { to: string; text: string }[] = [];
	const w = { now: Date.parse('2026-12-29T04:00:00Z') };
	const caps = new Map<string, MainCap>(), index = new Map<string, ReturnType<typeof waitIndexer>>();
	const tell = async (to: string, text: string) => (told.push({ to, text }), true);
	const lead: { of?: string } = {};
	const deps = { stateDir: dir, now: () => w.now, log: () => {}, live: () => live, tell, tellTower: async () => false, tellHead: async () => false, waitCars: () => [],
		waitDelivery: async () => ({ live, tell, lead: async () => lead.of, tower: async (_ws: string | undefined, text: string) => tell('tower', text) }) };
	let watch = createPoolWatch(deps);
	return {
		dir, live, told, w, lead,
		/** A main's list as its session file and, while it runs, its capacity file have it. */
		main(session: string, tasks: Row[], o: { live?: boolean; ended?: string; to?: string } = {}) {
			const all = tasks.map((t) => ({ subject: `todo ${t.id}`, ...t })), file = join(dir, `2026_${session}.jsonl`);
			writeFileSync(file, `${JSON.stringify({ type: 'custom', id: 'a', parentId: null, customType: 'todo/v1', data: { v: 1, sessionId: session, tasks: all, nextId: 999 } })}\n`);
			mkdirSync(rolesDir(dir), { recursive: true });
			writeFileSync(recordPath(dir, file), JSON.stringify({ role: 'main', pane: 'p', tab: 't', workspace: 'w', at: 1, file, ...(o.ended && { ended: { at: 2, reason: o.ended } }), ...(o.to && { handedOver: { at: 2, to: o.to } }) }));
			if (o.live === false) { live.delete(session); caps.delete(session); return; }
			live.add(session);
			if (!index.has(session)) index.set(session, waitIndexer());
			caps.set(session, { v: 1, session, updated: w.now, open: all.length, doing: [], ready: [], ...index.get(session)!({ tasks: all }, w.now) });
			writeCap(capDir(join(dir, 'board')), caps.get(session)!);
		},
		async look(after = 0) { w.now += after; await watch.tick([], [...caps.values()], undefined, []); },
		restart() { watch = createPoolWatch(deps); },
		said: (to = waiter) => told.filter((m) => m.to === to).map((m) => m.text),
	};
}
const waits = (link: string, more: Record<string, unknown> = {}): Row => ({ id: 698, uid: W, status: 'pending', metadata: { waitsOn: link, ...more } });

test('a waiter wakes when the other main completes the todo, also when that main quits before the server looks', async () => {
	const c = computer(); c.main(waiter, [waits(`todo:${U}`)]); c.main(owner, [{ id: 1, uid: U, status: 'in_progress' }]);
	await c.look(); assert.deepEqual(c.said(), []);
	c.main(owner, [{ id: 1, uid: U, status: 'completed' }], { live: false, ended: 'quit' });
	await c.look(MIN); assert.match(c.said()[0]!, /#698 waits on todo:t_abcdefghij: landed.*clear waitsOn and take #698/);
	await c.look(MIN); c.restart(); await c.look(HOUR); assert.equal(c.said().length, 1);
});

test('12/29: a todo the predecessor completed wakes the successor that inherited the wait; by its number too', async () => {
	for (const link of [`todo:${U}`, '01a21df7#696']) {
		const c = computer(); c.main(owner, [{ id: 696, uid: U, status: 'completed' }, { ...waits('x'), status: 'pending' }], { live: false, to: waiter });
		c.main(waiter, [waits(link.startsWith('todo:') ? link : `todo:${link}`)]);
		await c.look(); assert.match(c.said()[0]!, /landed.*take #698/, link);
	}
});

test('a stale copy in an older list outweighs nothing: finished later is finished, open in the parked successor is open', async () => {
	const c = computer(); c.main(owner, [{ id: 1, uid: U, status: 'pending' }], { live: false, to: heir }); c.main(waiter, [waits(`todo:${U}`)]);
	c.main(heir, [{ id: 1, uid: U, status: 'in_progress' }], { live: false, ended: 'parked' });
	await c.look(); assert.deepEqual(c.said(), []);
	c.main(heir, [{ id: 1, uid: U, status: 'completed' }], { live: false, ended: 'quit' });
	await c.look(11 * MIN); assert.match(c.said()[0]!, /landed/);
});

test('a parked waiter is woken by the same proof', async () => {
	const c = computer(); c.main(owner, [{ id: 1, uid: U, status: 'completed' }], { live: false, ended: 'quit' });
	assert.equal((await parkResolver(c.dir, c.w.now, [])(`todo:${U}`)).state, 'landed');
	c.main(heir, [{ id: 2, uid: W, status: 'in_progress' }], { live: false, ended: 'parked' });
	assert.deepEqual(await parkResolver(c.dir, c.w.now, [])(`todo:${W}`), { state: 'open', knownOpen: true, owners: [heir] });
});
void [DAY, other];
