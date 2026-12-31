import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { openStore, storeDirFor, type WorkRecord } from '@weihung1017/work-store';
import { bindOp, releaseOp } from '@weihung1017/work-store/rules';
import type { MainCap, MainFacts } from '../src/capacity.ts';
import { writeHeir } from '../src/carry.ts';
import { pushItem } from '../src/pool/away.ts';
import { poolList } from '../src/pool/list.ts';
import { newDispatch, withOffer } from '../src/pool/dispatch.ts';
import { postMove } from '../src/pool/post.ts';
import { readerWaits } from '../src/pool/readerwaits.ts';
import { recordRelease } from '../src/pool/releases.ts';
import { DEAD_HOLD_MS } from '../src/pool/rule.ts';
import { recordPath, rolesDir } from '../src/roles.ts';
import { claimItem, devicePool, finishItem, handItem, poolKey, postItem, postItemOnce, readItem, readItems, returnItem, updateItem } from '../src/pool/store.ts';
import { mirrorCopy } from '../src/pool/waitstore.ts';
import { poolWait } from '../src/pool/waittool.ts';
import { readWaitIndex, waitIndexer } from '../src/pool/waitindex.ts';
import { createPoolWatch, type PoolWatchDeps } from '../src/server/poolwatch.ts';
import { poolSent } from '../src/server/poolsent.ts';
import { writeEnd } from '../src/train/board.ts';
import { addState, emptyCar } from '../src/train/cars.ts';
import { World } from './fakes.ts';
import { Factory, duty } from './factory-world.ts';
import { attachLedger } from './ledger-fake.ts';

const CAR = 'car:817d7ebf1', TRAIN = 'train:2026-12-09-a', TICKET = 'ticket:EX-4', RELEASE = 'release:api/prod@1.65';
const links = [CAR, TRAIN, TICKET, RELEASE, 'todo:01a245c4#12', 'todo:t_abcdefghij'];
const poster = '01a253b4', worker = '01a245c4', start = Date.parse('2026-12-10T12:00:00Z');
async function session(t: TestContext, child = false, now = Date.now) {
	const w = new World(); t.after(() => w.stopAll());
	const a = w.agent({ id: poster, pane: 'wA:p1', tab: 'wA:t1', deps: { now }, ...(child && { env: { PI_SUBAGENT_ID: 'kid' } }) });
	a.cwd = w.stateDir; const ledger = attachLedger(a, w.stateDir);
	await a.start(); if (!child) await a.promote(); await a.run();
	return { a, dir: w.stateDir, key: poolKey(a.cwd).key, ledger, w };
}

for (const last of ['time', 'item']) test(`a bound ticket starts once, only after both prerequisites and the deadline (${last} last)`, async t => {
	let now = Date.now();
	const { a, dir, key, w } = await session(t, false, () => now);
	const deps = ['build', 'verify'].map(subject => postItem(dir, { project: dir, by: 'boss', task: { subject }, now }));
	const store = openStore(storeDirFor(dir).dir), ticket = 'EX-9';
	store.setBinding({ source: 'linear', targets: ['EX'] });
	store.create('sync', {
		local: { title: ticket, state: 'open', waits: deps.map(it => `item:${it.id}`), until: new Date(now + 1000).toISOString() },
		remote: { source: 'linear', target: 'EX', id: ticket, created: new Date(now).toISOString(), cache: { type: 'unstarted' } },
	});
	const events: string[] = [];
	w.ask = async req => {
		if (req.cmd !== 'owner-point') return { ok: false, error: 'no server' };
		events.push(`point ${req.ticket}`); return { ok: true };
	};
	a.on('teamwork:start', req => {
		events.push(`start ${(req as { ticket: string }).ticket}`);
		const seed = { subject: ticket, description: 'Verify', anchor: 'npm test', next: 'Run', metadata: { ticket, ticketSource: 'linear' } };
		Object.assign(req as object, { out: Promise.resolve({ ok: true, seed }) });
	});
	const claim = () => a.call('pool', { action: 'claim', item: ticket });
	const finish = (index: number) => {
		const id = deps[index]!.id, got = claimItem(dir, key, id, { by: worker, now });
		assert.ok(!('refusal' in got)); finishItem(dir, key, id, { n: got.n, now });
	};
	assert.equal((await claim()).isError, true);
	finish(0);
	assert.equal((await claim()).isError, true);
	if (last === 'time') finish(1); else now += 1000;
	assert.equal((await claim()).isError, true); assert.deepEqual(events, []);
	if (last === 'time') now += 1000; else finish(1);
	const ready = await claim();
	assert.equal(ready.isError, false, ready.result.content[0]!.text ?? 'ticket claim failed');
	assert.equal((await claim()).isError, true);
	assert.deepEqual(events, ['point EX-9', 'start EX-9']);
});
for (const child of [false, true]) test(`${child ? 'child' : 'main'} post and wait use typed all-of links, not after; malformed input and item cycles write nothing`, async t => {
	const { a, dir, key } = await session(t, child);
	const post = await a.call('pool', { action: 'post', what: 'check', waitsOn: [...links, CAR.toUpperCase().replace('CAR', 'car')] });
	assert.equal(post.isError, false, post.result.content[0]!.text ?? 'post failed');
	// `after` inside `keep` is the words of an answer (docs/specs/2026-12-24-claims.md); post and wait take links only.
	assert.ok(!('after' in (a.tools.get('pool')!.parameters as unknown as { properties: object }).properties));
	const item = readItems(dir, key)[0]!.id, store = openStore(storeDirFor(dir).dir);
	assert.deepEqual(store.get(item)!.local.waits, links);
	const second = await a.call('pool', { action: 'post', what: 'next', waitsOn: [`item:${item}`] });
	const next = (second.result.details as {items:string[]}).items[0]!;
	for (const waitsOn of [[CAR, 'bad'], ['car:xyz'], [''], [item], [`item:${item}`], [`item:${next}`], ['item:p_aaaaaaaaaa'], [CAR + ' ' + TRAIN], [null], null]) {
		assert.equal((await a.call('pool', { action: 'wait', item, waitsOn })).isError, true, JSON.stringify(waitsOn));
	}
	assert.deepEqual(store.get(item)!.local.waits, links);
	assert.equal((await a.call('pool', { action: 'wait', item, waitsOn: [TRAIN], until: '2h' })).isError, false);
	const deadline = store.get(item)!.local.until; assert.ok(deadline);
	assert.equal((await a.call('pool', { action: 'wait', item, waitsOn: [] })).isError, false);
	assert.equal(store.get(item)!.local.waits, undefined); assert.equal(store.get(item)!.local.until, deadline);
	assert.equal((await a.call('pool', { action: 'wait', item, waitsOn: links })).isError, false);
	assert.equal((await a.call('pool', { action: 'wait', item, until: '0s' })).isError, false);
	assert.deepEqual(store.get(item)!.local.waits, links); assert.equal(store.get(item)!.local.until, undefined);
	if (!child) {
		assert.equal((await a.call('pool', { action: 'claim' })).isError, true, 'ranking skips both blocked items');
		assert.equal((await a.call('pool', { action: 'post', what: 'push', device: 'box', waitsOn: [CAR] })).isError, true);
		assert.equal(readItems(dir, key).length, 2);
	}
});

