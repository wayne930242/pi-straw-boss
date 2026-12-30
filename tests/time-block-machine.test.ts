import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { bindOp, blocks, claimOp, claimable, handOp, type Holder, isRefusal, LIFE_STATES, location, phase, releaseOp, reopenOp, shelveOp, step, TIME_BLOCK, type TimeEvent, untilOp, type WorkRecord } from '@weihung1017/work-store/rules';
import { claimable as sbClaimable } from '../src/pool/rule.ts';
import { AUTO_AFTER_MS, autoLook } from '../src/pool/place.ts';
import { pushItem } from '../src/pool/away.ts';
import { itemOf } from '../src/pool/side.ts';
import { devicePool, poolKey, readItem, readItems, storeOf } from '../src/pool/store.ts';
import { createPoolWatch } from '../src/server/poolwatch.ts';
import { recordPath, rolesDir } from '../src/roles.ts';
import { sweepMoves } from '../src/pool/post.ts';
import { type Agent, World } from './fakes.ts';
import { fakeClock } from './fake-clock.ts';
import { attachLedger } from './ledger-fake.ts';
import { repos } from './topic-fixture.ts';

const DAY = 86_400_000, MIN = 60_000;
const iso = (at: number) => new Date(at).toISOString();
const text = (r: Awaited<ReturnType<Agent['call']>>) => r.result.content.map(c => c.text).join('');
async function rig(t: TestContext, binding = true) {
	const w = new World(), dir = w.stateDir, r = repos(), key = poolKey(r.sb).key, clock = fakeClock(), now = clock.now();
	t.after(async () => { await w.stopAll(); rmSync(r.root, { recursive: true, force: true }); });
	const store = storeOf(r.sb, 0);
	store.init({ root: r.sb });
	if (binding) store.setBinding({ source: 'linear', targets: ['APP'] });
	const m = w.agent({ id: 'poster', pane: 'wA:p1', tab: 'wA:t1', deps: { now: clock.now } });
	m.cwd = r.wt;
	const ledger = attachLedger(m, join(dir, 'moves'));
	await m.start(); await m.promote(); await m.run();
	const call = async (tool: string, params: Record<string, unknown>) => {
		const result = await m.call(tool, params);
		assert.equal(result.isError, false, text(result));
		return result.result.details as { items: string[]; movePath: string };
	};
	const calls: string[] = [];
	const bind = (id: string) => {
		const ticket = `APP-${calls.length}`;
		store.transactSteps(id, 'sync', [r => bindOp(r, { id: ticket, source: 'linear', target: 'APP', cache: { type: 'unstarted' } }, store.info()!, clock.now())]);
		return { ticket };
	};
	const listen = (reply: (id: string) => unknown = bind) => m.on('teamwork:create', value => {
		const req = value as { item: string; out?: unknown };
		calls.push(req.item);
		req.out = Promise.resolve().then(() => reply(req.item));
	});
	const get = (id: string) => readItem(dir, key, id)!;
	const notices: string[] = [];
	const tick = async (deliver = true) => createPoolWatch({ stateDir: dir, now: clock.now, live: () => new Set([m.id]), cwdOf: () => r.sb,
		log: event => assert.doesNotMatch(event, /error/), tellTower: async () => false, tellHead: async () => false,
		tell: async (to, msg) => { if (msg.includes('pool_promote:')) { assert.equal(to, m.id); notices.push(msg); } return deliver; },
	}).tick([], [], undefined, devicePool(dir));
	const move = async (n = 1) => {
		const tasks = Array.from({ length: n }, (_, i) => ({ subject: `job ${i}`, metadata: { until: iso(now + DAY) } }));
		await call('todo', { action: 'create', tasks });
		return (await call('todo', { action: 'move', ids: tasks.map((_, i) => i + 1), to: 'pool' })).movePath;
	};
	return { w, m, dir, project: r.sb, key, clock, now, ledger, store, call, calls, bind, listen, get, notices, tick, move };
}

