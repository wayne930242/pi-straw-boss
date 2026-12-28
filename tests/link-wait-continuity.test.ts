import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import type { WaitWire } from '../src/link/kinds.ts';
import type { InboxItem } from '../src/link/store.ts';
import { recordPath, rolesDir } from '../src/roles.ts';
import { addRoute } from '../src/server/allyroute.ts';
import { createLinkWaits, readWaits, type WaitsDeps } from '../src/server/linkwaits.ts';
import { slotOf, type Slot } from '../src/server/record.ts';
import { loadMemory } from '../src/server/towermemory.ts';
import { handleOf } from '../src/server/unitstop.ts';
import { fakeClock } from './fake-clock.ts';

const HOME = 'ibzkd5ijmtravej475kmrykvye', PEER = 'n2knna6dkfud5sura2vst4gsee', WS = 'wA', DAY = 86_400_000;
const wire = 'b'.repeat(32), old = 'previous', handle = `b:${handleOf(HOME, old)}`;
let dir: string, slot: Slot;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'link-continuity-'));
	slot = slotOf(join(dir, 'state'), { HOME: dir, PI_CODING_AGENT_DIR: join(dir, 'agent') });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
function rotate(from: string, to: string, prefix = 'session', workspace = WS) {
	const file = join(dir, `${prefix}_${from}.jsonl`);
	mkdirSync(rolesDir(slot.stateDir), { recursive: true });
	writeFileSync(recordPath(slot.stateDir, file), JSON.stringify({ role: 'main', pane: 'prev', tab: 'tab', workspace, file, at: 1, handedOver: { at: 2, to, rotated: true } }));
}
interface Main { id: string; name?: string; standing?: boolean; ws?: string; role?: string; opener?: string }
function world(...live: Main[]) {
	const clock = fakeClock(), sends: Parameters<WaitsDeps['send']>[1][] = [], posts: { id: string; text: string }[] = [];
	const facts = { live, member: true, level: 'dispatch', fail: '', offline: false, hold: undefined as Promise<void> | undefined };
	const deps: WaitsDeps = {
		slot, now: clock.now, log() {}, locale: () => 'en', workspaces: () => [WS], selfLabel: () => 'here', deviceId: () => HOME,
		member: () => facts.member ? { team: 'team', label: 'peer', short: 'n2knna' } : undefined, level: () => facts.level,
		net: async () => ({ sessions: facts.live.map((m, i) => ({ id: m.id, name: m.name ?? m.id, herdrLocation: { status: 'current', paneId: `p${i}` } })) as never,
			ps: facts.live.map((m, i) => ({ pane_id: `p${i}`, workspace_id: m.ws ?? WS, tokens: { sb_role: m.role ?? 'main', sb_duty: m.standing ? 'standing' : 'coordinator', sb_opened_by: m.opener } })) as never }),
		post: async (_, to, text) => { for (const id of to) if (id !== facts.fail) posts.push({ id, text }); return !to.includes(facts.fail); },
		send: async (_, part) => (sends.push(part), await facts.hold, facts.offline ? { ok: false, code: 'no_holder' } : { ok: true }), caps: () => ['tower.wait', 'tower.note', 'tower.note-holder'],
	};
	const router = createLinkWaits(deps);
	const receive = (wait: Partial<WaitWire> = {}, r = router) => r.take({ v: 1, team: 'team', id: '1'.repeat(32), from: PEER, fromShort: 'n2knna', fromLabel: 'peer', text: 'PRIVATE', wait: { id: wire, state: 'open', owner: '', what: 'PRIVATE', handle: '', ...wait } } as InboxItem, WS);
	const send = () => router.sent(WS, { wait: wire, team: 'team', device: PEER, short: 'n2knna', label: 'peer', raiser: { id: old, name: 'owner' }, owner: '', what: 'local', plain: false });
	return { clock, facts, posts, sends, router, send, receive, restart: () => createLinkWaits(deps), row: () => readWaits(slot, WS).entries[0]! };
}
const watch = { id: 'watch', standing: true };
test('withdrawal before reconnection drops the queued note and progress receipts, including through restart', async () => {
	const w = world(watch); w.facts.offline = true;
	await w.receive(); await w.router.act(watch.id, 'L1', 'note', 'reviewing');
	await w.receive({ state: 'cancelled' }); w.facts.offline = false; w.sends.length = 0;
	await w.restart().tick(); assert.deepEqual(w.sends, []);
});
test('restart with a queued answer already in flight reports uncertainty instead of sending twice', async () => {
	const w = world(watch); await w.receive(); w.facts.offline = true;
	await w.router.act(watch.id, 'L1', 'done', 'answer'); w.sends.length = 0; w.posts.length = 0;
	w.facts.offline = false; let release!: () => void;
	w.facts.hold = new Promise<void>(r => { release = r; });
	const oldSweep = w.router.tick();
	assert.equal(w.sends.length, 0);
	await new Promise<void>(r => setImmediate(r));
	assert.equal(w.sends.length, 1);
	w.facts.hold = undefined;
	try {
		await w.restart().tick();
		assert.equal(w.sends.length, 1);
		assert.match(w.posts[0]!.text, /uncertain/i);
	} finally { release(); await oldSweep; }
});
test('31 h told is not taken: remind the actual holders once, retry only the missed main through restart; no new work or card', async () => {
	const w = world(watch, { id: 'other', standing: true });
	await w.receive(); w.posts.length = 0;
	const at = w.row().at;
	w.clock.advance(DAY - 1); await w.router.tick(); assert.equal(w.posts.length, 0);
	w.clock.advance(7 * 3600_000 + 1); w.facts.fail = 'other'; await w.router.tick();
	assert.deepEqual(w.posts.map(p => p.id), ['watch']);
	w.facts.fail = ''; const next = w.restart(); await next.tick(); await w.restart().tick();
	assert.deepEqual(w.posts.map(p => p.id), ['watch', 'other']);
	assert.match(w.posts[0]!.text, /L1.*unclaimed/); assert.doesNotMatch(w.posts[0]!.text, /PRIVATE/);
	assert.deepEqual([w.row().state, w.row().at, w.sends.length, w.row().card], ['told', at, 1, undefined]);
});
for (const state of ['cancelled', 'taken', 'notice'] as const) test(`no unclaimed escalation after ${state}`, async () => {
	const w = world(watch);
	await w.receive(state === 'notice' ? { kind: 'notice' } : {});
	if (state === 'cancelled') await w.receive({ state });
	if (state === 'taken') await w.router.act(watch.id, 'L1', state);
	w.posts.length = 0; w.clock.advance(DAY * 2); await w.restart().tick(); assert.deepEqual(w.posts, []);
});
for (const id of [old, 'next']) for (const standing of [true, false]) test(`T30-F001: after two sweeps without previously told ${id}, no handover means ${standing ? 'standing' : 'a card'}`, async () => {
	if (id !== old) rotate(old, id);
	const w = world({ id }, { id: 'spoof', name: handle }, ...(standing ? [watch] : []));
	await w.receive({ owner: handle });
	w.facts.live.shift(); await w.router.tick();
	assert.deepEqual([w.posts.map(p => p.id), w.row().state, w.row().card], [[id], 'told', undefined]);
	await w.restart().tick(); await w.restart().tick();
	assert.deepEqual(w.posts.map(p => p.id), standing ? [id, watch.id] : [id]);
	assert.equal(!!w.row().card, !standing);
});
test('board handle follows a unique local rotation chain, not a lookalike or standing main; no new identity on the wire', async () => {
	const w = world(watch, { id: 'next', name: 'private-successor' }, { id: 'spoof', name: handle });
	w.facts.level = 'reply'; // ordinary local wait, D2
	rotate(old, 'mid'); rotate('mid', 'next');
	await w.receive({ owner: handle });
	assert.deepEqual(w.posts.map(p => p.id), ['next']);
	assert.doesNotMatch(JSON.stringify(w.sends), /private-successor/);
	rotate('next', 'final'); w.facts.live = [watch, { id: 'final' }];
	await w.receive({ state: 'cancelled' });
	assert.deepEqual(w.posts.map(p => p.id), ['next', 'final']);
});
for (const why of ['unknown', 'cycle', 'split', 'workspace', 'role', 'peer', 'revoked', 'trust'] as const) test(`an unresolved handle stays on the board, never falls through: ${why}`, async () => {
	const w = world(watch, { id: 'next', role: why === 'role' ? 'member' : 'main', opener: why === 'peer' ? 'link:different' : undefined });
	if (why !== 'unknown') rotate(old, 'next', 'session', why === 'workspace' ? 'other' : WS);
	if (why === 'cycle') rotate('next', old);
	if (why === 'split') rotate(old, watch.id, 'conflict');
	if (why === 'revoked') w.facts.member = false;
	if (why === 'trust') {
		w.facts.live[1]!.opener = `link:${PEER}`;
		addRoute(slot, WS, { kind: 'opened', to: 'next', device: PEER, team: 'team', teamName: 'team', label: 'peer', short: 'n2knna', name: 'next', at: w.clock.now() }, w.clock.now());
		w.facts.level = 'reply';
	}
	await w.receive({ owner: handle }); await w.restart().tick();
	assert.deepEqual([w.posts, w.sends, w.row().state, loadMemory(slot, WS).memory.entries.length], [[], [], 'open', 0]);
	assert.match(String(w.router.view({})[0]?.reason), /unresolved/);
});
test('a rotated taker keeps the claim even while offline; the new main hears it once after revalidation', async () => {
	const w = world({ id: old }); await w.receive({ owner: old }); await w.router.act(old, 'L1', 'taken');
	rotate(old, 'next'); w.facts.live = [watch]; w.posts.length = 0;
	const fresh = w.restart(); await fresh.tick(); await fresh.tick();
	assert.deepEqual([w.posts, w.row().state], [[], 'taken']);
	w.facts.live.push({ id: 'next' }); w.facts.member = false; await fresh.tick(); assert.equal(w.posts.length, 0);
	w.facts.member = true; await fresh.tick(); await w.restart().tick();
	assert.deepEqual([w.posts.map(p => p.id), w.row().claimedBy?.id], [['next'], 'next']);
});
for (const action of ['note', 'cancel']) test(`only the verified successor can ${action} after a rotation`, async () => {
	const w = world(watch, { id: old }, { id: 'next' }); w.send(); rotate(old, 'mid'); rotate('mid', 'next');
	await w.receive({ state: 'taken' });
	const denied = async (id: string) => {
		if (action === 'note') await assert.rejects(w.router.act(id, 'L1', 'note', 'line'), /No link wait/);
		else assert.equal(await w.router.cancel(id, PEER, 'L1'), 0);
	};
	await denied(watch.id); await denied(old);
	w.facts.member = false; await denied('next'); w.facts.member = true;
	if (action === 'note') assert.match(await w.router.act('next', 'L1', 'note', 'line'), /stays taken/);
	else assert.equal(await w.router.cancel('next', PEER, 'L1'), 1);
	assert.equal(w.row().state, action === 'note' ? 'taken' : 'cancelled');
});

