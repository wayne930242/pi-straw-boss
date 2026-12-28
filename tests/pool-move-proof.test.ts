import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { reopenOp } from '@weihung1017/work-store/rules';
import { readCaps, writeCap } from '../src/capacity.ts';
import { pushBody } from '../src/link/pool.ts';
import { readerWaits } from '../src/pool/readerwaits.ts';
import { claimItem, devicePool, finishItem, poolKey, postItem, purgeItems, readItem, storeOf } from '../src/pool/store.ts';
import { createPoolWatch } from '../src/server/poolwatch.ts';
import { type Agent, World } from './fakes.ts';
import { attachLedger } from './ledger-fake.ts';

const poster = '01a253b4', other = '01a245c4', waiter = '01a20000';
async function call(agent: Agent, tool: string, args: Record<string, unknown>) {
	const result = await agent.call(tool, args);
	assert.equal(result.isError, false, result.result.content[0]?.text ?? `${tool} failed`);
	return result.result.details as Record<string, unknown>;
}

async function moved(t: TestContext) {
	const world = new World(); t.after(() => world.stopAll());
	const dir = world.stateDir, { project, key } = poolKey(dir), caps = join(dir, 'capacity');
	const main = async (id: string) => {
		const a = world.agent({ id, pane: `w${id}:p1`, tab: `w${id}:t1` }); a.cwd = project;
		const ledger = attachLedger(a, join(dir, 'moves'));
		await a.start(); await a.promote(); await a.run();
		return { a, ledger };
	};
	const source = await main(poster), holder = await main(other);
	await call(source.a, 'todo', { action: 'create', subject: 'park the work' });
	const uid = source.ledger.state.tasks[0]!.uid!, link = `todo:${uid}`;
	const local = `todo:${poster}#1`, now = Date.now();
	writeCap(caps, { v: 1, session: waiter, open: 1, updated: now, ready: [], doing: [], waits: [{ id: 9, links: [local, link] }] });
	const next = postItem(dir, { project, by: `session:${waiter}`, now, task: { subject: 'dependent' }, waitsOn: [link] });
	const told: string[] = [], live = new Set([poster, other, waiter]);
	// A new watch at every look must recover the delivery journal and use the persisted pool, not a post result.
	const tick = async () => {
		for (const m of [source, holder]) await m.a.fire('tool_execution_end');
		const snapshot = readCaps(caps, Date.now(), true);
		await createPoolWatch({ stateDir: dir, now: Date.now, live: () => live, log: (event, data) => assert.doesNotMatch(event, /error/, JSON.stringify(data)),
			tell: async () => false, tellHead: async () => false, tellTower: async () => false,
			waitDelivery: async () => ({ live, tell: async (to, text) => { assert.equal(to, waiter); told.push(text); return true; }, tower: async () => assert.fail('live waiter') }),
		}).tick([], snapshot, undefined, devicePool(dir));
	};
	const item = (id: string) => readItem(dir, key, id)!;
	const claimNext = () => claimItem(dir, key, next.id, { by: waiter, now: Date.now() });
	const blocked = (state = 'open') => {
		assert.equal(item(next.id).reached?.[link]?.state, state);
		assert.ok('refusal' in claimNext());
	};
	const landed = async () => {
		await tick(); await tick();
		assert.deepEqual(told.filter(s => s.includes(link)), [`sb: 2 notices about waits, one line each:\n- todo #9 waits on ${link}: landed (2 of 2 links reached): clear waitsOn and take #9.\n- ${next.id} waits on ${link}: landed (1 of 1 links reached).`]);
		assert.equal(item(next.id).reached?.[link]?.state, 'landed');
	};
	const move = (await call(source.a, 'todo', { action: 'move', ids: [1], to: 'pool' })).movePath as string;
	const post = async (file = move) => {
		const result = await call(source.a, 'pool', { action: 'post', move: file });
		return (result.items as string[])[0]!;
	};
	const claim = async (m: typeof source, id: string) => {
		const { path } = await call(m.a, 'pool', { action: 'claim', item: id });
		await call(m.a, 'todo', { action: 'import', path, append: true });
		assert.ok(item(id).claim?.imported);
		return m.ledger.state.tasks.at(-1)!;
	};
	await tick(); blocked();
	assert.deepEqual(told, [`sb: todo #9 waits on ${local}: landed (1 of 2 links reached).`]);
	return { dir, project, key, source, holder, uid, link, move, post, item, claim, tick, told, blocked, landed, claimNext };
}