for (const binding of [true, false]) test(`todo move follows TIME_BLOCK per member, preserving both identities and all waits (binding=${binding})`, async t => {
	const a = await rig(t, binding), offsets = [0, 10 * MIN, 30 * MIN, 45 * MIN, DAY - 1, DAY, DAY + 1, 25 * 60 * MIN];
	a.listen();
	await a.call('todo', { action: 'create', tasks: offsets.map((offset, i) => ({ subject: `todo ${i}`, metadata: { until: iso(a.now + offset), waitsOn: 'car:abcdef1' }, ...(i && { blockedBy: [1] }) })) });
	const ids = a.ledger.state.tasks.map(task => task.id);
	const { movePath } = await a.call('todo', { action: 'move', ids, to: 'pool' });
	const { items } = await a.call('pool', { action: 'post', move: movePath, waitsOn: ['ticket:APP-400'] });
	assert.equal(items.length, offsets.length);
	const expected: string[] = [];
	for (const [i, offset] of offsets.entries()) {
		const id = items[i]!, task = a.ledger.state.tasks[i]!, record = a.store.get(id)!;
		const dest = step(offset ? 'todo-blocked' : 'todo-ready', 'move', { now: a.now, until: a.now + offset, binding, byHand: true });
		assert.equal(task.status, 'deleted'); assert.equal(a.get(id).movedUid, task.uid); assert.equal(a.get(id).task.uid, task.uid);
		assert.equal(record.uid, id); assert.equal(phase(record, a.now), dest);
		assert.equal(location(phase(record, a.now)), record.remote ? 'ttt' : 'pool');
		assert.equal(record.local.until, offset ? iso(a.now + offset) : undefined);
		assert.deepEqual(record.local.waits, ['car:abcdef1', 'ticket:APP-400', ...(i ? [`item:${items[0]}`] : [])]);
		if (dest === 'ttt-blocked') expected.push(id);
	}
	assert.deepEqual(a.calls, expected);
	await a.m.fire('agent_end'); assert.deepEqual(a.calls, expected);
});

for (const path of ['post', 'wait']) test(`a long pool ${path} binds the parked record before returning`, async t => {
	const a = await rig(t);
	a.listen();
	const { items: [id] } = await a.call('pool', { action: 'post', what: 'park this', until: path === 'post' ? '24h' : '1h' });
	assert.ok(id);
	if (path === 'wait') await a.call('pool', { action: 'wait', item: id, until: '24h' });
	assert.deepEqual(a.calls, [id]);
	const record = a.store.get(id)!;
	assert.equal(record.remote?.id, 'APP-1'); assert.equal(phase(record, a.now), 'ttt-blocked');
	assert.equal(phase(record, a.now + DAY), 'ttt-open');
	await a.tick(); assert.deepEqual(a.notices, []);
});

test('a long park that names its ticket opens no second one, and is not asked to', async t => { // 2026-12-27: three tickets nobody wanted
	const a = await rig(t); a.listen();
	const { items: [id] } = await a.call('pool', { action: 'post', what: 'APP-7: check it after the release', until: '48h' });
	assert.deepEqual(a.calls, []); assert.equal(a.get(id!).source, undefined);
	await a.tick(); assert.deepEqual(a.notices, []);
});

test('a project the config names gets no ticket from a long park, and no notice for one', async t => {
	const a = await rig(t); a.listen();
	writeFileSync(join(a.dir, 'config.json'), JSON.stringify({ pool: { noTickets: [a.project] } }));
	const { items: [id] } = await a.call('pool', { action: 'post', what: 'park this', until: '48h' });
	await a.tick(); assert.deepEqual(a.calls, []); assert.deepEqual(a.notices, []); assert.equal(a.get(id!).state, 'open');
});

test('a flush posts once; the server retries delivery, not creation, even one minute inside the 24 h boundary', async t => {
	const a = await rig(t); a.listen(); await a.move(); await a.m.fire('agent_end');
	a.clock.advance(MIN);
	await a.tick(false); await a.tick(); await a.tick();
	const items = readItems(a.dir, a.key); assert.equal(items.length, 1);
	const id = items[0]!.id;
	assert.equal(a.notices.length, 2); assert.ok(a.notices.every(n => n.includes(id))); assert.deepEqual(a.calls, []);
	await a.call('pool', { action: 'promote', item: id });
	assert.deepEqual(a.calls, [id]); assert.equal(a.get(id).source?.id, 'APP-1');
});