for (const seat of ['lead', 'coordinator'] as const) test(`the live ${seat} can set another poster's open wait only in its project`, async t => {
	const w = new Factory(); t.after(() => w.stopAll());
	const { lead, main } = await w.pair(), a = seat === 'lead' ? lead : main;
	const { project, key } = poolKey(a.cwd);
	const { id } = postItem(w.stateDir, { project, by: 'session:another', task: { subject: 'review' }, now: w.now });
	const wait = () => a.call('pool', { action: 'wait', item: id, until: '1h' });
	assert.equal((await a.call('pool', { action: 'wait', item: id, until: '1h', role: 'coordinator', lead: true })).isError, true, 'a seat is not claimed in the call');
	const ok = await wait(); assert.equal(ok.isError, false, ok.result.content[0]!.text ?? 'wait failed');
	assert.equal(readItem(w.stateDir, key, id)?.until, w.now + 3600000);
	const pane = w.herdr.pane(a.pane), cwd = pane.cwd;
	pane.cwd = join(w.stateDir, 'outside'); assert.equal((await wait()).isError, true); pane.cwd = cwd;
	const directed = newDispatch({ event: 'private', requester: { id: poster, tower: true }, tower: poster, body: 'review', cwd: project, project, now: w.now, uid: 't_abcdefghij' });
	postItemOnce(w.stateDir, directed);
	assert.equal((await a.call('pool', { action: 'wait', item: directed.id, until: '2h' })).isError, true, 'the seat cannot read this dispatch');
	const held = postItem(w.stateDir, { project, by: 'session:another', task: { subject: 'held' }, now: w.now });
	assert.ok(!('refusal' in claimItem(w.stateDir, key, held.id, { by: worker, now: w.now })));
	assert.equal((await a.call('pool', { action: 'wait', item: held.id, until: '2h' })).isError, true);
	assert.equal(readItem(w.stateDir, key, held.id)?.until, undefined);
	pane.tokens!.sb_closing = 'yes'; assert.equal((await wait()).isError, true); delete pane.tokens!.sb_closing;
	await duty(a);
	assert.equal((await wait()).isError, true, 'neither a standing main nor a role in the request holds the seat');
});

test('a lead setting a long wait on another post never tries to create its ticket', async t => {
	const w = new Factory(); t.after(() => w.stopAll());
	const { lead } = await w.pair(), { project, key } = poolKey(lead.cwd);
	const { id } = postItem(w.stateDir, { project, by: 'session:another', task: { subject: 'review' }, now: w.now });
	openStore(storeDirFor(project).dir).setBinding({ source: 'linear', targets: ['EX'] });
	const reply = await lead.call('pool', { action: 'wait', item: id, until: '2d' });
	assert.equal(readItem(w.stateDir, key, id)?.until, w.now + 2 * 86400000);
	assert.equal(reply.isError, false, reply.result.content[0]!.text ?? 'wait failed');
	assert.ok(!Object.hasOwn(reply.result.details as object, 'tickets'));
});

test('a default coordinator still needs a matching live role record to change a wait', async t => {
	const w = new Factory(); t.after(() => w.stopAll());
	await w.tower('tower-wA', 'wA:t9', 'wA:p9').start();
	const a = await w.tab('plain', 1, 'chat');
	const { id } = postItem(w.stateDir, { project: a.cwd, by: 'session:another', task: { subject: 'review' }, now: w.now });
	const wait = () => a.call('pool', { action: 'wait', item: id, until: '1h' });
	const ok = await wait(); assert.equal(ok.isError, false, ok.result.content[0]!.text ?? 'wait failed');
	writeFileSync(recordPath(w.stateDir, a.file!), '{}');
	assert.equal((await wait()).isError, true);
});