test('a raiser that handed over may still cancel while no successor is live', async () => {
	const w = world(watch, { id: old }); w.send(); rotate(old, 'next');
	assert.equal(await w.router.cancel(watch.id, PEER, 'L1'), 0);
	assert.equal(await w.router.cancel(old, PEER, 'L1'), 1);
	assert.equal(w.row().state, 'cancelled');
});

test('raiser progress, 15 min nudge, day escalation and closing report go only to the verified successor', async () => {
	const w = world(watch, { id: 'next' }); w.send(); rotate(old, 'next'); await w.receive({ state: 'told' });
	w.clock.advance(15 * 60_000); await w.router.tick(); w.clock.advance(DAY); await w.router.tick(); await w.restart().tick();
	await w.receive({ state: 'done' });
	assert.deepEqual(w.posts.map(p => p.id), ['next', 'next', 'next', 'next']);
	assert.match(w.posts[2]!.text, /unclaimed/); assert.equal(w.row().state, 'done');
});
test('offline or revoked successor does not cancel or divert a report; it is delivered once when confirmed', async () => {
	const w = world(watch); w.send(); rotate(old, 'next');
	await w.receive({ state: 'told' }); await w.router.tick(); await w.router.tick();
	assert.deepEqual([w.sends, w.posts, w.row().state], [[], [], 'told']);
	w.facts.live.push({ id: 'next' }); w.facts.member = false;
	await w.receive({ state: 'done' }); await w.restart().tick(); assert.equal(w.posts.length, 0);
	w.facts.member = true; await w.restart().tick(); await w.restart().tick();
	assert.deepEqual(w.posts.map(p => p.id), ['next']); assert.equal(w.row().text, 'PRIVATE');
});