test('a startup sweep uses the ledger for proof and the explicit retry cannot duplicate that work', async t => {
	const a = await rig(t); a.listen(); const move = await a.move(), file = join(a.dir, `date_${a.m.id}.jsonl`);
	const sweep = () => sweepMoves(a.dir, a.ledger.moves, a.now, from => from === a.m.id ? a.project : undefined);
	assert.equal(sweep(), 0, 'file alone cannot request a long promotion');
	mkdirSync(rolesDir(a.dir), { recursive: true });
	writeFileSync(recordPath(a.dir, file), JSON.stringify({ role: 'main', pane: 'w:p', tab: 'w:t', workspace: 'w', file, at: a.now }));
	writeFileSync(file, [{ type: 'session', id: a.m.id }, { type: 'custom', id: 'leaf', parentId: null, customType: 'todo/v1', data: { v: 1, ...a.ledger.state } }].map(v => JSON.stringify(v)).join('\n'));
	assert.equal(sweep(), 1); assert.equal(sweep(), 0); await a.tick(); await a.tick();
	assert.equal(a.notices.length, 1); assert.deepEqual(a.calls, []);
	const [it] = readItems(a.dir, a.key); assert.ok(it); assert.equal(it.movedUid, a.ledger.state.tasks[0]!.uid);
	await a.call('todo', { action: 'move', ids: [1], to: 'pool' });
	assert.deepEqual((await a.call('pool', { action: 'post', move })).items, []);
	await a.call('pool', { action: 'promote', item: it.id });
	assert.deepEqual(a.calls, [it.id]); assert.equal(readItems(a.dir, a.key).length, 1);
});

test('the original poster can start the ticket once at the precise deadline, never before', async t => {
	const a = await rig(t); a.listen();
	const { items: [item] } = await a.call('pool', { action: 'post', move: await a.move() }); assert.ok(item);
	const events: string[] = [];
	a.w.ask = async request => {
		if (request.cmd !== 'owner-point') return { ok: false, error: 'no server' };
		events.push('point'); return { ok: true };
	};
	a.m.on('teamwork:start', value => {
		const request = value as { ticket: string; out?: unknown };
		events.push(request.ticket);
		request.out = Promise.resolve({ ok: true, seed: { subject: 'job', description: 'test', anchor: 'check', next: 'test', metadata: { ticket: request.ticket, ticketSource: 'linear' } } });
	});
	const claim = () => a.m.call('pool', { action: 'claim', item });
	a.clock.advance(DAY - 1); assert.equal((await claim()).isError, true); assert.deepEqual(events, []);
	a.clock.advance(1); const first = await claim(); assert.equal(first.isError, false, text(first));
	assert.equal((await claim()).isError, true); assert.deepEqual(events, ['point', 'APP-1']);
});

for (const path of ['auto', 'direct']) test(`a long park bound through T5 cannot bypass ticket admission via push (${path})`, async t => {
	const a = await rig(t); a.listen();
	const { items: [id] } = await a.call('pool', { action: 'post', what: 'check release', device: 'auto', until: '24h' });
	assert.ok(id); assert.equal(a.get(id).source?.id, 'APP-1'); assert.equal(a.get(id).device?.to, 'auto');
	a.clock.advance(DAY + AUTO_AFTER_MS);
	const now = a.clock.now(), sent: string[] = [], log: string[] = [];
	const target = { device: 'd'.repeat(26), team: '0f'.repeat(16), label: 'box', short: 'dddddd', attended: false, poolOk: true,
		cap: { points: 0, budget: 6, load1: 0, cores: 8, at: now } };
	const send = async (_team: string, device: string) => { sent.push(device); };
	if (path === 'auto') {
		const n = await autoLook({ stateDir: a.dir, now: a.clock.now, self: () => 'alice', attended: () => true,
			targets: () => [target], teamProject: () => a.project, send, log: event => { log.push(event); } });
		assert.equal(n, 0); assert.deepEqual(log, []);
	} else await assert.rejects(pushItem({ stateDir: a.dir, key: a.key, id, target, now, send }), /not open|ticket/);
	assert.deepEqual(sent, []); assert.equal(phase(a.store.get(id)!, now), 'ttt-open'); assert.equal(a.store.get(id)!.local.holder, undefined);
});