function rig() {
	const dir = mkdtempSync(join(tmpdir(), 'pool-waits-')), { project, key } = poolKey(dir), store = openStore(storeDirFor(project).dir);
	mkdirSync(join(project, '.straw-boss'));
	writeFileSync(join(project, '.straw-boss', 'apps.json'), JSON.stringify({ integration: { project: 'demo' } }));
	let now = start;
	const post = (subject: string, after?: string[]) => postItem(dir, { project, by: `session:${poster}`, task: { subject, metadata: { cwd: project } }, now, after });
	const cars = [emptyCar({ project: 'demo', app: 'api', tickets: ['EX-4'], branch: 'feature', head: CAR.slice(4).padEnd(40, '0'), coordinator: worker })];
	const end = (state: 'landed' | 'returned' | 'dropped') => cars[0]!.states.push({ state, at: new Date(now).toISOString(), by: { role: 'train', name: 'train', session: 'train', workspace: 'ws' }, commit: 'a'.repeat(40), version: '1.65' });
	const told: { to: string; text: string }[] = [], offers: string[] = [], live = new Set([worker, poster]);
	const deps: PoolWatchDeps = { stateDir: dir, now: () => now, log: () => {}, live: () => live, cwdOf: () => project,
		tell: async (_, text) => (offers.push(text), true), tellHead: async () => false, tellTower: async () => false,
		waitCars: () => cars, waitDelivery: async () => ({ live, tell: async (to, text) => (told.push({ to, text }), true), tower: async (_, text) => (told.push({ to: 'tower', text }), true) }) };
	const facts: MainFacts[] = [{ role: 'main', session: worker, name: 'worker', workspace: 'ws', state: 'idle', workers: [] }];
	const cap: MainCap = { v: 1, session: worker, open: 0, updated: now, ready: [], doing: [] };
	const wait = (item: string, waitsOn: string[], until?: string) => poolWait(dir, key, poster, [], { item, waitsOn, until }, now);
	const tick = (caps: MainCap[] = [cap]) => createPoolWatch(deps).tick(facts, caps, undefined, devicePool(dir));
	const claim = (id: string) => claimItem(dir, key, id, { by: worker, now });
	return { dir, project, key, store, post, cars, end, told, offers, deps, cap, wait, tick, claim, live, advance: (ms: number) => now += ms };
}

for (const on of ['approval from the boss', 'wait:0123456789ab']) test(`an approval deadline reminds the poster and lead once without releasing work: ${on}`, async () => {
	const w = rig(), until = start + 1000;
	const it = postItem(w.dir, { project: w.project, by: `session:${poster}`, task: { subject: 'check', metadata: { cwd: w.project, waitsOn: on, until: new Date(until).toISOString() } }, now: start });
	const deliver = w.deps.waitDelivery!; w.live.add('lead');
	w.deps.waitDelivery = async () => ({ ...(await deliver())!, lead: async (project: string) => project === w.project ? 'lead' : undefined });
	await w.tick(); assert.equal(w.told.length, 0);
	w.advance(1000); await w.tick(); await w.tick();
	assert.ok('refusal' in w.claim(it.id), 'the deadline did not answer the question');
	assert.equal(w.offers.length, 0);
	assert.deepEqual(poolList(w.dir, until).items[0]?.waitsOn, [`${on.startsWith('wait:') ? on : 'approval'} open`]);
	assert.deepEqual(w.told.map(m => m.to).sort(), ['lead', poster].sort());
	assert.ok(w.told.every(m => m.text.includes(it.id) && /approval/.test(m.text) && !m.text.includes(on)));
	poolWait(w.dir, w.key, poster, [], { item: it.id, until: '0s' }, until);
	assert.ok('refusal' in w.claim(it.id), 'lifting the timer keeps the approval');
	w.wait(it.id, []);
	assert.ok(!('refusal' in w.claim(it.id)), 'an explicit clear releases it');
});

for (const on of ['approval', 'wait:0123456789ab']) test(`an undated wait reminds poster and lead on the first look only: ${on}`, async () => {
	const w = rig(), deliver = w.deps.waitDelivery!; w.live.add('lead');
	w.deps.waitDelivery = async () => ({ ...(await deliver())!, lead: async () => 'lead' });
	const it = postItem(w.dir, { project: w.project, by: `session:${poster}`, task: { subject: 'check', metadata: { waitsOn: on } }, now: start });
	await w.tick(); await w.tick();
	assert.deepEqual(w.told.map(m => m.to).sort(), ['lead', poster].sort());
	assert.ok('refusal' in w.claim(it.id));
});

test('only the project tower gets the approval reminder if neither recipient is live', async () => {
	const w = rig(), towers: string[] = []; w.live.delete(poster);
	const it = postItem(w.dir, { project: w.project, by: `session:${poster}`, task: { subject: 'check', metadata: { waitsOn: 'private question' } }, until: start + 1000, now: start });
	w.deps.tellTower = async (_, text, key, projectKey) => {
		assert.ok(text.includes(it.id) && !text.includes('private question'));
		assert.equal(projectKey, w.key); towers.push(key); return true;
	};
	w.advance(1000); await w.tick(); await w.tick();
	assert.equal(towers.length, 1); assert.equal(w.told.length, 0);
});

test('the shared record carries the approval block through a link edit until an explicit clear', () => {
	const w = rig(), it = postItem(w.dir, { project: w.project, by: `session:${poster}`, task: { subject: 'check', metadata: { waitsOn: 'private question' } }, now: start });
	const saved = () => w.store.get(it.id)!.local.waits;
	assert.deepEqual(saved(), ['approval']);
	w.wait(it.id, [CAR]); assert.deepEqual(saved(), [CAR, 'approval']);
	w.wait(it.id, []); assert.equal(saved(), undefined);
});

test('the first look gives a previously posted written wait a shared approval block', async () => {
	const w = rig(), it = postItem(w.dir, { project: w.project, by: `session:${poster}`, task: { subject: 'check', metadata: { waitsOn: 'await approval' } }, now: start });
	w.store.transact(it.id, 'pool', r => { delete r.local.waits; return r; });
	await w.tick();
	assert.deepEqual(w.store.get(it.id)!.local.waits, ['approval']);
	assert.deepEqual(w.told.map(m => m.to), [poster]);
});

test('prose in the store keeps the item blocked; an absent lead can receive its reminder later', async () => {
	const w = rig(), deliver = w.deps.waitDelivery!;
	w.deps.waitDelivery = async () => ({ ...(await deliver())!, lead: async () => 'lead' });
	const it = postItem(w.dir, { project: w.project, by: `session:${poster}`, task: { subject: 'check' }, waitsOn: ['approval'], until: start + 1000, now: start });
	w.advance(1000); await w.tick(); assert.deepEqual(w.told.map(m => m.to), [poster]);
	w.live.add('lead'); await w.tick(); await w.tick();
	assert.deepEqual(w.told.map(m => m.to), [poster, 'lead']);
	assert.ok('refusal' in w.claim(it.id));
});