for (const finish of ['reclaim', 'pool done']) test(`a move to the pool closes its original UID once on ${finish}, unlocking a dependent claim`, async t => {
	const w = await moved(t), id = await w.post();
	assert.equal(w.item(id).task.uid, w.uid);
	assert.doesNotMatch(JSON.stringify(pushBody(w.item(id))), /movedUid/);
	await w.tick(); w.blocked();
	if (finish === 'reclaim') {
		const copy = await w.claim(w.source, id);
		assert.notEqual(copy.uid, w.uid, 'the poster still holds the original move tombstone');
		assert.equal((await w.source.a.call('pool', { action: 'done', item: id })).isError, true);
		await w.tick(); w.blocked();
		await call(w.source.a, 'todo', { action: 'update', id: copy.id, status: 'completed' });
	} else {
		assert.equal((await w.holder.a.call('pool', { action: 'done', item: id })).isError, true);
		await call(w.source.a, 'pool', { action: 'done', item: id });
	}
	assert.equal(w.item(id).state, 'done');
	await w.landed();
	purgeItems(w.dir, Date.now() + 8 * 86_400_000);
	assert.equal(w.item(id), undefined);
	await w.landed(); assert.ok(!('refusal' in w.claimNext()));
});

test('deleting a returned same-UID claim, finishing its stale claim number and dropping the item never satisfy the wait', async t => {
	const w = await moved(t), id = await w.post(), copy = await w.claim(w.holder, id);
	assert.equal(copy.uid, w.uid);
	await call(w.holder.a, 'pool', { action: 'return', item: id });
	await call(w.holder.a, 'todo', { action: 'update', id: copy.id, status: 'deleted' });
	assert.equal(w.item(id).state, 'open'); await w.tick(); w.blocked();
	await call(w.source.a, 'pool', { action: 'claim', item: id });
	assert.equal(finishItem(w.dir, w.key, id, { n: 1, now: Date.now() }), undefined);
	await w.tick(); w.blocked();
	await call(w.source.a, 'pool', { action: 'drop', item: id });
	const dropped = () => { w.blocked('dropped'); assert.equal(w.told.length, 2); assert.equal(w.told[1]!.match(/dropped, not done/g)!.length, 2); assert.doesNotMatch(w.told[1]!, /landed|take #9/); };
	await w.tick(); dropped();
	purgeItems(w.dir, Date.now() + 8 * 86_400_000);
	assert.equal(w.item(id), undefined);
	await w.tick(); dropped();
});

test('a live reopen beats the old claim closure and saved observation, without a second wake on reclose', async t => {
	const w = await moved(t), id = await w.post(), copy = await w.claim(w.holder, id);
	assert.equal(copy.uid, w.uid);
	await call(w.holder.a, 'todo', { action: 'update', id: copy.id, status: 'completed' });
	await w.landed();
	storeOf(w.project).transact(id, 'ttt', r => { const result = reopenOp(r, Date.now()); assert.ok(!('refused' in result)); return result; });
	assert.equal(w.item(id).state, 'open'); await w.tick(); w.blocked();
	const rows = await readerWaits(join(w.dir, 'board'), waiter, Date.now());
	assert.equal(rows.length, 2); assert.ok(rows.every(row => row.links.includes(`${w.link} open`)));
	const caps = join(w.dir, 'capacity'), cap = readCaps(caps, Date.now(), true).find(c => c.session === waiter)!;
	cap.waits![0]!.links.push(`todo:${other}#${copy.id}`); writeCap(caps, cap);
	await w.tick(); assert.match(w.told.at(-1)!, /2 of 3 links reached\)\.$/);
	await call(w.source.a, 'pool', { action: 'done', item: id });
	await w.landed(); assert.ok(!('refusal' in w.claimNext()));
});

test('a supplied move file with the same task UID but no matching ledger move cannot establish completion', async t => {
	const w = await moved(t), file = join(w.dir, 'unrelated.json');
	const move = JSON.parse(readFileSync(w.move, 'utf8'));
	for (const fake of [{ ...move, moveId: 'unrelated' }, { ...move, tasks: [{ ...move.tasks[0], id: 5, movedUid: w.uid }] }]) {
		writeFileSync(file, JSON.stringify(fake));
		const id = await w.post(file);
		assert.equal(w.item(id).task.uid, w.uid);
		await call(w.source.a, 'pool', { action: 'done', item: id });
		await w.tick(); w.blocked(); assert.equal(w.told.length, 1);
	}
});