function checkGuidance(message: string, id: string) {
	const line = message.split('\n').find(l => l.startsWith(`${id} stays posted`));
	assert.ok(line, message);
	assert.match(line, /stays posted.*do not post.*promotion notice/i);
}

for (const mode of ['unbound', 'missing listener', 'refusal', 'bound']) test(`a long untargeted post explains what remains in the pool: ${mode}`, async t => {
	const a = await rig(t, mode !== 'unbound');
	if (mode === 'bound') a.listen();
	if (mode === 'refusal') a.listen(() => ({ refusal: 'ttt create (exit 3): Issue not created: busy' }));
	const result = await a.m.call('pool', { action: 'post', what: 'check release', until: '25h' });
	const message = text(result), [it] = readItems(a.dir, a.key); assert.ok(it);
	if (mode === 'bound') assert.doesNotMatch(message, /no target/);
	else assert.ok(message.includes(`${it.id}: no target: the tower decides`), message);
	if (mode === 'missing listener' || mode === 'refusal') {
		assert.equal(result.isError, true);
		checkGuidance(message, it.id);
	}
});

test('standing and previously ticketed long parks never request a second ticket', async t => {
	const a = await rig(t); a.listen();
	for (const option of [{ every: '1d' }, { ticket: 'APP-1' }]) await a.call('pool', { action: 'post', what: 'keep here', until: '25h', ...option });
	await a.tick(); assert.deepEqual(a.notices, []); assert.deepEqual(a.calls, []);
});

test('a missing listener leaves one parked record for the notice and a verified retry', async t => {
	const a = await rig(t), move = await a.move();
	const result = await a.m.call('pool', { action: 'post', move });
	assert.equal(result.isError, true); assert.match(text(result), /listener/);
	const [it] = readItems(a.dir, a.key); assert.ok(it); assert.ok(text(result).includes(it.id));
	assert.equal(it.until, a.now + DAY); assert.equal(it.movedUid, a.ledger.state.tasks[0]!.uid);
	await a.m.fire('agent_end'); await a.tick(); await a.tick(); assert.equal(a.notices.length, 1);
	a.listen(); await a.call('pool', { action: 'promote', item: it.id });
	assert.deepEqual(a.calls, [it.id]); assert.equal(readItems(a.dir, a.key).length, 1);
});

test('a definite refusal and a missing binding do not lose the rest of the batch or authorize a second uncertain write', async t => {
	const a = await rig(t), move = await a.move(3);
	a.listen(id => a.calls.length === 1 ? { refusal: 'ttt create (exit 3): Issue not created: busy' } : a.calls.length === 2 ? { ticket: 'APP-9' } : a.bind(id));
	const result = await a.m.call('pool', { action: 'post', move });
	assert.equal(result.isError, true); assert.match(text(result), /busy/); assert.match(text(result), /unconfirmed/);
	const [refused, uncertain, success] = a.calls;
	assert.ok(refused && uncertain && success); assert.equal(a.get(success).source?.id, 'APP-3');
	assert.ok(text(result).includes(`${refused}, ${uncertain}: no target:`));
	for (const id of [refused, uncertain]) checkGuidance(text(result), id);
	assert.ok(a.calls.every(id => text(result).includes(id) && a.get(id).until === a.now + DAY));
	await a.m.fire('agent_end'); await a.tick(); await a.tick();
	assert.equal(a.notices.length, 1); assert.ok(a.notices[0]!.includes(refused));
	for (const item of [uncertain, success]) assert.equal((await a.m.call('pool', { action: 'promote', item })).isError, true);
	await a.call('pool', { action: 'promote', item: refused });
	assert.deepEqual(a.calls, [refused, uncertain, success, refused]);
});