test('an approval reminder goes to the head tower, and once to a lead who posted it and comes back', async () => {
	const w = rig(), deliver = w.deps.waitDelivery!;
	w.deps.waitDelivery = async () => ({ ...(await deliver())!, lead: async () => poster });
	const it = postItem(w.dir, { project: w.project, by: `session:${poster}`, task: { subject: 'check', metadata: { waitsOn: 'approval' } }, until: start + 1000, now: start });
	w.live.delete(poster); w.advance(1000); await w.tick();
	assert.deepEqual(w.told.map(m => m.to), ['tower']);
	w.live.add(poster); await w.tick(); await w.tick();
	assert.deepEqual(w.told.map(m => m.to), ['tower', poster]);
	assert.ok('refusal' in w.claim(it.id));
});

test('PW-F007: with no poster, no lead and no tower of the project, the head tower hears of an approval wait once', async () => {
	const w = rig(); w.live.delete(poster);
	for (const until of [undefined, start + 1000]) postItem(w.dir, { project: w.project, by: `session:${poster}`, task: { subject: 'check', metadata: { waitsOn: 'approval' } }, until, now: start });
	w.advance(1000); for (let i = 0; i < 4; i++) await w.tick();
	assert.deepEqual(w.told.map(m => m.to), ['tower']); assert.equal(w.told[0]!.text.match(/the item stays blocked/g)!.length, 2);
});

test('PW-F008: a clear by a session on an older sb, which leaves the text behind, opens the item', async () => {
	const w = rig(), it = postItem(w.dir, { project: w.project, by: `session:${poster}`, task: { subject: 'check', metadata: { waitsOn: 'approval' } }, now: start });
	await w.tick(); await w.tick(); assert.ok('refusal' in w.claim(it.id));
	w.store.transact(it.id, 'pool', r => { r.local.waits = []; return r; });
	await w.tick();
	assert.ok(!('refusal' in w.claim(it.id)));
});

test('PW-F009: a "time reached" told by an older sb does not take the place of the approval reminder', async () => {
	const w = rig(), until = start + 1000, it = postItem(w.dir, { project: w.project, by: `session:${poster}`, task: { subject: 'check', metadata: { waitsOn: 'approval' } }, until, now: start });
	const sent = poolSent(w.dir); sent.marks[`wake:${poster}:${it.id}:time:${until}:landed`] = until; await sent.save();
	w.advance(1000); await w.tick(); await w.tick();
	assert.deepEqual(w.told.map(m => m.to), [poster]);
	assert.match(w.told[0]!.text, /Still waiting for approval/);
});

test('a literal timer and a date alone open at the deadline, with no lead reminder', async () => {
	const w = rig(), until = start + 1000;
	const items = [undefined, 'timer'].map(waitsOn => postItem(w.dir, { project: w.project, by: `session:${poster}`, task: { subject: 'approval report', metadata: { waitsOn } }, until, now: start }));
	w.live.add('lead'); const deliver = w.deps.waitDelivery!;
	w.deps.waitDelivery = async () => ({ ...(await deliver())!, lead: async () => 'lead' });
	w.advance(1000); await w.tick(); await w.tick();
	assert.deepEqual(w.told.map(m => m.to), [poster]); assert.equal(w.told[0]!.text.match(/time reached/g)!.length, 2);
	for (const it of items) assert.ok(!('refusal' in w.claim(it.id)));
});

test('R-F001: a mixed move in a bound project retains every tombstoned todo even without a responder', async t => {
	const { a, dir, key, ledger } = await session(t);
	postItem(dir, { project: dir, by: 'boss', task: { subject: 'existing' }, now: start });
	openStore(storeDirFor(dir).dir).setBinding({ source: 'linear', targets: ['EX'] });
	await a.call('todo', { action: 'create', tasks: [{ subject: 'ready' }, { subject: 'later', metadata: { until: '2099-01-01T00:00:00Z' } }] });
	const got = await a.call('todo', { action: 'move', ids: [1, 2], to: 'pool' });
	assert.equal(got.isError, false); assert.deepEqual(ledger.state.tasks.map(t => t.status), ['deleted', 'deleted']);
	const post = await a.call('pool', { action: 'post', move: (got.result.details as {movePath:string}).movePath });
	assert.equal(post.isError, true); assert.match(post.result.content[0]!.text!, /listener/);
	await a.fire('agent_end');
	const items = readItems(dir, key).filter(it => it.movedUid).sort((a,b) => a.until ? 1 : b.until ? -1 : 0);
	assert.deepEqual(items.map(it => it.movedUid), ledger.state.tasks.map(t => t.uid));
	assert.deepEqual(items.map(it => it.until), [undefined, Date.parse('2099-01-01T00:00:00Z')]);
});

test('R-F004: reject missing moved dependencies and cyclic edits of a held copy before the ledger commits', async t => {
	const { a, dir, key, ledger } = await session(t);
	const it = postItem(dir, { project: dir, by: 'boss', task: { subject: 'held' }, now: start });
	const child = postItem(dir, { project: dir, by: 'boss', task: { subject: 'dependent' }, now: start, after: [it.id] });
	const got = await a.call('pool', { action: 'claim', item: it.id });
	await a.call('todo', { action: 'import', path: (got.result.details as {path:string}).path, append: true });
	for (const target of [it.id, child.id, 'p_aaaaaaaaaa']) {
		const update = await a.call('todo', { action: 'update', id: 1, metadata: { waitsOn: `item:${target}` } });
		assert.equal(update.isError, true, target);
	}
	assert.equal(readItem(dir, key, it.id)!.waitsOn, undefined);
	await a.call('todo', { action: 'create', subject: 'moved', metadata: { waitsOn: 'item:p_aaaaaaaaaa' } });
	assert.equal((await a.call('todo', { action: 'move', ids: [2], to: 'pool' })).isError, true);
	assert.equal(ledger.state.tasks[1]!.status, 'pending');
	const file = join(dir, 'bad-move.json');
	writeFileSync(file, JSON.stringify({ kind: 'todo/move-v1', to: 'pool', from: poster, moveId: 'missing', tasks: ledger.state.tasks.slice(1) }));
	assert.throws(() => postMove(dir, file, { project: dir, by: `session:${poster}`, now: start }), /no item/);
});

