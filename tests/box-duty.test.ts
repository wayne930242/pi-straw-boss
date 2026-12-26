import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createLinkWaits, readWaits, type WaitsDeps } from '../src/server/linkwaits.ts';
import { slotOf } from '../src/server/record.ts';
import { loadMemory } from '../src/server/towermemory.ts';
import { writeSlept } from '../src/server/awake.ts';
import { takeLock } from '../src/server/trainlock.ts';
import type { InboxItem } from '../src/link/store.ts';

const hour = 3600000;
function rig(t: TestContext, standing = false) {
	const root = mkdtempSync(join(tmpdir(), 'duty-')), slot = slotOf(root, { HOME: root });
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const posts: { to: string[]; text: string }[] = [], sends: string[] = [];
	let now = Date.now(), seq = 0;
	const d: WaitsDeps = {
		slot, now: () => now, log() {}, locale: () => 'en', workspaces: () => ['w1', 'w2'],
		deviceId: () => 'local', selfLabel: () => 'local', caps: () => ['tower.wait', 'tower.standing'],
		box: (_, device) => device === 'box',
		net: async () => ({ sessions: ['alpha','beta','gamma'].map(id => ({ id, name: id, herdrLocation: { paneId: id } })) as never,
			ps: ['alpha','beta','gamma'].map(id => ({ pane_id: id, workspace_id: id === 'alpha' ? 'w1' : 'w2', tokens: {sb_role: 'main', sb_duty: id !== 'alpha' || standing ? 'standing' : 'coordinator'} })) as never }),
		post: async (_, to, text) => (posts.push({ to, text }), true), send: async (ws) => (sends.push(ws), { ok: true }),
	};
	const router = createLinkWaits(d);
	const seat = (id = 'beta') => {
		const lock = takeLock(join(root, 'boxes', 'local'), 'main', {train: id, step: 0});
		assert.ok(lock.ok); return lock.release;
	};
	const take = (kind = 'question', from = 'box', owner = '') => router.take({ team: 'team', from, fromShort: 'peer', fromLabel: 'secret-label', text: 'secret-text', wait: { id: (++seq).toString(16).padStart(32, '0'), state: 'open', kind: kind || undefined, owner, what: 'secret-topic', handle: '' } } as InboxItem, 'w1');
	return { router, seat, take, posts, sends, entries: () => readWaits(slot, 'w1').entries, cards: () => loadMemory(slot, 'w1').memory.entries,
		step: (ms: number) => { now += ms; }, sleep: (ms: number) => { writeSlept(join(root,'capacity'), [[now, now + ms]]); now += ms; } };
}

test('old box, two standing mains: only the seat gets unowned matters across workspaces; named and attended waits stay local', async t => {
	const r = rig(t, true), leave = r.seat();
	await r.take(); await r.take('notice'); await r.take('approval'); await r.take('', 'box', 'alpha'); await r.take('question', 'peer');
	assert.deepEqual(r.posts.map(p => p.to), [['beta'],['beta'],['beta'],['alpha'],['alpha']]);
	assert.match(r.posts[0]!.text, /L1@w1/);
	assert.deepEqual((await r.router.boxes('beta')).map(w => w.id), ['L1@w1','L2@w1','L3@w1']);
	await assert.rejects(r.router.boxes('gamma'));
	await assert.rejects(r.router.act('gamma','L1@w1','done'));
	await assert.rejects(r.router.act('alpha','L1','done'));
	await assert.rejects(r.router.act('beta','L4@w1','done'));
	await assert.rejects(r.router.act('beta','L5@w1','done'));
	await r.router.act('beta','L1@w1','done','yes'); assert.equal(r.sends.at(-1), 'w1');
	assert.equal((await r.router.boxes('beta')).length, 2);
	leave(); r.seat('gamma'); await r.router.tick();
	assert.deepEqual(r.posts.at(-1)?.to, ['gamma']); assert.equal(r.posts.length, 6);
	assert.deepEqual(r.entries().slice(1,3).map(w => w.toldTo?.[0]?.id), ['gamma','gamma']);
});

test('no holder: no bounce, no expiry, one anonymous card and one catch-up for the new seat', async t => {
	const r = rig(t); await r.take(); await r.take('approval'); await r.take('notice');
	assert.equal(r.cards().length, 0); r.step(2*hour); await r.router.tick();
	r.step(8*24*hour); await r.router.tick(); assert.equal(r.cards().length, 1);
	assert.doesNotMatch(JSON.stringify(r.cards()), /secret/); assert.equal(r.entries().filter(w => w.state === 'open').length, 3);
	r.seat(); await r.router.tick(); assert.equal(r.posts.length, 1); assert.deepEqual(r.posts[0]!.to, ['beta']);
});

test('sleep does not count toward the two-hour reminder or the four-hour card', async t => {
	const r = rig(t); r.seat(); await r.take(); r.step(hour); r.sleep(6*hour); await r.router.tick();
	assert.equal(r.posts.length, 1); assert.equal(r.cards().length, 0);
	r.step(hour); await r.router.tick(); await r.router.tick(); assert.equal(r.posts.length, 2);
	r.step(2*hour); await r.router.tick(); await r.router.tick(); assert.equal(r.cards().length, 1);
	assert.doesNotMatch(JSON.stringify(r.cards()), /secret/);
});