test('a supplied file cannot invent a long block or replace the ticket title and wait the ledger proved', async t => {
	const a = await rig(t), move = await a.move(), fake = join(a.dir, 'forged.json'); a.listen();
	const batch = JSON.parse(readFileSync(move, 'utf8'));
	writeFileSync(fake, JSON.stringify({ ...batch, moveId: 'not-a-move' }));
	assert.equal((await a.m.call('pool', { action: 'post', move: fake })).isError, true);
	await a.tick(); assert.deepEqual(a.calls, []); assert.deepEqual(a.notices, []);
	batch.tasks[0].subject = 'not the title'; delete batch.tasks[0].metadata.until;
	writeFileSync(move, JSON.stringify(batch));
	const { items: [id] } = await a.call('pool', { action: 'post', move }); assert.ok(id);
	assert.deepEqual(a.calls, [id]); assert.equal(a.get(id).task.subject, 'job 0'); assert.equal(a.get(id).until, a.now + DAY);
});

test('later tracker configuration cannot turn a raw move into a request for a long-park ticket', async t => {
	const a = await rig(t, false), move = join(a.dir, 'raw.json'); a.listen();
	writeFileSync(move, JSON.stringify({ kind: 'todo/move-v1', from: a.m.id, to: 'pool', moveId: 'raw', tasks: [{ id: 1, subject: 'raw', metadata: { until: iso(a.now + 2 * DAY) } }] }));
	const { items: [id] } = await a.call('pool', { action: 'post', move }); assert.ok(id);
	a.store.setBinding({ source: 'linear', targets: ['APP'] }); await a.tick();
	assert.deepEqual(a.notices, []); assert.deepEqual(a.calls, []);
	assert.equal((await a.m.call('pool', { action: 'promote', item: id })).isError, true);
});

test('a truncated transfer cannot consume the receipt of a genuine long batch', async t => {
	const a = await rig(t), move = await a.move(2), fake = join(a.dir, 'partial.json'); a.listen();
	const batch = JSON.parse(readFileSync(move, 'utf8'));
	batch.tasks.pop(); delete batch.tasks[0].metadata.until; writeFileSync(fake, JSON.stringify(batch));
	assert.equal((await a.m.call('pool', { action: 'post', move: fake })).isError, true);
	assert.deepEqual(readItems(a.dir, a.key), []);
	const { items } = await a.call('pool', { action: 'post', move });
	assert.equal(items.length, 2); assert.deepEqual(a.calls, items);
});