test('a move combines its own links and time with the batch and explicit blockers, even for a higher-numbered prerequisite', () => {
	const w = rig(), file = join(w.dir, 'move.json'), dep = w.post('older'), until = new Date(start + 10_000).toISOString();
	writeFileSync(file, JSON.stringify({ kind: 'todo/move-v1', to: 'pool', from: poster, moveId: 'm1', tasks: [
		{ id: 1, subject: 'after', blockedBy: [2], metadata: { waitsOn: CAR, until } }, { id: 2, subject: 'before', metadata: { waitsOn: 'someone' } },
	] }));
	const opts = { project: w.project, by: `session:${poster}`, now: start, waitsOn: [TRAIN], after: [dep.id], until: start + 1000 };
	const moved = postMove(w.dir, file, opts), first = moved.find(i => i.task.subject === 'before')!, second = moved.find(i => i.task.subject === 'after')!;
	const local = w.store.get(second.id)!.local;
	assert.deepEqual(new Set(local.waits), new Set([CAR, TRAIN, `item:${dep.id}`, `item:${first.id}`]));
	assert.equal(local.until, until); assert.equal(first.task.metadata?.waitsOn, 'someone');
	assert.ok('refusal' in w.claim(second.id));
});

test('a cyclic move fails before posting even its independent task', () => {
	const w = rig(), file = join(w.dir, 'cycle.json');
	writeFileSync(file, JSON.stringify({ kind: 'todo/move-v1', to: 'pool', from: poster, moveId: 'cycle', tasks: [
		{ id: 1, subject: 'independent' }, { id: 2, subject: 'two', blockedBy: [3] }, { id: 3, subject: 'three', blockedBy: [2] },
	] }));
	assert.throws(() => postMove(w.dir, file, { project: w.project, by: `session:${poster}`, now: start }), /cycle/);
	assert.deepEqual(readItems(w.dir, w.key), []);
});

test('the minute look gates offers, pushes and claims by all links plus time; each waiter gets progress, never a ticket close from a car', async () => {
	const w = rig(), dep = w.post('source'), it = w.post('wait'), all = [...links, `item:${dep.id}`];
	w.store.setBinding({ source: 'linear', targets: ['EX'] });
	w.store.transact(dep.id, 'sync', r => bindOp(r, { source: 'linear', target: 'EX', id: 'EX-4', cache: { type: 'started' } }, w.store.info()!, start) as WorkRecord);
	w.wait(it.id, all, '1h'); w.end('landed');
	const caps = [{ ...w.cap, closed: [{ id: 12, uid: 't_abcdefghij' }], waits: [{ id: 4, links: [TICKET] }] }];
	writeEnd(w.dir, 'demo', TRAIN.slice(6), { v: 1, outcome: 'landed', commit: 'a'.repeat(40), reason: 'merged', evidence: 'yard', at: new Date(start).toISOString(), by: worker });
	await recordRelease(w.dir, { link: 'release:api/prod@1.66', at: start, workspace: 'ws', from: { id: worker, name: 'api' } });
	await w.tick(caps); await w.tick(caps);
	assert.deepEqual(w.told.filter(m => m.text.includes(TICKET) && /progress/i.test(m.text)).map(m => m.to).sort(), [poster, worker].sort());
	assert.ok(w.told.every(m => !/clear waitsOn|todo #0/.test(m.text)));
	assert.equal(w.offers.length, 0); assert.ok('refusal' in w.claim(it.id));
	const before = w.store.get(it.id)!.local; assert.equal(before.reached?.[CAR]?.state, 'landed'); assert.notEqual(before.reached?.[TICKET]?.state, 'landed');
	w.cars.length = 0; // lose the car book and the recent-closure index; _sent is not the work store
	updateItem(w.dir, w.key, it.id, undefined, i => ({ ...i, runs: 3 }));
	assert.deepEqual(w.store.get(it.id)!.local.waits, all); assert.deepEqual(w.store.get(it.id)!.local.reached, before.reached);
	w.store.transact(dep.id, 'sync', r => releaseOp(r, { now: start + 1000, why: 'closed at source', outcome: 'done' }) as WorkRecord);
	w.advance(1000); await w.tick([{ ...w.cap, waits: caps[0]!.waits }]);
	assert.equal(w.offers.length, 0); assert.ok('refusal' in w.claim(it.id));
	await assert.rejects(pushItem({ stateDir: w.dir, key: w.key, id: it.id, target: { team: 't', device: 'd', label: 'box' }, now: start + 1000, send: async () => assert.fail('early push') }));
	w.advance(3599000); await w.tick(); await w.tick();
	assert.equal(w.offers.length, 1); assert.match(w.offers[0]!, new RegExp(it.id));
	const said = w.told.filter(m => m.to === poster).map(m => m.text).join('\n'); for (const l of all) assert.equal(said.split(`waits on ${l}`).length + said.split(`; ${l}`).length - 2, l === TICKET ? 2 : 1, `${l} once, the ticket's progress too`);
	assert.equal(said.match(/ime reached/g)!.length, 1);
	assert.equal(w.told.filter(m => m.to === worker).length, 2, 'progress, then ticket closed');
	assert.deepEqual(poolList(w.dir, start + 3600000).items[0]!.waitsOn, all.map(l => `${l} landed`));
	const rows = await readerWaits(join(w.dir, 'board'), poster, start + 3600000); assert.deepEqual(rows[0]!.links, all.map(l => `${l} landed`));
	const got = w.claim(it.id); assert.ok(!('refusal' in got));
	const task = JSON.parse(readFileSync(got.file, 'utf8')).tasks[0]; assert.equal(task.metadata.waitsOn, all.join(' '));
	assert.equal(task.metadata.until, new Date(start + 3600000).toISOString());
	returnItem(w.dir, w.key, it.id, { n: got.n, now: start + 3600000, why: 'again' });
	assert.deepEqual(w.store.get(it.id)!.local.waits, all);
});

for (const state of ['dropped', 'returned'] as const) test(`${state} survives a restart but never unlocks the item; no notice repeats`, async () => {
	const w = rig(), it = w.post('wait'); w.wait(it.id, [CAR]); w.end(state); w.live.delete(poster);
	await w.tick(); await w.tick(); w.cars.length = 0; await w.tick();
	assert.equal(w.told.length, 1); assert.equal(w.told[0]!.to, 'tower'); assert.match(w.told[0]!.text, new RegExp(`${it.id}.*${state}.*0 of 1`));
	assert.equal(w.store.get(it.id)!.local.reached?.[CAR]?.state, state); assert.equal(w.offers.length, 0); assert.ok('refusal' in w.claim(it.id));
	w.wait(it.id, []); assert.ok(!('refusal' in w.claim(it.id)));
});

test('a moved todo does not unlock a pool claim, nor does a deletion at the destination: the poster hears that it was not done', async () => {
	const w = rig(), item = w.post('after transfer'), uid = 't_abcdefghij', link = `todo:${uid}`;
	w.wait(item.id, [link]);
	const moved = { moveId: 'm1', from: poster, to: worker, status: 'pending' };
	const source = { ...w.cap, session: poster, ...waitIndexer()({ tasks: [{ id: 1, uid, status: 'deleted', moved }] }) };
	const index = waitIndexer();
	const target = (status: string) => ({ ...w.cap, ...index({ tasks: [{ id: 5, uid, status, origin: { session: poster, id: 1 } }] }) });
	await w.tick([source]); await w.tick([source, target('pending')]);
	assert.equal(w.store.get(item.id)!.local.reached?.[link]?.state, 'open');
	assert.equal(w.told.length, 0); assert.equal(w.offers.length, 0); assert.ok('refusal' in w.claim(item.id));
	await w.tick([source, target('deleted')]); await w.tick([source]);
	assert.equal(w.store.get(item.id)!.local.reached?.[link]?.state, 'dropped');
	assert.equal(w.told.length, 1); assert.match(w.told[0]!.text, /deleted, not done/); assert.ok('refusal' in w.claim(item.id));
});

test('R-F002: neither a reserved claim nor its later todo replays earlier landings or the passed deadline', async () => {
	const w = rig(), it = w.post('wait'); w.wait(it.id, [CAR], '1s'); w.end('landed'); await w.tick();
	w.advance(1000); await w.tick(); const got = w.claim(it.id); assert.ok(!('refusal' in got));
	w.told.length = 0; w.live.delete(worker);
	updateItem(w.dir, w.key, it.id, got.n, i => ({ ...i, claim: { ...i.claim!, opening: start + 2000 } }));
	await w.tick(); assert.deepEqual(w.told, []);
	w.live.add(worker);
	updateItem(w.dir, w.key, it.id, got.n, i => ({ ...i, claim: { ...i.claim!, imported: start + 1000 } }));
	await w.tick([{ ...w.cap, waits: [{ id: 1, uid: got.item.claim!.uid, links: [CAR] }] }]);
	assert.deepEqual(w.told, []);
});

function claimBeforeLook(opening = false) {
	const w = rig(), source = w.post('source'), it = w.post('waiting', [source.id]), link = `item:${source.id}`;
	const first = w.claim(source.id); assert.ok(!('refusal' in first));
	finishItem(w.dir, w.key, source.id, { n: first.n, now: start });
	const now = w.advance(1000), got = claimItem(w.dir, w.key, it.id, { by: worker, now, ...(opening && { opening: now + 60_000 }) });
	assert.ok(!('refusal' in got)); assert.equal(w.store.get(it.id)!.local.reached?.[link], undefined);
	const uid = got.item.claim!.uid!;
	const copy = (links: string[], session = worker, until?: number) => {
		const metadata = { ...(links.length && { waitsOn: links.join(' ') }), ...(until !== undefined && { until: new Date(until).toISOString() }) };
		mirrorCopy(w.dir, w.key, readItem(w.dir, w.key, it.id)!, { subject: it.task.subject, metadata }, w.deps.now());
		return { ...w.cap, session, waits: [{ id: 7, uid, links, until }] };
	};
	return { ...w, got, link, uid, copy };
}

for (const path of ['holder', 'opening', 'imported', 'rotation', 'handed']) test(`R-F002: a first proof written after claim never wakes the ${path} waiter, even after restart`, async () => {
	const w = claimBeforeLook(path === 'opening'), next = '01aa0000', { item, n } = w.got;
	if (path === 'opening') w.live.delete(worker);
	const moved = path === 'rotation' || path === 'handed';
	const caps = moved || path === 'imported' ? [w.copy([w.link], moved ? next : worker)] : [w.cap];
	if (moved) {
		w.live.add(next); w.live.delete(worker);
		if (path === 'rotation') writeHeir(w.dir, worker, next, w.deps.now());
		else assert.equal(handItem(w.dir, w.key, item.id, n, next, w.deps.now())?.claim?.by, next);
	}
	const at = w.advance(1000); await w.tick(caps);
	assert.deepEqual(w.store.get(item.id)!.local.reached?.[w.link], { state: 'landed', at: new Date(at).toISOString() });
	assert.ok(at > item.claim!.at); assert.deepEqual(w.told, []);
	w.advance(1000); await w.tick(caps); assert.deepEqual(w.told, []);
	assert.equal(readItem(w.dir, w.key, item.id)!.state, 'claimed');
});

for (const end of ['return', 'dead lease', 'drop', 'finish']) test(`poolwake-review-F001: a stale cap after ${end} cannot replay a quiet landing`, async () => {
	const w = claimBeforeLook(), cap = w.copy([w.link]), { item, n } = w.got;
	w.live.delete(poster); // Only the former holder's cap can cause a notice here.
	w.advance(1000); await w.tick([cap]); assert.deepEqual(w.told, []);
	const now = w.advance(1000);
	if (end === 'dead lease') {
		const file = join(w.dir, `${worker}.jsonl`);
		mkdirSync(rolesDir(w.dir), { recursive: true });
		writeFileSync(recordPath(w.dir, file), JSON.stringify({ role: 'main', pane: 'w:p', tab: 'w:t', workspace: 'w', file, at: start }));
		w.live.delete(worker); await w.tick([cap]);
		assert.equal(readItem(w.dir, w.key, item.id)!.claim?.deadSince, now);
		w.advance(DEAD_HOLD_MS); await w.tick([cap]);
	} else if (end === 'finish') finishItem(w.dir, w.key, item.id, { n, now });
	else returnItem(w.dir, w.key, item.id, { n, now, drop: end === 'drop', why: end });
	assert.equal(readItem(w.dir, w.key, item.id)!.claim, undefined);
	w.advance(1000); await w.tick([cap]); await w.tick([cap]); assert.deepEqual(w.told, []);
});

test('R-F002: a new wait and deadline on the imported todo wake once; another lineage with the same uid is independent', async () => {
	const w = claimBeforeLook(), source = w.post('later'), added = `item:${source.id}`, until = w.advance(1000) + 5000;
	const copy = w.copy([w.link, added], worker, until), other = { ...w.cap, session: poster, waits: [{ id: 7, uid: w.uid, links: [w.link] }] };
	await w.tick([copy, other]);
	assert.deepEqual(w.told.map(m => m.to), [poster]);
	const got = w.claim(source.id); assert.ok(!('refusal' in got));
	finishItem(w.dir, w.key, source.id, { n: got.n, now: w.advance(1000) });
	await w.tick([copy]); w.advance(4000); await w.tick([copy]); await w.tick([copy]);
	assert.deepEqual(w.told.map(m => m.to), [poster, worker, worker]);
	assert.match(w.told[1]!.text, new RegExp(`todo #7.*${added}.*2 of 3`));
	assert.match(w.told[2]!.text, /time reached.*All links reached/);
});

for (const step of [0, 1000]) test(`R-F002: clearing then adding the same link starts a real wait between looks (${step}ms apart)`, async () => {
	const w = claimBeforeLook();
	w.advance(step); await w.tick([w.copy([w.link])]); assert.equal(w.told.length, 0);
	w.copy([]); const cap = w.copy([w.link]);
	w.advance(step); await w.tick([cap]); await w.tick([cap]);
	assert.deepEqual(w.told.map(m => m.to), [worker]); assert.match(w.told[0]!.text, /todo #7.*1 of 1.*clear waitsOn/);
});

test('R-F002: an old proof outside the claim is not inherited; an inherited proof still counts after the book expires', async () => {
	const w = rig(), it = w.post('wait'); w.wait(it.id, [CAR, TRAIN]); w.end('landed');
	writeEnd(w.dir, 'demo', TRAIN.slice(6), { v: 1, outcome: 'landed', commit: 'a'.repeat(40), reason: 'merged', evidence: 'yard', at: new Date(start).toISOString(), by: worker });
	await w.tick(); w.told.length = 0; w.wait(it.id, [CAR]); w.advance(1000);
	const got = w.claim(it.id); assert.ok(!('refusal' in got));
	w.cars.length = 0; w.advance(1000);
	mirrorCopy(w.dir, w.key, got.item, { subject: 'wait', metadata: { waitsOn: `${CAR} ${TRAIN}` } }, w.deps.now());
	const cap = { ...w.cap, waits: [{ id: 7, uid: got.item.claim!.uid, links: [CAR, TRAIN] }] };
	await w.tick([cap]); await w.tick([cap]);
	assert.deepEqual(w.told.map(m => m.to), [worker]); assert.match(w.told[0]!.text, /todo #7.*train:.*2 of 2.*clear waitsOn/);
});

test('R-F003: a landed link on an open item never calls a tower for an absent poster; its deadline still does', async () => {
	const w = rig(), it = w.post('wait'); w.wait(it.id, [CAR], '1s'); w.live.delete(poster); w.end('landed');
	await w.tick(); assert.equal(w.told.length, 0);
	w.advance(1000); await w.tick(); await w.tick();
	assert.equal(w.told.length, 1); assert.equal(w.told[0]!.to, 'tower'); assert.match(w.told[0]!.text, /time reached/);
});

for (const [fields, detail] of [
	[{ version: '1.65.0' }, 'in 1.65.0'],
	[{ reason: '  docs\r\n\t\u200bonly  ' }, 'without a new release (docs only)'],
] as const) test(`a car landed ${detail} reports progress once without closing the ticket`, async () => {
	const w = rig(), item = w.post('wait for closure');
	w.wait(item.id, [CAR, TICKET]);
	w.cars[0] = addState(w.cars[0]!, {
		state: 'landed', fields: { ...fields, commit: 'a'.repeat(40) },
		at: new Date(w.advance(1000)).toISOString(), by: { role: 'train', name: 'train', session: 'train' },
	});
	await w.tick(); await w.tick(); // Rebuild the watch from disk on each look.
	assert.deepEqual(w.told.map(m => m.to), [poster]); const landing = w.told[0]!.text;
	assert.ok(landing!.includes(`landed ${detail} at aaaaaaaaaaaa (1 of 2 links reached)`), landing);
	assert.ok(landing.startsWith(`sb: ${item.id} waits on ${TICKET}: progress: car:817d7ebf1000 (api) landed ${detail}; the ticket is still open. It waits on ${CAR}`), landing);
	assert.equal(w.store.get(item.id)!.local.reached?.[TICKET]?.state, 'open');
	assert.ok('refusal' in w.claim(item.id));
});

test('R-F005: ticket progress belongs to the waiting project and starts when the ticket link was added', async () => {
	const w = rig(), it = w.post('wait'); w.end('landed'); w.advance(1000); w.wait(it.id, [TICKET]);
	const old = w.cars[0]!, landed = { ...old.states[0]!, at: new Date(start + 1000).toISOString() };
	w.cars.push({ ...old, project: 'other', states: [landed] });
	await w.tick(); assert.equal(w.told.length, 0);
	w.cars.push({ ...old, car: { ...old.car, head: 'b'.repeat(40) }, states: [landed] });
	await w.tick(); await w.tick(); assert.equal(w.told.length, 1); assert.match(w.told[0]!.text, /progress: car:bbbbbbbbbbbb/);
});

test('R-F005: a todo remembers when it started waiting for a ticket across index refreshes and reloads', async () => {
	const w = rig(); w.end('landed'); w.advance(1000);
	const tasks = [{ id: 1, status: 'pending', metadata: { waitsOn: TICKET } }];
	const index = readWaitIndex({ ...waitIndexer()({ tasks }, start + 1000) });
	const refresh = waitIndexer([], index.waits);
	const cap = () => ({ ...w.cap, updated: start + 2000, ...refresh({ tasks }, start + 2000) });
	await w.tick([cap()]); assert.equal(w.told.length, 0);
	w.advance(1000); const old = w.cars[0]!;
	w.cars.push({ ...old, car: { ...old.car, head: 'c'.repeat(40) }, states: [{ ...old.states[0]!, at: new Date(start + 1500).toISOString() }] });
	await w.tick([cap()]); assert.equal(w.told.length, 1); assert.match(w.told[0]!.text, /progress: car:cccccccccccc/);
});

test('a car kick records the proof, retries a missed wake, then permits an offer or push without sending local waits', async () => {
	const w = rig(), it = w.post('wait'), watch = createPoolWatch(w.deps);
	w.wait(it.id, [CAR]); await watch.tick([], [w.cap]);
	const push = () => pushItem({ stateDir: w.dir, key: w.key, id: it.id, target: { team: 't', device: 'd', label: 'box' }, now: start, send: async (_, __, m) => { assert.doesNotMatch(JSON.stringify(m), /817d7ebf1/); } });
	await assert.rejects(push(), /not open/);
	w.end('landed'); const delivery = w.deps.waitDelivery; delete w.deps.waitDelivery; await watch.kick();
	assert.equal(w.store.get(it.id)!.local.reached?.[CAR]?.state, 'landed'); assert.equal(w.told.length, 0);
	w.cars.length = 0; w.deps.waitDelivery = delivery; await watch.kick(); await watch.kick();
	assert.equal(w.told.length, 1); assert.equal(w.told[0]!.to, poster);
	await w.tick(); assert.equal(w.offers.length, 1); assert.equal((await push()).state, 'sending');
});

test('a queued tower offer waits on the same proofs as ordinary offers', async () => {
	const w = rig(), it = newDispatch({ event: 'directed', requester: { id: poster, tower: true }, tower: poster, body: 'review', cwd: w.project, project: w.project, now: start, uid: 't_abcdefghij' });
	const queued = withOffer(it, { to: worker, at: start, by: 'run', dlv: 'dlv', tower: poster });
	queued.dispatch.offers[0]!.queued = true; postItemOnce(w.dir, queued);
	w.wait(it.id, [CAR]); await w.tick(); assert.equal(w.offers.length, 0);
	w.end('landed'); await w.tick(); assert.equal(w.offers.length, 1);
});

test('the store, not notification delivery, records a landing; an ambiguous car invalidates that proof', async () => {
	const w = rig(), it = w.post('wait'); w.wait(it.id, [CAR]); w.end('landed'); delete w.deps.waitDelivery;
	await w.tick(); assert.equal(w.store.get(it.id)!.local.reached?.[CAR]?.state, 'landed');
	const car = w.cars[0]!; w.cars.push({ ...car, car: { ...car.car, head: CAR.slice(4).padEnd(40, 'f') } });
	await w.tick(); w.cars.length = 0; await w.tick(); assert.ok('refusal' in w.claim(it.id));
});

test('the current imported claim alone gets a todo update; the holder mirrors and returns its latest links', async t => {
	const { a, dir, key, ledger } = await session(t), it = postItem(dir, { project: dir, task: { subject: 'port' }, by: 'boss', now: start });
	const wait = (waitsOn: string[]) => a.call('pool', { action: 'wait', item: it.id, waitsOn });
	const got = await a.call('pool', { action: 'claim', item: it.id }); assert.equal(got.isError, false);
	assert.match((await wait([CAR])).result.content[0]!.text!, /import the claim first/);
	await a.call('todo', { action: 'import', path: (got.result.details as {path:string}).path, append: true });
	assert.match((await wait([CAR])).result.content[0]!.text!, /todo .*"id":1.*"waitsOn":"car:817d7ebf1"/);
	assert.match((await wait([])).result.content[0]!.text!, /"waitsOn":null/);
	const until = new Date(Date.now() + 60_000).toISOString(), store = openStore(storeDirFor(dir).dir);
	assert.equal(store.get(it.id)!.local.waits, undefined, 'the advice is not a write');
	await a.call('todo', { action: 'update', id: 1, metadata: { waitsOn: CAR, until } });
	assert.deepEqual(store.get(it.id)!.local.waits, [CAR]); assert.equal(store.get(it.id)!.local.until, until);
	const stale = { ...ledger.state.tasks[0]!, id: 3, metadata: { pool: { key, item: it.id, claim: 42 } } };
	assert.throws(() => poolWait(dir, key, poster, [stale], { item: it.id, waitsOn: [TRAIN] }), /holder/);
	await a.call('todo', { action: 'update', id: 1, metadata: { waitsOn: TRAIN } });
	await a.call('pool', { action: 'return', item: it.id });
	assert.deepEqual(store.get(it.id)!.local.waits, [TRAIN]); assert.equal(readItem(dir, key, it.id)!.until, Date.parse(until));
});