test('every registered phase and clock edge: exclusive location, unique claim, no blocked claims and exact arrival', async t => {
	const { store, now, project } = await rig(t), info = store.info()!;
	const remote = { source: 'linear' as const, target: 'APP', id: 'APP-1' };
	const session = { kind: 'session' as const, session: 'here' }, holders: Holder[] = [session, { ...session, todo: true }, { kind: 'user', user: 'me' }, { kind: 'device', device: 'box', label: 'Box' }];
	const offsets = [undefined, -1, 0, 1, 10 * MIN, 30 * MIN, 45 * MIN, DAY - 1, DAY, DAY + 1];
	const states = new Set<string>(), rows = new Set<string>();
	const walk = (r: WorkRecord, at: number) => {
		const s = phase(r, at), ctx = { now: at, link: () => undefined, who: { session: session.session } };
		states.add(s);
		assert.equal(location(s, !!r.remote), r.local.ended ? undefined : r.local.holder ? 'todo' : r.remote ? 'ttt' : 'pool');
		const available = claimable(r, ctx), reasons = blocks(r, ctx);
		assert.equal(available, r.local.state === 'open' && !reasons.length);
		if (s.endsWith('-blocked')) assert.equal(available, false);
		const it = itemOf(r, undefined, project);
		if (it && !r.local.reach) assert.equal(sbClaimable(it, [it], at, session.session, ctx.link), available);
		const claim = claimOp(r, session, ctx);
		assert.equal(isRefusal(claim), !available);
		if (!isRefusal(claim)) {
			assert.equal(phase(claim, at), step(s, 'claim', { now: at }));
			assert.ok(isRefusal(claimOp(claim, session, ctx)));
		}
	};
	for (const state of ['open', 'backlog', 'claimed', 'done', 'dropped'] as const)
	for (const holder of state === 'claimed' ? holders : [undefined])
	for (const bound of [true, false]) for (const reach of [true, false]) for (const blocked of [true, false]) for (const offset of offsets) {
		if (reach && (bound || holder?.kind === 'user')) continue;
		const until = offset === undefined ? undefined : now + offset;
		const r: WorkRecord = { v: 1, uid: 'p_aaaaaaaaaa', alias: 'L-1', aliases: [], created: iso(now - DAY), updated: iso(now), ...(bound && { remote }),
			local: { title: 'work', state, holder, ...(until !== undefined && { until: iso(until) }), ...(blocked && { waits: ['car:abcdef1'] }), ...(reach && { reach: 'offered' as const }),
				...((state === 'done' || state === 'dropped') && { ended: iso(now) }) } };
		const before = phase(r, now);
		walk(r, now);
		if (until !== undefined && until > now) {
			walk(r, until - 1); walk(r, until);
			assert.equal(phase(r, until), before.endsWith('-blocked') ? step(before, 'arrive', { now: until, until }) : before);
			if (before.endsWith('-blocked') && !blocked && !reach) assert.ok(claimable(r, { now: until, link: () => undefined }));
		}
		const check = (event: TimeEvent, after: ReturnType<typeof claimOp>) => {
			if (isRefusal(after)) return;
			const dest = phase(after, now);
			assert.equal(dest, step(before, event, { now, bound: !!after.remote, until: after.local.until ? Date.parse(after.local.until) : null }));
			for (const row of TIME_BLOCK) if (row.event === event && row.from.includes(before) && row.to.includes(dest)) rows.add(row.row);
			walk(after, now);
		};
		for (const who of holders) {
			check('claim', claimOp(r, who, { now, who, offered: ['here'], link: () => undefined }));
			check('hand', handOp(r, who, now));
		}
		check('hand', handOp(r, { kind: 'session', session: 'successor' }, now));
		check('park', untilOp(r, iso(now + DAY), now)); check('unpark', untilOp(r, null, now));
		check('bind', bindOp(r, remote, info, now)); check('reopen', reopenOp(r, now));
		check('shelve', shelveOp(r, 'backlog', now)); check('unshelve', shelveOp(r, 'open', now));
		for (const outcome of ['returned', 'done', 'dropped'] as const) check(outcome === 'returned' ? 'return' : 'end', releaseOp(r, { outcome, now, why: 'finished' }));
	}
	for (const binding of [false, true]) for (const offset of offsets) for (const byHand of [false, true]) {
		const until = offset === undefined ? undefined : now + offset;
		const from = until !== undefined && until > now ? 'todo-blocked' : 'todo-ready';
		states.add(from); assert.equal(location(from), 'todo');
		if (from === 'todo-blocked') {
			assert.ok(isRefusal(step(from, 'arrive', { now, until })));
			assert.equal(step(from, 'arrive', { now: until!, until }), 'todo-ready');
		}
		const dest = step(from, 'move', { now, until, binding, byHand });
		assert.equal(isRefusal(dest), from === 'todo-blocked' && binding && !byHand && offset! < 30 * MIN);
		if (!isRefusal(dest)) assert.equal(location(dest), binding && offset !== undefined && offset >= DAY ? 'ttt' : 'pool');
	}
	assert.deepEqual(states, new Set(LIFE_STATES));
	assert.deepEqual(rows, new Set(TIME_BLOCK.filter(row => !['move', 'arrive'].includes(row.event)).map(row => row.row)));
	for (const s of LIFE_STATES) for (const e of new Set(TIME_BLOCK.map(r => r.event))) {
		if (!TIME_BLOCK.some(r => r.from.includes(s) && r.event === e)) assert.ok(isRefusal(step(s, e, { now })));
	}
});
